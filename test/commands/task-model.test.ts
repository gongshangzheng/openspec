import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-task-model-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'tspec', 'changes'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  return root;
}

function makeChange(root: string, name: string, metadata: string, tasks?: string): string {
  const changeDir = path.join(root, 'tspec', 'changes', name);
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), metadata, 'utf-8');
  if (tasks !== undefined) {
    fs.writeFileSync(path.join(changeDir, 'tasks.org'), tasks, 'utf-8');
  }
  return changeDir;
}

function tasksOrg(model: 'workflow-v1', bodyLines: readonly string[]): string {
  return [
    '#+TITLE: Task Model Demo',
    `#+TSPEC_TASK_MODEL: ${model}`,
    '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
    ...bodyLines,
    '',
  ].join('\n');
}

const leafTaskLines = [
  '* TODO Leaf task',
  ':PROPERTIES:',
  ':ID: leaf-task',
  ':END:',
  '*** Criteria',
  '- Leaf work complete',
];

const decisionTaskLines = [
  '* TODO Choose format',
  ':PROPERTIES:',
  ':ID: dec-format',
  ':KIND: decision',
  ':OPTIONS: keep-dual-format, single-format',
  ':BRANCH_keep-dual-format: leaf-task',
  ':BRANCH_single-format: leaf-task',
  ':END:',
  'Keep dual format or switch to single format?',
  '*** Criteria',
  '- Format chosen',
];

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('tspec task model and change task_model dispatch', () => {
  it('defaults to workflow-v1, handles a missing tasks.org, and validates a workflow-v1 change', async () => {
    const root = makeRoot();
    const changeDir = makeChange(root, 'leaf-default', 'schema: spec-driven-org\nskip_specs: true\n');
    const metadataPath = path.join(changeDir, '.openspec.yaml');
    const tasksPath = path.join(changeDir, 'tasks.org');

    const withoutTasks = await runCLI(['task', 'model', '--change', 'leaf-default', '--json'], { cwd: root });
    expect(withoutTasks.exitCode, withoutTasks.stderr).toBe(0);
    expect(JSON.parse(withoutTasks.stdout)).toMatchObject({
      change: 'leaf-default',
      taskModel: 'workflow-v1',
      directive: null,
      consistent: true,
    });
    expect(JSON.parse(withoutTasks.stdout).sourcePath).toBe(
      path.join(fs.realpathSync(path.dirname(tasksPath)), path.basename(tasksPath))
    );

    fs.writeFileSync(tasksPath, tasksOrg('workflow-v1', leafTaskLines), 'utf-8');
    const withTasks = await runCLI(['task', 'model', '--change', 'leaf-default', '--json'], { cwd: root });
    expect(withTasks.exitCode, withTasks.stderr).toBe(0);
    const parsed = JSON.parse(withTasks.stdout);
    expect(parsed).toMatchObject({
      change: 'leaf-default',
      taskModel: 'workflow-v1',
      directive: 'workflow-v1',
      consistent: true,
      directiveLine: 2,
    });
    expect(parsed.sourcePath).toBe(
      path.join(fs.realpathSync(path.dirname(tasksPath)), path.basename(tasksPath))
    );
    expect(parsed.taskModelLine).toBeUndefined();

    const validated = await runCLI(['change', 'validate', 'leaf-default', '--strict', '--json'], { cwd: root });
    expect(validated.exitCode, validated.stdout + validated.stderr).toBe(0);
    expect(JSON.parse(validated.stdout).items[0].valid).toBe(true);
  });

  it('accepts omitted and explicit task_model metadata with matching directives', async () => {
    const root = makeRoot();
    makeChange(root, 'workflow-default', 'schema: spec-driven-org\nskip_specs: true\n', tasksOrg('workflow-v1', leafTaskLines));
    const workflowDir = makeChange(
      root,
      'workflow-explicit',
      'schema: spec-driven-org\nskip_specs: true\ntask_model: workflow-v1\n',
      tasksOrg('workflow-v1', decisionTaskLines)
    );

    const [defaultModel, workflowModel] = await Promise.all([
      runCLI(['task', 'model', '--change', 'workflow-default', '--json'], { cwd: root }),
      runCLI(['task', 'model', '--change', 'workflow-explicit', '--json'], { cwd: root }),
    ]);
    expect(defaultModel.exitCode, defaultModel.stderr).toBe(0);
    expect(JSON.parse(defaultModel.stdout)).toMatchObject({ taskModel: 'workflow-v1', directive: 'workflow-v1', consistent: true });
    expect(workflowModel.exitCode, workflowModel.stderr).toBe(0);
    expect(JSON.parse(workflowModel.stdout)).toMatchObject({
      taskModel: 'workflow-v1',
      directive: 'workflow-v1',
      consistent: true,
      taskModelLine: 3,
      directiveLine: 2,
    });

    const [defaultValidated, workflowValidated] = await Promise.all([
      runCLI(['change', 'validate', 'workflow-default', '--strict', '--json'], { cwd: root }),
      runCLI(['change', 'validate', 'workflow-explicit', '--strict', '--json'], { cwd: root }),
    ]);
    expect(defaultValidated.exitCode, defaultValidated.stdout + defaultValidated.stderr).toBe(0);
    expect(workflowValidated.exitCode, workflowValidated.stdout + workflowValidated.stderr).toBe(0);

    const defaultStart = await runCLI(['task', 'start', 'id:leaf-task', '--change', 'workflow-default', '--json'], { cwd: root });
    expect(defaultStart.exitCode, defaultStart.stderr).toBe(0);
    expect(JSON.parse(defaultStart.stdout).details.state).toBe('DOING');
    expect(fs.existsSync(path.join(root, 'tspec', 'changes', 'workflow-default', 'decisions.yaml'))).toBe(false);

    const workflowStart = await runCLI(['task', 'start', 'id:dec-format', '--change', 'workflow-explicit', '--json'], { cwd: root });
    expect(workflowStart.exitCode, workflowStart.stderr).toBe(0);
    const suspended = JSON.parse(workflowStart.stdout);
    expect(suspended).toMatchObject({
      operation: 'suspend-decision',
      taskId: 'dec-format',
      state: 'WAITING',
    });
    expect(fs.existsSync(path.join(workflowDir, 'decisions.yaml'))).toBe(true);
  });

  it('reports an unsupported directive mismatch through task model', async () => {
    const root = makeRoot();
    const changeDir = makeChange(
      root,
      'model-mismatch',
      'schema: spec-driven-org\nskip_specs: true\ntask_model: workflow-v1\n',
      tasksOrg('workflow-v2', leafTaskLines)
    );
    const metadataPath = path.join(changeDir, '.openspec.yaml');
    const tasksPath = path.join(changeDir, 'tasks.org');

    const model = await runCLI(['task', 'model', '--change', 'model-mismatch', '--json'], { cwd: root });
    expect(model.exitCode).toBe(1);
    const modelJson = JSON.parse(model.stdout);
    expect(modelJson).toMatchObject({
      taskModel: 'workflow-v1',
      taskModelLine: 3,
      directive: 'workflow-v2',
      directiveLine: 2,
      consistent: false,
    });
    expect(modelJson.message).toContain(`${tasksPath}:2`);
    expect(modelJson.message).toContain(`${metadataPath}:3`);

    expect(modelJson.message).toContain("declares 'workflow-v2', which does not match task_model 'workflow-v1'");
  });

  it('rejects legacy OPENSPEC_TASK_MODEL directives and surfaces them through task model and validate', async () => {
    const root = makeRoot();
    const changeDir = makeChange(root, 'legacy-model', 'schema: spec-driven-org\nskip_specs: true\n');
    const legacyTasks = [
      '#+TITLE: Legacy Model Demo',
      '#+OPENSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      ...leafTaskLines,
      '',
    ].join('\n');
    const tasksPath = path.join(changeDir, 'tasks.org');
    fs.writeFileSync(tasksPath, legacyTasks, 'utf-8');

    const model = await runCLI(['task', 'model', '--change', 'legacy-model', '--json'], { cwd: root });
    expect(model.exitCode).toBe(1);
    const modelJson = JSON.parse(model.stdout);
    expect(modelJson).toMatchObject({
      taskModel: 'workflow-v1',
      directive: null,
      directiveLine: 2,
      consistent: false,
    });
    expect(modelJson.message).toContain(`${tasksPath}:2`);
    expect(modelJson.message).toContain('legacy #+OPENSPEC_TASK_MODEL directive is not supported; use #+TSPEC_TASK_MODEL: workflow-v1');

    const next = await runCLI(['task', 'tree', '--change', 'legacy-model', '--json'], { cwd: root });
    expect(next.exitCode).toBe(1);
    expect(next.stdout + next.stderr).toContain('legacy #+OPENSPEC_TASK_MODEL directive is not supported');

    const validated = await runCLI(['change', 'validate', 'legacy-model', '--strict', '--json'], { cwd: root });
    expect(validated.exitCode).toBe(1);
    const issues = JSON.parse(validated.stdout).items[0].issues as Array<{ level: string; message: string }>;
    expect(issues.some((issue) => issue.level === 'ERROR' && issue.message.includes('legacy #+OPENSPEC_TASK_MODEL directive'))).toBe(true);
  });

  it('rejects invalid task_model metadata values in validate output', async () => {
    const root = makeRoot();
    makeChange(root, 'bad-model-value', 'schema: spec-driven-org\nskip_specs: true\ntask_model: workflow-v2\n', tasksOrg('workflow-v1', leafTaskLines));

    const validated = await runCLI(['change', 'validate', 'bad-model-value', '--strict', '--json'], { cwd: root });
    expect(validated.exitCode).toBe(1);
    const issues = JSON.parse(validated.stdout).items[0].issues as Array<{ level: string; message: string }>;
    expect(
      issues.some((issue) => issue.level === 'ERROR' && issue.message.includes("Invalid task_model 'workflow-v2'"))
    ).toBe(true);
  });
});
