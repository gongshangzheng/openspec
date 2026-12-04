import path from 'node:path';
import {
  preflightOrgTaskDispatch,
  type OrgTaskDispatchCandidate,
  type OrgTaskDispatchPreflight,
} from '../../core/org-task-dispatch.js';
import {
  discoverOrgTaskDispatchCandidates,
  runOrgTaskDispatchFlow,
  type OrgTaskDispatchDiscoveredTask,
  type OrgTaskDispatchFlowDeps,
  type OrgTaskDispatchFlowResult,
} from '../../core/org-task-dispatch-flow.js';
import { applyOrgTaskMutation } from '../../core/org-task-editor.js';
import type { OrgTaskGraph } from '../../core/org-task-graph.js';
import { FileSystemUtils } from '../../utils/file-system.js';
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
 * One round of parallel writer dispatch the host is about to perform. The host
 * supplies the candidates it discovered, the files each writer claims, whether
 * the user authorized dispatch for this round and which isolation it can offer.
 */
export interface PiOrgTaskDispatchRequest {
  /** Project root every declared file must stay inside. */
  readonly projectPath: string;
  /** Explicit round-level authorization; never inferred from titles or dependencies. */
  readonly authorized: boolean;
  readonly candidates: readonly OrgTaskDispatchCandidate[];
  /** Repository-relative files held by writers that are already running. */
  readonly occupiedFiles?: readonly string[];
}

/**
 * Prove a declared file names one file inside the project root, reusing the
 * shared containment check: it throws for absolute declarations and for any
 * path whose canonical form leaves the root, including through a symlink.
 */
function createProjectRepoFileProbe(projectPath: string): (declaredPath: string) => string {
  return (declaredPath) =>
    FileSystemUtils.toPosixPath(
      path.relative(projectPath, FileSystemUtils.resolveProjectArtifactPath(projectPath, declaredPath))
    );
}

/**
 * Read-only Pi-side gate in front of parallel writer dispatch. It binds the
 * declared files to `projectPath` and leaves authorization, ownership, isolation
 * and verification decisions to the task graph module. It writes nothing, claims
 * nothing and spawns nothing: a rejected candidate is reported with its concrete
 * reasons and no writer is started for it.
 */
export function preflightPiOrgTaskDispatch(
  request: PiOrgTaskDispatchRequest
): OrgTaskDispatchPreflight {
  return preflightOrgTaskDispatch(
    {
      authorized: request.authorized,
      candidates: request.candidates,
      occupiedFiles: request.occupiedFiles,
    },
    { resolveRepoFile: createProjectRepoFileProbe(request.projectPath) }
  );
}

/**
 * The ready leaf tasks of one execution graph snapshot. A task is a candidate
 * because its entry gate is open, not because it carries a parallel marker, and
 * reading this list starts no writer.
 */
export function discoverPiOrgTaskDispatchCandidates(
  snapshot: OrgTaskGraph
): OrgTaskDispatchDiscoveredTask[] {
  return discoverOrgTaskDispatchCandidates(snapshot);
}

/**
 * One dispatch round the host is about to run: the same graph snapshot the
 * candidates came from, plus the `sourcePath` the CLI reported for the change.
 * The snapshot proves the claimed batch by source sha256; the parent agent owns
 * that task file and writers are never asked to edit it.
 */
export interface PiOrgTaskDispatchFlowRequest extends PiOrgTaskDispatchRequest {
  readonly snapshot: OrgTaskGraph;
  readonly taskSourcePath: string;
}

/**
 * Host capabilities for a dispatch round. Pi supplies its own subagent
 * dispatcher and its own isolated workspace binder (for example a per-writer Git
 * worktree); the CLI never spawns a writer process. `claim` and `clock` are
 * seams so a test can pin the editor write and the workspace timestamp.
 */
export interface PiOrgTaskDispatchFlowDeps {
  readonly bindWorkspace: OrgTaskDispatchFlowDeps['bindWorkspace'];
  readonly dispatch: OrgTaskDispatchFlowDeps['dispatch'];
  readonly claim?: OrgTaskDispatchFlowDeps['claim'];
  readonly clock?: OrgTaskDispatchFlowDeps['clock'];
}

/**
 * Claim a preflight-approved batch through the shared task editor, so the same
 * lock, snapshot proof and graph refresh apply as any other Org task mutation.
 */
function createOrgTaskDispatchClaim(
  sourcePath: string
): OrgTaskDispatchFlowDeps['claim'] {
  return async (request) => {
    const result = await applyOrgTaskMutation(sourcePath, {
      type: 'claim',
      taskIds: [...request.taskIds],
      preflight: {
        acceptedTaskIds: [...request.preflight.acceptedTaskIds],
        sourceSha256: request.preflight.sourceSha256,
      },
    });
    const details = result.details as {
      claimed?: ReadonlyArray<{ taskId: string }>;
      alreadyClaimed?: ReadonlyArray<{ taskId: string }>;
    };
    return {
      claimed: (details.claimed ?? []).map((entry) => entry.taskId),
      alreadyClaimed: (details.alreadyClaimed ?? []).map((entry) => entry.taskId),
    };
  };
}

