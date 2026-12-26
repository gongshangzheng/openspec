import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

const focusTaskOrgId = '01234567-89ab-cdef-0123-456789abcdef';
const initialSource = [
  '#+TITLE: Tasks',
  '#+STARTUP: num',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING | DONE CANCELLED',
  '',
  '* TODO Build',
  ':PROPERTIES:',
  `:ID: ${focusTaskOrgId}`,
  ':HANDLE: build',
  ':END:',
  '** TODO Core work',
  ':PROPERTIES:',
  ':ID: core',
  ':HANDLE: core',
  ':END:',
  'Core work',
  '*** Criteria',
  'Core passes',
  '',
].join('\n');

describe('task tree truncation contract', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-tree-truncation-'));
    const changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(cwd, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), initialSource);
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('reports hidden descendants and an explicit expansion command without truncating text', async () => {
    const depthOne = await runCLI(['task', 'tree', '--depth', '1', '--change', 'demo', '--json'], { cwd });
    expect(depthOne.exitCode, depthOne.stderr).toBe(0);
    const payload = JSON.parse(depthOne.stdout) as {
      truncation?: {
        visibleTaskCount: number;
        hiddenTaskCount: number;
        totalTaskCount: number;
        depth: number;
        expandArgs: string[];
      };
    };
    expect(payload.truncation).toEqual({
      visibleTaskCount: 1,
      hiddenTaskCount: 1,
      totalTaskCount: 2,
      depth: 1,
      expandArgs: ['task', 'tree', '--depth', '2', '--change', 'demo', '--json'],
    });

    const text = await runCLI(['task', 'tree', '--depth', '1', '--change', 'demo'], { cwd });
    expect(text.stdout).toContain('(+1 hidden; rerun with --depth 2)');

    const depthTwo = await runCLI(['task', 'tree', '--depth', '2', '--change', 'demo', '--json'], { cwd });
    const expanded = JSON.parse(depthTwo.stdout) as { truncation?: unknown };
    expect(expanded.truncation).toBeUndefined();
  }, 60_000);

  it('uses the semantic handle and omits raw UUIDs from focused expandArgs', async () => {
    const result = await runCLI(['task', 'tree', 'build', '--depth', '1', '--change', 'demo', '--json'], { cwd });
    expect(result.exitCode, result.stderr).toBe(0);
    const payload = JSON.parse(result.stdout) as {
      focus?: string;
      truncation?: { expandArgs: string[] };
    };
    expect(payload.focus).toBe('build');
    expect(payload.truncation?.expandArgs).toEqual([
      'task',
      'tree',
      'build',
      '--depth',
      '2',
      '--change',
      'demo',
      '--json',
    ]);
    expect(payload.truncation?.expandArgs.join(' ')).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu);
  }, 60_000);
});
