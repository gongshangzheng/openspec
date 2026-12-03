import {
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
