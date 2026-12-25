import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isMap, isScalar, parseDocument } from 'yaml';

import { FileSystemUtils } from '../utils/file-system.js';
import { StoreError } from './store/errors.js';

const MARKDOWN_EXTENSION = '.md';
const SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;
const FRONT_MATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const INSTRUCTION_REFERENCE_PATTERN =
  /tspec\s+instructions\s+([A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*)(?=\s|$|[`'"\],.;:)!?])/gu;

export interface InstructionReference {
  key: string;
  line: number;
}

export interface InstructionIndexEntry {
  key: string;
  path: string;
  relativePath: string;
  line: number;
  description: string;
  visibility: 'public' | 'restricted';
  dynamicInstruction?: string;
  references: InstructionReference[];
}

export interface InstructionDiagnostic {
  severity: 'error';
  code:
    | 'dangling_instruction_reference'
    | 'duplicate_instruction_key'
    | 'empty_instruction_content'
    | 'instruction_key_case_conflict'
    | 'invalid_instruction_description'
    | 'invalid_instruction_entry'
    | 'invalid_instruction_front_matter'
    | 'invalid_instruction_key'
    | 'invalid_instruction_source'
    | 'instruction_source_missing'
    | 'invalid_instruction_visibility'
    | 'restricted_instruction_reference'
    | 'unknown_instruction_key';
  path: string;
  line?: number;
  message: string;
  relatedPaths?: string[];
}

export interface InstructionIndex {
  root: string;
  pages: Map<string, InstructionIndexEntry>;
  directories: Set<string>;
  diagnostics: InstructionDiagnostic[];
}

export interface InstructionChild {
  key: string;
  description?: string;
  hasChildren: boolean;
}

function instructionError(
  code: InstructionDiagnostic['code'],
  message: string,
  target: string,
  fix?: string
): StoreError {
  return new StoreError(message, code, {
    target,
    ...(fix ? { fix } : {}),
  });
}

function unknownInstructionKeyError(key: string): StoreError {
  return instructionError(
    'unknown_instruction_key',
    `Unknown Instruction key '${key}'.`,
    key,
    'Run `tspec instructions --list`.'
  );
}

export function instructionKeyFromRelativePath(
  relativePath: string,
  leafKind: 'file' | 'directory' = 'file'
): string {
  const segments = relativePath
    .split(/[\\/]+/u)
    .filter((segment) => segment.length > 0);
  const leafIndex = segments.length - 1;
  if (leafIndex < 0) {
    throw instructionError(
      'invalid_instruction_key',
      'Instruction paths require at least one key segment.',
      FileSystemUtils.toPosixPath(relativePath)
    );
  }

  const leaf = segments[leafIndex];
  if (leafKind === 'file' && leaf.endsWith(MARKDOWN_EXTENSION)) {
    segments[leafIndex] = leaf.slice(0, -MARKDOWN_EXTENSION.length);
  }

  return segments
    .map((segment) => {
      const posixPath = FileSystemUtils.toPosixPath(relativePath);
      if (!SEGMENT_PATTERN.test(segment)) {
        throw instructionError(
          'invalid_instruction_key',
          `Instruction entry '${posixPath}' has a key segment containing dots, separators, or hidden-file syntax.`,
          posixPath,
          'Use letters, digits, hyphens, and underscores without dots or path separators.'
        );
      }
      return segment;
    })
    .join('.');
}

function firstDescriptionLine(raw: string): number {
  const lines = raw.split(/\r?\n/u);
  const lineIndex = lines.findIndex((line) => /^\s*description\s*:/u.test(line));
  return lineIndex >= 0 ? lineIndex + 1 : 2;
}

function validateFrontMatter(
  document: ReturnType<typeof parseDocument>,
  relativePath: string,
  line: number,
  key: string
): {
  description: string;
  visibility: 'public' | 'restricted';
  dynamicInstruction?: string;
} | InstructionDiagnostic {
  if (document.errors.length > 0) {
    return {
      severity: 'error',
      code: 'invalid_instruction_front_matter',
      path: relativePath,
      line,
      message: `Instruction source '${relativePath}' has invalid YAML front matter: ${document.errors[0].message}.`,
    };
  }

  const contents = document.contents;
  if (!isMap(contents)) {
    return {
      severity: 'error',
      code: 'invalid_instruction_front_matter',
      path: relativePath,
      line,
      message: `Instruction source '${relativePath}' front matter must be a YAML mapping.`,
    };
  }

  type FrontMatterItem = (typeof contents.items)[number];
  const keyName = (item: FrontMatterItem): string =>
    isScalar(item.key) ? String(item.key.value) : String(item.key);
  const descriptionItems = contents.items.filter((item) => keyName(item) === 'description');
  if (descriptionItems.length > 1) {
    return {
      severity: 'error',
      code: 'invalid_instruction_description',
      path: relativePath,
      line,
      message: `Instruction source '${relativePath}' declares more than one description.`,
    };
  }

  const description = document.get('description');
  if (
    typeof description !== 'string' ||
    description.trim().length === 0 ||
    description.includes('\n')
  ) {
    return {
      severity: 'error',
      code: 'invalid_instruction_description',
      path: relativePath,
      line,
      message: `Instruction source '${relativePath}' requires a non-empty one-line description.`,
    };
  }

  const visibilityItems = contents.items.filter((item) => keyName(item) === 'visibility');
  if (visibilityItems.length > 1) {
    return {
      severity: 'error',
      code: 'invalid_instruction_visibility',
      path: relativePath,
      line,
      message: `Instruction source '${relativePath}' declares more than one visibility.`,
    };
  }

  const visibility = document.get('visibility');
  if (visibility === undefined) {
    return dynamicInstructionFromDocument(
      document,
      contents.items,
      relativePath,
      line,
      description,
      'public',
      key
    );
  }
  if (visibility !== 'public' && visibility !== 'restricted') {
    return {
      severity: 'error',
      code: 'invalid_instruction_visibility',
      path: relativePath,
      line,
      message: `Instruction source '${relativePath}' has invalid visibility '${String(visibility)}'.`,
    };
  }

  return dynamicInstructionFromDocument(
    document,
    contents.items,
    relativePath,
    line,
    description,
    visibility,
    key
  );
}

function dynamicInstructionFromDocument(
  document: ReturnType<typeof parseDocument>,
  items: readonly import('yaml').Pair[],
  relativePath: string,
  line: number,
  description: string,
  visibility: 'public' | 'restricted',
  key?: string
): {
  description: string;
  visibility: 'public' | 'restricted';
  dynamicInstruction?: string;
} | InstructionDiagnostic {
  const dynamicInstructionItems = items.filter(
    (item) =>
      isScalar(item.key) && String(item.key.value) === 'dynamicInstruction'
  );
  if (dynamicInstructionItems.length > 1) {
    return {
      severity: 'error',
      code: 'invalid_instruction_front_matter',
      path: relativePath,
      line,
      message: `Instruction source '${relativePath}' declares more than one dynamicInstruction.`,
    };
  }
  const dynamicInstruction = document.get('dynamicInstruction');
  if (dynamicInstruction === undefined) {
    return { description, visibility };
  }
  if (
    typeof dynamicInstruction !== 'string' ||
    dynamicInstruction.trim().length === 0 ||
    dynamicInstruction.includes('\n')
  ) {
    return {
      severity: 'error',
      code: 'invalid_instruction_front_matter',
      path: relativePath,
      line,
      message: `Instruction source '${relativePath}' requires a non-empty one-line dynamicInstruction.`,
    };
  }
  if (key !== undefined && dynamicInstruction !== key) {
    return {
      severity: 'error',
      code: 'invalid_instruction_key',
      path: relativePath,
      line,
      message: `Instruction source '${relativePath}' binds dynamicInstruction '${dynamicInstruction}' instead of its key '${key}'.`,
    };
  }
  return { description, visibility, dynamicInstruction };
}

function findReferences(body: string, firstBodyLine: number): InstructionReference[] {
  const references: InstructionReference[] = [];
  const bodyLines = body.split(/\r?\n/u);
  for (const [offset, line] of bodyLines.entries()) {
    for (const match of line.matchAll(INSTRUCTION_REFERENCE_PATTERN)) {
      references.push({ key: match[1], line: firstBodyLine + offset });
    }
  }
  return references;
}

async function parseInstructionPage(
  sourceRoot: string,
  entryPath: string,
  key: string
): Promise<{ page?: InstructionIndexEntry; diagnostic?: InstructionDiagnostic }> {
  const relativePath = FileSystemUtils.toPosixPath(path.relative(sourceRoot, entryPath));
  const raw = await fs.readFile(entryPath, 'utf8');
  const frontMatterMatch = FRONT_MATTER_PATTERN.exec(raw);
  if (!frontMatterMatch) {
    return {
      diagnostic: {
        severity: 'error',
        code: 'invalid_instruction_front_matter',
        path: relativePath,
        line: 1,
        message: `Instruction source '${relativePath}' does not start with YAML front matter.`,
      },
    };
  }

  const descriptionLine = firstDescriptionLine(raw);
  const parsedFrontMatter = validateFrontMatter(
    parseDocument(frontMatterMatch[1]),
    relativePath,
    descriptionLine,
    key
  );
  if ('severity' in parsedFrontMatter) {
    return { diagnostic: parsedFrontMatter };
  }

  const body = raw.slice(frontMatterMatch[0].length);
  const firstBodyLine = frontMatterMatch[0].split(/\r?\n/u).length;
  if (body.trim().length === 0) {
    return {
      diagnostic: {
        severity: 'error',
        code: 'empty_instruction_content',
        path: relativePath,
        line: firstBodyLine,
        message: `Instruction source '${relativePath}' has an empty body.`,
      },
    };
  }

  return {
    page: {
      key,
      path: entryPath,
      relativePath,
      line: descriptionLine,
      description: parsedFrontMatter.description,
      visibility: parsedFrontMatter.visibility,
      ...(parsedFrontMatter.dynamicInstruction
        ? { dynamicInstruction: parsedFrontMatter.dynamicInstruction }
        : {}),
      references: findReferences(body, firstBodyLine),
    },
  };
}

async function scanInstructionTree(sourceRoot: string): Promise<{
  pages: Map<string, InstructionIndexEntry>;
  directories: Set<string>;
  diagnostics: InstructionDiagnostic[];
}> {
  const pages = new Map<string, InstructionIndexEntry>();
  const directories = new Set<string>();
  const diagnostics: InstructionDiagnostic[] = [];
  const pageKeysByLowerCase = new Map<string, string>();
  const pathsByPageKey = new Map<string, string>();

  async function walk(directory: string, keyPrefix: string): Promise<void> {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.name.startsWith('.')) {
        continue;
      }

      if (entry.isSymbolicLink()) {
        diagnostics.push({
          severity: 'error',
          code: 'invalid_instruction_entry',
          path: FileSystemUtils.toPosixPath(path.relative(sourceRoot, entryPath)),
          message: `Instruction entry '${FileSystemUtils.toPosixPath(entryPath)}' is a symlink.`,
        });
        continue;
      }

      const relativePath = FileSystemUtils.toPosixPath(
        path.relative(sourceRoot, entryPath)
      );
      const entryName =
        entry.isFile() && entry.name.endsWith(MARKDOWN_EXTENSION)
          ? entry.name.slice(0, -MARKDOWN_EXTENSION.length)
          : entry.name;
      let key: string;
      try {
        key = instructionKeyFromRelativePath(
          relativePath,
          entry.isDirectory() ? 'directory' : 'file'
        );
      } catch (error) {
        const storeDiagnostic = (error as StoreError).diagnostic;
        diagnostics.push({
          severity: 'error',
          code: storeDiagnostic.code as InstructionDiagnostic['code'],
          path: storeDiagnostic.target ?? relativePath,
          message: storeDiagnostic.message,
        });
        if (entry.isDirectory()) {
          await walk(entryPath, `${keyPrefix ? `${keyPrefix}.` : ''}invalid_${entry.name}`);
        }
        continue;
      }

      if (entry.isDirectory()) {
        directories.add(key);
        await walk(entryPath, key);
        continue;
      }

      if (!entry.isFile() || !entry.name.endsWith(MARKDOWN_EXTENSION)) {
        diagnostics.push({
          severity: 'error',
          code: 'invalid_instruction_entry',
          path: relativePath,
          message: `Instruction entry '${FileSystemUtils.toPosixPath(entryPath)}' is not a Markdown page or directory.`,
        });
        continue;
      }

      const { page, diagnostic } = await parseInstructionPage(sourceRoot, entryPath, key);
      if (diagnostic) {
        diagnostics.push(diagnostic);
        continue;
      }
      if (!page) {
        continue;
      }

      const normalizedKey = key.toLowerCase();
      const caseConflictKey = pageKeysByLowerCase.get(normalizedKey);
      if (caseConflictKey !== undefined && caseConflictKey !== key) {
        const conflictingPath = pages.get(caseConflictKey)?.relativePath;
        diagnostics.push({
          severity: 'error',
          code: 'instruction_key_case_conflict',
          path: relativePath,
          relatedPaths: conflictingPath ? [conflictingPath] : undefined,
          message: `Instruction keys '${caseConflictKey}' and '${key}' differ only by case.`,
        });
        continue;
      }

      if (pages.has(key)) {
        diagnostics.push({
          severity: 'error',
          code: 'duplicate_instruction_key',
          path: relativePath,
          relatedPaths: [pathsByPageKey.get(key) ?? ''],
          message: `Instruction key '${key}' maps to more than one source path.`,
        });
        continue;
      }

      pageKeysByLowerCase.set(normalizedKey, key);
      pathsByPageKey.set(key, relativePath);
      pages.set(key, page);
    }
  }

  const rootStat = await fs.stat(sourceRoot);
  if (!rootStat.isDirectory()) {
    diagnostics.push({
      severity: 'error',
      code: 'invalid_instruction_source',
      path: 'instructions',
      message: `Instruction source '${FileSystemUtils.toPosixPath(sourceRoot)}' is not a directory.`,
    });
    return { pages, directories, diagnostics };
  }

  await walk(sourceRoot, '');
  return { pages, directories, diagnostics };
}

function validateReferences(
  pages: Map<string, InstructionIndexEntry>,
  diagnostics: InstructionDiagnostic[]
): void {
  for (const page of pages.values()) {
    for (const reference of page.references) {
      const target = pages.get(reference.key);
      if (!target) {
        diagnostics.push({
          severity: 'error',
          code: 'dangling_instruction_reference',
          path: page.relativePath,
          line: reference.line,
          message: `Instruction source '${page.relativePath}' references unregistered key '${reference.key}'.`,
        });
        continue;
      }

      if (page.visibility === 'public' && target.visibility === 'restricted') {
        diagnostics.push({
          severity: 'error',
          code: 'restricted_instruction_reference',
          path: page.relativePath,
          line: reference.line,
          message: `Public Instruction source '${page.relativePath}' references restricted key '${reference.key}'.`,
        });
      }
    }
  }
}

export async function collectInstructionRegistry(sourceRoot: string): Promise<InstructionIndex> {
  const resolvedSourceRoot = path.resolve(sourceRoot);
  try {
    const { pages, directories, diagnostics } =
      await scanInstructionTree(resolvedSourceRoot);
    validateReferences(pages, diagnostics);
    diagnostics.sort((left, right) =>
      left.path.localeCompare(right.path) ||
      (left.line ?? 0) - (right.line ?? 0) ||
      left.code.localeCompare(right.code)
    );
    return { root: resolvedSourceRoot, pages, directories, diagnostics };
  } catch (error) {
    if (error instanceof StoreError) {
      throw error;
    }

    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    throw instructionError(
      isMissing ? 'instruction_source_missing' : 'invalid_instruction_source',
      isMissing
        ? `Instruction source '${FileSystemUtils.toPosixPath(resolvedSourceRoot)}' does not exist.`
        : `Instruction source '${FileSystemUtils.toPosixPath(resolvedSourceRoot)}' could not be read: ${(error as Error).message}.`,
      'instructions',
      isMissing
        ? 'Repair the installed tspec package; instructions/ must contain one Markdown page per Instruction key.'
        : undefined
    );
  }
}

export async function loadInstructionIndex(sourceRoot: string): Promise<InstructionIndex> {
  const index = await collectInstructionRegistry(sourceRoot);
  if (index.diagnostics.length > 0) {
    const diagnostic = index.diagnostics[0];
    throw instructionError(diagnostic.code, diagnostic.message, diagnostic.path);
  }
  return index;
}

export function listInstructionChildren(index: InstructionIndex, key = ''): InstructionChild[] {
  if (
    key !== '' &&
    (!index.directories.has(key) || !hasVisibleDescendant(index, key))
  ) {
    throw unknownInstructionKeyError(key);
  }

  const prefix = key === '' ? '' : `${key}.`;
  const visibleKeys = new Set<string>();
  for (const [pageKey, page] of index.pages) {
    if (page.visibility === 'public') {
      visibleKeys.add(pageKey);
    }
  }
  for (const directoryKey of index.directories) {
    if (hasVisibleDescendant(index, directoryKey)) {
      visibleKeys.add(directoryKey);
    }
  }

  const childKeys = new Set<string>();
  for (const visibleKey of visibleKeys) {
    const childKey = visibleKey.startsWith(prefix)
      ? visibleKey.slice(prefix.length)
      : undefined;
    if (childKey !== undefined && !childKey.includes('.')) {
      childKeys.add(childKey);
    }
  }

  return [...childKeys].sort().map((segment) => {
    const childKey = prefix + segment;
    const page = index.pages.get(childKey);
    const visiblePage = page?.visibility === 'public' ? page : undefined;
    return {
      key: childKey,
      ...(visiblePage ? { description: visiblePage.description } : {}),
      hasChildren: [...visibleKeys].some((visibleKey) =>
        visibleKey.startsWith(`${childKey}.`)
      ),
    };
  });
}

function hasVisibleDescendant(index: InstructionIndex, key: string): boolean {
  const prefix = `${key}.`;
  for (const pageKey of index.pages.keys()) {
    if (pageKey.startsWith(prefix) && index.pages.get(pageKey)?.visibility === 'public') {
      return true;
    }
  }
  for (const directoryKey of index.directories) {
    if (directoryKey.startsWith(prefix) && hasVisibleDescendant(index, directoryKey)) {
      return true;
    }
  }
  return false;
}

export function hasVisibleInstructionChildren(index: InstructionIndex, key: string): boolean {
  return hasVisibleDescendant(index, key);
}

export async function readInstructionPage(
  index: InstructionIndex,
  key: string
): Promise<{ key: string; description: string; content: string }> {
  const page = index.pages.get(key);
  if (!page || page.visibility !== 'public') {
    throw unknownInstructionKeyError(key);
  }

  const raw = await fs.readFile(page.path, 'utf8');
  const frontMatter = FRONT_MATTER_PATTERN.exec(raw);
  if (!frontMatter) {
    throw instructionError(
      'invalid_instruction_front_matter',
      `Instruction source '${page.relativePath}' no longer starts with YAML front matter.`,
      page.relativePath
    );
  }

  const content = raw.slice(frontMatter[0].length);
  if (content.trim().length === 0) {
    throw instructionError(
      'empty_instruction_content',
      `Instruction source '${page.relativePath}' has an empty body.`,
      page.relativePath
    );
  }
  return { key, description: page.description, content };
}
