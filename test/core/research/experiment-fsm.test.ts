import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertExperimentHypothesisBinding,
  AUTHORITATIVE_EXP_FSM_PATH,
  ExperimentFsmError,
  ExperimentStateMachine,
  EXP_STATES,
  EXP_TRANSITION_MATRIX,
  findExperimentTransition,
  requireJudgingEligibility,
  resolveAnomalyReview,
  validateExperimentEventHistory,
  verifyAuthoritativeExperimentFsm,
  type ExperimentAcceptancePlan,
  type ExperimentGate,
  type ExperimentResult,
  type ExperimentTransitionInput,
} from '../../../src/core/research/experiment-fsm.js';
import {
  parseResearchOrgDocument,
  RESEARCH_TYP_TODO_VALUE,
  type ResearchRecord,
} from '../../../src/core/research/org-entity-model.js';
import { createReasoningEvent, type ReasoningEvent } from '../../../src/core/research/reasoning-records.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const BASIS_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const JUDGMENT_ID = '628b8c53-4276-451a-a31f-c9614174dc70';
const EVIDENCE_1 = 'a1111111-1111-4111-8111-111111111111';
const EVIDENCE_2 = 'a2222222-2222-4222-8222-222222222222';
const EVIDENCE_3 = 'a3333333-3333-4333-8333-333333333333';
const EVIDENCE_4 = 'a4444444-4444-4444-8444-444444444444';
const INPUT_HASH = 'b'.repeat(64);
const SCOPE = 'synthetic-noisy-speech@2026-12';
const PLAN_OBSERVED_AT = '2026-12-25T10:00:00Z';
const GATE_OBSERVED_AT = '2026-12-25T10:05:00Z';

function properties(values: readonly string[]): string {
  return [':PROPERTIES:', ...values, `:SCOPE: ${SCOPE}`, ':READERS: owner,reviewer', ':END:'].join('\n');
}

