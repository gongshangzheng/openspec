import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateConfig } from '../../../src/core/worktree/local/config.js';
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
      local: { worktree: '/tmp/wt', mainCheckout: '/tmp/main', mainPython: null, python: null },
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
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'openspec-wt-pair-')));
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
});
