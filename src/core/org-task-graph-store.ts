import { createHash, randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FileSystemUtils } from '../utils/file-system.js';
import { isNodeErrorCode } from './file-state.js';
import {
  ORG_TASK_EVIDENCE_RESULTS,
  type OrgTaskEvidenceEvaluation,
  type OrgTaskEvidenceResult,
  type OrgTaskEvidenceStatus,
} from './org-task-evidence.js';
import {
  evaluateOrgTaskExecution,
  type OrgTaskDeliveryReason,
  type OrgTaskEntryBlockReason,
  type OrgTaskEntryState,
  type OrgTaskExecutionCycleEdge,
  type OrgTaskExecutionDiagnostic,
  type OrgTaskExecutionEdgeKind,
  type OrgTaskExecutionGraph,
  type OrgTaskExecutionNode,
  type OrgTaskExecutionPhase,
  type OrgTaskExecutionRole,
  type OrgTaskExecutionStep,
  type OrgTaskExecutionVertexRef,
  type OrgTaskSubtreeSummary,
} from './org-task-execution.js';
import { buildOrgTaskDependencyDeclarations } from './org-task-dependencies.js';
import {
  ORG_TASK_MODEL_WORKFLOW_V1,
  ORG_TASK_STATES,
  ORG_WORKFLOW_NODE_KINDS,
  parseOrgTasksDocument,
  type OrgTaskModel,
  type OrgTaskState,
  type OrgTasksDocument,
  type OrgWorkflowNodeKind,
} from './parsers/org-tasks.js';

const fs = nodeFs.promises;

export const ORG_TASK_GRAPH_FILENAME = 'task-graph.json';
export const ORG_TASK_GRAPH_FORMAT_VERSION = 3 as const;

const VALID_WORKFLOW_NODE_KINDS = new Set<OrgWorkflowNodeKind>(ORG_WORKFLOW_NODE_KINDS);

const TRANSIENT_RENAME_DELAYS_MS = [15, 30, 60, 120] as const;

const VALID_TASK_STATES = new Set<OrgTaskState>(ORG_TASK_STATES);
const VALID_ROLES = new Set<OrgTaskExecutionRole>(['leaf', 'parent']);
const VALID_ENTRY_BLOCK_REASONS = new Set<OrgTaskEntryBlockReason>([
  'unknown',
  'empty_tag',
  'not_delivered',
  'cancelled',
  'aborted',
  'cycle',
]);
const VALID_DELIVERY_REASONS = new Set<OrgTaskDeliveryReason>([
  'delivered',
  'entry_blocked',
  'incomplete_state',
  'cancelled',
  'invalid_cancellation',
  'missing_criteria',
  'missing_evidence',
  'stale_evidence',
  'latest_not_pass',
  'undelivered_children',
]);
const VALID_EVIDENCE_STATUSES = new Set<OrgTaskEvidenceStatus>([
  'missing_criteria',
  'missing_evidence',
  'stale_evidence',
  'latest_not_pass',
  'verified_pass',
]);
const VALID_EVIDENCE_RESULTS = new Set<OrgTaskEvidenceResult>(ORG_TASK_EVIDENCE_RESULTS);
const VALID_EDGE_KINDS = new Set<OrgTaskExecutionEdgeKind>([
  'depends_on',
  'tag_depends_on',
  'inherited_entry',
  'entry_gate',
  'child_delivery',
]);
const VALID_PHASES = new Set<OrgTaskExecutionPhase>(['entry', 'delivery']);

export interface PersistedOrgTaskEvidenceSummary {
  criteriaSha256: string | null;
  status: OrgTaskEvidenceStatus;
  validPass: boolean;
  recordCount: number;
  latestResult?: OrgTaskEvidenceResult;
  latestMatchingResult?: OrgTaskEvidenceResult;
  latestPassCriteriaSha256?: string;
}

export interface PersistedOrgTaskDeliveryState {
  delivered: boolean;
  closed: boolean;
  cancelled: boolean;
  reason: OrgTaskDeliveryReason;
  undeliveredChildIds: string[];
  evidence?: PersistedOrgTaskEvidenceSummary;
}

export interface PersistedOrgTaskDecisionContext {
  title: string;
  question: string;
  options: string[];
}

export interface PersistedOrgTaskNode {
  taskId: string;
  position: string;
  line: number;
  state: OrgTaskState;
  materializedState: OrgTaskState;
  role: OrgTaskExecutionRole;
  kind?: OrgWorkflowNodeKind;
  decisionContext?: PersistedOrgTaskDecisionContext;
  parentId?: string;
  ancestorIds: string[];
  childIds: string[];
  descendantLeafIds: string[];
  entry: OrgTaskEntryState;
  delivery: PersistedOrgTaskDeliveryState;
  summary: OrgTaskSubtreeSummary;
}

export interface PersistedOrgTaskExplicitEdge {
  fromTaskId: string;
  toTaskId: string;
  kind: 'depends_on';
  resolved: boolean;
}

export interface PersistedOrgTaskDependencyDeclaration {
  sourceTaskId: string;
  declaration: string;
  type: 'direct' | 'tag';
  targetId?: string;
  tagSlug?: string;
  memberIds: string[];
}

