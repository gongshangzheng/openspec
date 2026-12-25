import { projectOrgTaskGraph, selectRunnableOrgTasks } from '../core/org-task-graph.js';
import { requireOrgTaskHandle } from '../core/org-task-identity.js';
import type { OrgTasksDocument } from '../core/parsers/org-tasks.js';

export function selectTaskNextCandidates(
  doc: OrgTasksDocument,
  visibleTaskIds: ReadonlySet<string>
): Array<{ task: string; title: string }> {
  const tasks = new Map(doc.tasks.map(({ task }) => [task.id, task]));
  return selectRunnableOrgTasks(projectOrgTaskGraph(doc)).startable.filter(({ orgId }) => visibleTaskIds.has(orgId)).map(({ orgId }) => {
    const task = tasks.get(orgId);
    if (!task) throw new Error(`Task '${orgId}' is missing from ${doc.sourcePath}.`);
    return { task: requireOrgTaskHandle(task, doc.sourcePath), title: task.title };
  });
}
