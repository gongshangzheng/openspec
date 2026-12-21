import type { MergedGraphSnapshot, MergedSnapshotNode } from '../contract/index.js';
import { genericSlotContent, iconFor, labelFor, resolveIconMap } from '../host/index.js';

type HostIconOverrides = NonNullable<Parameters<typeof resolveIconMap>[0]>;
type HostIconMap = ReturnType<typeof resolveIconMap>;

export interface WaveGroup {
  readonly wave: number;
  readonly nodes: readonly MergedSnapshotNode[];
}

export interface WavesViewProps {
  readonly snapshot: MergedGraphSnapshot;
  readonly iconOverrides?: HostIconOverrides;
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

function computeWaveNumbers(snapshot: MergedGraphSnapshot): Map<string, number> {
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

function isWaveNode(node: MergedSnapshotNode): boolean {
  return node.kind === 'task' || node.kind === 'leaf';
}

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

export function groupNodesByWave(snapshot: MergedGraphSnapshot): readonly WaveGroup[] {
  const candidates = snapshot.nodes.filter(isWaveNode);
  const nodes = candidates.length > 0 ? candidates : snapshot.nodes;
  const waves = computeWaveNumbers(snapshot);
  const grouped = new Map<number, MergedSnapshotNode[]>();
  for (const node of nodes) {
    const wave = waves.get(node.id) ?? 1;
    const list = grouped.get(wave);
    if (list) list.push(node);
    else grouped.set(wave, [node]);
  }
  return [...grouped.entries()]
    .sort(([left], [right]) => left - right)
    .map(([wave, groupNodes]) => ({ wave, nodes: groupNodes }));
}

export function WavesView({ snapshot, iconOverrides }: WavesViewProps) {
  const iconMap = resolveIconMap(iconOverrides);
  const groups = groupNodesByWave(snapshot);
  if (groups.length === 0) {
    const empty = genericSlotContent.empty;
    return (
      <div className="ltg-view ltg-view--waves ltg-empty-panel" data-testid="waves-empty-state">
        <h3>{empty?.title}</h3>
        <p>{empty?.detail}</p>
      </div>
    );
  }
  const waveIcon = iconFor(iconMap, 'groupMode', 'wave');
  return (
    <div className="ltg-view ltg-view--waves" data-testid="waves-view">
      {groups.map((group) => (
        <section key={group.wave} className="ltg-wave" data-testid={`wave-${group.wave}`}>
          <h3 className="ltg-wave-heading">
            {waveIcon} Wave {group.wave}
          </h3>
          <ul className="ltg-wave-list">
            {group.nodes.map((node) => {
              const status = statusDisplay(node, iconMap);
              return (
                <li key={node.id} className="ltg-node-card" data-testid={`wave-node-${node.id}`}>
                  <span className="ltg-node-title">{node.title}</span>
                  {status && <span className="ltg-node-status">{status}</span>}
                  {node.runtime?.waitReason && <span className="ltg-node-wait">{node.runtime.waitReason}</span>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
