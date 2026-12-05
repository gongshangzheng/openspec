import {
  TASK_GRAPH_HTML_DATA_PLACEHOLDER,
  TASK_GRAPH_HTML_TEMPLATE,
  TASK_GRAPH_HTML_TITLE_PLACEHOLDER,
} from './templates/task-graph-html.js';
import type { OrgTaskGraph } from './org-task-graph.js';
import type { OrgTaskGraphLayout } from './org-task-graph-layout.js';
import type { OrgTaskGraphTimeline } from './org-task-graph-svg-timeline.js';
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
  };
  changes: [];
  nodes: Array<Record<string, unknown>>;
  edges: Array<{ fromTaskId: string; toTaskId: string }>;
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

  const nodes = layoutNodes.map((positioned) => {
    const node = graphNodes.get(positioned.id);
    const task = sourceTasks.get(positioned.id);
    if (!node || !task) {
      throw new Error(`HTML graph data is missing source details for task '${positioned.id}'.`);
    }
    const records = parseOrgTaskEvidenceRecords(task.evidence, null);
    const serialized: Record<string, unknown> = {
      id: node.id,
      position: node.position,
      title: node.title,
      descriptionBlocks: renderOrgTaskText(task.description),
      criteriaBlocks: renderOrgTaskText(task.criteria),
      state: node.materializedState,
      depth: node.depth,
      parentId: node.parentId ?? null,
      childIds: [...node.childIds],
      role: node.role,
      dependencies: [...node.dependencies],
      dependents: [...(dependents.get(node.id) ?? [])],
      files: [...(node.files ?? [])],
      resources: [...(node.resources ?? [])],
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

  return {
    template: 'task-graph-html-v1',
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
    },
    changes: [],
    nodes,
    edges: layout.edges.filter((edge) => edge.visible).map(({ fromTaskId, toTaskId }) => ({ fromTaskId, toTaskId })),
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
  const output = template
    .replace(TASK_GRAPH_HTML_TITLE_PLACEHOLDER, title)
    .replace(TASK_GRAPH_HTML_DATA_PLACEHOLDER, json);
  if (output.includes(TASK_GRAPH_HTML_TITLE_PLACEHOLDER) || output.includes(TASK_GRAPH_HTML_DATA_PLACEHOLDER)) {
    throw new Error('HTML template placeholders remain after rendering.');
  }
  return output;
}
