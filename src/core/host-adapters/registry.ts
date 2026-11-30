import { DISK_VIEW, type FileView } from '../file-view.js';
import {
  classifyOpenSpecDir,
  readProjectConfig,
  type ProjectConfig,
} from '../project-config.js';
import { resolveOpenSpecRoot } from '../root-selection.js';
import type { UpdateFileOps } from '../update-plan.js';
import { piHostAdapter } from '../../integrations/pi/index.js';
import { mcpHostAdapter } from '../../integrations/mcp/host-adapter.js';
import {
  resolveHostAdapterSwitch,
  type HostAdapterId,
} from './config.js';

/** Context supplied to each registered host adapter during init or update sync. */
export interface HostAdapterSyncContext {
  projectPath: string;
  planningRoot: string;
  config: ProjectConfig | null;
  selectedTools: readonly string[];
  matchedTools: readonly string[];
  ops: UpdateFileOps;
  view: FileView;
  dryRun: boolean;
}

/** Per-adapter outcome returned by {@link syncHostAdapters}. */
export interface HostAdapterSyncOutcome {
  adapterId: HostAdapterId;
  action: 'synced' | 'removed' | 'skipped';
  touchedPaths: string[];
}

/** Contract implemented by concrete Pi, stdio MCP, and Emacs project adapters. */
export interface HostAdapterDefinition {
  readonly id: HostAdapterId;
  readonly toolIds: readonly string[];
  readonly mcpHostByToolId?: Readonly<Record<string, string>>;
  readonly managedPaths?: readonly string[];
  sync(context: HostAdapterSyncContext): Promise<readonly string[]>;
  remove(context: HostAdapterSyncContext): Promise<readonly string[]>;
}

/**
 * Built-in project-scoped host adapters synchronized by `openspec init` and `openspec update`.
 */
export const DEFAULT_HOST_ADAPTERS: readonly HostAdapterDefinition[] = [
  piHostAdapter,
  mcpHostAdapter,
];

/**
 * Resolve the authoritative planning home for reading project-level `adapters`
 * switches: uses the declared store root for config-only `store:` pointer repos,
 * and `projectPath` otherwise.
 */
export async function resolveAdapterPlanningRoot(projectPath: string): Promise<string> {
  const { hasPlanningShape, pointer } = classifyOpenSpecDir(projectPath);
  if (!hasPlanningShape && !pointer.malformed && pointer.value !== undefined) {
    const root = await resolveOpenSpecRoot({ startPath: projectPath });
    return root.path;
  }
  return projectPath;
}

/**
 * Synchronize or clean up project-scoped host adapter entries based on selected tools
 * and `adapters` switches from the resolved planning home's `openspec/config.yaml`.
 */
export async function syncHostAdapters(input: {
  projectPath: string;
  planningRoot?: string;
  selectedTools: readonly string[];
  ops: UpdateFileOps;
  view?: FileView;
  dryRun?: boolean;
  adapters?: readonly HostAdapterDefinition[];
}): Promise<HostAdapterSyncOutcome[]> {
  const adapters = input.adapters ?? DEFAULT_HOST_ADAPTERS;
  if (adapters.length === 0) {
    return [];
  }

  const planningRoot = input.planningRoot ?? (await resolveAdapterPlanningRoot(input.projectPath));
  const config = readProjectConfig(planningRoot);
  const view = input.view ?? DISK_VIEW;
  const dryRun = input.dryRun ?? false;
  const outcomes: HostAdapterSyncOutcome[] = [];

  for (const adapter of adapters) {
    const matchedTools = adapter.toolIds.filter((toolId) =>
      input.selectedTools.includes(toolId)
    );
    const context: HostAdapterSyncContext = {
      projectPath: input.projectPath,
      planningRoot,
      config,
      selectedTools: input.selectedTools,
      matchedTools,
      ops: input.ops,
      view,
      dryRun,
    };

    if (matchedTools.length === 0) {
      const removedPaths = [...(await adapter.remove(context))];
      outcomes.push({
        adapterId: adapter.id,
        action: removedPaths.length > 0 ? 'removed' : 'skipped',
        touchedPaths: removedPaths,
      });
      continue;
    }

    if (adapter.id === 'mcp' && adapter.mcpHostByToolId) {
      const hostMap = adapter.mcpHostByToolId;
      const enabledTools = matchedTools.filter(
        (toolId) => resolveHostAdapterSwitch(config, 'mcp', hostMap[toolId]).enabled
      );
      if (enabledTools.length > 0) {
        const syncedPaths = [
          ...(await adapter.sync({ ...context, matchedTools: enabledTools })),
        ];
        outcomes.push({
          adapterId: adapter.id,
          action: syncedPaths.length > 0 ? 'synced' : 'skipped',
          touchedPaths: syncedPaths,
        });
      } else {
        const removedPaths = [...(await adapter.remove(context))];
        outcomes.push({
          adapterId: adapter.id,
          action: removedPaths.length > 0 ? 'removed' : 'skipped',
          touchedPaths: removedPaths,
        });
      }
      continue;
    }

    if (resolveHostAdapterSwitch(config, adapter.id).enabled) {
      const syncedPaths = [...(await adapter.sync(context))];
      outcomes.push({
        adapterId: adapter.id,
        action: syncedPaths.length > 0 ? 'synced' : 'skipped',
        touchedPaths: syncedPaths,
      });
    } else {
      const removedPaths = [...(await adapter.remove(context))];
      outcomes.push({
        adapterId: adapter.id,
        action: removedPaths.length > 0 ? 'removed' : 'skipped',
        touchedPaths: removedPaths,
      });
    }
  }

  return outcomes;
}
