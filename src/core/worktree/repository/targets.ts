import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve, win32, posix } from 'node:path';
import type { RunLocalCommand, WorktreeCheckout, WorktreeTarget } from '../platform/contracts.js';
import { readConfigSnapshot } from '../local/config.js';
import { commonDirectory, currentRoot, listCheckouts } from './checkouts.js';
import { gitText } from './git.js';

export type WorktreeState = 'clean' | 'dirty' | 'unknown';

export interface WorktreeInspection extends WorktreeCheckout {
  readonly current: boolean;
  readonly state: WorktreeState;
  readonly config: {
    readonly change: string | null;
    readonly defaultRemote: string | null;
    readonly remotes: readonly string[];
  } | null;
  readonly error?: string;
}

export interface WorktreeOverview {
  readonly current: string;
  readonly worktrees: readonly WorktreeInspection[];
}

export function normalizeWorktreePath(
  value: string,
  platform: NodeJS.Platform = process.platform
): string {
  const resolved = platform === 'win32' ? win32.resolve(value) : posix.resolve(value);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function canonicalOrResolved(value: string): string {
  try {
    return realpathSync.native(value);
  } catch {
    return resolve(value);
  }
}

/** Confirm a listed record still resolves to the shared repository and return its canonical path. */
function verifyCheckout(run: RunLocalCommand, record: WorktreeCheckout, repository: string): string {
  if (record.bare || record.prunable) {
    throw new Error('Target worktree is bare or prunable; repair it before retrying');
  }
  const checkoutPath = realpathSync.native(record.path);
  if (currentRoot(run, checkoutPath) !== checkoutPath || commonDirectory(run, checkoutPath) !== repository) {
    throw new Error('Worktree repository identity does not match');
  }
  return checkoutPath;
}

/** Select the one registered worktree whose exact branch or absolute path is `selector`. */
export function selectWorktreeTarget(run: RunLocalCommand, cwd: string, selector: string): WorktreeTarget {
  if (!selector.trim()) throw new Error('Supply a registered worktree branch or absolute path');
  const selectorNormalized = isAbsolute(selector)
    ? normalizeWorktreePath(canonicalOrResolved(selector))
    : undefined;
  const matches = listCheckouts(run, cwd).filter(
    (entry) =>
      entry.path === selector ||
      entry.branch === selector ||
      (selectorNormalized !== undefined &&
        normalizeWorktreePath(canonicalOrResolved(entry.path)) === selectorNormalized)
  );
  if (matches.length !== 1) {
    throw new Error('No unique registered worktree matches that exact branch or path');
  }
  const record = matches[0];
  const source = currentRoot(run, cwd);
  const repository = commonDirectory(run, source);
  const targetPath = verifyCheckout(run, record, repository);
  const { dev, ino } = statSync(targetPath, { bigint: true });
  return { source, path: targetPath, repository, directory: `${dev}:${ino}`, record };
}

/** Re-resolve a confirmed target and fail when the source, branch, path or commit moved. */
export function assertWorktreeTarget(run: RunLocalCommand, cwd: string, target: WorktreeTarget): void {
  const current = selectWorktreeTarget(run, cwd, target.record.path);
  if (JSON.stringify(current) !== JSON.stringify(target)) {
    throw new Error('Worktree target or source changed after confirmation; select again');
  }
}

/**
 * Read-only view of every registered checkout. Individual failures stay visible as
 * `unknown` with the Git or filesystem diagnostic instead of collapsing to success.
 */
export function inspectWorktrees(run: RunLocalCommand, cwd: string): WorktreeOverview {
  const current = currentRoot(run, cwd);
  const repository = commonDirectory(run, current);
  const currentNormalized = normalizeWorktreePath(current);
  const worktrees = listCheckouts(run, cwd).map((record): WorktreeInspection => {
    try {
      const checkoutPath = verifyCheckout(run, record, repository);
      const state = gitText(run, checkoutPath, [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
      ])
        ? 'dirty'
        : 'clean';
      const config = readConfigSnapshot(checkoutPath).config;
      return {
        ...record,
        current: checkoutPath === current,
        state,
        config: config
          ? {
              change: config.change ?? null,
              defaultRemote: config.defaultRemote ?? null,
              remotes: config.remotes ? Object.keys(config.remotes) : [],
            }
          : null,
      };
    } catch (error) {
      return {
        ...record,
        current: normalizeWorktreePath(resolve(record.path)) === currentNormalized,
        state: 'unknown',
        config: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
  return { current, worktrees };
}
