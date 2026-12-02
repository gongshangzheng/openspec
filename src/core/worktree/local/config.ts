import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import * as nodePath from 'node:path';
import type { Confirmation, RunLocalCommand, WorktreeIdentity } from '../platform/contracts.js';
import { gitText, runGit } from '../repository/git.js';
import { readWorktreeIdentity } from '../repository/identity.js';

/** Only this name is read from or written to a worktree; every other name is ignored. */
export const CONFIG_FILENAME = '.worktree.json';
/** How long a writer waits for the per-worktree configuration lock before refusing. */
const LOCK_TIMEOUT_MS = 2_000;

export interface PathBinding {
  readonly source?: string;
  readonly base?: string;
}

export const PATH_MODES = [
  'shared',
  'per-task',
  'shared-environment',
  'deps',
  'config',
  'local',
  'forbidden',
] as const;

export type PathMode = (typeof PATH_MODES)[number];

export interface PathRule {
  readonly path: string;
  readonly mode: PathMode;
  readonly local?: PathBinding;
  readonly remote?: PathBinding;
}

/** Checks that the remote helper checkout still matches the recorded repository. */
export interface HelperOwnership {
  readonly realDir: string;
  readonly commonDir: string;
  readonly gitUrl: string;
  readonly head: string;
}

/**
 * Legacy version-1 helper metadata. It is validated and round-tripped with the
 * configuration, but never grants execution: resource calls ignore these fields.
 */
export interface HelperConfig {
  readonly installDir: string;
  readonly gitUrl: string;
  readonly commit: string;
  readonly ownership?: HelperOwnership;
}

export interface LocalMachine {
  readonly worktree: string;
  readonly mainCheckout: string;
  readonly mainPython: string | null;
  readonly python: string | null;
}

export interface RemoteMachine {
  readonly host: string;
  readonly worktree: string;
  readonly mainCheckout: string;
  readonly mainPython: string | null;
  readonly python: string | null;
  readonly gitRemote: string;
  readonly syncedCommit: string | null;
  readonly syncedConfigDigest?: string | null;
  readonly helper?: HelperConfig;
}

export interface WorktreeChecks {
  readonly dependencyFiles: readonly string[];
  readonly projectModules: readonly string[];
  readonly requiredEnvNames: readonly string[];
  readonly resourceAdapter: string | null;
  readonly projectCheck?: string | null;
}

export interface WorktreeStatus {
  readonly provisioning: string;
  readonly verification: string;
}

export interface WorktreeConfig {
  readonly version: 1;
  readonly revision: number;
  readonly repository: string;
  readonly task: string;
  readonly branch: string;
  /** Paths on the machine running this code; validated with that platform's syntax. */
  readonly local: LocalMachine;
  /** Paired machine paths; always POSIX because remote worktrees run on POSIX hosts. */
  readonly remote?: RemoteMachine;
  readonly paths: readonly PathRule[];
  readonly checks: WorktreeChecks;
  readonly status: WorktreeStatus;
}

export const PAIRING_CHECK_STATES = ['consistent', 'local-pending-sync', 'remote-drift', 'unknown'] as const;
export interface LastPairingCheck {
  readonly checkedAt: string;
  readonly state: (typeof PAIRING_CHECK_STATES)[number];
  readonly reason: string;
  readonly localHead: string;
  readonly configDigest: string;
}

export interface ConfigState {
  readonly revision: number | null;
  /** SHA-256 of the configuration bytes, or null when no file exists. */
  readonly digest: string | null;
}

export interface ConfigWritePreview {
  readonly config: WorktreeConfig;
  /** Exact canonical bytes shown for confirmation; the save writes nothing else. */
  readonly text: string;
  /** State the preview was built from; the save refuses anything else. */
  readonly base: ConfigState;
  readonly identity: WorktreeIdentity;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function keys(record: Record<string, unknown>, names: readonly string[], label: string): void {
  for (const key of Object.keys(record)) {
    if (!names.includes(key)) throw new Error(`unknown ${label} field: ${key}`);
  }
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value || /[\x00-\x1f\x7f]/u.test(value)) {
    throw new Error(`invalid ${label}`);
  }
  return value;
}

