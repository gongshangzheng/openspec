import { createHash, randomUUID } from 'node:crypto';
import type {
  CriterionScriptExecutionResult,
  CriterionSettlementSummary,
  SavedCriterionScriptEvidence,
} from './org-task-criterion-script.js';
import { summarizeCriterionSettlement } from './org-task-criterion-script.js';
import {
  generateEntrySlug,
  ORG_TASK_EVIDENCES_SECTION,
  type OrgTaskCriterion,
} from './parsers/org-task-criterion.js';
import { OrgDocument } from './parsers/org-structure.js';
import {
  parseOrgTasksDocument,
  type OrgLine,
  type OrgTaskState,
  type OrgTaskStructure,
} from './parsers/org-tasks.js';

export type CriterionHandoffErrorCode =
  | 'forbidden_verdict_override'
  | 'unauthenticated_session'
  | 'unauthorized_role'
  | 'unauthorized_task'
  | 'delivery_writer_cannot_sign_off'
  | 'executor_cannot_sign_off'
  | 'stale_snapshot'
  | 'unauthorized_query'
  | 'invalid_verifier_id'
  | 'invalid_handoff_input'
  | 'invalid_idempotency_key'
  | 'idempotency_conflict'
  | 'invalid_timestamp'
  | 'missing_rejection_reason'
  | 'empty_body'
  | 'task_not_found'
  | 'task_not_verify'
  | 'missing_verify_keyword'
  | 'empty_criteria'
  | 'criterion_not_found'
  | 'criterion_not_in_handoff'
  | 'criterion_not_pending'
  | 'no_active_work';

export class CriterionHandoffError extends Error {
  readonly code: CriterionHandoffErrorCode;

  constructor(code: CriterionHandoffErrorCode, message: string) {
    super(message);
    this.name = 'CriterionHandoffError';
    this.code = code;
  }
}

export const FORBIDDEN_VERDICT_OVERRIDE_KEYS = [
  'attempt',
  'recorder',
  'parent',
  'judgment',
  'check',
  'human',
  'hybrid',
  'criteriaId',
  'subitemId',
  '--attempt',
  '--recorder',
  '--parent',
  '--judgment',
  '--check',
  '--human',
  '--hybrid',
] as const;

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export interface HandoffScriptReviewMaterial {
  readonly scriptPath: string;
  readonly scriptVersion: string;
  readonly inputSha256: string | null;
  readonly evidence: string;
  readonly stderr: string;
  readonly evidenceId: string | null;
  readonly evidenceSlug: string | null;
}

export interface HandoffPendingCriterion {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly body: string;
  readonly verifierKind: 'script_review' | 'intelligence';
  readonly specDigest: string;
  readonly scriptReview: HandoffScriptReviewMaterial | null;
}

export interface HandoffPassedScriptCriterion {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly specDigest: string;
  readonly scriptPath: string;
  readonly scriptVersion: string;
  readonly inputSha256: string | null;
  readonly evidenceId: string | null;
  readonly evidenceSlug: string | null;
}

export interface CriterionHandoff {
  readonly taskId: string;
  readonly snapshotDigest: string;
  readonly queryEntry: string;
  readonly pendingCriteria: readonly HandoffPendingCriterion[];
  readonly passedScriptCriteria: readonly HandoffPassedScriptCriterion[];
  readonly summary: CriterionSettlementSummary;
}

export type BuildCriterionHandoffResult =
  | {
      readonly ok: true;
      readonly handoff: CriterionHandoff;
    }
  | {
      readonly ok: false;
      readonly outcome: 'empty_criteria' | 'failed' | 'execution_blocked' | 'passed';
      readonly summary: CriterionSettlementSummary;
    };

export interface InitialVerifierMessageItem {
  readonly criterionId: string;
  readonly slug: string;
  readonly title: string;
}

export interface InitialVerifierMessage {
  readonly taskId: string;
  readonly snapshotDigest: string;
  readonly queryEntry: string;
  readonly items: readonly InitialVerifierMessageItem[];
  readonly text: string;
}

export interface VerifierQueryAuthorization {
  readonly authenticated: boolean;
  readonly principalId: string;
  readonly authorizedTaskIds: readonly string[];
  readonly tempArtifactDir?: string;
}

export interface QueriedEvidenceMaterial {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly body: string;
}

export interface QueriedCriterionMaterial {
  readonly accessMode: 'read_only';
  readonly tempArtifactDir: string | null;
  readonly taskId: string;
  readonly snapshotDigest: string;
  readonly criterion: {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly body: string;
    readonly verifierKind: 'script_review' | 'intelligence';
  };
  readonly scriptReview: HandoffScriptReviewMaterial | null;
  readonly associatedEvidences: readonly QueriedEvidenceMaterial[];
}

export interface QueuedVerifierWork {
  readonly verifierId: string;
  readonly taskId: string;
  readonly snapshotDigest: string;
  readonly snapshot: CriterionHandoff;
  readonly enqueuedAt: string;
}

export interface VerifierQueueSlot {
  readonly active: QueuedVerifierWork | null;
  readonly queued: readonly QueuedVerifierWork[];
}

export interface VerifierQueueState {
  readonly slots: Readonly<Record<string, VerifierQueueSlot>>;
}

