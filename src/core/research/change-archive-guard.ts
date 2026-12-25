import { createHash } from 'node:crypto';

import {
  validateChangePlanMode,
  type ChangePlanMode,
  type ChangePlanModeInput,
} from './change-workflow.js';
import type {
  ResearchOrgDocument,
  ResearchRecord,
} from './org-entity-model.js';
import {
  validateReasoningGraph,
  type ReasoningEvent,
  type ReasoningGraphResult,
} from './reasoning-records.js';

export const RESEARCH_ARCHIVE_CHECKS = [
  'plan_mode',
  'graph',
  'research_closure',
  'spec_closure',
  'baseline',
  'lock',
] as const;

export const RESEARCH_ARCHIVE_STEPS = [
  ...RESEARCH_ARCHIVE_CHECKS,
  'publish_generation',
  'move_change',
  'finalize',
] as const;

export type ResearchArchiveCheck = (typeof RESEARCH_ARCHIVE_CHECKS)[number];
export type ResearchArchiveStep = (typeof RESEARCH_ARCHIVE_STEPS)[number];
export type ResearchArchiveRecoveryStep =
  | ResearchArchiveStep
  | 'complete'
  | 'resolve_diagnostics';

export type ResearchArchiveBaselineCategory = 'domain' | 'reasoning' | 'spec' | 'fsm';

export interface ResearchArchiveBaselineFile {
  readonly category: ResearchArchiveBaselineCategory;
  readonly path: string;
  readonly content: string;
}

export interface ResearchArchiveBaseline {
  readonly root: string;
  readonly files: readonly ResearchArchiveBaselineFile[];
}

export type ResearchArchiveLockOwner = 'current' | 'live' | 'exited' | 'unknown';

export interface ResearchArchiveLock {
  readonly held: boolean;
  readonly owner: ResearchArchiveLockOwner;
  readonly operator_confirmed_reclaim: boolean;
  readonly baseline_hash?: string;
}

export interface ResearchSpecClosureInput {
  readonly missing: readonly string[];
}

export interface ResearchArchiveReadinessInput {
  readonly plan_mode: ChangePlanModeInput;
  readonly documents: readonly ResearchOrgDocument[];
  readonly events?: readonly ReasoningEvent[];
  readonly publication_roots: readonly string[];
  readonly spec_closure?: ResearchSpecClosureInput;
  readonly baseline: ResearchArchiveBaseline;
  readonly expected_baseline_hash: string;
  readonly lock: ResearchArchiveLock;
}

export type ResearchArchiveDiagnosticCode =
  | 'research_archive_plan_mode_invalid'
  | 'research_archive_graph_invalid'
  | 'research_archive_closure_open'
  | 'research_archive_negative_invalid'
  | 'research_archive_spec_closure_open'
  | 'research_archive_baseline_invalid'
  | 'research_archive_baseline_changed'
  | 'research_archive_lock_unavailable'
  | 'research_archive_lock_owner_live'
  | 'research_archive_lock_state_unknown'
  | 'research_archive_lock_baseline_mismatch'
  | 'research_archive_recovery_journal_invalid'
  | 'research_archive_recovery_input_changed'
  | 'research_archive_recovery_target_conflict';

export interface ResearchArchiveDiagnostic {
  readonly code: ResearchArchiveDiagnosticCode;
  readonly entity_uuid?: string;
  readonly missing?: string;
  readonly next: string;
}

export interface ResearchArchiveReadinessResult {
  readonly valid: boolean;
  readonly mode?: ChangePlanMode;
  readonly research_applicable: boolean;
  readonly publication_permitted: boolean;
  readonly baseline_hash: string;
  readonly closure_roots: readonly string[];
  readonly closure_entities: readonly string[];
  readonly passed_checks: readonly ResearchArchiveCheck[];
  readonly diagnostics: readonly ResearchArchiveDiagnostic[];
}

export interface ResearchArchiveJournalTargets {
  readonly change_dir: string;
  readonly archive_dir: string;
  readonly generation_dir: string;
}

