import { describe, expect, it } from 'vitest';
import type { Command } from 'commander';

import { COMMAND_REGISTRY } from '../../../src/core/completions/command-registry.js';
import { COMMON_FLAGS } from '../../../src/core/completions/shared-flags.js';
import { BashGenerator } from '../../../src/core/completions/generators/bash-generator.js';
import { FishGenerator } from '../../../src/core/completions/generators/fish-generator.js';
import { PowerShellGenerator } from '../../../src/core/completions/generators/powershell-generator.js';
import { ZshGenerator } from '../../../src/core/completions/generators/zsh-generator.js';
import { WORKFLOW_ROLES } from '../../../src/commands/workflow/role-contract.js';
import { STORE_SELECTION_GUIDANCE } from '../../../src/core/templates/workflows/store-selection.js';
import { ROOT_SCOPED_COMMAND_PATHS } from '../../../src/cli/commands/root-option.js';
import { getCommandPath, program } from '../../../src/cli/index.js';
import type {
  CommandDefinition,
  FlagDefinition,
  PositionalDefinition,
} from '../../../src/core/completions/types.js';

function command(name: string) {
  return COMMAND_REGISTRY.find((entry) => entry.name === name);
}

describe('command completion registry', () => {
  function registryChildren(commandList: CommandDefinition[] | undefined): Map<string, CommandDefinition> {
    return new Map((commandList ?? []).map((entry) => [entry.name, entry]));
  }

  function visibleChildCommands(command: Command): Command[] {
    return command.commands.filter((child) => !(child as unknown as { _hidden?: boolean })._hidden);
  }

  function commandAliases(command: Command): string[] {
    return command.aliases();
  }

  interface FlagShape {
    name: string;
    short?: string;
    takesValue?: true;
  }

  interface PositionalShape {
    name: string;
    optional?: true;
  }

  function normalizeName(name: string): string {
    return name.replace(/[^a-z0-9]/giu, '').toLowerCase();
  }

  function toFlagShape(flag: FlagDefinition): FlagShape {
    return {
      name: flag.name,
      ...(flag.short ? { short: flag.short } : {}),
      ...(flag.takesValue ? { takesValue: true as const } : {}),
    };
  }

  function toCommanderFlagShape(command: Command): FlagShape[] {
    return command.options
      .filter((option) => !option.hidden)
      .map((option) => ({
        name: option.long.replace(/^--/u, ''),
        ...(option.short ? { short: option.short.replace(/^-/, '') } : {}),
        ...(option.required || option.optional ? { takesValue: true as const } : {}),
      }));
  }

  function sortedFlags(flags: FlagShape[]): FlagShape[] {
    return [...flags].sort((left, right) => left.name.localeCompare(right.name));
  }

  function toPositionalShape(positional: PositionalDefinition): PositionalShape {
    return {
      name: normalizeName(positional.name),
      ...(positional.optional ? { optional: true as const } : {}),
    };
  }

  function toCommanderPositionalShapes(command: Command): PositionalShape[] {
    return command.registeredArguments.map((argument) => ({
      name: normalizeName(argument.name()),
      ...(argument.required ? {} : { optional: true as const }),
    }));
  }

  function assertPositionalParity(
    commandPath: string,
    command: Command,
    entry: CommandDefinition
  ): void {
    const commandPositionals = toCommanderPositionalShapes(command);

    if (commandPositionals.length === 0) {
      expect(entry.acceptsPositional ?? false, `${commandPath} accepts positional`).toBe(false);
      expect(entry.positionals ?? [], `${commandPath} positionals`).toEqual([]);
      return;
    }

    expect(entry.acceptsPositional, `${commandPath} accepts positional`).toBe(true);
    expect(
      (entry.positionals ?? []).map(toPositionalShape),
      `${commandPath} positionals`
    ).toEqual(commandPositionals);
  }

  function assertCommandShape(
    commandPath: string,
    command: Command,
    entry: CommandDefinition
  ): void {
    expect(sortedFlags(entry.flags.map(toFlagShape)), `${commandPath} flags`).toEqual(
      sortedFlags(toCommanderFlagShape(command))
    );
    assertPositionalParity(commandPath, command, entry);
  }

  function assertRegistryParity(
    command: Command,
    registry: CommandDefinition[],
    parentPath = ''
  ): void {
    const registryByName = registryChildren(registry);

    for (const child of visibleChildCommands(command)) {
      const commandPath = parentPath ? `${parentPath} ${child.name()}` : child.name();
      const names = [child.name(), ...commandAliases(child)];
      for (const name of names) {
        expect(registryByName.has(name), `missing completion entry for ${commandPath} alias ${name}`).toBe(true);
      }

      const entry = registryByName.get(child.name());
      if (!entry) {
        continue;
      }

      assertCommandShape(commandPath, child, entry);

      for (const alias of commandAliases(child)) {
        const aliasEntry = registryByName.get(alias);
        expect(aliasEntry, `${commandPath} alias ${alias}`).toBeDefined();
        if (aliasEntry) {
          assertCommandShape(`${commandPath} alias ${alias}`, child, aliasEntry);
        }
      }

      assertRegistryParity(child, entry.subcommands ?? [], commandPath);
    }
  }

  it('matches visible Commander command flags and aliases', () => {
    assertRegistryParity(program, COMMAND_REGISTRY);
  });

  it('uses one --store description on every lifecycle command', () => {
    const expected = COMMON_FLAGS.store.description;
    const seen: string[] = [];

    function walk(command: Command, parentPath: string): void {
      for (const child of command.commands) {
        const commandPath = parentPath ? `${parentPath} ${child.name()}` : child.name();
        const storeOption = child.options.find((option) => option.long === '--store');
        if (storeOption) {
          seen.push(commandPath);
          expect(storeOption.description, `${commandPath} --store description`).toBe(expected);
        }
        walk(child, commandPath);
      }
    }

    walk(program, '');
    expect(seen.sort()).toEqual([
      'archive',
      'context',
      'decide',
      'doctor',
      'graph',
      'instructions',
      'list',
      'new change',
      'schemas',
      'show',
      'status',
      'sync',
      'task abort',
      'task batch',
      'task cancel',
      'task check-id',
      'task create',
      'task current',
      'task done',
      'task edit',
      'task evidence',
      'task gate check',
      'task gate release',
      'task graph',
      'task list',
      'task model',
      'task move',
      'task next',
      'task ready',
      'task remove',
      'task reopen',
      'task reorder',
      'task revise',
      'task show',
      'task split',
      'task start',
      'task unstart',
      'validate',
      'view',
    ]);

    const taskCmd = command('task');
    const taskSub = (name: string) => taskCmd?.subcommands?.find((entry) => entry.name === name);
    expect(taskSub('migrate-ids')).toBeUndefined();
    expect(taskSub('create')?.flags.map((flag) => flag.name)).not.toEqual(
      expect.arrayContaining(['group', 'position', 'before', 'after'])
    );
    expect(taskSub('move')?.flags.map((flag) => flag.name)).not.toContain('group');

    // The store-selection guidance is one slim contract now, not a per-command
    // enumeration. What must stay in sync is the flag it tells agents to
    // append: the `--store <id>` every command above accepts, reached through
    // the `tspec store list --json` probe.
    expect(STORE_SELECTION_GUIDANCE).toContain('`--store <id>`');
    expect(STORE_SELECTION_GUIDANCE).toContain('tspec store list --json');
  });

  it('registers --role with the workflow role enum on exactly instructions and task next', () => {
    const registryPaths = (commands: CommandDefinition[] | undefined, parentPath = ''): string[] =>
      (commands ?? []).flatMap((entry) => {
        const commandPath = parentPath ? `${parentPath} ${entry.name}` : entry.name;
        return [
          ...(entry.flags.some((flag) => flag.name === 'role') ? [commandPath] : []),
          ...registryPaths(entry.subcommands, commandPath),
        ];
      });
    // Both surfaces render a role contract card; no other command may grow
    // the flag without the command implementation honouring it.
    expect(registryPaths(COMMAND_REGISTRY)).toEqual(['instructions', 'task next']);

    const registryRole = (commandPath: string) => {
      const [name, subcommand] = commandPath.split(' ');
      const entry = subcommand
        ? command(name)?.subcommands?.find((child) => child.name === subcommand)
        : command(name);
      return entry?.flags.find((flag) => flag.name === 'role');
    };
    const commanderRole = (commandPath: string) => {
      const [name, subcommand] = commandPath.split(' ');
      const cmd = program.commands.find((child) => child.name() === name);
      return (subcommand ? cmd?.commands.find((child) => child.name() === subcommand) : cmd)?.options.find(
        (option) => option.long === '--role'
      );
    };

    for (const commandPath of ['instructions', 'task next']) {
      const flag = registryRole(commandPath);
      expect(flag, `${commandPath} --role registry flag`).toBeDefined();
      expect(flag?.takesValue, `${commandPath} --role takes a value`).toBe(true);
      // Pinned to the CLI's own enum: a value missing here is a role the CLI
      // accepts but the shell never offers.
      expect(flag?.values, `${commandPath} --role values`).toEqual([...WORKFLOW_ROLES]);

      const option = commanderRole(commandPath);
      expect(option, `${commandPath} --role Commander option`).toBeDefined();
      expect(option?.flags, `${commandPath} --role takes a value`).toBe('--role <role>');
      for (const role of WORKFLOW_ROLES) {
        expect(option?.description, `${commandPath} --role help names ${role}`).toContain(role);
      }
      // Validated inside the action (structured error, also under --json), not
      // as a Commander choice, which would exit before the action with plain
      // stderr text only.
      expect(option?.argChoices, `${commandPath} --role is not a Commander choice`).toBeUndefined();
    }

    // The generated completion offers the enum as --role values.
    const zsh = new ZshGenerator().generate(COMMAND_REGISTRY);
    expect(zsh).toContain(':value:(solo planner executor verifier)');
  });

  function commanderPaths(command: Command, parentPath = ''): Array<{ path: string; command: Command }> {
    return visibleChildCommands(command).flatMap((child) => {
      const commandPath = parentPath ? `${parentPath} ${child.name()}` : child.name();
      return [{ path: commandPath, command: child }, ...commanderPaths(child, commandPath)];
    });
  }

  function commanderAt(commandPath: string): Command | undefined {
    return commanderPaths(program).find((entry) => entry.path === commandPath)?.command;
  }

  function registryAt(commandPath: string): CommandDefinition | undefined {
    let entries: CommandDefinition[] | undefined = COMMAND_REGISTRY;
    let entry: CommandDefinition | undefined;
    for (const segment of commandPath.split(' ')) {
      entry = (entries ?? []).find((candidate) => candidate.name === segment);
      if (!entry) {
        return undefined;
      }
      entries = entry.subcommands;
    }
    return entry;
  }

  function registryCwdPaths(): string[] {
    const walk = (entries: CommandDefinition[] | undefined, parentPath = ''): string[] =>
      (entries ?? []).flatMap((entry) => {
        const entryPath = parentPath ? `${parentPath} ${entry.name}` : entry.name;
        return [
          ...(entry.flags.some((flag) => flag.name === 'cwd') ? [entryPath] : []),
          ...walk(entry.subcommands, entryPath),
        ];
      });
    return walk(COMMAND_REGISTRY);
  }

  /** The zsh function body that renders one command's flags and positionals. */
  function zshCommandFunction(script: string, commandPath: string): string {
    const name = `_tspec_${commandPath.replace(/ /gu, '_')}`;
    const start = script.indexOf(`\n${name}() {`);
    expect(start, `${commandPath} zsh completion function`).toBeGreaterThanOrEqual(0);
    return script.slice(start, script.indexOf('\n}\n', start));
  }

  it('declares -C/--cwd on every root-scoped command with one shared definition', () => {
    for (const commandPath of ROOT_SCOPED_COMMAND_PATHS) {
      const command = commanderAt(commandPath);
      expect(command, `${commandPath} command`).toBeDefined();
      const option = command?.options.find((candidate) => candidate.long === '--cwd');
      expect(option, `${commandPath} --cwd Commander option`).toBeDefined();
      expect(option?.short, `${commandPath} -C short option`).toBe('-C');
      expect(option?.required, `${commandPath} --cwd takes a directory`).toBe(true);
      // One definition drives help text and completions alike.
      expect(option?.description, `${commandPath} --cwd help`).toBe(COMMON_FLAGS.cwd.description);

      const flag = registryAt(commandPath)?.flags.find((candidate) => candidate.name === 'cwd');
      expect(flag, `${commandPath} --cwd registry flag`).toBeDefined();
      expect(flag?.short, `${commandPath} -C registry short`).toBe('C');
      expect(flag?.takesValue, `${commandPath} --cwd registry value`).toBe(true);
      expect(flag?.description, `${commandPath} --cwd registry description`).toBe(
        COMMON_FLAGS.cwd.description
      );
    }
  });

  it('keeps the root-scoped list and the declarations in step', () => {
    // One list feeds the CLI declaration and the registry; a root-scoped
    // command missing from it fails here instead of shipping without the flag.
    const declared = commanderPaths(program)
      .filter(({ command }) => command.options.some((option) => option.long === '--cwd'))
      .map(({ path: commandPath }) => commandPath);
    expect(declared.filter((commandPath) => !commandPath.startsWith('task ')).sort()).toEqual(
      [...ROOT_SCOPED_COMMAND_PATHS].sort()
    );

    // Every leaf `tspec task` command carries it through the shared flag group.
    const taskGroup = commanderAt('task');
    expect(taskGroup, 'task command').toBeDefined();
    expect(declared.filter((commandPath) => commandPath.startsWith('task '))).toEqual(
      visibleChildCommands(taskGroup as Command).flatMap((child) => {
        const nested = visibleChildCommands(child);
        return nested.length > 0
          ? nested.map((leaf) => `task ${child.name()} ${leaf.name()}`)
          : [`task ${child.name()}`];
      })
    );

    // Selecting a root through --store and declaring a start directory are the
    // same property; a command that grows one without the other is drift.
    for (const { path: commandPath, command } of commanderPaths(program)) {
      const hasStore = command.options.some((option) => option.long === '--store');
      const hasCwd = command.options.some((option) => option.long === '--cwd');
      expect(hasCwd, `${commandPath} -C and --store travel together`).toBe(hasStore);
    }

    expect(registryCwdPaths().sort(), 'registry agrees with Commander').toEqual(declared.sort());
  });

  it('does not offer -C on commands that do not resolve a root', () => {
    for (const commandPath of [
      'completion',
      'completion generate',
      'version',
      'init',
      'update',
      'store list',
      'config list',
    ]) {
      const command = commanderAt(commandPath);
      expect(command, `${commandPath} command`).toBeDefined();
      expect(
        command?.options.some((option) => option.long === '--cwd'),
        `${commandPath} --cwd option`
      ).toBe(false);
      expect(command?.helpInformation(), `${commandPath} help text`).not.toContain('--cwd');
      expect(
        registryAt(commandPath)?.flags.some((flag) => flag.name === 'cwd'),
        `${commandPath} registry flag`
      ).toBe(false);
    }
  });

  it('generates the same -C/--cwd coverage for zsh, bash, fish, and powershell', () => {
    const expected = registryCwdPaths().length;
    expect(expected).toBeGreaterThan(ROOT_SCOPED_COMMAND_PATHS.length);

    const zsh = new ZshGenerator().generate(COMMAND_REGISTRY);
    const bash = new BashGenerator().generate(COMMAND_REGISTRY);
    const fish = new FishGenerator().generate(COMMAND_REGISTRY);
    const powershell = new PowerShellGenerator().generate(COMMAND_REGISTRY);

    // One flag entry per declaring command, in every shell: the generators add
    // no commands or flags of their own.
    expect(zsh.match(/\(-C --cwd\)/gu)?.length, 'zsh').toBe(expected);
    expect(bash.match(/local flags="[^"]*-C --cwd/gu)?.length, 'bash').toBe(expected);
    expect(fish.match(/-l cwd/gu)?.length, 'fish').toBe(expected);
    expect(powershell.match(/@\{Name="--cwd"/gu)?.length, 'powershell').toBe(expected);

    // Every root-scoped command advertises it; commands that never resolve a
    // root never do.
    for (const commandPath of ROOT_SCOPED_COMMAND_PATHS) {
      expect(zshCommandFunction(zsh, commandPath), `${commandPath} zsh completion`).toContain(
        "'(-C --cwd)'{-C,--cwd}"
      );
    }
    for (const commandPath of ['completion', 'completion generate', 'version', 'init']) {
      expect(zshCommandFunction(zsh, commandPath), `${commandPath} zsh completion`).not.toContain('cwd');
    }
  });

  it('tracks store subcommands under the store: telemetry path', () => {
    const storeGroup = program.commands.find((child) => child.name() === 'store');
    expect(storeGroup).toBeDefined();
    const setup = storeGroup?.commands.find((child) => child.name() === 'setup');
    expect(setup).toBeDefined();
    expect(getCommandPath(setup as Command)).toBe('store:setup');
  });

  it('tracks top-level workflow commands', () => {
    for (const name of ['status', 'instructions', 'templates', 'schemas', 'new']) {
      expect(command(name), `${name} command`).toBeDefined();
    }

    expect(command('set'), 'set command should be removed').toBeUndefined();

    const newChange = command('new')?.subcommands?.find((entry) => entry.name === 'change');
    expect(newChange?.flags.map((flag) => flag.name)).toEqual([
      'description',
      'goal',
      'schema',
      'json',
      'cwd',
      'store',
    ]);

    const storeFlag = newChange?.flags.find((flag) => flag.name === 'store');
    expect(storeFlag?.description).toContain('torcho-spec root');
    expect(newChange?.flags.map((flag) => flag.name)).not.toContain('initiative');
    expect(newChange?.flags.map((flag) => flag.name)).not.toContain('areas');
    expect(newChange?.flags.map((flag) => flag.name)).not.toContain('store-path');
  });

  it('advertises --store on the supported root-selection commands', () => {
    for (const name of [
      'list',
      'show',
      'validate',
      'sync',
      'archive',
      'status',
      'instructions',
      'schemas',
      'view',
    ]) {
      const entry = command(name);
      const store = entry?.flags.find((flag) => flag.name === 'store');
      expect(store, `${name} --store flag`).toBeDefined();
      expect(store?.description).toContain('torcho-spec root');
      expect(entry?.flags.map((flag) => flag.name)).not.toContain('store-path');
    }
  });

  it('tracks store commands and aliases', () => {
    const store = command('store');

    expect(store?.subcommands?.map((entry) => entry.name)).toEqual([
      'setup',
      'register',
      'unregister',
      'remove',
      'list',
      'ls',
      'doctor',
    ]);

    const setup = store?.subcommands?.find((entry) => entry.name === 'setup');
    expect(setup?.flags.map((flag) => flag.name)).toEqual([
      'path',
      'init-git',
      'no-init-git',
      'remote',
      'json',
    ]);

    const remove = store?.subcommands?.find((entry) => entry.name === 'remove');
    expect(remove?.flags.map((flag) => flag.name)).toEqual([
      'yes',
      'json',
    ]);
  });

  it('registers the top-level graph command with the same words as the CLI', () => {
    const graph = command('graph');
    expect(graph, 'graph command').toBeDefined();
    expect(graph?.description).toBe('Open a read-only live task graph');
    expect(graph?.acceptsPositional, 'graph accepts positional').toBe(true);
    expect(graph?.positionals).toEqual([{ name: 'change', optional: true }]);
    expect(graph?.flags.map((flag) => flag.name)).toEqual([
      'change',
      'port',
      'depth',
      'max-nodes',
      'no-open',
      'format',
      'output',
      'json',
      'cwd',
      'store',
    ]);

    const graphCommander = program.commands.find((child) => child.name() === 'graph');
    expect(graphCommander, 'graph Commander command').toBeDefined();

    // Help text and shell suggestions share one wording: rewording a flag on
    // one surface only, or adding it to one and not the other, fails here.
    for (const flag of graph?.flags ?? []) {
      const option = graphCommander?.options.find((candidate) => candidate.long === `--${flag.name}`);
      expect(option, `graph --${flag.name} Commander option`).toBeDefined();
      expect(option?.description, `graph --${flag.name} description`).toBe(flag.description);
    }

    // The live page runs on one fixed port, so the suggestion spells it out.
    expect(graph?.flags.find((flag) => flag.name === 'port')?.description).toContain('4317');

    // Both live entry points accept the same view limits, so the flags the
    // shell suggests and the help text prints must be worded once.
    const taskGraph = command('task')?.subcommands?.find((entry) => entry.name === 'graph');
    for (const name of ['depth', 'max-nodes']) {
      const short = graph?.flags.find((flag) => flag.name === name);
      const live = taskGraph?.flags.find((flag) => flag.name === name);
      expect(short, `graph --${name} registry flag`).toBeDefined();
      expect(live, `task graph --${name} registry flag`).toBeDefined();
      expect(short?.takesValue, `graph --${name} takes a value`).toBe(true);
      expect(short?.description, `graph --${name} matches task graph`).toBe(live?.description);
      expect(short?.description, `graph --${name} names its bounds`).toBeTruthy();
    }
    expect(graph?.flags.find((flag) => flag.name === 'max-nodes')?.description).toContain('1-5000');
    expect(graph?.flags.find((flag) => flag.name === 'max-nodes')?.description).toContain('400');
  });

  it('registers the live task graph options on task graph', () => {
    const taskGraph = command('task')?.subcommands?.find((entry) => entry.name === 'graph');
    expect(taskGraph, 'task graph command').toBeDefined();
    expect(taskGraph?.flags.map((flag) => flag.name)).toEqual([
      'change',
      'cwd',
      'json',
      'store',
      'full',
      'format',
      'depth',
      'output',
      'max-nodes',
      'include-evidence-body',
      'serve',
      'port',
      'no-open',
    ]);
    // The same command renders two file formats and serves the live page, so
    // the format union and the live-page flags live together here.
    expect(taskGraph?.flags.find((flag) => flag.name === 'format')?.values).toEqual([
      'text',
      'mermaid',
      'svg',
      'html',
    ]);
    expect(taskGraph?.flags.find((flag) => flag.name === 'port')?.description).toContain('4317');
    expect(taskGraph?.flags.find((flag) => flag.name === 'serve')?.description).toBe(
      'Serve a read-only live task graph'
    );

    const taskGraphCommander = program.commands
      .find((child) => child.name() === 'task')
      ?.commands.find((child) => child.name() === 'graph');
    expect(taskGraphCommander, 'task graph Commander command').toBeDefined();
    for (const flag of taskGraph?.flags ?? []) {
      const option = taskGraphCommander?.options.find(
        (candidate) => candidate.long === `--${flag.name}`
      );
      expect(option, `task graph --${flag.name} Commander option`).toBeDefined();
      expect(option?.description, `task graph --${flag.name} description`).toBe(flag.description);
    }

    const zsh = new ZshGenerator().generate(COMMAND_REGISTRY);
    expect(zsh).toContain('graph:Open a read-only live task graph');
    expect(zsh).toContain('--serve');
    expect(zsh).toContain('--no-open');
  });

  it('enumerates task batch and the new task options by name', () => {
    const taskSubcommands = command('task')?.subcommands ?? [];
    const flagNames = (subcommand: string): string[] =>
      (taskSubcommands.find((entry) => entry.name === subcommand)?.flags ?? [])
        .map((flag) => flag.name)
        .sort();

    expect(taskSubcommands.map((entry) => entry.name)).toContain('batch');
    // A batch is one atomic, locked write over named leaf IDs.
    expect(flagNames('batch')).toEqual([
      'action',
      'change',
      'cwd',
      'json',
      'preview',
      'preview-hash',
      'store',
      'task',
    ]);
    // `--waves` groups the `--runnable` snapshot; `next` keeps `--role`.
    expect(flagNames('next')).toEqual([
      'change',
      'cwd',
      'full',
      'json',
      'role',
      'runnable',
      'start',
      'store',
      'waves',
    ]);
    // Evidence bodies come from either inline text or a report on disk.
    expect(flagNames('evidence')).toEqual([
      'body',
      'change',
      'cwd',
      'json',
      'preview',
      'preview-hash',
      'recorded-at',
      'recorder',
      'report-file',
      'result',
      'stage',
      'store',
      'summary',
      'verification-mode',
    ]);
    // Leaf hints are named `--task-role`/`--effort` so they never collide with
    // the `next --role` execution contract.
    expect(flagNames('create')).toEqual([
      'after',
      'before',
      'branch',
      'change',
      'check',
      'criteria',
      'cwd',
      'depends-on',
      'description',
      'driver',
      'effort',
      'files',
      'id',
      'join-mode',
      'json',
      'kind',
      'max-rounds',
      'options',
      'preview',
      'preview-hash',
      'reason',
      'resources',
      'resume-state',
      'revisits',
      'round',
      'store',
      'task-role',
      'title',
      'until',
    ]);
    expect(flagNames('edit')).toEqual([
      'branch',
      'change',
      'check',
      'criteria',
      'custom',
      'cwd',
      'depends-on',
      'description',
      'driver',
      'effort',
      'files',
      'join-mode',
      'json',
      'kind',
      'max-rounds',
      'options',
      'preview',
      'preview-hash',
      'reason',
      'resources',
      'resume-state',
      'revisits',
      'round',
      'store',
      'task-role',
      'title',
      'until',
    ]);
  });

  it('registers --full and task show batch positionals across all four shells', () => {
    const fullCommandPaths = [
      'validate',
      'task list',
      'task current',
      'task show',
      'task next',
      'task graph',
    ];

    for (const commandPath of fullCommandPaths) {
      const cliCommand = commanderAt(commandPath);
      const cliFull = cliCommand?.options.find((option) => option.long === '--full');
      const regFull = registryAt(commandPath)?.flags.find((flag) => flag.name === 'full');
      expect(cliFull, `${commandPath} --full Commander option`).toBeDefined();
      expect(regFull, `${commandPath} --full registry flag`).toBeDefined();
      expect(regFull?.takesValue).toBeUndefined();
      expect(regFull?.description, `${commandPath} --full description`).toBe(cliFull?.description);
    }

    const taskShowCli = commanderAt('task show');
    const taskShowReg = registryAt('task show');
    expect(taskShowReg?.description).toBe(taskShowCli?.description());
    expect(taskShowReg?.acceptsPositional).toBe(true);
    expect(taskShowReg?.positionals).toEqual([{ name: 'task-id' }]);
    expect(taskShowCli?.registeredArguments.map((arg) => [arg.name(), arg.variadic])).toEqual([
      ['task-id', true],
    ]);

    const zsh = new ZshGenerator().generate(COMMAND_REGISTRY);
    const bash = new BashGenerator().generate(COMMAND_REGISTRY);
    const fish = new FishGenerator().generate(COMMAND_REGISTRY);
    const powershell = new PowerShellGenerator().generate(COMMAND_REGISTRY);

    expect(zsh.match(/'--full\[/gu)?.length, 'zsh --full count').toBe(fullCommandPaths.length);
    expect(bash.match(/local flags="[^"]*--full(?:\s|")/gu)?.length, 'bash --full count').toBe(
      fullCommandPaths.length
    );
    expect(fish.match(/-l full\b/gu)?.length, 'fish --full count').toBe(fullCommandPaths.length);
    expect(powershell.match(/@\{Name="--full"/gu)?.length, 'powershell --full count').toBe(
      fullCommandPaths.length
    );

    for (const commandPath of fullCommandPaths) {
      expect(zshCommandFunction(zsh, commandPath), `${commandPath} zsh --full`).toContain(
        "'--full["
      );
    }
  });

  it('no longer offers the retired workset and feedback commands', () => {
    for (const retired of ['workset', 'feedback']) {
      expect(command(retired), `${retired} completion entry`).toBeUndefined();
      expect(
        COMMAND_REGISTRY.map((entry) => entry.name),
        `${retired} in registry`
      ).not.toContain(retired);
      expect(
        program.commands.some((child) => child.name() === retired),
        `${retired} Commander command`
      ).toBe(false);
    }
  });

  it('derives every shell script from the registry without the retired commands', () => {
    const scripts: Array<[string, string]> = [
      ['bash', new BashGenerator().generate(COMMAND_REGISTRY)],
      ['fish', new FishGenerator().generate(COMMAND_REGISTRY)],
      ['powershell', new PowerShellGenerator().generate(COMMAND_REGISTRY)],
      ['zsh', new ZshGenerator().generate(COMMAND_REGISTRY)],
    ];

    for (const [shell, script] of scripts) {
      expect(script, `${shell} script lists batch`).toContain('batch');
      expect(script, `${shell} script lists waves`).toContain('waves');
      expect(script, `${shell} script mentions workset`).not.toContain('workset');
      expect(script, `${shell} script mentions feedback`).not.toContain('feedback');
    }
  });

  it('no longer offers the retired worktree command', () => {
    // `openspec worktree` is retired in favour of external orchestration, so
    // neither the completion data nor the CLI may advertise it.
    expect(command('worktree'), 'worktree completion entry').toBeUndefined();
    expect(
      program.commands.some((child) => child.name() === 'worktree'),
      'worktree Commander command'
    ).toBe(false);
    expect(COMMAND_REGISTRY.map((entry) => entry.name)).not.toContain('worktree');
  });
});
