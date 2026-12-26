import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { FileSystemUtils } from '../utils/file-system.js';
import {
  acquireFileLock,
  isNodeErrorCode,
  releaseFileLock,
  type FileLockErrorInfo,
  type FileLockErrorKind,
} from './file-state.js';
import {
  buildPersistedOrgTaskGraph,
  cleanupOrphanedOrgTaskTempFiles,
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphCachePath,
  resolveOrgTaskGraphPaths,
  stageOrgTaskGraph,
  type PersistedOrgTaskGraph,
  type StagedOrgTaskGraph,
} from './org-task-graph-store.js';
import {
  ORG_TASK_CANCELLATION,
  ORG_TASK_HISTORICAL_EVIDENCE,
  ORG_TASK_MODEL_DIRECTIVE,
  ORG_TASK_MODEL_WORKFLOW_V1,
  ORG_TASK_TODO_DIRECTIVE,
  NATIVE_TODO_DIRECTIVE_VALUE,
  getOrgTaskDirectBodySpan,
  isReservedOrgTaskSectionTitle,
  parseOrgTasksDocument,
  parseOrgTasksDocumentOrEmpty,
  type OrgLine,
  type OrgTaskState,
  type OrgTaskStructure,
  type OrgTasksDocument,
} from './parsers/org-tasks.js';
import {
  ORG_TASK_PRIORITIES,
  assertDispatchPriorities,
  isOrgTaskPriority,
  type OrgTaskPriority,
} from './parsers/org-task-priority.js';
import { OrgDocument } from './parsers/org-structure.js';
import {
  OrgTaskAcceptanceError,
  isOrgTaskWritableEvidenceResult,
  validateOrgTaskAcceptanceDriver,
  validateOrgTaskAcceptanceRecorder,
  type OrgTaskEvidenceResult,
  type OrgTaskWritableEvidenceResult,
} from './org-task-evidence.js';
import {
  evaluateOrgTaskExecution,
  selectNextOrgTask,
  type OrgTaskExecutionGraph,
  type OrgTaskExecutionNode,
} from './org-task-execution.js';
import {
  computeBlockedDownstreamOrgTasks,
  computeNewlyReadyOrgTasks,
  projectOrgTaskGraph,
  selectRunnableOrgTasks,
  type OrgTaskBlockedDownstreamEntry,
  type OrgTaskNewlyReadyEntry,
} from './org-task-graph.js';
import {
  allocateOrgTaskHandle,
  claimOrgTaskHandle,
  checkOrgTaskPosition,
  checkOpenOrgTaskParent,
  indexOrgTasks,
  orgTaskPosition,
} from './org-task-identity.js';
import {
  isValidTaskSlug,
  ORG_TASK_HANDLE_SELECTOR_PREFIX,
  ORG_TASK_TAG_DEPENDENCY_PREFIX,
} from './org-task-dependencies.js';
import type { StoreDiagnostic } from './store/errors.js';

export class OrgTaskEditError extends Error {
  readonly diagnostic: StoreDiagnostic;

  constructor(
    message: string,
    code: string,
    options: { target?: string; fix?: string } = {}
  ) {
    super(message);
    this.name = 'OrgTaskEditError';
    this.diagnostic = {
      severity: 'error',
      code,
      message,
      ...options,
    };
  }
}

export interface OrgTaskWorkflowMutation {
  kind?: 'task' | 'decision' | 'gate' | 'join';
  options?: string[];
  reason?: string;
  resumeState?: string;
  branches?: Record<string, string[]>;
  check?: string;
  revisits?: string;
  maxRounds?: number | null;
  until?: string;
  joinMode?: 'all' | 'best_of_n';
}

export interface CreateOrgTaskMutation extends OrgTaskWorkflowMutation {
  type: 'create';
  /**
   * Explicit next position. Anchor placements (`before`/`after`) are not
   * positional at all and carry an empty string here, so host adapters and
   * Task tools that always pass a real position keep their contract.
   */
  id: string;
  /** Insert as the next sibling after this task selector. */
  after?: string;
  /** Insert as the previous sibling before this task selector. */
  before?: string;
  handle?: string;
  title: string;
  description?: string;
  criteria?: string;
  dependsOn?: string[];
  files?: string;
  resources?: string;
  driver?: string;
  priority?: OrgTaskPriority;
}

export interface EditOrgTaskCustomSection {
  title: string;
  content: string;
}

export interface EditOrgTaskMutation extends OrgTaskWorkflowMutation {
  type: 'edit';
  taskId: string;
  handle?: string;
  title?: string;
  description?: string;
  criteria?: string;
  dependsOn?: string[];
  custom?: EditOrgTaskCustomSection[];
  files?: string;
  resources?: string;
  driver?: string;
  priority?: OrgTaskPriority | '';
}

export interface RemoveOrgTaskMutation {
  type: 'remove';
  taskId: string;
}

export interface ReorderOrgTasksMutation {
  type: 'reorder';
  taskIds: string[];
}

export interface MoveOrgTaskMutation {
  type: 'move';
  taskId: string;
  position?: 'start' | 'end';
  before?: string;
  after?: string;
}

export interface SplitOrgTaskPart {
  id: string;
  title: string;
  description?: string;
  criteria?: string;
  dependsOn?: string[];
}

export interface SplitOrgTaskMutation {
  type: 'split';
  taskId: string;
  parts: SplitOrgTaskPart[];
  mode: 'children' | 'siblings';
  redirects?: Array<{ taskId: string; partIds: string[] }>;
}

export interface RecordOrgTaskEvidenceMutation {
  type: 'evidence';
  taskId: string;
  result: OrgTaskWritableEvidenceResult;
  body: string;
  summary?: string;
  recordedAt?: string;
}

export interface SubmitOrgTaskMutation {
  type: 'submit';
  taskId: string;
}

export interface AcceptOrgTaskMutation {
  type: 'accept';
  taskId: string;
  recorder: string;
  recordedAt?: string;
}

export interface RejectOrgTaskMutation {
  type: 'reject';
  taskId: string;
  recorder: string;
  reason: string;
  recordedAt?: string;
}

export interface AbortOrgTaskMutation {
  type: 'abort';
  taskId: string;
  reason: string;
  recordedAt?: string;
}

export interface ReopenOrgTaskMutation {
  type: 'reopen';
  taskId: string;
  reason?: string;
  recordedAt?: string;
  continue?: boolean;
}

export interface UnstartOrgTaskMutation {
  type: 'unstart';
  taskId: string;
  reason: string;
  recordedAt?: string;
  /** Required for a DOING leaf: the caller confirms its worker and lease are stopped. */
  force?: boolean;
}

export interface ClaimOrgTaskDispatchMutation {
  type: 'claim';
  /** Stable task IDs the host selected out of the dispatch preflight's accepted set. */
  taskIds: string[];
  /** The dispatch preflight that approved this batch. */
  preflight: {
    /** Stable IDs the dispatch preflight accepted (`acceptedTaskIds`). */
    acceptedTaskIds: string[];
    /** sha256 of the task source bytes the preflight evaluated. */
    sourceSha256: string;
  };
}

export type OrgTaskMutation =
  | CreateOrgTaskMutation
  | EditOrgTaskMutation
  | RemoveOrgTaskMutation
  | ReorderOrgTasksMutation
  | MoveOrgTaskMutation
  | SplitOrgTaskMutation
  | RecordOrgTaskEvidenceMutation
  | SubmitOrgTaskMutation
  | AcceptOrgTaskMutation
  | RejectOrgTaskMutation
  | AbortOrgTaskMutation
  | ReopenOrgTaskMutation
  | UnstartOrgTaskMutation
  | ClaimOrgTaskDispatchMutation
  | { type: 'start'; taskId: string }
  | { type: 'start-next' }
  | { type: 'start-runnable' }
  | { type: 'cancel'; taskId: string; reason: string; recordedAt?: string };

export interface OrgTaskMutationPlan {
  operation: OrgTaskMutation['type'];
  snapshotHash: string;
  previewHash: string;
  nextContent: string;
  summary: string;
  preview: string;
  changed: boolean;
  details: Record<string, unknown>;
}

export interface StagedOrgTaskSourceFile {
  sourcePath: string;
  tempPath: string;
  content: string;
  publish: () => Promise<void>;
  cleanup: () => Promise<void>;
}

export interface OrgTaskGraphCommitHooks {
  stageSource?: (sourcePath: string, nextContent: string) => Promise<StagedOrgTaskSourceFile>;
  publishSource?: (staged: StagedOrgTaskSourceFile) => Promise<void>;
  stageGraph?: (graphPath: string, graph: PersistedOrgTaskGraph) => Promise<StagedOrgTaskGraph>;
  publishGraph?: (staged: StagedOrgTaskGraph) => Promise<void>;
}

export interface OrgTaskGraphCommitStatus {
  path: string;
  sourcePath: string;
  sourceSha256: string;
  status: 'refreshed' | 'repair_needed';
  persisted: boolean;
  warning?: {
    code: 'graph_repair_needed';
    message: string;
  };
}

export interface ApplyOrgTaskMutationOptions {
  previewHash?: string;
  lockTimeoutMs?: number;
  changeDir?: string;
  commitHooks?: OrgTaskGraphCommitHooks;
}

export interface OrgTaskMutationResult extends OrgTaskMutationPlan {
  applied: boolean;
  graph?: OrgTaskGraphCommitStatus;
  newlyReady?: OrgTaskNewlyReadyEntry[];
  blockedDownstream?: OrgTaskBlockedDownstreamEntry[];
}

export type OrgTaskBatchAction = 'start' | 'cancel' | 'abort';

/**
 * A batch of stable-identity changes applied to one document copy.
 * `taskIds` only accepts `id:<org-id>` selectors; position selectors are rejected
 * before the document is parsed or written.
 */
export interface OrgTaskBatchRequest {
  action: OrgTaskBatchAction;
  taskIds: string[];
  reason?: string;
}

export type OrgTaskBatchItemStatus = 'applied' | 'skipped' | 'rejected';

export interface OrgTaskBatchItem {
  /** The selector exactly as the caller spelled it. */
  selector: string;
  taskId: string;
  orgId: string;
  /** Never a bare position: batch planning only resolves stable identities. */
  position?: string;
  title?: string;
  status: OrgTaskBatchItemStatus;
  summary?: string;
  details?: Record<string, unknown>;
  /** Present for rejected items: the same code the single-task command reports. */
  code?: string;
  reason?: string;
  fix?: string;
}

export interface OrgTaskBatchError {
  code: string;
  message: string;
  fix?: string;
}

/**
 * A batch plan is all-or-nothing: when any item is rejected the plan keeps
 * `nextContent` byte-identical to the input, and `changed` stays false, so the
 * commit layer never touches the file.
 */
export interface OrgTaskBatchPlan {
  operation: 'batch';
  action: OrgTaskBatchAction;
  snapshotHash: string;
  previewHash: string;
  nextContent: string;
  summary: string;
  preview: string;
  changed: boolean;
  /** True only when every item passed its gates and one snapshot was produced. */
  applied: boolean;
  items: OrgTaskBatchItem[];
  error?: OrgTaskBatchError;
  details: Record<string, unknown>;
}

export interface OrgTaskBatchResult extends OrgTaskBatchPlan {
  graph?: OrgTaskGraphCommitStatus;
  newlyReady?: OrgTaskNewlyReadyEntry[];
  blockedDownstream?: OrgTaskBlockedDownstreamEntry[];
}

export function isStructuralOrgMutation(operation: OrgTaskMutation['type']): boolean {
  return (
    operation !== 'edit' &&
    operation !== 'evidence' &&
    operation !== 'submit' &&
    operation !== 'accept' &&
    operation !== 'reject' &&
    operation !== 'reopen' &&
    operation !== 'unstart' &&
    operation !== 'start' &&
    operation !== 'start-next' &&
    operation !== 'start-runnable' &&
    operation !== 'claim'
  );
}

export function computeSnapshotHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function normalizeIds(ids: string[] | undefined): string[] | undefined {
  if (ids === undefined) return undefined;
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

function validateHandleValue(value: string): string {
  const trimmed = value.trim();
  if (!isValidTaskSlug(trimmed)) {
    throw new OrgTaskEditError(
      `Invalid handle '${value}': expected a slug matching letters, digits, hyphens, or underscores.`,
      'invalid_handle'
    );
  }
  return trimmed;
}

/**
 * `task create` takes either an explicit position or exactly one anchor task,
 * never both. Rejecting here (not only in the CLI) keeps the same code and
 * message for every entry point, including the previewHash computation.
 */
function normalizeCreatePlacement(
  mutation: CreateOrgTaskMutation
): { id: string; before?: string; after?: string } {
  const id = mutation.id.trim();
  const before = mutation.before?.trim();
  const after = mutation.after?.trim();
  if (before !== undefined && after !== undefined) {
    throw new OrgTaskEditError(
      'Cannot combine --before and --after.',
      'conflicting_position',
      { fix: 'Pass exactly one of --before or --after.' }
    );
  }
  if (id !== '' && (before !== undefined || after !== undefined)) {
    throw new OrgTaskEditError(
      'Cannot combine --id with --before or --after.',
      'conflicting_position',
      { fix: 'Pass either --id <position> or one anchor (--before/--after <selector>).' }
    );
  }
  if (id === '' && before === undefined && after === undefined) {
    throw new OrgTaskEditError(
      'task create requires --id, --before, or --after.',
      'missing_position',
      { fix: 'Pass --id <position>, or anchor the new task with --before/--after <selector>.' }
    );
  }
  return {
    id,
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {}),
  };
}

function normalizeWorkflowMutation(mutation: OrgTaskWorkflowMutation): OrgTaskWorkflowMutation {
  if ('round' in mutation) {
    throw new OrgTaskEditError(':ROUND: is maintained by the CLI and cannot be edited.', 'protected_round');
  }
  return Object.fromEntries(
    Object.entries(mutation).filter(([key]) =>
      ['kind', 'options', 'reason', 'resumeState', 'branches', 'check', 'revisits', 'maxRounds', 'until', 'joinMode'].includes(key)
    )
  );
}

function normalizeMutation(mutation: OrgTaskMutation): OrgTaskMutation {
  switch (mutation.type) {
    case 'start-next':
    case 'start-runnable':
      return mutation;
    case 'create': {
      const placement = normalizeCreatePlacement(mutation);
      return {
        type: 'create',
        ...placement,
        ...(mutation.handle !== undefined ? { handle: validateHandleValue(mutation.handle) } : {}),
        title: mutation.title.trim(),
        ...(mutation.description !== undefined ? { description: mutation.description } : {}),
        ...(mutation.criteria !== undefined ? { criteria: mutation.criteria } : {}),
        ...(mutation.dependsOn !== undefined ? { dependsOn: normalizeIds(mutation.dependsOn) } : {}),
        ...(mutation.files !== undefined ? { files: mutation.files } : {}),
        ...(mutation.resources !== undefined ? { resources: mutation.resources } : {}),
        ...(mutation.driver !== undefined ? { driver: mutation.driver } : {}),
        ...(mutation.priority !== undefined ? { priority: validatePriorityValue(mutation.priority) } : {}),
        ...normalizeWorkflowMutation(mutation),
      };
    }
    case 'edit':
      return {
        type: 'edit',
        taskId: mutation.taskId.trim(),
        ...(mutation.handle !== undefined ? { handle: validateHandleValue(mutation.handle) } : {}),
        ...(mutation.title !== undefined ? { title: mutation.title.trim() } : {}),
        ...(mutation.description !== undefined ? { description: mutation.description } : {}),
        ...(mutation.criteria !== undefined ? { criteria: mutation.criteria } : {}),
        ...(mutation.dependsOn !== undefined ? { dependsOn: normalizeIds(mutation.dependsOn) } : {}),
        ...(mutation.custom !== undefined
          ? {
              custom: mutation.custom.map((item) => ({
                title: item.title.trim(),
                content: item.content,
              })),
            }
          : {}),
        ...(mutation.files !== undefined ? { files: mutation.files } : {}),
        ...(mutation.resources !== undefined ? { resources: mutation.resources } : {}),
        ...(mutation.driver !== undefined ? { driver: mutation.driver } : {}),
        ...(mutation.priority !== undefined
          ? { priority: mutation.priority === '' ? '' : validatePriorityValue(mutation.priority) }
          : {}),
        ...normalizeWorkflowMutation(mutation),
      };
    case 'remove':
      return {
        type: 'remove',
        taskId: mutation.taskId.trim(),
      };
    case 'reorder':
      return {
        type: 'reorder',
        taskIds: mutation.taskIds.map((id) => id.trim()),
      };
    case 'move':
      return {
        type: 'move',
        taskId: mutation.taskId.trim(),
        ...(mutation.position !== undefined ? { position: mutation.position } : {}),
        ...(mutation.before !== undefined ? { before: mutation.before.trim() } : {}),
        ...(mutation.after !== undefined ? { after: mutation.after.trim() } : {}),
      };
    case 'split':
      return {
        type: 'split',
        taskId: mutation.taskId.trim(),
        mode: mutation.mode,
        ...(mutation.redirects === undefined ? {} : { redirects: mutation.redirects }),
        parts: mutation.parts.map((part) => ({
          id: part.id.trim(),
          title: part.title.trim(),
          ...(part.description !== undefined ? { description: part.description } : {}),
          ...(part.criteria !== undefined ? { criteria: part.criteria } : {}),
          ...(part.dependsOn !== undefined ? { dependsOn: normalizeIds(part.dependsOn) } : {}),
        })),
      };
    case 'evidence':
      return {
        type: 'evidence',
        taskId: mutation.taskId.trim(),
        result: mutation.result,
        body: mutation.body,
        ...(mutation.summary !== undefined ? { summary: mutation.summary.trim() } : {}),
        recordedAt:
          mutation.recordedAt !== undefined
            ? mutation.recordedAt.trim()
            : new Date().toISOString(),
      };
    case 'start':
      return { type: 'start', taskId: mutation.taskId.trim() };
    case 'claim':
      return {
        type: 'claim',
        taskIds: mutation.taskIds.map((taskId) => taskId.trim()),
        preflight: {
          acceptedTaskIds: [
            ...new Set(mutation.preflight.acceptedTaskIds.map((taskId) => taskId.trim()).filter(Boolean)),
          ],
          sourceSha256: mutation.preflight.sourceSha256.trim().toLowerCase(),
        },
      };
    case 'cancel':
      return { type: 'cancel', taskId: mutation.taskId.trim(), reason: mutation.reason.trim(), recordedAt: mutation.recordedAt ?? new Date().toISOString() };
    case 'abort':
      return {
        type: 'abort',
        taskId: mutation.taskId.trim(),
        reason: mutation.reason.trim(),
        recordedAt: mutation.recordedAt ?? new Date().toISOString(),
      };
    case 'submit':
      return {
        type: 'submit',
        taskId: mutation.taskId.trim(),
      };
    case 'accept':
      return {
        type: 'accept',
        taskId: mutation.taskId.trim(),
        recorder: mutation.recorder.trim(),
        recordedAt:
          mutation.recordedAt !== undefined
            ? mutation.recordedAt.trim()
            : new Date().toISOString(),
      };
    case 'reject':
      return {
        type: 'reject',
        taskId: mutation.taskId.trim(),
        recorder: mutation.recorder.trim(),
        reason: mutation.reason.trim(),
        recordedAt:
          mutation.recordedAt !== undefined
            ? mutation.recordedAt.trim()
            : new Date().toISOString(),
      };
    case 'reopen':
      return {
        type: 'reopen',
        taskId: mutation.taskId.trim(),
        ...(mutation.reason !== undefined ? { reason: mutation.reason } : {}),
        ...(mutation.continue ? { continue: true } : {}),
        recordedAt:
          mutation.recordedAt !== undefined
            ? mutation.recordedAt.trim()
            : new Date().toISOString(),
      };
    case 'unstart':
      return {
        type: 'unstart',
        taskId: mutation.taskId.trim(),
        reason: mutation.reason.trim(),
        ...(mutation.force ? { force: true } : {}),
        recordedAt:
          mutation.recordedAt !== undefined
            ? mutation.recordedAt.trim()
            : new Date().toISOString(),
      };
  }
}

