import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  resolveRootForCommand,
  toRootOutput,
  withStoreFlag,
  type ResolvedOpenSpecRoot,
} from '../core/root-selection.js';
import { readChangeMetadata, resolveSchemaForChange } from '../utils/change-metadata.js';
import { resolveSchemaArtifactFormat } from '../utils/change-utils.js';
import { readOrgTaskProgress, readOrgTasksReadiness } from '../utils/task-progress.js';
import { readChangeDecisions, validateDecisionSlug } from '../core/change-decisions.js';
import {
  DEFAULT_CHANGE_TASK_MODEL,
  type ChangeTaskModel,
} from '../core/change-metadata/schema.js';
import {
  groupOrgTaskWaves,
  loadProjectedOrgTaskGraph,
  projectPendingDecisions,
  selectRunnableOrgTasks,
  type OrgTaskBlockedDownstreamEntry,
  type OrgTaskNewlyReadyEntry,
  type OrgTaskRunnableResult,
  type OrgTaskWave,
  type PendingDecisionSummary,
} from '../core/org-task-graph.js';

import {
  acquireFileLock,
  releaseFileLock,
  writeFileAtomically,
} from '../core/file-state.js';
import { resolveArtifactOutputPath, resolveSchema } from '../core/artifact-graph/index.js';
import { OrgDocument } from '../core/parsers/org-structure.js';
import {
  ORG_TASK_PRIORITIES,
  assertDispatchPriorities,
  isOrgTaskPriority,
} from '../core/parsers/org-task-priority.js';
import {
  OrgTaskCriterionParseError,
  parseCriterionInput,
  type OrgTaskCriterionVerifier,
} from '../core/parsers/org-task-criterion.js';
import {
  OrgTaskCriterionEditError,
  addOrgTaskCriterion,
  appendOrgTaskEvidence,
  editOrgTaskCriterion,
} from '../core/parsers/org-task-criterion-writer.js';
import {
  ORG_JOIN_MODES,
  ORG_TASK_CANCELLATION,
  ORG_TASK_MODEL_DIRECTIVE,
  ORG_WORKFLOW_NODE_KINDS,
  parseOrgTasksDocument,
  parseOrgTasksDocumentOrEmpty,
  type OrgJoinMode,
  type OrgLine,
  type OrgTask,
  type OrgTaskNext,
  type OrgTaskState,
  type OrgTaskStructure,
  type OrgTasksDocument,
  type OrgWorkflowNodeKind,
} from '../core/parsers/org-tasks.js';
import { readTaskSubmitInputOption } from '../core/org-task-criterion-submission.js';
import {
  ORG_TASK_EVIDENCE_REPORT_MAX_CHARS,
  ORG_TASK_GATE_STAGES,
  assertOrgTaskWorkflowDone,
  composeOrgTaskEvidenceReportBody,
  computeCriteriaSha256,
  isOrgTaskWritableEvidenceResult,
  planOrgTaskRevision,
  validateOrgTaskGateEvidence,
  type OrgTaskGateStage,
  type OrgTaskWritableEvidenceResult,
} from '../core/org-task-evidence.js';
import {
  evaluateOrgTaskExecution,
  resumeOrgDecisionTask,
  selectNextOrgTask,
  startBestOfNJoinOrgTask,
  suspendOrgDecisionTask,
} from '../core/org-task-execution.js';
import { resolveOrgTaskGraphPaths } from '../core/org-task-graph-store.js';
import { checkOrgTaskPosition, indexOrgTasks, requireOrgTaskHandle } from '../core/org-task-identity.js';
import { isValidTaskSlug } from '../core/org-task-dependencies.js';
import { isKebabId } from '../core/id.js';
import { taskNextGroupsCommand } from './task-next-groups.js';
import {
  OrgTaskEditError,
  applyOrgTaskBatch,
  applyOrgTaskMutation,
  migrateOrgTaskHandles,
  planOrgTaskBatch,
  planOrgTaskMutation,
  type EditOrgTaskCustomSection,
  type OrgTaskBatchAction,
  type OrgTaskBatchPlan,
  type OrgTaskBatchRequest,
  type OrgTaskMutation,
  type OrgTaskWorkflowMutation,
  type SplitOrgTaskPart,
} from '../core/org-task-editor.js';
import { validateChangeExists } from './workflow/shared.js';
import {
  getRoleContract,
  renderRoleContractText,
  resolveWorkflowRole,
} from './workflow/role-contract.js';

export type TaskAction = 'show' | 'next' | 'tree' | 'list';
export interface TaskOptions {
  change?: string;
  json?: boolean;
  identityIds?: boolean;
  hierarchy?: boolean;
  dispatch?: boolean;
  store?: string;
  cwd?: string;
  sections?: string;
  criterion?: string;
  evidence?: string;
  start?: boolean;
  runnable?: boolean;
  /** Group the `--runnable` snapshot into mutex waves; requires `--runnable`. */
  waves?: boolean;
  /** Explicit execution role for `--start`; defaults to `solo`. */
  role?: string;
  depth?: string;
  tag?: string;
}

export interface TaskMutationBaseOptions {
  change: string;
  json?: boolean;
  store?: string;
  cwd?: string;
  preview?: boolean;
  previewHash?: string;
  /** Execution role for `start-next` / `start-runnable`; ignored by other mutations. */
  role?: string;
}

export interface TaskWorkflowOptions {
  kind?: string;
  options?: string;
  reason?: string;
  resumeState?: string;
  branch?: string[];
  check?: string;
  revisits?: string;
  maxRounds?: string;
  until?: string;
  joinMode?: string;
}

export interface TaskCreateOptions extends TaskMutationBaseOptions, TaskWorkflowOptions {
  /** Explicit position; mutually exclusive with --before/--after. */
  id?: string;
  /** Insert as the next sibling after this task selector. */
  after?: string;
  /** Insert as the previous sibling before this task selector. */
  before?: string;
  handle?: string;
  title: string;
  description?: string;
  criteria?: string;
  dependsOn?: string;
  files?: string;
  resources?: string;
  driver?: string;
  priority?: string;
}

export interface TaskEditOptions extends TaskMutationBaseOptions, TaskWorkflowOptions {
  handle?: string;
  title?: string;
  description?: string;
  criteria?: string;
  dependsOn?: string;
  custom?: string[];
  files?: string;
  resources?: string;
  driver?: string;
  priority?: string;
}

export type TaskRemoveOptions = TaskMutationBaseOptions;
export type TaskReorderOptions = TaskMutationBaseOptions;

export interface TaskMoveOptions extends TaskMutationBaseOptions {
  position?: string;
  before?: string;
  after?: string;
}

export interface TaskSplitOptions extends TaskMutationBaseOptions {
  into?: string[];
  mode?: 'children' | 'siblings';
  redirect?: string[];
}

export type TaskDirectMutationOptions = TaskMutationBaseOptions;

export interface TaskCriterionAddOptions {
  change: string;
  title: string;
  body: string;
  verifier: string;
  input?: string;
  json?: boolean;
  store?: string;
  cwd?: string;
}

export interface TaskCriterionEditOptions {
  change: string;
  criterion: string;
  title?: string;
  body?: string;
  verifier?: string;
  input?: string;
  json?: boolean;
  store?: string;
  cwd?: string;
}

export interface TaskEvidenceOptions extends TaskDirectMutationOptions {
  result?: string;
  /** Optional single-line title for Task-level Evidence material when `--result` is omitted. */
  title?: string;
  /** Inline evidence body; exactly one of `body` and `reportFile` is required. */
  body?: string;
  /** Path to a report file whose composed body becomes the evidence body. */
  reportFile?: string;
  summary?: string;
  recordedAt?: string;
  stage?: string;
  recorder?: string;
  verificationMode?: string;
}

export interface TaskModelOptions {
  change: string;
  json?: boolean;
  store?: string;
  cwd?: string;
}

export interface TaskMigrateHandlesOptions {
  change: string;
  json?: boolean;
  store?: string;
  cwd?: string;
}

export interface TaskGateCheckOptions extends TaskDirectMutationOptions {
  recordedAt?: string;
}

export interface TaskGateReleaseOptions extends TaskDirectMutationOptions {
  reason: string;
  recordedAt?: string;
}

export interface TaskReviseOptions extends TaskDirectMutationOptions {
  untilSatisfied?: boolean;
  recordedAt?: string;
}

export interface TaskBatchOptions extends TaskMutationBaseOptions {
  /** Batch gate to apply: `start`, `cancel`, or `abort`, matching the single-task commands. */
  action: OrgTaskBatchAction | string;
  /** Repeatable stable-identity selectors; positions are rejected before any read. */
  task?: string[];
  /** Reason required for batch `cancel` or `abort`. */
  reason?: string;
}

export interface TaskSubmitOptions extends TaskDirectMutationOptions {
  /** Optional inline JSON submit payload carrying only `report` and `verifier`. */
  input?: string;
  /** Optional path to a JSON submit payload file (mutually exclusive with `input`). */
  inputFile?: string;
}
export interface TaskAcceptOptions extends TaskDirectMutationOptions {
  recorder: string;
  recordedAt?: string;
}
export interface TaskRejectOptions extends TaskDirectMutationOptions {
  recorder: string;
  reason: string;
  recordedAt?: string;
}
export interface TaskCancelOptions extends TaskMutationBaseOptions {
  reason: string;
}

export interface TaskAbortOptions extends TaskMutationBaseOptions {
  reason: string;
}

export interface TaskReopenOptions extends TaskDirectMutationOptions {
  reason?: string;
  recordedAt?: string;
  continue?: boolean;
}

export interface TaskUnstartOptions extends TaskDirectMutationOptions {
  reason: string;
  recordedAt?: string;
  force?: boolean;
}

export type TaskReadyOptions = TaskDirectMutationOptions;

export const INDEPENDENT_ACCEPTANCE_REMINDER =
  'Independent acceptance reminder: a recorder other than the task :DRIVER: must verify the acceptance criteria with tspec task accept --recorder <name> or tspec task reject --reason "<why>" --recorder <name>; torcho-core enforces this at runtime.';

const sections = ['description', 'criteria', 'evidence', 'custom'] as const;
const listSectionNames = ['criteria', 'evidences'] as const;
type TaskListSection = (typeof listSectionNames)[number];

function selectSections(value?: string) {
  if (value === undefined) return new Set(['description', 'criteria']);
  const values = value.split(',').map((part) => part.trim());
  if (values.some((part) => !sections.some((section) => section === part))) {
    throw new Error(
      `Invalid --sections selection: ${JSON.stringify(value)}. Choose ${sections.join(', ')} (comma-separated).`
    );
  }
  return new Set(values);
}

function selectTaskListSections(value?: string): TaskListSection[] {
  if (value === undefined) {
    throw new Error(
      `Missing required option --sections. Choose ${listSectionNames.join(', ')} (comma-separated).`
    );
  }
  const values = value.split(',').map((part) => part.trim());
  if (
    values.length === 0 ||
    values.some((part) => !listSectionNames.some((section) => section === part))
  ) {
    throw new Error(
      `Invalid --sections selection: ${JSON.stringify(value)}. Choose ${listSectionNames.join(', ')} (comma-separated).`
    );
  }
  return [...new Set(values)] as TaskListSection[];
}

function parseSlugSelectorList(value: string, flag: '--criterion' | '--evidence'): string[] {
  const parts = value.split(',').map((part) => part.trim());
  if (parts.length === 0 || parts.some((part) => part === '')) {
    throw new Error(
      `Invalid ${flag} selection: ${JSON.stringify(value)}. Provide one or more comma-separated slugs.`
    );
  }
  return [...new Set(parts)];
}

function selectEntriesBySlug<T extends { slug: string; title: string; body: string }>(
  entries: readonly T[],
  requestedSlugs: readonly string[],
  label: 'Criterion' | 'Evidence',
  taskHandle: string
): Array<{ slug: string; title: string; body: string }> {
  const bySlug = new Map(entries.map((entry) => [entry.slug, entry]));
  const missing = requestedSlugs.filter((slug) => !bySlug.has(slug));
  if (missing.length > 0) {
    const available = entries.map((entry) => entry.slug).join(', ') || '(none)';
    throw new Error(
      `Unknown ${label} slug(s) on task '${taskHandle}': ${missing.join(', ')}. Available: ${available}.`
    );
  }
  return requestedSlugs.map((slug) => {
    const entry = bySlug.get(slug)!;
    return { slug: entry.slug, title: entry.title, body: entry.body };
  });
}

function nativeTaskRef(task: OrgTask) {
  return { id: task.id };
}

function taskSummary({ id, title, state }: OrgTask) {
  return { id, title, state };
}

