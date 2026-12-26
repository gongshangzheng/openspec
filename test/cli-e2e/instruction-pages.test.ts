import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { runCLI } from '../helpers/run-cli.js';

const temporaryDirectories: string[] = [];

async function createProject(): Promise<string> {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'instruction-cli-'));
  temporaryDirectories.push(projectRoot);
  return projectRoot;
}

async function createSameNameProject(): Promise<string> {
  const projectRoot = await createProject();
  const schemaDir = path.join(projectRoot, 'tspec', 'schemas', 'same-name');
  await fs.mkdir(path.join(schemaDir, 'templates'), { recursive: true });
  await fs.mkdir(path.join(projectRoot, 'tspec', 'changes', 'same-key'), { recursive: true });
  await fs.writeFile(path.join(projectRoot, 'tspec', 'changes', 'same-key', '.tspec.yaml'), 'schema: same-name\n', 'utf8');
  await fs.writeFile(path.join(projectRoot, 'tspec', 'changes', 'same-key', 'proposal.md'), '# Same key\n', 'utf8');
  await fs.writeFile(path.join(schemaDir, 'templates', 'task.dependency.md'), '# Artifact template\n', 'utf8');
  await fs.writeFile(
    path.join(schemaDir, 'schema.yaml'),
    [
      'name: same-name',
      'version: 1',
      'description: Schema with an artifact ID that collides with a semantic key.',
      'artifacts:',
      '  - id: task.dependency',
      '    generates: task.dependency.md',
      '    description: Artifact with the same spelling as a semantic key.',
      '    template: task.dependency.md',
      '',
    ].join('\n'),
    'utf8'
  );
  return projectRoot;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))
  );
});

