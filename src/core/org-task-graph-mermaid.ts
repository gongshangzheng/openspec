import type { OrgTaskGraph, OrgTaskGraphNode } from './org-task-graph.js';
import { computeOrgTaskGraphLayout } from './org-task-graph-layout.js';

/**
 * Fixed Mermaid template. Trees are plain parent -> child edges between task nodes;
 * dependency edges are a separate thick arrow from prerequisite to dependent.
 */
const TEMPLATE_HEADER = [
  '%% OpenSpec Org task tree and dependency graph. Read-only projection of tasks.org.',
  '%% Every task and subtask is a node; --> is parent to child, ==> is prerequisite to dependent (DEPENDS_ON).',
  'flowchart TD',
];

const LEGEND_HEADER = [
  '  subgraph legend["Legend"]',
  '    direction LR',
  '    legend_todo["TODO · startable"]:::stateTodo',
  '    legend_doing["DOING · in progress"]:::stateDoing',
  '    legend_verify["VERIFY · awaiting acceptance"]:::stateVerify',
  '    legend_waiting["WAITING · parent blocked by ABORTED subtree"]:::stateWaiting',
  '    legend_done["DONE · delivered"]:::stateDone',
  '    legend_cancelled["CANCELLED"]:::stateCancelled',
  '    legend_aborted["ABORTED · failed leaf"]:::stateAborted',
  '    legend_tree["--> parent → child"]:::legendNode',
  '    legend_dependency["==> prerequisite → dependent (DEPENDS_ON)"]:::legendNode',
  '    legend_hidden["collapsed parent node · hidden descendants"]:::legendNode',
  '    legend_diagnostics["Diagnostics"]:::legendNode',
  '    legend_edge["explicit dependency"]:::legendNode',
];

const LEGEND_TAIL = ['  end'];

const CLASS_DEFS = [
  '  classDef stateTodo fill:#fff4d6,stroke:#8a6d3b,color:#3a2f0b;',
  '  classDef stateDoing fill:#cfe8ff,stroke:#1a5fb4,color:#0b2540;',
  '  classDef stateVerify fill:#dff1ff,stroke:#0969da,color:#04203a,stroke-dasharray: 4 2;',
  '  classDef stateWaiting fill:#ffe6c7,stroke:#b35c00,color:#3d1f00;',
  '  classDef stateDone fill:#d8f5d0,stroke:#2e7d32,color:#10320f;',
  '  classDef stateCancelled fill:#ececec,stroke:#7a7a7a,color:#3d3d3d,stroke-dasharray: 4 2;',
  '  classDef stateAborted fill:#ffd6d6,stroke:#b00020,color:#3d0008;',
  '  classDef legendNode fill:#ffffff,stroke:#9e9e9e,color:#424242;',
];

const STATE_CLASS: Record<OrgTaskGraphNode['state'], string> = {
  TODO: 'stateTodo',
  DOING: 'stateDoing',
  VERIFY: 'stateVerify',
  WAITING: 'stateWaiting',
  DONE: 'stateDone',
  CANCELLED: 'stateCancelled',
  ABORTED: 'stateAborted',
};

export interface RenderOrgTaskGraphMermaidOptions {
  /** Number of task levels to expand, counting the top level as 1. Omit for full expansion. */
  depth?: number;
  /** Maximum visible nodes; exceeding it throws instead of truncating. */
  maxNodes?: number;
}

export interface OrgTaskGraphMermaidResult {
  source: string;
  /** `null` means the whole graph is expanded. */
  depth: number | null;
  visibleTaskIds: string[];
  hiddenTaskCount: number;
  omittedDependencyCount: number;
  unresolvedDependencyCount: number;
}

/**
 * Parses the `--depth` argument: a positive integer counting the top level as 1.
 */
export function parseOrgTaskGraphMermaidDepth(value: string): number {
  const trimmed = value.trim();
  if (!/^[1-9]\d*$/u.test(trimmed)) {
    throw new Error(`Invalid --depth '${value}': expected a positive integer.`);
  }
  return Number(trimmed);
}

/**
 * Escapes a task title for a quoted Mermaid label. Mermaid expands entity codes inside
 * quoted labels, so user text is mapped to entities and evidence bodies are never inserted.
 */
