import type { ResearchRecord } from './org-entity-model.js';
import type { ReasoningEvent } from './reasoning-records.js';
import {
  HYP_STATES,
  verifyAuthoritativeResearchFsm,
  type AuthoritativeFsmVerification,
  type HypothesisState,
} from './hypothesis-fsm.js';

export const AUTHORITATIVE_EXP_FSM_PATH =
  'tspec/changes/research-hypothesis-experiment-fsm/fsms/experiment.mmd' as const;

export const EXP_STATES = ['planned', 'running', 'completed', 'archived', 'aborted'] as const;
export const EXP_TERMINAL_STATES = ['completed', 'archived', 'aborted'] as const;

export type ExperimentState = (typeof EXP_STATES)[number];

export const EXP_EVENTS = [
  'start_experiment',
  'complete_experiment',
  'archive_experiment',
  'abort_experiment',
] as const;

export type ExperimentEventName = (typeof EXP_EVENTS)[number];

export const EXP_TRANSITION_MATRIX = [
  { state: 'planned', event: 'start_experiment', target: 'running' },
  { state: 'running', event: 'complete_experiment', target: 'completed' },
  { state: 'running', event: 'archive_experiment', target: 'archived' },
  { state: 'running', event: 'abort_experiment', target: 'aborted' },
] as const satisfies readonly ExperimentTransition[];

export interface ExperimentTransition {
  state: ExperimentState;
  event: ExperimentEventName;
  target: ExperimentState;
}

export type ExperimentErrorCode =
  | 'invalid_experiment_record'
  | 'invalid_hypothesis_binding'
  | 'invalid_state_transition'
  | 'reason_missing'
  | 'single_variable_missing'
  | 'single_variable_multiple'
  | 'single_variable_control_missing'
  | 'single_variable_misdeclared'
  | 'single_variable_unchanged'
  | 'gate_missing'
  | 'gate_failed'
  | 'gate_timeout'
  | 'gate_stale'
  | 'authorization_missing'
  | 'result_missing'
  | 'result_invalid'
  | 'evidence_missing'
  | 'review_missing'
  | 'review_not_independent'
  | 'review_invalid'
  | 'judging_ineligible'
  | 'invalid_event_history'
  | 'fsm_authority_mismatch';

export class ExperimentFsmError extends Error {
  readonly code: ExperimentErrorCode;
  readonly gate?: ExperimentGateName;

  constructor(code: ExperimentErrorCode, detail: string, gate?: ExperimentGateName) {
    super(detail);
    this.name = 'ExperimentFsmError';
    this.code = code;
    if (gate !== undefined) {
      this.gate = gate;
    }
  }
}

export const EXPERIMENT_GATE_NAMES = [
  'acceptance_plan',
  'audit_smoke',
  'capacity_environment',
  'guarded_execution',
] as const;

export type ExperimentGateName = (typeof EXPERIMENT_GATE_NAMES)[number];

export const EXPERIMENT_GATE_OUTCOMES = ['pass', 'fail', 'timeout'] as const;

export type ExperimentGateOutcome = (typeof EXPERIMENT_GATE_OUTCOMES)[number];

export interface ExperimentGate {
  readonly name: ExperimentGateName;
  readonly evidenceId: string;
  readonly inputHash: string;
  readonly observedAt: string;
  readonly outcome: ExperimentGateOutcome;
  readonly guardRef?: string;
  readonly authorizationRef?: string;
}

export interface ExperimentAcceptancePlan {
  readonly accepted: boolean;
  readonly experimentId: string;
  readonly hypothesisId: string;
  readonly inputHash: string;
  readonly observedAt: string;
  readonly metricUnit: string;
  readonly sampleThreshold: number;
  readonly failureReporting: string;
  readonly control: Readonly<Record<string, string>>;
  readonly candidate: Readonly<Record<string, string>>;
}

export interface ExperimentAuthorization {
  readonly authorizationRef: string;
  readonly experimentId: string;
  readonly action: string;
}

export const EXPERIMENT_RESULTS = ['positive', 'negative'] as const;

export type ExperimentResult = (typeof EXPERIMENT_RESULTS)[number];

