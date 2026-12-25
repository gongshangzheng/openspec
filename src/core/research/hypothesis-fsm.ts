import { parseResearchSource, type ResearchRecord } from './org-entity-model.js';

export const HYP_STATES = [
  'researching',
  'open',
  'testing',
  'confirmed',
  'refuted',
  'inconclusive',
  'deferred',
] as const;

export type HypothesisState = (typeof HYP_STATES)[number];

export const HYP_EVENTS = [
  'open_hypothesis',
  'reopen_research',
  'start_testing',
  'confirm',
  'refute',
  'mark_inconclusive',
  'defer',
] as const;

export type HypothesisEventName = (typeof HYP_EVENTS)[number];

export const HYP_JUDGMENT_VERDICTS = ['support', 'refute'] as const;
export type HypothesisJudgmentVerdict = (typeof HYP_JUDGMENT_VERDICTS)[number];

export const HYP_TRANSITION_MATRIX = [
  { state: 'researching', event: 'open_hypothesis', target: 'open' },
  { state: 'open', event: 'reopen_research', target: 'researching' },
  { state: 'open', event: 'start_testing', target: 'testing' },
  { state: 'testing', event: 'confirm', target: 'confirmed' },
  { state: 'testing', event: 'refute', target: 'refuted' },
  { state: 'testing', event: 'mark_inconclusive', target: 'inconclusive' },
  { state: 'researching', event: 'defer', target: 'deferred' },
  { state: 'open', event: 'defer', target: 'deferred' },
  { state: 'testing', event: 'defer', target: 'deferred' },
] as const satisfies readonly HypothesisTransition[];

export interface HypothesisTransition {
  state: HypothesisState;
  event: HypothesisEventName;
  target: HypothesisState;
}

export type HypothesisErrorCode =
  | 'invalid_hypothesis_record'
  | 'invalid_state_transition'
  | 'reason_missing'
  | 'research_basis_missing'
  | 'research_basis_untraceable'
  | 'acceptance_plan_missing'
  | 'acceptance_plan_rejected'
  | 'valid_experiment_missing'
  | 'independent_judgment_missing'
  | 'independent_judgment_invalid';

export class HypothesisFsmError extends Error {
  readonly code: HypothesisErrorCode;

  constructor(code: HypothesisErrorCode, detail: string) {
    super(detail);
    this.name = 'HypothesisFsmError';
    this.code = code;
  }
}

export interface HypothesisAcceptancePlan {
  readonly accepted: boolean;
  readonly hypothesisId: string;
}

export interface HypothesisTransitionInput {
  readonly reason?: string;
  readonly plan?: HypothesisAcceptancePlan;
  readonly researchBasis?: readonly ResearchRecord[];
  readonly experiments?: readonly ResearchRecord[];
  readonly judgments?: readonly ResearchRecord[];
}

export interface HypothesisStateEvent {
  readonly hypothesisId: string;
  readonly event: HypothesisEventName;
  readonly from: HypothesisState;
  readonly to: HypothesisState;
  readonly reason?: string;
  readonly dependencyId?: string;
}

const HYP_STATE_SET: ReadonlySet<string> = new Set(HYP_STATES);
const RESEARCH_BASIS_TYPES: ReadonlySet<ResearchRecord['type']> = new Set([
  'QUESTION',
  'DEF',
  'AXIOM',
  'OBS',
  'LEMMA',
]);
const JUDGE_KINDS: ReadonlySet<string> = new Set(['ai', 'human', 'program']);

function requireHypothesisRecord(record: ResearchRecord): void {
  if (record.type !== 'HYP') {
    throw new HypothesisFsmError('invalid_hypothesis_record', `record '${record.uuid}' is ${record.type}, not HYP`);
  }
  const state = record.properties.STATE;
  if (state === undefined || !HYP_STATE_SET.has(state)) {
    throw new HypothesisFsmError(
      'invalid_hypothesis_record',
      `HYP record '${record.uuid}' has missing or unknown STATE '${state ?? ''}'`
    );
  }
  const authorId = record.properties.AUTHOR_ID;
  if (authorId === undefined || authorId === '') {
    throw new HypothesisFsmError('invalid_hypothesis_record', `judged HYP record '${record.uuid}' requires AUTHOR_ID`);
  }
}

