import * as nodePath from "node:path";
import { adapterIdentity, type AdapterIdentity } from "./adapter.js";
import { assertEnrolledAdapter } from "./server-trust.js";
import { runAdapterProcess, type AdapterProcessOptions } from "./process.js";
import { resolveRemoteName, validateConfig, syncedConfigDigest, type WorktreeConfig } from "../local/config.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";

export const STATUS_REASONS = [
  "unverified-target-tree",
  "target-path-conflict",
  "invalid-cache-entry",
  "invalid-output-link",
  "unsafe-link",
  "test-directory-not-empty",
  "unknown-ignored-entry",
] as const;

export type StatusReason = (typeof STATUS_REASONS)[number];

const STATUS_REASON_TEXT: Record<StatusReason, string> = {
  "unverified-target-tree": "could not verify the complete target tree; residue is not eligible for retention",
  "target-path-conflict": "would conflict with a path in the target commit",
  "invalid-cache-entry": "not an ordinary Python bytecode entry or cache directory",
  "invalid-output-link": "does not match the verified task-output link",
  "unsafe-link": "symbolic link is not eligible for retention",
  "test-directory-not-empty": "not an empty ordinary test directory",
  "unknown-ignored-entry": "ignored entry is not recognized as safe residue",
};

const STATUS_LIMIT = 20;
const STATUS_PATH_LIMIT = 256;
/** Fixed bound for every adapter reply that carries a bounded Git observation. */
export const PROTOCOL_OUTPUT_BYTES = 65_536;
const PROTOCOL_REQUEST_BYTES = 65_536;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
export type GitRequestAction = "observe" | "state" | "checkout" | "config-write" | "config-verify";

/** Explicit routing context when the adapter does not run inside a Git worktree. */
export interface TransportContext {
  readonly host: string;
}

export interface GitStatusEntry {
  /** `null` marks an empty directory discovered outside Git's own status output. */
  readonly code: string | null;
  readonly path: string;
  readonly reason?: StatusReason;
}

export interface GitStatus {
  readonly entries: readonly GitStatusEntry[];
  readonly truncated: boolean;
  readonly total?: number;
  readonly tracked?: number;
  readonly untracked?: number;
  readonly ignored?: number;
  readonly checked?: number;
}

export type GitStatusSummary = GitStatus & {
  readonly total: number;
  readonly tracked: number;
  readonly untracked: number;
  readonly ignored: number;
};

export interface GitObservation {
  readonly main: string;
  readonly commonDir: string;
  readonly target: string;
  readonly head: string | null;
  readonly clean: boolean;
  readonly registered: boolean;
  readonly detached: boolean;
  readonly status?: GitStatus;
}

/** Read-only observation of one remote checkout; the only request `observeGit` sends. */
export interface ObserveRequest {
  readonly version: 1;
  readonly action: "observe";
  /** Configured remote name selected for this exchange, when one was named. */
  readonly remote?: string;
  /** Explicit host when no local shared store is available (temporary cleanup directory). */
  readonly context?: TransportContext;
  readonly main: string;
  readonly target: string;
  readonly sha: string;
  readonly commonCommit: string;
  readonly expectedHead: string | null;
  readonly expectedDigest: string | null;
  readonly repository: string;
  readonly task: string;
}

/** Read-only observation that also reports the configuration digest verified on the same connection. */
export interface RemoteStateRequest {
  readonly version: 1;
  readonly action: "state";
  /** Configured remote name selected for this exchange, when one was named. */
  readonly remote?: string;
  /** Explicit host when no local shared store is available (temporary cleanup directory). */
  readonly context?: TransportContext;
  readonly main: string;
  readonly target: string;
  readonly sha: string;
  readonly commonCommit: string;
  readonly repository: string;
  readonly task: string;
  /** Residue policy: only paths absent from this target tree may be retained. */
  readonly syncTree?: SyncTree;
  /** Require the target object to be present, so a proof cannot stand in for it. */
  readonly requireTargetObject?: true;
}

