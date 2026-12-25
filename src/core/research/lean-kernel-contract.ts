import { createHash } from 'node:crypto';
import { z } from 'zod';
import { RESEARCH_ENTITY_TYPES, type ResearchEntityType } from './org-entity-model.js';

export const LEAN_KERNEL_CONTRACT_VERSION = 'lean-kernel-v1' as const;

export const LEAN_KERNEL_ENGINES = ['lean', 'datalog'] as const;
export type LeanKernelEngine = (typeof LEAN_KERNEL_ENGINES)[number];

export const LEAN_KERNEL_JUDGE_KINDS = ['ai', 'human', 'program'] as const;
export type LeanKernelJudgeKind = (typeof LEAN_KERNEL_JUDGE_KINDS)[number];

export const LEAN_KERNEL_VERDICTS = [
  'support',
  'refute',
  'inconclusive',
  'review_confirmed',
  'review_rejected',
] as const;
export type LeanKernelVerdict = (typeof LEAN_KERNEL_VERDICTS)[number];

export const LEAN_KERNEL_METADATA_KEYS = ['title', 'description'] as const;

export const LEAN_KERNEL_RELATION_KINDS = [
  'FROM',
  'ASSUMES',
  'BY',
  'REFUTES',
  'DOMAIN',
  'QUESTION',
  'HYP',
  'EXP',
  'ANSWER_FOR',
  'TARGET',
  'EVIDENCE',
  'REVIEW_OF',
] as const;
export type LeanKernelRelationKind = (typeof LEAN_KERNEL_RELATION_KINDS)[number];

export const LEAN_KERNEL_DIAGNOSTIC_CODES = [
  'invalid_contract',
  'invalid_contract_version',
  'invalid_engine',
  'engine_unavailable',
  'engine_version_mismatch',
  'engine_timeout',
  'engine_crashed',
  'invalid_response_schema',
  'snapshot_hash_mismatch',
  'unknown_metadata_key',
  'duplicate_entity_id',
  'duplicate_event_id',
  'duplicate_relation_id',
  'duplicate_axiom_id',
  'dangling_reference',
  'invalid_entity_type',
  'invalid_state',
  'invalid_relation',
  'missing_author_id',
  'judgment_not_independent',
  'invalid_verdict',
  'verification_missing',
  'verification_not_completed',
  'verification_archived',
  'undeclared_axiom',
  'axiom_scope_mismatch',
  'axiom_hash_mismatch',
  'scope_mismatch',
  'version_mismatch',
  'rule_failed',
] as const;
export type LeanKernelDiagnosticCode = (typeof LEAN_KERNEL_DIAGNOSTIC_CODES)[number];

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/u;

const UuidSchema = z.string().regex(UUID_REGEX, 'must be a UUID');
const NonEmptyStringSchema = z.string().min(1, 'must not be empty');
const Sha256HexSchema = z.string().regex(SHA256_HEX_REGEX, 'must be a 64-character lowercase SHA-256 hex digest');
const ScopeListSchema = z.array(NonEmptyStringSchema).min(1, 'scope must list at least one entry');

export const LeanKernelMetadataSchema = z.strictObject({
  title: z.string().optional(),
  description: z.string().optional(),
});
export type LeanKernelMetadata = z.infer<typeof LeanKernelMetadataSchema>;

const NonJudgmentEntityTypes = RESEARCH_ENTITY_TYPES.filter(
  (type): type is Exclude<ResearchEntityType, 'JUDGMENT'> => type !== 'JUDGMENT'
) as [Exclude<ResearchEntityType, 'JUDGMENT'>, ...Exclude<ResearchEntityType, 'JUDGMENT'>[]];