export interface ExperimentTransitionInput {
  readonly reason?: string;
  readonly plan?: ExperimentAcceptancePlan;
  readonly authorization?: ExperimentAuthorization;
  readonly gates?: readonly ExperimentGate[];
  readonly result?: ExperimentResult;
  readonly evidence?: readonly string[];
}

export interface ExperimentStateEvent {
  readonly experimentId: string;
  readonly event: ExperimentEventName;
  readonly from: ExperimentState;
  readonly to: ExperimentState;
  readonly reason?: string;
  readonly planHash?: string;
  readonly gates?: readonly ExperimentGate[];
  readonly authorizationRef?: string;
  readonly result?: ExperimentResult;
  readonly evidence?: readonly string[];
}

const EXP_STATE_SET: ReadonlySet<string> = new Set(EXP_STATES);
const HYP_STATE_SET: ReadonlySet<string> = new Set(HYP_STATES);
const GATE_OUTCOME_SET: ReadonlySet<string> = new Set(EXPERIMENT_GATE_OUTCOMES);
const EXPERIMENT_RESULT_SET: ReadonlySet<string> = new Set(EXPERIMENT_RESULTS);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/u;
const ISO_TIMESTAMP_COMPONENTS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/u;
const VARIABLE_NAME_REGEX = /^[A-Za-z0-9_.-]+$/u;
const VARIABLE_DIFF_REGEX = /^(\S+)\s+(.+?)\s+->\s+(.+?)$/u;

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isIsoTimestamp(value: string): boolean {
  const match = ISO_TIMESTAMP_COMPONENTS_REGEX.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  if (match[8] !== undefined) {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }
  return !Number.isNaN(Date.parse(value));
}

function isUuid(value: string): boolean {
  return UUID_REGEX.test(normalizeUuid(value));
}

function requireExperimentRecord(record: ResearchRecord): void {
  if (record.type !== 'EXP') {
    throw new ExperimentFsmError('invalid_experiment_record', `record '${record.uuid}' is ${record.type}, not EXP`);
  }
  const state = record.properties.STATE;
  if (state === undefined || !EXP_STATE_SET.has(state)) {
    throw new ExperimentFsmError(
      'invalid_experiment_record',
      `EXP record '${record.uuid}' has missing or unknown STATE '${state ?? ''}'`
    );
  }
  const hypothesisId = record.properties.HYP;
  if (hypothesisId === undefined || !isUuid(hypothesisId)) {
    throw new ExperimentFsmError('invalid_experiment_record', `EXP record '${record.uuid}' requires a HYP UUID`);
  }
}

function requireReason(input: ExperimentTransitionInput, experimentId: string): string {
  const reason = input.reason?.trim();
  if (!reason) {
    throw new ExperimentFsmError('reason_missing', `EXP '${experimentId}' requires a transition reason`);
  }
  return reason;
}

function requireEvidence(evidence: readonly string[] | undefined, experimentId: string): readonly string[] {
  if (evidence === undefined || evidence.length === 0 || evidence.some((id) => !isUuid(id))) {
    throw new ExperimentFsmError('evidence_missing', `EXP '${experimentId}' requires observed evidence UUIDs`);
  }
  return evidence;
}

function normalizeEvidence(evidence: readonly string[]): readonly string[] {
  return evidence.map(normalizeUuid);
}

function requireResult(result: ExperimentResult | undefined, experimentId: string): ExperimentResult {
  if (result === undefined) {
    throw new ExperimentFsmError(
      'result_missing',
      `EXP '${experimentId}' requires a positive or negative result`
    );
  }
  if (!EXPERIMENT_RESULT_SET.has(result)) {
    throw new ExperimentFsmError(
      'result_invalid',
      `EXP '${experimentId}' result '${result}' is not positive or negative`
    );
  }
  return result;
}

function parseDeclaredVariable(
  experiment: ResearchRecord
): { readonly key: string; readonly from: string; readonly to: string } {
  const declared = experiment.properties.VARIABLE;
  if (declared === undefined || declared.trim() === '') {
    throw new ExperimentFsmError(
      'single_variable_missing',
      `EXP '${experiment.uuid}' requires a declared single-variable diff`
    );
  }
  const match = VARIABLE_DIFF_REGEX.exec(declared.trim());
  if (!match || !VARIABLE_NAME_REGEX.test(match[1])) {
    throw new ExperimentFsmError(
      'single_variable_missing',
      `EXP '${experiment.uuid}' requires :VARIABLE: '<field> <fixed> -> <candidate>'`
    );
  }
  return { key: match[1], from: match[2], to: match[3] };
}

