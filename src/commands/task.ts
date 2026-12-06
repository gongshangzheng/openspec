import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  resolveRootForCommand,
  toRootOutput,
  withStoreFlag,
  type ResolvedOpenSpecRoot,
} from '../core/root-selection.js';
import { resolveSchemaForChange } from '../utils/change-metadata.js';
import { resolveSchemaArtifactFormat } from '../utils/change-utils.js';
import { readOrgTaskProgress, readOrgTasksReadiness } from '../utils/task-progress.js';
import {
  loadProjectedOrgTaskGraph,
  selectRunnableOrgTasks,
  type OrgTaskGraph,
  type OrgTaskGraphNode,
  type OrgTaskRunnableResult,
} from '../core/org-task-graph.js';
import {
  parseOrgTaskGraphMermaidDepth,
  renderOrgTaskGraphMermaid,
} from '../core/org-task-graph-mermaid.js';
import { resolveArtifactOutputPath, resolveSchema } from '../core/artifact-graph/index.js';
import {
  parseOrgTasksDocument,
  parseOrgTasksDocumentOrEmpty,
  type OrgTask,
  type OrgTaskNext,
} from '../core/parsers/org-tasks.js';
import type { OrgTaskWritableEvidenceResult } from '../core/org-task-evidence.js';
import { checkOrgTaskPosition, indexOrgTasks } from '../core/org-task-identity.js';
import {
  OrgTaskEditError,
  applyOrgTaskMutation,
  planOrgTaskMutation,
  type EditOrgTaskCustomSection,
  type OrgTaskMutation,
  type SplitOrgTaskPart,
} from '../core/org-task-editor.js';
import { validateChangeExists } from './workflow/shared.js';
import {
  getRoleContract,
  renderRoleContractText,
  resolveWorkflowRole,
} from './workflow/role-contract.js';

export type TaskAction = 'list' | 'current' | 'show' | 'next' | 'graph';
export interface TaskOptions {
  change: string;
  json?: boolean;
  store?: string;
  storePath?: string;
  cwd?: string;
  sections?: string;
  start?: boolean;
  runnable?: boolean;
  /** Explicit execution role for `--start`; defaults to `solo`. */
  role?: string;
  format?: string;
  depth?: string;
}

export interface TaskMutationBaseOptions {
  change: string;
  json?: boolean;
  store?: string;
  storePath?: string;
  cwd?: string;
  preview?: boolean;
  previewHash?: string;
  /** Execution role for `start-next` / `start-runnable`; ignored by other mutations. */
  role?: string;
}

export interface TaskCreateOptions extends TaskMutationBaseOptions {
  /** Explicit position; mutually exclusive with --before/--after. */
  id?: string;
  /** Insert as the next sibling after this task selector. */
  after?: string;
  /** Insert as the previous sibling before this task selector. */
  before?: string;
  title: string;
  description?: string;
  criteria?: string;
  dependsOn?: string;
  files?: string;
  resources?: string;
  driver?: string;
}

