import type { ValidationError, ValidationResult } from './validate.js';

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

export const STRUCTURAL_RESEARCH_EDGE_KINDS: ReadonlySet<string> = new Set([
  'FROM',
  'ASSUMES',
  'BY',
  'REFUTES',
]);

export const RESEARCH_PROJECTION_ERROR_CODES = [
  'authorization_missing',
  'baseline_missing',
  'worktree_missing',
  'contract_version_missing',
  'contract_version_mismatch',
  'engine_unavailable',
  'data_missing',
] as const;
export type ResearchProjectionErrorCode = (typeof RESEARCH_PROJECTION_ERROR_CODES)[number];

export type ResearchKnowledgeEntityType =
  | 'DEF'
  | 'AXIOM'
  | 'HYP'
  | 'EXP'
  | 'OBS'
  | 'LEMMA'
  | 'CONC'
  | 'JUDGMENT';

export type ResearchKnowledgeDisplayStatus =
  | 'valid'
  | 'review_pending'
  | 'review_confirmed'
  | 'review_rejected'
  | 'needs_reverification';

export interface ResearchQuestionNode {
  readonly id: string;
  readonly kind: 'DOMAIN' | 'QUESTION';
  readonly title?: string;
  readonly scope: readonly string[];
}

export interface ResearchQuestionEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: 'parent' | 'child';
}

export interface ResearchKnowledgeNode {
  readonly id: string;
  readonly type: ResearchKnowledgeEntityType;
  readonly title: string;
  readonly scope: readonly string[];
  readonly state?: string;
  readonly displayStatus: ResearchKnowledgeDisplayStatus;
}

export interface ResearchKnowledgeEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: 'FROM' | 'ASSUMES' | 'BY' | 'REFUTES';
}

export interface ResearchRuntimeNode {
  readonly id: string;
  readonly state: string;
  readonly kind?: string;
  readonly runId?: string;
  readonly terminationReason?: string;
  readonly exitCode?: number;
}

export interface ResearchRuntimeEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: string;
}

