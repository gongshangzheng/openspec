import { describe, expect, it } from 'vitest';
import {
  detectHandoffBackend,
  executeVisibleHandoff,
  HandoffError,
  parseHandoffBackend,
  parseHandoffPlace,
  resolveHandoffTarget,
  type HostCommandResult,
  type RunHostCommand,
} from '../../../src/core/worktree/handoff/index.js';
import { handoffNameFor, planDesktopHandoff, planTuiHandoff } from '../../../src/core/worktree/handoff/host-plan.js';

interface Call {
  readonly executable: string;
  readonly argv: readonly string[];
}

type Responder = (executable: string, argv: readonly string[]) => HostCommandResult | undefined;

function fakeRunner(responder: Responder): { run: RunHostCommand; calls: Call[] } {
  const calls: Call[] = [];
  const run: RunHostCommand = (executable, argv) => {
    calls.push({ executable, argv: [...argv] });
    const answer = responder(executable, argv);
    if (!answer) throw new Error(`unexpected host call: ${executable} ${argv.join(' ')}`);
    return answer;
  };
  return { run, calls };
}

function json(value: unknown): HostCommandResult {
  return { code: 0, stdout: JSON.stringify(value), stderr: '' };
}

const target = '/work/trees/feat-demo';
const desktopCaller = {
  address: 't1',
  state: 'live',
  labels: { 'herdr.space': 'sp-caller' },
  status: { app: 'pi' },
};

describe('handoff host detection', () => {
  it('prefers an explicit host over the environment', () => {
    expect(detectHandoffBackend({ HC_TERMINAL_ID: 't1' }, 'orca')).toBe('orca');
  });

  it('maps each host environment to its backend', () => {
    expect(detectHandoffBackend({ HC_TERMINAL_ID: 't1' })).toBe('herdr-desktop');
    expect(detectHandoffBackend({ HERDR_ENV: '1' })).toBe('herdr-tui');
    expect(detectHandoffBackend({ ORCA_STRUCTURED_SESSION: '1' })).toBe('orca');
  });

  it('prefers the innermost host when a legacy pane runs inside a Desktop terminal', () => {
    expect(detectHandoffBackend({ HC_TERMINAL_ID: 't1', HERDR_ENV: '1' })).toBe('herdr-tui');
    expect(detectHandoffBackend({ HC_TERMINAL_ID: 't1', HERDR_PANE_ID: 'w1:p1' })).toBe('herdr-tui');
  });

  it('refuses to guess when no host identifies the session', () => {
    try {
      detectHandoffBackend({});
      throw new Error('expected a failure');
    } catch (error) {
      expect(error).toBeInstanceOf(HandoffError);
      expect((error as HandoffError).code).toBe('host_unsupported');
      expect((error as HandoffError).diagnostic.fix).toContain('--handoff-host');
    }
  });

  it('rejects unknown host and placement values', () => {
    expect(() => parseHandoffBackend('tmux')).toThrow(/Unknown handoff host/);
    expect(() => parseHandoffPlace('left')).toThrow(/Unknown handoff placement/);
    expect(parseHandoffPlace('right')).toBe('right');
  });
});

describe('handoff plans', () => {
  it('derives host-safe terminal names from the branch', () => {
    expect(handoffNameFor('feat/demo', '/work/trees/feat-demo')).toBe('wt-demo');
    expect(handoffNameFor(null, '/work/trees/feat-demo')).toBe('wt-feat-demo');
    expect(handoffNameFor('feat/' + 'x'.repeat(50), target).length).toBeLessThanOrEqual(32);
    expect(handoffNameFor('feat/a b c', target)).toBe('wt-a-b-c');
  });

  it('passes the brief as the agent first message and keeps the worker independent', () => {
    const plan = planDesktopHandoff({
      targetPath: target,
      branch: 'feat/demo',
      agent: 'pi',
      brief: 'Resume the failing test work',
    });
    expect(plan.runArgv).toEqual([
      'run',
      '--bg',
      '--json',
      '--name',
      'wt-demo',
      '--cwd',
      target,
      '--no-parent',
      '--outlive-parent',
      '--',
      'pi',
      'Resume the failing test work',
    ]);
    expect(plan.keepPlace).toBe('tab');
  });

  it('uses the agy prompt flag for agy and a pane split for the legacy host', () => {
    const desktop = planDesktopHandoff({ targetPath: target, branch: 'feat/demo', agent: 'agy', brief: 'b' });
    expect(desktop.runArgv.slice(-3)).toEqual(['agy', '--prompt-interactive', 'b']);

    const tui = planTuiHandoff({ targetPath: target, branch: 'feat/demo', agent: 'pi', brief: 'b', place: 'down' });
    expect(tui.splitArgv).toEqual(['pane', 'split', '--direction', 'down', '--cwd', target, '--no-focus']);
    expect(tui.startPrefix).toEqual(['agent', 'start', 'wt-demo', '--kind', 'pi', '--timeout', '60000']);
  });
});

