import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Heading } from '../parsers/org-structure.js';
import { OrgDocument, readOrgPropertyDrawer } from '../parsers/org-structure.js';
import { parseOrgHeadlineTags } from '../org-task-dependencies.js';
import {
  parseResearchSource,
  RESEARCH_ENTITY_TYPE_SET,
  RESEARCH_TYP_TODO_DIRECTIVE,
  RESEARCH_TYP_TODO_VALUE,
  ResearchOrgParseError,
  type ResearchDomainMetadata,
  type ResearchEntityType,
  type ResearchOrgDocument,
  type ResearchRecord,
} from './org-entity-model.js';

export const REASONING_RELATION_KINDS = ['FROM', 'ASSUMES', 'BY', 'REFUTES'] as const;
export type ReasoningRelationKind = (typeof REASONING_RELATION_KINDS)[number];

export const REASONING_IMMUTABLE_TYPES: ReadonlySet<ResearchEntityType> = new Set([
  'QUESTION',
  'DEF',
  'AXIOM',
  'OBS',
  'LEMMA',
  'CONC',
  'JUDGMENT',
]);

export const REASONING_OBS_ATTRS = ['expected', 'anomaly'] as const;
export type ReasoningObsAttr = (typeof REASONING_OBS_ATTRS)[number];

export const REASONING_JUDGE_KINDS = ['ai', 'human', 'program'] as const;
export type ReasoningJudgeKind = (typeof REASONING_JUDGE_KINDS)[number];

export const REASONING_VERDICTS = [
  'support',
  'refute',
  'inconclusive',
  'review_confirmed',
  'review_rejected',
] as const;
export type ReasoningVerdict = (typeof REASONING_VERDICTS)[number];

export const REASONING_ANSWER_KINDS = ['accepted', 'partial', 'inconclusive'] as const;
export type ReasoningAnswerKind = (typeof REASONING_ANSWER_KINDS)[number];

export type ReasoningDiagnosticCode =
  | 'missing_typ_todo'
  | 'duplicate_typ_todo'
  | 'unknown_type_keyword'
  | 'native_task_keyword'
  | 'duplicate_type'
  | 'missing_property_drawer'
  | 'duplicate_property'
  | 'duplicate_state'
  | 'unknown_property'
  | 'missing_required_property'
  | 'invalid_uuid'
  | 'duplicate_entity_id'
  | 'duplicate_event_id'
  | 'invalid_list_value'
  | 'duplicate_relation_item'
  | 'source_empty'
  | 'invalid_source'
  | 'invalid_attr'
  | 'invalid_observed_at'
  | 'invalid_judge_kind'
  | 'invalid_verdict'
  | 'invalid_answer_kind'
  | 'missing_author_id'
  | 'judge_not_independent'
  | 'invalid_relation_source'
  | 'invalid_relation_target'
  | 'dangling_reference'
  | 'invalid_refutes_source'
  | 'review_missing'
  | 'missing_event_field'
  | 'invalid_event_revision'
  | 'duplicate_event_revision'
  | 'event_entity_not_found'
  | 'state_mismatch'
  | 'immutable_record_mutation'
  | 'cycle_detected'
  | 'domain_id_mismatch'
  | 'invalid_domain_metadata';

export interface ReasoningDiagnostic {
  code: ReasoningDiagnosticCode;
  message: string;
  sourcePath?: string;
  line?: number;
  entityId?: string;
  eventId?: string;
  path?: string[];
}

export class ReasoningValidationError extends ResearchOrgParseError {
  readonly code: ReasoningDiagnosticCode;
  readonly diagnostics: readonly ReasoningDiagnostic[];

