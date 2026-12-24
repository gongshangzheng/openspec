import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ChangeDecisionError,
  readChangeDecisions,
  resolveChangeDecision,
  resolveChangeDecisionsPath,
  validateDecisionSlug,
} from '../../src/core/change-decisions.js';
import {
  assertOrgTaskWorkflowDone,
  computeCriteriaSha256,
  evaluateOrgTaskGateEvidence,
  validateOrgTaskGateEvidence,
  planOrgTaskRevision,
  OrgTaskGateEvidenceError,
} from '../../src/core/org-task-evidence.js';
import {
  evaluateOrgTaskExecution,
  OrgTaskWorkflowExecutionError,
  resumeOrgDecisionTask,
  startBestOfNJoinOrgTask,
  suspendOrgDecisionTask,
} from '../../src/core/org-task-execution.js';
import {
  buildOrgTaskGraphFromContent,
  groupOrgTaskWaves,
  projectOrgTaskGraph,
  selectRunnableOrgTasks,
} from '../../src/core/org-task-graph.js';
import { computeOrgTaskGraphWaves } from '../../src/core/org-task-graph-waves.js';
import {
  parseOrgTasksDocument,
  type OrgTasksDocument,
} from '../../src/core/parsers/org-tasks.js';

const tempRoots: string[] = [];

function makeTempChangeDir(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-workflow-nodes-'));
  tempRoots.push(root);
  const changeDir = path.join(root, 'change');
  fs.mkdirSync(changeDir, { recursive: true });
  return changeDir;
}

function workflowDoc(bodyLines: readonly string[], sourcePath = 'tasks.org'): OrgTasksDocument {
  const raw = [
    '#+TITLE: Workflow Node Fixture',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
    ...bodyLines,
    '',
  ].join('\n');
  return parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: 'workflow-v1' });
}

function criteriaSha(criteria: string): string {
  const sha = computeCriteriaSha256(criteria);
  if (!sha) throw new Error('criteria must not be blank');
  return sha;
}

interface EvidenceInput {
  result: 'pass' | 'fail';
  criteria: string;
  summary: string;
  recordedAt?: string;
  stage?: 'auto' | 'independent' | 'manual';
  recorder?: string;
  verificationMode?: 'manual';
}

function evidenceRecordLines(input: EvidenceInput): string[] {
  const recordedAt = input.recordedAt ?? '2026-12-01T00:00:00.000Z';
  return [
    `*** [${input.result.toUpperCase()}] ${recordedAt} ${input.summary}`,
    ':PROPERTIES:',
    `:RESULT: ${input.result}`,
    `:CRITERIA_SHA256: ${criteriaSha(input.criteria)}`,
    `:RECORDED_AT: ${recordedAt}`,
    ...(input.stage !== undefined ? [`:STAGE: ${input.stage}`] : []),
    ...(input.recorder !== undefined ? [`:RECORDER: ${input.recorder}`] : []),
    ...(input.verificationMode !== undefined ? [`:VERIFICATION_MODE: ${input.verificationMode}`] : []),
    ':END:',
    input.summary,
  ];
}

