import {
  evaluateOrgTaskEvidence,
  hasValidOrgTaskCancellation,
  type OrgTaskEvidenceEvaluation,
} from './org-task-evidence.js';
import type { OrgTaskNext, OrgTaskState, OrgTaskStructure, OrgTasksDocument } from './parsers/org-tasks.js';

export type OrgTaskExecutionRole = 'leaf' | 'parent';

export type OrgTaskEntryBlockReason =
  | 'unknown'
  | 'not_delivered'
  | 'cancelled'
  | 'aborted'
  | 'cycle';

export interface OrgTaskEntryBlocker {
  dependencyId: string;
  sourceTaskId: string;
  inherited: boolean;
  reason: OrgTaskEntryBlockReason;
}

export interface OrgTaskEntryState {
  ready: boolean;
  ownDependencies: string[];
  effectiveDependencies: string[];
  blockedBy: OrgTaskEntryBlocker[];
}

export type OrgTaskDeliveryReason =
  | 'delivered'
  | 'entry_blocked'
  | 'incomplete_state'
  | 'cancelled'
  | 'invalid_cancellation'
  | 'missing_criteria'
  | 'missing_evidence'
  | 'stale_evidence'
  | 'latest_not_pass'
  | 'undelivered_children';

export interface OrgTaskDeliveryState {
  delivered: boolean;
  closed: boolean;
  cancelled: boolean;
  reason: OrgTaskDeliveryReason;
  undeliveredChildIds: string[];
  evidence?: OrgTaskEvidenceEvaluation;
}

export interface OrgTaskSubtreeSummary {
  leafCount: number;
  deliveredLeafCount: number;
  cancelledLeafCount: number;
  closedLeafCount: number;
  incompleteLeafCount: number;
}

export type OrgTaskExecutionPhase = 'entry' | 'delivery';

export type OrgTaskExecutionEdgeKind =
  | 'depends_on'
  | 'inherited_entry'
  | 'entry_gate'
  | 'child_delivery';

export interface OrgTaskExecutionVertexRef {
  taskId: string;
  position: string;
  line: number;
  phase: OrgTaskExecutionPhase;
}

export interface OrgTaskExecutionStep extends OrgTaskExecutionVertexRef {
  edgeKind?: OrgTaskExecutionEdgeKind;
}

export interface OrgTaskExecutionCycleEdge {
  key: string;
  fromTaskId: string;
  fromPosition: string;
  fromLine: number;
  fromPhase: OrgTaskExecutionPhase;
  kind: OrgTaskExecutionEdgeKind;
  toTaskId: string;
  toPosition: string;
  toLine: number;
  toPhase: OrgTaskExecutionPhase;
}

export interface OrgTaskDanglingDependencyDiagnostic {
  code: 'dangling_dependency';
  key: string;
  taskId: string;
  position: string;
  line: number;
  dependencyId: string;
  message: string;
}

export interface OrgTaskDependencyCycleDiagnostic {
  code: 'dependency_cycle';
  key: string;
  taskIds: string[];
  positions: string[];
  members: OrgTaskExecutionVertexRef[];
  edges: OrgTaskExecutionCycleEdge[];
  edgeKeys: string[];
  path: OrgTaskExecutionStep[];
  message: string;
}

export type OrgTaskExecutionDiagnostic =
  | OrgTaskDanglingDependencyDiagnostic
  | OrgTaskDependencyCycleDiagnostic;

export interface OrgTaskExecutionNode {
  taskId: string;
  position: string;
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
  entry: OrgTaskEntryState;
  delivery: OrgTaskDeliveryState;
  summary: OrgTaskSubtreeSummary;
}

export interface OrgTaskExecutionGraph {
  nodes: OrgTaskExecutionNode[];
  byId: ReadonlyMap<string, OrgTaskExecutionNode>;
  summary: OrgTaskSubtreeSummary;
  cycleEdges: OrgTaskExecutionCycleEdge[];
  diagnostics: OrgTaskExecutionDiagnostic[];
}

