import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export const WIKI_SCHEMA_VERSION = 1;

const VERSION_PROBE_TIMEOUT_MS = 10_000;
const DESIGN_PRINCIPLES_TIMEOUT_MS = 10_000;
const WORKTREE_TOP_TIMEOUT_MS = 5_000;

export type AppCoreFailureReason =
  | 'active_core_unavailable'
  | 'active_core_not_executable'
  | 'active_core_outside_repository'
  | 'wsl_guest_path_unsupported'
  | 'active_core_fixed_failed';

export type WikiUnavailableReason =
  | AppCoreFailureReason
  | 'design_principles_read_failed'
  | 'design_principles_invalid_output'
  | 'design_principles_checksum_mismatch';

export interface WikiStartupInput {
  torchoCore?: string;
  coreMode?: string;
  coreStatus?: string;
}

export type WikiStartupResolution =
  | { kind: 'explicit'; executablePath: string }
  | { kind: 'app-unavailable'; reason: AppCoreFailureReason }
  | { kind: 'standalone' };

export interface ReadWikiCoreOptions extends WikiStartupInput {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  worktreeTop?: string | null;
  versionTimeoutMs?: number;
  readTimeoutMs?: number;
}

export type WikiReadResult =
  | {
      status: 'ready';
      schemaVersion: number;
      coreVersion: string;
      contentSha256: string;
      content: string;
    }
  | { status: 'unavailable'; reason: WikiUnavailableReason }
  | {
      status: 'version-mismatch';
      receivedSchemaVersion: number;
      supportedSchemaVersion: number;
      binaryVersion: string;
      declaredCoreVersion?: string;
    };

export const WIKI_UNAVAILABLE_MESSAGES: Record<WikiUnavailableReason, string> = {
  active_core_unavailable:
    'Design principles are unavailable: no installed torcho-core was found. Install torcho-core and retry.',
  active_core_not_executable:
    'Design principles are unavailable: the selected torcho-core is missing or not executable. Check its permissions or reinstall torcho-core.',
  active_core_outside_repository:
    'Design principles are unavailable: the selected torcho-core is inside the current Git worktree and was rejected before execution. Install torcho-core outside the repository.',
  wsl_guest_path_unsupported:
    'Design principles are unavailable: a WSL guest torcho-core cannot be used here. Install torcho-core on the host.',
  active_core_fixed_failed:
    'Design principles are unavailable: the application did not select a working torcho-core at startup. Restart the application or reinstall torcho-core.',
  design_principles_read_failed:
    'Design principles are unavailable: the installed torcho-core failed to provide design principles content. Update or reinstall torcho-core.',
  design_principles_invalid_output:
    'Design principles are unavailable: the installed torcho-core returned invalid design principles output. Update or reinstall torcho-core.',
  design_principles_checksum_mismatch:
    'Design principles are unavailable: the design principles content checksum did not match. Update or reinstall torcho-core.',
};

export function wikiUnavailableMessage(reason: string): string {
  return Object.prototype.hasOwnProperty.call(WIKI_UNAVAILABLE_MESSAGES, reason)
    ? WIKI_UNAVAILABLE_MESSAGES[reason as WikiUnavailableReason]
    : WIKI_UNAVAILABLE_MESSAGES.active_core_fixed_failed;
}

const APP_CORE_FAILURE_REASONS: readonly AppCoreFailureReason[] = [
  'active_core_unavailable',
  'active_core_not_executable',
  'active_core_outside_repository',
  'wsl_guest_path_unsupported',
  'active_core_fixed_failed',
];

export function normalizeAppCoreFailureReason(value: string | undefined): AppCoreFailureReason {
  return APP_CORE_FAILURE_REASONS.includes(value as AppCoreFailureReason)
    ? (value as AppCoreFailureReason)
    : 'active_core_fixed_failed';
}

export function resolveWikiStartupCore(input: WikiStartupInput): WikiStartupResolution {
  const torchoCore = typeof input.torchoCore === 'string' ? input.torchoCore.trim() : '';
  const coreStatus = typeof input.coreStatus === 'string' ? input.coreStatus.trim() : '';
  if (torchoCore !== '' && coreStatus !== '') {
    return { kind: 'app-unavailable', reason: 'active_core_fixed_failed' };
  }
  if (torchoCore !== '') return { kind: 'explicit', executablePath: torchoCore };
  if (input.coreMode === 'app') {
    return { kind: 'app-unavailable', reason: normalizeAppCoreFailureReason(input.coreStatus) };
  }
  return { kind: 'standalone' };
}

