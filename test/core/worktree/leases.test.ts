import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LEASE_VERSION,
  LeaseStore,
  leaseDirectoryPath,
  leaseFilePath,
  normalizeLeaseWorktreePath,
  type LeaseAcquireResult,
  type LeaseRecord,
} from '../../../src/core/worktree/leases/lease-store.js';

function acquired(result: LeaseAcquireResult): LeaseRecord {
  if (!result.acquired) throw new Error(`expected lease, got conflict from ${result.conflict.sessionId}`);
  return result.lease;
}

function fixture(overrides: Partial<LeaseRecord> = {}): LeaseRecord {
  const now = Date.now();
  return {
    version: LEASE_VERSION,
    sessionId: 'fixture',
    host: 'fixture-host',
    agent: 'fixture-agent',
    pid: process.pid,
    worktree: path.resolve(tmpdir(), 'fixture-worktree'),
    change: 'fixture-change',
    mode: 'write',
    startedAt: new Date(now - 60_000).toISOString(),
    heartbeatAt: new Date(now - 30_000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    ...overrides,
  };
}

describe('worktree lease store', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setup(): {
    commonDir: string;
    worktreeA: string;
    worktreeB: string;
    store: LeaseStore;
  } {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'openspec-lease-')));
    tempDirs.push(base);
    const commonDir = path.join(base, '.git');
    const worktreeA = path.join(base, 'wt-a');
    const worktreeB = path.join(base, 'wt-b');
    mkdirSync(commonDir);
    mkdirSync(worktreeA);
    mkdirSync(worktreeB);
    return { commonDir, worktreeA, worktreeB, store: new LeaseStore(commonDir) };
  }

  function writeLease(store: LeaseStore, lease: LeaseRecord): void {
    const file = leaseFilePath(store.commonDir, lease.sessionId);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify(lease)}\n`, { mode: 0o600 });
  }

  function acquire(
    store: LeaseStore,
    sessionId: string,
    worktree: string,
    mode: 'read' | 'write',
    options: { readonly singleWriter?: boolean; readonly pid?: number; readonly ttlMs?: number } = {}
  ): LeaseAcquireResult {
    return store.acquire({
      sessionId,
      host: `host-${sessionId}`,
      agent: 'codex',
      pid: options.pid ?? process.pid,
      worktree,
      change: `change-${sessionId}`,
      mode,
      singleWriter: options.singleWriter,
      ttlMs: options.ttlMs,
    });
  }

  it('allows concurrent writes in different worktrees', () => {
    const { store, worktreeA, worktreeB } = setup();

    const first = acquired(acquire(store, 'writer-a', worktreeA, 'write'));
    const second = acquired(acquire(store, 'writer-b', worktreeB, 'write'));

    expect(first.worktree).toBe(path.resolve(worktreeA));
    expect(second.worktree).toBe(path.resolve(worktreeB));
    expect(store.list().filter((entry) => !entry.stale)).toHaveLength(2);
  });

  it('rejects a second active write lease for the same normalized worktree', () => {
    const { store, worktreeA } = setup();
    const holder = acquired(acquire(store, 'holder', worktreeA, 'write'));

    const result = acquire(store, 'contender', path.join(worktreeA, 'nested', '..'), 'write');

    expect(result).toEqual({
      acquired: false,
      conflict: {
        sessionId: 'holder',
        host: 'host-holder',
        agent: 'codex',
        pid: process.pid,
        change: 'change-holder',
        worktree: holder.worktree,
        dispatchHint: expect.objectContaining({
          target: path.resolve(worktreeA),
          recommendedDispatcher: expect.any(String),
          text: expect.stringContaining('subagent'),
        }),
      },
    });
    const stored = JSON.parse(readFileSync(leaseFilePath(store.commonDir, 'holder'), 'utf8'));
    expect(stored).toEqual(holder);
    expect(store.list()).toHaveLength(1);
  });

  it('returns an environment-aware dispatch hint on write conflicts', () => {
    const { store, worktreeA } = setup();
    acquired(acquire(store, 'holder', worktreeA, 'write'));
    vi.stubEnv('HC_TERMINAL_ID', 'terminal-1');
    try {
      const result = acquire(store, 'contender', worktreeA, 'write');
      expect(result.acquired).toBe(false);
      if (result.acquired) throw new Error('expected a write conflict');
      expect(result.conflict.dispatchHint).toMatchObject({
        orchestrator: 'herdr-desktop',
        agentHost: 'generic',
        recommendedDispatcher: 'hc',
        target: path.resolve(worktreeA),
      });
      expect(result.conflict.dispatchHint.text).toContain(`hc run --bg --cwd ${path.resolve(worktreeA)}`);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('allows concurrent read leases and a second write when singleWriter is disabled', () => {
    const { store, worktreeA } = setup();

    acquired(acquire(store, 'reader-a', worktreeA, 'read'));
    acquired(acquire(store, 'reader-b', worktreeA, 'read'));
    expect(
      store.list().filter((entry) => entry.lease.mode === 'read' && !entry.stale)
    ).toHaveLength(2);

    acquired(acquire(store, 'writer-a', worktreeA, 'write'));
    acquired(acquire(store, 'writer-b', worktreeA, 'write', { singleWriter: false }));
    expect(
      store.list().filter((entry) => entry.lease.mode === 'write' && !entry.stale)
    ).toHaveLength(2);
  });

  it('does not block on expired or dead-PID leases and reports them stale', () => {
    const { store, worktreeA } = setup();
    const now = Date.now();
    writeLease(
      store,
      fixture({
        sessionId: 'expired',
        worktree: worktreeA,
        startedAt: new Date(now - 10_000).toISOString(),
        heartbeatAt: new Date(now - 5_000).toISOString(),
        expiresAt: new Date(now - 1_000).toISOString(),
      })
    );
    writeLease(store, fixture({ sessionId: 'dead-pid', worktree: worktreeA, pid: 999999 }));

    const next = acquired(acquire(store, 'next-writer', worktreeA, 'write'));
    const listed = store.list();
    expect(listed.find((entry) => entry.lease.sessionId === 'expired')).toMatchObject({
      stale: true,
      staleReason: 'expired',
    });
    expect(listed.find((entry) => entry.lease.sessionId === 'dead-pid')).toMatchObject({
      stale: true,
      staleReason: 'dead-pid',
    });
    expect(listed.find((entry) => entry.lease.sessionId === next.sessionId)).toMatchObject({
      stale: false,
      staleReason: null,
    });
  });

  it('prunes stale lease files while preserving active leases', () => {
    const { store, worktreeA } = setup();
    const now = Date.now();
    writeLease(
      store,
      fixture({
        sessionId: 'expired',
        worktree: worktreeA,
        startedAt: new Date(now - 10_000).toISOString(),
        heartbeatAt: new Date(now - 5_000).toISOString(),
        expiresAt: new Date(now - 1_000).toISOString(),
      })
    );
    writeLease(store, fixture({ sessionId: 'dead-pid', worktree: worktreeA, pid: 999999 }));
    const active = acquired(acquire(store, 'active', worktreeA, 'write'));

    const removed = store.prune();

    expect(removed.map((lease) => lease.sessionId).sort()).toEqual(['dead-pid', 'expired']);
    expect(existsSync(leaseFilePath(store.commonDir, 'expired'))).toBe(false);
    expect(existsSync(leaseFilePath(store.commonDir, 'dead-pid'))).toBe(false);
    expect(existsSync(leaseFilePath(store.commonDir, active.sessionId))).toBe(true);
    expect(store.list().map((entry) => entry.lease.sessionId)).toEqual(['active']);
  });

  it('heartbeats and releases one session without changing concurrent leases', () => {
    const { store, worktreeA, worktreeB } = setup();
    const first = acquired(acquire(store, 'first', worktreeA, 'write', { ttlMs: 2_000 }));
    const second = acquired(acquire(store, 'second', worktreeB, 'write'));
    const secondFile = leaseFilePath(store.commonDir, second.sessionId);
    const secondBefore = readFileSync(secondFile, 'utf8');

    const renewed = store.heartbeat({ sessionId: first.sessionId, ttlMs: 60_000 });

    expect(Date.parse(renewed.expiresAt)).toBeGreaterThan(Date.parse(first.expiresAt));
    expect(readFileSync(secondFile, 'utf8')).toBe(secondBefore);
    expect(store.release(first.sessionId)).toBe(true);
    expect(store.release(first.sessionId)).toBe(false);
    expect(store.list().map((entry) => entry.lease.sessionId)).toEqual(['second']);
    expect(existsSync(secondFile)).toBe(true);
  });

  it('stores leases under commonDir/openspec/leases and never inside the worktree', () => {
    const { commonDir, worktreeA, store } = setup();

    const lease = acquired(acquire(store, 'path-check', worktreeA, 'write'));
    const file = leaseFilePath(commonDir, lease.sessionId);

    expect(file).toBe(path.join(commonDir, 'openspec', 'leases', 'path-check.json'));
    expect(store.leasePath(lease.sessionId)).toBe(file);
    expect(store.directory).toBe(leaseDirectoryPath(commonDir));
    expect(existsSync(file)).toBe(true);
    expect(path.relative(path.dirname(file), file)).toBe('path-check.json');
    expect(existsSync(path.join(worktreeA, 'openspec', 'leases', 'path-check.json'))).toBe(false);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
  });

  it('normalizes Windows worktree paths with drive-letter case folding', () => {
    expect(normalizeLeaseWorktreePath('C:\\Repo\\WorkTree\\..\\Main', 'win32')).toBe(
      'c:\\repo\\main'
    );
    expect(normalizeLeaseWorktreePath('C:/Repo//Main/', 'win32')).toBe('c:\\repo\\main');
    expect(normalizeLeaseWorktreePath('/tmp/Repo/../Main', 'linux')).toBe('/tmp/Main');
  });

  it('rejects malformed lease records and unsafe session ids', () => {
    const { store, worktreeA } = setup();
    expect(() => acquire(store, '../escape', worktreeA, 'read')).toThrow(/sessionId/u);
    expect(() => store.leasePath('nested/session')).toThrow(/sessionId/u);

    const malformed = fixture({ sessionId: 'malformed', worktree: worktreeA });
    const file = leaseFilePath(store.commonDir, malformed.sessionId);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify({ ...malformed, pid: undefined }), { mode: 0o600 });

    expect(() => store.list()).toThrow(/invalid lease pid/u);
    expect(() => acquire(store, 'reader', worktreeA, 'read')).toThrow(/invalid lease pid/u);
  });
});
