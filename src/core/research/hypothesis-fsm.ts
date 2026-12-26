import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseStateMachineModel } from '../model/state-machine-parser.js';
import { parseResearchSource, type ResearchRecord } from './org-entity-model.js';
import type { ReasoningEvent } from './reasoning-records.js';

export const AUTHORITATIVE_HYP_FSM_PATH =
  'tspec/changes/research-hypothesis-experiment-fsm/fsms/hypothesis.mmd' as const;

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
export type HypothesisAuditEventName = HypothesisEventName | 'add_research';

export const HYP_TERMINAL_STATES = ['confirmed', 'refuted', 'inconclusive', 'deferred'] as const;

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
  | 'research_basis_locked'
  | 'acceptance_plan_missing'
  | 'acceptance_plan_rejected'
  | 'valid_experiment_missing'
  | 'independent_judgment_missing'
  | 'independent_judgment_invalid'
  | 'invalid_event_history'
  | 'fsm_authority_mismatch';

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
  readonly event: HypothesisAuditEventName;
  readonly from: HypothesisState;
  readonly to: HypothesisState;
  readonly reason?: string;
  readonly dependencyId?: string;
}

export interface AuthoritativeFsmSpec<S extends string, E extends string> {
  readonly expectedRelativePath: string;
  readonly prefix: 'HYP' | 'EXP';
  readonly initialState: S;
  readonly initialEvent: string;
  readonly states: readonly S[];
  readonly terminalStates: readonly S[];
  readonly transitions: readonly { readonly state: S; readonly event: E; readonly target: S }[];
}

export interface AuthoritativeFsmVerification {
  readonly canonicalPath: string;
  readonly resolvedPath: string;
  readonly slug: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HYP_STATE_SET: ReadonlySet<string> = new Set(HYP_STATES);
const RESEARCH_BASIS_TYPES: ReadonlySet<ResearchRecord['type']> = new Set([
  'DEF',
  'AXIOM',
  'OBS',
  'LEMMA',
]);
const OPTIONAL_SOURCE_BASIS_TYPES: ReadonlySet<ResearchRecord['type']> = new Set([
  'DEF',
  'AXIOM',
  'LEMMA',
]);
const JUDGE_KINDS: ReadonlySet<string> = new Set(['ai', 'human', 'program']);

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function isUuid(value: string): boolean {
  return UUID_REGEX.test(normalizeUuid(value));
}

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

function parseStrictUuidList(raw: string | undefined, label: string, ownerId: string): string[] {
  if (raw === undefined || raw.trim() === '') return [];
  const parts = raw.split(',').map((value) => value.trim());
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const part of parts) {
    if (part === '') {
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `${label} on '${ownerId}' contains an empty reference entry`
      );
    }
    if (!isUuid(part)) {
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `${label} on '${ownerId}' contains non-UUID reference '${part}'`
      );
    }
    const normalized = normalizeUuid(part);
    if (seen.has(normalized)) {
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `${label} on '${ownerId}' contains duplicate reference '${normalized}'`
      );
    }
    seen.add(normalized);
    ids.push(normalized);
  }
  return ids;
}

function checkBasisSource(record: ResearchRecord): boolean {
  if (!RESEARCH_BASIS_TYPES.has(record.type)) {
    throw new HypothesisFsmError(
      'research_basis_untraceable',
      `research basis '${record.uuid}' (${record.type}) must be DEF, AXIOM, OBS or LEMMA`
    );
  }
  const hasSource = Object.prototype.hasOwnProperty.call(record.properties, 'SOURCE');
  if (hasSource) {
    const rawSource = record.properties.SOURCE.trim();
    if (rawSource === '') {
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `research basis '${record.uuid}' has an empty :SOURCE: field`
      );
    }
    if (parseResearchSource(rawSource) === undefined) {
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `research basis '${record.uuid}' has an invalid :SOURCE: '${rawSource}'`
      );
    }
    return true;
  }
  if (!OPTIONAL_SOURCE_BASIS_TYPES.has(record.type)) {
    throw new HypothesisFsmError(
      'research_basis_untraceable',
      `OBS research basis '${record.uuid}' requires a parseable :SOURCE:`
    );
  }
  return false;
}

