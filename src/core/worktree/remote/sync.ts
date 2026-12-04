import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import * as nodePath from "node:path";
import { fileURLToPath } from "node:url";
import type { Confirmation } from "../platform/contracts.js";
import type { RunLocalCommand } from "../platform/contracts.js";
import {
  previewConfig,
  resolveRemoteName,
  readConfigSnapshot,
  saveConfig,
  serializeConfig,
  syncedConfigDigest,
  type ConfigWritePreview,
  type RemoteMachine,
  type WorktreeConfig,
} from "../local/config.js";
import { verifiedIgnoredResources } from "../local/provision.js";
import type { PythonTrust } from "../local/python-trust.js";
import { assertOperation, operationSnapshot, type OperationSnapshot } from "../local/snapshot.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import { gitText, runGit } from "../repository/git.js";
import { readWorktreeIdentity } from "../repository/identity.js";
import { adapterIdentity, type AdapterIdentity } from "./adapter.js";
import { validateResourceBudget, type ResourceBudget } from "./budget.js";
import type { DriftAssessment } from "./drift.js";
import { describeDrift, readRemoteDrift, syncTreeProof } from "./evidence.js";
import {
  PROTOCOL_OUTPUT_BYTES,
  gitFailureDetail,
  observeRemoteState,
  remotePath,
  remoteStateRequest,
  validateObservationReply,
  validateSyncRequest,
  type GitObservation,
  type RemoteConfigIdentity,
  type RemoteWriteRequest,
  type SyncTree,
} from "./protocol.js";
import { runAdapterProcess } from "./process.js";
import { assertEnrolledAdapter, enrolledSshPin } from "./server-trust.js";
import { checkRemoteResources, rootCommit } from "./resources.js";

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const MAX_ARTIFACT_ENTRIES = 10_000;
const CACHE_NAMES = new Set([".pytest_cache", ".ruff_cache", "__pycache__"]);
/** Files that are ordinary local runtime residue rather than uncommitted work. */
const LOCAL_ARTIFACT_ROOT = ".openspec-runtime";

export type RemoteSyncStage =
  | "not-executed"
  | "transfer-unknown"
  | "transferred"
  | "checkout-unknown"
  | "head-observed"
  | "head-verified"
  | "remote-write-unknown"
  | "remote-written-local-not-saved"
  | "config-verified";

export interface RemoteSyncResult {
  readonly stage: RemoteSyncStage;
  readonly state: "blocked" | "unknown" | "incomplete";
  readonly diagnostic: string;
  /** Present when a remote baseline was compared; confirmed drift and unknown stay distinct. */
  readonly drift?: DriftAssessment;
  readonly ownership?: RemoteOwnership;
}

declare const remoteOwnershipBrand: unique symbol;

/** Proof that this host created or verified the current detached remote target. */
export type RemoteOwnership = { readonly [remoteOwnershipBrand]: true };

declare const remoteSyncTrustBrand: unique symbol;

/** Opaque proof that this exact plan and adapter were shown for confirmation. */
export type RemoteSyncTrust = { readonly [remoteSyncTrustBrand]: true };

interface OwnedTarget {
  readonly main: string;
  readonly commonDir: string;
  readonly target: string;
  readonly repository: string;
  readonly task: string;
  readonly head: string;
  readonly refHead: string;
}

interface SyncTrustRecord {
  readonly plan: string;
  readonly adapter: AdapterIdentity;
}

export interface RemoteRecoveryPlan {
  readonly source: RemoteSyncPlan;
  readonly candidate: WorktreeConfig;
  readonly recoverSha: string;
  readonly operation: "restore-configuration-only";
}

export interface RemoteSyncPlan {
  readonly config: WorktreeConfig;
  readonly candidate: WorktreeConfig;
  /** The exact named remote selected for this sync. */
  readonly remoteName: string;
  /** The confirmed baseline, or `null` before the first sync. */
  readonly expected: { readonly commit: string; readonly configDigest: string } | null;
  readonly sha: string;
  readonly commonCommit: string;
  readonly remoteUrl: string;
  readonly target: string;
  readonly snapshot: OperationSnapshot;
}

const trusts = new WeakMap<RemoteSyncTrust, SyncTrustRecord>();
const recoveryPlans = new WeakMap<RemoteRecoveryPlan, string>();
const owned = new WeakMap<RemoteOwnership, OwnedTarget>();

