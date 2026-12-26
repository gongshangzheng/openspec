import { randomUUID } from 'node:crypto';
import type { StoreDiagnostic } from '../store/errors.js';
import {
  generateEntrySlug,
  LEGACY_ENTRY_TITLE_PREFIX_PATTERN,
  ORG_TASK_CRITERIA_SECTION,
  ORG_TASK_EVIDENCES_SECTION,
  OrgTaskCriterionParseError,
  parseCriterionInput,
  parseCriterionVerifier,
  type OrgTaskCriterionVerifier,
} from './org-task-criterion.js';
import {
  parseOrgTasksDocument,
  type OrgLine,
  type OrgTaskStructure,
} from './org-tasks.js';

export class OrgTaskCriterionEditError extends Error {
  readonly code: string;
  readonly diagnostic: StoreDiagnostic;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'OrgTaskCriterionEditError';
    this.code = code;
    this.diagnostic = {
      severity: 'error',
      code,
      message,
    };
  }
}

export interface AddOrgTaskCriterionInput {
  content: string;
  sourcePath: string;
  taskId: string;
  title: string;
  body: string;
  verifier: string;
  input?: Record<string, unknown>;
}

export interface EditOrgTaskCriterionInput {
  content: string;
  sourcePath: string;
  taskId: string;
  selector: string;
  title?: string;
  body?: string;
  verifier?: string;
  input?: Record<string, unknown>;
}

export interface AppendOrgTaskEvidenceInput {
  content: string;
  sourcePath: string;
  taskId: string;
  title: string;
  body: string;
}

export interface OrgTaskCriterionWriterResult<T> {
  content: string;
  entry: T;
}

function makeLine(text: string, eol: OrgLine['eol']): OrgLine {
  return { text, eol, raw: text + eol };
}

function textToLines(text: string, eol: OrgLine['eol']): OrgLine[] {
  return text.split(/\r?\n/).map((line) => makeLine(line, eol));
}

function linesToContent(lines: readonly OrgLine[]): string {
  return lines.map((line) => line.raw).join('');
}

function trailingBlankLinesCount(
  lines: readonly OrgLine[],
  start: number,
  end: number
): number {
  let count = 0;
  for (let index = end - 1; index >= start && lines[index]?.text.trim() === ''; index -= 1) {
    count += 1;
  }
  return count;
}

function findTask(doc: ReturnType<typeof parseOrgTasksDocument>, taskId: string): OrgTaskStructure {
  const task = doc.tasks.find(({ task }) => task.id === taskId);
  if (!task) {
    throw new OrgTaskCriterionEditError(`Task '${taskId}' does not exist.`, 'task_not_found');
  }
  return task;
}

function validateTitle(title: string, label: string): string {
  if (title.trim() === '' || /[\r\n]/.test(title)) {
    throw new OrgTaskCriterionEditError(
      `${label} title must be non-empty and single-line.`,
      'invalid_title'
    );
  }
  if (LEGACY_ENTRY_TITLE_PREFIX_PATTERN.test(title.trim())) {
    throw new OrgTaskCriterionEditError(
      `${label} title '${title}' must not use legacy 'Criterion:' or 'Evidence:' prefix.`,
      'invalid_title'
    );
  }
  return title;
}

function validateBody(body: string, label: string): string {
  if (body.trim() === '') {
    throw new OrgTaskCriterionEditError(`${label} body must be non-empty.`, 'empty_body');
  }
  return body;
}

function validateVerifier(verifier: string): OrgTaskCriterionVerifier {
  try {
    return parseCriterionVerifier(verifier, 'criterion', 1);
  } catch (error) {
    throw new OrgTaskCriterionEditError(
      error instanceof Error ? error.message.replace(/^.*?: /, '') : 'Invalid Criterion verifier.',
      'invalid_verifier'
    );
  }
}

function serializeInput(input: Record<string, unknown>): string {
  const serialized = JSON.stringify(input);
  if (typeof serialized !== 'string') {
    throw new OrgTaskCriterionEditError(
      'Criterion INPUT must serialize to a JSON object.',
      'invalid_criterion_input'
    );
  }
  try {
    parseCriterionInput(serialized, 'criterion', 1);
  } catch (error) {
    throw new OrgTaskCriterionEditError(
      error instanceof OrgTaskCriterionParseError ? error.detail : 'Invalid Criterion INPUT.',
      'invalid_criterion_input'
    );
  }
  return serialized;
}

function criterionEntryLines(input: {
  level: number;
  eol: OrgLine['eol'];
  id: string;
  slug: string;
  title: string;
  body: string;
  verifier: OrgTaskCriterionVerifier;
  input?: Record<string, unknown>;
}): OrgLine[] {
  const lines = [
    makeLine(`${'*'.repeat(input.level)} ${input.title}`, input.eol),
    makeLine(':PROPERTIES:', input.eol),
    makeLine(`:ID: ${input.id}`, input.eol),
    makeLine(`:SLUG: ${input.slug}`, input.eol),
    makeLine(
      `:VERIFIER: ${input.verifier.kind === 'script' ? `script:${input.verifier.path}` : input.verifier.kind}`,
      input.eol
    ),
  ];
  if (input.input !== undefined) {
    lines.push(makeLine(`:INPUT: ${serializeInput(input.input)}`, input.eol));
  }
  lines.push(makeLine(':END:', input.eol));
  lines.push(...textToLines(input.body, input.eol));
  return lines;
}