function taskDispatchDeclaration({ files, resources, driver, role, effort, priority }: OrgTask) {
  return {
    ...(files !== undefined ? { files: [...files] } : {}),
    ...(resources !== undefined ? { resources: [...resources] } : {}),
    ...(driver !== undefined ? { driver } : {}),
    // `:ROLE:`/`:EFFORT:` are weak hints: passed through verbatim, never interpreted.
    ...(role !== undefined ? { taskRole: role } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(priority !== undefined ? { priority } : {}),
  };
}

function taskCandidateDispatch(
  orgId: string,
  tasks: readonly OrgTask[],
  hints: ReadonlyMap<string, OrgTaskPromptHints>
): Record<string, unknown> {
  const task = tasks.find((entry) => entry.id === orgId);
  if (!task) return {};
  return {
    ...taskDispatchDeclaration(task),
    ...hints.get(orgId),
  };
}

function taskDispatchFields(task: OrgTask): Record<string, unknown> {
  return {
    ...taskDispatchDeclaration(task),
    ...orgTaskPromptHints(task),
  };
}

interface OrgTaskHierarchyLookup {
  index: ReturnType<typeof indexOrgTasks>;
  childrenByParentId: Map<string, Array<{ id: string }>>;
}

function buildOrgTaskHierarchyLookup(tasks: readonly OrgTask[]): OrgTaskHierarchyLookup {
  const childrenByParentId = new Map<string, Array<{ id: string }>>();
  for (const task of tasks) {
    if (task.parentId === undefined) continue;
    const ref = nativeTaskRef(task);
    const existing = childrenByParentId.get(task.parentId);
    if (existing) existing.push(ref);
    else childrenByParentId.set(task.parentId, [ref]);
  }
  return {
    index: indexOrgTasks(tasks),
    childrenByParentId,
  };
}

function taskHierarchy(task: OrgTask, lookup: OrgTaskHierarchyLookup) {
  const parent = task.parentId === undefined ? undefined : lookup.index.byId.get(task.parentId);
  const dependencyTasks = task.dependencies.map((id) => {
    const dependency = lookup.index.byId.get(id);
    return dependency ? nativeTaskRef(dependency) : { id };
  });
  return {
    ...(parent ? { parent: nativeTaskRef(parent) } : {}),
    children: lookup.childrenByParentId.get(task.id) ?? [],
    dependencyTasks,
  };
}

interface OrgTaskPromptHints {
  taskRole?: string;
  effort?: string;
}

function orgTaskPromptHints(task: OrgTask): OrgTaskPromptHints {
  return {
    ...(task.role !== undefined ? { taskRole: task.role } : {}),
    ...(task.effort !== undefined ? { effort: task.effort } : {}),
  };
}

/** Node-level hints for the derived views (`--runnable`, `--waves`, `graph`). */
function orgTaskPromptHintsByOrgId(
  tasks: readonly OrgTask[]
): Map<string, OrgTaskPromptHints> {
  const hints = new Map<string, OrgTaskPromptHints>();
  for (const task of tasks) {
    const entry = orgTaskPromptHints(task);
    if (Object.keys(entry).length > 0) hints.set(task.id, entry);
  }
  return hints;
}

function withOrgTaskPromptHints<T extends { orgId: string }>(
  candidate: T,
  hints: ReadonlyMap<string, OrgTaskPromptHints>
): T {
  const hint = hints.get(candidate.orgId);
  return hint ? { ...candidate, ...hint } : candidate;
}

export const CLAIM_SCOPE_NEXT_HINT = 'Next: Claim only a task matching your current role and scope.';

export function formatTaskStartNextHint(change: string): string {
  return 'Use tspec task next --start --change ' + change + ' --json.';
}

function hasClaimableOrgTask(tasks: readonly OrgTask[]): boolean {
  const parentIds = new Set(tasks.flatMap((task) => (task.parentId ? [task.parentId] : [])));
  return tasks.some(
    (task) => !parentIds.has(task.id) && (task.state === 'TODO' || task.state === 'DOING')
  );
}

export type OrgTaskRefFormatter = (taskId: string) => { handle?: string; shortId: string; id?: string };

function formatOrgTaskRef(taskId: string, refs?: OrgTaskRefFormatter): string {
  if (!refs) return `id:${taskId}`;
  const ref = refs(taskId);
  return [ref.handle, ref.shortId, ref.id === undefined ? undefined : `id:${ref.id}`].filter(Boolean).join(' ');
}

export function describeOrgTaskNext(next: OrgTaskNext, refs?: OrgTaskRefFormatter): string {
  switch (next.state) {
    case 'empty':
      return 'No Org tasks have been defined.';
    case 'all_done':
      return 'All Org tasks are complete.';
    case 'ready':
      return `Next task: ${formatOrgTaskRef(next.orgId ?? next.taskId, refs)}.`;
    case 'blocked': {
      const details = [
        next.incomplete.length ? `incomplete dependencies: ${next.incomplete.join(', ')}` : '',
        next.unknown.length ? `unknown dependencies: ${next.unknown.join(', ')}` : '',
        next.reason ?? '',
      ].filter(Boolean);
      return `Task ${formatOrgTaskRef(next.orgId ?? next.taskId, refs)} is blocked (${details.join('; ')}).`;
    }
  }
}

export function describeOrgTaskWaves(
  waves: readonly OrgTaskWave[],
  refs?: OrgTaskRefFormatter
): string {
  return waves
    .map((wave) =>
      [
        `Wave ${wave.index}:`,
        ...wave.tasks.map((task) => `- ${task.state} ${task.title} (${formatOrgTaskRef(task.orgId, refs)})`),
      ].join('\n')
    )
    .join('\n');
}

export function describeOrgTaskRunnable(
  runnable: OrgTaskRunnableResult,
  refs?: OrgTaskRefFormatter
): string {
  if (runnable.state === 'empty') return 'No Org tasks have been defined.';
  if (runnable.state === 'all_done') return 'All Org tasks are complete.';

  const lines: string[] = [];
  if (runnable.startable.length > 0) {
    lines.push('Startable:');
    for (const task of runnable.startable) {
      lines.push(`- ${task.state} ${task.title} (${formatOrgTaskRef(task.orgId, refs)})`);
    }
  }
  if (runnable.resumable.length > 0) {
    lines.push('Resumable:');
    for (const task of runnable.resumable) {
      lines.push(`- ${task.state} ${task.title} (${formatOrgTaskRef(task.orgId, refs)})`);
    }
  }
  if (runnable.blocked.length > 0) {
    lines.push('Blocked:');
    for (const task of runnable.blocked) {
      const details = [
        task.incomplete.length ? `incomplete dependencies: ${task.incomplete.join(', ')}` : '',
        task.unknown.length ? `unknown dependencies: ${task.unknown.join(', ')}` : '',
        task.reason ?? '',
      ].filter(Boolean);
      const detailSuffix = details.length ? ` (${details.join('; ')})` : '';
      lines.push(`- ${task.state} ${task.title} (${formatOrgTaskRef(task.orgId, refs)})${detailSuffix}`);
    }
  }
  return lines.join('\n');
}

async function resolveOrgTaskContext(options: {
  change?: string;
  json?: boolean;
  store?: string;
}): Promise<{ root: ResolvedOpenSpecRoot; change: string; changeDir: string; schemaName: string; sourcePath: string } | undefined> {
  const root = await resolveRootForCommand(options, { json: options.json });
  if (!root) return undefined;
  const change = await validateChangeExists(options.change, root.path, root.changesDir, {
    newChangeHint: withStoreFlag(root, 'tspec change new <name>'),
  });
  const changeDir = path.join(root.changesDir, change);
  const schemaName = resolveSchemaForChange(changeDir, undefined, root.path);
  const sourcePath = resolveOrgTaskSourcePath(changeDir, change, schemaName, root.path);
  return { root, change, changeDir, schemaName, sourcePath };
}

function resolveOrgTaskSourcePath(changeDir: string, change: string, schemaName: string, rootPath: string): string {
  if (resolveSchemaArtifactFormat(schemaName, rootPath) !== 'org') {
    throw new Error(`Change '${change}' uses schema '${schemaName}' and does not use the Org workflow.`);
  }
  const schema = resolveSchema(schemaName, rootPath);
  const tracks = schema.apply?.tracks;
  const artifact =
    tracks != null
      ? schema.artifacts.find((item) => item.generates === tracks)
      : schema.artifacts.find((item) => item.id === 'tasks');
  if (!artifact || !artifact.generates.toLowerCase().endsWith('.org')) {
    throw new Error('The Org workflow must track an .org tasks file');
  }
  return resolveArtifactOutputPath(changeDir, artifact.generates);
}

function parseDependsOnFlag(value?: string): string[] | undefined {
  if (value === undefined) return undefined;
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseCustomSectionFlag(rawValues?: string[]): EditOrgTaskCustomSection[] | undefined {
  if (!rawValues || rawValues.length === 0) return undefined;
  return rawValues.map((raw) => {
    const eqIndex = raw.indexOf('=');
    if (eqIndex <= 0) {
      throw new OrgTaskEditError(
        `Invalid --custom value ${JSON.stringify(raw)}: expected <name>=<content>.`,
        'invalid_custom_section'
      );
    }
    return {
      title: raw.slice(0, eqIndex).trim(),
      content: raw.slice(eqIndex + 1),
    };
  });
}

function parseSplitIntoFlag(rawValues?: string[]): SplitOrgTaskPart[] {
  if (!rawValues || rawValues.length < 2) {
    throw new OrgTaskEditError(
      'task split requires at least two --into specifications.',
      'insufficient_split_parts',
      {
        fix: 'Pass at least two JSON --into specs with "id", "title", and "criteria", e.g. --into \'{"id":"a","title":"Part A","criteria":"Tests pass"}\' --into \'{"id":"b","title":"Part B","criteria":"Tests pass"}\'.',
      }
    );
  }
  return rawValues.map((raw) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        throw new OrgTaskEditError(
          `Invalid JSON in --into: ${(error as Error).message}`,
          'invalid_split_spec'
        );
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new OrgTaskEditError('Invalid --into JSON object.', 'invalid_split_spec');
      }
      const record = parsed as Record<string, unknown>;
      if (typeof record.id !== 'string' || typeof record.title !== 'string') {
        throw new OrgTaskEditError(
          'JSON --into specification must include string "id", "title", and non-empty "criteria" fields. Example: --into \'{"id":"a","title":"Part A","criteria":"Tests pass"}\'.',
          'invalid_split_spec'
        );
      }
      return {
        id: record.id,
        title: record.title,
        ...(typeof record.description === 'string' ? { description: record.description } : {}),
        ...(typeof record.criteria === 'string' ? { criteria: record.criteria } : {}),
        ...(Array.isArray(record.dependsOn)
          ? { dependsOn: record.dependsOn.map((dep) => String(dep)) }
          : {}),
      };
    }

    const eqIndex = raw.indexOf('=');
    if (eqIndex <= 0) {
      throw new OrgTaskEditError(
        `Invalid --into value ${JSON.stringify(raw)}: expected JSON object with "id", "title", and "criteria". Example: --into '{"id":"a","title":"Part A","criteria":"Tests pass"}'.`,
        'invalid_split_spec'
      );
    }
    return {
      id: raw.slice(0, eqIndex).trim(),
      title: raw.slice(eqIndex + 1).trim(),
    };
  });
}

function parsePositionFlag(value?: string): 'start' | 'end' | undefined {
  if (value === undefined) return undefined;
  if (value !== 'start' && value !== 'end') {
    throw new OrgTaskEditError(
      `Invalid --position '${value}': expected 'start' or 'end'.`,
      'invalid_position'
    );
  }
  return value;
}