export interface ResearchArchiveJournal {
  readonly attempt_id: string;
  readonly baseline_hash: string;
  readonly change_hash: string;
  readonly completed_steps: readonly ResearchArchiveStep[];
  readonly targets: ResearchArchiveJournalTargets;
  readonly next_step: ResearchArchiveStep;
}

export interface ResearchArchiveRecoveryState {
  readonly change_dir_exists: boolean;
  readonly change_hash?: string;
  readonly archive_dir_exists: boolean;
  readonly archive_hash?: string;
  readonly generation_dir_exists: boolean;
  readonly generation_baseline_hash?: string;
}

export interface ResearchArchiveRecoveryInput {
  readonly journal: ResearchArchiveJournal;
  readonly baseline: ResearchArchiveBaseline;
  readonly lock: ResearchArchiveLock;
  readonly state: ResearchArchiveRecoveryState;
}

export interface ResearchArchiveRecoveryResult {
  readonly valid: boolean;
  readonly baseline_hash: string;
  readonly reused_steps: readonly ResearchArchiveStep[];
  readonly remaining_steps: readonly ResearchArchiveRecoveryStep[];
  readonly next_step: ResearchArchiveRecoveryStep;
  readonly diagnostics: readonly ResearchArchiveDiagnostic[];
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SHA256_REGEX = /^[0-9a-f]{64}$/u;
const HYP_TERMINAL_STATES: ReadonlySet<string> = new Set(['confirmed', 'refuted', 'inconclusive']);
const ANSWER_VERDICTS: ReadonlyMap<string, string> = new Map([
  ['accepted', 'support'],
  ['partial', 'support'],
  ['inconclusive', 'inconclusive'],
]);

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function baselineProblems(baseline: ResearchArchiveBaseline): string[] {
  const problems: string[] = [];
  if (baseline.root.trim() === '') problems.push('baseline root is required');
  const seenPaths = new Set<string>();
  for (const file of baseline.files) {
    if (file.path.trim() === '') {
      problems.push('baseline file path is required');
      continue;
    }
    if (seenPaths.has(file.path)) problems.push(`duplicate baseline path ${file.path}`);
    seenPaths.add(file.path);
  }
  if (problems.length === 0 && baseline.files.length === 0) problems.push('baseline files are required');
  return problems;
}

export function computeResearchArchiveBaselineHash(baseline: ResearchArchiveBaseline): string {
  const problems = baselineProblems(baseline);
  if (problems.length > 0) {
    throw new Error(`invalid research archive baseline: ${problems.join('; ')}`);
  }
  const entries = [...baseline.files]
    .sort((left, right) => comparePaths(left.path, right.path))
    .map((file) => [file.category, file.path, sha256(file.content)] as const);
  return sha256(JSON.stringify([baseline.root, entries]));
}

function diagnostic(
  code: ResearchArchiveDiagnosticCode,
  next: string,
  details: { entityUuid?: string; missing?: string } = {}
): ResearchArchiveDiagnostic {
  return {
    code,
    ...(details.entityUuid === undefined ? {} : { entity_uuid: normalizeUuid(details.entityUuid) }),
    ...(details.missing === undefined ? {} : { missing: details.missing }),
    next,
  };
}

function lockDiagnostics(
  lock: ResearchArchiveLock,
  baselineHash: string
): ResearchArchiveDiagnostic[] {
  if (!lock.held) {
    return [diagnostic(
      'research_archive_lock_unavailable',
      'acquire the archive lock before re-reading the baseline',
    )];
  }
  if (lock.owner === 'live') {
    return [diagnostic(
      'research_archive_lock_owner_live',
      'wait for the lock owner to exit without taking the lock',
    )];
  }
  if (lock.owner === 'unknown' && !lock.operator_confirmed_reclaim) {
    return [diagnostic(
      'research_archive_lock_state_unknown',
      'confirm the lock owner exited or obtain operator confirmation before reclaiming',
    )];
  }
  if (lock.baseline_hash !== baselineHash) {
    return [diagnostic(
      'research_archive_lock_baseline_mismatch',
      'recreate the archive attempt from the baseline read under the current lock',
      { missing: lock.baseline_hash === undefined ? 'locked baseline hash' : lock.baseline_hash },
    )];
  }
  return [];
}

function singleReferenceIds(record: ResearchRecord): string[] {
  const keys =
    record.type === 'CONC'
      ? ['HYP', 'ANSWER_FOR']
      : record.type === 'HYP'
        ? ['QUESTION']
        : record.type === 'EXP'
          ? ['HYP']
          : record.type === 'OBS'
            ? ['EXP']
            : [];
  return keys
    .map((key) => record.properties[key] ?? '')
    .filter((value) => UUID_REGEX.test(value))
    .map(normalizeUuid);
}

function canonicalEntityLookup(graph: ReasoningGraphResult): (value: string) => string | undefined {
  const canonicalByLower = new Map(
    [...graph.entities.keys()].map((entityId) => [normalizeUuid(entityId), entityId])
  );
  return (value: string) => canonicalByLower.get(normalizeUuid(value));
}

function collectClosure(graph: ReasoningGraphResult, roots: readonly string[]): Set<string> {
  const canonicalEntityId = canonicalEntityLookup(graph);
  const neighbors = new Map<string, string[]>();
  const append = (from: string, to: string): void => {
    neighbors.set(from, [...(neighbors.get(from) ?? []), to]);
  };
  for (const relation of graph.relations) {
    const from = canonicalEntityId(relation.from);
    const to = canonicalEntityId(relation.to);
    if (from === undefined || to === undefined) continue;
    if (relation.kind === 'REFUTES') {
      append(to, from);
    } else {
      append(from, to);
    }
  }
  for (const record of graph.entities.values()) {
    const from = canonicalEntityId(record.uuid);
    if (from === undefined) continue;
    for (const to of singleReferenceIds(record).map((value) => canonicalEntityId(value))) {
      if (to !== undefined) append(from, to);
    }
  }

  const visited = new Set(
    roots
      .map((root) => canonicalEntityId(root))
      .filter((entityId): entityId is string => entityId !== undefined)
  );
  const queue = [...visited];
  while (queue.length > 0) {
    const entityId = queue.shift()!;
    const nextIds = neighbors.get(entityId) ?? [];
    for (const nextId of nextIds) {
      const canonical = canonicalEntityId(nextId);
      if (canonical === undefined || visited.has(canonical)) continue;
      visited.add(canonical);
      queue.push(canonical);
    }
  }
  return visited;
}

function propertyList(record: ResearchRecord, key: string): string[] {
  return (record.properties[key] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .map(normalizeUuid);
}

function independentJudgment(
  graph: ReasoningGraphResult,
  target: ResearchRecord,
  verdict: string,
  evidenceId?: string
): boolean {
  const canonicalEntityId = canonicalEntityLookup(graph);
  const targetAuthor = target.properties.AUTHOR_ID;
  const evidenceAuthor = evidenceId === undefined
    ? undefined
    : graph.entities.get(canonicalEntityId(evidenceId) ?? normalizeUuid(evidenceId))?.properties.AUTHOR_ID;
  return [...graph.entities.values()].some((record) => {
    if (record.type !== 'JUDGMENT') return false;
    if (record.properties.REVIEW_OF !== undefined) return false;
    const targetId = record.properties.TARGET;
    if (targetId === undefined || canonicalEntityId(targetId) !== canonicalEntityId(target.uuid)) {
      return false;
    }
    if (record.properties.VERDICT !== verdict) return false;
    const judgeId = record.properties.JUDGE_ID;
    if (judgeId === undefined || judgeId === '' || judgeId === targetAuthor || judgeId === evidenceAuthor) {
      return false;
    }
    if (evidenceId === undefined) return true;
    return propertyList(record, 'EVIDENCE').includes(normalizeUuid(evidenceId));
  });
}

function closureDiagnostics(
  graph: ReasoningGraphResult,
  roots: readonly string[],
  visited: ReadonlySet<string>
): ResearchArchiveDiagnostic[] {
  const canonicalEntityId = canonicalEntityLookup(graph);
  const diagnostics: ResearchArchiveDiagnostic[] = [];
  for (const root of roots) {
    const record = graph.entities.get(canonicalEntityId(root) ?? normalizeUuid(root));
    if (record === undefined || record.type !== 'CONC') {
      diagnostics.push(diagnostic(
        'research_archive_closure_open',
        'declare publication roots as CONC or Answer records',
        { entityUuid: root, missing: 'CONC or Answer root' },
      ));
    }
  }

  for (const entityId of visited) {
    const record = graph.entities.get(canonicalEntityId(entityId) ?? entityId);
    if (record === undefined) continue;
    const status = graph.derivedStatuses.get(canonicalEntityId(entityId) ?? entityId);
    if (status?.status !== 'valid') {
      diagnostics.push(diagnostic(
        'research_archive_closure_open',
        'resolve the closure entity status without rewriting immutable records',
        {
          entityUuid: entityId,
          missing: status?.status ?? 'derived status',
        },
      ));
      continue;
    }

    if (record.type === 'EXP' && record.properties.STATE !== 'completed') {
      diagnostics.push(diagnostic(
        'research_archive_closure_open',
        'bind closure experiments to completed non-archived runs',
        { entityUuid: entityId, missing: `EXP state ${record.properties.STATE ?? ''}` },
      ));
    }

    if (record.type === 'HYP') {
      const state = record.properties.STATE ?? '';
      if (!HYP_TERMINAL_STATES.has(state)) {
        diagnostics.push(diagnostic(
          'research_archive_closure_open',
          'settle the closure hypothesis before publishing a conclusion',
          { entityUuid: entityId, missing: `HYP state ${state}` },
        ));
        continue;
      }
      const completedExperiments = graph.relations
        .filter((relation) =>
          relation.kind === 'BY' &&
          canonicalEntityId(relation.from) === canonicalEntityId(record.uuid)
        )
        .map((relation) => graph.entities.get(canonicalEntityId(relation.to) ?? normalizeUuid(relation.to)))
        .filter((candidate): candidate is ResearchRecord =>
          candidate !== undefined &&
          candidate.type === 'EXP' &&
          candidate.properties.STATE === 'completed'
        );
      const [experiment] = completedExperiments;
      if (experiment === undefined) {
        diagnostics.push(diagnostic(
          'research_archive_negative_invalid',
          'retain a completed non-archived experiment for the settled hypothesis',
          { entityUuid: entityId, missing: 'completed non-archived EXP' },
        ));
        continue;
      }
      if (state === 'confirmed' || state === 'refuted') {
        const verdict = state === 'confirmed' ? 'support' : 'refute';
        if (!independentJudgment(graph, record, verdict, experiment.uuid)) {
          diagnostics.push(diagnostic(
            'research_archive_negative_invalid',
            'bind an independent judgment with the matching verdict and evidence',
            { entityUuid: entityId, missing: `independent ${verdict} JUDGMENT` },
          ));
        }
      }
      if (
        state === 'confirmed' &&
        graph.relations.some((relation) =>
          relation.kind === 'REFUTES' &&
          canonicalEntityId(relation.to) === canonicalEntityId(record.uuid)
        )
      ) {
        diagnostics.push(diagnostic(
          'research_archive_negative_invalid',
          'reconcile the refutation before publishing a confirmed hypothesis',
          { entityUuid: entityId, missing: 'refutation against confirmed HYP' },
        ));
      }
    }

    if (record.type === 'CONC' && record.properties.ANSWER_FOR !== undefined) {
      const answerKind = record.properties.ANSWER_KIND ?? '';
      const requiredVerdict = ANSWER_VERDICTS.get(answerKind);
      if (requiredVerdict === undefined) {
        diagnostics.push(diagnostic(
          'research_archive_closure_open',
          'declare ANSWER_KIND as accepted, partial, or inconclusive',
          { entityUuid: entityId, missing: 'ANSWER_KIND' },
        ));
        continue;
      }
      if (!independentJudgment(graph, record, requiredVerdict)) {
        diagnostics.push(diagnostic(
          'research_archive_negative_invalid',
          'bind the Answer to its independent judgment verdict',
          { entityUuid: entityId, missing: `independent ${requiredVerdict} JUDGMENT` },
        ));
      }
    }
  }
  return diagnostics;
}

function uniqueDiagnostics(
  diagnostics: readonly ResearchArchiveDiagnostic[]
): ResearchArchiveDiagnostic[] {
  return diagnostics.filter((entry, index) =>
    diagnostics.findIndex((candidate) =>
      candidate.code === entry.code &&
      candidate.entity_uuid === entry.entity_uuid &&
      candidate.missing === entry.missing
    ) === index
  );
}

export function checkResearchArchiveReadiness(
  input: ResearchArchiveReadinessInput
): ResearchArchiveReadinessResult {
  const plan = validateChangePlanMode(input.plan_mode);
  const diagnostics: ResearchArchiveDiagnostic[] = plan.diagnostics.map((entry) =>
    diagnostic(
      'research_archive_plan_mode_invalid',
      entry.next,
      { missing: entry.missing ?? entry.code },
    )
  );
  const researchApplicable = plan.mode === 'research' || plan.mode === 'mixed';
  const roots = input.publication_roots.map(normalizeUuid);
  const passedChecks: ResearchArchiveCheck[] = [];
  let closureEntities: string[] = [];
  const baselineHash = baselineProblems(input.baseline).length === 0
    ? computeResearchArchiveBaselineHash(input.baseline)
    : '';

  if (!plan.valid) {
    return {
      valid: false,
      ...(plan.mode === undefined ? {} : { mode: plan.mode }),
      research_applicable: researchApplicable,
      publication_permitted: false,
      baseline_hash: baselineHash,
      closure_roots: roots,
      closure_entities: [],
      passed_checks: [],
      diagnostics: uniqueDiagnostics(diagnostics),
    };
  }
  passedChecks.push('plan_mode');
  if (!researchApplicable) {
    return {
      valid: true,
      ...(plan.mode === undefined ? {} : { mode: plan.mode }),
      research_applicable: false,
      publication_permitted: false,
      baseline_hash: baselineHash,
      closure_roots: roots,
      closure_entities: [],
      passed_checks: passedChecks,
      diagnostics: [],
    };
  }

  const baselineIssues = baselineProblems(input.baseline);
  if (baselineIssues.length > 0) {
    diagnostics.push(diagnostic(
      'research_archive_baseline_invalid',
      'provide one sorted-able baseline entry per path',
      { missing: baselineIssues.join('; ') },
    ));
  } else if (input.expected_baseline_hash !== baselineHash) {
    diagnostics.push(diagnostic(
      'research_archive_baseline_changed',
      'rerun closure validation against the latest locked baseline',
      { missing: input.expected_baseline_hash },
    ));
  } else {
    passedChecks.push('baseline');
  }

  const graph = validateReasoningGraph(input.documents, input.events ?? []);
  if (!graph.valid) {
    diagnostics.push(diagnostic(
      'research_archive_graph_invalid',
      'fix every graph diagnostic before retrying the archive',
      { missing: [...new Set(graph.diagnostics.map((entry) => entry.code))].join(', ') },
    ));
  } else {
    passedChecks.push('graph');
  }

  if (roots.length === 0) {
    diagnostics.push(diagnostic(
      'research_archive_closure_open',
      'declare at least one published CONC or Answer closure root',
      { missing: 'publication root' },
    ));
  } else if (graph.valid) {
    const visited = collectClosure(graph, roots);
    closureEntities = [...visited].sort(comparePaths);
    const closureIssues = closureDiagnostics(graph, roots, visited);
    diagnostics.push(...closureIssues);
    if (closureIssues.length === 0) passedChecks.push('research_closure');
  }

  if (plan.mode === 'mixed') {
    const missing = input.spec_closure?.missing ?? ['spec closure result'];
    if (missing.length > 0) {
      diagnostics.push(diagnostic(
        'research_archive_spec_closure_open',
        'close the specification delta independently before publishing the generation',
        { missing: missing.join(', ') },
      ));
    } else {
      passedChecks.push('spec_closure');
    }
  }

  const lockIssues = baselineIssues.length === 0
    ? lockDiagnostics(input.lock, baselineHash)
    : [];
  diagnostics.push(...lockIssues);
  if (lockIssues.length === 0 && baselineIssues.length === 0) passedChecks.push('lock');

  const finalDiagnostics = uniqueDiagnostics(diagnostics);
  return {
    valid: finalDiagnostics.length === 0,
    mode: plan.mode,
    research_applicable: true,
    publication_permitted: finalDiagnostics.length === 0,
    baseline_hash: baselineHash,
    closure_roots: roots,
    closure_entities: closureEntities,
    passed_checks: passedChecks,
    diagnostics: finalDiagnostics,
  };
}

function journalProblems(journal: ResearchArchiveJournal): string[] {
  const problems: string[] = [];
  if (journal.attempt_id.trim() === '') problems.push('attempt_id is required');
  if (!SHA256_REGEX.test(journal.baseline_hash)) problems.push('baseline_hash must be lowercase SHA-256');
  if (!SHA256_REGEX.test(journal.change_hash)) problems.push('change_hash must be lowercase SHA-256');
  const seenSteps = new Set<string>();
  let previousStepIndex = -1;
  for (const step of journal.completed_steps) {
    if (!RESEARCH_ARCHIVE_STEPS.includes(step)) problems.push(`unknown completed step ${step}`);
    if (seenSteps.has(step)) problems.push(`duplicate completed step ${step}`);
    seenSteps.add(step);
    const stepIndex = RESEARCH_ARCHIVE_STEPS.indexOf(step);
    if (stepIndex <= previousStepIndex) {
      problems.push(`completed step ${step} is out of order`);
    }
    previousStepIndex = Math.max(previousStepIndex, stepIndex);
  }
  const nextStepIndex = RESEARCH_ARCHIVE_STEPS.indexOf(journal.next_step);
  if (nextStepIndex < 0) {
    problems.push(`unknown next step ${journal.next_step}`);
  } else {
    const expectedIndex = previousStepIndex + 1;
    if (nextStepIndex !== expectedIndex) {
      const expected = RESEARCH_ARCHIVE_STEPS[expectedIndex] ?? 'complete';
      problems.push(`next step ${journal.next_step} must follow ${expected}`);
    }
  }
  for (const [name, target] of Object.entries(journal.targets)) {
    if (target.trim() === '') problems.push(`${name} target is required`);
  }
  return problems;
}

function recoveryStateDiagnostics(
  journal: ResearchArchiveJournal,
  state: ResearchArchiveRecoveryState
): { diagnostics: ResearchArchiveDiagnostic[]; publishComplete: boolean; moveComplete: boolean; finalizeComplete: boolean } {
  const diagnostics: ResearchArchiveDiagnostic[] = [];
  const completed = new Set<string>(journal.completed_steps);
  for (const prerequisite of ['plan_mode', 'graph', 'research_closure', 'baseline', 'lock'] as const) {
    if (!completed.has(prerequisite)) {
      diagnostics.push(diagnostic(
        'research_archive_recovery_journal_invalid',
        `record ${prerequisite} before advancing archive generation, move, or finalization`,
        { missing: prerequisite },
      ));
    }
  }
  if (!completed.has('publish_generation')) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_journal_invalid',
      'record generation publication before advancing move_change or finalize',
      { missing: 'publish_generation' },
    ));
  }
  if (state.change_dir_exists && state.archive_dir_exists) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_target_conflict',
      'inspect both change and archive targets without deleting or overwriting either',
      { missing: journal.targets.archive_dir },
    ));
  } else if (!state.change_dir_exists && !state.archive_dir_exists) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_target_conflict',
      'restore the missing change or archive target before resuming',
      { missing: journal.targets.change_dir },
    ));
  } else if (state.change_dir_exists && state.change_hash !== journal.change_hash) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_input_changed',
      'rerun every archive check against the changed change directory',
      { missing: journal.targets.change_dir },
    ));
  } else if (!state.change_dir_exists && state.archive_hash !== journal.change_hash) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_input_changed',
      'inspect the archived copy before reusing the journal',
      { missing: journal.targets.archive_dir },
    ));
  }

  const publishComplete = state.generation_dir_exists;
  if (publishComplete && state.generation_baseline_hash !== journal.baseline_hash) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_target_conflict',
      'replace only through a new attempt after inspecting the mismatched generation',
      { missing: journal.targets.generation_dir },
    ));
  }
  if (!publishComplete && completed.has('publish_generation')) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_target_conflict',
      'restore the missing generation or start a new archive attempt',
      { missing: journal.targets.generation_dir },
    ));
  }

  const moveComplete = !state.change_dir_exists && state.archive_dir_exists;
  if (completed.has('move_change') && state.change_dir_exists) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_target_conflict',
      'inspect the source directory without repeating the archive move',
      { missing: journal.targets.change_dir },
    ));
  }

  const finalizeComplete = completed.has('finalize');
  if (finalizeComplete && !completed.has('move_change')) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_journal_invalid',
      'record the archive move before replaying finalization',
      { missing: 'move_change' },
    ));
  }
  return { diagnostics, publishComplete, moveComplete, finalizeComplete };
}