export interface ResearchCrossGraphLink {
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

export interface ResearchFoldedUnauthorizedEdge {
  readonly sourceId: string;
  readonly kind: CrossGraphRelationKind;
  readonly code: 'authorization_missing';
  readonly adjudicator?: string;
}

export interface ResearchClosedGraph {
  readonly status: 'closed';
  readonly graph: ResearchGraphKind;
  readonly reason: 'closed_by_default';
}

export interface ResearchBlockedGraph {
  readonly status: 'blocked';
  readonly graph: ResearchGraphKind;
  readonly code: ResearchProjectionErrorCode;
  readonly message: string;
  readonly missingPermission?: string;
  readonly adjudicator?: string;
}

export interface ResearchOpenQuestionGraph {
  readonly status: 'open';
  readonly graph: 'question';
  readonly nodes: readonly ResearchQuestionNode[];
  readonly edges: readonly ResearchQuestionEdge[];
  readonly crossGraphLinks: readonly ResearchCrossGraphLink[];
  readonly foldedUnauthorized: readonly ResearchFoldedUnauthorizedEdge[];
  readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
}

export interface ResearchOpenKnowledgeGraph {
  readonly status: 'open';
  readonly graph: 'knowledge';
  readonly nodes: readonly ResearchKnowledgeNode[];
  readonly edges: readonly ResearchKnowledgeEdge[];
  readonly crossGraphLinks: readonly ResearchCrossGraphLink[];
  readonly foldedUnauthorized: readonly ResearchFoldedUnauthorizedEdge[];
  readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
}

export interface ResearchOpenExecutionGraph {
  readonly status: 'open';
  readonly graph: 'execution';
  readonly contractVersion: string;
  readonly nodes: readonly ResearchRuntimeNode[];
  readonly edges: readonly ResearchRuntimeEdge[];
  readonly crossGraphLinks: readonly ResearchCrossGraphLink[];
  readonly foldedUnauthorized: readonly ResearchFoldedUnauthorizedEdge[];
  readonly unauthorizedCounts: Readonly<Partial<Record<CrossGraphRelationKind, number>>>;
}

export type ResearchGraphEntry =
  | ResearchClosedGraph
  | ResearchBlockedGraph
  | ResearchOpenQuestionGraph
  | ResearchOpenKnowledgeGraph
  | ResearchOpenExecutionGraph;

export interface ResearchGraphsPayload {
  readonly schemaVersion: typeof RESEARCH_GRAPHS_SCHEMA_VERSION;
  readonly worktreeRoot: string;
  readonly baselineRef: string;
  readonly graphs: Readonly<Record<ResearchGraphKind, ResearchGraphEntry>>;
}

export interface ResearchFoldState {
  readonly collapsedNodeIds: readonly string[];
  readonly collapsedEdgeKinds: readonly string[];
  readonly collapsedSubgraphs: readonly string[];
}

export interface ResearchGraphViewState {
  readonly openGraphs: Readonly<Record<ResearchGraphKind, boolean>>;
  readonly foldState: ResearchFoldState;
  readonly selectedEntityId?: string;
  readonly focusedNodeIds: readonly string[];
}

export type ResearchCrossGraphNavigationResult =
  | {
      readonly status: 'navigated';
      readonly sourceId: string;
      readonly kind: CrossGraphRelationKind;
      readonly targetGraph: ResearchGraphKind | 'criterion_evidence';
      readonly focusIds: readonly string[];
      readonly links: readonly ResearchCrossGraphLink[];
      readonly nextViewState: ResearchGraphViewState;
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
      readonly code: ResearchProjectionErrorCode;
      readonly message: string;
      readonly adjudicator?: string;
    };

export interface FoldedGraphView<TNode, TEdge> {
  readonly nodes: readonly (TNode & { readonly collapsed: boolean })[];
  readonly edges: readonly TEdge[];
  readonly hiddenDisplayEdgeCount: number;
}

const forbiddenSnapshotViewKeys = new Set([
  'collapsed',
  'collapsedNodes',
  'collapsedNodeIds',
  'collapsedEdgeKinds',
  'collapsedSubgraphs',
  'fold',
  'foldState',
  'openGraphs',
  'viewState',
  'selectedEntityId',
  'focusedNodeIds',
]);

const forbiddenNonOpenGraphKeys = new Set([
  'nodes',
  'edges',
  'crossGraphLinks',
  'foldedUnauthorized',
  'unauthorizedCounts',
]);

const forbiddenFoldedLeakKeys = new Set([
  'targetId',
  'targetIds',
  'targetCount',
  'count',
  'title',
  'body',
  'targets',
]);

const knowledgeEntityTypes = new Set<string>([
  'DEF',
  'AXIOM',
  'HYP',
  'EXP',
  'OBS',
  'LEMMA',
  'CONC',
  'JUDGMENT',
]);

const knowledgeDisplayStatuses = new Set<string>([
  'valid',
  'review_pending',
  'review_confirmed',
  'review_rejected',
  'needs_reverification',
]);

const crossGraphKindSet = new Set<string>(CROSS_GRAPH_RELATION_KINDS);
const errorCodeSet = new Set<string>(RESEARCH_PROJECTION_ERROR_CODES);

function normalizeId(value: string): string {
  return value.toLowerCase();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail<T>(error: ValidationError): ValidationResult<T> {
  return { ok: false, error };
}

function checkForbiddenKeys(
  record: Record<string, unknown>,
  forbidden: ReadonlySet<string>,
  path: string,
  code: ValidationError['code'],
  label: string
): ValidationError | undefined {
  for (const key of forbidden) {
    if (Object.hasOwn(record, key)) {
      return { code, path: `${path}.${key}`, message: `${label}: ${key}` };
    }
  }
  return undefined;
}

function checkNonEmptyString(
  record: Record<string, unknown>,
  key: string,
  path: string
): ValidationError | undefined {
  const value = record[key];
  if (value === undefined) {
    return { code: 'missing-field', path: `${path}.${key}`, message: `${key} is required` };
  }
  if (typeof value !== 'string' || value.length === 0) {
    return { code: 'invalid-type', path: `${path}.${key}`, message: `${key} must be a non-empty string` };
  }
  return undefined;
}

function checkOptionalString(
  record: Record<string, unknown>,
  key: string,
  path: string
): ValidationError | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    return { code: 'invalid-type', path: `${path}.${key}`, message: `${key} must be a string` };
  }
  return undefined;
}

