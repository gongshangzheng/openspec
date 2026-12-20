import {
  TASK_GRAPH_HTML_DATA_PLACEHOLDER,
  TASK_GRAPH_HTML_TEMPLATE,
  TASK_GRAPH_HTML_TITLE_PLACEHOLDER,
} from './templates/task-graph-html.js';
import type { OrgTaskGraph, OrgTaskGraphNode } from './org-task-graph.js';
import type { OrgTaskGraphLayout } from './org-task-graph-layout.js';
import type { OrgTaskGraphTimeline } from './org-task-graph-svg-timeline.js';
import type { OrgTaskGraphWaveConflict } from './org-task-graph-waves.js';
import { parseOrgTaskEvidenceRecords } from './org-task-evidence.js';
import { renderOrgTaskText } from './org-task-text-render.js';
import type { OrgTasksDocument } from './parsers/org-tasks.js';

export interface RenderOrgTaskGraphHtmlOptions {
  graph: OrgTaskGraph;
  layout: OrgTaskGraphLayout;
  timeline: OrgTaskGraphTimeline;
  document: OrgTasksDocument;
  changeName?: string;
  includeEvidenceBody?: boolean;
  template?: string;
  maxNodes?: number;
}

export interface OrgTaskGraphHtmlWaveMeta {
  wave: number;
  totalLeaves: number;
  visibleLeaves: number;
  hiddenLeaves: number;
  startableLeaves: number;
  visibleStartable: number;
  visibleLeafIds: string[];
}

export interface OrgTaskGraphHtmlBlockedBy {
  dependencyId: string;
  dependencyPosition?: string;
  dependencyTitle?: string;
  dependencyState?: string;
  sourceTaskId: string;
  sourcePosition?: string;
  inherited: boolean;
  reason: string;
}

export interface OrgTaskGraphHtmlWarnings {
  unresolvedEdges: Array<{
    fromTaskId: string;
    toTaskId: string;
    fromPosition: string;
  }>;
  cycles: Array<{
    taskIds: string[];
    positions: string[];
  }>;
  multipleParents: Array<{
    taskId: string;
    positions: string[];
    parentIds: string[];
    message: string;
  }>;
  orphans: Array<{
    taskId: string;
    position?: string;
    parentId?: string;
    message: string;
  }>;
  hiddenLeaves: number;
  hiddenNodes: number;
  omittedDependencies: number;
  depth: number | null;
  maxNodes?: number;
}

export interface OrgTaskGraphHtmlData {
  template: string;
  change: string;
  mode: OrgTaskGraphTimeline['mode'];
  waves: number;
  loopPeriodMs: number;
  durationMs: number;
  stats: {
    leaves: number;
    doneLeaves: number;
    timestampedLeaves: number;
    unparsedTimestamps: number;
    nodes: number;
    startableLeaves: number;
    hiddenNodes: number;
    hiddenLeaves: number;
    omittedDependencies: number;
    unresolvedDependencies: number;
    cycleLeaves: number;
    conflictPairs: number;
    treeEdges: number;
    diagnostics: number;
  };
  changes: [];
  nodes: Array<Record<string, unknown>>;
  edges: Array<{ fromTaskId: string; toTaskId: string; kind: 'depends_on' }>;
  treeEdges: Array<{ parentId: string; childId: string; kind: 'parent_child' }>;
  waveMeta: OrgTaskGraphHtmlWaveMeta[];
  warnings: OrgTaskGraphHtmlWarnings;
  steps: OrgTaskGraphTimeline['steps'];
  serve: null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeJsonForHtml(value: string): string {
  return value
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

function assertPlaceholders(template: string): void {
  for (const placeholder of [TASK_GRAPH_HTML_TITLE_PLACEHOLDER, TASK_GRAPH_HTML_DATA_PLACEHOLDER]) {
    const first = template.indexOf(placeholder);
    if (first === -1 || template.indexOf(placeholder, first + placeholder.length) !== -1) {
      throw new Error(`HTML template must contain ${placeholder} exactly once.`);
    }
  }
}

function buildBlockedBy(
  node: OrgTaskGraphNode,
  byId: ReadonlyMap<string, OrgTaskGraphNode>
): OrgTaskGraphHtmlBlockedBy[] {
  return node.entry.blockedBy.map((blocker) => {
    const dependency = byId.get(blocker.dependencyId);
    const source = byId.get(blocker.sourceTaskId);
    return {
      dependencyId: blocker.dependencyId,
      ...(dependency
        ? {
            dependencyPosition: dependency.position,
            dependencyTitle: dependency.title,
            dependencyState: dependency.materializedState,
          }
        : {}),
      sourceTaskId: blocker.sourceTaskId,
      ...(source ? { sourcePosition: source.position } : {}),
      inherited: blocker.inherited,
      reason: blocker.reason,
    };
  });
}

function buildData(options: RenderOrgTaskGraphHtmlOptions): OrgTaskGraphHtmlData {
  const { graph, layout, timeline, document } = options;
  const sourceTasks = new Map(document.tasks.map(({ task }) => [task.id, task]));
  const graphNodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const layoutNodes = layout.nodes;
  const dependents = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!edge.resolved) continue;
    const list = dependents.get(edge.toTaskId) ?? [];
    list.push(edge.fromTaskId);
    dependents.set(edge.toTaskId, list);
  }
  const visibleLeafIds = new Set(
    layoutNodes.filter((node) => node.role === 'leaf').map((node) => node.id)
  );
  const waveNodes = new Set(layout.waves.nodes.map((node) => node.taskId));

