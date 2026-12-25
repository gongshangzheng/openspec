import { promises as fs, type Dirent } from 'fs';
import path from 'path';

import { isKebabId } from './id.js';
import { OrgDocument, type Heading } from './parsers/org-structure.js';
import { resolvePlanningRootPath } from './project-dir.js';
import type { ValidationIssue } from './validation/types.js';
import { FileSystemUtils } from '../utils/file-system.js';

export const AUTOMATION_FILENAME = 'auto.org';
export const AUTOMATIONS_DIRNAME = 'automations';

export type AutomationPathApi = Pick<
  typeof path,
  'join' | 'resolve' | 'relative' | 'isAbsolute' | 'sep'
>;

export type AutomationTrigger =
  | { kind: 'cron'; expression: string }
  | { kind: 'event'; event: string };

export interface AutomationNode {
  id: string;
  title: string;
  keyword?: string;
  line: number;
  properties: Record<string, string>;
}

export interface AutomationDefinition {
  definitionId: string;
  title: string;
  line: number;
  trigger: AutomationTrigger;
  enabled: boolean;
  properties: Record<string, string>;
  nodes: AutomationNode[];
}

export interface ParseAutomationResult {
  definition?: AutomationDefinition;
  issues: ValidationIssue[];
}

export interface LoadedAutomation {
  id: string;
  dir: string;
  filePath: string;
  relativePath: string;
  definition: AutomationDefinition;
}

export interface AutomationsHome {
  planningRoot: string;
  automationsDir: string;
}

export interface AutomationLoadOptions {
  baseDir?: string;
}

export interface AutomationReadResult {
  automation?: LoadedAutomation;
  issues: ValidationIssue[];
}

export interface AutomationListResult {
  automations: LoadedAutomation[];
  issues: ValidationIssue[];
}

interface DrawerEntry {
  key: string;
  value: string;
  line: number;
}

const CRON_FIELD_PATTERN = /^[0-9*/,\-]+$/;
const EVENT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const ROOT_ONLY_PROPERTIES = new Set(['TRIGGER', 'ENABLED']);
const ORG_TASK_KEYWORDS = new Set([
  'TODO',
  'DOING',
  'VERIFY',
  'WAITING',
  'DONE',
  'CANCELLED',
  'ABORTED',
]);

export function isValidAutomationId(autoId: string): boolean {
  return isKebabId(autoId);
}

