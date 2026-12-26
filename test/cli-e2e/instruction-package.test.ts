import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ensureCliBuilt } from '../helpers/run-cli.js';

const temporaryDirectories: string[] = [];

interface ChildResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

function run(command: string, args: string[], cwd: string): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(
    (directory) => fs.rm(directory, { recursive: true, force: true })
  ));
});

describe('packaged built-in Instruction pages', () => {
  it('ships pages and reads them from the extracted package outside a project', async () => {
    await ensureCliBuilt();
    const packDirectory = await createTemporaryDirectory('instruction-package-');
    const unpackDirectory = await createTemporaryDirectory('instruction-package-unpack-');
    const projectDirectory = await createTemporaryDirectory('instruction-package-project-');

    const pack = await run(
      'npm',
      ['pack', '--ignore-scripts', '--json', '--offline', `--pack-destination=${packDirectory}`],
      process.cwd()
    );
    expect(pack.exitCode).toBe(0);
    const [packed] = JSON.parse(pack.stdout) as Array<{ filename: string }>;
    const tarballPath = path.join(packDirectory, packed.filename);

    const tarListing = await run('tar', ['-tzf', tarballPath], packDirectory);
    expect(tarListing.exitCode).toBe(0);
    const entries = tarListing.stdout.trim().split('\n').sort();
    expect(entries).toContain('package/package.json');
    expect(entries.filter((entry) => entry.startsWith('package/instructions/'))).toEqual([
      'package/instructions/clarify.md',
      'package/instructions/role-contract/executor.md',
      'package/instructions/role-contract/planner.md',
      'package/instructions/role-contract/solo.md',
      'package/instructions/role-contract/verifier.md',
      'package/instructions/specs.md',
      'package/instructions/specs/review.md',
      'package/instructions/task/criterion/script.md',
      'package/instructions/task/dependency.md',
      'package/instructions/task/dependency/example1.md',
      'package/instructions/task/next-runnable.md',
      'package/instructions/task/reopen-continue.md',
      'package/instructions/task/split.md',
      'package/instructions/task/start.md',
      'package/instructions/task/submit.md',
    ]);

    const packageDirectory = path.join(unpackDirectory, 'package');
    await fs.mkdir(packageDirectory, { recursive: true });
    await run('tar', ['-xzf', tarballPath, '-C', unpackDirectory], unpackDirectory);
    await fs.symlink(
      path.join(process.cwd(), 'node_modules'),
      path.join(packageDirectory, 'node_modules'),
      'junction'
    );

    const realPackageDirectory = await fs.realpath(packageDirectory);
    const cliEntry = path.join(realPackageDirectory, 'dist', 'cli', 'index.js');
    const runPackageCLI = (args: string[]) =>
      run(process.execPath, [cliEntry, ...args], projectDirectory);

    const root = await runPackageCLI(['instructions', '--list', '--json']);
    expect(root.exitCode, `stderr: ${root.stderr}\nstdout: ${root.stdout}`).toBe(0);
    expect(JSON.parse(root.stdout).entries).toEqual([
      {
        key: 'clarify',
        description: 'Confirm goal, scope, permissions, and acceptance criteria before creating a change.',
        hasChildren: false,
      },
      { key: 'role-contract', description: undefined, hasChildren: true },
      {
        key: 'specs',
        description: 'Draft observable spec deltas using Requirements, Constraints, and Scenarios.',
        hasChildren: true,
      },
      { key: 'task', description: undefined, hasChildren: true },
    ]);

    const description = await runPackageCLI(['instructions', 'task.dependency', '--json']);
    expect(description.exitCode).toBe(0);
    expect(JSON.parse(description.stdout)).toEqual({
      key: 'task.dependency',
      description: 'Define dependencies between existing tasks without editing the task body.',
    });

    const content = await runPackageCLI(['instructions', 'task.dependency', '--content', '--json']);
    expect(content.exitCode).toBe(0);
    expect(JSON.parse(content.stdout)).toEqual({
      key: 'task.dependency',
      content: 'Use `task dependency` for relationships only. Read the complete example separately with `tspec instructions task.dependency.example1 --content`.\n',
    });
    await expect(fs.access(path.join(projectDirectory, 'instructions'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  }, 120_000);

  it('reads artifact details by key from the packaged CLI and rejects --full', async () => {
    await ensureCliBuilt();
    const packDirectory = await createTemporaryDirectory('instruction-detail-pack-');
    const unpackDirectory = await createTemporaryDirectory('instruction-detail-unpack-');
    const projectDirectory = await createTemporaryDirectory('instruction-detail-project-');

    const pack = await run(
      'npm',
      ['pack', '--ignore-scripts', '--json', '--offline', `--pack-destination=${packDirectory}`],
      process.cwd()
    );
    expect(pack.exitCode).toBe(0);
    const [packed] = JSON.parse(pack.stdout) as Array<{ filename: string }>;
    const tarballPath = path.join(packDirectory, packed.filename);
    await fs.mkdir(path.join(unpackDirectory, 'package'), { recursive: true });
    await run('tar', ['-xzf', tarballPath, '-C', unpackDirectory], unpackDirectory);
    await fs.symlink(
      path.join(process.cwd(), 'node_modules'),
      path.join(unpackDirectory, 'package', 'node_modules'),
      'junction'
    );

    const packageDirectory = await fs.realpath(path.join(unpackDirectory, 'package'));
    const cliEntry = path.join(packageDirectory, 'dist', 'cli', 'index.js');
    const changeDirectory = path.join(projectDirectory, 'tspec', 'changes', 'detail-probe');
    await fs.mkdir(changeDirectory, { recursive: true });
    await fs.writeFile(path.join(changeDirectory, '.tspec.yaml'), 'schema: spec-driven\n');
    await fs.writeFile(
      path.join(changeDirectory, 'proposal.md'),
      '## Why\nProbe why.\n\n## What Changes\n- **demo:** One change\n'
    );

    const detail = await run(
      process.execPath,
      [
        cliEntry,
        'instructions',
        'design',
        '--change',
        'detail-probe',
        '--detail',
        'instruction',
        '--json',
      ],
      projectDirectory
    );
    expect(detail.exitCode, `stderr: ${detail.stderr}\nstdout: ${detail.stdout}`).toBe(0);
    const payload = JSON.parse(detail.stdout) as { detail: { key: string; value: string } };
    expect(payload.detail.key).toBe('instruction');
    expect(typeof payload.detail.value).toBe('string');
    expect(payload.detail.value.length).toBeGreaterThan(0);

    const full = await run(
      process.execPath,
      [cliEntry, 'instructions', 'design', '--change', 'detail-probe', '--full', '--json'],
      projectDirectory
    );
    expect(full.exitCode).toBe(1);
    expect(JSON.parse(full.stdout).status[0]).toMatchObject({
      code: 'unknown_option',
      message: "unknown option '--full'",
    });
  }, 120_000);
});
