/**
 * Role Contract Cards
 *
 * A single static skill template serves every role; the CLI supplies the
 * role-scoped execution contract instead of shipping one skill per role.
 * Each card is 5 to 10 short lines so it can be appended to apply output and
 * to `task next --start` without re-inflating the prompt budget.
 */

export const WORKFLOW_ROLES = ['solo', 'planner', 'executor', 'verifier'] as const;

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
    'Record evidence first: openspec task evidence <id> --result pass --body "..." .',
    'Then close the task with openspec task done <id>; reopen it if verification fails later.',
  ],
  planner: [
    'Own tasks.org: keep the task tree, dependencies, and :FILES: / :RESOURCES: / :DRIVER: accurate.',
    'Dispatch independent leaf tasks and keep the graph unlocked and in build order.',
    'Never edit the business files of a dispatched task; that worker owns them.',
    'Verify each worker report, then run openspec task evidence <id> and openspec task done <id>.',
    'Reopen with openspec task reopen <id> when a report does not satisfy its acceptance criteria.',
  ],
  executor: [
    'Implement only the assigned task and stay inside its declared :FILES: scope.',
    'Do not edit tasks.org, reorder or split the task graph, or change any task state.',
    'Never run openspec task done, abort, reopen, or evidence; the parent records state.',
    'Run the checks and tests the acceptance criteria name before reporting.',
    'Report back in three parts: files changed, verification commands and results, remaining blockers or notes.',
  ],
  verifier: [
    'Read only: verify the implementation against the delta specs and each Acceptance Criteria.',
    'Run the checks and tests the criteria name and report the exact commands and outcomes.',
    'Do not modify business source or tests to make a check pass.',
    'Do not change task state: no openspec task done, abort, reopen, or evidence.',
    'Report findings with file:line references and a pass or fail verdict per criterion.',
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
