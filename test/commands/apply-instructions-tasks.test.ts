import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { generateApplyInstructions, printApplyInstructionsText } from '../../src/commands/workflow/instructions.js';
import {
  getRoleContract,
  ROLE_SET_CHANGE_PAUSE,
  WORKFLOW_ROLES,
} from '../../src/commands/workflow/role-contract.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { getTaskProgressForChange } from '../../src/utils/task-progress.js';
import { runCLI } from '../helpers/run-cli.js';

/**
 * The apply task list and task progress read the same tasks file, so they must
 * see the same tasks - including indented sub-tasks, which the apply parser
 * used to drop.
 */
describe('generateApplyInstructions task list', () => {
  let tempDir: string;
  let changeDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-apply-tasks-'));
    changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
    fs.mkdirSync(path.join(changeDir, 'specs', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven\n');
    fs.writeFileSync(path.join(changeDir, 'proposal.md'), '## Why\nx\n');
    fs.writeFileSync(
      path.join(changeDir, 'specs', 'demo', 'spec.md'),
      '## ADDED Requirements\n\n### Requirement: Demo\nThe system SHALL demo.\n\n#### Scenario: Works\n- **WHEN** run\n- **THEN** works\n'
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('reports the same Org candidate as task next and keeps the missing artifact gate', async () => {
    fs.rmSync(path.join(changeDir, '.openspec.yaml'), { force: true });
    fs.writeFileSync(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000001',
        'slug: my-change',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    const sourcePath = path.join(changeDir, 'tasks.org');
    const cli = (args: string[]) => runCLI(args, { cwd: tempDir });
    const read = async (args: string[]) => {
      const result = await cli([...args, '--change', 'my-change', '--json']);
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    };
    const detail = async (key: string) =>
      (await read(['instructions', 'apply', '--detail', key])).detail.value;
    expect(await detail('state')).toBe('blocked');
    expect(await detail('missingArtifacts')).toEqual(['tasks']);
    const passSha = computeCriteriaSha256('Done');
    let verifiedSeq = 0;
    const verifiedBlock = (title: string, id: string) => {
      verifiedSeq += 1;
      const seq = String(verifiedSeq).padStart(2, '0');
      return [
      `* DONE ${title}`,
      ':PROPERTIES:',
      `:ID: ${id}`,
      `:HANDLE: ${id}`,
      ':END:',
      '** Criteria',
      'Done',
      '** Evidences',
      '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
      ':PROPERTIES:',
      `:ID: 93a82039-e345-51cf-901e-5f75da9385${seq}`,
      `:SLUG: rec-0${verifiedSeq}`,
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${passSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Verified pass.',
      ].join('\n');
    };
    const depTodo = '* TODO Dependency\n:PROPERTIES:\n:ID: dep\n:HANDLE: dep\n:END:';
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      verifiedBlock('Completed', 'completed'),
      '* TODO Candidate',
      ':PROPERTIES:',
      ':ID: candidate',
      ':HANDLE: candidate',
      ':DEPENDS_ON: dep',
      ':END:',
      depTodo,
      '',
    ].join('\n');
    fs.writeFileSync(sourcePath, source);
    const next = await read(['task', 'next']);
    expect(next.groups).toEqual([
      { change: 'my-change', tasks: [{ task: 'dep', title: 'Dependency' }] },
    ]);
    const runnableBlocked = await read(['task', 'next', '--runnable']);
    expect(runnableBlocked.runnable.startable).toMatchObject([
      { id: 'dep', handle: 'dep', shortId: 'dep', state: 'TODO', title: 'Dependency' },
    ]);
    expect(runnableBlocked.runnable.blocked[0]).toMatchObject({
      shortId: 'candidat',
      handle: 'candidate',
      incomplete: ['3 (id:dep)'],
    });
    expect(await detail('state')).toBe('blocked');
    expect(await detail('next')).toMatchObject({
      id: 'candidate',
      state: 'blocked',
      incomplete: runnableBlocked.runnable.blocked[0].incomplete,
      unknown: runnableBlocked.runnable.blocked[0].unknown,
    });
    expect(await detail('progress')).toEqual({ total: 3, complete: 1, remaining: 2 });
    expect(await detail('tasks')).toMatchObject([
      { id: 'completed', done: true },
      { id: 'candidate', done: false },
      { id: 'dep', done: false },
    ]);
    const text = await cli(['instructions', 'apply', '--change', 'my-change', '--detail', 'instruction']);
    expect(text.stdout).toContain('Task id:candidate is blocked (incomplete dependencies: 3 (id:dep)).');
    expect(fs.readFileSync(sourcePath, 'utf8')).toBe(source);
    expect(fs.existsSync(path.join(changeDir, 'tasks.md'))).toBe(false);
    writeTasks('- [x] Decoy\n');
    fs.writeFileSync(sourcePath, source.replace(depTodo, verifiedBlock('Dependency', 'dep')));
    expect((await read(['task', 'next'])).groups).toEqual([
      { change: 'my-change', tasks: [{ task: 'candidate', title: 'Candidate' }] },
    ]);
    expect((await read(['task', 'next', '--runnable'])).runnable.startable[0]).toMatchObject({
      id: 'candidat',
      shortId: 'candidat',
      handle: 'candidate',
    });
    expect(await detail('state')).toBe('ready');
    expect(await detail('next')).toMatchObject({ id: 'candidate', state: 'ready' });
    expect(await detail('progress')).toEqual({ total: 3, complete: 2, remaining: 1 });
    expect(await detail('instruction')).toContain('Next task: id:candidate.');
    expect(fs.readFileSync(path.join(changeDir, 'tasks.md'), 'utf8')).toBe('- [x] Decoy\n');
  });

  function writeTasks(content: string): void {
    fs.writeFileSync(path.join(changeDir, 'tasks.md'), content);
  }

  function writeGlobTasksSchema(): void {
    const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'glob-tasks');
    fs.mkdirSync(schemaDir, { recursive: true });
    fs.writeFileSync(
      path.join(schemaDir, 'schema.yaml'),
      `name: glob-tasks
version: 1
artifacts:
  - id: implementation
    generates: "**/tasks.md"
    description: Implementation checklists
    template: tasks.md
    requires: []
apply:
  requires: [implementation]
  tracks: "**/tasks.md"
`
    );
    fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: glob-tasks\n');
  }

  it.each([true, false])('resolves custom tracking configuration (enabled: %s)', async (tracked) => {
    const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'custom');
    fs.mkdirSync(schemaDir, { recursive: true });
    fs.writeFileSync(
      path.join(schemaDir, 'schema.yaml'),
      `name: custom
version: 1
artifacts:
  - id: implementation
    generates: checklist.md
    description: Implementation checklist
    template: checklist.md
    requires: []
apply:
  requires: [implementation]
${tracked ? '  tracks: checklist.md\n' : ''}`
    );
    fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: custom\n');
    const checklist = path.join(changeDir, 'checklist.md');
    fs.writeFileSync(checklist, '- [x] Finished task\n- [ ] Pending task\n');

    const instructions = await generateApplyInstructions(tempDir, 'my-change');

    expect(instructions.contextFiles).toEqual({ implementation: [fs.realpathSync.native(checklist)] });
    expect(instructions.taskTrackingConfigured).toBe(tracked);
    expect(instructions.tasks).toEqual(tracked ? [
      {
        id: '1',
        description: 'Finished task',
        done: true,
        sourcePath: fs.realpathSync.native(checklist),
        line: 1,
      },
      {
        id: '2',
        description: 'Pending task',
        done: false,
        sourcePath: fs.realpathSync.native(checklist),
        line: 2,
      },
    ] : []);
    expect(instructions.progress).toEqual(tracked
      ? { total: 2, complete: 1, remaining: 1 }
      : { total: 0, complete: 0, remaining: 0 });
    expect(instructions.state).toBe('ready');
  });

  it.each(['missing', 'empty'])('returns no task evidence for a %s tracking file', async (kind) => {
    if (kind === 'empty') writeTasks('');

    const instructions = await generateApplyInstructions(tempDir, 'my-change');

    expect(instructions.tasks).toEqual([]);
    expect(instructions.progress).toEqual({ total: 0, complete: 0, remaining: 0 });
    expect(instructions.state).toBe('blocked');
    expect(instructions.instruction).toContain(kind === 'missing' ? 'Missing artifacts: tasks' : 'contains no tasks');
  });

  it('aggregates a tracking glob owned by an artifact not named tasks', async () => {
    writeGlobTasksSchema();
    const backendTasks = path.join(changeDir, 'backend', 'tasks.md');
    const frontendTasks = path.join(changeDir, 'frontend', 'tasks.md');
    fs.mkdirSync(path.dirname(backendTasks), { recursive: true });
    fs.mkdirSync(path.dirname(frontendTasks), { recursive: true });
    fs.writeFileSync(backendTasks, '- [x] Finished backend task\n');
    fs.writeFileSync(frontendTasks, '- [x] Finished frontend task\n- [ ] Pending frontend task\n');

    const instructions = await generateApplyInstructions(tempDir, 'my-change');
    const listProgress = await getTaskProgressForChange(
      path.join(tempDir, 'tspec', 'changes'),
      'my-change',
      tempDir
    );

    expect(instructions.contextFiles.implementation).toEqual([
      fs.realpathSync.native(backendTasks),
      fs.realpathSync.native(frontendTasks),
    ]);
    expect(instructions.tasks).toEqual([
      {
        id: '1',
        description: 'Finished backend task',
        done: true,
        sourcePath: fs.realpathSync.native(backendTasks),
        line: 1,
      },
      {
        id: '2',
        description: 'Finished frontend task',
        done: true,
        sourcePath: fs.realpathSync.native(frontendTasks),
        line: 1,
      },
      {
        id: '3',
        description: 'Pending frontend task',
        done: false,
        sourcePath: fs.realpathSync.native(frontendTasks),
        line: 2,
      },
    ]);
    expect(instructions.progress).toEqual({ total: 3, complete: 2, remaining: 1 });
    expect(instructions.state).toBe('ready');
    expect(listProgress).toEqual({ total: 3, completed: 2 });
  });

  it('retains partial task evidence when a tracked file is unreadable', async () => {
    writeGlobTasksSchema();
    const backendTasks = path.join(changeDir, 'backend', 'tasks.md');
    const frontendTasks = path.join(changeDir, 'frontend', 'tasks.md');
    fs.mkdirSync(path.dirname(backendTasks), { recursive: true });
    fs.mkdirSync(path.dirname(frontendTasks), { recursive: true });
    fs.writeFileSync(backendTasks, '- [x] Finished backend task\n');
    fs.writeFileSync(frontendTasks, '- [x] Finished frontend task\n');
    vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(
      Object.assign(new Error('permission denied'), { code: 'EACCES' })
    );

    const instructions = await generateApplyInstructions(tempDir, 'my-change');

    expect(instructions.tasks).toEqual([
      {
        id: '1',
        description: 'Finished frontend task',
        done: true,
        sourcePath: fs.realpathSync.native(frontendTasks),
        line: 1,
      },
    ]);
    expect(instructions.progress).toEqual({ total: 1, complete: 1, remaining: 0 });
    expect(instructions.unavailableTrackingFiles).toEqual([
      { path: fs.realpathSync.native(backendTasks), reason: 'EACCES: permission denied' },
    ]);
    expect(instructions.state).toBe('ready');
    expect(instructions.instruction).toContain('Task completion is not verified');
    expect(instructions.instruction).toContain(fs.realpathSync.native(backendTasks));
  });

  it('reports tracking evidence that disappears after glob resolution', async () => {
    writeTasks('- [x] Finished task\n');
    const tasksPath = fs.realpathSync.native(path.join(changeDir, 'tasks.md'));
    vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(
      Object.assign(new Error('no such file or directory'), { code: 'ENOENT' })
    );

    const instructions = await generateApplyInstructions(tempDir, 'my-change');

    expect(instructions.tasks).toEqual([]);
    expect(instructions.progress).toEqual({ total: 0, complete: 0, remaining: 0 });
    expect(instructions.unavailableTrackingFiles).toEqual([
      { path: tasksPath, reason: 'ENOENT: no such file or directory' },
    ]);
    expect(instructions.state).toBe('blocked');
    expect(instructions.instruction).toContain('Task completion is not verified');
    expect(instructions.instruction).toContain(tasksPath);
  });

  it('returns existing spec and design paths even when their files contain no evidence', async () => {
    writeTasks('- [x] Finished task\n');
    const spec = path.join(changeDir, 'specs', 'demo', 'spec.md');
    const design = path.join(changeDir, 'design.md');
    fs.writeFileSync(spec, '');
    fs.writeFileSync(design, '');

    const instructions = await generateApplyInstructions(tempDir, 'my-change');

    expect(instructions.contextFiles.specs).toEqual([fs.realpathSync.native(spec)]);
    expect(instructions.contextFiles.design).toEqual([fs.realpathSync.native(design)]);
    expect(instructions.state).toBe('all_done');
  });

  it('lists indented sub-tasks alongside their parents', async () => {
    writeTasks(
      [
        '## 1. Implementation',
        '- [x] 1.1 Parent task',
        '  - [ ] 1.1.1 Unfinished sub-task',
        '- [ ] 1.2 Second parent',
        '',
      ].join('\n')
    );

    const instructions = await generateApplyInstructions(tempDir, 'my-change');

    expect(instructions.tasks.map((task) => task.description)).toEqual([
      '1.1 Parent task',
      '1.1.1 Unfinished sub-task',
      '1.2 Second parent',
    ]);
    expect(instructions.progress).toEqual({ total: 3, complete: 1, remaining: 2 });
  });

  it('reports the totals tspec list reports for the same change', async () => {
    writeTasks(
      ['## 1. Implementation', '- [x] 1.1 Parent task', '  - [ ] 1.1.1 Unfinished sub-task', ''].join(
        '\n'
      )
    );

    const instructions = await generateApplyInstructions(tempDir, 'my-change');
    // `tspec list` reads progress through getTaskProgressForChange, not the
    // apply parser. The two must not disagree about the same file.
    const listProgress = await getTaskProgressForChange(
      path.join(tempDir, 'tspec', 'changes'),
      'my-change',
      tempDir
    );

    expect(listProgress).toEqual({ total: 2, completed: 1 });
    expect(instructions.progress.total).toBe(listProgress.total);
    expect(instructions.progress.complete).toBe(listProgress.completed);
  });

  it('reports a file of text-less checkboxes as having nothing to work on', async () => {
    writeTasks('## 1. Implementation\n- [x]\n');

    const instructions = await generateApplyInstructions(tempDir, 'my-change');

    // As before the shared parser: apply points at regenerating the file
    // rather than listing a blank row an agent cannot act on.
    expect(instructions.tasks).toEqual([]);
    expect(instructions.progress).toEqual({ total: 1, complete: 1, remaining: 0 });
    expect(instructions.state).toBe('blocked');
    expect(instructions.instruction).toContain('contains no tasks');
  });

  it('counts a text-less checkbox toward progress even though it lists none', async () => {
    // Progress must not disagree with `tspec list` or archive's gate just
    // because a line carries no text an agent could act on: hiding the row is
    // presentation, dropping it from the count would understate the work left.
    writeTasks('## 1. Implementation\n- [x] 1.1 Real task\n- [ ]   \n');

    const instructions = await generateApplyInstructions(tempDir, 'my-change');
    const listProgress = await getTaskProgressForChange(
      path.join(tempDir, 'tspec', 'changes'),
      'my-change',
      tempDir
    );

    expect(instructions.tasks.map((task) => task.description)).toEqual(['1.1 Real task']);
    expect(instructions.progress).toEqual({ total: 2, complete: 1, remaining: 1 });
    expect(instructions.state).toBe('ready');
    expect(listProgress).toEqual({ total: 2, completed: 1 });
  });

  it('lists a wrapped task with its full text, located on its checkbox line (#2227)', async () => {
    writeTasks(
      [
        '# Tasks',
        '## 1. Repro',
        '- [ ] 1.1 Implement the widget factory so it accepts a null config and',
        '      returns a default widget instead of throwing',
        '- [ ] 1.2 Second task \\',
        '      with a backslash break',
        '',
      ].join('\n')
    );

    const instructions = await generateApplyInstructions(tempDir, 'my-change');

    expect(instructions.tasks.map(({ description, line }) => ({ description, line }))).toEqual([
      {
        description:
          '1.1 Implement the widget factory so it accepts a null config and returns a default widget instead of throwing',
        line: 3,
      },
      { description: '1.2 Second task with a backslash break', line: 5 },
    ]);
    expect(instructions.progress).toEqual({ total: 2, complete: 0, remaining: 2 });
  });

  it('lists a task written with an unrecognised marker as remaining work (#1761)', async () => {
    // Before the fix the apply parser dropped the line, so the agent was told
    // every task was complete and the change was ready to archive.
    writeTasks(
      ['## 1. Implementation', '- [x] 1.1 Done', '- [~] 1.2 Deferred', '- [] 1.3 Empty box', ''].join(
        '\n'
      )
    );

    const instructions = await generateApplyInstructions(tempDir, 'my-change');
    const listProgress = await getTaskProgressForChange(
      path.join(tempDir, 'tspec', 'changes'),
      'my-change',
      tempDir
    );

    expect(instructions.tasks.map((task) => task.description)).toEqual([
      '1.1 Done',
      '1.2 Deferred',
      '1.3 Empty box',
    ]);
    expect(instructions.progress).toEqual({ total: 3, complete: 1, remaining: 2 });
    expect(instructions.state).toBe('ready');
    expect(listProgress).toEqual({ total: 3, completed: 1 });
  });

  it('does not call a change done while a bare checkbox is still unchecked', async () => {
    writeTasks('## 1. Implementation\n- [x] 1.1 Real task\n- [ ]\n');

    const instructions = await generateApplyInstructions(tempDir, 'my-change');

    expect(instructions.progress).toEqual({ total: 2, complete: 1, remaining: 1 });
    expect(instructions.state).toBe('ready');
  });
});

describe('apply role contracts', () => {
  let tempDir: string;
  let changeDir: string;
  const tasksSource = [
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
    '* TODO Alpha',
    ':PROPERTIES:',
    ':ID: alpha',
    ':END:',
    'Do alpha.',
    '',
    '** Criteria',
    'Alpha passes.',
    '',
  ].join('\n');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-apply-role-'));
    changeDir = path.join(tempDir, 'tspec', 'changes', 'role-change');
    fs.mkdirSync(path.join(changeDir, 'specs', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    fs.writeFileSync(path.join(changeDir, 'proposal.org'), '* Why\nOrg proposal.\n');
    fs.writeFileSync(path.join(changeDir, 'specs', 'demo', 'spec.org'), '* ADDED Requirements\n');
    fs.writeFileSync(path.join(changeDir, 'design.org'), '* Context\nOrg design.\n');
    fs.writeFileSync(path.join(changeDir, 'tasks.org'), tasksSource);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const renderText = (instructions: Awaited<ReturnType<typeof generateApplyInstructions>>) => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.join(' '));
    });
    printApplyInstructionsText(instructions);
    vi.restoreAllMocks();
    return lines.join('\n');
  };

  it.each(['solo', 'planner', 'executor', 'verifier'] as const)(
    'emits a 5-to-10-line contract card for the %s role',
    async (role) => {
      const instructions = await generateApplyInstructions(tempDir, 'role-change', undefined, { role });

      expect(instructions.role).toBe(role);
      const lines = (instructions.roleContract ?? '').split('\n').filter(Boolean);
      expect(lines.length).toBeGreaterThanOrEqual(5);
      expect(lines.length).toBeLessThanOrEqual(10);
      expect(renderText(instructions)).toContain(`### Role Contract (${role})`);
    }
  );

  it('lists each role boundary and the four current roles without deletions', () => {
    expect(WORKFLOW_ROLES).toEqual(['solo', 'planner', 'executor', 'verifier']);
    for (const role of WORKFLOW_ROLES) {
      expect(getRoleContract(role)).toContain(ROLE_SET_CHANGE_PAUSE);
    }
    expect(ROLE_SET_CHANGE_PAUSE).toContain('separate Change');
    expect(ROLE_SET_CHANGE_PAUSE).toContain('tspec');
    expect(ROLE_SET_CHANGE_PAUSE).toContain('torcho-core');
    expect(ROLE_SET_CHANGE_PAUSE).toContain('Pi');
    expect(ROLE_SET_CHANGE_PAUSE).toContain('CLI');
    expect(ROLE_SET_CHANGE_PAUSE).toContain('templates');
    expect(ROLE_SET_CHANGE_PAUSE).toContain('skills');
    expect(ROLE_SET_CHANGE_PAUSE).toContain('legacy task migration');
    expect(getRoleContract('solo')).toContain('Never accept or reject your own implementation');

    const plannerContract = getRoleContract('planner');
    expect(plannerContract).toContain('write tasks.org');
    expect(plannerContract).toContain('never edit the business files');
    expect(plannerContract).toContain('tspec task accept');
    expect(plannerContract).toContain('tspec task reject');

    const executorContract = getRoleContract('executor');
    expect(executorContract).toContain('write only files inside the task scope');
    expect(executorContract).toContain('tspec task submit');
    expect(executorContract).toContain('Never run tspec task accept, reject, abort, reopen, or evidence');

    const verifierContract = getRoleContract('verifier');
    expect(verifierContract).toContain('Read only');
    expect(verifierContract).toContain('Write only the VERIFY verdict');
    expect(verifierContract).toContain('tspec task accept');
    expect(verifierContract).toContain('tspec task reject');
  });

  it('defaults to solo when no role is given', async () => {
    const instructions = await generateApplyInstructions(tempDir, 'role-change');

    expect(instructions.role).toBe('solo');
    expect(instructions.roleContract).toContain('tspec task submit');
  });

  it('scopes the executor card to implementation plus a three-part report', async () => {
    const instructions = await generateApplyInstructions(tempDir, 'role-change', undefined, {
      role: 'executor',
    });
    const contract = instructions.roleContract ?? '';

    expect(contract).toContain('tasks.org');
    expect(contract).toContain('tspec task submit');
    expect(contract).toContain('tspec task accept');
    expect(contract).toContain('abort');
    expect(contract).toContain('reopen');
    expect(contract).toContain('evidence');
    expect(contract).toContain('three parts');
  });

  it('scopes the verifier card to read-only verification and independent acceptance', async () => {
    const instructions = await generateApplyInstructions(tempDir, 'role-change', undefined, {
      role: 'verifier',
    });
    const contract = instructions.roleContract ?? '';

    expect(contract).toContain('Read only');
    expect(contract).toContain('Acceptance Criteria');
    expect(contract).toContain('do not modify business source');
    expect(contract).toContain('tspec task accept');
    expect(contract).toContain('tspec task reject');
    expect(contract).toContain(':DRIVER:');
  });

  it('scopes the planner card to the task graph and independent acceptance', async () => {
    const instructions = await generateApplyInstructions(tempDir, 'role-change', undefined, {
      role: 'planner',
    });
    const contract = instructions.roleContract ?? '';

    expect(contract).toContain(':FILES:');
    expect(contract).toContain(':RESOURCES:');
    expect(contract).toContain('tspec task accept');
    expect(contract).toContain('tspec task reject');
    expect(contract).toContain('tspec task reopen');
  });

  it('gives verifier both verdict commands, forbids executor from verdicts and evidence, and drops task done from every card', async () => {
    const verifier = await generateApplyInstructions(tempDir, 'role-change', undefined, { role: 'verifier' });
    expect(verifier.roleContract).toContain('tspec task accept');
    expect(verifier.roleContract).toContain('tspec task reject');
    expect(verifier.roleContract).toContain(':DRIVER:');

    const executor = await generateApplyInstructions(tempDir, 'role-change', undefined, {
      role: 'executor',
    });
    expect(executor.roleContract).toContain('tspec task submit');
    expect(executor.roleContract).toContain(
      'Never run tspec task accept, reject, abort, reopen, or evidence'
    );

    for (const role of ['solo', 'planner', 'executor', 'verifier'] as const) {
      const instructions = await generateApplyInstructions(tempDir, 'role-change', undefined, { role });
      expect(instructions.roleContract ?? '', role).not.toContain('task done');
    }
  });

  it('rejects an unknown role and lists the valid choices', async () => {
    await expect(
      generateApplyInstructions(tempDir, 'role-change', undefined, { role: 'auditor' })
    ).rejects.toThrow(/solo, planner, executor, verifier/);
    // Rejected before any output is built for the change.
    expect(fs.readFileSync(path.join(changeDir, 'tasks.org'), 'utf-8')).toBe(tasksSource);
  });

  it('keeps every help and contract surface on the four current roles', async () => {
    const rendered = new Map<string, string>();
    for (const role of WORKFLOW_ROLES) {
      const instructions = await generateApplyInstructions(tempDir, 'role-change', undefined, {
        role,
      });
      rendered.set(role, renderText(instructions));
    }
    const { stdout: help } = await runCLI(['task', 'next', '--help']);

    for (const role of WORKFLOW_ROLES) {
      const text = rendered.get(role) ?? '';
      expect(text).toContain(`### Role Contract (${role})`);
      expect(text).toContain(`- ${getRoleContract(role).split('\n')[0]}`);
      expect(text).toContain(ROLE_SET_CHANGE_PAUSE);
      expect(text).not.toMatch(/roles? (are|will be) (soon )?(deleted|merged)/iu);
    }
    for (const role of WORKFLOW_ROLES) expect(help).toContain(role);
    expect(help).not.toMatch(/roles? (are|will be) (soon )?(deleted|merged)/iu);
  });

  it('returns the pause condition on task next --start JSON without changing the role set', async () => {
    const started = await runCLI(
      ['task', 'next', '--start', '--change', 'role-change', '--role', 'executor', '--json'],
      { cwd: tempDir }
    );
    expect(started.exitCode, started.stderr + started.stdout).toBe(0);
    const payload = JSON.parse(started.stdout);

    expect(payload.role).toBe('executor');
    expect(payload.roleContract).toContain(getRoleContract('executor').split('\n')[0]);
    expect(payload.roleContract).toContain(ROLE_SET_CHANGE_PAUSE);
    expect(payload.roleContract).not.toMatch(/roles? (are|will be) (soon )?(deleted|merged)/iu);
    expect(fs.readFileSync(path.join(changeDir, 'tasks.org'), 'utf-8')).toContain('* DOING Alpha');
  });

  it('never attaches an Org syntax card to apply, even for an Org schema', async () => {
    const instructions = await generateApplyInstructions(tempDir, 'role-change', undefined, {
      role: 'executor',
    });

    expect(instructions).not.toHaveProperty('syntaxHint');
    const text = renderText(instructions);
    expect(text).not.toContain('<syntax_hint>');
    // The contract is the last section, after the instruction it scopes.
    expect(text.indexOf('### Role Contract (executor)')).toBeGreaterThan(
      text.indexOf('### Instruction')
    );
    expect(text.trimEnd().split(/\r?\n/).at(-1)).toContain('three parts');
  });
});
