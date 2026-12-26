import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

const initialSource = [
  '#+TITLE: Tasks',
  '#+STARTUP: num',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING | DONE CANCELLED',
  '',
  '* TODO Build',
  ':PROPERTIES:',
  ':ID: build',
  ':HANDLE: build',
  ':END:',
  '** TODO Core work',
  ':PROPERTIES:',
  ':ID: core',
  ':HANDLE: core',
  ':END:',
  'Core work',
  '*** Criteria',
  'Core passes',
  '',
].join('\n');

describe('JSON failure contract', () => {
  let cwd: string;
  let changeDir: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-json-error-contract-'));
    changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(path.join(changeDir, 'specs', 'auth'), { recursive: true });
    await fs.writeFile(path.join(cwd, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), initialSource);
    await fs.writeFile(
      path.join(changeDir, 'specs', 'auth', 'spec.org'),
      '* ADDED Requirements\n** Requirement: Broken\nSystem SHALL validate it.\n~~marked~~ text.\n'
    );
    await fs.mkdir(path.join(changeDir, 'fsms'), { recursive: true });
    await fs.writeFile(
      path.join(changeDir, 'fsms', 'cycle.mmd'),
      [
        '%% tspec-fsm: mode=full slug=cycle lifecycle=terminating',
        'stateDiagram-v2',
        '    state "Loop" as Loop',
        '    Loop --> Loop : repeat',
        '',
      ].join('\n')
    );
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('emits exactly one JSON document with stable codes and fixes for parse failures', async () => {
    const cases = [
      { args: ['unknown', '--help', '--json'], code: 'unknown_command' },
      { args: ['change', 'list', '--nope', '--json'], code: 'unknown_option' },
      { args: ['task', 'show', '--json'], code: 'missing_argument' },
      { args: ['task', 'start', 'id:build', '--change', 'demo', '--json'], code: 'parent_task_not_startable' },
    ] as const;

    for (const { args, code } of cases) {
      const result = await runCLI([...args], { cwd });
      expect(result.exitCode, `${args.join(' ')}: ${result.stderr}`).toBe(1);
      expect(result.stderr, args.join(' ')).toBe('');
      const payload = JSON.parse(result.stdout) as {
        status?: Array<{ code?: string; fix?: string; message?: string }>;
      };
      expect(payload.status?.[0]?.code, result.stdout).toBe(code);
      expect(payload.status?.[0]?.fix, result.stdout).toBeTruthy();
    }
  }, 120_000);

  it('separates one-line validation triage from findings and JSON details', async () => {
    const normal = await runCLI(['change', 'validate', 'demo', '--strict'], { cwd });
    expect(normal.exitCode).toBe(1);
    expect(normal.stderr).toContain('Change \'demo\' has issues');
    expect(normal.stderr).toContain('Fix: run change validation with --report findings');
    expect(normal.stderr).not.toContain('Next steps:');

    const findingsText = await runCLI(['change', 'validate', 'demo', '--strict', '--report', 'findings'], { cwd });
    expect(findingsText.exitCode).toBe(1);
    expect(findingsText.stderr).toContain('[ERROR] auth/spec.org:2:');

    const findingsJson = await runCLI(
      ['change', 'validate', 'demo', '--strict', '--report', 'findings', '--json'],
      { cwd }
    );
    expect(findingsJson.exitCode).toBe(1);
    const payload = JSON.parse(findingsJson.stdout) as {
      report: { kind: string; returnedItems: number };
      itemFindings: Array<{ id: string; issues: Array<{ path: string; line?: number }> }>;
    };
    expect(payload.report.kind).toBe('validation-findings');
    expect(payload.itemFindings[0]?.id).toBe('demo');
    expect(payload.itemFindings[0]?.issues.length).toBeGreaterThan(1);
    expect(payload.itemFindings[0]?.issues.every((issue) => typeof issue.path === 'string')).toBe(true);
  }, 60_000);
});