export interface RemoteState {
  readonly observation: GitObservation;
  /** SHA-256 of the remote configuration with its synced fields cleared, or `null` when unreadable. */
  readonly configDigest: string | null;
}

/** The configuration fields a remote checkout must share with the confirmed candidate. */
export interface RemoteConfigIdentity {
  readonly version: 2;
  readonly repository: string;
  readonly task: string;
  readonly branch: string;
  readonly local: WorktreeConfig["local"];
  readonly remote: {
    readonly host: string;
    readonly worktree: string;
    readonly mainCheckout: string;
    readonly mainPython: string | null;
    readonly python: string | null;
    readonly gitRemote: string;
    readonly syncedCommit: string | null;
  };
}

/** Proof that the remote may retain only residue absent from the confirmed target commit. */
export type SyncTree = { readonly version: 1; readonly sha: string } & (
  | { readonly zlib: string }
  | { readonly unavailable: true }
);

/** One write request for the remote checkout; only `sync.ts` builds and sends these. */
export interface RemoteWriteRequest {
  readonly version: 1;
  readonly action: "checkout" | "config-write" | "config-verify";
  /** Configured remote name selected for this exchange. */
  readonly remote?: string;
  /** Explicit host when no local shared store is available (temporary cleanup directory). */
  readonly context?: TransportContext;
  readonly main: string;
  readonly target: string;
  readonly sha: string;
  readonly commonCommit: string;
  readonly expectedHead: string | null;
  readonly expectedDigest: string | null;
  readonly repository: string;
  readonly task: string;
  readonly candidate?: WorktreeConfig;
  readonly expectedConfig?: RemoteConfigIdentity;
  readonly syncTree?: SyncTree;
  readonly requireTargetObject?: true;
}

export interface ObservationTarget {
  readonly sha: string;
  readonly commonCommit: string;
  readonly expectedHead: string | null;
  readonly expectedDigest: string | null;
}

export interface ObserveGitOptions {
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  /** Recheck configuration and Git identity before the spawn and after the response. */
  readonly assertCurrent?: () => void;
}

function statusEntries(raw: string): GitStatusEntry[] {
  const records = raw.split("\0");
  const entries: GitStatusEntry[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    const code = record.slice(0, 2);
    entries.push({ code, path: record.slice(3) });
    if (/[RC]/u.test(code) && !records[++index]) throw new Error("invalid Git rename/copy status");
  }
  return entries;
}

function statusSample(entries: readonly GitStatusEntry[]): GitStatusSummary {
  let truncated = entries.length > STATUS_LIMIT;
  const sample = entries.slice(0, STATUS_LIMIT).map(entry => {
    const points = [...entry.path];
    if (points.length > STATUS_PATH_LIMIT) truncated = true;
    return { code: entry.code, path: points.slice(0, STATUS_PATH_LIMIT).join("") };
  });
  const untracked = entries.filter(entry => entry.code === "??").length;
  const ignored = entries.filter(entry => entry.code === "!!").length;
  return {
    entries: sample,
    truncated,
    total: entries.length,
    tracked: entries.length - untracked - ignored,
    untracked,
    ignored,
  };
}

/** Parse NUL-delimited `git status --porcelain=v1` output into the bounded summary shape. */
export function summarizeGitStatus(raw: string): GitStatusSummary {
  return statusSample(statusEntries(raw));
}

