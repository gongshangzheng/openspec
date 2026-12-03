import { spawnSync } from 'node:child_process';
import * as path from 'node:path';

/** Backends that can receive a visible handoff. */
export type HandoffBackend = 'herdr-desktop' | 'herdr-tui' | 'orca';

/** Where the new terminal becomes visible. */
export type HandoffPlace = 'tab' | 'right' | 'down';

const PLACES: readonly HandoffPlace[] = ['tab', 'right', 'down'];

export function parseHandoffPlace(value: string | undefined): HandoffPlace | undefined {
  if (value === undefined) return undefined;
  if ((PLACES as readonly string[]).includes(value)) return value as HandoffPlace;
  throw new HandoffError(
    'host_unsupported',
    `Unknown handoff placement: ${value}`,
    { hint: `Use one of ${PLACES.join(', ')}.` }
  );
}

export function parseHandoffBackend(value: string | undefined): HandoffBackend | undefined {
  if (value === undefined) return undefined;
  if (value === 'herdr-desktop' || value === 'herdr-tui' || value === 'orca') return value;
  throw new HandoffError('host_unsupported', `Unknown handoff host: ${value}`, {
    hint: 'Use herdr-desktop, herdr-tui, or orca.',
  });
}

/** The environment variables each supported host uses to identify itself. */
export interface HandoffEnvironment {
  readonly HC_TERMINAL_ID?: string;
  readonly HERDR_ENV?: string;
  readonly HERDR_PANE_ID?: string;
  readonly ORCA_STRUCTURED_SESSION?: string;
  readonly ORCA_AGENT_SESSION_ID?: string;
}

export type HandoffFailureCode =
  | 'host_unsupported'
  | 'host_cli_unavailable'
  | 'placement_failed'
  | 'brief_not_delivered';

export interface HandoffFailureOptions {
  readonly steps?: readonly string[];
  readonly failedStep?: string;
  readonly hint?: string;
}

/** Failure raised by any handoff step; carries a stable code and the steps already taken. */
export class HandoffError extends Error {
  readonly code: HandoffFailureCode;
  readonly steps: readonly string[];
  readonly failedStep?: string;
  readonly diagnostic: { code: HandoffFailureCode; message: string; fix?: string };

  constructor(code: HandoffFailureCode, message: string, options: HandoffFailureOptions = {}) {
    super(message);
    this.name = 'HandoffError';
    this.code = code;
    this.steps = options.steps ?? [];
    this.failedStep = options.failedStep;
    this.diagnostic = { code, message, ...(options.hint === undefined ? {} : { fix: options.hint }) };
  }
}

/**
 * Pick the backend from the caller's environment, never from which binaries happen
 * to be installed. An explicit request wins over detection.
 */
export function detectHandoffBackend(
  env: HandoffEnvironment,
  requested?: HandoffBackend
): HandoffBackend {
  if (requested) return requested;
  // A legacy pane nested inside a Herdr Desktop terminal inherits HC_TERMINAL_ID,
  // so the innermost host wins: the legacy marker is the more specific one.
  if (env.HERDR_ENV === '1' || env.HERDR_PANE_ID) return 'herdr-tui';
  if (env.HC_TERMINAL_ID) return 'herdr-desktop';
  if (env.ORCA_STRUCTURED_SESSION === '1' || env.ORCA_AGENT_SESSION_ID) return 'orca';
  throw new HandoffError(
    'host_unsupported',
    'No supported terminal host identifies this session, so a visible handoff cannot start.',
    {
      hint:
        'Run the switch inside Herdr Desktop, a Herdr pane, or an Orca structured chat, ' +
        'or pass --handoff-host to choose one explicitly.',
    }
  );
}

/** Successful handoff: enough identifiers to inspect the new terminal afterwards. */
export interface HandoffReceipt {
  readonly backend: 'herdr-desktop' | 'herdr-tui';
  readonly target: string;
  readonly agent: string;
  readonly name: string;
  readonly place: string;
  readonly terminal?: string;
  readonly tab?: string;
  readonly space?: string;
  readonly briefDelivered: boolean;
}

/** Everything a backend needs to execute a plan. */
export interface HostHandoffDeps {
  readonly run: RunHostCommand;
  readonly env: HandoffEnvironment;
  readonly cwd: string;
  /** Sleep seam for bounded host polling; tests pass a no-op. */
  readonly wait?: (ms: number) => void;
}

/** Default sleep used between host polls. */
export function defaultHostWait(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface HostCommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Execute one host CLI call. Injectable so tests can drive the sequence deterministically. */
export type RunHostCommand = (
  executable: string,
  argv: readonly string[],
  options: { readonly cwd: string; readonly timeoutMs?: number }
) => HostCommandResult;

const HOST_TIMEOUT_MS = 30_000;
const HOST_MAX_BUFFER = 4 * 1024 * 1024;

/** Default executor: no shell, PATH lookup, captured output. */
export const runHostCommand: RunHostCommand = (executable, argv, options) => {
  const result = spawnSync(executable, [...argv], {
    cwd: options.cwd,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? HOST_TIMEOUT_MS,
    maxBuffer: HOST_MAX_BUFFER,
    shell: false,
  });
  if (result.error) {
    const failure = result.error as NodeJS.ErrnoException;
    if (failure.code === 'ENOENT') {
      throw new HandoffError('host_cli_unavailable', `Host command not found on PATH: ${executable}`, {
        hint: 'Install the host CLI or run the switch from a host that provides it.',
      });
    }
    throw new HandoffError('placement_failed', `Host command failed: ${executable}: ${failure.message}`);
  }
  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
};

export function runHostJson(
  run: RunHostCommand,
  executable: string,
  argv: readonly string[],
  options: {
    readonly cwd: string;
    readonly code: HandoffFailureCode;
    readonly step: string;
    readonly steps: readonly string[];
    readonly timeoutMs?: number;
  }
): Record<string, unknown> {
  const result = run(executable, argv, {
    cwd: options.cwd,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  if (result.code !== 0) {
    throw new HandoffError(
      options.code,
      `${executable} ${argv[0] ?? ''} failed with exit code ${result.code}: ${(result.stderr || result.stdout).trim() || 'no output'}`,
      { steps: [...options.steps, options.step], failedStep: options.step }
    );
  }
  const parsed = parseJsonObject(result.stdout);
  if (!parsed) {
    throw new HandoffError(options.code, `${executable} ${argv[0] ?? ''} did not return JSON.`, {
      steps: [...options.steps, options.step],
      failedStep: options.step,
    });
  }
  return parsed;
}

/** Run one host call that answers with plain text or nothing at all. */
export function runHostOk(
  run: RunHostCommand,
  executable: string,
  argv: readonly string[],
  options: {
    readonly cwd: string;
    readonly code: HandoffFailureCode;
    readonly step: string;
    readonly steps: readonly string[];
    readonly timeoutMs?: number;
  }
): string {
  const result = run(executable, argv, {
    cwd: options.cwd,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  if (result.code !== 0) {
    throw new HandoffError(
      options.code,
      `${executable} ${argv[0] ?? ''} failed with exit code ${result.code}: ${(result.stderr || result.stdout).trim() || 'no output'}`,
      { steps: [...options.steps, options.step], failedStep: options.step }
    );
  }
  return result.stdout;
}

export function parseJsonObject(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Callers decide whether a non-JSON answer is an error.
  }
  return undefined;
}

/** Path equality that tolerates symlinked roots such as macOS /var -> /private/var. */
export function sameDirectory(left: string, right: string): boolean {
  return path.resolve(left) === path.resolve(right);
}
