import { OrgDocument, readOrgPropertyDrawer, type Heading } from '../parsers/org-structure.js';
import {
  validateReasoningGraph,
  type ReasoningDiagnostic,
  type ReasoningEvent,
  type ReasoningGraphResult,
} from './reasoning-records.js';
import type { ResearchEntityType, ResearchOrgDocument, ResearchRecord } from './org-entity-model.js';
import { stableRelationUuid } from './query-guidance.js';

export const UPSTREAM_ACCEPTANCE_CONTRACT = {
  change: 'task-criterion-evidence-contract',
  capability: 'task-criterion-evidence',
} as const;

export const FORBIDDEN_LEGACY_BRIDGE_KEYS = [
  'SPEC_SCENARIOS',
  'ACCEPTANCE_DEPENDS_ON',
  'REASONING_REFS',
] as const;

export type ForbiddenLegacyBridgeKey = (typeof FORBIDDEN_LEGACY_BRIDGE_KEYS)[number];

const FORBIDDEN_LEGACY_BRIDGE_KEY_SET: ReadonlySet<string> = new Set(FORBIDDEN_LEGACY_BRIDGE_KEYS);

export const ACCEPTANCE_ACTIONS = [
  'research.read',
  'experiment.run',
  'evidence.export',
  'conclusion.reuse',
] as const;

export type AcceptanceAction = (typeof ACCEPTANCE_ACTIONS)[number];

const ACCEPTANCE_ACTION_SET: ReadonlySet<string> = new Set(ACCEPTANCE_ACTIONS);
const LINKABLE_RESEARCH_TYPES: ReadonlySet<ResearchEntityType> = new Set([
  'QUESTION',
  'HYP',
  'EXP',
  'OBS',
  'LEMMA',
  'CONC',
  'JUDGMENT',
]);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

export type AcceptanceLinkKind = 'invalid' | 'research' | 'spec' | 'report';

export type InvalidAcceptanceLink =
  | { readonly kind: 'invalid'; readonly target: string; readonly reason: 'unrecognized_target' }
  | { readonly kind: 'invalid'; readonly target: string; readonly reason: 'invalid_research_target' }
  | { readonly kind: 'invalid'; readonly target: string; readonly reason: 'invalid_spec_target' }
  | { readonly kind: 'invalid'; readonly target: string; readonly reason: 'invalid_report_target' };

export type ParsedAcceptanceLink =
  | InvalidAcceptanceLink
  | {
      readonly kind: 'research';
      readonly target: string;
      readonly domainId: string;
      readonly entityId: string;
    }
  | {
      readonly kind: 'spec';
      readonly target: string;
      readonly change: string;
      readonly capability: string;
      readonly requirement: string;
      readonly scenario?: string;
    }
  | {
      readonly kind: 'report';
      readonly target: string;
      readonly artifactId: string;
      readonly version: string;
    };

export type AuthorizationDenialReason =
  | 'action_unlisted'
  | 'arbiter_missing'
  | 'coverage_mismatch'
  | 'reader_scope_mismatch'
  | 'authorization_expired'
  | 'authorization_invalid';

export interface AuthorizationQuery {
  readonly action: AcceptanceAction;
  readonly resource: string;
  readonly scope: string;
  readonly principal: string;
  readonly arbiter: string;
}

export interface AuthorizationPolicy {
  readonly action: AcceptanceAction;
  readonly resource: string;
  readonly scopes: readonly string[];
  readonly principals: readonly string[];
  readonly expiresAt: string;
  readonly reference: string;
}

export type AuthorizationResult =
  | {
      readonly status: 'authorized';
      readonly action: AcceptanceAction;
      readonly resource: string;
      readonly scope: string;
      readonly principal: string;
      readonly arbiter: string;
      readonly expiresAt: string;
      readonly reference: string;
    }
  | {
      readonly status: 'authorization_missing';
      readonly action: AcceptanceAction;
      readonly resource: string;
      readonly scope: string;
      readonly principal: string;
      readonly arbiter?: string;
      readonly reason: AuthorizationDenialReason;
    };

export interface SpecTargetSummary {
  readonly change: string;
  readonly capability: string;
  readonly requirement: string;
  readonly scenario?: string;
  readonly readers?: readonly string[];
  readonly valid: boolean;
}

export interface ReportTargetSummary {
  readonly artifactId: string;
  readonly version: string;
  readonly readers?: readonly string[];
  readonly valid: boolean;
}

