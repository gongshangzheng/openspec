import { Command, CommanderError, Option } from 'commander';
import { resolvePlanningDir } from '../core/project-dir.js';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync, promises as fs } from 'fs';
import type { ArchiveOptions } from '../core/archive.js';
import { registerSpecCommand } from './commands/spec.js';
import { registerConfigCommand } from './commands/config.js';
import { registerSchemaCommand } from './commands/schema.js';
import { registerStoreCommand } from './commands/store.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { registerContextCommand } from './commands/context.js';
import { registerTaskCommand } from './commands/task.js';
import { registerGraphCommand } from './commands/graph.js';
import { registerMcpCommand } from './commands/mcp.js';
import { addCwdOption, registerRootScopedCwdOptions } from './commands/root-option.js';
import { DEFAULT_SCHEMA } from '../commands/workflow/default-schema.js';
import type {
  StatusOptions,
  InstructionsOptions,
  TemplatesOptions,
  SchemasOptions,
  NewChangeOptions,
} from '../commands/workflow/index.js';
import { COMMON_FLAGS } from '../core/completions/shared-flags.js';
import type { RootSelectionDiagnostic } from '../core/root-selection.js';

// Startup cost: every command's implementation, and the packages it uses,
// loads with `await import()` inside its action. This module and
// ./commands/ only define commands (names, options, help), so `--version`,
// `--help`, and each command load no other command's implementation.

const STORE_OPTION_DESCRIPTION = COMMON_FLAGS.store.description;

// Deliberate rejection path: --store-path stays registered (hidden) so the
// resolver can explain that registering the path is the supported route,
// instead of Commander emitting a generic unknown-option error (or, for
// `show`, silently ignoring it via allowUnknownOption).
function hiddenStorePathOption(): Option {
  return new Option(
    '--store-path <path>',
    'Not supported; register the path with "tspec store register <path>" and use --store <id>'
  ).hideHelp();
}

async function failWithError(
  error: unknown,
  json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
): Promise<void> {
  // The agent contract: every --json failure leaves exactly one JSON
  // document on stdout (the command's null-shape plus a status array).
  if (json?.enabled) {
    const { asStatus } = await import('../commands/shared-output.js');
    console.log(
      JSON.stringify(
        { ...(json.payload ?? {}), status: [asStatus(error, json.fallbackCode ?? 'command_error')] },
        null,
        2
      )
    );
    process.exitCode = 1;
    return;
  }
  const { default: ora } = await import('ora');
  ora().fail(`Error: ${(error as Error).message}`);
  // Resolution and store errors carry a pasteable fix - never drop it.
  const fix = (error as { diagnostic?: { fix?: string } }).diagnostic?.fix;
  if (fix) {
    console.error(`Fix: ${fix}`);
  }
  process.exitCode = process.exitCode ?? 1;
}

const program = new Command();
// Set before any subcommand is created: Commander copies these settings to
// children at creation time, so parse errors in subcommands reach runCli too.
let suppressCommanderStderr = false;
program.configureOutput({
  writeErr: (text) => {
    if (!suppressCommanderStderr) {
      process.stderr.write(text);
    }
  },
});
program.exitOverride();
const require = createRequire(import.meta.url);
const { version } = require('../../package.json');

/**
 * Get the full command path for nested commands.
 * For example: 'change show' -> 'change:show'
 */
export function getCommandPath(command: Command): string {
  const names: string[] = [];
  let current: Command | null = command;

  while (current) {
    const name = current.name();
    // Skip the root 'tspec' command
    if (name && name !== 'tspec') {
      names.unshift(name);
    }
    current = current.parent;
  }

  return names.join(':') || 'tspec';
}

/**
 * True when the executing command asked for JSON output — used to suppress the
 * first-run telemetry notice so stdout stays a single valid JSON document.
 *
 * `--json` reaches commands two ways, so a single parsed option is not enough:
 * - declared on the command (or an ancestor group), so globals see it
 *   (`openspec status --json`) → `optsWithGlobals().json`
 * - a residual arg on a permissive group that never declares the option
 *   (`openspec store --json`, which detects it from `command.args`) → `args`
 *
 * Suppressing is always safe: the disclosure is only deferred to the next
 * non-JSON run, never lost, whereas printing it on a JSON run corrupts stdout.
 */
export function isJsonRun(command: Command): boolean {
  return (
    command.optsWithGlobals().json === true ||
    command.args.includes('--json')
  );
}

/**
 * True for the commands that exist to serve shell completions: the user-facing
 * `openspec completion ...` group and the hidden `__complete` resolver that
 * generated completion scripts call on every Tab press. Tipping either about
 * completions is noise, and `__complete` would burn the one-shot tip invisibly.
 */
export function isCompletionRun(commandPath: string): boolean {
  return commandPath.split(':')[0] === 'completion' || commandPath === '__complete';
}

