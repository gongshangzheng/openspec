import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyOrgTaskMutation, planOrgTaskBatch, planOrgTaskMutation } from '../../src/core/org-task-editor.js';
import {
  computeCriteriaSha256,
  evaluateOrgTaskEvidence,
} from '../../src/core/org-task-evidence.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { evaluateOrgTaskExecution } from '../../src/core/org-task-execution.js';
import { runCLI } from '../helpers/run-cli.js';

const HEADER = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
];

function leafSource(
  state: string,
  options: { driver?: string | null; evidence?: string[] } = {}
): string {
  const lines = [
    ...HEADER,
    `* ${state} Leaf title`,
    ':PROPERTIES:',
    ':ID: leaf',
    ...(options.driver === null ? [] : [`:DRIVER: ${options.driver ?? 'driver-1'}`]),
    ':END:',
    '** Criteria',
    'Leaf passes',
  ];
  if (options.evidence?.length) lines.push('** Evidences', ...options.evidence);
  return lines.join('\n') + '\n';
}

function parentSource(state: string): string {
  return [
    ...HEADER,
    `* ${state} Parent title`,
    ':PROPERTIES:',
    ':ID: parent',
    ':END:',
    '** TODO Child',
    ':PROPERTIES:',
    ':ID: child',
    ':DRIVER: driver-1',
    ':END:',
    '*** Criteria',
    'Child passes',
    '',
  ].join('\n');
}

const RECORDER = 'tester-1';
const NOW = '2026-12-21T10:00:00Z';

