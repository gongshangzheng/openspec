import path from 'node:path';

export type DispatchOrchestrator = 'herdr-desktop' | 'herdr-tui' | 'orca' | 'generic';
export type DispatchAgentHost = 'antigravity' | 'generic';
export type RecommendedDispatcher = 'hc' | 'herdr' | 'orca' | 'invoke_subagent' | 'native-subagent';

export interface DispatchHint {
  readonly orchestrator: DispatchOrchestrator;
  readonly agentHost: DispatchAgentHost;
  readonly recommendedDispatcher: RecommendedDispatcher;
  /** Absolute target path, formatted with the current platform's path rules. */
  readonly target: string;
  readonly text: string;
  /** True only for Antigravity, where /swarm must be user-triggered. */
  readonly swarmRequiresUser: boolean;
}

const ORCA_MARKERS = [
  'ORCA_CLI_COMMAND',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_AGENT_SESSION_ID',
] as const;

function present(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  return typeof value === 'string' && value.length > 0;
}

/** Terminal-orchestration layer. Herdr takes precedence when several layers coexist. */
export function detectDispatchOrchestrator(env: NodeJS.ProcessEnv = process.env): DispatchOrchestrator {
  if (present(env, 'HC_TERMINAL_ID')) return 'herdr-desktop';
  if (env.HERDR_ENV === '1') return 'herdr-tui';
  if (ORCA_MARKERS.some((name) => present(env, name))) return 'orca';
  return 'generic';
}

/** Agent-host layer. It is independent of the terminal-orchestration layer. */
export function detectDispatchAgentHost(env: NodeJS.ProcessEnv = process.env): DispatchAgentHost {
  return present(env, 'ANTIGRAVITY_AGENT') ? 'antigravity' : 'generic';
}

function orchestratorText(orchestrator: DispatchOrchestrator, target: string): string {
  switch (orchestrator) {
    case 'herdr-desktop':
      return `Herdr Desktop：用 hc / herdr-app 分配 subagent，例如 hc run --bg --cwd ${target} 启动任务，再用 hc get / hc read / hc wait 读取与等待结果。`;
    case 'herdr-tui':
      return `Legacy Herdr TUI：在 ${target} 用 herdr agent / herdr pane 分配并协调 subagent。`;
    case 'orca':
      return `Orca：用 orca 启动或编排 ${target} 的目标会话，或运行 openspec worktree switch ${target} --handoff --format orca。`;
    case 'generic':
      return `通用宿主：使用当前宿主原生 subagent 机制，并通过 openspec worktree switch ${target} --handoff --format bundle 交接上下文；写任务前用 openspec worktree lease acquire 取得租约。`;
  }
}

const ANTIGRAVITY_TEXT =
  'Antigravity：常规委派优先使用 invoke_subagent；写任务指定 workspace: "share" 或 workspace: "branch" 隔离工作区；仅当需要多角色长期并行且共享消息板分片协同时，可建议用户使用 /swarm，但不得在用户未明确触发时自行调用 /swarm。';

function recommendedDispatcher(
  orchestrator: DispatchOrchestrator,
  agentHost: DispatchAgentHost,
): RecommendedDispatcher {
  if (agentHost === 'antigravity') return 'invoke_subagent';
  switch (orchestrator) {
    case 'herdr-desktop': return 'hc';
    case 'herdr-tui': return 'herdr';
    case 'orca': return 'orca';
    case 'generic': return 'native-subagent';
  }
}

/**
 * Build a host-neutral dispatch hint from environment variables only. Installed
 * binaries are never probed, and nested Herdr/Orca plus Antigravity sessions keep
 * both layers of advice.
 */
export function buildDispatchHint(
  env: NodeJS.ProcessEnv = process.env,
  targetPath: string = process.cwd(),
): DispatchHint {
  const orchestrator = detectDispatchOrchestrator(env);
  const agentHost = detectDispatchAgentHost(env);
  const target = path.resolve(targetPath);
  const layers = [orchestratorText(orchestrator, target)];
  if (agentHost === 'antigravity') layers.push(ANTIGRAVITY_TEXT);
  return {
    orchestrator,
    agentHost,
    recommendedDispatcher: recommendedDispatcher(orchestrator, agentHost),
    target,
    text: layers.join(' '),
    swarmRequiresUser: agentHost === 'antigravity',
  };
}
