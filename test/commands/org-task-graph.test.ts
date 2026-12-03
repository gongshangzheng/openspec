import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { ORG_TASK_GRAPH_FILENAME } from '../../src/core/org-task-graph-store.js';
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
      incomplete: ['3 (id:l-cancel, CANCELLED)'],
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

  it('rejects --runnable --start without mutating tasks, rejects legacy formats, and supports --store from nested subdirectories', async () => {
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

    const unsupportedStart = await runCLI(['task', 'next', '--runnable', '--start', ...changeFlags, '--json'], {
      cwd,
    });
    expect(unsupportedStart.exitCode).toBe(1);
    expect(unsupportedStart.stdout + unsupportedStart.stderr).toContain('not implemented');
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeValid)).toBe(0);

    const legacy = [
      '* 1. Legacy Group',
      '** TODO Legacy Leaf',
      ':PROPERTIES:',
      ':ID: legacy-1',
      ':END:',
      '',
    ].join('\n');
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
});
