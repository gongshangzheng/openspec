import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildCriterionHandoff,
  buildInitialVerifierMessage,
  completeActiveVerifierWork,
  computeCriterionSpecDigest,
  createVerifierQueueState,
  enqueueHandoffForVerifier,
  getCriterionAuditHistory,
  parseCriterionVerdictRecords,
  queryAuthorizedTaskMaterials,
  queryHandoffCriterionMaterial,
  recordCriterionVerdict,
  type AuthenticatedVerifierSession,
  type CriterionHandoff,
} from '../../src/core/org-task-criterion-handoff.js';
import {
  settleTaskCriterionScripts,
  type CriterionScriptExecutionBoundary,
} from '../../src/core/org-task-criterion-script.js';
import {
  addOrgTaskCriterion,
  appendOrgTaskEvidence,
  editOrgTaskCriterion,
} from '../../src/core/parsers/org-task-criterion-writer.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

const HEADER = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
].join('\n');

const TASK_ID = 'task-handoff-1';
const SOURCE_PATH = 'tasks.org';

function baseTasksContent(options: { driver?: string; state?: string } = {}): string {
  return [
    HEADER,
    `* ${options.state ?? 'VERIFY'} Handoff and verdict task`,
    ':PROPERTIES:',
    `:ID: ${TASK_ID}`,
    `:DRIVER: ${options.driver ?? 'delivery-agent'}`,
    ':END:',
    'Task description body.',
    '',
  ].join('\n');
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

async function writeScript(
  changeDir: string,
  relativePath: string,
  verdict: 'pass' | 'fail' | 'review',
  evidence: string,
  stderrText = ''
): Promise<string> {
  const fullPath = path.join(changeDir, 'Scripts', ...relativePath.split('/'));
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  const source = [
    '#!/usr/bin/env python3',
    'import json, sys',
    stderrText ? `sys.stderr.write(${JSON.stringify(stderrText)})` : '',
    `sys.stdout.write(json.dumps({"verdict": ${JSON.stringify(verdict)}, "evidence": ${JSON.stringify(evidence)}}))`,
    '',
  ]
    .filter(Boolean)
    .join('\n');
  await fs.writeFile(fullPath, source, 'utf-8');
  await fs.chmod(fullPath, 0o755);
  return sha256(source);
}

function makeSession(
  handoff: CriterionHandoff,
  overrides: Partial<AuthenticatedVerifierSession> = {}
): AuthenticatedVerifierSession {
  return {
    authenticated: true,
    principalId: 'verifier-alice',
    role: 'verifier',
    sessionId: 'sess-auth-001',
    deliveryWriterIds: ['delivery-agent'],
    authorizedTaskIds: [handoff.taskId],
    currentSnapshotDigest: handoff.snapshotDigest,
    ...overrides,
  };
}

describe('Criterion minimal handoff and authenticated verdicts', () => {
  let tempRoot: string;
  let changeDir: string;
  let worktreeRoot: string;
  let tempArtifactDir: string;
  let boundary: CriterionScriptExecutionBoundary;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-criterion-handoff-'));
    changeDir = path.join(tempRoot, 'tspec', 'changes', 'demo');
    worktreeRoot = path.join(tempRoot, 'worktree');
    tempArtifactDir = path.join(tempRoot, 'verifier-artifacts');
    await fs.mkdir(path.join(changeDir, 'Scripts'), { recursive: true });
    await fs.mkdir(worktreeRoot, { recursive: true });
    await fs.mkdir(tempArtifactDir, { recursive: true });
    boundary = {
      authorized: true,
      isolated: true,
      worktreeRoot,
      timeoutMs: 5_000,
    };
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  async function buildMixedScenario() {
    await writeScript(changeDir, 'pass-check.py', 'pass', 'Automated check passed cleanly.');
    await writeScript(
      changeDir,
      'review-alpha.py',
      'review',
      'Secret alpha review report body.',
      'diagnostic-alpha-stderr\n'
    );
    await writeScript(
      changeDir,
      'review-beta.py',
      'review',
      'Secret beta review report body.',
      'diagnostic-beta-stderr\n'
    );

    let content = baseTasksContent();
    const passAdded = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Automated lint passes',
      body: 'Secret lint criterion body.',
      verifier: 'script:pass-check.py',
    });
    content = passAdded.content;

    const revAAdded = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Alpha boundary review',
      body: 'Secret alpha criterion body.',
      verifier: 'script:review-alpha.py',
      input: { secretToken: 'RAW-INPUT-SENTINEL-ALPHA', threshold: 3 },
    });
    content = revAAdded.content;

    const revBAdded = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Beta boundary review',
      body: 'Secret beta criterion body.',
      verifier: 'script:review-beta.py',
    });
    content = revBAdded.content;

    const intelAdded = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Design invariant holds',
      body: 'Secret intelligence criterion body.',
      verifier: 'intelligence',
    });
    content = intelAdded.content;

    const sharedNote = appendOrgTaskEvidence({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Shared task note',
      body: 'Unpaired shared note body.',
    });
    content = sharedNote.content;

    const settled = await settleTaskCriterionScripts({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      changeDir,
      boundary,
      recordedAt: '2026-12-26T16:00:00.000Z',
    });
    const doc = parseOrgTasksDocument(settled.content, SOURCE_PATH);
    const task = doc.tasks[0].task;
    const handoffResult = buildCriterionHandoff({
      taskId: TASK_ID,
      criteria: task.criteriaEntries,
      scriptResults: settled.criteriaResults,
      savedEvidences: settled.savedEvidences,
    });
    if (!handoffResult.ok) {
      throw new Error(`Expected handoff to succeed, got ${handoffResult.outcome}`);
    }
    return {
      content: settled.content,
      task,
      settled,
      handoff: handoffResult.handoff,
      ids: {
        pass: passAdded.entry.id,
        reviewAlpha: revAAdded.entry.id,
        reviewBeta: revBAdded.entry.id,
        intelligence: intelAdded.entry.id,
      },
      slugs: {
        pass: passAdded.entry.slug,
        reviewAlpha: revAAdded.entry.slug,
        reviewBeta: revBAdded.entry.slug,
        intelligence: intelAdded.entry.slug,
      },
    };
  }

  it('merges review and intelligence into one deduplicated handoff and excludes passed scripts', async () => {
    const scenario = await buildMixedScenario();
    const { handoff, ids } = scenario;

    expect(handoff.pendingCriteria.map((entry) => entry.id)).toEqual([
      ids.reviewAlpha,
      ids.reviewBeta,
      ids.intelligence,
    ]);
    expect(handoff.pendingCriteria.map((entry) => entry.verifierKind)).toEqual([
      'script_review',
      'script_review',
      'intelligence',
    ]);
    expect(handoff.passedScriptCriteria.map((entry) => entry.id)).toEqual([ids.pass]);
    expect(handoff.summary.dispatchVerifier).toBe(true);

    expect(() =>
      buildCriterionHandoff({
        taskId: TASK_ID,
        criteria: scenario.task.criteriaEntries,
        scriptResults: [...scenario.settled.criteriaResults, scenario.settled.criteriaResults[0]],
      })
    ).toThrow(/Duplicate script result/);

    expect(() =>
      buildCriterionHandoff({
        taskId: TASK_ID,
        criteria: scenario.task.criteriaEntries,
        scriptResults: scenario.settled.criteriaResults,
        savedEvidences: [
          {
            ...scenario.settled.savedEvidences[0],
            scriptVersion: '0'.repeat(64),
          },
        ],
      })
    ).toThrow(/does not match script execution result/);
  });

  it('refuses handoff on empty criteria, effective fail, execution error, and all-pass', async () => {
    expect(
      buildCriterionHandoff({ taskId: TASK_ID, criteria: [], scriptResults: [] })
    ).toMatchObject({ ok: false, outcome: 'empty_criteria', summary: { dispatchVerifier: false } });

    await writeScript(changeDir, 'fail.py', 'fail', 'Check failed.');
    await writeScript(changeDir, 'rev.py', 'review', 'Needs review.');
    await writeScript(changeDir, 'ok.py', 'pass', 'All good.');

    let content = baseTasksContent();
    content = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Fails',
      body: 'Must pass.',
      verifier: 'script:fail.py',
    }).content;
    content = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Reviews',
      body: 'May need review.',
      verifier: 'script:rev.py',
    }).content;
    const failSettled = await settleTaskCriterionScripts({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      changeDir,
      boundary,
    });
    const failTask = parseOrgTasksDocument(failSettled.content, SOURCE_PATH).tasks[0].task;
    expect(
      buildCriterionHandoff({
        taskId: TASK_ID,
        criteria: failTask.criteriaEntries,
        scriptResults: failSettled.criteriaResults,
      })
    ).toMatchObject({
      ok: false,
      outcome: 'failed',
      summary: { taskState: 'DOING', dispatchVerifier: false },
    });

    let blockedContent = baseTasksContent();
    blockedContent = addOrgTaskCriterion({
      content: blockedContent,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Blocked',
      body: 'Missing boundary.',
      verifier: 'script:ok.py',
    }).content;
    const blockedSettled = await settleTaskCriterionScripts({
      content: blockedContent,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      changeDir,
      boundary: { ...boundary, isolated: false },
    });
    const blockedTask = parseOrgTasksDocument(blockedSettled.content, SOURCE_PATH).tasks[0].task;
    expect(
      buildCriterionHandoff({
        taskId: TASK_ID,
        criteria: blockedTask.criteriaEntries,
        scriptResults: blockedSettled.criteriaResults,
      })
    ).toMatchObject({
      ok: false,
      outcome: 'execution_blocked',
      summary: { taskState: 'VERIFY', dispatchVerifier: false },
    });

    const passSettled = await settleTaskCriterionScripts({
      content: blockedContent,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      changeDir,
      boundary,
    });
    const passTask = parseOrgTasksDocument(passSettled.content, SOURCE_PATH).tasks[0].task;
    expect(
      buildCriterionHandoff({
        taskId: TASK_ID,
        criteria: passTask.criteriaEntries,
        scriptResults: passSettled.criteriaResults,
      })
    ).toMatchObject({
      ok: false,
      outcome: 'passed',
      summary: { taskState: 'DONE', dispatchVerifier: false },
    });
  });

  it('sends only pending titles, queryable IDs, and one query entry in the initial message', async () => {
    const { handoff, ids } = await buildMixedScenario();
    const message = buildInitialVerifierMessage(handoff);

    expect(message.items).toEqual([
      { criterionId: ids.reviewAlpha, slug: 'alpha-boundary-review', title: 'Alpha boundary review' },
      { criterionId: ids.reviewBeta, slug: 'beta-boundary-review', title: 'Beta boundary review' },
      { criterionId: ids.intelligence, slug: 'design-invariant-holds', title: 'Design invariant holds' },
    ]);
    expect(message.queryEntry).toBe(`task show id:${TASK_ID} --criterion <id>`);

    const serialized = JSON.stringify(message);
    for (const forbidden of [
      'Secret lint criterion body.',
      'Secret alpha criterion body.',
      'Secret beta criterion body.',
      'Secret intelligence criterion body.',
      'Secret alpha review report body.',
      'Secret beta review report body.',
      'RAW-INPUT-SENTINEL-ALPHA',
      'diagnostic-alpha-stderr',
      'Unpaired shared note body.',
      ':PROPERTIES:',
      ':INPUT:',
      'Automated lint passes',
      ids.pass,
    ]) {
      expect(serialized, `must omit ${forbidden}`).not.toContain(forbidden);
      expect(message.text, `text must omit ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('returns read-only scoped material by Criterion ID without raw INPUT or properties drawer', async () => {
    const { content, handoff, ids } = await buildMixedScenario();
    const auth = {
      authenticated: true,
      principalId: 'verifier-alice',
      authorizedTaskIds: [TASK_ID],
      tempArtifactDir,
    };

    const alpha = queryHandoffCriterionMaterial({
      handoff,
      content,
      sourcePath: SOURCE_PATH,
      criterionId: ids.reviewAlpha,
      authorization: auth,
    });
    expect(alpha.accessMode).toBe('read_only');
    expect(alpha.tempArtifactDir).toBe(tempArtifactDir);
    expect(alpha.criterion).toEqual({
      id: ids.reviewAlpha,
      slug: 'alpha-boundary-review',
      title: 'Alpha boundary review',
      body: 'Secret alpha criterion body.',
      verifierKind: 'script_review',
    });
    expect(alpha.scriptReview).toMatchObject({
      scriptPath: 'review-alpha.py',
      evidence: 'Secret alpha review report body.',
      stderr: 'diagnostic-alpha-stderr\n',
    });
    expect(alpha.associatedEvidences).toHaveLength(1);
    expect(alpha.associatedEvidences[0].body).toBe('Secret alpha review report body.');
    expect(JSON.stringify(alpha)).not.toContain('RAW-INPUT-SENTINEL-ALPHA');
    expect(JSON.stringify(alpha)).not.toContain(':PROPERTIES:');
    expect(content).not.toContain(':CRITERIA_ID:');

    const allMaterials = queryAuthorizedTaskMaterials({
      taskId: TASK_ID,
      content,
      sourcePath: SOURCE_PATH,
      authorization: auth,
    });
    expect(allMaterials.map((entry) => entry.title)).toContain('Shared task note');
    expect(JSON.stringify(allMaterials)).not.toContain(':PROPERTIES:');

    expect(() =>
      queryHandoffCriterionMaterial({
        handoff,
        content,
        sourcePath: SOURCE_PATH,
        criterionId: ids.pass,
        authorization: auth,
      })
    ).toThrow(/not a pending judgment item/);

    expect(() =>
      queryHandoffCriterionMaterial({
        handoff,
        content,
        sourcePath: SOURCE_PATH,
        criterionId: ids.reviewAlpha,
        authorization: { ...auth, authenticated: false },
      })
    ).toThrow(/authenticated verifier principal/);

    expect(() =>
      queryHandoffCriterionMaterial({
        handoff,
        content,
        sourcePath: SOURCE_PATH,
        criterionId: ids.reviewAlpha,
        authorization: { ...auth, authorizedTaskIds: ['other-task'] },
      })
    ).toThrow(/not authorized/);
  });

  it('queues work FIFO for a busy Verifier without preemption, reassignment, or fork', async () => {
    const first = (await buildMixedScenario()).handoff;
    const second: CriterionHandoff = {
      ...first,
      taskId: 'task-handoff-2',
      snapshotDigest: sha256('second-snapshot'),
      queryEntry: 'task show id:task-handoff-2 --criterion <id>',
    };
    const third: CriterionHandoff = {
      ...first,
      taskId: 'task-handoff-3',
      snapshotDigest: sha256('third-snapshot'),
      queryEntry: 'task show id:task-handoff-3 --criterion <id>',
    };

    const initial = createVerifierQueueState();
    const firstRes = enqueueHandoffForVerifier(initial, {
      verifierId: 'verifier-alice',
      handoff: first,
      enqueuedAt: '2026-12-26T16:01:00.000Z',
    });
    expect(firstRes).toMatchObject({
      status: 'dispatched',
      queuePosition: 0,
      preempted: false,
      reassigned: false,
      forked: false,
    });

    const replay = enqueueHandoffForVerifier(firstRes.state, {
      verifierId: 'verifier-alice',
      handoff: first,
      enqueuedAt: '2026-12-26T16:01:05.000Z',
    });
    expect(replay.status).toBe('already_queued');
    expect(replay.state.slots['verifier-alice'].queued).toHaveLength(0);

    const secondRes = enqueueHandoffForVerifier(firstRes.state, {
      verifierId: 'verifier-alice',
      handoff: second,
      enqueuedAt: '2026-12-26T16:02:00.000Z',
    });
    const thirdRes = enqueueHandoffForVerifier(secondRes.state, {
      verifierId: 'verifier-alice',
      handoff: third,
      enqueuedAt: '2026-12-26T16:03:00.000Z',
    });

    expect(secondRes).toMatchObject({
      status: 'queued',
      queuePosition: 1,
      preempted: false,
      reassigned: false,
      forked: false,
    });
    expect(thirdRes).toMatchObject({
      status: 'queued',
      queuePosition: 2,
      preempted: false,
      reassigned: false,
      forked: false,
    });
    expect(thirdRes.state.slots['verifier-alice'].active?.taskId).toBe(first.taskId);
    expect(thirdRes.state.slots['verifier-alice'].queued.map((w) => w.snapshotDigest)).toEqual([
      second.snapshotDigest,
      third.snapshotDigest,
    ]);
    expect(Object.keys(thirdRes.state.slots)).toEqual(['verifier-alice']);

    const afterFirst = completeActiveVerifierWork(thirdRes.state, {
      verifierId: 'verifier-alice',
      taskId: first.taskId,
      snapshotDigest: first.snapshotDigest,
    });
    expect(afterFirst.nextActive?.taskId).toBe('task-handoff-2');
    expect(afterFirst.nextActive?.snapshot).toBe(second);
    expect(afterFirst.state.slots['verifier-alice'].queued).toHaveLength(1);

    expect(() =>
      enqueueHandoffForVerifier(initial, { verifierId: '   ', handoff: first })
    ).toThrow(/must be non-empty/);
    expect(() =>
      completeActiveVerifierWork(afterFirst.state, {
        verifierId: 'verifier-alice',
        taskId: 'wrong-task',
        snapshotDigest: 'bad',
      })
    ).toThrow(/no matching active work/);
  });

  it('accepts pending Criteria individually, auto-completes on final pass, and keeps idempotency', async () => {
    const { content, handoff, slugs, ids } = await buildMixedScenario();
    const session = makeSession(handoff);

    const firstAccept = recordCriterionVerdict({
      content,
      sourcePath: SOURCE_PATH,
      handoff,
      criterionSelector: slugs.reviewAlpha,
      decision: 'accept',
      session,
      idempotencyKey: 'idem-alpha-1',
      recordedAt: '2026-12-26T16:05:00.000Z',
    });
    expect(firstAccept.applied).toBe(true);
    expect(firstAccept.outcome).toBe('criterion_passed');
    expect(firstAccept.taskState).toBe('VERIFY');
    expect(firstAccept.completed).toBe(false);
    expect(firstAccept.record.recorder).toBe('verifier-alice');
    expect(firstAccept.record.criterionId).toBe(ids.reviewAlpha);

    const replayAccept = recordCriterionVerdict({
      content: firstAccept.content,
      sourcePath: SOURCE_PATH,
      handoff,
      criterionSelector: slugs.reviewAlpha,
      decision: 'accept',
      session,
      idempotencyKey: 'idem-alpha-1',
      recordedAt: '2026-12-26T16:05:10.000Z',
    });
    expect(replayAccept.applied).toBe(false);
    expect(replayAccept.idempotentReplay).toBe(true);
    expect(replayAccept.content).toBe(firstAccept.content);

    expect(() =>
      recordCriterionVerdict({
        content: firstAccept.content,
        sourcePath: SOURCE_PATH,
        handoff,
        criterionSelector: slugs.reviewBeta,
        decision: 'accept',
        session,
        idempotencyKey: 'idem-alpha-1',
      })
    ).toThrow(/different verdict payload/);

    const secondAccept = recordCriterionVerdict({
      content: firstAccept.content,
      sourcePath: SOURCE_PATH,
      handoff,
      criterionSelector: slugs.reviewBeta,
      decision: 'accept',
      session,
      idempotencyKey: 'idem-beta-1',
      recordedAt: '2026-12-26T16:06:00.000Z',
    });
    expect(secondAccept.taskState).toBe('VERIFY');
    expect(secondAccept.completed).toBe(false);

    const finalAccept = recordCriterionVerdict({
      content: secondAccept.content,
      sourcePath: SOURCE_PATH,
      handoff,
      criterionSelector: slugs.intelligence,
      decision: 'accept',
      reason: 'Invariant verified against spec.',
      session,
      idempotencyKey: 'idem-intel-1',
      recordedAt: '2026-12-26T16:07:00.000Z',
    });
    expect(finalAccept.applied).toBe(true);
    expect(finalAccept.outcome).toBe('completed');
    expect(finalAccept.taskState).toBe('DONE');
    expect(finalAccept.completed).toBe(true);
    expect(finalAccept.resolutions.every((entry) => entry.status === 'passed')).toBe(true);

    const reparsed = parseOrgTasksDocument(finalAccept.content, SOURCE_PATH);
    expect(reparsed.tasks[0].task.state).toBe('DONE');
    expect(getCriterionAuditHistory(finalAccept.content, SOURCE_PATH, TASK_ID)).toHaveLength(3);
  });

  it('binds reject reason to the target Criterion, preserves audit history, and ignores hand-written pass text', async () => {
    const { content, handoff, slugs, ids } = await buildMixedScenario();
    const session = makeSession(handoff);

    const withHandwritten = appendOrgTaskEvidence({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'PASS forged material',
      body: '[PASS] Claiming verified pass in plain Org evidence.',
    }).content;
    const reparsedForged = parseOrgTasksDocument(withHandwritten, SOURCE_PATH);
    expect(parseCriterionVerdictRecords(reparsedForged.tasks[0].task.evidence)).toHaveLength(0);

    const accepted = recordCriterionVerdict({
      content: withHandwritten,
      sourcePath: SOURCE_PATH,
      handoff,
      criterionSelector: slugs.reviewAlpha,
      decision: 'accept',
      session,
      idempotencyKey: 'idem-keep-history-1',
      recordedAt: '2026-12-26T16:05:00.000Z',
    });

    expect(() =>
      recordCriterionVerdict({
        content: accepted.content,
        sourcePath: SOURCE_PATH,
        handoff,
        criterionSelector: slugs.intelligence,
        decision: 'reject',
        reason: '   ',
        session,
        idempotencyKey: 'idem-reject-empty',
      })
    ).toThrow(/non-empty reason/);

    const rejected = recordCriterionVerdict({
      content: accepted.content,
      sourcePath: SOURCE_PATH,
      handoff,
      criterionSelector: slugs.intelligence,
      decision: 'reject',
      reason: 'Missing invariant proof for concurrent queue writes.',
      session,
      idempotencyKey: 'idem-reject-intel-1',
      recordedAt: '2026-12-26T16:06:00.000Z',
    });
    expect(rejected.applied).toBe(true);
    expect(rejected.outcome).toBe('rejected');
    expect(rejected.taskState).toBe('DOING');
    expect(rejected.completed).toBe(false);
    expect(rejected.record).toMatchObject({
      criterionId: ids.intelligence,
      criterionSlug: slugs.intelligence,
      result: 'fail',
      recorder: 'verifier-alice',
      body: 'Missing invariant proof for concurrent queue writes.',
    });

    const intelHistory = getCriterionAuditHistory(
      rejected.content,
      SOURCE_PATH,
      TASK_ID,
      ids.intelligence
    );
    expect(intelHistory).toHaveLength(1);
    expect(intelHistory[0].body).toBe('Missing invariant proof for concurrent queue writes.');

    const fullHistory = getCriterionAuditHistory(rejected.content, SOURCE_PATH, TASK_ID);
    expect(fullHistory).toHaveLength(2);
    expect(fullHistory.map((entry) => [entry.criterionSlug, entry.result])).toEqual([
      [slugs.reviewAlpha, 'pass'],
      [slugs.intelligence, 'fail'],
    ]);
  });

  it('rejects delivery writers, executors, unauthenticated/stale sessions, passed Criteria, and forbidden override fields', async () => {
    const { content, handoff, slugs } = await buildMixedScenario();
    const baseSession = makeSession(handoff);

    expect(() =>
      recordCriterionVerdict({
        content,
        sourcePath: SOURCE_PATH,
        handoff,
        criterionSelector: slugs.intelligence,
        decision: 'accept',
        session: makeSession(handoff, {
          principalId: 'delivery-agent',
          role: 'verifier',
          deliveryWriterIds: ['delivery-agent'],
        }),
        idempotencyKey: 'idem-self-1',
      })
    ).toThrow(/wrote the delivery/);

    const writerAliasContent = baseTasksContent({ driver: 'other-driver' });
    const withCrit = addOrgTaskCriterion({
      content: writerAliasContent,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Manual check',
      body: 'Check manually.',
      verifier: 'intelligence',
    }).content;
    const aliasTask = parseOrgTasksDocument(withCrit, SOURCE_PATH).tasks[0].task;
    const aliasHandoff = buildCriterionHandoff({
      taskId: TASK_ID,
      criteria: aliasTask.criteriaEntries,
      scriptResults: [],
    });
    if (!aliasHandoff.ok) throw new Error('Expected alias handoff');
    expect(() =>
      recordCriterionVerdict({
        content: withCrit,
        sourcePath: SOURCE_PATH,
        handoff: aliasHandoff.handoff,
        criterionSelector: aliasTask.criteriaEntries[0].slug,
        decision: 'accept',
        session: makeSession(aliasHandoff.handoff, {
          principalId: 'other-driver',
          role: 'verifier',
          deliveryWriterIds: ['someone-else'],
        }),
        idempotencyKey: 'idem-driver-1',
      })
    ).toThrow(/wrote the delivery/);

    expect(() =>
      recordCriterionVerdict({
        content,
        sourcePath: SOURCE_PATH,
        handoff,
        criterionSelector: slugs.intelligence,
        decision: 'accept',
        session: makeSession(handoff, { isExecutor: true }),
        idempotencyKey: 'idem-exec-1',
      })
    ).toThrow(/Executor principal/);

    expect(() =>
      recordCriterionVerdict({
        content,
        sourcePath: SOURCE_PATH,
        handoff,
        criterionSelector: slugs.intelligence,
        decision: 'accept',
        session: makeSession(handoff, { authenticated: false }),
        idempotencyKey: 'idem-unauth-1',
      })
    ).toThrow(/authenticated session/);

    expect(() =>
      recordCriterionVerdict({
        content,
        sourcePath: SOURCE_PATH,
        handoff,
        criterionSelector: slugs.intelligence,
        decision: 'accept',
        session: makeSession(handoff, { currentSnapshotDigest: sha256('stale') }),
        idempotencyKey: 'idem-stale-1',
      })
    ).toThrow(/snapshot does not match/);

    expect(() =>
      recordCriterionVerdict({
        content,
        sourcePath: SOURCE_PATH,
        handoff,
        criterionSelector: slugs.pass,
        decision: 'accept',
        session: baseSession,
        idempotencyKey: 'idem-passed-1',
      })
    ).toThrow(/already settled by script pass/);

    for (const key of ['attempt', 'recorder', '--attempt', '--recorder', 'parent', 'hybrid']) {
      const forgedInput = {
        content,
        sourcePath: SOURCE_PATH,
        handoff,
        criterionSelector: slugs.intelligence,
        decision: 'accept' as const,
        session: baseSession,
        idempotencyKey: `idem-override-${key}`,
        [key]: 'spoofed',
      };
      expect(
        () => recordCriterionVerdict(forgedInput),
        `expected rejection for ${key}`
      ).toThrow(/Forbidden verdict override field/);
    }
  });

  it('keeps Criterion spec digest stable across title edits and changes on body or INPUT edits', () => {
    let content = baseTasksContent();
    const added = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Original title',
      body: 'Original body.',
      verifier: 'script:check.py',
      input: { mode: 'strict' },
    });
    content = added.content;
    const original = parseOrgTasksDocument(content, SOURCE_PATH).tasks[0].task.criteriaEntries[0];
    const originalDigest = computeCriterionSpecDigest(original, 'v1');

    const renamed = editOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      selector: original.slug,
      title: 'Renamed title',
    });
    const renamedEntry = parseOrgTasksDocument(renamed.content, SOURCE_PATH).tasks[0].task
      .criteriaEntries[0];
    expect(computeCriterionSpecDigest(renamedEntry, 'v1')).toBe(originalDigest);

    const bodyEdited = editOrgTaskCriterion({
      content: renamed.content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      selector: original.slug,
      body: 'Changed body.',
    });
    const bodyEntry = parseOrgTasksDocument(bodyEdited.content, SOURCE_PATH).tasks[0].task
      .criteriaEntries[0];
    expect(computeCriterionSpecDigest(bodyEntry, 'v1')).not.toBe(originalDigest);

    const inputEdited = editOrgTaskCriterion({
      content: renamed.content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      selector: original.slug,
      input: { mode: 'relaxed' },
    });
    const inputEntry = parseOrgTasksDocument(inputEdited.content, SOURCE_PATH).tasks[0].task
      .criteriaEntries[0];
    expect(computeCriterionSpecDigest(inputEntry, 'v1')).not.toBe(originalDigest);
    expect(computeCriterionSpecDigest(renamedEntry, 'v2')).not.toBe(originalDigest);
  });
});
