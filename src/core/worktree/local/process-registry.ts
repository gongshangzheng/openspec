import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { assertWorktreePlatformCapability } from '../platform-capability.js';
import type { RunLocalCommand } from '../platform/contracts.js';
import { runBoundedProcess } from '../platform/launch.js';
import { readWorktreeIdentity } from '../repository/identity.js';
import { validateConfig, type WorktreeConfig } from './config.js';

/** Registry of local runs, kept under the shared Git directory so every checkout sees it. */
const REGISTRY_DIRECTORY = 'pi-worktree-lifecycle';
const LOCK_NAME = 'lock';
const ENTRY_NAME = /^[0-9a-f-]{36}\.json$/u;

export type TaskKind = 'local-python' | 'remote-python';
export type TaskState = 'starting' | 'running' | 'finished' | 'unknown';

const TASK_KINDS: readonly TaskKind[] = ['local-python', 'remote-python'];
const TASK_STATES: readonly TaskState[] = ['starting', 'running', 'finished', 'unknown'];

export interface TaskRecord {
  version: 1;
  id: string;
  worktree: string;
  commonDir: string;
  kind: TaskKind;
  state: TaskState;
  owner: { pid: number; start: string };
  child?: { pid: number; start: string };
}

export interface TaskHandle {
  running(pid: number): void;
  finished(): void;
  unknown(): void;
}

function processStart(pid: number, cwd: string): string {
  assertWorktreePlatformCapability('local-process-control');
  if (!Number.isInteger(pid) || pid < 1) throw new Error(`invalid process id: ${pid}`);
  const result = runBoundedProcess('ps', ['-p', String(pid), '-o', 'lstart='], {
    cwd,
    timeoutMs: 3_000,
    maxBuffer: 64 * 1024,
  });
  const start = result.stdout.trim();
  if (result.code !== 0 || !start) throw new Error(`process identity unavailable: ${pid}`);
  return start;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function assertDirectory(targetPath: string, label: string): void {
  const stat = lstatSync(targetPath);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`unsafe ${label}`);
}

/**
 * Resolve the private registry directory for this worktree and refuse a moved
 * identity or a redirected registry path.
 */
function registryIdentity(run: RunLocalCommand, config: WorktreeConfig): ReturnType<typeof readWorktreeIdentity> {
  const id = readWorktreeIdentity(run, config.local.worktree, config.repository, config.task);
  if (
    id.worktree !== config.local.worktree ||
    id.mainCheckout !== config.local.mainCheckout ||
    id.branch !== config.branch
  ) {
    throw new Error('worktree identity changed');
  }
  return id;
}

function registry(run: RunLocalCommand, config: WorktreeConfig): { id: ReturnType<typeof readWorktreeIdentity>; dir: string } {
  const id = registryIdentity(run, config);
  const root = join(id.commonDir, REGISTRY_DIRECTORY);
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  assertDirectory(root, 'task registry');
  const dir = join(root, digest(id.worktree));
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  assertDirectory(dir, 'worktree registry');
  return { id, dir };
}

/** Run one operation while holding the per-worktree lock; a held or unknown lock refuses. */
export function withWorktreeLock<T>(
  run: RunLocalCommand,
  value: WorktreeConfig,
  callback: (dir: string) => T
): T {
  assertWorktreePlatformCapability('local-process-control');
  const config = validateConfig(value);
  const { dir } = registry(run, config);
  return withRegistryLock(dir, callback);
}

function withRegistryLock<T>(dir: string, callback: (dir: string) => T): T {
  const lock = join(dir, LOCK_NAME);
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('worktree operation lock held or unknown', { cause: error });
    }
    throw error;
  }
  try {
    return callback(dir);
  } finally {
    rmdirSync(lock);
  }
}

/** Keep the same registry lock across an async cleanup, including after local deletion. */
export function captureStoppedTasksGuard(run: RunLocalCommand, config: WorktreeConfig) {
  assertWorktreePlatformCapability('local-process-control');
  const { id, dir } = registry(run, validateConfig(config));
  const validateRegistry = () => {
    assertDirectory(id.commonDir, 'Git common directory');
    assertDirectory(dirname(dir), 'task registry');
    assertDirectory(dir, 'worktree registry');
    assertTasksStopped(dir, id.worktree);
  };
  const stat = lstatSync(dir, { bigint: true });
  const assertCurrent = () => {
    const current = lstatSync(dir, { bigint: true });
    if (current.dev !== stat.dev || current.ino !== stat.ino) throw new Error('worktree registry changed');
    validateRegistry();
  };
  const check = () => withRegistryLock(dir, assertCurrent);
  check();
  return {
    assertCurrent: check,
    async hold<T>(callback: () => Promise<T>): Promise<T> {
      assertDirectory(dirname(dir), 'task registry');
      assertDirectory(dir, 'worktree registry');
      const lock = join(dir, LOCK_NAME);
      mkdirSync(lock, { mode: 0o700 });
      try {
        assertCurrent();
        return await callback();
      } finally {
        rmdirSync(lock);
      }
    },
  };
}

