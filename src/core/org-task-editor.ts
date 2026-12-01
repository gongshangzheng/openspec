import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
  acquireFileLock,
  releaseFileLock,
  writeFileAtomically,
  type FileLockErrorInfo,
  type FileLockErrorKind,
} from './file-state.js';
import {
  ORG_TASK_CANCELLATION,
  ORG_TASK_HISTORICAL_EVIDENCE,
  isReservedOrgTaskSectionTitle,
  nextNativeOrgTask,
  parseOrgTasksDocument,
  type OrgGroupStructure,
  type OrgLine,
  type OrgTaskState,
  type OrgTaskStructure,
  type OrgTasksDocument,
} from './parsers/org-tasks.js';
import {
  computeCriteriaSha256,
  evaluateOrgTasksReadiness,
  isOrgTaskWritableEvidenceResult,
  type OrgTaskEvidenceResult,
  type OrgTaskWritableEvidenceResult,
} from './org-task-evidence.js';
import { checkOrgTaskPosition, indexOrgTasks } from './org-task-identity.js';
import type { StoreDiagnostic } from './store/errors.js';

export class OrgTaskEditError extends Error {
  readonly diagnostic: StoreDiagnostic;

  constructor(
    message: string,
    code: string,
    options: { target?: string; fix?: string } = {}
  ) {
    super(message);
    this.name = 'OrgTaskEditError';
    this.diagnostic = {
      severity: 'error',
      code,
      message,
      ...options,
    };
  }
}

export interface CreateOrgTaskMutation {
  type: 'create';
  id: string;
  title: string;
  description?: string;
  criteria?: string;
  dependsOn?: string[];
  group?: string;
  position?: 'start' | 'end';
  before?: string;
  after?: string;
}

export interface EditOrgTaskCustomSection {
  title: string;
  content: string;
}

export interface EditOrgTaskMutation {
  type: 'edit';
  taskId: string;
  title?: string;
  description?: string;
  criteria?: string;
  dependsOn?: string[];
  custom?: EditOrgTaskCustomSection[];
}

export interface RemoveOrgTaskMutation {
  type: 'remove';
  taskId: string;
}

export interface ReorderOrgTasksMutation {
  type: 'reorder';
  taskIds: string[];
}

export interface MoveOrgTaskMutation {
  type: 'move';
  taskId: string;
  group?: string;
  position?: 'start' | 'end';
  before?: string;
  after?: string;
}

export interface SplitOrgTaskPart {
  id: string;
  title: string;
  description?: string;
  criteria?: string;
  dependsOn?: string[];
}

export interface SplitOrgTaskMutation {
  type: 'split';
  taskId: string;
  parts: SplitOrgTaskPart[];
  mode?: 'children' | 'siblings';
  redirects?: Array<{ taskId: string; partIds: string[] }>;
}

export interface RecordOrgTaskEvidenceMutation {
  type: 'evidence';
  taskId: string;
  result: OrgTaskWritableEvidenceResult;
  body: string;
  summary?: string;
  recordedAt?: string;
}

export interface MarkOrgTaskDoneMutation {
  type: 'done';
  taskId: string;
}

export interface ReopenOrgTaskMutation {
  type: 'reopen';
  taskId: string;
  reason?: string;
  recordedAt?: string;
}

export type OrgTaskMutation =
  | CreateOrgTaskMutation
  | EditOrgTaskMutation
  | RemoveOrgTaskMutation
  | ReorderOrgTasksMutation
  | MoveOrgTaskMutation
  | SplitOrgTaskMutation
  | RecordOrgTaskEvidenceMutation
  | MarkOrgTaskDoneMutation
  | ReopenOrgTaskMutation
  | { type: 'migrate-ids' }
  | { type: 'start'; taskId: string }
  | { type: 'start-next' }
  | { type: 'cancel'; taskId: string; reason: string; recordedAt?: string };

export interface OrgTaskMutationPlan {
  operation: OrgTaskMutation['type'];
  snapshotHash: string;
  previewHash: string;
  nextContent: string;
  summary: string;
  preview: string;
  changed: boolean;
  details: Record<string, unknown>;
}

export interface ApplyOrgTaskMutationOptions {
  previewHash?: string;
  lockTimeoutMs?: number;
}

export interface OrgTaskMutationResult extends OrgTaskMutationPlan {
  applied: boolean;
}

export function isStructuralOrgMutation(operation: OrgTaskMutation['type']): boolean {
  return (
    operation !== 'edit' &&
    operation !== 'evidence' &&
    operation !== 'done' &&
    operation !== 'reopen' &&
    operation !== 'start' &&
    operation !== 'start-next'
  );
}

export function computeSnapshotHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function normalizeIds(ids: string[] | undefined): string[] | undefined {
  if (ids === undefined) return undefined;
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

function normalizeMutation(mutation: OrgTaskMutation): OrgTaskMutation {
  switch (mutation.type) {
    case 'migrate-ids':
    case 'start-next':
      return mutation;
    case 'create':
      return {
        type: 'create',
        id: mutation.id.trim(),
        title: mutation.title.trim(),
        ...(mutation.description !== undefined ? { description: mutation.description } : {}),
        ...(mutation.criteria !== undefined ? { criteria: mutation.criteria } : {}),
        ...(mutation.dependsOn !== undefined ? { dependsOn: normalizeIds(mutation.dependsOn) } : {}),
        ...(mutation.group !== undefined ? { group: mutation.group.trim() } : {}),
        ...(mutation.position !== undefined ? { position: mutation.position } : {}),
        ...(mutation.before !== undefined ? { before: mutation.before.trim() } : {}),
        ...(mutation.after !== undefined ? { after: mutation.after.trim() } : {}),
      };
    case 'edit':
      return {
        type: 'edit',
        taskId: mutation.taskId.trim(),
        ...(mutation.title !== undefined ? { title: mutation.title.trim() } : {}),
        ...(mutation.description !== undefined ? { description: mutation.description } : {}),
        ...(mutation.criteria !== undefined ? { criteria: mutation.criteria } : {}),
        ...(mutation.dependsOn !== undefined ? { dependsOn: normalizeIds(mutation.dependsOn) } : {}),
        ...(mutation.custom !== undefined
          ? {
              custom: mutation.custom.map((item) => ({
                title: item.title.trim(),
                content: item.content,
              })),
            }
          : {}),
      };
    case 'remove':
      return {
        type: 'remove',
        taskId: mutation.taskId.trim(),
      };
    case 'reorder':
      return {
        type: 'reorder',
        taskIds: mutation.taskIds.map((id) => id.trim()),
      };
    case 'move':
      return {
        type: 'move',
        taskId: mutation.taskId.trim(),
        ...(mutation.group !== undefined ? { group: mutation.group.trim() } : {}),
        ...(mutation.position !== undefined ? { position: mutation.position } : {}),
        ...(mutation.before !== undefined ? { before: mutation.before.trim() } : {}),
        ...(mutation.after !== undefined ? { after: mutation.after.trim() } : {}),
      };
    case 'split':
      return {
        type: 'split',
        taskId: mutation.taskId.trim(),
        ...(mutation.mode === undefined ? {} : { mode: mutation.mode }),
        ...(mutation.redirects === undefined ? {} : { redirects: mutation.redirects }),
        parts: mutation.parts.map((part) => ({
          id: part.id.trim(),
          title: part.title.trim(),
          ...(part.description !== undefined ? { description: part.description } : {}),
          ...(part.criteria !== undefined ? { criteria: part.criteria } : {}),
          ...(part.dependsOn !== undefined ? { dependsOn: normalizeIds(part.dependsOn) } : {}),
        })),
      };
    case 'evidence':
      return {
        type: 'evidence',
        taskId: mutation.taskId.trim(),
        result: mutation.result,
        body: mutation.body,
        ...(mutation.summary !== undefined ? { summary: mutation.summary.trim() } : {}),
        recordedAt:
          mutation.recordedAt !== undefined
            ? mutation.recordedAt.trim()
            : new Date().toISOString(),
      };
    case 'start':
      return { type: 'start', taskId: mutation.taskId.trim() };
    case 'cancel':
      return { type: 'cancel', taskId: mutation.taskId.trim(), reason: mutation.reason.trim(), recordedAt: mutation.recordedAt ?? new Date().toISOString() };
    case 'done':
      return {
        type: 'done',
        taskId: mutation.taskId.trim(),
      };
    case 'reopen':
      return {
        type: 'reopen',
        taskId: mutation.taskId.trim(),
        ...(mutation.reason !== undefined ? { reason: mutation.reason } : {}),
        recordedAt:
          mutation.recordedAt !== undefined
            ? mutation.recordedAt.trim()
            : new Date().toISOString(),
      };
  }
}

export function computePreviewHash(snapshotHash: string, mutation: OrgTaskMutation): string {
  const normalized = normalizeMutation(mutation);
  return createHash('sha256')
    .update(stableStringify({ snapshotHash, mutation: normalized }), 'utf8')
    .digest('hex');
}

function makeLine(text: string, eol: string): OrgLine {
  return { text, eol, raw: text + eol };
}

function textToLines(content: string, eol: string): OrgLine[] {
  if (content === '') return [];
  const trimmed = content.replace(/(?:\r\n|\r|\n)$/, '');
  if (trimmed === '') return [];
  return trimmed.split(/\r\n|\r|\n/).map((line) => makeLine(line, eol));
}

function serializeDocument(
  lines: OrgLine[],
  options: { hasBom: boolean; eol: '\r\n' | '\n'; trailingNewline: boolean; wasEmpty: boolean }
): string {
  if (lines.length === 0) {
    return options.hasBom ? '\uFEFF' : '';
  }

  const out: string[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i];
    out.push(line.text + (line.eol || options.eol));
  }
  const last = lines[lines.length - 1];
  const keepTrailingNewline = options.trailingNewline || options.wasEmpty;
  out.push(keepTrailingNewline ? last.text + (last.eol || options.eol) : last.text);
  return (options.hasBom ? '\uFEFF' : '') + out.join('');
}

function validateTaskIdValue(id: string, label = 'TASK_ID'): void {
  if (!id || /[,\r\n]/.test(id)) {
    throw new OrgTaskEditError(
      `Invalid ${label} '${id}': must be non-empty and must not contain commas or line breaks.`,
      'invalid_task_id'
    );
  }
}

function validateSingleLineTitle(title: string, label = 'title'): void {
  if (!title || /[\r\n]/.test(title)) {
    throw new OrgTaskEditError(
      `Invalid ${label}: must be non-empty and single-line.`,
      'invalid_task_title'
    );
  }
}