export interface OrgSourceDocumentInput {
  readonly sourcePath: string;
  readonly content: string;
}

export interface LegacyBridgeValidationResult {
  readonly valid: boolean;
  readonly diagnostics: readonly ReasoningDiagnostic[];
}

export interface AcceptanceMaterial {
  readonly id: string;
  readonly kind: 'Criterion' | 'Evidence';
  readonly body: string;
}

export interface AcceptanceContractView {
  readonly upstreamAvailable: boolean;
  readonly specs: readonly SpecTargetSummary[];
  readonly reports: readonly ReportTargetSummary[];
}

export interface ResearchReadQuery {
  readonly principal: string;
  readonly arbiter: string;
  readonly policies: readonly AuthorizationPolicy[];
}

export interface AcceptanceProjectionResult {
  readonly materialId: string;
  readonly materialKind: 'Criterion' | 'Evidence';
  readonly links: readonly ParsedAcceptanceLink[];
}

export type AcceptanceLinkDiagnosticCode = 'unauthorized_target' | 'linked_target_unresolved';

export interface AuthorizedAcceptanceProjection {
  readonly materialId: string;
  readonly materialKind: 'Criterion' | 'Evidence';
  readonly authorizedSourceLinkCount: number;
  readonly diagnostics: readonly AcceptanceLinkDiagnosticCode[];
  readonly links: readonly {
    readonly link: ParsedAcceptanceLink;
    readonly linkId?: string;
    readonly canonicalTarget?: string;
    readonly targetKind?: 'spec' | 'report' | ResearchEntityType;
    readonly authorizationReachable: boolean;
    readonly resolution: 'resolved' | 'unresolved' | 'unauthorized';
    readonly diagnostic?: AcceptanceLinkDiagnosticCode;
    readonly valid?: boolean;
    readonly validityStatus?: 'valid' | 'invalid' | 'pending_review' | 'needs_reverification';
    readonly reasons?: readonly string[];
  }[];
}

export type AcceptanceMissingField =
  | 'upstream.contract'
  | 'research.validity'
  | 'verification.independent_judgment'
  | 'verification.completed_experiment'
  | 'verification.support_chain'
  | 'verification.authorization';

export interface ResearchValiditySummary {
  readonly valid: boolean;
  readonly diagnosticCount: number;
  readonly conclusionStatus?: 'valid' | 'pending_review' | 'needs_reverification';
  readonly conclusionReasons?: readonly string[];
}

export interface ResearchVerificationSummary {
  readonly conclusionId: string;
  readonly missingFields: readonly AcceptanceMissingField[];
  readonly independentJudgment: boolean;
  readonly completedExperiment: boolean;
  readonly supportChain: boolean;
  readonly authorization: boolean;
}

export interface ResearchAcceptanceSummary {
  readonly upstreamContract: {
    readonly change: string;
    readonly capability: string;
    readonly available: boolean;
  };
  readonly researchValidity: ResearchValiditySummary;
  readonly projections: readonly AuthorizedAcceptanceProjection[];
  readonly verification?: ResearchVerificationSummary;
  readonly legacyBridgeDiagnostics?: readonly ReasoningDiagnostic[];
  readonly settlement: 'not_settled';
}

export interface ResearchAcceptanceInput {
  readonly documents: readonly ResearchOrgDocument[];
  readonly events?: readonly ReasoningEvent[];
  readonly orgDocuments?: readonly OrgSourceDocumentInput[];
  readonly materials: readonly AcceptanceMaterial[];
  readonly contracts: AcceptanceContractView;
  readonly researchRead: ResearchReadQuery;
  readonly conclusionId?: string;
  readonly conclusionReuse?: {
    readonly query: AuthorizationQuery;
    readonly policies: readonly AuthorizationPolicy[];
  };
}

const ORG_LINK_REGEX = /\[\[([^[\]]+)(?:\]\[([^[\]]*))?\]\]/gu;

function nonEmpty(value: string): boolean {
  return value.trim().length > 0;
}

function parseUuid(value: string): string {
  const normalized = value.toLowerCase();
  return UUID_REGEX.test(normalized) ? normalized : '';
}

