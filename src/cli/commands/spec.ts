import { Command } from 'commander';
import { STORE_OPTION_DESCRIPTION } from './root-option.js';
import type { ShowOptions } from '../../commands/spec.js';

export function registerSpecCommand(rootProgram: Command): Command {
  const specCommand = rootProgram
    .command('spec')
    .description('Manage and view torcho-spec specifications');

  specCommand
    .command('show [spec-id]')
    .description('Display a specific specification')
    .option('--json', 'Output as JSON')
    .option('--req <name>', 'Expand one requirement by exact name')
    .option('--no-interactive', 'Disable interactive prompts')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (specId: string | undefined, options: ShowOptions & { noInteractive?: boolean; store?: string }) => {
      const { specShowCommand } = await import('../../commands/spec.js');
      await specShowCommand(specId, options);
    });

  specCommand
    .command('list')
    .description('List all available specifications')
    .option('--json', 'Output as JSON')
    .option('--long', 'Show id and title with counts')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (options: { json?: boolean; long?: boolean; store?: string }) => {
      const { specListCommand } = await import('../../commands/spec.js');
      await specListCommand(options);
    });

  specCommand
    .command('validate [spec-id]')
    .description('Validate specifications')
    .option('--all', 'Validate all specs')
    .option('--report <full|findings>', 'Select bulk report content: full|findings; combine with --json for JSON')
    .option('--strict', 'Enable strict validation mode')
    .option('--json', 'Output validation results as JSON')
    .option('--concurrency <n>', 'Max concurrent validations (defaults to env TSPEC_CONCURRENCY or 6)')
    .option('--no-interactive', 'Disable interactive prompts')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (specId: string | undefined, options: { all?: boolean; report?: string; strict?: boolean; json?: boolean; noInteractive?: boolean; concurrency?: string; store?: string }) => {
      const { ValidateCommand } = await import('../../commands/validate.js');
      await new ValidateCommand().execute(specId, {
        domain: 'spec',
        specs: options.all,
        report: options.report,
        strict: options.strict,
        json: options.json,
        noInteractive: options.noInteractive,
        concurrency: options.concurrency,
        store: options.store,
      });
    });

  specCommand
    .command('search <query>')
    .description('Search specifications for a symbol, error code, or keyword')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (query: string, options: { json?: boolean; store?: string }) => {
      const { specSearchCommand } = await import('../../commands/spec.js');
      await specSearchCommand(query, options);
    });

  specCommand
    .command('diff <capability>')
    .description('Diff one capability between a change delta spec and the main spec')
    .requiredOption('--change <id>', 'Change name')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (capability: string, options: { change: string; json?: boolean; store?: string }) => {
      const { specDiffCommand } = await import('../../commands/spec.js');
      await specDiffCommand(capability, options);
    });

  return specCommand;
}
