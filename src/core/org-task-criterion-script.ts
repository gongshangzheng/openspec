import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants as fsConstants, promises as fs, type Stats } from 'node:fs';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  parseCriterionVerifier,
  parseStrictJsonObject,
  type OrgTaskCriterion,
} from './parsers/org-task-criterion.js';
import { appendOrgTaskEvidence } from './parsers/org-task-criterion-writer.js';
import { parseOrgTasksDocument } from './parsers/org-tasks.js';

export const CRITERION_SCRIPT_VERDICTS = ['pass', 'fail', 'review'] as const;
export type CriterionScriptVerdict = (typeof CRITERION_SCRIPT_VERDICTS)[number];

export const DEFAULT_SCRIPT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

const SCRIPT_VERDICT_SET: ReadonlySet<string> = new Set(CRITERION_SCRIPT_VERDICTS);
const ALLOWED_OUTPUT_KEYS: ReadonlySet<string> = new Set(['verdict', 'evidence']);
const SHELL_METACHAR_PATTERN = /[;&|`$()<>"'\s]/;
const ISOLATED_ENV_ALLOWLIST = ['PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'SystemRoot', 'PATHEXT'] as const;

export type CriterionScriptPathErrorCode =
  | 'invalid_script_path'
  | 'script_missing'
  | 'script_not_file'
  | 'script_symlink_escape'
  | 'script_version_mismatch';

export class CriterionScriptPathError extends Error {
  readonly code: CriterionScriptPathErrorCode;

  constructor(code: CriterionScriptPathErrorCode, message: string) {
    super(message);
    this.name = 'CriterionScriptPathError';
    this.code = code;
  }
}

export interface ResolvedCriterionScript {
  readonly absolutePath: string;
  readonly scriptsDir: string;
  readonly relativePath: string;
  readonly version: string;
  readonly size: number;
}

export type CriterionScriptExecutionErrorCode =
  | CriterionScriptPathErrorCode
  | 'trust_boundary_missing'
  | 'invalid_worktree_root'
  | 'invalid_criterion_input'
  | 'script_spawn_failed'
  | 'script_nonzero_exit'
  | 'script_signal_exit'
  | 'script_timeout'
  | 'script_output_limit_exceeded'
  | 'invalid_script_output'
  | 'unexpected_output_field'
  | 'invalid_verdict'
  | 'invalid_evidence';

export interface CriterionScriptExecutionBoundary {
  readonly authorized: boolean;
  readonly isolated: boolean;
  readonly worktreeRoot: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes?: number;
}

export type ParsedCriterionScriptOutput =
  | {
      readonly ok: true;
      readonly verdict: CriterionScriptVerdict;
      readonly evidence: string;
    }
  | {
      readonly ok: false;
      readonly errorCode:
        | 'invalid_script_output'
        | 'unexpected_output_field'
        | 'invalid_verdict'
        | 'invalid_evidence';
      readonly message: string;
    };

export interface CriterionScriptVerdictResult {
  readonly kind: 'verdict';
  readonly criterionId: string;
  readonly criterionSlug: string;
  readonly scriptPath: string;
  readonly scriptVersion: string;
  readonly inputSha256: string | null;
  readonly verdict: CriterionScriptVerdict;
  readonly evidence: string;
  readonly stderr: string;
  readonly exitCode: 0;
}

export interface CriterionScriptExecutionErrorResult {
  readonly kind: 'execution_error';
  readonly criterionId: string;
  readonly criterionSlug: string;
  readonly scriptPath: string;
  readonly scriptVersion: string | null;
  readonly inputSha256: string | null;
  readonly errorCode: CriterionScriptExecutionErrorCode;
  readonly message: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export type CriterionScriptExecutionResult =
  | CriterionScriptVerdictResult
  | CriterionScriptExecutionErrorResult;

export interface SavedCriterionScriptEvidence {
  readonly criterionId: string;
  readonly criterionSlug: string;
  readonly scriptPath: string;
  readonly scriptVersion: string;
  readonly inputSha256: string | null;
  readonly verdict: CriterionScriptVerdict;
  readonly evidenceId: string;
  readonly evidenceSlug: string;
  readonly stderr: string;
  readonly recordedAt: string;
}

export type CriterionSettlementOutcome =
  | 'empty_criteria'
  | 'failed'
  | 'execution_blocked'
  | 'awaiting_judgment'
  | 'passed';

export type CriterionSettlementTaskState = 'DOING' | 'VERIFY' | 'DONE';

export interface CriterionSettlementSummary {
  readonly outcome: CriterionSettlementOutcome;
  readonly taskState: CriterionSettlementTaskState;
  readonly dispatchVerifier: boolean;
  readonly passedCriterionIds: readonly string[];
  readonly failedCriterionIds: readonly string[];
  readonly blockedCriterionIds: readonly string[];
  readonly pendingJudgmentCriterionIds: readonly string[];
  readonly reason: string;
}

export interface SettleTaskCriterionScriptsInput {
  readonly content: string;
  readonly sourcePath: string;
  readonly taskId: string;
  readonly changeDir: string;
  readonly boundary: CriterionScriptExecutionBoundary;
  readonly expectedVersions?: Readonly<Record<string, string>>;
  readonly recordedAt?: string;
}

export interface SettleTaskCriterionScriptsResult {
  readonly taskId: string;
  readonly content: string;
  readonly criteriaResults: readonly CriterionScriptExecutionResult[];
  readonly savedEvidences: readonly SavedCriterionScriptEvidence[];
  readonly summary: CriterionSettlementSummary;
}

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function isErrnoCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === code;
}

function isStrictlyInside(parentDir: string, candidatePath: string): boolean {
  const relative = path.relative(parentDir, candidatePath);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function validatePositiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer.`);
  }
  return value;
}

function buildIsolatedScriptEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ISOLATED_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function serializeCriterionInput(
  input: Record<string, unknown> | undefined
): { readonly buffer: Buffer | null; readonly sha256: string | null } {
  if (input === undefined) return { buffer: null, sha256: null };
  const serialized = JSON.stringify(input);
  if (typeof serialized !== 'string') {
    throw new Error('Criterion INPUT must serialize to a JSON object.');
  }
  parseStrictJsonObject(serialized);
  const buffer = Buffer.from(serialized, 'utf8');
  return { buffer, sha256: sha256Hex(buffer) };
}

export async function resolveCriterionScriptPath(
  changeDir: string,
  scriptPath: string,
  expectedVersion?: string
): Promise<ResolvedCriterionScript> {
  if (SHELL_METACHAR_PATTERN.test(scriptPath)) {
    throw new CriterionScriptPathError(
      'invalid_script_path',
      `Invalid Criterion script path '${scriptPath}': shell syntax and whitespace are not allowed.`
    );
  }
  try {
    parseCriterionVerifier(`script:${scriptPath}`, 'criterion', 1);
  } catch (error) {
    throw new CriterionScriptPathError(
      'invalid_script_path',
      error instanceof Error ? error.message.replace(/^.*?: /, '') : 'Invalid Criterion script path.'
    );
  }

  let realChangeDir: string;
  try {
    realChangeDir = await fs.realpath(changeDir);
  } catch (error) {
    throw new CriterionScriptPathError(
      'script_missing',
      `Change directory is not accessible: ${changeDir} (${error instanceof Error ? error.message : String(error)}).`
    );
  }

  const scriptsDir = path.join(realChangeDir, 'Scripts');
  let scriptsStat: Stats;
  try {
    scriptsStat = await fs.lstat(scriptsDir);
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      throw new CriterionScriptPathError('script_missing', `Scripts directory does not exist: ${scriptsDir}.`);
    }
    throw new CriterionScriptPathError(
      'script_missing',
      `Scripts directory is not accessible: ${scriptsDir} (${error instanceof Error ? error.message : String(error)}).`
    );
  }
  if (scriptsStat.isSymbolicLink()) {
    throw new CriterionScriptPathError(
      'script_symlink_escape',
      `Scripts directory must not be a symlink: ${scriptsDir}.`
    );
  }
  if (!scriptsStat.isDirectory()) {
    throw new CriterionScriptPathError(
      'script_not_file',
      `Scripts path is not a directory: ${scriptsDir}.`
    );
  }

  const realScriptsDir = await fs.realpath(scriptsDir);
  if (!isStrictlyInside(realChangeDir, realScriptsDir)) {
    throw new CriterionScriptPathError(
      'script_symlink_escape',
      `Scripts directory resolves outside Change root: ${realScriptsDir}.`
    );
  }

  const segments = scriptPath.split('/');
  let current = realScriptsDir;
  let targetStat: Stats | undefined;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let segmentStat: Stats;
    try {
      segmentStat = await fs.lstat(current);
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) {
        throw new CriterionScriptPathError(
          'script_missing',
          `Criterion script does not exist inside Scripts/: ${scriptPath}.`
        );
      }
      throw new CriterionScriptPathError(
        'script_missing',
        `Criterion script is not accessible: ${scriptPath} (${error instanceof Error ? error.message : String(error)}).`
      );
    }
    if (segmentStat.isSymbolicLink()) {
      throw new CriterionScriptPathError(
        'script_symlink_escape',
        `Criterion script path must not traverse symlinks: ${scriptPath}.`
      );
    }
    const isFinal = index === segments.length - 1;
    if (!isFinal && !segmentStat.isDirectory()) {
      throw new CriterionScriptPathError(
        'script_not_file',
        `Criterion script parent path is not a directory: ${scriptPath}.`
      );
    }
    if (isFinal) {
      if (!segmentStat.isFile()) {
        throw new CriterionScriptPathError(
          'script_not_file',
          `Criterion script path is not a regular file: ${scriptPath}.`
        );
      }
      targetStat = segmentStat;
    }
  }

  const realTarget = await fs.realpath(current);
  if (!isStrictlyInside(realScriptsDir, realTarget)) {
    throw new CriterionScriptPathError(
      'script_symlink_escape',
      `Criterion script resolves outside Scripts/: ${scriptPath}.`
    );
  }

  const noFollowFlag = fsConstants.O_NOFOLLOW ?? 0;
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(current, fsConstants.O_RDONLY | noFollowFlag);
  } catch (error) {
    if (isErrnoCode(error, 'ELOOP')) {
      throw new CriterionScriptPathError(
        'script_symlink_escape',
        `Criterion script became a symlink during open: ${scriptPath}.`
      );
    }
    throw new CriterionScriptPathError(
      'script_missing',
      `Criterion script could not be opened: ${scriptPath} (${error instanceof Error ? error.message : String(error)}).`
    );
  }

  let bytes: Buffer;
  try {
    const fileStat = await handle.stat();
    if (!fileStat.isFile()) {
      throw new CriterionScriptPathError(
        'script_not_file',
        `Criterion script is not a regular file: ${scriptPath}.`
      );
    }
    if (
      targetStat !== undefined &&
      (fileStat.dev !== targetStat.dev || fileStat.ino !== targetStat.ino)
    ) {
      throw new CriterionScriptPathError(
        'script_symlink_escape',
        `Criterion script changed during resolution: ${scriptPath}.`
      );
    }
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }

  const version = sha256Hex(bytes);
  if (expectedVersion !== undefined && version !== expectedVersion) {
    throw new CriterionScriptPathError(
      'script_version_mismatch',
      `Criterion script '${scriptPath}' version mismatch: expected ${expectedVersion}, got ${version}.`
    );
  }

  return {
    absolutePath: realTarget,
    scriptsDir: realScriptsDir,
    relativePath: scriptPath,
    version,
    size: bytes.byteLength,
  };
}

