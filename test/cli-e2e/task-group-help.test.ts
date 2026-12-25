import { expect, it, vi } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 30000 });

const LEAF_HINT = 'Run "tspec task <command> --help" for arguments, options, and exit semantics.';

function commandNames(help: string): string[] {
  return help
    .split('\n')
    .filter((line) => /^ {2}[a-z][a-z0-9-]*$/.test(line))
    .map((line) => line.trim());
}

it('lists only registered business subcommand names plus one leaf hint', async () => {
  const help = await runCLI(['task', '--help']);
  expect(help.exitCode, help.stdout + help.stderr).toBe(0);
  const names = commandNames(help.stdout);

  expect(names.length).toBeGreaterThan(10);
  expect(names).not.toContain('help');
  expect(new Set(names).size).toBe(names.length);
  for (const name of names) {
    expect(name).toMatch(/^[a-z][a-z0-9-]*$/);
  }
  for (const name of ['next', 'tree', 'show', 'create', 'split', 'gate']) {
    expect(names).toContain(name);
  }

  const listed = help.stdout.slice(help.stdout.indexOf('Commands:'), help.stdout.indexOf(LEAF_HINT));
  expect(listed).not.toContain('[options]');
  expect(listed).not.toContain('<');
  expect(listed).not.toContain('--');
  expect(help.stdout).not.toContain('--change');
  expect(help.stdout).not.toContain('List startable leaf tasks by visible Active Change');
  expect(help.stdout.trimEnd().endsWith(LEAF_HINT)).toBe(true);

  for (const name of names) {
    const leaf = await runCLI(['task', name, '--help']);
    expect(leaf.exitCode, `${name}: ${leaf.stdout}${leaf.stderr}`).toBe(0);
  }
});

it('keeps implicit help routing and nested gate help complete', async () => {
  const routed = await runCLI(['task', 'help', 'next']);
  expect(routed.exitCode, routed.stdout + routed.stderr).toBe(0);
  expect(routed.stdout).toContain('List startable leaf tasks by visible Active Change');
  expect(routed.stdout).toContain('--start');

  const gate = await runCLI(['task', 'gate', '--help']);
  expect(gate.exitCode, gate.stdout + gate.stderr).toBe(0);
  expect(gate.stdout).toContain('Run and release workflow-v1 gate checks');
  expect(gate.stdout).toContain('Run a gate task');
  expect(gate.stdout).toContain('Record manual pass stage evidence');
  expect(gate.stdout).toMatch(/^ {2}check/m);
  expect(gate.stdout).toMatch(/^ {2}release/m);
});

it.each([
  ['next', 'List startable leaf tasks by visible Active Change', '--change <slug,...>', ['--start', '--runnable', '--role']],
  ['split', 'Split a task into children or sibling replacements', '--change <id>', ['--preview-hash']],
  ['create', 'Create a new Org task', '--change <id>', ['--title', '--preview-hash']],
] as const)('keeps %s leaf help complete', async (name, description, changeFlag, options) => {
  const leaf = await runCLI(['task', name, '--help']);
  expect(leaf.exitCode, leaf.stdout + leaf.stderr).toBe(0);
  expect(leaf.stdout).toContain(description);
  expect(leaf.stdout).toContain(changeFlag);
  expect(leaf.stdout).toContain('--json');
  for (const option of options) {
    expect(leaf.stdout).toContain(option);
  }
  expect(leaf.stdout).not.toContain(LEAF_HINT);
});