export async function taskMutateCommand(
  mutation: OrgTaskMutation,
  options: TaskMutationBaseOptions
): Promise<void> {
  // Validated before the context read and the write lock: an unknown role must
  // fail without starting a task or touching the file.
  const role = resolveWorkflowRole(options.role);
  // Only a real start carries the contract; previews and other mutations do not.
  const roleScoped = mutation.type === 'start-next' || mutation.type === 'start-runnable';
  const rolePayload = roleScoped ? { role, roleContract: getRoleContract(role) } : {};
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, sourcePath } = context;

  const rootOutput = options.json ? { root: toRootOutput(root) } : {};

  if (options.preview) {
    let currentContent: string;
    try {
      currentContent = await fs.readFile(sourcePath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (mutation.type !== 'create') throw new Error(`Missing Org tasks file: ${sourcePath}`);
      currentContent = '';
    }
    const plan = planOrgTaskMutation(currentContent, sourcePath, mutation);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            operation: plan.operation,
            preview: true,
            applied: false,
            snapshotHash: plan.snapshotHash,
            previewHash: plan.previewHash,
            summary: plan.summary,
            diff: plan.preview,
            details: plan.details,
            sourcePath,
            ...rootOutput,
          },
          null,
          2
        )
      );
      return;
    }
    console.log(plan.summary);
    const previewGuidance = plan.details.guidance as { message?: string } | undefined;
    if (previewGuidance?.message) console.log(previewGuidance.message);
    console.log(`Preview hash: ${plan.previewHash}`);
    console.log('');
    console.log(plan.preview);
    return;
  }

  const result = await applyOrgTaskMutation(sourcePath, mutation, {
    previewHash: options.previewHash,
    changeDir,
  }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Missing Org tasks file: ${sourcePath}`, { cause: error });
    }
    throw error;
  });

  const graphWarnings = result.graph?.warning ? { warnings: [result.graph.warning] } : {};
  const manualStartHint =
    mutation.type === 'start' && result.applied
      ? formatTaskStartNextHint(change)
      : undefined;
  const acceptanceReminder =
    mutation.type === 'submit' && result.applied
      ? INDEPENDENT_ACCEPTANCE_REMINDER
      : undefined;
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          operation: result.operation,
          preview: false,
          applied: result.applied,
          changed: result.changed,
          snapshotHash: result.snapshotHash,
          previewHash: result.previewHash,
          summary: result.summary,
          details: result.details,
          ...(result.graph ? { graph: result.graph } : {}),
          ...(result.newlyReady !== undefined ? { newlyReady: result.newlyReady } : {}),
          ...(result.blockedDownstream !== undefined
            ? { blockedDownstream: result.blockedDownstream }
            : {}),
          ...graphWarnings,
          ...rolePayload,
          ...(manualStartHint !== undefined ? { hint: manualStartHint } : {}),
          ...(acceptanceReminder !== undefined ? { reminder: acceptanceReminder } : {}),
          sourcePath,
          ...rootOutput,
        },
        null,
        2
      )
    );
    return;
  }
  console.log(result.summary);
  const started = result.details.started as
    | Array<{ orgId: string; title?: string; guidance?: { message?: string } }>
    | undefined;
  if (started?.length) {
    for (const item of started) {
      console.log(`- ${item.title ?? ''} (id:${item.orgId})`.trimEnd());
    }
    const guidance = started.find((item) => item.guidance?.message)?.guidance;
    if (guidance?.message) console.log(guidance.message);
  }
  const guidance = result.details.guidance as { message?: string } | undefined;
  if (guidance?.message) console.log(guidance.message);
  if (manualStartHint !== undefined) console.log(manualStartHint);
  if (acceptanceReminder !== undefined) console.log(acceptanceReminder);
  if (mutation.type === 'start-next' && result.details.next) {
    console.log(describeOrgTaskNext(result.details.next as OrgTaskNext));
  }
  if (roleScoped) {
    console.log();
    console.log(renderRoleContractText(role));
  }
  printNewlyReadyTasks(result.newlyReady);
  printBlockedDownstreamTasks(result.blockedDownstream);
  if (result.graph?.warning) {
    console.warn(`Warning: ${result.graph.warning.message}`);
  }
}

function printNewlyReadyTasks(newlyReady: readonly OrgTaskNewlyReadyEntry[] | undefined): void {
  if (newlyReady === undefined) return;
  if (newlyReady.length === 0) {
    console.log('No newly unblocked tasks.');
    return;
  }
  console.log('Newly unblocked tasks:');
  for (const item of newlyReady) {
    const waveSuffix = item.wave !== undefined ? ` [wave ${item.wave}]` : '';
    console.log(`- ${item.title} (id:${item.id})${waveSuffix}`);
  }
}

function printBlockedDownstreamTasks(
  blockedDownstream: readonly OrgTaskBlockedDownstreamEntry[] | undefined
): void {
  if (blockedDownstream === undefined) return;
  if (blockedDownstream.length === 0) {
    console.log('No downstream tasks blocked.');
    return;
  }
  console.log('Blocked downstream tasks:');
  for (const item of blockedDownstream) {
    const waveSuffix = item.wave !== undefined ? ` [wave ${item.wave}]` : '';
    const reasonSuffix = item.reason ? ` (${item.reason})` : '';
    console.log(`- ${item.title} (id:${item.id})${waveSuffix}${reasonSuffix}`);
  }
}

export async function taskCancelCommand(taskId: string, options: TaskCancelOptions): Promise<void> {
  await taskMutateCommand({ type: 'cancel', taskId, reason: options.reason }, options);
}

export async function taskAbortCommand(taskId: string, options: TaskAbortOptions): Promise<void> {
  await taskMutateCommand({ type: 'abort', taskId, reason: options.reason }, options);
}

export async function taskUnstartCommand(
  taskId: string,
  options: TaskUnstartOptions
): Promise<void> {
  await taskMutateCommand(
    {
      type: 'unstart',
      taskId,
      reason: options.reason,
      ...(options.recordedAt !== undefined ? { recordedAt: options.recordedAt } : {}),
      ...(options.force ? { force: true } : {}),
    },
    options
  );
}

function parseWorkflowMutationOptions(options: TaskWorkflowOptions): OrgTaskWorkflowMutation {
  const mutation: OrgTaskWorkflowMutation = {};
  if (options.kind !== undefined) {
    if (!(ORG_WORKFLOW_NODE_KINDS as readonly string[]).includes(options.kind)) {
      throw new OrgTaskEditError(
        `Invalid --kind '${options.kind}': expected one of ${ORG_WORKFLOW_NODE_KINDS.join(', ')}.`,
        'invalid_workflow_property'
      );
    }
    mutation.kind = options.kind as OrgWorkflowNodeKind;
  }
  if (options.options !== undefined) {
    const slugs = options.options
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (slugs.length === 0) {
      throw new OrgTaskEditError('Invalid --options: must include at least one slug.', 'invalid_workflow_property');
    }
    for (const slug of slugs) {
      validateDecisionSlug(slug);
    }
    mutation.options = slugs;
  }
  if (options.reason !== undefined) mutation.reason = options.reason;
  if (options.resumeState !== undefined) mutation.resumeState = options.resumeState;
  if (options.branch && options.branch.length > 0) {
    const branches: Record<string, string[]> = {};
    for (const raw of options.branch) {
      const eqIndex = raw.indexOf('=');
      if (eqIndex <= 0) {
        throw new OrgTaskEditError(
          `Invalid --branch value ${JSON.stringify(raw)}: expected <slug>=<id1,id2>.`,
          'invalid_workflow_property'
        );
      }
      const slug = raw.slice(0, eqIndex).trim();
      validateDecisionSlug(slug);
      const targets = raw
        .slice(eqIndex + 1)
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      if (targets.length === 0) {
        throw new OrgTaskEditError(
          `Invalid --branch value ${JSON.stringify(raw)}: expected at least one target task ID.`,
          'invalid_workflow_property'
        );
      }
      branches[slug] = targets;
    }
    mutation.branches = branches;
  }
  if (options.check !== undefined) mutation.check = options.check;
  if (options.revisits !== undefined) mutation.revisits = options.revisits;
  if (options.maxRounds !== undefined) {
    if (options.maxRounds.trim() === '') {
      mutation.maxRounds = null;
    } else if (/^[1-9]\d*$/.test(options.maxRounds.trim())) {
      mutation.maxRounds = Number.parseInt(options.maxRounds.trim(), 10);
    } else {
      throw new OrgTaskEditError(
        `Invalid --max-rounds '${options.maxRounds}': expected a positive integer.`,
        'invalid_workflow_property'
      );
    }
  }
  if (options.until !== undefined) mutation.until = options.until;
  if (options.joinMode !== undefined) {
    if (!(ORG_JOIN_MODES as readonly string[]).includes(options.joinMode)) {
      throw new OrgTaskEditError(
        `Invalid --join-mode '${options.joinMode}': expected one of ${ORG_JOIN_MODES.join(', ')}.`,
        'invalid_workflow_property'
      );
    }
    mutation.joinMode = options.joinMode as OrgJoinMode;
  }
  return mutation;
}

async function readChangeTaskModel(
  changeDir: string,
  projectRoot: string
): Promise<{ taskModel: ChangeTaskModel; line?: number }> {
  const metadata = readChangeMetadata(changeDir, projectRoot);
  const taskModel = metadata?.task_model ?? DEFAULT_CHANGE_TASK_MODEL;
  if (metadata?.task_model === undefined) {
    return { taskModel };
  }
  const metaPath = path.join(changeDir, '.tspec.yaml');
  const raw = await fs.readFile(metaPath, 'utf-8');
  const lineIndex = raw.split(/\r?\n/).findIndex((line) => /^task_model\s*:/.test(line));
  return lineIndex >= 0 ? { taskModel, line: lineIndex + 1 } : { taskModel };
}

function makeCommandOrgLine(text: string, eol: string): OrgLine {
  return { text, eol, raw: text + eol };
}

function serializeCommandOrgLines(doc: OrgTasksDocument, lines: readonly OrgLine[]): string {
  if (lines.length === 0) {
    return doc.hasBom ? '\uFEFF' : '';
  }
  const out: string[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    out.push(lines[i].text + (lines[i].eol || doc.eol));
  }
  const last = lines[lines.length - 1];
  out.push(doc.trailingNewline ? last.text + (last.eol || doc.eol) : last.text);
  return (doc.hasBom ? '\uFEFF' : '') + out.join('');
}

function commandTrailingBlankCount(lines: readonly OrgLine[], start: number, end: number): number {
  let count = 0;
  for (let i = end - 1; i >= start; i--) {
    if (lines[i].text.trim() !== '') break;
    count++;
  }
  return count;
}

function setCommandHeadingState(
  line: OrgLine,
  nextState: OrgTaskState,
  eol: '\r\n' | '\n'
): OrgLine {
  const updated = line.text.replace(
    /^(\*+[ \t]+)(?:TODO|DOING|WAITING|DONE|CANCELLED|ABORTED)(?=[ \t]|$)/,
    `$1${nextState}`
  );
  return makeCommandOrgLine(updated, line.eol || eol);
}

function setCommandDrawerProperty(
  lines: OrgLine[],
  structure: OrgTaskStructure,
  key: string,
  value: string,
  eol: '\r\n' | '\n'
): OrgLine[] {
  const drawer = structure.propertyDrawer;
  if (!drawer) {
    throw new OrgTaskEditError(
      `Task '${structure.task.id}' is missing a :PROPERTIES: drawer.`,
      'missing_properties_drawer'
    );
  }
  const upperKey = key.toUpperCase();
  const existing = drawer.properties.find((prop) => prop.key === upperKey);
  const next = lines.slice();
  if (existing) {
    const indent = /^([ \t]*)/.exec(next[existing.line].text)?.[1] ?? '';
    next[existing.line] = makeCommandOrgLine(
      `${indent}:${upperKey}: ${value}`,
      next[existing.line].eol || eol
    );
    return next;
  }
  const indent = /^([ \t]*)/.exec(next[drawer.endLine].text)?.[1] ?? '';
  next.splice(drawer.endLine, 0, makeCommandOrgLine(`${indent}:${upperKey}: ${value}`, eol));
  return next;
}

function appendStageEvidenceToLines(
  doc: OrgTasksDocument,
  target: OrgTaskStructure,
  input: {
    result: OrgTaskWritableEvidenceResult;
    body: string;
    summary: string;
    recordedAt: string;
    stage: OrgTaskGateStage;
    recorder?: string;
    verificationMode?: 'manual';
  }
): string {
  const criteriaSha256 = computeCriteriaSha256(target.task.criteria);
  const recordLines: OrgLine[] = [
    makeCommandOrgLine(
      `${'*'.repeat(target.level + 2)} [${input.result.toUpperCase()}] ${input.recordedAt} ${input.summary}`,
      doc.eol
    ),
    makeCommandOrgLine(':PROPERTIES:', doc.eol),
    makeCommandOrgLine(`:ID: ${randomUUID()}`, doc.eol),
    makeCommandOrgLine(`:SLUG: record-${target.task.evidenceEntries.length + 1}`, doc.eol),
    makeCommandOrgLine(`:RESULT: ${input.result}`, doc.eol),
    ...(criteriaSha256 !== null
      ? [makeCommandOrgLine(`:CRITERIA_SHA256: ${criteriaSha256}`, doc.eol)]
      : []),
    makeCommandOrgLine(`:RECORDED_AT: ${input.recordedAt}`, doc.eol),
    makeCommandOrgLine(`:STAGE: ${input.stage}`, doc.eol),
    ...(input.recorder !== undefined
      ? [makeCommandOrgLine(`:RECORDER: ${input.recorder}`, doc.eol)]
      : []),
    ...(input.verificationMode !== undefined
      ? [makeCommandOrgLine(`:VERIFICATION_MODE: ${input.verificationMode}`, doc.eol)]
      : []),
    makeCommandOrgLine(':END:', doc.eol),
    ...input.body
      .trim()
      .split(/\r\n|\r|\n/)
      .map((line) => makeCommandOrgLine(line, doc.eol)),
  ];

  const nextLines = doc.lines.map((line) => ({ ...line }));
  const existingEvidence = target.sections.find((section) => section.kind === 'evidence');
  if (existingEvidence) {
    const trailingBlank = commandTrailingBlankCount(
      nextLines,
      existingEvidence.contentStartLine,
      existingEvidence.endLine
    );
    nextLines.splice(existingEvidence.endLine - trailingBlank, 0, ...recordLines);
  } else {
    const trailingBlank = commandTrailingBlankCount(nextLines, target.startLine, target.endLine);
    nextLines.splice(
      target.endLine - trailingBlank,
      0,
      makeCommandOrgLine(`${'*'.repeat(target.level + 1)} Evidences`, doc.eol),
      ...recordLines
    );
  }
  return serializeCommandOrgLines(doc, nextLines);
}

async function withOrgTaskFileLock<T>(
  changeDir: string,
  sourcePath: string,
  fn: () => Promise<T>
): Promise<T> {
  const { lockPath } = resolveOrgTaskGraphPaths(changeDir, sourcePath);
  const lock = await acquireFileLock({
    lockPath,
    errorFor: (kind, details) =>
      new OrgTaskEditError(
        `Failed to acquire task file lock (${kind}): ${details.lockPath}`,
        'task_lock_error'
      ),
  });
  try {
    return await fn();
  } finally {
    await releaseFileLock(lock, lockPath);
  }
}

async function resumePendingDecisionsIfResolved(
  changeDir: string,
  sourcePath: string,
  taskModel: ChangeTaskModel
): Promise<string[]> {
  return withOrgTaskFileLock(changeDir, sourcePath, async () => {
    let raw: string;
    try {
      raw = await fs.readFile(sourcePath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    let doc = parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: taskModel });
    const resumedIds: string[] = [];
    for (const structure of doc.tasks) {
      if (structure.task.kind !== 'decision' || structure.task.state !== 'WAITING') continue;
      const result = resumeOrgDecisionTask(changeDir, doc, structure.task.id);
      if (result.status !== 'resumed') continue;
      await writeFileAtomically(sourcePath, result.content, { mode: 'preserve' });
      doc = parseOrgTasksDocument(result.content, sourcePath, { expectedTaskModel: taskModel });
      resumedIds.push(structure.task.id);
    }
    return resumedIds;
  });
}

function resolveTaskStructureBySelector(
  doc: OrgTasksDocument,
  selector: string
): OrgTaskStructure {
  const matched = indexOrgTasks(doc.tasks.map((entry) => entry.task)).resolve(selector);
  if (!matched) {
    throw new Error(`Task '${selector}' not found in ${doc.sourcePath}`);
  }
  return doc.tasks.find((entry) => entry.task.id === matched.id)!;
}

function resolveGuardedTasks(doc: OrgTasksDocument, task: OrgTask): OrgTask[] {
  const byId = new Map(doc.tasks.map((entry) => [entry.task.id, entry.task]));
  return task.dependencies
    .map((id) => byId.get(id))
    .filter((entry): entry is OrgTask => entry !== undefined);
}

export async function taskModelCommand(options: TaskModelOptions): Promise<void> {
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, sourcePath } = context;
  const { taskModel, line: taskModelLine } = await readChangeTaskModel(changeDir, root.path);
  const metadataPath = path.join(changeDir, '.tspec.yaml');
  const rootOutput = options.json ? { root: toRootOutput(root) } : {};

  let content: string | null = null;
  try {
    content = await fs.readFile(sourcePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  if (content === null) {
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            taskModel,
            directive: null,
            consistent: true,
            sourcePath,
            ...rootOutput,
          },
          null,
          2
        )
      );
    } else {
      console.log(`Task model: ${taskModel} (directive: none; consistent: yes)`);
    }
    return;
  }

  const orgDoc = new OrgDocument(content);
  const legacy = orgDoc.keywords.find((entry) => entry.key === 'OPENSPEC_TASK_MODEL');
  const declarations = orgDoc.keywords.filter((entry) => entry.key === ORG_TASK_MODEL_DIRECTIVE);
  const declaration = declarations[0];
  const directive = declaration ? declaration.value : null;
  const directiveLine = declaration?.line ?? legacy?.line;
  const consistent = !legacy && declarations.length === 1 && directive === taskModel;
  let message: string | undefined;
  if (legacy) {
    message = `${sourcePath}:${legacy.line}: legacy #+OPENSPEC_TASK_MODEL directive is not supported; use #+${ORG_TASK_MODEL_DIRECTIVE}: ${taskModel}`;
  } else if (declarations.length === 0) {
    message = `${sourcePath}:1: missing #+${ORG_TASK_MODEL_DIRECTIVE}: ${taskModel} declaration (metadata ${metadataPath}${taskModelLine !== undefined ? `:${taskModelLine}` : ''} declares '${taskModel}')`;
  } else if (declarations.length > 1) {
    message = `${sourcePath}:${declarations[1].line}: duplicate #+${ORG_TASK_MODEL_DIRECTIVE} declaration (first defined at line ${declarations[0].line})`;
  } else if (directive !== taskModel) {
    const metaLocation = `${metadataPath}${taskModelLine !== undefined ? `:${taskModelLine}` : ''}`;
    message = `${sourcePath}:${declaration.line}: #+${ORG_TASK_MODEL_DIRECTIVE} declares '${directive}', which does not match task_model '${taskModel}' at ${metaLocation}`;
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          taskModel,
          ...(taskModelLine !== undefined ? { taskModelLine } : {}),
          directive,
          ...(directiveLine !== undefined ? { directiveLine } : {}),
          consistent,
          ...(message !== undefined ? { message } : {}),
          sourcePath,
          ...rootOutput,
        },
        null,
        2
      )
    );
  } else if (consistent) {
    console.log(`Task model: ${taskModel} (directive: ${directive}; consistent: yes)`);
  } else {
    console.log(`Task model: ${taskModel} (directive: ${directive ?? 'none'}; consistent: no)`);
    if (message) console.log(message);
  }

  if (!consistent) {
    process.exitCode = 1;
  }
}