function findTask(doc: OrgTasksDocument, taskId: string): OrgTaskStructure {
  const found = doc.tasks.find((entry) => entry.task.id === taskId);
  if (!found) {
    throw new OrgTaskEditError(
      `Task '${taskId}' not found in ${doc.sourcePath}.`,
      'task_not_found'
    );
  }
  return found;
}

function flattenGroups(groups: OrgGroupStructure[]): OrgGroupStructure[] {
  const flat: OrgGroupStructure[] = [];
  for (const group of groups) {
    flat.push(group, ...flattenGroups(group.children));
  }
  return flat;
}

function resolveTargetGroup(doc: OrgTasksDocument, groupSpec: string): OrgGroupStructure {
  const allGroups = flattenGroups(doc.groups);
  if (groupSpec.includes('/')) {
    const segments = groupSpec
      .split('/')
      .map((segment) => segment.trim())
      .filter(Boolean);
    if (segments.length === 0) {
      throw new OrgTaskEditError(`Invalid group path '${groupSpec}'.`, 'invalid_group_path');
    }
    const matches = allGroups.filter(
      (group) =>
        group.path.length === segments.length &&
        group.path.every((part, index) => part === segments[index])
    );
    if (matches.length === 0) {
      throw new OrgTaskEditError(
        `Group path '${segments.join('/')}' not found in ${doc.sourcePath}.`,
        'group_not_found'
      );
    }
    if (matches.length > 1) {
      throw new OrgTaskEditError(
        `Group path '${segments.join('/')}' matches multiple groups in ${doc.sourcePath}.`,
        'ambiguous_group'
      );
    }
    return matches[0];
  }

  const matches = allGroups.filter((group) => group.title === groupSpec);
  if (matches.length === 0) {
    throw new OrgTaskEditError(
      `Group '${groupSpec}' not found in ${doc.sourcePath}.`,
      'group_not_found'
    );
  }
  if (matches.length > 1) {
    const paths = matches.map((group) => group.path.join('/')).join(', ');
    throw new OrgTaskEditError(
      `Group name '${groupSpec}' is ambiguous (matches: ${paths}). Specify the full group path.`,
      'ambiguous_group',
      { fix: `Re-run with --group using one of: ${paths}` }
    );
  }
  return matches[0];
}

function resolvePlacement(
  doc: OrgTasksDocument,
  options: { group?: string; position?: 'start' | 'end'; before?: string; after?: string }
): {
  targetParentGroupStartLine: number | null;
  targetGroupLabel: string;
  targetLevel: number;
  insertAt: number;
} {
  if (options.before && options.after) {
    throw new OrgTaskEditError('Cannot combine --before and --after.', 'conflicting_position');
  }
  if (options.position && (options.before || options.after)) {
    throw new OrgTaskEditError(
      'Cannot combine --position with --before or --after.',
      'conflicting_position'
    );
  }
  if (options.position && options.position !== 'start' && options.position !== 'end') {
    throw new OrgTaskEditError(
      `Invalid --position '${options.position}': expected 'start' or 'end'.`,
      'invalid_position'
    );
  }

  const anchorId = options.before ?? options.after;
  const anchorTask = anchorId ? findTask(doc, anchorId) : undefined;
  const explicitGroup = options.group !== undefined;
  const resolvedGroup =
    options.group !== undefined && options.group !== '/'
      ? resolveTargetGroup(doc, options.group)
      : undefined;

  let targetParentGroupStartLine: number | null;
  let targetGroupLabel: string;
  let targetLevel: number;

  if (options.group === '/') {
    targetParentGroupStartLine = null;
    targetGroupLabel = '/';
    targetLevel = 1;
  } else if (resolvedGroup) {
    targetParentGroupStartLine = resolvedGroup.startLine;
    targetGroupLabel = resolvedGroup.path.join('/');
    targetLevel = resolvedGroup.level + 1;
  } else if (anchorTask) {
    targetParentGroupStartLine = anchorTask.parentGroupStartLine;
    targetGroupLabel = anchorTask.groupPath.length ? anchorTask.groupPath.join('/') : '/';
    targetLevel = anchorTask.level;
  } else {
    targetParentGroupStartLine = null;
    targetGroupLabel = '/';
    targetLevel = 1;
  }

  if (anchorTask && explicitGroup && (anchorTask.parentGroupStartLine !== targetParentGroupStartLine || anchorTask.task.parentId !== undefined)) {
    throw new OrgTaskEditError(
      `Anchor task '${anchorTask.task.id}' belongs to group '${anchorTask.groupPath.join('/') || '/'}', not '${targetGroupLabel}'.`,
      'anchor_group_mismatch'
    );
  }

  let insertAt: number;
  if (anchorTask) {
    insertAt = options.before ? anchorTask.startLine : anchorTask.endLine;
  } else if (resolvedGroup) {
    insertAt = (options.position ?? 'end') === 'start' ? resolvedGroup.directEndLine : resolvedGroup.endLine;
  } else {
    insertAt = (options.position ?? 'end') === 'start' ? doc.firstHeadingLine : doc.lines.length;
  }

  return { targetParentGroupStartLine, targetGroupLabel, targetLevel, insertAt };
}

function buildTaskLines(
  level: number,
  eol: '\r\n' | '\n',
  task: {
    id: string;
    title: string;
    description?: string;
    criteria?: string;
    dependsOn?: string[];
    evidenceLines?: OrgLine[];
    native?: boolean;
  }
): OrgLine[] {
  const stars = '*'.repeat(level);
  const subStars = '*'.repeat(level + 1);
  const lines: OrgLine[] = [
    makeLine(`${stars} TODO ${task.title}`, eol),
    makeLine(':PROPERTIES:', eol),
    makeLine(`:${task.native ? 'ID' : 'TASK_ID'}: ${task.id}`, eol),
  ];
  if (task.dependsOn && task.dependsOn.length > 0) {
    lines.push(makeLine(`:DEPENDS_ON: ${task.dependsOn.join(', ')}`, eol));
  }
  lines.push(makeLine(':END:', eol));
  lines.push(makeLine(`${subStars} Description`, eol));
  lines.push(...textToLines(task.description ?? '', eol));
  lines.push(makeLine(`${subStars} Acceptance Criteria`, eol));
  lines.push(...textToLines(task.criteria ?? '', eol));
  if (task.evidenceLines && task.evidenceLines.length > 0) {
    lines.push(...task.evidenceLines);
  }
  return lines;
}

function updateDependsOnInLines(
  lines: OrgLine[],
  task: OrgTaskStructure,
  newDeps: string[],
  eol: '\r\n' | '\n'
): OrgLine[] {
  const drawer = task.propertyDrawer;
  if (!drawer) {
    if (newDeps.length === 0) return lines;
    const inserted = [
      makeLine(':PROPERTIES:', eol),
      makeLine(`:TASK_ID: ${task.task.id}`, eol),
      makeLine(`:DEPENDS_ON: ${newDeps.join(', ')}`, eol),
      makeLine(':END:', eol),
    ];
    return [
      ...lines.slice(0, task.planningEndLine),
      ...inserted,
      ...lines.slice(task.planningEndLine),
    ];
  }

  const existingDep = drawer.properties.find((prop) => prop.key === 'DEPENDS_ON');
  if (existingDep) {
    if (newDeps.length === 0) {
      return [...lines.slice(0, existingDep.line), ...lines.slice(existingDep.line + 1)];
    }
    const indent = /^([ \t]*)/.exec(lines[existingDep.line].text)?.[1] ?? '';
    const updatedLine = makeLine(
      `${indent}:DEPENDS_ON: ${newDeps.join(', ')}`,
      lines[existingDep.line].eol || eol
    );
    return [
      ...lines.slice(0, existingDep.line),
      updatedLine,
      ...lines.slice(existingDep.line + 1),
    ];
  }

  if (newDeps.length === 0) return lines;
  const indent = /^([ \t]*)/.exec(lines[drawer.endLine].text)?.[1] ?? '';
  const insertedLine = makeLine(`${indent}:DEPENDS_ON: ${newDeps.join(', ')}`, eol);
  return [
    ...lines.slice(0, drawer.endLine),
    insertedLine,
    ...lines.slice(drawer.endLine),
  ];
}

function replaceLineSpan(
  lines: OrgLine[],
  start: number,
  end: number,
  replacement: OrgLine[]
): OrgLine[] {
  return [...lines.slice(0, start), ...replacement, ...lines.slice(end)];
}

function validateDependencyOrder(content: string, sourcePath: string): OrgTasksDocument {
  const nextDoc = parseOrgTasksDocument(content, sourcePath);
  const indexById = new Map<string, number>();
  nextDoc.tasks.forEach((entry, index) => indexById.set(entry.task.id, index));

  for (let index = 0; index < nextDoc.tasks.length; index++) {
    const task = nextDoc.tasks[index].task;
    for (const depId of task.dependencies) {
      if (depId === task.id) {
        throw new OrgTaskEditError(
          `Dependency conflict: task '${task.id}' cannot depend on itself.`,
          'dependency_conflict'
        );
      }
      const depIndex = indexById.get(depId);
      if (depIndex !== undefined && depIndex > index) {
        throw new OrgTaskEditError(
          `Dependency conflict: task '${task.id}' (order ${index + 1}) depends on '${depId}' (order ${depIndex + 1}), which appears later in document order.`,
          'dependency_conflict',
          { fix: `Ensure '${depId}' appears before '${task.id}' in ${sourcePath}.` }
        );
      }
    }
  }
  return nextDoc;
}

function buildDiffPreview(before: string, after: string): string {
  const beforeLines = before === '' ? [] : before.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const afterLines = after.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const removed = beforeLines.slice(prefix, beforeLines.length - suffix);
  const added = afterLines.slice(prefix, afterLines.length - suffix);
  const contextBefore = beforeLines.slice(Math.max(0, prefix - 2), prefix).map((line) => `  ${line}`);
  const contextAfter = afterLines
    .slice(afterLines.length - suffix, afterLines.length - suffix + 2)
    .map((line) => `  ${line}`);
  return [
    `--- a/tasks.org`,
    `+++ b/tasks.org`,
    `@@ line ${prefix + 1} @@`,
    ...contextBefore,
    ...removed.map((line) => `- ${line}`),
    ...added.map((line) => `+ ${line}`),
    ...contextAfter,
  ].join('\n');
}