  constructor(
    code: ReasoningDiagnosticCode,
    sourcePath: string,
    line: number,
    detail: string,
    diagnostics: readonly ReasoningDiagnostic[] = [{ code, message: detail, sourcePath, line }]
  ) {
    super(sourcePath, line, detail);
    this.name = 'ReasoningValidationError';
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

export interface ReasoningEvent {
  readonly id: string;
  readonly entityId: string;
  readonly revision: number;
  readonly event: string;
  readonly state?: string;
  readonly reason?: string;
  readonly evidence?: readonly string[];
  readonly sourcePath?: string;
  readonly line?: number;
}

export interface ReasoningEventInput {
  id?: string;
  entityId: string;
  revision?: number;
  event: string;
  state?: string;
  reason?: string;
  evidence?: readonly string[];
  sourcePath?: string;
  line?: number;
}

export interface ReasoningRelationEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: ReasoningRelationKind;
}

export interface ObsScopeState {
  readonly scope: string;
  readonly currentObsId: string;
  readonly currentObservedAt: string;
  readonly currentRevision: number;
  readonly currentVersion?: string;
  readonly orderedObsIds: readonly string[];
  readonly supersededObsIds: readonly string[];
}

export type AnomalyReviewStatus = 'pending_review' | 'review_confirmed' | 'review_rejected';

export interface DerivedRecordStatus {
  readonly status: 'valid' | 'pending_review' | 'needs_reverification';
  readonly reasons: readonly string[];
  readonly relatedIds: readonly string[];
}

export interface ReasoningGraphResult {
  readonly valid: boolean;
  readonly diagnostics: readonly ReasoningDiagnostic[];
  readonly entities: ReadonlyMap<string, ResearchRecord>;
  readonly relations: readonly ReasoningRelationEdge[];
  readonly events: ReadonlyMap<string, readonly ReasoningEvent[]>;
  readonly obsWorldState: ReadonlyMap<string, ObsScopeState>;
  readonly anomalyReviews: ReadonlyMap<string, AnomalyReviewStatus>;
  readonly derivedStatuses: ReadonlyMap<string, DerivedRecordStatus>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const POSITIVE_INT_REGEX = /^[1-9]\d*$/u;
const NATIVE_TASK_KEYWORD_SET: ReadonlySet<string> = new Set([
  'TODO',
  'DOING',
  'VERIFY',
  'WAITING',
  'DONE',
  'CANCELLED',
  'ABORTED',
]);

const RELATION_KEY_SET: ReadonlySet<string> = new Set(REASONING_RELATION_KINDS);
const OBS_ATTR_SET: ReadonlySet<string> = new Set(REASONING_OBS_ATTRS);
const JUDGE_KIND_SET: ReadonlySet<string> = new Set(REASONING_JUDGE_KINDS);
const VERDICT_SET: ReadonlySet<string> = new Set(REASONING_VERDICTS);
const REVIEW_VERDICT_SET: ReadonlySet<string> = new Set(['review_confirmed', 'review_rejected']);
const ANSWER_KIND_SET: ReadonlySet<string> = new Set(REASONING_ANSWER_KINDS);
const AUTHOR_REQUIRED_FOR_JUDGMENT_SET: ReadonlySet<ResearchEntityType> = new Set([
  'HYP',
  'EXP',
  'OBS',
  'CONC',
]);

export interface EntityFieldSpec {
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

// Keep AUTHOR_ID per-type so JUDGMENT rejects it as unknown_property per the org-entity-model spec.
export const ENTITY_FIELD_SPECS: Record<ResearchEntityType, EntityFieldSpec> = {
  QUESTION: {
    required: ['ID', 'SCOPE', 'DOMAIN_ID', 'QUESTION', 'METRIC_REF', 'STOP_CONDITION', 'VERSION'],
    optional: ['SOURCE', 'AUTHOR_ID', 'READERS'],
  },
  DEF: {
    required: ['ID', 'SCOPE'],
    optional: ['SOURCE', 'AUTHOR_ID', 'READERS'],
  },
  AXIOM: {
    required: ['ID', 'SCOPE'],
    optional: ['SOURCE', 'AUTHOR_ID', 'READERS'],
  },
  HYP: {
    required: ['ID', 'SCOPE', 'STATE', 'QUESTION'],
    optional: ['SOURCE', 'AUTHOR_ID', 'READERS', 'FROM', 'ASSUMES', 'BY', 'REFUTES'],
  },
  EXP: {
    required: ['ID', 'SCOPE', 'STATE', 'HYP'],
    optional: ['SOURCE', 'AUTHOR_ID', 'READERS', 'VARIABLE', 'FROM', 'ASSUMES'],
  },
  OBS: {
    required: ['ID', 'SCOPE', 'ATTR', 'OBSERVED_AT', 'SOURCE'],
    optional: ['AUTHOR_ID', 'READERS', 'EXP', 'VERSION', 'REFUTES'],
  },
  LEMMA: {
    required: ['ID', 'SCOPE'],
    optional: ['SOURCE', 'AUTHOR_ID', 'READERS', 'FROM', 'ASSUMES'],
  },
  CONC: {
    required: ['ID', 'SCOPE'],
    optional: ['SOURCE', 'AUTHOR_ID', 'READERS', 'HYP', 'FROM', 'ASSUMES', 'ANSWER_FOR', 'ANSWER_KIND'],
  },
  JUDGMENT: {
    required: ['ID', 'SCOPE', 'JUDGE_KIND', 'JUDGE_ID', 'TARGET'],
    optional: ['SOURCE', 'READERS', 'VERDICT', 'EVIDENCE', 'REVIEW_OF', 'VERSION'],
  },
};

export const ALLOWED_RELATION_SOURCES: Record<ReasoningRelationKind, ReadonlySet<ResearchEntityType>> = {
  FROM: new Set(['LEMMA', 'HYP', 'EXP', 'CONC']),
  ASSUMES: new Set(['LEMMA', 'HYP', 'EXP', 'CONC']),
  BY: new Set(['HYP']),
  REFUTES: new Set(['OBS', 'HYP']),
};

export const ALLOWED_RELATION_TARGETS: Record<ReasoningRelationKind, ReadonlySet<ResearchEntityType> | undefined> = {
  FROM: undefined,
  ASSUMES: new Set(['DEF', 'AXIOM']),
  BY: new Set(['EXP']),
  REFUTES: new Set(['HYP', 'AXIOM']),
};

const EVENT_REQUIRED_KEYS = ['ID', 'ENTITY', 'REVISION', 'EVENT'] as const;
const EVENT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  ...EVENT_REQUIRED_KEYS,
  'STATE',
  'REASON',
  'EVIDENCE',
]);

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function isIsoTimestamp(value: string): boolean {
  return ISO_TIMESTAMP_REGEX.test(value) && !Number.isNaN(Date.parse(value));
}

function parseStrictList(
  key: string,
  raw: string,
  sourcePath: string,
  line: number,
  entityId?: string
): { items: string[]; diagnostics: ReasoningDiagnostic[] } {
  const parts = raw.split(',');
  const trimmed = parts.map((item) => item.trim());
  if (trimmed.length === 0 || trimmed.some((item) => item.length === 0)) {
    return {
      items: [],
      diagnostics: [
        {
          code: 'invalid_list_value',
          message: `:${key}: must be a comma-separated list with no empty items`,
          sourcePath,
          line,
          entityId,
        },
      ],
    };
  }
  return { items: trimmed, diagnostics: [] };
}

function parseUuidList(
  key: string,
  raw: string,
  sourcePath: string,
  line: number,
  entityId?: string
): { items: string[]; diagnostics: ReasoningDiagnostic[] } {
  const parsed = parseStrictList(key, raw, sourcePath, line, entityId);
  if (parsed.diagnostics.length > 0) return parsed;
  const diagnostics: ReasoningDiagnostic[] = [];
  const seen = new Set<string>();
  const items: string[] = [];
  for (const item of parsed.items) {
    if (!UUID_REGEX.test(item)) {
      diagnostics.push({
        code: 'invalid_uuid',
        message: `:${key}: entry '${item}' is not a UUID`,
        sourcePath,
        line,
        entityId,
      });
      continue;
    }
    const normalized = normalizeUuid(item);
    if (seen.has(normalized)) {
      diagnostics.push({
        code: 'duplicate_relation_item',
        message: `duplicate UUID '${item}' in :${key}:`,
        sourcePath,
        line,
        entityId,
      });
      continue;
    }
    seen.add(normalized);
    items.push(normalized);
  }
  return { items, diagnostics };
}

function validateRecordShape(
  record: ResearchRecord,
  sourcePath: string,
  domainId: string | undefined
): ReasoningDiagnostic[] {
  const diagnostics: ReasoningDiagnostic[] = [];
  const spec = ENTITY_FIELD_SPECS[record.type];
  const allowed = new Set([...spec.required, ...spec.optional]);
  const entityId = record.properties.ID ? normalizeUuid(record.properties.ID) : undefined;

  for (const key of Object.keys(record.properties)) {
    if (allowed.has(key)) continue;
    const isDisallowedRelation = RELATION_KEY_SET.has(key);
    diagnostics.push({
      code: isDisallowedRelation ? 'invalid_relation_source' : 'unknown_property',
      message: isDisallowedRelation
        ? `relation :${key}: is not allowed on ${record.type} record '${entityId ?? record.title}'`
        : `unknown property :${key}: on ${record.type} record '${entityId ?? record.title}'`,
      sourcePath,
      line: record.line,
      entityId,
    });
  }

  for (const key of spec.required) {
    const hasKey = Object.prototype.hasOwnProperty.call(record.properties, key);
    const value = record.properties[key];
    if (!hasKey || value === '') {
      const code: ReasoningDiagnosticCode =
        key === 'SOURCE' && hasKey ? 'source_empty' : 'missing_required_property';
      diagnostics.push({
        code,
        message:
          code === 'source_empty'
            ? `:SOURCE: on ${record.type} record '${entityId ?? record.title}' must not be empty`
            : `missing required :${key}: on ${record.type} record '${entityId ?? record.title}'`,
        sourcePath,
        line: record.line,
        entityId,
      });
    }
  }

  const idValue = record.properties.ID;
  if (idValue !== undefined && idValue !== '' && !UUID_REGEX.test(idValue)) {
    diagnostics.push({
      code: 'invalid_uuid',
      message: `:ID: '${idValue}' on ${record.type} record is not a UUID`,
      sourcePath,
      line: record.line,
    });
  }

  if (record.properties.SCOPE !== undefined && record.properties.SCOPE !== '') {
    diagnostics.push(
      ...parseStrictList('SCOPE', record.properties.SCOPE, sourcePath, record.line, entityId).diagnostics
    );
  }
  if (record.properties.READERS !== undefined && record.properties.READERS !== '') {
    diagnostics.push(
      ...parseStrictList('READERS', record.properties.READERS, sourcePath, record.line, entityId).diagnostics
    );
  }

  const hasSource = Object.prototype.hasOwnProperty.call(record.properties, 'SOURCE');
  if (hasSource) {
    const sourceValue = record.properties.SOURCE;
    if (sourceValue === '') {
      if (record.type !== 'OBS') {
        diagnostics.push({
          code: 'source_empty',
          message: `:SOURCE: on ${record.type} record '${entityId ?? record.title}' must not be empty`,
          sourcePath,
          line: record.line,
          entityId,
        });
      }
    } else if (!parseResearchSource(sourceValue)) {
      diagnostics.push({
        code: 'invalid_source',
        message: `:SOURCE: '${sourceValue}' on ${record.type} record '${entityId ?? record.title}' must match repo:<repo-name>:<path>@<commit> or artifact:<artifact-id>@<version>`,
        sourcePath,
        line: record.line,
        entityId,
      });
    }
  }

  if (record.type === 'QUESTION') {
    const recordDomainId = record.properties.DOMAIN_ID;
    if (recordDomainId !== undefined && recordDomainId !== '') {
      if (!UUID_REGEX.test(recordDomainId)) {
        diagnostics.push({
          code: 'invalid_uuid',
          message: `:DOMAIN_ID: '${recordDomainId}' on QUESTION '${entityId ?? record.title}' is not a UUID`,
          sourcePath,
          line: record.line,
          entityId,
        });
      } else if (domainId === undefined) {
        diagnostics.push({
          code: 'domain_id_mismatch',
          message: `QUESTION record '${entityId ?? record.title}' requires file-level #+DOMAIN_ID: metadata`,
          sourcePath,
          line: record.line,
          entityId,
        });
      } else if (normalizeUuid(recordDomainId) !== normalizeUuid(domainId)) {
        diagnostics.push({
          code: 'domain_id_mismatch',
          message: `:DOMAIN_ID: '${recordDomainId}' on QUESTION '${entityId ?? record.title}' does not match file-level #+DOMAIN_ID: '${domainId}'`,
          sourcePath,
          line: record.line,
          entityId,
        });
      }
    }
  }

  if (record.type === 'OBS') {
    const attr = record.properties.ATTR;
    if (attr !== undefined && attr !== '' && !OBS_ATTR_SET.has(attr)) {
      diagnostics.push({
        code: 'invalid_attr',
        message: `:ATTR: '${attr}' on OBS '${entityId ?? record.title}' must be expected or anomaly`,
        sourcePath,
        line: record.line,
        entityId,
      });
    }
    const observedAt = record.properties.OBSERVED_AT;
    if (observedAt !== undefined && observedAt !== '' && !isIsoTimestamp(observedAt)) {
      diagnostics.push({
        code: 'invalid_observed_at',
        message: `:OBSERVED_AT: '${observedAt}' on OBS '${entityId ?? record.title}' must be an ISO-8601 timestamp with timezone`,
        sourcePath,
        line: record.line,
        entityId,
      });
    }
  }

  if (record.type === 'CONC' && record.properties.ANSWER_KIND !== undefined) {
    const answerKind = record.properties.ANSWER_KIND;
    if (!ANSWER_KIND_SET.has(answerKind)) {
      diagnostics.push({
        code: 'invalid_answer_kind',
        message: `:ANSWER_KIND: '${answerKind}' on CONC '${entityId ?? record.title}' must be accepted, partial or inconclusive`,
        sourcePath,
        line: record.line,
        entityId,
      });
    }
  }

  if (record.type === 'JUDGMENT') {
    const judgeKind = record.properties.JUDGE_KIND;
    if (judgeKind !== undefined && judgeKind !== '' && !JUDGE_KIND_SET.has(judgeKind)) {
      diagnostics.push({
        code: 'invalid_judge_kind',
        message: `:JUDGE_KIND: '${judgeKind}' on JUDGMENT '${entityId ?? record.title}' must be ai, human or program`,
        sourcePath,
        line: record.line,
        entityId,
      });
    }
    if (Object.prototype.hasOwnProperty.call(record.properties, 'VERDICT')) {
      const verdict = record.properties.VERDICT;
      if (!VERDICT_SET.has(verdict)) {
        diagnostics.push({
          code: 'invalid_verdict',
          message: `:VERDICT: '${verdict}' on JUDGMENT '${entityId ?? record.title}' must be one of ${REASONING_VERDICTS.join(', ')}`,
          sourcePath,
          line: record.line,
          entityId,
        });
      } else {
        const hasReviewOf = Object.prototype.hasOwnProperty.call(record.properties, 'REVIEW_OF');
        if (hasReviewOf && !REVIEW_VERDICT_SET.has(verdict)) {
          diagnostics.push({
            code: 'invalid_verdict',
            message: `:REVIEW_OF: JUDGMENT '${entityId ?? record.title}' must use review_confirmed or review_rejected, got '${verdict}'`,
            sourcePath,
            line: record.line,
            entityId,
          });
        } else if (!hasReviewOf && REVIEW_VERDICT_SET.has(verdict)) {
          diagnostics.push({
            code: 'invalid_verdict',
            message: `JUDGMENT '${entityId ?? record.title}' uses review verdict '${verdict}' without :REVIEW_OF:`,
            sourcePath,
            line: record.line,
            entityId,
          });
        }
      }
    }
  }

  for (const key of ['FROM', 'ASSUMES', 'BY', 'REFUTES', 'EVIDENCE'] as const) {
    if (!allowed.has(key) || !Object.prototype.hasOwnProperty.call(record.properties, key)) continue;
    diagnostics.push(
      ...parseUuidList(key, record.properties[key], sourcePath, record.line, entityId).diagnostics
    );
  }

  for (const key of ['QUESTION', 'HYP', 'EXP', 'ANSWER_FOR', 'TARGET', 'REVIEW_OF'] as const) {
    if (key === 'QUESTION' && record.type === 'QUESTION') continue;
    if (!allowed.has(key) || !Object.prototype.hasOwnProperty.call(record.properties, key)) continue;
    const value = record.properties[key];
    if (!UUID_REGEX.test(value)) {
      diagnostics.push({
        code: 'invalid_uuid',
        message: `:${key}: '${value}' on ${record.type} record '${entityId ?? record.title}' is not a UUID`,
        sourcePath,
        line: record.line,
        entityId,
      });
    }
  }

  return diagnostics;
}

export function createReasoningUuid(): string {
  return randomUUID();
}

export function parseReasoningDocument(content: string, sourcePath: string): ResearchOrgDocument {
  const doc = new OrgDocument(content);
  const declarations = doc.keywords.filter((entry) => entry.key === RESEARCH_TYP_TODO_DIRECTIVE);
  const firstHeadingIndex = doc.roots[0]?.index ?? doc.lines.length;
  if (declarations.length === 0 || declarations[0].index >= firstHeadingIndex) {
    throw new ReasoningValidationError(
      'missing_typ_todo',
      sourcePath,
      declarations[0]?.line ?? 1,
      `research document must declare #+${RESEARCH_TYP_TODO_DIRECTIVE}: ${RESEARCH_TYP_TODO_VALUE} before the first heading`
    );
  }
  if (declarations.length > 1) {
    throw new ReasoningValidationError(
      'duplicate_typ_todo',
      sourcePath,
      declarations[1].line,
      `duplicate #+${RESEARCH_TYP_TODO_DIRECTIVE} declaration (first defined at line ${declarations[0].line})`
    );
  }
  const tokens = declarations[0].value.split(/[\s|]+/).filter(Boolean);
  const unknownTokens = tokens.filter((token) => !RESEARCH_ENTITY_TYPE_SET.has(token));
  if (unknownTokens.length > 0) {
    throw new ReasoningValidationError(
      'unknown_type_keyword',
      sourcePath,
      declarations[0].line,
      `unknown research type keywords in #+${RESEARCH_TYP_TODO_DIRECTIVE}: ${unknownTokens.join(', ')} (expected ${RESEARCH_TYP_TODO_VALUE})`
    );
  }

  const domainKeywords = doc.keywords.filter((entry) => entry.key === 'DOMAIN_ID');
  let domain: ResearchDomainMetadata | undefined;
  if (domainKeywords.length > 0) {
    const [first] = domainKeywords;
    const domainVersion = doc.keywords.find((entry) => entry.key === 'DOMAIN_VERSION');
    const domainScope = doc.keywords.find((entry) => entry.key === 'DOMAIN_SCOPE');
    const domainReaders = doc.keywords.find((entry) => entry.key === 'DOMAIN_READERS');
    if (!domainVersion || !domainScope || !domainReaders) {
      throw new ReasoningValidationError(
        'invalid_domain_metadata',
        sourcePath,
        first.line,
        'file-level Domain metadata requires #+DOMAIN_ID:, #+DOMAIN_VERSION:, #+DOMAIN_SCOPE: and #+DOMAIN_READERS:'
      );
    }
    if (!UUID_REGEX.test(first.value)) {
      throw new ReasoningValidationError(
        'invalid_uuid',
        sourcePath,
        first.line,
        `#+DOMAIN_ID: '${first.value}' is not a UUID`
      );
    }
    const readers = parseStrictList('DOMAIN_READERS', domainReaders.value, sourcePath, domainReaders.line);
    if (readers.diagnostics.length > 0) {
      const [diag] = readers.diagnostics;
      throw new ReasoningValidationError(diag.code, sourcePath, domainReaders.line, diag.message, readers.diagnostics);
    }
    domain = {
      domainId: normalizeUuid(first.value),
      domainVersion: domainVersion.value,
      domainScope: domainScope.value,
      domainReaders: readers.items,
      line: first.line,
    };
  }

  const records: ResearchRecord[] = [];
  const seen = new Map<string, number>();

  const visit = (headings: Heading[]): void => {
    for (const heading of headings) {
      const match = /^(\S+)(?:[ \t]+(.*))?$/.exec(heading.title);
      if (match && NATIVE_TASK_KEYWORD_SET.has(match[1])) {
        throw new ReasoningValidationError(
          'native_task_keyword',
          sourcePath,
          heading.index + 1,
          `research file must not use the native task keyword ${match[1]} at line ${heading.index + 1}`
        );
      }
      if (match && RESEARCH_ENTITY_TYPE_SET.has(match[1])) {
        const type = match[1] as ResearchEntityType;
        const duplicateKeyword = /^\S+/.exec(match[2] ?? '');
        if (duplicateKeyword && RESEARCH_ENTITY_TYPE_SET.has(duplicateKeyword[0])) {
          throw new ReasoningValidationError(
            'duplicate_type',
            sourcePath,
            heading.index + 1,
            `duplicate type declaration at line ${heading.index + 1}: both ${type} and ${duplicateKeyword[0]} are research type keywords`
          );
        }
        const { title } = parseOrgHeadlineTags(match[2] ?? '', sourcePath, heading.index + 1);
        const drawer = readOrgPropertyDrawer(doc, heading);
        if (drawer?.duplicates.length) {
          const hasStateDup = drawer.duplicates.includes('STATE');
          throw new ReasoningValidationError(
            hasStateDup ? 'duplicate_state' : 'duplicate_property',
            sourcePath,
            heading.index + 1,
            `duplicate property keys on ${type} record: ${drawer.duplicates.join(', ')}`
          );
        }
        if (!drawer || !drawer.closed) {
          throw new ReasoningValidationError(
            'missing_property_drawer',
            sourcePath,
            heading.index + 1,
            `${type} record '${title}' requires a closed :PROPERTIES: drawer`
          );
        }
        const properties: Record<string, string> = {};
        for (const property of drawer.properties) {
          properties[property.key] = property.value;
        }
        const draft: ResearchRecord = {
          type,
          uuid: properties.ID ? normalizeUuid(properties.ID) : '',
          title,
          scope: [],
          readers: [],
          source: properties.SOURCE ? parseResearchSource(properties.SOURCE) : undefined,
          properties,
          line: heading.index + 1,
        };
        const shapeDiagnostics = validateRecordShape(draft, sourcePath, domain?.domainId);
        if (shapeDiagnostics.length > 0) {
          const [first] = shapeDiagnostics;
          throw new ReasoningValidationError(
            first.code,
            sourcePath,
            first.line ?? draft.line,
            first.message,
            shapeDiagnostics
          );
        }
        draft.scope = parseStrictList('SCOPE', properties.SCOPE, sourcePath, draft.line, draft.uuid).items;
        draft.readers =
          properties.READERS === undefined
            ? []
            : parseStrictList('READERS', properties.READERS, sourcePath, draft.line, draft.uuid).items;

        const previous = seen.get(draft.uuid);
        if (previous !== undefined) {
          throw new ReasoningValidationError(
            'duplicate_entity_id',
            sourcePath,
            draft.line,
            `duplicate record UUID ${draft.uuid} (first defined at line ${previous})`
          );
        }
        seen.set(draft.uuid, draft.line);
        records.push(draft);
      }
      visit(heading.children);
    }
  };

  visit(doc.roots);
  return { sourcePath, domain, records };
}

export function parseReasoningEventsDocument(content: string, sourcePath: string): ReasoningEvent[] {
  const doc = new OrgDocument(content);
  const events: ReasoningEvent[] = [];
  const seenEventIds = new Set<string>();
  const seenEntityRevisions = new Map<string, Set<number>>();

  const visit = (headings: Heading[]): void => {
    for (const heading of headings) {
      const drawer = readOrgPropertyDrawer(doc, heading);
      if (!drawer || !drawer.closed) {
        throw new ReasoningValidationError(
          'missing_property_drawer',
          sourcePath,
          heading.index + 1,
          `event entry '${heading.title}' requires a closed :PROPERTIES: drawer`
        );
      }
      if (drawer.duplicates.length > 0) {
        throw new ReasoningValidationError(
          'duplicate_property',
          sourcePath,
          heading.index + 1,
          `duplicate property keys on event entry: ${drawer.duplicates.join(', ')}`
        );
      }
      const props: Record<string, string> = {};
      for (const property of drawer.properties) {
        if (!EVENT_ALLOWED_KEYS.has(property.key)) {
          throw new ReasoningValidationError(
            'unknown_property',
            sourcePath,
            property.line,
            `unknown property :${property.key}: on event entry '${heading.title}'`
          );
        }
        props[property.key] = property.value;
      }
      for (const key of EVENT_REQUIRED_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(props, key) || props[key] === '') {
          throw new ReasoningValidationError(
            'missing_event_field',
            sourcePath,
            heading.index + 1,
            `missing required event property :${key}: on '${heading.title}'`
          );
        }
      }
      if (!UUID_REGEX.test(props.ID)) {
        throw new ReasoningValidationError(
          'invalid_uuid',
          sourcePath,
          heading.index + 1,
          `event :ID: '${props.ID}' is not a UUID`
        );
      }
      if (!UUID_REGEX.test(props.ENTITY)) {
        throw new ReasoningValidationError(
          'invalid_uuid',
          sourcePath,
          heading.index + 1,
          `event :ENTITY: '${props.ENTITY}' is not a UUID`
        );
      }
      if (!POSITIVE_INT_REGEX.test(props.REVISION)) {
        throw new ReasoningValidationError(
          'invalid_event_revision',
          sourcePath,
          heading.index + 1,
          `event :REVISION: '${props.REVISION}' must be a positive integer`
        );
      }
      const id = normalizeUuid(props.ID);
      const entityId = normalizeUuid(props.ENTITY);
      const revision = Number.parseInt(props.REVISION, 10);
      if (seenEventIds.has(id)) {
        throw new ReasoningValidationError(
          'duplicate_event_id',
          sourcePath,
          heading.index + 1,
          `duplicate event UUID ${id}`
        );
      }
      seenEventIds.add(id);

      let revisions = seenEntityRevisions.get(entityId);
      if (!revisions) {
        revisions = new Set<number>();
        seenEntityRevisions.set(entityId, revisions);
      }
      if (revisions.has(revision)) {
        throw new ReasoningValidationError(
          'duplicate_event_revision',
          sourcePath,
          heading.index + 1,
          `duplicate event revision ${revision} for entity ${entityId}`
        );
      }
      revisions.add(revision);

      let evidence: string[] | undefined;
      if (props.EVIDENCE !== undefined) {
        const parsed = parseUuidList('EVIDENCE', props.EVIDENCE, sourcePath, heading.index + 1, entityId);
        if (parsed.diagnostics.length > 0) {
          const [first] = parsed.diagnostics;
          throw new ReasoningValidationError(first.code, sourcePath, heading.index + 1, first.message, parsed.diagnostics);
        }
        evidence = parsed.items;
      }

      events.push(
        Object.freeze({
          id,
          entityId,
          revision,
          event: props.EVENT,
          state: props.STATE,
          reason: props.REASON,
          evidence: evidence ? Object.freeze(evidence) : undefined,
          sourcePath,
          line: heading.index + 1,
        })
      );
      visit(heading.children);
    }
  };

