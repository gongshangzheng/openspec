import type { MergedGraphSnapshot, MergedSnapshotNode } from '../contract/index.js';
import { genericSlotContent, iconFor, labelFor, resolveIconMap } from '../host/index.js';

type HostIconOverrides = NonNullable<Parameters<typeof resolveIconMap>[0]>;
type HostIconMap = ReturnType<typeof resolveIconMap>;

export interface LaneGroup {
  readonly lane: string;
  readonly nodes: readonly MergedSnapshotNode[];
}

export interface LanesViewProps {
  readonly snapshot: MergedGraphSnapshot;
  readonly iconOverrides?: HostIconOverrides;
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

function laneOf(node: MergedSnapshotNode): string {
  const lane = node.data?.lane;
  return typeof lane === 'string' && lane.length > 0 ? lane : node.kind;
}

export function groupNodesByLane(snapshot: MergedGraphSnapshot): readonly LaneGroup[] {
  const grouped = new Map<string, MergedSnapshotNode[]>();
  for (const node of snapshot.nodes) {
    const lane = laneOf(node);
    const list = grouped.get(lane);
    if (list) list.push(node);
    else grouped.set(lane, [node]);
  }
  return [...grouped.entries()].map(([lane, nodes]) => ({ lane, nodes }));
}

export function LanesView({ snapshot, iconOverrides }: LanesViewProps) {
  const iconMap = resolveIconMap(iconOverrides);
  const groups = groupNodesByLane(snapshot);
  if (groups.length === 0) {
    const empty = genericSlotContent.empty;
    return (
      <div className="ltg-view ltg-view--lanes ltg-empty-panel" data-testid="lanes-empty-state">
        <h3>{empty?.title}</h3>
        <p>{empty?.detail}</p>
      </div>
    );
  }
  const laneIcon = iconFor(iconMap, 'groupMode', 'lane');
  return (
    <div className="ltg-view ltg-view--lanes" data-testid="lanes-view">
      {groups.map((group) => (
        <section key={group.lane} className="ltg-lane" data-testid={`lane-${group.lane}`}>
          <h3 className="ltg-lane-heading">
            {laneIcon} {group.lane}
          </h3>
          <ul className="ltg-lane-list">
            {group.nodes.map((node) => {
              const status = statusDisplay(node, iconMap);
              return (
                <li key={node.id} className="ltg-node-card" data-testid={`lane-node-${node.id}`}>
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
