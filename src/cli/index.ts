import { Command, CommanderError } from 'commander';
import { resolvePlanningDir } from '../core/project-dir.js';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync, promises as fs } from 'fs';
import type { ArchiveOptions } from '../core/archive.js';
import type { FsmListOptions, FsmShowOptions } from '../commands/fsm.js';
import { registerSpecCommand } from './commands/spec.js';
import { registerChangeCommand } from './commands/change.js';
import { registerConfigCommand } from './commands/config.js';
import { registerSchemaCommand } from './commands/schema.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { registerInstructionCommand } from './commands/instructions.js';
import { registerTaskCommand } from './commands/task.js';
import { registerGraphCommand } from './commands/graph.js';
import { registerAutomationCommand } from './commands/automation.js';
import { registerResearchCommand } from './commands/research.js';
import {
  getRootDiscoveryMetadata,
  getScopeDiscoveryMetadata,
  installDefinitionHelp,
} from './command-definitions/derive.js';
import { COMMAND_REGISTRY } from './command-definitions/registry.js';
import {
  STORE_OPTION_DESCRIPTION,
  addCwdOption,
  registerRootScopedCwdOptions,
} from './commands/root-option.js';
import { DEFAULT_SCHEMA } from '../commands/workflow/default-schema.js';
import type {
  StatusOptions,
  TemplatesOptions,
  SchemasOptions,
} from '../commands/workflow/index.js';
import type { RootSelectionDiagnostic } from '../core/root-selection.js';

// Startup cost: every command's implementation, and the packages it uses,
// loads with `await import()` inside its action. This module and
// ./commands/ only define commands (names, options, help), so `--version`,
// `--help`, and each command load no other command's implementation.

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
 * For example: 'change list' -> 'change:list'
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
 *   (`tspec status --json`) → `optsWithGlobals().json`
 * - a residual arg on a permissive group that never declares the option
 *   (`tspec change list --json`, which detects it from `command.args`) → `args`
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

  // Show first-run telemetry notice (if not seen). It's written to stderr, so it
  // never pollutes stdout — but --json runs still defer it (see isJsonRun) so the
  // very first invocation stays free of any incidental output on either stream.
  const commandPath = getCommandPath(actionCommand);
  const { maybeShowTelemetryNotice, trackCommand } = await import('../telemetry/index.js');
  await maybeShowTelemetryNotice({ silent: isJsonRun(actionCommand) });

  // Track command execution (use actionCommand to get the actual subcommand)
  await trackCommand(commandPath, version);
});

