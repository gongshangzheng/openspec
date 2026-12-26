import {
  type ResearchEntityType,
  type ResearchOrgDocument,
  type ResearchRecord,
} from './org-entity-model.js';
import {
  validateReasoningGraph,
  type ReasoningDiagnostic,
  type ReasoningDiagnosticCode,
  type ReasoningEvent,
  type ReasoningGraphResult,
  type ReasoningRelationKind,
} from './reasoning-records.js';
import {
  declaredResearchClosureRoots,
  evaluateResearchClosure,
  type ResearchClosureReasonCode,
} from './research-publication.js';

export type ReasoningDerivedStatusKind =
  | 'valid'
  | 'pending_review'
  | 'needs_reverification'
  | 'invalid';

export interface ReasoningDiagnosticsQuery {
  readonly entity_uuid?: string;
  readonly event_uuid?: string;
  readonly entity_type?: ResearchEntityType;
  readonly derived_status?: ReasoningDerivedStatusKind;
  readonly relation?: ReasoningRelationKind;
  readonly scope?: string;
}

export interface ReasoningDiagnosticsInput {
  readonly documents: readonly ResearchOrgDocument[];
  readonly events?: readonly ReasoningEvent[];
  readonly viewer_readers: readonly string[];
  readonly closure_root_uuids?: readonly string[];
  readonly query?: ReasoningDiagnosticsQuery;
}

export interface ReasoningQueryDiagnostic {
  readonly code: 'unknown_entity' | 'unknown_event';
  readonly entity_uuid?: string;
  readonly event_uuid?: string;
}

export interface ReasoningStructureDiagnostic {
  readonly code: ReasoningDiagnosticCode;
  readonly entity_uuid?: string;
  readonly event_uuid?: string;
  readonly path: readonly string[];
}

export interface ReasoningStructureStatus {
  readonly valid: boolean;
  readonly diagnostics: readonly ReasoningStructureDiagnostic[];
}

export interface ReasoningRelationReport {
  readonly relation_kind: ReasoningRelationKind;
  readonly source_uuid: string;
  readonly target_uuid: string;
}

export interface ReasoningEntityReport {
  readonly entity_uuid: string;
  readonly entity_type: ResearchEntityType;
  readonly scope: readonly string[];
  readonly state?: string;
  readonly observed_at?: string;
  readonly version?: string;
  readonly source?: string;
  readonly created_event_uuid?: string;
  readonly latest_event_uuid?: string;
  readonly latest_revision?: number;
  readonly derived_status: ReasoningDerivedStatusKind;
  readonly reasons: readonly string[];
  readonly related_uuids: readonly string[];
  readonly diagnostics: readonly ReasoningStructureDiagnostic[];
  readonly relations?: readonly ReasoningRelationReport[];
}

export interface ReasoningInvalidationReport {
  readonly entity_uuid: string;
  readonly derived_status: 'pending_review' | 'needs_reverification';
  readonly reasons: readonly string[];
  readonly paths: readonly (readonly string[])[];
}

export interface ReasoningScopeReport {
  readonly scope: string;
  readonly current_obs_uuid: string;
  readonly observed_at: string;
  readonly version?: string;
  readonly source?: string;
  readonly superseded_obs_uuids: readonly string[];
  readonly reverify_entity_uuids: readonly string[];
}

export interface ReasoningClosureReasonReport {
  readonly code: ResearchClosureReasonCode;
  readonly entity_uuid?: string;
  readonly path: readonly string[];
  readonly detail?: string;
}

export interface ReasoningClosureRootReport {
  readonly root_uuid: string;
  readonly closed: boolean;
  readonly reasons: readonly ReasoningClosureReasonReport[];
}

export interface ReasoningClosureStatus {
  readonly closed: boolean;
  readonly roots: readonly ReasoningClosureRootReport[];
  readonly reasons: readonly ReasoningClosureReasonReport[];
}

export interface ReasoningDiagnosticsResult {
  readonly structure: ReasoningStructureStatus;
  readonly closure: ReasoningClosureStatus;
  readonly invalidation: readonly ReasoningInvalidationReport[];
  readonly entities: readonly ReasoningEntityReport[];
  readonly scopes: readonly ReasoningScopeReport[];
  readonly diagnostics: readonly ReasoningQueryDiagnostic[];
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SCOPED_REVERIFY_REASON_REGEX = /^superseded_obs_in_scope:(.+)$/u;
const REFUTED_BY_REASON_REGEX = /^refuted_by:(.+)$/u;

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.toLowerCase());
}

