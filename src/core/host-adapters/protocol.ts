import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  isStructuralOrgMutation,
  type OrgTaskMutation,
} from '../org-task-editor.js';

const execFileAsync = promisify(execFile);
const DEFAULT_CLI_BIN_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'bin',
  'tspec.js'
);

/** Raw stdout/stderr/exitCode captured from an OpenSpec CLI invocation. */
export interface HostAdapterCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Abstraction over executing the OpenSpec CLI so hosts share one boundary. */
export type HostAdapterCliExecutor = (
  args: readonly string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv }
) => Promise<HostAdapterCliResult>;

/** Explicit user approval or rejection bound to a structural mutation preview. */
export type HostAdapterApproval =
  | {
      decision: 'approved';
      previewHash: string;
    }
  | {
      decision: 'cancelled' | 'rejected';
      previewHash?: string;
      reason?: string;
    };

/** Interactive confirmation callback invoked with a rendered diff preview. */
export type HostAdapterConfirmationHandler = (
  preview: HostAdapterPreviewResult
) => Promise<HostAdapterApproval>;

/** Preview response returned by `tspec task <op> --preview --json`. */
export interface HostAdapterPreviewResult {
  change: string;
  operation: OrgTaskMutation['type'];
  preview: true;
  applied: false;
  snapshotHash: string;
  previewHash: string;
  summary: string;
  diff: string;
  details: Record<string, unknown>;
  sourcePath: string;
  root?: Record<string, unknown>;
}

/** Applied CLI mutation response or explicit non-mutating cancellation outcome. */
export type HostAdapterApplyResult =
  | {
      applied: true;
      cancelled: false;
      change: string;
      operation: OrgTaskMutation['type'];
      changed: boolean;
      snapshotHash: string;
      previewHash: string;
      summary: string;
      details: Record<string, unknown>;
      sourcePath: string;
      root?: Record<string, unknown>;
    }
  | {
      applied: false;
      cancelled: true;
      decision: 'cancelled' | 'rejected';
      previewHash?: string;
      reason?: string;
    };

/** Structured error preserving CLI diagnostic codes, remediation hints, and targets. */
export class HostAdapterProtocolError extends Error {
  readonly code: string;
  readonly fix?: string;
  readonly target?: string;
  readonly exitCode?: number;
  readonly stderr?: string;

  constructor(
    code: string,
    message: string,
    options: {
      fix?: string;
      target?: string;
      exitCode?: number;
      stderr?: string;
    } = {}
  ) {
    super(message);
    this.name = 'HostAdapterProtocolError';
    this.code = code;
    this.fix = options.fix;
    this.target = options.target;
    this.exitCode = options.exitCode;
    this.stderr = options.stderr;
  }
}

/** Create the default child-process CLI executor targeting `bin/tspec.js`. */
export function createOpenSpecCliExecutor(
  options: { binPath?: string } = {}
): HostAdapterCliExecutor {
  const resolvedBinPath = path.resolve(options.binPath ?? DEFAULT_CLI_BIN_PATH);
  return async (args, execOptions) => {
    try {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        [resolvedBinPath, ...args],
        {
          cwd: execOptions.cwd,
          env: execOptions.env ? { ...process.env, ...execOptions.env } : process.env,
          windowsHide: true,
        }
      );
      return { exitCode: 0, stdout, stderr };
    } catch (error) {
      const failed = error as {
        code?: number | string;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      if (typeof failed.code === 'number') {
        return {
          exitCode: failed.code,
          stdout: failed.stdout ?? '',
          stderr: failed.stderr ?? '',
        };
      }
      throw new HostAdapterProtocolError(
        'cli_spawn_failed',
        failed.message ?? String(error),
        { stderr: failed.stderr }
      );
    }
  };
}

function supportsPreviewFlags(operation: OrgTaskMutation['type']): boolean {
  return (
    operation === 'create' ||
    operation === 'edit' ||
    operation === 'remove' ||
    operation === 'reorder' ||
    operation === 'move' ||
    operation === 'split' ||
    operation === 'start' ||
    operation === 'cancel' ||
    operation === 'abort' ||
    operation === 'evidence' ||
    operation === 'submit' ||
    operation === 'accept' ||
    operation === 'reject' ||
    operation === 'reopen'
  );
}

