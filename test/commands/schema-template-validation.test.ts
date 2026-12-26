import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runCLI } from '../helpers/run-cli.js';

function writeSchema(root: string, name: string, templateName: string, template: string | null): void {
  const schemaDir = path.join(root, 'tspec', 'schemas', name);
  const templatesDir = path.join(schemaDir, 'templates');
  fs.mkdirSync(templatesDir, { recursive: true });
  const extension = path.extname(templateName) || '.md';
  fs.writeFileSync(
    path.join(schemaDir, 'schema.yaml'),
    `name: ${name}
version: 1
artifacts:
  - id: tasks
    generates: tasks${extension}
    description: Tasks
    template: ${templateName}
`
  );
  if (template !== null) {
    fs.writeFileSync(path.join(templatesDir, templateName), template);
  }
}

describe('schema validate template contracts', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-schema-template-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects an empty template file', async () => {
    writeSchema(tempDir, 'empty-template', 'tasks.md', '   \n');
    const result = await runCLI(['schema', 'validate', 'empty-template', '--json'], {
      cwd: tempDir,
    });
    expect(result.exitCode).toBe(1);
    const output = JSON.parse(result.stdout);
    expect(output.valid).toBe(false);
    expect(output.issues).toContainEqual(
      expect.objectContaining({
        level: 'error',
        path: 'artifacts.tasks.template',
        message: expect.stringContaining('is empty'),
      })
    );
  });

  it('rejects mismatched Org emphasis markers in a template', async () => {
    writeSchema(tempDir, 'broken-markup', 'tasks.org', '#+TITLE: Tasks\n\n* Note\n识别 ~switch= 子命令\n');
    const result = await runCLI(['schema', 'validate', 'broken-markup', '--json'], {
      cwd: tempDir,
    });
    expect(result.exitCode).toBe(1);
    const output = JSON.parse(result.stdout);
    expect(output.valid).toBe(false);
    expect(output.issues).toContainEqual(
      expect.objectContaining({
        level: 'error',
        path: 'artifacts.tasks.template',
        message: expect.stringContaining('line 4'),
      })
    );
  });

  it('rejects a workflow-v1 Org task template that violates the task model', async () => {
    writeSchema(
      tempDir,
      'broken-task-model',
      'tasks.org',
      `#+TITLE: Tasks
#+TSPEC_TASK_MODEL: workflow-v1

* Group
** TODO Child
:PROPERTIES:
:ID: child-id
:END:

*** Acceptance Criteria
Done.
`
    );
    const result = await runCLI(['schema', 'validate', 'broken-task-model', '--json'], {
      cwd: tempDir,
    });
    expect(result.exitCode).toBe(1);
    const output = JSON.parse(result.stdout);
    expect(output.valid).toBe(false);
    expect(output.issues).toContainEqual(
      expect.objectContaining({
        level: 'error',
        path: 'artifacts.tasks.template',
        message: expect.stringContaining('Org task model'),
      })
    );
  });

  it('rejects absolute home paths for macOS, Linux, and Windows in an Org template', async () => {
    writeSchema(
      tempDir,
      'home-path-template',
      'tasks.org',
      '#+TITLE: Tasks\n\n* Paths\n- /Users/alice/repo\n- /home/bob/repo\n- ~C:\\Users\\carol\\AppData~\n'
    );
    const result = await runCLI(['schema', 'validate', 'home-path-template', '--json'], {
      cwd: tempDir,
    });
    expect(result.exitCode).toBe(1);
    const output = JSON.parse(result.stdout);
    expect(output.valid).toBe(false);
    expect(output.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          path: 'artifacts.tasks.template',
          message: expect.stringContaining('line 4: absolute home path "/Users/alice"'),
        }),
        expect.objectContaining({
          level: 'error',
          path: 'artifacts.tasks.template',
          message: expect.stringContaining('line 5: absolute home path "/home/bob"'),
        }),
        expect.objectContaining({
          level: 'error',
          path: 'artifacts.tasks.template',
          message: expect.stringContaining('line 6: absolute home path "C:\\Users\\carol"'),
        }),
      ])
    );
  });

  it('accepts the package Org task template', async () => {
    const result = await runCLI(['schema', 'validate', 'spec-driven-org', '--json'], {
      cwd: tempDir,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.valid).toBe(true);
  });
});
