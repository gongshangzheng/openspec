import { normalizeOrgTaskDispatchPath } from './org-task-dispatch.js';
import type { OrgTaskGraph, OrgTaskGraphNode } from './org-task-graph.js';

export interface OrgTaskGraphWaveEdge {
  /** Dependent leaf task; the dependency arrow points to it. */
  fromTaskId: string;
  /** Prerequisite leaf task; the dependency arrow starts here. */
  toTaskId: string;
}

export interface OrgTaskGraphWaveConflict {
  otherTaskId: string;
  kind: 'files' | 'resources';
  pattern: string;
  detail: string;
}

export interface OrgTaskGraphWaveNode {
  taskId: string;
  wave: number;
  /** Resolved leaf dependencies, including dependencies inherited from ancestors. */
  dependencyIds: string[];
  /** Resolved leaf dependencies that are not closed and therefore raise the wave. */
  incompleteDependencyIds: string[];
  /** True when the leaf sits on a resolved dependency cycle. */
  cycle: boolean;
  /** True when the leaf is TODO, entry-ready and not closed: torcho admission can start it now. */
  startable: boolean;
  conflicts: OrgTaskGraphWaveConflict[];
}

export interface OrgTaskGraphWaveGroup {
  wave: number;
  leafIds: string[];
  startableLeafIds: string[];
}

export interface OrgTaskGraphWaveUnresolvedEdge {
  fromTaskId: string;
  toTaskId: string;
  fromPosition: string;
  fromRole: OrgTaskGraphNode['role'];
}

export interface OrgTaskGraphWaves {
  groups: OrgTaskGraphWaveGroup[];
  nodes: OrgTaskGraphWaveNode[];
  byTaskId: Map<string, OrgTaskGraphWaveNode>;
  /** Resolved leaf-to-leaf dependency edges; `fromTaskId` depends on `toTaskId`. */
  leafEdges: OrgTaskGraphWaveEdge[];
  cycleLeafIds: string[];
  cycles: string[][];
  unresolvedEdges: OrgTaskGraphWaveUnresolvedEdge[];
  maxWave: number;
}

interface TarjanComponent {
  taskIds: string[];
  cyclic: boolean;
}

function compareDocumentOrder(order: ReadonlyMap<string, number>, left: string, right: string): number {
  return (order.get(left) ?? 0) - (order.get(right) ?? 0);
}

function findLeafCycles(
  leafIds: readonly string[],
  dependencies: ReadonlyMap<string, readonly string[]>,
  order: ReadonlyMap<string, number>
): TarjanComponent[] {
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: TarjanComponent[] = [];
  let nextIndex = 0;

  for (const root of leafIds) {
    if (index.has(root)) continue;
    const callStack: Array<{ id: string; edges: readonly string[]; edgeIndex: number }> = [];
    const enter = (id: string): void => {
      index.set(id, nextIndex);
      lowlink.set(id, nextIndex);
      nextIndex += 1;
      stack.push(id);
      onStack.add(id);
      callStack.push({ id, edges: [...(dependencies.get(id) ?? [])], edgeIndex: 0 });
    };
    enter(root);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      if (frame.edgeIndex < frame.edges.length) {
        const next = frame.edges[frame.edgeIndex];
        frame.edgeIndex += 1;
        if (!dependencies.has(next)) continue;
        if (!index.has(next)) {
          enter(next);
        } else if (onStack.has(next)) {
          lowlink.set(frame.id, Math.min(lowlink.get(frame.id)!, index.get(next)!));
        }
        continue;
      }
      callStack.pop();
      if (callStack.length > 0) {
        const parent = callStack[callStack.length - 1].id;
        lowlink.set(parent, Math.min(lowlink.get(parent)!, lowlink.get(frame.id)!));
      }
      if (lowlink.get(frame.id) === index.get(frame.id)) {
        const taskIds: string[] = [];
        let member: string;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          taskIds.push(member);
        } while (member !== frame.id);
        taskIds.sort((left, right) => compareDocumentOrder(order, left, right));
        const cyclic =
          taskIds.length > 1 ||
          (dependencies.get(taskIds[0]) ?? []).includes(taskIds[0]);
        components.push({ taskIds, cyclic });
      }
    }
  }
  return components;
}

