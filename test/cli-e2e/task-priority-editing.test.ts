import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 60_000 });

describe('tspec task priority editing and dispatch JSON e2e', () => {
  let rootDir: string;
  let changeDir: string;
  let tasksPath: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-task-priority-edit-e2e-'));
    changeDir = path.join(rootDir, 'tspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(rootDir, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000002',
        'slug: demo',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n'),
      'utf-8'
    );
    tasksPath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(
      tasksPath,
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '',
      ].join('\n'),
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  async function runOk(args: string[]): Promise<Record<string, unknown>> {
    const res = await runCLI(args, { cwd: rootDir });
    expect(res.exitCode, res.stdout + res.stderr).toBe(0);
    return JSON.parse(res.stdout) as Record<string, unknown>;
  }

  async function applyPreviewed(args: string[]): Promise<Record<string, unknown>> {
    const preview = await runOk([...args, '--preview', '--json']);
    expect(preview.applied).toBe(false);
    const previewHash = String(preview.previewHash);
    return runOk([...args, '--preview-hash', previewHash, '--json']);
  }

  it('creates, preserves, updates, clears, splits, rejects invalid/parent edits, and exposes priority under --dispatch', async () => {
    await applyPreviewed([
      'task',
      'create',
      '--change',
      'demo',
      '--id',
      '1',
      '--title',
      'Parent group',
    ]);
    await applyPreviewed([
      'task',
      'create',
      '--change',
      'demo',
      '--id',
      '1.1',
      '--title',
      'Plain leaf',
      '--criteria',
      'Passes',
    ]);
    const highCreated = await applyPreviewed([
      'task',
      'create',
      '--change',
      'demo',
      '--id',
      '1.2',
      '--title',
      'High leaf',
      '--criteria',
      'Passes',
      '--priority',
      'high',
    ]);
    const highId = String((highCreated.details as Record<string, unknown>).orgId);

    const contentAfterCreate = await fs.readFile(tasksPath, 'utf-8');
    expect(contentAfterCreate).toContain(':PRIORITY: high');

    const badCreate = await runCLI(
      [
        'task',
        'create',
        '--change',
        'demo',
        '--id',
        '1.3',
        '--title',
        'Invalid priority leaf',
        '--priority',
        'urgent',
        '--preview',
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(badCreate.exitCode).not.toBe(0);
    expect(badCreate.stdout + badCreate.stderr).toContain('high, normal, low');
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(contentAfterCreate);

    const treeBefore = await runOk(['task', 'tree', '--change', 'demo', '--depth', '2', '--dispatch', '--json']);
    const parentNode = (treeBefore.nodes as Array<Record<string, unknown>>)[0];
    expect(parentNode).not.toHaveProperty('priority');
    const children = parentNode.children as Array<Record<string, unknown>>;
    expect(children.map((node) => node.title)).toEqual(['Plain leaf', 'High leaf']);
    expect(children[0]).not.toHaveProperty('priority');
    expect(children[1].priority).toBe('high');

    const shownHigh = await runOk(['task', 'show', `id:${highId}`, '--change', 'demo', '--dispatch', '--json']);
    expect((shownHigh.task as Record<string, unknown>).priority).toBe('high');
    const shownParent = await runOk(['task', 'show', '1', '--change', 'demo', '--dispatch', '--json']);
    expect(shownParent.task as Record<string, unknown>).not.toHaveProperty('priority');

    const parentEdit = await runCLI(
      [
        'task',
        'edit',
        '1',
        '--change',
        'demo',
        '--priority',
        'high',
        '--preview',
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(parentEdit.exitCode).not.toBe(0);
    expect(parentEdit.stdout + parentEdit.stderr).toMatch(/leaf tasks/i);
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(contentAfterCreate);

    const titlePreview = await runOk([
      'task',
      'edit',
      `id:${highId}`,
      '--change',
      'demo',
      '--title',
      'Renamed high leaf',
      '--preview',
      '--json',
    ]);
    const lowPreview = await runOk([
      'task',
      'edit',
      `id:${highId}`,
      '--change',
      'demo',
      '--title',
      'Renamed high leaf',
      '--priority',
      'low',
      '--preview',
      '--json',
    ]);
    expect(titlePreview.previewHash).not.toBe(lowPreview.previewHash);

    await runOk([
      'task',
      'edit',
      `id:${highId}`,
      '--change',
      'demo',
      '--title',
      'Renamed high leaf',
      '--preview-hash',
      String(titlePreview.previewHash),
      '--json',
    ]);
    const afterTitleEdit = await runOk(['task', 'show', `id:${highId}`, '--change', 'demo', '--dispatch', '--json']);
    expect((afterTitleEdit.task as Record<string, unknown>).priority).toBe('high');

    await applyPreviewed([
      'task',
      'edit',
      `id:${highId}`,
      '--change',
      'demo',
      '--priority',
      '',
    ]);
    const afterClear = await runOk(['task', 'show', `id:${highId}`, '--change', 'demo', '--dispatch', '--json']);
    expect(afterClear.task as Record<string, unknown>).not.toHaveProperty('priority');

    await applyPreviewed([
      'task',
      'edit',
      `id:${highId}`,
      '--change',
      'demo',
      '--priority',
      'high',
    ]);
    const splitResult = await applyPreviewed([
      'task',
      'split',
      `id:${highId}`,
      '--change',
      'demo',
      '--mode',
      'children',
      '--into',
      JSON.stringify({ id: 'a', title: 'Split A', criteria: 'Passes' }),
      '--into',
      JSON.stringify({ id: 'b', title: 'Split B', criteria: 'Passes' }),
    ]);
    const splitDetails = splitResult.details as Record<string, unknown>;
    expect((splitDetails.guidance as Record<string, unknown>).message).toContain('--priority');

    const treeAfterSplit = await runOk(['task', 'tree', '--change', 'demo', '--depth', '3', '--dispatch', '--json']);
    const afterParent = (treeAfterSplit.nodes as Array<Record<string, unknown>>)[0];
    const splitParent = (afterParent.children as Array<Record<string, unknown>>)[1];
    expect(splitParent).not.toHaveProperty('priority');
    for (const child of splitParent.children as Array<Record<string, unknown>>) {
      expect(child).not.toHaveProperty('priority');
    }
  });
});
