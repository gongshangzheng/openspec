import type { Confirmation } from "../platform/contracts.js";
import type { RunLocalCommand } from "../platform/contracts.js";
import { resolveRemoteName, validateConfig, type WorktreeConfig } from "../local/config.js";
import { assertOperation, operationSnapshot, type OperationSnapshot } from "../local/snapshot.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import type { AdapterIdentity } from "./adapter.js";
import { validateResourceBudget, type ResourceBudget } from "./budget.js";
import { describeDrift, gateAssessment, readRemoteDrift } from "./evidence.js";
import { runAdapterProcess } from "./process.js";
import { checkRemoteResources, rootCommit } from "./resources.js";

const PRESERVATION_OUTPUT_BYTES = 1_024 * 1_024;
const plans = new WeakMap<PreservationPlan, string>();
const DIGEST = /^[a-f0-9]{64}$/u;
const POSIX = /^\/[^\x00-\x1f\x7f]*$/u;

/** Fixed refusal phrases from the preservation helper that are safe to show. */
const PRESERVATION_FAILURES = [
  "related process active",
  "changed before",
  "changed after backup",
  "tracked ",
  "foreign",
  "symbolic link",
  "symlink",
  "not empty",
  "already exists",
  "overlaps",
  "noncanonical",
  "missing",
  "inventory",
  "HEAD changed",
] as const;

export type PreservationMode = "files" | "relocate";

/** A preview request the user can approve; `snapshot` is the helper's exact evidence token. */
export interface PreservationPreview {
  readonly state: "preview";
  readonly snapshot: string;
  readonly destination: string;
  readonly files: number;
}

export interface PreservedReport {
  readonly state: "preserved";
  readonly snapshot: string;
  readonly destination: string;
  readonly files?: number;
  readonly worktree?: string;
}

export interface PreservationPlan {
  readonly config: WorktreeConfig;
  readonly remoteName: string;
  readonly mode: PreservationMode;
  readonly snapshot: OperationSnapshot;
  readonly preview: PreservationPreview;
}

export type PreservationPreviewResult =
  | { readonly state: "preview"; readonly plan: PreservationPlan }
  | { readonly state: "blocked" | "unknown"; readonly diagnostic: string };

export type PreservationApplyResult =
  | { readonly state: "preserved"; readonly report: PreservedReport }
  | { readonly state: "blocked" | "unknown"; readonly diagnostic: string };

interface PreservationOptions {
  readonly signal?: AbortSignal;
  readonly assertServer?: () => void;
  readonly commonCommit?: string;
  readonly remote?: string;
}

function planSignature(plan: PreservationPlan): string {
  return JSON.stringify({
    mode: plan.mode,
    snapshot: plan.preview.snapshot,
    destination: plan.preview.destination,
    files: plan.preview.files,
    config: plan.config,
    remoteName: plan.remoteName,
  });
}

function failure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return PRESERVATION_FAILURES.find(reason => message.includes(reason)) ?? "preservation refused";
}

function parsePreview(value: unknown): PreservationPreview | { state: "blocked"; diagnostic: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid preservation response");
  const reply = value as Record<string, unknown>;
  if (reply.state === "blocked") {
    if (Object.keys(reply).some(key => !["state", "diagnostic"].includes(key))) {
      throw new Error("invalid preservation response");
    }
    return {
      state: "blocked",
      diagnostic: typeof reply.diagnostic === "string" ? failure(reply.diagnostic) : "preservation blocked",
    };
  }
  if (reply.state !== "preview") throw new Error("invalid preservation response");
  if (Object.keys(reply).some(key => !["state", "snapshot", "destination", "inventory"].includes(key))) {
    throw new Error("invalid preservation response");
  }
  if (typeof reply.snapshot !== "string" || !DIGEST.test(reply.snapshot)) {
    throw new Error("invalid preservation response");
  }
  if (typeof reply.destination !== "string" || !POSIX.test(reply.destination)) {
    throw new Error("invalid preservation response");
  }
  const inventory = reply.inventory;
  if (!inventory || typeof inventory !== "object" || Array.isArray(inventory)) {
    throw new Error("invalid preservation response");
  }
  const record = inventory as Record<string, unknown>;
  if (!Array.isArray(record.files) || record.files.length > 4_096) throw new Error("invalid preservation response");
  if (
    Object.keys(record).some(key => !["version", "main", "target", "commonDir", "files", "mode", "tree", "head"].includes(key)) ||
    record.version !== 1
  ) {
    throw new Error("invalid preservation response");
  }
  return {
    state: "preview",
    snapshot: reply.snapshot,
    destination: reply.destination,
    files: record.files.length,
  };
}

