export interface Revisioned { revision: number }
export interface GraphEventState<T extends Revisioned> { revision: number; pending: Record<number, T> }

/** Pure revision gate; the caller applies the returned events in order. */
export function applyGraphEvent<T extends Revisioned>(state: GraphEventState<T>, event: T): {
  state: GraphEventState<T>; result: 'stale' | 'applied' | 'resync'; applied: T[];
} {
  if (!Number.isSafeInteger(event.revision) || event.revision <= state.revision || state.pending[event.revision]) {
    return { state, result: 'stale', applied: [] };
  }
  const pending = { ...state.pending, [event.revision]: event };
  const applied: T[] = [];
  let revision = state.revision;
  while (pending[revision + 1]) {
    const next = pending[++revision];
    delete pending[revision];
    applied.push(next);
  }
  return { state: { revision, pending }, result: Object.keys(pending).length ? 'resync' : 'applied', applied };
}

/** Null means a full snapshot is required. */
export function replayGraphEvents<T extends Revisioned>(last: number | undefined, current: number, history: readonly T[]): T[] | null {
  if (!Number.isSafeInteger(last) || last! < 1 || last! > current) return null;
  if (last === current) return [];
  const missing = history.filter((event) => event.revision > last!);
  if (missing.length !== current - last! || missing.some((event, index) => event.revision !== last! + index + 1)) return null;
  return missing;
}

export type GraphPayload = Record<string, unknown>;
export interface GraphDelta extends Revisioned {
  type: 'graph-delta'; change: string; nodes: unknown[]; edges: unknown[];
  removedNodeIds: string[]; removedEdges: unknown[]; stats: unknown; timeline?: GraphPayload;
  waveMeta?: unknown; warnings?: unknown;
}
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const entries = (value: unknown): GraphPayload[] => Array.isArray(value) ? value as GraphPayload[] : [];
const edgeKey = (edge: GraphPayload): string => JSON.stringify([edge.fromTaskId ?? edge.from, edge.toTaskId ?? edge.to]);

export function createGraphDelta(change: string, revision: number, before: GraphPayload, after: GraphPayload): GraphDelta {
  const previousNodes = new Map(entries(before.nodes).map((node) => [node.id, node]));
  const nextNodes = entries(after.nodes);
  const previousEdges = new Map(entries(before.edges).map((edge) => [edgeKey(edge), edge]));
  const nextEdges = new Map(entries(after.edges).map((edge) => [edgeKey(edge), edge]));
  const timelineKeys = ['mode', 'waves', 'steps', 'durationMs', 'loopPeriodMs'];
  const timeline = Object.fromEntries(timelineKeys.map((key) => [key, after[key]]));
  return {
    type: 'graph-delta', change, revision,
    nodes: nextNodes.filter((node) => !equal(previousNodes.get(node.id), node)),
    edges: [...nextEdges].filter(([key, edge]) => !equal(previousEdges.get(key), edge)).map(([, edge]) => edge),
    removedNodeIds: [...previousNodes.keys()].filter((id) => !nextNodes.some((node) => node.id === id)) as string[],
    removedEdges: [...previousEdges].filter(([key]) => !nextEdges.has(key)).map(([, edge]) => edge),
    stats: after.stats,
    ...(timelineKeys.some((key) => !equal(before[key], after[key])) ? { timeline } : {}),
    ...('waveMeta' in after && !equal(before.waveMeta, after.waveMeta) ? { waveMeta: after.waveMeta } : {}),
    ...('warnings' in after && !equal(before.warnings, after.warnings) ? { warnings: after.warnings } : {}),
  };
}