function fullSha(value: string): boolean {
  return FULL_SHA.test(value);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function inside(candidate: string, parent: string): boolean {
  return candidate === parent || candidate.startsWith(`${parent}${nodePath.sep}`);
}

function overlap(left: string, right: string): boolean {
  return left === right || left.startsWith(right + nodePath.sep) || right.startsWith(left + nodePath.sep);
}

/**
 * Describe one ignored path as benign local residue. Links (including a linked
 * ancestor) are never counted, and only declared local paths, cache directories or
 * the fixed artifact root qualify.
 */
function localArtifact(config: WorktreeConfig, relative: string, budget: { entries: number }): boolean {
  const parts = relative.split("/");
  const declared = config.paths.some(
    rule => rule.mode === "local" && (relative === rule.path || relative.startsWith(`${rule.path}/`)),
  );
  if (!declared && parts[0] !== LOCAL_ARTIFACT_ROOT && !parts.some(part => CACHE_NAMES.has(part))) return false;
  const root = config.local.worktree;
  let current = root;
  for (const part of parts) {
    current = nodePath.join(current, part);
    if (lstatSync(current).isSymbolicLink()) return false;
  }
  const ordinary = (file: string): boolean => {
    budget.entries += 1;
    if (budget.entries > MAX_ARTIFACT_ENTRIES) throw new Error("local worktree residue is too large to verify");
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) return false;
    if (stat.isDirectory()) return readdirSync(file).every(name => ordinary(nodePath.join(file, name)));
    return stat.isFile();
  };
  return ordinary(nodePath.join(root, relative));
}

function ignoredEntries(
  config: WorktreeConfig,
  relative: string,
  allowed: ReadonlySet<string>,
  budget: { entries: number },
): void {
  const absolute = nodePath.join(config.local.worktree, relative);
  const stat = lstatSync(absolute);
  if (allowed.has(relative) || localArtifact(config, relative, budget)) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`local worktree is dirty: ${relative}`);
  const children = readdirSync(absolute);
  if (!children.length) throw new Error(`local worktree is dirty: ${relative}`);
  for (const child of children) ignoredEntries(config, `${relative}/${child}`, allowed, budget);
}

/** Refuse any tracked change, untracked file or unrecognized ignored path. */
function assertLocalWorktreeClean(run: RunLocalCommand, config: WorktreeConfig, allowed: readonly string[]): void {
  const status = runGit(run, config.local.worktree, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignored=matching",
  ]);
  if (status.code !== 0) throw new Error("local worktree status is unavailable");
  const allowedPaths = new Set(allowed);
  const records = status.stdout.split("\0");
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    const code = record.slice(0, 2);
    const path = record.slice(3);
    // A rename record carries the previous path in the following NUL field.
    if (/[RC]/u.test(code)) index += 1;
    if (code !== "!!") throw new Error("local worktree is dirty");
    if (!path) continue;
    ignoredEntries(config, path.replace(/\/$/u, ""), allowedPaths, { entries: 0 });
  }
}

function remoteConfigIdentity(config: WorktreeConfig, remoteName: string): RemoteConfigIdentity {
  const name = resolveRemoteName(config, remoteName);
  if (name !== remoteName) throw new Error("remote configuration identity changed");
  const remote = config.remotes![name];
  return {
    version: 2,
    repository: config.repository,
    task: config.task,
    branch: config.branch,
    local: config.local,
    remote: {
      host: remote.host,
      worktree: remote.worktree,
      mainCheckout: remote.mainCheckout,
      mainPython: remote.mainPython,
      python: remote.python,
      gitRemote: remote.gitRemote,
      syncedCommit: remote.syncedCommit,
    },
  };
}

/** Accept only the two documented Git destinations: the registered SSH URL or a local file URL. */
function assertRemoteUrl(remoteUrl: string, remote: RemoteMachine): void {
  if (remoteUrl.startsWith("file://")) {
    let path: string;
    try {
      path = fileURLToPath(remoteUrl);
    } catch (error) {
      throw new Error("unsupported Git destination", { cause: error });
    }
    if (canonicalOrResolved(path) !== canonicalOrResolved(remote.mainCheckout)) {
      throw new Error("Git destination does not match the paired main checkout");
    }
    return;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(remote.host)) throw new Error("invalid SSH alias");
  if (remoteUrl !== `ssh://${remote.host}${remote.mainCheckout}`) throw new Error("unsupported SSH Git URL");
}

function canonicalOrResolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return nodePath.resolve(path);
    throw error;
  }
}