export function computePreviewHash(snapshotHash: string, mutation: OrgTaskMutation): string {
  const normalized = normalizeMutation(mutation);
  return createHash('sha256')
    .update(stableStringify({ snapshotHash, mutation: normalized }), 'utf8')
    .digest('hex');
}

function makeLine(text: string, eol: string): OrgLine {
  return { text, eol, raw: text + eol };
}

function textToLines(content: string, eol: string): OrgLine[] {
  if (content === '') return [];
  const trimmed = content.replace(/(?:\r\n|\r|\n)$/, '');
  if (trimmed === '') return [];
  return trimmed.split(/\r\n|\r|\n/).map((line) => makeLine(line, eol));
}

function serializeDocument(
  lines: OrgLine[],
  options: { hasBom: boolean; eol: '\r\n' | '\n'; trailingNewline: boolean; wasEmpty: boolean }
): string {
  if (lines.length === 0) {
    return options.hasBom ? '\uFEFF' : '';
  }

  const out: string[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i];
    out.push(line.text + (line.eol || options.eol));
  }
  const last = lines[lines.length - 1];
  const keepTrailingNewline = options.trailingNewline || options.wasEmpty;
  out.push(keepTrailingNewline ? last.text + (last.eol || options.eol) : last.text);
  return (options.hasBom ? '\uFEFF' : '') + out.join('');
}

function validateTaskIdValue(id: string, label = 'ID'): void {
  if (!id || /[,\r\n]/.test(id)) {
    throw new OrgTaskEditError(
      `Invalid ${label} '${id}': must be non-empty and must not contain commas or line breaks.`,
      'invalid_task_id'
    );
  }
}

function validateSingleLineTitle(title: string, label = 'title'): void {
  if (!title || /[\r\n]/.test(title)) {
    throw new OrgTaskEditError(
      `Invalid ${label}: must be non-empty and single-line.`,
      'invalid_task_title'
    );
  }
}

function validatePriorityValue(value: string): OrgTaskPriority {
  if (!isOrgTaskPriority(value)) {
    throw new OrgTaskEditError(
      `Invalid priority '${value}'; expected one of: ${ORG_TASK_PRIORITIES.join(', ')}.`,
      'invalid_priority',
      { fix: `Pass one of: ${ORG_TASK_PRIORITIES.join(', ')}.` }
    );
  }
  return value;
}

function validateDirectBodyDescription(description: string): void {
  if (new OrgDocument(description).roots.length > 0) {
    throw new OrgTaskEditError(
      'Task description must be direct body prose and cannot contain unquoted Org headings outside #+begin_src/#+begin_example blocks.',
      'invalid_description'
    );
  }
}

function findTask(doc: OrgTasksDocument, taskId: string): OrgTaskStructure {
  const found = doc.tasks.find((entry) => entry.task.id === taskId);
  if (!found) {
    throw new OrgTaskEditError(
      `Task '${taskId}' not found in ${doc.sourcePath}.`,
      'task_not_found'
    );
  }
  return found;
}

function resolveMovePlacement(
  doc: OrgTasksDocument,
  options: { position?: 'start' | 'end'; before?: string; after?: string }
): {
  targetParentId: string | undefined;
  targetLevel: number;
  insertAt: number;
} {
  if (options.before && options.after) {
    throw new OrgTaskEditError('Cannot combine --before and --after.', 'conflicting_position');
  }
  if (options.position && (options.before || options.after)) {
    throw new OrgTaskEditError(
      'Cannot combine --position with --before or --after.',
      'conflicting_position'
    );
  }
  if (options.position && options.position !== 'start' && options.position !== 'end') {
    throw new OrgTaskEditError(
      `Invalid --position '${options.position}': expected 'start' or 'end'.`,
      'invalid_position'
    );
  }

  const anchorId = options.before ?? options.after;
  const anchorTask = anchorId ? findTask(doc, anchorId) : undefined;
  if (anchorTask) {
    return {
      targetParentId: anchorTask.task.parentId,
      targetLevel: anchorTask.level,
      insertAt: options.before ? anchorTask.startLine : anchorTask.endLine,
    };
  }

  return {
    targetParentId: undefined,
    targetLevel: 1,
    insertAt: (options.position ?? 'end') === 'start' ? doc.firstHeadingLine : doc.lines.length,
  };
}

function buildTaskLines(
  level: number,
  eol: '\r\n' | '\n',
  task: {
    id: string;
    handle: string;
    title: string;
    description?: string;
    criteria?: string;
    dependsOn?: string[];
    files?: string;
    resources?: string;
    driver?: string;
    priority?: OrgTaskPriority;
    workflow?: ReadonlyArray<{ key: string; value: string | undefined }>;
  }
): OrgLine[] {
  const stars = '*'.repeat(level);
  const subStars = '*'.repeat(level + 1);
  const lines: OrgLine[] = [
    makeLine(`${stars} TODO ${task.title}`, eol),
    makeLine(':PROPERTIES:', eol),
    makeLine(`:ID: ${task.id}`, eol),
    makeLine(`:HANDLE: ${task.handle}`, eol),
  ];
  if (task.dependsOn && task.dependsOn.length > 0) {
    lines.push(makeLine(`:DEPENDS_ON: ${task.dependsOn.join(', ')}`, eol));
  }
  if (task.files !== undefined) {
    lines.push(makeLine(`:FILES: ${task.files}`, eol));
  }
  if (task.resources !== undefined) {
    lines.push(makeLine(`:RESOURCES: ${task.resources}`, eol));
  }
  if (task.driver !== undefined) {
    lines.push(makeLine(`:DRIVER: ${task.driver}`, eol));
  }
  if (task.priority !== undefined) {
    lines.push(makeLine(`:PRIORITY: ${task.priority}`, eol));
  }
  for (const property of task.workflow ?? []) {
    if (property.value !== undefined && property.value !== '') {
      lines.push(makeLine(`:${property.key}: ${property.value}`, eol));
    }
  }
  if (task.description !== undefined) {
    validateDirectBodyDescription(task.description);
  }
  lines.push(makeLine(':END:', eol));
  lines.push(...textToLines(task.description ?? '', eol));
  if (task.criteria !== undefined) {
    lines.push(makeLine(`${subStars} Criteria`, eol));
    lines.push(...textToLines(task.criteria, eol));
  }
  return lines;
}

function updateDependsOnInLines(
  lines: OrgLine[],
  task: OrgTaskStructure,
  newDeps: string[],
  eol: '\r\n' | '\n'
): OrgLine[] {
  const drawer = task.propertyDrawer;
  if (!drawer) {
    if (newDeps.length === 0) return lines;
    const inserted = [
      makeLine(':PROPERTIES:', eol),
      makeLine(`:ID: ${task.task.id}`, eol),
      makeLine(`:DEPENDS_ON: ${newDeps.join(', ')}`, eol),
      makeLine(':END:', eol),
    ];
    return [
      ...lines.slice(0, task.planningEndLine),
      ...inserted,
      ...lines.slice(task.planningEndLine),
    ];
  }

  const existingDep = drawer.properties.find((prop) => prop.key === 'DEPENDS_ON');
  if (existingDep) {
    if (newDeps.length === 0) {
      return [...lines.slice(0, existingDep.line), ...lines.slice(existingDep.line + 1)];
    }
    const indent = /^([ \t]*)/.exec(lines[existingDep.line].text)?.[1] ?? '';
    const updatedLine = makeLine(
      `${indent}:DEPENDS_ON: ${newDeps.join(', ')}`,
      lines[existingDep.line].eol || eol
    );
    return [
      ...lines.slice(0, existingDep.line),
      updatedLine,
      ...lines.slice(existingDep.line + 1),
    ];
  }

  if (newDeps.length === 0) return lines;
  const indent = /^([ \t]*)/.exec(lines[drawer.endLine].text)?.[1] ?? '';
  const insertedLine = makeLine(`${indent}:DEPENDS_ON: ${newDeps.join(', ')}`, eol);
  return [
    ...lines.slice(0, drawer.endLine),
    insertedLine,
    ...lines.slice(drawer.endLine),
  ];
}

type OrgTaskDispatchPropertyKey = 'FILES' | 'RESOURCES' | 'DRIVER' | 'PRIORITY';

const ORG_TASK_DISPATCH_PROPERTY_KEYS: readonly OrgTaskDispatchPropertyKey[] = [
  'FILES',
  'RESOURCES',
  'DRIVER',
  'PRIORITY',
];

function updateDispatchPropertiesInLines(
  lines: OrgLine[],
  task: OrgTaskStructure,
  updates: ReadonlyArray<{ key: string; value: string | undefined }>,
  eol: '\r\n' | '\n'
): OrgLine[] {
  const changes = updates.filter(
    (update): update is { key: string; value: string } =>
      update.value !== undefined
  );
  if (changes.length === 0) return lines;

  const drawer = task.propertyDrawer;
  if (!drawer) {
    const added = changes
      .filter((update) => update.value !== '')
      .map((update) => makeLine(`:${update.key}: ${update.value}`, eol));
    if (added.length === 0) return lines;
    return [
      ...lines.slice(0, task.planningEndLine),
      makeLine(':PROPERTIES:', eol),
      makeLine(`:ID: ${task.task.id}`, eol),
      ...added,
      makeLine(':END:', eol),
      ...lines.slice(task.planningEndLine),
    ];
  }

  let next = lines.slice();
  const additions = changes.filter(
    (update) =>
      update.value !== '' && !drawer.properties.some((property) => property.key === update.key.toUpperCase())
  );
  if (additions.length > 0) {
    const indent = /^([ \t]*)/.exec(lines[drawer.endLine].text)?.[1] ?? '';
    const addedLines = additions.map((update) =>
      makeLine(`${indent}:${update.key}: ${update.value}`, eol)
    );
    next = [
      ...next.slice(0, drawer.endLine),
      ...addedLines,
      ...next.slice(drawer.endLine),
    ];
  }

  const replacements = changes
    .flatMap((update) => {
      const existing = drawer.properties.find((property) => property.key === update.key.toUpperCase());
      return existing ? [{ key: update.key, line: existing.line, value: update.value }] : [];
    })
    .sort((left, right) => right.line - left.line);

  for (const replacement of replacements) {
    if (replacement.value === '') {
      next = [...next.slice(0, replacement.line), ...next.slice(replacement.line + 1)];
      continue;
    }
    const indent = /^([ \t]*)/.exec(next[replacement.line].text)?.[1] ?? '';
    next = [
      ...next.slice(0, replacement.line),
      makeLine(
        `${indent}:${replacement.key}: ${replacement.value}`,
        next[replacement.line].eol || eol
      ),
      ...next.slice(replacement.line + 1),
    ];
  }

  return next;
}

function stripDispatchPropertiesInLines(
  lines: OrgLine[],
  task: OrgTaskStructure
): OrgLine[] {
  const drawer = task.propertyDrawer;
  if (!drawer) return lines;
  const dispatchLines = new Set(
    drawer.properties
      .filter((property) =>
        ORG_TASK_DISPATCH_PROPERTY_KEYS.includes(property.key as OrgTaskDispatchPropertyKey)
      )
      .map((property) => property.line)
  );
  if (dispatchLines.size === 0) return lines;
  return lines.filter((_, index) => !dispatchLines.has(index));
}

function replaceLineSpan(
  lines: OrgLine[],
  start: number,
  end: number,
  replacement: OrgLine[]
): OrgLine[] {
  return [...lines.slice(0, start), ...replacement, ...lines.slice(end)];
}

const GRAPH_VALIDATED_OPERATIONS = new Set<OrgTaskMutation['type']>([
  'create',
  'edit',
  'reorder',
  'move',
  'split',
  'remove',
]);

function hasIndependentLeafState(entry: OrgTaskStructure): boolean {
  const { task } = entry;
  return (
    task.state !== 'TODO' ||
    task.criteria.trim() !== '' ||
    task.evidence !== undefined ||
    task.cancellation !== undefined ||
    entry.sections.some((section) => section.title === ORG_TASK_HISTORICAL_EVIDENCE)
  );
}

function collectDependencyInversionKeys(doc: OrgTasksDocument): Set<string> {
  const indexById = new Map<string, number>();
  doc.tasks.forEach((entry, index) => indexById.set(entry.task.id, index));
  const inversions = new Set<string>();
  for (let index = 0; index < doc.tasks.length; index++) {
    const task = doc.tasks[index].task;
    for (const depId of task.dependencies) {
      const depIndex = indexById.get(depId);
      if (depIndex !== undefined && depIndex > index) {
        inversions.add(JSON.stringify([task.id, depId]));
      }
    }
  }
  return inversions;
}

