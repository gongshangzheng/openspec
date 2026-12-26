import { describe, expect, it } from 'vitest';

import { projectAcceptanceMaterials } from '../../../src/core/research/acceptance-mapping.js';
import type { ResearchOrgDocument } from '../../../src/core/research/org-entity-model.js';
import { queryReasoningDiagnostics } from '../../../src/core/research/reasoning-diagnostics.js';
import {
  buildMergedResearchView,
  createReasoningEvent,
  declaredResearchClosureRoots,
  evaluateResearchClosure,
  parseReasoningDocument,
  ReasoningValidationError,
  validateReasoningGraph,
  type ReasoningEvent,
} from '../../../src/core/research/reasoning-records.js';

const DOMAIN_ID = '10000000-0000-4000-8000-000000000001';
const QUESTION_ID = '10000000-0000-4000-8000-000000000002';
const DEF_ID = '10000000-0000-4000-8000-000000000003';
const AXIOM_ID = '10000000-0000-4000-8000-000000000004';
const HYP_ID = '10000000-0000-4000-8000-000000000005';
const HYP_OPEN_ID = '10000000-0000-4000-8000-000000000006';
const HYP_REFUTER_ID = '10000000-0000-4000-8000-000000000007';
const HYP_B_ID = '10000000-0000-4000-8000-000000000008';
const EXP_ID = '10000000-0000-4000-8000-000000000009';
const EXP_PLANNED_ID = '10000000-0000-4000-8000-00000000000a';
const OBS_1_ID = '10000000-0000-4000-8000-000000000010';
const OBS_2_ID = '10000000-0000-4000-8000-000000000011';
const OBS_3_ID = '10000000-0000-4000-8000-000000000012';
const OBS_4_ID = '10000000-0000-4000-8000-000000000013';
const OBS_ANOM_1_ID = '10000000-0000-4000-8000-000000000014';
const OBS_ANOM_2_ID = '10000000-0000-4000-8000-000000000015';
const LEMMA_ID = '10000000-0000-4000-8000-000000000020';
const CONC_ID = '10000000-0000-4000-8000-000000000021';
const CONC_2_ID = '10000000-0000-4000-8000-000000000022';
const CONC_OPEN_ID = '10000000-0000-4000-8000-000000000023';
const CONC_HYP_PROP_ID = '10000000-0000-4000-8000-000000000024';
const JUDGMENT_1_ID = '10000000-0000-4000-8000-000000000030';
const JUDGMENT_2_ID = '10000000-0000-4000-8000-000000000031';
const MISSING_ID = '10000000-0000-4000-8000-000000000099';
const EVENT_1_ID = '20000000-0000-4000-8000-000000000001';
const EVENT_2_ID = '20000000-0000-4000-8000-000000000002';
const EVENT_3_ID = '20000000-0000-4000-8000-000000000003';
const EVENT_4_ID = '20000000-0000-4000-8000-000000000004';

const READERS = 'owner,research-agent';
const SCOPE_A = 'lab-a/h100-count';
const SCOPE_B = 'lab-b/h100-count';
const ENV_SCOPE_A = 'lab-a/env/exp-4028';
const ENV_SCOPE_B = 'lab-b/env/exp-4028';
const SOURCE_A1 = 'repo:infra:inventory-a.yaml@rev1';
const SOURCE_A2 = 'repo:infra:inventory-a.yaml@rev2';
const SOURCE_B1 = 'repo:infra:inventory-b.yaml@rev1';

function docHeader(): string {
  return [
    '#+TYP_TODO: QUESTION DEF AXIOM HYP EXP OBS LEMMA CONC JUDGMENT',
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: 1',
    `#+DOMAIN_SCOPE: ${SCOPE_A}`,
    `#+DOMAIN_READERS: ${READERS}`,
  ].join('\n');
}

function node(type: string, title: string, properties: Record<string, string>): string {
  return [
    `* ${type} ${title}`,
    ':PROPERTIES:',
    ...Object.entries(properties).map(([key, value]) => `:${key}: ${value}`),
    ':END:',
  ].join('\n');
}