function parseReferencedIds(record: ResearchRecord): Set<string> {
  return new Set((record.properties.FROM ?? '').split(',').map((value) => value.trim()).filter(Boolean));
}

function requireReason(input: HypothesisTransitionInput, hypothesisId: string): string {
  const reason = input.reason?.trim();
  if (!reason) {
    throw new HypothesisFsmError('reason_missing', `HYP '${hypothesisId}' requires a transition reason`);
  }
  return reason;
}

function requireTraceableBasis(hypothesis: ResearchRecord, basis: readonly ResearchRecord[]): ResearchRecord {
  if (basis.length === 0) {
    throw new HypothesisFsmError('research_basis_missing', `HYP '${hypothesis.uuid}' requires research basis for open_hypothesis`);
  }
  const referencedIds = parseReferencedIds(hypothesis);
  for (const record of basis) {
    if (!RESEARCH_BASIS_TYPES.has(record.type) || parseResearchSource(record.properties.SOURCE ?? '') === undefined) {
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `research basis '${record.uuid}' must be a sourced QUESTION, DEF, AXIOM, OBS or LEMMA`
      );
    }
    if (!referencedIds.has(record.uuid)) {
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `research basis '${record.uuid}' is not listed in HYP '${hypothesis.uuid}' :FROM:`
      );
    }
  }
  return basis[0];
}

function requireAcceptedPlan(
  plan: HypothesisAcceptancePlan | undefined,
  hypothesisId: string
): void {
  if (plan === undefined) {
    throw new HypothesisFsmError('acceptance_plan_missing', `HYP '${hypothesisId}' requires an acceptance plan`);
  }
  if (!plan.accepted || plan.hypothesisId !== hypothesisId) {
    throw new HypothesisFsmError(
      'acceptance_plan_rejected',
      `HYP '${hypothesisId}' requires its own accepted acceptance plan`
    );
  }
}

function requirePlannedExperiment(
  experiments: readonly ResearchRecord[],
  hypothesis: ResearchRecord
): ResearchRecord {
  const experiment = experiments.find(
    (record) => record.type === 'EXP' && record.properties.HYP === hypothesis.uuid && record.properties.STATE === 'planned'
  );
  if (experiment === undefined) {
    throw new HypothesisFsmError(
      'valid_experiment_missing',
      `HYP '${hypothesis.uuid}' requires a bound planned EXP`
    );
  }
  return experiment;
}

function requireCompletedExperiment(
  experiments: readonly ResearchRecord[],
  hypothesis: ResearchRecord
): ResearchRecord {
  const experiment = experiments.find(
    (record) =>
      record.type === 'EXP' &&
      record.properties.HYP === hypothesis.uuid &&
      record.properties.STATE === 'completed'
  );
  if (experiment === undefined) {
    throw new HypothesisFsmError(
      'valid_experiment_missing',
      `HYP '${hypothesis.uuid}' requires a bound completed non-archived EXP`
    );
  }
  if (experiment.properties.AUTHOR_ID === undefined || experiment.properties.AUTHOR_ID === '') {
    throw new HypothesisFsmError(
      'independent_judgment_invalid',
      `judged EXP '${experiment.uuid}' requires AUTHOR_ID`
    );
  }
  return experiment;
}

