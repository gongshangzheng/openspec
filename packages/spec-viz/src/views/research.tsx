import { useState } from 'react';
import {
  RESEARCH_GRAPH_KINDS,
  applyResearchFold,
  createDefaultResearchViewState,
  navigateResearchCrossGraph,
  setResearchGraphOpen,
  toggleResearchFoldEdgeKind,
  toggleResearchFoldNode,
  toggleResearchFoldSubgraph,
  type CrossGraphRelationKind,
  type ResearchCrossGraphLink,
  type ResearchCrossGraphNavigationResult,
  type ResearchFoldedUnauthorizedEdge,
  type ResearchGraphEntry,
  type ResearchGraphKind,
  type ResearchGraphViewState,
  type ResearchGraphsPayload,
} from '../contract/index.js';

export interface ResearchGraphsViewProps {
  readonly research: ResearchGraphsPayload;
  readonly viewState?: ResearchGraphViewState;
  readonly onViewStateChange?: (next: ResearchGraphViewState) => void;
  readonly onRequestOpen?: (graph: ResearchGraphKind) => void;
  readonly onSelectCrossGraphLink?: (result: ResearchCrossGraphNavigationResult) => void;
}

const GRAPH_LABELS: Readonly<Record<ResearchGraphKind, string>> = {
  question: 'Question graph',
  knowledge: 'Knowledge graph',
  execution: 'Execution graph',
};

function collectSubgraphs(nodes: readonly { readonly id: string; readonly scope?: readonly string[] }[]): readonly string[] {
  const scopes = new Set<string>();
  for (const node of nodes) {
    for (const scope of node.scope ?? []) {
      scopes.add(scope);
    }
  }
  return [...scopes];
}

function collectEdgeKinds(edges: readonly { readonly kind: string }[]): readonly string[] {
  const kinds = new Set<string>();
  for (const edge of edges) {
    kinds.add(edge.kind);
  }
  return [...kinds];
}

function FoldControls({
  graph,
  edgeKinds,
  subgraphs,
  hiddenDisplayEdgeCount,
  viewState,
  onToggleEdgeKind,
  onToggleSubgraph,
}: {
  readonly graph: ResearchGraphKind;
  readonly edgeKinds: readonly string[];
  readonly subgraphs: readonly string[];
  readonly hiddenDisplayEdgeCount: number;
  readonly viewState: ResearchGraphViewState;
  readonly onToggleEdgeKind: (edgeKind: string) => void;
  readonly onToggleSubgraph: (subgraph: string) => void;
}) {
  return (
    <div className="ltg-research__fold-controls" data-testid={`research-fold-${graph}`}>
      <span className="ltg-research__meta" data-testid={`research-hidden-edges-${graph}`}>
        Hidden display edges: {hiddenDisplayEdgeCount}
      </span>
      {edgeKinds.map((kind) => {
        const collapsed = viewState.foldState.collapsedEdgeKinds.includes(kind);
        return (
          <button
            key={kind}
            type="button"
            className="ltg-research__chip"
            aria-pressed={collapsed}
            onClick={() => onToggleEdgeKind(kind)}
          >
            Edge {kind}: {collapsed ? 'folded' : 'visible'}
          </button>
        );
      })}
      {subgraphs.map((scope) => {
        const collapsed = viewState.foldState.collapsedSubgraphs.includes(scope);
        return (
          <button
            key={scope}
            type="button"
            className="ltg-research__chip"
            aria-pressed={collapsed}
            onClick={() => onToggleSubgraph(scope)}
          >
            Subgraph {scope}: {collapsed ? 'folded' : 'visible'}
          </button>
        );
      })}
    </div>
  );
}

