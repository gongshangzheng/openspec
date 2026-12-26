import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Validator } from '../../src/core/validation/validator.js';
import { METADATA_FILENAME } from '../../src/utils/change-metadata.js';
import { runCLI } from '../helpers/run-cli.js';

describe('priority validation diagnostics', () => {
  let rootDir: string;
  let changeDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-val-priority-'));
    changeDir = path.join(rootDir, 'tspec', 'changes', 'demo-priority');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, METADATA_FILENAME),
      'schema: spec-driven-org\nskip_specs: true\n',
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('reports ERROR with file and line for out-of-vocabulary leaf :PRIORITY:', async () => {
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Valid leaf',
        ':PROPERTIES:',
        ':ID: valid-leaf',
        ':HANDLE: valid-leaf',
        ':PRIORITY: high',
        ':END:',
        '* TODO Bad leaf',
        ':PROPERTIES:',
        ':ID: bad-leaf',
        ':HANDLE: bad-leaf',
        ':PRIORITY: urgent',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );

    const report = await new Validator().validateChangeDeltaSpecs(changeDir, {
      format: 'org',
      projectRoot: rootDir,
      noCache: true,
    });

    expect(report.valid).toBe(false);
    expect(report.issues).toContainEqual({
      level: 'ERROR',
      path: 'tasks.org',
      line: 14,
      message:
        "Invalid :PRIORITY: value 'urgent' on task bad-leaf at '2' (tasks.org:14); expected one of: high, normal, low",
    });
    expect(report.issues.some((issue) => issue.message.includes('valid-leaf'))).toBe(false);
  });

  it('reports ERROR for structural :PRIORITY: misuse on a parent task', async () => {
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Parent',
        ':PROPERTIES:',
        ':ID: parent',
        ':PRIORITY: high',
        ':END:',
        '** TODO Child',
        ':PROPERTIES:',
        ':ID: child',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );

    const report = await new Validator().validateChangeDeltaSpecs(changeDir, {
      format: 'org',
      projectRoot: rootDir,
      noCache: true,
    });

    expect(report.valid).toBe(false);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        level: 'ERROR',
        path: 'tasks.org',
        line: 7,
        message: expect.stringContaining(':PRIORITY: is only allowed on leaf tasks'),
      })
    );
  });

  it('accepts valid change-level and leaf-level priority without unknown-key warnings', async () => {
    await fs.writeFile(
      path.join(changeDir, METADATA_FILENAME),
      'schema: spec-driven-org\nskip_specs: true\npriority: high\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Valid leaf',
        ':PROPERTIES:',
        ':ID: valid-leaf',
        ':HANDLE: valid-leaf',
        ':PRIORITY: low',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );

    const report = await new Validator().validateChangeDeltaSpecs(changeDir, {
      format: 'org',
      projectRoot: rootDir,
      noCache: true,
    });

    expect(report.valid).toBe(true);
    expect(report.issues.filter((issue) => issue.path === METADATA_FILENAME)).toEqual([]);
  });

  it('reports ERROR on .tspec.yaml for invalid change-level priority', async () => {
    for (const rawPriority of ['urgent', '1', 'HIGH', '']) {
      await fs.writeFile(
        path.join(changeDir, METADATA_FILENAME),
        `schema: spec-driven-org\nskip_specs: true\npriority: ${rawPriority}\n`,
        'utf-8'
      );

      const report = await new Validator().validateChangeDeltaSpecs(changeDir, {
        format: 'org',
        projectRoot: rootDir,
        noCache: true,
      });

      expect(report.valid, `expected invalid for '${rawPriority}'`).toBe(false);
      expect(report.issues).toContainEqual(
        expect.objectContaining({
          level: 'ERROR',
          path: METADATA_FILENAME,
          message: expect.stringMatching(/demo-priority.*\.tspec\.yaml.*high, normal, low/),
        })
      );
      expect(
        report.issues.filter(
          (issue) => issue.level === 'WARNING' && issue.path === METADATA_FILENAME
        )
      ).toEqual([]);
    }
  });

  it('emits structured ERROR diagnostics instead of crashing validate_error for invalid :PRIORITY: via CLI', async () => {
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Bad leaf',
        ':PROPERTIES:',
        ':ID: bad-leaf',
        ':HANDLE: bad-leaf',
        ':PRIORITY: urgent',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );

    const result = await runCLI(['change', 'validate', 'demo-priority', '--json'], { cwd: rootDir });
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).not.toContain('validate_error');
    const payload = JSON.parse(result.stdout) as {
      items: Array<{ valid: boolean; issues: Array<{ level: string; path: string; line?: number; message: string }> }>;
    };
    expect(payload.items[0].valid).toBe(false);
    expect(payload.items[0].issues).toContainEqual({
      level: 'ERROR',
      path: 'tasks.org',
      line: 8,
      message:
        "Invalid :PRIORITY: value 'urgent' on task bad-leaf at '1' (tasks.org:8); expected one of: high, normal, low",
    });
  });

  it('reports ERROR for invalid change-level priority via CLI while preserving unknown-key warnings', async () => {
    await fs.writeFile(
      path.join(changeDir, METADATA_FILENAME),
      'schema: spec-driven-org\nskip_specs: true\npriority: urgent\nmystery_key: true\n',
      'utf-8'
    );

    const result = await runCLI(['change', 'validate', 'demo-priority', '--json'], { cwd: rootDir });
    expect(result.exitCode).not.toBe(0);
    const payload = JSON.parse(result.stdout) as {
      items: Array<{ valid: boolean; issues: Array<{ level: string; path: string; message: string }> }>;
    };
    expect(payload.items[0].valid).toBe(false);
    expect(payload.items[0].issues).toContainEqual(
      expect.objectContaining({
        level: 'ERROR',
        path: METADATA_FILENAME,
        message: expect.stringMatching(/demo-priority.*\.tspec\.yaml.*high, normal, low/),
      })
    );
    expect(payload.items[0].issues).toContainEqual(
      expect.objectContaining({
        level: 'WARNING',
        path: METADATA_FILENAME,
        message: expect.stringContaining('mystery_key'),
      })
    );
  });
});