function parseLink(target: string): ParsedAcceptanceLink {
  if (target.startsWith('research:')) {
    const body = target.slice('research:'.length);
    const separator = body.indexOf(':');
    if (separator <= 0 || separator === body.length - 1) {
      return { kind: 'invalid', target, reason: 'invalid_research_target' };
    }
    const domainId = parseUuid(body.slice(0, separator));
    const entityId = parseUuid(body.slice(separator + 1));
    if (!domainId || !entityId) {
      return { kind: 'invalid', target, reason: 'invalid_research_target' };
    }
    return { kind: 'research', target, domainId, entityId };
  }

  if (target.startsWith('spec:')) {
    const sections = target.slice('spec:'.length).split(':');
    if (sections.length !== 3 && sections.length !== 4) {
      return { kind: 'invalid', target, reason: 'invalid_spec_target' };
    }
    if (sections.some((section) => !nonEmpty(section))) {
      return { kind: 'invalid', target, reason: 'invalid_spec_target' };
    }
    const [change, capability, requirement, scenario] = sections;
    return {
      kind: 'spec',
      target,
      change,
      capability,
      requirement,
      ...(scenario === undefined ? {} : { scenario }),
    };
  }

  if (target.startsWith('report:')) {
    const body = target.slice('report:'.length);
    const separator = body.lastIndexOf('@');
    if (separator <= 0 || separator === body.length - 1) {
      return { kind: 'invalid', target, reason: 'invalid_report_target' };
    }
    const artifactId = body.slice(0, separator);
    const version = body.slice(separator + 1);
    if (!nonEmpty(artifactId) || !nonEmpty(version)) {
      return { kind: 'invalid', target, reason: 'invalid_report_target' };
    }
    return { kind: 'report', target, artifactId, version };
  }

  return { kind: 'invalid', target, reason: 'unrecognized_target' };
}

export function parseAcceptanceLinks(body: string): ParsedAcceptanceLink[] {
  return [...body.matchAll(ORG_LINK_REGEX)].map((match) => parseLink(match[1]));
}

export function validateLegacyBridgeProperties(
  content: string,
  sourcePath: string
): LegacyBridgeValidationResult {
  const doc = new OrgDocument(content);
  const diagnostics: ReasoningDiagnostic[] = [];
  const visit = (headings: Heading[]): void => {
    for (const heading of headings) {
      const drawer = readOrgPropertyDrawer(doc, heading);
      if (drawer) {
        for (const property of drawer.properties) {
          if (!FORBIDDEN_LEGACY_BRIDGE_KEY_SET.has(property.key)) continue;
          diagnostics.push({
            code: 'unknown_property',
            message: `unknown property :${property.key}: is a removed legacy bridge key on '${heading.title}'`,
            sourcePath,
            line: property.line,
          });
        }
        for (const duplicate of drawer.duplicates) {
          if (!FORBIDDEN_LEGACY_BRIDGE_KEY_SET.has(duplicate)) continue;
          diagnostics.push({
            code: 'unknown_property',
            message: `unknown property :${duplicate}: is a removed legacy bridge key on '${heading.title}'`,
            sourcePath,
            line: heading.index + 1,
          });
        }
      }
      visit(heading.children);
    }
  };
  visit(doc.roots);
  return { valid: diagnostics.length === 0, diagnostics };
}

export function queryAuthorization(
  query: AuthorizationQuery,
  policies: readonly AuthorizationPolicy[]
): AuthorizationResult {
  const identifiers = {
    action: query.action,
    resource: query.resource,
    scope: query.scope,
    principal: query.principal,
  };
  if (!ACCEPTANCE_ACTION_SET.has(query.action)) {
    return { status: 'authorization_missing', ...identifiers, reason: 'action_unlisted' };
  }
  if (!nonEmpty(query.arbiter)) {
    return { status: 'authorization_missing', ...identifiers, reason: 'arbiter_missing' };
  }
  if (!nonEmpty(query.resource) || !nonEmpty(query.scope) || !nonEmpty(query.principal)) {
    return { status: 'authorization_missing', ...identifiers, arbiter: query.arbiter, reason: 'coverage_mismatch' };
  }

  let sawAction = false;
  let expired = false;
  let invalid = false;
  for (const policy of policies) {
    if (policy.action !== query.action) continue;
    sawAction = true;
    if (policy.resource !== query.resource) continue;
    if (!policy.scopes.includes(query.scope) || !policy.principals.includes(query.principal)) continue;
    if (!ISO_TIMESTAMP_REGEX.test(policy.expiresAt) || Number.isNaN(Date.parse(policy.expiresAt)) || !nonEmpty(policy.reference)) {
      invalid = true;
      continue;
    }
    if (Date.parse(policy.expiresAt) <= Date.now()) {
      expired = true;
      continue;
    }
    return {
      status: 'authorized',
      ...identifiers,
      arbiter: query.arbiter,
      expiresAt: policy.expiresAt,
      reference: policy.reference,
    };
  }

  return {
    status: 'authorization_missing',
    ...identifiers,
    arbiter: query.arbiter,
    ...(sawAction && invalid
      ? { reason: 'authorization_invalid' as const }
      : sawAction && expired
        ? { reason: 'authorization_expired' as const }
        : { reason: 'coverage_mismatch' as const }),
  };
}

