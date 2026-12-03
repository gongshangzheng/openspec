import { createHash } from "node:crypto";
import * as nodePath from "node:path";
import type { Confirmation } from "../platform/contracts.js";
import type { RunLocalCommand } from "../platform/contracts.js";
import { assertOperation, operationSnapshot, type OperationSnapshot } from "../local/snapshot.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import { PATH_MODES, resolveRemoteName, serializeConfig, validateConfig, type PathMode, type WorktreeConfig } from "../local/config.js";
import type { AdapterIdentity } from "./adapter.js";
import { validateGpuIdentity, validateResourceBudget, type GpuIdentity, type ResourceBudget } from "./budget.js";
import { describeDrift, gateAssessment, pairedServer, readRemoteDrift } from "./evidence.js";
import { assertEnrolledAdapter } from "./server-trust.js";
import type { DriftAssessment } from "./drift.js";
import { runAdapterProcess } from "./process.js";

/** Fixed bound for one resource exchange, including a bounded plan listing. */
const RESOURCE_OUTPUT_BYTES = 65_536;
const MAX_PLAN_ITEMS = 256;
const DIGEST = /^[a-f0-9]{64}$/u;
const POSIX = /^\/[^\x00-\x1f\x7f]*$/u;

/** Adapter refusal phrases that are safe to show a user; anything else stays opaque. */
const RESOURCE_FAILURES = [
  "remote configuration identity mismatch",
  "remote configuration lacks verified sync digest",
  "remote configuration differs from confirmed local configuration",
  "remote configuration must be a regular file",
  "remote configuration is tracked",
  "remote main checkout identity mismatch",
  "remote task checkout identity mismatch",
  "remote Git identity mismatch",
  "remote worktree contains tracked or unexpected untracked changes",
  "noncanonical task root",
  "invalid or overlapping resource rule",
  "missing or invalid remote binding",
  "unsafe resource parent",
  "dependency mismatch",
  "missing environment variables",
  "interpreter or module probe failed",
  "invalid environment prefix",
  "module outside worktree",
  "output base",
  "output overlaps",
  "resource plan changed",
  "snapshot changed",
  "remote Python missing or unavailable",
  "interpreter changed during verification",
] as const;

export interface RemotePythonIdentity {
  /** The configured invocation path; `real` is the resolved interpreter. */
  readonly path: string;
  readonly real: string;
  readonly digest: string;
}

/** An observed interpreter plus the configuration it was observed for. */
export interface RemotePythonCandidate {
  readonly identity: RemotePythonIdentity;
  readonly configDigest: string;
  readonly remoteName: string;
}

declare const remotePythonTrustBrand: unique symbol;

/** Opaque proof that the user approved this remote interpreter for this configuration. */
export type RemotePythonTrust = { readonly [remotePythonTrustBrand]: true };

export interface RemoteResourceCheck {
  readonly state: "ready" | "blocked" | "unknown";
  readonly diagnostic: string;
  readonly gpuIdentity?: GpuIdentity | GpuIdentity[];
}

export interface RemoteResourceItem {
  readonly path: string;
  readonly mode: PathMode;
  readonly action: "link" | "copy" | "keep" | "blocked";
  readonly target: string;
  readonly source?: string;
  readonly warning?: string;
  readonly error?: string;
}

export interface RemoteEnvironment {
  readonly executable: string;
  readonly prefix: string;
  readonly version: string;
  readonly modules: Readonly<Record<string, string>>;
}

export interface RemoteResourceReport {
  readonly snapshot: string;
  readonly items?: readonly RemoteResourceItem[];
  readonly environment?: RemoteEnvironment;
}

export interface RemoteResourcePlan {
  readonly config: WorktreeConfig;
  readonly remoteName: string;
  readonly snapshot: OperationSnapshot;
  readonly candidate: RemotePythonCandidate | null;
  readonly configDigest: string;
  readonly report: RemoteResourceReport;
  readonly assessment: DriftAssessment;
}

