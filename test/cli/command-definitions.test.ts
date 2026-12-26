import { describe, expect, it } from 'vitest';
import type { Command } from 'commander';
import { program } from '../../src/cli/index.js';
import {
  buildCommand,
  getRootDiscoveryMetadata,
  getScopeDiscoveryMetadata,
} from '../../src/cli/command-definitions/derive.js';
import { COMMAND_REGISTRY } from '../../src/cli/command-definitions/registry.js';
import { runCLI } from '../helpers/run-cli.js';

function runtimeCommand(path: readonly string[]): Command {
  let current: Command = program;
  for (const segment of path) {
    const next = current.commands.find((candidate) => candidate.name() === segment);
    if (!next) throw new Error(`${path.join(' ')} is not registered`);
    current = next;
  }
  return current;
}

function runtimeFlags(command: Command): string[] {
  return command.options.map((option) => option.flags).sort();
}

function renderedHelp(command: Command): string {
  let text = '';
  command.configureOutput({ writeOut: (chunk) => { text += chunk; } });
  command.outputHelp();
  return text;
}

function declarationFlags(path: readonly string[]): string[] {
  const definition = COMMAND_REGISTRY.commands.find((candidate) => candidate.path.join(' ') === path.join(' '));
  if (!definition) throw new Error(`${path.join(' ')} is not declared`);
  return definition.options.map((option) => option.flags).sort();
}

function runtimeArguments(command: Command): string {
  return command.registeredArguments
    .map((argument) => {
      const name = argument.variadic ? `${argument._name}...` : argument._name;
      return argument.required ? `<${name}>` : `[${name}]`;
    })
    .join(' ');
}

