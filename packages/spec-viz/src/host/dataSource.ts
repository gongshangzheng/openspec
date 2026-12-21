import type {
  DataSourceError,
  DataSourceErrorCode,
  DataSourceResult,
  GraphDataSource,
  GraphOverlay,
  GraphSnapshot,
  OverlayConnectionState,
  OverlaySubscriptionEvent
} from '../index.js';

export interface FetchDataSourceOptions {
  readonly snapshotUrl: string;
  readonly overlayUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly eventSourceFactory?: (url: string) => EventSource;
}

function failure<T>(code: DataSourceErrorCode, message: string, cause?: unknown): DataSourceResult<T> {
  const error: DataSourceError = cause === undefined ? { code, message } : { code, message, cause };
  return { ok: false, error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isChange(value: unknown): boolean {
  return isRecord(value) && typeof value.id === 'string' && value.id.length > 0 && typeof value.title === 'string';
}

function parseSnapshot(value: unknown): DataSourceResult<GraphSnapshot> {
  if (!isRecord(value)) {
    return failure('schema', 'Snapshot must be an object');
  }
  if (value.schemaVersion !== 1) {
    return failure('unsupported-version', `Unsupported snapshot schema version: ${String(value.schemaVersion)}`);
  }
  if (!isChange(value.change)) {
    return failure('schema', 'Snapshot change identity is invalid');
  }
  if (typeof value.revision !== 'string') {
    return failure('schema', 'Snapshot revision must be a string');
  }
  if (!Array.isArray(value.nodes) || !Array.isArray(value.edges)) {
    return failure('schema', 'Snapshot nodes and edges must be arrays');
  }
  const nodeIds = new Set<string>();
  for (const node of value.nodes) {
    if (!isRecord(node) || typeof node.id !== 'string' || typeof node.kind !== 'string' || typeof node.title !== 'string') {
      return failure('schema', 'Snapshot node is invalid');
    }
    if (nodeIds.has(node.id)) {
      return failure('schema', `Duplicate snapshot node id: ${node.id}`);
    }
    nodeIds.add(node.id);
  }
  for (const edge of value.edges) {
    if (
      !isRecord(edge) ||
      typeof edge.id !== 'string' ||
      typeof edge.from !== 'string' ||
      typeof edge.to !== 'string' ||
      typeof edge.kind !== 'string'
    ) {
      return failure('schema', 'Snapshot edge is invalid');
    }
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      return failure('schema', `Snapshot edge ${edge.id} references an unknown node`);
    }
  }
  return { ok: true, value: value as unknown as GraphSnapshot };
}

function parseOverlay(value: unknown): DataSourceResult<GraphOverlay> {
  if (!isRecord(value)) {
    return failure('schema', 'Overlay must be an object');
  }
  if (value.schemaVersion !== 1) {
    return failure('unsupported-version', `Unsupported overlay schema version: ${String(value.schemaVersion)}`);
  }
  if (!isChange(value.change) || typeof value.baseRevision !== 'string' || typeof value.producedAt !== 'string') {
    return failure('schema', 'Overlay header is invalid');
  }
  if (!isRecord(value.nodes)) {
    return failure('schema', 'Overlay nodes must be an object keyed by node id');
  }
  return { ok: true, value: value as unknown as GraphOverlay };
}

export function createFetchDataSource(options: FetchDataSourceOptions): GraphDataSource {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const loadSnapshot = async (): Promise<DataSourceResult<GraphSnapshot>> => {
    if (typeof fetchImpl !== 'function') {
      return failure('network', 'No fetch implementation is available');
    }
    let response: Response;
    try {
      response = await fetchImpl(options.snapshotUrl);
    } catch (cause) {
      return failure('network', 'Snapshot request failed', cause);
    }
    if (!response.ok) {
      return failure('http', `Snapshot request returned HTTP ${response.status}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (cause) {
      return failure('parse', 'Snapshot response is not valid JSON', cause);
    }
    return parseSnapshot(body);
  };

  const eventSourceFactory =
    options.eventSourceFactory ??
    (typeof EventSource === 'undefined' ? undefined : (url: string) => new EventSource(url));

  if (!options.overlayUrl || !eventSourceFactory) {
    return { loadSnapshot };
  }

  const overlayUrl = options.overlayUrl;
  const subscribeOverlay = (listener: (event: OverlaySubscriptionEvent) => void): (() => void) => {
    const source = eventSourceFactory(overlayUrl);
    const emitConnection = (state: OverlayConnectionState) => listener({ type: 'connection', state });
    const parseEvent = (event: Event): DataSourceResult<unknown> => {
      try {
        return { ok: true, value: JSON.parse((event as MessageEvent<string>).data) as unknown };
      } catch (cause) {
        return failure('parse', 'Event data is not valid JSON', cause);
      }
    };
    const onOverlay = (event: Event) => {
      const body = parseEvent(event);
      if (!body.ok) {
        emitConnection('error');
        return;
      }
      const parsed = parseOverlay(body.value);
      if (!parsed.ok) {
        emitConnection('error');
        return;
      }
      listener({ type: 'overlay', overlay: parsed.value });
    };
    const onSnapshot = (event: Event) => {
      const body = parseEvent(event);
      if (!body.ok) {
        emitConnection('error');
        return;
      }
      const parsed = parseSnapshot(body.value);
      if (!parsed.ok) {
        emitConnection('error');
        return;
      }
      listener({ type: 'snapshot', snapshot: parsed.value });
    };
    emitConnection('connecting');
    source.onopen = () => emitConnection('open');
    source.onerror = () => emitConnection(source.readyState === 1 ? 'reconnecting' : 'error');
    source.onmessage = onOverlay;
    source.addEventListener('overlay', onOverlay);
    source.addEventListener('snapshot', onSnapshot);
    return () => {
      source.close();
      emitConnection('closed');
    };
  };

  return { loadSnapshot, subscribeOverlay };
}
