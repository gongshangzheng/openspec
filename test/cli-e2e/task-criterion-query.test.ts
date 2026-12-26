import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 60_000 });

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const TASK_ID = '11111111-1111-4111-8111-111111111111';
const CRIT_SYNC_ID = '22222222-2222-4222-8222-222222222222';
const CRIT_ASYNC_ID = '33333333-3333-4333-8333-333333333333';
const CRIT_UNSELECTED_ID = '44444444-4444-4444-8444-444444444444';
const EVID_ONE_ID = '55555555-5555-4555-8555-555555555555';
const EVID_TWO_ID = '66666666-6666-4666-8666-666666666666';

const TASKS_FIXTURE = [
  '#+TITLE: Query Fixture',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  '',
  '* DOING Audio checks',
  ':PROPERTIES:',
  `:ID: ${TASK_ID}`,
  ':HANDLE: audio-checks',
  ':DRIVER: orca',
  ':END:',
  'Validate audio sync and async paths.',
  '** Criteria',
  '*** Audio sync check',
  ':PROPERTIES:',
  `:ID: ${CRIT_SYNC_ID}`,
  ':SLUG: audio-sync',
  ':VERIFIER: script:checks/sync.py',
  ':INPUT: {"secret":"SYNC_INPUT_SENTINEL"}',
  ':END:',
  'SYNC_BODY_SENTINEL',
  '*** Audio async check',
  ':PROPERTIES:',
  `:ID: ${CRIT_ASYNC_ID}`,
  ':SLUG: audio-async',
  ':VERIFIER: intelligence',
  ':END:',
  'ASYNC_BODY_SENTINEL',
  '*** Audio unselected check',
  ':PROPERTIES:',
  `:ID: ${CRIT_UNSELECTED_ID}`,
  ':SLUG: audio-other',
  ':VERIFIER: intelligence',
  ':END:',
  'UNSELECTED_BODY_SENTINEL',
  '** Evidences',
  '*** Shared audio report',
  ':PROPERTIES:',
  `:ID: ${EVID_ONE_ID}`,
  ':SLUG: audio-report',
  ':END:',
  'REPORT_BODY_SENTINEL',
  '*** Secondary note',
  ':PROPERTIES:',
  `:ID: ${EVID_TWO_ID}`,
  ':SLUG: extra-note',
  ':END:',
  'EXTRA_NOTE_SENTINEL',
  '',
].join('\n');