interface PrereqEdge {
  to: number;
  kind: OrgTaskExecutionEdgeKind;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deriveLeafState(state: OrgTaskState): OrgTaskState {
  // WAITING marks a parent whose subtree contains a failure; parses reject it on leaves,
  // so an unstarted state is the only safe derivation if one is constructed directly.
  return state === 'WAITING' ? 'TODO' : state;
}

function deriveParentState(descendantLeafStates: readonly OrgTaskState[]): OrgTaskState {
  let closedLeafCount = 0;
  let hasDoingLeaf = false;
  for (const state of descendantLeafStates) {
    if (state === 'ABORTED') return 'WAITING';
    if (state === 'DONE' || state === 'CANCELLED') {
      closedLeafCount++;
    } else if (state !== 'TODO') {
      hasDoingLeaf = true;
    }
  }
  if (descendantLeafStates.length > 0 && closedLeafCount === descendantLeafStates.length) return 'DONE';
  if (hasDoingLeaf || closedLeafCount > 0) return 'DOING';
  return 'TODO';
}

function summarizeLeaves(
  leafIndices: readonly number[],
  delivered: Uint8Array,
  validlyCancelled: Uint8Array
): OrgTaskSubtreeSummary {
  let deliveredLeafCount = 0;
  let cancelledLeafCount = 0;
  let closedLeafCount = 0;
  for (const idx of leafIndices) {
    const isDelivered = delivered[2 * idx + 1] === 1;
    const isCancelled = validlyCancelled[idx] === 1;
    if (isDelivered) deliveredLeafCount++;
    if (isCancelled) cancelledLeafCount++;
    if (isDelivered || isCancelled) closedLeafCount++;
  }
  const leafCount = leafIndices.length;
  return {
    leafCount,
    deliveredLeafCount,
    cancelledLeafCount,
    closedLeafCount,
    incompleteLeafCount: leafCount - closedLeafCount,
  };
}

function findCyclicSccs(prereqs: readonly PrereqEdge[][]): number[][] {
  const vertexCount = prereqs.length;
  const indices = new Int32Array(vertexCount).fill(-1);
  const lowlink = new Int32Array(vertexCount).fill(-1);
  const onStack = new Uint8Array(vertexCount);
  const tarjanStack: number[] = [];
  const callStack: Array<{ v: number; edgeIdx: number }> = [];
  const cyclicSccs: number[][] = [];
  let nextIndex = 0;

  for (let root = 0; root < vertexCount; root++) {
    if (indices[root] !== -1) continue;
    indices[root] = lowlink[root] = nextIndex++;
    tarjanStack.push(root);
    onStack[root] = 1;
    callStack.push({ v: root, edgeIdx: 0 });

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      const { v } = frame;
      const edges = prereqs[v];
      if (frame.edgeIdx < edges.length) {
        const w = edges[frame.edgeIdx++].to;
        if (indices[w] === -1) {
          indices[w] = lowlink[w] = nextIndex++;
          tarjanStack.push(w);
          onStack[w] = 1;
          callStack.push({ v: w, edgeIdx: 0 });
        } else if (onStack[w] && indices[w] < lowlink[v]) {
          lowlink[v] = indices[w];
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1].v;
          if (lowlink[v] < lowlink[parent]) lowlink[parent] = lowlink[v];
        }
        if (lowlink[v] === indices[v]) {
          const scc: number[] = [];
          while (true) {
            const member = tarjanStack.pop()!;
            onStack[member] = 0;
            scc.push(member);
            if (member === v) break;
          }
          if (scc.length > 1 || prereqs[scc[0]].some((edge) => edge.to === scc[0])) {
            cyclicSccs.push(scc);
          }
        }
      }
    }
  }

  return cyclicSccs;
}

function extractShortestCycle(
  startV: number,
  intraEdges: ReadonlyMap<number, PrereqEdge[]>
): { vertices: number[]; edgeKinds: OrgTaskExecutionEdgeKind[] } | undefined {
  const directSelf = intraEdges.get(startV)?.find((edge) => edge.to === startV);
  if (directSelf) {
    return { vertices: [startV], edgeKinds: [directSelf.kind] };
  }

  const parent = new Map<number, { prev: number; kind: OrgTaskExecutionEdgeKind }>();
  const queue: number[] = [];
  for (const edge of intraEdges.get(startV) ?? []) {
    if (!parent.has(edge.to)) {
      parent.set(edge.to, { prev: startV, kind: edge.kind });
      queue.push(edge.to);
    }
  }

  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    for (const edge of intraEdges.get(current) ?? []) {
      if (edge.to === startV) {
        const reversedVertices: number[] = [current];
        const reversedKinds: OrgTaskExecutionEdgeKind[] = [edge.kind];
        let cursor = current;
        while (cursor !== startV) {
          const hop = parent.get(cursor)!;
          reversedKinds.push(hop.kind);
          if (hop.prev !== startV) reversedVertices.push(hop.prev);
          cursor = hop.prev;
        }
        reversedVertices.push(startV);
        return {
          vertices: reversedVertices.reverse(),
          edgeKinds: reversedKinds.reverse(),
        };
      }
      if (!parent.has(edge.to)) {
        parent.set(edge.to, { prev: current, kind: edge.kind });
        queue.push(edge.to);
      }
    }
  }

  return undefined;
}