function applyCreate(
  doc: OrgTasksDocument,
  mutation: CreateOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  validateTaskIdValue(mutation.id);
  validateSingleLineTitle(mutation.title);
  const existing = doc.tasks.find((entry) => entry.task.id === mutation.id);
  if (existing) {
    throw new OrgTaskEditError(
      `TASK_ID '${mutation.id}' already exists in ${doc.sourcePath} at line ${existing.task.line}.`,
      'duplicate_task_id'
    );
  }
  const deps = mutation.dependsOn ?? [];
  for (const dep of deps) validateTaskIdValue(dep, 'DEPENDS_ON');

  const isBlankDoc = doc.lines.every((line) => line.text.trim() === '');
  const baseLines = isBlankDoc
    ? [
        makeLine('#+TITLE: Tasks', doc.eol),
        makeLine('#+STARTUP: num', doc.eol),
        makeLine('', doc.eol),
      ]
    : doc.lines;

  let placement: ReturnType<typeof resolvePlacement> | undefined;
  let missingGroupPlan:
    | {
        segments: string[];
        startLevel: number;
        missingSegments: string[];
        insertAt: number;
        targetLevel: number;
      }
    | undefined;

  if (mutation.group !== undefined && mutation.group !== '/' && !mutation.before && !mutation.after) {
    try {
      placement = resolvePlacement(doc, mutation);
    } catch (error) {
      if (!(error instanceof OrgTaskEditError) || error.diagnostic.code !== 'group_not_found') {
        throw error;
      }
      const segments = mutation.group
        .split('/')
        .map((segment) => segment.trim())
        .filter(Boolean);
      if (segments.length === 0) {
        throw new OrgTaskEditError(`Invalid group path '${mutation.group}'.`, 'invalid_group_path');
      }
      for (const segment of segments) {
        validateSingleLineTitle(segment, 'group');
      }

      const allGroups = flattenGroups(doc.groups);
      let parentGroup: OrgGroupStructure | undefined;
      let missingSegments = segments;
      for (let k = segments.length - 1; k >= 1; k--) {
        const prefix = segments.slice(0, k);
        const matches = allGroups.filter(
          (group) =>
            group.path.length === prefix.length &&
            group.path.every((part, index) => part === prefix[index])
        );
        if (matches.length > 1) {
          throw new OrgTaskEditError(
            `Group path '${prefix.join('/')}' matches multiple groups in ${doc.sourcePath}.`,
            'ambiguous_group'
          );
        }
        if (matches.length === 1) {
          parentGroup = matches[0];
          missingSegments = segments.slice(k);
          break;
        }
      }

      const startLevel = parentGroup ? parentGroup.level + 1 : 1;
      const insertAt = parentGroup
        ? (mutation.position === 'start' ? parentGroup.directEndLine : parentGroup.endLine)
        : baseLines.length;
      missingGroupPlan = {
        segments,
        startLevel,
        missingSegments,
        insertAt,
        targetLevel: startLevel + missingSegments.length,
      };
    }
  } else {
    placement = resolvePlacement(doc, mutation);
  }

  if (missingGroupPlan) {
    const groupHeadingLines = missingGroupPlan.missingSegments.map((title, idx) =>
      makeLine(`${'*'.repeat(missingGroupPlan.startLevel + idx)} ${title}`, doc.eol)
    );
    const newLines = buildTaskLines(missingGroupPlan.targetLevel, doc.eol, {
      id: mutation.id,
      title: mutation.title,
      description: mutation.description,
      criteria: mutation.criteria,
      dependsOn: deps,
    });
    const insertChunks: OrgLine[] = [...groupHeadingLines, ...newLines];
    if (
      missingGroupPlan.insertAt < baseLines.length &&
      baseLines[missingGroupPlan.insertAt].text !== ''
    ) {
      insertChunks.push(makeLine('', doc.eol));
    }
    if (
      missingGroupPlan.insertAt > 0 &&
      baseLines[missingGroupPlan.insertAt - 1].text !== '' &&
      !/^\*+[ \t]+/.test(baseLines[missingGroupPlan.insertAt - 1].text)
    ) {
      insertChunks.unshift(makeLine('', doc.eol));
    }
    const groupLabel = missingGroupPlan.segments.join('/');
    const nextLines = replaceLineSpan(
      baseLines,
      missingGroupPlan.insertAt,
      missingGroupPlan.insertAt,
      insertChunks
    );
    return {
      nextLines,
      summary: `Create task '${mutation.id}' (${mutation.title}) in group '${groupLabel}'`,
      details: {
        taskId: mutation.id,
        group: groupLabel,
        level: missingGroupPlan.targetLevel,
      },
    };
  }

  const resolvedPlacement = placement!;
  const insertAt = isBlankDoc ? baseLines.length : resolvedPlacement.insertAt;
  const newLines = buildTaskLines(resolvedPlacement.targetLevel, doc.eol, {
    id: mutation.id,
    title: mutation.title,
    description: mutation.description,
    criteria: mutation.criteria,
    dependsOn: deps,
  });

  // Separate with a blank line when inserting before an existing line, or after a non-blank line.
  const insertChunks: OrgLine[] = [...newLines];
  if (insertAt < baseLines.length && baseLines[insertAt].text !== '') {
    insertChunks.push(makeLine('', doc.eol));
  }
  if (
    insertAt > 0 &&
    baseLines[insertAt - 1].text !== '' &&
    !/^\*+[ \t]+/.test(baseLines[insertAt - 1].text)
  ) {
    insertChunks.unshift(makeLine('', doc.eol));
  }

  const nextLines = replaceLineSpan(baseLines, insertAt, insertAt, insertChunks);
  return {
    nextLines,
    summary: `Create task '${mutation.id}' (${mutation.title}) in group '${resolvedPlacement.targetGroupLabel}'`,
    details: {
      taskId: mutation.id,
      group: resolvedPlacement.targetGroupLabel,
      level: resolvedPlacement.targetLevel,
    },
  };
}

function trailingBlankLinesCount(lines: OrgLine[], start: number, end: number): number {
  let count = 0;
  for (let i = end - 1; i >= start; i--) {
    if (lines[i].text === '') count++;
    else break;
  }
  return count;
}

function applyEdit(
  doc: OrgTasksDocument,
  mutation: EditOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  const hasAnyUpdate =
    mutation.title !== undefined ||
    mutation.description !== undefined ||
    mutation.criteria !== undefined ||
    mutation.dependsOn !== undefined ||
    (mutation.custom !== undefined && mutation.custom.length > 0);
  if (!hasAnyUpdate) {
    throw new OrgTaskEditError(
      'No edits specified. Pass at least one of --title, --description, --criteria, --depends-on, or --custom.',
      'no_edits_specified'
    );
  }
  if (mutation.title !== undefined) validateSingleLineTitle(mutation.title);
  if (mutation.dependsOn !== undefined) {
    for (const dep of mutation.dependsOn) validateTaskIdValue(dep, 'DEPENDS_ON');
  }
  if (mutation.custom) {
    for (const section of mutation.custom) {
      validateSingleLineTitle(section.title, 'custom section title');
      if (isReservedOrgTaskSectionTitle(section.title)) {
        throw new OrgTaskEditError(
          `Section '${section.title}' is a reserved task section and cannot be modified via --custom.`,
          'reserved_section_title'
        );
      }
    }
  }

  const target = findTask(doc, mutation.taskId);
  const offset = target.startLine;
  let slice = doc.lines.slice(target.startLine, target.endLine);

  const reparseSlice = (): OrgTaskStructure => {
    const temp = serializeDocument(slice, {
      hasBom: false,
      eol: doc.eol,
      trailingNewline: true,
      wasEmpty: false,
    });
    const parsed = parseOrgTasksDocument(temp, doc.sourcePath);
    return parsed.tasks[0];
  };

  if (mutation.title !== undefined) {
    const headingLine = slice[0];
    slice[0] = makeLine(
      `${'*'.repeat(target.level)} ${target.task.state} ${mutation.title}`,
      headingLine.eol || doc.eol
    );
  }

  if (mutation.dependsOn !== undefined) {
    const current = reparseSlice();
    slice = updateDependsOnInLines(slice, current, mutation.dependsOn, doc.eol);
  }

  if (mutation.description !== undefined) {
    const current = reparseSlice();
    const descSections = current.sections.filter((section) => section.kind === 'description');
    const newBodyLines = textToLines(mutation.description, doc.eol);

    if (descSections.length > 0) {
      // Remove extra description sections from bottom to top first, preserving the first one.
      for (let i = descSections.length - 1; i >= 1; i--) {
        slice = replaceLineSpan(slice, descSections[i].startLine, descSections[i].endLine, []);
      }
      const refreshed = reparseSlice();
      const firstDesc = refreshed.sections.find((section) => section.kind === 'description')!;
      const trailingBlanks = trailingBlankLinesCount(slice, firstDesc.contentStartLine, firstDesc.endLine);
      const preservedTail =
        trailingBlanks > 0 ? slice.slice(firstDesc.endLine - trailingBlanks, firstDesc.endLine) : [];
      slice = replaceLineSpan(slice, firstDesc.contentStartLine, firstDesc.endLine, [
        ...newBodyLines,
        ...preservedTail,
      ]);

      // Clear any non-empty direct body prose before the first child section so the edited description matches cleanly.
      const afterDescEdit = reparseSlice();
      const directHasText = slice
        .slice(afterDescEdit.directBodyStartLine, afterDescEdit.directBodyEndLine)
        .some((line) => line.text.trim() !== '');
      if (directHasText) {
        slice = replaceLineSpan(
          slice,
          afterDescEdit.directBodyStartLine,
          afterDescEdit.directBodyEndLine,
          []
        );
      }
    } else {
      const directHasText = slice
        .slice(current.directBodyStartLine, current.directBodyEndLine)
        .some((line) => line.text.trim() !== '');
      if (directHasText) {
        const trailingBlanks = trailingBlankLinesCount(
          slice,
          current.directBodyStartLine,
          current.directBodyEndLine
        );
        const preservedTail =
          trailingBlanks > 0
            ? slice.slice(current.directBodyEndLine - trailingBlanks, current.directBodyEndLine)
            : [];
        slice = replaceLineSpan(slice, current.directBodyStartLine, current.directBodyEndLine, [
          ...newBodyLines,
          ...preservedTail,
        ]);
      } else {
        const subStars = '*'.repeat(target.level + 1);
        const insertAt = current.sections[0]?.startLine ?? slice.length - trailingBlankLinesCount(slice, 0, slice.length);
        slice = replaceLineSpan(slice, insertAt, insertAt, [
          makeLine(`${subStars} Description`, doc.eol),
          ...newBodyLines,
        ]);
      }
    }
  }

  if (mutation.criteria !== undefined) {
    const current = reparseSlice();
    const criteriaSection = current.sections.find((section) => section.kind === 'criteria');
    const newBodyLines = textToLines(mutation.criteria, doc.eol);
    if (criteriaSection) {
      const trailingBlanks = trailingBlankLinesCount(
        slice,
        criteriaSection.contentStartLine,
        criteriaSection.endLine
      );
      const preservedTail =
        trailingBlanks > 0
          ? slice.slice(criteriaSection.endLine - trailingBlanks, criteriaSection.endLine)
          : [];
      slice = replaceLineSpan(slice, criteriaSection.contentStartLine, criteriaSection.endLine, [
        ...newBodyLines,
        ...preservedTail,
      ]);
    } else {
      const subStars = '*'.repeat(target.level + 1);
      const evidenceOrCustom = current.sections.find(
        (section) => section.kind === 'evidence' || section.kind === 'custom'
      );
      const insertAt =
        evidenceOrCustom?.startLine ?? slice.length - trailingBlankLinesCount(slice, 0, slice.length);
      slice = replaceLineSpan(slice, insertAt, insertAt, [
        makeLine(`${subStars} Acceptance Criteria`, doc.eol),
        ...newBodyLines,
      ]);
    }
  }

  if (mutation.custom) {
    for (const customUpdate of mutation.custom) {
      const current = reparseSlice();
      const existingSection = current.sections.find(
        (section) => section.kind === 'custom' && section.title === customUpdate.title
      );
      const newBodyLines = textToLines(customUpdate.content, doc.eol);
      if (existingSection) {
        const trailingBlanks = trailingBlankLinesCount(
          slice,
          existingSection.contentStartLine,
          existingSection.endLine
        );
        const preservedTail =
          trailingBlanks > 0
            ? slice.slice(existingSection.endLine - trailingBlanks, existingSection.endLine)
            : [];
        slice = replaceLineSpan(slice, existingSection.contentStartLine, existingSection.endLine, [
          ...newBodyLines,
          ...preservedTail,
        ]);
      } else {
        const subStars = '*'.repeat(target.level + 1);
        const insertAt = slice.length - trailingBlankLinesCount(slice, 0, slice.length);
        slice = replaceLineSpan(slice, insertAt, insertAt, [
          makeLine(`${subStars} ${customUpdate.title}`, doc.eol),
          ...newBodyLines,
        ]);
      }
    }
  }

  const nextLines = replaceLineSpan(doc.lines, offset, target.endLine, slice);
  const editedFields = [
    mutation.title !== undefined ? 'title' : '',
    mutation.description !== undefined ? 'description' : '',
    mutation.criteria !== undefined ? 'criteria' : '',
    mutation.dependsOn !== undefined ? 'dependsOn' : '',
    mutation.custom?.length ? `custom(${mutation.custom.map((c) => c.title).join(', ')})` : '',
  ].filter(Boolean);

  return {
    nextLines,
    summary: `Edit task '${mutation.taskId}' (${editedFields.join(', ')})`,
    details: { taskId: mutation.taskId, editedFields },
  };
}