function hasTraceableSourceChain(
  record: ResearchRecord,
  basisById: ReadonlyMap<string, ResearchRecord>,
  visiting: Set<string>
): boolean {
  const id = normalizeUuid(record.uuid);
  if (visiting.has(id)) return false;
  if (checkBasisSource(record)) return true;
  if (record.type !== 'LEMMA') return false;

  const parentIds = parseStrictUuidList(record.properties.FROM, ':FROM:', record.uuid);
  if (parentIds.length === 0) return false;
  visiting.add(id);
  let traceable = false;
  for (const parentId of parentIds) {
    const parent = basisById.get(parentId);
    if (parent === undefined) {
      visiting.delete(id);
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `LEMMA '${record.uuid}' references missing :FROM: basis '${parentId}'`
      );
    }
    if (hasTraceableSourceChain(parent, basisById, visiting)) {
      traceable = true;
    }
  }
  visiting.delete(id);
  return traceable;
}

function requireReason(input: HypothesisTransitionInput, hypothesisId: string): string {
  const reason = input.reason?.trim();
  if (!reason) {
    throw new HypothesisFsmError('reason_missing', `HYP '${hypothesisId}' requires a transition reason`);
  }
  return reason;
}

function requireTraceableBasis(
  hypothesis: ResearchRecord,
  basis: readonly ResearchRecord[],
  fromIds: readonly string[]
): ResearchRecord {
  if (fromIds.length === 0) {
    throw new HypothesisFsmError(
      'research_basis_missing',
      `HYP '${hypothesis.uuid}' requires at least one :FROM: basis record (DEF, AXIOM, OBS or LEMMA); :ASSUMES: does not substitute for :FROM:`
    );
  }
  if (basis.length === 0) {
    throw new HypothesisFsmError(
      'research_basis_missing',
      `HYP '${hypothesis.uuid}' requires research basis records matching :FROM:`
    );
  }
  const basisById = new Map<string, ResearchRecord>();
  for (const record of basis) {
    if (!isUuid(record.uuid)) {
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `research basis record '${record.uuid}' does not have a valid UUID`
      );
    }
    basisById.set(normalizeUuid(record.uuid), record);
  }

  let firstDirectBasis: ResearchRecord | undefined;
  let hasAnchor = false;
  for (const refId of fromIds) {
    const record = basisById.get(refId);
    if (record === undefined) {
      throw new HypothesisFsmError(
        'research_basis_untraceable',
        `HYP '${hypothesis.uuid}' :FROM: reference '${refId}' does not resolve to a basis record`
      );
    }
    if (firstDirectBasis === undefined) firstDirectBasis = record;
    if (hasTraceableSourceChain(record, basisById, new Set())) {
      hasAnchor = true;
    }
  }
  if (!hasAnchor) {
    throw new HypothesisFsmError(
      'research_basis_untraceable',
      `HYP '${hypothesis.uuid}' requires at least one traceable source anchor reachable from :FROM:`
    );
  }
  return firstDirectBasis!;
}