function parseCandidateTasksDocument(content: string, sourcePath: string): OrgTasksDocument {
  try {
    return parseOrgTasksDocument(content, sourcePath);
  } catch (error) {
    if (error instanceof OrgTaskEditError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const code = /duplicate ID/i.test(message)
      ? 'duplicate_task_id'
      : 'invalid_task_structure';
    throw new OrgTaskEditError(message, code);
  }
}

function validateCandidateSnapshot(
  beforeDoc: OrgTasksDocument,
  nextContent: string,
  sourcePath: string,
  operation: OrgTaskMutation['type']
): { nextDoc: OrgTasksDocument; nextGraph?: OrgTaskExecutionGraph } {
  const nextDoc = parseCandidateTasksDocument(nextContent, sourcePath);
  if (!GRAPH_VALIDATED_OPERATIONS.has(operation)) {
    return { nextDoc };
  }

  const beforeGraph = evaluateOrgTaskExecution(beforeDoc);
  const nextGraph = evaluateOrgTaskExecution(nextDoc);

  const beforeDanglingKeys = new Set(
    beforeGraph.diagnostics
      .filter((diag) => diag.code === 'dangling_dependency')
      .map((diag) => diag.key)
  );
  const newDangling = nextGraph.diagnostics.find(
    (diag) => diag.code === 'dangling_dependency' && !beforeDanglingKeys.has(diag.key)
  );
  if (newDangling && newDangling.code === 'dangling_dependency') {
    throw new OrgTaskEditError(newDangling.message, 'dangling_dependency', {
      fix: `Remove or redirect references to '${newDangling.dependencyId}' in ${sourcePath}.`,
    });
  }

  const beforeCycleEdgeKeys = new Set(beforeGraph.cycleEdges.map((edge) => edge.key));
  const newCycleEdge = nextGraph.cycleEdges.find((edge) => !beforeCycleEdgeKeys.has(edge.key));
  if (newCycleEdge) {
    const cycleDiag = nextGraph.diagnostics.find(
      (diag) => diag.code === 'dependency_cycle' && diag.edgeKeys.includes(newCycleEdge.key)
    );
    throw new OrgTaskEditError(
      cycleDiag?.message ??
        `Dependency cycle introduced via ${newCycleEdge.fromTaskId}.${newCycleEdge.fromPhase} -> ${newCycleEdge.toTaskId}.${newCycleEdge.toPhase} (${newCycleEdge.kind}).`,
      'dependency_cycle',
      {
        fix: `Break the cyclic dependency involving '${newCycleEdge.fromTaskId}' and '${newCycleEdge.toTaskId}' in ${sourcePath}.`,
      }
    );
  }

  const beforeEntryById = new Map(beforeDoc.tasks.map((entry) => [entry.task.id, entry]));
  for (const [taskId, nextNode] of nextGraph.byId) {
    const beforeNode = beforeGraph.byId.get(taskId);
    if (!beforeNode || beforeNode.role === nextNode.role) continue;
    if (beforeNode.role === 'leaf' && nextNode.role === 'parent') {
      const beforeEntry = beforeEntryById.get(taskId);
      if (beforeEntry && hasIndependentLeafState(beforeEntry)) {
        throw new OrgTaskEditError(
          `Illegal role conversion: leaf task '${taskId}' cannot become a parent while it has state '${beforeEntry.task.state}', criteria, evidence, historical evidence, or cancellation.`,
          'illegal_role_conversion',
          {
            fix: `Use a clean TODO task without leaf criteria/evidence/historical evidence/cancellation as a parent, or split '${taskId}' into sibling tasks.`,
          }
        );
      }
    } else if (beforeNode.role === 'parent' && nextNode.role === 'leaf') {
      throw new OrgTaskEditError(
        `Illegal role conversion: parent task '${taskId}' cannot lose all children and become a leaf task.`,
        'illegal_role_conversion',
        {
          fix: `Keep at least one child under '${taskId}', or remove '${taskId}' itself.`,
        }
      );
    }
  }

  const beforeInversions = collectDependencyInversionKeys(beforeDoc);
  const indexById = new Map<string, number>();
  nextDoc.tasks.forEach((entry, index) => indexById.set(entry.task.id, index));
  for (let index = 0; index < nextDoc.tasks.length; index++) {
    const task = nextDoc.tasks[index].task;
    for (const depId of task.dependencies) {
      const depIndex = indexById.get(depId);
      if (
        depIndex !== undefined &&
        depIndex > index &&
        !beforeInversions.has(JSON.stringify([task.id, depId]))
      ) {
        throw new OrgTaskEditError(
          `Dependency conflict: task '${task.id}' (order ${index + 1}) depends on '${depId}' (order ${depIndex + 1}), which appears later in document order.`,
          'dependency_conflict',
          { fix: `Ensure '${depId}' appears before '${task.id}' in ${sourcePath}.` }
        );
      }
    }
  }

  return { nextDoc, nextGraph };
}

function buildDiffPreview(before: string, after: string): string {
  const beforeLines = before === '' ? [] : before.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const afterLines = after.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const removed = beforeLines.slice(prefix, beforeLines.length - suffix);
  const added = afterLines.slice(prefix, afterLines.length - suffix);
  const contextBefore = beforeLines.slice(Math.max(0, prefix - 2), prefix).map((line) => `  ${line}`);
  const contextAfter = afterLines
    .slice(afterLines.length - suffix, afterLines.length - suffix + 2)
    .map((line) => `  ${line}`);
  return [
    `--- a/tasks.org`,
    `+++ b/tasks.org`,
    `@@ line ${prefix + 1} @@`,
    ...contextBefore,
    ...removed.map((line) => `- ${line}`),
    ...added.map((line) => `+ ${line}`),
    ...contextAfter,
  ].join('\n');
}

function trailingBlankLinesCount(lines: OrgLine[], start: number, end: number): number {
  let count = 0;
  for (let i = end - 1; i >= start; i--) {
    if (lines[i].text === '') count++;
    else break;
  }
  return count;
}

function workflowPropertyUpdates(mutation: OrgTaskWorkflowMutation): Array<{ key: string; value: string | undefined }> {
  const updates = [
    { key: 'KIND', value: mutation.kind },
    { key: 'OPTIONS', value: mutation.options?.join(', ') },
    { key: 'REASON', value: mutation.reason },
    { key: 'RESUME_STATE', value: mutation.resumeState },
    ...Object.entries(mutation.branches ?? {}).map(([slug, ids]) => ({ key: `BRANCH_${slug}`, value: ids.join(', ') })),
    { key: 'CHECK', value: mutation.check },
    { key: 'REVISITS', value: mutation.revisits },
    { key: 'MAX_ROUNDS', value: mutation.maxRounds === null ? '' : mutation.maxRounds?.toString() },
    { key: 'UNTIL', value: mutation.until },
    { key: 'JOIN_MODE', value: mutation.joinMode },
  ].filter((update) => update.value !== undefined);
  for (const { key, value } of updates) {
    if (!/^[A-Za-z0-9_-]+$/.test(key) || /[\r\n]/.test(value!)) {
      throw new OrgTaskEditError(`Invalid workflow property ${key}.`, 'invalid_workflow_property');
    }
  }
  return updates;
}

function applyEdit(
  doc: OrgTasksDocument,
  mutation: EditOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  const workflow = workflowPropertyUpdates(mutation);
  const hasAnyUpdate =
    workflow.length > 0 ||
    mutation.handle !== undefined ||
    mutation.title !== undefined ||
    mutation.description !== undefined ||
    mutation.criteria !== undefined ||
    mutation.dependsOn !== undefined ||
    mutation.files !== undefined ||
    mutation.resources !== undefined ||
    mutation.driver !== undefined ||
    mutation.priority !== undefined ||
    (mutation.custom !== undefined && mutation.custom.length > 0);
  if (!hasAnyUpdate) {
    throw new OrgTaskEditError(
      'No edits specified. Pass at least one of --handle, --title, --description, --criteria, --depends-on, --custom, --files, --resources, --driver, or --priority.',
      'no_edits_specified'
    );
  }
  if (mutation.title !== undefined) validateSingleLineTitle(mutation.title);
  if (mutation.dependsOn !== undefined) {
    for (const dep of mutation.dependsOn) validateTaskIdValue(dep, 'DEPENDS_ON');
  }
  if (mutation.custom) {
    for (const section of mutation.custom) {
      validateSingleLineTitle(section.title, 'custom section title');
      if (isReservedOrgTaskSectionTitle(section.title)) {
        throw new OrgTaskEditError(
          `Section '${section.title}' is a reserved task section and cannot be modified via --custom.`,
          'reserved_section_title'
        );
      }
    }
  }

  const target = findTask(doc, mutation.taskId);
  if (
    mutation.priority !== undefined &&
    mutation.priority !== '' &&
    doc.tasks.some(({ task }) => task.parentId === target.task.id)
  ) {
    throw new OrgTaskEditError(
      `:PRIORITY: is only allowed on leaf tasks; task '${target.task.id}' has child tasks.`,
      'invalid_priority'
    );
  }
  const offset = target.startLine;
  let slice = doc.lines.slice(target.startLine, target.endLine);

  const reparseSlice = (): OrgTaskStructure => {
    const preamble = doc.lines.slice(0, doc.firstHeadingLine);
    const prefixCount = preamble.length;
    const temp = serializeDocument([...preamble, ...slice], {
      hasBom: false,
      eol: doc.eol,
      trailingNewline: true,
      wasEmpty: false,
    });
    const parsed = parseOrgTasksDocument(temp, doc.sourcePath);
    const parsedTask = parsed.tasks[0];
    return {
      ...parsedTask,
      startLine: parsedTask.startLine - prefixCount,
      endLine: parsedTask.endLine - prefixCount,
      headingLine: parsedTask.headingLine - prefixCount,
      planningEndLine: parsedTask.planningEndLine - prefixCount,
      propertyDrawer: parsedTask.propertyDrawer
        ? {
            startLine: parsedTask.propertyDrawer.startLine - prefixCount,
            endLine: parsedTask.propertyDrawer.endLine - prefixCount,
            properties: parsedTask.propertyDrawer.properties.map((prop) => ({
              ...prop,
              line: prop.line - prefixCount,
            })),
          }
        : undefined,
      directBodyStartLine: parsedTask.directBodyStartLine - prefixCount,
      directBodyEndLine: parsedTask.directBodyEndLine - prefixCount,
      sections: parsedTask.sections.map((section) => ({
        ...section,
        startLine: section.startLine - prefixCount,
        endLine: section.endLine - prefixCount,
        contentStartLine: section.contentStartLine - prefixCount,
      })),
      subheadings: parsedTask.subheadings.map((sub) => ({
        ...sub,
        line: sub.line - prefixCount,
      })),
    };
  };

  if (mutation.title !== undefined) {
    const headingLine = slice[0];
    slice[0] = makeLine(
      `${'*'.repeat(target.level)} ${target.task.state} ${mutation.title}`,
      headingLine.eol || doc.eol
    );
  }

  if (mutation.dependsOn !== undefined) {
    const current = reparseSlice();
    slice = updateDependsOnInLines(slice, current, mutation.dependsOn, doc.eol);
  }

  let allocatedHandle: string | undefined;
  if (mutation.handle !== undefined) {
    const usedHandles = new Set(
      doc.tasks.flatMap(({ task }) =>
        task.id !== target.task.id && task.handle ? [task.handle] : []
      )
    );
    allocatedHandle = claimOrgTaskHandle(mutation.handle, target.task.id, usedHandles);
  }

  if (
    allocatedHandle !== undefined ||
    mutation.files !== undefined ||
    mutation.resources !== undefined ||
    mutation.driver !== undefined ||
    mutation.priority !== undefined ||
    workflow.length > 0
  ) {
    const current = reparseSlice();
    slice = updateDispatchPropertiesInLines(
      slice,
      current,
      [
        { key: 'HANDLE', value: allocatedHandle },
        { key: 'FILES', value: mutation.files },
        { key: 'RESOURCES', value: mutation.resources },
        { key: 'DRIVER', value: mutation.driver },
        { key: 'PRIORITY', value: mutation.priority },
        ...workflow,
      ],
      doc.eol
    );
  }

  if (mutation.description !== undefined) {
    validateDirectBodyDescription(mutation.description);
    const current = reparseSlice();
    const bodySpan = getOrgTaskDirectBodySpan(current);
    const newBodyLines = textToLines(mutation.description, doc.eol);
    const trailingBlanks = trailingBlankLinesCount(slice, bodySpan.startLine, bodySpan.endLine);
    const preservedTail =
      trailingBlanks > 0 ? slice.slice(bodySpan.endLine - trailingBlanks, bodySpan.endLine) : [];
    slice = replaceLineSpan(slice, bodySpan.startLine, bodySpan.endLine, [
      ...newBodyLines,
      ...preservedTail,
    ]);
  }

  if (mutation.criteria !== undefined) {
    const current = reparseSlice();
    const criteriaSection = current.sections.find((section) => section.kind === 'criteria');
    const newBodyLines = textToLines(mutation.criteria, doc.eol);
    if (criteriaSection) {
      const trailingBlanks = trailingBlankLinesCount(
        slice,
        criteriaSection.contentStartLine,
        criteriaSection.endLine
      );
      const preservedTail =
        trailingBlanks > 0
          ? slice.slice(criteriaSection.endLine - trailingBlanks, criteriaSection.endLine)
          : [];
      slice = replaceLineSpan(slice, criteriaSection.contentStartLine, criteriaSection.endLine, [
        ...newBodyLines,
        ...preservedTail,
      ]);
    } else {
      const subStars = '*'.repeat(target.level + 1);
      const evidenceOrCustom = current.sections.find(
        (section) => section.kind === 'evidence' || section.kind === 'custom'
      );
      const insertAt =
        evidenceOrCustom?.startLine ?? slice.length - trailingBlankLinesCount(slice, 0, slice.length);
      slice = replaceLineSpan(slice, insertAt, insertAt, [
        makeLine(`${subStars} Criteria`, doc.eol),
        ...newBodyLines,
      ]);
    }
  }

  if (mutation.custom) {
    for (const customUpdate of mutation.custom) {
      const current = reparseSlice();
      const existingSection = current.sections.find(
        (section) => section.kind === 'custom' && section.title === customUpdate.title
      );
      const newBodyLines = textToLines(customUpdate.content, doc.eol);
      if (existingSection) {
        const trailingBlanks = trailingBlankLinesCount(
          slice,
          existingSection.contentStartLine,
          existingSection.endLine
        );
        const preservedTail =
          trailingBlanks > 0
            ? slice.slice(existingSection.endLine - trailingBlanks, existingSection.endLine)
            : [];
        slice = replaceLineSpan(slice, existingSection.contentStartLine, existingSection.endLine, [
          ...newBodyLines,
          ...preservedTail,
        ]);
      } else {
        const subStars = '*'.repeat(target.level + 1);
        const insertAt = slice.length - trailingBlankLinesCount(slice, 0, slice.length);
        slice = replaceLineSpan(slice, insertAt, insertAt, [
          makeLine(`${subStars} ${customUpdate.title}`, doc.eol),
          ...newBodyLines,
        ]);
      }
    }
  }

  const nextLines = replaceLineSpan(doc.lines, offset, target.endLine, slice);
  const editedFields = [
    allocatedHandle !== undefined ? 'handle' : '',
    mutation.title !== undefined ? 'title' : '',
    mutation.description !== undefined ? 'description' : '',
    mutation.criteria !== undefined ? 'criteria' : '',
    mutation.dependsOn !== undefined ? 'dependsOn' : '',
    mutation.files !== undefined ? 'files' : '',
    mutation.resources !== undefined ? 'resources' : '',
    mutation.driver !== undefined ? 'driver' : '',
    mutation.priority !== undefined ? 'priority' : '',
    ...workflow.map(({ key }) => key),
    mutation.custom?.length ? `custom(${mutation.custom.map((c) => c.title).join(', ')})` : '',
  ].filter(Boolean);

  return {
    nextLines,
    summary: `Edit task '${mutation.taskId}' (${editedFields.join(', ')})`,
    details: {
      taskId: mutation.taskId,
      editedFields,
      ...(allocatedHandle !== undefined ? { handle: allocatedHandle } : {}),
    },
  };
}

function applyRemove(
  doc: OrgTasksDocument,
  mutation: RemoveOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  const target = findTask(doc, mutation.taskId);
  const subtree = doc.tasks.filter((entry) => entry.startLine >= target.startLine && entry.startLine < target.endLine);
  const subtreeIds = new Set(subtree.map(({ task }) => task.id));
  if (target.task.state === 'DONE') {
    throw new OrgTaskEditError(
      `Cannot remove task '${target.task.id}': completed (DONE) tasks are protected from removal.`,
      'cannot_remove_done'
    );
  }
  const nonPending = subtree.find(({ task }) => task.state !== 'TODO');
  if (nonPending) {
    throw new OrgTaskEditError(
      `Cannot remove task '${target.task.id}': '${nonPending.task.id}' is ${nonPending.task.state}.`,
      'cannot_remove_started'
    );
  }
  if (subtree.some(({ task }) => task.evidence !== undefined)) {
    throw new OrgTaskEditError(
      `Cannot remove task '${target.task.id}': tasks with existing Evidence are protected from removal.`,
      'cannot_remove_with_evidence'
    );
  }
  const referrers = doc.tasks
    .filter(({ task }) => !subtreeIds.has(task.id) && task.dependencies.some((id) => subtreeIds.has(id)))
    .map((entry) => entry.task.id);
  if (referrers.length > 0) {
    throw new OrgTaskEditError(
      `Cannot remove task '${target.task.id}' because it or a descendant is referenced in DEPENDS_ON by: ${referrers.join(', ')}.`,
      'cannot_remove_referenced',
      { fix: `Update DEPENDS_ON on ${referrers.join(', ')} before removing '${target.task.id}'.` }
    );
  }

  const nextLines = replaceLineSpan(doc.lines, target.startLine, target.endLine, []);
  return {
    nextLines,
    summary: `Remove task '${target.task.id}' (${target.task.title}) at line ${target.task.line}`,
    details: {
      taskId: target.task.id,
      line: target.task.line,
      removed: subtree.map(({ task }) => ({ orgId: task.id, position: task.position })),
    },
  };
}

function applyReorder(
  doc: OrgTasksDocument,
  mutation: ReorderOrgTasksMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  if (mutation.taskIds.length < 2) {
    throw new OrgTaskEditError(
      'task reorder requires at least two task IDs.',
      'insufficient_tasks'
    );
  }
  const seen = new Set<string>();
  for (const id of mutation.taskIds) {
    if (seen.has(id)) {
      throw new OrgTaskEditError(
        `Duplicate task ID '${id}' in reorder list.`,
        'duplicate_reorder_id'
      );
    }
    seen.add(id);
  }

  const requestedTasks = mutation.taskIds.map((id) => findTask(doc, id));
  const parentId = requestedTasks[0].task.parentId;
  const parentLabel = parentId ?? '/';
  for (const entry of requestedTasks.slice(1)) {
    if (entry.task.parentId !== parentId) {
      throw new OrgTaskEditError(
        `All reordered tasks must share the same direct parent ('${requestedTasks[0].task.id}' belongs to '${parentLabel}', but '${entry.task.id}' belongs to '${entry.task.parentId ?? '/'}').`,
        'cross_group_reorder',
        { fix: 'Use "tspec task move" to move tasks across parents.' }
      );
    }
  }

  const beforeOrder = doc.tasks
    .filter((entry) => entry.task.parentId === parentId)
    .map((entry) => entry.task.id);

  // Slots in current document order; unselected sibling tasks remain untouched.
  const slots = [...requestedTasks].sort((a, b) => a.startLine - b.startLine);
  const slicesByRequestedOrder = requestedTasks.map((entry) =>
    doc.lines.slice(entry.startLine, entry.endLine)
  );

  // Apply slot replacements from bottom to top so earlier line indices never shift.
  let nextLines = [...doc.lines];
  for (let i = slots.length - 1; i >= 0; i--) {
    const slot = slots[i];
    nextLines = replaceLineSpan(nextLines, slot.startLine, slot.endLine, slicesByRequestedOrder[i]);
  }

  const selectedSet = new Set(mutation.taskIds);
  let cursor = 0;
  const afterOrder = beforeOrder.map((id) =>
    selectedSet.has(id) ? mutation.taskIds[cursor++] : id
  );

  return {
    nextLines,
    summary: `Reorder tasks under '${parentLabel}': [${beforeOrder.join(', ')}] -> [${afterOrder.join(', ')}]`,
    details: {
      ...(parentId !== undefined ? { parentId } : {}),
      beforeOrder,
      afterOrder,
    },
  };
}

function shiftTaskSliceStarLevels(
  doc: OrgTasksDocument,
  task: OrgTaskStructure,
  targetLevel: number
): OrgLine[] {
  const delta = targetLevel - task.level;
  const headingLineIndices = new Set([
    task.headingLine,
    ...task.subheadings.map((sub) => sub.line),
  ]);
  const shifted: OrgLine[] = [];
  for (let lineIdx = task.startLine; lineIdx < task.endLine; lineIdx++) {
    const line = doc.lines[lineIdx];
    if (delta !== 0 && headingLineIndices.has(lineIdx)) {
      const starsMatch = /^(\*+)(.*)$/.exec(line.text);
      if (starsMatch) {
        const nextStars = '*'.repeat(starsMatch[1].length + delta);
        shifted.push(makeLine(`${nextStars}${starsMatch[2]}`, line.eol));
        continue;
      }
    }
    shifted.push(line);
  }
  return shifted;
}

function applyMove(
  doc: OrgTasksDocument,
  mutation: MoveOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  const sourceTask = findTask(doc, mutation.taskId);
  const anchorId = mutation.before ?? mutation.after;
  if (anchorId === sourceTask.task.id) {
    throw new OrgTaskEditError(
      `Cannot move task '${sourceTask.task.id}' relative to itself.`,
      'self_anchor'
    );
  }

  const placement = resolveMovePlacement(doc, mutation);
  const anchor = anchorId ? findTask(doc, anchorId) : undefined;
  if (anchor && anchor.startLine > sourceTask.startLine && anchor.startLine < sourceTask.endLine) {
    throw new OrgTaskEditError('A task cannot be moved relative to its own descendant.', 'descendant_anchor');
  }
  if (anchor?.task.parentId) {
    const parent = findTask(doc, anchor.task.parentId);
    if (parent.task.state === 'DONE' || parent.task.state === 'CANCELLED') {
      throw new OrgTaskEditError('Cannot move a task into a closed parent task.', 'parent_closed');
    }
  }
  const shiftedSlice = shiftTaskSliceStarLevels(doc, sourceTask, placement.targetLevel);
  const removedCount = sourceTask.endLine - sourceTask.startLine;
  const withoutSource = replaceLineSpan(doc.lines, sourceTask.startLine, sourceTask.endLine, []);
  const adjustedInsertAt =
    placement.insertAt >= sourceTask.endLine
      ? placement.insertAt - removedCount
      : placement.insertAt;
  const nextLines = replaceLineSpan(withoutSource, adjustedInsertAt, adjustedInsertAt, shiftedSlice);

  return {
    nextLines,
    summary: `Move task '${sourceTask.task.id}' (level ${sourceTask.level} -> ${placement.targetLevel})`,
    details: {
      taskId: sourceTask.task.id,
      fromLevel: sourceTask.level,
      toLevel: placement.targetLevel,
      ...(sourceTask.task.parentId !== undefined ? { fromParentId: sourceTask.task.parentId } : {}),
      ...(placement.targetParentId !== undefined ? { toParentId: placement.targetParentId } : {}),
    },
  };
}

function applySplit(doc: OrgTasksDocument, mutation: SplitOrgTaskMutation, seed: string) {
  const source = findTask(doc, mutation.taskId);
  if (mutation.mode !== 'children' && mutation.mode !== 'siblings') {
    throw new OrgTaskEditError(
      'Split requires --mode children or --mode siblings.',
      'split_mode_required'
    );
  }
  if (
    source.task.state === 'DONE' ||
    source.task.state === 'CANCELLED' ||
    doc.tasks.some(({ task }) => task.parentId === source.task.id)
  ) {
    throw new OrgTaskEditError('Only a TODO or DOING leaf task can be split.', 'cannot_split_task');
  }
  if (mutation.parts.length < 2) {
    throw new OrgTaskEditError(
      'Split requires at least two new tasks.',
      'insufficient_split_parts'
    );
  }

  const idByPart = new Map<string, string>();
  for (const [index, part] of mutation.parts.entries()) {
    validateTaskIdValue(part.id, 'split part label');
    validateSingleLineTitle(part.title);
    if (!part.criteria?.trim()) {
      throw new OrgTaskEditError(
        `Each new task requires acceptance criteria (missing on part '${part.id}'). Example: --into '{"id":"a","title":"Part A","criteria":"Tests pass"}'.`,
        'missing_criteria',
        {
          fix: `Pass a non-empty "criteria" string in every --into JSON object, e.g. --into '{"id":"a","title":"Part A","criteria":"Tests pass"}'.`,
        }
      );
    }
    if (idByPart.has(part.id)) {
      throw new OrgTaskEditError(
        `Duplicate split part label '${part.id}'.`,
        'duplicate_task_id'
      );
    }
    idByPart.set(part.id, previewOrgId(seed, index));
  }

  const splitDispatchNotice =
    source.task.files !== undefined ||
    source.task.resources !== undefined ||
    source.task.driver !== undefined ||
    source.task.priority !== undefined
      ? { guidance: SPLIT_DISPATCH_GUIDANCE }
      : {};

  const usedHandles = new Set(doc.tasks.flatMap(({ task }) => (task.handle ? [task.handle] : [])));
  const resolvePartDeps = (deps?: string[]) => [
    ...new Set((deps ?? []).map((dep) => idByPart.get(dep) ?? dep)),
  ];

  if (mutation.mode === 'children') {
    if (mutation.redirects?.length) {
      throw new OrgTaskEditError(
        'Child split retains downstream references to the parent.',
        'unexpected_split_redirect'
      );
    }
    const childLines = mutation.parts.flatMap((part) => {
      const id = idByPart.get(part.id)!;
      return buildTaskLines(source.level + 1, doc.eol, {
        ...part,
        id,
        handle: allocateOrgTaskHandle(part.title, id, usedHandles),
        dependsOn: resolvePartDeps(part.dependsOn),
      });
    });
    const childIds = [...idByPart.values()];
    const trailingBlanks = trailingBlankLinesCount(doc.lines, source.startLine, source.endLine);
    const contentEndLine = source.endLine - trailingBlanks;

    if (!hasIndependentLeafState(source)) {
      const baseLines = stripDispatchPropertiesInLines(doc.lines, source);
      const removedLineCount = doc.lines.length - baseLines.length;
      return {
        nextLines: replaceLineSpan(
          baseLines,
          contentEndLine - removedLineCount,
          contentEndLine - removedLineCount,
          childLines
        ),
        summary: `Split '${source.task.id}' into child tasks`,
        details: { taskId: source.task.id, newTaskIds: childIds, ...splitDispatchNotice },
      };
    }

    const parentId = previewOrgId(seed, mutation.parts.length);
    const parentLines = buildTaskLines(source.level, doc.eol, {
      id: parentId,
      handle: allocateOrgTaskHandle(source.task.title, parentId, usedHandles),
      title: source.task.title,
      dependsOn: source.task.dependencies,
    });
    const updatedDocLines = updateDependsOnInLines(doc.lines, source, childIds, doc.eol);
    const lineDelta = updatedDocLines.length - doc.lines.length;
    const headingLineIndices = new Set([
      source.headingLine,
      ...source.subheadings.map((sub) => sub.line + lineDelta),
    ]);
    const dispatchPropertyLines = new Set(
      source.propertyDrawer?.properties
        .filter((property) =>
          ORG_TASK_DISPATCH_PROPERTY_KEYS.includes(property.key as OrgTaskDispatchPropertyKey)
        )
        .map((property) => property.line) ?? []
    );
    const acceptanceLines = updatedDocLines
      .slice(source.startLine, contentEndLine + lineDelta)
      .flatMap((line, offset) => {
        const lineIdx = source.startLine + offset;
        if (dispatchPropertyLines.has(lineIdx)) return [];
        if (!headingLineIndices.has(lineIdx)) return [line];
        const starsMatch = /^(\*+)(.*)$/.exec(line.text);
        const eol = line.eol === '\r\n' || line.eol === '\n' ? line.eol : doc.eol;
        const shiftedLine = starsMatch
          ? makeLine(`${'*'.repeat(starsMatch[1].length + 1)}${starsMatch[2]}`, eol)
          : line;
        const updatedLine = lineIdx === source.headingLine
          ? setTaskHeadingState(shiftedLine, 'TODO', eol)
          : shiftedLine;
        return [updatedLine];
      });

    return {
      nextLines: replaceLineSpan(doc.lines, source.startLine, contentEndLine, [
        ...parentLines,
        ...childLines,
        ...acceptanceLines,
      ]),
      summary: `Split '${source.task.id}' into child tasks with preserved acceptance leaf`,
      details: {
        taskId: source.task.id,
        parentTaskId: parentId,
        acceptanceTaskId: source.task.id,
        newTaskIds: childIds,
        ...splitDispatchNotice,
      },
    };
  }

  const downstream = doc.tasks.filter(({ task }) => task.dependencies.includes(source.task.id));
  const redirects = new Map<string, string[]>();
  for (const { taskId, partIds } of mutation.redirects ?? []) {
    if (redirects.has(taskId) || !downstream.some(({ task }) => task.id === taskId) || !partIds.length) {
      throw new OrgTaskEditError(`Invalid split redirect for '${taskId}'.`, 'invalid_split_redirect');
    }
    redirects.set(
      taskId,
      partIds.map((label) => {
        const orgId = idByPart.get(label);
        if (!orgId) throw new OrgTaskEditError(`Unknown split part '${label}'.`, 'invalid_split_redirect');
        return orgId;
      })
    );
  }
  for (const { task } of downstream) {
    if (!redirects.has(task.id)) {
      throw new OrgTaskEditError(
        `Specify replacement dependencies for '${task.id}' with --redirect.`,
        'split_redirect_required'
      );
    }
  }
  const history = source.sections.filter(
    (section) => section.kind === 'evidence' || section.title === ORG_TASK_HISTORICAL_EVIDENCE
  );
  const siblings = mutation.parts.flatMap((part, index) => {
    const id = idByPart.get(part.id)!;
    const lines = buildTaskLines(source.level, doc.eol, {
      ...part,
      id,
      handle: allocateOrgTaskHandle(part.title, id, usedHandles),
      dependsOn: [...new Set([...source.task.dependencies, ...resolvePartDeps(part.dependsOn)])],
    });
    if (index === 0 && history.length) {
      lines.push(makeLine(`${'*'.repeat(source.level + 1)} ${ORG_TASK_HISTORICAL_EVIDENCE}`, doc.eol));
      lines.push(makeLine(`Source task: id:${source.task.id}`, doc.eol));
      for (const section of history) {
        lines.push(...doc.lines.slice(section.contentStartLine, section.endLine));
      }
    }
    return lines;
  });
  let nextLines = doc.lines.slice();
  for (const target of [...downstream].reverse()) {
    const dependsOn = target.task.dependencies.flatMap((id) =>
      id === source.task.id ? redirects.get(target.task.id)! : [id]
    );
    nextLines = updateDependsOnInLines(nextLines, target, [...new Set(dependsOn)], doc.eol);
  }
  nextLines = replaceLineSpan(nextLines, source.startLine, source.endLine, siblings);
  return {
    nextLines,
    summary: `Replaced '${source.task.id}' with sibling tasks`,
    details: {
      taskId: source.task.id,
      newTaskIds: [...idByPart.values()],
      redirects: [...redirects].map(([orgId, dependsOn]) => ({ orgId, dependsOn })),
      ...splitDispatchNotice,
    },
  };
}

function validateIsoTimestamp(value: string): string {
  if (!value || /[\r\n]/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new OrgTaskEditError(
      `Invalid timestamp '${value}': expected an ISO-8601 date-time string.`,
      'invalid_recorded_at'
    );
  }
  return value;
}

function deriveEvidenceSummary(body: string, explicitSummary?: string): string {
  if (explicitSummary !== undefined) {
    validateSingleLineTitle(explicitSummary, 'evidence summary');
    return explicitSummary;
  }
  const firstLine =
    body
      .split(/\r\n|\r|\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find(Boolean) ?? '';
  const codePoints = [...firstLine];
  if (codePoints.length <= 80) return firstLine;
  return `${codePoints.slice(0, 77).join('')}...`;
}

function buildEvidenceRecordLines(options: {
  level: number;
  entryCount: number;
  result: OrgTaskEvidenceResult;
  recordedAt: string;
  summary: string;
  criteriaSha256: string | null;
  body: string;
  recorder?: string;
  eol: '\r\n' | '\n';
}): OrgLine[] {
  const stars = '*'.repeat(options.level);
  const lines: OrgLine[] = [
    makeLine(
      `${stars} [${options.result.toUpperCase()}] ${options.recordedAt} ${options.summary}`,
      options.eol
    ),
    makeLine(':PROPERTIES:', options.eol),
    makeLine(`:ID: ${randomUUID()}`, options.eol),
    makeLine(`:SLUG: record-${options.entryCount + 1}`, options.eol),
    makeLine(`:RESULT: ${options.result}`, options.eol),
  ];
  if (options.criteriaSha256 !== null) {
    lines.push(makeLine(`:CRITERIA_SHA256: ${options.criteriaSha256}`, options.eol));
  }
  lines.push(makeLine(`:RECORDED_AT: ${options.recordedAt}`, options.eol));
  if (options.recorder !== undefined) {
    lines.push(makeLine(`:RECORDER: ${options.recorder}`, options.eol));
  }
  lines.push(makeLine(':END:', options.eol));
  lines.push(...textToLines(options.body.trim(), options.eol));
  return lines;
}

function appendEvidenceLinesToTask(
  lines: OrgLine[],
  target: OrgTaskStructure,
  recordOptions: {
    result: OrgTaskEvidenceResult;
    recordedAt: string;
    summary: string;
    criteriaSha256: string | null;
    body: string;
    recorder?: string;
    eol: '\r\n' | '\n';
  }
): OrgLine[] {
  const existingEvidence = target.sections.find((section) => section.kind === 'evidence');
  const recordLines = buildEvidenceRecordLines({
    level: target.level + 2,
    entryCount: target.task.evidenceEntries.length,
    ...recordOptions,
  });

  if (existingEvidence) {
    const trailingBlanks = trailingBlankLinesCount(
      lines,
      existingEvidence.contentStartLine,
      existingEvidence.endLine
    );
    const insertAt = existingEvidence.endLine - trailingBlanks;
    return replaceLineSpan(lines, insertAt, insertAt, recordLines);
  }

  const trailingBlanks = trailingBlankLinesCount(lines, target.startLine, target.endLine);
  const insertAt = target.endLine - trailingBlanks;
  const headingLine = makeLine(`${'*'.repeat(target.level + 1)} Evidences`, recordOptions.eol);
  return replaceLineSpan(lines, insertAt, insertAt, [headingLine, ...recordLines]);
}

function setTaskHeadingState(
  line: OrgLine,
  nextState: OrgTaskState,
  eol: '\r\n' | '\n'
): OrgLine {
  const updated = line.text.replace(
    /^(\*+[ \t]+)(?:TODO|DOING|VERIFY|WAITING|DONE|CANCELLED|ABORTED)(?=[ \t]|$)/,
    `$1${nextState}`
  );
  return makeLine(updated, line.eol || eol);
}

function applyEvidence(
  doc: OrgTasksDocument,
  mutation: RecordOrgTaskEvidenceMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  const target = findTask(doc, mutation.taskId);
  const execution = evaluateOrgTaskExecution(doc);
  const node = execution.byId.get(target.task.id);
  if (!node || node.role !== 'leaf') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is a parent task and cannot record independent acceptance evidence; record evidence on its leaf tasks instead.`,
      'parent_task_no_evidence'
    );
  }
  if (!isOrgTaskWritableEvidenceResult(mutation.result)) {
    throw new OrgTaskEditError(
      `Invalid evidence result '${mutation.result}': expected pass, fail, partial, or blocked.`,
      'invalid_evidence_result'
    );
  }
  const normalizedBody = mutation.body.trim();
  if (!normalizedBody) {
    throw new OrgTaskEditError(
      `Evidence body for task '${target.task.id}' must be non-empty.`,
      'empty_evidence_body'
    );
  }
  const criteriaSha256 = node.delivery.evidence?.criteriaSha256 ?? null;
  if (criteriaSha256 === null) {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' has no acceptance criteria; add acceptance criteria before recording evidence.`,
      'missing_criteria',
      { fix: `Run 'tspec task edit id:${target.task.id} --criteria "..."' first.` }
    );
  }

  const recordedAt = validateIsoTimestamp(mutation.recordedAt ?? new Date().toISOString());
  const summary = deriveEvidenceSummary(normalizedBody, mutation.summary);
  const nextLines = appendEvidenceLinesToTask(doc.lines, target, {
    result: mutation.result,
    recordedAt,
    summary,
    criteriaSha256,
    body: normalizedBody,
    eol: doc.eol,
  });

  return {
    nextLines,
    changed: true,
    summary: `Recorded ${mutation.result} evidence for task '${target.task.id}' (${criteriaSha256.slice(0, 12)})`,
    details: {
      taskId: target.task.id,
      result: mutation.result,
      criteriaSha256,
      recordedAt,
      summary,
    },
  };
}

