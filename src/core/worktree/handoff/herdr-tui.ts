import {
  HandoffError,
  runHostJson,
  runHostOk,
  type HandoffReceipt,
  type HostHandoffDeps,
} from './host.js';
import type { TuiHandoffPlan } from './host-plan.js';

function pickPaneId(source: Record<string, unknown>): string | undefined {
  const candidates: unknown[] = [
    source.pane,
    source.pane_id,
    (source.result as Record<string, unknown> | undefined)?.pane,
    ((source.result as Record<string, unknown> | undefined)?.pane as Record<string, unknown> | undefined)?.pane_id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      const id = (candidate as Record<string, unknown>).pane_id;
      if (typeof id === 'string' && id.length > 0) return id;
    }
  }
  return undefined;
}

/**
 * A freshly split pane returns before its shell reaches the prompt. Typing an
 * agent start into a booting shell loses the command, so probe the shell with a
 * marker and wait for its echo first.
 */
function waitForShellPrompt(deps: HostHandoffDeps, pane: string, steps: readonly string[]): void {
  const marker = '__openspec_handoff_ready__';
  runHostOk(deps.run, 'herdr', ['pane', 'run', pane, `echo ${marker}`], {
    cwd: deps.cwd,
    code: 'placement_failed',
    step: 'wait for shell',
    steps,
  });
  runHostJson(
    deps.run,
    'herdr',
    ['pane', 'wait-output', pane, '--match', marker, '--timeout', '10000'],
    { cwd: deps.cwd, code: 'placement_failed', step: 'wait for shell', steps, timeoutMs: 20_000 }
  );
}

/**
 * Start one visible legacy-Herdr pane in the target worktree. The split pane is
 * part of the layout by construction, so visibility follows from the split.
 */
export function startTuiHandoff(plan: TuiHandoffPlan, deps: HostHandoffDeps): HandoffReceipt {
  const steps: string[] = [];
  const split = runHostJson(deps.run, 'herdr', plan.splitArgv, {
    cwd: deps.cwd,
    code: 'placement_failed',
    step: 'split pane',
    steps,
  });
  const pane = pickPaneId(split);
  if (!pane) {
    throw new HandoffError('placement_failed', 'herdr pane split did not report a pane id.', {
      steps: [...steps, 'split pane'],
      failedStep: 'split pane',
    });
  }
  steps.push('split pane');
  waitForShellPrompt(deps, pane, steps);
  steps.push('wait for shell');

  runHostJson(
    deps.run,
    'herdr',
    [...plan.startPrefix, '--pane', pane, '--', ...plan.agentArgs],
    // `agent start` waits for Herdr to detect the agent, which outlives the
    // default host timeout; give it room and let herdr's own --timeout decide.
    { cwd: deps.cwd, code: 'placement_failed', step: 'start agent', steps, timeoutMs: 90_000 }
  );
  steps.push('start agent');

  const readback = runHostJson(deps.run, 'herdr', ['agent', 'get', plan.name], {
    cwd: deps.cwd,
    code: 'brief_not_delivered',
    step: 'verify agent',
    steps,
  });
  steps.push('verify agent');
  if (readback.state === 'missing' || readback.found === false) {
    throw new HandoffError('brief_not_delivered', 'The started agent is not reachable by name.', {
      steps,
      failedStep: 'verify agent',
      hint: 'Read the pane, resolve any startup dialog, then send the brief again.',
    });
  }

  return {
    backend: 'herdr-tui',
    target: plan.target,
    agent: plan.agent,
    name: plan.name,
    place: 'pane',
    terminal: pane,
    briefDelivered: true,
  };
}