/** Validate the bounded status shape returned by an adapter or transport. */
export function isValidGitStatus(value: unknown): value is GitStatus {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const status = value as Partial<GitStatus> & { entries?: unknown };
  if (typeof status.truncated !== "boolean" || !Array.isArray(status.entries) || status.entries.length > STATUS_LIMIT) {
    return false;
  }
  for (const value of status.entries) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const entry = value as Partial<GitStatusEntry>;
    if (entry.code === null) {
      if (status.checked === undefined) return false;
    } else if (
      typeof entry.code !== "string" ||
      !/^(?:\?\?|!!|[ MTADRCU]{2})$/u.test(entry.code) ||
      entry.code === "  "
    ) {
      return false;
    }
    if (entry.reason !== undefined && !STATUS_REASONS.includes(entry.reason as StatusReason)) return false;
    if (
      typeof entry.path !== "string" ||
      !entry.path ||
      nodePath.posix.isAbsolute(entry.path) ||
      entry.path.includes("\0") ||
      [...entry.path].length > STATUS_PATH_LIMIT
    ) {
      return false;
    }
  }
  if (status.checked !== undefined) {
    if (!Number.isSafeInteger(status.checked) || status.checked < 0 || status.total === undefined) return false;
  }
  const counts = [status.total, status.tracked, status.untracked, status.ignored];
  if (counts.some(count => count !== undefined)) {
    if (!counts.every(count => Number.isSafeInteger(count) && (count as number) >= 0)) return false;
    const total = status.total as number;
    const accounted =
      (status.tracked as number) +
      (status.untracked as number) +
      (status.ignored as number) +
      (status.checked ?? 0);
    if (total !== accounted) return false;
    if (total < status.entries.length) return false;
    if (!status.truncated && total !== status.entries.length) return false;
  }
  return true;
}

/** Bounded, deterministic status diagnostics for blocked or unknown remote states. */
export function describeGitStatus(status: GitStatus | undefined): string[] {
  if (!status) return ["file details not provided by adapter"];
  const lines: string[] = [];
  if (status.total !== undefined) {
    lines.push(
      `status totals: total=${status.total}, tracked=${status.tracked}, untracked=${status.untracked}, ` +
        `ignored=${status.ignored}${status.checked ? `, separately checked=${status.checked}` : ""}`,
    );
  }
  for (const { code, path, reason } of status.entries) {
    const kind = code === null ? "checked" : code === "??" ? "untracked" : code === "!!" ? "ignored" : "tracked";
    lines.push(
      `${kind}${code === null ? "" : ` ${JSON.stringify(code)}`} ${JSON.stringify(path)}` +
        `${reason ? `: ${STATUS_REASON_TEXT[reason]}` : ""}`,
    );
  }
  if (status.truncated) lines.push("file details truncated (maximum 20 entries, 256 code points per path)");
  return lines;
}

export function remotePath(value: string): boolean {
  return (
    nodePath.posix.isAbsolute(value) &&
    nodePath.posix.normalize(value) === value &&
    value !== "/" &&
    !/[\x00-\x1f\x7f]/u.test(value)
  );
}

function inside(candidate: string, parent: string): boolean {
  return candidate === parent || candidate.startsWith(`${parent}/`);
}

function assertTransportContext(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid transport context");
  const context = value as Record<string, unknown>;
  if (Object.keys(context).some(key => key !== "host")) throw new Error("invalid transport context");
  if (typeof context.host !== "string" || !SSH_ALIAS.test(context.host)) throw new Error("invalid transport context");
}

/** Base64 request encoding shared by every `git-protocol-v1` action. */
export function encodeGitRequest(request: object): string {
  return Buffer.from(JSON.stringify(request)).toString("base64");
}

function assertRequestIdentity(
  record: Record<string, unknown>,
  action: GitRequestAction,
  fields: readonly string[],
): void {
  if (Object.keys(record).some(key => !fields.includes(key))) throw new Error("invalid Git observation protocol");
  if (record.version !== 1 || record.action !== action) throw new Error("invalid Git observation protocol");
  if (
    typeof record.main !== "string" ||
    typeof record.target !== "string" ||
    typeof record.sha !== "string" ||
    typeof record.commonCommit !== "string" ||
    typeof record.repository !== "string" ||
    typeof record.task !== "string"
  ) {
    throw new Error("invalid Git observation protocol");
  }
  if (!FULL_SHA.test(record.sha) || !FULL_SHA.test(record.commonCommit)) {
    throw new Error("invalid Git observation protocol");
  }
  if (!remotePath(record.main) || !remotePath(record.target)) throw new Error("invalid remote path");
  if (inside(record.target, record.main) || inside(record.main, record.target)) {
    throw new Error("remote target overlaps the main checkout");
  }
  if (!IDENTITY.test(record.repository) || !IDENTITY.test(record.task)) {
    throw new Error("invalid Git observation protocol");
  }
  if (
    record.remote !== undefined &&
    (typeof record.remote !== "string" ||
      record.remote.length === 0 ||
      record.remote.length > 128 ||
      /[\x00-\x1f\x7f/\\]/u.test(record.remote))
  ) {
    throw new Error("invalid remote name");
  }
  if (record.context !== undefined) assertTransportContext(record.context);
  if (
    nodePath.posix.basename(record.target) !== record.task ||
    nodePath.posix.basename(nodePath.posix.dirname(record.target)) !== record.repository
  ) {
    throw new Error("remote target does not match repository and task");
  }
}

