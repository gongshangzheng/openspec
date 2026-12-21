import {
  type OrgTaskDeliveryReason,
  type OrgTaskEntryBlocker,
  type OrgTaskEntryState,
  type OrgTaskExecutionCycleEdge,
  type OrgTaskExecutionDiagnostic,
  type OrgTaskExecutionGraph,
  type OrgTaskExecutionRole,
  type OrgTaskSubtreeSummary,
} from './org-task-execution.js';
import {
  buildPersistedOrgTaskGraph,
  computeOrgTaskSourceSha256,
  loadOrgTaskGraph,
  type LoadOrgTaskGraphOptions,
  type OrgTaskGraphInvalidReason,
  type OrgTaskGraphPersistenceWarning,
  type PersistedOrgTaskDeliveryState,
  type PersistedOrgTaskGraph,
  type PersistedOrgTaskNode,
} from './org-task-graph-store.js';
import { normalizeOrgTaskDispatchPath } from './org-task-dispatch.js';
import {
  parseOrgTasksDocument,
  type OrgTaskModel,
  type OrgTaskState,
  type OrgTasksDocument,
} from './parsers/org-tasks.js';

export interface OrgTaskGraphOwnershipEdge {
  parentId: string;
  childId: string;
  kind: 'owns';
}

export interface OrgTaskGraphDependencyEdge {
  fromTaskId: string;
  toTaskId: string;
  kind: 'depends_on' | 'parent' | 'revisits';
  resolved: boolean;
  fromRole: OrgTaskExecutionRole;
  toRole?: OrgTaskExecutionRole;
}

export interface OrgTaskGraphNode {
  id: string;
  position: string;
  title: string;
  level: number;
  depth: number;
  line: number;
  state: OrgTaskState;
  materializedState: OrgTaskState;
  staleStates: boolean;
  role: OrgTaskExecutionRole;
  parentId?: string;
  ancestorIds: string[];
  childIds: string[];
  descendantLeafIds: string[];
  dependencies: string[];
  entry: OrgTaskEntryState;
  delivery: PersistedOrgTaskDeliveryState;
  summary: OrgTaskSubtreeSummary;
  evidence?: string;
  files?: string[];
  resources?: string[];
  driver?: string;
  kind?: 'task' | 'decision' | 'gate' | 'join';
  joinMode?: 'all' | 'best_of_n';
}

export interface OrgTaskGraph {
  taskModel: OrgTaskModel;
  sourcePath: string;
  sourceSha256: string;
  nodes: OrgTaskGraphNode[];
  rootIds: string[];
  parentIds: string[];
  leafIds: string[];
  ownership: OrgTaskGraphOwnershipEdge[];
  edges: OrgTaskGraphDependencyEdge[];
  summary: OrgTaskSubtreeSummary;
  cycleEdges: OrgTaskExecutionCycleEdge[];
  diagnostics: OrgTaskExecutionDiagnostic[];
}

export interface ProjectOrgTaskGraphOptions {
  execution?: OrgTaskExecutionGraph;
  persistedGraph?: PersistedOrgTaskGraph;
  sourcePath?: string;
  sourceSha256?: string;
}

export type LoadProjectedOrgTaskGraphResult =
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
      graphPath: string;
      graph: OrgTaskGraph;
      persistedGraph: PersistedOrgTaskGraph;
      doc: OrgTasksDocument;
      source: 'cache' | 'rebuilt';
      invalidationReason?: OrgTaskGraphInvalidReason;
      persisted: boolean;
      persistenceWarning?: OrgTaskGraphPersistenceWarning;
    };

function cloneEntryState(entry: OrgTaskEntryState): OrgTaskEntryState {
  return {
    ready: entry.ready,
    ownDependencies: [...entry.ownDependencies],
    effectiveDependencies: [...entry.effectiveDependencies],
    blockedBy: entry.blockedBy.map((blocker) => ({ ...blocker })),
  };
}

function cloneDeliveryState(delivery: PersistedOrgTaskDeliveryState): PersistedOrgTaskDeliveryState {
  return {
    delivered: delivery.delivered,
    closed: delivery.closed,
    cancelled: delivery.cancelled,
    reason: delivery.reason,
    undeliveredChildIds: [...delivery.undeliveredChildIds],
    ...(delivery.evidence ? { evidence: { ...delivery.evidence } } : {}),
  };
}