function questionNode(scope = SCOPE_A): string {
  return node('QUESTION', 'Primary question', {
    ID: QUESTION_ID,
    DOMAIN_ID,
    QUESTION: 'Does the change preserve the measured invariant?',
    METRIC_REF: DEF_ID,
    STOP_CONDITION: 'sample threshold reached',
    VERSION: '1',
    SCOPE: scope,
    READERS,
  });
}

function baseChainNodes(): string[] {
  return [
    questionNode(),
    node('DEF', 'Primary metric', {
      ID: DEF_ID,
      SOURCE: 'repo:eval:metrics.org@rev1',
      SCOPE: SCOPE_A,
      READERS,
    }),
    node('AXIOM', 'Stable baseline axiom', {
      ID: AXIOM_ID,
      SCOPE: SCOPE_A,
      READERS,
    }),
    node('EXP', 'Completed verification run', {
      ID: EXP_ID,
      STATE: 'completed',
      HYP: HYP_ID,
      AUTHOR_ID: 'exp-agent@1',
      SOURCE: 'artifact:run-1@v1',
      SCOPE: SCOPE_A,
      READERS,
    }),
    node('HYP', 'Confirmed hypothesis', {
      ID: HYP_ID,
      STATE: 'confirmed',
      QUESTION: QUESTION_ID,
      AUTHOR_ID: 'research-agent@1',
      FROM: DEF_ID,
      ASSUMES: AXIOM_ID,
      BY: EXP_ID,
      SCOPE: SCOPE_A,
      READERS,
    }),
    node('LEMMA', 'Intermediate lemma', {
      ID: LEMMA_ID,
      FROM: HYP_ID,
      SCOPE: SCOPE_A,
      READERS,
    }),
    node('CONC', 'Published conclusion', {
      ID: CONC_ID,
      FROM: LEMMA_ID,
      ANSWER_FOR: QUESTION_ID,
      ANSWER_KIND: 'accepted',
      SCOPE: SCOPE_A,
      READERS,
    }),
  ];
}

function makeDoc(nodes: string[], sourcePath: string): ResearchOrgDocument {
  return parseReasoningDocument([docHeader(), ...nodes].join('\n\n'), sourcePath);
}

function refutingAnomalyNodes(options: {
  obsId: string;
  judgmentId: string;
  targetId: string;
  readers?: string;
  scope?: string;
}): string[] {
  const readers = options.readers ?? READERS;
  const scope = options.scope ?? SCOPE_A;
  return [
    node('OBS', 'Reviewed anomaly observation', {
      ID: options.obsId,
      ATTR: 'anomaly',
      AUTHOR_ID: 'obs-agent@1',
      SOURCE: 'artifact:anomaly@v1',
      OBSERVED_AT: '2026-12-10T09:00:00Z',
      REFUTES: options.targetId,
      SCOPE: scope,
      READERS: readers,
    }),
    node('JUDGMENT', 'Independent anomaly review', {
      ID: options.judgmentId,
      JUDGE_KIND: 'human',
      JUDGE_ID: 'owner',
      TARGET: options.obsId,
      REVIEW_OF: options.obsId,
      VERDICT: 'review_confirmed',
      EVIDENCE: DEF_ID,
      SCOPE: scope,
      READERS: readers,
    }),
  ];
}

