import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ORG_TASK_EVIDENCE_REPORT_MAX_CHARS } from '../../src/core/org-task-evidence.js';
import { taskEvidenceCommand } from '../../src/commands/task.js';

// The `--report-file` flag is registered on the CLI by a later leaf; these cases
// drive the command handler directly so the body-source contract is asserted now.
vi.setConfig({ testTimeout: 60_000 });

let cwd: string;
let changeDir: string;
let sourcePath: string;
let reportDir: string;
let previousCwd: string;

const source = [
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
  '* TODO Report Target',
  ':PROPERTIES:',
  ':ID: report-target',
  ':END:',
  '** Criteria',
  'Report criterion',
  '** Evidences',
  '',
].join('\n');

beforeEach(async () => {
  previousCwd = process.cwd();
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-task-evidence-report-'));
  changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
  reportDir = path.join(cwd, 'reports');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.mkdir(reportDir, { recursive: true });
  await fs.writeFile(
    path.join(changeDir, '.tspec.yaml'),
    'schema: spec-driven-org\ntask_model: workflow-v1\n'
  );
  sourcePath = path.join(changeDir, 'tasks.org');
  await fs.writeFile(sourcePath, source);
  process.chdir(cwd);
});

afterEach(async () => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  process.chdir(previousCwd);
  await fs.rm(cwd, { recursive: true, force: true });
});

function writeReport(name: string): string {
  return path.join(reportDir, name);
}

async function record(options: {
  body?: string;
  reportFile?: string;
  result?: string;
  summary?: string;
}): Promise<string> {
  const lines: string[] = [];
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.join(' '));
  });
  try {
    await taskEvidenceCommand('id:report-target', {
      change: 'demo',
      result: options.result ?? 'pass',
      ...(options.body !== undefined ? { body: options.body } : {}),
      ...(options.reportFile !== undefined ? { reportFile: options.reportFile } : {}),
      ...(options.summary !== undefined ? { summary: options.summary } : {}),
    });
  } finally {
    logSpy.mockRestore();
  }
  return lines.join('\n');
}

describe('tspec task evidence --report-file', () => {
  it('writes a short report verbatim with no Report reference line', async () => {
    const content = 'All acceptance checks passed.\n';
    const reportPath = path.join(reportDir, 'short.txt');
    await fs.writeFile(reportPath, content);

    await record({ reportFile: reportPath, summary: 'Short report' });

    const written = await fs.readFile(sourcePath, 'utf8');
    expect(written).toContain('[PASS]');
    expect(written).toContain('All acceptance checks passed.');
    expect(written).not.toContain('Report:');
  });

  it('truncates a long report and appends the absolute-path reference line', async () => {
    const reportPath = path.join(reportDir, 'long.txt');
    const content = 'a'.repeat(3000);
    await fs.writeFile(reportPath, content);

    await record({ reportFile: reportPath, summary: 'Long report' });

    const written = await fs.readFile(sourcePath, 'utf8');
    const absolutePath = path.resolve(reportPath);
    expect(absolutePath).toBe(path.join(reportDir, 'long.txt'));
    expect(written).toContain(
      `${'a'.repeat(ORG_TASK_EVIDENCE_REPORT_MAX_CHARS)}\nReport: ${absolutePath} (3000 bytes, 1 lines)`
    );
    expect(written).not.toContain('a'.repeat(ORG_TASK_EVIDENCE_REPORT_MAX_CHARS + 1));
  });

  it('refuses a missing report file without touching the task file', async () => {
    const before = await fs.readFile(sourcePath);
    const missing = path.join(reportDir, 'missing.txt');

    await expect(record({ reportFile: missing })).rejects.toMatchObject({
      diagnostic: { code: 'report_file_missing' },
    });
    expect(await fs.readFile(sourcePath)).toEqual(before);
  });

  it('refuses an empty report file without touching the task file', async () => {
    const before = await fs.readFile(sourcePath);
    const empty = path.join(reportDir, 'empty.txt');
    await fs.writeFile(empty, '');

    await expect(record({ reportFile: empty })).rejects.toMatchObject({
      diagnostic: { code: 'report_file_empty' },
    });
    expect(await fs.readFile(sourcePath)).toEqual(before);
  });

  it('refuses an unreadable report path without touching the task file', async () => {
    const before = await fs.readFile(sourcePath);

    await expect(record({ reportFile: reportDir })).rejects.toMatchObject({
      diagnostic: { code: 'report_file_unreadable' },
    });
    expect(await fs.readFile(sourcePath)).toEqual(before);
  });

  it('rejects passing both body sources, or neither, before writing', async () => {
    const before = await fs.readFile(sourcePath);
    const reportPath = path.join(reportDir, 'both.txt');
    await fs.writeFile(reportPath, 'body text');

    await expect(record({ body: 'inline', reportFile: reportPath })).rejects.toMatchObject({
      diagnostic: {
        code: 'evidence_body_source_conflict',
        message: expect.stringContaining('exactly one body source'),
      },
    });
    await expect(record({})).rejects.toMatchObject({
      diagnostic: {
        code: 'evidence_body_source_missing',
        message: expect.stringContaining('requires a body source'),
      },
    });
    expect(await fs.readFile(sourcePath)).toEqual(before);
  });

  it('keeps the inline --body path working unchanged', async () => {
    await record({ body: 'Inline verification body', summary: 'Inline summary' });

    const written = await fs.readFile(sourcePath, 'utf8');
    expect(written).toContain('[PASS]');
    expect(written).toContain('Inline verification body');
    expect(written).not.toContain('Report:');
  });
});
