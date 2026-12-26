import type {
  ResearchDomainMetadata,
  ResearchEntityType,
  ResearchRecord,
} from './org-entity-model.js';
import type {
  AnomalyReviewStatus,
  DerivedRecordStatus,
  ReasoningGraphResult,
  ReasoningRelationEdge,
  ReasoningRelationKind,
} from './reasoning-records.js';
import type { ResearchEnablement } from './research-guidance.js';

export const RESEARCH_GRAPHS_SCHEMA_VERSION = 1 as const;

export const RESEARCH_GRAPH_KINDS = ['question', 'knowledge', 'execution'] as const;
export type ResearchGraphKind = (typeof RESEARCH_GRAPH_KINDS)[number];

export const CROSS_GRAPH_RELATION_KINDS = [
  'question_hyp',
  'conc_criterion',
  'exp_runtime',
  'judgment_evidence',
] as const;
export type CrossGraphRelationKind = (typeof CROSS_GRAPH_RELATION_KINDS)[number];

export const BODY_LINK_PROJECTION_KINDS: ReadonlySet<CrossGraphRelationKind> = new Set([
  'conc_criterion',
  'judgment_evidence',
]);

export const RUNTIME_NODE_GRAPH_CONTRACT_VERSION = 'runtime-node-graph-v1' as const;

export type GraphProjectionErrorCode =
  | 'authorization_missing'
  | 'baseline_missing'
  | 'worktree_missing'
  | 'contract_version_missing'
  | 'contract_version_mismatch'
  | 'engine_unavailable'
  | 'data_missing';

export interface GraphFoldState {
  readonly collapsedNodeIds: readonly string[];
  readonly collapsedEdgeKinds: readonly string[];
  readonly collapsedSubgraphs: readonly string[];
}

export interface WorktreeGraphViewState {
  readonly worktreeRoot: string;
  readonly baselineRef: string;
  readonly openGraphs: Readonly<Record<ResearchGraphKind, boolean>>;
  readonly foldState: GraphFoldState;
  readonly selectedEntityId?: string;
}

export interface GraphReaderContext {
  readonly readerId: string;
  readonly permissions: readonly string[];
  readonly authorizedDomains?: readonly string[];
  readonly adjudicator?: string;
}

export interface QuestionDagEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: 'parent' | 'child';
}

export interface BodyLinkProjection {
  readonly sourceId: string;
  readonly targetId: string;
  readonly kind: 'conc_criterion' | 'judgment_evidence';
  readonly scope: readonly string[];
  readonly version?: string;
  readonly authorizationRef: string;
  readonly authorized: boolean;
  readonly summary?: string;
}

export interface ExpRuntimeLink {
  readonly expId: string;
  readonly runtimeNodeId: string;
  readonly scope: readonly string[];
  readonly version?: string;
  readonly authorizationRef: string;
}

export interface RuntimeNodeView {
  readonly id: string;
  readonly state: string;
  readonly kind?: string;
  readonly runId?: string;
  readonly terminationReason?: string;
  readonly exitCode?: number;
}

export interface RuntimeEdgeView {
  readonly from: string;
  readonly to: string;
  readonly kind: string;
}

export interface RuntimeNodeGraphProjection {
  readonly contractVersion: string;
  readonly worktreeRoot: string;
  readonly baselineRef: string;
  readonly authorizationRef: string;
  readonly nodes: readonly RuntimeNodeView[];
  readonly edges: readonly RuntimeEdgeView[];
}

export interface WorktreeResearchBaseline {
  readonly worktreeRoot: string;
  readonly baselineRef: string;
  readonly domains: readonly ResearchDomainMetadata[];
  readonly referencedDomainIds: readonly string[];
  readonly graph: ReasoningGraphResult;
  readonly questionDagEdges?: readonly QuestionDagEdge[];
  readonly bodyLinks?: readonly BodyLinkProjection[];
  readonly expRuntimeLinks?: readonly ExpRuntimeLink[];
}

export interface ProjectedCrossGraphLink {
  readonly sourceId: string;
  readonly targetId: string;
  readonly kind: CrossGraphRelationKind;
  readonly scope: readonly string[];
  readonly version?: string;
  readonly authorizationRef: string;
  readonly displayOnly: boolean;
  readonly entersMachineClosure: boolean;
  readonly summary?: string;
}