function evidenceBlock(input: EvidenceInput): string[] {
  return ['** Evidence', ...evidenceRecordLines(input)];
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('workflow-v1 decision nodes', () => {
  const decisionFixture = [
    '* TODO Choose rollout strategy',
    ':PROPERTIES:',
    ':ID: dec-rollout',
    ':KIND: decision',
    ':OPTIONS: keep-dual-format, single-format',
    ':REASON: Rollout compatibility decision',
    ':RESUME_STATE: Revising',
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
  ];

  it('suspends a decision to WAITING, records pending decisions.yaml, resumes after decide, and cancels unselected branches', () => {
    const changeDir = makeTempChangeDir();
    const doc = workflowDoc(decisionFixture);
    const suspended = suspendOrgDecisionTask(changeDir, doc, 'dec-rollout', {
      now: new Date('2026-12-01T01:00:00.000Z'),
    });

    expect(suspended).toMatchObject({
      taskId: 'dec-rollout',
      previousState: 'TODO',
      state: 'WAITING',
    });
    expect(suspended.pending).toMatchObject({
      question: 'Should rollout keep both formats?',
      reason: 'Rollout compatibility decision',
      resume_state: 'Revising',
      options: [
        { slug: 'keep-dual-format', summary: 'keep-dual-format' },
        { slug: 'single-format', summary: 'single-format' },
      ],
    });
    expect(suspended.content).toContain('* WAITING Choose rollout strategy');
    const decisionsPath = resolveChangeDecisionsPath(changeDir);
    expect(decisionsPath).toBe(path.join(path.resolve(changeDir), 'decisions.yaml'));
    expect(readChangeDecisions(changeDir)?.pending?.question).toBe('Should rollout keep both formats?');

    const suspendedDoc = workflowDoc(
      [
        '* WAITING Choose rollout strategy',
        ':PROPERTIES:',
        ':ID: dec-rollout',
        ':KIND: decision',
        ':OPTIONS: keep-dual-format, single-format',
        ':REASON: Rollout compatibility decision',
        ':RESUME_STATE: Revising',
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
      ],
      doc.sourcePath
    );

    const stillPending = resumeOrgDecisionTask(changeDir, suspendedDoc, 'dec-rollout');
    expect(stillPending).toMatchObject({ status: 'pending', taskId: 'dec-rollout', state: 'WAITING' });

    resolveChangeDecision(changeDir, {
      slug: 'keep-dual-format',
      reason: 'Compatibility with existing consumers',
      now: new Date('2026-12-01T02:00:00.000Z'),
    });
    const resumed = resumeOrgDecisionTask(changeDir, suspendedDoc, 'dec-rollout');
    expect(resumed).toMatchObject({
      status: 'resumed',
      taskId: 'dec-rollout',
      state: 'DOING',
      selectedSlug: 'keep-dual-format',
      selectedBranchIds: ['branch-dual'],
      cancelledTaskIds: ['branch-single'],
      cancellationReason: 'decision: keep-dual-format',
    });
    if (resumed.status !== 'resumed') throw new Error('expected resumed decision');
    expect(resumed.content).toContain('* DOING Choose rollout strategy');
    expect(resumed.content).toContain('* CANCELLED Single format leaf');
    expect(resumed.content).toContain('decision: keep-dual-format');

    const reparsed = parseOrgTasksDocument(resumed.content, 'resumed.org', { expectedTaskModel: 'workflow-v1' });
    const byId = new Map(reparsed.tasks.map((entry) => [entry.task.id, entry.task]));
    expect(byId.get('dec-rollout')?.state).toBe('DOING');
    expect(byId.get('branch-dual')?.state).toBe('TODO');
    expect(byId.get('branch-single')).toMatchObject({
      state: 'CANCELLED',
      cancellation: expect.stringContaining('decision: keep-dual-format'),
    });
  });

  it('rejects bare letter, short, and UUID option slugs without writing decisions.yaml', () => {
    for (const badSlug of ['A', 'ab', '123e4567-e89b-12d3-a456-426614174000', '12345']) {
      expect(() => validateDecisionSlug(badSlug, 'decisions.yaml')).toThrow(ChangeDecisionError);
      const changeDir = makeTempChangeDir();
      const doc = workflowDoc([
        '* TODO Pick an option',
        ':PROPERTIES:',
        ':ID: dec-invalid',
        ':KIND: decision',
        `:OPTIONS: ${badSlug}, keep-dual-format`,
        ':BRANCH_keep-dual-format: leaf-a',
        ':END:',
        'Pick a semantic option.',
        '*** Acceptance Criteria',
        '- Candidate selected',
        '* TODO Candidate leaf',
        ':PROPERTIES:',
        ':ID: leaf-a',
        ':END:',
        '*** Acceptance Criteria',
        '- Candidate delivered',
      ]);
      let caught: unknown;
      try {
        suspendOrgDecisionTask(changeDir, doc, 'dec-invalid');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ChangeDecisionError);
      expect((caught as Error).message.toLowerCase()).toMatch(/slug|uuid|semantic/);
      expect(fs.existsSync(resolveChangeDecisionsPath(changeDir))).toBe(false);
    }
  });

  it('rejects a branch mapping that omits the selected decision slug', () => {
    const changeDir = makeTempChangeDir();
    const doc = workflowDoc([
      '* TODO Pick option',
      ':PROPERTIES:',
      ':ID: dec-missing-branch',
      ':KIND: decision',
      ':OPTIONS: keep-dual-format, single-format',
      ':REASON: Choose compatibility mode',
      ':BRANCH_keep-dual-format: leaf-a',
      ':END:',
      'Pick an option.',
      '*** Acceptance Criteria',
      '- Option selected',
      '* TODO Candidate leaf',
      ':PROPERTIES:',
      ':ID: leaf-a',
      ':END:',
      '*** Acceptance Criteria',
      '- Candidate delivered',
    ]);
    const suspended = suspendOrgDecisionTask(changeDir, doc, 'dec-missing-branch');
    const waitingDoc = parseOrgTasksDocument(suspended.content, 'waiting.org', {
      expectedTaskModel: 'workflow-v1',
    });
    resolveChangeDecision(changeDir, {
      slug: 'single-format',
      reason: 'Single format chosen',
      now: new Date('2026-12-01T03:00:00.000Z'),
    });

    expect(() => resumeOrgDecisionTask(changeDir, waitingDoc, 'dec-missing-branch')).toThrow(
      OrgTaskWorkflowExecutionError
    );
    expect(() => resumeOrgDecisionTask(changeDir, waitingDoc, 'dec-missing-branch')).toThrow(
      /missing branch property ':BRANCH_single-format:'/
    );
  });
});

describe('workflow-v1 gate nodes', () => {
  const gateCriteria = '- Gate accepted';

  it('requires auto, independent, and manual passing evidence before workflow done', () => {
    const guarded = workflowDoc([
      '* DONE Deliver report',
      ':PROPERTIES:',
      ':ID: guarded-deliver',
      ':DRIVER: implementer-one',
      ':END:',
      '*** Acceptance Criteria',
      '- Report delivered',
      ...evidenceBlock({
        result: 'pass',
        criteria: '- Report delivered',
        summary: 'Delivered report',
        recordedAt: '2026-12-01T00:10:00.000Z',
      }),
    ]).tasks[0]!.task;

    const fullDoc = workflowDoc([
      '* DOING Gate signoff',
      ':PROPERTIES:',
      ':ID: gate-full',
      ':KIND: gate',
      ':CHECK: node -e "process.exit(0)"',
      ':END:',
      '*** Acceptance Criteria',
      gateCriteria,
      '** Evidence',
      ...evidenceRecordLines({
        result: 'pass',
        criteria: gateCriteria,
        summary: 'Automated check passed',
        recordedAt: '2026-12-01T00:20:00.000Z',
        stage: 'auto',
      }),
      ...evidenceRecordLines({
        result: 'pass',
        criteria: gateCriteria,
        summary: 'Independent reviewer accepted',
        recordedAt: '2026-12-01T00:21:00.000Z',
        stage: 'independent',
        recorder: 'reviewer-two',
      }),
      ...evidenceRecordLines({
        result: 'pass',
        criteria: gateCriteria,
        summary: 'Human release accepted',
        recordedAt: '2026-12-01T00:22:00.000Z',
        stage: 'manual',
      }),
    ]);
    const fullGate = fullDoc.tasks.find((entry) => entry.task.id === 'gate-full')!.task;
    expect(evaluateOrgTaskGateEvidence(fullGate, [guarded])).toEqual({
      passed: ['auto', 'independent', 'manual'],
      missing: [],
      validPass: true,
    });
    expect(() => assertOrgTaskWorkflowDone(fullGate, [guarded])).not.toThrow();

    const missingManualDoc = workflowDoc([
      '* DOING Gate awaiting manual stage',
      ':PROPERTIES:',
      ':ID: gate-no-manual',
      ':KIND: gate',
      ':CHECK: node -e "process.exit(0)"',
      ':END:',
      '*** Acceptance Criteria',
      gateCriteria,
      '** Evidence',
      ...evidenceRecordLines({
        result: 'pass',
        criteria: gateCriteria,
        summary: 'Automated check passed',
        stage: 'auto',
      }),
      ...evidenceRecordLines({
        result: 'pass',
        criteria: gateCriteria,
        summary: 'Independent reviewer accepted',
        stage: 'independent',
        recorder: 'reviewer-two',
      }),
    ]);
    const missingManual = missingManualDoc.tasks.find((entry) => entry.task.id === 'gate-no-manual')!.task;
    expect(evaluateOrgTaskGateEvidence(missingManual, [guarded])).toMatchObject({
      passed: ['auto', 'independent'],
      missing: ['manual'],
      validPass: false,
    });
    expect(() => assertOrgTaskWorkflowDone(missingManual, [guarded])).toThrow(
      /Gate evidence passed: auto, independent; missing or not passed: manual\./
    );
  });

  it('enforces recorder independence and allows explicit manual verification when a guarded task has no DRIVER', () => {
    const driverTask = {
      id: 'guarded-driver',
      title: 'Guarded driver task',
      state: 'DONE',
      dependencies: [],
      line: 1,
      description: '',
      criteria: '- guarded',
      driver: 'agent-one',
      custom: [],
    } as const;
    const noDriverTask = {
      id: 'guarded-no-driver',
      title: 'Guarded no-driver task',
      state: 'DONE',
      dependencies: [],
      line: 1,
      description: '',
      criteria: '- guarded',
      custom: [],
    } as const;

    expect(() =>
      validateOrgTaskGateEvidence({ stage: 'manual', body: '   ', guardedTasks: [driverTask] })
    ).toThrow(OrgTaskGateEvidenceError);
    expect(() =>
      validateOrgTaskGateEvidence({ stage: 'independent', body: 'Reviewed', guardedTasks: [driverTask] })
    ).toThrow(/requires a recorder/);
    expect(() =>
      validateOrgTaskGateEvidence({
        stage: 'independent',
        recorder: 'agent-one',
        body: 'Reviewed',
        guardedTasks: [driverTask],
      })
    ).toThrow(/Recorder 'agent-one' must differ from the DRIVER/);
    expect(() =>
      validateOrgTaskGateEvidence({
        stage: 'independent',
        recorder: 'reviewer-two',
        body: 'Reviewed',
        guardedTasks: [noDriverTask],
      })
    ).toThrow(/has no DRIVER; independent verification requires explicitly manual evidence/);
    expect(() =>
      validateOrgTaskGateEvidence({
        stage: 'independent',
        recorder: 'reviewer-two',
        verificationMode: 'manual',
        body: 'Reviewed manually',
        guardedTasks: [noDriverTask],
      })
    ).not.toThrow();
  });

  it('reports downstream tasks as blocked with gate_pending until the gate delivers', () => {
    const content = [
      '#+TITLE: Gate Blocking Fixture',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '* TODO Deliver input',
      ':PROPERTIES:',
      ':ID: gate-input',
      ':END:',
      '*** Acceptance Criteria',
      '- Input delivered',
      '* TODO Gate signoff',
      ':PROPERTIES:',
      ':ID: gate-node',
      ':KIND: gate',
      ':CHECK: node -e "process.exit(0)"',
      ':DEPENDS_ON: gate-input',
      ':END:',
      '*** Acceptance Criteria',
      '- Gate accepted',
      '* TODO Downstream work',
      ':PROPERTIES:',
      ':ID: gate-downstream',
      ':DEPENDS_ON: gate-node',
      ':END:',
      '*** Acceptance Criteria',
      '- Downstream delivered',
      '',
    ].join('\n');
    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    const runnable = selectRunnableOrgTasks(graph);
    const downstream = runnable.blocked.find((entry) => entry.orgId === 'gate-downstream');
    expect(downstream?.reason).toContain('gate_pending');
    expect(downstream?.blockedBy[0]).toMatchObject({ reason: 'gate_pending' });
  });
});

describe('workflow-v1 revision loops and join barriers', () => {
  function revisionFixture(options: {
    targetRound: number;
    targetDone?: boolean;
    maxRounds?: number;
    until?: string;
    reviewResult?: 'pass' | 'fail';
  }): OrgTasksDocument {
    const targetCriteria = '- Target builds';
    const reviewCriteria = '- Review accepted';
    return workflowDoc([
      options.targetDone ? '* DONE Target work' : '* TODO Target work',
      ':PROPERTIES:',
      ':ID: rev-target',
      `:ROUND: ${options.targetRound}`,
      ':END:',
      '*** Acceptance Criteria',
      targetCriteria,
      ...(options.targetDone
        ? evidenceBlock({ result: 'pass', criteria: targetCriteria, summary: 'Target evidence passed' })
        : []),
      '* DOING Review work',
      ':PROPERTIES:',
      ':ID: rev-review',
      ':REVISITS: rev-target',
      ...(options.maxRounds !== undefined ? [`:MAX_ROUNDS: ${options.maxRounds}`] : []),
      ...(options.until !== undefined ? [`:UNTIL: ${options.until}`] : []),
      ':END:',
      '*** Acceptance Criteria',
      reviewCriteria,
      ...evidenceBlock({
        result: options.reviewResult ?? 'fail',
        criteria: reviewCriteria,
        summary: options.reviewResult === 'pass' ? 'Review passed' : 'Review failed',
      }),
    ]);
  }

  it('increments ROUND, aborts at MAX_ROUNDS only without target pass evidence, and honors UNTIL', () => {
    const first = revisionFixture({ targetRound: 0, maxRounds: 1 });
    const firstTarget = first.tasks.find((entry) => entry.task.id === 'rev-target')!.task;
    const firstReview = first.tasks.find((entry) => entry.task.id === 'rev-review')!.task;
    expect(planOrgTaskRevision({ review: firstReview, target: firstTarget, untilSatisfied: false })).toEqual({
      action: 'revise',
      round: 1,
      state: 'TODO',
    });

    const exhausted = revisionFixture({ targetRound: 1, maxRounds: 1 });
    const exhaustedTarget = exhausted.tasks.find((entry) => entry.task.id === 'rev-target')!.task;
    const exhaustedReview = exhausted.tasks.find((entry) => entry.task.id === 'rev-review')!.task;
    expect(planOrgTaskRevision({ review: exhaustedReview, target: exhaustedTarget, untilSatisfied: false })).toEqual({
      action: 'abort',
      round: 2,
      state: 'ABORTED',
      record: 'revision_exhausted',
    });

    const targetPassed = revisionFixture({ targetRound: 1, maxRounds: 1, targetDone: true });
    const passedTarget = targetPassed.tasks.find((entry) => entry.task.id === 'rev-target')!.task;
    const passedReview = targetPassed.tasks.find((entry) => entry.task.id === 'rev-review')!.task;
    expect(planOrgTaskRevision({ review: passedReview, target: passedTarget, untilSatisfied: false })).toEqual({
      action: 'revise',
      round: 2,
      state: 'TODO',
    });

    const untilDoc = revisionFixture({ targetRound: 0, until: 'qa-suite-green' });
    const untilTarget = untilDoc.tasks.find((entry) => entry.task.id === 'rev-target')!.task;
    const untilReview = untilDoc.tasks.find((entry) => entry.task.id === 'rev-review')!.task;
    expect(planOrgTaskRevision({ review: untilReview, target: untilTarget, untilSatisfied: true })).toEqual({
      action: 'complete',
    });
    expect(planOrgTaskRevision({ review: untilReview, target: untilTarget, untilSatisfied: false })).toEqual({
      action: 'revise',
      round: 1,
      state: 'TODO',
    });

    const passedReviewDoc = revisionFixture({ targetRound: 0, maxRounds: 2, reviewResult: 'pass' });
    const reviewPassedTask = passedReviewDoc.tasks.find((entry) => entry.task.id === 'rev-review')!.task;
    const targetTask = passedReviewDoc.tasks.find((entry) => entry.task.id === 'rev-target')!.task;
    expect(() =>
      planOrgTaskRevision({ review: reviewPassedTask, target: targetTask, untilSatisfied: false })
    ).toThrow(/Revision requires latest current evidence to be fail\./);
  });

  it('gates join modes on branch delivery and cancels unselected best_of_n branches', () => {
    const branchACriteria = '- Branch A done';
    const branchBCriteria = '- Branch B done';
    const branchCCriteria = '- Branch C done';
    const branchDCriteria = '- Branch D done';
    const joinCriteria = '- Joined';

    const partial = workflowDoc([
      '* DONE Branch A',
      ':PROPERTIES:',
      ':ID: br-a',
      ':END:',
      '*** Acceptance Criteria',
      branchACriteria,
      ...evidenceBlock({ result: 'pass', criteria: branchACriteria, summary: 'A verified' }),
      '* TODO Branch B',
      ':PROPERTIES:',
      ':ID: br-b',
      ':END:',
      '*** Acceptance Criteria',
      branchBCriteria,
      '* TODO Join all',
      ':PROPERTIES:',
      ':ID: join-all',
      ':KIND: join',
      ':JOIN_MODE: all',
      ':DEPENDS_ON: br-a, br-b',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
      '* TODO Join best',
      ':PROPERTIES:',
      ':ID: join-best',
      ':KIND: join',
      ':JOIN_MODE: best_of_n',
      ':DEPENDS_ON: br-a, br-b',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    const partialGraph = evaluateOrgTaskExecution(partial);
    expect(partialGraph.byId.get('join-all')?.entry.ready).toBe(false);
    expect(partialGraph.byId.get('join-best')?.entry.ready).toBe(true);

    const allClosed = workflowDoc([
      '* DONE Branch A',
      ':PROPERTIES:',
      ':ID: br-a',
      ':END:',
      '*** Acceptance Criteria',
      branchACriteria,
      ...evidenceBlock({ result: 'pass', criteria: branchACriteria, summary: 'A verified' }),
      '* CANCELLED Branch B',
      ':PROPERTIES:',
      ':ID: br-b',
      ':END:',
      '*** Acceptance Criteria',
      branchBCriteria,
      '** Cancellation',
      'Recorded at: 2026-12-01T00:00:00.000Z',
      'Not needed',
      '* TODO Join all',
      ':PROPERTIES:',
      ':ID: join-all',
      ':KIND: join',
      ':JOIN_MODE: all',
      ':DEPENDS_ON: br-a, br-b',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    expect(evaluateOrgTaskExecution(allClosed).byId.get('join-all')?.entry.ready).toBe(true);

    const bestOfNDoc = workflowDoc([
      '* DONE Branch C',
      ':PROPERTIES:',
      ':ID: br-c',
      ':END:',
      '*** Acceptance Criteria',
      branchCCriteria,
      ...evidenceBlock({ result: 'pass', criteria: branchCCriteria, summary: 'C verified' }),
      '* DOING Branch D',
      ':PROPERTIES:',
      ':ID: br-d',
      ':END:',
      '*** Acceptance Criteria',
      branchDCriteria,
      '* TODO Join best',
      ':PROPERTIES:',
      ':ID: join-best',
      ':KIND: join',
      ':JOIN_MODE: best_of_n',
      ':DEPENDS_ON: br-c, br-d',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    const started = startBestOfNJoinOrgTask(bestOfNDoc, 'join-best', {
      recordedAt: '2026-12-01T04:00:00.000Z',
    });
    expect(started).toMatchObject({
      taskId: 'join-best',
      state: 'DOING',
      winnerBranchIds: ['br-c'],
      cancelledTaskIds: ['br-d'],
      cancellationReason: 'join_best_of_n',
    });
    const reparsed = parseOrgTasksDocument(started.content, 'started.org', {
      expectedTaskModel: 'workflow-v1',
    });
    const byId = new Map(reparsed.tasks.map((entry) => [entry.task.id, entry.task]));
    expect(byId.get('join-best')?.state).toBe('DOING');
    expect(byId.get('br-d')).toMatchObject({
      state: 'CANCELLED',
      cancellation: expect.stringContaining('join_best_of_n'),
    });
  });

  it('places each join in a different wave from its branches even when branches are closed', () => {
    const branchACriteria = '- Branch A done';
    const branchBCriteria = '- Branch B done';
    const joinCriteria = '- Joined';
    const openDoc = workflowDoc([
      '* TODO Branch A',
      ':PROPERTIES:',
      ':ID: br-a',
      ':END:',
      '*** Acceptance Criteria',
      branchACriteria,
      '* TODO Branch B',
      ':PROPERTIES:',
      ':ID: br-b',
      ':END:',
      '*** Acceptance Criteria',
      branchBCriteria,
      '* TODO Join all',
      ':PROPERTIES:',
      ':ID: join-all',
      ':KIND: join',
      ':JOIN_MODE: all',
      ':DEPENDS_ON: br-a, br-b',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    const openWaves = computeOrgTaskGraphWaves(projectOrgTaskGraph(openDoc));
    expect(openWaves.byTaskId.get('br-a')?.wave).toBe(0);
    expect(openWaves.byTaskId.get('br-b')?.wave).toBe(0);
    expect(openWaves.byTaskId.get('join-all')?.wave).toBeGreaterThan(0);

    const closedDoc = workflowDoc([
      '* DONE Branch A',
      ':PROPERTIES:',
      ':ID: br-a',
      ':END:',
      '*** Acceptance Criteria',
      branchACriteria,
      ...evidenceBlock({ result: 'pass', criteria: branchACriteria, summary: 'A verified' }),
      '* CANCELLED Branch B',
      ':PROPERTIES:',
      ':ID: br-b',
      ':END:',
      '*** Acceptance Criteria',
      branchBCriteria,
      '** Cancellation',
      'Recorded at: 2026-12-01T00:00:00.000Z',
      'Not needed',
      '* TODO Join all',
      ':PROPERTIES:',
      ':ID: join-all',
      ':KIND: join',
      ':JOIN_MODE: all',
      ':DEPENDS_ON: br-a, br-b',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    const closedWaves = computeOrgTaskGraphWaves(projectOrgTaskGraph(closedDoc));
    expect(closedWaves.byTaskId.get('br-a')?.wave).toBe(0);
    expect(closedWaves.byTaskId.get('br-b')?.wave).toBe(0);
    expect(closedWaves.byTaskId.get('join-all')?.wave).toBe(1);
  });

  it('requires every tag member before a pure-tag best-of-n join starts', () => {
    const branchCriteria = '- Branch delivered';
    const joinCriteria = '- Join started';
    const deliveredEvidence = evidenceBlock({
      result: 'pass',
      criteria: branchCriteria,
      summary: 'A delivered',
    });
    const doc = workflowDoc([
      '* DONE Branch A :pool:',
      ':PROPERTIES:',
      ':ID: branch-a',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...deliveredEvidence,
      '* TODO Branch B :pool:',
      ':PROPERTIES:',
      ':ID: branch-b',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      '* TODO Join pool',
      ':PROPERTIES:',
      ':ID: join-pool',
      ':KIND: join',
      ':JOIN_MODE: best_of_n',
      ':DEPENDS_ON: tag:pool',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    const node = evaluateOrgTaskExecution(doc).byId.get('join-pool')!;
    expect(node.entry.ready).toBe(false);
    expect(node.entry.blockedBy).toEqual([
      expect.objectContaining({ dependencyId: 'branch-b', reason: 'not_delivered' }),
    ]);

    const graph = projectOrgTaskGraph(doc);
    const graphNode = new Map(graph.nodes.map((node) => [node.id, node])).get('join-pool')!;
    expect(graphNode.entry.ready).toBe(false);
    expect(graphNode.entry.blockedBy).toEqual([
      expect.objectContaining({ dependencyId: 'branch-b', reason: 'not_delivered' }),
    ]);
    expect(selectRunnableOrgTasks(graph).blocked).toEqual([
      expect.objectContaining({ orgId: 'join-pool' }),
    ]);

    expect(() => startBestOfNJoinOrgTask(doc, 'join-pool')).toThrowError(
      expect.objectContaining({ code: 'join_not_ready' })
    );
  });

  it('keeps direct best-of-n selection while requiring tag constraints in a mixed join', () => {
    const branchCriteria = '- Branch delivered';
    const joinCriteria = '- Join started';
    const deliveredEvidence = evidenceBlock({
      result: 'pass',
      criteria: branchCriteria,
      summary: 'Selected branch delivered',
    });
    const tagDeliveredEvidence = evidenceBlock({
      result: 'pass',
      criteria: branchCriteria,
      summary: 'Tag constraint delivered',
    });
    const doc = workflowDoc([
      '* TODO Branch A',
      ':PROPERTIES:',
      ':ID: branch-a',
      ':HANDLE: branch-a',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      '* DONE Branch C :pool:',
      ':PROPERTIES:',
      ':ID: branch-c',
      ':HANDLE: branch-c',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...deliveredEvidence,
      '* TODO Branch B :pool:',
      ':PROPERTIES:',
      ':ID: branch-b',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      '* TODO Join mixed',
      ':PROPERTIES:',
      ':ID: join-mixed',
      ':KIND: join',
      ':JOIN_MODE: best_of_n',
      ':DEPENDS_ON: task:branch-a, task:branch-c, tag:pool',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    const before = evaluateOrgTaskExecution(doc).byId.get('join-mixed')!;
    expect(before.entry.ready).toBe(false);
    expect(before.entry.blockedBy).toEqual([
      expect.objectContaining({ dependencyId: 'branch-b', reason: 'not_delivered' }),
    ]);
    expect(() => startBestOfNJoinOrgTask(doc, 'join-mixed')).toThrowError(
      expect.objectContaining({ code: 'join_not_ready' })
    );

    const startedDoc = workflowDoc([
      '* TODO Branch A',
      ':PROPERTIES:',
      ':ID: branch-a',
      ':HANDLE: branch-a',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      '* DONE Branch B :pool:',
      ':PROPERTIES:',
      ':ID: branch-b',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...tagDeliveredEvidence,
      '* DONE Branch C :pool:',
      ':PROPERTIES:',
      ':ID: branch-c',
      ':HANDLE: branch-c',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...deliveredEvidence,
      '* TODO Join mixed',
      ':PROPERTIES:',
      ':ID: join-mixed',
      ':KIND: join',
      ':JOIN_MODE: best_of_n',
      ':DEPENDS_ON: task:branch-a, task:branch-c, tag:pool',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    const started = startBestOfNJoinOrgTask(startedDoc, 'join-mixed', {
      recordedAt: '2026-12-01T04:00:00.000Z',
    });
    expect(started.winnerBranchIds).toEqual(['branch-c']);
    expect(started.cancelledTaskIds).toEqual(['branch-a']);

    const graph = projectOrgTaskGraph(startedDoc);
    const startedNodeById = new Map(graph.nodes.map((node) => [node.id, node]));
    expect(startedNodeById.get('join-mixed')?.entry.ready).toBe(true);
    const runnable = selectRunnableOrgTasks(graph);
    expect(runnable.startable.map((candidate) => candidate.orgId)).toEqual(['branch-a', 'join-mixed']);
    expect(groupOrgTaskWaves(runnable).map((wave) => wave.tasks.map((candidate) => candidate.orgId)))
      .toEqual([['branch-a'], ['join-mixed']]);
  });

  it('starts a fully delivered pure-tag best-of-n join without a direct winner or cancellations', () => {
    const branchCriteria = '- Branch delivered';
    const joinCriteria = '- Join started';
    const branchAEvidence = evidenceBlock({
      result: 'pass',
      criteria: branchCriteria,
      summary: 'A delivered',
    });
    const branchBEvidence = evidenceBlock({
      result: 'pass',
      criteria: branchCriteria,
      summary: 'B delivered',
    });
    const doc = workflowDoc([
      '* DONE Branch A :pool:',
      ':PROPERTIES:',
      ':ID: branch-a',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...branchAEvidence,
      '* DONE Branch B :pool:',
      ':PROPERTIES:',
      ':ID: branch-b',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...branchBEvidence,
      '* TODO Join pool',
      ':PROPERTIES:',
      ':ID: join-pool',
      ':KIND: join',
      ':JOIN_MODE: best_of_n',
      ':DEPENDS_ON: tag:pool',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    const executionNode = evaluateOrgTaskExecution(doc).byId.get('join-pool')!;
    expect(executionNode.entry.ready).toBe(true);
    expect(executionNode.entry.blockedBy).toEqual([]);

    const graph = projectOrgTaskGraph(doc);
    const graphNode = new Map(graph.nodes.map((node) => [node.id, node])).get('join-pool')!;
    expect(graphNode.entry.ready).toBe(true);
    expect(graphNode.entry.blockedBy).toEqual([]);
    expect(selectRunnableOrgTasks(graph).startable).toEqual([
      expect.objectContaining({ orgId: 'join-pool' }),
    ]);

    const started = startBestOfNJoinOrgTask(doc, 'join-pool', {
      recordedAt: '2026-12-01T04:00:00.000Z',
    });
    expect(started.winnerBranchIds).toEqual([]);
    expect(started.cancelledTaskIds).toEqual([]);
    const reparsed = parseOrgTasksDocument(started.content, 'started.org', {
      expectedTaskModel: 'workflow-v1',
    });
    const tasksById = new Map(reparsed.tasks.map((entry) => [entry.task.id, entry.task]));
    expect(tasksById.get('join-pool')?.state).toBe('DOING');
    expect(tasksById.get('branch-a')?.state).toBe('DONE');
    expect(tasksById.get('branch-b')?.state).toBe('DONE');
  });

  it('keeps a tag blocker when the same member is also a direct best-of-n branch', () => {
    const branchCriteria = '- Branch delivered';
    const joinCriteria = '- Join started';
    const deliveredEvidence = evidenceBlock({
      result: 'pass',
      criteria: branchCriteria,
      summary: 'Direct winner delivered',
    });
    const doc = workflowDoc([
      '* DONE Branch A',
      ':PROPERTIES:',
      ':ID: branch-a',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...deliveredEvidence,
      '* TODO Branch B :pool:',
      ':PROPERTIES:',
      ':ID: branch-b',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      '* TODO Join overlapping',
      ':PROPERTIES:',
      ':ID: join-overlapping',
      ':KIND: join',
      ':JOIN_MODE: best_of_n',
      ':DEPENDS_ON: id:branch-a, id:branch-b, tag:pool',
      ':END:',
      '*** Acceptance Criteria',
      joinCriteria,
    ]);
    const executionNode = evaluateOrgTaskExecution(doc).byId.get('join-overlapping')!;
    expect(executionNode.entry.ready).toBe(false);
    expect(executionNode.entry.blockedBy).toEqual([
      expect.objectContaining({ dependencyId: 'branch-b', reason: 'not_delivered' }),
    ]);
    expect(() => startBestOfNJoinOrgTask(doc, 'join-overlapping')).toThrowError(
      expect.objectContaining({ code: 'join_not_ready' })
    );

    const graph = projectOrgTaskGraph(doc);
    const graphNode = new Map(graph.nodes.map((node) => [node.id, node])).get('join-overlapping')!;
    expect(graphNode.entry.ready).toBe(false);
    expect(graphNode.entry.blockedBy).toEqual([
      expect.objectContaining({ dependencyId: 'branch-b', reason: 'not_delivered' }),
    ]);
    const runnable = selectRunnableOrgTasks(graph);
    expect(runnable.startable.map((candidate) => candidate.orgId)).toEqual(['branch-b']);
    expect(runnable.blocked).toEqual([
      expect.objectContaining({ orgId: 'join-overlapping' }),
    ]);
  });

  it('uses the same pure-tag gate for all-mode projection', () => {
    const branchCriteria = '- Branch delivered';
    const branchEvidence = evidenceBlock({
      result: 'pass',
      criteria: branchCriteria,
      summary: 'A delivered',
    });
    const partialDoc = workflowDoc([
      '* DONE Branch A :pool:',
      ':PROPERTIES:',
      ':ID: branch-a',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...branchEvidence,
      '* TODO Branch B :pool:',
      ':PROPERTIES:',
      ':ID: branch-b',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      '* TODO Join pool',
      ':PROPERTIES:',
      ':ID: join-pool',
      ':KIND: join',
      ':JOIN_MODE: all',
      ':DEPENDS_ON: tag:pool',
      ':END:',
      '*** Acceptance Criteria',
      '- Join closed',
    ]);
    expect(evaluateOrgTaskExecution(partialDoc).byId.get('join-pool')?.entry.ready).toBe(false);
    expect(projectOrgTaskGraph(partialDoc).nodes.find((node) => node.id === 'join-pool')?.entry.ready).toBe(false);

    const completeDoc = workflowDoc([
      '* DONE Branch A :pool:',
      ':PROPERTIES:',
      ':ID: branch-a',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...branchEvidence,
      '* DONE Branch B :pool:',
      ':PROPERTIES:',
      ':ID: branch-b',
      ':END:',
      '*** Acceptance Criteria',
      branchCriteria,
      ...branchEvidence,
      '* TODO Join pool',
      ':PROPERTIES:',
      ':ID: join-pool',
      ':KIND: join',
      ':JOIN_MODE: all',
      ':DEPENDS_ON: tag:pool',
      ':END:',
      '*** Acceptance Criteria',
      '- Join closed',
    ]);
    expect(evaluateOrgTaskExecution(completeDoc).byId.get('join-pool')?.entry.ready).toBe(true);
    expect(projectOrgTaskGraph(completeDoc).nodes.find((node) => node.id === 'join-pool')?.entry.ready).toBe(true);
  });
});
