import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { OrgTaskCriterion, OrgTaskEvidenceMaterial } from './parsers/org-task-criterion.js';
import { parseStrictJsonObject } from './parsers/org-task-criterion.js';
import { normalizeOrgTaskCriteria } from './org-task-evidence.js';
import {
  parseAcceptanceLinks,
  validateLegacyBridgeProperties,
  type ParsedAcceptanceLink,
} from './research/acceptance-mapping.js';
import type { ReasoningDiagnostic } from './research/reasoning-records.js';
import type { StoreDiagnostic } from './store/errors.js';

export type SubmissionContractErrorCode =
  | 'submit_input_conflict'
  | 'submit_input_file_missing'
  | 'submit_input_file_unreadable'
  | 'invalid_submit_input'
  | 'stale_run'
  | 'criterion_not_found';

export class SubmissionContractError extends Error {
  readonly code: SubmissionContractErrorCode;
  readonly diagnostic: StoreDiagnostic;

  constructor(code: SubmissionContractErrorCode, message: string, options: { target?: string; fix?: string } = {}) {
    super(message);
    this.name = 'SubmissionContractError';
    this.code = code;
    this.diagnostic = {
      severity: 'error',
      code,
      message,
      ...options,
    };
  }
}

export interface TaskSubmitReportPayload {
  readonly body: string;
}

export interface TaskSubmitVerifierPayload {
  readonly to?: string;
  readonly create?: boolean | Record<string, unknown>;
}

export interface TaskSubmitPayload {
  readonly report?: TaskSubmitReportPayload;
  readonly verifier?: TaskSubmitVerifierPayload;
}

export interface CriterionSnapshotInput {
  readonly criterion: OrgTaskCriterion;
  readonly scriptVersion: string | null;
}

export interface CriterionSnapshotEntry {
  readonly criterionId: string;
  readonly verifierKind: 'script' | 'intelligence';
  readonly scriptPath: string | null;
  readonly scriptVersion: string | null;
  readonly bodySha256: string;
  readonly inputSha256: string | null;
  readonly digest: string;
}

export interface TaskSubmissionSnapshot {
  readonly taskId: string;
  readonly runId: string;
  readonly taskContentSha256: string;
  readonly reportBodySha256: string | null;
  readonly criteria: readonly CriterionSnapshotEntry[];
  readonly snapshotId: string;
  readonly verifier?: TaskSubmitVerifierPayload;
}

export type SubmissionReplayResult =
  | {
      readonly action: 'deduplicated';
      readonly enqueueVerifier: false;
      readonly retainScriptResults: true;
      readonly revokePreviousRun: false;
      readonly activeRunId: string;
    }
  | {
      readonly action: 'reassign_verifier';
      readonly enqueueVerifier: true;
      readonly retainScriptResults: true;
      readonly revokePreviousRun: true;
      readonly revokedRunId: string;
      readonly activeRunId: string;
    }
  | {
      readonly action: 'new_submission';
      readonly enqueueVerifier: false;
      readonly retainScriptResults: false;
      readonly revokePreviousRun: boolean;
      readonly revokedRunId?: string;
      readonly activeRunId: string;
    };

export type CriterionLifecycleState =
  | 'Pending'
  | 'ScriptPending'
  | 'ScriptPassed'
  | 'ScriptFailed'
  | 'ScriptReview'
  | 'ExecutionBlocked'
  | 'JudgmentPending'
  | 'JudgmentPassed'
  | 'JudgmentFailed'
  | 'Passed'
  | 'Failed';

export type CriterionChangeField = 'standard' | 'script' | 'input' | 'verifier';

export interface PriorCriterionSettlementRecord {
  readonly criterionId: string;
  readonly state: CriterionLifecycleState;
  readonly verifierKind: 'script' | 'intelligence';
  readonly scriptPath: string | null;
  readonly scriptVersion: string | null;
  readonly bodySha256: string;
  readonly inputSha256: string | null;
  readonly digest: string;
  readonly evidenceIds: readonly string[];
}