function requireAcceptedPlan(
  plan: HypothesisAcceptancePlan | undefined,
  hypothesisId: string
): void {
  if (plan === undefined) {
    throw new HypothesisFsmError('acceptance_plan_missing', `HYP '${hypothesisId}' requires an acceptance plan`);
  }
  if (!plan.accepted || normalizeUuid(plan.hypothesisId) !== normalizeUuid(hypothesisId)) {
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
  const hypothesisId = normalizeUuid(hypothesis.uuid);
  const experiment = experiments.find(
    (record) =>
      record.type === 'EXP' &&
      normalizeUuid(record.properties.HYP ?? '') === hypothesisId &&
      record.properties.STATE === 'planned'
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
  const hypothesisId = normalizeUuid(hypothesis.uuid);
  const experiment = experiments.find(
    (record) =>
      record.type === 'EXP' &&
      normalizeUuid(record.properties.HYP ?? '') === hypothesisId &&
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
  const hypothesisId = normalizeUuid(hypothesis.uuid);
  const experimentId = normalizeUuid(experiment.uuid);
  const matchingJudgment = judgments.find(
    (record) =>
      record.type === 'JUDGMENT' &&
      normalizeUuid(record.properties.TARGET ?? '') === hypothesisId &&
      record.properties.EVIDENCE?.split(',').some(
        (evidenceId) => evidenceId.trim().toLowerCase() === experimentId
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
  event: HypothesisAuditEventName,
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
  readonly #basisIds: string[];
  readonly #basisInvalid: string | undefined;
  readonly #events: HypothesisStateEvent[] = [];

  constructor(hypothesis: ResearchRecord) {
    requireHypothesisRecord(hypothesis);
    this.#hypothesis = hypothesis;
    this.hypothesisId = hypothesis.uuid;
    this.#state = hypothesis.properties.STATE as HypothesisState;
    try {
      this.#basisIds = parseStrictUuidList(hypothesis.properties.FROM, ':FROM:', hypothesis.uuid);
      this.#basisInvalid = undefined;
    } catch (error) {
      if (error instanceof HypothesisFsmError) {
        this.#basisIds = [];
        this.#basisInvalid = error.message;
      } else {
        throw error;
      }
    }
  }

  get state(): HypothesisState {
    return this.#state;
  }

  get researchBasisIds(): readonly string[] {
    return [...this.#basisIds];
  }

  get events(): readonly HypothesisStateEvent[] {
    return this.#events;
  }

  addResearch(
    basisRecords: readonly ResearchRecord[],
    options: { readonly reason?: string } = {}
  ): HypothesisStateEvent {
    if (this.#state !== 'researching') {
      throw new HypothesisFsmError(
        'research_basis_locked',
        `HYP '${this.hypothesisId}' cannot modify research basis in state '${this.#state}'; basis additions are only allowed in researching`
      );
    }
    if (this.#basisInvalid !== undefined) {
      throw new HypothesisFsmError('research_basis_untraceable', this.#basisInvalid);
    }
    if (basisRecords.length === 0) {
      throw new HypothesisFsmError(
        'research_basis_missing',
        `HYP '${this.hypothesisId}' add_research requires at least one DEF, AXIOM, OBS or LEMMA record`
      );
    }
    const existing = new Set(this.#basisIds);
    const addedIds: string[] = [];
    for (const record of basisRecords) {
      if (!isUuid(record.uuid)) {
        throw new HypothesisFsmError(
          'research_basis_untraceable',
          `research basis record '${record.uuid}' does not have a valid UUID`
        );
      }
      checkBasisSource(record);
      const id = normalizeUuid(record.uuid);
      if (existing.has(id)) {
        throw new HypothesisFsmError(
          'research_basis_untraceable',
          `HYP '${this.hypothesisId}' already includes research basis '${id}'`
        );
      }
      existing.add(id);
      addedIds.push(id);
    }
    this.#basisIds.push(...addedIds);
    const stateEvent = createEvent(
      this.#hypothesis,
      'researching',
      'researching',
      'add_research',
      options.reason?.trim() || undefined,
      addedIds[0]
    );
    this.#events.push(stateEvent);
    return stateEvent;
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
        if (this.#basisInvalid !== undefined) {
          throw new HypothesisFsmError('research_basis_untraceable', this.#basisInvalid);
        }
        dependencyId = requireTraceableBasis(this.#hypothesis, input.researchBasis ?? [], this.#basisIds).uuid;
        break;
      case 'reopen_research':
        reason = requireReason(input, this.hypothesisId);
        break;
      case 'start_testing':
        if (this.#basisInvalid !== undefined) {
          throw new HypothesisFsmError('research_basis_untraceable', this.#basisInvalid);
        }
        requireAcceptedPlan(input.plan, this.hypothesisId);
        requireTraceableBasis(this.#hypothesis, input.researchBasis ?? [], this.#basisIds);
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

export function validateHypothesisEventHistory(
  hypothesis: ResearchRecord,
  events: readonly ReasoningEvent[]
): void {
  requireHypothesisRecord(hypothesis);
  const hypothesisId = normalizeUuid(hypothesis.uuid);
  const relevant = events
    .filter((entry) => normalizeUuid(entry.entityId) === hypothesisId)
    .sort((a, b) => a.revision - b.revision);

  if (relevant.length === 0) {
    throw new HypothesisFsmError(
      'invalid_event_history',
      `HYP '${hypothesis.uuid}' requires an event history starting with create_hypothesis -> researching`
    );
  }
  const first = relevant[0];
  if (first.event !== 'create_hypothesis' || first.state !== 'researching') {
    throw new HypothesisFsmError(
      'invalid_event_history',
      `HYP '${hypothesis.uuid}' must start with create_hypothesis -> researching, got ${first.event} -> ${first.state ?? 'unset'}`
    );
  }
  let current: HypothesisState = 'researching';
  for (const entry of relevant.slice(1)) {
    if (entry.event === 'add_research') {
      if (current !== 'researching' || (entry.state !== undefined && entry.state !== 'researching')) {
        throw new HypothesisFsmError(
          'invalid_event_history',
          `HYP '${hypothesis.uuid}' event 'add_research' at revision ${entry.revision} is only allowed in researching`
        );
      }
      continue;
    }
    const transition = findHypothesisTransition(current, entry.event);
    if (transition === undefined || (entry.state !== undefined && entry.state !== transition.target)) {
      throw new HypothesisFsmError(
        'invalid_event_history',
        `HYP '${hypothesis.uuid}' event '${entry.event}' at revision ${entry.revision} does not follow the authoritative matrix from '${current}'`
      );
    }
    current = transition.target;
  }
  if (current !== hypothesis.properties.STATE) {
    throw new HypothesisFsmError(
      'invalid_event_history',
      `HYP '${hypothesis.uuid}' event history ends at '${current}' but :STATE: is '${hypothesis.properties.STATE}'`
    );
  }
}

function stripFsmPrefix(nodeId: string, prefix: 'HYP' | 'EXP'): string {
  const token = `${prefix}_`;
  return nodeId.startsWith(token) ? nodeId.slice(token.length) : nodeId;
}

export function verifyAuthoritativeResearchFsm<S extends string, E extends string>(
  repoRoot: string,
  spec: AuthoritativeFsmSpec<S, E>,
  candidatePath: string | undefined,
  onError: (detail: string) => never
): AuthoritativeFsmVerification {
  const canonicalPath = spec.expectedRelativePath;
  const rawCandidate = candidatePath ?? canonicalPath;
  const normalizedCandidate = path.posix.normalize(rawCandidate.replaceAll('\\', '/'));
  if (path.isAbsolute(rawCandidate) || normalizedCandidate !== canonicalPath) {
    onError(
      `authoritative FSM path '${rawCandidate}' rejected; expected exact path '${canonicalPath}'`
    );
  }
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedPath = path.resolve(resolvedRoot, canonicalPath);
  if (!existsSync(resolvedPath)) {
    onError(`authoritative FSM file '${canonicalPath}' does not exist under '${resolvedRoot}'`);
  }
  const parsed = parseStateMachineModel(readFileSync(resolvedPath, 'utf8'), {
    filePath: canonicalPath,
  });
  const errors = parsed.issues.filter((issue) => issue.level === 'ERROR');
  if (errors.length > 0) {
    onError(
      `authoritative FSM '${canonicalPath}' failed parsing: ${errors.map((issue) => issue.message).join('; ')}`
    );
  }
  if (parsed.model.metadata.mode !== 'full' || parsed.model.metadata.lifecycle !== 'terminating') {
    onError(
      `authoritative FSM '${canonicalPath}' must declare mode=full and lifecycle=terminating`
    );
  }

  const expectedStates = new Set<string>(spec.states);
  const parsedStates = new Set(parsed.model.states.map((node) => stripFsmPrefix(node.id, spec.prefix)));
  if (
    parsedStates.size !== expectedStates.size ||
    [...expectedStates].some((state) => !parsedStates.has(state))
  ) {
    onError(
      `authoritative FSM '${canonicalPath}' states [${[...parsedStates].sort().join(', ')}] do not match [${[...expectedStates].sort().join(', ')}]`
    );
  }

  const initialEdges = parsed.model.transitions.filter((edge) => edge.from === '[*]');
  if (
    initialEdges.length !== 1 ||
    stripFsmPrefix(initialEdges[0].to, spec.prefix) !== spec.initialState ||
    initialEdges[0].event !== spec.initialEvent
  ) {
    onError(
      `authoritative FSM '${canonicalPath}' must have exactly one initial transition [*] --> ${spec.initialState} : ${spec.initialEvent}`
    );
  }

  const expectedTerminals = new Set<string>(spec.terminalStates);
  const terminalEdges = parsed.model.transitions.filter((edge) => edge.to === '[*]');
  const parsedTerminals = new Set(terminalEdges.map((edge) => stripFsmPrefix(edge.from, spec.prefix)));
  if (
    terminalEdges.length !== expectedTerminals.size ||
    parsedTerminals.size !== expectedTerminals.size ||
    [...expectedTerminals].some((state) => !parsedTerminals.has(state))
  ) {
    onError(
      `authoritative FSM '${canonicalPath}' terminal edges do not match [${[...expectedTerminals].sort().join(', ')}]`
    );
  }

  const expectedEdges = new Set(
    spec.transitions.map((entry) => `${entry.state}->${entry.event}->${entry.target}`)
  );
  const ordinaryEdges = parsed.model.transitions.filter((edge) => edge.from !== '[*]' && edge.to !== '[*]');
  const parsedEdges = new Set<string>();
  for (const edge of ordinaryEdges) {
    const from = stripFsmPrefix(edge.from, spec.prefix);
    const to = stripFsmPrefix(edge.to, spec.prefix);
    if (expectedTerminals.has(from)) {
      onError(
        `authoritative FSM '${canonicalPath}' terminal state '${from}' must not have ordinary outgoing transition '${edge.event ?? ''}'`
      );
    }
    parsedEdges.add(`${from}->${edge.event ?? ''}->${to}`);
  }
  if (
    ordinaryEdges.length !== expectedEdges.size ||
    parsedEdges.size !== expectedEdges.size ||
    [...expectedEdges].some((edge) => !parsedEdges.has(edge))
  ) {
    onError(
      `authoritative FSM '${canonicalPath}' transitions do not match the authoritative matrix`
    );
  }

  return { canonicalPath, resolvedPath, slug: parsed.model.metadata.slug };
}

export function verifyAuthoritativeHypothesisFsm(
  repoRoot: string,
  candidatePath?: string
): AuthoritativeFsmVerification {
  return verifyAuthoritativeResearchFsm(
    repoRoot,
    {
      expectedRelativePath: AUTHORITATIVE_HYP_FSM_PATH,
      prefix: 'HYP',
      initialState: 'researching',
      initialEvent: 'create_hypothesis',
      states: HYP_STATES,
      terminalStates: HYP_TERMINAL_STATES,
      transitions: HYP_TRANSITION_MATRIX,
    },
    candidatePath,
    (detail) => {
      throw new HypothesisFsmError('fsm_authority_mismatch', detail);
    }
  );
}