  visit(doc.roots);
  return events;
}

export function createReasoningEvent(
  existingEvents: readonly ReasoningEvent[],
  input: ReasoningEventInput
): ReasoningEvent {
  const sourcePath = input.sourcePath ?? '<memory>';
  const line = input.line ?? 1;
  if (!input.entityId || !UUID_REGEX.test(input.entityId)) {
    throw new ReasoningValidationError(
      input.entityId ? 'invalid_uuid' : 'missing_event_field',
      sourcePath,
      line,
      input.entityId ? `event entityId '${input.entityId}' is not a UUID` : 'event requires entityId'
    );
  }
  if (!input.event || input.event.trim() === '') {
    throw new ReasoningValidationError('missing_event_field', sourcePath, line, 'event requires non-empty event name');
  }
  const id = input.id !== undefined ? input.id : createReasoningUuid();
  if (!UUID_REGEX.test(id)) {
    throw new ReasoningValidationError('invalid_uuid', sourcePath, line, `event id '${id}' is not a UUID`);
  }
  const normalizedId = normalizeUuid(id);
  const normalizedEntityId = normalizeUuid(input.entityId);
  if (existingEvents.some((entry) => normalizeUuid(entry.id) === normalizedId)) {
    throw new ReasoningValidationError(
      'duplicate_event_id',
      sourcePath,
      line,
      `duplicate event UUID ${normalizedId}`
    );
  }

  let maxRevision = 0;
  for (const entry of existingEvents) {
    if (normalizeUuid(entry.entityId) === normalizedEntityId && entry.revision > maxRevision) {
      maxRevision = entry.revision;
    }
  }
  const revision = input.revision !== undefined ? input.revision : maxRevision + 1;
  if (!Number.isInteger(revision) || revision <= 0) {
    throw new ReasoningValidationError(
      'invalid_event_revision',
      sourcePath,
      line,
      `event revision '${revision}' must be a positive integer`
    );
  }
  if (
    existingEvents.some(
      (entry) => normalizeUuid(entry.entityId) === normalizedEntityId && entry.revision === revision
    )
  ) {
    throw new ReasoningValidationError(
      'duplicate_event_revision',
      sourcePath,
      line,
      `duplicate event revision ${revision} for entity ${normalizedEntityId}`
    );
  }

  return Object.freeze({
    id: normalizedId,
    entityId: normalizedEntityId,
    revision,
    event: input.event.trim(),
    state: input.state,
    reason: input.reason,
    evidence: input.evidence ? Object.freeze(input.evidence.map(normalizeUuid)) : undefined,
    sourcePath: input.sourcePath,
    line: input.line,
  });
}

