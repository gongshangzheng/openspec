import * as path from 'node:path';
import { realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolveRootForCommand, type ResolvedOpenSpecRoot } from '../core/root-selection.js';
import { getAvailableChanges } from './workflow/shared.js';
import { getOrgTaskGraphChanges, selectInitialOrgTaskGraphChange } from '../core/org-task-graph-changes.js';
import { startOrgTaskGraphServer } from '../core/org-task-graph-serve.js';
import { resolveWikiStartupCore } from '../core/org-task-graph-wiki.js';
import { loadProjectedOrgTaskGraph } from '../core/org-task-graph.js';
import { computeOrgTaskGraphLayout } from '../core/org-task-graph-layout.js';
import { buildOrgTaskGraphTimeline } from '../core/org-task-graph-svg-timeline.js';
import { resolveArtifactOutputPath, resolveSchema } from '../core/artifact-graph/index.js';
import { resolveSchemaForChange } from '../utils/change-metadata.js';
import type { WikiStartupInput } from '../core/org-task-graph-wiki.js';

export const DEFAULT_GRAPH_PORT = 4317;

export interface GraphCommandOptions {
  change?: string;
  port?: string;
  depth?: string;
  maxNodes?: string;
  noOpen?: boolean;
  store?: string;
  torchoCore?: string;
}

export interface WikiServerStartup {
  wiki?: WikiStartupInput;
}

export function resolveWikiServerStartup(
  input: { torchoCore?: string },
  env: NodeJS.ProcessEnv = process.env
): WikiServerStartup {
  const resolution = resolveWikiStartupCore({
    torchoCore: input.torchoCore,
    coreMode: env.TORCHO_TASK_GRAPH_CORE_MODE,
    coreStatus: env.TORCHO_TASK_GRAPH_CORE_STATUS,
  });
  if (resolution.kind === 'standalone') return {};
  if (resolution.kind === 'app-unavailable') {
    return { wiki: { coreMode: 'app', coreStatus: resolution.reason } };
  }
  return { wiki: { torchoCore: resolution.executablePath } };
}

export function parseGraphDepth(value: string): number {
  const depth = Number(value);
  if (!Number.isInteger(depth) || depth < 1) throw new Error(`Invalid --depth '${value}': expected a positive integer.`);
  return depth;
}

export function parseGraphMaxNodes(value?: string): number {
  const maximum = value === undefined ? 400 : Number(value);
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 5000) throw new Error(`Invalid --max-nodes '${value}': expected an integer from 1 to 5000.`);
  return maximum;
}