export interface PersistedOrgTaskGraph {
  formatVersion: typeof ORG_TASK_GRAPH_FORMAT_VERSION;
  taskModel: OrgTaskModel;
  sourcePath: string;
  sourceSha256: string;
  nodes: PersistedOrgTaskNode[];
  edges: PersistedOrgTaskExplicitEdge[];
  dependencyDeclarations: PersistedOrgTaskDependencyDeclaration[];
  summary: OrgTaskSubtreeSummary;
  cycleEdges: OrgTaskExecutionCycleEdge[];
  diagnostics: OrgTaskExecutionDiagnostic[];
}

export type OrgTaskGraphInvalidReason =
  | 'missing'
  | 'corrupt_json'
  | 'invalid_structure'
  | 'unsupported_format_version'
  | 'task_model_mismatch'
  | 'source_path_mismatch'
  | 'source_hash_mismatch';

export type PersistedOrgTaskGraphValidationResult =
  | { valid: true; graph: PersistedOrgTaskGraph }
  | { valid: false; reason: OrgTaskGraphInvalidReason; message: string };

export interface ResolveOrgTaskGraphCacheRootOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  tmpdir?: string;
}

export interface ResolveOrgTaskGraphPathsOptions extends ResolveOrgTaskGraphCacheRootOptions {
  sourceSha256?: string;
}

export interface ResolvedOrgTaskGraphPaths {
  changeDir: string;
  sourcePath: string;
  sourceRelativePath: string;
  scopeHash: string;
  cacheDir: string;
  graphPath: string;
  lockPath: string;
}

export interface StagedOrgTaskGraph {
  graphPath: string;
  tempPath: string;
  serialized: string;
  graph: PersistedOrgTaskGraph;
  publish: () => Promise<void>;
  cleanup: () => Promise<void>;
}

export interface OrgTaskGraphPersistenceWarning {
  code: 'graph_not_persisted' | 'graph_refresh_skipped_concurrent_change';
  message: string;
}

export interface LoadOrgTaskGraphOptions {
  changeDir: string;
  sourcePath: string;
  mode?: 'readonly' | 'refresh';
  lockTimeoutMs?: number;
  publishGraph?: (staged: StagedOrgTaskGraph) => Promise<void>;
}

export type LoadOrgTaskGraphResult =
  | {
      missing: true;
      sourcePath: string;
      sourceRelativePath: string;
      graphPath: string;
      source: 'missing';
      persisted: false;
    }
  | {
      missing: false;
      sourcePath: string;
      sourceRelativePath: string;
      sourceSha256: string;
      sourceBytes: Buffer;
      graphPath: string;
      graph: PersistedOrgTaskGraph;
      source: 'cache' | 'rebuilt';
      invalidationReason?: OrgTaskGraphInvalidReason;
      persisted: boolean;
      persistenceWarning?: OrgTaskGraphPersistenceWarning;
      doc?: OrgTasksDocument;
      execution?: OrgTaskExecutionGraph;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isNonEmptyString);
}

function summarizeEvidence(evidence: OrgTaskEvidenceEvaluation): PersistedOrgTaskEvidenceSummary {
  const latestRecord =
    evidence.records.length > 0 ? evidence.records[evidence.records.length - 1] : undefined;
  return {
    criteriaSha256: evidence.criteriaSha256,
    status: evidence.status,
    validPass: evidence.validPass,
    recordCount: evidence.records.length,
    ...(latestRecord ? { latestResult: latestRecord.result } : {}),
    ...(evidence.latestMatchingRecord
      ? { latestMatchingResult: evidence.latestMatchingRecord.result }
      : {}),
    ...(evidence.latestPassRecord
      ? { latestPassCriteriaSha256: evidence.latestPassRecord.criteriaSha256 }
      : {}),
  };
}

function toPersistedNode(node: OrgTaskExecutionNode): PersistedOrgTaskNode {
  return {
    taskId: node.taskId,
    position: node.position,
    line: node.line,
    state: node.state,
    materializedState: node.materializedState,
    role: node.role,
    ...(node.kind !== undefined ? { kind: node.kind } : {}),
    ...(node.decisionContext !== undefined
      ? {
          decisionContext: {
            title: node.decisionContext.title,
            question: node.decisionContext.question,
            options: [...node.decisionContext.options],
          },
        }
      : {}),
    ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
    ancestorIds: [...node.ancestorIds],
    childIds: [...node.childIds],
    descendantLeafIds: [...node.descendantLeafIds],
    entry: {
      ready: node.entry.ready,
      ownDependencies: [...node.entry.ownDependencies],
      effectiveDependencies: [...node.entry.effectiveDependencies],
      blockedBy: node.entry.blockedBy.map((blocker) => ({
        dependencyId: blocker.dependencyId,
        sourceTaskId: blocker.sourceTaskId,
        inherited: blocker.inherited,
        reason: blocker.reason,
      })),
    },
    delivery: {
      delivered: node.delivery.delivered,
      closed: node.delivery.closed,
      cancelled: node.delivery.cancelled,
      reason: node.delivery.reason,
      undeliveredChildIds: [...node.delivery.undeliveredChildIds],
      ...(node.delivery.evidence !== undefined
        ? { evidence: summarizeEvidence(node.delivery.evidence) }
        : {}),
    },
    summary: { ...node.summary },
  };
}

