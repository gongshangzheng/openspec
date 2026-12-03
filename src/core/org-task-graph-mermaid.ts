import type { OrgTaskGraph, OrgTaskGraphNode } from './org-task-graph.js';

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
  '    legend_done["DONE · delivered"]:::stateDone',
  '    legend_cancelled["CANCELLED"]:::stateCancelled',
  '    legend_waiting["WAITING · parent waiting on an aborted descendant"]:::stateWaiting',
  '    legend_aborted["ABORTED · failed leaf"]:::stateAborted',
  '    legend_summary["Summary box · collapsed descendants"]:::summaryBox',
  '    legend_edge["--> explicit DEPENDS_ON"]:::legendNode',
];

const LEGEND_TAIL = ['  end'];

const CLASS_DEFS = [
  '  classDef stateTodo fill:#fff4d6,stroke:#8a6d3b,color:#3a2f0b;',
  '  classDef stateDoing fill:#cfe8ff,stroke:#1a5fb4,color:#0b2540;',
  '  classDef stateDone fill:#d8f5d0,stroke:#2e7d32,color:#10320f;',
  '  classDef stateCancelled fill:#ececec,stroke:#7a7a7a,color:#3d3d3d,stroke-dasharray: 4 2;',
  '  classDef stateWaiting fill:#f0e2ff,stroke:#6b3fa0,color:#2d1a45;',
  '  classDef stateAborted fill:#ffe1e1,stroke:#b3261e,color:#5c1a17,stroke-dasharray: 4 2;',
  '  classDef summaryBox fill:#ede7ff,stroke:#4a3f8f,color:#221d47,stroke-dasharray: 4 2;',
  '  classDef legendNode fill:#ffffff,stroke:#9e9e9e,color:#424242;',
];

const STATE_CLASS: Record<OrgTaskGraphNode['state'], string> = {
  TODO: 'stateTodo',
  DOING: 'stateDoing',
  DONE: 'stateDone',
  CANCELLED: 'stateCancelled',
  WAITING: 'stateWaiting',
  ABORTED: 'stateAborted',
};

export interface RenderOrgTaskGraphMermaidOptions {
  /** Number of task levels to expand, counting the top level as 1. Omit for full expansion. */
  depth?: number;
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

function childNodes(graph: OrgTaskGraph): Map<string, OrgTaskGraphNode[]> {
  const children = new Map<string, OrgTaskGraphNode[]>();
  for (const node of graph.nodes) {
    if (node.parentId === undefined) continue;
    const siblings = children.get(node.parentId);
    if (siblings) {
      siblings.push(node);
    } else {
      children.set(node.parentId, [node]);
    }
  }
  return children;
}

function descendantCount(graph: OrgTaskGraph, node: OrgTaskGraphNode): number {
  return graph.nodes.filter((candidate) => candidate.ancestorIds.includes(node.id)).length;
}

function summaryProgress(node: OrgTaskGraphNode): string {
  return `${node.summary.closedLeafCount}/${node.summary.leafCount} leaves closed`;
}

function stateLabel(node: OrgTaskGraphNode): string {
  return node.staleState
    ? `${node.materializedState} (derived ${node.derivedState})`
    : node.materializedState;
}

function parentLabel(node: OrgTaskGraphNode): string {
  return `${node.position} · ${stateLabel(node)} · ${escapeMermaidLabel(node.title)} · id:${escapeMermaidLabel(node.id)} · ${summaryProgress(node)}`;
}

function summaryLabel(graph: OrgTaskGraph, node: OrgTaskGraphNode): string {
  const hidden = descendantCount(graph, node);
  const hiddenSuffix = hidden === 1 ? '1 hidden task' : `${hidden} hidden tasks`;
  return `${parentLabel(node)} · ${hiddenSuffix}`;
}

function leafLabel(node: OrgTaskGraphNode): string {
  return `${node.position} · ${node.state} · ${escapeMermaidLabel(node.title)}`;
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

  const visibleDepth = options.depth ?? Number.POSITIVE_INFINITY;
  const children = childNodes(graph);
  const identifiers = new Map<string, string>();
  const hiddenTaskIds = new Set<string>();

  for (const node of graph.nodes) {
    if (node.depth > visibleDepth) {
      hiddenTaskIds.add(node.id);
      continue;
    }
    const prefix =
      node.role === 'leaf' ? 'node' : node.depth < visibleDepth ? 'frame' : 'summary';
    identifiers.set(node.id, `${prefix}_${identifiers.size}`);
  }

  const lines: string[] = [...TEMPLATE_HEADER];
  const renderNode = (node: OrgTaskGraphNode, indent: string): void => {
    const id = identifiers.get(node.id);
    if (id === undefined) return;
    if (node.role === 'leaf') {
      lines.push(`${indent}${id}["${leafLabel(node)}"]:::${STATE_CLASS[node.state]}`);
      return;
    }
    if (node.depth === visibleDepth) {
      lines.push(`${indent}${id}["${summaryLabel(graph, node)}"]:::summaryBox`);
      return;
    }
    lines.push(`${indent}subgraph ${id}["${parentLabel(node)}"]`);
    lines.push(`${indent}  direction TB`);
    for (const child of children.get(node.id) ?? []) {
      renderNode(child, `${indent}  `);
    }
    lines.push(`${indent}end`);
  };

  for (const node of graph.nodes) {
    if (node.parentId === undefined) renderNode(node, '  ');
  }

  const edgeLines: string[] = [];
  let omittedDependencyCount = 0;
  let unresolvedDependencyCount = 0;
  for (const edge of graph.edges) {
    const from = identifiers.get(edge.fromTaskId);
    if (!edge.resolved) {
      unresolvedDependencyCount += 1;
      continue;
    }
    const to = identifiers.get(edge.toTaskId);
    if (from === undefined || to === undefined) {
      omittedDependencyCount += 1;
      continue;
    }
    edgeLines.push(`  ${from} --> ${to}`);
  }
  if (edgeLines.length > 0) {
    lines.push('');
    lines.push(...edgeLines);
  }

  const depthLabel = options.depth === undefined ? 'all' : String(options.depth);
  const details =
    `Depth: ${depthLabel} · hidden tasks: ${hiddenTaskIds.size}` +
    ` · omitted dependencies: ${omittedDependencyCount}` +
    ` · unresolved dependencies: ${unresolvedDependencyCount}`;

  lines.push('');
  lines.push(...LEGEND_HEADER);
  lines.push(`    legend_details["${escapeMermaidLabel(details)}"]:::legendNode`);
  lines.push(...LEGEND_TAIL);
  lines.push('');
  lines.push(...CLASS_DEFS);

  return {
    source: lines.join('\n'),
    depth: options.depth ?? null,
    visibleTaskIds: graph.nodes
      .filter((node) => identifiers.has(node.id))
      .map((node) => node.id),
    hiddenTaskCount: hiddenTaskIds.size,
    omittedDependencyCount,
    unresolvedDependencyCount,
  };
}
