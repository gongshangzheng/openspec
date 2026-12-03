import {
  detectHandoffBackend,
  parseHandoffBackend,
  parseHandoffPlace,
  runHostCommand,
  HandoffError,
  type HandoffBackend,
  type HandoffEnvironment,
  type HandoffReceipt,
  type HostHandoffDeps,
  type RunHostCommand,
} from './host.js';
import {
  planDesktopHandoff,
  planTuiHandoff,
  type DesktopHandoffPlan,
  type TuiHandoffPlan,
} from './host-plan.js';
import { resolveDesktopAgent, startDesktopHandoff } from './herdr-desktop.js';
import { startTuiHandoff } from './herdr-tui.js';

export type VisibleHandoffPlan = DesktopHandoffPlan | TuiHandoffPlan;

export type HandoffResolution =
  | { readonly kind: 'orca' }
  | { readonly kind: 'visible'; readonly backend: 'herdr-desktop' | 'herdr-tui'; readonly plan: VisibleHandoffPlan };

export interface HandoffTarget {
  readonly path: string;
  readonly branch: string | null;
}

export interface HandoffRequest {
  readonly target: HandoffTarget;
  readonly summary?: string;
  readonly host?: string;
  readonly agent?: string;
  readonly place?: string;
}

export interface HandoffDeps {
  readonly env?: HandoffEnvironment;
  readonly run?: RunHostCommand;
  readonly cwd?: string;
}

function describeDeps(request: HandoffRequest, deps: HandoffDeps): HostHandoffDeps {
  return {
    run: deps.run ?? runHostCommand,
    env: deps.env ?? process.env,
    cwd: deps.cwd ?? process.cwd(),
  };
}

export function resolveHandoffTarget(
  request: HandoffRequest,
  deps: HandoffDeps = {}
): HandoffResolution {
  const backendChoice = parseHandoffBackend(request.host);
  const backend: HandoffBackend = detectHandoffBackend(deps.env ?? process.env, backendChoice);
  if (backend === 'orca') return { kind: 'orca' };

  const resolved = describeDeps(request, deps);
  const place = parseHandoffPlace(request.place);
  const brief =
    (request.summary ?? '').trim() ||
    `Continue task in ${request.target.branch ?? request.target.path}`;

  if (backend === 'herdr-desktop') {
    const agent = resolveDesktopAgent(resolved, request.agent);
    return {
      kind: 'visible',
      backend,
      plan: planDesktopHandoff({
        targetPath: request.target.path,
        branch: request.target.branch,
        agent,
        brief,
        ...(place === undefined ? {} : { place }),
      }),
    };
  }

  return {
    kind: 'visible',
    backend,
    plan: planTuiHandoff({
      targetPath: request.target.path,
      branch: request.target.branch,
      agent: request.agent ?? 'pi',
      brief,
      ...(place === undefined ? {} : { place }),
    }),
  };
}

export function executeVisibleHandoff(
  plan: VisibleHandoffPlan,
  deps: HandoffDeps = {}
): HandoffReceipt {
  const resolved = describeDeps(
    { target: { path: plan.target, branch: null } },
    deps
  );
  return plan.backend === 'herdr-desktop'
    ? startDesktopHandoff(plan, resolved)
    : startTuiHandoff(plan, resolved);
}

export {
  HandoffError,
  detectHandoffBackend,
  parseHandoffBackend,
  parseHandoffPlace,
  runHostCommand,
};
export type { HandoffBackend, HandoffEnvironment, HandoffReceipt, HostHandoffDeps, RunHostCommand };
export type { DesktopHandoffPlan, TuiHandoffPlan };