export interface EnqueueVerifierWorkResult {
  readonly state: VerifierQueueState;
  readonly status: 'dispatched' | 'queued' | 'already_queued';
  readonly verifierId: string;
  readonly work: QueuedVerifierWork;
  readonly queuePosition: number;
  readonly preempted: false;
  readonly reassigned: false;
  readonly forked: false;
}

export interface AuthenticatedVerifierSession {
  readonly authenticated: boolean;
  readonly principalId: string;
  readonly role: string;
  readonly sessionId: string;
  readonly deliveryWriterIds: readonly string[];
  readonly authorizedTaskIds: readonly string[];
  readonly currentSnapshotDigest: string;
  readonly isExecutor?: boolean;
}

export type CriterionVerdictDecision = 'accept' | 'reject';
export type CriterionVerdictResultValue = 'pass' | 'fail';

export interface CriterionVerdictRecord {
  readonly id: string;
  readonly slug: string;
  readonly criterionId: string;
  readonly criterionSlug: string;
  readonly result: CriterionVerdictResultValue;
  readonly recorder: string;
  readonly sessionId: string;
  readonly snapshotSha256: string;
  readonly criterionSha256: string;
  readonly scriptVersion: string | null;
  readonly inputSha256: string | null;
  readonly idempotencyKey: string;
  readonly recordedAt: string;
  readonly body: string;
  readonly line: number;
}

export type CriterionResolutionStatus = 'pending' | 'passed' | 'failed';

export interface CriterionResolutionEntry {
  readonly criterionId: string;
  readonly criterionSlug: string;
  readonly status: CriterionResolutionStatus;
  readonly source: 'script' | 'verifier' | null;
  readonly reason: string | null;
  readonly verdictRecordId: string | null;
}

export interface RecordCriterionVerdictInput {
  readonly content: string;
  readonly sourcePath: string;
  readonly handoff: CriterionHandoff;
  readonly criterionSelector: string;
  readonly decision: CriterionVerdictDecision;
  readonly reason?: string;
  readonly session: AuthenticatedVerifierSession;
  readonly idempotencyKey: string;
  readonly recordedAt?: string;
}

