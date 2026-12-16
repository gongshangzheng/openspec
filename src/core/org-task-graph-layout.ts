import type { OrgTaskGraph, OrgTaskGraphNode } from './org-task-graph.js';
import { computeOrgTaskGraphWaves, type OrgTaskGraphWaves } from './org-task-graph-waves.js';

export interface OrgTaskGraphLayoutNode {
  id: string;
  position: string;
  role: OrgTaskGraphNode['role'];
  depth: number;
  state: OrgTaskGraphNode['materializedState'];
  parentId?: string;
  childIds: string[];
  visible: boolean;
  collapsed: boolean;
  hiddenDescendantCount: number;
  level: number;
  wave: number;
  orderInLevel: number;
  treeDepth: number;
  treeOrder: number;
  files?: string[];
  resources?: string[];
}

export interface OrgTaskGraphLayoutEdge {
  fromTaskId: string;
  toTaskId: string;
  resolved: boolean;
  visible: boolean;
}

export interface OrgTaskGraphTreeEdge {
  parentId: string;
  childId: string;
  kind: 'parent_child';
  visible: boolean;
}

export type OrgTaskGraphLayoutDiagnostic =
  | {
      code: 'multiple_parents';
      taskId: string;
      parentIds: string[];
      message: string;
    }
  | {
      code: 'orphan_node';
      taskId: string;
      parentId?: string;
      message: string;
    }
  | {
      code: 'dependency_cycle';
      taskIds: string[];
      message: string;
    };

export interface OrgTaskGraphLayout {
  depth: number | null;
  nodes: OrgTaskGraphLayoutNode[];
  edges: OrgTaskGraphLayoutEdge[];
  treeEdges: OrgTaskGraphTreeEdge[];
  hiddenTaskIds: string[];
  omittedDependencyCount: number;
  unresolvedDependencyCount: number;
  waves: OrgTaskGraphWaves;
  diagnostics: OrgTaskGraphLayoutDiagnostic[];
}

export interface ComputeOrgTaskGraphLayoutOptions {
  /** Number of task levels to expand, counting the top level as 1. Omit for full expansion. */
  depth?: number;
}

function compareByIdOrder(order: ReadonlyMap<string, number>, left: string, right: string): number {
  return (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER);
}

/**
 * Computes the shared, renderer-independent visibility and hierarchy projection for a task graph.
 * Every task is a tree node under its single parent; dependency edges overlay that tree.
 * The result contains only graph semantics and ordering; it has no coordinates or rendered text.
 */
