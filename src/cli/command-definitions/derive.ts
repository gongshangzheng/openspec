import type { Command } from 'commander';
import { COMMAND_REGISTRY, getCommandDefinition } from './registry.js';
import type { CommandRegistry, CommandSpec, ScopeSpec } from './types.js';

export interface DiscoveryScopeMetadata {
  readonly scope: ScopeSpec;
  readonly commands: readonly CommandSpec[];
}

export function getRootDiscoveryMetadata(): CommandRegistry {
  return COMMAND_REGISTRY;
}

export function getScopeDiscoveryMetadata(scopeName: string): DiscoveryScopeMetadata | undefined {
  const scope = COMMAND_REGISTRY.scopes.find((candidate) => candidate.name === scopeName);
  if (!scope) return undefined;
  return {
    scope,
    commands: COMMAND_REGISTRY.commands.filter((candidate) => candidate.scope === scopeName),
  };
}

function commandKey(path: readonly string[]): string {
  return path.join(' ');
}

function findRuntimeCommand(program: Command, path: readonly string[]): Command | undefined {
  let current: Command | undefined = program;
  for (const segment of path) {
    current = current.commands.find((candidate) => candidate.name() === segment);
    if (!current) return undefined;
  }
  return current;
}

function renderRootHelp(): string {
  const domains = COMMAND_REGISTRY.scopes
    .filter((scope) => scope.scopeKind !== 'tool')
    .map((scope) => `  ${scope.name.padEnd(13)}${scope.verbs.map((verb) => verb.name).join(', ')}`);
  const tools = COMMAND_REGISTRY.scopes
    .find((scope) => scope.scopeKind === 'tool')!;
  return [
    'Usage: tspec [options] [command]',
    '',
    'AI-native system for spec-driven development',
    '',
    'Options:',
    '  -V, --version  output the version number',
    '  --no-color     Disable color output',
    '  -h, --help     display help for command',
    '',
    'Commands:',
    `  tool         ${tools.verbs.map((verb) => verb.name).join(', ')}`,
    ...domains,
    '',
    'Run "tspec <scope> --help" for that scope, or "tspec instructions --list" for guidance.',
    '',
  ].join('\n');
}

export function installDefinitionHelp(program: Command): void {
  const runtimePaths = new Set<string>();
  function visit(command: Command, path: readonly string[]): void {
    if (path.length > 0) runtimePaths.add(commandKey(path));
    for (const child of command.commands) visit(child, [...path, child.name()]);
  }
  visit(program, []);
  const definitionPaths = new Set(COMMAND_REGISTRY.commands.map((candidate) => commandKey(candidate.path)));
  const missing = [...definitionPaths].filter((path) => !runtimePaths.has(path));
  const groupPaths = new Set(COMMAND_REGISTRY.commands.map((candidate) => candidate.path[0]!));
  const scopeNames = new Set(COMMAND_REGISTRY.scopes.map((scope) => scope.name));
  const missingGroups = [...scopeNames].filter((scope) => groupPaths.has(scope) && !runtimePaths.has(scope));
  const leafPaths = new Set(COMMAND_REGISTRY.commands.map((candidate) => candidate.path.join(' ')));
  const undeclared = [...runtimePaths].filter((path) => path !== 'help' && !leafPaths.has(path) && !(path.split(' ').length === 1 && groupPaths.has(path)));
  if (missing.length > 0 || missingGroups.length > 0 || undeclared.length > 0) {
    throw new Error(
      `Command registry drift. Missing definitions: ${missing.join(', ') || 'none'}; missing groups: ${missingGroups.join(', ') || 'none'}; undeclared commands: ${undeclared.join(', ') || 'none'}.`
    );
  }

  program.helpInformation = renderRootHelp;
  for (const definition of COMMAND_REGISTRY.commands) {
    const command = findRuntimeCommand(program, definition.path);
    if (!command) continue;
    for (const declared of definition.options) {
      const runtime = command.options.find((candidate) => candidate.flags === declared.flags);
      if (runtime) runtime.description = declared.description;
    }
    if (definition.examples.length > 0) {
      command.addHelpText('after', `\nExamples:\n${definition.examples.map((example) => `  ${example}`).join('\n')}`);
    }
  }
}

function quoteValue(value: string): string {
  return /[\s"'\\$`]/u.test(value) ? `'${value.replaceAll("'", "'\\''")}'` : value;
}

export function buildCommand(input: {
  path: readonly string[];
  positionals?: readonly string[];
  flags?: readonly string[];
}): string {
  const definition = getCommandDefinition(input.path);
  if (!definition) throw new Error(`Unknown command path: ${input.path.join(' ')}`);
  const declaredFlags = new Set(definition.options.flatMap((candidate) => candidate.flags.split(',').map((flag) => flag.trim().split(' ')[0]!)));
  const unknownFlag = input.flags?.find((candidate) => {
    const [flag, ...valueParts] = candidate.split('=');
    if (declaredFlags.has(flag!)) {
      const spec = definition.options.find((option) => option.flags.split(',').some((part) => part.trim().startsWith(flag!)));
      return spec !== undefined && spec.mode !== 'boolean' && spec.mode !== 'negative' && valueParts.length === 0;
    }
    const nextFlag = candidate.split(' ')[0];
    return !declaredFlags.has(nextFlag ?? candidate);
  });
  if (unknownFlag) throw new Error(`Unknown option for ${input.path.join(' ')}: ${unknownFlag}`);
  return [
    'tspec',
    ...input.path,
    ...(input.positionals ?? []).map(quoteValue),
    ...(input.flags ?? []),
  ].join(' ');
}

export type { CommandRegistry, CommandSpec, ScopeSpec };
