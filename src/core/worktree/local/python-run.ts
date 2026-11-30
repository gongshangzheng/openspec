import { spawn } from 'node:child_process';
import { assertWorktreePlatformCapability } from '../platform-capability.js';
import type { Confirmation, RunLocalCommand } from '../platform/contracts.js';
import { validateConfig, type WorktreeConfig } from './config.js';
import { beginTask, type TaskHandle } from './process-registry.js';
import { verifyPython, type PythonTrust } from './python-trust.js';
import { assertOperation, operationSnapshot, type OperationSnapshot } from './snapshot.js';

export interface PythonRunOptions {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  /** Re-verify the approved snapshot immediately before the interpreter starts. */
  readonly beforeSpawn?: () => void;
}

export interface PythonRunResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
}

/** A confirmed argv and timeout bound to the worktree state they were previewed from. */
export interface PythonRunPreview {
  readonly python: string | null;
  readonly argv: readonly string[];
  readonly timeoutMs: number;
  readonly prefix: string;
  readonly snapshot: OperationSnapshot;
}

const reviewedRuns = new WeakMap<PythonRunPreview, { request: string; trust: PythonTrust; cwd: string }>();

function assertRequest(argv: readonly string[], timeoutMs: number): void {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new Error('positive timeout in the supported timer range is required');
  }
  if (argv.some((argument) => typeof argument !== 'string' || argument.includes('\0'))) {
    throw new Error('command arguments must be strings without NUL bytes');
  }
}

/**
 * Run an approved interpreter with argv, a positive timeout and optional cancellation.
 * The child gets its own process group. Every timeout, cancellation, signal or failed
 * registration is persisted as `unknown` so removal cannot treat it as finished.
 */
async function runPython(
  run: RunLocalCommand,
  value: WorktreeConfig,
  trust: PythonTrust,
  argv: readonly string[],
  options: PythonRunOptions
): Promise<PythonRunResult> {
  assertRequest(argv, options.timeoutMs);
  const config = validateConfig(value);
  if (config.local.python === null) throw new Error('Python is not configured');
  verifyPython(config, trust);
  if (options.signal?.aborted) throw new Error('execution cancelled');
  options.beforeSpawn?.();
  const task: TaskHandle = beginTask(run, config, 'local-python');

  return await new Promise<PythonRunResult>((resolve, reject) => {
    // Preserve the configured invocation path: a venv's interpreter may symlink to the base binary.
    const child = spawn(config.local.python!, [...argv], {
      cwd: config.local.worktree,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let registrationFailed = false;
    let terminationFailed: string | undefined;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let abort: (() => void) | undefined;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (abort) options.signal?.removeEventListener('abort', abort);
    };
    const markUnknown = (): Error | undefined => {
      try {
        task.unknown();
        return undefined;
      } catch (error) {
        return error instanceof Error ? error : new Error(String(error));
      }
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      const stateError = markUnknown();
      reject(stateError ? new AggregateError([error, stateError], error.message) : error);
    };
    const terminate = () => {
      if (!child.pid) {
        terminationFailed = 'owned process has no pid';
        return;
      }
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
        terminationFailed = (error as Error).message;
      }
    };
    const stop = (timeout: boolean) => {
      if (timedOut || cancelled || settled) return;
      if (timeout) timedOut = true;
      else cancelled = true;
      terminate();
      if (terminationFailed) fail(new Error(`process termination failed: ${terminationFailed}`));
    };

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk;
    });
    child.on('spawn', () => {
      try {
        task.running(child.pid as number);
      } catch {
        registrationFailed = true;
        terminate();
        if (terminationFailed) {
          fail(new Error(`task registration failed and process termination failed; state unknown: ${terminationFailed}`));
        }
      }
    });
    child.on('error', (error) => fail(error instanceof Error ? error : new Error(String(error))));
    child.on('close', (code, signal) => {
      if (settled) return;
      cleanup();
      const abnormal = registrationFailed || timedOut || cancelled || Boolean(signal);
      try {
        if (abnormal) task.unknown();
        else task.finished();
      } catch (error) {
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      settled = true;
      if (registrationFailed) {
        reject(new Error('task registration failed; state unknown'));
        return;
      }
      resolve({ code, signal, stdout, stderr, timedOut, cancelled });
    });

    abort = () => stop(false);
    if (options.signal?.aborted) abort();
    else options.signal?.addEventListener('abort', abort, { once: true });
    if (!settled) timer = setTimeout(() => stop(true), options.timeoutMs);
  });
}

/**
 * Verify the approved interpreter, bind the operation snapshot and return the exact
 * argv and timeout the caller must approve. Nothing is executed here.
 */
export function previewPythonRun(
  run: RunLocalCommand,
  cwd: string,
  trust: PythonTrust,
  argv: readonly string[],
  timeoutMs: number
): PythonRunPreview {
  assertWorktreePlatformCapability('guarded-python-run');
  assertRequest(argv, timeoutMs);
  const before = operationSnapshot(run, cwd);
  const verified = verifyPython(before.config, trust);
  assertOperation(run, cwd, before.snapshot);
  const after = operationSnapshot(run, cwd, [verified.prefix]);
  assertOperation(run, cwd, before.snapshot);
  const preview: PythonRunPreview = {
    python: before.config.local.python,
    argv: [...argv],
    timeoutMs,
    prefix: verified.prefix,
    snapshot: after.snapshot,
  };
  reviewedRuns.set(preview, { request: JSON.stringify(preview), trust, cwd });
  return preview;
}

/** Re-verify the confirmed snapshot before and immediately before spawning the interpreter. */
export async function applyPythonRun(
  run: RunLocalCommand,
  cwd: string,
  preview: PythonRunPreview,
  confirmation: Confirmation,
  signal?: AbortSignal
): Promise<PythonRunResult> {
  assertWorktreePlatformCapability('guarded-python-run');
  signal?.throwIfAborted();
  if (confirmation !== 'approved') throw new Error(`Confirmation ${confirmation}; Python not started`);
  const review = reviewedRuns.get(preview);
  if (!review || review.cwd !== cwd || review.request !== JSON.stringify(preview)) {
    throw new Error('Python execution plan changed or is unavailable; preview again');
  }
  reviewedRuns.delete(preview);
  const config = assertOperation(run, cwd, preview.snapshot);
  return runPython(run, config, review.trust, preview.argv, {
    timeoutMs: preview.timeoutMs,
    ...(signal ? { signal } : {}),
    beforeSpawn: () => {
      assertOperation(run, cwd, preview.snapshot);
    },
  });
}