/**
 * True for the hidden `__complete` resolver alone. It runs on every Tab press,
 * so the hooks skip telemetry and the completion tip for it entirely.
 */
export function isTabCompletionRun(commandPath: string): boolean {
  return commandPath === '__complete';
}

/**
 * True when the first-run completions tip must be deferred rather than shown.
 *
 * Deferring keeps the tip unconsumed, so it still reaches the user on a later
 * run that can actually carry it. All three cases are runs nobody would read a
 * hint from: JSON output, the completion machinery itself, and a stderr that is
 * not a terminal — pipes and the agent-driven runs that dominate this CLI's
 * usage would otherwise burn the user's one-shot tip into a log nobody opens.
 */
export function shouldDeferCompletionTip(command: Command, stderrIsTty: boolean): boolean {
  const commandPath = getCommandPath(command);
  return isJsonRun(command) || isCompletionRun(commandPath) || commandPath === 'mcp' || !stderrIsTty;
}

program
  .name('tspec')
  .description('AI-native system for spec-driven development')
  .version(version);

// Global options
program.option('--no-color', 'Disable color output');

program
  .command('version')
  .description('Report the installed torcho-spec version and update availability')
  .option('--json', 'Output as JSON')
  .option('--check', 'Check the registry for a newer version')
  .action(async (options: { json?: boolean; check?: boolean }) => {
    const {
      getCliInstallInfo,
      checkForCliUpdate,
      getCliUpdateCommand,
      canSelfUpgrade,
      buildVersionReportLines,
    } = await import('../core/version-check.js');
    const install = getCliInstallInfo();
    const update = options.check ? await checkForCliUpdate({ requested: true }) : undefined;
    const command = update?.status === 'available' ? getCliUpdateCommand(install) : null;
    const output = {
      schemaVersion: 1,
      version,
      install,
      ...(update
        ? {
            update: {
              ...update,
              command,
              canSelfUpgrade:
                update.status === 'available'
                  ? canSelfUpgrade(install.location, process.cwd())
                  : false,
            },
          }
        : {}),
    };

    if (options.json) {
      console.log(JSON.stringify(output, null, 2));
      return;
    }

    console.log(buildVersionReportLines(version, install, update, command).join('\n'));
  });

// Apply global flags and telemetry before any command runs
// Note: preAction receives (thisCommand, actionCommand) where:
// - thisCommand: the command where hook was added (root program)
// - actionCommand: the command actually being executed (subcommand)
program.hook('preAction', async (thisCommand, actionCommand) => {
  const opts = thisCommand.opts();
  if (opts.color === false) {
    process.env.NO_COLOR = '1';
  }

  // `__complete` runs on every Tab press, with stderr sent to /dev/null by the
  // generated scripts. Tracking it would hold each press open for the request,
  // and the first-run notice would be marked seen without anyone reading it.
  if (isTabCompletionRun(getCommandPath(actionCommand))) {
    return;
  }

  // Show first-run telemetry notice (if not seen). It's written to stderr, so it
  // never pollutes stdout — but --json runs still defer it (see isJsonRun) so the
  // very first invocation stays free of any incidental output on either stream.
  const commandPath = getCommandPath(actionCommand);
  const { maybeShowTelemetryNotice, trackCommand } = await import('../telemetry/index.js');
  await maybeShowTelemetryNotice({ silent: isJsonRun(actionCommand) || commandPath === 'mcp' });

  // Track command execution (use actionCommand to get the actual subcommand)
  await trackCommand(commandPath, version);
});

// Release telemetry after the command completes, without waiting on it
program.hook('postAction', async (_thisCommand, actionCommand) => {
  // Nothing to flush (preAction tracked nothing), and the tip is always
  // deferred for completion runs, so skip loading either module.
  if (isTabCompletionRun(getCommandPath(actionCommand))) {
    return;
  }

  // Show the first-run shell-completions tip (on stderr, so piped stdout stays
  // clean). postAction, not preAction: the tip trails the command's own output
  // instead of pushing an error message or `init`'s setup summary down the
  // screen. Deferred — not consumed — whenever nobody would read it: JSON runs,
  // `openspec completion ...`, and a stderr that is not a terminal (agents and
  // pipes would otherwise silently burn the user's one-shot tip).
  try {
    const { maybeShowCompletionTip } = await import('../core/completion-tip.js');
    await maybeShowCompletionTip({
      silent: shouldDeferCompletionTip(actionCommand, Boolean(process.stderr.isTTY)),
    });
  } finally {
    // The flush is started even if the hint throws: parse() is synchronous, so
    // a rejection here has no catch anywhere above it.
    //
    // Deliberately never awaited. The event request was already started in
    // preAction and is bounded by its own abort timeout, so awaiting the flush
    // put that timeout (~1s against an unreachable endpoint) on the critical
    // path of every CLI exit. Releasing the reference instead means a very
    // short-lived opted-in command may exit before its event lands; that is the
    // accepted trade — telemetry never buys itself tail latency.
    const { shutdown } = await import('../telemetry/index.js');
    void shutdown().catch(() => {
      // Silent failure - telemetry must never affect CLI exit.
    });
  }
});

