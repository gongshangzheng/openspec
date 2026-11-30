import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CommandResult, LocalCommand, RunLocalCommand } from './contracts.js';

export interface BoundedProcessOptions {
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxBuffer: number;
  readonly env?: Readonly<Record<string, string>>;
}

export interface CommandLaunch {
  readonly executable: string;
  readonly argvPrefix: readonly string[];
}

export interface ResolveLocalCommandOptions {
  /** Test seam and explicit host configuration; normally the local package bin entry is used. */
  readonly openspecEntry?: string | null;
  readonly platform?: NodeJS.Platform;
}

const localCommands: readonly LocalCommand[] = ['git', 'openspec'];

function isAbsoluteFor(platform: NodeJS.Platform, value: string): boolean {
  return platform === 'win32' ? nodePath.win32.isAbsolute(value) : nodePath.posix.isAbsolute(value);
}

function pinnedOpenSpecEntry(): string {
  const entry = nodePath.resolve(
    nodePath.dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    '..',
    '..',
    'bin',
    'openspec.js'
  );
  if (!statSync(entry).isFile()) {
    throw new Error(`Pinned OpenSpec entry is not a regular file: ${entry}`);
  }
  return entry;
}

function validateOpenSpecEntry(platform: NodeJS.Platform, entry: string | null): string {
  if (!entry) {
    throw new Error(
      platform === 'win32'
        ? 'OpenSpec Node entry is unavailable; refusing to launch a .cmd or shell wrapper'
        : 'OpenSpec Node entry is unavailable'
    );
  }
  if (entry.includes('\0')) throw new Error('OpenSpec entry contains a NUL byte');
  if (!isAbsoluteFor(platform, entry)) throw new Error(`OpenSpec entry must be an absolute path: ${entry}`);
  if (/\.(?:cmd|bat)$/iu.test(entry)) throw new Error(`OpenSpec entry must not be a shell wrapper: ${entry}`);
  if (!/\.(?:js|mjs|cjs)$/iu.test(entry)) {
    throw new Error(`OpenSpec entry must be a Node module, not a shell wrapper: ${entry}`);
  }
  return entry;
}

/**
 * Resolve a fixed executable and argv prefix. Windows never receives user input through a shell;
 * OpenSpec is invoked as Node with the local package bin module entry.
 */
export function resolveLocalCommand(
  command: LocalCommand,
  options: ResolveLocalCommandOptions = {}
): CommandLaunch {
  if (!localCommands.includes(command)) throw new Error(`Unsupported local command: ${String(command)}`);
  const platform = options.platform ?? process.platform;
  if (command === 'git') return { executable: 'git', argvPrefix: [] };
  const configured = options.openspecEntry === undefined ? pinnedOpenSpecEntry() : options.openspecEntry;
  return { executable: process.execPath, argvPrefix: [validateOpenSpecEntry(platform, configured)] };
}

function assertBoundedOptions(options: BoundedProcessOptions): void {
  if (!nodePath.isAbsolute(options.cwd)) throw new Error(`Command working directory must be absolute: ${options.cwd}`);
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1) {
    throw new Error('Command timeout must be a positive integer in milliseconds');
  }
  if (!Number.isInteger(options.maxBuffer) || options.maxBuffer < 1) {
    throw new Error('Command maxBuffer must be a positive integer');
  }
}

/**
 * Run one executable with argv and no shell. Nonzero exits are returned; launch failure,
 * signal termination, timeout and output overflow throw.
 */
export function runBoundedProcess(
  executable: string,
  argv: readonly string[],
  options: BoundedProcessOptions
): CommandResult {
  assertBoundedOptions(options);
  if (!executable || executable.includes('\0')) throw new Error('Command executable is invalid');
  if (argv.some((argument) => argument.includes('\0'))) throw new Error('Command argument contains a NUL byte');
  const result = spawnSync(executable, [...argv], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    encoding: 'utf8',
    timeout: options.timeoutMs,
    maxBuffer: options.maxBuffer,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === 'ETIMEDOUT') throw new Error(`Command timed out after ${options.timeoutMs}ms`, { cause: result.error });
    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new Error(`Command output exceeded maxBuffer of ${options.maxBuffer}`, { cause: result.error });
    }
    throw new Error(`Failed to launch command: ${result.error.message}`, { cause: result.error });
  }
  if (result.signal) throw new Error(`Command terminated by signal ${result.signal}`);
  if (result.status === null) throw new Error('Command did not return an exit code');
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** Contract adapter used by Git and OpenSpec callers. */
export const runLocalCommand: RunLocalCommand = (command, argv, options) => {
  const launch = resolveLocalCommand(command);
  const env = command === 'git' ? { GIT_OPTIONAL_LOCKS: '0', ...options.env } : options.env;
  return runBoundedProcess(launch.executable, [...launch.argvPrefix, ...argv], {
    cwd: options.cwd,
    timeoutMs: options.timeoutMs,
    maxBuffer: options.maxBuffer,
    ...(env ? { env } : {}),
  });
};
