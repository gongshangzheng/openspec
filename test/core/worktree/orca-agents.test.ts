import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createJointAgentObserver,
  formatAgentObservation,
} from '../../../src/core/worktree/orca/agents.js';
import { createOrcaAgentObserver } from '../../../src/core/worktree/orca/orca-agent-observer.js';
import { resolveOrcaSessionCli } from '../../../src/core/worktree/orca/orca-worktree.js';
import { createOrcaHandoff } from '../../../src/core/worktree/orca/orca-worktree-handoff.js';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import { selectWorktreeTarget } from '../../../src/core/worktree/repository/targets.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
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

  it('aggregates Herdr and Orca agent counts separately without collapsing', () => {
    const { mainDir, wtDir } = setupRepo();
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

    const obs = joint.observe(mainDir);
    expect(obs.source).toBe('combined');
    expect(obs.sources).toHaveLength(2);
    const formatted = formatAgentObservation(obs);
    expect(formatted).toContain('Herdr：同工作区 1 / 其他工作区 0');
    expect(formatted).toContain('Orca：同工作区 0 / 其他工作区 2');
    expect(formatted).toContain('各来源可能重复，不合计');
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
          const isMain = requestedPath === mainDir;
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
});
