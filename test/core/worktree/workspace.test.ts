import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentObserver } from '../../../src/core/worktree/orca/agents.js';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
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
    expect(mainPreflight.linkedWorktree).toBe(false);

    // Assess on linked worktree -> allows writing proposal.org and proposal.md
    const wtPreflight = controller.assess(wtDir, 'continuing');
    expect(wtPreflight.protectedBranch).toBe(false);
    expect(wtPreflight.linkedWorktree).toBe(true);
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
});
