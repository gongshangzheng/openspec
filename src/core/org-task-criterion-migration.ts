import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { writeFileAtomically } from './file-state.js';
import {
  generateEntrySlug,
  LEGACY_ENTRY_TITLE_PREFIX_PATTERN,
  ORG_TASK_CRITERIA_SECTION,
  ORG_TASK_EVIDENCES_SECTION,
  OrgTaskCriterionParseError,
  parseCriterionInput,
  parseCriterionVerifier,
} from './parsers/org-task-criterion.js';
import { OrgDocument, readOrgPropertyDrawer, type Heading } from './parsers/org-structure.js';
import { FORBIDDEN_LEGACY_BRIDGE_KEYS } from './research/acceptance-mapping.js';

const LEGACY_CRITERIA_TITLES = new Set(['Acceptance Criteria', '验收标准']);
const LEGACY_EVIDENCE_TITLES = new Set(['Evidence', '验收结果']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FORBIDDEN_BRIDGE_SET: ReadonlySet<string> = new Set(FORBIDDEN_LEGACY_BRIDGE_KEYS);
const TASK_KEYWORD_PATTERN = /^(?:TODO|DOING|VERIFY|WAITING|DONE|CANCELLED|ABORTED)(?:\s|$)/;

export interface OrgTaskCriterionMigrationDiagnostic {
  readonly line: number;
  readonly code:
    | 'duplicate_container'
    | 'container_has_drawer'
    | 'direct_legacy_entry'
    | 'unsplittable_container_body'
    | 'task_inside_container'
    | 'ambiguous_entry_prefix'
    | 'missing_verifier'
    | 'invalid_verifier'
    | 'invalid_input'
    | 'invalid_entry_id'
    | 'invalid_entry_slug'
    | 'duplicate_entry_id'
    | 'duplicate_entry_slug'
    | 'forbidden_legacy_bridge_key'
    | 'unclosed_drawer';
  readonly message: string;
}

export interface MigrateOrgTaskCriteriaInput {
  readonly content: string;
  readonly sourcePath: string;
}

export interface MigrateOrgTaskCriteriaResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly content: string;
  readonly diagnostics: readonly OrgTaskCriterionMigrationDiagnostic[];
  readonly migratedContainers: number;
  readonly assignedIds: number;
  readonly assignedSlugs: number;
}

interface RawLine {
  readonly text: string;
  readonly eol: string;
}

function splitLinesPreservingEol(content: string): {
  bom: string;
  lines: RawLine[];
  defaultEol: '\r\n' | '\n';
} {
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? content.slice(1) : content;
  const parts = body.split(/(\r\n|\r|\n)/);
  let crlfCount = 0;
  let lfCount = 0;
  const lines: RawLine[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const text = parts[i] ?? '';
    const eol = parts[i + 1] ?? '';
    if (eol === '\r\n') crlfCount += 1;
    else if (eol === '\n') lfCount += 1;
    lines.push({ text, eol });
  }
  return { bom, lines, defaultEol: crlfCount > lfCount ? '\r\n' : '\n' };
}

function isTaskHeading(heading: Heading, todoKeywords: ReadonlySet<string>): boolean {
  const firstWord = heading.title.split(/\s+/, 1)[0] ?? '';
  return todoKeywords.has(firstWord) || TASK_KEYWORD_PATTERN.test(heading.title);
}

function readTodoKeywords(doc: OrgDocument): Set<string> {
  const keywords = new Set<string>();
  for (const kw of doc.keywords) {
    if (kw.key !== 'TODO') continue;
    for (const token of kw.value.split(/\s+/)) {
      if (!token || token === '|') continue;
      keywords.add(token);
    }
  }
  return keywords;
}

function stripTags(title: string): string {
  return title.replace(/[ \t]+:[^:\s]+(?::[^:\s]+)*:[ \t]*$/, '').trimEnd();
}