describe('dependency closure and open assumption boundary', () => {
  it('separates full-graph validity from an unsettled publication closure and ignores unrelated open assumptions', () => {
    const doc = makeDoc(
      [
        ...baseChainNodes(),
        node('HYP', 'Unrelated open hypothesis', {
          ID: HYP_OPEN_ID,
          STATE: 'open',
          QUESTION: QUESTION_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('EXP', 'Unrelated planned experiment', {
          ID: EXP_PLANNED_ID,
          STATE: 'planned',
          HYP: HYP_OPEN_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('CONC', 'Unsettled conclusion', {
          ID: CONC_OPEN_ID,
          FROM: HYP_OPEN_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
      ],
      'closure-boundary.org'
    );
    const events: readonly ReasoningEvent[] = [
      createReasoningEvent([], { id: EVENT_1_ID, entityId: HYP_ID, revision: 1, event: 'record_created', state: 'confirmed' }),
      createReasoningEvent([], { id: EVENT_2_ID, entityId: EXP_ID, revision: 1, event: 'record_created', state: 'completed' }),
      createReasoningEvent([], { id: EVENT_3_ID, entityId: HYP_OPEN_ID, revision: 1, event: 'record_created', state: 'open' }),
      createReasoningEvent([], { id: EVENT_4_ID, entityId: EXP_PLANNED_ID, revision: 1, event: 'record_created', state: 'planned' }),
    ];

    const graph = validateReasoningGraph([doc], events);
    expect(graph.valid).toBe(true);
    expect(declaredResearchClosureRoots(graph)).toEqual([CONC_ID]);

    const publishedClosure = evaluateResearchClosure({ graph, root_uuids: [CONC_ID] });
    expect(publishedClosure.closed).toBe(true);
    expect(publishedClosure.reasons).toEqual([]);

    const openClosure = evaluateResearchClosure({ graph, root_uuids: [CONC_OPEN_ID] });
    expect(openClosure.closed).toBe(false);
    expect(openClosure.reasons.map((reason) => reason.code)).toEqual(['hypothesis_unsettled']);

    const diagnostics = queryReasoningDiagnostics({
      documents: [doc],
      events,
      viewer_readers: ['research-agent'],
      closure_root_uuids: [CONC_OPEN_ID],
    });
    expect(diagnostics.structure.valid).toBe(true);
    expect(diagnostics.closure.closed).toBe(false);
    expect(diagnostics.closure.reasons).toContainEqual(
      expect.objectContaining({ code: 'hypothesis_unsettled', entity_uuid: HYP_OPEN_ID })
    );
  });

  it('rejects removed task bridge fields as unknown properties', () => {
    for (const key of ['SPEC_SCENARIOS', 'ACCEPTANCE_DEPENDS_ON', 'REASONING_REFS']) {
      const content = [
        docHeader(),
        node('CONC', 'Legacy bridged conclusion', {
          ID: CONC_ID,
          SCOPE: SCOPE_A,
          READERS,
          [key]: 'legacy-value',
        }),
      ].join('\n\n');
      expect(() => parseReasoningDocument(content, `legacy-${key.toLowerCase()}.org`)).toThrow(
        ReasoningValidationError
      );
      const rawDoc: ResearchOrgDocument = {
        sourcePath: `legacy-${key.toLowerCase()}.org`,
        records: [
          {
            type: 'CONC',
            uuid: CONC_ID,
            title: 'Legacy bridged conclusion',
            scope: [SCOPE_A],
            readers: ['owner', 'research-agent'],
            properties: {
              ID: CONC_ID,
              SCOPE: SCOPE_A,
              READERS,
              [key]: 'legacy-value',
            },
            line: 7,
          },
        ],
      };
      const graph = validateReasoningGraph([rawDoc]);
      expect(graph.valid).toBe(false);
      expect(graph.diagnostics.some((entry) => entry.code === 'unknown_property')).toBe(true);
    }
  });
});

describe('OBS scope-matched world state and staleness', () => {
  it('marks only matching-scope dependents stale, preserves immutability, breaks ties by revision, and never back-propagates across REFUTES', () => {
    const doc = makeDoc(
      [
        questionNode(SCOPE_A),
        node('DEF', 'Metric def', { ID: DEF_ID, SCOPE: SCOPE_A, READERS }),
        node('OBS', 'Lab A 8 H100', {
          ID: OBS_1_ID,
          ATTR: 'expected',
          SOURCE: SOURCE_A1,
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('OBS', 'Lab A 4 H100', {
          ID: OBS_2_ID,
          ATTR: 'expected',
          SOURCE: SOURCE_A2,
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('OBS', 'Lab B 8 H100', {
          ID: OBS_3_ID,
          ATTR: 'expected',
          SOURCE: SOURCE_B1,
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          SCOPE: SCOPE_B,
          READERS,
        }),
        node('HYP', 'Hypothesis resting on OBS 1', {
          ID: HYP_ID,
          STATE: 'open',
          QUESTION: QUESTION_ID,
          FROM: OBS_1_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('HYP', 'Hypothesis refuting HYP 1', {
          ID: HYP_REFUTER_ID,
          STATE: 'open',
          QUESTION: QUESTION_ID,
          REFUTES: HYP_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('CONC', 'Lab A conclusion', {
          ID: CONC_ID,
          FROM: OBS_1_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('CONC', 'Lab B conclusion', {
          ID: CONC_2_ID,
          FROM: OBS_3_ID,
          SCOPE: SCOPE_B,
          READERS,
        }),
        node('CONC', 'Out-of-scope conclusion referencing OBS 1', {
          ID: CONC_HYP_PROP_ID,
          FROM: OBS_1_ID,
          SCOPE: SCOPE_B,
          READERS,
        }),
      ],
      'obs-scope.org'
    );
    const events: readonly ReasoningEvent[] = [
      createReasoningEvent([], { id: EVENT_1_ID, entityId: OBS_1_ID, revision: 1, event: 'record_created' }),
      createReasoningEvent([], { id: EVENT_2_ID, entityId: OBS_2_ID, revision: 2, event: 'record_created' }),
      createReasoningEvent([], { id: EVENT_3_ID, entityId: OBS_3_ID, revision: 1, event: 'record_created' }),
    ];

    const graph = validateReasoningGraph([doc], events);
    expect(graph.valid).toBe(true);
    expect(graph.obsWorldState.get(SCOPE_A)?.currentObsId).toBe(OBS_2_ID);
    expect(graph.obsWorldState.get(SCOPE_A)?.currentRevision).toBe(2);
    expect(graph.obsWorldState.get(SCOPE_A)?.supersededObsIds).toEqual([OBS_1_ID]);
    expect(graph.obsWorldState.get(SCOPE_B)?.currentObsId).toBe(OBS_3_ID);

    expect(graph.derivedStatuses.get(CONC_ID)).toMatchObject({
      status: 'needs_reverification',
      reasons: [`superseded_obs_in_scope:${SCOPE_A}`],
      relatedIds: [OBS_1_ID],
    });
    expect(graph.derivedStatuses.get(CONC_2_ID)?.status).toBe('valid');
    expect(graph.derivedStatuses.get(CONC_HYP_PROP_ID)?.status).toBe('valid');
    expect(graph.derivedStatuses.get(HYP_REFUTER_ID)?.reasons ?? []).not.toContain(
      `superseded_obs_in_scope:${SCOPE_A}`
    );

    expect(evaluateResearchClosure({ graph, root_uuids: [CONC_ID] }).closed).toBe(false);
    expect(evaluateResearchClosure({ graph, root_uuids: [CONC_2_ID] }).closed).toBe(true);
    expect(doc.records.find((record) => record.uuid === OBS_1_ID)?.properties.STALE).toBeUndefined();
    expect(doc.records.find((record) => record.uuid === CONC_ID)?.properties.STALE).toBeUndefined();
  });

  it('tracks object VERSION on environment OBS and isolates unrelated environment scopes', () => {
    const doc = makeDoc(
      [
        node('OBS', 'Env A v1', {
          ID: OBS_1_ID,
          ATTR: 'expected',
          SOURCE: 'artifact:env-a@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          VERSION: 'cuda-12.4-driver-550',
          SCOPE: ENV_SCOPE_A,
          READERS,
        }),
        node('OBS', 'Env A v2', {
          ID: OBS_2_ID,
          ATTR: 'expected',
          SOURCE: 'artifact:env-a@2',
          OBSERVED_AT: '2026-12-02T09:00:00Z',
          VERSION: 'cuda-12.6-driver-560',
          SCOPE: ENV_SCOPE_A,
          READERS,
        }),
        node('OBS', 'Env B v1', {
          ID: OBS_4_ID,
          ATTR: 'expected',
          SOURCE: 'artifact:env-b@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          VERSION: 'cuda-12.4-driver-550',
          SCOPE: ENV_SCOPE_B,
          READERS,
        }),
        node('CONC', 'Env A conclusion', { ID: CONC_ID, FROM: OBS_1_ID, SCOPE: ENV_SCOPE_A, READERS }),
        node('CONC', 'Env B conclusion', { ID: CONC_2_ID, FROM: OBS_4_ID, SCOPE: ENV_SCOPE_B, READERS }),
      ],
      'env-scope.org'
    );

    const graph = validateReasoningGraph([doc]);
    expect(graph.valid).toBe(true);
    expect(graph.obsWorldState.get(ENV_SCOPE_A)?.currentVersion).toBe('cuda-12.6-driver-560');
    expect(graph.obsWorldState.get(ENV_SCOPE_B)?.currentVersion).toBe('cuda-12.4-driver-550');
    expect(evaluateResearchClosure({ graph, root_uuids: [CONC_ID] }).closed).toBe(false);
    expect(evaluateResearchClosure({ graph, root_uuids: [CONC_2_ID] }).closed).toBe(true);
  });
});

describe('refutation, pending review, staleness revalidation, and reuse rejection', () => {
  it('propagates a review-confirmed REFUTES edge through reverse support closure including CONC.HYP across scopes', () => {
    const doc = makeDoc(
      [
        ...baseChainNodes(),
        node('CONC', 'Cross-scope conclusion via HYP property', {
          ID: CONC_HYP_PROP_ID,
          HYP: HYP_ID,
          SCOPE: SCOPE_B,
          READERS,
        }),
        ...refutingAnomalyNodes({
          obsId: OBS_ANOM_1_ID,
          judgmentId: JUDGMENT_1_ID,
          targetId: HYP_ID,
        }),
      ],
      'refuted-closure.org'
    );

    const merged = buildMergedResearchView({ global_documents: [doc], local_documents: [] });
    expect(merged.graph.valid).toBe(true);
    for (const affectedId of [HYP_ID, LEMMA_ID, CONC_ID, CONC_HYP_PROP_ID]) {
      expect(merged.graph.derivedStatuses.get(affectedId)).toMatchObject({
        status: 'needs_reverification',
        reasons: [`refuted_by:${OBS_ANOM_1_ID}`],
        relatedIds: [OBS_ANOM_1_ID],
      });
      expect(merged.refutation_impact.get(affectedId)).toEqual({
        entity_uuid: affectedId,
        status: 'needs_reverification',
        via: [OBS_ANOM_1_ID],
      });
    }
    expect(merged.graph.derivedStatuses.get(OBS_ANOM_1_ID)?.status).toBe('valid');

    expect(doc.records.find((record) => record.uuid === HYP_ID)?.properties.STATE).toBe('confirmed');
    expect(doc.records.find((record) => record.uuid === EXP_ID)?.properties.STATE).toBe('completed');
    expect(doc.records.find((record) => record.uuid === CONC_ID)?.properties.STALE).toBeUndefined();

    const closure = evaluateResearchClosure({
      graph: merged.graph,
      root_uuids: [CONC_ID, CONC_HYP_PROP_ID],
    });
    expect(closure.closed).toBe(false);
    expect(closure.reasons.some((reason) => reason.code === 'refuted_dependency')).toBe(true);
    expect(closure.reasons.some((reason) => reason.code === 'derived_needs_reverification')).toBe(true);

    const diagnostics = queryReasoningDiagnostics({
      documents: [doc],
      viewer_readers: ['research-agent'],
      closure_root_uuids: [CONC_ID],
    });
    expect(diagnostics.structure.valid).toBe(true);
    expect(diagnostics.closure.closed).toBe(false);
    expect(diagnostics.invalidation.map((entry) => entry.entity_uuid)).toEqual(
      expect.arrayContaining([HYP_ID, LEMMA_ID, CONC_ID, CONC_HYP_PROP_ID])
    );
    const concEntity = diagnostics.entities.find((entry) => entry.entity_uuid === CONC_ID);
    expect(concEntity?.derived_status).toBe('needs_reverification');
    expect(concEntity?.reasons).toEqual([`refuted_by:${OBS_ANOM_1_ID}`]);

    const projected = projectAcceptanceMaterials({
      documents: [doc],
      materials: [
        {
          id: 'criterion-1',
          kind: 'criterion',
          body: `[[research:${DOMAIN_ID}:${CONC_ID}]]`,
        },
      ],
      contracts: {
        upstreamAvailable: true,
        specTargets: [],
        reportTargets: [],
      },
      researchRead: {
        principal: 'owner',
        arbiter: 'owner',
        policies: [
          {
            action: 'research.read',
            resource: DOMAIN_ID,
            scopes: [SCOPE_A],
            principals: ['owner'],
            expiresAt: '2099-01-01T00:00:00Z',
            reference: 'auth-policy-1',
          },
        ],
      },
    });
    expect(projected[0]?.links[0]).toMatchObject({
      resolution: 'resolved',
      valid: false,
      reasons: ['needs_reverification'],
    });
  });

  it('retains all refuter IDs when multiple confirmed refutations hit dependencies of one conclusion', () => {
    const doc = makeDoc(
      [
        ...baseChainNodes(),
        ...refutingAnomalyNodes({
          obsId: OBS_ANOM_1_ID,
          judgmentId: JUDGMENT_1_ID,
          targetId: HYP_ID,
        }),
        ...refutingAnomalyNodes({
          obsId: OBS_ANOM_2_ID,
          judgmentId: JUDGMENT_2_ID,
          targetId: AXIOM_ID,
        }),
      ],
      'multi-refute.org'
    );

    const merged = buildMergedResearchView({ global_documents: [doc], local_documents: [] });
    expect(merged.graph.valid).toBe(true);
    expect(merged.refutation_impact.get(CONC_ID)?.via).toEqual(
      expect.arrayContaining([OBS_ANOM_1_ID, OBS_ANOM_2_ID])
    );
    expect(merged.graph.derivedStatuses.get(CONC_ID)?.relatedIds).toEqual(
      expect.arrayContaining([OBS_ANOM_1_ID, OBS_ANOM_2_ID])
    );
  });

  it('keeps unreviewed anomalies pending without propagating invalidation or blocking unrelated conclusions', () => {
    const doc = makeDoc(
      [
        ...baseChainNodes(),
        node('OBS', 'Unreviewed anomaly', {
          ID: OBS_ANOM_1_ID,
          ATTR: 'anomaly',
          AUTHOR_ID: 'obs-agent@1',
          SOURCE: 'artifact:anomaly@v1',
          OBSERVED_AT: '2026-12-10T09:00:00Z',
          SCOPE: SCOPE_A,
          READERS,
        }),
      ],
      'pending-anomaly.org'
    );

    const graph = validateReasoningGraph([doc]);
    expect(graph.valid).toBe(true);
    expect(graph.derivedStatuses.get(OBS_ANOM_1_ID)).toMatchObject({
      status: 'pending_review',
      reasons: ['awaiting_review_judgment'],
    });
    expect(graph.derivedStatuses.get(HYP_ID)?.status).toBe('valid');
    expect(graph.derivedStatuses.get(LEMMA_ID)?.status).toBe('valid');
    expect(graph.derivedStatuses.get(CONC_ID)?.status).toBe('valid');
    expect(evaluateResearchClosure({ graph, root_uuids: [CONC_ID] }).closed).toBe(true);

    const unreviewedRefutesDoc = makeDoc(
      [
        ...baseChainNodes(),
        node('OBS', 'Unreviewed anomaly declaring refutes', {
          ID: OBS_ANOM_1_ID,
          ATTR: 'anomaly',
          AUTHOR_ID: 'obs-agent@1',
          SOURCE: 'artifact:anomaly@v1',
          OBSERVED_AT: '2026-12-10T09:00:00Z',
          REFUTES: HYP_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
      ],
      'unreviewed-refutes.org'
    );
    const badGraph = validateReasoningGraph([unreviewedRefutesDoc]);
    expect(badGraph.diagnostics.some((entry) => entry.code === 'review_missing')).toBe(true);
    expect(badGraph.relations.some((edge) => edge.kind === 'REFUTES')).toBe(false);
    expect(badGraph.derivedStatuses.get(CONC_ID)?.status).toBe('valid');
  });

  it('redacts a hidden refuter from unauthorized diagnostic queries', () => {
    const doc = makeDoc(
      [
        ...baseChainNodes(),
        ...refutingAnomalyNodes({
          obsId: OBS_ANOM_1_ID,
          judgmentId: JUDGMENT_1_ID,
          targetId: HYP_ID,
          readers: 'owner',
        }),
      ],
      'hidden-refuter.org'
    );

    const result = queryReasoningDiagnostics({
      documents: [doc],
      viewer_readers: ['research-agent'],
      closure_root_uuids: [CONC_ID],
    });
    expect(JSON.stringify(result)).not.toContain(OBS_ANOM_1_ID);
    expect(JSON.stringify(result)).not.toContain('refuted_by:');
  });

  it('resolves a local increment referencing a global entity and rejects duplicate local UUIDs', () => {
    const globalDoc = makeDoc(baseChainNodes(), 'global.org');
    const localDoc = makeDoc(
      [
        node('CONC', 'Local conclusion referencing global lemma', {
          ID: CONC_2_ID,
          FROM: LEMMA_ID,
          ANSWER_FOR: QUESTION_ID,
          ANSWER_KIND: 'partial',
          SCOPE: SCOPE_A,
          READERS,
        }),
      ],
      'local.org'
    );
    const merged = buildMergedResearchView({
      global_documents: [globalDoc],
      local_documents: [localDoc],
    });
    expect(merged.valid).toBe(true);
    expect(merged.conflicts).toEqual([]);
    expect(merged.graph.relations).toContainEqual({ from: CONC_2_ID, to: LEMMA_ID, kind: 'FROM' });

    const duplicateLocal = makeDoc(
      [
        node('AXIOM', 'Duplicate global axiom', {
          ID: AXIOM_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
      ],
      'duplicate-local.org'
    );
    const conflict = buildMergedResearchView({
      global_documents: [globalDoc],
      local_documents: [duplicateLocal],
    });
    expect(conflict.valid).toBe(false);
    expect(conflict.conflicts).toEqual([
      {
        entity_uuid: AXIOM_ID,
        global_path: 'global.org',
        local_path: 'duplicate-local.org',
      },
    ]);
  });

  it('reports unsettled hypotheses and archived experiments as open closure reasons', () => {
    const doc = makeDoc(
      [
        questionNode(),
        node('HYP', 'Open hypothesis', {
          ID: HYP_OPEN_ID,
          STATE: 'open',
          QUESTION: QUESTION_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('EXP', 'Archived experiment', {
          ID: EXP_PLANNED_ID,
          STATE: 'archived',
          HYP: HYP_OPEN_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('CONC', 'Conclusion on open chain', {
          ID: CONC_OPEN_ID,
          FROM: EXP_PLANNED_ID,
          HYP: HYP_OPEN_ID,
          ANSWER_KIND: 'accepted',
          SCOPE: SCOPE_A,
          READERS,
        }),
      ],
      'archived-open.org'
    );
    const graph = validateReasoningGraph([doc]);
    const closure = evaluateResearchClosure({
      graph,
      root_uuids: declaredResearchClosureRoots(graph),
    });
    expect(closure.closed).toBe(false);
    expect(closure.reasons.map((reason) => reason.code).sort()).toEqual([
      'experiment_archived',
      'hypothesis_unsettled',
    ]);
  });

  it('rejects closure evaluation when the latest global documents introduce a refutation', () => {
    const initialGlobal = makeDoc(baseChainNodes(), 'global-v1.org');
    const initialView = buildMergedResearchView({
      global_documents: [initialGlobal],
      local_documents: [],
    });
    const initialClosure = evaluateResearchClosure({
      graph: initialView.graph,
      root_uuids: [CONC_ID],
    });
    expect(initialClosure.closed).toBe(true);

    const updatedGlobal = makeDoc(
      [
        ...baseChainNodes(),
        ...refutingAnomalyNodes({
          obsId: OBS_ANOM_1_ID,
          judgmentId: JUDGMENT_1_ID,
          targetId: HYP_ID,
        }),
      ],
      'global-v2.org'
    );
    const updatedView = buildMergedResearchView({
      global_documents: [updatedGlobal],
      local_documents: [],
    });
    const updatedClosure = evaluateResearchClosure({
      graph: updatedView.graph,
      root_uuids: [CONC_ID],
    });
    expect(updatedClosure.closed).toBe(false);
    expect(updatedClosure.reasons.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(['derived_needs_reverification', 'refuted_dependency'])
    );
  });
});

describe('full-graph structure validation and closure rejection', () => {
  it('rejects dangling references and REFUTES cycles touching a closure node', () => {
    const danglingDoc = makeDoc(
      [
        node('CONC', 'Dangling conclusion', {
          ID: CONC_ID,
          FROM: MISSING_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
      ],
      'dangling.org'
    );
    const danglingGraph = validateReasoningGraph([danglingDoc]);
    expect(danglingGraph.valid).toBe(false);
    expect(danglingGraph.diagnostics.some((entry) => entry.code === 'dangling_reference')).toBe(true);
    const danglingClosure = evaluateResearchClosure({ graph: danglingGraph, root_uuids: [CONC_ID] });
    expect(danglingClosure.closed).toBe(false);
    expect(danglingClosure.reasons).toContainEqual(
      expect.objectContaining({ code: 'structural_invalid', detail: 'dangling_reference' })
    );

    const refutesCycleDoc = makeDoc(
      [
        questionNode(),
        node('DEF', 'Metric def', { ID: DEF_ID, SCOPE: SCOPE_A, READERS }),
        node('HYP', 'Hypothesis A', {
          ID: HYP_ID,
          STATE: 'testing',
          QUESTION: QUESTION_ID,
          REFUTES: HYP_B_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('HYP', 'Hypothesis B', {
          ID: HYP_B_ID,
          STATE: 'testing',
          QUESTION: QUESTION_ID,
          REFUTES: HYP_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('CONC', 'Conclusion on A', {
          ID: CONC_ID,
          FROM: HYP_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
      ],
      'refutes-cycle.org'
    );
    const cycleGraph = validateReasoningGraph([refutesCycleDoc]);
    expect(cycleGraph.valid).toBe(false);
    const cycleDiag = cycleGraph.diagnostics.find((entry) => entry.code === 'cycle_detected');
    expect(cycleDiag?.path).toEqual([HYP_ID, HYP_B_ID, HYP_ID]);

    const cycleClosure = evaluateResearchClosure({ graph: cycleGraph, root_uuids: [CONC_ID] });
    expect(cycleClosure.closed).toBe(false);
    expect(cycleClosure.reasons).toContainEqual(
      expect.objectContaining({
        code: 'structural_invalid',
        detail: 'cycle_detected',
        path: [HYP_ID, HYP_B_ID, HYP_ID],
      })
    );
  });

  it('rejects mixed BY and FROM cycles in both full-graph validation and closure', () => {
    const doc = makeDoc(
      [
        questionNode(),
        node('DEF', 'Metric def', { ID: DEF_ID, SCOPE: SCOPE_A, READERS }),
        node('HYP', 'Cycle hypothesis', {
          ID: HYP_ID,
          STATE: 'testing',
          QUESTION: QUESTION_ID,
          BY: EXP_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('EXP', 'Cycle experiment', {
          ID: EXP_ID,
          STATE: 'completed',
          HYP: HYP_ID,
          FROM: HYP_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
        node('CONC', 'Conclusion on cycle', {
          ID: CONC_ID,
          FROM: HYP_ID,
          SCOPE: SCOPE_A,
          READERS,
        }),
      ],
      'by-from-cycle.org'
    );

    const graph = validateReasoningGraph([doc]);
    expect(graph.valid).toBe(false);
    expect(graph.diagnostics.some((entry) => entry.code === 'cycle_detected')).toBe(true);
    const closure = evaluateResearchClosure({ graph, root_uuids: [CONC_ID] });
    expect(closure.closed).toBe(false);
    expect(closure.reasons.some((reason) => reason.code === 'cycle')).toBe(true);
    expect(closure.reasons.some((reason) => reason.code === 'structural_invalid')).toBe(true);
  });
});
