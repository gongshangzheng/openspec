import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { authorizePairedRemoval } from '../../../src/core/worktree/closeout/authorization.js';
import {
  previewCloseoutEvidence,
  saveCloseoutEvidence,
} from '../../../src/core/worktree/closeout/evidence.js';
import { applyPairedRemoval, previewPairedRemoval } from '../../../src/core/worktree/closeout/removal.js';
import {
  createRemoteCleanupDirectory,
  previewRemoteCleanup,
} from '../../../src/core/worktree/closeout/remote-cleanup.js';
import { previewCloseout } from '../../../src/core/worktree/closeout/report.js';
import {
  previewConfig,
  saveConfig,
  type WorktreeConfig,
} from '../../../src/core/worktree/local/config.js';
import {
  applyLocalRemoval,
  previewLocalRemoval,
} from '../../../src/core/worktree/local/remove.js';
import { decideWorktreePlatformCapability } from '../../../src/core/worktree/platform-capability.js';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import { runRuntimeAction } from '../../../src/core/worktree/runtime.js';
import {
  runtimeActions,
  validateRuntimeInput,
} from '../../../src/core/worktree/runtime-schema.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

describe('worktree closeout and runtime engine', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupPairedWorktreeRepo(remoteNames: readonly string[] = ['gpu']): {
    base: string;
    mainDir: string;
    wtDir: string;
    config: WorktreeConfig;
  } {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-closeout-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'main');
    const wtDir = path.join(base, 'wt-task');

    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Main\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'init');
    git(mainDir, 'worktree', 'add', '-b', 'feat/closeout-demo', wtDir);

    const headSha = git(wtDir, 'rev-parse', 'HEAD');
    const remotes = Object.fromEntries(
      remoteNames.map(name => [
        name,
        {
          host: `${name}-box`,
          worktree: `/srv/${name}/wt/closeout-demo`,
          mainCheckout: '/srv/repo',
          mainPython: null,
          python: null,
          gitRemote: 'origin',
          syncedCommit: headSha,
        },
      ]),
    );
    const config: WorktreeConfig = {
      version: 2,
      revision: 1,
      repository: 'demo',
      task: 'closeout-demo',
      branch: 'feat/closeout-demo',
      local: {
        worktree: wtDir,
        mainCheckout: mainDir,
        mainPython: null,
        python: null,
      },
      remotes,
      defaultRemote: remoteNames[0],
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
    const preview = previewConfig(runLocalCommand, wtDir, config);
    saveConfig(runLocalCommand, wtDir, preview, 'approved');
    return { base, mainDir, wtDir, config };
  }

  it('validates all 14 runtimeActions and rejects unknown actions or arguments', () => {
    expect(runtimeActions).toHaveLength(14);
    for (const action of runtimeActions) {
      expect(() => validateRuntimeInput({ action })).not.toThrow();
    }
    expect(() => validateRuntimeInput({ action: 'remote-remove', remote: 'gpu' })).not.toThrow();
    expect(() => validateRuntimeInput({ action: 'remote-sync', all: true })).not.toThrow();
    expect(() => validateRuntimeInput({ action: 'invalid-action' })).toThrow(/Unknown worktree_runtime action/);
    expect(() => validateRuntimeInput({ action: 'inspect', extra: true })).toThrow(/Unknown worktree_runtime argument/);
  });

  it('blocks removal while an active task is registered and completes authorized paired closeout', async () => {
    const { mainDir, wtDir, config } = setupPairedWorktreeRepo();
    if (!decideWorktreePlatformCapability('local-removal').supported) {
      expect(() => previewLocalRemoval(runLocalCommand, config)).toThrow(/local removal is unsupported/);
      return;
    }

    // Write an active task entry to the real worktree registry -> local removal preview must block
    const commonDir = path.join(mainDir, '.git');
    const wtHash = createHash('sha256').update(wtDir).digest('hex');
    const taskId = randomUUID();
    const taskDir = path.join(commonDir, 'pi-worktree-lifecycle', wtHash);
    mkdirSync(taskDir, { recursive: true, mode: 0o700 });
    const taskFile = path.join(taskDir, `${taskId}.json`);
    const taskRecord = {
      version: 1,
      id: taskId,
      worktree: wtDir,
      commonDir,
      kind: 'local-python',
      state: 'running',
      owner: { pid: process.pid, start: 'Mon Nov 30 18:00:00 2026' },
    };
    writeFileSync(taskFile, JSON.stringify(taskRecord), { mode: 0o600 });
    expect(() => previewLocalRemoval(runLocalCommand, config)).toThrow(/active or unknown task prevents removal/);

    // Finish active task -> removal preview succeeds
    writeFileSync(taskFile, JSON.stringify({ ...taskRecord, state: 'finished' }), { mode: 0o600 });
    const removalPreview = previewLocalRemoval(runLocalCommand, config);
    expect(removalPreview.remote).toEqual({ state: 'configured', retention: 'required' });

    // Paired worktree removal refuses without closeout authorization
    expect(() => applyLocalRemoval(runLocalCommand, config, removalPreview, 'approved')).toThrow(
      /paired removal requires closeout authorization/
    );

    // Run runtime inspect & closeout evidence saving
    const inspected = await runRuntimeAction(
      { run: runLocalCommand, confirm: async () => 'approved', assertCurrent: () => {} },
      wtDir,
      { action: 'inspect' }
    );
    expect(inspected.state).toBe('ok');

    const recordPath = path.join(mainDir, 'closeout-record.md');
    const runtimeCloseout = await runRuntimeAction(
      { run: runLocalCommand, confirm: async () => 'approved', assertCurrent: () => {} },
      wtDir,
      { action: 'closeout', closeout: { targetBranch: 'main', recordPath } }
    );
    expect(runtimeCloseout.state).toBe('ok');
    expect(existsSync(recordPath)).toBe(true);

    // Explicitly save closeout evidence on a fresh path and authorize paired local removal
    const recordPath2 = path.join(mainDir, 'closeout-authorized.md');
    const snapshot = previewCloseout(runLocalCommand, wtDir, 'main');
    expect(snapshot.report.local.state).toBe('merged-by-ancestry');
    expect(snapshot.report.local.origin.target).toMatchObject({
      branch: 'main',
      state: 'remote-missing',
    });
    expect(snapshot.report.local.origin.task).toMatchObject({
      branch: 'feat/closeout-demo',
      state: 'remote-missing',
    });
    const evPreview = previewCloseoutEvidence(snapshot, recordPath2);
    const saved = saveCloseoutEvidence(runLocalCommand, evPreview, 'approved');
    const auth = authorizePairedRemoval(runLocalCommand, saved, config, true, 'approved');

    applyLocalRemoval(runLocalCommand, config, removalPreview, 'approved', auth);
    expect(existsSync(wtDir)).toBe(false);
  }, 30_000);

  it('records every named remote and blocks local unload until all are handled', () => {
    const { mainDir, wtDir, config } = setupPairedWorktreeRepo(['gpu', 'cpu']);
    if (!decideWorktreePlatformCapability('local-removal').supported) {
      expect(() => previewLocalRemoval(runLocalCommand, config)).toThrow(/local removal is unsupported/);
      return;
    }

    const snapshot = previewCloseout(runLocalCommand, wtDir, 'main');
    expect(Object.keys(snapshot.report.remotes).sort()).toEqual(['cpu', 'gpu']);
    expect(snapshot.report.remote).toMatchObject({
      state: 'configured',
      observation: 'not-observed',
      cleanup: 'pending',
      runtime: 'not-verified',
    });

    const recordPath = path.join(mainDir, 'multi-remote-closeout.md');
    const plan = previewPairedRemoval(runLocalCommand, wtDir, { targetBranch: 'main', recordPath });
    expect(plan.evidence.markdown).toContain('"gpu"');
    expect(plan.evidence.markdown).toContain('"cpu"');
    expect(plan.evidence.markdown).toContain('"pending"');

    expect(() =>
      applyPairedRemoval(runLocalCommand, plan, {
        evidence: 'approved',
        localRemoval: 'approved',
        retainedRemotes: { gpu: 'approved' },
      }),
    ).toThrow(/unhandled paired remotes: cpu/);
    expect(existsSync(wtDir)).toBe(true);
    expect(existsSync(recordPath)).toBe(false);

    const completed = applyPairedRemoval(runLocalCommand, plan, {
      evidence: 'approved',
      localRemoval: 'approved',
      retainedRemotes: { gpu: 'approved', cpu: 'approved' },
    });
    expect(completed.remotes).toEqual({
      cpu: { state: 'configured', disposition: 'retained' },
      gpu: { state: 'configured', disposition: 'retained' },
    });
    expect(existsSync(wtDir)).toBe(false);

    const evidence = readFileSync(recordPath, 'utf8');
    expect(evidence).toContain('Remote: "gpu"');
    expect(evidence).toContain('Remote: "cpu"');
    expect(evidence.match(/Disposition: "retained"/gu)).toHaveLength(2);
  }, 30_000);

  it('uses the OpenSpec cleanup prefix and rejects cleanup without an explicit remote name', async () => {
    const { wtDir } = setupPairedWorktreeRepo(['gpu', 'cpu']);
    const cleanupDirectory = createRemoteCleanupDirectory();
    tempDirs.push(cleanupDirectory);
    expect(path.basename(cleanupDirectory)).toMatch(/^openspec-paired-cleanup-/u);

    const adapter = { path: path.join(wtDir, 'adapter'), digest: '0'.repeat(64) };
    if (!decideWorktreePlatformCapability('remote-guarded-execution').supported) {
      await expect(
        previewRemoteCleanup(runLocalCommand, wtDir, adapter, { timeoutMs: 1_000 }),
      ).rejects.toThrow(/remote execution is unsupported/u);
      await expect(runRuntimeAction(
        { run: runLocalCommand, confirm: async () => 'approved', assertCurrent: () => {} },
        wtDir,
        { action: 'remote-remove', budget: { cpu: 1, rssBytes: 1 << 20, diskBytes: 1 << 20, timeoutMs: 1_000 } },
      )).rejects.toThrow(/remote-remove requires an explicit --remote/u);
      return;
    }
    await expect(
      previewRemoteCleanup(runLocalCommand, wtDir, adapter, { timeoutMs: 1_000 }),
    ).rejects.toThrow(/explicit remoteName required for remote cleanup/u);
    await expect(
      previewRemoteCleanup(runLocalCommand, wtDir, adapter, { timeoutMs: 1_000, remoteName: 'missing' }),
    ).rejects.toThrow(/unknown paired remote: missing/u);

    await expect(runRuntimeAction(
      { run: runLocalCommand, confirm: async () => 'approved', assertCurrent: () => {} },
      wtDir,
      { action: 'remote-remove', budget: { cpu: 1, rssBytes: 1 << 20, diskBytes: 1 << 20, timeoutMs: 1_000 } },
    )).rejects.toThrow(/remote-remove requires an explicit --remote/u);
  });
});
