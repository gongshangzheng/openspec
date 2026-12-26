import { createHash } from 'node:crypto';

import {
  parseResearchSource,
  type ResearchEntityType,
  type ResearchOrgDocument,
  type ResearchRecord,
} from './org-entity-model.js';
import {
  validateReasoningGraph,
  type ReasoningDiagnostic,
  type ReasoningEvent,
  type ReasoningGraphResult,
} from './reasoning-records.js';

export const RESEARCH_EXPAND_DIMENSIONS = [
  'parents',
  'children',
  'basis',
  'verification',
  'linked',
  'invalidation',
  'tasks',
] as const;

export type ResearchExpandDimension = (typeof RESEARCH_EXPAND_DIMENSIONS)[number];

export const RESEARCH_QUERY_DIAGNOSTIC_CODES = [
  'research_disabled',
  'research_root_missing',
  'unknown_entity',
  'unknown_relation',
  'invalid_relation_target',
  'missing_type_keyword',
  'duplicate_type',
  'source_empty',
  'invalid_source',
  'source_unreachable',
  'review_missing',
  'judge_not_independent',
  'invalid_verdict',
  'verification_missing',
  'authorization_missing',
  'fsm_guard_failed',
  'linked_target_unresolved',
] as const;

export type ResearchQueryDiagnosticCode = (typeof RESEARCH_QUERY_DIAGNOSTIC_CODES)[number];

export interface ResearchQueryDiagnostic {
  readonly code: ResearchQueryDiagnosticCode;
  readonly entity_uuid?: string;
  readonly relation_uuid?: string;
  readonly missing?: string;
  readonly required_permission?: string;
  readonly adjudicator?: string;
  readonly next?: string;
}

export interface ResearchTaskProjection {
  readonly task_id: string;
  readonly entity_uuid: string;
  readonly state: string;
}

export interface ResearchLinkedSource {
  readonly entity_uuid: string;
  readonly text: string;
}

export interface ResearchLinkedTarget {
  readonly target: string;
  readonly kind: 'spec' | 'report';
  readonly readers: readonly string[];
  readonly valid: boolean;
}

export interface ResearchQuery {
  readonly domain_id: string;
  readonly entity_uuid?: string;
  readonly entity_type?: ResearchEntityType;
  readonly state?: string;
  readonly scope?: string;
  readonly version?: string;
  readonly expand?: readonly ResearchExpandDimension[];
}

export interface ResearchQueryInput {
  readonly documents: readonly ResearchOrgDocument[];
  readonly viewer_readers: readonly string[];
  readonly query: ResearchQuery;
  readonly events?: readonly ReasoningEvent[];
  readonly tasks?: readonly ResearchTaskProjection[];
  readonly linked_sources?: readonly ResearchLinkedSource[];
  readonly linked_targets?: readonly ResearchLinkedTarget[];
  readonly unreachable_sources?: readonly string[];
}

export interface ResearchValidityProjection {
  readonly status: 'valid' | 'invalid' | 'pending_review' | 'needs_reverification';
  readonly reasons: readonly string[];
}

export interface ResearchQueryEntity {
  readonly entity_uuid: string;
  readonly entity_type: ResearchEntityType;
  readonly domain_id: string;
  readonly state?: string;
  readonly scope: readonly string[];
  readonly version?: string;
  readonly source?: NonNullable<ReturnType<typeof parseResearchSource>>;
  readonly validity: ResearchValidityProjection;
}

export interface ResearchQueryRelation {
  readonly relation_uuid: string;
  readonly source_uuid: string;
  readonly target_uuid: string;
  readonly relation_kind: string;
  readonly target_type: ResearchEntityType;
}

export interface ResearchLinkedProjection {
  readonly source_uuid: string;
  readonly target: string;
  readonly target_kind: 'research' | 'spec' | 'report';
  readonly target_uuid?: string;
  readonly target_type?: ResearchEntityType;
  readonly valid: boolean;
}

export interface ResearchQueryExpansion {
  readonly dimension: ResearchExpandDimension;
  readonly entity_uuid: string;
  readonly relations: readonly ResearchQueryRelation[];
  readonly linked: readonly ResearchLinkedProjection[];
  readonly tasks: readonly ResearchTaskProjection[];
}

