import { Command } from 'commander';

export interface RegisterMcpCommandHelpers {
  failWithError: (error: unknown) => Promise<void>;
}

/** Register the `openspec mcp` stdio MCP server command. */
export function registerMcpCommand(
  program: Command,
  helpers: RegisterMcpCommandHelpers
): void {
  const { failWithError } = helpers;

  program
    .command('mcp')
    .description('Run the torcho-spec stdio MCP server')
    .action(async () => {
      try {
        const { serveMcpStdio } = await import('../../integrations/mcp/protocol.js');
        await serveMcpStdio();
      } catch (error) {
        await failWithError(error);
        process.exitCode = 1;
      }
    });
}
