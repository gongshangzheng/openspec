import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AUTHORITATIVE_HYP_FSM_PATH,
  findHypothesisTransition,
  HypothesisFsmError,
  HypothesisStateMachine,
  HYP_TRANSITION_MATRIX,
  validateHypothesisEventHistory,
  verifyAuthoritativeHypothesisFsm,
  type HypothesisTransitionInput,
} from '../../../src/core/research/hypothesis-fsm.js';
import {
  parseResearchOrgDocument,
  RESEARCH_ENTITY_TYPES,
  RESEARCH_TYP_TODO_VALUE,
  type ResearchRecord,
} from '../../../src/core/research/org-entity-model.js';
import { createReasoningEvent, type ReasoningEvent } from '../../../src/core/research/reasoning-records.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const BASIS_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const AXIOM_ID = '42e7a233-24dd-4d29-925f-936b3b74439f';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const LEMMA_ID = '66cda36f-9988-4992-a1c8-48e6f0473ee3';
const LEMMA_2_ID = '77dda36f-9988-4992-a1c8-48e6f0473ee3';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const JUDGMENT_ID = '628b8c53-4276-451a-a31f-c9614174dc70';
const SCOPE = 'synthetic-noisy-speech@2026-12';
const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

function makeRecord(
  type: ResearchRecord['type'],
  uuid: string,
  extraProperties: Readonly<Record<string, string>>
): ResearchRecord {
  return {
    type,
    uuid,
    title: `${type} ${uuid.slice(0, 8)}`,
    scope: [SCOPE],
    readers: ['owner', 'reviewer'],
    properties: {
      ID: uuid,
      SCOPE,
      READERS: 'owner,reviewer',
      ...extraProperties,
    },
    line: 1,
  };
}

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

  it('rejects jumping directly from researching to testing and closes every terminal state', () => {
    const researching = new HypothesisStateMachine(records('researching').HYP);
    expectRejected(
      () => researching.apply('start_testing', { researchBasis: [records().DEF], plan: { accepted: true, hypothesisId: HYP_ID }, experiments: [records().EXP] }),
      'invalid_state_transition',
      /does not allow researching -> start_testing/
    );

    for (const terminal of ['confirmed', 'refuted', 'inconclusive', 'deferred'] as const) {
      const machine = new HypothesisStateMachine(records(terminal).HYP);
      for (const event of ['open_hypothesis', 'reopen_research', 'start_testing', 'confirm', 'refute', 'mark_inconclusive', 'defer'] as const) {
        expectRejected(
          () => machine.apply(event, { reason: 'retry' }),
          'invalid_state_transition',
          new RegExp(`does not allow ${terminal} -> ${event}`)
        );
      }
      expect(machine.events).toHaveLength(0);
    }
  });
});

