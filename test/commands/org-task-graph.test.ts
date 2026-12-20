import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import {
  ORG_TASK_GRAPH_FILENAME,
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphPaths,
} from '../../src/core/org-task-graph-store.js';
import { runCLI } from '../helpers/run-cli.js';

function makePassBlock(stars: string, criteriaText: string, recordedAt = '2026-12-03T00:00:00.000Z'): string[] {
  const sha = computeCriteriaSha256(criteriaText);
  const sub = `${stars}*`;
  return [
    `${stars} Evidence`,
    `${sub} [PASS] ${recordedAt} Verified`,
    ':PROPERTIES:',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${sha}`,
    `:RECORDED_AT: ${recordedAt}`,
    ':END:',
    'Checks passed',
  ];
}

describe('openspec task next --runnable CLI', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const changeFlags = ['--change', 'graph-demo'];

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-graph-cli-')));
    changeDir = path.join(cwd, 'openspec', 'changes', 'graph-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('inspects the full graph in text and JSON, separates startable/resumable/blocked leaves, preserves CRLF+BOM, and leaves single task next intact', async () => {
    const lfContent = [
      '#+TITLE: Task Graph CLI Demo',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Upstream Parent',
      ':PROPERTIES:',
      ':ID: p-up',
      ':END:',
      '** DONE Done Upstream',
      ':PROPERTIES:',
      ':ID: l-up-done',
      ':END:',
      '*** Acceptance Criteria',
      '- Upstream leaf done',
      ...makePassBlock('***', '- Upstream leaf done'),
      '** TODO Pending Upstream',
      ':PROPERTIES:',
      ':ID: l-up-todo',
      ':END:',
      '* TODO Blocked Subtree',
      ':PROPERTIES:',
      ':ID: p-blocked',
      ':DEPENDS_ON: p-up',
      ':END:',
      '** TODO Blocked Shallow Leaf',
      ':PROPERTIES:',
      ':ID: l-b-shallow',
      ':END:',
      '** TODO Nested Subparent',
      ':PROPERTIES:',
      ':ID: p-b-nested',
      ':END:',
      '*** DOING Resumable? No Blocked',
      ':PROPERTIES:',
      ':ID: l-b-deep',
      ':END:',
      '* CANCELLED Dropped Leaf',
      ':PROPERTIES:',
      ':ID: l-cancel',
      ':END:',
      '** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Dropped requirement',
      '* TODO Blocked By Cancelled And Missing',
      ':PROPERTIES:',
      ':ID: l-wait-bad',
      ':DEPENDS_ON: l-cancel, missing-node',
      ':END:',
      '* TODO Self Locked Parent',
      ':PROPERTIES:',
      ':ID: p-self',
      ':DEPENDS_ON: l-self',
      ':END:',
      '** TODO Self Locked Leaf',
      ':PROPERTIES:',
      ':ID: l-self',
      ':END:',
      '* TODO Later Independent Branch',
      ':PROPERTIES:',
      ':ID: p-later',
      ':END:',
      '** TODO Later Startable Leaf',
      ':PROPERTIES:',
      ':ID: l-later-start',
      ':DEPENDS_ON: l-up-done',
      ':END:',
      '** DOING Later Resumable Leaf',
      ':PROPERTIES:',
      ':ID: l-later-resume',
      ':END:',
      '',
    ].join('\n');

    const rawBytes = Buffer.from('\uFEFF' + lfContent.replace(/\n/g, '\r\n'), 'utf8');
    await fs.writeFile(sourcePath, rawBytes);

    const firstJson = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
    expect(firstJson.exitCode, firstJson.stderr + firstJson.stdout).toBe(0);
    const secondJson = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
    expect(secondJson.exitCode, secondJson.stderr + secondJson.stdout).toBe(0);
    expect(secondJson.stdout).toBe(firstJson.stdout);

    const parsed = JSON.parse(firstJson.stdout);
    expect(parsed.runnable.state).toBe('runnable');
    expect(parsed.runnable.startable.map((item: { orgId: string }) => item.orgId)).toEqual([
      'l-up-todo',
      'l-later-start',
    ]);
    expect(parsed.runnable.resumable.map((item: { orgId: string }) => item.orgId)).toEqual([
      'l-later-resume',
    ]);
    expect(parsed.runnable.blocked.map((item: { orgId: string }) => item.orgId)).toEqual([
      'l-b-shallow',
      'l-b-deep',
      'l-wait-bad',
      'l-self',
    ]);

    const listedIds = [
      ...parsed.runnable.startable,
      ...parsed.runnable.resumable,
      ...parsed.runnable.blocked,
    ].map((item: { orgId: string }) => item.orgId);
    expect(listedIds).not.toContain('p-up');
    expect(listedIds).not.toContain('p-blocked');
    expect(listedIds).not.toContain('p-b-nested');
    expect(listedIds).not.toContain('p-later');

    const blockedById = new Map<string, { incomplete: string[]; unknown: string[]; reason?: string }>(
      parsed.runnable.blocked.map((item: { orgId: string; incomplete: string[]; unknown: string[]; reason?: string }) => [
        item.orgId,
        item,
      ])
    );
    expect(blockedById.get('l-b-deep')?.reason).toContain('inherited from ancestor 2 (id:p-blocked)');
    expect(blockedById.get('l-wait-bad')).toMatchObject({
      incomplete: [],
      unknown: ['id:missing-node'],
    });
    expect(blockedById.get('l-self')?.reason).toMatch(/cycle/i);

    const textRes = await runCLI(['task', 'next', '--runnable', ...changeFlags], { cwd });
    expect(textRes.exitCode, textRes.stderr + textRes.stdout).toBe(0);
    expect(textRes.stdout).toContain('Startable:');
    expect(textRes.stdout).toContain('1.2 TODO Pending Upstream (id:l-up-todo)');
    expect(textRes.stdout).toContain('6.1 TODO Later Startable Leaf (id:l-later-start)');
    expect(textRes.stdout).toContain('Resumable:');
    expect(textRes.stdout).toContain('6.2 DOING Later Resumable Leaf (id:l-later-resume)');
    expect(textRes.stdout).toContain('Blocked:');
    expect(textRes.stdout).toContain('id:missing-node');

    // Ordinary `task next` without `--runnable` still returns the single earliest leaf in document order.
    const singleNext = await runCLI(['task', 'next', ...changeFlags, '--json'], { cwd });
    expect(singleNext.exitCode, singleNext.stderr + singleNext.stdout).toBe(0);
    expect(JSON.parse(singleNext.stdout).next).toEqual({
      state: 'ready',
      taskId: '1.2',
      position: '1.2',
      orgId: 'l-up-todo',
      taskState: 'TODO',
    });

    // Source raw bytes (including BOM + CRLF) stay completely unmodified across read calls.
    expect(Buffer.compare(await fs.readFile(sourcePath), rawBytes)).toBe(0);
  });

  it('classifies aborted leaves as blocked, reports the aborted dependency, and counts them in ready output', async () => {
    const content = [
      '#+TITLE: Aborted Graph',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '* ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: l-fail',
      ':END:',
      '** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Upstream API removed',
      '* TODO Blocked By Aborted',
      ':PROPERTIES:',
      ':ID: l-blocked',
      ':DEPENDS_ON: l-fail',
      ':END:',
      '* TODO Independent Later',
      ':PROPERTIES:',
      ':ID: l-later',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, content, 'utf-8');

    const runnableRes = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
    expect(runnableRes.exitCode, runnableRes.stderr + runnableRes.stdout).toBe(0);
    const runnable = JSON.parse(runnableRes.stdout).runnable;
    expect(runnable.startable.map((item: { orgId: string }) => item.orgId)).toEqual(['l-later']);
    expect(runnable.blocked.map((item: { orgId: string }) => item.orgId)).toEqual([
      'l-fail',
      'l-blocked',
    ]);
    const blockedById = new Map(
      runnable.blocked.map((item: { orgId: string }) => [item.orgId, item])
    );
    expect(blockedById.get('l-fail')?.reason).toContain('ABORTED');
    expect(blockedById.get('l-blocked')?.incomplete).toContain('1 (id:l-fail, ABORTED)');
    expect(blockedById.get('l-blocked')?.reason).toContain('aborted dependency');
    expect(blockedById.get('l-blocked')?.blockedBy).toEqual([
      expect.objectContaining({ dependencyId: 'l-fail', reason: 'aborted' }),
    ]);

    const nextRes = await runCLI(['task', 'next', ...changeFlags, '--json'], { cwd });
    expect(nextRes.exitCode, nextRes.stderr + nextRes.stdout).toBe(0);
    expect(JSON.parse(nextRes.stdout).next).toEqual({
      state: 'blocked',
      taskId: '1',
      position: '1',
      orgId: 'l-fail',
      incomplete: [],
      unknown: [],
      reason: 'task is ABORTED; reopen, cancel, or adjust dependencies',
    });

    const readyRes = await runCLI(['task', 'ready', ...changeFlags, '--json'], { cwd });
    expect(readyRes.exitCode).toBe(1);
    const ready = JSON.parse(readyRes.stdout);
    expect(ready).toMatchObject({
      ready: false,
      total: 3,
      doneCount: 0,
      verifiedDoneCount: 0,
      cancelledCount: 0,
      abortedCount: 1,
      closedCount: 0,
    });
    expect(ready.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'incomplete_task',
          taskId: 'l-fail',
          message: expect.stringContaining('ABORTED'),
        }),
        expect.objectContaining({
          code: 'unsatisfied_dependency',
          taskId: 'l-blocked',
          message: expect.stringContaining('aborted'),
        }),
      ])
    );

    const readyText = await runCLI(['task', 'ready', ...changeFlags], { cwd });
    expect(readyText.exitCode).toBe(1);
    expect(readyText.stdout).toContain('aborted: 1');
  });

  it('shows heading and materialized states together, marks stale parents, and exports WAITING/ABORTED Mermaid labels', async () => {
    const content = [
      '#+TITLE: Materialized States',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '* DONE Parent Scope',
      ':PROPERTIES:',
      ':ID: p-stale',
      ':END:',
      '** ABORTED Failed Child',
      ':PROPERTIES:',
      ':ID: l-failed',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Upstream API removed',
      '** TODO Pending Child Two',
      ':PROPERTIES:',
      ':ID: l-two',
      ':END:',
      '** TODO Pending Child Three',
      ':PROPERTIES:',
      ':ID: l-three',
      ':END:',
      '** TODO Pending Child Four',
      ':PROPERTIES:',
      ':ID: l-four',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, content, 'utf-8');

    const cacheRoot = path.join(cwd, 'cache-root');
    const env = { OPENSPEC_CACHE_DIR: cacheRoot };
    const graphRes = await runCLI(['task', 'graph', ...changeFlags, '--json'], { cwd, env });
    expect(graphRes.exitCode, graphRes.stderr + graphRes.stdout).toBe(0);
    const graph = JSON.parse(graphRes.stdout).graph;
    expect(graph.sourceSha256).toBe(computeOrgTaskSourceSha256(Buffer.from(content, 'utf-8')));
    const parent = graph.nodes.find((node: { id: string }) => node.id === 'p-stale');
    expect(parent).toMatchObject({
      state: 'DONE',
      materializedState: 'WAITING',
      staleStates: true,
      summary: { leafCount: 4, closedLeafCount: 0 },
    });
    expect(
      graph.nodes.find((node: { id: string }) => node.id === 'l-failed')
    ).toMatchObject({
      state: 'ABORTED',
      materializedState: 'ABORTED',
      staleStates: false,
    });

    const cachedPath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
      env,
      sourceSha256: graph.sourceSha256,
    }).graphPath;
    const persisted = JSON.parse(await fs.readFile(cachedPath, 'utf-8'));
    expect(persisted.sourceSha256).toBe(graph.sourceSha256);
    expect(persisted.nodes.find((node: { taskId: string }) => node.taskId === 'p-stale')).toMatchObject({
      state: 'DONE',
      materializedState: 'WAITING',
    });
    await expect(fs.stat(path.join(changeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const textRes = await runCLI(['task', 'graph', ...changeFlags], { cwd });
    expect(textRes.exitCode, textRes.stderr + textRes.stdout).toBe(0);
    expect(textRes.stdout).toContain(
      '1 [parent] WAITING Parent Scope (id:p-stale; 0 delivered, 0 cancelled, 0/4 closed; stale_states (heading DONE))'
    );
    expect(textRes.stdout).toContain('1.1 [leaf] ABORTED Failed Child (id:l-failed; aborted');

    const mermaidRes = await runCLI(['task', 'graph', ...changeFlags, '--format', 'mermaid'], { cwd });
    expect(mermaidRes.exitCode, mermaidRes.stderr + mermaidRes.stdout).toBe(0);
    expect(mermaidRes.stdout).toContain('WAITING · stale_states (heading DONE)');
    expect(mermaidRes.stdout).toContain('ABORTED · Failed Child');
    expect(mermaidRes.stdout).toContain('legend_waiting');
    expect(mermaidRes.stdout).toContain('legend_aborted');
  });

  it('reflects same-position state and dependency edits immediately without stale cache', async () => {
    const initial = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Finished Prerequisite',
      ':PROPERTIES:',
      ':ID: l-pre',
      ':END:',
      '** Acceptance Criteria',
      '- Pre check',
      ...makePassBlock('**', '- Pre check'),
      '* TODO Consumer Task',
      ':PROPERTIES:',
      ':ID: l-consumer',
      ':DEPENDS_ON: l-pre',
      ':END:',
      '* DOING Active Leaf',
      ':PROPERTIES:',
      ':ID: l-active',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, initial, 'utf8');

    const beforeRes = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
    expect(beforeRes.exitCode, beforeRes.stderr + beforeRes.stdout).toBe(0);
    const beforeParsed = JSON.parse(beforeRes.stdout).runnable;
    expect(beforeParsed.startable.map((item: { orgId: string }) => item.orgId)).toEqual(['l-consumer']);
    expect(beforeParsed.resumable.map((item: { orgId: string }) => item.orgId)).toEqual(['l-active']);
    expect(beforeParsed.blocked).toEqual([]);

    // Reopen l-pre with --continue at the exact same position -> becomes resumable, blocks l-consumer.
    const reopenRes = await runCLI(
      ['task', 'reopen', 'id:l-pre', '--continue', '--reason', 'Regression found', ...changeFlags, '--json'],
      { cwd }
    );
    expect(reopenRes.exitCode, reopenRes.stderr + reopenRes.stdout).toBe(0);

    const afterReopen = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
    expect(afterReopen.exitCode, afterReopen.stderr + afterReopen.stdout).toBe(0);
    const afterReopenParsed = JSON.parse(afterReopen.stdout).runnable;
    expect(afterReopenParsed.startable).toEqual([]);
    expect(afterReopenParsed.resumable.map((item: { orgId: string }) => item.orgId)).toEqual([
      'l-pre',
      'l-active',
    ]);
    expect(afterReopenParsed.blocked).toMatchObject([
      {
        orgId: 'l-consumer',
        incomplete: ['1 (id:l-pre)'],
      },
    ]);

    // In-place edit without moving tasks removes DEPENDS_ON -> l-consumer becomes startable immediately.
    const currentText = await fs.readFile(sourcePath, 'utf8');
    await fs.writeFile(sourcePath, currentText.replace(':DEPENDS_ON: l-pre\n', ''), 'utf8');
    const afterDepEdit = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
    expect(afterDepEdit.exitCode, afterDepEdit.stderr + afterDepEdit.stdout).toBe(0);
    expect(JSON.parse(afterDepEdit.stdout).runnable.startable.map((item: { orgId: string }) => item.orgId)).toEqual([
      'l-consumer',
    ]);
  });

  it('starts the ready leaf with --runnable --start, rejects legacy formats, and supports --store from nested subdirectories', async () => {
    const valid = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Only Task',
      ':PROPERTIES:',
      ':ID: l-1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, valid, 'utf8');
    const beforeValid = await fs.readFile(sourcePath);

    const batchStart = await runCLI(['task', 'next', '--runnable', '--start', ...changeFlags, '--json'], { cwd });
    expect(batchStart.exitCode, batchStart.stderr).toBe(0);
    const batchJson = JSON.parse(batchStart.stdout);
    expect(batchJson.applied).toBe(true);
    expect((batchJson.details.started as Array<{ orgId: string }>).map((item) => item.orgId)).toEqual(['l-1']);
    expect(await fs.readFile(sourcePath, 'utf8')).toMatch(/\* DOING Only Task/);

    const legacy = [
      '* 1. Legacy Group',
      '** TODO Legacy Leaf',
      ':PROPERTIES:',
      ':ID: legacy-1',
      ':END:',
      '',
    ].join('\n');
    // Drop the graph written by the successful batch start so this checks a
    // rejected read creates none of its own.
    await fs.rm(path.join(changeDir, ORG_TASK_GRAPH_FILENAME), { force: true });
    await fs.writeFile(sourcePath, legacy, 'utf8');
    const legacyRes = await runCLI(['task', 'next', '--runnable', ...changeFlags], { cwd });
    expect(legacyRes.exitCode).toBe(1);
    expect(legacyRes.stderr + legacyRes.stdout).toContain('missing #+OPENSPEC_TASK_MODEL: leaf-v1 declaration');
    await expect(fs.stat(path.join(changeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({ code: 'ENOENT' });

    const storeRoot = path.join(cwd, 'ext-store');
    const nestedCwd = path.join(cwd, 'packages', 'deep', 'src');
    const env = {
      XDG_CONFIG_HOME: path.join(cwd, 'xdg-config'),
      XDG_DATA_HOME: path.join(cwd, 'xdg-data'),
      XDG_STATE_HOME: path.join(cwd, 'xdg-state'),
      XDG_CACHE_HOME: path.join(cwd, 'xdg-cache'),
      OPENSPEC_TELEMETRY: '0',
    };
    await fs.mkdir(storeRoot, { recursive: true });
    await fs.mkdir(nestedCwd, { recursive: true });
    expect(
      (await runCLI(['store', 'setup', 'ext', '--path', storeRoot, '--no-init-git', '--json'], { cwd, env })).exitCode
    ).toBe(0);

    const storeChange = path.join(storeRoot, 'openspec', 'changes', 'store-graph');
    const storeTasks = path.join(storeChange, 'tasks.org');
    await fs.mkdir(storeChange, { recursive: true });
    await fs.writeFile(path.join(storeChange, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(
      storeTasks,
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO External Startable',
        ':PROPERTIES:',
        ':ID: ext-1',
        ':END:',
        '',
      ].join('\n'),
      'utf8'
    );
    const beforeStoreBytes = await fs.readFile(storeTasks);

    const storeRes = await runCLI(
      ['task', 'next', '--runnable', '--change', 'store-graph', '--store', 'ext', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(storeRes.exitCode, storeRes.stderr + storeRes.stdout).toBe(0);
    const parsedStore = JSON.parse(storeRes.stdout);
    expect(parsedStore.root).toMatchObject({ source: 'store', store_id: 'ext' });
    expect(parsedStore.runnable.startable.map((item: { orgId: string }) => item.orgId)).toEqual(['ext-1']);
    expect(Buffer.compare(await fs.readFile(storeTasks), beforeStoreBytes)).toBe(0);
  });

  it('surfaces undelivered DONE and invalid CANCELLED leaves as blocked in text and JSON instead of swallowing them or reporting all_done', async () => {
    const mixedRepro = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Done Without Evidence',
      ':PROPERTIES:',
      ':ID: s1',
      ':END:',
      '** Acceptance Criteria',
      '- Needs proof',
      '* TODO Startable Task',
      ':PROPERTIES:',
      ':ID: r1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, mixedRepro, 'utf8');
    const beforeMixed = await fs.readFile(sourcePath);

    const mixedJsonRes = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
    expect(mixedJsonRes.exitCode, mixedJsonRes.stderr + mixedJsonRes.stdout).toBe(0);
    const mixedParsed = JSON.parse(mixedJsonRes.stdout).runnable;
    expect(mixedParsed.state).toBe('runnable');
    expect(mixedParsed.startable.map((item: { orgId: string }) => item.orgId)).toEqual(['r1']);
    expect(mixedParsed.blocked).toMatchObject([
      { orgId: 's1', state: 'DONE', deliveryReason: 'missing_evidence' },
    ]);
    expect(mixedParsed.blocked[0].reason).toContain('missing_evidence');

    const mixedTextRes = await runCLI(['task', 'next', '--runnable', ...changeFlags], { cwd });
    expect(mixedTextRes.exitCode, mixedTextRes.stderr + mixedTextRes.stdout).toBe(0);
    expect(mixedTextRes.stdout).toContain('Startable:');
    expect(mixedTextRes.stdout).toContain('2 TODO Startable Task (id:r1)');
    expect(mixedTextRes.stdout).toContain('Blocked:');
    expect(mixedTextRes.stdout).toContain('1 DONE Done Without Evidence (id:s1)');
    expect(mixedTextRes.stdout).toContain('missing_evidence');
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeMixed)).toBe(0);

    const failCriteria = '- Latest check must pass';
    const failSha = computeCriteriaSha256(failCriteria);
    const allBadClosed = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Done Missing Proof',
      ':PROPERTIES:',
      ':ID: d1',
      ':END:',
      '** Acceptance Criteria',
      '- Needs proof',
      '* DONE Done Latest Fail',
      ':PROPERTIES:',
      ':ID: d2',
      ':END:',
      '** Acceptance Criteria',
      failCriteria,
      '** Evidence',
      '*** [FAIL] 2026-12-03T00:00:00.000Z Failed check',
      ':PROPERTIES:',
      ':RESULT: fail',
      `:CRITERIA_SHA256: ${failSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Did not pass',
      '* CANCELLED Cancelled Without Reason',
      ':PROPERTIES:',
      ':ID: c1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, allBadClosed, 'utf8');
    const beforeAllBad = await fs.readFile(sourcePath);

    const allBadJsonRes = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
    expect(allBadJsonRes.exitCode, allBadJsonRes.stderr + allBadJsonRes.stdout).toBe(0);
    const allBadParsed = JSON.parse(allBadJsonRes.stdout).runnable;
    expect(allBadParsed.state).toBe('blocked');
    expect(allBadParsed.startable).toEqual([]);
    expect(allBadParsed.resumable).toEqual([]);
    expect(allBadParsed.blocked.map((item: { orgId: string; deliveryReason?: string }) => [item.orgId, item.deliveryReason])).toEqual([
      ['d1', 'missing_evidence'],
      ['d2', 'latest_not_pass'],
      ['c1', 'invalid_cancellation'],
    ]);

    const allBadTextRes = await runCLI(['task', 'next', '--runnable', ...changeFlags], { cwd });
    expect(allBadTextRes.exitCode, allBadTextRes.stderr + allBadTextRes.stdout).toBe(0);
    expect(allBadTextRes.stdout).not.toContain('All Org tasks are complete.');
    expect(allBadTextRes.stdout).toContain('missing_evidence');
    expect(allBadTextRes.stdout).toContain('latest_not_pass');
    expect(allBadTextRes.stdout).toContain('invalid_cancellation');
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeAllBad)).toBe(0);
  });

  it('leaves task next --runnable JSON without a waves field while keeping dispatch fields and omitting internal drawer properties unless --full is set', async () => {
    const content = [
      '#+TITLE: Runnable Contract Demo',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Alpha',
      ':PROPERTIES:',
      ':ID: l-alpha',
      ':FILES: src/alpha.ts',
      ':RESOURCES: db',
      ':DRIVER: orca',
      ':ROLE: executor',
      ':EFFORT: M',
      ':ACCEPTANCE: vitest alpha',
      ':OWNER: core',
      ':END:',
      '* DOING Beta',
      ':PROPERTIES:',
      ':ID: l-beta',
      ':FILES: src/beta.ts',
      ':END:',
      '* TODO Gamma',
      ':PROPERTIES:',
      ':ID: l-gamma',
      ':FILES: src/alpha.ts',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, content, 'utf8');

    const res = await runCLI(['task', 'next', '--runnable', ...changeFlags, '--json'], { cwd });
    expect(res.exitCode, res.stderr + res.stdout).toBe(0);
    const parsed = JSON.parse(res.stdout);

    expect(Object.keys(parsed).sort()).toEqual(['change', 'root', 'runnable']);
    expect(parsed).not.toHaveProperty('waves');
    expect(parsed.runnable).not.toHaveProperty('waves');
    expect(parsed.runnable.state).toBe('runnable');
    expect(parsed.runnable.startable.map((item: { orgId: string }) => item.orgId)).toEqual([
      'l-alpha',
      'l-gamma',
    ]);
    expect(parsed.runnable.resumable.map((item: { orgId: string }) => item.orgId)).toEqual(['l-beta']);
    expect(parsed.runnable.blocked).toEqual([]);
    expect(parsed.runnable.startable[0]).toEqual({
      id: '1',
      taskId: '1',
      position: '1',
      orgId: 'l-alpha',
      title: 'Alpha',
      state: 'TODO',
      files: ['src/alpha.ts'],
      resources: ['db'],
      driver: 'orca',
      taskRole: 'executor',
      effort: 'M',
    });
    expect(parsed.runnable.startable[0]).not.toHaveProperty('properties');
    expect(parsed.runnable.startable[0]).not.toHaveProperty('ACCEPTANCE');
    expect(parsed.runnable.startable[0]).not.toHaveProperty('OWNER');

    // Waves mode preserves dispatch fields without dumping unrelated internal properties.
    const wavesRes = await runCLI(
      ['task', 'next', '--runnable', '--waves', ...changeFlags, '--json'],
      { cwd }
    );
    expect(wavesRes.exitCode, wavesRes.stderr + wavesRes.stdout).toBe(0);
    const wavesParsed = JSON.parse(wavesRes.stdout);
    expect(wavesParsed.waves[0].tasks[0]).toEqual({
      id: '1',
      taskId: '1',
      position: '1',
      orgId: 'l-alpha',
      title: 'Alpha',
      state: 'TODO',
      files: ['src/alpha.ts'],
      resources: ['db'],
      driver: 'orca',
      taskRole: 'executor',
      effort: 'M',
    });
    expect(wavesParsed.waves[0].tasks[0]).not.toHaveProperty('properties');

    // `--full` expands the property drawer and hierarchy refs on runnable/wave entries.
    const wavesFullRes = await runCLI(
      ['task', 'next', '--runnable', '--waves', '--full', ...changeFlags, '--json'],
      { cwd }
    );
    expect(wavesFullRes.exitCode, wavesFullRes.stderr + wavesFullRes.stdout).toBe(0);
    const wavesFullParsed = JSON.parse(wavesFullRes.stdout);
    expect(wavesFullParsed.waves[0].tasks[0]).toMatchObject({
      orgId: 'l-alpha',
      files: ['src/alpha.ts'],
      resources: ['db'],
      driver: 'orca',
      taskRole: 'executor',
      effort: 'M',
      children: [],
      dependencyTasks: [],
      properties: {
        ID: 'l-alpha',
        FILES: 'src/alpha.ts',
        RESOURCES: 'db',
        DRIVER: 'orca',
        ROLE: 'executor',
        EFFORT: 'M',
        ACCEPTANCE: 'vitest alpha',
        OWNER: 'core',
      },
    });
  });
});