function cloneCycleEdge(edge: OrgTaskExecutionCycleEdge): OrgTaskExecutionCycleEdge {
  return { ...edge };
}

function cloneDiagnostic(diagnostic: OrgTaskExecutionDiagnostic): OrgTaskExecutionDiagnostic {
  if (diagnostic.code === 'dangling_dependency') {
    return { ...diagnostic };
  }
  return {
    ...diagnostic,
    taskIds: [...diagnostic.taskIds],
    positions: [...diagnostic.positions],
    members: diagnostic.members.map((member) => ({ ...member })),
    edges: diagnostic.edges.map((edge) => ({ ...edge })),
    edgeKeys: [...diagnostic.edgeKeys],
    path: diagnostic.path.map((step) => ({ ...step })),
  };
}

function projectNode(
  persistedNode: PersistedOrgTaskNode,
  doc: OrgTasksDocument,
  taskById: ReadonlyMap<string, OrgTasksDocument['tasks'][number]>
): OrgTaskGraphNode {
  const structure = taskById.get(persistedNode.taskId);
  if (!structure) {
    throw new Error(
      `Projected graph node '${persistedNode.taskId}' does not exist in parsed Org document '${doc.sourcePath}'.`
    );
  }
  return {
    id: persistedNode.taskId,
    position: persistedNode.position,
    title: structure.task.title,
    level: structure.level,
    depth: persistedNode.ancestorIds.length + 1,
    line: persistedNode.line,
    state: persistedNode.state,
    materializedState: persistedNode.materializedState,
    staleStates: persistedNode.materializedState !== persistedNode.state,
    role: persistedNode.role,
    ...(persistedNode.parentId !== undefined ? { parentId: persistedNode.parentId } : {}),
    ancestorIds: [...persistedNode.ancestorIds],
    childIds: [...persistedNode.childIds],
    descendantLeafIds: [...persistedNode.descendantLeafIds],
    dependencies: [...persistedNode.entry.ownDependencies],
    entry: cloneEntryState(persistedNode.entry),
    delivery: cloneDeliveryState(persistedNode.delivery),
    summary: { ...persistedNode.summary },
    ...(persistedNode.role === 'leaf' && structure.task.evidence !== undefined
      ? { evidence: structure.task.evidence }
      : {}),
    ...(structure.task.files !== undefined ? { files: [...structure.task.files] } : {}),
    ...(structure.task.resources !== undefined
      ? { resources: [...structure.task.resources] }
      : {}),
    ...(structure.task.driver !== undefined ? { driver: structure.task.driver } : {}),
    ...(doc.taskModel === 'workflow-v1' && structure.task.kind !== undefined ? { kind: structure.task.kind } : {}),
    ...(doc.taskModel === 'workflow-v1' && structure.task.joinMode !== undefined ? { joinMode: structure.task.joinMode } : {}),
  };
}

/**
 * Projects a parsed leaf-v1 Org task document and its shared execution/persisted graph
 * into an ownership + explicit-dependency graph without re-computing readiness gates.
 */