function validateSingleVariable(experiment: ResearchRecord, plan: ExperimentAcceptancePlan): string {
  const declared = parseDeclaredVariable(experiment);
  if (Object.keys(plan.control).length === 0 || Object.keys(plan.candidate).length === 0) {
    throw new ExperimentFsmError(
      'single_variable_control_missing',
      `EXP '${experiment.uuid}' requires non-empty control and candidate configurations`
    );
  }
  const fields = new Set([...Object.keys(plan.control), ...Object.keys(plan.candidate)]);
  const changed = [...fields].filter((field) => plan.control[field] !== plan.candidate[field]);
  if (changed.length === 0) {
    throw new ExperimentFsmError(
      'single_variable_unchanged',
      `EXP '${experiment.uuid}' control and candidate configurations are identical`
    );
  }
  if (changed.length !== 1 || changed[0] !== declared.key) {
    throw new ExperimentFsmError(
      'single_variable_multiple',
      `EXP '${experiment.uuid}' must change only '${declared.key}', changes: ${changed.join(', ')}`
    );
  }
  if (plan.control[declared.key] !== declared.from || plan.candidate[declared.key] !== declared.to) {
    throw new ExperimentFsmError(
      'single_variable_misdeclared',
      `EXP '${experiment.uuid}' configuration '${plan.control[declared.key]} -> ${plan.candidate[declared.key]}' does not match declared '${declared.from} -> ${declared.to}'`
    );
  }
  return declared.key;
}

function requireAcceptancePlan(
  plan: ExperimentAcceptancePlan | undefined,
  experimentId: string
): ExperimentAcceptancePlan {
  if (plan === undefined || normalizeUuid(plan.experimentId) !== normalizeUuid(experimentId)) {
    throw new ExperimentFsmError(
      'gate_missing',
      `EXP '${experimentId}' requires its own acceptance plan`,
      'acceptance_plan'
    );
  }
  if (!plan.accepted) {
    throw new ExperimentFsmError(
      'gate_failed',
      `EXP '${experimentId}' acceptance plan is not accepted`,
      'acceptance_plan'
    );
  }
  if (!SHA256_HEX_REGEX.test(plan.inputHash) || !isIsoTimestamp(plan.observedAt)) {
    throw new ExperimentFsmError(
      'gate_failed',
      `EXP '${experimentId}' acceptance plan requires an input hash and observedAt timestamp`,
      'acceptance_plan'
    );
  }
  return plan;
}

function requirePlanDeclarations(plan: ExperimentAcceptancePlan, experiment: ResearchRecord): void {
  if (normalizeUuid(plan.hypothesisId) !== normalizeUuid(experiment.properties.HYP)) {
    throw new ExperimentFsmError(
      'gate_failed',
      `EXP '${experiment.uuid}' acceptance plan binds HYP '${plan.hypothesisId}', not '${experiment.properties.HYP}'`,
      'acceptance_plan'
    );
  }
  if (plan.metricUnit.trim() === '' || plan.failureReporting.trim() === '') {
    throw new ExperimentFsmError(
      'gate_failed',
      `EXP '${experiment.uuid}' acceptance plan requires a metric unit and failure reporting`,
      'acceptance_plan'
    );
  }
  if (!Number.isInteger(plan.sampleThreshold) || plan.sampleThreshold <= 0) {
    throw new ExperimentFsmError(
      'gate_failed',
      `EXP '${experiment.uuid}' acceptance plan requires a positive integer sample threshold`,
      'acceptance_plan'
    );
  }
}

function requireAuthorization(
  authorization: ExperimentAuthorization | undefined,
  experimentId: string,
  requiredAction: ExperimentEventName
): string {
  if (
    authorization === undefined ||
    authorization.authorizationRef.trim() === '' ||
    normalizeUuid(authorization.experimentId) !== normalizeUuid(experimentId) ||
    authorization.action !== requiredAction
  ) {
    throw new ExperimentFsmError(
      'authorization_missing',
      `EXP '${experimentId}' requires execution authorization for action '${requiredAction}'`
    );
  }
  return authorization.authorizationRef;
}

