import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  resolveCriterionScriptPath,
  settleTaskCriterionScripts,
} from '../../src/core/org-task-criterion-script.js';
import {
  assertActiveRunForSignoff,
  buildSubmissionSnapshot,
  evaluateCriterionInvalidation,
  evaluateSubmissionReplay,
  inspectCriterionResearchBoundary,
  parseTaskSubmitInput,
  readTaskSubmitInputOption,
  SubmissionContractError,
  type PriorCriterionSettlementRecord,
} from '../../src/core/org-task-criterion-submission.js';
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

function baseTasksContent(description = 'Implement submission contract.'): string {
  return [
    HEADER,
    '* DOING Submission snapshot task',
    ':PROPERTIES:',
    ':ID: task-submit-1',
    ':DRIVER: orca',
    ':END:',
    description,
    '',
  ].join('\n');
}

function makePriorRecord(
  entry: {
    criterionId: string;
    verifierKind: 'script' | 'intelligence';
    scriptPath: string | null;
    scriptVersion: string | null;
    bodySha256: string;
    inputSha256: string | null;
    digest: string;
  },
  state: PriorCriterionSettlementRecord['state'],
  evidenceIds: readonly string[]
): PriorCriterionSettlementRecord {
  return {
    criterionId: entry.criterionId,
    state,
    verifierKind: entry.verifierKind,
    scriptPath: entry.scriptPath,
    scriptVersion: entry.scriptVersion,
    bodySha256: entry.bodySha256,
    inputSha256: entry.inputSha256,
    digest: entry.digest,
    evidenceIds,
  };
}

