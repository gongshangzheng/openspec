import type { PlanningHome } from './planning-home.js';

export interface PlanningHomeSummary {
  kind: 'repo';
  root: string;
  changesDir: string;
  defaultSchema: string;
}

export interface ActionContext {
  mode: 'repo-local';
  sourceOfTruth: 'repo';
  planningArtifacts: string[];
  linkedContext: Array<{ name: string }>;
  allowedEditRoots: string[];
  requiresAffectedAreaSelection: boolean;
  constraints: string[];
}

export interface ChangeStatusPolicyArtifact {
  id: string;
  status: 'done' | 'skipped' | 'ready' | 'blocked';
}

/**
 * A pending choice node read from a change's decisions.yaml. Only the fields
 * the next-step sentence needs; parsing and validation live in the decisions
 * store, so this stays a plain data contract.
 */
export interface PendingDecision {
  question: string;
  options: Array<{ slug: string; summary: string }>;
}

export interface ResearchReverificationBlocker {
  readonly roots: readonly string[];
  readonly reasons: readonly string[];
}

export interface ChangeNextStepsInput {
  changeName: string;
  artifactStatuses: ChangeStatusPolicyArtifact[];
  allArtifactsComplete: boolean;
  /** Selected store id; next-step commands must carry it. */
  storeId?: string;
  /** When a decision is pending it outranks every artifact and completion state. */
  pendingDecision?: PendingDecision;
  /** Active reverification/invalidated closure blocker on declared CONC/Answer roots. */
  researchBlocker?: ResearchReverificationBlocker;
}

export interface ActionContextInput {
  projectRoot: string;
  artifactIds: string[];
  /**
   * Set when the root is a store: the store holds the planning artifacts,
   * and `implementationRoot` is the project that declares it, if any.
   */
  store?: { id: string; implementationRoot?: string };
}

export function summarizePlanningHome(
  planningHome: PlanningHome | undefined
): PlanningHomeSummary | undefined {
  if (!planningHome) {
    return undefined;
  }

  return {
    kind: planningHome.kind,
    root: planningHome.root,
    changesDir: planningHome.changesDir,
    defaultSchema: planningHome.defaultSchema,
  };
}

export function buildActionContext(input: ActionContextInput): ActionContext {
  const scope = editScope(input);
  // Keys stay in the published contract order.
  return {
    mode: 'repo-local',
    sourceOfTruth: 'repo',
    planningArtifacts: input.artifactIds,
    linkedContext: [],
    allowedEditRoots: scope.allowedEditRoots,
    requiresAffectedAreaSelection: false,
    constraints: scope.constraints,
  };
}

/**
 * A store holds planning artifacts only. The CLI does not route tasks to
 * repos, so it names the declaring project on the current path as the edit
 * root and has the agent ask before going anywhere else (#2013).
 */
function editScope(input: ActionContextInput): Pick<ActionContext, 'allowedEditRoots' | 'constraints'> {
  if (!input.store) {
    return {
      allowedEditRoots: [input.projectRoot],
      constraints: ['Repo-local change artifacts and implementation edits are scoped to this project.'],
    };
  }

  const planning = `Change artifacts live in store '${input.store.id}' (${input.projectRoot}).`;
  const { implementationRoot } = input.store;
  if (implementationRoot) {
    return {
      allowedEditRoots: [implementationRoot, input.projectRoot],
      constraints: [
        `${planning} Implementation edits go in ${implementationRoot}, the project on the current path that declares this store; ask the user before editing any other repository.`,
      ],
    };
  }

  return {
    allowedEditRoots: [input.projectRoot],
    constraints: [
      `${planning} OpenSpec could not determine which repository implements this change; ask the user which repository to edit, and make implementation edits there.`,
    ],
  };
}

/**
 * The one next action for a change, in both the forms the CLI needs.
 *
 * `sentence` is what the JSON `nextSteps` contract publishes; `command` is the
 * bare command the text surface prints. Both are built here so the two
 * surfaces can never name a different next step.
 */
export interface ChangeNextStep {
  /** Ready-to-run command, including any `--store` flag. */
  command: string;
  /** Sentence form carried by the JSON `nextSteps` array. */
  sentence: string;
}

export function resolveNextStep(input: ChangeNextStepsInput): ChangeNextStep | undefined {
  const storeFlag = input.storeId ? ` --store ${input.storeId}` : '';
  if (input.pendingDecision) {
    return pendingDecisionStep(input.changeName, input.pendingDecision, storeFlag);
  }
  if (input.researchBlocker) {
    return researchBlockerStep(input.researchBlocker, storeFlag);
  }

  const readyArtifact = input.artifactStatuses.find((artifact) => artifact.status === 'ready');

  if (readyArtifact) {
    const command = `tspec instructions ${readyArtifact.id} --change "${input.changeName}"${storeFlag} --json`;
    return { command, sentence: `Run ${command} before writing that artifact.` };
  }

  if (input.allArtifactsComplete) {
    const command = `tspec instructions apply --change "${input.changeName}"${storeFlag} --json`;
    return {
      command,
      sentence: `All planning artifacts are complete. Run ${command} to inspect implementation progress.`,
    };
  }

  return undefined;
}

function researchBlockerStep(
  blocker: ResearchReverificationBlocker,
  storeFlag: string
): ChangeNextStep {
  const rootFlags = blocker.roots.map((root) => ` --closure-root ${root}`).join('');
  const command = `tspec research diagnostics --viewer "<viewer>"${rootFlags}${storeFlag} --json`;
  const summary = blocker.roots.length > 0 ? blocker.roots.join(', ') : 'declared closure';
  const reasonText = blocker.reasons.length > 0 ? ` (${blocker.reasons.join(', ')})` : '';
  return {
    command,
    sentence: `Research support chain requires reverification for ${summary}${reasonText}. Run ${command} to inspect the blocker before advancing.`,
  };
}

/**
 * The one sentence a suspended change may print. A pending choice node blocks
 * every other move, so the sentence names the question and the decision
 * commands and nothing else: no artifact to write, no task to advance.
 */
function pendingDecisionStep(
  changeName: string,
  pending: PendingDecision,
  storeFlag: string
): ChangeNextStep {
  const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
  const question = oneLine(pending.question);
  const decide = (slug: string) =>
    `tspec decide ${slug} --change "${changeName}"${storeFlag} --reason "<why>"`;
  if (pending.options.length === 0) {
    const command = `tspec decide --change "${changeName}"${storeFlag} --pending`;
    return {
      command,
      sentence: `A decision is pending: ${question} Run ${command} to inspect it.`,
    };
  }
  const options = pending.options.map(
    (option) => `${decide(option.slug)} — ${oneLine(option.summary)}`
  );
  return {
    command: decide(pending.options[0].slug),
    sentence: `A decision is pending: ${question} Answer it with one of: ${options.join('; ')}.`,
  };
}

export function buildNextSteps(input: ChangeNextStepsInput): string[] {
  const step = resolveNextStep(input);
  return step ? [step.sentence] : [];
}
