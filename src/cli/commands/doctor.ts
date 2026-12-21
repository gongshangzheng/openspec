import { Command } from 'commander';
import { STORE_OPTION_DESCRIPTION, hiddenStorePathOption } from './root-option.js';
import type { DoctorOptions } from '../../commands/doctor.js';

export function registerDoctorCommand(program: Command): void {
  program
    .command('doctor')
    .description('Report relationship health and working context for the resolved torcho-spec root')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .addOption(hiddenStorePathOption())
    .option('--json', 'Output as JSON')
    .option('--code-workspace <path>', 'Also write a VS Code workspace file for the set')
    .option('--force', 'Overwrite an existing --code-workspace file')
    .action(async (options: DoctorOptions) => {
      const { doctorCommand } = await import('../../commands/doctor.js');
      await doctorCommand(options);
    });
}
