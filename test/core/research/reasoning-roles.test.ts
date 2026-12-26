import { describe, expect, it } from 'vitest';
import {
  RESEARCH_ENTITY_TYPES,
  type ResearchRecord,
} from '../../../src/core/research/org-entity-model.js';
import { createReasoningEvent } from '../../../src/core/research/reasoning-records.js';
import {
  inspectReasoningRoleClosure,
  REASONING_ROLE_NAMES,
} from '../../../src/core/research/reasoning-roles.js';

const DEF_ID = '11111111-1111-4111-8111-111111111111';
const AXIOM_ID = '22222222-2222-4222-8222-222222222222';
const HYP_ID = '33333333-3333-4333-8333-333333333333';
const EXP_LOCAL_ID = '44444444-4444-4444-8444-444444444444';
const EXP_REPRO_ID = '55555555-5555-4555-8555-555555555555';
const CONC_ID = '66666666-6666-4666-8666-666666666666';
const J_LOCAL_ID = '77777777-7777-4777-8777-777777777777';
const J_REPRO_ID = '88888888-8888-4888-8888-888888888888';
const EV_LOCAL_ID = '99999999-9999-4999-8999-999999999999';
const EV_REPRO_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MISSING_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeRecord(
  type: ResearchRecord['type'],
  uuid: string,
  extra: Readonly<Record<string, string>>,
  scope: string[] = ['audio-attention@2026-12']
): ResearchRecord {
  return {
    type,
    uuid,
    title: `${type} ${uuid.slice(0, 8)}`,
    scope,
    readers: ['owner', 'reviewer'],
    properties: {
      ID: uuid,
      ...(scope.length > 0 ? { SCOPE: scope.join(',') } : {}),
      READERS: 'owner,reviewer',
      ...extra,
    },
    line: 1,
  };
}