export interface CriterionInvalidationDecision {
  readonly criterionId: string;
  readonly previousState: CriterionLifecycleState;
  readonly nextState: CriterionLifecycleState;
  readonly action: 'retain' | 'rerun_script' | 'reset_pending';
  readonly changedFields: readonly CriterionChangeField[];
  readonly reusable: boolean;
  readonly sendToVerifier: boolean;
  readonly retainedEvidenceIds: readonly string[];
}

export interface SubmissionInvalidationSummary {
  readonly policy: 'criterion_level';
  readonly decisions: readonly CriterionInvalidationDecision[];
  readonly reusablePassedCriterionIds: readonly string[];
  readonly invalidatedCriterionIds: readonly string[];
  readonly rerunScriptCriterionIds: readonly string[];
  readonly resetPendingCriterionIds: readonly string[];
  readonly auditRetainedEvidenceIds: readonly string[];
  readonly canCloseTask: boolean;
}

export interface MaterialLinkEntry {
  readonly materialId: string;
  readonly materialKind: 'Criterion' | 'Evidence';
  readonly links: readonly ParsedAcceptanceLink[];
}

export interface CriterionResearchBoundaryResult {
  readonly researchEnabled: boolean;
  readonly triggersCrossRepoGate: false;
  readonly researchStateGrantsPass: false;
  readonly requiresResearchEntities: false;
  readonly materialLinks: readonly MaterialLinkEntry[];
  readonly legacyBridgeDiagnostics: readonly ReasoningDiagnostic[];
  readonly settlementEligible: boolean;
}

const SUBMIT_TOP_LEVEL_KEYS = new Set(['report', 'verifier']);
const SUBMIT_REPORT_KEYS = new Set(['body']);
const SUBMIT_VERIFIER_KEYS = new Set(['to', 'create']);

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  scope: string
): void {
  const unknown = Object.keys(record).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new SubmissionContractError(
      'invalid_submit_input',
      `Submit payload ${scope} contains unsupported field(s): ${unknown.join(', ')}.`
    );
  }
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function computeInputSha256(criterion: OrgTaskCriterion): string | null {
  if (criterion.input === undefined) return null;
  const serialized = JSON.stringify(criterion.input);
  if (typeof serialized !== 'string') {
    throw new SubmissionContractError(
      'invalid_submit_input',
      `Criterion '${criterion.slug}' INPUT must serialize to a JSON object.`
    );
  }
  return sha256Hex(Buffer.from(serialized, 'utf8'));
}

function normalizeVerifierRequest(
  verifier: TaskSubmitVerifierPayload | undefined
): { readonly to: string | null; readonly create: boolean | Record<string, unknown> | null } {
  return {
    to: verifier?.to ?? null,
    create: verifier?.create ?? null,
  };
}

function verifierRequestsEqual(
  left: TaskSubmitVerifierPayload | undefined,
  right: TaskSubmitVerifierPayload | undefined
): boolean {
  return JSON.stringify(normalizeVerifierRequest(left)) === JSON.stringify(normalizeVerifierRequest(right));
}

