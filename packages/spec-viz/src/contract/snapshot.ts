import type { ResearchGraphsPayload } from './research.js';

export const SNAPSHOT_SCHEMA_VERSION = 1;

export interface ChangeIdentity {
  readonly id: string;
  readonly title: string;
}

export interface SnapshotNode {
  readonly id: string;
  readonly parentId?: string;
  readonly kind: string;
  readonly title: string;
  readonly status?: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface SnapshotEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly label?: string;
  readonly status?: string;
}

export interface ModelGraphNode {
  readonly id: string;
  readonly label: string;
  readonly kind?: string;
  readonly text?: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface ModelGraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind?: string;
  readonly label?: string;
}

export interface ModelGraph {
  readonly id: string;
  readonly kind: string;
  readonly title?: string;
  readonly nodes: readonly ModelGraphNode[];
  readonly edges: readonly ModelGraphEdge[];
}

export interface GraphSnapshot {
  readonly schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  readonly change: ChangeIdentity;
  readonly revision: string;
  readonly nodes: readonly SnapshotNode[];
  readonly edges: readonly SnapshotEdge[];
  readonly graphs?: readonly ModelGraph[];
  readonly research?: ResearchGraphsPayload;
}
