import { describe, expect, it } from 'vitest';
import { RESEARCH_TYP_TODO_VALUE, type ResearchOrgDocument } from '../../../src/core/research/org-entity-model.js';
import { parseReasoningDocument, type ReasoningEvent } from '../../../src/core/research/reasoning-records.js';
import {
  parseAcceptanceLinks,
  projectAcceptanceMaterials,
  queryAuthorization,
  UPSTREAM_ACCEPTANCE_CONTRACT,
  validateResearchAcceptance,
  type AuthorizationPolicy,
  type ResearchAcceptanceInput,
} from '../../../src/core/research/acceptance-mapping.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const EVENT_ID = 'a1111111-1111-4111-8111-111111111111';
const OWNER = 'owner';
const AGENT = 'research-agent';
const ARBITER = 'release-arbiter';
const FUTURE = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
const PAST = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();

function header(): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
  ].join('\n');
}

function node(type: string, title: string, properties: Record<string, string>): string {
  return [
    `** ${type} ${title}`,
    ':PROPERTIES:',
    ...Object.entries(properties).map(([key, value]) => `:${key}: ${value}`),
    ':END:',
  ].join('\n');
}

function audioDocument(readers = 'owner,research-agent'): ResearchOrgDocument {
  const scope = 'synthetic-noisy-speech@2026-12';
  return parseReasoningDocument(
    [
      header().replace('#+DOMAIN_READERS: owner,research-agent', `#+DOMAIN_READERS: ${readers}`),
      node('QUESTION', 'Audio conclusion', {
        ID: QUESTION_ID,
        DOMAIN_ID,
        QUESTION: 'Does cross-frame attention reduce WER?',
        METRIC_REF: 'wer-v1',
        STOP_CONDITION: 'Sample threshold reached.',
        VERSION: '1',
        SCOPE: scope,
        READERS: readers,
      }),
      node('HYP', 'Cross-frame attention helps', {
        ID: HYP_ID,
        STATE: 'researching',
        QUESTION: QUESTION_ID,
        AUTHOR_ID: AGENT,
        SCOPE: scope,
        READERS: readers,
      }),
      node('EXP', 'Audio ablation', {
        ID: EXP_ID,
        STATE: 'completed',
        HYP: HYP_ID,
        AUTHOR_ID: AGENT,
        SCOPE: scope,
        READERS: readers,
      }),
      node('CONC', 'Accepted conclusion', {
        ID: CONC_ID,
        HYP: HYP_ID,
        FROM: EXP_ID,
        AUTHOR_ID: AGENT,
        SCOPE: scope,
        READERS: readers,
      }),
      node('JUDGMENT', 'Independent conclusion judgment', {
        ID: JUDGMENT_ID,
        JUDGE_KIND: 'human',
        JUDGE_ID: OWNER,
        TARGET: CONC_ID,
        VERDICT: 'support',
        EVIDENCE: EXP_ID,
        SCOPE: scope,
        READERS: readers,
      }),
    ].join('\n\n'),
    'audio.org'
  );
}

function completedEvent(): ReasoningEvent {
  return { id: EVENT_ID, entityId: EXP_ID, revision: 1, event: 'record_state', state: 'completed' };
}

function input(overrides: Partial<ResearchAcceptanceInput> = {}): ResearchAcceptanceInput {
  const policy: AuthorizationPolicy = {
    action: 'conclusion.reuse',
    resource: CONC_ID,
    scopes: ['audio-reuse@2026-12'],
    principals: [OWNER],
    expiresAt: FUTURE,
    reference: 'authorization-ref-1',
  };
  return {
    documents: [audioDocument()],
    events: [completedEvent()],
    materials: [
      {
        id: 'criterion-1',
        kind: 'Criterion',
        body: `Reuse [[spec:audio-change:research-ui:conclusion-reuse:valid-chain]] with [[research:${DOMAIN_ID}:${CONC_ID}]], [[research:${DOMAIN_ID}:${EXP_ID}]], [[research:${DOMAIN_ID}:${JUDGMENT_ID}]] and [[report:audio-report@2026-12]].`,
      },
      {
        id: 'evidence-1',
        kind: 'Evidence',
        body: `Context [[research:${DOMAIN_ID}:${QUESTION_ID}]] and [[research:${DOMAIN_ID}:${HYP_ID}]].`,
      },
    ],
    contracts: {
      upstreamAvailable: true,
      specs: [{
        change: 'audio-change',
        capability: 'research-ui',
        requirement: 'conclusion-reuse',
        scenario: 'valid-chain',
        valid: true,
      }],
      reports: [{ artifactId: 'audio-report', version: '2026-12', valid: true }],
    },
    researchRead: {
      principal: AGENT,
      arbiter: ARBITER,
      policies: [{
        action: 'research.read',
        resource: DOMAIN_ID,
        scopes: ['synthetic-noisy-speech@2026-12'],
        principals: [AGENT],
        expiresAt: FUTURE,
        reference: 'read-ref-1',
      }],
    },
    conclusionId: CONC_ID,
    conclusionReuse: {
      query: {
        action: 'conclusion.reuse',
        resource: CONC_ID,
        scope: 'audio-reuse@2026-12',
        principal: OWNER,
        arbiter: ARBITER,
      },
      policies: [policy],
    },
    ...overrides,
  };
}