/** Validate every path and identity field of a read-only observation request. */
export function validateObserveRequest(request: ObserveRequest): void {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("invalid Git observation protocol");
  }
  const record = request as unknown as Record<string, unknown>;
  assertRequestIdentity(record, "observe", [
    "version",
    "action",
    "remote",
    "context",
    "main",
    "target",
    "sha",
    "commonCommit",
    "expectedHead",
    "expectedDigest",
    "repository",
    "task",
  ]);
  if (request.expectedHead !== null && !FULL_SHA.test(request.expectedHead)) {
    throw new Error("invalid Git observation protocol");
  }
  if (request.expectedDigest !== null && !DIGEST.test(request.expectedDigest)) {
    throw new Error("invalid Git observation protocol");
  }
  if (encodeGitRequest(request).length > PROTOCOL_REQUEST_BYTES) throw new Error("Git observation request too large");
}

/** Validate every path and identity field of a remote state request. */
export function validateRemoteStateRequest(request: RemoteStateRequest): void {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("invalid Git observation protocol");
  }
  const record = request as unknown as Record<string, unknown>;
  assertRequestIdentity(record, "state", [
    "version",
    "action",
    "remote",
    "context",
    "main",
    "target",
    "sha",
    "commonCommit",
    "repository",
    "task",
    "syncTree",
    "requireTargetObject",
  ]);
  if (request.requireTargetObject !== undefined && request.requireTargetObject !== true) {
    throw new Error("invalid Git observation protocol");
  }
  if (request.syncTree !== undefined) assertSyncTree(request.syncTree, request.sha);
  if (encodeGitRequest(request).length > PROTOCOL_REQUEST_BYTES) throw new Error("Git observation request too large");
}

function assertSyncTree(value: unknown, sha: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid sync tree proof");
  const proof = value as Record<string, unknown>;
  const keys = Object.keys(proof).sort().join(",");
  if (proof.version !== 1 || proof.sha !== sha) throw new Error("invalid sync tree proof");
  if (keys === "sha,unavailable,version") {
    if (proof.unavailable !== true) throw new Error("invalid sync tree proof");
    return;
  }
  if (keys !== "sha,version,zlib") throw new Error("invalid sync tree proof");
  const zlib = proof.zlib;
  if (typeof zlib !== "string" || !zlib || zlib.length > PROTOCOL_REQUEST_BYTES) {
    throw new Error("invalid sync tree proof");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(zlib)) throw new Error("invalid sync tree proof");
}

/**
 * Validate one write request before it leaves this host. The candidate must already
 * carry the digest computed from its own bytes, so the remote can re-derive it.
 */
