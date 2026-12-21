import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  applyTheme,
  createFetchDataSource,
  createThemeStyle,
  darkThemeVariables,
  defaultIconMap,
  fallbackIcon,
  genericSlotContent,
  iconFor,
  isSlotName,
  labelFor,
  lightThemeVariables,
  providedSlotNames,
  resolveIconMap,
  resolveSlot,
  resolveThemeMode,
  resolveThemeVariables,
  slotNames,
  themeAttribute,
  themeRootClass,
  themeVariables
} from '../../src/host/index.js';
import type { GraphOverlay, GraphSnapshot, OverlaySubscriptionEvent, SlotContext } from '../../src/index.js';

const snapshot: GraphSnapshot = {
  schemaVersion: 1,
  change: { id: 'change-1', title: 'Sample change' },
  revision: 'r1',
  nodes: [
    { id: 'n1', kind: 'task', title: 'First task' },
    { id: 'n2', kind: 'task', title: 'Second task' }
  ],
  edges: [{ id: 'e1', from: 'n1', to: 'n2', kind: 'depends' }]
};

const overlay: GraphOverlay = {
  schemaVersion: 1,
  change: { id: 'change-1', title: 'Sample change' },
  baseRevision: 'r1',
  producedAt: '2026-01-01T00:00:00Z',
  nodes: { n1: { status: 'running' } }
};

describe('icon map', () => {
  it('provides neutral default glyphs for every category', () => {
    for (const category of Object.keys(defaultIconMap)) {
      expect(Object.keys(defaultIconMap[category as keyof typeof defaultIconMap]).length).toBeGreaterThan(0);
    }
    expect(iconFor(defaultIconMap, 'taskStatus', 'done')).toBe(defaultIconMap.taskStatus.done);
    expect(labelFor('taskStatus', 'done')).toBe('Done');
  });

  it('merges host overrides and falls back for missing entries', () => {
    const resolved = resolveIconMap({ taskStatus: { done: 'OK' }, view: { tree: 'T' } });
    expect(resolved.taskStatus.done).toBe('OK');
    expect(resolved.taskStatus.todo).toBe(defaultIconMap.taskStatus.todo);
    expect(resolved.view.tree).toBe('T');
    expect(iconFor(resolved, 'taskStatus', 'unknown-key')).toBe(fallbackIcon);
    expect(defaultIconMap.taskStatus.done).not.toBe('OK');
  });
});

describe('theme variables', () => {
  it('defines --ltg-* variables for dark and light modes', () => {
    expect(themeRootClass).toBe('ltg-root');
    expect(themeAttribute).toBe('data-ltg-theme');
    expect(themeVariables.every((name) => name.startsWith('--ltg-'))).toBe(true);
    for (const name of themeVariables) {
      expect(darkThemeVariables[name]).toBeTruthy();
      expect(lightThemeVariables[name]).toBeTruthy();
    }
    expect(darkThemeVariables['--ltg-bg']).not.toBe(lightThemeVariables['--ltg-bg']);
  });

  it('resolves system mode and applies host overrides', () => {
    expect(resolveThemeMode('system', true)).toBe('dark');
    expect(resolveThemeMode('system', false)).toBe('light');
    expect(resolveThemeMode('light', true)).toBe('light');
    const variables = resolveThemeVariables('dark', { variables: { '--ltg-accent': '#123456' } });
    expect(variables['--ltg-accent']).toBe('#123456');
    expect(variables['--ltg-bg']).toBe(darkThemeVariables['--ltg-bg']);
    const style = createThemeStyle('system', {}, true);
    expect(style['--ltg-bg']).toBe(darkThemeVariables['--ltg-bg']);
  });

  it('writes mode attribute and custom properties onto the root element', () => {
    const attributes = new Map<string, string>();
    const properties = new Map<string, string>();
    const element = {
      setAttribute(name: string, value: string) {
        attributes.set(name, value);
      },
      style: {
        setProperty(name: string, value: string) {
          properties.set(name, value);
        }
      }
    };
    applyTheme(element, 'system', { variables: { '--ltg-surface': '#abcdef' } }, false);
    expect(themeRootClass).toBe('ltg-root');
    expect(attributes.get(themeAttribute)).toBe('system');
    expect(properties.get('--ltg-surface')).toBe('#abcdef');
    expect(properties.get('--ltg-bg')).toBe(lightThemeVariables['--ltg-bg']);
  });
});

describe('extension slots', () => {
  it('declares the twelve host slots', () => {
    expect([...slotNames]).toEqual([
      'node',
      'edge',
      'toolbar',
      'inspector',
      'minimap',
      'replayDock',
      'header',
      'help',
      'settings',
      'empty',
      'loading',
      'error'
    ]);
    expect(isSlotName('header')).toBe(true);
    expect(isSlotName('unknown')).toBe(false);
  });

  it('uses host renderers when provided and generic content otherwise', () => {
    const context: SlotContext = {
      snapshot,
      overlay,
      view: 'tree',
      actions: { refresh: () => undefined }
    };
    const custom = (received: SlotContext) => received.snapshot.change.title;
    const slots = { header: custom };
    expect(providedSlotNames(slots)).toEqual(['header']);
    expect(resolveSlot(slots, 'header')?.(context)).toBe('Sample change');
    expect(resolveSlot(slots, 'empty')?.(context)).toEqual(genericSlotContent.empty);
    expect(resolveSlot(slots, 'node')).toBeUndefined();
    expect(JSON.stringify(genericSlotContent)).not.toMatch(/tspec|torcho|openspec/i);
  });
});

