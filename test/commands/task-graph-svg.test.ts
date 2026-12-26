import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

describe('task graph SVG CLI', () => {
  let cwd: string;
  let sourcePath: string;
  const flags = ['--change', 'svg-demo'];

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-svg-')));
    const changeDir = path.join(cwd, 'openspec', 'changes', 'svg-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    sourcePath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(sourcePath, [
      '#+OPENSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Parent', ':PROPERTIES:', ':ID: p', ':END:',
      '** TODO First Leaf', ':PROPERTIES:', ':ID: first', ':END:',
      '** TODO Second Leaf', ':PROPERTIES:', ':ID: second', ':END:',
      '',
    ].join('\n'));
  });

  afterEach(async () => fs.rm(cwd, { recursive: true, force: true }));

  it('renders SVG with a stderr summary and writes atomically to a resolved output path', async () => {
    const result = await runCLI(['task', 'graph', ...flags, '--format', 'svg'], { cwd });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain('<svg');
    expect(result.stdout).not.toContain('mode:');
    expect(result.stderr).toMatch(/mode: wave-demo.*leaves: 2.*timestamps: 0 parsed, 0 unparsed.*waves:.*nodes: 3.*loop:/);

    const output = path.join(cwd, 'graphs', 'result.svg');
    const written = await runCLI(['task', 'graph', ...flags, '--format', 'svg', '--output', path.join('graphs', 'result.svg')], { cwd });
    expect(written.exitCode, written.stderr).toBe(0);
    expect(written.stdout).toBe('');
    expect(written.stderr).toContain(`wrote ${output} (`);
    expect(written.stderr).toContain('bytes)');
    expect(await fs.readFile(output, 'utf8')).toContain('<svg');
  });

  it('allows depth for SVG, rejects JSON and invalid node limits, and rejects output for text or Mermaid without writing', async () => {
    const depth = await runCLI(['task', 'graph', ...flags, '--format', 'svg', '--depth', '1'], { cwd });
    expect(depth.exitCode, depth.stderr).toBe(0);
    expect(depth.stdout).toContain('hidden');

    for (const format of ['svg']) {
      const json = await runCLI(['task', 'graph', ...flags, '--format', format, '--json'], { cwd });
      expect(json.exitCode).not.toBe(0);
      expect(json.stderr + json.stdout).toContain('--json');
    }
    for (const limit of ['0', '5001', '1.5', 'wat']) {
      const invalid = await runCLI(['task', 'graph', ...flags, '--format', 'svg', '--max-nodes', limit], { cwd });
      expect(invalid.exitCode).not.toBe(0);
      expect(invalid.stderr).toContain('1 to 5000');
    }
    const exceeded = await runCLI(['task', 'graph', ...flags, '--format', 'svg', '--max-nodes', '2'], { cwd });
    expect(exceeded.exitCode).not.toBe(0);
    expect(exceeded.stderr).toContain('3 visible nodes');
    expect(exceeded.stdout).toBe('');

    for (const format of ['text', 'mermaid']) {
      const outputPath = path.join(cwd, `${format}.out`);
      const rejected = await runCLI(['task', 'graph', ...flags, '--format', format, '--output', outputPath], { cwd });
      expect(rejected.exitCode).not.toBe(0);
      expect(rejected.stderr).toContain('--output is only supported');
      await expect(fs.access(outputPath)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    const textDepth = await runCLI(['task', 'graph', ...flags, '--depth', '1'], { cwd });
    expect(textDepth.exitCode).not.toBe(0);
    expect(textDepth.stderr).toContain('--depth is only supported');
  });
});
