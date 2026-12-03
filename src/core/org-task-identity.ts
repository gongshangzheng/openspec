import type { OrgTask, OrgTasksDocument } from './parsers/org-tasks.js';

/** Positions describe the current document tree, never the persisted identity. */
export function orgTaskPosition(parentPosition: string | undefined, siblingIndex: number): string {
  const slot = String(siblingIndex + 1);
  return parentPosition === undefined ? slot : `${parentPosition}.${slot}`;
}

export function indexOrgTasks(tasks: readonly OrgTask[]) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const byPosition = new Map(tasks.flatMap((task) =>
    task.position === undefined ? [] : [[task.position, task] as const]
  ));
  return {
    byId,
    resolve(selector: string): OrgTask | undefined {
      return selector.startsWith('id:') ? byId.get(selector.slice(3)) : byPosition.get(selector);
    },
  };
}

export function checkOrgTaskPosition(doc: OrgTasksDocument, position: string) {
  const reject = (code: string, message: string) => ({ valid: false as const, code, message });
  if (!/^[1-9]\d*(?:\.[1-9]\d*)*$/.test(position)) {
    return reject('invalid_position', `Invalid task position '${position}': expected positive dot-separated numbers.`);
  }
  const cut = position.lastIndexOf('.');
  const parentPosition = cut < 0 ? undefined : position.slice(0, cut);
  const parentTask = doc.tasks.find(({ task }) => task.position === parentPosition && parentPosition !== undefined);
  if (parentPosition !== undefined && !parentTask) {
    return reject('parent_not_found', `Parent task '${parentPosition}' does not exist.`);
  }
  if (parentTask && (parentTask.task.state === 'DONE' || parentTask.task.state === 'CANCELLED')) {
    return reject('parent_closed', `Parent task '${parentPosition}' is ${parentTask.task.state}.`);
  }
  const siblings = doc.tasks
    .filter(({ task }) => task.parentId === parentTask?.task.id)
    .map(({ task }) => task.position);
  if (siblings.includes(position)) return reject('position_occupied', `Task position '${position}' is already occupied.`);
  const next = orgTaskPosition(parentPosition, siblings.length);
  if (position !== next) return reject('invalid_position', `Expected the next available task position '${next}', not '${position}'.`);
  return {
    valid: true as const,
    position,
    ...(parentPosition === undefined ? {} : { parentPosition }),
    ...(parentTask ? { parentOrgId: parentTask.task.id } : {}),
    level: (parentTask?.level ?? 0) + 1,
    insertAt: parentTask?.endLine ?? doc.lines.length,
  };
}
