import { promises as fs } from 'fs';
import path from 'path';
import type { Artifact, SchemaYaml } from '../core/artifact-graph/index.js';
import { resolveArtifactOutputPath, resolveArtifactOutputs, resolveSchema } from '../core/artifact-graph/index.js';
import { resolveSchemaForChange } from './change-metadata.js';
import type { ProjectConfig } from '../core/project-config.js';
import { resolveSchemaArtifactFormat } from './change-utils.js';
import {
  OrgTaskParseError,
  parseOrgTasksDocument,
  type OrgTask,
} from '../core/parsers/org-tasks.js';
import { evaluateOrgTasksReadinessFromGraph } from '../core/org-task-evidence.js';
import { selectNextOrgTask } from '../core/org-task-execution.js';
import {
  loadOrgTaskGraph,
  type LoadOrgTaskGraphResult,
  type OrgTaskGraphInvalidReason,
  type OrgTaskGraphPersistenceWarning,
} from '../core/org-task-graph-store.js';

/**
 * A Markdown task line: a list item carrying a checkbox that holds at most one
 * non-whitespace marker - `[ ]`, `[x]`, `[]`, `[~]`, `[ x ]` all qualify - under
 * any CommonMark list marker - `-`, `*`, `+`, or an ordered `1.` / `1)` of up
 * to nine digits. Reading only `-` and `*` left an unchecked `1. [ ]` or
 * `+ [ ]` task out of every count, so archive reported "✓ Complete" over it.
 *
 * Leading whitespace is allowed so nested sub-tasks count like their parents.
 * Anchoring at column 0 made `  - [ ] 1.1.1 ...` invisible to progress, to the
 * apply task list, and to archive's incomplete-task check, so a change with
 * unfinished sub-tasks reported "✓ Complete" and archived without a warning.
 *
 * The marker is no longer restricted to ` `/`x`/`X`, because a checkbox this
 * pattern rejects is a line that counts toward neither the numerator nor the
 * denominator: a tasks.md whose remaining work was written `- [~] ...`
 * reported "✓ Complete" and archived with no incomplete-task warning, and
 * marking items `[~]` *shrank* the denominator instead of leaving them counted
 * as not-done (#1761). An empty `[]` and a padded `[ x]` were lost the same
 * silent way. Only `x`/`X` means done, so every unrecognised marker reads as
 * not-done - the conservative default, and no new concept: OpenSpec does not
 * adopt `[~]` or any other marker's meaning, it just stops dropping the line.
 *
 * Permissive on purpose, and safe to keep that way: any character class
 * tightened here drops lines that used to count, and a task this parser drops
 * is a task `openspec archive` stops warning about. The cost of the wide class
 * is over-counting - `- [1] ...` in a tasks file now reads as one unfinished
 * task - which is a loud, correctable false positive, unlike the silent loss.
 *
 * Where the width stops, and why: the marker is one token, so a *multi*
 * character bracket stays unmatched. Widening to `[^\]]*` would swallow the
 * commonest bullet in Markdown - `- [Some doc](./doc.md)`, whose `]` is
 * followed by `(`, not by a space - and turn every link list into phantom
 * unfinished work. A dropped `- [WIP] ...` is the accepted residue of keeping
 * link bullets out; report it as a bug in this trade, not in the marker set.
 *
 * One-character labels need the same guard, which the width alone does not
 * give: `- [A](https://example.com)` and `- [1](./one)` are a link bullet and
 * a reference-link bullet, not tasks, yet their label is a single token and
 * would match. So the closing bracket may not be followed by `(` or `[`, the
 * only two characters that continue Markdown link syntax. A checkbox is
 * followed by its description or by end of line, and `- [x]done` still parses.
 * The one exception is a whitespace-only box: `- [ ](...)` and `- [ ][...]`
 * matched the strict pattern as unfinished tasks, so they still count. The guard
 * may drop only lines that could never hide open work.
 *
 * Deliberately unanchored at the end: `.` does not match `\r`, so writing the
 * description group as `(.*)$` would reject every line of a CRLF tasks.md.
 */
const TASK_LINE_PATTERN = /^\s*(?:[-*+]|\d{1,9}[.)])\s*\[(?:\s*([^\]\s]?)\s*\](?![([])|\s+\])\s*(.*)/;

export interface ParsedTask {
  /** Checkbox state: `[x]`/`[X]` is done, every other marker (and none) is not. */
  done: boolean;
  /** Task text after the checkbox, trimmed (may be empty). */
  description: string;
}

