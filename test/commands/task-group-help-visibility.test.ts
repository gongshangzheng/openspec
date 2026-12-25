import { expect, it } from 'vitest';
import { Command } from 'commander';
import { registerTaskCommand } from '../../src/cli/commands/task.js';

const LEAF_HINT = 'Run "tspec task <command> --help" for arguments, options, and exit semantics.';

function renderedHelp(command: Command): string {
  let text = '';
  command.configureOutput({ writeOut: (chunk) => { text += chunk; } });
  command.outputHelp();
  return text;
}

function taskGroup(): Command {
  const program = new Command();
  registerTaskCommand(program, { failWithError: async () => {} });
  const group = program.commands.find((command) => command.name() === 'task');
  if (!group) throw new Error('task group is not registered');
  return group;
}

it('lists Commander-visible subcommands without hidden fixtures or implicit help', () => {
  const group = taskGroup();
  group.command('hidden-fixture', { hidden: true });
  group.command('visible-fixture').description('Visible fixture description');

  const help = renderedHelp(group);
  expect(help).not.toContain('hidden-fixture');
  expect(help).toMatch(/^ {2}visible-fixture$/m);
  expect(help).not.toContain('Visible fixture description');
  expect(help).not.toMatch(/^ {2}help$/m);
  expect(help).toContain(LEAF_HINT);
  expect(help).toMatch(/^ {2}next$/m);
});

it('keeps nested gate leaf help complete', () => {
  const group = taskGroup();
  const gate = group.commands.find((command) => command.name() === 'gate');
  if (!gate) throw new Error('gate group is not registered');

  const help = gate.helpInformation();
  expect(help).toContain('Run and release workflow-v1 gate checks');
  expect(help).toContain('Run a gate task');
  expect(help).toContain('Record manual pass stage evidence');
  expect(help).toMatch(/^ {2}check/m);
  expect(help).toMatch(/^ {2}release/m);
});
