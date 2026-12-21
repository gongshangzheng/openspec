import { COMMON_FLAGS } from './shared-flags.js';
import type { CommandDefinition, FlagDefinition } from './types.js';

// Every root-scoped command registers the explicit root-discovery starting
// directory through addCwdOption, and every registry entry carries the same
// definition, so help text and completion suggestions cannot drift. `openspec
// task` covers all of its subcommands through this shared flag group.
const ORG_TASK_SCOPE_FLAGS = [
  { name: 'change', description: 'Change name', takesValue: true },
  COMMON_FLAGS.cwd,
  COMMON_FLAGS.json,
  COMMON_FLAGS.store,
];
const ORG_TASK_PREVIEW_FLAGS = [
  { name: 'preview', description: 'Preview changes without writing' },
  { name: 'preview-hash', description: 'Expected previewHash from --preview', takesValue: true },
];
// One enum on both surfaces that render a role contract card (`instructions
// apply` and `task next --start`). The completion test pins `values` to
// WORKFLOW_ROLES so shell suggestions cannot drift from the CLI validation.
const WORKFLOW_ROLE_FLAG: FlagDefinition = {
  name: 'role',
  description: 'Execution role for the role contract card: solo, planner, executor, or verifier (default: solo)',
  takesValue: true,
  values: ['solo', 'planner', 'executor', 'verifier'],
};
const ORG_TASK_FULL_FLAG: FlagDefinition = {
  name: 'full',
  description: 'Expand full property drawer, dispatch declarations, and hierarchy metadata',
};

