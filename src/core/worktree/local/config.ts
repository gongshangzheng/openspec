import { createHash, randomUUID } from 'node:crypto';
import {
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
import { readWorktreeIdentity } from '../repository/identity.js';

/** Legacy per-worktree filename; its presence is an error, never a fallback source. */
export const CONFIG_FILENAME = '.worktree.json';
/** Shared per-repository store directory below the Git common dir. */
export const CONFIG_STORE_DIR = nodePath.join('openspec', 'worktrees');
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
  /** Binding applied to every configured remote unless overridden by `remotes`. */
  readonly remote?: PathBinding;
  /** Per-named-remote binding overrides. */
  readonly remotes?: Record<string, PathBinding>;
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

export const PAIRING_CHECK_STATES = ['consistent', 'local-pending-sync', 'remote-drift', 'unknown'] as const;
export interface LastPairingCheck {
  readonly checkedAt: string;
  readonly state: (typeof PAIRING_CHECK_STATES)[number];
  readonly reason: string;
  readonly localHead: string;
  readonly configDigest: string;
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
  /** Display-only latest pairing result for this named remote. */
  readonly lastPairingCheck?: LastPairingCheck;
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
  readonly version: 2;
  readonly revision: number;
  readonly repository: string;
  readonly task: string;
  readonly branch: string;
  /** OpenSpec change this worktree is bound to, when created with `--change`. */
  readonly change?: string;
  /** Paths on the machine running this code; validated with that platform's syntax. */
  readonly local: LocalMachine;
  /** Paired machines by caller-chosen name; always POSIX because remotes run on POSIX hosts. */
  readonly remotes?: Record<string, RemoteMachine>;
  /** Remote used when the caller does not name one. */
  readonly defaultRemote?: string;
  readonly paths: readonly PathRule[];
  readonly checks: WorktreeChecks;
  readonly status: WorktreeStatus;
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

/** Remote machine name: non-empty, no control characters, not a path fragment. */
function remoteName(value: unknown, label: string): string {
  const name = text(value, label);
  if (name === '.' || name === '..' || name.includes('/') || name.includes('\\')) throw new Error(`invalid ${label}`);
  return name;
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

function validateHelper(value: unknown, label: string): HelperConfig {
  const helper = object(value, label);
  keys(helper, ['installDir', 'gitUrl', 'commit', 'ownership'], label);
  remotePath(helper.installDir, `${label}.installDir`);
  gitUrl(helper.gitUrl, `${label}.gitUrl`);
  commit(helper.commit, `${label}.commit`);
  if (helper.ownership !== undefined) {
    const ownership = object(helper.ownership, `${label}.ownership`);
    keys(ownership, ['realDir', 'commonDir', 'gitUrl', 'head'], `${label}.ownership`);
    remotePath(ownership.realDir, `${label}.ownership.realDir`);
    remotePath(ownership.commonDir, `${label}.ownership.commonDir`);
    gitUrl(ownership.gitUrl, `${label}.ownership.gitUrl`);
    commit(ownership.head, `${label}.ownership.head`);
  }
  return helper as unknown as HelperConfig;
}

function validateRemoteMachine(value: unknown, label: string): RemoteMachine {
  const remote = object(value, label);
  keys(
    remote,
    ['host', 'worktree', 'mainCheckout', 'mainPython', 'python', 'gitRemote', 'syncedCommit', 'syncedConfigDigest', 'helper', 'lastPairingCheck'],
    label
  );
  text(remote.host, `${label}.host`);
  text(remote.gitRemote, `${label}.gitRemote`);
  remotePath(remote.worktree, `${label}.worktree`);
  remotePath(remote.mainCheckout, `${label}.mainCheckout`);
  nullableRemotePath(remote.mainPython, `${label}.mainPython`);
  nullableRemotePath(remote.python, `${label}.python`);
  if (remote.syncedCommit !== null) commit(remote.syncedCommit, `${label}.syncedCommit`);
  if (
    remote.syncedConfigDigest !== undefined &&
    remote.syncedConfigDigest !== null &&
    (typeof remote.syncedConfigDigest !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(remote.syncedConfigDigest) ||
      remote.syncedCommit === null)
  ) {
    throw new Error(`invalid ${label}.syncedConfigDigest`);
  }
  if (remote.helper !== undefined) validateHelper(remote.helper, `${label}.helper`);
  if (remote.lastPairingCheck !== undefined) validatePairingCheck(remote.lastPairingCheck);
  return remote as unknown as RemoteMachine;
}

/** Effective binding for one remote: the named override, else the shared remote binding. */
function effectiveRemoteBinding(rule: { remote?: PathBinding; remotes?: Record<string, PathBinding> }, name: string): PathBinding | undefined {
  return rule.remotes?.[name] ?? rule.remote;
}

/**
 * Validate one version-2 configuration. `localPlatform` selects the local path
 * syntax (Windows drive/UNC versus POSIX); paired remote paths are always POSIX.
 * Version-1 documents are refused with reconfiguration guidance, never migrated.
 */
export function validateConfig(value: unknown, localPlatform: NodeJS.Platform = process.platform): WorktreeConfig {
  const config = object(value, 'config');
  keys(config, ['version', 'revision', 'repository', 'task', 'branch', 'change', 'local', 'remotes', 'defaultRemote', 'paths', 'checks', 'status'], 'config');
  if (config.version === 1) {
    throw new Error('WorktreeConfig version 1 is no longer supported; run `openspec worktree runtime configure` to recreate the configuration under <git-common-dir>/openspec/worktrees/');
  }
  if (config.version !== 2) throw new Error('unsupported config version');
  if (!Number.isSafeInteger(config.revision) || (config.revision as number) < 1) throw new Error('invalid revision');
  for (const name of ['repository', 'task']) {
    const id = text(config[name], name);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id) || id === '.' || id === '..') throw new Error(`invalid ${name}`);
  }
  text(config.branch, 'branch');
  if (config.change !== undefined) text(config.change, 'change');

  const local = object(config.local, 'local');
  keys(local, ['worktree', 'mainCheckout', 'mainPython', 'python'], 'local');
  localPath(local.worktree, 'local.worktree', localPlatform);
  localPath(local.mainCheckout, 'local.mainCheckout', localPlatform);
  nullableLocalPath(local.mainPython, 'local.mainPython', localPlatform);
  nullableLocalPath(local.python, 'local.python', localPlatform);

  let remotes: Record<string, RemoteMachine> | undefined;
  if (config.remotes !== undefined) {
    const raw = object(config.remotes, 'remotes');
    remotes = {};
    for (const [name, machine] of Object.entries(raw)) {
      remoteName(name, 'remotes key');
      remotes[name] = validateRemoteMachine(machine, `remotes.${name}`);
    }
    if (Object.keys(remotes).length === 0) throw new Error('remotes must not be empty');
  }
  if (config.defaultRemote !== undefined) {
    const name = remoteName(config.defaultRemote, 'defaultRemote');
    if (!remotes || !remotes[name]) throw new Error('defaultRemote does not name a configured remote');
  }

  if (!Array.isArray(config.paths)) throw new Error('paths must be an array');
  const seen: string[] = [];
  for (const valueItem of config.paths) {
    const rule = object(valueItem, 'path');
    keys(rule, ['path', 'mode', 'local', 'remote', 'remotes'], 'path');
    const rulePath = relative(rule.path, 'path');
    if (seen.some((entry) => entry === rulePath || entry.startsWith(`${rulePath}/`) || rulePath.startsWith(`${entry}/`))) {
      throw new Error(`overlapping path: ${rulePath}`);
    }
    seen.push(rulePath);
    if (typeof rule.mode !== 'string' || !PATH_MODES.includes(rule.mode as PathMode)) {
      throw new Error('invalid path mode');
    }
    const mode = rule.mode as PathMode;

    const validateBinding = (binding: unknown, machineLabel: string, posixOnly: boolean): PathBinding => {
      const fields = object(binding, `${machineLabel} binding`);
      keys(fields, ['source', 'base'], `${machineLabel} binding`);
      const required = mode === 'per-task' ? 'base' : mode === 'shared' || mode === 'deps' || mode === 'config' ? 'source' : undefined;
      if (!required || Object.keys(fields).length !== 1 || fields[required] === undefined) {
        throw new Error(`invalid ${machineLabel} binding`);
      }
      if (posixOnly) remotePath(fields[required], `${machineLabel}.${required}`);
      else localPath(fields[required], `${machineLabel}.${required}`, localPlatform);
      return fields as unknown as PathBinding;
    };

    if (rule.local !== undefined) validateBinding(rule.local, 'local', false);
    if (rule.remote !== undefined) validateBinding(rule.remote, 'remote', true);
    if (rule.remotes !== undefined) {
      const overrides = object(rule.remotes, 'path remotes');
      for (const [name, binding] of Object.entries(overrides)) {
        remoteName(name, 'path remotes key');
        validateBinding(binding, `path remotes.${name}`, true);
      }
    }
    for (const name of Object.keys(remotes ?? {})) {
      if (mode === 'shared-environment' || mode === 'local' || mode === 'forbidden') continue;
      if (!effectiveRemoteBinding(rule, name)) throw new Error(`missing remote binding for ${name}`);
    }
    if (!remotes && (rule.remote !== undefined || rule.remotes !== undefined)) {
      throw new Error('remote binding without remote');
    }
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

/**
 * Resolve an explicit or implicit remote name. An explicit name must exist;
 * otherwise a configured default is used, or the only configured remote. A
 * multi-remote configuration without a default refuses instead of guessing.
 */
export function resolveRemoteName(config: WorktreeConfig, requested?: string): string | undefined {
  const remotes = config.remotes;
  if (!remotes) {
    if (requested !== undefined) {
      throw new Error(`remote ${JSON.stringify(requested)} is not configured`);
    }
    return undefined;
  }
  const names = Object.keys(remotes);
  if (requested !== undefined) {
    const name = remoteName(requested, 'requested remote');
    if (!Object.hasOwn(remotes, name)) {
      throw new Error(
        `remote ${JSON.stringify(name)} is not configured; available remotes: ${names.join(', ')}`,
      );
    }
    return name;
  }
  const name = config.defaultRemote ?? (names.length === 1 ? names[0] : undefined);
  if (!name) {
    throw new Error(`multiple remotes configured (${names.join(', ')}); select one explicitly`);
  }
  return name;
}

/** Backwards-compatible name for callers that only need the previously implicit remote. */
export function primaryRemoteName(config: WorktreeConfig): string | undefined {
  return resolveRemoteName(config);
}

/** Backwards-compatible machine lookup for callers that only need the implicit remote. */
export function primaryRemote(config: WorktreeConfig): RemoteMachine | undefined {
  const name = resolveRemoteName(config);
  return name === undefined ? undefined : config.remotes![name];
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

/** Strip the volatile per-remote pairing display state for digest-stable bytes. */
function stripVolatile(config: WorktreeConfig): WorktreeConfig {
  if (!config.remotes) return config;
  const remotes = Object.fromEntries(
    Object.entries(config.remotes).map(([name, machine]) => {
      const { lastPairingCheck, ...rest } = machine;
      return [name, rest];
    })
  );
  return { ...config, remotes };
}

/** Canonical, key-sorted UTF-8 bytes for the configuration; the digest is taken over these bytes. */
export function serializeConfig(config: WorktreeConfig): string {
  return canonical(stripVolatile(validateConfig(config)));
}

/** Baseline digest for remote sync: the same configuration with every synced digest cleared. */
export function syncedConfigDigest(config: WorktreeConfig): string {
  const clean = validateConfig(config);
  if (!clean.remotes) throw new Error('remote is unconfigured');
  const remotes = Object.fromEntries(
    Object.entries(clean.remotes).map(([name, machine]) => [name, { ...machine, syncedConfigDigest: null }])
  );
  return digest(serializeConfig({ ...clean, remotes }));
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function pairingConfigDigest(config: WorktreeConfig): string {
  return digest(serializeConfig(config));
}

/**
 * Normalize a worktree root the same way on every platform (real path, win32 drive
 * letter case, forward slashes) so the stored filename is stable across spellings.
 */
export function canonicalWorktreePath(worktreeRoot: string): string {
  let resolved = worktreeRoot;
  try {
    resolved = realpathSync(worktreeRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (process.platform === 'win32') {
    resolved = resolved.replace(/^([A-Za-z]):/u, (_match, drive: string) => `${drive.toUpperCase()}:`);
  }
  return resolved.split(nodePath.sep).join('/');
}

export function worktreeConfigHash(worktreeRoot: string): string {
  return digest(canonicalWorktreePath(worktreeRoot));
}

/** Shared store filename for one worktree inside the repository common dir. */
export function configStorePath(commonDir: string, worktreeRoot: string): string {
  return nodePath.join(commonDir, CONFIG_STORE_DIR, `${worktreeConfigHash(worktreeRoot)}.json`);
}

/** Resolve the Git common directory for a worktree root without spawning Git. */
export function commonDirFor(worktreeRoot: string): string {
  const dotGit = nodePath.join(worktreeRoot, '.git');
  const stat = lstatSync(dotGit);
  if (stat.isDirectory()) return realpathSync(dotGit);
  if (!stat.isFile()) throw new Error('worktree .git must be a file or directory');
  const pointer = readFileSync(dotGit, 'utf8').trim();
  const match = /^gitdir:\s*(.+)$/u.exec(pointer);
  if (!match) throw new Error('worktree .git pointer is invalid');
  const gitDir = nodePath.resolve(worktreeRoot, match[1].trim());
  // A linked worktree gitdir lives at <common>/worktrees/<name>; the main checkout
  // already returned above, so this parent structure is the only remaining shape.
  const parent = nodePath.dirname(gitDir);
  if (nodePath.basename(parent) !== 'worktrees') throw new Error('worktree gitdir does not follow the Git layout');
  return realpathSync(nodePath.dirname(parent));
}

export interface ConfigSnapshot {
  readonly config: WorktreeConfig | null;
  readonly text: string | null;
}

function lstatSyncExists(targetPath: string): boolean {
  try {
    lstatSync(targetPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Read the one configuration file for a worktree. A symlink or invalid content is an error. */
export function readConfigSnapshot(root: string): ConfigSnapshot {
  const legacy = nodePath.join(root, CONFIG_FILENAME);
  if (lstatSyncExists(legacy)) {
    throw new Error(
      `legacy configuration ${CONFIG_FILENAME} is no longer supported; run \`openspec worktree runtime configure\` to recreate the configuration under <git-common-dir>/${CONFIG_STORE_DIR}/`
    );
  }
  const filename = configStorePath(commonDirFor(root), root);
  let text: string;
  try {
    const stat = lstatSync(filename);
    if (stat.isSymbolicLink()) throw new Error('configuration is a symbolic link');
    if (!stat.isFile()) throw new Error('configuration must be a regular file');
    text = readFileSync(filename, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { config: null, text: null };
    throw error;
  }
  return { config: parseLocalConfig(text), text };
}

function parseLocalConfig(rawText: string): WorktreeConfig {
  let value: unknown;
  try {
    value = JSON.parse(rawText);
  } catch {
    throw new Error('configuration contains invalid JSON');
  }
  return validateConfig(value);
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
  return { config, text: serializeConfig(config), base, identity };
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
 * Write the confirmed configuration into the shared store. A per-worktree lock, a
 * store-directory redirect check and a re-read of the previewed bytes all have to
 * pass before the rename; any refusal leaves the existing configuration untouched.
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
  const contentText = serializeConfig(config);
  assertUnchanged(preview.identity.worktree, preview.base);
  if (contentText !== preview.text) throw new Error('configuration preview changed before saving');
  assertNextRevision(config, preview.base);
  const identity = readWorktreeIdentity(run, cwd, config.repository, config.task);
  assertConfigIdentity(config, identity);
  writeLocalConfig(run, cwd, identity, preview.identity, preview.base, contentText);
}

/**
 * Persist the latest pairing result for one named remote on the exact configuration
 * and Git identity observed. This is display-only state and never grants execution.
 */
export function savePairingCheck(
  run: RunLocalCommand,
  cwd: string,
  expected: ConfigSnapshot,
  expectedIdentity: WorktreeIdentity,
  remote: string,
  value: LastPairingCheck,
  confirmation: Confirmation
): void {
  if (confirmation !== 'approved') throw new Error(`Confirmation ${confirmation}; pairing check not written`);
  if (expected.text === null) throw new Error('pairing check requires existing remote configuration');
  const config = parseLocalConfig(expected.text);
  if (!config.remotes || !config.remotes[remote]) {
    throw new Error(`pairing check requires configured remote ${remote}`);
  }
  if (!expected.config || serializeConfig(config) !== serializeConfig(expected.config)) {
    throw new Error('pairing check requires matching remote configuration bytes');
  }
  const check = validatePairingCheck(value);
  if (check.localHead !== expectedIdentity.sha || check.configDigest !== pairingConfigDigest(config)) {
    throw new Error('pairing check does not match the observed configuration and HEAD');
  }
  const identity = readWorktreeIdentity(run, cwd, config.repository, config.task);
  assertConfigIdentity(config, identity);
  const updated: WorktreeConfig = {
    ...config,
    remotes: {
      ...config.remotes,
      [remote]: { ...config.remotes[remote], lastPairingCheck: check },
    },
  };
  writeLocalConfig(
    run,
    cwd,
    identity,
    expectedIdentity,
    { revision: config.revision, digest: digest(expected.text) },
    canonical(updated)
  );
}

function writeLocalConfig(
  run: RunLocalCommand,
  cwd: string,
  identity: WorktreeIdentity,
  expected: WorktreeIdentity,
  base: ConfigState,
  contentText: string
): void {
  const assertCurrentIdentity = () => {
    if (JSON.stringify(readWorktreeIdentity(run, cwd, identity.repository, identity.task)) !== JSON.stringify(expected)) {
      throw new Error('configuration Git identity changed since preview');
    }
  };
  const storeDir = nodePath.join(identity.commonDir, CONFIG_STORE_DIR);
  const filename = configStorePath(identity.commonDir, identity.worktree);
  const lockPath = `${filename}.lock`;
  mkdirSync(storeDir, { recursive: true });
  if (!lstatSync(storeDir).isDirectory() || realpathSync(storeDir) !== storeDir) {
    throw new Error('configuration store directory must not redirect');
  }
  const lock = acquireLock(lockPath);
  let temporary: string | undefined;
  try {
    assertCurrentIdentity();
    assertUnchanged(identity.worktree, base);
    temporary = `${filename}.${randomUUID()}.tmp`;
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

/** Remove the stored configuration of a removed worktree; the store directory is kept. */
export function removeStoredConfigAt(commonDir: string, worktree: string): void {
  const filename = configStorePath(commonDir, worktree);
  try {
    unlinkSync(filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function removeStoredConfig(run: RunLocalCommand, cwd: string, config: WorktreeConfig): void {
  const identity = readWorktreeIdentity(run, cwd, config.repository, config.task);
  removeStoredConfigAt(identity.commonDir, identity.worktree);
}