describe('graph data source', () => {
  it('loads a snapshot through the injected fetch implementation', async () => {
    const requested: string[] = [];
    const source = createFetchDataSource({
      snapshotUrl: '/injected/snapshot.json',
      fetchImpl: (async (input: RequestInfo | URL) => {
        requested.push(String(input));
        return new Response(JSON.stringify(snapshot), { status: 200 });
      }) as typeof fetch
    });
    const result = await source.loadSnapshot();
    expect(requested).toEqual(['/injected/snapshot.json']);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.nodes).toHaveLength(2);
    }
    expect(source.subscribeOverlay).toBeUndefined();
  });

  it('returns typed errors for http, parse, version, and reference failures', async () => {
    const make = (body: string, status = 200) =>
      createFetchDataSource({
        snapshotUrl: '/snapshot.json',
        fetchImpl: (async () => new Response(body, { status })) as typeof fetch
      });

    const http = await make('{}', 500).loadSnapshot();
    expect(http.ok ? undefined : http.error.code).toBe('http');

    const parse = await make('not-json').loadSnapshot();
    expect(parse.ok ? undefined : parse.error.code).toBe('parse');

    const version = await make(JSON.stringify({ ...snapshot, schemaVersion: 2 })).loadSnapshot();
    expect(version.ok ? undefined : version.error.code).toBe('unsupported-version');

    const dangling = await make(
      JSON.stringify({ ...snapshot, edges: [{ id: 'e1', from: 'n1', to: 'missing', kind: 'depends' }] })
    ).loadSnapshot();
    expect(dangling.ok ? undefined : dangling.error.code).toBe('schema');

    const network = await createFetchDataSource({
      snapshotUrl: '/snapshot.json',
      fetchImpl: (async () => {
        throw new Error('offline');
      }) as typeof fetch
    }).loadSnapshot();
    expect(network.ok ? undefined : network.error.code).toBe('network');
  });

  it('subscribes to named snapshot and overlay events and connection state through the injected transport', () => {
    type Handler<T> = ((event: T) => void) | null;
    const created: string[] = [];
    let closed = false;
    const listeners = new Map<string, Handler<MessageEvent<string>>>();
    const source = {
      readyState: 0,
      onopen: null as Handler<Event>,
      onerror: null as Handler<Event>,
      onmessage: null as Handler<MessageEvent<string>>,
      addEventListener(type: string, listener: Handler<MessageEvent<string>>) {
        listeners.set(type, listener);
      },
      close() {
        closed = true;
      }
    };
    const dispatch = (type: string, data: string) => {
      const listener = listeners.get(type);
      expect(listener).toBeDefined();
      listener?.({ data } as MessageEvent<string>);
    };
    const events: OverlaySubscriptionEvent[] = [];
    const dataSource = createFetchDataSource({
      snapshotUrl: '/snapshot.json',
      overlayUrl: '/events',
      fetchImpl: (async () => new Response('{}')) as typeof fetch,
      eventSourceFactory: (url) => {
        created.push(url);
        return source as unknown as EventSource;
      }
    });
    const unsubscribe = dataSource.subscribeOverlay?.((event) => events.push(event));
    expect(created).toEqual(['/events']);
    source.onopen?.({} as Event);
    dispatch('snapshot', JSON.stringify(snapshot));
    dispatch('overlay', JSON.stringify(overlay));
    dispatch('snapshot', 'broken');
    unsubscribe?.();
    expect(closed).toBe(true);
    expect(events).toEqual([
      { type: 'connection', state: 'connecting' },
      { type: 'connection', state: 'open' },
      { type: 'snapshot', snapshot },
      { type: 'overlay', overlay },
      { type: 'connection', state: 'error' },
      { type: 'connection', state: 'closed' }
    ]);
  });
});

describe('host boundary', () => {
  it('keeps source free of backend CLI names and private paths', () => {
    const hostDir = join(__dirname, '..', '..', 'src', 'host');
    const files = [
      'iconMap.ts',
      'theme.ts',
      'theme.css',
      'slots.ts',
      'dataSource.ts',
      'index.ts'
    ];
    const banned = /tspec|torcho|openspec|\.torcho/i;
    for (const file of files) {
      const content = readFileSync(join(hostDir, file), 'utf-8');
      expect(content, file).not.toMatch(banned);
    }
  });

  it('exposes no default host brand text in the CSS contract', () => {
    const hostDir = join(__dirname, '..', '..', 'src', 'host');
    const css = readFileSync(join(hostDir, 'theme.css'), 'utf-8');
    expect(css).toContain('--ltg-');
    expect(css).toContain("[data-ltg-theme='dark']");
    expect(css).toContain("[data-ltg-theme='system']");
    expect(css).toContain('prefers-color-scheme');
  });
});