function evidenceEntryLines(input: {
  level: number;
  eol: OrgLine['eol'];
  id: string;
  slug: string;
  title: string;
  body: string;
}): OrgLine[] {
  return [
    makeLine(`${'*'.repeat(input.level)} ${input.title}`, input.eol),
    makeLine(':PROPERTIES:', input.eol),
    makeLine(`:ID: ${input.id}`, input.eol),
    makeLine(`:SLUG: ${input.slug}`, input.eol),
    makeLine(':END:', input.eol),
    ...textToLines(input.body, input.eol),
  ];
}

function replaceLines(
  lines: readonly OrgLine[],
  start: number,
  end: number,
  replacement: readonly OrgLine[]
): OrgLine[] {
  return [...lines.slice(0, start), ...replacement, ...lines.slice(end)];
}

function insertAtTaskEnd(
  task: OrgTaskStructure,
  doc: ReturnType<typeof parseOrgTasksDocument>,
  sectionKind?: 'criteria' | 'evidence'
): number {
  const existingSection =
    sectionKind === 'evidence'
      ? task.sections.find((section) => section.kind === 'criteria')
      : undefined;
  if (existingSection) {
    return existingSection.endLine - trailingBlankLinesCount(
      doc.lines,
      existingSection.contentStartLine,
      existingSection.endLine
    );
  }

  const directChildHeadings = task.subheadings.filter((heading) => heading.level === task.level + 1);
  const section = task.sections[0];
  const firstHeading = directChildHeadings[0];
  if (section) {
    if (firstHeading === undefined) return section.startLine;
    return Math.min(section.startLine, firstHeading.line - 1);
  }
  if (firstHeading) return firstHeading.line - 1;
  return task.endLine - trailingBlankLinesCount(doc.lines, task.startLine, task.endLine);
}

function ensureSeparator(lines: OrgLine[], insertAt: number, eol: OrgLine['eol']): void {
  if (insertAt > 0 && insertAt < lines.length && lines[insertAt - 1].text.trim() !== '') {
    lines.splice(insertAt, 0, makeLine('', eol));
  }
}

export function addOrgTaskCriterion(
  input: AddOrgTaskCriterionInput
): OrgTaskCriterionWriterResult<{
  id: string;
  slug: string;
  title: string;
  body: string;
  verifier: OrgTaskCriterionVerifier;
  input?: Record<string, unknown>;
}> {
  const title = validateTitle(input.title, 'Criterion');
  const body = validateBody(input.body, 'Criterion');
  const verifier = validateVerifier(input.verifier);
  if (verifier.kind === 'intelligence' && input.input !== undefined) {
    throw new OrgTaskCriterionEditError(
      'An intelligence Criterion must not have INPUT.',
      'invalid_criterion_input'
    );
  }
  const doc = parseOrgTasksDocument(input.content, input.sourcePath);
  const target = findTask(doc, input.taskId);
  const existingSlugs = new Set(target.task.criteriaEntries.map((entry) => entry.slug));
  const slug = generateEntrySlug(title, existingSlugs);
  const id = randomUUID();
  const section = target.sections.find((entry) => entry.kind === 'criteria');
  let lines: OrgLine[];
  let insertedCriterion: OrgLine[];

  if (section) {
    const insertAt =
      section.endLine - trailingBlankLinesCount(doc.lines, section.contentStartLine, section.endLine);
    insertedCriterion = criterionEntryLines({
      level: section.level + 1,
      eol: doc.eol,
      id,
      slug,
      title,
      body,
      verifier,
      input: input.input,
    });
    lines = replaceLines(doc.lines, insertAt, insertAt, insertedCriterion);
    if (trailingBlankLinesCount(doc.lines, section.contentStartLine, section.endLine) === 0) {
      ensureSeparator(lines, insertAt + insertedCriterion.length, doc.eol);
    }
  } else {
    const insertAt = insertAtTaskEnd(target, doc, 'criteria');
    const boundary = doc.lines[insertAt - 1]?.eol === '' ? [makeLine('', '\n')] : [];
    insertedCriterion = [
      makeLine(`${'*'.repeat(target.level + 1)} ${ORG_TASK_CRITERIA_SECTION}`, doc.eol),
      ...criterionEntryLines({
        level: target.level + 2,
        eol: doc.eol,
        id,
        slug,
        title,
        body,
        verifier,
        input: input.input,
      }),
    ];
    lines = replaceLines(doc.lines, insertAt, insertAt, [...boundary, ...insertedCriterion]);
    ensureSeparator(lines, insertAt + insertedCriterion.length, doc.eol);
  }

  const content = linesToContent(lines);
  parseOrgTasksDocument(content, input.sourcePath);
  return {
    content,
    entry: { id, slug, title, body, verifier, ...(input.input === undefined ? {} : { input: input.input }) },
  };
}

