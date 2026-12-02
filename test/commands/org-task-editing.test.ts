import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

describe('openspec task editing CLI commands', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const initialSource = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '',
    '* Build',
    '** DONE Base setup',
    ':PROPERTIES:',
    ':TASK_ID: 1.1',
    ':END:',
    '*** 描述',
    'Base description',
    '*** 验收标准',
    'Base ready',
    '*** 验收结果',
    '**** DONE Recorded verification',
    '  kept verbatim',
    '',
    '** TODO Core work',
    ':PROPERTIES:',
    ':TASK_ID: 1.2',
    ':DEPENDS_ON: 1.1',
    ':END:',
    '*** 描述',
    'Core work',
    '*** 验收标准',
    'Core passes',
    '',
    '** TODO Downstream',
    ':PROPERTIES:',
    ':TASK_ID: 1.3',
    ':DEPENDS_ON: 1.2',
    ':END:',
    '*** 描述',
    'Depends on 1.2',
    '*** 验收标准',
    'Downstream passes',
    '',
  ].join('\n');

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-edit-cmd-'));
    changeDir = path.join(cwd, 'openspec', 'changes', 'demo');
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
      '--group',
      'Build',
      '--depends-on',
      '1.3',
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
        '--group',
        'Build',
        '--depends-on',
        '1.4',
        '--json',
      ],
      { cwd }
    );
    expect(directRes.exitCode, directRes.stderr + directRes.stdout).toBe(0);
    expect(JSON.parse(directRes.stdout).applied).toBe(true);

    const listRes = await runCLI(['task', 'list', '--change', 'demo', '--json'], { cwd });
    expect(JSON.parse(listRes.stdout).tasks.map((t: { id: string }) => t.id)).toEqual([
      '1.1',
      '1.2',
      '1.3',
      '1.4',
      '1.5',
    ]);
  });

  it('protects existing task positions in targets, dependencies, anchors, and evidence writes', async () => {
    const first = '* TODO First\n:PROPERTIES:\n:ID: first\n:END:\n** Acceptance Criteria\nFirst passes\n';
    const second = '* TODO Second\n:PROPERTIES:\n:ID: second\n:END:\n** Acceptance Criteria\nSecond passes\n';
    const flags = ['--change', 'demo', '--json'];
    const run = (args: string[]) => runCLI(['task', ...args, ...flags], { cwd });
    await fs.writeFile(sourcePath, first + second);
    const edit = ['edit', '1', '--title', 'Renamed'];
    const preview = await run([...edit, '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    await fs.writeFile(sourcePath, second + first);
    const stale = await run([...edit, '--preview-hash', JSON.parse(preview.stdout).previewHash]);
    expect(stale.exitCode).toBe(1);
    expect(JSON.parse(stale.stdout).status[0].code).toBe('preview_hash_mismatch');
    for (const args of [edit, ['edit', 'id:first', '--depends-on', '1'], ['move', 'id:first', '--after', '1']]) {
      const result = await run(args);
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].code).toBe('position_preview_required');
    }
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(second + first);
    expect((await run(['edit', 'id:first', '--title', 'Renamed'])).exitCode).toBe(0);
    const evidenceArgs = ['evidence', '2', '--result', 'pass', '--body', 'Actual check'];
    const evidencePreview = await run([...evidenceArgs, '--preview']);
    expect(evidencePreview.exitCode, evidencePreview.stderr + evidencePreview.stdout).toBe(0);
    const applied = await run([...evidenceArgs, '--preview-hash', JSON.parse(evidencePreview.stdout).previewHash]);
    expect(applied.exitCode, applied.stderr + applied.stdout).toBe(0);
    expect(JSON.parse(applied.stdout).applied).toBe(true);
    const result = await fs.readFile(sourcePath, 'utf8');
    expect(result).toContain(second + '* TODO Renamed\n:PROPERTIES:\n:ID: first');
    expect(result).toContain('Actual check');
  });

  it('migrates legacy IDs and dependencies only from a valid explicit preview', async () => {
    const existing = 'FB01D60D-29EC-4D20-8EFF-FCFBF70410B3';
    const legacy = '\uFEFF' + [
      '#+TITLE: Tasks', '* Phase', '** DONE Base', ':PROPERTIES:', ':TASK_ID: 0.1', `:ID: ${existing}`, ':END:',
      '*** Evidence', '**** [PASS] Original record', 'Reference to 0.1 is history.',
      '** TODO Follow-up', ':PROPERTIES:', ':TASK_ID: 1.2a', ':DEPENDS_ON: 0.1', ':END:', '',
    ].join('\r\n');
    const args = ['task', 'migrate-ids', '--change', 'demo', '--json'];
    await fs.writeFile(sourcePath, legacy);
    expect((await runCLI(args, { cwd })).exitCode).toBe(1);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(legacy);
    const previewResult = await runCLI([...args, '--preview'], { cwd });
    expect(previewResult.exitCode, previewResult.stderr + previewResult.stdout).toBe(0);
    const preview = JSON.parse(previewResult.stdout);
    expect(preview.details.mapping).toEqual([
      { legacyId: '0.1', orgId: existing, position: '1.1' },
      { legacyId: '1.2a', orgId: expect.stringMatching(/^[0-9a-f-]{36}$/), position: '1.2' },
    ]);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(legacy);
    const commit = ['--preview-hash', preview.previewHash];
    await fs.writeFile(sourcePath, legacy + '\r\n');
    const stale = await runCLI([...args, ...commit], { cwd });
    expect(JSON.parse(stale.stdout).status[0].code).toBe('preview_hash_mismatch');
    await fs.writeFile(sourcePath, legacy);
    const applied = await runCLI([...args, ...commit], { cwd });
    expect(applied.exitCode, applied.stderr + applied.stdout).toBe(0);
    expect(JSON.parse(applied.stdout).details.mapping).toEqual(preview.details.mapping);
    const migrated = await fs.readFile(sourcePath, 'utf8');
    expect(migrated.startsWith('\uFEFF')).toBe(true);
    expect(migrated).not.toMatch(/(?<!\r)\n/);
    expect(migrated).not.toContain(':TASK_ID:');
    expect(migrated).toContain(`:DEPENDS_ON: ${existing}`);
    expect(migrated).toContain('**** [PASS] Original record\r\nReference to 0.1 is history.\r\n');
    expect(JSON.parse((await runCLI(args, { cwd })).stdout).applied).toBe(false);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(migrated);
    for (const invalid of [legacy.replace(':DEPENDS_ON: 0.1', ':DEPENDS_ON: unknown'), legacy.replace(':TASK_ID: 1.2a', ':TASK_ID: 0.1')]) {
      await fs.writeFile(sourcePath, invalid);
      const rejected = await runCLI([...args, '--preview'], { cwd });
      expect(rejected.exitCode).toBe(1);
      expect(await fs.readFile(sourcePath, 'utf8')).toBe(invalid);
    }
  });

  it('reports current positions after moving a subtree and reordering siblings without rewriting references', async () => {
    const native = [
      '* Phase', '** DONE Base', ':PROPERTIES:', ':ID: base', ':END:',
      '** TODO Parent', ':PROPERTIES:', ':ID: parent', ':DEPENDS_ON: base', ':END:',
      '*** TODO Child', ':PROPERTIES:', ':ID: child', ':END:',
      '**** Evidence', '***** [PASS] Historical record', 'Preserve the evidence body.',
      '** TODO Independent', ':PROPERTIES:', ':ID: independent', ':END:',
      '* Destination', '',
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
    const moved = await run(['move', 'id:parent', '--group', 'Destination']);
    expect(moved.exitCode, moved.stdout + moved.stderr).toBe(0);
    expect(JSON.parse(moved.stdout).details.positionChanges).toEqual([
      { orgId: 'parent', from: '1.3', to: '2.1' },
      { orgId: 'child', from: '1.3.1', to: '2.1.1' },
    ]);
    const changed = await fs.readFile(sourcePath, 'utf8');
    expect(changed).toContain(':DEPENDS_ON: base');
    expect(changed).toContain('***** [PASS] Historical record\nPreserve the evidence body.');
    const shown = await run(['show', 'id:child']);
    expect(JSON.parse(shown.stdout).task).toMatchObject({ orgId: 'child', position: '2.1.1' });
  });

  it('protects an entire task subtree from unsafe removal', async () => {
    const parent = '* TODO Parent\n:PROPERTIES:\n:ID: parent\n:END:\n';
    const child = '** TODO Child\n:PROPERTIES:\n:ID: child\n:END:\n';
    const next = '* TODO Next\n:PROPERTIES:\n:ID: next\n:END:\n';
    const args = ['task', 'remove', 'id:parent', '--change', 'demo', '--json'];
    const refused = [
      [child.replace('TODO', 'DOING'), next, 'cannot_remove_started'],
      [child.replace('TODO', 'CANCELLED'), next, 'cannot_remove_started'],
      [child + '*** Evidence\nHistorical check\n', next, 'cannot_remove_with_evidence'],
      [child, next.replace(':END:', ':DEPENDS_ON: child\n:END:'), 'cannot_remove_referenced'],
    ];
    for (const [descendant, downstream, code] of refused) {
      const current = parent + descendant + downstream;
      await fs.writeFile(sourcePath, current);
      const result = await runCLI([...args, '--preview'], { cwd });
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].code).toBe(code);
      expect(await fs.readFile(sourcePath, 'utf8')).toBe(current);
    }
    await fs.writeFile(sourcePath, parent + child + next);
    const preview = await runCLI([...args, '--preview'], { cwd });
    const { previewHash, details } = JSON.parse(preview.stdout);
    expect(details.removed).toEqual([{ orgId: 'parent', position: '1' }, { orgId: 'child', position: '1.1' }]);
    expect(details.positionChanges).toEqual([{ orgId: 'next', from: '2', to: '1' }]);
    const applied = await runCLI([...args, '--preview-hash', previewHash], { cwd });
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(next);
  });

  it('splits a native leaf into children while preserving its acceptance and downstream references', async () => {
    const native = [
      '* DOING Parent', ':PROPERTIES:', ':ID: parent', ':END:',
      '** Acceptance Criteria', 'Overall behavior works', '** Evidence', '*** [PASS] Original record',
      '* TODO Downstream', ':PROPERTIES:', ':ID: downstream', ':DEPENDS_ON: parent', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, native);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    const part = (id: string) => JSON.stringify({ id, title: id, criteria: `Verify ${id}` });
    const args = ['split', 'id:parent', '--mode', 'children', '--into', part('First'), '--into', part('Second')];
    const previewResult = await run([...args, '--preview']);
    expect(previewResult.exitCode, previewResult.stdout + previewResult.stderr).toBe(0);
    const preview = JSON.parse(previewResult.stdout);
    expect((await run(args)).exitCode).toBe(1);
    const revised = native.replace('Overall behavior works', 'Overall behavior still works');
    await fs.writeFile(sourcePath, revised);
    expect((await run([...args, '--preview-hash', preview.previewHash])).exitCode).toBe(1);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(revised);
    await fs.writeFile(sourcePath, native);
    const applied = await run([...args, '--preview-hash', preview.previewHash]);
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0);
    expect(JSON.parse(applied.stdout).details.newTaskIds).toEqual(preview.details.newTaskIds);
    const { tasks } = JSON.parse((await run(['list'])).stdout);
    expect(tasks.map(({ position, orgId, state }: { position: string; orgId: string; state: string }) => [position, orgId, state])).toEqual([
      ['1', 'parent', 'DOING'], ['1.1', preview.details.newTaskIds[0], 'TODO'],
      ['1.2', preview.details.newTaskIds[1], 'TODO'], ['2', 'downstream', 'TODO'],
    ]);
    const changed = await fs.readFile(sourcePath, 'utf8');
    expect(changed).toContain('Overall behavior works\n** Evidence\n*** [PASS] Original record\n');
    expect(changed).toContain(':DEPENDS_ON: parent');
    expect(changed).toContain('*** Acceptance Criteria\nVerify First');
  });

  it('requires an explicit redirect for every downstream reference when replacing a native task with siblings', async () => {
    const native = [
      '* TODO Combined', ':PROPERTIES:', ':ID: combined', ':END:',
      '** Acceptance Criteria', 'Old criterion', '** Evidence', '*** DONE Historical heading', 'Original note',
      '* TODO Deliver A', ':PROPERTIES:', ':ID: down-a', ':DEPENDS_ON: combined', ':END:',
      '* TODO Deliver B', ':PROPERTIES:', ':ID: down-b', ':DEPENDS_ON: combined', ':END:', '',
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
    const show = async (id: string) => JSON.parse((await run(['show', `id:${id}`, '--sections', 'all'])).stdout).task;
    expect((await show('down-a')).dependencyTasks).toEqual([{ orgId: a, position: '1' }]);
    expect((await show('down-b')).dependencyTasks).toEqual([{ orgId: b, position: '2' }]);
    const result = await show(a);
    expect(result.state).toBe('TODO');
    expect(result.evidence).toBeUndefined();
    expect(result.custom).toEqual([{ title: 'Historical Evidence', content: 'Source task: id:combined\n*** DONE Historical heading\nOriginal note\n' }]);
  });

  it('emits a scope review only when starting actually changes a native task to DOING', async () => {
    const native = [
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
    expect(JSON.parse(started.stdout)).toMatchObject({ applied: true, details: { state: 'DOING', guidance: { code: 'review_task_granularity' } } });
    const current = await fs.readFile(sourcePath, 'utf8');
    expect(current).toBe(native.replace('* TODO First', '* DOING First'));
    const again = await run(['start', 'id:first']);
    expect(again.exitCode, again.stderr + again.stdout).toBe(0);
    expect(JSON.parse(again.stdout)).toMatchObject({ applied: false, details: { state: 'DOING' } });
    expect(JSON.parse(again.stdout).details.guidance).toBeUndefined();
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(current);
  });

  it('cancels a leaf with a reason without overwriting history or treating cancellation as delivery', async () => {
    const native = [
      '* DONE Delivered', ':PROPERTIES:', ':ID: delivered', ':END:',
      '* DOING Optional', ':PROPERTIES:', ':ID: optional', ':END:', '** Evidence', '*** [FAIL] Historical check', 'Preserve history',
      '* TODO Dependent', ':PROPERTIES:', ':ID: dependent', ':DEPENDS_ON: optional', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, native);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    expect((await run(['cancel', 'id:optional', '--reason', ' '])).exitCode).toBe(1);
    expect(JSON.parse((await run(['cancel', 'id:delivered', '--reason', 'No'])).stdout).status[0].code).toBe('task_done');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
    const cancelled = await run(['cancel', 'id:optional', '--reason', 'No longer in scope']);
    expect(cancelled.exitCode, cancelled.stdout + cancelled.stderr).toBe(0);
    expect(JSON.parse(cancelled.stdout)).toMatchObject({ applied: true, details: { state: 'CANCELLED', dependentTaskIds: ['dependent'] } });
    const after = await fs.readFile(sourcePath, 'utf8');
    expect(after).toContain('* CANCELLED Optional');
    expect(after).toContain('*** [FAIL] Historical check\nPreserve history\n');
    expect(after).toContain('** Cancellation\nRecorded at:');
    expect(after).toContain('No longer in scope');
    expect(after).not.toContain('[PASS]');
    expect(JSON.parse((await run(['cancel', 'id:optional', '--reason', 'Replacement reason'])).stdout).applied).toBe(false);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(after);
  });

  it('requires a current preview before cancelling a parent and its unfinished descendants', async () => {
    const source = [
      '* DOING Parent', ':PROPERTIES:', ':ID: parent', ':END:',
      '** DONE Delivered', ':PROPERTIES:', ':ID: delivered', ':END:', '*** Evidence', '**** [PASS] Preserve delivered work',
      '** TODO Pending', ':PROPERTIES:', ':ID: pending', ':END:',
      '*** DOING Grandchild', ':PROPERTIES:', ':ID: grandchild', ':END:',
      '* TODO Dependent', ':PROPERTIES:', ':ID: dependent', ':DEPENDS_ON: grandchild', ':END:', '',
    ].join('\n');
    await fs.writeFile(sourcePath, source);
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });
    const args = ['cancel', 'id:parent', '--reason', 'Drop this work'];
    expect(JSON.parse((await run(args)).stdout).status[0].code).toBe('cancel_preview_required');
    const preview = await run([...args, '--preview']);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const { previewHash, details } = JSON.parse(preview.stdout);
    expect(details.cancelled.map(({ orgId }: { orgId: string }) => orgId)).toEqual(['parent', 'pending', 'grandchild']);
    expect(details.dependentTaskIds).toEqual(['dependent']);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(source);
    await fs.writeFile(sourcePath, source + '\n');
    expect(JSON.parse((await run([...args, '--preview-hash', previewHash])).stdout).status[0].code).toBe('preview_hash_mismatch');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(source + '\n');
    await fs.writeFile(sourcePath, source);
    const applied = await run([...args, '--preview-hash', previewHash]);
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0);
    expect(JSON.parse(applied.stdout).details).toEqual(details);
    const updated = await fs.readFile(sourcePath, 'utf8');
    expect(updated).toContain('** DONE Delivered');
    expect(updated).toContain('**** [PASS] Preserve delivered work');
    expect(updated).toContain('* TODO Dependent\n:PROPERTIES:\n:ID: dependent\n:DEPENDS_ON: grandchild');
    expect(updated.match(/Cancellation\nRecorded at:/g)).toHaveLength(3);
    const allCancelled = ['* DOING Parent', ':PROPERTIES:', ':ID: parent', ':END:', '** TODO Only child', ':PROPERTIES:', ':ID: child', ':END:', ''].join('\n');
    await fs.writeFile(sourcePath, allCancelled);
    expect((await run(['cancel', 'id:child', '--reason', 'No delivery'])).exitCode).toBe(0);
    expect((await fs.readFile(sourcePath, 'utf8')).startsWith('* DOING Parent\n')).toBe(true);
  });

  it('supports edit without structural confirm and preserves DONE status and raw evidence', async () => {
    const editRes = await runCLI(
      [
        'task',
        'edit',
        '1.1',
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
      ['task', 'show', '1.1', '--change', 'demo', '--sections', 'all', '--json'],
      { cwd }
    );
    const task = JSON.parse(showRes.stdout).task;
    expect(task.state).toBe('DONE');
    expect(task.title).toBe('Updated base setup');
    expect(task.evidence).toContain('**** DONE Recorded verification\n  kept verbatim');
    expect(task.custom).toEqual([{ title: 'Notes', content: 'Added context\n\n' }]);
  });

  it('rejects non-spec-driven-org changes and failed mutations without mutating files', async () => {
    const mdDir = path.join(cwd, 'openspec', 'changes', 'md-change');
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
        id: '1.9',
        title: 'Direct TTY task',
        group: 'Build',
      });

      expect(confirmPromptSpy).not.toHaveBeenCalled();
      const updated = await fs.readFile(sourcePath, 'utf-8');
      expect(updated).toContain(':TASK_ID: 1.9');
      expect(updated).toContain('** TODO Direct TTY task');
      logSpy.mockRestore();
    } finally {
      process.exitCode = undefined;
      process.chdir(previousCwd);
    }
  });

  it('initializes missing tasks.org on Day-0 task create --preview and apply while rejecting non-create on missing file', async () => {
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
    expect(previewJson.diff).toContain('+ #+TITLE: Tasks');
    expect(previewJson.diff).toContain('+ * TODO Bootstrap');
    await expect(fs.stat(sourcePath)).rejects.toMatchObject({ code: 'ENOENT' });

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
    const current = await fs.readFile(sourcePath, 'utf8');
    const closed = current.replace('* TODO Bootstrap', '* CANCELLED Bootstrap');
    await fs.writeFile(sourcePath, closed);
    const rejected = await check('1.1');
    expect(JSON.parse(rejected.stdout).status[0].code).toBe('parent_closed');
    const rejectedCreate = await runCLI(createArgs.map((arg) => arg === '1' ? '1.1' : arg), { cwd });
    expect(JSON.parse(rejectedCreate.stdout).status[0].code).toBe('parent_closed');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(closed);
    await fs.writeFile(sourcePath, current);

    const listRes = await runCLI(['task', 'list', '--change', 'demo', '--json'], { cwd });
    expect(listRes.exitCode).toBe(0);
    const listJson = JSON.parse(listRes.stdout);
    expect(listJson.tasks).toHaveLength(1);
    expect(listJson.tasks[0]).toMatchObject({ id: '1', position: '1', orgId: applyJson.details.orgId, title: 'Bootstrap', state: 'TODO' });
  });
});