export async function taskStartCommand(taskId: string, options: TaskMutationBaseOptions): Promise<void> {
  if (!options.preview) {
    const context = await resolveOrgTaskContext(options);
    if (!context) return;
    const { root, change, changeDir, sourcePath } = context;
    const { taskModel } = await readChangeTaskModel(changeDir, root.path);
    const outcome = await withOrgTaskFileLock(changeDir, sourcePath, async () => {
        const raw = await fs.readFile(sourcePath, 'utf-8');
        const doc = parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: taskModel });
        const target = resolveTaskStructureBySelector(doc, taskId);
        if (
          target.task.kind === 'decision' &&
          (target.task.state === 'TODO' || target.task.state === 'DOING')
        ) {
          const result = suspendOrgDecisionTask(changeDir, doc, target.task.id);
          await writeFileAtomically(sourcePath, result.content, { mode: 'preserve' });
          return { type: 'decision_suspended' as const, result };
        }
        if (
          target.task.kind === 'join' &&
          target.task.joinMode === 'best_of_n' &&
          target.task.state === 'TODO'
        ) {
          const result = startBestOfNJoinOrgTask(doc, target.task.id);
          await writeFileAtomically(sourcePath, result.content, { mode: 'preserve' });
          return { type: 'best_of_n_started' as const, result };
        }
        return undefined;
    });
      if (outcome) {
        const rootOutput = options.json ? { root: toRootOutput(root) } : {};
        if (outcome.type === 'decision_suspended') {
          if (options.json) {
            console.log(
              JSON.stringify(
                {
                  change,
                  operation: 'suspend-decision',
                  applied: true,
                  taskId: outcome.result.taskId,
                  previousState: outcome.result.previousState,
                  state: outcome.result.state,
                  pending: outcome.result.pending,
                  sourcePath,
                  ...rootOutput,
                },
                null,
                2
              )
            );
          } else {
            console.log(
              `Suspended decision task id:${outcome.result.taskId} to WAITING (pending decision recorded in decisions.yaml).`
            );
          }
        } else {
          if (options.json) {
            console.log(
              JSON.stringify(
                {
                  change,
                  operation: 'start-best-of-n-join',
                  applied: true,
                  taskId: outcome.result.taskId,
                  previousState: outcome.result.previousState,
                  state: outcome.result.state,
                  winnerBranchIds: outcome.result.winnerBranchIds,
                  cancelledTaskIds: outcome.result.cancelledTaskIds,
                  cancellationReason: outcome.result.cancellationReason,
                  sourcePath,
                  ...rootOutput,
                },
                null,
                2
              )
            );
          } else {
            console.log(
              `Started best_of_n join task id:${outcome.result.taskId}; cancelled ${outcome.result.cancelledTaskIds.join(', ') || 'no branches'} (${outcome.result.cancellationReason}).`
            );
          }
        }
        return;
      }
  }
  await taskMutateCommand({ type: 'start', taskId }, options);
}

export async function taskCheckIdCommand(position: string, options: TaskOptions): Promise<void> {
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, sourcePath } = context;
  const content = await fs.readFile(sourcePath, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  });
  const result = checkOrgTaskPosition(parseOrgTasksDocumentOrEmpty(content, sourcePath), position);
  if (!result.valid) throw new OrgTaskEditError(result.message, result.code);
  const { parentPosition, parentOrgId } = result;
  if (options.json) {
    console.log(JSON.stringify({ change, valid: true, position, parentPosition, parentOrgId, root: toRootOutput(root) }, null, 2));
  } else {
    console.log(`Task position '${position}' is available${parentPosition ? ` under '${parentPosition}'` : ' at the top level'}.`);
  }
}

export async function taskCreateCommand(options: TaskCreateOptions): Promise<void> {
  // Placement conflicts are refused before the context read and the write
  // lock, so a bad flag combination never touches the file.
  if (options.before !== undefined && options.after !== undefined) {
    throw new OrgTaskEditError('Cannot combine --before and --after.', 'conflicting_position', {
      fix: 'Pass exactly one of --before or --after.',
    });
  }
  if (options.id !== undefined && (options.before !== undefined || options.after !== undefined)) {
    throw new OrgTaskEditError(
      'Cannot combine --id with --before or --after.',
      'conflicting_position',
      { fix: 'Pass either --id <position> or one anchor (--before/--after <selector>).' }
    );
  }
  if (options.id === undefined && options.before === undefined && options.after === undefined) {
    throw new OrgTaskEditError('task create requires --id, --before, or --after.', 'missing_position', {
      fix: 'Pass --id <position>, or anchor the new task with --before/--after <selector>.',
    });
  }
  if (options.priority !== undefined && !isOrgTaskPriority(options.priority)) {
    throw new OrgTaskEditError(
      `Invalid priority '${options.priority}'; expected one of: ${ORG_TASK_PRIORITIES.join(', ')}.`,
      'invalid_priority',
      { fix: `Pass one of: ${ORG_TASK_PRIORITIES.join(', ')}.` }
    );
  }
  const workflow = parseWorkflowMutationOptions(options);
  await taskMutateCommand(
    {
      type: 'create',
      id: options.id ?? '',
      ...(options.after !== undefined ? { after: options.after } : {}),
      ...(options.before !== undefined ? { before: options.before } : {}),
      ...(options.handle !== undefined ? { handle: options.handle } : {}),
      title: options.title,
      ...(options.description !== undefined ? { description: options.description } : {}),
      ...(options.criteria !== undefined ? { criteria: options.criteria } : {}),
      ...(options.dependsOn !== undefined ? { dependsOn: parseDependsOnFlag(options.dependsOn) } : {}),
      ...(options.files !== undefined ? { files: options.files } : {}),
      ...(options.resources !== undefined ? { resources: options.resources } : {}),
      ...(options.driver !== undefined ? { driver: options.driver } : {}),
      ...(options.priority !== undefined ? { priority: options.priority } : {}),
      ...workflow,
    },
    options
  );
}

export async function taskEditCommand(taskId: string, options: TaskEditOptions): Promise<void> {
  if (
    options.priority !== undefined &&
    options.priority !== '' &&
    !isOrgTaskPriority(options.priority)
  ) {
    throw new OrgTaskEditError(
      `Invalid priority '${options.priority}'; expected one of: ${ORG_TASK_PRIORITIES.join(', ')}.`,
      'invalid_priority',
      { fix: `Pass one of: ${ORG_TASK_PRIORITIES.join(', ')}, or '' to clear.` }
    );
  }
  const workflow = parseWorkflowMutationOptions(options);
  await taskMutateCommand(
    {
      type: 'edit',
      taskId,
      ...(options.handle !== undefined ? { handle: options.handle } : {}),
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.description !== undefined ? { description: options.description } : {}),
      ...(options.criteria !== undefined ? { criteria: options.criteria } : {}),
      ...(options.dependsOn !== undefined ? { dependsOn: parseDependsOnFlag(options.dependsOn) } : {}),
      ...(options.custom && options.custom.length > 0
        ? { custom: parseCustomSectionFlag(options.custom) }
        : {}),
      ...(options.files !== undefined ? { files: options.files } : {}),
      ...(options.resources !== undefined ? { resources: options.resources } : {}),
      ...(options.driver !== undefined ? { driver: options.driver } : {}),
      ...(options.priority !== undefined ? { priority: options.priority } : {}),
      ...workflow,
    },
    options
  );
}

export async function taskRemoveCommand(taskId: string, options: TaskRemoveOptions): Promise<void> {
  await taskMutateCommand({ type: 'remove', taskId }, options);
}

export async function taskMigrateHandlesCommand(
  options: TaskMigrateHandlesOptions
): Promise<void> {
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, sourcePath } = context;
  const result = await migrateOrgTaskHandles(sourcePath, { changeDir });
  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          operation: 'migrate-handles',
          applied: result.applied,
          changed: result.changed,
          migrated: result.migrated,
          sourcePath: result.sourcePath,
          ...(result.graph ? { graph: result.graph } : {}),
          ...rootOutput,
        },
        null,
        2
      )
    );
    return;
  }
  if (result.migrated.length === 0) {
    console.log(`All tasks in '${change}' already have :HANDLE: properties.`);
    return;
  }
  console.log(`Migrated ${result.migrated.length} task handle(s) in '${change}':`);
  for (const entry of result.migrated) {
    console.log(`  ${entry.id} -> ${entry.handle} (${entry.title})`);
  }
}

export async function taskReorderCommand(
  taskIds: string[],
  options: TaskReorderOptions
): Promise<void> {
  await taskMutateCommand({ type: 'reorder', taskIds }, options);
}

export async function taskMoveCommand(taskId: string, options: TaskMoveOptions): Promise<void> {
  await taskMutateCommand(
    {
      type: 'move',
      taskId,
      ...(options.position !== undefined ? { position: parsePositionFlag(options.position) } : {}),
      ...(options.before !== undefined ? { before: options.before } : {}),
      ...(options.after !== undefined ? { after: options.after } : {}),
    },
    options
  );
}