export function projectOrgTaskGraph(
  doc: OrgTasksDocument,
  options: ProjectOrgTaskGraphOptions = {}
): OrgTaskGraph {
  const persisted =
    options.persistedGraph ??
    buildPersistedOrgTaskGraph(doc, {
      sourcePath: options.sourcePath ?? doc.sourcePath,
      sourceSha256:
        options.sourceSha256 ??
        computeOrgTaskSourceSha256(
          Buffer.from((doc.hasBom ? '\uFEFF' : '') + doc.lines.map((line) => line.raw).join(''), 'utf-8')
        ),
      execution: options.execution,
    });

  const taskById = new Map(doc.tasks.map((entry) => [entry.task.id, entry]));
  const roleById = new Map<string, OrgTaskExecutionRole>(
    persisted.nodes.map((node) => [node.taskId, node.role])
  );

  const nodes = persisted.nodes.map((node) => projectNode(node, doc, taskById));
  if (doc.taskModel === 'workflow-v1') {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    for (const node of nodes) {
      if (node.kind !== 'join') continue;
      const branches = node.dependencies.map((id) => byId.get(id));
      const satisfied = node.joinMode === 'best_of_n'
        ? branches.some((branch) => branch?.state === 'DONE' && branch.delivery.delivered)
        : branches.length > 0 && branches.every((branch) => branch?.state === 'DONE' || branch?.state === 'CANCELLED');
      if (satisfied) {
        node.entry.blockedBy = node.entry.blockedBy.filter((blocker) => blocker.inherited || blocker.reason === 'cycle' || !node.dependencies.includes(blocker.dependencyId));
        node.entry.ready = node.entry.blockedBy.length === 0 && !persisted.diagnostics.some((diagnostic) => diagnostic.code === 'dependency_cycle' && diagnostic.taskIds.includes(node.id));
      }
    }
  }
  const rootIds: string[] = [];
  const parentIds: string[] = [];
  const leafIds: string[] = [];
  const ownership: OrgTaskGraphOwnershipEdge[] = [];

  for (const node of nodes) {
    if (node.parentId === undefined) {
      rootIds.push(node.id);
    } else {
      ownership.push({
        parentId: node.parentId,
        childId: node.id,
        kind: 'owns',
      });
    }
    if (node.role === 'parent') {
      parentIds.push(node.id);
    } else {
      leafIds.push(node.id);
    }
  }

  const edges: OrgTaskGraphDependencyEdge[] = persisted.edges.map((edge) => {
    const fromRole = roleById.get(edge.fromTaskId);
    if (!fromRole) {
      throw new Error(
        `Persisted graph edge references unknown source task '${edge.fromTaskId}' in '${doc.sourcePath}'.`
      );
    }
    const toRole = edge.resolved ? roleById.get(edge.toTaskId) : undefined;
    return {
      fromTaskId: edge.fromTaskId,
      toTaskId: edge.toTaskId,
      kind: 'depends_on',
      resolved: edge.resolved,
      fromRole,
      ...(toRole !== undefined ? { toRole } : {}),
    };
  });

  if (doc.taskModel === 'workflow-v1') {
    for (const node of nodes) {
      if (node.parentId !== undefined) {
        edges.push({ fromTaskId: node.id, toTaskId: node.parentId, kind: 'parent', resolved: true, fromRole: node.role, toRole: roleById.get(node.parentId) });
      }
      const target = taskById.get(node.id)?.task.revisits;
      if (target !== undefined) {
        const toRole = roleById.get(target);
        edges.push({ fromTaskId: node.id, toTaskId: target, kind: 'revisits', resolved: toRole !== undefined, fromRole: node.role, ...(toRole !== undefined ? { toRole } : {}) });
      }
    }
  }

  return {
    taskModel: persisted.taskModel,
    sourcePath: persisted.sourcePath,
    sourceSha256: persisted.sourceSha256,
    nodes,
    rootIds,
    parentIds,
    leafIds,
    ownership,
    edges,
    summary: { ...persisted.summary },
    cycleEdges: persisted.cycleEdges.map(cloneCycleEdge),
    diagnostics: persisted.diagnostics.map(cloneDiagnostic),
  };
}

/**
 * Parses a raw leaf-v1 Org task document and projects its shared dependency graph.
 */
export function buildOrgTaskGraphFromContent(
  content: string,
  sourcePath = 'tasks.org'
): OrgTaskGraph {
  const doc = parseOrgTasksDocument(content, sourcePath);
  return projectOrgTaskGraph(doc, {
    sourcePath,
    sourceSha256: computeOrgTaskSourceSha256(Buffer.from(content, 'utf-8')),
  });
}

/**
 * Loads an Org change's task graph via the shared OS cache store (reusing a
 * matching cached graph or recomputing from tasks.org on miss) and projects it
 * into an `OrgTaskGraph`.
 */
export async function loadProjectedOrgTaskGraph(
  options: LoadOrgTaskGraphOptions
): Promise<LoadProjectedOrgTaskGraphResult> {
  const loaded = await loadOrgTaskGraph(options);
  if (loaded.missing) {
    return {
      missing: true,
      sourcePath: loaded.sourcePath,
      sourceRelativePath: loaded.sourceRelativePath,
      graphPath: loaded.graphPath,
      source: 'missing',
      persisted: false,
    };
  }

  const doc =
    loaded.doc ?? parseOrgTasksDocument(loaded.sourceBytes.toString('utf-8'), loaded.sourcePath);
  const graph = projectOrgTaskGraph(doc, {
    persistedGraph: loaded.graph,
    sourcePath: loaded.sourceRelativePath,
    sourceSha256: loaded.sourceSha256,
  });

  return {
    missing: false,
    sourcePath: loaded.sourcePath,
    sourceRelativePath: loaded.sourceRelativePath,
    sourceSha256: loaded.sourceSha256,
    graphPath: loaded.graphPath,
    graph,
    persistedGraph: loaded.graph,
    doc,
    source: loaded.source,
    ...(loaded.invalidationReason !== undefined
      ? { invalidationReason: loaded.invalidationReason }
      : {}),
    persisted: loaded.persisted,
    ...(loaded.persistenceWarning !== undefined
      ? { persistenceWarning: loaded.persistenceWarning }
      : {}),
  };
}