function readVisibleEntities(
  documents: readonly ResearchOrgDocument[],
  viewerReaders: readonly string[]
): Map<string, ResearchRecord> {
  const viewer = new Set(viewerReaders);
  const visible = new Map<string, ResearchRecord>();
  const seen = new Set<string>();
  for (const document of documents) {
    const domain = document.domain;
    if (domain === undefined) continue;
    for (const record of document.records) {
      const id = normalizeUuid(record.uuid);
      if (seen.has(id)) continue;
      seen.add(id);
      const explicitReaders = record.properties.READERS === undefined ? undefined : record.readers;
      const effectiveReaders = explicitReaders ?? domain.domainReaders;
      const withinDomain =
        explicitReaders === undefined ||
        explicitReaders.every((reader) => domain.domainReaders.includes(reader));
      const readable = withinDomain && effectiveReaders.some((reader) => viewer.has(reader));
      if (readable) visible.set(id, record);
    }
  }
  return visible;
}

function readVisibleEvents(
  graph: ReasoningGraphResult,
  events: readonly ReasoningEvent[],
  visibleIds: ReadonlySet<string>
): Map<string, ReasoningEvent> {
  const acceptedById = new Map<string, ReasoningEvent>();
  for (const [entityId, entries] of graph.events) {
    if (!visibleIds.has(normalizeUuid(entityId))) continue;
    for (const entry of entries) {
      if (typeof entry.id === 'string' && isUuid(entry.id)) {
        acceptedById.set(normalizeUuid(entry.id), entry);
      }
    }
  }
  const flaggedIds = new Set<string>();
  for (const entry of graph.diagnostics) {
    if (typeof entry.entityId !== 'string' || typeof entry.eventId !== 'string') continue;
    if (!visibleIds.has(normalizeUuid(entry.entityId)) || !isUuid(entry.eventId)) continue;
    const id = normalizeUuid(entry.eventId);
    if (entry.code === 'state_mismatch' || !acceptedById.has(id)) {
      flaggedIds.add(id);
    }
    if (entry.code === 'duplicate_event_revision') {
      const revision = /duplicate event revision (\d+) for entity/u.exec(entry.message)?.[1];
      if (revision !== undefined) {
        const duplicatedRevision = Number.parseInt(revision, 10);
        for (const [acceptedId, acceptedEvent] of acceptedById) {
          if (
            normalizeUuid(acceptedEvent.entityId) === normalizeUuid(entry.entityId) &&
            acceptedEvent.revision === duplicatedRevision
          ) {
            flaggedIds.add(acceptedId);
          }
        }
      }
    }
  }
  const visible = new Map<string, ReasoningEvent>();
  for (const event of events) {
    if (typeof event?.id !== 'string' || !isUuid(event.id)) continue;
    if (typeof event.entityId !== 'string' || !visibleIds.has(normalizeUuid(event.entityId))) {
      continue;
    }
    const id = normalizeUuid(event.id);
    const accepted = acceptedById.get(id);
    if (accepted === undefined || flaggedIds.has(id)) continue;
    visible.set(id, accepted);
  }
  return visible;
}

function visibleGraphDiagnostics(
  graph: ReasoningGraphResult,
  visibleIds: ReadonlySet<string>,
  visibleEvents: ReadonlyMap<string, ReasoningEvent>
): ReasoningDiagnostic[] {
  const diagnostics: ReasoningDiagnostic[] = [];
  for (const entry of graph.diagnostics) {
    if (typeof entry.entityId !== 'string') continue;
    const entityId = normalizeUuid(entry.entityId);
    if (!visibleIds.has(entityId)) continue;
    if (hiddenTarget(entry.message, graph, visibleIds)) continue;
    if (entry.eventId !== undefined) {
      if (typeof entry.eventId !== 'string' || !isUuid(entry.eventId)) continue;
      if (!visibleEvents.has(normalizeUuid(entry.eventId))) continue;
    }
    if (
      entry.code === 'cycle_detected' &&
      (entry.path ?? []).some((id) => !visibleIds.has(normalizeUuid(id)))
    ) {
      continue;
    }
    diagnostics.push({
      code: entry.code,
      message: entry.code,
      entityId,
      ...(entry.eventId === undefined ? {} : { eventId: normalizeUuid(entry.eventId) }),
      path: (entry.path ?? []).map(normalizeUuid).filter((id) => visibleIds.has(id)),
    });
  }
  return diagnostics;
}

