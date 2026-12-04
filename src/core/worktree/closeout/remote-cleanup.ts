import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import type { Confirmation } from "../platform/contracts.js";
import type { RunLocalCommand } from "../platform/contracts.js";
import {
  readConfigSnapshot,
  serializeConfig,
  validateConfig,
  type WorktreeConfig,
} from "../local/config.js";
import { currentRoot } from "../repository/checkouts.js";
import { captureStoppedTasksGuard } from "../local/process-registry.js";
import { assertOperation, operationSnapshot } from "../local/snapshot.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import { readWorktreeIdentity } from "../repository/identity.js";
import type { AdapterIdentity } from "../remote/adapter.js";
import {
  classifyDrift,
  type ConfirmedSyncBaseline,
  type DriftAssessment,
  type LocalSyncState,
  type RemoteEvidence,
} from "../remote/drift.js";
import {
  describeDrift,
  gateAssessment,
  localSyncState,
  pairedServer,
  syncTreeProof,
  trustedRemoteEvidence,
  unavailableRemoteEvidence,
} from "../remote/evidence.js";
import { runAdapterProcess } from "../remote/process.js";
import { observeRemoteState, remoteStateRequest, type SyncTree } from "../remote/protocol.js";
import { rootCommit } from "../remote/resources.js";
import { assertEnrolledAdapter } from "../remote/server-trust.js";

/** One bounded removal exchange, including the verified preservation list. */
const REMOVAL_OUTPUT_BYTES = 65_536;
const DIGEST = /^[a-f0-9]{64}$/u;
const POSIX = /^\/[^\x00-\x1f\x7f]*$/u;
const MAX_PRESERVED = 256;
const REMOTE_CLEANUP_PREFIX = "openspec-paired-cleanup-";

/** The remote side of one explicit paired cleanup preview; nothing was removed. */
export interface RemoteCleanupPreview {
  readonly remoteName: string;
  readonly target: string;
  readonly sha: string;
  /** Digest over the remote-verified target, configuration, status and preserved links. */
  readonly snapshot: string;
  readonly preserved: readonly string[];
  readonly assessment: DriftAssessment;
  /** The remote helper cannot see unmanaged jobs; callers must surface this at confirmation. */
  readonly taskState: "not-checked";
}

interface VerifiedRemoval {
  readonly target: string;
  readonly sha: string;
  readonly snapshot: string;
  readonly preserved: readonly string[];
}

interface CapturedCleanup {
  readonly config: WorktreeConfig;
  readonly remoteName: string;
  readonly scopedConfig: WorktreeConfig;
  readonly baseline: ConfirmedSyncBaseline;
  readonly local: LocalSyncState;
  readonly commonCommit: string;
  /** Tree proof captured while the local checkout existed; reused after it is removed. */
  readonly syncTree: SyncTree;
  readonly signature: string;
  readonly registry: ReturnType<typeof captureStoppedTasksGuard>;
  readonly run: RunLocalCommand;
  readonly snapshot: ReturnType<typeof operationSnapshot>["snapshot"];
}

export interface RemoteExchangeOptions {
  readonly timeoutMs: number;
  /** Required by remote cleanup; a destructive action never falls back to a default remote. */
  readonly remoteName?: string;
  readonly signal?: AbortSignal;
}