export function parseTaskSubmitInput(raw: string): TaskSubmitPayload {
  if (raw.trim() === '') {
    throw new SubmissionContractError(
      'invalid_submit_input',
      'Submit input must be a non-empty JSON object.'
    );
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = parseStrictJsonObject(raw);
  } catch (error) {
    throw new SubmissionContractError(
      'invalid_submit_input',
      `Invalid submit input JSON: ${error instanceof Error ? error.message : 'parse failed'}.`
    );
  }

  rejectUnknownKeys(parsed, SUBMIT_TOP_LEVEL_KEYS, 'root');

  let report: TaskSubmitReportPayload | undefined;
  if (Object.hasOwn(parsed, 'report')) {
    const rawReport = parsed.report;
    if (!isPlainJsonObject(rawReport)) {
      throw new SubmissionContractError(
        'invalid_submit_input',
        "Submit payload 'report' must be a JSON object."
      );
    }
    rejectUnknownKeys(rawReport, SUBMIT_REPORT_KEYS, "'report'");
    if (typeof rawReport.body !== 'string' || rawReport.body.trim() === '') {
      throw new SubmissionContractError(
        'invalid_submit_input',
        "Submit payload 'report.body' must be a non-empty string."
      );
    }
    report = { body: rawReport.body };
  }

  let verifier: TaskSubmitVerifierPayload | undefined;
  if (Object.hasOwn(parsed, 'verifier')) {
    const rawVerifier = parsed.verifier;
    if (!isPlainJsonObject(rawVerifier)) {
      throw new SubmissionContractError(
        'invalid_submit_input',
        "Submit payload 'verifier' must be a JSON object."
      );
    }
    rejectUnknownKeys(rawVerifier, SUBMIT_VERIFIER_KEYS, "'verifier'");
    let to: string | undefined;
    if (Object.hasOwn(rawVerifier, 'to')) {
      if (typeof rawVerifier.to !== 'string' || rawVerifier.to.trim() === '') {
        throw new SubmissionContractError(
          'invalid_submit_input',
          "Submit payload 'verifier.to' must be a non-empty string."
        );
      }
      to = rawVerifier.to.trim();
    }
    let create: boolean | Record<string, unknown> | undefined;
    if (Object.hasOwn(rawVerifier, 'create')) {
      if (typeof rawVerifier.create === 'boolean') {
        create = rawVerifier.create;
      } else if (isPlainJsonObject(rawVerifier.create)) {
        create = rawVerifier.create;
      } else {
        throw new SubmissionContractError(
          'invalid_submit_input',
          "Submit payload 'verifier.create' must be a boolean or JSON object."
        );
      }
    }
    verifier = {
      ...(to === undefined ? {} : { to }),
      ...(create === undefined ? {} : { create }),
    };
  }

  return {
    ...(report === undefined ? {} : { report }),
    ...(verifier === undefined ? {} : { verifier }),
  };
}

export function readTaskSubmitInputOption(options: {
  readonly input?: string;
  readonly inputFile?: string;
}): TaskSubmitPayload | undefined {
  const hasInline = options.input !== undefined;
  const hasFile = options.inputFile !== undefined;
  if (hasInline && hasFile) {
    throw new SubmissionContractError(
      'submit_input_conflict',
      'task submit accepts at most one input source: --input and --input-file cannot be combined.',
      { fix: 'Pass either --input <json> or --input-file <path>, not both.' }
    );
  }
  if (!hasInline && !hasFile) return undefined;
  if (hasInline) return parseTaskSubmitInput(options.input as string);

  const absolutePath = path.resolve(options.inputFile as string);
  let raw: string;
  try {
    raw = readFileSync(absolutePath, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new SubmissionContractError(
        'submit_input_file_missing',
        `Submit input file does not exist: ${absolutePath}.`,
        { target: absolutePath, fix: 'Pass --input-file with an existing JSON file.' }
      );
    }
    throw new SubmissionContractError(
      'submit_input_file_unreadable',
      `Submit input file is not readable: ${absolutePath}.`,
      { target: absolutePath }
    );
  }
  return parseTaskSubmitInput(raw);
}

export function computeCriterionSnapshotEntry(
  input: CriterionSnapshotInput
): CriterionSnapshotEntry {
  const { criterion, scriptVersion } = input;
  const verifierKind = criterion.verifier.kind;
  const scriptPath = criterion.verifier.kind === 'script' ? criterion.verifier.path : null;
  if (verifierKind === 'script' && (scriptVersion === null || scriptVersion.trim() === '')) {
    throw new SubmissionContractError(
      'invalid_submit_input',
      `Script Criterion '${criterion.slug}' requires a pinned scriptVersion.`
    );
  }
  if (verifierKind === 'intelligence' && scriptVersion !== null) {
    throw new SubmissionContractError(
      'invalid_submit_input',
      `Intelligence Criterion '${criterion.slug}' must not carry a scriptVersion.`
    );
  }
  const normalizedBody = normalizeOrgTaskCriteria(criterion.body);
  const bodySha256 = sha256Hex(normalizedBody);
  const inputSha256 = verifierKind === 'script' ? computeInputSha256(criterion) : null;
  const digest = sha256Hex(
    JSON.stringify({
      criterionId: criterion.id,
      verifierKind,
      scriptPath,
      scriptVersion: verifierKind === 'script' ? scriptVersion : null,
      bodySha256,
      inputSha256,
    })
  );
  return {
    criterionId: criterion.id,
    verifierKind,
    scriptPath,
    scriptVersion: verifierKind === 'script' ? scriptVersion : null,
    bodySha256,
    inputSha256,
    digest,
  };
}