/**
 * Parses every task line in a tasks file, in document order.
 *
 * Every line matching the pattern counts, wherever it sits - inside a code
 * fence, an HTML comment or an indented block, as before. Skipping fenced
 * checkboxes was tried and dropped: every rule for deciding which fence is
 * "real" has an input where a stray or unbalanced ``` swallows genuine tasks.
 * Counting a documented example as work is a loud, bypassable false positive;
 * losing a real task is a silent one.
 */
export function parseTaskLines(content: string): ParsedTask[] {
  return parseLocatedTaskLines(content).map(({ done, description }) => ({ done, description }));
}

/** A parsed task plus the one-based line its checkbox sits on. */
export interface LocatedParsedTask extends ParsedTask {
  line: number;
}

/**
 * A line that ends the task above it instead of continuing its text: the
 * Markdown constructs that close a paragraph. Each alternative, in order:
 * a blank line; an ATX heading (`#` then a space, so a wrapped `#2227` still
 * continues); a code fence; a block quote; an HTML comment or declaration
 * (`<!--`, `<!X`, `<?`, so wrapped `<Widget>` or `<= 5` text still continues);
 * a setext underline (`===` or `--`) or thematic break (`***`, `- - -`); or
 * any list item - a sibling task, a sub-task, or a plain note bullet.
 *
 * Narrower than a full Markdown parser on purpose. Any numbered line ends the
 * task, though a renderer would sometimes continue it: telling a wrapped
 * `2. ...` from a sibling list item needs list nesting this parser does not
 * track, and cutting a rare wrap short is safer than merging another item in.
 */
