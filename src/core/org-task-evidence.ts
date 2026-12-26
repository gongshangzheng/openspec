import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { OrgDocument } from './parsers/org-structure.js';
import type { OrgTask, OrgTasksDocument } from './parsers/org-tasks.js';
import {
  evaluateOrgTaskExecution,
  type OrgTaskDeliveryReason,
  type OrgTaskEntryBlocker,
  type OrgTaskExecutionGraph,
  type OrgTaskExecutionRole,
  type OrgTaskSubtreeSummary,
} from './org-task-execution.js';
import type {
  PersistedOrgTaskEvidenceSummary,
  PersistedOrgTaskGraph,
} from './org-task-graph-store.js';
import type { StoreDiagnostic } from './store/errors.js';

export const ORG_TASK_WRITABLE_EVIDENCE_RESULTS = [
  'pass',
  'fail',
  'partial',
  'blocked',
] as const;

export const ORG_TASK_EVIDENCE_RESULTS = [
  ...ORG_TASK_WRITABLE_EVIDENCE_RESULTS,
  'reopened',
] as const;

export type OrgTaskWritableEvidenceResult =
  (typeof ORG_TASK_WRITABLE_EVIDENCE_RESULTS)[number];
export type OrgTaskEvidenceResult = (typeof ORG_TASK_EVIDENCE_RESULTS)[number];

export const ORG_TASK_EVIDENCE_REPORT_MAX_CHARS = 2048;

export type OrgTaskEvidenceReportErrorCode =
  | 'report_file_missing'
  | 'report_file_unreadable'
  | 'report_file_empty';

export class OrgTaskEvidenceReportError extends Error {
  readonly diagnostic: StoreDiagnostic;

  constructor(
    message: string,
    code: OrgTaskEvidenceReportErrorCode,
    options: { target?: string; fix?: string } = {}
  ) {
    super(message);
    this.name = 'OrgTaskEvidenceReportError';
    this.diagnostic = {
      severity: 'error',
      code,
      message,
      ...options,
    };
  }
}

export interface OrgTaskEvidenceReportBody {
  body: string;
  absolutePath: string;
  byteLength: number;
  lineCount: number;
  truncated: boolean;
}

export function isOrgTaskEvidenceReportError(
  error: unknown
): error is OrgTaskEvidenceReportError {
  return error instanceof OrgTaskEvidenceReportError;
}

/**
 * Counts logical lines independently of the newline convention so that the same
 * text serialized with LF or CRLF reports the same line count. A trailing
 * newline terminates the last line instead of adding an empty one.
 */
