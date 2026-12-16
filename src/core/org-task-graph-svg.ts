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

const NODE_WIDTH = 196;
const NODE_HEIGHT = 40;
const COLUMN_GAP = 72;
const ROW_GAP = 16;
const FRAME_PAD_X = 12;
const FRAME_PAD_Y = 12;
const FRAME_HEAD = 18;
const LEFT = 72;
const COLUMN_HEADER_TOP = 64;
const COLUMN_HEADER_HEIGHT = 30;
const ROUTING_BASE_Y = 106;
const ROUTING_LANE_GAP = 9;
const LEGEND_HEIGHT = 18 + 110;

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

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function renderChecked(graph: OrgTaskGraph, options: RenderOrgTaskGraphSvgOptions): OrgTaskGraphSvgResult {
  const layout = computeOrgTaskGraphLayout(graph, { ...(options.depth !== undefined ? { depth: options.depth } : {}) });
  const maxNodes = options.maxNodes ?? ORG_TASK_GRAPH_SVG_DEFAULT_MAX_NODES;
  if (!Number.isInteger(maxNodes) || maxNodes < 1) throw new Error(`Invalid maxNodes ${String(maxNodes)}: expected a positive integer.`);
  if (layout.nodes.length > maxNodes) {
    throw new Error(`Cannot render ${layout.nodes.length} visible nodes; the limit is ${maxNodes}. Refusing to truncate silently; use --depth to collapse descendants or raise --max-nodes.`);
  }

  const timeline = buildOrgTaskGraphTimeline({
    nodes: layout.nodes.map((node) => {
      const source = graph.nodes.find((candidate) => candidate.id === node.id)!;
      return {
        id: node.id,
        role: node.role,
        level: node.level,
        wave: node.wave,
        parentId: source.parentId,
        childIds: node.childIds,
        dependencies: source.dependencies,
        evidence: source.evidence,
      };
    }),
    edges: layout.edges,
  });
  const graphById = new Map(graph.nodes.map((node) => [node.id, node]));
  const layoutById = new Map(layout.nodes.map((node) => [node.id, node]));
  const graphOrder = new Map(graph.nodes.map((node, index) => [node.id, index]));
  const visibleLeafLayouts = layout.nodes.filter((node) => node.role === 'leaf');
  const visibleLeafIds = new Set(visibleLeafLayouts.map((node) => node.id));

  const statePriority = (id: string): number => {
    const node = graphById.get(id);
    const waveNode = layout.waves.byTaskId.get(id);
    if (!node) return 3;
    if (waveNode?.startable) return 0;
    if (node.materializedState === 'DOING') return 1;
    if (node.delivery.closed || node.materializedState === 'DONE' || node.materializedState === 'CANCELLED') return 4;
    return 2;
  };
  const byStateThenOrder = (left: OrgTaskGraphLayoutNode, right: OrgTaskGraphLayoutNode): number => {
    const priority = statePriority(left.id) - statePriority(right.id);
    if (priority !== 0) return priority;
    return (graphOrder.get(left.id) ?? 0) - (graphOrder.get(right.id) ?? 0);
  };

  const waveNumbers = layout.waves.groups.map((group) => group.wave);
  if (waveNumbers.length === 0) waveNumbers.push(0);
  const maxWave = Math.max(...waveNumbers);
  const leavesByWave = new Map<number, OrgTaskGraphLayoutNode[]>();
  for (const leaf of visibleLeafLayouts) {
    const bucket = leavesByWave.get(leaf.wave) ?? [];
    bucket.push(leaf);
    leavesByWave.set(leaf.wave, bucket);
  }
  for (const bucket of leavesByWave.values()) bucket.sort(byStateThenOrder);
  const collapsedParents = layout.nodes.filter((node) => node.role === 'parent' && node.collapsed);
  const collapsedByWave = new Map<number, OrgTaskGraphLayoutNode[]>();
  for (const parent of collapsedParents) {
    const bucket = collapsedByWave.get(parent.wave) ?? [];
    bucket.push(parent);
    collapsedByWave.set(parent.wave, bucket);
  }
  for (const bucket of collapsedByWave.values()) bucket.sort((left, right) => (graphOrder.get(left.id) ?? 0) - (graphOrder.get(right.id) ?? 0));

  const visibleEdges = layout.waves.leafEdges.filter(
    (edge) => visibleLeafIds.has(edge.fromTaskId) && visibleLeafIds.has(edge.toTaskId)
  );
  const waveOf = (id: string): number => layout.waves.byTaskId.get(id)?.wave ?? 0;
  const skipEdges = visibleEdges.filter((edge) => waveOf(edge.fromTaskId) - waveOf(edge.toTaskId) > 1);
  const laneByEdge = new Map<string, number>();
  skipEdges.forEach((edge, index) => laneByEdge.set(`${edge.fromTaskId}->${edge.toTaskId}`, index));
  const top = ROUTING_BASE_Y + Math.max(1, skipEdges.length) * ROUTING_LANE_GAP + 14;

  const leafBoxes = new Map<string, Box>();
  for (let wave = 0; wave <= maxWave; wave += 1) {
    const x = LEFT + wave * (NODE_WIDTH + COLUMN_GAP);
    const leaves = leavesByWave.get(wave) ?? [];
    leaves.forEach((leaf, row) => {
      leafBoxes.set(leaf.id, {
        x,
        y: top + row * (NODE_HEIGHT + ROW_GAP),
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      });
    });
  }
  const collapsedBoxes = new Map<string, Box>();
  for (let wave = 0; wave <= maxWave; wave += 1) {
    const x = LEFT + wave * (NODE_WIDTH + COLUMN_GAP);
    const leaves = leavesByWave.get(wave) ?? [];
    const parents = collapsedByWave.get(wave) ?? [];
    parents.forEach((parent, index) => {
      collapsedBoxes.set(parent.id, {
        x,
        y: top + (leaves.length + index) * (NODE_HEIGHT + ROW_GAP),
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      });
    });
  }

  let maxRow = 0;
  for (let wave = 0; wave <= maxWave; wave += 1) {
    maxRow = Math.max(maxRow, (leavesByWave.get(wave)?.length ?? 0) + (collapsedByWave.get(wave)?.length ?? 0));
  }
  const contentBottom = top + Math.max(1, maxRow) * (NODE_HEIGHT + ROW_GAP);
  const width = integer(Math.max(600, LEFT * 2 + (maxWave + 1) * NODE_WIDTH + maxWave * COLUMN_GAP));
  const height = integer(Math.max(276, contentBottom + LEGEND_HEIGHT));

  const descendantsOf = (parentId: string): OrgTaskGraphLayoutNode[] => {
    const found: OrgTaskGraphLayoutNode[] = [];
    for (const node of visibleLeafLayouts) {
      const source = graphById.get(node.id);
      if (source?.ancestorIds.includes(parentId)) found.push(node);
    }
    return found;
  };
  const frameBoxFor = (parent: OrgTaskGraphLayoutNode): Box | undefined => {
    const leaves = descendantsOf(parent.id);
    if (leaves.length === 0) return undefined;
    const boxes = leaves.map((leaf) => leafBoxes.get(leaf.id)).filter((box): box is Box => box !== undefined);
    if (boxes.length === 0) return undefined;
    const minX = Math.min(...boxes.map((box) => box.x));
    const minY = Math.min(...boxes.map((box) => box.y));
    const maxX = Math.max(...boxes.map((box) => box.x + box.width));
    const maxY = Math.max(...boxes.map((box) => box.y + box.height));
    return {
      x: minX - FRAME_PAD_X,
      y: minY - FRAME_PAD_Y - FRAME_HEAD,
      width: maxX - minX + FRAME_PAD_X * 2,
      height: maxY - minY + FRAME_PAD_Y * 2 + FRAME_HEAD,
    };
  };

  const timelineIndex = new Map<string, number>();
  timeline.steps.forEach((step, index) => step.nodeIds.forEach((id) => { if (!timelineIndex.has(id)) timelineIndex.set(id, index); }));
  const period = Math.max(1, timeline.loopPeriodMs);
  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="OpenSpec task graph ${xml(options.changeName ?? 'OpenSpec task graph')}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`);
  parts.push(`<title>${xml(`OpenSpec task graph: ${options.changeName ?? 'change'}`)}</title>`);
  parts.push(`<desc>Animated read-only task graph. Nodes contain task positions only; X is the dependency wave, and arrows run left to right from a prerequisite to its dependent.</desc>`);
  parts.push(`<metadata>template=${ORG_TASK_GRAPH_SVG_TEMPLATE_VERSION}; change=${xml(options.changeName ?? '')}; mode=${timeline.mode}; depth=${layout.depth ?? 'all'}; nodes=${layout.nodes.length}; hidden=${layout.hiddenTaskIds.length}; leaves=${visibleLeafLayouts.length}; timestamped=${timeline.timestampedLeafCount}; unparsed=${timeline.unparsedTimestampCount}; waves=${timeline.waves}; unresolved=${layout.unresolvedDependencyCount}; omitted=${layout.omittedDependencyCount}</metadata>`);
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
:root{color-scheme:dark}.background{fill:#101722}.heading{fill:#f2f5fa;font:600 15px system-ui,sans-serif}.subheading{fill:#aebbd0;font:12px system-ui,sans-serif}.column{fill:#141c28;stroke:#263244;stroke-width:1}.column-label{fill:#dbe4f0;font:600 12px system-ui,sans-serif}.column-count{fill:#94a4ba;font:11px system-ui,sans-serif}.frame{fill:#172131;fill-opacity:.42;stroke:#54647d;stroke-width:1.5;stroke-dasharray:6 4}.frame-label{fill:#93a2b8;font:10px system-ui,sans-serif}.edge{fill:none;stroke:#5b93ff;stroke-width:2}.edge.satisfied{stroke:#5d6b80;stroke-width:1.4;stroke-dasharray:5 4}.edge.cycle{stroke:#f07583;stroke-width:2;stroke-dasharray:6 3}.arrow{fill:#5b93ff}.arrow.satisfied{fill:#5d6b80}.arrow.cycle{fill:#f07583}.pulse{fill:none;stroke:#8fffe0;stroke-width:3;stroke-linecap:round;stroke-dasharray:1 24;animation:flow ${period}ms linear infinite}.node rect{stroke-width:1.5}.node text{fill:#f2f5fa;font:11px ui-monospace,monospace;text-anchor:middle;dominant-baseline:central}.node.doing rect{animation:breathe 1.3s ease-in-out infinite}.legend-label{fill:#d6deea;font:11px system-ui,sans-serif}.legend-note{fill:#aebbd0;font:11px system-ui,sans-serif}@keyframes breathe{50%{stroke-width:3}}@keyframes flow{to{stroke-dashoffset:-100}}@keyframes sweep{0%,100%{opacity:0;transform:translateX(-100%)}10%,35%{opacity:.18}60%{transform:translateX(120%)}}${animationKeyframes}@media(prefers-reduced-motion:reduce){.node,.node.doing rect,.pulse,.glow,.sweep{animation:none!important}.node{opacity:.2!important}.node.done{opacity:1!important}.pulse,.glow,.sweep{display:none}}
</style>`);
  parts.push(`<rect class="background" width="${width}" height="${height}"/>`);
  parts.push(`<text class="heading" x="${LEFT}" y="28">${xml(options.changeName ?? 'OpenSpec task graph')}</text>`);
  parts.push(`<text class="subheading" x="${LEFT}" y="48">${timeline.mode === 'replay' ? 'Replay' : 'Wave demo'} · ${graph.summary.deliveredLeafCount}/${graph.summary.leafCount} delivered leaves · ${layout.nodes.length} nodes · ${timeline.waves} waves · X = dependency wave</text>`);
  for (let wave = 0; wave <= maxWave; wave += 1) {
    const x = LEFT + wave * (NODE_WIDTH + COLUMN_GAP);
    const visibleCount = leavesByWave.get(wave)?.length ?? 0;
    const totalGroup = layout.waves.groups.find((group) => group.wave === wave);
    const hiddenCount = (totalGroup?.leafIds.length ?? 0) - visibleCount;
    const startableCount = (totalGroup?.startableLeafIds ?? []).filter((id) => visibleLeafIds.has(id)).length;
    parts.push(`<g class="wave-column"><rect class="column" x="${x - 10}" y="${COLUMN_HEADER_TOP}" width="${NODE_WIDTH + 20}" height="${Math.max(COLUMN_HEADER_HEIGHT, contentBottom - COLUMN_HEADER_TOP)}" rx="10"/>`);
    parts.push(`<text class="column-label" x="${x}" y="${COLUMN_HEADER_TOP + 13}">Wave ${wave}</text>`);
    const hiddenSuffix = hiddenCount > 0 ? ` · ${hiddenCount} hidden` : '';
    parts.push(`<text class="column-count" x="${x}" y="${COLUMN_HEADER_TOP + 27}">${visibleCount} ${visibleCount === 1 ? 'node' : 'nodes'} · ${startableCount} startable${hiddenSuffix}</text></g>`);
  }

  for (const node of layout.nodes.filter((item) => item.role === 'parent').reverse()) {
    const box = frameBoxFor(node);
    if (!box) continue;
    parts.push(`<g class="parent-frame"><rect class="frame" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="9"/>`);
    const hidden = node.hiddenDescendantCount ? ` · ${node.hiddenDescendantCount} hidden` : '';
    parts.push(`<text class="frame-label" x="${box.x + 7}" y="${box.y + 12}">${xml(node.position)}${hidden}</text></g>`);
  }
  for (const parent of collapsedParents) {
    const box = collapsedBoxes.get(parent.id);
    if (!box) continue;
    parts.push(`<g class="parent-frame"><rect class="frame" x="${box.x - FRAME_PAD_X}" y="${box.y - FRAME_PAD_Y - FRAME_HEAD}" width="${box.width + FRAME_PAD_X * 2}" height="${box.height + FRAME_PAD_Y * 2 + FRAME_HEAD}" rx="9"/>`);
    parts.push(`<text class="frame-label" x="${box.x}" y="${box.y - 6}">${xml(parent.position)} · ${parent.hiddenDescendantCount} hidden</text>`);
    parts.push(`<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="6" fill="#1b2331" stroke="#65758d" stroke-dasharray="5 4"/>`);
    parts.push(`<text x="${integer(box.x + box.width / 2)}" y="${integer(box.y + box.height / 2)}" fill="#f2f5fa" font="11px ui-monospace,monospace" text-anchor="middle" dominant-baseline="central">${xml(parent.position)}</text></g>`);
  }

  const edgePath = (depBox: Box, dependentBox: Box, edgeKey: string): { d: string; end: { x: number; y: number } } => {
    const startX = depBox.x + depBox.width;
    const startY = depBox.y + depBox.height / 2;
    const endX = dependentBox.x;
    const endY = dependentBox.y + dependentBox.height / 2;
    if (depBox.x === dependentBox.x) {
      if (depBox.y === dependentBox.y) {
        const loopX = depBox.x - 24;
        return {
          d: `M ${integer(depBox.x)} ${integer(startY)} C ${loopX} ${integer(startY - 24)} ${loopX} ${integer(endY + 24)} ${integer(endX)} ${integer(endY + 8)}`,
          end: { x: integer(endX), y: integer(endY + 8) },
        };
      }
      const channelX = depBox.x - COLUMN_GAP / 2;
      return {
        d: `M ${integer(depBox.x)} ${integer(startY)} H ${integer(channelX)} V ${integer(endY)} H ${integer(endX)}`,
        end: { x: integer(endX), y: integer(endY) },
      };
    }
    const sourceChannelX = depBox.x + depBox.width + COLUMN_GAP / 2;
    const targetChannelX = dependentBox.x - COLUMN_GAP / 2;
    const waveDistance = Math.round((dependentBox.x - depBox.x) / (NODE_WIDTH + COLUMN_GAP));
    if (waveDistance <= 1) {
      const channelX = (startX + endX) / 2;
      return {
        d: `M ${integer(startX)} ${integer(startY)} H ${integer(channelX)} V ${integer(endY)} H ${integer(endX)}`,
        end: { x: integer(endX), y: integer(endY) },
      };
    }
    const lane = laneByEdge.get(edgeKey) ?? 0;
    const laneY = ROUTING_BASE_Y + lane * ROUTING_LANE_GAP;
    return {
      d: `M ${integer(startX)} ${integer(startY)} H ${integer(sourceChannelX)} V ${integer(laneY)} H ${integer(targetChannelX)} V ${integer(endY)} H ${integer(endX)}`,
      end: { x: integer(endX), y: integer(endY) },
    };
  };

  for (const edge of visibleEdges) {
    const dependencyId = edge.toTaskId;
    const dependentId = edge.fromTaskId;
    const depBox = leafBoxes.get(dependencyId);
    const dependentBox = leafBoxes.get(dependentId);
    if (!depBox || !dependentBox) continue;
    const dependencyNode = graphById.get(dependencyId);
    const waveNode = layout.waves.byTaskId.get(dependentId);
    const satisfied = dependencyNode?.delivery.closed === true;
    const cyclic = waveNode?.cycle === true && waveOf(dependencyId) === waveOf(dependentId);
    const edgeKey = `${dependentId}->${dependencyId}`;
    const { d, end } = edgePath(depBox, dependentBox, edgeKey);
    const cls = cyclic ? 'edge cycle' : satisfied ? 'edge satisfied' : 'edge';
    const arrowCls = cyclic ? 'arrow cycle' : satisfied ? 'arrow satisfied' : 'arrow';
    parts.push(`<path class="${cls}" d="${d}"/>`);
    parts.push(`<path class="pulse" d="${d}" style="animation-delay:-${timeline.steps[timelineIndex.get(dependentId) ?? 0]?.atMs ?? 0}ms"/>`);
    parts.push(`<polygon class="${arrowCls}" points="${integer(end.x - 8)},${integer(end.y - 4)} ${integer(end.x - 8)},${integer(end.y + 4)} ${integer(end.x)},${integer(end.y)}"/>`);
  }

  for (const node of visibleLeafLayouts) {
    const box = leafBoxes.get(node.id);
    if (!box) continue;
    const source = graphById.get(node.id)!;
    const state = STATE_STYLE[node.state];
    const delay = timelineIndex.has(node.id) ? 0 : -period;
    const cls = source.materializedState === 'DOING' ? 'node doing' : source.materializedState === 'DONE' ? 'node done' : 'node';
    const index = layout.nodes.findIndex((item) => item.id === node.id);
    parts.push(`<g class="${cls}" style="animation:light-${index} ${period}ms linear infinite;animation-delay:${delay}ms;opacity:${source.materializedState === 'DONE' ? 1 : 0.2}">`);
    parts.push(`<ellipse class="glow" style="animation:glow-${index} ${period}ms linear infinite;animation-delay:${delay}ms" cx="${integer(box.x + box.width / 2)}" cy="${integer(box.y + box.height / 2)}" rx="60" ry="28" fill="url(#nodeGlow)"/>`);
    const stroke = layout.waves.byTaskId.get(node.id)?.cycle ? '#f07583' : state.stroke;
    parts.push(`<rect x="${integer(box.x)}" y="${integer(box.y)}" width="${box.width}" height="${box.height}" rx="6" fill="${state.fill}" stroke="${stroke}"/>`);
    parts.push(`<text x="${integer(box.x + box.width / 2)}" y="${integer(box.y + box.height / 2)}">${xml(node.position)}</text>`);
    parts.push('</g>');
  }

  const legendY = height - LEGEND_HEIGHT + 20;
  parts.push(`<text class="legend-note" x="${LEFT}" y="${legendY}">Node labels are task positions only · X = dependency wave (left starts first) · arrows: prerequisite → dependent</text>`);
  const legendStates = Object.entries(STATE_STYLE) as [OrgTaskGraphNode['materializedState'], (typeof STATE_STYLE)[OrgTaskGraphNode['materializedState']]][];
  legendStates.forEach(([, state], index) => {
    const x = LEFT + (index % 3) * 210;
    const y = legendY + 22 + Math.floor(index / 3) * 20;
    parts.push(`<rect x="${x}" y="${y - 9}" width="12" height="12" rx="3" fill="${state.fill}" stroke="${state.stroke}"/>`);
    parts.push(`<text class="legend-label" x="${x + 18}" y="${y}">${xml(state.label)}</text>`);
  });
  parts.push(`<text class="legend-note" x="${LEFT}" y="${legendY + 70}">Dashed frames = parent containment (indent/group only, never an X shift) · dashed grey arrows = satisfied dependency · red arrows = cycle</text>`);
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