function findEntryEnd(
  doc: ReturnType<typeof parseOrgTasksDocument>,
  task: OrgTaskStructure,
  entryLine: number
): number {
  const headingLine = doc.lines[entryLine - 1];
  const level = /^\*+/.exec(headingLine?.text ?? '')?.[0].length;
  if (!level) {
    throw new OrgTaskCriterionEditError(
      `Criterion entry at line ${entryLine} is no longer a heading.`,
      'entry_not_found'
    );
  }
  let end = task.endLine;
  for (let index = entryLine; index < task.endLine; index += 1) {
    const stars = /^\*+/.exec(doc.lines[index]?.text ?? '')?.[0].length;
    if (stars !== undefined && stars <= level) {
      end = index;
      break;
    }
  }
  return end - trailingBlankLinesCount(doc.lines, entryLine, end);
}

export function editOrgTaskCriterion(
  input: EditOrgTaskCriterionInput
): OrgTaskCriterionWriterResult<{
  id: string;
  slug: string;
  title: string;
  body: string;
  verifier: OrgTaskCriterionVerifier;
  input?: Record<string, unknown>;
}> {
  const doc = parseOrgTasksDocument(input.content, input.sourcePath);
  const target = findTask(doc, input.taskId);
  const existing = target.task.criteriaEntries.find((entry) => entry.slug === input.selector);
  if (!existing) {
    throw new OrgTaskCriterionEditError(
      `Criterion '${input.selector}' does not exist on task '${input.taskId}'.`,
      'criterion_not_found'
    );
  }
  const title = input.title === undefined ? existing.title : validateTitle(input.title, 'Criterion');
  const body = input.body === undefined ? existing.body : validateBody(input.body, 'Criterion');
  const verifier =
    input.verifier === undefined ? existing.verifier : validateVerifier(input.verifier);
  const currentInput = input.input === undefined ? existing.input : input.input;
  if (verifier.kind === 'intelligence' && currentInput !== undefined) {
    throw new OrgTaskCriterionEditError(
      'An intelligence Criterion must not have INPUT.',
      'invalid_criterion_input'
    );
  }
  const slug = existing.slug;
  const start = existing.line - 1;
  const end = findEntryEnd(doc, target, existing.line);
  const replacement = criterionEntryLines({
    level: doc.lines[start].text.match(/^\*+/)?.[0].length ?? target.level + 2,
    eol: doc.eol,
    id: existing.id,
    slug,
    title,
    body,
    verifier,
    input: currentInput,
  });
  const nextLines = replaceLines(doc.lines, start, end, replacement);
  const content = linesToContent(nextLines);
  parseOrgTasksDocument(content, input.sourcePath);
  return {
    content,
    entry: {
      id: existing.id,
      slug,
      title,
      body,
      verifier,
      ...(currentInput === undefined ? {} : { input: currentInput }),
    },
  };
}

export function appendOrgTaskEvidence(
  input: AppendOrgTaskEvidenceInput
): OrgTaskCriterionWriterResult<{
  id: string;
  slug: string;
  title: string;
  body: string;
}> {
  const title = validateTitle(input.title, 'Evidence material');
  const body = validateBody(input.body, 'Evidence material');
  const doc = parseOrgTasksDocument(input.content, input.sourcePath);
  const target = findTask(doc, input.taskId);
  const existingSlugs = new Set(target.task.evidenceEntries.map((entry) => entry.slug));
  const slug = generateEntrySlug(title, existingSlugs);
  const id = randomUUID();
  const section = target.sections.find((entry) => entry.kind === 'evidence');
  let lines: OrgLine[];
  let insertedEvidence: OrgLine[];

  if (section) {
    const insertAt =
      section.endLine - trailingBlankLinesCount(doc.lines, section.contentStartLine, section.endLine);
    insertedEvidence = evidenceEntryLines({
      level: section.level + 1,
      eol: doc.eol,
      id,
      slug,
      title,
      body,
    });
    lines = replaceLines(doc.lines, insertAt, insertAt, insertedEvidence);
    if (trailingBlankLinesCount(doc.lines, section.contentStartLine, section.endLine) === 0) {
      ensureSeparator(lines, insertAt + insertedEvidence.length, doc.eol);
    }
  } else {
    const insertAt = insertAtTaskEnd(target, doc, 'evidence');
    const boundary = doc.lines[insertAt - 1]?.eol === '' ? [makeLine('', '\n')] : [];
    insertedEvidence = [
      makeLine(`${'*'.repeat(target.level + 1)} ${ORG_TASK_EVIDENCES_SECTION}`, doc.eol),
      ...evidenceEntryLines({
        level: target.level + 2,
        eol: doc.eol,
        id,
        slug,
        title,
        body,
      }),
    ];
    lines = replaceLines(doc.lines, insertAt, insertAt, [...boundary, ...insertedEvidence]);
    ensureSeparator(lines, insertAt + insertedEvidence.length, doc.eol);
  }

  const content = linesToContent(lines);
  parseOrgTasksDocument(content, input.sourcePath);
  return {
    content,
    entry: { id, slug, title, body },
  };
}
