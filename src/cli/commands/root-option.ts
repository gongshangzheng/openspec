import path from 'node:path';
import { statSync } from 'node:fs';
import { Command, Option } from 'commander';

import { COMMON_FLAGS } from '../../core/completions/shared-flags.js';
import type { RootSelectionDiagnostic } from '../../core/root-selection.js';

/**
 * Every command that resolves an OpenSpec root declares `-C, --cwd <dir>`, and
 * every command that does not resolve a root (`completion`, `version`,
 * `feedback`, `init`, `update`, `store`, `config`, `schema`, `workset`, ...)
 * must not declare it. This list is the CLI half of that contract; the
 * completion registry is the other half, and the registry parity test fails
 * when the two disagree.
 */
export const ROOT_SCOPED_COMMAND_PATHS = [
  'list',
  'show',
  'status',
  'instructions',
  'validate',
  'sync',
  'archive',
  'schemas',
  'new change',
  'view',
  'context',
  'doctor',
  'graph',
  'decide',
] as const;

/**
 * Raised while Commander parses `-C` when the value is not an existing
 * directory. It carries the resolver's diagnostic envelope, so `--json` runs
 * still print one parseable status document and human runs still get the
 * pasteable fix.
 */
export class CwdOptionError extends Error {
  readonly diagnostic: RootSelectionDiagnostic;

  constructor(dir: string) {
    const message = `The --cwd path is not an existing directory: ${dir}`;
    super(message);
    this.name = 'CwdOptionError';
    this.diagnostic = {
      severity: 'error',
      code: 'invalid_cwd',
      message,
      target: 'openspec.root',
      fix: 'Rerun with -C <existing-directory>.',
    };
  }
}

function isExistingDirectory(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw error;
    }
    return false;
  }
}

/**
 * Validate the `-C` value and enter it. `-C` names the directory the command
 * starts from (the `git -C` meaning), so the process working directory becomes
 * that start path before any command code reads a root, a relative path, or a
 * `store:` pointer. Commands that resolve the root themselves from the working
 * directory therefore honour the option without threading it through.
 */
function enterStartDirectory(value: string): string {
  const dir = path.resolve(value);
  if (!isExistingDirectory(dir)) {
    throw new CwdOptionError(dir);
  }
  process.chdir(dir);
  return dir;
}

/** Add the root-discovery starting directory to a root-scoped command. */
export function addCwdOption(command: Command): Command {
  if (command.options.some((option) => option.long === '--cwd')) {
    return command;
  }
  return command.addOption(
    new Option('-C, --cwd <dir>', COMMON_FLAGS.cwd.description).argParser(enterStartDirectory)
  );
}

function findCommand(program: Command, commandPath: string): Command | undefined {
  let current: Command | undefined = program;
  for (const segment of commandPath.split(' ')) {
    current = current?.commands.find((child) => child.name() === segment);
    if (!current) {
      return undefined;
    }
  }
  return current;
}

/**
 * Declare `-C, --cwd <dir>` on every registered root-scoped command, once, at
 * CLI assembly time. A root-scoped command that is missing from the list is a
 * drift bug: fail loudly instead of shipping a command without the option.
 */
export function registerRootScopedCwdOptions(program: Command): void {
  for (const commandPath of ROOT_SCOPED_COMMAND_PATHS) {
    const command = findCommand(program, commandPath);
    if (!command) {
      throw new Error(
        `Root-scoped command "${commandPath}" is not registered; ROOT_SCOPED_COMMAND_PATHS must list every command that resolves an OpenSpec root.`
      );
    }
    addCwdOption(command);
  }
}
