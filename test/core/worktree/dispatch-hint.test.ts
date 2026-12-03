import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildDispatchHint,
  type DispatchHint,
} from '../../../src/core/worktree/orca/dispatch-hint.js';
import { runRuntimeAction } from '../../../src/core/worktree/runtime.js';
import { runLocalCommand } from '../../../src/core/worktree/platform/launch.js';

const targetInput = path.join(tmpdir(), 'openspec-dispatch', 'nested', '..', 'worktree');
const target = path.resolve(targetInput);

function hint(env: NodeJS.ProcessEnv): DispatchHint {
  return buildDispatchHint(env, targetInput);
}

describe('environment-aware dispatch hints', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('recommends hc on Herdr Desktop', () => {
    const result = hint({ HC_TERMINAL_ID: 'terminal-1' });
    expect(result).toMatchObject({
      orchestrator: 'herdr-desktop',
      agentHost: 'generic',
      recommendedDispatcher: 'hc',
      target,
      swarmRequiresUser: false,
    });
    expect(result.text).toContain(`hc run --bg --cwd ${target}`);
    expect(result.text).toContain('herdr-app');
    expect(result.text).toContain('hc get');
    expect(result.text).toContain('hc read');
    expect(result.text).toContain('hc wait');
  });

  it('recommends herdr CLI on legacy Herdr TUI', () => {
    const result = hint({ HERDR_ENV: '1' });
    expect(result).toMatchObject({
      orchestrator: 'herdr-tui',
      agentHost: 'generic',
      recommendedDispatcher: 'herdr',
      target,
    });
    expect(result.text).toContain('herdr agent');
    expect(result.text).toContain('herdr pane');
    expect(result.text).toContain(target);
  });

  it('recommends Orca orchestration when an ORCA marker is present', () => {
    const result = hint({ ORCA_AGENT_SESSION_ID: '11111111-1111-1111-1111-111111111111' });
    expect(result).toMatchObject({
      orchestrator: 'orca',
      agentHost: 'generic',
      recommendedDispatcher: 'orca',
      target,
    });
    expect(result.text).toContain('--format orca');
    expect(result.text).toContain('orca');
    expect(result.text).toContain(target);
  });

  it('recommends invoke_subagent and blocks self-triggered swarm on pure Antigravity', () => {
    const result = hint({ ANTIGRAVITY_AGENT: '1' });
    expect(result).toMatchObject({
      orchestrator: 'generic',
      agentHost: 'antigravity',
      recommendedDispatcher: 'invoke_subagent',
      swarmRequiresUser: true,
      target,
    });
    expect(result.text).toContain('invoke_subagent');
    expect(result.text).toContain('workspace: "share"');
    expect(result.text).toContain('workspace: "branch"');
    expect(result.text).toContain('/swarm');
    expect(result.text).toMatch(/不得.*自行调用\s*\/swarm/u);
    expect(result.text).toContain('--format bundle');
    expect(result.text).toContain('openspec worktree lease acquire');
  });

  it('keeps both layers for Antigravity nested in Herdr Desktop', () => {
    const result = hint({ ANTIGRAVITY_AGENT: '1', HC_TERMINAL_ID: 'terminal-1' });
    expect(result).toMatchObject({
      orchestrator: 'herdr-desktop',
      agentHost: 'antigravity',
      recommendedDispatcher: 'invoke_subagent',
      target,
      swarmRequiresUser: true,
    });
    expect(result.text).toContain(`hc run --bg --cwd ${target}`);
    expect(result.text).toContain('invoke_subagent');
    expect(result.text).toMatch(/不得.*自行调用\s*\/swarm/u);
  });

  it('keeps both layers for Antigravity nested in Orca', () => {
    const result = hint({ ANTIGRAVITY_AGENT: '1', ORCA_CLI_COMMAND: '/Applications/Orca.app/orca' });
    expect(result).toMatchObject({
      orchestrator: 'orca',
      agentHost: 'antigravity',
      recommendedDispatcher: 'invoke_subagent',
      target,
      swarmRequiresUser: true,
    });
    expect(result.text).toContain('--format orca');
    expect(result.text).toContain('invoke_subagent');
    expect(result.text).toMatch(/不得.*自行调用\s*\/swarm/u);
  });

  it('falls back to host-neutral bundle and lease guidance', () => {
    const result = hint({});
    expect(result).toMatchObject({
      orchestrator: 'generic',
      agentHost: 'generic',
      recommendedDispatcher: 'native-subagent',
      target,
      swarmRequiresUser: false,
    });
    expect(result.text).toContain(`--format bundle`);
    expect(result.text).toContain('openspec worktree lease acquire');
    expect(result.text).toContain(target);
    expect(result.text).not.toContain('/swarm');
  });

  it('attaches dispatchHint to runtime agents output and reminders', async () => {
    vi.stubEnv('ANTIGRAVITY_AGENT', '1');
    const result = await runRuntimeAction(
      {
        run: runLocalCommand,
        confirm: async () => 'approved',
        assertCurrent: () => undefined,
        observeAgents: () => ({
          state: 'observed',
          entries: [],
          sameWorktree: 0,
          otherWorktree: 0,
        }),
      },
      process.cwd(),
      { action: 'agents' },
    );
    const details = result.details as { dispatchHint: DispatchHint; reminders: readonly string[] };
    expect(details.dispatchHint.agentHost).toBe('antigravity');
    expect(details.dispatchHint.target).toBe(path.resolve(process.cwd()));
    expect(details.reminders.at(-1)).toBe(details.dispatchHint.text);
    expect(details.dispatchHint.text).toMatch(/不得.*自行调用\s*\/swarm/u);
  });
});