function checkStringArray(
  record: Record<string, unknown>,
  key: string,
  path: string
): ValidationError | undefined {
  const value = record[key];
  if (!Array.isArray(value)) {
    return { code: 'invalid-type', path: `${path}.${key}`, message: `${key} must be an array` };
  }
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'string') {
      return { code: 'invalid-type', path: `${path}.${key}[${index}]`, message: `${key} entries must be strings` };
    }
  }
  return undefined;
}

function validateCrossGraphLinks(value: unknown, path: string): ValidationError | undefined {
  if (!Array.isArray(value)) {
    return { code: 'invalid-type', path, message: 'crossGraphLinks must be an array' };
  }
  for (const [index, item] of value.entries()) {
    const itemPath = `${path}[${index}]`;
    if (!isPlainObject(item)) {
      return { code: 'invalid-type', path: itemPath, message: 'cross-graph link must be an object' };
    }
    for (const key of ['sourceId', 'targetId', 'kind', 'authorizationRef'] as const) {
      const error = checkNonEmptyString(item, key, itemPath);
      if (error) return error;
    }
    const kind = item.kind as string;
    if (!crossGraphKindSet.has(kind)) {
      return { code: 'invalid-type', path: `${itemPath}.kind`, message: `unknown cross-graph link kind: ${kind}` };
    }
    const scopeError = checkStringArray(item, 'scope', itemPath);
    if (scopeError) return scopeError;
    if (typeof item.displayOnly !== 'boolean' || typeof item.entersMachineClosure !== 'boolean') {
      return { code: 'invalid-type', path: itemPath, message: 'displayOnly and entersMachineClosure must be booleans' };
    }
    if (BODY_LINK_PROJECTION_KINDS.has(kind as CrossGraphRelationKind)) {
      if (!item.displayOnly || item.entersMachineClosure) {
        return {
          code: 'invalid-type',
          path: itemPath,
          message: `body-link projection '${kind}' must be displayOnly and must not enter machine closure`,
        };
      }
    }
    for (const key of ['version', 'summary'] as const) {
      const error = checkOptionalString(item, key, itemPath);
      if (error) return error;
    }
  }
  return undefined;
}

function validateFoldedAndCounts(record: Record<string, unknown>, path: string): ValidationError | undefined {
  const foldedValue = record.foldedUnauthorized;
  if (!Array.isArray(foldedValue)) {
    return { code: 'invalid-type', path: `${path}.foldedUnauthorized`, message: 'foldedUnauthorized must be an array' };
  }
  const seenKeys = new Set<string>();
  const expectedCounts = new Map<string, number>();
  for (const [index, entry] of foldedValue.entries()) {
    const entryPath = `${path}.foldedUnauthorized[${index}]`;
    if (!isPlainObject(entry)) {
      return { code: 'invalid-type', path: entryPath, message: 'foldedUnauthorized entry must be an object' };
    }
    const leakError = checkForbiddenKeys(
      entry,
      forbiddenFoldedLeakKeys,
      entryPath,
      'invalid-type',
      'foldedUnauthorized entry must not leak hidden target details'
    );
    if (leakError) return leakError;
    const sourceError = checkNonEmptyString(entry, 'sourceId', entryPath);
    if (sourceError) return sourceError;
    const kindError = checkNonEmptyString(entry, 'kind', entryPath);
    if (kindError) return kindError;
    const kind = entry.kind as string;
    if (!crossGraphKindSet.has(kind)) {
      return { code: 'invalid-type', path: `${entryPath}.kind`, message: `unknown cross-graph link kind: ${kind}` };
    }
    if (entry.code !== 'authorization_missing') {
      return { code: 'invalid-type', path: `${entryPath}.code`, message: 'foldedUnauthorized code must be authorization_missing' };
    }
    const adjudicatorError = checkOptionalString(entry, 'adjudicator', entryPath);
    if (adjudicatorError) return adjudicatorError;
    const key = `${normalizeId(entry.sourceId as string)}::${kind}`;
    if (seenKeys.has(key)) {
      return { code: 'duplicate-id', path: entryPath, message: `duplicate foldedUnauthorized key: ${key}` };
    }
    seenKeys.add(key);
    expectedCounts.set(kind, (expectedCounts.get(kind) ?? 0) + 1);
  }

  const countsValue = record.unauthorizedCounts;
  if (!isPlainObject(countsValue)) {
    return { code: 'invalid-type', path: `${path}.unauthorizedCounts`, message: 'unauthorizedCounts must be an object' };
  }
  for (const [kind, count] of Object.entries(countsValue)) {
    if (!crossGraphKindSet.has(kind)) {
      return { code: 'invalid-type', path: `${path}.unauthorizedCounts.${kind}`, message: `unknown cross-graph link kind: ${kind}` };
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      return { code: 'invalid-type', path: `${path}.unauthorizedCounts.${kind}`, message: 'unauthorized count must be a non-negative integer' };
    }
    const expected = expectedCounts.get(kind) ?? 0;
    if (count !== expected) {
      return {
        code: 'invalid-type',
        path: `${path}.unauthorizedCounts.${kind}`,
        message: `unauthorizedCounts.${kind} (${count}) must match deduplicated source-side folded entries (${expected})`,
      };
    }
  }
  for (const [kind, expected] of expectedCounts) {
    if (!Object.hasOwn(countsValue, kind)) {
      return {
        code: 'missing-field',
        path: `${path}.unauthorizedCounts.${kind}`,
        message: `unauthorizedCounts.${kind} (${expected}) is required to match deduplicated source-side folded entries`,
      };
    }
  }
  return undefined;
}

