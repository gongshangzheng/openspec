import { describe, expect, it } from 'vitest';
import {
  parseResearchOrgDocument,
  RESEARCH_TYP_TODO_VALUE,
  type ResearchOrgDocument,
} from '../../../src/core/research/org-entity-model.js';
import {
  createReasoningEvent,
  type ReasoningEvent,
} from '../../../src/core/research/reasoning-records.js';
import {
  formatReasoningDiagnostics,
  queryReasoningDiagnostics,
} from '../../../src/core/research/reasoning-diagnostics.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const HYP_OPEN_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c95';
const DANGLING_HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c96';
const HYP_HIDDEN_AXIOM_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c97';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const OBS_OLD_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const OBS_NEW_ID = '56bda36f-9988-4992-a1c8-48e6f0473ee4';
const OBS_OUT_ID = '57bda36f-9988-4992-a1c8-48e6f0473ee5';
const LEMMA_ID = 'bdd5a1e5-4459-4d03-becb-370a70b13bf4';
const LEMMA_HIDDEN_SCOPE_ID = 'bdd5a1e5-4459-4d03-becb-370a70b13bf5';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const CONC_OPEN_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5ea';
const MISSING_AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ed';
const SECRET_OBS_ID = '9a000000-0000-4000-8000-000000000001';
const SECRET_CONC_ID = '9a000000-0000-4000-8000-000000000002';
const SECRET_SCOPED_CONC_ID = '9a000000-0000-4000-8000-000000000003';
const SECRET_AXIOM_ID = '9a000000-0000-4000-8000-000000000004';
const SECRET_LEMMA_ID = '9a000000-0000-4000-8000-000000000005';
const SECRET_OBS_NEW_ID = '9a000000-0000-4000-8000-000000000006';
const SECRET_OBS_OLD_ID = '9a000000-0000-4000-8000-000000000007';
const EVENT_HYP_LATEST_ID = 'a5555555-5555-4555-8555-555555555555';
const EVENT_SECRET_ID = 'a6666666-6666-4666-8666-666666666666';
const NON_UUID_EVENT = 'not-a-uuid';
const SCOPE = 'lab-a/env/exp-4028';
const OUT_OF_SCOPE = 'lab-b/env/exp-4029';
const SECRET_SCOPE = 'lab-secret/env/exp-4028';

function docHeader(): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
  ].join('\n');
}

function node(type: string, title: string, props: Record<string, string>): string {
  return [
    `** ${type} ${title}`,
    ':PROPERTIES:',
    ...Object.entries(props).map(([key, value]) => (value === '' ? `:${key}:` : `:${key}: ${value}`)),
    ':END:',
  ].join('\n');
}