export interface RecordCriterionVerdictResult {
  readonly applied: boolean;
  readonly idempotentReplay: boolean;
  readonly outcome: 'criterion_passed' | 'completed' | 'rejected';
  readonly taskId: string;
  readonly taskState: OrgTaskState;
  readonly completed: boolean;
  readonly content: string;
  readonly record: CriterionVerdictRecord;
  readonly resolutions: readonly CriterionResolutionEntry[];
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizeBody(body: string): string {
  return body.replace(/\r\n|\r/g, '\n').trim();
}

function makeLine(text: string, eol: OrgLine['eol']): OrgLine {
  return { text, eol, raw: text + eol };
}

function textToLines(text: string, eol: OrgLine['eol']): OrgLine[] {
  return text.split(/\r?\n/).map((line) => makeLine(line, eol));
}

function linesToContent(lines: readonly OrgLine[]): string {
  return lines.map((line) => line.raw).join('');
}

function trailingBlankLinesCount(
  lines: readonly OrgLine[],
  start: number,
  end: number
): number {
  let count = 0;
  for (let index = end - 1; index >= start && lines[index]?.text.trim() === ''; index -= 1) {
    count += 1;
  }
  return count;
}

function ensureSeparator(lines: OrgLine[], insertAt: number, eol: OrgLine['eol']): void {
  if (insertAt > 0 && insertAt < lines.length && lines[insertAt - 1].text.trim() !== '') {
    lines.splice(insertAt, 0, makeLine('', eol));
  }
}

function replaceLines(
  lines: readonly OrgLine[],
  start: number,
  end: number,
  replacement: readonly OrgLine[]
): OrgLine[] {
  return [...lines.slice(0, start), ...replacement, ...lines.slice(end)];
}

function validateIsoTimestamp(value: string): string {
  if (!ISO_TIMESTAMP_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    throw new CriterionHandoffError(
      'invalid_timestamp',
      `Invalid ISO-8601 timestamp '${value}'.`
    );
  }
  return value;
}

function computeCriterionInputSha256(criterion: OrgTaskCriterion): string | null {
  if (criterion.input === undefined) return null;
  const serialized = JSON.stringify(criterion.input);
  if (typeof serialized !== 'string') {
    throw new CriterionHandoffError(
      'invalid_handoff_input',
      `Criterion '${criterion.slug}' INPUT cannot be serialized.`
    );
  }
  return sha256Hex(serialized);
}

export function computeCriterionSpecDigest(
  criterion: OrgTaskCriterion,
  scriptVersion?: string | null
): string {
  const verifier =
    criterion.verifier.kind === 'script' ? `script:${criterion.verifier.path}` : 'intelligence';
  const inputSha256 = computeCriterionInputSha256(criterion);
  return sha256Hex(
    JSON.stringify({
      body: normalizeBody(criterion.body),
      verifier,
      inputSha256,
      scriptVersion: scriptVersion ?? null,
    })
  );
}

export function computeSubmissionSnapshotDigest(input: {
  readonly taskId: string;
  readonly criteria: readonly OrgTaskCriterion[];
  readonly scriptResults: readonly CriterionScriptExecutionResult[];
}): string {
  const scriptById = new Map(input.scriptResults.map((result) => [result.criterionId, result]));
  const normalizedCriteria = [...input.criteria]
    .map((criterion) => {
      const result = scriptById.get(criterion.id);
      const scriptVersion = result ? result.scriptVersion : null;
      return {
        id: criterion.id,
        specDigest: computeCriterionSpecDigest(criterion, scriptVersion),
        scriptKind: result?.kind ?? null,
        scriptVerdict: result?.kind === 'verdict' ? result.verdict : null,
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id));
  return sha256Hex(JSON.stringify({ taskId: input.taskId, criteria: normalizedCriteria }));
}

export function assertNoForbiddenVerdictOverrides(raw: object): void {
  const record = raw as Record<string, unknown>;
  for (const key of FORBIDDEN_VERDICT_OVERRIDE_KEYS) {
    if (Object.hasOwn(record, key) && record[key] !== undefined) {
      throw new CriterionHandoffError(
        'forbidden_verdict_override',
        `Forbidden verdict override field '${key}' is not accepted; authenticated sessions bind recorder identity and snapshot.`
      );
    }
  }
}

export function buildCriterionHandoff(input: {
  readonly taskId: string;
  readonly criteria: readonly OrgTaskCriterion[];
  readonly scriptResults: readonly CriterionScriptExecutionResult[];
  readonly savedEvidences?: readonly SavedCriterionScriptEvidence[];
}): BuildCriterionHandoffResult {
  const summary = summarizeCriterionSettlement(input.criteria, input.scriptResults);
  if (summary.outcome !== 'awaiting_judgment') {
    return {
      ok: false,
      outcome: summary.outcome,
      summary,
    };
  }

  const criteriaById = new Map(input.criteria.map((criterion) => [criterion.id, criterion]));
  const scriptById = new Map(input.scriptResults.map((result) => [result.criterionId, result]));
  const evidenceByCriterionId = new Map<string, SavedCriterionScriptEvidence>();

  for (const saved of input.savedEvidences ?? []) {
    const criterion = criteriaById.get(saved.criterionId);
    if (!criterion || criterion.verifier.kind !== 'script') {
      throw new CriterionHandoffError(
        'invalid_handoff_input',
        `Saved script evidence references invalid Criterion '${saved.criterionId}'.`
      );
    }
    const result = scriptById.get(saved.criterionId);
    if (
      !result ||
      result.kind !== 'verdict' ||
      result.verdict !== saved.verdict ||
      result.scriptVersion !== saved.scriptVersion ||
      result.inputSha256 !== saved.inputSha256
    ) {
      throw new CriterionHandoffError(
        'invalid_handoff_input',
        `Saved script evidence for Criterion '${criterion.slug}' does not match script execution result.`
      );
    }
    if (evidenceByCriterionId.has(saved.criterionId)) {
      throw new CriterionHandoffError(
        'invalid_handoff_input',
        `Duplicate saved script evidence for Criterion '${criterion.slug}'.`
      );
    }
    evidenceByCriterionId.set(saved.criterionId, saved);
  }

  const passedScriptCriteria: HandoffPassedScriptCriterion[] = [];
  for (const criterionId of summary.passedCriterionIds) {
    const criterion = criteriaById.get(criterionId);
    const result = scriptById.get(criterionId);
    if (!criterion || !result || result.kind !== 'verdict' || result.verdict !== 'pass') {
      throw new CriterionHandoffError(
        'invalid_handoff_input',
        `Passed Criterion '${criterionId}' is missing its script pass result.`
      );
    }
    const saved = evidenceByCriterionId.get(criterionId);
    passedScriptCriteria.push({
      id: criterion.id,
      slug: criterion.slug,
      title: criterion.title,
      specDigest: computeCriterionSpecDigest(criterion, result.scriptVersion),
      scriptPath: result.scriptPath,
      scriptVersion: result.scriptVersion,
      inputSha256: result.inputSha256,
      evidenceId: saved?.evidenceId ?? null,
      evidenceSlug: saved?.evidenceSlug ?? null,
    });
  }

  const seenPendingIds = new Set<string>();
  const pendingCriteria: HandoffPendingCriterion[] = [];
  for (const criterionId of summary.pendingJudgmentCriterionIds) {
    if (seenPendingIds.has(criterionId)) continue;
    seenPendingIds.add(criterionId);
    const criterion = criteriaById.get(criterionId);
    if (!criterion) {
      throw new CriterionHandoffError(
        'invalid_handoff_input',
        `Pending Criterion '${criterionId}' does not exist in Task criteria.`
      );
    }
    if (criterion.verifier.kind === 'intelligence') {
      pendingCriteria.push({
        id: criterion.id,
        slug: criterion.slug,
        title: criterion.title,
        body: criterion.body,
        verifierKind: 'intelligence',
        specDigest: computeCriterionSpecDigest(criterion, null),
        scriptReview: null,
      });
      continue;
    }
    const result = scriptById.get(criterionId);
    if (!result || result.kind !== 'verdict' || result.verdict !== 'review') {
      throw new CriterionHandoffError(
        'invalid_handoff_input',
        `Script Criterion '${criterion.slug}' in pending handoff lacks a review verdict.`
      );
    }
    const saved = evidenceByCriterionId.get(criterionId);
    pendingCriteria.push({
      id: criterion.id,
      slug: criterion.slug,
      title: criterion.title,
      body: criterion.body,
      verifierKind: 'script_review',
      specDigest: computeCriterionSpecDigest(criterion, result.scriptVersion),
      scriptReview: {
        scriptPath: result.scriptPath,
        scriptVersion: result.scriptVersion,
        inputSha256: result.inputSha256,
        evidence: result.evidence,
        stderr: result.stderr,
        evidenceId: saved?.evidenceId ?? null,
        evidenceSlug: saved?.evidenceSlug ?? null,
      },
    });
  }

  const snapshotDigest = computeSubmissionSnapshotDigest({
    taskId: input.taskId,
    criteria: input.criteria,
    scriptResults: input.scriptResults,
  });

  return {
    ok: true,
    handoff: {
      taskId: input.taskId,
      snapshotDigest,
      queryEntry: `task show id:${input.taskId} --criterion <id>`,
      pendingCriteria,
      passedScriptCriteria,
      summary,
    },
  };
}

export function buildInitialVerifierMessage(handoff: CriterionHandoff): InitialVerifierMessage {
  const items: InitialVerifierMessageItem[] = handoff.pendingCriteria.map((criterion) => ({
    criterionId: criterion.id,
    slug: criterion.slug,
    title: criterion.title,
  }));
  const lines = [
    `Verification handoff for task ${handoff.taskId}`,
    `Query entry: ${handoff.queryEntry}`,
    ...items.map((item) => `- ${item.title} (${item.criterionId})`),
  ];
  return {
    taskId: handoff.taskId,
    snapshotDigest: handoff.snapshotDigest,
    queryEntry: handoff.queryEntry,
    items,
    text: lines.join('\n'),
  };
}

function findTask(content: string, sourcePath: string, taskId: string): {
  doc: ReturnType<typeof parseOrgTasksDocument>;
  target: OrgTaskStructure;
} {
  const doc = parseOrgTasksDocument(content, sourcePath);
  const target = doc.tasks.find(({ task }) => task.id === taskId);
  if (!target) {
    throw new CriterionHandoffError(
      'task_not_found',
      `Task '${taskId}' does not exist in ${sourcePath}.`
    );
  }
  return { doc, target };
}

function assertQueryAuthorized(
  authorization: VerifierQueryAuthorization,
  taskId: string
): void {
  if (authorization.authenticated !== true || authorization.principalId.trim() === '') {
    throw new CriterionHandoffError(
      'unauthorized_query',
      'Querying verification materials requires an authenticated verifier principal.'
    );
  }
  if (!authorization.authorizedTaskIds.includes(taskId)) {
    throw new CriterionHandoffError(
      'unauthorized_query',
      `Principal '${authorization.principalId}' is not authorized to query task '${taskId}'.`
    );
  }
}

export function queryHandoffCriterionMaterial(input: {
  readonly handoff: CriterionHandoff;
  readonly content: string;
  readonly sourcePath: string;
  readonly criterionId: string;
  readonly authorization: VerifierQueryAuthorization;
}): QueriedCriterionMaterial {
  assertQueryAuthorized(input.authorization, input.handoff.taskId);
  const pending = input.handoff.pendingCriteria.find(
    (entry) => entry.id === input.criterionId || entry.slug === input.criterionId
  );
  if (!pending) {
    throw new CriterionHandoffError(
      'criterion_not_in_handoff',
      `Criterion '${input.criterionId}' is not a pending judgment item in this handoff.`
    );
  }

  const { target } = findTask(input.content, input.sourcePath, input.handoff.taskId);
  const associatedEvidences: QueriedEvidenceMaterial[] = [];
  const linkedEvidenceId = pending.scriptReview?.evidenceId ?? null;
  if (linkedEvidenceId !== null) {
    const matched = target.task.evidenceEntries.find((entry) => entry.id === linkedEvidenceId);
    if (matched) {
      associatedEvidences.push({
        id: matched.id,
        slug: matched.slug,
        title: matched.title,
        body: matched.body,
      });
    }
  }

  return {
    accessMode: 'read_only',
    tempArtifactDir: input.authorization.tempArtifactDir ?? null,
    taskId: input.handoff.taskId,
    snapshotDigest: input.handoff.snapshotDigest,
    criterion: {
      id: pending.id,
      slug: pending.slug,
      title: pending.title,
      body: pending.body,
      verifierKind: pending.verifierKind,
    },
    scriptReview: pending.scriptReview ? { ...pending.scriptReview } : null,
    associatedEvidences,
  };
}

export function queryAuthorizedTaskMaterials(input: {
  readonly taskId: string;
  readonly content: string;
  readonly sourcePath: string;
  readonly authorization: VerifierQueryAuthorization;
}): readonly QueriedEvidenceMaterial[] {
  assertQueryAuthorized(input.authorization, input.taskId);
  const { target } = findTask(input.content, input.sourcePath, input.taskId);
  return target.task.evidenceEntries.map((entry) => ({
    id: entry.id,
    slug: entry.slug,
    title: entry.title,
    body: entry.body,
  }));
}

export function createVerifierQueueState(): VerifierQueueState {
  return { slots: {} };
}

export function enqueueHandoffForVerifier(
  state: VerifierQueueState,
  input: {
    readonly verifierId: string;
    readonly handoff: CriterionHandoff;
    readonly enqueuedAt?: string;
  }
): EnqueueVerifierWorkResult {
  const verifierId = input.verifierId.trim();
  if (verifierId === '') {
    throw new CriterionHandoffError(
      'invalid_verifier_id',
      'Target verifier ID must be non-empty.'
    );
  }
  const enqueuedAt = validateIsoTimestamp(input.enqueuedAt ?? new Date().toISOString());
  const existingSlot: VerifierQueueSlot = state.slots[verifierId] ?? {
    active: null,
    queued: [],
  };

  const matchesWork = (work: QueuedVerifierWork) =>
    work.taskId === input.handoff.taskId &&
    work.snapshotDigest === input.handoff.snapshotDigest;

  if (existingSlot.active && matchesWork(existingSlot.active)) {
    return {
      state,
      status: 'already_queued',
      verifierId,
      work: existingSlot.active,
      queuePosition: 0,
      preempted: false,
      reassigned: false,
      forked: false,
    };
  }
  const queuedIndex = existingSlot.queued.findIndex(matchesWork);
  if (queuedIndex !== -1) {
    return {
      state,
      status: 'already_queued',
      verifierId,
      work: existingSlot.queued[queuedIndex],
      queuePosition: queuedIndex + 1,
      preempted: false,
      reassigned: false,
      forked: false,
    };
  }

  const work: QueuedVerifierWork = {
    verifierId,
    taskId: input.handoff.taskId,
    snapshotDigest: input.handoff.snapshotDigest,
    snapshot: input.handoff,
    enqueuedAt,
  };

  if (existingSlot.active === null) {
    const nextSlot: VerifierQueueSlot = {
      active: work,
      queued: existingSlot.queued,
    };
    return {
      state: { slots: { ...state.slots, [verifierId]: nextSlot } },
      status: 'dispatched',
      verifierId,
      work,
      queuePosition: 0,
      preempted: false,
      reassigned: false,
      forked: false,
    };
  }

  const nextQueued = [...existingSlot.queued, work];
  const nextSlot: VerifierQueueSlot = {
    active: existingSlot.active,
    queued: nextQueued,
  };
  return {
    state: { slots: { ...state.slots, [verifierId]: nextSlot } },
    status: 'queued',
    verifierId,
    work,
    queuePosition: nextQueued.length,
    preempted: false,
    reassigned: false,
    forked: false,
  };
}

export function completeActiveVerifierWork(
  state: VerifierQueueState,
  input: {
    readonly verifierId: string;
    readonly taskId: string;
    readonly snapshotDigest: string;
  }
): { readonly state: VerifierQueueState; readonly nextActive: QueuedVerifierWork | null } {
  const verifierId = input.verifierId.trim();
  const slot = state.slots[verifierId];
  if (
    !slot?.active ||
    slot.active.taskId !== input.taskId ||
    slot.active.snapshotDigest !== input.snapshotDigest
  ) {
    throw new CriterionHandoffError(
      'no_active_work',
      `Verifier '${verifierId}' has no matching active work for task '${input.taskId}'.`
    );
  }
  const [nextActive, ...remaining] = slot.queued;
  const nextSlot: VerifierQueueSlot = {
    active: nextActive ?? null,
    queued: remaining,
  };
  return {
    state: { slots: { ...state.slots, [verifierId]: nextSlot } },
    nextActive: nextActive ?? null,
  };
}

export function validateAuthenticatedVerifierSession(
  session: AuthenticatedVerifierSession,
  input: {
    readonly taskId: string;
    readonly taskDriver?: string;
    readonly snapshotDigest: string;
  }
): string {
  if (
    session.authenticated !== true ||
    session.principalId.trim() === '' ||
    session.sessionId.trim() === ''
  ) {
    throw new CriterionHandoffError(
      'unauthenticated_session',
      'Recording a Criterion verdict requires an authenticated session with principal and session IDs.'
    );
  }
  const principalId = session.principalId.trim();
  if (session.role !== 'verifier') {
    throw new CriterionHandoffError(
      'unauthorized_role',
      `Session principal '${principalId}' has role '${session.role}', expected 'verifier'.`
    );
  }
  if (!session.authorizedTaskIds.includes(input.taskId)) {
    throw new CriterionHandoffError(
      'unauthorized_task',
      `Session principal '${principalId}' is not authorized to sign off task '${input.taskId}'.`
    );
  }
  if (session.currentSnapshotDigest !== input.snapshotDigest) {
    throw new CriterionHandoffError(
      'stale_snapshot',
      `Session snapshot does not match current handoff snapshot for task '${input.taskId}'.`
    );
  }
  if (session.isExecutor === true) {
    throw new CriterionHandoffError(
      'executor_cannot_sign_off',
      `Executor principal '${principalId}' cannot sign off task '${input.taskId}'.`
    );
  }
  const writerIds = new Set(session.deliveryWriterIds.map((id) => id.trim()));
  const taskDriver = input.taskDriver?.trim();
  if (writerIds.has(principalId) || (taskDriver !== undefined && taskDriver !== '' && taskDriver === principalId)) {
    throw new CriterionHandoffError(
      'delivery_writer_cannot_sign_off',
      `Principal '${principalId}' wrote the delivery for task '${input.taskId}' and cannot sign off.`
    );
  }
  return principalId;
}

export function parseCriterionVerdictRecords(
  evidenceSectionBody: string | undefined,
  baseLineOffset = 0
): CriterionVerdictRecord[] {
  if (!evidenceSectionBody) return [];

  const doc = new OrgDocument(evidenceSectionBody);
  const records: CriterionVerdictRecord[] = [];

  for (const heading of doc.roots) {
    const directEnd = heading.children[0]?.index ?? heading.end;
    let cursor = heading.index + 1;
    while (cursor < directEnd && /^\s*$/.test(doc.lines[cursor])) {
      cursor += 1;
    }
    if (cursor >= directEnd || !/^\s*:PROPERTIES:\s*$/i.test(doc.visible[cursor])) {
      continue;
    }
    cursor += 1;
    const properties = new Map<string, string>();
    let closed = false;
    while (cursor < directEnd) {
      if (/^\s*:END:\s*$/i.test(doc.visible[cursor])) {
        closed = true;
        cursor += 1;
        break;
      }
      const match = /^\s*:([\w_-]+):[ \t]*(.*)$/.exec(doc.visible[cursor]);
      if (match) {
        properties.set(match[1].toUpperCase(), match[2].trim());
      }
      cursor += 1;
    }
    if (!closed) continue;

    const id = properties.get('ID') ?? '';
    const slug = properties.get('SLUG') ?? '';
    const criterionId = properties.get('VERDICT_CRITERION_ID') ?? '';
    const criterionSlug = properties.get('VERDICT_CRITERION_SLUG') ?? '';
    const rawResult = properties.get('VERDICT_RESULT') ?? '';
    const recorder = properties.get('VERDICT_RECORDER') ?? '';
    const sessionId = properties.get('VERDICT_SESSION_ID') ?? '';
    const snapshotSha256 = properties.get('VERDICT_SNAPSHOT_SHA256') ?? '';
    const criterionSha256 = properties.get('VERDICT_CRITERION_SHA256') ?? '';
    const idempotencyKey = properties.get('VERDICT_IDEMPOTENCY_KEY') ?? '';
    const recordedAt = properties.get('RECORDED_AT') ?? '';
    const body = doc.lines.slice(cursor, heading.end).join('\n').trim();

    if (
      !id ||
      !slug ||
      !criterionId ||
      !criterionSlug ||
      (rawResult !== 'pass' && rawResult !== 'fail') ||
      !recorder ||
      !sessionId ||
      !SHA256_HEX_PATTERN.test(snapshotSha256) ||
      !SHA256_HEX_PATTERN.test(criterionSha256) ||
      !idempotencyKey ||
      !ISO_TIMESTAMP_PATTERN.test(recordedAt) ||
      !body
    ) {
      continue;
    }

    const scriptVersion = properties.get('VERDICT_SCRIPT_VERSION') ?? null;
    const inputSha256 = properties.get('VERDICT_INPUT_SHA256') ?? null;

    records.push({
      id,
      slug,
      criterionId,
      criterionSlug,
      result: rawResult,
      recorder,
      sessionId,
      snapshotSha256,
      criterionSha256,
      scriptVersion,
      inputSha256,
      idempotencyKey,
      recordedAt,
      body,
      line: baseLineOffset + heading.index + 1,
    });
  }

  return records;
}

export function getCriterionAuditHistory(
  content: string,
  sourcePath: string,
  taskId: string,
  criterionSelector?: string
): readonly CriterionVerdictRecord[] {
  const { target } = findTask(content, sourcePath, taskId);
  const all = parseCriterionVerdictRecords(target.task.evidence);
  if (criterionSelector === undefined) return all;
  return all.filter(
    (record) =>
      record.criterionId === criterionSelector || record.criterionSlug === criterionSelector
  );
}

function buildCriterionResolutions(
  handoff: CriterionHandoff,
  records: readonly CriterionVerdictRecord[]
): readonly CriterionResolutionEntry[] {
  const passedScriptById = new Map(handoff.passedScriptCriteria.map((entry) => [entry.id, entry]));
  const pendingById = new Map(handoff.pendingCriteria.map((entry) => [entry.id, entry]));
  const entries: CriterionResolutionEntry[] = [];

  for (const passed of passedScriptById.values()) {
    entries.push({
      criterionId: passed.id,
      criterionSlug: passed.slug,
      status: 'passed',
      source: 'script',
      reason: null,
      verdictRecordId: null,
    });
  }

  for (const pending of pendingById.values()) {
    let latest: CriterionVerdictRecord | null = null;
    for (const record of records) {
      if (
        record.criterionId === pending.id &&
        record.snapshotSha256 === handoff.snapshotDigest &&
        record.criterionSha256 === pending.specDigest
      ) {
        latest = record;
      }
    }
    if (!latest) {
      entries.push({
        criterionId: pending.id,
        criterionSlug: pending.slug,
        status: 'pending',
        source: null,
        reason: null,
        verdictRecordId: null,
      });
    } else if (latest.result === 'pass') {
      entries.push({
        criterionId: pending.id,
        criterionSlug: pending.slug,
        status: 'passed',
        source: 'verifier',
        reason: latest.body,
        verdictRecordId: latest.id,
      });
    } else {
      entries.push({
        criterionId: pending.id,
        criterionSlug: pending.slug,
        status: 'failed',
        source: 'verifier',
        reason: latest.body,
        verdictRecordId: latest.id,
      });
    }
  }

  return entries;
}

function setTaskHeadingStateLine(line: OrgLine, nextState: OrgTaskState): OrgLine {
  const updated = line.text.replace(
    /^(\*+[ \t]+)(?:TODO|DOING|VERIFY|WAITING|DONE|CANCELLED|ABORTED)([ \t]+)/,
    `$1${nextState}$2`
  );
  return makeLine(updated, line.eol);
}

function insertEvidenceAtTaskEnd(
  task: OrgTaskStructure,
  doc: ReturnType<typeof parseOrgTasksDocument>
): number {
  const existingCriteria = task.sections.find((section) => section.kind === 'criteria');
  if (existingCriteria) {
    return (
      existingCriteria.endLine -
      trailingBlankLinesCount(doc.lines, existingCriteria.contentStartLine, existingCriteria.endLine)
    );
  }
  const directChildHeadings = task.subheadings.filter((heading) => heading.level === task.level + 1);
  const firstSection = task.sections[0];
  const firstHeading = directChildHeadings[0];
  if (firstSection) {
    return firstHeading === undefined
      ? firstSection.startLine
      : Math.min(firstSection.startLine, firstHeading.line - 1);
  }
  if (firstHeading) return firstHeading.line - 1;
  return task.endLine - trailingBlankLinesCount(doc.lines, task.startLine, task.endLine);
}

function verdictEntryLines(input: {
  readonly level: number;
  readonly eol: OrgLine['eol'];
  readonly record: Omit<CriterionVerdictRecord, 'line'>;
}): OrgLine[] {
  const tag = input.record.result === 'pass' ? 'PASS' : 'FAIL';
  const verb = input.record.result === 'pass' ? 'accepted' : 'rejected';
  const lines = [
    makeLine(
      `${'*'.repeat(input.level)} [${tag}] ${input.record.recordedAt} Criterion ${input.record.criterionSlug} ${verb}`,
      input.eol
    ),
    makeLine(':PROPERTIES:', input.eol),
    makeLine(`:ID: ${input.record.id}`, input.eol),
    makeLine(`:SLUG: ${input.record.slug}`, input.eol),
    makeLine(`:VERDICT_CRITERION_ID: ${input.record.criterionId}`, input.eol),
    makeLine(`:VERDICT_CRITERION_SLUG: ${input.record.criterionSlug}`, input.eol),
    makeLine(`:VERDICT_RESULT: ${input.record.result}`, input.eol),
    makeLine(`:VERDICT_RECORDER: ${input.record.recorder}`, input.eol),
    makeLine(`:VERDICT_SESSION_ID: ${input.record.sessionId}`, input.eol),
    makeLine(`:VERDICT_SNAPSHOT_SHA256: ${input.record.snapshotSha256}`, input.eol),
    makeLine(`:VERDICT_CRITERION_SHA256: ${input.record.criterionSha256}`, input.eol),
    ...(input.record.scriptVersion !== null
      ? [makeLine(`:VERDICT_SCRIPT_VERSION: ${input.record.scriptVersion}`, input.eol)]
      : []),
    ...(input.record.inputSha256 !== null
      ? [makeLine(`:VERDICT_INPUT_SHA256: ${input.record.inputSha256}`, input.eol)]
      : []),
    makeLine(`:VERDICT_IDEMPOTENCY_KEY: ${input.record.idempotencyKey}`, input.eol),
    makeLine(`:RECORDED_AT: ${input.record.recordedAt}`, input.eol),
    makeLine(':END:', input.eol),
    ...textToLines(input.record.body, input.eol),
  ];
  return lines;
}

export function recordCriterionVerdict(
  input: RecordCriterionVerdictInput
): RecordCriterionVerdictResult {
  assertNoForbiddenVerdictOverrides(input);

  const { doc, target } = findTask(input.content, input.sourcePath, input.handoff.taskId);
  if (!doc.todoDeclaration?.includesVerify) {
    throw new CriterionHandoffError(
      'missing_verify_keyword',
      `Document '${input.sourcePath}' must declare VERIFY in #+TODO before recording Criterion verdicts.`
    );
  }
  if (target.task.criteriaEntries.length === 0) {
    throw new CriterionHandoffError(
      'empty_criteria',
      `Task '${target.task.id}' has no Criteria and cannot accept or reject verdicts.`
    );
  }

  const recorder = validateAuthenticatedVerifierSession(input.session, {
    taskId: target.task.id,
    taskDriver: target.task.driver,
    snapshotDigest: input.handoff.snapshotDigest,
  });

  const idempotencyKey = input.idempotencyKey.trim();
  if (idempotencyKey === '') {
    throw new CriterionHandoffError(
      'invalid_idempotency_key',
      'Verdict idempotencyKey must be non-empty.'
    );
  }

  const pending = input.handoff.pendingCriteria.find(
    (entry) => entry.id === input.criterionSelector || entry.slug === input.criterionSelector
  );
  if (!pending) {
    const passed = input.handoff.passedScriptCriteria.find(
      (entry) => entry.id === input.criterionSelector || entry.slug === input.criterionSelector
    );
    if (passed) {
      throw new CriterionHandoffError(
        'criterion_not_pending',
        `Criterion '${input.criterionSelector}' was already settled by script pass and is not pending judgment.`
      );
    }
    throw new CriterionHandoffError(
      'criterion_not_found',
      `Criterion '${input.criterionSelector}' does not exist in handoff for task '${target.task.id}'.`
    );
  }

  const resultValue: CriterionVerdictResultValue = input.decision === 'accept' ? 'pass' : 'fail';
  const trimmedReason = input.reason?.trim() ?? '';
  if (input.decision === 'reject' && trimmedReason === '') {
    throw new CriterionHandoffError(
      'missing_rejection_reason',
      `Rejecting Criterion '${pending.slug}' requires a non-empty reason.`
    );
  }
  const body =
    trimmedReason !== ''
      ? trimmedReason
      : `Accepted Criterion '${pending.slug}' via authenticated verifier session.`;

  const existingRecords = parseCriterionVerdictRecords(target.task.evidence);
  const priorSameKey = existingRecords.find((record) => record.idempotencyKey === idempotencyKey);
  if (priorSameKey) {
    if (
      priorSameKey.criterionId !== pending.id ||
      priorSameKey.result !== resultValue ||
      priorSameKey.body !== body ||
      priorSameKey.recorder !== recorder ||
      priorSameKey.snapshotSha256 !== input.handoff.snapshotDigest
    ) {
      throw new CriterionHandoffError(
        'idempotency_conflict',
        `Idempotency key '${idempotencyKey}' was already used with a different verdict payload.`
      );
    }
    const resolutions = buildCriterionResolutions(input.handoff, existingRecords);
    const allPassed = resolutions.every((entry) => entry.status === 'passed');
    const outcome =
      priorSameKey.result === 'fail'
        ? 'rejected'
        : allPassed
          ? 'completed'
          : 'criterion_passed';
    return {
      applied: false,
      idempotentReplay: true,
      outcome,
      taskId: target.task.id,
      taskState: target.task.state,
      completed: target.task.state === 'DONE',
      content: input.content,
      record: priorSameKey,
      resolutions,
    };
  }

  if (target.task.state !== 'VERIFY') {
    throw new CriterionHandoffError(
      'task_not_verify',
      `Task '${target.task.id}' is ${target.task.state}; verdicts require VERIFY state.`
    );
  }

  const recordedAt = validateIsoTimestamp(input.recordedAt ?? new Date().toISOString());
  const existingSlugs = new Set(target.task.evidenceEntries.map((entry) => entry.slug));
  const titleSlugBase = `verdict-${pending.slug}-${resultValue}`;
  const slug = generateEntrySlug(titleSlugBase, existingSlugs);
  const id = randomUUID();
  const scriptVersion = pending.scriptReview?.scriptVersion ?? null;
  const inputSha256 = pending.scriptReview?.inputSha256 ?? null;

  const newRecord: Omit<CriterionVerdictRecord, 'line'> = {
    id,
    slug,
    criterionId: pending.id,
    criterionSlug: pending.slug,
    result: resultValue,
    recorder,
    sessionId: input.session.sessionId.trim(),
    snapshotSha256: input.handoff.snapshotDigest,
    criterionSha256: pending.specDigest,
    scriptVersion,
    inputSha256,
    idempotencyKey,
    recordedAt,
    body,
  };

  const section = target.sections.find((entry) => entry.kind === 'evidence');
  let lines: OrgLine[];
  if (section) {
    const insertAt =
      section.endLine - trailingBlankLinesCount(doc.lines, section.contentStartLine, section.endLine);
    const inserted = verdictEntryLines({
      level: section.level + 1,
      eol: doc.eol,
      record: newRecord,
    });
    lines = replaceLines(doc.lines, insertAt, insertAt, inserted);
    if (trailingBlankLinesCount(doc.lines, section.contentStartLine, section.endLine) === 0) {
      ensureSeparator(lines, insertAt + inserted.length, doc.eol);
    }
  } else {
    const insertAt = insertEvidenceAtTaskEnd(target, doc);
    const boundary = doc.lines[insertAt - 1]?.eol === '' ? [makeLine('', '\n')] : [];
    const inserted = [
      makeLine(`${'*'.repeat(target.level + 1)} ${ORG_TASK_EVIDENCES_SECTION}`, doc.eol),
      ...verdictEntryLines({
        level: target.level + 2,
        eol: doc.eol,
        record: newRecord,
      }),
    ];
    lines = replaceLines(doc.lines, insertAt, insertAt, [...boundary, ...inserted]);
    ensureSeparator(lines, insertAt + inserted.length, doc.eol);
  }

  const nextRecords = [...existingRecords, { ...newRecord, line: 0 }];
  const resolutions = buildCriterionResolutions(input.handoff, nextRecords);
  const allPassed =
    resolutions.length > 0 && resolutions.every((entry) => entry.status === 'passed');

  const nextTaskState: OrgTaskState =
    resultValue === 'fail' ? 'DOING' : allPassed ? 'DONE' : 'VERIFY';
  lines[target.headingLine] = setTaskHeadingStateLine(
    lines[target.headingLine],
    nextTaskState
  );

  const nextContent = linesToContent(lines);
  const reparsed = parseOrgTasksDocument(nextContent, input.sourcePath);
  const reparsedTarget = reparsed.tasks.find(({ task }) => task.id === target.task.id)!;
  const persistedRecord = parseCriterionVerdictRecords(reparsedTarget.task.evidence).find(
    (record) => record.id === id
  );
  if (!persistedRecord) {
    throw new CriterionHandoffError(
      'empty_body',
      `Failed to verify persisted verdict record '${id}'.`
    );
  }

  return {
    applied: true,
    idempotentReplay: false,
    outcome:
      resultValue === 'fail' ? 'rejected' : allPassed ? 'completed' : 'criterion_passed',
    taskId: target.task.id,
    taskState: nextTaskState,
    completed: nextTaskState === 'DONE',
    content: nextContent,
    record: persistedRecord,
    resolutions,
  };
}
