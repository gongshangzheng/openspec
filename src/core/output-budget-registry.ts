import { program } from '../cli/index.js';
import { COMMAND_REGISTRY } from '../cli/command-definitions/registry.js';
import {
  collectInstructionGuidance,
  type InstructionBudgetEntry,
} from './instruction-guidance.js';
import { buildDefaultDynamicInstructionEntries } from './instruction-guidance-registry.js';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));

function runtimeCommand(path: readonly string[]): Command {
  let current: Command = program;
  for (const segment of path) {
    const next = current.commands.find((candidate) => candidate.name() === segment);
    if (!next) throw new Error(`Command '${path.join(' ')}' is not registered.`);
    current = next;
  }
  return current;
}

function renderedHelp(command: Command): string {
  let text = '';
  command.configureOutput({ writeOut: (chunk) => { text += chunk; } });
  command.outputHelp();
  return text;
}

function budgetEntry(
  key: string,
  command: string,
  file: string,
  line: number,
  segments: readonly string[],
  dynamic?: true
): InstructionBudgetEntry {
  return {
    key,
    command,
    source: { root: REPOSITORY_ROOT, file, line },
    segments,
    ...(dynamic ? { dynamic } : {}),
  };
}

export interface DefaultOutputBudgetEntries {
  readonly entries: readonly InstructionBudgetEntry[];
  readonly diagnostics: readonly import('./instruction-guidance.js').InstructionGuidanceDiagnostic[];
}

export async function collectDefaultOutputBudgetEntries(): Promise<DefaultOutputBudgetEntries> {
  const guidance = await collectInstructionGuidance(
    'instructions',
    buildDefaultDynamicInstructionEntries()
  );
  const leafPaths = new Set(COMMAND_REGISTRY.commands.map((definition) => definition.path.join(' ')));
  const groupPaths = [...new Set(COMMAND_REGISTRY.commands.map((definition) => definition.path[0]!))]
    .filter((name) => !leafPaths.has(name))
    .map((path): readonly string[] => [path]);
  const commandPaths = [[], ...groupPaths, ...COMMAND_REGISTRY.commands.map((definition) => definition.path)];
  const helpEntries = commandPaths.map((path, index) => budgetEntry(
    path.length === 0 ? 'help.root' : `help.${path.join('.')}`,
    path.length === 0 ? 'tspec --help' : `tspec ${path.join(' ')} --help`,
    'src/cli/index.ts',
    index + 1,
    [renderedHelp(runtimeCommand(path))]
  ));

  const entries = [
    ...helpEntries,
    ...guidance.budgetEntries,
    ...guidance.contentEntries.map((entry) => ({ ...entry, dynamic: true as const })),
  ];
  return { entries, diagnostics: guidance.diagnostics };
}
