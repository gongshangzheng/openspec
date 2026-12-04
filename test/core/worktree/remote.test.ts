import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  previewConfig,
  resolveRemoteName,
  saveConfig,
  validateConfig,
  type WorktreeConfig,
} from '../../../src/core/worktree/local/config.js';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import {
  PACKAGED_ADAPTER,
  adapterIdentity,
  previewAdapter,
  resolveAdapterPath,
} from '../../../src/core/worktree/remote/adapter.js';
import {
  validateOutputLimit,
  validateResourceBudget,
} from '../../../src/core/worktree/remote/budget.js';
import { classifyDrift } from '../../../src/core/worktree/remote/drift.js';
import { listPairings } from '../../../src/core/worktree/remote/pairing-check.js';
import { runRuntimeAction } from '../../../src/core/worktree/runtime.js';
import { decideWorktreePlatformCapability } from '../../../src/core/worktree/platform-capability.js';
import {
  assertEnrolledAdapter,
  enrolledAdapter,
  enrolledSshPin,
  hasEnrollment,
  observeServer,
  probeEnrollment,
  readEnrollment,
  saveEnrollment,
  verifyEnrollment,
  type RunSsh,
  type ServerBaseline,
} from '../../../src/core/worktree/remote/server-trust.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const DIGEST_A = '1'.repeat(64);
const DIGEST_B = '2'.repeat(64);