export interface ResearchQueryResult {
  readonly entities: readonly ResearchQueryEntity[];
  readonly expansions: readonly ResearchQueryExpansion[];
  readonly diagnostics: readonly ResearchQueryDiagnostic[];
}

interface QueryEntity {
  readonly record: ResearchRecord;
  readonly domainId: string;
  readonly domainVersion: string;
  readonly effectiveReaders: readonly string[];
  readonly authorized: boolean;
  readonly validity: ResearchValidityProjection;
}

interface QueryRelation {
  readonly relationUuid: string;
  readonly from: string;
  readonly to: string;
  readonly kind: string;
}

interface LinkedTargetRecord extends ResearchLinkedTarget {
  readonly targetKind: 'spec' | 'report';
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const EXPAND_DIMENSION_SET = new Set<string>(RESEARCH_EXPAND_DIMENSIONS);
const LINKED_SOURCE_REGEX =
  /\[\[(research|spec|report):([^\]|]+)\](?:\[([^\]]*)\])?\]/gu;
const QUERY_RELATION_KEYS: ReadonlySet<string> = new Set([
  'FROM',
  'ASSUMES',
  'BY',
  'REFUTES',
  'QUESTION',
  'HYP',
  'EXP',
  'ANSWER_FOR',
  'TARGET',
  'EVIDENCE',
  'REVIEW_OF',
  'PARENTS',
  'CHILDREN',
  'SUPERSEDED_BY',
]);

function isUuid(value: string): boolean {
  return UUID_REGEX.test(value.toLowerCase());
}

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function hasViewerAccess(readers: readonly string[], viewerReaders: readonly string[]): boolean {
  const viewer = new Set(viewerReaders);
  return readers.some((reader) => viewer.has(reader));
}