  const nodes = layoutNodes.map((positioned) => {
    const node = graphNodes.get(positioned.id);
    const task = sourceTasks.get(positioned.id);
    if (!node || !task) {
      throw new Error(`HTML graph data is missing source details for task '${positioned.id}'.`);
    }
    const records = parseOrgTaskEvidenceRecords(task.evidence, null);
    const waveNode = layout.waves.byTaskId.get(node.id);
    const conflicts: OrgTaskGraphWaveConflict[] = [...(waveNode?.conflicts ?? [])];
    const serialized: Record<string, unknown> = {
      id: node.id,
      position: node.position,
      title: node.title,
      descriptionBlocks: renderOrgTaskText(task.description),
      criteriaBlocks: renderOrgTaskText(task.criteria),
      state: node.materializedState,
      depth: node.depth,
      level: positioned.level,
      wave: positioned.wave,
      treeDepth: positioned.treeDepth,
      treeOrder: positioned.treeOrder,
      collapsed: positioned.collapsed,
      hiddenDescendantCount: positioned.hiddenDescendantCount,
      parentId: positioned.parentId ?? node.parentId ?? null,
      childIds: [...positioned.childIds],
      role: node.role,
      dependencies: [...node.dependencies],
      dependents: [...(dependents.get(node.id) ?? [])],
      files: [...(node.files ?? [])],
      resources: [...(node.resources ?? [])],
      driver: node.driver ?? '',
      roleHint: task.role ?? '',
      effort: task.effort ?? '',
      entryReady: node.entry.ready,
      closed: node.delivery.closed,
      startable: waveNode?.startable ?? false,
      cycle: waveNode?.cycle ?? false,
      conflicts,
      blockedBy: buildBlockedBy(node, graphNodes),
      waveDependencies: [...(waveNode?.dependencyIds ?? [])],
      incompleteDependencies: [...(waveNode?.incompleteDependencyIds ?? [])],
      evidenceSummaries: records.map((record) => ({
        result: record.result,
        recordedAt: record.recordedAt ?? '',
        summary: record.summary,
      })),
    };
    if (options.includeEvidenceBody && records.length > 0) {
      serialized.evidenceBlocks = renderOrgTaskText(task.evidence ?? '');
    }
    return serialized;
  });