describe('HYP research basis guards and add_research', () => {
  it('supports DEF/AXIOM with SOURCE as anchor and allows unsourced DEF only with another anchor', () => {
    const unsourcedDef = makeRecord('DEF', BASIS_ID, {});
    const sourcedDef = makeRecord('DEF', BASIS_ID, { SOURCE: 'repo:asr-eval:docs/corpus.org@2a0f4baa' });
    const sourcedAxiom = makeRecord('AXIOM', AXIOM_ID, { SOURCE: 'artifact:wer-spec@v1' });
    const sourcedObs = makeRecord('OBS', OBS_ID, {
      ATTR: 'expected',
      OBSERVED_AT: '2026-12-25T10:00:00Z',
      SOURCE: 'artifact:seed-run@2026-12',
      AUTHOR_ID: 'experiment-agent',
    });

    const hypWithSourcedDef = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      FROM: BASIS_ID,
      AUTHOR_ID: 'author-agent',
    });
    expect(new HypothesisStateMachine(hypWithSourcedDef).apply('open_hypothesis', { researchBasis: [sourcedDef] }).to).toBe('open');

    const hypWithSourcedAxiom = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      FROM: AXIOM_ID,
      AUTHOR_ID: 'author-agent',
    });
    expect(new HypothesisStateMachine(hypWithSourcedAxiom).apply('open_hypothesis', { researchBasis: [sourcedAxiom] }).to).toBe('open');

    expectRejected(
      () => new HypothesisStateMachine(hypWithSourcedDef).apply('open_hypothesis', { researchBasis: [unsourcedDef] }),
      'research_basis_untraceable',
      /traceable source anchor/
    );

    const hypWithDefAndObs = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      FROM: `${BASIS_ID},${OBS_ID}`,
      AUTHOR_ID: 'author-agent',
    });
    expect(
      new HypothesisStateMachine(hypWithDefAndObs).apply('open_hypothesis', { researchBasis: [unsourcedDef, sourcedObs] }).to
    ).toBe('open');
  });

  it('resolves LEMMA chains recursively and rejects cyclic, dangling, empty, free-text, QUESTION and ASSUMES-only basis', () => {
    const sourcedObs = makeRecord('OBS', OBS_ID, {
      ATTR: 'expected',
      OBSERVED_AT: '2026-12-25T10:00:00Z',
      SOURCE: 'artifact:seed-run@2026-12',
      AUTHOR_ID: 'experiment-agent',
    });
    const lemma = makeRecord('LEMMA', LEMMA_ID, { FROM: OBS_ID });
    const hypFromLemma = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      FROM: LEMMA_ID,
      AUTHOR_ID: 'author-agent',
    });
    expect(
      new HypothesisStateMachine(hypFromLemma).apply('open_hypothesis', { researchBasis: [lemma, sourcedObs] }).to
    ).toBe('open');

    const cyclicA = makeRecord('LEMMA', LEMMA_ID, { FROM: LEMMA_2_ID });
    const cyclicB = makeRecord('LEMMA', LEMMA_2_ID, { FROM: LEMMA_ID });
    expectRejected(
      () => new HypothesisStateMachine(hypFromLemma).apply('open_hypothesis', { researchBasis: [cyclicA, cyclicB] }),
      'research_basis_untraceable',
      /traceable source anchor/
    );

    const emptySourceDef = makeRecord('DEF', BASIS_ID, { SOURCE: '   ' });
    const hypEmptySource = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      FROM: `${BASIS_ID},${OBS_ID}`,
      AUTHOR_ID: 'author-agent',
    });
    expectRejected(
      () => new HypothesisStateMachine(hypEmptySource).apply('open_hypothesis', { researchBasis: [emptySourceDef, sourcedObs] }),
      'research_basis_untraceable',
      /empty :SOURCE:/
    );

    const hypOnlyAssumes = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      ASSUMES: AXIOM_ID,
      AUTHOR_ID: 'author-agent',
    });
    expectRejected(
      () => new HypothesisStateMachine(hypOnlyAssumes).apply('open_hypothesis', {
        researchBasis: [makeRecord('AXIOM', AXIOM_ID, { SOURCE: 'artifact:wer-spec@v1' })],
      }),
      'research_basis_missing',
      /ASSUMES: does not substitute/
    );

    const hypFreeText = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      FROM: 'read a blog post about attention',
      AUTHOR_ID: 'author-agent',
    });
    expectRejected(
      () => new HypothesisStateMachine(hypFreeText).apply('open_hypothesis', { researchBasis: [sourcedObs] }),
      'research_basis_untraceable',
      /non-UUID reference/
    );

    const hypDangling = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      FROM: `${OBS_ID},${AXIOM_ID}`,
      AUTHOR_ID: 'author-agent',
    });
    expectRejected(
      () => new HypothesisStateMachine(hypDangling).apply('open_hypothesis', { researchBasis: [sourcedObs] }),
      'research_basis_untraceable',
      /does not resolve/
    );

    const question = records().QUESTION;
    const hypQuestionBasis = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      FROM: QUESTION_ID,
      AUTHOR_ID: 'author-agent',
    });
    expectRejected(
      () => new HypothesisStateMachine(hypQuestionBasis).apply('open_hypothesis', { researchBasis: [question] }),
      'research_basis_untraceable',
      /must be DEF, AXIOM, OBS or LEMMA/
    );
  });

  it('allows add_research repeatedly in researching and locks basis outside researching', () => {
    const emptyHyp = makeRecord('HYP', HYP_ID, {
      STATE: 'researching',
      QUESTION: QUESTION_ID,
      AUTHOR_ID: 'author-agent',
    });
    const def = makeRecord('DEF', BASIS_ID, {});
    const obs = makeRecord('OBS', OBS_ID, {
      ATTR: 'expected',
      OBSERVED_AT: '2026-12-25T10:00:00Z',
      SOURCE: 'artifact:seed-run@2026-12',
      AUTHOR_ID: 'experiment-agent',
    });
    const machine = new HypothesisStateMachine(emptyHyp);
    expect(machine.addResearch([def]).to).toBe('researching');
    expect(machine.addResearch([obs], { reason: 'add baseline measurement' }).dependencyId).toBe(OBS_ID);
    expect(machine.researchBasisIds).toEqual([BASIS_ID, OBS_ID]);
    expect(machine.state).toBe('researching');
    expect(machine.apply('open_hypothesis', { researchBasis: [def, obs] }).to).toBe('open');
    expectRejected(
      () => machine.addResearch([makeRecord('AXIOM', AXIOM_ID, {})]),
      'research_basis_locked',
      /only allowed in researching/
    );

    const testingMachine = new HypothesisStateMachine(records('testing').HYP);
    expectRejected(
      () => testingMachine.addResearch([obs]),
      'research_basis_locked',
      /cannot modify research basis in state 'testing'/
    );
  });
});

