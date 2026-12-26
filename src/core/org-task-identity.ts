import { toKebabCase } from './id.js';
import type { OrgTask, OrgTasksDocument } from './parsers/org-tasks.js';

export const ORG_TASK_SHORT_ID_MIN_LENGTH = 8;

/** Positions describe the current document tree, never the persisted identity. */
export function orgTaskPosition(parentPosition: string | undefined, siblingIndex: number): string {
  const slot = String(siblingIndex + 1);
  return parentPosition === undefined ? slot : `${parentPosition}.${slot}`;
}

export type OrgTaskSelectorResolution =
  | { status: 'found'; task: OrgTask }
  | { status: 'not_found' }
  | { status: 'ambiguous'; candidates: Array<{ handle?: string; shortId: string }> };

function uniqueShortIds(tasks: readonly OrgTask[]): Map<string, string> {
  const byId = new Map<string, string>();
  for (const task of tasks) {
    let length = Math.min(ORG_TASK_SHORT_ID_MIN_LENGTH, task.id.length);
    while (
      length < task.id.length &&
      tasks.some((other) => other.id !== task.id && other.id.slice(0, length) === task.id.slice(0, length))
    ) {
      length += 1;
    }
    byId.set(task.id, task.id.slice(0, length));
  }
  return byId;
}

export function requireOrgTaskHandle(task: OrgTask, sourcePath: string): string {
  if (!task.handle) {
    throw new Error(
      `Task '${task.id}' in ${sourcePath} is missing :HANDLE:; run 'tspec task migrate-handles --change <name>' before using this query.`
    );
  }
  return task.handle;
}

function claimUniqueHandle(base: string, taskId: string, usedHandles: Set<string>): string {
  let candidate = base;
  if (usedHandles.has(candidate)) {
    const idToken = taskId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'task';
    let length = Math.min(ORG_TASK_SHORT_ID_MIN_LENGTH, idToken.length);
    candidate = `${base}-${idToken.slice(0, length)}`;
    while (usedHandles.has(candidate) && length < idToken.length) {
      length += 1;
      candidate = `${base}-${idToken.slice(0, length)}`;
    }
    let attempt = 2;
    while (usedHandles.has(candidate)) {
      candidate = `${base}-${idToken}-${attempt}`;
      attempt += 1;
    }
  }
  usedHandles.add(candidate);
  return candidate;
}

export function allocateOrgTaskHandle(
  title: string,
  fallbackId: string,
  usedHandles: Set<string>
): string {
  const base = toKebabCase(title) || toKebabCase(fallbackId) || 'task';
  return claimUniqueHandle(base, fallbackId, usedHandles);
}

export function claimOrgTaskHandle(
  requested: string,
  taskId: string,
  usedHandles: Set<string>
): string {
  return claimUniqueHandle(requested, taskId, usedHandles);
}

export function indexOrgTasks(tasks: readonly OrgTask[]) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const byHandle = new Map(
    tasks.flatMap((task) => (task.handle ? [[task.handle, task] as const] : []))
  );
  const byPosition = new Map(tasks.flatMap((task) =>
    task.position === undefined ? [] : [[task.position, task] as const]
  ));
  const shortIdByTaskId = uniqueShortIds(tasks);
  const handleByTaskId = new Map([...byHandle].map(([handle, task]) => [task.id, handle]));

  const resolvePrefix = (value: string): OrgTaskSelectorResolution => {
    if (value.length < ORG_TASK_SHORT_ID_MIN_LENGTH) return { status: 'not_found' };
    const matches = tasks.filter((task) => task.id.startsWith(value));
    if (matches.length === 1) return { status: 'found', task: matches[0] };
    if (matches.length > 1) {
      return {
        status: 'ambiguous',
        candidates: matches.map((task) => ({
          handle: handleByTaskId.get(task.id),
          shortId: shortIdByTaskId.get(task.id) ?? task.id.slice(0, ORG_TASK_SHORT_ID_MIN_LENGTH),
        })),
      };
    }
    return { status: 'not_found' };
  };

  const resolveSelector = (selector: string): OrgTaskSelectorResolution => {
    if (selector.startsWith('task:')) {
      const handle = selector.slice(5);
      const exact = byHandle.get(handle);
      if (exact) return { status: 'found', task: exact };
      return { status: 'not_found' };
    }
    if (selector.startsWith('id:')) {
      const value = selector.slice(3);
      const exact = byId.get(value);
      if (exact) return { status: 'found', task: exact };
      return resolvePrefix(value);
    }
    const named = byHandle.get(selector);
    if (named) return { status: 'found', task: named };
    const positional = byPosition.get(selector);
    if (positional) return { status: 'found', task: positional };
    return resolvePrefix(selector);
  };

  return {
    byId,
    shortIdByTaskId,
    handleByTaskId,
    resolveSelector,
    handleFor(taskId: string): string | undefined {
      return handleByTaskId.get(taskId);
    },
    shortIdFor(taskId: string): string {
      return shortIdByTaskId.get(taskId) ?? taskId;
    },
    resolve(selector: string): OrgTask | undefined {
      const result = resolveSelector(selector);
      return result.status === 'found' ? result.task : undefined;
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
      `or reopen the parent first with 'tspec task reopen'.`;
    return {
      valid: false as const,
      code: 'parent_closed',
      message,
      fix: `Reopen the parent with 'tspec task reopen ${parentPosition}' (a DONE leaf under it, for a parent task), or attach the new task under the next open parent.`,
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