function assertTargetIdentity(config: WorktreeConfig, remoteName: string): string {
  const name = resolveRemoteName(config, remoteName);
  if (name !== remoteName) throw new Error("remote target changed");
  const remote = config.remotes![name];
  const target = remote.worktree;
  if (!remotePath(target)) throw new Error("invalid remote target");
  if (
    nodePath.posix.basename(target) !== config.task ||
    nodePath.posix.basename(nodePath.posix.dirname(target)) !== config.repository
  ) {
    throw new Error("remote target does not match repository and task");
  }
  if (overlap(target, remote.mainCheckout)) throw new Error("remote target overlaps the main checkout");
  return target;
}


/**
 * Build the sync plan from the accepted local configuration. This reads and binds
 * the real local snapshot, verified resources and Git identity; nothing is written
 * and no remote connection is opened.
 */
export function previewRemoteSync(
  run: RunLocalCommand,
  cwd: string,
  options: { readonly commonCommit: string; readonly pythonTrust?: PythonTrust; readonly remote?: string },
): RemoteSyncPlan {
  assertWorktreePlatformCapability("remote-guarded-execution");
  if (!fullSha(options.commonCommit)) throw new Error("full common commit required");
  const before = operationSnapshot(run, cwd);
  const config = before.config;
  const remoteName = resolveRemoteName(config, options.remote);
  if (remoteName === undefined) throw new Error("remote is unconfigured");
  const remote = config.remotes![remoteName];
  const verified = verifiedIgnoredResources(run, config, options.pythonTrust);
  const extra = verified.environmentPrefix ? [verified.environmentPrefix] : [];
  const state = operationSnapshot(run, cwd, extra);
  assertOperation(run, cwd, before.snapshot);
  assertLocalWorktreeClean(run, config, verified.paths);
  assertOperation(run, cwd, state.snapshot);

  const identity = readWorktreeIdentity(run, cwd, config.repository, config.task);
  if (runGit(run, cwd, ["merge-base", "--is-ancestor", options.commonCommit, identity.sha]).code !== 0) {
    throw new Error("common commit is not an ancestor of the worktree commit");
  }
  const target = assertTargetIdentity(config, remoteName);
  const remoteUrl = gitText(run, cwd, ["remote", "get-url", "--push", remote.gitRemote]);
  assertRemoteUrl(remoteUrl, remote);

  const candidate: WorktreeConfig = {
    ...config,
    revision: config.revision + 1,
    remotes: { ...config.remotes, [remoteName]: { ...remote, syncedCommit: identity.sha, syncedConfigDigest: null } },
  };
  const candidateWithDigest: WorktreeConfig = {
    ...candidate,
    remotes: {
      ...candidate.remotes,
      [remoteName]: { ...candidate.remotes![remoteName], syncedConfigDigest: syncedConfigDigest(candidate) },
    },
  };
  const expected =
    remote.syncedCommit === null ? null : { commit: remote.syncedCommit, configDigest: remote.syncedConfigDigest ?? "" };
  return {
    config,
    candidate: candidateWithDigest,
    remoteName,
    expected,
    sha: identity.sha,
    commonCommit: options.commonCommit,
    remoteUrl,
    target,
    snapshot: state.snapshot,
  };
}

function planSignature(plan: RemoteSyncPlan): string {
  return JSON.stringify(plan);
}

function assertPlanResolved(
  run: RunLocalCommand,
  cwd: string,
  plan: RemoteSyncPlan,
  pythonTrust?: PythonTrust,
): void {
  const current = previewRemoteSync(run, cwd, {
    commonCommit: plan.commonCommit,
    ...(pythonTrust ? { pythonTrust } : {}),
    remote: plan.remoteName,
  });
  if (planSignature(current) !== planSignature(plan)) throw new Error("local sync plan changed");
}

/**
 * Confirm one plan for this exact adapter identity. The plan is rebuilt from the
 * current local state first, so a change between preview and approval refuses.
 */
export function confirmRemoteSync(
  run: RunLocalCommand,
  cwd: string,
  plan: RemoteSyncPlan,
  adapter: AdapterIdentity,
  confirmation: Confirmation,
  pythonTrust?: PythonTrust,
): RemoteSyncTrust {
  assertWorktreePlatformCapability("remote-guarded-execution");
  if (confirmation !== "approved") throw new Error("remote synchronization not confirmed");
  assertPlanResolved(run, cwd, plan, pythonTrust);
  const current = adapterIdentity(adapter.path);
  if (current.digest !== adapter.digest) throw new Error("adapter changed");
  const token = {} as RemoteSyncTrust;
  trusts.set(token, { plan: planSignature(plan), adapter });
  return token;
}

