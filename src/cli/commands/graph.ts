import { Command, Option } from 'commander';
import { COMMON_FLAGS } from '../../core/completions/shared-flags.js';

export interface RegisterGraphCommandHelpers {
  hiddenStorePathOption: () => Option;
  failWithError: (error: unknown) => Promise<void>;
}

export function registerGraphCommand(program: Command, helpers: RegisterGraphCommandHelpers): void {
  const graph = program.command('graph [change]').description('Open a read-only live task graph');
  graph
    .option('--change <id>', 'Change name (same as the positional argument)')
    .option('--port <n>', 'HTTP port (default: 4317)')
    .option('--depth <n>', 'Expansion depth, counting the top level as 1')
    .option('--max-nodes <n>', 'Maximum visible nodes (1-5000; default 400)')
    .option('--no-open', 'Do not open the browser')
    .option('--format <format>', 'File output format (not available with --serve)')
    .option('--output <file>', 'Output file (not available with --serve)')
    .option('--json', 'JSON output (not available with --serve)')
    .option('--store <id>', COMMON_FLAGS.store.description)
    .addOption(helpers.hiddenStorePathOption());
  graph.action(async (change: string | undefined, options: { change?: string; format?: string; output?: string; json?: boolean; depth?: string; maxNodes?: string }) => {
    try {
      if (options.format !== undefined || options.output !== undefined || options.json) {
        throw new Error('--serve cannot be combined with --format, --output, or --json.');
      }
      if (change && options.change && change !== options.change) {
        throw new Error('The positional change and --change must name the same change.');
      }
      const { graphCommand } = await import('../../commands/graph.js');
      await graphCommand({ ...options, change: options.change ?? change });
    } catch (error) {
      await helpers.failWithError(error);
      process.exitCode = 1;
    }
  });
}
