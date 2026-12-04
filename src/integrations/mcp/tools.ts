import path from 'node:path';
import { z } from 'zod';
import {
  createOpenSpecCliExecutor,
  executeCliJsonCommand,
  executeOrgTaskMutation,
  previewOrgTaskMutation,
  type HostAdapterCliExecutor,
} from '../../core/host-adapters/protocol.js';
import type { OrgTaskMutation } from '../../core/org-task-editor.js';
import { runtimeActions } from '../../core/worktree/runtime-schema.js';

/** JSON Schema object advertised by MCP `tools/list`. */
export interface McpJsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

/** Public descriptor for an MCP tool exposed by `openspec mcp`. */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: McpJsonSchema;
}

/** Execution context injected into every MCP tool call. */
export interface McpToolContext {
  defaultCwd: string;
  executor?: HostAdapterCliExecutor;
  env?: NodeJS.ProcessEnv;
}

/** Registered MCP tool pairing schema validation with CLI-backed execution. */
export interface McpRegisteredTool<TArgs = Record<string, unknown>> extends McpToolDefinition {
  schema: z.ZodType<TArgs>;
  execute(args: TArgs, context: McpToolContext): Promise<Record<string, unknown>>;
}

const BaseFieldsSchema = {
  cwd: z.string().min(1).optional(),
  store: z.string().min(1).optional(),
};

const MutationPreviewFieldsSchema = {
  ...BaseFieldsSchema,
  preview: z.boolean().optional(),
  previewHash: z.string().min(1).optional(),
};

const BASE_JSON_PROPERTIES: Record<string, unknown> = {
  cwd: {
    type: 'string',
    description: 'Working directory used to resolve the OpenSpec root (defaults to server cwd).',
  },
  store: {
    type: 'string',
    description: 'Optional registered OpenSpec store ID (--store <id>).',
  },
};

const PREVIEW_JSON_PROPERTIES: Record<string, unknown> = {
  ...BASE_JSON_PROPERTIES,
  preview: {
    type: 'boolean',
    description: 'When true, compute and return the diff and previewHash without writing to disk.',
  },
  previewHash: {
    type: 'string',
    description: 'Optional previewHash from a prior preview to enforce optimistic concurrency.',
  },
};

function resolveToolCwd(defaultCwd: string, cwd?: string): string {
  return cwd !== undefined && cwd.trim().length > 0 ? path.resolve(defaultCwd, cwd) : defaultCwd;
}

function createNonZeroDomainExecutor(
  baseExecutor: HostAdapterCliExecutor | undefined,
  isDomainPayload: (parsed: Record<string, unknown>) => boolean
): HostAdapterCliExecutor {
  const executor = baseExecutor ?? createOpenSpecCliExecutor();
  return async (args, options) => {
    const result = await executor(args, options);
    if (result.exitCode === 0) {
      return result;
    }
    const raw = result.stdout.trim();
    if (!raw) {
      return result;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        !Array.isArray((parsed as Record<string, unknown>).status) &&
        isDomainPayload(parsed as Record<string, unknown>)
      ) {
        return { ...result, exitCode: 0 };
      }
    } catch {
      // Fall through so executeCliJsonCommand raises structured CLI error.
    }
    return result;
  };
}

function buildJsonToolArgs(baseArgs: string[], store?: string): string[] {
  const args = [...baseArgs, '--json'];
  if (store !== undefined && store.trim().length > 0) {
    args.push('--store', store);
  }
  return args;
}

function defineTool<TArgs>(definition: {
  name: string;
  description: string;
  schema: z.ZodType<TArgs>;
  properties: Record<string, unknown>;
  required?: string[];
  execute: (args: TArgs, context: McpToolContext) => Promise<Record<string, unknown>>;
}): McpRegisteredTool<TArgs> {
  return {
    name: definition.name,
    description: definition.description,
    schema: definition.schema,
    inputSchema: {
      type: 'object',
      properties: definition.properties,
      ...(definition.required && definition.required.length > 0
        ? { required: definition.required }
        : {}),
      additionalProperties: false,
    },
    execute: definition.execute,
  };
}

function defineOrgMutationTool<
  TArgs extends {
    change: string;
    cwd?: string;
    store?: string;
    preview?: boolean;
    previewHash?: string;
  },
>(definition: {
  name: string;
  description: string;
  schema: z.ZodType<TArgs>;
  properties: Record<string, unknown>;
  required: string[];
  toMutation: (args: TArgs) => OrgTaskMutation;
}): McpRegisteredTool<TArgs> {
  return defineTool({
    name: definition.name,
    description: definition.description,
    schema: definition.schema,
    properties: {
      change: { type: 'string', description: 'OpenSpec change ID.' },
      ...definition.properties,
      ...PREVIEW_JSON_PROPERTIES,
    },
    required: definition.required,
    execute: async (args, context) => {
      const cwd = resolveToolCwd(context.defaultCwd, args.cwd);
      const mutation = definition.toMutation(args);
      if (args.preview === true) {
        const preview = await previewOrgTaskMutation({
          cwd,
          change: args.change,
          mutation,
          store: args.store,
          env: context.env,
          executor: context.executor,
        });
        return { ...preview };
      }
      const applied = await executeOrgTaskMutation({
        cwd,
        change: args.change,
        mutation,
        previewHash: args.previewHash,
        store: args.store,
        env: context.env,
        executor: context.executor,
      });
      return { ...applied };
    },
  });
}

