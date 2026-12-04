import { createHash } from "node:crypto";
import type { Confirmation } from "../platform/contracts.js";
import type { RunLocalCommand } from "../platform/contracts.js";
import { resolveRemoteName, serializeConfig, validateConfig, type WorktreeConfig } from "../local/config.js";
import { beginTask, type TaskHandle } from "../local/process-registry.js";
import { assertOperation, operationSnapshot } from "../local/snapshot.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import type { AdapterIdentity } from "./adapter.js";
import { validateOutputLimit, validateResourceBudget, type ResourceBudget } from "./budget.js";
import { describeDrift, gateAssessment, readRemoteDrift } from "./evidence.js";
import { runAdapterProcess } from "./process.js";
import {
  assertRemoteVerification,
  checkRemoteResources,
  previewRemotePythonIdentity,
  rootCommit,
  type RemotePythonIdentity,
  type RemoteResourceVerification,
} from "./resources.js";

const RUN_OUTPUT_BYTES = 65_536;
const OUTPUT_LIMIT_DIAGNOSTIC = "output byte limit exceeded; task stopped";

/** A remote run reports completion, a refusal or an unknown state; it never guesses. */
export interface RemoteRunResult {
  readonly state: "completed" | "blocked" | "unknown";
  readonly code: number | null;
  readonly diagnostic: string;
  readonly stdout?: string;
  readonly stderr?: string;
}

/** One confirmed argv, budget and output bound for the verified remote interpreter. */
export interface RemotePythonRunPreview {
  readonly argv: readonly string[];
  readonly budget: ResourceBudget;
  readonly outputMaxBytes?: number;
  readonly configDigest: string;
  readonly remoteName: string;
  readonly verification: RemoteResourceVerification;
}

export interface RemoteRunOptions {
  readonly signal?: AbortSignal;
  readonly assertServer?: () => void;
  /**
   * Test seam; the default uses the shared persistent worktree registry.
   */
  readonly register?: (config: WorktreeConfig) => TaskHandle;
}

const previews = new WeakMap<RemotePythonRunPreview, string>();

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function configDigest(config: WorktreeConfig): string {
  return digest(serializeConfig(config));
}

function signature(preview: RemotePythonRunPreview): string {
  return digest(
    JSON.stringify({
      argv: preview.argv,
      budget: preview.budget,
      outputMaxBytes: preview.outputMaxBytes ?? null,
      configDigest: preview.configDigest,
      remoteName: preview.remoteName,
      python: preview.verification.python,
    }),
  );
}

function assertArgv(argv: readonly string[]): void {
  if (!Array.isArray(argv) || argv.some(argument => typeof argument !== "string" || argument.includes("\0"))) {
    throw new Error("command arguments must be strings without NUL bytes");
  }
}

/**
 * Bind the verified interpreter, exact argv, budget and output bound. Nothing is
 * executed here; the caller confirms this plan and only then starts the run.
 */
export function previewRemotePythonRun(
  value: WorktreeConfig,
  verification: RemoteResourceVerification,
  argv: readonly string[],
  budget: ResourceBudget,
  outputMaxBytes?: number,
): RemotePythonRunPreview {
  assertWorktreePlatformCapability("remote-guarded-execution");
  const config = validateConfig(value);
  validateResourceBudget(budget);
  validateOutputLimit(outputMaxBytes);
  assertArgv(argv);
  assertRemoteVerification(verification, config);
  const name = resolveRemoteName(config, verification.remoteName);
  if (name !== verification.remoteName) throw new Error("remote run verification changed");
  const preview: RemotePythonRunPreview = {
    argv: [...argv],
    budget,
    ...(outputMaxBytes === undefined ? {} : { outputMaxBytes }),
    configDigest: configDigest(config),
    remoteName: verification.remoteName,
    verification,
  };
  previews.set(preview, signature(preview));
  return preview;
}

