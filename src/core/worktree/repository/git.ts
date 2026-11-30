import type { CommandResult, RunLocalCommand } from '../platform/contracts.js';

/** Read-only Git queries stay well under one second on local repositories. */
export const GIT_TIMEOUT_MS = 5_000;
export const GIT_MAX_BUFFER = 4 * 1024 * 1024;

/**
 * Dispatch one Git argv through the injected runner.
 * `env` entries are overrides for the child environment; process launch, timeouts
 * and signal handling belong to the runner.
 */
export function runGit(run: RunLocalCommand, cwd: string, argv: readonly string[]): CommandResult {
  return run('git', argv, {
    cwd,
    timeoutMs: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    env: { GIT_OPTIONAL_LOCKS: '0' },
  });
}

/** Run a Git query that must succeed and return its stdout without one trailing newline. */
export function gitText(run: RunLocalCommand, cwd: string, argv: readonly string[]): string {
  const result = runGit(run, cwd, argv);
  if (result.code !== 0) {
    throw new Error(`git ${argv.join(' ')} exited with code ${result.code}: ${firstDiagnosticLine(result)}`);
  }
  return stripTrailingNewline(result.stdout);
}

export function stripTrailingNewline(value: string): string {
  return value.replace(/\r?\n$/u, '');
}

function firstDiagnosticLine(result: CommandResult): string {
  const line = `${result.stderr}\n${result.stdout}`
    .split(/\r?\n/u)
    .map((part) => part.trim())
    .find(Boolean);
  return line ?? 'no diagnostic output';
}