function isLocalAbsolute(value: string, localPlatform: NodeJS.Platform): boolean {
  if (localPlatform !== 'win32') return nodePath.posix.isAbsolute(value);
  if (!nodePath.win32.isAbsolute(value)) return false;
  return (
    /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/u.test(value) &&
    !/^[\\/]{2}[?.][\\/]/u.test(value)
  );
}

function localPath(value: unknown, label: string, localPlatform: NodeJS.Platform): string {
  const valuePath = text(value, label);
  if (!isLocalAbsolute(valuePath, localPlatform)) throw new Error(`${label} must be an absolute path`);
  return valuePath;
}

function remotePath(value: unknown, label: string): string {
  const valuePath = text(value, label);
  if (!nodePath.posix.isAbsolute(valuePath)) throw new Error(`${label} must be an absolute POSIX path`);
  return valuePath;
}

function nullableLocalPath(value: unknown, label: string, localPlatform: NodeJS.Platform): void {
  if (value !== null) localPath(value, label, localPlatform);
}

function nullableRemotePath(value: unknown, label: string): void {
  if (value !== null) remotePath(value, label);
}

function commit(value: unknown, label: string): void {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value)) {
    throw new Error(`invalid ${label}`);
  }
}

function gitUrl(value: unknown, label: string): void {
  const candidate = text(value, label);
  let url: URL;
  try {
    url = new URL(candidate);
  } catch (error) {
    throw new Error(`invalid ${label}`, { cause: error });
  }
  if (url.protocol === 'file:') {
    if (url.username || url.password || url.search || url.hash || url.host) throw new Error(`invalid ${label}`);
    return;
  }
  if (
    !['https:', 'ssh:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.hostname
  ) {
    throw new Error(`invalid ${label}`);
  }
}

/**
 * Repository-relative path shared by every machine. Absolute or Windows-looking
 * values, globs, empty/`.`/`..` segments and `.git` are refused.
 */
function relative(value: unknown, label: string): string {
  const valuePath = text(value, label);
  const segments = valuePath.split('/');
  if (
    nodePath.posix.isAbsolute(valuePath) ||
    nodePath.win32.isAbsolute(valuePath) ||
    /^[A-Za-z]:/u.test(valuePath) ||
    valuePath.includes('\\') ||
    /[*?[\]]/u.test(valuePath) ||
    segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.toLowerCase() === '.git')
  ) {
    throw new Error(`invalid ${label}`);
  }
  return valuePath;
}

/**
 * Validate one version-1 configuration. `localPlatform` selects the local path
 * syntax (Windows drive/UNC versus POSIX); paired remote paths are always POSIX.
 */
