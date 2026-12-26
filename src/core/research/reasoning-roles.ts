import {
  parseResearchSource,
  RESEARCH_ENTITY_TYPES,
  type ResearchEntityType,
  type ResearchRecord,
} from './org-entity-model.js';
import type { ReasoningEvent } from './reasoning-records.js';

export const CLAIM_CARRIER_TYPES: ReadonlySet<ResearchEntityType> = new Set([
  'DEF',
  'AXIOM',
  'OBS',
  'LEMMA',
  'HYP',
  'CONC',
]);

export const REASONING_ROLE_NAMES = [
  'CLAIM',
  'RULE',
  'DERIVATION',
  'CONTEXT',
  'VERIFICATION',
] as const;

export interface DerivationPath {
  readonly nodes: readonly string[];
  readonly edges: readonly { readonly from: string; readonly to: string; readonly relation: 'FROM' | 'ASSUMES' | 'BY' | 'HYP' }[];
  readonly experimentIds: readonly string[];
  readonly judgmentIds: readonly string[];
  readonly evidenceIds: readonly string[];
}

export interface ReasoningContextSummary {
  readonly scopes: readonly string[];
  readonly versions: readonly string[];
  readonly sources: readonly string[];
  readonly assumesIds: readonly string[];
}

export interface ReasoningVerificationSummary {
  readonly experimentIds: readonly string[];
  readonly judgmentIds: readonly string[];
  readonly evidenceIds: readonly string[];
  readonly eventIds: readonly string[];
  readonly grantsExecutionAuthority: false;
}

