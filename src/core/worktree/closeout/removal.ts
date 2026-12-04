import type { Confirmation, RunLocalCommand } from "../platform/contracts.js";
import {
  registerPairedCloseoutRunner,
  type PairedCloseoutPlanLike,
} from "../local/current-removal.js";
import { applyLocalRemoval, previewLocalRemoval, type LocalRemovalPreview } from "../local/remove.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import { authorizePairedRemoval } from "./authorization.js";
import {
  appendRemoteDisposition,
  previewCloseoutEvidence,
  saveCloseoutEvidence,
  savedRemoteDispositions,
  type CloseoutEvidencePreview,
  type SavedCloseout,
} from "./evidence.js";
import { consumeVerifiedRemoteRemoval, type RemoteCleanupPreview, type RemoteCleanupResult } from "./remote-cleanup.js";
import { assertCloseout, previewCloseout, type CloseoutSnapshot } from "./report.js";
import { isMergedState } from "../repository/merge-check.js";

/** Everything a paired closeout removal shows and verifies before deleting anything. */
export interface PairedRemovalPlan {
  readonly closeout: CloseoutSnapshot;
  readonly evidence: CloseoutEvidencePreview;
  readonly local: LocalRemovalPreview;
}

/**
 * Approve the evidence record, give every remote a final disposition, then approve
 * removing the local checkout. Remote deletion needs its own preview and proof.
 */
export interface PairedRemovalApprovals {
  readonly evidence: Confirmation;
  /** Separate approval to remove the local worktree after every remote is handled. */
  readonly localRemoval?: Confirmation;
  /** Compatibility for a single configured remote. Never covers multiple remotes. */
  readonly retainRemote?: Confirmation;
  /** Explicit retention approval keyed by remote name. */
  readonly retainedRemotes?: Readonly<Record<string, Confirmation>>;
  /** Verified remote removals to record before local deletion. */
  readonly removedRemotes?: readonly {
    readonly remoteName: string;
    readonly preview: RemoteCleanupPreview;
    readonly result: RemoteCleanupResult;
  }[];
}

export interface PairedRemovalResult {
  readonly state: "removed";
  /** The verified evidence handle, usable for a later remote disposition note. */
  readonly saved: SavedCloseout;
  readonly recordPath: string;
  /** Compatibility summary; `remotes` carries every per-remote disposition. */
  readonly remote: { readonly state: "configured"; readonly disposition: "retained" | "removed" | "mixed" };
  readonly remotes: Readonly<
    Record<string, { readonly state: "configured"; readonly disposition: "retained" | "removed" }>
  >;
}

export interface PairedRemovalOptions {
  readonly targetBranch: string;
  readonly recordPath: string;
}

function assertRemoteApprovals(
  plan: PairedRemovalPlan,
  approvals: PairedRemovalApprovals,
): void {
  const names = Object.keys(plan.closeout.config.remotes ?? {}).sort();
  const removed = new Set<string>();
  for (const removal of approvals.removedRemotes ?? []) {
    if (!names.includes(removal.remoteName)) throw new Error(`unknown paired remote: ${removal.remoteName}`);
    if (removal.preview.remoteName !== removal.remoteName) {
      throw new Error(`remote removal does not match ${removal.remoteName}`);
    }
    if (removed.has(removal.remoteName)) throw new Error(`duplicate remote removal: ${removal.remoteName}`);
    removed.add(removal.remoteName);
  }
  const retained = new Set<string>();
  for (const [name, decision] of Object.entries(approvals.retainedRemotes ?? {})) {
    if (!names.includes(name)) throw new Error(`unknown paired remote: ${name}`);
    if (removed.has(name)) throw new Error(`remote ${name} cannot be both removed and retained`);
    if (decision === "approved") retained.add(name);
  }
  if (names.length === 1 && approvals.retainRemote === "approved") retained.add(names[0]);
  const unhandled = names.filter(name => !removed.has(name) && !retained.has(name));
  if (unhandled.length > 0) {
    throw new Error(`unhandled paired remotes: ${unhandled.join(", ")}`);
  }
}

/**
 * Build one paired closeout preview without deleting the worktree or writing
 * evidence. The explicit target branch must already contain the task HEAD, the
 * local removal checks must pass, and the remote stays declared but unobserved.
 */
export function previewPairedRemoval(
  run: RunLocalCommand,
  cwd: string,
  options: PairedRemovalOptions,
): PairedRemovalPlan {
  assertWorktreePlatformCapability("local-removal");
  const closeout = previewCloseout(run, cwd, options.targetBranch);
  if (!closeout.config.remotes) throw new Error("paired removal requires a paired configuration");
  if (!isMergedState(closeout.report.local.state)) {
    throw new Error(`task branch is ${closeout.report.local.state}; paired removal requires a merged target`);
  }
  const evidence = previewCloseoutEvidence(closeout, options.recordPath);
  const local = previewLocalRemoval(run, closeout.config);
  return { closeout, evidence, local };
}

/**
 * Save the approved evidence, record every remote disposition and remove only the
 * local checkout. The authorization is single-use and is consumed immediately
 * before Git deletion, after every local removal check has been re-run.
 */
export function applyPairedRemoval(
  run: RunLocalCommand,
  plan: PairedRemovalPlan,
  approvals: PairedRemovalApprovals,
): PairedRemovalResult {
  assertWorktreePlatformCapability("local-removal");
  if (approvals.evidence !== "approved") throw new Error("closeout evidence must be approved");
  const localConfirmation = approvals.localRemoval ?? approvals.retainRemote;
  if (localConfirmation !== "approved") throw new Error("local removal must be approved");
  const config = plan.closeout.config;
  assertRemoteApprovals(plan, approvals);
  assertCloseout(run, plan.closeout);
  const saved = saveCloseoutEvidence(run, plan.evidence, approvals.evidence);
  for (const removal of approvals.removedRemotes ?? []) {
    consumeVerifiedRemoteRemoval(removal.preview, removal.result, config, removal.remoteName);
    appendRemoteDisposition(saved, removal.remoteName, "removed", "remote-first");
  }
  const authorization = authorizePairedRemoval(
    run,
    saved,
    config,
    approvals.retainRemote === "approved",
    approvals.retainRemote ?? "unavailable",
    approvals.retainedRemotes,
  );
  applyLocalRemoval(run, config, plan.local, localConfirmation, authorization);
  const dispositions = savedRemoteDispositions(saved, config);
  const values = Object.values(dispositions);
  const summary = values.every(value => value === "retained")
    ? "retained"
    : values.every(value => value === "removed")
      ? "removed"
      : "mixed";
  return {
    state: "removed",
    saved,
    recordPath: plan.evidence.recordPath,
    remote: { state: "configured", disposition: summary },
    remotes: Object.fromEntries(
      Object.entries(dispositions).map(([name, disposition]) => [
        name,
        { state: "configured", disposition: disposition as "retained" | "removed" },
      ]),
    ),
  };
}

registerPairedCloseoutRunner({
  previewPairedRemoval,
  applyPairedRemoval: (run, plan, approvals) =>
    applyPairedRemoval(run, plan as PairedRemovalPlan, approvals),
});

export type { PairedCloseoutPlanLike };
