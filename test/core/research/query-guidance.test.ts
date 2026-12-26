import { describe, expect, it } from 'vitest';
import {
  parseResearchOrgDocument,
  RESEARCH_TYP_TODO_VALUE,
  type ResearchOrgDocument,
  type ResearchRecord,
} from '../../../src/core/research/org-entity-model.js';
import {
  formatResearchQueryDiagnostic,
  queryResearchEntities,
} from '../../../src/core/research/query-guidance.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const REFUTING_HYP_ID = 'c1f0a5d3-6b2e-4f18-9a7c-3e4b8d2f6a19';

function docHeader(): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: audio-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
  ].join('\n');
}

function node(type: string, title: string, properties: string[], body = ''): string {
  return [`** ${type} ${title}`, ':PROPERTIES:', ...properties, ':END:', body].filter(Boolean).join('\n');
}

function researchDocument(overrides: (content: string) => string = (content) => content): ResearchOrgDocument {
  const content = overrides([
    docHeader(),
    node('QUESTION', 'Audio attention question', [
      `:ID: ${QUESTION_ID}`,
      `:DOMAIN_ID: ${DOMAIN_ID}`,
      ':QUESTION: Does disabling cross-frame attention increase WER?',
      ':METRIC_REF: wer',
      ':STOP_CONDITION: support, refutation, or inconclusive at the declared threshold',
      ':VERSION: 1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('AXIOM', 'Fixed corpus', [
      `:ID: ${AXIOM_ID}`,
      ':SOURCE: artifact:dataset-manifest@2026-12',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner',
    ]),
    node('HYP', 'Attention increases WER', [
      `:ID: ${HYP_ID}`,
      ':STATE: researching',
      `:QUESTION: ${QUESTION_ID}`,
      ':AUTHOR_ID: research-agent@1',
      `:FROM: ${AXIOM_ID}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: research-agent',
    ]),
    node('EXP', 'Ablation experiment', [
      `:ID: ${EXP_ID}`,
      ':STATE: planned',
      `:HYP: ${HYP_ID}`,
      ':AUTHOR_ID: research-agent@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('CONC', 'Audio conclusion', [
      `:ID: ${CONC_ID}`,
      `:HYP: ${HYP_ID}`,
      ':AUTHOR_ID: research-agent@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('JUDGMENT', 'Independent judgment', [
      `:ID: ${JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@1',
      `:TARGET: ${HYP_ID}`,
      `:EVIDENCE: ${EXP_ID}`,
      ':VERDICT: refute',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
  ].join('\n\n'));
  return parseResearchOrgDocument(content, 'audio.org');
}

describe('research query projection and finite expansion', () => {
  it('returns the minimal entity projection without title, body, or implicit relations', () => {
    const result = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID },
    });

    expect(result.entities).toHaveLength(1);
    expect(Object.keys(result.entities[0]!)).toEqual([
      'entity_uuid',
      'entity_type',
      'domain_id',
      'state',
      'scope',
      'validity',
    ]);
    expect(result.entities[0]).toMatchObject({
      entity_uuid: HYP_ID,
      entity_type: 'HYP',
      domain_id: DOMAIN_ID,
      state: 'researching',
      scope: ['synthetic-noisy-speech@2026-12'],
      validity: { status: 'valid', reasons: [] },
    });
    expect(result.expansions).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('Attention increases WER');
  });

  it('expands basis and verification separately with stable relation UUIDs', () => {
    const documents = [researchDocument()];
    const basis = queryResearchEntities({
      documents,
      viewer_readers: ['owner', 'research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['basis'] },
    });
    expect(basis.expansions[0]?.relations.map((relation) => relation.relation_kind).sort()).toEqual([
      'FROM',
      'QUESTION',
    ]);
    expect(basis.diagnostics).toEqual([]);

    const verification = queryResearchEntities({
      documents,
      viewer_readers: ['owner', 'research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['verification'] },
    });
    expect(verification.expansions[0]?.relations.map((relation) => relation.target_uuid).sort()).toEqual([
      HYP_ID,
      EXP_ID,
    ]);
    expect(verification.expansions[0]?.relations[0]?.relation_uuid)
      .toBe(verification.expansions[0]?.relations[0]?.relation_uuid);
  });

  it('stops an expansion at an unauthorized target without exposing its title or subgraph', () => {
    const result = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['basis'] },
    });

    expect(result.expansions[0]?.relations.map((relation) => relation.relation_kind)).toEqual(['QUESTION']);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toEqual({ code: 'unknown_entity', entity_uuid: HYP_ID });
    expect(formatResearchQueryDiagnostic(result.diagnostics[0]!)).not.toContain(AXIOM_ID);
    expect(JSON.stringify(result)).not.toContain('Fixed corpus');
    expect(JSON.stringify(result)).not.toContain(AXIOM_ID);
  });

  it('parses linked literals and authorizes each target contract independently', () => {
    const result = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['owner', 'research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['linked'] },
      linked_sources: [{
        entity_uuid: HYP_ID,
        text: [
          `[[research:${DOMAIN_ID}:${CONC_ID}][audio conclusion]]`,
          '[[spec:research-cli-and-guidance:research-cli-guidance:shortest-query][linked requirement]]',
        ].join(' '),
      }],
      linked_targets: [{
        target: 'spec:research-cli-and-guidance:research-cli-guidance:shortest-query',
        kind: 'spec',
        readers: ['owner'],
        valid: true,
      }],
    });

    expect(result.expansions[0]?.linked).toHaveLength(2);
    expect(result.expansions[0]?.linked[0]).toMatchObject({
      target_kind: 'research',
      target_uuid: CONC_ID,
      valid: true,
    });
    expect(result.expansions[0]?.linked[1]).toMatchObject({
      target: 'spec:research-cli-and-guidance:research-cli-guidance:shortest-query',
      target_kind: 'spec',
      valid: true,
    });
  });

  it('inherits Domain readers and fails closed when explicit readers exceed the Domain', () => {
    const inheritedRecord: ResearchRecord = {
      type: 'DEF',
      uuid: '39f7a233-24dd-4d29-925f-936b3b74439f',
      title: 'definition',
      scope: ['synthetic-noisy-speech@2026-12'],
      readers: [],
      properties: {
        ID: '39f7a233-24dd-4d29-925f-936b3b74439f',
        SCOPE: 'synthetic-noisy-speech@2026-12',
      },
      line: 1,
    };
    const inherited: ResearchOrgDocument = {
      sourcePath: 'domain.org',
      domain: {
        domainId: DOMAIN_ID,
        domainVersion: 'audio-v1',
        domainScope: 'audio-attention',
        domainReaders: ['owner'],
        line: 1,
      },
      records: [inheritedRecord],
    };
    const inheritedResult = queryResearchEntities({
      documents: [inherited],
      viewer_readers: ['owner'],
      query: { domain_id: DOMAIN_ID, entity_uuid: inheritedRecord.uuid },
    });
    expect(inheritedResult.entities).toHaveLength(1);

    const escalated: ResearchOrgDocument = {
      ...inherited,
      records: [{ ...inheritedRecord, readers: ['owner', 'guest'] }],
    };
    const escalatedResult = queryResearchEntities({
      documents: [escalated],
      viewer_readers: ['guest'],
      query: { domain_id: DOMAIN_ID, entity_uuid: inheritedRecord.uuid },
    });
    expect(escalatedResult.entities).toEqual([]);
    expect(escalatedResult.diagnostics[0]?.code).toBe('unknown_entity');
  });

  it('filters by type, state, scope and version while matching nothing in prose', () => {
    const documents = [researchDocument()];
    const byType = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_type: 'HYP' },
    });
    expect(byType.entities.map((entity) => entity.entity_type)).toEqual(['HYP']);

    const byState = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, state: 'planned' },
    });
    expect(byState.entities.map((entity) => entity.entity_type)).toEqual(['EXP']);

    const byScopeAndVersion = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, scope: 'synthetic-noisy-speech@2026-12', version: '1' },
    });
    expect(byScopeAndVersion.entities.map((entity) => entity.entity_type)).toEqual(['QUESTION']);

    const byProse = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_type: 'EXP', state: 'Ablation experiment' },
    });
    expect(byProse.entities).toEqual([]);
    expect(byProse.diagnostics[0]?.code).toBe('unknown_entity');
  });

  it('keeps an explicit Domain without record readers inheritable and fail-closed', () => {
    const document = researchDocument((content) =>
      content.replace(/:READERS: [^\n]+\n/gu, '')
    );
    expect(document.records.every((record) => record.readers.length === 0)).toBe(true);
    const inherited = queryResearchEntities({
      documents: [document],
      viewer_readers: ['owner'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID },
    });
    expect(inherited.entities).toHaveLength(1);
    expect(inherited.entities[0]?.validity.status).toBe('valid');
  });

  it('projects tasks only on the requested dimension and reports unresolved links minimally', () => {
    const tasks = [
      { task_id: 'task-1', entity_uuid: HYP_ID, state: 'DOING' },
      { task_id: 'task-2', entity_uuid: EXP_ID, state: 'VERIFY' },
    ];
    const withTasks = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['tasks'] },
      tasks,
    });
    expect(withTasks.expansions[0]?.tasks).toEqual([tasks[0]]);
    expect(withTasks.expansions[0]?.relations).toEqual([]);

    const unresolved = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['linked'] },
      linked_sources: [{ entity_uuid: HYP_ID, text: '[[spec:missing:capability:requirement][x]]' }],
    });
    expect(unresolved.diagnostics).toEqual([{
      code: 'linked_target_unresolved',
      entity_uuid: HYP_ID,
      missing: 'spec:missing:capability:requirement',
    }]);
    expect(formatResearchQueryDiagnostic(unresolved.diagnostics[0]!)).toBe(
      'linked_target_unresolved entity_uuid=' + HYP_ID + ' missing=spec:missing:capability:requirement'
    );
  });

  it('stops linked projection without leaks when the target contract is unauthorized or missing', () => {
    const unauthorizedSpec = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['linked'] },
      linked_sources: [{ entity_uuid: HYP_ID, text: '[[spec:change:cap:req][x]]' }],
      linked_targets: [{ target: 'spec:change:cap:req', kind: 'spec', readers: ['owner'], valid: true }],
    });
    expect(unauthorizedSpec.expansions[0]?.linked).toEqual([]);
    expect(unauthorizedSpec.diagnostics).toEqual([{ code: 'unknown_entity', entity_uuid: HYP_ID }]);
    expect(JSON.stringify(unauthorizedSpec)).not.toContain('spec:change:cap:req');

    const unauthorizedResearch = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['linked'] },
      linked_sources: [{
        entity_uuid: HYP_ID,
        text: `[[research:${DOMAIN_ID}:${AXIOM_ID}][fixed corpus]]`,
      }],
    });
    expect(unauthorizedResearch.expansions[0]?.linked).toEqual([]);
    expect(unauthorizedResearch.diagnostics).toEqual([{ code: 'unknown_entity', entity_uuid: HYP_ID }]);
    expect(JSON.stringify(unauthorizedResearch)).not.toContain(AXIOM_ID);

    const missingResearch = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['linked'] },
      linked_sources: [{
        entity_uuid: HYP_ID,
        text: `[[research:${DOMAIN_ID}:00000000-0000-4000-8000-000000000000][x]]`,
      }],
    });
    expect(missingResearch.expansions[0]?.linked).toEqual([]);
    expect(missingResearch.diagnostics).toEqual([{ code: 'unknown_entity', entity_uuid: HYP_ID }]);
    expect(JSON.stringify(missingResearch)).not.toContain('00000000-0000-4000-8000-000000000000');
  });

  it('stops parents expansion at an unauthorized incoming source without leaking its UUID', () => {
    const documents = [researchDocument((content) =>
      content.replace(
        `:ID: ${EXP_ID}\n:STATE: planned\n:HYP: ${HYP_ID}\n:AUTHOR_ID: research-agent@1\n:SCOPE: synthetic-noisy-speech@2026-12\n:READERS: owner,research-agent`,
        `:ID: ${EXP_ID}\n:STATE: planned\n:HYP: ${HYP_ID}\n:AUTHOR_ID: research-agent@1\n:SCOPE: synthetic-noisy-speech@2026-12\n:READERS: owner`
      )
    )];
    const result = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['parents'] },
    });
    expect(result.entities.map((entity) => entity.entity_uuid)).toEqual([HYP_ID]);
    expect(result.expansions[0]?.relations).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'unknown_entity', entity_uuid: HYP_ID }]);
    expect(JSON.stringify(result)).not.toContain(EXP_ID);
  });

  it('stops verification expansion at an unauthorized JUDGMENT source without leaking its UUID', () => {
    const documents = [researchDocument((content) =>
      content.replace(
        `:TARGET: ${HYP_ID}\n:EVIDENCE: ${EXP_ID}\n:VERDICT: refute\n:SCOPE: synthetic-noisy-speech@2026-12\n:READERS: owner,research-agent`,
        `:TARGET: ${HYP_ID}\n:EVIDENCE: ${EXP_ID}\n:VERDICT: refute\n:SCOPE: synthetic-noisy-speech@2026-12\n:READERS: owner`
      )
    )];
    const result = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['verification'] },
    });
    expect(result.expansions[0]?.relations).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'unknown_entity', entity_uuid: HYP_ID }]);
    expect(JSON.stringify(result)).not.toContain(JUDGMENT_ID);
  });

  it('stops invalidation expansion at an unauthorized REFUTES source without leaking its UUID', () => {
    const base = researchDocument();
    const refutingRecord: ResearchRecord = {
      type: 'HYP',
      uuid: REFUTING_HYP_ID,
      title: 'Refuting hypothesis',
      scope: ['synthetic-noisy-speech@2026-12'],
      readers: ['owner'],
      properties: {
        ID: REFUTING_HYP_ID,
        STATE: 'researching',
        QUESTION: QUESTION_ID,
        AUTHOR_ID: 'owner@1',
        REFUTES: HYP_ID,
        SCOPE: 'synthetic-noisy-speech@2026-12',
        READERS: 'owner',
      },
      line: 70,
    };
    const documents = [{ ...base, records: [...base.records, refutingRecord] }];
    const result = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['invalidation'] },
    });
    expect(result.expansions[0]?.relations).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'unknown_entity', entity_uuid: HYP_ID }]);
    expect(JSON.stringify(result)).not.toContain(REFUTING_HYP_ID);
  });

  it('reports derived invalidation and graph diagnostics in the fixed field order', () => {
    const result = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['owner'],
      query: { domain_id: DOMAIN_ID, entity_uuid: CONC_ID },
    });
    expect(result.entities[0]?.validity.status).toBe('valid');

    const ordered = queryResearchEntities({
      documents: [researchDocument()],
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: HYP_ID, expand: ['basis'] },
      unreachable_sources: ['repo:audio:data@audio-v1'],
    });
    expect(ordered.diagnostics).toEqual([{ code: 'unknown_entity', entity_uuid: HYP_ID }]);
  });

  it('includes normalized entity_uuid for unmatched entity_uuid queries without distinguishing hidden vs missing', () => {
    const documents = [researchDocument()];
    const missingId = '00000000-0000-4000-8000-000000000099';
    const missing = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: missingId.toUpperCase() },
    });
    expect(missing.entities).toEqual([]);
    expect(missing.diagnostics).toEqual([{ code: 'unknown_entity', entity_uuid: missingId }]);

    const hidden = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_uuid: AXIOM_ID.toUpperCase() },
    });
    expect(hidden.entities).toEqual([]);
    expect(hidden.diagnostics).toEqual([{ code: 'unknown_entity', entity_uuid: AXIOM_ID }]);

    const withoutEntityUuid = queryResearchEntities({
      documents,
      viewer_readers: ['research-agent'],
      query: { domain_id: DOMAIN_ID, entity_type: 'EXP', state: 'archived' },
    });
    expect(withoutEntityUuid.entities).toEqual([]);
    expect(withoutEntityUuid.diagnostics).toEqual([{ code: 'unknown_entity' }]);
  });
});
