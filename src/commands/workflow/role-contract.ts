/**
 * Role Contract Cards
 *
 * A single static skill template serves every role; the CLI supplies the
 * role-scoped execution contract instead of shipping one skill per role.
 * Each card is 5 to 10 short lines so it can be appended to apply output and
 * to `task next --start` without re-inflating the prompt budget.
 */

export const WORKFLOW_ROLES = ['solo', 'planner', 'executor', 'verifier', 'tester'] as const;

export type WorkflowRole = (typeof WORKFLOW_ROLES)[number];

export const DEFAULT_WORKFLOW_ROLE: WorkflowRole = 'solo';

/**
 * The execution contract for each role, kept as individual lines so callers can
 * render them as bullets (text) or join them (JSON `roleContract`).
 */
export const ROLE_CONTRACTS: Readonly<Record<WorkflowRole, readonly string[]>> = {
  solo: [
    'Read the change context and the tasks file before touching code.',
    'Read and write the implementation yourself and keep changes inside the task scope.',
    'Run the checks and tests the acceptance criteria name, and fix what fails.',
    'Submit the finished task with tspec task submit <id> when the checks pass.',
    'A different recorder closes it with tspec task accept <id> --recorder <name>, or sends it back with tspec task reject <id> --reason "<why>" --recorder <name>.',
  ],
  planner: [
    'Own tasks.org: keep the task tree, dependencies, and optional :FILES: / :RESOURCES: / :DRIVER: hints accurate.',
    'Dispatch independent leaf tasks and keep the graph unlocked and in build order.',
    'Never edit the business files of a dispatched task; that worker owns them.',
    'Verify each worker report, then close the task yourself: tspec task accept <id> --recorder <name> or tspec task reject <id> --reason "<why>" --recorder <name>.',
    'Reopen with tspec task reopen <id> when a closed task needs rework.',
  ],
  executor: [
    'Implement only the assigned task and stay inside its :FILES: scope when one is declared.',
    'Do not edit tasks.org, reorder or split the task graph, or change states other than submitting your own task.',
    'Submit the finished task with tspec task submit <id> when the checks pass.',
    'Never run tspec task accept, reject, abort, reopen, or evidence; an independent acceptance role records the verdict.',
    'Run the checks and tests the acceptance criteria name before reporting.',
    'Report back in three parts: files changed, verification commands and results, remaining blockers or notes.',
  ],
  verifier: [
    'Read only: verify the implementation diff against the matching spec scenarios and each Acceptance Criteria.',
    'Treat Acceptance Criteria as how-to-prove pointers (commands, checks, spec scenario references), never as duplicated requirement prose.',
    'Run the checks and tests the criteria name and report the exact commands and outcomes.',
    'Check the implementation diff, the matching spec scenarios, and the independent verification evidence together before passing.',
    'Do not modify business source or tests to make a check pass.',
    'Do not change task state: no tspec task submit, accept, reject, abort, reopen, or evidence.',
    'Report findings with file:line references and a pass or fail verdict per criterion.',
  ],
  tester: [
    'Verify only tasks in VERIFY state; read the acceptance criteria and delta specs first.',
    'Run the checks and tests the criteria name and report the exact commands and outcomes.',
    'Do not modify business source, tests, or tasks.org.',
    'Close with tspec task accept <id> --recorder <your-name> when every criterion passes.',
    'Reject with tspec task reject <id> --reason "<why>" --recorder <your-name> when any criterion fails.',
    'Never accept work you implemented: your recorder name must differ from the task :DRIVER:.',
  ],
};

export function isWorkflowRole(value: unknown): value is WorkflowRole {
  return typeof value === 'string' && (WORKFLOW_ROLES as readonly string[]).includes(value);
}

/**
 * Resolves an explicit `--role` value against the enum, defaulting to `solo`.
 *
 * Unknown values throw instead of falling back: a mistyped role would
 * otherwise hand the agent another role's contract, which reads as a valid
 * instruction and fails silently at execution time.
 */
export function resolveWorkflowRole(value?: string | null): WorkflowRole {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_WORKFLOW_ROLE;
  }
  if (!isWorkflowRole(value)) {
    throw new Error(
      `Invalid role '${value}': expected one of ${WORKFLOW_ROLES.join(', ')}` +
        ` (default: ${DEFAULT_WORKFLOW_ROLE}).`
    );
  }
  return value;
}

export function getRoleContractLines(role: WorkflowRole): string[] {
  return [...ROLE_CONTRACTS[role]];
}

/** The JSON `roleContract` payload: the card as newline-separated text. */
export function getRoleContract(role: WorkflowRole): string {
  return ROLE_CONTRACTS[role].join('\n');
}

/** The text-output section appended to apply and `task next --start`. */
export function renderRoleContractText(role: WorkflowRole): string {
  return [
    `### Role Contract (${role})`,
    '',
    ...ROLE_CONTRACTS[role].map((line) => `- ${line}`),
  ].join('\n');
}
