import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startOrgTaskGraphServer } from '../../src/core/org-task-graph-serve.js';
import { applyGraphEvent, createGraphDelta, replayGraphEvents } from '../../src/core/org-task-graph-serve-protocol.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

interface Frame { event: string; id?: string; data: any }
async function stream(port: number, last?: string) {
  const events: Frame[] = [];
  let wake: (() => void) | undefined;
  const req = http.get({ host: '127.0.0.1', port, path: '/api/events?change=demo', headers: last ? { 'Last-Event-ID': last } : {} });
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => { req.once('response', resolve); req.once('error', reject); });
  let buffer = '';
  response.setEncoding('utf8');
  response.on('data', (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(frame)?.[1];
      const data = /^data: (.*)$/m.exec(frame)?.[1];
      if (event && data) events.push({ event, id: /^id: (.*)$/m.exec(frame)?.[1], data: JSON.parse(data) });
      wake?.();
    }
  });
  return {
    events,
    close: () => { req.destroy(); response.destroy(); },
    async next(event: string): Promise<Frame> {
      const deadline = Date.now() + 5000;
      for (;;) {
        const index = events.findIndex((item) => item.event === event);
        if (index !== -1) return events.splice(index, 1)[0];
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`Timed out waiting for ${event}`);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => { wake = undefined; reject(new Error(`Timed out waiting for ${event}`)); }, remaining);
          wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
        });
      }
    },
  };
}