function applyRemove(
  doc: OrgTasksDocument,
  mutation: RemoveOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  const target = findTask(doc, mutation.taskId);
  const subtree = doc.tasks.filter((entry) => entry.startLine >= target.startLine && entry.startLine < target.endLine);
  const subtreeIds = new Set(subtree.map(({ task }) => task.id));
  if (target.task.state === 'DONE') {
    throw new OrgTaskEditError(
      `Cannot remove task '${target.task.id}': completed (DONE) tasks are protected from removal.`,
      'cannot_remove_done'
    );
  }
  const nonPending = subtree.find(({ task }) => task.state !== 'TODO');
  if (nonPending) {
    throw new OrgTaskEditError(
      `Cannot remove task '${target.task.id}': '${nonPending.task.id}' is ${nonPending.task.state}.`,
      'cannot_remove_started'
    );
  }
  if (subtree.some(({ task }) => task.evidence !== undefined)) {
    throw new OrgTaskEditError(
      `Cannot remove task '${target.task.id}': tasks with existing Evidence are protected from removal.`,
      'cannot_remove_with_evidence'
    );
  }
  const referrers = doc.tasks
    .filter(({ task }) => !subtreeIds.has(task.id) && task.dependencies.some((id) => subtreeIds.has(id)))
    .map((entry) => entry.task.id);
  if (referrers.length > 0) {
    throw new OrgTaskEditError(
      `Cannot remove task '${target.task.id}' because it or a descendant is referenced in DEPENDS_ON by: ${referrers.join(', ')}.`,
      'cannot_remove_referenced',
      { fix: `Update DEPENDS_ON on ${referrers.join(', ')} before removing '${target.task.id}'.` }
    );
  }

  const nextLines = replaceLineSpan(doc.lines, target.startLine, target.endLine, []);
  const groupLabel = target.groupPath.length ? target.groupPath.join('/') : '/';
  return {
    nextLines,
    summary: `Remove task '${target.task.id}' (${target.task.title}) from group '${groupLabel}' at line ${target.task.line}`,
    details: {
      taskId: target.task.id,
      group: groupLabel,
      line: target.task.line,
      ...(doc.identityMode === 'native' ? {
        removed: subtree.map(({ task }) => ({ orgId: task.id, position: task.position })),
      } : {}),
    },
  };
}

function applyReorder(
  doc: OrgTasksDocument,
  mutation: ReorderOrgTasksMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  if (mutation.taskIds.length < 2) {
    throw new OrgTaskEditError(
      'task reorder requires at least two task IDs.',
      'insufficient_tasks'
    );
  }
  const seen = new Set<string>();
  for (const id of mutation.taskIds) {
    if (seen.has(id)) {
      throw new OrgTaskEditError(
        `Duplicate task ID '${id}' in reorder list.`,
        'duplicate_reorder_id'
      );
    }
    seen.add(id);
  }

  const requestedTasks = mutation.taskIds.map((id) => findTask(doc, id));
  const groupKey = requestedTasks[0].parentGroupStartLine;
  const parentId = requestedTasks[0].task.parentId;
  const groupLabel = requestedTasks[0].groupPath.length ? requestedTasks[0].groupPath.join('/') : '/';
  for (const entry of requestedTasks.slice(1)) {
    if (entry.parentGroupStartLine !== groupKey || entry.task.parentId !== parentId) {
      const otherLabel = entry.groupPath.length ? entry.groupPath.join('/') : '/';
      throw new OrgTaskEditError(
        `All reordered tasks must share the same direct parent group ('${requestedTasks[0].task.id}' is in '${groupLabel}', but '${entry.task.id}' is in '${otherLabel}').`,
        'cross_group_reorder',
        { fix: 'Use "openspec task move" to move tasks across groups.' }
      );
    }
  }

  const beforeGroupOrder = doc.tasks
    .filter((entry) => entry.parentGroupStartLine === groupKey && entry.task.parentId === parentId)
    .map((entry) => entry.task.id);

  // Slots in current document order; unselected sibling tasks remain untouched.
  const slots = [...requestedTasks].sort((a, b) => a.startLine - b.startLine);
  const slicesByRequestedOrder = requestedTasks.map((entry) =>
    doc.lines.slice(entry.startLine, entry.endLine)
  );

  // Apply slot replacements from bottom to top so earlier line indices never shift.
  let nextLines = [...doc.lines];
  for (let i = slots.length - 1; i >= 0; i--) {
    const slot = slots[i];
    nextLines = replaceLineSpan(nextLines, slot.startLine, slot.endLine, slicesByRequestedOrder[i]);
  }

  const selectedSet = new Set(mutation.taskIds);
  let cursor = 0;
  const afterGroupOrder = beforeGroupOrder.map((id) =>
    selectedSet.has(id) ? mutation.taskIds[cursor++] : id
  );

  return {
    nextLines,
    summary: `Reorder tasks in '${groupLabel}': [${beforeGroupOrder.join(', ')}] -> [${afterGroupOrder.join(', ')}]`,
    details: {
      group: groupLabel,
      beforeOrder: beforeGroupOrder,
      afterOrder: afterGroupOrder,
    },
  };
}

function shiftTaskSliceStarLevels(
  doc: OrgTasksDocument,
  task: OrgTaskStructure,
  targetLevel: number
): OrgLine[] {
  const delta = targetLevel - task.level;
  const headingLineIndices = new Set([
    task.headingLine,
    ...task.subheadings.map((sub) => sub.line),
  ]);
  const shifted: OrgLine[] = [];
  for (let lineIdx = task.startLine; lineIdx < task.endLine; lineIdx++) {
    const line = doc.lines[lineIdx];
    if (delta !== 0 && headingLineIndices.has(lineIdx)) {
      const starsMatch = /^(\*+)(.*)$/.exec(line.text);
      if (starsMatch) {
        const nextStars = '*'.repeat(starsMatch[1].length + delta);
        shifted.push(makeLine(`${nextStars}${starsMatch[2]}`, line.eol));
        continue;
      }
    }
    shifted.push(line);
  }
  return shifted;
}

function applyMove(
  doc: OrgTasksDocument,
  mutation: MoveOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  const sourceTask = findTask(doc, mutation.taskId);
  const anchorId = mutation.before ?? mutation.after;
  if (anchorId === sourceTask.task.id) {
    throw new OrgTaskEditError(
      `Cannot move task '${sourceTask.task.id}' relative to itself.`,
      'self_anchor'
    );
  }

  const placement = resolvePlacement(doc, mutation);
  const anchor = anchorId ? findTask(doc, anchorId) : undefined;
  if (anchor && anchor.startLine > sourceTask.startLine && anchor.startLine < sourceTask.endLine) {
    throw new OrgTaskEditError('A task cannot be moved relative to its own descendant.', 'descendant_anchor');
  }
  if (anchor?.task.parentId) {
    const parent = findTask(doc, anchor.task.parentId);
    if (parent.task.state === 'DONE' || parent.task.state === 'CANCELLED') {
      throw new OrgTaskEditError('Cannot move a task into a closed parent task.', 'parent_closed');
    }
  }
  const shiftedSlice = shiftTaskSliceStarLevels(doc, sourceTask, placement.targetLevel);
  const removedCount = sourceTask.endLine - sourceTask.startLine;
  const withoutSource = replaceLineSpan(doc.lines, sourceTask.startLine, sourceTask.endLine, []);
  const adjustedInsertAt =
    placement.insertAt >= sourceTask.endLine
      ? placement.insertAt - removedCount
      : placement.insertAt;
  const nextLines = replaceLineSpan(withoutSource, adjustedInsertAt, adjustedInsertAt, shiftedSlice);

  const fromGroup = sourceTask.groupPath.length ? sourceTask.groupPath.join('/') : '/';
  return {
    nextLines,
    summary: `Move task '${sourceTask.task.id}' from '${fromGroup}' (level ${sourceTask.level}) to '${placement.targetGroupLabel}' (level ${placement.targetLevel})`,
    details: {
      taskId: sourceTask.task.id,
      fromGroup,
      toGroup: placement.targetGroupLabel,
      fromLevel: sourceTask.level,
      toLevel: placement.targetLevel,
    },
  };
}

