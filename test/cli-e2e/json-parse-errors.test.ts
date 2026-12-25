import { describe, expect, it } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';

interface ParseErrorCase {
  name: string;
  args: string[];
  code: string;
}

const CASES: ParseErrorCase[] = [
  { name: 'unknown command', args: ['bogus', '--json'], code: 'unknown_command' },
  {
    name: 'removed command with help',
    args: ['new', '--help', '--json'],
    code: 'unknown_command',
  },
  { name: 'unknown option', args: ['change', 'list', '--nope', '--json'], code: 'unknown_option' },
  { name: 'missing required option', args: ['task', 'show', '--json'], code: 'missing_argument' },
  {
    name: 'invalid option value',
    args: ['task', 'split', '--mode', 'bogus', '--json'],
    code: 'invalid_argument',
  },
  {
    name: 'excess positional argument',
    args: ['task', 'create', '--change', 'x', '--title', 't', 'extra', '--id', '1', '--json'],
    code: 'unexpected_argument',
  },
  { name: 'invalid cwd', args: ['change', 'list', '-C', '/no/such/openspec-dir', '--json'], code: 'invalid_cwd' },
];

describe('--json parse errors leave one JSON document on stdout', () => {
  it('reports every parse-time failure as one structured status document', async () => {
    for (const entry of CASES) {
      const result = await runCLI(entry.args);
      expect(result.exitCode, `${entry.name} exit: ${result.stderr}`).toBe(1);
      expect(result.stderr, `${entry.name} stderr`).toBe('');
      const payload = JSON.parse(result.stdout) as {
        status?: Array<{ severity?: string; code?: string; message?: string }>;
      };
      expect(Array.isArray(payload.status), `${entry.name} status array`).toBe(true);
      expect(payload.status?.[0]?.severity, `${entry.name} severity`).toBe('error');
      expect(payload.status?.[0]?.code, `${entry.name} code`).toBe(entry.code);
      expect(payload.status?.[0]?.message, `${entry.name} message`).toBeTruthy();
    }
  }, 120_000);

  it('keeps the human error path on stderr without --json', async () => {
    const result = await runCLI(['change', 'list', '--nope']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain("unknown option '--nope'");
  }, 60_000);
});
