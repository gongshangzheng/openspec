import type { Confirmation, RunLocalCommand } from "../platform/contracts.js";
import {
  registerPairedCloseoutRunner,
  type PairedCloseoutPlanLike,
} from "../local/current-removal.js";
import { applyLocalRemoval, previewLocalRemoval, type LocalRemovalPreview } from "../local/remove.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import { authorizePairedRemoval } from "./authorization.js";
import { previewCloseoutEvidence, saveCloseoutEvidence, type CloseoutEvidencePreview, type SavedCloseout } from "./evidence.js";
import { assertCloseout, previewCloseout, type CloseoutSnapshot } from "./report.js";
import { isMergedState } from "../repository/merge-check.js";

/** Everything a paired closeout removal shows and verifies before deleting anything. */
export interface PairedRemovalPlan {
  readonly closeout: CloseoutSnapshot;
  readonly evidence: CloseoutEvidencePreview;
  readonly local: LocalRemovalPreview;
}

/**
 * Two separate decisions: approve the evidence record, then approve removing the
 * local checkout while retaining the remote. Remote deletion is not part of this
 * plan and needs its own preview and confirmation.
 */
export interface PairedRemovalApprovals {
  readonly evidence: Confirmation;
  readonly retainRemote: Confirmation;
}

export interface PairedRemovalResult {
  readonly state: "removed";
  /** The verified evidence handle, usable for a later remote disposition note. */
  readonly saved: SavedCloseout;
  readonly recordPath: string;
  readonly remote: { readonly state: "configured"; readonly disposition: "retained" };
}

export interface PairedRemovalOptions {
  readonly targetBranch: string;
  readonly recordPath: string;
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
 * Save the approved evidence, authorize retaining the remote and remove only the
 * local checkout. The authorization is single-use and is consumed immediately
 * before Git deletion, after every local removal check has been re-run.
 */
export function applyPairedRemoval(
  run: RunLocalCommand,
  plan: PairedRemovalPlan,
  approvals: PairedRemovalApprovals,
): PairedRemovalResult {
  assertWorktreePlatformCapability("local-removal");
  if (approvals.evidence !== "approved" || approvals.retainRemote !== "approved") {
    throw new Error("closeout evidence and remote retention must both be approved");
  }
  const config = plan.closeout.config;
  assertCloseout(run, plan.closeout);
  const saved = saveCloseoutEvidence(run, plan.evidence, approvals.evidence);
  const authorization = authorizePairedRemoval(run, saved, config, true, approvals.retainRemote);
  applyLocalRemoval(run, config, plan.local, approvals.retainRemote, authorization);
  return {
    state: "removed",
    saved,
    recordPath: plan.evidence.recordPath,
    remote: { state: "configured", disposition: "retained" },
  };
}

registerPairedCloseoutRunner({
  previewPairedRemoval,
  applyPairedRemoval: (run, plan, approvals) =>
    applyPairedRemoval(run, plan as PairedRemovalPlan, approvals),
});

export type { PairedCloseoutPlanLike };
