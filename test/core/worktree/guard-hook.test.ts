import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateGuardHook,
  GUARD_HOOK_DENY_REASON,
  type GuardHookResult,
} from '../../../src/core/worktree/guard-hook.js';

function runCommand(command: string): GuardHookResult {
  return evaluateGuardHook({
    toolCall: { name: 'run_command', args: { CommandLine: command } },
  });
}

function runChecks(commands: readonly string[]): GuardHookResult {
  return evaluateGuardHook({
    toolCall: {
      name: 'mcp_agy-fast_fast_run_checks',
      args: { commands: commands.map((command) => ({ command })) },
    },
  });
}

describe('Antigravity PreToolUse guard hook', () => {
  it('denies bare, -C, and chained git worktree add commands', () => {
    for (const command of [
      'git worktree add ../feature',
      'git -C /repo worktree add ../feature',
      'cd /repo && git worktree add ../feature',
      'git status; git worktree add ../feature',
      'env GIT_DIR=/repo/.git git worktree add ../feature',
      'git -c core.quotePath=false worktree add ../feature',
      'bash -c "git worktree add ../feature"',
    ]) {
      const result = runCommand(command);
      expect(result, command).toEqual({ decision: 'deny', reason: GUARD_HOOK_DENY_REASON });
    }
  });

  it('denies a bare add inside the MCP fast run checks command list', () => {
    const result = runChecks(['git status', 'git worktree add ../feature']);
    expect(result).toEqual({ decision: 'deny', reason: GUARD_HOOK_DENY_REASON });
  });

  it('passes through safe worktree commands and ordinary shell commands', () => {
    for (const command of [
      'openspec worktree add feature',
      'openspec worktree list',
      'git worktree list',
      'git worktree prune',
      'git status',
      'npm test',
      'echo "git worktree add ../feature"',
    ]) {
      expect(runCommand(command), command).toEqual({});
    }
    expect(runChecks(['openspec worktree list', 'git worktree list'])).toEqual({});
  });

  it('passes through non-target tools and never returns an allow decision', () => {
    expect(evaluateGuardHook({ toolCall: { name: 'read_file', args: {} } })).toEqual({});
    expect(evaluateGuardHook({})).toEqual({});
    expect(JSON.stringify(runCommand('git worktree add ../feature'))).not.toContain('"allow"');
    expect(JSON.stringify(runCommand('git worktree list'))).not.toContain('"allow"');
  });

  it('serves the payload through the CLI stdin contract', () => {
    const cli = path.resolve(process.cwd(), 'bin', 'openspec.js');
    const deniedRun = spawnSync(process.execPath, [cli, 'worktree', 'guard-hook'], {
      input: JSON.stringify({
        toolCall: { name: 'run_command', args: { CommandLine: 'git worktree add ../feature' } },
      }),
      encoding: 'utf8',
    });
    expect(deniedRun.status).toBe(0);
    expect(JSON.parse(deniedRun.stdout)).toEqual({
      decision: 'deny',
      reason: GUARD_HOOK_DENY_REASON,
    });

    const safeRun = spawnSync(process.execPath, [cli, 'worktree', 'guard-hook'], {
      input: JSON.stringify({
        toolCall: { name: 'run_command', args: { CommandLine: 'git worktree list' } },
      }),
      encoding: 'utf8',
    });
    expect(safeRun.status).toBe(0);
    expect(JSON.parse(safeRun.stdout)).toEqual({});
    expect(safeRun.stdout).not.toContain('"allow"');
  });
});
