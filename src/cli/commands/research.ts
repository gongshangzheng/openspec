import { InvalidArgumentError, Option, type Command } from 'commander';

import { STORE_OPTION_DESCRIPTION } from './root-option.js';

export interface RegisterResearchCommandHelpers {
  failWithError: (
    error: unknown,
    json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
  ) => Promise<void>;
}

export function registerResearchCommand(
  program: Command,
  helpers: RegisterResearchCommandHelpers
): Command {
  const { failWithError } = helpers;
  const research = program.command('research').description('Read merged Research records');

  const diagnostics = research
    .command('diagnostics')
    .description('Query visible Research structure, closure, invalidation, entities, and scope state')
    .option('--viewer <reader>', 'Authorized reader identity (repeatable)', (value: string, previous: string[] = []) => [...previous, value])
    .option('--entity <uuid>', 'Entity UUID to query', uuidOption('entity'))
    .option('--event <uuid>', 'Event UUID to query', uuidOption('event'))
    .addOption(new Option('--type <type>', 'Filter by entity type').choices(['QUESTION', 'DEF', 'AXIOM', 'HYP', 'EXP', 'OBS', 'LEMMA', 'CONC', 'JUDGMENT']))
    .addOption(new Option('--derived <status>', 'Filter by derived status').choices(['valid', 'pending_review', 'needs_reverification', 'invalid']))
    .addOption(new Option('--relation <kind>', 'Filter entities incident to a relation kind').choices(['FROM', 'ASSUMES', 'BY', 'REFUTES']))
    .option('--scope <scope>', 'Project current world state for one exact scope')
    .option('--closure-root <uuid>', 'Closure root UUID (repeatable)', uuidListOption('closure-root'))
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION);
  diagnostics
    .action(async (options: ResearchDiagnosticsOptions) => {
      try {
        const { researchDiagnosticsCommand } = await import('../../commands/research.js');
        await researchDiagnosticsCommand(options);
      } catch (error) {
        await failWithError(error, {
          enabled: options.json,
          payload: researchDiagnosticsNullShape(),
          fallbackCode: 'research_error',
        });
      }
    });

  return research;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidOption(label: string): (value: string) => string {
  return (value: string) => {
    if (!UUID_PATTERN.test(value)) {
      throw new InvalidArgumentError(`--${label} must be a UUID`);
    }
    return value.toLowerCase();
  };
}

function uuidListOption(label: string): (value: string, previous: string[] | undefined) => string[] {
  return (value: string, previous: string[] | undefined = []) => {
    const parser = uuidOption(label);
    return [...previous, parser(value)];
  };
}

export interface ResearchDiagnosticsOptions {
  viewer?: string[];
  entity?: string;
  event?: string;
  type?: 'QUESTION' | 'DEF' | 'AXIOM' | 'HYP' | 'EXP' | 'OBS' | 'LEMMA' | 'CONC' | 'JUDGMENT';
  derived?: 'valid' | 'pending_review' | 'needs_reverification' | 'invalid';
  relation?: 'FROM' | 'ASSUMES' | 'BY' | 'REFUTES';
  scope?: string;
  closureRoot?: string[];
  json?: boolean;
  store?: string;
  cwd?: string;
}

export function researchDiagnosticsNullShape() {
  return {
    structure: { valid: false, diagnostics: [] },
    closure: { closed: false, roots: [], reasons: [] },
    invalidation: [],
    entities: [],
    scopes: [],
    diagnostics: [],
  };
}
