import { describe, expect, it } from 'vitest';
import {
  findHypothesisTransition,
  HypothesisFsmError,
  HypothesisStateMachine,
  HYP_TRANSITION_MATRIX,
  type HypothesisTransitionInput,
} from '../../../src/core/research/hypothesis-fsm.js';
import { parseResearchOrgDocument, RESEARCH_TYP_TODO_VALUE, type ResearchRecord } from '../../../src/core/research/org-entity-model.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const BASIS_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const JUDGMENT_ID = '628b8c53-4276-451a-a31f-c9614174dc70';
const SCOPE = 'synthetic-noisy-speech@2026-12';

function properties(values: string[]): string {
  return [':PROPERTIES:', ...values, `:SCOPE: ${SCOPE}`, ':READERS: owner,reviewer', ':END:'].join('\n');
}

function researchDocument(state = 'researching', judgmentVerdict = 'support'): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,reviewer',
    `** QUESTION corpus definition`,
    properties([`:ID: ${QUESTION_ID}`, `:DOMAIN_ID: ${DOMAIN_ID}`, ':VERSION: 1', ':QUESTION: Does cross-frame attention reduce WER?', ':METRIC_REF: wer', ':STOP_CONDITION: sample threshold reached']),
    `** DEF fixed corpus`,
    properties([`:ID: ${BASIS_ID}`, `:SOURCE: repo:asr-eval:docs/corpus.org@2a0f4baa`]),
    `** HYP cross-frame attention reduces WER`,
    properties([
      `:ID: ${HYP_ID}`,
      `:STATE: ${state}`,
      `:QUESTION: ${QUESTION_ID}`,
      `:FROM: ${BASIS_ID}`,
      ':AUTHOR_ID: author-agent',
    ]),
    `** EXP attention ablation`,
    properties([
      `:ID: ${EXP_ID}`,
      ':STATE: planned',
      `:HYP: ${HYP_ID}`,
      ':AUTHOR_ID: experiment-agent',
      ':VARIABLE: attention.cross_frame.enabled false -> true',
    ]),
    `** JUDGMENT independent settlement`,
    properties([
      `:ID: ${JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: independent-reviewer',
      `:TARGET: ${HYP_ID}`,
      `:VERDICT: ${judgmentVerdict}`,
      `:EVIDENCE: ${EXP_ID}`,
    ]),
  ].join('\n');
}

function records(state = 'researching', judgmentVerdict = 'support'): Record<string, ResearchRecord> {
  const parsed = parseResearchOrgDocument(researchDocument(state, judgmentVerdict), 'audio.org');
  return Object.fromEntries(parsed.records.map((record) => [record.type, record]));
}

function testingInput(
  experimentState = 'planned',
  judgeId = 'independent-reviewer',
  verdict = 'support'
): HypothesisTransitionInput {
  const entities = records('testing');
  const experiment = entities.EXP;
  const judgment = entities.JUDGMENT;
  return {
    experiments: [{ ...experiment, properties: { ...experiment.properties, STATE: experimentState } }],
    judgments: [{ ...judgment, properties: { ...judgment.properties, JUDGE_ID: judgeId, VERDICT: verdict } }],
  };
}

function expectRejected(action: () => void, code: string, detail: RegExp): void {
  try {
    action();
    expect.unreachable('expected the HYP transition to be rejected');
  } catch (error) {
    expect(error).toBeInstanceOf(HypothesisFsmError);
    expect(error).toHaveProperty('code', code);
    expect(error).toMatchObject({ message: expect.stringMatching(detail) });
  }
}

describe('HYP lifecycle', () => {
  it('opens a researched hypothesis and starts an independently accepted experiment without changing it', () => {
    const entities = records();
    const machine = new HypothesisStateMachine(entities.HYP);
    const basis = [entities.DEF];
    const plan = { accepted: true, hypothesisId: HYP_ID };
    const input: HypothesisTransitionInput = { researchBasis: basis, plan, experiments: [entities.EXP] };

    expect(machine.apply('open_hypothesis', { researchBasis: basis }).to).toBe('open');
    const started = machine.apply('start_testing', input);
    expect(machine.state).toBe('testing');
    expect(started.dependencyId).toBe(EXP_ID);
    expect(entities.EXP.properties.STATE).toBe('planned');
    expect(machine.events.map((event) => event.event)).toEqual(['open_hypothesis', 'start_testing']);
  });

  it('returns an open hypothesis to research and retains the reason', () => {
    const machine = new HypothesisStateMachine(records('open').HYP);
    const event = machine.apply('reopen_research', { reason: 'dataset version differs from evaluation scope' });
    expect(machine.state).toBe('researching');
    expect(event).toEqual({
      hypothesisId: HYP_ID,
      event: 'reopen_research',
      from: 'open',
      to: 'researching',
      reason: 'dataset version differs from evaluation scope',
    });
  });

  it('defers each non-terminal state only by its listed event', () => {
    for (const state of ['researching', 'open', 'testing'] as const) {
      const machine = new HypothesisStateMachine(records(state).HYP);
      expect(machine.apply('defer', { reason: 'waiting for environment' }).to).toBe('deferred');
    }
  });
});

describe('HYP independent settlement', () => {
  it('confirms and refutes only with a completed experiment and independent verdict', () => {
    for (const event of ['confirm', 'refute'] as const) {
      const machine = new HypothesisStateMachine(records('testing').HYP);
      const input = testingInput('completed', 'independent-reviewer', event === 'confirm' ? 'support' : 'refute');
      const eventRecord = machine.apply(event, input);
      expect(machine.state).toBe(event === 'confirm' ? 'confirmed' : 'refuted');
      expect(eventRecord.dependencyId).toBe(JUDGMENT_ID);
    }
  });

  it('accepts the judged experiment inside a comma-separated evidence list', () => {
    const machine = new HypothesisStateMachine(records('testing').HYP);
    const input = testingInput('completed');
    input.judgments[0]!.properties.EVIDENCE = `${EXP_ID.toUpperCase()},related-experiment`;
    expect(machine.apply('confirm', input).dependencyId).toBe(JUDGMENT_ID);
  });

  it('rejects settlement without a completed experiment or an independent judgment', () => {
    for (const experimentState of ['planned', 'running', 'aborted', 'archived'] as const) {
      for (const event of ['confirm', 'refute'] as const) {
        const machine = new HypothesisStateMachine(records('testing').HYP);
        expectRejected(
          () => machine.apply(event, testingInput(experimentState, 'independent-reviewer', event === 'confirm' ? 'support' : 'refute')),
          'valid_experiment_missing',
          /requires a bound completed non-archived EXP/
        );
      }
    }

    for (const judgeId of ['author-agent', 'experiment-agent']) {
      for (const event of ['confirm', 'refute'] as const) {
        const machine = new HypothesisStateMachine(records('testing').HYP);
        expectRejected(
          () => machine.apply(event, testingInput('completed', judgeId, event === 'confirm' ? 'support' : 'refute')),
          'independent_judgment_invalid',
          /invalid author attribution or is not independent/
        );
      }
    }
  });

  it('requires a reason to mark testing inconclusive and leaves terminal states closed', () => {
    const machine = new HypothesisStateMachine(records('testing').HYP);
    expectRejected(() => machine.apply('mark_inconclusive'), 'reason_missing', /requires a transition reason/);
    machine.apply('mark_inconclusive', { reason: 'noise floor obscures the declared effect' });
    expect(machine.state).toBe('inconclusive');
    expectRejected(() => machine.apply('defer'), 'invalid_state_transition', /does not allow inconclusive -> defer/);
  });

  it('uses one authoritative matrix and rejects unlisted combinations without appending events', () => {
    expect(findHypothesisTransition('testing', 'open_hypothesis')).toBeUndefined();
    expect(findHypothesisTransition('planned', 'archive_experiment')).toBeUndefined();
    expect(HYP_TRANSITION_MATRIX.filter((transition) => transition.event === 'defer')).toHaveLength(3);

    const machine = new HypothesisStateMachine(records('testing').HYP);
    expectRejected(() => machine.apply('open_hypothesis'), 'invalid_state_transition', /does not allow testing -> open_hypothesis/);
    expect(machine.events).toHaveLength(0);
  });
});
