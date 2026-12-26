import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 60_000 });

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const INITIAL_TASKS = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  '',
  '* TODO Parent',
  ':PROPERTIES:',
  ':ID: parent-1',
  ':HANDLE: parent-work',
  ':END:',
  '** TODO Child',
  ':PROPERTIES:',
  ':ID: child-1',
  ':HANDLE: child-work',
  ':END:',
  'Child direct body.',
  '',
].join('\n');

describe('tspec task criterion and Task-level evidence CLI commands', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-criterion-cli-'));
    changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000099',
        'slug: demo',
        'state: active',
        'created: 2026-12-26',
        '',
      ].join('\n')
    );
    sourcePath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(sourcePath, INITIAL_TASKS, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('adds Criteria with optional single-line INPUT, edits while preserving ID and slug, and keeps outputs clean of raw INPUT', async () => {
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });

    const firstRes = await run([
      'criterion',
      'add',
      'id:child-1',
      '--title',
      'Empty object check',
      '--body',
      'Checks empty JSON object input.',
      '--verifier',
      'script:checks/empty.py',
      '--input',
      '{}',
    ]);
    expect(firstRes.exitCode, firstRes.stdout + firstRes.stderr).toBe(0);
    const firstJson = JSON.parse(firstRes.stdout);
    expect(firstJson).toMatchObject({
      change: 'demo',
      operation: 'criterion-add',
      applied: true,
      taskId: 'child-1',
      criterion: {
        slug: 'empty-object-check',
        title: 'Empty object check',
        verifier: 'script:checks/empty.py',
      },
    });
    expect(firstJson.criterion.id).toMatch(UUID_PATTERN);
    expect(firstJson.criterion).not.toHaveProperty('input');

    const secondRes = await run([
      'criterion',
      'add',
      'id:child-1',
      '--title',
      'Falsy values check',
      '--body',
      'Checks false, null, 0, and empty string.',
      '--verifier',
      'script:checks/falsy.py',
      '--input',
      '{"enabled":false,"missing":null,"count":0,"label":""}',
    ]);
    expect(secondRes.exitCode, secondRes.stdout + secondRes.stderr).toBe(0);

    const thirdRes = await run([
      'criterion',
      'add',
      'id:child-1',
      '--title',
      'No input check',
      '--body',
      'Omits INPUT property.',
      '--verifier',
      'script:checks/none.py',
    ]);
    expect(thirdRes.exitCode, thirdRes.stdout + thirdRes.stderr).toBe(0);

    const editRes = await run([
      'criterion',
      'edit',
      'id:child-1',
      '--criterion',
      'empty-object-check',
      '--title',
      'Renamed empty check',
      '--body',
      'Updated body while keeping INPUT.',
    ]);
    expect(editRes.exitCode, editRes.stdout + editRes.stderr).toBe(0);
    const editJson = JSON.parse(editRes.stdout);
    expect(editJson.criterion.id).toBe(firstJson.criterion.id);
    expect(editJson.criterion.slug).toBe('empty-object-check');
    expect(editJson.criterion.title).toBe('Renamed empty check');

    const doc = parseOrgTasksDocument(await fs.readFile(sourcePath, 'utf-8'), sourcePath);
    expect(doc.tasks).toHaveLength(2);
    expect(doc.tasks[0].task.criteriaEntries).toEqual([]);
    const entries = doc.tasks[1].task.criteriaEntries;
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      id: firstJson.criterion.id,
      slug: 'empty-object-check',
      title: 'Renamed empty check',
      body: 'Updated body while keeping INPUT.',
      verifier: { kind: 'script', path: 'checks/empty.py' },
      input: {},
    });
    expect(entries[1]?.input).toEqual({ enabled: false, missing: null, count: 0, label: '' });
    expect(Object.hasOwn(entries[2]!, 'input')).toBe(false);
  });

  it('rejects invalid INPUT, intelligence with INPUT, legacy verifier/flags, and legacy titles without modifying tasks.org', async () => {
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });

    const invalidCases = [
      ['criterion', 'add', 'id:child-1', '--title', 'Dup', '--body', 'Body', '--verifier', 'script:a.py', '--input', '{"k":1,"k":2}'],
      ['criterion', 'add', 'id:child-1', '--title', 'Nested dup', '--body', 'Body', '--verifier', 'script:a.py', '--input', '{"x":{"k":1,"k":2}}'],
      ['criterion', 'add', 'id:child-1', '--title', 'Array', '--body', 'Body', '--verifier', 'script:a.py', '--input', '[]'],
      ['criterion', 'add', 'id:child-1', '--title', 'Empty', '--body', 'Body', '--verifier', 'script:a.py', '--input', ''],
      ['criterion', 'add', 'id:child-1', '--title', 'Intel', '--body', 'Body', '--verifier', 'intelligence', '--input', '{}'],
      ['criterion', 'add', 'id:child-1', '--title', 'Abs', '--body', 'Body', '--verifier', 'script:/abs.py'],
      ['criterion', 'add', 'id:child-1', '--title', 'Esc', '--body', 'Body', '--verifier', 'script:../escape.py'],
      ['criterion', 'add', 'id:child-1', '--title', 'Hybrid', '--body', 'Body', '--verifier', 'hybrid'],
      ['criterion', 'add', 'id:child-1', '--title', 'Criterion: Prefix', '--body', 'Body', '--verifier', 'intelligence'],
      ['criterion', 'add', 'id:child-1', '--title', 'Flag', '--body', 'Body', '--verifier', 'intelligence', '--hybrid'],
      ['criterion', 'add', 'id:child-1', '--title', 'Flag', '--body', 'Body', '--verifier', 'intelligence', '--parent', 'foo'],
      ['criterion', 'add', 'id:child-1', '--title', 'Flag', '--body', 'Body', '--verifier', 'intelligence', '--judgment', 'yes'],
      ['criterion', 'add', 'id:child-1', '--title', 'Flag', '--body', 'Body', '--verifier', 'intelligence', '--check', 'true'],
      ['criterion', 'add', 'id:child-1', '--title', 'Flag', '--body', 'Body', '--verifier', 'intelligence', '--human'],
      ['criterion', 'add', 'id:child-1', '--title', 'Flag', '--body', 'Body', '--verifier', 'intelligence', '--id', '00000000-0000-4000-8000-000000000001'],
      ['criterion', 'add', 'id:child-1', '--title', 'Flag', '--body', 'Body', '--verifier', 'intelligence', '--slug', 'hand-slug'],
      ['criterion', 'edit', 'id:child-1', '--criterion', 'missing-slug', '--title', 'New title'],
      ['criterion', 'edit', 'id:child-1', '--criterion', 'missing-slug'],
    ];

    for (const args of invalidCases) {
      const res = await run(args);
      expect(res.exitCode, `expected failure for ${args.join(' ')}`).toBe(1);
      expect(await fs.readFile(sourcePath, 'utf-8')).toBe(INITIAL_TASKS);
    }
  });

  it('appends Task-level Evidence materials without --result or verdict fields and works without Criteria', async () => {
    const run = (args: string[]) => runCLI(['task', ...args, '--change', 'demo', '--json'], { cwd });

    const sharedRes = await run([
      'evidence',
      'id:child-1',
      '--title',
      'Shared test report',
      '--body',
      'See report link: [[file:reports/run.org]].',
    ]);
    expect(sharedRes.exitCode, sharedRes.stdout + sharedRes.stderr).toBe(0);
    const sharedJson = JSON.parse(sharedRes.stdout);
    expect(sharedJson).toMatchObject({
      change: 'demo',
      operation: 'evidence',
      applied: true,
      taskId: 'child-1',
      evidence: {
        slug: 'shared-test-report',
        title: 'Shared test report',
      },
    });
    expect(sharedJson.evidence.id).toMatch(UUID_PATTERN);

    const noteRes = await run([
      'evidence',
      'id:child-1',
      '--body',
      'Independent observation note without a Criterion link.',
    ]);
    expect(noteRes.exitCode, noteRes.stdout + noteRes.stderr).toBe(0);

    const stageWithoutResult = await run([
      'evidence',
      'id:child-1',
      '--body',
      'Bad combo',
      '--stage',
      'auto',
    ]);
    expect(stageWithoutResult.exitCode).toBe(1);

    const content = await fs.readFile(sourcePath, 'utf-8');
    const doc = parseOrgTasksDocument(content, sourcePath);
    const child = doc.tasks[1].task;
    expect(doc.tasks).toHaveLength(2);
    expect(child.evidenceEntries).toHaveLength(2);
    expect(child.evidenceEntries[0]?.slug).toBe('shared-test-report');
    expect(child.evidenceEntries[1]?.body).toContain('Independent observation note');
    expect(content).not.toContain(':RESULT:');
    expect(content).not.toContain(':CRITERIA_ID:');
    expect(content).not.toContain(':CRITERIA_SHA256:');
  });
});
