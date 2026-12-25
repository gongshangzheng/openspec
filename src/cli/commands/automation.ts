import type { Command } from 'commander';

import { STORE_OPTION_DESCRIPTION } from './root-option.js';
import type { AutomationListOptions, AutomationShowOptions } from '../../commands/automation.js';

export interface RegisterAutomationCommandHelpers {
  failWithError: (
    error: unknown,
    json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
  ) => Promise<void>;
}

export function registerAutomationCommand(
  program: Command,
  helpers: RegisterAutomationCommandHelpers
): Command {
  const { failWithError } = helpers;
  const automation = program
    .command('automation')
    .description('List and inspect torcho-spec automations');

  automation
    .command('list')
    .description('List all automations under automations/')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (options: AutomationListOptions) => {
      try {
        const { automationListCommand } = await import('../../commands/automation.js');
        await automationListCommand(options);
      } catch (error) {
        await failWithError(error, {
          enabled: options.json,
          payload: { automations: [], root: null },
          fallbackCode: 'automation_error',
        });
      }
    });

  automation
    .command('show <auto-id>')
    .description('Display an automation definition')
    .option('--full', 'Expand root and node properties')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (autoId: string, options: AutomationShowOptions) => {
      try {
        const { automationShowCommand } = await import('../../commands/automation.js');
        await automationShowCommand(autoId, options);
      } catch (error) {
        await failWithError(error, {
          enabled: options.json,
          payload: { automation: null },
          fallbackCode: 'automation_error',
        });
      }
    });

  return automation;
}