export async function taskSplitCommand(taskId: string, options: TaskSplitOptions): Promise<void> {
  const redirects = options.redirect?.map((value) => {
    const index = value.indexOf('=');
    const taskId = value.slice(0, index).trim();
    const partIds = parseDependsOnFlag(value.slice(index + 1)) ?? [];
    if (index <= 0 || !taskId || !partIds.length) {
      throw new OrgTaskEditError(`Invalid --redirect '${value}': expected <selector>=<part-labels>.`, 'invalid_split_redirect');
    }
    return { taskId, partIds };
  });
  await taskMutateCommand(
    {
      type: 'split',
      taskId,
      parts: parseSplitIntoFlag(options.into),
      mode: options.mode!,
      ...(redirects?.length ? { redirects } : {}),
    },
    options
  );
}

function formatCriterionVerifier(verifier: OrgTaskCriterionVerifier): string {
  return verifier.kind === 'script' ? `script:${verifier.path}` : verifier.kind;
}

function parseRawCriterionInputOption(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  try {
    return parseCriterionInput(raw, '--input', 1);
  } catch (error) {
    throw new OrgTaskCriterionEditError(
      error instanceof OrgTaskCriterionParseError ? error.detail : 'Invalid Criterion INPUT.',
      'invalid_criterion_input'
    );
  }
}

function deriveMaterialTitle(body: string): string {
  const firstLine =
    body
      .split(/\r\n|\r|\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find(Boolean) ?? '';
  const codePoints = [...firstLine];
  if (codePoints.length <= 80) return firstLine;
  return `${codePoints.slice(0, 77).join('')}...`;
}

export async function taskCriterionAddCommand(
  taskId: string,
  options: TaskCriterionAddOptions
): Promise<void> {
  const parsedInput = parseRawCriterionInputOption(options.input);
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, sourcePath } = context;
  const { taskModel } = await readChangeTaskModel(changeDir, root.path);
  const outcome = await withOrgTaskFileLock(changeDir, sourcePath, async () => {
    const raw = await fs.readFile(sourcePath, 'utf-8');
    const doc = parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: taskModel });
    const target = resolveTaskStructureBySelector(doc, taskId);
    const result = addOrgTaskCriterion({
      content: raw,
      sourcePath,
      taskId: target.task.id,
      title: options.title,
      body: options.body,
      verifier: options.verifier,
      ...(parsedInput !== undefined ? { input: parsedInput } : {}),
    });
    await writeFileAtomically(sourcePath, result.content, { mode: 'preserve' });
    return { taskId: target.task.id, entry: result.entry };
  });
  const verifier = formatCriterionVerifier(outcome.entry.verifier);
  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          operation: 'criterion-add',
          applied: true,
          taskId: outcome.taskId,
          criterion: {
            id: outcome.entry.id,
            slug: outcome.entry.slug,
            title: outcome.entry.title,
            verifier,
          },
          sourcePath,
          ...rootOutput,
        },
        null,
        2
      )
    );
    return;
  }
  console.log(
    `Added Criterion '${outcome.entry.slug}' (id:${outcome.entry.id}, verifier:${verifier}) on task id:${outcome.taskId}.`
  );
}

export async function taskCriterionEditCommand(
  taskId: string,
  options: TaskCriterionEditOptions
): Promise<void> {
  if (
    options.title === undefined &&
    options.body === undefined &&
    options.verifier === undefined &&
    options.input === undefined
  ) {
    throw new OrgTaskCriterionEditError(
      'No Criterion edits specified. Pass at least one of --title, --body, --verifier, or --input.',
      'no_criterion_edits'
    );
  }
  const parsedInput = parseRawCriterionInputOption(options.input);
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, sourcePath } = context;
  const { taskModel } = await readChangeTaskModel(changeDir, root.path);
  const outcome = await withOrgTaskFileLock(changeDir, sourcePath, async () => {
    const raw = await fs.readFile(sourcePath, 'utf-8');
    const doc = parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: taskModel });
    const target = resolveTaskStructureBySelector(doc, taskId);
    const result = editOrgTaskCriterion({
      content: raw,
      sourcePath,
      taskId: target.task.id,
      selector: options.criterion,
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.body !== undefined ? { body: options.body } : {}),
      ...(options.verifier !== undefined ? { verifier: options.verifier } : {}),
      ...(parsedInput !== undefined ? { input: parsedInput } : {}),
    });
    await writeFileAtomically(sourcePath, result.content, { mode: 'preserve' });
    return { taskId: target.task.id, entry: result.entry };
  });
  const verifier = formatCriterionVerifier(outcome.entry.verifier);
  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          operation: 'criterion-edit',
          applied: true,
          taskId: outcome.taskId,
          criterion: {
            id: outcome.entry.id,
            slug: outcome.entry.slug,
            title: outcome.entry.title,
            verifier,
          },
          sourcePath,
          ...rootOutput,
        },
        null,
        2
      )
    );
    return;
  }
  console.log(
    `Updated Criterion '${outcome.entry.slug}' (id:${outcome.entry.id}, verifier:${verifier}) on task id:${outcome.taskId}.`
  );
}

export async function taskEvidenceCommand(
  taskId: string,
  options: TaskEvidenceOptions
): Promise<void> {
  const hasBody = options.body !== undefined;
  const hasReportFile = options.reportFile !== undefined;
  // Exactly one body source, validated before the context read and the write lock:
  // an ambiguous or missing source must never touch the task file.
  if (hasBody === hasReportFile) {
    throw new OrgTaskEditError(
      hasBody
        ? 'task evidence accepts exactly one body source: --body and --report-file cannot be combined.'
        : 'task evidence requires a body source: pass either --body <text> or --report-file <path>.',
      hasBody ? 'evidence_body_source_conflict' : 'evidence_body_source_missing',
      {
        fix: hasBody
          ? 'Pass --body for inline evidence or --report-file for a report on disk, not both.'
          : 'Pass --body for inline evidence or --report-file for a report on disk.',
      }
    );
  }
  // An unreadable, missing or empty report throws before any mutation is planned.
  const body = hasReportFile
    ? composeOrgTaskEvidenceReportBody(options.reportFile as string).body
    : (options.body as string);
  if (options.result === undefined) {
    if (
      options.stage !== undefined ||
      options.recorder !== undefined ||
      options.verificationMode !== undefined
    ) {
      throw new OrgTaskEditError(
        '--stage, --recorder, and --verification-mode require --result.',
        'missing_evidence_result'
      );
    }
    const title = options.title !== undefined ? options.title : deriveMaterialTitle(body);
    const context = await resolveOrgTaskContext(options);
    if (!context) return;
    const { root, change, changeDir, sourcePath } = context;
    const { taskModel } = await readChangeTaskModel(changeDir, root.path);
    const outcome = await withOrgTaskFileLock(changeDir, sourcePath, async () => {
      const raw = await fs.readFile(sourcePath, 'utf-8');
      const doc = parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: taskModel });
      const target = resolveTaskStructureBySelector(doc, taskId);
      const result = appendOrgTaskEvidence({
        content: raw,
        sourcePath,
        taskId: target.task.id,
        title,
        body,
      });
      await writeFileAtomically(sourcePath, result.content, { mode: 'preserve' });
      return { taskId: target.task.id, entry: result.entry };
    });
    const rootOutput = options.json ? { root: toRootOutput(root) } : {};
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            operation: 'evidence',
            applied: true,
            taskId: outcome.taskId,
            evidence: {
              id: outcome.entry.id,
              slug: outcome.entry.slug,
              title: outcome.entry.title,
            },
            sourcePath,
            ...rootOutput,
          },
          null,
          2
        )
      );
      return;
    }
    console.log(
      `Appended evidence material '${outcome.entry.slug}' (id:${outcome.entry.id}) on task id:${outcome.taskId}.`
    );
    return;
  }
  if (options.title !== undefined) {
    throw new OrgTaskEditError(
      '--title is only valid for Task-level Evidence material without --result; use --summary with --result.',
      'conflicting_evidence_options'
    );
  }
  if (
    options.stage === undefined &&
    (options.recorder !== undefined || options.verificationMode !== undefined)
  ) {
    throw new OrgTaskEditError(
      '--recorder and --verification-mode require --stage.',
      'missing_evidence_stage'
    );
  }
  if (options.stage !== undefined) {
    if (!(ORG_TASK_GATE_STAGES as readonly string[]).includes(options.stage)) {
      throw new OrgTaskEditError(
        `Invalid --stage '${options.stage}': expected one of ${ORG_TASK_GATE_STAGES.join(', ')}.`,
        'invalid_evidence_stage'
      );
    }
    if (!isOrgTaskWritableEvidenceResult(options.result)) {
      throw new OrgTaskEditError(
        `Invalid --result '${options.result}': expected pass, fail, partial, or blocked.`,
        'invalid_evidence_result'
      );
    }
    if (options.verificationMode !== undefined && options.verificationMode !== 'manual') {
      throw new OrgTaskEditError(
        `Invalid --verification-mode '${options.verificationMode}': expected 'manual'.`,
        'invalid_verification_mode'
      );
    }
    const stage = options.stage as OrgTaskGateStage;
    const verificationMode = options.verificationMode as 'manual' | undefined;
    const context = await resolveOrgTaskContext(options);
    if (!context) return;
    const { root, change, changeDir, sourcePath } = context;
    const { taskModel } = await readChangeTaskModel(changeDir, root.path);
    const recordedAt = options.recordedAt ?? new Date().toISOString();
    const summary = options.summary?.trim() || `Gate ${stage} ${options.result}`;
    const targetId = await withOrgTaskFileLock(changeDir, sourcePath, async () => {
      const raw = await fs.readFile(sourcePath, 'utf-8');
      const doc = parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: taskModel });
      const target = resolveTaskStructureBySelector(doc, taskId);
      const guardedTasks = resolveGuardedTasks(doc, target.task);
      validateOrgTaskGateEvidence({
        stage,
        recorder: options.recorder,
        verificationMode,
        body,
        guardedTasks,
      });
      const nextContent = appendStageEvidenceToLines(doc, target, {
        result: options.result as OrgTaskWritableEvidenceResult,
        body,
        summary,
        recordedAt,
        stage,
        ...(options.recorder !== undefined ? { recorder: options.recorder } : {}),
        ...(verificationMode !== undefined ? { verificationMode } : {}),
      });
      await writeFileAtomically(sourcePath, nextContent, { mode: 'preserve' });
      return target.task.id;
    });
    const rootOutput = options.json ? { root: toRootOutput(root) } : {};
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            operation: 'evidence',
            applied: true,
            taskId: targetId,
            stage,
            result: options.result,
            ...(options.recorder !== undefined ? { recorder: options.recorder } : {}),
            ...(verificationMode !== undefined ? { verificationMode } : {}),
            recordedAt,
            sourcePath,
            ...rootOutput,
          },
          null,
          2
        )
      );
    } else {
      console.log(`Recorded ${stage} evidence '${options.result}' on task id:${targetId}.`);
    }
    return;
  }
  await taskMutateCommand(
    {
      type: 'evidence',
      taskId,
      result: options.result as OrgTaskWritableEvidenceResult,
      body,
      ...(options.summary !== undefined ? { summary: options.summary } : {}),
      ...(options.recordedAt !== undefined ? { recordedAt: options.recordedAt } : {}),
    },
    options
  );
}

export async function taskGateCheckCommand(
  taskId: string,
  options: TaskGateCheckOptions
): Promise<void> {
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, sourcePath } = context;
  const { taskModel } = await readChangeTaskModel(changeDir, root.path);
  const initialRaw = await fs.readFile(sourcePath, 'utf-8');
  const initialDoc = parseOrgTasksDocument(initialRaw, sourcePath, { expectedTaskModel: taskModel });
  const initialTarget = resolveTaskStructureBySelector(initialDoc, taskId);
  if (initialTarget.task.kind !== 'gate') {
    throw new OrgTaskEditError(
      `Task '${initialTarget.task.id}' is :KIND: ${initialTarget.task.kind ?? 'task'}, not 'gate'.`,
      'not_gate_task'
    );
  }
  const checkCommand = initialTarget.task.check?.trim() ?? '';
  if (!checkCommand) {
    throw new OrgTaskEditError(
      `Gate task '${initialTarget.task.id}' is missing required :CHECK: command.`,
      'missing_gate_check'
    );
  }

  const run = spawnSync(checkCommand, {
    shell: true,
    cwd: changeDir,
    encoding: 'utf-8',
    maxBuffer: 10 * 1024 * 1024,
  });
  const exitCode = run.status ?? 1;
  const passed = exitCode === 0 && !run.error;
  const result: OrgTaskWritableEvidenceResult = passed ? 'pass' : 'fail';
  const combinedOutput = [
    run.stdout ?? '',
    run.stderr ?? '',
    run.error ? run.error.message : '',
  ]
    .filter(Boolean)
    .join('\n')
    .trim();
  const outputChars = Array.from(combinedOutput);
  const truncated = outputChars.length > ORG_TASK_EVIDENCE_REPORT_MAX_CHARS;
  const outputExcerpt = truncated
    ? outputChars.slice(0, ORG_TASK_EVIDENCE_REPORT_MAX_CHARS).join('')
    : combinedOutput;
  const body = passed
    ? `Command: ${checkCommand}\nExit code: ${exitCode}`
    : `Command: ${checkCommand}\nExit code: ${exitCode}${outputExcerpt ? `\n${outputExcerpt}` : ''}`;
  const recordedAt = options.recordedAt ?? new Date().toISOString();

  await withOrgTaskFileLock(changeDir, sourcePath, async () => {
    const raw = await fs.readFile(sourcePath, 'utf-8');
    const doc = parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: taskModel });
    const target = doc.tasks.find((entry) => entry.task.id === initialTarget.task.id);
    if (!target) {
      throw new Error(`Task '${initialTarget.task.id}' not found in ${doc.sourcePath}`);
    }
    const nextContent = appendStageEvidenceToLines(doc, target, {
      result,
      body,
      summary: `Gate auto check (${exitCode})`,
      recordedAt,
      stage: 'auto',
    });
    await writeFileAtomically(sourcePath, nextContent, { mode: 'preserve' });
  });

  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          operation: 'gate-check',
          taskId: initialTarget.task.id,
          stage: 'auto',
          result,
          command: checkCommand,
          exitCode,
          truncated,
          recordedAt,
          sourcePath,
          ...rootOutput,
        },
        null,
        2
      )
    );
  } else {
    console.log(
      `Gate check ${result} on task id:${initialTarget.task.id} (exit ${exitCode}, stage: auto).`
    );
  }
  if (!passed) {
    process.exitCode = 1;
  }
}