function isReadable(document: ResearchOrgDocument, record: ResearchRecord, principal: string): boolean {
  return document.domain?.domainReaders.includes(principal) === true && record.readers.includes(principal);
}

function hasDomainReadAuthorization(researchRead: ResearchReadQuery, domainId: string): boolean {
  if (!nonEmpty(researchRead.principal) || !nonEmpty(researchRead.arbiter)) return false;
  return researchRead.policies.some(
    (policy) =>
      policy.action === 'research.read' &&
      policy.resource.toLowerCase() === domainId &&
      policy.principals.includes(researchRead.principal) &&
      ISO_TIMESTAMP_REGEX.test(policy.expiresAt) &&
      !Number.isNaN(Date.parse(policy.expiresAt)) &&
      Date.parse(policy.expiresAt) > Date.now() &&
      nonEmpty(policy.reference)
  );
}

function findDomainDocuments(
  documents: readonly ResearchOrgDocument[],
  domainId: string
): ResearchOrgDocument[] {
  return documents.filter((document) => document.domain?.domainId.toLowerCase() === domainId);
}

function findResearchTarget(
  documents: readonly ResearchOrgDocument[],
  domainId: string,
  entityId: string
): { document: ResearchOrgDocument; record: ResearchRecord } | undefined {
  for (const document of documents) {
    if (document.domain?.domainId.toLowerCase() !== domainId) continue;
    const record = document.records.find((candidate) => candidate.uuid.toLowerCase() === entityId);
    if (record && LINKABLE_RESEARCH_TYPES.has(record.type)) return { document, record };
  }
  return undefined;
}

function specSummaryMatches(
  summaries: readonly SpecTargetSummary[],
  link: Extract<ParsedAcceptanceLink, { kind: 'spec' }>
): SpecTargetSummary | undefined {
  return summaries.find(
    (summary) =>
      summary.change === link.change &&
      summary.capability === link.capability &&
      summary.requirement === link.requirement &&
      summary.scenario === link.scenario
  );
}