describe('org-task-criterion-submission snapshot, replay, Option A invalidation, and Research boundary', () => {
  let tempRoot: string;
  let changeDir: string;
  let worktreeRoot: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-criterion-submission-'));
    changeDir = path.join(tempRoot, 'tspec', 'changes', 'demo');
    worktreeRoot = path.join(tempRoot, 'worktree');
    await fs.mkdir(path.join(changeDir, 'Scripts'), { recursive: true });
    await fs.mkdir(worktreeRoot, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('deduplicates replayed snapshots without re-enqueueing and reassigns verifier with Run revocation on unchanged content', () => {
    const added = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Check release',
      body: 'Validates release policy.',
      verifier: 'intelligence',
    });
    const criterion = parseOrgTasksDocument(added.content, 'tasks.org').tasks[0].task.criteriaEntries[0];

    const first = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-1',
      taskDescription: 'Implement submission contract.',
      criteria: [{ criterion, scriptVersion: null }],
      submitPayload: { report: { body: 'See [[file:reports/v1.org]].' }, verifier: { to: 'verifier-a' } },
    });

    const replaySame = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-2',
      taskDescription: 'Implement submission contract.',
      criteria: [{ criterion, scriptVersion: null }],
      submitPayload: { report: { body: 'See [[file:reports/v1.org]].' }, verifier: { to: 'verifier-a' } },
    });
    expect(replaySame.snapshotId).toBe(first.snapshotId);
    expect(evaluateSubmissionReplay({ existing: first, incoming: replaySame })).toEqual({
      action: 'deduplicated',
      enqueueVerifier: false,
      retainScriptResults: true,
      revokePreviousRun: false,
      activeRunId: 'run-1',
    });

    const replayOmittedVerifier = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-3',
      taskDescription: 'Implement submission contract.',
      criteria: [{ criterion, scriptVersion: null }],
      submitPayload: { report: { body: 'See [[file:reports/v1.org]].' } },
    });
    expect(evaluateSubmissionReplay({ existing: first, incoming: replayOmittedVerifier })).toMatchObject({
      action: 'deduplicated',
      enqueueVerifier: false,
      activeRunId: 'run-1',
    });

    const reassign = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-4',
      taskDescription: 'Implement submission contract.',
      criteria: [{ criterion, scriptVersion: null }],
      submitPayload: { report: { body: 'See [[file:reports/v1.org]].' }, verifier: { to: 'verifier-b' } },
    });
    expect(evaluateSubmissionReplay({ existing: first, incoming: reassign })).toEqual({
      action: 'reassign_verifier',
      enqueueVerifier: true,
      retainScriptResults: true,
      revokePreviousRun: true,
      revokedRunId: 'run-1',
      activeRunId: 'run-4',
    });

    const changedReport = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-5',
      taskDescription: 'Implement submission contract.',
      criteria: [{ criterion, scriptVersion: null }],
      submitPayload: { report: { body: 'See [[file:reports/v2.org]].' }, verifier: { to: 'verifier-b' } },
    });
    expect(changedReport.snapshotId).not.toBe(first.snapshotId);
    expect(evaluateSubmissionReplay({ existing: reassign, incoming: changedReport })).toEqual({
      action: 'new_submission',
      enqueueVerifier: false,
      retainScriptResults: false,
      revokePreviousRun: true,
      revokedRunId: 'run-4',
      activeRunId: 'run-5',
    });
  });

  it('does not invalidate Passed verdicts or snapshot identity when Criterion title or ordering changes', () => {
    const c1 = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Original title A',
      body: 'Body A stays identical.',
      verifier: 'intelligence',
    });
    const c2 = addOrgTaskCriterion({
      content: c1.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Original title B',
      body: 'Body B stays identical.',
      verifier: 'intelligence',
    });
    const initialEntries = parseOrgTasksDocument(c2.content, 'tasks.org').tasks[0].task.criteriaEntries;
    const before = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-1',
      taskDescription: 'Implement submission contract.',
      criteria: initialEntries.map((criterion) => ({ criterion, scriptVersion: null })),
    });
    const prior = before.criteria.map((entry) => makePriorRecord(entry, 'Passed', [`ev-${entry.criterionId}`]));

    const renamed = editOrgTaskCriterion({
      content: c2.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      selector: c1.entry.slug,
      title: 'Renamed title A after passing',
    });
    const reorderedEntries = [...parseOrgTasksDocument(renamed.content, 'tasks.org').tasks[0].task.criteriaEntries].reverse();
    const after = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-2',
      taskDescription: 'Implement submission contract.',
      criteria: reorderedEntries.map((criterion) => ({ criterion, scriptVersion: null })),
    });

    expect(after.snapshotId).toBe(before.snapshotId);
    const invalidation = evaluateCriterionInvalidation({ priorRecords: prior, currentSnapshot: after });
    expect(invalidation.invalidatedCriterionIds).toEqual([]);
    expect(invalidation.reusablePassedCriterionIds).toHaveLength(2);
    expect(invalidation.canCloseTask).toBe(true);
    expect(invalidation.decisions.every((d) => d.action === 'retain' && d.reusable)).toBe(true);
  });

  it('returns ScriptReview and JudgmentPending script Criteria to Pending to rerun when INPUT changes without entering Verifier handoff', () => {
    const scriptVersion = 'a'.repeat(64);
    const addedReview = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Script review criterion',
      body: 'Checks threshold.',
      verifier: 'script:check.py',
      input: { threshold: 10 },
    });
    const addedMerged = addOrgTaskCriterion({
      content: addedReview.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Merged judgment pending criterion',
      body: 'Checks window.',
      verifier: 'script:check.py',
      input: { window_ms: 100 },
    });
    const beforeEntries = parseOrgTasksDocument(addedMerged.content, 'tasks.org').tasks[0].task.criteriaEntries;
    const before = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-1',
      taskDescription: 'Implement submission contract.',
      criteria: beforeEntries.map((criterion) => ({ criterion, scriptVersion })),
    });
    const prior: PriorCriterionSettlementRecord[] = [
      makePriorRecord(
        before.criteria.find((entry) => entry.criterionId === addedReview.entry.id)!,
        'ScriptReview',
        ['ev-review-1']
      ),
      makePriorRecord(
        before.criteria.find((entry) => entry.criterionId === addedMerged.entry.id)!,
        'JudgmentPending',
        ['ev-review-2']
      ),
    ];

    const edit1 = editOrgTaskCriterion({
      content: addedMerged.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      selector: addedReview.entry.slug,
      input: { threshold: 25 },
    });
    const edit2 = editOrgTaskCriterion({
      content: edit1.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      selector: addedMerged.entry.slug,
      input: { window_ms: 250 },
    });
    const afterEntries = parseOrgTasksDocument(edit2.content, 'tasks.org').tasks[0].task.criteriaEntries;
    const after = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-2',
      taskDescription: 'Implement submission contract.',
      criteria: afterEntries.map((criterion) => ({ criterion, scriptVersion })),
    });

    const invalidation = evaluateCriterionInvalidation({ priorRecords: prior, currentSnapshot: after });
    expect(invalidation.policy).toBe('criterion_level');
    expect(invalidation.canCloseTask).toBe(false);
    expect(invalidation.rerunScriptCriterionIds.sort()).toEqual(
      [addedReview.entry.id, addedMerged.entry.id].sort()
    );
    expect(invalidation.auditRetainedEvidenceIds.sort()).toEqual(['ev-review-1', 'ev-review-2']);
    for (const decision of invalidation.decisions) {
      expect(decision.nextState).toBe('Pending');
      expect(decision.action).toBe('rerun_script');
      expect(decision.changedFields).toEqual(['input']);
      expect(decision.reusable).toBe(false);
      expect(decision.sendToVerifier).toBe(false);
    }
  });

  it('applies Option A criterion-level invalidation when standard, real script bytes, or Criterion INPUT change after Passed verdicts', async () => {
    const scriptPath = path.join(changeDir, 'Scripts', 'check.py');
    const scriptV1 = '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"v1 ok"}\')\n';
    await fs.writeFile(scriptPath, scriptV1, 'utf-8');
    await fs.chmod(scriptPath, 0o755);
    const resolvedV1 = await resolveCriterionScriptPath(changeDir, 'check.py');

    const cStandard = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Standard criterion',
      body: 'Original standard text.',
      verifier: 'intelligence',
    });
    const cScript = addOrgTaskCriterion({
      content: cStandard.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Script criterion',
      body: 'Runs check.py.',
      verifier: 'script:check.py',
      input: { mode: 'strict' },
    });
    const cStable = addOrgTaskCriterion({
      content: cScript.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Unaffected sibling',
      body: 'Stays unchanged.',
      verifier: 'intelligence',
    });

    const settled = await settleTaskCriterionScripts({
      content: cStable.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      changeDir,
      boundary: { authorized: true, isolated: true, worktreeRoot, timeoutMs: 5_000 },
    });
    expect(settled.savedEvidences).toHaveLength(1);
    const scriptEvidenceId = settled.savedEvidences[0].evidenceId;

    const initialEntries = parseOrgTasksDocument(settled.content, 'tasks.org').tasks[0].task.criteriaEntries;
    const before = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-1',
      taskDescription: 'Implement submission contract.',
      criteria: initialEntries.map((criterion) => ({
        criterion,
        scriptVersion: criterion.verifier.kind === 'script' ? resolvedV1.version : null,
      })),
    });
    const prior = before.criteria.map((entry) =>
      makePriorRecord(
        entry,
        'Passed',
        entry.criterionId === cScript.entry.id ? [scriptEvidenceId] : [`ev-${entry.criterionId}`]
      )
    );

    const scriptV2 = '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"v2 ok"}\')\n';
    await fs.writeFile(scriptPath, scriptV2, 'utf-8');
    await fs.chmod(scriptPath, 0o755);
    const resolvedV2 = await resolveCriterionScriptPath(changeDir, 'check.py');
    expect(resolvedV2.version).not.toBe(resolvedV1.version);

    const editedStandard = editOrgTaskCriterion({
      content: settled.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      selector: cStandard.entry.slug,
      body: 'Updated standard text.',
    });
    const editedInput = editOrgTaskCriterion({
      content: editedStandard.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      selector: cScript.entry.slug,
      input: { mode: 'relaxed' },
    });
    const afterEntries = parseOrgTasksDocument(editedInput.content, 'tasks.org').tasks[0].task.criteriaEntries;
    const after = buildSubmissionSnapshot({
      taskId: 'task-submit-1',
      runId: 'run-2',
      taskDescription: 'Implement submission contract.',
      criteria: afterEntries.map((criterion) => ({
        criterion,
        scriptVersion: criterion.verifier.kind === 'script' ? resolvedV2.version : null,
      })),
    });

    const invalidation = evaluateCriterionInvalidation({ priorRecords: prior, currentSnapshot: after });
    expect(invalidation.policy).toBe('criterion_level');
    expect(invalidation.canCloseTask).toBe(false);
    expect(invalidation.reusablePassedCriterionIds).toEqual([cStable.entry.id]);
    expect(invalidation.invalidatedCriterionIds.sort()).toEqual(
      [cStandard.entry.id, cScript.entry.id].sort()
    );
    expect(invalidation.rerunScriptCriterionIds).toEqual([cScript.entry.id]);
    expect(invalidation.resetPendingCriterionIds).toEqual([cStandard.entry.id]);
    expect(invalidation.auditRetainedEvidenceIds).toContain(scriptEvidenceId);
    expect(invalidation.auditRetainedEvidenceIds).toContain(`ev-${cStandard.entry.id}`);
    expect(invalidation.auditRetainedEvidenceIds).toContain(`ev-${cStable.entry.id}`);

    const standardDecision = invalidation.decisions.find((d) => d.criterionId === cStandard.entry.id)!;
    expect(standardDecision).toMatchObject({
      previousState: 'Passed',
      nextState: 'Pending',
      action: 'reset_pending',
      changedFields: ['standard'],
      reusable: false,
      retainedEvidenceIds: [`ev-${cStandard.entry.id}`],
    });
    const scriptDecision = invalidation.decisions.find((d) => d.criterionId === cScript.entry.id)!;
    expect(scriptDecision).toMatchObject({
      previousState: 'Passed',
      nextState: 'Pending',
      action: 'rerun_script',
      changedFields: ['script', 'input'],
      reusable: false,
      retainedEvidenceIds: [scriptEvidenceId],
    });
    const stableDecision = invalidation.decisions.find((d) => d.criterionId === cStable.entry.id)!;
    expect(stableDecision).toMatchObject({
      previousState: 'Passed',
      nextState: 'Passed',
      action: 'retain',
      changedFields: [],
      reusable: true,
    });
  });

  it('rejects conflicting submit input sources, invalid payloads, and stale or invalidated Runs', async () => {
    const validFile = path.join(tempRoot, 'submit.json');
    await fs.writeFile(
      validFile,
      JSON.stringify({ report: { body: 'See [[file:out.org]].' }, verifier: { create: true } }),
      'utf-8'
    );

    expect(() =>
      readTaskSubmitInputOption({ input: '{}', inputFile: validFile })
    ).toThrow(SubmissionContractError);
    expect(() =>
      readTaskSubmitInputOption({ input: '{}', inputFile: validFile })
    ).toThrow(/cannot be combined/);

    expect(() =>
      readTaskSubmitInputOption({ inputFile: path.join(tempRoot, 'missing.json') })
    ).toThrow(/does not exist/);

    expect(readTaskSubmitInputOption({ inputFile: validFile })).toEqual({
      report: { body: 'See [[file:out.org]].' },
      verifier: { create: true },
    });
    expect(readTaskSubmitInputOption({})).toBeUndefined();

    for (const badJson of [
      '',
      '[]',
      '{"input":{"threshold":1}}',
      '{"recorder":"self"}',
      '{"verdict":"pass"}',
      '{"report":{"body":""}}',
      '{"report":{"body":"ok","extra":1}}',
      '{"verifier":{"to":""}}',
      '{"verifier":{"create":"yes"}}',
      '{"verifier":{"to":"v1","to":"v2"}}',
      '{"report":{"body":"a"},"report":{"body":"b"}}',
    ]) {
      expect(() => parseTaskSubmitInput(badJson), badJson).toThrow(SubmissionContractError);
    }

    expect(() =>
      assertActiveRunForSignoff({
        activeRunId: 'run-2',
        invalidatedRunIds: new Set(['run-1']),
        runId: 'run-1',
      })
    ).toThrow(/invalidated/);

    expect(() =>
      assertActiveRunForSignoff({
        activeRunId: 'run-2',
        invalidatedRunIds: new Set(),
        runId: 'run-3',
      })
    ).toThrow(/does not match active/);

    expect(() =>
      assertActiveRunForSignoff({
        activeRunId: 'run-2',
        invalidatedRunIds: new Set(),
        runId: '',
      })
    ).toThrow(/non-empty/);

    expect(() =>
      assertActiveRunForSignoff({
        activeRunId: 'run-2',
        invalidatedRunIds: new Set(['run-1']),
        runId: 'run-2',
      })
    ).not.toThrow();
  });

  it('treats Research links as non-gating task material and keeps normal non-Research settlement free of legacy closure fields', () => {
    const withResearch = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Check note link',
      body: 'Reference [[research:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222][hypothesis]].',
      verifier: 'intelligence',
    });
    const withEvidence = appendOrgTaskEvidence({
      content: withResearch.content,
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Report material',
      body: 'Report [[report:bench-run@v3]].',
    });
    const doc = parseOrgTasksDocument(withEvidence.content, 'tasks.org');
    const boundary = inspectCriterionResearchBoundary({
      sourcePath: 'tasks.org',
      tasksOrgContent: withEvidence.content,
      criteria: doc.tasks[0].task.criteriaEntries,
      evidences: doc.tasks[0].task.evidenceEntries,
      researchEnabled: true,
    });
    expect(boundary.triggersCrossRepoGate).toBe(false);
    expect(boundary.researchStateGrantsPass).toBe(false);
    expect(boundary.requiresResearchEntities).toBe(false);
    expect(boundary.settlementEligible).toBe(true);
    expect(boundary.legacyBridgeDiagnostics).toEqual([]);
    expect(boundary.materialLinks).toHaveLength(2);
    expect(boundary.materialLinks[0].links[0]).toMatchObject({
      kind: 'research',
      domainId: '11111111-1111-4111-8111-111111111111',
      entityId: '22222222-2222-4222-8222-222222222222',
    });
    expect(boundary.materialLinks[1].links[0]).toMatchObject({
      kind: 'report',
      artifactId: 'bench-run',
      version: 'v3',
    });

    const plainCriterion = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-submit-1',
      title: 'Plain check',
      body: 'Passes standard check without Research.',
      verifier: 'intelligence',
    });
    const plainDoc = parseOrgTasksDocument(plainCriterion.content, 'tasks.org');
    const plainBoundary = inspectCriterionResearchBoundary({
      sourcePath: 'tasks.org',
      tasksOrgContent: plainCriterion.content,
      criteria: plainDoc.tasks[0].task.criteriaEntries,
      evidences: plainDoc.tasks[0].task.evidenceEntries,
      researchEnabled: false,
    });
    expect(plainBoundary).toMatchObject({
      researchEnabled: false,
      triggersCrossRepoGate: false,
      researchStateGrantsPass: false,
      requiresResearchEntities: false,
      legacyBridgeDiagnostics: [],
      settlementEligible: true,
    });
    expect(plainCriterion.content).not.toContain(':SPEC_SCENARIOS:');
    expect(plainCriterion.content).not.toContain(':ACCEPTANCE_DEPENDS_ON:');
    expect(plainCriterion.content).not.toContain(':REASONING_REFS:');

    const legacyContent = [
      HEADER,
      '* DOING Legacy bridge task',
      ':PROPERTIES:',
      ':ID: task-legacy-1',
      ':SPEC_SCENARIOS: old-scenario',
      ':ACCEPTANCE_DEPENDS_ON: 22222222-2222-4222-8222-222222222222',
      ':END:',
      'Legacy task.',
    ].join('\n');
    const legacyBoundary = inspectCriterionResearchBoundary({
      sourcePath: 'tasks.org',
      tasksOrgContent: legacyContent,
      criteria: [],
      evidences: [],
      researchEnabled: false,
    });
    expect(legacyBoundary.settlementEligible).toBe(false);
    expect(legacyBoundary.legacyBridgeDiagnostics.map((d) => d.code)).toEqual([
      'unknown_property',
      'unknown_property',
    ]);
  });
});
