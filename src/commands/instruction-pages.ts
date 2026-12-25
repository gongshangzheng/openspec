import {
  hasVisibleInstructionChildren,
  listInstructionChildren,
  loadInstructionIndex,
  readInstructionPage,
} from '../core/instruction-registry.js';
import { StoreError } from '../core/store/errors.js';
import { fileURLToPath } from 'node:url';

export const BUILTIN_INSTRUCTION_SOURCE_ROOT = fileURLToPath(
  new URL('../../instructions/', import.meta.url)
);

export interface InstructionPageOptions {
  change?: string;
  schema?: string;
  store?: string;
  role?: string;
  detail?: string;
  list?: boolean;
  content?: boolean;
  json?: boolean;
}

interface RouteOptions {
  change?: string;
  schema?: string;
  store?: string;
  role?: string;
  detail?: string;
  list?: boolean;
  content?: boolean;
}

export type InstructionRouteMode = 'pages' | 'workflow';

const hasArtifactContext = (options: RouteOptions): boolean =>
  options.change !== undefined || options.schema !== undefined;

const hasDocumentConflict = (options: RouteOptions): boolean =>
  options.store !== undefined || options.role !== undefined || options.detail !== undefined;

const hasWorkflowContext = (options: RouteOptions): boolean =>
  hasArtifactContext(options) || hasDocumentConflict(options);

export async function shouldRouteInstructionPages(
  key: string | undefined,
  options: RouteOptions
): Promise<InstructionRouteMode> {
  if (key === 'apply' || key === 'archive') {
    if (options.list === true || options.content === true) {
      throw new Error(`--list and --content cannot be used with ${key}.`);
    }
    return 'workflow';
  }

  if (options.list === true && options.content === true) {
    throw new Error('--list and --content are mutually exclusive.');
  }

  if (options.list === true || options.content === true) {
    if (hasArtifactContext(options) || hasDocumentConflict(options)) {
      throw new Error(
        '--list and --content are mutually exclusive with --change, --schema, --role, --detail, and --store.'
      );
    }
    return 'pages';
  }

  if (key === undefined) {
    return hasWorkflowContext(options) ? 'workflow' : 'pages';
  }

  const index = await loadInstructionIndex(BUILTIN_INSTRUCTION_SOURCE_ROOT);
  if (hasArtifactContext(options)) {
    return 'workflow';
  }
  if (index.pages.has(key) || index.directories.has(key)) {
    if (hasDocumentConflict(options)) {
      throw new Error(
        `Instruction key '${key}' is a document page or directory. --detail, --role, and --store require an explicit --change or --schema artifact context.`
      );
    }
    return 'pages';
  }
  throw new StoreError(
    `Unknown Instruction key '${key}'.`,
    'unknown_instruction_key',
    { target: key, fix: 'Run `tspec instructions --list`.' }
  );
}

export async function instructionPagesCommand(
  key: string | undefined,
  options: InstructionPageOptions
): Promise<void> {
  const index = await loadInstructionIndex(BUILTIN_INSTRUCTION_SOURCE_ROOT);
  const page = key === undefined ? undefined : index.pages.get(key);

  if (
    key !== undefined &&
    options.content === true &&
    page?.visibility !== 'public'
  ) {
    const directoryHasVisibleChildren =
      index.directories.has(key) && hasVisibleInstructionChildren(index, key);
    if (!directoryHasVisibleChildren) {
      throw new StoreError(`Unknown Instruction key '${key}'.`, 'unknown_instruction_key', {
        target: key,
        fix: 'Run `tspec instructions --list`.',
      });
    }
    throw new StoreError(
      `Instruction key '${key}' is a directory and has no page content.`,
      'invalid_instruction_key',
      { target: key, fix: `Run \`tspec instructions ${key} --list\`.` }
    );
  }

  if (key !== undefined && options.list !== true && options.content !== true && index.pages.has(key)) {
    const { description } = await readInstructionPage(index, key);
    if (options.json) {
      console.log(JSON.stringify({ key, description }, null, 2));
      return;
    }
    console.log(description);
    return;
  }

  if (options.content === true) {
    if (key === undefined) {
      throw new Error('Missing required <key> when --content is used.');
    }
    const page = await readInstructionPage(index, key);
    if (options.json) {
      console.log(JSON.stringify({ key: page.key, content: page.content }, null, 2));
      return;
    }
    console.log(page.content);
    return;
  }

  const children = listInstructionChildren(index, key ?? '');
  if (options.json) {
    console.log(JSON.stringify({ entries: children }, null, 2));
    return;
  }
  console.log(
    children
      .map((child) =>
        [
          child.hasChildren ? `${child.key}/` : child.key,
          child.description,
        ]
          .filter(Boolean)
          .join(' — ')
      )
      .join('\n')
  );
}