function requireIndependentJudgment(
  judgments: readonly ResearchRecord[],
  hypothesis: ResearchRecord,
  experiment: ResearchRecord,
  requiredVerdict: HypothesisJudgmentVerdict
): ResearchRecord {
  const matchingJudgment = judgments.find(
    (record) =>
      record.type === 'JUDGMENT' &&
      record.properties.TARGET === hypothesis.uuid &&
      record.properties.EVIDENCE?.split(',').some(
        (evidenceId) => evidenceId.trim().toLowerCase() === experiment.uuid.toLowerCase()
      ) === true &&
      record.properties.VERDICT === requiredVerdict
  );
  if (matchingJudgment === undefined) {
    throw new HypothesisFsmError(
      'independent_judgment_missing',
      `HYP '${hypothesis.uuid}' requires an independent ${requiredVerdict} JUDGMENT`
    );
  }

  const judgeKind = matchingJudgment.properties.JUDGE_KIND;
  const judgeId = matchingJudgment.properties.JUDGE_ID;
  const hypothesisAuthorId = hypothesis.properties.AUTHOR_ID;
  const experimentAuthorId = experiment.properties.AUTHOR_ID;
  if (
    !JUDGE_KINDS.has(judgeKind ?? '') ||
    judgeId === undefined ||
    judgeId === '' ||
    matchingJudgment.properties.AUTHOR_ID !== undefined ||
    judgeId === hypothesisAuthorId ||
    judgeId === experimentAuthorId
  ) {
    throw new HypothesisFsmError(
      'independent_judgment_invalid',
      `JUDGMENT '${matchingJudgment.uuid}' has an invalid author attribution or is not independent`
    );
  }
  return matchingJudgment;
}

function createEvent(
  hypothesis: ResearchRecord,
  from: HypothesisState,
  to: HypothesisState,
  event: HypothesisEventName,
  reason: string | undefined,
  dependencyId: string | undefined
): HypothesisStateEvent {
  return {
    hypothesisId: hypothesis.uuid,
    event,
    from,
    to,
    ...(reason === undefined ? {} : { reason }),
    ...(dependencyId === undefined ? {} : { dependencyId }),
  };
}

export class HypothesisStateMachine {
  readonly hypothesisId: string;
  #state: HypothesisState;
  readonly #hypothesis: ResearchRecord;
  readonly #events: HypothesisStateEvent[] = [];

  constructor(hypothesis: ResearchRecord) {
    requireHypothesisRecord(hypothesis);
    this.#hypothesis = hypothesis;
    this.hypothesisId = hypothesis.uuid;
    this.#state = hypothesis.properties.STATE as HypothesisState;
  }

  get state(): HypothesisState {
    return this.#state;
  }

  get events(): readonly HypothesisStateEvent[] {
    return this.#events;
  }

  apply(event: HypothesisEventName, input: HypothesisTransitionInput = {}): HypothesisStateEvent {
    const transition = HYP_TRANSITION_MATRIX.find((entry) => entry.state === this.#state && entry.event === event);
    if (transition === undefined) {
      throw new HypothesisFsmError(
        'invalid_state_transition',
        `HYP '${this.hypothesisId}' does not allow ${this.#state} -> ${event}`
      );
    }

    let reason: string | undefined;
    let dependencyId: string | undefined;
    switch (event) {
      case 'open_hypothesis':
        dependencyId = requireTraceableBasis(this.#hypothesis, input.researchBasis ?? []).uuid;
        break;
      case 'reopen_research':
        reason = requireReason(input, this.hypothesisId);
        break;
      case 'start_testing':
        requireAcceptedPlan(input.plan, this.hypothesisId);
        requireTraceableBasis(this.#hypothesis, input.researchBasis ?? []);
        dependencyId = requirePlannedExperiment(input.experiments ?? [], this.#hypothesis).uuid;
        break;
      case 'confirm':
      case 'refute': {
        const experiment = requireCompletedExperiment(input.experiments ?? [], this.#hypothesis);
        const verdict: HypothesisJudgmentVerdict = event === 'confirm' ? 'support' : 'refute';
        dependencyId = requireIndependentJudgment(input.judgments ?? [], this.#hypothesis, experiment, verdict).uuid;
        break;
      }
      case 'mark_inconclusive':
      case 'defer':
        reason = requireReason(input, this.hypothesisId);
        break;
    }

    const stateEvent = createEvent(this.#hypothesis, this.#state, transition.target, event, reason, dependencyId);
    this.#events.push(stateEvent);
    this.#state = transition.target;
    return stateEvent;
  }
}

export function findHypothesisTransition(
  state: string,
  event: string
): HypothesisTransition | undefined {
  return HYP_TRANSITION_MATRIX.find((entry) => entry.state === state && entry.event === event);
}