export function countOrgTaskEvidenceReportLines(content: string): number {
  const normalized = content.replace(/\r\n|\r/g, '\n');
  if (normalized.length === 0) return 0;
  const lines = normalized.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

/**
 * Reads a report file as UTF-8 and composes the evidence body. Short reports are
 * used verbatim; long reports are truncated on a code point boundary (never
 * splitting a surrogate pair) and get a traceable `Report:` reference line.
 */
export function composeOrgTaskEvidenceReportBody(reportPath: string): OrgTaskEvidenceReportBody {
  const absolutePath = path.resolve(reportPath);
  let buffer: Buffer;
  try {
    buffer = readFileSync(absolutePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new OrgTaskEvidenceReportError(
        `Report file does not exist: ${absolutePath}`,
        'report_file_missing',
        { target: absolutePath, fix: 'Pass --report-file with an existing file path.' }
      );
    }
    throw new OrgTaskEvidenceReportError(
      `Report file is not readable: ${absolutePath}`,
      'report_file_unreadable',
      { target: absolutePath, fix: 'Check that the report file is a readable regular file.' }
    );
  }

  const byteLength = buffer.byteLength;
  if (byteLength === 0) {
    throw new OrgTaskEvidenceReportError(
      `Report file is empty: ${absolutePath}`,
      'report_file_empty',
      { target: absolutePath, fix: 'Write the report content before passing --report-file.' }
    );
  }

  const content = buffer.toString('utf8');
  const lineCount = countOrgTaskEvidenceReportLines(content);
  const characters = Array.from(content);
  const truncated = characters.length > ORG_TASK_EVIDENCE_REPORT_MAX_CHARS;
  const body = truncated
    ? `${characters.slice(0, ORG_TASK_EVIDENCE_REPORT_MAX_CHARS).join('')}\nReport: ${absolutePath} (${byteLength} bytes, ${lineCount} lines)`
    : content;

  return {
    body,
    absolutePath,
    byteLength,
    lineCount,
    truncated,
  };
}

export interface OrgTaskEvidenceRecord {
  result: OrgTaskEvidenceResult;
  criteriaSha256: string;
  recordedAt?: string;
  heading: string;
  summary: string;
  body: string;
  line: number;
  matchesCurrentCriteria: boolean;
  stage?: OrgTaskGateStage;
  recorder?: string;
  verificationMode?: 'manual';
}

export type OrgTaskEvidenceStatus =
  | 'missing_criteria'
  | 'missing_evidence'
  | 'stale_evidence'
  | 'latest_not_pass'
  | 'verified_pass';

export interface OrgTaskEvidenceEvaluation {
  taskId: string;
  state: OrgTask['state'];
  line: number;
  criteriaSha256: string | null;
  status: OrgTaskEvidenceStatus;
  records: OrgTaskEvidenceRecord[];
  latestMatchingRecord?: OrgTaskEvidenceRecord;
  latestPassRecord?: OrgTaskEvidenceRecord;
  validPass: boolean;
}

export type OrgTaskReadinessIssueCode =
  | 'empty_tasks'
  | 'incomplete_task'
  | 'missing_criteria'
  | 'missing_evidence'
  | 'stale_evidence'
  | 'latest_evidence_not_pass'
  | 'unsatisfied_dependency'
  | 'unfinished_children'
  | 'invalid_cancellation';

export interface OrgTaskReadinessIssue {
  code: OrgTaskReadinessIssueCode;
  taskId?: string;
  line?: number;
  message: string;
  dependencies?: string[];
  currentCriteriaSha256?: string | null;
  latestPassCriteriaSha256?: string;
  latestResult?: OrgTaskEvidenceResult;
}

export interface OrgTaskParentReadinessEntry {
  taskId: string;
  position?: string;
  state: OrgTask['state'];
  line: number;
  dependencies: string[];
  unsatisfiedDependencies: string[];
  childIds: string[];
  undeliveredChildIds: string[];
  delivered: boolean;
  closed: boolean;
  reason: OrgTaskDeliveryReason;
  summary: OrgTaskSubtreeSummary;
}

export interface OrgTaskReadinessEntry extends OrgTaskEvidenceEvaluation {
  position?: string;
  dependencies: string[];
  unsatisfiedDependencies: string[];
  cancelled?: boolean;
  closed?: boolean;
  delivered?: boolean;
  ready: boolean;
}

export interface OrgTaskGraphReadinessEntry extends PersistedOrgTaskEvidenceSummary {
  taskId: string;
  state: OrgTask['state'];
  line: number;
  position?: string;
  dependencies: string[];
  unsatisfiedDependencies: string[];
  cancelled?: boolean;
  closed?: boolean;
  delivered?: boolean;
  ready: boolean;
}

export interface OrgTasksReadinessBase<TEntry> {
  ready: boolean;
  total: number;
  doneCount: number;
  verifiedDoneCount: number;
  cancelledCount?: number;
  abortedCount?: number;
  closedCount?: number;
  tasks: TEntry[];
  parents?: OrgTaskParentReadinessEntry[];
  issues: OrgTaskReadinessIssue[];
}

export type OrgTasksReadiness = OrgTasksReadinessBase<OrgTaskReadinessEntry>;
export type OrgTasksGraphReadiness = OrgTasksReadinessBase<OrgTaskGraphReadinessEntry>;

const VALID_EVIDENCE_RESULT_SET = new Set<string>(ORG_TASK_EVIDENCE_RESULTS);
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export function isOrgTaskWritableEvidenceResult(
  value: string
): value is OrgTaskWritableEvidenceResult {
  return (ORG_TASK_WRITABLE_EVIDENCE_RESULTS as readonly string[]).includes(value);
}

export function normalizeOrgTaskCriteria(criteria: string): string {
  return criteria
    .replace(/\r\n|\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .trim();
}

export function computeCriteriaSha256(criteria: string): string | null {
  const normalized = normalizeOrgTaskCriteria(criteria);
  if (!normalized) return null;
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function extractEvidenceSummary(headingTitle: string): string {
  const stripped = headingTitle
    .replace(/^\[[a-z]+\][ \t]+/i, '')
    .replace(/^\d{4}-\d{2}-\d{2}T\S+[ \t]*/i, '')
    .trim();
  return stripped || headingTitle.trim();
}

function isOrgTasksDocument(
  tasksOrDoc: readonly OrgTask[] | OrgTasksDocument
): tasksOrDoc is OrgTasksDocument {
  return !Array.isArray(tasksOrDoc);
}

export function parseOrgTaskEvidenceRecords(
  evidence: string | undefined,
  currentCriteriaSha256: string | null,
  baseLineOffset = 0
): OrgTaskEvidenceRecord[] {
  if (!evidence) return [];

  const doc = new OrgDocument(evidence);
  const records: OrgTaskEvidenceRecord[] = [];

  for (const heading of doc.roots) {
    const directEnd = heading.children[0]?.index ?? heading.end;
    let cursor = heading.index + 1;
    while (
      cursor < directEnd &&
      /^\s*(?:(?:CLOSED|SCHEDULED|DEADLINE):.*)?$/.test(doc.lines[cursor])
    ) {
      cursor++;
    }

    if (cursor >= directEnd || !/^\s*:PROPERTIES:\s*$/i.test(doc.visible[cursor])) {
      continue;
    }

    cursor++;
    const properties = new Map<string, string>();
    let closed = false;
    while (cursor < directEnd) {
      if (/^\s*:END:\s*$/i.test(doc.visible[cursor])) {
        closed = true;
        cursor++;
        break;
      }
      const match = /^\s*:([\w_-]+):[ \t]*(.*)$/.exec(doc.visible[cursor]);
      if (match) {
        properties.set(match[1].toUpperCase(), match[2].trim());
      }
      cursor++;
    }

    if (!closed) continue;

    const rawResult = properties.get('RESULT')?.toLowerCase() ?? '';
    const rawSha = properties.get('CRITERIA_SHA256')?.toLowerCase() ?? '';
    if (!VALID_EVIDENCE_RESULT_SET.has(rawResult) || !SHA256_HEX_PATTERN.test(rawSha)) {
      continue;
    }

    const result = rawResult as OrgTaskEvidenceResult;
    const recordedAt = properties.get('RECORDED_AT') || undefined;
    const stage = properties.get('STAGE');
    const recorder = properties.get('RECORDER');
    const verificationMode = properties.get('VERIFICATION_MODE');
    const body = doc.lines.slice(cursor, heading.end).join('\n').trim();

    records.push({
      result,
      criteriaSha256: rawSha,
      ...(recordedAt !== undefined ? { recordedAt } : {}),
      ...(isOrgTaskGateStage(stage) ? { stage } : {}),
      ...(recorder ? { recorder } : {}),
      ...(verificationMode === 'manual' ? { verificationMode } : {}),
      heading: heading.title,
      summary: extractEvidenceSummary(heading.title),
      body,
      line: baseLineOffset + heading.index + 1,
      matchesCurrentCriteria:
        currentCriteriaSha256 !== null && rawSha === currentCriteriaSha256,
    });
  }

  return records;
}

export function evaluateOrgTaskEvidence(
  task: OrgTask,
  baseLineOffset = 0
): OrgTaskEvidenceEvaluation {
  const criteriaSha256 = computeCriteriaSha256(task.criteria);
  const records = parseOrgTaskEvidenceRecords(task.evidence, criteriaSha256, baseLineOffset);

  let latestMatchingRecord: OrgTaskEvidenceRecord | undefined;
  let latestPassRecord: OrgTaskEvidenceRecord | undefined;
  for (const record of records) {
    if (record.matchesCurrentCriteria) latestMatchingRecord = record;
    if (record.result === 'pass') latestPassRecord = record;
  }

  let status: OrgTaskEvidenceStatus;
  if (criteriaSha256 === null) {
    status = 'missing_criteria';
  } else if (latestMatchingRecord?.result === 'pass') {
    status = 'verified_pass';
  } else if (latestMatchingRecord !== undefined) {
    status = 'latest_not_pass';
  } else if (records.length > 0) {
    status = 'stale_evidence';
  } else {
    status = 'missing_evidence';
  }

  return {
    taskId: task.id,
    state: task.state,
    line: task.line,
    criteriaSha256,
    status,
    records,
    ...(latestMatchingRecord ? { latestMatchingRecord } : {}),
    ...(latestPassRecord ? { latestPassRecord } : {}),
    validPass: status === 'verified_pass',
  };
}

export const ORG_TASK_GATE_STAGES = ['auto', 'independent', 'manual'] as const;
export type OrgTaskGateStage = (typeof ORG_TASK_GATE_STAGES)[number];

function isOrgTaskGateStage(value: string | undefined): value is OrgTaskGateStage {
  return ORG_TASK_GATE_STAGES.some((stage) => stage === value);
}

export class OrgTaskGateEvidenceError extends Error {}

export function validateOrgTaskGateEvidence(input: {
  stage: OrgTaskGateStage;
  recorder?: string;
  verificationMode?: 'manual';
  body: string;
  guardedTasks: readonly OrgTask[];
}): void {
  if (input.stage === 'manual' && !input.body.trim()) {
    throw new OrgTaskGateEvidenceError('Manual gate evidence requires a nonblank reason.');
  }
  if (input.stage !== 'independent') return;
  const recorder = input.recorder?.trim();
  if (!recorder) throw new OrgTaskGateEvidenceError('Independent gate evidence requires a recorder.');
  if (input.verificationMode === 'manual' && !input.body.trim()) {
    throw new OrgTaskGateEvidenceError('Manual independent gate evidence requires a nonblank reason.');
  }
  for (const task of input.guardedTasks) {
    const driver = task.driver?.trim();
    if (!driver && input.verificationMode !== 'manual') {
      throw new OrgTaskGateEvidenceError(
        `Task '${task.id}' has no DRIVER; independent verification requires explicitly manual evidence.`
      );
    }
    if (driver && driver === recorder) {
      throw new OrgTaskGateEvidenceError(`Recorder '${recorder}' must differ from the DRIVER of task '${task.id}'.`);
    }
  }
}

export type OrgTaskAcceptanceErrorCode =
  | 'missing_driver'
  | 'missing_recorder'
  | 'recorder_matches_driver';

export class OrgTaskAcceptanceError extends Error {
  readonly code: OrgTaskAcceptanceErrorCode;

  constructor(message: string, code: OrgTaskAcceptanceErrorCode) {
    super(message);
    this.name = 'OrgTaskAcceptanceError';
    this.code = code;
  }
}

export function validateOrgTaskAcceptanceDriver(task: OrgTask): string {
  const driver = task.driver?.trim();
  if (!driver) {
    throw new OrgTaskAcceptanceError(
      `Task '${task.id}' has no :DRIVER:; declare the implementer before submitting, accepting, or rejecting independent acceptance.`,
      'missing_driver'
    );
  }
  return driver;
}

export function validateOrgTaskAcceptanceRecorder(
  task: OrgTask,
  recorder: string | undefined
): string {
  const driver = validateOrgTaskAcceptanceDriver(task);
  const normalized = recorder?.trim();
  if (!normalized) {
    throw new OrgTaskAcceptanceError(
      `Independent acceptance for task '${task.id}' requires a non-empty --recorder.`,
      'missing_recorder'
    );
  }
  if (normalized === driver) {
    throw new OrgTaskAcceptanceError(
      `Recorder '${normalized}' must differ from the :DRIVER: of task '${task.id}'.`,
      'recorder_matches_driver'
    );
  }
  return normalized;
}

export function evaluateOrgTaskGateEvidence(task: OrgTask, guardedTasks: readonly OrgTask[]): {
  passed: OrgTaskGateStage[];
  missing: OrgTaskGateStage[];
  validPass: boolean;
} {
  const criteriaSha256 = computeCriteriaSha256(task.criteria);
  const latest = new Map<OrgTaskGateStage, OrgTaskEvidenceRecord>();
  for (const record of parseOrgTaskEvidenceRecords(task.evidence, criteriaSha256)) {
    if (record.stage) latest.set(record.stage, record);
  }
  const passed = ORG_TASK_GATE_STAGES.filter((stage) => {
    const record = latest.get(stage);
    if (!record || record.result !== 'pass' || !record.matchesCurrentCriteria) return false;
    try {
      validateOrgTaskGateEvidence({
        stage, recorder: record.recorder, verificationMode: record.verificationMode,
        body: record.body, guardedTasks,
      });
      return true;
    } catch (error) {
      if (error instanceof OrgTaskGateEvidenceError) return false;
      throw error;
    }
  });
  const missing = ORG_TASK_GATE_STAGES.filter((stage) => !passed.includes(stage));
  return { passed, missing, validPass: missing.length === 0 };
}

export function assertOrgTaskWorkflowDone(task: OrgTask, guardedTasks: readonly OrgTask[]): void {
  if (task.kind === 'gate') {
    const gate = evaluateOrgTaskGateEvidence(task, guardedTasks);
    if (!gate.validPass) {
      throw new Error(`Gate evidence passed: ${gate.passed.join(', ') || 'none'}; missing or not passed: ${gate.missing.join(', ')}.`);
    }
  }
  const evidence = evaluateOrgTaskEvidence(task);
  if (task.revisits && evidence.records.at(-1)?.result === 'fail') {
    throw new Error('Latest evidence failed; run task revise before completing this task.');
  }
}

export function planOrgTaskRevision(input: {
  review: OrgTask;
  target: OrgTask;
  untilSatisfied: boolean;
}):
  | { action: 'complete' }
  | { action: 'revise'; round: number; state: 'TODO' }
  | { action: 'abort'; round: number; state: 'ABORTED'; record: 'revision_exhausted' } {
  if (input.review.revisits !== input.target.id) {
    throw new Error('Revision target does not match REVISITS.');
  }
  const evidence = evaluateOrgTaskEvidence(input.review);
  if (evidence.records.at(-1)?.result !== 'fail' || !evidence.records.at(-1)?.matchesCurrentCriteria) {
    throw new Error('Revision requires latest current evidence to be fail.');
  }
  if (input.untilSatisfied) return { action: 'complete' };
  const round = (input.target.round ?? 0) + 1;
  if (input.review.maxRounds !== undefined && round > input.review.maxRounds &&
      !evaluateOrgTaskEvidence(input.target).validPass) {
    return { action: 'abort', round, state: 'ABORTED', record: 'revision_exhausted' };
  }
  return { action: 'revise', round, state: 'TODO' };
}

export function hasValidOrgTaskCancellation(task: OrgTask): boolean {
  return task.state === 'CANCELLED' && Boolean(task.cancellation?.trim());
}

function toOrgTasksDocument(tasks: readonly OrgTask[]): OrgTasksDocument {
  return {
    sourcePath: 'tasks.org',
    taskModel: 'workflow-v1',
    hasBom: false,
    eol: '\n',
    trailingNewline: true,
    firstHeadingLine: 0,
    lines: [],
    tasks: tasks.map((task) => ({
      task,
      level: 1,
      startLine: task.line,
      endLine: task.line + 1,
      headingLine: task.line,
      planningEndLine: task.line,
      directBodyStartLine: task.line,
      directBodyEndLine: task.line,
      sections: [],
      subheadings: [],
    })),
  };
}

interface ReadinessEvaluationNode {
  taskId: string;
  position: string;
  line: number;
  state: OrgTask['state'];
  role: OrgTaskExecutionRole;
  childIds: readonly string[];
  entry: {
    ownDependencies: readonly string[];
    blockedBy: readonly OrgTaskEntryBlocker[];
  };
  delivery: {
    delivered: boolean;
    closed: boolean;
    cancelled: boolean;
    reason: OrgTaskDeliveryReason;
    undeliveredChildIds: readonly string[];
  };
  summary: OrgTaskSubtreeSummary;
  evidenceSummary?: PersistedOrgTaskEvidenceSummary;
  fullEvidence?: OrgTaskEvidenceEvaluation;
}

function evaluateReadinessNodes<TEntry>(
  nodes: readonly ReadinessEvaluationNode[],
  summary: OrgTaskSubtreeSummary,
  mapEntry: (
    node: ReadinessEvaluationNode,
    state: { unsatisfiedDependencies: string[]; cancelled: boolean }
  ) => TEntry
): OrgTasksReadinessBase<TEntry> {
  if (nodes.length === 0) {
    return {
      ready: false,
      total: 0,
      doneCount: 0,
      verifiedDoneCount: 0,
      cancelledCount: 0,
      abortedCount: 0,
      closedCount: 0,
      tasks: [],
      issues: [
        {
          code: 'empty_tasks',
          message: 'No Org tasks have been defined.',
        },
      ],
    };
  }

  const byId = new Map(nodes.map((node) => [node.taskId, node]));
  const issues: OrgTaskReadinessIssue[] = [];
  const taskReadinessEntries: TEntry[] = [];
  const parentEntries: OrgTaskParentReadinessEntry[] = [];
  let doneCount = 0;
  let abortedCount = 0;

  for (const node of nodes) {
    if (node.role === 'parent') {
      parentEntries.push({
        taskId: node.taskId,
        ...(node.position ? { position: node.position } : {}),
        state: node.state,
        line: node.line,
        dependencies: [...node.entry.ownDependencies],
        unsatisfiedDependencies: [
          ...new Set(node.entry.blockedBy.map((blocker) => blocker.dependencyId)),
        ],
        childIds: [...node.childIds],
        undeliveredChildIds: [...node.delivery.undeliveredChildIds],
        delivered: node.delivery.delivered,
        closed: node.delivery.closed,
        reason: node.delivery.reason,
        summary: { ...node.summary },
      });
      continue;
    }

    const evidence = node.evidenceSummary!;
    const cancelled = node.delivery.cancelled;
    if (node.state === 'ABORTED') abortedCount++;
    const unsatisfiedDependencies = cancelled
      ? []
      : [...new Set(node.entry.blockedBy.map((blocker) => blocker.dependencyId))];

    if (node.state === 'DONE') {
      doneCount++;
    }

    if (node.state === 'CANCELLED' && !cancelled) {
      issues.push({
        code: 'invalid_cancellation',
        taskId: node.taskId,
        line: node.line,
        message: `Task '${node.taskId}' (line ${node.line}) is CANCELLED without a valid cancellation record.`,
      });
    } else if (!cancelled) {
      if (evidence.criteriaSha256 === null) {
        issues.push({
          code: 'missing_criteria',
          taskId: node.taskId,
          line: node.line,
          message: `Task '${node.taskId}' (line ${node.line}) is missing acceptance criteria.`,
        });
      }

      if (node.state !== 'DONE') {
        issues.push({
          code: 'incomplete_task',
          taskId: node.taskId,
          line: node.line,
          message: `Task '${node.taskId}' (line ${node.line}) is ${node.state === 'TODO' ? 'still TODO' : node.state}.`,
        });
      } else if (!evidence.validPass && evidence.criteriaSha256 !== null) {
        if (evidence.status === 'stale_evidence') {
          issues.push({
            code: 'stale_evidence',
            taskId: node.taskId,
            line: node.line,
            currentCriteriaSha256: evidence.criteriaSha256,
            ...(evidence.latestPassCriteriaSha256
              ? { latestPassCriteriaSha256: evidence.latestPassCriteriaSha256 }
              : {}),
            message: `Task '${node.taskId}' (line ${node.line}) has stale evidence because its acceptance criteria changed (current SHA-256: ${evidence.criteriaSha256}).`,
          });
        } else if (evidence.status === 'latest_not_pass') {
          issues.push({
            code: 'latest_evidence_not_pass',
            taskId: node.taskId,
            line: node.line,
            currentCriteriaSha256: evidence.criteriaSha256,
            ...(evidence.latestMatchingResult
              ? { latestResult: evidence.latestMatchingResult }
              : {}),
            message: `Task '${node.taskId}' (line ${node.line}) has latest matching evidence '${evidence.latestMatchingResult ?? 'unknown'}', not 'pass'.`,
          });
        } else {
          issues.push({
            code: 'missing_evidence',
            taskId: node.taskId,
            line: node.line,
            currentCriteriaSha256: evidence.criteriaSha256,
            message: `Task '${node.taskId}' (line ${node.line}) is marked DONE without passing verification evidence for the current criteria.`,
          });
        }
      }

      if (unsatisfiedDependencies.length > 0) {
        const blockerDetails = node.entry.blockedBy.map((blocker) => {
          const depNode = byId.get(blocker.dependencyId);
          const status =
            blocker.reason === 'cancelled'
              ? 'cancelled'
              : blocker.reason === 'aborted'
                ? 'aborted'
              : blocker.reason === 'unknown'
                ? 'unknown task'
                : blocker.reason === 'cycle'
                  ? 'dependency cycle'
                  : depNode?.role === 'parent' &&
                      depNode.delivery.closed &&
                      !depNode.delivery.delivered
                    ? 'parent not delivered: cancelled descendant(s)'
                    : 'not delivered';
          return blocker.inherited
            ? `${blocker.dependencyId} (${status}, inherited from ${blocker.sourceTaskId})`
            : `${blocker.dependencyId} (${status})`;
        });
        issues.push({
          code: 'unsatisfied_dependency',
          taskId: node.taskId,
          line: node.line,
          dependencies: unsatisfiedDependencies,
          message: `Task '${node.taskId}' (line ${node.line}) has unsatisfied dependencies: ${blockerDetails.join('; ')}.`,
        });
      }
    }

    taskReadinessEntries.push(mapEntry(node, { unsatisfiedDependencies, cancelled }));
  }

  const total = summary.leafCount;
  const verifiedDoneCount = summary.deliveredLeafCount;
  const cancelledCount = summary.cancelledLeafCount;
  const closedCount = summary.closedLeafCount;

  return {
    ready: total > 0 && closedCount === total && issues.length === 0,
    total,
    doneCount,
    verifiedDoneCount,
    cancelledCount,
    abortedCount,
    closedCount,
    tasks: taskReadinessEntries,
    ...(parentEntries.length > 0 ? { parents: parentEntries } : {}),
    issues,
  };
}

export function evaluateOrgTasksReadiness(
  tasksOrDoc: readonly OrgTask[] | OrgTasksDocument,
  precomputedExecution?: OrgTaskExecutionGraph
): OrgTasksReadiness {
  const isDoc = isOrgTasksDocument(tasksOrDoc);
  const taskCount = isDoc ? tasksOrDoc.tasks.length : tasksOrDoc.length;

  if (taskCount === 0) {
    return {
      ready: false,
      total: 0,
      doneCount: 0,
      verifiedDoneCount: 0,
      ...(isDoc ? { cancelledCount: 0, abortedCount: 0, closedCount: 0 } : {}),
      tasks: [],
      issues: [
        {
          code: 'empty_tasks',
          message: 'No Org tasks have been defined.',
        },
      ],
    };
  }

  const execution =
    precomputedExecution ??
    evaluateOrgTaskExecution(isDoc ? tasksOrDoc : toOrgTasksDocument(tasksOrDoc));

  const nodes: ReadinessEvaluationNode[] = execution.nodes.map((node) => {
    const evidence = node.delivery.evidence;
    return {
      taskId: node.taskId,
      position: node.position,
      line: node.line,
      state: node.state,
      role: node.role,
      childIds: node.childIds,
      entry: node.entry,
      delivery: node.delivery,
      summary: node.summary,
      ...(evidence
        ? {
            fullEvidence: evidence,
            evidenceSummary: {
              criteriaSha256: evidence.criteriaSha256,
              status: evidence.status,
              validPass: evidence.validPass,
              recordCount: evidence.records.length,
              ...(evidence.latestMatchingRecord
                ? { latestMatchingResult: evidence.latestMatchingRecord.result }
                : {}),
              ...(evidence.latestPassRecord
                ? { latestPassCriteriaSha256: evidence.latestPassRecord.criteriaSha256 }
                : {}),
            },
          }
        : {}),
    };
  });

  return evaluateReadinessNodes(nodes, execution.summary, (node, { unsatisfiedDependencies, cancelled }) => ({
    ...node.fullEvidence!,
    ...(node.position ? { position: node.position } : {}),
    dependencies: [...node.entry.ownDependencies],
    unsatisfiedDependencies,
    cancelled,
    closed: node.delivery.closed,
    delivered: node.delivery.delivered,
    ready: node.delivery.delivered,
  }));
}

export function evaluateOrgTasksReadinessFromGraph(
  graph: PersistedOrgTaskGraph
): OrgTasksGraphReadiness {
  const nodes: ReadinessEvaluationNode[] = graph.nodes.map((node) => ({
    taskId: node.taskId,
    position: node.position,
    line: node.line,
    state: node.state,
    role: node.role,
    childIds: node.childIds,
    entry: node.entry,
    delivery: node.delivery,
    summary: node.summary,
    ...(node.delivery.evidence ? { evidenceSummary: node.delivery.evidence } : {}),
  }));

  return evaluateReadinessNodes(nodes, graph.summary, (node, { unsatisfiedDependencies, cancelled }) => ({
    ...node.evidenceSummary!,
    taskId: node.taskId,
    state: node.state,
    line: node.line,
    ...(node.position ? { position: node.position } : {}),
    dependencies: [...node.entry.ownDependencies],
    unsatisfiedDependencies,
    cancelled,
    closed: node.delivery.closed,
    delivered: node.delivery.delivered,
    ready: node.delivery.delivered,
  }));
}
