import { realpathSync } from 'node:fs';
import type { RunLocalCommand, WorktreeCheckout } from '../platform/contracts.js';
import { gitText } from './git.js';

const BRANCH_PREFIX = 'refs/heads/';

/**
 * Parse `git worktree list --porcelain -z` output.
 * Records are NUL-terminated and separated by an extra NUL; fields inside a record
 * are NUL-separated, so paths with spaces or newlines stay unambiguous.
 */
export function parseWorktreeList(raw: string): WorktreeCheckout[] {
  const records = raw
    .split('\0\0')
    .filter(Boolean)
    .map((entry, index) => {
      const [root, ...fields] = entry.split('\0');
      if (!root.startsWith('worktree ')) throw new Error('Git returned a malformed worktree record');
      const value = (key: string) =>
        fields.find((field) => field.startsWith(`${key} `))?.slice(key.length + 1);
      const has = (key: string) => fields.some((field) => field === key || field.startsWith(`${key} `));
      const ref = value('branch');
      return {
        path: root.slice('worktree '.length),
        branch: ref?.startsWith(BRANCH_PREFIX) ? ref.slice(BRANCH_PREFIX.length) : null,
        head: value('HEAD') ?? null,
        main: index === 0,
        bare: has('bare'),
        detached: has('detached'),
        locked: has('locked'),
        prunable: has('prunable'),
      };
    });
  if (!records.length) throw new Error('Git did not return any registered worktrees');
  return records;
}

/** Read every Git-registered worktree visible from `cwd`, main worktree first. */
export function listCheckouts(run: RunLocalCommand, cwd: string): WorktreeCheckout[] {
  return parseWorktreeList(gitText(run, cwd, ['worktree', 'list', '--porcelain', '-z']));
}

/** Canonical top-level directory of the checkout containing `cwd`. */
export function currentRoot(run: RunLocalCommand, cwd: string): string {
  return realpathSync.native(gitText(run, cwd, ['rev-parse', '--show-toplevel']));
}

/** Canonical Git directory shared by every checkout of the repository. */
export function commonDirectory(run: RunLocalCommand, cwd: string): string {
  return realpathSync.native(gitText(run, cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
}