function projectStructure(
  graph: ReasoningGraphResult
): ReasoningStructureStatus {
  const diagnostics: ReasoningStructureDiagnostic[] = graph.diagnostics.map((entry) => ({
    code: entry.code,
    ...(entry.entityId === undefined ? {} : { entity_uuid: entry.entityId }),
    ...(entry.eventId === undefined ? {} : { event_uuid: entry.eventId }),
    path: entry.path ?? [],
  }));
  return { valid: diagnostics.length === 0, diagnostics };
}

function derivedFor(
  graph: ReasoningGraphResult,
  entityId: string,
  visibleIds: ReadonlySet<string>
): DerivedStatusProjection {
  const derived = graph.derivedStatuses.get(entityId);
  if (derived?.status === 'needs_reverification') {
    const reasons: string[] = [];
    for (const reason of derived.reasons) {
      const scopeMatch = SCOPED_REVERIFY_REASON_REGEX.exec(reason);
      if (scopeMatch !== null) {
        const scope = scopeMatch[1]!;
        const current = graph.obsWorldState.get(scope)?.currentObsId;
        if (current !== undefined && visibleIds.has(normalizeUuid(current))) {
          reasons.push(`superseded_obs_in_scope:${scope}`);
        }
        continue;
      }
      const refutedMatch = REFUTED_BY_REASON_REGEX.exec(reason);
      if (refutedMatch !== null && visibleIds.has(normalizeUuid(refutedMatch[1]!))) {
        reasons.push(`refuted_by:${normalizeUuid(refutedMatch[1]!)}`);
      }
    }
    if (reasons.length > 0) {
      return {
        status: 'needs_reverification',
        reasons,
        related: derived.relatedIds.map(normalizeUuid).filter((id) => visibleIds.has(id)),
      };
    }
    return { status: 'valid', reasons: [], related: [] };
  }
  if (derived?.status === 'pending_review') {
    return { status: 'pending_review', reasons: [...derived.reasons], related: [] };
  }
  return { status: 'valid', reasons: [], related: [] };
}

interface DerivedStatusProjection {
  readonly status: ReasoningDerivedStatusKind;
  readonly reasons: readonly string[];
  readonly related: readonly string[];
}

function targetFromMessage(message: string): string | undefined {
  const match = /target '([^']+)'/u.exec(message);
  return match === null ? undefined : normalizeUuid(match[1]!);
}

function hiddenTarget(
  message: string,
  graph: ReasoningGraphResult,
  visibleIds: ReadonlySet<string>
): boolean {
  const target = targetFromMessage(message);
  if (target === undefined) return false;
  return graph.entities.has(target) && !visibleIds.has(target);
}

function structuralDiagnosticsFor(
  graph: ReasoningGraphResult,
  entityId: string
): ReasoningStructureDiagnostic[] {
  const diagnostics: ReasoningStructureDiagnostic[] = [];
  for (const entry of graph.diagnostics) {
    const inCycle =
      entry.code === 'cycle_detected' &&
      (entry.path ?? []).some((id) => normalizeUuid(id) === entityId);
    if (entry.entityId !== entityId && !inCycle) continue;
    diagnostics.push({
      code: entry.code,
      ...(entry.entityId === undefined ? {} : { entity_uuid: entry.entityId }),
      ...(entry.eventId === undefined ? {} : { event_uuid: entry.eventId }),
      path: entry.path ?? [],
    });
  }
  return diagnostics;
}

function projectDerivedStatus(
  graph: ReasoningGraphResult,
  entityId: string,
  visibleIds: ReadonlySet<string>
): DerivedStatusProjection & { readonly diagnostics: readonly ReasoningStructureDiagnostic[] } {
  const derived = derivedFor(graph, entityId, visibleIds);
  const diagnostics = structuralDiagnosticsFor(graph, entityId);
  const structuralReasons = diagnostics.map((entry) => `structural_${entry.code}`);
  if (derived.status === 'valid' && diagnostics.length > 0) {
    return { status: 'invalid', reasons: structuralReasons, related: [], diagnostics };
  }
  return {
    ...derived,
    reasons: [...derived.reasons, ...structuralReasons],
    diagnostics,
  };
}

