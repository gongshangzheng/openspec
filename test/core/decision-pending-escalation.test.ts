import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CHANGE_DECISIONS_FORMAT_VERSION,
  ChangeDecisionError,
  ChangeDecisionsSchema,
  escalateChangeDecision,
  readChangeDecisions,
  resolveChangeDecision,
  resolveChangeDecisionsPath,
  suspendChangeDecision,
} from '../../src/core/change-decisions.js';
import {
  evaluateOrgTaskExecution,
  resumeOrgDecisionTask,
  suspendOrgDecisionTask,
} from '../../src/core/org-task-execution.js';
import {
  PendingDecisionProjectionError,
  buildOrgTaskGraphFromContent,
  projectPendingDecisions,
  selectRunnableOrgTasks,
  validatePendingDecisionSummaries,
} from '../../src/core/org-task-graph.js';
import {
  ORG_TASK_GRAPH_FORMAT_VERSION,
  buildPersistedOrgTaskGraph,
  serializeOrgTaskGraph,
  validatePersistedOrgTaskGraph,
} from '../../src/core/org-task-graph-store.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { runCLI } from '../helpers/run-cli.js';

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-decision-escalation-'));
  tempRoots.push(root);
  return root;
}

function writeChange(
  root: string,
  slug: string,
  changeUuid: string,
  taskLines: readonly string[]
): { changeDir: string; tasksPath: string } {
  const changeDir = path.join(root, 'tspec', 'changes', slug);
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  fs.writeFileSync(
    path.join(changeDir, '.tspec.yaml'),
    [
      'schema: spec-driven-org',
      `id: ${changeUuid}`,
      `slug: ${slug}`,
      'state: active',
      'created: 2026-12-25',
      'skip_specs: true',
      'task_model: workflow-v1',
      '',
    ].join('\n'),
    'utf-8'
  );
  const tasksPath = path.join(changeDir, 'tasks.org');
  const raw = [
    '#+TITLE: Decision Pending Escalation Fixture',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
    ...taskLines,
    '',
  ].join('\n');
  fs.writeFileSync(tasksPath, raw, 'utf-8');
  return { changeDir, tasksPath };
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('decisions record format version 2 and closed outcomes', () => {
  it('requires explicit format_version: 2 and rejects legacy or malformed records without fallback', () => {
    expect(CHANGE_DECISIONS_FORMAT_VERSION).toBe(2);
    const missingVersion = ChangeDecisionsSchema.safeParse({ history: [] });
    expect(missingVersion.success).toBe(false);

    const legacyVersion = ChangeDecisionsSchema.safeParse({ format_version: 1, history: [] });
    expect(legacyVersion.success).toBe(false);

    const unknownOutcome = ChangeDecisionsSchema.safeParse({
      format_version: 2,
      history: [
        {
          outcome: 'deferred',
          question: 'Which strategy?',
          reason: 'Open choice',
          resume_state: 'Executing',
          selected_slug: 'keep-dual',
          decision_reason: 'Test',
          decider: 'human',
          decided_at: '2026-12-25T00:00:00.000Z',
        },
      ],
    });
    expect(unknownOutcome.success).toBe(false);

    const escalatedWithoutQueueId = ChangeDecisionsSchema.safeParse({
      format_version: 2,
      history: [
        {
          outcome: 'escalated_to_human',
          question: 'Which strategy?',
          reason: 'External authority',
          resume_state: 'Executing',
          escalation_reason: 'Needs owner signoff',
          decider: 'human',
          escalated_at: '2026-12-25T00:00:00.000Z',
        },
      ],
    });
    expect(escalatedWithoutQueueId.success).toBe(false);

    const activeNeedsYouWithoutId = ChangeDecisionsSchema.safeParse({
      format_version: 2,
      pending: {
        id: '11111111-1111-4111-8111-111111111111',
        question: 'Which strategy?',
        reason: 'External authority',
        resume_state: 'Executing',
        decider: 'human',
        decider_status: 'needs_you_active',
        options: [{ slug: 'keep-dual', summary: 'Keep dual' }],
        created_at: '2026-12-25T00:00:00.000Z',
      },
      history: [],
    });
    expect(activeNeedsYouWithoutId.success).toBe(false);

    for (const invalidId of [
      '',
      '   ',
      'needs-you-0',
      'needs-you-01',
      'needs-you-',
      'needs-you-abc',
      'ny-opaque-queue-token-1',
      ' needs-you-1 ',
      'NEEDS-YOU-1',
    ]) {
      expect(
        ChangeDecisionsSchema.safeParse({
          format_version: 2,
          pending: {
            id: '11111111-1111-4111-8111-111111111111',
            question: 'Which strategy?',
            reason: 'External authority',
            resume_state: 'Executing',
            decider: 'human',
            decider_status: 'needs_you_active',
            needs_you_id: invalidId,
            options: [{ slug: 'keep-dual', summary: 'Keep dual' }],
            created_at: '2026-12-25T00:00:00.000Z',
          },
          history: [],
        }).success,
        `pending should reject '${invalidId}'`
      ).toBe(false);
      expect(
        ChangeDecisionsSchema.safeParse({
          format_version: 2,
          history: [
            {
              outcome: 'escalated_to_human',
              question: 'Which strategy?',
              reason: 'External authority',
              resume_state: 'Executing',
              escalation_reason: 'Needs owner signoff',
              decider: 'human',
              needs_you_id: invalidId,
              escalated_at: '2026-12-25T00:00:00.000Z',
            },
          ],
        }).success,
        `escalated history should reject '${invalidId}'`
      ).toBe(false);
      expect(
        ChangeDecisionsSchema.safeParse({
          format_version: 2,
          history: [
            {
              outcome: 'decided',
              question: 'Which strategy?',
              reason: 'External authority',
              resume_state: 'Executing',
              selected_slug: 'keep-dual',
              decision_reason: 'Approved',
              decider: 'human',
              needs_you_id: invalidId,
              decided_at: '2026-12-25T00:00:00.000Z',
            },
          ],
        }).success,
        `decided history should reject '${invalidId}'`
      ).toBe(false);
    }
  });

  it('rejects empty options and a second active pending decision with typed errors', () => {
    const root = makeTempRoot();
    const changeDir = path.join(root, 'change');
    fs.mkdirSync(changeDir, { recursive: true });

    let emptyOptionsError: unknown;
    try {
      suspendChangeDecision(changeDir, {
        question: 'Choose strategy?',
        reason: 'Strategy unresolved',
        resumeState: 'Executing',
        options: [],
      });
    } catch (error) {
      emptyOptionsError = error;
    }
    expect(emptyOptionsError).toBeInstanceOf(ChangeDecisionError);
    expect((emptyOptionsError as ChangeDecisionError).code).toBe('empty_field');
    expect(fs.existsSync(resolveChangeDecisionsPath(changeDir))).toBe(false);

    const created = suspendChangeDecision(changeDir, {
      nodeId: 'dec-primary',
      title: 'Primary decision',
      blockerSource: 'decision_node',
      question: 'Choose strategy?',
      reason: 'Strategy unresolved',
      resumeState: 'Executing',
      options: [
        { slug: 'keep-dual', summary: 'Keep dual format' },
        { slug: 'single-format', summary: 'Switch to single format' },
      ],
      now: new Date('2026-12-25T01:00:00.000Z'),
    });
    expect(created.format_version).toBe(2);
    expect(created.pending).toMatchObject({
      node_id: 'dec-primary',
      title: 'Primary decision',
      blocker_source: 'decision_node',
      decider: 'planner_or_coordinator',
      decider_status: 'auto_resolution_pending',
    });

    const beforeBytes = fs.readFileSync(resolveChangeDecisionsPath(changeDir));
    let secondPendingError: unknown;
    try {
      suspendChangeDecision(changeDir, {
        nodeId: 'dec-secondary',
        title: 'Secondary decision',
        blockerSource: 'decision_node',
        question: 'Second question?',
        reason: 'Should fail',
        resumeState: 'Executing',
        options: [{ slug: 'opt-one', summary: 'Option one' }],
      });
    } catch (error) {
      secondPendingError = error;
    }
    expect(secondPendingError).toBeInstanceOf(ChangeDecisionError);
    expect((secondPendingError as ChangeDecisionError).code).toBe('already_pending');
    expect(fs.readFileSync(resolveChangeDecisionsPath(changeDir))).toEqual(beforeBytes);
  });

  it('closes coordinator decisions directly and atomically escalates unresolvable decisions for queue-bound human replay', () => {
    const root = makeTempRoot();
    const { changeDir, tasksPath } = writeChange(
      root,
      'bounded-flow',
      '22222222-2222-4222-8222-222222222222',
      [
        '* TODO Choose rollout mode',
        ':PROPERTIES:',
        ':ID: 33333333-3333-4333-8333-333333333333',
        ':HANDLE: dec-rollout',
        ':KIND: decision',
        ':OPTIONS: keep-dual, single-format',
        ':BRANCH_keep-dual: 44444444-4444-4444-8444-444444444444',
        ':BRANCH_single-format: 55555555-5555-4555-8555-555555555555',
        ':END:',
        'Which rollout mode should apply?',
        '** Criteria',
        '- Rollout mode decided',
        '* TODO Keep dual branch',
        ':PROPERTIES:',
        ':ID: 44444444-4444-4444-8444-444444444444',
        ':DEPENDS_ON: 33333333-3333-4333-8333-333333333333',
        ':END:',
        '** Criteria',
        '- Dual branch done',
        '* TODO Single format branch',
        ':PROPERTIES:',
        ':ID: 55555555-5555-4555-8555-555555555555',
        ':END:',
        '** Criteria',
        '- Single branch done',
      ]
    );

    const doc = parseOrgTasksDocument(fs.readFileSync(tasksPath, 'utf-8'), tasksPath, {
      expectedTaskModel: 'workflow-v1',
    });
    const suspended = suspendOrgDecisionTask(
      changeDir,
      doc,
      '33333333-3333-4333-8333-333333333333',
      { now: new Date('2026-12-25T02:00:00.000Z') }
    );
    fs.writeFileSync(tasksPath, suspended.content, 'utf-8');
    const waitingDoc = parseOrgTasksDocument(suspended.content, tasksPath, {
      expectedTaskModel: 'workflow-v1',
    });

    const decisionsPath = resolveChangeDecisionsPath(changeDir);
    const beforeEscalationBytes = fs.readFileSync(decisionsPath);
    let missingQueueError: unknown;
    try {
      escalateChangeDecision(changeDir, {
        needsYouId: '   ',
        reason: 'Needs external authority',
      });
    } catch (error) {
      missingQueueError = error;
    }
    expect(missingQueueError).toBeInstanceOf(ChangeDecisionError);
    expect((missingQueueError as ChangeDecisionError).code).toBe('missing_needs_you_id');
    expect(fs.readFileSync(decisionsPath)).toEqual(beforeEscalationBytes);

    for (const invalidId of [
      'needs-you-0',
      'needs-you-01',
      'needs-you-abc',
      'ny-opaque-queue-token-1',
      ' needs-you-1 ',
    ]) {
      let invalidIdError: unknown;
      try {
        escalateChangeDecision(changeDir, {
          needsYouId: invalidId,
          reason: 'Needs external authority',
        });
      } catch (error) {
        invalidIdError = error;
      }
      expect(invalidIdError).toBeInstanceOf(ChangeDecisionError);
      expect((invalidIdError as ChangeDecisionError).code).toBe('invalid_needs_you_id');
      expect(fs.readFileSync(decisionsPath)).toEqual(beforeEscalationBytes);
    }

    const escalated = escalateChangeDecision(changeDir, {
      nodeId: '33333333-3333-4333-8333-333333333333',
      needsYouId: 'needs-you-1',
      reason: 'Requires external authority approval',
      now: new Date('2026-12-25T02:05:00.000Z'),
    });
    expect(escalated.pending).toMatchObject({
      decider: 'human',
      decider_status: 'needs_you_active',
      needs_you_id: 'needs-you-1',
    });
    expect(escalated.entry).toMatchObject({
      outcome: 'escalated_to_human',
      node_id: '33333333-3333-4333-8333-333333333333',
      decider: 'human',
      needs_you_id: 'needs-you-1',
      escalation_reason: 'Requires external authority approval',
    });

    const stillPending = resumeOrgDecisionTask(
      changeDir,
      waitingDoc,
      '33333333-3333-4333-8333-333333333333'
    );
    expect(stillPending.status).toBe('pending');

    const afterEscalationBytes = fs.readFileSync(decisionsPath);
    for (const [attempt, expectedCode] of [
      [
        () =>
          escalateChangeDecision(changeDir, {
            needsYouId: 'needs-you-2',
            reason: 'Duplicate escalation attempt',
          }),
        'already_escalated',
      ],
      [
        () =>
          resolveChangeDecision(changeDir, {
            slug: 'keep-dual',
            reason: 'Missing queue binding',
          }),
        'missing_needs_you_id',
      ],
      [
        () =>
          resolveChangeDecision(changeDir, {
            slug: 'keep-dual',
            reason: 'Legacy queue binding',
            needsYouId: 'ny-other-item',
          }),
        'invalid_needs_you_id',
      ],
      [
        () =>
          resolveChangeDecision(changeDir, {
            slug: 'keep-dual',
            reason: 'Zero queue binding',
            needsYouId: 'needs-you-0',
          }),
        'invalid_needs_you_id',
      ],
      [
        () =>
          resolveChangeDecision(changeDir, {
            slug: 'keep-dual',
            reason: 'Leading zero queue binding',
            needsYouId: 'needs-you-01',
          }),
        'invalid_needs_you_id',
      ],
      [
        () =>
          resolveChangeDecision(changeDir, {
            slug: 'keep-dual',
            reason: 'Wrong queue binding',
            needsYouId: 'needs-you-2',
          }),
        'needs_you_mismatch',
      ],
      [
        () =>
          resolveChangeDecision(changeDir, {
            slug: 'keep-dual',
            reason: 'Coordinator cannot resolve escalated item',
            decider: 'planner_or_coordinator',
            needsYouId: 'needs-you-1',
          }),
        'invalid_decider_state',
      ],
      [
        () =>
          resolveChangeDecision(changeDir, {
            slug: 'unknown-slug',
            reason: 'Bad slug',
            needsYouId: 'needs-you-1',
          }),
        'unknown_slug',
      ],
      [
        () =>
          resolveChangeDecision(changeDir, {
            slug: 'keep-dual',
            reason: '   ',
            needsYouId: 'needs-you-1',
          }),
        'empty_reason',
      ],
      [
        () =>
          resolveChangeDecision(changeDir, {
            slug: 'keep-dual',
            reason: 'Wrong node id',
            nodeId: '99999999-9999-4999-8999-999999999999',
            needsYouId: 'needs-you-1',
          }),
        'needs_you_mismatch',
      ],
    ] as const) {
      let caught: unknown;
      try {
        attempt();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ChangeDecisionError);
      expect((caught as ChangeDecisionError).code).toBe(expectedCode);
      expect(fs.readFileSync(decisionsPath)).toEqual(afterEscalationBytes);
    }

    const resolved = resolveChangeDecision(changeDir, {
      slug: 'keep-dual',
      reason: 'Owner approved dual format rollout',
      decider: 'human',
      needsYouId: 'needs-you-1',
      nodeId: '33333333-3333-4333-8333-333333333333',
      now: new Date('2026-12-25T02:10:00.000Z'),
    });
    expect(resolved.decisions.pending).toBeUndefined();
    expect(resolved.decisions.history).toHaveLength(2);
    expect(resolved.decisions.history[0]?.outcome).toBe('escalated_to_human');
    expect(resolved.decisions.history[1]).toMatchObject({
      outcome: 'decided',
      selected_slug: 'keep-dual',
      decider: 'human',
      needs_you_id: 'needs-you-1',
      node_id: '33333333-3333-4333-8333-333333333333',
    });

    const resumed = resumeOrgDecisionTask(
      changeDir,
      waitingDoc,
      '33333333-3333-4333-8333-333333333333'
    );
    expect(resumed).toMatchObject({
      status: 'resumed',
      state: 'DOING',
      selectedSlug: 'keep-dual',
      cancelledTaskIds: ['55555555-5555-4555-8555-555555555555'],
    });
  });

  it('closes coordinator decision via resolveChangeDecision without a Needs you item', () => {
    const root = makeTempRoot();
    const changeDir = path.join(root, 'change');
    fs.mkdirSync(changeDir, { recursive: true });
    suspendChangeDecision(changeDir, {
      nodeId: 'dec-auto',
      title: 'Auto resolvable decision',
      blockerSource: 'decision_node',
      question: 'Pick rollout mode?',
      reason: 'Context is complete',
      resumeState: 'Executing',
      options: [
        { slug: 'keep-dual', summary: 'Keep dual' },
        { slug: 'single-format', summary: 'Single format' },
      ],
      now: new Date('2026-12-25T03:00:00.000Z'),
    });
    const resolved = resolveChangeDecision(changeDir, {
      slug: 'single-format',
      reason: 'No legacy consumers exist in scope',
      decider: 'planner_or_coordinator',
      now: new Date('2026-12-25T03:01:00.000Z'),
    });
    expect(resolved.decisions.pending).toBeUndefined();
    expect(resolved.entry).toMatchObject({
      outcome: 'decided',
      decider: 'planner_or_coordinator',
      selected_slug: 'single-format',
    });
    expect(resolved.entry.needs_you_id).toBeUndefined();
    expect(readChangeDecisions(changeDir)?.format_version).toBe(2);
  });
});

describe('ORG_TASK_GRAPH_FORMAT_VERSION 3 and pendingDecisions projection', () => {
  it('persists workflow decision node context at formatVersion 3', () => {
    expect(ORG_TASK_GRAPH_FORMAT_VERSION).toBe(3);
    const content = [
      '#+TITLE: Graph Context Fixture',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '* WAITING Choose rollout',
      ':PROPERTIES:',
      ':ID: 66666666-6666-4666-8666-666666666666',
      ':KIND: decision',
      ':OPTIONS: keep-dual, single-format',
      ':END:',
      'Which rollout strategy?',
      '** Criteria',
      '- Strategy chosen',
      '',
    ].join('\n');
    const doc = parseOrgTasksDocument(content, 'tasks.org', { expectedTaskModel: 'workflow-v1' });
    const execution = evaluateOrgTaskExecution(doc);
    const persisted = buildPersistedOrgTaskGraph(doc, {
      sourcePath: 'tasks.org',
      sourceSha256: 'a'.repeat(64),
      execution,
    });
    expect(persisted.formatVersion).toBe(3);
    expect(persisted.nodes[0]).toMatchObject({
      kind: 'decision',
      decisionContext: {
        title: 'Choose rollout',
        question: 'Which rollout strategy?',
        options: ['keep-dual', 'single-format'],
      },
    });
    const validated = validatePersistedOrgTaskGraph(serializeOrgTaskGraph(persisted), {
      sourcePath: 'tasks.org',
      sourceSha256: 'a'.repeat(64),
      taskModel: 'workflow-v1',
    });
    expect(validated.valid).toBe(true);
  });

  it('exposes direct and upstream pendingDecisions through tspec task next CLI and fails closed on invalid states', async () => {
    const root = makeTempRoot();
    const { changeDir } = writeChange(
      root,
      'pending-cli',
      '77777777-7777-4777-8777-777777777777',
      [
        '* WAITING Choose rollout strategy',
        ':PROPERTIES:',
        ':ID: 88888888-8888-4888-8888-888888888888',
        ':HANDLE: dec-rollout',
        ':KIND: decision',
        ':OPTIONS: keep-dual, single-format',
        ':BRANCH_keep-dual: 99999999-9999-4999-8999-999999999999',
        ':BRANCH_single-format: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        ':END:',
        'Should rollout keep both formats?',
        '** Criteria',
        '- Rollout chosen',
        '* TODO Implement dual format',
        ':PROPERTIES:',
        ':ID: 99999999-9999-4999-8999-999999999999',
        ':HANDLE: task-dual',
        ':DEPENDS_ON: 88888888-8888-4888-8888-888888888888',
        ':END:',
        '** Criteria',
        '- Dual format implemented',
        '* TODO Implement single format',
        ':PROPERTIES:',
        ':ID: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        ':HANDLE: task-single',
        ':END:',
        '** Criteria',
        '- Single format implemented',
      ]
    );

    suspendChangeDecision(changeDir, {
      nodeId: '88888888-8888-4888-8888-888888888888',
      title: 'Choose rollout strategy',
      blockerSource: 'decision_node',
      question: 'Should rollout keep both formats?',
      reason: 'Choose rollout strategy',
      resumeState: 'Executing',
      options: [
        { slug: 'keep-dual', summary: 'Keep both formats' },
        { slug: 'single-format', summary: 'Use only single format' },
      ],
      now: new Date('2026-12-25T04:00:00.000Z'),
    });

    const directResult = await runCLI(
      ['task', 'next', '--change', 'pending-cli', '--json'],
      { cwd: root }
    );
    expect(directResult.exitCode, `${directResult.stdout}\n${directResult.stderr}`).toBe(0);
    const directPayload = JSON.parse(directResult.stdout);
    expect(directPayload).toMatchObject({
      state: 'blocked',
      reason: 'decision_pending',
    });
    expect(directPayload.pendingDecisions).toHaveLength(1);
    expect(directPayload.pendingDecisions[0]).toEqual({
      node_id: '88888888-8888-4888-8888-888888888888',
      title: 'Choose rollout strategy',
      question: 'Should rollout keep both formats?',
      declared_options: [
        { slug: 'keep-dual', summary: 'Keep both formats' },
        { slug: 'single-format', summary: 'Use only single format' },
      ],
      blocker_source: 'decision_node',
      decider: 'planner_or_coordinator',
      decider_status: 'auto_resolution_pending',
    });

    const runnableResult = await runCLI(
      ['task', 'next', '--runnable', '--waves', '--change', 'pending-cli', '--json'],
      { cwd: root }
    );
    expect(runnableResult.exitCode, runnableResult.stderr).toBe(0);
    const runnablePayload = JSON.parse(runnableResult.stdout);
    expect(runnablePayload.pendingDecisions).toHaveLength(1);
    const downstream = runnablePayload.runnable.blocked.find(
      (entry: { handle?: string }) => entry.handle === 'task-dual'
    );
    expect(downstream.reason).toContain('decision_pending');
    expect(downstream.pendingDecisions).toEqual([
      {
        node_id: '88888888-8888-4888-8888-888888888888',
        title: 'Choose rollout strategy',
        question: 'Should rollout keep both formats?',
        declared_options: [
          { slug: 'keep-dual', summary: 'Keep both formats' },
          { slug: 'single-format', summary: 'Use only single format' },
        ],
        blocker_source: 'upstream_decision_node',
        blocked_task_id: '99999999-9999-4999-8999-999999999999',
        decider: 'planner_or_coordinator',
        decider_status: 'auto_resolution_pending',
      },
    ]);

    escalateChangeDecision(changeDir, {
      nodeId: '88888888-8888-4888-8888-888888888888',
      needsYouId: 'needs-you-1',
      reason: 'Requires human signoff',
      now: new Date('2026-12-25T04:05:00.000Z'),
    });

    const escalatedNext = await runCLI(
      ['task', 'next', '--change', 'pending-cli', '--json'],
      { cwd: root }
    );
    expect(escalatedNext.exitCode, escalatedNext.stderr).toBe(0);
    expect(JSON.parse(escalatedNext.stdout).pendingDecisions[0]).toMatchObject({
      decider: 'human',
      decider_status: 'needs_you_active',
      needs_you_id: 'needs-you-1',
    });

    const replayResult = await runCLI(
      [
        'decide',
        'keep-dual',
        '--change',
        'pending-cli',
        '--reason',
        'Approved via Needs you item',
        '--decider',
        'human',
        '--needs-you-id',
        'needs-you-1',
        '--json',
      ],
      { cwd: root }
    );
    expect(replayResult.exitCode, replayResult.stderr).toBe(0);
    expect(JSON.parse(replayResult.stdout).entry).toMatchObject({
      outcome: 'decided',
      selected_slug: 'keep-dual',
      decider: 'human',
      needs_you_id: 'needs-you-1',
    });

    expect(
      path.win32.join('C:\\repo', 'tspec', 'changes', 'pending-cli', 'decisions.yaml')
    ).toBe('C:\\repo\\tspec\\changes\\pending-cli\\decisions.yaml');
  }, 30_000);

  it('rejects missing context, empty options, duplicate entries, invalid blocker_source, and multiple active pending nodes', () => {
    const missingQuestionGraph = buildOrgTaskGraphFromContent(
      [
        '#+TITLE: Missing Question',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '* WAITING Missing question decision',
        ':PROPERTIES:',
        ':ID: dec-no-question',
        ':KIND: decision',
        ':OPTIONS: keep-dual',
        ':END:',
        '** Criteria',
        '- Decided',
        '',
      ].join('\n'),
      'tasks.org'
    );
    expect(() =>
      projectPendingDecisions(
        missingQuestionGraph,
        selectRunnableOrgTasks(missingQuestionGraph),
        null
      )
    ).toThrow(PendingDecisionProjectionError);

    expect(() =>
      buildOrgTaskGraphFromContent(
        [
          '#+TITLE: Missing Options',
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
          '* WAITING Missing options decision',
          ':PROPERTIES:',
          ':ID: dec-no-options',
          ':KIND: decision',
          ':END:',
          'Question without options?',
          '** Criteria',
          '- Decided',
          '',
        ].join('\n'),
        'tasks.org'
      )
    ).toThrow(/missing required :OPTIONS:/);

    const emptyOptionsGraph = buildOrgTaskGraphFromContent(
      [
        '#+TITLE: Empty Options Context',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '* WAITING Empty options decision',
        ':PROPERTIES:',
        ':ID: dec-empty-options',
        ':KIND: decision',
        ':OPTIONS: keep-dual',
        ':END:',
        'Question with empty options?',
        '** Criteria',
        '- Decided',
        '',
      ].join('\n'),
      'tasks.org'
    );
    emptyOptionsGraph.nodes[0]!.decisionContext!.options = [];
    expect(() =>
      projectPendingDecisions(emptyOptionsGraph, selectRunnableOrgTasks(emptyOptionsGraph), null)
    ).toThrow(/at least one option/);

    const twoPendingGraph = buildOrgTaskGraphFromContent(
      [
        '#+TITLE: Two Pending',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '* WAITING First decision',
        ':PROPERTIES:',
        ':ID: dec-one',
        ':KIND: decision',
        ':OPTIONS: keep-dual',
        ':END:',
        'First question?',
        '** Criteria',
        '- Done',
        '* WAITING Second decision',
        ':PROPERTIES:',
        ':ID: dec-two',
        ':KIND: decision',
        ':OPTIONS: single-format',
        ':END:',
        'Second question?',
        '** Criteria',
        '- Done',
        '',
      ].join('\n'),
      'tasks.org'
    );
    expect(() =>
      projectPendingDecisions(twoPendingGraph, selectRunnableOrgTasks(twoPendingGraph), null)
    ).toThrow(/multiple active pending decision nodes/);

    const validSummary = {
      node_id: 'dec-one',
      title: 'First decision',
      question: 'First question?',
      declared_options: [{ slug: 'keep-dual', summary: 'Keep dual' }],
      blocker_source: 'decision_node' as const,
      decider: 'planner_or_coordinator' as const,
      decider_status: 'auto_resolution_pending' as const,
    };
    expect(() => validatePendingDecisionSummaries([validSummary, validSummary])).toThrow(
      /Duplicate pending decision entry/
    );
    expect(() =>
      validatePendingDecisionSummaries([
        {
          ...validSummary,
          blocker_source: 'unknown_source' as 'decision_node',
        },
      ])
    ).toThrow(/invalid blocker_source/);

    for (const invalidId of [
      'needs-you-0',
      'needs-you-01',
      'ny-opaque-queue-token-1',
      ' needs-you-1 ',
    ]) {
      let caught: unknown;
      try {
        validatePendingDecisionSummaries([
          {
            ...validSummary,
            decider: 'human',
            decider_status: 'needs_you_active',
            needs_you_id: invalidId,
          },
        ]);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(PendingDecisionProjectionError);
      expect((caught as PendingDecisionProjectionError).code).toBe('invalid_needs_you_id');
    }
  });

  it('rejects reusing a prior needs_you_id across escalations and rejects mismatched escalated resume records without mutation', () => {
    const root = makeTempRoot();
    const { changeDir, tasksPath } = writeChange(
      root,
      'queue-binding-guards',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      [
        '* TODO First decision',
        ':PROPERTIES:',
        ':ID: cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        ':KIND: decision',
        ':OPTIONS: opt-alpha, opt-beta',
        ':BRANCH_opt-alpha: dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        ':BRANCH_opt-beta: eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        ':END:',
        'Pick alpha or beta?',
        '** Criteria',
        '- Choice made',
        '* TODO Alpha task',
        ':PROPERTIES:',
        ':ID: dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        ':END:',
        '** Criteria',
        '- Alpha done',
        '* TODO Beta task',
        ':PROPERTIES:',
        ':ID: eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        ':END:',
        '** Criteria',
        '- Beta done',
      ]
    );
    const doc = parseOrgTasksDocument(fs.readFileSync(tasksPath, 'utf-8'), tasksPath, {
      expectedTaskModel: 'workflow-v1',
    });
    const suspended = suspendOrgDecisionTask(
      changeDir,
      doc,
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      { now: new Date('2026-12-26T01:00:00.000Z') }
    );
    fs.writeFileSync(tasksPath, suspended.content, 'utf-8');
    const waitingDoc = parseOrgTasksDocument(suspended.content, tasksPath, {
      expectedTaskModel: 'workflow-v1',
    });

    escalateChangeDecision(changeDir, {
      nodeId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      needsYouId: 'needs-you-7',
      reason: 'Needs owner decision',
      now: new Date('2026-12-26T01:01:00.000Z'),
    });
    resolveChangeDecision(changeDir, {
      slug: 'opt-alpha',
      reason: 'Owner chose alpha',
      decider: 'human',
      needsYouId: 'needs-you-7',
      nodeId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      now: new Date('2026-12-26T01:02:00.000Z'),
    });

    // Re-suspending a subsequent decision must not reuse needs-you-7 from history.
    suspendChangeDecision(changeDir, {
      nodeId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      title: 'Second decision',
      blockerSource: 'decision_node',
      question: 'Second question?',
      reason: 'Needs signoff',
      resumeState: 'Executing',
      options: [{ slug: 'opt-alpha', summary: 'Alpha' }],
      now: new Date('2026-12-26T01:03:00.000Z'),
    });
    const decisionsPath = resolveChangeDecisionsPath(changeDir);
    const beforeReuseBytes = fs.readFileSync(decisionsPath);
    let reuseError: unknown;
    try {
      escalateChangeDecision(changeDir, {
        nodeId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        needsYouId: 'needs-you-7',
        reason: 'Reused queue id',
      });
    } catch (error) {
      reuseError = error;
    }
    expect(reuseError).toBeInstanceOf(ChangeDecisionError);
    expect((reuseError as ChangeDecisionError).code).toBe('needs_you_mismatch');
    expect(fs.readFileSync(decisionsPath)).toEqual(beforeReuseBytes);

    // An escalated history entry with no closing decided record must not resume even if pending is absent.
    const escalatedOnlyDir = path.join(root, 'escalated-only');
    fs.mkdirSync(escalatedOnlyDir, { recursive: true });
    fs.writeFileSync(
      resolveChangeDecisionsPath(escalatedOnlyDir),
      [
        'format_version: 2',
        'history:',
        '  - outcome: escalated_to_human',
        '    node_id: cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        '    title: First decision',
        '    question: Pick alpha or beta?',
        '    reason: First decision',
        '    resume_state: Executing',
        '    escalation_reason: Needs owner',
        '    decider: human',
        '    needs_you_id: needs-you-9',
        '    escalated_at: 2026-12-26T01:05:00.000Z',
        '',
      ].join('\n'),
      'utf-8'
    );
    expect(
      resumeOrgDecisionTask(
        escalatedOnlyDir,
        waitingDoc,
        'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
      ).status
    ).toBe('missing');

    // A decided record that drops or mismatches the preceding escalation queue id or uses a non-human decider fails closed.
    const mismatchedResumeCases = [
      {
        label: 'wrong needs_you_id',
        extra: '    needs_you_id: needs-you-10\n',
        decider: 'human',
        pattern: /does not match escalation 'needs-you-9'/,
      },
      {
        label: 'missing needs_you_id',
        extra: '',
        decider: 'human',
        pattern: /does not match escalation 'needs-you-9'/,
      },
      {
        label: 'non-human decider',
        extra: '    needs_you_id: needs-you-9\n',
        decider: 'planner_or_coordinator',
        pattern: /must be closed by decider 'human'/,
      },
    ];
    for (const testCase of mismatchedResumeCases) {
      fs.writeFileSync(
        resolveChangeDecisionsPath(escalatedOnlyDir),
        [
          'format_version: 2',
          'history:',
          '  - outcome: escalated_to_human',
          '    node_id: cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          '    title: First decision',
          '    question: Pick alpha or beta?',
          '    reason: First decision',
          '    resume_state: Executing',
          '    escalation_reason: Needs owner',
          '    decider: human',
          '    needs_you_id: needs-you-9',
          '    escalated_at: 2026-12-26T01:05:00.000Z',
          '  - outcome: decided',
          '    node_id: cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          '    title: First decision',
          '    question: Pick alpha or beta?',
          '    reason: First decision',
          '    resume_state: Executing',
          '    selected_slug: opt-alpha',
          '    decision_reason: Bad close record',
          `    decider: ${testCase.decider}`,
          `${testCase.extra}    decided_at: 2026-12-26T01:06:00.000Z`,
          '',
        ].join('\n'),
        'utf-8'
      );
      expect(
        () =>
          resumeOrgDecisionTask(
            escalatedOnlyDir,
            waitingDoc,
            'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
          ),
        testCase.label
      ).toThrow(testCase.pattern);
    }
  });

  it('rejects invalid escalated CLI replay without modifying decisions.yaml', async () => {
    const root = makeTempRoot();
    const { changeDir } = writeChange(
      root,
      'cli-replay-guards',
      '12121212-1212-4212-8212-121212121212',
      [
        '* WAITING Choose rollout mode',
        ':PROPERTIES:',
        ':ID: 34343434-3434-4434-8434-343434343434',
        ':KIND: decision',
        ':OPTIONS: keep-dual, single-format',
        ':END:',
        'Which rollout mode?',
        '** Criteria',
        '- Decided',
      ]
    );
    suspendChangeDecision(changeDir, {
      nodeId: '34343434-3434-4434-8434-343434343434',
      title: 'Choose rollout mode',
      blockerSource: 'decision_node',
      question: 'Which rollout mode?',
      reason: 'Choose rollout mode',
      resumeState: 'Executing',
      options: [
        { slug: 'keep-dual', summary: 'Keep dual' },
        { slug: 'single-format', summary: 'Single format' },
      ],
      now: new Date('2026-12-26T02:00:00.000Z'),
    });
    escalateChangeDecision(changeDir, {
      nodeId: '34343434-3434-4434-8434-343434343434',
      needsYouId: 'needs-you-3',
      reason: 'Needs external authority',
      now: new Date('2026-12-26T02:01:00.000Z'),
    });

    const decisionsPath = resolveChangeDecisionsPath(changeDir);
    const beforeBytes = fs.readFileSync(decisionsPath);
    for (const [args, expectedCode] of [
      [['decide', 'keep-dual', '--change', 'cli-replay-guards', '--reason', 'Missing queue id', '--json'], 'missing_needs_you_id'],
      [['decide', 'keep-dual', '--change', 'cli-replay-guards', '--reason', 'Wrong queue id', '--needs-you-id', 'needs-you-4', '--json'], 'needs_you_mismatch'],
      [['decide', 'keep-dual', '--change', 'cli-replay-guards', '--reason', 'Bad format', '--needs-you-id', 'needs-you-03', '--json'], 'invalid_needs_you_id'],
      [['decide', 'keep-dual', '--change', 'cli-replay-guards', '--reason', 'Bad decider', '--decider', 'planner_or_coordinator', '--needs-you-id', 'needs-you-3', '--json'], 'invalid_decider_state'],
      [['decide', 'unknown-opt', '--change', 'cli-replay-guards', '--reason', 'Bad slug', '--needs-you-id', 'needs-you-3', '--json'], 'unknown_slug'],
      [['decide', 'keep-dual', '--change', 'cli-replay-guards', '--reason', '   ', '--needs-you-id', 'needs-you-3', '--json'], 'empty_reason'],
    ] as const) {
      const res = await runCLI(args, { cwd: root });
      expect(res.exitCode, `${args.join(' ')}: ${res.stdout}\n${res.stderr}`).toBe(1);
      expect(JSON.parse(res.stdout).status[0].code).toBe(expectedCode);
      expect(fs.readFileSync(decisionsPath)).toEqual(beforeBytes);
    }
  }, 30_000);
});
