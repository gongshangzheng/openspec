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
  groupOrgTaskWaves,
  loadProjectedOrgTaskGraph,
  selectRunnableOrgTasks,
  type OrgTaskBlockedDownstreamEntry,
  type OrgTaskGraph,
  type OrgTaskGraphNode,
  type OrgTaskNewlyReadyEntry,
  type OrgTaskRunnableResult,
  type OrgTaskWave,
} from '../core/org-task-graph.js';
import {
  parseOrgTaskGraphMermaidDepth,
  renderOrgTaskGraphMermaid,
} from '../core/org-task-graph-mermaid.js';
import { renderOrgTaskGraphSvg, ORG_TASK_GRAPH_SVG_DEFAULT_MAX_NODES } from '../core/org-task-graph-svg.js';
import { renderOrgTaskGraphHtml } from '../core/org-task-graph-html.js';
import { computeOrgTaskGraphWaves } from '../core/org-task-graph-waves.js';
import { writeFileAtomically } from '../core/file-state.js';
import { resolveArtifactOutputPath, resolveSchema } from '../core/artifact-graph/index.js';
import {
  parseOrgTasksDocument,
  parseOrgTasksDocumentOrEmpty,
  type OrgTask,
  type OrgTaskNext,
  type OrgTaskStructure,
} from '../core/parsers/org-tasks.js';
import {
  composeOrgTaskEvidenceReportBody,
  type OrgTaskWritableEvidenceResult,
} from '../core/org-task-evidence.js';
import { checkOrgTaskPosition, indexOrgTasks } from '../core/org-task-identity.js';
import {
  OrgTaskEditError,
  applyOrgTaskBatch,
  applyOrgTaskMutation,
  planOrgTaskBatch,
  planOrgTaskMutation,
  type EditOrgTaskCustomSection,
  type OrgTaskBatchAction,
  type OrgTaskBatchPlan,
  type OrgTaskBatchRequest,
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
  full?: boolean;
  store?: string;
  storePath?: string;
  cwd?: string;
  sections?: string;
  start?: boolean;
  runnable?: boolean;
  /** Group the `--runnable` snapshot into mutex waves; requires `--runnable`. */
  waves?: boolean;
  /** Explicit execution role for `--start`; defaults to `solo`. */
  role?: string;
  format?: string;
  depth?: string;
  output?: string;
  maxNodes?: string;
  includeEvidenceBody?: boolean;
  serve?: boolean;
  port?: string;
  noOpen?: boolean;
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
  /** Inline evidence body; exactly one of `body` and `reportFile` is required. */
  body?: string;
  /** Path to a report file whose composed body becomes the evidence body. */
  reportFile?: string;
  summary?: string;
  recordedAt?: string;
}

