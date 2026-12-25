/**
 * Role Contract Cards
 *
 * A single static skill template serves every role; the CLI supplies the
 * role-scoped execution contract instead of shipping one skill per role.
 * Each card is 5 to 10 short lines so it can be appended to apply output and
 * to `task next --start` without re-inflating the prompt budget. A shared
 * pause note records that changing the role set needs a separate Change.
 */

export const WORKFLOW_ROLES = ['solo', 'planner', 'executor', 'verifier'] as const;

export type WorkflowRole = (typeof WORKFLOW_ROLES)[number];

export const DEFAULT_WORKFLOW_ROLE: WorkflowRole = 'solo';

export const ROLE_SET_CHANGE_PAUSE =
  'Role deletion paused: delete, merge, or add roles only in a separate Change syncing tspec, torcho-core, Pi, CLI, templates, skills, and legacy task migration.';

/**
 * The execution contract for each role, kept as individual lines so callers can
 * render them as bullets (text) or join them (JSON `roleContract`).
 */
export const ROLE_CONTRACTS: Readonly<Record<WorkflowRole, readonly string[]>> = {
  solo: [
    'Read the change context and the tasks file before touching code.',
    'Read supporting code as context and write only the implementation inside the task scope.',
    'Run the checks and tests the acceptance criteria name, and fix what fails.',
    'Submit the finished task with tspec task submit <id> when the checks pass.',
    'A different recorder closes it with tspec task accept <id> --recorder <name>, or sends it back with tspec task reject <id> --reason "<why>" --recorder <name>.',
    ROLE_SET_CHANGE_PAUSE,
    'Never accept or reject your own implementation.',
  ],
  planner: [
    'Read the task graph and worker reports; write tasks.org and its optional :FILES: / :RESOURCES: / :DRIVER: hints only.',
    'Dispatch independent leaf tasks and keep the graph unlocked and in build order.',
    'Read worker-owned business files; never edit the business files of a dispatched task.',
    'Verify each worker report, then close the task yourself: tspec task accept <id> --recorder <name> or tspec task reject <id> --reason "<why>" --recorder <name>.',
    ROLE_SET_CHANGE_PAUSE,
    'Reopen with tspec task reopen <id> when a closed task needs rework.',
  ],
  executor: [
    'Read the assigned task and criteria; write only files inside the task scope when :FILES: is declared.',
    'Read tasks.org; do not edit it, reorder or split the task graph, or change states other than submitting your own task.',
    'Submit the finished task with tspec task submit <id> when the checks pass.',
    'Never run tspec task accept, reject, abort, reopen, or evidence; an independent acceptance role records the verdict.',
    'Run the checks and tests the acceptance criteria name before reporting.',
    ROLE_SET_CHANGE_PAUSE,
    'Report back in three parts: files changed, verification commands and results, remaining blockers or notes.',
  ],
  verifier: [
    'Read only: verify the implementation diff against the matching spec scenarios and each Acceptance Criteria.',
    'Verify only tasks in VERIFY state, run the checks and tests the criteria name, and report the exact commands and outcomes.',
    'Check the implementation diff, the matching spec scenarios, and the independent verification evidence together before passing.',
    'Write only the VERIFY verdict: do not modify business source, tests, or tasks.org, and do not run tspec task submit, abort, reopen, or evidence.',
    'Close with tspec task accept <id> --recorder <your-name> when every criterion passes.',
    'Reject with tspec task reject <id> --reason "<why>" --recorder <your-name> when any criterion fails.',
    ROLE_SET_CHANGE_PAUSE,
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
