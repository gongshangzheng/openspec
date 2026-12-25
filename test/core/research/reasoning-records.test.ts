import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  parseResearchOrgDocument,
  RESEARCH_TYP_TODO_VALUE,
} from '../../../src/core/research/org-entity-model.js';
import {
  appendReasoningEvent,
  appendReasoningRecord,
  createReasoningEvent,
  createReasoningUuid,
  parseReasoningDocument,
  parseReasoningEventsDocument,
  ReasoningValidationError,
  validateReasoningGraph,
  writeReasoningOrgFile,
  type ReasoningEvent,
} from '../../../src/core/research/reasoning-records.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const OBS_2_ID = '56bda36f-9988-4992-a1c8-48e6f0473ee4';
const OBS_3_ID = '57bda36f-9988-4992-a1c8-48e6f0473ee5';
const OBS_4_ID = '58bda36f-9988-4992-a1c8-48e6f0473ee6';
const LEMMA_ID = 'bdd5a1e5-4459-4d03-becb-370a70b13bf4';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const CONC_2_ID = '4f946e50-068a-4f76-a34a-a2a89c09e5ea';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const EVENT_1_ID = 'a1111111-1111-4111-8111-111111111111';
const EVENT_2_ID = 'a2222222-2222-4222-8222-222222222222';
const EVENT_3_ID = 'a3333333-3333-4333-8333-333333333333';

function docHeader(extra: string[] = []): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    ...extra,
    '',
  ].join('\n');
}

function node(type: string, title: string, props: Record<string, string>, body = ''): string {
  const lines = [
    `** ${type} ${title}`,
    ':PROPERTIES:',
    ...Object.entries(props).map(([k, v]) => (v === '' ? `:${k}:` : `:${k}: ${v}`)),
    ':END:',
  ];
  if (body) lines.push(body);
  return lines.join('\n');
}

