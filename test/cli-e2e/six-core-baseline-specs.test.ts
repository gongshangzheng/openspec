import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXPECTED_CORE_SPECS = [
  'change-lifecycle',
  'decision-nodes',
  'optional-fsm-rules',
  'single-skill-and-cli-contract',
  'task-graph',
  'task-verify-state',
] as const;

const tempDirs: string[] = [];

async function createTaskProject(): Promise<{ projectDir: string; tasksPath: string; initialTasks: string }> {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-six-core-'));
  tempDirs.push(projectDir);
  const changeDir = path.join(projectDir, 'tspec', 'changes', 'scope-check');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(projectDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  await fs.writeFile(
    path.join(changeDir, '.tspec.yaml'),
    'schema: spec-driven-org\nskip_specs: true\n',
    'utf-8'
  );
  await fs.writeFile(
    path.join(changeDir, 'proposal.org'),
    '#+TITLE: Scope Check\n\n* Why\n\nVerify single-target acceptance rejection without mutating tasks.\n\n* What Changes\n\n- None\n',
    'utf-8'
  );
  const initialTasks = `#+TITLE: Tasks
#+TSPEC_TASK_MODEL: workflow-v1
#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED

* DOING First task
:PROPERTIES:
:ID: 11111111-1111-4111-8111-111111111111
:HANDLE: first-task
:DRIVER: worker-a
:END:
** Criteria
*** Check
:PROPERTIES:
:ID: 22222222-2222-4222-8222-222222222222
:SLUG: check
:VERIFIER: intelligence
:END:
Verify first task.

* VERIFY Second task
:PROPERTIES:
:ID: 33333333-3333-4333-8333-333333333333
:HANDLE: second-task
:DRIVER: worker-a
:END:
** Criteria
*** Check
:PROPERTIES:
:ID: 44444444-4444-4444-8444-444444444444
:SLUG: check
:VERIFIER: intelligence
:END:
Verify second task.
`;
  const tasksPath = path.join(changeDir, 'tasks.org');
  await fs.writeFile(tasksPath, initialTasks, 'utf-8');
  return { projectDir, tasksPath, initialTasks };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('six-core-baseline-specs (entry-2 and single-target scope checks)', () => {
  it('lists and strictly validates all six core baseline specs without legacy strings or quick/new duplication', async () => {
    const listed = await runCLI(['spec', 'list', '--json'], { cwd: repoRoot, timeoutMs: 30_000 });
    expect(listed.exitCode, listed.stdout + listed.stderr).toBe(0);
    const entries = JSON.parse(listed.stdout) as Array<{ id: string; specFile: string }>;
    expect(entries.map((entry) => entry.id)).toEqual([...EXPECTED_CORE_SPECS]);

    for (const id of EXPECTED_CORE_SPECS) {
      const validated = await runCLI(['spec', 'validate', id, '--strict'], {
        cwd: repoRoot,
        timeoutMs: 30_000,
      });
      expect(validated.exitCode, `${id}: ${validated.stdout}${validated.stderr}`).toBe(0);

      const content = await fs.readFile(path.join(repoRoot, 'tspec', 'specs', id, 'spec.org'), 'utf-8');
      for (const forbidden of [/openspec\//i, /model\.mmd/i, /models\//i, /openspec-model/i, /\btask done\b/i]) {
        expect(content, `${id} matched ${forbidden}`).not.toMatch(forbidden);
      }
    }

    const lifecycle = await fs.readFile(
      path.join(repoRoot, 'tspec', 'specs', 'change-lifecycle', 'spec.org'),
      'utf-8'
    );
    expect(lifecycle).toContain('change-new-template-contract');
    expect(lifecycle).toContain('change-quick');
    for (const duplicated of ['--add-req', '--remove-req', 'pnpm-lock.yaml', 'quick_boundary_violation']) {
      expect(lifecycle).not.toContain(duplicated);
    }
  });

  it('keeps entity domains singular, supports plural task list collections, and rejects extra targets on submit/accept/reject', async () => {
    const rootHelp = await runCLI(['--help'], { cwd: repoRoot, timeoutMs: 30_000 });
    expect(rootHelp.exitCode).toBe(0);
    for (const singular of ['change', 'task', 'spec', 'fsm', 'schema', 'config']) {
      expect(rootHelp.stdout).toMatch(new RegExp(`^  ${singular}\\b`, 'm'));
    }
    expect(rootHelp.stdout).not.toMatch(/^  changes\b/m);
    expect(rootHelp.stdout).not.toMatch(/^  tasks\b/m);

    const { projectDir, tasksPath, initialTasks } = await createTaskProject();

    const listSections = await runCLI(
      ['task', 'list', 'first-task', '--change', 'scope-check', '--sections', 'criteria,evidences', '--json'],
      { cwd: projectDir, timeoutMs: 30_000 }
    );
    expect(listSections.exitCode, listSections.stdout + listSections.stderr).toBe(0);
    const listPayload = JSON.parse(listSections.stdout) as { criteria?: unknown[]; evidences?: unknown[] };
    expect(Array.isArray(listPayload.criteria)).toBe(true);
    expect(Array.isArray(listPayload.evidences)).toBe(true);

    const globalTaskList = await runCLI(['task', 'list', '--change', 'scope-check', '--json'], {
      cwd: projectDir,
      timeoutMs: 30_000,
    });
    expect(globalTaskList.exitCode).not.toBe(0);

    for (const args of [
      ['task', 'submit', 'first-task', 'second-task', '--change', 'scope-check', '--json'],
      ['task', 'accept', 'second-task', 'first-task', '--recorder', 'verifier-a', '--change', 'scope-check', '--json'],
      ['task', 'reject', 'second-task', 'first-task', '--reason', 'bad', '--recorder', 'verifier-a', '--change', 'scope-check', '--json'],
    ]) {
      const result = await runCLI(args, { cwd: projectDir, timeoutMs: 30_000 });
      expect(result.exitCode, args.join(' ')).not.toBe(0);
      expect(await fs.readFile(tasksPath, 'utf-8')).toBe(initialTasks);
    }
  });
});
