import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { resolvePlanningDir, resolvePlanningRootPath } from '../../src/core/project-dir.js';
import { runCLI } from '../helpers/run-cli.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('torcho-spec (tspec) rebrand contract', () => {
  it('reports torcho-spec version 0.1.0 from tspec --version and version --json', async () => {
    const shortRes = await runCLI(['--version']);
    expect(shortRes.exitCode, shortRes.stderr).toBe(0);
    expect(shortRes.stdout.trim()).toBe('0.1.0');

    const jsonRes = await runCLI(['version', '--json']);
    expect(jsonRes.exitCode, jsonRes.stderr).toBe(0);
    const payload = JSON.parse(jsonRes.stdout) as { schemaVersion: number; version: string };
    expect(payload.schemaVersion).toBe(1);
    expect(payload.version).toBe('0.1.0');
  });

  it('does not provide a tspec migrate command', async () => {
    const res = await runCLI(['migrate']);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr + res.stdout).toMatch(/unknown command 'migrate'/i);
  });

  it('defaults planning root to tspec/ and supports .torcho/tspec override without touching .gitignore', async () => {
    const repo = await makeTempDir('tspec-override-');
    const gitignorePath = path.join(repo, '.gitignore');
    const initialGitignore = '.torcho/\n';
    await fs.writeFile(gitignorePath, initialGitignore, 'utf-8');

    expect(resolvePlanningDir({})).toBe('tspec');
    expect(resolvePlanningRootPath(repo, {})).toBe(path.join(repo, 'tspec'));
    expect(resolvePlanningDir({ overrideDir: '.torcho/tspec' })).toBe(
      path.join('.torcho', 'tspec')
    );
    expect(resolvePlanningRootPath(repo, { overrideDir: '.torcho/tspec' })).toBe(
      path.join(repo, '.torcho', 'tspec')
    );

    const initRes = await runCLI(['init', '--tools', 'none'], {
      cwd: repo,
      env: { TSPEC_DIR: path.join('.torcho', 'tspec') },
    });
    expect(initRes.exitCode, initRes.stderr + initRes.stdout).toBe(0);
    expect(await fs.stat(path.join(repo, '.torcho', 'tspec', 'config.yaml'))).toBeTruthy();
    expect(await fs.readFile(gitignorePath, 'utf-8')).toBe(initialGitignore);
  });

  it('treats a leftover openspec/ directory as an ordinary missing root', async () => {
    const repo = await makeTempDir('tspec-legacy-dir-');
    await fs.mkdir(path.join(repo, 'openspec', 'changes'), { recursive: true });
    await fs.mkdir(path.join(repo, 'openspec', 'specs'), { recursive: true });
    await fs.writeFile(
      path.join(repo, 'openspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );

    const res = await runCLI(['change', 'list', '--json'], { cwd: repo });
    expect(res.exitCode).not.toBe(0);
    const payload = JSON.parse(res.stdout) as { status: Array<{ code: string; message: string }> };
    expect(payload.status[0].code).toBe('no_openspec_root');
    expect(payload.status[0].message).not.toContain('legacy');
  });

  it('rejects legacy #+OPENSPEC_TASK_MODEL: and accepts #+TSPEC_TASK_MODEL: workflow-v1', () => {
    const legacy = [
      '#+OPENSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Legacy Task',
      ':PROPERTIES:',
      ':ID: legacy-1',
      ':END:',
      '',
    ].join('\n');
    expect(() => parseOrgTasksDocument(legacy, path.join('tspec', 'tasks.org'))).toThrow(
      /TSPEC_TASK_MODEL/
    );

    const current = legacy.replace('#+OPENSPEC_TASK_MODEL:', '#+TSPEC_TASK_MODEL:');
    const parsed = parseOrgTasksDocument(current, path.join('tspec', 'tasks.org'));
    expect(parsed.taskModel).toBe('workflow-v1');
    expect(parsed.tasks).toHaveLength(1);
  });
});
