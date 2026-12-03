import type { RunLocalCommand } from "../platform/contracts.js";
import { resolveRemoteName, validateConfig, type WorktreeConfig } from "../local/config.js";
import { assertOperation, operationSnapshot, type OperationSnapshot } from "../local/snapshot.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import type { AdapterIdentity } from "./adapter.js";
import { validateResourceBudget, type ResourceBudget } from "./budget.js";
import { describeDrift, gateAssessment, readRemoteDrift } from "./evidence.js";
import { runAdapterProcess } from "./process.js";
import { rootCommit } from "./resources.js";

/** Fixed progress files the read-only observer may return; anything else is refused. */
const PROGRESS_FILES = [
  "status.json",
  "progress.jsonl",
  "summary.json",
  "failure.json",
  "validated-summary.json",
] as const;
const OBSERVATION_OUTPUT_BYTES = 16_384;
const DIGEST = /^[a-f0-9]{64}$/u;
const RUN_PATH = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/u;

export interface ProgressFile {
  readonly exists: boolean;
  readonly bytes?: number;
  readonly mtime?: number;
  readonly sha256?: string;
  readonly value?: unknown;
}

/** Bounded, read-only progress metadata from the declared task output. */
export interface ProgressObservation {
  readonly version: 1;
  readonly state: "observed";
  readonly observedAt: number;
  readonly run: string;
  readonly sha: string;
  readonly files: Readonly<Record<string, ProgressFile>>;
  readonly coverage: string;
}

export interface ProgressObservationPlan {
  readonly config: WorktreeConfig;
  readonly remoteName: string;
  readonly run: string;
  readonly snapshot: OperationSnapshot;
}

export type ProgressObservationResult =
  | { readonly state: "observed"; readonly observation: ProgressObservation }
  | { readonly state: "blocked" | "unknown"; readonly diagnostic: string };

interface ObservationOptions {
  readonly signal?: AbortSignal;
  readonly assertServer?: () => void;
  readonly commonCommit?: string;
}

/**
 * Validate a worktree-relative run path against the declared per-task outputs.
 * The declared output root itself is not a run, and nothing outside it is read.
 */
export function validateRunPath(value: string, config: WorktreeConfig): string {
  const outputs = config.paths.filter(rule => rule.mode === "per-task").map(rule => rule.path);
  if (outputs.includes(value)) {
    throw new Error(
      `run equals the declared per-task output root ${JSON.stringify(value)}; only existing subdirectories are supported. ` +
        "Pass the run path relative to the worktree root, including this output root.",
    );
  }
  if (typeof value !== "string" || !RUN_PATH.test(value) || value.split("/").some(part => [".", "..", ".git"].includes(part))) {
    throw new Error(
      "invalid run path; expected a worktree-relative path including the declared per-task output and a run subdirectory",
    );
  }
  if (!outputs.some(output => value.startsWith(`${output}/`))) {
    throw new Error(
      `run ${JSON.stringify(value)} is outside the declared per-task output roots: ${
        outputs.map(output => JSON.stringify(output)).join(", ") || "(none)"
      }`,
    );
  }
  return value;
}

/**
 * Bind the configuration, the run path and the local operation snapshot that a
 * read-only observation must still match. Nothing is read remotely here.
 */
export function previewProgressObservation(
  run: RunLocalCommand,
  cwd: string,
  runPath: string,
  requestedRemote?: string,
): ProgressObservationPlan {
  assertWorktreePlatformCapability("remote-guarded-execution");
  const state = operationSnapshot(run, cwd);
  const config = validateConfig(state.config);
  const name = resolveRemoteName(config, requestedRemote);
  if (name === undefined) throw new Error("remote is unconfigured");
  const remote = config.remotes![name];
  if (!remote.syncedCommit || !remote.syncedConfigDigest) {
    throw new Error("verified remote pairing required");
  }
  validateRunPath(runPath, config);
  return { config, remoteName: name, run: runPath, snapshot: state.snapshot };
}

