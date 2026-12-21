import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { GraphDataSource, GraphOverlay, GraphSnapshot, OverlayConnectionState } from '../index.js';
import { createFetchDataSource } from '../host/index.js';
import { mergeOverlay } from '../contract/index.js';
import { mountStaticHost } from '../static-host/index.js';
import { FsmView, LanesView, TasksView, WavesView } from '../views/index.js';

type ViewName = 'tasks' | 'fsm' | 'waves' | 'lanes';

const views: readonly { readonly id: ViewName; readonly label: string }[] = [
  { id: 'tasks', label: 'Tasks' },
  { id: 'fsm', label: 'FSM' },
  { id: 'waves', label: 'Waves' },
  { id: 'lanes', label: 'Lanes' }
];

async function resolveChangeId(): Promise<string | undefined> {
  const requested = new URLSearchParams(window.location.search).get('change');
  if (requested) return requested;
  const response = await fetch('/api/graph/v1/changes');
  if (!response.ok) throw new Error(`Changes request returned HTTP ${response.status}`);
  const body = (await response.json()) as { changes?: unknown };
  if (!Array.isArray(body.changes)) return undefined;
  return body.changes.find((value): value is string => typeof value === 'string');
}

function ViewerApp({ initialSnapshot, dataSource }: { initialSnapshot: GraphSnapshot; dataSource: GraphDataSource }) {
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [overlay, setOverlay] = useState<GraphOverlay | undefined>(undefined);
  const [connection, setConnection] = useState<OverlayConnectionState>('idle');
  const [view, setView] = useState<ViewName>('tasks');

  useEffect(() => {
    const unsubscribe = dataSource.subscribeOverlay?.((event) => {
      if (event.type === 'connection') setConnection(event.state);
      else if (event.type === 'snapshot') setSnapshot(event.snapshot);
      else setOverlay(event.overlay);
    });
    return () => unsubscribe?.();
  }, [dataSource]);

  const merged = useMemo(() => {
    if (!overlay) return snapshot;
    const result = mergeOverlay(snapshot, overlay);
    return result.ok ? result.value : snapshot;
  }, [snapshot, overlay]);

  return (
    <div className="ltg-root ltg-viewer" data-ltg-theme="system">
      <header className="ltg-viewer__header">
        <h1 className="ltg-viewer__title">{snapshot.change.title}</h1>
        <nav className="ltg-viewer__tabs" aria-label="Graph views">
          {views.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="ltg-viewer__tab"
              aria-pressed={view === entry.id}
              onClick={() => setView(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </nav>
        <span className="ltg-viewer__status" data-testid="viewer-status">
          {snapshot.revision} · {connection}
        </span>
      </header>
      <main className="ltg-viewer__body">
        {view === 'tasks' && <TasksView snapshot={merged} />}
        {view === 'fsm' && <FsmView snapshot={merged} />}
        {view === 'waves' && <WavesView snapshot={merged} />}
        {view === 'lanes' && <LanesView snapshot={merged} />}
      </main>
    </div>
  );
}

async function start(): Promise<void> {
  const container = document.getElementById('root');
  if (!container) throw new Error('Viewer root container is missing');
  let changeId: string | undefined;
  try {
    changeId = await resolveChangeId();
  } catch (error) {
    container.textContent = `Unable to resolve change: ${error instanceof Error ? error.message : String(error)}`;
    return;
  }
  if (!changeId) {
    container.textContent = 'No change is available';
    return;
  }
  const api = `/api/graph/v1/changes/${encodeURIComponent(changeId)}`;
  const dataSource = createFetchDataSource({
    snapshotUrl: `${api}/snapshot`,
    overlayUrl: `${api}/events`
  });
  mountStaticHost({
    container,
    source: dataSource,
    renderViewer: ({ snapshot, dataSource }) => {
      container.textContent = '';
      const root = createRoot(container);
      root.render(<ViewerApp initialSnapshot={snapshot} dataSource={dataSource} />);
      return () => root.unmount();
    }
  });
}

void start();