const TASK_TEXT_BREAK_PATTERN = new RegExp(
  [
    /^\s*$/,
    /^\s*#{1,6}(?:\s|$)/,
    /^\s*(?:```|~~~)/,
    /^\s*>/,
    /^\s*<[!?]/,
    /^\s*(?:=+|-+)\s*$/,
    /^\s*([-*_])(?:\s*\1){2,}\s*$/,
    /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/,
  ]
    .map((part) => part.source)
    .join('|')
);

/** A trailing odd run of `\` is a Markdown hard line break; an even run is escaped text. */
const HARD_BREAK_PATTERN = /(?<!\\)(?:\\\\)*\\$/;

/**
 * Same as `parseTaskLines`, with each task's line number.
 *
 * A task's text is its whole first paragraph, the way Markdown renders a
 * wrapped list item: each following line that does not end the paragraph is
 * joined onto the description with a single space. Reading the checkbox line
 * alone cut a wrapped task off at its first newline, so `openspec instructions
 * apply` handed the agent half a sentence while the count still looked right
 * (#2227). A hard line break's trailing `\` is dropped before the join.
 * Counting is unaffected: a continuation line is never itself a task.
 */
export function parseLocatedTaskLines(content: string): LocatedParsedTask[] {
  const tasks: LocatedParsedTask[] = [];
  let current: LocatedParsedTask | undefined;

  for (const [index, line] of content.split('\n').entries()) {
    const match = line.match(TASK_LINE_PATTERN);
    if (match) {
      current = {
        done: (match[1] ?? '').toLowerCase() === 'x',
        description: match[2].trim(),
        line: index + 1,
      };
      tasks.push(current);
    } else if (current && !TASK_TEXT_BREAK_PATTERN.test(line)) {
      const head = HARD_BREAK_PATTERN.test(current.description)
        ? current.description.slice(0, -1).trimEnd()
        : current.description;
      current.description = head ? `${head} ${line.trim()}` : line.trim();
    } else {
      current = undefined;
    }
  }

  return tasks;
}

export interface TaskProgress {
  total: number;
  completed: number;
  /** Native Org tasks only: executable leaves, i.e. the `total` denominator. */
  leafCount?: number;
  /** Native Org tasks only: grouping parents, which never execute or close. */
  parentCount?: number;
}

export function countTasksFromContent(content: string): TaskProgress {
  const tasks = parseTaskLines(content);
  return {
    total: tasks.length,
    completed: tasks.filter((task) => task.done).length,
  };
}

/**
 * Identifies the change's tracked-tasks artifact: the artifact whose `generates`
 * equals the schema's `apply.tracks` value, falling back to the artifact with id
 * `tasks` when no `apply` block declares what it tracks. (`apply.tracks` is a
 * filename that *selects* the artifact; the glob is that artifact's `generates`.)
 */
function findTrackedTasksArtifact(schema: SchemaYaml): Artifact | undefined {
  const tracks = schema.apply?.tracks;
  if (tracks != null) {
    return schema.artifacts.find((a) => a.generates === tracks);
  }
  return schema.artifacts.find((a) => a.id === 'tasks');
}

/**
 * Run-scoped memo mapping a schema name to its tracked-tasks `generates` glob.
 * When one command resolves progress for many changes under a constant
 * `projectRoot` — e.g. `validate --archived` over an append-only archive — this
 * avoids re-reading and re-parsing (YAML + Zod) the same `schema.yaml` once per
 * change. Keyed by schema name alone, which is safe *only* because a single run
 * holds `projectRoot` constant; never reuse one cache across differing roots.
 */
export type SchemaGlobCache = Map<string, string | undefined>;

/** Run-scoped schema object cache keyed by schema name; null records a failed resolve. */
export type SchemaObjectCache = Map<string, SchemaYaml | null>;

/** Optional caches one list run shares across every change. */
export interface TaskProgressRunCaches {
  schemaGlob?: SchemaGlobCache;
  schemaObjects?: SchemaObjectCache;
  changeSchemas?: Map<string, string>;
  /** Pre-read project config; the property's presence suppresses per-change reads. */
  projectConfig?: ProjectConfig | null;
}

/**
 * Resolves the tracked-tasks artifact's output glob for a change, or undefined
 * when the schema cannot be resolved or no tracked-tasks artifact exists.
 * `resolveSchema` throws on an unresolvable/misnamed schema; we swallow that so
 * the caller falls back to a single top-level `tasks.md` and never crashes.
 * A `schemaGlobCache`, when supplied, memoizes the schema-name → glob lookup for
 * the duration of one run.
 */
function resolveTrackedTasksGlob(
  changeDir: string,
  projectRoot: string,
  schemaGlobCache?: SchemaGlobCache,
  schemaObjects?: SchemaObjectCache,
  changeSchemas?: Map<string, string>
): string | undefined {
  try {
    let schemaName = changeSchemas?.get(changeDir);
    if (schemaName === undefined) {
      schemaName = resolveSchemaForChange(changeDir, undefined, projectRoot);
      changeSchemas?.set(changeDir, schemaName);
    }
    if (schemaGlobCache?.has(schemaName)) return schemaGlobCache.get(schemaName);
    let schema: SchemaYaml | null;
    if (schemaObjects?.has(schemaName)) {
      schema = schemaObjects.get(schemaName) ?? null;
    } else {
      try {
        schema = resolveSchema(schemaName, projectRoot);
        schemaObjects?.set(schemaName, schema);
      } catch {
        schemaObjects?.set(schemaName, null);
        schema = null;
      }
    }
    const generates = schema ? findTrackedTasksArtifact(schema)?.generates : undefined;
    schemaGlobCache?.set(schemaName, generates);
    return generates;
  } catch {
    return undefined;
  }
}

/** Resolves the task files selected by the schema's apply tracking rule. */
export function resolveTaskFilesForChange(
  changeDir: string,
  projectRoot: string,
  schemaGlobCache?: SchemaGlobCache,
  schemaObjects?: SchemaObjectCache,
  changeSchemas?: Map<string, string>
): string[] {
  const generates = resolveTrackedTasksGlob(
    changeDir,
    projectRoot,
    schemaGlobCache,
    schemaObjects,
    changeSchemas
  );
  return generates ? resolveArtifactOutputs(changeDir, generates) : [];
}

export interface TaskProgressDetail extends TaskProgress {
  /**
   * Task files that exist but could not be read (any error other than ENOENT).
   * `getTaskProgressForChange` discards this list to preserve its behavior;
   * callers that must fail loudly on an unreadable tasks file — e.g.
   * `openspec validate --archived` — read it so an unreadable file is never
   * silently counted as "no tasks" (#205).
   */
  unreadable: string[];
}

/**
 * Reads one task file and counts its checkboxes. ENOENT (a glob file that
 * vanished between resolve and read, or the absent single top-level `tasks.md`)
 * means zero tasks, exactly as before. Any other error (permissions, I/O,
 * ENOTDIR) is recorded in `unreadable` so a caller can surface it; the count
 * still contributes zero, so existing callers see no change.
 */
async function countTaskFile(file: string, unreadable: string[]): Promise<TaskProgress> {
  try {
    const content = await fs.readFile(file, 'utf-8');
    return countTasksFromContent(content);
  } catch (error: any) {
    if (error?.code !== 'ENOENT') unreadable.push(file);
    return { total: 0, completed: 0 };
  }
}

/**
 * Computes a change's task progress by resolving its tracked-tasks artifact and
 * counting checkboxes across every file matched by that artifact's `generates`
 * glob — the same file-resolution `openspec status` uses to detect the tasks
 * artifact (`resolveArtifactOutputs`) — so progress is no longer blind to nested
 * `tasks.md` files (#1202). Falls back to a single top-level `tasks.md` (exactly
 * as before) when the schema is unresolvable, no tracked-tasks artifact is found,
 * or the glob matches no file. Also reports task files that exist but could not
 * be read. Per-file read errors are captured (never thrown); the only throw path
 * is a malformed/unsafe schema whose glob resolution rejects (path traversal or
 * a linked-directory cycle in `resolveArtifactOutputs`). Pass `schemaGlobCache`
 * to memoize schema→glob resolution across many changes in one run.
 */
export async function getTaskProgressDetailForChange(
  changesDir: string,
  changeName: string,
  projectRoot: string,
  schemaGlobCache?: SchemaGlobCache,
  schemaObjects?: SchemaObjectCache,
  changeSchemas?: Map<string, string>
): Promise<TaskProgressDetail> {
  const changeDir = path.join(changesDir, changeName);
  const files = resolveTaskFilesForChange(
    changeDir,
    projectRoot,
    schemaGlobCache,
    schemaObjects,
    changeSchemas
  );
  const targets = files.length > 0 ? files : [path.join(changeDir, 'tasks.md')];
  const unreadable: string[] = [];
  let total = 0;
  let completed = 0;
  for (const file of targets) {
    const progress = await countTaskFile(file, unreadable);
    total += progress.total;
    completed += progress.completed;
  }
  return { total, completed, unreadable };
}

/**
 * The task-completion counter `status`, `list`, and `archive` share. Delegates
 * to `getTaskProgressDetailForChange` and drops the `unreadable` detail, so its
 * returned totals are unchanged. Throws only on the same malformed/unsafe-schema
 * glob-resolution path as that function (existing behavior; callers guard it as
 * they did before).
 */
export async function getTaskProgressForChange(
  changesDir: string,
  changeName: string,
  projectRoot: string,
  schemaGlobCache?: SchemaGlobCache,
  schemaObjects?: SchemaObjectCache,
  changeSchemas?: Map<string, string>
): Promise<TaskProgress> {
  const { total, completed } = await getTaskProgressDetailForChange(
    changesDir,
    changeName,
    projectRoot,
    schemaGlobCache,
    schemaObjects,
    changeSchemas
  );
  return { total, completed };
}

export interface OrgTaskGraphLoadSummary {
  path: string;
  source: 'cache' | 'rebuilt';
  persisted: boolean;
  invalidationReason?: OrgTaskGraphInvalidReason;
  warning?: OrgTaskGraphPersistenceWarning;
}

export interface ReadOrgTaskOptions {
  graphMode?: 'readonly' | 'refresh';
  includeTasks?: boolean;
  schemaObjects?: SchemaObjectCache;
}

function resolveOrgTasksSourcePath(
  changeDir: string,
  projectRoot: string,
  schemaName: string,
  schemaObjects?: SchemaObjectCache
): string {
  let schema = schemaObjects?.get(schemaName) ?? null;
  if (!schema) {
    schema = resolveSchema(schemaName, projectRoot);
    schemaObjects?.set(schemaName, schema);
  }
  const artifact = findTrackedTasksArtifact(schema);
  if (!artifact || !artifact.generates.toLowerCase().endsWith('.org')) {
    throw new Error('The Org workflow must track an .org tasks file');
  }
  return resolveArtifactOutputPath(changeDir, artifact.generates);
}

function summarizeLoadedOrgGraph(
  loaded: Extract<LoadOrgTaskGraphResult, { missing: false }>
): OrgTaskGraphLoadSummary {
  return {
    path: loaded.graphPath,
    source: loaded.source,
    persisted: loaded.persisted,
    ...(loaded.invalidationReason ? { invalidationReason: loaded.invalidationReason } : {}),
    ...(loaded.persistenceWarning ? { warning: loaded.persistenceWarning } : {}),
  };
}

export async function readOrgTaskProgress(
  changeDir: string,
  projectRoot: string,
  schemaName: string,
  options?: ReadOrgTaskOptions
) {
  const sourcePath = resolveOrgTasksSourcePath(
    changeDir,
    projectRoot,
    schemaName,
    options?.schemaObjects
  );
  const loaded = await loadOrgTaskGraph({
    changeDir,
    sourcePath,
    mode: options?.graphMode ?? 'readonly',
  });
  if (loaded.missing) {
    return { sourcePath: loaded.sourcePath, missing: true } as const;
  }

  const readiness = evaluateOrgTasksReadinessFromGraph(loaded.graph);
  const next = selectNextOrgTask({
    nodes: loaded.graph.nodes,
    byId: new Map(loaded.graph.nodes.map((node) => [node.taskId, node])),
    diagnostics: loaded.graph.diagnostics,
  });
  const includeTasks = options?.includeTasks !== false;
  const tasks: OrgTask[] = includeTasks
    ? (loaded.doc ?? parseOrgTasksDocument(loaded.sourceBytes.toString('utf-8'), loaded.sourcePath))
        .tasks.map(({ task }) => task)
    : [];

  const parentIds = new Set<string>();
  for (const node of loaded.graph.nodes) {
    if (node.parentId !== undefined) parentIds.add(node.parentId);
  }
  const parentCount = parentIds.size;
  const leafCount = loaded.graph.nodes.length - parentCount;

  return {
    sourcePath: loaded.sourcePath,
    missing: false,
    tasks,
    total: readiness.total,
    completed: readiness.closedCount ?? 0,
    leafCount,
    parentCount,
    progress: {
      doneCount: readiness.doneCount,
      verifiedDoneCount: readiness.verifiedDoneCount,
      cancelledCount: readiness.cancelledCount,
      abortedCount: readiness.abortedCount,
      closedCount: readiness.closedCount,
    },
    next,
    graph: summarizeLoadedOrgGraph(loaded),
  } as const;
}

export async function readOrgTasksReadiness(
  changeDir: string,
  projectRoot: string,
  schemaName: string,
  options?: Pick<ReadOrgTaskOptions, 'graphMode'>
) {
  const sourcePath = resolveOrgTasksSourcePath(changeDir, projectRoot, schemaName);
  const loaded = await loadOrgTaskGraph({
    changeDir,
    sourcePath,
    mode: options?.graphMode ?? 'readonly',
  });
  if (loaded.missing) {
    return { sourcePath: loaded.sourcePath, missing: true } as const;
  }

  return {
    sourcePath: loaded.sourcePath,
    missing: false,
    readiness: evaluateOrgTasksReadinessFromGraph(loaded.graph),
    graph: summarizeLoadedOrgGraph(loaded),
  } as const;
}

export interface InvalidTaskFileDiagnostic {
  path: string;
  message: string;
}

export interface ListedTaskProgress extends TaskProgress {
  invalid?: InvalidTaskFileDiagnostic;
}

/** List may display native progress without enabling it for archive gates. */
export async function getListedTaskProgress(
  changesDir: string,
  changeName: string,
  projectRoot: string,
  caches?: TaskProgressRunCaches
): Promise<ListedTaskProgress> {
  const changeDir = path.join(changesDir, changeName);
  let schemaName: string;
  try {
    const cached = caches?.changeSchemas?.get(changeDir);
    if (cached !== undefined) {
      schemaName = cached;
    } else {
      schemaName = resolveSchemaForChange(
        changeDir,
        undefined,
        projectRoot,
        caches && 'projectConfig' in caches ? { projectConfig: caches.projectConfig } : {}
      );
      caches?.changeSchemas?.set(changeDir, schemaName);
    }
  } catch {
    // Preserve the existing list behavior for unreadable Markdown metadata.
    return getTaskProgressForChange(
      changesDir,
      changeName,
      projectRoot,
      caches?.schemaGlob,
      caches?.schemaObjects,
      caches?.changeSchemas
    );
  }
  if (resolveSchemaArtifactFormat(schemaName, projectRoot, caches?.schemaObjects) !== 'org') {
    return getTaskProgressForChange(
      changesDir,
      changeName,
      projectRoot,
      caches?.schemaGlob,
      caches?.schemaObjects,
      caches?.changeSchemas
    );
  }
  try {
    const result = await readOrgTaskProgress(changeDir, projectRoot, schemaName, {
      graphMode: 'readonly',
      includeTasks: false,
      ...(caches?.schemaObjects ? { schemaObjects: caches.schemaObjects } : {}),
    });
    return result.missing
      ? { total: 0, completed: 0 }
      : {
          total: result.total,
          completed: result.completed,
          leafCount: result.leafCount,
          parentCount: result.parentCount,
        };
  } catch (error) {
    if (error instanceof OrgTaskParseError) {
      return {
        total: 0,
        completed: 0,
        invalid: { path: error.sourcePath, message: error.message },
      };
    }
    throw error;
  }
}

export function formatTaskStatus(progress: TaskProgress): string {
  if (progress.total === 0) return 'No tasks';
  // Native Org trees count only executable leaves; parents never close, so say
  // which denominator the ratio uses instead of implying tasks went missing.
  const unit = progress.parentCount ? `leaves, ${progress.parentCount} parents` : 'tasks';
  if (progress.completed === progress.total) return '✓ Complete';
  return `${progress.completed}/${progress.total} ${unit}`;
}