/** Build exact `tspec task ... --json` CLI arguments for a typed mutation. */
export function buildOrgTaskMutationArgs(
  change: string,
  mutation: OrgTaskMutation,
  options: {
    store?: string;
    preview?: boolean;
    previewHash?: string;
  } = {}
): string[] {
  const args: string[] = ['task'];

  switch (mutation.type) {
    case 'create':
      args.push('create', '--id', mutation.id, '--title', mutation.title);
      if (mutation.description !== undefined) args.push('--description', mutation.description);
      if (mutation.criteria !== undefined) args.push('--criteria', mutation.criteria);
      if (mutation.dependsOn !== undefined) args.push('--depends-on', mutation.dependsOn.join(','));
      break;
    case 'edit':
      args.push('edit', mutation.taskId);
      if (mutation.title !== undefined) args.push('--title', mutation.title);
      if (mutation.description !== undefined) args.push('--description', mutation.description);
      if (mutation.criteria !== undefined) args.push('--criteria', mutation.criteria);
      if (mutation.dependsOn !== undefined) args.push('--depends-on', mutation.dependsOn.join(','));
      if (mutation.custom) {
        for (const section of mutation.custom) {
          args.push('--custom', `${section.title}=${section.content}`);
        }
      }
      break;
    case 'remove':
      args.push('remove', mutation.taskId);
      break;
    case 'reorder':
      args.push('reorder', ...mutation.taskIds);
      break;
    case 'move':
      args.push('move', mutation.taskId);
      if (mutation.position !== undefined) args.push('--position', mutation.position);
      if (mutation.before !== undefined) args.push('--before', mutation.before);
      if (mutation.after !== undefined) args.push('--after', mutation.after);
      break;
    case 'split':
      args.push('split', mutation.taskId, '--mode', mutation.mode);
      for (const redirect of mutation.redirects ?? []) args.push('--redirect', `${redirect.taskId}=${redirect.partIds.join(',')}`);
      for (const part of mutation.parts) {
        args.push('--into', JSON.stringify(part));
      }
      break;
    case 'evidence':
      args.push('evidence', mutation.taskId, '--result', mutation.result, '--body', mutation.body);
      if (mutation.summary !== undefined) args.push('--summary', mutation.summary);
      if (mutation.recordedAt !== undefined) args.push('--recorded-at', mutation.recordedAt);
      break;
    case 'start':
      args.push('start', mutation.taskId);
      break;
    case 'start-next':
      args.push('next', '--start');
      break;
    case 'cancel':
      args.push('cancel', mutation.taskId, '--reason', mutation.reason);
      break;
    case 'abort':
      args.push('abort', mutation.taskId, '--reason', mutation.reason);
      break;
    case 'submit':
      args.push('submit', mutation.taskId);
      break;
    case 'accept':
      args.push('accept', mutation.taskId, '--recorder', mutation.recorder);
      if (mutation.recordedAt !== undefined) args.push('--recorded-at', mutation.recordedAt);
      break;
    case 'reject':
      args.push(
        'reject',
        mutation.taskId,
        '--reason',
        mutation.reason,
        '--recorder',
        mutation.recorder
      );
      if (mutation.recordedAt !== undefined) args.push('--recorded-at', mutation.recordedAt);
      break;
    case 'reopen':
      args.push('reopen', mutation.taskId);
      if (mutation.reason !== undefined) args.push('--reason', mutation.reason);
      if (mutation.recordedAt !== undefined) args.push('--recorded-at', mutation.recordedAt);
      if (mutation.continue) args.push('--continue');
      break;
  }

  args.push('--change', change, '--json');
  if (options.store !== undefined && options.store.trim().length > 0) {
    args.push('--store', options.store);
  }
  if (supportsPreviewFlags(mutation.type)) {
    if (options.preview) {
      args.push('--preview');
    }
    if (options.previewHash !== undefined) {
      args.push('--preview-hash', options.previewHash);
    }
  }
  return args;
}