// Release telemetry after the command completes, without waiting on it
program.hook('postAction', async () => {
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
  .command('sync [change-name]')
  .description('Sync delta specs from an active change to main specs')
  .option('--json', 'Output as JSON')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .action(async (changeName?: string, options?: { json?: boolean; store?: string }) => {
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
registerChangeCommand(program, { failWithError });

const fsmCmd = program
  .command('fsm')
  .description('List and inspect torcho-spec state machines');

fsmCmd
  .command('list')
  .description('List all state machines under fsms/')
  .option('--change <id>', 'Read only the FSMs in this change')
  .option('--json', 'Output as JSON')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .action(async (options: FsmListOptions) => {
    try {
      const { fsmListCommand } = await import('../commands/fsm.js');
      await fsmListCommand(options);
    } catch (error) {
      await failWithError(error, { enabled: options.json, fallbackCode: 'fsm_error' });
      process.exitCode = 1;
    }
  });

fsmCmd
  .command('show <slug>')
  .description('Display a state machine and optionally filter by state or event (intersected when both are set)')
  .option('--change <id>', 'Read only the FSM in this change')
  .option('--state <id>', 'Filter transitions and state info by state ID')
  .option('--event <name>', 'Filter transitions and referenced states by event name')
  .option('--json', 'Output as JSON')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
  .action(async (slug: string, options: FsmShowOptions) => {
    try {
      const { fsmShowCommand } = await import('../commands/fsm.js');
      await fsmShowCommand(slug, options);
    } catch (error) {
      await failWithError(error, { enabled: options.json, fallbackCode: 'fsm_error' });
      process.exitCode = 1;
    }
  });

registerAutomationCommand(program, { failWithError });

registerConfigCommand(program);
registerSchemaCommand(program);
registerDoctorCommand(program);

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

registerInstructionCommand(program, { failWithError });

registerTaskCommand(program, { failWithError });
registerGraphCommand(program, { failWithError });
registerResearchCommand(program, { failWithError });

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
  .option('--decider <role>', 'Decider role recording resolution (planner_or_coordinator or human)')
  .option('--needs-you-id <id>', 'Needs you item identifier for escalated decision replay')
  .option('--json', 'Output as JSON')
  .option('--store <id>', STORE_OPTION_DESCRIPTION)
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
        decider?: string;
        needsYouId?: string;
        json?: boolean;
        store?: string;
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

// Declared once, for every command that resolves an OpenSpec root. Commands
// that do not resolve a root (version, feedback, init, update, config, schema)
// deliberately do not receive it.
registerRootScopedCwdOptions(program);
installDefinitionHelp(program);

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

function missingChangeFix(error: CommanderError, argv: string[]): string | undefined {
  if (
    error.code !== 'commander.missingMandatoryOptionValue' ||
    !error.message.includes("required option '--change <id>' not specified")
  ) {
    return undefined;
  }
  const args = argv.slice(2).map((token) => (/\s/u.test(token) ? JSON.stringify(token) : token));
  const sepIndex = args.indexOf('--');
  const fixedArgs =
    sepIndex === -1
      ? [...args, '--change', '<name>']
      : [...args.slice(0, sepIndex), '--change', '<name>', ...args.slice(sepIndex)];
  return `Re-run with --change <name>: ${['tspec', ...fixedArgs].join(' ')}`;
}

function commandParseFix(error: CommanderError, argv: string[]): string | undefined {
  const changeFix = missingChangeFix(error, argv);
  if (changeFix) return changeFix;
  if (
    error.code === 'commander.unknownOption' &&
    /unknown option ['"]--diff['"]/u.test(error.message)
  ) {
    const tokens = commandOperands(argv);
    if (tokens[0] === 'change' && tokens[1] === 'show') {
      return 'Use `tspec spec diff <capability> --change <slug>` instead of `change show --diff`.';
    }
  }
  return undefined;
}

function parseErrorFix(error: CommanderError): string {
  switch (error.code) {
    case 'commander.unknownCommand':
      return 'Run `tspec --help` and select a registered command path.';
    case 'commander.unknownOption':
      return 'Run `tspec <command> --help` and use a registered option.';
    case 'commander.missingArgument':
    case 'commander.optionMissingArgument':
    case 'commander.missingMandatoryOptionValue':
      return 'Run `tspec <command> --help` and supply the required argument or option value.';
    case 'commander.invalidArgument':
      return 'Run `tspec <command> --help` and use a valid option value.';
    case 'commander.excessArguments':
      return 'Run `tspec <command> --help` and remove operands that are not in its usage.';
    default:
      return 'Run `tspec <command> --help` for the supported usage.';
  }
}

function isQuickChangeInvocation(argv: string[]): boolean {
  const tokens: string[] = [];
  const args = argv.slice(2);
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (token === '--') break;
    if (token.startsWith('-')) {
      if (['-C', '--cwd', '--store', '--summary', '--spec', '--fsm'].includes(token)) {
        index++;
      }
      continue;
    }
    tokens.push(token);
    if (tokens.length === 2) break;
  }
  return tokens[0] === 'change' && tokens[1] === 'quick';
}

function assertRemovedNewCommand(argv: string[]): void {
  const rootOptions = new Set(['--no-color', '-h', '--help', '-V', '--version']);
  let firstOperand: string | undefined;
  for (let index = 2; index < argv.length; index++) {
    const token = argv[index];
    if (token === '--') {
      firstOperand = argv[index + 1];
      break;
    }
    if (rootOptions.has(token)) {
      if (['-h', '--help', '-V', '--version'].includes(token)) {
        return;
      }
      continue;
    }
    if (token.startsWith('-')) {
      return;
    }
    firstOperand = token;
    break;
  }
  if (!firstOperand || firstOperand === 'help') {
    return;
  }
  if (firstOperand === 'new') {
    program.error(`error: unknown command '${firstOperand}'`, {
      code: 'commander.unknownCommand',
    });
  }
}

function commandOperands(argv: string[]): string[] {
  const operands: string[] = [];
  for (let index = 2; index < argv.length; index++) {
    const token = argv[index]!;
    if (token === '--') {
      const operand = argv[index + 1];
      if (operand) operands.push(operand);
      break;
    }
    if (token === '-C' || token === '--cwd' || token === '--store') {
      index++;
      continue;
    }
    if (token.startsWith('-')) continue;
    operands.push(token);
  }
  return operands;
}

function assertKnownCommandPath(argv: string[]): void {
  if (!argv.includes('--help') && !argv.includes('-h')) return;
  const tokens = commandOperands(argv);
  let current: Command = program;
  const consumed: string[] = [];
  for (const token of tokens) {
    const next = current.commands.find((command) => command.name() === token);
    if (!next) {
      if (current.commands.length > 0) {
        program.error(
          `error: unknown command '${[...consumed, token].join(' ')} --help'`,
          { code: 'commander.unknownCommand' }
        );
      }
      return;
    }
    consumed.push(token);
    current = next;
  }
}

export function runCli(argv = process.argv): void {
  // Parse-time failures (unknown options/commands, missing or invalid option
  // values) never reach a command action, so they need the same --json
  // single-document contract here as failWithError gives action failures.
  const rawArgs = argv.slice(2);
  const stopAt = rawArgs.indexOf('--');
  const flagArgs = stopAt === -1 ? rawArgs : rawArgs.slice(0, stopAt);
  const jsonRequested = flagArgs.includes('--json');
  const helpRequested = flagArgs.includes('--help') || flagArgs.includes('-h');
  suppressCommanderStderr = jsonRequested;
  try {
    // Commander prints help before validating an unknown path, so both root
    // and domain rejection happen before parse.
    assertRemovedNewCommand(argv);
    assertKnownCommandPath(argv);
    if (jsonRequested && helpRequested) {
      const tokens = commandOperands(argv);
      if (tokens.length === 0) {
        console.log(JSON.stringify(getRootDiscoveryMetadata(), null, 2));
        return;
      }
      if (tokens.length === 1) {
        const metadata = getScopeDiscoveryMetadata(tokens[0]!);
        if (metadata) {
          console.log(JSON.stringify(metadata, null, 2));
          return;
        }
      }
    }
    program.parse(argv);
  } catch (error) {
    if (error instanceof CommanderError) {
      if (error.exitCode === 0) {
        return;
      }
      // Commander already wrote the human message unless --json suppressed it.
      const customFix = commandParseFix(error, argv);
      if (!jsonRequested) {
        if (customFix) {
          console.error(`Fix: ${customFix}`);
        }
        process.exitCode = error.exitCode || 1;
        return;
      }
      const quickDiagnostic = {
        severity: 'error',
        code: parseErrorCode(error),
        message: error.message.replace(/^error:\s*/u, ''),
        fix: customFix ?? parseErrorFix(error),
      };
      const payload = isQuickChangeInvocation(argv)
        ? {
            change: null,
            artifacts: [],
            skipSpecs: false,
            applied: false,
            sync: null,
            archive: null,
            root: null,
            status: [quickDiagnostic],
          }
        : { status: [quickDiagnostic] };
      console.log(JSON.stringify(payload, null, 2));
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