function projectInvalidation(
  graph: ReasoningGraphResult,
  visibleIds: ReadonlySet<string>
): ReasoningInvalidationReport[] {
  const reports: ReasoningInvalidationReport[] = [];
  for (const [entityId, derived] of graph.derivedStatuses) {
    if (!visibleIds.has(entityId) || derived.status === 'valid') continue;
    const projection = projectDerivedStatus(graph, entityId, visibleIds);
    if (projection.status === 'valid' || projection.status === 'invalid') continue;
    const paths =
      projection.status === 'needs_reverification' && projection.related.length > 0
        ? projection.related.map((cause) => [cause, entityId])
        : [[entityId]];
    reports.push({
      entity_uuid: entityId,
      derived_status: projection.status,
      reasons: [...projection.reasons],
      paths,
    });
  }
  return reports;
}

function projectClosureRoot(
  graph: ReasoningGraphResult,
  visibleGraph: ReasoningGraphResult,
  rootId: string,
  visibleIds: ReadonlySet<string>
): ReasoningClosureRootReport {
  const root = evaluateResearchClosure({ graph, root_uuids: [rootId] }).roots[0];
  if (root === undefined) {
    return { root_uuid: rootId, closed: false, reasons: [{ code: 'missing_entity', path: [rootId] }] };
  }
  const reachedHidden = root.visited.some((id) => !visibleIds.has(normalizeUuid(id)));
  if (reachedHidden) {
    return {
      root_uuid: rootId,
      closed: false,
      reasons: [{ code: 'structural_invalid', path: [rootId] }],
    };
  }
  const visibleRoot = evaluateResearchClosure({ graph: visibleGraph, root_uuids: [rootId] }).roots[0];
  if (visibleRoot === undefined) {
    return { root_uuid: rootId, closed: false, reasons: [{ code: 'missing_entity', path: [rootId] }] };
  }
  return {
    root_uuid: normalizeUuid(visibleRoot.root_uuid),
    closed: visibleRoot.closed,
    reasons: visibleRoot.reasons,
  };
}

function projectClosure(
  graph: ReasoningGraphResult,
  visibleGraph: ReasoningGraphResult,
  input: ReasoningDiagnosticsInput,
  visibleIds: ReadonlySet<string>,
  diagnostics: ReasoningQueryDiagnostic[]
): ReasoningClosureStatus {
  const queried = input.query?.entity_uuid === undefined
    ? undefined
    : normalizeUuid(input.query.entity_uuid);
  const rootIds: string[] = [];
  let closed = true;
  if (input.closure_root_uuids !== undefined) {
    for (const root of new Set(input.closure_root_uuids.map(normalizeUuid))) {
      if (!visibleIds.has(root)) {
        diagnostics.push({ code: 'unknown_entity' });
        closed = false;
        continue;
      }
      rootIds.push(root);
    }
  } else if (queried !== undefined && visibleIds.has(queried)) {
    rootIds.push(queried);
  } else {
    const declared = declaredResearchClosureRoots(graph);
    for (const root of declared) {
      if (visibleIds.has(root)) rootIds.push(root);
    }
  }

  const roots: ReasoningClosureRootReport[] = [];
  for (const rootId of rootIds) {
    const root = projectClosureRoot(graph, visibleGraph, rootId, visibleIds);
    roots.push(root);
    if (!root.closed) closed = false;
  }
  const reasons: ReasoningClosureReasonReport[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    for (const reason of root.reasons) {
      const key = JSON.stringify(reason);
      if (seen.has(key)) continue;
      seen.add(key);
      reasons.push(reason);
    }
  }

  return { closed, roots, reasons };
}

function readReverifyScopes(entry: ReasoningInvalidationReport): string[] {
  return entry.reasons.flatMap((reason) => {
    const match = SCOPED_REVERIFY_REASON_REGEX.exec(reason);
    return match === null ? [] : [match[1]!];
  });
}

