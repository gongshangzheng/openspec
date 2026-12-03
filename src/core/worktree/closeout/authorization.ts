import type { Confirmation, RunLocalCommand } from "../platform/contracts.js";
import { validateConfig, type WorktreeConfig } from "../local/config.js";
import {
  registerPairedRemovalConsumer,
  type PairedRemovalAuthorization,
} from "../local/remove.js";
import { assertSavedCloseout, type SavedCloseout } from "./evidence.js";
import { consumeVerifiedRemoteRemoval, type RemoteCleanupPreview, type RemoteCleanupResult } from "./remote-cleanup.js";

export type { PairedRemovalAuthorization };

const authorizations = new WeakMap<PairedRemovalAuthorization, SavedCloseout>();

/**
 * Authorize one local removal of a paired worktree. The remote is retained by
 * default: the caller must confirm that decision, and the verified evidence must
 * still match the current configuration and local Git target.
 */
export function authorizePairedRemoval(
  run: RunLocalCommand,
  saved: SavedCloseout,
  value: WorktreeConfig,
  retainRemote: boolean,
  confirmation: Confirmation,
): PairedRemovalAuthorization {
  if (confirmation !== "approved" || retainRemote !== true) {
    throw new Error("explicit remote retention confirmation required");
  }
  const config = validateConfig(value);
  if (!config.remotes) throw new Error("paired removal requires a paired configuration");
  assertSavedCloseout(run, saved, config);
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
  consumeVerifiedRemoteRemoval(preview, result, config);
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
  assertSavedCloseout(run, saved, validateConfig(value));
}

registerPairedRemovalConsumer(consumePairedRemoval);