export const LeanKernelNonJudgmentEntitySchema = z.strictObject({
  id: UuidSchema,
  type: z.enum(NonJudgmentEntityTypes),
  scope: ScopeListSchema,
  version: NonEmptyStringSchema.optional(),
  author_id: NonEmptyStringSchema.optional(),
  state: NonEmptyStringSchema.optional(),
  domain_id: UuidSchema.optional(),
  metadata: LeanKernelMetadataSchema.optional(),
});
export type LeanKernelNonJudgmentEntity = z.infer<typeof LeanKernelNonJudgmentEntitySchema>;

// JUDGMENT carries only the org-entity-model fields; independence is derived from target author_id.
export const LeanKernelJudgmentSchema = z.strictObject({
  id: UuidSchema,
  type: z.literal('JUDGMENT'),
  judge_kind: z.enum(LEAN_KERNEL_JUDGE_KINDS),
  judge_id: NonEmptyStringSchema,
  target: UuidSchema,
  verdict: z.enum(LEAN_KERNEL_VERDICTS).optional(),
  evidence: z.array(UuidSchema).optional(),
  scope: ScopeListSchema,
  version: NonEmptyStringSchema.optional(),
  metadata: LeanKernelMetadataSchema.optional(),
});
export type LeanKernelJudgment = z.infer<typeof LeanKernelJudgmentSchema>;

export const LeanKernelEntitySchema = z.discriminatedUnion('type', [
  LeanKernelJudgmentSchema,
  LeanKernelNonJudgmentEntitySchema,
]);
export type LeanKernelEntity = z.infer<typeof LeanKernelEntitySchema>;

export const LeanKernelEventSchema = z.strictObject({
  id: UuidSchema,
  entity_id: UuidSchema,
  revision: z.number().int().positive(),
  event: NonEmptyStringSchema,
  state: NonEmptyStringSchema.optional(),
  metadata: LeanKernelMetadataSchema.optional(),
});
export type LeanKernelEvent = z.infer<typeof LeanKernelEventSchema>;

export const LeanKernelRelationSchema = z.strictObject({
  id: UuidSchema,
  kind: z.enum(LEAN_KERNEL_RELATION_KINDS),
  from: UuidSchema,
  to: UuidSchema,
  scope: ScopeListSchema.optional(),
  version: NonEmptyStringSchema.optional(),
  metadata: LeanKernelMetadataSchema.optional(),
});
export type LeanKernelRelation = z.infer<typeof LeanKernelRelationSchema>;

export const LeanKernelVerificationSchema = z.strictObject({
  id: UuidSchema,
  target_id: UuidSchema,
  exp_id: UuidSchema.optional(),
  judgment_id: UuidSchema.optional(),
  authorization_ref: NonEmptyStringSchema.optional(),
  scope: ScopeListSchema,
  version: NonEmptyStringSchema.optional(),
  metadata: LeanKernelMetadataSchema.optional(),
});
export type LeanKernelVerification = z.infer<typeof LeanKernelVerificationSchema>;

export const LeanKernelAxiomSchema = z.strictObject({
  id: NonEmptyStringSchema,
  declared_by: NonEmptyStringSchema,
  source: NonEmptyStringSchema,
  scope: ScopeListSchema,
  content_hash: Sha256HexSchema,
  metadata: LeanKernelMetadataSchema.optional(),
});
export type LeanKernelAxiom = z.infer<typeof LeanKernelAxiomSchema>;

export const LeanKernelQuerySchema = z.strictObject({
  id: NonEmptyStringSchema,
  rule_id: NonEmptyStringSchema,
  target_id: UuidSchema.optional(),
  required_axioms: z.array(NonEmptyStringSchema).optional(),
  scope: ScopeListSchema.optional(),
  version: NonEmptyStringSchema.optional(),
  metadata: LeanKernelMetadataSchema.optional(),
});
export type LeanKernelQuery = z.infer<typeof LeanKernelQuerySchema>;

export const LeanKernelOptionsSchema = z.strictObject({
  timeout_ms: z.number().int().positive(),
  fail_closed: z.literal(true),
});
export type LeanKernelOptions = z.infer<typeof LeanKernelOptionsSchema>;

