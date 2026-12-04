import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ORG_TASK_GRAPH_FILENAME } from '../../src/core/org-task-graph-store.js';
import { taskBatchCommand, type TaskBatchOptions } from '../../src/commands/task.js';

// `task batch` is registered on the CLI by a later leaf; these cases drive the
// command handler directly so the transaction semantics can be asserted today.
vi.setConfig({ testTimeout: 60_000 });

let cwd: string;
let changeDir: string;
let sourcePath: string;
let graphPath: string;
let previousCwd: string;

const header = [
  '#+OPENSPEC_TASK_MODEL: leaf-v1',
  '#+TODO: TODO DOING | DONE CANCELLED',
];

function independentSource(): string {
  return [
    ...header,
    '* TODO Batch A', ':PROPERTIES:', ':ID: batch-a', ':END:',
    '*** Acceptance Criteria', 'Batch A criterion',
    '* TODO Batch B', ':PROPERTIES:', ':ID: batch-b', ':END:',
    '*** Acceptance Criteria', 'Batch B criterion',
    '* TODO Batch C', ':PROPERTIES:', ':ID: batch-c', ':END:',
    '*** Acceptance Criteria', 'Batch C criterion',
    '',
  ].join('\n');
}

function blockedSource(): string {
  return [
    ...header,
    '* TODO Batch A', ':PROPERTIES:', ':ID: batch-a', ':END:',
    '*** Acceptance Criteria', 'Batch A criterion',
    '* TODO Batch B', ':PROPERTIES:', ':ID: batch-b', ':DEPENDS_ON: batch-a', ':END:',
    '*** Acceptance Criteria', 'Batch B criterion',
    '',
  ].join('\n');
}

beforeEach(async () => {
  previousCwd = process.cwd();
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-batch-'));
  changeDir = path.join(cwd, 'openspec', 'changes', 'demo');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
  sourcePath = path.join(changeDir, 'tasks.org');
  graphPath = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);
  await fs.writeFile(sourcePath, independentSource());
  process.chdir(cwd);
});

afterEach(async () => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  process.chdir(previousCwd);
  await fs.rm(cwd, { recursive: true, force: true });
});

async function capture(fn: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.join(' '));
  });
  const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    lines.push(args.join(' '));
  });
  try {
    await fn();
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
  return lines.join('\n');
}

function batch(options: Partial<TaskBatchOptions> = {}): TaskBatchOptions {
  return { change: 'demo', action: 'start', task: [], ...options };
}

function sourceRenames(spy: { mock: { calls: unknown[][] } }): number {
  return spy.mock.calls.filter((call: unknown[]) => String(call[1]).endsWith('tasks.org')).length;
}

