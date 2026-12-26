import {
  readChangeDecisions,
  suspendChangeDecision,
  validateDecisionSlug,
  type ChangeDecisions,
  type DecidedDecisionHistoryEntry,
  type PendingDecision,
} from './change-decisions.js';
import {
  buildOrgTaskDependencyDeclarations,
} from './org-task-dependencies.js';
import {
  evaluateOrgTaskEvidence,
  hasValidOrgTaskCancellation,
  type OrgTaskEvidenceEvaluation,
} from './org-task-evidence.js';
import {
  ORG_TASK_CANCELLATION,
  type OrgJoinMode,
  type OrgLine,
  type OrgTaskNext,
  type OrgTaskState,
  type OrgTaskStructure,
  type OrgTasksDocument,
  type OrgWorkflowNodeKind,
} from './parsers/org-tasks.js';
import { compareOrgTaskPriorityOrder } from './parsers/org-task-priority.js';

export type OrgTaskExecutionRole = 'leaf' | 'parent';

export type OrgTaskEntryBlockReason =
  | 'unknown'
  | 'empty_tag'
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
  | 'tag_depends_on'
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

export interface OrgTaskDecisionContext {
  title: string;
  question: string;
  options: string[];
}

export interface OrgTaskExecutionNode {
  taskId: string;
  position: string;
  line: number;
  state: OrgTaskState;
  materializedState: OrgTaskState;
  role: OrgTaskExecutionRole;
  priority?: string;
  kind?: OrgWorkflowNodeKind;
  joinMode?: OrgJoinMode;
  decisionContext?: OrgTaskDecisionContext;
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

function summarizeLeaves(
  leafIndices: readonly number[],
  deliveredLeaf: Uint8Array,
  validlyCancelled: Uint8Array
): OrgTaskSubtreeSummary {
  let deliveredLeafCount = 0;
  let cancelledLeafCount = 0;
  let closedLeafCount = 0;
  for (const idx of leafIndices) {
    const isDelivered = deliveredLeaf[idx] === 1;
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

function materializeParentState(descendantLeafStates: readonly OrgTaskState[]): OrgTaskState {
  if (descendantLeafStates.length === 0) return 'TODO';
  if (descendantLeafStates.some((state) => state === 'ABORTED')) return 'WAITING';
  if (descendantLeafStates.every((state) => state === 'DONE' || state === 'CANCELLED')) return 'DONE';
  if (descendantLeafStates.every((state) => state === 'TODO')) return 'TODO';
  return 'DOING';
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
  const bestOfNDependents: number[][] = Array.from({ length: vertexCount }, () => []);
  const bestOfNJoinIdxSet = new Set<number>();
  const hasDeliveredBranch = new Uint8Array(taskCount);
  const remaining = new Int32Array(vertexCount);
  const danglingDiagnostics: OrgTaskDanglingDependencyDiagnostic[] = [];
  const dependencyIndex = buildOrgTaskDependencyDeclarations(doc);
  const declarationsByTaskId = new Map<string, typeof dependencyIndex.declarations>();
  for (const declaration of dependencyIndex.declarations) {
    const entries = declarationsByTaskId.get(declaration.sourceTaskId) ?? [];
    entries.push(declaration);
    declarationsByTaskId.set(declaration.sourceTaskId, entries);
  }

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

    const taskDeclarations = declarationsByTaskId.get(task.id) ?? [];
    const isBestOfNJoin =
      task.kind === 'join' && task.joinMode === 'best_of_n';
    if (isBestOfNJoin) {
      bestOfNJoinIdxSet.add(i);
      const hasResolvedDirectBranch = taskDeclarations.some(
        (declaration) => declaration.type === 'direct' && declaration.targetId !== undefined
      );
      const hasTagConstraint = taskDeclarations.some((declaration) => declaration.type === 'tag');
      if (hasResolvedDirectBranch || !hasTagConstraint) remaining[entryV]++;
    } else if (
      task.kind === 'join' &&
      task.dependencies.length === 0
    ) {
      remaining[entryV]++;
    }

    for (const declaration of taskDeclarations) {
      if (declaration.type === 'tag') {
        if (declaration.memberIds.length === 0) {
          remaining[entryV]++;
          continue;
        }
        for (const memberId of declaration.memberIds) {
          const depIdx = indexById.get(memberId)!;
          addPrereq(entryV, 2 * depIdx + 1, 'tag_depends_on');
        }
        continue;
      }
      const depId = declaration.targetId ?? declaration.declaration;
      const depIdx = indexById.get(depId);
      if (depIdx !== undefined) {
        if (isBestOfNJoin) {
          // Keep the direct edge visible to cycle diagnostics; best-of-n satisfaction
          // is settled separately after queue evaluation.
          prereqs[entryV].push({ to: 2 * depIdx + 1, kind: 'depends_on' });
          bestOfNDependents[2 * depIdx + 1].push(entryV);
        } else {
          addPrereq(entryV, 2 * depIdx + 1, 'depends_on');
        }
      } else {
        if (!isBestOfNJoin) remaining[entryV]++;
        danglingDiagnostics.push({
          code: 'dangling_dependency',
          key: JSON.stringify(['dangling_dependency', task.id, declaration.declaration]),
          taskId: task.id,
          position: task.position ?? '',
          line: task.line,
          dependencyId: declaration.declaration,
          message: `Task ${task.position ?? ''} (id:${task.id}, line ${task.line}) depends on unknown task id:${declaration.declaration}`,
        });
      }
    }

    addPrereq(deliveryV, entryV, 'entry_gate');
    if (childIndices[i].length > 0) {
      for (const childIdx of childIndices[i]) {
        addPrereq(deliveryV, 2 * childIdx + 1, 'child_delivery');
      }
    } else if (
      !(task.state === 'DONE' && leafEvidenceByIdx.get(i)!.validPass) &&
      !(task.state === 'CANCELLED' && validlyCancelledLeaf[i] === 1)
    ) {
      remaining[deliveryV]++;
    }
  }

  // Satisfied means settled: delivered, or cancelled with a valid cancellation
  // record. Parent delivery and downstream entry treat both as closed, while
  // evidence-based delivery is tracked separately in deliveredLeaf.
  const satisfied = new Uint8Array(vertexCount);
  const queue: number[] = [];
  for (let v = 0; v < vertexCount; v++) {
    if (remaining[v] === 0) {
      satisfied[v] = 1;
      queue.push(v);
    }
  }
  const isVertexDeliveredDuringEval = (idx: number): boolean => {
    if (satisfied[2 * idx + 1] !== 1) return false;
    if (childIndices[idx].length === 0) return validlyCancelledLeaf[idx] !== 1;
    return descendantLeafIndicesByIdx[idx].every(
      (leafIdx) => satisfied[2 * leafIdx + 1] === 1 && validlyCancelledLeaf[leafIdx] !== 1
    );
  };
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
    if (
      (w & 1) === 1 &&
      bestOfNDependents[w].length > 0 &&
      isVertexDeliveredDuringEval(w >> 1)
    ) {
      for (const joinEntryV of bestOfNDependents[w]) {
        const joinIdx = joinEntryV >> 1;
        if (satisfied[joinEntryV] || hasDeliveredBranch[joinIdx]) continue;
        hasDeliveredBranch[joinIdx] = 1;
        remaining[joinEntryV]--;
        if (remaining[joinEntryV] === 0) {
          satisfied[joinEntryV] = 1;
          queue.push(joinEntryV);
        }
      }
    }
  }

  const deliveredLeaf = new Uint8Array(taskCount);
  for (const idx of allLeafIndices) {
    deliveredLeaf[idx] =
      satisfied[2 * idx + 1] === 1 && validlyCancelledLeaf[idx] !== 1 ? 1 : 0;
  }
  const isNodeDelivered = (idx: number): boolean => {
    if (childIndices[idx].length === 0) return deliveredLeaf[idx] === 1;
    return (
      satisfied[2 * idx + 1] === 1 &&
      descendantLeafIndicesByIdx[idx].every((leafIdx) => deliveredLeaf[leafIdx] === 1)
    );
  };
  const hasAbortedLeaf = (idx: number): boolean => {
    if (childIndices[idx].length === 0) return structures[idx].task.state === 'ABORTED';
    return descendantLeafIndicesByIdx[idx].some(
      (leafIdx) => structures[leafIdx].task.state === 'ABORTED'
    );
  };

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
    const materializedState =
      role === 'leaf'
        ? task.state
        : materializeParentState(descendantLeafIndices.map((leafIdx) => structures[leafIdx].task.state));

    const entryReady = satisfied[2 * i] === 1;
    const effectiveDepSet = new Set<string>();
    const blockedBy: OrgTaskEntryBlocker[] = [];
    const blockedKeys = new Set<string>();
    for (const sourceIdx of [...ancestorIndicesByIdx[i], i]) {
      const sourceTask = structures[sourceIdx].task;
      for (const declaration of declarationsByTaskId.get(sourceTask.id) ?? []) {
        const isEmptyTag = declaration.type === 'tag' && declaration.memberIds.length === 0;
        const unresolvedDirect =
          declaration.type === 'direct' && declaration.targetId === undefined;
        const targetIds = isEmptyTag || unresolvedDirect
          ? [declaration.declaration]
          : declaration.type === 'tag'
            ? declaration.memberIds
            : [declaration.targetId!];
        for (const depId of targetIds) {
          effectiveDepSet.add(depId);
          const blockerKey = `${sourceTask.id}\0${depId}`;
          if (blockedKeys.has(blockerKey)) continue;
          if (
            sourceIdx === i &&
            bestOfNJoinIdxSet.has(i) &&
            declaration.type === 'direct'
          ) continue;
          const depIdx = indexById.get(depId);
          if (depIdx !== undefined && satisfied[2 * depIdx + 1] === 1) continue;
          const reason: OrgTaskEntryBlockReason =
            isEmptyTag
              ? 'empty_tag'
              : depIdx === undefined
                ? 'unknown'
                : cycleVertexSet.has(2 * depIdx + 1)
                  ? 'cycle'
                  : hasAbortedLeaf(depIdx)
                    ? 'aborted'
                    : childIndices[depIdx].length === 0 &&
                        structures[depIdx].task.state === 'CANCELLED'
                      ? 'cancelled'
                      : 'not_delivered';
          blockedBy.push({
            dependencyId: depId,
            sourceTaskId: sourceTask.id,
            inherited: sourceIdx !== i,
            reason,
          });
          blockedKeys.add(blockerKey);
        }
      }
    }

    const entry: OrgTaskEntryState = {
      ready: entryReady,
      ownDependencies: [...task.dependencies],
      effectiveDependencies: [...effectiveDepSet],
      blockedBy,
    };

    const isDelivered = isNodeDelivered(i);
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
        .filter((childIdx) => !isNodeDelivered(childIdx))
        .map((childIdx) => structures[childIdx].task.id);
      summary = summarizeLeaves(descendantLeafIndices, deliveredLeaf, validlyCancelledLeaf);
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

    const node: OrgTaskExecutionNode = {
      taskId: id,
      position: task.position ?? '',
      line: task.line,
      state: task.state,
      materializedState,
      role,
      ...(task.priority !== undefined ? { priority: task.priority } : {}),
      ...(task.kind !== undefined ? { kind: task.kind } : {}),
      ...(task.joinMode !== undefined ? { joinMode: task.joinMode } : {}),
      ...(task.kind === 'decision'
        ? {
            decisionContext: {
              title: task.title,
              question: task.description.trim(),
              options: [...(task.options ?? [])],
            },
          }
        : {}),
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
    summary: summarizeLeaves(allLeafIndices, deliveredLeaf, validlyCancelledLeaf),
    cycleEdges: allCycleEdges,
    diagnostics: [...danglingDiagnostics, ...cycleDiagnostics],
  };
}

export interface OrgTaskExecutionNextInput {
  nodes: ReadonlyArray<
    Pick<OrgTaskExecutionNode, 'taskId' | 'position' | 'state' | 'role' | 'entry'> & {
      kind?: OrgWorkflowNodeKind;
      priority?: string;
    }
  >;
  byId: ReadonlyMap<
    string,
    Pick<OrgTaskExecutionNode, 'taskId' | 'position' | 'state' | 'role' | 'entry'> & {
      kind?: OrgWorkflowNodeKind;
      priority?: string;
    }
  >;
  diagnostics: readonly OrgTaskExecutionDiagnostic[];
}

export function selectNextOrgTask(graph: OrgTaskExecutionNextInput): OrgTaskNext {
  if (graph.nodes.length === 0) return { state: 'empty' };

  const candidate = graph.nodes
    .filter(
      (node) =>
        node.role === 'leaf' && node.state !== 'DONE' && node.state !== 'CANCELLED'
    )
    .sort((left, right) =>
      compareOrgTaskPriorityOrder(
        { priority: left.priority, position: left.position, orgId: left.taskId },
        { priority: right.priority, position: right.position, orgId: right.taskId }
      )
    )[0];

  if (!candidate) return { state: 'all_done' };

  const ref = {
    taskId: candidate.position,
    position: candidate.position,
    orgId: candidate.taskId,
  };

  if (candidate.state === 'ABORTED') {
    return {
      state: 'blocked',
      ...ref,
      incomplete: [],
      unknown: [],
      reason: 'task is ABORTED; reopen, cancel, or adjust dependencies',
    };
  }

  if (candidate.state === 'VERIFY') {
    return {
      state: 'blocked',
      ...ref,
      incomplete: [],
      unknown: [],
      reason: 'task is VERIFY; awaiting independent acceptance',
    };
  }

  if (candidate.kind === 'decision' && candidate.state === 'WAITING') {
    return {
      state: 'blocked',
      ...ref,
      incomplete: [],
      unknown: [],
      reason: 'decision_pending',
    };
  }

  if (candidate.entry.ready) {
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
  let hasAbortedBlocker = false;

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
      hasAbortedBlocker = true;
      incomplete.add(`${dep.position} (id:${dep.taskId}, ABORTED)`);
    } else if (blocker.reason === 'cycle') {
      incomplete.add(`${dep.position} (id:${dep.taskId}, CYCLE)`);
    } else {
      incomplete.add(`${dep.position} (id:${dep.taskId})`);
    }
  }

