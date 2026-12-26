import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  formatChangeStatus,
  loadChangeContext,
  type ArtifactStatus,
} from '../core/artifact-graph/index.js';
import { isGlobPattern, isSpecsArtifactPath } from '../core/artifact-graph/outputs.js';
import {
  resolveDependency,
  type ChangeLifecycleState,
  type ChangeSnapshot,
  type ChangeSnapshotEntry,
} from '../core/change-metadata/lifecycle.js';
import { DEFAULT_CHANGE_TASK_MODEL } from '../core/change-metadata/schema.js';
import { isNodeErrorCode } from '../core/file-state.js';
import {
  projectOrgTaskGraph,
  selectRunnableOrgTasks,
  type OrgTaskGraphNode,
} from '../core/org-task-graph.js';
import { requireOrgTaskHandle } from '../core/org-task-identity.js';
import { parseOrgTasksDocument } from '../core/parsers/org-tasks.js';
import type { ResolvedOpenSpecRoot } from '../core/root-selection.js';
import { toPlanningHome } from '../core/root-selection.js';
import { resolveSchemaArtifactFormat } from '../utils/change-utils.js';
import { FileSystemUtils } from '../utils/file-system.js';
import {
  getListedTaskProgress,
  resolveTaskFilesForChange,
} from '../utils/task-progress.js';

export interface ChangeDependencySummary {
  slug: string;
  state: ChangeLifecycleState;
}

export type ChangeTaskIssue =
  | {
      kind: 'issue';
      task: string;
      state: 'ABORTED' | 'WAITING';
    }
  | {
      kind: 'blocked';
      task: string;
      blockedBy: string[];
    };

export interface ChangeArtifactSummary {
  id: string;
  status: 'created' | 'ready' | 'blocked' | 'skipped';
  optional: boolean;
  items: string[];
  missingDeps?: string[];
}

export interface ChangeShowSummary {
  change: string;
  state: ChangeLifecycleState;
  progress: {
    completed: number | null;
    total: number | null;
  };
  startable: number | null;
  dependencies: ChangeDependencySummary[];
  taskIssues: ChangeTaskIssue[];
  artifacts?: ChangeArtifactSummary[];
  actions?: string[];
}

export interface LoadChangeShowOptions {
  artifacts?: boolean;
  artifactFilter?: string[];
  actions?: boolean;
}

export function isVisibleChangeSlug(slug: string): boolean {
  return (
    slug.length > 0 &&
    slug !== '.' &&
    slug !== '..' &&
    slug !== 'archive' &&
    !slug.startsWith('.') &&
    !slug.includes('/') &&
    !slug.includes('\\')
  );
}