function researchDocument(): ResearchOrgDocument {
  const content = [
    docHeader(),
    node('QUESTION', 'Environment question', {
      ID: QUESTION_ID,
      DOMAIN_ID,
      QUESTION: 'Does the pinned environment reproduce the baseline?',
      METRIC_REF: 'wer',
      STOP_CONDITION: 'Support or refutation at the declared threshold.',
      VERSION: '1',
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('AXIOM', 'Fixed corpus', {
      ID: AXIOM_ID,
      SOURCE: 'artifact:dataset-manifest@2026-12',
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('HYP', 'Pinned environment reproduces baseline', {
      ID: HYP_ID,
      STATE: 'confirmed',
      QUESTION: QUESTION_ID,
      AUTHOR_ID: 'research-agent@1',
      FROM: AXIOM_ID,
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('HYP', 'Open environment follow-up hypothesis', {
      ID: HYP_OPEN_ID,
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      AUTHOR_ID: 'research-agent@1',
      FROM: AXIOM_ID,
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('HYP', 'Visible hypothesis backed by hidden axiom', {
      ID: HYP_HIDDEN_AXIOM_ID,
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      AUTHOR_ID: 'research-agent@1',
      FROM: SECRET_AXIOM_ID,
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('EXP', 'Reproduction run', {
      ID: EXP_ID,
      STATE: 'planned',
      HYP: HYP_ID,
      AUTHOR_ID: 'research-agent@1',
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('OBS', 'Older environment observation', {
      ID: OBS_OLD_ID,
      ATTR: 'expected',
      AUTHOR_ID: 'research-agent@1',
      SOURCE: 'artifact:env-scan@v1',
      OBSERVED_AT: '2026-12-01T00:00:00Z',
      VERSION: 'cuda-12.4-driver-550',
      EXP: EXP_ID,
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('OBS', 'Newer environment observation', {
      ID: OBS_NEW_ID,
      ATTR: 'expected',
      AUTHOR_ID: 'research-agent@1',
      SOURCE: 'artifact:env-scan@v2',
      OBSERVED_AT: '2026-12-05T00:00:00Z',
      VERSION: 'cuda-12.6-driver-560',
      EXP: EXP_ID,
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('OBS', 'Out-of-scope observation', {
      ID: OBS_OUT_ID,
      ATTR: 'expected',
      AUTHOR_ID: 'research-agent@1',
      SOURCE: 'artifact:env-scan@v3',
      OBSERVED_AT: '2026-12-09T00:00:00Z',
      VERSION: 'cuda-12.9-driver-580',
      EXP: EXP_ID,
      SCOPE: OUT_OF_SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('LEMMA', 'Environment reproducibility lemma', {
      ID: LEMMA_ID,
      FROM: OBS_OLD_ID,
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('LEMMA', 'Visible lemma on hidden-scope lineage', {
      ID: LEMMA_HIDDEN_SCOPE_ID,
      FROM: SECRET_OBS_ID,
      SCOPE: SECRET_SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('CONC', 'Declared reproduction conclusion', {
      ID: CONC_ID,
      HYP: HYP_ID,
      FROM: AXIOM_ID,
      ANSWER_FOR: QUESTION_ID,
      ANSWER_KIND: 'accepted',
      AUTHOR_ID: 'research-agent@1',
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('CONC', 'Open environment follow-up conclusion', {
      ID: CONC_OPEN_ID,
      HYP: HYP_OPEN_ID,
      FROM: AXIOM_ID,
      ANSWER_FOR: QUESTION_ID,
      ANSWER_KIND: 'accepted',
      AUTHOR_ID: 'research-agent@1',
      SCOPE,
      READERS: 'owner,research-agent',
    }),
    node('OBS', 'Owner-only secret older observation', {
      ID: SECRET_OBS_OLD_ID,
      ATTR: 'expected',
      SOURCE: 'artifact:secret@v1',
      OBSERVED_AT: '2026-12-01T00:00:00Z',
      VERSION: 'secret-driver-550',
      SCOPE: SECRET_SCOPE,
      READERS: 'owner',
    }),
    node('OBS', 'Owner-only secret newer observation', {
      ID: SECRET_OBS_NEW_ID,
      ATTR: 'expected',
      SOURCE: 'artifact:secret@v2',
      OBSERVED_AT: '2026-12-02T00:00:00Z',
      VERSION: 'secret-driver-560',
      SCOPE: SECRET_SCOPE,
      READERS: 'owner',
    }),
    node('OBS', 'Owner-only secret lineage observation', {
      ID: SECRET_OBS_ID,
      ATTR: 'expected',
      SOURCE: 'artifact:secret-lineage@v1',
      OBSERVED_AT: '2026-12-03T00:00:00Z',
      SCOPE,
      READERS: 'owner',
    }),
    node('AXIOM', 'Owner-only secret axiom', {
      ID: SECRET_AXIOM_ID,
      SOURCE: 'artifact:secret-axiom@v1',
      SCOPE,
      READERS: 'owner',
    }),
    node('LEMMA', 'Owner-only secret lemma', {
      ID: SECRET_LEMMA_ID,
      FROM: SECRET_OBS_ID,
      SCOPE,
      READERS: 'owner',
    }),
    node('CONC', 'Owner-only secret conclusion', {
      ID: SECRET_CONC_ID,
      HYP: HYP_ID,
      FROM: SECRET_OBS_ID,
      AUTHOR_ID: 'owner@1',
      SCOPE: SECRET_SCOPE,
      READERS: 'owner',
    }),
    node('CONC', 'Owner-only secret scoped conclusion', {
      ID: SECRET_SCOPED_CONC_ID,
      HYP: HYP_ID,
      FROM: SECRET_AXIOM_ID,
      ANSWER_FOR: QUESTION_ID,
      ANSWER_KIND: 'accepted',
      AUTHOR_ID: 'owner@1',
      SCOPE,
      READERS: 'owner',
    }),
  ].join('\n\n');
  return parseResearchOrgDocument(content, 'environment.org');
}

function event(id: string, entityId: string, revision: number, name: string, state?: string): ReasoningEvent {
  return createReasoningEvent([], { id, entityId, revision, event: name, state });
}

function creationEvents(documents: readonly ResearchOrgDocument[]): ReasoningEvent[] {
  const events: ReasoningEvent[] = [];
  let counter = 0;
  for (const document of documents) {
    for (const record of document.records) {
      counter += 1;
      const id = `b${counter.toString(16).padStart(7, '0')}-0000-4000-8000-000000000000`;
      events.push(event(id, record.uuid, 1, 'record_created'));
    }
  }
  return events;
}

function query(overrides: {
  documents?: readonly ResearchOrgDocument[];
  events?: readonly ReasoningEvent[];
  viewer_readers?: readonly string[];
  closure_root_uuids?: readonly string[];
  query?: Parameters<typeof queryReasoningDiagnostics>[0]['query'];
}): ReturnType<typeof queryReasoningDiagnostics> {
  const documents = overrides.documents ?? [researchDocument()];
  return queryReasoningDiagnostics({
    documents,
    events: overrides.events ?? creationEvents(documents),
    viewer_readers: overrides.viewer_readers ?? ['research-agent'],
    ...(overrides.closure_root_uuids === undefined ? {} : { closure_root_uuids: overrides.closure_root_uuids }),
    ...(overrides.query === undefined ? {} : { query: overrides.query }),
  });
}

describe('reasoning read-only query and diagnostics', () => {
  it('returns created and latest event identity with derived status for a settled chain', () => {
    const result = query({ closure_root_uuids: [CONC_ID], query: { entity_uuid: CONC_ID } });
    expect(result.structure.valid).toBe(true);
    expect(result.entities).toHaveLength(1);
    expect(Object.keys(result.entities[0]!)).toEqual([
      'entity_uuid',
      'entity_type',
      'scope',
      'created_event_uuid',
      'latest_event_uuid',
      'latest_revision',
      'derived_status',
      'reasons',
      'related_uuids',
      'diagnostics',
    ]);
    expect(result.entities[0]).toMatchObject({
      entity_uuid: CONC_ID,
      entity_type: 'CONC',
      derived_status: 'valid',
    });
    expect(result.closure.closed).toBe(true);
    expect(JSON.stringify(result.entities[0])).not.toContain('Declared reproduction conclusion');

    const hypResult = queryReasoningDiagnostics({
      documents: [researchDocument()],
      events: [
        ...creationEvents([researchDocument()]),
        event(EVENT_HYP_LATEST_ID, HYP_ID, 2, 'record_updated', 'confirmed'),
      ],
      viewer_readers: ['research-agent'],
      query: { entity_uuid: HYP_ID },
    });
    expect(hypResult.entities[0]).toMatchObject({
      entity_uuid: HYP_ID,
      state: 'confirmed',
      latest_event_uuid: EVENT_HYP_LATEST_ID,
      latest_revision: 2,
    });
    expect(hypResult.entities[0]?.created_event_uuid).toBeDefined();
  });

  it('queries by event UUID without exposing unrelated hidden entities or event UUIDs', () => {
    const hidden = query({
      events: [...creationEvents([researchDocument()]), event(EVENT_SECRET_ID, SECRET_OBS_ID, 2, 'record_updated')],
      query: { event_uuid: EVENT_SECRET_ID },
    });
    expect(hidden.entities).toHaveLength(0);
    expect(hidden.diagnostics).toEqual([{ code: 'unknown_event' }]);
    expect(JSON.stringify(hidden)).not.toContain(SECRET_OBS_ID);
    expect(JSON.stringify(hidden)).not.toContain(EVENT_SECRET_ID);

    const visibleEvents = creationEvents([researchDocument()]);
    const visibleEventId = visibleEvents[0]!.id;
    const visible = query({ events: visibleEvents, query: { event_uuid: visibleEventId } });
    expect(visible.entities).toHaveLength(1);
    expect(visible.entities[0]?.entity_uuid).toBe(QUESTION_ID);
  });

  it('redacts hidden requests and reports truly missing identifiers without fallback', () => {
    const missingEntity = query({ query: { entity_uuid: SECRET_OBS_ID } });
    expect(missingEntity.entities).toEqual([]);
    expect(missingEntity.diagnostics).toEqual([{ code: 'unknown_entity' }]);
    expect(JSON.stringify(missingEntity)).not.toContain('Owner-only secret lineage observation');
    expect(JSON.stringify(missingEntity)).not.toContain(SECRET_OBS_ID);

    const missingEvent = query({ query: { event_uuid: '9a000000-0000-4000-8000-0000000000ff' } });
    expect(missingEvent.diagnostics).toEqual([
      { code: 'unknown_event' },
    ]);
  });

  it('projects scope world state from observation time and lists scope-matched reverify dependents', () => {
    const result = query({ query: { scope: SCOPE } });
    expect(result.scopes).toHaveLength(1);
    expect(result.scopes[0]).toMatchObject({
      scope: SCOPE,
      current_obs_uuid: OBS_NEW_ID,
      observed_at: '2026-12-05T00:00:00Z',
      version: 'cuda-12.6-driver-560',
      source: 'artifact:env-scan@v2',
      superseded_obs_uuids: [OBS_OLD_ID],
    });
    expect(result.scopes[0]?.reverify_entity_uuids).toEqual([LEMMA_ID]);

    const outOfScope = query({ query: { scope: OUT_OF_SCOPE } });
    expect(outOfScope.scopes[0]).toMatchObject({
      scope: OUT_OF_SCOPE,
      current_obs_uuid: OBS_OUT_ID,
      superseded_obs_uuids: [],
      reverify_entity_uuids: [],
    });
    expect(outOfScope.scopes[0]?.version).toBe('cuda-12.9-driver-580');
  });

  it('reports structure and closure separately, including an unsettled HYP reason', () => {
    const settled = query({ closure_root_uuids: [CONC_ID], query: { entity_uuid: CONC_ID } });
    expect(settled.structure.valid).toBe(true);
    expect(settled.closure.closed).toBe(true);
    expect(settled.closure.roots.map((root) => root.root_uuid)).toEqual([CONC_ID]);

    const open = query({ closure_root_uuids: [CONC_OPEN_ID], query: { entity_uuid: CONC_OPEN_ID } });
    expect(open.structure.valid).toBe(true);
    expect(open.closure.closed).toBe(false);
    expect(open.closure.reasons).toContainEqual({
      code: 'hypothesis_unsettled',
      entity_uuid: HYP_OPEN_ID,
      path: [HYP_OPEN_ID],
      detail: "HYP state 'researching' is not settled",
    });
  });

  it('excludes visible entities with hidden relation endpoints from relation matching', () => {
    const result = query({ query: { entity_uuid: LEMMA_HIDDEN_SCOPE_ID, relation: 'FROM' } });
    expect(result.entities).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'unknown_entity', entity_uuid: LEMMA_HIDDEN_SCOPE_ID },
    ]);
    expect(JSON.stringify(result)).not.toContain(SECRET_OBS_ID);
  });

  it('formats text output with scope facts and without hidden UUIDs', () => {
    const text = formatReasoningDiagnostics(query({ query: { scope: SCOPE } }));
    expect(text).toContain(`scope ${SCOPE} current_obs=${OBS_NEW_ID}`);
    expect(text).toContain('observed_at=2026-12-05T00:00:00Z');
    expect(text).not.toContain(SECRET_OBS_ID);
    expect(text).not.toContain(SECRET_CONC_ID);
  });

  it('filters by derived status with the projected set, never the raw prose', () => {
    const result = query({ query: { derived_status: 'needs_reverification' } });
    expect(result.entities.map((entry) => entry.entity_uuid)).toEqual([LEMMA_ID]);
    expect(result.entities[0]?.related_uuids).toEqual([OBS_OLD_ID]);
  });
});

describe('findings 1-7 regression coverage', () => {
  it('finding 1: unqueried hidden invalidity never changes visible structure validity', () => {
    const result = query({ query: { entity_uuid: CONC_ID } });
    expect(result.structure).toEqual({ valid: true, diagnostics: [] });
    expect(Object.keys(result.structure)).toEqual(['valid', 'diagnostics']);
    expect(formatReasoningDiagnostics(result)).not.toContain('redacted');
  });

  it('finding 2: hidden and non-UUID event ids never leak into structure diagnostics', () => {
    const secretEvent = createReasoningEvent([], {
      id: EVENT_SECRET_ID,
      entityId: SECRET_OBS_ID,
      revision: 2,
      event: NON_UUID_EVENT,
    });
    const result = query({
      events: [...creationEvents([researchDocument()]), secretEvent],
      query: { entity_uuid: CONC_ID },
    });
    expect(result.structure.diagnostics).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(EVENT_SECRET_ID);
    expect(JSON.stringify(result)).not.toContain(NON_UUID_EVENT);

    const visibleNonUuidEvent: ReasoningEvent = {
      id: NON_UUID_EVENT,
      entityId: HYP_OPEN_ID,
      revision: 2,
      event: 'record_updated',
    };
    const visible = query({
      events: [...creationEvents([researchDocument()]), visibleNonUuidEvent],
      query: { entity_uuid: HYP_OPEN_ID },
    });
    expect(visible.structure.diagnostics).toEqual([]);
    expect(JSON.stringify(visible)).not.toContain(NON_UUID_EVENT);
  });

  it('finding 3: an implicit visible root reaching a hidden AXIOM fails closed', () => {
    const result = query({ query: { entity_uuid: HYP_HIDDEN_AXIOM_ID } });
    expect(result.closure.closed).toBe(false);
    expect(result.entities[0]).toMatchObject({
      entity_uuid: HYP_HIDDEN_AXIOM_ID,
      derived_status: 'valid',
    });
    expect(JSON.stringify(result.closure)).not.toContain(SECRET_AXIOM_ID);
    expect(JSON.stringify(result.structure)).not.toContain(SECRET_AXIOM_ID);
  });

  it('redacts hidden declared closure roots without changing aggregate closure', () => {
    const result = query({ query: { entity_uuid: CONC_ID } });
    expect(result.closure.closed).toBe(true);
    expect(JSON.stringify(result.closure)).not.toContain(SECRET_CONC_ID);
    expect(JSON.stringify(result.closure)).not.toContain(SECRET_SCOPED_CONC_ID);
  });

  it('fails an explicitly requested hidden closure root without exposing it', () => {
    const result = query({ closure_root_uuids: [SECRET_CONC_ID] });
    expect(result.closure.closed).toBe(false);
    expect(result.closure.roots).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'unknown_entity' }]);
    expect(JSON.stringify(result.closure)).not.toContain(SECRET_CONC_ID);
  });

  it('fails an explicitly requested missing closure root without echoing it', () => {
    const missingId = '00000000-0000-4000-8000-000000000009';
    const result = query({ closure_root_uuids: [missingId] });
    expect(result.closure).toEqual({ closed: false, roots: [], reasons: [] });
    expect(result.diagnostics).toEqual([{ code: 'unknown_entity' }]);
    expect(JSON.stringify(result.closure)).not.toContain(missingId);
  });

  it('excludes relations reaching hidden entities from relation matching', () => {
    const result = query({ query: { entity_uuid: HYP_HIDDEN_AXIOM_ID, relation: 'FROM' } });
    expect(result.entities).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'unknown_entity', entity_uuid: HYP_HIDDEN_AXIOM_ID },
    ]);
    expect(JSON.stringify(result)).not.toContain(SECRET_AXIOM_ID);
  });

  it('finding 4: a hidden superseding OBS does not leak its scope or update', () => {
    const result = query({ query: { scope: SECRET_SCOPE } });
    expect(result.scopes).toEqual([]);
    expect(result.invalidation).toEqual([
      {
        entity_uuid: LEMMA_ID,
        derived_status: 'needs_reverification',
        reasons: [`superseded_obs_in_scope:${SCOPE}`],
        paths: [[OBS_OLD_ID, LEMMA_ID]],
      },
    ]);
    expect(JSON.stringify(result.invalidation)).not.toContain(SECRET_SCOPE);
    expect(JSON.stringify(result.scopes)).not.toContain(SECRET_SCOPE);
    expect(JSON.stringify(result)).not.toContain(SECRET_OBS_ID);
    expect(JSON.stringify(result)).not.toContain(SECRET_OBS_NEW_ID);

    const owner = query({ viewer_readers: ['owner'], query: { scope: SECRET_SCOPE } });
    expect(owner.scopes).toHaveLength(1);
    expect(owner.scopes[0]?.current_obs_uuid).toBe(SECRET_OBS_NEW_ID);
  });

  it('finding 4: a visible dependency superseded by a hidden OBS is not reported as reverify', () => {
    const hiddenScope = 'lab-hidden/env/exp-7000';
    const oldObsId = '9a000000-0000-4000-8000-000000000011';
    const newObsId = '9a000000-0000-4000-8000-000000000012';
    const lemmaId = '9a000000-0000-4000-8000-000000000013';
    const content = [
      docHeader(),
      node('OBS', 'Hidden old observation', {
        ID: oldObsId,
        ATTR: 'expected',
        SOURCE: 'artifact:hidden@v1',
        OBSERVED_AT: '2026-12-01T00:00:00Z',
        SCOPE: hiddenScope,
        READERS: 'owner',
      }),
      node('OBS', 'Hidden new observation', {
        ID: newObsId,
        ATTR: 'expected',
        SOURCE: 'artifact:hidden@v2',
        OBSERVED_AT: '2026-12-02T00:00:00Z',
        SCOPE: hiddenScope,
        READERS: 'owner',
      }),
      node('LEMMA', 'Visible lemma on hidden dependency', {
        ID: lemmaId,
        FROM: oldObsId,
        SCOPE: hiddenScope,
        READERS: 'owner,research-agent',
      }),
    ].join('\n\n');
    const document = parseResearchOrgDocument(content, 'hidden-scope.org');
    const result = query({
      documents: [document],
      events: [
        event('c1111111-0000-4000-8000-000000000001', oldObsId, 1, 'record_created'),
        event('c1111111-0000-4000-8000-000000000002', newObsId, 1, 'record_created'),
        event('c1111111-0000-4000-8000-000000000003', lemmaId, 1, 'record_created'),
      ],
      query: { entity_uuid: lemmaId },
    });
    expect(result.entities[0]?.derived_status).toBe('valid');
    expect(result.entities[0]?.reasons).toEqual([]);
    expect(result.invalidation).toEqual([]);
    expect(result.scopes).toEqual([]);
    expect(JSON.stringify(result.entities[0]?.reasons)).not.toContain(hiddenScope);
    expect(JSON.stringify(result.invalidation)).not.toContain(hiddenScope);
    expect(JSON.stringify(result.scopes)).not.toContain(hiddenScope);
    expect(JSON.stringify(result)).not.toContain(oldObsId);
    expect(JSON.stringify(result)).not.toContain(newObsId);
  });

  it('finding 5: a hidden current OBS returns the exact shape of a nonexistent scope', () => {
    const hidden = query({ query: { scope: SECRET_SCOPE } });
    const missing = query({ query: { scope: 'lab-none/env/exp-9000' } });
    expect(hidden.scopes).toEqual(missing.scopes);
    expect(hidden.diagnostics).toEqual(missing.diagnostics);
    expect(Object.keys(hidden)).toEqual(Object.keys(missing));
  });

  it('finding 6: a visible entity with a dangling FROM reference is invalid, not valid', () => {
    const base = researchDocument();
    const dangling: ResearchOrgDocument = {
      sourcePath: base.sourcePath,
      domain: base.domain,
      records: [
        ...base.records,
        {
          type: 'HYP',
          uuid: DANGLING_HYP_ID,
          title: 'Dangling lineage hypothesis',
          scope: [SCOPE],
          readers: ['owner', 'research-agent'],
          properties: {
            ID: DANGLING_HYP_ID,
            STATE: 'researching',
            QUESTION: QUESTION_ID,
            AUTHOR_ID: 'research-agent@1',
            FROM: MISSING_AXIOM_ID,
            SCOPE,
            READERS: 'owner,research-agent',
          },
          line: 999,
        },
      ],
    };
    const result = query({
      documents: [dangling],
      events: [
        ...creationEvents([researchDocument()]),
        event('b9999999-0000-4000-8000-000000000000', DANGLING_HYP_ID, 1, 'record_created'),
      ],
      query: { entity_uuid: DANGLING_HYP_ID },
    });
    expect(result.entities[0]?.derived_status).toBe('invalid');
    expect(result.entities[0]?.reasons).toEqual(['structural_dangling_reference']);
    expect(result.entities[0]?.diagnostics.map((entry) => entry.code)).toEqual(['dangling_reference']);
    expect(result.structure.valid).toBe(false);
  });

  it('finding 7: created_event_uuid only comes from a revision-1 event', () => {
    const revisionTwoOnly = createReasoningEvent([], {
      id: EVENT_HYP_LATEST_ID,
      entityId: HYP_OPEN_ID,
      revision: 2,
      event: 'record_updated',
      state: 'researching',
    });
    const result = query({
      events: [revisionTwoOnly],
      query: { entity_uuid: HYP_OPEN_ID },
    });
    expect(result.entities[0]?.created_event_uuid).toBeUndefined();
    expect(result.entities[0]?.latest_event_uuid).toBe(EVENT_HYP_LATEST_ID);
    expect(result.entities[0]?.latest_revision).toBe(2);
  });
});

describe('residual hidden-info regression coverage', () => {
  it('omits rejected visible-event UUIDs from duplicate and state diagnostics', () => {
    const duplicateA = event('c2222222-0000-4000-8000-000000000001', HYP_OPEN_ID, 2, 'record_updated', 'researching');
    const duplicateB = event('c2222222-0000-4000-8000-000000000002', HYP_OPEN_ID, 2, 'record_updated', 'researching');
    const mismatch = event('c2222222-0000-4000-8000-000000000003', HYP_OPEN_ID, 3, 'record_updated', 'confirmed');
    const result = query({
      events: [...creationEvents([researchDocument()]), duplicateA, duplicateB, mismatch],
      query: { entity_uuid: HYP_OPEN_ID },
    });

    expect(result.structure).toEqual({ valid: true, diagnostics: [] });
    expect(result.entities[0]?.diagnostics).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(duplicateA.id);
    expect(JSON.stringify(result)).not.toContain(duplicateB.id);
    expect(JSON.stringify(result)).not.toContain(mismatch.id);
  });

  it('filters a hidden superseding OBS out of closure reasons', () => {
    const visibleObsId = 'c3333333-0000-4000-8000-000000000001';
    const visibleLemmaId = 'c3333333-0000-4000-8000-000000000002';
    const document = parseResearchOrgDocument(
      [
        docHeader(),
        node('OBS', 'Visible superseded observation', {
          ID: visibleObsId,
          ATTR: 'expected',
          SOURCE: 'artifact:visible-old@v1',
          OBSERVED_AT: '2026-12-01T00:00:00Z',
          VERSION: 'cuda-12.4-driver-550',
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        node('OBS', 'Hidden superseding observation', {
          ID: SECRET_OBS_NEW_ID,
          ATTR: 'expected',
          SOURCE: 'artifact:hidden-new@v2',
          OBSERVED_AT: '2026-12-10T00:00:00Z',
          VERSION: 'cuda-12.10-driver-590',
          SCOPE,
          READERS: 'owner',
        }),
        node('LEMMA', 'Visible dependent lemma', {
          ID: visibleLemmaId,
          FROM: visibleObsId,
          SCOPE,
          READERS: 'owner,research-agent',
        }),
      ].join('\n\n'),
      'hidden-closure.org'
    );
    const result = query({
      documents: [document],
      events: [
        event('c3333333-0000-4000-8000-000000000003', visibleObsId, 1, 'record_created'),
        event('c3333333-0000-4000-8000-000000000004', SECRET_OBS_NEW_ID, 1, 'record_created'),
        event('c3333333-0000-4000-8000-000000000005', visibleLemmaId, 1, 'record_created'),
      ],
      query: { entity_uuid: visibleLemmaId },
    });

    expect(result.closure.closed).toBe(true);
    expect(result.closure.roots.map((root) => root.root_uuid)).toEqual([visibleLemmaId]);
    expect(JSON.stringify(result.closure)).not.toContain(SCOPE);
    expect(JSON.stringify(result.closure)).not.toContain(SECRET_OBS_NEW_ID);
    expect(JSON.stringify(result)).not.toContain('superseded_obs_in_scope');
    expect(JSON.stringify(result)).not.toContain(SECRET_OBS_NEW_ID);
  });

  it('keeps visible supersession world state when a newer OBS is hidden', () => {
    const baseline = query({ query: { entity_uuid: LEMMA_ID } });
    expect(baseline.entities[0]?.derived_status).toBe('needs_reverification');
    expect(baseline.entities[0]?.related_uuids).toEqual([OBS_OLD_ID]);

    const hiddenDocument = parseResearchOrgDocument(
      [
        docHeader(),
        node('OBS', 'Hidden newest observation in visible scope', {
          ID: SECRET_OBS_NEW_ID,
          ATTR: 'expected',
          SOURCE: 'artifact:hidden-world-state@v4',
          OBSERVED_AT: '2026-12-11T00:00:00Z',
          VERSION: 'cuda-12.11-driver-600',
          SCOPE,
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'hidden-world-state.org'
    );
    const base = researchDocument();
    const documents = [{ ...base, records: [...base.records, ...hiddenDocument.records] }];
    const withHidden = query({ documents, query: { entity_uuid: LEMMA_ID } });

    expect(withHidden.entities).toEqual(baseline.entities);
    const scopedBaseline = query({ query: { scope: SCOPE } });
    const scopedWithHidden = query({ documents, query: { scope: SCOPE } });
    expect(scopedWithHidden.scopes).toEqual(scopedBaseline.scopes);
    expect(scopedWithHidden.invalidation).toEqual(scopedBaseline.invalidation);
    expect(JSON.stringify(scopedWithHidden)).not.toContain(SECRET_OBS_NEW_ID);
  });

  it('does not throw for a malformed event with no entityId', () => {
    const malformedEvent = {
      id: 'c2222222-0000-4000-8000-000000000004',
      revision: 1,
      event: 'record_created',
    } as unknown as ReasoningEvent;

    expect(() => query({ events: [...creationEvents([researchDocument()]), malformedEvent] })).not.toThrow();
    const result = query({
      events: [...creationEvents([researchDocument()]), malformedEvent],
      query: { entity_uuid: HYP_OPEN_ID },
    });
    expect(result.structure).toEqual({ valid: true, diagnostics: [] });
    expect(JSON.stringify(result)).not.toContain(malformedEvent.id);
  });
});

describe('query filtering, OBS metadata, relations, and cycle diagnostics', () => {
  it('filters by entity type and exposes OBS observed_at, source, scope, and optional version', () => {
    const obsNoVersionId = 'c4444444-0000-4000-8000-000000000001';
    const base = researchDocument();
    const extra = parseResearchOrgDocument(
      [
        docHeader(),
        node('OBS', 'Versionless observation', {
          ID: obsNoVersionId,
          ATTR: 'expected',
          SOURCE: 'artifact:scan@v0',
          OBSERVED_AT: '2026-11-30T00:00:00Z',
          SCOPE: OUT_OF_SCOPE,
          READERS: 'owner,research-agent',
        }),
      ].join('\n\n'),
      'extra.org'
    );
    const result = query({
      documents: [{ ...base, records: [...base.records, ...extra.records] }],
      query: { entity_type: 'OBS' },
    });

    const withVersion = result.entities.find((entry) => entry.entity_uuid === OBS_NEW_ID);
    const withoutVersion = result.entities.find((entry) => entry.entity_uuid === obsNoVersionId);
    expect(withVersion).toMatchObject({
      entity_type: 'OBS',
      observed_at: '2026-12-05T00:00:00Z',
      version: 'cuda-12.6-driver-560',
      source: 'artifact:env-scan@v2',
      scope: [SCOPE],
    });
    expect(withoutVersion).toMatchObject({
      entity_type: 'OBS',
      observed_at: '2026-11-30T00:00:00Z',
      source: 'artifact:scan@v0',
      scope: [OUT_OF_SCOPE],
    });
    expect(withoutVersion).not.toHaveProperty('version');

    const text = formatReasoningDiagnostics(result);
    expect(text).toContain(`entity ${OBS_NEW_ID}`);
    expect(text).toContain('observed_at=2026-12-05T00:00:00Z');
    expect(text).toContain('version=cuda-12.6-driver-560');
    expect(text).toContain('source=artifact:env-scan@v2');
    expect(text).toContain(`scope=${SCOPE}`);
    expect(text).not.toContain(SECRET_OBS_ID);
  });

  it('includes incident relations in both JSON and text output when filtering by relation kind', () => {
    const result = query({ query: { entity_uuid: LEMMA_ID, relation: 'FROM' } });
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]?.relations).toEqual([
      { relation_kind: 'FROM', source_uuid: LEMMA_ID, target_uuid: OBS_OLD_ID },
    ]);
    const text = formatReasoningDiagnostics(result);
    expect(text).toContain(`relation FROM ${LEMMA_ID} -> ${OBS_OLD_ID}`);
    expect(text).toContain(`related=${OBS_OLD_ID}`);
  });

  it('reports visible cycle paths on structure, closure, and every entity in the cycle', () => {
    const lemmaA = 'c5555555-0000-4000-8000-000000000001';
    const lemmaB = 'c5555555-0000-4000-8000-000000000002';
    const document = parseResearchOrgDocument(
      [
        docHeader(),
        node('LEMMA', 'Cycle lemma A', {
          ID: lemmaA,
          FROM: lemmaB,
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        node('LEMMA', 'Cycle lemma B', {
          ID: lemmaB,
          FROM: lemmaA,
          SCOPE,
          READERS: 'owner,research-agent',
        }),
      ].join('\n\n'),
      'cycle.org'
    );
    const result = query({
      documents: [document],
      closure_root_uuids: [lemmaA],
      query: { entity_type: 'LEMMA' },
    });

    expect(result.structure.valid).toBe(false);
    expect(result.structure.diagnostics).toContainEqual({
      code: 'cycle_detected',
      entity_uuid: lemmaB,
      path: [lemmaA, lemmaB, lemmaA],
    });
    expect(result.closure.closed).toBe(false);
    expect(result.closure.reasons).toContainEqual({
      code: 'cycle',
      entity_uuid: lemmaA,
      path: [lemmaA, lemmaB, lemmaA],
    });
    for (const id of [lemmaA, lemmaB]) {
      const entity = result.entities.find((entry) => entry.entity_uuid === id);
      expect(entity).toMatchObject({
        entity_uuid: id,
        derived_status: 'invalid',
        reasons: ['structural_cycle_detected'],
      });
      expect(entity?.diagnostics).toContainEqual({
        code: 'cycle_detected',
        entity_uuid: lemmaB,
        path: [lemmaA, lemmaB, lemmaA],
      });
    }
    const text = formatReasoningDiagnostics(result);
    expect(text).toContain(`path=${lemmaA}->${lemmaB}->${lemmaA}`);
    expect(text).toContain('derived=invalid');
  });

  it('redacts partial cycle paths that traverse a hidden entity while failing closure closed', () => {
    const visibleLemma = 'c6666666-0000-4000-8000-000000000001';
    const hiddenLemma = 'c6666666-0000-4000-8000-000000000002';
    const document = parseResearchOrgDocument(
      [
        docHeader(),
        node('LEMMA', 'Visible cycle member', {
          ID: visibleLemma,
          FROM: hiddenLemma,
          SCOPE,
          READERS: 'owner,research-agent',
        }),
        node('LEMMA', 'Owner-only cycle member', {
          ID: hiddenLemma,
          FROM: visibleLemma,
          SCOPE,
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'hidden-cycle.org'
    );
    const result = query({
      documents: [document],
      closure_root_uuids: [visibleLemma],
      query: { entity_uuid: visibleLemma },
    });

    expect(result.structure.diagnostics).toEqual([]);
    expect(result.closure.closed).toBe(false);
    expect(result.closure.reasons).toEqual([
      { code: 'structural_invalid', path: [visibleLemma] },
    ]);
    expect(JSON.stringify(result)).not.toContain(hiddenLemma);
    expect(JSON.stringify(result)).not.toContain(`${visibleLemma}->${visibleLemma}`);
  });
});
