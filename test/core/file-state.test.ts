import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  acquireFileLock,
  releaseFileLock,
  writeFileAtomically,
} from '../../src/core/file-state.js';

describe('file-state', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-file-state-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function errorFor(
    kind: 'create-failed' | 'timeout',
    info: { lockPath: string; cause?: unknown }
  ): Error {
    return new Error(`${kind}:${info.lockPath}`);
  }

  // posix-only: these induce a lock-create failure via chmod(0o555), which
  // win32 ignores for directories, so the lock would succeed instead of
  // rejecting. The production error shapes are platform-agnostic.
  const itPosix = it.skipIf(process.platform === 'win32');

  describe('writeFileAtomically', () => {
    it('writes content and creates parent directories', async () => {
      const target = path.join(tempDir, 'nested', 'state.yaml');

      await writeFileAtomically(target, 'version: 1\n');

      expect(fs.readFileSync(target, 'utf-8')).toBe('version: 1\n');
    });

    it('leaves no temp file behind after a write', async () => {
      const target = path.join(tempDir, 'state.yaml');

      await writeFileAtomically(target, 'a\n');
      await writeFileAtomically(target, 'b\n');

      expect(fs.readFileSync(target, 'utf-8')).toBe('b\n');
      expect(fs.readdirSync(tempDir)).toEqual(['state.yaml']);
    });

    itPosix('creates private state files and tightens replaced file permissions', async () => {
      const target = path.join(tempDir, 'state.yaml');
      fs.writeFileSync(target, 'old\n', { mode: 0o666 });
      fs.chmodSync(target, 0o666);

      await writeFileAtomically(target, 'new\n');

      expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    });

    itPosix('preserves existing file mode and avoids forcing 0o600 when mode is preserve', async () => {
      const existing = path.join(tempDir, 'existing.org');
      fs.writeFileSync(existing, 'old\n');
      fs.chmodSync(existing, 0o644);

      await writeFileAtomically(existing, 'new\n', { mode: 'preserve' });
      expect(fs.statSync(existing).mode & 0o777).toBe(0o644);

      const created = path.join(tempDir, 'created.org');
      const previousUmask = process.umask(0o022);
      try {
        await writeFileAtomically(created, 'hello\n', { mode: 'preserve' });
      } finally {
        process.umask(previousUmask);
      }
      expect(fs.statSync(created).mode & 0o777).toBe(0o644);
    });

    it('ignores unsupported fsync errors when writing temp files', async () => {
      const target = path.join(tempDir, 'tasks.org');
      const originalOpen = fs.promises.open.bind(fs.promises);
      const openSpy = vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
        const handle = await originalOpen(...args);
        vi.spyOn(handle, 'sync').mockRejectedValueOnce(
          Object.assign(new Error('sync unsupported'), { code: 'EINVAL' })
        );
        return handle;
      });

      try {
        await writeFileAtomically(target, '* TODO Task\n', { mode: 'preserve' });
        expect(fs.readFileSync(target, 'utf-8')).toBe('* TODO Task\n');
      } finally {
        openSpy.mockRestore();
      }
    });

    it('retries transient Windows rename conflicts during atomic write', async () => {
      const target = path.join(tempDir, 'tasks.org');
      const originalRename = fs.promises.rename.bind(fs.promises);
      let attempts = 0;
      const renameSpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
        attempts++;
        if (attempts === 1) {
          throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        }
        if (attempts === 2) {
          throw Object.assign(new Error('perm'), { code: 'EPERM' });
        }
        return originalRename(oldPath, newPath);
      });

      try {
        await writeFileAtomically(target, 'ok\n', { mode: 'preserve' });
        expect(attempts).toBe(3);
        expect(fs.readFileSync(target, 'utf-8')).toBe('ok\n');
      } finally {
        renameSpy.mockRestore();
      }
    });
  });

  describe('acquireFileLock', () => {
    it('acquires and releases the lock file', async () => {
      const lockPath = path.join(tempDir, 'state.yaml.lock');

      const lock = await acquireFileLock({ lockPath, errorFor });
      expect(fs.existsSync(lockPath)).toBe(true);

      await releaseFileLock(lock, lockPath);
      expect(fs.existsSync(lockPath)).toBe(false);
    });

    it('does not let an old owner remove a replacement lock', async () => {
      const lockPath = path.join(tempDir, 'state.yaml.lock');
      const oldLock = await acquireFileLock({ lockPath, errorFor });

      // Model a stale owner whose lock was removed and replaced before its
      // delayed cleanup finally runs.
      await oldLock.close();
      fs.rmSync(lockPath);
      const replacementLock = await acquireFileLock({ lockPath, errorFor });
      const replacementToken = fs.readFileSync(lockPath, 'utf-8');

      await releaseFileLock(oldLock, lockPath);

      expect(fs.readFileSync(lockPath, 'utf-8')).toBe(replacementToken);
      await releaseFileLock(replacementLock, lockPath);
      expect(fs.existsSync(lockPath)).toBe(false);
    });

    itPosix('creates lock files with private permissions', async () => {
      const lockPath = path.join(tempDir, 'state.yaml.lock');

      const lock = await acquireFileLock({ lockPath, errorFor });

      expect(fs.statSync(lockPath).mode & 0o777).toBe(0o600);
      await releaseFileLock(lock, lockPath);
    });

    it('acquires a lock when the filesystem does not support fsync', async () => {
      const lockPath = path.join(tempDir, 'state.yaml.lock');
      const originalOpen = fs.promises.open.bind(fs.promises);
      const openSpy = vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
        const handle = await originalOpen(...args);
        vi.spyOn(handle, 'sync').mockRejectedValueOnce(
          Object.assign(new Error('sync unsupported'), { code: 'ENOTSUP' })
        );
        return handle;
      });

      try {
        const lock = await acquireFileLock({ lockPath, errorFor });
        await releaseFileLock(lock, lockPath);
      } finally {
        openSpy.mockRestore();
      }

      expect(fs.existsSync(lockPath)).toBe(false);
    });

    itPosix('reports lock-create failures through the injected factory', async () => {
      // A directory at the lock path makes open(wx) fail with a
      // non-EEXIST-style conflict on every platform... except that a
      // directory yields EEXIST too; use an unwritable parent instead.
      const parent = path.join(tempDir, 'no-write');
      fs.mkdirSync(parent);
      fs.chmodSync(parent, 0o555);
      const lockPath = path.join(parent, 'state.yaml.lock');

      try {
        await expect(
          acquireFileLock({ lockPath, errorFor })
        ).rejects.toThrowError(`create-failed:${lockPath}`);
      } finally {
        fs.chmodSync(parent, 0o755);
      }
    });

    it('writes JSON lock metadata and surfaces owner details on timeout without stealing aged locks', async () => {
      const lockPath = path.join(tempDir, '.tasks.org.lock');
      const lock = await acquireFileLock({ lockPath, errorFor });
      const metadata = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as {
        token: string;
        pid: number;
        hostname: string;
        createdAt: string;
      };
      expect(metadata.pid).toBe(process.pid);
      expect(typeof metadata.token).toBe('string');
      expect(typeof metadata.hostname).toBe('string');
      expect(Number.isNaN(Date.parse(metadata.createdAt))).toBe(false);

      const aged = new Date(Date.now() - 120_000);
      fs.utimesSync(lockPath, aged, aged);

      let capturedOwner: unknown;
      await expect(
        acquireFileLock({
          lockPath,
          timeoutMs: 60,
          errorFor: (kind, info) => {
            capturedOwner = info.owner;
            return new Error(`${kind}:pid=${info.owner?.pid}`);
          },
        })
      ).rejects.toThrowError(`timeout:pid=${process.pid}`);

      expect(capturedOwner).toEqual(metadata);
      expect(fs.existsSync(lockPath)).toBe(true);
      await releaseFileLock(lock, lockPath);
      expect(fs.existsSync(lockPath)).toBe(false);
    });

    it('retries transient lock-file removal errors on release', async () => {
      const lockPath = path.join(tempDir, '.tasks.org.lock');
      const lock = await acquireFileLock({ lockPath, errorFor });
      const originalRm = fs.promises.rm.bind(fs.promises);
      let attempts = 0;
      const rmSpy = vi.spyOn(fs.promises, 'rm').mockImplementation(async (target, options) => {
        attempts++;
        if (attempts === 1) {
          throw Object.assign(new Error('access denied'), { code: 'EACCES' });
        }
        return originalRm(target, options);
      });

      try {
        await releaseFileLock(lock, lockPath);
        expect(attempts).toBe(2);
        expect(fs.existsSync(lockPath)).toBe(false);
      } finally {
        rmSpy.mockRestore();
      }
    });
  });
});
