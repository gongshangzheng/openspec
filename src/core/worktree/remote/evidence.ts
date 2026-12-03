import { posix } from "node:path";
import { deflateSync } from "node:zlib";
import type { RunLocalCommand } from "../platform/contracts.js";
import { resolveRemoteName, syncedConfigDigest, validateConfig, type WorktreeConfig } from "../local/config.js";
import { readWorktreeIdentity } from "../repository/identity.js";
import { runGit } from "../repository/git.js";
import { resolveAdapterPath } from "./adapter.js";
import {
  classifyDrift,
  type ConfirmedSyncBaseline,
  type DriftAssessment,
  type LocalSyncState,
  type RemoteEvidence,
} from "./drift.js";
import {
  observeRemoteState,
  remoteStateRequest,
  type ObserveGitOptions,
  type RemoteState,
  type SyncTree,
} from "./protocol.js";
import { assertEnrolledAdapter, verifyEnrollment, type RunSsh } from "./server-trust.js";
import type { AdapterIdentity } from "./adapter.js";

/** The pairing recorded by the last verified sync; `null` before any sync completed. */
export function confirmedSyncBaseline(
  value: WorktreeConfig,
  requestedRemote?: string,
): ConfirmedSyncBaseline | null {
  const config = validateConfig(value);
  const name = resolveRemoteName(config, requestedRemote);
  if (name === undefined) return null;
  const remote = config.remotes![name];
  if (remote.syncedCommit === null) return null;
  return { commit: remote.syncedCommit, configDigest: remote.syncedConfigDigest ?? null };
}

/**
 * Current local state for the same comparison. The configuration digest is derived
 * from the accepted bytes with the synced fields cleared, so a local edit is visible
 * even when the Git commit has not changed.
 */
export function localSyncState(run: RunLocalCommand, cwd: string, value: WorktreeConfig): LocalSyncState {
  const config = validateConfig(value);
  if (!config.remotes) throw new Error("remote is unconfigured");
  const identity = readWorktreeIdentity(run, cwd, config.repository, config.task);
  return { commit: identity.sha, configDigest: syncedConfigDigest(config) };
}

/** Trusted evidence from one authenticated exchange; the digest is a separate input. */
export function trustedRemoteEvidence(state: RemoteState): RemoteEvidence {
  return { kind: "trusted", observation: state.observation, configDigest: state.configDigest };
}

export function unavailableRemoteEvidence(): RemoteEvidence {
  return { kind: "unavailable" };
}

export function unverifiedRemoteEvidence(): RemoteEvidence {
  return { kind: "unverified" };
}

/** Feedback from 3.6: confirmed drift and unknown outcomes must stay distinguishable. */
export function describeDrift(assessment: DriftAssessment): string {
  switch (assessment.state) {
    case "consistent":
      return "remote matches the confirmed sync baseline";
    case "local-pending-sync":
      return `local changes are pending sync; ${assessment.reason}`;
    case "remote-drift":
      return `confirmed remote drift: ${assessment.reason}`;
    case "unknown":
      return `remote state unknown: ${assessment.reason}`;
  }
}

/**
 * Convert one assessment into an operation gate. Only `consistent` proceeds; a
 * confirmed drift is a refusal and an unknown observation is never reported as
 * success. Local pending changes are informational for read-only callers but block
 * any action that relies on the local and remote configuration being the same.
 */
export type BaselineGate =
  | { readonly state: "ready" }
  | { readonly state: "blocked"; readonly assessment: DriftAssessment }
  | { readonly state: "unknown"; readonly assessment: DriftAssessment };

export function gateAssessment(assessment: DriftAssessment): BaselineGate {
  if (assessment.state === "consistent") return { state: "ready" };
  return assessment.state === "remote-drift"
    ? { state: "blocked", assessment }
    : { state: "unknown", assessment };
}

/**
 * Re-authenticate the enrolled server connection before a remote operation. The
 * adapter path is the same one the operation uses, so a changed host, adapter or
 * capability set refuses instead of borrowing the earlier trust.
 */
