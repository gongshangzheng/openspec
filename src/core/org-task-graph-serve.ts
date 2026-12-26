import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { createGraphDelta, replayGraphEvents, type GraphDelta } from './org-task-graph-serve-protocol.js';
import { getOrgTaskGraphChanges, type OrgTaskGraphChangeRecord } from './org-task-graph-changes.js';
import { renderOrgTaskGraphHtml } from './org-task-graph-html.js';
import {
  TASK_GRAPH_HTML_DATA_PLACEHOLDER,
  TASK_GRAPH_HTML_TEMPLATE,
  TASK_GRAPH_HTML_TITLE_PLACEHOLDER,
} from './templates/task-graph-html.js';
import { loadProjectedOrgTaskGraph, type OrgTaskGraph } from './org-task-graph.js';
import { computeOrgTaskGraphLayout } from './org-task-graph-layout.js';
import { buildOrgTaskGraphTimeline } from './org-task-graph-svg-timeline.js';
import { resolveArtifactOutputPath, resolveSchema } from './artifact-graph/index.js';
import { resolveSchemaForChange } from '../utils/change-metadata.js';
import { resolvePlanningDir } from './project-dir.js';
import { readWikiCore, type WikiStartupInput } from './org-task-graph-wiki.js';

const IDENTITY = { product: 'OpenSpec', service: 'task-graph', protocol: 1 } as const;
const WATCH_DEBOUNCE_MS = 75;

function assertNodeLimit(actual: number, maximum?: number): void {
  if (maximum !== undefined && actual > maximum) {
    throw new Error(`Cannot serve ${actual} visible nodes; the limit is ${maximum}. Refusing to truncate silently; use --depth to collapse descendants or raise --max-nodes.`);
  }
}

export interface StartOrgTaskGraphServerOptions {
  planningRoot: string;
  changeNames: readonly string[];
  port?: number;
  initialChange?: string;
  depth?: number;
  maxNodes?: number;
  wiki?: WikiStartupInput;
}

export interface OrgTaskGraphServer {
  port: number;
  host: '127.0.0.1';
  close: () => Promise<void>;
}

interface LoadedSnapshot {
  change: string;
  revision: number;
  graph: OrgTaskGraph;
  html: string;
  changes: OrgTaskGraphChangeRecord[];
}