function applyNativeSplit(doc: OrgTasksDocument, mutation: SplitOrgTaskMutation, seed: string) {
  const source = findTask(doc, mutation.taskId);
  if (mutation.mode !== 'children' && mutation.mode !== 'siblings') {
    throw new OrgTaskEditError('Native split requires --mode children or --mode siblings.', 'split_mode_required');
  }
  if (source.task.state === 'DONE' || source.task.state === 'CANCELLED' || doc.tasks.some(({ task }) => task.parentId === source.task.id)) {
    throw new OrgTaskEditError('Only a TODO or DOING leaf task can be split.', 'cannot_split_task');
  }
  if (mutation.parts.length < 2) throw new OrgTaskEditError('Split requires at least two new tasks.', 'insufficient_split_parts');
  const idByPart = new Map<string, string>();
  const replacement: OrgLine[] = [];
  for (const [index, part] of mutation.parts.entries()) {
    validateTaskIdValue(part.id, 'split part label');
    validateSingleLineTitle(part.title);
    if (!part.criteria?.trim()) throw new OrgTaskEditError('Each new task requires acceptance criteria.', 'missing_criteria');
    if (idByPart.has(part.id)) throw new OrgTaskEditError(`Duplicate split part label '${part.id}'.`, 'duplicate_task_id');
    const id = previewOrgId(seed, index);
    idByPart.set(part.id, id);
    replacement.push(...buildTaskLines(source.level + (mutation.mode === 'children' ? 1 : 0), doc.eol, {
      ...part, id, native: true,
    }));
  }
  if (mutation.mode === 'children') {
    if (mutation.redirects?.length) throw new OrgTaskEditError('Child split retains downstream references to the parent.', 'unexpected_split_redirect');
    return {
      nextLines: replaceLineSpan(doc.lines, source.endLine, source.endLine, replacement),
      summary: `Split '${source.task.id}' into child tasks`,
      details: { taskId: source.task.id, newTaskIds: [...idByPart.values()] },
    };
  }
  const downstream = doc.tasks.filter(({ task }) => task.dependencies.includes(source.task.id));
  const redirects = new Map<string, string[]>();
  for (const { taskId, partIds } of mutation.redirects ?? []) {
    if (redirects.has(taskId) || !downstream.some(({ task }) => task.id === taskId) || !partIds.length) {
      throw new OrgTaskEditError(`Invalid split redirect for '${taskId}'.`, 'invalid_split_redirect');
    }
    redirects.set(taskId, partIds.map((label) => {
      const orgId = idByPart.get(label);
      if (!orgId) throw new OrgTaskEditError(`Unknown split part '${label}'.`, 'invalid_split_redirect');
      return orgId;
    }));
  }
  for (const { task } of downstream) {
    if (!redirects.has(task.id)) throw new OrgTaskEditError(`Specify replacement dependencies for '${task.id}' with --redirect.`, 'split_redirect_required');
  }
  const history = source.sections.filter((section) => section.kind === 'evidence' || section.title === ORG_TASK_HISTORICAL_EVIDENCE);
  const siblings = mutation.parts.flatMap((part, index) => {
    const lines = buildTaskLines(source.level, doc.eol, {
      ...part,
      id: idByPart.get(part.id)!,
      dependsOn: [...new Set([...source.task.dependencies, ...(part.dependsOn ?? [])])],
      native: true,
    });
    if (index === 0 && history.length) {
      lines.push(makeLine(`${'*'.repeat(source.level + 1)} ${ORG_TASK_HISTORICAL_EVIDENCE}`, doc.eol));
      lines.push(makeLine(`Source task: id:${source.task.id}`, doc.eol));
      for (const section of history) lines.push(...doc.lines.slice(section.contentStartLine, section.endLine));
    }
    return lines;
  });
  let nextLines = doc.lines.slice();
  for (const target of [...downstream].reverse()) {
    const dependsOn = target.task.dependencies.flatMap((id) => id === source.task.id ? redirects.get(target.task.id)! : [id]);
    nextLines = updateDependsOnInLines(nextLines, target, [...new Set(dependsOn)], doc.eol);
  }
  nextLines = replaceLineSpan(nextLines, source.startLine, source.endLine, siblings);
  return {
    nextLines,
    summary: `Replaced '${source.task.id}' with sibling tasks`,
    details: {
      taskId: source.task.id,
      newTaskIds: [...idByPart.values()],
      redirects: [...redirects].map(([orgId, dependsOn]) => ({ orgId, dependsOn })),
    },
  };
}

function applySplit(
  doc: OrgTasksDocument,
  mutation: SplitOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; details: Record<string, unknown> } {
  if (mutation.mode !== undefined || mutation.redirects !== undefined) {
    throw new OrgTaskEditError('Migrate legacy task IDs before using native split modes.', 'legacy_task_ids');
  }
  const sourceTask = findTask(doc, mutation.taskId);
  if (sourceTask.task.state === 'DONE') {
    throw new OrgTaskEditError(
      `Cannot split task '${sourceTask.task.id}': completed (DONE) tasks cannot be split.`,
      'cannot_split_done'
    );
  }
  if (mutation.parts.length < 2) {
    throw new OrgTaskEditError(
      'task split requires at least two replacement tasks.',
      'insufficient_split_parts'
    );
  }

  const newIds = new Set<string>();
  const otherExistingIds = new Set(
    doc.tasks.filter((entry) => entry.task.id !== sourceTask.task.id).map((entry) => entry.task.id)
  );
  for (const part of mutation.parts) {
    validateTaskIdValue(part.id);
    validateSingleLineTitle(part.title);
    if (newIds.has(part.id)) {
      throw new OrgTaskEditError(
        `Duplicate new TASK_ID '${part.id}' in split specification.`,
        'duplicate_task_id'
      );
    }
    if (otherExistingIds.has(part.id)) {
      throw new OrgTaskEditError(
        `New TASK_ID '${part.id}' conflicts with an existing task in ${doc.sourcePath}.`,
        'duplicate_task_id'
      );
    }
    for (const dep of part.dependsOn ?? []) {
      validateTaskIdValue(dep, 'DEPENDS_ON');
    }
    newIds.add(part.id);
  }

  const evidenceSection = sourceTask.sections.find((section) => section.kind === 'evidence');
  const evidenceLines = evidenceSection
    ? doc.lines.slice(evidenceSection.startLine, evidenceSection.endLine)
    : undefined;

  // Update downstream/other tasks referencing old ID (1-for-1 line updates preserve line indices).
  let workingLines = [...doc.lines];
  const updatedDownstreamIds: string[] = [];
  const allNewIds = mutation.parts.map((part) => part.id);
  const otherTasksBottomUp = doc.tasks
    .filter((entry) => entry.task.id !== sourceTask.task.id)
    .sort((a, b) => b.startLine - a.startLine);

  for (const other of otherTasksBottomUp) {
    if (!other.task.dependencies.includes(sourceTask.task.id)) continue;
    const expandedDeps: string[] = [];
    for (const dep of other.task.dependencies) {
      if (dep === sourceTask.task.id) {
        expandedDeps.push(...allNewIds);
      } else {
        expandedDeps.push(dep);
      }
    }
    const dedupedDeps = [...new Set(expandedDeps)];
    workingLines = updateDependsOnInLines(workingLines, other, dedupedDeps, doc.eol);
    updatedDownstreamIds.unshift(other.task.id);
  }

  // Re-locate sourceTask in workingLines in case any task BEFORE sourceTask changed line count
  // (though valid dependencies should only be AFTER sourceTask).
  const refreshedSource =
    parseOrgTasksDocument(
      serializeDocument(workingLines, {
        hasBom: false,
        eol: doc.eol,
        trailingNewline: doc.trailingNewline,
        wasEmpty: doc.lines.length === 0,
      }),
      doc.sourcePath
    ).tasks.find((entry) => entry.task.id === sourceTask.task.id)!;

  const replacementLines: OrgLine[] = [];
  mutation.parts.forEach((part, index) => {
    const inheritedDeps = index === 0 ? sourceTask.task.dependencies : [];
    const mergedDeps = [...new Set([...inheritedDeps, ...(part.dependsOn ?? [])])];
    replacementLines.push(
      ...buildTaskLines(refreshedSource.level, doc.eol, {
        id: part.id,
        title: part.title,
        description: part.description,
        criteria: part.criteria,
        dependsOn: mergedDeps,
        evidenceLines: index === 0 ? evidenceLines : undefined,
      })
    );
  });

  // Preserve trailing blank line separator if the original task had one.
  const trailingBlanks = trailingBlankLinesCount(
    workingLines,
    refreshedSource.startLine,
    refreshedSource.endLine
  );
  for (let i = 0; i < trailingBlanks; i++) {
    replacementLines.push(makeLine('', doc.eol));
  }

  const nextLines = replaceLineSpan(
    workingLines,
    refreshedSource.startLine,
    refreshedSource.endLine,
    replacementLines
  );

  return {
    nextLines,
    summary: `Split task '${sourceTask.task.id}' into [${allNewIds.join(', ')}]${updatedDownstreamIds.length ? ` (updated DEPENDS_ON on: ${updatedDownstreamIds.join(', ')})` : ''}`,
    details: {
      taskId: sourceTask.task.id,
      newTaskIds: allNewIds,
      updatedDependenciesOn: updatedDownstreamIds,
    },
  };
}

function validateIsoTimestamp(value: string): string {
  if (!value || /[\r\n]/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new OrgTaskEditError(
      `Invalid timestamp '${value}': expected an ISO-8601 date-time string.`,
      'invalid_recorded_at'
    );
  }
  return value;
}

