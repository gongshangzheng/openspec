import { Command, Option } from 'commander';

/** Add an explicit root-discovery starting directory to a root-scoped command. */
export function addCwdOption(command: Command): Command {
  return command.addOption(new Option(
    '-C, --cwd <dir>',
    'Resolve the OpenSpec root from this directory instead of the process working directory'
  ));
}