export const LeanKernelDeploymentManifestSchema = z.strictObject({
  manifest_id: NonEmptyStringSchema,
  engine: z.enum(LEAN_KERNEL_ENGINES),
  engine_version: NonEmptyStringSchema,
  ruleset_hash: Sha256HexSchema,
  artifact_hash: Sha256HexSchema,
});
export type LeanKernelDeploymentManifest = z.infer<typeof LeanKernelDeploymentManifestSchema>;

const SnapshotPayloadShape = {
  contract_version: z.literal(LEAN_KERNEL_CONTRACT_VERSION),
  engine: z.enum(LEAN_KERNEL_ENGINES),
  engine_version: NonEmptyStringSchema,
  deployment_manifest: LeanKernelDeploymentManifestSchema,
  ruleset_hash: Sha256HexSchema,
  entities: z.array(LeanKernelEntitySchema),
  events: z.array(LeanKernelEventSchema),
  relations: z.array(LeanKernelRelationSchema),
  verification: z.array(LeanKernelVerificationSchema),
  axioms: z.array(LeanKernelAxiomSchema),
  queries: z.array(LeanKernelQuerySchema),
  options: LeanKernelOptionsSchema,
};

export const LeanKernelSnapshotPayloadSchema = z.strictObject(SnapshotPayloadShape);
export type LeanKernelSnapshotPayload = z.infer<typeof LeanKernelSnapshotPayloadSchema>;

export const LeanKernelRequestSchema = z.strictObject({
  ...SnapshotPayloadShape,
  snapshot_hash: Sha256HexSchema,
});
export type LeanKernelRequest = z.infer<typeof LeanKernelRequestSchema>;

export const LeanKernelDiagnosticSchema = z.strictObject({
  code: z.enum(LEAN_KERNEL_DIAGNOSTIC_CODES),
  message: NonEmptyStringSchema,
  entity_id: NonEmptyStringSchema.optional(),
  relation_id: NonEmptyStringSchema.optional(),
  rule_id: NonEmptyStringSchema.optional(),
});
export type LeanKernelDiagnostic = z.infer<typeof LeanKernelDiagnosticSchema>;

export const LeanKernelAxiomAuditSchema = z.strictObject({
  axiom_list_hash: Sha256HexSchema,
  declared_axioms: z.array(NonEmptyStringSchema),
  used_axioms: z.array(NonEmptyStringSchema),
  undeclared_axioms: z.array(NonEmptyStringSchema),
  duplicate_axioms: z.array(NonEmptyStringSchema),
  scope_mismatched_axioms: z.array(NonEmptyStringSchema),
  hash_mismatched_axioms: z.array(NonEmptyStringSchema),
  passed: z.boolean(),
});
export type LeanKernelAxiomAudit = z.infer<typeof LeanKernelAxiomAuditSchema>;

export const LeanKernelResponseSchema = z.strictObject({
  accepted: z.boolean(),
  diagnostics: z.array(LeanKernelDiagnosticSchema),
  checked_rules: z.array(NonEmptyStringSchema),
  engine_version: NonEmptyStringSchema,
  axiom_audit: LeanKernelAxiomAuditSchema,
  elapsed_ms: z.number().nonnegative(),
});
export type LeanKernelResponse = z.infer<typeof LeanKernelResponseSchema>;

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      // Metadata (title/description) is display-only and excluded from hashing and rule inputs.
      if (key === 'metadata' || key === 'snapshot_hash') continue;
      if (record[key] === undefined) continue;
      sorted[key] = canonicalizeValue(record[key]);
    }
    return sorted;
  }
  return value;
}