export const TASK_START_GUIDANCE = {
  code: 'review_task_granularity',
  message:
    'Confirm leaf scope and criteria; split/insert tasks if needed (executor/verifier report), keep docs living, use Org syntax.',
};

export const SPLIT_DISPATCH_GUIDANCE = {
  message: 'Dispatch props cleared; re-declare --files/--resources/--driver/--priority.',
};

function formatEntryBlockers(node: OrgTaskExecutionNode): string {
  return [...new Set(node.entry.blockedBy.map((blocker) => blocker.dependencyId))].join(', ');
}

function throwIfEntryBlocked(
  execution: OrgTaskExecutionGraph,
  node: OrgTaskExecutionNode
): void {
  if (node.entry.ready) return;
  const blocking = formatEntryBlockers(node);
  const inheritedFrom = [
    ...new Set(
      node.entry.blockedBy
        .filter((blocker) => blocker.inherited)
        .map((blocker) => blocker.sourceTaskId)
    ),
  ];
  const inheritedSuffix = inheritedFrom.length
    ? ` (inherited from ancestor: ${inheritedFrom.join(', ')})`
    : '';
  const detail =
    blocking ||
    execution.diagnostics
      .filter((diag) => diag.code === 'dependency_cycle' && diag.taskIds.includes(node.taskId))
      .map((diag) => diag.message)
      .join('; ') ||
    'entry gate blocked';
  throw new OrgTaskEditError(
    `Task '${node.taskId}' has unfinished prerequisites: ${detail}${inheritedSuffix}.`,
    'unsatisfied_dependency'
  );
}

function deriveAncestorProgress(
  execution: OrgTaskExecutionGraph,
  ancestorIds: readonly string[]
) {
  const ancestors = [...ancestorIds].reverse().flatMap((ancestorId) => {
    const ancestor = execution.byId.get(ancestorId);
    if (!ancestor) return [];
    return [
      {
        orgId: ancestor.taskId,
        position: ancestor.position,
        delivered: ancestor.delivery.delivered,
        closed: ancestor.delivery.closed,
        summary: ancestor.summary,
      },
    ];
  });
  return {
    ancestors,
    deliveredAncestors: ancestors.filter((entry) => entry.delivered).map((entry) => entry.orgId),
  };
}

function applyStart(
  doc: OrgTasksDocument,
  taskId: string,
  execution: OrgTaskExecutionGraph = evaluateOrgTaskExecution(doc)
) {
  const target = findTask(doc, taskId);
  const { task } = target;
  const node = execution.byId.get(taskId);
  if (!node || node.role !== 'leaf') {
    throw new OrgTaskEditError(
      `Task '${taskId}' is a parent task and cannot be started directly; start one of its leaf tasks instead.`,
      'parent_task_not_startable',
      { fix: 'Start one of the leaf tasks in this subtree.' }
    );
  }
  if (task.state === 'DONE' || task.state === 'CANCELLED') {
    throw new OrgTaskEditError(`Task '${taskId}' is already ${task.state}.`, 'task_closed');
  }
  throwIfEntryBlocked(execution, node);
  const baseDetails = { taskId, orgId: taskId, position: task.position, state: 'DOING' };
  if (task.state === 'DOING') {
    return { nextLines: doc.lines, changed: false, summary: `Continue task '${taskId}'`, details: baseDetails };
  }
  const nextLines = doc.lines.slice();
  nextLines[target.headingLine] = setTaskHeadingState(nextLines[target.headingLine], 'DOING', doc.eol);
  return { nextLines, changed: true, summary: `Started task '${taskId}'`, details: { ...baseDetails, guidance: TASK_START_GUIDANCE } };
}

function applyStartNext(doc: OrgTasksDocument) {
  assertDispatchPriorities(doc);
  const execution = evaluateOrgTaskExecution(doc);
  const next = selectNextOrgTask(execution);
  if (next.state !== 'ready') {
    return { nextLines: doc.lines, changed: false, summary: 'No Org task started', details: { next } };
  }
  const started = applyStart(doc, next.orgId!, execution);
  return { ...started, details: { ...started.details, next: { ...next, taskState: 'DOING' } } };
}


function applyStartRunnable(doc: OrgTasksDocument) {
  assertDispatchPriorities(doc);
  const execution = evaluateOrgTaskExecution(doc);
  const graph = projectOrgTaskGraph(doc, { execution });
  const runnable = selectRunnableOrgTasks(graph);
  const startable = runnable.startable;
  if (startable.length === 0) {
    return {
      nextLines: doc.lines,
      changed: false,
      summary: 'No Org task started',
      details: { started: [], resumable: runnable.resumable, blocked: runnable.blocked, runnableState: runnable.state },
    };
  }
  const nextLines = doc.lines.slice();
  const started = startable.map((candidate) => {
    const target = findTask(doc, candidate.orgId);
    nextLines[target.headingLine] = setTaskHeadingState(nextLines[target.headingLine], 'DOING', doc.eol);
    return {
      taskId: target.task.id,
      orgId: target.task.id,
      position: target.task.position,
      title: target.task.title,
      state: 'DOING' as const,
      guidance: TASK_START_GUIDANCE,
    };
  });
  return {
    nextLines,
    changed: true,
    summary: `Started ${started.length} Org task${started.length === 1 ? '' : 's'}`,
    details: { started, resumable: runnable.resumable, blocked: runnable.blocked, runnableState: runnable.state },
  };
}

interface OrgTaskClaimFinding {
  readonly taskId: string;
  readonly code: string;
  readonly message: string;
}

interface OrgTaskClaimedEntry {
  readonly taskId: string;
  readonly orgId: string;
  readonly position: string;
  readonly title: string;
  readonly state: 'DOING';
  readonly guidance?: typeof TASK_START_GUIDANCE;
}

/** A preflight snapshot is a lowercase sha256 of the source bytes. */
const CLAIM_SOURCE_SHA256 = /^[a-f0-9]{64}$/u;

