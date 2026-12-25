import type { OrgTasksDocument } from './org-tasks.js';

export const ORG_TASK_PRIORITIES = ['high', 'normal', 'low'] as const;
export type OrgTaskPriority = (typeof ORG_TASK_PRIORITIES)[number];

export const ORG_TASK_DEFAULT_PRIORITY: OrgTaskPriority = 'normal';

export const ORG_TASK_PRIORITY_RANKS: Readonly<Record<OrgTaskPriority, number>> = {
  high: 0,
  normal: 1,
  low: 2,
};

const ORG_TASK_PRIORITY_SET: ReadonlySet<string> = new Set(ORG_TASK_PRIORITIES);
const ALLOWED_PRIORITIES = ORG_TASK_PRIORITIES.join(', ');

export interface OrgTaskPriorityIssue {
  taskId: string;
  position?: string;
  line: number;
  value: string;
  message: string;
}

export class OrgTaskPriorityError extends Error {
  readonly sourcePath: string;
  readonly issues: readonly OrgTaskPriorityIssue[];

  constructor(sourcePath: string, issues: readonly OrgTaskPriorityIssue[]) {
    super(issues.map((issue) => issue.message).join('\n'));
    this.name = 'OrgTaskPriorityError';
    this.sourcePath = sourcePath;
    this.issues = issues;
  }
}

export function isOrgTaskPriority(value: string): value is OrgTaskPriority {
  return ORG_TASK_PRIORITY_SET.has(value);
}

export function getOrgTaskPriorityRank(priority: string | undefined): number {
  if (priority === undefined) return ORG_TASK_PRIORITY_RANKS[ORG_TASK_DEFAULT_PRIORITY];
  if (!isOrgTaskPriority(priority)) {
    throw new Error(`Invalid priority '${priority}'; expected one of: ${ALLOWED_PRIORITIES}`);
  }
  return ORG_TASK_PRIORITY_RANKS[priority];
}

function positionParts(position: string): number[] | undefined {
  const parts = position.split('.');
  if (parts.length === 0 || parts.some((part) => !/^\d+$/u.test(part))) return undefined;
  return parts.map((part) => Number(part));
}

export function compareOrgTaskPriorityOrder(
  left: { priority?: string; position: string; orgId: string },
  right: { priority?: string; position: string; orgId: string }
): number {
  const rankDiff = getOrgTaskPriorityRank(left.priority) - getOrgTaskPriorityRank(right.priority);
  if (rankDiff !== 0) return rankDiff;
  const leftParts = positionParts(left.position);
  const rightParts = positionParts(right.position);
  if (leftParts && rightParts) {
    const length = Math.min(leftParts.length, rightParts.length);
    for (let index = 0; index < length; index += 1) {
      if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
    }
    if (leftParts.length !== rightParts.length) return leftParts.length - rightParts.length;
  } else if (leftParts) {
    return -1;
  } else if (rightParts) {
    return 1;
  } else if (left.position !== right.position) {
    return left.position < right.position ? -1 : 1;
  }
  return left.orgId < right.orgId ? -1 : left.orgId > right.orgId ? 1 : 0;
}

export function getOrgTaskPriorityPropertyError(value: string): string | undefined {
  if (value === '') return 'must not be empty';
  if (/[\r\n]/.test(value)) return 'must be a single-line value; line breaks are not allowed';
  return undefined;
}

export function collectOrgTaskPriorityIssues(document: OrgTasksDocument): OrgTaskPriorityIssue[] {
  const issues: OrgTaskPriorityIssue[] = [];
  for (const entry of document.tasks) {
    const value = entry.task.priority;
    if (value === undefined || isOrgTaskPriority(value)) continue;
    const property = entry.propertyDrawer?.properties.find((item) => item.key === 'PRIORITY');
    const line = property ? property.line + 1 : entry.task.line;
    const position = entry.task.position;
    issues.push({
      taskId: entry.task.id,
      ...(position !== undefined ? { position } : {}),
      line,
      value,
      message:
        `Invalid :PRIORITY: value '${value}' on task ${entry.task.id}` +
        `${position ? ` at '${position}'` : ''} (${document.sourcePath}:${line}); ` +
        `expected one of: ${ALLOWED_PRIORITIES}`,
    });
  }
  return issues;
}

export function assertDispatchPriorities(document: OrgTasksDocument): void {
  const issues = collectOrgTaskPriorityIssues(document);
  if (issues.length > 0) {
    throw new OrgTaskPriorityError(document.sourcePath, issues);
  }
}