function initToolsHelp(): string {
  const require = createRequire(import.meta.url);
  const { AI_TOOLS } = require('../core/config.js') as typeof import('../core/config.js');
  const ids = AI_TOOLS.map(tool => tool.value).join(', ');
  return `\nUse "all", "none", or a comma-separated list of: ${ids}.`;
}

program
  .command('init [path]')
  .description('Initialize torcho-spec in your project')
  .option('--tools <tools>', 'Configure all, none, or a comma-separated list of tool IDs')
  .addHelpText('after', initToolsHelp)
  .option('--language <language>', 'Write new torcho-spec artifacts in this language')
  .option('--profile <profile>', 'Override global config profile (core or custom)')
  .option('--no-animation', 'Show a static welcome screen instead of the animated one')
  .option('--copilot-cloud', 'Set up GitHub Copilot cloud coding-agent files without prompting')
  .option('--no-copilot-cloud', 'Skip GitHub Copilot cloud coding-agent files without prompting')
  .option('--scope <scope>', 'Where the skills go: global (this machine, for every project) or project')
  .action(async (targetPath = '.', options?: { tools?: string; language?: string; profile?: string; animation?: boolean; copilotCloud?: boolean; scope?: string }) => {
    try {
      // Validate that the path is a valid directory
      const resolvedPath = path.resolve(targetPath);

      try {
        const stats = await fs.stat(resolvedPath);
        if (!stats.isDirectory()) {
          throw new Error(`Path "${targetPath}" is not a directory`);
        }
      } catch (error: any) {
        if (error.code === 'ENOENT') {
          // Directory doesn't exist, but we can create it
          console.log(`Directory "${targetPath}" doesn't exist, it will be created.`);
        } else if (error.message && error.message.includes('not a directory')) {
          throw error;
        } else {
          throw new Error(`Cannot access path "${targetPath}": ${error.message}`);
        }
      }

      const { InitCommand } = await import('../core/init.js');
      const initCommand = new InitCommand({
        tools: options?.tools,
        language: options?.language,
        profile: options?.profile,
        animation: options?.animation,
        copilotCloud: options?.copilotCloud,
        scope: options?.scope,
      });
      await initCommand.execute(targetPath);
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

// Hidden alias: 'experimental' -> 'init' for backwards compatibility
program
  .command('experimental', { hidden: true })
  .description('Alias for init (deprecated)')
  .option('--tool <tool-id>', 'Target AI tool (maps to --tools)')
  .option('--no-interactive', 'Disable interactive prompts')
  .action(async (options?: { tool?: string; noInteractive?: boolean }) => {
    try {
      console.log('Note: "tspec experimental" is deprecated. Use "tspec init" instead.');
      const { InitCommand } = await import('../core/init.js');
      const initCommand = new InitCommand({
        tools: options?.tool,
        interactive: options?.noInteractive === true ? false : undefined,
      });
      await initCommand.execute('.');
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

program
  .command('update [path]')
  .description('Update torcho-spec instruction files')
  .option('--force', 'Force update even when tools are up to date')
  .option('--dry-run', 'Report what the update would change without writing anything')
  .option('--json', 'With --dry-run, print the planned changes as JSON')
  .action(
    async (
      targetPath = '.',
      options?: { force?: boolean; dryRun?: boolean; json?: boolean }
    ) => {
    try {
      if (options?.json && !options?.dryRun) {
        console.error('--json is only available with --dry-run.');
        process.exitCode = 1;
        return;
      }

      // A dry run reports the plan and nothing else: no network check, no
      // upgrade prompt, no output that would break --json.
      if (options?.dryRun) {
        const [{ UpdateCommand }, { formatUpdatePlan }] = await Promise.all([
          import('../core/update.js'),
          import('../core/update-plan.js'),
        ]);
        const plan = await new UpdateCommand({
          force: options?.force,
          dryRun: true,
        }).plan(targetPath);
        console.log(options?.json ? JSON.stringify(plan, null, 2) : formatUpdatePlan(plan));
        return;
      }

      const [
        {
          getInstallDir,
          isSourceCheckout,
          getAvailableCliUpdate,
          shouldOfferUpgrade,
          displayCliUpdateNote,
          offerCliUpgrade,
          rerunUpdateWithUpgradedCli,
          displayUpgradeCommand,
        },
        { isInteractive },
        { UpdateCommand },
      ] = await Promise.all([
        import('../core/version-check.js'),
        import('../utils/interactive.js'),
        import('../core/update.js'),
      ]);
      const installDir = getInstallDir();
      // Running from a clone: the version is whatever the branch says, so any
      // upgrade advice would be noise. Decided before the request, so a
      // contributor never waits on an answer that gets thrown away.
      const latestVersion = isSourceCheckout(installDir) ? null : await getAvailableCliUpdate();
      const announce = latestVersion !== null;
      // Offer to upgrade first: this process generates files from its own
      // templates, so upgrading afterwards would leave the old ones on disk.
      // Both streams must be a terminal — with stdout redirected the question
      // lands in the file and the user waits at a blank screen forever.
      const canOffer =
        announce &&
        shouldOfferUpgrade({
          installDir,
          projectPath: targetPath,
          interactive: isInteractive(),
          stdoutIsTty: Boolean(process.stdout.isTTY),
        });

      let declined = false;
      if (latestVersion && canOffer) {
        displayCliUpdateNote(latestVersion, targetPath, { withCommand: false });
        const outcome = await offerCliUpgrade(latestVersion);

        // Set the code and return rather than process.exit: exiting here would
        // skip commander's postAction hook, killing the telemetry flush
        // mid-request.
        if (outcome === 'cancelled') {
          // Ctrl-C means stop the command, not fall through to more prompts.
          process.exitCode = 130;
          return;
        }
        if (outcome === 'upgraded') {
          process.exitCode = await rerunUpdateWithUpgradedCli(targetPath, {
            force: options?.force,
          });
          return;
        }
        // Declined, failed, or upgraded-but-unreachable: fall through to the
        // update, then leave the command on screen underneath it.
        declined = true;
      }

      const updateCommand = new UpdateCommand({ force: options?.force });
      await updateCommand.execute(targetPath);

      if (declined) {
        // The headline was printed before the prompt; only the manual route is
        // still owed, and it belongs where the user is looking now.
        displayUpgradeCommand(targetPath);
      } else if (latestVersion) {
        displayCliUpdateNote(latestVersion, targetPath);
      }

      // Once per machine, a package-manager user hears the standalone install
      // exists. Offered, never pushed; deferred when stderr is not a terminal.
      const { maybeShowStandaloneTip } = await import('../core/standalone-tip.js');
      await maybeShowStandaloneTip({ silent: !process.stderr.isTTY });
    } catch (error) {
      // The --json dry run follows the agent contract: exactly one JSON
      // document on stdout, even on failure.
      // failWithError sets the exit code. Returning instead of process.exit()
      // lets piped stdout drain - an exit can cut the JSON document short where
      // pipes are asynchronous (macOS, Windows) - and keeps commander's
      // postAction telemetry flush, as the upgrade paths above already do.
      await failWithError(error, {
        enabled: options?.dryRun && options?.json,
        payload: { changes: [], notes: [], failures: [] },
        fallbackCode: 'update_error',
      });
    }
    }
  );

program
  .command('install [version]')
  .description('Install the standalone tspec, which runs without Node.js (latest release unless [version] is given)')
  .action(async (version?: string) => {
    try {
      const { installStandalone } = await import('../commands/install-standalone.js');
      await installStandalone({ version });
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

program
  .command('list')
  .description('List items (changes by default). Use --specs to list specs.')
  .option('--specs', 'List specs instead of changes')
  .option('--changes', 'List changes explicitly (default)')
  .option('--archived', 'Show only archived changes')
  .option('--all', 'Show both active and archived changes')
  .option('--sort <order>', 'Sort order: "recent" (default) or "name"', 'recent')
  .option('--json', 'Output as JSON (for programmatic use)')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  .action(async (options?: { specs?: boolean; changes?: boolean; archived?: boolean; all?: boolean; sort?: string; json?: boolean; store?: string; storePath?: string; cwd?: string }) => {
    try {
      const { listCommand } = await import('../commands/list.js');
      await listCommand(options ?? {});
    } catch (error) {
      await failWithError(error, {
        enabled: options?.json,
        payload: options?.specs ? { specs: [], root: null } : { changes: [], root: null },
        fallbackCode: 'list_error',
      });
      process.exit(1);
    }
  });

program
  .command('view')
  .description('Display an interactive dashboard of specs and changes')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  .action(async (options?: { store?: string; storePath?: string; cwd?: string }) => {
    try {
      // Implicit cwd fallback stays enabled so `view` keeps accepting the same
      // directories as `list`/`status` — notably pre-config.yaml `openspec/`
      // dirs. ViewCommand still reports a missing openspec/ directory itself.
      // `-C` opts out of that fallback, like every other root-scoped command.
      const [{ resolveRootForCommand }, { ViewCommand }] = await Promise.all([
        import('../core/root-selection.js'),
        import('../core/view.js'),
      ]);
      const root = await resolveRootForCommand(options ?? {});
      if (!root) {
        return;
      }
      const viewCommand = new ViewCommand();
      await viewCommand.execute(root.path);
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

// Change command with subcommands
const changeCmd = program
  .command('change')
  .description('Manage torcho-spec change proposals');

// Deprecation notice for noun-based commands
changeCmd.hook('preAction', () => {
  console.error('Warning: The "tspec change ..." commands are deprecated. Prefer verb-first commands (e.g., "tspec list", "tspec validate --changes").');
});

changeCmd
  .command('show [change-name]')
  .description('Show a change proposal in JSON or markdown format')
  .option('--json', 'Output as JSON')
  .option('--deltas-only', 'Show only deltas (JSON only)')
  .option('--requirements-only', 'Alias for --deltas-only (deprecated)')
  .option('--diff', 'Show per-requirement diffs for delta specs')
  .option('--no-interactive', 'Disable interactive prompts')
  .action(async (changeName?: string, options?: { json?: boolean; requirementsOnly?: boolean; deltasOnly?: boolean; diff?: boolean; noInteractive?: boolean }) => {
    try {
      const { ChangeCommand } = await import('../commands/change.js');
      const changeCommand = new ChangeCommand();
      await changeCommand.show(changeName, options);
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  });

changeCmd
  .command('list')
  .description('List all active changes (DEPRECATED: use "tspec list" instead)')
  .option('--json', 'Output as JSON')
  .option('--long', 'Show id and title with counts')
  .action(async (options?: { json?: boolean; long?: boolean }) => {
    try {
      console.error('Warning: "tspec change list" is deprecated. Use "tspec list".');
      const { ChangeCommand } = await import('../commands/change.js');
      const changeCommand = new ChangeCommand();
      await changeCommand.list(options);
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  });

changeCmd
  .command('validate [change-name]')
  .description('Validate a change proposal')
  .option('--strict', 'Enable strict validation mode')
  .option('--json', 'Output validation report as JSON')
  .option('--no-interactive', 'Disable interactive prompts')
  .action(async (changeName?: string, options?: { strict?: boolean; json?: boolean; noInteractive?: boolean }) => {
    try {
      const { ChangeCommand } = await import('../commands/change.js');
      const changeCommand = new ChangeCommand();
      // validate() already sets process.exitCode, and Node honours it at
      // natural exit. Calling process.exit() here would skip commander's
      // postAction hook — the same trap called out for `update` below — which
      // kills the telemetry flush and the first-run completions tip on what is
      // a routine outcome, not an error: a change that fails validation.
      await changeCommand.validate(changeName, options);
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  });

program
  .command('sync [change-name]')
  .description('Sync delta specs from an active change to main specs')
  .option('--json', 'Output as JSON')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  .action(async (changeName?: string, options?: { json?: boolean; store?: string; storePath?: string }) => {
    try {
      const { syncCommand } = await import('../commands/sync.js');
      await syncCommand(changeName, options);
    } catch (error) {
      await failWithError(error, {
        enabled: options?.json,
        payload: { change: changeName ?? null, synced: false, specs: [], root: null },
        fallbackCode: 'sync_error',
      });
      process.exitCode = 1;
    }
  });

program
  .command('archive [change-name]')
  .description('Archive a completed change and update main specs')
  .option('-y, --yes', 'Skip confirmation prompts')
  .option('--skip-specs', 'Skip spec update operations (useful for infrastructure, tooling, or doc-only changes)')
  .option('--no-validate', 'Skip validation (not recommended, requires confirmation)')
  .option('--json', 'Output as JSON (non-interactive)')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  .action(async (changeName?: string, options?: ArchiveOptions & { cwd?: string }) => {
    try {
      // ArchiveCommand resolves the root itself and never sees the selector, so
      // `-C` cannot suppress its implicit-root fallback from inside it. Check
      // the same contract here first: with `-C`, a start directory that holds
      // no root fails by name instead of becoming an implicit root. The
      // command then resolves that same root again from the working directory
      // the `-C` option handler already entered.
      if (options?.cwd !== undefined) {
        const { resolveOpenSpecRoot } = await import('../core/root-selection.js');
        try {
          await resolveOpenSpecRoot({
            startPath: options.cwd,
            allowImplicitRoot: false,
            ...(options.store !== undefined ? { store: options.store } : {}),
            ...(options.storePath !== undefined ? { storePath: options.storePath } : {}),
          });
        } catch (error) {
          await failWithError(error, {
            enabled: options.json,
            payload: { archive: null },
            fallbackCode: 'archive_error',
          });
          process.exitCode = 1;
          return;
        }
      }
      const { ArchiveCommand } = await import('../core/archive.js');
      const archiveCommand = new ArchiveCommand();
      await archiveCommand.execute(changeName, options);
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

registerSpecCommand(program);
const specCmd = program.commands.find((child) => child.name() === 'spec');
specCmd
  ?.command('search <query>')
  .description('Search specifications for a symbol, error code, or keyword')
  .option('--json', 'Output as JSON')
  .action(async (query: string, options: { json?: boolean }) => {
    try {
      const { specSearchCommand } = await import('../commands/spec.js');
      await specSearchCommand(query, options);
    } catch (error) {
      await failWithError(error, { enabled: options.json, fallbackCode: 'spec_error' });
      process.exitCode = 1;
    }
  });

const fsmCmd = program
  .command('fsm')
  .description('List and inspect torcho-spec state machines');

fsmCmd
  .command('list')
  .description('List all state machines under fsms/')
  .option('--json', 'Output as JSON')
  .action(async (options: { json?: boolean }) => {
    try {
      const { fsmListCommand } = await import('../commands/fsm.js');
      await fsmListCommand(options);
    } catch (error) {
      await failWithError(error, { enabled: options.json, fallbackCode: 'fsm_error' });
      process.exitCode = 1;
    }
  });

fsmCmd
  .command('show <name>')
  .description('Display a state machine and optionally filter by state or event')
  .option('--state <id>', 'Filter transitions and state info by state ID')
  .option('--event <name>', 'Filter transitions and referenced states by event name')
  .option('--json', 'Output as JSON')
  .action(async (name: string, options: { state?: string; event?: string; json?: boolean }) => {
    try {
      const { fsmShowCommand } = await import('../commands/fsm.js');
      await fsmShowCommand(name, options);
    } catch (error) {
      await failWithError(error, { enabled: options.json, fallbackCode: 'fsm_error' });
      process.exitCode = 1;
    }
  });

registerConfigCommand(program);
registerSchemaCommand(program);
registerStoreCommand(program);
registerDoctorCommand(program);
registerContextCommand(program);

// Top-level validate command
program
  .command('validate [item-name]')
  .description('Validate changes and specs')
  .option('--all', 'Validate all changes and specs')
  .option('--changes', 'Validate all changes')
  .option('--specs', 'Validate all specs')
  .option('--archived', 'Validate that archived changes have all tasks completed (for pre-commit linting)')
  .option('--report <full|findings>', 'Select bulk report content: full|findings; combine with --json for JSON')
  .option('--type <type>', 'Specify item type when ambiguous: change|spec')
  .option('--strict', 'Enable strict validation mode')
  .option('--full', 'Bypass incremental validation cache and run all applicable checkers')
  .option('--json', 'Output validation results as JSON')
  .option('--concurrency <n>', 'Max concurrent validations (defaults to env TSPEC_CONCURRENCY or 6)')
  .option('--no-interactive', 'Disable interactive prompts')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  .action(async (itemName?: string, options?: { all?: boolean; changes?: boolean; specs?: boolean; archived?: boolean; report?: string; type?: string; strict?: boolean; full?: boolean; json?: boolean; noInteractive?: boolean; concurrency?: string; store?: string; storePath?: string }) => {
    try {
      const { ValidateCommand } = await import('../commands/validate.js');
      const validateCommand = new ValidateCommand();
      await validateCommand.execute(itemName, options);
    } catch (error) {
      await failWithError(error, { enabled: options?.json, fallbackCode: 'validate_error' });
      process.exit(1);
    }
  });

// Top-level show command
program
  .command('show [item-name]')
  .description('Show a change or spec')
  .option('--json', 'Output as JSON')
  .option('--type <type>', 'Specify item type when ambiguous: change|spec')
  .option('--no-interactive', 'Disable interactive prompts')
  // change-only flags
  .option('--deltas-only', 'Show only deltas (JSON only, change)')
  .option('--requirements-only', 'Alias for --deltas-only (deprecated, change)')
  .option('--diff', 'Show per-requirement diffs for delta specs (change)')
  // spec-only flags
  .option('--requirements', 'JSON only: Show only requirements (exclude scenarios)')
  .option('--no-scenarios', 'JSON only: Exclude scenario content')
  .option('-r, --requirement <id>', 'JSON only: Show specific requirement by ID (1-based)')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  // Explicit registration required: allowUnknownOption would otherwise
  // silently swallow --store-path instead of rejecting it deliberately.
  .addOption(hiddenStorePathOption())
  // allow unknown options to pass-through to underlying command implementation
  .allowUnknownOption(true)
  .action(async (itemName?: string, options?: { json?: boolean; type?: string; noInteractive?: boolean; [k: string]: any }) => {
    try {
      const { ShowCommand } = await import('../commands/show.js');
      const showCommand = new ShowCommand();
      await showCommand.execute(itemName, options ?? {});
    } catch (error) {
      await failWithError(error, { enabled: options?.json, fallbackCode: 'show_error' });
      process.exit(1);
    }
  });

// Completion command with subcommands
const completionCmd = program
  .command('completion')
  .description('Manage shell completions for torcho-spec CLI');

completionCmd
  .command('generate [shell]')
  .description('Generate completion script for a shell (outputs to stdout)')
  .action(async (shell?: string) => {
    try {
      const { CompletionCommand } = await import('../commands/completion.js');
      const completionCommand = new CompletionCommand();
      await completionCommand.generate({ shell });
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

completionCmd
  .command('install [shell]')
  .description('Install completion script for a shell')
  .option('--verbose', 'Show detailed installation output')
  .action(async (shell?: string, options?: { verbose?: boolean }) => {
    try {
      const { CompletionCommand } = await import('../commands/completion.js');
      const completionCommand = new CompletionCommand();
      await completionCommand.install({ shell, verbose: options?.verbose });
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

completionCmd
  .command('uninstall [shell]')
  .description('Uninstall completion script for a shell')
  .option('-y, --yes', 'Skip confirmation prompts')
  .action(async (shell?: string, options?: { yes?: boolean }) => {
    try {
      const { CompletionCommand } = await import('../commands/completion.js');
      const completionCommand = new CompletionCommand();
      await completionCommand.uninstall({ shell, yes: options?.yes });
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

// Hidden command for machine-readable completion data
program
  .command('__complete <type>', { hidden: true })
  .description('Output completion data in machine-readable format (internal use)')
  .action(async (type: string) => {
    try {
      const { CompletionCommand } = await import('../commands/completion.js');
      const completionCommand = new CompletionCommand();
      await completionCommand.complete({ type });
    } catch (error) {
      // Silently fail for graceful shell completion experience
      process.exitCode = 1;
    }
  });

// ═══════════════════════════════════════════════════════════
// Workflow Commands (formerly experimental)
// ═══════════════════════════════════════════════════════════

// Status command
program
  .command('status')
  .description('Display artifact completion status for a change')
  .option('--change <id>', 'Change name to show status for')
  .option('--all', 'Show status for all active changes')
  .option('--schema <name>', 'Schema override (auto-detected from config.yaml)')
  .option('--json', 'Output as JSON')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  .action(async (options: StatusOptions) => {
    try {
      const { statusCommand } = await import('../commands/workflow/status.js');
      await statusCommand(options);
    } catch (error) {
      await failWithError(error, {
        enabled: options.json,
        // The batch null-shape; the single-change failure shape is
        // pre-existing contract and stays payload-free.
        payload: options.all
          ? (await import('../commands/workflow/status.js')).BATCH_STATUS_FAILURE_PAYLOAD
          : undefined,
        fallbackCode: 'change_error',
      });
      process.exit(1);
    }
  });

// Instructions command
program
  .command('instructions [artifact]')
  .description('Output enriched instructions for artifacts, apply, or archive')
  .option('--change <id>', 'Change name')
  .option('--schema <name>', 'Schema override (auto-detected from config.yaml)')
  .option(
    '--role <role>',
    'Execution role for the apply contract card: solo, planner, executor, or verifier (default: solo)'
  )
  .option('--json', 'Output as JSON')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  .action(async (artifactId: string | undefined, options: InstructionsOptions) => {
    try {
      // `--role` only takes effect on `apply`, but an unknown value is a usage
      // error on every branch of this command, so it is rejected here before
      // any root or file work. Thrown inside the action, not declared as a
      // Commander choice, so a --json run still gets its status document.
      if (options.role !== undefined) {
        const { resolveWorkflowRole } = await import('../commands/workflow/role-contract.js');
        resolveWorkflowRole(options.role);
      }
      const { applyInstructionsCommand, archiveInstructionsCommand, instructionsCommand } =
        await import('../commands/workflow/instructions.js');
      // Workflow instruction surfaces are reserved command branches, not artifacts.
      if (artifactId === 'apply') {
        await applyInstructionsCommand(options);
      } else if (artifactId === 'archive') {
        await archiveInstructionsCommand(options);
      } else {
        await instructionsCommand(artifactId, options);
      }
    } catch (error) {
      await failWithError(error, { enabled: options.json, fallbackCode: 'change_error' });
      process.exit(1);
    }
  });

registerTaskCommand(program, { hiddenStorePathOption, failWithError });
registerGraphCommand(program, { hiddenStorePathOption, failWithError });
registerMcpCommand(program, { failWithError });

// Decide command (standalone Change-level decision node)
const decideCmd = program
  .command('decide [slug]')
  .description('Suspend a change on a decision node, inspect it, or resolve it with a semantic slug')
  .option('--change <id>', 'Change name')
  .option('--pending', 'Suspend the change on a new pending decision')
  .option('--question <text>', 'Pending decision question (with --pending)')
  .option('--reason <text>', 'Reason for suspension or resolution (required)')
  .option('--resume-state <state>', 'Change phase to resume after resolution (with --pending)')
  .option(
    '--option <slug:summary>',
    'Semantic option in <slug>:<summary> form (repeatable, with --pending)',
    (value: string, previous: string[] = []) => [...previous, value]
  )
  .option('--json', 'Output as JSON')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  .action(
    async (
      slug: string | undefined,
      options: {
        change?: string;
        pending?: boolean;
        question?: string;
        reason?: string;
        resumeState?: string;
        option?: string[];
        json?: boolean;
        store?: string;
        storePath?: string;
        cwd?: string;
      }
    ) => {
      try {
        const { decideCommand } = await import('../commands/decide.js');
        await decideCommand(slug, options);
      } catch (error) {
        await failWithError(error, { enabled: options.json, fallbackCode: 'decide_error' });
        process.exit(1);
      }
    }
  );
addCwdOption(decideCmd);

// Templates command
program
  .command('templates')
  .description('Show resolved template paths for all artifacts in a schema')
  .option('--schema <name>', `Schema to use (default: ${DEFAULT_SCHEMA})`)
  .option('--json', 'Output as JSON mapping artifact IDs to template paths')
  .action(async (options: TemplatesOptions) => {
    try {
      const { templatesCommand } = await import('../commands/workflow/templates.js');
      await templatesCommand(options);
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

// Schemas command
program
  .command('schemas')
  .description('List available workflow schemas with descriptions')
  .option('--json', 'Output as JSON (for agent use)')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  .action(async (options: SchemasOptions) => {
    try {
      const { schemasCommand } = await import('../commands/workflow/schemas.js');
      await schemasCommand(options);
    } catch (error) {
      await failWithError(error, {
        enabled: options.json,
        payload: { schemas: [], root: null },
        fallbackCode: 'schemas_error',
      });
      process.exit(1);
    }
  });

// New command group with change subcommand
const newCmd = program.command('new').description('Create new items');

newCmd
  .command('change <name>')
  .description('Create a new change directory')
  .option('--description <text>', 'Description to add to README.md')
  .option('--goal <text>', 'Optional goal metadata to store with the change')
  .option('--schema <name>', `Workflow schema to use (default: ${DEFAULT_SCHEMA})`)
  .option('--json', 'Output as JSON')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .addOption(hiddenStorePathOption())
  // Removed options kept registered (hidden) so users get a deliberate
  // explanation instead of a generic unknown-option error.
  .addOption(new Option('--initiative <id>', 'No longer supported').hideHelp())
  .addOption(new Option('--areas <names>', 'No longer supported').hideHelp())
  .action(async (name: string, options: NewChangeOptions) => {
    try {
      const { newChangeCommand } = await import('../commands/workflow/new-change.js');
      await newChangeCommand(name, options);
    } catch (error) {
      await failWithError(error);
      process.exit(1);
    }
  });

// Declared once, for every command that resolves an OpenSpec root. Commands
// that do not resolve a root (completion, version, feedback, init, update,
// store, config, schema, workset) deliberately do not receive it.
registerRootScopedCwdOptions(program);

export { program };

function parseErrorCode(error: CommanderError): string {
  switch (error.code) {
    case 'commander.unknownOption':
      return 'unknown_option';
    case 'commander.unknownCommand':
      return 'unknown_command';
    case 'commander.missingArgument':
    case 'commander.optionMissingArgument':
    case 'commander.missingMandatoryOptionValue':
      return 'missing_argument';
    case 'commander.invalidArgument':
      return 'invalid_argument';
    case 'commander.excessArguments':
      return 'unexpected_argument';
    default:
      return 'parse_error';
  }
}

export function runCli(argv = process.argv): void {
  // Parse-time failures (unknown options/commands, missing or invalid option
  // values) never reach a command action, so they need the same --json
  // single-document contract here as failWithError gives action failures.
  const jsonRequested = argv.includes('--json');
  suppressCommanderStderr = jsonRequested;
  try {
    program.parse(argv);
  } catch (error) {
    if (error instanceof CommanderError) {
      if (error.exitCode === 0) {
        return;
      }
      // Commander already wrote the human message unless --json suppressed it.
      if (!jsonRequested) {
        process.exitCode = error.exitCode || 1;
        return;
      }
      console.log(
        JSON.stringify(
          {
            status: [
              {
                severity: 'error',
                code: parseErrorCode(error),
                message: error.message.replace(/^error:\s*/u, ''),
              },
            ],
          },
          null,
          2
        )
      );
      process.exitCode = 1;
      return;
    }
    // `-C` is validated while Commander parses it, before any command runs and
    // before any partial output exists. Report it with the envelope every root
    // failure uses instead of letting the thrown error escape as a stack trace.
    const diagnostic = (error as { diagnostic?: RootSelectionDiagnostic } | null)?.diagnostic;
    if (!diagnostic || typeof diagnostic.code !== 'string') {
      throw error;
    }
    if (jsonRequested) {
      console.log(JSON.stringify({ status: [diagnostic] }, null, 2));
    } else {
      console.error(`Error: ${diagnostic.message}`);
      if (diagnostic.fix) {
        console.error(`Fix: ${diagnostic.fix}`);
      }
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