describe('org-task verify state machine', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-verify-state-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('rejects accept for every non-VERIFY state and accepts a VERIFY leaf in one write', () => {
    for (const state of ['TODO', 'DOING', 'DONE', 'CANCELLED', 'ABORTED'] as const) {
      expect(
        () =>
          planOrgTaskMutation(leafSource(state), 'tasks.org', {
            type: 'accept',
            taskId: 'id:leaf',
            recorder: RECORDER,
            recordedAt: NOW,
          }),
        state
      ).toThrow(/only a VERIFY task can be accepted/);
    }
    expect(() =>
      planOrgTaskMutation(parentSource('WAITING'), 'tasks.org', {
        type: 'accept',
        taskId: 'id:parent',
        recorder: RECORDER,
        recordedAt: NOW,
      })
    ).toThrow(/parent task and cannot be accepted/);

    const plan = planOrgTaskMutation(leafSource('VERIFY'), 'tasks.org', {
      type: 'accept',
      taskId: 'id:leaf',
      recorder: RECORDER,
      recordedAt: NOW,
    });
    expect(plan.changed).toBe(true);
    expect(plan.nextContent).toContain('* DONE Leaf title');
    expect(plan.nextContent).toContain(':RESULT: pass');
    expect(plan.nextContent).toContain(`:RECORDER: ${RECORDER}`);
    expect(plan.nextContent).toContain(`:CRITERIA_SHA256: ${computeCriteriaSha256('Leaf passes')}`);
    expect(plan.details).toMatchObject({ state: 'DONE', recorder: RECORDER });
  });

  it('allows submit only from DOING and writes no evidence', () => {
    for (const state of ['TODO', 'VERIFY', 'DONE', 'CANCELLED', 'ABORTED'] as const) {
      expect(
        () =>
          planOrgTaskMutation(leafSource(state), 'tasks.org', {
            type: 'submit',
            taskId: 'id:leaf',
          }),
        state
      ).toThrow(/only a DOING leaf can be submitted/);
    }
    expect(() =>
      planOrgTaskMutation(parentSource('WAITING'), 'tasks.org', {
        type: 'submit',
        taskId: 'id:parent',
      })
    ).toThrow(/parent task and cannot be submitted/);

    const before = leafSource('DOING');
    const plan = planOrgTaskMutation(before, 'tasks.org', { type: 'submit', taskId: 'id:leaf' });
    expect(plan.nextContent).toContain('* VERIFY Leaf title');
    expect(plan.nextContent).not.toContain(':RESULT:');
    expect(plan.nextContent).not.toContain(':RECORDER:');
    expect(plan.details).toMatchObject({ state: 'VERIFY', driver: 'driver-1' });
  });

  it('allows reject only from VERIFY, requires a reason, and invalidates an earlier pass', () => {
    for (const state of ['TODO', 'DOING', 'DONE', 'CANCELLED', 'ABORTED'] as const) {
      expect(
        () =>
          planOrgTaskMutation(leafSource(state), 'tasks.org', {
            type: 'reject',
            taskId: 'id:leaf',
            recorder: RECORDER,
            reason: 'missing tests',
            recordedAt: NOW,
          }),
        state
      ).toThrow(/only a VERIFY task can be rejected/);
    }
    expect(() =>
      planOrgTaskMutation(leafSource('VERIFY'), 'tasks.org', {
        type: 'reject',
        taskId: 'id:leaf',
        recorder: RECORDER,
        reason: '   ',
        recordedAt: NOW,
      })
    ).toThrow(/requires a non-empty --reason/);

    const sha = computeCriteriaSha256('Leaf passes')!;
    const priorPass = [
      '*** [PASS] 2026-12-20T10:00:00Z Accepted earlier',
      ':PROPERTIES:',
      ':ID: 63708f44-2383-5deb-8265-03412fec8351',
      ':SLUG: rec-01',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-12-20T10:00:00Z',
      ':RECORDER: tester-0',
      ':END:',
      'Accepted by tester-0.',
    ].join('\n');
    const source = leafSource('VERIFY', { evidence: [priorPass] });
    expect(evaluateOrgTaskEvidence(parseOrgTasksDocument(source, 'tasks.org').tasks[0].task).validPass).toBe(true);

    const plan = planOrgTaskMutation(source, 'tasks.org', {
      type: 'reject',
      taskId: 'id:leaf',
      recorder: RECORDER,
      reason: 'missing regression test',
      recordedAt: NOW,
    });
    expect(plan.nextContent).toContain('* DOING Leaf title');
    expect(plan.nextContent).toContain(':RESULT: fail');
    expect(plan.nextContent).toContain(':RECORDER: tester-1');
    expect(plan.nextContent).toContain('missing regression test');
    expect(plan.details).toMatchObject({ state: 'DOING', recorder: RECORDER });
    const evaluated = evaluateOrgTaskEvidence(parseOrgTasksDocument(plan.nextContent, 'tasks.org').tasks[0].task);
    expect(evaluated.validPass).toBe(false);
    expect(evaluated.latestMatchingRecord?.result).toBe('fail');
  });

  it('rejects missing driver, missing recorder, and self-verification without writing bytes', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const verifyWithDriver = leafSource('VERIFY');
    await fs.writeFile(sourcePath, verifyWithDriver, 'utf-8');
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'accept', taskId: 'id:leaf', recorder: RECORDER })
    ).resolves.toMatchObject({ applied: true });
    const acceptedBytes = await fs.readFile(sourcePath, 'utf-8');
    expect(acceptedBytes).toContain(':RECORDER: tester-1');

    await fs.writeFile(sourcePath, verifyWithDriver, 'utf-8');
    for (const [mutation, pattern] of [
      [{ type: 'accept' as const, taskId: 'id:leaf', recorder: '' }, /non-empty --recorder/],
      [{ type: 'accept' as const, taskId: 'id:leaf', recorder: 'driver-1' }, /must differ from the :DRIVER:/],
      [
        { type: 'reject' as const, taskId: 'id:leaf', recorder: '', reason: 'nope' },
        /non-empty --recorder/,
      ],
      [
        { type: 'reject' as const, taskId: 'id:leaf', recorder: 'driver-1', reason: 'nope' },
        /must differ from the :DRIVER:/,
      ],
    ] as const) {
      await expect(applyOrgTaskMutation(sourcePath, mutation)).rejects.toThrow(pattern);
      expect(await fs.readFile(sourcePath, 'utf-8')).toBe(verifyWithDriver);
    }

    const noDriver = leafSource('DOING', { driver: null });
    await fs.writeFile(sourcePath, noDriver, 'utf-8');
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'submit', taskId: 'id:leaf' })
    ).rejects.toThrow(/has no :DRIVER:/);
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(noDriver);

    const verifyNoDriver = leafSource('VERIFY', { driver: null });
    await fs.writeFile(sourcePath, verifyNoDriver, 'utf-8');
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'accept', taskId: 'id:leaf', recorder: RECORDER })
    ).rejects.toThrow(/has no :DRIVER:/);
    await expect(
      applyOrgTaskMutation(sourcePath, {
        type: 'reject',
        taskId: 'id:leaf',
        recorder: RECORDER,
        reason: 'nope',
      })
    ).rejects.toThrow(/has no :DRIVER:/);
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(verifyNoDriver);

    const doing = leafSource('DOING');
    await fs.writeFile(sourcePath, doing, 'utf-8');
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'accept', taskId: 'id:leaf', recorder: RECORDER })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_verify' } });
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(doing);
  });

  it('preserves BOM and CRLF through submit, reject, and accept', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const crlf = (content: string) => '\uFEFF' + content.replace(/\n/g, '\r\n');
    await fs.writeFile(sourcePath, crlf(leafSource('DOING')), 'utf-8');
    await applyOrgTaskMutation(sourcePath, { type: 'submit', taskId: 'id:leaf' });
    const submitted = await fs.readFile(sourcePath, 'utf-8');
    expect(submitted.startsWith('\uFEFF')).toBe(true);
    expect(submitted.replace(/\r\n/g, '')).not.toContain('\n');
    expect(submitted).toContain('* VERIFY Leaf title');

    await applyOrgTaskMutation(sourcePath, {
      type: 'reject',
      taskId: 'id:leaf',
      recorder: RECORDER,
      reason: 'retry needed',
      recordedAt: NOW,
    });
    const rejected = await fs.readFile(sourcePath, 'utf-8');
    expect(rejected.startsWith('\uFEFF')).toBe(true);
    expect(rejected.replace(/\r\n/g, '')).not.toContain('\n');
    expect(rejected).toContain('* DOING Leaf title');

    await applyOrgTaskMutation(sourcePath, { type: 'submit', taskId: 'id:leaf' });
    await applyOrgTaskMutation(sourcePath, {
      type: 'accept',
      taskId: 'id:leaf',
      recorder: RECORDER,
      recordedAt: NOW,
    });
    const accepted = await fs.readFile(sourcePath, 'utf-8');
    expect(accepted.startsWith('\uFEFF')).toBe(true);
    expect(accepted.replace(/\r\n/g, '')).not.toContain('\n');
    expect(accepted).toContain('* DONE Leaf title');
  });

  it('writes the canonical VERIFY directive on create and drops done from batch actions', () => {
    const created = planOrgTaskMutation('', 'tasks.org', {
      type: 'create',
      id: '1',
      title: 'First leaf',
    });
    expect(created.nextContent).toContain('#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED');

    expect(() =>
      planOrgTaskBatch(leafSource('DOING'), 'tasks.org', {
        action: 'done' as never,
        taskIds: ['id:leaf'],
      })
    ).toThrow("Invalid batch action 'done': expected start, cancel, or abort.");
  });

  it('reads VERIFY via task tree, excludes it from task next --runnable, and separates split history from new leaf acceptance', async () => {
    const changeDir = path.join(tempDir, 'tspec', 'changes', 'verify-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(tempDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 11111111-1111-4111-8111-111111111111',
        'slug: verify-demo',
        'state: active',
        'created: 2026-12-26',
        '',
      ].join('\n'),
      'utf-8'
    );
    const parentId = '22222222-2222-4222-8222-222222222222';
    const verifyLeafId = '33333333-3333-4333-8333-333333333333';
    const todoLeafId = '44444444-4444-4444-8444-444444444444';
    const tasksPath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(
      tasksPath,
      [
        '#+TITLE: Verify Demo',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO Parent Group',
        ':PROPERTIES:',
        `:ID: ${parentId}`,
        ':HANDLE: parent-group',
        ':END:',
        '** VERIFY Pending Leaf',
        ':PROPERTIES:',
        `:ID: ${verifyLeafId}`,
        ':HANDLE: pending-leaf',
        ':DRIVER: driver-1',
        ':END:',
        '*** Criteria',
        'Pending leaf verified.',
        '** TODO Ready Sibling',
        ':PROPERTIES:',
        `:ID: ${todoLeafId}`,
        ':HANDLE: ready-sibling',
        ':DRIVER: driver-1',
        ':END:',
        '*** Criteria',
        'Sibling verified.',
        '',
      ].join('\n'),
      'utf-8'
    );
    const before = await fs.readFile(tasksPath, 'utf-8');

    const execution = evaluateOrgTaskExecution(parseOrgTasksDocument(before, tasksPath));
    expect(execution.byId.get(parentId)?.materializedState).toBe('DOING');
    expect(execution.byId.get(verifyLeafId)?.materializedState).toBe('VERIFY');

    const tree = await runCLI(['task', 'tree', '--depth', '2', '--change', 'verify-demo', '--json'], {
      cwd: tempDir,
    });
    expect(tree.exitCode, tree.stdout + tree.stderr).toBe(0);
    const treePayload = JSON.parse(tree.stdout);
    expect(treePayload.nodes[0].children.map((child: { handle: string; state: string }) => [child.handle, child.state])).toEqual([
      ['pending-leaf', 'VERIFY'],
      ['ready-sibling', 'TODO'],
    ]);

    const runnable = await runCLI(['task', 'next', '--runnable', '--change', 'verify-demo', '--json'], {
      cwd: tempDir,
    });
    expect(runnable.exitCode, runnable.stdout + runnable.stderr).toBe(0);
    const runnablePayload = JSON.parse(runnable.stdout).runnable;
    expect(runnablePayload.startable.map((t: { handle: string }) => t.handle)).toEqual(['ready-sibling']);
    expect(runnablePayload.resumable).toEqual([]);
    expect(runnablePayload.blocked.map((t: { handle: string }) => t.handle)).toContain('pending-leaf');
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(before);

    // Start ready sibling and confirm granularity/split check guidance.
    const started = await runCLI(['task', 'start', `id:${todoLeafId}`, '--change', 'verify-demo', '--json'], {
      cwd: tempDir,
    });
    expect(started.exitCode, started.stdout + started.stderr).toBe(0);
    const startedPayload = JSON.parse(started.stdout);
    expect(startedPayload.details.guidance).toMatchObject({ code: 'review_task_granularity' });
    expect(startedPayload.details.guidance.message).toContain('Confirm leaf scope and criteria');
    expect(startedPayload.hint).toContain('tspec task next --start');
  });

  it('rejects WAITING leaf and parent accept/submit/reject without modifying bytes and treats VERIFY as an unfinished leaf for reopen/unstart/cancel/abort', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const waitingLeaf = leafSource('WAITING');
    await fs.writeFile(sourcePath, waitingLeaf, 'utf-8');
    const waitingLeafBytes = await fs.readFile(sourcePath);

    for (const mutation of [
      { type: 'accept' as const, taskId: 'id:leaf', recorder: RECORDER, recordedAt: NOW },
      { type: 'submit' as const, taskId: 'id:leaf' },
      { type: 'reject' as const, taskId: 'id:leaf', recorder: RECORDER, reason: 'waiting', recordedAt: NOW },
    ] as const) {
      await expect(applyOrgTaskMutation(sourcePath, mutation)).rejects.toMatchObject({
        name: 'OrgTaskParseError',
        message: expect.stringContaining('WAITING is only allowed on parent tasks'),
      });
      expect(Buffer.compare(await fs.readFile(sourcePath), waitingLeafBytes)).toBe(0);
    }

    const waitingParent = parentSource('WAITING');
    await fs.writeFile(sourcePath, waitingParent, 'utf-8');
    const waitingParentBytes = await fs.readFile(sourcePath);

    for (const [mutation, expectedCode] of [
      [{ type: 'accept' as const, taskId: 'id:parent', recorder: RECORDER, recordedAt: NOW }, 'parent_task_not_acceptable'],
      [{ type: 'submit' as const, taskId: 'id:parent' }, 'parent_task_not_submittable'],
      [
        { type: 'reject' as const, taskId: 'id:parent', recorder: RECORDER, reason: 'waiting', recordedAt: NOW },
        'parent_task_not_rejectable',
      ],
    ] as const) {
      await expect(applyOrgTaskMutation(sourcePath, mutation)).rejects.toMatchObject({
        diagnostic: { code: expectedCode },
      });
      expect(Buffer.compare(await fs.readFile(sourcePath), waitingParentBytes)).toBe(0);
    }

    const verify = leafSource('VERIFY');
    await fs.writeFile(sourcePath, verify, 'utf-8');
    const verifyBytes = await fs.readFile(sourcePath);

    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'reopen', taskId: 'id:leaf', reason: 'not done', recordedAt: NOW })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_done' } });
    expect(Buffer.compare(await fs.readFile(sourcePath), verifyBytes)).toBe(0);

    await expect(
      applyOrgTaskMutation(sourcePath, {
        type: 'unstart',
        taskId: 'id:leaf',
        reason: 'still in verify',
        force: true,
        recordedAt: NOW,
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_doing' } });
    expect(Buffer.compare(await fs.readFile(sourcePath), verifyBytes)).toBe(0);

    const cancelled = await applyOrgTaskMutation(sourcePath, {
      type: 'cancel',
      taskId: 'id:leaf',
      reason: 'superseded during verify',
      recordedAt: NOW,
    });
    expect(cancelled.applied).toBe(true);
    expect(cancelled.nextContent).toContain('* CANCELLED Leaf title');
    expect(cancelled.nextContent).toContain('superseded during verify');

    await fs.writeFile(sourcePath, verify, 'utf-8');
    const aborted = await applyOrgTaskMutation(sourcePath, {
      type: 'abort',
      taskId: 'id:leaf',
      reason: 'blocked during verify',
      recordedAt: NOW,
    });
    expect(aborted.applied).toBe(true);
    expect(aborted.nextContent).toContain('* ABORTED Leaf title');
    expect(aborted.nextContent).toContain('blocked during verify');
  });
});
