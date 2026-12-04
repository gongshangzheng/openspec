import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertWorktreePlatformCapability,
  decideWorktreePlatformCapability,
} from '../../../src/core/worktree/platform-capability.js';
import { displayValue, formatWorktreeList, present } from '../../../src/core/worktree/platform/display.js';
import { resolveLocalCommand, runBoundedProcess, runLocalCommand } from '../../../src/core/worktree/platform/launch.js';
import { relativeWithin } from '../../../src/core/worktree/platform/paths.js';

describe('worktree platform primitives', () => {
  it('computes relative paths within POSIX and Windows roots and rejects escapes', () => {
    expect(relativeWithin('/repo/root', '/repo/root/openspec/changes', 'linux')).toBe(
      'openspec/changes'
    );
    expect(() => relativeWithin('/repo/root', '/repo/other', 'linux')).toThrow(
      /target is outside root/
    );

    expect(
      relativeWithin('C:\\Workspace\\repo', 'C:\\Workspace\\repo\\openspec\\changes', 'win32')
    ).toBe('openspec\\changes');
    expect(() =>
      relativeWithin('C:\\Workspace\\repo', 'D:\\Workspace\\repo\\file.txt', 'win32')
    ).toThrow(/target is outside root/);
    expect(() => relativeWithin('C:\\Workspace\\repo', 'C:relative.txt', 'win32')).toThrow(
      /fully qualified absolute path/
    );
  });

  it('resolves openspec and git local commands without shell wrappers', () => {
    const git = resolveLocalCommand('git');
    expect(git).toEqual({ executable: 'git', argvPrefix: [] });

    const cli = resolveLocalCommand('openspec');
    expect(cli.executable).toBe(process.execPath);
    expect(cli.argvPrefix[0]).toMatch(/bin[\\/]openspec\.js$/);

    expect(() =>
      resolveLocalCommand('openspec', {
        platform: 'win32',
        openspecEntry: 'C:\\bin\\openspec.cmd',
      })
    ).toThrow(/shell wrapper/);

    const version = runLocalCommand('git', ['--version'], {
      cwd: path.resolve(process.cwd()),
      timeoutMs: 5000,
      maxBuffer: 1024 * 64,
    });
    expect(version.code).toBe(0);
    expect(version.stdout).toMatch(/git version/i);

    expect(() =>
      runBoundedProcess('git', ['--version'], {
        cwd: 'relative/path',
        timeoutMs: 5000,
        maxBuffer: 1024,
      })
    ).toThrow(/must be absolute/);
  });

  it('reports explicit platform capability diagnostics for unsupported platforms', () => {
    expect(decideWorktreePlatformCapability('local-removal', 'win32')).toEqual({
      capability: 'local-removal',
      platform: 'win32',
      supported: false,
      reason: expect.stringContaining('unsupported on Windows'),
    });
    expect(decideWorktreePlatformCapability('local-removal', 'darwin').supported).toBe(true);
    expect(decideWorktreePlatformCapability('local-removal', 'linux')).toEqual({
      capability: 'local-removal',
      platform: 'linux',
      supported: true,
      reason: null,
    });
    expect(() => assertWorktreePlatformCapability('remote-enrollment', 'win32')).toThrow(
      /unsupported on Windows/
    );
  });

  it('sanitizes control characters in display values and formats worktree list', () => {
    expect(displayValue('feat/a\nb\u202ec')).toBe('feat/a\\u000ab\\u202ec');
    expect(present('ok', 'done')).toEqual({ state: 'ok', summary: 'done' });
    expect(
      formatWorktreeList({
        worktrees: [
          {
            path: '/tmp/wt',
            branch: 'main',
            head: '1234567890abcdef',
            current: true,
            detached: false,
            locked: false,
            prunable: false,
            state: 'clean',
          },
        ],
      })
    ).toContain('● main');
  });
});
