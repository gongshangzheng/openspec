import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphPaths,
} from '../../src/core/org-task-graph-store.js';
import { METADATA_FILENAME } from '../../src/utils/change-metadata.js';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 60_000 });

const TASKS_HEADER = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  '',
].join('\n');

interface ChangeListEntry {
  name: string;
  priority?: string;
}

interface DispatchNode {
  id: string;
  handle?: string;
  title: string;
  priority?: string;
  children?: DispatchNode[];
}

interface RunnableTask {
  handle: string;
  orgId: string;
  priority?: string;
}

interface ValidationIssue {
  level: string;
  path: string;
  line?: number;
  message: string;
}

describe('tspec task-priority full lifecycle e2e', () => {
  let rootDir: string;
  let changesDir: string;
  let cacheDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-priority-lifecycle-e2e-'));
    changesDir = path.join(rootDir, 'tspec', 'changes');
    cacheDir = path.join(rootDir, '.cache');
    await fs.mkdir(changesDir, { recursive: true });
    await fs.writeFile(path.join(rootDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  async function writeChange(
    name: string,
    id: string,
    extraMetadataLines: readonly string[],
    tasksContent: string,
    mtimeIso: string
  ): Promise<{ dir: string; tasksPath: string }> {
    const dir = path.join(changesDir, name);
    await fs.mkdir(dir, { recursive: true });
    const metaPath = path.join(dir, METADATA_FILENAME);
    await fs.writeFile(
      metaPath,
      [
        'schema: spec-driven-org',
        `id: ${id}`,
        `slug: ${name}`,
        'state: active',
        'created: 2026-01-01',
        'skip_specs: true',
        ...extraMetadataLines,
        '',
      ].join('\n'),
      'utf-8'
    );
    const tasksPath = path.join(dir, 'tasks.org');
    await fs.writeFile(tasksPath, tasksContent, 'utf-8');
    const mtime = new Date(mtimeIso);
    await fs.utimes(metaPath, mtime, mtime);
    await fs.utimes(tasksPath, mtime, mtime);
    await fs.utimes(dir, mtime, mtime);
    return { dir, tasksPath };
  }

  async function runJson<T>(
    args: readonly string[],
    env?: Record<string, string | undefined>
  ): Promise<T> {
    const result = await runCLI([...args], { cwd: rootDir, env });
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    return JSON.parse(result.stdout) as T;
  }

  async function applyPreviewed(
    args: readonly string[]
  ): Promise<{ details: Record<string, unknown>; previewHash: string }> {
    const preview = await runJson<{ applied: boolean; previewHash: string }>([
      ...args,
      '--preview',
      '--json',
    ]);
    expect(preview.applied).toBe(false);
    const applied = await runJson<{ details: Record<string, unknown> }>([
      ...args,
      '--preview-hash',
      preview.previewHash,
      '--json',
    ]);
    return { details: applied.details, previewHash: preview.previewHash };
  }

  it('exercises baseline parity, create, list --sort priority, show/tree --dispatch, next/runnable/waves, cache isolation, edit, clear, and strict validate', async () => {
    const lowChange = await writeChange(
      'a-low',
      '00000000-0000-4000-8000-000000000001',
      ['priority: low'],
      TASKS_HEADER,
      '2026-01-05T00:00:00Z'
    );
    const plainTasks = [
      TASKS_HEADER,
      '* TODO Plain first',
      ':PROPERTIES:',
      ':ID: 11111111-1111-4111-8111-111111111111',
      ':HANDLE: plain-first',
      ':END:',
      '* TODO Plain second',
      ':PROPERTIES:',
      ':ID: 22222222-2222-4222-8222-222222222222',
      ':HANDLE: plain-second',
      ':END:',
      '',
    ].join('\n');
    await writeChange(
      'b-plain',
      '00000000-0000-4000-8000-000000000002',
      [],
      plainTasks,
      '2026-01-03T00:00:00Z'
    );
    const highChange = await writeChange(
      'z-high',
      '00000000-0000-4000-8000-000000000003',
      ['priority: high'],
      TASKS_HEADER,
      '2026-01-01T00:00:00Z'
    );

    const recentList = await runJson<{ changes: ChangeListEntry[] }>(['change', 'list', '--json']);
    expect(recentList.changes.map((entry) => entry.name)).toEqual(['a-low', 'b-plain', 'z-high']);
    expect(recentList.changes.every((entry) => !('priority' in entry))).toBe(true);

    const nameList = await runJson<{ changes: ChangeListEntry[] }>([
      'change',
      'list',
      '--sort',
      'name',
      '--json',
    ]);
    expect(nameList.changes.map((entry) => entry.name)).toEqual(['a-low', 'b-plain', 'z-high']);
    expect(nameList.changes.every((entry) => !('priority' in entry))).toBe(true);

    const priorityList = await runJson<{ changes: ChangeListEntry[] }>([
      'change',
      'list',
      '--sort',
      'priority',
      '--json',
    ]);
    expect(priorityList.changes.map(({ name, priority }) => ({ name, priority }))).toEqual([
      { name: 'z-high', priority: 'high' },
      { name: 'b-plain', priority: undefined },
      { name: 'a-low', priority: 'low' },
    ]);
    expect(priorityList.changes[1]).not.toHaveProperty('priority');

    const plainNext = await runJson<{
      groups: Array<{ change: string; tasks: Array<{ task: string }> }>;
    }>(['task', 'next', '--change', 'b-plain', '--json']);
    expect(plainNext.groups[0].tasks.map((task) => task.task)).toEqual([
      'plain-first',
      'plain-second',
    ]);

    const plainRunnable = await runJson<{
      runnable: { startable: RunnableTask[]; blocked: RunnableTask[] };
    }>(['task', 'next', '--runnable', '--change', 'b-plain', '--json']);
    expect(plainRunnable.runnable.startable.map((task) => task.handle)).toEqual([
      'plain-first',
      'plain-second',
    ]);
    expect(plainRunnable.runnable.startable.every((task) => !('priority' in task))).toBe(true);

    await applyPreviewed([
      'task',
      'create',
      '--change',
      'z-high',
      '--id',
      '1',
      '--handle',
      'grp',
      '--title',
      'Group',
    ]);
    const lowLeaf = await applyPreviewed([
      'task',
      'create',
      '--change',
      'z-high',
      '--id',
      '1.1',
      '--handle',
      'low-leaf',
      '--title',
      'Low leaf',
      '--criteria',
      'Passes',
      '--files',
      'src/shared.ts',
      '--priority',
      'low',
    ]);
    const lowLeafId = String(lowLeaf.details.orgId);

    const plainLeaf = await applyPreviewed([
      'task',
      'create',
      '--change',
      'z-high',
      '--id',
      '1.2',
      '--handle',
      'plain-leaf',
      '--title',
      'Plain leaf',
      '--criteria',
      'Passes',
      '--files',
      'src/plain.ts',
    ]);
    const plainLeafId = String(plainLeaf.details.orgId);

    const highLeaf = await applyPreviewed([
      'task',
      'create',
      '--change',
      'z-high',
      '--id',
      '1.3',
      '--handle',
      'high-leaf',
      '--title',
      'High leaf',
      '--criteria',
      'Passes',
      '--files',
      'src/shared.ts',
      '--priority',
      'high',
    ]);
    const highLeafId = String(highLeaf.details.orgId);

    await applyPreviewed([
      'task',
      'create',
      '--change',
      'z-high',
      '--id',
      '1.4',
      '--handle',
      'blocked-low',
      '--title',
      'Blocked low',
      '--criteria',
      'Passes',
      '--depends-on',
      `id:${lowLeafId}`,
      '--priority',
      'low',
    ]);
    await applyPreviewed([
      'task',
      'create',
      '--change',
      'z-high',
      '--id',
      '1.5',
      '--handle',
      'blocked-high',
      '--title',
      'Blocked high',
      '--criteria',
      'Passes',
      '--depends-on',
      `id:${lowLeafId}`,
      '--priority',
      'high',
    ]);

    const tree = await runJson<{ nodes: DispatchNode[] }>([
      'task',
      'tree',
      '--change',
      'z-high',
      '--depth',
      '2',
      '--dispatch',
      '--json',
    ]);
    const rootNode = tree.nodes[0];
    expect(rootNode).not.toHaveProperty('priority');
    const children = rootNode.children ?? [];
    expect(children.map((node) => node.handle)).toEqual([
      'low-leaf',
      'plain-leaf',
      'high-leaf',
      'blocked-low',
      'blocked-high',
    ]);
    expect(children[0].priority).toBe('low');
    expect(children[1]).not.toHaveProperty('priority');
    expect(children[2].priority).toBe('high');
    expect(children[3].priority).toBe('low');
    expect(children[4].priority).toBe('high');

    const shownHigh = await runJson<{ task: DispatchNode }>([
      'task',
      'show',
      `id:${highLeafId}`,
      '--change',
      'z-high',
      '--dispatch',
      '--json',
    ]);
    expect(shownHigh.task.priority).toBe('high');
    const shownPlain = await runJson<{ task: DispatchNode }>([
      'task',
      'show',
      `id:${plainLeafId}`,
      '--change',
      'z-high',
      '--dispatch',
      '--json',
    ]);
    expect(shownPlain.task).not.toHaveProperty('priority');

    const singleNext = await runJson<{
      groups: Array<{ change: string; tasks: Array<{ task: string }> }>;
    }>(['task', 'next', '--change', 'z-high', '--json']);
    expect(singleNext.groups[0].tasks.map((task) => task.task)).toEqual([
      'high-leaf',
      'plain-leaf',
      'low-leaf',
    ]);

    await applyPreviewed([
      'task',
      'create',
      '--change',
      'a-low',
      '--id',
      '1',
      '--handle',
      'a-low-task',
      '--title',
      'Low change task',
      '--criteria',
      'Passes',
    ]);
    const allChangesNext = await runJson<{
      groups: Array<{ change: string }>;
    }>(['task', 'next', '--json']);
    expect(allChangesNext.groups.map((group) => group.change)).toEqual([
      'a-low',
      'b-plain',
      'z-high',
    ]);
    expect(await fs.readFile(lowChange.tasksPath, 'utf-8')).not.toContain(':PRIORITY:');

    const runnableWithWaves = await runJson<{
      runnable: { startable: RunnableTask[]; blocked: RunnableTask[] };
      waves: Array<{ index: number; tasks: Array<{ handle: string; priority?: string }> }>;
    }>(['task', 'next', '--runnable', '--waves', '--change', 'z-high', '--json']);
    expect(
      runnableWithWaves.runnable.startable.map(({ handle, priority }) => ({ handle, priority }))
    ).toEqual([
      { handle: 'high-leaf', priority: 'high' },
      { handle: 'plain-leaf', priority: undefined },
      { handle: 'low-leaf', priority: 'low' },
    ]);
    expect(runnableWithWaves.runnable.startable[1]).not.toHaveProperty('priority');
    expect(runnableWithWaves.runnable.blocked.map((task) => task.handle)).toEqual([
      'blocked-low',
      'blocked-high',
    ]);
    expect(
      runnableWithWaves.waves.map((wave) => wave.tasks.map((task) => task.handle))
    ).toEqual([['high-leaf', 'plain-leaf'], ['low-leaf']]);

    const cacheEnv = { TSPEC_CACHE_DIR: cacheDir };
    const readyRes = await runCLI(['task', 'ready', '--change', 'z-high', '--json'], {
      cwd: rootDir,
      env: cacheEnv,
    });
    expect(readyRes.exitCode).toBe(1);
    const highTasksRaw = await fs.readFile(highChange.tasksPath);
    const graphPath = resolveOrgTaskGraphPaths(highChange.dir, highChange.tasksPath, {
      env: cacheEnv,
      sourceSha256: computeOrgTaskSourceSha256(highTasksRaw),
    }).graphPath;
    const rawCache = await fs.readFile(graphPath, 'utf-8');
    expect(rawCache).not.toContain('"priority"');
    expect(rawCache).not.toContain('PRIORITY');

    const shownHighWithCache = await runJson<{ task: DispatchNode }>(
      ['task', 'show', `id:${highLeafId}`, '--change', 'z-high', '--dispatch', '--json'],
      cacheEnv
    );
    expect(shownHighWithCache.task.priority).toBe('high');

    const titlePreview = await runJson<{ previewHash: string }>([
      'task',
      'edit',
      `id:${highLeafId}`,
      '--change',
      'z-high',
      '--title',
      'High leaf renamed',
      '--preview',
      '--json',
    ]);
    const normalPreview = await runJson<{ previewHash: string }>([
      'task',
      'edit',
      `id:${highLeafId}`,
      '--change',
      'z-high',
      '--title',
      'High leaf renamed',
      '--priority',
      'normal',
      '--preview',
      '--json',
    ]);
    expect(titlePreview.previewHash).not.toBe(normalPreview.previewHash);

    await runJson([
      'task',
      'edit',
      `id:${highLeafId}`,
      '--change',
      'z-high',
      '--title',
      'High leaf renamed',
      '--preview-hash',
      titlePreview.previewHash,
      '--json',
    ]);
    const afterRename = await runJson<{ task: DispatchNode }>([
      'task',
      'show',
      `id:${highLeafId}`,
      '--change',
      'z-high',
      '--dispatch',
      '--json',
    ]);
    expect(afterRename.task.priority).toBe('high');

    await applyPreviewed([
      'task',
      'edit',
      `id:${lowLeafId}`,
      '--change',
      'z-high',
      '--priority',
      'normal',
    ]);
    const afterPromote = await runJson<{
      runnable: { startable: RunnableTask[] };
    }>(['task', 'next', '--runnable', '--change', 'z-high', '--json']);
    expect(afterPromote.runnable.startable.map((task) => task.handle)).toEqual([
      'high-leaf',
      'low-leaf',
      'plain-leaf',
    ]);

    await applyPreviewed([
      'task',
      'edit',
      `id:${highLeafId}`,
      '--change',
      'z-high',
      '--priority',
      '',
    ]);
    const afterClear = await runJson<{ task: DispatchNode }>([
      'task',
      'show',
      `id:${highLeafId}`,
      '--change',
      'z-high',
      '--dispatch',
      '--json',
    ]);
    expect(afterClear.task).not.toHaveProperty('priority');

    const afterClearRunnable = await runJson<{
      runnable: { startable: RunnableTask[] };
    }>(['task', 'next', '--runnable', '--change', 'z-high', '--json']);
    expect(afterClearRunnable.runnable.startable.map((task) => task.handle)).toEqual([
      'low-leaf',
      'plain-leaf',
      'high-leaf',
    ]);

    const validation = await runJson<{
      items: Array<{ valid: boolean; issues: ValidationIssue[] }>;
    }>(['change', 'validate', 'z-high', '--strict', '--json']);
    expect(validation.items[0].valid).toBe(true);
    expect(validation.items[0].issues.filter((issue) => issue.path === METADATA_FILENAME)).toEqual(
      []
    );
  });

  it('rejects invalid change-level and leaf-level priorities, emits validate ERRORs, and isolates unrelated commands', async () => {
    await writeChange(
      'good-meta',
      '00000000-0000-4000-8000-000000000010',
      ['priority: high'],
      TASKS_HEADER,
      '2026-01-01T00:00:00Z'
    );
    await writeChange(
      'bad-meta',
      '00000000-0000-4000-8000-000000000011',
      ['priority: urgent', 'mystery_key: true'],
      TASKS_HEADER,
      '2026-01-02T00:00:00Z'
    );

    const recent = await runJson<{ changes: ChangeListEntry[] }>(['change', 'list', '--json']);
    expect(recent.changes.map((entry) => entry.name)).toEqual(['bad-meta', 'good-meta']);
    expect(recent.changes.every((entry) => !('priority' in entry))).toBe(true);

    const byName = await runJson<{ changes: ChangeListEntry[] }>([
      'change',
      'list',
      '--sort',
      'name',
      '--json',
    ]);
    expect(byName.changes.map((entry) => entry.name)).toEqual(['bad-meta', 'good-meta']);
    expect(byName.changes.every((entry) => !('priority' in entry))).toBe(true);

    const status = await runCLI(['status', '--change', 'bad-meta', '--json'], { cwd: rootDir });
    expect(status.exitCode, status.stdout + status.stderr).toBe(0);
    const instructions = await runCLI(['instructions', 'tasks', '--change', 'bad-meta', '--json'], {
      cwd: rootDir,
    });
    expect(instructions.exitCode, instructions.stdout + instructions.stderr).toBe(0);

    for (const args of [
      ['change', 'list', '--sort', 'priority'],
      ['change', 'list', '--sort', 'priority', '--json'],
    ]) {
      const failed = await runCLI(args, { cwd: rootDir });
      expect(failed.exitCode).not.toBe(0);
      expect(failed.stdout + failed.stderr).toContain('bad-meta');
      expect(failed.stdout + failed.stderr).toContain(METADATA_FILENAME);
      expect(failed.stdout + failed.stderr).toContain('high, normal, low');
      expect(failed.stdout).not.toContain('good-meta');
    }

    const unknownSort = await runCLI(['change', 'list', '--sort', 'newest'], { cwd: rootDir });
    expect(unknownSort.exitCode).not.toBe(0);
    expect(unknownSort.stdout + unknownSort.stderr).toMatch(/recent.*name.*priority/);

    const badMetaVal = await runCLI(['change', 'validate', 'bad-meta', '--json'], { cwd: rootDir });
    expect(badMetaVal.exitCode).not.toBe(0);
    const badMetaPayload = JSON.parse(badMetaVal.stdout) as {
      items: Array<{ valid: boolean; issues: ValidationIssue[] }>;
    };
    expect(badMetaPayload.items[0].valid).toBe(false);
    expect(badMetaPayload.items[0].issues).toContainEqual(
      expect.objectContaining({
        level: 'ERROR',
        path: METADATA_FILENAME,
        message: expect.stringMatching(/bad-meta.*\.tspec\.yaml.*high, normal, low/),
      })
    );
    expect(badMetaPayload.items[0].issues).toContainEqual(
      expect.objectContaining({
        level: 'WARNING',
        path: METADATA_FILENAME,
        message: expect.stringContaining('mystery_key'),
      })
    );

    const badLeafSource = [
      TASKS_HEADER,
      '* TODO Invalid priority leaf',
      ':PROPERTIES:',
      ':ID: 33333333-3333-4333-8333-333333333333',
      ':HANDLE: bad-leaf',
      ':PRIORITY: urgent',
      ':END:',
      '* TODO Valid sibling',
      ':PROPERTIES:',
      ':ID: 44444444-4444-4444-8444-444444444444',
      ':HANDLE: good-sibling',
      ':PRIORITY: high',
      ':END:',
      '',
    ].join('\n');
    const badLeaf = await writeChange(
      'bad-leaf',
      '00000000-0000-4000-8000-000000000012',
      [],
      badLeafSource,
      '2026-01-03T00:00:00Z'
    );

    const shownInvalid = await runJson<{ task: DispatchNode }>([
      'task',
      'show',
      'bad-leaf',
      '--change',
      'bad-leaf',
      '--dispatch',
      '--json',
    ]);
    expect(shownInvalid.task.priority).toBe('urgent');

    for (const args of [
      ['task', 'next', '--change', 'bad-leaf', '--json'],
      ['task', 'next', '--runnable', '--change', 'bad-leaf', '--json'],
      ['task', 'next', '--runnable', '--waves', '--change', 'bad-leaf', '--json'],
    ]) {
      const failed = await runCLI(args, { cwd: rootDir });
      expect(failed.exitCode).not.toBe(0);
      const output = failed.stdout + failed.stderr;
      expect(output).toContain('33333333-3333-4333-8333-333333333333');
      expect(output).toContain(':9');
      expect(output).toContain('high, normal, low');
      expect(failed.stdout).not.toContain('good-sibling');
    }

    const badLeafVal = await runCLI(['change', 'validate', 'bad-leaf', '--json'], { cwd: rootDir });
    expect(badLeafVal.exitCode).not.toBe(0);
    expect(badLeafVal.stdout).not.toContain('validate_error');
    const badLeafPayload = JSON.parse(badLeafVal.stdout) as {
      items: Array<{ valid: boolean; issues: ValidationIssue[] }>;
    };
    expect(badLeafPayload.items[0].valid).toBe(false);
    expect(badLeafPayload.items[0].issues).toContainEqual(
      expect.objectContaining({
        level: 'ERROR',
        path: 'tasks.org',
        line: 9,
        message: expect.stringMatching(/33333333-3333-4333-8333-333333333333.*high, normal, low/),
      })
    );

    const invalidCreate = await runCLI(
      [
        'task',
        'create',
        '--change',
        'bad-leaf',
        '--id',
        '3',
        '--title',
        'Rejected create',
        '--priority',
        'urgent',
        '--preview',
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(invalidCreate.exitCode).not.toBe(0);
    expect(invalidCreate.stdout + invalidCreate.stderr).toContain('high, normal, low');
    expect(await fs.readFile(badLeaf.tasksPath, 'utf-8')).toBe(badLeafSource);

    await fs.writeFile(
      badLeaf.tasksPath,
      [
        TASKS_HEADER,
        '* TODO Parent with priority',
        ':PROPERTIES:',
        ':ID: 55555555-5555-4555-8555-555555555555',
        ':HANDLE: bad-parent',
        ':PRIORITY: high',
        ':END:',
        '** TODO Child',
        ':PROPERTIES:',
        ':ID: 66666666-6666-4666-8666-666666666666',
        ':HANDLE: child-task',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );
    const parentTree = await runCLI(
      ['task', 'tree', '--change', 'bad-leaf', '--depth', '2', '--json'],
      { cwd: rootDir }
    );
    expect(parentTree.exitCode).not.toBe(0);
    expect(parentTree.stdout + parentTree.stderr).toContain(':PRIORITY: is only allowed on leaf tasks');

    const parentVal = await runCLI(['change', 'validate', 'bad-leaf', '--json'], { cwd: rootDir });
    expect(parentVal.exitCode).not.toBe(0);
    const parentPayload = JSON.parse(parentVal.stdout) as {
      items: Array<{ valid: boolean; issues: ValidationIssue[] }>;
    };
    expect(parentPayload.items[0].issues).toContainEqual(
      expect.objectContaining({
        level: 'ERROR',
        path: 'tasks.org',
        line: 9,
        message: expect.stringContaining(':PRIORITY: is only allowed on leaf tasks'),
      })
    );
  });
});