function projectAuthorizedLink(
  materialId: string,
  link: ParsedAcceptanceLink,
  input: ResearchAcceptanceInput,
  graph: ReasoningGraphResult
): Omit<AuthorizedAcceptanceProjection['links'][number], 'link'> {
  if (link.kind === 'invalid') {
    return {
      authorizationReachable: false,
      resolution: 'unresolved',
      diagnostic: 'linked_target_unresolved',
    };
  }

  if (link.kind === 'spec') {
    const summary = specSummaryMatches(input.contracts.specs, link);
    if (summary === undefined) {
      return {
        authorizationReachable: false,
        resolution: 'unresolved',
        diagnostic: 'linked_target_unresolved',
      };
    }
    if (summary.readers !== undefined && !summary.readers.includes(input.researchRead.principal)) {
      return {
        authorizationReachable: false,
        resolution: 'unauthorized',
        diagnostic: 'unauthorized_target',
      };
    }
    return {
      linkId: stableRelationUuid(materialId, 'linked', link.target),
      canonicalTarget: link.target,
      targetKind: 'spec',
      authorizationReachable: summary.valid,
      resolution: summary.valid ? 'resolved' : 'unresolved',
      ...(summary.valid ? {} : { diagnostic: 'linked_target_unresolved' as const }),
      valid: summary.valid,
      reasons: summary.valid ? [] : ['spec_target_invalid'],
    };
  }

  if (link.kind === 'report') {
    const summary = input.contracts.reports.find(
      (candidate) => candidate.artifactId === link.artifactId && candidate.version === link.version
    );
    if (summary === undefined) {
      return {
        authorizationReachable: false,
        resolution: 'unresolved',
        diagnostic: 'linked_target_unresolved',
      };
    }
    if (summary.readers !== undefined && !summary.readers.includes(input.researchRead.principal)) {
      return {
        authorizationReachable: false,
        resolution: 'unauthorized',
        diagnostic: 'unauthorized_target',
      };
    }
    return {
      linkId: stableRelationUuid(materialId, 'linked', link.target),
      canonicalTarget: link.target,
      targetKind: 'report',
      authorizationReachable: summary.valid,
      resolution: summary.valid ? 'resolved' : 'unresolved',
      ...(summary.valid ? {} : { diagnostic: 'linked_target_unresolved' as const }),
      valid: summary.valid,
      reasons: summary.valid ? [] : ['report_target_invalid'],
    };
  }

  if (!hasDomainReadAuthorization(input.researchRead, link.domainId)) {
    return {
      authorizationReachable: false,
      resolution: 'unauthorized',
      diagnostic: 'unauthorized_target',
    };
  }

  const domainDocuments = findDomainDocuments(input.documents, link.domainId);
  if (
    domainDocuments.length > 0 &&
    domainDocuments.every(
      (document) => document.domain?.domainReaders.includes(input.researchRead.principal) !== true
    )
  ) {
    return {
      authorizationReachable: false,
      resolution: 'unauthorized',
      diagnostic: 'unauthorized_target',
    };
  }

  const target = findResearchTarget(input.documents, link.domainId, link.entityId);
  if (target === undefined || !LINKABLE_RESEARCH_TYPES.has(target.record.type)) {
    return {
      authorizationReachable: false,
      resolution: 'unresolved',
      diagnostic: 'linked_target_unresolved',
    };
  }

  const authorization = queryAuthorization(
    {
      action: 'research.read',
      resource: link.domainId,
      scope: target.record.scope.join(','),
      principal: input.researchRead.principal,
      arbiter: input.researchRead.arbiter,
    },
    input.researchRead.policies
  );
  if (
    authorization.status !== 'authorized' ||
    !isReadable(target.document, target.record, input.researchRead.principal)
  ) {
    return {
      authorizationReachable: false,
      resolution: 'unauthorized',
      diagnostic: 'unauthorized_target',
    };
  }

  const canonicalTarget = `research:${link.domainId}:${link.entityId}`;
  const derivedStatus = graph.derivedStatuses.get(link.entityId);
  const targetDiagnostics = graph.diagnostics.filter(
    (diagnostic: ReasoningDiagnostic) => diagnostic.entityId === link.entityId
  );
  const validityStatus =
    !graph.valid || targetDiagnostics.length > 0
      ? 'invalid'
      : derivedStatus?.status === 'needs_reverification'
        ? 'needs_reverification'
        : derivedStatus?.status === 'pending_review'
          ? 'pending_review'
          : 'valid';
  return {
    linkId: stableRelationUuid(materialId, 'linked', canonicalTarget),
    canonicalTarget,
    targetKind: target.record.type,
    authorizationReachable: true,
    resolution: 'resolved',
    valid: graph.valid && targetDiagnostics.length === 0 && derivedStatus?.status !== 'needs_reverification',
    validityStatus,
    reasons: [
      ...targetDiagnostics.map((diagnostic) => diagnostic.code),
      ...(derivedStatus?.status === 'needs_reverification'
        ? ['needs_reverification']
        : derivedStatus?.status === 'pending_review'
          ? ['pending_review']
          : []),
    ],
  };
}

function projectAcceptanceMaterialsWithGraph(
  input: ResearchAcceptanceInput,
  graph: ReasoningGraphResult
): AuthorizedAcceptanceProjection[] {
  return input.materials.map((material) => {
    const links = parseAcceptanceLinks(material.body).map((link) => ({
      link,
      ...projectAuthorizedLink(material.id, link, input, graph),
    }));
    const diagnostics = [...new Set(
      links.flatMap((entry) => (entry.diagnostic === undefined ? [] : [entry.diagnostic]))
    )];
    return {
      materialId: material.id,
      materialKind: material.kind,
      authorizedSourceLinkCount: links.filter((entry) => entry.resolution === 'resolved').length,
      diagnostics,
      links,
    };
  });
}

export function projectAcceptanceMaterials(input: ResearchAcceptanceInput): AuthorizedAcceptanceProjection[] {
  const graph = validateReasoningGraph(input.documents, input.events ?? []);
  return projectAcceptanceMaterialsWithGraph(input, graph);
}