describe('Criterion and Evidence link projection', () => {
  it('parses the three canonical target grammars without accepting plain prose', () => {
    const links = parseAcceptanceLinks([
      `[[research:${DOMAIN_ID}:${CONC_ID}][conclusion]]`,
      '[[spec:audio-change:research-ui:requirement:scenario]]',
      '[[report:audio-report@2026-12]]',
      '[[https://example.invalid|not canonical]]',
    ].join('\n'));
    expect(links).toHaveLength(4);
    expect(links[0]).toMatchObject({ kind: 'research', domainId: DOMAIN_ID, entityId: CONC_ID });
    expect(links[1]).toMatchObject({ kind: 'spec', scenario: 'scenario' });
    expect(links[2]).toMatchObject({ kind: 'report', artifactId: 'audio-report', version: '2026-12' });
    expect(links[3]).toMatchObject({ kind: 'invalid', reason: 'unrecognized_target' });
  });

  it('projects every authorized audio acceptance link by its target contract', () => {
    const result = validateResearchAcceptance(input());
    expect(result.upstreamContract).toEqual({ ...UPSTREAM_ACCEPTANCE_CONTRACT, available: true });
    expect(result.researchValidity).toEqual({
      valid: true,
      diagnosticCount: 0,
      conclusionStatus: 'valid',
      conclusionReasons: [],
    });
    expect(result.projections[0].links.map((entry) => entry.resolution)).toEqual([
      'resolved',
      'resolved',
      'resolved',
      'resolved',
      'resolved',
    ]);
    expect(result.projections.every((projection) => projection.links.every((entry) => entry.authorizationReachable))).toBe(true);
    expect(result.projections[0].links.every((entry) => !('title' in entry))).toBe(true);
  });

  it('reports missing upstream targets without inventing a Criterion verdict', () => {
    const result = validateResearchAcceptance(input({
      contracts: {
        upstreamAvailable: false,
        specs: [],
        reports: [],
      },
    }));
    expect(result.projections[0].links[0]).toMatchObject({
      authorizationReachable: false,
      resolution: 'unresolved',
    });
    expect(result.verification?.missingFields).toContain('upstream.contract');
    expect(result.settlement).toBe('not_settled');
  });
});

describe('research verification and authorization boundaries', () => {
  it('fails closed when independent judgment, completed event, support chain, or authorization is absent', () => {
    const documents = [{ ...audioDocument(), records: audioDocument().records.filter((record) => record.type !== 'JUDGMENT') }];
    const result = validateResearchAcceptance(input({
      documents,
      events: [],
      conclusionReuse: undefined,
    }));
    expect(result.verification).toMatchObject({
      missingFields: [
        'verification.independent_judgment',
        'verification.completed_experiment',
        'verification.support_chain',
        'verification.authorization',
      ],
      independentJudgment: false,
      completedExperiment: false,
      supportChain: false,
      authorization: false,
    });
    expect(result.settlement).toBe('not_settled');
  });

  it('does not use task progress as research acceptance evidence', () => {
    const taskState = 'DONE';
    const result = validateResearchAcceptance(input({ events: [] }));
    expect(taskState).toBe('DONE');
    expect(result.verification?.missingFields).toContain('verification.completed_experiment');
    expect(result.researchValidity.conclusionStatus).toBe('valid');
  });

  it('authorizes covered reuse and denies uncovered reuse with its declared arbiter', () => {
    const authorized = queryAuthorization(
      input().conclusionReuse!.query,
      input().conclusionReuse!.policies
    );
    expect(authorized).toMatchObject({
      status: 'authorized',
      arbiter: ARBITER,
      reference: 'authorization-ref-1',
      expiresAt: FUTURE,
    });

    const denied = queryAuthorization(
      input().conclusionReuse!.query,
      [{ ...input().conclusionReuse!.policies[0], expiresAt: PAST }]
    );
    expect(denied).toMatchObject({
      status: 'authorization_missing',
      arbiter: ARBITER,
      reason: 'authorization_expired',
    });

    const noCoverage = queryAuthorization(input().conclusionReuse!.query, []);
    expect(noCoverage).toMatchObject({
      status: 'authorization_missing',
      arbiter: ARBITER,
      reason: 'coverage_mismatch',
    });
  });

  it('reports malformed authorization policy fields as invalid rather than expired', () => {
    const query = input().conclusionReuse!.query;
    const validPolicy = input().conclusionReuse!.policies[0];
    expect(queryAuthorization(query, [{ ...validPolicy, expiresAt: 'not-a-timestamp' }])).toMatchObject({
      status: 'authorization_missing',
      reason: 'authorization_invalid',
    });
    expect(queryAuthorization(query, [{ ...validPolicy, reference: '   ' }])).toMatchObject({
      status: 'authorization_missing',
      reason: 'authorization_invalid',
    });
  });

  it('rejects judgment authored by the conclusion or experiment author', () => {
    const documents = [audioDocument()];
    const judgment = documents[0].records.find((record) => record.type === 'JUDGMENT');
    expect(judgment).toBeDefined();
    judgment!.properties.JUDGE_ID = AGENT;
    const result = validateResearchAcceptance(input({ documents }));
    expect(result.verification).toMatchObject({
      independentJudgment: false,
      supportChain: false,
    });
    expect(result.verification?.missingFields).toContain('verification.independent_judgment');
  });

  it('withholds unreadable research targets and does not return their body or title', () => {
    const result = projectAcceptanceMaterials(input({
      documents: [audioDocument('owner')],
      researchRead: {
        ...input().researchRead,
        principal: AGENT,
      },
    }));
    const researchLinks = result[1].links.filter((entry) => entry.link.kind === 'research');
    expect(researchLinks).toHaveLength(2);
    expect(researchLinks).toEqual([
      expect.objectContaining({ authorizationReachable: false, resolution: 'unauthorized' }),
      expect.objectContaining({ authorizationReachable: false, resolution: 'unauthorized' }),
    ]);
    expect(JSON.stringify(result)).not.toContain('Accepted conclusion');
  });
});