// Unauthorized cross-graph links are deduplicated by (sourceId, kind) so hidden target count is never leaked.
export interface FoldedUnauthorizedEdge {
  readonly sourceId: string;
  readonly kind: CrossGraphRelationKind;
  readonly code: 'authorization_missing';
  readonly adjudicator?: string;
}

export interface ProjectedQuestionNode {
  readonly id: string;
  readonly kind: 'DOMAIN' | 'QUESTION';
  readonly title?: string;
  readonly scope: readonly string[];
  readonly collapsed: boolean;
}

export interface ProjectedKnowledgeNode {
  readonly id: string;
  readonly type: Exclude<ResearchEntityType, 'QUESTION'>;
  readonly title: string;
  readonly scope: readonly string[];
  readonly state?: string;
  readonly displayStatus: 'valid' | 'review_pending' | 'review_confirmed' | 'review_rejected' | 'needs_reverification';
  readonly collapsed: boolean;
}

export interface FoldDisplaySummary {
  readonly collapsedNodeIds: readonly string[];
  readonly collapsedEdgeKinds: readonly string[];
  readonly collapsedSubgraphs: readonly string[];
  readonly hiddenDisplayEdgeCount: number;
}

export interface ClosedGraphProjection {
  readonly status: 'closed';
  readonly graph: ResearchGraphKind;
  readonly reason: 'closed_by_default';
}

export interface BlockedGraphProjection {
  readonly status: 'blocked';
  readonly graph: ResearchGraphKind;
  readonly code: GraphProjectionErrorCode;
  readonly message: string;
  readonly missingPermission?: string;
  readonly adjudicator?: string;
}

export interface OpenQuestionGraphProjection {
  readonly status: 'open';
  readonly graph: 'question';
  readonly worktreeRoot: string;
  readonly baselineRef: string;
  readonly nodes: readonly ProjectedQuestionNode[];
  readonly edges: readonly QuestionDagEdge[];
  readonly crossGraphLinks: readonly ProjectedCrossGraphLink[];
  readonly foldedUnauthorized: readonly FoldedUnauthorizedEdge[];
  readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
  readonly fold: FoldDisplaySummary;
}

export interface OpenKnowledgeGraphProjection {
  readonly status: 'open';
  readonly graph: 'knowledge';
  readonly worktreeRoot: string;
  readonly baselineRef: string;
  readonly nodes: readonly ProjectedKnowledgeNode[];
  readonly edges: readonly ReasoningRelationEdge[];
  readonly crossGraphLinks: readonly ProjectedCrossGraphLink[];
  readonly foldedUnauthorized: readonly FoldedUnauthorizedEdge[];
  readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
  readonly fold: FoldDisplaySummary;
}

export interface OpenExecutionGraphProjection {
  readonly status: 'open';
  readonly graph: 'execution';
  readonly worktreeRoot: string;
  readonly baselineRef: string;
  readonly contractVersion: string;
  readonly nodes: readonly RuntimeNodeView[];
  readonly edges: readonly RuntimeEdgeView[];
  readonly crossGraphLinks: readonly ProjectedCrossGraphLink[];
  readonly foldedUnauthorized: readonly FoldedUnauthorizedEdge[];
  readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
  readonly fold: FoldDisplaySummary;
}

export type ResearchGraphProjection =
  | ClosedGraphProjection
  | BlockedGraphProjection
  | OpenQuestionGraphProjection
  | OpenKnowledgeGraphProjection
  | OpenExecutionGraphProjection;

export type CrossGraphNavigationResult =
  | {
      readonly status: 'navigated';
      readonly sourceId: string;
      readonly kind: CrossGraphRelationKind;
      readonly targetGraph: ResearchGraphKind | 'criterion_evidence';
      readonly focusIds: readonly string[];
      readonly links: readonly ProjectedCrossGraphLink[];
    }
  | {
      readonly status: 'folded';
      readonly sourceId: string;
      readonly kind: CrossGraphRelationKind;
      readonly code: 'authorization_missing';
      readonly adjudicator?: string;
    }
  | {
      readonly status: 'blocked';
      readonly code: GraphProjectionErrorCode;
      readonly message: string;
      readonly adjudicator?: string;
    };

function normalizeId(value: string): string {
  return value.toLowerCase();
}

