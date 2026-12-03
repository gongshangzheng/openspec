import type { HandoffPlace } from './host.js';

/** Herdr names must match the host's own rule: 1-32 of a-z 0-9 - _ and start with a letter. */
const HERDR_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

export interface HandoffPlanInput {
  readonly targetPath: string;
  readonly branch: string | null;
  readonly agent: string;
  readonly brief: string;
  readonly place?: HandoffPlace;
}

export interface DesktopHandoffPlan {
  readonly backend: 'herdr-desktop';
  readonly name: string;
  readonly agent: string;
  readonly target: string;
  readonly place: HandoffPlace;
  readonly runArgv: readonly string[];
  readonly keepPlace: HandoffPlace;
}

export interface TuiHandoffPlan {
  readonly backend: 'herdr-tui';
  readonly name: string;
  readonly agent: string;
  readonly target: string;
  readonly splitArgv: readonly string[];
  readonly startPrefix: readonly string[];
  readonly agentArgs: readonly string[];
}

/** Derive a host-safe terminal name from the target branch, falling back to the directory name. */
export function handoffNameFor(branch: string | null, targetPath: string): string {
  const base = (branch ?? '')
    .replace(/^feat\//u, '')
    .replace(/[^a-z0-9_-]+/giu, '-')
    .replace(/^-+|-+$/gu, '')
    .toLowerCase();
  const fallback = targetPath
    .split(/[/\\]/u)
    .filter((part) => part.length > 0)
    .pop() ?? 'worktree';
  const source = base.length > 0 ? base : fallback.replace(/[^a-z0-9_-]+/giu, '-').toLowerCase();
  const prefixed = source.startsWith('wt-') ? source : `wt-${source}`;
  const trimmed = prefixed.slice(0, 32).replace(/-+$/u, '');
  const candidate = /^[a-z]/u.test(trimmed) ? trimmed : `wt-${trimmed}`.slice(0, 32);
  if (!HERDR_NAME_PATTERN.test(candidate)) {
    throw new Error(`Cannot derive a valid handoff name from ${branch ?? targetPath}`);
  }
  return candidate;
}

/**
 * Native agent arguments carrying the brief. The brief is always the agent's own
 * first message so a booting agent cannot drop it.
 */
export function handoffAgentArgs(kind: string, brief: string): readonly string[] {
  return kind === 'agy' ? ['--prompt-interactive', brief] : [brief];
}

/** Keep the base name, then add a short numeric suffix that still fits the host limit. */
export function handoffNameAttempt(base: string, attempt: number): string {
  if (attempt === 0) return base;
  const suffix = `-${attempt + 1}`;
  const trimmed = base.slice(0, 32 - suffix.length).replace(/-+$/u, '');
  const candidate = `${trimmed}${suffix}`;
  return HERDR_NAME_PATTERN.test(candidate) ? candidate : base;
}

export function planDesktopHandoff(input: HandoffPlanInput): DesktopHandoffPlan {
  const place = input.place ?? 'tab';
  const name = handoffNameFor(input.branch, input.targetPath);
  return {
    backend: 'herdr-desktop',
    name,
    agent: input.agent,
    target: input.targetPath,
    place,
    keepPlace: place,
    runArgv: [
      'run',
      '--bg',
      '--json',
      '--name',
      name,
      '--cwd',
      input.targetPath,
      '--no-parent',
      '--outlive-parent',
      '--',
      input.agent,
      ...handoffAgentArgs(input.agent, input.brief),
    ],
  };
}

export function planTuiHandoff(input: HandoffPlanInput): TuiHandoffPlan {
  const name = handoffNameFor(input.branch, input.targetPath);
  const direction = input.place === 'down' ? 'down' : 'right';
  return {
    backend: 'herdr-tui',
    name,
    agent: input.agent,
    target: input.targetPath,
    splitArgv: ['pane', 'split', '--direction', direction, '--cwd', input.targetPath, '--no-focus'],
    startPrefix: ['agent', 'start', name, '--kind', input.agent, '--timeout', '60000'],
    agentArgs: handoffAgentArgs(input.agent, input.brief),
  };
}
