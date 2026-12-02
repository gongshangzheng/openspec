import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { RunLocalCommand, WorktreeIdentity } from '../platform/contracts.js';
import { commonDirectory, currentRoot, listCheckouts } from './checkouts.js';
import { gitText, runGit, stripTrailingNewline } from './git.js';

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const COMMIT_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

export function assertSafeId(value: string, label: string): string {
  if (!SAFE_ID.test(value) || value === '.' || value === '..') throw new Error(`invalid ${label}`);
  return value;
}

/**
 * Read the identity of the checkout at `cwd` without mutating the repository.
 * A linked checkout reports the main checkout and the shared Git directory it belongs to.
 */
export function readWorktreeIdentity(
  run: RunLocalCommand,
  cwd: string,
  repository: string,
  task: string
): WorktreeIdentity {
  assertSafeId(repository, 'repository');
  assertSafeId(task, 'task');
  const worktree = currentRoot(run, cwd);
  const commonDir = commonDirectory(run, cwd);
  const [mainRecord] = listCheckouts(run, cwd);
  if (mainRecord.bare) throw new Error('bare or missing main worktree is unsupported');
  const mainCheckout = realpathSync.native(mainRecord.path);
  assertSeparateGitDirectoryUnsupported(mainCheckout, commonDir);
  const branch = currentBranch(run, cwd);
  const sha = gitText(run, cwd, ['rev-parse', '--verify', 'HEAD']);
  if (!COMMIT_SHA.test(sha)) throw new Error('Git returned an invalid HEAD commit');
  return { worktree, mainCheckout, commonDir, branch, sha, repository, task };
}

function assertSeparateGitDirectoryUnsupported(mainCheckout: string, commonDir: string): void {
  const mainGitDir = join(mainCheckout, '.git');
  try {
    if (!lstatSync(mainGitDir).isDirectory() || realpathSync.native(mainGitDir) !== commonDir) {
      throw new Error('separate git directory is unsupported');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('separate git directory is unsupported');
    }
    throw error;
  }
}

function currentBranch(run: RunLocalCommand, cwd: string): string {
  const result = runGit(run, cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (result.code !== 0) throw new Error('worktree has no branch; detached HEAD is unsupported here');
  const branch = stripTrailingNewline(result.stdout);
  if (!branch) throw new Error('Git returned an empty branch name');
  return branch;
}
