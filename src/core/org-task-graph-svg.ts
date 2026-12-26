import type { OrgTaskGraph, OrgTaskGraphNode } from './org-task-graph.js';
import { computeOrgTaskGraphLayout } from './org-task-graph-layout.js';
import type { OrgTaskGraphLayout, OrgTaskGraphLayoutNode } from './org-task-graph-layout.js';
import { buildOrgTaskGraphTimeline } from './org-task-graph-svg-timeline.js';
import type { OrgTaskGraphTimeline } from './org-task-graph-svg-timeline.js';

export const ORG_TASK_GRAPH_SVG_TEMPLATE_VERSION = 'org-task-graph-svg-v2';
export const ORG_TASK_GRAPH_SVG_DEFAULT_MAX_NODES = 400;

export interface RenderOrgTaskGraphSvgOptions {
  depth?: number;
  maxNodes?: number;
  changeName?: string;
}

export interface OrgTaskGraphSvgResult {
  source: string;
  layout: OrgTaskGraphLayout;
  timeline: OrgTaskGraphTimeline;
  visibleNodeCount: number;
  hiddenTaskCount: number;
}

const NODE_WIDTH = 196;
const NODE_HEIGHT = 40;
const COLUMN_GAP = 72;
const ROW_GAP = 18;
const LEFT = 72;
const TOP = 104;
const LEGEND_HEIGHT = 168;

const STATE_STYLE: Record<OrgTaskGraphNode['materializedState'], { fill: string; stroke: string; label: string }> = {
  TODO: { fill: '#202a38', stroke: '#66758b', label: 'TODO · not started' },
  DOING: { fill: '#4c3510', stroke: '#f0b84b', label: 'DOING · in progress' },
  VERIFY: { fill: '#12314a', stroke: '#58a6ff', label: 'VERIFY · awaiting acceptance' },
  WAITING: { fill: '#392817', stroke: '#d98d43', label: 'WAITING · blocked' },
  DONE: { fill: '#123b32', stroke: '#45d6a4', label: 'DONE · delivered' },
  CANCELLED: { fill: '#292d34', stroke: '#7c8797', label: 'CANCELLED' },
  ABORTED: { fill: '#421f2a', stroke: '#f07583', label: 'ABORTED · failed' },
};

function xml(value: string): string {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(value)) {
    throw new Error('Cannot render SVG text containing characters forbidden by XML 1.0.');
  }
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;').replace(/'/gu, '&apos;');
}