export async function taskGateReleaseCommand(
  taskId: string,
  options: TaskGateReleaseOptions
): Promise<void> {
  const reason = options.reason?.trim() ?? '';
  if (!reason) {
    throw new OrgTaskEditError(
      'Gate release requires a non-empty --reason.',
      'missing_gate_release_reason'
    );
  }
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, sourcePath } = context;
  const { taskModel } = await readChangeTaskModel(changeDir, root.path);
  const recordedAt = options.recordedAt ?? new Date().toISOString();
  const targetId = await withOrgTaskFileLock(changeDir, sourcePath, async () => {
    const raw = await fs.readFile(sourcePath, 'utf-8');
    const doc = parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: taskModel });
    const target = resolveTaskStructureBySelector(doc, taskId);
    if (target.task.kind !== 'gate') {
      throw new OrgTaskEditError(
        `Task '${target.task.id}' is :KIND: ${target.task.kind ?? 'task'}, not 'gate'.`,
        'not_gate_task'
      );
    }
    validateOrgTaskGateEvidence({
      stage: 'manual',
      body: reason,
      guardedTasks: resolveGuardedTasks(doc, target.task),
    });
    const nextContent = appendStageEvidenceToLines(doc, target, {
      result: 'pass',
      body: reason,
      summary: 'Gate manual release',
      recordedAt,
      stage: 'manual',
    });
    await writeFileAtomically(sourcePath, nextContent, { mode: 'preserve' });
    return target.task.id;
  });

  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          operation: 'gate-release',
          applied: true,
          taskId: targetId,
          stage: 'manual',
          result: 'pass',
          reason,
          recordedAt,
          sourcePath,
          ...rootOutput,
        },
        null,
        2
      )
    );
  } else {
    console.log(`Released gate task id:${targetId} (stage: manual, result: pass).`);
  }
}

export async function taskReviseCommand(
  taskId: string,
  options: TaskReviseOptions
): Promise<void> {
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, sourcePath } = context;
  const { taskModel } = await readChangeTaskModel(changeDir, root.path);
  const recordedAt = options.recordedAt ?? new Date().toISOString();
  const outcome = await withOrgTaskFileLock(changeDir, sourcePath, async () => {
    const raw = await fs.readFile(sourcePath, 'utf-8');
    const doc = parseOrgTasksDocument(raw, sourcePath, { expectedTaskModel: taskModel });
    const review = resolveTaskStructureBySelector(doc, taskId);
    if (!review.task.revisits) {
      throw new OrgTaskEditError(
        `Task '${review.task.id}' does not declare :REVISITS:.`,
        'missing_revisits'
      );
    }
    const target = doc.tasks.find((entry) => entry.task.id === review.task.revisits);
    if (!target) {
      throw new Error(
        `Revision target '${review.task.revisits}' declared in :REVISITS: of '${review.task.id}' not found in ${doc.sourcePath}`
      );
    }
    const plan = planOrgTaskRevision({
      review: review.task,
      target: target.task,
      untilSatisfied: Boolean(options.untilSatisfied),
    });
    if (plan.action === 'complete') {
      return { reviewId: review.task.id, targetId: target.task.id, plan };
    }

    let nextLines = doc.lines.map((line) => ({ ...line }));
    nextLines[target.headingLine] = setCommandHeadingState(
      nextLines[target.headingLine],
      plan.state,
      doc.eol
    );

    // Insert cancellation lines below the drawer first so drawer indices stay valid.
    if (plan.action === 'abort') {
      const existingCancellation = target.sections.find((section) => section.kind === 'cancellation');
      if (existingCancellation) {
        const trailingBlank = commandTrailingBlankCount(
          nextLines,
          existingCancellation.contentStartLine,
          existingCancellation.endLine
        );
        nextLines.splice(
          existingCancellation.endLine - trailingBlank,
          0,
          makeCommandOrgLine(`Recorded at: ${recordedAt}`, doc.eol),
          makeCommandOrgLine(plan.record, doc.eol)
        );
      } else {
        const trailingBlank = commandTrailingBlankCount(nextLines, target.startLine, target.endLine);
        nextLines.splice(
          target.endLine - trailingBlank,
          0,
          makeCommandOrgLine(`${'*'.repeat(target.level + 1)} ${ORG_TASK_CANCELLATION}`, doc.eol),
          makeCommandOrgLine(`Recorded at: ${recordedAt}`, doc.eol),
          makeCommandOrgLine(plan.record, doc.eol)
        );
      }
    }

    nextLines = setCommandDrawerProperty(nextLines, target, 'ROUND', String(plan.round), doc.eol);

    await writeFileAtomically(sourcePath, serializeCommandOrgLines(doc, nextLines), {
      mode: 'preserve',
    });
    return { reviewId: review.task.id, targetId: target.task.id, plan };
  });

  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          operation: 'revise',
          reviewId: outcome.reviewId,
          targetId: outcome.targetId,
          ...outcome.plan,
          recordedAt,
          sourcePath,
          ...rootOutput,
        },
        null,
        2
      )
    );
  } else if (outcome.plan.action === 'complete') {
    console.log(`Revision loop satisfied for id:${outcome.targetId}; no rollback performed.`);
  } else if (outcome.plan.action === 'revise') {
    console.log(
      `Revised target task id:${outcome.targetId} to TODO (:ROUND: ${outcome.plan.round}).`
    );
  } else {
    console.log(
      `Aborted target task id:${outcome.targetId} (:ROUND: ${outcome.plan.round}, ${outcome.plan.record}).`
    );
  }
}

/**
 * Reject anything a batch could never resolve, before any store or task file is
 * read: only `id:<org-id>` selectors are accepted, so positions can never be
 * mistaken for stable identities.
 */
function assertStableOrgTaskBatchSelectors(
  action: OrgTaskBatchAction | string,
  selectors: readonly string[]
): void {
  if (action !== 'start' && action !== 'cancel' && action !== 'abort') {
    throw new OrgTaskEditError(
      `Invalid batch action '${String(action)}': expected start, cancel, or abort.`,
      'invalid_batch_request'
    );
  }
  if (selectors.length === 0) {
    throw new OrgTaskEditError(
      'A task batch must name at least one stable task ID.',
      'invalid_batch_request',
      { fix: 'Pass --task id:<org-id> once per batch member.' }
    );
  }
  const positional = selectors.filter((selector) => !selector.trim().startsWith('id:'));
  if (positional.length > 0) {
    throw new OrgTaskEditError(
      `A task batch only accepts stable identity selectors (id:<org-id>); got position selector${positional.length === 1 ? '' : 's'}: ${positional.join(', ')}.`,
      'batch_position_selector_rejected',
      { fix: 'Read the stable IDs from `tspec task tree --identity-ids --json` and re-run with --task id:<org-id>.' }
    );
  }
}

export async function taskBatchCommand(options: TaskBatchOptions): Promise<void> {
  const request: OrgTaskBatchRequest = {
    action: options.action as OrgTaskBatchAction,
    taskIds: options.task ?? [],
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
  };
  assertStableOrgTaskBatchSelectors(request.action, request.taskIds);

  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, sourcePath } = context;
  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  const readBatchSource = async (): Promise<string> => {
    try {
      return await fs.readFile(sourcePath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`Missing Org tasks file: ${sourcePath}`, { cause: error });
      }
      throw error;
    }
  };
  const reportItems = (plan: OrgTaskBatchPlan) => {
    for (const item of plan.items) {
      const label = (item.title ?? '').trim();
      console.log(`- ${item.status}${label ? ` ${label}` : ''} (id:${item.orgId})${item.reason ? `: ${item.reason}` : ''}`);
      if (item.fix) console.log(`  Fix: ${item.fix}`);
    }
  };

  if (options.preview) {
    const plan = planOrgTaskBatch(await readBatchSource(), sourcePath, request);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            operation: plan.operation,
            action: plan.action,
            preview: true,
            applied: false,
            snapshotHash: plan.snapshotHash,
            previewHash: plan.previewHash,
            summary: plan.summary,
            diff: plan.preview,
            items: plan.items,
            details: plan.details,
            ...(plan.error ? { error: plan.error } : {}),
            sourcePath,
            ...rootOutput,
          },
          null,
          2
        )
      );
      return;
    }
    console.log(plan.summary);
    reportItems(plan);
    if (plan.error) {
      console.error(`Error: ${plan.error.message}`);
      if (plan.error.fix) console.error(`Fix: ${plan.error.fix}`);
      process.exitCode = 1;
      return;
    }
    console.log(`Preview hash: ${plan.previewHash}`);
    console.log('');
    console.log(plan.preview);
    return;
  }

  // One lock, one atomic source write, one graph refresh; a rejected item leaves
  // the source bytes untouched and surfaces `applied: false`.
  const result = await applyOrgTaskBatch(sourcePath, request, {
    previewHash: options.previewHash,
    changeDir,
  });
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          operation: result.operation,
          action: result.action,
          preview: false,
          applied: result.applied,
          changed: result.changed,
          snapshotHash: result.snapshotHash,
          previewHash: result.previewHash,
          summary: result.summary,
          diff: result.preview,
          items: result.items,
          details: result.details,
          ...(result.error ? { error: result.error } : {}),
          ...(result.graph ? { graph: result.graph } : {}),
          ...(result.newlyReady !== undefined ? { newlyReady: result.newlyReady } : {}),
          ...(result.blockedDownstream !== undefined
            ? { blockedDownstream: result.blockedDownstream }
            : {}),
          sourcePath,
          ...rootOutput,
        },
        null,
        2
      )
    );
    if (result.error) process.exitCode = 1;
    return;
  }
  console.log(result.summary);
  reportItems(result);
  if (result.error) {
    console.error(`Error: ${result.error.message}`);
    if (result.error.fix) console.error(`Fix: ${result.error.fix}`);
    process.exitCode = 1;
    return;
  }
  printNewlyReadyTasks(result.newlyReady);
  printBlockedDownstreamTasks(result.blockedDownstream);
  if (result.graph?.warning) console.warn(`Warning: ${result.graph.warning.message}`);
}

export async function taskSubmitCommand(
  taskId: string,
  options: TaskSubmitOptions
): Promise<void> {
  readTaskSubmitInputOption({
    input: options.input,
    inputFile: options.inputFile,
  });
  await taskMutateCommand({ type: 'submit', taskId }, options);
}

export async function taskAcceptCommand(
  taskId: string,
  options: TaskAcceptOptions
): Promise<void> {
  if (!options.preview) {
    const context = await resolveOrgTaskContext(options);
    if (!context) return;
    const { taskModel } = await readChangeTaskModel(context.changeDir, context.root.path);
    const raw = await fs.readFile(context.sourcePath, 'utf-8');
    const doc = parseOrgTasksDocument(raw, context.sourcePath, { expectedTaskModel: taskModel });
    const target = resolveTaskStructureBySelector(doc, taskId);
    assertOrgTaskWorkflowDone(target.task, resolveGuardedTasks(doc, target.task));
  }
  try {
    await taskMutateCommand(
      {
        type: 'accept',
        taskId,
        recorder: options.recorder ?? '',
        ...(options.recordedAt !== undefined ? { recordedAt: options.recordedAt } : {}),
      },
      options
    );
  } catch (error) {
    if (error instanceof OrgTaskEditError && error.diagnostic.code === 'task_not_verify') {
      const diagnostic = error.diagnostic;
      throw new OrgTaskEditError(
        `${error.message}\n${INDEPENDENT_ACCEPTANCE_REMINDER}`,
        diagnostic.code,
        diagnostic.fix ? { fix: diagnostic.fix } : {}
      );
    }
    throw error;
  }
}