function deriveEvidenceSummary(body: string, explicitSummary?: string): string {
  if (explicitSummary !== undefined) {
    validateSingleLineTitle(explicitSummary, 'evidence summary');
    return explicitSummary;
  }
  const firstLine =
    body
      .split(/\r\n|\r|\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find(Boolean) ?? '';
  const codePoints = [...firstLine];
  if (codePoints.length <= 80) return firstLine;
  return `${codePoints.slice(0, 77).join('')}...`;
}

function buildEvidenceRecordLines(options: {
  level: number;
  result: OrgTaskEvidenceResult;
  recordedAt: string;
  summary: string;
  criteriaSha256: string | null;
  body: string;
  eol: '\r\n' | '\n';
}): OrgLine[] {
  const stars = '*'.repeat(options.level);
  const lines: OrgLine[] = [
    makeLine(
      `${stars} [${options.result.toUpperCase()}] ${options.recordedAt} ${options.summary}`,
      options.eol
    ),
    makeLine(':PROPERTIES:', options.eol),
    makeLine(`:RESULT: ${options.result}`, options.eol),
  ];
  if (options.criteriaSha256 !== null) {
    lines.push(makeLine(`:CRITERIA_SHA256: ${options.criteriaSha256}`, options.eol));
  }
  lines.push(makeLine(`:RECORDED_AT: ${options.recordedAt}`, options.eol));
  lines.push(makeLine(':END:', options.eol));
  lines.push(...textToLines(options.body.trim(), options.eol));
  return lines;
}

function appendEvidenceLinesToTask(
  lines: OrgLine[],
  target: OrgTaskStructure,
  recordOptions: {
    result: OrgTaskEvidenceResult;
    recordedAt: string;
    summary: string;
    criteriaSha256: string | null;
    body: string;
    eol: '\r\n' | '\n';
  }
): OrgLine[] {
  const existingEvidence = target.sections.find((section) => section.kind === 'evidence');
  const recordLines = buildEvidenceRecordLines({
    level: target.level + 2,
    ...recordOptions,
  });

  if (existingEvidence) {
    const trailingBlanks = trailingBlankLinesCount(
      lines,
      existingEvidence.contentStartLine,
      existingEvidence.endLine
    );
    const insertAt = existingEvidence.endLine - trailingBlanks;
    return replaceLineSpan(lines, insertAt, insertAt, recordLines);
  }

  const trailingBlanks = trailingBlankLinesCount(lines, target.startLine, target.endLine);
  const insertAt = target.endLine - trailingBlanks;
  const headingLine = makeLine(`${'*'.repeat(target.level + 1)} Evidence`, recordOptions.eol);
  return replaceLineSpan(lines, insertAt, insertAt, [headingLine, ...recordLines]);
}

function setTaskHeadingState(
  line: OrgLine,
  nextState: OrgTaskState,
  eol: '\r\n' | '\n'
): OrgLine {
  const updated = line.text.replace(/^(\*+[ \t]+)(?:TODO|DOING|DONE|CANCELLED)(?=[ \t]|$)/, `$1${nextState}`);
  return makeLine(updated, line.eol || eol);
}

function applyEvidence(
  doc: OrgTasksDocument,
  mutation: RecordOrgTaskEvidenceMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  const target = findTask(doc, mutation.taskId);
  if (!isOrgTaskWritableEvidenceResult(mutation.result)) {
    throw new OrgTaskEditError(
      `Invalid evidence result '${mutation.result}': expected pass, fail, partial, or blocked.`,
      'invalid_evidence_result'
    );
  }
  const normalizedBody = mutation.body.trim();
  if (!normalizedBody) {
    throw new OrgTaskEditError(
      `Evidence body for task '${target.task.id}' must be non-empty.`,
      'empty_evidence_body'
    );
  }
  const criteriaSha256 = computeCriteriaSha256(target.task.criteria);
  if (criteriaSha256 === null) {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' has no acceptance criteria; add acceptance criteria before recording evidence.`,
      'missing_criteria',
      { fix: `Run 'openspec task edit ${target.task.id} --criteria "..."' first.` }
    );
  }

  const recordedAt = validateIsoTimestamp(mutation.recordedAt ?? new Date().toISOString());
  const summary = deriveEvidenceSummary(normalizedBody, mutation.summary);
  const nextLines = appendEvidenceLinesToTask(doc.lines, target, {
    result: mutation.result,
    recordedAt,
    summary,
    criteriaSha256,
    body: normalizedBody,
    eol: doc.eol,
  });

  return {
    nextLines,
    changed: true,
    summary: `Recorded ${mutation.result} evidence for task '${target.task.id}' (${criteriaSha256.slice(0, 12)})`,
    details: {
      taskId: target.task.id,
      result: mutation.result,
      criteriaSha256,
      recordedAt,
      summary,
    },
  };
}

const TASK_START_GUIDANCE = {
  code: 'review_task_granularity',
  message: 'Before implementation, check for independent outcomes, unclear acceptance criteria, or missing inputs. If splitting is needed, propose children when the parent remains one deliverable, or sibling replacements otherwise. Explain criteria and dependencies and obtain approval before splitting. For an existing parent, work through its children before overall acceptance.',
};

function applyStart(doc: OrgTasksDocument, taskId: string) {
  if (doc.identityMode !== 'native') {
    throw new OrgTaskEditError('Migrate the legacy task list before starting tasks.', 'legacy_task_ids');
  }
  const target = findTask(doc, taskId);
  const { task } = target;
  if (task.state === 'DONE' || task.state === 'CANCELLED') {
    throw new OrgTaskEditError(`Task '${taskId}' is already ${task.state}.`, 'task_closed');
  }
  const evaluation = evaluateOrgTasksReadiness(doc);
  const byId = new Map(evaluation.tasks.map((entry) => [entry.taskId, entry]));
  const blocking = new Set<string>();
  for (let cursor = target; ; cursor = findTask(doc, cursor.task.parentId!)) {
    for (const dep of cursor.task.dependencies) if (!byId.get(dep)?.ready) blocking.add(dep);
    if (!cursor.task.parentId) break;
  }
  if (blocking.size) throw new OrgTaskEditError(`Task '${taskId}' has unfinished prerequisites: ${[...blocking].join(', ')}.`, 'unsatisfied_dependency');
  const baseDetails = { taskId, orgId: taskId, position: task.position, state: 'DOING' };
  if (task.state === 'DOING') {
    return { nextLines: doc.lines, changed: false, summary: `Continue task '${taskId}'`, details: baseDetails };
  }
  const nextLines = doc.lines.slice();
  nextLines[target.headingLine] = setTaskHeadingState(nextLines[target.headingLine], 'DOING', doc.eol);
  return { nextLines, changed: true, summary: `Started task '${taskId}'`, details: { ...baseDetails, guidance: TASK_START_GUIDANCE } };
}

function applyStartNext(doc: OrgTasksDocument) {
  if (doc.identityMode !== 'native' && doc.tasks.length) {
    throw new OrgTaskEditError('Migrate the legacy task list before starting tasks.', 'legacy_task_ids');
  }
  const readiness = evaluateOrgTasksReadiness(doc);
  const next = nextNativeOrgTask(doc.tasks.map(({ task }) => task), new Set(readiness.tasks.filter((entry) => entry.ready).map((entry) => entry.taskId)));
  if (next.state !== 'ready') {
    return { nextLines: doc.lines, changed: false, summary: 'No Org task started', details: { next } };
  }
  const started = applyStart(doc, next.orgId!);
  return { ...started, details: { ...started.details, next: { ...next, taskState: 'DOING' } } };
}

function summarizeNativeAncestors(lines: OrgLine[], doc: OrgTasksDocument, task: OrgTaskStructure) {
  const summarized: string[] = [];
  let parentId = task.task.parentId;
  while (parentId) {
    const updated = parseOrgTasksDocument(serializeDocument(lines, { ...doc, wasEmpty: false }), doc.sourcePath);
    const parent = findTask(updated, parentId);
    const evaluation = evaluateOrgTasksReadiness(updated).tasks.find((entry) => entry.taskId === parentId)!;
    if ((parent.task.state !== 'TODO' && parent.task.state !== 'DOING') || !evaluation.canSummarize) break;
    lines[parent.headingLine] = setTaskHeadingState(lines[parent.headingLine], 'DONE', doc.eol);
    summarized.push(parentId);
    parentId = parent.task.parentId;
  }
  return summarized;
}

function applyDone(
  doc: OrgTasksDocument,
  mutation: MarkOrgTaskDoneMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  const target = findTask(doc, mutation.taskId);
  if (doc.identityMode === 'native' && target.task.state !== 'DOING' && target.task.state !== 'DONE') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' must be DOING before it can be marked DONE.`,
      'task_not_doing'
    );
  }
  const readiness = evaluateOrgTasksReadiness(doc);
  const evaluation = readiness.tasks.find((entry) => entry.taskId === target.task.id)!;

  if (evaluation.unfinishedChildren?.length || (evaluation.criteriaSha256 === null && evaluation.canSummarize === false)) {
    throw new OrgTaskEditError(`Task '${target.task.id}' cannot be completed from its child tasks.`, 'unfinished_children');
  }
  if (evaluation.criteriaSha256 === null && !evaluation.canSummarize) {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' cannot be marked DONE without acceptance criteria.`,
      'missing_criteria',
      { fix: `Add acceptance criteria with 'openspec task edit ${target.task.id} --criteria "..."'.` }
    );
  }

  if (!evaluation.validPass && !evaluation.canSummarize) {
    if (evaluation.status === 'stale_evidence') {
      throw new OrgTaskEditError(
        `Task '${target.task.id}' cannot be marked DONE: existing pass evidence is stale because acceptance criteria changed (current SHA-256: ${evaluation.criteriaSha256}).`,
        'stale_evidence',
        { fix: `Record fresh pass evidence for task '${target.task.id}' with 'openspec task evidence ${target.task.id} --result pass ...'.` }
      );
    }
    if (evaluation.status === 'latest_not_pass') {
      throw new OrgTaskEditError(
        `Task '${target.task.id}' cannot be marked DONE: latest matching evidence result is '${evaluation.latestMatchingRecord?.result ?? 'unknown'}', not 'pass'.`,
        'latest_evidence_not_pass',
        { fix: `Re-verify and record 'pass' evidence for task '${target.task.id}'.` }
      );
    }
    throw new OrgTaskEditError(
      `Task '${target.task.id}' cannot be marked DONE: no passing verification evidence exists for the current acceptance criteria.`,
      'missing_evidence',
      { fix: `Run 'openspec task evidence ${target.task.id} --result pass --body "..."' before marking DONE.` }
    );
  }

  if (evaluation.unsatisfiedDependencies.length > 0) {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' cannot be marked DONE because prerequisite dependencies are not verified DONE: ${evaluation.unsatisfiedDependencies.join(', ')}.`,
      'unsatisfied_dependency',
      { fix: `Verify and mark prerequisite task(s) DONE first: ${evaluation.unsatisfiedDependencies.join(', ')}.` }
    );
  }

  if (target.task.state === 'DONE') {
    return {
      nextLines: doc.lines,
      changed: false,
      summary: `Task '${target.task.id}' is already DONE with valid evidence.`,
      details: {
        taskId: target.task.id,
        state: 'DONE',
        alreadyDone: true,
        criteriaSha256: evaluation.criteriaSha256,
      },
    };
  }

  const nextLines = [...doc.lines];
  nextLines[target.headingLine] = setTaskHeadingState(
    nextLines[target.headingLine],
    'DONE',
    doc.eol
  );

  const summarized = doc.identityMode === 'native' ? summarizeNativeAncestors(nextLines, doc, target) : [];
  return {
    nextLines,
    changed: true,
    summary: `Marked task '${target.task.id}' DONE`,
    details: {
      taskId: target.task.id,
      state: 'DONE',
      alreadyDone: false,
      criteriaSha256: evaluation.criteriaSha256,
      ...(summarized.length ? { summarized } : {}),
    },
  };
}

