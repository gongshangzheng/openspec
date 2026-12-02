import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyBatchRemoval,
  previewBatchRemoval,
} from '../../../src/core/worktree/local/batch-removal.js';
import {
  previewConfig,
  readConfigSnapshot,
  saveConfig,
  type WorktreeConfig,
} from '../../../src/core/worktree/local/config.js';
import {
  branchForWorktreeName,
  createWorktree,
  planWorktreeCreate,
} from '../../../src/core/worktree/local/create.js';
import { removeCurrentWorktree } from '../../../src/core/worktree/local/current-removal.js';
import { confirmPython, verifyPython } from '../../../src/core/worktree/local/python-trust.js';
import { applyLocalRemoval, previewLocalRemoval } from '../../../src/core/worktree/local/remove.js';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import { listCheckouts } from '../../../src/core/worktree/repository/checkouts.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

describe('worktree local lifecycle', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupMainRepo(): { base: string; mainDir: string; agentDir: string } {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-local-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'repo');
    const agentDir = path.join(base, 'agent');
    const worktreesRoot = path.join(base, 'worktrees');
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(worktreesRoot, { recursive: true });
    writeFileSync(path.join(agentDir, 'pi-worktree.json'), JSON.stringify({ worktreeRoot: worktreesRoot }));

    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Repo\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'initial');
    return { base, mainDir, agentDir };
  }

  function makeConfig(mainDir: string, worktreeDir: string, branch: string, task: string): WorktreeConfig {
    return {
      version: 1,
      revision: 1,
      repository: 'repo',
      task,
      branch,
      local: {
        worktree: worktreeDir,
        mainCheckout: mainDir,
        mainPython: null,
        python: null,
      },
      paths: [],
      checks: {
        dependencyFiles: [],
        projectModules: [],
        requiredEnvNames: [],
        resourceAdapter: null,
      },
      status: {
        provisioning: 'ready',
        verification: 'none',
      },
    };
  }

  it('creates a worktree, saves config, and removes it locally', () => {
    const { mainDir, agentDir } = setupMainRepo();
    const branch = branchForWorktreeName('alpha-task');
    const plan = planWorktreeCreate(runLocalCommand, mainDir, agentDir, branch);
    const created = createWorktree(runLocalCommand, mainDir, agentDir, plan, 'approved');
    expect(created.branch).toBe('feat/alpha-task');
    expect(existsSync(created.root)).toBe(true);

    const cfg = makeConfig(mainDir, created.root, created.branch, 'alpha-task');
    const cfgPreview = previewConfig(runLocalCommand, created.root, cfg);
    saveConfig(runLocalCommand, created.root, cfgPreview, 'approved');
    expect(readConfigSnapshot(created.root).config?.task).toBe('alpha-task');

    if (process.platform !== 'darwin') {
      expect(() => previewLocalRemoval(runLocalCommand, cfg)).toThrow(/local removal is unsupported/);
      expect(existsSync(created.root)).toBe(true);
      return;
    }

    const removalPreview = previewLocalRemoval(runLocalCommand, cfg);
    expect(() => applyLocalRemoval(runLocalCommand, cfg, removalPreview, 'cancelled')).toThrow(/not confirmed/);
    applyLocalRemoval(runLocalCommand, cfg, removalPreview, 'approved');
    expect(existsSync(created.root)).toBe(false);
    expect(listCheckouts(runLocalCommand, mainDir)).toHaveLength(1);
  });

  it('supports current-worktree removal and batch removal while refusing unconfirmed execution', async () => {
    const { mainDir, agentDir } = setupMainRepo();
    const planA = planWorktreeCreate(runLocalCommand, mainDir, agentDir, branchForWorktreeName('batch-a'));
    const wtA = createWorktree(runLocalCommand, mainDir, agentDir, planA, 'approved');
    const planB = planWorktreeCreate(runLocalCommand, mainDir, agentDir, branchForWorktreeName('batch-b'));
    const wtB = createWorktree(runLocalCommand, mainDir, agentDir, planB, 'approved');

    if (process.platform !== 'darwin') {
      expect(() => previewBatchRemoval(runLocalCommand, mainDir, [
        { target: wtA.branch, reason: 'cleanup a' },
        { target: wtB.branch, reason: 'cleanup b' },
      ])).toThrow(/local removal is unsupported/);
      await expect(removeCurrentWorktree(
        runLocalCommand, wtA.root, { previewOnly: false },
        async () => { throw new Error('unsupported removal must not request approval'); },
        () => {}
      )).rejects.toThrow(/local removal is unsupported/);
      expect(existsSync(wtA.root)).toBe(true);
      expect(existsSync(wtB.root)).toBe(true);
      return;
    }

    // Mark wtB dirty first -> batch preview catches blocker
    writeFileSync(path.join(wtB.root, 'dirty.txt'), 'uncommitted');
    const blockedPlan = previewBatchRemoval(runLocalCommand, mainDir, [
      { target: wtA.branch, reason: 'cleanup a' },
      { target: wtB.branch, reason: 'cleanup b' },
    ]);
    expect(blockedPlan.ready).toBe(false);
    expect(blockedPlan.rows[1].blocker).toMatch(/modified, untracked/i);
    expect(() => applyBatchRemoval(runLocalCommand, blockedPlan, 'approved', () => {})).toThrow(
      /explicitly approved batch is required/
    );

    // Clean wtB, preview again, remove batch
    rmSync(path.join(wtB.root, 'dirty.txt'));
    const readyPlan = previewBatchRemoval(runLocalCommand, mainDir, [
      { target: wtA.branch, reason: 'cleanup a' },
      { target: wtB.branch, reason: 'cleanup b' },
    ]);
    expect(readyPlan.ready).toBe(true);
    const batchResults = applyBatchRemoval(runLocalCommand, readyPlan, 'approved', () => {});
    expect(batchResults.every((r) => r.state === 'removed')).toBe(true);

    // Current-worktree removal
    const planC = planWorktreeCreate(runLocalCommand, mainDir, agentDir, branchForWorktreeName('cur-c'));
    const wtC = createWorktree(runLocalCommand, mainDir, agentDir, planC, 'approved');
    const cfgC = makeConfig(mainDir, wtC.root, wtC.branch, 'cur-c');
    saveConfig(runLocalCommand, wtC.root, previewConfig(runLocalCommand, wtC.root, cfgC), 'approved');

    const res = await removeCurrentWorktree(
      runLocalCommand,
      wtC.root,
      { previewOnly: false },
      async () => 'approved',
      () => {}
    );
    expect(res.state).toBe('ok');
    expect(existsSync(wtC.root)).toBe(false);
  }, 30_000);

  it('rejects unconfirmed python trust and missing interpreter configuration', () => {
    const { mainDir } = setupMainRepo();
    const cfg = makeConfig(mainDir, mainDir, 'main', 'main-task');
    expect(() => confirmPython(cfg, 'cancelled')).toThrow(/not confirmed/);
    expect(() => confirmPython(cfg, 'approved')).toThrow(/not configured/);
    expect(() => verifyPython(cfg, {} as never)).toThrow(/not configured/);
  });
});