function parseObservation(value: unknown, plan: ProgressObservationPlan): ProgressObservation {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid progress observation response");
  const reply = value as Record<string, unknown>;
  if (Object.keys(reply).some(key => !["version", "state", "observedAt", "run", "sha", "files", "coverage"].includes(key))) {
    throw new Error("invalid progress observation response");
  }
  if (
    reply.version !== 1 ||
    reply.state !== "observed" ||
    typeof reply.observedAt !== "number" ||
    !Number.isFinite(reply.observedAt) ||
    reply.run !== plan.run ||
    reply.sha !== plan.config.remotes![plan.remoteName].syncedCommit ||
    typeof reply.coverage !== "string" ||
    reply.coverage.length > 512
  ) {
    throw new Error("invalid progress observation response");
  }
  if (!reply.files || typeof reply.files !== "object" || Array.isArray(reply.files)) {
    throw new Error("invalid progress observation response");
  }
  const files = reply.files as Record<string, unknown>;
  if (Object.keys(files).sort().join("|") !== [...PROGRESS_FILES].sort().join("|")) {
    throw new Error("invalid progress observation response");
  }
  const entries: Record<string, ProgressFile> = {};
  for (const name of PROGRESS_FILES) {
    const entry = files[name];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("invalid progress observation response");
    const record = entry as Record<string, unknown>;
    if (record.exists === false) {
      if (Object.keys(record).length !== 1) throw new Error("invalid progress observation response");
      entries[name] = { exists: false };
      continue;
    }
    if (
      record.exists !== true ||
      Object.keys(record).some(key => !["exists", "bytes", "mtime", "sha256", "value"].includes(key)) ||
      !Number.isSafeInteger(record.bytes) ||
      (record.bytes as number) < 0 ||
      typeof record.mtime !== "number" ||
      typeof record.sha256 !== "string" ||
      !DIGEST.test(record.sha256) ||
      !("value" in record)
    ) {
      throw new Error("invalid progress observation response");
    }
    entries[name] = {
      exists: true,
      bytes: record.bytes as number,
      mtime: record.mtime,
      sha256: record.sha256,
      value: record.value,
    };
  }
  return {
    version: 1,
    state: "observed",
    observedAt: reply.observedAt,
    run: plan.run,
    sha: reply.sha as string,
    files: entries,
    coverage: reply.coverage,
  };
}

/**
 * Read progress metadata from the paired output without writing, executing or
 * initializing anything remotely. A drift, an unknown observation or an unexpected
 * reply refuses; local-only changes are reported as pending sync, not as fresh data.
 */
export async function applyProgressObservation(
  run: RunLocalCommand,
  cwd: string,
  plan: ProgressObservationPlan,
  adapter: AdapterIdentity,
  budget: ResourceBudget,
  options: ObservationOptions = {},
): Promise<ProgressObservationResult> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  validateResourceBudget(budget);
  const name = resolveRemoteName(plan.config, plan.remoteName);
  if (name !== plan.remoteName) return { state: "blocked", diagnostic: "progress remote changed" };
  const remote = plan.config.remotes![name];
  if (!remote.syncedCommit) return { state: "blocked", diagnostic: "verified remote pairing required" };
  const assertCurrent = () => assertOperation(run, cwd, plan.snapshot);
  let drift;
  try {
    const reading = await readRemoteDrift(
      run,
      cwd,
      plan.config,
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
    return {
      state: "unknown",
      diagnostic: `remote state unavailable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const gate = gateAssessment(drift);
  if (gate.state !== "ready") {
    return {
      state: gate.state === "blocked" ? "blocked" : "unknown",
      diagnostic: describeDrift(gate.assessment),
    };
  }
  assertCurrent();
  let reply: unknown;
  try {
    const result = await runAdapterProcess(
      adapter,
      ["observe-progress-v1"],
      JSON.stringify({ version: 1, config: plan.config, remote: name, run: plan.run }),
      {
        label: "progress observation",
        cwd,
        timeoutMs: budget.timeoutMs,
        maxOutputBytes: OBSERVATION_OUTPUT_BYTES,
        ...(options.signal ? { signal: options.signal } : {}),
        assertCurrent,
      },
    );
    reply = JSON.parse(result.stdout);
  } catch (error) {
    return {
      state: "unknown",
      diagnostic: `progress observation failed; state unknown: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  assertCurrent();
  try {
    return { state: "observed", observation: parseObservation(reply, plan) };
  } catch (error) {
    return { state: "unknown", diagnostic: error instanceof Error ? error.message : String(error) };
  }
}
