import {
  HandoffError,
  defaultHostWait,
  parseJsonObject,
  runHostJson,
  sameDirectory,
  type HandoffReceipt,
  type HostHandoffDeps,
} from './host.js';
import { handoffNameAttempt, type DesktopHandoffPlan } from './host-plan.js';

function pickString(source: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!source) return undefined;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

function pickPath(source: Record<string, unknown> | undefined, path: readonly string[]): string | undefined {
  let current: unknown = source;
  for (const key of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'string' && current.length > 0 ? current : undefined;
}

/**
 * A live terminal keeps its name, so a second handoff to the same worktree would
 * fail with `name_taken`. Retry a bounded number of suffixed names and report the
 * one that was actually used.
 */
function startWithUniqueName(
  deps: HostHandoffDeps,
  plan: DesktopHandoffPlan,
  steps: readonly string[]
): { readonly launched: Record<string, unknown>; readonly name: string } {
  let lastDetail = '';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = handoffNameAttempt(plan.name, attempt);
    const argv = [...plan.runArgv];
    const nameIndex = argv.indexOf('--name');
    if (nameIndex >= 0) argv[nameIndex + 1] = candidate;
    const result = deps.run('hc', argv, { cwd: deps.cwd });
    if (result.code === 0) {
      const parsed = parseJsonObject(result.stdout);
      if (!parsed) {
        throw new HandoffError('placement_failed', 'hc run did not return JSON.', {
          steps: [...steps, 'start terminal'],
          failedStep: 'start terminal',
        });
      }
      return { launched: parsed, name: candidate };
    }
    lastDetail = `${result.stderr}${result.stdout}`.trim();
    if (!/name_taken/iu.test(lastDetail)) break;
    wait(deps);
  }
  throw new HandoffError('placement_failed', `hc run failed: ${lastDetail || 'unknown error'}`, {
    steps: [...steps, 'start terminal'],
    failedStep: 'start terminal',
  });
}

const REGISTRATION_ATTEMPTS = 20;
const PLACEMENT_ATTEMPTS = 30;
const POLL_INTERVAL_MS = 200;

function wait(deps: HostHandoffDeps): void {
  (deps.wait ?? defaultHostWait)(POLL_INTERVAL_MS);
}

function readTerminal(deps: HostHandoffDeps, terminal: string): Record<string, unknown> {
  return runHostJson(deps.run, 'hc', ['get', terminal, '--json'], {
    cwd: deps.cwd,
    code: 'placement_failed',
    step: 'verify terminal',
    steps: [],
  });
}

/**
 * `hc run --bg` returns before the window registers the terminal, so a keep
 * issued immediately can answer "no running terminal". Poll briefly instead of
 * failing a launch that is still settling.
 */
function waitForRegistration(deps: HostHandoffDeps, terminal: string): void {
  for (let attempt = 0; attempt < REGISTRATION_ATTEMPTS; attempt += 1) {
    const current = readTerminal(deps, terminal);
    if (current.state === 'live') return;
    wait(deps);
  }
  throw new HandoffError('placement_failed', `Terminal ${terminal} never became live.`, {
    failedStep: 'start terminal',
  });
}

/**
 * The app registers a freshly started terminal a moment after the core does, so
 * `terminal.keep` can answer "no running terminal" for a launch that is fine.
 * Retry that specific answer within a bounded window; any other failure is real.
 */
function placeTerminal(
  deps: HostHandoffDeps,
  terminal: string,
  place: string,
  steps: readonly string[]
): Record<string, unknown> {
  for (let attempt = 0; attempt < REGISTRATION_ATTEMPTS; attempt += 1) {
    const result = deps.run('herdr-app', ['do', 'terminal.keep', '--terminal', terminal, '--place', place], {
      cwd: deps.cwd,
    });
    if (result.code === 0) {
      const parsed = result.stdout.trim() ? JSON.parse(result.stdout) as unknown : {};
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    }
    const detail = `${result.stderr}${result.stdout}`;
    if (!/no running terminal/iu.test(detail)) {
      throw new HandoffError('placement_failed', `herdr-app do terminal.keep failed: ${detail.trim()}`, {
        steps: [...steps, 'place terminal'],
        failedStep: 'place terminal',
      });
    }
    wait(deps);
  }
  throw new HandoffError('placement_failed', 'The window never registered the new terminal.', {
    steps: [...steps, 'place terminal'],
    failedStep: 'place terminal',
    hint: 'Keep the terminal on screen with terminal.keep before reporting the handoff.',
  });
}

/** `terminal.keep` answers `pending: true`; visibility is only proven by the readback. */
function waitForPlacement(deps: HostHandoffDeps, terminal: string): Record<string, unknown> {
  let current = readTerminal(deps, terminal);
  for (let attempt = 0; attempt < PLACEMENT_ATTEMPTS; attempt += 1) {
    const labels = current.labels && typeof current.labels === 'object' && !Array.isArray(current.labels)
      ? (current.labels as Record<string, unknown>)
      : {};
    if (current.keep === true && pickString(labels, ['where']) !== undefined) return current;
    if (current.state !== 'live') break;
    wait(deps);
    current = readTerminal(deps, terminal);
  }
  return current;
}

