import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { authorizePairedRemoval } from '../../../src/core/worktree/closeout/authorization.js';
import {
  previewCloseoutEvidence,
  saveCloseoutEvidence,
} from '../../../src/core/worktree/closeout/evidence.js';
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

  function setupPairedWorktreeRepo(): {
    base: string;
    mainDir: string;
    wtDir: string;
    agentDir: string;
    config: WorktreeConfig;
  } {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'openspec-wt-closeout-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'main');
    const wtDir = path.join(base, 'wt-task');
    const agentDir = path.join(base, 'agent');
    mkdirSync(agentDir, { recursive: true });

    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Main\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'init');
    git(mainDir, 'worktree', 'add', '-b', 'feat/closeout-demo', wtDir);

    const headSha = git(wtDir, 'rev-parse', 'HEAD');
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
      remotes: {
        gpu: {
          host: 'gpu-box',
          worktree: '/srv/wt/closeout-demo',
          mainCheckout: '/srv/repo',
          mainPython: null,
          python: null,
          gitRemote: 'origin',
          syncedCommit: headSha,
        },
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
    const preview = previewConfig(runLocalCommand, wtDir, config);
    saveConfig(runLocalCommand, wtDir, preview, 'approved');
    return { base, mainDir, wtDir, agentDir, config };
  }

  it('validates all 14 runtimeActions and rejects unknown actions or arguments', () => {
    expect(runtimeActions).toHaveLength(14);
    for (const action of runtimeActions) {
      expect(() => validateRuntimeInput({ action })).not.toThrow();
    }
    expect(() => validateRuntimeInput({ action: 'invalid-action' })).toThrow(/Unknown worktree_runtime action/);
    expect(() => validateRuntimeInput({ action: 'inspect', extra: true })).toThrow(/Unknown worktree_runtime argument/);
  });

  it('blocks removal while an active task is registered and completes authorized paired closeout', async () => {
    const { mainDir, wtDir, agentDir, config } = setupPairedWorktreeRepo();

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
      { run: runLocalCommand, agentDir, confirm: async () => 'approved', assertCurrent: () => {} },
      wtDir,
      { action: 'inspect' }
    );
    expect(inspected.state).toBe('ok');

    const recordPath = path.join(mainDir, 'closeout-record.md');
    const runtimeCloseout = await runRuntimeAction(
      { run: runLocalCommand, agentDir, confirm: async () => 'approved', assertCurrent: () => {} },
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
});