export function validateConfig(value: unknown, localPlatform: NodeJS.Platform = process.platform): WorktreeConfig {
  const config = object(value, 'config');
  keys(config, ['version', 'revision', 'repository', 'task', 'branch', 'local', 'remote', 'paths', 'checks', 'status'], 'config');
  if (config.version !== 1) throw new Error('unsupported config version');
  if (!Number.isSafeInteger(config.revision) || (config.revision as number) < 1) throw new Error('invalid revision');
  for (const name of ['repository', 'task']) {
    const id = text(config[name], name);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id) || id === '.' || id === '..') throw new Error(`invalid ${name}`);
  }
  text(config.branch, 'branch');

  const local = object(config.local, 'local');
  keys(local, ['worktree', 'mainCheckout', 'mainPython', 'python'], 'local');
  localPath(local.worktree, 'local.worktree', localPlatform);
  localPath(local.mainCheckout, 'local.mainCheckout', localPlatform);
  nullableLocalPath(local.mainPython, 'local.mainPython', localPlatform);
  nullableLocalPath(local.python, 'local.python', localPlatform);

  if (config.remote !== undefined) {
    const remote = object(config.remote, 'remote');
    keys(
      remote,
      ['host', 'worktree', 'mainCheckout', 'mainPython', 'python', 'gitRemote', 'syncedCommit', 'syncedConfigDigest', 'helper'],
      'remote'
    );
    text(remote.host, 'remote.host');
    text(remote.gitRemote, 'remote.gitRemote');
    remotePath(remote.worktree, 'remote.worktree');
    remotePath(remote.mainCheckout, 'remote.mainCheckout');
    nullableRemotePath(remote.mainPython, 'remote.mainPython');
    nullableRemotePath(remote.python, 'remote.python');
    if (remote.syncedCommit !== null) commit(remote.syncedCommit, 'remote.syncedCommit');
    if (
      remote.syncedConfigDigest !== undefined &&
      remote.syncedConfigDigest !== null &&
      (typeof remote.syncedConfigDigest !== 'string' ||
        !/^[0-9a-f]{64}$/u.test(remote.syncedConfigDigest) ||
        remote.syncedCommit === null)
    ) {
      throw new Error('invalid remote.syncedConfigDigest');
    }
    if (remote.helper !== undefined) {
      const helper = object(remote.helper, 'remote.helper');
      keys(helper, ['installDir', 'gitUrl', 'commit', 'ownership'], 'remote.helper');
      remotePath(helper.installDir, 'remote.helper.installDir');
      gitUrl(helper.gitUrl, 'remote.helper.gitUrl');
      commit(helper.commit, 'remote.helper.commit');
      if (helper.ownership !== undefined) {
        const ownership = object(helper.ownership, 'remote.helper.ownership');
        keys(ownership, ['realDir', 'commonDir', 'gitUrl', 'head'], 'remote.helper.ownership');
        remotePath(ownership.realDir, 'remote.helper.ownership.realDir');
        remotePath(ownership.commonDir, 'remote.helper.ownership.commonDir');
        gitUrl(ownership.gitUrl, 'remote.helper.ownership.gitUrl');
        commit(ownership.head, 'remote.helper.ownership.head');
      }
    }
  }

  if (!Array.isArray(config.paths)) throw new Error('paths must be an array');
  const seen: string[] = [];
  for (const valueItem of config.paths) {
    const rule = object(valueItem, 'path');
    keys(rule, ['path', 'mode', 'local', 'remote'], 'path');
    const rulePath = relative(rule.path, 'path');
    if (seen.some((entry) => entry === rulePath || entry.startsWith(`${rulePath}/`) || rulePath.startsWith(`${entry}/`))) {
      throw new Error(`overlapping path: ${rulePath}`);
    }
    seen.push(rulePath);
    if (typeof rule.mode !== 'string' || !PATH_MODES.includes(rule.mode as PathMode)) {
      throw new Error('invalid path mode');
    }
    const mode = rule.mode as PathMode;
    for (const machine of ['local', 'remote'] as const) {
      const binding = rule[machine];
      if (binding === undefined) {
        if (mode === 'shared-environment' || mode === 'local' || mode === 'forbidden') continue;
        if (machine === 'local') throw new Error('missing local binding');
        if (config.remote !== undefined) throw new Error('missing remote binding');
        continue;
      }
      const fields = object(binding, `${machine} binding`);
      keys(fields, ['source', 'base'], `${machine} binding`);
      const required = mode === 'per-task' ? 'base' : mode === 'shared' || mode === 'deps' || mode === 'config' ? 'source' : undefined;
      if (!required || Object.keys(fields).length !== 1 || fields[required] === undefined) {
        throw new Error(`invalid ${machine} binding`);
      }
      if (machine === 'local') localPath(fields[required], `local.${required}`, localPlatform);
      else remotePath(fields[required], `remote.${required}`);
    }
    if (config.remote === undefined && rule.remote !== undefined) throw new Error('remote binding without remote');
  }

  const checks = object(config.checks, 'checks');
  keys(checks, ['dependencyFiles', 'projectModules', 'requiredEnvNames', 'resourceAdapter', 'projectCheck'], 'checks');
  for (const name of ['dependencyFiles', 'projectModules', 'requiredEnvNames'] as const) {
    if (!Array.isArray(checks[name])) throw new Error(`invalid checks.${name}`);
    for (const item of checks[name] as unknown[]) {
      if (name === 'dependencyFiles') relative(item, `checks.${name}`);
      else text(item, `checks.${name}`);
    }
  }
  nullableLocalPath(checks.resourceAdapter, 'checks.resourceAdapter', localPlatform);
  if (checks.projectCheck !== undefined) nullableLocalPath(checks.projectCheck, 'checks.projectCheck', localPlatform);

  const status = object(config.status, 'status');
  keys(status, ['provisioning', 'verification'], 'status');
  text(status.provisioning, 'status.provisioning');
  text(status.verification, 'status.verification');
  return config as unknown as WorktreeConfig;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
  }
  const result = JSON.stringify(value);
  if (result === undefined) throw new Error('invalid configuration value');
  return result;
}