export function buildSubmissionSnapshot(input: {
  readonly taskId: string;
  readonly runId: string;
  readonly taskDescription: string;
  readonly criteria: readonly CriterionSnapshotInput[];
  readonly submitPayload?: TaskSubmitPayload;
}): TaskSubmissionSnapshot {
  const runId = input.runId.trim();
  if (runId === '') {
    throw new SubmissionContractError('invalid_submit_input', 'Submission runId must be non-empty.');
  }
  const criteria = input.criteria
    .map(computeCriterionSnapshotEntry)
    .sort((left, right) => left.criterionId.localeCompare(right.criterionId));
  const taskContentSha256 = sha256Hex(normalizeOrgTaskCriteria(input.taskDescription));
  const reportBody = input.submitPayload?.report?.body;
  const reportBodySha256 =
    reportBody === undefined ? null : sha256Hex(normalizeOrgTaskCriteria(reportBody));
  const snapshotId = sha256Hex(
    JSON.stringify({
      taskId: input.taskId,
      taskContentSha256,
      reportBodySha256,
      criteriaDigests: criteria.map((entry) => ({
        criterionId: entry.criterionId,
        digest: entry.digest,
      })),
    })
  );
  return {
    taskId: input.taskId,
    runId,
    taskContentSha256,
    reportBodySha256,
    criteria,
    snapshotId,
    ...(input.submitPayload?.verifier === undefined
      ? {}
      : { verifier: input.submitPayload.verifier }),
  };
}

export function evaluateSubmissionReplay(input: {
  readonly existing?: TaskSubmissionSnapshot;
  readonly existingInvalidated?: boolean;
  readonly incoming: TaskSubmissionSnapshot;
}): SubmissionReplayResult {
  const { existing, incoming } = input;
  if (
    existing !== undefined &&
    input.existingInvalidated !== true &&
    existing.snapshotId === incoming.snapshotId
  ) {
    if (
      incoming.verifier === undefined ||
      verifierRequestsEqual(existing.verifier, incoming.verifier)
    ) {
      return {
        action: 'deduplicated',
        enqueueVerifier: false,
        retainScriptResults: true,
        revokePreviousRun: false,
        activeRunId: existing.runId,
      };
    }
    return {
      action: 'reassign_verifier',
      enqueueVerifier: true,
      retainScriptResults: true,
      revokePreviousRun: true,
      revokedRunId: existing.runId,
      activeRunId: incoming.runId,
    };
  }
  return {
    action: 'new_submission',
    enqueueVerifier: false,
    retainScriptResults: false,
    revokePreviousRun: existing !== undefined,
    ...(existing === undefined ? {} : { revokedRunId: existing.runId }),
    activeRunId: incoming.runId,
  };
}

export function assertActiveRunForSignoff(input: {
  readonly activeRunId: string;
  readonly invalidatedRunIds: ReadonlySet<string>;
  readonly runId: string;
}): void {
  const candidate = input.runId.trim();
  if (candidate === '') {
    throw new SubmissionContractError('stale_run', 'Sign-off requires a non-empty active Run ID.');
  }
  if (input.invalidatedRunIds.has(candidate)) {
    throw new SubmissionContractError(
      'stale_run',
      `Run '${candidate}' has been invalidated and cannot sign off.`
    );
  }
  if (candidate !== input.activeRunId) {
    throw new SubmissionContractError(
      'stale_run',
      `Run '${candidate}' does not match active submission Run '${input.activeRunId}'.`
    );
  }
}