function sortById<T extends { id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function canonicalSerializeKernelValue(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function computeAxiomListHash(axioms: readonly LeanKernelAxiom[]): string {
  const canonical = sortById(axioms).map((axiom) => ({
    id: axiom.id,
    declared_by: axiom.declared_by,
    source: axiom.source,
    scope: [...axiom.scope].sort(),
    content_hash: axiom.content_hash,
  }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function computeKernelSnapshotHash(
  snapshot: LeanKernelSnapshotPayload | LeanKernelRequest
): string {
  const normalized = {
    contract_version: snapshot.contract_version,
    engine: snapshot.engine,
    engine_version: snapshot.engine_version,
    deployment_manifest: snapshot.deployment_manifest,
    ruleset_hash: snapshot.ruleset_hash,
    entities: sortById(snapshot.entities),
    events: sortById(snapshot.events),
    relations: sortById(snapshot.relations),
    verification: sortById(snapshot.verification),
    axioms: sortById(snapshot.axioms),
    queries: sortById(snapshot.queries),
    options: snapshot.options,
  };
  return createHash('sha256').update(canonicalSerializeKernelValue(normalized)).digest('hex');
}

export function buildKernelRequest(payload: LeanKernelSnapshotPayload): LeanKernelRequest {
  const parsed = LeanKernelSnapshotPayloadSchema.parse(payload);
  return {
    ...parsed,
    snapshot_hash: computeKernelSnapshotHash(parsed),
  };
}

export type JudgmentIndependenceResult =
  | { readonly ok: true; readonly independent: boolean }
  | { readonly ok: false; readonly code: 'dangling_reference' | 'missing_author_id'; readonly message: string };

export function deriveJudgmentIndependence(
  judgment: LeanKernelJudgment,
  target: LeanKernelEntity | undefined
): JudgmentIndependenceResult {
  if (!target) {
    return {
      ok: false,
      code: 'dangling_reference',
      message: `JUDGMENT '${judgment.id}' target '${judgment.target}' does not exist`,
    };
  }
  if (target.type === 'JUDGMENT' || !target.author_id) {
    return {
      ok: false,
      code: 'missing_author_id',
      message: `JUDGMENT '${judgment.id}' target '${target.id}' is missing author_id`,
    };
  }
  return { ok: true, independent: judgment.judge_id !== target.author_id };
}

function emptyAxiomAudit(axioms: readonly LeanKernelAxiom[] = []): LeanKernelAxiomAudit {
  return {
    axiom_list_hash: computeAxiomListHash(axioms),
    declared_axioms: sortById(axioms).map((axiom) => axiom.id),
    used_axioms: [],
    undeclared_axioms: [],
    duplicate_axioms: [],
    scope_mismatched_axioms: [],
    hash_mismatched_axioms: [],
    passed: false,
  };
}

function mapZodIssueToDiagnostic(issue: z.ZodIssue): LeanKernelDiagnostic {
  const path = issue.path.map(String);
  const last = path[path.length - 1];
  if (path.includes('metadata') && issue.code === 'unrecognized_keys') {
    return {
      code: 'unknown_metadata_key',
      message: `disallowed metadata keys: ${issue.keys.join(', ')} (only ${LEAN_KERNEL_METADATA_KEYS.join(', ')} are allowed)`,
    };
  }
  if (last === 'contract_version') {
    return { code: 'invalid_contract_version', message: `contract_version: ${issue.message}` };
  }
  if (last === 'engine') {
    return { code: 'invalid_engine', message: `engine: ${issue.message}` };
  }
  if (last === 'verdict') {
    return { code: 'invalid_verdict', message: `verdict: ${issue.message}` };
  }
  return {
    code: 'invalid_contract',
    message: path.length > 0 ? `${path.join('.')}: ${issue.message}` : issue.message,
  };
}

function scopesOverlap(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  return b.some((item) => setA.has(item));
}

export function failClosedEngineResponse(
  engineVersion: string,
  code: 'engine_unavailable' | 'engine_version_mismatch' | 'engine_timeout' | 'engine_crashed' | 'invalid_response_schema',
  message: string,
  options: { axioms?: readonly LeanKernelAxiom[]; elapsedMs?: number } = {}
): LeanKernelResponse {
  return {
    accepted: false,
    diagnostics: [{ code, message }],
    checked_rules: [],
    engine_version: engineVersion || 'unknown',
    axiom_audit: emptyAxiomAudit(options.axioms),
    elapsed_ms: options.elapsedMs ?? 0,
  };
}

export function validateKernelResponse(raw: unknown): LeanKernelResponse {
  const parsed = LeanKernelResponseSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const details = parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`).join('; ');
  return failClosedEngineResponse('unknown', 'invalid_response_schema', `invalid kernel response schema: ${details}`);
}

export function validateKernelRequest(
  raw: unknown,
  options: { expectedAxiomListHash?: string } = {}
): LeanKernelResponse {
  const startedAt = Date.now();
  const parsed = LeanKernelRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      accepted: false,
      diagnostics: parsed.error.issues.map(mapZodIssueToDiagnostic),
      checked_rules: [],
      engine_version:
        raw !== null && typeof raw === 'object' && typeof (raw as Record<string, unknown>).engine_version === 'string'
          ? ((raw as Record<string, unknown>).engine_version as string) || 'unknown'
          : 'unknown',
      axiom_audit: emptyAxiomAudit(),
      elapsed_ms: Date.now() - startedAt,
    };
  }

  const request = parsed.data;
  const diagnostics: LeanKernelDiagnostic[] = [];
  const checkedRules = new Set<string>();

  checkedRules.add('snapshot_hash');
  const computedHash = computeKernelSnapshotHash(request);
  if (request.snapshot_hash !== computedHash) {
    diagnostics.push({
      code: 'snapshot_hash_mismatch',
      message: `snapshot_hash '${request.snapshot_hash}' does not match computed hash '${computedHash}'`,
      rule_id: 'snapshot_hash',
    });
  }

  checkedRules.add('deployment_manifest');
  if (
    request.deployment_manifest.engine !== request.engine ||
    request.deployment_manifest.engine_version !== request.engine_version ||
    request.deployment_manifest.ruleset_hash !== request.ruleset_hash
  ) {
    diagnostics.push({
      code: 'engine_version_mismatch',
      message: `deployment manifest (${request.deployment_manifest.engine}@${request.deployment_manifest.engine_version}, ruleset ${request.deployment_manifest.ruleset_hash}) disagrees with request (${request.engine}@${request.engine_version}, ruleset ${request.ruleset_hash})`,
      rule_id: 'deployment_manifest',
    });
  }

  checkedRules.add('unique_ids');
  const entities = new Map<string, LeanKernelEntity>();
  for (const entity of request.entities) {
    const id = normalizeUuid(entity.id);
    if (entities.has(id)) {
      diagnostics.push({
        code: 'duplicate_entity_id',
        message: `duplicate entity UUID '${id}'`,
        entity_id: id,
        rule_id: 'unique_ids',
      });
      continue;
    }
    entities.set(id, entity);
  }

  const seenEvents = new Set<string>();
  for (const event of request.events) {
    const id = normalizeUuid(event.id);
    if (seenEvents.has(id)) {
      diagnostics.push({
        code: 'duplicate_event_id',
        message: `duplicate event UUID '${id}'`,
        entity_id: normalizeUuid(event.entity_id),
        rule_id: 'unique_ids',
      });
      continue;
    }
    seenEvents.add(id);
    if (!entities.has(normalizeUuid(event.entity_id))) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `event '${id}' references missing entity '${event.entity_id}'`,
        entity_id: normalizeUuid(event.entity_id),
        rule_id: 'referential_integrity',
      });
    }
  }

  const seenRelations = new Set<string>();
  checkedRules.add('referential_integrity');
  checkedRules.add('relation_types');
  for (const relation of request.relations) {
    const id = normalizeUuid(relation.id);
    if (seenRelations.has(id)) {
      diagnostics.push({
        code: 'duplicate_relation_id',
        message: `duplicate relation UUID '${id}'`,
        relation_id: id,
        rule_id: 'unique_ids',
      });
      continue;
    }
    seenRelations.add(id);
    const fromEntity = entities.get(normalizeUuid(relation.from));
    const toEntity = entities.get(normalizeUuid(relation.to));
    if (!fromEntity) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `relation '${id}' source '${relation.from}' does not exist`,
        relation_id: id,
        rule_id: 'referential_integrity',
      });
    }
    if (!toEntity) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `relation '${id}' target '${relation.to}' does not exist`,
        relation_id: id,
        rule_id: 'referential_integrity',
      });
    }
    if (fromEntity && toEntity) {
      if (relation.kind === 'BY' && (fromEntity.type !== 'HYP' || toEntity.type !== 'EXP')) {
        diagnostics.push({
          code: 'invalid_relation',
          message: `BY relation '${id}' must connect HYP to EXP, got ${fromEntity.type} -> ${toEntity.type}`,
          relation_id: id,
          rule_id: 'relation_types',
        });
      }
      if (
        relation.kind === 'REFUTES' &&
        ((fromEntity.type !== 'OBS' && fromEntity.type !== 'HYP') ||
          (toEntity.type !== 'HYP' && toEntity.type !== 'AXIOM'))
      ) {
        diagnostics.push({
          code: 'invalid_relation',
          message: `REFUTES relation '${id}' must connect OBS|HYP to HYP|AXIOM, got ${fromEntity.type} -> ${toEntity.type}`,
          relation_id: id,
          rule_id: 'relation_types',
        });
      }
    }
  }

  checkedRules.add('axiom_audit');
  const axiomMap = new Map<string, LeanKernelAxiom>();
  const duplicateAxioms = new Set<string>();
  for (const axiom of request.axioms) {
    if (axiomMap.has(axiom.id)) {
      duplicateAxioms.add(axiom.id);
      diagnostics.push({
        code: 'duplicate_axiom_id',
        message: `duplicate axiom declaration '${axiom.id}'`,
        rule_id: 'axiom_audit',
      });
      continue;
    }
    axiomMap.set(axiom.id, axiom);
  }
  const axiomListHash = computeAxiomListHash(request.axioms);
  const hashMismatchedAxioms: string[] = [];
  if (options.expectedAxiomListHash !== undefined && axiomListHash !== options.expectedAxiomListHash) {
    hashMismatchedAxioms.push(axiomListHash);
    diagnostics.push({
      code: 'axiom_hash_mismatch',
      message: `axiom_list_hash '${axiomListHash}' does not match expected '${options.expectedAxiomListHash}'`,
      rule_id: 'axiom_audit',
    });
  }

  const usedAxioms = new Set<string>();
  const undeclaredAxioms = new Set<string>();
  const scopeMismatchedAxioms = new Set<string>();
  for (const query of request.queries) {
    for (const axiomId of query.required_axioms ?? []) {
      usedAxioms.add(axiomId);
      const declared = axiomMap.get(axiomId);
      if (!declared) {
        undeclaredAxioms.add(axiomId);
        diagnostics.push({
          code: 'undeclared_axiom',
          message: `query '${query.id}' requires undeclared axiom '${axiomId}'`,
          rule_id: query.rule_id,
        });
        continue;
      }
      if (query.scope && !scopesOverlap(query.scope, declared.scope)) {
        scopeMismatchedAxioms.add(axiomId);
        diagnostics.push({
          code: 'axiom_scope_mismatch',
          message: `axiom '${axiomId}' scope does not cover query '${query.id}' scope`,
          rule_id: query.rule_id,
        });
      }
    }
  }

  const axiomAudit: LeanKernelAxiomAudit = {
    axiom_list_hash: axiomListHash,
    declared_axioms: [...axiomMap.keys()].sort(),
    used_axioms: [...usedAxioms].sort(),
    undeclared_axioms: [...undeclaredAxioms].sort(),
    duplicate_axioms: [...duplicateAxioms].sort(),
    scope_mismatched_axioms: [...scopeMismatchedAxioms].sort(),
    hash_mismatched_axioms: hashMismatchedAxioms,
    passed:
      duplicateAxioms.size === 0 &&
      undeclaredAxioms.size === 0 &&
      scopeMismatchedAxioms.size === 0 &&
      hashMismatchedAxioms.length === 0,
  };

  checkedRules.add('judgment_contract');
  for (const entity of request.entities) {
    if (entity.type !== 'JUDGMENT') continue;
    const target = entities.get(normalizeUuid(entity.target));
    if (!target) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `JUDGMENT '${entity.id}' target '${entity.target}' does not exist`,
        entity_id: normalizeUuid(entity.id),
        rule_id: 'judgment_contract',
      });
    }
    for (const evId of entity.evidence ?? []) {
      if (!entities.has(normalizeUuid(evId))) {
        diagnostics.push({
          code: 'dangling_reference',
          message: `JUDGMENT '${entity.id}' evidence '${evId}' does not exist`,
          entity_id: normalizeUuid(entity.id),
          rule_id: 'judgment_contract',
        });
      }
    }
  }

  const verificationByTarget = new Map<string, LeanKernelVerification[]>();
  for (const entry of request.verification) {
    const targetId = normalizeUuid(entry.target_id);
    if (!entities.has(targetId)) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `verification '${entry.id}' target '${entry.target_id}' does not exist`,
        entity_id: targetId,
        rule_id: 'verification_integrity',
      });
    }
    if (entry.exp_id && !entities.has(normalizeUuid(entry.exp_id))) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `verification '${entry.id}' exp '${entry.exp_id}' does not exist`,
        entity_id: normalizeUuid(entry.exp_id),
        rule_id: 'verification_integrity',
      });
    }
    if (entry.judgment_id && !entities.has(normalizeUuid(entry.judgment_id))) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `verification '${entry.id}' judgment '${entry.judgment_id}' does not exist`,
        entity_id: normalizeUuid(entry.judgment_id),
        rule_id: 'verification_integrity',
      });
    }
    let list = verificationByTarget.get(targetId);
    if (!list) {
      list = [];
      verificationByTarget.set(targetId, list);
    }
    list.push(entry);
  }

  for (const query of request.queries) {
    checkedRules.add(query.rule_id);
    if (
      query.rule_id !== 'hyp_confirm' &&
      query.rule_id !== 'hyp_refute' &&
      query.rule_id !== 'verification_required'
    ) {
      continue;
    }
    if (!query.target_id) {
      diagnostics.push({
        code: 'verification_missing',
        message: `query '${query.id}' (${query.rule_id}) requires target_id`,
        rule_id: query.rule_id,
      });
      continue;
    }
    const targetId = normalizeUuid(query.target_id);
    if (!entities.has(targetId)) {
      diagnostics.push({
        code: 'dangling_reference',
        message: `query '${query.id}' target '${query.target_id}' does not exist`,
        entity_id: targetId,
        rule_id: query.rule_id,
      });
      continue;
    }
    const records = verificationByTarget.get(targetId) ?? [];
    if (records.length === 0) {
      diagnostics.push({
        code: 'verification_missing',
        message: `query '${query.id}' (${query.rule_id}) lacks verification for target '${targetId}'`,
        entity_id: targetId,
        rule_id: query.rule_id,
      });
      continue;
    }
    const requiredVerdict: LeanKernelVerdict | undefined =
      query.rule_id === 'hyp_confirm' ? 'support' : query.rule_id === 'hyp_refute' ? 'refute' : undefined;

    for (const ver of records) {
      if (query.scope && !scopesOverlap(query.scope, ver.scope)) {
        diagnostics.push({
          code: 'scope_mismatch',
          message: `verification '${ver.id}' scope does not match query '${query.id}' scope`,
          entity_id: targetId,
          rule_id: query.rule_id,
        });
      }
      if (query.version && ver.version && query.version !== ver.version) {
        diagnostics.push({
          code: 'version_mismatch',
          message: `verification '${ver.id}' version '${ver.version}' does not match query '${query.id}' version '${query.version}'`,
          entity_id: targetId,
          rule_id: query.rule_id,
        });
      }
      if (ver.exp_id) {
        const exp = entities.get(normalizeUuid(ver.exp_id));
        if (exp && exp.type === 'EXP') {
          if (exp.state === 'archived') {
            diagnostics.push({
              code: 'verification_archived',
              message: `EXP '${exp.id}' is archived and cannot serve as judging verification`,
              entity_id: normalizeUuid(exp.id),
              rule_id: query.rule_id,
            });
          } else if (exp.state !== 'completed') {
            diagnostics.push({
              code: 'verification_not_completed',
              message: `EXP '${exp.id}' is in state '${exp.state ?? 'unset'}', expected 'completed'`,
              entity_id: normalizeUuid(exp.id),
              rule_id: query.rule_id,
            });
          }
        }
      }
      if (ver.judgment_id) {
        const judgmentEntity = entities.get(normalizeUuid(ver.judgment_id));
        if (!judgmentEntity || judgmentEntity.type !== 'JUDGMENT') {
          diagnostics.push({
            code: 'verification_missing',
            message: `verification '${ver.id}' judgment '${ver.judgment_id}' must reference a JUDGMENT entity`,
            entity_id: normalizeUuid(ver.judgment_id),
            rule_id: query.rule_id,
          });
          continue;
        }
        const independence = deriveJudgmentIndependence(
          judgmentEntity,
          entities.get(normalizeUuid(judgmentEntity.target))
        );
        if (!independence.ok) {
          diagnostics.push({
            code: independence.code,
            message: independence.message,
            entity_id: normalizeUuid(judgmentEntity.id),
            rule_id: query.rule_id,
          });
        } else if (!independence.independent) {
          diagnostics.push({
            code: 'judgment_not_independent',
            message: `JUDGMENT '${judgmentEntity.id}' judge_id '${judgmentEntity.judge_id}' matches target author_id`,
            entity_id: normalizeUuid(judgmentEntity.id),
            rule_id: query.rule_id,
          });
        }
        if (judgmentEntity.verdict === undefined) {
          diagnostics.push({
            code: 'invalid_verdict',
            message: `JUDGMENT '${judgmentEntity.id}' is missing verdict`,
            entity_id: normalizeUuid(judgmentEntity.id),
            rule_id: query.rule_id,
          });
        } else if (requiredVerdict !== undefined && judgmentEntity.verdict !== requiredVerdict) {
          diagnostics.push({
            code: 'rule_failed',
            message: `JUDGMENT '${judgmentEntity.id}' verdict '${judgmentEntity.verdict}' does not satisfy ${query.rule_id} (expected '${requiredVerdict}')`,
            entity_id: normalizeUuid(judgmentEntity.id),
            rule_id: query.rule_id,
          });
        }
      } else if (requiredVerdict !== undefined) {
        diagnostics.push({
          code: 'verification_missing',
          message: `query '${query.id}' (${query.rule_id}) requires a JUDGMENT in verification '${ver.id}'`,
          entity_id: targetId,
          rule_id: query.rule_id,
        });
      }
    }
  }

  return {
    accepted: diagnostics.length === 0,
    diagnostics,
    checked_rules: [...checkedRules],
    engine_version: request.engine_version,
    axiom_audit: axiomAudit,
    elapsed_ms: Date.now() - startedAt,
  };
}