export function appendReasoningEvent(
  existingEvents: readonly ReasoningEvent[],
  input: ReasoningEventInput
): readonly ReasoningEvent[] {
  return [...existingEvents, createReasoningEvent(existingEvents, input)];
}

function recordContentEqual(a: ResearchRecord, b: ResearchRecord): boolean {
  if (a.type !== b.type) return false;
  const aKeys = Object.keys(a.properties).sort();
  const bKeys = Object.keys(b.properties).sort();
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key, idx) => key === bKeys[idx] && a.properties[key] === b.properties[key]);
}

export function appendReasoningRecord(
  existingRecords: readonly ResearchRecord[],
  candidate: ResearchRecord,
  sourcePath = '<memory>',
  domainId?: string
): readonly ResearchRecord[] {
  const shapeDiagnostics = validateRecordShape(candidate, sourcePath, domainId);
  if (shapeDiagnostics.length > 0) {
    const [first] = shapeDiagnostics;
    throw new ReasoningValidationError(first.code, sourcePath, first.line ?? candidate.line, first.message, shapeDiagnostics);
  }
  const normalizedId = normalizeUuid(candidate.uuid || candidate.properties.ID);
  const existing = existingRecords.find((record) => normalizeUuid(record.uuid) === normalizedId);
  if (existing) {
    throw new ReasoningValidationError(
      'duplicate_entity_id',
      sourcePath,
      candidate.line,
      `duplicate record UUID ${normalizedId} (existing record at line ${existing.line})`
    );
  }
  return [...existingRecords, candidate];
}