function assertSyncTrust(
  run: RunLocalCommand,
  cwd: string,
  plan: RemoteSyncPlan,
  trust: RemoteSyncTrust,
  pythonTrust?: PythonTrust,
): AdapterIdentity {
  const record = trusts.get(trust);
  if (!record || record.plan !== planSignature(plan)) throw new Error("remote sync trust missing or stale");
  const current = adapterIdentity(record.adapter.path);
  if (current.path !== record.adapter.path || current.digest !== record.adapter.digest) {
    throw new Error("adapter changed");
  }
  assertPlanResolved(run, cwd, plan, pythonTrust);
  return record.adapter;
}

/** One bounded Git transport with a fixed SSH command line and no inherited overrides. */
async function transportGit(cwd: string, argv: readonly string[], timeoutMs: number, adapter: AdapterIdentity, target: { alias: string; root: string }, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error("Git transport cancelled; state unknown");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GIT_SSH;
  delete env.GIT_SSH_COMMAND;
  delete env.GIT_CONFIG_COUNT;
  delete env.GIT_CONFIG_PARAMETERS;
  env.GIT_SSH_VARIANT = "ssh";
  env.GIT_TERMINAL_PROMPT = "0";
  const pin = enrolledSshPin(adapter, target);
  // Git invokes core.sshCommand via a shell; quote each fixed pin argument literally.
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const ssh = ["ssh", ...pin.options].map(quote).join(" ");
  try { return await new Promise<string>((resolve, reject) => {
    const child = spawn(
      "git",
      ["-c", `core.sshCommand=${ssh}`, "-c", "protocol.allow=never", "-c", "protocol.ssh.allow=always", "-c", "protocol.file.allow=always", ...argv],
      { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true },
    );
    let output = "";
    let size = 0;
    let reason = "";
    const stop = (why: string): void => {
      if (reason) return;
      reason = why;
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") reason = "Git transport termination failed";
      }
    };
    const timer = setTimeout(() => stop("Git transport timeout; state unknown"), timeoutMs);
    const abort = (): void => stop("Git transport cancelled; state unknown");
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > PROTOCOL_OUTPUT_BYTES) stop("Git transport output exceeded limit");
      else output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > PROTOCOL_OUTPUT_BYTES) stop("Git transport output exceeded limit");
    });
    child.on("error", () => {
      reason = "Git transport not started";
    });
    child.on("close", code => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (reason || code !== 0) reject(new Error(reason || "Git transport failed; state unknown"));
      else resolve(output.trimEnd());
    });
  }); } finally { pin.cleanup(); }
}

function syncRequest(
  plan: RemoteSyncPlan,
  action: RemoteWriteRequest["action"],
  observedHead: string | null,
  options: { readonly syncTree?: SyncTree; readonly requireTargetObject?: true } = {},
): RemoteWriteRequest {
  const base = {
    version: 1 as const,
    action,
    remote: plan.remoteName,
    main: plan.config.remotes![plan.remoteName].mainCheckout,
    target: plan.target,
    sha: plan.sha,
    commonCommit: plan.commonCommit,
    expectedHead: observedHead,
    // A continuing write must still match the old baseline; the verification compares the new bytes.
    expectedDigest:
      action === "config-verify"
        ? (plan.candidate.remotes![plan.remoteName].syncedConfigDigest ?? null)
        : plan.expected?.configDigest || null,
    repository: plan.config.repository,
    task: plan.config.task,
    ...(options.syncTree ? { syncTree: options.syncTree } : {}),
    ...(options.requireTargetObject ? { requireTargetObject: true as const } : {}),
  };
  if (action === "checkout") {
    const request: RemoteWriteRequest = {
      ...base,
      ...(plan.expected === null
        ? {}
        : { expectedConfig: remoteConfigIdentity(plan.config, plan.remoteName) }),
    };
    validateSyncRequest(request);
    return request;
  }
  const request: RemoteWriteRequest = {
    ...base,
    candidate: plan.candidate,
    expectedConfig: remoteConfigIdentity(
      action === "config-verify" ? plan.candidate : plan.config,
      plan.remoteName,
    ),
  };
  validateSyncRequest(request);
  return request;
}

async function syncProtocol(
  adapter: AdapterIdentity,
  request: RemoteWriteRequest,
  options: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
    readonly assertCurrent?: () => void;
  },
): Promise<GitObservation> {
  validateSyncRequest(request);
  const reply = await runAdapterProcess(adapter, ["git-protocol-v1"], Buffer.from(JSON.stringify(request)).toString("base64"), {
    label: `adapter protocol failed (${request.action})`,
    cwd: options.cwd,
    timeoutMs: options.timeoutMs,
    maxOutputBytes: PROTOCOL_OUTPUT_BYTES,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}),
    failureDetail: gitFailureDetail,
  });
  let value: unknown;
  try {
    value = JSON.parse(reply.stdout);
  } catch {
    throw new Error("invalid adapter protocol response: invalid JSON");
  }
  return validateObservationReply(request, value);
}