export function parseCriterionScriptOutput(stdout: string): ParsedCriterionScriptOutput {
  if (stdout.trim() === '') {
    return {
      ok: false,
      errorCode: 'invalid_script_output',
      message: 'Script stdout must contain exactly one JSON object, but was empty.',
    };
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = parseStrictJsonObject(stdout);
  } catch (error) {
    return {
      ok: false,
      errorCode: 'invalid_script_output',
      message: `Script stdout is not a single valid JSON object: ${error instanceof Error ? error.message : 'parse failed'}.`,
    };
  }

  const unexpectedKeys = Object.keys(parsed).filter((key) => !ALLOWED_OUTPUT_KEYS.has(key));
  if (unexpectedKeys.length > 0) {
    return {
      ok: false,
      errorCode: 'unexpected_output_field',
      message: `Script stdout must contain only 'verdict' and 'evidence'; unexpected field(s): ${unexpectedKeys.join(', ')}.`,
    };
  }

  const verdict = Object.hasOwn(parsed, 'verdict') ? parsed.verdict : undefined;
  if (typeof verdict !== 'string' || !SCRIPT_VERDICT_SET.has(verdict)) {
    return {
      ok: false,
      errorCode: 'invalid_verdict',
      message: `Script stdout 'verdict' must be one of ${CRITERION_SCRIPT_VERDICTS.join(', ')}.`,
    };
  }

  const evidence = Object.hasOwn(parsed, 'evidence') ? parsed.evidence : undefined;
  if (typeof evidence !== 'string' || evidence.trim() === '') {
    return {
      ok: false,
      errorCode: 'invalid_evidence',
      message: "Script stdout 'evidence' must be a non-empty string.",
    };
  }

  return {
    ok: true,
    verdict: verdict as CriterionScriptVerdict,
    evidence,
  };
}