export interface OrgTaskRunnableCandidate {
  id: string;
  taskId: string;
  position: string;
  orgId: string;
  title: string;
  state: OrgTaskState;
  parentId?: string;
  files?: string[];
  resources?: string[];
  driver?: string;
  kind?: OrgTaskGraphNode['kind'];
  dependencies?: string[];
}

export interface OrgTaskRunnableBlocker {
  dependencyId: string;
  dependencyPosition?: string;
  dependencyTitle?: string;
  dependencyState?: OrgTaskState;
  deliveryReason?: OrgTaskDeliveryReason;
  sourceTaskId: string;
  sourcePosition?: string;
  inherited: boolean;
  reason: OrgTaskEntryBlocker['reason'] | 'gate_pending' | 'join_pending' | 'join_aborted' | 'decision_pending';
}

export interface OrgTaskBlockedCandidate extends OrgTaskRunnableCandidate {
  blockedBy: OrgTaskRunnableBlocker[];
  incomplete: string[];
  unknown: string[];
  deliveryReason?: OrgTaskDeliveryReason;
  reason?: string;
}

export interface OrgTaskRunnableResult {
  state: 'empty' | 'all_done' | 'runnable' | 'blocked';
  startable: OrgTaskRunnableCandidate[];
  resumable: OrgTaskRunnableCandidate[];
  blocked: OrgTaskBlockedCandidate[];
  summary: OrgTaskSubtreeSummary;
  diagnostics: OrgTaskExecutionDiagnostic[];
}

function toRunnableCandidate(node: OrgTaskGraphNode): OrgTaskRunnableCandidate {
  return {
    id: node.position,
    taskId: node.position,
    position: node.position,
    orgId: node.id,
    title: node.title,
    state: node.state,
    ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
    ...(node.files !== undefined ? { files: [...node.files] } : {}),
    ...(node.resources !== undefined ? { resources: [...node.resources] } : {}),
    ...(node.driver !== undefined ? { driver: node.driver } : {}),
    ...(node.kind !== undefined ? { kind: node.kind, dependencies: node.dependencies } : {}),
  };
}

