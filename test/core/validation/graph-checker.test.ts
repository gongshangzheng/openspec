import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkOrgTaskGraph,
  checkOrgTaskGraphFile,
  validateOrgTaskFilesSyntax,
  validateOrgTaskWaveOrder,
} from '../../../src/core/validation/graph-checker.js';
import { evaluateOrgTaskExecution } from '../../../src/core/org-task-execution.js';
import { parseOrgTasksDocument } from '../../../src/core/parsers/org-tasks.js';
import type { OrgTaskWave } from '../../../src/core/org-task-graph.js';

describe('Org task graph checker', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-checker-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('passes strict validation for a valid DAG with disjoint exact :FILES: and groups parallel waves', async () => {
    const tasksPath = path.join(tempDir, 'tasks.org');
    const content = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Wave 1',
      ':PROPERTIES:',
      ':ID: wave-1',
      ':END:',
      '** TODO Leaf A',
      ':PROPERTIES:',
      ':ID: leaf-a',
      ':FILES: src/a.ts,test/a.test.ts',
      ':END:',
      'Implement A.',
      '*** Criteria',
      'A passes.',
      '',
      '** TODO Leaf B',
      ':PROPERTIES:',
      ':ID: leaf-b',
      ':FILES: src/b.ts,test/b.test.ts',
      ':END:',
      'Implement B.',
      '*** Criteria',
      'B passes.',
      '',
      '* TODO Wave 2',
      ':PROPERTIES:',
      ':ID: wave-2',
      ':END:',
      '** TODO Leaf C',
      ':PROPERTIES:',
      ':ID: leaf-c',
      ':DEPENDS_ON: leaf-a, leaf-b',
      ':FILES: src/c.ts',
      ':END:',
      'Implement C.',
      '*** Criteria',
      'C passes.',
    ].join('\n');
    await fs.writeFile(tasksPath, content, 'utf-8');

    const result = await checkOrgTaskGraphFile(tasksPath, { strict: true });

    expect(result.valid).toBe(true);
    expect(result.summary).toEqual({ errors: 0, warnings: 0, info: 0 });
    expect(result.waves).toHaveLength(1);
    expect(result.waves[0].tasks.map((task) => task.orgId)).toEqual(['leaf-a', 'leaf-b']);
  });

  it('reports ERROR with cycle path and line number for direct two-task dependency cycles', () => {
    const filePath = path.join(tempDir, 'tasks.org');
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Task A',
      ':PROPERTIES:',
      ':ID: task-a',
      ':DEPENDS_ON: task-b',
      ':END:',
      '* TODO Task B',
      ':PROPERTIES:',
      ':ID: task-b',
      ':DEPENDS_ON: task-a',
      ':END:',
    ].join('\n');

    const result = checkOrgTaskGraph(content, { filePath, strict: true });

    expect(result.valid).toBe(false);
    expect(result.summary.errors).toBeGreaterThanOrEqual(1);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: path.normalize(filePath),
          line: expect.any(Number),
          message: expect.stringMatching(/dependency cycle/i),
        }),
      ])
    );
    const cycleIssue = result.issues.find((issue) => /dependency cycle/i.test(issue.message))!;
    expect(cycleIssue.message).toContain('task-a');
    expect(cycleIssue.message).toContain('task-b');
    expect(cycleIssue.line).toBeGreaterThanOrEqual(3);
  });

  it('reports ERROR for composite parent-child and :DEPENDS_ON: cycles', () => {
    const filePath = path.join(tempDir, 'nested', 'tasks.org');
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':DEPENDS_ON: child-1',
      ':END:',
      '** TODO Child',
      ':PROPERTIES:',
      ':ID: child-1',
      ':END:',
    ].join('\n');

    const result = checkOrgTaskGraph(content, { filePath });

    expect(result.valid).toBe(false);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: path.normalize(filePath),
          message: expect.stringMatching(/dependency cycle/i),
        }),
      ])
    );
    const cycleIssue = result.issues.find((issue) => /dependency cycle/i.test(issue.message))!;
    expect(cycleIssue.message).toContain('parent-1');
    expect(cycleIssue.message).toContain('child-1');
  });

  it('reports ERROR with task position, line number, and unknown ID for dangling dependencies', () => {
    const filePath = path.join(tempDir, 'tasks.org');
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Leaf with missing upstream',
      ':PROPERTIES:',
      ':ID: leaf-1',
      ':DEPENDS_ON: ghost-upstream-id',
      ':END:',
    ].join('\n');

    const result = checkOrgTaskGraph(content, { filePath });

    expect(result.valid).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        path: path.normalize(filePath),
        line: 3,
        message: expect.stringContaining('ghost-upstream-id'),
      }),
    ]);
  });

  it('reports ERROR with :FILES: line number for invalid :FILES: syntax', () => {
    const filePath = path.join(tempDir, 'tasks.org');
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Escape path task',
      ':PROPERTIES:',
      ':ID: leaf-escape',
      ':FILES: ../outside.ts,src//double.ts,C:\\Windows\\abs.ts,src/trailing.,src/{unclosed.ts',
      ':END:',
    ].join('\n');

    const result = checkOrgTaskGraph(content, { filePath });

    expect(result.valid).toBe(false);
    const errors = result.issues.filter((issue) => issue.level === 'ERROR');
    expect(errors.length).toBeGreaterThanOrEqual(5);
    for (const issue of errors) {
      expect(issue.path).toBe(path.normalize(filePath));
      expect(issue.line).toBe(6);
    }
  });

  it('allows valid globs and serial tasks without :FILES: to pass --strict, hinting only the glob wave', () => {
    const filePath = path.join(tempDir, 'tasks.org');
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Glob task',
      ':PROPERTIES:',
      ':ID: leaf-glob',
      ':FILES: src/**/*.ts,!src/generated/**',
      ':END:',
      '* TODO Undeclared files task',
      ':PROPERTIES:',
      ':ID: leaf-serial',
      ':END:',
    ].join('\n');

    const result = checkOrgTaskGraph(content, { filePath, strict: true });

    expect(result.valid).toBe(true);
    expect(result.summary.errors).toBe(0);
    expect(result.summary.warnings).toBe(0);
    expect(result.summary.info).toBe(1);
    expect(result.issues).toEqual([
      expect.objectContaining({
        level: 'INFO',
        message: expect.stringContaining('(id:leaf-glob)'),
      }),
    ]);
    expect(result.waves).toHaveLength(2);
  });

  it('emits zero issues for a single serial task without :FILES:', () => {
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Single task',
      ':PROPERTIES:',
      ':ID: single-1',
      ':END:',
    ].join('\n');

    const result = checkOrgTaskGraph(content, { filePath: 'tasks.org', strict: true });

    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('detects cross-wave dependency order conflicts and intra-wave file or resource overlaps', () => {
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO First',
      ':PROPERTIES:',
      ':ID: task-1',
      ':FILES: src/shared.ts',
      ':RESOURCES: db-lock',
      ':END:',
      '* TODO Second',
      ':PROPERTIES:',
      ':ID: task-2',
      ':DEPENDS_ON: task-1',
      ':FILES: src/shared.ts',
      ':RESOURCES: db-lock',
      ':END:',
    ].join('\n');

    const doc = parseOrgTasksDocument(content, 'tasks.org');
    const execution = evaluateOrgTaskExecution(doc);

    const badOrderWaves: OrgTaskWave[] = [
      {
        index: 1,
        tasks: [
          {
            id: '2',
            taskId: '2',
            position: '2',
            orgId: 'task-2',
            title: 'Second',
            state: 'TODO',
            files: ['src/shared.ts'],
            resources: ['db-lock'],
          },
        ],
      },
      {
        index: 2,
        tasks: [
          {
            id: '1',
            taskId: '1',
            position: '1',
            orgId: 'task-1',
            title: 'First',
            state: 'TODO',
            files: ['src/shared.ts'],
            resources: ['db-lock'],
          },
        ],
      },
    ];

    const orderIssues = validateOrgTaskWaveOrder(badOrderWaves, execution, 'tasks.org');
    expect(orderIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: 'tasks.org',
          line: 9,
          message: expect.stringMatching(/wave.*order|depends on/i),
        }),
      ])
    );

    const overlapWave: OrgTaskWave[] = [
      {
        index: 1,
        tasks: [
          {
            id: '1',
            taskId: '1',
            position: '1',
            orgId: 'task-1',
            title: 'First',
            state: 'TODO',
            files: ['src/Shared.ts'],
            resources: ['db-lock'],
          },
          {
            id: '2',
            taskId: '2',
            position: '2',
            orgId: 'task-2',
            title: 'Second',
            state: 'TODO',
            files: ['src/shared.ts'],
            resources: ['db-lock'],
          },
        ],
      },
    ];

    const overlapIssues = validateOrgTaskWaveOrder(overlapWave, execution, 'tasks.org', 'win32');
    expect(overlapIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          message: expect.stringMatching(/overlapping.*file|mutex/i),
        }),
        expect.objectContaining({
          level: 'ERROR',
          message: expect.stringMatching(/shared resource|db-lock/i),
        }),
      ])
    );
  });

  it('handles CRLF + BOM files and converts OrgTaskParseError into an ERROR diagnostic', async () => {
    const validPath = path.join(tempDir, 'crlf-tasks.org');
    const crlfValid =
      '\uFEFF' +
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO Windows CRLF Task',
        ':PROPERTIES:',
        ':ID: win-1',
        ':FILES: src\\a.ts',
        ':END:',
      ].join('\r\n') +
      '\r\n';
    await fs.writeFile(validPath, crlfValid, 'utf-8');

    const ok = await checkOrgTaskGraphFile(validPath, { strict: true, platform: 'win32' });
    expect(ok.valid).toBe(true);
    expect(ok.issues).toEqual([]);

    const badContent = '* TODO Missing model header\n:PROPERTIES:\n:ID: bad-1\n:END:\n';
    const bad = checkOrgTaskGraph(badContent, { filePath: validPath });
    expect(bad.valid).toBe(false);
    expect(bad.issues).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        path: path.normalize(validPath),
        line: 1,
        message: expect.stringContaining('TSPEC_TASK_MODEL'),
      }),
    ]);

    expect(
      validateOrgTaskFilesSyntax(['!'], 'leaf-x', '1', 'tasks.org', 5)
    ).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        path: 'tasks.org',
        line: 5,
      }),
    ]);
  });
});