export function writeReasoningOrgFile(
  filePath: string,
  content: string
): ResearchOrgDocument {
  const nextDoc = parseReasoningDocument(content, filePath);
  if (existsSync(filePath)) {
    const currentDoc = parseReasoningDocument(readFileSync(filePath, 'utf8'), filePath);
    const nextById = new Map(nextDoc.records.map((record) => [normalizeUuid(record.uuid), record]));
    for (const existing of currentDoc.records) {
      if (!REASONING_IMMUTABLE_TYPES.has(existing.type)) continue;
      const existingId = normalizeUuid(existing.uuid);
      const replacement = nextById.get(existingId);
      if (!replacement) {
        throw new ReasoningValidationError(
          'immutable_record_mutation',
          filePath,
          existing.line,
          `immutable ${existing.type} record '${existingId}' cannot be deleted`
        );
      }
      if (!recordContentEqual(existing, replacement)) {
        throw new ReasoningValidationError(
          'immutable_record_mutation',
          filePath,
          replacement.line,
          `immutable ${existing.type} record '${existingId}' cannot be modified; append a new record or event instead`
        );
      }
    }
  }

  const tmpPath = join(dirname(filePath), `.reasoning-${process.pid}-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Preserve the original write or rename failure.
    }
    throw error;
  }
  return nextDoc;
}

function getMaxRevision(eventsByEntity: ReadonlyMap<string, readonly ReasoningEvent[]>, entityId: string): number {
  const entries = eventsByEntity.get(entityId);
  if (!entries || entries.length === 0) return 0;
  return entries[entries.length - 1].revision;
}

function evaluateAnomalyReviews(
  entities: ReadonlyMap<string, ResearchRecord>,
  diagnostics: ReasoningDiagnostic[],
  recordSourcePath: ReadonlyMap<string, string>
): Map<string, AnomalyReviewStatus> {
  const statuses = new Map<string, AnomalyReviewStatus>();
  for (const [id, record] of entities) {
    if (record.type === 'OBS' && record.properties.ATTR === 'anomaly') {
      statuses.set(id, 'pending_review');
    }
  }

  for (const [judgmentId, judgment] of entities) {
    if (judgment.type !== 'JUDGMENT') continue;
    const rawReviewOf = judgment.properties.REVIEW_OF;
    if (rawReviewOf === undefined || !UUID_REGEX.test(rawReviewOf)) continue;
    const reviewOfId = normalizeUuid(rawReviewOf);
    const target = entities.get(reviewOfId);
    const sourcePath = recordSourcePath.get(judgmentId);
    if (!target) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `JUDGMENT '${judgmentId}' :REVIEW_OF: target '${reviewOfId}' does not exist`,
        sourcePath,
        line: judgment.line,
        entityId: judgmentId,
      });
      continue;
    }
    if (target.type !== 'OBS' || target.properties.ATTR !== 'anomaly') {
      diagnostics.push({
        code: 'invalid_relation_target',
        message: `JUDGMENT '${judgmentId}' :REVIEW_OF: target '${reviewOfId}' must be an anomaly OBS`,
        sourcePath,
        line: judgment.line,
        entityId: judgmentId,
      });
      continue;
    }
    const sameAsTarget =
      judgment.properties.TARGET !== undefined &&
      UUID_REGEX.test(judgment.properties.TARGET) &&
      normalizeUuid(judgment.properties.TARGET) === reviewOfId;
    const targetAuthor = target.properties.AUTHOR_ID;
    if (!targetAuthor) {
      if (!sameAsTarget) {
        diagnostics.push({
          code: 'missing_author_id',
          message: `JUDGMENT '${judgmentId}' :REVIEW_OF: target OBS '${reviewOfId}' is missing :AUTHOR_ID:`,
          sourcePath,
          line: judgment.line,
          entityId: reviewOfId,
        });
      }
      continue;
    }
    if (judgment.properties.JUDGE_ID === targetAuthor) {
      if (!sameAsTarget) {
        diagnostics.push({
          code: 'judge_not_independent',
          message: `JUDGMENT '${judgmentId}' :JUDGE_ID: '${judgment.properties.JUDGE_ID}' matches :REVIEW_OF: target '${reviewOfId}' :AUTHOR_ID:`,
          sourcePath,
          line: judgment.line,
          entityId: judgmentId,
        });
      }
      continue;
    }
    const verdict = judgment.properties.VERDICT;
    if (verdict === 'review_confirmed') {
      const rawEvidence = judgment.properties.EVIDENCE;
      if (!rawEvidence) {
        diagnostics.push({
          code: 'missing_required_property',
          message: `review_confirmed JUDGMENT '${judgmentId}' requires :EVIDENCE: UUIDs`,
          sourcePath,
          line: judgment.line,
          entityId: judgmentId,
        });
        continue;
      }
      const evidenceList = parseUuidList('EVIDENCE', rawEvidence, sourcePath ?? '<memory>', judgment.line, judgmentId);
      if (evidenceList.diagnostics.length > 0 || evidenceList.items.some((evId) => !entities.has(evId))) {
        continue;
      }
      statuses.set(reviewOfId, 'review_confirmed');
    } else if (verdict === 'review_rejected' && statuses.get(reviewOfId) !== 'review_confirmed') {
      statuses.set(reviewOfId, 'review_rejected');
    }
  }

  return statuses;
}

function detectRelationCycles(
  entityIds: readonly string[],
  edges: readonly ReasoningRelationEdge[]
): ReasoningDiagnostic[] {
  const adjacency = new Map<string, ReasoningRelationEdge[]>();
  for (const edge of edges) {
    let list = adjacency.get(edge.from);
    if (!list) {
      list = [];
      adjacency.set(edge.from, list);
    }
    list.push(edge);
  }
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const diagnostics: ReasoningDiagnostic[] = [];
  const reported = new Set<string>();

  const dfs = (nodeId: string): void => {
    color.set(nodeId, 1);
    stack.push(nodeId);
    const outgoing = adjacency.get(nodeId) ?? [];
    for (const edge of outgoing) {
      const targetColor = color.get(edge.to) ?? 0;
      if (targetColor === 1) {
        const start = stack.indexOf(edge.to);
        const cyclePath = [...stack.slice(start), edge.to];
        const key = cyclePath.join('->');
        if (!reported.has(key)) {
          reported.add(key);
          diagnostics.push({
            code: 'cycle_detected',
            message: `cycle detected across reasoning relations (${edge.kind}): ${cyclePath.join(' -> ')}`,
            entityId: edge.from,
            path: cyclePath,
          });
        }
      } else if (targetColor === 0) {
        dfs(edge.to);
      }
    }
    stack.pop();
    color.set(nodeId, 2);
  };

  for (const id of entityIds) {
    if ((color.get(id) ?? 0) === 0) {
      dfs(id);
    }
  }
  return diagnostics;
}

function deriveObsWorldState(
  entities: ReadonlyMap<string, ResearchRecord>,
  eventsByEntity: ReadonlyMap<string, readonly ReasoningEvent[]>
): {
  worldState: Map<string, ObsScopeState>;
  supersededByObsId: Map<string, Set<string>>;
} {
  const grouped = new Map<string, Array<{ id: string; observedAt: string; ms: number; revision: number; version?: string; order: number }>>();
  let order = 0;

  for (const [id, record] of entities) {
    if (record.type !== 'OBS') continue;
    const observedAt = record.properties.OBSERVED_AT;
    if (!observedAt || !isIsoTimestamp(observedAt)) continue;
    const ms = Date.parse(observedAt);
    const revision = getMaxRevision(eventsByEntity, id);
    const version = record.properties.VERSION;
    const scopes = record.scope.length > 0
      ? record.scope
      : (record.properties.SCOPE ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    for (const scope of scopes) {
      let bucket = grouped.get(scope);
      if (!bucket) {
        bucket = [];
        grouped.set(scope, bucket);
      }
      bucket.push({ id, observedAt, ms, revision, version, order: order++ });
    }
  }

  const worldState = new Map<string, ObsScopeState>();
  const supersededByObsId = new Map<string, Set<string>>();

  for (const [scope, entries] of grouped) {
    entries.sort((a, b) => a.ms - b.ms || a.revision - b.revision || a.order - b.order);
    const current = entries[entries.length - 1];
    const supersededObsIds = entries.slice(0, -1).map((entry) => entry.id);
    for (const oldId of supersededObsIds) {
      let scopes = supersededByObsId.get(oldId);
      if (!scopes) {
        scopes = new Set<string>();
        supersededByObsId.set(oldId, scopes);
      }
      scopes.add(scope);
    }
    worldState.set(scope, {
      scope,
      currentObsId: current.id,
      currentObservedAt: current.observedAt,
      currentRevision: current.revision,
      currentVersion: current.version,
      orderedObsIds: entries.map((entry) => entry.id),
      supersededObsIds,
    });
  }

  return { worldState, supersededByObsId };
}

const SUPPORT_RELATION_KINDS: ReadonlySet<ReasoningRelationKind> = new Set(['FROM', 'ASSUMES', 'BY']);

export function buildSupportAdjacency(
  entities: ReadonlyMap<string, ResearchRecord>,
  edges: readonly ReasoningRelationEdge[]
): Map<string, string[]> {
  const adjacency = new Map<string, string[]>();
  const append = (from: string, to: string): void => {
    const existing = adjacency.get(from) ?? [];
    if (!existing.includes(to)) existing.push(to);
    adjacency.set(from, existing);
  };
  for (const [id, record] of entities) {
    if (record.type !== 'CONC') continue;
    const hyp = record.properties.HYP;
    if (hyp !== undefined && UUID_REGEX.test(hyp)) {
      append(id, normalizeUuid(hyp));
    }
  }
  for (const edge of edges) {
    if (!SUPPORT_RELATION_KINDS.has(edge.kind)) continue;
    append(edge.from, edge.to);
  }
  return adjacency;
}

function deriveRecordStatuses(
  entities: ReadonlyMap<string, ResearchRecord>,
  edges: readonly ReasoningRelationEdge[],
  anomalyReviews: ReadonlyMap<string, AnomalyReviewStatus>,
  supersededByObsId: ReadonlyMap<string, Set<string>>
): Map<string, DerivedRecordStatus> {
  const reverseDeps = new Map<string, string[]>();
  for (const [from, targets] of buildSupportAdjacency(entities, edges)) {
    for (const to of targets) {
      let dependents = reverseDeps.get(to);
      if (!dependents) {
        dependents = [];
        reverseDeps.set(to, dependents);
      }
      dependents.push(from);
    }
  }

  const getScopes = (record: ResearchRecord): Set<string> => {
    const items = record.scope.length > 0
      ? record.scope
      : (record.properties.SCOPE ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    return new Set(items);
  };

  const reverifyScopes = new Map<string, Set<string>>();
  const reverifyCauses = new Map<string, Set<string>>();
  const queue: Array<{ id: string; scope: string; causeObsId: string }> = [];

  for (const [obsId, scopes] of supersededByObsId) {
    for (const scope of scopes) {
      queue.push({ id: obsId, scope, causeObsId: obsId });
    }
  }

  while (queue.length > 0) {
    const { id, scope, causeObsId } = queue.shift()!;
    const dependents = reverseDeps.get(id) ?? [];
    for (const depId of dependents) {
      const depRecord = entities.get(depId);
      if (!depRecord) continue;
      if (!getScopes(depRecord).has(scope)) continue;
      let scopesForDep = reverifyScopes.get(depId);
      if (!scopesForDep) {
        scopesForDep = new Set<string>();
        reverifyScopes.set(depId, scopesForDep);
      }
      const causesForDep = reverifyCauses.get(depId) ?? new Set<string>();
      reverifyCauses.set(depId, causesForDep);
      causesForDep.add(causeObsId);
      if (!scopesForDep.has(scope)) {
        scopesForDep.add(scope);
        queue.push({ id: depId, scope, causeObsId });
      }
    }
  }

  const refutersByEntity = new Map<string, Set<string>>();
  const refutationQueue: Array<{ id: string; refuterId: string }> = [];
  for (const edge of edges) {
    if (edge.kind !== 'REFUTES') continue;
    const refuterId = edge.from;
    const targetId = edge.to;
    if (!entities.has(targetId)) continue;
    let refuters = refutersByEntity.get(targetId);
    if (!refuters) {
      refuters = new Set<string>();
      refutersByEntity.set(targetId, refuters);
    }
    if (!refuters.has(refuterId)) {
      refuters.add(refuterId);
      refutationQueue.push({ id: targetId, refuterId });
    }
  }

  while (refutationQueue.length > 0) {
    const { id, refuterId } = refutationQueue.shift()!;
    for (const depId of reverseDeps.get(id) ?? []) {
      if (!entities.has(depId)) continue;
      let refuters = refutersByEntity.get(depId);
      if (!refuters) {
        refuters = new Set<string>();
        refutersByEntity.set(depId, refuters);
      }
      if (!refuters.has(refuterId)) {
        refuters.add(refuterId);
        refutationQueue.push({ id: depId, refuterId });
      }
    }
  }

  const statuses = new Map<string, DerivedRecordStatus>();
  for (const id of entities.keys()) {
    const anomalyStatus = anomalyReviews.get(id);
    const affectedScopes = reverifyScopes.get(id);
    const refuters = refutersByEntity.get(id);
    if ((affectedScopes && affectedScopes.size > 0) || (refuters && refuters.size > 0)) {
      const reasons = [
        ...[...(affectedScopes ?? [])].map((scope) => `superseded_obs_in_scope:${scope}`),
        ...[...(refuters ?? [])].map((refuterId) => `refuted_by:${refuterId}`),
      ];
      const relatedIds = [
        ...new Set([...(reverifyCauses.get(id) ?? []), ...(refuters ?? [])]),
      ];
      statuses.set(id, {
        status: 'needs_reverification',
        reasons,
        relatedIds,
      });
    } else if (anomalyStatus === 'pending_review') {
      statuses.set(id, {
        status: 'pending_review',
        reasons: ['awaiting_review_judgment'],
        relatedIds: [],
      });
    } else {
      statuses.set(id, {
        status: 'valid',
        reasons: [],
        relatedIds: [],
      });
    }
  }

  return statuses;
}

export function validateReasoningGraph(
  documents: readonly ResearchOrgDocument[],
  events: readonly ReasoningEvent[] = []
): ReasoningGraphResult {
  const diagnostics: ReasoningDiagnostic[] = [];
  const entities = new Map<string, ResearchRecord>();
  const recordSourcePath = new Map<string, string>();
  const relations: ReasoningRelationEdge[] = [];

  for (const doc of documents) {
    for (const record of doc.records) {
      diagnostics.push(...validateRecordShape(record, doc.sourcePath, doc.domain?.domainId));
      const rawId = record.uuid || record.properties.ID || '';
      if (!rawId || !UUID_REGEX.test(rawId)) continue;
      const id = normalizeUuid(rawId);
      if (entities.has(id)) {
        diagnostics.push({
          code: 'duplicate_entity_id',
          message: `duplicate entity UUID '${id}' across documents`,
          sourcePath: doc.sourcePath,
          line: record.line,
          entityId: id,
        });
        continue;
      }
      entities.set(id, record);
      recordSourcePath.set(id, doc.sourcePath);
    }
  }

  const eventsByEntity = new Map<string, ReasoningEvent[]>();
  const seenEventIds = new Set<string>();
  const seenRevisionsByEntity = new Map<string, Set<number>>();

  for (const event of events) {
    const sourcePath = event.sourcePath;
    const line = event.line;
    if (!event.id || !event.entityId || event.revision === undefined || !event.event) {
      diagnostics.push({
        code: 'missing_event_field',
        message: 'event must define id, entityId, revision and event',
        sourcePath,
        line,
        eventId: event.id,
        entityId: event.entityId,
      });
      continue;
    }
    if (!UUID_REGEX.test(event.id)) {
      diagnostics.push({
        code: 'invalid_uuid',
        message: `event id '${event.id}' is not a UUID`,
        sourcePath,
        line,
        eventId: event.id,
      });
      continue;
    }
    if (!UUID_REGEX.test(event.entityId)) {
      diagnostics.push({
        code: 'invalid_uuid',
        message: `event entityId '${event.entityId}' is not a UUID`,
        sourcePath,
        line,
        eventId: event.id,
      });
      continue;
    }
    const eventId = normalizeUuid(event.id);
    const entityId = normalizeUuid(event.entityId);
    if (seenEventIds.has(eventId)) {
      diagnostics.push({
        code: 'duplicate_event_id',
        message: `duplicate event UUID '${eventId}'`,
        sourcePath,
        line,
        eventId,
        entityId,
      });
      continue;
    }
    seenEventIds.add(eventId);
    if (!Number.isInteger(event.revision) || event.revision <= 0) {
      diagnostics.push({
        code: 'invalid_event_revision',
        message: `event '${eventId}' revision '${event.revision}' must be a positive integer`,
        sourcePath,
        line,
        eventId,
        entityId,
      });
      continue;
    }
    let revisions = seenRevisionsByEntity.get(entityId);
    if (!revisions) {
      revisions = new Set<number>();
      seenRevisionsByEntity.set(entityId, revisions);
    }
    if (revisions.has(event.revision)) {
      diagnostics.push({
        code: 'duplicate_event_revision',
        message: `duplicate event revision ${event.revision} for entity '${entityId}'`,
        sourcePath,
        line,
        eventId,
        entityId,
      });
      continue;
    }
    revisions.add(event.revision);
    if (!entities.has(entityId)) {
      diagnostics.push({
        code: 'event_entity_not_found',
        message: `event '${eventId}' references unknown entity '${entityId}'`,
        sourcePath,
        line,
        eventId,
        entityId,
      });
      continue;
    }
    let list = eventsByEntity.get(entityId);
    if (!list) {
      list = [];
      eventsByEntity.set(entityId, list);
    }
    list.push(event);
  }

  for (const [entityId, list] of eventsByEntity) {
    list.sort((a, b) => a.revision - b.revision);
    const entity = entities.get(entityId);
    if (entity && (entity.type === 'HYP' || entity.type === 'EXP')) {
      const latestWithState = [...list].reverse().find((entry) => entry.state !== undefined);
      if (latestWithState && latestWithState.state !== entity.properties.STATE) {
        diagnostics.push({
          code: 'state_mismatch',
          message: `${entity.type} '${entityId}' :STATE: '${entity.properties.STATE}' disagrees with event '${latestWithState.id}' state '${latestWithState.state}'`,
          sourcePath: recordSourcePath.get(entityId),
          line: entity.line,
          entityId,
          eventId: latestWithState.id,
        });
      }
    }
  }

  const anomalyReviews = evaluateAnomalyReviews(entities, diagnostics, recordSourcePath);

  const checkSingleRef = (
    owner: ResearchRecord,
    ownerId: string,
    key: string,
    allowedTargets?: ReadonlySet<ResearchEntityType>
  ): void => {
    const raw = owner.properties[key];
    if (!raw || !UUID_REGEX.test(raw)) return;
    const targetId = normalizeUuid(raw);
    const target = entities.get(targetId);
    const sourcePath = recordSourcePath.get(ownerId);
    if (!target) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `${owner.type} '${ownerId}' :${key}: target '${targetId}' does not exist`,
        sourcePath,
        line: owner.line,
        entityId: ownerId,
      });
      return;
    }
    if (allowedTargets && !allowedTargets.has(target.type)) {
      diagnostics.push({
        code: 'invalid_relation_target',
        message: `${owner.type} '${ownerId}' :${key}: target '${targetId}' has type ${target.type}`,
        sourcePath,
        line: owner.line,
        entityId: ownerId,
      });
    }
  };

  for (const [id, record] of entities) {
    const sourcePath = recordSourcePath.get(id);

    for (const kind of REASONING_RELATION_KINDS) {
      if (!Object.prototype.hasOwnProperty.call(record.properties, kind)) continue;
      if (!ALLOWED_RELATION_SOURCES[kind].has(record.type)) {
        continue;
      }
      if (kind === 'REFUTES' && record.type === 'OBS') {
        if (record.properties.ATTR !== 'anomaly') {
          diagnostics.push({
            code: 'invalid_refutes_source',
            message: `OBS '${id}' with :ATTR: '${record.properties.ATTR}' cannot declare :REFUTES:`,
            sourcePath,
            line: record.line,
            entityId: id,
          });
          continue;
        }
        if (anomalyReviews.get(id) !== 'review_confirmed') {
          diagnostics.push({
            code: 'review_missing',
            message: `anomaly OBS '${id}' cannot declare valid :REFUTES: before a review_confirmed independent JUDGMENT`,
            sourcePath,
            line: record.line,
            entityId: id,
          });
          continue;
        }
      }
      const parsed = parseUuidList(kind, record.properties[kind], sourcePath ?? '<memory>', record.line, id);
      if (parsed.diagnostics.length > 0) continue;
      const allowedTargets = ALLOWED_RELATION_TARGETS[kind];
      for (const targetId of parsed.items) {
        const target = entities.get(targetId);
        if (!target) {
          diagnostics.push({
            code: 'dangling_reference',
            message: `${record.type} '${id}' :${kind}: target '${targetId}' does not exist`,
            sourcePath,
            line: record.line,
            entityId: id,
          });
          continue;
        }
        if (allowedTargets && !allowedTargets.has(target.type)) {
          diagnostics.push({
            code: 'invalid_relation_target',
            message: `${record.type} '${id}' :${kind}: target '${targetId}' has type ${target.type}`,
            sourcePath,
            line: record.line,
            entityId: id,
          });
          continue;
        }
        relations.push({ from: id, to: targetId, kind });
      }
    }

    if (record.type === 'HYP') {
      checkSingleRef(record, id, 'QUESTION', new Set(['QUESTION']));
    } else if (record.type === 'EXP') {
      checkSingleRef(record, id, 'HYP', new Set(['HYP']));
    } else if (record.type === 'OBS') {
      checkSingleRef(record, id, 'EXP', new Set(['EXP']));
    } else if (record.type === 'CONC') {
      checkSingleRef(record, id, 'HYP', new Set(['HYP']));
      checkSingleRef(record, id, 'ANSWER_FOR', new Set(['QUESTION']));
    } else if (record.type === 'JUDGMENT') {
      const targetRaw = record.properties.TARGET;
      if (targetRaw && UUID_REGEX.test(targetRaw)) {
        const targetId = normalizeUuid(targetRaw);
        const target = entities.get(targetId);
        if (!target) {
          diagnostics.push({
            code: 'dangling_reference',
            message: `JUDGMENT '${id}' :TARGET: '${targetId}' does not exist`,
            sourcePath,
            line: record.line,
            entityId: id,
          });
        } else if (AUTHOR_REQUIRED_FOR_JUDGMENT_SET.has(target.type)) {
          const authorId = target.properties.AUTHOR_ID;
          if (!authorId) {
            diagnostics.push({
              code: 'missing_author_id',
              message: `JUDGMENT target ${target.type} '${targetId}' is missing :AUTHOR_ID:`,
              sourcePath,
              line: record.line,
              entityId: targetId,
            });
          } else if (record.properties.JUDGE_ID === authorId) {
            diagnostics.push({
              code: 'judge_not_independent',
              message: `JUDGMENT '${id}' :JUDGE_ID: '${record.properties.JUDGE_ID}' matches target '${targetId}' :AUTHOR_ID:`,
              sourcePath,
              line: record.line,
              entityId: id,
            });
          }
        }
      }

      const evidenceRaw = record.properties.EVIDENCE;
      if (evidenceRaw) {
        const parsed = parseUuidList('EVIDENCE', evidenceRaw, sourcePath ?? '<memory>', record.line, id);
        if (parsed.diagnostics.length === 0) {
          for (const evId of parsed.items) {
            if (!entities.has(evId)) {
              diagnostics.push({
                code: 'dangling_reference',
                message: `JUDGMENT '${id}' :EVIDENCE: target '${evId}' does not exist`,
                sourcePath,
                line: record.line,
                entityId: id,
              });
            }
          }
        }
      }
    }
  }

  diagnostics.push(...detectRelationCycles([...entities.keys()], relations));

  const { worldState, supersededByObsId } = deriveObsWorldState(entities, eventsByEntity);
  const derivedStatuses = deriveRecordStatuses(entities, relations, anomalyReviews, supersededByObsId);

  return {
    valid: diagnostics.length === 0,
    diagnostics,
    entities,
    relations,
    events: eventsByEntity,
    obsWorldState: worldState,
    anomalyReviews,
    derivedStatuses,
  };
}

const SETTLED_HYPOTHESIS_STATES: ReadonlySet<string> = new Set([
  'confirmed',
  'refuted',
  'inconclusive',
]);

export interface MergedResearchViewInput {
  readonly global_documents: readonly ResearchOrgDocument[];
  readonly local_documents: readonly ResearchOrgDocument[];
  readonly events?: readonly ReasoningEvent[];
}

export interface MergedResearchConflict {
  readonly entity_uuid: string;
  readonly global_path: string;
  readonly local_path: string;
}

export interface RefutationImpact {
  readonly entity_uuid: string;
  readonly status: 'needs_reverification';
  readonly via: readonly string[];
}

export interface MergedResearchView {
  readonly graph: ReasoningGraphResult;
  readonly conflicts: readonly MergedResearchConflict[];
  readonly refutation_impact: ReadonlyMap<string, RefutationImpact>;
  readonly valid: boolean;
}

function entityIdsByDocument(
  documents: readonly ResearchOrgDocument[]
): Map<string, string> {
  const ids = new Map<string, string>();
  for (const document of documents) {
    for (const record of document.records) {
      if (!UUID_REGEX.test(record.uuid)) continue;
      const id = normalizeUuid(record.uuid);
      if (!ids.has(id)) ids.set(id, document.sourcePath);
    }
  }
  return ids;
}

export function buildMergedResearchView(input: MergedResearchViewInput): MergedResearchView {
  const graph = validateReasoningGraph(
    [...input.global_documents, ...input.local_documents],
    input.events ?? []
  );
  const refutationImpact = new Map<string, RefutationImpact>();
  for (const [entityId, derived] of graph.derivedStatuses) {
    const via = derived.reasons.flatMap((reason) =>
      reason.startsWith('refuted_by:') ? [reason.slice('refuted_by:'.length)] : []
    );
    if (via.length === 0) continue;
    refutationImpact.set(entityId, {
      entity_uuid: entityId,
      status: 'needs_reverification',
      via,
    });
  }
  const globalIds = entityIdsByDocument(input.global_documents);
  const localIds = entityIdsByDocument(input.local_documents);
  const conflicts: MergedResearchConflict[] = [];
  for (const [entityId, localPath] of localIds) {
    const globalPath = globalIds.get(entityId);
    if (globalPath === undefined) continue;
    conflicts.push({ entity_uuid: entityId, global_path: globalPath, local_path: localPath });
  }
  return {
    graph,
    conflicts,
    refutation_impact: refutationImpact,
    valid: graph.valid && conflicts.length === 0,
  };
}

export type ResearchClosureReasonCode =
  | 'missing_entity'
  | 'cycle'
  | 'structural_invalid'
  | 'hypothesis_unsettled'
  | 'experiment_archived'
  | 'experiment_not_completed'
  | 'derived_pending_review'
  | 'derived_needs_reverification'
  | 'refuted_dependency';

export interface ResearchClosureReason {
  readonly code: ResearchClosureReasonCode;
  readonly entity_uuid?: string;
  readonly path: readonly string[];
  readonly detail?: string;
}

export interface ResearchClosureRoot {
  readonly root_uuid: string;
  readonly closed: boolean;
  readonly reasons: readonly ResearchClosureReason[];
  readonly visited: readonly string[];
}

export interface ResearchClosureEvaluation {
  readonly closed: boolean;
  readonly roots: readonly ResearchClosureRoot[];
  readonly reasons: readonly ResearchClosureReason[];
}

function diagnoseClosureRecord(
  record: ResearchRecord,
  graph: ReasoningGraphResult,
  refutingSources: ReadonlyMap<string, readonly string[]>
): ResearchClosureReason[] {
  const id = normalizeUuid(record.uuid);
  const reasons: ResearchClosureReason[] = [];
  const derived = graph.derivedStatuses.get(id);
  if (derived?.status === 'needs_reverification') {
    reasons.push({
      code: 'derived_needs_reverification',
      entity_uuid: id,
      path: [id],
      detail: derived.reasons.join(', '),
    });
  }
  if (derived?.status === 'pending_review') {
    reasons.push({
      code: 'derived_pending_review',
      entity_uuid: id,
      path: [id],
      detail: derived.reasons.join(', '),
    });
  }
  for (const source of refutingSources.get(id) ?? []) {
    reasons.push({
      code: 'refuted_dependency',
      entity_uuid: id,
      path: [source, id],
      detail: `record is refuted by ${source}`,
    });
  }
  if (record.type === 'HYP') {
    const state = record.properties.STATE ?? '';
    if (!SETTLED_HYPOTHESIS_STATES.has(state)) {
      reasons.push({
        code: 'hypothesis_unsettled',
        entity_uuid: id,
        path: [id],
        detail: `HYP state '${state}' is not settled`,
      });
    }
  }
  if (record.type === 'EXP') {
    const state = record.properties.STATE ?? '';
    if (state === 'archived') {
      reasons.push({ code: 'experiment_archived', entity_uuid: id, path: [id], detail: 'EXP is archived' });
    } else if (state !== 'completed') {
      reasons.push({
        code: 'experiment_not_completed',
        entity_uuid: id,
        path: [id],
        detail: `EXP state '${state}' is not completed`,
      });
    }
  }
  return reasons;
}

export function declaredResearchClosureRoots(graph: ReasoningGraphResult): string[] {
  return [...graph.entities.values()]
    .filter(
      (record) =>
        record.type === 'CONC' &&
        (record.properties.ANSWER_FOR !== undefined || record.properties.ANSWER_KIND !== undefined)
    )
    .map((record) => normalizeUuid(record.uuid));
}

export function evaluateResearchClosure(input: {
  readonly graph: ReasoningGraphResult;
  readonly root_uuids: readonly string[];
}): ResearchClosureEvaluation {
  const adjacency = buildSupportAdjacency(input.graph.entities, input.graph.relations);
  const refutingSources = new Map<string, string[]>();
  for (const edge of input.graph.relations) {
    if (edge.kind !== 'REFUTES') continue;
    const sources = refutingSources.get(edge.to) ?? [];
    sources.push(edge.from);
    refutingSources.set(edge.to, sources);
  }

  const roots: ResearchClosureRoot[] = [];
  for (const rawRoot of input.root_uuids) {
    const rootId = normalizeUuid(rawRoot);
    const reasons: ResearchClosureReason[] = [];
    const visited = new Set<string>();
    const stack: string[] = [];

    const visit = (id: string): void => {
      const cycleStart = stack.indexOf(id);
      if (cycleStart >= 0) {
        reasons.push({
          code: 'cycle',
          entity_uuid: id,
          path: [...stack.slice(cycleStart), id],
        });
        return;
      }
      if (visited.has(id)) return;
      visited.add(id);
      const record = input.graph.entities.get(id);
      if (record === undefined) {
        reasons.push({ code: 'missing_entity', entity_uuid: id, path: [...stack, id] });
        return;
      }
      stack.push(id);
      reasons.push(...diagnoseClosureRecord(record, input.graph, refutingSources));
      for (const target of adjacency.get(id) ?? []) visit(target);
      stack.pop();
    };

    visit(rootId);
    for (const entry of input.graph.diagnostics) {
      const matchesEntity = entry.entityId !== undefined && visited.has(normalizeUuid(entry.entityId));
      const matchesCycle =
        entry.code === 'cycle_detected' &&
        (entry.path ?? []).some((id) => visited.has(normalizeUuid(id)));
      if (!matchesEntity && !matchesCycle) continue;
      reasons.push({
        code: 'structural_invalid',
        entity_uuid: entry.entityId,
        path: entry.path ?? (entry.entityId === undefined ? [] : [entry.entityId]),
        detail: entry.code,
      });
    }
    roots.push({
      root_uuid: rootId,
      closed: reasons.length === 0,
      reasons,
      visited: [...visited],
    });
  }

  const seen = new Set<string>();
  const reasons: ResearchClosureReason[] = [];
  for (const root of roots) {
    for (const reason of root.reasons) {
      const key = JSON.stringify({
        code: reason.code,
        entity_uuid: reason.entity_uuid ?? null,
        path: reason.path,
        detail: reason.detail ?? null,
      });
      if (seen.has(key)) continue;
      seen.add(key);
      reasons.push(reason);
    }
  }
  return {
    closed: roots.every((root) => root.closed),
    roots,
    reasons,
  };
}