function parsePreserved(value: unknown): PreservedReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid preservation response");
  const reply = value as Record<string, unknown>;
  if (reply.state !== "preserved") throw new Error("invalid preservation response");
  if (
    Object.keys(reply).some(
      key => !["state", "mode", "snapshot", "destination", "worktree", "tree", "files", "note"].includes(key),
    )
  ) {
    throw new Error("invalid preservation response");
  }
  if (typeof reply.snapshot !== "string" || !DIGEST.test(reply.snapshot)) {
    throw new Error("invalid preservation response");
  }
  if (typeof reply.destination !== "string" || !POSIX.test(reply.destination)) {
    throw new Error("invalid preservation response");
  }
  if (reply.worktree !== undefined && (typeof reply.worktree !== "string" || !POSIX.test(reply.worktree))) {
    throw new Error("invalid preservation response");
  }
  if (reply.files !== undefined && (!Number.isSafeInteger(reply.files) || (reply.files as number) < 0)) {
    throw new Error("invalid preservation response");
  }
  return {
    state: "preserved",
    snapshot: reply.snapshot,
    destination: reply.destination,
    ...(reply.files === undefined ? {} : { files: reply.files as number }),
    ...(reply.worktree === undefined ? {} : { worktree: reply.worktree as string }),
  };
}

async function preservationExchange(
  adapter: AdapterIdentity,
  payload: Record<string, unknown>,
  options: { readonly cwd: string; readonly timeoutMs: number; readonly signal?: AbortSignal; readonly assertCurrent?: () => void },
): Promise<unknown> {
  const reply = await runAdapterProcess(adapter, ["preserve-runtime-v1"], JSON.stringify(payload), {
    label: "preservation transport",
    cwd: options.cwd,
    timeoutMs: options.timeoutMs,
    maxOutputBytes: PRESERVATION_OUTPUT_BYTES,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}),
  });
  try {
    return JSON.parse(reply.stdout);
  } catch {
    throw new Error("invalid preservation response; state unknown");
  }
}

function request(config: WorktreeConfig, mode: PreservationMode, remoteName: string): Record<string, unknown> {
  const name = resolveRemoteName(config, remoteName);
  if (name !== remoteName) throw new Error("remote preservation target changed");
  const remote = config.remotes![name];
  return {
    version: 1,
    mode,
    remote: name,
    main: remote.mainCheckout,
    target: remote.worktree,
    task: config.task,
    repository: config.repository,
  };
}

/**
 * Read-only preservation preview. The remote must still match the confirmed
 * baseline; a drift or an unknown observation refuses before anything moves.
 */
export async function previewPreservation(
  run: RunLocalCommand,
  cwd: string,
  adapter: AdapterIdentity,
  budget: ResourceBudget,
  mode: PreservationMode,
  options: PreservationOptions = {},
): Promise<PreservationPreviewResult> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  validateResourceBudget(budget);
  if (!["files", "relocate"].includes(mode)) throw new Error("invalid preservation mode");
  const before = operationSnapshot(run, cwd);
  const config = validateConfig(before.config);
  const name = resolveRemoteName(config, options.remote);
  if (name === undefined) return { state: "blocked", diagnostic: "remote is unconfigured" };
  const remote = config.remotes![name];
  if (!remote.syncedCommit) return { state: "blocked", diagnostic: "remote is not synchronized" };
  const assertCurrent = () => assertOperation(run, cwd, before.snapshot);
  let drift;
  try {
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
        assertCurrent,
        ...(options.assertServer ? { assertServer: options.assertServer } : {}),
        remote: name,
      },
    );
    drift = reading.assessment;
  } catch (error) {
    return { state: "unknown", diagnostic: `remote state unavailable: ${error instanceof Error ? error.message : String(error)}` };
  }
  const gate = gateAssessment(drift);
  if (gate.state !== "ready") {
    return { state: gate.state === "blocked" ? "blocked" : "unknown", diagnostic: describeDrift(gate.assessment) };
  }
  const capacity = await checkRemoteResources(adapter, config, budget, {
    cwd,
    ...(options.signal ? { signal: options.signal } : {}),
    assertCurrent,
    remote: name,
  });
  if (capacity.state !== "ready") {
    return { state: capacity.state === "blocked" ? "blocked" : "unknown", diagnostic: capacity.diagnostic };
  }
  let reply: unknown;
  try {
    reply = await preservationExchange(adapter, { ...request(config, mode, name), action: "preview" }, {
      cwd,
      timeoutMs: budget.timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
      assertCurrent,
    });
  } catch (error) {
    return { state: "unknown", diagnostic: error instanceof Error ? error.message : String(error) };
  }
  let preview: PreservationPreview | { state: "blocked"; diagnostic: string };
  try {
    preview = parsePreview(reply);
  } catch (error) {
    return { state: "unknown", diagnostic: error instanceof Error ? error.message : String(error) };
  }
  if (preview.state === "blocked") return { state: "blocked", diagnostic: preview.diagnostic };
  assertCurrent();
  const plan: PreservationPlan = { config, remoteName: name, mode, snapshot: before.snapshot, preview };
  plans.set(plan, planSignature(plan));
  return { state: "preview", plan };
}

