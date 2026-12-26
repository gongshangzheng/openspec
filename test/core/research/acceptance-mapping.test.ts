import { describe, expect, it } from 'vitest';
import { RESEARCH_TYP_TODO_VALUE, type ResearchOrgDocument } from '../../../src/core/research/org-entity-model.js';
import { parseReasoningDocument, type ReasoningEvent } from '../../../src/core/research/reasoning-records.js';
import {
  FORBIDDEN_LEGACY_BRIDGE_KEYS,
  parseAcceptanceLinks,
  projectAcceptanceMaterials,
  queryAuthorization,
  UPSTREAM_ACCEPTANCE_CONTRACT,
  validateLegacyBridgeProperties,
  validateResearchAcceptance,
  type AuthorizationPolicy,
  type ResearchAcceptanceInput,
} from '../../../src/core/research/acceptance-mapping.js';
import { revalidateResearchArchive, buildMergedResearchView } from '../../../src/core/research/research-publication.js';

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

describe('cd239be1 legacy bridge rejection, authorized link counts, and Research check boundary', () => {
  const OTHER_DOMAIN_ID = '22222222-2222-4222-8222-222222222222';
  const OTHER_CONC_ID = '33333333-3333-4333-8333-333333333333';
  const MISSING_ENTITY_ID = '44444444-4444-4444-8444-444444444444';
  const OBS_ANOM_ID = '55555555-5555-4555-8555-555555555555';
  const REVIEW_JUDGMENT_ID = '66666666-6666-4666-8666-666666666666';
  const OPEN_HYP_ID = '77777777-7777-4777-8777-777777777777';

  it('rejects removed legacy bridge keys as unknown_property across task, Criterion, Evidence, and Spec Scenario drawers', () => {
    expect(FORBIDDEN_LEGACY_BRIDGE_KEYS).toEqual([
      'SPEC_SCENARIOS',
      'ACCEPTANCE_DEPENDS_ON',
      'REASONING_REFS',
    ]);

    const cases = [
      {
        sourcePath: 'tasks-drawer.org',
        content: [
          '* TODO Verify audio',
          ':PROPERTIES:',
          ':ID: task-1',
          ':SPEC_SCENARIOS: audio-scenario',
          ':END:',
        ].join('\n'),
        expectedKey: 'SPEC_SCENARIOS',
      },
      {
        sourcePath: 'criterion-drawer.org',
        content: [
          '* TODO Verify audio',
          '** Criteria',
          '*** Audio metric check',
          ':PROPERTIES:',
          ':ID: 11111111-1111-4111-8111-111111111111',
          ':SLUG: audio-metric-check',
          ':VERIFIER: intelligence',
          ':ACCEPTANCE_DEPENDS_ON: 22222222-2222-4222-8222-222222222222',
          ':END:',
        ].join('\n'),
        expectedKey: 'ACCEPTANCE_DEPENDS_ON',
      },
      {
        sourcePath: 'evidence-drawer.org',
        content: [
          '* TODO Verify audio',
          '** Evidences',
          '*** Audio report',
          ':PROPERTIES:',
          ':ID: 33333333-3333-4333-8333-333333333333',
          ':SLUG: audio-report',
          ':REASONING_REFS: 44444444-4444-4444-8444-444444444444',
          ':END:',
          'Report body.',
        ].join('\n'),
        expectedKey: 'REASONING_REFS',
      },
      {
        sourcePath: 'spec-scenario.org',
        content: [
          '* ADDED Requirements',
          '** Requirement: Audio conclusion',
          '*** Scenario: Valid chain',
          ':PROPERTIES:',
          ':spec_scenarios: legacy-ref',
          ':END:',
          '- *THEN* result is rejected',
        ].join('\n'),
        expectedKey: 'SPEC_SCENARIOS',
      },
    ];

    for (const testCase of cases) {
      const check = validateLegacyBridgeProperties(testCase.content, testCase.sourcePath);
      expect(check.valid).toBe(false);
      expect(check.diagnostics).toEqual([
        expect.objectContaining({
          code: 'unknown_property',
          sourcePath: testCase.sourcePath,
          message: expect.stringContaining(`:${testCase.expectedKey}:`),
        }),
      ]);
    }

    const clean = validateLegacyBridgeProperties(
      [
        '* TODO Verify audio',
        ':PROPERTIES:',
        ':ID: task-1',
        ':END:',
        'Prose mentioning SPEC_SCENARIOS, ACCEPTANCE_DEPENDS_ON, and REASONING_REFS is ignored.',
        '** Criteria',
        '*** Check audio',
        ':PROPERTIES:',
        ':ID: 11111111-1111-4111-8111-111111111111',
        ':SLUG: check-audio',
        ':VERIFIER: intelligence',
        ':END:',
      ].join('\n'),
      'clean.org'
    );
    expect(clean).toEqual({ valid: true, diagnostics: [] });

    const acceptance = validateResearchAcceptance(input({
      orgDocuments: [{ sourcePath: 'tasks-drawer.org', content: cases[0].content }],
    }));
    expect(acceptance.researchValidity.valid).toBe(false);
    expect(acceptance.researchValidity.diagnosticCount).toBe(1);
    expect(acceptance.legacyBridgeDiagnostics?.[0]).toMatchObject({
      code: 'unknown_property',
      sourcePath: 'tasks-drawer.org',
    });
    expect(acceptance.verification?.missingFields).toContain('research.validity');
    expect(acceptance.settlement).toBe('not_settled');
  });

  it('returns link identity, canonical target, target kind, and validity summary without mutating inputs', () => {
    const baseInput = input({
      materials: [
        {
          id: 'criterion-1',
          kind: 'Criterion',
          body: `[[research:${DOMAIN_ID.toUpperCase()}:${CONC_ID.toUpperCase()}][audio conclusion]] [[spec:audio-change:research-ui:conclusion-reuse:valid-chain]] [[report:audio-report@2026-12]]`,
        },
      ],
    });
    const before = JSON.stringify(baseInput);
    const result = validateResearchAcceptance(baseInput);
    expect(JSON.stringify(baseInput)).toBe(before);
    expect(result.upstreamContract).toEqual({
      change: 'task-criterion-evidence-contract',
      capability: 'task-criterion-evidence',
      available: true,
    });
    expect(result.settlement).toBe('not_settled');

    const projection = result.projections[0]!;
    expect(projection.authorizedSourceLinkCount).toBe(3);
    expect(projection.diagnostics).toEqual([]);
    expect(projection.links[0]).toMatchObject({
      linkId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      canonicalTarget: `research:${DOMAIN_ID}:${CONC_ID}`,
      targetKind: 'CONC',
      resolution: 'resolved',
      authorizationReachable: true,
      valid: true,
      validityStatus: 'valid',
      reasons: [],
    });
    expect(projection.links[1]).toMatchObject({
      canonicalTarget: 'spec:audio-change:research-ui:conclusion-reuse:valid-chain',
      targetKind: 'spec',
      resolution: 'resolved',
      valid: true,
    });
    expect(projection.links[2]).toMatchObject({
      canonicalTarget: 'report:audio-report@2026-12',
      targetKind: 'report',
      resolution: 'resolved',
      valid: true,
    });
  });

  it('stops unauthorized targets with unauthorized_target, closes domain/entity existence oracles, and keeps authorized source link counts', () => {
    const otherDomainDoc = parseReasoningDocument(
      [
        `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
        `#+DOMAIN_ID: ${OTHER_DOMAIN_ID}`,
        '#+DOMAIN_VERSION: secret-v1',
        '#+DOMAIN_SCOPE: secret-scope',
        '#+DOMAIN_READERS: owner',
        '',
        node('CONC', 'Secret domain conclusion body', {
          ID: OTHER_CONC_ID,
          AUTHOR_ID: OWNER,
          SCOPE: 'secret-scope',
          READERS: 'owner',
        }),
      ].join('\n\n'),
      'secret-domain.org'
    );

    const mixedWithExisting = projectAcceptanceMaterials(input({
      documents: [audioDocument(), otherDomainDoc],
      materials: [
        {
          id: 'criterion-mixed',
          kind: 'Criterion',
          body: [
            `[[research:${DOMAIN_ID}:${CONC_ID}][visible conc]]`,
            `[[research:${OTHER_DOMAIN_ID}:${OTHER_CONC_ID}][secret conc]]`,
            '[[spec:audio-change:research-ui:conclusion-reuse:valid-chain]]',
            '[[report:audio-report@2026-12]]',
          ].join(' '),
        },
      ],
      contracts: {
        upstreamAvailable: true,
        specs: [{
          change: 'audio-change',
          capability: 'research-ui',
          requirement: 'conclusion-reuse',
          scenario: 'valid-chain',
          readers: [OWNER],
          valid: true,
        }],
        reports: [{ artifactId: 'audio-report', version: '2026-12', readers: [AGENT], valid: true }],
      },
    }))[0]!;

    expect(mixedWithExisting.authorizedSourceLinkCount).toBe(2);
    expect(mixedWithExisting.diagnostics).toEqual(['unauthorized_target']);
    expect(mixedWithExisting.links[0]).toMatchObject({ resolution: 'resolved', targetKind: 'CONC' });
    expect(mixedWithExisting.links[1]).toEqual({
      link: {
        kind: 'research',
        target: `research:${OTHER_DOMAIN_ID}:${OTHER_CONC_ID}`,
        domainId: OTHER_DOMAIN_ID,
        entityId: OTHER_CONC_ID,
      },
      authorizationReachable: false,
      resolution: 'unauthorized',
      diagnostic: 'unauthorized_target',
    });
    expect(mixedWithExisting.links[2]).toMatchObject({
      authorizationReachable: false,
      resolution: 'unauthorized',
      diagnostic: 'unauthorized_target',
    });
    expect(mixedWithExisting.links[3]).toMatchObject({ resolution: 'resolved', targetKind: 'report' });
    expect(JSON.stringify(mixedWithExisting)).not.toContain('Secret domain conclusion body');

    const withExistingHiddenEntity = projectAcceptanceMaterials(input({
      documents: [audioDocument(), otherDomainDoc],
      materials: [{ id: 'c', kind: 'Criterion', body: `[[research:${OTHER_DOMAIN_ID}:${OTHER_CONC_ID}]]` }],
    }))[0]!;
    const withMissingHiddenEntity = projectAcceptanceMaterials(input({
      documents: [audioDocument()],
      materials: [{ id: 'c', kind: 'Criterion', body: `[[research:${OTHER_DOMAIN_ID}:${OTHER_CONC_ID}]]` }],
    }))[0]!;
    expect(withExistingHiddenEntity).toEqual(withMissingHiddenEntity);
  });

  it('reports linked_target_unresolved for missing authorized research, spec, report, and invalid targets', () => {
    const projected = projectAcceptanceMaterials(input({
      materials: [
        {
          id: 'criterion-missing',
          kind: 'Criterion',
          body: [
            `[[research:${DOMAIN_ID}:${CONC_ID}]]`,
            `[[research:${DOMAIN_ID}:${MISSING_ENTITY_ID}]]`,
            '[[spec:missing:cap:req:scen]]',
            '[[report:missing@v1]]',
            '[[https://example.invalid]]',
          ].join(' '),
        },
      ],
    }))[0]!;

    expect(projected.authorizedSourceLinkCount).toBe(1);
    expect(projected.diagnostics).toEqual(['linked_target_unresolved']);
    expect(projected.links.map((entry) => entry.resolution)).toEqual([
      'resolved',
      'unresolved',
      'unresolved',
      'unresolved',
      'unresolved',
    ]);
    expect(projected.links.slice(1).every((entry) => entry.diagnostic === 'linked_target_unresolved')).toBe(true);
  });

  it('does not settle or close verification when a linked CONC lacks independent JUDGMENT or has a needs_reverification dependency', () => {
    const docWithoutJudgment = parseReasoningDocument(
      [
        header(),
        node('QUESTION', 'Audio conclusion', {
          ID: QUESTION_ID,
          DOMAIN_ID,
          QUESTION: 'Does cross-frame attention reduce WER?',
          METRIC_REF: 'wer-v1',
          STOP_CONDITION: 'Sample threshold reached.',
          VERSION: '1',
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('HYP', 'Cross-frame attention helps', {
          ID: HYP_ID,
          STATE: 'confirmed',
          QUESTION: QUESTION_ID,
          AUTHOR_ID: AGENT,
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('EXP', 'Audio ablation', {
          ID: EXP_ID,
          STATE: 'completed',
          HYP: HYP_ID,
          AUTHOR_ID: AGENT,
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('CONC', 'Accepted conclusion', {
          ID: CONC_ID,
          HYP: HYP_ID,
          FROM: EXP_ID,
          AUTHOR_ID: AGENT,
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
      ].join('\n\n'),
      'no-judgment.org'
    );

    const missingJudgment = validateResearchAcceptance(input({
      documents: [docWithoutJudgment],
      materials: [{ id: 'criterion-1', kind: 'Criterion', body: `[[research:${DOMAIN_ID}:${CONC_ID}]]` }],
    }));
    expect(missingJudgment.verification?.independentJudgment).toBe(false);
    expect(missingJudgment.verification?.supportChain).toBe(false);
    expect(missingJudgment.verification?.missingFields).toEqual(
      expect.arrayContaining(['verification.independent_judgment', 'verification.support_chain'])
    );
    expect(missingJudgment.settlement).toBe('not_settled');

    const refutedDoc = parseReasoningDocument(
      [
        header(),
        node('QUESTION', 'Audio conclusion', {
          ID: QUESTION_ID,
          DOMAIN_ID,
          QUESTION: 'Does cross-frame attention reduce WER?',
          METRIC_REF: 'wer-v1',
          STOP_CONDITION: 'Sample threshold reached.',
          VERSION: '1',
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('HYP', 'Cross-frame attention helps', {
          ID: HYP_ID,
          STATE: 'confirmed',
          QUESTION: QUESTION_ID,
          AUTHOR_ID: AGENT,
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('HYP', 'Unrelated open hypothesis', {
          ID: OPEN_HYP_ID,
          STATE: 'researching',
          QUESTION: QUESTION_ID,
          AUTHOR_ID: AGENT,
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('EXP', 'Audio ablation', {
          ID: EXP_ID,
          STATE: 'completed',
          HYP: HYP_ID,
          AUTHOR_ID: AGENT,
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('CONC', 'Accepted conclusion', {
          ID: CONC_ID,
          HYP: HYP_ID,
          FROM: EXP_ID,
          AUTHOR_ID: AGENT,
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('JUDGMENT', 'Independent conclusion judgment', {
          ID: JUDGMENT_ID,
          JUDGE_KIND: 'human',
          JUDGE_ID: OWNER,
          TARGET: CONC_ID,
          VERDICT: 'support',
          EVIDENCE: EXP_ID,
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('OBS', 'Anomaly contradicting HYP', {
          ID: OBS_ANOM_ID,
          ATTR: 'anomaly',
          SOURCE: 'artifact:counter-run@2026-12',
          OBSERVED_AT: '2026-12-20T00:00:00Z',
          AUTHOR_ID: AGENT,
          REFUTES: HYP_ID,
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
        node('JUDGMENT', 'Confirmed anomaly review', {
          ID: REVIEW_JUDGMENT_ID,
          JUDGE_KIND: 'human',
          JUDGE_ID: OWNER,
          TARGET: OBS_ANOM_ID,
          REVIEW_OF: OBS_ANOM_ID,
          EVIDENCE: OBS_ANOM_ID,
          VERDICT: 'review_confirmed',
          SCOPE: 'synthetic-noisy-speech@2026-12',
          READERS: 'owner,research-agent',
        }),
      ].join('\n\n'),
      'refuted-dep.org'
    );

    const stale = validateResearchAcceptance(input({
      documents: [refutedDoc],
      materials: [{ id: 'criterion-1', kind: 'Criterion', body: `[[research:${DOMAIN_ID}:${CONC_ID}]]` }],
    }));
    expect(stale.researchValidity.conclusionStatus).toBe('needs_reverification');
    expect(stale.projections[0]?.links[0]).toMatchObject({
      resolution: 'resolved',
      valid: false,
      validityStatus: 'needs_reverification',
      reasons: ['needs_reverification'],
    });
    expect(stale.verification?.supportChain).toBe(false);
    expect(stale.verification?.missingFields).toContain('verification.support_chain');
    expect(stale.settlement).toBe('not_settled');

    const mergedView = buildMergedResearchView({
      global_documents: [refutedDoc],
      local_documents: [],
      events: [completedEvent()],
    });
    const archiveCheck = revalidateResearchArchive({
      lock_baseline_hash: 'h1',
      current_baseline_hash: 'h1',
      merged_view: mergedView,
      closure_root_uuids: [CONC_ID],
      spec_fsm: { valid: true },
    });
    expect(archiveCheck.ok).toBe(false);
    expect(archiveCheck.diagnostics.some((entry) => entry.code === 'closure_open')).toBe(true);
  });
});
