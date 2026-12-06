import type { OrgTaskGraph, OrgTaskGraphNode } from './org-task-graph.js';
import { computeOrgTaskGraphLayout } from './org-task-graph-layout.js';
import type { OrgTaskGraphLayout, OrgTaskGraphLayoutNode } from './org-task-graph-layout.js';
import { buildOrgTaskGraphTimeline } from './org-task-graph-svg-timeline.js';
import type { OrgTaskGraphTimeline } from './org-task-graph-svg-timeline.js';

export const ORG_TASK_GRAPH_SVG_TEMPLATE_VERSION = 'org-task-graph-svg-v1';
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

const NODE_WIDTH = 84;
const NODE_HEIGHT = 32;
const COLUMN_GAP = 40;
const ROW_GAP = 24;
const FRAME_PAD_X = 12;
const FRAME_PAD_Y = 12;
const LEFT = 28;
const TOP = 96;
const LEGEND_HEIGHT = 92;

const STATE_STYLE: Record<OrgTaskGraphNode['materializedState'], { fill: string; stroke: string; label: string }> = {
  TODO: { fill: '#202a38', stroke: '#66758b', label: 'TODO · not started' },
  DOING: { fill: '#4c3510', stroke: '#f0b84b', label: 'DOING · in progress' },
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

function renderChecked(graph: OrgTaskGraph, options: RenderOrgTaskGraphSvgOptions): OrgTaskGraphSvgResult {
  const layout = computeOrgTaskGraphLayout(graph, { ...(options.depth !== undefined ? { depth: options.depth } : {}) });
  const maxNodes = options.maxNodes ?? ORG_TASK_GRAPH_SVG_DEFAULT_MAX_NODES;
  if (!Number.isInteger(maxNodes) || maxNodes < 1) throw new Error(`Invalid maxNodes ${String(maxNodes)}: expected a positive integer.`);
  if (layout.nodes.length > maxNodes) {
    throw new Error(`Cannot render ${layout.nodes.length} visible nodes; the limit is ${maxNodes}. Use --depth to collapse descendants or raise --max-nodes.`);
  }

  const timeline = buildOrgTaskGraphTimeline({
    nodes: layout.nodes.map((node) => {
      const source = graph.nodes.find((candidate) => candidate.id === node.id)!;
      return { ...node, evidence: source.evidence, dependencies: source.dependencies };
    }),
    edges: layout.edges,
  });
  const graphById = new Map(graph.nodes.map((node) => [node.id, node]));
  const layoutById = new Map(layout.nodes.map((node) => [node.id, node]));
  const leafNodes = layout.nodes.filter((node) => node.role === 'leaf');
  const rowById = new Map(leafNodes.map((node, index) => [node.id, index]));
  const descendants = (node: OrgTaskGraphLayoutNode): OrgTaskGraphLayoutNode[] => {
    const found: OrgTaskGraphLayoutNode[] = [];
    const visit = (id: string): void => {
      const child = layoutById.get(id);
      if (!child) return;
      if (child.role === 'leaf') found.push(child);
      else child.childIds.forEach(visit);
    };
    node.childIds.forEach(visit);
    return found;
  };

  const maxLevel = Math.max(0, ...layout.nodes.map((node) => node.role === 'leaf' ? node.level : 0));
  const maxRow = Math.max(0, leafNodes.length - 1);
  const width = integer(Math.max(600, LEFT * 2 + (maxLevel + 1) * NODE_WIDTH + maxLevel * COLUMN_GAP));
  const height = integer(TOP + (maxRow + 1) * NODE_HEIGHT + maxRow * ROW_GAP + LEGEND_HEIGHT);
  const nodeBox = (node: OrgTaskGraphLayoutNode): { x: number; y: number; width: number; height: number } => {
    if (node.role === 'leaf') {
      const row = rowById.get(node.id) ?? 0;
      return { x: LEFT + node.level * (NODE_WIDTH + COLUMN_GAP), y: TOP + row * (NODE_HEIGHT + ROW_GAP), width: NODE_WIDTH, height: NODE_HEIGHT };
    }
    const leaves = descendants(node);
    if (!leaves.length) {
      const row = Math.max(0, layout.nodes.findIndex((item) => item.id === node.id));
      return { x: LEFT, y: TOP + row * (NODE_HEIGHT + ROW_GAP), width: NODE_WIDTH + FRAME_PAD_X * 2, height: NODE_HEIGHT + FRAME_PAD_Y * 2 };
    }
    const boxes = leaves.map((leaf) => nodeBox(leaf));
    const minX = Math.min(...boxes.map((box) => box.x));
    const minY = Math.min(...boxes.map((box) => box.y));
    const maxX = Math.max(...boxes.map((box) => box.x + box.width));
    const maxY = Math.max(...boxes.map((box) => box.y + box.height));
    return { x: minX - FRAME_PAD_X, y: minY - FRAME_PAD_Y, width: maxX - minX + 2 * FRAME_PAD_X, height: maxY - minY + 2 * FRAME_PAD_Y };
  };
  const positions = new Map(layout.nodes.map((node) => [node.id, nodeBox(node)]));
  const timelineIndex = new Map<string, number>();
  timeline.steps.forEach((step, index) => step.nodeIds.forEach((id) => timelineIndex.set(id, index)));
  const period = Math.max(1, timeline.loopPeriodMs);
  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="OpenSpec task graph ${xml(options.changeName ?? 'OpenSpec task graph')}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`);
  parts.push(`<title>${xml(`OpenSpec task graph: ${options.changeName ?? 'change'}`)}</title>`);
  parts.push(`<desc>Animated read-only task graph. Nodes contain task positions only; arrows are explicit dependencies.</desc>`);
  parts.push(`<metadata>template=${ORG_TASK_GRAPH_SVG_TEMPLATE_VERSION}; change=${xml(options.changeName ?? '')}; mode=${timeline.mode}; depth=${layout.depth ?? 'all'}; nodes=${layout.nodes.length}; hidden=${layout.hiddenTaskIds.length}; leaves=${leafNodes.length}; timestamped=${timeline.timestampedLeafCount}; unparsed=${timeline.unparsedTimestampCount}; waves=${timeline.waves}</metadata>`);
  parts.push('<defs>');
  parts.push('<marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L8,4 L0,8 z" fill="#8da2bd"/></marker>');
  parts.push('<radialGradient id="nodeGlow"><stop offset="0" stop-color="#8fffe0" stop-opacity=".45"/><stop offset="1" stop-color="#8fffe0" stop-opacity="0"/></radialGradient>');
  parts.push('</defs>');
  const animationKeyframes = layout.nodes.flatMap((node, index) => {
    if (node.role !== 'leaf') return [];
    const atMs = timeline.steps.find((step) => step.nodeIds.includes(node.id))?.atMs;
    if (atMs === undefined) return [];
    const start = Math.min(95, integer((atMs / period) * 100));
    return [`@keyframes light-${index}{0%,${Math.max(0, start - 1)}%{opacity:.2}${start}%,95%,100%{opacity:1}}`, `@keyframes glow-${index}{0%,${Math.max(0, start - 1)}%,100%{opacity:0}${start}%,${Math.min(100, start + 8)}%{opacity:.7}}`];
  }).join('');
  parts.push(`<style>
:root{color-scheme:dark}.background{fill:#101722}.heading{fill:#f2f5fa;font:600 15px system-ui,sans-serif}.subheading{fill:#aebbd0;font:12px system-ui,sans-serif}.frame{fill:#172131;fill-opacity:.48;stroke:#54647d;stroke-width:1.5;stroke-dasharray:6 4}.frame-label{fill:#93a2b8;font:10px system-ui,sans-serif}.edge{fill:none;stroke:#71839c;stroke-width:1.5;marker-end:url(#arrow)}.pulse{fill:none;stroke:#8fffe0;stroke-width:3;stroke-linecap:round;stroke-dasharray:1 24;animation:flow ${period}ms linear infinite}.node rect{stroke-width:1.5}.node text{fill:#f2f5fa;font:11px ui-monospace,monospace;text-anchor:middle;dominant-baseline:central}.node.doing rect{animation:breathe 1.3s ease-in-out infinite}.legend-label{fill:#d6deea;font:11px system-ui,sans-serif}.legend-note{fill:#aebbd0;font:11px system-ui,sans-serif}@keyframes breathe{50%{stroke-width:3}}@keyframes flow{to{stroke-dashoffset:-100}}@keyframes sweep{0%,100%{opacity:0;transform:translateX(-100%)}10%,35%{opacity:.18}60%{transform:translateX(120%)}}${animationKeyframes}@media(prefers-reduced-motion:reduce){.node,.node.doing rect,.pulse,.glow,.sweep{animation:none!important}.node{opacity:.2!important}.node.done{opacity:1!important}.pulse,.glow,.sweep{display:none}}
</style>`);
  parts.push(`<defs><linearGradient id="sweep" x1="0" x2="1"><stop offset="0" stop-color="#8fffe0" stop-opacity="0"/><stop offset=".5" stop-color="#8fffe0" stop-opacity=".55"/><stop offset="1" stop-color="#8fffe0" stop-opacity="0"/></linearGradient></defs>`);
  parts.push(`<rect class="background" width="${width}" height="${height}"/>`);
  parts.push(`<rect class="sweep" x="0" y="${TOP}" width="${width}" height="${Math.max(NODE_HEIGHT, (maxRow + 1) * (NODE_HEIGHT + ROW_GAP))}" fill="url(#sweep)" style="animation:sweep ${period}ms ease-in-out infinite"/>`);
  const doneLeaves = graph.summary.deliveredLeafCount;
  parts.push(`<text class="heading" x="${LEFT}" y="30">${xml(options.changeName ?? 'OpenSpec task graph')}</text>`);
  parts.push(`<text class="subheading" x="${LEFT}" y="52">${timeline.mode === 'replay' ? 'Replay' : 'Wave demo'} · ${doneLeaves}/${graph.summary.leafCount} delivered leaves · ${layout.nodes.length} nodes · ${timeline.waves} waves</text>`);
  // Parent frames are painted before edges and nodes, preserving nested containment.
  for (const node of layout.nodes.filter((item) => item.role === 'parent').reverse()) {
    const box = positions.get(node.id)!;
    parts.push(`<g class="parent-frame"><rect class="frame" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="9"/>`);
    const hidden = node.hiddenDescendantCount ? ` · ${node.hiddenDescendantCount} hidden` : '';
    parts.push(`<text class="frame-label" x="${box.x + 7}" y="${box.y + 11}">${xml(node.position)}${hidden}</text></g>`);
  }
  for (const edge of layout.edges.filter((item) => item.visible)) {
    const from = positions.get(edge.fromTaskId)!;
    const to = positions.get(edge.toTaskId)!;
    const startX = from.x + from.width / 2;
    const startY = from.y + from.height / 2;
    const endX = to.x + to.width / 2;
    const endY = to.y + to.height / 2;
    const middleX = integer((startX + endX) / 2);
    const path = `M ${integer(startX)} ${integer(startY)} H ${middleX} V ${integer(endY)} H ${integer(endX)}`;
    const index = timelineIndex.get(edge.fromTaskId) ?? 0;
    const delay = timeline.steps[index]?.atMs ?? 0;
    parts.push(`<path class="edge" d="${path}"/>`);
    parts.push(`<path class="pulse" d="${path}" style="animation-delay:-${delay}ms"/>`);
  }
  for (const [index, node] of layout.nodes.entries()) {
    if (node.role !== 'leaf') continue;
    const box = positions.get(node.id)!;
    const source = graphById.get(node.id)!;
    const state = STATE_STYLE[node.state];
    const delay = timelineIndex.has(node.id) ? 0 : -period;
    const cls = source.materializedState === 'DOING' ? 'node doing' : source.materializedState === 'DONE' ? 'node done' : 'node';
    parts.push(`<g class="${cls}" style="animation:light-${index} ${period}ms linear infinite;animation-delay:${delay}ms;opacity:${source.materializedState === 'DONE' ? 1 : 0.2}">`);
    parts.push(`<ellipse class="glow" style="animation:glow-${index} ${period}ms linear infinite;animation-delay:${delay}ms" cx="${integer(box.x + box.width / 2)}" cy="${integer(box.y + box.height / 2)}" rx="60" ry="34" fill="url(#nodeGlow)"/>`);
    parts.push(`<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="6" fill="${state.fill}" stroke="${state.stroke}"/>`);
    parts.push(`<text x="${integer(box.x + box.width / 2)}" y="${integer(box.y + box.height / 2)}">${xml(node.position)}</text>`);
    parts.push('</g>');
  }
  const legendY = height - LEGEND_HEIGHT + 18;
  parts.push(`<text class="legend-note" x="${LEFT}" y="${legendY}">Node labels are task positions only</text>`);
  const legendStates = Object.entries(STATE_STYLE) as [OrgTaskGraphNode['materializedState'], (typeof STATE_STYLE)[OrgTaskGraphNode['materializedState']]][];
  legendStates.forEach(([stateName, state], index) => {
    const x = LEFT + (index % 3) * 190;
    const y = legendY + 20 + Math.floor(index / 3) * 20;
    parts.push(`<rect x="${x}" y="${y - 9}" width="12" height="12" rx="3" fill="${state.fill}" stroke="${state.stroke}"/>`);
    parts.push(`<text class="legend-label" x="${x + 18}" y="${y}">${xml(state.label)}</text>`);
  });
  parts.push(`<text class="legend-note" x="${LEFT}" y="${height - 8}">State colors show task status · ${xml(options.changeName ?? 'change')} · ${doneLeaves}/${graph.summary.leafCount} delivered leaves</text>`);
  parts.push('</svg>');
  return { source: `${parts.join('\n')}\n`, layout, timeline, visibleNodeCount: layout.nodes.length, hiddenTaskCount: layout.hiddenTaskIds.length };
}

export function renderOrgTaskGraphSvg(
  graph: OrgTaskGraph,
  options: RenderOrgTaskGraphSvgOptions = {}
): OrgTaskGraphSvgResult {
  return renderChecked(graph, options);
}