function parseJsonStatusError(
  result: HostAdapterCliResult
): HostAdapterProtocolError {
  const candidates = [result.stdout.trim(), result.stderr.trim()].filter(Boolean);
  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw) as {
        status?: Array<{ code?: string; message?: string; fix?: string; target?: string }>;
      };
      const first = parsed.status?.[0];
      if (first?.code && first.message) {
        return new HostAdapterProtocolError(first.code, first.message, {
          fix: first.fix,
          target: first.target,
          exitCode: result.exitCode,
          stderr: result.stderr || undefined,
        });
      }
    } catch {
      // Try next output stream or fall back to raw CLI failure below.
    }
  }

  const detail = result.stderr.trim() || result.stdout.trim() || `CLI exited with code ${result.exitCode}`;
  return new HostAdapterProtocolError('cli_execution_failed', detail, {
    exitCode: result.exitCode,
    stderr: result.stderr || undefined,
  });
}

/** Execute an OpenSpec CLI command with `--json` semantics and preserve structured failures. */
export async function executeCliJsonCommand<T>(
  args: readonly string[],
  options: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
    executor?: HostAdapterCliExecutor;
  }
): Promise<T> {
  const executor = options.executor ?? createOpenSpecCliExecutor();
  const result = await executor(args, { cwd: options.cwd, env: options.env });
  if (result.exitCode !== 0) {
    throw parseJsonStatusError(result);
  }

  const raw = result.stdout.trim();
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    throw new HostAdapterProtocolError(
      'invalid_cli_json',
      `Failed to parse CLI JSON output: ${error instanceof Error ? error.message : String(error)}`,
      { stderr: result.stderr || undefined }
    );
  }
}

/** Generate a non-mutating preview and snapshot binding hashes for an Org task mutation. */
export async function previewOrgTaskMutation(request: {
  cwd: string;
  change: string;
  mutation: OrgTaskMutation;
  store?: string;
  env?: NodeJS.ProcessEnv;
  executor?: HostAdapterCliExecutor;
}): Promise<HostAdapterPreviewResult> {
  if (!supportsPreviewFlags(request.mutation.type)) {
    throw new HostAdapterProtocolError(
      'unsupported_preview_operation',
      `Operation '${request.mutation.type}' does not support preview confirmation flags.`
    );
  }

  const args = buildOrgTaskMutationArgs(request.change, request.mutation, {
    store: request.store,
    preview: true,
  });
  const response = await executeCliJsonCommand<HostAdapterPreviewResult>(args, {
    cwd: request.cwd,
    env: request.env,
    executor: request.executor,
  });

  if (
    response.preview !== true ||
    response.applied !== false ||
    typeof response.previewHash !== 'string' ||
    response.previewHash.length === 0 ||
    typeof response.snapshotHash !== 'string' ||
    response.snapshotHash.length === 0
  ) {
    throw new HostAdapterProtocolError(
      'invalid_preview_response',
      'CLI preview response did not return valid preview, snapshotHash, and previewHash fields.'
    );
  }

  return response;
}

/**
 * Directly execute an Org task mutation without human confirmation prompts,
 * for automated hosts (e.g., Pi extension).
 * Passes optional `previewHash` so optimistic concurrency checks still apply.
 */
export async function executeOrgTaskMutation(request: {
  cwd: string;
  change: string;
  mutation: OrgTaskMutation;
  previewHash?: string;
  store?: string;
  env?: NodeJS.ProcessEnv;
  executor?: HostAdapterCliExecutor;
}): Promise<Extract<HostAdapterApplyResult, { applied: true }>> {
  const previewHash = request.previewHash?.trim() || undefined;
  const args = buildOrgTaskMutationArgs(request.change, request.mutation, {
    store: request.store,
    ...(previewHash !== undefined ? { previewHash } : {}),
  });
  const response = await executeCliJsonCommand<{
    change: string;
    operation: OrgTaskMutation['type'];
    applied: boolean;
    changed: boolean;
    snapshotHash: string;
    previewHash: string;
    summary: string;
    details: Record<string, unknown>;
    sourcePath: string;
    root?: Record<string, unknown>;
  }>(args, {
    cwd: request.cwd,
    env: request.env,
    executor: request.executor,
  });

  return {
    applied: true,
    cancelled: false,
    change: response.change,
    operation: response.operation,
    changed: response.changed,
    snapshotHash: response.snapshotHash,
    previewHash: response.previewHash,
    summary: response.summary,
    details: response.details,
    sourcePath: response.sourcePath,
    ...(response.root !== undefined ? { root: response.root } : {}),
  };
}