export interface ReasoningRoleClosureResult {
  readonly rootId: string;
  readonly valid: boolean;
  readonly reusable: boolean;
  readonly reasons: readonly string[];
  readonly claimIds: readonly string[];
  readonly ruleCarrierTypes: readonly ResearchEntityType[];
  readonly derivations: readonly DerivationPath[];
  readonly context: ReasoningContextSummary;
  readonly verification: ReasoningVerificationSummary;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const JUDGE_KINDS: ReadonlySet<string> = new Set(['ai', 'human', 'program']);
const SUPPORT_VERDICTS: ReadonlySet<string> = new Set(['support']);

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function parseUuidItems(raw: string | undefined): { ids: string[]; invalid: boolean } {
  if (raw === undefined || raw.trim() === '') return { ids: [], invalid: false };
  const parts = raw.split(',').map((item) => item.trim());
  const ids: string[] = [];
  for (const part of parts) {
    if (part === '' || !UUID_REGEX.test(normalizeUuid(part))) {
      return { ids: [], invalid: true };
    }
    ids.push(normalizeUuid(part));
  }
  return { ids, invalid: false };
}

function isIndependentJudgment(judgment: ResearchRecord, target: ResearchRecord): boolean {
  if (judgment.type !== 'JUDGMENT') return false;
  if (judgment.properties.AUTHOR_ID !== undefined) return false;
  if (!JUDGE_KINDS.has(judgment.properties.JUDGE_KIND ?? '')) return false;
  const judgeId = judgment.properties.JUDGE_ID;
  const targetAuthor = target.properties.AUTHOR_ID;
  if (!judgeId || !targetAuthor || judgeId === targetAuthor) return false;
  if (normalizeUuid(judgment.properties.TARGET ?? '') !== normalizeUuid(target.uuid)) return false;
  return SUPPORT_VERDICTS.has(judgment.properties.VERDICT ?? '');
}

/**
 * Evaluates Claim/Rule/Derivation/Context/Verification logical roles without
 * adding new entity types or collapsing distinct support paths.
 */
export function inspectReasoningRoleClosure(input: {
  readonly rootId: string;
  readonly records: readonly ResearchRecord[];
  readonly events?: readonly ReasoningEvent[];
}): ReasoningRoleClosureResult {
  const reasons: string[] = [];
  const roleTypeCollision = RESEARCH_ENTITY_TYPES.filter((type) =>
    (REASONING_ROLE_NAMES as readonly string[]).includes(type)
  );
  if (roleTypeCollision.length > 0) {
    reasons.push(`logical_role_as_entity_type:${roleTypeCollision.join(',')}`);
  }

  const byId = new Map<string, ResearchRecord>();
  for (const record of input.records) {
    byId.set(normalizeUuid(record.uuid), record);
  }
  const normalizedRoot = normalizeUuid(input.rootId);
  const root = byId.get(normalizedRoot);
  if (!root || !CLAIM_CARRIER_TYPES.has(root.type)) {
    reasons.push(`invalid_claim_root:${normalizedRoot}`);
    return {
      rootId: normalizedRoot,
      valid: false,
      reusable: false,
      reasons,
      claimIds: [],
      ruleCarrierTypes: [],
      derivations: [],
      context: { scopes: [], versions: [], sources: [], assumesIds: [] },
      verification: {
        experimentIds: [],
        judgmentIds: [],
        evidenceIds: [],
        eventIds: [],
        grantsExecutionAuthority: false,
      },
    };
  }

  const claimIds = new Set<string>();
  const ruleCarrierTypes = new Set<ResearchEntityType>();
  const scopes = new Set<string>();
  const versions = new Set<string>();
  const sources = new Set<string>();
  const assumesIds = new Set<string>();
  const experimentIds = new Set<string>();
  const judgmentIds = new Set<string>();
  const evidenceIds = new Set<string>();
  const eventIds = new Set<string>();
  const derivations: DerivationPath[] = [];

  const judgmentsByTarget = new Map<string, ResearchRecord[]>();
  for (const record of input.records) {
    if (record.type !== 'JUDGMENT') continue;
    const targetId = normalizeUuid(record.properties.TARGET ?? '');
    if (!UUID_REGEX.test(targetId)) continue;
    const list = judgmentsByTarget.get(targetId) ?? [];
    list.push(record);
    judgmentsByTarget.set(targetId, list);
  }

  const collectContext = (record: ResearchRecord): void => {
    ruleCarrierTypes.add(record.type);
    if (CLAIM_CARRIER_TYPES.has(record.type)) claimIds.add(normalizeUuid(record.uuid));
    for (const scope of record.scope) {
      if (scope.trim() !== '') scopes.add(scope);
    }
    const version = record.properties.VERSION?.trim();
    if (version) versions.add(version);
    if (Object.prototype.hasOwnProperty.call(record.properties, 'SOURCE')) {
      const raw = record.properties.SOURCE.trim();
      if (raw === '' || parseResearchSource(raw) === undefined) {
        reasons.push(`invalid_context_source:${normalizeUuid(record.uuid)}`);
      } else {
        sources.add(raw);
      }
    }
  };

  const traverse = (
    nodeId: string,
    nodes: readonly string[],
    edges: readonly DerivationPath['edges'][number][],
    visiting: Set<string>
  ): void => {
    if (visiting.has(nodeId)) {
      reasons.push(`cycle_detected:${nodeId}`);
      return;
    }
    const record = byId.get(nodeId);
    if (!record) {
      reasons.push(`dangling_reference:${nodeId}`);
      return;
    }
    collectContext(record);

    const outgoing: { relation: 'FROM' | 'ASSUMES' | 'BY' | 'HYP'; targetId: string }[] = [];
    for (const relation of ['FROM', 'ASSUMES', 'BY'] as const) {
      const parsed = parseUuidItems(record.properties[relation]);
      if (parsed.invalid) {
        reasons.push(`invalid_relation_value:${nodeId}:${relation}`);
        continue;
      }
      for (const targetId of parsed.ids) {
        if (relation === 'ASSUMES') assumesIds.add(targetId);
        outgoing.push({ relation, targetId });
      }
    }
    if (record.type === 'CONC' && record.properties.HYP !== undefined) {
      const parsed = parseUuidItems(record.properties.HYP);
      if (parsed.invalid) {
        reasons.push(`invalid_relation_value:${nodeId}:HYP`);
      } else {
        for (const targetId of parsed.ids) {
          if (!outgoing.some((edge) => edge.targetId === targetId)) {
            outgoing.push({ relation: 'HYP', targetId });
          }
        }
      }
    }

    const nextNodes = [...nodes, nodeId];
    if (outgoing.length === 0) {
      const pathExperiments = new Set<string>();
      const pathJudgments = new Set<string>();
      const pathEvidence = new Set<string>();
      for (const pathNodeId of nextNodes) {
        const pathRecord = byId.get(pathNodeId);
        if (!pathRecord) continue;
        if (pathRecord.type === 'EXP') {
          pathExperiments.add(pathNodeId);
          experimentIds.add(pathNodeId);
        }
        const matched = (judgmentsByTarget.get(pathNodeId) ?? []).filter((j) =>
          isIndependentJudgment(j, pathRecord)
        );
        for (const judgment of matched) {
          const jId = normalizeUuid(judgment.uuid);
          pathJudgments.add(jId);
          judgmentIds.add(jId);
          const ev = parseUuidItems(judgment.properties.EVIDENCE);
          if (!ev.invalid) {
            for (const evId of ev.ids) {
              pathEvidence.add(evId);
              evidenceIds.add(evId);
            }
          }
        }
      }
      derivations.push({
        nodes: nextNodes,
        edges,
        experimentIds: [...pathExperiments],
        judgmentIds: [...pathJudgments],
        evidenceIds: [...pathEvidence],
      });
      return;
    }

    visiting.add(nodeId);
    for (const edge of outgoing) {
      traverse(
        edge.targetId,
        nextNodes,
        [...edges, { from: nodeId, to: edge.targetId, relation: edge.relation }],
        visiting
      );
    }
    visiting.delete(nodeId);
  };

  traverse(normalizedRoot, [], [], new Set());

  for (const expId of experimentIds) {
    const exp = byId.get(expId);
    if (!exp || exp.properties.STATE !== 'completed') {
      reasons.push(`verification_experiment_not_completed:${expId}`);
    }
    for (const ev of input.events ?? []) {
      if (normalizeUuid(ev.entityId) === expId) {
        eventIds.add(normalizeUuid(ev.id));
      }
    }
  }

  if (scopes.size === 0 || (sources.size === 0 && assumesIds.size === 0)) {
    reasons.push('context_missing');
  }
  if (judgmentIds.size === 0 || evidenceIds.size === 0) {
    reasons.push('verification_missing');
  }
  const uniqueReasons = [...new Set(reasons)];
  const valid = uniqueReasons.length === 0;
  return {
    rootId: normalizedRoot,
    valid,
    reusable: valid,
    reasons: uniqueReasons,
    claimIds: [...claimIds],
    ruleCarrierTypes: [...ruleCarrierTypes],
    derivations,
    context: {
      scopes: [...scopes],
      versions: [...versions],
      sources: [...sources],
      assumesIds: [...assumesIds],
    },
    verification: {
      experimentIds: [...experimentIds],
      judgmentIds: [...judgmentIds],
      evidenceIds: [...evidenceIds],
      eventIds: [...eventIds],
      grantsExecutionAuthority: false,
    },
  };
}