function cloneCycleEdge(edge: OrgTaskExecutionCycleEdge): OrgTaskExecutionCycleEdge {
  return {
    key: edge.key,
    fromTaskId: edge.fromTaskId,
    fromPosition: edge.fromPosition,
    fromLine: edge.fromLine,
    fromPhase: edge.fromPhase,
    kind: edge.kind,
    toTaskId: edge.toTaskId,
    toPosition: edge.toPosition,
    toLine: edge.toLine,
    toPhase: edge.toPhase,
  };
}

function cloneDiagnostic(diagnostic: OrgTaskExecutionDiagnostic): OrgTaskExecutionDiagnostic {
  if (diagnostic.code === 'dangling_dependency') {
    return {
      code: diagnostic.code,
      key: diagnostic.key,
      taskId: diagnostic.taskId,
      position: diagnostic.position,
      line: diagnostic.line,
      dependencyId: diagnostic.dependencyId,
      message: diagnostic.message,
    };
  }
  return {
    code: diagnostic.code,
    key: diagnostic.key,
    taskIds: [...diagnostic.taskIds],
    positions: [...diagnostic.positions],
    members: diagnostic.members.map((member) => ({
      taskId: member.taskId,
      position: member.position,
      line: member.line,
      phase: member.phase,
    })),
    edges: diagnostic.edges.map(cloneCycleEdge),
    edgeKeys: [...diagnostic.edgeKeys],
    path: diagnostic.path.map((step) => ({
      taskId: step.taskId,
      position: step.position,
      line: step.line,
      phase: step.phase,
      ...(step.edgeKind !== undefined ? { edgeKind: step.edgeKind } : {}),
    })),
    message: diagnostic.message,
  };
}

function invalid(
  reason: OrgTaskGraphInvalidReason,
  message: string
): PersistedOrgTaskGraphValidationResult {
  return { valid: false, reason, message };
}

function validateSummary(value: unknown, label: string): value is OrgTaskSubtreeSummary {
  if (!isPlainRecord(value)) return false;
  const { leafCount, deliveredLeafCount, cancelledLeafCount, closedLeafCount, incompleteLeafCount } =
    value;
  return (
    isNonNegativeInteger(leafCount) &&
    isNonNegativeInteger(deliveredLeafCount) &&
    isNonNegativeInteger(cancelledLeafCount) &&
    isNonNegativeInteger(closedLeafCount) &&
    isNonNegativeInteger(incompleteLeafCount) &&
    closedLeafCount + incompleteLeafCount === leafCount &&
    deliveredLeafCount <= closedLeafCount &&
    cancelledLeafCount <= closedLeafCount &&
    label.length > 0
  );
}

function validateVertexRef(value: unknown): value is OrgTaskExecutionVertexRef {
  return (
    isPlainRecord(value) &&
    isNonEmptyString(value.taskId) &&
    typeof value.position === 'string' &&
    isPositiveInteger(value.line) &&
    typeof value.phase === 'string' &&
    VALID_PHASES.has(value.phase as OrgTaskExecutionPhase)
  );
}

function validateStep(value: unknown): value is OrgTaskExecutionStep {
  if (!validateVertexRef(value)) return false;
  const record = value as unknown as Record<string, unknown>;
  return (
    record.edgeKind === undefined ||
    (typeof record.edgeKind === 'string' &&
      VALID_EDGE_KINDS.has(record.edgeKind as OrgTaskExecutionEdgeKind))
  );
}

function validateCycleEdge(value: unknown): value is OrgTaskExecutionCycleEdge {
  return (
    isPlainRecord(value) &&
    isNonEmptyString(value.key) &&
    isNonEmptyString(value.fromTaskId) &&
    typeof value.fromPosition === 'string' &&
    isPositiveInteger(value.fromLine) &&
    typeof value.fromPhase === 'string' &&
    VALID_PHASES.has(value.fromPhase as OrgTaskExecutionPhase) &&
    typeof value.kind === 'string' &&
    VALID_EDGE_KINDS.has(value.kind as OrgTaskExecutionEdgeKind) &&
    isNonEmptyString(value.toTaskId) &&
    typeof value.toPosition === 'string' &&
    isPositiveInteger(value.toLine) &&
    typeof value.toPhase === 'string' &&
    VALID_PHASES.has(value.toPhase as OrgTaskExecutionPhase)
  );
}

function validateEvidenceSummary(value: unknown): value is PersistedOrgTaskEvidenceSummary {
  if (!isPlainRecord(value)) return false;
  // Never accept raw evidence prose collections inside the persisted index.
  if (
    'records' in value ||
    'body' in value ||
    'heading' in value ||
    'summary' in value ||
    'latestPassRecord' in value ||
    'latestMatchingRecord' in value
  ) {
    return false;
  }
  const {
    criteriaSha256,
    status,
    validPass,
    recordCount,
    latestResult,
    latestMatchingResult,
    latestPassCriteriaSha256,
  } = value;
  if (criteriaSha256 !== null && !isNonEmptyString(criteriaSha256)) return false;
  if (typeof status !== 'string' || !VALID_EVIDENCE_STATUSES.has(status as OrgTaskEvidenceStatus)) {
    return false;
  }
  if (typeof validPass !== 'boolean' || !isNonNegativeInteger(recordCount)) return false;
  if (
    latestResult !== undefined &&
    (typeof latestResult !== 'string' || !VALID_EVIDENCE_RESULTS.has(latestResult as OrgTaskEvidenceResult))
  ) {
    return false;
  }
  if (
    latestMatchingResult !== undefined &&
    (typeof latestMatchingResult !== 'string' ||
      !VALID_EVIDENCE_RESULTS.has(latestMatchingResult as OrgTaskEvidenceResult))
  ) {
    return false;
  }
  if (latestPassCriteriaSha256 !== undefined && typeof latestPassCriteriaSha256 !== 'string') {
    return false;
  }
  return true;
}

