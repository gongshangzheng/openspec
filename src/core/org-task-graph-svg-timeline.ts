import { parseOrgTaskEvidenceRecords } from './org-task-evidence.js';

/** Each level wave of `wave-demo` lasts this long. */
export const ORG_TASK_GRAPH_TIMELINE_WAVE_MS = 600;
/** Distinct steps never sit closer than this on the animation clock. */
export const ORG_TASK_GRAPH_TIMELINE_MIN_STEP_GAP_MS = 350;
/** The event span is compressed so the whole replay never runs longer than this. */
export const ORG_TASK_GRAPH_TIMELINE_MAX_DURATION_MS = 9000;
/** The final frame rests this long before the animation loops. */
export const ORG_TASK_GRAPH_TIMELINE_HOLD_MS = 1600;

/**
 * `replay` follows the recorded completion timeline; `wave-demo` steps through
 * the layout levels when no usable completion timestamp exists at all.
 */
export type OrgTaskGraphTimelineMode = 'replay' | 'wave-demo';

/**
 * Structural subset shared by the layout output and the projected task graph.
 * Callers pass the visible nodes of the shared layout layer, so a hidden node is
 * simply absent from `nodes`.
 */
export interface OrgTaskGraphTimelineNode {
  id: string;
  role: 'parent' | 'leaf';
  /**
   * Layout level from the shared layout layer: leaves are layered by longest
   * path over explicit dependencies, so parents do not carry a level.
   */
  level: number;
  /** Dependency wave from the shared wave layer; falls back to `level` for callers without waves. */
  wave?: number;
  parentId?: string;
  childIds?: readonly string[];
  /** Task IDs this node itself depends on (own dependencies, not inherited ones). */
  dependencies?: readonly string[];
  /** Raw Org evidence text of a leaf task. */
  evidence?: string;
}

/** Explicit dependency edge of the layout layer: `fromTaskId` depends on `toTaskId`. */
export interface OrgTaskGraphTimelineEdge {
  fromTaskId: string;
  toTaskId: string;
  resolved?: boolean;
}

export interface OrgTaskGraphTimelineInput {
  nodes: readonly OrgTaskGraphTimelineNode[];
  edges?: readonly OrgTaskGraphTimelineEdge[];
}

export interface OrgTaskGraphTimelineStep {
  atMs: number;
  nodeIds: string[];
}

export interface OrgTaskGraphTimeline {
  mode: OrgTaskGraphTimelineMode;
  /** Steps in animation order; nodes sharing one `atMs` share one step. */
  steps: OrgTaskGraphTimelineStep[];
  /** Number of dependency waves among visible leaves; in `wave-demo` it equals the step count. */
  waves: number;
  /** Visible leaves whose selected `RECORDED_AT` parsed as ISO-8601. */
  timestampedLeafCount: number;
  /** Visible leaves whose selected `RECORDED_AT` was present but unusable; they never sort by it. */
  unparsedTimestampCount: number;
  /** Time of the last step. Zero for an empty timeline; never above the 9 s budget. */
  durationMs: number;
  /** `durationMs` plus the 1.6 s hold; zero for an empty timeline. */
  loopPeriodMs: number;
}

/**
 * ISO-8601 shape gate applied before `Date.parse`. A value that fails this shape,
 * or that `Date.parse` cannot turn into a finite number, stays out of the sort.
 */
const ISO_8601_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * Zone-less values are read as UTC so one input yields one order regardless of the
 * machine's time zone; the animation only ever needs their differences.
 */