function validateResearchGraphEntry(
  value: unknown,
  expectedGraph: ResearchGraphKind,
  path: string
): ValidationError | undefined {
  if (!isPlainObject(value)) {
    return { code: 'invalid-type', path, message: `${expectedGraph} graph entry must be an object` };
  }
  const viewKeyError = checkForbiddenKeys(
    value,
    forbiddenSnapshotViewKeys,
    path,
    'layout-field',
    'research snapshot must not contain view or fold state'
  );
  if (viewKeyError) return viewKeyError;
  if (value.graph !== expectedGraph) {
    return { code: 'invalid-type', path: `${path}.graph`, message: `expected graph '${expectedGraph}'` };
  }
  if (value.status === 'closed') {
    if (value.reason !== 'closed_by_default') {
      return { code: 'invalid-type', path: `${path}.reason`, message: 'closed graph reason must be closed_by_default' };
    }
    const closedKeyError = checkForbiddenKeys(
      value,
      forbiddenNonOpenGraphKeys,
      path,
      'invalid-type',
      'closed graph must not carry graph data'
    );
    if (closedKeyError) return closedKeyError;
    return undefined;
  }
  if (value.status === 'blocked') {
    const blockedKeyError = checkForbiddenKeys(
      value,
      forbiddenNonOpenGraphKeys,
      path,
      'invalid-type',
      'blocked graph must not carry partial graph data'
    );
    if (blockedKeyError) return blockedKeyError;
    const codeError = checkNonEmptyString(value, 'code', path);
    if (codeError) return codeError;
    if (!errorCodeSet.has(value.code as string)) {
      return { code: 'invalid-type', path: `${path}.code`, message: `unknown error code: ${String(value.code)}` };
    }
    const messageError = checkNonEmptyString(value, 'message', path);
    if (messageError) return messageError;
    for (const key of ['missingPermission', 'adjudicator'] as const) {
      const error = checkOptionalString(value, key, path);
      if (error) return error;
    }
    return undefined;
  }
  if (value.status !== 'open') {
    return { code: 'invalid-type', path: `${path}.status`, message: 'graph status must be closed, blocked, or open' };
  }
  if (!Array.isArray(value.nodes) || !Array.isArray(value.edges)) {
    return { code: 'invalid-type', path, message: 'open graph nodes and edges must be arrays' };
  }
  const nodeIds = new Set<string>();
  for (const [index, node] of value.nodes.entries()) {
    const nodePath = `${path}.nodes[${index}]`;
    if (!isPlainObject(node)) {
      return { code: 'invalid-type', path: nodePath, message: 'research node must be an object' };
    }
    const nodeViewKeyError = checkForbiddenKeys(
      node,
      forbiddenSnapshotViewKeys,
      nodePath,
      'layout-field',
      'research node must not contain view or fold state'
    );
    if (nodeViewKeyError) return nodeViewKeyError;
    const idError = checkNonEmptyString(node, 'id', nodePath);
    if (idError) return idError;
    const id = normalizeId(node.id as string);
    if (nodeIds.has(id)) {
      return { code: 'duplicate-id', path: `${nodePath}.id`, message: `duplicate research node id: ${id}` };
    }
    nodeIds.add(id);
    if (expectedGraph === 'question') {
      if (node.kind !== 'DOMAIN' && node.kind !== 'QUESTION') {
        return { code: 'invalid-type', path: `${nodePath}.kind`, message: 'question node kind must be DOMAIN or QUESTION' };
      }
      const titleError = checkOptionalString(node, 'title', nodePath);
      if (titleError) return titleError;
      const scopeError = checkStringArray(node, 'scope', nodePath);
      if (scopeError) return scopeError;
    } else if (expectedGraph === 'knowledge') {
      if (typeof node.type !== 'string' || !knowledgeEntityTypes.has(node.type)) {
        return { code: 'invalid-type', path: `${nodePath}.type`, message: `invalid knowledge entity type: ${String(node.type)}` };
      }
      const titleError = checkNonEmptyString(node, 'title', nodePath);
      if (titleError) return titleError;
      const scopeError = checkStringArray(node, 'scope', nodePath);
      if (scopeError) return scopeError;
      const stateError = checkOptionalString(node, 'state', nodePath);
      if (stateError) return stateError;
      if (typeof node.displayStatus !== 'string' || !knowledgeDisplayStatuses.has(node.displayStatus)) {
        return { code: 'invalid-type', path: `${nodePath}.displayStatus`, message: `invalid displayStatus: ${String(node.displayStatus)}` };
      }
    } else {
      const stateError = checkNonEmptyString(node, 'state', nodePath);
      if (stateError) return stateError;
      for (const key of ['kind', 'runId', 'terminationReason'] as const) {
        const error = checkOptionalString(node, key, nodePath);
        if (error) return error;
      }
      if (node.exitCode !== undefined && typeof node.exitCode !== 'number') {
        return { code: 'invalid-type', path: `${nodePath}.exitCode`, message: 'exitCode must be a number' };
      }
    }
  }
  if (expectedGraph === 'execution') {
    const versionError = checkNonEmptyString(value, 'contractVersion', path);
    if (versionError) return versionError;
  }
  for (const [index, edge] of value.edges.entries()) {
    const edgePath = `${path}.edges[${index}]`;
    if (!isPlainObject(edge)) {
      return { code: 'invalid-type', path: edgePath, message: 'research edge must be an object' };
    }
    const edgeViewKeyError = checkForbiddenKeys(
      edge,
      forbiddenSnapshotViewKeys,
      edgePath,
      'layout-field',
      'research edge must not contain view or fold state'
    );
    if (edgeViewKeyError) return edgeViewKeyError;
    for (const key of ['from', 'to', 'kind'] as const) {
      const error = checkNonEmptyString(edge, key, edgePath);
      if (error) return error;
    }
    for (const endpoint of ['from', 'to'] as const) {
      const target = edge[endpoint] as string;
      if (!nodeIds.has(normalizeId(target))) {
        return {
          code: 'dangling-reference',
          path: `${edgePath}.${endpoint}`,
          message: `edge references unknown node: ${target}`,
        };
      }
    }
    if (expectedGraph === 'question' && edge.kind !== 'parent' && edge.kind !== 'child') {
      return { code: 'invalid-type', path: `${edgePath}.kind`, message: 'question edge kind must be parent or child' };
    }
    if (expectedGraph === 'knowledge' && !STRUCTURAL_RESEARCH_EDGE_KINDS.has(edge.kind as string)) {
      return {
        code: 'invalid-type',
        path: `${edgePath}.kind`,
        message: `knowledge structural edge kind must be FROM, ASSUMES, BY, or REFUTES (got ${String(edge.kind)})`,
      };
    }
  }
  const crossLinkError = validateCrossGraphLinks(value.crossGraphLinks, `${path}.crossGraphLinks`);
  if (crossLinkError) return crossLinkError;
  return validateFoldedAndCounts(value, path);
}