describe('graph revision protocol', () => {
  it('buffers gaps, rejects stale events and drains contiguous revisions', () => {
    const initial = { revision: 1, pending: {} };
    const gap = applyGraphEvent(initial, { revision: 3 });
    expect(gap.result).toBe('resync');
    expect(gap.state.pending).toHaveProperty('3');
    const filled = applyGraphEvent(gap.state, { revision: 2 });
    expect(filled.state.revision).toBe(3);
    expect(filled.applied.map((event) => event.revision)).toEqual([2, 3]);
    expect(applyGraphEvent(filled.state, { revision: 2 }).result).toBe('stale');
    expect(initial).toEqual({ revision: 1, pending: {} });
  });

  it('streams incremental changes and replays or snapshots on reconnect', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'graph-sse-'));
    cleanup.push(() => fs.rm(root, { recursive: true, force: true }));
    const dir = path.join(root, 'openspec', 'changes', 'demo');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(root, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    const manifest = (state: string, dependency = false) => ['#+TITLE: Tasks', '#+OPENSPEC_TASK_MODEL: workflow-v1', '#+TODO: TODO DOING | DONE CANCELLED ABORTED', `* ${state} First`, ':PROPERTIES:', ':ID: first', ...(dependency ? [':DEPENDS_ON: second'] : []), ':END:', '* TODO Second', ':PROPERTIES:', ':ID: second', ':END:', '* TODO Third', ':PROPERTIES:', ':ID: third', ':END:', ''].join('\n');
    const file = path.join(dir, 'tasks.org');
    await fs.writeFile(file, manifest('TODO'));
    const server = await startOrgTaskGraphServer({ planningRoot: root, changeNames: ['demo'], initialChange: 'demo', port: 0 });
    cleanup.push(server.close);
    const first = await stream(server.port);
    cleanup.push(async () => first.close());
    expect((await first.next('changes')).id).toBeUndefined();
    const snapshot = await first.next('snapshot');
    expect(snapshot.id).toBe('1');
    await fs.writeFile(file, manifest('DOING', true));
    const delta = await first.next('graph-delta');
    expect(delta.id).toBe('2');
    expect(delta.data.nodes.map((node: { id: string }) => node.id)).toContain('first');
    expect(delta.data.nodes.map((node: { id: string }) => node.id)).not.toContain('third');
    expect(delta.data.edges).toEqual([{ fromTaskId: 'first', toTaskId: 'second', kind: 'depends_on' }]);
    first.close();
    await fs.writeFile(file, manifest('DONE'));
    const observing = await stream(server.port, '1');
    cleanup.push(async () => observing.close());
    await observing.next('changes');
    expect((await observing.next('graph-delta')).id).toBe('2');
    const third = await observing.next('graph-delta');
    expect(third.id).toBe('3');
    observing.close();
    const replay = await stream(server.port, '1');
    cleanup.push(async () => replay.close());
    await replay.next('changes');
    expect((await replay.next('graph-delta')).id).toBe('2');
    expect((await replay.next('graph-delta')).id).toBe('3');
    replay.close();
    const unknown = await stream(server.port, '99');
    cleanup.push(async () => unknown.close());
    await unknown.next('changes');
    expect((await unknown.next('snapshot')).id).toBe('3');
    await fs.writeFile(file, manifest('DONE').replace(':ID: second', ':ID: first'));
    expect((await unknown.next('error-event')).data.message).toMatch(/duplicate/i);
    const retained = await fetch(`http://127.0.0.1:${server.port}/api/graph?change=demo`).then((response) => response.json()) as { revision: number; graph: { nodes: Array<{ id: string; state: string }> } };
    expect(retained.revision).toBe(3);
    expect(retained.graph.nodes.find((node) => node.id === 'first')?.state).toBe('DONE');
    expect(unknown.events.filter((event) => event.event === 'graph-delta' || event.event === 'changes')).toEqual([]);
    await fs.writeFile(file, manifest('DONE'));
    expect((await unknown.next('graph-delta')).id).toBe('4');
  });

  it('falls back to a snapshot after the actual 200-event history evicts a revision', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'graph-sse-history-'));
    cleanup.push(() => fs.rm(root, { recursive: true, force: true }));
    const dir = path.join(root, 'openspec', 'changes', 'demo');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(root, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    const file = path.join(dir, 'tasks.org');
    const manifest = (index: number) => ['#+TITLE: Tasks', '#+OPENSPEC_TASK_MODEL: workflow-v1', `* TODO Task ${index}`, ':PROPERTIES:', ':ID: first', ':END:', ''].join('\n');
    await fs.writeFile(file, manifest(0));
    const server = await startOrgTaskGraphServer({ planningRoot: root, changeNames: ['demo'], initialChange: 'demo', port: 0 });
    cleanup.push(server.close);
    const live = await stream(server.port);
    cleanup.push(async () => live.close());
    await live.next('changes');
    await live.next('snapshot');
    for (let index = 1; index <= 201; index++) {
      await fs.writeFile(file, manifest(index));
      expect((await live.next('graph-delta')).id).toBe(String(index + 1));
    }
    live.close();
    const expired = await stream(server.port, '1');
    cleanup.push(async () => expired.close());
    await expired.next('changes');
    expect((await expired.next('snapshot')).id).toBe('202');
    expired.close();
    const retained = await stream(server.port, '2');
    cleanup.push(async () => retained.close());
    await retained.next('changes');
    expect((await retained.next('graph-delta')).id).toBe('3');
  }, 40000);


  it('carries waveMeta and warnings only when they change and keeps the timeline key set stable', () => {
    const base = {
      nodes: [{ id: 'a' }],
      edges: [],
      stats: { leaves: 1 },
      mode: 'wave-demo',
      waves: 1,
      steps: [{ atMs: 0, nodeIds: ['a'] }],
      durationMs: 0,
      loopPeriodMs: 0,
      waveMeta: [{ wave: 0, totalLeaves: 1, visibleLeaves: 1, hiddenLeaves: 0, startableLeaves: 1, visibleStartable: 1, visibleLeafIds: ['a'] }],
      warnings: { unresolvedEdges: [], cycles: [], hiddenLeaves: 0, hiddenNodes: 0, omittedDependencies: 0, depth: null }
    };
    const unchanged = createGraphDelta('demo', 2, base, { ...base });
    expect(unchanged.waveMeta).toBeUndefined();
    expect(unchanged.warnings).toBeUndefined();
    expect(unchanged.timeline).toBeUndefined();
    const changed = createGraphDelta('demo', 2, base, {
      ...base,
      waveMeta: [{ wave: 0, totalLeaves: 1, visibleLeaves: 1, hiddenLeaves: 0, startableLeaves: 0, visibleStartable: 0, visibleLeafIds: ['a'] }],
      warnings: { unresolvedEdges: [{ fromTaskId: 'a', toTaskId: 'missing', fromPosition: '1' }], cycles: [], hiddenLeaves: 0, hiddenNodes: 0, omittedDependencies: 0, depth: null },
      waves: 2,
      steps: [{ atMs: 0, nodeIds: ['a'] }, { atMs: 600, nodeIds: [] }],
      durationMs: 600,
      loopPeriodMs: 2200
    });
    expect(changed.waveMeta).toEqual([expect.objectContaining({ startableLeaves: 0 })]);
    expect(changed.warnings).toEqual(expect.objectContaining({ unresolvedEdges: [expect.objectContaining({ toTaskId: 'missing' })] }));
    expect(changed.timeline).toEqual({
      mode: 'wave-demo',
      waves: 2,
      steps: [{ atMs: 0, nodeIds: ['a'] }, { atMs: 600, nodeIds: [] }],
      durationMs: 600,
      loopPeriodMs: 2200
    });
  });

  it('represents removed edges and does not repeat unchanged nodes', () => {
    const first = { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ fromTaskId: 'a', toTaskId: 'b' }], stats: {} };
    const second = { nodes: [{ id: 'a', state: 'DONE' }, { id: 'b' }], edges: [], stats: {} };
    const delta = createGraphDelta('demo', 2, first, second);
    expect(delta.nodes).toEqual([{ id: 'a', state: 'DONE' }]);
    expect(delta.removedEdges).toEqual(first.edges);
  });

  it('replays only a contiguous known history', () => {
    const events = [{ revision: 3 }, { revision: 4 }];
    expect(replayGraphEvents(2, 4, events)).toEqual(events);
    expect(replayGraphEvents(4, 4, events)).toEqual([]);
    expect(replayGraphEvents(1, 4, events)).toBeNull();
    expect(replayGraphEvents(5, 4, events)).toBeNull();
    expect(replayGraphEvents(undefined, 4, events)).toBeNull();
  });
});
