import { randomUUID } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { normalizeWorktreePath } from '../repository/targets.js';
import { buildDispatchHint, type DispatchHint } from '../orca/dispatch-hint.js';

export const LEASE_VERSION = 1;
export const DEFAULT_LEASE_TTL_MS = 30 * 60_000;

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_NAME = '.store.lock';

export type LeaseMode = 'read' | 'write';
export type LeaseStaleReason = 'expired' | 'dead-pid';

export interface LeaseRecord {
  readonly version: typeof LEASE_VERSION;
  readonly sessionId: string;
  readonly host: string;
  readonly agent: string;
  readonly pid: number;
  readonly worktree: string;
  readonly change: string;
  readonly mode: LeaseMode;
  readonly startedAt: string;
  readonly heartbeatAt: string;
  readonly expiresAt: string;
}

export interface LeaseAcquireInput {
  readonly sessionId: string;
  readonly host?: string;
  readonly agent: string;
  readonly pid?: number;
  readonly worktree: string;
  readonly change: string;
  readonly mode: LeaseMode;
  readonly ttlMs?: number;
  readonly singleWriter?: boolean;
}

export interface LeaseConflict {
  readonly sessionId: string;
  readonly host: string;
  readonly agent: string;
  readonly pid: number;
  readonly change: string;
  readonly worktree: string;
  readonly dispatchHint: DispatchHint;
}

export type LeaseAcquireResult =
  | { readonly acquired: true; readonly lease: LeaseRecord }
  | { readonly acquired: false; readonly conflict: LeaseConflict };

export interface LeaseHeartbeatInput {
  readonly sessionId: string;
  readonly ttlMs?: number;
}

export interface LeaseListEntry {
  readonly lease: LeaseRecord;
  readonly stale: boolean;
  readonly staleReason: LeaseStaleReason | null;
}

function invalid(field: string, source?: string): Error {
  return new Error(`invalid lease ${field}${source ? ` in ${source}` : ''}`);
}

function validateSessionId(value: unknown): string {
  if (typeof value !== 'string' || !SESSION_ID_PATTERN.test(value)) {
    throw invalid('sessionId');
  }
  return value;
}

function validateRequiredString(value: unknown, field: string, source?: string): string {
  if (typeof value !== 'string' || !value.trim()) throw invalid(field, source);
  return value;
}

function validateChange(value: unknown, source?: string): string {
  if (typeof value !== 'string') throw invalid('change', source);
  return value;
}

function validatePid(value: unknown, source?: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) {
    throw invalid('pid', source);
  }
  return value;
}

function validateMode(value: unknown, source?: string): LeaseMode {
  if (value !== 'read' && value !== 'write') throw invalid('mode', source);
  return value;
}

function validateTimestamp(value: unknown, field: string, source?: string): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw invalid(field, source);
  }
  return value;
}

function validateTtl(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error('invalid lease ttlMs');
  }
  return Math.floor(value);
}

function validateRecord(value: unknown, source: string): LeaseRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('record', source);
  }
  const record = value as Record<string, unknown>;
  if (record.version !== LEASE_VERSION) throw invalid('version', source);
  const sessionId = validateSessionId(record.sessionId);
  const host = validateRequiredString(record.host, 'host', source);
  const agent = validateRequiredString(record.agent, 'agent', source);
  const pid = validatePid(record.pid, source);
  const worktree = validateRequiredString(record.worktree, 'worktree', source);
  const change = validateChange(record.change, source);
  const mode = validateMode(record.mode, source);
  const startedAt = validateTimestamp(record.startedAt, 'startedAt', source);
  const heartbeatAt = validateTimestamp(record.heartbeatAt, 'heartbeatAt', source);
  const expiresAt = validateTimestamp(record.expiresAt, 'expiresAt', source);
  if (Date.parse(expiresAt) <= Date.parse(startedAt)) {
    throw invalid('expiresAt', source);
  }
  return {
    version: LEASE_VERSION,
    sessionId,
    host,
    agent,
    pid,
    worktree,
    change,
    mode,
    startedAt,
    heartbeatAt,
    expiresAt,
  };
}