export function evaluateCriterionInvalidation(input: {
  readonly priorRecords: readonly PriorCriterionSettlementRecord[];
  readonly currentSnapshot: TaskSubmissionSnapshot;
}): SubmissionInvalidationSummary {
  const priorById = new Map(input.priorRecords.map((record) => [record.criterionId, record]));
  const decisions: CriterionInvalidationDecision[] = [];
  const reusablePassedCriterionIds: string[] = [];
  const invalidatedCriterionIds: string[] = [];
  const rerunScriptCriterionIds: string[] = [];
  const resetPendingCriterionIds: string[] = [];
  const auditEvidenceSet = new Set<string>();

  for (const record of input.priorRecords) {
    for (const id of record.evidenceIds) auditEvidenceSet.add(id);
  }

  for (const current of input.currentSnapshot.criteria) {
    const prior = priorById.get(current.criterionId);
    if (!prior) {
      decisions.push({
        criterionId: current.criterionId,
        previousState: 'Pending',
        nextState: 'Pending',
        action: current.verifierKind === 'script' ? 'rerun_script' : 'reset_pending',
        changedFields: [],
        reusable: false,
        sendToVerifier: false,
        retainedEvidenceIds: [],
      });
      if (current.verifierKind === 'script') rerunScriptCriterionIds.push(current.criterionId);
      else resetPendingCriterionIds.push(current.criterionId);
      continue;
    }

    if (prior.digest === current.digest) {
      const reusable = prior.state === 'Passed';
      if (reusable) reusablePassedCriterionIds.push(current.criterionId);
      decisions.push({
        criterionId: current.criterionId,
        previousState: prior.state,
        nextState: prior.state,
        action: 'retain',
        changedFields: [],
        reusable,
        sendToVerifier: prior.state === 'ScriptReview' || prior.state === 'JudgmentPending',
        retainedEvidenceIds: [...prior.evidenceIds],
      });
      continue;
    }

    const changedFields: CriterionChangeField[] = [];
    if (prior.bodySha256 !== current.bodySha256) changedFields.push('standard');
    if (
      prior.verifierKind !== current.verifierKind ||
      prior.scriptPath !== current.scriptPath
    ) {
      changedFields.push('verifier');
    } else if (prior.scriptVersion !== current.scriptVersion) {
      changedFields.push('script');
    }
    if (prior.inputSha256 !== current.inputSha256) changedFields.push('input');

    const action = current.verifierKind === 'script' ? 'rerun_script' : 'reset_pending';
    invalidatedCriterionIds.push(current.criterionId);
    if (action === 'rerun_script') rerunScriptCriterionIds.push(current.criterionId);
    else resetPendingCriterionIds.push(current.criterionId);

    decisions.push({
      criterionId: current.criterionId,
      previousState: prior.state,
      nextState: 'Pending',
      action,
      changedFields,
      reusable: false,
      sendToVerifier: false,
      retainedEvidenceIds: [...prior.evidenceIds],
    });
  }

  return {
    policy: 'criterion_level',
    decisions,
    reusablePassedCriterionIds,
    invalidatedCriterionIds,
    rerunScriptCriterionIds,
    resetPendingCriterionIds,
    auditRetainedEvidenceIds: [...auditEvidenceSet],
    canCloseTask:
      input.currentSnapshot.criteria.length > 0 &&
      reusablePassedCriterionIds.length === input.currentSnapshot.criteria.length &&
      invalidatedCriterionIds.length === 0,
  };
}

export function inspectCriterionResearchBoundary(input: {
  readonly sourcePath: string;
  readonly tasksOrgContent: string;
  readonly criteria: readonly OrgTaskCriterion[];
  readonly evidences: readonly OrgTaskEvidenceMaterial[];
  readonly researchEnabled: boolean;
}): CriterionResearchBoundaryResult {
  const materialLinks: MaterialLinkEntry[] = [
    ...input.criteria.map((criterion) => ({
      materialId: criterion.id,
      materialKind: 'Criterion' as const,
      links: parseAcceptanceLinks(criterion.body),
    })),
    ...input.evidences.map((evidence) => ({
      materialId: evidence.id,
      materialKind: 'Evidence' as const,
      links: parseAcceptanceLinks(evidence.body),
    })),
  ];
  const legacyBridgeDiagnostics = validateLegacyBridgeProperties(
    input.tasksOrgContent,
    input.sourcePath
  ).diagnostics;
  return {
    researchEnabled: input.researchEnabled,
    triggersCrossRepoGate: false,
    researchStateGrantsPass: false,
    requiresResearchEntities: false,
    materialLinks,
    legacyBridgeDiagnostics,
    settlementEligible: legacyBridgeDiagnostics.length === 0,
  };
}
