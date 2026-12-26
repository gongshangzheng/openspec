import { expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

it('reads an explicitly named task through the real CLI', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-handle-'));
  try {
    const dir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(dir, 'tasks.org'), [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '* TODO Check audio', ':PROPERTIES:', ':ID: 12345678-aaaa-4000-8000-000000000001', ':HANDLE: check-audio', ':END:',
      '* TODO Check video', ':PROPERTIES:', ':ID: 12345678-bbbb-4000-8000-000000000002', ':HANDLE: check-video', ':END:',
      '* TODO Unmigrated', ':PROPERTIES:', ':ID: 87654321-aaaa-4000-8000-000000000003', ':END:', '',
    ].join('\n'));
    for (const selector of ['check-audio', '12345678-a', 'id:12345678-a', 'id:12345678-aaaa-4000-8000-000000000001']) {
      const result = await runCLI(['task', 'show', selector, '--change', 'demo', '--json'], { cwd });
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      expect(JSON.parse(result.stdout).task).toMatchObject({ title: 'Check audio', handle: 'check-audio', shortId: '12345678-a' });
      expect(result.stdout).not.toContain('12345678-aaaa-4000-8000-000000000001');
    }
    const ambiguous = await runCLI(['task', 'show', '12345678', '--change', 'demo', '--json'], { cwd });
    expect(ambiguous.exitCode).not.toBe(0);
    expect(ambiguous.stdout + ambiguous.stderr).toContain('check-audio (12345678-a), check-video (12345678-b)');
    const missing = await runCLI(['task', 'show', '87654321', '--change', 'demo', '--json'], { cwd });
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stdout + missing.stderr).toMatch(/87654321.*:HANDLE:.*migrate/i);
    expect((await fs.readdir(dir)).sort()).toEqual(['.openspec.yaml', 'tasks.org']);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