export const COMMAND_REGISTRY: CommandDefinition[] = [
  {
    name: 'init',
    description: 'Initialize torcho-spec in your project',
    acceptsPositional: true,
    positionalType: 'path',
    positionals: [{ name: 'path', type: 'path', optional: true }],
    flags: [
      {
        name: 'tools',
        description: 'Configure AI tools non-interactively (e.g., "all", "none", or comma-separated tool IDs)',
        takesValue: true,
      },
      {
        name: 'language',
        description: 'Write new torcho-spec artifacts in this language',
        takesValue: true,
      },
      {
        name: 'profile',
        description: 'Override global config profile (core or custom)',
        takesValue: true,
        values: ['core', 'custom'],
      },
      {
        name: 'no-animation',
        description: 'Show a static welcome screen instead of the animated one',
      },
      {
        name: 'copilot-cloud',
        description: 'Generate GitHub Copilot cloud coding-agent files (opt-in; default: prompt)',
      },
      {
        name: 'no-copilot-cloud',
        description: 'Skip generating GitHub Copilot cloud coding-agent files',
      },
      {
        name: 'scope',
        description: 'Where the skills go: global (this machine, for every project) or project',
        takesValue: true,
        values: ['global', 'project'],
      },
    ],
  },
  {
    name: 'update',
    description: 'Update torcho-spec instruction files',
    acceptsPositional: true,
    positionalType: 'path',
    positionals: [{ name: 'path', type: 'path', optional: true }],
    flags: [
      {
        name: 'force',
        description: 'Force update even when tools are up to date',
      },
      {
        name: 'dry-run',
        description: 'Report what the update would change without writing anything',
      },
      {
        name: 'json',
        description: 'With --dry-run, print the planned changes as JSON',
      },
    ],
  },
  {
    name: 'install',
    description: 'Install the standalone tspec, which runs without Node.js (latest release unless [version] is given)',
    acceptsPositional: true,
    positionals: [{ name: 'version', optional: true }],
    flags: [],
  },
  {
    name: 'version',
    description: 'Report the installed torcho-spec version and update availability',
    flags: [
      COMMON_FLAGS.json,
      {
        name: 'check',
        description: 'Check the registry for a newer version',
      },
    ],
  },
  {
    name: 'list',
    description: 'List items (changes by default, or specs with --specs)',
    flags: [
      {
        name: 'specs',
        description: 'List specs instead of changes',
      },
      {
        name: 'changes',
        description: 'List changes explicitly (default)',
      },
      {
        name: 'archived',
        description: 'Show only archived changes',
      },
      {
        name: 'all',
        description: 'Show both active and archived changes',
      },
      {
        name: 'sort',
        description: 'Sort order: "recent" (default) or "name"',
        takesValue: true,
        values: ['recent', 'name'],
      },
      COMMON_FLAGS.json,
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'view',
    description: 'Display an interactive dashboard of specs and changes',
    flags: [
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'validate',
    description: 'Validate changes and specs',
    acceptsPositional: true,
    positionalType: 'change-or-spec-id',
    positionals: [{ name: 'item-name', type: 'change-or-spec-id', optional: true }],
    flags: [
      {
        name: 'all',
        description: 'Validate all changes and specs',
      },
      {
        name: 'changes',
        description: 'Validate all changes',
      },
      {
        name: 'specs',
        description: 'Validate all specs',
      },
      {
        name: 'archived',
        description: 'Validate that archived changes have all tasks completed (for pre-commit linting)',
      },
      {
        name: 'report',
        description: 'Select bulk report content',
        takesValue: true,
        values: ['full', 'findings'],
      },
      COMMON_FLAGS.type,
      COMMON_FLAGS.strict,
      {
        name: 'full',
        description: 'Bypass incremental validation cache and run all applicable checkers',
      },
      COMMON_FLAGS.jsonValidation,
      {
        name: 'concurrency',
        description: 'Max concurrent validations (defaults to env TSPEC_CONCURRENCY or 6)',
        takesValue: true,
      },
      COMMON_FLAGS.noInteractive,
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'show',
    description: 'Show a change or spec',
    acceptsPositional: true,
    positionalType: 'change-or-spec-id',
    positionals: [{ name: 'item-name', type: 'change-or-spec-id', optional: true }],
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.type,
      COMMON_FLAGS.noInteractive,
      {
        name: 'deltas-only',
        description: 'Show only deltas (JSON only, change-specific)',
      },
      {
        name: 'requirements-only',
        description: 'Alias for --deltas-only (deprecated, change-specific)',
      },
      {
        name: 'diff',
        description: 'Show per-requirement diffs for delta specs (change-specific)',
      },
      {
        name: 'requirements',
        description: 'Show only requirements, exclude scenarios (JSON only, spec-specific)',
      },
      {
        name: 'no-scenarios',
        description: 'Exclude scenario content (JSON only, spec-specific)',
      },
      {
        name: 'requirement',
        short: 'r',
        description: 'Show specific requirement by ID (JSON only, spec-specific)',
        takesValue: true,
      },
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'sync',
    description: 'Sync delta specs from an active change to main specs',
    acceptsPositional: true,
    positionalType: 'change-id',
    positionals: [{ name: 'change-name', type: 'change-id', optional: true }],
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'archive',
    description: 'Archive a completed change and update main specs',
    acceptsPositional: true,
    positionalType: 'change-id',
    positionals: [{ name: 'change-name', type: 'change-id', optional: true }],
    flags: [
      {
        name: 'yes',
        short: 'y',
        description: 'Skip confirmation prompts',
      },
      {
        name: 'skip-specs',
        description: 'Skip spec update operations',
      },
      {
        name: 'no-validate',
        description: 'Skip validation (not recommended)',
      },
      {
        name: 'json',
        description: 'Output as JSON (non-interactive)',
      },
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'status',
    description: 'Display artifact completion status for a change',
    flags: [
      {
        name: 'change',
        description: 'Change name to show status for',
        takesValue: true,
      },
      {
        name: 'all',
        description: 'Show status for all active changes',
      },
      {
        name: 'schema',
        description: 'Schema override',
        takesValue: true,
      },
      COMMON_FLAGS.json,
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'instructions',
    description: 'Output enriched instructions for artifacts, apply, or archive',
    acceptsPositional: true,
    positionals: [{ name: 'artifact', optional: true }],
    flags: [
      {
        name: 'change',
        description: 'Change name',
        takesValue: true,
      },
      {
        name: 'schema',
        description: 'Schema override',
        takesValue: true,
      },
      WORKFLOW_ROLE_FLAG,
      COMMON_FLAGS.json,
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'task',
    description: 'Read and edit native Org tasks',
    flags: [],
    subcommands: [
      {
        name: 'list',
        description: 'List tasks in document order',
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
          ORG_TASK_FULL_FLAG,
        ],
      },
      {
        name: 'current',
        description: 'List currently DOING leaf tasks in document order',
        flags: [...ORG_TASK_SCOPE_FLAGS, ORG_TASK_FULL_FLAG],
      },
      {
        name: 'show',
        description: 'Show one or more tasks by position or id:<org-id>',
        acceptsPositional: true,
        positionals: [{ name: 'task-id' }],
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
          COMMON_FLAGS.cwd,
          ORG_TASK_FULL_FLAG,
          {
            name: 'sections',
            description: 'Select description, criteria, evidence, custom, or all',
            takesValue: true,
          },
        ],
      },
      {
        name: 'next',
        description: 'Find the next leaf task',
        flags: [
          ...ORG_TASK_SCOPE_FLAGS,
          ORG_TASK_FULL_FLAG,
          { name: 'start', description: 'Select and start the next leaf task atomically' },
          { name: 'runnable', description: 'List all startable, resumable, and blocked leaf tasks without writing' },
          { name: 'waves', description: 'Group the --runnable snapshot into mutex waves (requires --runnable)' },
          WORKFLOW_ROLE_FLAG,
        ],
      },
      {
        name: 'graph',
        description: 'Inspect the Org task dependency graph',
        flags: [
          ...ORG_TASK_SCOPE_FLAGS,
          ORG_TASK_FULL_FLAG,
          {
            name: 'format',
            description: 'Output format: text, mermaid, svg, or html',
            takesValue: true,
            values: ['text', 'mermaid', 'svg', 'html'],
          },
          {
            name: 'depth',
            description: 'Expansion depth, counting the top level as 1',
            takesValue: true,
          },
          {
            name: 'output',
            description: 'Write SVG or HTML to a file',
            takesValue: true,
          },
          {
            name: 'max-nodes',
            description: 'Maximum visible nodes (1-5000; default 400)',
            takesValue: true,
          },
          {
            name: 'include-evidence-body',
            description: 'Embed full evidence bodies in HTML output',
          },
          {
            name: 'serve',
            description: 'Serve a read-only live task graph',
          },
          {
            name: 'port',
            description: 'HTTP port (default: 4317)',
            takesValue: true,
          },
          {
            name: 'no-open',
            description: 'Do not open the browser',
          },
        ],
      },
      {
        name: 'check-id',
        description: 'Check whether a task position is available without writing',
        acceptsPositional: true,
        positionals: [{ name: 'position' }],
        flags: [...ORG_TASK_SCOPE_FLAGS],
      },
      {
        name: 'start',
        description: 'Start an Org task',
        acceptsPositional: true,
        positionals: [{ name: 'selector' }],
        flags: [...ORG_TASK_SCOPE_FLAGS, ...ORG_TASK_PREVIEW_FLAGS],
      },
      {
        name: 'cancel',
        description: 'Cancel an unfinished Org task without marking it as delivered',
        acceptsPositional: true,
        positionals: [{ name: 'selector' }],
        flags: [...ORG_TASK_SCOPE_FLAGS, ...ORG_TASK_PREVIEW_FLAGS, { name: 'reason', description: 'Cancellation reason', takesValue: true }],
      },
      {
        name: 'abort',
        description: 'Abort unfinished Org work and record the failure reason',
        acceptsPositional: true,
        positionals: [{ name: 'selector' }],
        flags: [...ORG_TASK_SCOPE_FLAGS, ...ORG_TASK_PREVIEW_FLAGS, { name: 'reason', description: 'Failure reason', takesValue: true }],
      },
      {
        name: 'unstart',
        description: 'Return a DOING or ABORTED leaf task to TODO; DOING requires --force after its worker stops',
        acceptsPositional: true,
        positionals: [{ name: 'selector' }],
        flags: [
          ...ORG_TASK_SCOPE_FLAGS,
          ...ORG_TASK_PREVIEW_FLAGS,
          { name: 'reason', description: 'Reason for returning the task to TODO', takesValue: true },
          { name: 'force', description: 'Confirm the DOING task has no active worker or lease' },
          { name: 'recorded-at', description: 'Optional ISO-8601 timestamp', takesValue: true },
        ],
      },
      {
        name: 'create',
        description: 'Create a new Org task (positional --id/--after/--before writes require two-step --preview then --preview-hash <hash>)',
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          {
            name: 'id',
            description: 'Next task position (e.g., 1 or 1.2)',
            takesValue: true,
          },
          {
            name: 'after',
            description: 'Insert as the next sibling after a task selector (position or id:<org-id>)',
            takesValue: true,
          },
          {
            name: 'before',
            description: 'Insert as the previous sibling before a task selector (position or id:<org-id>)',
            takesValue: true,
          },
          {
            name: 'title',
            description: 'Task title',
            takesValue: true,
          },
          {
            name: 'description',
            description: 'Task description body',
            takesValue: true,
          },
          {
            name: 'criteria',
            description: 'Acceptance criteria body (required before recording evidence or marking DONE)',
            takesValue: true,
          },
          {
            name: 'depends-on',
            description: 'Comma-separated dependency task selectors',
            takesValue: true,
          },
          {
            name: 'files',
            description: 'Comma-separated repository-relative file patterns',
            takesValue: true,
          },
          {
            name: 'resources',
            description: 'Comma-separated exclusive resource names',
            takesValue: true,
          },
          {
            name: 'driver',
            description: 'Preferred dispatch driver',
            takesValue: true,
          },
          // Weak, optional leaf hints. Named --task-role/--effort so they never
          // collide with the `next --role` execution-contract flag.
          {
            name: 'task-role',
            description: 'Optional leaf :ROLE: hint (single line, no commas; empty clears)',
            takesValue: true,
          },
          {
            name: 'effort',
            description: 'Optional leaf :EFFORT: hint (single line, no commas; empty clears)',
            takesValue: true,
          },
          { name: 'kind', description: 'workflow-v1 node kind: task, decision, gate, or join', takesValue: true, values: ['task', 'decision', 'gate', 'join'] },
          { name: 'options', description: 'Comma-separated semantic option slugs for decision nodes', takesValue: true },
          { name: 'reason', description: 'Suspension reason for decision nodes', takesValue: true },
          { name: 'resume-state', description: 'Resume state token for decision nodes', takesValue: true },
          { name: 'branch', description: 'Branch mapping <slug>=<id1,id2> for decision nodes (repeatable)', takesValue: true },
          { name: 'check', description: 'Check command for gate nodes', takesValue: true },
          { name: 'revisits', description: 'Target task ID for revision loop edge', takesValue: true },
          { name: 'max-rounds', description: 'Maximum revision rounds (positive integer; empty clears on edit)', takesValue: true },
          { name: 'until', description: 'Termination expression for revision loop', takesValue: true },
          { name: 'join-mode', description: 'Join barrier mode: all or best_of_n', takesValue: true, values: ['all', 'best_of_n'] },
          { name: 'round', description: 'Protected CLI-maintained round counter (rejected on create/edit)', takesValue: true },
          {
            name: 'preview',
            description: 'Step 1: preview changes and print previewHash without writing (required before committing positional selectors)',
          },
          {
            name: 'preview-hash',
            description: 'Step 2: commit using the exact previewHash from --preview (required for positional selectors)',
            takesValue: true,
          },
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'edit',
        description: 'Edit an existing native Org task without overwriting evidence (positional selectors require two-step --preview then --preview-hash <hash>)',
        acceptsPositional: true,
        positionals: [{ name: 'task-id' }],
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          {
            name: 'title',
            description: 'Updated task title',
            takesValue: true,
          },
          {
            name: 'description',
            description: 'Updated description body',
            takesValue: true,
          },
          {
            name: 'criteria',
            description: 'Updated acceptance criteria body',
            takesValue: true,
          },
          {
            name: 'depends-on',
            description: 'Updated comma-separated dependency task IDs (empty clears)',
            takesValue: true,
          },
          {
            name: 'files',
            description: 'Updated comma-separated file patterns (empty clears)',
            takesValue: true,
          },
          {
            name: 'resources',
            description: 'Updated comma-separated resource names (empty clears)',
            takesValue: true,
          },
          {
            name: 'driver',
            description: 'Updated dispatch driver (empty clears)',
            takesValue: true,
          },
          {
            name: 'task-role',
            description: 'Optional leaf :ROLE: hint (single line, no commas; empty clears)',
            takesValue: true,
          },
          {
            name: 'effort',
            description: 'Optional leaf :EFFORT: hint (single line, no commas; empty clears)',
            takesValue: true,
          },
          {
            name: 'custom',
            description: 'Create or update a custom section (repeatable)',
            takesValue: true,
          },
          { name: 'kind', description: 'workflow-v1 node kind: task, decision, gate, or join', takesValue: true, values: ['task', 'decision', 'gate', 'join'] },
          { name: 'options', description: 'Comma-separated semantic option slugs for decision nodes', takesValue: true },
          { name: 'reason', description: 'Suspension reason for decision nodes', takesValue: true },
          { name: 'resume-state', description: 'Resume state token for decision nodes', takesValue: true },
          { name: 'branch', description: 'Branch mapping <slug>=<id1,id2> for decision nodes (repeatable)', takesValue: true },
          { name: 'check', description: 'Check command for gate nodes', takesValue: true },
          { name: 'revisits', description: 'Target task ID for revision loop edge', takesValue: true },
          { name: 'max-rounds', description: 'Maximum revision rounds (positive integer; empty clears on edit)', takesValue: true },
          { name: 'until', description: 'Termination expression for revision loop', takesValue: true },
          { name: 'join-mode', description: 'Join barrier mode: all or best_of_n', takesValue: true, values: ['all', 'best_of_n'] },
          { name: 'round', description: 'Protected CLI-maintained round counter (rejected on create/edit)', takesValue: true },
          {
            name: 'preview',
            description: 'Step 1: preview changes and print previewHash without writing (required before committing positional selectors)',
          },
          {
            name: 'preview-hash',
            description: 'Step 2: commit using the exact previewHash from --preview (required for positional selectors)',
            takesValue: true,
          },
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'remove',
        description: 'Remove an eligible TODO Org task (positional selectors require two-step --preview then --preview-hash <hash>)',
        acceptsPositional: true,
        positionals: [{ name: 'task-id' }],
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          {
            name: 'preview',
            description: 'Step 1: preview changes and print previewHash without writing (required before committing positional selectors)',
          },
          {
            name: 'preview-hash',
            description: 'Step 2: commit using the exact previewHash from --preview (required for positional selectors)',
            takesValue: true,
          },
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'reorder',
        description: 'Reorder selected sibling tasks under the same parent (positional selectors require two-step --preview then --preview-hash <hash>)',
        acceptsPositional: true,
        positionals: [{ name: 'task-ids' }],
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          {
            name: 'preview',
            description: 'Step 1: preview changes and print previewHash without writing (required before committing positional selectors)',
          },
          {
            name: 'preview-hash',
            description: 'Step 2: commit using the exact previewHash from --preview (required for positional selectors)',
            takesValue: true,
          },
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'move',
        description: 'Move a task subtree to another position or anchor task (positional selectors require two-step --preview then --preview-hash <hash>)',
        acceptsPositional: true,
        positionals: [{ name: 'task-id' }],
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          {
            name: 'position',
            description: 'Top-level insertion position: start or end',
            takesValue: true,
            values: ['start', 'end'],
          },
          {
            name: 'before',
            description: 'Move before an existing task selector',
            takesValue: true,
          },
          {
            name: 'after',
            description: 'Move after an existing task selector',
            takesValue: true,
          },
          {
            name: 'preview',
            description: 'Step 1: preview changes and print previewHash without writing (required before committing positional selectors)',
          },
          {
            name: 'preview-hash',
            description: 'Step 2: commit using the exact previewHash from --preview (required for positional selectors)',
            takesValue: true,
          },
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'split',
        description: 'Split a task into children or sibling replacements (requires two-step --preview then --preview-hash <hash>)',
        acceptsPositional: true,
        positionals: [{ name: 'task-id' }],
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          {
            name: 'mode',
            description: 'Split strategy (required): children or siblings',
            takesValue: true,
            values: ['children', 'siblings'],
          },
          {
            name: 'redirect',
            description: 'Redirect one downstream reference to split part labels',
            takesValue: true,
          },
          {
            name: 'into',
            description: 'Replacement task JSON object {"id":"<label>","title":"<title>","criteria":"<acceptance>","description?":"<text>","dependsOn?":["<label>"]} (repeatable, at least 2; "id", "title", and "criteria" required). Example: --into \'{"id":"a","title":"Part A","criteria":"Unit test passes"}\'',
            takesValue: true,
          },
          {
            name: 'preview',
            description: 'Step 1 (required): preview changes and print previewHash without writing',
          },
          {
            name: 'preview-hash',
            description: 'Step 2 (required): commit using the exact previewHash from --preview',
            takesValue: true,
          },
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'evidence',
        description: 'Append verification evidence to a native Org task without changing its state',
        acceptsPositional: true,
        positionals: [{ name: 'task-id' }],
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          {
            name: 'result',
            description: 'Evidence result: pass, fail, partial, or blocked',
            takesValue: true,
            values: ['pass', 'fail', 'partial', 'blocked'],
          },
          {
            name: 'body',
            description: 'Inline verification evidence body (exactly one of --body and --report-file)',
            takesValue: true,
          },
          {
            name: 'report-file',
            description:
              'Path to a report whose composed body becomes the evidence body (exactly one of --body and --report-file)',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'summary',
            description: 'Optional single-line evidence summary',
            takesValue: true,
          },
          {
            name: 'recorded-at',
            description: 'Optional ISO-8601 timestamp',
            takesValue: true,
          },
          {
            name: 'stage',
            description: 'Gate evidence stage for workflow-v1: auto, independent, or manual',
            takesValue: true,
            values: ['auto', 'independent', 'manual'],
          },
          {
            name: 'recorder',
            description: 'Independent gate evidence recorder identity',
            takesValue: true,
          },
          {
            name: 'verification-mode',
            description: 'Independent gate verification mode (manual)',
            takesValue: true,
            values: ['manual'],
          },
          ...ORG_TASK_PREVIEW_FLAGS,
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'batch',
        description: 'Apply one action to several leaf tasks as a single atomic, locked write',
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          {
            name: 'action',
            description: 'Batch gate to apply: start or done',
            takesValue: true,
          },
          {
            name: 'task',
            description: 'Stable leaf task selector id:<org-id> (repeatable)',
            takesValue: true,
          },
          ...ORG_TASK_PREVIEW_FLAGS,
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'done',
        description: 'Mark a native Org task DONE after verifying current evidence and dependencies',
        acceptsPositional: true,
        positionals: [{ name: 'task-id' }],
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          ...ORG_TASK_PREVIEW_FLAGS,
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'reopen',
        description: 'Reopen a DONE Org task to TODO and record a reopened evidence entry',
        acceptsPositional: true,
        positionals: [{ name: 'task-id' }],
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          {
            name: 'reason',
            description: 'Reason for reopening the task',
            takesValue: true,
          },
          {
            name: 'recorded-at',
            description: 'Optional ISO-8601 timestamp',
            takesValue: true,
          },
          {
            name: 'continue',
            description: 'Atomically transition the reopened leaf directly to DOING when entry prerequisites are satisfied',
          },
          ...ORG_TASK_PREVIEW_FLAGS,
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'ready',
        description: 'Check whether all Org tasks are DONE with valid passing evidence',
        flags: [
          {
            name: 'change',
            description: 'Change name',
            takesValue: true,
          },
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'model',
        description: 'Show change task_model metadata and tasks.org directive consistency without writing',
        flags: [...ORG_TASK_SCOPE_FLAGS],
      },
      {
        name: 'gate',
        description: 'Run and release workflow-v1 gate checks',
        flags: [],
        subcommands: [
          {
            name: 'check',
            description: 'Run a gate task :CHECK: command and record auto stage evidence',
            acceptsPositional: true,
            positionals: [{ name: 'selector' }],
            flags: [
              ...ORG_TASK_SCOPE_FLAGS,
              ...ORG_TASK_PREVIEW_FLAGS,
              { name: 'recorded-at', description: 'Optional ISO-8601 timestamp', takesValue: true },
            ],
          },
          {
            name: 'release',
            description: 'Record manual pass stage evidence for a gate task',
            acceptsPositional: true,
            positionals: [{ name: 'selector' }],
            flags: [
              ...ORG_TASK_SCOPE_FLAGS,
              ...ORG_TASK_PREVIEW_FLAGS,
              { name: 'reason', description: 'Non-empty manual release reason', takesValue: true },
              { name: 'recorded-at', description: 'Optional ISO-8601 timestamp', takesValue: true },
            ],
          },
        ],
      },
      {
        name: 'revise',
        description: 'Advance a workflow-v1 revision loop target or abort when max rounds are exceeded',
        acceptsPositional: true,
        positionals: [{ name: 'selector' }],
        flags: [
          ...ORG_TASK_SCOPE_FLAGS,
          ...ORG_TASK_PREVIEW_FLAGS,
          { name: 'until-satisfied', description: 'Treat the :UNTIL: termination condition as satisfied' },
          { name: 'recorded-at', description: 'Optional ISO-8601 timestamp', takesValue: true },
        ],
      },
    ],
  },
  {
    name: 'decide',
    description: 'Suspend a change on a decision node, inspect it, or resolve it with a semantic slug',
    acceptsPositional: true,
    positionals: [{ name: 'slug', optional: true }],
    flags: [
      { name: 'change', description: 'Change name', takesValue: true },
      { name: 'pending', description: 'Suspend the change on a new pending decision' },
      { name: 'question', description: 'Pending decision question (with --pending)', takesValue: true },
      { name: 'reason', description: 'Reason for suspension or resolution (required)', takesValue: true },
      { name: 'resume-state', description: 'Change phase to resume after resolution (with --pending)', takesValue: true },
      { name: 'option', description: 'Semantic option in <slug>:<summary> form (repeatable, with --pending)', takesValue: true },
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.json,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'graph',
    description: 'Open a read-only live task graph',
    acceptsPositional: true,
    positionals: [{ name: 'change', optional: true }],
    flags: [
      {
        name: 'change',
        description: 'Change name (same as the positional argument)',
        takesValue: true,
      },
      {
        name: 'port',
        description: 'HTTP port (default: 4317)',
        takesValue: true,
      },
      {
        name: 'depth',
        description: 'Expansion depth, counting the top level as 1',
        takesValue: true,
      },
      {
        name: 'max-nodes',
        description: 'Maximum visible nodes (1-5000; default 400)',
        takesValue: true,
      },
      {
        name: 'no-open',
        description: 'Do not open the browser',
      },
      {
        name: 'format',
        description: 'File output format (not available with --serve)',
        takesValue: true,
      },
      {
        name: 'output',
        description: 'Output file (not available with --serve)',
        takesValue: true,
      },
      {
        name: 'json',
        description: 'JSON output (not available with --serve)',
      },
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'mcp',
    description: 'Run the torcho-spec stdio MCP server',
    flags: [],
  },
  {
    name: 'templates',
    description: 'Show resolved template paths for all artifacts in a schema',
    flags: [
      {
        name: 'schema',
        description: 'Schema to use',
        takesValue: true,
      },
      COMMON_FLAGS.json,
    ],
  },
  {
    name: 'schemas',
    description: 'List available workflow schemas with descriptions',
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'new',
    description: 'Create new items',
    flags: [],
    subcommands: [
      {
        name: 'change',
        description: 'Create a new change directory',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          {
            name: 'description',
            description: 'Description to add to README.md',
            takesValue: true,
          },
          {
            name: 'goal',
            description: 'Optional goal metadata to store with the change',
            takesValue: true,
          },
          {
            name: 'schema',
            description: 'Workflow schema to use',
            takesValue: true,
          },
          COMMON_FLAGS.json,
          COMMON_FLAGS.cwd,
          COMMON_FLAGS.store,
        ],
      },
    ],
  },
  {
    name: 'store',
    description:
      'Create and manage stores - standalone torcho-spec repos you register on this machine',
    flags: [],
    subcommands: [
      {
        name: 'setup',
        description: 'Create or register a local store',
        acceptsPositional: true,
        positionals: [{ name: 'id', optional: true }],
        flags: [
          {
            name: 'path',
            description: 'Directory to use for the store',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'init-git',
            description: 'Initialize a Git repository in the store',
          },
          {
            name: 'no-init-git',
            description: 'Skip Git repository initialization',
          },
          {
            name: 'remote',
            description: 'Canonical clone source recorded in store.yaml',
            takesValue: true,
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'register',
        description: 'Register an existing store directory',
        acceptsPositional: true,
        positionals: [{ name: 'path', type: 'path', optional: true }],
        flags: [
          {
            name: 'id',
            description: 'Store id',
            takesValue: true,
          },
          {
            name: 'yes',
            description: 'Confirm creating store identity metadata',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'unregister',
        description: 'Forget a local store registration without deleting files',
        acceptsPositional: true,
        positionals: [{ name: 'id' }],
        flags: [
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'remove',
        description: 'Forget a local store registration and delete its local folder',
        acceptsPositional: true,
        positionals: [{ name: 'id' }],
        flags: [
          {
            name: 'yes',
            description: 'Confirm local store folder deletion',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'list',
        description: 'List registered stores',
        flags: [
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'ls',
        description: 'List registered stores',
        flags: [
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'doctor',
        description: 'Check local store registration and metadata',
        acceptsPositional: true,
        positionals: [{ name: 'id', optional: true }],
        flags: [
          COMMON_FLAGS.json,
        ],
      },
    ],
  },
  {
    name: 'context',
    description: 'Print the working context for the resolved torcho-spec root',
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.store,
      {
        name: 'code-workspace',
        description: 'Also write a VS Code workspace file for the set',
        takesValue: true,
        completionType: 'path',
      },
      {
        name: 'force',
        description: 'Overwrite an existing --code-workspace file',
      },
      COMMON_FLAGS.cwd,
    ],
  },
  {
    name: 'doctor',
    description: 'Report relationship health for the resolved torcho-spec root',
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.cwd,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'change',
    description: 'Manage torcho-spec change proposals (deprecated)',
    flags: [],
    subcommands: [
      {
        name: 'show',
        description: 'Show a change proposal',
        acceptsPositional: true,
        positionalType: 'change-id',
        positionals: [{ name: 'change-name', type: 'change-id', optional: true }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'deltas-only',
            description: 'Show only deltas (JSON only)',
          },
          {
            name: 'requirements-only',
            description: 'Alias for --deltas-only (deprecated)',
          },
          {
            name: 'diff',
            description: 'Show per-requirement diffs for delta specs',
          },
          COMMON_FLAGS.noInteractive,
        ],
      },
      {
        name: 'list',
        description: 'List all active changes (deprecated)',
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'long',
            description: 'Show id and title with counts',
          },
        ],
      },
      {
        name: 'validate',
        description: 'Validate a change proposal',
        acceptsPositional: true,
        positionalType: 'change-id',
        positionals: [{ name: 'change-name', type: 'change-id', optional: true }],
        flags: [
          COMMON_FLAGS.strict,
          COMMON_FLAGS.jsonValidation,
          COMMON_FLAGS.noInteractive,
        ],
      },
    ],
  },
  {
    name: 'spec',
    description: 'Manage torcho-spec specifications',
    flags: [],
    subcommands: [
      {
        name: 'show',
        description: 'Show a specification',
        acceptsPositional: true,
        positionalType: 'spec-id',
        positionals: [{ name: 'spec-id', type: 'spec-id', optional: true }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'requirements',
            description: 'Show only requirements, exclude scenarios (JSON only)',
          },
          {
            name: 'no-scenarios',
            description: 'Exclude scenario content (JSON only)',
          },
          {
            name: 'requirement',
            short: 'r',
            description: 'Show specific requirement by ID (JSON only)',
            takesValue: true,
          },
          COMMON_FLAGS.noInteractive,
        ],
      },
      {
        name: 'list',
        description: 'List all specifications',
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'long',
            description: 'Show id and title with counts',
          },
        ],
      },
      {
        name: 'search',
        description: 'Search specifications for a symbol, error code, or keyword',
        acceptsPositional: true,
        positionals: [{ name: 'query' }],
        flags: [COMMON_FLAGS.json],
      },
      {
        name: 'validate',
        description: 'Validate a specification',
        acceptsPositional: true,
        positionalType: 'spec-id',
        positionals: [{ name: 'spec-id', type: 'spec-id', optional: true }],
        flags: [
          COMMON_FLAGS.strict,
          COMMON_FLAGS.jsonValidation,
          COMMON_FLAGS.noInteractive,
        ],
      },
    ],
  },
  {
    name: 'fsm',
    description: 'List and inspect torcho-spec state machines',
    flags: [],
    subcommands: [
      {
        name: 'list',
        description: 'List all state machines under fsms/',
        flags: [COMMON_FLAGS.json],
      },
      {
        name: 'show',
        description: 'Display a state machine and optionally filter by state or event',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          {
            name: 'state',
            description: 'Filter transitions and state info by state ID',
            takesValue: true,
          },
          {
            name: 'event',
            description: 'Filter transitions and referenced states by event name',
            takesValue: true,
          },
          COMMON_FLAGS.json,
        ],
      },
    ],
  },
  {
    name: 'completion',
    description: 'Manage shell completions for torcho-spec CLI',
    flags: [],
    subcommands: [
      {
        name: 'generate',
        description: 'Generate completion script for a shell (outputs to stdout)',
        acceptsPositional: true,
        positionalType: 'shell',
        positionals: [{ name: 'shell', type: 'shell', optional: true }],
        flags: [],
      },
      {
        name: 'install',
        description: 'Install completion script for a shell',
        acceptsPositional: true,
        positionalType: 'shell',
        positionals: [{ name: 'shell', type: 'shell', optional: true }],
        flags: [
          {
            name: 'verbose',
            description: 'Show detailed installation output',
          },
        ],
      },
      {
        name: 'uninstall',
        description: 'Uninstall completion script for a shell',
        acceptsPositional: true,
        positionalType: 'shell',
        positionals: [{ name: 'shell', type: 'shell', optional: true }],
        flags: [
          {
            name: 'yes',
            short: 'y',
            description: 'Skip confirmation prompts',
          },
        ],
      },
    ],
  },
  {
    name: 'config',
    description: 'View and modify global torcho-spec configuration',
    flags: [
      {
        name: 'scope',
        description: 'Config scope (only "global" supported currently)',
        takesValue: true,
        values: ['global'],
      },
    ],
    subcommands: [
      {
        name: 'path',
        description: 'Show config file location',
        flags: [],
      },
      {
        name: 'list',
        description: 'Show all current settings',
        flags: [
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'get',
        description: 'Get a specific value (raw, scriptable)',
        acceptsPositional: true,
        positionals: [{ name: 'key' }],
        flags: [],
      },
      {
        name: 'set',
        description: 'Set a value (auto-coerce types)',
        acceptsPositional: true,
        positionals: [{ name: 'key' }, { name: 'value' }],
        flags: [
          {
            name: 'string',
            description: 'Force value to be stored as string',
          },
          {
            name: 'allow-unknown',
            description: 'Allow setting unknown keys',
          },
        ],
      },
      {
        name: 'unset',
        description: 'Remove a key (revert to default)',
        acceptsPositional: true,
        positionals: [{ name: 'key' }],
        flags: [],
      },
      {
        name: 'reset',
        description: 'Reset configuration to defaults',
        flags: [
          {
            name: 'all',
            description: 'Reset all configuration (required)',
          },
          {
            name: 'yes',
            short: 'y',
            description: 'Skip confirmation prompts',
          },
        ],
      },
      {
        name: 'edit',
        description: 'Open config in $EDITOR',
        flags: [],
      },
      {
        name: 'profile',
        description: 'Configure workflow profile (interactive picker or preset shortcut)',
        acceptsPositional: true,
        positionals: [{ name: 'preset', optional: true }],
        flags: [],
      },
    ],
  },
  {
    name: 'schema',
    description: 'Manage workflow schemas',
    flags: [],
    subcommands: [
      {
        name: 'which',
        description: 'Show where a schema resolves from',
        acceptsPositional: true,
        positionalType: 'schema-name',
        positionals: [{ name: 'name', type: 'schema-name', optional: true }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'all',
            description: 'List all schemas with their resolution sources',
          },
        ],
      },
      {
        name: 'validate',
        description: 'Validate a schema structure and templates',
        acceptsPositional: true,
        positionalType: 'schema-name',
        positionals: [{ name: 'name', type: 'schema-name', optional: true }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'verbose',
            description: 'Show detailed validation steps',
          },
        ],
      },
      {
        name: 'fork',
        description: 'Copy an existing schema to project for customization',
        acceptsPositional: true,
        positionalType: 'schema-name',
        positionals: [
          { name: 'source', type: 'schema-name' },
          { name: 'name', optional: true },
        ],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'force',
            description: 'Overwrite existing destination',
          },
        ],
      },
      {
        name: 'init',
        description: 'Create a new project-local schema',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'description',
            description: 'Schema description',
            takesValue: true,
          },
          {
            name: 'artifacts',
            description: 'Comma-separated artifact IDs',
            takesValue: true,
          },
          {
            name: 'default',
            description: 'Set as project default schema',
          },
          {
            name: 'no-default',
            description: 'Do not prompt to set as default',
          },
          {
            name: 'force',
            description: 'Overwrite existing schema',
          },
        ],
      },
    ],
  },
];