function requireGates(
  gates: readonly ExperimentGate[] | undefined,
  plan: ExperimentAcceptancePlan,
  authorizationRef: string
): readonly ExperimentGate[] {
  const provided = gates ?? [];
  const accepted: ExperimentGate[] = [];
  for (const name of EXPERIMENT_GATE_NAMES) {
    const matching = provided.filter((gate) => gate.name === name);
    if (matching.length === 0) {
      throw new ExperimentFsmError('gate_missing', `EXP requires the ${name} gate`, name);
    }
    if (matching.length > 1) {
      throw new ExperimentFsmError('gate_failed', `EXP requires exactly one ${name} gate`, name);
    }
    const gate = matching[0];
    if (!isUuid(gate.evidenceId)) {
      throw new ExperimentFsmError('gate_missing', `${name} gate requires an evidence UUID`, name);
    }
    if (!SHA256_HEX_REGEX.test(gate.inputHash)) {
      throw new ExperimentFsmError('gate_failed', `${name} gate requires a SHA-256 input hash`, name);
    }
    if (gate.inputHash !== plan.inputHash) {
      throw new ExperimentFsmError('gate_stale', `${name} gate input hash does not match the acceptance plan`, name);
    }
    if (!isIsoTimestamp(gate.observedAt) || Date.parse(gate.observedAt) < Date.parse(plan.observedAt)) {
      throw new ExperimentFsmError(
        'gate_stale',
        `${name} gate observedAt '${gate.observedAt}' is older than the acceptance plan`,
        name
      );
    }
    if (!GATE_OUTCOME_SET.has(gate.outcome)) {
      throw new ExperimentFsmError(
        'gate_failed',
        `${name} gate outcome '${gate.outcome}' is not pass, fail or timeout`,
        name
      );
    }
    if (gate.outcome === 'timeout') {
      throw new ExperimentFsmError('gate_timeout', `${name} gate timed out`, name);
    }
    if (gate.outcome === 'fail') {
      throw new ExperimentFsmError('gate_failed', `${name} gate did not pass`, name);
    }
    if (name === 'guarded_execution') {
      if ((gate.guardRef ?? '').trim() === '') {
        throw new ExperimentFsmError('authorization_missing', 'guarded_execution gate requires a guard reference', name);
      }
      if ((gate.authorizationRef ?? '').trim() !== authorizationRef) {
        throw new ExperimentFsmError(
          'authorization_missing',
          'guarded_execution gate authorization reference does not match the execution authorization',
          name
        );
      }
    }
    accepted.push(gate);
  }
  return accepted;
}

export class ExperimentStateMachine {
  readonly experimentId: string;
  #state: ExperimentState;
  readonly #experiment: ResearchRecord;
  readonly #events: ExperimentStateEvent[] = [];

  constructor(experiment: ResearchRecord) {
    requireExperimentRecord(experiment);
    this.#experiment = experiment;
    this.experimentId = experiment.uuid;
    this.#state = experiment.properties.STATE as ExperimentState;
  }

  get state(): ExperimentState {
    return this.#state;
  }

  get events(): readonly ExperimentStateEvent[] {
    return this.#events;
  }