describe('openspec task batch (one lock, one atomic write)', () => {
  it('moves every member of a batch in a single source write', async () => {
    const renameSpy = vi.spyOn(fs, 'rename');
    const payload = JSON.parse(
      await capture(() =>
        taskBatchCommand(
          batch({
            json: true,
            task: ['id:batch-a', 'id:batch-b', 'id:batch-c'],
          })
        )
      )
    );

    expect(payload).toMatchObject({
      operation: 'batch',
      action: 'start',
      preview: false,
      applied: true,
      changed: true,
    });
    expect((payload.items as Array<{ orgId: string; status: string }>).map((item) => [
      item.orgId,
      item.status,
    ])).toEqual([
      ['batch-a', 'applied'],
      ['batch-b', 'applied'],
      ['batch-c', 'applied'],
    ]);
    expect(payload.graph).toMatchObject({ status: 'refreshed', persisted: true });
    expect(sourceRenames(renameSpy)).toBe(1);

    const written = await fs.readFile(sourcePath, 'utf8');
    expect(written.match(/\* DOING Batch [ABC]/g)).toHaveLength(3);
    expect(written).not.toMatch(/\* TODO Batch/);
  });

  it('rejects the whole batch and keeps the file byte-identical when one item fails its gate', async () => {
    await fs.writeFile(sourcePath, blockedSource());
    const before = await fs.readFile(sourcePath);
    const renameSpy = vi.spyOn(fs, 'rename');

    const payload = JSON.parse(
      await capture(() =>
        taskBatchCommand(
          batch({ json: true, task: ['id:batch-a', 'id:batch-b'] })
        )
      )
    );

    expect(payload.applied).toBe(false);
    expect(payload.changed).toBe(false);
    expect(payload.error).toMatchObject({ code: 'unsatisfied_dependency' });
    expect(payload.items[0]).toMatchObject({ orgId: 'batch-a', status: 'applied' });
    expect(payload.items[1]).toMatchObject({
      orgId: 'batch-b',
      status: 'rejected',
      code: 'unsatisfied_dependency',
    });
    // Nothing was staged or published for the source, and the bytes never moved.
    expect(sourceRenames(renameSpy)).toBe(0);
    expect(await fs.readFile(sourcePath)).toEqual(before);
    await expect(fs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects position selectors before any store or task file is read', async () => {
    const before = await fs.readFile(sourcePath);

    await expect(
      taskBatchCommand(batch({ change: 'missing-change', task: ['1.1'] }))
    ).rejects.toMatchObject({
      diagnostic: { code: 'batch_position_selector_rejected' },
    });

    // The unknown change was never resolved, so the position rejection ran first.
    expect(await fs.readFile(sourcePath)).toEqual(before);
    await expect(fs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects an invalid action before any read', async () => {
    await expect(
      taskBatchCommand(batch({ change: 'missing-change', action: 'finish', task: ['id:batch-a'] }))
    ).rejects.toMatchObject({ diagnostic: { code: 'invalid_batch_request' } });
  });

  it('previews and applies the same batch hash, and refuses a stale hash without writing', async () => {
    const preview = JSON.parse(
      await capture(() =>
        taskBatchCommand(
          batch({ json: true, preview: true, task: ['id:batch-a', 'id:batch-b'] })
        )
      )
    );
    expect(preview).toMatchObject({ preview: true, applied: false });
    expect(typeof preview.previewHash).toBe('string');
    expect(preview.diff).toContain('DOING');

    const applied = JSON.parse(
      await capture(() =>
        taskBatchCommand(
          batch({
            json: true,
            previewHash: preview.previewHash,
            task: ['id:batch-a', 'id:batch-b'],
          })
        )
      )
    );
    expect(applied.applied).toBe(true);

    // A second preview's hash no longer matches once the source drifts.
    await fs.writeFile(sourcePath, independentSource());
    const secondPreview = JSON.parse(
      await capture(() =>
        taskBatchCommand(batch({ json: true, preview: true, task: ['id:batch-a'] }))
      )
    );
    await fs.appendFile(sourcePath, '\n');
    const drifted = await fs.readFile(sourcePath, 'utf8');

    await expect(
      taskBatchCommand(
        batch({ json: true, previewHash: secondPreview.previewHash, task: ['id:batch-a'] })
      )
    ).rejects.toMatchObject({ diagnostic: { code: 'preview_hash_mismatch' } });
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(drifted);
  });

  it('marks a batch with no state change as not applied without any source write', async () => {
    await fs.writeFile(
      sourcePath,
      blockedSource().replace('* TODO Batch A', '* DOING Batch A')
    );
    const renameSpy = vi.spyOn(fs, 'rename');
    const payload = JSON.parse(
      await capture(() =>
        taskBatchCommand(batch({ json: true, task: ['id:batch-a'] }))
      )
    );

    expect(payload.applied).toBe(false);
    expect(payload.error).toBeUndefined();
    expect(payload.items[0]).toMatchObject({ orgId: 'batch-a', status: 'skipped' });
    expect(sourceRenames(renameSpy)).toBe(0);
    expect(process.exitCode).toBeUndefined();
  });
});
