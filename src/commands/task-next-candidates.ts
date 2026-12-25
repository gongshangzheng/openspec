import { projectOrgTaskGraph, selectRunnableOrgTasks } from '../core/org-task-graph.js';
import { requireOrgTaskHandle } from '../core/org-task-identity.js';
import {
  assertDispatchPriorities,
  getOrgTaskPriorityRank,
  type OrgTaskPriority,
} from '../core/parsers/org-task-priority.js';
import type { OrgTasksDocument } from '../core/parsers/org-tasks.js';

function positionParts(position: string): number[] | undefined {
  const parts = position.split('.');
  if (parts.length === 0 || parts.some((part) => !/^\d+$/u.test(part))) return undefined;
  return parts.map((part) => Number(part));
}

function compareOrgTaskPosition(left: string, right: string): number {
  const leftParts = positionParts(left);
  const rightParts = positionParts(right);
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
  } else if (left !== right) {
    return left < right ? -1 : 1;
  }
  return 0;
}

export function selectTaskNextCandidates(
  doc: OrgTasksDocument,
  visibleTaskIds: ReadonlySet<string>
): Array<{ task: string; title: string; priority?: OrgTaskPriority }> {
  assertDispatchPriorities(doc);
  const tasks = new Map(doc.tasks.map(({ task }) => [task.id, task]));
  return selectRunnableOrgTasks(projectOrgTaskGraph(doc))
    .startable
    .filter(({ orgId }) => visibleTaskIds.has(orgId))
    .map(({ orgId, position }) => {
      const task = tasks.get(orgId);
      if (!task) throw new Error(`Task '${orgId}' is missing from ${doc.sourcePath}.`);
      return { task, position };
    })
    .sort((left, right) => {
      const rankDiff =
        getOrgTaskPriorityRank(left.task.priority) - getOrgTaskPriorityRank(right.task.priority);
      if (rankDiff !== 0) return rankDiff;
      const positionDiff = compareOrgTaskPosition(left.position, right.position);
      if (positionDiff !== 0) return positionDiff;
      return left.task.id < right.task.id ? -1 : left.task.id > right.task.id ? 1 : 0;
    })
    .map(({ task }) => ({
      task: requireOrgTaskHandle(task, doc.sourcePath),
      title: task.title,
      ...(task.priority !== undefined ? { priority: task.priority as OrgTaskPriority } : {}),
    }));
}