function parseRunResult(stdout: string, outputMaxBytes: number | undefined): RemoteRunResult {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return { state: "unknown", code: null, diagnostic: "invalid result; remote task state unknown" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { state: "unknown", code: null, diagnostic: "invalid result; remote task state unknown" };
  }
  const result = value as Record<string, unknown>;
  if (
    outputMaxBytes !== undefined &&
    result.state === "blocked" &&
    result.code === null &&
    result.diagnostic === OUTPUT_LIMIT_DIAGNOSTIC &&
    !("stdout" in result) &&
    !("stderr" in result) &&
    Object.keys(result).length === 3
  ) {
    return { state: "blocked", code: null, diagnostic: OUTPUT_LIMIT_DIAGNOSTIC };
  }
  if (
    result.state !== "completed" ||
    !Number.isInteger(result.code) ||
    (result.code as number) < 0 ||
    (result.code as number) > 255
  ) {
    return { state: "unknown", code: null, diagnostic: "invalid result; remote task state unknown" };
  }
  if (outputMaxBytes === undefined) {
    if ("stdout" in result || "stderr" in result || Object.keys(result).length !== 2) {
      return { state: "unknown", code: null, diagnostic: "unauthorized output; remote task state unknown" };
    }
    return { state: "completed", code: result.code as number, diagnostic: "remote guard reported completion" };
  }
  if (
    typeof result.stdout !== "string" ||
    typeof result.stderr !== "string" ||
    Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) > outputMaxBytes ||
    Object.keys(result).length !== 4
  ) {
    return { state: "unknown", code: null, diagnostic: "missing or excessive output; remote task state unknown" };
  }
  return {
    state: "completed",
    code: result.code as number,
    diagnostic: "remote guard reported completion",
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

/**
 * Execute the confirmed remote run on the verified interpreter. The remote baseline,
 * interpreter identity and capacity are rechecked first, and every failure is
 * reported as unknown so an unfinished run cannot be mistaken for a completed one.
 */
export async function applyRemotePythonRun(
  run: RunLocalCommand,
  cwd: string,
  preview: RemotePythonRunPreview,
  adapter: AdapterIdentity,
  confirmation: Confirmation,
  options: RemoteRunOptions,
): Promise<RemoteRunResult> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  if (confirmation !== "approved") return { state: "blocked", code: null, diagnostic: "remote run not confirmed" };
  if (previews.get(preview) !== signature(preview)) {
    return { state: "blocked", code: null, diagnostic: "remote run preview missing or changed" };
  }
  previews.delete(preview);
  const state = operationSnapshot(run, cwd);
  if (configDigest(state.config) !== preview.configDigest) {
    return { state: "blocked", code: null, diagnostic: "remote run configuration changed" };
  }
  const name = resolveRemoteName(state.config, preview.remoteName);
  if (name !== preview.remoteName) {
    return { state: "blocked", code: null, diagnostic: "remote run remote changed" };
  }
  const remote = state.config.remotes![name];
  if (!remote.syncedCommit || !remote.python) {
    return { state: "blocked", code: null, diagnostic: "remote pairing or interpreter is missing" };
  }
  try {
    assertRemoteVerification(preview.verification, state.config);
  } catch (error) {
    return { state: "blocked", code: null, diagnostic: error instanceof Error ? error.message : String(error) };
  }
  const signal = options.signal;
  if (signal?.aborted) return { state: "unknown", code: null, diagnostic: "cancelled; remote task state unknown" };

  const assertCurrent = () => {
    assertOperation(run, cwd, state.snapshot);
    signal?.throwIfAborted();
  };
  let drift;
  try {
    const reading = await readRemoteDrift(
      run,
      cwd,
      state.config,
      { sha: remote.syncedCommit, commonCommit: rootCommit(run, cwd) },
      adapter,
      {
        cwd,
        timeoutMs: preview.budget.timeoutMs,
        ...(signal ? { signal } : {}),
        assertCurrent,
        remote: name,
        ...(options.assertServer ? { assertServer: options.assertServer } : {}),
      },
    );
    drift = reading.assessment;
  } catch (error) {
    return {
      state: "unknown",
      code: null,
      diagnostic: `remote state unavailable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const gate = gateAssessment(drift);
  if (gate.state !== "ready") {
    return {
      state: gate.state === "blocked" ? "blocked" : "unknown",
      code: null,
      diagnostic: describeDrift(gate.assessment),
    };
  }

  let identity: RemotePythonIdentity;
  try {
    const observed = await previewRemotePythonIdentity(state.config, adapter, preview.budget, {
      cwd,
      timeoutMs: preview.budget.timeoutMs,
      ...(signal ? { signal } : {}), assertCurrent, remote: name,
    });
    identity = observed.identity;
  } catch (error) {
    return {
      state: "unknown",
      code: null,
      diagnostic: `remote interpreter unavailable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (JSON.stringify(identity) !== JSON.stringify(preview.verification.python)) {
    return { state: "blocked", code: null, diagnostic: "remote interpreter changed since verification" };
  }

  const capacity = await checkRemoteResources(adapter, state.config, preview.budget, {
    cwd,
    ...(signal ? { signal } : {}), assertCurrent, remote: name,
  });
  if (capacity.state !== "ready") {
    return {
      state: capacity.state === "blocked" ? "blocked" : "unknown",
      code: null,
      diagnostic: capacity.diagnostic,
    };
  }

  let task: TaskHandle;
  try {
    task = options.register ? options.register(state.config) : beginTask(run, state.config, "remote-python");
  } catch (error) {
    return {
      state: "unknown",
      code: null,
      diagnostic: `task registration failed; remote task state unknown: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  let stdout: string;
  try {
    const reply = await runAdapterProcess(
      adapter,
      ["run"],
      JSON.stringify({
        version: 1,
        action: "run",
        remote: name,
        cwd: remote.worktree,
        sha: remote.syncedCommit,
        python: remote.python,
        pythonIdentity: preview.verification.python,
        configDigest: preview.configDigest,
        argv: [...preview.argv],
        budget: preview.budget,
        ...(capacity.gpuIdentity ? { gpuIdentity: capacity.gpuIdentity } : {}),
        ...(preview.outputMaxBytes === undefined ? {} : { outputMaxBytes: preview.outputMaxBytes }),
      }),
      {
        label: "remote run",
        cwd,
        timeoutMs: preview.budget.timeoutMs,
        maxOutputBytes: RUN_OUTPUT_BYTES,
        ...(signal ? { signal } : {}),
        assertCurrent,
        onSpawn: pid => task.running(pid),
      },
    );
    stdout = reply.stdout;
  } catch (error) {
    try {
      task.unknown();
    } catch (stateError) {
      return {
        state: "unknown",
        code: null,
        diagnostic: `remote run failed and its task record is unknown: ${stateError instanceof Error ? stateError.message : String(stateError)}`,
      };
    }
    return {
      state: "unknown",
      code: null,
      diagnostic: `remote run failed; remote task state unknown: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const result = parseRunResult(stdout, preview.outputMaxBytes);
  try {
    if (result.state === "unknown") task.unknown();
    else task.finished();
  } catch (error) {
    return {
      state: "unknown",
      code: null,
      diagnostic: `task registration update failed; remote task state unknown: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  return result;
}
