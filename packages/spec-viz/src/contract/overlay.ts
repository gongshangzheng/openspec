import type { ChangeIdentity, GraphSnapshot, SnapshotNode } from './snapshot.js';

export const OVERLAY_SCHEMA_VERSION = 1;

export interface RuntimeTimelineEvent {
  readonly at: string;
  readonly kind: string;
  readonly message?: string;
}

export interface NodeRuntimeFacts {
  readonly state?: string;
  readonly waitReason?: string;
  readonly admissionBlock?: string;
  readonly assignment?: string;
  readonly evidence?: readonly string[];
  readonly timeline?: readonly RuntimeTimelineEvent[];
  readonly conflicts?: readonly string[];
}

export interface GraphOverlay {
  readonly schemaVersion: typeof OVERLAY_SCHEMA_VERSION;
  readonly change: ChangeIdentity;
  readonly baseRevision: string;
  readonly producedAt: string;
  readonly nodes: Readonly<Record<string, NodeRuntimeFacts>>;
}

export interface MergedSnapshotNode extends SnapshotNode {
  readonly runtime?: NodeRuntimeFacts;
}

export interface MergedGraphSnapshot extends Omit<GraphSnapshot, 'nodes'> {
  readonly nodes: readonly MergedSnapshotNode[];
}