export function stableRelationUuid(source: string, kind: string, target: string): string {
  const digest = createHash('sha256').update(`${source}\0${kind}\0${target}`).digest();
  digest[6] = (digest[6]! & 0x0f) | 0x40;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = digest.toString('hex').slice(0, 32);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

function diagnostic(input: {
  code: ResearchQueryDiagnosticCode;
  entityUuid?: string;
  relationUuid?: string;
  missing?: string;
  requiredPermission?: string;
  adjudicator?: string;
  next?: string;
}): ResearchQueryDiagnostic {
  return {
    code: input.code,
    ...(input.entityUuid === undefined ? {} : { entity_uuid: input.entityUuid }),
    ...(input.relationUuid === undefined ? {} : { relation_uuid: input.relationUuid }),
    ...(input.missing === undefined ? {} : { missing: input.missing }),
    ...(input.requiredPermission === undefined ? {} : { required_permission: input.requiredPermission }),
    ...(input.adjudicator === undefined ? {} : { adjudicator: input.adjudicator }),
    ...(input.next === undefined ? {} : { next: input.next }),
  };
}

export function formatResearchQueryDiagnostic(entry: ResearchQueryDiagnostic): string {
  const fields = [
    entry.entity_uuid === undefined ? undefined : `entity_uuid=${entry.entity_uuid}`,
    entry.relation_uuid === undefined ? undefined : `relation_uuid=${entry.relation_uuid}`,
    entry.missing === undefined ? undefined : `missing=${entry.missing}`,
    entry.required_permission === undefined
      ? undefined
      : `required_permission=${entry.required_permission}`,
    entry.adjudicator === undefined ? undefined : `adjudicator=${entry.adjudicator}`,
    entry.next === undefined ? undefined : `next=${entry.next}`,
  ].filter((value): value is string => value !== undefined);
  return [entry.code, ...fields].join(' ');
}

function graphIssues(graph: ReasoningGraphResult): Map<string, ReasoningDiagnostic[]> {
  const issues = new Map<string, ReasoningDiagnostic[]>();
  for (const entry of graph.diagnostics) {
    if (entry.entityId === undefined) continue;
    const existing = issues.get(entry.entityId) ?? [];
    existing.push(entry);
    issues.set(entry.entityId, existing);
  }
  return issues;
}

function validityFor(
  record: ResearchRecord,
  graph: ReasoningGraphResult,
  issues: ReadonlyMap<string, readonly ReasoningDiagnostic[]>
): ResearchValidityProjection {
  const entityId = record.uuid.toLowerCase();
  const derived = graph.derivedStatuses.get(entityId);
  const entityIssues = issues.get(entityId) ?? [];
  if (entityIssues.length > 0) {
    return {
      status: 'invalid',
      reasons: entityIssues.map((entry) => entry.code),
    };
  }
  if (derived === undefined) {
    return { status: 'valid', reasons: [] };
  }
  return {
    status: derived.status,
    reasons: [...derived.reasons],
  };
}

function readRecordScopes(record: ResearchRecord): readonly string[] {
  return record.scope.length > 0 ? record.scope : [];
}

function queryRelation(
  from: string,
  kind: string,
  to: string,
  entities: ReadonlyMap<string, QueryEntity>
): ResearchQueryRelation | undefined {
  const target = entities.get(to);
  if (target === undefined) return undefined;
  return {
    relation_uuid: stableRelationUuid(from, kind, to),
    source_uuid: from,
    target_uuid: to,
    relation_kind: kind,
    target_type: target.record.type,
  };
}

function relationsFromRecord(record: ResearchRecord): QueryRelation[] {
  const relations: QueryRelation[] = [];
  const sourceId = record.uuid.toLowerCase();
  const addReference = (kind: string, raw: string): void => {
    const values = raw.split(',').map((value) => value.trim()).filter((value) => isUuid(value));
    for (const value of values) {
      const target = normalizeUuid(value);
      relations.push({
        relationUuid: stableRelationUuid(sourceId, kind, target),
        from: sourceId,
        to: target,
        kind,
      });
    }
  };

  for (const [key, value] of Object.entries(record.properties)) {
    if (!QUERY_RELATION_KEYS.has(key)) continue;
    if (value !== '' && (isUuid(value) || value.includes(','))) addReference(key, value);
  }
  return relations;
}

function buildRelations(
  entities: ReadonlyMap<string, QueryEntity>,
  graph: ReasoningGraphResult
): Map<string, QueryRelation[]> {
  const bySource = new Map<string, QueryRelation[]>();
  const append = (relation: QueryRelation): void => {
    const existing = bySource.get(relation.from) ?? [];
    existing.push(relation);
    bySource.set(relation.from, existing);
  };

  const seen = new Set<string>();
  for (const [entityId, entity] of entities) {
    for (const relation of relationsFromRecord(entity.record)) {
      const key = `${relation.from}\0${relation.kind}\0${relation.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      append(relation);
    }
  }
  for (const edge of graph.relations) {
    const key = `${edge.from}\0${edge.kind}\0${edge.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    append({
      relationUuid: stableRelationUuid(edge.from, edge.kind, edge.to),
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
    });
  }
  return bySource;
}

function relationKindsForDimension(dimension: ResearchExpandDimension): ReadonlySet<string> | undefined {
  if (dimension === 'basis') return new Set(['FROM', 'ASSUMES', 'QUESTION', 'HYP']);
  if (dimension === 'verification') return new Set(['BY', 'TARGET', 'EVIDENCE']);
  if (dimension === 'invalidation') return new Set(['REFUTES', 'SUPERSEDED_BY']);
  return undefined;
}

function parseLinkedTargets(
  source: ResearchLinkedSource
): Array<{ target: string; targetKind: 'research' | 'spec' | 'report' }> {
  const parsed: Array<{ target: string; targetKind: 'research' | 'spec' | 'report' }> = [];
  for (const match of source.text.matchAll(LINKED_SOURCE_REGEX)) {
    const targetKind = match[1] as 'research' | 'spec' | 'report';
    const target = match[2] ?? '';
    if (targetKind === 'research') {
      const parts = target.split(':');
      if (parts.length !== 2 || !isUuid(parts[0]!) || !isUuid(parts[1]!)) continue;
      parsed.push({ target: `research:${target.toLowerCase()}`, targetKind });
      continue;
    }
    if (target.length === 0) continue;
    parsed.push({ target: `${targetKind}:${target}`, targetKind });
  }
  return parsed;
}

function linkedEntity(
  domainId: string,
  entityUuid: string,
  viewerReaders: readonly string[],
  entities: ReadonlyMap<string, QueryEntity>
): QueryEntity | 'unauthorized' | undefined {
  const target = entities.get(normalizeUuid(entityUuid));
  if (target === undefined) return undefined;
  if (target.domainId !== normalizeUuid(domainId)) return undefined;
  if (!target.authorized || !hasViewerAccess(target.effectiveReaders, viewerReaders)) {
    return 'unauthorized';
  }
  return target;
}

function buildEntityIndex(
  input: ResearchQueryInput,
  graph: ReasoningGraphResult,
  issues: ReadonlyMap<string, readonly ReasoningDiagnostic[]>
): Map<string, QueryEntity> {
  const viewer = input.viewer_readers;
  const entities = new Map<string, QueryEntity>();
  for (const document of input.documents) {
    const domain = document.domain;
    if (domain === undefined) continue;
    for (const record of document.records) {
      const explicitReaders = record.properties.READERS === undefined ? undefined : record.readers;
      const effectiveReaders = explicitReaders ?? domain.domainReaders;
      const readersWithinDomain =
        explicitReaders === undefined ||
        explicitReaders.every((reader) => domain.domainReaders.includes(reader));
      const entityId = normalizeUuid(record.uuid);
      entities.set(entityId, {
        record,
        domainId: normalizeUuid(domain.domainId),
        domainVersion: domain.domainVersion,
        effectiveReaders,
        authorized: readersWithinDomain && hasViewerAccess(effectiveReaders, viewer),
        validity: validityFor(record, graph, issues),
      });
    }
  }
  return entities;
}

function projectedEntity(
  entity: QueryEntity,
  entities: ReadonlyMap<string, QueryEntity>
): ResearchQueryEntity {
  const sourceValue = entity.record.properties.SOURCE;
  const visibleReasons = entity.validity.reasons.flatMap((reason) => {
    if (!reason.startsWith('refuted_by:')) return [reason];
    const refuterId = normalizeUuid(reason.slice('refuted_by:'.length));
    return entities.get(refuterId)?.authorized ? [`refuted_by:${refuterId}`] : [];
  });
  const validity: ResearchValidityProjection =
    entity.validity.status === 'needs_reverification' && visibleReasons.length === 0
      ? { status: 'valid', reasons: [] }
      : { status: entity.validity.status, reasons: visibleReasons };
  return {
    entity_uuid: entity.record.uuid.toLowerCase(),
    entity_type: entity.record.type,
    domain_id: entity.domainId,
    ...(entity.record.properties.STATE === undefined ? {} : { state: entity.record.properties.STATE }),
    scope: readRecordScopes(entity.record),
    ...(entity.record.properties.VERSION === undefined ? {} : { version: entity.record.properties.VERSION }),
    ...(sourceValue === undefined ? {} : { source: parseResearchSource(sourceValue) }),
    validity,
  };
}

function hiddenTargetDiagnostic(entityUuid: string): ResearchQueryDiagnostic {
  return diagnostic({
    code: 'unknown_entity',
    entityUuid,
  });
}

function expansionFor(
  dimension: ResearchExpandDimension,
  entity: QueryEntity,
  entities: ReadonlyMap<string, QueryEntity>,
  relationsBySource: ReadonlyMap<string, readonly QueryRelation[]>,
  graph: ReasoningGraphResult,
  input: ResearchQueryInput
): { expansion: ResearchQueryExpansion; diagnostics: ResearchQueryDiagnostic[] } {
  const entityId = entity.record.uuid;
  const diagnostics: ResearchQueryDiagnostic[] = [];
  const relations: ResearchQueryRelation[] = [];

  if (dimension !== 'linked' && dimension !== 'tasks') {
    const allowedKinds = relationKindsForDimension(dimension);
    const outgoing = relationsBySource.get(entityId) ?? [];
    const incoming = [...entities.values()]
      .flatMap((candidate) => relationsBySource.get(candidate.record.uuid) ?? [])
      .filter((relation) => relation.to === entityId);

    if (dimension === 'invalidation') {
      for (const [scope, state] of graph.obsWorldState) {
        if (!entity.record.scope.includes(scope)) continue;
        if (state.currentObsId === entityId) continue;
        const relation = queryRelation(state.currentObsId, 'SUPERSEDED_BY', entityId, entities);
        if (relation !== undefined) incoming.push({
          relationUuid: relation.relation_uuid,
          from: relation.source_uuid,
          to: relation.target_uuid,
          kind: 'SUPERSEDED_BY',
        });
      }
    }

    const verificationIncoming = dimension === 'verification'
      ? incoming.filter((relation) => relation.kind === 'TARGET')
      : [];
    const verificationEvidence = verificationIncoming.flatMap((relation) =>
      (relationsBySource.get(relation.from) ?? []).filter((entry) => entry.kind === 'EVIDENCE')
    );
    const selected = dimension === 'verification'
      ? [...verificationIncoming, ...verificationEvidence,
         ...outgoing.filter((relation) => relation.kind === 'BY')]
      : dimension === 'parents' || dimension === 'invalidation'
        ? incoming
        : outgoing;
    for (const relation of selected) {
      if (allowedKinds !== undefined && !allowedKinds.has(relation.kind)) continue;
      const source = entities.get(relation.from);
      const target = entities.get(relation.to);
      if (source === undefined || target === undefined) {
        diagnostics.push(diagnostic({
          code: 'invalid_relation_target',
          relationUuid: relation.relationUuid,
          next: 'validate the structured relation without editing its STATE',
        }));
        break;
      }
      if (!source.authorized || !target.authorized) {
        diagnostics.push(hiddenTargetDiagnostic(entityId));
        break;
      }
      const projected = queryRelation(relation.from, relation.kind, relation.to, entities);
      if (projected !== undefined) relations.push(projected);
    }
  }

  const tasks = dimension === 'tasks'
    ? (input.tasks ?? []).filter((task) => task.entity_uuid === entityId)
    : [];
  const linked: ResearchLinkedProjection[] = [];
  if (dimension === 'linked') {
    const linkedTargets = new Map<string, LinkedTargetRecord>();
    for (const target of input.linked_targets ?? []) {
      linkedTargets.set(target.target, { ...target, targetKind: target.kind });
    }

    for (const source of input.linked_sources ?? []) {
      if (source.entity_uuid !== entityId) continue;
      for (const parsed of parseLinkedTargets(source)) {
        if (parsed.targetKind === 'research') {
          const parts = parsed.target.split(':');
          const target = linkedEntity(
            parts[1] ?? '',
            parts[2] ?? '',
            input.viewer_readers,
            entities
          );
          if (target === undefined || target === 'unauthorized') {
            diagnostics.push(hiddenTargetDiagnostic(entityId));
            break;
          }
          linked.push({
            source_uuid: entityId,
            target: parsed.target,
            target_kind: 'research',
            target_uuid: target.record.uuid,
            target_type: target.record.type,
            valid: target.validity.status !== 'invalid',
          });
          continue;
        }

        const target = linkedTargets.get(parsed.target);
        if (target === undefined) {
          diagnostics.push(diagnostic({
            code: 'linked_target_unresolved',
            entityUuid: entityId,
            missing: parsed.target,
          }));
          break;
        }
        if (!hasViewerAccess(target.readers, input.viewer_readers)) {
          diagnostics.push(hiddenTargetDiagnostic(entityId));
          break;
        }
        linked.push({
          source_uuid: entityId,
          target: target.target,
          target_kind: target.targetKind,
          valid: target.valid,
        });
      }
    }
  }

  return {
    expansion: {
      dimension,
      entity_uuid: entityId,
      relations,
      linked,
      tasks,
    },
    diagnostics,
  };
}

export function queryResearchEntities(input: ResearchQueryInput): ResearchQueryResult {
  const diagnostics: ResearchQueryDiagnostic[] = [];
  const expand = input.query.expand ?? [];
  const unknownExpand = expand.find((dimension) => !EXPAND_DIMENSION_SET.has(dimension));
  if (unknownExpand !== undefined) {
    return {
      entities: [],
      expansions: [],
      diagnostics: [diagnostic({
        code: 'unknown_relation',
        missing: unknownExpand,
        next: 'use one of the finite Research expand dimensions',
      })],
    };
  }

  const graph = validateReasoningGraph(input.documents, input.events ?? []);
  const issues = graphIssues(graph);
  const entities = buildEntityIndex(input, graph, issues);
  const domainId = normalizeUuid(input.query.domain_id);
  const domainEntities = [...entities.values()].filter((entity) => entity.domainId === domainId);
  if (domainEntities.length === 0) {
    return {
      entities: [],
      expansions: [],
      diagnostics: [
        diagnostic({
          code: 'unknown_entity',
          ...(input.query.entity_uuid === undefined ? {} : { entityUuid: normalizeUuid(input.query.entity_uuid) }),
        }),
      ],
    };
  }

  const matches = domainEntities.filter((entity) => {
    if (!entity.authorized) return false;
    const entityUuid = entity.record.uuid.toLowerCase();
    if (input.query.entity_uuid !== undefined && entityUuid !== normalizeUuid(input.query.entity_uuid)) return false;
    if (input.query.entity_type !== undefined && entity.record.type !== input.query.entity_type) return false;
    if (input.query.state !== undefined && entity.record.properties.STATE !== input.query.state) return false;
    if (input.query.scope !== undefined && !entity.record.scope.includes(input.query.scope)) return false;
    if (input.query.version !== undefined && entity.record.properties.VERSION !== input.query.version) return false;
    return true;
  });

  if (matches.length === 0) {
    return {
      entities: [],
      expansions: [],
      diagnostics: [
        diagnostic({
          code: 'unknown_entity',
          ...(input.query.entity_uuid === undefined ? {} : { entityUuid: normalizeUuid(input.query.entity_uuid) }),
        }),
      ],
    };
  }

  const relationsBySource = buildRelations(entities, graph);
  const expansions: ResearchQueryExpansion[] = [];
  for (const entity of matches) {
    for (const dimension of expand) {
      const expanded = expansionFor(dimension, entity, entities, relationsBySource, graph, input);
      expansions.push(expanded.expansion);
      diagnostics.push(...expanded.diagnostics);
    }
  }

  for (const source of input.unreachable_sources ?? []) {
    for (const entity of matches) {
      if (entity.record.properties.SOURCE !== source) continue;
      const entityUuid = entity.record.uuid.toLowerCase();
      diagnostics.push(diagnostic({
        code: 'source_unreachable',
        entityUuid,
        missing: source,
        next: 'restore source access without mutating the record',
      }));
    }
  }

  diagnostics.push(...projectGraphDiagnostics(matches, issues));

  return {
    entities: matches.map((entity) => projectedEntity(entity, entities)),
    expansions,
    diagnostics,
  };
}

function projectGraphDiagnostics(
  matches: readonly QueryEntity[],
  issues: ReadonlyMap<string, readonly ReasoningDiagnostic[]>
): ResearchQueryDiagnostic[] {
  const diagnostics: ResearchQueryDiagnostic[] = [];
  for (const entity of matches) {
    const entityId = entity.record.uuid.toLowerCase();
    for (const issue of issues.get(entityId) ?? []) {
      if (!RESEARCH_QUERY_DIAGNOSTIC_CODES.includes(issue.code as ResearchQueryDiagnosticCode)) continue;
      diagnostics.push(diagnostic({
        code: issue.code as ResearchQueryDiagnosticCode,
        entityUuid: entityId,
        ...(issue.message.includes(':SOURCE:')
          ? { missing: issue.message.slice(issue.message.indexOf(':SOURCE:') + ':SOURCE:'.length).trim() }
          : {}),
        next:
          issue.code === 'review_missing'
            ? 'record an independent review JUDGMENT before using the relation'
            : issue.code === 'judge_not_independent'
              ? 'record a JUDGMENT whose JUDGE_ID differs from the target AUTHOR_ID'
              : issue.code === 'invalid_verdict'
                ? 'use one of the closed verdict values'
                : issue.code === 'invalid_relation_target'
                  ? 'replace the relation target with an allowed target type'
                  : issue.code === 'source_empty'
                    ? 'omit SOURCE or provide a repo or artifact source'
                    : issue.code === 'invalid_source'
                      ? 'use repo:<repo-name>:<path>@<commit> or artifact:<artifact-id>@<version>'
                      : undefined,
      }));
    }
  }
  return diagnostics;
}