export function enrollmentGuard(
  value: WorktreeConfig,
  options: { readonly run?: RunSsh; readonly remote?: string } = {},
): () => void {
  const config = validateConfig(value);
  const name = resolveRemoteName(config, options.remote);
  if (name === undefined) throw new Error("remote is unconfigured");
  const remote = config.remotes![name];
  const adapter = resolveAdapterPath(config);
  const root = posixParent(posixParent(remote.worktree));
  return () => {
    verifyEnrollment(remote.host, root, adapter, options);
  };
}

export function pairedServer(
  value: WorktreeConfig,
  requestedRemote?: string,
): { alias: string; root: string } {
  const name = resolveRemoteName(value, requestedRemote);
  if (name === undefined) throw new Error("remote is unconfigured");
  const remote = value.remotes![name];
  const root = posix.dirname(posix.dirname(remote.worktree));
  if (!posix.isAbsolute(root) || root === "/") throw new Error("Invalid paired server root");
  return { alias: remote.host, root };
}

function posixParent(path: string): string {
  const index = path.lastIndexOf("/");
  if (index <= 0) throw new Error("remote target must have a repository directory");
  return path.slice(0, index);
}

/**
 * Read the confirmed baseline together with the local and trusted remote state.
 * Callers use the assessment for reporting and for gating before any write.
 */
export function assessRemoteDrift(
  run: RunLocalCommand,
  cwd: string,
  value: WorktreeConfig,
  remote: RemoteEvidence,
  requestedRemote?: string,
): DriftAssessment {
  return classifyDrift({
    baseline: confirmedSyncBaseline(value, requestedRemote),
    local: localSyncState(run, cwd, value),
    remote,
  });
}

/** Bound for the deflated tree proof; a larger tree falls back to the strict policy. */
const TREE_PROOF_BYTES = 1_024 * 1_024;

/**
 * Proof of one commit's own paths, so the remote can retain only residue that the
 * incoming commit does not claim. An unreadable or oversized tree yields `undefined`,
 * which the callers treat as the strict policy rather than guessing.
 */
export function syncTreeProof(run: RunLocalCommand, cwd: string, sha: string): SyncTree | undefined {
  const result = runGit(run, cwd, ["--no-replace-objects", "ls-tree", "-rz", "--name-only", sha]);
  if (result.code !== 0 || result.stdout.length > TREE_PROOF_BYTES) return undefined;
  return { version: 1, sha, zlib: deflateSync(Buffer.from(result.stdout, "utf8")).toString("base64") };
}

export interface RemoteReading {
  /** The authenticated observation, including the separately reported configuration digest. */
  readonly state: RemoteState;
  readonly assessment: DriftAssessment;
}

/**
 * One explicit, authenticated remote read: observation and configuration digest on
 * the same connection, then classified against the confirmed baseline. Nothing is
 * cached, polled or repaired here, and an unavailable exchange stays unknown.
 */
export async function readRemoteDrift(
  run: RunLocalCommand,
  cwd: string,
  value: WorktreeConfig,
  target: {
    readonly sha: string;
    readonly commonCommit: string;
    readonly syncTree?: SyncTree;
    readonly requireTargetObject?: true;
  },
  adapter: AdapterIdentity,
  options: ObserveGitOptions & { readonly assertServer?: () => void; readonly remote?: string },
): Promise<RemoteReading> {
  assertEnrolledAdapter(adapter, pairedServer(value, options.remote));
  options.assertServer?.();
  // A confirmed pairing is always read with the residue policy: the remote may hold a
  // verified output link or cache residue that the incoming commit does not claim.
  const proof =
    target.syncTree ??
    (confirmedSyncBaseline(value, options.remote) === null ? undefined : syncTreeProof(run, cwd, target.sha));
  const request = remoteStateRequest(value, {
    sha: target.sha,
    commonCommit: target.commonCommit,
    ...(proof ? { syncTree: proof } : {}),
    ...(target.requireTargetObject ? { requireTargetObject: true as const } : {}),
  }, options.remote);
  const state = await observeRemoteState(adapter, request, options);
  options.assertServer?.();
  return { state, assessment: assessRemoteDrift(run, cwd, value, trustedRemoteEvidence(state), options.remote) };
}
