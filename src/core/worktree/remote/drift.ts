import type { GitObservation } from "./protocol.js";

/** The compact answer a host or remote operation needs before using a confirmed baseline. */
export type DriftState = "consistent" | "local-pending-sync" | "remote-drift" | "unknown";

/** Fixed, path-free diagnostics; callers may show these without leaking configuration or commit data. */
export type DriftReason =
  | "no confirmed sync baseline"
  | "confirmed sync baseline is invalid"
  | "confirmed sync baseline has no configuration digest"
  | "local sync state is unavailable"
  | "local sync state is invalid"
  | "remote observation unavailable"
  | "remote observation not trusted"
  | "remote observation is inconsistent"
  | "remote configuration digest not verified"
  | "remote worktree is missing"
  | "remote worktree is not registered"
  | "remote worktree is not detached"
  | "remote worktree has uncommitted changes"
  | "remote commit differs from the confirmed baseline"
  | "remote configuration differs from the confirmed baseline"
  | "matches the confirmed baseline"
  | "local commit differs from the confirmed baseline"
  | "local configuration differs from the confirmed baseline"
  | "local commit and configuration differ from the confirmed baseline";

/** The pairing recorded by a completed sync; a legacy pairing may lack the digest. */
export interface ConfirmedSyncBaseline {
  readonly commit: string;
  /** `null` when a synced commit was recorded without a verified configuration digest. */
  readonly configDigest: string | null;
}

/** Current local state, with `null` making an unavailable commit or digest explicit. */
export interface LocalSyncState {
  readonly commit: string | null;
  readonly configDigest: string | null;
}

export type ObservedGitState = Pick<GitObservation, "head" | "clean" | "registered" | "detached">;

/**
 * A successful observation can only enter the classifier as trusted. The configuration
 * digest is a separate input because `GitObservation` does not carry it; a missing or
 * untrusted digest can never establish consistency.
 */
export type RemoteEvidence =
  | {
      readonly kind: "trusted";
      readonly observation: ObservedGitState;
      readonly configDigest: string | null;
    }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unverified" };

export interface DriftInput {
  readonly baseline: ConfirmedSyncBaseline | null;
  readonly local: LocalSyncState;
  readonly remote: RemoteEvidence;
}

export interface DriftAssessment {
  readonly state: DriftState;
  readonly reason: DriftReason;
  /** True when a write, execution or cleanup that relies on the old baseline must stop. */
  readonly block: boolean;
}

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const DIGEST = /^[a-f0-9]{64}$/u;

function unknown(reason: DriftReason): DriftAssessment {
  return { state: "unknown", reason, block: true };
}

function drift(reason: DriftReason): DriftAssessment {
  return { state: "remote-drift", reason, block: true };
}

/**
 * Compare one confirmed sync baseline with the current local state and a trusted
 * observation. This function performs no I/O and does not repair, sync or authorize.
 *
 * Policy:
 * - A missing or digest-less baseline is `unknown`; initial sync is not handled here.
 * - Unavailable, untrusted, malformed or digest-less observations are `unknown`.
 * - A trusted missing worktree or a different observed commit is `remote-drift`.
 * - A matching commit with an unverified or different configuration is `unknown`
 *   (missing digest) or `remote-drift` (different digest).
 * - A matching commit and digest in a dirty or attached worktree is `unknown`, not
 *   `consistent`; the classifier does not decide whether that shape is safe.
 * - Only an unchanged local commit and configuration are `consistent`.
 */
export function classifyDrift(input: DriftInput): DriftAssessment {
  const { baseline, local, remote } = input;

  if (!baseline) return unknown("no confirmed sync baseline");
  if (!COMMIT.test(baseline.commit)) return unknown("confirmed sync baseline is invalid");
  if (baseline.configDigest === null) return unknown("confirmed sync baseline has no configuration digest");
  if (!DIGEST.test(baseline.configDigest)) return unknown("confirmed sync baseline is invalid");

  if (local.commit === null || local.configDigest === null) return unknown("local sync state is unavailable");
  if (!COMMIT.test(local.commit) || !DIGEST.test(local.configDigest)) return unknown("local sync state is invalid");

  if (remote.kind === "unavailable") return unknown("remote observation unavailable");
  if (remote.kind === "unverified") return unknown("remote observation not trusted");

  const observed = remote.observation;
  if (observed.head !== null && !COMMIT.test(observed.head)) return unknown("remote observation is inconsistent");
  if (observed.head === null) {
    if (observed.registered || observed.detached) return unknown("remote observation is inconsistent");
    return drift("remote worktree is missing");
  }
  if (!observed.registered) return unknown("remote worktree is not registered");
  if (observed.head !== baseline.commit) return drift("remote commit differs from the confirmed baseline");
  if (remote.configDigest === null) return unknown("remote configuration digest not verified");
  if (!DIGEST.test(remote.configDigest)) return unknown("remote observation is inconsistent");
  if (remote.configDigest !== baseline.configDigest) {
    return drift("remote configuration differs from the confirmed baseline");
  }
  if (!observed.detached) return unknown("remote worktree is not detached");
  if (!observed.clean) return unknown("remote worktree has uncommitted changes");

  const commitMatches = local.commit === baseline.commit;
  const configMatches = local.configDigest === baseline.configDigest;
  if (commitMatches && configMatches) {
    return { state: "consistent", reason: "matches the confirmed baseline", block: false };
  }
  if (!commitMatches && !configMatches) {
    return {
      state: "local-pending-sync",
      reason: "local commit and configuration differ from the confirmed baseline",
      block: false,
    };
  }
  return commitMatches
    ? { state: "local-pending-sync", reason: "local configuration differs from the confirmed baseline", block: false }
    : { state: "local-pending-sync", reason: "local commit differs from the confirmed baseline", block: false };
}
