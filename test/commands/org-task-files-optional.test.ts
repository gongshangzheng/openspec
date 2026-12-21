import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 60_000 });

let cwd: string;
let changeDir: string;

const validDeltaOrg = [
  '* ADDED Requirements',
  '** Requirement: Org change SHALL validate with tasks',
  'The change SHALL validate its Org delta and task declarations.',
  '*** Scenario: Validate the Org change',
  '- *WHEN* validate runs',
  '- *THEN* the change remains valid',
].join('\n');

function tasksSource(filesLine?: string): string {
  return [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '',
    '* TODO Ship the change',
    ':PROPERTIES:',
    ':ID: ship-change',
    ...(filesLine !== undefined ? [`:FILES: ${filesLine}`] : []),
    ':DRIVER: orca',
    ':END:',
    'Implement the change.',
    '** Acceptance Criteria',
    'The change is validated.',
    '',
  ].join('\n');
}

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-files-optional-'));
  changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
  const deltaDir = path.join(changeDir, 'specs', 'alpha');
  await fs.mkdir(deltaDir, { recursive: true });
  await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
  await fs.writeFile(path.join(deltaDir, 'spec.org'), validDeltaOrg + '\n');
  await fs.writeFile(path.join(changeDir, 'tasks.org'), tasksSource());
});

afterEach(async () => {
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('optional :FILES: task scope', () => {
  it('validates and graphs a leaf task without :FILES: without errors', async () => {
    const validation = await runCLI(['change', 'validate', 'demo', '--strict', '--json'], { cwd });
    expect(validation.exitCode, validation.stderr + validation.stdout).toBe(0);
    const validated = JSON.parse(validation.stdout);
    expect(validated.items[0].valid).toBe(true);
    expect(validated.items[0].issues.filter((issue: { level: string }) => issue.level === 'ERROR')).toEqual([]);

    const graph = await runCLI(['task', 'graph', '--change', 'demo', '--json'], { cwd });
    expect(graph.exitCode, graph.stderr + graph.stdout).toBe(0);
    const payload = JSON.parse(graph.stdout);
    expect(payload.graph.diagnostics).toEqual([]);
    expect(payload.graph.nodes).toEqual([
      expect.objectContaining({ id: 'ship-change', state: 'TODO' }),
    ]);

    const graphText = await runCLI(['task', 'graph', '--change', 'demo'], { cwd });
    expect(graphText.exitCode, graphText.stderr + graphText.stdout).toBe(0);
  });

  it('still validates :FILES: syntax and conflicts when the optional scope is declared', async () => {
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      tasksSource('../outside.ts,src/core/**'),
      'utf-8'
    );
    const validation = await runCLI(['change', 'validate', 'demo', '--strict', '--json'], { cwd });
    expect(validation.exitCode).toBe(1);
    const validated = JSON.parse(validation.stdout);
    expect(validated.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          message: expect.stringContaining('Invalid :FILES: entry'),
        }),
      ])
    );
  });
});