describe('worktree remote pairing, drift, budget, and packaged adapter', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('verifies packaged adapter identity and binds all 8 helper files', () => {
    expect(existsSync(PACKAGED_ADAPTER)).toBe(true);
    expect(path.basename(PACKAGED_ADAPTER)).toBe('generic-adapter.mjs');

    const identity = adapterIdentity(PACKAGED_ADAPTER);
    expect(identity.digest).toMatch(/^[a-f0-9]{64}$/);
    const preview = previewAdapter(PACKAGED_ADAPTER);
    expect(preview.identity).toEqual(identity);

    const cfg = validateConfig({
      version: 2,
      revision: 1,
      repository: 'repo',
      task: 't1',
      branch: 'feat/t1',
      local: { worktree: path.resolve('wt'), mainCheckout: path.resolve('main'), mainPython: null, python: null },
      paths: [],
      checks: {
        dependencyFiles: [],
        projectModules: [],
        requiredEnvNames: [],
        resourceAdapter: null,
      },
      status: { provisioning: 'ready', verification: 'none' },
    });
    expect(resolveAdapterPath(cfg)).toBe(PACKAGED_ADAPTER);
  });

  it('validates Windows local paths alongside POSIX remote paths in config', () => {
    const winCfg = validateConfig(
      {
        version: 2,
        revision: 1,
        repository: 'repo',
        task: 't1',
        branch: 'feat/t1',
        local: {
          worktree: 'C:\\worktrees\\t1',
          mainCheckout: 'C:\\repos\\main',
          mainPython: null,
          python: null,
        },
        remotes: {
          gpu: {
            host: 'gpu-box',
            worktree: '/srv/worktrees/t1',
            mainCheckout: '/srv/repos/main',
            mainPython: null,
            python: '/srv/venv/bin/python',
            gitRemote: 'origin',
            syncedCommit: COMMIT_A,
            syncedConfigDigest: DIGEST_A,
          },
        },
        paths: [],
        checks: {
          dependencyFiles: [],
          projectModules: [],
          requiredEnvNames: [],
          resourceAdapter: null,
        },
        status: { provisioning: 'ready', verification: 'none' },
      },
      'win32'
    );
    expect(winCfg.remotes?.gpu?.worktree).toBe('/srv/worktrees/t1');
  });

  it('enforces resource budget completeness and classifies drift states', () => {
    expect(() => validateResourceBudget({ cpu: 2 })).toThrow(/complete positive resource budget/);
    const budget = validateResourceBudget({
      cpu: 4,
      rssBytes: 1024 * 1024 * 512,
      diskBytes: 1024 * 1024 * 1024,
      timeoutMs: 60_000,
    });
    expect(budget.cpu).toBe(4);
    expect(() => validateOutputLimit(100_000)).toThrow(/outputMaxBytes/);

    expect(
      classifyDrift({
        baseline: { commit: COMMIT_A, configDigest: DIGEST_A },
        local: { commit: COMMIT_A, configDigest: DIGEST_A },
        remote: {
          kind: 'trusted',
          observation: { head: COMMIT_A, clean: true, registered: true, detached: true },
          configDigest: DIGEST_A,
        },
      })
    ).toEqual({ state: 'consistent', reason: 'matches the confirmed baseline', block: false });

    expect(
      classifyDrift({
        baseline: { commit: COMMIT_A, configDigest: DIGEST_A },
        local: { commit: COMMIT_B, configDigest: DIGEST_A },
        remote: {
          kind: 'trusted',
          observation: { head: COMMIT_A, clean: true, registered: true, detached: true },
          configDigest: DIGEST_A,
        },
      })
    ).toMatchObject({ state: 'local-pending-sync', block: false });

    expect(
      classifyDrift({
        baseline: { commit: COMMIT_A, configDigest: DIGEST_A },
        local: { commit: COMMIT_A, configDigest: DIGEST_A },
        remote: {
          kind: 'trusted',
          observation: { head: COMMIT_B, clean: true, registered: true, detached: true },
          configDigest: DIGEST_A,
        },
      })
    ).toMatchObject({ state: 'remote-drift', block: true });
  });

  it('lists pairing states on a real temporary Git repository', () => {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-pair-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'main');
    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Repo\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'init');

    const rows = listPairings(runLocalCommand, mainDir);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ path: mainDir, branch: 'main', state: 'unconfigured' });
  });

  it('lists and filters each named remote independently', async () => {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-multi-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'main');
    const wtPath = path.join(base, 'wt-feat');
    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Repo\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'init');
    git(mainDir, 'worktree', 'add', '-b', 'feat/multi', wtPath);
    const wtDir = realpathSync.native(wtPath);
    const head = git(wtDir, 'rev-parse', 'HEAD');
    const remote = (host: string, worktree: string, mainCheckout: string, gitRemote: string) => ({
      host,
      worktree,
      mainCheckout,
      mainPython: null,
      python: null,
      gitRemote,
      syncedCommit: head,
    });
    const config: WorktreeConfig = {
      version: 2,
      revision: 1,
      repository: 'repo',
      task: 'multi',
      branch: 'feat/multi',
      local: { worktree: wtDir, mainCheckout: mainDir, mainPython: null, python: null },
      remotes: {
        gpu: remote('gpu-box', '/srv/gpu/repo/multi', '/srv/gpu/main', 'gpu-origin'),
        cpu: remote('cpu-box', '/srv/cpu/repo/multi', '/srv/cpu/main', 'cpu-origin'),
      },
      defaultRemote: 'gpu',
      paths: [],
      checks: {
        dependencyFiles: [],
        projectModules: [],
        requiredEnvNames: [],
        resourceAdapter: null,
      },
      status: { provisioning: 'ready', verification: 'none' },
    };
    saveConfig(
      runLocalCommand,
      wtDir,
      previewConfig(runLocalCommand, wtDir, config),
      'approved',
    );

    const allRows = listPairings(runLocalCommand, mainDir).filter(row => row.path === wtDir);
    expect(allRows.map(row => row.remoteName).sort()).toEqual(['cpu', 'gpu']);
    expect(allRows.every(row => row.state === 'declared')).toBe(true);
    expect(listPairings(runLocalCommand, mainDir, 'cpu')
      .filter(row => row.path === wtDir).map(row => row.remoteName)).toEqual(['cpu']);

    expect(resolveRemoteName(config)).toBe('gpu');
    expect(resolveRemoteName(config, 'cpu')).toBe('cpu');
    expect(() => resolveRemoteName(config, 'missing')).toThrow(/available remotes: gpu, cpu/u);
    expect(() => resolveRemoteName({ ...config, defaultRemote: undefined })).toThrow(
      /multiple remotes configured.*select one explicitly/u,
    );

    const rootCommit = git(mainDir, 'rev-list', '--max-parents=0', 'HEAD');
    git(mainDir, 'remote', 'add', 'gpu-origin', 'file:///srv/gpu/main');
    git(mainDir, 'remote', 'add', 'cpu-origin', 'file:///srv/cpu/main');
    if (!decideWorktreePlatformCapability('remote-guarded-execution').supported) {
      await expect(runRuntimeAction({
        run: runLocalCommand,
        confirm: async () => 'approved',
        assertCurrent: () => {},
      }, wtDir, {
        action: 'remote-sync',
        commonCommit: rootCommit,
        all: true,
        previewOnly: true,
        budget: {
          cpu: 1,
          rssBytes: 64 * 1024 * 1024,
          diskBytes: 64 * 1024 * 1024,
          timeoutMs: 30_000,
        },
      })).rejects.toThrow(/remote execution is unsupported/u);
      return;
    }
    const preview = await runRuntimeAction({
      run: runLocalCommand,
      confirm: async () => 'approved',
      assertCurrent: () => {},
    }, wtDir, {
      action: 'remote-sync',
      commonCommit: rootCommit,
      all: true,
      previewOnly: true,
      budget: {
        cpu: 1,
        rssBytes: 64 * 1024 * 1024,
        diskBytes: 64 * 1024 * 1024,
        timeoutMs: 30_000,
      },
    });
    expect(preview.state).toBe('preview');
    const results = (preview.details as {
      preview: boolean;
      results: { remoteName: string; state: string; plan: { remoteName: string } }[];
    }).results;
    expect(results.map(entry => entry.remoteName).sort()).toEqual(['cpu', 'gpu']);
    expect(results.every(entry => entry.state === 'preview' && entry.plan.remoteName === entry.remoteName)).toBe(true);
  });
});

