import { orgTaskPosition, type OrgTaskIdentityMode } from '../org-task-identity.js';
import { OrgDocument, type Heading } from './org-structure.js';

export type OrgTaskState = 'TODO' | 'DOING' | 'DONE' | 'CANCELLED';

export interface OrgTask {
  id: string;
  title: string;
  state: OrgTaskState;
  position?: string;
  parentId?: string;
  dependencies: string[];
  line: number;
  description: string;
  criteria: string;
  evidence?: string;
  cancellation?: string;
  custom: Array<{ title: string; content: string }>;
}

export type OrgTaskNext =
  | { state: 'empty' | 'all_done' }
  | { state: 'ready'; taskId: string; position?: string; orgId?: string; taskState?: OrgTaskState }
  | { state: 'blocked'; taskId: string; incomplete: string[]; unknown: string[]; position?: string; orgId?: string; reason?: string };

export type OrgTaskSectionKind = 'description' | 'criteria' | 'evidence' | 'cancellation' | 'custom';

export interface OrgLine {
  text: string;
  eol: string;
  raw: string;
}

export interface OrgTaskSectionSpan {
  kind: OrgTaskSectionKind;
  title: string;
  level: number;
  startLine: number;
  endLine: number;
  contentStartLine: number;
}

export interface OrgPropertyEntry {
  key: string;
  value: string;
  line: number;
}

export interface OrgTaskStructure {
  task: OrgTask;
  level: number;
  groupPath: string[];
  parentGroupStartLine: number | null;
  startLine: number;
  endLine: number;
  headingLine: number;
  planningEndLine: number;
  propertyDrawer?: {
    startLine: number;
    endLine: number;
    properties: OrgPropertyEntry[];
  };
  directBodyStartLine: number;
  directBodyEndLine: number;
  sections: OrgTaskSectionSpan[];
  subheadings: Array<{ line: number; level: number; title: string }>;
}

export interface OrgGroupStructure {
  title: string;
  position?: string;
  path: string[];
  level: number;
  startLine: number;
  endLine: number;
  directEndLine: number;
  children: OrgGroupStructure[];
}

export interface OrgTasksDocument {
  sourcePath: string;
  identityMode: OrgTaskIdentityMode;
  hasBom: boolean;
  eol: '\r\n' | '\n';
  trailingNewline: boolean;
  firstHeadingLine: number;
  lines: OrgLine[];
  groups: OrgGroupStructure[];
  tasks: OrgTaskStructure[];
}

const LEGACY_TASK_HEADING_PATTERN = /^(TODO|DONE)(?:[ \t]+(.+))?$/;
const NATIVE_TASK_HEADING_PATTERN = /^(TODO|DOING|DONE|CANCELLED)(?:[ \t]+(.+))?$/;

export const ORG_TASK_HISTORICAL_EVIDENCE = 'Historical Evidence';
export const ORG_TASK_CANCELLATION = 'Cancellation';

const SPECIAL_SECTION_ALIASES = new Map<string, Exclude<OrgTaskSectionKind, 'custom'>>([
  ['描述', 'description'],
  ['Description', 'description'],
  ['验收标准', 'criteria'],
  ['Acceptance Criteria', 'criteria'],
  ['验收结果', 'evidence'],
  ['Evidence', 'evidence'],
  [ORG_TASK_CANCELLATION, 'cancellation'],
]);

export function isReservedOrgTaskSectionTitle(title: string): boolean {
  return SPECIAL_SECTION_ALIASES.has(title);
}

function classifySection(title: string): OrgTaskSectionKind {
  return SPECIAL_SECTION_ALIASES.get(title) ?? 'custom';
}

function splitRawLines(withoutBom: string): {
  lines: OrgLine[];
  eol: '\r\n' | '\n';
  trailingNewline: boolean;
} {
  const parts = withoutBom.split(/(\r\n|\r|\n)/);
  let crlfCount = 0;
  let lfCount = 0;
  const allLines: OrgLine[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const text = parts[i] ?? '';
    const eol = parts[i + 1] ?? '';
    if (eol === '\r\n') crlfCount++;
    else if (eol === '\n') lfCount++;
    allLines.push({ text, eol, raw: text + eol });
  }
  const trailingNewline = /(?:\r\n|\r|\n)$/.test(withoutBom);
  const lines = trailingNewline ? allLines.slice(0, -1) : allLines;
  const eol: '\r\n' | '\n' = crlfCount > lfCount ? '\r\n' : '\n';
  return { lines, eol, trailingNewline };
}