describe('generic Instruction pages', () => {
  it('returns unknown_instruction_key for an unregistered bare key', async () => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'instruction-legacy-'));
    temporaryDirectories.push(projectRoot);
    await fs.mkdir(path.join(projectRoot, 'tspec'), { recursive: true });
    const result = await runCLI(['instructions', 'missing.topic', '--json'], { cwd: projectRoot });

    expect(result.exitCode).toBe(1);
    const payload = JSON.parse(result.stdout) as {
      status: Array<{ code: string; message: string }>;
    };
    expect(payload.status[0]).toMatchObject({
      code: 'unknown_instruction_key',
      message: "Unknown Instruction key 'missing.topic'.",
    });
  }, 60_000);

  it('returns the same unknown key shape for every unknown reader option', async () => {
    const projectRoot = await createProject();
    for (const args of [
      ['instructions', 'missing.topic', '--json'],
      ['instructions', 'missing.topic', '--content', '--json'],
      ['instructions', 'missing.topic', '--list', '--json'],
    ]) {
      const result = await runCLI(args, { cwd: projectRoot });
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout)).toEqual({
        status: [
          {
            code: 'unknown_instruction_key',
            message: "Unknown Instruction key 'missing.topic'.",
            fix: 'Run `tspec instructions --list`.',
            severity: 'error',
            target: 'missing.topic',
          },
        ],
      });
    }
  }, 60_000);

  it('keeps a directory body request distinct from unknown keys', async () => {
    const projectRoot = await createProject();
    const result = await runCLI(['instructions', 'task', '--content', '--json'], {
      cwd: projectRoot,
    });

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).status[0]).toMatchObject({
      code: 'invalid_instruction_key',
    });
    expect(JSON.parse(result.stdout).status[0].message).not.toContain('Unknown');
  }, 60_000);

  it('lists the root and immediate children in JSON encoding', async () => {
    const projectRoot = await createProject();
    const root = await runCLI(['instructions', '--json'], { cwd: projectRoot });
    const child = await runCLI(['instructions', 'task', '--list', '--json'], { cwd: projectRoot });

    expect(root.exitCode).toBe(0);
    expect(JSON.parse(root.stdout)).toEqual({
      entries: [
        {
          key: 'clarify',
          description: 'Confirm goal, scope, permissions, and acceptance criteria before creating a change.',
          hasChildren: false,
        },
        { key: 'role-contract', description: undefined, hasChildren: true },
        { key: 'task', description: undefined, hasChildren: true },
      ],
    });
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual({
      entries: [
        { key: 'task.criterion', description: undefined, hasChildren: true },
        { key: 'task.dependency', description: 'Define dependencies between existing tasks without editing the task body.', hasChildren: true },
        { key: 'task.next-runnable', description: 'List runnable leaf tasks within the current role and scope.', hasChildren: false },
        { key: 'task.reopen-continue', description: 'Continue a reopened task after its entry prerequisites are satisfied.', hasChildren: false },
        { key: 'task.split', description: 'Split an existing task into a scoped child task tree.', hasChildren: false },
        { key: 'task.start', description: 'Start a task after confirming its leaf scope and criteria.', hasChildren: false },
        { key: 'task.submit', description: 'Submit finished work for independent acceptance.', hasChildren: false },
      ],
    });
  }, 60_000);

  it('reads description and content separately without expanding examples', async () => {
    const projectRoot = await createProject();
    const description = await runCLI(['instructions', 'task.dependency', '--json'], {
      cwd: projectRoot,
    });
    const content = await runCLI(['instructions', 'task.dependency', '--content', '--json'], {
      cwd: projectRoot,
    });

    expect(description.exitCode).toBe(0);
    expect(JSON.parse(description.stdout)).toEqual({
      key: 'task.dependency',
      description: 'Define dependencies between existing tasks without editing the task body.',
    });
    expect(content.exitCode).toBe(0);
    expect(JSON.parse(content.stdout)).toEqual({
      key: 'task.dependency',
      content: 'Use `task dependency` for relationships only. Read the complete example separately with `tspec instructions task.dependency.example1 --content`.\n',
    });
    expect(content.stdout).not.toContain('Example-only body');
  }, 60_000);

  it('serves the clarify instruction page matching the change new --clarified contract', async () => {
    const projectRoot = await createProject();
    const description = await runCLI(['instructions', 'clarify', '--json'], { cwd: projectRoot });
    const content = await runCLI(['instructions', 'clarify', '--content', '--json'], {
      cwd: projectRoot,
    });

    expect(description.exitCode).toBe(0);
    expect(JSON.parse(description.stdout)).toEqual({
      key: 'clarify',
      description: 'Confirm goal, scope, permissions, and acceptance criteria before creating a change.',
    });
    expect(content.exitCode).toBe(0);
    const body = JSON.parse(content.stdout) as { key: string; content: string };
    expect(body.key).toBe('clarify');
    expect(body.content).toContain('--clarified');
    expect(body.content).toContain('tspec change new');
  }, 60_000);

  it('rejects conflicting reader options', async () => {
    const projectRoot = await createProject();
    const result = await runCLI(
      ['instructions', 'task.dependency', '--list', '--content', '--json'],
      { cwd: projectRoot }
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout).status[0].message).toContain('mutually exclusive');
  }, 60_000);

  it('keeps explicit artifact context and bare registered keys separate', async () => {
    const projectRoot = await createSameNameProject();
    const artifact = await runCLI(
      ['instructions', 'task.dependency', '--change', 'same-key', '--schema', 'same-name', '--json'],
      { cwd: projectRoot }
    );
    const page = await runCLI(['instructions', 'task.dependency', '--json'], { cwd: projectRoot });
    const conflictingList = await runCLI(
      ['instructions', 'task.dependency', '--change', 'same-key', '--list', '--json'],
      { cwd: projectRoot }
    );

    expect(artifact.exitCode).toBe(0);
    expect(JSON.parse(artifact.stdout)).toMatchObject({
      changeName: 'same-key',
      artifactId: 'task.dependency',
      schemaName: 'same-name',
    });
    const artifactDetail = await runCLI(
      [
        'instructions',
        'task.dependency',
        '--change',
        'same-key',
        '--schema',
        'same-name',
        '--detail',
        'template',
        '--json',
      ],
      { cwd: projectRoot }
    );
    expect(artifactDetail.exitCode).toBe(0);
    expect(JSON.parse(artifactDetail.stdout)).toMatchObject({
      detail: { key: 'template', value: '# Artifact template\n' },
    });
    const unknownDetail = await runCLI(
      [
        'instructions',
        'task.dependency',
        '--change',
        'same-key',
        '--schema',
        'same-name',
        '--detail',
        'missing-key',
        '--json',
      ],
      { cwd: projectRoot }
    );
    expect(unknownDetail.exitCode).toBe(1);
    expect(JSON.parse(unknownDetail.stdout).status[0].message).toContain(
      "Unknown artifact detail key 'missing-key'"
    );
    expect(page.exitCode).toBe(0);
    expect(JSON.parse(page.stdout)).toMatchObject({
      key: 'task.dependency',
      description: 'Define dependencies between existing tasks without editing the task body.',
    });
    expect(conflictingList.exitCode).toBe(1);
    expect(JSON.parse(conflictingList.stdout).status[0].message).toContain('mutually exclusive');
  }, 60_000);

  it('rejects workflow-only options on registered document keys', async () => {
    const projectRoot = await createProject();
    for (const option of [['--detail', 'instruction'], ['--role', 'verifier']]) {
      const result = await runCLI(
        ['instructions', 'task.start', ...option, '--json'],
        { cwd: projectRoot }
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain('artifact context');
    }
    const directory = await runCLI(['instructions', 'task', '--detail', 'instruction', '--json'], {
      cwd: projectRoot,
    });
    expect(directory.exitCode).toBe(1);
    expect(JSON.parse(directory.stdout).status[0].message).toContain('artifact context');
    const retired = await runCLI(['instructions', 'task.start', '--full', '--json'], {
      cwd: projectRoot,
    });
    expect(retired.exitCode).toBe(1);
    expect(JSON.parse(retired.stdout).status[0].code).toBe('unknown_option');
  }, 60_000);

  it('rejects document flags on apply and archive without running their workflows', async () => {
    const projectRoot = await createProject();
    for (const command of ['apply', 'archive']) {
      const result = await runCLI(['instructions', command, '--list', '--json'], { cwd: projectRoot });
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain(`cannot be used with ${command}`);
    }
  }, 60_000);
});