function validateEntryState(value: unknown): value is OrgTaskEntryState {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.ready !== 'boolean' ||
    !isStringArray(value.ownDependencies) ||
    !isStringArray(value.effectiveDependencies) ||
    !Array.isArray(value.blockedBy)
  ) {
    return false;
  }
  return value.blockedBy.every(
    (blocker) =>
      isPlainRecord(blocker) &&
      isNonEmptyString(blocker.dependencyId) &&
      isNonEmptyString(blocker.sourceTaskId) &&
      typeof blocker.inherited === 'boolean' &&
      typeof blocker.reason === 'string' &&
      VALID_ENTRY_BLOCK_REASONS.has(blocker.reason as OrgTaskEntryBlockReason)
  );
}

function validateDeliveryState(value: unknown): value is PersistedOrgTaskDeliveryState {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.delivered !== 'boolean' ||
    typeof value.closed !== 'boolean' ||
    typeof value.cancelled !== 'boolean' ||
    typeof value.reason !== 'string' ||
    !VALID_DELIVERY_REASONS.has(value.reason as OrgTaskDeliveryReason) ||
    !isNonEmptyStringArray(value.undeliveredChildIds)
  ) {
    return false;
  }
  if (value.evidence !== undefined && !validateEvidenceSummary(value.evidence)) {
    return false;
  }
  return true;
}

function validateDecisionContext(value: unknown): value is PersistedOrgTaskDecisionContext {
  if (!isPlainRecord(value)) return false;
  return (
    isNonEmptyString(value.title) &&
    typeof value.question === 'string' &&
    value.question.trim().length > 0 &&
    Array.isArray(value.options) &&
    value.options.length > 0 &&
    value.options.every((entry) => typeof entry === 'string' && entry.trim().length > 0)
  );
}

function validatePersistedNode(value: unknown): value is PersistedOrgTaskNode {
  if (!isPlainRecord(value)) return false;
  if (
    !isNonEmptyString(value.taskId) ||
    !isNonEmptyString(value.position) ||
    !isPositiveInteger(value.line) ||
    typeof value.state !== 'string' ||
    !VALID_TASK_STATES.has(value.state as OrgTaskState) ||
    typeof value.materializedState !== 'string' ||
    !VALID_TASK_STATES.has(value.materializedState as OrgTaskState) ||
    typeof value.role !== 'string' ||
    !VALID_ROLES.has(value.role as OrgTaskExecutionRole) ||
    (value.kind !== undefined &&
      (typeof value.kind !== 'string' ||
        !VALID_WORKFLOW_NODE_KINDS.has(value.kind as OrgWorkflowNodeKind))) ||
    (value.decisionContext !== undefined && !validateDecisionContext(value.decisionContext)) ||
    (value.parentId !== undefined && !isNonEmptyString(value.parentId)) ||
    !isNonEmptyStringArray(value.ancestorIds) ||
    !isNonEmptyStringArray(value.childIds) ||
    !isNonEmptyStringArray(value.descendantLeafIds) ||
    !validateEntryState(value.entry) ||
    !validateDeliveryState(value.delivery) ||
    !validateSummary(value.summary, value.taskId)
  ) {
    return false;
  }
  if (value.role === 'leaf' && value.childIds.length !== 0) return false;
  if (value.role === 'parent' && value.childIds.length === 0) return false;
  return true;
}

function isCacheWriteFailure(error: unknown): boolean {
  return (
    isNodeErrorCode(error, 'EACCES') ||
    isNodeErrorCode(error, 'EPERM') ||
    isNodeErrorCode(error, 'EROFS') ||
    isNodeErrorCode(error, 'ENOTDIR') ||
    isNodeErrorCode(error, 'EEXIST') ||
    isNodeErrorCode(error, 'EISDIR') ||
    isNodeErrorCode(error, 'ENOENT') ||
    isNodeErrorCode(error, 'ENOSPC') ||
    isNodeErrorCode(error, 'EBUSY') ||
    isNodeErrorCode(error, 'EINVAL')
  );
}

function isUnsupportedSyncError(error: unknown): boolean {
  return (
    isNodeErrorCode(error, 'EINVAL') ||
    isNodeErrorCode(error, 'ENOTSUP') ||
    isNodeErrorCode(error, 'ENOSYS')
  );
}

function isTransientRenameError(error: unknown): boolean {
  return (
    isNodeErrorCode(error, 'EPERM') ||
    isNodeErrorCode(error, 'EACCES') ||
    isNodeErrorCode(error, 'EBUSY')
  );
}

async function renameWithRetry(fromPath: string, toPath: string): Promise<void> {
  let attempt = 0;
  while (true) {
    try {
      await fs.rename(fromPath, toPath);
      return;
    } catch (error) {
      if (!isTransientRenameError(error) || attempt >= TRANSIENT_RENAME_DELAYS_MS.length) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, TRANSIENT_RENAME_DELAYS_MS[attempt]));
      attempt++;
    }
  }
}

export function computeOrgTaskSourceSha256(sourceBytes: Buffer | Uint8Array | string): string {
  return createHash('sha256').update(sourceBytes).digest('hex');
}

