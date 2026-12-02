import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import { listCheckouts } from '../../../src/core/worktree/repository/checkouts.js';
import { readWorktreeIdentity } from '../../../src/core/worktree/repository/identity.js';
import {
  inspectWorktrees,
  normalizeWorktreePath,
  selectWorktreeTarget,
} from '../../../src/core/worktree/repository/targets.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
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

  it('lists checkouts, inspects status, and resolves targets by branch or path', () => {
    const { mainDir, linkedDir } = setupRepo();

    const checkouts = listCheckouts(runLocalCommand, mainDir);
    expect(checkouts.length).toBe(2);
    expect(checkouts[0].main).toBe(true);
    expect(checkouts[1].branch).toBe('feat/alpha');

    const byBranch = selectWorktreeTarget(runLocalCommand, mainDir, 'feat/alpha');
    expect(byBranch.path).toBe(linkedDir);

    const byPath = selectWorktreeTarget(runLocalCommand, mainDir, linkedDir);
    expect(byPath.record.branch).toBe('feat/alpha');

    writeFileSync(path.join(linkedDir, 'dirty.txt'), 'change');
    const overview = inspectWorktrees(runLocalCommand, linkedDir);
    expect(overview.current).toBe(linkedDir);
    expect(overview.worktrees.find((w) => realpathSync.native(w.path) === mainDir)).toMatchObject({
      state: 'clean',
      current: false,
    });
    expect(overview.worktrees.find((w) => realpathSync.native(w.path) === linkedDir)).toMatchObject({
      state: 'dirty',
      current: true,
    });

    const identity = readWorktreeIdentity(runLocalCommand, linkedDir, 'repo', 'task-1');
    expect(identity.mainCheckout).toBe(mainDir);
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
});