const SHOW_SECTIONS = ['description', 'criteria', 'evidence', 'custom', 'all'] as const;

const LEASE_OPERATIONS = ['acquire', 'heartbeat', 'release', 'list', 'prune'] as const;

/** Shared cwd schema for worktree and lease tools served by `openspec mcp`. */
export const WorktreeCwdSchema = {
  cwd: z.string().min(1).optional(),
};

const WORKTREE_CWD_PROPERTIES: Record<string, unknown> = {
  cwd: {
    type: 'string',
    description: 'Working directory inside the target Git repository or worktree (defaults to server cwd).',
  },
};

function runWorktreeCli(
  cliArgs: string[],
  args: { cwd?: string },
  context: McpToolContext
): Promise<Record<string, unknown>> {
  return executeCliJsonCommand<Record<string, unknown>>([...cliArgs, '--json'], {
    cwd: resolveToolCwd(context.defaultCwd, args.cwd),
    env: context.env,
    executor: context.executor,
  });
}

export const MCP_TOOLS: readonly McpRegisteredTool<any>[] = [
  defineTool({
    name: 'openspec_task_list',
    description: 'List native Org tasks for an OpenSpec change in document order.',
    schema: z
      .object({
        change: z.string().min(1),
        ...BaseFieldsSchema,
      })
      .strict(),
    properties: {
      change: { type: 'string', description: 'OpenSpec change ID.' },
      ...BASE_JSON_PROPERTIES,
    },
    required: ['change'],
    execute: async (args, context) =>
      executeCliJsonCommand<Record<string, unknown>>(
        buildJsonToolArgs(['task', 'list', '--change', args.change], args.store),
        {
          cwd: resolveToolCwd(context.defaultCwd, args.cwd),
          env: context.env,
          executor: context.executor,
        }
      ),
  }),

  defineTool({
    name: 'openspec_task_show',
    description: 'Show details and requested sections for one native Org task.',
    schema: z
      .object({
        change: z.string().min(1),
        taskId: z.string().min(1),
        sections: z.union([z.array(z.enum(SHOW_SECTIONS)).min(1), z.string().min(1)]).optional(),
        ...BaseFieldsSchema,
      })
      .strict(),
    properties: {
      change: { type: 'string', description: 'OpenSpec change ID.' },
      taskId: { type: 'string', description: 'Target task selector (position or id:<org-id>).' },
      sections: {
        type: 'array',
        items: { type: 'string', enum: [...SHOW_SECTIONS] },
        description: 'Sections to include: description, criteria, evidence, custom, or all.',
      },
      ...BASE_JSON_PROPERTIES,
    },
    required: ['change', 'taskId'],
    execute: async (args, context) => {
      const cliArgs = ['task', 'show', args.taskId, '--change', args.change];
      if (args.sections !== undefined) {
        cliArgs.push(
          '--sections',
          Array.isArray(args.sections) ? args.sections.join(',') : args.sections
        );
      }
      return executeCliJsonCommand<Record<string, unknown>>(buildJsonToolArgs(cliArgs, args.store), {
        cwd: resolveToolCwd(context.defaultCwd, args.cwd),
        env: context.env,
        executor: context.executor,
      });
    },
  }),

  defineTool({
    name: 'openspec_task_next',
    description: 'Find the next Org task, or explicitly start it and return execution guidance.',
    schema: z
      .object({
        change: z.string().min(1),
        start: z.boolean().optional(),
        ...BaseFieldsSchema,
      })
      .strict(),
    properties: {
      change: { type: 'string', description: 'OpenSpec change ID.' },
      start: { type: 'boolean', description: 'Start the next task; omit for a read-only query.' },
      ...BASE_JSON_PROPERTIES,
    },
    required: ['change'],
    execute: async (args, context) =>
      executeCliJsonCommand<Record<string, unknown>>(
        buildJsonToolArgs(['task', 'next', '--change', args.change, ...(args.start ? ['--start'] : [])], args.store),
        {
          cwd: resolveToolCwd(context.defaultCwd, args.cwd),
          env: context.env,
          executor: context.executor,
        }
      ),
  }),

  defineTool({
    name: 'openspec_task_ready',
    description: 'Check whether all native Org tasks in a change are DONE with valid passing evidence.',
    schema: z
      .object({
        change: z.string().min(1),
        ...BaseFieldsSchema,
      })
      .strict(),
    properties: {
      change: { type: 'string', description: 'OpenSpec change ID.' },
      ...BASE_JSON_PROPERTIES,
    },
    required: ['change'],
    execute: async (args, context) =>
      executeCliJsonCommand<Record<string, unknown>>(
        buildJsonToolArgs(['task', 'ready', '--change', args.change], args.store),
        {
          cwd: resolveToolCwd(context.defaultCwd, args.cwd),
          env: context.env,
          executor: createNonZeroDomainExecutor(
            context.executor,
            (parsed) => typeof parsed.ready === 'boolean'
          ),
        }
      ),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_create',
    description: 'Create a new Org task in an OpenSpec change.',
    schema: z
      .object({
        change: z.string().min(1),
        id: z.string().min(1),
        title: z.string().min(1),
        description: z.string().optional(),
        criteria: z.string().optional(),
        dependsOn: z.array(z.string().min(1)).optional(),
        ...MutationPreviewFieldsSchema,
      })
      .strict(),
    properties: {
      id: { type: 'string', description: 'Next task position (e.g., 1 or 1.2).' },
      title: { type: 'string', description: 'Task title.' },
      description: { type: 'string', description: 'Task description body.' },
      criteria: { type: 'string', description: 'Acceptance criteria body.' },
      dependsOn: {
        type: 'array',
        items: { type: 'string' },
        description: 'Dependency task selectors.',
      },
    },
    required: ['change', 'id', 'title'],
    toMutation: (args) => ({
      type: 'create',
      id: args.id,
      title: args.title,
      ...(args.description !== undefined ? { description: args.description } : {}),
      ...(args.criteria !== undefined ? { criteria: args.criteria } : {}),
      ...(args.dependsOn !== undefined ? { dependsOn: args.dependsOn } : {}),
    }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_edit',
    description: 'Edit an existing Org task without overwriting recorded verification evidence.',
    schema: z
      .object({
        change: z.string().min(1),
        taskId: z.string().min(1),
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        criteria: z.string().optional(),
        dependsOn: z.array(z.string().min(1)).optional(),
        custom: z
          .array(
            z
              .object({
                title: z.string().min(1),
                content: z.string(),
              })
              .strict()
          )
          .optional(),
        ...MutationPreviewFieldsSchema,
      })
      .strict(),
    properties: {
      taskId: { type: 'string', description: 'Target task selector to edit (prefer id:<org-id>).' },
      title: { type: 'string', description: 'Updated task title.' },
      description: { type: 'string', description: 'Updated task description body.' },
      criteria: { type: 'string', description: 'Updated acceptance criteria body.' },
      dependsOn: {
        type: 'array',
        items: { type: 'string' },
        description: 'Updated dependency task selectors (pass empty array to clear).',
      },
      custom: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            content: { type: 'string' },
          },
          required: ['title', 'content'],
          additionalProperties: false,
        },
        description: 'Custom sections to create or update.',
      },
    },
    required: ['change', 'taskId'],
    toMutation: (args) => ({
      type: 'edit',
      taskId: args.taskId,
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.description !== undefined ? { description: args.description } : {}),
      ...(args.criteria !== undefined ? { criteria: args.criteria } : {}),
      ...(args.dependsOn !== undefined ? { dependsOn: args.dependsOn } : {}),
      ...(args.custom !== undefined ? { custom: args.custom } : {}),
    }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_remove',
    description: 'Remove an eligible TODO Org task.',
    schema: z
      .object({
        change: z.string().min(1),
        taskId: z.string().min(1),
        ...MutationPreviewFieldsSchema,
      })
      .strict(),
    properties: {
      taskId: { type: 'string', description: 'Target task selector to remove (prefer id:<org-id>).' },
    },
    required: ['change', 'taskId'],
    toMutation: (args) => ({
      type: 'remove',
      taskId: args.taskId,
    }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_reorder',
    description: 'Reorder selected sibling Org tasks under the same parent.',
    schema: z
      .object({
        change: z.string().min(1),
        taskIds: z.array(z.string().min(1)).min(1),
        ...MutationPreviewFieldsSchema,
      })
      .strict(),
    properties: {
      taskIds: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        description: 'Ordered sibling task selectors under the same parent.',
      },
    },
    required: ['change', 'taskIds'],
    toMutation: (args) => ({
      type: 'reorder',
      taskIds: args.taskIds,
    }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_move',
    description: 'Move an Org task subtree to another position or anchor task.',
    schema: z
      .object({
        change: z.string().min(1),
        taskId: z.string().min(1),
        position: z.enum(['start', 'end']).optional(),
        before: z.string().min(1).optional(),
        after: z.string().min(1).optional(),
        ...MutationPreviewFieldsSchema,
      })
      .strict(),
    properties: {
      taskId: { type: 'string', description: 'Target task selector to move.' },
      position: { type: 'string', enum: ['start', 'end'], description: 'Top-level insertion position: start or end.' },
      before: { type: 'string', description: 'Move before an existing task selector.' },
      after: { type: 'string', description: 'Move after an existing task selector.' },
    },
    required: ['change', 'taskId'],
    toMutation: (args) => ({
      type: 'move',
      taskId: args.taskId,
      ...(args.position !== undefined ? { position: args.position } : {}),
      ...(args.before !== undefined ? { before: args.before } : {}),
      ...(args.after !== undefined ? { after: args.after } : {}),
    }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_split',
    description: 'Split a task into children or sibling replacements.',
    schema: z
      .object({
        change: z.string().min(1),
        taskId: z.string().min(1),
        mode: z.enum(['children', 'siblings']),
        redirects: z.array(z.object({ taskId: z.string().min(1), partIds: z.array(z.string().min(1)).min(1) }).strict()).optional(),
        parts: z
          .array(
            z
              .object({
                id: z.string().min(1),
                title: z.string().min(1),
                description: z.string().optional(),
                criteria: z.string().optional(),
                dependsOn: z.array(z.string().min(1)).optional(),
              })
              .strict()
          )
          .min(2),
        ...MutationPreviewFieldsSchema,
      })
      .strict(),
    properties: {
      taskId: { type: 'string', description: 'Task selector; prefer stable id:<org-id>.' },
      mode: { type: 'string', enum: ['children', 'siblings'], description: 'Split strategy: children or siblings.' },
      redirects: { type: 'array', items: { type: 'object', properties: { taskId: { type: 'string' }, partIds: { type: 'array', items: { type: 'string' } } }, required: ['taskId', 'partIds'], additionalProperties: false } },
      parts: {
        type: 'array',
        minItems: 2,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            criteria: { type: 'string' },
            dependsOn: { type: 'array', items: { type: 'string' } },
          },
          required: ['id', 'title'],
          additionalProperties: false,
        },
        description: 'Replacement tasks (at least two).',
      },
    },
    required: ['change', 'taskId', 'mode', 'parts'],
    toMutation: (args) => ({
      type: 'split',
      taskId: args.taskId,
      parts: args.parts,
      mode: args.mode,
      redirects: args.redirects,
    }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_start',
    description: 'Start an Org task and return its implementation guidance.',
    schema: z.object({ change: z.string().min(1), taskId: z.string().min(1), ...MutationPreviewFieldsSchema }).strict(),
    properties: { taskId: { type: 'string', description: 'Task selector; prefer stable id:<org-id>.' } },
    required: ['change', 'taskId'],
    toMutation: (args) => ({ type: 'start', taskId: args.taskId }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_cancel',
    description: 'Cancel unfinished Org work without recording it as delivered.',
    schema: z.object({ change: z.string().min(1), taskId: z.string().min(1), reason: z.string().min(1), ...MutationPreviewFieldsSchema }).strict(),
    properties: {
      taskId: { type: 'string', description: 'Task selector; prefer stable id:<org-id>.' },
      reason: { type: 'string', description: 'Reason for cancelling the task.' },
    },
    required: ['change', 'taskId', 'reason'],
    toMutation: (args) => ({ type: 'cancel', taskId: args.taskId, reason: args.reason }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_abort',
    description: 'Abort unfinished Org work and record the failure reason.',
    schema: z.object({ change: z.string().min(1), taskId: z.string().min(1), reason: z.string().min(1), ...MutationPreviewFieldsSchema }).strict(),
    properties: {
      taskId: { type: 'string', description: 'Task selector; prefer stable id:<org-id>.' },
      reason: { type: 'string', description: 'Failure reason for aborting the task.' },
    },
    required: ['change', 'taskId', 'reason'],
    toMutation: (args) => ({ type: 'abort', taskId: args.taskId, reason: args.reason }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_evidence',
    description: 'Append verification evidence to a native Org task without changing its state.',
    schema: z
      .object({
        change: z.string().min(1),
        taskId: z.string().min(1),
        result: z.enum(['pass', 'fail', 'partial', 'blocked']),
        body: z.string().min(1),
        summary: z.string().optional(),
        recordedAt: z.string().min(1).optional(),
        ...MutationPreviewFieldsSchema,
      })
      .strict(),
    properties: {
      taskId: { type: 'string', description: 'Target leaf task selector (prefer id:<org-id>).' },
      result: {
        type: 'string',
        enum: ['pass', 'fail', 'partial', 'blocked'],
        description: 'Verification evidence result.',
      },
      body: { type: 'string', description: 'Verification evidence body.' },
      summary: { type: 'string', description: 'Optional single-line evidence summary.' },
      recordedAt: { type: 'string', description: 'Optional ISO-8601 timestamp.' },
    },
    required: ['change', 'taskId', 'result', 'body'],
    toMutation: (args) => ({
      type: 'evidence',
      taskId: args.taskId,
      result: args.result,
      body: args.body,
      ...(args.summary !== undefined ? { summary: args.summary } : {}),
      ...(args.recordedAt !== undefined ? { recordedAt: args.recordedAt } : {}),
    }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_done',
    description: 'Mark a native Org task DONE after verifying current passing evidence and dependencies.',
    schema: z
      .object({
        change: z.string().min(1),
        taskId: z.string().min(1),
        ...MutationPreviewFieldsSchema,
      })
      .strict(),
    properties: {
      taskId: { type: 'string', description: 'Target leaf task selector to mark DONE (prefer id:<org-id>).' },
    },
    required: ['change', 'taskId'],
    toMutation: (args) => ({
      type: 'done',
      taskId: args.taskId,
    }),
  }),

  defineOrgMutationTool({
    name: 'openspec_task_reopen',
    description: 'Reopen a DONE native Org task to TODO and record a reopened evidence entry.',
    schema: z
      .object({
        change: z.string().min(1),
        taskId: z.string().min(1),
        reason: z.string().optional(),
        recordedAt: z.string().min(1).optional(),
        ...MutationPreviewFieldsSchema,
      })
      .strict(),
    properties: {
      taskId: { type: 'string', description: 'Target DONE leaf task selector to reopen (prefer id:<org-id>).' },
      reason: { type: 'string', description: 'Optional reason for reopening the task.' },
      recordedAt: { type: 'string', description: 'Optional ISO-8601 timestamp.' },
    },
    required: ['change', 'taskId'],
    toMutation: (args) => ({
      type: 'reopen',
      taskId: args.taskId,
      ...(args.reason !== undefined ? { reason: args.reason } : {}),
      ...(args.recordedAt !== undefined ? { recordedAt: args.recordedAt } : {}),
    }),
  }),

  defineTool({
    name: 'openspec_validate',
    description: 'Validate OpenSpec changes and specs and return structured validation results.',
    schema: z
      .object({
        item: z.string().min(1).optional(),
        type: z.enum(['change', 'spec']).optional(),
        all: z.boolean().optional(),
        changes: z.boolean().optional(),
        specs: z.boolean().optional(),
        archived: z.boolean().optional(),
        strict: z.boolean().optional(),
        report: z.enum(['full', 'findings']).optional(),
        concurrency: z.number().int().positive().optional(),
        ...BaseFieldsSchema,
      })
      .strict(),
    properties: {
      item: { type: 'string', description: 'Optional change or spec ID to validate.' },
      type: { type: 'string', enum: ['change', 'spec'], description: 'Disambiguate item type.' },
      all: { type: 'boolean', description: 'Validate all active changes and specs.' },
      changes: { type: 'boolean', description: 'Validate all active changes.' },
      specs: { type: 'boolean', description: 'Validate all specs.' },
      archived: { type: 'boolean', description: 'Validate completed tasks in archived changes.' },
      strict: { type: 'boolean', description: 'Enable strict validation mode.' },
      report: { type: 'string', enum: ['full', 'findings'], description: 'Bulk report format.' },
      concurrency: { type: 'integer', minimum: 1, description: 'Max concurrent validations.' },
      ...BASE_JSON_PROPERTIES,
    },
    execute: async (args, context) => {
      const cliArgs = ['validate'];
      if (args.item !== undefined) {
        cliArgs.push(args.item);
      } else if (!args.all && !args.changes && !args.specs && !args.archived && args.report === undefined) {
        cliArgs.push('--all');
      }
      if (args.all) cliArgs.push('--all');
      if (args.changes) cliArgs.push('--changes');
      if (args.specs) cliArgs.push('--specs');
      if (args.archived) cliArgs.push('--archived');
      if (args.type !== undefined) cliArgs.push('--type', args.type);
      if (args.strict) cliArgs.push('--strict');
      if (args.report !== undefined) cliArgs.push('--report', args.report);
      if (args.concurrency !== undefined) cliArgs.push('--concurrency', String(args.concurrency));
      cliArgs.push('--no-interactive');

      return executeCliJsonCommand<Record<string, unknown>>(buildJsonToolArgs(cliArgs, args.store), {
        cwd: resolveToolCwd(context.defaultCwd, args.cwd),
        env: context.env,
        executor: createNonZeroDomainExecutor(
          context.executor,
          (parsed) => Array.isArray(parsed.items) || Array.isArray(parsed.itemFindings)
        ),
      });
    },
  }),

  defineTool({
    name: 'openspec_worktree_list',
    description: 'List registered Git worktrees and clean/dirty states via openspec worktree list.',
    schema: z
      .object({
        detailed: z.boolean().optional(),
        ...WorktreeCwdSchema,
      })
      .strict(),
    properties: {
      detailed: { type: 'boolean', description: 'Include full paths, HEAD commits, and diagnostics.' },
      ...WORKTREE_CWD_PROPERTIES,
    },
    execute: (args, context) => {
      const cliArgs = ['worktree', 'list'];
      if (args.detailed) cliArgs.push('--detailed');
      return runWorktreeCli(cliArgs, args, context);
    },
  }),

  defineTool({
    name: 'openspec_worktree_add',
    description: 'Plan or create an isolated feat/<name> Git worktree via openspec worktree add.',
    schema: z
      .object({
        name: z.string().min(1),
        root: z.string().min(1).optional(),
        change: z.string().min(1).optional(),
        preset: z.string().min(1).optional(),
        startPoint: z.string().min(1).optional(),
        preview: z.boolean().optional(),
        confirm: z.boolean().optional(),
        ...WorktreeCwdSchema,
      })
      .strict(),
    properties: {
      name: { type: 'string', description: 'Kebab-case task name (without feat/ prefix).' },
      root: { type: 'string', description: 'Explicit worktree root (highest priority).' },
      change: { type: 'string', description: 'Bind the worktree to an OpenSpec change.' },
      preset: { type: 'string', description: 'Project remote preset used to initialize bindings.' },
      startPoint: { type: 'string', description: 'Optional Git start ref or commit.' },
      preview: { type: 'boolean', description: 'Preview creation plan without modifying Git.' },
      confirm: { type: 'boolean', description: 'Explicit confirmation to create the worktree.' },
      ...WORKTREE_CWD_PROPERTIES,
    },
    required: ['name'],
    execute: (args, context) => {
      const cliArgs = ['worktree', 'add', args.name];
      if (args.root !== undefined) cliArgs.push('--root', args.root);
      if (args.change !== undefined) cliArgs.push('--change', args.change);
      if (args.preset !== undefined) cliArgs.push('--preset', args.preset);
      if (args.startPoint !== undefined) cliArgs.push('--start-point', args.startPoint);
      if (args.preview) cliArgs.push('--preview');
      if (args.confirm) cliArgs.push('--yes');
      return runWorktreeCli(cliArgs, args, context);
    },
  }),

  defineTool({
    name: 'openspec_worktree_remove',
    description: 'Preview or safely remove a local or paired Git worktree via openspec worktree remove.',
    schema: z
      .object({
        target: z.string().min(1),
        keepBranch: z.boolean().optional(),
        targetBranch: z.string().min(1).optional(),
        recordPath: z.string().min(1).optional(),
        retainRemote: z.boolean().optional(),
        preview: z.boolean().optional(),
        confirm: z.boolean().optional(),
        ...WorktreeCwdSchema,
      })
      .strict(),
    properties: {
      target: { type: 'string', description: 'Exact branch name or absolute path of the worktree.' },
      keepBranch: { type: 'boolean', description: 'Keep the branch after removing the worktree.' },
      targetBranch: { type: 'string', description: 'Closeout merge target branch for paired removal.' },
      recordPath: { type: 'string', description: 'Closeout evidence Markdown path inside main checkout.' },
      retainRemote: { type: 'boolean', description: 'Explicitly retain remote worktree during paired removal.' },
      preview: { type: 'boolean', description: 'Preview safety checks without deleting.' },
      confirm: { type: 'boolean', description: 'Explicit confirmation to execute removal.' },
      ...WORKTREE_CWD_PROPERTIES,
    },
    required: ['target'],
    execute: (args, context) => {
      const cliArgs = ['worktree', 'remove', args.target];
      if (args.keepBranch) cliArgs.push('--keep-branch');
      if (args.targetBranch !== undefined) cliArgs.push('--target-branch', args.targetBranch);
      if (args.recordPath !== undefined) cliArgs.push('--record-path', args.recordPath);
      if (args.retainRemote) cliArgs.push('--retain-remote');
      if (args.preview) cliArgs.push('--preview');
      if (args.confirm) cliArgs.push('--yes');
      return runWorktreeCli(cliArgs, args, context);
    },
  }),

  defineTool({
    name: 'openspec_worktree_remove_batch',
    description: 'Preview or remove 2-10 local unmanaged/unpaired worktrees via openspec worktree remove-batch.',
    schema: z
      .object({
        targets: z.array(z.string().min(1)).min(2).max(10),
        reason: z.string().min(1).optional(),
        keepBranch: z.boolean().optional(),
        preview: z.boolean().optional(),
        confirm: z.boolean().optional(),
        ...WorktreeCwdSchema,
      })
      .strict(),
    properties: {
      targets: { type: 'array', items: { type: 'string' }, description: '2-10 exact branch names or paths.' },
      reason: { type: 'string', description: 'Single-line cleanup reason.' },
      keepBranch: { type: 'boolean', description: 'Retain task branches.' },
      preview: { type: 'boolean', description: 'Preview blockers without removing.' },
      confirm: { type: 'boolean', description: 'Explicit confirmation to execute batch removal.' },
      ...WORKTREE_CWD_PROPERTIES,
    },
    required: ['targets'],
    execute: (args, context) => {
      const cliArgs = ['worktree', 'remove-batch', ...args.targets];
      if (args.reason !== undefined) cliArgs.push('--reason', args.reason);
      if (args.keepBranch) cliArgs.push('--keep-branch');
      if (args.preview) cliArgs.push('--preview');
      if (args.confirm) cliArgs.push('--yes');
      return runWorktreeCli(cliArgs, args, context);
    },
  }),

  defineTool({
    name: 'openspec_worktree_pairing_check',
    description: 'Inspect local remote-pairing declarations or probe remote drift via openspec worktree pairing-check.',
    schema: z
      .object({
        target: z.string().min(1).optional(),
        all: z.boolean().optional(),
        remote: z.string().min(1).optional(),
        probe: z.boolean().optional(),
        confirm: z.boolean().optional(),
        ...WorktreeCwdSchema,
      })
      .strict(),
    properties: {
      target: { type: 'string', description: 'Optional branch or worktree path.' },
      all: { type: 'boolean', description: 'Inspect or probe all registered checkouts.' },
      remote: { type: 'string', description: 'Restrict checks to one named remote.' },
      probe: { type: 'boolean', description: 'Run live SSH observation against enrolled servers (requires confirm).' },
      confirm: { type: 'boolean', description: 'Confirm active SSH probe.' },
      ...WORKTREE_CWD_PROPERTIES,
    },
    execute: (args, context) => {
      const cliArgs = ['worktree', 'pairing-check'];
      if (args.target !== undefined) cliArgs.push(args.target);
      if (args.all) cliArgs.push('--all');
      if (args.remote !== undefined) cliArgs.push('--remote', args.remote);
      if (args.probe) cliArgs.push('--probe');
      if (args.confirm) cliArgs.push('--yes');
      return runWorktreeCli(cliArgs, args, context);
    },
  }),

  defineTool({
    name: 'openspec_worktree_switch',
    description:
      'Resolve target worktree location or hand the task to a visible agent there via openspec worktree switch.',
    schema: z
      .object({
        target: z.string().min(1),
        handoff: z.boolean().optional(),
        summary: z.string().min(1).optional(),
        format: z.enum(['bundle', 'orca']).optional(),
        handoffHost: z.enum(['herdr-desktop', 'herdr-tui', 'orca']).optional(),
        handoffAgent: z.string().min(1).optional(),
        handoffPlace: z.enum(['tab', 'right', 'down']).optional(),
        preview: z.boolean().optional(),
        confirm: z.boolean().optional(),
        ...WorktreeCwdSchema,
      })
      .strict(),
    properties: {
      target: { type: 'string', description: 'Target worktree branch or absolute path.' },
      handoff: { type: 'boolean', description: 'Start a visible agent or Orca handoff.' },
      summary: { type: 'string', description: 'Task summary or brief for the handoff.' },
      format: { type: 'string', enum: ['bundle', 'orca'], description: 'Handoff output format.' },
      handoffHost: {
        type: 'string',
        enum: ['herdr-desktop', 'herdr-tui', 'orca'],
        description: 'Handoff backend; defaults to the host detected from this session.',
      },
      handoffAgent: { type: 'string', description: 'Agent kind to start in the target worktree.' },
      handoffPlace: {
        type: 'string',
        enum: ['tab', 'right', 'down'],
        description: 'Where the new terminal appears.',
      },
      preview: { type: 'boolean', description: 'Preview handoff without launching.' },
      confirm: { type: 'boolean', description: 'Explicit confirmation to launch the handoff.' },
      ...WORKTREE_CWD_PROPERTIES,
    },
    required: ['target'],
    execute: (args, context) => {
      const cliArgs = ['worktree', 'switch', args.target];
      if (args.handoff) cliArgs.push('--handoff');
      if (args.summary !== undefined) cliArgs.push('--summary', args.summary);
      if (args.format !== undefined) cliArgs.push('--format', args.format);
      if (args.handoffHost !== undefined) cliArgs.push('--handoff-host', args.handoffHost);
      if (args.handoffAgent !== undefined) cliArgs.push('--handoff-agent', args.handoffAgent);
      if (args.handoffPlace !== undefined) cliArgs.push('--handoff-place', args.handoffPlace);
      if (args.preview) cliArgs.push('--preview');
      if (args.confirm) cliArgs.push('--yes');
      return runWorktreeCli(cliArgs, args, context);
    },
  }),

  defineTool({
    name: 'openspec_worktree_lease',
    description: 'Acquire, heartbeat, release, list, or prune host-neutral worktree leases via openspec worktree lease.',
    schema: z
      .object({
        op: z.enum(LEASE_OPERATIONS),
        sessionId: z.string().min(1).optional(),
        agent: z.string().min(1).optional(),
        host: z.string().min(1).optional(),
        pid: z.number().int().positive().optional(),
        mode: z.enum(['read', 'write']).optional(),
        change: z.string().min(1).optional(),
        worktree: z.string().min(1).optional(),
        ttlMs: z.number().int().positive().optional(),
        singleWriter: z.boolean().optional(),
        ...WorktreeCwdSchema,
      })
      .strict(),
    properties: {
      op: { type: 'string', enum: [...LEASE_OPERATIONS], description: 'Lease operation.' },
      sessionId: { type: 'string', description: 'Caller session identifier.' },
      agent: { type: 'string', description: 'Agent name recorded on the lease.' },
      host: { type: 'string', description: 'Host name recorded on the lease.' },
      pid: { type: 'integer', minimum: 1, description: 'Long-lived caller process id recorded on the lease.' },
      mode: { type: 'string', enum: ['read', 'write'], description: 'Lease mode.' },
      change: { type: 'string', description: 'Bound OpenSpec change.' },
      worktree: { type: 'string', description: 'Worktree path to lease (defaults to the current checkout).' },
      ttlMs: { type: 'integer', minimum: 1, description: 'Lease lifetime in milliseconds.' },
      singleWriter: { type: 'boolean', description: 'When false, allow a second active write lease.' },
      ...WORKTREE_CWD_PROPERTIES,
    },
    required: ['op'],
    execute: (args, context) => {
      const cliArgs = ['worktree', 'lease', args.op];
      if (args.sessionId !== undefined) cliArgs.push('--session-id', args.sessionId);
      if (args.agent !== undefined) cliArgs.push('--agent', args.agent);
      if (args.host !== undefined) cliArgs.push('--host', args.host);
      if (args.op === 'acquire') cliArgs.push('--pid', String(args.pid ?? process.pid));
      if (args.mode !== undefined) cliArgs.push('--mode', args.mode);
      if (args.change !== undefined) cliArgs.push('--change', args.change);
      if (args.worktree !== undefined) cliArgs.push('--worktree', args.worktree);
      if (args.ttlMs !== undefined) cliArgs.push('--ttl-ms', String(args.ttlMs));
      if (args.singleWriter === false) cliArgs.push('--no-single-writer');
      return executeCliJsonCommand<Record<string, unknown>>(buildJsonToolArgs(cliArgs), {
        cwd: resolveToolCwd(context.defaultCwd, args.cwd),
        env: context.env,
        executor: createNonZeroDomainExecutor(
          context.executor,
          (parsed) => parsed.acquired === false && typeof parsed.conflict === 'object' && parsed.conflict !== null
        ),
      });
    },
  }),

  defineTool({
    name: 'openspec_worktree_runtime',
    description: 'Execute worktree runtime lifecycle actions (inspect, agents, server-enroll, remote-*, closeout, remove) via CLI.',
    schema: z
      .object({
        action: z.enum(runtimeActions),
        target: z.string().min(1).optional(),
        params: z.record(z.string(), z.unknown()).optional(),
        root: z.string().min(1).optional(),
        change: z.string().min(1).optional(),
        preset: z.string().min(1).optional(),
        format: z.enum(['bundle', 'orca']).optional(),
        remote: z.string().min(1).optional(),
        all: z.boolean().optional(),
        preview: z.boolean().optional(),
        confirm: z.boolean().optional(),
        ...WorktreeCwdSchema,
      })
      .strict(),
    properties: {
      action: { type: 'string', enum: [...runtimeActions], description: 'Runtime lifecycle action.' },
      target: { type: 'string', description: 'Optional registered branch or worktree path.' },
      params: { type: 'object', description: 'Action-specific parameters object.' },
      root: { type: 'string', description: 'Optional action root parameter.' },
      change: { type: 'string', description: 'Optional bound change parameter.' },
      preset: { type: 'string', description: 'Optional remote preset parameter.' },
      format: { type: 'string', enum: ['bundle', 'orca'], description: 'Optional handoff format parameter.' },
      remote: { type: 'string', description: 'Select one named remote.' },
      all: { type: 'boolean', description: 'Run the action for every configured remote.' },
      preview: { type: 'boolean', description: 'Preview without mutating state.' },
      confirm: { type: 'boolean', description: 'Explicit confirmation for mutating runtime actions.' },
      ...WORKTREE_CWD_PROPERTIES,
    },
    required: ['action'],
    execute: (args, context) => {
      const cliArgs = ['worktree', 'runtime', args.action];
      const extra = {
        ...(args.params ?? {}),
        ...(args.root !== undefined ? { root: args.root } : {}),
        ...(args.change !== undefined ? { change: args.change } : {}),
        ...(args.preset !== undefined ? { preset: args.preset } : {}),
        ...(args.format !== undefined ? { format: args.format } : {}),
      };
      if (args.target !== undefined) cliArgs.push('--target', args.target);
      if (Object.keys(extra).length > 0) cliArgs.push('--params', JSON.stringify(extra));
      if (args.remote !== undefined) cliArgs.push('--remote', args.remote);
      if (args.all) cliArgs.push('--all');
      if (args.preview) cliArgs.push('--preview');
      if (args.confirm) cliArgs.push('--yes');
      return runWorktreeCli(cliArgs, args, context);
    },
  }),

  defineTool({
    name: 'openspec_workspace',
    description: 'Run read-only proposal workspace gate preflight and agent observation via openspec worktree workspace.',
    schema: z
      .object({
        intent: z.enum(['continuing', 'independent']).optional(),
        selfAddress: z.string().min(1).optional(),
        ...WorktreeCwdSchema,
      })
      .strict(),
    properties: {
      intent: {
        type: 'string',
        enum: ['continuing', 'independent'],
        description: 'Proposal intent at the current workspace.',
      },
      selfAddress: { type: 'string', description: 'Optional caller terminal/session address.' },
      ...WORKTREE_CWD_PROPERTIES,
    },
    execute: (args, context) => {
      const cliArgs = ['worktree', 'workspace'];
      if (args.intent !== undefined) cliArgs.push('--intent', args.intent);
      if (args.selfAddress !== undefined) cliArgs.push('--self-address', args.selfAddress);
      return runWorktreeCli(cliArgs, args, context);
    },
  }),
];

const TOOLS_BY_NAME = new Map<string, McpRegisteredTool<any>>(
  MCP_TOOLS.map((tool) => [tool.name, tool])
);

/** Return public MCP tool metadata for `tools/list`. */
export function listMcpTools(): McpToolDefinition[] {
  return MCP_TOOLS.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
}

/** Look up a registered MCP tool by exact name. */
export function getMcpTool(name: string): McpRegisteredTool<any> | undefined {
  return TOOLS_BY_NAME.get(name);
}
