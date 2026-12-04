import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createJointAgentObserver,
  formatAgentObservation,
} from '../../../src/core/worktree/orca/agents.js';
import { LeaseStore } from '../../../src/core/worktree/leases/lease-store.js';
import { previewConfig, saveConfig, type WorktreeConfig } from '../../../src/core/worktree/local/config.js';
import { createOrcaAgentObserver } from '../../../src/core/worktree/orca/orca-agent-observer.js';
import { resolveOrcaSessionCli } from '../../../src/core/worktree/orca/orca-worktree.js';
import {
  buildHandoffBundle,
  createOrcaHandoff,
  orcaHandoffSupport,
} from '../../../src/core/worktree/orca/orca-worktree-handoff.js';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import { commonDirectory } from '../../../src/core/worktree/repository/checkouts.js';
import { selectWorktreeTarget } from '../../../src/core/worktree/repository/targets.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function normalizedTestPath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

describe('Orca worktree integration and joint agent observation', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupRepo(): { mainDir: string; wtDir: string } {
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'openspec-wt-orca-')));
    tempDirs.push(base);
    const mainDir = path.join(base, 'main');
    const wtDir = path.join(base, 'wt-feat');
    execFileSync('git', ['init', '-b', 'main', mainDir]);
    git(mainDir, 'config', 'user.name', 'Test User');
    git(mainDir, 'config', 'user.email', 'test@example.com');
    writeFileSync(path.join(mainDir, 'README.md'), '# Main\n');
    git(mainDir, 'add', 'README.md');
    git(mainDir, 'commit', '-m', 'init');
    git(mainDir, 'worktree', 'add', '-b', 'feat/handoff', wtDir);
    return { mainDir, wtDir };
  }

  it('reports explicit diagnostic when Orca CLI env or platform is unavailable', () => {
    const originalEnv = process.env.ORCA_CLI_COMMAND;
    delete process.env.ORCA_CLI_COMMAND;
    try {
      expect(() => resolveOrcaSessionCli()).toThrow(/Orca worktree integration/);
    } finally {
      if (originalEnv !== undefined) process.env.ORCA_CLI_COMMAND = originalEnv;
    }

    const { mainDir } = setupRepo();
    const orcaObs = createOrcaAgentObserver(runLocalCommand, {
      env: { ORCA_STRUCTURED_SESSION: '1' },
      resolveCli: () => {
        const err = new Error('missing') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      },
    });
    const result = orcaObs.observe(mainDir);
    expect(result?.state).toBe('unknown');
    expect(result?.error).toContain('Orca CLI 不可用');
  });

  it('aggregates Herdr, Orca and Leases counts independently without collapsing', () => {
    const { mainDir, wtDir } = setupRepo();
    const store = new LeaseStore(commonDirectory(runLocalCommand, mainDir));
    const acquire = (sessionId: string, worktree: string, mode: 'read' | 'write') =>
      store.acquire({
        sessionId,
        host: 'local',
        agent: 'codex',
        worktree,
        change: `change-${sessionId}`,
        mode,
      });
    for (const [sessionId, worktree, mode] of [
      ['lease-self', mainDir, 'write'],
      ['lease-main-reader', mainDir, 'read'],
      ['lease-wt-reader', wtDir, 'read'],
      ['lease-wt-writer', wtDir, 'write'],
    ] as const) {
      const result = acquire(sessionId, worktree, mode);
      expect(result.acquired).toBe(true);
    }

    const joint = createJointAgentObserver(runLocalCommand, {
      herdr: {
        observe: () => ({
          source: 'Herdr',
          state: 'observed',
          observedAt: new Date().toISOString(),
          coverage: 'Herdr test',
          sameWorktree: 1,
          otherWorktree: 0,
          entries: [
            {
              address: 't1',
              agent: 'pi',
              status: 'running',
              cwd: mainDir,
              relation: 'same-worktree',
              self: 'no',
            },
          ],
        }),
      },
      orca: {
        observe: () => ({
          source: 'Orca',
          state: 'observed',
          observedAt: new Date().toISOString(),
          coverage: 'Orca test',
          sameWorktree: 0,
          otherWorktree: 2,
          entries: [
            {
              address: 'orca_session_id:11111111-1111-1111-1111-111111111111',
              agent: 'codex',
              status: 'idle',
              cwd: wtDir,
              relation: 'other-worktree',
              self: 'no',
            },
            {
              address: 'orca_session_id:22222222-2222-2222-2222-222222222222',
              agent: 'claude',
              status: 'running',
              cwd: wtDir,
              relation: 'other-worktree',
              self: 'no',
            },
          ],
        }),
      },
    });

    const obs = joint.observe(mainDir, undefined, 'lease-self');
    expect(obs.source).toBe('combined');
    expect(obs.sources).toHaveLength(3);
    const bySource = new Map(obs.sources?.map((source) => [source.source, source]));
    expect(bySource.get('Herdr')?.sameWorktree).toBe(1);
    expect(bySource.get('Orca')?.otherWorktree).toBe(2);

    const leases = bySource.get('Leases');
    expect(leases?.state).toBe('observed');
    expect(leases?.sameWorktree).toBe(1);
    expect(leases?.otherWorktree).toBe(2);
    expect(leases?.modeCounts).toEqual({ read: 2, write: 2 });
    const leaseEntries = new Map(leases?.entries.map((entry) => [entry.address, entry]));
    expect(leaseEntries.get('lease_session_id:lease-self')?.self).toBe('yes');
    expect(leaseEntries.get('lease_session_id:lease-main-reader')?.self).toBe('no');
    expect(leaseEntries.get('lease_session_id:lease-wt-writer')?.status).toBe('active write');
    expect(leaseEntries.get('lease_session_id:lease-wt-reader')?.status).toBe('active read');

    const formatted = formatAgentObservation(obs);
    expect(formatted).toContain('Herdr：同工作区 1 / 其他工作区 0');
    expect(formatted).toContain('Orca：同工作区 0 / 其他工作区 2');
    expect(formatted).toContain('Leases：同工作区 1 / 其他工作区 2');
    expect(formatted).toContain('read 2 / write 2');
    expect(formatted).toContain('各来源可能重复，不合计');
    expect(obs.sameWorktree).toBe(0);
    expect(obs.otherWorktree).toBe(0);
  });

  it('reports an observed empty Leases source when the lease directory is missing', () => {
    const { mainDir } = setupRepo();
    const joint = createJointAgentObserver(runLocalCommand, {
      herdr: { observe: () => undefined },
      orca: { observe: () => undefined },
    });

    const obs = joint.observe(mainDir);
    expect(obs.source).toBe('Leases');
    expect(obs.state).toBe('observed');
    expect(obs.error).toBeUndefined();
    expect(obs.sameWorktree).toBe(0);
    expect(obs.otherWorktree).toBe(0);
    expect(obs.entries).toEqual([]);
    expect(obs.modeCounts).toEqual({ read: 0, write: 0 });
    expect(formatAgentObservation(obs)).toContain('Leases：同工作区 0 / 其他工作区 0');
  });

  it('builds a structured handoff plan with target checkout and branch info', () => {
    const { mainDir, wtDir } = setupRepo();
    const target = selectWorktreeTarget(runLocalCommand, mainDir, wtDir);
    const sessionUuid = '11111111-1111-1111-1111-111111111111';
    const targetSessionUuid = '22222222-2222-2222-2222-222222222222';

    const handoff = createOrcaHandoff(runLocalCommand, {
      env: { ORCA_STRUCTURED_SESSION: '1', ORCA_AGENT_SESSION_ID: sessionUuid },
      resolveCli: () => '/usr/local/bin/orca',
      launch: (_cli, argv) => {
        if (argv[0] === 'status') {
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify({
              ok: true,
              result: {
                target: { kind: 'local' },
                caller: { live: true, orcaSessionId: sessionUuid },
                runtime: {
                  reachable: true,
                  runtimeId: 'rt-1',
                  capabilities: [
                    'agent.launch.v2',
                    'agent.launch.prompt-carry.v1',
                    'agent.launch.surface.v1',
                    'agent.launch.local-presentation.v1',
                    'agent-session.structured.v1',
                  ],
                },
              },
            }),
          };
        }
        if (argv[0] === 'worktree' && argv[1] === 'show') {
          const requestedPath = argv[3]?.slice('path:'.length);
          const isMain =
            requestedPath !== undefined && normalizedTestPath(requestedPath) === normalizedTestPath(mainDir);
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify({
              ok: true,
              result: {
                worktree: {
                  id: isMain ? 'wt-main-id' : 'wt-feat-id',
                  repoId: 'repo-1',
                  instanceId: 'inst-1',
                  hostId: 'local',
                  isBare: false,
                  path: requestedPath,
                  head: isMain ? target.record.head : target.record.head,
                  branch: isMain ? 'refs/heads/main' : 'refs/heads/feat/handoff',
                },
              },
            }),
          };
        }
        if (argv[0] === 'agent' && argv[1] === 'show') {
          const isSource = argv[2] === `orca_session_id:${sessionUuid}`;
          const sid = isSource ? sessionUuid : targetSessionUuid;
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify({
              ok: true,
              result: {
                kind: 'chat',
                orcaSessionId: sid,
                places: [
                  {
                    hostId: 'local',
                    agent: 'pi',
                    kind: 'chat',
                    orcaSessionId: sid,
                    worktreeId: isSource ? 'wt-main-id' : 'wt-feat-id',
                  },
                ],
              },
            }),
          };
        }
        return { code: 1, stderr: 'unexpected command', stdout: '' };
      },
    });

    expect(handoff.managed()).toBe(true);
    const plan = handoff.plan(mainDir, target, 'Continue implementing feature X');
    expect(plan.prompt).toContain(target.path);
    expect(plan.prompt).toContain('feat/handoff');
    expect(plan.prompt).toContain('Continue implementing feature X');
  });

  it('builds a host-neutral handoff bundle without Orca and reports unsupported Orca hosts', () => {
    const { mainDir, wtDir } = setupRepo();
    mkdirSync(path.join(wtDir, 'openspec', 'changes', 'demo-change'), { recursive: true });
    writeFileSync(
      path.join(wtDir, 'openspec', 'changes', 'demo-change', 'tasks.org'),
      [
        '* DONE Phase one',
        '** TODO Add multi-remote bundle',
        '** DOING Verify lease context',
        '',
      ].join('\n'),
    );
    const head = git(wtDir, 'rev-parse', 'HEAD');
    const remote = (host: string, worktree: string) => ({
      host,
      worktree,
      mainCheckout: '/srv/repo',
      mainPython: null,
      python: null,
      gitRemote: 'origin',
      syncedCommit: head,
    });
    const config: WorktreeConfig = {
      version: 2,
      revision: 1,
      repository: 'demo',
      task: 'handoff',
      branch: 'feat/handoff',
      change: 'demo-change',
      local: { worktree: wtDir, mainCheckout: mainDir, mainPython: null, python: null },
      remotes: {
        gpu: remote('gpu-box', '/srv/gpu/demo/handoff'),
        cpu: remote('cpu-box', '/srv/cpu/demo/handoff'),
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
    saveConfig(runLocalCommand, wtDir, previewConfig(runLocalCommand, wtDir, config), 'approved');

    const target = selectWorktreeTarget(runLocalCommand, mainDir, wtDir);
    const bundle = buildHandoffBundle(
      runLocalCommand,
      mainDir,
      target,
      'Continue the implementation',
      { ORCA_CLI_COMMAND: '/Applications/Orca.app/orca' },
    );
    expect(bundle.target).toEqual({ path: wtDir, branch: 'feat/handoff', head });
    expect(bundle.recommendedDispatcher).toBe('orca');
    expect(bundle.dispatchHint).toMatchObject({
      orchestrator: 'orca',
      agentHost: 'generic',
      target: path.resolve(wtDir),
    });
    expect(bundle.change).toBe('demo-change');
    expect(bundle.tasks.totalPending).toBe(2);
    expect(bundle.tasks.pending).toEqual([
      { state: 'TODO', title: 'Add multi-remote bundle' },
      { state: 'DOING', title: 'Verify lease context' },
    ]);
    expect(bundle.remotes).toEqual({
      defaultRemote: 'gpu',
      entries: [
        { name: 'cpu', host: 'cpu-box', worktree: '/srv/cpu/demo/handoff', syncedCommit: head },
        { name: 'gpu', host: 'gpu-box', worktree: '/srv/gpu/demo/handoff', syncedCommit: head },
      ],
    });
    expect(bundle.policy).toEqual({
      readOnly: true,
      inheritsApproval: false,
      transfersUncommittedChanges: false,
      verifyBeforeWrite: true,
    });
    expect(bundle.prompt).toContain('Do not inherit any approval');
    expect(bundle.prompt).toContain('Recommended dispatcher: orca');
    expect(bundle.prompt).toContain('demo-change');
    expect(bundle.prompt).toContain('gpu-box:/srv/gpu/demo/handoff');

    expect(orcaHandoffSupport({}, 'darwin')).toEqual({
      supported: false,
      diagnostic: 'ORCA_CLI_COMMAND is not available in this session.',
    });
    expect(orcaHandoffSupport({
      ORCA_CLI_COMMAND: '/Applications/Orca.app/orca',
      ORCA_STRUCTURED_SESSION: '1',
      ORCA_AGENT_SESSION_ID: '11111111-1111-1111-1111-111111111111',
    }, 'linux')).toMatchObject({ supported: false, diagnostic: expect.stringContaining('only on macOS') });
    expect(orcaHandoffSupport({
      ORCA_CLI_COMMAND: '/Applications/Orca.app/orca',
      ORCA_STRUCTURED_SESSION: '1',
      ORCA_AGENT_SESSION_ID: '11111111-1111-1111-1111-111111111111',
    }, 'darwin')).toEqual({ supported: true });
  });
});