  apply(event: ExperimentEventName, input: ExperimentTransitionInput = {}): ExperimentStateEvent {
    const transition = EXP_TRANSITION_MATRIX.find((entry) => entry.state === this.#state && entry.event === event);
    if (transition === undefined) {
      throw new ExperimentFsmError(
        'invalid_state_transition',
        `EXP '${this.experimentId}' does not allow ${this.#state} -> ${event}`
      );
    }

    let reason: string | undefined;
    let planHash: string | undefined;
    let gates: readonly ExperimentGate[] | undefined;
    let authorizationRef: string | undefined;
    let result: ExperimentResult | undefined;
    let evidence: readonly string[] | undefined;
    switch (event) {
      case 'start_experiment': {
        const plan = requireAcceptancePlan(input.plan, this.experimentId);
        requirePlanDeclarations(plan, this.#experiment);
        validateSingleVariable(this.#experiment, plan);
        authorizationRef = requireAuthorization(input.authorization, this.experimentId, event);
        gates = requireGates(input.gates, plan, authorizationRef);
        planHash = plan.inputHash;
        break;
      }
      case 'complete_experiment':
        result = requireResult(input.result, this.experimentId);
        break;
      case 'archive_experiment':
        reason = requireReason(input, this.experimentId);
        evidence = normalizeEvidence(requireEvidence(input.evidence, this.experimentId));
        break;
      case 'abort_experiment':
        reason = requireReason(input, this.experimentId);
        break;
    }

    const stateEvent: ExperimentStateEvent = {
      experimentId: this.experimentId,
      event,
      from: this.#state,
      to: transition.target,
      ...(reason === undefined ? {} : { reason }),
      ...(planHash === undefined ? {} : { planHash }),
      ...(gates === undefined ? {} : { gates }),
      ...(authorizationRef === undefined ? {} : { authorizationRef }),
      ...(result === undefined ? {} : { result }),
      ...(evidence === undefined ? {} : { evidence }),
    };
    this.#events.push(stateEvent);
    this.#state = transition.target;
    return stateEvent;
  }
}

export function findExperimentTransition(
  state: string,
  event: string
): ExperimentTransition | undefined {
  return EXP_TRANSITION_MATRIX.find((entry) => entry.state === state && entry.event === event);
}

export function assertExperimentHypothesisBinding(
  experiment: ResearchRecord,
  hypothesis: ResearchRecord
): HypothesisState {
  if (experiment.type !== 'EXP') {
    throw new ExperimentFsmError('invalid_experiment_record', `record '${experiment.uuid}' is not EXP`);
  }
  if (hypothesis.type !== 'HYP') {
    throw new ExperimentFsmError('invalid_hypothesis_binding', `record '${hypothesis.uuid}' is not HYP`);
  }
  if (normalizeUuid(experiment.properties.HYP ?? '') !== normalizeUuid(hypothesis.uuid)) {
    throw new ExperimentFsmError(
      'invalid_hypothesis_binding',
      `EXP '${experiment.uuid}' binds HYP '${experiment.properties.HYP}', not '${hypothesis.uuid}'`
    );
  }
  const state = hypothesis.properties.STATE;
  if (state === undefined || !HYP_STATE_SET.has(state)) {
    throw new ExperimentFsmError(
      'invalid_hypothesis_binding',
      `HYP '${hypothesis.uuid}' has missing or unknown STATE '${state ?? ''}'`
    );
  }
  return state as HypothesisState;
}

export function requireJudgingEligibility(experiment: ResearchRecord): void {
  if (experiment.type !== 'EXP') {
    throw new ExperimentFsmError('review_invalid', `record '${experiment.uuid}' is not an EXP`);
  }
  const state = experiment.properties.STATE;
  if (state === 'archived') {
    throw new ExperimentFsmError(
      'judging_ineligible',
      `EXP '${experiment.uuid}' is archived and cannot serve as judging evidence`
    );
  }
  if (state !== 'completed') {
    throw new ExperimentFsmError(
      'judging_ineligible',
      `EXP '${experiment.uuid}' is '${state ?? 'unset'}', expected completed`
    );
  }
  if (!isUuid(experiment.properties.HYP ?? '')) {
    throw new ExperimentFsmError('invalid_experiment_record', `EXP '${experiment.uuid}' requires a HYP UUID`);
  }
}

export interface AnomalyReviewInput {
  readonly anomaly: ResearchRecord;
  readonly judgments: readonly ResearchRecord[];
}

export type AnomalyReviewVerdict = 'review_confirmed' | 'review_rejected';

export interface AnomalyReviewResult {
  readonly anomalyId: string;
  readonly verdict: AnomalyReviewVerdict;
  readonly judgmentId: string;
}

export function resolveAnomalyReview(input: AnomalyReviewInput): AnomalyReviewResult {
  const anomaly = input.anomaly;
  if (anomaly.type !== 'OBS' || anomaly.properties.ATTR !== 'anomaly') {
    throw new ExperimentFsmError('review_invalid', `record '${anomaly.uuid}' is not an anomaly OBS`);
  }
  const reviews = input.judgments.filter(
    (record) =>
      record.type === 'JUDGMENT' &&
      record.properties.REVIEW_OF !== undefined &&
      normalizeUuid(record.properties.REVIEW_OF) === normalizeUuid(anomaly.uuid)
  );
  if (reviews.length === 0) {
    throw new ExperimentFsmError('review_missing', `anomaly OBS '${anomaly.uuid}' requires a REVIEW_OF JUDGMENT`);
  }
  const judgment =
    reviews.find((record) => record.properties.VERDICT === 'review_confirmed') ?? reviews[0];
  const judgeKind = judgment.properties.JUDGE_KIND;
  const judgeId = judgment.properties.JUDGE_ID;
  const anomalyAuthor = anomaly.properties.AUTHOR_ID;
  const verdict = judgment.properties.VERDICT;
  if (
    (judgeKind !== 'ai' && judgeKind !== 'human' && judgeKind !== 'program') ||
    judgeId === undefined ||
    judgeId === '' ||
    judgment.properties.AUTHOR_ID !== undefined
  ) {
    throw new ExperimentFsmError('review_invalid', `JUDGMENT '${judgment.uuid}' has an invalid judge attribution`);
  }
  if (anomalyAuthor === undefined || anomalyAuthor === '' || judgeId === anomalyAuthor) {
    throw new ExperimentFsmError(
      'review_not_independent',
      `JUDGMENT '${judgment.uuid}' is not independent from anomaly OBS '${anomaly.uuid}'`
    );
  }
  if (verdict !== 'review_confirmed' && verdict !== 'review_rejected') {
    throw new ExperimentFsmError(
      'review_invalid',
      `JUDGMENT '${judgment.uuid}' must use review_confirmed or review_rejected`
    );
  }
  if (verdict === 'review_confirmed' && (judgment.properties.EVIDENCE ?? '').trim() === '') {
    throw new ExperimentFsmError(
      'review_invalid',
      `review_confirmed JUDGMENT '${judgment.uuid}' requires :EVIDENCE:`
    );
  }
  return { anomalyId: anomaly.uuid, verdict, judgmentId: judgment.uuid };
}

export function validateExperimentEventHistory(
  experiment: ResearchRecord,
  events: readonly ReasoningEvent[]
): void {
  requireExperimentRecord(experiment);
  const experimentId = normalizeUuid(experiment.uuid);
  const relevant = events
    .filter((entry) => normalizeUuid(entry.entityId) === experimentId)
    .sort((a, b) => a.revision - b.revision);

  if (relevant.length === 0) {
    throw new ExperimentFsmError(
      'invalid_event_history',
      `EXP '${experiment.uuid}' requires an event history starting with create_experiment -> planned`
    );
  }
  const first = relevant[0];
  if (first.event !== 'create_experiment' || first.state !== 'planned') {
    throw new ExperimentFsmError(
      'invalid_event_history',
      `EXP '${experiment.uuid}' must start with create_experiment -> planned, got ${first.event} -> ${first.state ?? 'unset'}`
    );
  }
  let current: ExperimentState = 'planned';
  for (const entry of relevant.slice(1)) {
    const transition = findExperimentTransition(current, entry.event);
    if (transition === undefined || (entry.state !== undefined && entry.state !== transition.target)) {
      throw new ExperimentFsmError(
        'invalid_event_history',
        `EXP '${experiment.uuid}' event '${entry.event}' at revision ${entry.revision} does not follow the authoritative matrix from '${current}'`
      );
    }
    current = transition.target;
  }
  if (current !== experiment.properties.STATE) {
    throw new ExperimentFsmError(
      'invalid_event_history',
      `EXP '${experiment.uuid}' event history ends at '${current}' but :STATE: is '${experiment.properties.STATE}'`
    );
  }
}

export function verifyAuthoritativeExperimentFsm(
  repoRoot: string,
  candidatePath?: string
): AuthoritativeFsmVerification {
  return verifyAuthoritativeResearchFsm(
    repoRoot,
    {
      expectedRelativePath: AUTHORITATIVE_EXP_FSM_PATH,
      prefix: 'EXP',
      initialState: 'planned',
      initialEvent: 'create_experiment',
      states: EXP_STATES,
      terminalStates: EXP_TERMINAL_STATES,
      transitions: EXP_TRANSITION_MATRIX,
    },
    candidatePath,
    (detail) => {
      throw new ExperimentFsmError('fsm_authority_mismatch', detail);
    }
  );
}