export function validateResearchGraphsPayload(
  input: unknown,
  path = '$.research'
): ValidationResult<ResearchGraphsPayload> {
  if (!isPlainObject(input)) {
    return fail({ code: 'invalid-type', path, message: 'research payload must be an object' });
  }
  if (input.schemaVersion === undefined) {
    return fail({ code: 'missing-field', path: `${path}.schemaVersion`, message: 'schemaVersion is required' });
  }
  if (input.schemaVersion !== RESEARCH_GRAPHS_SCHEMA_VERSION) {
    return fail({
      code: 'unsupported-version',
      path: `${path}.schemaVersion`,
      message: `unsupported research schemaVersion: ${String(input.schemaVersion)}`,
    });
  }
  const rootViewKeyError = checkForbiddenKeys(
    input,
    forbiddenSnapshotViewKeys,
    path,
    'layout-field',
    'research snapshot must not contain view or fold state'
  );
  if (rootViewKeyError) return fail(rootViewKeyError);
  for (const key of ['worktreeRoot', 'baselineRef'] as const) {
    const error = checkNonEmptyString(input, key, path);
    if (error) return fail(error);
  }
  if (!isPlainObject(input.graphs)) {
    return fail({ code: 'invalid-type', path: `${path}.graphs`, message: 'graphs must be an object' });
  }
  for (const kind of RESEARCH_GRAPH_KINDS) {
    const entryError = validateResearchGraphEntry(input.graphs[kind], kind, `${path}.graphs.${kind}`);
    if (entryError) return fail(entryError);
  }
  return { ok: true, value: input as unknown as ResearchGraphsPayload };
}