function projectScopes(
  graph: ReasoningGraphResult,
  input: ReasoningDiagnosticsInput,
  visibleIds: ReadonlySet<string>,
  invalidation: readonly ReasoningInvalidationReport[],
  diagnostics: ReasoningQueryDiagnostic[]
): ReasoningScopeReport[] {
  const reports: ReasoningScopeReport[] = [];
  const requestedScope = input.query?.scope;
  for (const [scope, state] of graph.obsWorldState) {
    if (requestedScope !== undefined && requestedScope !== scope) continue;
    const currentObsId = normalizeUuid(state.currentObsId);
    if (!visibleIds.has(currentObsId)) continue;
    const currentObs = graph.entities.get(currentObsId);
    reports.push({
      scope,
      current_obs_uuid: currentObsId,
      observed_at: state.currentObservedAt,
      ...(state.currentVersion === undefined ? {} : { version: state.currentVersion }),
      ...(currentObs?.properties.SOURCE === undefined ? {} : { source: currentObs.properties.SOURCE }),
      superseded_obs_uuids: state.supersededObsIds
        .map(normalizeUuid)
        .filter((id) => visibleIds.has(id)),
      reverify_entity_uuids: invalidation
        .filter((entry) => readReverifyScopes(entry).includes(scope))
        .map((entry) => entry.entity_uuid),
    });
  }
  if (requestedScope !== undefined && reports.length === 0) {
    diagnostics.push({ code: 'unknown_entity' });
  }
  return reports;
}

function incidentRelations(
  graph: ReasoningGraphResult,
  entityId: string,
  kind: ReasoningRelationKind,
  visibleIds: ReadonlySet<string>
): ReasoningRelationReport[] {
  const relations: ReasoningRelationReport[] = [];
  for (const edge of graph.relations) {
    if (edge.kind !== kind) continue;
    if (edge.from !== entityId && edge.to !== entityId) continue;
    const source = normalizeUuid(edge.from);
    const target = normalizeUuid(edge.to);
    if (!visibleIds.has(source) || !visibleIds.has(target)) continue;
    relations.push({ relation_kind: edge.kind, source_uuid: source, target_uuid: target });
  }
  return relations;
}

function hasIncidentRelation(
  graph: ReasoningGraphResult,
  entityId: string,
  kind: ReasoningRelationKind,
  visibleIds: ReadonlySet<string>
): boolean {
  return graph.relations.some(
    (edge) =>
      edge.kind === kind &&
      (edge.from === entityId || edge.to === entityId) &&
      visibleIds.has(normalizeUuid(edge.from)) &&
      visibleIds.has(normalizeUuid(edge.to))
  );
}

function createdEventId(events: readonly ReasoningEvent[]): string | undefined {
  const creation = events.find((event) => event.revision === 1);
  return creation === undefined ? undefined : normalizeUuid(creation.id);
}

function latestEvent(events: readonly ReasoningEvent[]): ReasoningEvent | undefined {
  return events.reduce<ReasoningEvent | undefined>(
    (latest, event) => (latest === undefined || event.revision > latest.revision ? event : latest),
    undefined
  );
}

