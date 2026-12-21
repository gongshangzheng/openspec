import { useMemo } from 'react';
import { ReactFlow } from '@xyflow/react';
import type { Edge, Node } from '@xyflow/react';
import type { MergedGraphSnapshot, MergedSnapshotNode } from '../contract/index.js';
import { genericSlotContent, iconFor, labelFor, resolveIconMap } from '../host/index.js';

type HostIconOverrides = NonNullable<Parameters<typeof resolveIconMap>[0]>;
type HostIconMap = ReturnType<typeof resolveIconMap>;

export type TaskFlowMode = 'tree' | 'dependencies' | 'execution' | 'evolution';

export interface TaskFlowOptions {
  readonly mode?: TaskFlowMode;
  readonly iconOverrides?: HostIconOverrides;
}

export interface TaskFlowModel {
  readonly nodes: Node[];
  readonly edges: Edge[];
}

export interface TasksViewProps {
  readonly snapshot: MergedGraphSnapshot;
  readonly mode?: TaskFlowMode;
  readonly iconOverrides?: HostIconOverrides;
}

const COLUMN_WIDTH = 300;
const ROW_HEIGHT = 128;
const ORIGIN = 32;

function statusDisplay(node: MergedSnapshotNode, iconMap: HostIconMap): string {
  const runtimeState = node.runtime?.state;
  if (runtimeState) {
    const key = runtimeState.toLowerCase();
    return `${iconFor(iconMap, 'nodeStatus', key)} ${labelFor('nodeStatus', key)}`;
  }
  if (node.status) {
    const key = node.status.toLowerCase();
    return `${iconFor(iconMap, 'taskStatus', key)} ${labelFor('taskStatus', key)}`;
  }
  return '';
}

function dependencyMap(snapshot: MergedGraphSnapshot): Map<string, Set<string>> {
  const dependencies = new Map<string, Set<string>>();
  const add = (nodeId: string, dependencyId: string) => {
    if (nodeId === dependencyId) return;
    const existing = dependencies.get(nodeId);
    if (existing) existing.add(dependencyId);
    else dependencies.set(nodeId, new Set([dependencyId]));
  };
  for (const node of snapshot.nodes) {
    const declared = node.data?.dependsOn;
    if (!Array.isArray(declared)) continue;
    for (const dependency of declared) {
      if (typeof dependency === 'string') add(node.id, dependency);
    }
  }
  for (const edge of snapshot.edges) {
    if (edge.kind === 'dependency') add(edge.to, edge.from);
  }
  return dependencies;
}

function computeWaves(snapshot: MergedGraphSnapshot): Map<string, number> {
  const nodeIds = new Set(snapshot.nodes.map((node) => node.id));
  const dependencies = dependencyMap(snapshot);
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const waveOf = (id: string): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 1;
    visiting.add(id);
    const prerequisites = [...(dependencies.get(id) ?? [])].filter(
      (dependency) => nodeIds.has(dependency) && dependency !== id
    );
    const wave = prerequisites.length === 0 ? 1 : Math.max(...prerequisites.map(waveOf)) + 1;
    visiting.delete(id);
    memo.set(id, wave);
    return wave;
  };
  for (const node of snapshot.nodes) waveOf(node.id);
  return memo;
}

function treePositions(snapshot: MergedGraphSnapshot): Map<string, { x: number; y: number }> {
  const nodeIds = new Set(snapshot.nodes.map((node) => node.id));
  const children = new Map<string, string[]>();
  const addChild = (parentId: string, childId: string) => {
    const list = children.get(parentId);
    if (list) {
      if (!list.includes(childId)) list.push(childId);
    } else {
      children.set(parentId, [childId]);
    }
  };
  for (const node of snapshot.nodes) {
    if (node.parentId && nodeIds.has(node.parentId)) addChild(node.parentId, node.id);
  }
  for (const edge of snapshot.edges) {
    if (edge.kind === 'tree' && nodeIds.has(edge.from) && nodeIds.has(edge.to)) addChild(edge.from, edge.to);
  }
  const positions = new Map<string, { x: number; y: number }>();
  const seen = new Set<string>();
  let row = 0;
  const walk = (id: string, depth: number): number => {
    const kids = (children.get(id) ?? []).filter((childId) => !seen.has(childId));
    if (kids.length === 0 || seen.has(id)) {
      const y = ORIGIN + row * ROW_HEIGHT;
      row += 1;
      positions.set(id, { x: ORIGIN + depth * COLUMN_WIDTH, y });
      return y;
    }
    seen.add(id);
    const childYs = kids.map((childId) => walk(childId, depth + 1));
    const y = ((childYs[0] ?? ORIGIN) + (childYs[childYs.length - 1] ?? ORIGIN)) / 2;
    positions.set(id, { x: ORIGIN + depth * COLUMN_WIDTH, y });
    return y;
  };
  const roots = snapshot.nodes.filter((node) => !node.parentId || !nodeIds.has(node.parentId));
  for (const root of roots) {
    if (!seen.has(root.id)) walk(root.id, 0);
  }
  for (const node of snapshot.nodes) {
    if (!positions.has(node.id)) {
      positions.set(node.id, { x: ORIGIN, y: ORIGIN + row * ROW_HEIGHT });
      row += 1;
    }
  }
  return positions;
}