/** Canonical, key-sorted UTF-8 bytes for the configuration; the digest is taken over these bytes. */
export function serializeConfig(config: WorktreeConfig): string {
  return canonical(validateConfig(config));
}

/** Baseline digest for remote sync: the same configuration with the synced digest cleared. */
export function syncedConfigDigest(config: WorktreeConfig): string {
  validateConfig(config);
  if (!config.remote) throw new Error('remote is unconfigured');
  return digest(serializeConfig({ ...config, remote: { ...config.remote, syncedConfigDigest: null } }));
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function pairingConfigDigest(config: WorktreeConfig): string {
  return digest(serializeConfig(config));
}

export interface ConfigSnapshot {
  readonly config: WorktreeConfig | null;
  readonly text: string | null;
  readonly lastPairingCheck?: LastPairingCheck;
}

function validatePairingCheck(value: unknown): LastPairingCheck {
  const check = object(value, 'lastPairingCheck');
  keys(check, ['checkedAt', 'state', 'reason', 'localHead', 'configDigest'], 'lastPairingCheck');
  const date = text(check.checkedAt, 'lastPairingCheck.checkedAt');
  const epoch = Date.parse(date);
  if (!Number.isFinite(epoch) || new Date(epoch).toISOString() !== date) throw new Error('invalid lastPairingCheck.checkedAt');
  if (!PAIRING_CHECK_STATES.includes(check.state as LastPairingCheck['state'])) throw new Error('invalid lastPairingCheck.state');
  if (text(check.reason, 'lastPairingCheck.reason').length > 180) throw new Error('lastPairingCheck.reason is too long');
  commit(check.localHead, 'lastPairingCheck.localHead');
  if (typeof check.configDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(check.configDigest)) throw new Error('invalid lastPairingCheck.configDigest');
  return check as unknown as LastPairingCheck;
}

function localConfigText(config: WorktreeConfig, check?: LastPairingCheck): string {
  return check ? canonical({ ...validateConfig(config), lastPairingCheck: validatePairingCheck(check) }) : serializeConfig(config);
}

/** Read the one configuration file. A symlink or invalid content is an error, never an empty config. */
export function readConfigSnapshot(root: string): ConfigSnapshot {
  const filename = nodePath.join(root, CONFIG_FILENAME);
  try {
    const stat = lstatSync(filename);
    if (stat.isSymbolicLink()) throw new Error('configuration is a symbolic link');
    if (!stat.isFile()) throw new Error('configuration must be a regular file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { config: null, text: null };
    throw error;
  }
  return parseLocalConfig(readFileSync(filename, 'utf8'));
}

function parseLocalConfig(rawText: string): ConfigSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(rawText);
  } catch {
    throw new Error('configuration contains invalid JSON');
  }
  const { lastPairingCheck, ...candidate } = object(value, 'config');
  const config = validateConfig(candidate);
  if (lastPairingCheck !== undefined && !config.remote) throw new Error('lastPairingCheck without remote pairing');
  return { config, text: rawText, ...(lastPairingCheck === undefined ? {} : { lastPairingCheck: validatePairingCheck(lastPairingCheck) }) };
}

