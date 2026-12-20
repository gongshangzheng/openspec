import type { FlagDefinition } from './types.js';

/**
 * Common flags used across multiple commands.
 */
export const COMMON_FLAGS = {
  json: {
    name: 'json',
    description: 'Output as JSON',
  } as FlagDefinition,
  jsonValidation: {
    name: 'json',
    description: 'Output validation results as JSON',
  } as FlagDefinition,
  strict: {
    name: 'strict',
    description: 'Enable strict validation mode',
  } as FlagDefinition,
  noInteractive: {
    name: 'no-interactive',
    description: 'Disable interactive prompts',
  } as FlagDefinition,
  type: {
    name: 'type',
    description: 'Specify item type when ambiguous',
    takesValue: true,
    values: ['change', 'spec'],
  } as FlagDefinition,
  store: {
    name: 'store',
    description:
      "Store id to use as the torcho-spec root (a store is a standalone torcho-spec repo you've registered)",
    takesValue: true,
  } as FlagDefinition,
  // Root-scoped commands declare this through addCwdOption; the registry reads
  // the same definition, so help text and completion suggestions cannot drift.
  cwd: {
    name: 'cwd',
    short: 'C',
    description:
      'Resolve the torcho-spec root from this directory instead of the process working directory',
    takesValue: true,
  } as FlagDefinition,
} as const;
