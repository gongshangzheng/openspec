import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as globalConfigModule from '../../../src/core/global-config.js';
import {
  applyBatchRemoval,
  previewBatchRemoval,
} from '../../../src/core/worktree/local/batch-removal.js';
import {
  commonDirFor,
  configStorePath,
  previewConfig,
  readConfigSnapshot,
  saveConfig,
  type WorktreeConfig,
} from '../../../src/core/worktree/local/config.js';
import {
  branchForWorktreeName,
  createWorktree,
  initialWorktreeConfig,
  planWorktreeCreate,
  projectBranchPrefix,
  resolveWorktreeRoot,
} from '../../../src/core/worktree/local/create.js';
import { removeCurrentWorktree } from '../../../src/core/worktree/local/current-removal.js';
import { confirmPython, verifyPython } from '../../../src/core/worktree/local/python-trust.js';
import { assertNoExternalProcesses } from '../../../src/core/worktree/local/process-scan.js';
import { applyLocalRemoval, previewLocalRemoval } from '../../../src/core/worktree/local/remove.js';
import { decideWorktreePlatformCapability } from '../../../src/core/worktree/platform-capability.js';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import { listCheckouts } from '../../../src/core/worktree/repository/checkouts.js';
import { inspectWorktrees } from '../../../src/core/worktree/repository/targets.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

const localRemovalSupported = decideWorktreePlatformCapability('local-removal').supported;

function normalizedTestPath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

