import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  buildChangeSnapshot,
  readChangeLifecycleMetadata,
  resolveDependency,
  type ChangeSnapshot,
  type ChangeSnapshotEntry,
} from '../core/change-metadata/lifecycle.js';
import { DEFAULT_CHANGE_TASK_MODEL } from '../core/change-metadata/schema.js';
import { isNodeErrorCode } from '../core/file-state.js';
import { FileSystemUtils } from '../utils/file-system.js';
import { readChangeDecisions } from '../core/change-decisions.js';
import {
  projectOrgTaskGraph,
  projectPendingDecisions,
  selectRunnableOrgTasks,
  type PendingDecisionSummary,
} from '../core/org-task-graph.js';
import { parseOrgTasksDocument, type OrgTasksDocument } from '../core/parsers/org-tasks.js';
import { assertDispatchPriorities } from '../core/parsers/org-task-priority.js';
import { resolveRootForCommand, toRootOutput } from '../core/root-selection.js';
import { getAvailableChanges } from './workflow/shared.js';
import { selectTaskNextCandidates } from './task-next-candidates.js';

export interface VisibleTaskNextChange {
  doc: OrgTasksDocument;
  visibleTaskIds: ReadonlySet<string>;
  pendingDecisions?: PendingDecisionSummary[];
}

interface TaskNextGroup {
  change: string;
  tasks: ReturnType<typeof selectTaskNextCandidates>;
  state?: 'blocked';
  reason?: 'decision_pending';
  pendingDecisions?: PendingDecisionSummary[];
}

export async function selectTaskNextGroups(
  snapshot: ChangeSnapshot,
  visibleChanges: ReadonlySet<string>,
  loadChange: (entry: ChangeSnapshotEntry) => Promise<VisibleTaskNextChange>,
  requestedChanges?: readonly string[]
): Promise<TaskNextGroup[]> {
  const groups: TaskNextGroup[] = [];
  for (const change of requestedChanges ?? [...visibleChanges].sort()) {
    const entry = snapshot.bySlug.get(change);
    if (!visibleChanges.has(change) || !entry || entry.state !== 'active') continue;
    const eligible = (entry.metadata.depends_on ?? []).every(
      (id) => resolveDependency(snapshot, id).kind === 'satisfied'
    );
    let tasks: TaskNextGroup['tasks'] = [];
    let pendingDecisions: PendingDecisionSummary[] | undefined;
    if (eligible) {
      const { doc, visibleTaskIds, pendingDecisions: loadedPending } = await loadChange(entry);
      tasks = selectTaskNextCandidates(doc, visibleTaskIds);
      if (loadedPending && loadedPending.length > 0) {
        pendingDecisions = loadedPending;
      }
    }
    if (requestedChanges !== undefined || tasks.length > 0 || pendingDecisions !== undefined) {
      groups.push({
        change,
        tasks,
        ...(pendingDecisions !== undefined
          ? {
              state: 'blocked' as const,
              reason: 'decision_pending' as const,
              pendingDecisions,
            }
          : {}),
      });
    }
  }
  return groups;
}

export async function taskNextGroupsCommand(
  options: { cwd?: string; store?: string; json?: boolean },
  requestedChanges: readonly string[] | undefined,
  resolveTasks: (changeDir: string, slug: string, schema: string, rootPath: string) => string
): Promise<void> {
  const root = await resolveRootForCommand(options, { json: options.json });
  if (!root) return;
  const directoryNames = (await getAvailableChanges(root.path, root.changesDir)).sort();
  FileSystemUtils.assertPathWithin(root.changesDir, root.archiveDir);
  const archiveEntries = await fs.readdir(root.archiveDir, { withFileTypes: true }).catch((error: unknown) => {
    if (isNodeErrorCode(error, 'ENOENT')) return [];
    throw error;
  });
  const readEntry = (parent: string, name: string) => {
    const changeDir = path.join(parent, name);
    return { changeDir, status: readChangeLifecycleMetadata(changeDir) };
  };
  const live = directoryNames.map((name) => readEntry(root.changesDir, name));
  const archived = archiveEntries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(({ name }) => readEntry(root.archiveDir, name));
  const liveDirs = new Set(live.map(({ changeDir }) => changeDir));
  const snapshot = buildChangeSnapshot([...live, ...archived]);
  if (snapshot.conflicts.length) throw new Error(snapshot.conflicts.join('; '));
  const visible = new Set([...snapshot.bySlug.values()]
    .filter(({ changeDir }) => liveDirs.has(changeDir)).map(({ slug }) => slug));
  const selected = requestedChanges && new Set(requestedChanges);
  for (const { changeDir, status } of live) {
    if (status.kind === 'valid' || !selected?.has(path.basename(changeDir))) continue;
    if (status.kind === 'missing') {
      throw new Error(`Missing Change lifecycle metadata ${status.path}; migrate the Change metadata before using this query.`);
    }
    throw new Error(`${status.path}: ${status.problems.join('; ')}`);
  }
  if (requestedChanges) {
    for (const slug of requestedChanges) {
      if (!visible.has(slug)) throw new Error(`Change '${slug}' is unavailable in this planning root.`);
    }
  }
  const groups = await selectTaskNextGroups(snapshot, visible, async ({ changeDir, slug, metadata }) => {
    const sourcePath = resolveTasks(changeDir, slug, metadata.schema, root.path);
    const doc = parseOrgTasksDocument(await fs.readFile(sourcePath, 'utf8'), sourcePath, {
      expectedTaskModel: metadata.task_model ?? DEFAULT_CHANGE_TASK_MODEL,
    });
    assertDispatchPriorities(doc);
    const graph = projectOrgTaskGraph(doc);
    const runnable = selectRunnableOrgTasks(graph);
    const decisions = readChangeDecisions(changeDir);
    const pendingDecisions = projectPendingDecisions(graph, runnable, decisions).pendingDecisions;
    return {
      doc,
      visibleTaskIds: new Set(doc.tasks.map(({ task }) => task.id)),
      ...(pendingDecisions.length > 0 ? { pendingDecisions } : {}),
    };
  }, requestedChanges);
  if (options.json) {
    const singlePending =
      requestedChanges?.length === 1 && groups[0]?.pendingDecisions?.length
        ? groups[0].pendingDecisions
        : undefined;
    console.log(
      JSON.stringify(
        {
          ...(singlePending
            ? {
                state: 'blocked',
                reason: 'decision_pending',
                pendingDecisions: singlePending,
              }
            : {}),
          groups,
          root: toRootOutput(root),
        },
        null,
        2
      )
    );
    return;
  }
  const blocks = groups.map(({ change, tasks, pendingDecisions }) => {
    const width = Math.max(4, ...tasks.map(({ task }) => task.length));
    const pendingLines = (pendingDecisions ?? []).map((summary) => {
      const queueSuffix = summary.needs_you_id ? ` needs_you_id=${summary.needs_you_id}` : '';
      return `Pending decision: ${summary.node_id} (${summary.title}) [${summary.blocker_source}, decider=${summary.decider}, status=${summary.decider_status}${queueSuffix}]`;
    });
    return [
      `CHANGE ${change}`,
      `${'TASK'.padEnd(width)}  TITLE`,
      ...(tasks.length ? tasks.map(({ task, title }) => `${task.padEnd(width)}  ${title}`) : ['No startable tasks']),
      ...pendingLines,
    ].join('\n');
  });
  console.log(blocks.length ? blocks.join('\n\n') : 'No startable tasks');
}
