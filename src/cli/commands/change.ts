import { Command } from 'commander';
import { STORE_OPTION_DESCRIPTION, hiddenStorePathOption } from './root-option.js';

export interface RegisterChangeCommandHelpers {
  failWithError: (
    error: unknown,
    json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
  ) => Promise<void>;
}

export function registerChangeCommand(program: Command, helpers: RegisterChangeCommandHelpers): Command {
  const { failWithError } = helpers;
  const change = program
    .command('change')
    .description('Manage torcho-spec change proposals');

  change
    .command('list')
    .description('List active and archived changes')
    .option('--archived', 'Show only archived changes')
    .option('--all', 'Show both active and archived changes')
    .option('--sort <order>', 'Sort order: "recent" (default) or "name"', 'recent')
    .option('--json', 'Output as JSON (for programmatic use)')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .addOption(hiddenStorePathOption())
    .action(async (options?: { archived?: boolean; all?: boolean; sort?: string; json?: boolean; store?: string; storePath?: string }) => {
      try {
        const { listCommand } = await import('../../commands/list.js');
        await listCommand(options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { changes: [], root: null },
          fallbackCode: 'list_error',
        });
        process.exitCode = 1;
      }
    });

  change
    .command('show [change-name]')
    .description('Show a change proposal in JSON or markdown format')
    .option('--json', 'Output as JSON')
    .option('--deltas-only', 'Show only deltas (JSON only)')
    .option('--requirements-only', 'Alias for --deltas-only (deprecated)')
    .option('--diff', 'Show per-requirement diffs for delta specs')
    .option('--no-interactive', 'Disable interactive prompts')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .addOption(hiddenStorePathOption())
    .action(async (changeName?: string, options?: { json?: boolean; deltasOnly?: boolean; requirementsOnly?: boolean; diff?: boolean; noInteractive?: boolean; store?: string; storePath?: string }) => {
      try {
        const { ShowCommand } = await import('../../commands/show.js');
        await new ShowCommand().execute(changeName, options ?? {});
      } catch (error) {
        await failWithError(error, { enabled: options?.json, fallbackCode: 'show_error' });
        process.exitCode = 1;
      }
    });

  change
    .command('validate [change-name]')
    .description('Validate change proposals')
    .option('--all', 'Validate all active changes')
    .option('--archived', 'Validate that archived changes have all tasks completed (for pre-commit linting)')
    .option('--report <full|findings>', 'Select bulk report content: full|findings; combine with --json for JSON')
    .option('--strict', 'Enable strict validation mode')
    .option('--full', 'Bypass incremental validation cache and run all applicable checkers')
    .option('--json', 'Output validation results as JSON')
    .option('--concurrency <n>', 'Max concurrent validations (defaults to env TSPEC_CONCURRENCY or 6)')
    .option('--no-interactive', 'Disable interactive prompts')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .addOption(hiddenStorePathOption())
    .action(async (changeName?: string, options?: { all?: boolean; archived?: boolean; report?: string; strict?: boolean; full?: boolean; json?: boolean; noInteractive?: boolean; concurrency?: string; store?: string; storePath?: string }) => {
      try {
        const { ValidateCommand } = await import('../../commands/validate.js');
        await new ValidateCommand().execute(changeName, {
          domain: 'change',
          changes: options?.all,
          archived: options?.archived,
          report: options?.report,
          strict: options?.strict,
          full: options?.full,
          json: options?.json,
          noInteractive: options?.noInteractive,
          concurrency: options?.concurrency,
          store: options?.store,
          storePath: options?.storePath,
        });
      } catch (error) {
        await failWithError(error, { enabled: options?.json, fallbackCode: 'validate_error' });
        process.exitCode = 1;
      }
    });

  return change;
}