describe('HYP event history, entity definitions and authoritative FSM', () => {
  it('validates event history and rejects legacy or reversed ordering', () => {
    const confirmed = records('confirmed').HYP;
    const events: ReasoningEvent[] = [];
    const push = (event: string, state: string) => {
      events.push(createReasoningEvent(events, { entityId: HYP_ID, event, state }));
    };
    push('create_hypothesis', 'researching');
    push('add_research', 'researching');
    push('open_hypothesis', 'open');
    push('reopen_research', 'researching');
    push('open_hypothesis', 'open');
    push('start_testing', 'testing');
    push('confirm', 'confirmed');
    expect(() => validateHypothesisEventHistory(confirmed, events)).not.toThrow();

    const legacy = makeRecord('HYP', HYP_ID, {
      STATE: 'legacy_without_research',
      QUESTION: QUESTION_ID,
      AUTHOR_ID: 'author-agent',
    });
    expectRejected(
      () => new HypothesisStateMachine(legacy),
      'invalid_hypothesis_record',
      /unknown STATE 'legacy_without_research'/
    );

    const reversedEvents: ReasoningEvent[] = [
      createReasoningEvent([], { entityId: HYP_ID, revision: 1, event: 'start_testing', state: 'testing' }),
      createReasoningEvent([], { entityId: HYP_ID, revision: 2, event: 'open_hypothesis', state: 'open' }),
    ];
    expectRejected(
      () => validateHypothesisEventHistory(records('open').HYP, reversedEvents),
      'invalid_event_history',
      /must start with create_hypothesis -> researching/
    );
  });

  it('keeps RESEARCH_ENTITY_TYPES free of parallel research entities and logical role types', () => {
    for (const forbidden of ['CLAIM', 'RULE', 'DERIVATION', 'CONTEXT', 'VERIFICATION', 'LITERATURE', 'SOURCE_NOTE']) {
      expect(RESEARCH_ENTITY_TYPES).not.toContain(forbidden);
    }
  });

  it('verifies only the authoritative HYP FSM path and rejects alternate or drifted files', () => {
    const result = verifyAuthoritativeHypothesisFsm(REPO_ROOT);
    expect(result.canonicalPath).toBe(AUTHORITATIVE_HYP_FSM_PATH);
    expect(result.slug).toBe('hypothesis');

    expectRejected(
      () => verifyAuthoritativeHypothesisFsm(REPO_ROOT, 'tspec/fsms/hypothesis.mmd'),
      'fsm_authority_mismatch',
      /expected exact path/
    );
    expectRejected(
      () => verifyAuthoritativeHypothesisFsm(REPO_ROOT, '../research-hypothesis-experiment-fsm/fsms/hypothesis.mmd'),
      'fsm_authority_mismatch',
      /expected exact path/
    );

    const tempRoot = mkdtempSync(path.join(tmpdir(), 'tspec-hyp-fsm-'));
    try {
      const target = path.join(tempRoot, AUTHORITATIVE_HYP_FSM_PATH);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(
        target,
        [
          '%% tspec-fsm: mode=full slug=hypothesis lifecycle=terminating',
          'stateDiagram-v2',
          '  state "HYP researching" as HYP_researching',
          '  state "HYP testing" as HYP_testing',
          '  [*] --> HYP_researching : create_hypothesis',
          '  HYP_researching --> HYP_testing : start_testing',
          '  HYP_testing --> [*]',
        ].join('\n')
      );
      expectRejected(
        () => verifyAuthoritativeHypothesisFsm(tempRoot),
        'fsm_authority_mismatch',
        /states .* do not match/
      );
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