function isDatedMutation(mutation: OrgTaskMutation): mutation is Extract<OrgTaskMutation, { type: 'evidence' | 'reopen' | 'cancel' }> {
  return mutation.type === 'evidence' || mutation.type === 'reopen' || mutation.type === 'cancel';
}

function cancellationLines(doc: OrgTasksDocument, task: OrgTaskStructure, reason: string, recordedAt: string) {
  return [
    makeLine(`${'*'.repeat(task.level + 1)} ${ORG_TASK_CANCELLATION}`, doc.eol),
    makeLine(`Recorded at: ${recordedAt}`, doc.eol),
    ...textToLines(reason, doc.eol),
  ];
}

function applyCancel(
  doc: OrgTasksDocument,
  mutation: Extract<OrgTaskMutation, { type: 'cancel' }>,
  commit?: { previewHash?: string }
) {
  if (doc.identityMode !== 'native') throw new OrgTaskEditError('Migrate the legacy task list before cancelling tasks.', 'legacy_task_ids');
  if (!mutation.reason) throw new OrgTaskEditError('Cancellation requires a non-empty reason.', 'missing_cancellation_reason');
  const target = findTask(doc, mutation.taskId);
  const { task } = target;
  if (task.state === 'DONE') throw new OrgTaskEditError('Reopen a DONE task before cancelling it.', 'task_done');
  if (task.state === 'CANCELLED') return { nextLines: doc.lines, changed: false, summary: `Task '${task.id}' is already CANCELLED`, details: { taskId: task.id, state: task.state } };
  const affected = doc.tasks.filter((entry) => entry.startLine >= target.startLine && entry.startLine < target.endLine
    && (entry.task.state === 'TODO' || entry.task.state === 'DOING'));
  if (affected.length > 1 && commit && commit.previewHash === undefined) {
    throw new OrgTaskEditError('Cancelling a task with open descendants requires --preview and a matching --preview-hash.', 'cancel_preview_required');
  }
  if (affected.some((entry) => entry.task.cancellation !== undefined)) {
    throw new OrgTaskEditError('A task already contains a cancellation record.', 'duplicate_cancellation');
  }
  const recordedAt = validateIsoTimestamp(mutation.recordedAt!);
  let nextLines = doc.lines.slice();
  for (const affectedTask of [...affected].reverse()) {
    const currentDoc = parseOrgTasksDocument(serializeDocument(nextLines, { ...doc, wasEmpty: false }), doc.sourcePath);
    const entry = findTask(currentDoc, affectedTask.task.id);
    nextLines[entry.headingLine] = setTaskHeadingState(nextLines[entry.headingLine], 'CANCELLED', doc.eol);
    nextLines = replaceLineSpan(nextLines, entry.endLine, entry.endLine, cancellationLines(doc, entry, mutation.reason, recordedAt));
  }
  const summarized = summarizeNativeAncestors(nextLines, doc, target);
  const affectedIds = new Set(affected.map((entry) => entry.task.id));
  const dependentTaskIds = doc.tasks.filter(({ task: other }) => other.state !== 'CANCELLED'
    && !affectedIds.has(other.id) && other.dependencies.some((id) => affectedIds.has(id))).map(({ task: other }) => other.id);
  return {
    nextLines,
    changed: true,
    summary: `Cancelled task '${task.id}'${affected.length > 1 ? ` and ${affected.length - 1} unfinished descendant(s)` : ''}`,
    details: {
      taskId: task.id, state: 'CANCELLED', recordedAt, dependentTaskIds, summarized,
      cancelled: affected.map(({ task: entry }) => ({ orgId: entry.id, position: entry.position })),
    },
  };
}

function applyReopen(
  doc: OrgTasksDocument,
  mutation: ReopenOrgTaskMutation
): { nextLines: OrgLine[]; summary: string; changed: boolean; details: Record<string, unknown> } {
  const target = findTask(doc, mutation.taskId);
  if (target.task.state !== 'DONE') {
    throw new OrgTaskEditError(
      `Task '${target.task.id}' is currently ${target.task.state} and cannot be reopened.`,
      'task_not_done'
    );
  }

  const recordedAt = validateIsoTimestamp(mutation.recordedAt ?? new Date().toISOString());
  const reasonBody = mutation.reason?.trim() || 'Reopened for rework';
  const summary = deriveEvidenceSummary(reasonBody);
  const criteriaSha256 = computeCriteriaSha256(target.task.criteria);

  const linesWithTodo = [...doc.lines];
  linesWithTodo[target.headingLine] = setTaskHeadingState(
    linesWithTodo[target.headingLine],
    'TODO',
    doc.eol
  );

  let nextLines = appendEvidenceLinesToTask(linesWithTodo, target, {
    result: 'reopened',
    recordedAt,
    summary,
    criteriaSha256,
    body: reasonBody,
    eol: doc.eol,
  });

  const reopenedAncestors: string[] = [];
  if (doc.identityMode === 'native') {
    for (let parentId = target.task.parentId; parentId;) {
      const updated = parseOrgTasksDocument(serializeDocument(nextLines, { ...doc, wasEmpty: false }), doc.sourcePath);
      const parent = findTask(updated, parentId);
      if (parent.task.state === 'DONE') {
        nextLines[parent.headingLine] = setTaskHeadingState(nextLines[parent.headingLine], 'DOING', doc.eol);
        reopenedAncestors.push(parentId);
      }
      const parentCriteria = computeCriteriaSha256(parent.task.criteria);
      if (parentCriteria !== null && parent.task.state !== 'CANCELLED') {
        nextLines = appendEvidenceLinesToTask(nextLines, parent, {
          result: 'reopened', recordedAt, summary: 'Child task reopened', criteriaSha256: parentCriteria,
          body: `Child task id:${target.task.id} reopened. ${reasonBody}`, eol: doc.eol,
        });
      }
      parentId = parent.task.parentId;
    }
  }
  const affected = new Set([target.task.id, ...reopenedAncestors]);
  const dependentTaskIds = doc.tasks
    .filter((entry) => !affected.has(entry.task.id) && entry.task.dependencies.some((id) => affected.has(id)))
    .map((entry) => entry.task.id);

  return {
    nextLines,
    changed: true,
    summary: `Reopened task '${target.task.id}' to TODO${dependentTaskIds.length ? ` (downstream dependents: ${dependentTaskIds.join(', ')})` : ''}`,
    details: {
      taskId: target.task.id,
      state: 'TODO',
      criteriaSha256,
      recordedAt,
      reason: reasonBody,
      dependentTaskIds,
      ...(reopenedAncestors.length ? { reopenedAncestors } : {}),
    },
  };
}