function researchDocument(options: {
  readonly experimentState?: string;
  readonly experimentVariable?: string;
} = {}): string {
  const {
    experimentState = 'planned',
    experimentVariable = 'attention.cross_frame.enabled false -> true',
  } = options;
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,reviewer',
    '** QUESTION corpus definition',
    properties([
      `:ID: ${QUESTION_ID}`,
      `:DOMAIN_ID: ${DOMAIN_ID}`,
      ':VERSION: 1',
      ':QUESTION: Does cross-frame attention reduce WER?',
      ':METRIC_REF: wer',
      ':STOP_CONDITION: sample threshold reached',
    ]),
    '** DEF fixed corpus',
    properties([`:ID: ${BASIS_ID}`, ':SOURCE: repo:asr-eval:docs/corpus.org@2a0f4baa']),
    '** HYP cross-frame attention reduces WER',
    properties([
      `:ID: ${HYP_ID}`,
      ':STATE: testing',
      `:QUESTION: ${QUESTION_ID}`,
      `:FROM: ${BASIS_ID}`,
      ':AUTHOR_ID: author-agent',
    ]),
    '** EXP attention ablation',
    properties([
      `:ID: ${EXP_ID}`,
      `:STATE: ${experimentState}`,
      `:HYP: ${HYP_ID}`,
      ':AUTHOR_ID: experiment-agent',
      `:VARIABLE: ${experimentVariable}`,
    ]),
    '** OBS anomalous seed',
    properties([
      `:ID: ${OBS_ID}`,
      ':ATTR: anomaly',
      ':AUTHOR_ID: experiment-agent',
      ':SOURCE: artifact:seed-run@2026-12',
      ':OBSERVED_AT: 2026-12-25T11:00:00Z',
      `:EXP: ${EXP_ID}`,
    ]),
    '** JUDGMENT independent settlement',
    properties([
      `:ID: ${JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: independent-reviewer',
      `:TARGET: ${HYP_ID}`,
      ':VERDICT: support',
      `:EVIDENCE: ${EXP_ID}`,
    ]),
  ].join('\n');
}

function entities(options: Parameters<typeof researchDocument>[0] = {}): Record<string, ResearchRecord> {
  const parsed = parseResearchOrgDocument(researchDocument(options), 'audio.org');
  return Object.fromEntries(parsed.records.map((record) => [record.type, record]));
}

function withState(record: ResearchRecord, state: string): ResearchRecord {
  return { ...record, properties: { ...record.properties, STATE: state } };
}

function withProperties(record: ResearchRecord, values: Readonly<Record<string, string>>): ResearchRecord {
  return { ...record, properties: { ...record.properties, ...values } };
}

function controlConfig(): Record<string, string> {
  return {
    'attention.cross_frame.enabled': 'false',
    'dataset.version': '2026-12',
    'optimizer.name': 'adamw',
    'train.steps': '12000',
  };
}

function plan(overrides: Partial<ExperimentAcceptancePlan> = {}): ExperimentAcceptancePlan {
  return {
    accepted: true,
    experimentId: EXP_ID,
    hypothesisId: HYP_ID,
    inputHash: INPUT_HASH,
    observedAt: PLAN_OBSERVED_AT,
    metricUnit: 'word error rate',
    sampleThreshold: 3,
    failureReporting: 'report failed seeds with the loader and manifest version',
    control: controlConfig(),
    candidate: { ...controlConfig(), 'attention.cross_frame.enabled': 'true' },
    ...overrides,
  };
}

function gates(overrides: Readonly<Partial<Record<string, ExperimentGate>>> = {}): ExperimentGate[] {
  const base: Record<string, ExperimentGate> = {
    acceptance_plan: {
      name: 'acceptance_plan',
      evidenceId: EVIDENCE_1,
      inputHash: INPUT_HASH,
      observedAt: GATE_OBSERVED_AT,
      outcome: 'pass',
    },
    audit_smoke: {
      name: 'audit_smoke',
      evidenceId: EVIDENCE_2,
      inputHash: INPUT_HASH,
      observedAt: GATE_OBSERVED_AT,
      outcome: 'pass',
    },
    capacity_environment: {
      name: 'capacity_environment',
      evidenceId: EVIDENCE_3,
      inputHash: INPUT_HASH,
      observedAt: GATE_OBSERVED_AT,
      outcome: 'pass',
    },
    guarded_execution: {
      name: 'guarded_execution',
      evidenceId: EVIDENCE_4,
      inputHash: INPUT_HASH,
      observedAt: GATE_OBSERVED_AT,
      outcome: 'pass',
      guardRef: 'guarded-run:audio-attention',
      authorizationRef: 'auth:run:audio-attention',
    },
  };
  return Object.entries(base).map(([name, gate]) => overrides[name] ?? gate);
}

function startInput(overrides: Partial<ExperimentTransitionInput> = {}): ExperimentTransitionInput {
  return {
    plan: plan(),
    authorization: { authorizationRef: 'auth:run:audio-attention', experimentId: EXP_ID, action: 'start_experiment' },
    gates: gates(),
    ...overrides,
  };
}

function expectRejected(
  action: () => unknown,
  code: string,
  detail: RegExp,
  gate?: string
): void {
  try {
    action();
    expect.unreachable('expected the EXP transition to be rejected');
  } catch (error) {
    expect(error).toBeInstanceOf(ExperimentFsmError);
    expect(error).toHaveProperty('code', code);
    expect(error).toMatchObject({ message: expect.stringMatching(detail) });
    if (gate !== undefined) {
      expect(error).toHaveProperty('gate', gate);
    }
  }
}

function gateWithOutcome(name: string, outcome: string): ExperimentGate {
  return {
    ...gates().find((gate) => gate.name === name)!,
    outcome: outcome as ExperimentGate['outcome'],
  };
}

describe('EXP lifecycle', () => {
  it('starts a planned single-variable experiment after all four gates and authorization', () => {
    const exp = entities().EXP;
    const machine = new ExperimentStateMachine(exp);
    const event = machine.apply('start_experiment', startInput());

    expect(machine.state).toBe('running');
    expect(event.to).toBe('running');
    expect(event.planHash).toBe(INPUT_HASH);
    expect(event.authorizationRef).toBe('auth:run:audio-attention');
    expect(event.gates).toHaveLength(4);
    expect(event.gates?.map((gate) => gate.name)).toEqual([
      'acceptance_plan',
      'audit_smoke',
      'capacity_environment',
      'guarded_execution',
    ]);
    expect(exp.properties.STATE).toBe('planned');
  });

  it('completes with positive or negative results and keeps completed as judging evidence', () => {
    for (const result of ['positive', 'negative'] as const) {
      const machine = new ExperimentStateMachine(withState(entities().EXP, 'running'));
      const event = machine.apply('complete_experiment', { result });
      expect(machine.state).toBe('completed');
      expect(event.result).toBe(result);
      expect(() => requireJudgingEligibility(withState(entities().EXP, 'completed'))).not.toThrow();
    }
  });

  it('records aborted runs with a reason and rejects missing results', () => {
    const machine = new ExperimentStateMachine(withState(entities().EXP, 'running'));
    expectRejected(() => machine.apply('complete_experiment'), 'result_missing', /positive or negative result/);
    expectRejected(() => machine.apply('abort_experiment'), 'reason_missing', /requires a transition reason/);

    const aborting = new ExperimentStateMachine(withState(entities().EXP, 'running'));
    const event = aborting.apply('abort_experiment', { reason: 'runner process exited with code 137' });
    expect(aborting.state).toBe('aborted');
    expect(event.reason).toBe('runner process exited with code 137');
  });

  it('rejects results outside the closed positive and negative vocabulary', () => {
    for (const result of ['inconclusive', 'PASS', '']) {
      const machine = new ExperimentStateMachine(withState(entities().EXP, 'running'));
      expectRejected(
        () => machine.apply('complete_experiment', { result: result as ExperimentResult }),
        'result_invalid',
        /result '.*' is not positive or negative/
      );
      expect(machine.state).toBe('running');
    }
  });

  it('archives a running experiment with its observed evidence but denies judging eligibility', () => {
    const machine = new ExperimentStateMachine(withState(entities().EXP, 'running'));
    const event = machine.apply('archive_experiment', {
      reason: 'environment window closed before the planned sample count',
      evidence: [OBS_ID, EVIDENCE_1],
    });
    expect(machine.state).toBe('archived');
    expect(event.evidence).toEqual([OBS_ID, EVIDENCE_1]);

    expectRejected(
      () => requireJudgingEligibility(withState(entities().EXP, 'archived')),
      'judging_ineligible',
      /archived and cannot serve as judging evidence/
    );
  });

  it('rejects unlisted transitions and terminal repeats without appending events', () => {
    expect(findExperimentTransition('planned', 'archive_experiment')).toBeUndefined();
    expect(findExperimentTransition('completed', 'archive_experiment')).toBeUndefined();
    expect(findExperimentTransition('aborted', 'start_experiment')).toBeUndefined();
    expect(EXP_TRANSITION_MATRIX).toHaveLength(4);

    const planned = new ExperimentStateMachine(entities().EXP);
    expectRejected(
      () => planned.apply('complete_experiment', { result: 'positive' }),
      'invalid_state_transition',
      /does not allow planned -> complete_experiment/
    );
    expect(planned.events).toHaveLength(0);

    const archived = new ExperimentStateMachine(withState(entities().EXP, 'archived'));
    expectRejected(
      () => archived.apply('archive_experiment', { reason: 'again', evidence: [OBS_ID] }),
      'invalid_state_transition',
      /does not allow archived -> archive_experiment/
    );
    expect(archived.events).toHaveLength(0);
  });
});

describe('EXP gates', () => {
  it('requires each gate and keeps planned on a missing capacity gate', () => {
    const machine = new ExperimentStateMachine(entities().EXP);
    const supplied = gates().filter((gate) => gate.name !== 'capacity_environment');
    expectRejected(
      () => machine.apply('start_experiment', startInput({ gates: supplied })),
      'gate_missing',
      /EXP requires the capacity_environment gate/,
      'capacity_environment'
    );
    expect(machine.state).toBe('planned');
    expect(machine.events).toHaveLength(0);
  });

  it('distinguishes failed, timed-out, stale and hash-mismatched gates', () => {
    const expecting = (code: string, overrides: Readonly<Partial<Record<string, ExperimentGate>>>, gate: string, detail: RegExp): void => {
      const machine = new ExperimentStateMachine(entities().EXP);
      expectRejected(
        () => machine.apply('start_experiment', startInput({ gates: gates(overrides) })),
        code,
        detail,
        gate
      );
      expect(machine.state).toBe('planned');
    };
    const base = gates();
    const audit = base.find((gate) => gate.name === 'audit_smoke')!;
    const capacity = base.find((gate) => gate.name === 'capacity_environment')!;
    const acceptance = base.find((gate) => gate.name === 'acceptance_plan')!;

    expecting('gate_failed', { audit_smoke: { ...audit, outcome: 'fail' } }, 'audit_smoke', /did not pass/);
    expecting('gate_timeout', { capacity_environment: { ...capacity, outcome: 'timeout' } }, 'capacity_environment', /timed out/);
    expecting('gate_stale', { audit_smoke: { ...audit, observedAt: '2026-12-25T09:55:00Z' } }, 'audit_smoke', /older than the acceptance plan/);
    expecting('gate_stale', { acceptance_plan: { ...acceptance, inputHash: 'c'.repeat(64) } }, 'acceptance_plan', /input hash does not match/);
  });

  it('rejects an unaccepted or foreign plan and marks it as the acceptance-plan gate', () => {
    const machine = new ExperimentStateMachine(entities().EXP);
    expectRejected(
      () => machine.apply('start_experiment', startInput({ plan: plan({ accepted: false }) })),
      'gate_failed',
      /acceptance plan is not accepted/,
      'acceptance_plan'
    );
    expectRejected(
      () => machine.apply('start_experiment', startInput({ plan: undefined })),
      'gate_missing',
      /requires its own acceptance plan/,
      'acceptance_plan'
    );
    expectRejected(
      () => machine.apply('start_experiment', startInput({ plan: plan({ experimentId: HYP_ID }) })),
      'gate_missing',
      /requires its own acceptance plan/,
      'acceptance_plan'
    );
    expect(machine.state).toBe('planned');
  });

  it('keeps the four gates from granting authorization', () => {
    const machine = new ExperimentStateMachine(entities().EXP);
    expectRejected(
      () => machine.apply('start_experiment', startInput({ authorization: undefined })),
      'authorization_missing',
      /requires execution authorization/
    );
    expectRejected(
      () => machine.apply('start_experiment', startInput({ authorization: { authorizationRef: 'auth:other', experimentId: EXP_ID, action: 'start_experiment' } })),
      'authorization_missing',
      /does not match the execution authorization/,
      'guarded_execution'
    );
    expectRejected(
      () => machine.apply('start_experiment', startInput({ authorization: { authorizationRef: 'auth:run:audio-attention', experimentId: EXP_ID, action: 'complete_experiment' } })),
      'authorization_missing',
      /requires execution authorization for action 'start_experiment'/
    );
    expect(machine.state).toBe('planned');
  });

  it('requires the plan to declare its hypothesis, metric unit, sample threshold and failure reporting', () => {
    const machine = new ExperimentStateMachine(entities().EXP);
    const cases: readonly [Partial<ExperimentAcceptancePlan>, RegExp][] = [
      [{ hypothesisId: QUESTION_ID }, /binds HYP/],
      [{ metricUnit: ' ' }, /requires a metric unit and failure reporting/],
      [{ failureReporting: '' }, /requires a metric unit and failure reporting/],
      [{ sampleThreshold: 0 }, /positive integer sample threshold/],
      [{ sampleThreshold: 3.5 }, /positive integer sample threshold/],
    ];
    for (const [override, detail] of cases) {
      expectRejected(
        () => machine.apply('start_experiment', startInput({ plan: plan(override) })),
        'gate_failed',
        detail,
        'acceptance_plan'
      );
    }
    expect(machine.state).toBe('planned');
  });

  it('rejects gate outcomes outside the closed pass, fail and timeout vocabulary', () => {
    for (const outcome of ['review', 'PASS', '']) {
      const machine = new ExperimentStateMachine(entities().EXP);
      expectRejected(
        () => machine.apply('start_experiment', startInput({ gates: gates({ audit_smoke: gateWithOutcome('audit_smoke', outcome) }) })),
        'gate_failed',
        /gate outcome '.*' is not pass, fail or timeout/,
        'audit_smoke'
      );
      expect(machine.state).toBe('planned');
    }
  });

  it('rejects impossible calendar dates and times in plan and gate timestamps', () => {
    for (const observedAt of ['2026-02-30T10:00:00Z', '2026-02-29T10:00:00Z', '2026-12-25T24:00:00Z']) {
      const planMachine = new ExperimentStateMachine(entities().EXP);
      expectRejected(
        () => planMachine.apply('start_experiment', startInput({ plan: plan({ observedAt }) })),
        'gate_failed',
        /requires an input hash and observedAt timestamp/,
        'acceptance_plan'
      );

      const audit = gates().find((gate) => gate.name === 'audit_smoke')!;
      const gateMachine = new ExperimentStateMachine(entities().EXP);
      expectRejected(
        () => gateMachine.apply('start_experiment', startInput({ gates: gates({ audit_smoke: { ...audit, observedAt } }) })),
        'gate_stale',
        /is older than the acceptance plan/,
        'audit_smoke'
      );
    }
  });
});

describe('EXP single-variable control', () => {
  it('rejects multiple changed fields', () => {
    const machine = new ExperimentStateMachine(entities().EXP);
    const multiVariable = plan({
      candidate: { ...controlConfig(), 'attention.cross_frame.enabled': 'true', 'train.steps': '24000' },
    });
    expectRejected(
      () => machine.apply('start_experiment', startInput({ plan: multiVariable })),
      'single_variable_multiple',
      /must change only 'attention\.cross_frame\.enabled'/
    );
  });

  it('rejects missing control, unchanged configurations and a mismatched diff', () => {
    const machine = new ExperimentStateMachine(entities().EXP);
    expectRejected(
      () => machine.apply('start_experiment', startInput({ plan: plan({ control: {} }) })),
      'single_variable_control_missing',
      /requires non-empty control and candidate configurations/
    );
    expectRejected(
      () => machine.apply('start_experiment', startInput({ plan: plan({ candidate: controlConfig() }) })),
      'single_variable_unchanged',
      /identical/
    );
    expectRejected(
      () => machine.apply('start_experiment', startInput({ plan: plan({ candidate: { ...controlConfig(), 'attention.cross_frame.enabled': 'yes' } }) })),
      'single_variable_misdeclared',
      /does not match declared/
    );
  });

  it('rejects an undeclared or ambiguous VARIABLE diff', () => {
    for (const variable of ['', 'attention.cross_frame.enabled', 'attention.cross_frame.enabled false']) {
      const machine = new ExperimentStateMachine(withProperties(entities().EXP, { VARIABLE: variable }));
      expectRejected(
        () => machine.apply('start_experiment', startInput()),
        'single_variable_missing',
        /requires (a declared single-variable diff|:VARIABLE: '<field> <fixed> -> <candidate>')/
      );
    }
  });
});

describe('EXP and HYP separation', () => {
  it('binds an experiment to its own HYP without changing HYP state', () => {
    const parsed = entities();
    expect(assertExperimentHypothesisBinding(parsed.EXP, parsed.HYP)).toBe('testing');
    expect(parsed.HYP.properties.STATE).toBe('testing');

    expectRejected(
      () => assertExperimentHypothesisBinding(parsed.EXP, withProperties(parsed.HYP, { STATE: 'unknown' })),
      'invalid_hypothesis_binding',
      /has missing or unknown STATE 'unknown'/
    );
    expectRejected(
      () => assertExperimentHypothesisBinding(withProperties(parsed.EXP, { HYP: QUESTION_ID }), parsed.HYP),
      'invalid_hypothesis_binding',
      /binds HYP/
    );
  });

  it('normalizes UUIDs to lowercase for plan, binding, evidence and review comparisons', () => {
    const parsed = entities();
    const upperExp = EXP_ID.toUpperCase();
    const upperHyp = HYP_ID.toUpperCase();
    const started = new ExperimentStateMachine(parsed.EXP).apply(
      'start_experiment',
      startInput({ plan: plan({ experimentId: upperExp, hypothesisId: upperHyp }) })
    );
    expect(started.planHash).toBe(INPUT_HASH);

    expect(assertExperimentHypothesisBinding(withProperties(parsed.EXP, { HYP: upperHyp }), parsed.HYP)).toBe('testing');
    expect(assertExperimentHypothesisBinding(parsed.EXP, withProperties(parsed.HYP, { ID: upperHyp }))).toBe('testing');

    const archived = new ExperimentStateMachine(withState(parsed.EXP, 'running')).apply('archive_experiment', {
      reason: 'evidence preserved before the window closes',
      evidence: [OBS_ID.toUpperCase()],
    });
    expect(archived.evidence).toEqual([OBS_ID]);
    expect(requireJudgingEligibility(withProperties(parsed.EXP, { STATE: 'completed', HYP: upperHyp }))).toBeUndefined();

    const review = withProperties(parsed.JUDGMENT, {
      TARGET: OBS_ID,
      REVIEW_OF: OBS_ID.toUpperCase(),
      VERDICT: 'review_confirmed',
      EVIDENCE: EVIDENCE_1,
    });
    expect(resolveAnomalyReview({ anomaly: parsed.OBS, judgments: [review] }).judgmentId).toBe(JUDGMENT_ID);
  });

  it('rejects judging an experiment that is not completed', () => {
    for (const state of ['planned', 'running', 'aborted'] as const) {
      expectRejected(
        () => requireJudgingEligibility(withState(entities().EXP, state)),
        'judging_ineligible',
        /expected completed/
      );
    }
  });
});

describe('anomaly review boundary', () => {
  it('requires a REVIEW_OF judgment and does not create a hypothesis', () => {
    const parsed = entities();
    expectRejected(
      () => resolveAnomalyReview({ anomaly: parsed.OBS, judgments: [parsed.JUDGMENT] }),
      'review_missing',
      /requires a REVIEW_OF JUDGMENT/
    );
  });

  it('accepts independent review_confirmed and review_rejected verdicts', () => {
    const parsed = entities();
    const review = withProperties(parsed.JUDGMENT, {
      TARGET: OBS_ID,
      REVIEW_OF: OBS_ID,
      VERDICT: 'review_confirmed',
      EVIDENCE: EVIDENCE_1,
    });
    expect(resolveAnomalyReview({ anomaly: parsed.OBS, judgments: [review] })).toEqual({
      anomalyId: OBS_ID,
      verdict: 'review_confirmed',
      judgmentId: JUDGMENT_ID,
    });
    const rejected = withProperties(review, { VERDICT: 'review_rejected' });
    expect(resolveAnomalyReview({ anomaly: parsed.OBS, judgments: [rejected] }).verdict).toBe('review_rejected');
  });

  it('rejects self-review, non-review verdicts and unconfirmed reviews without evidence', () => {
    const parsed = entities();
    const base = withProperties(parsed.JUDGMENT, {
      TARGET: OBS_ID,
      REVIEW_OF: OBS_ID,
      VERDICT: 'review_confirmed',
      EVIDENCE: EVIDENCE_1,
    });
    expectRejected(
      () => resolveAnomalyReview({ anomaly: parsed.OBS, judgments: [withProperties(base, { JUDGE_ID: 'experiment-agent' })] }),
      'review_not_independent',
      /is not independent/
    );
    expectRejected(
      () => resolveAnomalyReview({ anomaly: parsed.OBS, judgments: [withProperties(base, { VERDICT: 'support' })] }),
      'review_invalid',
      /must use review_confirmed or review_rejected/
    );
    expectRejected(
      () => resolveAnomalyReview({ anomaly: parsed.OBS, judgments: [withProperties(base, { EVIDENCE: '' })] }),
      'review_invalid',
      /requires :EVIDENCE:/
    );
    expectRejected(
      () => resolveAnomalyReview({ anomaly: withProperties(parsed.OBS, { ATTR: 'expected' }), judgments: [base] }),
      'review_invalid',
      /is not an anomaly OBS/
    );
  });

  it('retains review_confirmed when a later review_rejected judgment also exists', () => {
    const parsed = entities();
    const confirmed = withProperties(parsed.JUDGMENT, {
      TARGET: OBS_ID,
      REVIEW_OF: OBS_ID,
      VERDICT: 'review_confirmed',
      EVIDENCE: EVIDENCE_1,
    });
    const rejected = {
      ...withProperties(confirmed, { VERDICT: 'review_rejected', JUDGE_ID: 'second-reviewer' }),
      uuid: EVIDENCE_2,
    };
    expect(resolveAnomalyReview({ anomaly: parsed.OBS, judgments: [rejected, confirmed] })).toEqual({
      anomalyId: OBS_ID,
      verdict: 'review_confirmed',
      judgmentId: JUDGMENT_ID,
    });
  });
});

describe('EXP event history and authoritative FSM', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../..');

  it('has no failed state and validates event history strictly', () => {
    expect(EXP_STATES).not.toContain('failed');
    const events: ReasoningEvent[] = [];
    const push = (event: string, state: string) => {
      events.push(createReasoningEvent(events, { entityId: EXP_ID, event, state }));
    };
    push('create_experiment', 'planned');
    push('start_experiment', 'running');
    push('complete_experiment', 'completed');
    expect(() => validateExperimentEventHistory(withState(entities().EXP, 'completed'), events)).not.toThrow();

    const illegalArchive: ReasoningEvent[] = [
      createReasoningEvent([], { entityId: EXP_ID, revision: 1, event: 'create_experiment', state: 'planned' }),
      createReasoningEvent([], { entityId: EXP_ID, revision: 2, event: 'archive_experiment', state: 'archived' }),
    ];
    expectRejected(
      () => validateExperimentEventHistory(withState(entities().EXP, 'archived'), illegalArchive),
      'invalid_event_history',
      /does not follow the authoritative matrix from 'planned'/
    );
  });

  it('verifies only the authoritative EXP FSM path and rejects alternate or drifted files', () => {
    const result = verifyAuthoritativeExperimentFsm(repoRoot);
    expect(result.canonicalPath).toBe(AUTHORITATIVE_EXP_FSM_PATH);
    expect(result.slug).toBe('experiment');

    expectRejected(
      () => verifyAuthoritativeExperimentFsm(repoRoot, 'tspec/fsms/experiment.mmd'),
      'fsm_authority_mismatch',
      /expected exact path/
    );

    const tempRoot = mkdtempSync(path.join(tmpdir(), 'tspec-exp-fsm-'));
    try {
      const target = path.join(tempRoot, AUTHORITATIVE_EXP_FSM_PATH);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(
        target,
        [
          '%% tspec-fsm: mode=full slug=experiment lifecycle=terminating',
          'stateDiagram-v2',
          '  state "EXP planned" as EXP_planned',
          '  state "EXP failed" as EXP_failed',
          '  [*] --> EXP_planned : create_experiment',
          '  EXP_planned --> EXP_failed : fail_experiment',
          '  EXP_failed --> [*]',
        ].join('\n')
      );
      expectRejected(
        () => verifyAuthoritativeExperimentFsm(tempRoot),
        'fsm_authority_mismatch',
        /states .* do not match/
      );
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