function resolveCommonDir(commonDir: string): string {
  if (typeof commonDir !== 'string' || !commonDir.trim()) {
    throw new Error('lease commonDir is required');
  }
  return path.resolve(commonDir);
}

function requireCommonDirectory(commonDir: string): string {
  const root = resolveCommonDir(commonDir);
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`lease commonDir must be a real directory: ${root}`);
  }
  return root;
}

function ensurePrivateDirectory(directory: string): void {
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`lease directory must be a real directory: ${directory}`);
    }
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`lease directory must be a real directory: ${directory}`);
    }
  }
}

function existingLeaseDirectory(commonDir: string): string | null {
  const root = requireCommonDirectory(commonDir);
  const openspec = path.join(root, 'openspec');
  try {
    const stat = lstatSync(openspec);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`lease directory must be a real directory: ${openspec}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const directory = path.join(openspec, 'leases');
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`lease directory must be a real directory: ${directory}`);
    }
    return directory;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function ensureLeaseDirectory(commonDir: string): string {
  const root = requireCommonDirectory(commonDir);
  const openspec = path.join(root, 'openspec');
  ensurePrivateDirectory(openspec);
  const directory = path.join(openspec, 'leases');
  ensurePrivateDirectory(directory);
  return directory;
}

export function leaseDirectoryPath(commonDir: string): string {
  return path.join(resolveCommonDir(commonDir), 'openspec', 'leases');
}

export function leaseFilePath(commonDir: string, sessionId: string): string {
  return path.join(leaseDirectoryPath(commonDir), `${validateSessionId(sessionId)}.json`);
}

/**
 * Resolve and normalize a worktree path for lease comparison. Windows paths are
 * resolved with win32 semantics and case-folded, matching the repository helpers.
 */
export function normalizeLeaseWorktreePath(
  value: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (typeof value !== 'string' || !value.trim()) throw invalid('worktree');
  return normalizeWorktreePath(value, platform);
}

function assertLeaseFile(file: string): void {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`invalid lease file ${file}: not a regular file`);
  }
}

function readLease(file: string): LeaseRecord {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`lease not found: ${file}`, { cause: error });
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`invalid lease file ${file}: malformed JSON`, { cause: error });
  }
  const lease = validateRecord(parsed, file);
  if (`${lease.sessionId}.json` !== path.basename(file)) {
    throw new Error(`invalid lease file ${file}: sessionId does not match filename`);
  }
  return lease;
}

function leaseStatus(lease: LeaseRecord, now: number): LeaseListEntry {
  if (now > Date.parse(lease.expiresAt)) {
    return { lease, stale: true, staleReason: 'expired' };
  }
  try {
    process.kill(lease.pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return { lease, stale: true, staleReason: 'dead-pid' };
    if (code !== 'EPERM') {
      throw new Error(`cannot check lease process ${lease.pid}`, { cause: error });
    }
  }
  return { lease, stale: false, staleReason: null };
}

function readLeaseEntries(directory: string, now = Date.now()): LeaseListEntry[] {
  const entries = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith('.json'))
    .sort((left, right) => left.name.localeCompare(right.name));
  return entries.map((entry) => {
    const file = path.join(directory, entry.name);
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`invalid lease file ${file}: not a regular file`);
    }
    const lease = readLease(file);
    return leaseStatus(lease, now);
  });
}

function acquireStoreLock(lockPath: string): number {
  const until = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      return openSync(lockPath, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() >= until) {
        throw new Error(`lease store is locked: ${lockPath}`, { cause: error });
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

function withStoreLock<T>(commonDir: string, callback: (directory: string) => T): T {
  const directory = ensureLeaseDirectory(commonDir);
  const lockPath = path.join(directory, LOCK_NAME);
  const lock = acquireStoreLock(lockPath);
  try {
    return callback(directory);
  } finally {
    try {
      closeSync(lock);
    } finally {
      try {
        unlinkSync(lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
}

function writeLease(file: string, lease: LeaseRecord): void {
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`
  );
  try {
    writeFileSync(temporary, `${JSON.stringify(lease)}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function conflictOf(lease: LeaseRecord): LeaseConflict {
  return {
    sessionId: lease.sessionId,
    host: lease.host,
    agent: lease.agent,
    pid: lease.pid,
    change: lease.change,
    worktree: lease.worktree,
    dispatchHint: buildDispatchHint(process.env, lease.worktree),
  };
}

export class LeaseStore {
  readonly commonDir: string;

  constructor(commonDir: string) {
    this.commonDir = resolveCommonDir(commonDir);
  }

  get directory(): string {
    return leaseDirectoryPath(this.commonDir);
  }

  leasePath(sessionId: string): string {
    return leaseFilePath(this.commonDir, sessionId);
  }

  acquire(input: LeaseAcquireInput): LeaseAcquireResult {
    const sessionId = validateSessionId(input.sessionId);
    const host = input.host === undefined
      ? validateRequiredString(hostname(), 'host')
      : validateRequiredString(input.host, 'host');
    const agent = validateRequiredString(input.agent, 'agent');
    const pid = input.pid === undefined ? process.pid : validatePid(input.pid);
    const worktree = path.resolve(validateRequiredString(input.worktree, 'worktree'));
    const change = validateChange(input.change);
    const mode = validateMode(input.mode);
    const ttlMs = input.ttlMs === undefined ? DEFAULT_LEASE_TTL_MS : validateTtl(input.ttlMs);
    const singleWriter = input.singleWriter !== false;

    return withStoreLock(this.commonDir, (directory) => {
      const entries = readLeaseEntries(directory);
      if (mode === 'write' && singleWriter) {
        const target = normalizeLeaseWorktreePath(worktree);
        const conflict = entries.find(
          (entry) =>
            !entry.stale &&
            entry.lease.mode === 'write' &&
            entry.lease.sessionId !== sessionId &&
            normalizeLeaseWorktreePath(entry.lease.worktree) === target
        );
        if (conflict) return { acquired: false, conflict: conflictOf(conflict.lease) };
      }

      const now = Date.now();
      const lease: LeaseRecord = {
        version: LEASE_VERSION,
        sessionId,
        host,
        agent,
        pid,
        worktree,
        change,
        mode,
        startedAt: new Date(now).toISOString(),
        heartbeatAt: new Date(now).toISOString(),
        expiresAt: new Date(now + ttlMs).toISOString(),
      };
      writeLease(path.join(directory, `${sessionId}.json`), lease);
      return { acquired: true, lease };
    });
  }

  heartbeat(input: LeaseHeartbeatInput): LeaseRecord {
    const sessionId = validateSessionId(input.sessionId);
    const ttlMs = input.ttlMs === undefined ? undefined : validateTtl(input.ttlMs);
    return withStoreLock(this.commonDir, (directory) => {
      const file = path.join(directory, `${sessionId}.json`);
      assertLeaseFile(file);
      const current = readLease(file);
      const now = Date.now();
      const leaseTtl = ttlMs ?? Math.max(1, Date.parse(current.expiresAt) - Date.parse(current.heartbeatAt));
      const updated: LeaseRecord = {
        ...current,
        heartbeatAt: new Date(now).toISOString(),
        expiresAt: new Date(now + leaseTtl).toISOString(),
      };
      writeLease(file, updated);
      return updated;
    });
  }

  release(sessionId: string): boolean {
    const id = validateSessionId(sessionId);
    return withStoreLock(this.commonDir, (directory) => {
      const file = path.join(directory, `${id}.json`);
      try {
        assertLeaseFile(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      }
      readLease(file);
      unlinkSync(file);
      return true;
    });
  }

  list(): LeaseListEntry[] {
    const directory = existingLeaseDirectory(this.commonDir);
    return directory ? readLeaseEntries(directory) : [];
  }

  prune(): LeaseRecord[] {
    return withStoreLock(this.commonDir, (directory) => {
      const entries = readLeaseEntries(directory);
      const stale = entries.filter((entry) => entry.stale);
      for (const entry of stale) {
        unlinkSync(path.join(directory, `${entry.lease.sessionId}.json`));
      }
      return stale.map((entry) => entry.lease);
    });
  }
}
