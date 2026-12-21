import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

let root: string;

function tasksOrg(bodyLines: readonly string[]): string {
  return [
    '#+TITLE: Workflow CLI Fixture',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
    ...bodyLines,
    '',
  ].join('\n');
}

function writeChange(name: string, bodyLines: readonly string[]): { changeDir: string; tasksPath: string } {
  const changeDir = path.join(root, 'tspec', 'changes', name);
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(
    path.join(changeDir, '.openspec.yaml'),
    'schema: spec-driven-org\nskip_specs: true\ntask_model: workflow-v1\n',
    'utf-8'
  );
  const tasksPath = path.join(changeDir, 'tasks.org');
  fs.writeFileSync(tasksPath, tasksOrg(bodyLines), 'utf-8');
  return { changeDir, tasksPath };
}

async function expectJson(args: string[]): Promise<Record<string, any>> {
  const result = await runCLI(args, { cwd: root });
  expect(result.exitCode, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`).toBe(0);
  return JSON.parse(result.stdout) as Record<string, any>;
}

function combined(result: { stdout: string; stderr: string }): string {
  return `${result.stdout}\n${result.stderr}`;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-workflow-cli-'));
  fs.mkdirSync(path.join(root, 'tspec', 'changes'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('workflow-v1 CLI end-to-end without torcho', () => {
  it('suspends a decision node, resumes after decide, and cancels unselected branches', async () => {
    const { changeDir, tasksPath } = writeChange('decision-demo', [
      '* TODO Choose rollout strategy',
      ':PROPERTIES:',
      ':ID: dec-rollout',
      ':KIND: decision',
      ':OPTIONS: keep-dual-format, single-format',
      ':BRANCH_keep-dual-format: branch-dual',
      ':BRANCH_single-format: branch-single',
      ':END:',
      'Should rollout keep both formats?',
      '*** Acceptance Criteria',
      '- Rollout strategy chosen',
      '* TODO Dual format leaf',
      ':PROPERTIES:',
      ':ID: branch-dual',
      ':END:',
      '*** Acceptance Criteria',
      '- Dual format delivered',
      '* TODO Single format leaf',
      ':PROPERTIES:',
      ':ID: branch-single',
      ':END:',
      '*** Acceptance Criteria',
      '- Single format delivered',
    ]);

    const nextBefore = await expectJson(['task', 'next', '--change', 'decision-demo', '--json']);
    expect(nextBefore.next).toMatchObject({ state: 'ready', id: 'dec-rollout' });

    const suspended = await expectJson([
      'task',
      'start',
      'id:dec-rollout',
      '--change',
      'decision-demo',
      '--json',
    ]);
    expect(suspended).toMatchObject({
      operation: 'suspend-decision',
      taskId: 'dec-rollout',
      previousState: 'TODO',
      state: 'WAITING',
    });
    expect(suspended.pending).toMatchObject({
      question: 'Should rollout keep both formats?',
      reason: 'Choose rollout strategy',
      resume_state: 'Executing',
      options: [
        { slug: 'keep-dual-format', summary: 'keep-dual-format' },
        { slug: 'single-format', summary: 'single-format' },
      ],
    });
    expect(fs.existsSync(path.join(changeDir, 'decisions.yaml'))).toBe(true);
    expect(fs.readFileSync(tasksPath, 'utf-8')).toContain('* WAITING Choose rollout strategy');

    const nextPending = await expectJson(['task', 'next', '--change', 'decision-demo', '--json']);
    expect(nextPending.next).toMatchObject({
      state: 'blocked',
      id: 'dec-rollout',
      reason: 'decision_pending',
    });

    const decided = await expectJson([
      'decide',
      'keep-dual-format',
      '--change',
      'decision-demo',
      '--reason',
      'Existing consumers still require the dual format',
      '--json',
    ]);
    expect(decided).toMatchObject({
      status: 'resolved',
      selectedSlug: 'keep-dual-format',
      resumeState: 'Executing',
    });

    const resumed = await expectJson(['task', 'next', '--change', 'decision-demo', '--json']);
    expect(resumed.next).toMatchObject({ state: 'ready', id: 'dec-rollout', taskState: 'DOING' });
    const written = fs.readFileSync(tasksPath, 'utf-8');
    expect(written).toContain('* DOING Choose rollout strategy');
    expect(written).toContain('* TODO Dual format leaf');
    expect(written).toContain('* CANCELLED Single format leaf');
    expect(written).toContain('decision: keep-dual-format');
  });

  it('rejects bare letter and UUID decision option slugs before writing decisions.yaml', async () => {
    const invalidOptions = [
      { slug: 'A', expected: /at least 3 characters/ },
      { slug: '123e4567-e89b-12d3-a456-426614174000', expected: /semantic name, not a UUID/ },
    ];
    for (const [index, entry] of invalidOptions.entries()) {
      const name = `invalid-decision-${index}`;
      const { changeDir, tasksPath } = writeChange(name, [
        '* TODO Pick option',
        ':PROPERTIES:',
        ':ID: dec-invalid',
        ':KIND: decision',
        `:OPTIONS: ${entry.slug}, keep-dual-format`,
        ':BRANCH_keep-dual-format: leaf-a',
        ':END:',
        'Pick a valid option.',
        '*** Acceptance Criteria',
        '- Option selected',
        '* TODO Candidate leaf',
        ':PROPERTIES:',
        ':ID: leaf-a',
        ':END:',
        '*** Acceptance Criteria',
        '- Candidate delivered',
      ]);
      const before = fs.readFileSync(tasksPath);
      const result = await runCLI(
        ['task', 'start', 'id:dec-invalid', '--change', name, '--json'],
        { cwd: root }
      );
      expect(result.exitCode).toBe(1);
      expect(combined(result)).toMatch(entry.expected);
      expect(fs.existsSync(path.join(changeDir, 'decisions.yaml'))).toBe(false);
      expect(fs.readFileSync(tasksPath)).toEqual(before);
    }
  });

  it('requires auto, independent, and manual gate evidence and validates independent recorder rules', async () => {
    const checkCommand = `"${process.execPath}" -e "process.exit(0)"`;
    const { tasksPath } = writeChange('gate-demo', [
      '* TODO Deliver report',
      ':PROPERTIES:',
      ':ID: g-deliver',
      ':DRIVER: agent-one',
      ':END:',
      '*** Acceptance Criteria',
      '- Report exists',
      '* TODO Gate signoff',
      ':PROPERTIES:',
      ':ID: g-gate',
      ':KIND: gate',
      `:CHECK: ${checkCommand}`,
      ':DEPENDS_ON: g-deliver',
      ':END:',
      '*** Acceptance Criteria',
      '- Gate accepted',
      '* TODO Followup after gate',
      ':PROPERTIES:',
      ':ID: g-after',
      ':DEPENDS_ON: g-gate',
      ':END:',
      '*** Acceptance Criteria',
      '- Followup complete',
    ]);

    const initialRunnable = await expectJson([
      'task',
      'next',
      '--runnable',
      '--change',
      'gate-demo',
      '--json',
    ]);
    expect(initialRunnable.runnable.startable.map((item: { id: string }) => item.id)).toEqual(['g-deliver']);
    const blockedAfter = initialRunnable.runnable.blocked.find(
      (item: { id: string }) => item.id === 'g-after'
    );
    expect(blockedAfter?.reason).toContain('gate_pending');
    expect(blockedAfter?.blockedBy[0]).toMatchObject({ reason: 'gate_pending' });

    await expectJson(['task', 'start', 'id:g-deliver', '--change', 'gate-demo', '--json']);
    await expectJson([
      'task',
      'evidence',
      'id:g-deliver',
      '--change',
      'gate-demo',
      '--result',
      'pass',
      '--body',
      'Report delivered',
      '--json',
    ]);
    const delivered = await expectJson(['task', 'done', 'id:g-deliver', '--change', 'gate-demo', '--json']);
    expect(delivered.details.state).toBe('DONE');

    const afterDelivery = await expectJson([
      'task',
      'next',
      '--runnable',
      '--change',
      'gate-demo',
      '--json',
    ]);
    expect(afterDelivery.runnable.startable.map((item: { id: string }) => item.id)).toEqual(['g-gate']);
    expect(
      afterDelivery.runnable.blocked.find((item: { id: string }) => item.id === 'g-after')?.reason
    ).toContain('gate_pending');

    await expectJson(['task', 'start', 'id:g-gate', '--change', 'gate-demo', '--json']);
    const doneMissingAll = await runCLI(['task', 'done', 'id:g-gate', '--change', 'gate-demo', '--json'], {
      cwd: root,
    });
    expect(doneMissingAll.exitCode).toBe(1);
    expect(combined(doneMissingAll)).toContain(
      'Gate evidence passed: none; missing or not passed: auto, independent, manual.'
    );

    const checked = await expectJson(['task', 'gate', 'check', 'id:g-gate', '--change', 'gate-demo', '--json']);
    expect(checked).toMatchObject({
      operation: 'gate-check',
      stage: 'auto',
      result: 'pass',
      exitCode: 0,
    });

    const selfIndependent = await runCLI(
      [
        'task',
        'evidence',
        'id:g-gate',
        '--change',
        'gate-demo',
        '--stage',
        'independent',
        '--result',
        'pass',
        '--recorder',
        'agent-one',
        '--body',
        'Self review attempt',
        '--json',
      ],
      { cwd: root }
    );
    expect(selfIndependent.exitCode).toBe(1);
    expect(combined(selfIndependent)).toContain(
      "Recorder 'agent-one' must differ from the DRIVER of task 'g-deliver'."
    );

    const independent = await expectJson([
      'task',
      'evidence',
      'id:g-gate',
      '--change',
      'gate-demo',
      '--stage',
      'independent',
      '--result',
      'pass',
      '--recorder',
      'reviewer-two',
      '--body',
      'Independent review accepted',
      '--json',
    ]);
    expect(independent).toMatchObject({
      operation: 'evidence',
      stage: 'independent',
      result: 'pass',
      recorder: 'reviewer-two',
    });

    const doneMissingManual = await runCLI(['task', 'done', 'id:g-gate', '--change', 'gate-demo', '--json'], {
      cwd: root,
    });
    expect(doneMissingManual.exitCode).toBe(1);
    expect(combined(doneMissingManual)).toContain(
      'Gate evidence passed: auto, independent; missing or not passed: manual.'
    );

    const released = await expectJson([
      'task',
      'gate',
      'release',
      'id:g-gate',
      '--change',
      'gate-demo',
      '--reason',
      'Human signed off the release',
      '--json',
    ]);
    expect(released).toMatchObject({
      operation: 'gate-release',
      stage: 'manual',
      result: 'pass',
      reason: 'Human signed off the release',
    });

    const done = await expectJson(['task', 'done', 'id:g-gate', '--change', 'gate-demo', '--json']);
    expect(done.details.state).toBe('DONE');
    const finalRunnable = await expectJson([
      'task',
      'next',
      '--runnable',
      '--change',
      'gate-demo',
      '--json',
    ]);
    expect(finalRunnable.runnable.startable.map((item: { id: string }) => item.id)).toEqual(['g-after']);
    const written = fs.readFileSync(tasksPath, 'utf-8');
    expect(written).toContain(':STAGE: auto');
    expect(written).toContain(':STAGE: independent');
    expect(written).toContain(':RECORDER: reviewer-two');
    expect(written).toContain(':STAGE: manual');
  });

  it('allows explicit manual verification to fill the independent gate slot for a driverless guarded task', async () => {
    const checkCommand = `"${process.execPath}" -e "process.exit(0)"`;
    const { tasksPath } = writeChange('gate-manual-independent', [
      '* TODO Driverless delivery',
      ':PROPERTIES:',
      ':ID: g-nodriver',
      ':END:',
      '*** Acceptance Criteria',
      '- Delivery complete',
      '* TODO Driverless gate',
      ':PROPERTIES:',
      ':ID: g-manual',
      ':KIND: gate',
      `:CHECK: ${checkCommand}`,
      ':DEPENDS_ON: g-nodriver',
      ':END:',
      '*** Acceptance Criteria',
      '- Gate accepted',
    ]);

    await expectJson(['task', 'start', 'id:g-nodriver', '--change', 'gate-manual-independent', '--json']);
    await expectJson([
      'task',
      'evidence',
      'id:g-nodriver',
      '--change',
      'gate-manual-independent',
      '--result',
      'pass',
      '--body',
      'Delivered without driver',
      '--json',
    ]);
    await expectJson(['task', 'done', 'id:g-nodriver', '--change', 'gate-manual-independent', '--json']);
    await expectJson(['task', 'start', 'id:g-manual', '--change', 'gate-manual-independent', '--json']);

    const rejected = await runCLI(
      [
        'task',
        'evidence',
        'id:g-manual',
        '--change',
        'gate-manual-independent',
        '--stage',
        'independent',
        '--result',
        'pass',
        '--recorder',
        'reviewer-two',
        '--body',
        'Independent review claimed',
        '--json',
      ],
      { cwd: root }
    );
    expect(rejected.exitCode).toBe(1);
    expect(combined(rejected)).toContain(
      'has no DRIVER; independent verification requires explicitly manual evidence.'
    );

    const manualIndependent = await expectJson([
      'task',
      'evidence',
      'id:g-manual',
      '--change',
      'gate-manual-independent',
      '--stage',
      'independent',
      '--result',
      'pass',
      '--recorder',
      'reviewer-two',
      '--verification-mode',
      'manual',
      '--body',
      'Independently reviewed manually',
      '--json',
    ]);
    expect(manualIndependent).toMatchObject({
      stage: 'independent',
      result: 'pass',
      recorder: 'reviewer-two',
      verificationMode: 'manual',
    });
    const written = fs.readFileSync(tasksPath, 'utf-8');
    expect(written).toContain(':VERIFICATION_MODE: manual');
    expect(written).toContain(':RECORDER: reviewer-two');
  });

  it('revises rounds, protects ROUND, aborts on exhausted MAX_ROUNDS, and finishes UNTIL loops', async () => {
    const { tasksPath: maxTasksPath } = writeChange('revmax-demo', [
      '* TODO Target work',
      ':PROPERTIES:',
      ':ID: rev-target',
      ':ROUND: 0',
      ':END:',
      '*** Acceptance Criteria',
      '- Target builds',
      '* TODO Review work',
      ':PROPERTIES:',
      ':ID: rev-review',
      ':REVISITS: rev-target',
      ':MAX_ROUNDS: 1',
      ':END:',
      '*** Acceptance Criteria',
      '- Review accepted',
    ]);

    await expectJson(['task', 'start', 'id:rev-review', '--change', 'revmax-demo', '--json']);
    await expectJson([
      'task',
      'evidence',
      'id:rev-review',
      '--change',
      'revmax-demo',
      '--result',
      'fail',
      '--body',
      'Build broke',
      '--recorded-at',
      '2026-12-01T05:00:00.000Z',
      '--json',
    ]);

    const beforeEdit = fs.readFileSync(maxTasksPath);
    const protectedEdit = await runCLI(
      ['task', 'edit', 'id:rev-target', '--change', 'revmax-demo', '--round', '5', '--json'],
      { cwd: root }
    );
    expect(protectedEdit.exitCode).toBe(1);
    expect(combined(protectedEdit)).toContain(':ROUND: is maintained by the CLI and cannot be edited.');
    expect(fs.readFileSync(maxTasksPath)).toEqual(beforeEdit);

    const firstRevision = await expectJson([
      'task',
      'revise',
      'id:rev-review',
      '--change',
      'revmax-demo',
      '--json',
    ]);
    expect(firstRevision).toMatchObject({
      reviewId: 'rev-review',
      targetId: 'rev-target',
      action: 'revise',
      round: 1,
      state: 'TODO',
    });
    const afterFirst = fs.readFileSync(maxTasksPath, 'utf-8');
    expect(afterFirst).toContain('* TODO Target work');
    expect(afterFirst).toContain(':ROUND: 1');

    const exhausted = await expectJson([
      'task',
      'revise',
      'id:rev-review',
      '--change',
      'revmax-demo',
      '--json',
    ]);
    expect(exhausted).toMatchObject({
      action: 'abort',
      round: 2,
      state: 'ABORTED',
      record: 'revision_exhausted',
    });
    const afterAbort = fs.readFileSync(maxTasksPath, 'utf-8');
    expect(afterAbort).toContain('* ABORTED Target work');
    expect(afterAbort).toContain(':ROUND: 2');
    expect(afterAbort).toContain('revision_exhausted');
    const shown = await expectJson(['task', 'show', 'id:rev-target', '--change', 'revmax-demo', '--json']);
    expect(shown.task.state).toBe('ABORTED');

    const { tasksPath: untilTasksPath } = writeChange('revuntil-demo', [
      '* TODO Target work',
      ':PROPERTIES:',
      ':ID: rev-target',
      ':ROUND: 0',
      ':END:',
      '*** Acceptance Criteria',
      '- Target builds',
      '* TODO Review work',
      ':PROPERTIES:',
      ':ID: rev-review',
      ':REVISITS: rev-target',
      ':UNTIL: qa-suite-green',
      ':END:',
      '*** Acceptance Criteria',
      '- Review accepted',
    ]);
    await expectJson(['task', 'start', 'id:rev-review', '--change', 'revuntil-demo', '--json']);
    await expectJson([
      'task',
      'evidence',
      'id:rev-review',
      '--change',
      'revuntil-demo',
      '--result',
      'fail',
      '--body',
      'QA not green yet',
      '--recorded-at',
      '2026-12-01T05:10:00.000Z',
      '--json',
    ]);
    const beforeUntilComplete = fs.readFileSync(untilTasksPath);
    const completed = await expectJson([
      'task',
      'revise',
      'id:rev-review',
      '--change',
      'revuntil-demo',
      '--until-satisfied',
      '--json',
    ]);
    expect(completed).toMatchObject({
      reviewId: 'rev-review',
      targetId: 'rev-target',
      action: 'complete',
    });
    expect(fs.readFileSync(untilTasksPath)).toEqual(beforeUntilComplete);

    const untilRevise = await expectJson([
      'task',
      'revise',
      'id:rev-review',
      '--change',
      'revuntil-demo',
      '--json',
    ]);
    expect(untilRevise).toMatchObject({ action: 'revise', round: 1, state: 'TODO' });
    expect(fs.readFileSync(untilTasksPath, 'utf-8')).toContain(':ROUND: 1');
  });

  it('requires exactly one revision termination condition during validation', async () => {
    writeChange('rev-both', [
      '* TODO Target work',
      ':PROPERTIES:',
      ':ID: rev-target',
      ':END:',
      '*** Acceptance Criteria',
      '- Target builds',
      '* TODO Review work',
      ':PROPERTIES:',
      ':ID: rev-review',
      ':REVISITS: rev-target',
      ':MAX_ROUNDS: 2',
      ':UNTIL: qa-suite-green',
      ':END:',
      '*** Acceptance Criteria',
      '- Review accepted',
    ]);
    writeChange('rev-neither', [
      '* TODO Target work',
      ':PROPERTIES:',
      ':ID: rev-target',
      ':END:',
      '*** Acceptance Criteria',
      '- Target builds',
      '* TODO Review work',
      ':PROPERTIES:',
      ':ID: rev-review',
      ':REVISITS: rev-target',
      ':END:',
      '*** Acceptance Criteria',
      '- Review accepted',
    ]);

    const both = await runCLI(['validate', 'rev-both', '--strict', '--json'], { cwd: root });
    expect(both.exitCode).toBe(1);
    const bothIssues = JSON.parse(both.stdout).items[0].issues as Array<{ level: string; message: string }>;
    expect(
      bothIssues.some(
        (issue) =>
          issue.level === 'ERROR' &&
          issue.message.includes('declares both :MAX_ROUNDS: and :UNTIL:; specify exactly one termination condition')
      )
    ).toBe(true);

    const neither = await runCLI(['validate', 'rev-neither', '--strict', '--json'], { cwd: root });
    expect(neither.exitCode).toBe(1);
    const neitherIssues = JSON.parse(neither.stdout).items[0].issues as Array<{ level: string; message: string }>;
    expect(
      neitherIssues.some(
        (issue) =>
          issue.level === 'ERROR' &&
          issue.message.includes('declares :REVISITS: without a termination condition; specify either :MAX_ROUNDS: or :UNTIL:')
      )
    ).toBe(true);
  });

  it('joins all branches, joins best_of_n, and cancels unselected branches with join_best_of_n', async () => {
    const { tasksPath } = writeChange('join-demo', [
      '* TODO Branch A',
      ':PROPERTIES:',
      ':ID: br-a',
      ':FILES: src/a.ts',
      ':END:',
      '*** Acceptance Criteria',
      '- A done',
      '* TODO Branch B',
      ':PROPERTIES:',
      ':ID: br-b',
      ':FILES: src/b.ts',
      ':END:',
      '*** Acceptance Criteria',
      '- B done',
      '* TODO Join all branches',
      ':PROPERTIES:',
      ':ID: join-all',
      ':KIND: join',
      ':JOIN_MODE: all',
      ':DEPENDS_ON: br-a, br-b',
      ':END:',
      '*** Acceptance Criteria',
      '- Joined all',
      '* TODO Branch C',
      ':PROPERTIES:',
      ':ID: br-c',
      ':FILES: src/c.ts',
      ':END:',
      '*** Acceptance Criteria',
      '- C done',
      '* TODO Branch D',
      ':PROPERTIES:',
      ':ID: br-d',
      ':FILES: src/d.ts',
      ':END:',
      '*** Acceptance Criteria',
      '- D done',
      '* TODO Join best branch',
      ':PROPERTIES:',
      ':ID: join-best',
      ':KIND: join',
      ':JOIN_MODE: best_of_n',
      ':DEPENDS_ON: br-c, br-d',
      ':END:',
      '*** Acceptance Criteria',
      '- Best joined',
    ]);

    const initial = await expectJson(['task', 'next', '--runnable', '--change', 'join-demo', '--json']);
    expect(initial.runnable.startable.map((item: { id: string }) => item.id)).toEqual([
      'br-a',
      'br-b',
      'br-c',
      'br-d',
    ]);
    for (const joinId of ['join-all', 'join-best']) {
      const blocked = initial.runnable.blocked.find((item: { id: string }) => item.id === joinId);
      expect(blocked?.reason).toContain('join_pending');
      expect(blocked?.blockedBy.every((entry: { reason: string }) => entry.reason === 'join_pending')).toBe(true);
    }

    await expectJson(['task', 'start', 'id:br-a', '--change', 'join-demo', '--json']);
    await expectJson([
      'task',
      'evidence',
      'id:br-a',
      '--change',
      'join-demo',
      '--result',
      'pass',
      '--body',
      'A verified',
      '--json',
    ]);
    await expectJson(['task', 'done', 'id:br-a', '--change', 'join-demo', '--json']);
    const cancelled = await expectJson([
      'task',
      'cancel',
      'id:br-b',
      '--change',
      'join-demo',
      '--reason',
      'Branch B dropped after review',
      '--json',
    ]);
    expect(cancelled.details).toMatchObject({ taskId: 'br-b', state: 'CANCELLED' });

    const afterAllClosed = await expectJson([
      'task',
      'next',
      '--runnable',
      '--change',
      'join-demo',
      '--json',
    ]);
    expect(afterAllClosed.runnable.startable.map((item: { id: string }) => item.id)).toContain('join-all');
    expect(afterAllClosed.runnable.startable.map((item: { id: string }) => item.id)).not.toContain('join-best');
    await expectJson(['task', 'start', 'id:join-all', '--change', 'join-demo', '--json']);

    await expectJson(['task', 'start', 'id:br-c', '--change', 'join-demo', '--json']);
    await expectJson([
      'task',
      'evidence',
      'id:br-c',
      '--change',
      'join-demo',
      '--result',
      'pass',
      '--body',
      'C verified',
      '--json',
    ]);
    await expectJson(['task', 'done', 'id:br-c', '--change', 'join-demo', '--json']);
    await expectJson(['task', 'start', 'id:br-d', '--change', 'join-demo', '--json']);

    const joinedBest = await expectJson([
      'task',
      'start',
      'id:join-best',
      '--change',
      'join-demo',
      '--json',
    ]);
    expect(joinedBest).toMatchObject({
      operation: 'start-best-of-n-join',
      taskId: 'join-best',
      previousState: 'TODO',
      state: 'DOING',
      winnerBranchIds: ['br-c'],
      cancelledTaskIds: ['br-d'],
      cancellationReason: 'join_best_of_n',
    });
    const written = fs.readFileSync(tasksPath, 'utf-8');
    expect(written).toContain('* CANCELLED Branch D');
    expect(written).toContain('join_best_of_n');
    expect(written).toContain('* DOING Join best branch');
  });
});