function makeExecutionError(input: {
  criterion: OrgTaskCriterion;
  scriptPath: string;
  scriptVersion: string | null;
  inputSha256: string | null;
  errorCode: CriterionScriptExecutionErrorCode;
  message: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  timedOut?: boolean;
  stdout?: string;
  stderr?: string;
}): CriterionScriptExecutionErrorResult {
  return {
    kind: 'execution_error',
    criterionId: input.criterion.id,
    criterionSlug: input.criterion.slug,
    scriptPath: input.scriptPath,
    scriptVersion: input.scriptVersion,
    inputSha256: input.inputSha256,
    errorCode: input.errorCode,
    message: input.message,
    exitCode: input.exitCode ?? null,
    signal: input.signal ?? null,
    timedOut: input.timedOut ?? false,
    stdout: input.stdout ?? '',
    stderr: input.stderr ?? '',
  };
}

interface ProcessRunOutcome {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly outputLimitExceeded: boolean;
  readonly spawnError?: Error;
  readonly stdout: string;
  readonly stderr: string;
}

function runIsolatedScriptProcess(input: {
  executablePath: string;
  cwd: string;
  stdinBuffer: Buffer | null;
  timeoutMs: number;
  maxOutputBytes: number;
}): Promise<ProcessRunOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let outputLimitExceeded = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdout = '';
    let stderr = '';
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    const finish = (outcome: Omit<ProcessRunOutcome, 'stdout' | 'stderr'>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ...outcome,
        stdout: stdout + stdoutDecoder.end(),
        stderr: stderr + stderrDecoder.end(),
      });
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(input.executablePath, [], {
        cwd: input.cwd,
        env: buildIsolatedScriptEnv(),
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish({
        exitCode: null,
        signal: null,
        timedOut: false,
        outputLimitExceeded: false,
        spawnError: error instanceof Error ? error : new Error(String(error)),
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, input.timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > input.maxOutputBytes) {
        outputLimitExceeded = true;
        child.kill('SIGKILL');
        return;
      }
      stdout += stdoutDecoder.write(chunk);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.byteLength;
      if (stderrBytes > input.maxOutputBytes) {
        outputLimitExceeded = true;
        child.kill('SIGKILL');
        return;
      }
      stderr += stderrDecoder.write(chunk);
    });

    // A script that exits before consuming stdin triggers EPIPE on the pipe;
    // the close event reports the real exit status as an execution error.
    child.stdin?.on('error', () => undefined);
    if (input.stdinBuffer === null) {
      child.stdin?.end();
    } else {
      child.stdin?.end(input.stdinBuffer);
    }

    child.on('error', (error) => {
      finish({
        exitCode: null,
        signal: null,
        timedOut,
        outputLimitExceeded,
        spawnError: error,
      });
    });

    child.on('close', (code, signal) => {
      finish({
        exitCode: code,
        signal,
        timedOut,
        outputLimitExceeded,
      });
    });
  });
}