export async function taskRejectCommand(
  taskId: string,
  options: TaskRejectOptions
): Promise<void> {
  await taskMutateCommand(
    {
      type: 'reject',
      taskId,
      recorder: options.recorder ?? '',
      reason: options.reason ?? '',
      ...(options.recordedAt !== undefined ? { recordedAt: options.recordedAt } : {}),
    },
    options
  );
}

export async function taskReopenCommand(
  taskId: string,
  options: TaskReopenOptions
): Promise<void> {
  await taskMutateCommand(
    {
      type: 'reopen',
      taskId,
      ...(options.reason !== undefined ? { reason: options.reason } : {}),
      ...(options.recordedAt !== undefined ? { recordedAt: options.recordedAt } : {}),
      ...(options.continue ? { continue: true } : {}),
    },
    options
  );
}

export async function taskReadyCommand(options: TaskReadyOptions): Promise<void> {
  const context = await resolveOrgTaskContext(options);
  if (!context) return;
  const { root, change, changeDir, schemaName } = context;
  const readinessResult = await readOrgTasksReadiness(changeDir, root.path, schemaName, {
    graphMode: 'refresh',
  });
  if (readinessResult.missing) {
    throw new Error(`Missing Org tasks file: ${readinessResult.sourcePath}`);
  }

  const { sourcePath, readiness, graph } = readinessResult;
  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  const graphWarnings = graph.warning ? { warnings: [graph.warning] } : {};

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change,
          sourcePath,
          ...readiness,
          ...graphWarnings,
          ...rootOutput,
        },
        null,
        2
      )
    );
  } else {
    console.log(
      `Ready: ${readiness.ready ? 'yes' : 'no'} (${readiness.verifiedDoneCount}/${readiness.total} verified DONE; raw DONE: ${readiness.doneCount}${readiness.closedCount === undefined ? '' : `; cancelled: ${readiness.cancelledCount}; aborted: ${readiness.abortedCount ?? 0}; closed: ${readiness.closedCount}`})`
    );
    for (const issue of readiness.issues) {
      console.log(`- [${issue.code}] ${issue.message}`);
    }
    if (graph.warning) {
      console.warn(
        `Warning: task-graph.json was not persisted (${graph.warning.code}): ${graph.warning.message}`
      );
    }
  }

  if (!readiness.ready) {
    process.exitCode = 1;
  }
}

function parseTaskTreeDepth(value: string | undefined): number {
  if (value === undefined) return 1;
  const depth = Number(value);
  if (!Number.isInteger(depth) || depth < 1) {
    throw new Error(`Invalid --depth '${value}': expected a positive integer.`);
  }
  return depth;
}

function resolveTaskSelectorOrThrow(
  index: ReturnType<typeof indexOrgTasks>,
  selector: string,
  sourcePath: string
): OrgTask {
  const resolved = index.resolveSelector(selector);
  if (resolved.status === 'found') return resolved.task;
  if (resolved.status === 'ambiguous') {
    const candidates = resolved.candidates
      .map(({ handle, shortId }) => handle ? `${handle} (${shortId})` : shortId)
      .join(', ');
    throw new Error(`Task selector '${selector}' is ambiguous in ${sourcePath}; candidates: ${candidates}`);
  }
  throw new Error(`Task '${selector}' not found in ${sourcePath}`);
}

