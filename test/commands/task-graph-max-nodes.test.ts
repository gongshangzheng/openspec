import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

const CHANGE_FLAGS = ['--change', 'limit-demo'];

describe('task graph --max-nodes applies to every output format', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-max-nodes-')));
    const changeDir = path.join(cwd, 'openspec', 'changes', 'limit-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), [
      '#+OPENSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Parent', ':PROPERTIES:', ':ID: p', ':END:',
      '** TODO First Leaf', ':PROPERTIES:', ':ID: first', ':END:',
      '** TODO Second Leaf', ':PROPERTIES:', ':ID: second', ':END:',
      '',
    ].join('\n'));
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('rejects over-limit graphs in text, mermaid, svg, html, and json without writing output', async () => {
    const formats: Array<{ name: string; flags: string[]; json?: boolean }> = [
      { name: 'text', flags: ['--format', 'text'] },
      { name: 'mermaid', flags: ['--format', 'mermaid'] },
      { name: 'svg', flags: ['--format', 'svg'] },
      { name: 'html', flags: ['--format', 'html'] },
      { name: 'json', flags: ['--json'], json: true },
    ];

    for (const format of formats) {
      const outputPath = path.join(cwd, `${format.name}.out`);
      const withOutput = format.name === 'svg' || format.name === 'html' ? ['--output', outputPath] : [];
      const result = await runCLI(
        ['task', 'graph', ...CHANGE_FLAGS, ...format.flags, ...withOutput, '--max-nodes', '2'],
        { cwd }
      );
      expect(result.exitCode, `${format.name} exit: ${result.stderr}${result.stdout}`).toBe(1);
      if (format.json) {
        expect(result.stderr, `${format.name} stderr`).toBe('');
        const payload = JSON.parse(result.stdout) as { status?: Array<{ message?: string }> };
        expect(payload.status?.[0]?.message).toContain('Cannot render 3 visible nodes; the limit is 2.');
      } else {
        expect(result.stdout, `${format.name} stdout`).toBe('');
        expect(result.stderr).toContain('Cannot render 3 visible nodes; the limit is 2.');
        expect(result.stderr).toContain('Refusing to truncate silently');
      }
      if (withOutput.length > 0) {
        await expect(fs.access(outputPath), `${format.name} output must not be written`).rejects.toMatchObject({ code: 'ENOENT' });
      }
    }
  }, 60_000);

  it('accepts each format when the visible count equals the limit', async () => {
    for (const flags of [['--format', 'text'], ['--format', 'mermaid'], ['--format', 'svg'], ['--format', 'html'], ['--json']]) {
      const result = await runCLI(['task', 'graph', ...CHANGE_FLAGS, ...flags, '--max-nodes', '3'], { cwd });
      expect(result.exitCode, `${flags.join(' ')} exit: ${result.stderr}`).toBe(0);
    }
  }, 60_000);
});