function buildLeafDependencies(graph: OrgTaskGraph): {
  leaves: OrgTaskGraphNode[];
  byId: Map<string, OrgTaskGraphNode>;
  dependencies: Map<string, string[]>;
  order: Map<string, number>;
} {
  const leaves = graph.nodes.filter((node) => node.role === 'leaf');
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const order = new Map(leaves.map((node, index) => [node.id, index]));
  const leavesOfCache = new Map<string, string[]>();
  const leavesOf = (node: OrgTaskGraphNode): string[] => {
    const cached = leavesOfCache.get(node.id);
    if (cached) return cached;
    const result = node.role === 'leaf' ? [node.id] : node.descendantLeafIds.filter((id) => order.has(id));
    leavesOfCache.set(node.id, result);
    return result;
  };
  const dependencies = new Map<string, Set<string>>(leaves.map((leaf) => [leaf.id, new Set<string>()]));

  for (const edge of graph.edges) {
    if (!edge.resolved || edge.kind !== 'depends_on') continue;
    const source = byId.get(edge.fromTaskId);
    const target = byId.get(edge.toTaskId);
    if (!source || !target) continue;
    const dependents = leavesOf(source);
    const prerequisites = leavesOf(target);
    for (const dependent of dependents) {
      const bucket = dependencies.get(dependent);
      if (!bucket) continue;
      for (const prerequisite of prerequisites) bucket.add(prerequisite);
    }
  }

  const sorted = new Map<string, string[]>();
  for (const [id, bucket] of dependencies) {
    sorted.set(id, [...bucket].sort((left, right) => compareDocumentOrder(order, left, right)));
  }
  return { leaves, byId, dependencies: sorted, order };
}

function fileClaimKeys(
  node: OrgTaskGraphNode,
  platform: NodeJS.Platform
): Array<{ pattern: string; key: string }> {
  const keys: Array<{ pattern: string; key: string }> = [];
  const seen = new Set<string>();
  for (const declared of node.files ?? []) {
    let bangs = 0;
    while (bangs < declared.length && declared[bangs] === '!') bangs += 1;
    if (bangs % 2 === 1) continue;
    const rawPattern = declared.slice(bangs).trim();
    if (!rawPattern) continue;
    const normalized = normalizeOrgTaskDispatchPath(rawPattern);
    const pattern = normalized.ok ? normalized.path : rawPattern;
    const folded = platform === 'win32' || platform === 'darwin' ? pattern.toLowerCase() : pattern;
    const key = `files:${folded}`;
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push({ pattern, key });
  }
  return keys;
}

function detectConflicts(
  leaves: readonly OrgTaskGraphNode[],
  waveById: ReadonlyMap<string, number>,
  platform: NodeJS.Platform
): Map<string, OrgTaskGraphWaveConflict[]> {
  const conflicts = new Map<string, OrgTaskGraphWaveConflict[]>(leaves.map((leaf) => [leaf.id, []]));
  const bucketsByWave = new Map<number, Map<string, Array<{ taskId: string; pattern: string; kind: 'files' | 'resources' }>>>();

  for (const leaf of leaves) {
    const wave = waveById.get(leaf.id) ?? 0;
    let buckets = bucketsByWave.get(wave);
    if (!buckets) {
      buckets = new Map();
      bucketsByWave.set(wave, buckets);
    }
    const add = (key: string, pattern: string, kind: 'files' | 'resources'): void => {
      const entries = buckets!.get(key);
      const entry = { taskId: leaf.id, pattern, kind };
      if (entries) entries.push(entry);
      else buckets!.set(key, [entry]);
    };
    for (const claim of fileClaimKeys(leaf, platform)) add(claim.key, claim.pattern, 'files');
    for (const resource of new Set(leaf.resources ?? [])) {
      add(`resources:${resource}`, resource, 'resources');
    }
  }

  for (const buckets of bucketsByWave.values()) {
    for (const entries of buckets.values()) {
      for (let left = 0; left < entries.length; left += 1) {
        for (let right = left + 1; right < entries.length; right += 1) {
          const a = entries[left];
          const b = entries[right];
          if (a.taskId === b.taskId) continue;
          const detailPrefix = a.kind === 'files' ? 'FILES 相交' : 'RESOURCES 共享';
          const detail = `${detailPrefix}：${a.pattern}`;
          const leftList = conflicts.get(a.taskId)!;
          const rightList = conflicts.get(b.taskId)!;
          if (!leftList.some((item) => item.otherTaskId === b.taskId && item.kind === a.kind && item.pattern === a.pattern)) {
            leftList.push({ otherTaskId: b.taskId, kind: a.kind, pattern: a.pattern, detail });
          }
          if (!rightList.some((item) => item.otherTaskId === a.taskId && item.kind === a.kind && item.pattern === a.pattern)) {
            rightList.push({ otherTaskId: a.taskId, kind: a.kind, pattern: a.pattern, detail });
          }
        }
      }
    }
  }
  for (const list of conflicts.values()) {
    list.sort((left, right) =>
      left.otherTaskId < right.otherTaskId ? -1 : left.otherTaskId > right.otherTaskId ? 1 : left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : left.pattern.localeCompare(right.pattern)
    );
  }
  return conflicts;
}