function collectSubheadings(
  headings: Heading[],
  out: Array<{ line: number; level: number; title: string }>
): void {
  for (const h of headings) {
    out.push({ line: h.index, level: h.level, title: h.title });
    collectSubheadings(h.children, out);
  }
}

function assertNoNestedTasks(
  headings: Heading[],
  sourcePath: string,
  ownerTaskId: string,
  ownerLine: number,
  taskPattern: RegExp
): void {
  for (const child of headings) {
    const match = taskPattern.exec(child.title);
    if (match) {
      throw new Error(
        `${sourcePath}:${child.index + 1}: nested ${match[1]} heading inside task ${ownerTaskId} (line ${ownerLine}) is not allowed outside evidence sections`
      );
    }
    assertNoNestedTasks(child.children, sourcePath, ownerTaskId, ownerLine, taskPattern);
  }
}

export function parseOrgTasksDocument(content: string, sourcePath: string): OrgTasksDocument {
  const hasBom = content.startsWith('\uFEFF');
  const withoutBom = hasBom ? content.slice(1) : content;
  const doc = new OrgDocument(content);
  const { lines, eol, trailingNewline } = splitRawLines(withoutBom);
  const logicalLineCount = lines.length;
  const clampEnd = (end: number) => Math.min(end, logicalLineCount);
  const rawBody = (heading: Heading) =>
    lines
      .slice(heading.index + 1, clampEnd(heading.end))
      .map((line) => line.raw)
      .join('');

  const taskById = new Map<string, OrgTask>();
  const tasks: OrgTaskStructure[] = [];
  const groups: OrgGroupStructure[] = [];

  function readTaskBody(heading: Heading) {
    const directEnd = clampEnd(heading.children[0]?.index ?? heading.end);
    let start = heading.index + 1;
    while (start < directEnd && /^\s*(?:(?:CLOSED|SCHEDULED|DEADLINE):.*)?$/.test(doc.lines[start])) {
      start++;
    }
    const planningEndLine = start;
    const properties = new Map<string, string>();
    let propertyDrawer: OrgTaskStructure['propertyDrawer'];
    if (start < directEnd && /^\s*:PROPERTIES:\s*$/i.test(doc.visible[start])) {
      const drawerStart = start;
      const propEntries: OrgPropertyEntry[] = [];
      start++;
      while (start < directEnd && !/^\s*:END:\s*$/i.test(doc.visible[start])) {
        const property = /^\s*:([\w_-]+):[ \t]*(.*)$/.exec(doc.visible[start]);
        if (property) {
          const key = property[1].toUpperCase();
          const value = property[2].trim();
          properties.set(key, value);
          propEntries.push({ key, value, line: start });
        }
        start++;
      }
      if (start === directEnd) {
        throw new Error(`${sourcePath}:${heading.index + 1}: unclosed PROPERTIES drawer`);
      }
      propertyDrawer = { startLine: drawerStart, endLine: start, properties: propEntries };
      start++;
    }

    return { start, directEnd, planningEndLine, properties, propertyDrawer };
  }

  // Do not look in task content or evidence for mode markers. Legacy groups
  // may start with DOING or CANCELLED, so those words alone cannot opt in.
  function hasNativeTask(headings: Heading[]): boolean {
    return headings.some((heading) => {
      if (!NATIVE_TASK_HEADING_PATTERN.test(heading.title)) return hasNativeTask(heading.children);
      const { properties } = readTaskBody(heading);
      if (properties.has('ID') && !properties.has('TASK_ID')) return true;
      if (LEGACY_TASK_HEADING_PATTERN.test(heading.title)) {
        return hasNativeTask(heading.children.filter((child) => NATIVE_TASK_HEADING_PATTERN.test(child.title)));
      }
      return hasNativeTask(heading.children);
    });
  }

  const identityMode: OrgTaskIdentityMode = hasNativeTask(doc.roots) ? 'native' : 'legacy';
  const taskPattern = identityMode === 'native' ? NATIVE_TASK_HEADING_PATTERN : LEGACY_TASK_HEADING_PATTERN;
  const identityKey = identityMode === 'native' ? 'ID' : 'TASK_ID';

  function visit(
    headings: Heading[],
    groupPath: string[],
    parentGroupStartLine: number | null,
    targetGroups: OrgGroupStructure[],
    parentPosition?: string,
    parentId?: string
  ): void {
    for (const [index, heading] of headings.entries()) {
      const position = orgTaskPosition(parentPosition, index);
      const match = taskPattern.exec(heading.title);
      if (!match) {
        const currentPath = [...groupPath, heading.title];
        const groupNode: OrgGroupStructure = {
          title: heading.title,
          position,
          path: currentPath,
          level: heading.level,
          startLine: heading.index,
          endLine: clampEnd(heading.end),
          directEndLine: clampEnd(heading.children[0]?.index ?? heading.end),
          children: [],
        };
        targetGroups.push(groupNode);
        visit(heading.children, currentPath, heading.index, groupNode.children, position);
        continue;
      }

      const taskEnd = clampEnd(heading.end);
      const { start, directEnd, planningEndLine, properties, propertyDrawer } = readTaskBody(heading);
      const line = heading.index + 1;
      if (identityMode === 'native' && properties.has('TASK_ID')) {
        throw new Error(`${sourcePath}:${line}: cannot mix ID and TASK_ID task modes`);
      }
      const id = properties.get(identityKey);
      if (!id) throw new Error(`${sourcePath}:${line}: ${match[1]} heading is missing ${identityKey}`);
      const previous = taskById.get(id);
      if (previous) {
        throw new Error(`${sourcePath}:${line}: duplicate ${identityKey} ${id} (first defined at line ${previous.line})`);
      }

      const task: OrgTask = {
        id,
        title: match[2] ?? '',
        state: match[1] as OrgTaskState,
        ...(identityMode === 'native' ? { position } : {}),
        ...(parentId !== undefined ? { parentId } : {}),
        dependencies: [
          ...new Set(
            (properties.get('DEPENDS_ON') ?? '')
              .split(',')
              .map((value) => value.trim())
              .filter(Boolean)
          ),
        ],
        line,
        description: doc.lines.slice(start, directEnd).join('\n').trim(),
        criteria: '',
        custom: [],
      };

      const sections: OrgTaskSectionSpan[] = [];
      const childTasks: Heading[] = [];
      let seenCriteriaLine: number | undefined;
      let seenEvidenceLine: number | undefined;

      for (const child of heading.children) {
        const childLine = child.index + 1;
        const nestedTaskMatch = taskPattern.exec(child.title);
        if (nestedTaskMatch) {
          if (identityMode === 'native') {
            childTasks.push(child);
            continue;
          }
          throw new Error(
            `${sourcePath}:${childLine}: nested ${nestedTaskMatch[1]} heading inside task ${id} (line ${line}) is not allowed outside evidence sections`
          );
        }

        const kind = classifySection(child.title);
        if (kind !== 'evidence' && !(identityMode === 'native' && child.title === ORG_TASK_HISTORICAL_EVIDENCE)) {
          assertNoNestedTasks(child.children, sourcePath, id, line, taskPattern);
        }

        if (kind === 'criteria') {
          if (seenCriteriaLine !== undefined) {
            throw new Error(
              `${sourcePath}:${childLine}: duplicate acceptance criteria section (${child.title}) in task ${id} (first defined at line ${seenCriteriaLine})`
            );
          }
          seenCriteriaLine = childLine;
          task.criteria = rawBody(child).trim();
        } else if (kind === 'evidence') {
          if (seenEvidenceLine !== undefined) {
            throw new Error(
              `${sourcePath}:${childLine}: duplicate evidence section (${child.title}) in task ${id} (first defined at line ${seenEvidenceLine})`
            );
          }
          seenEvidenceLine = childLine;
          task.evidence = rawBody(child);
        } else if (kind === 'cancellation') {
          if (task.cancellation !== undefined) throw new Error(`${sourcePath}:${childLine}: duplicate Cancellation section in task ${id}`);
          task.cancellation = rawBody(child);
        } else if (kind === 'description') {
          task.description = [task.description, rawBody(child).trim()].filter(Boolean).join('\n\n');
        } else {
          task.custom.push({ title: child.title, content: rawBody(child) });
        }

        sections.push({
          kind,
          title: child.title,
          level: child.level,
          startLine: child.index,
          endLine: clampEnd(child.end),
          contentStartLine: child.index + 1,
        });
      }

      const subheadings: Array<{ line: number; level: number; title: string }> = [];
      collectSubheadings(heading.children, subheadings);

      taskById.set(id, task);
      tasks.push({
        task,
        level: heading.level,
        groupPath,
        parentGroupStartLine,
        startLine: heading.index,
        endLine: taskEnd,
        headingLine: heading.index,
        planningEndLine,
        ...(propertyDrawer ? { propertyDrawer } : {}),
        directBodyStartLine: start,
        directBodyEndLine: directEnd,
        sections,
        subheadings,
      });
      visit(childTasks, groupPath, parentGroupStartLine, targetGroups, position, id);
    }
  }

  visit(doc.roots, [], null, groups);

  return {
    sourcePath,
    identityMode,
    hasBom,
    eol,
    trailingNewline,
    firstHeadingLine: doc.roots[0]?.index ?? logicalLineCount,
    lines,
    groups,
    tasks,
  };
}