/**
 * Run one Pi dispatch round end to end: discover candidates from the snapshot,
 * stop unless the round is authorized, preflight the declared files inside the
 * project, claim the accepted stable IDs and dispatch each claimed task once in
 * its own isolated workspace. Without authorization nothing is claimed or
 * started; the result carries the candidate list and the missing authorization.
 */
export function runPiOrgTaskDispatchFlow(
  request: PiOrgTaskDispatchFlowRequest,
  deps: PiOrgTaskDispatchFlowDeps
): Promise<OrgTaskDispatchFlowResult> {
  return runOrgTaskDispatchFlow(
    {
      snapshot: request.snapshot,
      authorized: request.authorized,
      candidates: request.candidates,
      occupiedFiles: request.occupiedFiles,
    },
    {
      preflight: (input) => preflightPiOrgTaskDispatch({ projectPath: request.projectPath, ...input }),
      claim: deps.claim ?? createOrgTaskDispatchClaim(request.taskSourcePath),
      bindWorkspace: deps.bindWorkspace,
      dispatch: deps.dispatch,
      clock: deps.clock,
    }
  );
}

/** Render the self-contained, zero-dependency Pi extension source for a project. */
export function renderPiExtensionSource(): string {
  return `${PI_MANAGED_EXTENSION_HEADER}
import { execFile } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { SessionManager } from '@earendil-works/pi-coding-agent';

const execFileAsync = promisify(execFile);

export interface PiToolContent {
  type: 'text';
  text: string;
}

export interface PiToolResult {
  content: PiToolContent[];
  details?: unknown;
  terminate?: boolean;
}

export interface PiExtensionContext {
  cwd?: string;
  hasUI?: boolean;
  isIdle?: () => boolean;
  sessionManager?: PiSessionManagerView;
  ui?: {
    notify?: (message: string, level?: 'info' | 'warning' | 'error') => void;
    confirm?: (title: string, message: string, options?: { signal?: AbortSignal }) => Promise<boolean>;
    select?: (title: string, options: string[], opts?: Record<string, unknown>) => Promise<string | undefined>;
  };
}

export interface PiSessionManagerView {
  getSessionFile?: () => string | undefined;
  getSessionId?: () => string;
  getCwd?: () => string;
  getLeafId?: () => string | null;
  getBranch?: () => Array<Record<string, unknown>>;
}

export interface PiReplacementContext extends PiExtensionContext {
  sendMessage?: (message: {
    customType: string;
    content: string;
    display?: boolean;
  }) => Promise<void> | void;
}

export interface PiCommandContext extends PiExtensionContext {
  waitForIdle?: () => Promise<void>;
  switchSession?: (
    sessionPath: string,
    options?: { withSession?: (ctx: PiReplacementContext) => Promise<void> }
  ) => Promise<{ cancelled?: boolean }>;
}

export interface PiCommandDefinition {
  description: string;
  handler: (args: string, ctx?: PiCommandContext) => Promise<void> | void;
}

export interface PiToolResultHookEvent {
  toolName?: string;
  input?: Record<string, unknown>;
  content?: PiToolContent[];
  isError?: boolean;
  aborted?: boolean;
}

export interface PiToolDefinition {
  name: string;
  label: string;
  description: string;
  executionMode?: 'parallel' | 'sequential';
  exposure?: 'direct' | 'model-only' | 'hidden';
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
  registerCommand?(name: string, definition: PiCommandDefinition): void;
  sendUserMessage?(content: string, options?: { expandPromptTemplates?: boolean }): void;
  on?(
    event: string,
    handler: (
      event: PiToolResultHookEvent,
      ctx?: PiExtensionContext
    ) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void
  ): void;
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

function optionalRecord(
  params: Record<string, unknown>,
  field: string
): Record<string, unknown> | undefined {
  const value = params[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new OpenSpecCliError(
      'invalid_tool_input',
      \`Parameter "\${field}" must be an object.\`
    );
  }
  return value as Record<string, unknown>;
}

function splitCommandArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;
  for (const ch of input.trim()) {
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\\\' && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\\s/u.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    args.push(current);
  }
  return args;
}

async function runOpenSpecText(
  args: readonly string[],
  options: { cwd: string; signal?: AbortSignal }
): Promise<string> {
  const { bin, prefixArgs } = resolveOpenSpecCommand();
  try {
    const { stdout } = await execFileAsync(bin, [...prefixArgs, ...args], {
      cwd: options.cwd,
      env: process.env,
      signal: options.signal,
      windowsHide: true,
    });
    return stdout.trim();
  } catch (error) {
    const failed = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    if (typeof failed.code === 'number') {
      throw parseCliError(failed.stdout ?? '', failed.stderr ?? '', failed.code);
    }
    throw new OpenSpecCliError('cli_spawn_failed', failed.message ?? String(error), {
      stderr: failed.stderr,
    });
  }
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
    Array.isArray(parsed.itemFindings) ||
    (parsed.acquired === false && typeof parsed.conflict === 'object' && parsed.conflict !== null)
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

interface SwitchTargetInfo {
  readonly path: string;
  readonly source?: string;
  readonly branch?: string;
  readonly head?: string;
}

function readStringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function toSwitchTarget(payload: Record<string, unknown>): SwitchTargetInfo {
  const raw = payload.target;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('OpenSpec did not return a worktree target for this switch.');
  }
  const record = raw as Record<string, unknown>;
  const targetPath = readStringField(record, 'path');
  if (!targetPath) throw new Error('OpenSpec returned a worktree target without a path.');
  const meta =
    record.record && typeof record.record === 'object' && !Array.isArray(record.record)
      ? (record.record as Record<string, unknown>)
      : {};
  return {
    path: targetPath,
    source: readStringField(record, 'source'),
    branch: readStringField(meta, 'branch'),
    head: readStringField(meta, 'head'),
  };
}

function samePath(left: string, right: string): boolean {
  if (path.resolve(left) === path.resolve(right)) return true;
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return false;
  }
}

async function resolveWorktreeTarget(
  selector: string,
  cwd: string,
  signal?: AbortSignal
): Promise<SwitchTargetInfo> {
  const payload = await runOpenSpecJson(['worktree', 'switch', selector, '--json'], { cwd, signal });
  return toSwitchTarget(payload);
}

interface PendingSwitch {
  readonly nonce: string;
  readonly target: SwitchTargetInfo;
  readonly sessionId?: string;
  readonly generation: number;
}

interface SwitchState {
  pending?: PendingSwitch;
  dispatching: boolean;
  mutationInFlight: boolean;
  generation: number;
}

const switchState: SwitchState = { dispatching: false, mutationInFlight: false, generation: 0 };

function resetSwitchState(): void {
  switchState.generation += 1;
  switchState.pending = undefined;
  switchState.dispatching = false;
  switchState.mutationInFlight = false;
}

function assertSwitchGeneration(token: number): void {
  if (token !== switchState.generation) {
    throw new Error('Pi session changed while the switch was pending; request it again from the current workspace.');
  }
}

function assertSwitchIdle(): void {
  if (switchState.pending || switchState.dispatching || switchState.mutationInFlight) {
    throw new Error('A worktree operation is already pending.');
  }
}

async function confirmSwitchTarget(
  ctx: PiExtensionContext | undefined,
  target: SwitchTargetInfo,
  sharing?: string
): Promise<boolean> {
  if (!ctx || ctx.hasUI === false) {
    throw new Error('Switching the Pi session needs an interactive session; run openspec worktree switch for the target path.');
  }
  const confirm = ctx.ui?.confirm;
  if (typeof confirm !== 'function') {
    throw new Error('This Pi host cannot show a confirmation dialog; run openspec worktree switch for the target path.');
  }
  const lines = [
    'After this reply the conversation moves to the target worktree. No worktree is created and no file or branch is modified.',
    'Current: ' + (target.source ?? 'unknown'),
    'Target: ' + target.path,
    'Branch: ' + (target.branch ?? 'detached HEAD'),
    'Commit: ' + (target.head ?? 'unknown'),
    ...(sharing === undefined ? [] : [sharing]),
  ];
  return (await confirm('Switch the Pi session?', lines.join('\\n'))) === true;
}

function prepareTargetSession(target: SwitchTargetInfo, ctx: PiCommandContext): string {
  const sessionApi = SessionManager as unknown as Record<string, unknown>;
  if (typeof sessionApi.create !== 'function' || typeof sessionApi.open !== 'function') {
    throw new Error('This Pi version does not expose SessionManager.create/open; update Pi to switch worktrees.');
  }
  const manager = ctx.sessionManager;
  const parentFile = manager?.getSessionFile?.() ?? undefined;
  const branch = manager?.getBranch?.() ?? [];
  const leaf = manager?.getLeafId?.() ?? null;
  const created = SessionManager.create(
    target.path,
    undefined,
    parentFile ? { parentSession: parentFile } : undefined
  );
  const file = created.getSessionFile();
  const header = created.getHeader();
  if (!file || !header) throw new Error('Pi could not prepare a session file for the target worktree.');
  const lines = [header, ...branch].map((entry) => JSON.stringify(entry));
  writeFileSync(file, lines.join('\\n') + '\\n', { flag: 'wx', mode: 0o600 });
  const verified = SessionManager.open(file);
  if (!samePath(String(verified.getCwd()), target.path)) {
    throw new Error('Target session cwd mismatch; retained ' + file + ' for inspection.');
  }
  if ((verified.getLeafId() ?? null) !== leaf) {
    throw new Error('Target session branch mismatch; retained ' + file + ' for inspection.');
  }
  return file;
}

async function switchIntoWorktree(ctx: PiCommandContext, target: SwitchTargetInfo): Promise<void> {
  if (typeof ctx.switchSession !== 'function') {
    throw new Error('This Pi host cannot replace the session; run /worktree switch in an interactive Pi session.');
  }
  const file = prepareTargetSession(target, ctx);
  const result = await ctx.switchSession(file, {
    withSession: async (replacement) => {
      if (replacement.cwd && !samePath(replacement.cwd, target.path)) {
        throw new Error('Pi opened a different workspace than the confirmed target.');
      }
      replacement.ui?.notify?.(
        'Switched to ' + target.path + '. Reassess OpenSpec in this session before writing.',
        'info'
      );
      if (typeof replacement.sendMessage === 'function') {
        await replacement.sendMessage({
          customType: 'worktree-workspace-changed',
          display: false,
          content:
            'Pi switched to ' + target.path + '. Reassess OpenSpec in this session before creating proposal files.',
        });
      }
    },
  });
  if (result && result.cancelled === true) {
    throw new Error('Switch cancelled; the prepared session file was kept at ' + file + '.');
  }
}

function queuedSwitchResult(target: SwitchTargetInfo): PiToolResult {
  return {
    content: [
      {
        type: 'text',
        text:
          'Switch queued for ' + target.path + '. Stop here; the session is replaced after this reply.',
      },
    ],
    details: { state: 'queued', target: target.path, branch: target.branch, head: target.head },
    terminate: true,
  };
}

interface SharingReport {
  readonly state: string;
  readonly peers: ReadonlyArray<{ readonly agent: string; readonly source?: string; readonly status?: string }>;
  readonly peerCount: number;
  readonly brief?: string;
}

let sharingNotice: string | undefined;
let sharingInjected = false;

function sharingSelfAddress(): string | undefined {
  const candidates = ['HC_TERMINAL_ID', 'HERDR_PANE_ID', 'ORCA_AGENT_SESSION_ID'];
  for (const name of candidates) {
    const value = process.env[name];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

async function observeSharing(cwd: string): Promise<SharingReport | undefined> {
  const args = ['worktree', 'agents', '--json'];
  const self = sharingSelfAddress();
  if (self !== undefined) args.push('--self-address', self);
  try {
    const payload = await runOpenSpecJson(args, { cwd });
    const observation = payload.observation && typeof payload.observation === 'object'
      ? (payload.observation as Record<string, unknown>)
      : {};
    const peers = Array.isArray(payload.peers) ? payload.peers : [];
    return {
      state: typeof observation.state === 'string' ? observation.state : 'unknown',
      peerCount: typeof payload.peerCount === 'number' ? payload.peerCount : peers.length,
      peers: peers as SharingReport['peers'],
      ...(typeof payload.brief === 'string' ? { brief: payload.brief } : {}),
    };
  } catch {
    return { state: 'unknown', peerCount: 0, peers: [] };
  }
}

function describeSharing(report: SharingReport | undefined): string | undefined {
  if (!report) {
    return 'Visible-assistant observation is unavailable for this checkout; that is not proof the directory is free. Run openspec worktree agents before editing if another assistant may be sharing it.';
  }
  if (report.peerCount > 0) {
    const detail = report.peers
      .slice(0, 3)
      .map((peer) => peer.agent + (peer.source ? '@' + peer.source : '') + (peer.status === 'working' ? ' (working)' : ''))
      .join('、');
    return (
      'Another ' + report.peerCount + ' visible assistant(s) share this worktree: ' + detail + '. ' +
      'Visibility is not proof of who is writing; confirm with the user before editing shared files.'
    );
  }
  if (report.state === 'unknown') {
    return 'Visible-assistant observation is unavailable for this checkout; that is not proof the directory is free.';
  }
  // observed or partial with no peers: stay quiet instead of repeating coverage notes every session.
  return undefined;
}

async function runWorktreeSwitchCommand(
  ctx: PiCommandContext | undefined,
  rawSelector: string
): Promise<void> {
  if (!ctx) throw new Error('The switch needs a Pi command context.');
  assertSwitchIdle();
  const cwd = resolveWorkingDir({}, ctx);
  let selector = rawSelector;
  if (!selector) {
    const listing = await runOpenSpecJson(['worktree', 'list', '--json'], { cwd });
    const rows = Array.isArray(listing.worktrees) ? listing.worktrees : [];
    const entries = rows.filter((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
      const record = row as Record<string, unknown>;
      return record.current !== true && typeof record.path === 'string';
    });
    if (entries.length === 0) {
      ctx.ui?.notify?.('No other registered worktree to switch to.', 'info');
      return;
    }
    const labels = entries.map((row) => {
      const record = row as Record<string, unknown>;
      return String(record.branch ?? 'detached') + ' / ' + String(record.path);
    });
    const choose = ctx.ui?.select;
    const chosen = typeof choose === 'function' ? await choose('Switch to worktree', labels) : undefined;
    if (!chosen) return;
    const index = labels.indexOf(chosen);
    if (index < 0) return;
    selector = String((entries[index] as Record<string, unknown>).path);
  }
  const generation = switchState.generation;
  const target = await resolveWorktreeTarget(selector, cwd);
  if (samePath(target.path, cwd)) {
    ctx.ui?.notify?.('Already in ' + target.path + '.', 'info');
    return;
  }
  const sharingReport = await observeSharing(target.path);
  const sharing = describeSharing(sharingReport);
  if (sharingReport.peerCount > 0 && ctx.ui?.confirm) {
    const proceed = await ctx.ui.confirm('Target worktree is shared', sharing + '\\nSwitch anyway?');
    if (!proceed) {
      ctx.ui?.notify?.('Switch cancelled; nothing was changed.', 'info');
      return;
    }
  }
  if (!(await confirmSwitchTarget(ctx, target, sharing))) {
    ctx.ui?.notify?.('Switch cancelled; nothing was changed.', 'info');
    return;
  }
  const confirmed = await resolveWorktreeTarget(target.path, cwd);
  if (JSON.stringify(confirmed) !== JSON.stringify(target)) {
    throw new Error('Worktree target changed after confirmation; select it again.');
  }
  assertSwitchGeneration(generation);
  switchState.mutationInFlight = true;
  try {
    await switchIntoWorktree(ctx, target);
  } finally {
    switchState.mutationInFlight = false;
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
      'Find the next Org task, list every ready leaf candidate of the current graph snapshot, or explicitly start the next task and return any execution guidance.',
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

  pi.registerTool({
    name: 'worktree_list',
    label: 'Worktree List',
    description: 'List registered Git worktrees and clean/dirty states via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        detailed: { type: 'boolean', description: 'Include full paths, HEAD commits, and diagnostics.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const args = ['worktree', 'list'];
      if (params.detailed === true) args.push('--detailed');
      args.push('--json');
      const payload = await runOpenSpecJson(args, { cwd: resolveWorkingDir(params, ctx), signal });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'worktree_add',
    label: 'Worktree Add',
    description: 'Plan or create an isolated feat/<name> Git worktree via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'Kebab-case task name (without feat/ prefix).' },
        root: { type: 'string', description: 'Explicit worktree root (highest priority).' },
        change: { type: 'string', description: 'Bind the worktree to an OpenSpec change.' },
        preset: { type: 'string', description: 'Project remote preset used to initialize bindings.' },
        startPoint: { type: 'string', description: 'Optional Git start ref or commit.' },
        preview: { type: 'boolean', description: 'Preview plan without modifying Git.' },
        confirm: { type: 'boolean', description: 'Explicit confirmation to create the worktree.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const args = ['worktree', 'add', requireNonEmptyString(params, 'name')];
      const root = optionalString(params, 'root');
      const change = optionalString(params, 'change');
      const preset = optionalString(params, 'preset');
      const startPoint = optionalString(params, 'startPoint');
      if (root !== undefined) args.push('--root', root);
      if (change !== undefined) args.push('--change', change);
      if (preset !== undefined) args.push('--preset', preset);
      if (startPoint !== undefined) args.push('--start-point', startPoint);
      if (params.preview === true) args.push('--preview');
      if (params.confirm === true) args.push('--yes');
      args.push('--json');
      const payload = await runOpenSpecJson(args, { cwd: resolveWorkingDir(params, ctx), signal });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'worktree_remove',
    label: 'Worktree Remove',
    description: 'Preview or safely remove a local or paired Git worktree via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['target'],
      properties: {
        target: { type: 'string', description: 'Exact branch name or absolute worktree path.' },
        keepBranch: { type: 'boolean', description: 'Retain branch after worktree removal.' },
        targetBranch: { type: 'string', description: 'Closeout target branch for paired removal.' },
        recordPath: { type: 'string', description: 'Closeout evidence path inside main checkout.' },
        retainRemote: { type: 'boolean', description: 'Explicitly confirm retaining remote checkout.' },
        preview: { type: 'boolean', description: 'Preview removal checks without modifying Git.' },
        confirm: { type: 'boolean', description: 'Explicit confirmation to remove worktree.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const args = ['worktree', 'remove', requireNonEmptyString(params, 'target')];
      const targetBranch = optionalString(params, 'targetBranch');
      const recordPath = optionalString(params, 'recordPath');
      if (params.keepBranch === true) args.push('--keep-branch');
      if (targetBranch !== undefined) args.push('--target-branch', targetBranch);
      if (recordPath !== undefined) args.push('--record-path', recordPath);
      if (params.retainRemote === true) args.push('--retain-remote');
      if (params.preview === true) args.push('--preview');
      if (params.confirm === true) args.push('--yes');
      args.push('--json');
      const payload = await runOpenSpecJson(args, { cwd: resolveWorkingDir(params, ctx), signal });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'worktree_remove_batch',
    label: 'Worktree Remove Batch',
    description: 'Preview or remove 2-10 unmanaged/unpaired local worktrees via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['targets'],
      properties: {
        targets: { type: 'array', items: { type: 'string' }, description: '2-10 exact branch names or paths.' },
        reason: { type: 'string', description: 'Single-line cleanup reason.' },
        keepBranch: { type: 'boolean', description: 'Retain task branches.' },
        preview: { type: 'boolean', description: 'Preview blockers without removing.' },
        confirm: { type: 'boolean', description: 'Explicit confirmation to execute batch removal.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const targets = optionalStringArray(params, 'targets');
      if (!targets || targets.length < 2) {
        throw new OpenSpecCliError('invalid_tool_input', 'Parameter "targets" must contain at least 2 entries.');
      }
      const args = ['worktree', 'remove-batch', ...targets];
      const reason = optionalString(params, 'reason');
      if (reason !== undefined) args.push('--reason', reason);
      if (params.keepBranch === true) args.push('--keep-branch');
      if (params.preview === true) args.push('--preview');
      if (params.confirm === true) args.push('--yes');
      args.push('--json');
      const payload = await runOpenSpecJson(args, { cwd: resolveWorkingDir(params, ctx), signal });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'worktree_pairing_check',
    label: 'Worktree Pairing Check',
    description: 'Inspect local remote-pairing declarations or probe remote drift via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        target: { type: 'string', description: 'Optional branch or worktree path.' },
        all: { type: 'boolean', description: 'Inspect or probe all checkouts.' },
        remote: { type: 'string', description: 'Restrict checks to one named remote.' },
        probe: { type: 'boolean', description: 'Probe enrolled remote servers over SSH (requires confirm).' },
        confirm: { type: 'boolean', description: 'Confirm live SSH probe execution.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const args = ['worktree', 'pairing-check'];
      const target = optionalString(params, 'target');
      const remote = optionalString(params, 'remote');
      if (target !== undefined) args.push(target);
      if (params.all === true) args.push('--all');
      if (remote !== undefined) args.push('--remote', remote);
      if (params.probe === true) args.push('--probe');
      if (params.confirm === true) args.push('--yes');
      args.push('--json');
      const payload = await runOpenSpecJson(args, { cwd: resolveWorkingDir(params, ctx), signal });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'worktree_switch',
    label: 'Worktree Switch',
    executionMode: 'sequential',
    exposure: 'model-only',
    description:
      'Switch the current Pi session into an existing registered worktree after explicit approval. The conversation branch is copied to the target worktree and the target becomes the new working directory; the original session is kept. The switch runs after this reply settles, so stop after calling it. For the plain path or an Orca handoff use openspec worktree switch instead.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['target'],
      properties: {
        target: { type: 'string', description: 'Exact registered branch or absolute path from worktree_list.' },
        allowBusy: { type: 'boolean', description: 'Switch even when the target worktree already has other visible assistants.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      assertSwitchIdle();
      const cwd = resolveWorkingDir(params, ctx);
      const generation = switchState.generation;
      const target = await resolveWorktreeTarget(requireNonEmptyString(params, 'target'), cwd, signal);
      if (samePath(target.path, cwd)) {
        return formatToolResult({ state: 'current', message: 'Already in ' + target.path + '.' });
      }
      const sharingReport = await observeSharing(target.path);
      const sharing = describeSharing(sharingReport);
      if (sharingReport.peerCount > 0 && params.allowBusy !== true) {
        return formatToolResult({
          state: 'shared',
          target: target.path,
          message: sharing + ' Confirm with the user, then retry with allowBusy: true to switch anyway.',
        });
      }
      if (!(await confirmSwitchTarget(ctx, target, sharing))) {
        return formatToolResult({ state: 'cancelled', message: 'Switch cancelled; nothing was changed.' });
      }
      const confirmed = await resolveWorktreeTarget(target.path, cwd, signal);
      if (JSON.stringify(confirmed) !== JSON.stringify(target)) {
        throw new Error('Worktree target changed after confirmation; select it again.');
      }
      assertSwitchGeneration(generation);
      switchState.pending = {
        nonce: randomUUID(),
        target,
        sessionId: ctx?.sessionManager?.getSessionId?.(),
        generation,
      };
      return queuedSwitchResult(target);
    },
  });

  pi.registerTool({
    name: 'worktree_lease',
    label: 'Worktree Lease',
    description: 'Acquire, heartbeat, release, list, or prune host-neutral worktree leases via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['acquire', 'heartbeat', 'release', 'list', 'prune'], description: 'Lease operation.' },
        sessionId: { type: 'string', description: 'Caller session identifier.' },
        agent: { type: 'string', description: 'Agent name recorded on the lease.' },
        host: { type: 'string', description: 'Host name recorded on the lease.' },
        pid: { type: 'integer', minimum: 1, description: 'Long-lived caller process id recorded on the lease.' },
        mode: { type: 'string', enum: ['read', 'write'], description: 'Lease mode.' },
        change: { type: 'string', description: 'Bound OpenSpec change.' },
        worktree: { type: 'string', description: 'Worktree path to lease (defaults to the current checkout).' },
        ttlMs: { type: 'integer', minimum: 1, description: 'Lease lifetime in milliseconds.' },
        singleWriter: { type: 'boolean', description: 'When false, allow a second active write lease.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const op = requireNonEmptyString(params, 'op');
      if (!['acquire', 'heartbeat', 'release', 'list', 'prune'].includes(op)) {
        throw new OpenSpecCliError(
          'invalid_tool_input',
          'Parameter "op" must be acquire, heartbeat, release, list, or prune.'
        );
      }
      const args = ['worktree', 'lease', op];
      const sessionId = optionalString(params, 'sessionId');
      const agent = optionalString(params, 'agent');
      const host = optionalString(params, 'host');
      const mode = optionalString(params, 'mode');
      const change = optionalString(params, 'change');
      const worktree = optionalString(params, 'worktree');
      if (sessionId !== undefined) args.push('--session-id', sessionId);
      if (agent !== undefined) args.push('--agent', agent);
      if (host !== undefined) args.push('--host', host);
      const pid = params.pid;
      if (pid !== undefined) {
        if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
          throw new OpenSpecCliError('invalid_tool_input', 'Parameter "pid" must be a positive integer.');
        }
        args.push('--pid', String(pid));
      } else if (op === 'acquire') {
        args.push('--pid', String(process.pid));
      }
      if (mode !== undefined) args.push('--mode', mode);
      if (change !== undefined) args.push('--change', change);
      if (worktree !== undefined) args.push('--worktree', worktree);
      const ttlMs = params.ttlMs;
      if (ttlMs !== undefined) {
        if (typeof ttlMs !== 'number' || !Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
          throw new OpenSpecCliError('invalid_tool_input', 'Parameter "ttlMs" must be a positive integer.');
        }
        args.push('--ttl-ms', String(ttlMs));
      }
      if (params.singleWriter === false) args.push('--no-single-writer');
      args.push('--json');
      const payload = await runOpenSpecJson(args, {
        cwd: resolveWorkingDir(params, ctx),
        signal,
        allowNonZeroJsonReport: true,
      });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'worktree_runtime',
    label: 'Worktree Runtime',
    description: 'Execute worktree runtime lifecycle actions (inspect, agents, remote-*, closeout, remove) via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', description: 'Runtime lifecycle action name.' },
        target: { type: 'string', description: 'Optional branch or worktree path.' },
        params: { type: 'object', description: 'Action-specific parameters object.' },
        root: { type: 'string', description: 'Optional action root parameter.' },
        change: { type: 'string', description: 'Optional bound change parameter.' },
        preset: { type: 'string', description: 'Optional remote preset parameter.' },
        format: { type: 'string', enum: ['bundle', 'orca'], description: 'Optional handoff format parameter.' },
        remote: { type: 'string', description: 'Select one named remote.' },
        all: { type: 'boolean', description: 'Run the action for every configured remote.' },
        preview: { type: 'boolean', description: 'Preview without mutating state.' },
        confirm: { type: 'boolean', description: 'Explicit confirmation for mutating runtime actions.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const args = ['worktree', 'runtime', requireNonEmptyString(params, 'action')];
      const target = optionalString(params, 'target');
      const root = optionalString(params, 'root');
      const change = optionalString(params, 'change');
      const preset = optionalString(params, 'preset');
      const format = optionalString(params, 'format');
      const remote = optionalString(params, 'remote');
      const extra = {
        ...(optionalRecord(params, 'params') ?? {}),
        ...(root !== undefined ? { root } : {}),
        ...(change !== undefined ? { change } : {}),
        ...(preset !== undefined ? { preset } : {}),
        ...(format !== undefined ? { format } : {}),
      };
      if (target !== undefined) args.push('--target', target);
      if (Object.keys(extra).length > 0) args.push('--params', JSON.stringify(extra));
      if (remote !== undefined) args.push('--remote', remote);
      if (params.all === true) args.push('--all');
      if (params.preview === true) args.push('--preview');
      if (params.confirm === true) args.push('--yes');
      args.push('--json');
      const payload = await runOpenSpecJson(args, { cwd: resolveWorkingDir(params, ctx), signal });
      return formatToolResult(payload);
    },
  });

  pi.registerTool({
    name: 'openspec_workspace',
    label: 'OpenSpec Workspace Gate',
    description: 'Run read-only proposal workspace preflight and agent observation via CLI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        intent: { type: 'string', enum: ['continuing', 'independent'], description: 'Proposal workspace intent.' },
        selfAddress: { type: 'string', description: 'Optional caller terminal/session address.' },
        cwd: { type: 'string', description: 'Optional working directory override.' },
      },
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const args = ['worktree', 'workspace'];
      const intent = optionalString(params, 'intent');
      const selfAddress = optionalString(params, 'selfAddress');
      if (intent !== undefined) args.push('--intent', intent);
      if (selfAddress !== undefined) args.push('--self-address', selfAddress);
      args.push('--json');
      const payload = await runOpenSpecJson(args, { cwd: resolveWorkingDir(params, ctx), signal });
      return formatToolResult(payload);
    },
  });

  if (typeof pi.registerCommand === 'function') {
    pi.registerCommand('worktree-switch-approved', {
      description: 'Internal dispatcher for an approved worktree switch; the target is fixed before dispatch.',
      async handler(rawArgs, ctx) {
        const nonce = rawArgs.trim();
        const pending = switchState.pending;
        if (!switchState.dispatching || !pending || pending.nonce !== nonce) return;
        if (pending.generation !== switchState.generation) {
          switchState.pending = undefined;
          switchState.dispatching = false;
          return;
        }
        const sessionId = ctx?.sessionManager?.getSessionId?.();
        if (pending.sessionId !== undefined && sessionId !== pending.sessionId) {
          switchState.pending = undefined;
          switchState.dispatching = false;
          return;
        }
        switchState.pending = undefined;
        try {
          if (!ctx) throw new Error('The switch needs a Pi command context.');
          if (typeof ctx.isIdle === 'function' && ctx.isIdle() !== true) {
            throw new Error('Pi is not idle; request the switch again.');
          }
          await switchIntoWorktree(ctx, pending.target);
        } catch (error) {
          ctx?.ui?.notify?.(error instanceof Error ? error.message : String(error), 'error');
        } finally {
          switchState.dispatching = false;
        }
      },
    });

    pi.registerCommand('worktree', {
      description:
        'Run OpenSpec Git worktree subcommands; "switch" replaces this Pi session after confirmation (list, add, remove, pairing-check, lease, runtime, workspace).',
      async handler(rawArgs, ctx) {
        const subArgs = splitCommandArgs(rawArgs);
        if (subArgs[0] === 'switch') {
          await runWorktreeSwitchCommand(ctx, subArgs.slice(1).join(' ').trim());
          return;
        }
        const cliArgs = ['worktree', ...(subArgs.length > 0 ? subArgs : ['list'])];
        const output = await runOpenSpecText(cliArgs, { cwd: resolveWorkingDir({}, ctx) });
        ctx?.ui?.notify?.(output || 'Done', 'info');
      },
    });
  }

  if (typeof pi.on === 'function') {
    pi.on('agent_settled', (event, ctx) => {
      if (event.aborted === true) {
        switchState.pending = undefined;
        switchState.dispatching = false;
        return;
      }
      const pending = switchState.pending;
      if (!pending || switchState.dispatching) return;
      if (pending.generation !== switchState.generation) {
        switchState.pending = undefined;
        return;
      }
      const sessionId = ctx?.sessionManager?.getSessionId?.();
      if (pending.sessionId !== undefined && sessionId !== pending.sessionId) return;
      if (typeof pi.sendUserMessage !== 'function') {
        switchState.pending = undefined;
        return;
      }
      switchState.dispatching = true;
      pi.sendUserMessage('/worktree-switch-approved ' + pending.nonce, { expandPromptTemplates: true });
    });

    pi.on('tool_call', () => {
      if (switchState.pending || switchState.dispatching) {
        return {
          block: true,
          reason: 'A worktree switch is queued; wait for the replacement session before using tools.',
          terminate: true,
        };
      }
      return undefined;
    });

    pi.on('session_start', async (_event, ctx) => {
      resetSwitchState();
      sharingNotice = undefined;
      sharingInjected = false;
      const report = await observeSharing(resolveWorkingDir({}, ctx));
      sharingNotice = describeSharing(report);
    });

    pi.on('before_agent_start', () => {
      if (sharingInjected || sharingNotice === undefined) return undefined;
      sharingInjected = true;
      return { message: { customType: 'openspec-agent-sharing', content: sharingNotice } };
    });

    pi.on('session_shutdown', () => {
      resetSwitchState();
    });

    pi.on('tool_result', async (event, ctx) => {
      if (event.isError === true) return;
      const commandText =
        typeof event.input?.command === 'string' ? event.input.command : undefined;
      if (!commandText || !/\\bopenspec\\s+archive\\b/u.test(commandText)) return;
      const reminder = await runOpenSpecJson(['worktree', 'archive-reminder', '--json'], {
        cwd: resolveWorkingDir({}, ctx),
      });
      if (reminder.remind === true && typeof reminder.message === 'string' && reminder.message.trim().length > 0) {
        return {
          content: [
            ...(Array.isArray(event.content) ? event.content : []),
            { type: 'text', text: \`\\n\${reminder.message}\` },
          ],
        };
      }
      return;
    });
  }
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