export async function executeCriterionScript(input: {
  readonly changeDir: string;
  readonly criterion: OrgTaskCriterion;
  readonly boundary: CriterionScriptExecutionBoundary;
  readonly expectedVersion?: string;
}): Promise<CriterionScriptExecutionResult> {
  if (input.criterion.verifier.kind !== 'script') {
    throw new Error(
      `Criterion '${input.criterion.slug}' uses verifier '${input.criterion.verifier.kind}', not 'script'.`
    );
  }
  const timeoutMs = validatePositiveInteger(input.boundary.timeoutMs, 'timeoutMs');
  const maxOutputBytes = validatePositiveInteger(
    input.boundary.maxOutputBytes ?? DEFAULT_SCRIPT_MAX_OUTPUT_BYTES,
    'maxOutputBytes'
  );
  const scriptPath = input.criterion.verifier.path;

  let serializedInput: { readonly buffer: Buffer | null; readonly sha256: string | null };
  try {
    serializedInput = serializeCriterionInput(input.criterion.input);
  } catch (error) {
    return makeExecutionError({
      criterion: input.criterion,
      scriptPath,
      scriptVersion: null,
      inputSha256: null,
      errorCode: 'invalid_criterion_input',
      message: error instanceof Error ? error.message : 'Invalid Criterion INPUT.',
    });
  }

  if (input.boundary.authorized !== true || input.boundary.isolated !== true) {
    const missing: string[] = [];
    if (input.boundary.authorized !== true) missing.push('trusted authorization');
    if (input.boundary.isolated !== true) missing.push('isolated execution environment');
    return makeExecutionError({
      criterion: input.criterion,
      scriptPath,
      scriptVersion: null,
      inputSha256: serializedInput.sha256,
      errorCode: 'trust_boundary_missing',
      message: `Script execution blocked: missing ${missing.join(' and ')}.`,
    });
  }

  let realWorktreeRoot: string;
  try {
    if (input.boundary.worktreeRoot.trim() === '') {
      throw new Error('worktreeRoot must be non-empty');
    }
    realWorktreeRoot = await fs.realpath(input.boundary.worktreeRoot);
    const stat = await fs.stat(realWorktreeRoot);
    if (!stat.isDirectory()) {
      throw new Error('worktreeRoot must be a directory');
    }
  } catch (error) {
    return makeExecutionError({
      criterion: input.criterion,
      scriptPath,
      scriptVersion: null,
      inputSha256: serializedInput.sha256,
      errorCode: 'invalid_worktree_root',
      message: `Invalid submission worktree root '${input.boundary.worktreeRoot}': ${error instanceof Error ? error.message : String(error)}.`,
    });
  }

  let resolved: ResolvedCriterionScript;
  try {
    resolved = await resolveCriterionScriptPath(
      input.changeDir,
      scriptPath,
      input.expectedVersion
    );
  } catch (error) {
    if (error instanceof CriterionScriptPathError) {
      return makeExecutionError({
        criterion: input.criterion,
        scriptPath,
        scriptVersion: null,
        inputSha256: serializedInput.sha256,
        errorCode: error.code,
        message: error.message,
      });
    }
    throw error;
  }

  const run = await runIsolatedScriptProcess({
    executablePath: resolved.absolutePath,
    cwd: realWorktreeRoot,
    stdinBuffer: serializedInput.buffer,
    timeoutMs,
    maxOutputBytes,
  });

  if (run.spawnError) {
    return makeExecutionError({
      criterion: input.criterion,
      scriptPath,
      scriptVersion: resolved.version,
      inputSha256: serializedInput.sha256,
      errorCode: 'script_spawn_failed',
      message: `Failed to execute Criterion script '${scriptPath}': ${run.spawnError.message}.`,
      exitCode: run.exitCode,
      signal: run.signal,
      timedOut: run.timedOut,
      stdout: run.stdout,
      stderr: run.stderr,
    });
  }
  if (run.timedOut) {
    return makeExecutionError({
      criterion: input.criterion,
      scriptPath,
      scriptVersion: resolved.version,
      inputSha256: serializedInput.sha256,
      errorCode: 'script_timeout',
      message: `Criterion script '${scriptPath}' timed out after ${timeoutMs}ms.`,
      exitCode: run.exitCode,
      signal: run.signal,
      timedOut: true,
      stdout: run.stdout,
      stderr: run.stderr,
    });
  }
  if (run.outputLimitExceeded) {
    return makeExecutionError({
      criterion: input.criterion,
      scriptPath,
      scriptVersion: resolved.version,
      inputSha256: serializedInput.sha256,
      errorCode: 'script_output_limit_exceeded',
      message: `Criterion script '${scriptPath}' exceeded ${maxOutputBytes} bytes of output.`,
      exitCode: run.exitCode,
      signal: run.signal,
      stdout: run.stdout,
      stderr: run.stderr,
    });
  }
  if (run.signal !== null) {
    return makeExecutionError({
      criterion: input.criterion,
      scriptPath,
      scriptVersion: resolved.version,
      inputSha256: serializedInput.sha256,
      errorCode: 'script_signal_exit',
      message: `Criterion script '${scriptPath}' terminated with signal ${run.signal}.`,
      exitCode: run.exitCode,
      signal: run.signal,
      stdout: run.stdout,
      stderr: run.stderr,
    });
  }
  if (run.exitCode !== 0) {
    return makeExecutionError({
      criterion: input.criterion,
      scriptPath,
      scriptVersion: resolved.version,
      inputSha256: serializedInput.sha256,
      errorCode: 'script_nonzero_exit',
      message: `Criterion script '${scriptPath}' exited with code ${run.exitCode}.`,
      exitCode: run.exitCode,
      stdout: run.stdout,
      stderr: run.stderr,
    });
  }

  const parsed = parseCriterionScriptOutput(run.stdout);
  if (!parsed.ok) {
    return makeExecutionError({
      criterion: input.criterion,
      scriptPath,
      scriptVersion: resolved.version,
      inputSha256: serializedInput.sha256,
      errorCode: parsed.errorCode,
      message: parsed.message,
      exitCode: 0,
      stdout: run.stdout,
      stderr: run.stderr,
    });
  }

  return {
    kind: 'verdict',
    criterionId: input.criterion.id,
    criterionSlug: input.criterion.slug,
    scriptPath,
    scriptVersion: resolved.version,
    inputSha256: serializedInput.sha256,
    verdict: parsed.verdict,
    evidence: parsed.evidence,
    stderr: run.stderr,
    exitCode: 0,
  };
}