  const reasonParts: string[] = [];
  if (inheritedAncestors.size > 0) {
    reasonParts.push(`inherited from ancestor ${[...inheritedAncestors].join(', ')}`);
  }
  if (hasAbortedBlocker) {
    reasonParts.push('aborted dependency; reopen, cancel, or adjust dependencies');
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

export type OrgTaskWorkflowExecutionErrorCode =
  | 'task_not_found'
  | 'parent_task_unsupported'
  | 'not_decision_task'
  | 'decision_entry_blocked'
  | 'invalid_decision_state'
  | 'missing_decision_options'
  | 'missing_branch_property'
  | 'unknown_branch_target'
  | 'not_join_task'
  | 'not_best_of_n_join'
  | 'join_not_startable'
  | 'join_not_ready';

export class OrgTaskWorkflowExecutionError extends Error {
  constructor(
    message: string,
    public readonly code: OrgTaskWorkflowExecutionErrorCode,
    public readonly taskId?: string,
    public readonly cause?: Error
  ) {
    super(message);
    this.name = 'OrgTaskWorkflowExecutionError';
  }
}

export interface OrgTaskDecisionSuspendResult {
  taskId: string;
  previousState: OrgTaskState;
  state: 'WAITING';
  decisions: ChangeDecisions;
  pending: PendingDecision;
  nextLines: OrgLine[];
  content: string;
}

export type OrgTaskDecisionResumeResult =
  | {
      status: 'pending';
      taskId: string;
      state: 'WAITING';
      pending: PendingDecision;
    }
  | {
      status: 'missing';
      taskId: string;
      state: 'WAITING';
    }
  | {
      status: 'resumed';
      taskId: string;
      previousState: 'WAITING';
      state: 'DOING';
      selectedSlug: string;
      decisionReason: string;
      selectedBranchIds: string[];
      cancelledTaskIds: string[];
      cancellationReason: string;
      entry: DecidedDecisionHistoryEntry;
      nextLines: OrgLine[];
      content: string;
    };

export interface OrgTaskBestOfNJoinStartResult {
  taskId: string;
  previousState: 'TODO';
  state: 'DOING';
  winnerBranchIds: string[];
  cancelledTaskIds: string[];
  cancellationReason: 'join_best_of_n';
  nextLines: OrgLine[];
  content: string;
}

function makeOrgLine(text: string, eol: string): OrgLine {
  return { text, eol, raw: text + eol };
}

function setHeadingStateLine(line: OrgLine, nextState: OrgTaskState, eol: '\r\n' | '\n'): OrgLine {
  const updated = line.text.replace(
    /^(\*+[ \t]+)(?:TODO|DOING|VERIFY|WAITING|DONE|CANCELLED|ABORTED)(?=[ \t]|$)/,
    `$1${nextState}`
  );
  return makeOrgLine(updated, line.eol || eol);
}

function trailingBlankCount(lines: readonly OrgLine[], start: number, end: number): number {
  let count = 0;
  for (let i = end - 1; i >= start; i--) {
    if (lines[i].text.trim() !== '') break;
    count++;
  }
  return count;
}

function serializeOrgLines(doc: OrgTasksDocument, lines: readonly OrgLine[]): string {
  if (lines.length === 0) {
    return doc.hasBom ? '\uFEFF' : '';
  }
  const out: string[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    out.push(lines[i].text + (lines[i].eol || doc.eol));
  }
  const last = lines[lines.length - 1];
  out.push(doc.trailingNewline ? last.text + (last.eol || doc.eol) : last.text);
  return (doc.hasBom ? '\uFEFF' : '') + out.join('');
}

function applyTaskStateAndCancellations(
  doc: OrgTasksDocument,
  headingUpdate: { structure: OrgTaskStructure; nextState: OrgTaskState },
  cancellations: readonly OrgTaskStructure[],
  reason: string,
  recordedAt: string
): { nextLines: OrgLine[]; content: string } {
  const nextLines = doc.lines.map((line) => ({ ...line }));
  nextLines[headingUpdate.structure.headingLine] = setHeadingStateLine(
    nextLines[headingUpdate.structure.headingLine],
    headingUpdate.nextState,
    doc.eol
  );

  for (const target of cancellations) {
    nextLines[target.headingLine] = setHeadingStateLine(
      nextLines[target.headingLine],
      'CANCELLED',
      doc.eol
    );
  }

  const splices = cancellations
    .map((target) => {
      const existing = target.sections.find((section) => section.kind === 'cancellation');
      if (existing) {
        const trailingBlank = trailingBlankCount(
          nextLines,
          existing.contentStartLine,
          existing.endLine
        );
        return {
          insertAt: existing.endLine - trailingBlank,
          lines: [
            makeOrgLine(`Recorded at: ${recordedAt}`, doc.eol),
            makeOrgLine(reason, doc.eol),
          ],
        };
      }
      const trailingBlank = trailingBlankCount(nextLines, target.startLine, target.endLine);
      return {
        insertAt: target.endLine - trailingBlank,
        lines: [
          makeOrgLine(`${'*'.repeat(target.level + 1)} ${ORG_TASK_CANCELLATION}`, doc.eol),
          makeOrgLine(`Recorded at: ${recordedAt}`, doc.eol),
          makeOrgLine(reason, doc.eol),
        ],
      };
    })
    .sort((left, right) => right.insertAt - left.insertAt);

  for (const splice of splices) {
    nextLines.splice(splice.insertAt, 0, ...splice.lines);
  }

  return { nextLines, content: serializeOrgLines(doc, nextLines) };
}

function requireWorkflowLeaf(
  doc: OrgTasksDocument,
  taskId: string
): { structure: OrgTaskStructure; execution: OrgTaskExecutionGraph; node: OrgTaskExecutionNode } {
  const structure = doc.tasks.find((item) => item.task.id === taskId);
  if (!structure) {
    throw new OrgTaskWorkflowExecutionError(
      `Task '${taskId}' not found in ${doc.sourcePath}.`,
      'task_not_found',
      taskId
    );
  }
  const execution = evaluateOrgTaskExecution(doc);
  const node = execution.byId.get(taskId)!;
  if (node.role !== 'leaf') {
    throw new OrgTaskWorkflowExecutionError(
      `Task '${taskId}' is a parent task; workflow execution transitions apply only to leaf tasks.`,
      'parent_task_unsupported',
      taskId
    );
  }
  return { structure, execution, node };
}

function collectSubtreeLeafIds(
  execution: OrgTaskExecutionGraph,
  rootIds: readonly string[]
): Set<string> {
  const leafIds = new Set<string>();
  for (const rootId of rootIds) {
    const node = execution.byId.get(rootId);
    if (!node) continue;
    if (node.role === 'leaf') {
      leafIds.add(node.taskId);
    } else {
      for (const leafId of node.descendantLeafIds) {
        leafIds.add(leafId);
      }
    }
  }
  return leafIds;
}

export function suspendOrgDecisionTask(
  changeDir: string,
  doc: OrgTasksDocument,
  taskId: string,
  options?: { now?: Date }
): OrgTaskDecisionSuspendResult {
  const { structure, node } = requireWorkflowLeaf(doc, taskId);
  const { task } = structure;
  if (task.kind !== 'decision') {
    throw new OrgTaskWorkflowExecutionError(
      `Task '${taskId}' is :KIND: ${task.kind ?? 'task'}, not 'decision'.`,
      'not_decision_task',
      taskId
    );
  }
  if (task.state !== 'TODO' && task.state !== 'DOING') {
    throw new OrgTaskWorkflowExecutionError(
      `Decision task '${taskId}' cannot be suspended from state '${task.state}'.`,
      'invalid_decision_state',
      taskId
    );
  }
  if (!node.entry.ready) {
    const blockerIds = [...new Set(node.entry.blockedBy.map((b) => b.dependencyId))];
    throw new OrgTaskWorkflowExecutionError(
      `Decision task '${taskId}' is blocked by unsatisfied dependencies: ${blockerIds.join(', ')}.`,
      'decision_entry_blocked',
      taskId
    );
  }

  const optionSlugs = task.options ?? [];
  if (optionSlugs.length === 0) {
    throw new OrgTaskWorkflowExecutionError(
      `Decision task '${taskId}' must declare at least one option in :OPTIONS:.`,
      'missing_decision_options',
      taskId
    );
  }
  const decisionOptions = optionSlugs.map((rawSlug) => {
    const slug = validateDecisionSlug(rawSlug, doc.sourcePath);
    return { slug, summary: slug };
  });

  const decisions = suspendChangeDecision(changeDir, {
    nodeId: task.id,
    title: task.title,
    blockerSource: 'decision_node',
    question: task.description.trim(),
    reason: task.reason?.trim() || task.title,
    resumeState: task.resumeState?.trim() || 'Executing',
    options: decisionOptions,
    ...(options?.now !== undefined ? { now: options.now } : {}),
  });

  const { nextLines, content } = applyTaskStateAndCancellations(
    doc,
    { structure, nextState: 'WAITING' },
    [],
    '',
    ''
  );

  return {
    taskId,
    previousState: task.state,
    state: 'WAITING',
    decisions,
    pending: decisions.pending!,
    nextLines,
    content,
  };
}

export function resumeOrgDecisionTask(
  changeDir: string,
  doc: OrgTasksDocument,
  taskId: string,
  options?: { recordedAt?: string }
): OrgTaskDecisionResumeResult {
  const { structure, execution } = requireWorkflowLeaf(doc, taskId);
  const { task } = structure;
  if (task.kind !== 'decision') {
    throw new OrgTaskWorkflowExecutionError(
      `Task '${taskId}' is :KIND: ${task.kind ?? 'task'}, not 'decision'.`,
      'not_decision_task',
      taskId
    );
  }
  if (task.state !== 'WAITING') {
    throw new OrgTaskWorkflowExecutionError(
      `Decision task '${taskId}' must be WAITING to resume, got '${task.state}'.`,
      'invalid_decision_state',
      taskId
    );
  }

  const question = task.description.trim();
  const reason = task.reason?.trim() || task.title;
  const decisions = readChangeDecisions(changeDir);
  if (!decisions) {
    return { status: 'missing', taskId, state: 'WAITING' };
  }

  if (decisions.pending !== undefined) {
    const pendingMatches =
      decisions.pending.node_id !== undefined
        ? decisions.pending.node_id === taskId
        : decisions.pending.question === question && decisions.pending.reason === reason;
    if (pendingMatches) {
      return { status: 'pending', taskId, state: 'WAITING', pending: decisions.pending };
    }
  }

  let matchedEntry: DecidedDecisionHistoryEntry | undefined;
  let matchedIndex = -1;
  for (let i = decisions.history.length - 1; i >= 0; i--) {
    const candidate = decisions.history[i];
    const entryMatches =
      candidate.node_id !== undefined
        ? candidate.node_id === taskId
        : candidate.question === question && candidate.reason === reason;
    if (!entryMatches) continue;
    if (candidate.outcome === 'escalated_to_human') {
      return { status: 'missing', taskId, state: 'WAITING' };
    }
    matchedEntry = candidate;
    matchedIndex = i;
    break;
  }
  if (!matchedEntry) {
    return { status: 'missing', taskId, state: 'WAITING' };
  }

  for (let i = matchedIndex - 1; i >= 0; i--) {
    const prev = decisions.history[i];
    const prevMatches =
      prev.node_id !== undefined
        ? prev.node_id === taskId
        : prev.question === question && prev.reason === reason;
    if (!prevMatches) continue;
    if (prev.outcome === 'escalated_to_human') {
      if (matchedEntry.needs_you_id !== prev.needs_you_id) {
        throw new OrgTaskWorkflowExecutionError(
          `Decision task '${taskId}' closing record needs_you_id '${matchedEntry.needs_you_id ?? 'none'}' does not match escalation '${prev.needs_you_id}'.`,
          'invalid_decision_state',
          taskId
        );
      }
      if (matchedEntry.decider !== 'human') {
        throw new OrgTaskWorkflowExecutionError(
          `Decision task '${taskId}' escalated to '${prev.needs_you_id}' must be closed by decider 'human', got '${matchedEntry.decider}'.`,
          'invalid_decision_state',
          taskId
        );
      }
    }
    break;
  }

  const selectedSlug = validateDecisionSlug(matchedEntry.selected_slug, doc.sourcePath);
  const branches = task.branches ?? {};
  const selectedBranchIds = branches[selectedSlug];
  if (!selectedBranchIds || selectedBranchIds.length === 0) {
    throw new OrgTaskWorkflowExecutionError(
      `Decision task '${taskId}' is missing branch property ':BRANCH_${selectedSlug}:' for resolved decision '${selectedSlug}'.`,
      'missing_branch_property',
      taskId
    );
  }

  for (const [slug, targetIds] of Object.entries(branches)) {
    for (const targetId of targetIds) {
      if (!execution.byId.has(targetId)) {
        throw new OrgTaskWorkflowExecutionError(
          `Decision task '${taskId}' branch ':BRANCH_${slug}:' references unknown task '${targetId}'.`,
          'unknown_branch_target',
          taskId
        );
      }
    }
  }

  const selectedLeafIds = collectSubtreeLeafIds(execution, selectedBranchIds);
  const unselectedRootIds: string[] = [];
  for (const [slug, targetIds] of Object.entries(branches)) {
    if (slug === selectedSlug) continue;
    unselectedRootIds.push(...targetIds);
  }
  const unselectedLeafIds = collectSubtreeLeafIds(execution, unselectedRootIds);
  const toCancel = doc.tasks.filter(
    (item) =>
      item.task.id !== taskId &&
      unselectedLeafIds.has(item.task.id) &&
      !selectedLeafIds.has(item.task.id) &&
      item.task.state === 'TODO'
  );

  const cancellationReason = `decision: ${selectedSlug}`;
  const recordedAt = options?.recordedAt ?? matchedEntry.decided_at;
  const { nextLines, content } = applyTaskStateAndCancellations(
    doc,
    { structure, nextState: 'DOING' },
    toCancel,
    cancellationReason,
    recordedAt
  );

  return {
    status: 'resumed',
    taskId,
    previousState: 'WAITING',
    state: 'DOING',
    selectedSlug,
    decisionReason: matchedEntry.decision_reason,
    selectedBranchIds: [...selectedBranchIds],
    cancelledTaskIds: toCancel.map((item) => item.task.id),
    cancellationReason,
    entry: matchedEntry,
    nextLines,
    content,
  };
}

export function startBestOfNJoinOrgTask(
  doc: OrgTasksDocument,
  taskId: string,
  options?: { recordedAt?: string }
): OrgTaskBestOfNJoinStartResult {
  const { structure, execution, node } = requireWorkflowLeaf(doc, taskId);
  const { task } = structure;
  if (task.kind !== 'join') {
    throw new OrgTaskWorkflowExecutionError(
      `Task '${taskId}' is :KIND: ${task.kind ?? 'task'}, not 'join'.`,
      'not_join_task',
      taskId
    );
  }
  if (task.joinMode !== 'best_of_n') {
    throw new OrgTaskWorkflowExecutionError(
      `Join task '${taskId}' uses :JOIN_MODE: ${task.joinMode ?? 'all'}, not 'best_of_n'.`,
      'not_best_of_n_join',
      taskId
    );
  }
  if (task.state !== 'TODO') {
    throw new OrgTaskWorkflowExecutionError(
      `Join task '${taskId}' must be TODO to start, got '${task.state}'.`,
      'join_not_startable',
      taskId
    );
  }

  const directBranchIds = [
    ...new Set(
      buildOrgTaskDependencyDeclarations(doc)
        .bySourceTaskId.get(task.id)
        ?.filter((declaration) => declaration.type === 'direct' && declaration.targetId !== undefined)
        .map((declaration) => declaration.targetId!) ?? []
    ),
  ];
  const winnerBranchIds = directBranchIds.filter(
    (depId) => execution.byId.get(depId)?.delivery.delivered === true
  );
  const requiresDirectWinner = directBranchIds.length > 0;
  if (!node.entry.ready || (requiresDirectWinner && winnerBranchIds.length === 0)) {
    throw new OrgTaskWorkflowExecutionError(
      `best_of_n join task '${taskId}' is not ready: no branch is validly delivered.`,
      'join_not_ready',
      taskId
    );
  }

  const winnerLeafIds = collectSubtreeLeafIds(execution, winnerBranchIds);
  const otherBranchIds = directBranchIds.filter((depId) => !winnerBranchIds.includes(depId));
  const otherLeafIds = collectSubtreeLeafIds(execution, otherBranchIds);
  const toCancel = doc.tasks.filter(
    (item) =>
      item.task.id !== taskId &&
      otherLeafIds.has(item.task.id) &&
      !winnerLeafIds.has(item.task.id) &&
      (item.task.state === 'TODO' || item.task.state === 'DOING')
  );

  const cancellationReason = 'join_best_of_n';
  const recordedAt = options?.recordedAt ?? new Date().toISOString();
  const { nextLines, content } = applyTaskStateAndCancellations(
    doc,
    { structure, nextState: 'DOING' },
    toCancel,
    cancellationReason,
    recordedAt
  );

  return {
    taskId,
    previousState: 'TODO',
    state: 'DOING',
    winnerBranchIds,
    cancelledTaskIds: toCancel.map((item) => item.task.id),
    cancellationReason,
    nextLines,
    content,
  };
}
