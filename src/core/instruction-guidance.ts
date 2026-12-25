import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { WorkflowRole } from '../commands/workflow/role-contract.js';
import { FileSystemUtils } from '../utils/file-system.js';
import {
  collectInstructionRegistry,
  type InstructionIndexEntry,
} from './instruction-registry.js';

export interface InstructionGuidanceSource {
  readonly root: string;
  readonly file: string;
  readonly line?: number;
}

export interface DynamicInstructionEntry {
  readonly key: string;
  readonly command: string;
  readonly source: InstructionGuidanceSource;
  readonly segments: readonly string[];
}

export interface InstructionBudgetEntry {
  readonly key: string;
  readonly command: string;
  readonly source: InstructionGuidanceSource;
  readonly segments: readonly string[];
  readonly dynamic?: true;
}

export interface InstructionBudgetViolation {
  readonly entry: InstructionBudgetEntry;
  readonly words: number;
  readonly characters: number;
  readonly budget: number;
}

export interface InstructionGuidanceDiagnostic {
  readonly code:
    | 'dynamic_instruction_binding_missing'
    | 'dynamic_instruction_key_missing'
    | 'dynamic_instruction_key_duplicate'
    | 'invalid_dynamic_instruction_binding'
    | import('./instruction-registry.js').InstructionDiagnostic['code'];
  readonly path: string;
  readonly line?: number;
  readonly message: string;
}

export interface InstructionGuidanceSummary {
  readonly dynamicEntries: readonly DynamicInstructionEntry[];
  readonly budgetEntries: readonly InstructionBudgetEntry[];
  readonly diagnostics: readonly InstructionGuidanceDiagnostic[];
}

export const DEFAULT_INSTRUCTION_SOURCE_ROOT = fileURLToPath(
  new URL('../../instructions/', import.meta.url)
);

/** Candidate from the cli-instruction-registry proposal; mixed-language policy is not frozen. */
export const CANDIDATE_ENGLISH_WORD_BUDGET = 30;

export function instructionKeyFromSource(source: InstructionGuidanceSource): string {
  const relative = FileSystemUtils.toPosixPath(path.relative(source.root, source.file));
  return `${relative}${source.line ? `:${source.line}` : ''}`;
}

export function instructionBudgetText(entry: InstructionBudgetEntry): string {
  return entry.segments.join('\n');
}

export function countEnglishWhitespaceWords(text: string): number {
  return text.trim().split(/\s+/u).filter(Boolean).length;
}

export function findInstructionBudgetViolations(
  entries: readonly InstructionBudgetEntry[],
  budget = CANDIDATE_ENGLISH_WORD_BUDGET
): InstructionBudgetViolation[] {
  return entries
    .map((entry) => ({
      entry,
      text: instructionBudgetText(entry),
      words: countEnglishWhitespaceWords(instructionBudgetText(entry)),
      characters: instructionBudgetText(entry).length,
    }))
    .filter((violation) => violation.words > budget)
    .map(({ entry, words, characters }) => ({ entry, words, characters, budget }));
}

export function formatInstructionBudgetWarning(violation: InstructionBudgetViolation): string {
  const { key, command, source } = violation.entry;
  return (
    `[instruction-budget] ${key} (${command}) at ${instructionKeyFromSource(source)}: ` +
    `${violation.words} English whitespace words, ${violation.characters} characters ` +
    `(candidate English threshold ${violation.budget}; mixed-language policy deferred).` +
    ' Move non-essential explanation into the on-demand `--content` page.'
  );
}

export function roleContractInstructionKey(role: WorkflowRole): string {
  return `role-contract.${role}`;
}

function dynamicBindingFromPage(page: InstructionIndexEntry): string | undefined {
  return page.dynamicInstruction;
}

export async function collectInstructionGuidance(
  sourceRoot: string,
  dynamicEntries: readonly DynamicInstructionEntry[]
): Promise<InstructionGuidanceSummary> {
  const registry = await collectInstructionRegistry(sourceRoot);
  const diagnostics: InstructionGuidanceDiagnostic[] = registry.diagnostics.map((diagnostic) => ({
    code: diagnostic.code,
    path: diagnostic.path,
    ...(diagnostic.line ? { line: diagnostic.line } : {}),
    message: diagnostic.message,
  }));
  const dynamicKeys = new Map<string, DynamicInstructionEntry>();
  for (const entry of dynamicEntries) {
    if (dynamicKeys.has(entry.key)) {
      diagnostics.push({
        code: 'dynamic_instruction_key_duplicate',
        path: instructionKeyFromSource(entry.source),
        ...(entry.source.line ? { line: entry.source.line } : {}),
        message: `Dynamic Instruction key '${entry.key}' is registered more than once.`,
      });
      continue;
    }
    dynamicKeys.set(entry.key, entry);
  }

  for (const page of registry.pages.values()) {
    const binding = dynamicBindingFromPage(page);
    if (binding === undefined) {
      continue;
    }
    if (!dynamicKeys.has(binding)) {
      diagnostics.push({
        code: 'dynamic_instruction_binding_missing',
        path: page.relativePath,
        line: page.line,
        message: `Instruction page '${page.key}' binds dynamicInstruction '${binding}', which is not registered.`,
      });
    }
  }

  for (const [key, entry] of dynamicKeys) {
    const page = registry.pages.get(key);
    if (!page) {
      diagnostics.push({
        code: 'dynamic_instruction_key_missing',
        path: instructionKeyFromSource(entry.source),
        ...(entry.source.line ? { line: entry.source.line } : {}),
        message: `Dynamic Instruction key '${key}' has no Markdown description page.`,
      });
      continue;
    }
    if (dynamicBindingFromPage(page) !== key) {
      diagnostics.push({
        code: 'invalid_dynamic_instruction_binding',
        path: page.relativePath,
        line: page.line,
        message: `Instruction page '${page.key}' must declare dynamicInstruction '${key}'.`,
      });
    }
  }

  const dynamicBudgetEntries: InstructionBudgetEntry[] = [...dynamicKeys.values()].map((entry) => ({
    ...entry,
    dynamic: true,
  }));
  const staticBudgetEntries = [...registry.pages.entries()]
    .filter(
      ([, page]) => page.dynamicInstruction === undefined && page.visibility === 'public'
    )
    .map(([key, page]): InstructionBudgetEntry => ({
      key,
      command: `tspec instructions ${key}`,
      source: {
        root: registry.root,
        file: page.path,
        line: page.line,
      },
      segments: [page.description],
    }));
  const budgetEntries = [...dynamicBudgetEntries, ...staticBudgetEntries];

  return { dynamicEntries: [...dynamicKeys.values()], budgetEntries, diagnostics };
}

export function readInstructionGuidanceRegistry(
  root: string,
  dynamicEntries: readonly DynamicInstructionEntry[]
): Promise<InstructionGuidanceSummary> {
  return collectInstructionGuidance(path.join(root, 'instructions'), dynamicEntries);
}

export function groupInstructionBudgetEntriesByCommand(
  entries: readonly InstructionBudgetEntry[]
): Map<string, InstructionBudgetEntry[]> {
  const grouped = new Map<string, InstructionBudgetEntry[]>();
  for (const entry of entries) {
    const commandEntries = grouped.get(entry.command) ?? [];
    commandEntries.push(entry);
    grouped.set(entry.command, commandEntries);
  }
  return grouped;
}