function resolveAutomationEntryPath(
  automationsDir: string,
  autoId: string,
  pathApi?: AutomationPathApi
): string {
  const activePath = pathApi ?? path;
  if (!isValidAutomationId(autoId)) {
    throw new Error(
      `Invalid automation id "${autoId}": must be lowercase kebab-case without path separators or traversal segments.`
    );
  }

  const resolvedRoot = activePath.resolve(automationsDir);
  const candidate = activePath.join(resolvedRoot, autoId);
  const relative = activePath.relative(resolvedRoot, candidate);
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${activePath.sep}`) ||
    activePath.isAbsolute(relative) ||
    relative.includes('/') ||
    relative.includes('\\')
  ) {
    throw new Error(`Automation id "${autoId}" escapes automations directory: ${candidate}`);
  }

  return candidate;
}

export function resolveAutomationDir(
  automationsDir: string,
  autoId: string,
  pathApi?: AutomationPathApi
): string {
  const candidate = resolveAutomationEntryPath(automationsDir, autoId, pathApi);
  if (pathApi === undefined) {
    FileSystemUtils.assertPathWithin(path.resolve(automationsDir), candidate);
  }
  return candidate;
}

export function parseAutomationTrigger(raw: string): AutomationTrigger | undefined {
  const [kind, ...rest] = raw.trim().split(/\s+/);
  if (kind === 'cron' && rest.length === 5 && rest.every((field) => CRON_FIELD_PATTERN.test(field))) {
    return { kind: 'cron', expression: rest.join(' ') };
  }
  if (kind === 'event' && rest.length === 1 && EVENT_NAME_PATTERN.test(rest[0])) {
    return { kind: 'event', event: rest[0] };
  }
  return undefined;
}

export function formatAutomationTrigger(trigger: AutomationTrigger): string {
  return trigger.kind === 'cron' ? `cron ${trigger.expression}` : `event ${trigger.event}`;
}

export function formatAutomationIssues(issues: ValidationIssue[]): string {
  return issues
    .map((issue) => `${issue.path}${issue.line !== undefined ? `:${issue.line}` : ''}: ${issue.message}`)
    .join('\n');
}

function readPropertyDrawer(
  doc: OrgDocument,
  heading: Heading,
  filePath: string,
  issues: ValidationIssue[]
): DrawerEntry[] {
  const directEnd = Math.min(heading.children[0]?.index ?? heading.end, doc.lines.length);
  let cursor = heading.index + 1;
  while (
    cursor < directEnd &&
    /^\s*(?:(?:CLOSED|SCHEDULED|DEADLINE):.*)?$/.test(doc.visible[cursor])
  ) {
    cursor++;
  }
  if (cursor >= directEnd || !/^\s*:PROPERTIES:\s*$/i.test(doc.visible[cursor])) {
    return [];
  }

  const drawerLine = cursor + 1;
  const entries: DrawerEntry[] = [];
  const seen = new Map<string, number>();
  cursor++;
  while (cursor < directEnd && !/^\s*:END:\s*$/i.test(doc.visible[cursor])) {
    const match = /^\s*:([\w-]+):[ \t]*(.*)$/.exec(doc.visible[cursor]);
    if (match) {
      const key = match[1].toUpperCase();
      const line = cursor + 1;
      const first = seen.get(key);
      if (first !== undefined) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line,
          message: `duplicate :${key}: property (first defined at line ${first})`,
        });
      } else {
        seen.set(key, line);
        entries.push({ key, value: match[2].trim(), line });
      }
    }
    cursor++;
  }
  if (cursor >= directEnd) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line: drawerLine,
      message: 'unclosed :PROPERTIES: drawer',
    });
  }
  return entries;
}

export function parseAutomationDefinition(content: string, filePath: string): ParseAutomationResult {
  const doc = new OrgDocument(content);
  const issues: ValidationIssue[] = [];
  if (doc.roots.length === 0) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line: 1,
      message: 'missing root heading with :ID:, :TRIGGER:, and :ENABLED:',
    });
    return { issues };
  }

  const [root, ...extraRoots] = doc.roots;
  for (const extra of extraRoots) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line: extra.index + 1,
      message: `root heading must be unique; node heading '${extra.title}' must be nested under the root heading`,
    });
  }

  const rootLine = root.index + 1;
  const rootEntries = readPropertyDrawer(doc, root, filePath, issues);
  const rootProperties = Object.fromEntries(rootEntries.map((entry) => [entry.key, entry.value]));

  const idEntry = rootEntries.find((entry) => entry.key === 'ID');
  const definitionId = idEntry?.value;
  if (!definitionId) {
    issues.push({ level: 'ERROR', path: filePath, line: rootLine, message: 'root heading is missing :ID:' });
  }

  const triggerEntry = rootEntries.find((entry) => entry.key === 'TRIGGER');
  let trigger: AutomationTrigger | undefined;
  if (!triggerEntry) {
    issues.push({ level: 'ERROR', path: filePath, line: rootLine, message: 'root heading is missing :TRIGGER:' });
  } else {
    trigger = parseAutomationTrigger(triggerEntry.value);
    if (!trigger) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: triggerEntry.line,
        message: `invalid :TRIGGER: value "${triggerEntry.value}": expected "cron <5 fields>" or "event <event-name>"`,
      });
    }
  }

  const enabledEntry = rootEntries.find((entry) => entry.key === 'ENABLED');
  let enabled: boolean | undefined;
  if (!enabledEntry) {
    issues.push({ level: 'ERROR', path: filePath, line: rootLine, message: 'root heading is missing :ENABLED:' });
  } else if (enabledEntry.value === 'true' || enabledEntry.value === 'false') {
    enabled = enabledEntry.value === 'true';
  } else {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line: enabledEntry.line,
      message: `invalid :ENABLED: value "${enabledEntry.value}": expected true or false`,
    });
  }

  const seenIds = new Map<string, number>();
  if (definitionId && idEntry) {
    seenIds.set(definitionId, idEntry.line);
  }

  const nodes: AutomationNode[] = [];
  const visit = (headings: Heading[]): void => {
    for (const heading of headings) {
      const line = heading.index + 1;
      const entries = readPropertyDrawer(doc, heading, filePath, issues);
      for (const entry of entries) {
        if (ROOT_ONLY_PROPERTIES.has(entry.key)) {
          issues.push({
            level: 'ERROR',
            path: filePath,
            line: entry.line,
            message: `:${entry.key}: is only allowed on the root heading`,
          });
        }
      }
      const properties = Object.fromEntries(
        entries
          .filter((entry) => !ROOT_ONLY_PROPERTIES.has(entry.key))
          .map((entry) => [entry.key, entry.value])
      );
      const nodeIdEntry = entries.find((entry) => entry.key === 'ID');
      const nodeId = nodeIdEntry?.value;
      if (!nodeIdEntry || !nodeId) {
        issues.push({ level: 'ERROR', path: filePath, line, message: 'node heading is missing :ID:' });
      } else {
        const first = seenIds.get(nodeId);
        if (first !== undefined) {
          issues.push({
            level: 'ERROR',
            path: filePath,
            line: nodeIdEntry.line,
            message: `duplicate :ID: "${nodeId}" (first defined at line ${first})`,
          });
        } else {
          seenIds.set(nodeId, nodeIdEntry.line);
          const keywordMatch = /^(\S+)(?:[ \t]+(.+))?$/u.exec(heading.title);
          const keyword =
            keywordMatch && ORG_TASK_KEYWORDS.has(keywordMatch[1]) ? keywordMatch[1] : undefined;
          nodes.push({
            id: nodeId,
            ...(keyword !== undefined ? { keyword } : {}),
            title: keyword !== undefined ? (keywordMatch?.[2] ?? '').trim() : heading.title.trim(),
            line,
            properties,
          });
        }
      }
      visit(heading.children);
    }
  };
  visit(root.children);

  if (issues.length > 0 || !trigger || enabled === undefined || !definitionId) {
    return { issues };
  }

  return {
    definition: {
      definitionId,
      title: root.title.trim(),
      line: rootLine,
      trigger,
      enabled,
      properties: rootProperties,
      nodes,
    },
    issues,
  };
}

function toDisplayPath(filePath: string, baseDir?: string): string {
  return baseDir === undefined
    ? filePath
    : FileSystemUtils.toPosixPath(path.relative(baseDir, filePath));
}

export async function readAutomation(
  automationsDir: string,
  autoId: string,
  options: AutomationLoadOptions = {}
): Promise<AutomationReadResult> {
  const dir = resolveAutomationEntryPath(automationsDir, autoId);
  const filePath = path.join(dir, AUTOMATION_FILENAME);
  const shownPath = toDisplayPath(filePath, options.baseDir);
  const missingAutoIssue: ValidationIssue = {
    level: 'ERROR',
    path: shownPath,
    message: `automation '${autoId}' is missing ${AUTOMATION_FILENAME}`,
  };
  const unexpectedEntryIssue: ValidationIssue = {
    level: 'ERROR',
    path: toDisplayPath(dir, options.baseDir),
    message: `unexpected entry "${autoId}": automations are directories containing ${AUTOMATION_FILENAME}`,
  };

  let dirStats;
  try {
    dirStats = await fs.stat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const entryStats = await fs.lstat(dir).catch(() => undefined);
      return { issues: [entryStats?.isSymbolicLink() ? unexpectedEntryIssue : missingAutoIssue] };
    }
    throw error;
  }
  if (!dirStats.isDirectory()) {
    return { issues: [unexpectedEntryIssue] };
  }
  FileSystemUtils.assertPathWithin(path.resolve(automationsDir), dir);
  FileSystemUtils.assertPathWithin(path.resolve(automationsDir), filePath);

  let content: string;
  try {
    content = await fs.readFile(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { issues: [missingAutoIssue] };
    }
    throw error;
  }

  const { definition, issues } = parseAutomationDefinition(content, shownPath);
  if (!definition) {
    return { issues };
  }
  return { automation: { id: autoId, dir, filePath, relativePath: shownPath, definition }, issues };
}

export function resolveAutomationsHome(checkoutRoot: string): AutomationsHome {
  const planningRoot = resolvePlanningRootPath(checkoutRoot);
  return {
    planningRoot,
    automationsDir: path.resolve(path.join(planningRoot, AUTOMATIONS_DIRNAME)),
  };
}

export async function loadAutomation(checkoutRoot: string, autoId: string): Promise<LoadedAutomation> {
  const { automation, issues } = await readAutomationFile(checkoutRoot, autoId);
  if (!automation) {
    throw new Error(formatAutomationIssues(issues));
  }
  return automation;
}

export async function listAutomations(checkoutRoot: string): Promise<AutomationListResult> {
  const { automationsDir } = resolveAutomationsHome(checkoutRoot);
  return listAutomationsIn(automationsDir, { baseDir: path.resolve(checkoutRoot) });
}

export async function readAutomationFile(
  checkoutRoot: string,
  autoId: string
): Promise<AutomationReadResult> {
  const { automationsDir } = resolveAutomationsHome(checkoutRoot);
  return readAutomation(automationsDir, autoId, { baseDir: path.resolve(checkoutRoot) });
}

export async function listAutomationsIn(
  automationsDir: string,
  options: AutomationLoadOptions = {}
): Promise<AutomationListResult> {
  const resolvedDir = path.resolve(automationsDir);
  let entries: Dirent[];
  try {
    entries = await fs.readdir(resolvedDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    entries = [];
  }

  const automations: LoadedAutomation[] = [];
  const issues: ValidationIssue[] = [];
  const ordered = entries
    .filter((entry) => !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of ordered) {
    const entryPath = path.join(resolvedDir, entry.name);
    const shownEntry = toDisplayPath(entryPath, options.baseDir);
    if (!isValidAutomationId(entry.name)) {
      issues.push({
        level: 'ERROR',
        path: shownEntry,
        message: `invalid automation directory name "${entry.name}": must be lowercase kebab-case without path separators or traversal segments`,
      });
      continue;
    }
    const result = await readAutomation(resolvedDir, entry.name, options);
    issues.push(...result.issues);
    if (result.automation) {
      automations.push(result.automation);
    }
  }

  return { automations, issues };
}