function selectPathModule(platform: NodeJS.Platform): typeof path {
  if (platform === process.platform) return path;
  return platform === 'win32' ? path.win32 : path.posix;
}

export function resolveOpenSpecCacheRoot(
  options: ResolveOrgTaskGraphCacheRootOptions = {}
): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const tmpdir = options.tmpdir ?? os.tmpdir();
  const pathApi = selectPathModule(platform);

  const explicit = env.TSPEC_CACHE_DIR?.trim();
  if (explicit) {
    return pathApi.resolve(explicit);
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      return pathApi.join(pathApi.resolve(localAppData), 'tspec', 'cache');
    }
    return pathApi.join(pathApi.resolve(tmpdir), 'tspec-cache');
  }
  const xdgCacheHome = env.XDG_CACHE_HOME?.trim();
  if (xdgCacheHome) {
    return pathApi.join(pathApi.resolve(xdgCacheHome), 'tspec');
  }
  return pathApi.join(pathApi.resolve(tmpdir), 'tspec-cache');
}

export function resolveOrgTaskGraphCacheRoot(
  options: ResolveOrgTaskGraphCacheRootOptions = {}
): string {
  const platform = options.platform ?? process.platform;
  const pathApi = selectPathModule(platform);
  return pathApi.join(resolveOpenSpecCacheRoot(options), 'task-graph');
}

export function computeOrgTaskGraphScopeHash(
  canonicalChangeDir: string,
  sourceRelativePath: string
): string {
  return createHash('sha256')
    .update(`${canonicalChangeDir}\0${sourceRelativePath}`, 'utf-8')
    .digest('hex')
    .slice(0, 16);
}

export function resolveOrgTaskGraphCachePath(cacheDir: string, sourceSha256: string): string {
  if (!/^[a-f0-9]{64}$/.test(sourceSha256)) {
    throw new Error(`Invalid Org task source SHA-256 for cache key: ${sourceSha256}`);
  }
  return path.join(cacheDir, `${sourceSha256}.json`);
}

export function resolveOrgTaskGraphPaths(
  changeDir: string,
  sourcePath: string,
  options: ResolveOrgTaskGraphPathsOptions = {}
): ResolvedOrgTaskGraphPaths {
  const resolvedChangeDir = path.resolve(changeDir);
  const canonicalChangeDir = FileSystemUtils.canonicalizeExistingPath(resolvedChangeDir);
  const candidateSource = path.isAbsolute(sourcePath)
    ? sourcePath
    : path.resolve(resolvedChangeDir, sourcePath);

  const sourceCheckRoot =
    resolvedChangeDir !== canonicalChangeDir &&
    (candidateSource === canonicalChangeDir ||
      candidateSource.startsWith(canonicalChangeDir + path.sep))
      ? canonicalChangeDir
      : resolvedChangeDir;

  FileSystemUtils.assertPathWithin(sourceCheckRoot, candidateSource);

  const canonicalSourcePath = nodeFs.existsSync(candidateSource)
    ? FileSystemUtils.canonicalizeExistingPath(candidateSource)
    : path.join(
        FileSystemUtils.canonicalizeExistingPath(path.dirname(candidateSource)),
        path.basename(candidateSource)
      );
  FileSystemUtils.assertPathWithin(canonicalChangeDir, canonicalSourcePath);

  const sourceRelativePath = FileSystemUtils.toPosixPath(
    path.relative(canonicalChangeDir, canonicalSourcePath)
  );
  if (
    !sourceRelativePath ||
    sourceRelativePath === '.' ||
    sourceRelativePath === '..' ||
    sourceRelativePath.startsWith('../') ||
    path.isAbsolute(sourceRelativePath)
  ) {
    throw new Error(`Resolved Org task source path is outside change directory: ${sourcePath}`);
  }

  const scopeHash = computeOrgTaskGraphScopeHash(canonicalChangeDir, sourceRelativePath);
  const cacheDir = path.join(resolveOrgTaskGraphCacheRoot(options), scopeHash);
  const graphPath =
    options.sourceSha256 !== undefined
      ? resolveOrgTaskGraphCachePath(cacheDir, options.sourceSha256)
      : path.join(cacheDir, ORG_TASK_GRAPH_FILENAME);

  return {
    changeDir: canonicalChangeDir,
    sourcePath: canonicalSourcePath,
    sourceRelativePath,
    scopeHash,
    cacheDir,
    graphPath,
    lockPath: path.join(path.dirname(canonicalSourcePath), '.tasks.org.lock'),
  };
}

