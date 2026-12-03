import {
  HandoffError,
  runHostJson,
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

  runHostJson(
    deps.run,
    'herdr',
    [...plan.startPrefix, '--pane', pane, '--', ...plan.agentArgs],
    { cwd: deps.cwd, code: 'placement_failed', step: 'start agent', steps }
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