function projectEntities(
  graph: ReasoningGraphResult,
  visibleGraph: ReasoningGraphResult,
  input: ReasoningDiagnosticsInput,
  visible: ReadonlyMap<string, ResearchRecord>,
  visibleIds: ReadonlySet<string>,
  visibleEvents: ReadonlyMap<string, ReasoningEvent>,
  diagnostics: ReasoningQueryDiagnostic[]
): ReasoningEntityReport[] {
  const query = input.query ?? {};
  const requestedEntity = query.entity_uuid === undefined ? undefined : normalizeUuid(query.entity_uuid);
  const requestedEvent = query.event_uuid === undefined ? undefined : normalizeUuid(query.event_uuid);

  if (requestedEntity !== undefined && !visibleIds.has(requestedEntity)) {
    diagnostics.push({ code: 'unknown_entity' });
    return [];
  }

  let eventEntityId: string | undefined;
  if (requestedEvent !== undefined) {
    const eventEntity = visibleEvents.get(requestedEvent);
    if (eventEntity === undefined) {
      diagnostics.push({ code: 'unknown_event' });
      return [];
    }
    eventEntityId = normalizeUuid(eventEntity.entityId);
  }

  const matches: string[] = [];
  for (const [entityId, record] of visible) {
    if (requestedEntity !== undefined && entityId !== requestedEntity) continue;
    if (eventEntityId !== undefined && entityId !== eventEntityId) continue;
    if (query.entity_type !== undefined && record.type !== query.entity_type) continue;
    if (query.derived_status !== undefined) {
      const status = projectDerivedStatus(visibleGraph, entityId, visibleIds).status;
      if (status !== query.derived_status) continue;
    }
    if (query.relation !== undefined && !hasIncidentRelation(graph, entityId, query.relation, visibleIds)) continue;
    matches.push(entityId);
  }

  if (matches.length === 0) {
    if (requestedEntity !== undefined) {
      diagnostics.push({ code: 'unknown_entity', entity_uuid: requestedEntity });
    }
    return [];
  }

  const reports: ReasoningEntityReport[] = [];
  for (const entityId of matches) {
    const record = visible.get(entityId)!;
    const events = visibleGraph.events.get(entityId) ?? [];
    const latest = latestEvent(events);
    const projection = projectDerivedStatus(visibleGraph, entityId, visibleIds);
    const relations = query.relation === undefined
      ? undefined
      : incidentRelations(graph, entityId, query.relation, visibleIds);
    reports.push({
      entity_uuid: entityId,
      entity_type: record.type,
      scope: [...record.scope],
      ...(record.properties.STATE === undefined ? {} : { state: record.properties.STATE }),
      ...(record.properties.OBSERVED_AT === undefined
        ? {}
        : { observed_at: record.properties.OBSERVED_AT }),
      ...(record.properties.VERSION === undefined
        ? {}
        : { version: record.properties.VERSION }),
      ...(record.properties.SOURCE === undefined
        ? {}
        : { source: record.properties.SOURCE }),
      ...(createdEventId(events) === undefined ? {} : { created_event_uuid: createdEventId(events) }),
      ...(latest === undefined
        ? {}
        : { latest_event_uuid: normalizeUuid(latest.id), latest_revision: latest.revision }),
      derived_status: projection.status,
      reasons: [...projection.reasons],
      related_uuids: [...projection.related],
      diagnostics: projection.diagnostics,
      ...(relations === undefined ? {} : { relations }),
    });
  }
  return reports;
}

