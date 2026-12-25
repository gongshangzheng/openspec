import {
  DECISION_BLOCKER_SOURCES,
  DECISION_DECIDERS,
  DECISION_DECIDER_STATUSES,
  validateDecisionSlug,
  type ChangeDecisions,
  type DecisionBlockerSource,
  type DecisionDecider,
  type DecisionDeciderStatus,
  type DecisionOption,
} from './change-decisions.js';
import {
  type OrgTaskDecisionContext,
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
  buildOrgTaskDependencyDeclarations,
  type OrgTaskDependencyDeclaration,
} from './org-task-dependencies.js';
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
  kind: 'depends_on' | 'parent' | 'revisits' | 'tag_depends_on';
  resolved: boolean;
  declaration?: string;
  fromRole: OrgTaskExecutionRole;
  toRole?: OrgTaskExecutionRole;
}

export interface OrgTaskGraphNode {
  id: string;
  handle?: string;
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
  tags?: string[];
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
  decisionContext?: OrgTaskDecisionContext;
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
  dependencyDeclarations: OrgTaskDependencyDeclaration[];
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
    ...(structure.task.handle ? { handle: structure.task.handle } : {}),
    ...(structure.task.tags ? { tags: [...structure.task.tags] } : {}),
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
    ...(doc.taskModel === 'workflow-v1' && structure.task.kind === 'decision'
      ? {
          decisionContext: {
            title: structure.task.title,
            question: structure.task.description.trim(),
            options: [...(structure.task.options ?? [])],
          },
        }
      : {}),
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
  const dependencyDeclarations = buildOrgTaskDependencyDeclarations(doc).declarations;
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

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const edges: OrgTaskGraphDependencyEdge[] = dependencyDeclarations.flatMap((declaration) => {
    const fromRole = roleById.get(declaration.sourceTaskId);
    if (!fromRole) {
      throw new Error(
        `Dependency declaration references unknown source task '${declaration.sourceTaskId}' in '${doc.sourcePath}'.`
      );
    }
    const targets = declaration.type === 'tag'
      ? declaration.memberIds
      : declaration.targetId
        ? [declaration.targetId]
        : [declaration.declaration];
    return targets.map((toTaskId) => {
      const toRole = roleById.get(toTaskId);
      return {
        fromTaskId: declaration.sourceTaskId,
        toTaskId,
        kind: declaration.type === 'tag' ? 'tag_depends_on' : 'depends_on',
        resolved: nodeById.has(toTaskId),
        declaration: declaration.declaration,
        fromRole,
        ...(toRole !== undefined ? { toRole } : {}),
      };
    });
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
    dependencyDeclarations,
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

export interface OrgTaskGraphDependencyProjection extends OrgTaskDependencyDeclaration {
  sourcePosition: string;
  visibleMemberIds: string[];
  hasHiddenMembers: boolean;
  satisfied: boolean;
}

export interface OrgTaskDependencyReverseReference {
  targetId: string;
  direct: OrgTaskGraphDependencyProjection[];
  viaTags: OrgTaskGraphDependencyProjection[];
}

export interface OrgTaskDependencyGraphIndex {
  forward: OrgTaskGraphDependencyProjection[];
  reverse: OrgTaskDependencyReverseReference[];
}

function projectDependencyDeclaration(
  declaration: OrgTaskDependencyDeclaration,
  graph: OrgTaskGraph,
  visibleTaskIds?: ReadonlySet<string>
): OrgTaskGraphDependencyProjection {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const source = byId.get(declaration.sourceTaskId)!;
  const visible = visibleTaskIds ?? new Set(graph.nodes.map((node) => node.id));
  const visibleMemberIds = declaration.memberIds.filter((memberId) => visible.has(memberId));
  const memberIds = declaration.type === 'direct' && declaration.targetId !== undefined
    ? [declaration.targetId]
    : declaration.memberIds;
  return {
    ...declaration,
    ...(declaration.type === 'direct' && !visible.has(declaration.targetId ?? '')
      ? { targetId: undefined }
      : {}),
    sourcePosition: source.position,
    visibleMemberIds,
    hasHiddenMembers: memberIds.some((memberId) => !visible.has(memberId)),
    satisfied: memberIds.length > 0 && memberIds.every(
      (memberId) => byId.get(memberId)?.delivery.closed === true
    ),
  };
}

export function projectOrgTaskDependencyIndex(
  graph: OrgTaskGraph,
  visibleTaskIds?: ReadonlySet<string>
): OrgTaskDependencyGraphIndex {
  const visible = visibleTaskIds ?? new Set(graph.nodes.map((node) => node.id));
  const forward = graph.dependencyDeclarations
    .filter((declaration) => visible.has(declaration.sourceTaskId))
    .map((declaration) => projectDependencyDeclaration(declaration, graph, visible));

  const reverse: OrgTaskDependencyReverseReference[] = [];
  for (const targetId of graph.nodes
    .map((node) => node.id)
    .filter((nodeId) => visible.has(nodeId))) {
    const direct: OrgTaskGraphDependencyProjection[] = [];
    const viaTags: OrgTaskGraphDependencyProjection[] = [];
    for (const declaration of forward) {
      const referencesTarget = declaration.type === 'direct'
        ? declaration.targetId === targetId
        : declaration.memberIds.includes(targetId);
      if (!referencesTarget) continue;
      const projected = projectDependencyDeclaration(declaration, graph, visible);
      if (declaration.type === 'direct') direct.push(projected);
      else viaTags.push(projected);
    }
    if (direct.length > 0 || viaTags.length > 0) {
      reverse.push({ targetId, direct, viaTags });
    }
  }
  return { forward, reverse };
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
  dependencyIds?: string[];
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
    dependencyIds: [...node.entry.effectiveDependencies],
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
      reason: node.kind === 'join' ? (dep?.state === 'ABORTED' ? 'join_aborted' : 'join_pending') : dep?.kind === 'gate' ? 'gate_pending' : dep?.kind === 'join' ? 'join_pending' : dep?.kind === 'decision' && dep.state === 'WAITING' ? 'decision_pending' : blocker.reason,
    });

    if (blocker.inherited) {
      inheritedAncestors.add(
        source ? `${source.position} (id:${source.id})` : `id:${blocker.sourceTaskId}`
      );
    }

    if (blocker.reason === 'empty_tag') {
      incomplete.add(`${blocker.dependencyId} (empty tag)`);
      continue;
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
    const taskDependencyIds = task.dependencyIds ?? task.dependencies ?? [];
    if (current && current.claims.every((existing) => !orgTaskWaveClaimsConflict(existing, claims)) && current.tasks.every((existing) => {
      const existingDependencyIds = existing.dependencyIds ?? existing.dependencies ?? [];
      return !(task.kind === 'join' && taskDependencyIds.includes(existing.orgId)) &&
        !(existing.kind === 'join' && existingDependencyIds.includes(task.orgId));
    })) {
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

export interface PendingDecisionSummary {
  node_id: string;
  title: string;
  question: string;
  declared_options: DecisionOption[];
  blocker_source: DecisionBlockerSource;
  blocked_task_id?: string;
  decider: DecisionDecider;
  decider_status: DecisionDeciderStatus;
  needs_you_id?: string;
}

export interface PendingDecisionProjection {
  pendingDecisions: PendingDecisionSummary[];
  byBlockedTaskId: Map<string, PendingDecisionSummary[]>;
}

export type PendingDecisionProjectionErrorCode =
  | 'multiple_pending_decisions'
  | 'duplicate_pending_decision'
  | 'missing_decision_context'
  | 'missing_decision_options'
  | 'invalid_blocker_source'
  | 'invalid_decider_state'
  | 'missing_needs_you_id'
  | 'decision_record_mismatch';

export class PendingDecisionProjectionError extends Error {
  constructor(
    message: string,
    public readonly code: PendingDecisionProjectionErrorCode,
    public readonly nodeId?: string
  ) {
    super(message);
    this.name = 'PendingDecisionProjectionError';
  }
}

export function validatePendingDecisionSummaries(
  summaries: readonly PendingDecisionSummary[]
): PendingDecisionSummary[] {
  const seenNodeIds = new Set<string>();
  for (const summary of summaries) {
    if (!summary.node_id.trim() || !summary.title.trim() || !summary.question.trim()) {
      throw new PendingDecisionProjectionError(
        `Pending decision summary for node '${summary.node_id || '<empty>'}' is missing node_id, title, or question.`,
        'missing_decision_context',
        summary.node_id || undefined
      );
    }
    if (!DECISION_BLOCKER_SOURCES.includes(summary.blocker_source)) {
      throw new PendingDecisionProjectionError(
        `Pending decision summary for node '${summary.node_id}' has invalid blocker_source '${String(summary.blocker_source)}'.`,
        'invalid_blocker_source',
        summary.node_id
      );
    }
    if (
      summary.blocker_source === 'upstream_decision_node' &&
      (!summary.blocked_task_id || summary.blocked_task_id.trim().length === 0)
    ) {
      throw new PendingDecisionProjectionError(
        `Pending decision summary for node '${summary.node_id}' requires blocked_task_id when blocker_source is 'upstream_decision_node'.`,
        'missing_decision_context',
        summary.node_id
      );
    }
    if (summary.blocker_source === 'decision_node' && summary.blocked_task_id !== undefined) {
      throw new PendingDecisionProjectionError(
        `Pending decision summary for node '${summary.node_id}' must not include blocked_task_id when blocker_source is 'decision_node'.`,
        'invalid_blocker_source',
        summary.node_id
      );
    }
    if (!Array.isArray(summary.declared_options) || summary.declared_options.length === 0) {
      throw new PendingDecisionProjectionError(
        `Pending decision summary for node '${summary.node_id}' must declare at least one option.`,
        'missing_decision_options',
        summary.node_id
      );
    }
    const seenSlugs = new Set<string>();
    for (const option of summary.declared_options) {
      validateDecisionSlug(option.slug, 'pendingDecisions');
      if (!option.summary.trim()) {
        throw new PendingDecisionProjectionError(
          `Pending decision option '${option.slug}' for node '${summary.node_id}' must have a non-empty summary.`,
          'missing_decision_context',
          summary.node_id
        );
      }
      if (seenSlugs.has(option.slug)) {
        throw new PendingDecisionProjectionError(
          `Pending decision summary for node '${summary.node_id}' contains duplicate option slug '${option.slug}'.`,
          'missing_decision_options',
          summary.node_id
        );
      }
      seenSlugs.add(option.slug);
    }
    if (!DECISION_DECIDERS.includes(summary.decider)) {
      throw new PendingDecisionProjectionError(
        `Pending decision summary for node '${summary.node_id}' has invalid decider '${String(summary.decider)}'.`,
        'invalid_decider_state',
        summary.node_id
      );
    }
    if (!DECISION_DECIDER_STATUSES.includes(summary.decider_status)) {
      throw new PendingDecisionProjectionError(
        `Pending decision summary for node '${summary.node_id}' has invalid decider_status '${String(summary.decider_status)}'.`,
        'invalid_decider_state',
        summary.node_id
      );
    }
    if (summary.decider_status === 'needs_you_active') {
      if (summary.decider !== 'human') {
        throw new PendingDecisionProjectionError(
          `Pending decision summary for node '${summary.node_id}' must use decider 'human' when decider_status is 'needs_you_active'.`,
          'invalid_decider_state',
          summary.node_id
        );
      }
      if (!summary.needs_you_id || summary.needs_you_id.trim().length === 0) {
        throw new PendingDecisionProjectionError(
          `Pending decision summary for node '${summary.node_id}' requires needs_you_id when decider_status is 'needs_you_active'.`,
          'missing_needs_you_id',
          summary.node_id
        );
      }
    } else if (summary.decider_status === 'auto_resolution_pending') {
      if (summary.decider !== 'planner_or_coordinator') {
        throw new PendingDecisionProjectionError(
          `Pending decision summary for node '${summary.node_id}' must use decider 'planner_or_coordinator' when decider_status is 'auto_resolution_pending'.`,
          'invalid_decider_state',
          summary.node_id
        );
      }
      if (summary.needs_you_id !== undefined) {
        throw new PendingDecisionProjectionError(
          `Pending decision summary for node '${summary.node_id}' must not include needs_you_id when decider_status is 'auto_resolution_pending'.`,
          'invalid_decider_state',
          summary.node_id
        );
      }
    } else {
      throw new PendingDecisionProjectionError(
        `Pending decision summary for node '${summary.node_id}' cannot have terminal decider_status '${summary.decider_status}'.`,
        'invalid_decider_state',
        summary.node_id
      );
    }
    if (seenNodeIds.has(summary.node_id)) {
      throw new PendingDecisionProjectionError(
        `Duplicate pending decision entry for node '${summary.node_id}'.`,
        'duplicate_pending_decision',
        summary.node_id
      );
    }
    seenNodeIds.add(summary.node_id);
  }
  if (summaries.length > 1) {
    throw new PendingDecisionProjectionError(
      `Change has multiple active pending decisions (${summaries.map((item) => item.node_id).join(', ')}); at most one active pending decision is allowed per Change.`,
      'multiple_pending_decisions',
      summaries[1].node_id
    );
  }
  return [...summaries];
}

function buildPendingDecisionSummary(
  decisionNodeId: string,
  blockerSource: DecisionBlockerSource,
  blockedTaskId: string | undefined,
  byId: ReadonlyMap<string, OrgTaskGraphNode>,
  decisions: ChangeDecisions | null
): PendingDecisionSummary {
  const decisionNode = byId.get(decisionNodeId);
  if (!decisionNode) {
    throw new PendingDecisionProjectionError(
      `Decision node '${decisionNodeId}' is missing from task graph.`,
      'missing_decision_context',
      decisionNodeId
    );
  }
  const title = (decisionNode.decisionContext?.title ?? decisionNode.title).trim();
  const question = (decisionNode.decisionContext?.question ?? '').trim();
  const rawOptions = decisionNode.decisionContext?.options ?? [];
  if (!title || !question) {
    throw new PendingDecisionProjectionError(
      `Decision node '${decisionNodeId}' is missing required title or question context.`,
      'missing_decision_context',
      decisionNodeId
    );
  }
  if (rawOptions.length === 0) {
    throw new PendingDecisionProjectionError(
      `Decision node '${decisionNodeId}' must declare at least one option in :OPTIONS:.`,
      'missing_decision_options',
      decisionNodeId
    );
  }

  let declaredOptions: DecisionOption[] = rawOptions.map((slug) => ({
    slug: validateDecisionSlug(slug, 'decisions.yaml'),
    summary: slug,
  }));
  let decider: DecisionDecider = 'planner_or_coordinator';
  let deciderStatus: DecisionDeciderStatus = 'auto_resolution_pending';
  let needsYouId: string | undefined;

  const pending = decisions?.pending;
  if (pending !== undefined) {
    if (pending.node_id !== undefined && pending.node_id !== decisionNodeId) {
      throw new PendingDecisionProjectionError(
        `Active decisions.yaml pending node '${pending.node_id}' does not match blocking decision node '${decisionNodeId}'.`,
        'decision_record_mismatch',
        decisionNodeId
      );
    }
    const matchesPending =
      pending.node_id === decisionNodeId ||
      (pending.node_id === undefined && pending.question === question);
    if (!matchesPending) {
      throw new PendingDecisionProjectionError(
        `Active decisions.yaml pending record does not match blocking decision node '${decisionNodeId}'.`,
        'decision_record_mismatch',
        decisionNodeId
      );
    }
    const recordSlugs = pending.options.map((option) => option.slug);
    const nodeSlugs = declaredOptions.map((option) => option.slug);
    if (
      recordSlugs.length !== nodeSlugs.length ||
      recordSlugs.some((slug, index) => slug !== nodeSlugs[index])
    ) {
      throw new PendingDecisionProjectionError(
        `Declared options for decision node '${decisionNodeId}' do not match decisions.yaml pending options.`,
        'decision_record_mismatch',
        decisionNodeId
      );
    }
    declaredOptions = pending.options.map((option) => ({
      slug: option.slug,
      summary: option.summary,
    }));
    decider = pending.decider;
    deciderStatus = pending.decider_status;
    needsYouId = pending.needs_you_id;
  }

  const summary: PendingDecisionSummary = {
    node_id: decisionNodeId,
    title,
    question,
    declared_options: declaredOptions,
    blocker_source: blockerSource,
    ...(blockerSource === 'upstream_decision_node' ? { blocked_task_id: blockedTaskId } : {}),
    decider,
    decider_status: deciderStatus,
    ...(needsYouId !== undefined ? { needs_you_id: needsYouId } : {}),
  };
  return validatePendingDecisionSummaries([summary])[0];
}

export function projectPendingDecisions(
  graph: OrgTaskGraph,
  runnable: OrgTaskRunnableResult,
  decisions: ChangeDecisions | null
): PendingDecisionProjection {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const byBlockedTaskId = new Map<string, PendingDecisionSummary[]>();
  const directByDecisionId = new Map<string, PendingDecisionSummary>();
  const firstUpstreamByDecisionId = new Map<string, PendingDecisionSummary>();
  const activeDecisionIds = new Set<string>();

  for (const candidate of runnable.blocked) {
    const isDirect = candidate.kind === 'decision' && candidate.state === 'WAITING';
    const upstreamDecisionIds = [
      ...new Set(
        candidate.blockedBy
          .filter((blocker) => blocker.reason === 'decision_pending')
          .map((blocker) => blocker.dependencyId)
      ),
    ];
    if (!isDirect && upstreamDecisionIds.length === 0) continue;

    const candidateSummaries: PendingDecisionSummary[] = [];
    if (isDirect) {
      const summary = buildPendingDecisionSummary(
        candidate.orgId,
        'decision_node',
        undefined,
        byId,
        decisions
      );
      activeDecisionIds.add(candidate.orgId);
      directByDecisionId.set(candidate.orgId, summary);
      candidateSummaries.push(summary);
    }
    for (const decisionNodeId of upstreamDecisionIds) {
      const summary = buildPendingDecisionSummary(
        decisionNodeId,
        'upstream_decision_node',
        candidate.orgId,
        byId,
        decisions
      );
      activeDecisionIds.add(decisionNodeId);
      if (!firstUpstreamByDecisionId.has(decisionNodeId)) {
        firstUpstreamByDecisionId.set(decisionNodeId, summary);
      }
      candidateSummaries.push(summary);
    }
    byBlockedTaskId.set(candidate.orgId, validatePendingDecisionSummaries(candidateSummaries));
  }

  if (activeDecisionIds.size === 0) {
    return { pendingDecisions: [], byBlockedTaskId };
  }
  if (activeDecisionIds.size > 1) {
    const ids = [...activeDecisionIds];
    throw new PendingDecisionProjectionError(
      `Change has multiple active pending decision nodes (${ids.join(', ')}); at most one active pending decision is allowed per Change.`,
      'multiple_pending_decisions',
      ids[1]
    );
  }
  const [singleDecisionId] = activeDecisionIds;
  const topLevel =
    directByDecisionId.get(singleDecisionId) ?? firstUpstreamByDecisionId.get(singleDecisionId)!;
  return {
    pendingDecisions: validatePendingDecisionSummaries([topLevel]),
    byBlockedTaskId,
  };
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