export function readOrgTasks(content: string, sourcePath: string): OrgTask[] {
  return parseOrgTasksDocument(content, sourcePath).tasks.map((entry) => entry.task);
}

export function nextNativeOrgTask(tasks: readonly OrgTask[], verified: ReadonlySet<string>): OrgTaskNext {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const byParent = new Map<string | undefined, OrgTask[]>();
  for (const task of tasks) {
    const children = byParent.get(task.parentId) ?? [];
    children.push(task);
    byParent.set(task.parentId, children);
  }
  const ref = (task: OrgTask) => ({ taskId: task.position!, position: task.position, orgId: task.id });
  function candidate(items: readonly OrgTask[]): OrgTask | undefined {
    for (const task of items) {
      if (task.state === 'CANCELLED') continue;
      const child = candidate(byParent.get(task.id) ?? []);
      if (child) return child;
      if (task.state !== 'DONE') return task;
    }
    return undefined;
  }
  const task = candidate(byParent.get(undefined) ?? []) ?? tasks.find((item) =>
    item.state !== 'CANCELLED' && item.dependencies.some((id) => byId.get(id)?.state === 'CANCELLED')
  );
  if (!task) return { state: tasks.length ? 'all_done' : 'empty' };
  const incomplete = new Set<string>();
  const unknown = new Set<string>();
  for (let cursor: OrgTask | undefined = task; cursor; cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined) {
    for (const id of cursor.dependencies) {
      const dep = byId.get(id);
      if (!dep) unknown.add(`id:${id}`);
      else if (!verified.has(id)) incomplete.add(`${dep.position} (id:${id}${dep.state === 'CANCELLED' ? ', CANCELLED' : ''})`);
    }
  }
  if (incomplete.size || unknown.size) return { state: 'blocked', ...ref(task), incomplete: [...incomplete], unknown: [...unknown] };
  const children = byParent.get(task.id) ?? [];
  if (children.length && !task.criteria.trim() && children.every((child) => child.state === 'CANCELLED')) {
    return { state: 'blocked', ...ref(task), incomplete: [], unknown: [], reason: 'All children are cancelled. Cancel the parent or revise the plan.' };
  }
  const invalidChild = children.find((child) => child.state === 'DONE' && !verified.has(child.id));
  if (invalidChild) {
    return { state: 'blocked', ...ref(task), incomplete: [], unknown: [], reason: `Child '${invalidChild.position}' (id:${invalidChild.id}) has not verified.` };
  }
  return { state: 'ready', ...ref(task), taskState: task.state };
}

export function nextOrgTask(tasks: readonly OrgTask[]): OrgTaskNext {
  if (tasks.length === 0) return { state: 'empty' };
  const candidate = tasks.find((task) => task.state === 'TODO');
  if (!candidate) return { state: 'all_done' };
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const incomplete: string[] = [];
  const unknown: string[] = [];
  for (const id of candidate.dependencies) {
    const dependency = byId.get(id);
    if (!dependency) unknown.push(id);
    else if (dependency.state !== 'DONE') incomplete.push(id);
  }
  return incomplete.length || unknown.length
    ? { state: 'blocked', taskId: candidate.id, incomplete, unknown }
    : { state: 'ready', taskId: candidate.id };
}