export function summarizeCriterionSettlement(
  criteria: readonly OrgTaskCriterion[],
  scriptResults: readonly CriterionScriptExecutionResult[]
): CriterionSettlementSummary {
  const criteriaById = new Map(criteria.map((criterion) => [criterion.id, criterion]));
  const resultsById = new Map<string, CriterionScriptExecutionResult>();

  for (const result of scriptResults) {
    const criterion = criteriaById.get(result.criterionId);
    if (!criterion) {
      throw new Error(
        `Script result references unknown Criterion '${result.criterionId}'.`
      );
    }
    if (criterion.verifier.kind !== 'script') {
      throw new Error(
        `Script result cannot settle intelligence Criterion '${criterion.slug}' (${criterion.id}).`
      );
    }
    if (resultsById.has(result.criterionId)) {
      throw new Error(
        `Duplicate script result for Criterion '${criterion.slug}' (${criterion.id}).`
      );
    }
    resultsById.set(result.criterionId, result);
  }

  if (criteria.length === 0) {
    return {
      outcome: 'empty_criteria',
      taskState: 'VERIFY',
      dispatchVerifier: false,
      passedCriterionIds: [],
      failedCriterionIds: [],
      blockedCriterionIds: [],
      pendingJudgmentCriterionIds: [],
      reason: 'Task has no Criteria and cannot pass automatically.',
    };
  }

  const passedCriterionIds: string[] = [];
  const failedCriterionIds: string[] = [];
  const blockedCriterionIds: string[] = [];
  const pendingJudgmentSet = new Set<string>();

  for (const criterion of criteria) {
    if (criterion.verifier.kind === 'intelligence') {
      pendingJudgmentSet.add(criterion.id);
      continue;
    }
    const result = resultsById.get(criterion.id);
    if (!result) {
      throw new Error(
        `Missing script execution result for Criterion '${criterion.slug}' (${criterion.id}).`
      );
    }
    if (result.kind === 'execution_error') {
      blockedCriterionIds.push(criterion.id);
      continue;
    }
    if (result.verdict === 'pass') {
      passedCriterionIds.push(criterion.id);
    } else if (result.verdict === 'fail') {
      failedCriterionIds.push(criterion.id);
    } else {
      pendingJudgmentSet.add(criterion.id);
    }
  }

  if (failedCriterionIds.length > 0) {
    return {
      outcome: 'failed',
      taskState: 'DOING',
      dispatchVerifier: false,
      passedCriterionIds,
      failedCriterionIds,
      blockedCriterionIds,
      pendingJudgmentCriterionIds: [],
      reason: `Effective script fail on ${failedCriterionIds.length} Criterion(s); returning Task to DOING without dispatching Verifier.`,
    };
  }

  if (blockedCriterionIds.length > 0) {
    return {
      outcome: 'execution_blocked',
      taskState: 'VERIFY',
      dispatchVerifier: false,
      passedCriterionIds,
      failedCriterionIds: [],
      blockedCriterionIds,
      pendingJudgmentCriterionIds: [],
      reason: `Execution error blocked ${blockedCriterionIds.length} Criterion(s); keeping Task in VERIFY without dispatching Verifier.`,
    };
  }

  const pendingJudgmentCriterionIds = [...pendingJudgmentSet];
  if (pendingJudgmentCriterionIds.length > 0) {
    return {
      outcome: 'awaiting_judgment',
      taskState: 'VERIFY',
      dispatchVerifier: true,
      passedCriterionIds,
      failedCriterionIds: [],
      blockedCriterionIds: [],
      pendingJudgmentCriterionIds,
      reason: `${pendingJudgmentCriterionIds.length} Criterion(s) require Verifier judgment.`,
    };
  }

  return {
    outcome: 'passed',
    taskState: 'DONE',
    dispatchVerifier: false,
    passedCriterionIds,
    failedCriterionIds: [],
    blockedCriterionIds: [],
    pendingJudgmentCriterionIds: [],
    reason: `All ${passedCriterionIds.length} Criterion(s) passed.`,
  };
}

