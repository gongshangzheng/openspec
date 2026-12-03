import type { Confirmation, RunLocalCommand } from "../platform/contracts.js";
import { validateConfig, type WorktreeConfig } from "../local/config.js";
import {
  registerPairedRemovalConsumer,
  type PairedRemovalAuthorization,
} from "../local/remove.js";
import {
  appendRemoteDisposition,
  assertRemoteDispositionsComplete,
  assertSavedCloseout,
  type SavedCloseout,
} from "./evidence.js";
import { consumeVerifiedRemoteRemoval, type RemoteCleanupPreview, type RemoteCleanupResult } from "./remote-cleanup.js";

export type { PairedRemovalAuthorization };

const authorizations = new WeakMap<PairedRemovalAuthorization, SavedCloseout>();

/**
 * Authorize one local removal of a paired worktree after every remote has a final
 * disposition. A single-remote caller may retain it with the compatibility
 * confirmation; multiple remotes require explicit names in `retainedRemotes`.
 */
export function authorizePairedRemoval(
  run: RunLocalCommand,
  saved: SavedCloseout,
  value: WorktreeConfig,
  retainRemote: boolean,
  confirmation: Confirmation,
  retainedRemotes?: Readonly<Record<string, Confirmation>>,
): PairedRemovalAuthorization {
  const config = validateConfig(value);
  if (!config.remotes) throw new Error("paired removal requires a paired configuration");
  assertSavedCloseout(run, saved, config);
  if (retainRemote === true && confirmation !== "approved") {
    throw new Error("explicit remote retention confirmation required");
  }
  const names = Object.keys(config.remotes).sort();
  if (retainedRemotes !== undefined) {
    const unknown = Object.keys(retainedRemotes).filter(name => !names.includes(name));
    if (unknown.length > 0) throw new Error(`unknown paired remotes: ${unknown.sort().join(", ")}`);
    for (const [name, decision] of Object.entries(retainedRemotes)) {
      if (decision === "approved") appendRemoteDisposition(saved, name, "retained", "remote-first");
    }
  } else if (names.length === 1 && retainRemote === true && confirmation === "approved") {
    appendRemoteDisposition(saved, names[0], "retained", "remote-first");
  }
  assertRemoteDispositionsComplete(saved, config);
  const authorization = {} as PairedRemovalAuthorization;
  authorizations.set(authorization, saved);
  return authorization;
}

/** Authorize local removal only after the same plan's verified remote removal. */
export function authorizeAfterRemoteRemoval(
  run: RunLocalCommand,
  saved: SavedCloseout,
  config: WorktreeConfig,
  preview: RemoteCleanupPreview,
  result: RemoteCleanupResult,
  confirmation: Confirmation,
): PairedRemovalAuthorization {
  if (confirmation !== "approved") throw new Error("local removal not confirmed");
  assertSavedCloseout(run, saved, config);
  consumeVerifiedRemoteRemoval(preview, result, config, preview.remoteName);
  appendRemoteDisposition(saved, preview.remoteName, "removed", "remote-first");
  assertRemoteDispositionsComplete(saved, config);
  const authorization = {} as PairedRemovalAuthorization;
  authorizations.set(authorization, saved);
  return authorization;
}

/**
 * Consume the authorization immediately before the local removal. A missing or
 * reused token refuses, and the saved evidence is rechecked at that moment.
 */
export function consumePairedRemoval(
  run: RunLocalCommand,
  authorization: PairedRemovalAuthorization | undefined,
  value: WorktreeConfig,
): void {
  const saved = authorization && authorizations.get(authorization);
  if (!saved) {
    throw new Error("paired removal requires a verified closeout record and local removal authorization");
  }
  authorizations.delete(authorization);
  const config = validateConfig(value);
  assertSavedCloseout(run, saved, config);
  assertRemoteDispositionsComplete(saved, config);
}

registerPairedRemovalConsumer(consumePairedRemoval);