/** Plan the historical CLI-only, explicitly requested recovery; never adopt an existing pairing. */
export function previewRemoteRecovery(
  run: RunLocalCommand, cwd: string, source: RemoteSyncPlan, recoverSha: string, pythonTrust?: PythonTrust,
): RemoteRecoveryPlan {
  assertWorktreePlatformCapability("remote-guarded-execution");
  assertPlanResolved(run, cwd, source, pythonTrust);
  if (
    !fullSha(recoverSha) ||
    source.expected !== null ||
    source.config.remotes![source.remoteName].syncedConfigDigest
  ) {
    throw new Error("Recovery requires an unsynchronized pairing and an explicit full commit ID");
  }
  if (runGit(run, cwd, ["merge-base", "--is-ancestor", recoverSha, source.sha]).code !== 0) {
    throw new Error("Recovery commit is not an ancestor of the local worktree commit");
  }
  const remoteName = source.remoteName;
  const draft: WorktreeConfig = {
    ...source.candidate,
    remotes: {
      ...source.candidate.remotes,
      [remoteName]: { ...source.candidate.remotes![remoteName], syncedCommit: recoverSha, syncedConfigDigest: null },
    },
  };
  const candidate: WorktreeConfig = {
    ...draft,
    remotes: {
      ...draft.remotes,
      [remoteName]: { ...draft.remotes![remoteName], syncedConfigDigest: syncedConfigDigest(draft) },
    },
  };
  const plan: RemoteRecoveryPlan = { source, candidate, recoverSha, operation: "restore-configuration-only" };
  recoveryPlans.set(plan, JSON.stringify(plan));
  return plan;
}

function acquireSyncLock(commonDir: string, host: string, target: string): { path: string; owner: string } {
  const key = createHash("sha256").update(JSON.stringify([host, target])).digest("hex");
  const path = nodePath.join(commonDir, `worktree-sync-${key}.lock`);
  const owner = randomUUID();
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`sync lock is held: ${nodePath.basename(path)}`, { cause: error });
    }
    throw error;
  }
  try {
    writeFileSync(fd, owner);
  } finally {
    closeSync(fd);
  }
  return { path, owner };
}

function releaseSyncLock(lock: { path: string; owner: string }): string | undefined {
  try {
    if (readFileSync(lock.path, "utf8") !== lock.owner) return "sync lock ownership changed; retained";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "sync lock is missing; state unknown";
    return "sync lock could not be read; retained";
  }
  unlinkSync(lock.path);
  return undefined;
}

function outcome(
  stage: RemoteSyncStage,
  state: RemoteSyncResult["state"],
  diagnostic: string,
  extra: { readonly drift?: DriftAssessment; readonly ownership?: RemoteOwnership } = {},
): RemoteSyncResult {
  return {
    stage,
    state,
    diagnostic,
    ...(extra.drift ? { drift: extra.drift } : {}),
    ...(extra.ownership ? { ownership: extra.ownership } : {}),
  };
}

/**
 * Execute the confirmed sync. The remote must match the confirmed baseline before
 * any write; a first sync is only allowed when the authenticated observation shows
 * the target absent. Every write is re-observed, and a failure never reports success.
 */
