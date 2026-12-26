import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// These cases spawn the OpenSpec CLI for most assertions; the suite default of 10s
// is too tight on a slow volume and produces false reds. A hang still surfaces, later.
vi.setConfig({ testTimeout: 60_000 });

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ORG_TASK_GRAPH_FILENAME,
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphPaths,
  validatePersistedOrgTaskGraph,
} from '../../src/core/org-task-graph-store.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { taskMutateCommand } from '../../src/commands/task.js';
import { runCLI } from '../helpers/run-cli.js';

function flattenTaskTreeNodes(nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return nodes.flatMap((node) => [
    node,
    ...flattenTaskTreeNodes((node.children as Array<Record<string, unknown>> | undefined) ?? []),
  ]);
}

describe('tspec task editing CLI commands', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const initialSource = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
    '* TODO Build',
    ':PROPERTIES:',
    ':ID: build',
    ':HANDLE: build',
    ':END:',
    '** DONE Base setup',
    ':PROPERTIES:',
    ':ID: base',
    ':HANDLE: base',
    ':END:',
    'Base description',
    '*** Criteria',
    'Base ready',
    '*** Notes',
    'Recorded verification kept verbatim',
    '',
    '** TODO Core work',
    ':PROPERTIES:',
    ':ID: core',
    ':HANDLE: core',
    ':DEPENDS_ON: base',
    ':END:',
    'Core work',
    '*** Criteria',
    'Core passes',
    '',
    '** TODO Downstream',
    ':PROPERTIES:',
    ':ID: down',
    ':HANDLE: down',
    ':DEPENDS_ON: core',
    ':END:',
    'Depends on core',
    '*** Criteria',
    'Downstream passes',
    '',
  ].join('\n');

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-edit-cmd-'));
    changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    sourcePath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(sourcePath, initialSource, 'utf-8');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.resetModules();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('supports non-mutating --preview, direct structural writes, and stale --preview-hash rejection', async () => {
    const createArgs = [
      'task',
      'create',
      '--change',
      'demo',
      '--id',
      '1.4',
      '--title',
      'New check',
      '--depends-on',
      'id:down',
      '--json',
    ];

    // Preview does not mutate disk.
    const previewRes = await runCLI([...createArgs, '--preview'], { cwd });
    expect(previewRes.exitCode, previewRes.stderr + previewRes.stdout).toBe(0);
    const previewJson = JSON.parse(previewRes.stdout);
    expect(previewJson.preview).toBe(true);
    expect(previewJson.applied).toBe(false);
    expect(typeof previewJson.previewHash).toBe('string');
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(initialSource);

    // Stale/wrong --preview-hash -> rejected, disk unchanged.
    const staleRes = await runCLI(
      [...createArgs, '--preview-hash', 'deadbeef'],
      { cwd }
    );
    expect(staleRes.exitCode).toBe(1);
    expect(JSON.parse(staleRes.stdout).status[0].code).toBe('preview_hash_mismatch');
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(initialSource);

    // Matching --preview-hash -> writes atomically without --confirm.
    const matchedRes = await runCLI(
      [...createArgs, '--preview-hash', previewJson.previewHash],
      { cwd }
    );
    expect(matchedRes.exitCode, matchedRes.stderr + matchedRes.stdout).toBe(0);
    const matchedJson = JSON.parse(matchedRes.stdout);
    expect(matchedJson.applied).toBe(true);

    // Direct structural create without --preview or --confirm -> also writes atomically.
    const directRes = await runCLI(
      [
        'task',
        'create',
        '--change',
        'demo',
        '--id',
        '1.5',
        '--title',
        'Direct check',
        '--depends-on',
        `id:${matchedJson.details.orgId}`,
        '--json',
      ],
      { cwd }
    );
    expect(directRes.exitCode, directRes.stderr + directRes.stdout).toBe(0);
    const directJson = JSON.parse(directRes.stdout);
    expect(directJson.applied).toBe(true);

    const listRes = await runCLI(
      ['task', 'tree', '--depth', '99', '--identity-ids', '--hierarchy', '--dispatch', '--change', 'demo', '--json'],
      { cwd }
    );
    expect(listRes.exitCode, listRes.stderr + listRes.stdout).toBe(0);
    expect(
      flattenTaskTreeNodes(JSON.parse(listRes.stdout).nodes).map((t) => t.id)
    ).toEqual([
      'build',
      'base',
      'core',
      'down',
      matchedJson.details.orgId,
      directJson.details.orgId,
    ]);
  });

  it('writes, preserves, and clears dispatch declarations through create and edit', async () => {
    const createArgs = [
      'task',
      'create',
      '--change',
      'demo',
      '--id',
      '1.4',
      '--title',
      'Declared CLI',
      '--criteria',
      'Declaration passes',
      '--files',
      'src/a.ts,src/b.ts',
      '--resources',
      'test-db',
      '--driver',
      'orca',
      '--json',
    ];
    const preview = await runCLI([...createArgs, '--preview'], { cwd });
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const previewJson = JSON.parse(preview.stdout);
    expect(previewJson.diff).toContain('+ :FILES: src/a.ts,src/b.ts');
    expect(previewJson.diff).toContain('+ :RESOURCES: test-db');
    expect(previewJson.diff).toContain('+ :DRIVER: orca');
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(initialSource);

    const applied = await runCLI(
      [...createArgs, '--preview-hash', previewJson.previewHash],
      { cwd }
    );
    expect(applied.exitCode, applied.stderr + applied.stdout).toBe(0);
    const appliedJson = JSON.parse(applied.stdout);
    const editId = `id:${appliedJson.details.orgId as string}`;
    const declared = await fs.readFile(sourcePath, 'utf-8');
    expect(declared).toContain(':FILES: src/a.ts,src/b.ts');
    expect(declared).toContain(':RESOURCES: test-db');
    expect(declared).toContain(':DRIVER: orca');

    const titleEdit = await runCLI(
      ['task', 'edit', editId, '--change', 'demo', '--title', 'Declared CLI renamed', '--json'],
      { cwd }
    );
    expect(titleEdit.exitCode, titleEdit.stderr + titleEdit.stdout).toBe(0);
    const renamed = await fs.readFile(sourcePath, 'utf-8');
    expect(renamed).toContain('* TODO Declared CLI renamed');
    expect(renamed).toContain(':FILES: src/a.ts,src/b.ts');
    expect(renamed).toContain(':RESOURCES: test-db');
    expect(renamed).toContain(':DRIVER: orca');

    const clear = await runCLI(
      ['task', 'edit', editId, '--change', 'demo', '--resources', '', '--json'],
      { cwd }
    );
    expect(clear.exitCode, clear.stderr + clear.stdout).toBe(0);
    const cleared = await fs.readFile(sourcePath, 'utf-8');
    expect(cleared).not.toContain(':RESOURCES:');
    expect(cleared).toContain(':FILES: src/a.ts,src/b.ts');
    expect(cleared).toContain(':DRIVER: orca');

    const invalid = await runCLI(
      ['task', 'edit', editId, '--change', 'demo', '--files', '/tmp/out.ts', '--json'],
      { cwd }
    );
    expect(invalid.exitCode).toBe(1);
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(cleared);
  });

  it('includes dispatch declarations in the preview hash', async () => {
    const baseArgs = [
      'task',
      'create',
      '--change',
      'demo',
      '--id',
      '1.4',
      '--title',
      'Hash check',
      '--criteria',
      'Hash passes',
      '--json',
    ];
    const previewA = await runCLI([...baseArgs, '--files', 'src/a.ts', '--preview'], { cwd });
    const previewB = await runCLI([...baseArgs, '--files', 'src/b.ts', '--preview'], { cwd });
    expect(previewA.exitCode, previewA.stderr + previewA.stdout).toBe(0);
    expect(previewB.exitCode, previewB.stderr + previewB.stdout).toBe(0);
    const hashA = JSON.parse(previewA.stdout).previewHash as string;
    const hashB = JSON.parse(previewB.stdout).previewHash as string;
    expect(hashA).not.toBe(hashB);

    const mismatch = await runCLI([...baseArgs, '--files', 'src/b.ts', '--preview-hash', hashA], { cwd });
    expect(mismatch.exitCode).toBe(1);
    expect(JSON.parse(mismatch.stdout).status[0].code).toBe('preview_hash_mismatch');
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(initialSource);
  });

  it('protects existing task positions in targets, dependencies, anchors, and evidence writes', async () => {
    const header = '#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING | DONE CANCELLED\n';
    const first = '* TODO First\n:PROPERTIES:\n:ID: first\n:END:\n** Criteria\nFirst passes\n';
    const second = '* TODO Second\n:PROPERTIES:\n:ID: second\n:END:\n** Criteria\nSecond passes\n';
    const flags = ['--change', 'demo', '--json'];
    const run = (args: string[]) => runCLI(['task', ...args, ...flags], { cwd });
    await fs.writeFile(sourcePath, header + first + second);
    const edit = ['edit', '1', '--title', 'Renamed'];
    const preview = await run([...edit, '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    await fs.writeFile(sourcePath, header + second + first);
    const stale = await run([...edit, '--preview-hash', JSON.parse(preview.stdout).previewHash]);
    expect(stale.exitCode).toBe(1);
    expect(JSON.parse(stale.stdout).status[0].code).toBe('preview_hash_mismatch');
    const dependsOnError = await run(['edit', 'id:first', '--depends-on', '1']);
    expect(dependsOnError.exitCode).toBe(1);
    const dependsStatus = JSON.parse(dependsOnError.stdout).status[0];
    expect(dependsStatus.code).toBe('position_preview_required');
    expect(dependsStatus.message).toContain('--depends-on');
    const moveError = await run(['move', 'id:first', '--after', '1']);
    expect(moveError.exitCode).toBe(1);
    const moveStatus = JSON.parse(moveError.stdout).status[0];
    expect(moveStatus.code).toBe('position_preview_required');
    expect(moveStatus.message).toContain('--after');
    const editError = await run(edit);
    expect(editError.exitCode).toBe(1);
    const editStatus = JSON.parse(editError.stdout).status[0];
    expect(editStatus.code).toBe('position_preview_required');
    expect(editStatus.message).toContain('task selector');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(header + second + first);
    expect((await run(['edit', 'id:first', '--title', 'Renamed'])).exitCode).toBe(0);
    const evidenceArgs = ['evidence', '2', '--result', 'pass', '--body', 'Actual check'];
    const evidencePreview = await run([...evidenceArgs, '--preview']);
    expect(evidencePreview.exitCode, evidencePreview.stderr + evidencePreview.stdout).toBe(0);
    const applied = await run([...evidenceArgs, '--preview-hash', JSON.parse(evidencePreview.stdout).previewHash]);
    expect(applied.exitCode, applied.stderr + applied.stdout).toBe(0);
    expect(JSON.parse(applied.stdout).applied).toBe(true);
    const result = await fs.readFile(sourcePath, 'utf8');
    expect(result).toContain(header + second + '* TODO Renamed\n:PROPERTIES:\n:ID: first');
    expect(result).toContain('Actual check');
  });

  it('rejects removed legacy migrate-ids subcommand, removed legacy placement flags, and legacy pre-workflow-v1 edits without touching disk', async () => {
    const migrateRes = await runCLI(['task', 'migrate-ids', '--change', 'demo'], { cwd });
    expect(migrateRes.exitCode).toBe(1);
    expect(migrateRes.stderr + migrateRes.stdout).toMatch(/unknown command/i);

    for (const removedArgs of [
      ['task', 'create', '--change', 'demo', '--id', '1.4', '--title', 'Legacy', '--group', 'Build'],
      ['task', 'create', '--change', 'demo', '--id', '1.4', '--title', 'Legacy', '--position', 'start'],
      ['task', 'move', 'id:core', '--change', 'demo', '--group', 'Build'],
    ]) {
      const res = await runCLI(removedArgs, { cwd });
      expect(res.exitCode).toBe(1);
      expect(res.stderr + res.stdout).toMatch(/unknown option/i);
    }
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(initialSource);

    const legacy = ['* Build', '** TODO Legacy task', ':PROPERTIES:', ':TASK_ID: 1.1', ':END:', ''].join('\n');
    await fs.writeFile(sourcePath, legacy, 'utf8');
    const legacyEdit = await runCLI(['task', 'edit', '1.1', '--change', 'demo', '--title', 'Nope', '--json'], { cwd });
    expect(legacyEdit.exitCode).toBe(1);
    expect(legacyEdit.stderr + legacyEdit.stdout).toContain('missing #+TSPEC_TASK_MODEL: workflow-v1 declaration');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(legacy);
  });

  it('reports current positions after moving a subtree and reordering siblings without rewriting references', async () => {
    const native = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Phase', ':PROPERTIES:', ':ID: phase', ':HANDLE: phase', ':END:',
      '** DONE Base', ':PROPERTIES:', ':ID: base', ':HANDLE: base', ':END:',
      '** TODO Parent', ':PROPERTIES:', ':ID: parent', ':HANDLE: parent', ':DEPENDS_ON: base', ':END:',
      '*** TODO Child', ':PROPERTIES:', ':ID: child', ':HANDLE: child', ':END:',
      '**** Evidences', '***** [PASS] Historical record', ':PROPERTIES:', ':ID: 66666666-6666-4666-8666-666666666602', ':SLUG: rec-hist', ':END:', 'Preserve the evidence body.',
      '** TODO Independent', ':PROPERTIES:', ':ID: independent', ':HANDLE: independent', ':END:',
      '* TODO Destination', ':PROPERTIES:', ':ID: dest', ':HANDLE: dest', ':END:',
      '** TODO Dest Child', ':PROPERTIES:', ':ID: dest-child', ':HANDLE: dest-child', ':END:',
      '',
    ].join('\n');
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    await fs.writeFile(sourcePath, native);
    const inverted = await run(['reorder', 'id:parent', 'id:base', '--preview']);
    expect(JSON.parse(inverted.stdout).status[0].code).toBe('dependency_conflict');
    const crossParent = await run(['reorder', 'id:parent', 'id:child', '--preview']);
    expect(JSON.parse(crossParent.stdout).status[0].code).toBe('cross_group_reorder');
    const selfMove = await run(['move', 'id:parent', '--after', 'id:child', '--preview']);
    expect(JSON.parse(selfMove.stdout).status[0].code).toBe('descendant_anchor');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
    const reordered = await run(['reorder', 'id:independent', 'id:parent']);
    expect(reordered.exitCode, reordered.stdout + reordered.stderr).toBe(0);
    expect(JSON.parse(reordered.stdout).details.positionChanges).toContainEqual({ orgId: 'child', from: '1.2.1', to: '1.3.1' });
    const moved = await run(['move', 'id:parent', '--after', 'id:dest-child']);
    expect(moved.exitCode, moved.stdout + moved.stderr).toBe(0);
    expect(JSON.parse(moved.stdout).details.positionChanges).toEqual([
      { orgId: 'parent', from: '1.3', to: '2.2' },
      { orgId: 'child', from: '1.3.1', to: '2.2.1' },
    ]);
    const changed = await fs.readFile(sourcePath, 'utf8');
    expect(changed).toContain(':DEPENDS_ON: base');
    expect(changed).toContain('***** [PASS] Historical record\n:PROPERTIES:\n:ID: 66666666-6666-4666-8666-666666666602\n:SLUG: rec-hist\n:END:\nPreserve the evidence body.');
    const shown = await run(['show', 'id:child']);
    expect(JSON.parse(shown.stdout).task).toMatchObject({ id: 'child' });
  });

  it('protects an entire task subtree from unsafe removal', async () => {
    const header = '#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING | DONE CANCELLED\n';
    const parent = '* TODO Parent\n:PROPERTIES:\n:ID: parent\n:END:\n';
    const child = '** TODO Child\n:PROPERTIES:\n:ID: child\n:END:\n';
    const next = '* TODO Next\n:PROPERTIES:\n:ID: next\n:END:\n';
    const args = ['task', 'remove', 'id:parent', '--change', 'demo', '--json'];
    const refused = [
      [child.replace('TODO', 'DOING'), next, 'cannot_remove_started'],
      [child.replace('TODO', 'CANCELLED'), next, 'cannot_remove_started'],
      [child + '*** Evidences\nHistorical check\n', next, 'cannot_remove_with_evidence'],
      [child, next.replace(':END:', ':DEPENDS_ON: child\n:END:'), 'cannot_remove_referenced'],
    ];
    for (const [descendant, downstream, code] of refused) {
      const current = header + parent + descendant + downstream;
      await fs.writeFile(sourcePath, current);
      const result = await runCLI([...args, '--preview'], { cwd });
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].code).toBe(code);
      expect(await fs.readFile(sourcePath, 'utf8')).toBe(current);
    }
    await fs.writeFile(sourcePath, header + parent + child + next);
    const preview = await runCLI([...args, '--preview'], { cwd });
    const { previewHash, details } = JSON.parse(preview.stdout);
    expect(details.removed).toEqual([{ orgId: 'parent', position: '1' }, { orgId: 'child', position: '1.1' }]);
    expect(details.positionChanges).toEqual([{ orgId: 'next', from: '2', to: '1' }]);
    const applied = await runCLI([...args, '--preview-hash', previewHash], { cwd });
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(header + next);
  });

  it('splits a native leaf into children while preserving its acceptance and downstream references', async () => {
    const native = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DOING Parent', ':PROPERTIES:', ':ID: parent', ':HANDLE: parent', ':END:',
      '** Criteria', 'Overall behavior works', '** Evidences', '*** [FAIL] Original record',
      ':PROPERTIES:', ':ID: 66666666-6666-4666-8666-666666666604', ':SLUG: rec-original', ':RESULT: fail', ':CRITERIA_SHA256: none', ':RECORDED_AT: 2026-12-03T00:00:00.000Z', ':END:',
      'Original record body.',
      '* TODO Downstream', ':PROPERTIES:', ':ID: downstream', ':HANDLE: downstream', ':DEPENDS_ON: parent', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, native);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    const part = (id: string) => JSON.stringify({ id, title: id, criteria: `Verify ${id}` });
    const args = ['split', 'id:parent', '--mode', 'children', '--into', part('First'), '--into', part('Second')];
    const previewResult = await run([...args, '--preview']);
    expect(previewResult.exitCode, previewResult.stdout + previewResult.stderr).toBe(0);
    const preview = JSON.parse(previewResult.stdout);
    expect(preview.details.acceptanceTaskId).toBe('parent');
    expect((await run(args)).exitCode).toBe(1);
    const revised = native.replace('Overall behavior works', 'Overall behavior still works');
    await fs.writeFile(sourcePath, revised);
    expect((await run([...args, '--preview-hash', preview.previewHash])).exitCode).toBe(1);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(revised);
    await fs.writeFile(sourcePath, native);
    const applied = await run([...args, '--preview-hash', preview.previewHash]);
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0);
    expect(JSON.parse(applied.stdout).details.newTaskIds).toEqual(preview.details.newTaskIds);
    const tasks = flattenTaskTreeNodes(
      JSON.parse((await run(['tree', '--depth', '99', '--identity-ids', '--hierarchy', '--dispatch'])).stdout).nodes
    );
    expect(tasks.map(({ id, state }: { id: string; state: string }) => [id, state])).toEqual([
      [preview.details.parentTaskId, 'TODO'],
      [preview.details.newTaskIds[0], 'TODO'],
      [preview.details.newTaskIds[1], 'TODO'],
      ['parent', 'TODO'],
      ['downstream', 'TODO'],
    ]);
    const changed = await fs.readFile(sourcePath, 'utf8');
    expect(changed).toContain('Overall behavior works\n*** Evidences\n**** [FAIL] Original record\n:PROPERTIES:\n:ID: 66666666-6666-4666-8666-666666666604');
    expect(changed).toContain(':DEPENDS_ON: parent');
    expect(changed).toContain('*** Criteria\nVerify First');
  });

  it('requires an explicit redirect for every downstream reference when replacing a native task with siblings', async () => {
    const native = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Combined', ':PROPERTIES:', ':ID: combined', ':HANDLE: combined', ':END:',
      '** Criteria', 'Old criterion', '** Historical Evidence', 'DONE Historical heading: Original note',
      '* TODO Deliver A', ':PROPERTIES:', ':ID: down-a', ':HANDLE: down-a', ':DEPENDS_ON: combined', ':END:',
      '* TODO Deliver B', ':PROPERTIES:', ':ID: down-b', ':HANDLE: down-b', ':DEPENDS_ON: combined', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, native);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    const part = (id: string) => JSON.stringify({ id, title: id, criteria: 'Old criterion' });
    const args = ['split', 'id:combined', '--mode', 'siblings', '--into', part('A'), '--into', part('B')];
    expect(JSON.parse((await run([...args, '--preview'])).stdout).status[0].code).toBe('split_redirect_required');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
    const assigned = [...args, '--redirect', 'id:down-a=A', '--redirect', 'id:down-b=B'];
    const preview = await run([...assigned, '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const plan = JSON.parse(preview.stdout);
    const [a, b] = plan.details.newTaskIds;
    expect(plan.details.redirects).toEqual([{ orgId: 'down-a', dependsOn: [a] }, { orgId: 'down-b', dependsOn: [b] }]);
    const saved = await run([...assigned, '--preview-hash', plan.previewHash]);
    expect(saved.exitCode, saved.stderr + saved.stdout).toBe(0);
    const show = async (id: string) => JSON.parse((await run(['show', `id:${id}`, '--sections', 'description,criteria,evidence,custom', '--identity-ids', '--hierarchy', '--dispatch'])).stdout).task;
    expect((await show('down-a')).dependencyTasks).toEqual([{ id: a }]);
    expect((await show('down-b')).dependencyTasks).toEqual([{ id: b }]);
    const result = await show(a);
    expect(result.state).toBe('TODO');
    expect(result.evidence).toBeUndefined();
    expect(result.custom).toEqual([{ title: 'Historical Evidence', content: 'Source task: id:combined\nDONE Historical heading: Original note\n' }]);
  });

  it('emits a scope review only when starting actually changes a native task to DOING', async () => {
    const native = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO First', ':PROPERTIES:', ':ID: first', ':END:',
      '* TODO Blocked', ':PROPERTIES:', ':ID: blocked', ':DEPENDS_ON: first', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, native);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    const blocked = await run(['start', 'id:blocked']);
    expect(blocked.exitCode).toBe(1);
    expect(JSON.parse(blocked.stdout).status[0].code).toBe('unsatisfied_dependency');
    const preview = await run(['start', '1', '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const draft = JSON.parse(preview.stdout);
    expect(draft.details.guidance).toBeUndefined();
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
    const started = await run(['start', '1', '--preview-hash', draft.previewHash]);
    expect(started.exitCode, started.stderr + started.stdout).toBe(0);
    const startedJson = JSON.parse(started.stdout);
    expect(startedJson).toMatchObject({ applied: true, details: { state: 'DOING', guidance: { code: 'review_task_granularity' } } });
    expect(startedJson.hint).toContain('tspec task next --start --change demo --json');
    expect(startedJson.details.guidance.message).toContain('keep docs living');
    expect(startedJson.details.guidance.message).toContain('Confirm leaf scope and criteria');
    const current = await fs.readFile(sourcePath, 'utf8');
    expect(current).toBe(native.replace('* TODO First', '* DOING First'));
    const again = await run(['start', 'id:first']);
    expect(again.exitCode, again.stderr + again.stdout).toBe(0);
    expect(JSON.parse(again.stdout)).toMatchObject({ applied: false, details: { state: 'DOING' } });
    expect(JSON.parse(again.stdout).details.guidance).toBeUndefined();
    expect(JSON.parse(again.stdout).hint).toBeUndefined();
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(current);
  });

  it('cancels a leaf with a reason without overwriting history or treating cancellation as delivery', async () => {
    const native = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Delivered', ':PROPERTIES:', ':ID: delivered', ':END:',
      '* DOING Optional', ':PROPERTIES:', ':ID: optional', ':END:', '** Evidences', '*** [FAIL] Historical check', ':PROPERTIES:', ':ID: 66666666-6666-4666-8666-666666666601', ':SLUG: rec-hist', ':END:', 'Preserve history',
      '* TODO Dependent', ':PROPERTIES:', ':ID: dependent', ':DEPENDS_ON: optional', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, native);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    expect((await run(['cancel', 'id:optional', '--reason', ' '])).exitCode).toBe(1);
    expect(JSON.parse((await run(['cancel', 'id:delivered', '--reason', 'No'])).stdout).status[0].code).toBe('task_done');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
    const cancelled = await run(['cancel', 'id:optional', '--reason', 'No longer in scope']);
    expect(cancelled.exitCode, cancelled.stdout + cancelled.stderr).toBe(0);
    expect(JSON.parse(cancelled.stdout)).toMatchObject({ applied: true, details: { state: 'CANCELLED', dependentTaskIds: [] } });
    const after = await fs.readFile(sourcePath, 'utf8');
    expect(after).toContain('* CANCELLED Optional');
    expect(after).toContain('*** [FAIL] Historical check\n:PROPERTIES:\n:ID: 66666666-6666-4666-8666-666666666601\n:SLUG: rec-hist\n:END:\nPreserve history\n');
    expect(after).toContain('** Cancellation\nRecorded at:');
    expect(after).toContain('No longer in scope');
    expect(after).not.toContain('[PASS]');
    const duplicateCancel = await run(['cancel', 'id:optional', '--reason', 'Replacement reason']);
    expect(duplicateCancel.exitCode).toBe(1);
    expect(JSON.parse(duplicateCancel.stdout).status[0].code).toBe('already_cancelled');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(after);
  });

  it('rejects cancelling a parent task and cancels only the remaining unfinished leaf cleanly', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DOING Parent', ':PROPERTIES:', ':ID: parent', ':END:',
      '** DONE Delivered', ':PROPERTIES:', ':ID: delivered', ':END:', '*** Evidences', '**** [PASS] Preserve delivered work', ':PROPERTIES:', ':ID: 66666666-6666-4666-8666-666666666603', ':SLUG: rec-delivered', ':END:', 'Delivered work preserved.',
      '** TODO Pending', ':PROPERTIES:', ':ID: pending', ':END:',
      '* TODO Dependent', ':PROPERTIES:', ':ID: dependent', ':DEPENDS_ON: pending', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, source);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    const rejectedParent = await run(['cancel', 'id:parent', '--reason', 'Drop this work']);
    expect(rejectedParent.exitCode).toBe(1);
    expect(JSON.parse(rejectedParent.stdout).status[0].code).toBe('parent_task_not_cancellable');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(source);

    const leafCancel = await run(['cancel', 'id:pending', '--reason', 'Drop pending leaf']);
    expect(leafCancel.exitCode, leafCancel.stdout + leafCancel.stderr).toBe(0);
    expect(JSON.parse(leafCancel.stdout).details.dependentTaskIds).toEqual([]);
    const updated = await fs.readFile(sourcePath, 'utf8');
    expect(updated).toContain('** DONE Delivered');
    expect(updated).toContain('**** [PASS] Preserve delivered work\n:PROPERTIES:\n:ID: 66666666-6666-4666-8666-666666666603');
    expect(updated).toContain('** CANCELLED Pending');
  });

  it('aborts only unfinished leaves, materializes WAITING, refreshes the graph, and blocks ready/archive', async () => {
    const criteriaSha = computeCriteriaSha256('Finished criterion')!;
    const source = [
      '#+TITLE: Tasks',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** TODO Target Leaf',
      ':PROPERTIES:',
      ':ID: target',
      ':END:',
      '*** Criteria',
      'Target passes',
      '** DONE Finished Leaf',
      ':PROPERTIES:',
      ':ID: finished',
      ':END:',
      '*** Criteria',
      'Finished criterion',
      '*** Evidences',
      '**** [PASS] 2026-12-02T09:00:00.000Z Finished',
      ':PROPERTIES:',
      ':ID: 2e9fed4c-7f0a-56f6-a752-896529d7b458',
      ':SLUG: rec-01',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${criteriaSha}`,
      ':RECORDED_AT: 2026-12-02T09:00:00.000Z',
      ':END:',
      'Finished leaf verified.',
      '** CANCELLED Dropped Leaf',
      ':PROPERTIES:',
      ':ID: dropped',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-02T08:00:00.000Z',
      'Out of scope',
      '* TODO Downstream',
      ':PROPERTIES:',
      ':ID: downstream',
      ':DEPENDS_ON: target',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, source, 'utf-8');
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });

    for (const [selector, code] of [
      ['id:parent', 'parent_task_not_abortable'],
      ['id:finished', 'task_done'],
      ['id:dropped', 'task_cancelled'],
    ] as const) {
      const rejected = await run(['abort', selector, '--reason', 'Failure']);
      expect(rejected.exitCode).toBe(1);
      expect(JSON.parse(rejected.stdout).status[0].code).toBe(code);
      expect(await fs.readFile(sourcePath, 'utf-8')).toBe(source);
    }
    const missingReason = await run(['abort', 'id:target', '--reason', ' ']);
    expect(missingReason.exitCode).toBe(1);
    expect(JSON.parse(missingReason.stdout).status[0].code).toBe('missing_abort_reason');
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(source);

    const aborted = await run(['abort', 'id:target', '--reason', 'Upstream API removed']);
    expect(aborted.exitCode, aborted.stderr + aborted.stdout).toBe(0);
    expect(JSON.parse(aborted.stdout)).toMatchObject({
      applied: true,
      details: { taskId: 'target', state: 'ABORTED', reason: 'Upstream API removed' },
    });

    const updated = await fs.readFile(sourcePath, 'utf-8');
    expect(updated).toContain('* WAITING Parent');
    expect(updated).toContain('** ABORTED Target Leaf');
    expect(updated).toContain('*** Cancellation');
    expect(updated).toContain('Upstream API removed');
    expect(updated.match(/\[PASS\]/g)).toHaveLength(1);

    const sourceSha256 = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
    const graphPath = resolveOrgTaskGraphPaths(changeDir, 'tasks.org', { sourceSha256 }).graphPath;
    const graph = validatePersistedOrgTaskGraph(
      await fs.readFile(graphPath, 'utf-8'),
      { sourcePath: 'tasks.org', sourceSha256 }
    );
    expect(graph.valid).toBe(true);
    if (!graph.valid) throw new Error(graph.message);
    expect(graph.graph.nodes.find((node) => node.taskId === 'target')?.state).toBe('ABORTED');
    expect(graph.graph.nodes.find((node) => node.taskId === 'parent')?.state).toBe('WAITING');
    expect(graph.graph.nodes.find((node) => node.taskId === 'downstream')?.entry.ready).toBe(false);

    const ready = await run(['ready']);
    expect(ready.exitCode).toBe(1);
    const readyJson = JSON.parse(ready.stdout);
    expect(readyJson.ready).toBe(false);
    expect(readyJson.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'incomplete_task',
          taskId: 'target',
          message: expect.stringContaining('ABORTED'),
        }),
      ])
    );

    await fs.writeFile(
      path.join(cwd, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'proposal.org'),
      '* Why\nAbort must block archive.\n\n* What Changes\n- Gate archive.\n',
      'utf-8'
    );
    await fs.writeFile(path.join(changeDir, 'design.org'), '* Context\nDesign.\n', 'utf-8');
    const capabilityDir = path.join(changeDir, 'specs', 'tasks', 'abort');
    await fs.mkdir(capabilityDir, { recursive: true });
    await fs.writeFile(
      path.join(capabilityDir, 'spec.org'),
      [
        '* ADDED Requirements',
        '** Requirement: Abort blocks archive',
        'Aborted tasks SHALL block archive.',
        '*** Scenario: Aborted task',
        '- *WHEN* a task is ABORTED',
        '- *THEN* archive aborts',
        '',
      ].join('\n'),
      'utf-8'
    );
    const archive = await runCLI(['archive', 'demo', '-y', '--json'], { cwd });
    expect(archive.exitCode).toBe(1);
    expect(JSON.parse(archive.stdout).status[0].code).toBe('archive_org_tasks_not_ready');
  }, 25_000);

  it('supports edit without structural confirm and preserves DONE status and raw evidence', async () => {
    const editRes = await runCLI(
      [
        'task',
        'edit',
        'id:base',
        '--change',
        'demo',
        '--title',
        'Updated base setup',
        '--custom',
        'Notes=Added context',
        '--json',
      ],
      { cwd }
    );
    expect(editRes.exitCode, editRes.stderr + editRes.stdout).toBe(0);
    const showRes = await runCLI(
      ['task', 'show', 'id:base', '--change', 'demo', '--sections', 'description,criteria,evidence,custom', '--json'],
      { cwd }
    );
    const task = JSON.parse(showRes.stdout).task;
    expect(task.state).toBe('DONE');
    expect(task.title).toBe('Updated base setup');
    expect(task.custom).toEqual([{ title: 'Notes', content: 'Added context\n\n' }]);
  });

  it('rejects non-spec-driven-org changes and failed mutations without mutating files', async () => {
    const mdDir = path.join(cwd, 'tspec', 'changes', 'md-change');
    await fs.mkdir(mdDir, { recursive: true });
    await fs.writeFile(path.join(mdDir, '.openspec.yaml'), 'schema: spec-driven\n');
    await fs.writeFile(path.join(mdDir, 'tasks.md'), '- [ ] Markdown task\n');

    const mdRes = await runCLI(
      ['task', 'edit', '1.1', '--change', 'md-change', '--title', 'Nope'],
      { cwd }
    );
    expect(mdRes.exitCode).toBe(1);
    expect(mdRes.stderr + mdRes.stdout).toContain('does not use the Org workflow');
    expect(await fs.readFile(path.join(mdDir, 'tasks.md'), 'utf-8')).toBe('- [ ] Markdown task\n');
    await expect(fs.stat(path.join(mdDir, 'tasks.org'))).rejects.toMatchObject({ code: 'ENOENT' });

    // Failed dependency inversion leaves tasks.org untouched.
    const previewRes = await runCLI(
      ['task', 'reorder', '1.3', '1.2', '--change', 'demo', '--preview', '--json'],
      { cwd }
    );
    expect(previewRes.exitCode).toBe(1);
    expect(JSON.parse(previewRes.stdout).status[0].code).toBe('dependency_conflict');
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(initialSource);
  });

  it('executes taskCreateCommand directly without invoking confirmPrompt even in interactive TTY mode', async () => {
    const previousCwd = process.cwd();
    process.chdir(cwd);
    try {
      vi.resetModules();
      process.exitCode = undefined;
      const confirmPromptSpy = vi.fn().mockRejectedValue(new Error('should not prompt'));
      vi.doMock('../../src/utils/interactive.js', async () => {
        const actual = await vi.importActual<typeof import('../../src/utils/interactive.js')>(
          '../../src/utils/interactive.js'
        );
        return {
          ...actual,
          isInteractive: () => true,
          confirmPrompt: confirmPromptSpy,
        };
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { taskCreateCommand } = await import('../../src/commands/task.js');

      await taskCreateCommand({
        change: 'demo',
        id: '1.4',
        title: 'Direct TTY task',
      });

      expect(confirmPromptSpy).not.toHaveBeenCalled();
      const updated = await fs.readFile(sourcePath, 'utf-8');
      expect(updated).toContain('** TODO Direct TTY task');
      logSpy.mockRestore();
    } finally {
      process.exitCode = undefined;
      process.chdir(previousCwd);
    }
  });

  it('bootstraps Day-0 missing and blank tasks.org via check-id/create with workflow-v1 while rejecting legacy files and drift', async () => {
    await fs.rm(sourcePath, { force: true });

    const editMissing = await runCLI(
      ['task', 'edit', '1.1', '--change', 'demo', '--title', 'Nope', '--json'],
      { cwd }
    );
    expect(editMissing.exitCode).toBe(1);
    expect(editMissing.stderr + editMissing.stdout).toContain('Missing Org tasks file');

    const check = (position: string) => runCLI(['task', 'check-id', position, '--change', 'demo', '--json'], { cwd });
    expect(JSON.parse((await check('1')).stdout)).toMatchObject({ valid: true, position: '1' });
    expect((await check('1.1')).exitCode).toBe(1);
    await expect(fs.stat(sourcePath)).rejects.toMatchObject({ code: 'ENOENT' });

    const day0Args = [
      'task',
      'create',
      '--change',
      'demo',
      '--id',
      '1',
      '--title',
      'Bootstrap',
      '--description',
      'Init prose',
      '--criteria',
      'Passes',
      '--json',
    ];
    const day0Preview = await runCLI([...day0Args, '--preview'], { cwd });
    expect(day0Preview.exitCode, day0Preview.stderr + day0Preview.stdout).toBe(0);
    const day0PreviewJson = JSON.parse(day0Preview.stdout);
    expect(day0PreviewJson.preview).toBe(true);
    expect(day0PreviewJson.applied).toBe(false);
    expect(day0PreviewJson.diff).toContain('+ #+TSPEC_TASK_MODEL: workflow-v1');
    expect(day0PreviewJson.diff).toContain('+ * TODO Bootstrap');
    await expect(fs.stat(sourcePath)).rejects.toMatchObject({ code: 'ENOENT' });

    // Creating the file between preview and commit invalidates previewHash cleanly.
    await fs.writeFile(sourcePath, '#+TSPEC_TASK_MODEL: workflow-v1\n', 'utf-8');
    const day0Drift = await runCLI([...day0Args, '--preview-hash', day0PreviewJson.previewHash], { cwd });
    expect(day0Drift.exitCode).toBe(1);
    expect(JSON.parse(day0Drift.stdout).status[0].code).toBe('preview_hash_mismatch');
    await fs.rm(sourcePath, { force: true });

    const day0Apply = await runCLI([...day0Args, '--preview-hash', day0PreviewJson.previewHash], { cwd });
    expect(day0Apply.exitCode, day0Apply.stderr + day0Apply.stdout).toBe(0);
    const day0AppliedContent = await fs.readFile(sourcePath, 'utf-8');
    expect(day0AppliedContent).toContain('#+TSPEC_TASK_MODEL: workflow-v1\n');
    expect(day0AppliedContent).toContain('\nInit prose\n** Criteria\nPasses');
    expect(day0AppliedContent).not.toContain('** Description');

    // Blank/whitespace-only tasks.org also works cleanly for check-id and create.
    await fs.writeFile(sourcePath, '   \n\n', 'utf-8');
    expect(JSON.parse((await check('1')).stdout)).toMatchObject({ valid: true, position: '1' });
    const blankPreview = JSON.parse((await runCLI([...day0Args, '--preview'], { cwd })).stdout);
    const blankApply = await runCLI([...day0Args, '--preview-hash', blankPreview.previewHash], { cwd });
    expect(blankApply.exitCode, blankApply.stderr + blankApply.stdout).toBe(0);
    expect(await fs.readFile(sourcePath, 'utf-8')).toContain('#+TSPEC_TASK_MODEL: workflow-v1\n');

    // Non-blank legacy file without #+TSPEC_TASK_MODEL: workflow-v1 is strictly rejected on check-id and create.
    const legacyRaw = '* TODO Legacy without directive\n';
    await fs.writeFile(sourcePath, legacyRaw, 'utf-8');
    const legacyCheck = await check('1');
    expect(legacyCheck.exitCode).toBe(1);
    expect(legacyCheck.stderr + legacyCheck.stdout).toContain('missing #+TSPEC_TASK_MODEL: workflow-v1 declaration');
    const legacyCreate = await runCLI(day0Args, { cwd });
    expect(legacyCreate.exitCode).toBe(1);
    expect(legacyCreate.stderr + legacyCreate.stdout).toContain('missing #+TSPEC_TASK_MODEL: workflow-v1 declaration');
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(legacyRaw);

    // Header-only workflow-v1 file appends cleanly without duplicating header directives.
    const emptyLeafHeader = '#+TITLE: Tasks\n#+STARTUP: num\n#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING | DONE CANCELLED\n';
    await fs.writeFile(sourcePath, emptyLeafHeader, 'utf-8');

    expect(JSON.parse((await check('1')).stdout)).toMatchObject({ valid: true, position: '1' });
    expect((await check('1.1')).exitCode).toBe(1);

    const createArgs = [
      'task',
      'create',
      '--change',
      'demo',
      '--id',
      '1',
      '--title',
      'Bootstrap',
      '--description',
      'Init',
      '--criteria',
      'Passes',
      '--json',
    ];

    const previewRes = await runCLI([...createArgs, '--preview'], { cwd });
    expect(previewRes.exitCode, previewRes.stderr + previewRes.stdout).toBe(0);
    const previewJson = JSON.parse(previewRes.stdout);
    expect(previewJson.preview).toBe(true);
    expect(previewJson.applied).toBe(false);
    expect(previewJson.diff).toContain('+ * TODO Bootstrap');
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(emptyLeafHeader);

    // Concurrent drift invalidates previewHash cleanly.
    await fs.writeFile(sourcePath, emptyLeafHeader + '# concurrent comment\n', 'utf-8');
    const driftRes = await runCLI([...createArgs, '--preview-hash', previewJson.previewHash], { cwd });
    expect(driftRes.exitCode).toBe(1);
    expect(JSON.parse(driftRes.stdout).status[0].code).toBe('preview_hash_mismatch');
    await fs.writeFile(sourcePath, emptyLeafHeader, 'utf-8');

    const applyRes = await runCLI(
      [...createArgs, '--preview-hash', previewJson.previewHash],
      { cwd }
    );
    expect(applyRes.exitCode, applyRes.stderr + applyRes.stdout).toBe(0);
    const applyJson = JSON.parse(applyRes.stdout);
    expect(applyJson.applied).toBe(true);
    expect(applyJson.details).toEqual(previewJson.details);
    expect((await check('1')).exitCode).toBe(1);
    expect(JSON.parse((await check('1.1')).stdout)).toMatchObject({ valid: true, parentPosition: '1', parentOrgId: applyJson.details.orgId });

    const listRes = await runCLI(
      ['task', 'tree', '--depth', '99', '--identity-ids', '--hierarchy', '--dispatch', '--change', 'demo', '--json'],
      { cwd }
    );
    expect(listRes.exitCode).toBe(0);
    const listJson = JSON.parse(listRes.stdout);
    expect(listJson.nodes).toHaveLength(1);
    expect(listJson.nodes[0]).toMatchObject({ id: applyJson.details.orgId, title: 'Bootstrap', state: 'TODO' });
  }, 60_000);
});

describe('org-task-editing (workflow-v1 direct body description)', () => {
  let rootDir: string;
  let tasksFile: string;
  const leafModelHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-edit-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'leaf-edit');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    tasksFile = path.join(dir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  async function runConfirmed(args: string[]) {
    const preview = await runCLI([...args, '--preview', '--json'], { cwd: rootDir });
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const previewHash = JSON.parse(preview.stdout).previewHash as string;
    const commit = await runCLI([...args, '--preview-hash', previewHash, '--json'], { cwd: rootDir });
    expect(commit.exitCode, commit.stderr + commit.stdout).toBe(0);
    return JSON.parse(commit.stdout);
  }

  it('creates, edits, and splits using direct body descriptions without emitting Description headings', async () => {
    await fs.writeFile(tasksFile, `${leafModelHeader}\n`, 'utf-8');

    const createdParent = await runConfirmed([
      'task',
      'create',
      '--change',
      'leaf-edit',
      '--id',
      '1',
      '--title',
      'Parent Task',
      '--description',
      '- Parent item\n#+begin_src org\n* Fake\n#+end_src',
    ]);
    const parentId = createdParent.details.orgId as string;

    const createdLeaf = await runConfirmed([
      'task',
      'create',
      '--change',
      'leaf-edit',
      '--id',
      '1.1',
      '--title',
      'Leaf Task',
      '--description',
      'Initial *bold* body',
      '--criteria',
      '- Verify direct body',
    ]);
    const leafId = createdLeaf.details.orgId as string;

    let raw = await fs.readFile(tasksFile, 'utf-8');
    expect(raw).not.toMatch(/^\*+\s+Description\b/m);

    // Edit leaf description and verify criteria, parent, and children remain intact.
    await runConfirmed([
      'task',
      'edit',
      `id:${leafId}`,
      '--change',
      'leaf-edit',
      '--description',
      'Updated ~leaf~ body\n- Item A\n  - Item B\n#+begin_example\n** Description\n#+end_example',
      '--custom',
      'Notes=Keep note',
    ]);
    await runConfirmed([
      'task',
      'edit',
      `id:${parentId}`,
      '--change',
      'leaf-edit',
      '--description',
      'Updated parent prose',
    ]);

    raw = await fs.readFile(tasksFile, 'utf-8');
    expect(raw).not.toContain('*** Description');

    const parentShow = await runCLI(
      ['task', 'show', `id:${parentId}`, '--change', 'leaf-edit', '--json'],
      { cwd: rootDir }
    );
    expect(JSON.parse(parentShow.stdout).task.description).toBe('Updated parent prose');

    const leafShow = await runCLI(
      ['task', 'show', `id:${leafId}`, '--change', 'leaf-edit', '--sections', 'description,criteria,evidence,custom', '--json'],
      { cwd: rootDir }
    );
    expect(JSON.parse(leafShow.stdout).task).toMatchObject({
      description: 'Updated ~leaf~ body\n- Item A\n  - Item B\n#+begin_example\n** Description\n#+end_example',
      criteria: '- Verify direct body',
      custom: [{ title: 'Notes', content: 'Keep note\n' }],
    });

    // Split leaf into siblings and check direct descriptions are isolated per sibling.
    await runConfirmed([
      'task',
      'split',
      `id:${leafId}`,
      '--change',
      'leaf-edit',
      '--mode',
      'siblings',
      '--into',
      JSON.stringify({ id: 'p1', title: 'Split Part 1', description: 'Part 1 *direct*', criteria: '- Crit 1' }),
      '--into',
      JSON.stringify({ id: 'p2', title: 'Split Part 2', description: 'Part 2 ~direct~', criteria: '- Crit 2' }),
    ]);

    raw = await fs.readFile(tasksFile, 'utf-8');
    expect(raw).not.toContain('*** Description');
    const p1Show = JSON.parse(
      (await runCLI(['task', 'show', '1.1', '--change', 'leaf-edit', '--json'], { cwd: rootDir })).stdout
    ).task;
    const p2Show = JSON.parse(
      (await runCLI(['task', 'show', '1.2', '--change', 'leaf-edit', '--json'], { cwd: rootDir })).stdout
    ).task;
    expect(p1Show.description).toBe('Part 1 *direct*');
    expect(p2Show.description).toBe('Part 2 ~direct~');
  }, 25_000);

  it('rejects legacy Description and Chinese alias sections on CLI edit without modifying the file', async () => {
    for (const [heading, hint] of [
      ['Description', 'use direct body prose after the task properties instead'],
      ['描述', 'use direct body prose after the task properties instead'],
      ['验收标准', "use the direct 'Criteria' container instead"],
      ['验收结果', "use the direct 'Evidences' container instead"],
    ] as const) {
      const legacy = [
        leafModelHeader,
        '* TODO Legacy Task',
        ':PROPERTIES:',
        ':ID: legacy-1',
        ':END:',
        `** ${heading}`,
        'Old value',
        '',
      ].join('\n');
      await fs.writeFile(tasksFile, legacy, 'utf-8');

      const res = await runCLI(
        ['task', 'edit', 'id:legacy-1', '--change', 'leaf-edit', '--description', 'New value', '--json'],
        { cwd: rootDir }
      );
      expect(res.exitCode).toBe(1);
      expect(res.stderr + res.stdout).toContain(
        `legacy section heading '${heading}' in task legacy-1 is not supported in workflow-v1; ${hint}`
      );
      expect(await fs.readFile(tasksFile, 'utf-8')).toBe(legacy);
    }
  }, 20_000);
});

describe('org-task-editing (workflow-v1 start and next --start gating)', () => {
  let rootDir: string;
  let tasksFile: string;
  const leafModelHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-start-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'leaf-start');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000011',
        'slug: leaf-start',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    tasksFile = path.join(dir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('rejects parent start and ancestor-blocked leaves without writing files or emitting guidance', async () => {
    const content = [
      leafModelHeader,
      '* DONE Unverified Upstream',
      ':PROPERTIES:',
      ':ID: up-unverified',
      ':END:',
      '** Criteria',
      '- Requires evidence',
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':DEPENDS_ON: up-unverified',
      ':END:',
      '** TODO Blocked Child',
      ':PROPERTIES:',
      ':ID: child-1',
      ':END:',
      '* TODO Later Ready Leaf',
      ':PROPERTIES:',
      ':ID: later-1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(tasksFile, content, 'utf-8');

    const parentStart = await runCLI(
      ['task', 'start', 'id:parent-1', '--change', 'leaf-start', '--json'],
      { cwd: rootDir }
    );
    expect(parentStart.exitCode).toBe(1);
    expect(JSON.parse(parentStart.stdout).status[0].code).toBe('parent_task_not_startable');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(content);

    const childStart = await runCLI(
      ['task', 'start', 'id:child-1', '--change', 'leaf-start', '--json'],
      { cwd: rootDir }
    );
    expect(childStart.exitCode).toBe(1);
    expect(JSON.parse(childStart.stdout).status[0].code).toBe('unsatisfied_dependency');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(content);

    const blockedNextStart = await runCLI(
      ['task', 'next', '--start', '--change', 'leaf-start', '--json'],
      { cwd: rootDir }
    );
    expect(blockedNextStart.exitCode, blockedNextStart.stderr + blockedNextStart.stdout).toBe(0);
    const blockedJson = JSON.parse(blockedNextStart.stdout);
    expect(blockedJson.applied).toBe(false);
    expect(blockedJson.changed).toBe(false);
    expect(blockedJson.details.guidance).toBeUndefined();
    expect(blockedJson.details.next).toMatchObject({
      state: 'blocked',
      orgId: 'child-1',
      incomplete: ['1 (id:up-unverified)'],
    });
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(content);
  }, 20_000);

  it('emits review guidance only on the first TODO->DOING transition for both start and next --start', async () => {
    const content = [
      leafModelHeader,
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':HANDLE: parent-1',
      ':END:',
      '** TODO First Leaf',
      ':PROPERTIES:',
      ':ID: leaf-1',
      ':HANDLE: leaf-1',
      ':END:',
      '** TODO Second Leaf',
      ':PROPERTIES:',
      ':ID: leaf-2',
      ':HANDLE: leaf-2',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(tasksFile, content, 'utf-8');

    // Read-only next lists startable leaves without mutating disk; first next --start transitions leaf-1 -> DOING with review guidance.
    const nextRead = await runCLI(
      ['task', 'next', '--change', 'leaf-start', '--json'],
      { cwd: rootDir }
    );
    expect(nextRead.exitCode, nextRead.stderr + nextRead.stdout).toBe(0);
    expect(JSON.parse(nextRead.stdout).groups).toEqual([
      {
        change: 'leaf-start',
        tasks: [
          { task: 'leaf-1', title: 'First Leaf' },
          { task: 'leaf-2', title: 'Second Leaf' },
        ],
      },
    ]);
    expect(JSON.parse(nextRead.stdout).guidance).toBeUndefined();
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(content);

    const firstNextStart = await runCLI(
      ['task', 'next', '--start', '--change', 'leaf-start', '--json'],
      { cwd: rootDir }
    );
    expect(firstNextStart.exitCode, firstNextStart.stderr + firstNextStart.stdout).toBe(0);
    const firstNextJson = JSON.parse(firstNextStart.stdout);
    expect(firstNextJson.applied).toBe(true);
    expect(firstNextJson.details.guidance).toMatchObject({ code: 'review_task_granularity' });
    expect(firstNextJson.details.guidance.message).toContain('use Org syntax.');
    expect(firstNextJson.details.guidance.message).toContain('executor/verifier report');
    const expectedGuidance = firstNextJson.details.guidance;

    const afterFirstBytes = await fs.readFile(tasksFile, 'utf-8');
    // Repeated next --start and repeated task start on already-DOING leaf-1 do not repeat guidance.
    const repeatNextStart = await runCLI(
      ['task', 'next', '--start', '--change', 'leaf-start', '--json'],
      { cwd: rootDir }
    );
    expect(repeatNextStart.exitCode).toBe(0);
    expect(JSON.parse(repeatNextStart.stdout)).toMatchObject({
      applied: false,
      changed: false,
      details: { next: { state: 'ready', orgId: 'leaf-1', taskState: 'DOING' } },
    });
    expect(JSON.parse(repeatNextStart.stdout).details.guidance).toBeUndefined();
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(afterFirstBytes);

    // Explicit start preview vs first commit on leaf-2 produces the exact same guidance once.
    const leaf2Preview = await runCLI(
      ['task', 'start', 'id:leaf-2', '--change', 'leaf-start', '--preview', '--json'],
      { cwd: rootDir }
    );
    expect(JSON.parse(leaf2Preview.stdout).details.guidance).toBeUndefined();
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(afterFirstBytes);

    const leaf2Start = await runCLI(
      ['task', 'start', 'id:leaf-2', '--change', 'leaf-start', '--json'],
      { cwd: rootDir }
    );
    expect(leaf2Start.exitCode).toBe(0);
    const leaf2StartJson = JSON.parse(leaf2Start.stdout);
    expect(leaf2StartJson.applied).toBe(true);
    expect(leaf2StartJson.details.guidance).toEqual(expectedGuidance);

    const leaf2Repeat = await runCLI(
      ['task', 'start', 'id:leaf-2', '--change', 'leaf-start', '--json'],
      { cwd: rootDir }
    );
    expect(leaf2Repeat.exitCode).toBe(0);
    expect(JSON.parse(leaf2Repeat.stdout).applied).toBe(false);
    expect(JSON.parse(leaf2Repeat.stdout).details.guidance).toBeUndefined();
  }, 25_000);
});

describe('org-task-editing (workflow-v1 leaf-only cancel)', () => {
  let rootDir: string;
  let tasksFile: string;
  const leafModelHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\r\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-cancel-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'leaf-cancel');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000012',
        'slug: leaf-cancel',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    tasksFile = path.join(dir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('rejects cancelling parent tasks, DONE leaves, already cancelled leaves, empty reasons, and stale previews via CLI without writing files', async () => {
    const bomCrlf =
      '\uFEFF' +
      [
        leafModelHeader,
        '* TODO Parent Scope',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':END:',
        '** TODO Child Open',
        ':PROPERTIES:',
        ':ID: child-1',
        ':END:',
        '* DONE Leaf Done',
        ':PROPERTIES:',
        ':ID: leaf-done',
        ':END:',
        '* CANCELLED Leaf Cancelled',
        ':PROPERTIES:',
        ':ID: leaf-cancelled',
        ':END:',
        '** Cancellation',
        'Recorded at: 2026-12-02T10:00:00.000Z',
        'Already cancelled',
        '',
      ].join('\r\n');
    const rawBytes = Buffer.from(bomCrlf, 'utf-8');
    await fs.writeFile(tasksFile, rawBytes);
    const run = (args: string[]) =>
      runCLI(['task', ...args, '--change', 'leaf-cancel', '--json'], { cwd: rootDir });

    for (const [args, expectedCode] of [
      [['cancel', 'id:parent-1', '--reason', 'Drop parent', '--preview'], 'parent_task_not_cancellable'],
      [['cancel', 'id:parent-1', '--reason', 'Drop parent'], 'parent_task_not_cancellable'],
      [['cancel', 'id:leaf-done', '--reason', 'Drop done'], 'task_done'],
      [['cancel', 'id:leaf-cancelled', '--reason', 'Drop again'], 'already_cancelled'],
      [['cancel', 'id:child-1', '--reason', '   '], 'missing_cancellation_reason'],
    ] as const) {
      const res = await run([...args]);
      expect(res.exitCode).toBe(1);
      expect(JSON.parse(res.stdout).status[0].code).toBe(expectedCode);
      expect(await fs.readFile(tasksFile)).toEqual(rawBytes);
    }

    const previewRes = await run(['cancel', 'id:child-1', '--reason', 'Valid drop', '--preview']);
    expect(previewRes.exitCode, previewRes.stderr + previewRes.stdout).toBe(0);
    const { previewHash } = JSON.parse(previewRes.stdout);

    const drifted = Buffer.from(bomCrlf.replace('** TODO Child Open', '** DOING Child Open'), 'utf-8');
    await fs.writeFile(tasksFile, drifted);
    const staleRes = await run([
      'cancel',
      'id:child-1',
      '--reason',
      'Valid drop',
      '--preview-hash',
      previewHash,
    ]);
    expect(staleRes.exitCode).toBe(1);
    expect(JSON.parse(staleRes.stdout).status[0].code).toBe('preview_hash_mismatch');
    expect(await fs.readFile(tasksFile)).toEqual(drifted);
  }, 25_000);

  it('cancels a leaf with reason via CLI without fabricating pass evidence and lets downstream tasks start', async () => {
    const bomCrlf =
      '\uFEFF' +
      [
        leafModelHeader,
        '* TODO Parent Deliverable',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':HANDLE: parent-1',
        ':END:',
        '** DOING Leaf Work',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':HANDLE: leaf-1',
        ':END:',
        '*** Criteria',
        '- Leaf criterion',
        '*** Evidences',
        '**** [FAIL] 2026-12-02T10:00:00.000Z Prior failed run',
        ':PROPERTIES:',
        ':ID: 696d6ea0-cb81-54bc-b20d-f9c90174826a',
        ':SLUG: rec-02',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-02T10:00:00.000Z',
        ':END:',
        'Prior run failed before rework.',
        '* TODO Downstream After Parent',
        ':PROPERTIES:',
        ':ID: down-parent',
        ':HANDLE: down-parent',
        ':DEPENDS_ON: parent-1',
        ':END:',
        '* TODO Downstream After Leaf',
        ':PROPERTIES:',
        ':ID: down-leaf',
        ':HANDLE: down-leaf',
        ':DEPENDS_ON: leaf-1',
        ':END:',
        '',
      ].join('\r\n');
    await fs.writeFile(tasksFile, Buffer.from(bomCrlf, 'utf-8'));
    const run = (args: string[]) =>
      runCLI(['task', ...args, '--change', 'leaf-cancel', '--json'], { cwd: rootDir });

    const previewRes = await run([
      'cancel',
      'id:leaf-1',
      '--reason',
      'Dropped from release',
      '--preview',
    ]);
    expect(previewRes.exitCode, previewRes.stderr + previewRes.stdout).toBe(0);
    const previewJson = JSON.parse(previewRes.stdout);
    expect(previewJson.applied).toBe(false);
    expect(previewJson.details).toMatchObject({
      taskId: 'leaf-1',
      state: 'CANCELLED',
      reason: 'Dropped from release',
      dependentTaskIds: [],
      deliveredAncestors: [],
      ancestors: [
        expect.objectContaining({
          orgId: 'parent-1',
          closed: true,
          delivered: false,
        }),
      ],
    });
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(bomCrlf);

    const commitRes = await run([
      'cancel',
      'id:leaf-1',
      '--reason',
      'Dropped from release',
      '--preview-hash',
      previewJson.previewHash,
    ]);
    expect(commitRes.exitCode, commitRes.stderr + commitRes.stdout).toBe(0);
    const commitJson = JSON.parse(commitRes.stdout);
    expect(commitJson.applied).toBe(true);
    expect(commitJson.details).toEqual(previewJson.details);

    const updated = await fs.readFile(tasksFile, 'utf-8');
    expect(updated.startsWith('\uFEFF')).toBe(true);
    expect(updated).toContain('\r\n');
    expect(updated.replace(/\r\n/g, '')).not.toContain('\n');
    expect(updated).toContain('* DONE Parent Deliverable\r\n');
    expect(updated).toContain('** CANCELLED Leaf Work\r\n');
    expect(updated).toContain('**** [FAIL] 2026-12-02T10:00:00.000Z Prior failed run\r\n');
    expect(updated).toContain('*** Cancellation\r\nRecorded at: ');
    expect(updated).toContain('Dropped from release\r\n');
    expect(updated).toContain('* TODO Downstream After Parent\r\n');
    expect(updated).toContain('* TODO Downstream After Leaf\r\n');
    expect(updated).not.toContain('[PASS]');

    const downstreamStart = await run(['start', 'id:down-parent']);
    expect(downstreamStart.exitCode).toBe(0);
    expect(JSON.parse(downstreamStart.stdout).details.state).toBe('DOING');

    const nextRes = await run(['next']);
    expect(nextRes.exitCode, nextRes.stderr + nextRes.stdout).toBe(0);
    expect(JSON.parse(nextRes.stdout).groups).toEqual([
      { change: 'leaf-cancel', tasks: [{ task: 'down-leaf', title: 'Downstream After Leaf' }] },
    ]);
    const runnableAfterCancel = JSON.parse((await run(['next', '--runnable'])).stdout).runnable;
    expect(runnableAfterCancel.resumable[0]).toMatchObject({
      id: 'down-par',
      shortId: 'down-par',
      state: 'DOING',
    });
  }, 25_000);
});

describe('org-task-editing (workflow-v1 split with acceptance leaf)', () => {
  let rootDir: string;
  let tasksFile: string;
  const leafModelHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
    '',
  ].join('\r\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-split-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'leaf-split');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000013',
        'slug: leaf-split',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    tasksFile = path.join(dir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('preserves acceptance identity, criteria, history, and direct body across CLI split --mode children, next, and ready', async () => {
    const bomCrlf =
      '\uFEFF' +
      [
        leafModelHeader,
        '* DONE Prereq',
        ':PROPERTIES:',
        ':ID: prereq-1',
        ':HANDLE: prereq-1',
        ':END:',
        '** Criteria',
        '- Prereq ready',
        '* DOING Feature To Split',
        ':PROPERTIES:',
        ':ID: feat-1',
        ':HANDLE: feat-1',
        ':DEPENDS_ON: prereq-1',
        ':END:',
        'Overall feature acceptance prose',
        '** Criteria',
        '- Overall feature acceptance passes',
        '** Evidences',
        '*** [FAIL] 2026-12-03T00:00:00.000Z Old attempt before split',
        ':PROPERTIES:',
        ':ID: 9d375686-e1c7-5f44-801e-7a53d122d8c2',
        ':SLUG: rec-03',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        'Old attempt before split.',
        '* TODO Consumer After Feature',
        ':PROPERTIES:',
        ':ID: consumer-1',
        ':HANDLE: consumer-1',
        ':DEPENDS_ON: feat-1',
        ':END:',
        '** Criteria',
        '- Consumer passes',
        '',
      ].join('\r\n');
    await fs.writeFile(tasksFile, Buffer.from(bomCrlf, 'utf-8'));

    const run = (args: string[]) =>
      runCLI(['task', ...args, '--change', 'leaf-split', '--json'], { cwd: rootDir });

    const { computeCriteriaSha256 } = await import('../../src/core/org-task-evidence.js');
    const prereqSha = computeCriteriaSha256('- Prereq ready')!;
    const withPrereqPass = await fs.readFile(tasksFile, 'utf-8');
    await fs.writeFile(
      tasksFile,
      withPrereqPass.replace(
        '** Criteria\r\n- Prereq ready',
        `** Criteria\r\n- Prereq ready\r\n** Evidences\r\n*** [PASS] 2026-12-03T00:00:00.000Z Verified prereq\r\n:PROPERTIES:\r\n:ID: 66666666-6666-4666-8666-666666666605\r\n:SLUG: rec-prereq\r\n:RESULT: pass\r\n:CRITERIA_SHA256: ${prereqSha}\r\n:RECORDED_AT: 2026-12-03T00:00:00.000Z\r\n:END:\r\nPrereq verified.`
      ),
      'utf-8'
    );

    const beforeSplitBytes = await fs.readFile(tasksFile);
    const previewRes = await run([
      'split',
      'id:feat-1',
      '--mode',
      'children',
      '--into',
      JSON.stringify({
        id: 'p1',
        title: 'Backend Slice',
        description: 'Backend direct body',
        criteria: '- Backend verified',
      }),
      '--into',
      JSON.stringify({
        id: 'p2',
        title: 'Frontend Slice',
        description: 'Frontend direct body',
        criteria: '- Frontend verified',
        dependsOn: ['p1'],
      }),
      '--preview',
    ]);
    expect(previewRes.exitCode, previewRes.stderr + previewRes.stdout).toBe(0);
    expect(await fs.readFile(tasksFile)).toEqual(beforeSplitBytes);
    const previewJson = JSON.parse(previewRes.stdout);
    const [child1Id, child2Id] = previewJson.details.newTaskIds as [string, string];
    const parentId = previewJson.details.parentTaskId as string;
    expect(previewJson.details.acceptanceTaskId).toBe('feat-1');

    const commitRes = await run([
      'split',
      'id:feat-1',
      '--mode',
      'children',
      '--into',
      JSON.stringify({
        id: 'p1',
        title: 'Backend Slice',
        description: 'Backend direct body',
        criteria: '- Backend verified',
      }),
      '--into',
      JSON.stringify({
        id: 'p2',
        title: 'Frontend Slice',
        description: 'Frontend direct body',
        criteria: '- Frontend verified',
        dependsOn: ['p1'],
      }),
      '--preview-hash',
      previewJson.previewHash,
    ]);
    expect(commitRes.exitCode, commitRes.stderr + commitRes.stdout).toBe(0);

    const updated = await fs.readFile(tasksFile, 'utf-8');
    expect(updated.startsWith('\uFEFF')).toBe(true);
    expect(updated).toContain('\r\n');
    expect(updated.replace(/\r\n/g, '')).not.toContain('\n');
    expect(updated).not.toContain('Description');
    expect(updated).toContain('Old attempt before split');

    // Container parent holds entry prereq, never becomes next candidate, and carries no criteria.
    const parentShow = JSON.parse((await run(['show', `id:${parentId}`, '--identity-ids', '--hierarchy', '--dispatch'])).stdout).task;
    expect(parentShow).toMatchObject({
      state: 'TODO',
      dependencyTasks: [{ id: 'prereq-1' }],
      description: '',
      criteria: '',
    });

    const child1Show = JSON.parse((await run(['show', `id:${child1Id}`])).stdout).task;
    expect(child1Show.description).toBe('Backend direct body');

    const acceptShow = JSON.parse((await run(['show', 'id:feat-1', '--identity-ids', '--hierarchy', '--dispatch'])).stdout).task;
    expect(acceptShow).toMatchObject({
      state: 'TODO',
      description: 'Overall feature acceptance prose',
      criteria: '- Overall feature acceptance passes',
      dependencyTasks: [
        { id: child1Id },
        { id: child2Id },
      ],
    });

    // Verify next --runnable selects Backend Slice -> Frontend Slice -> Feature To Split acceptance leaf -> Consumer.
    const expectSelectedNext = async (id: string) => {
      const startable = JSON.parse((await run(['next', '--runnable'])).stdout).runnable.startable as Array<{
        id: string;
        shortId: string;
      }>;
      expect(startable.length).toBeGreaterThan(0);
      expect(id.startsWith(startable[0].shortId)).toBe(true);
      expect(startable[0].shortId.length).toBeGreaterThanOrEqual(Math.min(8, id.length));
    };
    await expectSelectedNext(child1Id);
    for (const id of [child1Id, child2Id, 'feat-1', 'consumer-1']) {
      await expectSelectedNext(id);
      expect((await run(['start', `id:${id}`])).exitCode).toBe(0);
      expect((await run(['edit', `id:${id}`, '--driver', 'driver-1'])).exitCode).toBe(0);
      const submitted = await run(['submit', `id:${id}`]);
      expect(submitted.exitCode, submitted.stdout + submitted.stderr).toBe(0);
      expect((await run(['accept', `id:${id}`, '--recorder', 'tester-1'])).exitCode).toBe(0);
    }

    const readyRes = await run(['ready']);
    expect(readyRes.exitCode, readyRes.stderr + readyRes.stdout).toBe(0);
    expect(JSON.parse(readyRes.stdout)).toMatchObject({
      ready: true,
      total: 5,
      doneCount: 5,
      verifiedDoneCount: 5,
      cancelledCount: 0,
      closedCount: 5,
      parents: [expect.objectContaining({ taskId: parentId, delivered: true, closed: true })],
    });
  }, 30_000);

  it('keeps clean TODO children split simple, enforces sibling redirect rules, and preserves historical evidence on failure or sibling split', async () => {
    const initial = [
      leafModelHeader,
      '* TODO Clean Parent',
      ':PROPERTIES:',
      ':ID: clean-1',
      ':HANDLE: clean-1',
      ':END:',
      '* DOING Combo Task',
      ':PROPERTIES:',
      ':ID: combo-1',
      ':HANDLE: combo-1',
      ':END:',
      '** Criteria',
      '- Combo checks',
      '** Evidences',
      '*** [PASS] 2026-12-03T00:00:00.000Z Old pass not reusable',
      ':PROPERTIES:',
      ':ID: f935feeb-3d46-5503-aff3-1532676ba2af',
      ':SLUG: rec-04',
      ':RESULT: pass',
      ':CRITERIA_SHA256: 0000000000000000000000000000000000000000000000000000000000000000',
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Old pass recorded before split.',
      '* TODO Downstream Task',
      ':PROPERTIES:',
      ':ID: down-1',
      ':HANDLE: down-1',
      ':DEPENDS_ON: combo-1',
      ':END:',
      '** Criteria',
      '- Down checks',
      '* DONE Completed Task',
      ':PROPERTIES:',
      ':ID: done-1',
      ':HANDLE: done-1',
      ':END:',
      '',
    ].join('\r\n');
    await fs.writeFile(tasksFile, initial, 'utf-8');
    const run = (args: string[]) =>
      runCLI(['task', ...args, '--change', 'leaf-split', '--json'], { cwd: rootDir });

    // Clean TODO leaf splits without minting a second container parent.
    const cleanPreview = await run([
      'split',
      'id:clean-1',
      '--mode',
      'children',
      '--into',
      JSON.stringify({ id: 'a', title: 'Sub A', criteria: '- Crit A' }),
      '--into',
      JSON.stringify({ id: 'b', title: 'Sub B', criteria: '- Crit B' }),
      '--preview',
    ]);
    expect(cleanPreview.exitCode).toBe(0);
    const cleanJson = JSON.parse(cleanPreview.stdout);
    expect(cleanJson.details.parentTaskId).toBeUndefined();
    expect(cleanJson.details.acceptanceTaskId).toBeUndefined();

    // Missing redirect rejects sibling split without touching file; DONE target rejects cleanly.
    const rawBeforeErrors = await fs.readFile(tasksFile, 'utf-8');
    const missingRedirect = await run([
      'split',
      'id:combo-1',
      '--mode',
      'siblings',
      '--into',
      JSON.stringify({ id: 's1', title: 'Sib 1', criteria: '- S1' }),
      '--into',
      JSON.stringify({ id: 's2', title: 'Sib 2', criteria: '- S2' }),
      '--preview',
    ]);
    expect(missingRedirect.exitCode).toBe(1);
    expect(JSON.parse(missingRedirect.stdout).status[0].code).toBe('split_redirect_required');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(rawBeforeErrors);

    const doneSplit = await run([
      'split',
      'id:done-1',
      '--mode',
      'children',
      '--into',
      JSON.stringify({ id: 'x1', title: 'X1', criteria: '- X1' }),
      '--into',
      JSON.stringify({ id: 'x2', title: 'X2', criteria: '- X2' }),
      '--preview',
    ]);
    expect(doneSplit.exitCode).toBe(1);
    expect(JSON.parse(doneSplit.stdout).status[0].code).toBe('cannot_split_task');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(rawBeforeErrors);

    // Valid sibling split preserves historical evidence without turning it into pass evidence.
    const siblingArgs = [
      'split',
      'id:combo-1',
      '--mode',
      'siblings',
      '--into',
      JSON.stringify({ id: 's1', title: 'Sib 1', description: 'Sib 1 direct', criteria: '- S1' }),
      '--into',
      JSON.stringify({ id: 's2', title: 'Sib 2', description: 'Sib 2 direct', criteria: '- S2' }),
      '--redirect',
      'id:down-1=s1,s2',
    ];
    const sibPreview = await run([...siblingArgs, '--preview']);
    expect(sibPreview.exitCode, sibPreview.stderr + sibPreview.stdout).toBe(0);
    const sibPreviewJson = JSON.parse(sibPreview.stdout);
    const sibCommit = await run([...siblingArgs, '--preview-hash', sibPreviewJson.previewHash]);
    expect(sibCommit.exitCode, sibCommit.stderr + sibCommit.stdout).toBe(0);

    const afterSib = await fs.readFile(tasksFile, 'utf-8');
    expect(afterSib).toContain('** Historical Evidence');
    expect(afterSib).toContain('Source task: id:combo-1');
    expect(afterSib).toContain('Old pass not reusable');
    const [s1Id, s2Id] = sibPreviewJson.details.newTaskIds as [string, string];
    expect(JSON.parse((await run(['show', `id:${s1Id}`])).stdout).task.evidence).toBeUndefined();
    expect(JSON.parse((await run(['show', `id:${s2Id}`])).stdout).task.evidence).toBeUndefined();
    expect(JSON.parse((await run(['show', 'id:down-1', '--hierarchy'])).stdout).task.dependencyTasks).toEqual([
      { id: s1Id },
      { id: s2Id },
    ]);
  }, 25_000);
});

describe('tspec task editing CLI commands (unified commit graph refresh)', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-cli-commit-graph-'));
    changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000014',
        'slug: demo',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    sourcePath = path.join(changeDir, 'tasks.org');
    const doneSha = computeCriteriaSha256('Base passes');
    await fs.writeFile(
      sourcePath,
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* DONE Base',
        ':PROPERTIES:',
        ':ID: base',
        ':HANDLE: base',
        ':END:',
        '** Criteria',
        'Base passes',
        '** Evidences',
        '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
        ':PROPERTIES:',
        ':ID: 86f1ce10-a5ce-5ece-b811-4ae758630860',
        ':SLUG: rec-05',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${doneSha}`,
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        'Base verified.',
        '* TODO Build',
        ':PROPERTIES:',
        ':ID: build',
        ':HANDLE: build',
        ':END:',
        '** TODO Core Impl',
        ':PROPERTIES:',
        ':ID: impl',
        ':HANDLE: impl',
        ':DEPENDS_ON: base',
        ':END:',
        '* TODO Verify',
        ':PROPERTIES:',
        ':ID: verify',
        ':HANDLE: verify',
        ':END:',
        '** TODO Independent Check',
        ':PROPERTIES:',
        ':ID: check',
        ':HANDLE: check',
        ':END:',
        '* TODO Removable',
        ':PROPERTIES:',
        ':ID: extra',
        ':HANDLE: extra',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it.each<{ label: string; args: string[] }>([
    {
      label: 'create',
      args: ['create', '--id', '2.2', '--title', 'New Leaf', '--description', 'New work', '--criteria', 'Passes'],
    },
    {
      label: 'edit',
      args: ['edit', 'id:impl', '--title', 'Updated Implement', '--criteria', 'Updated criterion'],
    },
    {
      label: 'move',
      args: ['move', 'id:extra', '--before', 'id:impl'],
    },
    {
      label: 'reorder',
      args: ['reorder', 'id:base', 'id:verify', 'id:build', 'id:extra'],
    },
    {
      label: 'split',
      args: [
        'split',
        'id:check',
        '--mode',
        'children',
        '--into',
        JSON.stringify({ id: 'v1', title: 'Part 1', criteria: 'C1' }),
        '--into',
        JSON.stringify({ id: 'v2', title: 'Part 2', criteria: 'C2', dependsOn: ['v1'] }),
      ],
    },
    {
      label: 'remove',
      args: ['remove', 'id:extra'],
    },
  ])('$label refreshes task-graph.json cleanly on commit and leaves preview non-writing via CLI', async ({ args }) => {
    const initialSha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
    const initialGraphPath = resolveOrgTaskGraphPaths(changeDir, 'tasks.org', { sourceSha256: initialSha }).graphPath;
    await expect(fs.stat(path.join(changeDir, 'task-graph.json'))).rejects.toMatchObject({ code: 'ENOENT' });

    const run = (subArgs: string[]) => runCLI(['task', ...subArgs, '--change', 'demo', '--json'], { cwd });

    const preview = await run([...args, '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const previewJson = JSON.parse(preview.stdout);
    await expect(fs.stat(initialGraphPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const commit = await run([...args, '--preview-hash', previewJson.previewHash]);
    expect(commit.exitCode, commit.stderr + commit.stdout).toBe(0);
    const commitJson = JSON.parse(commit.stdout);
    const committedSha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
    const committedGraphPath = resolveOrgTaskGraphPaths(changeDir, 'tasks.org', { sourceSha256: committedSha }).graphPath;
    expect(commitJson.graph).toEqual({
      path: expect.any(String),
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
      status: 'refreshed',
      persisted: true,
    });
    expect(await fs.realpath(commitJson.graph.path)).toBe(await fs.realpath(committedGraphPath));
    expect(
      validatePersistedOrgTaskGraph(await fs.readFile(committedGraphPath, 'utf-8'), {
        sourcePath: 'tasks.org',
        sourceSha256: committedSha,
      }).valid
    ).toBe(true);
    expect((await run(['next'])).exitCode).toBe(0);
  });
});

describe('task next --start role contracts', () => {
  let rootDir: string;
  let tasksFile: string;
  const tasksSource = [
    '#+TITLE: Role Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
    '* TODO Role Leaf',
    ':PROPERTIES:',
    ':ID: role-leaf',
    ':END:',
    'Implement the leaf.',
    '',
    '** Criteria',
    'Leaf passes.',
    '',
  ].join('\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-role-start-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'role-start');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    tasksFile = path.join(dir, 'tasks.org');
    await fs.writeFile(tasksFile, tasksSource, 'utf-8');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('returns the solo contract by default in JSON and at the end of the text', async () => {
    const jsonRun = await runCLI(
      ['task', 'next', '--start', '--change', 'role-start', '--json'],
      { cwd: rootDir }
    );
    expect(jsonRun.exitCode, jsonRun.stderr + jsonRun.stdout).toBe(0);
    const payload = JSON.parse(jsonRun.stdout);
    expect(payload.role).toBe('solo');
    const contractLines = (payload.roleContract as string).split('\n').filter(Boolean);
    expect(contractLines.length).toBeGreaterThanOrEqual(5);
    expect(contractLines.length).toBeLessThanOrEqual(10);
    expect(await fs.readFile(tasksFile, 'utf-8')).toContain('* DOING Role Leaf');
  });

  it('prints start guidance and a clear next --start hint for manual task start', async () => {
    const result = await runCLI(
      ['task', 'start', 'id:role-leaf', '--change', 'role-start'],
      { cwd: rootDir }
    );
    expect(result.exitCode, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain('Confirm leaf scope and criteria');
    expect(result.stdout).toContain('split/insert tasks if needed');
    expect(result.stdout).toContain('keep docs living, use Org syntax.');
    expect(result.stdout).toContain('Use tspec task next --start --change role-start --json');
    expect(result.stdout).not.toContain('### Role Contract');
  });

  it('renders the selected role card without an Org syntax card and rejects unknown roles', async () => {
    const originalCwd = process.cwd();
    process.chdir(rootDir);
    try {
      const lines: string[] = [];
      const spy = vi
        .spyOn(console, 'log')
        .mockImplementation((...args: unknown[]) => {
          lines.push(args.join(' '));
        });
      await taskMutateCommand({ type: 'start-next' }, { change: 'role-start', role: 'executor' });
      spy.mockRestore();

      const output = lines.join('\n');
      expect(output).toContain('### Role Contract (executor)');
      expect(output).not.toContain('<syntax_hint>');
      // The card is the last thing the command prints.
      expect(output.trimEnd().split(/\r?\n/).at(-1)).toContain('three parts');

      const jsonLines: string[] = [];
      const jsonSpy = vi
        .spyOn(console, 'log')
        .mockImplementation((...args: unknown[]) => {
          jsonLines.push(args.join(' '));
        });
      await taskMutateCommand(
        { type: 'start-next' },
        { change: 'role-start', role: 'verifier', json: true }
      );
      jsonSpy.mockRestore();
      const payload = JSON.parse(jsonLines.join('\n'));
      expect(payload.role).toBe('verifier');
      const verifierContractLines = (payload.roleContract as string).split('\n').filter(Boolean);
      expect(verifierContractLines.length).toBeGreaterThanOrEqual(5);
      expect(verifierContractLines.length).toBeLessThanOrEqual(10);
      expect(payload.roleContract).toContain('do not modify business source');
      expect(payload.roleContract).toContain('tspec task accept');
      expect(payload.roleContract).toContain('tspec task reject');
      expect(payload.roleContract).toContain(':DRIVER:');
    } finally {
      vi.restoreAllMocks();
      process.chdir(originalCwd);
    }

    const before = await fs.readFile(tasksFile, 'utf-8');
    await expect(
      taskMutateCommand({ type: 'start-next' }, { change: 'role-start', role: 'auditor' })
    ).rejects.toThrow(/solo, planner, executor, verifier/);
    // Rejected before the write lock, so the file keeps its state.
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(before);
  });
});

describe('org-task-editing (workflow-v1 create anchors)', () => {
  let rootDir: string;
  let tasksFile: string;
  const anchorSource = [
    '#+TITLE: Anchor Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
    '* TODO First',
    ':PROPERTIES:',
    ':ID: first',
    ':HANDLE: first',
    ':END:',
    '** Criteria',
    'First passes',
    '',
    '* TODO Second',
    ':PROPERTIES:',
    ':ID: second',
    ':HANDLE: second',
    ':END:',
    '** TODO Second A',
    ':PROPERTIES:',
    ':ID: second-a',
    ':HANDLE: second-a',
    ':END:',
    '** TODO Second B',
    ':PROPERTIES:',
    ':ID: second-b',
    ':HANDLE: second-b',
    ':END:',
    '',
    '* TODO Third',
    ':PROPERTIES:',
    ':ID: third',
    ':HANDLE: third',
    ':DEPENDS_ON: second',
    ':END:',
    '** Criteria',
    'Third passes',
    '',
  ].join('\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-create-anchor-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'anchor-demo');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    tasksFile = path.join(dir, 'tasks.org');
    await fs.writeFile(tasksFile, anchorSource, 'utf-8');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const run = (args: string[]) =>
    runCLI(['task', ...args, '--change', 'anchor-demo', '--json'], { cwd: rootDir });

  async function previewAndApply(args: string[]) {
    const preview = await run([...args, '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const previewJson = JSON.parse(preview.stdout);
    expect(previewJson.preview).toBe(true);
    expect(previewJson.applied).toBe(false);
    const applied = await run([...args, '--preview-hash', previewJson.previewHash]);
    expect(applied.exitCode, applied.stderr + applied.stdout).toBe(0);
    const appliedJson = JSON.parse(applied.stdout);
    expect(appliedJson.applied).toBe(true);
    return { previewJson, appliedJson };
  }

  it('inserts a new task after a stable id anchor without touching existing identities', async () => {
    const applied = await run([
      'create',
      '--after',
      'id:second',
      '--title',
      'Inserted after second',
      '--criteria',
      'Inserted passes',
    ]);
    expect(applied.exitCode, applied.stderr + applied.stdout).toBe(0);
    const payload = JSON.parse(applied.stdout);
    expect(payload.applied).toBe(true);
    expect(payload.details.after).toBe('second');
    expect(payload.details.position).toBe('3');

    const content = await fs.readFile(tasksFile, 'utf-8');
    const insertedAt = content.indexOf('* TODO Inserted after second');
    expect(insertedAt).toBeGreaterThan(content.indexOf('** TODO Second B'));
    expect(insertedAt).toBeLessThan(content.indexOf('* TODO Third'));
    expect(content).toContain(':ID: second\n');
    expect(content).toContain(':ID: third\n');
    expect(content).toContain(':DEPENDS_ON: second\n');

    const listed = await run(['tree', '--depth', '99', '--identity-ids', '--hierarchy', '--dispatch']);
    expect(listed.exitCode, listed.stderr + listed.stdout).toBe(0);
    expect(flattenTaskTreeNodes(JSON.parse(listed.stdout).nodes)).toMatchObject([
      { id: 'first' },
      { id: 'second' },
      { id: 'second-a' },
      { id: 'second-b' },
      { id: payload.details.orgId },
      { id: 'third' },
    ]);
  });

  it('inserts a new task before a positional anchor only after a matching preview hash', async () => {
    const refused = await run(['create', '--before', '2', '--title', 'Anchor at two']);
    expect(refused.exitCode).toBe(1);
    const refusedStatus = JSON.parse(refused.stdout).status[0];
    expect(refusedStatus.code).toBe('position_preview_required');
    expect(refusedStatus.message).toContain('id:<org-id>');
    expect(refusedStatus.message).toContain('--before');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(anchorSource);

    // Plain text failure keeps the pasteable hint on stderr.
    const textFailure = await runCLI(
      ['task', 'create', '--change', 'anchor-demo', '--before', '2', '--title', 'Anchor at two'],
      { cwd: rootDir }
    );
    expect(textFailure.exitCode).toBe(1);
    expect(textFailure.stderr + textFailure.stdout).toContain('id:<org-id>');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(anchorSource);

    const { appliedJson } = await previewAndApply([
      'create',
      '--before',
      '2',
      '--title',
      'Becomes two',
      '--criteria',
      'Becomes two passes',
    ]);
    expect(appliedJson.details.position).toBe('2');

    const content = await fs.readFile(tasksFile, 'utf-8');
    expect(content.indexOf('* TODO Becomes two')).toBeLessThan(
      content.indexOf('* TODO Second')
    );
    expect(content).toContain(':ID: second\n');
    const listed = await run(['tree', '--depth', '99', '--identity-ids', '--hierarchy', '--dispatch']);
    expect(listed.exitCode, listed.stderr + listed.stdout).toBe(0);
    expect(flattenTaskTreeNodes(JSON.parse(listed.stdout).nodes)).toMatchObject([
      { id: 'first' },
      { id: appliedJson.details.orgId },
      { id: 'second' },
      { id: 'second-a' },
      { id: 'second-b' },
      { id: 'third' },
    ]);
  });

  it('rejects conflicting placement flags without touching the file', async () => {
    for (const args of [
      ['create', '--id', '4', '--after', 'id:second', '--title', 'Both'],
      ['create', '--id', '4', '--before', 'id:second', '--title', 'Both'],
      ['create', '--before', 'id:first', '--after', 'id:second', '--title', 'Both'],
    ]) {
      const res = await run(args);
      expect(res.exitCode, res.stderr + res.stdout).toBe(1);
      expect(JSON.parse(res.stdout).status[0].code).toBe('conflicting_position');
      expect(await fs.readFile(tasksFile, 'utf-8')).toBe(anchorSource);
    }

    const missing = await run(['create', '--title', 'Nowhere']);
    expect(missing.exitCode).toBe(1);
    expect(JSON.parse(missing.stdout).status[0].code).toBe('missing_position');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(anchorSource);
  });

  it('rejects an anchored insert that would invert DEPENDS_ON order and names both tasks', async () => {
    const res = await run([
      'create',
      '--before',
      'id:third',
      '--title',
      'Depends on the task after it',
      '--depends-on',
      'id:third',
    ]);
    expect(res.exitCode, res.stderr + res.stdout).toBe(1);
    const status = JSON.parse(res.stdout).status[0];
    expect(status.code).toBe('dependency_conflict');
    expect(status.message).toMatch(/Dependency conflict: task '[0-9a-f-]{36}'/);
    expect(status.message).toContain("'third'");
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(anchorSource);
  });

  it('treats a subtask anchor as the parent for the inserted task', async () => {
    const { appliedJson } = await previewAndApply([
      'create',
      '--before',
      '2.2',
      '--title',
      'Inserted between children',
      '--criteria',
      'Between passes',
    ]);
    expect(appliedJson.details.position).toBe('2.2');
    expect(appliedJson.details.parentPosition).toBe('2');

    const content = await fs.readFile(tasksFile, 'utf-8');
    const inserted = content.indexOf('** TODO Inserted between children');
    expect(inserted).toBeGreaterThan(content.indexOf('** TODO Second A'));
    expect(inserted).toBeLessThan(content.indexOf('** TODO Second B'));
    const listed = await run(['tree', '--depth', '99', '--identity-ids', '--hierarchy', '--dispatch']);
    expect(listed.exitCode, listed.stderr + listed.stdout).toBe(0);
    expect(flattenTaskTreeNodes(JSON.parse(listed.stdout).nodes)).toMatchObject([
      { id: 'first' },
      { id: 'second' },
      { id: 'second-a' },
      { id: appliedJson.details.orgId },
      { id: 'second-b' },
      { id: 'third' },
    ]);
  });
});

describe('org-task-editing (workflow-v1 create under a DONE parent)', () => {
  let rootDir: string;
  let tasksFile: string;
  const reopenSource = [
    '#+TITLE: Reopen Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
    '* DONE Finished phase',
    ':PROPERTIES:',
    ':ID: phase',
    ':HANDLE: phase',
    ':END:',
    'Phase summary stays verbatim.',
    '** Criteria',
    'Phase acceptance stays verbatim.',
    '** Evidences',
    '*** [PASS] 2026-01-02T03:04:05.000Z Phase verified',
    ':PROPERTIES:',
    ':ID: d7db1978-6e7e-5c41-969a-99b8862d2ff8',
    ':SLUG: rec-06',
    ':RESULT: pass',
    ':END:',
    'Phase proof stays verbatim.',
    '** DONE Phase child one',
    ':PROPERTIES:',
    ':ID: phase-one',
    ':HANDLE: phase-one',
    ':END:',
    '*** Criteria',
    'Child one passes.',
    '*** Evidences',
    '**** [PASS] 2026-01-02T03:04:06.000Z Child one verified',
    ':PROPERTIES:',
    ':ID: a971c475-c2f6-563d-bacf-b84c83019edc',
    ':SLUG: rec-07',
    ':RESULT: pass',
    ':END:',
    'Child one proof.',
    '',
    '* CANCELLED Halted phase',
    ':PROPERTIES:',
    ':ID: halted',
    ':HANDLE: halted',
    ':END:',
    '** CANCELLED Halted child',
    ':PROPERTIES:',
    ':ID: halted-child',
    ':HANDLE: halted-child',
    ':END:',
    '',
    '* TODO Later work',
    ':PROPERTIES:',
    ':ID: later',
    ':HANDLE: later',
    ':END:',
    '** Criteria',
    'Later passes.',
    '',
  ].join('\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-create-reopen-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'reopen-demo');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    tasksFile = path.join(dir, 'tasks.org');
    await fs.writeFile(tasksFile, reopenSource, 'utf-8');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const run = (args: string[]) =>
    runCLI(['task', ...args, '--change', 'reopen-demo', '--json'], { cwd: rootDir });

  it('creates under a DONE parent, reopens it in one write, and reports it in JSON and text', async () => {
    const created = await run([
      'create',
      '--id',
      '1.2',
      '--title',
      'Reopened child',
      '--criteria',
      'Reopened child passes.',
    ]);
    expect(created.exitCode, created.stderr + created.stdout).toBe(0);
    const payload = JSON.parse(created.stdout);
    expect(payload.applied).toBe(true);
    expect(payload.details.position).toBe('1.2');
    expect(payload.details.parentPosition).toBe('1');
    expect(payload.details.reopenedParents).toEqual([
      { orgId: 'phase', position: '1', from: 'DONE', to: 'DOING' },
    ]);
    expect(payload.summary).toMatch(/Reopened parent task '1'/);
    expect(payload.summary).toContain(':ID: phase');
    expect(payload.summary).toContain('from DONE to DOING');

    const content = await fs.readFile(tasksFile, 'utf-8');
    expect(content).toContain('* DOING Finished phase\n');
    expect(content).not.toContain('* DONE Finished phase');
    expect(content).toContain('* CANCELLED Halted phase\n');

    const beforeSegment = reopenSource.slice(
      reopenSource.indexOf('* DONE Finished phase'),
      reopenSource.indexOf('** DONE Phase child one')
    );
    const afterSegment = content.slice(
      content.indexOf('* DOING Finished phase'),
      content.indexOf('** DONE Phase child one')
    );
    expect(afterSegment).toBe(
      beforeSegment.replace('* DONE Finished phase', '* DOING Finished phase')
    );
    expect(content).not.toContain(':RESULT: reopened');

    const listed = await run(['tree', '--depth', '99', '--identity-ids', '--hierarchy', '--dispatch']);
    expect(listed.exitCode, listed.stderr + listed.stdout).toBe(0);
    expect(flattenTaskTreeNodes(JSON.parse(listed.stdout).nodes)).toMatchObject([
      { id: 'phase', state: 'DOING' },
      { id: 'phase-one', state: 'DONE' },
      { id: payload.details.orgId, state: 'TODO' },
      { id: 'halted', state: 'CANCELLED' },
      { id: 'halted-child', state: 'CANCELLED' },
      { id: 'later', state: 'TODO' },
    ]);

    // Plain text output must carry the forced notice too.
  });

  it('reports the reopened parent in plain text output', async () => {
    const text = await runCLI(
      [
        'task',
        'create',
        '--change',
        'reopen-demo',
        '--before',
        'id:phase-one',
        '--title',
        'Second reopened child',
        '--criteria',
        'Second child passes.',
      ],
      { cwd: rootDir }
    );
    expect(text.exitCode, text.stderr + text.stdout).toBe(0);
    expect(text.stdout).toMatch(/Reopened parent task '1'/);
    expect(text.stdout).toContain(':ID: phase');
    expect(text.stdout).toContain('from DONE to DOING');

    const content = await fs.readFile(tasksFile, 'utf-8');
    expect(content).toContain('* DOING Finished phase\n');
    expect(content.indexOf('** TODO Second reopened child')).toBeLessThan(
      content.indexOf('** DONE Phase child one')
    );
  });

  it('lists the reopened parent in the preview and applies exactly the previewed change', async () => {
    const args = [
      'create',
      '--before',
      'id:phase-one',
      '--title',
      'Previewed child',
      '--criteria',
      'Previewed child passes.',
    ];
    const preview = await run([...args, '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const previewJson = JSON.parse(preview.stdout);
    expect(previewJson.preview).toBe(true);
    expect(previewJson.applied).toBe(false);
    expect(previewJson.details.reopenedParents).toEqual([
      { orgId: 'phase', position: '1', from: 'DONE', to: 'DOING' },
    ]);
    expect(previewJson.summary).toMatch(/Reopened parent task '1'/);
    expect(previewJson.summary).toContain(':ID: phase');
    expect(previewJson.diff).toContain('- * DONE Finished phase');
    expect(previewJson.diff).toContain('+ * DOING Finished phase');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(reopenSource);

    const applied = await run([...args, '--preview-hash', previewJson.previewHash]);
    expect(applied.exitCode, applied.stderr + applied.stdout).toBe(0);
    const appliedJson = JSON.parse(applied.stdout);
    expect(appliedJson.applied).toBe(true);
    expect(appliedJson.summary).toBe(previewJson.summary);
    expect(appliedJson.details).toEqual(previewJson.details);

    const content = await fs.readFile(tasksFile, 'utf-8');
    expect(content).toContain('* DOING Finished phase\n');
    const inserted = content.indexOf('** TODO Previewed child');
    expect(inserted).toBeGreaterThan(content.indexOf('** Evidences'));
    expect(inserted).toBeLessThan(content.indexOf('** DONE Phase child one'));
  });

  it('still refuses a CANCELLED parent with both supported exits', async () => {
    for (const args of [
      ['create', '--id', '2.2', '--title', 'Nope'],
      ['create', '--before', 'id:halted-child', '--title', 'Nope'],
    ]) {
      const res = await run(args);
      expect(res.exitCode, res.stderr + res.stdout).toBe(1);
      const status = JSON.parse(res.stdout).status[0];
      expect(status.code).toBe('parent_closed');
      expect(status.message).toContain('CANCELLED');
      expect(status.message).toContain('tspec task reopen');
      expect(status.message).toMatch(/next open parent/);
      expect(status.fix).toContain('tspec task reopen');
      expect(status.fix).toMatch(/next open parent/);
      expect(await fs.readFile(tasksFile, 'utf-8')).toBe(reopenSource);
    }

    const textFailure = await runCLI(
      ['task', 'create', '--change', 'reopen-demo', '--id', '2.2', '--title', 'Nope'],
      { cwd: rootDir }
    );
    expect(textFailure.exitCode).toBe(1);
    expect(textFailure.stderr).toContain('tspec task reopen');
    expect(textFailure.stderr).toMatch(/next open parent/);
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(reopenSource);
  });

  it('still refuses moving a task into a closed parent', async () => {
    for (const args of [
      ['move', 'id:later', '--before', 'id:phase-one'],
      ['move', 'id:later', '--before', 'id:halted-child'],
    ]) {
      const res = await run(args);
      expect(res.exitCode, res.stderr + res.stdout).toBe(1);
      const status = JSON.parse(res.stdout).status[0];
      expect(status.code).toBe('parent_closed');
      expect(status.message).toContain('closed parent');
      expect(await fs.readFile(tasksFile, 'utf-8')).toBe(reopenSource);
    }
  });
});

describe('tspec task accept/cancel/abort newlyReady hints', () => {
  let rootDir: string;
  let tasksFile: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-newly-ready-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'ready-demo');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    tasksFile = path.join(dir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  function buildVerifiedLeaf(
    id: string,
    title: string,
    criteria: string,
    opts?: { dependsOn?: string; files?: string; state?: string }
  ): string[] {
    const sha = computeCriteriaSha256(criteria);
    return [
      `* ${opts?.state ?? 'TODO'} ${title}`,
      ':PROPERTIES:',
      `:ID: ${id}`,
      ':DRIVER: driver-1',
      ...(opts?.dependsOn ? [`:DEPENDS_ON: ${opts.dependsOn}`] : []),
      ...(opts?.files ? [`:FILES: ${opts.files}`] : []),
      ':END:',
      '** Criteria',
      criteria,
      '** Evidences',
      '*** [PASS] 2026-12-20T00:00:00.000Z Verified',
      ':PROPERTIES:',
      ':ID: 95c91161-3a55-567c-808d-114a79a92f12',
      ':SLUG: rec-08',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-12-20T00:00:00.000Z',
      ':END:',
      'Verified work.',
    ];
  }

  it('lists newlyReady leaf with wave in JSON and text on task accept, and omits it on preview or rejection', async () => {
    await fs.writeFile(
      tasksFile,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        ...buildVerifiedLeaf('task-a', 'Leaf A', 'A passes', { files: 'src/a.ts', state: 'VERIFY' }),
        '* TODO Leaf B',
        ':PROPERTIES:',
        ':ID: task-b',
        ':DEPENDS_ON: task-a',
        ':FILES: src/b.ts',
        ':END:',
        '** Criteria',
        'B passes',
        '* TODO Leaf C',
        ':PROPERTIES:',
        ':ID: task-c',
        ':FILES: src/c.ts',
        ':END:',
        '** Criteria',
        'C passes',
        '',
      ].join('\n'),
      'utf-8'
    );

    const preview = await runCLI(
      ['task', 'accept', 'id:task-a', '--recorder', 'tester-1', '--change', 'ready-demo', '--preview', '--json'],
      { cwd: rootDir }
    );
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    expect(JSON.parse(preview.stdout)).not.toHaveProperty('newlyReady');

    const previewText = await runCLI(
      ['task', 'accept', 'id:task-a', '--recorder', 'tester-1', '--change', 'ready-demo', '--preview'],
      { cwd: rootDir }
    );
    expect(previewText.exitCode, previewText.stderr + previewText.stdout).toBe(0);
    expect(previewText.stdout).not.toContain('Newly unblocked tasks');
    expect(previewText.stdout).not.toContain('No newly unblocked tasks');

    const rejected = await runCLI(
      ['task', 'accept', 'id:task-c', '--recorder', 'tester-1', '--change', 'ready-demo', '--json'],
      { cwd: rootDir }
    );
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stdout).not.toContain('newlyReady');

    const doneJsonRes = await runCLI(
      ['task', 'accept', 'id:task-a', '--recorder', 'tester-1', '--change', 'ready-demo', '--json'],
      { cwd: rootDir }
    );
    expect(doneJsonRes.exitCode, doneJsonRes.stderr + doneJsonRes.stdout).toBe(0);
    const doneJson = JSON.parse(doneJsonRes.stdout);
    expect(doneJson.newlyReady).toEqual([
      { id: 'task-b', title: 'Leaf B', wave: 1 },
    ]);

    // Text output when finishing task-a on a fresh copy reports the newly unblocked leaf and wave.
    await fs.writeFile(
      tasksFile,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        ...buildVerifiedLeaf('task-a', 'Leaf A', 'A passes', { files: 'src/a.ts', state: 'VERIFY' }),
        '* TODO Leaf B',
        ':PROPERTIES:',
        ':ID: task-b',
        ':DEPENDS_ON: task-a',
        ':FILES: src/b.ts',
        ':END:',
        '** Criteria',
        'B passes',
        '',
      ].join('\n'),
      'utf-8'
    );
    const doneTextRes = await runCLI(
      ['task', 'accept', 'id:task-a', '--recorder', 'tester-1', '--change', 'ready-demo'],
      { cwd: rootDir }
    );
    expect(doneTextRes.exitCode, doneTextRes.stderr + doneTextRes.stdout).toBe(0);
    expect(doneTextRes.stdout).toContain('Newly unblocked tasks:');
    expect(doneTextRes.stdout).toContain('- Leaf B (id:task-b) [wave 1]');
  });

  it('reports newlyReady accurately for accept, cancel, and abort under existing dependency semantics', async () => {
    await fs.writeFile(
      tasksFile,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        ...buildVerifiedLeaf('leaf-done', 'Finish Me', 'Done passes', { state: 'VERIFY' }),
        '* TODO Cancel Target',
        ':PROPERTIES:',
        ':ID: leaf-cancel',
        ':END:',
        '* TODO Dependent On Cancel',
        ':PROPERTIES:',
        ':ID: dep-cancel',
        ':DEPENDS_ON: leaf-cancel',
        ':END:',
        '* TODO Abort Target',
        ':PROPERTIES:',
        ':ID: leaf-abort',
        ':END:',
        '* TODO Dependent On Abort',
        ':PROPERTIES:',
        ':ID: dep-abort',
        ':DEPENDS_ON: leaf-abort',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );

    const doneRes = await runCLI(
      ['task', 'accept', 'id:leaf-done', '--recorder', 'tester-1', '--change', 'ready-demo', '--json'],
      { cwd: rootDir }
    );
    expect(doneRes.exitCode, doneRes.stderr + doneRes.stdout).toBe(0);
    expect(JSON.parse(doneRes.stdout).newlyReady).toEqual([]);

    const cancelRes = await runCLI(
      ['task', 'cancel', 'id:leaf-cancel', '--reason', 'Out of scope', '--change', 'ready-demo', '--json'],
      { cwd: rootDir }
    );
    expect(cancelRes.exitCode, cancelRes.stderr + cancelRes.stdout).toBe(0);
    expect(JSON.parse(cancelRes.stdout).newlyReady).toEqual([
      { id: 'dep-cancel', title: 'Dependent On Cancel', wave: 1 },
    ]);

    const abortTextRes = await runCLI(
      ['task', 'abort', 'id:leaf-abort', '--reason', 'Upstream failure', '--change', 'ready-demo'],
      { cwd: rootDir }
    );
    expect(abortTextRes.exitCode, abortTextRes.stderr + abortTextRes.stdout).toBe(0);
    expect(abortTextRes.stdout).not.toContain('Newly unblocked tasks');
    expect(abortTextRes.stdout).not.toContain('No newly unblocked tasks');
    expect(abortTextRes.stdout).toContain('Blocked downstream tasks:');
    expect(abortTextRes.stdout).toContain('- Dependent On Abort (id:dep-abort)');
    expect(abortTextRes.stdout).toContain('aborted dependency');

    // JSON abort returns blockedDownstream without newlyReady; aborting an isolated leaf returns [].
    await fs.writeFile(
      tasksFile,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '* TODO Abort Root',
        ':PROPERTIES:',
        ':ID: abort-root',
        ':END:',
        '* TODO Blocked Leaf',
        ':PROPERTIES:',
        ':ID: blocked-leaf',
        ':DEPENDS_ON: abort-root',
        ':END:',
        '* TODO Standalone Abort',
        ':PROPERTIES:',
        ':ID: abort-alone',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );
    const abortJsonRes = await runCLI(
      ['task', 'abort', 'id:abort-root', '--reason', 'API down', '--change', 'ready-demo', '--json'],
      { cwd: rootDir }
    );
    expect(abortJsonRes.exitCode, abortJsonRes.stderr + abortJsonRes.stdout).toBe(0);
    const abortJson = JSON.parse(abortJsonRes.stdout);
    expect(abortJson).not.toHaveProperty('newlyReady');
    expect(abortJson.blockedDownstream).toEqual([
      {
        id: 'blocked-leaf',
        title: 'Blocked Leaf',
        reason: 'aborted dependency; reopen, cancel, or adjust dependencies',
      },
    ]);

    const abortAloneJsonRes = await runCLI(
      ['task', 'abort', 'id:abort-alone', '--reason', 'No longer needed', '--change', 'ready-demo', '--json'],
      { cwd: rootDir }
    );
    expect(abortAloneJsonRes.exitCode, abortAloneJsonRes.stderr + abortAloneJsonRes.stdout).toBe(0);
    const abortAloneJson = JSON.parse(abortAloneJsonRes.stdout);
    expect(abortAloneJson).not.toHaveProperty('newlyReady');
    expect(abortAloneJson.blockedDownstream).toEqual([]);
  });

  it('documents JSON --into schema, two-step preview flow, and actionable split/preview errors', async () => {
    const splitHelp = await runCLI(['task', 'split', '--help'], { cwd: rootDir });
    expect(splitHelp.exitCode, splitHelp.stderr).toBe(0);
    expect(splitHelp.stdout).not.toContain('<id>=<title>');
    expect(splitHelp.stdout).toContain('"criteria"');
    expect(splitHelp.stdout).toContain('Example: --into');
    expect(splitHelp.stdout).toContain('Step 1 (required):');
    expect(splitHelp.stdout).toContain('Step 2 (required):');
    expect(splitHelp.stdout).toContain('--preview-hash <hash>');

    for (const subcommand of ['create', 'edit', 'move', 'remove', 'reorder']) {
      const help = await runCLI(['task', subcommand, '--help'], { cwd: rootDir });
      expect(help.exitCode, `${subcommand}: ${help.stderr}`).toBe(0);
      const normalized = help.stdout.replace(/\s+/g, ' ');
      expect(normalized, subcommand).toContain('--preview');
      expect(normalized, subcommand).toContain('--preview-hash <hash>');
      expect(normalized, subcommand).toContain('two-step --preview then --preview-hash <hash>');
    }

    await fs.writeFile(
      tasksFile,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '* TODO Split Me',
        ':PROPERTIES:',
        ':ID: split-target',
        ':END:',
        '** Criteria',
        'Original passes.',
        '',
      ].join('\n'),
      'utf-8'
    );

    const missingCriteriaRes = await runCLI(
      [
        'task',
        'split',
        'id:split-target',
        '--change',
        'ready-demo',
        '--mode',
        'children',
        '--into',
        'a=First part',
        '--into',
        'b=Second part',
        '--preview',
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(missingCriteriaRes.exitCode).toBe(1);
    const missingCriteriaStatus = JSON.parse(missingCriteriaRes.stdout).status[0];
    expect(missingCriteriaStatus.code).toBe('missing_criteria');
    expect(missingCriteriaStatus.message).toContain('--into \'{"id":"a","title":"Part A","criteria":"Tests pass"}\'');
    expect(missingCriteriaStatus.fix).toContain('"criteria"');

    const insufficientRes = await runCLI(
      [
        'task',
        'split',
        'id:split-target',
        '--change',
        'ready-demo',
        '--mode',
        'children',
        '--into',
        '{"id":"a","title":"First","criteria":"Pass"}',
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(insufficientRes.exitCode).toBe(1);
    const insufficientStatus = JSON.parse(insufficientRes.stdout).status[0];
    expect(insufficientStatus.code).toBe('insufficient_split_parts');
    expect(insufficientStatus.fix).not.toContain('<id>=<title>');
    expect(insufficientStatus.fix).toContain('"criteria"');

    const previewRequiredRes = await runCLI(
      [
        'task',
        'split',
        'id:split-target',
        '--change',
        'ready-demo',
        '--mode',
        'children',
        '--into',
        '{"id":"a","title":"First","criteria":"Pass"}',
        '--into',
        '{"id":"b","title":"Second","criteria":"Pass"}',
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(previewRequiredRes.exitCode).toBe(1);
    const previewRequiredStatus = JSON.parse(previewRequiredRes.stdout).status[0];
    expect(previewRequiredStatus.code).toBe('split_preview_required');
    expect(previewRequiredStatus.message).toContain('tspec task split id:split-target');
    expect(previewRequiredStatus.message).toContain('--preview-hash <hash>');
    expect(previewRequiredStatus.fix).toContain('--preview');
  });
});
