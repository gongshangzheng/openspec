import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 60_000 });

const INITIAL_TASKS = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  '',
  '* DOING Submit payload task',
  ':PROPERTIES:',
  ':ID: task-submit-cli-1',
  ':HANDLE: submit-payload-task',
  ':DRIVER: orca',
  ':END:',
  'Task body.',
  '** Criteria',
  '*** Check payload handling',
  ':PROPERTIES:',
  ':ID: 11111111-1111-4111-8111-111111111111',
  ':SLUG: check-payload-handling',
  ':VERIFIER: intelligence',
  ':END:',
  'Handles optional submit payload.',
  '',
].join('\n');

describe('tspec task submit --input and --input-file validation', () => {
  let cwd: string;
  let changeDir: string;
  let sourcePath: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-submit-input-cli-'));
    changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000098',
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

  it('rejects conflicting --input and --input-file, missing files, and invalid payloads without modifying tasks.org', async () => {
    const validFile = path.join(cwd, 'payload.json');
    await fs.writeFile(validFile, JSON.stringify({ report: { body: 'Report ok.' } }), 'utf-8');

    const conflict = await runCLI(
      ['task', 'submit', 'id:task-submit-cli-1', '--change', 'demo', '--input', '{}', '--input-file', validFile, '--json'],
      { cwd }
    );
    expect(conflict.exitCode).toBe(1);
    expect(conflict.stdout + conflict.stderr).toContain('submit_input_conflict');
    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(INITIAL_TASKS);

    for (const args of [
      ['--input-file', path.join(cwd, 'missing.json')],
      ['--input', '[]'],
      ['--input', '{"input":{"override":true}}'],
      ['--input', '{"recorder":"orca"}'],
      ['--input', '{"report":{"body":"a"},"report":{"body":"b"}}'],
    ]) {
      const res = await runCLI(
        ['task', 'submit', 'id:task-submit-cli-1', '--change', 'demo', ...args, '--json'],
        { cwd }
      );
      expect(res.exitCode, args.join(' ')).toBe(1);
      expect(await fs.readFile(sourcePath, 'utf-8')).toBe(INITIAL_TASKS);
    }
  });

  it('accepts valid inline --input and valid --input-file and transitions DOING -> VERIFY', async () => {
    const inlineRes = await runCLI(
      [
        'task',
        'submit',
        'id:task-submit-cli-1',
        '--change',
        'demo',
        '--input',
        '{"report":{"body":"See [[file:reports/run.org]]."},"verifier":{"to":"verifier-1"}}',
        '--json',
      ],
      { cwd }
    );
    expect(inlineRes.exitCode, inlineRes.stdout + inlineRes.stderr).toBe(0);
    expect(await fs.readFile(sourcePath, 'utf-8')).toContain('* VERIFY Submit payload task');

    await fs.writeFile(sourcePath, INITIAL_TASKS, 'utf-8');
    const filePath = path.join(cwd, 'submit-payload.json');
    await fs.writeFile(
      filePath,
      JSON.stringify({ verifier: { create: true } }),
      'utf-8'
    );
    const fileRes = await runCLI(
      [
        'task',
        'submit',
        'id:task-submit-cli-1',
        '--change',
        'demo',
        '--input-file',
        filePath,
        '--json',
      ],
      { cwd }
    );
    expect(fileRes.exitCode, fileRes.stdout + fileRes.stderr).toBe(0);
    expect(await fs.readFile(sourcePath, 'utf-8')).toContain('* VERIFY Submit payload task');
  });
});
