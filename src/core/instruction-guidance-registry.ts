import {
  WORKFLOW_ROLES,
  renderRoleContractText,
} from '../commands/workflow/role-contract.js';
import {
  CLAIM_SCOPE_NEXT_HINT,
  INDEPENDENT_ACCEPTANCE_REMINDER,
  formatTaskStartNextHint,
} from '../commands/task.js';
import { SPLIT_DISPATCH_GUIDANCE, TASK_START_GUIDANCE } from './org-task-editor.js';
import { TASK_START_RECOMMENDATION } from './org-authoring-guidance.js';
import type { DynamicInstructionEntry } from './instruction-guidance.js';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function buildDefaultDynamicInstructionEntries(): DynamicInstructionEntry[] {
  return [
    ...WORKFLOW_ROLES.map((role) => ({
      key: `role-contract.${role}`,
      command: role === 'solo' ? 'tspec task next --start' : `tspec task next --start --role ${role}`,
      source: {
        root: REPOSITORY_ROOT,
        file: 'src/commands/workflow/role-contract.ts',
        line: 89,
      },
      segments: [TASK_START_GUIDANCE.message, renderRoleContractText(role)],
    })),
    {
      key: 'task.submit',
      command: 'tspec task submit',
      source: { root: REPOSITORY_ROOT, file: 'src/commands/task.ts', line: 269 },
      segments: [INDEPENDENT_ACCEPTANCE_REMINDER],
    },
    {
      key: 'task.next-runnable',
      command: 'tspec task next --runnable',
      source: { root: REPOSITORY_ROOT, file: 'src/commands/task.ts', line: 389 },
      segments: [CLAIM_SCOPE_NEXT_HINT],
    },
    {
      key: 'task.start',
      command: 'tspec task start',
      source: { root: REPOSITORY_ROOT, file: 'src/core/org-task-editor.ts', line: 1985 },
      segments: [
        TASK_START_GUIDANCE.message,
        TASK_START_RECOMMENDATION,
        formatTaskStartNextHint('<change>'),
      ],
    },
    {
      key: 'task.reopen-continue',
      command: 'tspec task reopen --continue',
      source: { root: REPOSITORY_ROOT, file: 'src/core/org-task-editor.ts', line: 1985 },
      segments: [TASK_START_GUIDANCE.message],
    },
    {
      key: 'task.split',
      command: 'tspec task split',
      source: { root: REPOSITORY_ROOT, file: 'src/core/org-task-editor.ts', line: 1991 },
      segments: [SPLIT_DISPATCH_GUIDANCE.message],
    },
  ];
}
