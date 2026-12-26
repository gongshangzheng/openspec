import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

describe('tspec change list --sort priority e2e', () => {
  let rootDir: string;
  let changesDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-list-priority-e2e-'));
    changesDir = path.join(rootDir, 'tspec', 'changes');
    await fs.mkdir(changesDir, { recursive: true });
    await fs.writeFile(path.join(rootDir, 'tspec', 'config.yaml'), 'schema: spec-driven\n', 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  async function writeChange(name: string, metadata: string, mtimeIso: string): Promise<string> {
    const dir = path.join(changesDir, name);
    await fs.mkdir(dir, { recursive: true });
    const metaPath = path.join(dir, '.tspec.yaml');
    await fs.writeFile(metaPath, metadata, 'utf-8');
    const mtime = new Date(mtimeIso);
    await fs.utimes(metaPath, mtime, mtime);
    await fs.utimes(dir, mtime, mtime);
    return dir;
  }

  it('orders changes by effective priority and name independently of modification time', async () => {
    const alphaDir = await writeChange('alpha-high', 'schema: spec-driven\npriority: high\n', '2026-01-01T00:00:00Z');
    await writeChange('beta-high', 'schema: spec-driven\npriority: high\n', '2026-01-05T00:00:00Z');
    await writeChange('gamma-plain', 'schema: spec-driven\n', '2026-01-02T00:00:00Z');
    await writeChange('delta-normal', 'schema: spec-driven\npriority: normal\n', '2026-01-03T00:00:00Z');
    await writeChange('epsilon-low', 'schema: spec-driven\npriority: low\n', '2026-01-04T00:00:00Z');

    const first = await runCLI(['change', 'list', '--sort', 'priority', '--json'], { cwd: rootDir });
    expect(first.exitCode, first.stdout + first.stderr).toBe(0);
    const firstChanges = JSON.parse(first.stdout).changes as Array<{ name: string; priority?: string }>;
    expect(firstChanges.map(({ name, priority }) => ({ name, priority }))).toEqual([
      { name: 'alpha-high', priority: 'high' },
      { name: 'beta-high', priority: 'high' },
      { name: 'delta-normal', priority: 'normal' },
      { name: 'gamma-plain', priority: undefined },
      { name: 'epsilon-low', priority: 'low' },
    ]);
    expect(firstChanges[3]).not.toHaveProperty('priority');

    const touched = new Date('2026-12-01T00:00:00Z');
    await fs.utimes(path.join(alphaDir, '.tspec.yaml'), touched, touched);
    await fs.utimes(alphaDir, touched, touched);

    const second = await runCLI(['change', 'list', '--sort', 'priority', '--json'], { cwd: rootDir });
    expect(second.exitCode, second.stdout + second.stderr).toBe(0);
    const secondChanges = JSON.parse(second.stdout).changes as Array<{ name: string }>;
    expect(secondChanges.map((entry) => entry.name)).toEqual(firstChanges.map((entry) => entry.name));

    const text = await runCLI(['change', 'list', '--sort', 'priority'], { cwd: rootDir });
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    const positions = firstChanges.map((entry) => text.stdout.indexOf(entry.name));
    expect(positions.every((pos) => pos >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('keeps default recent and name modes isolated from invalid priority and omits priority in JSON', async () => {
    await writeChange('oldest-high', 'schema: spec-driven\npriority: high\n', '2026-01-01T00:00:00Z');
    await writeChange('newest-bad', 'schema: spec-driven\npriority: urgent\n', '2026-01-03T00:00:00Z');

    const recent = await runCLI(['change', 'list', '--json'], { cwd: rootDir });
    expect(recent.exitCode, recent.stdout + recent.stderr).toBe(0);
    const recentChanges = JSON.parse(recent.stdout).changes as Array<Record<string, unknown>>;
    expect(recentChanges.map((entry) => entry.name)).toEqual(['newest-bad', 'oldest-high']);
    expect(recentChanges.every((entry) => !('priority' in entry))).toBe(true);

    const byName = await runCLI(['change', 'list', '--sort', 'name', '--json'], { cwd: rootDir });
    expect(byName.exitCode, byName.stdout + byName.stderr).toBe(0);
    const nameChanges = JSON.parse(byName.stdout).changes as Array<Record<string, unknown>>;
    expect(nameChanges.map((entry) => entry.name)).toEqual(['newest-bad', 'oldest-high']);
    expect(nameChanges.every((entry) => !('priority' in entry))).toBe(true);
  });

  it('blocks table and JSON output on invalid priority and rejects unknown --sort values', async () => {
    await writeChange('good-change', 'schema: spec-driven\npriority: high\n', '2026-01-01T00:00:00Z');
    await writeChange('bad-change', 'schema: spec-driven\npriority: urgent\n', '2026-01-02T00:00:00Z');

    for (const args of [
      ['change', 'list', '--sort', 'priority'],
      ['change', 'list', '--sort', 'priority', '--json'],
    ]) {
      const failed = await runCLI(args, { cwd: rootDir });
      expect(failed.exitCode).not.toBe(0);
      const combined = failed.stdout + failed.stderr;
      expect(combined).toContain('bad-change');
      expect(combined).toContain('.tspec.yaml');
      expect(combined).toContain('high, normal, low');
      expect(failed.stdout).not.toContain('good-change');
      expect(failed.stdout).not.toContain('Changes:');
    }

    const unknownSort = await runCLI(['change', 'list', '--sort', 'newest'], { cwd: rootDir });
    expect(unknownSort.exitCode).not.toBe(0);
    expect(unknownSort.stdout + unknownSort.stderr).toMatch(/recent.*name.*priority/);
  });
});
