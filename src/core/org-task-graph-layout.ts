import type { OrgTaskGraph, OrgTaskGraphNode } from './org-task-graph.js';
import { computeOrgTaskGraphWaves, type OrgTaskGraphWaves } from './org-task-graph-waves.js';

export interface OrgTaskGraphFrameBounds {
  minLevel: number;
  maxLevel: number;
  firstOrder: number;
  lastOrder: number;
}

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
  frameBounds?: OrgTaskGraphFrameBounds;
}

export interface OrgTaskGraphLayoutEdge {
  fromTaskId: string;
  toTaskId: string;
  resolved: boolean;
  visible: boolean;
}

export interface OrgTaskGraphLayout {
  depth: number | null;
  nodes: OrgTaskGraphLayoutNode[];
  edges: OrgTaskGraphLayoutEdge[];
  hiddenTaskIds: string[];
  omittedDependencyCount: number;
  unresolvedDependencyCount: number;
  waves: OrgTaskGraphWaves;
}

export interface ComputeOrgTaskGraphLayoutOptions {
  /** Number of task levels to expand, counting the top level as 1. Omit for full expansion. */
  depth?: number;
}

/**
 * Computes the shared, renderer-independent visibility and hierarchy projection for a task graph.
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
  const children = new Map<string, OrgTaskGraphNode[]>();
  for (const node of graph.nodes) {
    if (node.parentId === undefined) continue;
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }

  const hiddenTaskIds = graph.nodes.filter((node) => node.depth > visibleDepth).map((node) => node.id);
  const hiddenIds = new Set(hiddenTaskIds);
  const visibleNodes = graph.nodes.filter((node) => !hiddenIds.has(node.id));
  const visibleIds = new Set(visibleNodes.map((node) => node.id));

  // Leaf levels follow dependency depth. A cycle edge is ignored for level calculation so
  // malformed/cyclic task input remains renderable and deterministic.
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

  const mutableNodes: OrgTaskGraphLayoutNode[] = visibleNodes.map((node) => {
    const hiddenDescendantCount = hiddenDescendantCounts.get(node.id) ?? 0;
    const layoutNode: OrgTaskGraphLayoutNode = {
      id: node.id,
      position: node.position,
      role: node.role,
      depth: node.depth,
      state: node.materializedState,
      ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
      childIds: node.childIds.filter((childId) => visibleIds.has(childId)),
      visible: true,
      collapsed: node.role === 'parent' && node.depth === visibleDepth,
      hiddenDescendantCount,
      level: node.role === 'leaf' ? levelById.get(node.id) ?? 0 : 0,
      wave: node.role === 'leaf'
        ? waves.byTaskId.get(node.id)?.wave ?? 0
        : parentWave(node),
      orderInLevel: 0,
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

  const layoutById = new Map(mutableNodes.map((node) => [node.id, node]));
  const frameBoundsFor = (id: string): OrgTaskGraphFrameBounds | undefined => {
    const node = layoutById.get(id);
    if (!node || node.role !== 'parent') return undefined;
    const descendants = graph.nodes.filter((candidate) => candidate.ancestorIds.includes(id) && visibleIds.has(candidate.id));
    const leaves = descendants.filter((candidate) => candidate.role === 'leaf');
    if (leaves.length === 0) {
      const order = mutableNodes.findIndex((candidate) => candidate.id === id);
      return { minLevel: 0, maxLevel: 0, firstOrder: order, lastOrder: order };
    }
    const descendantLayouts = leaves.map((leaf) => layoutById.get(leaf.id)!);
    return {
      minLevel: Math.min(...descendantLayouts.map((leaf) => leaf.level)),
      maxLevel: Math.max(...descendantLayouts.map((leaf) => leaf.level)),
      firstOrder: Math.min(...descendantLayouts.map((leaf) => leaf.orderInLevel)),
      lastOrder: Math.max(...descendantLayouts.map((leaf) => leaf.orderInLevel)),
    };
  };
  for (const node of mutableNodes) {
    if (node.role === 'parent') node.frameBounds = frameBoundsFor(node.id);
  }

  const edges: OrgTaskGraphLayoutEdge[] = graph.edges.map((edge) => ({
    fromTaskId: edge.fromTaskId,
    toTaskId: edge.toTaskId,
    resolved: edge.resolved,
    visible: edge.resolved && visibleIds.has(edge.fromTaskId) && visibleIds.has(edge.toTaskId),
  }));

  return {
    depth: options.depth ?? null,
    nodes: mutableNodes,
    edges,
    hiddenTaskIds,
    omittedDependencyCount: edges.filter((edge) => edge.resolved && !edge.visible).length,
    unresolvedDependencyCount: edges.filter((edge) => !edge.resolved).length,
    waves,
  };
}
