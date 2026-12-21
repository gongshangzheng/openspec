import type { GraphOverlay, GraphSnapshot } from './contract/index.js';

export * from './contract/index.js';
export * from './host/index.js';
export * from './views/index.js';
export * from './static-host/index.js';

export type SchemaVersion = 1;

export type ThemeMode = 'dark' | 'light' | 'system';

export type LtgThemeVariable = `--ltg-${string}`;

export interface ThemeOverrides {
  readonly mode?: ThemeMode;
  readonly variables?: Partial<Record<LtgThemeVariable, string>>;
}

export type IconCategory =
  | 'taskStatus'
  | 'nodeStatus'
  | 'agentStatus'
  | 'waitKind'
  | 'role'
  | 'groupMode'
  | 'view'
  | 'modeLabel'
  | 'action';

export type IconMap = Readonly<Record<IconCategory, Readonly<Record<string, string>>>>;

export type IconOverrides = {
  readonly [Category in IconCategory]?: Readonly<Record<string, string>>;
};

export type SlotName =
  | 'node'
  | 'edge'
  | 'toolbar'
  | 'inspector'
  | 'minimap'
  | 'replayDock'
  | 'header'
  | 'help'
  | 'settings'
  | 'empty'
  | 'loading'
  | 'error';

export interface SlotContext {
  readonly snapshot: GraphSnapshot;
  readonly overlay?: GraphOverlay;
  readonly view: string;
  readonly actions: Readonly<Record<string, (...args: readonly unknown[]) => void>>;
}

export type SlotRenderer = (context: SlotContext) => unknown;

export type SpecVizSlots = {
  readonly [Name in SlotName]?: SlotRenderer;
};

export type DataSourceErrorCode =
  | 'network'
  | 'http'
  | 'parse'
  | 'schema'
  | 'unsupported-version'
  | 'mismatch';

export interface DataSourceError {
  readonly code: DataSourceErrorCode;
  readonly message: string;
  readonly cause?: unknown;
}

export type DataSourceResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DataSourceError };

export type OverlayConnectionState =
  | 'idle'
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'closed'
  | 'error';

export type OverlaySubscriptionEvent =
  | { readonly type: 'overlay'; readonly overlay: GraphOverlay }
  | { readonly type: 'snapshot'; readonly snapshot: GraphSnapshot }
  | { readonly type: 'connection'; readonly state: OverlayConnectionState };

export interface GraphDataSource {
  loadSnapshot(): Promise<DataSourceResult<GraphSnapshot>>;
  subscribeOverlay?(listener: (event: OverlaySubscriptionEvent) => void): () => void;
}