describe('visible handoff execution', () => {
  it('runs, places, renames, and verifies a Herdr Desktop terminal', () => {
    const { run, calls } = fakeRunner((executable, argv) => {
      if (executable === 'hc' && argv[0] === 'get' && argv[1] === 't1') return json(desktopCaller);
      if (executable === 'hc' && argv[0] === 'run') {
        return json({ address: 't2', agent: 'pi', cwd: target, name: 'wt-demo', state: 'live' });
      }
      if (executable === 'herdr-app') return json(argv.includes('terminal.keep') ? { tab: 'tb1' } : {});
      if (executable === 'hc' && argv[0] === 'get' && argv[1] === 't2') {
        return json({
          address: 't2',
          state: 'live',
          cwd: target,
          keep: true,
          die_with_parent: false,
          labels: { 'herdr.space': 'sp-caller', where: 'openspec / wt-demo' },
          first_message: { sent: true },
        });
      }
      return undefined;
    });

    const resolution = resolveHandoffTarget(
      { target: { path: target, branch: 'feat/demo' }, summary: 'continue' },
      { run, env: { HC_TERMINAL_ID: 't1' }, cwd: '/work/trees/main', wait: () => {} }
    );
    expect(resolution.kind).toBe('visible');
    if (resolution.kind !== 'visible') throw new Error('expected a visible plan');

    const receipt = executeVisibleHandoff(resolution.plan, {
      run,
      env: { HC_TERMINAL_ID: 't1' },
      cwd: '/work/trees/main',
    });

    expect(receipt).toMatchObject({
      backend: 'herdr-desktop',
      name: 'wt-demo',
      terminal: 't2',
      tab: 'tb1',
      space: 'sp-caller',
      briefDelivered: true,
    });
    // Two reads: one resolves the caller's agent for the plan, one re-verifies the
    // caller and its space immediately before the launch.
    expect(calls.map((call) => call.argv[0]).slice(0, 3)).toEqual(['get', 'get', 'run']);
    const keep = calls.find((call) => call.argv.includes('terminal.keep'));
    expect(keep?.argv).toEqual(['do', 'terminal.keep', '--terminal', 't2', '--place', 'tab']);
    const rename = calls.find((call) => call.argv.includes('tab.rename'));
    expect(rename?.argv).toEqual(['do', 'tab.rename', '--id', 'tb1', '--name', 'wt-demo']);
  });

  it('fails when the terminal is not actually on screen', () => {
    const { run } = fakeRunner((executable, argv) => {
      if (executable === 'hc' && argv[0] === 'get' && argv[1] === 't1') return json(desktopCaller);
      if (executable === 'hc' && argv[0] === 'run') return json({ address: 't2' });
      if (executable === 'herdr-app') return json(argv.includes('terminal.keep') ? { tab: 'tb1' } : {});
      if (executable === 'hc' && argv[0] === 'get') {
        return json({ address: 't2', state: 'live', cwd: target, keep: false, die_with_parent: false, labels: {} });
      }
      return undefined;
    });
    const resolution = resolveHandoffTarget(
      { target: { path: target, branch: 'feat/demo' } },
      { run, env: { HC_TERMINAL_ID: 't1' }, cwd: '/work/trees/main', wait: () => {} }
    );
    if (resolution.kind !== 'visible') throw new Error('expected a visible plan');

    expect(() =>
      executeVisibleHandoff(resolution.plan, { run, env: { HC_TERMINAL_ID: 't1' }, cwd: '/work/trees/main', wait: () => {} })
    ).toThrow(/visible tab/);
  });

  it('fails when the brief never reached the agent', () => {
    const { run } = fakeRunner((executable, argv) => {
      if (executable === 'hc' && argv[0] === 'get' && argv[1] === 't1') return json(desktopCaller);
      if (executable === 'hc' && argv[0] === 'run') return json({ address: 't2' });
      if (executable === 'herdr-app') return json(argv.includes('terminal.keep') ? { tab: 'tb1' } : {});
      if (executable === 'hc' && argv[0] === 'get') {
        return json({
          address: 't2',
          state: 'live',
          cwd: target,
          keep: true,
          die_with_parent: false,
          labels: { where: 'openspec / wt-demo' },
          first_message: { sent: false, reason: 'trust dialog' },
        });
      }
      return undefined;
    });
    const resolution = resolveHandoffTarget(
      { target: { path: target, branch: 'feat/demo' } },
      { run, env: { HC_TERMINAL_ID: 't1' }, cwd: '/work/trees/main', wait: () => {} }
    );
    if (resolution.kind !== 'visible') throw new Error('expected a visible plan');

    try {
      executeVisibleHandoff(resolution.plan, { run, env: { HC_TERMINAL_ID: 't1' }, cwd: '/work/trees/main', wait: () => {} });
      throw new Error('expected a failure');
    } catch (error) {
      expect((error as HandoffError).code).toBe('brief_not_delivered');
      expect((error as HandoffError).steps).toContain('place terminal');
    }
  });

  it('splits, starts, and verifies a legacy Herdr pane', () => {
    const { run, calls } = fakeRunner((executable, argv) => {
      if (executable !== 'herdr') return undefined;
      if (argv[0] === 'pane' && argv[1] === 'split') return json({ pane: { pane_id: 'w1:p1' } });
      if (argv[0] === 'pane' && argv[1] === 'run') return { code: 0, stdout: '', stderr: '' };
      if (argv[0] === 'pane' && argv[1] === 'wait-output') return json({ matched: true });
      if (argv[0] === 'agent' && argv[1] === 'start') return json({ name: 'wt-demo' });
      if (argv[0] === 'agent' && argv[1] === 'get') return json({ name: 'wt-demo', state: 'idle' });
      return undefined;
    });
    const resolution = resolveHandoffTarget(
      { target: { path: target, branch: 'feat/demo' }, agent: 'pi' },
      { run, env: { HERDR_ENV: '1' }, cwd: '/work/trees/main', wait: () => {} }
    );
    if (resolution.kind !== 'visible') throw new Error('expected a visible plan');

    const receipt = executeVisibleHandoff(resolution.plan, {
      run,
      env: { HERDR_ENV: '1' },
      cwd: '/work/trees/main',
    });

    expect(receipt).toMatchObject({ backend: 'herdr-tui', terminal: 'w1:p1', briefDelivered: true });
    const start = calls.find((call) => call.argv[1] === 'start');
    expect(start?.argv).toEqual([
      'agent',
      'start',
      'wt-demo',
      '--kind',
      'pi',
      '--timeout',
      '60000',
      '--pane',
      'w1:p1',
      '--',
      'Continue task in feat/demo',
    ]);
  });

  it('reports a missing host CLI through the runner seam', () => {
    const { run } = fakeRunner(() => {
      throw new HandoffError('host_cli_unavailable', 'Host command not found on PATH: hc');
    });
    const resolution = resolveHandoffTarget(
      { target: { path: target, branch: 'feat/demo' }, agent: 'pi' },
      { run, env: { HC_TERMINAL_ID: 't1' }, cwd: '/work/trees/main', wait: () => {} }
    );
    if (resolution.kind !== 'visible') throw new Error('expected a visible plan');

    expect(() =>
      executeVisibleHandoff(resolution.plan, { run, env: { HC_TERMINAL_ID: 't1' }, cwd: '/work/trees/main', wait: () => {} })
    ).toThrow(/not found on PATH/);
  });

  it('keeps Orca behind an explicit or structured-chat choice', () => {
    expect(
      resolveHandoffTarget({ target: { path: target, branch: 'feat/demo' }, host: 'orca' }, {}).kind
    ).toBe('orca');
    expect(
      resolveHandoffTarget(
        { target: { path: target, branch: 'feat/demo' } },
        { env: { ORCA_STRUCTURED_SESSION: '1' } }
      ).kind
    ).toBe('orca');
  });
});