export function validateSyncRequest(request: RemoteWriteRequest): void {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("invalid Git sync protocol");
  }
  const record = request as unknown as Record<string, unknown>;
  const allowed = [
    "version",
    "action",
    "remote",
    "context",
    "main",
    "target",
    "sha",
    "commonCommit",
    "expectedHead",
    "expectedDigest",
    "repository",
    "task",
    "candidate",
    "expectedConfig",
    "syncTree",
    "requireTargetObject",
  ];
  assertRequestIdentity(record, request.action, allowed);
  if (!["checkout", "config-write", "config-verify"].includes(request.action)) {
    throw new Error("invalid Git sync protocol");
  }
  if (request.expectedHead !== null && !FULL_SHA.test(request.expectedHead)) {
    throw new Error("invalid Git sync protocol");
  }
  if (request.expectedDigest !== null && !DIGEST.test(request.expectedDigest)) {
    throw new Error("invalid Git sync protocol");
  }
  if (request.requireTargetObject !== undefined && request.requireTargetObject !== true) {
    throw new Error("invalid Git sync protocol");
  }
  if (request.syncTree !== undefined) assertSyncTree(request.syncTree, request.sha);
  if (request.syncTree !== undefined && request.requireTargetObject !== true && request.action === "checkout") {
    throw new Error("invalid Git sync protocol");
  }
  if (request.action !== "checkout") {
    const candidate = request.candidate;
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new Error("invalid Git sync protocol");
    }
    const config = validateConfig(candidate);
    const name = resolveRemoteName(config, request.remote);
    const remote = name === undefined ? undefined : config.remotes![name];
    if (
      !remote ||
      remote.syncedCommit !== request.sha ||
      remote.syncedConfigDigest !== syncedConfigDigest(config) ||
      remote.worktree !== request.target ||
      remote.mainCheckout !== request.main ||
      config.repository !== request.repository ||
      config.task !== request.task
    ) {
      throw new Error("invalid Git sync candidate");
    }
  } else if (request.candidate !== undefined) {
    throw new Error("invalid Git sync protocol");
  }
  if (request.expectedConfig !== undefined) {
    const expected = request.expectedConfig;
    if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
      throw new Error("invalid Git sync protocol");
    }
    if (Object.keys(expected).sort().join(",") !== "branch,local,remote,repository,task,version") {
      throw new Error("invalid Git sync protocol");
    }
    const remote = expected.remote as Record<string, unknown>;
    if (
      expected.version !== 2 ||
      Object.keys(remote).sort().join(",") !== "gitRemote,host,mainCheckout,mainPython,python,syncedCommit,worktree" ||
      expected.repository !== request.repository ||
      expected.task !== request.task ||
      remote.worktree !== request.target ||
      remote.mainCheckout !== request.main
    ) {
      throw new Error("invalid Git sync protocol");
    }
    if (request.action === "config-verify") {
      if (remote.syncedCommit !== request.sha || request.expectedHead !== request.sha) {
        throw new Error("invalid Git sync protocol");
      }
    } else if (remote.syncedCommit !== request.expectedHead) {
      throw new Error("invalid Git sync protocol");
    }
  } else if (request.action === "config-verify") {
    throw new Error("invalid Git sync protocol");
  }
  if (encodeGitRequest(request).length > PROTOCOL_REQUEST_BYTES) throw new Error("Git sync request too large");
}


/** Derive a read-only observation request from the accepted configuration; never from raw caller paths. */
export function observationRequest(
  value: WorktreeConfig,
  target: ObservationTarget,
  requestedRemote?: string,
  context?: TransportContext,
): ObserveRequest {
  const config = validateConfig(value);
  const name = resolveRemoteName(config, requestedRemote);
  if (name === undefined) throw new Error("remote is unconfigured");
  const remote = config.remotes![name];
  const request: ObserveRequest = {
    version: 1,
    action: "observe",
    remote: name,
    ...(context ? { context } : {}),
    main: remote.mainCheckout,
    target: remote.worktree,
    sha: target.sha,
    commonCommit: target.commonCommit,
    expectedHead: target.expectedHead,
    expectedDigest: target.expectedDigest,
    repository: config.repository,
    task: config.task,
  };
  validateObserveRequest(request);
  return request;
}

