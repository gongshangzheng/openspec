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
    expect(result.expansions[0]?.unauthorized_target_count).toBe(1);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('unauthorized_target');
    expect(formatResearchQueryDiagnostic(result.diagnostics[0]!)).not.toContain(AXIOM_ID);
    expect(JSON.stringify(result)).not.toContain('Fixed corpus');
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
          '[[spec:change-one:research-cli-guidance:shortest-query][linked requirement]]',
        ].join(' '),
      }],
      linked_targets: [{
        target: 'spec:change-one:research-cli-guidance:shortest-query',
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
      target: 'spec:change-one:research-cli-guidance:shortest-query',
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
});