export interface TaskEditOptions extends TaskMutationBaseOptions {
  title?: string;
  description?: string;
  criteria?: string;
  dependsOn?: string;
  custom?: string[];
  files?: string;
  resources?: string;
  driver?: string;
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

export interface TaskEvidenceOptions extends TaskDirectMutationOptions {
  result: string;
  body: string;
  summary?: string;
  recordedAt?: string;
}

export type TaskDoneOptions = TaskDirectMutationOptions;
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

export type TaskReadyOptions = TaskDirectMutationOptions;

const sections = ['description', 'criteria', 'evidence', 'custom'] as const;

function selectSections(value?: string) {
  if (value === undefined) return new Set(['description', 'criteria']);
  const values = value.split(',').map((part) => part.trim());
  if (values.length === 1 && values[0] === 'all') return new Set<string>(sections);
  if (values.some((part) => !sections.some((section) => section === part))) {
    throw new Error(
      `Invalid --sections selection: ${JSON.stringify(value)}. Choose ${sections.join(', ')} (comma-separated) or all by itself.`
    );
  }
  return new Set(values);
}

function nativeTaskRef(task: OrgTask) {
  return { orgId: task.id, position: task.position };
}

function taskSummary({ id, title, state, position }: OrgTask) {
  return { id: position ?? id, title, state, position, orgId: id };
}

function taskDispatchDeclaration({ files, resources, driver }: OrgTask) {
  return {
    ...(files !== undefined ? { files: [...files] } : {}),
    ...(resources !== undefined ? { resources: [...resources] } : {}),
    ...(driver !== undefined ? { driver } : {}),
  };
}

export function describeOrgTaskNext(next: OrgTaskNext): string {
  switch (next.state) {
    case 'empty':
      return 'No Org tasks have been defined.';
    case 'all_done':
      return 'All Org tasks are complete.';
    case 'ready':
      return `Next task: ${next.taskId}.`;
    case 'blocked': {
      const details = [
        next.incomplete.length ? `incomplete dependencies: ${next.incomplete.join(', ')}` : '',
        next.unknown.length ? `unknown dependencies: ${next.unknown.join(', ')}` : '',
        next.reason ?? '',
      ].filter(Boolean);
      return `Task ${next.taskId} is blocked (${details.join('; ')}).`;
    }
  }
}

export function describeOrgTaskRunnable(runnable: OrgTaskRunnableResult): string {
  if (runnable.state === 'empty') return 'No Org tasks have been defined.';
  if (runnable.state === 'all_done') return 'All Org tasks are complete.';

  const lines: string[] = [];
  if (runnable.startable.length > 0) {
    lines.push('Startable:');
    for (const task of runnable.startable) {
      lines.push(`- ${task.id} ${task.state} ${task.title} (id:${task.orgId})`);
    }
  }
  if (runnable.resumable.length > 0) {
    lines.push('Resumable:');
    for (const task of runnable.resumable) {
      lines.push(`- ${task.id} ${task.state} ${task.title} (id:${task.orgId})`);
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
      lines.push(`- ${task.id} ${task.state} ${task.title} (id:${task.orgId})${detailSuffix}`);
    }
  }
  return lines.join('\n');
}

function describeOrgTaskGraphLeafStatus(node: OrgTaskGraphNode): string {
  if (node.delivery.delivered) return 'delivered';
  if (node.delivery.cancelled) return 'cancelled';
  if (node.materializedState === 'ABORTED') return 'aborted';
  if (node.materializedState === 'WAITING') return 'waiting';
  if (node.materializedState === 'DONE' || node.materializedState === 'CANCELLED') {
    return node.delivery.reason;
  }
  if (node.entry.ready) {
    return node.materializedState === 'DOING' ? 'resumable' : 'startable';
  }
  return 'blocked';
}

export function describeOrgTaskGraph(graph: OrgTaskGraph): string {
  if (graph.nodes.length === 0) return 'No Org tasks have been defined.';

  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const lines: string[] = ['Nodes:'];

  for (const node of graph.nodes) {
    const indent = '  '.repeat(Math.max(0, node.depth - 1));
    const parentSuffix = node.parentId ? `; parent: id:${node.parentId}` : '';
    const staleSuffix = node.staleStates
      ? `; stale_states (heading ${node.state})`
      : '';
    if (node.role === 'parent') {
      lines.push(
        `${indent}- ${node.position} [parent] ${node.materializedState} ${node.title} (id:${node.id}; ${node.summary.deliveredLeafCount} delivered, ${node.summary.cancelledLeafCount} cancelled, ${node.summary.closedLeafCount}/${node.summary.leafCount} closed${staleSuffix}${parentSuffix})`
      );
    } else {
      lines.push(
        `${indent}- ${node.position} [leaf] ${node.materializedState} ${node.title} (id:${node.id}; ${describeOrgTaskGraphLeafStatus(node)}${staleSuffix}${parentSuffix})`
      );
    }
  }

  if (graph.ownership.length === 0) {
    lines.push('Ownership: none');
  } else {
    lines.push('Ownership:');
    for (const edge of graph.ownership) {
      const parentPos = byId.get(edge.parentId)?.position ?? `id:${edge.parentId}`;
      const childPos = byId.get(edge.childId)?.position ?? `id:${edge.childId}`;
      lines.push(`- ${parentPos} (id:${edge.parentId}) owns ${childPos} (id:${edge.childId})`);
    }
  }

  if (graph.edges.length === 0) {
    lines.push('Dependencies: none');
  } else {
    lines.push('Dependencies:');
    for (const edge of graph.edges) {
      const fromPos = byId.get(edge.fromTaskId)?.position ?? `id:${edge.fromTaskId}`;
      if (edge.resolved) {
        const toPos = byId.get(edge.toTaskId)?.position ?? `id:${edge.toTaskId}`;
        lines.push(
          `- ${fromPos} [${edge.fromRole}] (id:${edge.fromTaskId}) -> ${toPos} [${edge.toRole}] (id:${edge.toTaskId})`
        );
      } else {
        lines.push(
          `- ${fromPos} [${edge.fromRole}] (id:${edge.fromTaskId}) -> id:${edge.toTaskId} [unresolved]`
        );
      }
    }
  }

  if (graph.diagnostics.length === 0) {
    lines.push('Diagnostics: none');
  } else {
    lines.push('Diagnostics:');
    for (const diag of graph.diagnostics) {
      lines.push(`- [${diag.code}] ${diag.message}`);
    }
  }

  lines.push(
    `Summary: ${graph.summary.deliveredLeafCount} delivered, ${graph.summary.cancelledLeafCount} cancelled, ${graph.summary.closedLeafCount}/${graph.summary.leafCount} closed, ${graph.summary.incompleteLeafCount} incomplete (${graph.parentIds.length} parents, ${graph.leafIds.length} leaves, ${graph.edges.length} dependencies, ${graph.diagnostics.length} diagnostics).`
  );
  return lines.join('\n');
}

async function resolveOrgTaskContext(options: {
  change: string;
  json?: boolean;
  store?: string;
  storePath?: string;
}): Promise<{ root: ResolvedOpenSpecRoot; change: string; changeDir: string; schemaName: string; sourcePath: string } | undefined> {
  const root = await resolveRootForCommand(options, { json: options.json });
  if (!root) return undefined;
  const change = await validateChangeExists(options.change, root.path, root.changesDir, {
    newChangeHint: withStoreFlag(root, 'openspec new change <name>'),
  });
  const changeDir = path.join(root.changesDir, change);
  const schemaName = resolveSchemaForChange(changeDir, undefined, root.path);
  if (resolveSchemaArtifactFormat(schemaName, root.path) !== 'org') {
    throw new Error(`Change '${change}' uses schema '${schemaName}' and does not use the Org workflow.`);
  }
  const schema = resolveSchema(schemaName, root.path);
  const tracks = schema.apply?.tracks;
  const artifact =
    tracks != null
      ? schema.artifacts.find((item) => item.generates === tracks)
      : schema.artifacts.find((item) => item.id === 'tasks');
  if (!artifact || !artifact.generates.toLowerCase().endsWith('.org')) {
    throw new Error('The Org workflow must track an .org tasks file');
  }
  const sourcePath = resolveArtifactOutputPath(changeDir, artifact.generates);
  return { root, change, changeDir, schemaName, sourcePath };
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
      { fix: 'Pass --into "<id>=<title>" at least twice.' }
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
          'JSON --into specification must include string "id" and "title" fields.',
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
        `Invalid --into value ${JSON.stringify(raw)}: expected <id>=<title> or JSON object.`,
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
          ...graphWarnings,
          ...rolePayload,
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
    | Array<{ position?: string; orgId: string; title?: string; guidance?: { message?: string } }>
    | undefined;
  if (started?.length) {
    for (const item of started) {
      console.log(`- ${item.position ?? item.orgId} ${item.title ?? ''} (id:${item.orgId})`.trimEnd());
    }
    const guidance = started.find((item) => item.guidance?.message)?.guidance;
    if (guidance?.message) console.log(guidance.message);
  }
  const guidance = result.details.guidance as { message?: string } | undefined;
  if (guidance?.message) console.log(guidance.message);
  if (mutation.type === 'start-next' && result.details.next) {
    console.log(describeOrgTaskNext(result.details.next as OrgTaskNext));
  }
  if (roleScoped) {
    console.log();
    console.log(renderRoleContractText(role));
  }
  if (result.graph?.warning) {
    console.warn(`Warning: ${result.graph.warning.message}`);
  }
}

export async function taskCancelCommand(taskId: string, options: TaskCancelOptions): Promise<void> {
  await taskMutateCommand({ type: 'cancel', taskId, reason: options.reason }, options);
}

export async function taskAbortCommand(taskId: string, options: TaskAbortOptions): Promise<void> {
  await taskMutateCommand({ type: 'abort', taskId, reason: options.reason }, options);
}

export async function taskStartCommand(taskId: string, options: TaskMutationBaseOptions): Promise<void> {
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
  await taskMutateCommand(
    {
      type: 'create',
      id: options.id ?? '',
      ...(options.after !== undefined ? { after: options.after } : {}),
      ...(options.before !== undefined ? { before: options.before } : {}),
      title: options.title,
      ...(options.description !== undefined ? { description: options.description } : {}),
      ...(options.criteria !== undefined ? { criteria: options.criteria } : {}),
      ...(options.dependsOn !== undefined ? { dependsOn: parseDependsOnFlag(options.dependsOn) } : {}),
      ...(options.files !== undefined ? { files: options.files } : {}),
      ...(options.resources !== undefined ? { resources: options.resources } : {}),
      ...(options.driver !== undefined ? { driver: options.driver } : {}),
    },
    options
  );
}

export async function taskEditCommand(taskId: string, options: TaskEditOptions): Promise<void> {
  await taskMutateCommand(
    {
      type: 'edit',
      taskId,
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
    },
    options
  );
}

export async function taskRemoveCommand(taskId: string, options: TaskRemoveOptions): Promise<void> {
  await taskMutateCommand({ type: 'remove', taskId }, options);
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

export async function taskEvidenceCommand(
  taskId: string,
  options: TaskEvidenceOptions
): Promise<void> {
  await taskMutateCommand(
    {
      type: 'evidence',
      taskId,
      result: options.result as OrgTaskWritableEvidenceResult,
      body: options.body,
      ...(options.summary !== undefined ? { summary: options.summary } : {}),
      ...(options.recordedAt !== undefined ? { recordedAt: options.recordedAt } : {}),
    },
    options
  );
}

export async function taskDoneCommand(taskId: string, options: TaskDoneOptions): Promise<void> {
  await taskMutateCommand({ type: 'done', taskId }, options);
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

export async function taskCommand(
  action: TaskAction,
  options: TaskOptions,
  taskId?: string
): Promise<void> {
  if (action === 'next' && options.start && options.runnable) {
    await taskMutateCommand({ type: 'start-runnable' }, options);
    return;
  }
  if (action === 'next' && options.start) {
    await taskMutateCommand({ type: 'start-next' }, options);
    return;
  }
  if (action === 'graph' || (action === 'next' && options.runnable)) {
    const format = options.format ?? 'text';
    if (format !== 'text' && format !== 'mermaid') {
      throw new Error(`Invalid --format '${options.format}': expected text or mermaid.`);
    }
    if (options.depth !== undefined && format !== 'mermaid') {
      throw new Error('--depth is only supported with --format mermaid.');
    }
    if (format === 'mermaid' && options.json) {
      throw new Error('Use either --json or --format mermaid, not both.');
    }
    const mermaidDepth =
      options.depth !== undefined ? parseOrgTaskGraphMermaidDepth(options.depth) : undefined;
    const context = await resolveOrgTaskContext(options);
    if (!context) return;
    const loaded = await loadProjectedOrgTaskGraph({
      changeDir: context.changeDir,
      sourcePath: context.sourcePath,
      mode: 'refresh',
    });
    if (loaded.missing) throw new Error(`Missing Org tasks file: ${loaded.sourcePath}`);
    const rootOutput = options.json ? { root: toRootOutput(context.root) } : {};
    const graphWarnings = loaded.persistenceWarning
      ? { warnings: [loaded.persistenceWarning] }
      : {};
    if (format === 'mermaid') {
      const rendered = renderOrgTaskGraphMermaid(
        loaded.graph,
        mermaidDepth !== undefined ? { depth: mermaidDepth } : {}
      );
      console.log(rendered.source);
      if (loaded.persistenceWarning) {
        console.warn(
          `Warning: task-graph.json was not persisted (${loaded.persistenceWarning.code}): ${loaded.persistenceWarning.message}`
        );
      }
    } else if (options.json) {
      const payload =
        action === 'graph'
          ? { graph: loaded.graph }
          : { runnable: selectRunnableOrgTasks(loaded.graph) };
      console.log(
        JSON.stringify(
          {
            change: context.change,
            ...payload,
            ...graphWarnings,
            ...rootOutput,
          },
          null,
          2
        )
      );
    } else {
      console.log(
        action === 'graph'
          ? describeOrgTaskGraph(loaded.graph)
          : describeOrgTaskRunnable(selectRunnableOrgTasks(loaded.graph))
      );
      if (loaded.persistenceWarning) {
        console.warn(
          `Warning: task-graph.json was not persisted (${loaded.persistenceWarning.code}): ${loaded.persistenceWarning.message}`
        );
      }
    }
    return;
  }
  const selected = action === 'show' ? selectSections(options.sections) : new Set<string>();
  const root = await resolveRootForCommand(options, { json: options.json });
  if (!root) return;
  const change = await validateChangeExists(options.change, root.path, root.changesDir, {
    newChangeHint: withStoreFlag(root, 'openspec new change <name>'),
  });
  const changeDir = path.join(root.changesDir, change);
  const schemaName = resolveSchemaForChange(changeDir, undefined, root.path);
  if (resolveSchemaArtifactFormat(schemaName, root.path) !== 'org') {
    throw new Error(`Change '${change}' uses schema '${schemaName}' and does not use the Org workflow.`);
  }
  const result = await readOrgTaskProgress(changeDir, root.path, schemaName, {
    graphMode: 'refresh',
    includeTasks: action !== 'next',
  });
  if (result.missing) throw new Error(`Missing Org tasks file: ${result.sourcePath}`);
  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  const graphWarnings = result.graph.warning ? { warnings: [result.graph.warning] } : {};
  const emitGraphWarning = () => {
    if (result.graph.warning) {
      console.warn(
        `Warning: task-graph.json was not persisted (${result.graph.warning.code}): ${result.graph.warning.message}`
      );
    }
  };

  if (action === 'list') {
    const tasks = result.tasks.map((task) => ({
      ...taskSummary(task),
      ...taskDispatchDeclaration(task),
    }));
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            tasks,
            ...('progress' in result ? { progress: result.progress } : {}),
            ...graphWarnings,
            ...rootOutput,
          },
          null,
          2
        )
      );
    } else if (!tasks.length) {
      console.log('No Org tasks have been defined.');
      emitGraphWarning();
    } else {
      for (const task of tasks) console.log(`${task.id} ${task.state} ${task.title}`);
      if ('progress' in result && result.progress) {
        const parentNote = result.parentCount ? ` (${result.parentCount} parents)` : '';
        console.log(`${result.progress.verifiedDoneCount} verified DONE; ${result.progress.cancelledCount} cancelled; ${result.progress.abortedCount ?? 0} aborted; ${result.progress.closedCount}/${result.total} leaves closed${parentNote}.`);
      }
      emitGraphWarning();
    }
    return;
  }
  if (action === 'current') {
    const parentIds = new Set(
      result.tasks.flatMap((task) => (task.parentId === undefined ? [] : [task.parentId]))
    );
    const tasks = result.tasks
      .filter((task) => !parentIds.has(task.id) && task.state === 'DOING')
      .map(taskSummary);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change,
            tasks,
            ...graphWarnings,
            ...rootOutput,
          },
          null,
          2
        )
      );
    } else if (!tasks.length) {
      console.log('No Org tasks are currently in progress.');
      emitGraphWarning();
    } else {
      for (const task of tasks) {
        console.log(`${task.id} ${task.state} ${task.title} (id:${task.orgId})`);
      }
      emitGraphWarning();
    }
    return;
  }
  if (action === 'next') {
    if (options.json) {
      console.log(JSON.stringify({ change, next: result.next, ...graphWarnings, ...rootOutput }, null, 2));
    } else {
      console.log(describeOrgTaskNext(result.next));
      emitGraphWarning();
    }
    return;
  }

  const index = indexOrgTasks(result.tasks);
  const found = taskId === undefined ? undefined : index.resolve(taskId);
  if (!found) throw new Error(`Task '${taskId}' not found in ${result.sourcePath}`);
  const parent = found.parentId === undefined ? undefined : index.byId.get(found.parentId);
  const displayDependency = (orgId: string) => {
    const dependency = index.byId.get(orgId);
    return dependency ? nativeTaskRef(dependency) : { orgId };
  };
  const task = {
    ...taskSummary(found),
    ...taskDispatchDeclaration(found),
    dependencies: found.dependencies.map((id) => index.byId.get(id)?.position ?? `id:${id}`),
    ...(parent ? { parent: nativeTaskRef(parent) } : {}),
    children: result.tasks.filter((candidate) => candidate.parentId === found.id).map(nativeTaskRef),
    dependencyTasks: found.dependencies.map(displayDependency),
    sourcePath: result.sourcePath,
    line: found.line,
    ...(selected.has('description') ? { description: found.description } : {}),
    ...(selected.has('criteria') ? { criteria: found.criteria } : {}),
    ...(selected.has('evidence') && found.evidence !== undefined ? { evidence: found.evidence } : {}),
    ...(selected.has('custom') ? { custom: found.custom } : {}),
  };
  if (options.json) {
    console.log(JSON.stringify({ change, task, ...graphWarnings, ...rootOutput }, null, 2));
    return;
  }
  console.log(`${task.id} ${task.state} ${task.title}`);
  console.log(`Source: ${task.sourcePath}:${task.line}`);
  if (task.orgId !== undefined) console.log(`Org ID: ${task.orgId}`);
  if (task.parent) console.log(`Parent: ${task.parent.position}`);
  if (task.children?.length) console.log(`Children: ${task.children.map(({ position }) => position).join(', ')}`);
  console.log(`Dependencies: ${task.dependencies.join(', ') || 'none'}`);
  if (task.description !== undefined) console.log(`\nDescription\n${task.description}`);
  if (task.criteria !== undefined) console.log(`\nAcceptance Criteria\n${task.criteria}`);
  if (task.evidence !== undefined) {
    console.log('\nEvidence');
    process.stdout.write(task.evidence);
    if (!/[\r\n]$/.test(task.evidence)) process.stdout.write('\n');
  }
  for (const section of task.custom ?? []) console.log(`\n${section.title}\n${section.content}`);
  emitGraphWarning();
}
