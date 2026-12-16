import type { OrgTaskGraph, OrgTaskGraphNode } from './org-task-graph.js';
import { computeOrgTaskGraphLayout } from './org-task-graph-layout.js';

/**
 * Fixed Mermaid template. Only the node, subgraph, and edge lines vary; the header,
 * legend, and state styles are constants so output diffs stay reviewable.
 */
const TEMPLATE_HEADER = [
  '%% OpenSpec Org task graph. Read-only projection of tasks.org.',
  '%% Ownership is containment (nested subgraphs); arrows are explicit DEPENDS_ON edges only.',
  'flowchart TD',
];

const LEGEND_HEADER = [
  '  subgraph legend["Legend"]',
  '    direction LR',
  '    legend_todo["TODO · startable"]:::stateTodo',
  '    legend_doing["DOING · in progress"]:::stateDoing',
  '    legend_waiting["WAITING · parent blocked by ABORTED subtree"]:::stateWaiting',
  '    legend_done["DONE · delivered"]:::stateDone',
  '    legend_cancelled["CANCELLED"]:::stateCancelled',
  '    legend_aborted["ABORTED · failed leaf"]:::stateAborted',
  '    legend_summary["Summary box · collapsed descendants"]:::summaryBox',
  '    legend_edge["--> explicit DEPENDS_ON"]:::legendNode',
];

const LEGEND_TAIL = ['  end'];

const CLASS_DEFS = [
  '  classDef stateTodo fill:#fff4d6,stroke:#8a6d3b,color:#3a2f0b;',
  '  classDef stateDoing fill:#cfe8ff,stroke:#1a5fb4,color:#0b2540;',
  '  classDef stateWaiting fill:#ffe6c7,stroke:#b35c00,color:#3d1f00;',
  '  classDef stateDone fill:#d8f5d0,stroke:#2e7d32,color:#10320f;',
  '  classDef stateCancelled fill:#ececec,stroke:#7a7a7a,color:#3d3d3d,stroke-dasharray: 4 2;',
  '  classDef stateAborted fill:#ffd6d6,stroke:#b00020,color:#3d0008;',
  '  classDef summaryBox fill:#ede7ff,stroke:#4a3f8f,color:#221d47,stroke-dasharray: 4 2;',
  '  classDef legendNode fill:#ffffff,stroke:#9e9e9e,color:#424242;',
];

