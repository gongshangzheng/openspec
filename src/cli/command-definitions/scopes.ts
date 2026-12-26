import type { OptionSpec, ScopeSpec } from './types.js';

export const STORE_OPTION: OptionSpec = {
  flags: '--store <id>',
  description:
    "Store id to use as the torcho-spec root (a store is a standalone torcho-spec repo you've registered)",
  mode: 'value',
};
export const CWD_OPTION: OptionSpec = {
  flags: '-C, --cwd <dir>',
  description: 'Resolve the torcho-spec root from this directory instead of the process working directory',
  mode: 'value',
};
export const JSON_OPTION: OptionSpec = {
  flags: '--json',
  description: 'Output as JSON',
  mode: 'boolean',
};
export const TASK_READ_OPTIONS: readonly OptionSpec[] = [
  CWD_OPTION,
  JSON_OPTION,
  STORE_OPTION,
  { flags: '--change <id>', description: 'Change name', mode: 'required-value' },
];
export const TASK_READ_FIELD_OPTIONS: readonly OptionSpec[] = [
  { flags: '--identity-ids', description: 'Include the full 36-character Org ID in the id field', mode: 'boolean' },
  { flags: '--hierarchy', description: 'Include parent, children, and dependency tasks', mode: 'boolean' },
  { flags: '--dispatch', description: 'Include files, resources, driver, taskRole, effort, and priority', mode: 'boolean' },
];
export const TASK_PREVIEW_OPTIONS: readonly OptionSpec[] = [
  { flags: '--preview', description: 'Step 1: preview changes and print previewHash without writing', mode: 'boolean' },
  { flags: '--preview-hash <hash>', description: 'Step 2: commit using the exact previewHash from --preview', mode: 'value' },
];
export const TASK_REQUIRED_PREVIEW_OPTIONS: readonly OptionSpec[] = [
  { flags: '--preview', description: 'Step 1 (required): preview changes and print previewHash without writing', mode: 'boolean' },
  { flags: '--preview-hash <hash>', description: 'Step 2 (required): commit using the exact previewHash from --preview', mode: 'value' },
];
export const TASK_MUTATION_OPTIONS: readonly OptionSpec[] = [
  ...TASK_PREVIEW_OPTIONS,
  ...TASK_READ_OPTIONS,
];
export const TASK_WORKFLOW_OPTIONS: readonly OptionSpec[] = [
  { flags: '--task-role <hint>', description: 'Optional leaf :ROLE: hint (single line, no commas; empty clears)', mode: 'value' },
  { flags: '--effort <hint>', description: 'Optional leaf :EFFORT: hint (single line, no commas; empty clears)', mode: 'value' },
  { flags: '--kind <kind>', description: 'workflow-v1 node kind: task, decision, gate, or join', mode: 'value', choices: ['task', 'decision', 'gate', 'join'] },
  { flags: '--options <slugs>', description: 'Comma-separated semantic option slugs for decision nodes', mode: 'value' },
  { flags: '--reason <text>', description: 'Suspension reason for decision nodes', mode: 'value' },
  { flags: '--resume-state <state>', description: 'Resume state token for decision nodes', mode: 'value' },
  { flags: '--branch <slug=ids>', description: 'Branch mapping <slug>=<id1,id2> for decision nodes (repeatable)', mode: 'repeat' },
  { flags: '--check <command>', description: 'Check command for gate nodes', mode: 'value' },
  { flags: '--revisits <id>', description: 'Target task ID for revision loop edge', mode: 'value' },
  { flags: '--max-rounds <n>', description: 'Maximum revision rounds (positive integer; empty clears on edit)', mode: 'value' },
  { flags: '--until <expr>', description: 'Termination expression for revision loop', mode: 'value' },
  { flags: '--join-mode <mode>', description: 'Join barrier mode: all or best_of_n', mode: 'value', choices: ['all', 'best_of_n'] },
];

export const SCOPES: readonly ScopeSpec[] = [
  { name: 'tool', scopeKind: 'tool', description: 'Install and maintain this CLI', verbs: [{ name: 'version', description: 'Report this version' }, { name: 'init', description: 'Initialize a project' }, { name: 'update', description: 'Refresh instruction files' }] },
  { name: 'change', scopeKind: 'entity', description: 'Create, inspect, validate, archive, and report Changes', verbs: [{ name: 'new', description: 'Create' }, { name: 'show', description: 'Inspect' }, { name: 'validate', description: 'Validate' }, { name: 'archive', description: 'Archive' }] },
  { name: 'spec', scopeKind: 'entity', description: 'List, show, validate, and search specifications', verbs: [{ name: 'list', description: 'List' }, { name: 'show', description: 'Show' }, { name: 'validate', description: 'Validate' }, { name: 'search', description: 'Search' }] },
  { name: 'fsm', scopeKind: 'entity', description: 'List and inspect state machines', verbs: [{ name: 'list', description: 'List' }, { name: 'show', description: 'Inspect' }] },
  { name: 'automation', scopeKind: 'entity', description: 'List and inspect automation definitions', verbs: [{ name: 'list', description: 'List' }, { name: 'show', description: 'Inspect' }] },
  { name: 'config', scopeKind: 'entity', description: 'Read and manage global configuration', verbs: [{ name: 'path', description: 'Locate' }, { name: 'list', description: 'List' }, { name: 'set', description: 'Set' }] },
  { name: 'schema', scopeKind: 'entity', description: 'Inspect, validate, fork, and initialize schemas', verbs: [{ name: 'which', description: 'Locate' }, { name: 'validate', description: 'Validate' }, { name: 'fork', description: 'Fork' }] },
  { name: 'task', scopeKind: 'entity', description: 'Read, start, structure, evidence, submit, and settle tasks', verbs: [{ name: 'next', description: 'Choose next' }, { name: 'show', description: 'Inspect' }, { name: 'create', description: 'Create' }, { name: 'submit', description: 'Submit' }] },
  { name: 'research', scopeKind: 'entity', description: 'Read merged Research records and diagnostics', verbs: [{ name: 'diagnostics', description: 'Query diagnostics' }] },
  { name: 'cross-entity', scopeKind: 'cross-entity', description: 'Apply cross-artifact transactions, resolve decisions, and diagnose the workspace', verbs: [{ name: 'sync', description: 'Sync artifacts' }, { name: 'decide', description: 'Resolve decisions' }, { name: 'doctor', description: 'Diagnose the workspace' }], crossEntityReason: 'cross-artifact-transaction' },
  { name: 'guidance', scopeKind: 'guidance', description: 'Read semantic implementation instructions', verbs: [{ name: 'instructions', description: 'Read guidance' }] },
  { name: 'graph', scopeKind: 'page-host', description: 'Open the local read-only task graph host', verbs: [{ name: 'graph', description: 'Open the graph host' }] },
];
