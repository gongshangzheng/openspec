import { COMMON_FLAGS } from './shared-flags.js';
import type { CommandDefinition, FlagDefinition } from './types.js';

const ORG_TASK_SCOPE_FLAGS = [
  { name: 'change', description: 'Change name', takesValue: true },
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

export const COMMAND_REGISTRY: CommandDefinition[] = [
  {
    name: 'init',
    description: 'Initialize OpenSpec in your project',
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
        description: 'Write new OpenSpec artifacts in this language',
        takesValue: true,
      },
      {
        name: 'force',
        description: 'Auto-cleanup legacy files without prompting',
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
    description: 'Update OpenSpec instruction files',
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
    description: 'Install the standalone openspec, which runs without Node.js (latest release unless [version] is given)',
    acceptsPositional: true,
    positionals: [{ name: 'version', optional: true }],
    flags: [],
  },
  {
    name: 'version',
    description: 'Report the installed OpenSpec version and update availability',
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
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'view',
    description: 'Display an interactive dashboard of specs and changes',
    flags: [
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
      COMMON_FLAGS.jsonValidation,
      {
        name: 'concurrency',
        description: 'Max concurrent validations (defaults to env OPENSPEC_CONCURRENCY or 6)',
        takesValue: true,
      },
      COMMON_FLAGS.noInteractive,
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
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'current',
        description: 'List currently DOING leaf tasks in document order',
        flags: [...ORG_TASK_SCOPE_FLAGS],
      },
      {
        name: 'show',
        description: 'Show one task',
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
          { name: 'start', description: 'Select and start the next leaf task atomically' },
          { name: 'runnable', description: 'List all startable, resumable, and blocked leaf tasks without writing' },
          WORKFLOW_ROLE_FLAG,
        ],
      },
      {
        name: 'graph',
        description: 'Inspect the Org task dependency graph',
        flags: [
          ...ORG_TASK_SCOPE_FLAGS,
          {
            name: 'format',
            description: 'Output format: text or mermaid',
            takesValue: true,
            values: ['text', 'mermaid'],
          },
          {
            name: 'depth',
            description: 'Mermaid expansion depth, counting the top level as 1',
            takesValue: true,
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
        name: 'create',
        description: 'Create a new Org task',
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
            description: 'Acceptance criteria body',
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
          {
            name: 'preview',
            description: 'Preview changes and previewHash without writing',
          },
          {
            name: 'preview-hash',
            description: 'Expected previewHash from --preview',
            takesValue: true,
          },
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'edit',
        description: 'Edit an existing native Org task without overwriting evidence',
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
            name: 'custom',
            description: 'Create or update a custom section (repeatable)',
            takesValue: true,
          },
          {
            name: 'preview',
            description: 'Preview changes and previewHash without writing',
          },
          {
            name: 'preview-hash',
            description: 'Expected previewHash from --preview',
            takesValue: true,
          },
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'remove',
        description: 'Remove an eligible TODO Org task',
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
            description: 'Preview changes and previewHash without writing',
          },
          {
            name: 'preview-hash',
            description: 'Expected previewHash from --preview',
            takesValue: true,
          },
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'reorder',
        description: 'Reorder selected sibling tasks under the same parent',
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
            description: 'Preview changes and previewHash without writing',
          },
          {
            name: 'preview-hash',
            description: 'Expected previewHash from --preview',
            takesValue: true,
          },
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'move',
        description: 'Move a task subtree to another position or anchor task',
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
            description: 'Preview changes and previewHash without writing',
          },
          {
            name: 'preview-hash',
            description: 'Expected previewHash from --preview',
            takesValue: true,
          },
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
      {
        name: 'split',
        description: 'Split a task into children or sibling replacements',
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
            description: 'Split strategy: children or siblings',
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
            description: 'Replacement task as <id>=<title> or JSON object (repeatable, at least 2)',
            takesValue: true,
          },
          {
            name: 'preview',
            description: 'Preview changes and previewHash without writing',
          },
          {
            name: 'preview-hash',
            description: 'Expected previewHash from --preview',
            takesValue: true,
          },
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
            description: 'Verification evidence body',
            takesValue: true,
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
          ...ORG_TASK_PREVIEW_FLAGS,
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
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
    ],
  },
  {
    name: 'mcp',
    description: 'Run the OpenSpec stdio MCP server',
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
          COMMON_FLAGS.store,
        ],
      },
    ],
  },
  {
    name: 'store',
    description:
      'Create and manage stores - standalone OpenSpec repos you register on this machine',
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
    description: 'Print the working context for the resolved OpenSpec root',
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
    ],
  },
  {
    name: 'doctor',
    description: 'Report relationship health for the resolved OpenSpec root',
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'workset',
    description: 'Compose, keep, and open personal working views (purely local)',
    flags: [],
    subcommands: [
      {
        name: 'create',
        description: 'Compose and save a named working view of folders you choose',
        acceptsPositional: true,
        positionals: [{ name: 'name', optional: true }],
        flags: [
          {
            name: 'member',
            description:
              'Member folder as <path> or <name>=<path>; repeatable, first is the primary',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'tool',
            description: 'Preferred tool to open this workset with',
            takesValue: true,
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'list',
        description: 'Show saved worksets with their members',
        flags: [COMMON_FLAGS.json],
      },
      {
        name: 'ls',
        description: 'Show saved worksets with their members',
        flags: [COMMON_FLAGS.json],
      },
      {
        name: 'open',
        description:
          'Open a saved workset in your tool (editor window or agent session)',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          {
            name: 'tool',
            description: 'Open with this tool just this once',
            takesValue: true,
          },
        ],
      },
      {
        name: 'remove',
        description: 'Delete a saved workset (member folders are never touched)',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          {
            name: 'yes',
            description: 'Confirm removal non-interactively',
          },
          COMMON_FLAGS.json,
        ],
      },
    ],
  },
  {
    name: 'feedback',
    description: 'Submit feedback about OpenSpec',
    acceptsPositional: true,
    positionals: [{ name: 'message' }],
    flags: [
      {
        name: 'body',
        description: 'Detailed description for the feedback',
        takesValue: true,
      },
    ],
  },
  {
    name: 'change',
    description: 'Manage OpenSpec change proposals (deprecated)',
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
    description: 'Manage OpenSpec specifications',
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
    name: 'completion',
    description: 'Manage shell completions for OpenSpec CLI',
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
    description: 'View and modify global OpenSpec configuration',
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
  {
    name: 'worktree',
    description: 'Manage Git worktrees, remote pairings, and lifecycle runtime',
    flags: [],
    subcommands: [
      {
        name: 'list',
        description: 'List registered Git worktrees and clean/dirty states',
        flags: [
          { name: 'detailed', description: 'Show full path, commit, and diagnostics' },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'add',
        description: 'Plan or create a feat/<name> worktree checkout',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          { name: 'root', description: 'Explicit worktree root (highest priority)', takesValue: true },
          { name: 'change', description: 'Bind the worktree to an OpenSpec change', takesValue: true },
          { name: 'preset', description: 'Initialize remotes and paths from a project preset', takesValue: true },
          { name: 'start-point', description: 'Starting Git ref or commit (default HEAD)', takesValue: true },
          { name: 'preview', description: 'Preview creation plan without writing' },
          { name: 'yes', description: 'Confirm worktree creation' },
          { name: 'confirm', description: 'Alias for --yes' },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'remove',
        description: 'Remove a local or paired worktree safely',
        acceptsPositional: true,
        positionals: [{ name: 'target' }],
        flags: [
          { name: 'keep-branch', description: 'Retain the task branch after removal' },
          { name: 'target-branch', description: 'Closeout target branch for paired removal', takesValue: true },
          { name: 'record-path', description: 'Closeout evidence Markdown path inside main checkout', takesValue: true },
          { name: 'retain-remote', description: 'Explicitly confirm retaining the remote checkout' },
          { name: 'preview', description: 'Preview removal checks without modifying Git' },
          { name: 'yes', description: 'Confirm worktree removal' },
          { name: 'confirm', description: 'Alias for --yes' },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'remove-batch',
        description: 'Validate and remove 2-10 unmanaged or unpaired local worktrees',
        acceptsPositional: true,
        positionals: [{ name: 'targets' }],
        flags: [
          { name: 'reason', description: 'Single-line cleanup reason', takesValue: true },
          { name: 'keep-branch', description: 'Retain task branches' },
          { name: 'preview', description: 'Preview batch blockers without removing' },
          { name: 'yes', description: 'Confirm batch removal' },
          { name: 'confirm', description: 'Alias for --yes' },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'pairing-check',
        description: 'Inspect local remote-pairing declarations or probe remote drift',
        acceptsPositional: true,
        positionals: [{ name: 'target', optional: true }],
        flags: [
          { name: 'all', description: 'Inspect or probe all registered checkouts' },
          { name: 'remote', description: 'Restrict checks to one named remote', takesValue: true },
          { name: 'probe', description: 'Actively probe enrolled remote servers over SSH (requires --yes)' },
          { name: 'yes', description: 'Confirm SSH probe execution' },
          { name: 'confirm', description: 'Alias for --yes' },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'agents',
        description: 'Report the other assistants visible in this checkout',
        flags: [
          { name: 'brief', description: 'Print one injectable line instead of the full report' },
          { name: 'self-address', description: 'Treat this terminal/session address as the caller', takesValue: true },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'switch',
        description: 'Resolve target worktree location or hand the task to a visible agent there',
        acceptsPositional: true,
        positionals: [{ name: 'target' }],
        flags: [
          { name: 'handoff', description: 'Start a visible agent or Orca handoff in the target worktree' },
          { name: 'summary', description: 'Task summary or brief for the handoff', takesValue: true },
          { name: 'format', description: 'Handoff output format: bundle or orca', takesValue: true },
          {
            name: 'handoff-host',
            description: 'Handoff backend: herdr-desktop, herdr-tui, or orca (default: detected from this session)',
            takesValue: true,
          },
          { name: 'handoff-agent', description: 'Agent kind to start in the target worktree', takesValue: true },
          { name: 'handoff-place', description: 'Where the new terminal appears: tab, right, or down', takesValue: true },
          { name: 'allow-busy', description: 'Launch even when the target already has other visible assistants' },
          { name: 'self-address', description: 'Treat this terminal/session address as the caller', takesValue: true },
          { name: 'preview', description: 'Preview handoff without launching' },
          { name: 'yes', description: 'Confirm handoff launch' },
          { name: 'confirm', description: 'Alias for --yes' },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'lease',
        description: 'Acquire, heartbeat, release, list, or prune subagent worktree leases',
        acceptsPositional: true,
        positionals: [{ name: 'op' }],
        flags: [
          { name: 'session-id', description: 'Caller session identifier', takesValue: true },
          { name: 'agent', description: 'Agent name recorded on the lease', takesValue: true },
          { name: 'host', description: 'Host name recorded on the lease', takesValue: true },
          { name: 'pid', description: 'Long-lived caller process id recorded on the lease', takesValue: true },
          { name: 'mode', description: 'Lease mode: read or write (default write)', takesValue: true },
          { name: 'change', description: 'Bound OpenSpec change (defaults to the worktree configuration)', takesValue: true },
          { name: 'worktree', description: 'Worktree path to lease (defaults to the current checkout)', takesValue: true },
          { name: 'ttl-ms', description: 'Lease lifetime in milliseconds', takesValue: true },
          { name: 'no-single-writer', description: 'Allow a second active write lease on the same worktree' },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'guard-hook',
        description: 'Antigravity PreToolUse guard for bare git worktree add commands',
        flags: [],
      },
      {
        name: 'runtime',
        description: 'Run worktree runtime lifecycle action',
        acceptsPositional: true,
        positionals: [{ name: 'action' }],
        flags: [
          { name: 'target', description: 'Optional registered branch or worktree path', takesValue: true },
          { name: 'params', description: 'JSON object with action-specific parameters', takesValue: true },
          { name: 'remote', description: 'Select one named remote', takesValue: true },
          { name: 'all', description: 'Run the action for every configured remote' },
          { name: 'preview', description: 'Preview action without mutating state' },
          { name: 'yes', description: 'Confirm mutating runtime action' },
          { name: 'confirm', description: 'Alias for --yes' },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'workspace',
        description: 'Run read-only proposal workspace gate preflight and agent observation',
        flags: [
          { name: 'intent', description: 'Proposal workspace intent: continuing or independent', takesValue: true },
          { name: 'self-address', description: 'Optional caller terminal/session address', takesValue: true },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'archive-reminder',
        description: 'Check whether current checkout needs a post-archive worktree closeout reminder',
        flags: [COMMON_FLAGS.json],
      },
    ],
  },
];