const AUDIO_ATTENTION_EXAMPLE = [
  docHeader(),
  node('QUESTION', 'Does disabling cross-frame attention increase WER?', {
    ID: QUESTION_ID,
    DOMAIN_ID,
    QUESTION: 'Does disabling cross-frame attention increase WER under the fixed corpus?',
    METRIC_REF: DEF_ID,
    STOP_CONDITION: 'Support or refutation reaches the declared sample threshold.',
    VERSION: '1',
    SOURCE: 'repo:torcho-spec:docs/audio-research/owner-request.org@094182b160824bbe03ca05d6614ba14bb14ebc26',
    SCOPE: 'synthetic-noisy-speech@2026-12',
    READERS: 'owner,research-agent',
  }),
  node('DEF', 'Word error rate', {
    ID: DEF_ID,
    SOURCE: 'repo:asr-eval:docs/evaluation-spec.org@2a0f4baa7dd64ce916f0ba4bc85f0317810a7bd2',
    SCOPE: 'synthetic-noisy-speech@2026-12',
    READERS: 'owner,research-agent',
  }),
  node('AXIOM', 'Fixed corpus and training budget', {
    ID: AXIOM_ID,
    SOURCE: 'artifact:dataset-manifest@2026-12',
    SCOPE: 'synthetic-noisy-speech@2026-12',
    READERS: 'owner,research-agent',
  }),
  node('HYP', 'Removing cross-frame attention increases WER', {
    ID: HYP_ID,
    STATE: 'researching',
    QUESTION: QUESTION_ID,
    AUTHOR_ID: 'research-agent@1',
    FROM: AXIOM_ID,
    SCOPE: 'synthetic-noisy-speech@2026-12',
    READERS: 'owner,research-agent',
  }),
  node('EXP', '音频注意力层消融实验', {
    ID: EXP_ID,
    STATE: 'planned',
    HYP: HYP_ID,
    AUTHOR_ID: 'research-agent@1',
    VARIABLE: 'attention.cross_frame.enabled false -> true',
    SCOPE: 'synthetic-noisy-speech@2026-12',
    READERS: 'owner,research-agent',
  }),
  node('OBS', 'Planned baseline observation', {
    ID: OBS_ID,
    ATTR: 'expected',
    AUTHOR_ID: 'research-agent@1',
    SOURCE: 'artifact:acceptance-plan@2026-12-draft',
    OBSERVED_AT: '2026-12-23T00:00:00Z',
    EXP: EXP_ID,
    SCOPE: 'synthetic-noisy-speech@2026-12',
    READERS: 'owner,research-agent',
  }),
  node('LEMMA', 'Single-layer ablation isolates cross-frame effect', {
    ID: LEMMA_ID,
    FROM: AXIOM_ID,
    ASSUMES: DEF_ID,
    SCOPE: 'synthetic-noisy-speech@2026-12',
    READERS: 'owner,research-agent',
  }),
  node('CONC', 'Pending accepted conclusion placeholder', {
    ID: CONC_ID,
    HYP: HYP_ID,
    FROM: EXP_ID,
    AUTHOR_ID: 'research-agent@1',
    SCOPE: 'synthetic-noisy-speech@2026-12',
    READERS: 'owner,research-agent',
  }),
  node('JUDGMENT', 'Independent acceptance judgment', {
    ID: JUDGMENT_ID,
    JUDGE_KIND: 'program',
    JUDGE_ID: 'acceptance-verifier@1',
    TARGET: CONC_ID,
    EVIDENCE: EXP_ID,
    SCOPE: 'synthetic-noisy-speech@2026-12',
    VERSION: 'audio-acceptance-v1',
    READERS: 'owner,research-agent',
  }),
].join('\n\n');

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tspec-reasoning-'));
  tempDirs.push(dir);
  return dir;
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    expect.unreachable(`expected ReasoningValidationError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(ReasoningValidationError);
    expect((err as ReasoningValidationError).code).toBe(code);
  }
}

describe('reasoning entity identity, immutable records and relations', () => {
  it('parses and validates the full audio attention example without mutation', () => {
    const doc = parseReasoningDocument(AUDIO_ATTENTION_EXAMPLE, 'audio.org');
    expect(doc.records).toHaveLength(9);
    const obs = doc.records.find((r) => r.type === 'OBS')!;
    expect(obs.source).toEqual({
      kind: 'artifact',
      name: 'acceptance-plan',
      target: '',
      commitOrVersion: '2026-12-draft',
    });

    const events = appendReasoningEvent([], {
      id: EVENT_1_ID,
      entityId: OBS_ID,
      event: 'record_created',
    });
    const result = validateReasoningGraph([doc], events);
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.events.get(OBS_ID)?.[0].id).toBe(EVENT_1_ID);
    expect(result.events.get(OBS_ID)?.[0].revision).toBe(1);
    expect(obs.properties.STALE).toBeUndefined();
    expect(obs.properties.CURRENT_STATE).toBeUndefined();
    expect(obs.properties.CREATED_AT).toBeUndefined();
    expect(obs.properties.UPDATED_AT).toBeUndefined();
  });

  it('reuses documents parsed by parseResearchOrgDocument from org-entity-model.ts', () => {
    const content = [
      docHeader(),
      node('DEF', 'Metric', {
        ID: DEF_ID,
        SCOPE: 's1',
        READERS: 'owner',
      }),
      node('OBS', 'Observation', {
        ID: OBS_ID,
        ATTR: 'expected',
        SOURCE: 'artifact:run-1@v1',
        OBSERVED_AT: '2026-12-01T09:00:00Z',
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ].join('\n\n');
    const orgDoc = parseResearchOrgDocument(content, 'shared.org');
    const result = validateReasoningGraph([orgDoc]);
    expect(result.valid).toBe(true);
    expect(result.obsWorldState.get('s1')?.currentObsId).toBe(OBS_ID);
  });

  it('rejects duplicate entity UUIDs, duplicate event UUIDs, and missing types', () => {
    const dupEntity = [
      docHeader(),
      node('DEF', 'First', { ID: DEF_ID, SCOPE: 's1', READERS: 'owner' }),
      node('DEF', 'Second', { ID: DEF_ID, SCOPE: 's1', READERS: 'owner' }),
    ].join('\n\n');
    expectCode(() => parseReasoningDocument(dupEntity, 'dup.org'), 'duplicate_entity_id');

    expectCode(
      () => parseReasoningDocument('#+TITLE: Missing\n** DEF No directive\n', 'missing.org'),
      'missing_typ_todo'
    );

    const e1 = createReasoningEvent([], { id: EVENT_1_ID, entityId: OBS_ID, event: 'created' });
    expectCode(
      () => createReasoningEvent([e1], { id: EVENT_1_ID, entityId: OBS_ID, event: 'second' }),
      'duplicate_event_id'
    );

    const e2 = createReasoningEvent([e1], { id: EVENT_2_ID, entityId: OBS_ID, event: 'annotated' });
    expect(e2.revision).toBe(2);
    expect(e2.id).toBe(EVENT_2_ID);
  });

  it('rejects overwriting or deleting immutable records while preserving original file bytes', () => {
    const dir = makeTempDir();
    const filePath = join(dir, 'topic.org');
    const initial = [
      docHeader(),
      node('DEF', 'WER definition', {
        ID: DEF_ID,
        SOURCE: 'repo:asr:docs/wer.org@abc123',
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ].join('\n\n');
    writeReasoningOrgFile(filePath, initial);
    const beforeBytes = readFileSync(filePath, 'utf8');

    const mutated = initial.replace('docs/wer.org@abc123', 'docs/wer.org@def456');
    expectCode(() => writeReasoningOrgFile(filePath, mutated), 'immutable_record_mutation');
    expect(readFileSync(filePath, 'utf8')).toBe(beforeBytes);

    const deleted = docHeader();
    expectCode(() => writeReasoningOrgFile(filePath, deleted), 'immutable_record_mutation');
    expect(readFileSync(filePath, 'utf8')).toBe(beforeBytes);

    const withStaleWriteback = initial.replace(':READERS: owner', ':READERS: owner\n:STALE: true');
    expectCode(() => writeReasoningOrgFile(filePath, withStaleWriteback), 'unknown_property');
    expect(readFileSync(filePath, 'utf8')).toBe(beforeBytes);

    const doc = parseReasoningDocument(initial, 'topic.org');
    expectCode(
      () => appendReasoningRecord(doc.records, doc.records[0], 'topic.org', DOMAIN_ID),
      'duplicate_entity_id'
    );
  });
});

describe('Org nodes, PROPERTIES drawers and time semantics', () => {
  it('keeps machine fields and UUID references unchanged when title and prose change', () => {
    const base = [
      docHeader(),
      node('OBS', 'Original title', {
        ID: OBS_ID,
        ATTR: 'expected',
        SOURCE: 'artifact:ds@v1',
        OBSERVED_AT: '2026-12-01T09:00:00Z',
        SCOPE: 's1',
        READERS: 'owner',
      }, 'Initial prose'),
      node('LEMMA', 'Derived lemma', {
        ID: LEMMA_ID,
        FROM: OBS_ID,
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ].join('\n\n');
    const renamed = base
      .replace('Original title', 'Completely renamed title with EXP and HYP words')
      .replace('Initial prose', 'Changed prose claiming :REFUTES: fake-id');

    const d1 = parseReasoningDocument(base, 'a.org');
    const d2 = parseReasoningDocument(renamed, 'a.org');
    expect(d2.records[0].uuid).toBe(d1.records[0].uuid);
    expect(d2.records[0].properties).toEqual(d1.records[0].properties);
    expect(d2.records[1].properties.FROM).toBe(OBS_ID);
    const g2 = validateReasoningGraph([d2]);
    expect(g2.valid).toBe(true);
    expect(g2.relations).toEqual([{ from: LEMMA_ID, to: OBS_ID, kind: 'FROM' }]);
  });

  it('ignores filesystem mtime when ordering OBSERVED_AT', () => {
    const dir = makeTempDir();
    const olderFile = join(dir, 'older-obs.org');
    const newerFile = join(dir, 'newer-obs.org');
    const olderContent = [
      docHeader(),
      node('OBS', 'Earlier observation', {
        ID: OBS_ID,
        ATTR: 'expected',
        SOURCE: 'artifact:h100@v1',
        OBSERVED_AT: '2026-12-01T09:00:00Z',
        SCOPE: 'lab-a/h100-count',
        READERS: 'owner',
      }),
    ].join('\n\n');
    const newerContent = [
      docHeader(),
      node('OBS', 'Later observation', {
        ID: OBS_2_ID,
        ATTR: 'expected',
        SOURCE: 'artifact:h100@v2',
        OBSERVED_AT: '2026-12-02T09:00:00Z',
        SCOPE: 'lab-a/h100-count',
        READERS: 'owner',
      }),
    ].join('\n\n');
    writeFileSync(olderFile, olderContent, 'utf8');
    writeFileSync(newerFile, newerContent, 'utf8');
    // Touch the older observation file to a far-future mtime.
    utimesSync(olderFile, new Date('2030-01-01T00:00:00Z'), new Date('2030-01-01T00:00:00Z'));

    const dOld = parseReasoningDocument(readFileSync(olderFile, 'utf8'), olderFile);
    const dNew = parseReasoningDocument(readFileSync(newerFile, 'utf8'), newerFile);
    const result = validateReasoningGraph([dOld, dNew]);
    expect(result.valid).toBe(true);
    expect(result.obsWorldState.get('lab-a/h100-count')?.currentObsId).toBe(OBS_2_ID);
    expect(result.obsWorldState.get('lab-a/h100-count')?.currentObservedAt).toBe('2026-12-02T09:00:00Z');
  });

  it('validates SOURCE omission, empty value, and syntax boundaries', () => {
    const defNoSource = parseReasoningDocument(
      [docHeader(), node('DEF', 'No source allowed', { ID: DEF_ID, SCOPE: 's1', READERS: 'owner' })].join('\n\n'),
      'def.org'
    );
    expect(defNoSource.records[0].source).toBeUndefined();

    const axiomNoSource = parseReasoningDocument(
      [docHeader(), node('AXIOM', 'No source allowed', { ID: AXIOM_ID, SCOPE: 's1', READERS: 'owner' })].join('\n\n'),
      'axiom.org'
    );
    expect(axiomNoSource.records[0].source).toBeUndefined();

    expectCode(
      () =>
        parseReasoningDocument(
          [docHeader(), node('DEF', 'Empty source', { ID: DEF_ID, SOURCE: '', SCOPE: 's1', READERS: 'owner' })].join('\n\n'),
          'def.org'
        ),
      'source_empty'
    );
    expectCode(
      () =>
        parseReasoningDocument(
          [docHeader(), node('OBS', 'Empty source', { ID: OBS_ID, ATTR: 'expected', OBSERVED_AT: '2026-12-01T09:00:00Z', SOURCE: '', SCOPE: 's1', READERS: 'owner' })].join('\n\n'),
          'obs.org'
        ),
      'source_empty'
    );
    expectCode(
      () =>
        parseReasoningDocument(
          [docHeader(), node('OBS', 'Missing source', { ID: OBS_ID, ATTR: 'expected', OBSERVED_AT: '2026-12-01T09:00:00Z', SCOPE: 's1', READERS: 'owner' })].join('\n\n'),
          'obs.org'
        ),
      'missing_required_property'
    );
    expectCode(
      () =>
        parseReasoningDocument(
          [docHeader(), node('DEF', 'Bad source', { ID: DEF_ID, SOURCE: 'free text note', SCOPE: 's1', READERS: 'owner' })].join('\n\n'),
          'def.org'
        ),
      'invalid_source'
    );
  });
});

describe('minimal attributes, forbidden keys and events', () => {
  it('rejects copied state, derived fields, legacy bridge keys, :TYPE:, and duplicate :STATE:', () => {
    for (const forbidden of ['TYPE', 'CREATED_AT', 'UPDATED_AT', 'STALE', 'CURRENT_STATE', 'SPEC_SCENARIOS', 'ACCEPTANCE_DEPENDS_ON', 'REASONING_REFS']) {
      const content = [
        docHeader(),
        node('DEF', 'Forbidden key', {
          ID: DEF_ID,
          SCOPE: 's1',
          READERS: 'owner',
          [forbidden]: 'x',
        }),
      ].join('\n\n');
      expectCode(() => parseReasoningDocument(content, 'bad.org'), 'unknown_property');
    }

    const judgmentWithAuthor = [
      docHeader(),
      node('JUDGMENT', 'Bad judgment', {
        ID: JUDGMENT_ID,
        JUDGE_KIND: 'human',
        JUDGE_ID: 'owner',
        AUTHOR_ID: 'owner',
        TARGET: CONC_ID,
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ].join('\n\n');
    expectCode(() => parseReasoningDocument(judgmentWithAuthor, 'bad.org'), 'unknown_property');

    const dupState = [
      docHeader(),
      '** HYP Duplicate state',
      ':PROPERTIES:',
      `:ID: ${HYP_ID}`,
      ':STATE: researching',
      ':STATE: open',
      `:QUESTION: ${QUESTION_ID}`,
      ':SCOPE: s1',
      ':READERS: owner',
      ':END:',
    ].join('\n');
    expectCode(() => parseReasoningDocument(dupState, 'dup-state.org'), 'duplicate_state');
  });

  it('rejects state transition events missing required fields and detects state mismatch', () => {
    const missingRevision = [
      '* Event missing revision',
      ':PROPERTIES:',
      `:ID: ${EVENT_1_ID}`,
      `:ENTITY: ${HYP_ID}`,
      ':EVENT: open_hypothesis',
      ':END:',
    ].join('\n');
    expectCode(() => parseReasoningEventsDocument(missingRevision, 'events.org'), 'missing_event_field');

    const missingEntity = [
      '* Event missing entity',
      ':PROPERTIES:',
      `:ID: ${EVENT_1_ID}`,
      ':REVISION: 1',
      ':EVENT: open_hypothesis',
      ':END:',
    ].join('\n');
    expectCode(() => parseReasoningEventsDocument(missingEntity, 'events.org'), 'missing_event_field');

    const missingEventName = [
      '* Event missing event name',
      ':PROPERTIES:',
      `:ID: ${EVENT_1_ID}`,
      `:ENTITY: ${HYP_ID}`,
      ':REVISION: 1',
      ':END:',
    ].join('\n');
    expectCode(() => parseReasoningEventsDocument(missingEventName, 'events.org'), 'missing_event_field');

    const validEventsOrg = [
      '* Create HYP',
      ':PROPERTIES:',
      `:ID: ${EVENT_1_ID}`,
      `:ENTITY: ${HYP_ID}`,
      ':REVISION: 1',
      ':EVENT: create_hypothesis',
      ':STATE: researching',
      ':END:',
      '* Open HYP',
      ':PROPERTIES:',
      `:ID: ${EVENT_2_ID}`,
      `:ENTITY: ${HYP_ID}`,
      ':REVISION: 2',
      ':EVENT: open_hypothesis',
      ':STATE: open',
      ':END:',
    ].join('\n');
    const parsedEvents = parseReasoningEventsDocument(validEventsOrg, 'events.org');
    expect(parsedEvents).toHaveLength(2);
    expect(parsedEvents[1].revision).toBe(2);

    const doc = parseReasoningDocument(AUDIO_ATTENTION_EXAMPLE, 'audio.org');
    const mismatch = validateReasoningGraph([doc], parsedEvents);
    expect(mismatch.valid).toBe(false);
    expect(mismatch.diagnostics.some((d) => d.code === 'state_mismatch')).toBe(true);
  });

  it('rejects duplicate event UUIDs and non-monotonic duplicate revisions', () => {
    const dup = [
      '* Ev 1',
      ':PROPERTIES:',
      `:ID: ${EVENT_1_ID}`,
      `:ENTITY: ${OBS_ID}`,
      ':REVISION: 1',
      ':EVENT: record_created',
      ':END:',
      '* Ev 2',
      ':PROPERTIES:',
      `:ID: ${EVENT_1_ID}`,
      `:ENTITY: ${OBS_ID}`,
      ':REVISION: 2',
      ':EVENT: annotated',
      ':END:',
    ].join('\n');
    expectCode(() => parseReasoningEventsDocument(dup, 'events.org'), 'duplicate_event_id');

    const dupRev = [
      '* Ev 1',
      ':PROPERTIES:',
      `:ID: ${EVENT_1_ID}`,
      `:ENTITY: ${OBS_ID}`,
      ':REVISION: 1',
      ':EVENT: record_created',
      ':END:',
      '* Ev 2',
      ':PROPERTIES:',
      `:ID: ${EVENT_2_ID}`,
      `:ENTITY: ${OBS_ID}`,
      ':REVISION: 1',
      ':EVENT: annotated',
      ':END:',
    ].join('\n');
    expectCode(() => parseReasoningEventsDocument(dupRev, 'events.org'), 'duplicate_event_revision');
  });
});

describe('relation types, structured anomaly review and cycles', () => {
  it('rejects invalid relation sources, targets, duplicate items, empty list entries and dangling refs', () => {
    const expWithBy = [
      docHeader(),
      node('EXP', 'Bad BY source', {
        ID: EXP_ID,
        STATE: 'planned',
        HYP: HYP_ID,
        BY: EXP_ID,
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ].join('\n\n');
    expectCode(() => parseReasoningDocument(expWithBy, 'bad.org'), 'invalid_relation_source');

    const dupListItem = [
      docHeader(),
      node('LEMMA', 'Dup FROM', {
        ID: LEMMA_ID,
        FROM: `${DEF_ID}, ${DEF_ID}`,
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ].join('\n\n');
    expectCode(() => parseReasoningDocument(dupListItem, 'bad.org'), 'duplicate_relation_item');

    const emptyListItem = [
      docHeader(),
      node('LEMMA', 'Empty comma item', {
        ID: LEMMA_ID,
        FROM: `${DEF_ID},`,
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ].join('\n\n');
    expectCode(() => parseReasoningDocument(emptyListItem, 'bad.org'), 'invalid_list_value');

    const assumesObs = parseReasoningDocument(
      [
        docHeader(),
        node('OBS', 'Observation', {
          ID: OBS_ID,
          ATTR: 'expected',
          SOURCE: 'artifact:obs@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          SCOPE: 's1',
          READERS: 'owner',
        }),
        node('LEMMA', 'Bad ASSUMES target', {
          ID: LEMMA_ID,
          ASSUMES: OBS_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'bad.org'
    );
    const badTargetResult = validateReasoningGraph([assumesObs]);
    expect(badTargetResult.valid).toBe(false);
    expect(badTargetResult.diagnostics.some((d) => d.code === 'invalid_relation_target')).toBe(true);

    const dangling = parseReasoningDocument(
      [
        docHeader(),
        node('LEMMA', 'Dangling FROM', {
          ID: LEMMA_ID,
          FROM: createReasoningUuid(),
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'bad.org'
    );
    const danglingResult = validateReasoningGraph([dangling]);
    expect(danglingResult.valid).toBe(false);
    expect(danglingResult.diagnostics.some((d) => d.code === 'dangling_reference')).toBe(true);
  });

  it('rejects expected OBS REFUTES and unreviewed anomaly OBS REFUTES while accepting pending review', () => {
    const baseQuestionAndHyp = [
      node('QUESTION', 'Q', {
        ID: QUESTION_ID,
        DOMAIN_ID,
        QUESTION: 'Q?',
        METRIC_REF: DEF_ID,
        STOP_CONDITION: 'done',
        VERSION: '1',
        SCOPE: 's1',
        READERS: 'owner',
      }),
      node('HYP', 'H', {
        ID: HYP_ID,
        STATE: 'testing',
        QUESTION: QUESTION_ID,
        AUTHOR_ID: 'research-agent@1',
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ];

    const expectedRefutes = parseReasoningDocument(
      [
        docHeader(),
        ...baseQuestionAndHyp,
        node('OBS', 'Expected obs', {
          ID: OBS_ID,
          ATTR: 'expected',
          AUTHOR_ID: 'research-agent@1',
          SOURCE: 'artifact:obs@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          REFUTES: HYP_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'expected.org'
    );
    expect(validateReasoningGraph([expectedRefutes]).diagnostics.some((d) => d.code === 'invalid_refutes_source')).toBe(true);

    const pendingAnomaly = parseReasoningDocument(
      [
        docHeader(),
        ...baseQuestionAndHyp,
        node('OBS', 'Anomaly pending', {
          ID: OBS_ID,
          ATTR: 'anomaly',
          AUTHOR_ID: 'research-agent@1',
          SOURCE: 'artifact:obs@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'pending.org'
    );
    const pendingRes = validateReasoningGraph([pendingAnomaly]);
    expect(pendingRes.valid).toBe(true);
    expect(pendingRes.anomalyReviews.get(OBS_ID)).toBe('pending_review');
    expect(pendingRes.derivedStatuses.get(OBS_ID)?.status).toBe('pending_review');
    expect(pendingRes.derivedStatuses.get(HYP_ID)?.status).toBe('valid');

    const unreviewedRefutes = parseReasoningDocument(
      [
        docHeader(),
        ...baseQuestionAndHyp,
        node('OBS', 'Unreviewed anomaly refuting', {
          ID: OBS_ID,
          ATTR: 'anomaly',
          AUTHOR_ID: 'research-agent@1',
          SOURCE: 'artifact:obs@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          REFUTES: HYP_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'unreviewed.org'
    );
    expect(validateReasoningGraph([unreviewedRefutes]).diagnostics.some((d) => d.code === 'review_missing')).toBe(true);

    const selfReviewed = parseReasoningDocument(
      [
        docHeader(),
        ...baseQuestionAndHyp,
        node('DEF', 'Evidence def', { ID: DEF_ID, SCOPE: 's1', READERS: 'owner' }),
        node('OBS', 'Self reviewed anomaly', {
          ID: OBS_ID,
          ATTR: 'anomaly',
          AUTHOR_ID: 'research-agent@1',
          SOURCE: 'artifact:obs@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          REFUTES: HYP_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
        node('JUDGMENT', 'Non-independent review', {
          ID: JUDGMENT_ID,
          JUDGE_KIND: 'ai',
          JUDGE_ID: 'research-agent@1',
          TARGET: OBS_ID,
          REVIEW_OF: OBS_ID,
          VERDICT: 'review_confirmed',
          EVIDENCE: DEF_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'self.org'
    );
    const selfRes = validateReasoningGraph([selfReviewed]);
    expect(selfRes.valid).toBe(false);
    expect(selfRes.diagnostics.some((d) => d.code === 'judge_not_independent')).toBe(true);
    expect(selfRes.diagnostics.some((d) => d.code === 'review_missing')).toBe(true);

    const confirmed = parseReasoningDocument(
      [
        docHeader(),
        ...baseQuestionAndHyp,
        node('DEF', 'Evidence def', { ID: DEF_ID, SCOPE: 's1', READERS: 'owner' }),
        node('OBS', 'Confirmed anomaly', {
          ID: OBS_ID,
          ATTR: 'anomaly',
          AUTHOR_ID: 'research-agent@1',
          SOURCE: 'artifact:obs@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          REFUTES: HYP_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
        node('JUDGMENT', 'Independent review', {
          ID: JUDGMENT_ID,
          JUDGE_KIND: 'human',
          JUDGE_ID: 'owner',
          TARGET: OBS_ID,
          REVIEW_OF: OBS_ID,
          VERDICT: 'review_confirmed',
          EVIDENCE: DEF_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'confirmed.org'
    );
    const confirmedRes = validateReasoningGraph([confirmed]);
    expect(confirmedRes.valid).toBe(true);
    expect(confirmedRes.anomalyReviews.get(OBS_ID)).toBe('review_confirmed');
    expect(confirmedRes.relations.some((r) => r.from === OBS_ID && r.to === HYP_ID && r.kind === 'REFUTES')).toBe(true);
  });

  it('rejects pending verdict and non-review verdicts on REVIEW_OF JUDGMENT', () => {
    const pendingVerdict = [
      docHeader(),
      node('JUDGMENT', 'Pending verdict', {
        ID: JUDGMENT_ID,
        JUDGE_KIND: 'human',
        JUDGE_ID: 'owner',
        TARGET: CONC_ID,
        VERDICT: 'pending',
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ].join('\n\n');
    expectCode(() => parseReasoningDocument(pendingVerdict, 'bad.org'), 'invalid_verdict');

    const crossPurpose = [
      docHeader(),
      node('JUDGMENT', 'Wrong review verdict', {
        ID: JUDGMENT_ID,
        JUDGE_KIND: 'human',
        JUDGE_ID: 'owner',
        TARGET: OBS_ID,
        REVIEW_OF: OBS_ID,
        VERDICT: 'support',
        SCOPE: 's1',
        READERS: 'owner',
      }),
    ].join('\n\n');
    expectCode(() => parseReasoningDocument(crossPurpose, 'bad.org'), 'invalid_verdict');
  });

  it('detects cycles across FROM, ASSUMES, BY and REFUTES relations', () => {
    const lemmaA = '11111111-1111-4111-8111-111111111111';
    const lemmaB = '22222222-2222-4222-8222-222222222222';
    const fromCycle = parseReasoningDocument(
      [
        docHeader(),
        node('LEMMA', 'A', { ID: lemmaA, FROM: lemmaB, SCOPE: 's1', READERS: 'owner' }),
        node('LEMMA', 'B', { ID: lemmaB, FROM: lemmaA, SCOPE: 's1', READERS: 'owner' }),
      ].join('\n\n'),
      'cycle.org'
    );
    const fromCycleRes = validateReasoningGraph([fromCycle]);
    expect(fromCycleRes.valid).toBe(false);
    expect(fromCycleRes.diagnostics.some((d) => d.code === 'cycle_detected')).toBe(true);

    const hypB = '33333333-3333-4333-8333-333333333333';
    const refutesCycle = parseReasoningDocument(
      [
        docHeader(),
        node('QUESTION', 'Q', {
          ID: QUESTION_ID,
          DOMAIN_ID,
          QUESTION: 'Q?',
          METRIC_REF: DEF_ID,
          STOP_CONDITION: 'done',
          VERSION: '1',
          SCOPE: 's1',
          READERS: 'owner',
        }),
        node('HYP', 'H1', {
          ID: HYP_ID,
          STATE: 'testing',
          QUESTION: QUESTION_ID,
          REFUTES: hypB,
          SCOPE: 's1',
          READERS: 'owner',
        }),
        node('HYP', 'H2', {
          ID: hypB,
          STATE: 'testing',
          QUESTION: QUESTION_ID,
          REFUTES: HYP_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'refutes-cycle.org'
    );
    const refutesCycleRes = validateReasoningGraph([refutesCycle]);
    expect(refutesCycleRes.valid).toBe(false);
    const cycleDiag = refutesCycleRes.diagnostics.find((d) => d.code === 'cycle_detected');
    expect(cycleDiag?.path).toEqual([HYP_ID, hypB, HYP_ID]);

    const byFromCycle = parseReasoningDocument(
      [
        docHeader(),
        node('QUESTION', 'Q', {
          ID: QUESTION_ID,
          DOMAIN_ID,
          QUESTION: 'Q?',
          METRIC_REF: DEF_ID,
          STOP_CONDITION: 'done',
          VERSION: '1',
          SCOPE: 's1',
          READERS: 'owner',
        }),
        node('HYP', 'H', {
          ID: HYP_ID,
          STATE: 'testing',
          QUESTION: QUESTION_ID,
          BY: EXP_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
        node('EXP', 'E', {
          ID: EXP_ID,
          STATE: 'running',
          HYP: HYP_ID,
          FROM: HYP_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'by-from-cycle.org'
    );
    const byFromRes = validateReasoningGraph([byFromCycle]);
    expect(byFromRes.valid).toBe(false);
    expect(byFromRes.diagnostics.some((d) => d.code === 'cycle_detected')).toBe(true);
  });

  it('rejects JUDGMENT targeting or reviewing an entity without AUTHOR_ID and detects separate REVIEW_OF self-review', () => {
    const missingAuthorOnReview = parseReasoningDocument(
      [
        docHeader(),
        node('DEF', 'Target def', { ID: DEF_ID, SCOPE: 's1', READERS: 'owner' }),
        node('OBS', 'Anomaly without author', {
          ID: OBS_ID,
          ATTR: 'anomaly',
          SOURCE: 'artifact:obs@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          SCOPE: 's1',
          READERS: 'owner',
        }),
        node('JUDGMENT', 'Review with separate target', {
          ID: JUDGMENT_ID,
          JUDGE_KIND: 'human',
          JUDGE_ID: 'owner',
          TARGET: DEF_ID,
          REVIEW_OF: OBS_ID,
          VERDICT: 'review_confirmed',
          EVIDENCE: DEF_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'missing-author-review.org'
    );
    const missingRes = validateReasoningGraph([missingAuthorOnReview]);
    expect(missingRes.valid).toBe(false);
    expect(missingRes.diagnostics.some((d) => d.code === 'missing_author_id' && d.entityId === OBS_ID)).toBe(true);
    expect(missingRes.anomalyReviews.get(OBS_ID)).toBe('pending_review');

    const separateSelfReview = parseReasoningDocument(
      [
        docHeader(),
        node('DEF', 'Target def', { ID: DEF_ID, SCOPE: 's1', READERS: 'owner' }),
        node('OBS', 'Anomaly with author', {
          ID: OBS_ID,
          ATTR: 'anomaly',
          AUTHOR_ID: 'agent-a',
          SOURCE: 'artifact:obs@1',
          OBSERVED_AT: '2026-12-01T09:00:00Z',
          SCOPE: 's1',
          READERS: 'owner',
        }),
        node('JUDGMENT', 'Review matching OBS author', {
          ID: JUDGMENT_ID,
          JUDGE_KIND: 'ai',
          JUDGE_ID: 'agent-a',
          TARGET: DEF_ID,
          REVIEW_OF: OBS_ID,
          VERDICT: 'review_confirmed',
          EVIDENCE: DEF_ID,
          SCOPE: 's1',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'separate-self-review.org'
    );
    const selfRes = validateReasoningGraph([separateSelfReview]);
    expect(selfRes.valid).toBe(false);
    expect(selfRes.diagnostics.some((d) => d.code === 'judge_not_independent' && d.entityId === JUDGMENT_ID)).toBe(true);
    expect(selfRes.anomalyReviews.get(OBS_ID)).toBe('pending_review');
  });
});

describe('OBS class instances and derived current world state', () => {
  it('updates current world state per scope, breaks ties by event revision, and keeps out-of-scope conclusions valid', () => {
    const content = [
      docHeader(),
      node('OBS', 'Lab A 8x H100', {
        ID: OBS_ID,
        ATTR: 'expected',
        SOURCE: 'repo:infra:inventory.yaml@rev1',
        OBSERVED_AT: '2026-12-01T09:00:00Z',
        SCOPE: 'lab-a/h100-count',
        READERS: 'owner',
      }),
      node('OBS', 'Lab A 4x H100', {
        ID: OBS_2_ID,
        ATTR: 'expected',
        SOURCE: 'repo:infra:inventory.yaml@rev2',
        OBSERVED_AT: '2026-12-01T09:00:00Z',
        SCOPE: 'lab-a/h100-count',
        READERS: 'owner',
      }),
      node('OBS', 'Lab B env cuda 12.4', {
        ID: OBS_3_ID,
        ATTR: 'expected',
        SOURCE: 'artifact:env-b@1',
        OBSERVED_AT: '2026-12-01T09:00:00Z',
        VERSION: 'cuda-12.4-driver-550',
        SCOPE: 'lab-b/env/exp-4028',
        READERS: 'owner',
      }),
      node('CONC', 'Lab A capacity conclusion', {
        ID: CONC_ID,
        FROM: OBS_ID,
        SCOPE: 'lab-a/h100-count',
        READERS: 'owner',
      }),
      node('CONC', 'Lab B reproducibility conclusion', {
        ID: CONC_2_ID,
        FROM: OBS_3_ID,
        SCOPE: 'lab-b/env/exp-4028',
        READERS: 'owner',
      }),
    ].join('\n\n');
    const doc = parseReasoningDocument(content, 'obs.org');
    const events: readonly ReasoningEvent[] = [
      createReasoningEvent([], { id: EVENT_1_ID, entityId: OBS_ID, revision: 1, event: 'record_created' }),
      createReasoningEvent([], { id: EVENT_2_ID, entityId: OBS_2_ID, revision: 2, event: 'record_created' }),
      createReasoningEvent([], { id: EVENT_3_ID, entityId: OBS_3_ID, revision: 1, event: 'record_created' }),
    ];

    const result = validateReasoningGraph([doc], events);
    expect(result.valid).toBe(true);
    expect(result.obsWorldState.get('lab-a/h100-count')?.currentObsId).toBe(OBS_2_ID);
    expect(result.obsWorldState.get('lab-a/h100-count')?.supersededObsIds).toEqual([OBS_ID]);
    expect(result.obsWorldState.get('lab-b/env/exp-4028')?.currentObsId).toBe(OBS_3_ID);
    expect(result.obsWorldState.get('lab-b/env/exp-4028')?.currentVersion).toBe('cuda-12.4-driver-550');

    expect(result.derivedStatuses.get(CONC_ID)?.status).toBe('needs_reverification');
    expect(result.derivedStatuses.get(CONC_ID)?.relatedIds).toEqual([OBS_ID]);
    expect(result.derivedStatuses.get(CONC_2_ID)?.status).toBe('valid');

    // Original OBS record remains unmodified with no derived fields written back.
    expect(doc.records.find((r) => r.uuid === OBS_ID)?.properties.STALE).toBeUndefined();
    expect(doc.records.find((r) => r.uuid === CONC_ID)?.properties.STALE).toBeUndefined();
  });

  it('tracks object VERSION on environment OBS without affecting other scopes', () => {
    const content = [
      docHeader(),
      node('OBS', 'Lab A env v1', {
        ID: OBS_ID,
        ATTR: 'expected',
        SOURCE: 'artifact:env-a@1',
        OBSERVED_AT: '2026-12-01T09:00:00Z',
        VERSION: 'cuda-12.4-driver-550',
        SCOPE: 'lab-a/env/exp-4028',
        READERS: 'owner',
      }),
      node('OBS', 'Lab A env v2', {
        ID: OBS_2_ID,
        ATTR: 'expected',
        SOURCE: 'artifact:env-a@2',
        OBSERVED_AT: '2026-12-05T09:00:00Z',
        VERSION: 'cuda-12.6-driver-560',
        SCOPE: 'lab-a/env/exp-4028',
        READERS: 'owner',
      }),
      node('OBS', 'Lab B env v1', {
        ID: OBS_4_ID,
        ATTR: 'expected',
        SOURCE: 'artifact:env-b@1',
        OBSERVED_AT: '2026-12-01T09:00:00Z',
        VERSION: 'cuda-12.4-driver-550',
        SCOPE: 'lab-b/env/exp-4028',
        READERS: 'owner',
      }),
      node('CONC', 'Lab A env conc', { ID: CONC_ID, FROM: OBS_ID, SCOPE: 'lab-a/env/exp-4028', READERS: 'owner' }),
      node('CONC', 'Lab B env conc', { ID: CONC_2_ID, FROM: OBS_4_ID, SCOPE: 'lab-b/env/exp-4028', READERS: 'owner' }),
    ].join('\n\n');
    const result = validateReasoningGraph([parseReasoningDocument(content, 'env.org')]);
    expect(result.valid).toBe(true);
    expect(result.obsWorldState.get('lab-a/env/exp-4028')?.currentVersion).toBe('cuda-12.6-driver-560');
    expect(result.obsWorldState.get('lab-b/env/exp-4028')?.currentVersion).toBe('cuda-12.4-driver-550');
    expect(result.derivedStatuses.get(CONC_ID)?.status).toBe('needs_reverification');
    expect(result.derivedStatuses.get(CONC_2_ID)?.status).toBe('valid');
  });
});