/** The caller's terminal address, verified to be live before anything new starts. */
function readCaller(
  deps: HostHandoffDeps
): { readonly address: string; readonly agent?: string; readonly space?: string } {
  const terminalId = deps.env.HC_TERMINAL_ID;
  if (!terminalId) {
    throw new HandoffError('host_unsupported', 'Herdr Desktop did not identify this session.', {
      hint: 'Run the switch from a Herdr Desktop terminal, or pass --handoff-host.',
    });
  }
  const caller = runHostJson(deps.run, 'hc', ['get', terminalId, '--json'], {
    cwd: deps.cwd,
    code: 'host_cli_unavailable',
    step: 'read caller terminal',
    steps: [],
  });
  if (caller.state !== 'live') {
    throw new HandoffError('host_cli_unavailable', `Caller terminal ${terminalId} is not live.`, {
      steps: ['read caller terminal'],
      failedStep: 'read caller terminal',
    });
  }
  const labels = caller.labels && typeof caller.labels === 'object' && !Array.isArray(caller.labels)
    ? (caller.labels as Record<string, unknown>)
    : {};
  const status = caller.status && typeof caller.status === 'object' && !Array.isArray(caller.status)
    ? (caller.status as Record<string, unknown>)
    : {};
  return {
    address: pickString(caller, ['address']) ?? terminalId,
    agent: pickString(status, ['app']) ?? pickString(caller, ['agent']),
    space: pickString(labels, ['herdr.space']),
  };
}

/** Resolve the agent to launch: the caller's own agent unless the user asked for another. */
export function resolveDesktopAgent(deps: HostHandoffDeps, requested?: string): string {
  if (requested) return requested;
  return readCaller(deps).agent ?? 'pi';
}

/**
 * Start one visible Herdr Desktop terminal in the target worktree and prove it
 * landed on screen. Run and keep are one operation: nothing is reported between
 * them, because an un-kept terminal is invisible by design.
 */
export function startDesktopHandoff(
  plan: DesktopHandoffPlan,
  deps: HostHandoffDeps
): HandoffReceipt {
  const steps: string[] = [];
  const caller = readCaller(deps);
  steps.push('read caller terminal');

  const { launched, name } = startWithUniqueName(deps, plan, steps);
  const terminal = pickString(launched, ['address', 'terminal']);
  if (!terminal) {
    throw new HandoffError('placement_failed', 'hc run did not report a terminal address.', {
      steps: [...steps, 'start terminal'],
      failedStep: 'start terminal',
    });
  }
  steps.push('start terminal');
  waitForRegistration(deps, terminal);

  if (caller.space) {
    runHostJson(deps.run, 'herdr-app', ['do', 'space.select', '--id', caller.space], {
      cwd: deps.cwd,
      code: 'placement_failed',
      step: 'select caller space',
      steps,
    });
    steps.push('select caller space');
  }

  const kept = placeTerminal(deps, terminal, plan.keepPlace, steps);
  steps.push('place terminal');
  const tab =
    pickString(kept, ['tab', 'tab_id', 'id']) ??
    pickPath(kept, ['result', 'tab']) ??
    pickPath(kept, ['result', 'tab_id']);

  if (tab) {
    runHostJson(deps.run, 'herdr-app', ['do', 'tab.rename', '--id', tab, '--name', name], {
      cwd: deps.cwd,
      code: 'placement_failed',
      step: 'rename tab',
      steps,
    });
    steps.push('rename tab');
  }

  const readback = waitForPlacement(deps, terminal);
  steps.push('verify terminal');

  const cwd = pickPath(readback, ['cwd']) ?? pickPath(readback, ['foreground', 'cwd']);
  if (cwd === undefined || !sameDirectory(cwd, plan.target)) {
    throw new HandoffError(
      'placement_failed',
      `The started terminal is not in the target worktree (${cwd ?? 'unknown'}).`,
      { steps, failedStep: 'verify terminal' }
    );
  }
  const labels = readback.labels && typeof readback.labels === 'object' && !Array.isArray(readback.labels)
    ? (readback.labels as Record<string, unknown>)
    : {};
  if (readback.keep !== true || pickString(labels, ['where']) === undefined) {
    throw new HandoffError('placement_failed', 'The started terminal is running without a visible tab.', {
      steps,
      failedStep: 'place terminal',
      hint: 'Keep the terminal on screen with terminal.keep before reporting the handoff.',
    });
  }
  if (readback.die_with_parent === true) {
    throw new HandoffError('placement_failed', 'The started terminal ends with the caller.', {
      steps,
      failedStep: 'start terminal',
      hint: 'Start it with --no-parent --outlive-parent so closing this tab keeps it alive.',
    });
  }
  const firstMessage = readback.first_message && typeof readback.first_message === 'object'
    ? (readback.first_message as Record<string, unknown>)
    : undefined;
  if (firstMessage && firstMessage.sent === false) {
    throw new HandoffError('brief_not_delivered', 'The brief was not delivered to the new agent.', {
      steps,
      failedStep: 'deliver brief',
      hint:
        'Read the terminal, resolve any startup dialog, then send the brief again; do not start a second terminal.',
    });
  }

  return {
    backend: 'herdr-desktop',
    target: plan.target,
    agent: plan.agent,
    name,
    place: plan.keepPlace,
    terminal,
    ...(tab === undefined ? {} : { tab }),
    ...(caller.space === undefined ? {} : { space: caller.space }),
    briefDelivered: true,
  };
}
