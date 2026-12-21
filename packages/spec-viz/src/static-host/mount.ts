import { validateSnapshot } from '../contract/index.js';
import type { GraphSnapshot, ValidationError } from '../contract/index.js';
import { createFetchDataSource } from '../host/dataSource.js';
import { genericSlotContent } from '../host/slots.js';
import type {
  DataSourceError,
  DataSourceErrorCode,
  DataSourceResult,
  GraphDataSource,
  SpecVizSlots,
  ThemeOverrides
} from '../index.js';

export type StaticDataSourceInput =
  | { readonly kind: 'url'; readonly url: string; readonly fetchImpl?: typeof fetch }
  | { readonly kind: 'json'; readonly json: string }
  | { readonly kind: 'value'; readonly snapshot: unknown }
  | { readonly kind: 'load'; readonly load: () => Promise<string | unknown> };

export type StaticHostSource = GraphDataSource | StaticDataSourceInput;

export interface StaticHostContainer {
  textContent?: string | null;
}

export interface ViewerMountContext {
  readonly container?: StaticHostContainer;
  readonly snapshot: GraphSnapshot;
  readonly dataSource: GraphDataSource;
  readonly slots?: SpecVizSlots;
  readonly theme?: ThemeOverrides;
}

export type ViewerRenderer = (context: ViewerMountContext) => void | (() => void) | { dispose(): void };

export type StaticHostState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly snapshot: GraphSnapshot }
  | { readonly status: 'error'; readonly error: DataSourceError };

export interface StaticHostOptions {
  readonly container?: StaticHostContainer;
  readonly source: StaticHostSource;
  readonly renderViewer?: ViewerRenderer;
  readonly slots?: SpecVizSlots;
  readonly theme?: ThemeOverrides;
  readonly onStateChange?: (state: StaticHostState) => void;
}

export interface StaticHostHandle {
  readonly ready: Promise<StaticHostState>;
  getState(): StaticHostState;
  dispose(): void;
}

function failure<T>(code: DataSourceErrorCode, message: string, cause?: unknown): DataSourceResult<T> {
  const error: DataSourceError = cause === undefined ? { code, message } : { code, message, cause };
  return { ok: false, error };
}

function validationFailure<T>(error: ValidationError): DataSourceResult<T> {
  const code: DataSourceErrorCode = error.code === 'unsupported-version' ? 'unsupported-version' : 'schema';
  return failure(code, `${error.path}: ${error.message}`);
}

function parseJson(text: string): DataSourceResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (cause) {
    return failure('parse', 'Snapshot JSON could not be parsed', cause);
  }
}

function validate(input: unknown): DataSourceResult<GraphSnapshot> {
  const result = validateSnapshot(input);
  if (!result.ok) {
    return validationFailure(result.error);
  }
  return { ok: true, value: result.value };
}

export function createStaticDataSource(input: StaticDataSourceInput): GraphDataSource {
  if (input.kind === 'url') {
    return createFetchDataSource({ snapshotUrl: input.url, fetchImpl: input.fetchImpl });
  }

  const loadSnapshot = async (): Promise<DataSourceResult<GraphSnapshot>> => {
    if (input.kind === 'json') {
      const parsed = parseJson(input.json);
      if (!parsed.ok) {
        return parsed;
      }
      return validate(parsed.value);
    }
    if (input.kind === 'value') {
      return validate(input.snapshot);
    }
    let loaded: string | unknown;
    try {
      loaded = await input.load();
    } catch (cause) {
      return failure('network', 'Snapshot could not be read', cause);
    }
    if (typeof loaded === 'string') {
      const parsed = parseJson(loaded);
      if (!parsed.ok) {
        return parsed;
      }
      return validate(parsed.value);
    }
    return validate(loaded);
  };

  return { loadSnapshot: loadSnapshot as GraphDataSource['loadSnapshot'] };
}

function isGraphDataSource(source: StaticHostSource): source is GraphDataSource {
  return typeof (source as GraphDataSource).loadSnapshot === 'function';
}

function describeError(error: DataSourceError): string {
  const title = genericSlotContent.error?.title ?? 'Error';
  return `${title}: ${error.message}`;
}

function defaultRender(context: ViewerMountContext): void {
  if (context.container) {
    context.container.textContent = `${context.snapshot.change.title} (${context.snapshot.nodes.length} nodes)`;
  }
}

export function mountStaticHost(options: StaticHostOptions): StaticHostHandle {
  const dataSource = isGraphDataSource(options.source) ? options.source : createStaticDataSource(options.source);
  let state: StaticHostState = { status: 'loading' };
  let disposed = false;
  let disposeViewer: (() => void) | undefined;

  const setState = (next: StaticHostState) => {
    state = next;
    options.onStateChange?.(next);
  };

  if (options.container) {
    options.container.textContent = genericSlotContent.loading?.title ?? 'Loading';
  }
  setState(state);

  const render = (snapshot: GraphSnapshot) => {
    const context: ViewerMountContext = {
      container: options.container,
      snapshot,
      dataSource,
      slots: options.slots,
      theme: options.theme
    };
    const result = (options.renderViewer ?? defaultRender)(context);
    if (typeof result === 'function') {
      disposeViewer = result;
    } else if (result && typeof result.dispose === 'function') {
      disposeViewer = () => result.dispose();
    }
  };

  const ready = (async (): Promise<StaticHostState> => {
    let loaded: DataSourceResult<GraphSnapshot>;
    try {
      loaded = (await dataSource.loadSnapshot()) as DataSourceResult<GraphSnapshot>;
    } catch (cause) {
      loaded = failure('network', 'Snapshot load failed', cause);
    }
    if (disposed) {
      return state;
    }
    if (!loaded.ok) {
      if (options.container) {
        options.container.textContent = describeError(loaded.error);
      }
      setState({ status: 'error', error: loaded.error });
      return state;
    }
    const validated = validate(loaded.value);
    if (!validated.ok) {
      if (options.container) {
        options.container.textContent = describeError(validated.error);
      }
      setState({ status: 'error', error: validated.error });
      return state;
    }
    try {
      render(validated.value);
    } catch (cause) {
      const error: DataSourceError = { code: 'schema', message: 'Viewer failed to mount', cause };
      if (options.container) {
        options.container.textContent = describeError(error);
      }
      setState({ status: 'error', error });
      return state;
    }
    setState({ status: 'ready', snapshot: validated.value });
    return state;
  })();

  return {
    ready,
    getState: () => state,
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      disposeViewer?.();
      disposeViewer = undefined;
    }
  };
}