export async function applyRemoteSync(
  run: RunLocalCommand,
  cwd: string,
  plan: RemoteSyncPlan,
  trust: RemoteSyncTrust,
  options: {
    readonly budget: ResourceBudget;
    readonly pythonTrust?: PythonTrust;
    readonly ownership?: RemoteOwnership;
    readonly signal?: AbortSignal;
    readonly assertServer?: () => void;
  },
): Promise<RemoteSyncResult> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  const budget = validateResourceBudget(options.budget);
  const signal = options.signal;
  let stage: RemoteSyncStage = "not-executed";
  if (signal?.aborted) return outcome(stage, "unknown", "cancelled before execution");
  let adapter: AdapterIdentity;
  try {
    adapter = assertSyncTrust(run, cwd, plan, trust, options.pythonTrust);
  } catch (error) {
    return outcome(stage, "blocked", message(error));
  }
  const remote = plan.config.remotes![plan.remoteName];
  const serverRoot = nodePath.posix.dirname(nodePath.posix.dirname(remote.worktree));
  const targetServer = { alias: remote.host, root: serverRoot };
  try { assertEnrolledAdapter(adapter, targetServer); }
  catch (error) { return outcome(stage, "blocked", message(error)); }
  const assertCurrent = () => {
    assertOperation(run, cwd, plan.snapshot);
    if (signal?.aborted) throw new Error("cancelled; remote state unknown");
  };
  const previous = options.ownership ? owned.get(options.ownership) : undefined;
  const ref = `refs/worktree-lifecycle/${plan.config.repository}/${plan.config.task}`;
  const syncTree = plan.expected === null ? undefined : syncTreeProof(run, cwd, plan.sha);

  let lock: { path: string; owner: string };
  try {
    const identity = readWorktreeIdentity(run, cwd, plan.config.repository, plan.config.task);
    lock = acquireSyncLock(identity.commonDir, remote.host, plan.target);
  } catch (error) {
    return outcome(stage, "blocked", message(error));
  }

  const assertServer = options.assertServer;
  const readState = async (requireTargetObject = false) =>
    await readRemoteDrift(
      run,
      cwd,
      plan.config,
      {
        sha: plan.sha,
        commonCommit: plan.commonCommit,
        ...(syncTree ? { syncTree } : {}),
        ...(requireTargetObject ? { requireTargetObject: true as const } : {}),
      },
      adapter,
      {
        cwd,
        timeoutMs: budget.timeoutMs,
        ...(signal ? { signal } : {}),
        assertCurrent,
        remote: plan.remoteName,
        ...(assertServer ? { assertServer } : {}),
      },
    );

  const execute = async (): Promise<RemoteSyncResult> => {
    try {
      let reading;
      try {
        reading = await readState();
      } catch (error) {
        return outcome(stage, "unknown", `remote state unavailable: ${message(error)}`);
      }
      const drift = reading.assessment;
      if (plan.expected === null) {
        const observation = reading.state.observation;
        if (observation.head !== null || observation.registered || observation.detached || reading.state.configDigest !== null) {
          return outcome(stage, "blocked", "existing remote target has no confirmed sync baseline; refusing to adopt it", {
            drift,
          });
        }
      } else if (drift.block) {
        return outcome(stage, drift.state === "remote-drift" ? "blocked" : "unknown", describeDrift(drift), { drift });
      }
      if (previous) {
        const observation = reading.state.observation;
        if (
          previous.main !== observation.main ||
          previous.commonDir !== observation.commonDir ||
          previous.target !== observation.target ||
          previous.repository !== plan.config.repository ||
          previous.task !== plan.config.task ||
          previous.head !== observation.head
        ) {
          return outcome(stage, "blocked", "owned remote target changed", { drift });
        }
      } else if (reading.state.observation.head !== null && !reading.state.observation.detached) {
        return outcome(stage, "blocked", "existing remote target is not owned", { drift });
      }

      const capacity = await checkRemoteResources(adapter, plan.candidate, budget, {
        cwd,
        ...(signal ? { signal } : {}),
        assertCurrent,
        remote: plan.remoteName,
      });
      if (capacity.state !== "ready") {
        return outcome(stage, capacity.state === "blocked" ? "blocked" : "unknown", capacity.diagnostic, { drift });
      }

      const priorRef = previous?.refHead ?? plan.expected?.commit ?? null;
      let observedRef: string;
      try {
        observedRef = await transportGit(
          plan.config.local.worktree,
          ["ls-remote", "--refs", "--", plan.remoteUrl, ref],
          budget.timeoutMs,
          adapter, targetServer, signal,
        );
      } catch (error) {
        return outcome(stage, "unknown", message(error), { drift });
      }
      if (observedRef !== (priorRef ? `${priorRef}\t${ref}` : "")) {
        return outcome(stage, "blocked", "remote task ref already exists or changed", { drift });
      }
      assertCurrent();
      assertServer?.();
      stage = "transfer-unknown";
      await transportGit(
        plan.config.local.worktree,
        ["push", `--force-with-lease=${ref}:${priorRef ?? ""}`, "--", plan.remoteUrl, `${plan.sha}:${ref}`],
        budget.timeoutMs,
        adapter, targetServer, signal,
      );
      stage = "transferred";

      let afterTransfer;
      try {
        afterTransfer = await readState();
      } catch (error) {
        return outcome(stage, "unknown", `Git transfer completed; remote state unavailable: ${message(error)}`, { drift });
      }
      if (JSON.stringify(afterTransfer.state.observation) !== JSON.stringify(reading.state.observation)) {
        return outcome(stage, "incomplete", "Git transfer completed; remote state changed before checkout", { drift });
      }

      stage = "checkout-unknown";
      let checked: GitObservation;
      try {
        checked = await syncProtocol(
          adapter,
          syncRequest(plan, "checkout", reading.state.observation.head, {
            ...(syncTree ? { syncTree } : {}),
            requireTargetObject: true,
          }),
          { cwd, timeoutMs: budget.timeoutMs, ...(signal ? { signal } : {}), assertCurrent },
        );
        if (
          checked.main !== reading.state.observation.main ||
          checked.commonDir !== reading.state.observation.commonDir ||
          checked.target !== reading.state.observation.target ||
          checked.head !== plan.sha ||
          !checked.clean ||
          !checked.detached ||
          !checked.registered
        ) {
          throw new Error("remote checkout verification failed");
        }
      } catch (error) {
        const diagnostic = `checkout failed: ${message(error)}; expected HEAD=${plan.sha}`;
        if (signal?.aborted) return outcome(stage, "unknown", `${diagnostic}; observation cancelled`, { drift });
        try {
          const observed = await readState(true);
          const disposition =
            observed.state.observation.head === null
              ? "missing"
              : observed.state.observation.head === plan.sha
                ? "target"
                : observed.state.observation.head === reading.state.observation.head
                  ? "previous"
                  : "other";
          return outcome(
            "head-observed",
            "incomplete",
            [
              `${diagnostic}; read-only observation: ${disposition} HEAD=${observed.state.observation.head}, ` +
                `registered=${observed.state.observation.registered}, detached=${observed.state.observation.detached}, ` +
                `clean=${observed.state.observation.clean}; configuration not written`,
            ].join("\n"),
            { drift },
          );
        } catch (observationError) {
          return outcome(stage, "unknown", `${diagnostic}; read-only observation failed: ${message(observationError)}`, {
            drift,
          });
        }
      }
      stage = "head-observed";

      const postCheckout = await checkRemoteResources(adapter, plan.candidate, budget, {
        cwd,
        ...(signal ? { signal } : {}),
        assertCurrent,
        remote: plan.remoteName,
      });
      if (postCheckout.state !== "ready") {
        return outcome(stage, postCheckout.state === "blocked" ? "blocked" : "unknown", postCheckout.diagnostic, { drift });
      }
      const verified = await readState(true);
      if (JSON.stringify(verified.state.observation) !== JSON.stringify(checked)) {
        return outcome(stage, "unknown", "remote state changed after checkout", { drift });
      }
      stage = "head-verified";

      let localPreview: ConfigWritePreview;
      try {
        assertPlanResolved(run, cwd, plan, options.pythonTrust);
        localPreview = previewConfig(run, cwd, plan.candidate);
      } catch (error) {
        return outcome(stage, "incomplete", `remote checkout verified; local configuration not written: ${message(error)}`, {
          drift,
        });
      }

      stage = "remote-write-unknown";
      await syncProtocol(adapter, syncRequest(plan, "config-write", plan.expected?.commit ?? null, syncTree ? { syncTree, requireTargetObject: true } : { requireTargetObject: true }), {
        cwd,
        timeoutMs: budget.timeoutMs,
        ...(signal ? { signal } : {}),
        assertCurrent,
      });
      stage = "remote-written-local-not-saved";
      assertCurrent();
      assertServer?.();
      await syncProtocol(
        adapter,
        syncRequest(plan, "config-verify", checked.head, syncTree ? { syncTree, requireTargetObject: true } : { requireTargetObject: true }),
        { cwd, timeoutMs: budget.timeoutMs, ...(signal ? { signal } : {}), assertCurrent },
      );
      saveConfig(run, cwd, localPreview, "approved");
      const saved = readConfigSnapshot(readWorktreeIdentity(run, cwd, plan.config.repository, plan.config.task).worktree);
      if (!saved.config || serializeConfig(saved.config) !== serializeConfig(plan.candidate)) {
        return outcome(stage, "unknown", "remote configuration verified; local readback mismatch", { drift });
      }
      stage = "config-verified";
      const ownership = {} as RemoteOwnership;
      owned.set(ownership, {
        main: checked.main,
        commonDir: checked.commonDir,
        target: checked.target,
        repository: plan.config.repository,
        task: plan.config.task,
        head: plan.sha,
        refHead: plan.sha,
      });
      return outcome(stage, "incomplete", "configuration copy verified; remote resources remain unverified", {
        drift,
        ownership,
      });
    } catch (error) {
      return outcome(stage, "unknown", message(error));
    }
  };
  const result = await execute();
  const release = releaseSyncLock(lock);
  return release ? outcome(result.stage, "unknown", `${result.diagnostic}; ${release}`) : result;
}

