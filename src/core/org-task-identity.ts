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

export interface CheckOpenOrgTaskParentOptions {
  /**
   * `task create` reopens a DONE parent in the same write, so it asks for a
   * DONE parent to stay insertable. Every other caller keeps today's refusal.
   */
  reopenDoneParent?: boolean;
}

/**
 * Create anchors place the new task under the anchor's parent, which the
 * positional path reaches through checkOrgTaskPosition. Both paths must refuse
 * a closed parent with the same code and wording. Only `task create` opts into
 * reopening a DONE parent, which it does in the same write as the insertion.
 */
export function checkOpenOrgTaskParent(
  parentPosition: string | undefined,
  doc: OrgTasksDocument,
  options: CheckOpenOrgTaskParentOptions = {}
) {
  if (parentPosition === undefined) return { valid: true as const };
  const parentTask = doc.tasks.find(({ task }) => task.position === parentPosition);
  if (!parentTask) {
    return {
      valid: false as const,
      code: 'parent_not_found',
      message: `Parent task '${parentPosition}' does not exist.`,
    };
  }
  if (parentTask.task.state === 'CANCELLED') {
    const message =
      `Parent task '${parentPosition}' is CANCELLED. Create the task under the next open parent, ` +
      `or reopen the parent first with 'openspec task reopen'.`;
    return {
      valid: false as const,
      code: 'parent_closed',
      message,
      fix: `Reopen the parent with 'openspec task reopen ${parentPosition}' (a DONE leaf under it, for a parent task), or attach the new task under the next open parent.`,
    };
  }
  if (parentTask.task.state === 'DONE' && options.reopenDoneParent !== true) {
    return {
      valid: false as const,
      code: 'parent_closed',
      message: `Parent task '${parentPosition}' is DONE.`,
    };
  }
  return { valid: true as const, parentTask };
}

export function checkOrgTaskPosition(
  doc: OrgTasksDocument,
  position: string,
  options: CheckOpenOrgTaskParentOptions = {}
) {
  const reject = (code: string, message: string, fix?: string) => ({
    valid: false as const,
    code,
    message,
    ...(fix !== undefined ? { fix } : {}),
  });
  if (!/^[1-9]\d*(?:\.[1-9]\d*)*$/.test(position)) {
    return reject('invalid_position', `Invalid task position '${position}': expected positive dot-separated numbers.`);
  }
  const cut = position.lastIndexOf('.');
  const parentPosition = cut < 0 ? undefined : position.slice(0, cut);
  const parentCheck = checkOpenOrgTaskParent(parentPosition, doc, options);
  if (!parentCheck.valid) return reject(parentCheck.code, parentCheck.message, parentCheck.fix);
  const parentTask = parentPosition === undefined ? undefined : parentCheck.parentTask;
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
