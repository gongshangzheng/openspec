/**
 * Host-agnostic orchestration of one parallel writer dispatch round.
 *
 * Discovery starts from the execution graph snapshot the host already queried, so
 * a ready leaf becomes a candidate without any extra parallel marker. Authorization
 * is the round-level flag the host received; preflight, claim, workspace binding
 * and writer dispatch are injected. Nothing here spawns a process, writes a file or
 * starts a writer by itself: an unauthorized round stops at the candidate list, a
 * batch that fails preflight or claim starts no writer, and a failed dispatch is
 * reported once next to the writers that did start, never retried.
 */
import {
  type OrgTaskDispatchCandidate,
  type OrgTaskDispatchInput,
  type OrgTaskDispatchPreflight,
} from './org-task-dispatch.js';
import { selectRunnableOrgTasks, type OrgTaskGraph } from './org-task-graph.js';

/** A ready leaf task the host found in the shared graph snapshot. */
export interface OrgTaskDispatchDiscoveredTask {
  /** Stable Org task ID; the only identity a batch is claimed and dispatched by. */
  readonly taskId: string;
  /** Document position, for display only. */
  readonly position: string;
  readonly title: string;
}

/** Why a preflight-approved task did not produce a started writer. */
export type OrgTaskDispatchNotStartedReason =
  | 'claim_rejected'
  | 'isolation_unavailable'
  | 'dispatch_failed'
  /** The claimed task is not a ready leaf in the snapshot the host discovered from. */
  | 'task_not_ready';

export interface OrgTaskDispatchClaimRequest {
  /** The preflight-approved stable IDs selected for this batch. */
  readonly taskIds: readonly string[];
  readonly preflight: {
    /** Stable IDs the dispatch preflight accepted. */
    readonly acceptedTaskIds: readonly string[];
    /** sha256 of the task source bytes the preflight evaluated. */
    readonly sourceSha256: string;
  };
}

export interface OrgTaskDispatchClaimOutcome {
  readonly claimed: readonly string[];
  readonly alreadyClaimed?: readonly string[];
}

export interface OrgTaskDispatchWorkspaceRequest {
  readonly taskId: string;
  readonly position: string;
  readonly title: string;
  /** Timestamp the binding was made at, from the injected clock. */
  readonly boundAt: string;
}

export interface OrgTaskDispatchWorkspaceBinding {
  /** Host-defined isolated workspace this writer runs in. */
  readonly workspace: string;
}

/** One writer, dispatched for exactly one claimed task. */
export interface OrgTaskDispatchWriterRequest {
  readonly taskId: string;
  readonly position: string;
  readonly title: string;
  readonly workspace: string;
  readonly files: readonly string[];
  readonly verification: string;
}

export interface OrgTaskDispatchStartedWriter {
  readonly taskId: string;
  readonly position: string;
  readonly title: string;
  readonly workspace: string;
}

export interface OrgTaskDispatchNotStartedTask {
  readonly taskId: string;
  readonly position?: string;
  readonly title?: string;
  readonly reason: OrgTaskDispatchNotStartedReason;
  readonly detail: string;
}

export type OrgTaskDispatchFlowState =
  | 'no_candidates'
  /** Ready candidates exist, but this round carries no dispatch authorization. */
  | 'authorization_required'
  | 'preflight_rejected'
  | 'claim_rejected'
  /** The batch was claimed, but no writer started. */
  | 'dispatch_failed'
  /** At least one writer started; `notStarted` holds the rest. */
  | 'dispatched';

export interface OrgTaskDispatchFlowRequest {
  /** The one execution graph snapshot the host discovered candidates from. */
  readonly snapshot: OrgTaskGraph;
  /** Explicit round-level authorization; never inferred from titles or dependencies. */
  readonly authorized: boolean;
  /** Host-confirmed declarations: exact files, isolation and verification per stable ID. */
  readonly candidates: readonly OrgTaskDispatchCandidate[];
  /** Repository-relative files held by writers that are already running. */
  readonly occupiedFiles?: readonly string[];
}

export interface OrgTaskDispatchFlowDeps {
  /** Host-bound preflight, e.g. the Pi entry that proves declarations stay in the project. */
  readonly preflight: (input: OrgTaskDispatchInput) => OrgTaskDispatchPreflight;
  readonly claim: (request: OrgTaskDispatchClaimRequest) => Promise<OrgTaskDispatchClaimOutcome>;
  readonly bindWorkspace: (
    request: OrgTaskDispatchWorkspaceRequest
  ) => Promise<OrgTaskDispatchWorkspaceBinding>;
  readonly dispatch: (writer: OrgTaskDispatchWriterRequest) => Promise<void>;
  /** Injectable so a test can pin the timestamp a workspace binding carries. */
  readonly clock?: () => string;
}

export interface OrgTaskDispatchFlowResult {
  readonly state: OrgTaskDispatchFlowState;
  /** Every ready leaf in the snapshot, in document order. */
  readonly candidates: readonly OrgTaskDispatchDiscoveredTask[];
  /** Absent when the round stopped before preflight, i.e. no candidates or no authorization. */
  readonly preflight?: OrgTaskDispatchPreflight;
  /** Stable IDs the editor actually moved to DOING. */
  readonly claimed: readonly string[];
  readonly started: readonly OrgTaskDispatchStartedWriter[];
  /** Preflight-approved tasks that produced no writer, each reported once. */
  readonly notStarted: readonly OrgTaskDispatchNotStartedTask[];
  readonly message: string;
}