export function readConfig(root: string): WorktreeConfig | null {
  return readConfigSnapshot(root).config;
}

function currentState(root: string): ConfigState {
  const { config, text: diskText } = readConfigSnapshot(root);
  if (!config || diskText === null) return { revision: null, digest: null };
  return { revision: config.revision, digest: digest(diskText) };
}

function assertConfigIdentity(config: WorktreeConfig, identity: WorktreeIdentity): void {
  if (
    config.local.worktree !== identity.worktree ||
    config.local.mainCheckout !== identity.mainCheckout ||
    config.branch !== identity.branch
  ) {
    throw new Error('configuration identity does not match Git');
  }
}

function assertNextRevision(config: WorktreeConfig, base: ConfigState): void {
  const expected = (base.revision ?? 0) + 1;
  if (config.revision !== expected) throw new Error(`invalid next revision; expected ${expected}`);
}

function assertUnchanged(root: string, base: ConfigState): void {
  const now = currentState(root);
  if (now.revision !== base.revision || now.digest !== base.digest) {
    throw new Error('configuration changed since preview');
  }
}

/**
 * Validate a candidate configuration against Git before anything is written.
 * The local worktree, main checkout and branch must be exactly the ones Git reports,
 * and the revision must be the next one after the file currently on disk.
 */
export function previewConfig(run: RunLocalCommand, cwd: string, input: WorktreeConfig): ConfigWritePreview {
  const config = validateConfig(input);
  const identity = readWorktreeIdentity(run, cwd, config.repository, config.task);
  assertConfigIdentity(config, identity);
  const disk = readConfigSnapshot(identity.worktree);
  const base = { revision: disk.config?.revision ?? null, digest: disk.text === null ? null : digest(disk.text) };
  assertNextRevision(config, base);
  return { config, text: localConfigText(config, config.remote ? disk.lastPairingCheck : undefined), base, identity };
}

