import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentObserver } from '../../../src/core/worktree/orca/agents.js';
import { LeaseStore } from '../../../src/core/worktree/leases/lease-store.js';
import {
  previewConfig,
  saveConfig,
  type WorktreeConfig,
} from '../../../src/core/worktree/local/config.js';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import { commonDirectory } from '../../../src/core/worktree/repository/checkouts.js';
import { ProposalController } from '../../../src/core/worktree/workspace/proposal.js';
import {
  buildArchiveCloseoutReminder,
  buildPreflight,
  looksLikeProposal,
  proposalChange,
} from '../../../src/core/worktree/workspace/workspace.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

const silentAgents: AgentObserver = {
  observe: () => ({
    state: 'observed',
    observedAt: new Date().toISOString(),
    source: 'Herdr',
    coverage: 'test',
    sameWorktree: 0,
    otherWorktree: 0,
    entries: [],
  }),
};

describe('proposal workspace gate and archive reminder', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupRepo(): { mainDir: string; wtDir: string } {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-ws-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'main');
    const wtDir = path.join(base, 'wt-feat');

    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Main\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'init');
    git(mainDir, 'worktree', 'add', '-b', 'feat/org-prop', wtDir);
    return { mainDir, wtDir };
  }

  function writeProtectedBranches(root: string, branches: readonly string[]): void {
    mkdirSync(path.join(root, 'openspec'), { recursive: true });
    writeFileSync(
      path.join(root, 'openspec', 'config.yaml'),
      `worktree:\n  protectedBranches:\n${branches.map((branch) => `    - ${branch}`).join('\n')}\n`
    );
  }

  it('recognizes both proposal.org and proposal.md across POSIX and Windows-style paths', () => {
    expect(proposalChange('openspec/changes/my-change/proposal.org')).toBe('my-change');
    expect(proposalChange('openspec/changes/my-change/proposal.md')).toBe('my-change');
    expect(proposalChange('openspec/changes/my-change/design.org')).toBeNull();

    expect(looksLikeProposal('openspec/changes/abc/proposal.org')).toBe(true);
    expect(looksLikeProposal('C:\\repo\\openspec\\changes\\abc\\proposal.md')).toBe(true);
    expect(looksLikeProposal('C:\\repo\\openspec\\changes\\abc\\proposal.org')).toBe(true);
    expect(looksLikeProposal('openspec/changes/abc/tasks.org')).toBe(false);
  });

  it('leads the proposal preflight with peers when the checkout is shared', () => {
    const { mainDir } = setupRepo();
    const sharedAgents: AgentObserver = {
      observe: () => ({
        state: 'observed',
        observedAt: new Date().toISOString(),
        source: 'Herdr',
        coverage: 'test',
        sameWorktree: 1,
        otherWorktree: 0,
        entries: [
          {
            address: 't9',
            agent: 'codex',
            status: 'working',
            cwd: mainDir,
            relation: 'same-worktree',
            self: 'no',
          },
        ],
      }),
    };

    const preflight = buildPreflight(runLocalCommand, mainDir, sharedAgents);
    expect(preflight.sharedWith).toBe(1);
    expect(preflight.summary.startsWith('同工作树还有其他可见助手 1 个')).toBe(true);
    expect(preflight.summary).toContain('codex@Herdr');

    const quiet = buildPreflight(runLocalCommand, mainDir, silentAgents);
    expect(quiet.sharedWith).toBe(0);
    expect(quiet.summary.startsWith('继续提案预检')).toBe(true);
  });

  it('enforces workspace gate before writing proposal.org or proposal.md and invalidates stale fingerprints', () => {
    const { mainDir, wtDir } = setupRepo();
    const controller = new ProposalController(runLocalCommand, silentAgents);

    // Ungated write is blocked
    const blocked = controller.gateProposalWrite(
      wtDir,
      path.join(wtDir, 'openspec', 'changes', 'demo-a', 'proposal.org')
    );
    expect(blocked.block).toBe(true);

    // Assess on main warns protectedBranch=true
    const mainPreflight = controller.assess(mainDir, 'continuing');
    expect(mainPreflight.protectedBranch).toBe(true);
    expect(mainPreflight.protectedBranches).toEqual(['main', 'master']);
    expect(mainPreflight.linkedWorktree).toBe(false);
    expect(mainPreflight.dispatchHint.target).toBe(path.resolve(mainDir));
    expect(mainPreflight.summary).toContain(mainPreflight.dispatchHint.text);

    // Assess on linked worktree -> allows writing proposal.org and proposal.md
    const wtPreflight = controller.assess(wtDir, 'continuing');
    expect(wtPreflight.protectedBranch).toBe(false);
    expect(wtPreflight.linkedWorktree).toBe(true);
    expect(wtPreflight.dispatchHint.target).toBe(path.resolve(wtDir));
    expect(wtPreflight.summary).toContain(wtPreflight.dispatchHint.text);
    expect(
      controller.gateProposalWrite(wtDir, path.join(wtDir, 'openspec', 'changes', 'demo-a', 'proposal.org')).block
    ).toBe(false);
    expect(
      controller.gateProposalWrite(wtDir, path.join(wtDir, 'openspec', 'changes', 'demo-a', 'proposal.md')).block
    ).toBe(false);

    // Mutate worktree -> fingerprint changes -> gate rejects until re-assessed
    writeFileSync(path.join(wtDir, 'untracked.txt'), 'dirty');
    const stale = controller.gateProposalWrite(
      wtDir,
      path.join(wtDir, 'openspec', 'changes', 'demo-a', 'proposal.org')
    );
    expect(stale.block).toBe(true);
    expect(stale.reason).toContain('重新调用 openspec_workspace');
  });

  it('produces an archive closeout reminder only inside a linked worktree', () => {
    const { mainDir, wtDir } = setupRepo();
    expect(buildArchiveCloseoutReminder(runLocalCommand, mainDir)).toEqual({ remind: false });

    const linked = buildArchiveCloseoutReminder(runLocalCommand, wtDir);
    expect(linked.remind).toBe(true);
    expect(linked.worktree?.branch).toBe('feat/org-prop');
    expect(linked.message).toContain('openspec worktree');
  });

  it('reads custom worktree.protectedBranches from project config', () => {
    const { mainDir, wtDir } = setupRepo();
    writeProtectedBranches(mainDir, ['trunk']);
    writeProtectedBranches(wtDir, ['trunk']);
    git(wtDir, 'checkout', '-b', 'trunk');

    const controller = new ProposalController(runLocalCommand, silentAgents);
    const mainPreflight = controller.assess(mainDir, 'continuing');
    expect(mainPreflight.protectedBranches).toEqual(['trunk']);
    expect(mainPreflight.protectedBranch).toBe(false);

    const trunkPreflight = controller.assess(wtDir, 'continuing');
    expect(trunkPreflight.protectedBranches).toEqual(['trunk']);
    expect(trunkPreflight.protectedBranch).toBe(true);
    expect(trunkPreflight.summary).toContain('当前分支 trunk 属于受保护分支（trunk）');
    expect(mainPreflight.summary).not.toContain('受保护分支');
  });

  it('warns on active write leases for the target worktree without blocking unrelated checkouts', () => {
    const { mainDir, wtDir } = setupRepo();
    const store = new LeaseStore(commonDirectory(runLocalCommand, wtDir));
    const reader = store.acquire({
      sessionId: 'reader',
      host: 'local',
      agent: 'codex',
      worktree: wtDir,
      change: 'demo-read',
      mode: 'read',
    });
    expect(reader.acquired).toBe(true);

    const controller = new ProposalController(runLocalCommand, silentAgents);
    const beforeWrite = controller.assess(wtDir, 'continuing');
    expect(beforeWrite.state).toBe('ready');
    expect(beforeWrite.writeLeaseConflict).toBeUndefined();
    expect(beforeWrite.leases?.state).toBe('observed');
    expect(beforeWrite.leases?.modeCounts).toEqual({ read: 1, write: 0 });

    const writer = store.acquire({
      sessionId: 'writer',
      host: 'local',
      agent: 'claude',
      worktree: wtDir,
      change: 'demo-write',
      mode: 'write',
    });
    expect(writer.acquired).toBe(true);

    const ownAssessment = controller.assess(wtDir, 'continuing', undefined, 'writer');
    expect(ownAssessment.writeLeaseConflict).toBeUndefined();
    expect(
      ownAssessment.leases?.entries.find((entry) => entry.lease.sessionId === 'writer')?.self
    ).toBe('yes');

    const ownRefresh = controller.refresh(wtDir, undefined, 'writer');
    expect(ownRefresh?.writeLeaseConflict).toBeUndefined();

    const ownGate = controller.gateProposalWrite(
      wtDir,
      path.join(wtDir, 'openspec', 'changes', 'demo-own', 'proposal.org'),
      undefined,
      'writer'
    );
    expect(ownGate.block).toBe(false);
    expect(ownGate.preflight?.writeLeaseConflict).toBeUndefined();

    const conflict = controller.assess(wtDir, 'continuing');
    expect(conflict.state).toBe('ready');
    expect(conflict.writeLeaseConflict).toMatchObject({
      sessionId: 'writer',
      agent: 'claude',
      change: 'demo-write',
    });
    expect(conflict.summary).toContain('活跃写租约');
    expect(conflict.summary).toContain('writer');
    expect(conflict.leases?.modeCounts).toEqual({ read: 1, write: 1 });

    const unrelated = controller.assess(mainDir, 'continuing');
    expect(unrelated.state).toBe('ready');
    expect(unrelated.writeLeaseConflict).toBeUndefined();
    expect(unrelated.summary).not.toContain('活跃写租约');
  });

  it('includes the bound change and every remote in the archive closeout reminder', () => {
    const { mainDir, wtDir } = setupRepo();
    const headSha = git(wtDir, 'rev-parse', 'HEAD');
    const remote = (host: string) => ({
      host,
      worktree: '/srv/wt/org-prop',
      mainCheckout: '/srv/repo',
      mainPython: null,
      python: null,
      gitRemote: 'origin',
      syncedCommit: headSha,
    });
    const config: WorktreeConfig = {
      version: 2,
      revision: 1,
      repository: 'demo',
      task: 'org-prop',
      branch: 'feat/org-prop',
      change: 'add-multi-remote',
      local: {
        worktree: wtDir,
        mainCheckout: mainDir,
        mainPython: null,
        python: null,
      },
      remotes: { 'gpu-a': remote('gpu-a'), 'gpu-b': remote('gpu-b') },
      defaultRemote: 'gpu-a',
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

    const reminder = buildArchiveCloseoutReminder(runLocalCommand, wtDir);
    expect(reminder.remind).toBe(true);
    expect(reminder.worktree).toMatchObject({
      change: 'add-multi-remote',
      remotes: ['gpu-a', 'gpu-b'],
      hasRemote: true,
    });
    expect(reminder.message).toContain('add-multi-remote');
    expect(reminder.message).toContain('gpu-a');
    expect(reminder.message).toContain('gpu-b');
    expect(reminder.message).toContain('pairing-check --all');
  });

  it('returns no reminder outside a linked worktree and surfaces configuration errors', () => {
    const { mainDir, wtDir } = setupRepo();
    expect(buildArchiveCloseoutReminder(runLocalCommand, mainDir)).toEqual({ remind: false });

    writeFileSync(path.join(wtDir, '.worktree.json'), '{}');
    expect(() => buildArchiveCloseoutReminder(runLocalCommand, wtDir)).toThrow(/legacy configuration/);
  });
});