function CrossGraphSection({
  graph,
  links,
  foldedUnauthorized,
  unauthorizedCounts,
  onNavigate,
}: {
  readonly graph: ResearchGraphKind;
  readonly links: readonly ResearchCrossGraphLink[];
  readonly foldedUnauthorized: readonly ResearchFoldedUnauthorizedEdge[];
  readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
  readonly onNavigate: (sourceId: string, kind: CrossGraphRelationKind) => void;
}) {
  const countEntries = Object.entries(unauthorizedCounts).filter(([, value]) => typeof value === 'number' && value > 0);
  if (links.length === 0 && foldedUnauthorized.length === 0 && countEntries.length === 0) {
    return null;
  }
  return (
    <div className="ltg-research__cross-links" data-testid={`research-cross-links-${graph}`}>
      {links.length > 0 && (
        <ul className="ltg-research__list">
          {links.map((link) => (
            <li key={`${link.sourceId}:${link.kind}:${link.targetId}`} className="ltg-research__item">
              <button
                type="button"
                className="ltg-research__link-btn"
                data-testid={`research-link-${link.kind}-${link.sourceId}`}
                onClick={() => onNavigate(link.sourceId, link.kind)}
              >
                {link.kind}: {link.sourceId} -&gt; {link.targetId}
              </button>
              {link.displayOnly && (
                <span className="ltg-research__badge" data-testid={`research-display-only-${link.kind}`}>
                  display-only
                </span>
              )}
              {link.summary && <span className="ltg-research__meta">{link.summary}</span>}
            </li>
          ))}
        </ul>
      )}
      {countEntries.length > 0 && (
        <div className="ltg-research__folded-summary" data-testid={`research-unauthorized-counts-${graph}`}>
          {countEntries.map(([kind, count]) => (
            <span key={kind} className="ltg-research__badge ltg-research__badge--warning">
              {kind}: {count} folded (authorization_missing)
            </span>
          ))}
        </div>
      )}
      {foldedUnauthorized.length > 0 && (
        <ul className="ltg-research__list" data-testid={`research-folded-unauthorized-${graph}`}>
          {foldedUnauthorized.map((entry) => (
            <li key={`${entry.sourceId}:${entry.kind}`} className="ltg-research__item">
              <span>
                {entry.sourceId} ({entry.kind}): {entry.code}
              </span>
              {entry.adjudicator && (
                <span className="ltg-research__meta">Adjudicator: {entry.adjudicator}</span>
              )}
              <button
                type="button"
                className="ltg-research__chip"
                onClick={() => onNavigate(entry.sourceId, entry.kind)}
              >
                Request access
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function OpenGraphBody({
  entry,
  viewState,
  onToggleNode,
  onToggleEdgeKind,
  onToggleSubgraph,
  onNavigate,
}: {
  readonly entry: Extract<ResearchGraphEntry, { readonly status: 'open' }>;
  readonly viewState: ResearchGraphViewState;
  readonly onToggleNode: (nodeId: string) => void;
  readonly onToggleEdgeKind: (edgeKind: string) => void;
  readonly onToggleSubgraph: (subgraph: string) => void;
  readonly onNavigate: (sourceId: string, kind: CrossGraphRelationKind) => void;
}) {
  const focused = new Set(viewState.focusedNodeIds.map((id) => id.toLowerCase()));
  const edgeKinds = collectEdgeKinds(entry.edges);
  if (entry.graph === 'question') {
    const folded = applyResearchFold(entry.nodes, entry.edges, viewState.foldState);
    const subgraphs = collectSubgraphs(entry.nodes);
    return (
      <div className="ltg-research__body" data-testid="research-open-question">
        <FoldControls
          graph="question"
          edgeKinds={edgeKinds}
          subgraphs={subgraphs}
          hiddenDisplayEdgeCount={folded.hiddenDisplayEdgeCount}
          viewState={viewState}
          onToggleEdgeKind={onToggleEdgeKind}
          onToggleSubgraph={onToggleSubgraph}
        />
        <ul className="ltg-research__list">
          {folded.nodes.map((node) => (
            <li
              key={node.id}
              className="ltg-research__item"
              data-testid={`research-node-${node.id}`}
              data-collapsed={node.collapsed}
              data-focused={focused.has(node.id.toLowerCase())}
            >
              <button
                type="button"
                className="ltg-research__chip"
                aria-pressed={node.collapsed}
                onClick={() => onToggleNode(node.id)}
              >
                {node.collapsed ? 'Expand' : 'Fold'}
              </button>
              <span className="ltg-research__node-kind">{node.kind}</span>
              <span>{node.title ?? node.id}</span>
            </li>
          ))}
        </ul>
        <ul className="ltg-research__list" data-testid="research-edges-question">
          {folded.edges.map((edge) => (
            <li key={`${edge.from}:${edge.kind}:${edge.to}`} className="ltg-research__meta">
              {edge.from} --{edge.kind}--&gt; {edge.to}
            </li>
          ))}
        </ul>
        <CrossGraphSection
          graph="question"
          links={entry.crossGraphLinks}
          foldedUnauthorized={entry.foldedUnauthorized}
          unauthorizedCounts={entry.unauthorizedCounts}
          onNavigate={onNavigate}
        />
      </div>
    );
  }

  if (entry.graph === 'knowledge') {
    const folded = applyResearchFold(entry.nodes, entry.edges, viewState.foldState);
    const subgraphs = collectSubgraphs(entry.nodes);
    return (
      <div className="ltg-research__body" data-testid="research-open-knowledge">
        <FoldControls
          graph="knowledge"
          edgeKinds={edgeKinds}
          subgraphs={subgraphs}
          hiddenDisplayEdgeCount={folded.hiddenDisplayEdgeCount}
          viewState={viewState}
          onToggleEdgeKind={onToggleEdgeKind}
          onToggleSubgraph={onToggleSubgraph}
        />
        <ul className="ltg-research__list">
          {folded.nodes.map((node) => (
            <li
              key={node.id}
              className="ltg-research__item"
              data-testid={`research-node-${node.id}`}
              data-collapsed={node.collapsed}
              data-focused={focused.has(node.id.toLowerCase())}
              data-display-status={node.displayStatus}
            >
              <button
                type="button"
                className="ltg-research__chip"
                aria-pressed={node.collapsed}
                onClick={() => onToggleNode(node.id)}
              >
                {node.collapsed ? 'Expand' : 'Fold'}
              </button>
              <span className="ltg-research__node-kind">{node.type}</span>
              <span>{node.title}</span>
              {node.state && <span className="ltg-research__badge">{node.state}</span>}
              <span className="ltg-research__badge">{node.displayStatus}</span>
            </li>
          ))}
        </ul>
        <ul className="ltg-research__list" data-testid="research-edges-knowledge">
          {folded.edges.map((edge) => (
            <li key={`${edge.from}:${edge.kind}:${edge.to}`} className="ltg-research__meta">
              {edge.from} --{edge.kind}--&gt; {edge.to}
            </li>
          ))}
        </ul>
        <CrossGraphSection
          graph="knowledge"
          links={entry.crossGraphLinks}
          foldedUnauthorized={entry.foldedUnauthorized}
          unauthorizedCounts={entry.unauthorizedCounts}
          onNavigate={onNavigate}
        />
      </div>
    );
  }

  const folded = applyResearchFold(entry.nodes, entry.edges, viewState.foldState);
  return (
    <div className="ltg-research__body" data-testid="research-open-execution">
      <div className="ltg-research__meta" data-testid="research-execution-contract">
        Contract: {entry.contractVersion}
      </div>
      <FoldControls
        graph="execution"
        edgeKinds={edgeKinds}
        subgraphs={[]}
        hiddenDisplayEdgeCount={folded.hiddenDisplayEdgeCount}
        viewState={viewState}
        onToggleEdgeKind={onToggleEdgeKind}
        onToggleSubgraph={onToggleSubgraph}
      />
      <ul className="ltg-research__list">
        {folded.nodes.map((node) => (
          <li
            key={node.id}
            className="ltg-research__item"
            data-testid={`research-node-${node.id}`}
            data-collapsed={node.collapsed}
            data-focused={focused.has(node.id.toLowerCase())}
          >
            <button
              type="button"
              className="ltg-research__chip"
              aria-pressed={node.collapsed}
              onClick={() => onToggleNode(node.id)}
            >
              {node.collapsed ? 'Expand' : 'Fold'}
            </button>
            <span className="ltg-research__node-kind">{node.kind ?? 'runtime'}</span>
            <span>{node.id}</span>
            <span className="ltg-research__badge">{node.state}</span>
            {node.terminationReason && (
              <span className="ltg-research__meta">termination: {node.terminationReason}</span>
            )}
            {node.exitCode !== undefined && (
              <span className="ltg-research__meta">exit: {node.exitCode}</span>
            )}
          </li>
        ))}
      </ul>
      <ul className="ltg-research__list" data-testid="research-edges-execution">
        {folded.edges.map((edge) => (
          <li key={`${edge.from}:${edge.kind}:${edge.to}`} className="ltg-research__meta">
            {edge.from} --{edge.kind}--&gt; {edge.to}
          </li>
        ))}
      </ul>
      <CrossGraphSection
        graph="execution"
        links={entry.crossGraphLinks}
        foldedUnauthorized={entry.foldedUnauthorized}
        unauthorizedCounts={entry.unauthorizedCounts}
        onNavigate={onNavigate}
      />
    </div>
  );
}

export function ResearchGraphsView({
  research,
  viewState: controlledViewState,
  onViewStateChange,
  onRequestOpen,
  onSelectCrossGraphLink,
}: ResearchGraphsViewProps) {
  const [internalViewState, setInternalViewState] = useState<ResearchGraphViewState>(() =>
    createDefaultResearchViewState()
  );
  const [lastNavigation, setLastNavigation] = useState<ResearchCrossGraphNavigationResult | undefined>(undefined);

  const viewState = controlledViewState ?? internalViewState;

  const updateViewState = (next: ResearchGraphViewState) => {
    if (controlledViewState === undefined) {
      setInternalViewState(next);
    }
    onViewStateChange?.(next);
  };

  const handleToggleGraph = (graph: ResearchGraphKind) => {
    const opening = !viewState.openGraphs[graph];
    updateViewState(setResearchGraphOpen(viewState, graph, opening));
    if (opening) {
      onRequestOpen?.(graph);
    }
  };

  const handleNavigate = (sourceId: string, kind: CrossGraphRelationKind) => {
    const result = navigateResearchCrossGraph(research, viewState, sourceId, kind);
    setLastNavigation(result);
    if (result.status === 'navigated') {
      updateViewState(result.nextViewState);
    }
    onSelectCrossGraphLink?.(result);
  };

  return (
    <div className="ltg-view ltg-view--research" data-testid="research-view">
      <div className="ltg-research__header">
        <span className="ltg-research__meta">Baseline: {research.baselineRef}</span>
      </div>
      {lastNavigation && (
        <div className="ltg-research__navigation" data-testid="research-navigation-result">
          {lastNavigation.status === 'navigated' && (
            <span>
              Navigated {lastNavigation.kind} to {lastNavigation.targetGraph}: {lastNavigation.focusIds.join(', ')}
            </span>
          )}
          {lastNavigation.status === 'folded' && (
            <span>
              {lastNavigation.kind}: {lastNavigation.code}
              {lastNavigation.adjudicator ? ` (adjudicator: ${lastNavigation.adjudicator})` : ''}
            </span>
          )}
          {lastNavigation.status === 'blocked' && (
            <span>
              {lastNavigation.code}: {lastNavigation.message}
            </span>
          )}
        </div>
      )}
      <div className="ltg-research__panels">
        {RESEARCH_GRAPH_KINDS.map((kind) => {
          const isOpen = viewState.openGraphs[kind];
          const entry = research.graphs[kind];
          const panelStatus = !isOpen ? 'closed' : entry.status;
          return (
            <section
              key={kind}
              className="ltg-research__panel"
              data-testid={`research-panel-${kind}`}
              data-status={panelStatus}
            >
              <div className="ltg-research__panel-header">
                <h3 className="ltg-research__panel-title">{GRAPH_LABELS[kind]}</h3>
                <button
                  type="button"
                  className="ltg-research__chip"
                  aria-expanded={isOpen}
                  data-testid={`research-toggle-${kind}`}
                  onClick={() => handleToggleGraph(kind)}
                >
                  {isOpen ? 'Close' : 'Open'}
                </button>
              </div>
              {!isOpen && (
                <p className="ltg-research__meta" data-testid={`research-closed-${kind}`}>
                  Closed by default
                </p>
              )}
              {isOpen && entry.status === 'closed' && (
                <p className="ltg-research__meta" data-testid={`research-pending-${kind}`}>
                  Closed by default — request projection to open
                </p>
              )}
              {isOpen && entry.status === 'blocked' && (
                <div className="ltg-research__blocked" data-testid={`research-blocked-${kind}`}>
                  <strong>{entry.code}</strong>: {entry.message}
                  {entry.missingPermission && (
                    <span className="ltg-research__meta"> Missing permission: {entry.missingPermission}</span>
                  )}
                  {entry.adjudicator && (
                    <span className="ltg-research__meta"> Adjudicator: {entry.adjudicator}</span>
                  )}
                </div>
              )}
              {isOpen && entry.status === 'open' && (
                <OpenGraphBody
                  entry={entry}
                  viewState={viewState}
                  onToggleNode={(nodeId) => updateViewState(toggleResearchFoldNode(viewState, nodeId))}
                  onToggleEdgeKind={(edgeKind) => updateViewState(toggleResearchFoldEdgeKind(viewState, edgeKind))}
                  onToggleSubgraph={(subgraph) => updateViewState(toggleResearchFoldSubgraph(viewState, subgraph))}
                  onNavigate={handleNavigate}
                />
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