/**
 * Apply an Org task mutation only after checking explicit user approval.
 * Structural mutations require both `decision: 'approved'` and a matching `previewHash`.
 */
export async function applyOrgTaskMutationWithApproval(request: {
  cwd: string;
  change: string;
  mutation: OrgTaskMutation;
  approval?: HostAdapterApproval;
  store?: string;
  env?: NodeJS.ProcessEnv;
  executor?: HostAdapterCliExecutor;
}): Promise<HostAdapterApplyResult> {
  const { approval } = request;
  if (approval?.decision === 'cancelled' || approval?.decision === 'rejected') {
    return {
      applied: false,
      cancelled: true,
      decision: approval.decision,
      ...(approval.previewHash !== undefined ? { previewHash: approval.previewHash } : {}),
      ...(approval.reason !== undefined ? { reason: approval.reason } : {}),
    };
  }

  const structural = isStructuralOrgMutation(request.mutation.type);
  if (structural) {
    const approvedHash =
      approval?.decision === 'approved' ? approval.previewHash.trim() : '';
    if (!approvedHash) {
      throw new HostAdapterProtocolError(
        'approval_required',
        `Structural Org task mutation '${request.mutation.type}' requires an explicit 'approved' decision and non-empty previewHash.`,
        { fix: 'Request preview first, obtain real user confirmation, then pass { decision: "approved", previewHash }.' }
      );
    }
  }

  const previewHash =
    approval?.decision === 'approved' ? approval.previewHash.trim() : undefined;
  return executeOrgTaskMutation({
    cwd: request.cwd,
    change: request.change,
    mutation: request.mutation,
    ...(previewHash !== undefined ? { previewHash } : {}),
    store: request.store,
    env: request.env,
    executor: request.executor,
  });
}

/**
 * Single-call interactive orchestrator for interactive hosts (e.g., Pi and Emacs):
 * generates a fresh preview, requests real user confirmation, verifies the confirmed
 * previewHash and any pre-apply host/session guard, then delegates to CLI apply.
 * Structural approvals are never cached or reused across calls.
 */
export async function executeOrgTaskMutationInteractive(request: {
  cwd: string;
  change: string;
  mutation: OrgTaskMutation;
  confirm: HostAdapterConfirmationHandler;
  verifyBeforeApply?: () => Promise<void> | void;
  store?: string;
  env?: NodeJS.ProcessEnv;
  executor?: HostAdapterCliExecutor;
}): Promise<HostAdapterApplyResult> {
  const preview = await previewOrgTaskMutation({
    cwd: request.cwd,
    change: request.change,
    mutation: request.mutation,
    store: request.store,
    env: request.env,
    executor: request.executor,
  });

  const approval = await request.confirm(preview);
  if (approval.decision === 'cancelled' || approval.decision === 'rejected') {
    return {
      applied: false,
      cancelled: true,
      decision: approval.decision,
      previewHash: approval.previewHash ?? preview.previewHash,
      ...(approval.reason !== undefined ? { reason: approval.reason } : {}),
    };
  }

  const confirmedHash =
    approval.decision === 'approved' ? approval.previewHash.trim() : '';
  if (!confirmedHash) {
    throw new HostAdapterProtocolError(
      'approval_required',
      `Structural Org task mutation '${request.mutation.type}' requires an explicit 'approved' decision and non-empty previewHash.`,
      { fix: 'Confirm the active preview diff and pass { decision: "approved", previewHash }.' }
    );
  }
  if (confirmedHash !== preview.previewHash) {
    throw new HostAdapterProtocolError(
      'preview_hash_mismatch',
      'Confirmed previewHash does not match the active preview.',
      { fix: 'Re-run preview and confirm the current diff.' }
    );
  }

  if (request.verifyBeforeApply) {
    await request.verifyBeforeApply();
  }

  return applyOrgTaskMutationWithApproval({
    cwd: request.cwd,
    change: request.change,
    mutation: request.mutation,
    approval: { decision: 'approved', previewHash: preview.previewHash },
    store: request.store,
    env: request.env,
    executor: request.executor,
  });
}
