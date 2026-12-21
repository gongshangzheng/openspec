import { describe, expect, it } from 'vitest';

import { createStaticDataSource, mountStaticHost } from '../../src/static-host/index.js';
import type { GraphDataSource } from '../../src/index.js';

const snapshot = {
  schemaVersion: 1,
  change: { id: 'change-1', title: 'Sample change' },
  revision: 'r1',
  nodes: [
    { id: 'n1', kind: 'task', title: 'First task' },
    { id: 'n2', kind: 'task', title: 'Second task' }
  ],
  edges: [{ id: 'e1', from: 'n1', to: 'n2', kind: 'depends' }]
};

const snapshotJson = JSON.stringify(snapshot);

describe('static host mounting', () => {
  it('loads a local snapshot through the static data source and mounts the viewer', async () => {
    const container = { textContent: '' };
    const states: string[] = [];
    let mounted: unknown;
    const handle = mountStaticHost({
      container,
      source: { kind: 'load', load: async () => snapshotJson },
      renderViewer: ({ snapshot: loaded, container: target }) => {
        mounted = loaded;
        if (target) {
          target.textContent = `mounted:${loaded.change.title}`;
        }
      },
      onStateChange: (state) => states.push(state.status)
    });
    expect(container.textContent).toBe('Loading graph');
    const state = await handle.ready;
    expect(state.status).toBe('ready');
    expect(mounted).toEqual(snapshot);
    expect(container.textContent).toBe('mounted:Sample change');
    expect(states).toEqual(['loading', 'ready']);
  });

  it('loads a snapshot from a static URL through the injected fetch implementation', async () => {
    const requested: string[] = [];
    const handle = mountStaticHost({
      source: {
        kind: 'url',
        url: '/static/graph-snapshot.json',
        fetchImpl: (async (input: RequestInfo | URL) => {
          requested.push(String(input));
          return new Response(snapshotJson, { status: 200 });
        }) as typeof fetch
      }
    });
    const state = await handle.ready;
    expect(requested).toEqual(['/static/graph-snapshot.json']);
    expect(state.status).toBe('ready');
  });

  it('uses an injected GraphDataSource exclusively for snapshot data', async () => {
    let loads = 0;
    const dataSource: GraphDataSource = {
      loadSnapshot: async () => {
        loads += 1;
        return { ok: true, value: snapshot as never };
      }
    };
    const received: string[] = [];
    const handle = mountStaticHost({
      source: dataSource,
      renderViewer: ({ snapshot: loaded, dataSource: source }) => {
        expect(source).toBe(dataSource);
        received.push(loaded.change.id);
      }
    });
    const state = await handle.ready;
    expect(loads).toBe(1);
    expect(received).toEqual(['change-1']);
    expect(state.status).toBe('ready');
  });

  it('renders an error state when the data source fails', async () => {
    let viewerCalled = false;
    const failing = createStaticDataSource({ kind: 'json', json: 'not-json' });
    const errorContainer = { textContent: '' };
    const failed = mountStaticHost({
      container: errorContainer,
      source: failing,
      renderViewer: () => {
        viewerCalled = true;
      }
    });
    const errorState = await failed.ready;
    expect(errorState.status).toBe('error');
    if (errorState.status === 'error') {
      expect(errorState.error.code).toBe('parse');
      expect(errorState.error.message).toBeTruthy();
    }
    expect(errorContainer.textContent).toContain('Unable to load graph');
    expect(viewerCalled).toBe(false);
  });

  it('reports schema errors for invalid snapshots and read errors from local loaders', async () => {
    const invalid = mountStaticHost({
      source: { kind: 'value', snapshot: { schemaVersion: 2 } }
    });
    const invalidState = await invalid.ready;
    expect(invalidState.status).toBe('error');
    if (invalidState.status === 'error') {
      expect(invalidState.error.code).toBe('unsupported-version');
    }

    const dangling = mountStaticHost({
      source: {
        kind: 'value',
        snapshot: {
          ...snapshot,
          edges: [{ id: 'e1', from: 'n1', to: 'missing', kind: 'depends' }]
        }
      }
    });
    const danglingState = await dangling.ready;
    expect(danglingState.status).toBe('error');

    const unreadable = mountStaticHost({
      source: {
        kind: 'load',
        load: async () => {
          throw new Error('offline');
        }
      }
    });
    const unreadableState = await unreadable.ready;
    expect(unreadableState.status).toBe('error');
    if (unreadableState.status === 'error') {
      expect(unreadableState.error.code).toBe('network');
    }
  });

  it('disposes the mounted viewer and ignores late loads', async () => {
    let resolveLoad: (value: string) => void = () => undefined;
    let viewerCalled = false;
    let disposed = false;
    const handle = mountStaticHost({
      source: {
        kind: 'load',
        load: () => new Promise<string>((resolve) => {
          resolveLoad = resolve;
        })
      },
      renderViewer: () => {
        viewerCalled = true;
        return () => {
          disposed = true;
        };
      }
    });
    handle.dispose();
    resolveLoad(snapshotJson);
    await handle.ready;
    expect(viewerCalled).toBe(false);
    expect(disposed).toBe(false);
    expect(handle.getState().status).toBe('loading');

    const mounted = mountStaticHost({
      source: { kind: 'json', json: snapshotJson },
      renderViewer: () => () => {
        disposed = true;
      }
    });
    await mounted.ready;
    mounted.dispose();
    expect(disposed).toBe(true);
  });
});
