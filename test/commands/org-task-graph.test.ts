import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { evaluateOrgTaskExecution, selectNextOrgTask } from '../../src/core/org-task-execution.js';
import {
  ORG_TASK_GRAPH_FORMAT_VERSION as PROJECTED_FORMAT_VERSION,
  buildOrgTaskGraphFromContent,
  groupOrgTaskWaves,
  loadProjectedOrgTaskGraph,
  projectOrgTaskDependencyIndex,
  projectOrgTaskGraph,
  selectRunnableOrgTasks,
} from '../../src/core/org-task-graph.js';
import {
  parseOrgTaskGraphMermaidDepth,
  renderOrgTaskGraphMermaid,
} from '../../src/core/org-task-graph-mermaid.js';
import {
  ORG_TASK_GRAPH_FILENAME,
  ORG_TASK_GRAPH_FORMAT_VERSION,
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphPaths,
} from '../../src/core/org-task-graph-store.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { getGlobalDataDir } from '../../src/core/global-config.js';
import { runCLI } from '../helpers/run-cli.js';
import { registerStore } from '../helpers/store-registration.js';

function makePassBlock(stars: string, criteriaText: string, recordedAt = '2026-12-03T00:00:00.000Z'): string[] {
  const sha = computeCriteriaSha256(criteriaText);
  const sub = `${stars}*`;
  return [
    `${stars} Evidences`,
    `${sub} [PASS] ${recordedAt} Verified`,
    ':PROPERTIES:',
    ':ID: 00000000-0000-4000-8000-000000000001',
    ':SLUG: record-1',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${sha}`,
    `:RECORDED_AT: ${recordedAt}`,
    ':END:',
    'Checks passed',
  ];
}

describe('tspec task next --runnable CLI', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const changeFlags = ['--change', 'graph-demo'];

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-graph-cli-')));
    changeDir = path.join(cwd, 'tspec', 'changes', 'graph-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('inspects the full graph in text and JSON, separates startable/resumable/blocked leaves, preserves CRLF+BOM, and leaves single task next intact', async () => {
    const lfContent = [
      '#+TITLE: Task Graph CLI Demo',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Upstream Parent',
      ':PROPERTIES:',
      ':ID: p-up',
      ':END:',
      '** DONE Done Upstream',
      ':PROPERTIES:',
      ':ID: l-up-done',
      ':END:',
      '*** Criteria',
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

    const firstJson = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags, '--json'], { cwd });
    expect(firstJson.exitCode, firstJson.stderr + firstJson.stdout).toBe(0);
    const secondJson = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags, '--json'], { cwd });
    expect(secondJson.exitCode, secondJson.stderr + secondJson.stdout).toBe(0);
    expect(secondJson.stdout).toBe(firstJson.stdout);

    const parsed = JSON.parse(firstJson.stdout);
    expect(parsed.runnable.state).toBe('runnable');
    expect(parsed.runnable.startable.map((item: { id: string }) => item.id)).toEqual([
      'l-up-todo',
      'l-later-start',
    ]);
    expect(parsed.runnable.resumable.map((item: { id: string }) => item.id)).toEqual([
      'l-later-resume',
    ]);
    expect(parsed.runnable.blocked.map((item: { id: string }) => item.id)).toEqual([
      'l-b-shallow',
      'l-b-deep',
      'l-wait-bad',
      'l-self',
    ]);

    const listedIds = [
      ...parsed.runnable.startable,
      ...parsed.runnable.resumable,
      ...parsed.runnable.blocked,
    ].map((item: { id: string }) => item.id);
    expect(listedIds).not.toContain('p-up');
    expect(listedIds).not.toContain('p-blocked');
    expect(listedIds).not.toContain('p-b-nested');
    expect(listedIds).not.toContain('p-later');

    const blockedById = new Map<string, { incomplete: string[]; unknown: string[]; reason?: string }>(
      parsed.runnable.blocked.map((item: { id: string; incomplete: string[]; unknown: string[]; reason?: string }) => [
        item.id,
        item,
      ])
    );
    expect(blockedById.get('l-b-deep')?.reason).toContain('inherited from ancestor 2 (id:p-blocked)');
    expect(blockedById.get('l-wait-bad')).toMatchObject({
      incomplete: [],
      unknown: ['id:missing-node'],
    });
    expect(blockedById.get('l-self')?.reason).toMatch(/cycle/i);

    const textRes = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags], { cwd });
    expect(textRes.exitCode, textRes.stderr + textRes.stdout).toBe(0);
    expect(textRes.stdout).toContain('Startable:');
    expect(textRes.stdout).toContain('- TODO Pending Upstream (l-up-tod id:l-up-todo)');
    expect(textRes.stdout).toContain('- TODO Later Startable Leaf (l-later-s id:l-later-start)');
    expect(textRes.stdout).toContain('Resumable:');
    expect(textRes.stdout).toContain('- DOING Later Resumable Leaf (l-later-r id:l-later-resume)');
    expect(textRes.stdout).toContain('Blocked:');
    expect(textRes.stdout).toContain('id:missing-node');

    const singleNext = selectNextOrgTask(
      evaluateOrgTaskExecution(parseOrgTasksDocument(lfContent, sourcePath))
    );
    expect(singleNext).toEqual({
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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

    const runnableRes = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags, '--json'], { cwd });
    expect(runnableRes.exitCode, runnableRes.stderr + runnableRes.stdout).toBe(0);
    const runnable = JSON.parse(runnableRes.stdout).runnable;
    expect(runnable.startable.map((item: { id: string }) => item.id)).toEqual(['l-later']);
    expect(runnable.blocked.map((item: { id: string }) => item.id)).toEqual([
      'l-fail',
      'l-blocked',
    ]);
    const blockedById = new Map(
      runnable.blocked.map((item: { id: string }) => [item.id, item])
    );
    expect(blockedById.get('l-fail')?.reason).toContain('ABORTED');
    expect(blockedById.get('l-blocked')?.incomplete).toContain('1 (id:l-fail, ABORTED)');
    expect(blockedById.get('l-blocked')?.reason).toContain('aborted dependency');
    expect(blockedById.get('l-blocked')?.blockedBy).toEqual([
      expect.objectContaining({ dependencyId: 'l-fail', reason: 'aborted' }),
    ]);

    expect(
      selectNextOrgTask(evaluateOrgTaskExecution(parseOrgTasksDocument(content, sourcePath)))
    ).toEqual({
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
    const prevCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheRoot;
    try {
      const loaded = await loadProjectedOrgTaskGraph({
        changeDir,
        sourcePath,
        mode: 'refresh',
      });
      expect(loaded.missing).toBe(false);
      if (loaded.missing) return;
      const { graph } = loaded;
      expect(graph.sourceSha256).toBe(computeOrgTaskSourceSha256(Buffer.from(content, 'utf-8')));
      const parent = graph.nodes.find((node) => node.id === 'p-stale');
      expect(parent).toMatchObject({
        state: 'DONE',
        materializedState: 'WAITING',
        staleStates: true,
        summary: { leafCount: 4, closedLeafCount: 0 },
      });
      expect(
        graph.nodes.find((node) => node.id === 'l-failed')
      ).toMatchObject({
        state: 'ABORTED',
        materializedState: 'ABORTED',
        staleStates: false,
      });

      const cachedPath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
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

      const mermaid = renderOrgTaskGraphMermaid(graph).source;
      expect(mermaid).toContain('WAITING · stale_states (heading DONE)');
      expect(mermaid).toContain('ABORTED · Failed Child');
      expect(mermaid).toContain('legend_waiting');
      expect(mermaid).toContain('legend_aborted');
    } finally {
      if (prevCacheDir === undefined) delete process.env.TSPEC_CACHE_DIR;
      else process.env.TSPEC_CACHE_DIR = prevCacheDir;
    }
  });

  it('reflects same-position state and dependency edits immediately without stale cache', async () => {
    const initial = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Finished Prerequisite',
      ':PROPERTIES:',
      ':ID: l-pre',
      ':END:',
      '** Criteria',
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

    const beforeRes = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags, '--json'], { cwd });
    expect(beforeRes.exitCode, beforeRes.stderr + beforeRes.stdout).toBe(0);
    const beforeParsed = JSON.parse(beforeRes.stdout).runnable;
    expect(beforeParsed.startable.map((item: { id: string }) => item.id)).toEqual(['l-consumer']);
    expect(beforeParsed.resumable.map((item: { id: string }) => item.id)).toEqual(['l-active']);
    expect(beforeParsed.blocked).toEqual([]);

    // Reopen l-pre with --continue at the exact same position -> becomes resumable, blocks l-consumer.
    const reopenRes = await runCLI(
      ['task', 'reopen', 'id:l-pre', '--continue', '--reason', 'Regression found', ...changeFlags, '--json'],
      { cwd }
    );
    expect(reopenRes.exitCode, reopenRes.stderr + reopenRes.stdout).toBe(0);

    const afterReopen = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags, '--json'], { cwd });
    expect(afterReopen.exitCode, afterReopen.stderr + afterReopen.stdout).toBe(0);
    const afterReopenParsed = JSON.parse(afterReopen.stdout).runnable;
    expect(afterReopenParsed.startable).toEqual([]);
    expect(afterReopenParsed.resumable.map((item: { id: string }) => item.id)).toEqual([
      'l-pre',
      'l-active',
    ]);
    expect(afterReopenParsed.blocked).toMatchObject([
      {
        id: 'l-consumer',
        incomplete: ['1 (id:l-pre)'],
      },
    ]);

    // In-place edit without moving tasks removes DEPENDS_ON -> l-consumer becomes startable immediately.
    const currentText = await fs.readFile(sourcePath, 'utf8');
    await fs.writeFile(sourcePath, currentText.replace(':DEPENDS_ON: l-pre\n', ''), 'utf8');
    const afterDepEdit = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags, '--json'], { cwd });
    expect(afterDepEdit.exitCode, afterDepEdit.stderr + afterDepEdit.stdout).toBe(0);
    expect(JSON.parse(afterDepEdit.stdout).runnable.startable.map((item: { id: string }) => item.id)).toEqual([
      'l-consumer',
    ]);
  });

  it('starts the ready leaf with --runnable --start, rejects legacy formats, and supports --store from nested subdirectories', async () => {
    const valid = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
    expect(legacyRes.stderr + legacyRes.stdout).toContain('missing #+TSPEC_TASK_MODEL: workflow-v1 declaration');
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
    await registerStore({
      id: 'ext',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir({ env }),
    });

    const storeChange = path.join(storeRoot, 'tspec', 'changes', 'store-graph');
    const storeTasks = path.join(storeChange, 'tasks.org');
    await fs.mkdir(storeChange, { recursive: true });
    await fs.writeFile(path.join(storeRoot, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(path.join(storeChange, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(
      storeTasks,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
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
      ['task', 'next', '--runnable', '--identity-ids', '--change', 'store-graph', '--store', 'ext', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(storeRes.exitCode, storeRes.stderr + storeRes.stdout).toBe(0);
    const parsedStore = JSON.parse(storeRes.stdout);
    expect(parsedStore.root).toMatchObject({ source: 'store', store_id: 'ext' });
    expect(parsedStore.runnable.startable.map((item: { id: string }) => item.id)).toEqual(['ext-1']);
    expect(Buffer.compare(await fs.readFile(storeTasks), beforeStoreBytes)).toBe(0);
  });

  it('surfaces undelivered DONE and invalid CANCELLED leaves as blocked in text and JSON instead of swallowing them or reporting all_done', async () => {
    const mixedRepro = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Done Without Evidence',
      ':PROPERTIES:',
      ':ID: s1',
      ':END:',
      '** Criteria',
      '- Needs proof',
      '* TODO Startable Task',
      ':PROPERTIES:',
      ':ID: r1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, mixedRepro, 'utf8');
    const beforeMixed = await fs.readFile(sourcePath);

    const mixedJsonRes = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags, '--json'], { cwd });
    expect(mixedJsonRes.exitCode, mixedJsonRes.stderr + mixedJsonRes.stdout).toBe(0);
    const mixedParsed = JSON.parse(mixedJsonRes.stdout).runnable;
    expect(mixedParsed.state).toBe('runnable');
    expect(mixedParsed.startable.map((item: { id: string }) => item.id)).toEqual(['r1']);
    expect(mixedParsed.blocked).toMatchObject([
      { id: 's1', state: 'DONE', deliveryReason: 'missing_evidence' },
    ]);
    expect(mixedParsed.blocked[0].reason).toContain('missing_evidence');

    const mixedTextRes = await runCLI(['task', 'next', '--runnable', ...changeFlags], { cwd });
    expect(mixedTextRes.exitCode, mixedTextRes.stderr + mixedTextRes.stdout).toBe(0);
    expect(mixedTextRes.stdout).toContain('Startable:');
    expect(mixedTextRes.stdout).toContain('- TODO Startable Task (r1)');
    expect(mixedTextRes.stdout).toContain('Blocked:');
    expect(mixedTextRes.stdout).toContain('- DONE Done Without Evidence (s1)');
    expect(mixedTextRes.stdout).toContain('missing_evidence');
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeMixed)).toBe(0);

    const failCriteria = '- Latest check must pass';
    const failSha = computeCriteriaSha256(failCriteria);
    const allBadClosed = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Done Missing Proof',
      ':PROPERTIES:',
      ':ID: d1',
      ':END:',
      '** Criteria',
      '- Needs proof',
      '* DONE Done Latest Fail',
      ':PROPERTIES:',
      ':ID: d2',
      ':END:',
      '** Criteria',
      failCriteria,
      '** Evidences',
      '*** [FAIL] 2026-12-03T00:00:00.000Z Failed check',
      ':PROPERTIES:',
      ':ID: fd854040-1dd5-5c40-af08-34f38319ceb4',
      ':SLUG: rec-01',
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

    const allBadJsonRes = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags, '--json'], { cwd });
    expect(allBadJsonRes.exitCode, allBadJsonRes.stderr + allBadJsonRes.stdout).toBe(0);
    const allBadParsed = JSON.parse(allBadJsonRes.stdout).runnable;
    expect(allBadParsed.state).toBe('blocked');
    expect(allBadParsed.startable).toEqual([]);
    expect(allBadParsed.resumable).toEqual([]);
    expect(allBadParsed.blocked.map((item: { id: string; deliveryReason?: string }) => [item.id, item.deliveryReason])).toEqual([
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

  it('leaves task next --runnable JSON without a waves field while keeping dispatch fields and omitting internal drawer properties', async () => {
    const content = [
      '#+TITLE: Runnable Contract Demo',
      '#+TSPEC_TASK_MODEL: workflow-v1',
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

    const res = await runCLI(['task', 'next', '--runnable', '--identity-ids', ...changeFlags, '--json'], { cwd });
    expect(res.exitCode, res.stderr + res.stdout).toBe(0);
    const parsed = JSON.parse(res.stdout);

    expect(Object.keys(parsed).sort()).toEqual(['change', 'root', 'runnable']);
    expect(parsed).not.toHaveProperty('waves');
    expect(parsed.runnable).not.toHaveProperty('waves');
    expect(parsed.runnable.state).toBe('runnable');
    expect(parsed.runnable.startable.map((item: { id: string }) => item.id)).toEqual([
      'l-alpha',
      'l-gamma',
    ]);
    expect(parsed.runnable.resumable.map((item: { id: string }) => item.id)).toEqual(['l-beta']);
    expect(parsed.runnable.blocked).toEqual([]);
    expect(parsed.runnable.startable[0]).toEqual({
      id: 'l-alpha',
      shortId: 'l-alpha',
      dependencyIds: [],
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
      ['task', 'next', '--runnable', '--waves', '--identity-ids', ...changeFlags, '--json'],
      { cwd }
    );
    expect(wavesRes.exitCode, wavesRes.stderr + wavesRes.stdout).toBe(0);
    const wavesParsed = JSON.parse(wavesRes.stdout);
    expect(wavesParsed.waves[0].tasks[0]).toEqual({
      id: 'l-alpha',
      shortId: 'l-alpha',
      dependencyIds: [],
      title: 'Alpha',
      state: 'TODO',
      files: ['src/alpha.ts'],
      resources: ['db'],
      driver: 'orca',
      taskRole: 'executor',
      effort: 'M',
    });
    expect(wavesParsed.waves[0].tasks[0]).not.toHaveProperty('properties');

    // Named flags add hierarchy refs on runnable/wave entries without dumping the property drawer.
    const wavesFullRes = await runCLI(
      ['task', 'next', '--runnable', '--waves', '--identity-ids', '--hierarchy', ...changeFlags, '--json'],
      { cwd }
    );
    expect(wavesFullRes.exitCode, wavesFullRes.stderr + wavesFullRes.stdout).toBe(0);
    const wavesFullParsed = JSON.parse(wavesFullRes.stdout);
    expect(wavesFullParsed.waves[0].tasks[0]).toMatchObject({
      id: 'l-alpha',
      files: ['src/alpha.ts'],
      resources: ['db'],
      driver: 'orca',
      taskRole: 'executor',
      effort: 'M',
      children: [],
      dependencyTasks: [],
    });
    expect(wavesFullParsed.waves[0].tasks[0]).not.toHaveProperty('properties');
  });
});

describe('tspec task graph CLI', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const changeFlags = ['--change', 'graph-view-demo'];

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-graph-view-')));
    changeDir = path.join(cwd, 'tspec', 'changes', 'graph-view-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.chmod(changeDir, 0o755).catch(() => undefined);
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('displays the exact same nodes, ownership, explicit edges, diagnostics, and summary in text and JSON without modifying CRLF+BOM tasks', async () => {
    const lfContent = [
      '#+TITLE: Task Graph View Demo',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Platform Root',
      ':PROPERTIES:',
      ':ID: p-root',
      ':END:',
      '** DONE Direct Verified Leaf',
      ':PROPERTIES:',
      ':ID: l-direct',
      ':END:',
      '*** Criteria',
      '- Direct check',
      ...makePassBlock('***', '- Direct check'),
      '*** Custom Notes',
      'Keep custom notes out of graph nodes',
      '** TODO Whole Root Acceptance Leaf',
      ':PROPERTIES:',
      ':ID: l-accept',
      ':DEPENDS_ON: l-direct',
      ':END:',
      '*** Criteria',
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
    const env = { TSPEC_CACHE_DIR: cacheRoot };
    const prevCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheRoot;
    try {
      const removedRes = await runCLI(['task', 'graph', ...changeFlags, '--json'], { cwd, env });
      expect(removedRes.exitCode).toBe(1);
      expect(JSON.parse(removedRes.stdout).status[0]?.code).toBe('unknown_command');

      const loaded = await loadProjectedOrgTaskGraph({
        changeDir,
        sourcePath,
        mode: 'refresh',
      });
      expect(loaded.missing).toBe(false);
      if (loaded.missing) return;
      const { graph } = loaded;
      expect(graph.nodes.map((node) => node.id)).toEqual([
        'p-root',
        'l-direct',
        'l-accept',
        'p-consumer',
        'l-active',
        'l-cancel',
      ]);
      const byId = new Map(graph.nodes.map((node) => [node.id, node]));
      expect(byId.get('p-root')?.role).toBe('parent');
      expect(byId.get('p-root')?.evidence).toBeUndefined();
      expect(byId.get('p-root')?.summary).toMatchObject({
        leafCount: 2,
        deliveredLeafCount: 1,
        incompleteLeafCount: 1,
      });
      expect(byId.get('l-direct')?.role).toBe('leaf');
      expect(byId.get('l-direct')?.evidence).toContain('Checks passed');
      expect(graph.rootIds).toEqual(['p-root', 'p-consumer', 'l-cancel']);
      expect(graph.ownership).toEqual([
        { parentId: 'p-root', childId: 'l-direct', kind: 'owns' },
        { parentId: 'p-root', childId: 'l-accept', kind: 'owns' },
        { parentId: 'p-consumer', childId: 'l-active', kind: 'owns' },
      ]);
      expect(graph.edges).toEqual([
        { declaration: 'l-direct', fromTaskId: 'l-accept', toTaskId: 'l-direct', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
        { declaration: 'p-root', fromTaskId: 'p-consumer', toTaskId: 'p-root', kind: 'depends_on', resolved: true, fromRole: 'parent', toRole: 'parent' },
        { declaration: 'missing-dep', fromTaskId: 'l-active', toTaskId: 'missing-dep', kind: 'depends_on', resolved: false, fromRole: 'leaf' },
        { fromTaskId: 'l-direct', toTaskId: 'p-root', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
        { fromTaskId: 'l-accept', toTaskId: 'p-root', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
        { fromTaskId: 'l-active', toTaskId: 'p-consumer', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      ]);
      expect(graph.summary).toEqual({
        leafCount: 4,
        deliveredLeafCount: 1,
        cancelledLeafCount: 1,
        closedLeafCount: 2,
        incompleteLeafCount: 2,
      });
      expect(graph.diagnostics).toHaveLength(1);
      expect(graph.diagnostics[0]).toMatchObject({
        code: 'dangling_dependency',
        dependencyId: 'missing-dep',
      });

      expect(Buffer.compare(await fs.readFile(sourcePath), rawBytes)).toBe(0);
      const cachedGraphPath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
        sourceSha256: graph.sourceSha256,
      }).graphPath;
      await expect(fs.stat(cachedGraphPath)).resolves.toBeDefined();
      await expect(fs.stat(path.join(changeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      if (prevCacheDir === undefined) delete process.env.TSPEC_CACHE_DIR;
      else process.env.TSPEC_CACHE_DIR = prevCacheDir;
    }
  });

  it('refreshes OS cache and updates text and JSON output immediately after in-place state or dependency edits without moving tasks', async () => {
    const cacheRoot = path.join(cwd, 'cache-root');
    const prevCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheRoot;
    try {
      const initial = [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO Upstream Step',
        ':PROPERTIES:',
        ':ID: l-up',
        ':END:',
        '** Criteria',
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

      const beforeLoaded = await loadProjectedOrgTaskGraph({
        changeDir,
        sourcePath,
        mode: 'refresh',
      });
      expect(beforeLoaded.missing).toBe(false);
      if (beforeLoaded.missing) return;
      const beforeGraph = beforeLoaded.graph;
      const beforeCachePath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
        sourceSha256: beforeGraph.sourceSha256,
      }).graphPath;
      const beforePersisted = JSON.parse(await fs.readFile(beforeCachePath, 'utf8'));
      expect(beforeGraph.edges).toEqual([
        { declaration: 'l-up', fromTaskId: 'l-down', toTaskId: 'l-up', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      ]);

      // Update state and dependency in-place at the exact same document positions without moving tasks.
      const edited = initial
        .replace('* TODO Upstream Step', '* DOING Upstream Step')
        .replace(':DEPENDS_ON: l-up', ':DEPENDS_ON: l-opt');
      await fs.writeFile(sourcePath, edited, 'utf8');
      const beforeSecondReadBytes = await fs.readFile(sourcePath);

      const afterLoaded = await loadProjectedOrgTaskGraph({
        changeDir,
        sourcePath,
        mode: 'refresh',
      });
      expect(afterLoaded.missing).toBe(false);
      if (afterLoaded.missing) return;
      const afterGraph = afterLoaded.graph;
      const afterCachePath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
        sourceSha256: afterGraph.sourceSha256,
      }).graphPath;
      const afterPersisted = JSON.parse(await fs.readFile(afterCachePath, 'utf8'));

      expect(afterGraph.sourceSha256).not.toBe(beforeGraph.sourceSha256);
      expect(afterPersisted.sourceSha256).toBe(afterGraph.sourceSha256);
      expect(afterPersisted.sourceSha256).not.toBe(beforePersisted.sourceSha256);
      expect(afterGraph.nodes.find((node) => node.id === 'l-up')?.state).toBe('DOING');
      expect(afterGraph.edges).toEqual([
        { declaration: 'l-opt', fromTaskId: 'l-down', toTaskId: 'l-opt', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      ]);
      expect(Buffer.compare(await fs.readFile(sourcePath), beforeSecondReadBytes)).toBe(0);
      await expect(fs.stat(path.join(changeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      if (prevCacheDir === undefined) delete process.env.TSPEC_CACHE_DIR;
      else process.env.TSPEC_CACHE_DIR = prevCacheDir;
    }
  });

  it('handles empty files, read-only directories, legacy rejection, and --store from nested subdirectories', async () => {
    const emptyContent = '#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING | DONE CANCELLED\n';
    await fs.writeFile(sourcePath, emptyContent, 'utf8');

    const emptyLoaded = await loadProjectedOrgTaskGraph({
      changeDir,
      sourcePath,
      mode: 'readonly',
    });
    expect(emptyLoaded.missing).toBe(false);
    if (emptyLoaded.missing) return;
    expect(emptyLoaded.graph).toMatchObject({
      nodes: [],
      ownership: [],
      edges: [],
      diagnostics: [],
    });

    const singleTask = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
    const prevCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = roCache;
    let readOnlyLoaded: Awaited<ReturnType<typeof loadProjectedOrgTaskGraph>>;
    try {
      readOnlyLoaded = await loadProjectedOrgTaskGraph({
        changeDir,
        sourcePath,
        mode: 'readonly',
      });
    } finally {
      if (prevCacheDir === undefined) delete process.env.TSPEC_CACHE_DIR;
      else process.env.TSPEC_CACHE_DIR = prevCacheDir;
      await fs.chmod(roCache, 0o755);
      await fs.chmod(changeDir, 0o755);
    }
    expect(readOnlyLoaded.missing).toBe(false);
    if (readOnlyLoaded.missing) return;
    expect(readOnlyLoaded.graph.nodes.map((node) => node.id)).toEqual(['ro-1']);

    const legacy = '* 1. Plain Legacy Group\n** TODO Item\n:PROPERTIES:\n:ID: leg-1\n:END:\n';
    await fs.writeFile(sourcePath, legacy, 'utf8');
    await expect(
      loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' })
    ).rejects.toThrow('missing #+TSPEC_TASK_MODEL: workflow-v1 declaration');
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
    await registerStore({
      id: 'ext',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir({ env }),
    });

    const storeChange = path.join(storeRoot, 'tspec', 'changes', 'store-graph-view');
    const storeTasks = path.join(storeChange, 'tasks.org');
    await fs.mkdir(storeChange, { recursive: true });
    await fs.writeFile(path.join(storeRoot, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(path.join(storeChange, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(
      storeTasks,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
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
      ['task', 'next', '--runnable', '--identity-ids', '--change', 'store-graph-view', '--store', 'ext', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(storeRes.exitCode, storeRes.stderr + storeRes.stdout).toBe(0);
    const parsedStore = JSON.parse(storeRes.stdout);
    expect(parsedStore.root).toMatchObject({ source: 'store', store_id: 'ext' });
    expect(parsedStore.runnable.startable.map((item: { id: string }) => item.id)).toEqual(['ext-leaf']);
    expect(Buffer.compare(await fs.readFile(storeTasks), beforeStoreBytes)).toBe(0);
  });
});

describe('tspec task next --runnable --start batch start', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const changeFlags = ['--change', 'batch-demo'];

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-batch-')));
    changeDir = path.join(cwd, 'tspec', 'changes', 'batch-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  const seed = async (): Promise<string> => {
    const content = [
      '#+TITLE: Batch Demo',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO 阶段一',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':END:',
      '** TODO Alpha',
      ':PROPERTIES:',
      ':ID: alpha',
      ':END:',
      '*** Criteria',
      'Alpha done.',
      '** TODO Beta',
      ':PROPERTIES:',
      ':ID: beta',
      ':END:',
      '*** Criteria',
      'Beta done.',
      '** DOING Gamma',
      ':PROPERTIES:',
      ':ID: gamma',
      ':END:',
      '*** Criteria',
      'Gamma done.',
      '** TODO Blocked Delta',
      ':PROPERTIES:',
      ':ID: delta',
      ':DEPENDS_ON: missing-task',
      ':END:',
      '*** Criteria',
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DOING Only Doing',
      ':PROPERTIES:',
      ':ID: only',
      ':END:',
      '** Criteria',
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

describe('tspec task graph --format mermaid', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  const changeFlags = ['--change', 'graph-mermaid'];

  function fixture(): string {
    return [
      '#+TITLE: Task Graph Mermaid Demo',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Platform Root',
      ':PROPERTIES:',
      ':ID: p-root',
      ':END:',
      '** DONE Direct "Leaf" <tag> & #1',
      ':PROPERTIES:',
      ':ID: l-direct',
      ':END:',
      '*** Criteria',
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
    changeDir = path.join(cwd, 'tspec', 'changes', 'graph-mermaid');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(sourcePath, fixture(), 'utf8');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('prints every task as a node with parent-child tree edges and dependency arrows while graph data stays complete', async () => {
    const before = await fs.readFile(sourcePath);
    const loaded = await loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    expect(loaded.missing).toBe(false);
    if (loaded.missing) return;
    const mermaid = renderOrgTaskGraphMermaid(loaded.graph).source;

    const rootNode = nodeIdFor(mermaid, '1');
    const directNode = nodeIdFor(mermaid, '1.1');
    const midNode = nodeIdFor(mermaid, '1.2');
    const deepNode = nodeIdFor(mermaid, '1.2.1');
    const consumerNode = nodeIdFor(mermaid, '2');
    const consumerLeafNode = nodeIdFor(mermaid, '2.1');
    expect(rootNode).toBeDefined();
    expect(directNode).toBeDefined();
    expect(midNode).toBeDefined();
    expect(deepNode).toBeDefined();
    expect(consumerNode).toBeDefined();
    expect(consumerLeafNode).toBeDefined();
    expect(mermaid).toContain('flowchart TD');
    expect(mermaid).toContain('id:p-root · 1/2 leaves closed');
    expect(mermaid).not.toMatch(/^  subgraph (?!legend\[)/mu);
    const treeArrows = mermaid.split('\n').filter((line) => /^\s+\w+ --> \w+$/u.test(line));
    expect(treeArrows).toEqual(expect.arrayContaining([
      `  ${rootNode} --> ${directNode}`,
      `  ${rootNode} --> ${midNode}`,
      `  ${midNode} --> ${deepNode}`,
      `  ${consumerNode} --> ${consumerLeafNode}`,
    ]));
    const dependencyArrows = mermaid.split('\n').filter((line) => /^\s+\w+ ==> \w+$/u.test(line));
    expect(dependencyArrows).toEqual(expect.arrayContaining([
      `  ${rootNode} ==> ${consumerNode}`,
      `  ${deepNode} ==> ${consumerNode}`,
      `  ${deepNode} ==> ${consumerLeafNode}`,
    ]));
    expect(mermaid).toContain('legend_details["Depth: all');
    expect(mermaid).not.toContain('leaked evidence arrow');
    expect(mermaid).not.toContain('init:');

    expect(loaded.graph.nodes.map((node) => node.id)).toEqual([
      'p-root',
      'l-direct',
      'p-mid',
      'l-deep',
      'p-consumer',
      'l-consumer',
    ]);
    expect(Buffer.compare(await fs.readFile(sourcePath), before)).toBe(0);
  });

  it('keeps collapsed parent nodes at --depth with omitted counts, then restores the original edges when expanded', async () => {
    const before = await fs.readFile(sourcePath);
    const loaded = await loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    expect(loaded.missing).toBe(false);
    if (loaded.missing) return;

    const collapsed = renderOrgTaskGraphMermaid(loaded.graph, { depth: 1 }).source;
    expect(collapsed).toContain('hidden tasks: 4 · omitted dependencies: 2');
    expect(collapsed).toContain('id:p-root · 1/2 leaves closed · 3 hidden tasks');
    expect(collapsed).not.toContain('subgraph frame_');
    expect(collapsed).not.toContain('--> node_');
    expect(collapsed).toContain(
      `  ${nodeIdFor(collapsed, '1')} ==> ${nodeIdFor(collapsed, '2')}`
    );

    const midDepth = renderOrgTaskGraphMermaid(loaded.graph, { depth: 2 }).source;
    expect(nodeIdFor(midDepth, '1')).toBeDefined();
    expect(nodeIdFor(midDepth, '1.2.1')).toBeUndefined();
    expect(midDepth).toContain('id:p-mid · 0/1 leaves closed · 1 hidden task');
    expect(midDepth).toContain('hidden tasks: 1 · omitted dependencies: 2');

    const expanded = renderOrgTaskGraphMermaid(loaded.graph, { depth: 3 }).source;
    expect(nodeIdFor(expanded, '1.2')).toBeDefined();
    expect(expanded).toContain('hidden tasks: 0 · omitted dependencies: 0');
    const expandedDeep = nodeIdFor(expanded, '1.2.1');
    expect(expandedDeep).toBeDefined();
    expect(expanded).toContain(`  ${expandedDeep} ==> `);

    expect(Buffer.compare(await fs.readFile(sourcePath), before)).toBe(0);
  });

  it('rejects non-positive or malformed depths', async () => {
    const before = await fs.readFile(sourcePath);
    for (const depth of ['0', 'abc', '1.5']) {
      expect(() => parseOrgTaskGraphMermaidDepth(depth)).toThrow(/positive integer/u);
    }
    expect(Buffer.compare(await fs.readFile(sourcePath), before)).toBe(0);
  });
});

describe('tspec task graph text wave summary and warnings', () => {
  let cwd: string;
  let changeDir: string;

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-graph-waves-')));
    changeDir = path.join(cwd, 'tspec', 'changes', 'waves-text');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Upstream', ':PROPERTIES:', ':ID: l-up', ':END:',
      '* TODO Downstream', ':PROPERTIES:', ':ID: l-down', ':DEPENDS_ON: l-up', ':END:',
      '* DONE Delivered', ':PROPERTIES:', ':ID: l-done', ':END:',
      '** Criteria', '- done',
      ...makePassBlock('**', '- done'),
      '* TODO After done', ':PROPERTIES:', ':ID: l-after', ':DEPENDS_ON: l-done', ':END:',
      '* TODO Dangling', ':PROPERTIES:', ':ID: l-dangle', ':DEPENDS_ON: missing-id', ':END:',
      '',
    ].join('\n'), 'utf8');
  });

  afterEach(async () => fs.rm(cwd, { recursive: true, force: true }));

  it('groups runnable waves and reports unresolved dependency diagnostics', async () => {
    const sourcePath = path.join(changeDir, 'tasks.org');
    const loaded = await loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    expect(loaded.missing).toBe(false);
    if (loaded.missing) return;
    expect(loaded.graph.summary).toMatchObject({
      leafCount: 5,
      deliveredLeafCount: 1,
      cancelledLeafCount: 0,
      closedLeafCount: 1,
      incompleteLeafCount: 4,
    });
    expect(loaded.graph.diagnostics).toEqual([
      expect.objectContaining({
        code: 'dangling_dependency',
        taskId: 'l-dangle',
        dependencyId: 'missing-id',
      }),
    ]);
    const runnable = selectRunnableOrgTasks(loaded.graph);
    expect(runnable.startable.map((task) => task.orgId)).toEqual(['l-up', 'l-after']);
    expect(runnable.blocked.map((task) => task.orgId)).toEqual(['l-down', 'l-dangle']);
    expect(groupOrgTaskWaves(runnable).map((wave) => wave.tasks.map((task) => task.orgId))).toEqual([
      ['l-up'],
      ['l-after'],
    ]);
  });
});

describe('internal read-only task graph projection contract (315058ed)', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;
  let cacheRoot: string;
  let prevCacheDir: string | undefined;

  const PARENT_ID = '11111111-aaaa-4111-8111-111111111111';
  const CHILD_ID = '22222222-bbbb-4222-8222-222222222222';
  const CONSUMER_ID = '33333333-cccc-4333-8333-333333333333';
  const MISSING_ID = '44444444-dddd-4444-8444-444444444444';

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-graph-contract-')));
    cacheRoot = path.join(cwd, 'os-cache');
    prevCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheRoot;
    changeDir = path.join(cwd, 'tspec', 'changes', 'contract-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    if (prevCacheDir === undefined) delete process.env.TSPEC_CACHE_DIR;
    else process.env.TSPEC_CACHE_DIR = prevCacheDir;
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('pins the read-only projection exports including ORG_TASK_GRAPH_FORMAT_VERSION', () => {
    expect(PROJECTED_FORMAT_VERSION).toBe(ORG_TASK_GRAPH_FORMAT_VERSION);
    expect(typeof loadProjectedOrgTaskGraph).toBe('function');
    expect(typeof projectOrgTaskGraph).toBe('function');
    expect(typeof buildOrgTaskGraphFromContent).toBe('function');
    expect(typeof projectOrgTaskDependencyIndex).toBe('function');
  });

  it('returns full UUIDs, states, ownership, edges, summary, and diagnostics in readonly mode without creating repo or cache files', async () => {
    const content = [
      '#+TITLE: Internal Graph Contract',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO Parent Scope',
      ':PROPERTIES:',
      `:ID: ${PARENT_ID}`,
      ':HANDLE: parent-scope',
      ':END:',
      '** DONE Child Leaf',
      ':PROPERTIES:',
      `:ID: ${CHILD_ID}`,
      ':HANDLE: child-leaf',
      ':END:',
      '*** Criteria',
      '- Child complete',
      ...makePassBlock('***', '- Child complete'),
      '* TODO Consumer Leaf',
      ':PROPERTIES:',
      `:ID: ${CONSUMER_ID}`,
      ':HANDLE: consumer-leaf',
      `:DEPENDS_ON: ${CHILD_ID}, ${MISSING_ID}`,
      ':END:',
      '',
    ].join('\n');
    const rawBytes = Buffer.from(content, 'utf8');
    await fs.writeFile(sourcePath, rawBytes);
    await fs.writeFile(path.join(changeDir, ORG_TASK_GRAPH_FILENAME), '{ignored-legacy-cache', 'utf8');
    const entriesBefore = (await fs.readdir(changeDir)).sort();

    const loaded = await loadProjectedOrgTaskGraph({
      changeDir,
      sourcePath,
      mode: 'readonly',
    });
    expect(loaded.missing).toBe(false);
    if (loaded.missing) return;
    expect(loaded.persisted).toBe(false);
    expect(loaded.graph.nodes.map((node) => ({ id: node.id, state: node.state, parentId: node.parentId }))).toEqual([
      { id: PARENT_ID, state: 'TODO', parentId: undefined },
      { id: CHILD_ID, state: 'DONE', parentId: PARENT_ID },
      { id: CONSUMER_ID, state: 'TODO', parentId: undefined },
    ]);
    expect(loaded.graph.ownership).toEqual([
      { parentId: PARENT_ID, childId: CHILD_ID, kind: 'owns' },
    ]);
    expect(loaded.graph.edges).toEqual([
      { declaration: CHILD_ID, fromTaskId: CONSUMER_ID, toTaskId: CHILD_ID, kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      { declaration: MISSING_ID, fromTaskId: CONSUMER_ID, toTaskId: MISSING_ID, kind: 'depends_on', resolved: false, fromRole: 'leaf' },
      { fromTaskId: CHILD_ID, toTaskId: PARENT_ID, kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
    ]);
    expect(loaded.graph.summary).toEqual({
      leafCount: 2,
      deliveredLeafCount: 1,
      cancelledLeafCount: 0,
      closedLeafCount: 1,
      incompleteLeafCount: 1,
    });
    expect(loaded.graph.diagnostics).toEqual([
      expect.objectContaining({
        code: 'dangling_dependency',
        taskId: CONSUMER_ID,
        dependencyId: MISSING_ID,
      }),
    ]);

    expect(Buffer.compare(await fs.readFile(sourcePath), rawBytes)).toBe(0);
    expect((await fs.readdir(changeDir)).sort()).toEqual(entriesBefore);
    await expect(fs.stat(cacheRoot)).rejects.toMatchObject({ code: 'ENOENT' });

    const taskHelp = await runCLI(['task', '--help'], { cwd });
    expect(taskHelp.exitCode).toBe(0);
    for (const forbidden of ['graph', '--format', '--output', '--max-nodes', '--include-evidence-body']) {
      expect(taskHelp.stdout).not.toContain(forbidden);
    }

    const removed = await runCLI(['task', 'graph', '--change', 'contract-demo', '--json'], { cwd });
    expect(removed.exitCode).toBe(1);
    expect(JSON.parse(removed.stdout).status[0]?.code).toBe('unknown_command');
    expect((await fs.readdir(changeDir)).sort()).toEqual(entriesBefore);
  });
});
