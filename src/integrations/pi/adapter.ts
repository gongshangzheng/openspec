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