function previewOrgId(seed: string, index: number): string {
  const hex = createHash('sha256').update(`${seed}:${index}`).digest('hex').slice(0, 32);
  const variant = ((Number.parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}

const NATIVE_STATE_DIRECTIVE = '#+TODO: TODO DOING | DONE CANCELLED';

function applyMigrateIds(doc: OrgTasksDocument, seed: string) {
  if (doc.identityMode === 'native' || doc.tasks.length === 0) {
    return { nextLines: doc.lines, changed: false, summary: 'No legacy task IDs to migrate', details: { mapping: [] } };
  }
  const ids = new Map<string, string>();
  const assigned = new Set<string>();
  doc.tasks.forEach((entry, index) => {
    const existing = entry.propertyDrawer!.properties.filter((prop) => prop.key === 'ID');
    const orgId = existing[0]?.value ?? previewOrgId(seed, index);
    if (existing.length > 1 || !orgId || /[,\s]/u.test(orgId) || assigned.has(orgId)) {
      throw new OrgTaskEditError(`${doc.sourcePath}:${entry.task.line}: invalid or duplicate Org ID '${orgId}'.`, 'migration_identity_conflict');
    }
    ids.set(entry.task.id, orgId);
    assigned.add(orgId);
  });
  const nextLines = doc.lines.slice();
  for (const entry of [...doc.tasks].reverse()) {
    const props = entry.propertyDrawer!.properties;
    const legacy = props.filter(({ key }) => key === 'TASK_ID');
    const deps = props.filter(({ key }) => key === 'DEPENDS_ON');
    if (legacy.length !== 1 || deps.length > 1) {
      throw new OrgTaskEditError(`${doc.sourcePath}:${entry.task.line}: ambiguous legacy task properties.`, 'migration_identity_conflict');
    }
    if (deps[0]) {
      const mapped = deps[0].value.split(',').map((id) => id.trim()).filter(Boolean).map((id) => {
        const target = ids.get(id);
        if (!target) throw new OrgTaskEditError(`${doc.sourcePath}:${deps[0].line + 1}: unknown legacy dependency '${id}'.`, 'migration_dependency_not_found');
        return target;
      });
      const line = nextLines[deps[0].line];
      nextLines[deps[0].line] = makeLine(line.text.replace(/(:DEPENDS_ON:)[ \t]*.*/i, (_, name: string) => `${name} ${mapped.join(', ')}`), line.eol || doc.eol);
    }
    const line = nextLines[legacy[0].line];
    if (props.some(({ key }) => key === 'ID')) nextLines.splice(legacy[0].line, 1);
    else nextLines[legacy[0].line] = makeLine(line.text.replace(/:TASK_ID:[ \t]*.*/i, () => `:ID: ${ids.get(entry.task.id)}`), line.eol || doc.eol);
  }
  if (!doc.lines.slice(0, doc.firstHeadingLine).some(({ text }) => text.trim().toUpperCase() === NATIVE_STATE_DIRECTIVE)) {
    nextLines.splice(doc.firstHeadingLine, 0, makeLine(NATIVE_STATE_DIRECTIVE, doc.eol));
  }
  const migrated = parseOrgTasksDocument(serializeDocument(nextLines, { ...doc, wasEmpty: false }), doc.sourcePath);
  const migratedById = new Map(migrated.tasks.map(({ task }) => [task.id, task]));
  const mapping = [...ids].map(([legacyId, orgId]) => ({ legacyId, orgId, position: migratedById.get(orgId)!.position }));
  return { nextLines, summary: `Migrated ${mapping.length} legacy task IDs`, details: { mapping } };
}

function applyNativeCreate(doc: OrgTasksDocument, mutation: CreateOrgTaskMutation, seed: string) {
  if (mutation.group !== undefined || mutation.position !== undefined || mutation.before !== undefined || mutation.after !== undefined) {
    throw new OrgTaskEditError('Native creation uses --id <position> without --group, --position, --before, or --after.', 'conflicting_position');
  }
  validateSingleLineTitle(mutation.title);
  const placement = checkOrgTaskPosition(doc, mutation.id);
  if (!placement.valid) throw new OrgTaskEditError(placement.message, placement.code);
  const id = previewOrgId(seed, 0);
  const task = buildTaskLines(placement.level, doc.eol, {
    id, title: mutation.title, description: mutation.description, criteria: mutation.criteria, dependsOn: mutation.dependsOn, native: true,
  });
  let nextLines = replaceLineSpan(doc.lines, placement.insertAt, placement.insertAt, task);
  if (doc.lines.every(({ text }) => !text.trim())) {
    nextLines = [makeLine('#+TITLE: Tasks', doc.eol), makeLine('#+STARTUP: num', doc.eol), makeLine(NATIVE_STATE_DIRECTIVE, doc.eol), makeLine('', doc.eol), ...task];
  } else if (!doc.lines.slice(0, doc.firstHeadingLine).some(({ text }) => text.trim().toUpperCase() === NATIVE_STATE_DIRECTIVE)) {
    nextLines.splice(doc.firstHeadingLine, 0, makeLine(NATIVE_STATE_DIRECTIVE, doc.eol));
  }
  return { nextLines, summary: `Created task at '${placement.position}'`, details: { position: placement.position, orgId: id } };
}

function resolveNativeMutationSelectors(doc: OrgTasksDocument, mutation: OrgTaskMutation) {
  const index = indexOrgTasks(doc.tasks.map(({ task }) => task));
  let usesPosition = false;
  const resolve = (selector: string) => {
    usesPosition ||= !selector.startsWith('id:');
    const task = index.resolve(selector);
    if (!task) throw new OrgTaskEditError(`Task '${selector}' not found in ${doc.sourcePath}.`, 'task_not_found');
    return task.id;
  };
  const list = (selectors: string[] | undefined) => selectors?.map(resolve);
  let resolved: OrgTaskMutation;
  switch (mutation.type) {
    case 'migrate-ids':
    case 'start-next':
      resolved = mutation;
      break;
    case 'create':
      resolved = { ...mutation, dependsOn: list(mutation.dependsOn), before: mutation.before && resolve(mutation.before), after: mutation.after && resolve(mutation.after) };
      break;
    case 'reorder':
      resolved = { ...mutation, taskIds: mutation.taskIds.map(resolve) };
      break;
    case 'move':
      resolved = { ...mutation, taskId: resolve(mutation.taskId), before: mutation.before && resolve(mutation.before), after: mutation.after && resolve(mutation.after) };
      break;
    case 'edit':
      resolved = { ...mutation, taskId: resolve(mutation.taskId), dependsOn: list(mutation.dependsOn) };
      break;
    case 'split':
      resolved = {
        ...mutation,
        taskId: resolve(mutation.taskId),
        parts: mutation.parts.map((part) => ({ ...part, dependsOn: list(part.dependsOn) })),
        redirects: mutation.redirects?.map((entry) => ({ ...entry, taskId: resolve(entry.taskId) })),
      };
      break;
    default:
      resolved = { ...mutation, taskId: resolve(mutation.taskId) };
  }
  return { resolved, usesPosition };
}

export function planOrgTaskMutation(
  content: string,
  sourcePath: string,
  mutation: OrgTaskMutation,
  commit?: { previewHash?: string }
): OrgTaskMutationPlan {
  const generatedTimestamp = isDatedMutation(mutation) && mutation.recordedAt === undefined;
  const previewTimestamp = generatedTimestamp ? commit?.previewHash?.split('@')[1] : undefined;
  const input = previewTimestamp !== undefined && isDatedMutation(mutation)
    ? { ...mutation, recordedAt: previewTimestamp }
    : mutation;
  const request = normalizeMutation(input);
  const snapshotHash = computeSnapshotHash(content);
  const timestamp = generatedTimestamp && isDatedMutation(request)
    ? `@${request.recordedAt}`
    : '';
  const doc = parseOrgTasksDocument(content, sourcePath);
  const nativeCreate = request.type === 'create' && (doc.identityMode === 'native' || doc.tasks.length === 0);
  const nativeSplit = request.type === 'split' && doc.identityMode === 'native';
  const seed = request.type === 'migrate-ids' || nativeCreate || nativeSplit
    ? commit?.previewHash?.match(/^[a-f0-9]{64}@([a-f0-9]{32})$/)?.[1] ?? randomBytes(16).toString('hex')
    : undefined;
  const previewHash = seed === undefined
    ? computePreviewHash(snapshotHash, request) + timestamp
    : `${createHash('sha256').update(computePreviewHash(snapshotHash, request)).update(seed).digest('hex')}@${seed}`;
  if (commit?.previewHash !== undefined && previewHash !== commit.previewHash) {
    throw new OrgTaskEditError(
      `Preview hash mismatch for ${sourcePath}: the file or mutation parameters changed since preview.`,
      'preview_hash_mismatch',
      { fix: 'Re-run with --preview to inspect the current diff and obtain a fresh previewHash.' }
    );
  }
  let normalized = request;
  if (doc.identityMode === 'native' || nativeCreate) {
    const { resolved, usesPosition } = resolveNativeMutationSelectors(doc, request);
    if (usesPosition && commit && commit.previewHash === undefined) {
      throw new OrgTaskEditError(
        'Writing by task position requires --preview and a matching --preview-hash. Use id:<org-id> for a stable selector.',
        'position_preview_required'
      );
    }
    normalized = resolved;
  }

  let applied: {
    nextLines: OrgLine[];
    summary: string;
    changed?: boolean;
    details: Record<string, unknown>;
  };
  switch (normalized.type) {
    case 'migrate-ids':
      applied = applyMigrateIds(doc, seed!);
      if (applied.changed !== false && commit && commit.previewHash === undefined) {
        throw new OrgTaskEditError('Migration requires --preview and a matching --preview-hash.', 'migration_preview_required');
      }
      break;
    case 'create':
      applied = nativeCreate ? applyNativeCreate(doc, normalized, seed!) : applyCreate(doc, normalized);
      break;
    case 'edit':
      applied = applyEdit(doc, normalized);
      break;
    case 'remove':
      applied = applyRemove(doc, normalized);
      break;
    case 'reorder':
      applied = applyReorder(doc, normalized);
      break;
    case 'move':
      applied = applyMove(doc, normalized);
      break;
    case 'split':
      if (nativeSplit && commit && commit.previewHash === undefined) {
        throw new OrgTaskEditError('Native split requires --preview and a matching --preview-hash.', 'split_preview_required');
      }
      applied = nativeSplit ? applyNativeSplit(doc, normalized, seed!) : applySplit(doc, normalized);
      break;
    case 'evidence':
      applied = applyEvidence(doc, normalized);
      break;
    case 'start':
    case 'start-next':
      applied = normalized.type === 'start' ? applyStart(doc, normalized.taskId) : applyStartNext(doc);
      if (!commit && applied.details.guidance) {
        const { guidance: _guidance, ...details } = applied.details;
        applied = { ...applied, details };
      }
      break;
    case 'done':
      applied = applyDone(doc, normalized);
      break;
    case 'cancel':
      applied = applyCancel(doc, normalized, commit);
      break;
    case 'reopen':
      applied = applyReopen(doc, normalized);
      break;
  }

  const changed = applied.changed ?? true;
  const nextContent = changed
    ? serializeDocument(applied.nextLines, {
        hasBom: doc.hasBom,
        eol: doc.eol,
        trailingNewline: doc.trailingNewline,
        wasEmpty: content.replace(/^\uFEFF/, '') === '',
      })
    : content;
  const nextDoc = validateDependencyOrder(nextContent, sourcePath);
  const previousPositions = new Map(doc.tasks.map(({ task }) => [task.id, task.position]));
  const positionChanges = doc.identityMode === 'native' && (normalized.type === 'move' || normalized.type === 'reorder' || normalized.type === 'remove' || normalized.type === 'split')
    ? nextDoc.tasks.flatMap(({ task }) => {
        const from = previousPositions.get(task.id);
        return from === task.position ? [] : [{ orgId: task.id, from: from ?? null, to: task.position }];
      })
    : undefined;

  return {
    operation: normalized.type,
    snapshotHash,
    previewHash,
    nextContent,
    summary: applied.summary,
    preview: changed ? buildDiffPreview(content, nextContent) : '',
    changed,
    details: { ...applied.details, ...(positionChanges === undefined ? {} : { positionChanges }) },
  };
}

function makeOrgTaskLockError(kind: FileLockErrorKind, info: FileLockErrorInfo): OrgTaskEditError {
  if (kind === 'create-failed') {
    const code = (info.cause as NodeJS.ErrnoException | undefined)?.code ?? String(info.cause);
    return new OrgTaskEditError(
      `Cannot create Org tasks lock file ${info.lockPath} (${code}).`,
      'tasks_lock_create_failed',
      { fix: `Check permissions on ${path.dirname(info.lockPath)}.` }
    );
  }

  if (info.owner) {
    return new OrgTaskEditError(
      `Org tasks lock ${info.lockPath} is held by PID ${info.owner.pid} on ${info.owner.hostname} (created at ${info.owner.createdAt}).`,
      'tasks_lock_timeout',
      { fix: `Retry shortly; if PID ${info.owner.pid} exited unexpectedly, delete ${info.lockPath}.` }
    );
  }

  return new OrgTaskEditError(
    `Org tasks lock ${info.lockPath} is busy (timed out waiting for lock).`,
    'tasks_lock_timeout',
    { fix: `Retry shortly; if this persists, delete the stale lock file ${info.lockPath}.` }
  );
}

export async function applyOrgTaskMutation(
  sourcePath: string,
  mutation: OrgTaskMutation,
  options: ApplyOrgTaskMutationOptions = {}
): Promise<OrgTaskMutationResult> {
  const lockPath = path.join(path.dirname(sourcePath), '.tasks.org.lock');
  const lock = await acquireFileLock({
    lockPath,
    timeoutMs: options.lockTimeoutMs,
    errorFor: makeOrgTaskLockError,
  });

  try {
    let currentContent: string;
    try {
      currentContent = await fs.readFile(sourcePath, 'utf-8');
    } catch (error) {
      if (mutation.type === 'create' && (error as NodeJS.ErrnoException).code === 'ENOENT') {
        currentContent = '';
      } else {
        throw error;
      }
    }
    const plan = planOrgTaskMutation(currentContent, sourcePath, mutation, options);
    if (plan.changed) {
      await writeFileAtomically(sourcePath, plan.nextContent, { mode: 'preserve' });
    }
    return { ...plan, applied: plan.changed };
  } finally {
    await releaseFileLock(lock, lockPath);
  }
}