const STATE_CLASS: Record<OrgTaskGraphNode['state'], string> = {
  TODO: 'stateTodo',
  DOING: 'stateDoing',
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

function parentLabel(node: OrgTaskGraphNode, wave: number): string {
  return `${node.position} · ${stateLabel(node)} · ${escapeMermaidLabel(node.title)} · W${wave} · id:${escapeMermaidLabel(node.id)} · ${summaryProgress(node)}`;
}

function summaryLabel(node: OrgTaskGraphNode, hidden: number, wave: number): string {
  const hiddenSuffix = hidden === 1 ? '1 hidden task' : `${hidden} hidden tasks`;
  return `${parentLabel(node, wave)} · ${hiddenSuffix}`;
}

function leafLabel(node: OrgTaskGraphNode, wave: number): string {
  return `${node.position} · ${stateLabel(node)} · ${escapeMermaidLabel(node.title)} · W${wave}`;
}

/**
 * Renders an `OrgTaskGraph` as Mermaid flowchart source using the fixed template.
 *
 * Parents become nested subgraphs whose titles carry the stable ID and subtree progress;
 * leaves become restyleable nodes. At the `depth` boundary a parent collapses into a
 * summary box, and dependency edges touching hidden descendants are dropped (and counted)
 * instead of being reattached to that summary box.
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
      `Invalid depth ${String(options.depth)}: expected a positive integer.`
    );
  }

  const layout = computeOrgTaskGraphLayout(graph, options);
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
  const visibleDepth = options.depth ?? Number.POSITIVE_INFINITY;
  const layoutNodes = new Map(layout.nodes.map((node) => [node.id, node]));
  const identifiers = new Map<string, string>();
  const graphOrder = new Map(graph.nodes.map((node, index) => [node.id, index]));
  const parentWaves = new Map<string, number>();
  const waveOf = (node: OrgTaskGraphNode): number => {
    if (node.role === 'leaf') return layout.waves.byTaskId.get(node.id)?.wave ?? 0;
    const cached = parentWaves.get(node.id);
    if (cached !== undefined) return cached;
    const waves = node.descendantLeafIds
      .map((leafId) => layout.waves.byTaskId.get(leafId)?.wave)
      .filter((wave): wave is number => wave !== undefined);
    const wave = waves.length > 0 ? Math.min(...waves) : 0;
    parentWaves.set(node.id, wave);
    return wave;
  };

  for (const node of layout.nodes) {
    const prefix = node.role === 'leaf' ? 'node' : node.collapsed ? 'summary' : 'frame';
    identifiers.set(node.id, `${prefix}_${identifiers.size}`);
  }

  const lines: string[] = [...TEMPLATE_HEADER];
  const renderNode = (node: OrgTaskGraphNode, indent: string): void => {
    const id = identifiers.get(node.id);
    if (id === undefined) return;
    const wave = waveOf(node);
    if (node.role === 'leaf') {
      lines.push(`${indent}${id}["${leafLabel(node, wave)}"]:::${STATE_CLASS[node.materializedState]}`);
      return;
    }
    if (layoutNodes.get(node.id)?.collapsed) {
      lines.push(`${indent}${id}["${summaryLabel(node, layoutNodes.get(node.id)!.hiddenDescendantCount, wave)}"]:::summaryBox`);
      return;
    }
    lines.push(`${indent}subgraph ${id}["${parentLabel(node, wave)}"]`);
    lines.push(`${indent}  direction TB`);
    const childNodes = (layoutNodes.get(node.id)?.childIds ?? [])
      .map((childId) => graphById.get(childId))
      .filter((child): child is OrgTaskGraphNode => child !== undefined)
      .sort((left, right) => waveOf(left) - waveOf(right) || (graphOrder.get(left.id) ?? 0) - (graphOrder.get(right.id) ?? 0));
    for (const child of childNodes) {
      renderNode(child, `${indent}  `);
    }
    lines.push(`${indent}end`);
  };

  const roots = graph.nodes
    .filter((node) => node.parentId === undefined)
    .sort((left, right) => waveOf(left) - waveOf(right) || (graphOrder.get(left.id) ?? 0) - (graphOrder.get(right.id) ?? 0));
  for (const node of roots) {
    renderNode(node, '  ');
  }

  const edgeLines: string[] = [];
  for (const edge of layout.edges) {
    if (!edge.resolved) continue;
    const from = identifiers.get(edge.fromTaskId);
    const to = identifiers.get(edge.toTaskId);
    if (!edge.visible || from === undefined || to === undefined) continue;
    edgeLines.push(`  ${from} --> ${to}`);
  }
  if (edgeLines.length > 0) {
    lines.push('');
    lines.push(...edgeLines);
  }

  const depthLabel = options.depth === undefined ? 'all' : String(options.depth);
  const details =
    `Depth: ${depthLabel} · hidden tasks: ${layout.hiddenTaskIds.length}` +
    ` · omitted dependencies: ${layout.omittedDependencyCount}` +
    ` · unresolved dependencies: ${layout.unresolvedDependencyCount}`;

  lines.push('');
  lines.push(...LEGEND_HEADER);
  lines.push(`    legend_details["${escapeMermaidLabel(details)}"]:::legendNode`);
  const waveSummary = layout.waves.groups
    .map((group) => `${group.wave}: ${group.leafIds.map((id) => graphById.get(id)?.position ?? id).join(', ')}`)
    .join('; ');
  lines.push(`    legend_waves["${escapeMermaidLabel(`Waves: ${waveSummary || 'none'}`)}"]:::legendNode`);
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