/** Recover configuration only, after explicit confirmation of an interrupted first sync. */
export async function applyRemoteRecovery(
  run: RunLocalCommand,
  cwd: string,
  plan: RemoteRecoveryPlan,
  adapter: AdapterIdentity,
  confirmation: Confirmation,
  options: { readonly budget: ResourceBudget; readonly pythonTrust?: PythonTrust; readonly signal?: AbortSignal },
): Promise<RemoteSyncResult> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  let stage: RemoteSyncStage = "not-executed";
  if (confirmation !== "approved" || recoveryPlans.get(plan) !== JSON.stringify(plan)) {
    return outcome(stage, "blocked", "Remote recovery preview missing, changed or not confirmed");
  }
  recoveryPlans.delete(plan);
  const source = plan.source;
  const remote = source.config.remotes![source.remoteName];
  const targetServer = { alias: remote.host, root: nodePath.posix.dirname(nodePath.posix.dirname(remote.worktree)) };
  const budget = validateResourceBudget(options.budget);
  const signal = options.signal;
  const assertCurrent = () => {
    signal?.throwIfAborted();
    assertOperation(run, cwd, source.snapshot);
  };
  let lock: ReturnType<typeof acquireSyncLock>;
  try {
    assertEnrolledAdapter(adapter, targetServer);
    assertCurrent();
    assertPlanResolved(run, cwd, source, options.pythonTrust);
    const id = readWorktreeIdentity(run, cwd, source.config.repository, source.config.task);
    lock = acquireSyncLock(id.commonDir, remote.host, source.target);
  } catch (error) { return outcome(stage, "blocked", message(error)); }

  const exchange = { cwd, timeoutMs: budget.timeoutMs, ...(signal ? { signal } : {}), assertCurrent };
  const recoverySource: RemoteSyncPlan = { ...source, candidate: plan.candidate, sha: plan.recoverSha };
  const ref = `refs/worktree-lifecycle/${source.config.repository}/${source.config.task}`;
  const observe = async () => {
    const state = await observeRemoteState(adapter, remoteStateRequest(source.config, {
      sha: plan.recoverSha, commonCommit: source.commonCommit, requireTargetObject: true,
    }, source.remoteName), exchange);
    const remoteHead = state.observation;
    if (state.configDigest !== null || remoteHead.head !== plan.recoverSha ||
        !remoteHead.clean || !remoteHead.registered || !remoteHead.detached) {
      return null;
    }
    const actual = await transportGit(source.config.local.worktree,
      ["ls-remote", "--refs", "--", source.remoteUrl, ref], budget.timeoutMs, adapter, targetServer, signal);
    return actual === `${plan.recoverSha}\t${ref}` ? state : null;
  };
  const execute = async (): Promise<RemoteSyncResult> => {
    const first = await observe();
    if (!first) return outcome(stage, "blocked", "Recovery requires a clean detached checkout, no configuration and the exact task ref");
    const capacity = await checkRemoteResources(adapter, plan.candidate, budget, exchange);
    if (capacity.state !== "ready") return outcome(stage, capacity.state === "blocked" ? "blocked" : "unknown", capacity.diagnostic);
    const localPreview = previewConfig(run, cwd, plan.candidate);
    if (JSON.stringify(await observe()) !== JSON.stringify(first)) return outcome(stage, "blocked", "Remote recovery state changed");
    assertCurrent();
    stage = "remote-write-unknown";
    await syncProtocol(adapter, syncRequest(recoverySource, "config-write", null, { requireTargetObject: true }), exchange);
    stage = "remote-written-local-not-saved";
    await syncProtocol(adapter, syncRequest(recoverySource, "config-verify", plan.recoverSha, { requireTargetObject: true }), exchange);
    assertCurrent();
    saveConfig(run, cwd, localPreview, "approved");
    const saved = readConfigSnapshot(source.config.local.worktree).config;
    if (!saved || serializeConfig(saved) !== serializeConfig(plan.candidate)) {
      return outcome(stage, "unknown", "Remote configuration verified; local recovery readback mismatch");
    }
    return outcome("config-verified", "incomplete", "Recovery configuration verified; remote resources remain unverified");
  };
  let result: RemoteSyncResult;
  try { result = await execute(); }
  catch (error) { result = outcome(stage, "unknown", message(error)); }
  const release = releaseSyncLock(lock);
  return release ? outcome(result.stage, "unknown", `${result.diagnostic}; ${release}`) : result;
}