function buildBlockedCandidate(
  node: OrgTaskGraphNode,
  byId: ReadonlyMap<string, OrgTaskGraphNode>,
  diagnostics: readonly OrgTaskExecutionDiagnostic[]
): OrgTaskBlockedCandidate {
  const blockedBy: OrgTaskRunnableBlocker[] = [];
  const incomplete = new Set<string>();
  const unknown = new Set<string>();
  const inheritedAncestors = new Set<string>();
  const blockedIds = new Set<string>([node.id, ...node.ancestorIds]);

  for (const blocker of node.entry.blockedBy) {
    blockedIds.add(blocker.dependencyId);
    blockedIds.add(blocker.sourceTaskId);
    const dep = byId.get(blocker.dependencyId);
    const source = byId.get(blocker.sourceTaskId);

    blockedBy.push({
      dependencyId: blocker.dependencyId,
      ...(dep ? { dependencyPosition: dep.position, dependencyTitle: dep.title, dependencyState: dep.state, deliveryReason: dep.delivery.reason } : {}),
      sourceTaskId: blocker.sourceTaskId,
      ...(source ? { sourcePosition: source.position } : {}),
      inherited: blocker.inherited,
      reason: node.kind === 'join' ? (dep?.state === 'ABORTED' ? 'join_aborted' : 'join_pending') : dep?.kind === 'gate' ? 'gate_pending' : dep?.kind === 'join' ? 'join_pending' : dep?.kind === 'decision' ? 'decision_pending' : blocker.reason,
    });

    if (blocker.inherited) {
      inheritedAncestors.add(
        source ? `${source.position} (id:${source.id})` : `id:${blocker.sourceTaskId}`
      );
    }

    if (blocker.reason === 'unknown' || !dep) {
      unknown.add(`id:${blocker.dependencyId}`);
      continue;
    }

    if (blocker.reason === 'cancelled') {
      incomplete.add(`${dep.position} (id:${dep.id}, CANCELLED)`);
    } else if (blocker.reason === 'aborted') {
      incomplete.add(`${dep.position} (id:${dep.id}, ABORTED)`);
    } else if (blocker.reason === 'cycle') {
      incomplete.add(`${dep.position} (id:${dep.id}, CYCLE)`);
    } else if (dep.state === 'DONE' && !dep.delivery.delivered) {
      incomplete.add(`${dep.position} (id:${dep.id}, ${dep.delivery.reason})`);
    } else {
      incomplete.add(`${dep.position} (id:${dep.id})`);
    }
  }

  const reasonParts: string[] = [];
  if (inheritedAncestors.size > 0) {
    reasonParts.push(`inherited from ancestor ${[...inheritedAncestors].join(', ')}`);
  }
  if (node.entry.blockedBy.some((blocker) => blocker.reason === 'aborted')) {
    reasonParts.push('aborted dependency; reopen, cancel, or adjust dependencies');
  }

  const hasCycleBlocker =
    !node.entry.ready &&
    (node.entry.blockedBy.some((blocker) => blocker.reason === 'cycle') ||
      node.entry.blockedBy.length === 0);
  if (hasCycleBlocker) {
    const cycleMessages = new Set<string>();
    for (const diag of diagnostics) {
      if (
        diag.code === 'dependency_cycle' &&
        diag.taskIds.some((taskId) => blockedIds.has(taskId))
      ) {
        cycleMessages.add(diag.message);
      }
    }
    reasonParts.push(...cycleMessages);
  }

  if (node.state === 'VERIFY') {
    reasonParts.push('task is VERIFY; awaiting independent acceptance');
  } else if (node.state === 'ABORTED') {
    reasonParts.push('task is ABORTED; reopen, cancel, or adjust dependencies');
  } else if (node.state === 'DONE' && !node.delivery.delivered) {
    if (node.delivery.reason !== 'entry_blocked') {
      reasonParts.push(`DONE leaf is not delivered (${node.delivery.reason})`);
    } else if (node.delivery.evidence && !node.delivery.evidence.validPass) {
      reasonParts.push(`DONE leaf is not delivered (${node.delivery.evidence.status})`);
    }
  } else if (node.state === 'CANCELLED' && !node.delivery.cancelled) {
    reasonParts.push(`CANCELLED leaf lacks a valid cancellation record (${node.delivery.reason})`);
  }

  if (node.kind === 'decision' && node.state === 'WAITING') reasonParts.push('decision_pending');
  if (blockedBy.some((blocker) => blocker.reason === 'gate_pending')) reasonParts.push('gate_pending');
  if (blockedBy.some((blocker) => blocker.reason === 'decision_pending')) reasonParts.push('decision_pending');
  if (node.kind !== 'join' && blockedBy.some((blocker) => blocker.reason === 'join_pending')) reasonParts.push('join_pending');
  if (node.kind === 'join' && blockedBy.length > 0) reasonParts.push(blockedBy.some((blocker) => blocker.reason === 'join_aborted') ? 'join_aborted' : 'join_pending');
  const reason = reasonParts.join('; ');
  return {
    ...toRunnableCandidate(node),
    blockedBy,
    incomplete: [...incomplete],
    unknown: [...unknown],
    ...(node.state === 'DONE' || node.state === 'CANCELLED'
      ? { deliveryReason: node.delivery.reason }
      : {}),
    ...(reason ? { reason } : {}),
  };
}

export interface OrgTaskWave {
  /** 1-based position of this wave in the deterministic greedy packing. */
  index: number;
  tasks: OrgTaskRunnableCandidate[];
}

export interface OrgTaskNewlyReadyEntry {
  id: string;
  title: string;
  wave?: number;
}

export interface OrgTaskBlockedDownstreamEntry {
  id: string;
  title: string;
  wave?: number;
  reason?: string;
}

export interface GroupOrgTaskWavesOptions {
  /** Path semantics for ownership folding; defaults to the running platform. */
  platform?: NodeJS.Platform;
}

interface OrgTaskWaveClaims {
  /** Normalized ownership keys of every provable, non-excluded file claim. */
  fileKeys: string[];
  /** True only when at least one positive `:FILES:` pattern was declared and every one normalized. */
  filesProvable: boolean;
  resources: string[];
}