/** Derive a remote state request from the accepted configuration. */
export function remoteStateRequest(
  value: WorktreeConfig,
  target: {
    readonly sha: string;
    readonly commonCommit: string;
    readonly syncTree?: SyncTree;
    readonly requireTargetObject?: true;
  },
  requestedRemote?: string,
  context?: TransportContext,
): RemoteStateRequest {
  const config = validateConfig(value);
  const name = resolveRemoteName(config, requestedRemote);
  if (name === undefined) throw new Error("remote is unconfigured");
  const remote = config.remotes![name];
  const request: RemoteStateRequest = {
    version: 1,
    action: "state",
    remote: name,
    ...(context ? { context } : {}),
    main: remote.mainCheckout,
    target: remote.worktree,
    sha: target.sha,
    commonCommit: target.commonCommit,
    repository: config.repository,
    task: config.task,
    ...(target.syncTree ? { syncTree: target.syncTree } : {}),
    ...(target.requireTargetObject ? { requireTargetObject: true as const } : {}),
  };
  validateRemoteStateRequest(request);
  return request;
}

function invalid(reason: string): Error {
  return new Error(`invalid adapter protocol response: ${reason}`);
}

/**
 * Validate the observation as one identity: repository, target, common directory,
 * head shape, detached/registered consistency and bounded file status. Drift is
 * returned as an observation; an unknown or inconsistent shape is refused.
 */
export function validateObservation(
  request: { readonly main: string; readonly target: string },
  value: unknown,
): GitObservation {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("not an object");
  const observation = value as Record<string, unknown>;
  const allowed = ["main", "commonDir", "target", "head", "clean", "registered", "detached", "status"];
  if (Object.keys(observation).some(key => !allowed.includes(key))) throw invalid("unknown observation field");
  if (
    typeof observation.main !== "string" ||
    typeof observation.commonDir !== "string" ||
    typeof observation.target !== "string"
  ) {
    throw invalid("missing identity");
  }
  if (observation.main !== request.main || observation.target !== request.target) {
    throw new Error("remote observation identity mismatch");
  }
  if (observation.commonDir !== nodePath.posix.join(request.main, ".git")) {
    throw new Error("remote observation identity mismatch");
  }
  if (
    !(observation.head === null || (typeof observation.head === "string" && FULL_SHA.test(observation.head))) ||
    typeof observation.clean !== "boolean" ||
    typeof observation.registered !== "boolean" ||
    typeof observation.detached !== "boolean"
  ) {
    throw invalid("invalid state");
  }
  if (observation.registered !== (observation.head !== null) || (observation.detached && !observation.registered)) {
    throw new Error("remote observation identity mismatch");
  }
  if ("status" in observation && !isValidGitStatus(observation.status)) throw invalid("invalid file status");
  const status = observation.status as GitStatus | undefined;
  if (status && status.total !== undefined && observation.clean !== (status.total === 0)) {
    throw new Error("remote observation identity mismatch");
  }
  return {
    main: observation.main,
    commonDir: observation.commonDir,
    target: observation.target,
    head: observation.head as string | null,
    clean: observation.clean,
    registered: observation.registered,
    detached: observation.detached,
    ...(status ? { status } : {}),
  };
}

/** Validate one adapter reply envelope and its observation, then return the observation. */
export function validateObservationReply(
  request: { readonly main: string; readonly target: string },
  value: unknown,
): GitObservation {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("not an object");
  const reply = value as Record<string, unknown>;
  if (Object.keys(reply).some(key => !["version", "observation", "configDigest"].includes(key))) {
    throw invalid("unsupported reply");
  }
  if (reply.version !== 1) throw invalid("unsupported reply");
  return validateObservation(request, reply.observation);
}

/** Validate a remote state reply: one observation plus the separately reported configuration digest. */
export function validateRemoteState(request: RemoteStateRequest, value: unknown): RemoteState {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("not an object");
  const reply = value as Record<string, unknown>;
  if (Object.keys(reply).some(key => !["version", "observation", "configDigest"].includes(key))) {
    throw invalid("unsupported reply");
  }
  if (reply.version !== 1 || !("configDigest" in reply)) throw invalid("unsupported reply");
  const observation = validateObservation(request, reply.observation);
  const digest = reply.configDigest;
  if (!(digest === null || (typeof digest === "string" && DIGEST.test(digest)))) {
    throw invalid("invalid configuration digest");
  }
  return { observation, configDigest: digest };
}