function wavePositions(
  snapshot: MergedGraphSnapshot,
  waves: Map<string, number>
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  const rows = new Map<number, number>();
  const ordered = [...snapshot.nodes].sort((left, right) => {
    const waveDelta = (waves.get(left.id) ?? 1) - (waves.get(right.id) ?? 1);
    return waveDelta !== 0 ? waveDelta : snapshot.nodes.indexOf(left) - snapshot.nodes.indexOf(right);
  });
  for (const node of ordered) {
    const wave = waves.get(node.id) ?? 1;
    const row = rows.get(wave) ?? 0;
    rows.set(wave, row + 1);
    positions.set(node.id, { x: ORIGIN + (wave - 1) * COLUMN_WIDTH, y: ORIGIN + row * ROW_HEIGHT });
  }
  return positions;
}

function nodeLabel(node: MergedSnapshotNode, mode: TaskFlowMode, iconMap: HostIconMap): string {
  const status = statusDisplay(node, iconMap);
  const prefix = status ? `${status} ` : '';
  const base = `${prefix}${node.title}`;
  if (mode === 'execution' && node.runtime?.waitReason) return `${base} - ${node.runtime.waitReason}`;
  if (mode === 'evolution') {
    const timeline = node.runtime?.timeline;
    const latest = timeline && timeline.length > 0 ? timeline[timeline.length - 1] : undefined;
    if (latest) return `${base} - ${latest.kind}`;
  }
  return base;
}

export function buildTaskFlow(snapshot: MergedGraphSnapshot, options: TaskFlowOptions = {}): TaskFlowModel {
  const mode = options.mode ?? 'tree';
  const iconMap = resolveIconMap(options.iconOverrides);
  const waves = computeWaves(snapshot);
  const positions = mode === 'tree' ? treePositions(snapshot) : wavePositions(snapshot, waves);
  const nodes: Node[] = snapshot.nodes.map((node) => ({
    id: node.id,
    position: positions.get(node.id) ?? { x: ORIGIN, y: ORIGIN },
    data: { label: nodeLabel(node, mode, iconMap) },
    className: `ltg-node ltg-node--${node.kind}`
  }));
  const nodeIds = new Set(snapshot.nodes.map((node) => node.id));
  const allowedKinds =
    mode === 'tree' ? new Set(['tree']) : mode === 'dependencies' ? new Set(['dependency']) : undefined;
  const edges: Edge[] = snapshot.edges
    .filter((edge) => !allowedKinds || allowedKinds.has(edge.kind))
    .map((edge) => ({
      id: edge.id,
      source: edge.from,
      target: edge.to,
      label: edge.label,
      animated: edge.kind === 'dependency' && edge.status === 'pending',
      className: `ltg-edge ltg-edge--${edge.kind}`
    }));
  if (mode === 'tree' && !snapshot.edges.some((edge) => edge.kind === 'tree')) {
    for (const node of snapshot.nodes) {
      if (!node.parentId || !nodeIds.has(node.parentId)) continue;
      edges.push({
        id: `tree:${node.parentId}->${node.id}`,
        source: node.parentId,
        target: node.id,
        className: 'ltg-edge ltg-edge--tree'
      });
    }
  }
  return { nodes, edges };
}

export function TasksView({ snapshot, mode = 'tree', iconOverrides }: TasksViewProps) {
  const flow = useMemo(() => buildTaskFlow(snapshot, { mode, iconOverrides }), [snapshot, mode, iconOverrides]);
  if (snapshot.nodes.length === 0) {
    const empty = genericSlotContent.empty;
    return (
      <div className="ltg-view ltg-view--tasks ltg-empty-panel" data-testid="tasks-empty-state">
        <h3>{empty?.title}</h3>
        <p>{empty?.detail}</p>
      </div>
    );
  }
  return (
    <div className="ltg-view ltg-view--tasks" data-testid="tasks-view" data-view={mode}>
      <ReactFlow
        nodes={flow.nodes}
        edges={flow.edges}
        fitView
        nodesConnectable={false}
        proOptions={{ hideAttribution: true }}
      />
    </div>
  );
}