/**
 * Claim the dispatch preflight's accepted stable IDs, restricted to the subset the
 * host selected. The caller proves the preflight snapshot by sha256, so a batch
 * that drifted, closed, blocked, turned into a parent or was never approved is
 * refused as a whole: every finding is collected before any line changes, so a
 * rejected batch writes nothing. Members that are already DOING are reported as
 * already claimed instead of being rewritten.
 */
function applyClaim(
  doc: OrgTasksDocument,
  mutation: ClaimOrgTaskDispatchMutation,
  snapshotHash: string
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  const requested = mutation.taskIds;
  if (requested.length === 0) {
    throw new OrgTaskEditError(
      'A dispatch claim must name at least one stable task ID.',
      'invalid_claim_request',
      { fix: 'Pass the stable IDs the dispatch preflight accepted for this round.' }
    );
  }
  if (requested.some((taskId) => !taskId)) {
    throw new OrgTaskEditError(
      'A dispatch claim cannot name an empty stable task ID.',
      'invalid_claim_request',
      { fix: 'Pass each preflight-accepted stable ID verbatim.' }
    );
  }
  const duplicates = [...new Set(requested.filter((taskId, index) => requested.indexOf(taskId) !== index))];
  if (duplicates.length > 0) {
    throw new OrgTaskEditError(
      `A dispatch claim cannot name a task twice: ${duplicates.join(', ')}.`,
      'invalid_claim_request',
      { fix: 'Claim each preflight-accepted stable ID once.' }
    );
  }
  if (!CLAIM_SOURCE_SHA256.test(mutation.preflight.sourceSha256)) {
    throw new OrgTaskEditError(
      `A dispatch claim requires the preflight source sha256, got '${mutation.preflight.sourceSha256}'.`,
      'invalid_claim_request',
      { fix: 'Pass the sha256 of tasks.org captured before running the dispatch preflight.' }
    );
  }

  const approved = new Set(mutation.preflight.acceptedTaskIds);
  const execution = evaluateOrgTaskExecution(doc);
  const findings: OrgTaskClaimFinding[] = [];
  const pending: Array<{ target: OrgTaskStructure; node: OrgTaskExecutionNode }> = [];
  const alreadyClaimed: OrgTaskClaimedEntry[] = [];

  for (const taskId of requested) {
    const node = execution.byId.get(taskId);
    const target = doc.tasks.find((entry) => entry.task.id === taskId);
    if (!node || !target) {
      findings.push({
        taskId,
        code: 'claim_task_not_found',
        message: `task '${taskId}' is not in ${doc.sourcePath}`,
      });
      continue;
    }
    if (node.role !== 'leaf') {
      findings.push({
        taskId,
        code: 'claim_parent_task',
        message: `task '${taskId}' is a parent task and cannot be claimed for execution`,
      });
      continue;
    }
    if (!approved.has(taskId)) {
      findings.push({
        taskId,
        code: 'claim_task_not_approved',
        message: `task '${taskId}' was not accepted by the dispatch preflight`,
      });
      continue;
    }
    if (node.state === 'DOING') {
      alreadyClaimed.push({
        taskId,
        orgId: taskId,
        position: node.position,
        title: target.task.title,
        state: 'DOING',
      });
      continue;
    }
    if (node.state !== 'TODO') {
      findings.push({
        taskId,
        code: 'claim_state_conflict',
        message: `task '${taskId}' is already ${node.state}`,
      });
      continue;
    }
    if (!node.entry.ready) {
      findings.push({
        taskId,
        code: 'unsatisfied_dependency',
        message: `task '${taskId}' has unfinished prerequisites: ${formatEntryBlockers(node) || 'entry gate blocked'}`,
      });
      continue;
    }
    pending.push({ target, node });
  }

  if (findings.length > 0) {
    throw new OrgTaskEditError(
      ['Cannot claim the dispatch batch; nothing was written:', ...findings.map((finding) => `- ${finding.message}`)].join('\n'),
      findings[0].code,
      { fix: 'Re-run the dispatch preflight against the current tasks.org and claim only the freshly accepted, still-ready subset.' }
    );
  }

  // A batch whose members are all DOING already reached the claimed state (a repeated
  // claim or a concurrent claim of the same subset), so report it without writing.
  if (pending.length === 0) {
    return {
      nextLines: doc.lines,
      changed: false,
      summary: `Already claimed ${alreadyClaimed.length} Org task${alreadyClaimed.length === 1 ? '' : 's'}`,
      details: { claimed: [], alreadyClaimed },
    };
  }

  if (snapshotHash !== mutation.preflight.sourceSha256) {
    throw new OrgTaskEditError(
      `Cannot claim the dispatch batch: ${doc.sourcePath} changed after the preflight snapshot (preflight ${mutation.preflight.sourceSha256}, current ${snapshotHash}).`,
      'claim_snapshot_mismatch',
      { fix: 'Re-run the dispatch preflight against the current tasks.org before claiming.' }
    );
  }

  const nextLines = doc.lines.slice();
  const claimed: OrgTaskClaimedEntry[] = pending.map(({ target, node }) => {
    nextLines[target.headingLine] = setTaskHeadingState(nextLines[target.headingLine], 'DOING', doc.eol);
    return {
      taskId: target.task.id,
      orgId: target.task.id,
      position: node.position,
      title: target.task.title,
      state: 'DOING' as const,
      guidance: TASK_START_GUIDANCE,
    };
  });
  return {
    nextLines,
    changed: true,
    summary: `Claimed ${claimed.length} Org task${claimed.length === 1 ? '' : 's'}`,
    details: { claimed, alreadyClaimed },
  };
}

function rethrowAcceptanceError(error: unknown): never {
  if (error instanceof OrgTaskAcceptanceError) {
    throw new OrgTaskEditError(error.message, error.code);
  }
  throw error;
}

function assertAcceptanceTodoDeclaration(doc: OrgTasksDocument): void {
  const declaration = doc.todoDeclaration;
  if (!declaration) {
    throw new OrgTaskEditError(
      `Missing #+${ORG_TASK_TODO_DIRECTIVE} declaration; submit, accept, and reject acceptance transitions require '#+${ORG_TASK_TODO_DIRECTIVE}: ${NATIVE_TODO_DIRECTIVE_VALUE}'.`,
      'missing_verify_keyword',
      {
        fix: `Add '#+${ORG_TASK_TODO_DIRECTIVE}: ${NATIVE_TODO_DIRECTIVE_VALUE}' before the first heading in ${doc.sourcePath} before running the acceptance transition.`,
      }
    );
  }
  if (declaration.includesVerify) return;
  throw new OrgTaskEditError(
    `#+${ORG_TASK_TODO_DIRECTIVE}: ${declaration.value} does not declare VERIFY; submit, accept, and reject acceptance transitions require '${NATIVE_TODO_DIRECTIVE_VALUE}'.`,
    'missing_verify_keyword',
    {
      fix: `Replace line ${declaration.line} in ${doc.sourcePath} with '#+${ORG_TASK_TODO_DIRECTIVE}: ${NATIVE_TODO_DIRECTIVE_VALUE}' before running the acceptance transition.`,
    }
  );
}

function applySubmit(
  doc: OrgTasksDocument,
  mutation: SubmitOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  assertAcceptanceTodoDeclaration(doc);
  const target = findTask(doc, mutation.taskId);
  const node = evaluateOrgTaskExecution(doc).byId.get(target.task.id);
  if (!node || node.role !== 'leaf') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is a parent task and cannot be submitted for acceptance; submit its leaf tasks instead.`,
      'parent_task_not_submittable'
    );
  }
  let driver: string;
  try {
    driver = validateOrgTaskAcceptanceDriver(target.task);
  } catch (error) {
    rethrowAcceptanceError(error);
  }
  if (target.task.state !== 'DOING') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is ${target.task.state}; only a DOING leaf can be submitted for independent acceptance.`,
      'task_not_doing'
    );
  }

  const nextLines = [...doc.lines];
  nextLines[target.headingLine] = setTaskHeadingState(
    nextLines[target.headingLine],
    'VERIFY',
    doc.eol
  );
  return {
    nextLines,
    changed: true,
    summary: `Submitted task '${target.task.id}' for independent acceptance`,
    details: {
      taskId: target.task.id,
      ...(target.task.position ? { position: target.task.position } : {}),
      state: 'VERIFY',
      driver,
    },
  };
}

function applyAccept(
  doc: OrgTasksDocument,
  mutation: AcceptOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  assertAcceptanceTodoDeclaration(doc);
  const target = findTask(doc, mutation.taskId);
  const execution = evaluateOrgTaskExecution(doc);
  const node = execution.byId.get(target.task.id);
  if (!node || node.role !== 'leaf') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is a parent task and cannot be accepted; accept its leaf tasks instead.`,
      'parent_task_not_acceptable'
    );
  }
  if (target.task.state !== 'VERIFY') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is ${target.task.state}; only a VERIFY task can be accepted.`,
      'task_not_verify'
    );
  }
  let recorder: string;
  try {
    recorder = validateOrgTaskAcceptanceRecorder(target.task, mutation.recorder);
  } catch (error) {
    rethrowAcceptanceError(error);
  }
  const criteriaSha256 = node.delivery.evidence?.criteriaSha256 ?? null;
  if (criteriaSha256 === null) {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' cannot be accepted without acceptance criteria.`,
      'missing_criteria',
      { fix: `Add acceptance criteria with 'tspec task edit id:${target.task.id} --criteria "..."'.` }
    );
  }
  throwIfEntryBlocked(execution, node);

  const recordedAt = validateIsoTimestamp(mutation.recordedAt ?? new Date().toISOString());
  const summary = deriveEvidenceSummary(`Accepted by ${recorder}`);
  const linesWithDone = [...doc.lines];
  linesWithDone[target.headingLine] = setTaskHeadingState(
    linesWithDone[target.headingLine],
    'DONE',
    doc.eol
  );
  const nextLines = appendEvidenceLinesToTask(linesWithDone, target, {
    result: 'pass',
    recordedAt,
    summary,
    criteriaSha256,
    body: `Accepted by ${recorder} after independent verification.`,
    recorder,
    eol: doc.eol,
  });

  const nextExecution = evaluateOrgTaskExecution(
    parseOrgTasksDocument(serializeDocument(nextLines, { ...doc, wasEmpty: false }), doc.sourcePath)
  );
  const progress = deriveAncestorProgress(nextExecution, node.ancestorIds);
  return {
    nextLines,
    changed: true,
    summary: `Accepted task '${target.task.id}' as DONE (recorder: ${recorder})`,
    details: {
      taskId: target.task.id,
      state: 'DONE',
      recorder,
      criteriaSha256,
      recordedAt,
      summary,
      ...(progress.ancestors.length
        ? { ancestors: progress.ancestors, deliveredAncestors: progress.deliveredAncestors }
        : {}),
    },
  };
}

function applyReject(
  doc: OrgTasksDocument,
  mutation: RejectOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  assertAcceptanceTodoDeclaration(doc);
  const target = findTask(doc, mutation.taskId);
  const execution = evaluateOrgTaskExecution(doc);
  const node = execution.byId.get(target.task.id);
  if (!node || node.role !== 'leaf') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is a parent task and cannot be rejected; reject its leaf tasks instead.`,
      'parent_task_not_rejectable'
    );
  }
  if (target.task.state !== 'VERIFY') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is ${target.task.state}; only a VERIFY task can be rejected.`,
      'task_not_verify'
    );
  }
  const reason = mutation.reason.trim();
  if (!reason) {
    throw new OrgTaskEditError(
      `Rejecting task '${target.task.id}' requires a non-empty --reason.`,
      'missing_rejection_reason'
    );
  }
  let recorder: string;
  try {
    recorder = validateOrgTaskAcceptanceRecorder(target.task, mutation.recorder);
  } catch (error) {
    rethrowAcceptanceError(error);
  }
  const criteriaSha256 = node.delivery.evidence?.criteriaSha256 ?? null;
  if (criteriaSha256 === null) {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' cannot be rejected without acceptance criteria.`,
      'missing_criteria',
      { fix: `Add acceptance criteria with 'tspec task edit id:${target.task.id} --criteria "..."'.` }
    );
  }

  const recordedAt = validateIsoTimestamp(mutation.recordedAt ?? new Date().toISOString());
  const summary = deriveEvidenceSummary(reason);
  const linesWithDoing = [...doc.lines];
  linesWithDoing[target.headingLine] = setTaskHeadingState(
    linesWithDoing[target.headingLine],
    'DOING',
    doc.eol
  );
  const nextLines = appendEvidenceLinesToTask(linesWithDoing, target, {
    result: 'fail',
    recordedAt,
    summary,
    criteriaSha256,
    body: reason,
    recorder,
    eol: doc.eol,
  });

  const nextExecution = evaluateOrgTaskExecution(
    parseOrgTasksDocument(serializeDocument(nextLines, { ...doc, wasEmpty: false }), doc.sourcePath)
  );
  const progress = deriveAncestorProgress(nextExecution, node.ancestorIds);
  return {
    nextLines,
    changed: true,
    summary: `Rejected task '${target.task.id}' back to DOING (recorder: ${recorder})`,
    details: {
      taskId: target.task.id,
      state: 'DOING',
      recorder,
      reason,
      criteriaSha256,
      recordedAt,
      summary,
      ...(progress.ancestors.length
        ? { ancestors: progress.ancestors, deliveredAncestors: progress.deliveredAncestors }
        : {}),
    },
  };
}

function isDatedMutation(mutation: OrgTaskMutation): mutation is Extract<
  OrgTaskMutation,
  { type: 'evidence' | 'accept' | 'reject' | 'reopen' | 'unstart' | 'cancel' | 'abort' }
> {
  return (
    mutation.type === 'evidence' ||
    mutation.type === 'accept' ||
    mutation.type === 'reject' ||
    mutation.type === 'reopen' ||
    mutation.type === 'unstart' ||
    mutation.type === 'cancel' ||
    mutation.type === 'abort'
  );
}

function cancellationLines(doc: OrgTasksDocument, task: OrgTaskStructure, reason: string, recordedAt: string) {
  return [
    makeLine(`${'*'.repeat(task.level + 1)} ${ORG_TASK_CANCELLATION}`, doc.eol),
    makeLine(`Recorded at: ${recordedAt}`, doc.eol),
    ...textToLines(reason, doc.eol),
  ];
}

function applyCancel(
  doc: OrgTasksDocument,
  mutation: Extract<OrgTaskMutation, { type: 'cancel' }>
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  const reason = mutation.reason?.trim() ?? '';
  if (!reason) {
    throw new OrgTaskEditError(
      'Cancellation requires a non-empty reason.',
      'missing_cancellation_reason'
    );
  }

  const target = findTask(doc, mutation.taskId);
  const beforeExecution = evaluateOrgTaskExecution(doc);
  const node = beforeExecution.byId.get(target.task.id);
  if (!node || node.role !== 'leaf') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is a parent task and cannot be cancelled directly; cancel its open leaf tasks instead.`,
      'parent_task_not_cancellable'
    );
  }
  if (target.task.state === 'DONE') {
    throw new OrgTaskEditError(
      'Reopen a DONE task before cancelling it.',
      'task_done'
    );
  }
  if (target.task.state === 'CANCELLED') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is already CANCELLED and cannot be cancelled again.`,
      'already_cancelled'
    );
  }

  const recordedAt = validateIsoTimestamp(mutation.recordedAt ?? new Date().toISOString());
  const linesWithCancelled = [...doc.lines];
  linesWithCancelled[target.headingLine] = setTaskHeadingState(
    linesWithCancelled[target.headingLine],
    'CANCELLED',
    doc.eol
  );
  const cancellationSection = target.sections.find(
    (section) => section.kind === 'cancellation'
  );
  let nextLines: OrgLine[];
  if (cancellationSection) {
    const trailingBlank = trailingBlankLinesCount(
      linesWithCancelled,
      cancellationSection.contentStartLine,
      cancellationSection.endLine
    );
    const insertAt = cancellationSection.endLine - trailingBlank;
    nextLines = replaceLineSpan(
      linesWithCancelled,
      insertAt,
      insertAt,
      [makeLine(`Cancelled at: ${recordedAt}`, doc.eol), ...textToLines(reason, doc.eol)]
    );
  } else {
    const trailingBlank = trailingBlankLinesCount(
      linesWithCancelled,
      target.startLine,
      target.endLine
    );
    const insertAt = target.endLine - trailingBlank;
    nextLines = replaceLineSpan(
      linesWithCancelled,
      insertAt,
      insertAt,
      cancellationLines(doc, target, reason, recordedAt)
    );
  }

  const afterExecution = evaluateOrgTaskExecution(
    parseOrgTasksDocument(serializeDocument(nextLines, { ...doc, wasEmpty: false }), doc.sourcePath)
  );
  const ancestorProgress = deriveAncestorProgress(afterExecution, node.ancestorIds);
  const impactedIds = new Set([target.task.id, ...node.ancestorIds]);
  const ancestorSet = new Set(node.ancestorIds);
  const affectedDownstream = afterExecution.nodes.flatMap((afterNode) => {
    if (
      afterNode.taskId === target.task.id ||
      ancestorSet.has(afterNode.taskId) ||
      afterNode.state === 'CANCELLED' ||
      afterNode.delivery.cancelled ||
      afterNode.delivery.delivered
    ) {
      return [];
    }
    const beforeNode = beforeExecution.byId.get(afterNode.taskId);
    const blockedByImpacted = afterNode.entry.blockedBy.some((b) =>
      impactedIds.has(b.dependencyId)
    );
    const beforeBlockerKeys = new Set(
      beforeNode?.entry.blockedBy.map((b) =>
        JSON.stringify([b.sourceTaskId, b.dependencyId, b.reason])
      ) ?? []
    );
    const newlyBlocked = Boolean(beforeNode?.entry.ready && !afterNode.entry.ready);
    const lostDelivery = Boolean(beforeNode?.delivery.delivered && !afterNode.delivery.delivered);
    const gainedBlocker = afterNode.entry.blockedBy.some(
      (b) => !beforeBlockerKeys.has(JSON.stringify([b.sourceTaskId, b.dependencyId, b.reason]))
    );
    if (!blockedByImpacted && !newlyBlocked && !lostDelivery && !gainedBlocker) return [];
    return [
      {
        orgId: afterNode.taskId,
        position: afterNode.position,
        role: afterNode.role,
        entryReady: afterNode.entry.ready,
        delivered: afterNode.delivery.delivered,
      },
    ];
  });
  const dependentTaskIds = affectedDownstream.map((entry) => entry.orgId);

  return {
    nextLines,
    changed: true,
    summary: `Cancelled task '${target.task.id}'${dependentTaskIds.length ? ` (downstream dependents: ${dependentTaskIds.join(', ')})` : ''}`,
    details: {
      taskId: target.task.id,
      state: 'CANCELLED',
      recordedAt,
      reason,
      dependentTaskIds,
      ...(affectedDownstream.length ? { affectedDownstream } : {}),
      ...(ancestorProgress.ancestors.length
        ? {
            ancestors: ancestorProgress.ancestors,
            deliveredAncestors: ancestorProgress.deliveredAncestors,
          }
        : {}),
    },
  };
}