function saveTask(dir: string, record: TaskRecord, first: boolean): void {
  const file = join(dir, `${record.id}.json`);
  const data = JSON.stringify(record);
  if (first) {
    writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
    return;
  }
  const temporary = join(dir, `.${record.id}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, data, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function parseTaskRecord(value: unknown): TaskRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid task registry entry');
  const record = value as Record<string, unknown>;
  const owner = record.owner;
  if (
    !owner ||
    typeof owner !== 'object' ||
    Array.isArray(owner) ||
    typeof (owner as Record<string, unknown>).pid !== 'number' ||
    !Number.isInteger((owner as Record<string, unknown>).pid) ||
    typeof (owner as Record<string, unknown>).start !== 'string'
  ) {
    throw new Error('invalid task registry entry');
  }
  if (
    record.version !== 1 ||
    typeof record.id !== 'string' ||
    typeof record.worktree !== 'string' ||
    typeof record.commonDir !== 'string' ||
    !TASK_KINDS.includes(record.kind as TaskKind) ||
    !TASK_STATES.includes(record.state as TaskState)
  ) {
    throw new Error('invalid task registry entry');
  }
  return record as unknown as TaskRecord;
}

/** Read every persisted task entry for one worktree; unsafe or unknown entries are errors. */
export function readTaskStates(dir: string, worktree: string): TaskRecord[] {
  return readdirSync(dir)
    .filter((name) => name !== LOCK_NAME)
    .map((name) => {
      if (!ENTRY_NAME.test(name)) throw new Error('unknown task registry entry');
      const file = join(dir, name);
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('unsafe task registry entry');
      let value: unknown;
      try {
        value = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        throw new Error('invalid task registry entry');
      }
      const record = parseTaskRecord(value);
      if (record.worktree !== worktree || name !== `${record.id}.json`) {
        throw new Error('invalid task registry entry');
      }
      return record;
    });
}

export function taskStates(run: RunLocalCommand, value: WorktreeConfig): TaskRecord[] {
  assertWorktreePlatformCapability('local-process-control');
  const config = validateConfig(value);
  return withWorktreeLock(run, config, (dir) => readTaskStates(dir, config.local.worktree));
}

/** Observe existing registry state without creating directories or acquiring a lock. Apply still locks and rechecks. */
export function observeTasksStopped<T>(run: RunLocalCommand, config: WorktreeConfig, check: () => T): T {
  const id = registryIdentity(run, config);
  const root = join(id.commonDir, REGISTRY_DIRECTORY);
  const dir = join(root, digest(id.worktree));
  const statIfPresent = (targetPath: string) => {
    try {
      return lstatSync(targetPath, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  };
  const observe = () => {
    const parent = statIfPresent(root);
    if (!parent) return 'no-registry';
    if (!parent.isDirectory()) throw new Error('unsafe task registry');
    const entry = statIfPresent(dir);
    if (!entry) return 'no-worktree-registry';
    if (!entry.isDirectory()) throw new Error('unsafe worktree registry');
    if (statIfPresent(join(dir, LOCK_NAME))) throw new Error('worktree operation lock held or unknown');
    const states = readTaskStates(dir, id.worktree).sort((a, b) => a.id.localeCompare(b.id));
    if (states.some((task) => task.state !== 'finished')) throw new Error('active or unknown task prevents removal');
    return JSON.stringify([String(entry.dev), String(entry.ino), states]);
  };
  const before = observe();
  const result = check();
  if (observe() !== before) throw new Error('task registry changed during read-only preview');
  return result;
}

/** An unfinished or unknown task keeps removal blocked, including after an owner crash. */
export function assertTasksStopped(dir: string, worktree: string): void {
  if (readTaskStates(dir, worktree).some((task) => task.state !== 'finished')) {
    throw new Error('active or unknown task prevents removal');
  }
}

/**
 * Persist a starting task before a process is spawned, then keep its state current.
 * A failed registration or update is reported to the caller instead of being treated as success.
 */
export function beginTask(run: RunLocalCommand, value: WorktreeConfig, kind: TaskKind): TaskHandle {
  assertWorktreePlatformCapability('local-process-control');
  if (!TASK_KINDS.includes(kind)) throw new Error('invalid task kind');
  const config = validateConfig(value);
  const { id } = registry(run, config);
  const record: TaskRecord = {
    version: 1,
    id: randomUUID(),
    worktree: config.local.worktree,
    commonDir: id.commonDir,
    kind,
    state: 'starting',
    owner: { pid: process.pid, start: processStart(process.pid, config.local.worktree) },
  };
  withWorktreeLock(run, config, (dir) => saveTask(dir, record, true));
  const update = (state: TaskState, pid?: number) => {
    if (pid !== undefined) record.child = { pid, start: processStart(pid, config.local.worktree) };
    record.state = state;
    withWorktreeLock(run, config, (dir) => saveTask(dir, record, false));
  };
  return {
    running: (pid) => update('running', pid),
    finished: () => update('finished'),
    unknown: () => update('unknown'),
  };
}
