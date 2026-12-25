import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'yaml';
import { z } from 'zod';
import { isKebabId } from '../id.js';
import { ChangeMetadataSchema } from './schema.js';

export function canonicalId(value: string): string {
  return value.toLowerCase();
}

export const LIFECYCLE_METADATA_FILENAME = '.tspec.yaml';
export const LEGACY_METADATA_FILENAME = '.openspec.yaml';

export const CHANGE_LIFECYCLE_STATES = [
  'planning',
  'active',
  'aborted',
  'completed',
  'cancelled',
] as const;

export type ChangeLifecycleState = (typeof CHANGE_LIFECYCLE_STATES)[number];

const LifecycleStateSchema = z.enum(CHANGE_LIFECYCLE_STATES, {
  error: (issue) =>
    typeof issue.input !== 'string'
      ? 'state must be a string (expected one of: ' + CHANGE_LIFECYCLE_STATES.join(', ') + ')'
      : 'Invalid state \'' + issue.input + '\' (expected one of: ' + CHANGE_LIFECYCLE_STATES.join(', ') + ')',
});

const LifecycleMetadataSchema = ChangeMetadataSchema.extend({
    id: z.string().uuid(),
    slug: z
      .string()
      .refine(isKebabId, {
        message:
          'slug must be kebab-case with lowercase letters, numbers, and single hyphen separators',
      }),
    state: LifecycleStateSchema,
    created: ChangeMetadataSchema.shape.created.unwrap(),
    depends_on: z.array(z.string().uuid()).optional(),
  })
  .strict();

export type ChangeLifecycleMetadata = z.infer<typeof LifecycleMetadataSchema>;

export type ChangeLifecycleMetadataStatus =
  | { kind: 'valid'; path: string; metadata: ChangeLifecycleMetadata }
  | { kind: 'missing'; path: string }
  | { kind: 'invalid'; path: string; problems: string[] };

function collectProblems(parsed: z.ZodError, raw: unknown): string[] {
  const problems = parsed.issues.map(
    (issue) => '[' + (issue.path.join('.') || 'document') + '] ' + issue.message
  );
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const keys = Object.keys(raw as Record<string, unknown>);
    const declared = LifecycleMetadataSchema.keyof().options as string[];
    const unknown = keys.filter((key) => !declared.includes(key));
    if (unknown.length > 0) {
      problems.unshift('unknown keys: ' + unknown.join(', '));
    }
  }
  return problems;
}

export function readChangeLifecycleMetadata(
  changeDir: string
): ChangeLifecycleMetadataStatus {
  const metaPath = path.join(changeDir, LIFECYCLE_METADATA_FILENAME);
  if (!fs.existsSync(metaPath)) {
    return { kind: 'missing', path: metaPath };
  }

  const legacyPath = path.join(changeDir, LEGACY_METADATA_FILENAME);
  if (fs.existsSync(legacyPath)) {
    return {
      kind: 'invalid',
      path: metaPath,
      problems: [
        'both ' +
          LIFECYCLE_METADATA_FILENAME +
          ' and legacy ' +
          LEGACY_METADATA_FILENAME +
          ' are present; resolve the duplication before reading lifecycle state',
      ],
    };
  }

  let content: string;
  try {
    content = fs.readFileSync(metaPath, 'utf-8');
  } catch (err) {
    return {
      kind: 'invalid',
      path: metaPath,
      problems: ['unreadable: ' + (err instanceof Error ? err.message : String(err))],
    };
  }

  let parsed: unknown;
  try {
    parsed = yaml.parse(content);
  } catch (err) {
    return {
      kind: 'invalid',
      path: metaPath,
      problems: ['invalid YAML: ' + (err instanceof Error ? err.message : String(err))],
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'invalid', path: metaPath, problems: ['metadata must be a YAML mapping'] };
  }

  const result = LifecycleMetadataSchema.safeParse(parsed);
  if (!result.success) {
    return { kind: 'invalid', path: metaPath, problems: collectProblems(result.error, parsed) };
  }
  return { kind: 'valid', path: metaPath, metadata: result.data };
}

export interface ChangeSnapshotInput {
  changeDir: string;
  status: ChangeLifecycleMetadataStatus;
}

export interface ChangeSnapshotEntry {
  changeDir: string;
  slug: string;
  id: string;
  state: ChangeLifecycleState;
  metadata: ChangeLifecycleMetadata;
}

export interface ChangeSnapshot {
  /**
   * UUID keys are lowercase; use canonicalId for direct lookups.
   */
  bySlug: Map<string, ChangeSnapshotEntry>;
  byId: Map<string, ChangeSnapshotEntry>;
  conflicts: string[];
  conflictedIds: Set<string>;
}

export function buildChangeSnapshot(inputs: ChangeSnapshotInput[]): ChangeSnapshot {
  const snapshot: ChangeSnapshot = { bySlug: new Map(), byId: new Map(), conflicts: [], conflictedIds: new Set() };
  const entries: ChangeSnapshotEntry[] = [];
  const ids = new Map<string, ChangeSnapshotEntry[]>();
  const slugs = new Map<string, ChangeSnapshotEntry[]>();
  for (const { changeDir, status } of inputs) {
    if (status.kind !== 'valid') continue;
    const metadata = status.metadata;
    const entry = { changeDir, id: metadata.id, slug: metadata.slug, state: metadata.state, metadata };
    entries.push(entry);
    const id = canonicalId(entry.id);
    ids.set(id, [...(ids.get(id) ?? []), entry]);
    slugs.set(entry.slug, [...(slugs.get(entry.slug) ?? []), entry]);
  }
  for (const [label, groups] of [['id', ids], ['slug', slugs]] as const) {
    for (const [key, group] of groups) {
      if (group.length < 2) continue;
      snapshot.conflicts.push(`duplicate ${label} '${key}' in ${group.map((entry) => entry.changeDir).sort().join(', ')}`);
      for (const entry of group) snapshot.conflictedIds.add(canonicalId(entry.id));
    }
  }
  snapshot.conflicts.sort();
  for (const entry of entries) {
    if (snapshot.conflictedIds.has(canonicalId(entry.id))) continue;
    snapshot.byId.set(canonicalId(entry.id), entry);
    snapshot.bySlug.set(entry.slug, entry);
  }
  return snapshot;
}

export type DependencyOutcome =
  | { kind: 'satisfied'; upstream: ChangeSnapshotEntry }
  | { kind: 'blocked'; upstream: ChangeSnapshotEntry }
  | { kind: 'dangling'; id: string }
  | { kind: 'conflict'; id: string };

export function resolveDependency(
  snapshot: ChangeSnapshot,
  dependsOnId: string
): DependencyOutcome {
  if (snapshot.conflictedIds.has(canonicalId(dependsOnId))) {
    return { kind: 'conflict', id: dependsOnId };
  }
  const upstream = snapshot.byId.get(canonicalId(dependsOnId));
  if (!upstream) {
    return { kind: 'dangling', id: dependsOnId };
  }
  return upstream.state === 'completed'
    ? { kind: 'satisfied', upstream }
    : { kind: 'blocked', upstream };
}

export function isUuid(value: string): boolean {
  return z.string().uuid().safeParse(value).success;
}
