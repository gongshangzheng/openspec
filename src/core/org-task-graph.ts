import {
  evaluateOrgTaskExecution,
  type OrgTaskDeliveryReason,
  type OrgTaskEntryBlocker,
  type OrgTaskEntryState,
  type OrgTaskExecutionCycleEdge,
  type OrgTaskExecutionDiagnostic,
  type OrgTaskExecutionGraph,
  type OrgTaskExecutionNode,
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
  kind: 'depends_on';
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
  derivedState: OrgTaskState;
  staleState: boolean;
  staleStateReason?: string;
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
  taskById: ReadonlyMap<string, OrgTasksDocument['tasks'][number]>,
  executionNode: OrgTaskExecutionNode | undefined
): OrgTaskGraphNode {
  const structure = taskById.get(persistedNode.taskId);
  if (!structure) {
    throw new Error(
      `Projected graph node '${persistedNode.taskId}' does not exist in parsed Org document '${doc.sourcePath}'.`
    );
  }
  const materializedState = persistedNode.state;
  const derivedState = executionNode?.derivedState ?? materializedState;
  const staleState = materializedState !== derivedState;
  return {
    id: persistedNode.taskId,
    position: persistedNode.position,
    title: structure.task.title,
    level: structure.level,
    depth: persistedNode.ancestorIds.length + 1,
    line: persistedNode.line,
    state: materializedState,
    materializedState,
    derivedState,
    staleState,
    ...(staleState
      ? {
          staleStateReason: `Materialized state ${materializedState} does not match derived state ${derivedState}`,
        }
      : {}),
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
  };
}

/**
 * Projects a parsed leaf-v1 Org task document and its shared execution/persisted graph
 * into an ownership + explicit-dependency graph. Entry/delivery gates come from the persisted
 * graph; each node also exposes its materialized and derived state so read-only views can mark
 * stale parent headings without treating them as graph errors.
 */
export function projectOrgTaskGraph(
  doc: OrgTasksDocument,
  options: ProjectOrgTaskGraphOptions = {}
): OrgTaskGraph {
  const execution = options.execution ?? evaluateOrgTaskExecution(doc);
  const persisted =
    options.persistedGraph ??
    buildPersistedOrgTaskGraph(doc, {
      sourcePath: options.sourcePath ?? doc.sourcePath,
      sourceSha256:
        options.sourceSha256 ??
        computeOrgTaskSourceSha256(
          Buffer.from((doc.hasBom ? '\uFEFF' : '') + doc.lines.map((line) => line.raw).join(''), 'utf-8')
        ),
      execution,
    });

  const taskById = new Map(doc.tasks.map((entry) => [entry.task.id, entry]));
  const executionNodeById = new Map(
    execution.nodes.map((node) => [node.taskId, node] as const)
  );
  const roleById = new Map<string, OrgTaskExecutionRole>(
    persisted.nodes.map((node) => [node.taskId, node.role])
  );

  const nodes = persisted.nodes.map((node) =>
    projectNode(node, doc, taskById, executionNodeById.get(node.taskId))
  );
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
    execution: evaluateOrgTaskExecution(doc),
  });
}

/**
 * Loads an Org change's persisted task graph via the shared store (reusing valid cache
 * or rebuilding/refreshing on mismatch) and projects it into an `OrgTaskGraph`.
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
    execution: loaded.execution,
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
  reason: OrgTaskEntryBlocker['reason'];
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
      reason: blocker.reason,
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

  if (node.state === 'DONE' && !node.delivery.delivered) {
    if (node.delivery.reason !== 'entry_blocked') {
      reasonParts.push(`DONE leaf is not delivered (${node.delivery.reason})`);
    } else if (node.delivery.evidence && !node.delivery.evidence.validPass) {
      reasonParts.push(`DONE leaf is not delivered (${node.delivery.evidence.status})`);
    }
  } else if (node.state === 'CANCELLED' && !node.delivery.cancelled) {
    reasonParts.push(`CANCELLED leaf lacks a valid cancellation record (${node.delivery.reason})`);
  } else if (node.state === 'ABORTED') {
    reasonParts.push('ABORTED leaf is not runnable; reopen it to retry or cancel it');
  }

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

    if (node.state === 'TODO' && node.entry.ready) {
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