  const waveMeta: OrgTaskGraphHtmlWaveMeta[] = layout.waves.groups.map((group) => {
    const visibleLeafIdsInWave = group.leafIds.filter((id) => visibleLeafIds.has(id));
    const visibleStartable = group.startableLeafIds.filter((id) => visibleLeafIds.has(id)).length;
    return {
      wave: group.wave,
      totalLeaves: group.leafIds.length,
      visibleLeaves: visibleLeafIdsInWave.length,
      hiddenLeaves: group.leafIds.length - visibleLeafIdsInWave.length,
      startableLeaves: group.startableLeafIds.length,
      visibleStartable,
      visibleLeafIds: visibleLeafIdsInWave,
    };
  });
  const hiddenLeaves = waveMeta.reduce((total, item) => total + item.hiddenLeaves, 0);
  const hiddenNodes = layout.hiddenTaskIds.length;
  const cycleGroups = layout.waves.cycles.map((taskIds) => ({
    taskIds,
    positions: taskIds.map((taskId) => graphNodes.get(taskId)?.position ?? taskId),
  }));
  const multipleParents = layout.diagnostics
    .filter((item): item is Extract<typeof item, { code: 'multiple_parents' }> => item.code === 'multiple_parents')
    .map((item) => ({
      taskId: item.taskId,
      positions: item.parentIds.map((parentId) => graphNodes.get(parentId)?.position ?? parentId),
      parentIds: [...item.parentIds],
      message: item.message,
    }));
  const orphans = layout.diagnostics
    .filter((item): item is Extract<typeof item, { code: 'orphan_node' }> => item.code === 'orphan_node')
    .map((item) => ({
      taskId: item.taskId,
      ...(graphNodes.get(item.taskId)?.position !== undefined
        ? { position: graphNodes.get(item.taskId)!.position }
        : {}),
      ...(item.parentId !== undefined ? { parentId: item.parentId } : {}),
      message: item.message,
    }));
  const conflictPairs = layout.waves.nodes.reduce((total, item) => total + item.conflicts.length, 0) / 2;
  const visibleTreeEdges = layout.treeEdges.filter((edge) => edge.visible);

  return {
    template: 'task-graph-html-v2',
    change: options.changeName ?? '',
    mode: timeline.mode,
    waves: timeline.waves,
    loopPeriodMs: timeline.loopPeriodMs,
    durationMs: timeline.durationMs,
    stats: {
      leaves: graph.summary.leafCount,
      doneLeaves: graph.summary.deliveredLeafCount,
      timestampedLeaves: timeline.timestampedLeafCount,
      unparsedTimestamps: timeline.unparsedTimestampCount,
      nodes: nodes.length,
      startableLeaves: layout.waves.nodes.filter((node) => node.startable && waveNodes.has(node.taskId)).length,
      hiddenNodes,
      hiddenLeaves,
      omittedDependencies: layout.omittedDependencyCount,
      unresolvedDependencies: layout.unresolvedDependencyCount,
      cycleLeaves: layout.waves.cycleLeafIds.length,
      conflictPairs,
      treeEdges: visibleTreeEdges.length,
      diagnostics: layout.diagnostics.length,
    },
    changes: [],
    nodes,
    edges: layout.edges
      .filter((edge) => edge.visible)
      .map(({ fromTaskId, toTaskId }) => ({ fromTaskId, toTaskId, kind: 'depends_on' as const })),
    treeEdges: visibleTreeEdges.map(({ parentId, childId }) => ({
      parentId,
      childId,
      kind: 'parent_child' as const,
    })),
    waveMeta,
    warnings: {
      unresolvedEdges: layout.waves.unresolvedEdges.map((edge) => ({
        fromTaskId: edge.fromTaskId,
        toTaskId: edge.toTaskId,
        fromPosition: edge.fromPosition,
      })),
      cycles: cycleGroups,
      multipleParents,
      orphans,
      hiddenLeaves,
      hiddenNodes,
      omittedDependencies: layout.omittedDependencyCount,
      depth: layout.depth,
      ...(options.maxNodes !== undefined ? { maxNodes: options.maxNodes } : {}),
    },
    steps: timeline.steps.map((step) => ({ atMs: step.atMs, nodeIds: [...step.nodeIds] })),
    serve: null,
  };
}

/** Fill the fixed HTML template with deterministic, escaped graph data. */
export function renderOrgTaskGraphHtml(options: RenderOrgTaskGraphHtmlOptions): string {
  const template = options.template ?? TASK_GRAPH_HTML_TEMPLATE;
  assertPlaceholders(template);
  const data = buildData(options);
  const title = escapeHtml(options.changeName ?? 'OpenSpec task graph');
  const json = escapeJsonForHtml(JSON.stringify(data));
  // One pass over the original template: replacing in sequence would match a
  // placeholder embedded in the title, and function replacers keep `$&`/`$'`
  // in user text literal.
  const placeholderPattern = new RegExp(
    `${TASK_GRAPH_HTML_TITLE_PLACEHOLDER}|${TASK_GRAPH_HTML_DATA_PLACEHOLDER}`,
    'gu'
  );
  return template.replace(placeholderPattern, (placeholder) =>
    placeholder === TASK_GRAPH_HTML_TITLE_PLACEHOLDER ? title : json
  );
}
