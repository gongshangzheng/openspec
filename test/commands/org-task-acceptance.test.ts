import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { INDEPENDENT_ACCEPTANCE_REMINDER } from '../../src/commands/task.js';

vi.setConfig({ testTimeout: 60_000 });

let cwd: string;
let changeDir: string;
let tasksFile: string;

function buildSource(
  state: string,
  options: { driver?: string | null; priorPass?: boolean; todoDirective?: string } = {}
): string {
  const criteria = 'Leaf passes';
  const lines = [
    '#+TITLE: Tasks',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    options.todoDirective ?? '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    `* ${state} Acceptance leaf`,
    ':PROPERTIES:',
    ':ID: leaf',
    ':HANDLE: leaf',
    ...(options.driver === null ? [] : [`:DRIVER: ${options.driver ?? 'driver-1'}`]),
    ':END:',
    '** Criteria',
    criteria,
  ];
  if (options.priorPass) {
    lines.push(
      '** Evidences',
      '*** [PASS] 2026-12-20T10:00:00Z Accepted earlier',
      ':PROPERTIES:',
      ':ID: 15151515-1515-4515-8515-151515151515',
      ':SLUG: rec-accepted',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${computeCriteriaSha256(criteria)}`,
      ':RECORDED_AT: 2026-12-20T10:00:00Z',
      ':RECORDER: tester-0',
      ':END:',
      'Accepted by tester-0.'
    );
  }
  return lines.join('\n') + '\n';
}

const args = (rest: string[]) => ['task', ...rest, '--change', 'accept-demo'];

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-acceptance-cli-'));
  changeDir = path.join(cwd, 'tspec', 'changes', 'accept-demo');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
  tasksFile = path.join(changeDir, 'tasks.org');
});

afterEach(async () => {
  await fs.chmod(changeDir, 0o755).catch(() => undefined);
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('tspec task submit/accept/reject CLI', () => {
  it('rejects submit, accept, and reject under a #+TODO declaration without VERIFY', async () => {
    const legacyDirective = '#+TODO: TODO DOING | DONE CANCELLED';
    const verify = buildSource('VERIFY', { todoDirective: legacyDirective });
    await fs.writeFile(tasksFile, verify, 'utf-8');
    const tree = await runCLI(args(['tree', '--json']), { cwd });
    expect(tree.exitCode, tree.stderr + tree.stdout).toBe(0);
    expect(JSON.parse(tree.stdout).nodes[0]).toMatchObject({
      handle: 'leaf',
      shortId: 'leaf',
      state: 'VERIFY',
    });
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(verify);

    const doing = buildSource('DOING', { todoDirective: legacyDirective });
    await fs.writeFile(tasksFile, doing, 'utf-8');
    const submitted = await runCLI(args(['submit', 'id:leaf', '--json']), { cwd });
    expect(submitted.exitCode).toBe(1);
    const submitPayload = JSON.parse(submitted.stdout);
    expect(submitPayload.status[0]).toMatchObject({
      code: 'missing_verify_keyword',
      message: expect.stringContaining('does not declare VERIFY'),
      fix: expect.stringContaining('#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED'),
    });
    expect(submitPayload.status[0].fix).toContain(tasksFile);
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(doing);

    await fs.writeFile(tasksFile, verify, 'utf-8');
    const accepted = await runCLI(args(['accept', 'id:leaf', '--recorder', 'tester-1', '--json']), { cwd });
    expect(accepted.exitCode).toBe(1);
    expect(JSON.parse(accepted.stdout).status[0].code).toBe('missing_verify_keyword');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(verify);

    const rejected = await runCLI(
      args(['reject', 'id:leaf', '--reason', 'missing tests', '--recorder', 'tester-1', '--json']),
      { cwd }
    );
    expect(rejected.exitCode).toBe(1);
    expect(JSON.parse(rejected.stdout).status[0].code).toBe('missing_verify_keyword');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(verify);
  });

  it('rejects when VERIFY appears only after the separator or #+TODO is missing', async () => {
    const verifyAfterSeparator = buildSource('VERIFY', {
      todoDirective: '#+TODO: TODO DOING | DONE VERIFY CANCELLED ABORTED',
    });
    await fs.writeFile(tasksFile, verifyAfterSeparator, 'utf-8');
    const accepted = await runCLI(args(['accept', 'id:leaf', '--recorder', 'tester-1', '--json']), { cwd });
    expect(accepted.exitCode).toBe(1);
    expect(JSON.parse(accepted.stdout).status[0].code).toBe('missing_verify_keyword');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(verifyAfterSeparator);

    const noDirective = buildSource('VERIFY').replace('#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED\n', '');
    await fs.writeFile(tasksFile, noDirective, 'utf-8');
    const submitted = await runCLI(args(['submit', 'id:leaf', '--json']), { cwd });
    expect(submitted.exitCode).toBe(1);
    const submitPayload = JSON.parse(submitted.stdout);
    expect(submitPayload.status[0]).toMatchObject({
      code: 'missing_verify_keyword',
      message: expect.stringContaining('Missing #+TODO declaration'),
      fix: expect.stringContaining('#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED'),
    });
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(noDirective);
    const rejected = await runCLI(
      args(['reject', 'id:leaf', '--reason', 'missing tests', '--recorder', 'tester-1', '--json']),
      { cwd }
    );
    expect(rejected.exitCode).toBe(1);
    expect(JSON.parse(rejected.stdout).status[0].code).toBe('missing_verify_keyword');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(noDirective);
  });

  it('submits a DOING leaf to VERIFY and prints the independent acceptance reminder', async () => {
    await fs.writeFile(tasksFile, buildSource('DOING'), 'utf-8');
    const res = await runCLI(args(['submit', 'id:leaf', '--json']), { cwd });
    expect(res.exitCode, res.stderr + res.stdout).toBe(0);
    const payload = JSON.parse(res.stdout);
    expect(payload.details).toMatchObject({ state: 'VERIFY', driver: 'driver-1' });
    expect(payload.reminder).toBe(INDEPENDENT_ACCEPTANCE_REMINDER);
    expect(payload.reminder).toContain(':DRIVER:');
    expect(payload.reminder).toContain('tspec task accept --recorder');
    expect(payload.reminder).toContain('torcho-core enforces this at runtime');
    const content = await fs.readFile(tasksFile, 'utf-8');
    expect(content).toContain('* VERIFY Acceptance leaf');
    expect(content).not.toContain(':RESULT:');

    const textCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-acceptance-text-'));
    try {
      const dir = path.join(textCwd, 'tspec', 'changes', 'accept-demo');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, '.tspec.yaml'), 'schema: spec-driven-org\n');
      await fs.writeFile(path.join(dir, 'tasks.org'), buildSource('DOING'), 'utf-8');
      const text = await runCLI(args(['submit', 'id:leaf']), { cwd: textCwd });
      expect(text.exitCode, text.stderr + text.stdout).toBe(0);
      expect(text.stdout.trimEnd().split('\n').at(-1)).toBe(INDEPENDENT_ACCEPTANCE_REMINDER);
    } finally {
      await fs.rm(textCwd, { recursive: true, force: true });
    }
  });

  it('accepts a VERIFY leaf with an independent recorder in one write', async () => {
    await fs.writeFile(tasksFile, buildSource('VERIFY'), 'utf-8');
    const res = await runCLI(args(['accept', 'id:leaf', '--recorder', 'tester-1', '--json']), { cwd });
    expect(res.exitCode, res.stderr + res.stdout).toBe(0);
    const payload = JSON.parse(res.stdout);
    expect(payload.details).toMatchObject({ state: 'DONE', recorder: 'tester-1' });
    const content = await fs.readFile(tasksFile, 'utf-8');
    expect(content).toContain('* DONE Acceptance leaf');
    expect(content).toContain(':RESULT: pass');
    expect(content).toContain(':RECORDER: tester-1');
    expect(content).toContain(`:CRITERIA_SHA256: ${computeCriteriaSha256('Leaf passes')}`);
  });

  it('rejects accept from DOING with the reminder and rejects self-verification without writing', async () => {
    await fs.writeFile(tasksFile, buildSource('DOING'), 'utf-8');
    const doing = await runCLI(args(['accept', 'id:leaf', '--recorder', 'tester-1']), { cwd });
    expect(doing.exitCode).toBe(1);
    const output = doing.stderr + doing.stdout;
    expect(output).toContain('only a VERIFY task can be accepted');
    expect(output).toContain(INDEPENDENT_ACCEPTANCE_REMINDER);
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(buildSource('DOING'));

    const verify = buildSource('VERIFY');
    await fs.writeFile(tasksFile, verify, 'utf-8');
    const self = await runCLI(args(['accept', 'id:leaf', '--recorder', 'driver-1', '--json']), { cwd });
    expect(self.exitCode).toBe(1);
    expect(JSON.parse(self.stdout).status[0].code).toBe('recorder_matches_driver');
    const missingRecorder = await runCLI(args(['accept', 'id:leaf', '--json']), { cwd });
    expect(missingRecorder.exitCode).toBe(1);
    expect(JSON.parse(missingRecorder.stdout).status[0].code).toBe('missing_recorder');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(verify);
  });

  it('rejects a VERIFY leaf back to DOING with fail evidence and rejects missing reason or recorder', async () => {
    const verifyWithPass = buildSource('VERIFY', { priorPass: true });
    await fs.writeFile(tasksFile, verifyWithPass, 'utf-8');
    const missingReason = await runCLI(
      args(['reject', 'id:leaf', '--recorder', 'tester-1', '--json']),
      { cwd }
    );
    expect(missingReason.exitCode).toBe(1);
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(verifyWithPass);

    const missingRecorder = await runCLI(
      args(['reject', 'id:leaf', '--reason', 'missing tests', '--json']),
      { cwd }
    );
    expect(missingRecorder.exitCode).toBe(1);
    expect(JSON.parse(missingRecorder.stdout).status[0].code).toBe('missing_recorder');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(verifyWithPass);

    const rejected = await runCLI(
      args(['reject', 'id:leaf', '--reason', 'missing regression test', '--recorder', 'tester-1', '--json']),
      { cwd }
    );
    expect(rejected.exitCode, rejected.stderr + rejected.stdout).toBe(0);
    const payload = JSON.parse(rejected.stdout);
    expect(payload.details).toMatchObject({
      state: 'DOING',
      recorder: 'tester-1',
      reason: 'missing regression test',
    });
    const content = await fs.readFile(tasksFile, 'utf-8');
    expect(content).toContain('* DOING Acceptance leaf');
    expect(content).toContain(':RESULT: fail');
    expect(content).toContain(':RECORDER: tester-1');
    expect(content).toContain('missing regression test');
  });

  it('omits task done from task help and rejects missing driver on submit', async () => {
    const doing = buildSource('DOING');
    await fs.writeFile(tasksFile, doing, 'utf-8');

    const help = await runCLI(['task', '--help'], { cwd });
    expect(help.exitCode, help.stderr + help.stdout).toBe(0);
    expect(help.stdout).not.toMatch(/^ {2}done(?:\s|$)/m);

    const done = await runCLI(args(['done', 'id:leaf', '--json']), { cwd });
    expect(done.exitCode).toBe(1);
    expect(done.stdout).toContain('unknown command');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(doing);

    const noDriver = buildSource('DOING', { driver: null });
    await fs.writeFile(tasksFile, noDriver, 'utf-8');
    const submitted = await runCLI(args(['submit', 'id:leaf', '--json']), { cwd });
    expect(submitted.exitCode).toBe(1);
    expect(JSON.parse(submitted.stdout).status[0].code).toBe('missing_driver');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(noDriver);
  });

  it('rejects --attempt, emits reminder in JSON on early accept, and rejects early task reject without modifying bytes', async () => {
    const doing = buildSource('DOING');
    await fs.writeFile(tasksFile, doing, 'utf-8');

    const earlyAcceptJson = await runCLI(args(['accept', 'id:leaf', '--recorder', 'tester-1', '--json']), { cwd });
    expect(earlyAcceptJson.exitCode).toBe(1);
    const earlyPayload = JSON.parse(earlyAcceptJson.stdout);
    expect(earlyPayload.status[0].code).toBe('task_not_verify');
    expect(earlyPayload.status[0].message).toContain(INDEPENDENT_ACCEPTANCE_REMINDER);
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(doing);

    const earlyRejectJson = await runCLI(
      args(['reject', 'id:leaf', '--reason', 'not submitted', '--recorder', 'tester-1', '--json']),
      { cwd }
    );
    expect(earlyRejectJson.exitCode).toBe(1);
    expect(JSON.parse(earlyRejectJson.stdout).status[0].code).toBe('task_not_verify');
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(doing);

    const verify = buildSource('VERIFY');
    await fs.writeFile(tasksFile, verify, 'utf-8');
    for (const argv of [
      args(['accept', 'id:leaf', '--recorder', 'tester-1', '--attempt', '1', '--json']),
      args(['reject', 'id:leaf', '--reason', 'nope', '--recorder', 'tester-1', '--attempt', '1', '--json']),
    ]) {
      const res = await runCLI(argv, { cwd });
      expect(res.exitCode, res.stdout + res.stderr).toBe(1);
      expect(JSON.parse(res.stdout).status[0].code).toBe('unknown_option');
      expect(await fs.readFile(tasksFile, 'utf-8')).toBe(verify);
    }
  });
});