function dedupeDiagnostics(entries: readonly ReasoningQueryDiagnostic[]): ReasoningQueryDiagnostic[] {
  const seen = new Set<string>();
  const result: ReasoningQueryDiagnostic[] = [];
  for (const entry of entries) {
    const key = `${entry.code}\0${entry.entity_uuid ?? ''}\0${entry.event_uuid ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}

export function queryReasoningDiagnostics(input: ReasoningDiagnosticsInput): ReasoningDiagnosticsResult {
  const graph = validateReasoningGraph(input.documents, input.events ?? []);
  const visible = readVisibleEntities(input.documents, input.viewer_readers);
  const visibleIds: ReadonlySet<string> = new Set(visible.keys());
  const visibleEvents = readVisibleEvents(graph, input.events ?? [], visibleIds);
  const visibleDocuments = input.documents.map((document) => ({
    ...document,
    records: document.records.filter(
      (record) => typeof record.uuid === 'string' && visibleIds.has(normalizeUuid(record.uuid))
    ),
  }));
  const visibleDerived = validateReasoningGraph(visibleDocuments, [...visibleEvents.values()]);
  const visibleDiagnostics = visibleGraphDiagnostics(graph, visibleIds, visibleEvents);
  const visibleGraph: ReasoningGraphResult = {
    valid: visibleDiagnostics.length === 0,
    diagnostics: visibleDiagnostics,
    entities: visibleDerived.entities,
    relations: visibleDerived.relations,
    events: visibleDerived.events,
    obsWorldState: visibleDerived.obsWorldState,
    anomalyReviews: visibleDerived.anomalyReviews,
    derivedStatuses: visibleDerived.derivedStatuses,
  };
  const diagnostics: ReasoningQueryDiagnostic[] = [];
  const structure = projectStructure(visibleGraph);
  const invalidation = projectInvalidation(visibleGraph, visibleIds);
  const closure = projectClosure(graph, visibleGraph, input, visibleIds, diagnostics);
  const scopes = projectScopes(visibleGraph, input, visibleIds, invalidation, diagnostics);
  const entities = projectEntities(
    graph,
    visibleGraph,
    input,
    visible,
    visibleIds,
    visibleEvents,
    diagnostics
  );
  return {
    structure,
    closure,
    invalidation,
    entities,
    scopes,
    diagnostics: dedupeDiagnostics(diagnostics),
  };
}

function formatPath(path: readonly string[]): string {
  return path.join('->');
}

export function formatReasoningDiagnostics(result: ReasoningDiagnosticsResult): string {
  const lines: string[] = [];
  lines.push(
    `structure valid=${result.structure.valid} diagnostics=${result.structure.diagnostics.length}`
  );
  for (const entry of result.structure.diagnostics) {
    lines.push(
      [
        `structural_diagnostic ${entry.code}`,
        entry.entity_uuid === undefined ? undefined : `entity_uuid=${entry.entity_uuid}`,
        entry.event_uuid === undefined ? undefined : `event_uuid=${entry.event_uuid}`,
        `path=${formatPath(entry.path)}`,
      ]
        .filter((value): value is string => value !== undefined)
        .join(' ')
    );
  }
  lines.push(
    `closure closed=${result.closure.closed} roots=${result.closure.roots.length} ` +
      `reasons=${result.closure.reasons.length}`
  );
  for (const root of result.closure.roots) {
    lines.push(`closure_root ${root.root_uuid} closed=${root.closed} reasons=${root.reasons.length}`);
  }
  for (const reason of result.closure.reasons) {
    lines.push(
      [
        `closure_reason ${reason.code}`,
        reason.entity_uuid === undefined ? undefined : `entity_uuid=${reason.entity_uuid}`,
        `path=${formatPath(reason.path)}`,
        reason.detail === undefined ? undefined : `detail=${reason.detail}`,
      ]
        .filter((value): value is string => value !== undefined)
        .join(' ')
    );
  }
  lines.push(`invalidation entries=${result.invalidation.length}`);
  for (const entry of result.invalidation) {
    lines.push(
      `invalidation ${entry.entity_uuid} derived=${entry.derived_status} ` +
        `reasons=${entry.reasons.join(',')} paths=${entry.paths.map(formatPath).join(';')}`
    );
  }
  for (const entry of result.entities) {
    lines.push(
      [
        `entity ${entry.entity_uuid}`,
        `type=${entry.entity_type}`,
        `derived=${entry.derived_status}`,
        `scope=${entry.scope.join(',')}`,
        entry.state === undefined ? undefined : `state=${entry.state}`,
        entry.observed_at === undefined ? undefined : `observed_at=${entry.observed_at}`,
        entry.version === undefined ? undefined : `version=${entry.version}`,
        entry.source === undefined ? undefined : `source=${entry.source}`,
        entry.created_event_uuid === undefined
          ? undefined
          : `created=${entry.created_event_uuid}`,
        entry.latest_event_uuid === undefined ? undefined : `latest=${entry.latest_event_uuid}`,
        entry.latest_revision === undefined ? undefined : `revision=${entry.latest_revision}`,
        `reasons=${entry.reasons.join(',')}`,
        entry.related_uuids.length === 0 ? undefined : `related=${entry.related_uuids.join(',')}`,
      ]
        .filter((value): value is string => value !== undefined)
        .join(' ')
    );
    for (const relation of entry.relations ?? []) {
      lines.push(
        `relation ${relation.relation_kind} ${relation.source_uuid} -> ${relation.target_uuid}`
      );
    }
  }
  for (const entry of result.scopes) {
    lines.push(
      [
        `scope ${entry.scope}`,
        `current_obs=${entry.current_obs_uuid}`,
        `observed_at=${entry.observed_at}`,
        entry.version === undefined ? undefined : `version=${entry.version}`,
        entry.source === undefined ? undefined : `source=${entry.source}`,
        `superseded=${entry.superseded_obs_uuids.join(',')}`,
        `reverify=${entry.reverify_entity_uuids.join(',')}`,
      ]
        .filter((value): value is string => value !== undefined)
        .join(' ')
    );
  }
  for (const entry of result.diagnostics) {
    lines.push(
      [
        `query ${entry.code}`,
        entry.entity_uuid === undefined ? undefined : `entity_uuid=${entry.entity_uuid}`,
        entry.event_uuid === undefined ? undefined : `event_uuid=${entry.event_uuid}`,
      ]
        .filter((value): value is string => value !== undefined)
        .join(' ')
    );
  }
  return lines.join('\n');
}