export function computeOrgTaskGraphLayout(
  graph: OrgTaskGraph,
  options: ComputeOrgTaskGraphLayoutOptions = {}
): OrgTaskGraphLayout {
  if (options.depth !== undefined && (!Number.isInteger(options.depth) || options.depth < 1)) {
    throw new Error(`Invalid depth ${String(options.depth)}: expected a positive integer.`);
  }

  const visibleDepth = options.depth ?? Number.POSITIVE_INFINITY;
  const waves = computeOrgTaskGraphWaves(graph);
  const sourceNodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const graphOrder = new Map(graph.nodes.map((node, index) => [node.id, index]));

  const hiddenTaskIds = graph.nodes.filter((node) => node.depth > visibleDepth).map((node) => node.id);
  const hiddenIds = new Set(hiddenTaskIds);
  const visibleNodes = graph.nodes.filter((node) => !hiddenIds.has(node.id));
  const visibleIds = new Set(visibleNodes.map((node) => node.id));

  // Leaf levels follow dependency depth through a memoized DFS. A back edge to
  // a node already being visited contributes 0, so cyclic input stays
  // renderable and deterministic for a given graph order.
  const resolvedEdgesBySource = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!edge.resolved) continue;
    const targets = resolvedEdgesBySource.get(edge.fromTaskId);
    if (targets) targets.push(edge.toTaskId);
    else resolvedEdgesBySource.set(edge.fromTaskId, [edge.toTaskId]);
  }
  const levelById = new Map<string, number>();
  const visiting = new Set<string>();
  const levelFor = (id: string): number => {
    const known = levelById.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    const node = sourceNodes.get(id);
    if (!node || node.role !== 'leaf') return 0;
    visiting.add(id);
    let level = 0;
    for (const targetId of resolvedEdgesBySource.get(id) ?? []) {
      const prerequisite = sourceNodes.get(targetId);
      if (prerequisite?.role === 'leaf') level = Math.max(level, levelFor(prerequisite.id) + 1);
    }
    visiting.delete(id);
    levelById.set(id, level);
    return level;
  };
  for (const node of graph.nodes) if (node.role === 'leaf') levelFor(node.id);

  const parentWave = (node: OrgTaskGraphNode): number => {
    if (node.role === 'leaf') return 0;
    const descendantWaves = node.descendantLeafIds
      .map((leafId) => waves.byTaskId.get(leafId)?.wave)
      .filter((wave): wave is number => wave !== undefined);
    return descendantWaves.length > 0 ? Math.min(...descendantWaves) : 0;
  };

  const hiddenDescendantCounts = new Map<string, number>();
  for (const hiddenId of hiddenTaskIds) {
    const hiddenNode = sourceNodes.get(hiddenId);
    if (!hiddenNode) continue;
    for (const ancestorId of new Set(hiddenNode.ancestorIds)) {
      hiddenDescendantCounts.set(ancestorId, (hiddenDescendantCounts.get(ancestorId) ?? 0) + 1);
    }
  }

  const diagnostics: OrgTaskGraphLayoutDiagnostic[] = [];
  const parentRefs = new Map<string, string[]>();
  const addParentRef = (childId: string, parentId: string): void => {
    const refs = parentRefs.get(childId);
    if (refs) {
      if (!refs.includes(parentId)) refs.push(parentId);
      return;
    }
    parentRefs.set(childId, [parentId]);
  };
  for (const node of graph.nodes) {
    if (node.parentId !== undefined) addParentRef(node.id, node.parentId);
    for (const childId of node.childIds) addParentRef(childId, node.id);
  }
  for (const edge of graph.ownership) addParentRef(edge.childId, edge.parentId);

  for (const [childId, refs] of parentRefs) {
    if (!sourceNodes.has(childId)) {
      diagnostics.push({
        code: 'orphan_node',
        taskId: childId,
        ...(refs[0] !== undefined ? { parentId: refs[0] } : {}),
        message: `Node '${childId}' is referenced as a child but is missing from the graph.`,
      });
      continue;
    }
    const missing = refs.filter((parentId) => !sourceNodes.has(parentId));
    if (missing.length > 0) {
      diagnostics.push({
        code: 'orphan_node',
        taskId: childId,
        parentId: missing[0],
        message: `Node '${childId}' references missing parent '${missing[0]}'.`,
      });
    }
    const distinct = [...new Set(refs)]
      .filter((parentId) => sourceNodes.has(parentId))
      .sort((left, right) => compareByIdOrder(graphOrder, left, right));
    if (distinct.length > 1) {
      diagnostics.push({
        code: 'multiple_parents',
        taskId: childId,
        parentIds: distinct,
        message: `Node '${childId}' has multiple parents: ${distinct.join(', ')}. The tree keeps one parent and reports the rest.`,
      });
    }
  }

  const effectiveParent = new Map<string, string>();
  for (const node of graph.nodes) {
    const refs = (parentRefs.get(node.id) ?? []).filter((parentId) => sourceNodes.has(parentId));
    if (refs.length === 0) continue;
    const preferred = node.parentId !== undefined && refs.includes(node.parentId)
      ? node.parentId
      : refs[0];
    effectiveParent.set(node.id, preferred);
  }

  const treeChildren = new Map<string, string[]>();
  for (const node of graph.nodes) {
    const parentId = effectiveParent.get(node.id);
    if (parentId === undefined) continue;
    const children = treeChildren.get(parentId);
    if (children) children.push(node.id);
    else treeChildren.set(parentId, [node.id]);
  }
  for (const children of treeChildren.values()) {
    children.sort((left, right) => compareByIdOrder(graphOrder, left, right));
  }

  const treeDepthById = new Map<string, number>();
  const treeOrderById = new Map<string, number>();
  const reachable = new Set<string>();
  let nextOrder = 0;
  const roots = graph.nodes
    .filter((node) => effectiveParent.get(node.id) === undefined)
    .map((node) => node.id);
  const visit = (id: string, treeDepth: number): void => {
    if (reachable.has(id)) return;
    reachable.add(id);
    treeDepthById.set(id, treeDepth);
    treeOrderById.set(id, nextOrder);
    nextOrder += 1;
    for (const childId of treeChildren.get(id) ?? []) visit(childId, treeDepth + 1);
  };
  for (const rootId of roots) visit(rootId, 1);
  const cyclicOrphans: string[] = [];
  for (const node of graph.nodes) {
    if (reachable.has(node.id)) continue;
    cyclicOrphans.push(node.id);
  }
  for (const id of cyclicOrphans) {
    if (!reachable.has(id)) visit(id, 1);
    if (!diagnostics.some((item) => item.code === 'orphan_node' && item.taskId === id)) {
      diagnostics.push({
        code: 'orphan_node',
        taskId: id,
        ...(effectiveParent.get(id) !== undefined ? { parentId: effectiveParent.get(id) } : {}),
        message: `Node '${id}' is not reachable from a root through its parent chain.`,
      });
    }
  }
  for (const cycle of graph.diagnostics) {
    if (cycle.code !== 'dependency_cycle') continue;
    diagnostics.push({
      code: 'dependency_cycle',
      taskIds: [...cycle.taskIds],
      message: cycle.message,
    });
  }

  const mutableNodes: OrgTaskGraphLayoutNode[] = visibleNodes.map((node) => {
    const hiddenDescendantCount = hiddenDescendantCounts.get(node.id) ?? 0;
    const layoutNode: OrgTaskGraphLayoutNode = {
      id: node.id,
      position: node.position,
      role: node.role,
      depth: node.depth,
      state: node.materializedState,
      ...(effectiveParent.get(node.id) !== undefined
        ? { parentId: effectiveParent.get(node.id) }
        : {}),
      childIds: (treeChildren.get(node.id) ?? []).filter((childId) => visibleIds.has(childId)),
      visible: true,
      collapsed: node.role === 'parent' && node.depth === visibleDepth,
      hiddenDescendantCount,
      level: node.role === 'leaf' ? levelById.get(node.id) ?? 0 : 0,
      wave: node.role === 'leaf'
        ? waves.byTaskId.get(node.id)?.wave ?? 0
        : parentWave(node),
      orderInLevel: 0,
      treeDepth: treeDepthById.get(node.id) ?? 1,
      treeOrder: treeOrderById.get(node.id) ?? 0,
      ...(node.files !== undefined ? { files: [...node.files] } : {}),
      ...(node.resources !== undefined ? { resources: [...node.resources] } : {}),
    };
    return layoutNode;
  });

  const leavesByLevel = new Map<number, OrgTaskGraphLayoutNode[]>();
  for (const node of mutableNodes) {
    if (node.role !== 'leaf') continue;
    const atLevel = leavesByLevel.get(node.level);
    if (atLevel) atLevel.push(node);
    else leavesByLevel.set(node.level, [node]);
  }
  for (const nodesAtLevel of leavesByLevel.values()) {
    nodesAtLevel.forEach((node, index) => { node.orderInLevel = index; });
  }

  const edges: OrgTaskGraphLayoutEdge[] = graph.edges.map((edge) => ({
    fromTaskId: edge.fromTaskId,
    toTaskId: edge.toTaskId,
    resolved: edge.resolved,
    visible: edge.resolved && visibleIds.has(edge.fromTaskId) && visibleIds.has(edge.toTaskId),
  }));

  const treeEdges: OrgTaskGraphTreeEdge[] = [];
  for (const node of graph.nodes) {
    const parentId = effectiveParent.get(node.id);
    if (parentId === undefined) continue;
    treeEdges.push({
      parentId,
      childId: node.id,
      kind: 'parent_child',
      visible: visibleIds.has(parentId) && visibleIds.has(node.id),
    });
  }

  diagnostics.sort((left, right) => {
    const codeOrder = left.code.localeCompare(right.code);
    if (codeOrder !== 0) return codeOrder;
    const leftTask = left.code === 'dependency_cycle' ? left.taskIds[0] : left.taskId;
    const rightTask = right.code === 'dependency_cycle' ? right.taskIds[0] : right.taskId;
    return compareByIdOrder(graphOrder, leftTask, rightTask);
  });

  return {
    depth: options.depth ?? null,
    nodes: mutableNodes,
    edges,
    treeEdges,
    hiddenTaskIds,
    omittedDependencyCount: edges.filter((edge) => edge.resolved && !edge.visible).length,
    unresolvedDependencyCount: edges.filter((edge) => !edge.resolved).length,
    waves,
    diagnostics,
  };
}