interface EvidenceReadOptions {
  /** Directory the adapter resolves the shared store from, or a temporary cleanup directory. */
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export type RemoteCleanupResult =
  | { readonly state: "removed" }
  | { readonly state: "unknown"; readonly diagnostic: string };

const plans = new WeakMap<RemoteCleanupPreview, CapturedCleanup>();
const verifiedRemovals = new WeakMap<
  RemoteCleanupResult,
  { preview: RemoteCleanupPreview; config: string; remoteName: string }
>();

/** Create the private adapter working directory with the common OpenSpec cleanup prefix. */
export function createRemoteCleanupDirectory(): string {
  return mkdtempSync(join(tmpdir(), REMOTE_CLEANUP_PREFIX));
}

/** Consume proof of a verified removal of exactly the previewed pairing. */
export function consumeVerifiedRemoteRemoval(
  preview: RemoteCleanupPreview,
  result: RemoteCleanupResult,
  config: WorktreeConfig,
  remoteName: string = preview.remoteName,
): void {
  const proof = verifiedRemovals.get(result);
  if (
    result.state !== "removed" ||
    proof?.preview !== preview ||
    proof.config !== serializeConfig(config) ||
    proof.remoteName !== remoteName ||
    preview.remoteName !== remoteName
  ) {
    throw new Error("verified removal of this paired remote is required");
  }
  verifiedRemovals.delete(result);
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function configurationDigest(config: WorktreeConfig): string {
  return sha256(serializeConfig(config));
}

function selectedRemote(
  config: WorktreeConfig,
  remoteName: string | undefined,
): { readonly remoteName: string; readonly remote: NonNullable<WorktreeConfig["remotes"]>[string]; readonly scopedConfig: WorktreeConfig } {
  if (typeof remoteName !== "string" || remoteName.length === 0) {
    throw new Error("explicit remoteName required for remote cleanup");
  }
  const remote = config.remotes?.[remoteName];
  if (!remote) throw new Error(`unknown paired remote: ${remoteName}`);
  return {
    remoteName,
    remote,
    scopedConfig: validateConfig({
      ...config,
      remotes: { [remoteName]: remote },
      defaultRemote: remoteName,
    }),
  };
}

function previewSignature(preview: RemoteCleanupPreview): string {
  return sha256(JSON.stringify(preview));
}

function assertTimeout(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new Error("invalid remote cleanup timeout");
  }
}

function refusal(error: Record<string, unknown>): string {
  return typeof error.error === "string" && /^[A-Za-z0-9 :_.,/-]{1,200}$/u.test(error.error)
    ? error.error
    : "remote removal refused";
}

/**
 * One explicit authenticated observation for the confirmed baseline. A failure is
 * reported as unavailable evidence, never as an unpaired or consistent remote.
 */
async function readRemoteEvidence(
  adapter: AdapterIdentity,
  config: WorktreeConfig,
  remoteName: string,
  commonCommit: string,
  syncTree: SyncTree,
  options: EvidenceReadOptions,
): Promise<RemoteEvidence> {
  const selected = selectedRemote(config, remoteName);
  const remote = selected.remote;
  if (!remote?.syncedCommit) throw new Error("remote is not synchronized");
  try {
    const state = await observeRemoteState(
      adapter,
      remoteStateRequest(
        selected.scopedConfig,
        { sha: remote.syncedCommit, commonCommit, syncTree },
        selected.remoteName,
        { host: remote.host },
      ),
      {
        cwd: options.cwd,
        timeoutMs: options.timeoutMs,
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    return trustedRemoteEvidence(state);
  } catch {
    return unavailableRemoteEvidence();
  }
}

function removalRequest(
  action: "remove-preview" | "remove-apply",
  config: WorktreeConfig,
  remoteName: string,
  snapshot?: string,
): Record<string, unknown> {
  const remote = selectedRemote(config, remoteName).remote;
  if (!remote?.syncedCommit) throw new Error("remote is not synchronized");
  return {
    version: 1,
    action,
    remote: remoteName,
    root: remote.worktree,
    main: remote.mainCheckout,
    sha: remote.syncedCommit,
    host: remote.host,
    repository: config.repository,
    task: config.task,
    configDigest: configurationDigest(config),
    ...(snapshot ? { snapshot } : {}),
  };
}

async function removalExchange(
  adapter: AdapterIdentity,
  request: Record<string, unknown>,
  cwd: string,
  options: RemoteExchangeOptions,
): Promise<Record<string, unknown>> {
  const action = String(request.action);
  const reply = await runAdapterProcess(adapter, ["remote-resources-v1"], JSON.stringify(request), {
    label: `remote removal ${action}`,
    cwd,
    timeoutMs: options.timeoutMs,
    maxOutputBytes: REMOVAL_OUTPUT_BYTES,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  let value: unknown;
  try {
    value = JSON.parse(reply.stdout);
  } catch {
    throw new Error(`remote removal ${action}: invalid response`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`remote removal ${action}: invalid response`);
  }
  const record = value as Record<string, unknown>;
  if (record.ok === false) {
    if (Object.keys(record).some(key => !["ok", "error"].includes(key))) {
      throw new Error(`remote removal ${action}: invalid response`);
    }
    throw new Error(`remote removal ${action}: ${refusal(record)}`);
  }
  if (record.ok !== true) throw new Error(`remote removal ${action}: invalid response`);
  return record;
}

function validPreserved(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_PRESERVED &&
    value.every(
      item =>
        typeof item === "string" &&
        POSIX.test(item) &&
        posix.normalize(item) === item &&
        !/[\x00-\x1f\x7f]/u.test(item),
    )
  );
}

/** Accept only the bounded removal reply shape the fixed helper can produce. */
function validateRemovalReply(
  reply: Record<string, unknown>,
  config: WorktreeConfig,
  remoteName: string,
  action: "remove-preview" | "remove-apply",
  expected?: VerifiedRemoval,
): VerifiedRemoval {
  const remote = selectedRemote(config, remoteName).remote;
  if (
    Object.keys(reply).some(
      key => !["ok", "version", "target", "sha", "snapshot", "preserved", "state", "taskState"].includes(key),
    ) ||
    reply.version !== 1 ||
    reply.target !== remote.worktree ||
    reply.sha !== remote.syncedCommit ||
    !validPreserved(reply.preserved)
  ) {
    throw new Error(`remote removal ${action}: invalid response`);
  }
  if (action === "remove-preview") {
    if (reply.state !== "ready" || reply.taskState !== "not-checked") {
      throw new Error(`remote removal ${action}: invalid response`);
    }
  } else if (reply.state !== "removed") {
    throw new Error(`remote removal ${action}: invalid outcome`);
  }
  if (typeof reply.snapshot !== "string" || !DIGEST.test(reply.snapshot)) {
    throw new Error(`remote removal ${action}: invalid response`);
  }
  if (
    expected !== undefined &&
    (reply.target !== expected.target ||
      reply.sha !== expected.sha ||
      reply.snapshot !== expected.snapshot ||
      JSON.stringify(reply.preserved) !== JSON.stringify(expected.preserved))
  ) {
    throw new Error(`remote removal ${action}: outcome did not match the preview`);
  }
  return {
    target: reply.target as string,
    sha: reply.sha as string,
    snapshot: reply.snapshot as string,
    preserved: reply.preserved as readonly string[],
  };
}

/**
 * Explicit paired cleanup observation. The confirmed sync baseline is re-read on
 * the enrolled connection, and any confirmed drift or unknown observation refuses
 * before the remote removal preview is requested. Nothing is deleted.
 */
export async function previewRemoteCleanup(
  run: RunLocalCommand,
  cwd: string,
  adapter: AdapterIdentity,
  options: RemoteExchangeOptions,
): Promise<RemoteCleanupPreview> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  assertTimeout(options.timeoutMs);
  const root = currentRoot(run, cwd);
  const disk = readConfigSnapshot(root);
  if (!disk.config || disk.text === null) throw new Error("worktree is not configured");
  const config = validateConfig(disk.config);
  const selected = selectedRemote(config, options.remoteName);
  const remote = selected.remote;
  if (remote.syncedCommit === null || !remote.syncedConfigDigest) throw new Error("remote is not synchronized");
  const identity = readWorktreeIdentity(run, root, config.repository, config.task);
  if (
    identity.worktree !== root ||
    config.local.worktree !== root ||
    config.local.mainCheckout !== identity.mainCheckout ||
    config.branch !== identity.branch
  ) {
    throw new Error("configuration identity does not match Git");
  }
  const localOperation = operationSnapshot(run, cwd);
  if (serializeConfig(localOperation.config) !== serializeConfig(config)) throw new Error("paired configuration changed");
  const registry = captureStoppedTasksGuard(run, config);
  const baseline: ConfirmedSyncBaseline = {
    commit: remote.syncedCommit,
    configDigest: remote.syncedConfigDigest,
  };
  const local = localSyncState(run, cwd, config);
  const commonCommit = rootCommit(run, cwd);
  // The residue policy is still needed for preserved output links and runtime caches.
  const syncTree: SyncTree =
    syncTreeProof(run, cwd, remote.syncedCommit) ?? { version: 1, sha: remote.syncedCommit, unavailable: true };
  assertEnrolledAdapter(adapter, pairedServer(selected.scopedConfig));
  const evidence = await readRemoteEvidence(adapter, config, selected.remoteName, commonCommit, syncTree, {
    cwd: root,
    timeoutMs: options.timeoutMs,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const assessment = classifyDrift({ baseline, local, remote: evidence });
  const gate = gateAssessment(assessment);
  if (gate.state !== "ready") throw new Error(`${gate.state}: ${describeDrift(assessment)}`);
  const reply = await removalExchange(
    adapter,
    removalRequest("remove-preview", config, selected.remoteName),
    root,
    options,
  );
  assertOperation(run, cwd, localOperation.snapshot);
  registry.assertCurrent();
  const verified = validateRemovalReply(reply, config, selected.remoteName, "remove-preview");
  const preview: RemoteCleanupPreview = {
    remoteName: selected.remoteName,
    ...verified,
    assessment,
    taskState: "not-checked",
  };
  plans.set(preview, {
    config,
    remoteName: selected.remoteName,
    scopedConfig: selected.scopedConfig,
    baseline,
    local,
    commonCommit,
    syncTree,
    signature: previewSignature(preview), registry, run, snapshot: localOperation.snapshot,
  });
  return preview;
}

/**
 * Apply one approved remote cleanup preview. A fresh authenticated observation is
 * classified against the captured baseline before the helper is asked to remove
 * anything; the exchange supplies the selected remote as explicit transport context,
 * so it still works after the local worktree was removed. A started exchange that
 * cannot be verified reports `unknown`, never success.
 */
export async function applyRemoteCleanup(
  preview: RemoteCleanupPreview,
  adapter: AdapterIdentity,
  confirmation: Confirmation,
  options: RemoteExchangeOptions,
): Promise<{ readonly state: "removed" | "unknown" }> {
  const result = await applyRemoteCleanupWithReceipt(preview, adapter, confirmation, options);
  return { state: result.state };
}

export async function applyRemoteCleanupWithReceipt(
  preview: RemoteCleanupPreview,
  adapter: AdapterIdentity,
  confirmation: Confirmation,
  options: RemoteExchangeOptions & { readonly beforeRemove?: () => void },
): Promise<RemoteCleanupResult> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  if (confirmation !== "approved") throw new Error("remote removal not confirmed");
  assertTimeout(options.timeoutMs);
  const captured = plans.get(preview);
  if (!captured || captured.signature !== previewSignature(preview)) {
    throw new Error("remote removal preview missing or changed");
  }
  if (options.remoteName !== captured.remoteName) {
    throw new Error("explicit remoteName required for remote cleanup and must match the preview");
  }
  plans.delete(preview);
  const config = captured.config;
  assertEnrolledAdapter(adapter, pairedServer(captured.scopedConfig));
  return await captured.registry.hold(async () => {
    // If the original checkout still exists, do not reuse its old local snapshot.
    const verifyLocal = () => {
      try { lstatSync(config.local.worktree); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
      assertOperation(captured.run, config.local.worktree, captured.snapshot);
    };
    verifyLocal();
    const directory = createRemoteCleanupDirectory();
    try {
      const evidence = await readRemoteEvidence(
        adapter,
        config,
        captured.remoteName,
        captured.commonCommit,
        captured.syncTree,
        {
          cwd: directory,
          timeoutMs: options.timeoutMs,
          ...(options.signal ? { signal: options.signal } : {}),
        },
      );
      const assessment = classifyDrift({ baseline: captured.baseline, local: captured.local, remote: evidence });
      const gate = gateAssessment(assessment);
      if (gate.state !== "ready") throw new Error(`${gate.state}: ${describeDrift(assessment)}`);
      verifyLocal();
      options.signal?.throwIfAborted();
      // The combined flow saves approved local evidence here, after checking the
      // original snapshot and before dispatch. The record can be in the main
      // checkout root, so this intentional write can change its directory metadata.
      options.beforeRemove?.();
      options.signal?.throwIfAborted();
      try {
        const reply = await removalExchange(
          adapter,
          removalRequest("remove-apply", config, captured.remoteName, preview.snapshot),
          directory,
          options,
        );
        validateRemovalReply(reply, config, captured.remoteName, "remove-apply", preview);
        const result = { state: "removed" } as const;
        verifiedRemovals.set(result, {
          preview,
          config: serializeConfig(config),
          remoteName: captured.remoteName,
        });
        return result;
      } catch (error) {
        return { state: "unknown", diagnostic: error instanceof Error ? error.message : String(error) };
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