describe('worktree local lifecycle', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupMainRepo(): { base: string; mainDir: string } {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-local-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'repo');
    const worktreesRoot = path.join(base, 'worktrees');
    mkdirSync(worktreesRoot, { recursive: true });
    vi.spyOn(globalConfigModule, 'getGlobalConfig').mockReturnValue({
      ...globalConfigModule.DEFAULT_CONFIG,
      worktree: { root: worktreesRoot },
    });

    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Repo\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'initial');
    return { base, mainDir };
  }

  function makeConfig(mainDir: string, worktreeDir: string, branch: string, task: string): WorktreeConfig {
    return {
      version: 2,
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
    const { mainDir } = setupMainRepo();
    const branch = branchForWorktreeName('alpha-task');
    const plan = planWorktreeCreate(runLocalCommand, mainDir, branch);
    const created = createWorktree(runLocalCommand, mainDir, plan, 'approved');
    expect(created.branch).toBe('feat/alpha-task');
    expect(existsSync(created.root)).toBe(true);

    const cfg = makeConfig(mainDir, created.root, created.branch, 'alpha-task');
    const cfgPreview = previewConfig(runLocalCommand, created.root, cfg);
    saveConfig(runLocalCommand, created.root, cfgPreview, 'approved');
    const storeFile = configStorePath(commonDirFor(created.root), created.root);
    expect(existsSync(storeFile)).toBe(true);
    expect(readConfigSnapshot(created.root).config?.task).toBe('alpha-task');

    if (!localRemovalSupported) {
      expect(() => previewLocalRemoval(runLocalCommand, cfg)).toThrow(/local removal is unsupported/);
      expect(existsSync(created.root)).toBe(true);
      return;
    }
    const removalPreview = previewLocalRemoval(runLocalCommand, cfg);
    expect(() => applyLocalRemoval(runLocalCommand, cfg, removalPreview, 'cancelled')).toThrow(/not confirmed/);
    applyLocalRemoval(runLocalCommand, cfg, removalPreview, 'approved');
    expect(existsSync(created.root)).toBe(false);
    expect(existsSync(storeFile)).toBe(false);
    expect(listCheckouts(runLocalCommand, mainDir)).toHaveLength(1);
  });

  it('stores v2 config under the git common dir and refuses the legacy file', () => {
    const { mainDir } = setupMainRepo();
    const plan = planWorktreeCreate(runLocalCommand, mainDir, branchForWorktreeName('store-v2'));
    const created = createWorktree(runLocalCommand, mainDir, plan, 'approved');
    const commonDir = commonDirFor(created.root);
    const excludePath = path.join(commonDir, 'info', 'exclude');
    const excludeBefore = existsSync(excludePath) ? readFileSync(excludePath) : null;

    const cfg = makeConfig(mainDir, created.root, created.branch, 'store-v2');
    const preview = previewConfig(runLocalCommand, created.root, cfg);
    saveConfig(runLocalCommand, created.root, preview, 'approved');

    expect(existsSync(path.join(created.root, '.worktree.json'))).toBe(false);
    expect(existsSync(excludePath) ? readFileSync(excludePath) : null).toEqual(excludeBefore);

    const storeFile = configStorePath(commonDir, created.root);
    expect(existsSync(storeFile)).toBe(true);
    expect(JSON.parse(readFileSync(storeFile, 'utf8')).version).toBe(2);
    expect(readConfigSnapshot(created.root).config).toEqual(cfg);

    expect(() => saveConfig(runLocalCommand, created.root, preview, 'approved')).toThrow(
      /configuration changed since preview/
    );

    const lockedPreview = previewConfig(runLocalCommand, created.root, { ...cfg, revision: 2 });
    const lockFile = `${storeFile}.lock`;
    writeFileSync(lockFile, '');
    expect(() => saveConfig(runLocalCommand, created.root, lockedPreview, 'approved')).toThrow(/EEXIST/);
    rmSync(lockFile);
    saveConfig(runLocalCommand, created.root, lockedPreview, 'approved');
    expect(readConfigSnapshot(created.root).config?.revision).toBe(2);

    writeFileSync(path.join(created.root, '.worktree.json'), '{"version":1}');
    expect(() => readConfigSnapshot(created.root)).toThrow(/runtime configure/);
  });

  it('resolves the four root priorities and refuses redirects into the main checkout', () => {
    const { base, mainDir } = setupMainRepo();
    const main = realpathSync(mainDir);
    const explicitRoot = path.join(base, 'explicit-root');
    const repoRoot = path.join(base, 'repo-root');
    const globalRoot = path.join(base, 'global-root');
    for (const root of [explicitRoot, repoRoot, globalRoot]) mkdirSync(root, { recursive: true });

    vi.mocked(globalConfigModule.getGlobalConfig).mockReturnValue({
      ...globalConfigModule.DEFAULT_CONFIG,
      worktree: { root: globalRoot, repoRoots: { [main]: repoRoot } },
    });
    expect(normalizedTestPath(resolveWorktreeRoot(main))).toBe(normalizedTestPath(repoRoot));
    expect(normalizedTestPath(resolveWorktreeRoot(main, explicitRoot))).toBe(
      normalizedTestPath(explicitRoot)
    );
    const explicitPlan = planWorktreeCreate(
      runLocalCommand,
      mainDir,
      branchForWorktreeName('root-explicit'),
      undefined,
      { root: explicitRoot, task: 'root-explicit' }
    );
    expect(normalizedTestPath(explicitPlan.root)).toBe(
      normalizedTestPath(path.join(explicitRoot, path.basename(mainDir), 'feat-root-explicit'))
    );

    vi.mocked(globalConfigModule.getGlobalConfig).mockReturnValue({
      ...globalConfigModule.DEFAULT_CONFIG,
      worktree: { root: globalRoot },
    });
    expect(normalizedTestPath(resolveWorktreeRoot(main))).toBe(normalizedTestPath(globalRoot));

    vi.mocked(globalConfigModule.getGlobalConfig).mockReturnValue({
      ...globalConfigModule.DEFAULT_CONFIG,
      worktree: {},
    });
    expect(normalizedTestPath(resolveWorktreeRoot(main))).toBe(
      normalizedTestPath(path.join(homedir(), '.worktrees'))
    );

    const redirect = path.join(base, 'redirect-root');
    symlinkSync(mainDir, redirect, 'dir');
    expect(() =>
      planWorktreeCreate(runLocalCommand, mainDir, branchForWorktreeName('root-redirect'), undefined, {
        root: redirect,
        task: 'root-redirect',
      })
    ).toThrow(/outside the main checkout/);
  });

  it('persists project branch prefixes, change binding, and preset paths', () => {
    const { mainDir } = setupMainRepo();
    mkdirSync(path.join(mainDir, 'openspec'), { recursive: true });
    writeFileSync(
      path.join(mainDir, 'openspec', 'config.yaml'),
      [
        'worktree:',
        '  branchPrefix: team/',
        '  paths:',
        '    - path: cache',
        '      mode: per-task',
        '      base: data/cache',
        '  remotePresets:',
        '    gpu:',
        '      host: gpu-box',
        '      mainCheckout: /srv/repo',
        '      worktreeBase: /srv/worktrees',
        '      gitRemote: origin',
        '      python: /srv/venv/bin/python',
        '',
      ].join('\n')
    );

    const prefix = projectBranchPrefix(mainDir);
    expect(prefix).toBe('team/');
    const branch = branchForWorktreeName('preset-task', prefix);
    const request = { task: 'preset-task', change: 'add-preset', preset: 'gpu' };
    const plan = planWorktreeCreate(runLocalCommand, mainDir, branch, undefined, request);
    const created = createWorktree(runLocalCommand, mainDir, plan, 'approved');
    const config = initialWorktreeConfig(runLocalCommand, plan, request);
    saveConfig(runLocalCommand, created.root, previewConfig(runLocalCommand, created.root, config), 'approved');

    const stored = readConfigSnapshot(created.root).config;
    expect(stored?.change).toBe('add-preset');
    expect(stored?.defaultRemote).toBe('gpu');
    expect(stored?.remotes?.gpu.worktree).toBe('/srv/worktrees/repo/team-preset-task');
    expect(stored?.paths[0]).toEqual({
      path: 'cache',
      mode: 'per-task',
      local: { base: path.join(mainDir, 'data', 'cache') },
      remote: { base: '/srv/repo/data/cache' },
    });

    const inspected = inspectWorktrees(runLocalCommand, mainDir).worktrees.find(
      (worktree) => realpathSync(worktree.path) === created.root
    );
    expect(inspected?.config).toEqual({
      change: 'add-preset',
      defaultRemote: 'gpu',
      remotes: ['gpu'],
    });
  });

  it('blocks Linux process occupancy and reports uninspected processes', () => {
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
    expect(() =>
      assertNoExternalProcesses('/repo/worktree', {
        platform: 'linux',
        procRoot: '/proc',
        readdir: (target) => (target === '/proc' ? ['101'] : target === '/proc/101/fd' ? ['9'] : []),
        readlink: (target) => {
          if (target === '/proc/101/cwd') return '/repo/worktree/subdir';
          if (target === '/proc/101/fd/9') return '/repo/worktree/cache.bin';
          throw missing;
        },
      })
    ).toThrow(/external process: 101/);

    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const warnings = assertNoExternalProcesses('/repo/worktree', {
      platform: 'linux',
      procRoot: '/proc',
      readdir: (target) => {
        if (target === '/proc') return ['1', '202', '303'];
        if (target === '/proc/202/fd' || target === '/proc/303/fd') return [];
        return [];
      },
      readlink: (target) => {
        if (target === '/proc/202/cwd' || target === '/proc/303/cwd') throw denied;
        throw missing;
      },
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('2 process(es) could not be fully inspected');

    expect(() =>
      assertNoExternalProcesses('/repo/worktree', {
        platform: 'linux',
        procRoot: '/proc',
        readdir: (target) => {
          if (target === '/proc') return ['404'];
          if (target === '/proc/404/fd') return ['7'];
          return [];
        },
        readlink: (target) => {
          if (target === '/proc/404/cwd') throw denied;
          if (target === '/proc/404/fd/7') return '/repo/worktree/cache.bin';
          throw missing;
        },
      })
    ).toThrow(/external process: 404/);

    const fdDenied = assertNoExternalProcesses('/repo/worktree', {
      platform: 'linux',
      procRoot: '/proc',
      readdir: (target) => {
        if (target === '/proc') return ['505'];
        throw denied;
      },
      readlink: () => {
        throw denied;
      },
    });
    expect(fdDenied[0]).toContain('1 process(es) could not be fully inspected');
  });

  it('supports current-worktree removal and batch removal while refusing unconfirmed execution', async () => {
    const { mainDir } = setupMainRepo();
    const planA = planWorktreeCreate(runLocalCommand, mainDir, branchForWorktreeName('batch-a'));
    const wtA = createWorktree(runLocalCommand, mainDir, planA, 'approved');
    const planB = planWorktreeCreate(runLocalCommand, mainDir, branchForWorktreeName('batch-b'));
    const wtB = createWorktree(runLocalCommand, mainDir, planB, 'approved');

    if (!localRemovalSupported) {
      expect(() =>
        previewBatchRemoval(runLocalCommand, mainDir, [
          { target: wtA.branch, reason: 'cleanup a' },
          { target: wtB.branch, reason: 'cleanup b' },
        ])
      ).toThrow(/local removal is unsupported/);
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
    const planC = planWorktreeCreate(runLocalCommand, mainDir, branchForWorktreeName('cur-c'));
    const wtC = createWorktree(runLocalCommand, mainDir, planC, 'approved');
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