describe('openspec task graph CLI', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const changeFlags = ['--change', 'graph-view-demo'];

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-graph-view-')));
    changeDir = path.join(cwd, 'openspec', 'changes', 'graph-view-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.chmod(changeDir, 0o755).catch(() => undefined);
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('displays the exact same nodes, ownership, explicit edges, diagnostics, and summary in text and JSON without modifying CRLF+BOM tasks', async () => {
    const lfContent = [
      '#+TITLE: Task Graph View Demo',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Platform Root',
      ':PROPERTIES:',
      ':ID: p-root',
      ':END:',
      '** DONE Direct Verified Leaf',
      ':PROPERTIES:',
      ':ID: l-direct',
      ':END:',
      '*** Acceptance Criteria',
      '- Direct check',
      ...makePassBlock('***', '- Direct check'),
      '*** Custom Notes',
      'Keep custom notes out of graph nodes',
      '** TODO Whole Root Acceptance Leaf',
      ':PROPERTIES:',
      ':ID: l-accept',
      ':DEPENDS_ON: l-direct',
      ':END:',
      '*** Acceptance Criteria',
      '- Holistic check',
      '* TODO Consumer Parent',
      ':PROPERTIES:',
      ':ID: p-consumer',
      ':DEPENDS_ON: p-root',
      ':END:',
      '** DOING Active Deep Leaf',
      ':PROPERTIES:',
      ':ID: l-active',
      ':DEPENDS_ON: missing-dep',
      ':END:',
      '* CANCELLED Dropped Leaf',
      ':PROPERTIES:',
      ':ID: l-cancel',
      ':END:',
      '** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'No longer required',
      '',
    ].join('\n');

    const rawBytes = Buffer.from('\uFEFF' + lfContent.replace(/\n/g, '\r\n'), 'utf8');
    await fs.writeFile(sourcePath, rawBytes);

    const cacheRoot = path.join(cwd, 'cache-root');
    const env = { OPENSPEC_CACHE_DIR: cacheRoot };
    const jsonRes = await runCLI(['task', 'graph', ...changeFlags, '--json'], { cwd, env });
    expect(jsonRes.exitCode, jsonRes.stderr + jsonRes.stdout).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout);

    expect(parsed.change).toBe('graph-view-demo');
    expect(parsed.graph.nodes.map((node: { id: string }) => node.id)).toEqual([
      'p-root',
      'l-direct',
      'l-accept',
      'p-consumer',
      'l-active',
      'l-cancel',
    ]);

    // Default `task graph --json` returns minimal decision nodes without verbose evidence or drawer dumps.
    const byId = new Map<string, Record<string, unknown>>(
      parsed.graph.nodes.map((node: Record<string, unknown> & { id: string }) => [node.id, node])
    );
    expect(byId.get('p-root')?.role).toBe('parent');
    expect(byId.get('p-root')?.evidence).toBeUndefined();
    expect(byId.get('p-root')?.summary).toMatchObject({
      leafCount: 2,
      deliveredLeafCount: 1,
      incompleteLeafCount: 1,
    });
    expect(byId.get('l-direct')?.role).toBe('leaf');
    expect(byId.get('l-direct')).not.toHaveProperty('evidence');
    expect(byId.get('l-direct')).not.toHaveProperty('properties');
    expect(byId.get('l-direct')).not.toHaveProperty('entry');
    expect(byId.get('l-direct')).not.toHaveProperty('delivery');
    expect(parsed.graph).not.toHaveProperty('rootIds');

    // `--full` expands full node metadata including evidence, entry/delivery, hierarchy refs, and property drawer.
    const fullJsonRes = await runCLI(['task', 'graph', '--full', ...changeFlags, '--json'], { cwd, env });
    expect(fullJsonRes.exitCode, fullJsonRes.stderr + fullJsonRes.stdout).toBe(0);
    const fullParsed = JSON.parse(fullJsonRes.stdout);
    const fullById = new Map<string, Record<string, unknown>>(
      fullParsed.graph.nodes.map((node: Record<string, unknown> & { id: string }) => [node.id, node])
    );
    expect(fullById.get('l-direct')?.evidence).toContain('Checks passed');
    expect(fullById.get('l-direct')?.parent).toEqual({ orgId: 'p-root', position: '1' });
    expect(fullById.get('l-direct')?.properties).toEqual({ ID: 'l-direct' });
    expect(fullById.get('p-root')?.children).toEqual([
      { orgId: 'l-direct', position: '1.1' },
      { orgId: 'l-accept', position: '1.2' },
    ]);
    expect(fullById.get('l-accept')?.dependencyTasks).toEqual([
      { orgId: 'l-direct', position: '1.1' },
    ]);
    expect(fullParsed.graph.rootIds).toEqual(['p-root', 'p-consumer', 'l-cancel']);

    expect(parsed.graph.ownership).toEqual([
      { parentId: 'p-root', childId: 'l-direct', kind: 'owns' },
      { parentId: 'p-root', childId: 'l-accept', kind: 'owns' },
      { parentId: 'p-consumer', childId: 'l-active', kind: 'owns' },
    ]);
    expect(parsed.graph.edges).toEqual([
      { fromTaskId: 'l-accept', toTaskId: 'l-direct', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      { fromTaskId: 'p-consumer', toTaskId: 'p-root', kind: 'depends_on', resolved: true, fromRole: 'parent', toRole: 'parent' },
      { fromTaskId: 'l-active', toTaskId: 'missing-dep', kind: 'depends_on', resolved: false, fromRole: 'leaf' },
    ]);
    expect(parsed.graph.summary).toEqual({
      leafCount: 4,
      deliveredLeafCount: 1,
      cancelledLeafCount: 1,
      closedLeafCount: 2,
      incompleteLeafCount: 2,
    });
    expect(parsed.graph.diagnostics).toHaveLength(1);
    expect(parsed.graph.diagnostics[0]).toMatchObject({
      code: 'dangling_dependency',
      dependencyId: 'missing-dep',
    });

    const textRes = await runCLI(['task', 'graph', ...changeFlags], { cwd, env });
    expect(textRes.exitCode, textRes.stderr + textRes.stdout).toBe(0);
    expect(textRes.stdout).toContain('Nodes:');
    expect(textRes.stdout).toContain('1 [parent] DOING Platform Root (id:p-root; 1 delivered, 0 cancelled, 1/2 closed; stale_states (heading TODO))');
    expect(textRes.stdout).toContain('  - 1.1 [leaf] DONE Direct Verified Leaf (id:l-direct; delivered; parent: id:p-root)');
    expect(textRes.stdout).toContain('Ownership:');
    expect(textRes.stdout).toContain('1 (id:p-root) owns 1.1 (id:l-direct)');
    expect(textRes.stdout).toContain('Dependencies:');
    expect(textRes.stdout).toContain('1.2 [leaf] (id:l-accept) -> 1.1 [leaf] (id:l-direct)');
    expect(textRes.stdout).toContain('2 [parent] (id:p-consumer) -> 1 [parent] (id:p-root)');
    expect(textRes.stdout).toContain('2.1 [leaf] (id:l-active) -> id:missing-dep [unresolved]');
    expect(textRes.stdout).toContain('Diagnostics:');
    expect(textRes.stdout).toContain('[dangling_dependency]');
    expect(textRes.stdout).toContain(
      'Summary: 1 delivered, 1 cancelled, 2/4 closed, 2 incomplete (2 parents, 4 leaves, 3 dependencies, 1 diagnostics).'
    );

    expect(Buffer.compare(await fs.readFile(sourcePath), rawBytes)).toBe(0);
    const cachedGraphPath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
      env,
      sourceSha256: parsed.graph.sourceSha256,
    }).graphPath;
    await expect(fs.stat(cachedGraphPath)).resolves.toBeDefined();
    await expect(fs.stat(path.join(changeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('refreshes OS cache and updates text and JSON output immediately after in-place state or dependency edits without moving tasks', async () => {
    const cacheRoot = path.join(cwd, 'cache-root');
    const env = { OPENSPEC_CACHE_DIR: cacheRoot };
    const initial = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Upstream Step',
      ':PROPERTIES:',
      ':ID: l-up',
      ':END:',
      '** Acceptance Criteria',
      '- Upstream done',
      '* TODO Downstream Step',
      ':PROPERTIES:',
      ':ID: l-down',
      ':DEPENDS_ON: l-up',
      ':END:',
      '* TODO Optional Step',
      ':PROPERTIES:',
      ':ID: l-opt',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, initial, 'utf8');

    const beforeRes = await runCLI(['task', 'graph', ...changeFlags, '--json'], { cwd, env });
    expect(beforeRes.exitCode, beforeRes.stderr + beforeRes.stdout).toBe(0);
    const beforeGraph = JSON.parse(beforeRes.stdout).graph;
    const beforeCachePath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
      env,
      sourceSha256: beforeGraph.sourceSha256,
    }).graphPath;
    const beforePersisted = JSON.parse(await fs.readFile(beforeCachePath, 'utf8'));
    expect(beforeGraph.edges).toEqual([
      { fromTaskId: 'l-down', toTaskId: 'l-up', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
    ]);

    // Update state and dependency in-place at the exact same document positions without moving tasks.
    const edited = initial
      .replace('* TODO Upstream Step', '* DOING Upstream Step')
      .replace(':DEPENDS_ON: l-up', ':DEPENDS_ON: l-opt');
    await fs.writeFile(sourcePath, edited, 'utf8');
    const beforeSecondReadBytes = await fs.readFile(sourcePath);

    const afterJsonRes = await runCLI(['task', 'graph', ...changeFlags, '--json'], { cwd, env });
    expect(afterJsonRes.exitCode, afterJsonRes.stderr + afterJsonRes.stdout).toBe(0);
    const afterGraph = JSON.parse(afterJsonRes.stdout).graph;
    const afterCachePath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
      env,
      sourceSha256: afterGraph.sourceSha256,
    }).graphPath;
    const afterPersisted = JSON.parse(await fs.readFile(afterCachePath, 'utf8'));

    expect(afterGraph.sourceSha256).not.toBe(beforeGraph.sourceSha256);
    expect(afterPersisted.sourceSha256).toBe(afterGraph.sourceSha256);
    expect(afterPersisted.sourceSha256).not.toBe(beforePersisted.sourceSha256);
    expect(afterGraph.nodes.find((node: { id: string }) => node.id === 'l-up')?.state).toBe('DOING');
    expect(afterGraph.edges).toEqual([
      { fromTaskId: 'l-down', toTaskId: 'l-opt', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
    ]);

    const afterTextRes = await runCLI(['task', 'graph', ...changeFlags], { cwd, env });
    expect(afterTextRes.exitCode, afterTextRes.stderr + afterTextRes.stdout).toBe(0);
    expect(afterTextRes.stdout).toContain('1 [leaf] DOING Upstream Step (id:l-up; resumable)');
    expect(afterTextRes.stdout).toContain('2 [leaf] (id:l-down) -> 3 [leaf] (id:l-opt)');
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeSecondReadBytes)).toBe(0);
    await expect(fs.stat(path.join(changeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('handles empty files, read-only directories, legacy rejection, and --store from nested subdirectories', async () => {
    const emptyContent = '#+OPENSPEC_TASK_MODEL: leaf-v1\n#+TODO: TODO DOING | DONE CANCELLED\n';
    await fs.writeFile(sourcePath, emptyContent, 'utf8');

    const emptyJson = await runCLI(['task', 'graph', ...changeFlags, '--json'], { cwd });
    expect(emptyJson.exitCode, emptyJson.stderr + emptyJson.stdout).toBe(0);
    expect(JSON.parse(emptyJson.stdout).graph).toMatchObject({
      nodes: [],
      ownership: [],
      edges: [],
      diagnostics: [],
    });

    const emptyText = await runCLI(['task', 'graph', ...changeFlags], { cwd });
    expect(emptyText.exitCode, emptyText.stderr + emptyText.stdout).toBe(0);
    expect(emptyText.stdout.trim()).toBe('No Org tasks have been defined.');

    const singleTask = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Read Only Leaf',
      ':PROPERTIES:',
      ':ID: ro-1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, singleTask, 'utf8');
    const roCache = path.join(cwd, 'ro-graph-cache');
    await fs.mkdir(roCache, { recursive: true });
    await fs.chmod(changeDir, 0o555);
    await fs.chmod(roCache, 0o555);
    const readOnlyRes = await runCLI(['task', 'graph', ...changeFlags, '--json'], {
      cwd,
      env: { OPENSPEC_CACHE_DIR: roCache },
    });
    await fs.chmod(roCache, 0o755);
    await fs.chmod(changeDir, 0o755);
    expect(readOnlyRes.exitCode, readOnlyRes.stderr + readOnlyRes.stdout).toBe(0);
    const readOnlyParsed = JSON.parse(readOnlyRes.stdout);
    expect(readOnlyParsed.graph.nodes.map((node: { id: string }) => node.id)).toEqual(['ro-1']);
    expect(readOnlyParsed.warnings).toBeUndefined();

    const legacy = '* 1. Plain Legacy Group\n** TODO Item\n:PROPERTIES:\n:ID: leg-1\n:END:\n';
    await fs.writeFile(sourcePath, legacy, 'utf8');
    const legacyRes = await runCLI(['task', 'graph', ...changeFlags], { cwd });
    expect(legacyRes.exitCode).toBe(1);
    expect(legacyRes.stderr + legacyRes.stdout).toContain('missing #+OPENSPEC_TASK_MODEL: leaf-v1 declaration');
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(legacy);

    const storeRoot = path.join(cwd, 'ext-store');
    const nestedCwd = path.join(cwd, 'apps', 'web', 'src');
    const env = {
      XDG_CONFIG_HOME: path.join(cwd, 'xdg-config'),
      XDG_DATA_HOME: path.join(cwd, 'xdg-data'),
      XDG_STATE_HOME: path.join(cwd, 'xdg-state'),
      XDG_CACHE_HOME: path.join(cwd, 'xdg-cache'),
      OPENSPEC_TELEMETRY: '0',
    };
    await fs.mkdir(storeRoot, { recursive: true });
    await fs.mkdir(nestedCwd, { recursive: true });
    expect(
      (await runCLI(['store', 'setup', 'ext', '--path', storeRoot, '--no-init-git', '--json'], { cwd, env })).exitCode
    ).toBe(0);

    const storeChange = path.join(storeRoot, 'openspec', 'changes', 'store-graph-view');
    const storeTasks = path.join(storeChange, 'tasks.org');
    await fs.mkdir(storeChange, { recursive: true });
    await fs.writeFile(path.join(storeChange, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(
      storeTasks,
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO External Leaf',
        ':PROPERTIES:',
        ':ID: ext-leaf',
        ':END:',
        '',
      ].join('\n'),
      'utf8'
    );
    const beforeStoreBytes = await fs.readFile(storeTasks);

    const storeRes = await runCLI(
      ['task', 'graph', '--change', 'store-graph-view', '--store', 'ext', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(storeRes.exitCode, storeRes.stderr + storeRes.stdout).toBe(0);
    const parsedStore = JSON.parse(storeRes.stdout);
    expect(parsedStore.root).toMatchObject({ source: 'store', store_id: 'ext' });
    expect(parsedStore.graph.nodes.map((node: { id: string }) => node.id)).toEqual(['ext-leaf']);
    expect(Buffer.compare(await fs.readFile(storeTasks), beforeStoreBytes)).toBe(0);
  });
});

describe('openspec task next --runnable --start batch start', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const changeFlags = ['--change', 'batch-demo'];

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-batch-')));
    changeDir = path.join(cwd, 'openspec', 'changes', 'batch-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  const seed = async (): Promise<string> => {
    const content = [
      '#+TITLE: Batch Demo',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO 阶段一',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':END:',
      '** TODO Alpha',
      ':PROPERTIES:',
      ':ID: alpha',
      ':END:',
      '*** Acceptance Criteria',
      'Alpha done.',
      '** TODO Beta',
      ':PROPERTIES:',
      ':ID: beta',
      ':END:',
      '*** Acceptance Criteria',
      'Beta done.',
      '** DOING Gamma',
      ':PROPERTIES:',
      ':ID: gamma',
      ':END:',
      '*** Acceptance Criteria',
      'Gamma done.',
      '** TODO Blocked Delta',
      ':PROPERTIES:',
      ':ID: delta',
      ':DEPENDS_ON: missing-task',
      ':END:',
      '*** Acceptance Criteria',
      'Delta done.',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, content, 'utf8');
    return content;
  };

  it('starts every newly ready leaf in one write, keeps DOING and blocked leaves alone, and does not repeat guidance', async () => {
    const cacheRoot = path.join(cwd, 'cache-root');
    const env = { OPENSPEC_CACHE_DIR: cacheRoot };
    const original = await seed();
    const first = await runCLI(['task', 'next', '--runnable', '--start', ...changeFlags, '--json'], {
      cwd,
      env,
    });
    expect(first.exitCode, first.stderr).toBe(0);
    const firstJson = JSON.parse(first.stdout);

    expect(firstJson.applied).toBe(true);
    expect(firstJson.graph).toMatchObject({ status: 'refreshed', persisted: true });
    expect(
      (firstJson.details.started as Array<{ orgId: string; guidance?: unknown }>).map((item) => item.orgId).sort()
    ).toEqual(['alpha', 'beta']);
    expect(firstJson.details.started.every((item: { guidance?: unknown }) => item.guidance)).toBe(true);
    expect((firstJson.details.resumable as Array<{ orgId: string }>).map((item) => item.orgId)).toEqual(['gamma']);
    expect((firstJson.details.blocked as Array<{ orgId: string }>).map((item) => item.orgId)).toEqual(['delta']);
    expect(firstJson.summary).toBe('Started 2 Org tasks');

    const afterFirst = await fs.readFile(sourcePath, 'utf8');
    expect(afterFirst).not.toBe(original);
    expect(afterFirst).toMatch(/\*\* DOING Alpha/);
    expect(afterFirst).toMatch(/\*\* DOING Beta/);
    expect(afterFirst).toMatch(/\*\* DOING Gamma/);
    expect(afterFirst).toMatch(/\*\* TODO Blocked Delta/);

    const cachedPath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
      env,
      sourceSha256: computeOrgTaskSourceSha256(Buffer.from(afterFirst, 'utf8')),
    }).graphPath;
    const graph = JSON.parse(await fs.readFile(cachedPath, 'utf8'));
    expect(graph.nodes.filter((node: { state: string }) => node.state === 'DOING').length).toBeGreaterThanOrEqual(3);
    await expect(fs.stat(path.join(changeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const second = await runCLI(['task', 'next', '--runnable', '--start', ...changeFlags, '--json'], {
      cwd,
      env,
    });
    expect(second.exitCode, second.stderr).toBe(0);
    const secondJson = JSON.parse(second.stdout);
    expect(secondJson.applied).toBe(false);
    expect(secondJson.details.started).toEqual([]);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(afterFirst);
  }, 60_000);

  it('writes nothing when no leaf is newly startable', async () => {
    const content = [
      '#+TITLE: Batch Demo',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DOING Only Doing',
      ':PROPERTIES:',
      ':ID: only',
      ':END:',
      '** Acceptance Criteria',
      'Only done.',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, content, 'utf8');

    const result = await runCLI(['task', 'next', '--runnable', '--start', ...changeFlags, '--json'], { cwd });
    expect(result.exitCode, result.stderr).toBe(0);
    const json = JSON.parse(result.stdout);
    expect(json.applied).toBe(false);
    expect(json.details.started).toEqual([]);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(content);
  }, 60_000);
});

describe('openspec task graph --format mermaid', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const changeFlags = ['--change', 'graph-mermaid'];

  function fixture(): string {
    return [
      '#+TITLE: Task Graph Mermaid Demo',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Platform Root',
      ':PROPERTIES:',
      ':ID: p-root',
      ':END:',
      '** DONE Direct "Leaf" <tag> & #1',
      ':PROPERTIES:',
      ':ID: l-direct',
      ':END:',
      '*** Acceptance Criteria',
      '- Direct check',
      ...makePassBlock('***', '- Direct check'),
      '*** Notes',
      '%%{init: {"theme":"dark"}}%%',
      '--> leaked evidence arrow',
      '** TODO Nested "Domain" <tag>',
      ':PROPERTIES:',
      ':ID: p-mid',
      ':END:',
      '*** TODO Deep Leaf',
      ':PROPERTIES:',
      ':ID: l-deep',
      ':END:',
      '* TODO Consumer Parent',
      ':PROPERTIES:',
      ':ID: p-consumer',
      ':DEPENDS_ON: p-root, l-deep',
      ':END:',
      '** TODO Consumer Leaf',
      ':PROPERTIES:',
      ':ID: l-consumer',
      ':DEPENDS_ON: l-deep',
      ':END:',
      '',
    ].join('\n');
  }

  function nodeIdFor(source: string, position: string): string | undefined {
    return new RegExp(
      `^\\s*(\\w+)\\["${position.replace(/\./gu, '\\.')} · `,
      'mu'
    ).exec(source)?.[1];
  }

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-graph-mermaid-')));
    changeDir = path.join(cwd, 'openspec', 'changes', 'graph-mermaid');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(sourcePath, fixture(), 'utf8');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('prints every task as a node with parent-child tree edges and dependency arrows while JSON stays complete', async () => {
    const before = await fs.readFile(sourcePath);
    const res = await runCLI(['task', 'graph', ...changeFlags, '--format', 'mermaid'], { cwd });
    expect(res.exitCode, res.stderr + res.stdout).toBe(0);

    const rootNode = nodeIdFor(res.stdout, '1');
    const directNode = nodeIdFor(res.stdout, '1.1');
    const midNode = nodeIdFor(res.stdout, '1.2');
    const deepNode = nodeIdFor(res.stdout, '1.2.1');
    const consumerNode = nodeIdFor(res.stdout, '2');
    const consumerLeafNode = nodeIdFor(res.stdout, '2.1');
    expect(rootNode).toBeDefined();
    expect(directNode).toBeDefined();
    expect(midNode).toBeDefined();
    expect(deepNode).toBeDefined();
    expect(consumerNode).toBeDefined();
    expect(consumerLeafNode).toBeDefined();
    expect(res.stdout).toContain('flowchart TD');
    expect(res.stdout).toContain('id:p-root · 1/2 leaves closed');
    expect(res.stdout).not.toMatch(/^  subgraph (?!legend\[)/mu);
    const treeArrows = res.stdout.split('\n').filter((line) => /^\s+\w+ --> \w+$/u.test(line));
    expect(treeArrows).toEqual(expect.arrayContaining([
      `  ${rootNode} --> ${directNode}`,
      `  ${rootNode} --> ${midNode}`,
      `  ${midNode} --> ${deepNode}`,
      `  ${consumerNode} --> ${consumerLeafNode}`,
    ]));
    const dependencyArrows = res.stdout.split('\n').filter((line) => /^\s+\w+ ==> \w+$/u.test(line));
    expect(dependencyArrows).toEqual(expect.arrayContaining([
      `  ${rootNode} ==> ${consumerNode}`,
      `  ${deepNode} ==> ${consumerNode}`,
      `  ${deepNode} ==> ${consumerLeafNode}`,
    ]));
    expect(res.stdout).toContain('legend_details["Depth: all');
    expect(res.stdout).not.toContain('leaked evidence arrow');
    expect(res.stdout).not.toContain('init:');

    const jsonRes = await runCLI(['task', 'graph', ...changeFlags, '--json'], { cwd });
    expect(jsonRes.exitCode, jsonRes.stderr + jsonRes.stdout).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout);
    expect(parsed.graph.nodes.map((node: { id: string }) => node.id)).toEqual([
      'p-root',
      'l-direct',
      'p-mid',
      'l-deep',
      'p-consumer',
      'l-consumer',
    ]);
    expect(jsonRes.stdout).not.toContain('flowchart');

    const textRes = await runCLI(['task', 'graph', ...changeFlags], { cwd });
    expect(textRes.exitCode, textRes.stderr + textRes.stdout).toBe(0);
    expect(textRes.stdout).toContain('Nodes:');

    expect(Buffer.compare(await fs.readFile(sourcePath), before)).toBe(0);
  });

  it('keeps collapsed parent nodes at --depth with omitted counts, then restores the original edges when expanded', async () => {
    const before = await fs.readFile(sourcePath);
    const collapsed = await runCLI(
      ['task', 'graph', ...changeFlags, '--format', 'mermaid', '--depth', '1'],
      { cwd }
    );
    expect(collapsed.exitCode, collapsed.stderr + collapsed.stdout).toBe(0);
    expect(collapsed.stdout).toContain('hidden tasks: 4 · omitted dependencies: 2');
    expect(collapsed.stdout).toContain('id:p-root · 1/2 leaves closed · 3 hidden tasks');
    expect(collapsed.stdout).not.toContain('subgraph frame_');
    expect(collapsed.stdout).not.toContain('--> node_');
    expect(collapsed.stdout).toContain(
      `  ${nodeIdFor(collapsed.stdout, '1')} ==> ${nodeIdFor(collapsed.stdout, '2')}`
    );

    const midDepth = await runCLI(
      ['task', 'graph', ...changeFlags, '--format', 'mermaid', '--depth', '2'],
      { cwd }
    );
    expect(midDepth.exitCode, midDepth.stderr + midDepth.stdout).toBe(0);
    expect(nodeIdFor(midDepth.stdout, '1')).toBeDefined();
    expect(nodeIdFor(midDepth.stdout, '1.2.1')).toBeUndefined();
    expect(midDepth.stdout).toContain('id:p-mid · 0/1 leaves closed · 1 hidden task');
    expect(midDepth.stdout).toContain('hidden tasks: 1 · omitted dependencies: 2');

    const expanded = await runCLI(
      ['task', 'graph', ...changeFlags, '--format', 'mermaid', '--depth', '3'],
      { cwd }
    );
    expect(expanded.exitCode, expanded.stderr + expanded.stdout).toBe(0);
    expect(nodeIdFor(expanded.stdout, '1.2')).toBeDefined();
    expect(expanded.stdout).toContain('hidden tasks: 0 · omitted dependencies: 0');
    const expandedDeep = nodeIdFor(expanded.stdout, '1.2.1');
    expect(expandedDeep).toBeDefined();
    expect(expanded.stdout).toContain(`  ${expandedDeep} ==> `);

    expect(Buffer.compare(await fs.readFile(sourcePath), before)).toBe(0);
  });

  it('rejects non-positive or malformed depths, depth without mermaid, and mermaid with JSON', async () => {
    const before = await fs.readFile(sourcePath);
    for (const depth of ['0', 'abc', '1.5']) {
      const res = await runCLI(
        ['task', 'graph', ...changeFlags, '--format', 'mermaid', '--depth', depth],
        { cwd }
      );
      expect(res.exitCode, `${depth}: ${res.stderr + res.stdout}`).not.toBe(0);
      expect(res.stderr).toContain('expected a positive integer');
    }

    const noMermaid = await runCLI(['task', 'graph', ...changeFlags, '--depth', '2'], { cwd });
    expect(noMermaid.exitCode, noMermaid.stderr + noMermaid.stdout).not.toBe(0);
    expect(noMermaid.stderr).toContain('--depth is only supported with --format mermaid, svg, or html');

    const bothFormats = await runCLI(
      ['task', 'graph', ...changeFlags, '--format', 'mermaid', '--json'],
      { cwd }
    );
    expect(bothFormats.exitCode, bothFormats.stderr + bothFormats.stdout).not.toBe(0);
    expect(bothFormats.stdout + bothFormats.stderr).toContain(
      'Use either --json or --format mermaid'
    );

    expect(Buffer.compare(await fs.readFile(sourcePath), before)).toBe(0);
  });
});

describe('openspec task graph text wave summary and warnings', () => {
  let cwd: string;
  let changeDir: string;

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-graph-waves-')));
    changeDir = path.join(cwd, 'openspec', 'changes', 'waves-text');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Upstream', ':PROPERTIES:', ':ID: l-up', ':END:',
      '* TODO Downstream', ':PROPERTIES:', ':ID: l-down', ':DEPENDS_ON: l-up', ':END:',
      '* DONE Delivered', ':PROPERTIES:', ':ID: l-done', ':END:',
      '** Acceptance Criteria', '- done',
      ...makePassBlock('**', '- done'),
      '* TODO After done', ':PROPERTIES:', ':ID: l-after', ':DEPENDS_ON: l-done', ':END:',
      '* TODO Dangling', ':PROPERTIES:', ':ID: l-dangle', ':DEPENDS_ON: missing-id', ':END:',
      '',
    ].join('\n'), 'utf8');
  });

  afterEach(async () => fs.rm(cwd, { recursive: true, force: true }));

  it('appends wave groups with startable counts and unresolved warning endpoints after the legacy summary', async () => {
    const res = await runCLI(['task', 'graph', '--change', 'waves-text'], { cwd });
    expect(res.exitCode, res.stderr + res.stdout).toBe(0);
    expect(res.stdout).toContain('Nodes:');
    expect(res.stdout).toContain('Diagnostics:');
    expect(res.stdout).toContain('Summary: 1 delivered, 0 cancelled, 1/5 closed, 4 incomplete');
    const summaryIndex = res.stdout.indexOf('Summary:');
    const wavesIndex = res.stdout.indexOf('Waves:');
    const warningsIndex = res.stdout.indexOf('Warnings:');
    expect(wavesIndex).toBeGreaterThan(summaryIndex);
    expect(warningsIndex).toBeGreaterThan(wavesIndex);
    expect(res.stdout).toContain('- Wave 0 (startable 2/4): l-up, l-done, l-after, l-dangle');
    expect(res.stdout).toContain('- Wave 1 (startable 0/1): l-down');
    expect(res.stdout).toContain('- unresolved dependency: 5 (id:l-dangle) -> id:missing-id');
  });
});
