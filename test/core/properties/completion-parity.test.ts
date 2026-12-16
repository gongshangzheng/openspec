import { describe, expect, it } from 'vitest';
import type { Command } from 'commander';
import { program } from '../../../src/cli/index.js';
import { COMMAND_REGISTRY } from '../../../src/core/completions/command-registry.js';
import { ROOT_SCOPED_COMMAND_PATHS } from '../../../src/cli/commands/root-option.js';
import { BashGenerator } from '../../../src/core/completions/generators/bash-generator.js';
import { FishGenerator } from '../../../src/core/completions/generators/fish-generator.js';
import { PowerShellGenerator } from '../../../src/core/completions/generators/powershell-generator.js';
import { ZshGenerator } from '../../../src/core/completions/generators/zsh-generator.js';
import type { CommandDefinition, FlagDefinition } from '../../../src/core/completions/types.js';

interface FlagShape {
  name: string;
  short?: string;
  takesValue?: true;
}

function flagShape(flag: FlagDefinition): FlagShape {
  return {
    name: flag.name,
    ...(flag.short ? { short: flag.short } : {}),
    ...(flag.takesValue ? { takesValue: true as const } : {}),
  };
}

function commanderFlagShapes(command: Command): FlagShape[] {
  return command.options
    .filter((option) => !option.hidden)
    .map((option) => ({
      name: option.long.replace(/^--/u, ''),
      ...(option.short ? { short: option.short.replace(/^-/, '') } : {}),
      ...(option.required || option.optional ? { takesValue: true as const } : {}),
    }));
}

function sortedShapes(shapes: FlagShape[]): FlagShape[] {
  return [...shapes].sort((left, right) => left.name.localeCompare(right.name));
}

describe('completion registry and live Commander parity', () => {
  function assertParity(command: Command, registry: CommandDefinition[] | undefined, parentPath = ''): void {
    const registryByName = new Map((registry ?? []).map((entry) => [entry.name, entry]));
    for (const child of command.commands.filter((entry) => !(entry as unknown as { _hidden?: boolean })._hidden)) {
      const commandPath = parentPath ? `${parentPath} ${child.name()}` : child.name();
      for (const name of [child.name(), ...child.aliases()]) {
        expect(registryByName.has(name), `${commandPath} missing registry entry ${name}`).toBe(true);
      }
      const entry = registryByName.get(child.name());
      if (!entry) continue;
      expect(
        sortedShapes(entry.flags.map(flagShape)),
        `${commandPath} flags`
      ).toEqual(sortedShapes(commanderFlagShapes(child)));
      for (const alias of child.aliases()) {
        const aliasEntry = registryByName.get(alias);
        expect(aliasEntry, `${commandPath} alias ${alias}`).toBeDefined();
        if (aliasEntry) {
          expect(sortedShapes(aliasEntry.flags.map(flagShape)), `${commandPath} alias ${alias} flags`).toEqual(
            sortedShapes(commanderFlagShapes(child))
          );
        }
      }
      assertParity(child, entry.subcommands, commandPath);
    }
  }

  it('keeps every command flag and alias identical to live Commander', () => {
    assertParity(program, COMMAND_REGISTRY);
  });

  it('emits -C/--cwd for every root-scoped command in all four shells', () => {
    const cwdPaths = ROOT_SCOPED_COMMAND_PATHS;
    const registryCwdPaths: string[] = [];
    const walk = (entries: CommandDefinition[] | undefined, parentPath = ''): void => {
      for (const entry of entries ?? []) {
        const entryPath = parentPath ? `${parentPath} ${entry.name}` : entry.name;
        if (entry.flags.some((flag) => flag.name === 'cwd')) registryCwdPaths.push(entryPath);
        walk(entry.subcommands, entryPath);
      }
    };
    walk(COMMAND_REGISTRY);
    for (const commandPath of cwdPaths) {
      expect(registryCwdPaths, `${commandPath} registry cwd`).toContain(commandPath);
    }
    const zsh = new ZshGenerator().generate(COMMAND_REGISTRY);
    const bash = new BashGenerator().generate(COMMAND_REGISTRY);
    const fish = new FishGenerator().generate(COMMAND_REGISTRY);
    const powershell = new PowerShellGenerator().generate(COMMAND_REGISTRY);
    const count = registryCwdPaths.length;
    expect(zsh.match(/\(-C --cwd\)/gu)?.length).toBe(count);
    expect(bash.match(/local flags="[^"]*-C --cwd/gu)?.length).toBe(count);
    expect(fish.match(/-l cwd/gu)?.length).toBe(count);
    expect(powershell.match(/@\{Name="--cwd"/gu)?.length).toBe(count);
  });
});