export function buildPersistedOrgTaskGraph(
  doc: OrgTasksDocument,
  options: {
    sourcePath: string;
    sourceSha256: string;
    execution?: OrgTaskExecutionGraph;
  }
): PersistedOrgTaskGraph {
  const execution = options.execution ?? evaluateOrgTaskExecution(doc);
  const nodes = execution.nodes.map(toPersistedNode);
  const dependencyDeclarations = buildOrgTaskDependencyDeclarations(doc).declarations;
  const edges: PersistedOrgTaskExplicitEdge[] = [];
  for (const declaration of dependencyDeclarations) {
    if (declaration.type !== 'direct') continue;
    const toTaskId = declaration.targetId ?? declaration.declaration;
      edges.push({
        fromTaskId: declaration.sourceTaskId,
        toTaskId,
        kind: 'depends_on',
        resolved: execution.byId.has(toTaskId),
      });
  }
  return {
    formatVersion: ORG_TASK_GRAPH_FORMAT_VERSION,
    taskModel: doc.taskModel,
    sourcePath: FileSystemUtils.toPosixPath(options.sourcePath),
    sourceSha256: options.sourceSha256,
    nodes,
    edges,
    dependencyDeclarations: dependencyDeclarations.map((declaration) => ({
      sourceTaskId: declaration.sourceTaskId,
      declaration: declaration.declaration,
      type: declaration.type,
      targetId: declaration.targetId,
      tagSlug: declaration.tagSlug,
      memberIds: [...declaration.memberIds],
    })),
    summary: { ...execution.summary },
    cycleEdges: execution.cycleEdges.map(cloneCycleEdge),
    diagnostics: execution.diagnostics.map(cloneDiagnostic),
  };
}

export function serializeOrgTaskGraph(graph: PersistedOrgTaskGraph): string {
  return JSON.stringify(graph, null, 2) + '\n';
}