function applyAbort(
  doc: OrgTasksDocument,
  mutation: AbortOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  const reason = mutation.reason?.trim() ?? '';
  if (!reason) {
    throw new OrgTaskEditError('Abort requires a non-empty reason.', 'missing_abort_reason');
  }

  const target = findTask(doc, mutation.taskId);
  const beforeExecution = evaluateOrgTaskExecution(doc);
  const node = beforeExecution.byId.get(target.task.id);
  if (!node || node.role !== 'leaf') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is a parent task and cannot be aborted directly; abort one of its unfinished leaf tasks instead.`,
      'parent_task_not_abortable'
    );
  }
  if (target.task.state === 'DONE') {
    throw new OrgTaskEditError('Abort only accepts unfinished leaf tasks; reopen a DONE task first.', 'task_done');
  }
  if (target.task.state === 'CANCELLED') {
    throw new OrgTaskEditError('Abort only accepts unfinished leaf tasks; this task is CANCELLED.', 'task_cancelled');
  }
  if (target.task.state === 'ABORTED') {
    throw new OrgTaskEditError(`Task '${target.task.id}' is already ABORTED.`, 'already_aborted');
  }

  const recordedAt = validateIsoTimestamp(mutation.recordedAt ?? new Date().toISOString());
  const nextLines = [...doc.lines];
  nextLines[target.headingLine] = setTaskHeadingState(nextLines[target.headingLine], 'ABORTED', doc.eol);
  const existingCancellation = target.sections.find((section) => section.kind === 'cancellation');
  if (existingCancellation) {
    const trailingBlank = trailingBlankLinesCount(
      nextLines,
      existingCancellation.contentStartLine,
      existingCancellation.endLine
    );
    const insertAt = existingCancellation.endLine - trailingBlank;
    nextLines.splice(
      insertAt,
      0,
      makeLine(`Aborted at: ${recordedAt}`, doc.eol),
      ...textToLines(reason, doc.eol)
    );
  } else {
    const trailingBlank = trailingBlankLinesCount(nextLines, target.startLine, target.endLine);
    const insertAt = target.endLine - trailingBlank;
    nextLines.splice(
      insertAt,
      0,
      ...cancellationLines(doc, target, reason, recordedAt)
    );
  }

  const afterExecution = evaluateOrgTaskExecution(
    parseOrgTasksDocument(serializeDocument(nextLines, { ...doc, wasEmpty: false }), doc.sourcePath)
  );
  const ancestorProgress = deriveAncestorProgress(afterExecution, node.ancestorIds);
  const impactedIds = new Set([target.task.id, ...node.ancestorIds]);
  const ancestorSet = new Set(node.ancestorIds);
  const affectedDownstream = afterExecution.nodes.flatMap((afterNode) => {
    if (
      afterNode.taskId === target.task.id ||
      ancestorSet.has(afterNode.taskId) ||
      afterNode.state === 'CANCELLED' ||
      afterNode.delivery.cancelled ||
      afterNode.delivery.delivered
    ) {
      return [];
    }
    const beforeNode = beforeExecution.byId.get(afterNode.taskId);
    const blockedByImpacted = afterNode.entry.blockedBy.some((b) =>
      impactedIds.has(b.dependencyId)
    );
    const newlyBlocked = Boolean(beforeNode?.entry.ready && !afterNode.entry.ready);
    if (!blockedByImpacted && !newlyBlocked) return [];
    return [
      {
        orgId: afterNode.taskId,
        position: afterNode.position,
        role: afterNode.role,
        entryReady: afterNode.entry.ready,
        delivered: afterNode.delivery.delivered,
      },
    ];
  });
  const dependentTaskIds = affectedDownstream.map((entry) => entry.orgId);

  return {
    nextLines,
    changed: true,
    summary: `Aborted task '${target.task.id}'${dependentTaskIds.length ? ` (downstream dependents: ${dependentTaskIds.join(', ')})` : ''}`,
    details: {
      taskId: target.task.id,
      state: 'ABORTED',
      recordedAt,
      reason,
      dependentTaskIds,
      ...(affectedDownstream.length ? { affectedDownstream } : {}),
      ...(ancestorProgress.ancestors.length
        ? {
            ancestors: ancestorProgress.ancestors,
            deliveredAncestors: ancestorProgress.deliveredAncestors,
          }
        : {}),
    },
  };
}

function applyReopen(
  doc: OrgTasksDocument,
  mutation: ReopenOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  const target = findTask(doc, mutation.taskId);
  const beforeExecution = evaluateOrgTaskExecution(doc);
  const node = beforeExecution.byId.get(target.task.id);
  if (!node || node.role !== 'leaf') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is a parent task and cannot be reopened directly; reopen one of its DONE leaf tasks instead.`,
      'parent_task_not_reopenable'
    );
  }
  const wasAborted = target.task.state === 'ABORTED';
  if (target.task.state !== 'DONE' && !wasAborted) {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is currently ${target.task.state} and cannot be reopened.`,
      'task_not_done'
    );
  }
  if (mutation.continue) {
    throwIfEntryBlocked(beforeExecution, node);
  }

  const recordedAt = validateIsoTimestamp(mutation.recordedAt ?? new Date().toISOString());
  const reasonBody = mutation.reason?.trim() || 'Reopened for rework';
  const summary = deriveEvidenceSummary(reasonBody);
  const criteriaSha256 = node.delivery.evidence?.criteriaSha256 ?? null;
  const nextState: OrgTaskState = mutation.continue || wasAborted ? 'DOING' : 'TODO';

  const linesWithNextState = [...doc.lines];
  linesWithNextState[target.headingLine] = setTaskHeadingState(
    linesWithNextState[target.headingLine],
    nextState,
    doc.eol
  );

  const nextLines = appendEvidenceLinesToTask(linesWithNextState, target, {
    result: 'reopened',
    recordedAt,
    summary,
    criteriaSha256,
    body: reasonBody,
    eol: doc.eol,
  });

  const afterExecution = evaluateOrgTaskExecution(
    parseOrgTasksDocument(serializeDocument(nextLines, { ...doc, wasEmpty: false }), doc.sourcePath)
  );
  const ancestorProgress = deriveAncestorProgress(afterExecution, node.ancestorIds);
  const invalidatedAncestors = ancestorProgress.ancestors
    .filter(
      (entry) =>
        beforeExecution.byId.get(entry.orgId)?.delivery.delivered === true && !entry.delivered
    )
    .map((entry) => entry.orgId);

  const ancestorSet = new Set(node.ancestorIds);
  const affectedDownstream = afterExecution.nodes.flatMap((afterNode) => {
    if (afterNode.taskId === target.task.id || ancestorSet.has(afterNode.taskId)) return [];
    const beforeNode = beforeExecution.byId.get(afterNode.taskId);
    if (!beforeNode) return [];
    const beforeBlockerKeys = new Set(
      beforeNode.entry.blockedBy.map((b) => JSON.stringify([b.sourceTaskId, b.dependencyId, b.reason]))
    );
    const newlyBlocked = beforeNode.entry.ready && !afterNode.entry.ready;
    const lostDelivery = beforeNode.delivery.delivered && !afterNode.delivery.delivered;
    const gainedBlocker = afterNode.entry.blockedBy.some(
      (b) => !beforeBlockerKeys.has(JSON.stringify([b.sourceTaskId, b.dependencyId, b.reason]))
    );
    if (!newlyBlocked && !lostDelivery && !gainedBlocker) return [];
    return [
      {
        orgId: afterNode.taskId,
        position: afterNode.position,
        role: afterNode.role,
        entryReady: afterNode.entry.ready,
        delivered: afterNode.delivery.delivered,
      },
    ];
  });
  const dependentTaskIds = affectedDownstream.map((entry) => entry.orgId);

  return {
    nextLines,
    changed: true,
    summary: `Reopened task '${target.task.id}' to ${nextState}${dependentTaskIds.length ? ` (downstream dependents: ${dependentTaskIds.join(', ')})` : ''}`,
    details: {
      taskId: target.task.id,
      state: nextState,
      ...(mutation.continue ? { continue: true } : {}),
      ...(mutation.continue || wasAborted ? { guidance: TASK_START_GUIDANCE } : {}),
      criteriaSha256,
      recordedAt,
      reason: reasonBody,
      dependentTaskIds,
      ...(affectedDownstream.length ? { affectedDownstream } : {}),
      ...(ancestorProgress.ancestors.length
        ? {
            ancestors: ancestorProgress.ancestors,
            deliveredAncestors: ancestorProgress.deliveredAncestors,
            invalidatedAncestors,
          }
        : {}),
    },
  };
}

function applyUnstart(
  doc: OrgTasksDocument,
  mutation: UnstartOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  const target = findTask(doc, mutation.taskId);
  const beforeExecution = evaluateOrgTaskExecution(doc);
  const node = beforeExecution.byId.get(target.task.id);
  if (!node || node.role !== 'leaf') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is a parent task and cannot be returned to TODO directly; return one of its leaf tasks instead.`,
      'parent_task_not_unstartable'
    );
  }

  const fromState = target.task.state;
  if (fromState !== 'DOING' && fromState !== 'ABORTED') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is currently ${fromState}; only DOING or ABORTED leaf tasks can return to TODO.`,
      'task_not_doing'
    );
  }
  if (fromState === 'DOING' && mutation.force !== true) {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is DOING and may still have an active worker. Stop its orch run and lease, then pass --force to return it to TODO.`,
      'task_in_progress',
      { fix: `Run 'tspec task unstart ${target.task.id} --reason "..." --force' after the worker stops.` }
    );
  }

  const reasonBody = mutation.reason.trim();
  if (!reasonBody) {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' needs a non-empty --reason explaining why it returns to TODO.`,
      'empty_unstart_reason'
    );
  }

  const recordedAt = validateIsoTimestamp(mutation.recordedAt ?? new Date().toISOString());
  const summary = deriveEvidenceSummary(reasonBody);
  const criteriaSha256 = node.delivery.evidence?.criteriaSha256 ?? null;
  const nextState: OrgTaskState = 'TODO';

  const linesWithNextState = [...doc.lines];
  linesWithNextState[target.headingLine] = setTaskHeadingState(
    linesWithNextState[target.headingLine],
    nextState,
    doc.eol
  );

  const nextLines = appendEvidenceLinesToTask(linesWithNextState, target, {
    result: 'reopened',
    recordedAt,
    summary,
    criteriaSha256,
    body: reasonBody,
    eol: doc.eol,
  });

  const afterExecution = evaluateOrgTaskExecution(
    parseOrgTasksDocument(serializeDocument(nextLines, { ...doc, wasEmpty: false }), doc.sourcePath)
  );
  const ancestorProgress = deriveAncestorProgress(afterExecution, node.ancestorIds);
  const invalidatedAncestors = ancestorProgress.ancestors
    .filter(
      (entry) =>
        beforeExecution.byId.get(entry.orgId)?.delivery.delivered === true && !entry.delivered
    )
    .map((entry) => entry.orgId);

  const ancestorSet = new Set(node.ancestorIds);
  const affectedDownstream = afterExecution.nodes.flatMap((afterNode) => {
    if (afterNode.taskId === target.task.id || ancestorSet.has(afterNode.taskId)) return [];
    const beforeNode = beforeExecution.byId.get(afterNode.taskId);
    if (!beforeNode) return [];
    const beforeBlockerKeys = new Set(
      beforeNode.entry.blockedBy.map((b) => JSON.stringify([b.sourceTaskId, b.dependencyId, b.reason]))
    );
    const newlyBlocked = beforeNode.entry.ready && !afterNode.entry.ready;
    const lostDelivery = beforeNode.delivery.delivered && !afterNode.delivery.delivered;
    const gainedBlocker = afterNode.entry.blockedBy.some(
      (b) => !beforeBlockerKeys.has(JSON.stringify([b.sourceTaskId, b.dependencyId, b.reason]))
    );
    if (!newlyBlocked && !lostDelivery && !gainedBlocker) return [];
    return [
      {
        orgId: afterNode.taskId,
        position: afterNode.position,
        role: afterNode.role,
        entryReady: afterNode.entry.ready,
        delivered: afterNode.delivery.delivered,
      },
    ];
  });
  const dependentTaskIds = affectedDownstream.map((entry) => entry.orgId);

  return {
    nextLines,
    changed: true,
    summary: `Returned task '${target.task.id}' from ${fromState} to TODO${dependentTaskIds.length ? ` (downstream dependents: ${dependentTaskIds.join(', ')})` : ''}`,
    details: {
      taskId: target.task.id,
      state: nextState,
      fromState,
      ...(mutation.force ? { force: true } : {}),
      criteriaSha256,
      recordedAt,
      reason: reasonBody,
      dependentTaskIds,
      ...(affectedDownstream.length ? { affectedDownstream } : {}),
      ...(ancestorProgress.ancestors.length
        ? {
            ancestors: ancestorProgress.ancestors,
            deliveredAncestors: ancestorProgress.deliveredAncestors,
            invalidatedAncestors,
          }
        : {}),
    },
  };
}