function positionParts(position: string): number[] | undefined {
  const parts = position.split('.');
  if (parts.length === 0 || parts.some((part) => !/^\d+$/u.test(part))) return undefined;
  return parts.map((part) => Number(part));
}

/**
 * Document order for wave packing: numeric position segments compare before the
 * lexical spelling, and the stable org ID breaks any remaining tie so one input
 * always yields one ordering.
 */
function compareOrgTaskWaveOrder(
  left: OrgTaskRunnableCandidate,
  right: OrgTaskRunnableCandidate
): number {
  const leftParts = positionParts(left.position);
  const rightParts = positionParts(right.position);
  if (leftParts && rightParts) {
    const length = Math.min(leftParts.length, rightParts.length);
    for (let index = 0; index < length; index += 1) {
      if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
    }
    if (leftParts.length !== rightParts.length) return leftParts.length - rightParts.length;
  } else if (leftParts) {
    return -1;
  } else if (rightParts) {
    return 1;
  } else if (left.position !== right.position) {
    return left.position < right.position ? -1 : 1;
  }
  return left.orgId < right.orgId ? -1 : left.orgId > right.orgId ? 1 : 0;
}

/** A leading `!` marks a picomatch exclusion, so it never claims ownership itself. */
function splitOrgTaskWaveFilePattern(declared: string): { pattern: string; excluded: boolean } {
  let bangs = 0;
  while (bangs < declared.length && declared[bangs] === '!') bangs += 1;
  return { pattern: declared.slice(bangs), excluded: bangs % 2 === 1 };
}

/** Windows and macOS fold case, so two spellings may name one file there. */
function waveOwnershipKey(normalized: string, platform: NodeJS.Platform): string {
  return platform === 'win32' || platform === 'darwin' ? normalized.toLowerCase() : normalized;
}

/**
 * Derives what a candidate provably owns. A glob, absolute, escaping or otherwise
 * unusable pattern cannot be proven disjoint from anything, and a candidate that
 * declares no positive `:FILES:` pattern has no provable ownership at all; both
 * cases are recorded as unprovable instead of being repaired or ignored.
 */
function buildOrgTaskWaveClaims(
  candidate: OrgTaskRunnableCandidate,
  platform: NodeJS.Platform
): OrgTaskWaveClaims {
  const keys = new Set<string>();
  let positive = 0;
  let provable = true;
  for (const declared of candidate.files ?? []) {
    const { pattern, excluded } = splitOrgTaskWaveFilePattern(declared);
    if (excluded) continue;
    positive += 1;
    const normalized = normalizeOrgTaskDispatchPath(pattern);
    if (!normalized.ok) {
      provable = false;
      continue;
    }
    keys.add(waveOwnershipKey(normalized.path, platform));
  }
  return {
    fileKeys: [...keys].sort(),
    filesProvable: provable && positive > 0,
    resources: [...new Set(candidate.resources ?? [])].sort(),
  };
}

/** Any unprovable claim conflicts with everything; otherwise overlap is exact key or resource equality. */
function orgTaskWaveClaimsConflict(
  left: OrgTaskWaveClaims,
  right: OrgTaskWaveClaims
): boolean {
  if (!left.filesProvable || !right.filesProvable) return true;
  const rightKeys = new Set(right.fileKeys);
  if (left.fileKeys.some((key) => rightKeys.has(key))) return true;
  const rightResources = new Set(right.resources);
  return left.resources.some((resource) => rightResources.has(resource));
}

/**
 * Groups the startable and resumable candidates of one `--runnable` snapshot into
 * ordered mutex waves by greedy first-fit on the current wave: candidates are visited
 * in document order, join the current wave only when every declared write scope and
 * exclusive resource proves disjoint, and otherwise open the next wave. Nothing is
 * written to the change directory or task graph cache, and no task state changes.
 */