export async function taskCommand(
  action: TaskAction,
  options: TaskOptions,
  taskId?: string | string[]
): Promise<void> {
  // A wave view without candidates is meaningless, and the error must land before
  // any context resolution, file read or state change.
  if (action === 'next' && options.waves && !options.runnable) {
    throw new Error('--waves requires --runnable: pass both flags to inspect execution waves.');
  }
  if (action === 'next' && !options.start && !options.runnable) {
    if (options.identityIds || options.hierarchy || options.dispatch) {
      throw new Error('--identity-ids, --hierarchy, and --dispatch require the single-Change --runnable diagnostic.');
    }
    const requested = options.change?.split(',');
    if (requested?.some((slug) => !isKebabId(slug))) {
      throw new Error('Pass --change <slug,...> with comma-separated Change slugs.');
    }
    await taskNextGroupsCommand(options, requested, resolveOrgTaskSourcePath);
    return;
  }
  if (!options.change || options.change.includes(',')) {
    throw new Error('Specify exactly one Change with --change <slug>.');
  }
  const scopedOptions = { ...options, change: options.change };
  if (action === 'next' && options.start) {
    const context = await resolveOrgTaskContext(scopedOptions);
    if (!context) return;
    const { taskModel } = await readChangeTaskModel(context.changeDir, context.root.path);
    await resumePendingDecisionsIfResolved(context.changeDir, context.sourcePath, taskModel);
    if (!options.runnable) {
      const raw = await fs.readFile(context.sourcePath, 'utf-8');
      const doc = parseOrgTasksDocument(raw, context.sourcePath, { expectedTaskModel: taskModel });
      assertDispatchPriorities(doc);
      const next = selectNextOrgTask(evaluateOrgTaskExecution(doc));
      if (next.state === 'ready' && next.orgId) {
        const target = doc.tasks.find((entry) => entry.task.id === next.orgId)?.task;
        if (target?.kind === 'decision' || (target?.kind === 'join' && target.joinMode === 'best_of_n')) {
          await taskStartCommand(`id:${target.id}`, scopedOptions);
          return;
        }
      }
    }
  }
  if (action === 'next' && options.start && options.runnable) {
    await taskMutateCommand({ type: 'start-runnable' }, scopedOptions);
    return;
  }
  if (action === 'next' && options.start) {
    await taskMutateCommand({ type: 'start-next' }, scopedOptions);
    return;
  }
  if (action === 'next') {
    const context = await resolveOrgTaskContext(scopedOptions);
    if (!context) return;
    const loaded = await loadProjectedOrgTaskGraph({
      changeDir: context.changeDir,
      sourcePath: context.sourcePath,
      mode: 'readonly',
    });
    if (loaded.missing) throw new Error(`Missing Org tasks file: ${loaded.sourcePath}`);
    assertDispatchPriorities(loaded.doc);
    const rootOutput = options.json ? { root: toRootOutput(context.root) } : {};
    const graphWarnings = loaded.persistenceWarning
      ? { warnings: [loaded.persistenceWarning] }
      : {};
    const docTasks = loaded.doc.tasks.map(({ task }) => task);
    const identity = indexOrgTasks(docTasks);
    const hierarchyLookup = options.hierarchy
      ? buildOrgTaskHierarchyLookup(docTasks)
      : undefined;
    const promptHints = orgTaskPromptHintsByOrgId(docTasks);
    const refs: OrgTaskRefFormatter = (id) => ({
      handle: identity.handleFor(id),
      shortId: identity.shortIdFor(id),
      ...(options.identityIds ? { id } : {}),
    });
    const shortRef = (id: string) => (identity.byId.has(id) ? identity.shortIdFor(id) : id);
    const sanitizeText = (text: string): string => {
      if (options.identityIds) return text;
      let output = text;
      for (const task of docTasks) {
        if (task.id.length > identity.shortIdFor(task.id).length) {
          output = output.split(task.id).join(identity.shortIdFor(task.id));
        }
      }
      return output;
    };
    const decorateCandidate = <T extends { orgId: string }>(candidate: T): Record<string, unknown> => {
      const {
        id: _legacyId,
        taskId: _taskId,
        position: _position,
        orgId: rawOrgId,
        parentId,
        ...rest
      } = withOrgTaskPromptHints(candidate, promptHints) as Record<string, unknown>;
      const orgId = rawOrgId as string;
      const base: Record<string, unknown> = {
        ...rest,
        id: options.identityIds ? orgId : identity.shortIdFor(orgId),
        handle: identity.handleFor(orgId),
        shortId: identity.shortIdFor(orgId),
        ...(options.dispatch ? taskCandidateDispatch(orgId, docTasks, promptHints) : {}),
        ...(typeof parentId === 'string'
          ? { parentId: options.identityIds ? parentId : shortRef(parentId) }
          : {}),
        ...(Array.isArray(rest.dependencies) && !options.identityIds
          ? { dependencies: (rest.dependencies as string[]).map(shortRef) }
          : {}),
        ...(Array.isArray(rest.incomplete) && !options.identityIds
          ? { incomplete: (rest.incomplete as string[]).map(shortRef).map(sanitizeText) }
          : {}),
        ...(Array.isArray(rest.unknown) && !options.identityIds
          ? { unknown: (rest.unknown as string[]).map(shortRef).map(sanitizeText) }
          : {}),
        ...(typeof rest.reason === 'string' && !options.identityIds
          ? { reason: sanitizeText(rest.reason) }
          : {}),
        ...(Array.isArray(rest.blockedBy)
          ? {
              blockedBy: rest.blockedBy.map((entry) => {
                const {
                  dependencyPosition: _dependencyPosition,
                  sourcePosition: _sourcePosition,
                  ...cleanEntry
                } = entry as Record<string, unknown>;
                if (options.identityIds) return cleanEntry;
                return {
                  ...cleanEntry,
                  ...(typeof cleanEntry.dependencyId === 'string'
                    ? { dependencyId: shortRef(cleanEntry.dependencyId) }
                    : {}),
                  ...(typeof cleanEntry.sourceTaskId === 'string'
                    ? { sourceTaskId: shortRef(cleanEntry.sourceTaskId) }
                    : {}),
                };
              }),
            }
          : {}),
      };
      if (!hierarchyLookup) return base;
      const task = hierarchyLookup.index.byId.get(candidate.orgId);
      if (!task) return base;
      return {
        ...base,
        ...(options.identityIds ? { dependencies: [...task.dependencies], line: task.line } : {}),
        ...taskHierarchy(task, hierarchyLookup),
      };
    };
    const rawRunnable = selectRunnableOrgTasks(loaded.graph);
    const decisions = readChangeDecisions(context.changeDir);
    const pendingProjection = projectPendingDecisions(loaded.graph, rawRunnable, decisions);
    const sanitizeDeep = (value: unknown): unknown => {
      if (options.identityIds) return value;
      if (typeof value === 'string') return sanitizeText(value);
      if (Array.isArray(value)) return value.map(sanitizeDeep);
      if (value && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
            key,
            key === 'handle' ? entry : sanitizeDeep(entry),
          ])
        );
      }
      return value;
    };
    const { blocked: rawBlocked, ...rawRunnableWithoutBlocked } = rawRunnable;
    const runnable = {
      ...(sanitizeDeep({
        ...rawRunnableWithoutBlocked,
        startable: rawRunnable.startable.map(decorateCandidate),
        resumable: rawRunnable.resumable.map(decorateCandidate),
      }) as Record<string, unknown>),
      blocked: rawBlocked.map((candidate) => {
        const sanitized = sanitizeDeep(decorateCandidate(candidate)) as Record<string, unknown>;
        const candidatePending = pendingProjection.byBlockedTaskId.get(candidate.orgId);
        return candidatePending && candidatePending.length > 0
          ? { ...sanitized, pendingDecisions: candidatePending }
          : sanitized;
      }),
    };
    const rawWaves = options.waves ? groupOrgTaskWaves(rawRunnable) : undefined;
    const waves = rawWaves
      ? rawWaves.map((wave) => ({
          index: wave.index,
          tasks: wave.tasks.map((task) => sanitizeDeep(decorateCandidate(task)) as Record<string, unknown>),
        }))
      : undefined;
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change: context.change,
            runnable,
            ...(pendingProjection.pendingDecisions.length > 0
              ? { pendingDecisions: pendingProjection.pendingDecisions }
              : {}),
            ...(waves ? { waves } : {}),
            ...graphWarnings,
            ...rootOutput,
          },
          null,
          2
        )
      );
    } else {
      const textRunnable: OrgTaskRunnableResult = {
        ...rawRunnable,
        blocked: rawRunnable.blocked.map((task) => ({
          ...task,
          incomplete: task.incomplete.map(sanitizeText),
          unknown: task.unknown.map(sanitizeText),
          ...(task.reason !== undefined ? { reason: sanitizeText(task.reason) } : {}),
        })),
      };
      console.log(describeOrgTaskRunnable(textRunnable, refs));
      for (const summary of pendingProjection.pendingDecisions as readonly PendingDecisionSummary[]) {
        const queueSuffix = summary.needs_you_id ? ` needs_you_id=${summary.needs_you_id}` : '';
        console.log(
          `Pending decision: ${summary.node_id} (${summary.title}) [${summary.blocker_source}, decider=${summary.decider}, status=${summary.decider_status}${queueSuffix}]`
        );
      }
      if (rawWaves) console.log(describeOrgTaskWaves(rawWaves, refs));
      if (rawRunnable.state === 'runnable') console.log(CLAIM_SCOPE_NEXT_HINT);
    }
    return;
  }

  const hasTargetedShowSelector =
    action === 'show' && (options.criterion !== undefined || options.evidence !== undefined);
  if (hasTargetedShowSelector && options.sections !== undefined) {
    throw new Error('--sections cannot be combined with --criterion or --evidence.');
  }
  const requestedCriterionSlugs =
    action === 'show' && options.criterion !== undefined
      ? parseSlugSelectorList(options.criterion, '--criterion')
      : undefined;
  const requestedEvidenceSlugs =
    action === 'show' && options.evidence !== undefined
      ? parseSlugSelectorList(options.evidence, '--evidence')
      : undefined;
  const selected =
    action === 'show' && !hasTargetedShowSelector ? selectSections(options.sections) : new Set<string>();
  const selectedListSections = action === 'list' ? selectTaskListSections(options.sections) : undefined;
  const tagFilter = action === 'tree' && options.tag !== undefined ? options.tag : undefined;
  if (tagFilter !== undefined && !isValidTaskSlug(tagFilter)) {
    throw new Error(`Invalid --tag '${tagFilter}': expected a task tag slug.`);
  }
  const context = await resolveOrgTaskContext(scopedOptions);
  if (!context) return;
  const { root, change, changeDir, schemaName } = context;
  const result = await readOrgTaskProgress(changeDir, root.path, schemaName, {
    graphMode: 'readonly',
    includeTasks: true,
  });
  if (result.missing) throw new Error(`Missing Org tasks file: ${result.sourcePath}`);
  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  const graphWarnings = result.graph.warning ? { warnings: [result.graph.warning] } : {};
  const identity = indexOrgTasks(result.tasks);
  const hierarchyLookup = options.hierarchy
    ? buildOrgTaskHierarchyLookup(result.tasks)
    : undefined;

  const shortRef = (id: string) => (identity.byId.has(id) ? identity.shortIdFor(id) : id);

  if (action === 'list') {
    const selector = Array.isArray(taskId) ? taskId[0] : taskId;
    if (!selector) {
      throw new Error(`Task selector is required in ${result.sourcePath}`);
    }
    const found = resolveTaskSelectorOrThrow(identity, selector, result.sourcePath);
    const handle = requireOrgTaskHandle(found, result.sourcePath);
    const shortId = identity.shortIdFor(found.id);
    const requestedSections = selectedListSections ?? [];
    const requestedSet = new Set(requestedSections);
    const criteria = found.criteriaEntries.map(({ slug, title }) => ({ slug, title }));
    const evidences = found.evidenceEntries.map(({ slug, title }) => ({ slug, title }));
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            task: handle,
            shortId,
            sections: requestedSections,
            ...(requestedSet.has('criteria') ? { criteria } : {}),
            ...(requestedSet.has('evidences') ? { evidences } : {}),
            ...rootOutput,
          },
          null,
          2
        )
      );
      return;
    }
    const lines = [`TASK ${handle} (${shortId})`];
    for (const sectionName of requestedSections) {
      const entries = sectionName === 'criteria' ? criteria : evidences;
      lines.push(sectionName === 'criteria' ? 'Criteria' : 'Evidences');
      if (entries.length === 0) {
        lines.push('  (none)');
      } else {
        const width = Math.max(...entries.map(({ slug }) => slug.length));
        for (const { slug, title } of entries) {
          lines.push(`  ${slug.padEnd(width)}  ${title}`);
        }
      }
    }
    console.log(lines.join('\n'));
    return;
  }

  if (action === 'tree') {
    const depth = parseTaskTreeDepth(options.depth);
    const selector = Array.isArray(taskId) ? taskId[0] : taskId;
    const focusTask = selector === undefined
      ? undefined
      : resolveTaskSelectorOrThrow(identity, selector, result.sourcePath);
    const byId = new Map(result.tasks.map((task) => [task.id, task]));
    const childrenByParent = new Map<string, OrgTask[]>();
    const roots: OrgTask[] = [];
    for (const task of result.tasks) {
      if (task.parentId !== undefined && byId.has(task.parentId)) {
        const siblings = childrenByParent.get(task.parentId) ?? [];
        siblings.push(task);
        childrenByParent.set(task.parentId, siblings);
      } else {
        roots.push(task);
      }
    }
    const buildNode = (task: OrgTask, remaining: number, level?: number): Record<string, unknown> => {
      const childTasks = childrenByParent.get(task.id) ?? [];
      return {
        handle: requireOrgTaskHandle(task, result.sourcePath),
        shortId: identity.shortIdFor(task.id),
        title: task.title,
        state: task.state,
        childCount: childTasks.length,
        ...(level !== undefined ? { level } : {}),
        ...(options.identityIds
          ? {
              id: task.id,
              line: task.line,
              dependencies: [...task.dependencies],
            }
          : {}),
        ...(options.dispatch ? taskDispatchFields(task) : {}),
        ...(hierarchyLookup ? taskHierarchy(task, hierarchyLookup) : {}),
        ...(remaining > 1
          ? {
              children: tagFilter === undefined
                ? childTasks.map((child) => buildNode(child, remaining - 1))
                : collectTaggedNodes(childTasks, remaining - 1, (level ?? 1) + 1),
            }
          : {}),
      };
    };
    const collectTaggedNodes = (
      candidates: readonly OrgTask[],
      remaining: number,
      level: number
    ): Record<string, unknown>[] => {
      const matched: Record<string, unknown>[] = [];
      for (const task of candidates) {
        if (task.tags?.includes(tagFilter!)) {
          matched.push(buildNode(task, remaining, level));
        } else if (remaining > 1) {
          matched.push(...collectTaggedNodes(childrenByParent.get(task.id) ?? [], remaining - 1, level + 1));
        }
      }
      return matched;
    };
    const nodes = tagFilter === undefined
      ? (focusTask ? [focusTask] : roots).map((task) => buildNode(task, depth))
      : collectTaggedNodes(focusTask ? [focusTask] : roots, depth, 1);
    const visibleTaskCount = (function countNodes(entries: readonly Record<string, unknown>[]): number {
      return entries.reduce(
        (total, entry) => total + 1 + countNodes((entry.children as readonly Record<string, unknown>[] | undefined) ?? []),
        0
      );
    })(nodes);
    const countSubtreeTasks = (task: OrgTask): number =>
      (tagFilter === undefined || task.tags?.includes(tagFilter) ? 1 : 0) +
      (childrenByParent.get(task.id) ?? []).reduce(
        (total, child) => total + countSubtreeTasks(child),
        0
      );
    const totalTaskCount = focusTask
      ? countSubtreeTasks(focusTask)
      : tagFilter === undefined
        ? result.tasks.length
        : result.tasks.filter((task) => task.tags?.includes(tagFilter)).length;
    const hiddenTaskCount = Math.max(0, totalTaskCount - visibleTaskCount);
    const truncation = hiddenTaskCount > 0 ? {
      visibleTaskCount,
      hiddenTaskCount,
      totalTaskCount,
      depth,
      expandArgs: [
        'task',
        'tree',
        ...(focusTask ? [requireOrgTaskHandle(focusTask, result.sourcePath)] : []),
        ...(tagFilter !== undefined ? ['--tag', tagFilter] : []),
        '--depth',
        String(depth + 1),
        '--change',
        change,
        '--json',
      ],
    } : undefined;
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            depth,
            focus: focusTask ? requireOrgTaskHandle(focusTask, result.sourcePath) : null,
            ...(tagFilter !== undefined ? { tag: tagFilter } : {}),
            nodes,
            ...(truncation ? { truncation } : {}),
            ...(options.identityIds ? graphWarnings : {}),
            ...rootOutput,
          },
          null,
          2
        )
      );
      return;
    }
    if (nodes.length === 0) {
      if (tagFilter !== undefined && hiddenTaskCount > 0) {
        console.log(
          `No Org tasks match tag '${tagFilter}' within depth ${depth} (+${hiddenTaskCount} hidden; rerun with --tag ${tagFilter} --depth ${depth + 1}).`
        );
        return;
      }
      console.log(
        tagFilter !== undefined
          ? `No Org tasks match tag '${tagFilter}'.`
          : 'No Org tasks have been defined.'
      );
      return;
    }
    const printNodes = (entries: readonly Record<string, unknown>[], level: number): void => {
      for (const entry of entries) {
        const children = entry.children as ReadonlyArray<Record<string, unknown>> | undefined;
        const hidden = tagFilter === undefined
          ? Math.max(0, Number(entry.childCount) - (children?.length ?? 0))
          : 0;
        const hiddenSuffix = hidden > 0 ? ` (+${hidden} hidden; rerun with --depth ${depth + 1})` : '';
        const idSuffix = typeof entry.id === 'string' ? ` id:${entry.id}` : '';
        const indentLevel = typeof entry.level === 'number' ? entry.level - 1 : level;
        console.log(
          `${'  '.repeat(indentLevel)}${String(entry.state)} ${String(entry.handle)} ${String(entry.shortId)} ${String(entry.title)}${hiddenSuffix}${idSuffix}`
        );
        if (children && children.length > 0) printNodes(children, indentLevel + 1);
      }
    };
    printNodes(nodes, 0);
    if (tagFilter !== undefined && hiddenTaskCount > 0) {
      console.log(`(+${hiddenTaskCount} hidden; rerun with --tag ${tagFilter} --depth ${depth + 1})`);
    }
    return;
  }

  const selectors = Array.isArray(taskId)
    ? taskId
    : taskId !== undefined
      ? [taskId]
      : [];
  if (selectors.length === 0) {
    throw new Error(`Task selector is required in ${result.sourcePath}`);
  }
  if (hasTargetedShowSelector) {
    if (selectors.length !== 1) {
      throw new Error('Specify exactly one task selector when using --criterion or --evidence.');
    }
    const found = resolveTaskSelectorOrThrow(identity, selectors[0]!, result.sourcePath);
    const handle = requireOrgTaskHandle(found, result.sourcePath);
    const shortId = identity.shortIdFor(found.id);
    const selectedCriteria = requestedCriterionSlugs
      ? selectEntriesBySlug(found.criteriaEntries, requestedCriterionSlugs, 'Criterion', handle)
      : undefined;
    const selectedEvidences = requestedEvidenceSlugs
      ? selectEntriesBySlug(found.evidenceEntries, requestedEvidenceSlugs, 'Evidence', handle)
      : undefined;
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            task: handle,
            shortId,
            ...(selectedCriteria !== undefined ? { criteria: selectedCriteria } : {}),
            ...(selectedEvidences !== undefined ? { evidences: selectedEvidences } : {}),
            ...rootOutput,
          },
          null,
          2
        )
      );
      return;
    }
    const lines = [`TASK ${handle} (${shortId})`];
    if (selectedCriteria !== undefined) {
      lines.push('Criteria');
      for (const entry of selectedCriteria) {
        lines.push(`  ${entry.title} (${entry.slug})`);
        for (const bodyLine of entry.body.split(/\r?\n/)) {
          lines.push(`    ${bodyLine}`);
        }
      }
    }
    if (selectedEvidences !== undefined) {
      lines.push('Evidences');
      for (const entry of selectedEvidences) {
        lines.push(`  ${entry.title} (${entry.slug})`);
        for (const bodyLine of entry.body.split(/\r?\n/)) {
          lines.push(`    ${bodyLine}`);
        }
      }
    }
    console.log(lines.join('\n'));
    return;
  }
  const foundTasks = selectors.map((selector) =>
    resolveTaskSelectorOrThrow(identity, selector, result.sourcePath)
  );
  const shownTasks = foundTasks.map((found) => ({
    id: options.identityIds ? found.id : identity.shortIdFor(found.id),
    handle: requireOrgTaskHandle(found, result.sourcePath),
    shortId: identity.shortIdFor(found.id),
    title: found.title,
    state: found.state,
    ...(options.dispatch ? taskDispatchFields(found) : {}),
    dependencies: options.identityIds ? [...found.dependencies] : found.dependencies.map(shortRef),
    ...(hierarchyLookup ? taskHierarchy(found, hierarchyLookup) : {}),
    sourcePath: result.sourcePath,
    line: found.line,
    ...(selected.has('description') ? { description: found.description } : {}),
    ...(selected.has('criteria') ? { criteria: found.criteria } : {}),
    ...(selected.has('evidence') && found.evidence !== undefined ? { evidence: found.evidence } : {}),
    ...(selected.has('custom') ? { custom: found.custom } : {}),
  }));
  if (options.json) {
    const payload = shownTasks.length === 1 ? { task: shownTasks[0] } : { tasks: shownTasks };
    console.log(JSON.stringify({ change, ...payload, ...graphWarnings, ...rootOutput }, null, 2));
    return;
  }
  for (const [entryIndex, task] of shownTasks.entries()) {
    if (entryIndex > 0) console.log('\n---');
    const identitySuffix = options.identityIds
      ? ` (handle:${task.handle}, shortId:${task.shortId}, id:${task.id})`
      : ` (handle:${task.handle}, shortId:${task.shortId})`;
    console.log(`${task.state} ${task.title}${identitySuffix}`);
    console.log(`Source: ${task.sourcePath}:${task.line}`);
    if ('parent' in task && task.parent) console.log(`Parent: ${(task.parent as { id: string }).id}`);
    if ('children' in task && Array.isArray(task.children) && task.children.length) {
      console.log(`Children: ${task.children.map(({ id }: { id: string }) => id).join(', ')}`);
    }
    console.log(`Dependencies: ${task.dependencies.join(', ') || 'none'}`);
    if (task.description !== undefined) console.log(`\nDescription\n${task.description}`);
    if (task.criteria !== undefined) console.log(`\nCriteria\n${task.criteria}`);
    if (task.evidence !== undefined) {
      console.log('\nEvidences');
      process.stdout.write(task.evidence);
      if (!/[\r\n]$/.test(task.evidence)) process.stdout.write('\n');
    }
    for (const section of task.custom ?? []) console.log(`\n${section.title}\n${section.content}`);
  }
}
