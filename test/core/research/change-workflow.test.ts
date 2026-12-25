import { describe, expect, it } from 'vitest';
import {
  deriveResearchEntryPoints,
  validateChangePlanMode,
} from '../../../src/core/research/change-workflow.js';
import {
  parseResearchOrgDocument,
  RESEARCH_TYP_TODO_VALUE,
} from '../../../src/core/research/org-entity-model.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';

function researchDocument(): ReturnType<typeof parseResearchOrgDocument> {
  return parseResearchOrgDocument([
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: audio-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
    '** QUESTION Audio attention',
    ':PROPERTIES:',
    `:ID: ${QUESTION_ID}`,
    `:DOMAIN_ID: ${DOMAIN_ID}`,
    ':QUESTION: Does disabling cross-frame attention increase WER?',
    ':METRIC_REF: wer',
    ':STOP_CONDITION: support, refutation, or inconclusive at the declared threshold',
    ':VERSION: 1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
  ].join('\n'), 'audio.org');
}

describe('Change plan mode validation', () => {
  it('accepts a research entry without requiring or allowing an implementation proposal', () => {
    const result = validateChangePlanMode({
      metadata: { plan_mode: 'research' },
      proposalPresent: false,
      research_documents: [researchDocument()],
    });

    expect(result).toMatchObject({
      mode: 'research',
      proposal_required: false,
      research_entry_required: true,
      spec_delta_required: false,
      valid: true,
      diagnostics: [],
    });
    expect(result.research_entry_points[1]).toMatchObject({
      kind: 'question',
      id: QUESTION_ID,
      scope: 'synthetic-noisy-speech@2026-12',
    });
  });

  it('keeps spec mode isolated from research entries and does not add research burden', () => {
    const result = validateChangePlanMode({
      metadata: { plan_mode: 'spec' },
      proposalPresent: true,
      spec_delta_ids: ['behavior-delta'],
    });

    expect(result).toMatchObject({
      mode: 'spec',
      proposal_required: true,
      research_entry_required: false,
      spec_delta_required: true,
      research_entry_points: [],
      valid: true,
      diagnostics: [],
    });

    const mismatch = validateChangePlanMode({
      metadata: { plan_mode: 'spec' },
      proposalPresent: true,
      research_documents: [researchDocument()],
      spec_delta_ids: ['behavior-delta'],
    });
    expect(mismatch.valid).toBe(false);
    expect(mismatch.diagnostics[0]?.code).toBe('research_mode_mismatch');
  });

  it('requires both separate entries in mixed mode and rejects undeclared modes', () => {
    const mixed = validateChangePlanMode({
      metadata: { plan_mode: 'mixed' },
      proposalPresent: true,
      research_intents: [{
        kind: 'research-intent',
        id: 'audio-question',
        scope: 'synthetic-noisy-speech@2026-12',
        stop_condition: 'accept support, refutation, or inconclusive',
        accepts_negative_result: true,
      }],
      spec_delta_ids: ['behavior-delta'],
    });
    expect(mixed.valid).toBe(true);
    expect(mixed.research_entry_points[0]?.kind).toBe('research-intent');

    const incomplete = validateChangePlanMode({
      metadata: { plan_mode: 'mixed' },
      proposalPresent: true,
      research_intents: [{
        kind: 'research-intent',
        id: 'audio-question',
        scope: 'synthetic-noisy-speech@2026-12',
        stop_condition: 'accept support, refutation, or inconclusive',
        accepts_negative_result: false,
      }],
      spec_delta_ids: [],
    });
    expect(incomplete.diagnostics.map((entry) => entry.code).sort()).toEqual([
      'research_entry_missing',
      'spec_delta_missing',
    ]);

    const undeclared = validateChangePlanMode({
      metadata: {},
      proposalPresent: false,
    });
    expect(undeclared.mode).toBeUndefined();
    expect(undeclared.valid).toBe(false);
    expect(undeclared.diagnostics[0]?.code).toBe('missing_plan_mode');
  });

  it('derives Domain and QUESTION entry points from Research documents', () => {
    expect(deriveResearchEntryPoints([researchDocument()])).toEqual([
      {
        kind: 'domain-increment',
        id: DOMAIN_ID,
        scope: 'audio-attention',
        required_permissions: ['owner', 'research-agent'],
      },
      {
        kind: 'question',
        id: QUESTION_ID,
        scope: 'synthetic-noisy-speech@2026-12',
        required_permissions: ['owner', 'research-agent'],
        stop_condition: 'support, refutation, or inconclusive at the declared threshold',
        accepts_negative_result: true,
      },
    ]);
  });
});