export function evaluateOrgTaskExecution(doc: OrgTasksDocument): OrgTaskExecutionGraph {
  const structures = doc.tasks;
  const taskCount = structures.length;
  const indexById = new Map<string, number>();
  const childIndices: number[][] = Array.from({ length: taskCount }, () => []);

  for (let i = 0; i < taskCount; i++) {
    indexById.set(structures[i].task.id, i);
  }
  for (let i = 0; i < taskCount; i++) {
    const parentId = structures[i].task.parentId;
    if (parentId !== undefined) {
      const parentIdx = indexById.get(parentId);
      if (parentIdx !== undefined) childIndices[parentIdx].push(i);
    }
  }

  const ancestorIndicesByIdx: number[][] = Array.from({ length: taskCount }, () => []);
  const descendantLeafIndicesByIdx: number[][] = Array.from({ length: taskCount }, () => []);
  const leafEvidenceByIdx = new Map<number, OrgTaskEvidenceEvaluation>();
  const validlyCancelledLeaf = new Uint8Array(taskCount);
  const allLeafIndices: number[] = [];

  for (let i = 0; i < taskCount; i++) {
    const structure = structures[i];
    const ancestors: number[] = [];
    const seen = new Set<number>([i]);
    for (let cursor = structure.task.parentId; cursor !== undefined; ) {
      const parentIdx = indexById.get(cursor);
      if (parentIdx === undefined || seen.has(parentIdx)) break;
      seen.add(parentIdx);
      ancestors.push(parentIdx);
      cursor = structures[parentIdx].task.parentId;
    }
    ancestors.reverse();
    ancestorIndicesByIdx[i] = ancestors;

    if (childIndices[i].length === 0) {
      allLeafIndices.push(i);
      const evidenceBaseLineOffset =
        structure.sections.find((section) => section.kind === 'evidence')?.contentStartLine ?? 0;
      leafEvidenceByIdx.set(i, evaluateOrgTaskEvidence(structure.task, evidenceBaseLineOffset));
      if (hasValidOrgTaskCancellation(structure.task)) validlyCancelledLeaf[i] = 1;
      for (const ancestorIdx of ancestors) {
        descendantLeafIndicesByIdx[ancestorIdx].push(i);
      }
    }
  }

  // Build ONE unified 2N-vertex composite graph (2*i = entry, 2*i + 1 = delivery)
  // shared by O(V + E) queue evaluation and iterative Tarjan SCC diagnostics.
  const vertexCount = 2 * taskCount;
  const prereqs: PrereqEdge[][] = Array.from({ length: vertexCount }, () => []);
  const dependents: number[][] = Array.from({ length: vertexCount }, () => []);
  const remaining = new Int32Array(vertexCount);
  const danglingDiagnostics: OrgTaskDanglingDependencyDiagnostic[] = [];

  const addPrereq = (from: number, to: number, kind: OrgTaskExecutionEdgeKind) => {
    prereqs[from].push({ to, kind });
    dependents[to].push(from);
    remaining[from]++;
  };

  for (let i = 0; i < taskCount; i++) {
    const { task } = structures[i];
    const entryV = 2 * i;
    const deliveryV = 2 * i + 1;

    if (task.parentId !== undefined) {
      const parentIdx = indexById.get(task.parentId);
      if (parentIdx !== undefined) {
        addPrereq(entryV, 2 * parentIdx, 'inherited_entry');
      }
    }

    for (const depId of task.dependencies) {
      const depIdx = indexById.get(depId);
      if (depIdx !== undefined) {
        addPrereq(entryV, 2 * depIdx + 1, 'depends_on');
      } else {
        remaining[entryV]++;
        danglingDiagnostics.push({
          code: 'dangling_dependency',
          key: JSON.stringify(['dangling_dependency', task.id, depId]),
          taskId: task.id,
          position: task.position ?? '',
          line: task.line,
          dependencyId: depId,
          message: `Task ${task.position ?? ''} (id:${task.id}, line ${task.line}) depends on unknown task id:${depId}`,
        });
      }
    }

    addPrereq(deliveryV, entryV, 'entry_gate');
    if (childIndices[i].length > 0) {
      for (const childIdx of childIndices[i]) {
        addPrereq(deliveryV, 2 * childIdx + 1, 'child_delivery');
      }
    } else if (!(task.state === 'DONE' && leafEvidenceByIdx.get(i)!.validPass)) {
      remaining[deliveryV]++;
    }
  }

  // A cancelled or aborted leaf is never delivered, yet only the cancellation releases dependents.
  // ABORTED therefore stays on the blocked side and, unlike a plain unstarted task, must be named
  // in the block reason. Mark the delivery vertices that can never satisfy a prerequisite because
  // an ABORTED leaf sits upstream: seeds are ABORTED leaves, and the reverse edges reach every
  // dependent leaf and the ancestors whose delivery needs it.
  const abortedBlocked = new Uint8Array(vertexCount);
  const abortedQueue: number[] = [];
  for (let i = 0; i < taskCount; i++) {
    if (childIndices[i].length === 0 && structures[i].task.state === 'ABORTED') {
      abortedBlocked[2 * i + 1] = 1;
      abortedQueue.push(2 * i + 1);
    }
  }
  for (let head = 0; head < abortedQueue.length; head++) {
    const w = abortedQueue[head];
    for (const v of dependents[w]) {
      if (abortedBlocked[v]) continue;
      abortedBlocked[v] = 1;
      abortedQueue.push(v);
    }
  }

  // Delivery means "verified with passing evidence"; release means "no longer needs delivery".
  // A validly cancelled leaf releases its dependents exactly like a delivered one, so compute
  // release first on a copy of the counts that starts cancelled leaves closed. ABORTED leaves
  // are neither delivered nor cancelled, so they close nothing and keep their subtree blocked.
  const releaseRemaining = Int32Array.from(remaining);
  for (let i = 0; i < taskCount; i++) {
    if (childIndices[i].length === 0 && validlyCancelledLeaf[i] === 1) {
      releaseRemaining[2 * i + 1] = 0;
    }
  }
  const released = new Uint8Array(vertexCount);
  const releaseQueue: number[] = [];
  for (let v = 0; v < vertexCount; v++) {
    if (releaseRemaining[v] === 0) {
      released[v] = 1;
      releaseQueue.push(v);
    }
  }
  for (let head = 0; head < releaseQueue.length; head++) {
    const w = releaseQueue[head];
    for (const v of dependents[w]) {
      if (released[v]) continue;
      releaseRemaining[v]--;
      if (releaseRemaining[v] === 0) {
        released[v] = 1;
        releaseQueue.push(v);
      }
    }
  }

  // An entry gate opens once its prerequisites are released, so a released entry satisfies the
  // `entry_gate` edge while delivery still requires the task's own evidence and, for parents,
  // delivered children rather than merely closed ones.
  const satisfied = new Uint8Array(vertexCount);
  const queue: number[] = [];
  for (let v = 0; v < vertexCount; v++) {
    if (remaining[v] === 0 || ((v & 1) === 0 && released[v] === 1)) {
      satisfied[v] = 1;
      queue.push(v);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const w = queue[head];
    for (const v of dependents[w]) {
      if (satisfied[v]) continue;
      remaining[v]--;
      if (remaining[v] === 0) {
        satisfied[v] = 1;
        queue.push(v);
      }
    }
  }

  const cyclicSccs = findCyclicSccs(prereqs);
  const cycleVertexSet = new Set<number>();
  const allCycleEdges: OrgTaskExecutionCycleEdge[] = [];
  const cycleDiagnostics: OrgTaskDependencyCycleDiagnostic[] = [];

  const compareVertex = (a: number, b: number) => {
    const idCmp = compareStrings(structures[a >> 1].task.id, structures[b >> 1].task.id);
    return idCmp !== 0 ? idCmp : (a & 1) - (b & 1);
  };

  const toVertexRef = (v: number): OrgTaskExecutionVertexRef => {
    const task = structures[v >> 1].task;
    return {
      taskId: task.id,
      position: task.position ?? '',
      line: task.line,
      phase: (v & 1) === 0 ? 'entry' : 'delivery',
    };
  };

  for (const scc of cyclicSccs) {
    const sccSet = new Set(scc);
    for (const v of scc) cycleVertexSet.add(v);

    const sortedScc = [...scc].sort(compareVertex);
    const members = sortedScc.map(toVertexRef);

    const seenTaskIds = new Set<string>();
    const taskIds: string[] = [];
    const positions: string[] = [];
    for (const member of members) {
      if (seenTaskIds.has(member.taskId)) continue;
      seenTaskIds.add(member.taskId);
      taskIds.push(member.taskId);
      positions.push(member.position);
    }

    const intraEdges = new Map<number, PrereqEdge[]>();
    const edges: OrgTaskExecutionCycleEdge[] = [];
    for (const fromV of sortedScc) {
      const fromRef = toVertexRef(fromV);
      const out = prereqs[fromV]
        .filter((edge) => sccSet.has(edge.to))
        .sort((a, b) => compareVertex(a.to, b.to) || compareStrings(a.kind, b.kind));
      intraEdges.set(fromV, out);
      for (const edge of out) {
        const toRef = toVertexRef(edge.to);
        edges.push({
          key: JSON.stringify([fromRef.taskId, fromRef.phase, edge.kind, toRef.taskId, toRef.phase]),
          fromTaskId: fromRef.taskId,
          fromPosition: fromRef.position,
          fromLine: fromRef.line,
          fromPhase: fromRef.phase,
          kind: edge.kind,
          toTaskId: toRef.taskId,
          toPosition: toRef.position,
          toLine: toRef.line,
          toPhase: toRef.phase,
        });
      }
    }

    edges.sort((a, b) => compareStrings(a.key, b.key));
    const edgeKeys = edges.map((edge) => edge.key);
    allCycleEdges.push(...edges);

    // Extract exactly ONE deterministic closed witness path per cyclic SCC in O(V_scc + E_scc).
    const witness = extractShortestCycle(sortedScc[0], intraEdges)!;
    const path: OrgTaskExecutionStep[] = [
      ...witness.vertices.map((v, idx) => ({ ...toVertexRef(v), edgeKind: witness.edgeKinds[idx] })),
      toVertexRef(witness.vertices[0]),
    ];

    const message =
      'Dependency cycle: ' +
      path
        .map(
          (step) =>
            `${step.position} (id:${step.taskId}, ${step.phase})${step.edgeKind ? ` --${step.edgeKind}--> ` : ''}`
        )
        .join('');

    cycleDiagnostics.push({
      code: 'dependency_cycle',
      key: JSON.stringify(['dependency_cycle', ...edgeKeys]),
      taskIds,
      positions,
      members,
      edges,
      edgeKeys,
      path,
      message,
    });
  }

  allCycleEdges.sort((a, b) => compareStrings(a.key, b.key));
  cycleDiagnostics.sort((a, b) => compareStrings(a.key, b.key));

  const nodes: OrgTaskExecutionNode[] = [];
  const byId = new Map<string, OrgTaskExecutionNode>();

  for (let i = 0; i < taskCount; i++) {
    const structure: OrgTaskStructure = structures[i];
    const { task } = structure;
    const id = task.id;
    const childIds = childIndices[i].map((childIdx) => structures[childIdx].task.id);
    const role: OrgTaskExecutionRole = childIds.length === 0 ? 'leaf' : 'parent';
    const ancestorIds = ancestorIndicesByIdx[i].map((ancIdx) => structures[ancIdx].task.id);
    const descendantLeafIndices = descendantLeafIndicesByIdx[i];
    const descendantLeafIds = descendantLeafIndices.map((leafIdx) => structures[leafIdx].task.id);

    const effectiveDepSet = new Set<string>();
    const blockedBy: OrgTaskEntryBlocker[] = [];
    for (const sourceIdx of [...ancestorIndicesByIdx[i], i]) {
      const sourceTask = structures[sourceIdx].task;
      for (const depId of sourceTask.dependencies) {
        effectiveDepSet.add(depId);
        const depIdx = indexById.get(depId);
        if (depIdx !== undefined && released[2 * depIdx + 1] === 1) continue;
        // A cancelled leaf with a valid record is released above, so `cancelled` here means the
        // dependency carries the state without a cancellation record and therefore still blocks.
        // `aborted` marks a dependency that can never deliver because an ABORTED leaf is upstream.
        const reason: OrgTaskEntryBlockReason =
          depIdx === undefined
            ? 'unknown'
            : cycleVertexSet.has(2 * depIdx + 1)
              ? 'cycle'
              : childIndices[depIdx].length === 0 && structures[depIdx].task.state === 'CANCELLED'
                ? 'cancelled'
                : abortedBlocked[2 * depIdx + 1] === 1
                  ? 'aborted'
                  : 'not_delivered';
        blockedBy.push({
          dependencyId: depId,
          sourceTaskId: sourceTask.id,
          inherited: sourceIdx !== i,
          reason,
        });
      }
    }

    const entryReady = released[2 * i] === 1;
    const entry: OrgTaskEntryState = {
      ready: entryReady,
      ownDependencies: [...task.dependencies],
      effectiveDependencies: [...effectiveDepSet],
      blockedBy,
    };

    const isDelivered = satisfied[2 * i + 1] === 1;
    let delivery: OrgTaskDeliveryState;
    let summary: OrgTaskSubtreeSummary;

    if (role === 'leaf') {
      const evidence = leafEvidenceByIdx.get(i)!;
      const isCancelled = validlyCancelledLeaf[i] === 1;
      const isClosed = isDelivered || isCancelled;
      let reason: OrgTaskDeliveryReason;
      if (isDelivered) {
        reason = 'delivered';
      } else if (task.state === 'CANCELLED') {
        reason = isCancelled ? 'cancelled' : 'invalid_cancellation';
      } else if (!entryReady) {
        reason = 'entry_blocked';
      } else if (task.state !== 'DONE') {
        reason = 'incomplete_state';
      } else {
        reason = evidence.status === 'verified_pass' ? 'delivered' : evidence.status;
      }

      summary = {
        leafCount: 1,
        deliveredLeafCount: isDelivered ? 1 : 0,
        cancelledLeafCount: isCancelled ? 1 : 0,
        closedLeafCount: isClosed ? 1 : 0,
        incompleteLeafCount: isClosed ? 0 : 1,
      };
      delivery = {
        delivered: isDelivered,
        closed: isClosed,
        cancelled: isCancelled,
        reason,
        undeliveredChildIds: [],
        evidence,
      };
    } else {
      const undeliveredChildIds = childIndices[i]
        .filter((childIdx) => satisfied[2 * childIdx + 1] !== 1)
        .map((childIdx) => structures[childIdx].task.id);
      summary = summarizeLeaves(descendantLeafIndices, satisfied, validlyCancelledLeaf);
      const isClosed = isDelivered || (summary.leafCount > 0 && summary.closedLeafCount === summary.leafCount);
      const reason: OrgTaskDeliveryReason = isDelivered
        ? 'delivered'
        : !entryReady
          ? 'entry_blocked'
          : 'undelivered_children';

      delivery = {
        delivered: isDelivered,
        closed: isClosed,
        cancelled: false,
        reason,
        undeliveredChildIds,
      };
    }

    const materializedState = task.state;
    const derivedState =
      role === 'leaf'
        ? deriveLeafState(materializedState)
        : deriveParentState(descendantLeafIndices.map((leafIdx) => deriveLeafState(structures[leafIdx].task.state)));
    const staleState = materializedState !== derivedState;

    const node: OrgTaskExecutionNode = {
      taskId: id,
      position: task.position ?? '',
      line: task.line,
      state: task.state,
      materializedState,
      derivedState,
      staleState,
      ...(staleState
        ? { staleStateReason: `Materialized state ${materializedState} does not match derived state ${derivedState}` }
        : {}),
      role,
      ...(task.parentId !== undefined ? { parentId: task.parentId } : {}),
      ancestorIds,
      childIds,
      descendantLeafIds,
      entry,
      delivery,
      summary,
    };

    nodes.push(node);
    byId.set(id, node);
  }

  return {
    nodes,
    byId,
    summary: summarizeLeaves(allLeafIndices, satisfied, validlyCancelledLeaf),
    cycleEdges: allCycleEdges,
    diagnostics: [...danglingDiagnostics, ...cycleDiagnostics],
  };
}

export interface OrgTaskExecutionNextInput {
  nodes: ReadonlyArray<
    Pick<OrgTaskExecutionNode, 'taskId' | 'position' | 'state' | 'role' | 'entry'>
  >;
  byId: ReadonlyMap<
    string,
    Pick<OrgTaskExecutionNode, 'taskId' | 'position' | 'state' | 'role' | 'entry'>
  >;
  diagnostics: readonly OrgTaskExecutionDiagnostic[];
}

export function selectNextOrgTask(graph: OrgTaskExecutionNextInput): OrgTaskNext {
  if (graph.nodes.length === 0) return { state: 'empty' };

  // Only leaves are candidates: a WAITING parent is a display state for its failed subtree and
  // never becomes work itself. An ABORTED leaf is unfinished, so it is selected in document order
  // like a blocked TODO leaf (never skipped for a later task) and reported blocked instead of
  // claiming everything is complete.
  const candidate =
    graph.nodes.find(
      (node) =>
        node.role === 'leaf' &&
        (node.state === 'TODO' || node.state === 'DOING' || node.state === 'ABORTED')
    ) ??
    graph.nodes.find(
      (node) =>
        node.role === 'leaf' &&
        node.state !== 'CANCELLED' &&
        node.entry.blockedBy.some((blocker) => blocker.reason === 'cancelled')
    );

  if (!candidate) return { state: 'all_done' };

  const ref = {
    taskId: candidate.position,
    position: candidate.position,
    orgId: candidate.taskId,
  };

  if (candidate.entry.ready && candidate.state !== 'ABORTED') {
    return {
      state: 'ready',
      ...ref,
      taskState: candidate.state,
    };
  }

  const incomplete = new Set<string>();
  const unknown = new Set<string>();
  const inheritedAncestors = new Set<string>();
  const blockedIds = new Set<string>([candidate.taskId]);

  for (const blocker of candidate.entry.blockedBy) {
    blockedIds.add(blocker.dependencyId);
    if (blocker.inherited) {
      const ancestor = graph.byId.get(blocker.sourceTaskId);
      inheritedAncestors.add(
        ancestor ? `${ancestor.position} (id:${ancestor.taskId})` : `id:${blocker.sourceTaskId}`
      );
    }
    if (blocker.reason === 'unknown') {
      unknown.add(`id:${blocker.dependencyId}`);
      continue;
    }
    const dep = graph.byId.get(blocker.dependencyId);
    if (!dep) {
      unknown.add(`id:${blocker.dependencyId}`);
      continue;
    }
    if (blocker.reason === 'cancelled') {
      incomplete.add(`${dep.position} (id:${dep.taskId}, CANCELLED)`);
    } else if (blocker.reason === 'aborted') {
      incomplete.add(`${dep.position} (id:${dep.taskId}, ABORTED)`);
    } else if (blocker.reason === 'cycle') {
      incomplete.add(`${dep.position} (id:${dep.taskId}, CYCLE)`);
    } else {
      incomplete.add(`${dep.position} (id:${dep.taskId})`);
    }
  }

  const reasonParts: string[] = [];
  if (candidate.state === 'ABORTED') {
    reasonParts.push('ABORTED leaf is not runnable; reopen it to retry or cancel it');
  }
  if (inheritedAncestors.size > 0) {
    reasonParts.push(`inherited from ancestor ${[...inheritedAncestors].join(', ')}`);
  }
  const hasCycleBlocker =
    candidate.entry.blockedBy.some((blocker) => blocker.reason === 'cycle') ||
    candidate.entry.blockedBy.length === 0;
  if (hasCycleBlocker) {
    const cycleDiag = graph.diagnostics.find(
      (diag) =>
        diag.code === 'dependency_cycle' &&
        diag.taskIds.some((taskId) => blockedIds.has(taskId))
    );
    if (cycleDiag) reasonParts.push(cycleDiag.message);
  }
  const reason = reasonParts.join('; ');

  return {
    state: 'blocked',
    ...ref,
    incomplete: [...incomplete],
    unknown: [...unknown],
    ...(reason ? { reason } : {}),
  };
}