export interface TaskBatchOptions extends TaskMutationBaseOptions {
  /** Batch gate to apply: `start`, `done`, `cancel`, or `abort`, matching the single-task commands. */
  action: OrgTaskBatchAction | string;
  /** Repeatable stable-identity selectors; positions are rejected before any read. */
  task?: string[];
  /** Reason required for batch `cancel` or `abort`. */
  reason?: string;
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

export interface TaskUnstartOptions extends TaskDirectMutationOptions {
  reason: string;
  recordedAt?: string;
  force?: boolean;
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

function taskDispatchDeclaration({ files, resources, driver, role, effort }: OrgTask) {
  return {
    ...(files !== undefined ? { files: [...files] } : {}),
    ...(resources !== undefined ? { resources: [...resources] } : {}),
    ...(driver !== undefined ? { driver } : {}),
    // `:ROLE:`/`:EFFORT:` are weak hints: passed through verbatim, never interpreted.
    ...(role !== undefined ? { taskRole: role } : {}),
    ...(effort !== undefined ? { effort } : {}),
  };
}

interface OrgTaskFullLookup {
  index: ReturnType<typeof indexOrgTasks>;
  childrenByParentId: Map<string, Array<{ orgId: string; position?: string }>>;
  structureById: Map<string, OrgTaskStructure>;
}

function buildOrgTaskFullLookup(
  tasks: readonly OrgTask[],
  structures: readonly OrgTaskStructure[]
): OrgTaskFullLookup {
  const childrenByParentId = new Map<string, Array<{ orgId: string; position?: string }>>();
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
    structureById: new Map(structures.map((entry) => [entry.task.id, entry])),
  };
}

function taskPropertyDrawer(structure?: OrgTaskStructure): Record<string, string> {
  const properties: Record<string, string> = {};
  for (const entry of structure?.propertyDrawer?.properties ?? []) {
    properties[entry.key] = entry.value;
  }
  return properties;
}

function taskHierarchyAndProperties(task: OrgTask, lookup: OrgTaskFullLookup) {
  const parent = task.parentId === undefined ? undefined : lookup.index.byId.get(task.parentId);
  const dependencyTasks = task.dependencies.map((orgId) => {
    const dependency = lookup.index.byId.get(orgId);
    return dependency ? nativeTaskRef(dependency) : { orgId };
  });
  return {
    ...(parent ? { parent: nativeTaskRef(parent) } : {}),
    children: lookup.childrenByParentId.get(task.id) ?? [],
    dependencyTasks,
    properties: taskPropertyDrawer(lookup.structureById.get(task.id)),
  };
}

function formatPropertiesLine(properties: Record<string, string>): string {
  return Object.entries(properties)
    .map(([key, value]) => `${key}=${value}`)
    .join(', ');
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

function withOrgTaskNodePromptHints(
  node: OrgTaskGraphNode,
  hints: ReadonlyMap<string, OrgTaskPromptHints>
): OrgTaskGraphNode {
  const hint = hints.get(node.id);
  return hint ? { ...node, ...hint } : node;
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

export function describeOrgTaskWaves(waves: readonly OrgTaskWave[]): string {
  return waves
    .map((wave) =>
      [
        `Wave ${wave.index}:`,
        ...wave.tasks.map((task) => `- ${task.id} ${task.state} ${task.title} (id:${task.orgId})`),
      ].join('\n')
    )
    .join('\n');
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

  const waves = computeOrgTaskGraphWaves(graph);
  if (waves.groups.length === 0) {
    lines.push('Waves: none');
  } else {
    lines.push('Waves:');
    for (const group of waves.groups) {
      lines.push(
        `- Wave ${group.wave} (startable ${group.startableLeafIds.length}/${group.leafIds.length}): ${group.leafIds.join(', ')}`
      );
    }
  }

  const warningLines: string[] = [];
  for (const edge of waves.unresolvedEdges) {
    warningLines.push(
      `- unresolved dependency: ${edge.fromPosition || edge.fromTaskId} (id:${edge.fromTaskId}) -> id:${edge.toTaskId}`
    );
  }
  for (const cycle of waves.cycles) {
    warningLines.push(
      `- dependency cycle: ${cycle.map((id) => `${byId.get(id)?.position ?? id} (id:${id})`).join(' -> ')} -> ${byId.get(cycle[0])?.position ?? cycle[0]} (id:${cycle[0]})`
    );
  }
  if (warningLines.length > 0) {
    lines.push('Warnings:');
    lines.push(...warningLines);
  }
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
  const manualStartHint =
    mutation.type === 'start' && result.applied
      ? 'Use openspec task next --start --change ' + change + ' --json to start tasks and receive the role contract and start guidance.'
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
  if (manualStartHint !== undefined) console.log(manualStartHint);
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

/**
 * Reject anything a batch could never resolve, before any store or task file is
 * read: only `id:<org-id>` selectors are accepted, so positions can never be
 * mistaken for stable identities.
 */
function assertStableOrgTaskBatchSelectors(
  action: OrgTaskBatchAction | string,
  selectors: readonly string[]
): void {
  if (
    action !== 'start' &&
    action !== 'done' &&
    action !== 'cancel' &&
    action !== 'abort'
  ) {
    throw new OrgTaskEditError(
      `Invalid batch action '${String(action)}': expected start, done, cancel, or abort.`,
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
      { fix: 'Read the stable IDs from `openspec task list --json` and re-run with --task id:<org-id>.' }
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
      const label = [item.position ?? item.orgId, item.title ?? ''].join(' ').trim();
      console.log(`- ${item.status} ${label} (id:${item.orgId})${item.reason ? `: ${item.reason}` : ''}`);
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
  taskId?: string | string[]
): Promise<void> {
  // A wave view without candidates is meaningless, and the error must land before
  // any context resolution, file read or state change.
  if (action === 'next' && options.waves && !options.runnable) {
    throw new Error('--waves requires --runnable: pass both flags to inspect execution waves.');
  }
  if (action === 'next' && options.start && options.runnable) {
    await taskMutateCommand({ type: 'start-runnable' }, options);
    return;
  }
  if (action === 'next' && options.start) {
    await taskMutateCommand({ type: 'start-next' }, options);
    return;
  }
  if (action === 'graph' && options.serve) {
    if (options.format !== undefined || options.output !== undefined || options.json) {
      throw new Error('--serve cannot be combined with --format, --output, or --json.');
    }
    const { graphCommand } = await import('./graph.js');
    await graphCommand({
      change: options.change,
      port: options.port,
      depth: options.depth,
      maxNodes: options.maxNodes,
      noOpen: options.noOpen,
      store: options.store,
      storePath: options.storePath,
    });
    return;
  }
  if (action === 'graph' || (action === 'next' && options.runnable)) {
    if (options.serve || options.port !== undefined || options.noOpen) {
      throw new Error('--serve, --port, and --no-open are only supported with task graph --serve.');
    }
    const format = options.format ?? 'text';
    if (!['text', 'mermaid', 'svg', 'html'].includes(format)) {
      throw new Error(`Invalid --format '${options.format}': expected text, mermaid, svg, or html.`);
    }
    if (options.output !== undefined && format !== 'svg' && format !== 'html') {
      throw new Error('--output is only supported with --format svg or html.');
    }
    if (options.depth !== undefined && !['mermaid', 'svg', 'html'].includes(format)) {
      throw new Error('--depth is only supported with --format mermaid, svg, or html.');
    }
    if (options.json && ['mermaid', 'svg', 'html'].includes(format)) {
      throw new Error(`Use either --json or --format ${format}, not both.`);
    }
    if (options.includeEvidenceBody && format !== 'html') {
      throw new Error('--include-evidence-body is only supported with --format html.');
    }
    const maxNodes = options.maxNodes === undefined ? ORG_TASK_GRAPH_SVG_DEFAULT_MAX_NODES : Number(options.maxNodes);
    if (!Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 5000) {
      throw new Error(`Invalid --max-nodes '${options.maxNodes}': expected an integer from 1 to 5000.`);
    }
    const mermaidDepth =
      options.depth !== undefined ? parseOrgTaskGraphMermaidDepth(options.depth) : undefined;
    const renderDepth = options.depth !== undefined && format !== 'text'
      ? parseOrgTaskGraphMermaidDepth(options.depth)
      : undefined;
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
    const docTasks = loaded.doc.tasks.map(({ task }) => task);
    const fullLookup = options.full
      ? buildOrgTaskFullLookup(docTasks, loaded.doc.tasks)
      : undefined;
    // `:ROLE:`/`:EFFORT:` live in the document, not the cached graph, so the
    // derived views join them back onto their nodes by stable ID.
    const promptHints = orgTaskPromptHintsByOrgId(docTasks);
    const decorateCandidate = <T extends { orgId: string }>(candidate: T): T => {
      const withHints = withOrgTaskPromptHints(candidate, promptHints);
      if (!fullLookup) return withHints;
      const task = fullLookup.index.byId.get(candidate.orgId);
      if (!task) return withHints;
      return {
        ...withHints,
        dependencies: task.dependencies.map(
          (id) => fullLookup.index.byId.get(id)?.position ?? `id:${id}`
        ),
        line: task.line,
        ...taskHierarchyAndProperties(task, fullLookup),
      };
    };
    const rawRunnable =
      action === 'next' && options.runnable ? selectRunnableOrgTasks(loaded.graph) : undefined;
    const runnable = rawRunnable
      ? {
          ...rawRunnable,
          startable: rawRunnable.startable.map(decorateCandidate),
          resumable: rawRunnable.resumable.map(decorateCandidate),
          blocked: rawRunnable.blocked.map(decorateCandidate),
        }
      : undefined;
    const waves =
      rawRunnable && options.waves
        ? groupOrgTaskWaves(rawRunnable).map((wave) => ({
            index: wave.index,
            tasks: wave.tasks.map(decorateCandidate),
          }))
        : undefined;
    if (action === 'graph' && (format === 'text' || options.json) && loaded.graph.nodes.length > maxNodes) {
      throw new Error(
        `Cannot render ${loaded.graph.nodes.length} visible nodes; the limit is ${maxNodes}. Refusing to truncate silently; use --depth to collapse descendants or raise --max-nodes.`
      );
    }
    if (format === 'mermaid') {
      const rendered = renderOrgTaskGraphMermaid(
        loaded.graph,
        {
          ...(mermaidDepth !== undefined ? { depth: mermaidDepth } : {}),
          maxNodes,
        }
      );
      console.log(rendered.source);
    } else if (format === 'svg' || format === 'html') {
      const svg = renderOrgTaskGraphSvg(loaded.graph, {
        ...(renderDepth !== undefined ? { depth: renderDepth } : {}),
        maxNodes,
        changeName: context.change,
      });
      const body = format === 'svg'
        ? svg.source
        : renderOrgTaskGraphHtml({
            graph: loaded.graph,
            layout: svg.layout,
            timeline: svg.timeline,
            document: loaded.doc,
            changeName: context.change,
            includeEvidenceBody: options.includeEvidenceBody,
          });
      const summary = `mode: ${svg.timeline.mode} · leaves: ${loaded.graph.summary.leafCount} · timestamps: ${svg.timeline.timestampedLeafCount} parsed, ${svg.timeline.unparsedTimestampCount} unparsed · waves: ${svg.timeline.waves} · nodes: ${svg.visibleNodeCount} · loop: ${(svg.timeline.loopPeriodMs / 1000).toFixed(1)}s`;
      if (options.output !== undefined) {
        const outputPath = path.resolve(options.output);
        await writeFileAtomically(outputPath, body);
        console.error(summary);
        console.error(`wrote ${outputPath} (${Buffer.byteLength(body, 'utf8')} bytes)`);
      } else {
        process.stdout.write(body);
        console.error(summary);
      }
    } else if (options.json) {
      const graphPayload = fullLookup
        ? {
            ...loaded.graph,
            nodes: loaded.graph.nodes.map((node) => {
              const withHints = withOrgTaskNodePromptHints(node, promptHints);
              const task = fullLookup.index.byId.get(node.id);
              return task
                ? {
                    ...withHints,
                    ...taskHierarchyAndProperties(task, fullLookup),
                  }
                : withHints;
            }),
          }
        : {
            taskModel: loaded.graph.taskModel,
            sourcePath: loaded.graph.sourcePath,
            sourceSha256: loaded.graph.sourceSha256,
            nodes: loaded.graph.nodes.map((node) => ({
              id: node.id,
              position: node.position,
              title: node.title,
              state: node.state,
              materializedState: node.materializedState,
              staleStates: node.staleStates,
              role: node.role,
              ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
              dependencies: node.dependencies,
              summary: node.summary,
            })),
            ownership: loaded.graph.ownership,
            edges: loaded.graph.edges,
            summary: loaded.graph.summary,
            diagnostics: loaded.graph.diagnostics,
          };
      const payload =
        action === 'graph'
          ? { graph: graphPayload }
          : { runnable, ...(waves ? { waves } : {}) };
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
          : describeOrgTaskRunnable(runnable as OrgTaskRunnableResult)
      );
      if (waves) console.log(describeOrgTaskWaves(waves));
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
    includeTasks: action !== 'next' || Boolean(options.full),
  });
  if (result.missing) throw new Error(`Missing Org tasks file: ${result.sourcePath}`);
  const rootOutput = options.json ? { root: toRootOutput(root) } : {};
  const graphWarnings = result.graph.warning ? { warnings: [result.graph.warning] } : {};
  const fullLookup = options.full
    ? buildOrgTaskFullLookup(
        result.tasks,
        parseOrgTasksDocument(await fs.readFile(result.sourcePath, 'utf-8'), result.sourcePath)
          .tasks
      )
    : undefined;

  const formatListOrCurrentTask = (task: OrgTask) =>
    fullLookup
      ? {
          ...taskSummary(task),
          ...taskDispatchDeclaration(task),
          dependencies: task.dependencies.map(
            (id) => fullLookup.index.byId.get(id)?.position ?? `id:${id}`
          ),
          line: task.line,
          ...taskHierarchyAndProperties(task, fullLookup),
        }
      : taskSummary(task);

  if (action === 'list') {
    const tasks = result.tasks.map(formatListOrCurrentTask);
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
    } else {
      for (const task of tasks) {
        if ('properties' in task) {
          console.log(`${task.id} ${task.state} ${task.title} (id:${task.orgId})`);
          console.log(`  Properties: ${formatPropertiesLine(task.properties)}`);
        } else {
          console.log(`${task.id} ${task.state} ${task.title}`);
        }
      }
      if ('progress' in result && result.progress) {
        const parentNote = result.parentCount ? ` (${result.parentCount} parents)` : '';
        console.log(`${result.progress.verifiedDoneCount} verified DONE; ${result.progress.cancelledCount} cancelled; ${result.progress.abortedCount ?? 0} aborted; ${result.progress.closedCount}/${result.total} leaves closed${parentNote}.`);
      }
    }
    return;
  }
  if (action === 'current') {
    const parentIds = new Set(
      result.tasks.flatMap((task) => (task.parentId === undefined ? [] : [task.parentId]))
    );
    const tasks = result.tasks
      .filter((task) => !parentIds.has(task.id) && task.state === 'DOING')
      .map(formatListOrCurrentTask);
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
    } else {
      for (const task of tasks) {
        console.log(`${task.id} ${task.state} ${task.title} (id:${task.orgId})`);
        if ('properties' in task) {
          console.log(`  Properties: ${formatPropertiesLine(task.properties)}`);
        }
      }
    }
    return;
  }
  if (action === 'next') {
    const nextPayload = (() => {
      if (!fullLookup || (result.next.state !== 'ready' && result.next.state !== 'blocked')) {
        return result.next;
      }
      const found =
        result.next.orgId === undefined ? undefined : fullLookup.index.byId.get(result.next.orgId);
      if (!found) return result.next;
      return {
        ...result.next,
        title: found.title,
        ...taskDispatchDeclaration(found),
        dependencies: found.dependencies.map(
          (id) => fullLookup.index.byId.get(id)?.position ?? `id:${id}`
        ),
        line: found.line,
        ...taskHierarchyAndProperties(found, fullLookup),
      };
    })();
    if (options.json) {
      console.log(JSON.stringify({ change, next: nextPayload, ...graphWarnings, ...rootOutput }, null, 2));
    } else {
      console.log(describeOrgTaskNext(result.next));
      if ('properties' in nextPayload) {
        console.log(`Properties: ${formatPropertiesLine(nextPayload.properties)}`);
      }
    }
    return;
  }

  const index = fullLookup?.index ?? indexOrgTasks(result.tasks);
  const selectors = Array.isArray(taskId)
    ? taskId
    : taskId !== undefined
      ? [taskId]
      : [];
  if (selectors.length === 0) {
    throw new Error(`Task selector is required in ${result.sourcePath}`);
  }
  const missingSelectors: string[] = [];
  const foundTasks: OrgTask[] = [];
  for (const selector of selectors) {
    const match = index.resolve(selector);
    if (!match) missingSelectors.push(selector);
    else foundTasks.push(match);
  }
  if (missingSelectors.length === 1) {
    throw new Error(`Task '${missingSelectors[0]}' not found in ${result.sourcePath}`);
  }
  if (missingSelectors.length > 1) {
    throw new Error(
      `Tasks ${missingSelectors.map((selector) => `'${selector}'`).join(', ')} not found in ${result.sourcePath}`
    );
  }

  const shownTasks = foundTasks.map((found) => ({
    ...taskSummary(found),
    ...(fullLookup ? taskDispatchDeclaration(found) : {}),
    dependencies: found.dependencies.map((id) => index.byId.get(id)?.position ?? `id:${id}`),
    ...(fullLookup ? taskHierarchyAndProperties(found, fullLookup) : {}),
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
    console.log(`${task.id} ${task.state} ${task.title}`);
    console.log(`Source: ${task.sourcePath}:${task.line}`);
    if (task.orgId !== undefined) console.log(`Org ID: ${task.orgId}`);
    if ('parent' in task && task.parent) console.log(`Parent: ${task.parent.position}`);
    if ('children' in task && task.children?.length) {
      console.log(`Children: ${task.children.map(({ position }) => position).join(', ')}`);
    }
    console.log(`Dependencies: ${task.dependencies.join(', ') || 'none'}`);
    if ('properties' in task && task.properties) {
      console.log(`Properties: ${formatPropertiesLine(task.properties)}`);
    }
    if (task.description !== undefined) console.log(`\nDescription\n${task.description}`);
    if (task.criteria !== undefined) console.log(`\nAcceptance Criteria\n${task.criteria}`);
    if (task.evidence !== undefined) {
      console.log('\nEvidence');
      process.stdout.write(task.evidence);
      if (!/[\r\n]$/.test(task.evidence)) process.stdout.write('\n');
    }
    for (const section of task.custom ?? []) console.log(`\n${section.title}\n${section.content}`);
  }
}