describe('task list, targeted task show, script instruction, FSM, and validation contracts', () => {
  let cwd: string;
  let tasksPath: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-criterion-query-'));
    const changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000088',
        'slug: demo',
        'state: active',
        'created: 2026-12-26',
        '',
      ].join('\n'),
      'utf-8'
    );
    tasksPath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(tasksPath, TASKS_FIXTURE, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('expands only selected Criterion and Evidence bodies without PROPERTIES or raw INPUT (Scenario: show 按 selector 返回选定正文)', async () => {
    const before = await fs.readFile(tasksPath, 'utf-8');

    const jsonRes = await runCLI(
      ['task', 'show', 'audio-checks', '--change', 'demo', '--criterion', 'audio-sync,audio-async', '--evidence', 'audio-report', '--json'],
      { cwd }
    );
    expect(jsonRes.exitCode, jsonRes.stdout + jsonRes.stderr).toBe(0);
    const payload = JSON.parse(jsonRes.stdout);
    expect(payload.change).toBe('demo');
    expect(payload.task).toBe('audio-checks');
    expect(payload.criteria).toEqual([
      { slug: 'audio-sync', title: 'Audio sync check', body: 'SYNC_BODY_SENTINEL' },
      { slug: 'audio-async', title: 'Audio async check', body: 'ASYNC_BODY_SENTINEL' },
    ]);
    expect(payload.evidences).toEqual([
      { slug: 'audio-report', title: 'Shared audio report', body: 'REPORT_BODY_SENTINEL' },
    ]);

    for (const forbidden of [
      'UNSELECTED_BODY_SENTINEL',
      'EXTRA_NOTE_SENTINEL',
      'SYNC_INPUT_SENTINEL',
      ':PROPERTIES:',
      ':VERIFIER:',
      ':INPUT:',
      CRIT_SYNC_ID,
      CRIT_ASYNC_ID,
      EVID_ONE_ID,
    ]) {
      expect(jsonRes.stdout).not.toContain(forbidden);
    }

    const textRes = await runCLI(
      ['task', 'show', 'audio-checks', '--change', 'demo', '--criterion', 'audio-sync'],
      { cwd }
    );
    expect(textRes.exitCode, textRes.stdout + textRes.stderr).toBe(0);
    expect(textRes.stdout).toContain('Audio sync check (audio-sync)');
    expect(textRes.stdout).toContain('SYNC_BODY_SENTINEL');
    expect(textRes.stdout).not.toContain('ASYNC_BODY_SENTINEL');
    expect(textRes.stdout).not.toContain('REPORT_BODY_SENTINEL');
    expect(textRes.stdout).not.toContain('SYNC_INPUT_SENTINEL');
    expect(textRes.stdout).not.toContain(':PROPERTIES:');
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(before);
  });

  it('rejects mixing --sections with --criterion/--evidence, invalid/unknown slugs, and multiple tasks with selectors (Scenario: sections 与定向 selector 混用被拒绝)', async () => {
    const before = await fs.readFile(tasksPath, 'utf-8');
    const badInvocations: Array<{ args: string[]; pattern: RegExp }> = [
      {
        args: ['task', 'show', 'audio-checks', '--change', 'demo', '--sections', 'criteria,evidences', '--criterion', 'audio-sync'],
        pattern: /cannot be combined/i,
      },
      {
        args: ['task', 'show', 'audio-checks', '--change', 'demo', '--sections', 'criteria', '--evidence', 'audio-report'],
        pattern: /cannot be combined/i,
      },
      {
        args: ['task', 'show', 'audio-checks', '--change', 'demo', '--criterion', ''],
        pattern: /Invalid --criterion selection/i,
      },
      {
        args: ['task', 'show', 'audio-checks', '--change', 'demo', '--criterion', 'audio-sync,'],
        pattern: /Invalid --criterion selection/i,
      },
      {
        args: ['task', 'show', 'audio-checks', '--change', 'demo', '--criterion', 'does-not-exist'],
        pattern: /Unknown Criterion slug/i,
      },
      {
        args: ['task', 'show', 'audio-checks', '--change', 'demo', '--evidence', 'missing-evid'],
        pattern: /Unknown Evidence slug/i,
      },
      {
        args: ['task', 'show', 'audio-checks', 'other-task', '--change', 'demo', '--criterion', 'audio-sync'],
        pattern: /exactly one task selector/i,
      },
    ];

    for (const { args, pattern } of badInvocations) {
      const res = await runCLI([...args, '--json'], { cwd });
      expect(res.exitCode, args.join(' ')).not.toBe(0);
      expect(res.stdout + res.stderr, args.join(' ')).toMatch(pattern);
    }
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(before);
  });

  it('serves task.criterion.script instruction, validates criterion-settlement FSM, and validates the change strictly', async () => {
    const instRes = await runCLI(['instructions', 'task.criterion.script', '--content', '--json'], { cwd: REPO_ROOT });
    expect(instRes.exitCode, instRes.stdout + instRes.stderr).toBe(0);
    const instPayload = JSON.parse(instRes.stdout) as { key: string; content: string };
    expect(instPayload.key).toBe('task.criterion.script');
    expect(instPayload.content).toContain('<change>/Scripts/<path>');
    expect(instPayload.content).toContain('execution_error');
    expect(instPayload.content).toContain('verdict');

    const fsmRes = await runCLI(['fsm', 'show', 'criterion-settlement', '--json'], { cwd: REPO_ROOT });
    expect(fsmRes.exitCode, fsmRes.stdout + fsmRes.stderr).toBe(0);
    const fsmPayload = JSON.parse(fsmRes.stdout) as { slug: string; mode: string; lifecycle: string; stateCount: number; transitionCount: number };
    expect(fsmPayload).toMatchObject({
      slug: 'criterion-settlement',
      mode: 'full',
      lifecycle: 'terminating',
      stateCount: 11,
      transitionCount: 24,
    });

    const validateRes = await runCLI(
      ['change', 'validate', 'task-criterion-evidence-contract', '--strict', '--no-cache', '--no-interactive', '--json'],
      { cwd: REPO_ROOT }
    );
    expect(validateRes.exitCode, validateRes.stdout + validateRes.stderr).toBe(0);
    const validatePayload = JSON.parse(validateRes.stdout) as { summary: { totals: { passed: number; failed: number } } };
    expect(validatePayload.summary.totals).toEqual({ items: 1, passed: 1, failed: 0 });

    const criterionHelp = await runCLI(['task', 'criterion', 'add', '--help'], { cwd: REPO_ROOT });
    expect(criterionHelp.exitCode).toBe(0);
    for (const removed of ['--check', '--human', '--parent', '--judgment', '--hybrid']) {
      expect(criterionHelp.stdout).not.toContain(removed);
    }
  });
});