describe('command definitions', () => {
  it('declares every runtime command exactly once with scope metadata and stable codes', () => {
    const paths = COMMAND_REGISTRY.commands.map((definition) => definition.path.join(' '));
    expect(new Set(paths).size).toBe(paths.length);
    const runtimePaths: string[] = [];
    function visit(command: Command, path: readonly string[]): void {
      if (path.length > 0 && path[0] !== 'help') runtimePaths.push(path.join(' '));
      for (const child of command.commands) visit(child, [...path, child.name()]);
    }
    visit(program, []);
    const groupPaths = ['automation', 'change', 'config', 'fsm', 'research', 'schema', 'spec', 'task'];
    expect(runtimePaths.sort()).toEqual([...paths, ...groupPaths].sort());
    expect(COMMAND_REGISTRY.commands.every((definition) => definition.code.trim().length > 0)).toBe(true);
    expect(COMMAND_REGISTRY.commands.every((definition) => definition.scope.trim().length > 0)).toBe(true);
    for (const definition of COMMAND_REGISTRY.commands) {
      if (definition.scopeKind === 'cross-entity') {
        expect(definition.crossEntityReason?.trim().length ?? 0).toBeGreaterThan(0);
      }
    }
    expect(COMMAND_REGISTRY.commands.find((definition) => definition.path.join(' ') === 'sync')?.crossEntityReason).toBe('cross-artifact-transaction');
    expect(COMMAND_REGISTRY.commands.find((definition) => definition.path.join(' ') === 'decide')?.crossEntityReason).toBe('decision-resolution');
  });

  it('matches runtime arguments and declared options', () => {
    for (const definition of COMMAND_REGISTRY.commands) {
      const runtime = runtimeCommand(definition.path);
      expect(runtimeArguments(runtime), definition.path.join(' ')).toBe(definition.args);
      expect(runtimeFlags(runtime), definition.path.join(' ')).toEqual(declarationFlags(definition.path));
    }
  });

  it('renders one root line per scope with key verbs and one domain drill-down hint', () => {
    const rootHelp = program.helpInformation();
    expect(rootHelp).not.toMatch(/^  new\b/mu);
    expect(rootHelp).not.toContain('templates');
    expect(rootHelp).not.toContain('schemas');
    expect(rootHelp).not.toContain('task list');
    expect(rootHelp).not.toMatch(/\bhc\b/u);
    for (const scope of COMMAND_REGISTRY.scopes) {
      const matches = rootHelp.match(new RegExp(`^  ${scope.name} .+$`, 'gm'));
      expect(matches, scope.name).toHaveLength(1);
    for (const verb of scope.verbs) expect(matches![0]).toContain(verb.name);
    }
    expect(rootHelp.match(/Run "tspec <scope> --help"/gu)).toHaveLength(1);

    const taskHelp = renderedHelp(runtimeCommand(['task']));
    expect(taskHelp).toContain('Commands:');
    for (const name of ['next', 'tree', 'list', 'show', 'create', 'start', 'submit']) {
      expect(taskHelp).toMatch(new RegExp(`^  ${name}(?:\\s|$)`, 'm'));
    }
    expect(taskHelp).not.toMatch(/^  (current|graph)$/mu);
    expect(taskHelp.trimEnd().endsWith('Run "tspec task <command> --help" for arguments, options, and exit semantics.')).toBe(true);
  });

  it('renders leaf examples with explicit change selectors and stable handles', () => {
    const help = renderedHelp(runtimeCommand(['task', 'show']));
    expect(help).toContain('Usage: tspec task show [options] <task-id...>');
    expect(help).toContain('--change <id>');
    expect(help).toContain('tspec task show fix-tests --change fix-audio-sync --json');
    expect(help).not.toContain('--full');
    expect(help).not.toContain('--key');
    expect(help).not.toMatch(/\btc?:?\/?Users\b/u);

    const create = renderedHelp(runtimeCommand(['task', 'create']));
    expect(create).toContain('Org');
    expect(create).toMatch(/--description <text>.*Org/u);

    const changeNew = renderedHelp(runtimeCommand(['change', 'new']));
    expect(changeNew).toContain('--description <org>');
    expect(changeNew).toContain('--goal <org>');
    const changeNewDeclaration = COMMAND_REGISTRY.commands.find((candidate) => candidate.path.join(' ') === 'change new');
    expect(changeNewDeclaration?.options.map((option) => option.flags)).toEqual(expect.arrayContaining(['--description <org>', '--goal <org>']));
  });

  it('builds only declared command actions', () => {
    expect(buildCommand({ path: ['task', 'show'], positionals: ['fix-tests'], flags: ['--change fix-audio-sync'] })).toBe(
      'tspec task show fix-tests --change fix-audio-sync'
    );
    expect(() => buildCommand({ path: ['task', 'show'], flags: ['--full'] })).toThrow('Unknown option');
    expect(() => buildCommand({ path: ['change', 'validate'], flags: ['--full'] })).toThrow('Unknown option');
    expect(() => buildCommand({ path: ['spec', 'validate'], flags: ['--requirement 1'] })).toThrow('Unknown option');
    expect(() => buildCommand({ path: ['spec', 'validate'], flags: ['--requirements'] })).toThrow('Unknown option');
    expect(() => buildCommand({ path: ['spec', 'validate'], flags: ['--no-scenarios'] })).toThrow('Unknown option');
    expect(() => buildCommand({ path: ['spec', 'validate'], flags: ['--full'] })).toThrow('Unknown option');
    expect(() => buildCommand({ path: ['spec', 'validate'], flags: ['--no-cache'] })).toThrow('Unknown option');
    expect(buildCommand({ path: ['change', 'validate'], positionals: ['fix-audio-sync'], flags: ['--no-cache'] })).toBe(
      'tspec change validate fix-audio-sync --no-cache'
    );
    expect(buildCommand({ path: ['spec', 'diff'], positionals: ['audio-sync'], flags: ['--change audio-attention'] })).toBe(
      'tspec spec diff audio-sync --change audio-attention'
    );
    expect(() => buildCommand({ path: ['change', 'show'], flags: ['--diff'] })).toThrow('Unknown option');
    expect(() => buildCommand({ path: ['unknown'] })).toThrow('Unknown command path');
  });

  it('exposes typed root and domain discovery metadata helpers', () => {
    const root = getRootDiscoveryMetadata();
    expect(root.scopes).toEqual(COMMAND_REGISTRY.scopes);
    expect(root.commands).toEqual(COMMAND_REGISTRY.commands);

    const change = getScopeDiscoveryMetadata('change');
    expect(change?.scope.name).toBe('change');
    expect(change?.commands.map((command) => command.path.join(' '))).toContain('change new');
    expect(change?.commands.every((command) => command.scope === 'change')).toBe(true);
    expect(getScopeDiscoveryMetadata('does-not-exist')).toBeUndefined();
  });

  it('outputs root and domain discovery metadata as JSON for --help --json', async () => {
    const rootResult = await runCLI(['--help', '--json']);
    expect(rootResult.exitCode, rootResult.stdout + rootResult.stderr).toBe(0);
    const rootPayload = JSON.parse(rootResult.stdout) as { scopes: { name: string }[]; commands: { path: string[] }[] };
    expect(rootPayload.scopes.map((scope) => scope.name)).toEqual(COMMAND_REGISTRY.scopes.map((scope) => scope.name));
    expect(rootPayload.commands.map((command) => command.path.join(' '))).toEqual(
      COMMAND_REGISTRY.commands.map((command) => command.path.join(' '))
    );

    const changeResult = await runCLI(['change', '--help', '--json']);
    expect(changeResult.exitCode, changeResult.stdout + changeResult.stderr).toBe(0);
    const changePayload = JSON.parse(changeResult.stdout) as { scope: { name: string }; commands: { path: string[]; scope: string }[] };
    expect(changePayload.scope.name).toBe('change');
    expect(changePayload.commands.every((command) => command.scope === 'change')).toBe(true);
    expect(changePayload.commands.map((command) => command.path.join(' '))).toContain('change new');

    const textResult = await runCLI(['change', '--help']);
    expect(textResult.exitCode).toBe(0);
    expect(textResult.stdout).toContain('Usage: tspec change');
  });

  it('rejects unknown root and domain paths without falling back to help', async () => {
    for (const argv of [['unknown', '--help'], ['task', 'unknown', '--help'], ['task', 'unknown', '--help', '--json']]) {
      const result = await runCLI(argv);
      expect(result.exitCode, `${argv.join(' ')}: ${result.stdout} ${result.stderr}`).toBe(1);
      expect(result.stdout).not.toContain('Usage: tspec');
      if (argv.includes('--json')) {
        const payload = JSON.parse(result.stdout) as { status: { code: string }[] };
        expect(payload.status[0]?.code).toBe('unknown_command');
      }
    }
  });

  it('accepts positional operands on leaf commands before --help', async () => {
    for (const argv of [
      ['status', 'some-change', '--help'],
      ['instructions', 'proposal', '--help'],
      ['task', 'show', 'fix-tests', '--help'],
    ]) {
      const result = await runCLI(argv);
      expect(result.exitCode, `${argv.join(' ')}: ${result.stdout} ${result.stderr}`).toBe(0);
      expect(result.stdout).toContain('Usage: tspec');
      expect(result.stderr).not.toContain('unknown command');
    }
  });

  it('registers task submit/accept/reject, retires task done, and omits --attempt everywhere', async () => {
    const paths = new Set(COMMAND_REGISTRY.commands.map((definition) => definition.path.join(' ')));
    expect(paths.has('task done')).toBe(false);
    expect(paths.has('task submit')).toBe(true);
    expect(paths.has('task accept')).toBe(true);
    expect(paths.has('task reject')).toBe(true);
    expect(runtimeCommand(['task']).commands.some((child) => child.name() === 'done')).toBe(false);

    for (const definition of COMMAND_REGISTRY.commands) {
      expect(
        definition.options.some((opt) => opt.flags.startsWith('--attempt')),
        definition.path.join(' ')
      ).toBe(false);
    }
    expect(declarationFlags(['task', 'accept'])).toContain('--recorder <id>');
    expect(declarationFlags(['task', 'reject'])).toEqual(
      expect.arrayContaining(['--reason <text>', '--recorder <id>'])
    );
    expect(declarationFlags(['task', 'criterion', 'edit'])).toContain('--criterion <slug>');
    expect(declarationFlags(['task', 'show'])).toContain('--criterion <slug,...>');

    const doneHelp = await runCLI(['task', 'done', '--help', '--json']);
    expect(doneHelp.exitCode).toBe(1);
    expect(JSON.parse(doneHelp.stdout).status[0]?.code).toBe('unknown_command');
  });
});