export function createDefaultWorktreeGraphState(
  worktreeRoot: string,
  baselineRef: string
): WorktreeGraphViewState {
  return {
    worktreeRoot,
    baselineRef,
    openGraphs: { question: false, knowledge: false, execution: false },
    foldState: {
      collapsedNodeIds: [],
      collapsedEdgeKinds: [],
      collapsedSubgraphs: [],
    },
  };
}

export function setGraphOpen(
  state: WorktreeGraphViewState,
  graph: ResearchGraphKind,
  open: boolean
): WorktreeGraphViewState {
  return {
    ...state,
    openGraphs: { ...state.openGraphs, [graph]: open },
  };
}

function toggleEntry(list: readonly string[], value: string): readonly string[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

export function toggleFoldNode(
  state: WorktreeGraphViewState,
  nodeId: string
): WorktreeGraphViewState {
  return {
    ...state,
    foldState: {
      ...state.foldState,
      collapsedNodeIds: toggleEntry(state.foldState.collapsedNodeIds, normalizeId(nodeId)),
    },
  };
}

export function toggleFoldEdgeKind(
  state: WorktreeGraphViewState,
  edgeKind: string
): WorktreeGraphViewState {
  return {
    ...state,
    foldState: {
      ...state.foldState,
      collapsedEdgeKinds: toggleEntry(state.foldState.collapsedEdgeKinds, edgeKind),
    },
  };
}

export function toggleFoldSubgraph(
  state: WorktreeGraphViewState,
  subgraphId: string
): WorktreeGraphViewState {
  return {
    ...state,
    foldState: {
      ...state.foldState,
      collapsedSubgraphs: toggleEntry(state.foldState.collapsedSubgraphs, subgraphId),
    },
  };
}

function hasPermission(reader: GraphReaderContext, permission: string): boolean {
  return reader.permissions.includes(permission);
}

function canReadDomain(
  reader: GraphReaderContext,
  domain: ResearchDomainMetadata | undefined,
  domainId: string
): boolean {
  if (!hasPermission(reader, 'research.read')) return false;
  if (reader.authorizedDomains && !reader.authorizedDomains.map(normalizeId).includes(normalizeId(domainId))) {
    return false;
  }
  if (!domain) return false;
  return domain.domainReaders.includes(reader.readerId);
}

function canReadRecord(
  reader: GraphReaderContext,
  record: ResearchRecord,
  domainMap: ReadonlyMap<string, ResearchDomainMetadata>
): boolean {
  if (!hasPermission(reader, 'research.read')) return false;
  if (!record.readers.includes(reader.readerId)) return false;
  const recordDomainId = record.properties.DOMAIN_ID;
  if (recordDomainId) {
    return canReadDomain(reader, domainMap.get(normalizeId(recordDomainId)), recordDomainId);
  }
  return true;
}

function checkBaselineAndDomainAccess(
  baseline: WorktreeResearchBaseline,
  reader: GraphReaderContext,
  graph: ResearchGraphKind
): BlockedGraphProjection | undefined {
  if (!baseline.worktreeRoot.trim()) {
    return {
      status: 'blocked',
      graph,
      code: 'worktree_missing',
      message: 'worktree root is required before opening a research graph',
      adjudicator: reader.adjudicator,
    };
  }
  if (!baseline.baselineRef.trim()) {
    return {
      status: 'blocked',
      graph,
      code: 'baseline_missing',
      message: 'research baseline reference is required before opening a research graph',
      adjudicator: reader.adjudicator,
    };
  }
  if (!hasPermission(reader, 'research.read')) {
    return {
      status: 'blocked',
      graph,
      code: 'authorization_missing',
      message: `reader '${reader.readerId}' lacks research.read permission`,
      missingPermission: 'research.read',
      adjudicator: reader.adjudicator,
    };
  }
  const domainMap = new Map(baseline.domains.map((domain) => [normalizeId(domain.domainId), domain]));
  for (const domainId of baseline.referencedDomainIds) {
    const domain = domainMap.get(normalizeId(domainId));
    if (!canReadDomain(reader, domain, domainId)) {
      return {
        status: 'blocked',
        graph,
        code: 'authorization_missing',
        message: `reader '${reader.readerId}' is not authorized to read referenced domain '${domainId}'`,
        missingPermission: 'research.read',
        adjudicator: reader.adjudicator,
      };
    }
  }
  return undefined;
}

function deriveKnowledgeDisplayStatus(
  record: ResearchRecord,
  anomalyReviews: ReadonlyMap<string, AnomalyReviewStatus>,
  derivedStatuses: ReadonlyMap<string, DerivedRecordStatus>
): ProjectedKnowledgeNode['displayStatus'] {
  const id = normalizeId(record.uuid);
  const derived = derivedStatuses.get(id);
  if (derived?.status === 'needs_reverification') return 'needs_reverification';
  const review = anomalyReviews.get(id);
  if (review === 'pending_review') return 'review_pending';
  if (review === 'review_confirmed') return 'review_confirmed';
  if (review === 'review_rejected') return 'review_rejected';
  return 'valid';
}

function recordUnauthorizedFold(
  foldedMap: Map<string, FoldedUnauthorizedEdge>,
  sourceId: string,
  kind: CrossGraphRelationKind,
  adjudicator?: string
): void {
  const key = `${normalizeId(sourceId)}::${kind}`;
  if (foldedMap.has(key)) return;
  foldedMap.set(key, {
    sourceId: normalizeId(sourceId),
    kind,
    code: 'authorization_missing',
    adjudicator,
  });
}

function summarizeUnauthorizedCounts(
  folded: readonly FoldedUnauthorizedEdge[]
): Partial<Record<CrossGraphRelationKind, number>> {
  const counts: Partial<Record<CrossGraphRelationKind, number>> = {};
  for (const entry of folded) {
    counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
  }
  return counts;
}

function collectCrossGraphLinks(
  baseline: WorktreeResearchBaseline,
  reader: GraphReaderContext,
  domainMap: ReadonlyMap<string, ResearchDomainMetadata>,
  runtimeSnapshot?: RuntimeNodeGraphProjection
): {
  links: ProjectedCrossGraphLink[];
  folded: FoldedUnauthorizedEdge[];
  counts: Partial<Record<CrossGraphRelationKind, number>>;
} {
  const links: ProjectedCrossGraphLink[] = [];
  const foldedMap = new Map<string, FoldedUnauthorizedEdge>();
  const entities = baseline.graph.entities;
  const runtimeAuthorized =
    hasPermission(reader, 'runtime.graph.read') &&
    runtimeSnapshot !== undefined &&
    runtimeSnapshot.contractVersion === RUNTIME_NODE_GRAPH_CONTRACT_VERSION &&
    runtimeSnapshot.worktreeRoot === baseline.worktreeRoot &&
    runtimeSnapshot.baselineRef === baseline.baselineRef &&
    runtimeSnapshot.authorizationRef.trim().length > 0;
  const runtimeNodeIds = new Set(runtimeSnapshot?.nodes.map((node) => node.id) ?? []);

  for (const [id, record] of entities) {
    if (record.type !== 'HYP') continue;
    const questionId = record.properties.QUESTION ? normalizeId(record.properties.QUESTION) : undefined;
    if (!questionId) continue;
    const question = entities.get(questionId);
    if (!question || !canReadRecord(reader, question, domainMap)) continue;
    if (canReadRecord(reader, record, domainMap)) {
      links.push({
        sourceId: questionId,
        targetId: id,
        kind: 'question_hyp',
        scope: record.scope,
        authorizationRef: 'research.read',
        displayOnly: false,
        entersMachineClosure: false,
      });
    } else {
      recordUnauthorizedFold(foldedMap, questionId, 'question_hyp', reader.adjudicator);
    }
  }

  for (const link of baseline.bodyLinks ?? []) {
    const sourceId = normalizeId(link.sourceId);
    const source = entities.get(sourceId);
    if (!source || !canReadRecord(reader, source, domainMap)) continue;
    if (link.authorized) {
      links.push({
        sourceId,
        targetId: link.targetId,
        kind: link.kind,
        scope: link.scope,
        version: link.version,
        authorizationRef: link.authorizationRef,
        displayOnly: true,
        entersMachineClosure: false,
        summary: link.summary,
      });
    } else {
      recordUnauthorizedFold(foldedMap, sourceId, link.kind, reader.adjudicator);
    }
  }

  for (const link of baseline.expRuntimeLinks ?? []) {
    const expId = normalizeId(link.expId);
    const exp = entities.get(expId);
    if (!exp || !canReadRecord(reader, exp, domainMap)) continue;
    if (runtimeAuthorized && runtimeNodeIds.has(link.runtimeNodeId)) {
      links.push({
        sourceId: expId,
        targetId: link.runtimeNodeId,
        kind: 'exp_runtime',
        scope: link.scope,
        version: link.version,
        authorizationRef: link.authorizationRef,
        displayOnly: true,
        entersMachineClosure: false,
      });
    } else {
      recordUnauthorizedFold(foldedMap, expId, 'exp_runtime', reader.adjudicator);
    }
  }

  const folded = [...foldedMap.values()];
  return { links, folded, counts: summarizeUnauthorizedCounts(folded) };
}

function checkExecutionProjectionAccess(
  baseline: WorktreeResearchBaseline,
  reader: GraphReaderContext,
  runtimeSnapshot?: RuntimeNodeGraphProjection
): BlockedGraphProjection | undefined {
  if (!hasPermission(reader, 'runtime.graph.read')) {
    return {
      status: 'blocked',
      graph: 'execution',
      code: 'authorization_missing',
      message: `reader '${reader.readerId}' lacks runtime.graph.read permission`,
      missingPermission: 'runtime.graph.read',
      adjudicator: reader.adjudicator,
    };
  }
  if (!runtimeSnapshot) {
    return {
      status: 'blocked',
      graph: 'execution',
      code: 'engine_unavailable',
      message: 'Core runtime-node-graph projection is unavailable',
      adjudicator: reader.adjudicator,
    };
  }
  if (!runtimeSnapshot.contractVersion.trim()) {
    return {
      status: 'blocked',
      graph: 'execution',
      code: 'contract_version_missing',
      message: 'Core runtime-node-graph projection is missing contractVersion',
      adjudicator: reader.adjudicator,
    };
  }
  if (runtimeSnapshot.contractVersion !== RUNTIME_NODE_GRAPH_CONTRACT_VERSION) {
    return {
      status: 'blocked',
      graph: 'execution',
      code: 'contract_version_mismatch',
      message: `expected contractVersion '${RUNTIME_NODE_GRAPH_CONTRACT_VERSION}', got '${runtimeSnapshot.contractVersion}'`,
      adjudicator: reader.adjudicator,
    };
  }
  if (runtimeSnapshot.worktreeRoot !== baseline.worktreeRoot) {
    return {
      status: 'blocked',
      graph: 'execution',
      code: 'worktree_missing',
      message: 'Core runtime-node-graph projection worktreeRoot does not match local worktree',
      adjudicator: reader.adjudicator,
    };
  }
  if (runtimeSnapshot.baselineRef !== baseline.baselineRef) {
    return {
      status: 'blocked',
      graph: 'execution',
      code: 'baseline_missing',
      message: 'Core runtime-node-graph projection baselineRef does not match active research baseline',
      adjudicator: reader.adjudicator,
    };
  }
  if (!runtimeSnapshot.authorizationRef.trim()) {
    return {
      status: 'blocked',
      graph: 'execution',
      code: 'authorization_missing',
      message: 'Core runtime-node-graph projection is missing authorizationRef',
      missingPermission: 'runtime.graph.read',
      adjudicator: reader.adjudicator,
    };
  }
  return undefined;
}

export function openResearchGraph(
  baseline: WorktreeResearchBaseline,
  viewState: WorktreeGraphViewState,
  reader: GraphReaderContext,
  graph: ResearchGraphKind,
  runtimeSnapshot?: RuntimeNodeGraphProjection
): ResearchGraphProjection {
  if (!viewState.openGraphs[graph]) {
    return { status: 'closed', graph, reason: 'closed_by_default' };
  }

  const baseError = checkBaselineAndDomainAccess(baseline, reader, graph);
  if (baseError) return baseError;

  const domainMap = new Map(baseline.domains.map((domain) => [normalizeId(domain.domainId), domain]));
  const collapsedNodes = new Set(viewState.foldState.collapsedNodeIds.map(normalizeId));
  const collapsedEdgeKinds = new Set(viewState.foldState.collapsedEdgeKinds);
  const collapsedSubgraphs = new Set(viewState.foldState.collapsedSubgraphs);
  const { links, folded, counts } = collectCrossGraphLinks(baseline, reader, domainMap, runtimeSnapshot);

  if (graph === 'question') {
    const nodes: ProjectedQuestionNode[] = [];
    const visibleIds = new Set<string>();
    for (const domain of baseline.domains) {
      if (!canReadDomain(reader, domain, domain.domainId)) continue;
      const id = normalizeId(domain.domainId);
      visibleIds.add(id);
      nodes.push({
        id,
        kind: 'DOMAIN',
        scope: [domain.domainScope],
        collapsed: collapsedNodes.has(id) || collapsedSubgraphs.has(id) || collapsedSubgraphs.has(domain.domainScope),
      });
    }
    for (const [id, record] of baseline.graph.entities) {
      if (record.type !== 'QUESTION') continue;
      if (!canReadRecord(reader, record, domainMap)) continue;
      visibleIds.add(id);
      nodes.push({
        id,
        kind: 'QUESTION',
        title: record.title,
        scope: record.scope,
        collapsed:
          collapsedNodes.has(id) ||
          collapsedSubgraphs.has(id) ||
          record.scope.some((scope) => collapsedSubgraphs.has(scope)),
      });
    }
    const allEdges = (baseline.questionDagEdges ?? []).filter(
      (edge) => visibleIds.has(normalizeId(edge.from)) && visibleIds.has(normalizeId(edge.to))
    );
    const visibleEdges = allEdges.filter(
      (edge) => !collapsedNodes.has(normalizeId(edge.from)) && !collapsedEdgeKinds.has(edge.kind)
    );
    return {
      status: 'open',
      graph: 'question',
      worktreeRoot: baseline.worktreeRoot,
      baselineRef: baseline.baselineRef,
      nodes,
      edges: visibleEdges,
      crossGraphLinks: links.filter((link) => link.kind === 'question_hyp'),
      foldedUnauthorized: folded.filter((entry) => entry.kind === 'question_hyp'),
      unauthorizedCounts: summarizeUnauthorizedCounts(folded.filter((entry) => entry.kind === 'question_hyp')),
      fold: {
        collapsedNodeIds: viewState.foldState.collapsedNodeIds,
        collapsedEdgeKinds: viewState.foldState.collapsedEdgeKinds,
        collapsedSubgraphs: viewState.foldState.collapsedSubgraphs,
        hiddenDisplayEdgeCount: allEdges.length - visibleEdges.length,
      },
    };
  }

  if (graph === 'knowledge') {
    const nodes: ProjectedKnowledgeNode[] = [];
    const visibleIds = new Set<string>();
    for (const [id, record] of baseline.graph.entities) {
      if (record.type === 'QUESTION') continue;
      if (!canReadRecord(reader, record, domainMap)) continue;
      visibleIds.add(id);
      nodes.push({
        id,
        type: record.type,
        title: record.title,
        scope: record.scope,
        state: record.type === 'HYP' || record.type === 'EXP' ? record.properties.STATE : undefined,
        displayStatus: deriveKnowledgeDisplayStatus(
          record,
          baseline.graph.anomalyReviews,
          baseline.graph.derivedStatuses
        ),
        collapsed:
          collapsedNodes.has(id) ||
          collapsedSubgraphs.has(id) ||
          record.scope.some((scope) => collapsedSubgraphs.has(scope)),
      });
    }
    const allEdges: ReasoningRelationEdge[] = baseline.graph.relations.filter(
      (edge) => visibleIds.has(normalizeId(edge.from)) && visibleIds.has(normalizeId(edge.to))
    );
    const visibleEdges = allEdges.filter(
      (edge) =>
        !collapsedNodes.has(normalizeId(edge.from)) &&
        !collapsedEdgeKinds.has(edge.kind as ReasoningRelationKind)
    );
    return {
      status: 'open',
      graph: 'knowledge',
      worktreeRoot: baseline.worktreeRoot,
      baselineRef: baseline.baselineRef,
      nodes,
      edges: visibleEdges,
      crossGraphLinks: links,
      foldedUnauthorized: folded,
      unauthorizedCounts: counts,
      fold: {
        collapsedNodeIds: viewState.foldState.collapsedNodeIds,
        collapsedEdgeKinds: viewState.foldState.collapsedEdgeKinds,
        collapsedSubgraphs: viewState.foldState.collapsedSubgraphs,
        hiddenDisplayEdgeCount: allEdges.length - visibleEdges.length,
      },
    };
  }

  const execError = checkExecutionProjectionAccess(baseline, reader, runtimeSnapshot);
  if (execError) return execError;

  const snapshot = runtimeSnapshot!;
  const visibleEdges = snapshot.edges.filter(
    (edge) => !collapsedNodes.has(normalizeId(edge.from)) && !collapsedEdgeKinds.has(edge.kind)
  );
  return {
    status: 'open',
    graph: 'execution',
    worktreeRoot: baseline.worktreeRoot,
    baselineRef: baseline.baselineRef,
    contractVersion: snapshot.contractVersion,
    nodes: snapshot.nodes,
    edges: visibleEdges,
    crossGraphLinks: links.filter((link) => link.kind === 'exp_runtime'),
    foldedUnauthorized: folded.filter((entry) => entry.kind === 'exp_runtime'),
    unauthorizedCounts: summarizeUnauthorizedCounts(folded.filter((entry) => entry.kind === 'exp_runtime')),
    fold: {
      collapsedNodeIds: viewState.foldState.collapsedNodeIds,
      collapsedEdgeKinds: viewState.foldState.collapsedEdgeKinds,
      collapsedSubgraphs: viewState.foldState.collapsedSubgraphs,
      hiddenDisplayEdgeCount: snapshot.edges.length - visibleEdges.length,
    },
  };
}

export interface ResearchQuestionSnapshotNode {
  readonly id: string;
  readonly kind: 'DOMAIN' | 'QUESTION';
  readonly title?: string;
  readonly scope: readonly string[];
}

export interface ResearchKnowledgeSnapshotNode {
  readonly id: string;
  readonly type: Exclude<ResearchEntityType, 'QUESTION'>;
  readonly title: string;
  readonly scope: readonly string[];
  readonly state?: string;
  readonly displayStatus: ProjectedKnowledgeNode['displayStatus'];
}

export type ResearchGraphSnapshotEntry =
  | ClosedGraphProjection
  | BlockedGraphProjection
  | {
      readonly status: 'open';
      readonly graph: 'question';
      readonly nodes: readonly ResearchQuestionSnapshotNode[];
      readonly edges: readonly QuestionDagEdge[];
      readonly crossGraphLinks: readonly ProjectedCrossGraphLink[];
      readonly foldedUnauthorized: readonly FoldedUnauthorizedEdge[];
      readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
    }
  | {
      readonly status: 'open';
      readonly graph: 'knowledge';
      readonly nodes: readonly ResearchKnowledgeSnapshotNode[];
      readonly edges: readonly ReasoningRelationEdge[];
      readonly crossGraphLinks: readonly ProjectedCrossGraphLink[];
      readonly foldedUnauthorized: readonly FoldedUnauthorizedEdge[];
      readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
    }
  | {
      readonly status: 'open';
      readonly graph: 'execution';
      readonly contractVersion: string;
      readonly nodes: readonly RuntimeNodeView[];
      readonly edges: readonly RuntimeEdgeView[];
      readonly crossGraphLinks: readonly ProjectedCrossGraphLink[];
      readonly foldedUnauthorized: readonly FoldedUnauthorizedEdge[];
      readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
    };

export interface ResearchGraphsSnapshotPayload {
  readonly schemaVersion: typeof RESEARCH_GRAPHS_SCHEMA_VERSION;
  readonly worktreeRoot: string;
  readonly baselineRef: string;
  readonly graphs: Readonly<Record<ResearchGraphKind, ResearchGraphSnapshotEntry>>;
}

function toSnapshotEntry(projection: ResearchGraphProjection): ResearchGraphSnapshotEntry {
  if (projection.status !== 'open') return projection;
  if (projection.graph === 'question') {
    return {
      status: 'open',
      graph: 'question',
      nodes: projection.nodes.map(({ id, kind, title, scope }) => ({
        id,
        kind,
        ...(title === undefined ? {} : { title }),
        scope,
      })),
      edges: projection.edges,
      crossGraphLinks: projection.crossGraphLinks,
      foldedUnauthorized: projection.foldedUnauthorized,
      unauthorizedCounts: projection.unauthorizedCounts,
    };
  }
  if (projection.graph === 'knowledge') {
    return {
      status: 'open',
      graph: 'knowledge',
      nodes: projection.nodes.map(({ id, type, title, scope, state, displayStatus }) => ({
        id,
        type,
        title,
        scope,
        ...(state === undefined ? {} : { state }),
        displayStatus,
      })),
      edges: projection.edges,
      crossGraphLinks: projection.crossGraphLinks,
      foldedUnauthorized: projection.foldedUnauthorized,
      unauthorizedCounts: projection.unauthorizedCounts,
    };
  }
  return {
    status: 'open',
    graph: 'execution',
    contractVersion: projection.contractVersion,
    nodes: projection.nodes,
    edges: projection.edges,
    crossGraphLinks: projection.crossGraphLinks,
    foldedUnauthorized: projection.foldedUnauthorized,
    unauthorizedCounts: projection.unauthorizedCounts,
  };
}

/**
 * Projects authorized Research graphs into a layout-agnostic snapshot payload
 * suitable for `spec-viz`. Returns `undefined` when Research is disabled so
 * ordinary projects emit no Research data or UI clutter. View-layer fold flags
 * are stripped because folding belongs exclusively to viewer state.
 */
export function projectResearchGraphsPayload(input: {
  readonly enablement: ResearchEnablement;
  readonly baseline: WorktreeResearchBaseline;
  readonly viewState: WorktreeGraphViewState;
  readonly reader: GraphReaderContext;
  readonly runtimeSnapshot?: RuntimeNodeGraphProjection;
}): ResearchGraphsSnapshotPayload | undefined {
  if (!input.enablement.enabled) {
    return undefined;
  }
  const pureViewState: WorktreeGraphViewState = {
    worktreeRoot: input.viewState.worktreeRoot,
    baselineRef: input.viewState.baselineRef,
    openGraphs: input.viewState.openGraphs,
    foldState: {
      collapsedNodeIds: [],
      collapsedEdgeKinds: [],
      collapsedSubgraphs: [],
    },
  };
  return {
    schemaVersion: RESEARCH_GRAPHS_SCHEMA_VERSION,
    worktreeRoot: input.baseline.worktreeRoot,
    baselineRef: input.baseline.baselineRef,
    graphs: {
      question: toSnapshotEntry(
        openResearchGraph(input.baseline, pureViewState, input.reader, 'question', input.runtimeSnapshot)
      ),
      knowledge: toSnapshotEntry(
        openResearchGraph(input.baseline, pureViewState, input.reader, 'knowledge', input.runtimeSnapshot)
      ),
      execution: toSnapshotEntry(
        openResearchGraph(input.baseline, pureViewState, input.reader, 'execution', input.runtimeSnapshot)
      ),
    },
  };
}

export function navigateCrossGraph(
  baseline: WorktreeResearchBaseline,
  reader: GraphReaderContext,
  sourceId: string,
  kind: CrossGraphRelationKind,
  runtimeSnapshot?: RuntimeNodeGraphProjection
): CrossGraphNavigationResult {
  const baseError = checkBaselineAndDomainAccess(baseline, reader, 'knowledge');
  if (baseError) {
    return {
      status: 'blocked',
      code: baseError.code,
      message: baseError.message,
      adjudicator: baseError.adjudicator,
    };
  }

  const normalizedSource = normalizeId(sourceId);
  const domainMap = new Map(baseline.domains.map((domain) => [normalizeId(domain.domainId), domain]));
  const sourceRecord = baseline.graph.entities.get(normalizedSource);
  if (!sourceRecord || !canReadRecord(reader, sourceRecord, domainMap)) {
    return {
      status: 'blocked',
      code: 'authorization_missing',
      message: `source '${sourceId}' is missing or unauthorized`,
      adjudicator: reader.adjudicator,
    };
  }

  const { links, folded } = collectCrossGraphLinks(baseline, reader, domainMap, runtimeSnapshot);
  const matchedLinks = links.filter((link) => link.sourceId === normalizedSource && link.kind === kind);
  if (matchedLinks.length > 0) {
    const targetGraph: ResearchGraphKind | 'criterion_evidence' =
      kind === 'question_hyp'
        ? 'knowledge'
        : kind === 'exp_runtime'
          ? 'execution'
          : 'criterion_evidence';
    return {
      status: 'navigated',
      sourceId: normalizedSource,
      kind,
      targetGraph,
      focusIds: matchedLinks.map((link) => link.targetId),
      links: matchedLinks,
    };
  }

  const foldedEntry = folded.find((entry) => entry.sourceId === normalizedSource && entry.kind === kind);
  if (foldedEntry) {
    return {
      status: 'folded',
      sourceId: normalizedSource,
      kind,
      code: 'authorization_missing',
      adjudicator: foldedEntry.adjudicator,
    };
  }

  return {
    status: 'blocked',
    code: 'data_missing',
    message: `no cross-graph '${kind}' projection found for source '${sourceId}'`,
    adjudicator: reader.adjudicator,
  };
}