export function validatePersistedOrgTaskGraph(
  raw: string,
  expected: {
    sourcePath: string;
    sourceSha256: string;
    taskModel?: OrgTaskModel;
  }
): PersistedOrgTaskGraphValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return invalid(
      'corrupt_json',
      `Corrupt task graph cache: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (!isPlainRecord(parsed)) {
    return invalid('invalid_structure', 'Invalid task graph cache: expected a JSON object.');
  }

  if (parsed.formatVersion !== ORG_TASK_GRAPH_FORMAT_VERSION) {
    return invalid(
      'unsupported_format_version',
      `Unsupported task graph cache formatVersion ${String(parsed.formatVersion)} (expected ${ORG_TASK_GRAPH_FORMAT_VERSION}).`
    );
  }

  const expectedTaskModel = expected.taskModel ?? ORG_TASK_MODEL_WORKFLOW_V1;
  if (parsed.taskModel !== expectedTaskModel) {
    return invalid(
      'task_model_mismatch',
      `Task graph model '${String(parsed.taskModel)}' does not match expected '${expectedTaskModel}'.`
    );
  }

  const expectedSourcePath = FileSystemUtils.toPosixPath(expected.sourcePath);
  if (parsed.sourcePath !== expectedSourcePath) {
    return invalid(
      'source_path_mismatch',
      `Task graph sourcePath '${String(parsed.sourcePath)}' does not match '${expectedSourcePath}'.`
    );
  }

  if (
    typeof parsed.sourceSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(parsed.sourceSha256) ||
    parsed.sourceSha256 !== expected.sourceSha256
  ) {
    return invalid(
      'source_hash_mismatch',
      `Task graph sourceSha256 '${String(parsed.sourceSha256)}' does not match expected '${expected.sourceSha256}'.`
    );
  }

  if (
    !Array.isArray(parsed.nodes) ||
    !Array.isArray(parsed.edges) ||
    !Array.isArray(parsed.dependencyDeclarations) ||
    !validateSummary(parsed.summary, 'root') ||
    !Array.isArray(parsed.cycleEdges) ||
    !Array.isArray(parsed.diagnostics)
  ) {
    return invalid('invalid_structure', 'Invalid task graph cache top-level fields.');
  }

  const nodeById = new Map<string, PersistedOrgTaskNode>();
  let leafCount = 0;
  for (const rawNode of parsed.nodes) {
    if (!validatePersistedNode(rawNode)) {
      return invalid('invalid_structure', 'Invalid task graph cache node entry.');
    }
    if (nodeById.has(rawNode.taskId)) {
      return invalid('invalid_structure', `Duplicate taskId '${rawNode.taskId}' in task graph cache.`);
    }
    nodeById.set(rawNode.taskId, rawNode);
    if (rawNode.role === 'leaf') leafCount++;
  }

  if (parsed.summary.leafCount !== leafCount) {
    return invalid(
      'invalid_structure',
      `Task graph summary leafCount ${parsed.summary.leafCount} does not match ${leafCount} leaf nodes.`
    );
  }

  for (const node of nodeById.values()) {
    if (node.parentId !== undefined && !nodeById.has(node.parentId)) {
      return invalid('invalid_structure', `Node '${node.taskId}' references missing parent '${node.parentId}'.`);
    }
    for (const ancestorId of node.ancestorIds) {
      if (!nodeById.has(ancestorId)) {
        return invalid('invalid_structure', `Node '${node.taskId}' references missing ancestor '${ancestorId}'.`);
      }
    }
    for (const childId of node.childIds) {
      const child = nodeById.get(childId);
      if (!child || child.parentId !== node.taskId) {
        return invalid('invalid_structure', `Node '${node.taskId}' has inconsistent child '${childId}'.`);
      }
    }
    for (const descendantId of node.descendantLeafIds) {
      const descendant = nodeById.get(descendantId);
      if (!descendant || descendant.role !== 'leaf') {
        return invalid(
          'invalid_structure',
          `Node '${node.taskId}' references invalid descendant leaf '${descendantId}'.`
        );
      }
    }
    for (const undeliveredId of node.delivery.undeliveredChildIds) {
      if (!nodeById.has(undeliveredId)) {
        return invalid(
          'invalid_structure',
          `Node '${node.taskId}' references missing undelivered child '${undeliveredId}'.`
        );
      }
    }
  }

  for (const rawDeclaration of parsed.dependencyDeclarations) {
    if (
      !isPlainRecord(rawDeclaration) ||
      !isNonEmptyString(rawDeclaration.sourceTaskId) ||
      !nodeById.has(rawDeclaration.sourceTaskId) ||
      !isNonEmptyString(rawDeclaration.declaration) ||
      (rawDeclaration.type !== 'direct' && rawDeclaration.type !== 'tag') ||
      !isStringArray(rawDeclaration.memberIds)
    ) {
      return invalid('invalid_structure', 'Invalid task graph dependency declaration.');
    }
    if (rawDeclaration.type === 'tag') {
      if (!isNonEmptyString(rawDeclaration.tagSlug) || rawDeclaration.targetId !== undefined) {
        return invalid('invalid_structure', 'Invalid tag dependency declaration.');
      }
    } else if (
      rawDeclaration.tagSlug !== undefined ||
      (rawDeclaration.targetId !== undefined && !isNonEmptyString(rawDeclaration.targetId))
    ) {
      return invalid('invalid_structure', 'Invalid direct dependency declaration.');
    }
    if (
      rawDeclaration.memberIds.some((memberId) => !nodeById.has(memberId)) ||
      (rawDeclaration.type === 'tag' &&
        new Set(rawDeclaration.memberIds).size !== rawDeclaration.memberIds.length)
    ) {
      return invalid('invalid_structure', 'Invalid dependency declaration members.');
    }
  }

  for (const rawEdge of parsed.edges) {
    if (
      !isPlainRecord(rawEdge) ||
      !isNonEmptyString(rawEdge.fromTaskId) ||
      !nodeById.has(rawEdge.fromTaskId) ||
      !isNonEmptyString(rawEdge.toTaskId) ||
      rawEdge.kind !== 'depends_on' ||
      typeof rawEdge.resolved !== 'boolean' ||
      rawEdge.resolved !== nodeById.has(rawEdge.toTaskId)
    ) {
      return invalid('invalid_structure', 'Invalid task graph cache edge entry.');
    }
  }

  for (const edge of parsed.cycleEdges) {
    if (!validateCycleEdge(edge)) {
      return invalid('invalid_structure', 'Invalid task graph cache cycleEdge entry.');
    }
  }

  for (const diag of parsed.diagnostics) {
    if (!isPlainRecord(diag) || typeof diag.code !== 'string') {
      return invalid('invalid_structure', 'Invalid task graph cache diagnostic entry.');
    }
    if (diag.code === 'dangling_dependency') {
      if (
        !isNonEmptyString(diag.key) ||
        !isNonEmptyString(diag.taskId) ||
        !nodeById.has(diag.taskId) ||
        !isNonEmptyString(diag.position) ||
        !isPositiveInteger(diag.line) ||
        !isNonEmptyString(diag.dependencyId) ||
        !isNonEmptyString(diag.message)
      ) {
        return invalid('invalid_structure', 'Invalid dangling_dependency diagnostic in task graph cache.');
      }
    } else if (diag.code === 'dependency_cycle') {
      if (
        !isNonEmptyString(diag.key) ||
        !isNonEmptyStringArray(diag.taskIds) ||
        !isStringArray(diag.positions) ||
        !Array.isArray(diag.members) ||
        !diag.members.every(validateVertexRef) ||
        !Array.isArray(diag.edges) ||
        !diag.edges.every(validateCycleEdge) ||
        !isNonEmptyStringArray(diag.edgeKeys) ||
        !Array.isArray(diag.path) ||
        !diag.path.every(validateStep) ||
        !isNonEmptyString(diag.message)
      ) {
        return invalid('invalid_structure', 'Invalid dependency_cycle diagnostic in task graph cache.');
      }
    } else {
      return invalid('invalid_structure', `Unknown diagnostic code '${diag.code}' in task graph cache.`);
    }
  }

  return {
    valid: true,
    graph: parsed as unknown as PersistedOrgTaskGraph,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Removes orphaned `.basename.<pid>.<ts>.<uuid>.tmp` staging files left by
 * interrupted commits. Callers must hold `.tasks.org.lock` so live writers'
 * temp files are never disturbed.
 */
export async function cleanupOrphanedOrgTaskTempFiles(
  targetPaths: readonly string[]
): Promise<void> {
  const patternsByDir = new Map<string, RegExp[]>();
  for (const targetPath of targetPaths) {
    const dirPath = path.dirname(targetPath);
    const pattern = new RegExp(
      `^\\.${escapeRegExp(path.basename(targetPath))}\\.\\d+\\.\\d+\\.[0-9a-f-]+\\.tmp$`
    );
    const existing = patternsByDir.get(dirPath);
    if (existing) {
      existing.push(pattern);
    } else {
      patternsByDir.set(dirPath, [pattern]);
    }
  }

  for (const [dirPath, patterns] of patternsByDir) {
    let entries: string[];
    try {
      entries = await fs.readdir(dirPath);
    } catch {
      continue;
    }
    await Promise.all(
      entries
        .filter((entry) => patterns.some((pattern) => pattern.test(entry)))
        .map((entry) => fs.rm(path.join(dirPath, entry), { force: true }).catch(() => undefined))
    );
  }
}

export async function stageOrgTaskGraph(
  graphPath: string,
  graph: PersistedOrgTaskGraph
): Promise<StagedOrgTaskGraph> {
  const dirPath = path.dirname(graphPath);
  await FileSystemUtils.createDirectory(dirPath);

  let preservedMode: number | undefined;
  try {
    preservedMode = (await fs.stat(graphPath)).mode & 0o777;
  } catch {
    preservedMode = undefined;
  }

  const serialized = serializeOrgTaskGraph(graph);
  const tempPath = path.join(
    dirPath,
    `.${path.basename(graphPath)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`
  );
  const openMode = preservedMode ?? 0o666;
  const cleanup = async () => {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  };

  try {
    const handle = await fs.open(tempPath, 'wx', openMode);
    try {
      await handle.writeFile(serialized, 'utf-8');
      if (preservedMode !== undefined) {
        await handle.chmod(preservedMode).catch(() => undefined);
      }
      try {
        await handle.sync();
      } catch (error) {
        if (!isUnsupportedSyncError(error)) {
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
    graphPath,
    tempPath,
    serialized,
    graph,
    cleanup,
    publish: async () => {
      try {
        await renameWithRetry(tempPath, graphPath);
      } catch (error) {
        await cleanup();
        throw error;
      }
    },
  };
}

export async function writeOrgTaskGraphAtomically(
  changeDir: string,
  sourcePath: string,
  graph: PersistedOrgTaskGraph
): Promise<string> {
  const paths = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
    sourceSha256: graph.sourceSha256,
  });
  const staged = await stageOrgTaskGraph(paths.graphPath, graph);
  await staged.publish();
  return paths.graphPath;
}

async function tryReadValidatedGraph(
  graphPath: string,
  expected: { sourcePath: string; sourceSha256: string }
): Promise<
  | { hit: true; graph: PersistedOrgTaskGraph }
  | { hit: false; reason: OrgTaskGraphInvalidReason }
> {
  let raw: string;
  try {
    raw = await fs.readFile(graphPath, 'utf-8');
  } catch (error) {
    if (isNodeErrorCode(error, 'ENOENT')) {
      return { hit: false, reason: 'missing' };
    }
    return { hit: false, reason: 'corrupt_json' };
  }
  const validation = validatePersistedOrgTaskGraph(raw, expected);
  if (validation.valid) {
    return { hit: true, graph: validation.graph };
  }
  return { hit: false, reason: validation.reason };
}

export async function loadOrgTaskGraph(
  options: LoadOrgTaskGraphOptions
): Promise<LoadOrgTaskGraphResult> {
  const mode = options.mode ?? 'readonly';
  const paths = resolveOrgTaskGraphPaths(options.changeDir, options.sourcePath);

  let sourceBytes: Buffer;
  try {
    sourceBytes = await fs.readFile(paths.sourcePath);
  } catch (error) {
    if (!isNodeErrorCode(error, 'ENOENT')) throw error;
    return {
      missing: true,
      sourcePath: paths.sourcePath,
      sourceRelativePath: paths.sourceRelativePath,
      graphPath: paths.graphPath,
      source: 'missing',
      persisted: false,
    };
  }

  const sourceSha256 = computeOrgTaskSourceSha256(sourceBytes);
  const graphPath = resolveOrgTaskGraphCachePath(paths.cacheDir, sourceSha256);
  const cached = await tryReadValidatedGraph(graphPath, {
    sourcePath: paths.sourceRelativePath,
    sourceSha256,
  });
  if (cached.hit) {
    return {
      missing: false,
      sourcePath: paths.sourcePath,
      sourceRelativePath: paths.sourceRelativePath,
      sourceSha256,
      sourceBytes,
      graphPath,
      graph: cached.graph,
      source: 'cache',
      persisted: true,
    };
  }

  const doc = parseOrgTasksDocument(sourceBytes.toString('utf-8'), paths.sourcePath);
  const execution = evaluateOrgTaskExecution(doc);
  const graph = buildPersistedOrgTaskGraph(doc, {
    sourcePath: paths.sourceRelativePath,
    sourceSha256,
    execution,
  });

  if (mode !== 'refresh') {
    return {
      missing: false,
      sourcePath: paths.sourcePath,
      sourceRelativePath: paths.sourceRelativePath,
      sourceSha256,
      sourceBytes,
      graphPath,
      graph,
      source: 'rebuilt',
      invalidationReason: cached.reason,
      persisted: false,
      doc,
      execution,
    };
  }

  let staged: StagedOrgTaskGraph | undefined;
  try {
    staged = await stageOrgTaskGraph(graphPath, graph);
    if (options.publishGraph) {
      await options.publishGraph(staged);
    } else {
      await staged.publish();
    }
    return {
      missing: false,
      sourcePath: paths.sourcePath,
      sourceRelativePath: paths.sourceRelativePath,
      sourceSha256,
      sourceBytes,
      graphPath,
      graph,
      source: 'rebuilt',
      invalidationReason: cached.reason,
      persisted: true,
      doc,
      execution,
    };
  } catch (error) {
    await staged?.cleanup();
    if (isCacheWriteFailure(error) || options.publishGraph !== undefined) {
      return {
        missing: false,
        sourcePath: paths.sourcePath,
        sourceRelativePath: paths.sourceRelativePath,
        sourceSha256,
        sourceBytes,
        graphPath,
        graph,
        source: 'rebuilt',
        invalidationReason: cached.reason,
        persisted: false,
        doc,
        execution,
      };
    }
    throw error;
  }
}