function previewOrgId(seed: string, index: number): string {
  const hex = createHash('sha256').update(`${seed}:${index}`).digest('hex').slice(0, 32);
  const variant = ((Number.parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}

const NATIVE_STATE_DIRECTIVE = '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED';

function applyCreate(doc: OrgTasksDocument, mutation: CreateOrgTaskMutation, seed: string) {
  validateSingleLineTitle(mutation.title);
  const anchorSide: 'before' | 'after' | undefined =
    mutation.before !== undefined ? 'before' : mutation.after !== undefined ? 'after' : undefined;
  const anchorSelector = anchorSide === 'before' ? mutation.before : mutation.after;
  const anchorTask =
    anchorSelector === undefined ? undefined : findTask(doc, anchorSelector);
  let level: number;
  let insertAt: number;
  let position: string;
  let parentPosition: string | undefined;
  if (anchorTask) {
    // The anchor decides parent, level, and insertion line, exactly as it does
    // for `task move`; the new task therefore becomes the anchor's sibling.
    const placement = resolveMovePlacement(doc, {
      ...(mutation.before !== undefined ? { before: mutation.before } : {}),
      ...(mutation.after !== undefined ? { after: mutation.after } : {}),
    });
    parentPosition =
      anchorTask.task.parentId === undefined
        ? undefined
        : doc.tasks.find(({ task }) => task.id === anchorTask.task.parentId)?.task.position;
    const parentCheck = checkOpenOrgTaskParent(parentPosition, doc, { reopenDoneParent: true });
    if (!parentCheck.valid) {
      throw new OrgTaskEditError(parentCheck.message, parentCheck.code, {
        ...(parentCheck.fix !== undefined ? { fix: parentCheck.fix } : {}),
      });
    }
    const anchorSlot = Number(anchorTask.task.position?.split('.').at(-1));
    if (!Number.isInteger(anchorSlot)) {
      throw new OrgTaskEditError(
        `Cannot anchor a new task on '${anchorTask.task.id}': it has no document position.`,
        'invalid_position'
      );
    }
    level = placement.targetLevel;
    insertAt = placement.insertAt;
    position = orgTaskPosition(
      parentPosition,
      anchorSide === 'before' ? anchorSlot - 1 : anchorSlot
    );
  } else {
    const placement = checkOrgTaskPosition(doc, mutation.id, { reopenDoneParent: true });
    if (!placement.valid) {
      throw new OrgTaskEditError(placement.message, placement.code, {
        ...(placement.fix !== undefined ? { fix: placement.fix } : {}),
      });
    }
    level = placement.level;
    insertAt = placement.insertAt;
    position = placement.position;
    parentPosition = placement.parentPosition;
  }
  const id = previewOrgId(seed, 0);
  const usedHandles = new Set(doc.tasks.flatMap(({ task }) => (task.handle ? [task.handle] : [])));
  const handle = mutation.handle !== undefined
    ? claimOrgTaskHandle(mutation.handle, id, usedHandles)
    : allocateOrgTaskHandle(mutation.title, id, usedHandles);
  const task = buildTaskLines(level, doc.eol, {
    id,
    handle,
    title: mutation.title,
    description: mutation.description,
    criteria: mutation.criteria,
    dependsOn: mutation.dependsOn,
    files: mutation.files,
    resources: mutation.resources,
    driver: mutation.driver,
    priority: mutation.priority,
    workflow: workflowPropertyUpdates(mutation),
  });
  let nextLines = replaceLineSpan(doc.lines, insertAt, insertAt, task);
  if (doc.lines.every(({ text }) => !text.trim())) {
    nextLines = [
      makeLine('#+TITLE: Tasks', doc.eol),
      makeLine('#+STARTUP: num', doc.eol),
      makeLine(`#+${ORG_TASK_MODEL_DIRECTIVE}: ${ORG_TASK_MODEL_WORKFLOW_V1}`, doc.eol),
      makeLine(NATIVE_STATE_DIRECTIVE, doc.eol),
      makeLine('', doc.eol),
      ...task,
    ];
  } else if (!doc.lines.slice(0, doc.firstHeadingLine).some(({ text }) => /^#\+TODO:/i.test(text.trim()))) {
    nextLines.splice(doc.firstHeadingLine, 0, makeLine(NATIVE_STATE_DIRECTIVE, doc.eol));
  }
  return {
    nextLines,
    summary: `Created task at '${position}'`,
    details: {
      position,
      orgId: id,
      handle,
      ...(parentPosition !== undefined ? { parentPosition } : {}),
      ...(mutation.before !== undefined ? { before: mutation.before } : {}),
      ...(mutation.after !== undefined ? { after: mutation.after } : {}),
      ...(anchorTask ? { anchorPosition: anchorTask.task.position } : {}),
    },
  };
}

function isIdentitySelector(selector: string, taskHandle: string | undefined): boolean {
  return (
    selector.startsWith('id:') ||
    selector.startsWith(ORG_TASK_HANDLE_SELECTOR_PREFIX) ||
    (taskHandle !== undefined && selector === taskHandle)
  );
}

function resolveMutationSelectors(doc: OrgTasksDocument, mutation: OrgTaskMutation) {
  const index = indexOrgTasks(doc.tasks.map(({ task }) => task));
  let usesPosition = false;
  let positionalField: string | undefined;
  const resolveIdentity = (selector: string) => {
    const resolution = index.resolveSelector(selector);
    if (resolution.status === 'ambiguous') {
      throw new OrgTaskEditError(
        `Task selector '${selector}' is ambiguous in ${doc.sourcePath}.`,
        'task_not_found',
        { fix: 'Use the stable handle or the full id:<uuid> selector.' }
      );
    }
    if (resolution.status !== 'found') {
      throw new OrgTaskEditError(`Task '${selector}' not found in ${doc.sourcePath}.`, 'task_not_found');
    }
    return resolution.task;
  };
  const resolve = (selector: string, field: string) => {
    const task = resolveIdentity(selector);
    if (!isIdentitySelector(selector, task.handle)) {
      usesPosition = true;
      positionalField ??= field;
    }
    return task.id;
  };
  const resolveDependency = (selector: string, field: string) => {
    if (selector.startsWith(ORG_TASK_TAG_DEPENDENCY_PREFIX)) {
      const tagSlug = selector.slice(ORG_TASK_TAG_DEPENDENCY_PREFIX.length);
      if (!isValidTaskSlug(tagSlug)) {
        throw new OrgTaskEditError(
          `Invalid ${field} '${selector}': expected tag:<slug>.`,
          'invalid_task_id'
        );
      }
      return selector;
    }
    const taskId = resolve(selector, field);
    const isSelectorLikeTaskId = [
      ORG_TASK_TAG_DEPENDENCY_PREFIX,
      ORG_TASK_HANDLE_SELECTOR_PREFIX,
      'id:',
    ].some((prefix) => taskId.startsWith(prefix));
    return isSelectorLikeTaskId ? `id:${taskId}` : taskId;
  };
  const list = (selectors: string[] | undefined, field: string) =>
    selectors?.map((selector) => resolveDependency(selector, field));
  let resolved: OrgTaskMutation;
  switch (mutation.type) {
    case 'start-next':
    case 'start-runnable':
    case 'claim':
      resolved = mutation;
      break;
    case 'create':
      resolved = {
        ...mutation,
        dependsOn: list(mutation.dependsOn, '--depends-on'),
        ...(mutation.before !== undefined ? { before: resolve(mutation.before, '--before') } : {}),
        ...(mutation.after !== undefined ? { after: resolve(mutation.after, '--after') } : {}),
      };
      break;
    case 'reorder':
      resolved = { ...mutation, taskIds: mutation.taskIds.map((selector) => resolve(selector, 'taskIds')) };
      break;
    case 'move':
      resolved = {
        ...mutation,
        taskId: resolve(mutation.taskId, 'task selector'),
        before: mutation.before && resolve(mutation.before, '--before'),
        after: mutation.after && resolve(mutation.after, '--after'),
      };
      break;
    case 'edit':
      resolved = {
        ...mutation,
        taskId: resolve(mutation.taskId, 'task selector'),
        dependsOn: list(mutation.dependsOn, '--depends-on'),
      };
      break;
    case 'split': {
      const partLabels = new Set(mutation.parts.map((part) => part.id));
      resolved = {
        ...mutation,
        taskId: resolve(mutation.taskId, 'task selector'),
        parts: mutation.parts.map((part) => ({
          ...part,
          dependsOn: part.dependsOn?.map((dep) => (partLabels.has(dep) ? dep : resolveDependency(dep, '--depends-on'))),
        })),
        redirects: mutation.redirects?.map((entry) => ({ ...entry, taskId: resolve(entry.taskId, '--redirect') })),
      };
      break;
    }
    default:
      resolved = { ...mutation, taskId: resolve(mutation.taskId, 'task selector') };
  }
  return { resolved, usesPosition, positionalField };
}

function collectMutatedTaskIds(
  mutation: OrgTaskMutation,
  details: Record<string, unknown>
): string[] {
  const ids = new Set<string>();
  if ('taskId' in mutation && typeof mutation.taskId === 'string') {
    ids.add(mutation.taskId);
  }
  if (mutation.type === 'claim') {
    for (const taskId of mutation.taskIds) ids.add(taskId);
  }
  if (mutation.type === 'create' && typeof details.orgId === 'string') {
    ids.add(details.orgId);
  }
  for (const key of ['started', 'claimed'] as const) {
    const entries = details[key];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry === null || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const taskId = record.orgId ?? record.taskId;
      if (typeof taskId === 'string') ids.add(taskId);
    }
  }
  return [...ids];
}

interface MaterializedAncestorRepair {
  orgId: string;
  from: OrgTaskState;
  to: OrgTaskState;
}

function repairMaterializedAncestorsForIds(
  candidateContent: string,
  sourcePath: string,
  mutatedTaskIds: readonly string[],
  beforeDoc: OrgTasksDocument
): { content: string; repairs: MaterializedAncestorRepair[] } {
  const nextDoc = parseCandidateTasksDocument(candidateContent, sourcePath);
  const nextGraph = evaluateOrgTaskExecution(nextDoc);
  const beforeNodeById = new Map(
    evaluateOrgTaskExecution(beforeDoc).nodes.map((node) => [node.taskId, node])
  );
  const ancestorIds = new Set<string>();
  for (const taskId of mutatedTaskIds) {
    const node = nextGraph.byId.get(taskId) ?? beforeNodeById.get(taskId);
    if (!node) continue;
    for (const ancestorId of node.ancestorIds) ancestorIds.add(ancestorId);
  }
  if (ancestorIds.size === 0) return { content: candidateContent, repairs: [] };

  const nextLines = nextDoc.lines.slice();
  const repairs: MaterializedAncestorRepair[] = [];
  for (const ancestorId of ancestorIds) {
    const node = nextGraph.byId.get(ancestorId);
    if (!node || node.role !== 'parent' || node.state === node.materializedState) continue;
    const structure = nextDoc.tasks.find((entry) => entry.task.id === ancestorId);
    if (!structure) continue;
    nextLines[structure.headingLine] = setTaskHeadingState(
      nextLines[structure.headingLine],
      node.materializedState,
      nextDoc.eol
    );
    repairs.push({ orgId: ancestorId, from: node.state, to: node.materializedState });
  }
  if (repairs.length === 0) return { content: candidateContent, repairs };

  return {
    content: serializeDocument(nextLines, {
      hasBom: nextDoc.hasBom,
      eol: nextDoc.eol,
      trailingNewline: nextDoc.trailingNewline,
      wasEmpty: false,
    }),
    repairs,
  };
}

function repairMaterializedAncestors(
  candidateContent: string,
  sourcePath: string,
  mutation: OrgTaskMutation,
  details: Record<string, unknown>,
  beforeDoc: OrgTasksDocument
): { content: string; repairs: MaterializedAncestorRepair[] } {
  return repairMaterializedAncestorsForIds(
    candidateContent,
    sourcePath,
    collectMutatedTaskIds(mutation, details),
    beforeDoc
  );
}

function planOrgTaskMutationInternal(
  content: string,
  sourcePath: string,
  mutation: OrgTaskMutation,
  commit?: { previewHash?: string }
): {
  plan: OrgTaskMutationPlan;
  beforeDoc?: OrgTasksDocument;
  affectedTaskIds?: string[];
  nextDoc: OrgTasksDocument;
  nextGraph?: OrgTaskExecutionGraph;
} {
  const generatedTimestamp = isDatedMutation(mutation) && mutation.recordedAt === undefined;
  const previewTimestamp = generatedTimestamp ? commit?.previewHash?.split('@')[1] : undefined;
  const input = previewTimestamp !== undefined && isDatedMutation(mutation)
    ? { ...mutation, recordedAt: previewTimestamp }
    : mutation;
  const request = normalizeMutation(input);
  const snapshotHash = computeSnapshotHash(content);
  const timestamp = generatedTimestamp && isDatedMutation(request)
    ? `@${request.recordedAt}`
    : '';
  const doc =
    request.type === 'create'
      ? parseOrgTasksDocumentOrEmpty(content, sourcePath)
      : parseOrgTasksDocument(content, sourcePath);
  const seed = request.type === 'create' || request.type === 'split'
    ? commit?.previewHash?.match(/^[a-f0-9]{64}@([a-f0-9]{32})$/)?.[1] ?? randomBytes(16).toString('hex')
    : undefined;
  const previewHash = seed === undefined
    ? computePreviewHash(snapshotHash, request) + timestamp
    : `${createHash('sha256').update(computePreviewHash(snapshotHash, request)).update(seed).digest('hex')}@${seed}`;
  if (commit?.previewHash !== undefined && previewHash !== commit.previewHash) {
    throw new OrgTaskEditError(
      `Preview hash mismatch for ${sourcePath}: the file or mutation parameters changed since preview.`,
      'preview_hash_mismatch',
      { fix: 'Re-run with --preview to inspect the current diff and obtain a fresh previewHash.' }
    );
  }
  const { resolved: normalized, usesPosition, positionalField } = resolveMutationSelectors(doc, request);
  if (usesPosition && commit && commit.previewHash === undefined) {
    const field = positionalField ?? 'task selector';
    throw new OrgTaskEditError(
      `Writing with the positional ${field} '${field === '--depends-on' ? 'value' : 'selector'}' requires --preview and a matching --preview-hash. Step 1: re-run with --preview to get previewHash; step 2: re-run with --preview-hash <hash> (or pass id:<org-id> for ${field}).`,
      'position_preview_required',
      {
        fix: `Step 1: re-run the same command with --preview; step 2: re-run with --preview-hash <hash> (or use id:<org-id> for ${field}).`,
      }
    );
  }

  let applied: {
    nextLines: OrgLine[];
    summary: string;
    changed?: boolean;
    details: Record<string, unknown>;
  };
  switch (normalized.type) {
    case 'create':
      applied = applyCreate(doc, normalized, seed!);
      break;
    case 'edit':
      applied = applyEdit(doc, normalized);
      break;
    case 'remove':
      applied = applyRemove(doc, normalized);
      break;
    case 'reorder':
      applied = applyReorder(doc, normalized);
      break;
    case 'move':
      applied = applyMove(doc, normalized);
      break;
    case 'split':
      if (commit && commit.previewHash === undefined) {
        const example = `tspec task split id:${normalized.taskId} --change <name> --mode ${normalized.mode ?? 'children'} --into '{"id":"a","title":"Part A","criteria":"Tests pass"}' --into '{"id":"b","title":"Part B","criteria":"Tests pass"}' --preview`;
        throw new OrgTaskEditError(
          `Splitting a task requires --preview and a matching --preview-hash. Step 1: run '${example}'; step 2: re-run with --preview-hash <hash>.`,
          'split_preview_required',
          {
            fix: `Step 1: run '${example}'; step 2: re-run with --preview-hash <hash>.`,
          }
        );
      }
      applied = applySplit(doc, normalized, seed!);
      break;
    case 'evidence':
      applied = applyEvidence(doc, normalized);
      break;
    case 'start':
    case 'start-next':
      applied = normalized.type === 'start' ? applyStart(doc, normalized.taskId) : applyStartNext(doc);
      if (!commit && applied.details.guidance) {
        const { guidance: _guidance, ...details } = applied.details;
        applied = { ...applied, details };
      }
      break;
    case 'start-runnable':
      applied = applyStartRunnable(doc);
      if (!commit) {
        const started = (applied.details.started as Array<Record<string, unknown>>).map(
          ({ guidance: _guidance, ...rest }) => rest
        );
        applied = { ...applied, details: { ...applied.details, started } };
      }
      break;
    case 'claim':
      applied = applyClaim(doc, normalized, snapshotHash);
      if (!commit) {
        const claimed = (applied.details.claimed as Array<Record<string, unknown>>).map(
          ({ guidance: _guidance, ...rest }) => rest
        );
        applied = { ...applied, details: { ...applied.details, claimed } };
      }
      break;
    case 'submit':
      applied = applySubmit(doc, normalized);
      break;
    case 'accept':
      applied = applyAccept(doc, normalized);
      break;
    case 'reject':
      applied = applyReject(doc, normalized);
      break;
    case 'cancel':
      applied = applyCancel(doc, normalized);
      break;
    case 'abort':
      applied = applyAbort(doc, normalized);
      break;
    case 'reopen':
      applied = applyReopen(doc, normalized);
      if (!commit && applied.details.guidance) {
        const { guidance: _guidance, ...details } = applied.details;
        applied = { ...applied, details };
      }
      break;
    case 'unstart':
      applied = applyUnstart(doc, normalized);
      break;
  }

  const candidateContent =
    (applied.changed ?? true)
      ? serializeDocument(applied.nextLines, {
          hasBom: doc.hasBom,
          eol: doc.eol,
          trailingNewline: doc.trailingNewline,
          wasEmpty: content.replace(/^\uFEFF/, '') === '',
        })
      : content;
  const repaired = repairMaterializedAncestors(
    candidateContent,
    sourcePath,
    normalized,
    applied.details,
    doc
  );
  const nextContent = repaired.content;
  const changed = nextContent !== content;
  const { nextDoc, nextGraph } = validateCandidateSnapshot(doc, nextContent, sourcePath, normalized.type);
  // Creating under a finished parent reopens exactly that parent; report it
  // with its position so the caller cannot miss the DONE -> DOING change.
  const reopenedParents =
    normalized.type === 'create'
      ? repaired.repairs
          .filter((repair) => repair.from === 'DONE' && repair.to === 'DOING')
          .flatMap((repair) => {
            const position = nextDoc.tasks.find(({ task }) => task.id === repair.orgId)?.task.position;
            return position === undefined
              ? []
              : [{ orgId: repair.orgId, position, from: repair.from, to: repair.to }];
          })
      : [];
  const summary = reopenedParents.length
    ? `${applied.summary}. Reopened parent task ${reopenedParents
        .map((parent) => `'${parent.position}' (:ID: ${parent.orgId}) from ${parent.from} to ${parent.to}`)
        .join(', ')}.`
    : applied.summary;
  const previousPositions = new Map(doc.tasks.map(({ task }) => [task.id, task.position]));
  const positionChanges =
    normalized.type === 'move' ||
    normalized.type === 'reorder' ||
    normalized.type === 'remove' ||
    normalized.type === 'split' ||
    (normalized.type === 'create' &&
      (normalized.before !== undefined || normalized.after !== undefined))
      ? nextDoc.tasks.flatMap(({ task }) => {
          const from = previousPositions.get(task.id);
          return from === task.position ? [] : [{ orgId: task.id, from: from ?? null, to: task.position }];
        })
      : undefined;

  return {
    plan: {
      operation: normalized.type,
      snapshotHash,
      previewHash,
      nextContent,
      summary,
      preview: changed ? buildDiffPreview(content, nextContent) : '',
      changed,
      details: {
        ...applied.details,
        ...(reopenedParents.length ? { reopenedParents } : {}),
        ...(repaired.repairs.length ? { materializedAncestors: repaired.repairs } : {}),
        ...(positionChanges === undefined ? {} : { positionChanges }),
      },
    },
    beforeDoc: doc,
    ...(normalized.type === 'abort' && typeof applied.details.taskId === 'string'
      ? { affectedTaskIds: [applied.details.taskId] }
      : {}),
    nextDoc,
    ...(nextGraph ? { nextGraph } : {}),
  };
}

export function planOrgTaskMutation(
  content: string,
  sourcePath: string,
  mutation: OrgTaskMutation,
  commit?: { previewHash?: string }
): OrgTaskMutationPlan {
  return planOrgTaskMutationInternal(content, sourcePath, mutation, commit).plan;
}

const STABLE_SELECTOR_PREFIX = 'id:';

function normalizeOrgTaskBatchRequest(request: OrgTaskBatchRequest): OrgTaskBatchRequest {
  return {
    action: request.action,
    taskIds: request.taskIds.map((selector) => selector.trim()),
    ...(request.reason !== undefined ? { reason: request.reason } : {}),
  };
}

/**
 * Reject anything a batch cannot resolve before the document is read: position
 * selectors, blank selectors, empty stable IDs and repeated members.
 */
function assertValidOrgTaskBatchRequest(request: OrgTaskBatchRequest): void {
  if (
    request.action !== 'start' &&
    request.action !== 'cancel' &&
    request.action !== 'abort'
  ) {
    throw new OrgTaskEditError(
      `Invalid batch action '${String(request.action)}': expected start, cancel, or abort.`,
      'invalid_batch_request'
    );
  }
  if (request.taskIds.length === 0) {
    throw new OrgTaskEditError(
      'A task batch must name at least one stable task ID.',
      'invalid_batch_request',
      { fix: 'Pass --task id:<org-id> once per batch member.' }
    );
  }
  const blanks = request.taskIds.filter((selector) => selector === '').length;
  if (blanks > 0) {
    throw new OrgTaskEditError(
      'A task batch cannot name an empty selector.',
      'invalid_batch_request',
      { fix: 'Pass --task id:<org-id> for every batch member.' }
    );
  }
  const positional = request.taskIds.filter(
    (selector) => !selector.startsWith(STABLE_SELECTOR_PREFIX)
  );
  if (positional.length > 0) {
    throw new OrgTaskEditError(
      `A task batch only accepts stable identity selectors (id:<org-id>); got position selector${positional.length === 1 ? '' : 's'}: ${positional.join(', ')}.`,
      'batch_position_selector_rejected',
      { fix: 'Read the stable IDs from `tspec task tree --identity-ids --json` and re-run with --task id:<org-id>.' }
    );
  }
  if (request.taskIds.some((selector) => !selector.slice(STABLE_SELECTOR_PREFIX.length))) {
    throw new OrgTaskEditError(
      'A task batch cannot name an empty stable task ID.',
      'invalid_batch_request',
      { fix: 'Pass each stable ID verbatim as --task id:<org-id>.' }
    );
  }
  const duplicates = [
    ...new Set(request.taskIds.filter((selector, index) => request.taskIds.indexOf(selector) !== index)),
  ];
  if (duplicates.length > 0) {
    throw new OrgTaskEditError(
      `A task batch cannot name a task twice: ${duplicates.join(', ')}.`,
      'invalid_batch_request',
      { fix: 'Name each batch member once.' }
    );
  }
}

export function computeOrgTaskBatchPreviewHash(
  snapshotHash: string,
  request: OrgTaskBatchRequest
): string {
  const normalized = normalizeOrgTaskBatchRequest(request);
  return createHash('sha256')
    .update(
      stableStringify({
        kind: 'batch',
        snapshotHash,
        action: normalized.action,
        taskIds: normalized.taskIds,
        ...(normalized.reason !== undefined ? { reason: normalized.reason } : {}),
      }),
      'utf8'
    )
    .digest('hex');
}

/**
 * Re-derive an intermediate document from the accumulated line copy instead of
 * serializing and re-parsing it: `start` and `done` only change one heading
 * state, so patching the in-memory structure is byte-equivalent to a re-parse.
 * The batch therefore serializes the document exactly once, at the end.
 */
function withBatchTaskState(
  doc: OrgTasksDocument,
  lines: OrgLine[],
  taskId: string,
  state: OrgTaskState
): OrgTasksDocument {
  return {
    ...doc,
    lines,
    tasks: doc.tasks.map((entry) =>
      entry.task.id === taskId ? { ...entry, task: { ...entry.task, state } } : entry
    ),
  };
}

function batchItemFromError(
  selector: string,
  taskId: string,
  target: OrgTaskStructure | undefined,
  error: OrgTaskEditError
): OrgTaskBatchItem {
  return {
    selector,
    taskId,
    orgId: taskId,
    ...(target ? { position: target.task.position, title: target.task.title } : {}),
    status: 'rejected',
    code: error.diagnostic.code,
    reason: error.diagnostic.message,
    ...(error.diagnostic.fix ? { fix: error.diagnostic.fix } : {}),
  };
}

function planOrgTaskBatchInternal(
  content: string,
  sourcePath: string,
  request: OrgTaskBatchRequest,
  commit?: { previewHash?: string }
): PlannedOrgTaskEdit<OrgTaskBatchPlan> {
  const normalized = normalizeOrgTaskBatchRequest(request);
  // Stable-identity validation runs before parsing so a rejected selector never
  // reads, reshapes or rewrites the task file.
  assertValidOrgTaskBatchRequest(normalized);

  const doc = parseOrgTasksDocument(content, sourcePath);
  const snapshotHash = computeSnapshotHash(content);
  const previewHash = computeOrgTaskBatchPreviewHash(snapshotHash, normalized);
  if (commit?.previewHash !== undefined && commit.previewHash !== previewHash) {
    throw new OrgTaskEditError(
      `Preview hash mismatch for ${sourcePath}: the file or batch parameters changed since preview.`,
      'preview_hash_mismatch',
      { fix: 'Re-run with --preview to inspect the current diff and obtain a fresh previewHash.' }
    );
  }

  const items: OrgTaskBatchItem[] = [];
  const changedTaskIds: string[] = [];
  let currentDoc = doc;
  let currentLines = doc.lines;

  for (const selector of normalized.taskIds) {
    const taskId = selector.slice(STABLE_SELECTOR_PREFIX.length);
    const target = currentDoc.tasks.find((entry) => entry.task.id === taskId);
    if (!target) {
      items.push({
        selector,
        taskId,
        orgId: taskId,
        status: 'rejected',
        code: 'task_not_found',
        reason: `Task '${selector}' not found in ${sourcePath}.`,
        fix: 'Read the stable IDs from `tspec task tree --identity-ids --json` before planning the batch.',
      });
      continue;
    }

    try {
      const applied =
        normalized.action === 'start'
          ? applyStart(currentDoc, taskId)
          : normalized.action === 'cancel'
            ? applyCancel(currentDoc, {
                type: 'cancel',
                taskId,
                reason: normalized.reason ?? '',
              })
            : applyAbort(currentDoc, {
                type: 'abort',
                taskId,
                reason: normalized.reason ?? '',
              });
      items.push({
        selector,
        taskId: target.task.id,
        orgId: target.task.id,
        ...(target.task.position ? { position: target.task.position } : {}),
        title: target.task.title,
        status: applied.changed ? 'applied' : 'skipped',
        summary: applied.summary,
        details: applied.details,
      });
      if (applied.changed) {
        currentLines = applied.nextLines;
        currentDoc =
          normalized.action === 'start'
            ? withBatchTaskState(currentDoc, currentLines, target.task.id, 'DOING')
            : parseOrgTasksDocument(
                serializeDocument(currentLines, {
                  hasBom: doc.hasBom,
                  eol: doc.eol,
                  trailingNewline: doc.trailingNewline,
                  wasEmpty: content.replace(/^\uFEFF/, '') === '',
                }),
                sourcePath
              );
        changedTaskIds.push(target.task.id);
      }
    } catch (error) {
      if (!(error instanceof OrgTaskEditError)) throw error;
      items.push(batchItemFromError(selector, target.task.id, target, error));
    }
  }

  const rejected = items.filter((item) => item.status === 'rejected');
  const skipped = items.filter((item) => item.status === 'skipped');
  const appliedCount = changedTaskIds.length;
  const appliesNothing = appliedCount === 0;

  if (rejected.length > 0) {
    const first = rejected[0];
    return {
      plan: {
        operation: 'batch',
        action: normalized.action,
        snapshotHash,
        previewHash,
        // All-or-nothing: the rejected batch keeps the source bytes untouched.
        nextContent: content,
        summary: `Rejected ${rejected.length} of ${items.length} planned Org task change${items.length === 1 ? '' : 's'}`,
        preview: '',
        changed: false,
        applied: false,
        items,
        error: {
          code: first.code ?? 'batch_rejected',
          message: [
            'Cannot apply the task batch; nothing was written:',
            ...rejected.map((item) => `- ${item.reason ?? item.taskId}`),
          ].join('\n'),
          ...(first.fix ? { fix: first.fix } : {}),
        },
        details: { action: normalized.action, items, changedTaskIds, skipped },
      },
      nextDoc: doc,
    };
  }

  const candidateContent = appliesNothing
    ? content
    : serializeDocument(currentLines, {
        hasBom: doc.hasBom,
        eol: doc.eol,
        trailingNewline: doc.trailingNewline,
        wasEmpty: content.replace(/^\uFEFF/, '') === '',
      });
  const repaired = appliesNothing
    ? { content: candidateContent, repairs: [] as MaterializedAncestorRepair[] }
    : repairMaterializedAncestorsForIds(candidateContent, sourcePath, changedTaskIds, doc);
  const nextContent = repaired.content;
  const changed = nextContent !== content;
  const { nextDoc, nextGraph } = validateCandidateSnapshot(
    doc,
    nextContent,
    sourcePath,
    normalized.action
  );

  const taskNoun = `Org task${appliedCount === 1 ? '' : 's'}`;
  const actionPastLabel =
    normalized.action === 'start'
      ? 'started'
      : normalized.action === 'cancel'
        ? 'cancelled'
        : 'aborted';
  const summary = appliesNothing
    ? `No Org task ${actionPastLabel} (no changes)`
    : normalized.action === 'start'
      ? `Started ${appliedCount} ${taskNoun}`
      : normalized.action === 'cancel'
        ? `Cancelled ${appliedCount} ${taskNoun}`
        : `Aborted ${appliedCount} ${taskNoun}`;

  return {
    plan: {
      operation: 'batch',
      action: normalized.action,
      snapshotHash,
      previewHash,
      nextContent,
      summary,
      preview: changed ? buildDiffPreview(content, nextContent) : '',
      changed,
      applied: true,
      items,
      details: {
        action: normalized.action,
        items,
        changedTaskIds,
        skipped,
        ...(repaired.repairs.length ? { materializedAncestors: repaired.repairs } : {}),
      },
    },
    beforeDoc: doc,
    affectedTaskIds: changedTaskIds,
    nextDoc,
    ...(nextGraph ? { nextGraph } : {}),
  };
}

export function planOrgTaskBatch(
  content: string,
  sourcePath: string,
  request: OrgTaskBatchRequest,
  commit?: { previewHash?: string }
): OrgTaskBatchPlan {
  return planOrgTaskBatchInternal(content, sourcePath, request, commit).plan;
}

/**
 * Raise the batch rejection as the same diagnostic the single-task command
 * would report, so CLI wiring keeps error codes and exit statuses aligned.
 */
export function throwIfOrgTaskBatchRejected(plan: OrgTaskBatchPlan): void {
  if (!plan.error) return;
  throw new OrgTaskEditError(
    plan.error.message,
    plan.error.code,
    plan.error.fix ? { fix: plan.error.fix } : {}
  );
}

function makeOrgTaskLockError(kind: FileLockErrorKind, info: FileLockErrorInfo): OrgTaskEditError {
  if (kind === 'create-failed') {
    const code = (info.cause as NodeJS.ErrnoException | undefined)?.code ?? String(info.cause);
    return new OrgTaskEditError(
      `Cannot create Org tasks lock file ${info.lockPath} (${code}).`,
      'tasks_lock_create_failed',
      { fix: `Check permissions on ${path.dirname(info.lockPath)}.` }
    );
  }

  if (info.owner) {
    return new OrgTaskEditError(
      `Org tasks lock ${info.lockPath} is held by PID ${info.owner.pid} on ${info.owner.hostname} (created at ${info.owner.createdAt}).`,
      'tasks_lock_timeout',
      { fix: `Retry shortly; if PID ${info.owner.pid} exited unexpectedly, delete ${info.lockPath}.` }
    );
  }

  return new OrgTaskEditError(
    `Org tasks lock ${info.lockPath} is busy (timed out waiting for lock).`,
    'tasks_lock_timeout',
    { fix: `Retry shortly; if this persists, delete the stale lock file ${info.lockPath}.` }
  );
}

const TRANSIENT_RENAME_DELAYS_MS = [15, 30, 60, 120] as const;

async function stageOrgTaskSourceFile(
  sourcePath: string,
  nextContent: string
): Promise<StagedOrgTaskSourceFile> {
  const dirPath = path.dirname(sourcePath);
  await FileSystemUtils.createDirectory(dirPath);

  let preservedMode: number | undefined;
  try {
    preservedMode = (await fs.stat(sourcePath)).mode & 0o777;
  } catch {
    preservedMode = undefined;
  }

  const tempPath = path.join(
    dirPath,
    `.${path.basename(sourcePath)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`
  );
  const openMode = preservedMode ?? 0o666;
  const cleanup = async () => {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  };

  try {
    const handle = await fs.open(tempPath, 'wx', openMode);
    try {
      await handle.writeFile(Buffer.from(nextContent, 'utf-8'));
      if (preservedMode !== undefined) {
        await handle.chmod(preservedMode).catch(() => undefined);
      }
      try {
        await handle.sync();
      } catch (error) {
        if (
          !isNodeErrorCode(error, 'EINVAL') &&
          !isNodeErrorCode(error, 'ENOTSUP') &&
          !isNodeErrorCode(error, 'ENOSYS')
        ) {
          throw error;
        }
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
  } catch (error) {
    await cleanup();
    throw error;
  }

  return {
    sourcePath,
    tempPath,
    content: nextContent,
    cleanup,
    publish: async () => {
      let attempt = 0;
      try {
        while (true) {
          try {
            await fs.rename(tempPath, sourcePath);
            return;
          } catch (error) {
            const retryable =
              isNodeErrorCode(error, 'EPERM') ||
              isNodeErrorCode(error, 'EACCES') ||
              isNodeErrorCode(error, 'EBUSY');
            if (!retryable || attempt >= TRANSIENT_RENAME_DELAYS_MS.length) {
              throw error;
            }
            await new Promise((resolve) =>
              setTimeout(resolve, TRANSIENT_RENAME_DELAYS_MS[attempt])
            );
            attempt++;
          }
        }
      } catch (error) {
        await cleanup();
        throw error;
      }
    },
  };
}

interface OrgTaskEditPlanLike {
  changed: boolean;
  nextContent: string;
}

interface PlannedOrgTaskEdit<Plan extends OrgTaskEditPlanLike> {
  plan: Plan;
  beforeDoc?: OrgTasksDocument;
  affectedTaskIds?: string[];
  nextDoc: OrgTasksDocument;
  nextGraph?: OrgTaskExecutionGraph;
}

type CompletionReportMode = 'newly-ready' | 'blocked-downstream';

/**
 * Shared commit pipeline for one atomic task edit: one lock, one staged source
 * write and one graph refresh. Both the single-mutation and the batch entries
 * go through it, so a batch can never take more than one lock or write twice.
 */
async function commitOrgTaskEdit<Plan extends OrgTaskEditPlanLike>(
  sourcePath: string,
  planFor: (
    content: string,
    resolvedSourcePath: string,
    commit: ApplyOrgTaskMutationOptions
  ) => PlannedOrgTaskEdit<Plan>,
  options: ApplyOrgTaskMutationOptions,
  allowMissingSource: boolean,
  completionReport?: CompletionReportMode
): Promise<
  Plan & {
    applied: boolean;
    graph?: OrgTaskGraphCommitStatus;
    newlyReady?: OrgTaskNewlyReadyEntry[];
    blockedDownstream?: OrgTaskBlockedDownstreamEntry[];
  }
> {
  const graphPaths = resolveOrgTaskGraphPaths(
    options.changeDir ?? path.dirname(sourcePath),
    sourcePath
  );

  const lock = await acquireFileLock({
    lockPath: graphPaths.lockPath,
    timeoutMs: options.lockTimeoutMs,
    errorFor: makeOrgTaskLockError,
  });

  try {
    let currentContent: string;
    try {
      currentContent = await fs.readFile(graphPaths.sourcePath, 'utf-8');
    } catch (error) {
      if (allowMissingSource && isNodeErrorCode(error, 'ENOENT')) {
        currentContent = '';
      } else {
        throw error;
      }
    }

    const { plan, beforeDoc, affectedTaskIds, nextDoc, nextGraph } = planFor(
      currentContent,
      graphPaths.sourcePath,
      options
    );
    if (!plan.changed) {
      return { ...plan, applied: false };
    }

    const beforeSourceSha256 = computeOrgTaskSourceSha256(Buffer.from(currentContent, 'utf-8'));
    const nextSourceSha256 = computeOrgTaskSourceSha256(Buffer.from(plan.nextContent, 'utf-8'));
    const graphPath = resolveOrgTaskGraphCachePath(graphPaths.cacheDir, nextSourceSha256);

    await cleanupOrphanedOrgTaskTempFiles([graphPaths.sourcePath, graphPath]);

    const persistedGraph = buildPersistedOrgTaskGraph(nextDoc, {
      sourcePath: graphPaths.sourceRelativePath,
      sourceSha256: nextSourceSha256,
      execution: nextGraph,
    });
    const completionPayload =
      completionReport === 'newly-ready' && beforeDoc
        ? {
            newlyReady: computeNewlyReadyOrgTasks(
              projectOrgTaskGraph(beforeDoc, {
                sourcePath: graphPaths.sourceRelativePath,
                sourceSha256: beforeSourceSha256,
              }),
              projectOrgTaskGraph(nextDoc, {
                persistedGraph,
                sourcePath: graphPaths.sourceRelativePath,
                sourceSha256: nextSourceSha256,
              })
            ),
          }
        : completionReport === 'blocked-downstream'
          ? {
              blockedDownstream: computeBlockedDownstreamOrgTasks(
                projectOrgTaskGraph(nextDoc, {
                  persistedGraph,
                  sourcePath: graphPaths.sourceRelativePath,
                  sourceSha256: nextSourceSha256,
                }),
                affectedTaskIds ?? []
              ),
            }
          : {};
    const hooks = options.commitHooks;

    const stagedSource = await (hooks?.stageSource ?? stageOrgTaskSourceFile)(
      graphPaths.sourcePath,
      plan.nextContent
    );

    try {
      if (hooks?.publishSource) {
        await hooks.publishSource(stagedSource);
      } else {
        await stagedSource.publish();
      }
    } catch (error) {
      await stagedSource.cleanup();
      throw error;
    }

    // Source is now formally committed. Refreshing the OS cache is best-effort
    // so unwritable cache directories or cache publish errors never fail a task
    // write; subsequent reads recompute from tasks.org on demand.
    let stagedGraph: StagedOrgTaskGraph | undefined;
    try {
      stagedGraph = await (hooks?.stageGraph ?? stageOrgTaskGraph)(
        graphPath,
        persistedGraph
      );
      if (hooks?.publishGraph) {
        await hooks.publishGraph(stagedGraph);
      } else {
        await stagedGraph.publish();
      }
    } catch {
      await stagedGraph?.cleanup();
      return {
        ...plan,
        applied: true,
        ...completionPayload,
        graph: {
          path: graphPath,
          sourcePath: graphPaths.sourceRelativePath,
          sourceSha256: nextSourceSha256,
          status: 'repair_needed',
          persisted: false,
        },
      };
    }

    return {
      ...plan,
      applied: true,
      ...completionPayload,
      graph: {
        path: graphPath,
        sourcePath: graphPaths.sourceRelativePath,
        sourceSha256: nextSourceSha256,
        status: 'refreshed',
        persisted: true,
      },
    };
  } finally {
    await releaseFileLock(lock, graphPaths.lockPath);
  }
}

export async function applyOrgTaskMutation(
  sourcePath: string,
  mutation: OrgTaskMutation,
  options: ApplyOrgTaskMutationOptions = {}
): Promise<OrgTaskMutationResult> {
  return commitOrgTaskEdit(
    sourcePath,
    (content, resolvedSourcePath, commit) =>
      planOrgTaskMutationInternal(content, resolvedSourcePath, mutation, commit),
    options,
    mutation.type === 'create',
    mutation.type === 'accept' || mutation.type === 'cancel'
      ? 'newly-ready'
      : mutation.type === 'abort'
        ? 'blocked-downstream'
        : undefined
  );
}

export async function applyOrgTaskBatch(
  sourcePath: string,
  request: OrgTaskBatchRequest,
  options: ApplyOrgTaskMutationOptions = {}
): Promise<OrgTaskBatchResult> {
  return commitOrgTaskEdit(
    sourcePath,
    (content, resolvedSourcePath, commit) =>
      planOrgTaskBatchInternal(content, resolvedSourcePath, request, commit),
    options,
    false,
    request.action === 'cancel'
      ? 'newly-ready'
      : request.action === 'abort'
        ? 'blocked-downstream'
        : undefined
  );
}

export interface OrgTaskHandleMigrationEntry {
  id: string;
  handle: string;
  title: string;
}

export interface OrgTaskHandleMigrationResult {
  changed: boolean;
  applied: boolean;
  sourcePath: string;
  migrated: OrgTaskHandleMigrationEntry[];
  nextContent: string;
  graph?: OrgTaskGraphCommitStatus;
}

export async function migrateOrgTaskHandles(
  sourcePath: string,
  options: Pick<ApplyOrgTaskMutationOptions, 'changeDir' | 'lockTimeoutMs' | 'commitHooks'> = {}
): Promise<OrgTaskHandleMigrationResult> {
  const result = await commitOrgTaskEdit<{
    changed: boolean;
    sourcePath: string;
    migrated: OrgTaskHandleMigrationEntry[];
    nextContent: string;
  }>(
    sourcePath,
    (content, resolvedSourcePath) => {
      const doc = parseOrgTasksDocument(content, resolvedSourcePath);
      const usedHandles = new Set(doc.tasks.flatMap(({ task }) => (task.handle ? [task.handle] : [])));
      const pending = doc.tasks
        .filter((structure) => !structure.task.handle)
        .map((structure) => ({
          structure,
          handle: allocateOrgTaskHandle(structure.task.title, structure.task.id, usedHandles),
        }));
      if (pending.length === 0) {
        return {
          plan: {
            changed: false,
            sourcePath: resolvedSourcePath,
            migrated: [] as OrgTaskHandleMigrationEntry[],
            nextContent: content,
          },
          nextDoc: doc,
        };
      }
      let nextLines = doc.lines.slice();
      for (const entry of [...pending].sort((left, right) => right.structure.startLine - left.structure.startLine)) {
        nextLines = updateDispatchPropertiesInLines(
          nextLines,
          entry.structure,
          [{ key: 'HANDLE', value: entry.handle }],
          doc.eol
        );
      }
      const nextContent = serializeDocument(nextLines, {
        hasBom: doc.hasBom,
        eol: doc.eol,
        trailingNewline: doc.trailingNewline,
        wasEmpty: false,
      });
      const nextDoc = parseOrgTasksDocument(nextContent, resolvedSourcePath);
      return {
        plan: {
          changed: true,
          sourcePath: resolvedSourcePath,
          migrated: pending.map(({ structure, handle }) => ({
            id: structure.task.id,
            handle,
            title: structure.task.title,
          })),
          nextContent,
        },
        nextDoc,
      };
    },
    options,
    false
  );
  return {
    changed: result.changed,
    applied: result.applied,
    sourcePath: result.sourcePath,
    migrated: result.migrated,
    nextContent: result.nextContent,
    ...(result.graph ? { graph: result.graph } : {}),
  };
}
