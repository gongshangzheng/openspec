import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import { listCheckouts } from '../../../src/core/worktree/repository/checkouts.js';
import { readWorktreeIdentity } from '../../../src/core/worktree/repository/identity.js';
import {
  checkBranchMerged,
  formatOriginSyncHints,
  originSyncHints,
} from '../../../src/core/worktree/repository/merge-check.js';
import {
  inspectWorktrees,
  normalizeWorktreePath,
  selectWorktreeTarget,
} from '../../../src/core/worktree/repository/targets.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function samePath(left: string, right: string): boolean {
  return normalizeWorktreePath(realpathSync(left)) === normalizeWorktreePath(realpathSync(right));
}

describe('worktree repository topology and targets', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupRepo(): { mainDir: string; linkedDir: string } {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-repo-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'main');
    const linkedDir = path.join(base, 'wt-feat');

    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Test\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'init');
    git(mainDir, 'worktree', 'add', '-b', 'feat/alpha', linkedDir);
    return { mainDir, linkedDir };
  }

  function setupMergeRepo(): string {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'openspec-wt-merge-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'main');
    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Test\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'init');
    return mainDir;
  }

  function commitFile(cwd: string, name: string, body: string, message: string): string {
    writeFileSync(path.join(cwd, name), body);
    git(cwd, 'add', name);
    git(cwd, 'commit', '-m', message);
    return git(cwd, 'rev-parse', 'HEAD');
  }

  it('lists checkouts, inspects status, and resolves targets by branch or path', () => {
    const { mainDir, linkedDir } = setupRepo();

    const checkouts = listCheckouts(runLocalCommand, mainDir);
    expect(checkouts.length).toBe(2);
    expect(checkouts[0].main).toBe(true);
    expect(checkouts[1].branch).toBe('feat/alpha');

    const byBranch = selectWorktreeTarget(runLocalCommand, mainDir, 'feat/alpha');
    expect(samePath(byBranch.path, linkedDir)).toBe(true);

    const byPath = selectWorktreeTarget(runLocalCommand, mainDir, linkedDir);
    expect(byPath.record.branch).toBe('feat/alpha');

    writeFileSync(path.join(linkedDir, 'dirty.txt'), 'change');
    const overview = inspectWorktrees(runLocalCommand, linkedDir);
    expect(samePath(overview.current, linkedDir)).toBe(true);
    expect(overview.worktrees.find((w) => samePath(w.path, mainDir))).toMatchObject({
      state: 'clean',
      current: false,
    });
    expect(overview.worktrees.find((w) => samePath(w.path, linkedDir))).toMatchObject({
      state: 'dirty',
      current: true,
    });

    const identity = readWorktreeIdentity(runLocalCommand, linkedDir, 'repo', 'task-1');
    expect(samePath(identity.mainCheckout, mainDir)).toBe(true);
    expect(identity.branch).toBe('feat/alpha');
  });

  it('throws explicit errors outside git repos or for missing targets and normalizes Windows paths', () => {
    const { mainDir } = setupRepo();
    const outsideDir = mkdtempSync(path.join(tmpdir(), 'openspec-non-git-'));
    tempDirs.push(outsideDir);

    expect(() => listCheckouts(runLocalCommand, outsideDir)).toThrow(/git/i);
    expect(() => selectWorktreeTarget(runLocalCommand, mainDir, 'nonexistent')).toThrow(
      /No unique registered worktree/
    );

    expect(normalizeWorktreePath('C:\\Repo\\WorkTree\\..\\Main', 'win32')).toBe('c:\\repo\\main');
  });

  it('classifies ordinary merges by ancestry', () => {
    const mainDir = setupMergeRepo();
    git(mainDir, 'checkout', '-b', 'feat/alpha');
    commitFile(mainDir, 'alpha.txt', 'alpha\n', 'alpha');
    git(mainDir, 'checkout', 'main');
    git(mainDir, 'merge', '--no-ff', 'feat/alpha', '-m', 'merge alpha');

    const check = checkBranchMerged(runLocalCommand, mainDir, 'feat/alpha', 'main');
    expect(check.state).toBe('merged-by-ancestry');
    expect(check.diagnostic).toMatch(/contained/u);
  });

  it('classifies a GitHub-style squash merge by patch equivalence', () => {
    const mainDir = setupMergeRepo();
    git(mainDir, 'checkout', '-b', 'feat/squash');
    commitFile(mainDir, 'one.txt', 'one\n', 'one');
    commitFile(mainDir, 'two.txt', 'two\n', 'two');
    git(mainDir, 'checkout', 'main');
    git(mainDir, 'merge', '--squash', 'feat/squash');
    git(mainDir, 'commit', '-m', 'squash feat/squash');

    const check = checkBranchMerged(runLocalCommand, mainDir, 'feat/squash', 'main');
    expect(check.state).toBe('merged-by-patch');
    expect(check.diagnostic).toMatch(/equivalent to target commit/u);
  });

  it('classifies a rebased merge with rewritten commits by patch equivalence', () => {
    const mainDir = setupMergeRepo();
    git(mainDir, 'checkout', '-b', 'feat/rebase');
    const first = commitFile(mainDir, 'first.txt', 'first\n', 'first');
    const second = commitFile(mainDir, 'second.txt', 'second\n', 'second');
    git(mainDir, 'checkout', 'main');
    commitFile(mainDir, 'main.txt', 'main\n', 'main moves');
    git(mainDir, 'cherry-pick', first, second);
    expect(git(mainDir, 'rev-parse', 'feat/rebase')).not.toBe(git(mainDir, 'rev-parse', 'main'));

    const check = checkBranchMerged(runLocalCommand, mainDir, 'feat/rebase', 'main');
    expect(check.state).toBe('merged-by-patch');
    expect(check.diagnostic).toMatch(/equivalent patch/u);
  });

  it('classifies an unmerged branch as not merged', () => {
    const mainDir = setupMergeRepo();
    git(mainDir, 'checkout', '-b', 'feat/open');
    commitFile(mainDir, 'open.txt', 'open\n', 'open');
    git(mainDir, 'checkout', 'main');

    const check = checkBranchMerged(runLocalCommand, mainDir, 'feat/open', 'main');
    expect(check.state).toBe('not-merged');
    expect(check.diagnostic).toMatch(/not present/u);
  });

  it('reports local origin ahead and behind hints without touching the network', () => {
    const mainDir = setupMergeRepo();
    const base = git(mainDir, 'rev-parse', 'HEAD');
    git(mainDir, 'checkout', '-b', 'feat/origin');
    commitFile(mainDir, 'task.txt', 'task\n', 'task');
    git(mainDir, 'checkout', 'main');
    git(mainDir, 'checkout', '-b', 'tmp-origin-main');
    const remoteMain = commitFile(mainDir, 'remote.txt', 'remote\n', 'remote main');
    git(mainDir, 'checkout', 'main');
    git(mainDir, 'update-ref', 'refs/remotes/origin/main', remoteMain);
    git(mainDir, 'update-ref', 'refs/remotes/origin/feat/origin', base);
    expect(git(mainDir, 'remote')).toBe('');

    const hints = originSyncHints(runLocalCommand, mainDir, 'main', 'feat/origin');
    expect(hints.target).toMatchObject({
      state: 'compared',
      localAhead: 0,
      remoteAhead: 1,
    });
    expect(hints.task).toMatchObject({
      state: 'compared',
      localAhead: 1,
      remoteAhead: 0,
    });
    const text = formatOriginSyncHints(hints);
    expect(text).toContain('目标分支 main 本地领先 0、落后 1');
    expect(text).toContain('任务分支 feat/origin 本地领先 1、落后 0');
  });
});