interface ExecutableRun {
  ok: boolean;
  stdout: string;
}

function runExecutable(file: string, args: readonly string[], timeoutMs: number): Promise<ExecutableRun> {
  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, [...args], { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    } catch {
      resolve({ ok: false, stdout: '' });
      return;
    }
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, stdout });
    };
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const decoder = new StringDecoder('utf8');
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += decoder.write(chunk);
    });
    child.on('error', () => finish(false));
    child.on('close', (code) => {
      stdout += decoder.end();
      finish(code === 0);
    });
  });
}

function canonicalPath(value: string): string {
  try {
    return fs.realpathSync.native(value);
  } catch {
    return path.resolve(value);
  }
}

async function detectWorktreeTop(cwd: string): Promise<string | null> {
  const run = await runExecutable('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], WORKTREE_TOP_TIMEOUT_MS);
  if (!run.ok) return null;
  const top = run.stdout.trim();
  if (top === '') return null;
  try {
    return fs.realpathSync.native(top);
  } catch {
    return null;
  }
}

const BACKSLASH = String.fromCharCode(92);
const WSL_GUEST_PREFIXES = [
  `${BACKSLASH}${BACKSLASH}wsl$${BACKSLASH}`,
  `${BACKSLASH}${BACKSLASH}wsl.localhost${BACKSLASH}`,
];

function isWslGuestPath(value: string): boolean {
  const normalized = value.replaceAll('/', BACKSLASH).toLowerCase();
  return WSL_GUEST_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function isPathWithin(worktreeTop: string, candidate: string): boolean {
  const relative = path.relative(worktreeTop, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

type CandidatePathCheck =
  | { ok: true; executablePath: string }
  | { ok: false; reason: AppCoreFailureReason };

function checkCandidatePath(candidate: string, worktreeTop: string | null): CandidatePathCheck {
  if (isWslGuestPath(candidate)) return { ok: false, reason: 'wsl_guest_path_unsupported' };
  if (!path.isAbsolute(candidate)) return { ok: false, reason: 'active_core_unavailable' };
  let realPath: string;
  try {
    realPath = fs.realpathSync.native(candidate);
  } catch {
    return { ok: false, reason: 'active_core_unavailable' };
  }
  if (isWslGuestPath(realPath)) return { ok: false, reason: 'wsl_guest_path_unsupported' };
  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch {
    return { ok: false, reason: 'active_core_unavailable' };
  }
  if (!stat.isFile()) return { ok: false, reason: 'active_core_not_executable' };
  try {
    fs.accessSync(realPath, fs.constants.X_OK);
  } catch {
    return { ok: false, reason: 'active_core_not_executable' };
  }
  if (worktreeTop !== null && isPathWithin(canonicalPath(worktreeTop), realPath)) {
    return { ok: false, reason: 'active_core_outside_repository' };
  }
  return { ok: true, executablePath: realPath };
}

type CoreIdentity = { ok: true; version: string } | { ok: false };

async function probeCoreIdentity(executablePath: string, timeoutMs: number): Promise<CoreIdentity> {
  const run = await runExecutable(executablePath, ['--version'], timeoutMs);
  if (!run.ok) return { ok: false };
  const line = run.stdout.trim();
  if (!line.startsWith('hc ')) return { ok: false };
  const version = line.slice('hc '.length).split(/\r?\n/)[0].trim();
  return version === '' ? { ok: false } : { ok: true, version };
}

type ValidatedWikiOutput =
  | { kind: 'ready'; coreVersion: string; contentSha256: string; content: string }
  | { kind: 'schema-mismatch'; receivedSchemaVersion: number; declaredCoreVersion?: string }
  | { kind: 'checksum-mismatch' }
  | { kind: 'invalid' };

function validateWikiOutput(stdout: string): ValidatedWikiOutput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { kind: 'invalid' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { kind: 'invalid' };
  const record = parsed as Record<string, unknown>;
  const schemaVersion = record.schemaVersion;
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion)) return { kind: 'invalid' };
  const declaredCoreVersion =
    typeof record.coreVersion === 'string' && record.coreVersion !== '' ? record.coreVersion : undefined;
  if (schemaVersion !== WIKI_SCHEMA_VERSION) {
    return { kind: 'schema-mismatch', receivedSchemaVersion: schemaVersion, declaredCoreVersion };
  }
  if (declaredCoreVersion === undefined) return { kind: 'invalid' };
  const contentSha256 = record.contentSha256;
  if (typeof contentSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(contentSha256)) return { kind: 'invalid' };
  const content = record.content;
  if (typeof content !== 'string') return { kind: 'invalid' };
  const actualSha256 = createHash('sha256').update(content, 'utf8').digest('hex');
  if (actualSha256 !== contentSha256) return { kind: 'checksum-mismatch' };
  return { kind: 'ready', coreVersion: declaredCoreVersion, contentSha256, content };
}

async function readSelectedCore(
  executablePath: string,
  binaryVersion: string,
  readTimeoutMs: number
): Promise<WikiReadResult> {
  const run = await runExecutable(executablePath, ['design-principles', '--json'], readTimeoutMs);
  if (!run.ok) return { status: 'unavailable', reason: 'design_principles_read_failed' };
  const validated = validateWikiOutput(run.stdout);
  switch (validated.kind) {
    case 'invalid':
      return { status: 'unavailable', reason: 'design_principles_invalid_output' };
    case 'checksum-mismatch':
      return { status: 'unavailable', reason: 'design_principles_checksum_mismatch' };
    case 'schema-mismatch':
      return {
        status: 'version-mismatch',
        receivedSchemaVersion: validated.receivedSchemaVersion,
        supportedSchemaVersion: WIKI_SCHEMA_VERSION,
        binaryVersion,
        ...(validated.declaredCoreVersion !== undefined ? { declaredCoreVersion: validated.declaredCoreVersion } : {}),
      };
    case 'ready':
      if (validated.coreVersion !== binaryVersion) {
        return {
          status: 'version-mismatch',
          receivedSchemaVersion: WIKI_SCHEMA_VERSION,
          supportedSchemaVersion: WIKI_SCHEMA_VERSION,
          binaryVersion,
          declaredCoreVersion: validated.coreVersion,
        };
      }
      return {
        status: 'ready',
        schemaVersion: WIKI_SCHEMA_VERSION,
        coreVersion: validated.coreVersion,
        contentSha256: validated.contentSha256,
        content: validated.content,
      };
  }
}

function coreExecutableNames(): string[] {
  return process.platform === 'win32' ? ['herdr-core.exe', 'hc.exe'] : ['herdr-core', 'hc'];
}

async function discoverCoreFromPath(
  env: NodeJS.ProcessEnv,
  worktreeTop: string | null,
  versionTimeoutMs: number,
  readTimeoutMs: number
): Promise<WikiReadResult> {
  let lastRejection: AppCoreFailureReason | null = null;
  const pathValue = env.PATH ?? '';
  for (const directory of pathValue.split(path.delimiter)) {
    if (directory === '' || !path.isAbsolute(directory)) continue;
    for (const name of coreExecutableNames()) {
      const check = checkCandidatePath(path.join(directory, name), worktreeTop);
      if (!check.ok) {
        if (lastRejection === null || lastRejection === 'active_core_unavailable') {
          lastRejection = check.reason;
        }
        continue;
      }
      const identity = await probeCoreIdentity(check.executablePath, versionTimeoutMs);
      if (!identity.ok) continue;
      return await readSelectedCore(check.executablePath, identity.version, readTimeoutMs);
    }
  }
  return { status: 'unavailable', reason: lastRejection ?? 'active_core_unavailable' };
}

export async function readWikiCore(options: ReadWikiCoreOptions = {}): Promise<WikiReadResult> {
  const versionTimeoutMs = options.versionTimeoutMs ?? VERSION_PROBE_TIMEOUT_MS;
  const readTimeoutMs = options.readTimeoutMs ?? DESIGN_PRINCIPLES_TIMEOUT_MS;
  const startup = resolveWikiStartupCore(options);
  if (startup.kind === 'app-unavailable') return { status: 'unavailable', reason: startup.reason };
  const worktreeTop =
    options.worktreeTop !== undefined ? options.worktreeTop : await detectWorktreeTop(options.cwd ?? process.cwd());
  if (startup.kind === 'explicit') {
    const check = checkCandidatePath(startup.executablePath, worktreeTop);
    if (!check.ok) return { status: 'unavailable', reason: check.reason };
    const identity = await probeCoreIdentity(check.executablePath, versionTimeoutMs);
    if (!identity.ok) return { status: 'unavailable', reason: 'active_core_unavailable' };
    return await readSelectedCore(check.executablePath, identity.version, readTimeoutMs);
  }
  return await discoverCoreFromPath(options.env ?? process.env, worktreeTop, versionTimeoutMs, readTimeoutMs);
}