function assertAdapter(adapter: AdapterIdentity): void {
  let current: AdapterIdentity;
  try {
    current = adapterIdentity(adapter.path);
  } catch (error) {
    throw new Error("adapter identity unavailable", { cause: error });
  }
  if (current.path !== adapter.path || current.digest !== adapter.digest) throw new Error("adapter identity changed");
}

const GIT_FAILURES = [
  "existing target changed",
  "target missing",
  "target state changed",
  "remote configuration baseline mismatch",
  "remote configuration identity mismatch",
  "HEAD changed",
  "Host key verification failed",
  "Permission denied",
  "Connection refused",
  "Connection timed out",
  "Could not resolve hostname",
  "Connection reset",
  "index.lock",
  "would be overwritten by checkout",
] as const;

/** Allowlist failure diagnostics; raw adapter or transport stderr never reaches the caller. */
export function gitFailureDetail(stderr: string): string {
  const nested = stderr.match(
    /SSH Git (?:observe|state|checkout|config-write|config-verify) failed: (?:exit code \d{1,3}|signal SIG[A-Z]{1,12})/u,
  );
  const git = stderr.match(/\bgit (?:checkout|worktree|rev-parse|merge-base|status|ls-files) exit code -?\d{1,3}\b/u);
  const timeout = stderr.match(/\b(?:remote Git|SSH transport) timed out\b/u);
  const reason = GIT_FAILURES.find(item => stderr.includes(item));
  return [nested?.[0], git?.[0], timeout?.[0], reason].filter(Boolean).join("; ");
}

/**
 * Run exactly one bounded `git-protocol-v1` request through the trusted adapter.
 * The adapter identity and the caller's configuration snapshot are rechecked before
 * launch and again after the reply; any change or unknown output refuses.
 */
export async function runGitProtocol(
  adapter: AdapterIdentity,
  action: GitRequestAction,
  request: object,
  options: AdapterProcessOptions,
): Promise<unknown> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  assertEnrolledAdapter(adapter);
  assertAdapter(adapter);
  const reply = await runAdapterProcess(adapter, ["git-protocol-v1"], encodeGitRequest(request), options);
  assertAdapter(adapter);
  try {
    return JSON.parse(reply.stdout);
  } catch {
    throw invalid(`invalid JSON for ${action}`);
  }
}

/**
 * Observe one remote checkout through the trusted adapter and recheck both the
 * adapter identity and the caller's snapshot around the exchange.
 */
export async function observeGit(
  adapter: AdapterIdentity,
  request: ObserveRequest,
  options: ObserveGitOptions,
): Promise<GitObservation> {
  validateObserveRequest(request);
  const reviewed = structuredClone(request);
  const reply = await runGitProtocol(adapter, "observe", reviewed, {
    label: "adapter protocol failed (observe)",
    cwd: options.cwd,
    timeoutMs: options.timeoutMs,
    maxOutputBytes: PROTOCOL_OUTPUT_BYTES,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}),
    failureDetail: gitFailureDetail,
  });
  options.assertCurrent?.();
  return validateObservationReply(reviewed, reply);
}

/**
 * Read the remote Git state together with the configuration digest observed on the
 * same authenticated exchange. The digest never comes from the Git observation, so
 * a baseline can only be confirmed when both agree.
 */
export async function observeRemoteState(
  adapter: AdapterIdentity,
  request: RemoteStateRequest,
  options: ObserveGitOptions,
): Promise<RemoteState> {
  validateRemoteStateRequest(request);
  const reviewed = structuredClone(request);
  const reply = await runGitProtocol(adapter, "state", reviewed, {
    label: "adapter protocol failed (state)",
    cwd: options.cwd,
    timeoutMs: options.timeoutMs,
    maxOutputBytes: PROTOCOL_OUTPUT_BYTES,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}),
    failureDetail: gitFailureDetail,
  });
  options.assertCurrent?.();
  return validateRemoteState(reviewed, reply);
}