/**
 * Computes dependency waves over materialized leaves and resolved dependency edges.
 * Closed dependencies neither block nor raise a wave. Parent containment is never
 * consulted, so tree depth cannot move a leaf between wave columns.
 */
export function computeOrgTaskGraphWaves(
  graph: OrgTaskGraph,
  options: { platform?: NodeJS.Platform } = {}
): OrgTaskGraphWaves {
  const platform = options.platform ?? process.platform;
  const { leaves, byId, dependencies, order } = buildLeafDependencies(graph);
  const components = findLeafCycles(leaves.map((leaf) => leaf.id), dependencies, order);
  const componentByTaskId = new Map<string, TarjanComponent>();
  for (const component of components) {
    for (const taskId of component.taskIds) componentByTaskId.set(taskId, component);
  }

  const waveById = new Map<string, number>();
  for (const component of components) {
    const internal = new Set(component.taskIds);
    let wave = 0;
    for (const taskId of component.taskIds) {
      for (const dependencyId of dependencies.get(taskId) ?? []) {
        if (internal.has(dependencyId)) continue;
        const dependency = byId.get(dependencyId);
        if (!dependency || (dependency.delivery.closed && byId.get(taskId)?.kind !== 'join')) continue;
        const dependencyWave = waveById.get(dependencyId);
        if (dependencyWave === undefined) continue;
        wave = Math.max(wave, dependencyWave + 1);
      }
    }
    for (const taskId of component.taskIds) waveById.set(taskId, wave);
  }

  const conflictsByTaskId = detectConflicts(leaves, waveById, platform);
  const cycles = components.filter((component) => component.cyclic).map((component) => component.taskIds);
  const cycleLeafIds = cycles.flat().sort((left, right) => compareDocumentOrder(order, left, right));

  const nodes: OrgTaskGraphWaveNode[] = leaves.map((leaf) => {
    const dependencyIds = dependencies.get(leaf.id) ?? [];
    const incompleteDependencyIds = dependencyIds.filter(
      (dependencyId) => !byId.get(dependencyId)?.delivery.closed
    );
    const wave = waveById.get(leaf.id) ?? 0;
    return {
      taskId: leaf.id,
      wave,
      dependencyIds,
      incompleteDependencyIds,
      cycle: componentByTaskId.get(leaf.id)?.cyclic === true,
      startable: !leaf.delivery.closed && leaf.materializedState === 'TODO' && leaf.entry.ready,
      conflicts: conflictsByTaskId.get(leaf.id) ?? [],
    };
  });

  const byTaskId = new Map(nodes.map((node) => [node.taskId, node]));
  const nodesByWave = new Map<number, OrgTaskGraphWaveNode[]>();
  for (const node of nodes) {
    const members = nodesByWave.get(node.wave);
    if (members) members.push(node);
    else nodesByWave.set(node.wave, [node]);
  }
  const groupWaves = [...nodesByWave.keys()].sort((left, right) => left - right);
  const groups: OrgTaskGraphWaveGroup[] = groupWaves.map((wave) => {
    const members = nodesByWave.get(wave) ?? [];
    return {
      wave,
      leafIds: members.map((node) => node.taskId),
      startableLeafIds: members.filter((node) => node.startable).map((node) => node.taskId),
    };
  });

  const leafEdges: OrgTaskGraphWaveEdge[] = [];
  for (const leaf of leaves) {
    for (const dependencyId of dependencies.get(leaf.id) ?? []) {
      leafEdges.push({ fromTaskId: leaf.id, toTaskId: dependencyId });
    }
  }

  const unresolvedEdges: OrgTaskGraphWaveUnresolvedEdge[] = graph.edges
    .filter((edge) => edge.kind === 'depends_on' && !edge.resolved)
    .map((edge) => {
      const source = byId.get(edge.fromTaskId);
      return {
        fromTaskId: edge.fromTaskId,
        toTaskId: edge.toTaskId,
        fromPosition: source?.position ?? '',
        fromRole: edge.fromRole,
      };
    });

  return {
    groups,
    nodes,
    byTaskId,
    leafEdges,
    cycleLeafIds,
    cycles,
    unresolvedEdges,
    maxWave: groupWaves.length > 0 ? groupWaves[groupWaves.length - 1] : 0,
  };
}
