import type { OrgTask, OrgTasksDocument } from './parsers/org-tasks.js';

export const ORG_TASK_TAG_DEPENDENCY_PREFIX = 'tag:';
export const ORG_TASK_HANDLE_SELECTOR_PREFIX = 'task:';

export type OrgTaskDependencyDeclarationType = 'direct' | 'tag';

export interface OrgTaskDependencyDeclaration {
  sourceTaskId: string;
  declaration: string;
  type: OrgTaskDependencyDeclarationType;
  targetId?: string;
  tagSlug?: string;
  memberIds: string[];
}

export interface OrgTaskDependencyIndex {
  declarations: OrgTaskDependencyDeclaration[];
  byTargetId: Map<string, OrgTaskDependencyDeclaration[]>;
  bySourceTaskId: Map<string, OrgTaskDependencyDeclaration[]>;
}

export function isValidTaskSlug(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value);
}

export function parseOrgHeadlineTags(
  title: string,
  sourcePath: string,
  line: number
): { title: string; tags: string[] } {
  const match = /(?:^|\s)(:[A-Za-z0-9_@#%:-]+:)\s*$/u.exec(title);
  if (!match) return { title, tags: [] };
  const slugMatches = match[1].slice(1, -1).split(':').filter(Boolean);
  if (slugMatches.length === 0) {
    throw new Error(`${sourcePath}:${line}: invalid Org headline tag '${match[1]}'`);
  }
  for (const slug of slugMatches) {
    if (!isValidTaskSlug(slug)) {
      throw new Error(`${sourcePath}:${line}: invalid task tag '${slug}'`);
    }
  }
  return {
    title: title.slice(0, match.index).trimEnd(),
    tags: [...new Set(slugMatches)],
  };
}

export function resolveOrgTaskDependencyValue(
  value: string,
  tasksById: ReadonlyMap<string, OrgTask>,
  tasksByHandle: ReadonlyMap<string, OrgTask>
): { type: OrgTaskDependencyDeclarationType; targetId?: string; tagSlug?: string } {
  if (value.startsWith(ORG_TASK_TAG_DEPENDENCY_PREFIX)) {
    const tagSlug = value.slice(ORG_TASK_TAG_DEPENDENCY_PREFIX.length);
    if (!isValidTaskSlug(tagSlug)) {
      throw new Error(`Invalid tag dependency '${value}': expected tag:<slug>.`);
    }
    return { type: 'tag', tagSlug };
  }
  if (value.startsWith(ORG_TASK_HANDLE_SELECTOR_PREFIX)) {
    const handle = value.slice(ORG_TASK_HANDLE_SELECTOR_PREFIX.length);
    const target = tasksByHandle.get(handle);
    if (target) return { type: 'direct', targetId: target.id };
    return { type: 'direct' };
  }
  if (value.startsWith('id:')) {
    const id = value.slice(3);
    const target = tasksById.get(id);
    if (target) return { type: 'direct', targetId: target.id };
    return { type: 'direct' };
  }
  const target = tasksById.get(value);
  return target ? { type: 'direct', targetId: target.id } : { type: 'direct' };
}

export function buildOrgTaskDependencyDeclarations(
  doc: OrgTasksDocument
): OrgTaskDependencyIndex {
  const tasks = doc.tasks.map(({ task }) => task);
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const tasksByHandle = new Map(
    tasks.flatMap((task) => (task.handle ? [[task.handle, task] as const] : []))
  );
  const tagMembers = new Map<string, Set<string>>();
  for (const task of tasks) {
    for (const slug of task.tags ?? []) {
      const members = tagMembers.get(slug) ?? new Set<string>();
      members.add(task.id);
      tagMembers.set(slug, members);
    }
  }

  const declarations: OrgTaskDependencyDeclaration[] = [];
  for (const task of tasks) {
    for (const declaration of task.dependencies) {
      const resolved = resolveOrgTaskDependencyValue(declaration, tasksById, tasksByHandle);
      declarations.push({
        sourceTaskId: task.id,
        declaration,
        type: resolved.type,
        ...(resolved.targetId ? { targetId: resolved.targetId } : {}),
        ...(resolved.tagSlug ? { tagSlug: resolved.tagSlug } : {}),
        memberIds: resolved.type === 'tag'
          ? [...(tagMembers.get(resolved.tagSlug!) ?? [])]
          : resolved.targetId
            ? [resolved.targetId]
            : [],
      });
    }
  }

  const byTargetId = new Map<string, OrgTaskDependencyDeclaration[]>();
  const bySourceTaskId = new Map<string, OrgTaskDependencyDeclaration[]>();
  for (const declaration of declarations) {
    const targetIds = declaration.type === 'tag'
      ? declaration.memberIds
      : declaration.targetId
        ? [declaration.targetId]
        : [];
    for (const targetId of targetIds) {
      const entries = byTargetId.get(targetId) ?? [];
      entries.push(declaration);
      byTargetId.set(targetId, entries);
    }
    const sourceEntries = bySourceTaskId.get(declaration.sourceTaskId) ?? [];
    sourceEntries.push(declaration);
    bySourceTaskId.set(declaration.sourceTaskId, sourceEntries);
  }

  return { declarations, byTargetId, bySourceTaskId };
}