function json(response: http.ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

function notFound(response: http.ServerResponse): void {
  json(response, 404, { error: 'Not found' });
}

function renderUnselectedPage(changes: OrgTaskGraphChangeRecord[]): string {
  const payload = {
    template: 'task-graph-html-v2',
    change: '',
    mode: 'wave-demo',
    waves: 0,
    loopPeriodMs: 0,
    durationMs: 0,
    stats: { leaves: 0, doneLeaves: 0, timestampedLeaves: 0, unparsedTimestamps: 0, nodes: 0, startableLeaves: 0, hiddenNodes: 0, hiddenLeaves: 0, omittedDependencies: 0, unresolvedDependencies: 0, cycleLeaves: 0, conflictPairs: 0, treeEdges: 0, diagnostics: 0 },
    waveMeta: [],
    warnings: { unresolvedEdges: [], cycles: [], multipleParents: [], orphans: [], hiddenLeaves: 0, hiddenNodes: 0, omittedDependencies: 0, depth: null },
    changes: changes.map((entry) => ({ ...entry, active: false })),
    nodes: [],
    edges: [],
    treeEdges: [],
    steps: [],
    serve: {
      change: '',
      eventsUrl: '/api/events',
      snapshotUrl: '/api/graph',
      evidenceUrl: '/api/evidence',
      changeListUrl: '/api/changes',
    },
  };
  const escaped = JSON.stringify(payload)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\\u2028', '\\\\u2028')
    .replaceAll('\\u2029', '\\\\u2029');
  return TASK_GRAPH_HTML_TEMPLATE
    .replace(TASK_GRAPH_HTML_TITLE_PLACEHOLDER, () => 'OpenSpec task graph')
    .replace(TASK_GRAPH_HTML_DATA_PLACEHOLDER, () => escaped);
}

function pagePayload(html: string): Record<string, unknown> {
  const match = html.match(/<script type="application\/json" id="task-graph-data">([\s\S]*?)<\/script>/u);
  if (!match) throw new Error('HTML template is missing its graph data script element.');
  return JSON.parse(match[1]) as Record<string, unknown>;
}

function pageHtml(
  planningRoot: string,
  change: string,
  names: readonly string[],
  changes: OrgTaskGraphChangeRecord[],
  snapshot: Exclude<Awaited<ReturnType<typeof loadProjectedOrgTaskGraph>>, { missing: true }>,
  limits: { depth?: number; maxNodes?: number }
): string {
  const layout = computeOrgTaskGraphLayout(snapshot.graph, limits);
  assertNodeLimit(layout.nodes.length, limits.maxNodes);
  const timeline = buildOrgTaskGraphTimeline({
    nodes: layout.nodes.map((item) => {
      const node = snapshot.graph.nodes.find((candidate) => candidate.id === item.id)!;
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
    edges: snapshot.graph.edges,
  });
  const html = renderOrgTaskGraphHtml({
    graph: snapshot.graph,
    layout,
    timeline,
    document: snapshot.doc,
    changeName: change,
    ...(limits.maxNodes !== undefined ? { maxNodes: limits.maxNodes } : {}),
  });
  const match = html.match(/(<script type="application\/json" id="task-graph-data">)([\s\S]*?)(<\/script>)/u);
  if (!match) throw new Error('HTML template is missing its graph data script element.');
  const payload = JSON.parse(match[2]) as Record<string, unknown>;
  payload.changes = changes.map((entry) => ({ ...entry, active: entry.name === change }));
  payload.serve = {
    change,
    eventsUrl: '/api/events',
    snapshotUrl: '/api/graph',
    evidenceUrl: '/api/evidence',
    changeListUrl: '/api/changes',
  };
  const escaped = JSON.stringify(payload)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
  void planningRoot;
  void names;
  return `${match[1]}${escaped}${match[3]}`.length === html.length
    ? `${match[1]}${escaped}${match[3]}`
    : html.replace(match[0], `${match[1]}${escaped}${match[3]}`);
}

async function loadSnapshot(
  planningRoot: string,
  change: string,
  names: readonly string[],
  changes: OrgTaskGraphChangeRecord[],
  revision: number,
  limits: { depth?: number; maxNodes?: number }
): Promise<LoadedSnapshot> {
  const changeDir = path.join(planningRoot, resolvePlanningDir({ repoRoot: planningRoot }), 'changes', change);
  const schemaName = resolveSchemaForChange(changeDir, undefined, planningRoot);
  const schema = resolveSchema(schemaName, planningRoot);
  const tracks = schema.apply?.tracks;
  const taskArtifact = tracks
    ? schema.artifacts.find((artifact) => artifact.generates === tracks)
    : schema.artifacts.find((artifact) => artifact.id === 'tasks');
  if (!taskArtifact) throw new Error(`Change '${change}' has no task manifest artifact.`);
  const sourcePath = resolveArtifactOutputPath(changeDir, taskArtifact.generates);
  const loaded = await loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
  if (loaded.missing) throw new Error(`Unknown change '${change}'.`);
  return {
    change,
    revision,
    graph: loaded.graph,
    html: pageHtml(planningRoot, change, names, changes, loaded, limits),
    changes,
  };
}

/** Starts a read-only HTTP server bound exclusively to the IPv4 loopback interface. */
export async function startOrgTaskGraphServer(
  options: StartOrgTaskGraphServerOptions
): Promise<OrgTaskGraphServer> {
  const root = path.resolve(options.planningRoot);
  let names = [...new Set(options.changeNames)].sort();
  const changesDir = path.join(root, resolvePlanningDir({ repoRoot: root }), 'changes');
  const snapshots = new Map<string, LoadedSnapshot>();
  const clients = new Map<http.ServerResponse, string>();
  const histories = new Map<string, GraphDelta[]>();
  const errors = new Map<string, string>();
  let listRevision = 1;
  let refreshQueue = Promise.resolve();
  const watchers = new Map<string, fs.FSWatcher>();
  const timers = new Map<string, NodeJS.Timeout>();
  let changes = await getOrgTaskGraphChanges(root, names);
  const limits = { ...(options.depth !== undefined ? { depth: options.depth } : {}), ...(options.maxNodes !== undefined ? { maxNodes: options.maxNodes } : {}) };
  const wikiStartup: WikiStartupInput = options.wiki ? { ...options.wiki } : {};
  let closed = false;

  const ensureSnapshot = async (name: string): Promise<LoadedSnapshot | undefined> => {
    if (!names.includes(name)) return undefined;
    const existing = snapshots.get(name);
    if (existing) return existing;
    const snapshot = await loadSnapshot(root, name, names, changes, 1, limits);
    snapshots.set(name, snapshot);
    addWatcher(path.join(changesDir, name), name);
    return snapshot;
  };

  const send = (client: http.ServerResponse, event: string, data: unknown, id?: number): void => {
    client.write(`${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const refresh = (name?: string): void => {
    const key = name ?? '*';
    const previous = timers.get(key);
    if (previous) clearTimeout(previous);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      refreshQueue = refreshQueue.then(async () => {
        if (closed) return;
        if (!name) {
          const entries = await fs.promises.readdir(changesDir, { withFileTypes: true });
          names = entries.filter((entry) => entry.isDirectory() && entry.name !== 'archive').map((entry) => entry.name).sort();
          for (const item of names) addWatcher(path.join(changesDir, item), item);
        }
        const nextChanges = (await getOrgTaskGraphChanges(root, names)).map((entry) => {
          const previous = changes.find((item) => item.name === entry.name);
          return entry.status === 'invalid' && snapshots.has(entry.name) && previous ? previous : entry;
        });
        if (JSON.stringify(changes) !== JSON.stringify(nextChanges)) {
          changes = nextChanges;
          listRevision++;
          for (const client of clients.keys()) send(client, 'changes', { listRevision, changes });
        }
        const targets = name ? [name] : [...snapshots.keys()];
        for (const target of targets) {
          const old = snapshots.get(target);
          if (!old) continue;
          try {
            const next = await loadSnapshot(root, target, names, changes, old.revision + 1, limits);
            const before = pagePayload(old.html);
            const after = pagePayload(next.html);
            const delta = createGraphDelta(target, next.revision, before, after);
            const changed = delta.nodes.length || delta.edges.length || delta.removedNodeIds.length || delta.removedEdges.length || delta.timeline || delta.waveMeta !== undefined || delta.warnings !== undefined || JSON.stringify(before.stats) !== JSON.stringify(after.stats);
            const recovered = errors.delete(target);
            if (!changed && !recovered) continue;
            snapshots.set(target, next);
            const history = histories.get(target) ?? [];
            history.push(delta);
            if (history.length > 200) history.shift();
            histories.set(target, history);
            for (const [client, selected] of clients) if (selected === target) send(client, 'graph-delta', delta, delta.revision);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            errors.set(target, message);
            for (const [client, selected] of clients) if (selected === target) send(client, 'error-event', { change: target, message });
          }
        }
      }).catch(() => { /* A later filesystem event retries transient failures. */ });
    }, WATCH_DEBOUNCE_MS));
  };

  const addWatcher = (directory: string, change?: string): void => {
    if (watchers.has(directory)) return;
    try {
      const watcher = fs.watch(directory, (event, filename) => {
        const file = filename?.toString();
        if (change && file && file !== 'tasks.org') return;
        refresh(change);
        if (event === 'rename' && change) {
          const timer = setTimeout(() => {
            timers.delete(`watch:${directory}`);
            watchers.get(directory)?.close();
            watchers.delete(directory);
            addWatcher(directory, change);
          }, 20);
          timers.set(`watch:${directory}`, timer);
        }
      });
      watchers.set(directory, watcher);
    } catch {
      // A change may be deleted between registry discovery and watcher setup.
    }
  };

  addWatcher(changesDir);
  for (const name of names) addWatcher(path.join(changesDir, name), name);

  const server = http.createServer((request, response) => {
    void (async () => {
      const port = (server.address() as { port: number } | null)?.port ?? options.port ?? 0;
      const host = request.headers.host ?? '';
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
        response.writeHead(403, { 'cache-control': 'no-store' });
        response.end('Forbidden Host');
        return;
      }
      if (request.method !== 'GET') {
        response.writeHead(405, { allow: 'GET', 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        response.end('This is a read-only service. Only GET is allowed.');
        return;
      }
      let url: URL;
      try {
        url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
      } catch {
        notFound(response);
        return;
      }
      if (url.pathname === '/api/identity') {
        json(response, 200, { ...IDENTITY, root });
        return;
      }
      if (url.pathname === '/api/changes') {
        json(response, 200, { listRevision, changes });
        return;
      }
      if (url.pathname === '/api/wiki') {
        json(response, 200, await readWikiCore(wikiStartup));
        return;
      }
      if (url.pathname === '/' || url.pathname === '/api/graph' || url.pathname === '/api/events' || url.pathname === '/api/evidence') {
        const change = url.searchParams.get('change');
        if (url.pathname !== '/' && url.pathname !== '/api/events' && !change) {
          json(response, 400, { error: 'Missing change query parameter.' });
          return;
        }
        const selected = change ?? options.initialChange;
        if (url.pathname === '/') {
          const currentChanges = changes.map((entry) => ({ ...entry, active: entry.name === selected }));
          if (selected && !names.includes(selected)) { notFound(response); return; }
          let page = renderUnselectedPage(currentChanges);
          if (selected) {
            const snapshot = await ensureSnapshot(selected);
            if (!snapshot) { notFound(response); return; }
            const loaded = await loadProjectedOrgTaskGraph({
              changeDir: path.join(changesDir, selected),
              sourcePath: snapshot.graph.sourcePath,
              mode: 'readonly',
            });
            if (loaded.missing) { notFound(response); return; }
            page = pageHtml(root, selected, names, currentChanges, loaded, limits);
          }
          response.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
            'x-content-type-options': 'nosniff',
          });
          response.end(page);
          return;
        }
        const snapshot = selected ? await ensureSnapshot(selected) : undefined;
        if (!snapshot && !(url.pathname === '/api/events' && !selected)) { notFound(response); return; }
        if (url.pathname === '/api/graph' && snapshot) {
          json(response, 200, {
            revision: snapshot.revision,
            change: selected,
            changes,
            graph: pagePayload(snapshot.html),
          });
          return;
        }
        if (url.pathname === '/api/events') {
          response.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          send(response, 'changes', { listRevision, changes });
          if (snapshot) {
            const raw = request.headers['last-event-id'];
            const last = typeof raw === 'string' && /^[1-9][0-9]*$/u.test(raw) ? Number(raw) : undefined;
            const replay = replayGraphEvents(last, snapshot.revision, histories.get(selected!) ?? []);
            if (replay === null) send(response, 'snapshot', { revision: snapshot.revision, change: selected, changes, graph: pagePayload(snapshot.html) }, snapshot.revision);
            else for (const event of replay) send(response, 'graph-delta', event, event.revision);
            const error = errors.get(selected!);
            if (error) send(response, 'error-event', { change: selected, message: error });
          }
          clients.set(response, selected ?? '');
          response.on('close', () => clients.delete(response));
          return;
        }
        if (!snapshot) { notFound(response); return; }
        const task = url.searchParams.get('task');
        if (!task) { json(response, 400, { error: 'Missing task query parameter.' }); return; }
        const loaded = await loadProjectedOrgTaskGraph({
          changeDir: path.join(changesDir, selected!),
          sourcePath: snapshot.graph.sourcePath,
          mode: 'readonly',
        });
        if (loaded.missing) { notFound(response); return; }
        const taskEntry = loaded.doc.tasks.find(({ task: item }) => item.id === task);
        if (!taskEntry?.task.evidence) { notFound(response); return; }
        const { renderOrgTaskText } = await import('./org-task-text-render.js');
        json(response, 200, { change: selected, taskId: task, blocks: renderOrgTaskText(taskEntry.task.evidence) });
        return;
      }
      notFound(response);
    })().catch((error: unknown) => {
      if (!response.headersSent) json(response, error instanceof Error && error.message.startsWith('Cannot serve ') ? 413 : 500, { error: error instanceof Error ? error.message : String(error) });
      else response.destroy(error instanceof Error ? error : undefined);
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? 0, '127.0.0.1', () => resolve());
    });
  } catch (error) {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('HTTP server did not bind a TCP port.');
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    for (const client of clients.keys()) client.end();
    clients.clear();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    snapshots.clear();
  };
  return { port: address.port, host: '127.0.0.1', close };
}
