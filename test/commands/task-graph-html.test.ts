import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { runCLI } from '../helpers/run-cli.js';

describe('task graph HTML CLI', () => {
  let cwd: string;
  let sourcePath: string;
  const flags = ['--change', 'html-demo'];

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-html-')));
    const changeDir = path.join(cwd, 'openspec', 'changes', 'html-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    sourcePath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(sourcePath, [
      '#+OPENSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO HTML Task', ':PROPERTIES:', ':ID: html-task', ':END:',
      '** Acceptance Criteria', '- visible criteria',
      '** Evidence', '*** [PASS] 2026-12-03T00:00:00.000Z Verified', ':PROPERTIES:', ':RESULT: pass', `:CRITERIA_SHA256: ${computeCriteriaSha256('- visible criteria')}`, ':RECORDED_AT: 2026-12-03T00:00:00.000Z', ':END:', 'SECRET-EVIDENCE-BODY',
      '',
    ].join('\n'));
  });

  afterEach(async () => fs.rm(cwd, { recursive: true, force: true }));

  it('emits self-contained HTML, summarizes on stderr, supports output and optional evidence bodies', async () => {
    const result = await runCLI(['task', 'graph', ...flags, '--format', 'html'], { cwd });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain('<!DOCTYPE html>');
    expect(result.stdout).not.toContain('SECRET-EVIDENCE-BODY');
    expect(result.stdout).not.toContain('mode: wave-demo');
    expect(result.stderr).toMatch(/mode: replay.*leaves: 1.*timestamps: 1 parsed, 0 unparsed.*waves:.*nodes: 1.*loop:/);

    const withBody = await runCLI(['task', 'graph', ...flags, '--format', 'html', '--include-evidence-body'], { cwd });
    expect(withBody.exitCode, withBody.stderr).toBe(0);
    expect(withBody.stdout).toContain('SECRET-EVIDENCE-BODY');

    const output = path.join(cwd, 'nested', 'graph.html');
    const written = await runCLI(['task', 'graph', ...flags, '--format', 'html', '--output', path.join('nested', 'graph.html')], { cwd });
    expect(written.exitCode, written.stderr).toBe(0);
    expect(written.stdout).toBe('');
    expect(written.stderr).toContain(`wrote ${output} (`);
    expect(written.stderr).toContain('bytes)');
    expect(await fs.readFile(output, 'utf8')).toContain('<!DOCTYPE html>');
  });

  it('supports depth for HTML and rejects JSON and evidence bodies for other formats', async () => {
    const depth = await runCLI(['task', 'graph', ...flags, '--format', 'html', '--depth', '1'], { cwd });
    expect(depth.exitCode, depth.stderr).toBe(0);

    const json = await runCLI(['task', 'graph', ...flags, '--format', 'html', '--json'], { cwd });
    expect(json.exitCode).not.toBe(0);
    expect(json.stderr + json.stdout).toContain('--json');

    for (const format of ['text', 'mermaid', 'svg']) {
      const rejected = await runCLI(['task', 'graph', ...flags, '--format', format, '--include-evidence-body'], { cwd });
      expect(rejected.exitCode).not.toBe(0);
      expect(rejected.stderr).toContain('--include-evidence-body is only supported');
    }
  });
});
