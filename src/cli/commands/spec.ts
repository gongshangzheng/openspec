import { Command } from 'commander';
import { STORE_OPTION_DESCRIPTION, hiddenStorePathOption } from './root-option.js';
import type { ShowOptions } from '../../commands/spec.js';

export function registerSpecCommand(rootProgram: Command): Command {
  const specCommand = rootProgram
    .command('spec')
    .description('Manage and view torcho-spec specifications');

  specCommand
    .command('show [spec-id]')
    .description('Display a specific specification')
    .option('--json', 'Output as JSON')
    .option('--requirements', 'JSON only: Show only requirements (exclude scenarios)')
    .option('--no-scenarios', 'JSON only: Exclude scenario content')
    .option('-r, --requirement <id>', 'JSON only: Show specific requirement by ID (1-based)')
    .option('--no-interactive', 'Disable interactive prompts')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .addOption(hiddenStorePathOption())
    .action(async (specId: string | undefined, options: ShowOptions & { noInteractive?: boolean; store?: string; storePath?: string }) => {
      const { specShowCommand } = await import('../../commands/spec.js');
      await specShowCommand(specId, options);
    });

  specCommand
    .command('list')
    .description('List all available specifications')
    .option('--json', 'Output as JSON')
    .option('--long', 'Show id and title with counts')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .addOption(hiddenStorePathOption())
    .action(async (options: { json?: boolean; long?: boolean; store?: string; storePath?: string }) => {
      const { specListCommand } = await import('../../commands/spec.js');
      await specListCommand(options);
    });

  specCommand
    .command('validate [spec-id]')
    .description('Validate specifications')
    .option('--all', 'Validate all specs')
    .option('--report <full|findings>', 'Select bulk report content: full|findings; combine with --json for JSON')
    .option('--strict', 'Enable strict validation mode')
    .option('--full', 'Bypass incremental validation cache and run all applicable checkers')
    .option('--json', 'Output validation results as JSON')
    .option('--concurrency <n>', 'Max concurrent validations (defaults to env TSPEC_CONCURRENCY or 6)')
    .option('--no-interactive', 'Disable interactive prompts')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .addOption(hiddenStorePathOption())
    .action(async (specId: string | undefined, options: { all?: boolean; report?: string; strict?: boolean; full?: boolean; json?: boolean; noInteractive?: boolean; concurrency?: string; store?: string; storePath?: string }) => {
      const { ValidateCommand } = await import('../../commands/validate.js');
      await new ValidateCommand().execute(specId, {
        domain: 'spec',
        specs: options.all,
        report: options.report,
        strict: options.strict,
        full: options.full,
        json: options.json,
        noInteractive: options.noInteractive,
        concurrency: options.concurrency,
        store: options.store,
        storePath: options.storePath,
      });
    });

  specCommand
    .command('search <query>')
    .description('Search specifications for a symbol, error code, or keyword')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .addOption(hiddenStorePathOption())
    .action(async (query: string, options: { json?: boolean; store?: string; storePath?: string }) => {
      const { specSearchCommand } = await import('../../commands/spec.js');
      await specSearchCommand(query, options);
    });

  return specCommand;
}