describe('Claim/Rule/Derivation/Context/Verification logical roles', () => {
  it('never registers logical roles as entity types', () => {
    for (const role of REASONING_ROLE_NAMES) {
      expect(RESEARCH_ENTITY_TYPES).not.toContain(role);
    }
  });

  it('closes an audio attention CONC across all five roles without granting execution authority', () => {
    const def = makeRecord('DEF', DEF_ID, { SOURCE: 'repo:asr-eval:docs/wer.org@2a0f4baa' });
    const axiom = makeRecord('AXIOM', AXIOM_ID, { VERSION: 'corpus-v2' });
    const exp = makeRecord('EXP', EXP_LOCAL_ID, {
      STATE: 'completed',
      HYP: HYP_ID,
      AUTHOR_ID: 'exp-agent',
    });
    const hyp = makeRecord('HYP', HYP_ID, {
      STATE: 'confirmed',
      QUESTION: DEF_ID,
      FROM: DEF_ID,
      ASSUMES: AXIOM_ID,
      BY: EXP_LOCAL_ID,
      AUTHOR_ID: 'hyp-agent',
    });
    const conc = makeRecord('CONC', CONC_ID, {
      HYP: HYP_ID,
      FROM: HYP_ID,
      ASSUMES: AXIOM_ID,
      AUTHOR_ID: 'conc-agent',
    });
    const judgment = makeRecord('JUDGMENT', J_LOCAL_ID, {
      JUDGE_KIND: 'human',
      JUDGE_ID: 'independent-reviewer',
      TARGET: CONC_ID,
      VERDICT: 'support',
      EVIDENCE: EV_LOCAL_ID,
    });
    const expEvent = createReasoningEvent([], {
      entityId: EXP_LOCAL_ID,
      revision: 1,
      event: 'complete_experiment',
      state: 'completed',
    });

    const result = inspectReasoningRoleClosure({
      rootId: CONC_ID,
      records: [def, axiom, exp, hyp, conc, judgment],
      events: [expEvent],
    });
    expect(result.valid).toBe(true);
    expect(result.reusable).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.claimIds).toEqual(expect.arrayContaining([CONC_ID, HYP_ID, DEF_ID, AXIOM_ID]));
    expect(result.context.scopes).toEqual(['audio-attention@2026-12']);
    expect(result.context.versions).toEqual(['corpus-v2']);
    expect(result.context.sources).toEqual(['repo:asr-eval:docs/wer.org@2a0f4baa']);
    expect(result.context.assumesIds).toEqual([AXIOM_ID]);
    expect(result.verification.experimentIds).toEqual([EXP_LOCAL_ID]);
    expect(result.verification.judgmentIds).toEqual([J_LOCAL_ID]);
    expect(result.verification.evidenceIds).toEqual([EV_LOCAL_ID]);
    expect(result.verification.eventIds).toEqual([expEvent.id]);
    expect(result.verification.grantsExecutionAuthority).toBe(false);
  });

  it('rejects reuse when context, verification, completed EXP or support path is missing', () => {
    const conc = makeRecord('CONC', CONC_ID, { FROM: MISSING_ID, AUTHOR_ID: 'conc-agent' }, []);
    const result = inspectReasoningRoleClosure({ rootId: CONC_ID, records: [conc] });
    expect(result.valid).toBe(false);
    expect(result.reusable).toBe(false);
    expect(result.reasons).toEqual(
      expect.arrayContaining([`dangling_reference:${MISSING_ID}`, 'context_missing', 'verification_missing'])
    );
    expect(result.verification.grantsExecutionAuthority).toBe(false);

    const def = makeRecord('DEF', DEF_ID, { SOURCE: 'repo:asr-eval:docs/wer.org@2a0f4baa' });
    const archivedExp = makeRecord('EXP', EXP_LOCAL_ID, {
      STATE: 'archived',
      HYP: HYP_ID,
      AUTHOR_ID: 'exp-agent',
    });
    const closedConc = makeRecord('CONC', CONC_ID, {
      FROM: EXP_LOCAL_ID,
      AUTHOR_ID: 'conc-agent',
    });
    const expJudgment = makeRecord('JUDGMENT', J_LOCAL_ID, {
      JUDGE_KIND: 'human',
      JUDGE_ID: 'reviewer',
      TARGET: EXP_LOCAL_ID,
      VERDICT: 'support',
      EVIDENCE: EV_LOCAL_ID,
    });
    const archivedResult = inspectReasoningRoleClosure({
      rootId: CONC_ID,
      records: [def, archivedExp, closedConc, expJudgment],
    });
    expect(archivedResult.valid).toBe(false);
    expect(archivedResult.reasons).toContain(`verification_experiment_not_completed:${EXP_LOCAL_ID}`);
  });

  it('preserves separate derivation paths when they share a DEF/AXIOM node', () => {
    const sharedDef = makeRecord('DEF', DEF_ID, { SOURCE: 'repo:asr-eval:docs/wer.org@2a0f4baa' });
    const localExp = makeRecord('EXP', EXP_LOCAL_ID, {
      STATE: 'completed',
      HYP: HYP_ID,
      FROM: DEF_ID,
      AUTHOR_ID: 'local-runner',
    });
    const reproExp = makeRecord('EXP', EXP_REPRO_ID, {
      STATE: 'completed',
      HYP: HYP_ID,
      FROM: DEF_ID,
      AUTHOR_ID: 'repro-runner',
    });
    const localJudgment = makeRecord('JUDGMENT', J_LOCAL_ID, {
      JUDGE_KIND: 'human',
      JUDGE_ID: 'reviewer-a',
      TARGET: EXP_LOCAL_ID,
      VERDICT: 'support',
      EVIDENCE: EV_LOCAL_ID,
    });
    const reproJudgment = makeRecord('JUDGMENT', J_REPRO_ID, {
      JUDGE_KIND: 'program',
      JUDGE_ID: 'reviewer-b',
      TARGET: EXP_REPRO_ID,
      VERDICT: 'support',
      EVIDENCE: EV_REPRO_ID,
    });
    const conc = makeRecord('CONC', CONC_ID, {
      FROM: `${EXP_LOCAL_ID},${EXP_REPRO_ID}`,
      AUTHOR_ID: 'conc-agent',
    });

    const result = inspectReasoningRoleClosure({
      rootId: CONC_ID,
      records: [sharedDef, localExp, reproExp, localJudgment, reproJudgment, conc],
    });
    expect(result.valid).toBe(true);
    expect(result.derivations).toHaveLength(2);
    expect(result.derivations[0]).toMatchObject({
      nodes: [CONC_ID, EXP_LOCAL_ID, DEF_ID],
      experimentIds: [EXP_LOCAL_ID],
      judgmentIds: [J_LOCAL_ID],
      evidenceIds: [EV_LOCAL_ID],
    });
    expect(result.derivations[1]).toMatchObject({
      nodes: [CONC_ID, EXP_REPRO_ID, DEF_ID],
      experimentIds: [EXP_REPRO_ID],
      judgmentIds: [J_REPRO_ID],
      evidenceIds: [EV_REPRO_ID],
    });
  });
});