/**
 * The ready leaf tasks of one snapshot: `TODO` leaves whose entry gate is open.
 * Resumable `DOING` leaves are not offered here because a writer is dispatched
 * for new work only; `task next --runnable` still reports them for recovery.
 */
export function discoverOrgTaskDispatchCandidates(
  snapshot: OrgTaskGraph
): OrgTaskDispatchDiscoveredTask[] {
  return selectRunnableOrgTasks(snapshot).startable.map((candidate) => ({
    taskId: candidate.orgId,
    position: candidate.position,
    title: candidate.title,
  }));
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Run one round: discover candidates, stop unless the round is authorized, then
 * preflight the host declarations, claim the accepted stable IDs and dispatch each
 * claimed task once in its own workspace binding.
 */
export async function runOrgTaskDispatchFlow(
  request: OrgTaskDispatchFlowRequest,
  deps: OrgTaskDispatchFlowDeps
): Promise<OrgTaskDispatchFlowResult> {
  const candidates = discoverOrgTaskDispatchCandidates(request.snapshot);
  const byId = new Map(candidates.map((candidate) => [candidate.taskId, candidate]));

  if (candidates.length === 0) {
    return {
      state: 'no_candidates',
      candidates,
      claimed: [],
      started: [],
      notStarted: [],
      message: `No ready leaf task in ${request.snapshot.sourcePath}; no writer was started.`,
    };
  }

  if (request.authorized !== true) {
    return {
      state: 'authorization_required',
      candidates,
      claimed: [],
      started: [],
      notStarted: [],
      message: `Found ${candidates.length} ready task${candidates.length === 1 ? '' : 's'} in ${request.snapshot.sourcePath}. Dispatching writers needs explicit authorization for this round; no writer was started.`,
    };
  }

  const preflight = deps.preflight({
    authorized: true,
    candidates: request.candidates,
    ...(request.occupiedFiles !== undefined ? { occupiedFiles: request.occupiedFiles } : {}),
  });
  const acceptedTaskIds = [...preflight.acceptedTaskIds];
  if (!preflight.dispatchable) {
    return {
      state: 'preflight_rejected',
      candidates,
      preflight,
      claimed: [],
      started: [],
      notStarted: [],
      message: `The dispatch preflight rejected every candidate; no writer was started and no task was claimed.`,
    };
  }

  let claim: OrgTaskDispatchClaimOutcome;
  try {
    claim = await deps.claim({
      taskIds: acceptedTaskIds,
      preflight: { acceptedTaskIds, sourceSha256: request.snapshot.sourceSha256 },
    });
  } catch (error) {
    const detail = errorDetail(error);
    return {
      state: 'claim_rejected',
      candidates,
      preflight,
      claimed: [],
      started: [],
      notStarted: acceptedTaskIds.map((taskId) => ({
        taskId,
        ...candidateIdentity(byId.get(taskId)),
        reason: 'claim_rejected',
        detail,
      })),
      message: `The dispatch batch was not claimed, so no writer was started: ${detail}`,
    };
  }

  const declarations = new Map(request.candidates.map((candidate) => [candidate.taskId, candidate]));
  const boundAt = (deps.clock ?? (() => new Date().toISOString()))();
  const started: OrgTaskDispatchStartedWriter[] = [];
  const notStarted: OrgTaskDispatchNotStartedTask[] = [];

  for (const taskId of acceptedTaskIds) {
    const candidate = byId.get(taskId);
    if (!candidate) {
      notStarted.push({
        taskId,
        reason: 'task_not_ready',
        detail: 'the claimed task is no longer a ready leaf in the graph snapshot',
      });
      continue;
    }
    const declaration = declarations.get(taskId);
    if (!declaration) {
      // Unreachable after an accepted preflight; reported instead of thrown so the
      // remaining writers still start.
      notStarted.push({
        taskId,
        ...candidateIdentity(candidate),
        reason: 'dispatch_failed',
        detail: `no confirmed files, isolation and verification were declared for task '${taskId}'`,
      });
      continue;
    }

    let workspace: OrgTaskDispatchWorkspaceBinding;
    try {
      workspace = await deps.bindWorkspace({ ...candidate, boundAt });
    } catch (error) {
      notStarted.push({
        taskId,
        ...candidateIdentity(candidate),
        reason: 'isolation_unavailable',
        detail: errorDetail(error),
      });
      continue;
    }

    try {
      await deps.dispatch({
        ...candidate,
        workspace: workspace.workspace,
        files: [...declaration.files],
        verification: declaration.verification ?? '',
      });
      started.push({ ...candidate, workspace: workspace.workspace });
    } catch (error) {
      notStarted.push({
        taskId,
        ...candidateIdentity(candidate),
        reason: 'dispatch_failed',
        detail: errorDetail(error),
      });
    }
  }

  return {
    state: started.length > 0 ? 'dispatched' : 'dispatch_failed',
    candidates,
    preflight,
    claimed: [...claim.claimed],
    started,
    notStarted,
    message:
      started.length > 0
        ? `Started ${started.length} of ${acceptedTaskIds.length} claimed writer${acceptedTaskIds.length === 1 ? '' : 's'}; ${notStarted.length} task${notStarted.length === 1 ? '' : 's'} not started.`
        : `None of the ${acceptedTaskIds.length} claimed task${acceptedTaskIds.length === 1 ? '' : 's'} started a writer.`,
  };
}

function candidateIdentity(
  candidate: OrgTaskDispatchDiscoveredTask | undefined
): Pick<OrgTaskDispatchNotStartedTask, 'position' | 'title'> {
  return candidate ? { position: candidate.position, title: candidate.title } : {};
}