export function parseArtifactFilter(raw: string): string[] {
  if (raw.trim().length === 0) {
    throw new Error('Invalid --artifact value: expected one or more comma-separated artifact IDs.');
  }
  const parts = raw.split(',');
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const id = part.trim();
    if (!id) {
      throw new Error(`Invalid --artifact value '${raw}': empty artifact ID member.`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function mapArtifactStatus(status: ArtifactStatus['status']): ChangeArtifactSummary['status'] {
  return status === 'done' ? 'created' : status;
}

function extractArtifactItems(
  changeDir: string,
  artifact: ArtifactStatus,
  existingOutputPaths: readonly string[]
): string[] {
  if (artifact.status !== 'done' || !isGlobPattern(artifact.outputPath)) {
    return [];
  }
  const specsArtifact = isSpecsArtifactPath(artifact.outputPath);
  const normalizedOutput = path.posix.normalize(FileSystemUtils.toPosixPath(artifact.outputPath));
  const staticPrefix = normalizedOutput
    .split('/')
    .slice(0, -1)
    .filter((seg) => !seg.includes('*') && !seg.includes('?') && !seg.includes('['))
    .join('/');
  const items: string[] = [];
  for (const outputPath of existingOutputPaths) {
    const rel = FileSystemUtils.toPosixPath(path.relative(changeDir, outputPath));
    const segments = rel.split('/');
    if (segments.some((seg) => seg.length === 0 || seg.startsWith('.'))) continue;
    if (specsArtifact) {
      if (segments[0] !== 'specs' || segments.length < 3) continue;
      const capability = segments.slice(1, -1).join('/');
      if (capability) items.push(capability);
      continue;
    }
    if (staticPrefix === 'fsms') {
      const stripped = rel.startsWith('fsms/') ? rel.slice('fsms/'.length) : rel;
      items.push(stripped.replace(/\.mmd$/i, ''));
      continue;
    }
    items.push(path.posix.basename(rel));
  }
  return Array.from(new Set(items)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function resolveTaskDisplayHandle(
  node: OrgTaskGraphNode,
  sourcePath: string,
  rawTasksById: ReadonlyMap<string, Parameters<typeof requireOrgTaskHandle>[0]>
): string {
  if (node.handle) return node.handle;
  const rawTask = rawTasksById.get(node.id);
  if (rawTask) return requireOrgTaskHandle(rawTask, sourcePath);
  throw new Error(`Task '${node.id}' in ${sourcePath} is missing :HANDLE:.`);
}

function deriveLegalActions(
  state: ChangeLifecycleState,
  progress: ChangeShowSummary['progress'],
  hasUnsatisfiedDeps: boolean
): string[] {
  switch (state) {
    case 'planning':
      return ['activate', 'cancel'];
    case 'active': {
      const allClosed =
        progress.completed !== null &&
        progress.total !== null &&
        progress.total > 0 &&
        progress.completed === progress.total;
      return allClosed && !hasUnsatisfiedDeps ? ['abort', 'cancel', 'archive'] : ['abort', 'cancel'];
    }
    case 'aborted':
      return ['reopen', 'cancel'];
    case 'completed':
    case 'cancelled':
      return [];
  }
}

export async function loadChangeShowSummary(
  root: ResolvedOpenSpecRoot,
  snapshot: ChangeSnapshot,
  visibleSlugs: ReadonlySet<string>,
  entry: ChangeSnapshotEntry,
  options: LoadChangeShowOptions
): Promise<ChangeShowSummary> {
  const dependencies: ChangeDependencySummary[] = [];
  let hasUnsatisfiedDeps = false;
  for (const depId of entry.metadata.depends_on ?? []) {
    const outcome = resolveDependency(snapshot, depId);
    if (outcome.kind !== 'satisfied') {
      hasUnsatisfiedDeps = true;
    }
    if (outcome.kind === 'blocked' && visibleSlugs.has(outcome.upstream.slug)) {
      dependencies.push({
        slug: outcome.upstream.slug,
        state: outcome.upstream.state,
      });
    }
  }

  let progress: ChangeShowSummary['progress'] = { completed: 0, total: 0 };
  let startable: number | null = 0;
  const taskIssues: ChangeTaskIssue[] = [];

  const isOrg = resolveSchemaArtifactFormat(entry.metadata.schema, root.path) === 'org';
  if (isOrg) {
    const taskFiles = resolveTaskFilesForChange(entry.changeDir, root.path);
    const sourcePath = taskFiles[0] ?? path.join(entry.changeDir, 'tasks.org');
    let content: string | undefined;
    try {
      content = await fs.readFile(sourcePath, 'utf-8');
    } catch (error) {
      if (!isNodeErrorCode(error, 'ENOENT')) {
        progress = { completed: null, total: null };
        startable = null;
      }
    }
    if (content !== undefined) {
      let doc;
      let graph;
      let runnable;
      try {
        doc = parseOrgTasksDocument(content, sourcePath, {
          expectedTaskModel: entry.metadata.task_model ?? DEFAULT_CHANGE_TASK_MODEL,
        });
        graph = projectOrgTaskGraph(doc);
        runnable = selectRunnableOrgTasks(graph);
      } catch {
        progress = { completed: null, total: null };
        startable = null;
      }
      if (doc && graph && runnable) {
        const leafNodes = graph.nodes.filter((node) => node.role === 'leaf');
        const completed = leafNodes.filter((node) => node.delivery.closed).length;
        progress = { completed, total: leafNodes.length };
        startable =
          entry.state === 'active' && !hasUnsatisfiedDeps ? runnable.startable.length : 0;

        const rawTasksById = new Map(doc.tasks.map(({ task }) => [task.id, task]));
        const byId = new Map(graph.nodes.map((node) => [node.id, node]));
        const abnormalIds = new Set<string>();
        for (const node of leafNodes) {
          if (node.state === 'ABORTED' || node.state === 'WAITING') {
            abnormalIds.add(node.id);
            taskIssues.push({
              kind: 'issue',
              task: resolveTaskDisplayHandle(node, sourcePath, rawTasksById),
              state: node.state,
            });
          }
        }
        for (const blocked of runnable.blocked) {
          if (abnormalIds.has(blocked.orgId)) continue;
          const node = byId.get(blocked.orgId);
          if (!node) continue;
          const blockerHandles: string[] = [];
          const seenBlockers = new Set<string>();
          for (const blocker of blocked.blockedBy) {
            const dep = byId.get(blocker.dependencyId);
            if (!dep) continue;
            if (dep.state !== 'ABORTED' && dep.state !== 'WAITING' && blocker.reason !== 'cycle') {
              continue;
            }
            const depHandle = resolveTaskDisplayHandle(dep, sourcePath, rawTasksById);
            if (!seenBlockers.has(depHandle)) {
              seenBlockers.add(depHandle);
              blockerHandles.push(depHandle);
            }
          }
          if (blockerHandles.length > 0) {
            taskIssues.push({
              kind: 'blocked',
              task: resolveTaskDisplayHandle(node, sourcePath, rawTasksById),
              blockedBy: blockerHandles,
            });
          }
        }
      }
    }
  } else {
    const listed = await getListedTaskProgress(
      path.dirname(entry.changeDir),
      path.basename(entry.changeDir),
      root.path
    );
    if (listed.invalid) {
      progress = { completed: null, total: null };
      startable = null;
    } else {
      progress = { completed: listed.completed, total: listed.total };
      startable = null;
    }
  }

  let artifacts: ChangeArtifactSummary[] | undefined;
  if (options.artifacts || options.artifactFilter) {
    const planningHome = toPlanningHome(root);
    const context = loadChangeContext(root.path, entry.slug, entry.metadata.schema, {
      changeDir: entry.changeDir,
      planningHome,
    });
    const status = formatChangeStatus(context);
    const knownIds = new Set(status.artifacts.map((artifact) => artifact.id));
    if (options.artifactFilter) {
      for (const requestedId of options.artifactFilter) {
        if (!knownIds.has(requestedId)) {
          throw new Error(
            `Unknown artifact '${requestedId}' for change '${entry.slug}'. Available artifacts: ${[...knownIds].join(', ')}`
          );
        }
      }
    }
    const selected = options.artifactFilter
      ? new Set(options.artifactFilter)
      : undefined;
    artifacts = status.artifacts
      .filter((artifact) => !selected || selected.has(artifact.id))
      .map((artifact): ChangeArtifactSummary => {
        const mappedStatus = mapArtifactStatus(artifact.status);
        const existingPaths = status.artifactPaths[artifact.id]?.existingOutputPaths ?? [];
        const items = extractArtifactItems(entry.changeDir, artifact, existingPaths);
        const visibleMissingDeps =
          mappedStatus === 'blocked' && artifact.missingDeps
            ? artifact.missingDeps.filter((depId) => knownIds.has(depId))
            : [];
        return {
          id: artifact.id,
          status: mappedStatus,
          optional: Boolean(artifact.optional),
          items,
          ...(visibleMissingDeps.length > 0 ? { missingDeps: visibleMissingDeps } : {}),
        };
      });
  }

  const actions = options.actions
    ? deriveLegalActions(entry.state, progress, hasUnsatisfiedDeps)
    : undefined;

  return {
    change: entry.slug,
    state: entry.state,
    progress,
    startable,
    dependencies,
    taskIssues,
    ...(artifacts !== undefined ? { artifacts } : {}),
    ...(actions !== undefined ? { actions } : {}),
  };
}

function wrapItems(text: string, width: number): string[] {
  if (text.length <= width) return [text];
  const tokens = text.split(', ');
  const lines: string[] = [];
  let current = '';
  for (let i = 0; i < tokens.length; i += 1) {
    const suffix = i < tokens.length - 1 ? ',' : '';
    const token = `${tokens[i]}${suffix}`;
    if (!current) {
      current = token;
      continue;
    }
    if (`${current} ${token}`.length <= width) {
      current = `${current} ${token}`;
    } else {
      lines.push(current);
      current = token;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function formatArtifactTable(artifacts: readonly ChangeArtifactSummary[], terminalWidth: number): string {
  const labels = artifacts.map((artifact) => (artifact.optional ? `${artifact.id}?` : artifact.id));
  const artifactWidth = Math.max('ARTIFACT'.length, ...labels.map((label) => label.length));
  const statusWidth = Math.max('STATUS'.length, ...artifacts.map((artifact) => artifact.status.length));
  const prefixWidth = artifactWidth + 2 + statusWidth + 2;
  const itemsWrapWidth = Math.max(24, terminalWidth - prefixWidth);

  const lines: string[] = [
    `${'ARTIFACT'.padEnd(artifactWidth)}  ${'STATUS'.padEnd(statusWidth)}  ITEMS`.trimEnd(),
  ];

  for (let i = 0; i < artifacts.length; i += 1) {
    const artifact = artifacts[i]!;
    const label = labels[i]!.padEnd(artifactWidth);
    const status = artifact.status.padEnd(statusWidth);
    const rawItems =
      artifact.status === 'blocked' && artifact.missingDeps && artifact.missingDeps.length > 0
        ? `requires ${artifact.missingDeps.join(', ')}`
        : artifact.items.join(', ');
    if (!rawItems) {
      lines.push(`${label}  ${status}`.trimEnd());
      continue;
    }
    const wrapped = wrapItems(rawItems, itemsWrapWidth);
    lines.push(`${label}  ${status}  ${wrapped[0]}`);
    const continuationIndent = ' '.repeat(prefixWidth);
    for (let j = 1; j < wrapped.length; j += 1) {
      lines.push(`${continuationIndent}${wrapped[j]}`);
    }
  }

  if (artifacts.some((artifact) => artifact.optional)) {
    lines.push('', '? optional');
  }
  return lines.join('\n');
}

export function formatChangeShowText(
  summaries: readonly ChangeShowSummary[],
  options: { artifactsMode: boolean; terminalWidth?: number }
): string {
  const width = options.terminalWidth ?? (process.stdout.columns || 80);
  if (options.artifactsMode) {
    return summaries
      .map((summary) => {
        const table = formatArtifactTable(summary.artifacts ?? [], width);
        const parts: string[] = [];
        if (summaries.length > 1) {
          parts.push(`CHANGE ${summary.change}`);
        }
        parts.push(table);
        if (summary.actions !== undefined && summary.actions.length > 0) {
          parts.push(['', 'ACTIONS', ...summary.actions.map((action) => `  ${action}`)].join('\n'));
        }
        return parts.join('\n');
      })
      .join('\n\n');
  }

  return summaries
    .map((summary) => {
      const progressText =
        summary.progress.completed === null || summary.progress.total === null
          ? '-'
          : `${summary.progress.completed}/${summary.progress.total}`;
      const startableText = summary.startable === null ? '-' : String(summary.startable);
      const lines: string[] = [
        `CHANGE      ${summary.change}`,
        `STATE       ${summary.state}`,
        `PROGRESS    ${progressText}`,
        `STARTABLE   ${startableText}`,
      ];

      if (summary.dependencies.length > 0) {
        const depWidth = Math.max(15, ...summary.dependencies.map((dep) => dep.slug.length));
        lines.push('', 'DEPENDENCIES');
        for (const dep of summary.dependencies) {
          lines.push(`  ${dep.slug.padEnd(depWidth)}  ${dep.state}`);
        }
      }

      if (summary.taskIssues.length > 0) {
        const issueWidth = Math.max(15, ...summary.taskIssues.map((issue) => issue.task.length));
        lines.push('', 'TASK ISSUES');
        for (const issue of summary.taskIssues) {
          const detail =
            issue.kind === 'issue'
              ? issue.state.toLowerCase()
              : `blocked by ${issue.blockedBy.join(', ')}`;
          lines.push(`  ${issue.task.padEnd(issueWidth)}  ${detail}`);
        }
      }

      if (summary.actions !== undefined && summary.actions.length > 0) {
        lines.push('', 'ACTIONS');
        for (const action of summary.actions) {
          lines.push(`  ${action}`);
        }
      }

      return lines.join('\n');
    })
    .join('\n\n');
}