export function createDefaultResearchViewState(): ResearchGraphViewState {
  return {
    openGraphs: { question: false, knowledge: false, execution: false },
    foldState: {
      collapsedNodeIds: [],
      collapsedEdgeKinds: [],
      collapsedSubgraphs: [],
    },
    focusedNodeIds: [],
  };
}

export function setResearchGraphOpen(
  state: ResearchGraphViewState,
  graph: ResearchGraphKind,
  open: boolean
): ResearchGraphViewState {
  return {
    ...state,
    openGraphs: { ...state.openGraphs, [graph]: open },
  };
}

function toggleListEntry(list: readonly string[], value: string): readonly string[] {
  return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
}

export function toggleResearchFoldNode(
  state: ResearchGraphViewState,
  nodeId: string
): ResearchGraphViewState {
  return {
    ...state,
    foldState: {
      ...state.foldState,
      collapsedNodeIds: toggleListEntry(state.foldState.collapsedNodeIds, normalizeId(nodeId)),
    },
  };
}

export function toggleResearchFoldEdgeKind(
  state: ResearchGraphViewState,
  edgeKind: string
): ResearchGraphViewState {
  return {
    ...state,
    foldState: {
      ...state.foldState,
      collapsedEdgeKinds: toggleListEntry(state.foldState.collapsedEdgeKinds, edgeKind),
    },
  };
}

export function toggleResearchFoldSubgraph(
  state: ResearchGraphViewState,
  subgraphId: string
): ResearchGraphViewState {
  return {
    ...state,
    foldState: {
      ...state.foldState,
      collapsedSubgraphs: toggleListEntry(state.foldState.collapsedSubgraphs, subgraphId),
    },
  };
}

export function applyResearchFold<
  TNode extends { readonly id: string; readonly scope?: readonly string[] },
  TEdge extends { readonly from: string; readonly kind: string },