function checkForbiddenBridgeKeys(
  drawer: ReturnType<typeof readOrgPropertyDrawer>,
  diagnostics: OrgTaskCriterionMigrationDiagnostic[]
): void {
  if (!drawer) return;
  for (const prop of drawer.properties) {
    if (FORBIDDEN_BRIDGE_SET.has(prop.key)) {
      diagnostics.push({
        line: prop.line,
        code: 'forbidden_legacy_bridge_key',
        message: `Removed legacy bridge property :${prop.key}: must be resolved before migration.`,
      });
    }
  }
}

export function migrateOrgTaskCriteriaContent(
  input: MigrateOrgTaskCriteriaInput
): MigrateOrgTaskCriteriaResult {
  const { bom, lines, defaultEol } = splitLinesPreservingEol(input.content);
  const doc = new OrgDocument(input.content);
  const todoKeywords = readTodoKeywords(doc);
  const diagnostics: OrgTaskCriterionMigrationDiagnostic[] = [];
  const globalIds = new Set<string>();
  const lineReplacements = new Map<number, string>();
  const insertionsAfterLine = new Map<number, string[]>();
  let migratedContainers = 0;
  let assignedIds = 0;
  let assignedSlugs = 0;

  const inspectEntry = (
    heading: Heading,
    kind: 'criteria' | 'evidences',
    taskSlugs: Set<string>,
    rawTaskId: string
  ): void => {
    const entryLine = heading.index + 1;
    if (isTaskHeading(heading, todoKeywords)) {
      diagnostics.push({
        line: entryLine,
        code: 'task_inside_container',
        message: `Task heading '${heading.title}' inside ${kind === 'criteria' ? 'Criteria' : 'Evidences'} of task ${rawTaskId} cannot be migrated automatically.`,
      });
      return;
    }
    const cleanTitle = stripTags(heading.title);
    if (LEGACY_ENTRY_TITLE_PREFIX_PATTERN.test(cleanTitle.trim())) {
      diagnostics.push({
        line: entryLine,
        code: 'ambiguous_entry_prefix',
        message: `Legacy prefix in '${cleanTitle}' at line ${entryLine} requires explicit title cleanup before migration.`,
      });
      return;
    }
    const drawer = readOrgPropertyDrawer(doc, heading);
    if (drawer && !drawer.closed) {
      diagnostics.push({
        line: entryLine,
        code: 'unclosed_drawer',
        message: `Unclosed :PROPERTIES: drawer on entry '${cleanTitle}'.`,
      });
      return;
    }
    checkForbiddenBridgeKeys(drawer, diagnostics);

    const props = new Map<string, { value: string; line: number }>();
    if (drawer) {
      for (const prop of drawer.properties) {
        if (!props.has(prop.key)) props.set(prop.key, { value: prop.value, line: prop.line });
      }
    }

    const existingId = props.get('ID');
    if (existingId !== undefined) {
      if (!UUID_PATTERN.test(existingId.value)) {
        diagnostics.push({
          line: existingId.line,
          code: 'invalid_entry_id',
          message: `Invalid :ID: '${existingId.value}' on entry '${cleanTitle}'; expected lowercase UUID.`,
        });
      } else if (globalIds.has(existingId.value)) {
        diagnostics.push({
          line: existingId.line,
          code: 'duplicate_entry_id',
          message: `Duplicate entry :ID: '${existingId.value}' on entry '${cleanTitle}'.`,
        });
      } else {
        globalIds.add(existingId.value);
      }
    }

    const existingSlug = props.get('SLUG');
    if (existingSlug !== undefined) {
      if (!SLUG_PATTERN.test(existingSlug.value)) {
        diagnostics.push({
          line: existingSlug.line,
          code: 'invalid_entry_slug',
          message: `Invalid :SLUG: '${existingSlug.value}' on entry '${cleanTitle}'; expected lowercase kebab-case.`,
        });
      } else if (taskSlugs.has(existingSlug.value)) {
        diagnostics.push({
          line: existingSlug.line,
          code: 'duplicate_entry_slug',
          message: `Duplicate :SLUG: '${existingSlug.value}' in task ${rawTaskId}.`,
        });
      } else {
        taskSlugs.add(existingSlug.value);
      }
    }

    if (kind === 'criteria') {
      const verifierProp = props.get('VERIFIER');
      const inputProp = props.get('INPUT');
      if (!verifierProp) {
        diagnostics.push({
          line: entryLine,
          code: 'missing_verifier',
          message: `Criterion '${cleanTitle}' lacks explicit :VERIFIER: (script:<path> or intelligence); migration will not guess it.`,
        });
      } else {
        try {
          const parsedVerifier = parseCriterionVerifier(
            verifierProp.value,
            input.sourcePath,
            verifierProp.line
          );
          if (inputProp !== undefined) {
            if (parsedVerifier.kind === 'intelligence') {
              diagnostics.push({
                line: inputProp.line,
                code: 'invalid_input',
                message: `Criterion '${cleanTitle}' with :VERIFIER: intelligence must not carry :INPUT:.`,
              });
            } else {
              parseCriterionInput(inputProp.value, input.sourcePath, inputProp.line);
            }
          }
        } catch (error) {
          const isInputErr =
            error instanceof OrgTaskCriterionParseError && error.detail.includes('INPUT');
          diagnostics.push({
            line: error instanceof OrgTaskCriterionParseError ? error.line : verifierProp.line,
            code: isInputErr ? 'invalid_input' : 'invalid_verifier',
            message:
              error instanceof OrgTaskCriterionParseError
                ? error.detail
                : `Invalid Criterion verifier on '${cleanTitle}'.`,
          });
        }
      }
    }

    const toInsert: string[] = [];
    if (existingId === undefined) {
      const id = randomUUID();
      globalIds.add(id);
      toInsert.push(`:ID: ${id}`);
      assignedIds += 1;
    }
    if (existingSlug === undefined) {
      const slug = generateEntrySlug(cleanTitle, taskSlugs);
      taskSlugs.add(slug);
      toInsert.push(`:SLUG: ${slug}`);
      assignedSlugs += 1;
    }

    if (toInsert.length > 0) {
      if (drawer && drawer.closed) {
        const current = insertionsAfterLine.get(drawer.start) ?? [];
        current.push(...toInsert);
        insertionsAfterLine.set(drawer.start, current);
      } else {
        const current = insertionsAfterLine.get(heading.index) ?? [];
        current.push(':PROPERTIES:', ...toInsert, ':END:');
        insertionsAfterLine.set(heading.index, current);
      }
    }
  };

  const visitTask = (taskHeading: Heading): void => {
    const taskDrawer = readOrgPropertyDrawer(doc, taskHeading);
    checkForbiddenBridgeKeys(taskDrawer, diagnostics);
    const taskIdProp = taskDrawer?.properties.find((prop) => prop.key === 'ID');
    const rawTaskId = taskIdProp?.value ?? `line-${taskHeading.index + 1}`;
    const taskCriteriaSlugs = new Set<string>();
    const taskEvidenceSlugs = new Set<string>();
    let seenCriteriaLine: number | undefined;
    let seenEvidenceLine: number | undefined;

    for (const child of taskHeading.children) {
      if (isTaskHeading(child, todoKeywords)) {
        visitTask(child);
        continue;
      }

      const cleanTitle = stripTags(child.title);
      if (LEGACY_ENTRY_TITLE_PREFIX_PATTERN.test(cleanTitle.trim())) {
        diagnostics.push({
          line: child.index + 1,
          code: 'direct_legacy_entry',
          message: `Direct legacy entry '${cleanTitle}' under task ${rawTaskId} must be placed inside Criteria or Evidences explicitly.`,
        });
        continue;
      }

      const isLegacyCriteria = LEGACY_CRITERIA_TITLES.has(cleanTitle);
      const isLegacyEvidence = LEGACY_EVIDENCE_TITLES.has(cleanTitle);
      const isCriteria = cleanTitle === ORG_TASK_CRITERIA_SECTION || isLegacyCriteria;
      const isEvidence = cleanTitle === ORG_TASK_EVIDENCES_SECTION || isLegacyEvidence;

      if (!isCriteria && !isEvidence) continue;

      const kind = isCriteria ? 'criteria' : 'evidences';
      const targetTitle = isCriteria ? ORG_TASK_CRITERIA_SECTION : ORG_TASK_EVIDENCES_SECTION;
      const seenLine = isCriteria ? seenCriteriaLine : seenEvidenceLine;
      if (seenLine !== undefined) {
        diagnostics.push({
          line: child.index + 1,
          code: 'duplicate_container',
          message: `Duplicate ${targetTitle} container '${cleanTitle}' in task ${rawTaskId} (first defined at line ${seenLine}).`,
        });
        continue;
      }
      if (isCriteria) seenCriteriaLine = child.index + 1;
      else seenEvidenceLine = child.index + 1;

      const containerDrawer = readOrgPropertyDrawer(doc, child);
      if (containerDrawer) {
        diagnostics.push({
          line: child.index + 1,
          code: 'container_has_drawer',
          message: `Container '${cleanTitle}' in task ${rawTaskId} must not carry a :PROPERTIES: drawer.`,
        });
        continue;
      }

      const directBodyEnd = child.children[0]?.index ?? child.end;
      const directBody = lines
        .slice(child.index + 1, directBodyEnd)
        .map((line) => line.text)
        .join('\n')
        .trim();
      if (directBody !== '') {
        diagnostics.push({
          line: child.index + 2,
          code: 'unsplittable_container_body',
          message: `Container '${cleanTitle}' in task ${rawTaskId} has prose or bullet content outside entry headings; cannot split reliably without losing or guessing verdicts.`,
        });
        continue;
      }

      if (isLegacyCriteria || isLegacyEvidence) {
        const stars = '*'.repeat(child.level);
        lineReplacements.set(child.index, `${stars} ${targetTitle}`);
        migratedContainers += 1;
      }

      const slugs = isCriteria ? taskCriteriaSlugs : taskEvidenceSlugs;
      for (const entry of child.children) {
        inspectEntry(entry, kind, slugs, rawTaskId);
      }
    }
  };

  for (const root of doc.roots) {
    if (isTaskHeading(root, todoKeywords)) {
      visitTask(root);
    }
  }

  if (diagnostics.length > 0) {
    return {
      ok: false,
      changed: false,
      content: input.content,
      diagnostics,
      migratedContainers: 0,
      assignedIds: 0,
      assignedSlugs: 0,
    };
  }

  if (lineReplacements.size === 0 && insertionsAfterLine.size === 0) {
    return {
      ok: true,
      changed: false,
      content: input.content,
      diagnostics: [],
      migratedContainers: 0,
      assignedIds: 0,
      assignedSlugs: 0,
    };
  }

  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const lineEol = raw.eol || defaultEol;
    const replaced = lineReplacements.get(i);
    out.push((replaced ?? raw.text) + raw.eol);
    const inserted = insertionsAfterLine.get(i);
    if (inserted) {
      for (const addedLine of inserted) {
        out.push(addedLine + lineEol);
      }
    }
  }

  return {
    ok: true,
    changed: true,
    content: bom + out.join(''),
    diagnostics: [],
    migratedContainers,
    assignedIds,
    assignedSlugs,
  };
}

export async function migrateOrgTaskCriteriaFile(
  filePath: string,
  options: { readonly dryRun?: boolean } = {}
): Promise<MigrateOrgTaskCriteriaResult> {
  const original = await fs.readFile(filePath, 'utf-8');
  const result = migrateOrgTaskCriteriaContent({ content: original, sourcePath: filePath });
  if (result.ok && result.changed && !options.dryRun) {
    await writeFileAtomically(filePath, result.content, { mode: 'preserve' });
  }
  return result;
}