function acquireLock(lockPath: string): number {
  const until = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      return openSync(lockPath, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() >= until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

/**
 * Keep the shared configuration name out of Git for every checkout. The exclude file
 * is per-repository, so linked worktrees never report their configuration as untracked.
 */
function ensureSharedExclude(run: RunLocalCommand, commonDir: string, worktree: string): void {
  const exclude = nodePath.join(commonDir, 'info', 'exclude');
  const info = nodePath.dirname(exclude);
  mkdirSync(info, { recursive: true });
  if (!lstatSync(info).isDirectory() || realpathSync.native(info) !== info) {
    throw new Error('Git info directory must not redirect');
  }
  let existing: string;
  try {
    if (!lstatSync(exclude).isFile()) throw new Error('Git exclude must be a regular file');
    existing = readFileSync(exclude, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    existing = '';
  }
  if (!existing.split(/\r?\n/u).includes(`/${CONFIG_FILENAME}`)) {
    appendFileSync(exclude, `${existing && !existing.endsWith('\n') ? '\n' : ''}/${CONFIG_FILENAME}\n`);
  }
  if (runGit(run, worktree, ['check-ignore', '-q', '--', CONFIG_FILENAME]).code !== 0) {
    throw new Error('configuration is not ignored');
  }
}

/**
 * Write the confirmed configuration. A per-repository lock, a tracked-file check, the
 * shared exclude entry and a re-read of the previewed bytes all have to pass before the
 * rename; any refusal leaves the existing configuration untouched.
 */
export function saveConfig(
  run: RunLocalCommand,
  cwd: string,
  preview: ConfigWritePreview,
  confirmation: Confirmation
): void {
  if (confirmation !== 'approved') throw new Error(`Confirmation ${confirmation}; configuration not written`);
  const config = validateConfig(preview.config);
  const disk = readConfigSnapshot(preview.identity.worktree);
  const contentText = localConfigText(config, config.remote ? disk.lastPairingCheck : undefined);
  assertUnchanged(preview.identity.worktree, preview.base);
  if (contentText !== preview.text) throw new Error('configuration preview changed before saving');
  assertNextRevision(config, preview.base);
  const identity = readWorktreeIdentity(run, cwd, config.repository, config.task);
  assertConfigIdentity(config, identity);
  writeLocalConfig(run, cwd, identity, preview.identity, preview.base, contentText, true);
}

/** Persist a display-only result on the exact configuration and Git identity observed. */
export function savePairingCheck(
  run: RunLocalCommand,
  cwd: string,
  expected: ConfigSnapshot,
  expectedIdentity: WorktreeIdentity,
  value: LastPairingCheck,
  confirmation: Confirmation
): void {
  if (confirmation !== 'approved') throw new Error(`Confirmation ${confirmation}; pairing check not written`);
  if (expected.text === null) throw new Error('pairing check requires existing remote configuration');
  const config = parseLocalConfig(expected.text).config;
  if (!config?.remote || !expected.config || serializeConfig(config) !== serializeConfig(expected.config)) {
    throw new Error('pairing check requires matching remote configuration bytes');
  }
  const check = validatePairingCheck(value);
  if (check.localHead !== expectedIdentity.sha || check.configDigest !== pairingConfigDigest(config)) {
    throw new Error('pairing check does not match the observed configuration and HEAD');
  }
  const identity = readWorktreeIdentity(run, cwd, config.repository, config.task);
  assertConfigIdentity(config, identity);
  writeLocalConfig(
    run,
    cwd,
    identity,
    expectedIdentity,
    { revision: config.revision, digest: digest(expected.text) },
    localConfigText(config, check),
    false
  );
}

function writeLocalConfig(
  run: RunLocalCommand,
  cwd: string,
  identity: WorktreeIdentity,
  expected: WorktreeIdentity,
  base: ConfigState,
  contentText: string,
  ensureIgnore: boolean
): void {
  const assertCurrentIdentity = () => {
    if (JSON.stringify(readWorktreeIdentity(run, cwd, identity.repository, identity.task)) !== JSON.stringify(expected)) {
      throw new Error('configuration Git identity changed since preview');
    }
  };
  const filename = nodePath.join(identity.worktree, CONFIG_FILENAME);
  const lockPath = nodePath.join(identity.commonDir, `worktree-config-${digest(identity.worktree)}.lock`);
  const lock = acquireLock(lockPath);
  let temporary: string | undefined;
  try {
    assertCurrentIdentity();
    assertUnchanged(identity.worktree, base);
    if (gitText(run, identity.worktree, ['ls-files', '--', CONFIG_FILENAME])) {
      throw new Error('configuration path is tracked');
    }
    if (ensureIgnore) ensureSharedExclude(run, identity.commonDir, identity.worktree);
    else if (runGit(run, identity.worktree, ['check-ignore', '-q', '--', CONFIG_FILENAME]).code !== 0) {
      throw new Error('configuration is not ignored');
    }
    temporary = nodePath.join(identity.worktree, `${CONFIG_FILENAME}.${randomUUID()}.tmp`);
    writeFileSync(temporary, contentText, { flag: 'wx', mode: 0o600 });
    // Recheck the approved Git identity and file bytes immediately before replacement.
    assertCurrentIdentity();
    assertUnchanged(identity.worktree, base);
    renameSync(temporary, filename);
    temporary = undefined;
  } finally {
    try {
      if (temporary) unlinkSync(temporary);
    } finally {
      try {
        closeSync(lock);
      } finally {
        unlinkSync(lockPath);
      }
    }
  }
}