interface FakeHost {
  readonly hostname: string;
  readonly port: number;
  readonly user: string;
  readonly hostKey: string;
}

const ENROLL_ALIAS = 'gpu-box';
const ROOT_A = '/srv/repos/alpha';
const ROOT_B = '/srv/repos/beta';
const HOST_KEY_A = `SHA256:${'A'.repeat(43)}`;
const HOST_KEY_B = `SHA256:${'B'.repeat(43)}`;
const ENROLL_HOST: FakeHost = {
  hostname: 'gpu.example.test',
  port: 2222,
  user: 'alice',
  hostKey: HOST_KEY_A,
};

function fakeRunSsh(host: FakeHost): RunSsh {
  return (argv, options) => {
    if (argv[0] === '-G') {
      return {
        code: 0,
        stdout: `hostname ${host.hostname}\nport ${host.port}\nuser ${host.user}\n`,
        stderr: '',
      };
    }
    const input = JSON.parse(options.input ?? '{}') as { root?: unknown };
    if (typeof input.root !== 'string') return { code: 1, stdout: '', stderr: 'missing root' };
    return {
      code: 0,
      stdout: JSON.stringify({ root: input.root, availableBytes: 1024 * 1024 }),
      stderr: `debug1: Server host key: ssh-ed25519 ${host.hostKey}\n`,
    };
  };
}

function writeAdapter(file: string): void {
  writeFileSync(
    file,
    [
      '#!/usr/bin/env node',
      "import { readFileSync } from 'node:fs';",
      "const input = JSON.parse(readFileSync(0, 'utf8'));",
      "const root = input.server?.root ?? '';",
      "const capabilities = root.includes('capability-mismatch') ? ['other-capability'] : ['git-transfer', 'python-run'];",
      "process.stdout.write(JSON.stringify({ version: 1, capabilities }));",
      '',
    ].join('\n')
  );
  chmodSync(file, 0o755);
}

function aliasDigest(alias: string): string {
  return createHash('sha256').update(alias).digest('hex');
}

const describeEnrollment = process.platform === 'win32' ? describe.skip : describe;