export function groupOrgTaskWaves(
  runnable: OrgTaskRunnableResult,
  options: GroupOrgTaskWavesOptions = {}
): OrgTaskWave[] {
  const platform = options.platform ?? process.platform;
  const ordered = [...runnable.startable, ...runnable.resumable].sort(compareOrgTaskWaveOrder);
  const packed: { index: number; tasks: OrgTaskRunnableCandidate[]; claims: OrgTaskWaveClaims[] }[] = [];
  for (const task of ordered) {
    const claims = buildOrgTaskWaveClaims(task, platform);
    const current = packed[packed.length - 1];
    if (current && current.claims.every((existing) => !orgTaskWaveClaimsConflict(existing, claims)) && current.tasks.every((existing) => !(task.kind === 'join' && task.dependencies?.includes(existing.orgId)) && !(existing.kind === 'join' && existing.dependencies?.includes(task.orgId)))) {
      current.tasks.push(task);
      current.claims.push(claims);
      continue;
    }
    packed.push({ index: packed.length + 1, tasks: [task], claims: [claims] });
  }
  return packed.map(({ index, tasks }) => ({ index, tasks }));
}

/**
 * Classifies all unclosed leaf tasks across the shared execution graph into startable (`TODO`),
 * resumable (`DOING`), and blocked candidates without re-evaluating gate or cycle logic.
 */
export function selectRunnableOrgTasks(graph: OrgTaskGraph): OrgTaskRunnableResult {
  const summary = { ...graph.summary };
  const diagnostics = graph.diagnostics.map(cloneDiagnostic);
  if (graph.nodes.length === 0) {
    return {
      state: 'empty',
      startable: [],
      resumable: [],
      blocked: [],
      summary,
      diagnostics,
    };
  }

  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const startable: OrgTaskRunnableCandidate[] = [];
  const resumable: OrgTaskRunnableCandidate[] = [];
  const blocked: OrgTaskBlockedCandidate[] = [];

  for (const node of graph.nodes) {
    if (node.role !== 'leaf' || node.delivery.closed) continue;

    if (node.kind === 'join' && node.dependencies.length === 0) {
      blocked.push({ ...buildBlockedCandidate(node, byId, graph.diagnostics), reason: 'join_pending' });
    } else if (node.state === 'TODO' && node.entry.ready) {
      startable.push(toRunnableCandidate(node));
    } else if (node.state === 'DOING' && node.entry.ready) {
      resumable.push(toRunnableCandidate(node));
    } else {
      blocked.push(buildBlockedCandidate(node, byId, graph.diagnostics));
    }
  }

  const state: OrgTaskRunnableResult['state'] =
    startable.length > 0 || resumable.length > 0
      ? 'runnable'
      : blocked.length > 0
        ? 'blocked'
        : 'all_done';

  return {
    state,
    startable,
    resumable,
    blocked,
    summary,
    diagnostics,
  };
}

/**
 * Returns leaf tasks that newly entered the startable set between two graph
 * snapshots (keyed by stable orgId, preserving document order) with optional
 * post-transition wave index.
 */
export function computeNewlyReadyOrgTasks(
  beforeGraph: OrgTaskGraph,
  afterGraph: OrgTaskGraph
): OrgTaskNewlyReadyEntry[] {
  const beforeStartableIds = new Set(
    selectRunnableOrgTasks(beforeGraph).startable.map((task) => task.orgId)
  );
  const afterRunnable = selectRunnableOrgTasks(afterGraph);
  const waveByOrgId = new Map<string, number>();
  for (const wave of groupOrgTaskWaves(afterRunnable)) {
    for (const task of wave.tasks) {
      waveByOrgId.set(task.orgId, wave.index);
    }
  }
  return afterRunnable.startable
    .filter((task) => !beforeStartableIds.has(task.orgId))
    .map((task) => {
      const wave = waveByOrgId.get(task.orgId);
      return {
        id: task.orgId,
        title: task.title,
        ...(wave !== undefined ? { wave } : {}),
      };
    });
}

/**
 * Returns unclosed downstream leaf tasks that remain blocked by any of the
 * specified aborted task IDs (direct or inherited dependencies), preserving
 * document order and attaching the derived blocking reason when present.
 */
export function computeBlockedDownstreamOrgTasks(
  afterGraph: OrgTaskGraph,
  abortedTaskIds: readonly string[]
): OrgTaskBlockedDownstreamEntry[] {
  const abortedSet = new Set(abortedTaskIds);
  if (abortedSet.size === 0) return [];
  const afterRunnable = selectRunnableOrgTasks(afterGraph);
  return afterRunnable.blocked
    .filter((task) => task.blockedBy.some((blocker) => abortedSet.has(blocker.dependencyId)))
    .map((task) => ({
      id: task.orgId,
      title: task.title,
      ...(task.reason !== undefined ? { reason: task.reason } : {}),
    }));
}