/** Bounded verification token issued after the remote resource plan was applied. */
export interface RemoteResourceVerification {
  readonly configDigest: string;
  readonly python: RemotePythonIdentity;
  readonly remoteName: string;
}

export interface ResourceExchangeOptions {
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  /** Recheck the caller's configuration snapshot immediately before the exchange. */
  readonly assertCurrent?: () => void;
}

const pythonCandidates = new WeakMap<RemotePythonCandidate, string>();
const pythonTrusts = new WeakMap<RemotePythonTrust, string>();
const resourcePlans = new WeakMap<RemoteResourcePlan, string>();
const verifications = new WeakMap<RemoteResourceVerification, RemoteResourceVerification>();

function digest(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function configurationDigest(config: WorktreeConfig): string {
  return digest(serializeConfig(config));
}

function candidateSignature(candidate: RemotePythonCandidate): string {
  return digest(JSON.stringify(candidate));
}

function planSignature(plan: RemoteResourcePlan): string {
  return digest(JSON.stringify({ configDigest: plan.configDigest, candidate: plan.candidate, report: plan.report }));
}

/** The configured remote interpreter, or null when the configuration declares none. */
export function remotePython(value: WorktreeConfig, requestedRemote?: string): string | null {
  const config = validateConfig(value);
  const name = resolveRemoteName(config, requestedRemote);
  return name === undefined ? null : config.remotes![name].python;
}

function refusal(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return RESOURCE_FAILURES.find(reason => message.includes(reason)) ?? "resource operation refused";
}

async function exchange(
  adapter: AdapterIdentity,
  payload: object,
  label: string,
  options: ResourceExchangeOptions,
): Promise<Record<string, unknown>> {
  const reply = await runAdapterProcess(adapter, ["remote-resources-v1"], JSON.stringify(payload), {
    label,
    cwd: options.cwd,
    timeoutMs: options.timeoutMs,
    maxOutputBytes: RESOURCE_OUTPUT_BYTES,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}),
  });
  let value: unknown;
  try {
    value = JSON.parse(reply.stdout);
  } catch {
    throw new Error(`${label}: invalid resource response`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label}: invalid resource response`);
  const record = value as Record<string, unknown>;
  if (record.ok === false) {
    if (Object.keys(record).some(key => !["ok", "error"].includes(key))) {
      throw new Error(`${label}: invalid resource response`);
    }
    throw new Error(`${label}: ${refusal(record.error)}`);
  }
  if (
    record.ok !== true ||
    typeof record.snapshot !== "string" ||
    !DIGEST.test(record.snapshot) ||
    Object.keys(record).some(key => !["ok", "snapshot", "plan", "result", "environment", "incomplete", "pythonIdentity"].includes(key))
  ) {
    throw new Error(`${label}: invalid resource response`);
  }
  return record;
}

function assertPythonIdentity(value: unknown, configured: string | null): RemotePythonIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid remote Python identity");
  const identity = value as Record<string, unknown>;
  if (Object.keys(identity).sort().join(",") !== "digest,path,real") throw new Error("invalid remote Python identity");
  if (
    configured === null ||
    identity.path !== configured ||
    typeof identity.real !== "string" ||
    !nodePath.posix.isAbsolute(identity.real) ||
    typeof identity.digest !== "string" ||
    !DIGEST.test(identity.digest)
  ) {
    throw new Error("invalid remote Python identity");
  }
  return { path: identity.path, real: identity.real, digest: identity.digest };
}

function environment(value: unknown): RemoteEnvironment | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("invalid remote environment");
  const record = value as Record<string, unknown>;
  if (
    typeof record.executable !== "string" ||
    typeof record.prefix !== "string" ||
    !nodePath.posix.isAbsolute(record.prefix) ||
    typeof record.version !== "string" ||
    !record.version ||
    record.version.length > 512 ||
    !record.modules ||
    typeof record.modules !== "object" ||
    Array.isArray(record.modules)
  ) {
    throw new Error("invalid remote environment");
  }
  const modules: Record<string, string> = {};
  for (const [name, origin] of Object.entries(record.modules as Record<string, unknown>)) {
    if (!/^[A-Za-z_][A-Za-z0-9_.]*$/u.test(name) || typeof origin !== "string" || !nodePath.posix.isAbsolute(origin)) {
      throw new Error("invalid remote environment");
    }
    modules[name] = origin;
  }
  return { executable: record.executable, prefix: record.prefix, version: record.version, modules };
}

function resourceItems(value: unknown): readonly RemoteResourceItem[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > MAX_PLAN_ITEMS) throw new Error("invalid remote resource plan");
  return value.map((entry): RemoteResourceItem => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("invalid remote resource plan");
    const item = entry as Record<string, unknown>;
    if (
      Object.keys(item).some(
        key => !["path", "mode", "target", "source", "action", "warning", "error", "createBase"].includes(key),
      )
    ) {
      throw new Error("invalid remote resource plan");
    }
    const optional = (field: unknown): string | undefined => {
      if (field === undefined) return undefined;
      if (typeof field !== "string" || field.length > 512 || /[\x00-\x1f\x7f]/u.test(field)) {
        throw new Error("invalid remote resource plan");
      }
      return field;
    };
    if (
      typeof item.path !== "string" ||
      !item.path ||
      nodePath.posix.isAbsolute(item.path) ||
      item.path.includes("\\") ||
      !PATH_MODES.includes(item.mode as PathMode) ||
      !["link", "copy", "keep", "blocked"].includes(item.action as string) ||
      typeof item.target !== "string" ||
      !POSIX.test(item.target)
    ) {
      throw new Error("invalid remote resource plan");
    }
    const source = optional(item.source);
    const warning = optional(item.warning);
    const error = optional(item.error);
    return {
      path: item.path,
      mode: item.mode as PathMode,
      action: item.action as RemoteResourceItem["action"],
      target: item.target,
      ...(source === undefined ? {} : { source }),
      ...(warning === undefined ? {} : { warning }),
      ...(error === undefined ? {} : { error }),
    };
  });
}

/** Accept only the bounded `{machine, items}` plan envelope returned by the helper. */
function planItems(value: Record<string, unknown>): readonly RemoteResourceItem[] | undefined {
  const container = value.result ?? value.plan;
  if (container === undefined || container === null) return undefined;
  if (typeof container !== "object" || Array.isArray(container)) throw new Error("invalid remote resource plan");
  const record = container as Record<string, unknown>;
  if (Object.keys(record).some(key => !["machine", "items"].includes(key))) {
    throw new Error("invalid remote resource plan");
  }
  return resourceItems(record.items);
}

function report(value: Record<string, unknown>): RemoteResourceReport {
  const planned = planItems(value);
  const env = environment(value.environment);
  return {
    snapshot: value.snapshot as string,
    ...(planned === undefined ? {} : { items: planned }),
    ...(env === undefined ? {} : { environment: env }),
  };
}

/**
 * One bounded capacity check through the trusted adapter. A blocked or unknown
 * answer is returned unchanged and never retried; an unrecognized reply is unknown.
 */
export async function checkRemoteResources(
  adapter: AdapterIdentity,
  value: WorktreeConfig,
  budget: ResourceBudget,
  options: {
    readonly cwd: string;
    readonly signal?: AbortSignal;
    readonly assertCurrent?: () => void;
    readonly remote?: string;
  },
): Promise<RemoteResourceCheck> {
  const config = validateConfig(value);
  validateResourceBudget(budget);
  const name = resolveRemoteName(config, options.remote);
  if (name === undefined) throw new Error("remote is unconfigured");
  const remote = config.remotes![name];
  if (!remote.syncedCommit) throw new Error("remote is not synchronized");
  let reply: string;
  try {
    assertEnrolledAdapter(adapter, pairedServer(config, name));
    const result = await runAdapterProcess(
      adapter,
      ["check"],
      JSON.stringify({
        version: 1,
        action: "check",
        remote: name,
        cwd: remote.worktree,
        sha: remote.syncedCommit,
        python: remote.python,
        argv: [],
        budget,
      }),
      {
        label: "resource check",
        cwd: options.cwd,
        timeoutMs: Math.min(budget.timeoutMs, 2_147_483_647),
        maxOutputBytes: RESOURCE_OUTPUT_BYTES,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}),
      },
    );
    reply = result.stdout;
  } catch (error) {
    return { state: "unknown", diagnostic: error instanceof Error ? error.message : String(error) };
  }
  let value_: unknown;
  try {
    value_ = JSON.parse(reply);
  } catch {
    return { state: "unknown", diagnostic: "invalid resource check response" };
  }
  if (!value_ || typeof value_ !== "object" || Array.isArray(value_)) {
    return { state: "unknown", diagnostic: "invalid resource check response" };
  }
  const check = value_ as Record<string, unknown>;
  if (
    Object.keys(check).some(key => !["state", "diagnostic", "gpuIdentity"].includes(key)) ||
    !["ready", "blocked", "unknown"].includes(check.state as string)
  ) {
    return { state: "unknown", diagnostic: "invalid resource check response" };
  }
  const state = check.state as RemoteResourceCheck["state"];
  const detail =
    config.checks.resourceAdapter === null &&
    typeof check.diagnostic === "string" &&
    check.diagnostic.length <= 200 &&
    /^[A-Za-z0-9 :_-]+$/u.test(check.diagnostic)
      ? check.diagnostic
      : undefined;
  let gpuIdentity: GpuIdentity | GpuIdentity[] | undefined;
  try {
    if (state === "ready") gpuIdentity = validateGpuIdentity(check.gpuIdentity, budget);
    else if (check.gpuIdentity !== undefined) throw new Error("unexpected GPU identity");
  } catch {
    return { state: "unknown", diagnostic: "invalid resource check response" };
  }
  return {
    state,
    diagnostic:
      state === "ready"
        ? "resource check passed"
        : detail ?? (state === "blocked" ? "resource check blocked" : "resource check unknown"),
    ...(gpuIdentity === undefined ? {} : { gpuIdentity }),
  };
}

/** Observe the configured remote interpreter for this exact configuration. */
export async function previewRemotePythonIdentity(
  value: WorktreeConfig,
  adapter: AdapterIdentity,
  budget: ResourceBudget,
  options: ResourceExchangeOptions & { readonly remote?: string },
): Promise<RemotePythonCandidate> {
  const config = validateConfig(value);
  validateResourceBudget(budget);
  const name = resolveRemoteName(config, options.remote);
  if (name === undefined) throw new Error("remote is unconfigured");
  const remote = config.remotes![name];
  if (!remote?.syncedCommit || !remote.python) throw new Error("remote Python or synchronization missing");
  assertEnrolledAdapter(adapter, pairedServer(config, name));
  const reply = await exchange(
    adapter,
    {
      version: 1,
      action: "identity",
      remote: name,
      root: remote.worktree,
      sha: remote.syncedCommit,
      configDigest: configurationDigest(config),
    },
    "remote Python identity",
    { ...options, timeoutMs: Math.min(options.timeoutMs, budget.timeoutMs) },
  );
  const identity = assertPythonIdentity(reply.pythonIdentity, remote.python);
  const candidate = { identity, configDigest: configurationDigest(config), remoteName: name };
  pythonCandidates.set(candidate, candidateSignature(candidate));
  return candidate;
}

/** Consume one approved interpreter preview; a missing confirmation or changed identity refuses. */
export function confirmRemotePythonIdentity(
  candidate: RemotePythonCandidate,
  confirmation: Confirmation,
): RemotePythonTrust {
  if (confirmation !== "approved") throw new Error("remote Python trust not confirmed");
  if (pythonCandidates.get(candidate) !== candidateSignature(candidate)) {
    throw new Error("remote Python trust not confirmed or identity changed");
  }
  pythonCandidates.delete(candidate);
  const token = {} as RemotePythonTrust;
  pythonTrusts.set(token, candidateSignature(candidate));
  return token;
}

function assertPythonTrust(candidate: RemotePythonCandidate | null, trust: RemotePythonTrust | undefined, config: WorktreeConfig): void {
  if (!candidate) {
    if (trust) throw new Error("remote Python trust without a candidate");
    return;
  }
  if (
    !trust ||
    pythonTrusts.get(trust) !== candidateSignature(candidate) ||
    candidate.configDigest !== configurationDigest(config)
  ) {
    throw new Error("remote Python trust missing or stale");
  }
}

/**
 * Build the remote resource plan without writing anything. The drift assessment is
 * part of the plan, so a plan can never be shown for a baseline that does not match.
 */
export async function previewRemoteResources(
  run: RunLocalCommand,
  cwd: string,
  candidate: RemotePythonCandidate | null,
  trust: RemotePythonTrust | undefined,
  adapter: AdapterIdentity,
  budget: ResourceBudget,
  options: { readonly signal?: AbortSignal; readonly commonCommit?: string; readonly remote?: string },
): Promise<RemoteResourcePlan> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  validateResourceBudget(budget);
  const before = operationSnapshot(run, cwd);
  const config = before.config;
  const name = resolveRemoteName(config, options.remote);
  if (name === undefined) throw new Error("remote is unconfigured");
  const remote = config.remotes![name];
  if (!remote.syncedCommit) throw new Error("remote is not synchronized");
  assertPythonTrust(candidate, trust, config);
  const reading = await readRemoteDrift(
    run,
    cwd,
    config,
    { sha: remote.syncedCommit, commonCommit: options.commonCommit ?? rootCommit(run, cwd) },
    adapter,
    {
      cwd,
      timeoutMs: budget.timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
      assertCurrent: () => assertOperation(run, cwd, before.snapshot),
      remote: name,
    },
  );
  const gate = gateAssessment(reading.assessment);
  if (gate.state !== "ready") {
    throw new Error(`${gate.state}: ${describeDrift(reading.assessment)}`);
  }
  const assertCurrent = () => assertOperation(run, cwd, before.snapshot);
  assertCurrent();
  const reply = await exchange(
    adapter,
    {
      version: 1,
      action: "preview",
      remote: name,
      root: remote.worktree,
      sha: remote.syncedCommit,
      configDigest: configurationDigest(config),
      ...(candidate ? { pythonIdentity: candidate.identity } : {}),
    },
    "remote resource preview",
    { cwd, timeoutMs: budget.timeoutMs, ...(options.signal ? { signal: options.signal } : {}), assertCurrent },
  );
  assertCurrent();
  const plan: RemoteResourcePlan = {
    config,
    remoteName: name,
    snapshot: before.snapshot,
    candidate,
    configDigest: configurationDigest(config),
    report: report(reply),
    assessment: reading.assessment,
  };
  resourcePlans.set(plan, planSignature(plan));
  return plan;
}

/** Apply exactly the previewed plan; an incomplete result is a refusal, never a success. */
export async function applyRemoteResources(
  run: RunLocalCommand,
  cwd: string,
  plan: RemoteResourcePlan,
  adapter: AdapterIdentity,
  budget: ResourceBudget,
  confirmation: Confirmation,
  options: { readonly signal?: AbortSignal },
): Promise<{ readonly report: RemoteResourceReport; readonly verification?: RemoteResourceVerification }> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  validateResourceBudget(budget);
  if (confirmation !== "approved") throw new Error("remote resource plan not confirmed");
  if (resourcePlans.get(plan) !== planSignature(plan)) throw new Error("remote resource preview missing or changed");
  resourcePlans.delete(plan);
  const config = assertOperation(run, cwd, plan.snapshot);
  if (configurationDigest(config) !== plan.configDigest) throw new Error("remote resource plan is stale");
  const name = resolveRemoteName(config, plan.remoteName);
  if (name !== plan.remoteName) throw new Error("remote resource plan remote changed");
  const remote = config.remotes![name];
  if (!remote.syncedCommit) throw new Error("remote is not synchronized");
  const assertCurrent = () => assertOperation(run, cwd, plan.snapshot);
  let reply: Record<string, unknown>;
  try {
    const reading = await readRemoteDrift(run, cwd, config, { sha: remote.syncedCommit, commonCommit: rootCommit(run, cwd) }, adapter, {
      cwd, timeoutMs: budget.timeoutMs, ...(options.signal ? { signal: options.signal } : {}), assertCurrent, remote: name,
    });
    const gate = gateAssessment(reading.assessment);
    if (gate.state !== "ready") throw new Error(`${gate.state}: ${describeDrift(reading.assessment)}`);
    reply = await exchange(
      adapter,
      {
        version: 1,
        action: "apply",
        remote: name,
        root: remote.worktree,
        sha: remote.syncedCommit,
        configDigest: plan.configDigest,
        snapshot: plan.report.snapshot,
        confirmed: true,
        ...(plan.candidate ? { pythonIdentity: plan.candidate.identity } : {}),
      },
      "remote resource apply",
      { cwd, timeoutMs: budget.timeoutMs, ...(options.signal ? { signal: options.signal } : {}), assertCurrent },
    );
  } catch (error) {
    throw new Error(`remote provisioning failed: ${refusal(error)}`, { cause: error });
  }
  assertCurrent();
  if (reply.incomplete === true) {
    const blocked = resultItemsByAction(reply.result, "blocked");
    throw new Error(`remote provisioning incomplete${blocked.length ? `: ${blocked.join("; ")}` : ""}`);
  }
  const applied = report(reply);
  if (!plan.candidate) return { report: applied };
  const verification: RemoteResourceVerification = {
    configDigest: plan.configDigest,
    python: plan.candidate.identity,
    remoteName: name,
  };
  verifications.set(verification, verification);
  return { report: applied, verification };
}

function resultItemsByAction(value: unknown, action: RemoteResourceItem["action"]): string[] {
  const items = (() => {
    try {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      return resourceItems((value as Record<string, unknown>).items) ?? [];
    } catch {
      return [];
    }
  })();
  return items.filter(item => item.action === action).map(item => `${item.path}: ${item.error ?? item.action}`);
}

/** A verification token is only usable for the configuration and interpreter it was issued for. */
export function assertRemoteVerification(verification: RemoteResourceVerification, value: WorktreeConfig): void {
  const expected = verifications.get(verification);
  const config = validateConfig(value);
  const name = resolveRemoteName(config, verification.remoteName);
  if (!expected || name !== verification.remoteName || expected.configDigest !== configurationDigest(config)) {
    throw new Error("remote resources not verified for this configuration");
  }
}

/** Oldest root commit of the local repository; the adapter proves it is an ancestor of the remote main. */
export function rootCommit(run: RunLocalCommand, cwd: string): string {
  const result = run("git", ["rev-list", "--max-parents=0", "HEAD"], { cwd, timeoutMs: 5_000, maxBuffer: 65_536 });
  if (result.code !== 0) throw new Error("repository root commit is unavailable");
  const roots = result.stdout.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const root = roots.at(-1);
  if (!root || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(root)) throw new Error("repository root commit is unavailable");
  return root;
}
