import path from 'node:path';
import type {
  HostAdapterDefinition,
  HostAdapterSyncContext,
} from '../../core/host-adapters/registry.js';

export const PI_EXTENSION_PATH_SEGMENTS = ['.pi', 'extensions', 'openspec.ts'] as const;
export const PI_MANAGED_EXTENSION_HEADER = '// Managed by OpenSpec — do not edit manually';

/** Resolve the project-local `.pi/extensions/openspec.ts` path using platform separators. */
export function resolvePiExtensionPath(projectPath: string): string {
  return path.join(projectPath, ...PI_EXTENSION_PATH_SEGMENTS);
}

/** Check whether file content carries OpenSpec's managed header marker. */
export function isManagedPiExtension(content: string): boolean {
  return content.replace(/^\uFEFF/, '').startsWith(PI_MANAGED_EXTENSION_HEADER);
}

/**
 * Render the self-contained, zero-dependency Pi extension source for a project.
 *
 * The extension owns only pure OpenSpec task and validation tools. Worktree
 * lifecycle, workspace switching and session hooks belong to the external
 * orchestrator, so this file imports nothing but Node.js built-ins and never
 * prompts the host UI.
 */
export function renderPiExtensionSource(): string {
  return `${PI_MANAGED_EXTENSION_HEADER}
import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface PiToolContent {
  type: 'text';
  text: string;
}

export interface PiToolResult {
  content: PiToolContent[];
  details?: unknown;
}

export interface PiExtensionContext {
  cwd?: string;
  ui?: {
    notify?: (message: string, level?: 'info' | 'warning' | 'error') => void;
  };
}

export interface PiToolDefinition {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: PiExtensionContext
  ) => Promise<PiToolResult>;
}

export interface PiExtensionAPI {
  registerTool(tool: PiToolDefinition): void;
}

export class OpenSpecCliError extends Error {
  readonly code: string;
  readonly fix?: string;
  readonly target?: string;
  readonly exitCode?: number;
  readonly stderr?: string;

  constructor(
    code: string,
    message: string,
    options: { fix?: string; target?: string; exitCode?: number; stderr?: string } = {}
  ) {
    const parts = [\`[\${code}] \${message}\`];
    if (options.target) parts.push(\`Target: \${options.target}\`);
    if (options.fix) parts.push(\`Fix: \${options.fix}\`);
    super(parts.join(' '));
    this.name = 'OpenSpecCliError';
    this.code = code;
    this.fix = options.fix;
    this.target = options.target;
    this.exitCode = options.exitCode;
    this.stderr = options.stderr;
  }
}

const PREVIEW_OPERATIONS = new Set([
  'create',
  'edit',
  'remove',
  'reorder',
  'move',
  'split',
  'start',
  'cancel',
  'abort',
  'evidence',
  'done',
  'reopen',
]);

function requireNonEmptyString(params: Record<string, unknown>, field: string): string {
  const value = params[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new OpenSpecCliError(
      'invalid_tool_input',
      \`Parameter "\${field}" must be a non-empty string.\`
    );
  }
  return value.trim();
}

function optionalString(params: Record<string, unknown>, field: string): string | undefined {
  const value = params[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new OpenSpecCliError('invalid_tool_input', \`Parameter "\${field}" must be a string.\`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalRawString(params: Record<string, unknown>, field: string): string | undefined {
  const value = params[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new OpenSpecCliError('invalid_tool_input', \`Parameter "\${field}" must be a string.\`);
  }
  return value;
}

function optionalStringArray(
  params: Record<string, unknown>,
  field: string
): string[] | undefined {
  const value = params[field];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new OpenSpecCliError(
      'invalid_tool_input',
      \`Parameter "\${field}" must be an array of strings.\`
    );
  }
  return value.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

function resolveWorkingDir(params: Record<string, unknown>, ctx?: PiExtensionContext): string {
  const paramCwd = optionalString(params, 'cwd');
  const ctxCwd =
    typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0 ? ctx.cwd.trim() : undefined;
  return path.resolve(paramCwd ?? ctxCwd ?? process.cwd());
}

function resolveOpenSpecCommand(): { bin: string; prefixArgs: string[] } {
  const rawBin = process.env.OPENSPEC_BIN?.trim();
  const bin = rawBin && rawBin.length > 0 ? rawBin : 'openspec';
  const rawArgs = process.env.OPENSPEC_CLI_ARGS?.trim();
  if (!rawArgs) {
    return { bin, prefixArgs: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArgs);
  } catch (error) {
    throw new OpenSpecCliError(
      'invalid_cli_args_env',
      \`OPENSPEC_CLI_ARGS must be a valid JSON string array: \${error instanceof Error ? error.message : String(error)}\`
    );
  }
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== 'string')) {
    throw new OpenSpecCliError(
      'invalid_cli_args_env',
      'OPENSPEC_CLI_ARGS must be a JSON array of strings.'
    );
  }
  return { bin, prefixArgs: parsed };
}

function tryParseJson(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Caller inspects raw output on failure.
  }
  return undefined;
}

function parseCliError(
  stdout: string,
  stderr: string,
  exitCode: number
): OpenSpecCliError {
  for (const raw of [stdout, stderr]) {
    const parsed = tryParseJson(raw);
    const statusList = Array.isArray(parsed?.status) ? parsed.status : undefined;
    const first =
      statusList && statusList[0] && typeof statusList[0] === 'object'
        ? (statusList[0] as Record<string, unknown>)
        : undefined;
    if (first && typeof first.code === 'string' && typeof first.message === 'string') {
      return new OpenSpecCliError(first.code, first.message, {
        fix: typeof first.fix === 'string' ? first.fix : undefined,
        target: typeof first.target === 'string' ? first.target : undefined,
        exitCode,
        stderr: stderr || undefined,
      });
    }
  }

  const detail =
    stderr.trim() || stdout.trim() || \`OpenSpec CLI exited with code \${exitCode}.\`;
  return new OpenSpecCliError('cli_execution_failed', detail, {
    exitCode,
    stderr: stderr || undefined,
  });
}

function isNonZeroReportPayload(parsed: Record<string, unknown>): boolean {
  if (Array.isArray(parsed.status) && parsed.status.length > 0) {
    return false;
  }
  return (
    typeof parsed.ready === 'boolean' ||
    Array.isArray(parsed.items) ||
    Array.isArray(parsed.itemFindings)
  );
}

async function runOpenSpecJson(
  args: readonly string[],
  options: {
    cwd: string;
    signal?: AbortSignal;
    allowNonZeroJsonReport?: boolean;
  }
): Promise<Record<string, unknown>> {
  const { bin, prefixArgs } = resolveOpenSpecCommand();
  try {
    const { stdout, stderr } = await execFileAsync(bin, [...prefixArgs, ...args], {
      cwd: options.cwd,
      env: process.env,
      signal: options.signal,
      windowsHide: true,
    });
    const parsed = tryParseJson(stdout);
    if (!parsed) {
      throw new OpenSpecCliError(
        'invalid_cli_json',
        'OpenSpec CLI returned non-JSON output on stdout.',
        { exitCode: 0, stderr: stderr || undefined }
      );
    }
    return parsed;
  } catch (error) {
    if (error instanceof OpenSpecCliError) {
      throw error;
    }
    const failed = error as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    if (typeof failed.code === 'number') {
      const stdout = failed.stdout ?? '';
      const stderr = failed.stderr ?? '';
      if (options.allowNonZeroJsonReport) {
        const report = tryParseJson(stdout);
        if (report && isNonZeroReportPayload(report)) {
          return report;
        }
      }
      throw parseCliError(stdout, stderr, failed.code);
    }
    throw new OpenSpecCliError(
      'cli_spawn_failed',
      failed.message ?? String(error),
      { stderr: failed.stderr }
    );
  }
}

function formatToolResult(payload: Record<string, unknown>): PiToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

function appendStoreArg(args: string[], params: Record<string, unknown>): void {
  const store = optionalString(params, 'store');
  if (store !== undefined) {
    args.push('--store', store);
  }
}

function buildTaskMutationArgs(params: Record<string, unknown>): string[] {
  const change = requireNonEmptyString(params, 'change');
  const operation = requireNonEmptyString(params, 'operation');
  const args = ['task'];

  switch (operation) {
    case 'create': {
      const id = requireNonEmptyString(params, 'id');
      const title = requireNonEmptyString(params, 'title');
      args.push('create', '--id', id, '--title', title);
      const description = optionalRawString(params, 'description');
      const criteria = optionalRawString(params, 'criteria');
      const dependsOn = optionalStringArray(params, 'dependsOn');
      if (description !== undefined) args.push('--description', description);
      if (criteria !== undefined) args.push('--criteria', criteria);
      if (dependsOn !== undefined) args.push('--depends-on', dependsOn.join(','));
      break;
    }
    case 'edit': {
      const taskId = requireNonEmptyString(params, 'taskId');
      args.push('edit', taskId);
      const title = optionalString(params, 'title');
      const description = optionalRawString(params, 'description');
      const criteria = optionalRawString(params, 'criteria');
      const dependsOn = optionalStringArray(params, 'dependsOn');
      if (title !== undefined) args.push('--title', title);
      if (description !== undefined) args.push('--description', description);
      if (criteria !== undefined) args.push('--criteria', criteria);
      if (dependsOn !== undefined) args.push('--depends-on', dependsOn.join(','));
      if (params.custom !== undefined) {
        if (!Array.isArray(params.custom)) {
          throw new OpenSpecCliError(
            'invalid_mutation_input',
            'Parameter "custom" must be an array of { title, content } objects.'
          );
        }
        for (const section of params.custom) {
          if (
            !section ||
            typeof section !== 'object' ||
            typeof (section as Record<string, unknown>).title !== 'string' ||
            typeof (section as Record<string, unknown>).content !== 'string'
          ) {
            throw new OpenSpecCliError(
              'invalid_mutation_input',
              'Each "custom" section must contain string "title" and "content" fields.'
            );
          }
          const typed = section as { title: string; content: string };
          args.push('--custom', \`\${typed.title}=\${typed.content}\`);
        }
      }
      break;
    }
    case 'remove': {
      const taskId = requireNonEmptyString(params, 'taskId');
      args.push('remove', taskId);
      break;
    }
    case 'reorder': {
      const taskIds = optionalStringArray(params, 'taskIds');
      if (!taskIds || taskIds.length === 0) {
        throw new OpenSpecCliError(
          'invalid_mutation_input',
          'Operation "reorder" requires a non-empty "taskIds" array.'
        );
      }
      args.push('reorder', ...taskIds);
      break;
    }
    case 'move': {
      const taskId = requireNonEmptyString(params, 'taskId');
      args.push('move', taskId);
      const position = optionalString(params, 'position');
      const before = optionalString(params, 'before');
      const after = optionalString(params, 'after');
      if (position !== undefined) args.push('--position', position);
      if (before !== undefined) args.push('--before', before);
      if (after !== undefined) args.push('--after', after);
      break;
    }
    case 'split': {
      const taskId = requireNonEmptyString(params, 'taskId');
      if (!Array.isArray(params.parts) || params.parts.length < 2) {
        throw new OpenSpecCliError(
          'insufficient_split_parts',
          'Operation "split" requires at least two replacement objects in "parts".'
        );
      }
      args.push('split', taskId);
      const mode = optionalString(params, 'mode');
      if (mode !== undefined) args.push('--mode', mode);
      for (const redirect of optionalStringArray(params, 'redirects') ?? []) args.push('--redirect', redirect);
      for (const part of params.parts) {
        if (
          !part ||
          typeof part !== 'object' ||
          typeof (part as Record<string, unknown>).id !== 'string' ||
          typeof (part as Record<string, unknown>).title !== 'string'
        ) {
          throw new OpenSpecCliError(
            'invalid_split_spec',
            'Each split part must be an object with string "id" and "title" fields.'
          );
        }
        args.push('--into', JSON.stringify(part));
      }
      break;
    }
    case 'evidence': {
      const taskId = requireNonEmptyString(params, 'taskId');
      const result = requireNonEmptyString(params, 'result');
      const body = optionalRawString(params, 'body');
      if (body === undefined || body.trim().length === 0) {
        throw new OpenSpecCliError(
          'invalid_mutation_input',
          'Operation "evidence" requires a non-empty "body" string.'
        );
      }
      args.push('evidence', taskId, '--result', result, '--body', body);
      const summary = optionalString(params, 'summary');
      const recordedAt = optionalString(params, 'recordedAt');
      if (summary !== undefined) args.push('--summary', summary);
      if (recordedAt !== undefined) args.push('--recorded-at', recordedAt);
      break;
    }
    case 'start':
      args.push('start', requireNonEmptyString(params, 'taskId'));
      break;
    case 'cancel':
      args.push('cancel', requireNonEmptyString(params, 'taskId'), '--reason', requireNonEmptyString(params, 'reason'));
      break;
    case 'abort':
      args.push('abort', requireNonEmptyString(params, 'taskId'), '--reason', requireNonEmptyString(params, 'reason'));
      break;
    case 'done': {
      const taskId = requireNonEmptyString(params, 'taskId');
      args.push('done', taskId);
      break;
    }
    case 'reopen': {
      const taskId = requireNonEmptyString(params, 'taskId');
      args.push('reopen', taskId);
      const reason = optionalRawString(params, 'reason');
      const recordedAt = optionalString(params, 'recordedAt');
      if (reason !== undefined) args.push('--reason', reason);
      if (recordedAt !== undefined) args.push('--recorded-at', recordedAt);
      break;
    }
    default:
      throw new OpenSpecCliError(
        'invalid_mutation_operation',
        \`Unsupported task mutation operation "\${operation}".\`
      );
  }

  args.push('--change', change, '--json');
  appendStoreArg(args, params);

  const preview = params.preview === true;
  const previewHash = optionalString(params, 'previewHash');
  if (params.preview !== undefined && typeof params.preview !== 'boolean') {
    throw new OpenSpecCliError('invalid_tool_input', 'Parameter "preview" must be a boolean.');
  }
  if ((preview || previewHash !== undefined) && !PREVIEW_OPERATIONS.has(operation)) {
    throw new OpenSpecCliError(
      'unsupported_preview_operation',
      \`Operation "\${operation}" does not support preview or previewHash flags.\`
    );
  }
  if (preview) {
    args.push('--preview');
  }
  if (previewHash !== undefined) {
    args.push('--preview-hash', previewHash);
  }

  return args;
}

export default function openspecExtension(pi: PiExtensionAPI): void {
  pi.registerTool({
    name: 'openspec_task_list',
    label: 'OpenSpec Task List',
    description: 'List native Org tasks for an OpenSpec change in document order.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        change: { type: 'string', description: 'OpenSpec change ID.' },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
      required: ['change'],
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const change = requireNonEmptyString(params, 'change');
      const args = ['task', 'list', '--change', change, '--json'];
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_task_show',
    label: 'OpenSpec Task Show',
    description: 'Inspect one Org task by position or id:<org-id>.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        change: { type: 'string', description: 'OpenSpec change ID.' },
        taskId: { type: 'string', description: 'Display position or stable id:<org-id> returned by the CLI.' },
        sections: {
          type: 'string',
          description: 'Optional sections: comma-separated description,criteria,evidence,custom or "all".',
        },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
      required: ['change', 'taskId'],
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const change = requireNonEmptyString(params, 'change');
      const taskId = requireNonEmptyString(params, 'taskId');
      const sections = optionalString(params, 'sections');
      const args = ['task', 'show', taskId, '--change', change, '--json'];
      if (sections !== undefined) {
        args.push('--sections', sections);
      }
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_task_next',
    label: 'OpenSpec Task Next',
    description:
      'Find the next Org task, list every ready leaf candidate of the current graph snapshot, or explicitly start the next task and return the role contract guidance.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        change: { type: 'string', description: 'OpenSpec change ID.' },
        start: { type: 'boolean', description: 'Explicitly start the next task; omit for a read-only query.' },
        runnable: {
          type: 'boolean',
          description:
            'List every ready, resumable and blocked leaf task from the current graph snapshot without starting a writer.',
        },
        waves: {
          type: 'boolean',
          description:
            'Group the --runnable snapshot into mutex waves; requires runnable: true.',
        },
        role: {
          type: 'string',
          enum: ['solo', 'planner', 'executor', 'verifier'],
          description: 'Execution role contract for --start: solo, planner, executor, or verifier (default: solo).',
        },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
      required: ['change'],
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const change = requireNonEmptyString(params, 'change');
      const args = ['task', 'next', '--change', change, '--json'];
      if (params.start === true) args.push('--start');
      if (params.runnable === true) args.push('--runnable');
      // waves is forwarded as given: pairing it with --runnable stays the
      // CLI rule, so a lone waves value reaches the CLI and surfaces its error.
      if (params.waves === true) args.push('--waves');
      const role = optionalString(params, 'role');
      if (role !== undefined) args.push('--role', role);
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_task_ready',
    label: 'OpenSpec Task Ready',
    description: 'Check whether all Org tasks in a change are DONE with verified passing evidence.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        change: { type: 'string', description: 'OpenSpec change ID.' },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
      required: ['change'],
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const change = requireNonEmptyString(params, 'change');
      const args = ['task', 'ready', '--change', change, '--json'];
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
        allowNonZeroJsonReport: true,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_task_mutate',
    label: 'OpenSpec Task Mutate',
    description:
      'Execute an OpenSpec Org task mutation directly via CLI (supports optional preview and previewHash concurrency checks).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        change: { type: 'string', description: 'OpenSpec change ID.' },
        operation: {
          type: 'string',
          enum: ['create', 'edit', 'remove', 'reorder', 'move', 'split', 'start', 'cancel', 'abort', 'evidence', 'done', 'reopen'],
          description: 'Task mutation operation.',
        },
        taskId: { type: 'string', description: 'Target selector. Prefer id:<org-id> for mutations; positions require a current preview hash.' },
        id: { type: 'string', description: 'Next task position for creation (e.g., 1 or 1.2).' },
        title: { type: 'string', description: 'Task title (create, edit).' },
        description: { type: 'string', description: 'Task description body (create, edit).' },
        criteria: { type: 'string', description: 'Acceptance criteria body (create, edit).' },
        dependsOn: {
          type: 'array',
          items: { type: 'string' },
          description: 'Dependency selector list (create, edit).',
        },
        position: { type: 'string', enum: ['start', 'end'], description: 'Top-level insertion position (move).' },
        before: { type: 'string', description: 'Move before existing task selector (move).' },
        after: { type: 'string', description: 'Move after existing task selector (move).' },
        custom: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['title', 'content'],
          },
          description: 'Custom task subsections to create or update (edit).',
        },
        taskIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Ordered sibling task selectors under the same parent (reorder).',
        },
        mode: { type: 'string', enum: ['children', 'siblings'], description: 'Split strategy: children or siblings.' },
        redirects: { type: 'array', items: { type: 'string' }, description: 'Sibling split redirects in selector=part-labels form.' },
        parts: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              description: { type: 'string' },
              criteria: { type: 'string' },
              dependsOn: { type: 'array', items: { type: 'string' } },
            },
            required: ['id', 'title'],
          },
          description: 'Replacement tasks (split, at least 2).',
        },
        result: {
          type: 'string',
          enum: ['pass', 'fail', 'partial', 'blocked'],
          description: 'Verification evidence result (evidence).',
        },
        body: { type: 'string', description: 'Verification evidence body (evidence).' },
        summary: { type: 'string', description: 'Optional single-line evidence summary (evidence).' },
        reason: { type: 'string', description: 'Required cancellation reason (cancel), abort reason (abort), or optional reopen reason (reopen).' },
        recordedAt: { type: 'string', description: 'Optional ISO-8601 timestamp (evidence, reopen).' },
        preview: {
          type: 'boolean',
          description: 'Preview structural mutation diff and previewHash without writing to disk.',
        },
        previewHash: {
          type: 'string',
          description: 'Expected previewHash from a prior preview for optimistic concurrency control.',
        },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
      required: ['change', 'operation'],
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const args = buildTaskMutationArgs(params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_validate',
    label: 'OpenSpec Validate',
    description: 'Validate OpenSpec changes and specifications via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        item: { type: 'string', description: 'Optional change or spec ID to validate.' },
        all: { type: 'boolean', description: 'Validate all active changes and specs.' },
        changes: { type: 'boolean', description: 'Validate all active changes.' },
        specs: { type: 'boolean', description: 'Validate all main specifications.' },
        archived: { type: 'boolean', description: 'Validate archived changes for task completion.' },
        report: {
          type: 'string',
          enum: ['full', 'findings'],
          description: 'Bulk validation report mode.',
        },
        type: {
          type: 'string',
          enum: ['change', 'spec'],
          description: 'Disambiguate item type when ambiguous.',
        },
        strict: { type: 'boolean', description: 'Enable strict validation mode.' },
        store: { type: 'string', description: 'Optional shared store ID.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const item = optionalString(params, 'item');
      const report = optionalString(params, 'report');
      const itemType = optionalString(params, 'type');
      const args = ['validate'];
      if (item !== undefined) args.push(item);
      if (params.all === true) args.push('--all');
      if (params.changes === true) args.push('--changes');
      if (params.specs === true) args.push('--specs');
      if (params.archived === true) args.push('--archived');
      if (report !== undefined) args.push('--report', report);
      if (itemType !== undefined) args.push('--type', itemType);
      if (params.strict === true) args.push('--strict');
      args.push('--no-interactive', '--json');
      appendStoreArg(args, params);
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
        allowNonZeroJsonReport: true,
      });
      return formatToolResult(payload);
    },
  });
}
`;
}

/** Project-scoped Pi host adapter synchronized by `openspec init` and `openspec update`. */
export const piHostAdapter: HostAdapterDefinition = {
  id: 'pi',
  toolIds: ['pi'],
  managedPaths: ['.pi/extensions/openspec.ts'],
  async sync(context: HostAdapterSyncContext): Promise<readonly string[]> {
    const target = resolvePiExtensionPath(context.projectPath);
    const nextContent = renderPiExtensionSource();
    if (context.view.exists(target)) {
      if (context.view.isDirectory(target)) {
        return [];
      }
      const existing = context.view.read(target);
      if (!isManagedPiExtension(existing) || existing === nextContent) {
        return [];
      }
    }
    await context.ops.writeFile(target, nextContent, 'pi');
    return [target];
  },
  async remove(context: HostAdapterSyncContext): Promise<readonly string[]> {
    const target = resolvePiExtensionPath(context.projectPath);
    if (!context.view.exists(target) || context.view.isDirectory(target)) {
      return [];
    }
    const existing = context.view.read(target);
    if (!isManagedPiExtension(existing)) {
      return [];
    }
    await context.ops.removeFile(target, 'pi');
    return [target];
  },
};