describeEnrollment('server enrollment baselines', () => {
  const tempDirs: string[] = [];
  let previousDataHome: string | undefined;
  let previousHome: string | undefined;

  beforeEach(() => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'openspec-wt-enrollment-')));
    tempDirs.push(base);
    previousDataHome = process.env.XDG_DATA_HOME;
    previousHome = process.env.HOME;
    process.env.XDG_DATA_HOME = path.join(base, 'xdg-data');
    process.env.HOME = path.join(base, 'home');
    mkdirSync(process.env.HOME, { recursive: true, mode: 0o700 });
  });

  afterEach(() => {
    if (previousDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previousDataHome;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function currentBase(): string {
    return tempDirs[tempDirs.length - 1];
  }

  function enrollmentPath(): string {
    return path.join(
      process.env.XDG_DATA_HOME!,
      'openspec',
      'worktree',
      'servers',
      `${aliasDigest(ENROLL_ALIAS)}.json`
    );
  }

  function enroll(root: string, host: FakeHost, adapterPath: string): ServerBaseline {
    const run = fakeRunSsh(host);
    const server = observeServer(ENROLL_ALIAS, root, { run });
    const preview = previewAdapter(adapterPath);
    const candidate = probeEnrollment(server, adapterPath, preview.authorization, 'approved');
    const previous = hasEnrollment(ENROLL_ALIAS) ? readEnrollment(ENROLL_ALIAS) : undefined;
    return saveEnrollment(candidate, 'approved', previous?.snapshot, { run });
  }

  it('writes a version 2 baseline under the global data directory on first enrollment', () => {
    const adapterPath = path.join(currentBase(), 'adapter.mjs');
    writeAdapter(adapterPath);

    const baseline = enroll(ROOT_A, ENROLL_HOST, adapterPath);
    const file = enrollmentPath();
    expect(existsSync(file)).toBe(true);
    expect(baseline).toMatchObject({
      version: 2,
      server: { alias: ENROLL_ALIAS, roots: [ROOT_A] },
      protocol: 1,
    });

    const stored = JSON.parse(readFileSync(file, 'utf8')) as ServerBaseline;
    expect(stored).toMatchObject({
      version: 2,
      server: { alias: ENROLL_ALIAS, roots: [ROOT_A] },
      protocol: 1,
    });
    const worktreeDir = path.join(process.env.XDG_DATA_HOME!, 'openspec', 'worktree');
    expect(statSync(worktreeDir).mode & 0o777).toBe(0o700);
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('adds a second root for the same alias while preserving host and adapter identity', () => {
    const adapterPath = path.join(currentBase(), 'adapter.mjs');
    writeAdapter(adapterPath);

    const first = enroll(ROOT_A, ENROLL_HOST, adapterPath);
    const second = enroll(ROOT_B, ENROLL_HOST, adapterPath);
    const { baseline } = readEnrollment(ENROLL_ALIAS);

    expect(second.server.roots).toEqual([ROOT_A, ROOT_B]);
    expect(baseline.server.roots).toEqual([ROOT_A, ROOT_B]);
    expect(baseline.server.hostKey).toBe(first.server.hostKey);
    expect(baseline.adapter).toEqual(first.adapter);
    expect(baseline.protocol).toBe(first.protocol);
    expect(baseline.capabilities).toEqual(first.capabilities);
  });

  it('rejects changed host identity or fingerprint, adapter or capability drift, and unenrolled roots', () => {
    const adapterPath = path.join(currentBase(), 'adapter.mjs');
    writeAdapter(adapterPath);
    enroll(ROOT_A, ENROLL_HOST, adapterPath);

    const run = fakeRunSsh(ENROLL_HOST);
    expect(() => verifyEnrollment(ENROLL_ALIAS, ROOT_B, adapterPath, { run })).toThrow(/not enrolled/);
    expect(() =>
      enrolledAdapter(ENROLL_ALIAS, ROOT_B, adapterPath, () => 'ssh-ed25519 AAAA')
    ).toThrow(/not enrolled/);

    const enrolled = enrolledAdapter(ENROLL_ALIAS, ROOT_A, adapterPath, () => 'ssh-ed25519 AAAA');
    expect(() => assertEnrolledAdapter(enrolled, { alias: ENROLL_ALIAS, root: ROOT_B })).toThrow(/not enrolled/);
    expect(() => enrolledSshPin(enrolled, { alias: ENROLL_ALIAS, root: ROOT_B })).toThrow(/not enrolled/);

    expect(() => enroll(ROOT_B, { ...ENROLL_HOST, hostKey: HOST_KEY_B }, adapterPath)).toThrow(
      /server identity changed during enrollment/
    );
    expect(() => enroll(ROOT_B, { ...ENROLL_HOST, hostname: 'other.example.test' }, adapterPath)).toThrow(
      /server identity changed during enrollment/
    );

    const otherAdapter = path.join(currentBase(), 'other-adapter.mjs');
    writeFileSync(
      otherAdapter,
      [
        '#!/usr/bin/env node',
        "process.stdout.write(JSON.stringify({ version: 1, capabilities: ['git-transfer', 'python-run'] }));",
        '',
      ].join('\n')
    );
    chmodSync(otherAdapter, 0o755);
    expect(() => enroll(ROOT_B, ENROLL_HOST, otherAdapter)).toThrow(/adapter identity changed during enrollment/);

    expect(() => enroll('/srv/repos/capability-mismatch', ENROLL_HOST, adapterPath)).toThrow(
      /capabilities changed during enrollment/
    );
    expect(readEnrollment(ENROLL_ALIAS).baseline.server.roots).toEqual([ROOT_A]);
  });

  it('does not read enrollment state from ~/.pi/agent', () => {
    const adapterPath = path.join(currentBase(), 'adapter.mjs');
    writeAdapter(adapterPath);
    const legacyDir = path.join(process.env.HOME!, '.pi', 'agent', 'openspec-worktree', 'servers');
    mkdirSync(legacyDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      path.join(legacyDir, `${aliasDigest(ENROLL_ALIAS)}.json`),
      JSON.stringify({
        version: 2,
        server: { ...ENROLL_HOST, alias: ENROLL_ALIAS, roots: [ROOT_A] },
        adapter: { path: adapterPath, digest: 'a'.repeat(64) },
        protocol: 1,
        capabilities: ['git-transfer'],
      }),
      { mode: 0o600 }
    );

    expect(hasEnrollment(ENROLL_ALIAS)).toBe(false);
    expect(() => readEnrollment(ENROLL_ALIAS)).toThrow();
    expect(
      existsSync(path.join(process.env.XDG_DATA_HOME!, 'openspec', 'worktree', 'servers'))
    ).toBe(false);
  });
});