export function parseGraphPort(value?: string): number {
  if (value === undefined) return DEFAULT_GRAPH_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid --port '${value}': expected an integer from 1 to 65535.`);
  }
  return port;
}

export function isDesktopEnvironment(env: NodeJS.ProcessEnv = process.env, tty = Boolean(process.stderr.isTTY)): boolean {
  if (!tty || env.CI || env.SSH_CLIENT || env.SSH_TTY) return false;
  if (process.platform === 'win32') return true;
  return process.platform === 'darwin' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

export function shouldOpenGraphBrowser(
  noOpen: boolean | undefined,
  env: NodeJS.ProcessEnv = process.env,
  tty = Boolean(process.stderr.isTTY)
): boolean {
  return noOpen !== true && isDesktopEnvironment(env, tty);
}

function openUrl(url: string): void {
  const [command, args] = process.platform === 'darwin'
    ? ['open', [url]]
    : process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

export async function graphCommand(options: GraphCommandOptions = {}): Promise<void> {
  const port = parseGraphPort(options.port);
  const root: ResolvedOpenSpecRoot | null = await resolveRootForCommand(options, { allowImplicitRoot: false });
  if (!root) return;
  const changeNames = await getAvailableChanges(root.path, root.changesDir);
  const changes = changeNames.filter((name) => name !== 'archive');
  const registry = await getOrgTaskGraphChanges(root.path, changes);
  // Resolve both paths through the filesystem before comparing containment.
  // Windows may spell the same directory through different temp-path aliases.
  const planningRoot = realpathSync.native(root.path);
  const cwd = realpathSync.native(process.cwd());
  const initialChange = selectInitialOrgTaskGraphChange(
    planningRoot,
    registry.filter((entry) => entry.status === 'ready'),
    { requestedChange: options.change, cwd }
  );
  if (initialChange && !changes.includes(initialChange)) {
    throw new Error(`Change '${initialChange}' not found in ${root.changesDir}.`);
  }
  const selectedName = initialChange;
  if (selectedName) {
    const changeDir = path.join(root.changesDir, selectedName);
    const schemaName = resolveSchemaForChange(changeDir, undefined, root.path);
    const schema = resolveSchema(schemaName, root.path);
    const taskArtifact = schema.artifacts.find((artifact) => artifact.id === 'tasks');
    if (!taskArtifact) throw new Error(`Change '${selectedName}' has no task manifest artifact.`);
    const sourcePath = resolveArtifactOutputPath(changeDir, taskArtifact.generates);
    const loaded = await loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    if (loaded.missing) throw new Error(`Missing Org tasks file: ${sourcePath}`);
    const layout = computeOrgTaskGraphLayout(loaded.graph, {
      ...(options.depth !== undefined ? { depth: parseGraphDepth(options.depth) } : {}),
    });
    const maxNodes = parseGraphMaxNodes(options.maxNodes);
    if (layout.nodes.length > maxNodes) {
      throw new Error(`Cannot serve ${layout.nodes.length} visible nodes; the limit is ${maxNodes}. Refusing to truncate silently; use --depth to collapse descendants or raise --max-nodes.`);
    }
  }
  let server;
  try {
    server = await startOrgTaskGraphServer({
      planningRoot: root.path,
      changeNames: changes,
      port,
      ...(options.depth !== undefined ? { depth: parseGraphDepth(options.depth) } : {}),
      maxNodes: parseGraphMaxNodes(options.maxNodes),
      ...(initialChange !== undefined ? { initialChange } : {}),
      ...resolveWikiServerStartup({ ...(options.torchoCore !== undefined ? { torchoCore: options.torchoCore } : {}) }),
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new Error(`Port ${port} is already in use. Choose another port with --port <n>.`, { cause: error });
    }
    throw error;
  }

  const baseUrl = `http://${server.host}:${server.port}/`;
  const url = initialChange ? `${baseUrl}?change=${encodeURIComponent(initialChange)}` : baseUrl;
  const changeLabel = initialChange ?? 'change selector';
  console.error(`serving ${url} · ${changeLabel} · read-only · Ctrl+C to stop`);
  let summary: string;
  if (selectedName) {
    const changeDir = path.join(root.changesDir, selectedName);
    const schemaName = resolveSchemaForChange(changeDir, undefined, root.path);
    const schema = resolveSchema(schemaName, root.path);
    const taskArtifact = schema.artifacts.find((artifact) => artifact.id === 'tasks');
    if (!taskArtifact) throw new Error(`Change '${selectedName}' has no task manifest artifact.`);
    const sourcePath = resolveArtifactOutputPath(changeDir, taskArtifact.generates);
    const loaded = await loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    if (loaded.missing) throw new Error(`Missing Org tasks file: ${sourcePath}`);
    const layout = computeOrgTaskGraphLayout(loaded.graph, {
      ...(options.depth !== undefined ? { depth: parseGraphDepth(options.depth) } : {}),
    });
    const maxNodes = parseGraphMaxNodes(options.maxNodes);
    if (layout.nodes.length > maxNodes) {
      throw new Error(`Cannot serve ${layout.nodes.length} visible nodes; the limit is ${maxNodes}. Refusing to truncate silently; use --depth to collapse descendants or raise --max-nodes.`);
    }
    const graphById = new Map(loaded.graph.nodes.map((node) => [node.id, node]));
    const timeline = buildOrgTaskGraphTimeline({
      nodes: layout.nodes.map((item) => {
        const node = graphById.get(item.id)!;
        return {
          id: node.id,
          role: node.role,
          level: item.level,
          wave: item.wave,
          parentId: item.parentId,
          childIds: item.childIds,
          dependencies: node.dependencies,
          evidence: node.evidence,
        };
      }),
      edges: loaded.graph.edges,
    });
    summary = `mode: ${timeline.mode} · leaves: ${loaded.graph.summary.leafCount} · timestamps: ${timeline.timestampedLeafCount} parsed, ${timeline.unparsedTimestampCount} unparsed · waves: ${timeline.waves} · nodes: ${layout.nodes.length} · watching ${sourcePath}`;
  } else {
    summary = 'mode: wave-demo · leaves: 0 · timestamps: 0 parsed, 0 unparsed · waves: 0 · nodes: 0 · watching changes';
  }
  console.error(summary);
  if (shouldOpenGraphBrowser(options.noOpen)) openUrl(url);

  await new Promise<void>((resolve, reject) => {
    let stopping = false;
    const shutdown = (): void => {
      if (stopping) return;
      stopping = true;
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
      void server!.close().then(resolve, reject);
    };
    const onInterrupt = (): void => shutdown();
    const onTerminate = (): void => shutdown();
    process.once('SIGINT', onInterrupt);
    process.once('SIGTERM', onTerminate);
  });
}