export function resumeResearchArchive(
  input: ResearchArchiveRecoveryInput
): ResearchArchiveRecoveryResult {
  const problems = journalProblems(input.journal);
  const baselineIssues = baselineProblems(input.baseline);
  const baselineHash = baselineIssues.length === 0
    ? computeResearchArchiveBaselineHash(input.baseline)
    : '';
  const diagnostics: ResearchArchiveDiagnostic[] = [];
  if (problems.length > 0) {
    diagnostics.push(diagnostic(
      'research_archive_recovery_journal_invalid',
      'repair the journal before resuming',
      { missing: problems.join('; ') },
    ));
  }
  if (baselineIssues.length > 0) {
    diagnostics.push(diagnostic(
      'research_archive_baseline_invalid',
      'provide one sorted-able baseline entry per path',
      { missing: baselineIssues.join('; ') },
    ));
  } else if (input.journal.baseline_hash !== baselineHash) {
    diagnostics.push(diagnostic(
      'research_archive_baseline_changed',
      'start a new attempt after revalidating the latest baseline',
      { missing: input.journal.baseline_hash },
    ));
  }

  const reusable = problems.length === 0 && baselineIssues.length === 0 && input.journal.baseline_hash === baselineHash;
  const lockIssues = reusable ? lockDiagnostics(input.lock, baselineHash) : [];
  diagnostics.push(...lockIssues);
  const stateResult = reusable && lockIssues.length === 0
    ? recoveryStateDiagnostics(input.journal, input.state)
    : { diagnostics: [], publishComplete: false, moveComplete: false, finalizeComplete: false };
  diagnostics.push(...stateResult.diagnostics);

  const finalDiagnostics = uniqueDiagnostics(diagnostics);
  if (finalDiagnostics.length > 0) {
    return {
      valid: false,
      baseline_hash: baselineHash,
      reused_steps: [],
      remaining_steps: [],
      next_step: 'resolve_diagnostics',
      diagnostics: finalDiagnostics,
    };
  }

  const completedSteps = [...input.journal.completed_steps];
  const remainingSteps: ResearchArchiveRecoveryStep[] = [];
  if (!stateResult.publishComplete) remainingSteps.push('publish_generation');
  if (!stateResult.moveComplete) remainingSteps.push('move_change');
  if (!stateResult.finalizeComplete) remainingSteps.push('finalize');
  return {
    valid: true,
    baseline_hash: baselineHash,
    reused_steps: completedSteps,
    remaining_steps: remainingSteps,
    next_step: remainingSteps[0] ?? 'complete',
    diagnostics: [],
  };
}