function integer(value: number): number {
  return Math.round(value);
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

type ArrowDirection = 'right' | 'left' | 'down' | 'up';

function arrowPoints(end: { x: number; y: number }, direction: ArrowDirection): string {
  if (direction === 'right') return `${end.x - 8},${end.y - 4} ${end.x - 8},${end.y + 4} ${end.x},${end.y}`;
  if (direction === 'left') return `${end.x + 8},${end.y - 4} ${end.x + 8},${end.y + 4} ${end.x},${end.y}`;
  if (direction === 'down') return `${end.x - 4},${end.y - 8} ${end.x + 4},${end.y - 8} ${end.x},${end.y}`;
  return `${end.x - 4},${end.y + 8} ${end.x + 4},${end.y + 8} ${end.x},${end.y}`;
}

function renderChecked(graph: OrgTaskGraph, options: RenderOrgTaskGraphSvgOptions): OrgTaskGraphSvgResult {
  const layout = computeOrgTaskGraphLayout({ ...graph, edges: graph.edges.filter((edge) => edge.kind === 'depends_on') }, { ...(options.depth !== undefined ? { depth: options.depth } : {}) });
  const maxNodes = options.maxNodes ?? ORG_TASK_GRAPH_SVG_DEFAULT_MAX_NODES;
  if (!Number.isInteger(maxNodes) || maxNodes < 1) throw new Error(`Invalid maxNodes ${String(maxNodes)}: expected a positive integer.`);
  if (layout.nodes.length > maxNodes) {
    throw new Error(`Cannot render ${layout.nodes.length} visible nodes; the limit is ${maxNodes}. Refusing to truncate silently; use --depth to collapse descendants or raise --max-nodes.`);
  }

  const graphById = new Map(graph.nodes.map((node) => [node.id, node]));
  const timeline = buildOrgTaskGraphTimeline({
    nodes: layout.nodes.map((node) => {
      const source = graphById.get(node.id)!;
      return {
        id: node.id,
        role: node.role,
        level: node.level,
        wave: node.wave,
        parentId: node.parentId,
        childIds: node.childIds,
        dependencies: source.dependencies,
        evidence: source.evidence,
      };
    }),
    edges: layout.edges,
  });

  const maxTreeDepth = Math.max(1, ...layout.nodes.map((node) => node.treeDepth));
  const maxTreeOrder = Math.max(0, ...layout.nodes.map((node) => node.treeOrder));
  const width = integer(Math.max(680, LEFT * 2 + maxTreeDepth * NODE_WIDTH + (maxTreeDepth - 1) * COLUMN_GAP));
  const height = integer(Math.max(320, TOP + (maxTreeOrder + 1) * (NODE_HEIGHT + ROW_GAP) + LEGEND_HEIGHT));
  const boxes = new Map<string, Box>();
  for (const node of layout.nodes) {
    boxes.set(node.id, {
      x: LEFT + (node.treeDepth - 1) * (NODE_WIDTH + COLUMN_GAP),
      y: TOP + node.treeOrder * (NODE_HEIGHT + ROW_GAP),
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    });
  }

  const timelineIndex = new Map<string, number>();
  timeline.steps.forEach((step, index) => step.nodeIds.forEach((id) => { if (!timelineIndex.has(id)) timelineIndex.set(id, index); }));
  const period = Math.max(1, timeline.loopPeriodMs);
  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="OpenSpec task graph ${xml(options.changeName ?? 'OpenSpec task graph')}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`);
  parts.push(`<title>${xml(`OpenSpec task graph: ${options.changeName ?? 'change'}`)}</title>`);
  parts.push(`<desc>Animated read-only task tree and dependency graph. Every task and subtask is a node; columns are tree depth, rows are parent-first preorder, grey arrows are parent to child, and blue arrows are prerequisite to dependent.</desc>`);
  const visibleTreeEdgeCount = layout.treeEdges.filter((edge) => edge.visible).length;
  parts.push(`<metadata>template=${ORG_TASK_GRAPH_SVG_TEMPLATE_VERSION}; change=${xml(options.changeName ?? '')}; mode=${timeline.mode}; depth=${layout.depth ?? 'all'}; nodes=${layout.nodes.length}; hidden=${layout.hiddenTaskIds.length}; leaves=${layout.nodes.filter((node) => node.role === 'leaf').length}; treeEdges=${visibleTreeEdgeCount}; timestamped=${timeline.timestampedLeafCount}; unparsed=${timeline.unparsedTimestampCount}; waves=${timeline.waves}; unresolved=${layout.unresolvedDependencyCount}; omitted=${layout.omittedDependencyCount}; diagnostics=${layout.diagnostics.length}</metadata>`);
  parts.push('<defs>');
  parts.push('<radialGradient id="nodeGlow"><stop offset="0" stop-color="#8fffe0" stop-opacity=".45"/><stop offset="1" stop-color="#8fffe0" stop-opacity="0"/></radialGradient>');
  parts.push('</defs>');
  const animationKeyframes = layout.nodes.flatMap((node, index) => {
    if (node.role !== 'leaf') return [];
    const step = timeline.steps.find((candidate) => candidate.nodeIds.includes(node.id));
    if (!step) return [];
    const start = Math.min(95, integer((step.atMs / period) * 100));
    return [`@keyframes light-${index}{0%,${Math.max(0, start - 1)}%{opacity:.2}${start}%,95%,100%{opacity:1}}`, `@keyframes glow-${index}{0%,${Math.max(0, start - 1)}%,100%{opacity:0}${start}%,${Math.min(100, start + 8)}%{opacity:.7}}`];
  }).join('');
  parts.push(`<style>
:root{color-scheme:dark}.background{fill:#101722}.heading{fill:#f2f5fa;font:600 15px system-ui,sans-serif}.subheading{fill:#aebbd0;font:12px system-ui,sans-serif}.tree-edge{fill:none;stroke:#6f7f96;stroke-width:1.6}.tree-arrow{fill:#6f7f96}.edge{fill:none;stroke:#5b93ff;stroke-width:2}.edge.satisfied{stroke:#5d6b80;stroke-width:1.4;stroke-dasharray:5 4}.edge.cycle{stroke:#f07583;stroke-width:2;stroke-dasharray:6 3}.arrow{fill:#5b93ff}.arrow.satisfied{fill:#5d6b80}.arrow.cycle{fill:#f07583}.pulse{fill:none;stroke:#8fffe0;stroke-width:3;stroke-linecap:round;stroke-dasharray:1 24;animation:flow ${period}ms linear infinite}.node rect{stroke-width:1.5}.node.parent rect{stroke-width:2.4}.node text{fill:#f2f5fa;font:11px ui-monospace,monospace;text-anchor:middle;dominant-baseline:central}.node-note{fill:#aebbd0;font:10px system-ui,sans-serif}.node.doing rect{animation:breathe 1.3s ease-in-out infinite}.node.verify rect{stroke-dasharray:5 3}.legend-label{fill:#d6deea;font:11px system-ui,sans-serif}.legend-note{fill:#aebbd0;font:11px system-ui,sans-serif}@keyframes breathe{50%{stroke-width:3}}@keyframes flow{to{stroke-dashoffset:-100}}${animationKeyframes}@media(prefers-reduced-motion:reduce){.node,.node.doing rect,.pulse,.glow{animation:none!important}.node{opacity:.2!important}.node.done{opacity:1!important}.pulse,.glow{display:none}}
</style>`);
  parts.push(`<rect class="background" width="${width}" height="${height}"/>`);
  parts.push(`<text class="heading" x="${LEFT}" y="28">${xml(options.changeName ?? 'OpenSpec task graph')}</text>`);
  parts.push(`<text class="subheading" x="${LEFT}" y="48">${timeline.mode === 'replay' ? 'Replay' : 'Wave demo'} · ${graph.summary.deliveredLeafCount}/${graph.summary.leafCount} delivered leaves · ${layout.nodes.length} nodes · ${visibleTreeEdgeCount} tree edges · ${layout.edges.filter((edge) => edge.visible).length} dependency edges · diagnostics ${layout.diagnostics.length}</text>`);

  const treeEdges = layout.treeEdges.filter((edge) => edge.visible);
  for (const edge of treeEdges) {
    const parent = boxes.get(edge.parentId);
    const child = boxes.get(edge.childId);
    if (!parent || !child) continue;
    const startX = parent.x + parent.width;
    const startY = parent.y + parent.height / 2;
    const endX = child.x;
    const endY = child.y + child.height / 2;
    const middleX = integer((startX + endX) / 2);
    const path = `M ${integer(startX)} ${integer(startY)} H ${middleX} V ${integer(endY)} H ${integer(endX)}`;
    parts.push(`<path class="tree-edge" d="${path}"/>`);
    parts.push(`<polygon class="tree-arrow" points="${arrowPoints({ x: integer(endX), y: integer(endY) }, 'right')}"/>`);
  }

  const revisits = graph.edges.filter((edge) => edge.kind === 'revisits' && edge.resolved).map((edge) => ({ fromTaskId: edge.toTaskId, toTaskId: edge.fromTaskId, visible: boxes.has(edge.toTaskId) && boxes.has(edge.fromTaskId), revisits: true }));
  for (const edge of [...layout.edges, ...revisits].filter((item) => item.visible)) {
    const prerequisite = boxes.get(edge.toTaskId);
    const dependent = boxes.get(edge.fromTaskId);
    if (!prerequisite || !dependent) continue;
    let path: string;
    let end: { x: number; y: number };
    let direction: ArrowDirection;
    if (edge.toTaskId === edge.fromTaskId) {
      const startX = prerequisite.x;
      const startY = prerequisite.y + prerequisite.height / 2;
      const loopX = prerequisite.x - 28;
      end = { x: integer(startX), y: integer(prerequisite.y + 8) };
      path = `M ${integer(startX)} ${integer(startY)} C ${loopX} ${integer(startY - 26)} ${loopX} ${integer(end.y - 26)} ${end.x} ${end.y}`;
      direction = 'down';
    } else if (prerequisite.x + prerequisite.width <= dependent.x) {
      const startX = prerequisite.x + prerequisite.width;
      const startY = prerequisite.y + prerequisite.height / 2;
      const endX = dependent.x;
      const endY = dependent.y + dependent.height / 2;
      const middleX = integer((startX + endX) / 2);
      path = `M ${integer(startX)} ${integer(startY)} H ${middleX} V ${integer(endY)} H ${integer(endX)}`;
      end = { x: integer(endX), y: integer(endY) };
      direction = 'right';
    } else if (dependent.x + dependent.width <= prerequisite.x) {
      const startX = prerequisite.x;
      const startY = prerequisite.y + prerequisite.height / 2;
      const endX = dependent.x + dependent.width;
      const endY = dependent.y + dependent.height / 2;
      const middleX = integer((startX + endX) / 2);
      path = `M ${integer(startX)} ${integer(startY)} H ${middleX} V ${integer(endY)} H ${integer(endX)}`;
      end = { x: integer(endX), y: integer(endY) };
      direction = 'left';
    } else if (prerequisite.y < dependent.y) {
      const startX = prerequisite.x + prerequisite.width / 2;
      const startY = prerequisite.y + prerequisite.height;
      const endX = dependent.x + dependent.width / 2;
      const endY = dependent.y;
      const middleY = integer((startY + endY) / 2);
      path = `M ${integer(startX)} ${integer(startY)} V ${middleY} H ${integer(endX)} V ${integer(endY)}`;
      end = { x: integer(endX), y: integer(endY) };
      direction = 'down';
    } else if (prerequisite.y > dependent.y) {
      const startX = prerequisite.x + prerequisite.width / 2;
      const startY = prerequisite.y;
      const endX = dependent.x + dependent.width / 2;
      const endY = dependent.y + dependent.height;
      const middleY = integer((startY + endY) / 2);
      path = `M ${integer(startX)} ${integer(startY)} V ${middleY} H ${integer(endX)} V ${integer(endY)}`;
      end = { x: integer(endX), y: integer(endY) };
      direction = 'up';
    } else {
      const startX = prerequisite.x + prerequisite.width;
      const startY = prerequisite.y + prerequisite.height / 2;
      const endX = dependent.x + dependent.width;
      const endY = dependent.y + dependent.height / 2;
      const channelX = integer(startX + COLUMN_GAP / 2);
      path = `M ${integer(startX)} ${integer(startY)} H ${channelX} V ${integer(endY)} H ${integer(endX)}`;
      end = { x: integer(endX), y: integer(endY) };
      direction = 'left';
    }
    const dependencyNode = graphById.get(edge.toTaskId);
    const waveNode = layout.waves.byTaskId.get(edge.fromTaskId);
    const satisfied = dependencyNode?.delivery.closed === true;
    const cyclic = waveNode?.cycle === true && layout.waves.byTaskId.get(edge.toTaskId)?.wave === waveNode.wave;
    const cls = 'revisits' in edge ? 'edge satisfied' : cyclic ? 'edge cycle' : satisfied ? 'edge satisfied' : 'edge';
    const arrowCls = cyclic ? 'arrow cycle' : satisfied ? 'arrow satisfied' : 'arrow';
    parts.push(`<path class="${cls}" d="${path}"/>`);
    if (!('revisits' in edge)) parts.push(`<path class="pulse" d="${path}" style="animation-delay:-${timeline.steps[timelineIndex.get(edge.fromTaskId) ?? 0]?.atMs ?? 0}ms"/>`);
    parts.push(`<polygon class="${arrowCls}" points="${arrowPoints(end, direction)}"/>`);
  }

  for (const [index, node] of layout.nodes.entries()) {
    const box = boxes.get(node.id);
    const source = graphById.get(node.id);
    if (!box || !source) continue;
    const state = STATE_STYLE[node.state];
    const stroke = layout.waves.byTaskId.get(node.id)?.cycle ? '#f07583' : state.stroke;
    const isLeaf = node.role === 'leaf';
    const delay = timelineIndex.has(node.id) ? 0 : -period;
    const stateClass =
      source.materializedState === 'DOING'
        ? ' doing'
        : source.materializedState === 'VERIFY'
          ? ' verify'
          : source.materializedState === 'DONE'
            ? ' done'
            : '';
    const roleClass = node.role === 'parent' ? ' parent' : '';
    const style = isLeaf
      ? `animation:light-${index} ${period}ms linear infinite;animation-delay:${delay}ms;opacity:${source.materializedState === 'DONE' ? 1 : 0.2}`
      : `opacity:${source.delivery.closed ? 1 : 0.85}`;
    parts.push(`<g class="node${roleClass}${stateClass}" style="${style}">`);
    if (isLeaf) {
      parts.push(`<ellipse class="glow" style="animation:glow-${index} ${period}ms linear infinite;animation-delay:${delay}ms" cx="${integer(box.x + box.width / 2)}" cy="${integer(box.y + box.height / 2)}" rx="60" ry="28" fill="url(#nodeGlow)"/>`);
    }
    parts.push(`<rect x="${integer(box.x)}" y="${integer(box.y)}" width="${box.width}" height="${box.height}" rx="6" fill="${state.fill}" stroke="${stroke}"/>`);
    parts.push(`<text x="${integer(box.x + box.width / 2)}" y="${integer(box.y + box.height / 2)}">${xml(node.position)}</text>`);
    if (node.hiddenDescendantCount > 0) {
      parts.push(`<text class="node-note" x="${integer(box.x + box.width)}" y="${integer(box.y - 4)}" text-anchor="end">${node.hiddenDescendantCount} hidden</text>`);
    }
    parts.push('</g>');
  }

  const legendY = height - LEGEND_HEIGHT + 20;
  parts.push(`<text class="legend-note" x="${LEFT}" y="${legendY}">Node labels are task positions only · columns = tree depth · rows = parent-first preorder</text>`);
  const legendStates = Object.entries(STATE_STYLE) as [OrgTaskGraphNode['materializedState'], (typeof STATE_STYLE)[OrgTaskGraphNode['materializedState']]][];
  legendStates.forEach(([, state], index) => {
    const x = LEFT + (index % 3) * 210;
    const y = legendY + 22 + Math.floor(index / 3) * 20;
    parts.push(`<rect x="${x}" y="${y - 9}" width="12" height="12" rx="3" fill="${state.fill}" stroke="${state.stroke}"/>`);
    parts.push(`<text class="legend-label" x="${x + 18}" y="${y}">${xml(state.label)}</text>`);
  });
  parts.push(`<text class="legend-note" x="${LEFT}" y="${legendY + 86}">Solid grey arrows = parent → child · blue arrows = prerequisite → dependent · dashed grey = satisfied dependency · red = cycle</text>`);
  if (layout.diagnostics.length > 0) {
    parts.push(`<text class="legend-note" x="${LEFT}" y="${legendY + 106}">Diagnostics (${layout.diagnostics.length}): ${xml(layout.diagnostics.map((item) => `[${item.code}] ${item.message}`).join(' ; '))}</text>`);
  }
  parts.push(`<text class="legend-note" x="${LEFT}" y="${height - 8}">State colors show task status · ${xml(options.changeName ?? 'change')} · ${graph.summary.deliveredLeafCount}/${graph.summary.leafCount} delivered leaves</text>`);
  parts.push('</svg>');
  return { source: `${parts.join('\n')}\n`, layout, timeline, visibleNodeCount: layout.nodes.length, hiddenTaskCount: layout.hiddenTaskIds.length };
}

export function renderOrgTaskGraphSvg(
  graph: OrgTaskGraph,
  options: RenderOrgTaskGraphSvgOptions = {}
): OrgTaskGraphSvgResult {
  return renderChecked(graph, options);
}