function referencedIds(raw: string | undefined): Set<string> {
  return new Set((raw ?? '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean));
}

function summarizeVerification(
  input: ResearchAcceptanceInput,
  graph: ReasoningGraphResult,
  researchValid: boolean
) {
  const conclusionId = input.conclusionId;
  if (conclusionId === undefined) return undefined;
  const normalizedId = conclusionId.toLowerCase();
  const conclusion = graph.entities.get(normalizedId);
  const derivedStatus = graph.derivedStatuses.get(normalizedId);
  const missingFields = new Set<AcceptanceMissingField>();

  if (input.contracts.upstreamAvailable === false) missingFields.add('upstream.contract');
  if (researchValid === false) missingFields.add('research.validity');
  if (conclusion?.type !== 'CONC') missingFields.add('verification.support_chain');

  const experimentId = conclusion?.properties.FROM?.split(',').map((value) => value.trim().toLowerCase()).find(
    (candidate) => graph.entities.get(candidate)?.type === 'EXP'
  );
  const experiment = experimentId === undefined ? undefined : graph.entities.get(experimentId);
  const judgments = [...graph.entities.values()].filter(
    (record) =>
      record.type === 'JUDGMENT' &&
      record.properties.TARGET?.toLowerCase() === normalizedId &&
      record.properties.VERDICT === 'support' &&
      nonEmpty(record.properties.JUDGE_ID) &&
      record.properties.JUDGE_ID !== conclusion?.properties.AUTHOR_ID &&
      record.properties.JUDGE_ID !== experiment?.properties.AUTHOR_ID
  );
  const independentJudgment = judgments.length > 0;
  if (!independentJudgment) missingFields.add('verification.independent_judgment');

  const completedExperiment = Boolean(
    experimentId &&
    experiment?.properties.STATE === 'completed' &&
    graph.events.get(experimentId)?.some((event) => event.state === 'completed')
  );
  if (!completedExperiment) missingFields.add('verification.completed_experiment');

  const supportChainFresh = derivedStatus === undefined || derivedStatus.status === 'valid';
  const supportChain = Boolean(
    conclusion &&
    conclusion.properties.HYP &&
    experimentId &&
    independentJudgment &&
    completedExperiment &&
    supportChainFresh &&
    judgments.some((judgment) => referencedIds(judgment.properties.EVIDENCE).has(experimentId))
  );
  if (!supportChain) missingFields.add('verification.support_chain');

  const authorization = input.conclusionReuse === undefined
    ? false
    : queryAuthorization(input.conclusionReuse.query, input.conclusionReuse.policies).status === 'authorized' &&
      input.conclusionReuse.query.action === 'conclusion.reuse' &&
      input.conclusionReuse.query.resource === normalizedId;
  if (!authorization) missingFields.add('verification.authorization');

  const order: AcceptanceMissingField[] = [
    'upstream.contract',
    'research.validity',
    'verification.independent_judgment',
    'verification.completed_experiment',
    'verification.support_chain',
    'verification.authorization',
  ];
  return {
    conclusionId: normalizedId,
    missingFields: order.filter((field) => missingFields.has(field)),
    independentJudgment,
    completedExperiment,
    supportChain,
    authorization,
  };
}

export function validateResearchAcceptance(input: ResearchAcceptanceInput): ResearchAcceptanceSummary {
  const graph = validateReasoningGraph(input.documents, input.events ?? []);
  const legacyBridgeDiagnostics = (input.orgDocuments ?? []).flatMap(
    (doc) => validateLegacyBridgeProperties(doc.content, doc.sourcePath).diagnostics
  );
  const researchValid = graph.valid && legacyBridgeDiagnostics.length === 0;
  const normalizedConclusionId = input.conclusionId?.toLowerCase();
  const derivedStatus = normalizedConclusionId === undefined ? undefined : graph.derivedStatuses.get(normalizedConclusionId);
  const researchValidity: ResearchValiditySummary = {
    valid: researchValid,
    diagnosticCount: graph.diagnostics.length + legacyBridgeDiagnostics.length,
    ...(derivedStatus === undefined ? {} : {
      conclusionStatus: derivedStatus.status,
      conclusionReasons: derivedStatus.reasons,
    }),
  };

  return {
    upstreamContract: {
      change: UPSTREAM_ACCEPTANCE_CONTRACT.change,
      capability: UPSTREAM_ACCEPTANCE_CONTRACT.capability,
      available: input.contracts.upstreamAvailable,
    },
    researchValidity,
    projections: projectAcceptanceMaterialsWithGraph(input, graph),
    verification: summarizeVerification(input, graph, researchValid),
    ...(legacyBridgeDiagnostics.length === 0 ? {} : { legacyBridgeDiagnostics }),
    settlement: 'not_settled',
  };
}