function parseIsoTimestamp(value: string): number | undefined {
  if (!ISO_8601_TIMESTAMP_PATTERN.test(value)) return undefined;
  const trimmed = value.trim();
  const normalized = /^\d{4}-\d{2}-\d{2}$/u.test(trimmed)
    ? `${trimmed}T00:00:00Z`
    : /(?:Z|[+-]\d{2}:?\d{2})$/iu.test(trimmed)
      ? trimmed.replace(' ', 'T')
      : `${trimmed.replace(' ', 'T')}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Picks the timestamp that represents one leaf: the latest `pass` record with a
 * `RECORDED_AT`, otherwise the latest record that carries one at all.
 */
function selectLeafRecordedAt(evidence: string | undefined): string | undefined {
  const records = parseOrgTaskEvidenceRecords(evidence, null);
  let lastPass: string | undefined;
  let lastAny: string | undefined;
  for (const record of records) {
    if (record.recordedAt === undefined) continue;
    lastAny = record.recordedAt;
    if (record.result === 'pass') lastPass = record.recordedAt;
  }
  return lastPass ?? lastAny;
}

interface PreparedLeaf {
  id: string;
  order: number;
  level: number;
  wave: number;
  rawMs?: number;
  predecessors: Set<string>;
}

interface RawStep {
  rawMs: number;
  nodeIds: string[];
}

function compareTimestampedLeaves(
  left: PreparedLeaf,
  right: PreparedLeaf
): number {
  const leftMs = left.rawMs as number;
  const rightMs = right.rawMs as number;
  if (leftMs !== rightMs) return leftMs - rightMs;
  return left.order - right.order;
}

/**
 * Orders the visible leaves into raw events. Timestamped leaves keep their
 * recorded order (ties by document order); a leaf without a usable timestamp
 * waits until its predecessors are placed and lands on the current event time,
 * so no successor ever starts before a predecessor.
 */
function heapPush<T>(heap: T[], item: T, compare: (left: T, right: T) => number): void {
  heap.push(item);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (compare(heap[index], heap[parent]) >= 0) break;
    [heap[index], heap[parent]] = [heap[parent], heap[index]];
    index = parent;
  }
}

function heapPop<T>(heap: T[], compare: (left: T, right: T) => number): T | undefined {
  if (heap.length === 0) return undefined;
  const top = heap[0];
  const last = heap.pop() as T;
  if (heap.length === 0) return top;
  heap[0] = last;
  let index = 0;
  for (;;) {
    const left = index * 2 + 1;
    const right = left + 1;
    let smallest = index;
    if (left < heap.length && compare(heap[left], heap[smallest]) < 0) smallest = left;
    if (right < heap.length && compare(heap[right], heap[smallest]) < 0) smallest = right;
    if (smallest === index) break;
    [heap[index], heap[smallest]] = [heap[smallest], heap[index]];
    index = smallest;
  }
  return top;
}

function orderReplayLeaves(
  leaves: readonly PreparedLeaf[],
  firstTimestampMs: number
): RawStep[] {
  const byId = new Map(leaves.map((leaf) => [leaf.id, leaf]));
  const byOrder = (left: PreparedLeaf, right: PreparedLeaf): number =>
    left.order - right.order;
  const byFallback = (left: PreparedLeaf, right: PreparedLeaf): number => {
    const leftMs = left.rawMs ?? Number.POSITIVE_INFINITY;
    const rightMs = right.rawMs ?? Number.POSITIVE_INFINITY;
    if (leftMs !== rightMs) return leftMs < rightMs ? -1 : 1;
    return left.order - right.order;
  };
  const waitingFor = new Map<string, number>();
  const dependents = new Map<string, PreparedLeaf[]>();
  for (const leaf of leaves) {
    let count = 0;
    for (const predecessorId of leaf.predecessors) {
      if (!byId.has(predecessorId)) continue;
      count += 1;
      const bucket = dependents.get(predecessorId);
      if (bucket) bucket.push(leaf);
      else dependents.set(predecessorId, [leaf]);
    }
    waitingFor.set(leaf.id, count);
  }

  const timestampedHeap: PreparedLeaf[] = [];
  const pendingHeap: PreparedLeaf[] = [];
  const fallbackHeap: PreparedLeaf[] = [];
  for (const leaf of leaves) {
    heapPush(fallbackHeap, leaf, byFallback);
    if (waitingFor.get(leaf.id) !== 0) continue;
    if (leaf.rawMs !== undefined) heapPush(timestampedHeap, leaf, compareTimestampedLeaves);
    else heapPush(pendingHeap, leaf, byOrder);
  }

  const placedAt = new Map<string, number>();
  const remaining = new Set(leaves.map((leaf) => leaf.id));
  const events: RawStep[] = [];
  let frontier = firstTimestampMs;

  const popRemaining = (
    heap: PreparedLeaf[],
    compare: (left: PreparedLeaf, right: PreparedLeaf) => number
  ): PreparedLeaf | undefined => {
    while (heap.length > 0 && !remaining.has(heap[0].id)) heapPop(heap, compare);
    return heap[0];
  };

  const place = (leaf: PreparedLeaf, rawMs: number): void => {
    placedAt.set(leaf.id, rawMs);
    remaining.delete(leaf.id);
    frontier = Math.max(frontier, rawMs);
    for (const dependent of dependents.get(leaf.id) ?? []) {
      const waiting = (waitingFor.get(dependent.id) ?? 0) - 1;
      waitingFor.set(dependent.id, waiting);
      if (waiting !== 0 || !remaining.has(dependent.id)) continue;
      if (dependent.rawMs !== undefined) {
        heapPush(timestampedHeap, dependent, compareTimestampedLeaves);
      } else {
        heapPush(pendingHeap, dependent, byOrder);
      }
    }
    const last = events[events.length - 1];
    if (last && last.rawMs === rawMs) {
      last.nodeIds.push(leaf.id);
    } else {
      events.push({ rawMs, nodeIds: [leaf.id] });
    }
  };

  while (remaining.size > 0) {
    const readyTimestamped = popRemaining(timestampedHeap, compareTimestampedLeaves);
    if (readyTimestamped) {
      place(readyTimestamped, Math.max(readyTimestamped.rawMs as number, frontier));
      continue;
    }

    const readyPending = popRemaining(pendingHeap, byOrder);
    if (readyPending) {
      place(readyPending, frontier);
      continue;
    }

    // A dependency cycle or an unresolved predecessor leaves nothing ready; the
    // earliest remaining leaf still gets a slot instead of stalling the animation.
    const fallback = popRemaining(fallbackHeap, byFallback) as PreparedLeaf;
    place(
      fallback,
      fallback.rawMs !== undefined ? Math.max(fallback.rawMs, frontier) : frontier
    );
  }

  return events;
}

/**
 * Normalizes raw event times onto one animation clock: the first event is zero,
 * adjacent steps keep at least the 350 ms gap, and the span is compressed into the
 * 9 s budget. When the number of steps makes both rules impossible, the budget
 * wins and the gap shrinks just enough to fit.
 */
function normalizeReplaySteps(rawSteps: readonly RawStep[]): {
  steps: OrgTaskGraphTimelineStep[];
  durationMs: number;
} {
  if (rawSteps.length === 0) return { steps: [], durationMs: 0 };
  const budget = ORG_TASK_GRAPH_TIMELINE_MAX_DURATION_MS;
  const stepCount = rawSteps.length;
  const gap =
    (stepCount - 1) * ORG_TASK_GRAPH_TIMELINE_MIN_STEP_GAP_MS <= budget
      ? ORG_TASK_GRAPH_TIMELINE_MIN_STEP_GAP_MS
      : Math.max(1, Math.floor(budget / (stepCount - 1)));
  const spread = Math.max(0, budget - (stepCount - 1) * gap);
  const span = rawSteps[stepCount - 1].rawMs - rawSteps[0].rawMs;
  const offsets = rawSteps.map((step) => {
    const offset = step.rawMs - rawSteps[0].rawMs;
    return span > spread ? Math.round((offset * spread) / span) : offset;
  });

  const steps: OrgTaskGraphTimelineStep[] = [];
  let atMs = 0;
  for (let index = 0; index < stepCount; index += 1) {
    atMs = index === 0 ? 0 : Math.max(offsets[index], atMs + gap);
    steps.push({ atMs, nodeIds: [...rawSteps[index].nodeIds] });
  }
  return { steps, durationMs: atMs };
}

/** Groups visible leaves by dependency wave; each wave is one equally long step. */
function buildWaveDemoSteps(leaves: readonly PreparedLeaf[]): {
  steps: OrgTaskGraphTimelineStep[];
  waves: number;
  durationMs: number;
} {
  const leavesByWave = new Map<number, string[]>();
  for (const leaf of leaves) {
    const bucket = leavesByWave.get(leaf.wave);
    if (bucket) bucket.push(leaf.id);
    else leavesByWave.set(leaf.wave, [leaf.id]);
  }
  const waves = [...leavesByWave.keys()].sort((left, right) => left - right);
  const steps = waves.map((wave, index) => ({
    atMs: index * ORG_TASK_GRAPH_TIMELINE_WAVE_MS,
    nodeIds: leavesByWave.get(wave) as string[],
  }));
  return {
    steps,
    waves: steps.length,
    durationMs: steps.length === 0 ? 0 : steps[steps.length - 1].atMs,
  };
}

/**
 * Builds the shared playback timeline consumed by the animated SVG and the
 * interactive HTML view. It reads only node data and evidence text, never the
 * clock, a random source, or a filesystem path, so one input always produces the
 * same steps.
 */
export function buildOrgTaskGraphTimeline(
  input: OrgTaskGraphTimelineInput
): OrgTaskGraphTimeline {
  const nodes = input.nodes;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const leafNodes = nodes.filter((node) => node.role === 'leaf');
  const leafIdSet = new Set(leafNodes.map((node) => node.id));

  const descendantLeafCache = new Map<string, string[]>();
  const descendantLeafIds = (id: string, visiting: Set<string>): string[] => {
    const cached = descendantLeafCache.get(id);
    if (cached) return cached;
    if (visiting.has(id)) return [];
    const node = byId.get(id);
    if (!node) return [];
    visiting.add(id);
    const collected: string[] = [];
    if (node.role === 'leaf') {
      collected.push(node.id);
    } else {
      for (const childId of node.childIds ?? []) {
        collected.push(...descendantLeafIds(childId, visiting));
      }
    }
    visiting.delete(id);
    const unique = [...new Set(collected)];
    descendantLeafCache.set(id, unique);
    return unique;
  };

  const ownDependencies = new Map<string, Set<string>>();
  for (const node of nodes) {
    ownDependencies.set(node.id, new Set(node.dependencies ?? []));
  }
  for (const edge of input.edges ?? []) {
    if (edge.resolved === false) continue;
    const existing = ownDependencies.get(edge.fromTaskId);
    if (existing) {
      existing.add(edge.toTaskId);
    } else {
      ownDependencies.set(edge.fromTaskId, new Set([edge.toTaskId]));
    }
  }

  let timestampedLeafCount = 0;
  let unparsedTimestampCount = 0;
  const leaves: PreparedLeaf[] = leafNodes.map((node, order) => {
    const recordedAt = selectLeafRecordedAt(node.evidence);
    let rawMs: number | undefined;
    if (recordedAt !== undefined) {
      rawMs = parseIsoTimestamp(recordedAt);
      if (rawMs === undefined) {
        unparsedTimestampCount += 1;
      } else {
        timestampedLeafCount += 1;
      }
    }

    // A leaf inherits the dependency constraints of its owning parents, because
    // an edge into a parent frame gates the whole subtree.
    const owners: string[] = [node.id];
    const seenOwners = new Set<string>([node.id]);
    let cursor = node.parentId;
    while (cursor !== undefined && !seenOwners.has(cursor)) {
      seenOwners.add(cursor);
      owners.push(cursor);
      cursor = byId.get(cursor)?.parentId;
    }

    const predecessors = new Set<string>();
    for (const ownerId of owners) {
      for (const dependencyId of ownDependencies.get(ownerId) ?? []) {
        for (const leafId of descendantLeafIds(dependencyId, new Set())) {
          if (leafId !== node.id) predecessors.add(leafId);
        }
      }
    }
    for (const predecessorId of predecessors) {
      if (!leafIdSet.has(predecessorId)) predecessors.delete(predecessorId);
    }

    return {
      id: node.id,
      order,
      level: node.level,
      wave: node.wave ?? node.level,
      ...(rawMs !== undefined ? { rawMs } : {}),
      predecessors,
    };
  });

  const dependencyWaves = new Set(leaves.map((leaf) => leaf.wave)).size;
  if (timestampedLeafCount > 0) {
    const firstTimestampMs = Math.min(
      ...leaves
        .filter((leaf) => leaf.rawMs !== undefined)
        .map((leaf) => leaf.rawMs as number)
    );
    const { steps, durationMs } = normalizeReplaySteps(
      orderReplayLeaves(leaves, firstTimestampMs)
    );
    return {
      mode: 'replay',
      steps,
      waves: dependencyWaves,
      timestampedLeafCount,
      unparsedTimestampCount,
      durationMs,
      loopPeriodMs: steps.length === 0 ? 0 : durationMs + ORG_TASK_GRAPH_TIMELINE_HOLD_MS,
    };
  }

  const waveDemo = buildWaveDemoSteps(leaves);
  return {
    mode: 'wave-demo',
    steps: waveDemo.steps,
    waves: waveDemo.waves,
    timestampedLeafCount,
    unparsedTimestampCount,
    durationMs: waveDemo.durationMs,
    loopPeriodMs:
      waveDemo.steps.length === 0
        ? 0
        : waveDemo.durationMs + ORG_TASK_GRAPH_TIMELINE_HOLD_MS,
  };
}