function escapeMermaidLabel(value: string): string {
  return value
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/&/gu, '&amp;')
    .replace(/#/gu, '#35;')
    .replace(/"/gu, '#quot;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;');
}

function summaryProgress(node: OrgTaskGraphNode): string {
  return `${node.summary.closedLeafCount}/${node.summary.leafCount} leaves closed`;
}

function stateLabel(node: OrgTaskGraphNode): string {
  return node.staleStates
    ? `${node.materializedState} · stale_states (heading ${node.state})`
    : node.materializedState;
}

function taskLabel(node: OrgTaskGraphNode, wave: number, hidden = 0): string {
  const parts = [
    node.position,
    stateLabel(node),
    escapeMermaidLabel(node.title),
    `W${wave}`,
  ];
  if (node.role === 'parent') {
    parts.push(`id:${escapeMermaidLabel(node.id)}`);
    parts.push(summaryProgress(node));
  }
  if (hidden > 0) {
    parts.push(hidden === 1 ? '1 hidden task' : `${hidden} hidden tasks`);
  }
  return parts.join(' · ');
}

/**
 * Renders an `OrgTaskGraph` as Mermaid flowchart source using the fixed template.
 *
 * Every visible task or subtask is one node. Parent to child ownership is drawn as
 * `-->` edges, and explicit dependency edges are drawn from prerequisite to dependent
 * as `==>` arrows. At the `depth` boundary a parent stays a node and labels how many
 * descendants are hidden; edges touching hidden descendants are dropped and counted.
 */
export function renderOrgTaskGraphMermaid(
  graph: OrgTaskGraph,
  options: RenderOrgTaskGraphMermaidOptions = {}
): OrgTaskGraphMermaidResult {
  if (
    options.depth !== undefined &&
    (!Number.isInteger(options.depth) || options.depth < 1)
  ) {
    throw new Error(
      `Invalid depth '${String(options.depth)}': expected a positive integer.`
    );
  }

  const layout = computeOrgTaskGraphLayout({ ...graph, edges: graph.edges.filter((edge) => edge.kind === 'depends_on') }, options);
  const graphById = new Map(graph.nodes.map((node) => [node.id, node]));
  if (options.maxNodes !== undefined) {
    if (!Number.isInteger(options.maxNodes) || options.maxNodes < 1) {
      throw new Error(`Invalid maxNodes ${String(options.maxNodes)}: expected a positive integer.`);
    }
    if (layout.nodes.length > options.maxNodes) {
      throw new Error(
        `Cannot render ${layout.nodes.length} visible nodes; the limit is ${options.maxNodes}. Refusing to truncate silently; use --depth to collapse descendants or raise --max-nodes.`
      );
    }
  }
  const identifiers = new Map<string, string>();
  for (const node of layout.nodes) {
    identifiers.set(node.id, `node_${identifiers.size}`);
  }

  const lines: string[] = [...TEMPLATE_HEADER];
  for (const node of layout.nodes) {
    const source = graphById.get(node.id);
    const id = identifiers.get(node.id);
    if (!source || id === undefined) continue;
    const hidden = node.collapsed ? node.hiddenDescendantCount : 0;
    lines.push(`  ${id}["${taskLabel(source, node.wave, hidden)}"]:::${STATE_CLASS[source.materializedState]}`);
  }

  const treeLines: string[] = [];
  for (const edge of layout.treeEdges) {
    if (!edge.visible) continue;
    const parent = identifiers.get(edge.parentId);
    const child = identifiers.get(edge.childId);
    if (parent === undefined || child === undefined) continue;
    treeLines.push(`  ${parent} --> ${child}`);
  }

  const dependencyLines: string[] = [];
  for (const edge of layout.edges) {
    if (!edge.resolved || !edge.visible) continue;
    const prerequisite = identifiers.get(edge.toTaskId);
    const dependent = identifiers.get(edge.fromTaskId);
    if (prerequisite === undefined || dependent === undefined) continue;
    dependencyLines.push(`  ${prerequisite} ==> ${dependent}`);
  }

  for (const edge of graph.edges.filter((item) => item.kind === 'revisits' && item.resolved)) {
    const source = identifiers.get(edge.fromTaskId);
    const target = identifiers.get(edge.toTaskId);
    if (source !== undefined && target !== undefined) dependencyLines.push(`  ${source} -.-> ${target}`);
  }

  if (treeLines.length > 0 || dependencyLines.length > 0) {
    lines.push('');
    lines.push(...treeLines);
    if (treeLines.length > 0 && dependencyLines.length > 0) lines.push('  %% dependency edges');
    lines.push(...dependencyLines);
  }

  const depthLabel = options.depth === undefined ? 'all' : String(options.depth);
  const details =
    `Depth: ${depthLabel} · hidden tasks: ${layout.hiddenTaskIds.length}` +
    ` · omitted dependencies: ${layout.omittedDependencyCount}` +
    ` · unresolved dependencies: ${layout.unresolvedDependencyCount}` +
    ` · tree edges: ${layout.treeEdges.filter((edge) => edge.visible).length}` +
    ` · diagnostics: ${layout.diagnostics.length}`;

  lines.push('');
  lines.push(...LEGEND_HEADER);
  lines.push(`    legend_details["${escapeMermaidLabel(details)}"]:::legendNode`);
  const waveSummary = layout.waves.groups
    .map((group) => `${group.wave}: ${group.leafIds.map((id) => graphById.get(id)?.position ?? id).join(', ')}`)
    .join('; ');
  lines.push(`    legend_waves["${escapeMermaidLabel(`Waves: ${waveSummary || 'none'}`)}"]:::legendNode`);
  const diagnosticsText = layout.diagnostics.length === 0
    ? 'Diagnostics: none'
    : `Diagnostics: ${layout.diagnostics.map((item) => `[${item.code}] ${item.message}`).join(' ; ')}`;
  lines.push(`    legend_diagnostics["${escapeMermaidLabel(diagnosticsText)}"]:::legendNode`);
  lines.push(...LEGEND_TAIL);
  lines.push('');
  lines.push(...CLASS_DEFS);

  return {
    source: lines.join('\n'),
    depth: layout.depth,
    visibleTaskIds: layout.nodes.map((node) => node.id),
    hiddenTaskCount: layout.hiddenTaskIds.length,
    omittedDependencyCount: layout.omittedDependencyCount,
    unresolvedDependencyCount: layout.unresolvedDependencyCount,
  };
}
