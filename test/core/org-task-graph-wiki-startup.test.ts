import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveWikiServerStartup } from '../../src/commands/graph.js';
import { startOrgTaskGraphServer, type OrgTaskGraphServer } from '../../src/core/org-task-graph-serve.js';

const tempRoots: string[] = [];
const runningServers: OrgTaskGraphServer[] = [];

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((server) => server.close()));
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function makeDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `wiki-startup-${label}-`));
  tempRoots.push(dir);
  return dir;
}

describe('resolveWikiServerStartup', () => {
  it('passes an explicit path through unchanged', () => {
    expect(resolveWikiServerStartup({ torchoCore: '/opt/bin/hc' }, {})).toEqual({
      wiki: { torchoCore: '/opt/bin/hc' },
    });
  });

  it('keeps the explicit path even when a status is absent and mode is app', () => {
    expect(resolveWikiServerStartup({ torchoCore: '/opt/bin/hc' }, { TORCHO_TASK_GRAPH_CORE_MODE: 'app' })).toEqual({
      wiki: { torchoCore: '/opt/bin/hc' },
    });
  });

  it('maps app mode with a known status to the fixed reason without touching PATH', () => {
    expect(
      resolveWikiServerStartup({}, { TORCHO_TASK_GRAPH_CORE_MODE: 'app', TORCHO_TASK_GRAPH_CORE_STATUS: 'active_core_not_executable' })
    ).toEqual({ wiki: { coreMode: 'app', coreStatus: 'active_core_not_executable' } });
  });

  it('maps a missing app status to active_core_fixed_failed', () => {
    expect(resolveWikiServerStartup({}, { TORCHO_TASK_GRAPH_CORE_MODE: 'app' })).toEqual({
      wiki: { coreMode: 'app', coreStatus: 'active_core_fixed_failed' },
    });
  });

  it('maps an unknown app status to active_core_fixed_failed', () => {
    expect(resolveWikiServerStartup({}, { TORCHO_TASK_GRAPH_CORE_MODE: 'app', TORCHO_TASK_GRAPH_CORE_STATUS: 'bogus' })).toEqual({
      wiki: { coreMode: 'app', coreStatus: 'active_core_fixed_failed' },
    });
  });

  it('rejects a startup input with both path and status', () => {
    expect(
      resolveWikiServerStartup({ torchoCore: '/opt/bin/hc' }, { TORCHO_TASK_GRAPH_CORE_MODE: 'app', TORCHO_TASK_GRAPH_CORE_STATUS: 'active_core_unavailable' })
    ).toEqual({ wiki: { coreMode: 'app', coreStatus: 'active_core_fixed_failed' } });
  });

  it('returns no wiki input in standalone mode', () => {
    expect(resolveWikiServerStartup({}, {})).toEqual({});
  });

  it('never executes PATH candidates in app mode', async () => {
    const dir = await makeDir('app-no-path');
    const marker = path.join(dir, 'invocations.marker');
    const script = [
      '#!/bin/sh',
      `printf '%s\n' "$*" >> ${JSON.stringify(marker)}`,
      'exit 0',
    ].join('\n');
    await fs.writeFile(path.join(dir, 'hc'), script, { mode: 0o755 });
    resolveWikiServerStartup({}, { TORCHO_TASK_GRAPH_CORE_MODE: 'app', PATH: dir });
    const markerLines = await fs.readFile(marker, 'utf8').then(
      (value) => value.split('\n').filter((line) => line !== ''),
      () => [] as string[]
    );
    expect(markerLines).toEqual([]);
  });
});

describe('startOrgTaskGraphServer accepts fixed wiki startup input', () => {
  it('starts with an explicit wiki input and keeps existing endpoints unchanged', async () => {
    const root = await makeDir('serve-root');
    const changeDir = path.join(root, 'tspec', 'changes', 'wiki-startup');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Startup wiring',
      ':PROPERTIES:',
      ':ID: startup-wiring',
      ':END:',
      '',
    ].join('\n'));

    const server = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['wiki-startup'],
      initialChange: 'wiki-startup',
      port: 0,
      wiki: { coreMode: 'app', coreStatus: 'active_core_fixed_failed' },
    });
    runningServers.push(server);

    const identity = await (await fetch(`http://127.0.0.1:${server.port}/api/identity`, { headers: { host: `127.0.0.1:${server.port}` } })).json();
    expect(identity).toMatchObject({ service: 'task-graph' });
    const snapshot = await (await fetch(`http://127.0.0.1:${server.port}/api/graph?change=wiki-startup`, { headers: { host: `127.0.0.1:${server.port}` } })).json();
    expect((snapshot as { graph: { nodes: unknown[] } }).graph.nodes).toHaveLength(1);
  });
});