export async function settleTaskCriterionScripts(
  input: SettleTaskCriterionScriptsInput
): Promise<SettleTaskCriterionScriptsResult> {
  const doc = parseOrgTasksDocument(input.content, input.sourcePath);
  const target = doc.tasks.find(({ task }) => task.id === input.taskId);
  if (!target) {
    throw new Error(`Task '${input.taskId}' does not exist in ${input.sourcePath}.`);
  }

  const criteria = target.task.criteriaEntries;
  if (criteria.length === 0) {
    return {
      taskId: target.task.id,
      content: input.content,
      criteriaResults: [],
      savedEvidences: [],
      summary: summarizeCriterionSettlement(criteria, []),
    };
  }

  const recordedAt = input.recordedAt ?? new Date().toISOString();
  let content = input.content;
  const criteriaResults: CriterionScriptExecutionResult[] = [];
  const savedEvidences: SavedCriterionScriptEvidence[] = [];

  for (const criterion of criteria) {
    if (criterion.verifier.kind !== 'script') continue;
    const result = await executeCriterionScript({
      changeDir: input.changeDir,
      criterion,
      boundary: input.boundary,
      expectedVersion: input.expectedVersions?.[criterion.id],
    });
    criteriaResults.push(result);

    if (result.kind === 'verdict') {
      const saved = appendOrgTaskEvidence({
        content,
        sourcePath: input.sourcePath,
        taskId: target.task.id,
        title: `Script ${result.verdict}: ${criterion.title}`,
        body: result.evidence,
      });
      content = saved.content;
      savedEvidences.push({
        criterionId: result.criterionId,
        criterionSlug: result.criterionSlug,
        scriptPath: result.scriptPath,
        scriptVersion: result.scriptVersion,
        inputSha256: result.inputSha256,
        verdict: result.verdict,
        evidenceId: saved.entry.id,
        evidenceSlug: saved.entry.slug,
        stderr: result.stderr,
        recordedAt,
      });
    }
  }

  return {
    taskId: target.task.id,
    content,
    criteriaResults,
    savedEvidences,
    summary: summarizeCriterionSettlement(criteria, criteriaResults),
  };
}
