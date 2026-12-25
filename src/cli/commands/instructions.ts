import type { Command } from 'commander';

import {
  instructionPagesCommand,
  shouldRouteInstructionPages,
} from '../../commands/instruction-pages.js';
import { WORKFLOW_ROLES } from '../../commands/workflow/role-contract.js';
import { STORE_OPTION_DESCRIPTION } from './root-option.js';

interface RegisterCommandsOptions {
  failWithError: (
    error: unknown,
    json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
  ) => Promise<void>;
}

interface InstructionCommandOptions {
  change?: string;
  schema?: string;
  store?: string;
  role?: string;
  detail?: string;
  list?: boolean;
  content?: boolean;
  json?: boolean;
}

export function registerInstructionCommand(
  program: Command,
  options: RegisterCommandsOptions
): void {
  program
    .command('instructions [key]')
    .description('List Instruction directories or read a semantic Instruction page')
    .option('--change <id>', 'Change name')
    .option('--schema <name>', 'Schema override (auto-detected from config.yaml)')
    .option('--role <role>', `Execution role for the apply contract card: ${WORKFLOW_ROLES.join(', ')} (default: solo)`)
    .option('--detail <key>', 'Read one instruction detail by stable key')
    .option('--list', 'List immediate visible children')
    .option('--content', 'Read the selected page Markdown content')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(
      async (
        key: string | undefined,
        commandOptions: InstructionCommandOptions
      ) => {
        try {
          if (await shouldRouteInstructionPages(key, commandOptions) === 'pages') {
            await instructionPagesCommand(key, commandOptions);
            return;
          }

          if (commandOptions.role !== undefined) {
            const { resolveWorkflowRole } = await import('../../commands/workflow/role-contract.js');
            resolveWorkflowRole(commandOptions.role);
          }
          const { applyInstructionsCommand, archiveInstructionsCommand, instructionsCommand } =
            await import('../../commands/workflow/instructions.js');
          if (key === 'apply') {
            await applyInstructionsCommand(commandOptions);
          } else if (key === 'archive') {
            await archiveInstructionsCommand(commandOptions);
          } else {
            await instructionsCommand(key, commandOptions);
          }
        } catch (error) {
          await options.failWithError(error, {
            enabled: commandOptions.json,
            fallbackCode: 'change_error',
          });
          process.exit(1);
        }
      }
    );
}
