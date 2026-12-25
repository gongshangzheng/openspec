import { Command } from 'commander';
import { STORE_OPTION_DESCRIPTION } from './root-option.js';

export interface RegisterGraphCommandHelpers {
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
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .option('--torcho-core <path>', 'Absolute path of the installed torcho-core executable fixed at startup');
  graph.action(async (change: string | undefined, options: { change?: string; depth?: string; maxNodes?: string; torchoCore?: string }) => {
    try {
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