/**
 * Apply exactly the previewed preservation. A changed snapshot, a changed preview
 * or a missing confirmation refuses; the helper never overwrites or cleans up.
 */
export async function applyPreservation(
  run: RunLocalCommand,
  cwd: string,
  plan: PreservationPlan,
  adapter: AdapterIdentity,
  budget: ResourceBudget,
  confirmation: Confirmation,
  options: PreservationOptions = {},
): Promise<PreservationApplyResult> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  validateResourceBudget(budget);
  if (confirmation !== "approved") return { state: "blocked", diagnostic: "preservation not confirmed" };
  const signature = plans.get(plan);
  if (!signature || signature !== planSignature(plan)) {
    return { state: "blocked", diagnostic: "preservation preview missing or changed" };
  }
  plans.delete(plan);
  let config: WorktreeConfig;
  try {
    config = assertOperation(run, cwd, plan.snapshot);
  } catch (error) {
    return { state: "blocked", diagnostic: error instanceof Error ? error.message : String(error) };
  }
  if (JSON.stringify(config) !== JSON.stringify(plan.config)) {
    return { state: "blocked", diagnostic: "preservation configuration changed" };
  }
  const name = resolveRemoteName(config, plan.remoteName);
  if (name !== plan.remoteName) return { state: "blocked", diagnostic: "preservation remote changed" };
  const remote = config.remotes![name];
  if (!remote.syncedCommit) return { state: "blocked", diagnostic: "verified remote pairing required" };
  const assertCurrent = () => assertOperation(run, cwd, plan.snapshot);
  try {
    const reading = await readRemoteDrift(run, cwd, config, {
      sha: remote.syncedCommit, commonCommit: options.commonCommit ?? rootCommit(run, cwd),
    }, adapter, {
      cwd,
      timeoutMs: budget.timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
      assertCurrent,
      remote: name,
    });
    const gate = gateAssessment(reading.assessment);
    if (gate.state !== "ready") return { state: gate.state, diagnostic: describeDrift(gate.assessment) };
  } catch (error) {
    return { state: "unknown", diagnostic: error instanceof Error ? error.message : String(error) };
  }
  const capacity = await checkRemoteResources(adapter, config, budget, {
    cwd,
    ...(options.signal ? { signal: options.signal } : {}), assertCurrent, remote: name,
  });
  if (capacity.state !== "ready") {
    return { state: capacity.state === "blocked" ? "blocked" : "unknown", diagnostic: capacity.diagnostic };
  }
  let reply: unknown;
  try {
    reply = await preservationExchange(
      adapter,
      { ...request(config, plan.mode, name), action: "apply", snapshot: plan.preview.snapshot },
      {
        cwd,
        timeoutMs: budget.timeoutMs,
        ...(options.signal ? { signal: options.signal } : {}),
        assertCurrent: () => assertOperation(run, cwd, plan.snapshot),
      },
    );
  } catch (error) {
    return { state: "unknown", diagnostic: error instanceof Error ? error.message : String(error) };
  }
  if (reply && typeof reply === "object" && !Array.isArray(reply) && (reply as Record<string, unknown>).state === "blocked") {
    const diagnostic = (reply as Record<string, unknown>).diagnostic;
    return { state: "blocked", diagnostic: typeof diagnostic === "string" ? failure(diagnostic) : "preservation blocked" };
  }
  try {
    return { state: "preserved", report: parsePreserved(reply) };
  } catch (error) {
    return { state: "unknown", diagnostic: error instanceof Error ? error.message : String(error) };
  }
}