>(
  nodes: readonly TNode[],
  edges: readonly TEdge[],
  foldState: ResearchFoldState
): FoldedGraphView<TNode, TEdge> {
  const collapsedNodes = new Set(foldState.collapsedNodeIds.map(normalizeId));
  const collapsedEdgeKinds = new Set(foldState.collapsedEdgeKinds);
  const collapsedSubgraphs = new Set(foldState.collapsedSubgraphs);
  const visibleEdges = edges.filter(
    (edge) => !collapsedNodes.has(normalizeId(edge.from)) && !collapsedEdgeKinds.has(edge.kind)
  );
  return {
    nodes: nodes.map((node) => {
      const normalized = normalizeId(node.id);
      const collapsed =
        collapsedNodes.has(normalized) ||
        collapsedSubgraphs.has(normalized) ||
        (node.scope?.some((scope) => collapsedSubgraphs.has(scope)) ?? false);
      return { ...node, collapsed };
    }),
    edges: visibleEdges,
    hiddenDisplayEdgeCount: edges.length - visibleEdges.length,
  };
}

export function navigateResearchCrossGraph(
  payload: ResearchGraphsPayload,
  viewState: ResearchGraphViewState,
  sourceId: string,
  kind: CrossGraphRelationKind
): ResearchCrossGraphNavigationResult {
  const normalizedSource = normalizeId(sourceId);
  const entries: ResearchGraphEntry[] = [
    payload.graphs.question,
    payload.graphs.knowledge,
    payload.graphs.execution,
  ];
  const matchedLinks: ResearchCrossGraphLink[] = [];
  let foldedMatch: ResearchFoldedUnauthorizedEdge | undefined;

  for (const entry of entries) {
    if (entry.status !== 'open') continue;
    for (const link of entry.crossGraphLinks) {
      if (normalizeId(link.sourceId) === normalizedSource && link.kind === kind) {
        if (!matchedLinks.some((existing) => existing.targetId === link.targetId && existing.sourceId === link.sourceId)) {
          matchedLinks.push(link);
        }
      }
    }
    if (!foldedMatch) {
      foldedMatch = entry.foldedUnauthorized.find(
        (item) => normalizeId(item.sourceId) === normalizedSource && item.kind === kind
      );
    }
  }

  if (matchedLinks.length > 0) {
    const targetGraph: ResearchGraphKind | 'criterion_evidence' =
      kind === 'question_hyp'
        ? 'knowledge'
        : kind === 'exp_runtime'
          ? 'execution'
          : 'criterion_evidence';
    const focusIds = matchedLinks.map((link) => link.targetId);
    const nextOpenGraphs =
      targetGraph === 'criterion_evidence'
        ? viewState.openGraphs
        : { ...viewState.openGraphs, [targetGraph]: true };
    return {
      status: 'navigated',
      sourceId: normalizedSource,
      kind,
      targetGraph,
      focusIds,
      links: matchedLinks,
      nextViewState: {
        ...viewState,
        openGraphs: nextOpenGraphs,
        selectedEntityId: normalizedSource,
        focusedNodeIds: focusIds,
      },
    };
  }

  if (foldedMatch) {
    return {
      status: 'folded',
      sourceId: normalizedSource,
      kind,
      code: 'authorization_missing',
      adjudicator: foldedMatch.adjudicator,
    };
  }

  return {
    status: 'blocked',
    code: 'data_missing',
    message: `no cross-graph '${kind}' projection found for source '${sourceId}'`,
  };
}

export type ViewerTabId = 'tasks' | 'fsm' | 'waves' | 'lanes' | 'research';

export interface ViewerTabDescriptor {
  readonly id: ViewerTabId;
  readonly label: string;
}

const ORDINARY_VIEWER_TABS: readonly ViewerTabDescriptor[] = [
  { id: 'tasks', label: 'Tasks' },
  { id: 'fsm', label: 'FSM' },
  { id: 'waves', label: 'Waves' },
  { id: 'lanes', label: 'Lanes' },
];

export function hasResearchGraphs(snapshot: { readonly research?: ResearchGraphsPayload }): boolean {
  return snapshot.research !== undefined;
}

export function resolveViewerTabs(
  snapshot: { readonly research?: ResearchGraphsPayload }
): readonly ViewerTabDescriptor[] {
  if (!hasResearchGraphs(snapshot)) {
    return ORDINARY_VIEWER_TABS;
  }
  return [...ORDINARY_VIEWER_TABS, { id: 'research', label: 'Research' }];
}
