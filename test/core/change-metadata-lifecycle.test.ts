import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import * as yaml from 'yaml';
import {
  LIFECYCLE_METADATA_FILENAME,
  CHANGE_LIFECYCLE_STATES,
  readChangeLifecycleMetadata,
  canonicalId,
  buildChangeSnapshot,
  resolveDependency,
  type ChangeLifecycleMetadataStatus,
  type ChangeSnapshotInput,
} from '../../src/core/change-metadata/lifecycle.js';

const UPSTREAM_ID = '018f47e2-8c32-7ab1-920a-5d4823918c24';
const DOWNSTREAM_ID = '018f47e2-8c32-7ab1-920a-5d4823918c23';
const THIRD_ID = '018f47e2-8c32-7ab1-920a-5d4823918c25';

function metadataFor(overrides: Record<string, unknown>): string {
  return yamlFor({
    id: UPSTREAM_ID,
    slug: 'upstream-change',
    state: 'planning',
    created: '2026-12-24',
    schema: 'spec-driven-org',
    ...overrides,
  });
}

function yamlFor(body: Record<string, unknown>): string {
  return yaml.stringify(body);
}

describe('readChangeLifecycleMetadata', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-lifecycle-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('reports missing when no metadata file exists', async () => {
    const status = readChangeLifecycleMetadata(dir);
    expect(status.kind).toBe('missing');
    expect(status.path).toMatch(/\.tspec\.yaml$/);
  });

  it('does not infer state from a legacy-only file', async () => {
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'state: active\n');
    expect(readChangeLifecycleMetadata(dir).kind).toBe('missing');
  });

  it('requires created', async () => {
    const data = yaml.parse(metadataFor({}));
    delete data.created;
    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), yaml.stringify(data));
    expect(readChangeLifecycleMetadata(dir).kind).toBe('invalid');
  });

  it('reads valid metadata with dependencies and preserved declared extras', async () => {
    await fs.writeFile(
      path.join(dir, LIFECYCLE_METADATA_FILENAME),
      metadataFor({
        id: DOWNSTREAM_ID,
        slug: 'audio-attention',
        depends_on: [UPSTREAM_ID],
        quick: true,
        skip_specs: true,
        task_model: 'workflow-v1',
        retire_capabilities: true,
        goal: 'Ship',
        review_contract: true,
        requirement_refs: [{ id: THIRD_ID, version: 'v1' }],
      })
    );
    const status = readChangeLifecycleMetadata(dir);
    expect(status.kind).toBe('valid');
    if (status.kind === 'valid') {
      expect(status.metadata).toEqual({
        id: DOWNSTREAM_ID,
        slug: 'audio-attention',
        state: 'planning',
        created: '2026-12-24',
        schema: 'spec-driven-org',
        depends_on: [UPSTREAM_ID],
        quick: true,
        skip_specs: true,
        task_model: 'workflow-v1',
        retire_capabilities: true,
        goal: 'Ship',
        review_contract: true,
        requirement_refs: [{ id: THIRD_ID, version: 'v1' }],
      });
    }
  });

  it('rejects invalid values for inherited declared fields', async () => {
    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), metadataFor({ task_model: 'tree-v9' }));
    expect(readChangeLifecycleMetadata(dir).kind).toBe('invalid');

    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), metadataFor({ skip_specs: 'yes' }));
    expect(readChangeLifecycleMetadata(dir).kind).toBe('invalid');

    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), metadataFor({ requirement_refs: [{ id: 'nope', version: 'v1' }] }));
    const refs = readChangeLifecycleMetadata(dir);
    expect(refs.kind).toBe('invalid');
    if (refs.kind === 'invalid') {
      expect(refs.problems.join(' ')).toContain('requirement_refs');
    }
  });

  it('reports a conflict when the legacy file sits next to .tspec.yaml', async () => {
    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), metadataFor({ id: DOWNSTREAM_ID }));
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\ncreated: 2026-01-01\n');
    const status = readChangeLifecycleMetadata(dir);
    expect(status.kind).toBe('invalid');
    if (status.kind === 'invalid') {
      expect(status.problems.join(' ')).toContain('.openspec.yaml');
    }
  });

  it('accepts every declared lifecycle state and rejects unknown states', async () => {
    for (const state of CHANGE_LIFECYCLE_STATES) {
      await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), metadataFor({ state }));
      expect(readChangeLifecycleMetadata(dir).kind).toBe('valid');
    }
    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), metadataFor({ state: 'archived' }));
    const status = readChangeLifecycleMetadata(dir);
    expect(status.kind).toBe('invalid');
    if (status.kind === 'invalid') {
      expect(status.problems.join(' ')).toContain('archived');
    }
  });

  it('rejects a non-UUID id as invalid, not missing', async () => {
    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), metadataFor({ id: 'not-a-uuid' }));
    const status = readChangeLifecycleMetadata(dir);
    expect(status.kind).toBe('invalid');
    if (status.kind === 'invalid') {
      expect(status.problems.join(' ')).toContain('id');
    }
  });

  it('rejects a non-kebab slug', async () => {
    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), metadataFor({ slug: 'Audio_Attention' }));
    const status = readChangeLifecycleMetadata(dir);
    expect(status.kind).toBe('invalid');
    if (status.kind === 'invalid') {
      expect(status.problems.join(' ')).toContain('slug');
    }
  });

  it('rejects a bad created date and a malformed depends_on entry', async () => {
    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), metadataFor({ created: '2026/12/24' }));
    const badDate = readChangeLifecycleMetadata(dir);
    expect(badDate.kind).toBe('invalid');

    await fs.writeFile(
      path.join(dir, LIFECYCLE_METADATA_FILENAME),
      metadataFor({ depends_on: ['also-not-a-uuid'] })
    );
    const badDep = readChangeLifecycleMetadata(dir);
    expect(badDep.kind).toBe('invalid');
    if (badDep.kind === 'invalid') {
      expect(badDep.problems.join(' ')).toContain('depends_on');
    }
  });

  it('rejects unknown keys instead of ignoring them silently', async () => {
    await fs.writeFile(
      path.join(dir, LIFECYCLE_METADATA_FILENAME),
      metadataFor({ state: 'planning', legacy_state: 'active' })
    );
    const status = readChangeLifecycleMetadata(dir);
    expect(status.kind).toBe('invalid');
    if (status.kind === 'invalid') {
      expect(status.problems.join(' ')).toContain('legacy_state');
    }
  });

  it('rejects unparseable YAML and non-mapping documents', async () => {
    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), 'id: [unclosed');
    expect(readChangeLifecycleMetadata(dir).kind).toBe('invalid');

    await fs.writeFile(path.join(dir, LIFECYCLE_METADATA_FILENAME), '- just\n- a\n- list\n');
    const status = readChangeLifecycleMetadata(dir);
    expect(status.kind).toBe('invalid');
    if (status.kind === 'invalid') {
      expect(status.problems[0]).toContain('mapping');
    }
  });
});

describe('filesystem snapshot conflicts', () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-snapshot-')); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('excludes all conflicting identities in either order and preserves unrelated dependencies', async () => {
    const definitions = [
      { id: UPSTREAM_ID, slug: 'alpha', state: 'completed' },
      { id: UPSTREAM_ID.toUpperCase(), slug: 'beta', state: 'active' },
      { id: THIRD_ID, slug: 'gamma', state: 'active', depends_on: [DOWNSTREAM_ID] },
      { id: DOWNSTREAM_ID, slug: 'delta', state: 'completed' },
    ];
    const inputs = await Promise.all(definitions.map(async (data, index) => {
      const changeDir = path.join(dir, String(index));
      await fs.mkdir(changeDir);
      await fs.writeFile(path.join(changeDir, LIFECYCLE_METADATA_FILENAME), metadataFor(data));
      return { changeDir, status: readChangeLifecycleMetadata(changeDir) };
    }));
    for (const order of [inputs, [...inputs].reverse()]) {
      const snapshot = buildChangeSnapshot(order);
      expect(resolveDependency(snapshot, UPSTREAM_ID).kind).toBe('conflict');
      expect(snapshot.bySlug.has('alpha')).toBe(false);
      expect(snapshot.bySlug.has('beta')).toBe(false);
      expect(snapshot.bySlug.get('gamma')?.metadata.depends_on).toEqual([DOWNSTREAM_ID]);
      expect(resolveDependency(snapshot, DOWNSTREAM_ID).kind).toBe('satisfied');
    }
  });

  it('excludes every member of overlapping slug and UUID conflicts', async () => {
    const definitions = [
      { id: UPSTREAM_ID, slug: 'same', state: 'active' },
      { id: DOWNSTREAM_ID, slug: 'same', state: 'completed' },
      { id: DOWNSTREAM_ID, slug: 'other', state: 'completed' },
      { id: THIRD_ID, slug: 'same', state: 'completed' },
    ];
    const inputs = await Promise.all(definitions.map(async (data, index) => {
      const changeDir = path.join(dir, String(index));
      await fs.mkdir(changeDir);
      await fs.writeFile(path.join(changeDir, LIFECYCLE_METADATA_FILENAME), metadataFor(data));
      return { changeDir, status: readChangeLifecycleMetadata(changeDir) };
    }));
    for (const order of [inputs, [...inputs].reverse()]) {
      const snapshot = buildChangeSnapshot(order);
      expect(snapshot.byId.size).toBe(0);
      expect(snapshot.bySlug.size).toBe(0);
      for (const id of [UPSTREAM_ID, DOWNSTREAM_ID, THIRD_ID]) {
        expect(resolveDependency(snapshot, id).kind).toBe('conflict');
      }
      expect(snapshot.conflicts).toHaveLength(2);
    }
  });
});

describe('buildChangeSnapshot and resolveDependency', () => {
  function entry(changeDir: string): ChangeLifecycleMetadataStatus {
    return {
      kind: 'valid',
      path: path.join(changeDir, LIFECYCLE_METADATA_FILENAME),
      metadata: {
        id: DOWNSTREAM_ID,
        slug: 'audio-attention',
        state: 'active',
        created: '2026-12-24',
        schema: 'spec-driven-org',
      },
    };
  }

  function statusWith(
    changeDir: string,
    overrides: Partial<Extract<ChangeLifecycleMetadataStatus, { kind: 'valid' }>['metadata']>
  ): ChangeSnapshotInput {
    const base = entry(changeDir);
    if (base.kind !== 'valid') {
      throw new Error('fixture must be valid');
    }
    return {
      changeDir,
      status: {
        kind: 'valid',
        path: base.path,
        metadata: { ...base.metadata, ...overrides },
      },
    };
  }

  it('indexes a valid snapshot by slug and id', () => {
    const snapshot = buildChangeSnapshot([statusWith('/p/changes/a', {})]);
    expect(snapshot.conflicts).toEqual([]);
    expect(snapshot.bySlug.get('audio-attention')?.state).toBe('active');
    expect(snapshot.byId.get(canonicalId(DOWNSTREAM_ID))?.slug).toBe('audio-attention');
  });

  it('drops both duplicate-uuid entries regardless of read order', () => {
    const first = statusWith('/p/changes/a', { id: UPSTREAM_ID, slug: 'alpha', state: 'completed' });
    const second = statusWith('/p/changes/archive/a', { id: UPSTREAM_ID, slug: 'alpha-old', state: 'active' });
    for (const order of [[first, second], [second, first]]) {
      const snapshot = buildChangeSnapshot(order);
      expect(snapshot.conflicts).toHaveLength(1);
      expect(snapshot.conflicts[0]).toContain('duplicate id');
      expect(snapshot.byId.size).toBe(0);
      expect(snapshot.bySlug.size).toBe(0);
      expect(snapshot.conflicts.join(' ')).toContain('/p/changes/a');
      expect(snapshot.conflicts.join(' ')).toContain('/p/changes/archive/a');
      expect(resolveDependency(snapshot, UPSTREAM_ID).kind).toBe('conflict');
    }
  });

  it('treats case-differing uuid strings as the same identity and drops them', () => {
    const lower = statusWith('/p/changes/a', { id: UPSTREAM_ID, slug: 'alpha', state: 'completed' });
    const upper = statusWith('/p/changes/archive/a', { id: UPSTREAM_ID.toUpperCase(), slug: 'alpha-old', state: 'active' });
    expect(upper.status.metadata.id).toBe(UPSTREAM_ID.toUpperCase());
    const snapshot = buildChangeSnapshot([lower, upper]);
    expect(snapshot.conflicts).toHaveLength(1);
    expect(snapshot.conflicts[0]).toContain('duplicate id');
    expect(snapshot.byId.size).toBe(0);
    expect(resolveDependency(snapshot, UPSTREAM_ID).kind).toBe('conflict');
    expect(resolveDependency(snapshot, UPSTREAM_ID.toUpperCase()).kind).toBe('conflict');
  });

  it('drops both duplicate-slug entries regardless of read order', () => {
    const first = statusWith('/p/changes/a', { id: UPSTREAM_ID, slug: 'audio-attention', state: 'completed' });
    const second = statusWith('/p/changes/archive/a', { id: THIRD_ID, slug: 'audio-attention', state: 'active' });
    for (const order of [[first, second], [second, first]]) {
      const snapshot = buildChangeSnapshot(order);
      expect(snapshot.conflicts).toHaveLength(1);
      expect(snapshot.conflicts[0]).toContain('duplicate slug');
      expect(snapshot.bySlug.size).toBe(0);
      expect(snapshot.byId.size).toBe(0);
      expect(resolveDependency(snapshot, UPSTREAM_ID).kind).toBe('conflict');
      expect(resolveDependency(snapshot, THIRD_ID).kind).toBe('conflict');
    }
  });

  it('keeps unrelated entries queryable when a conflict is present', () => {
    const conflictPair = [
      statusWith('/p/changes/a', { id: UPSTREAM_ID, slug: 'alpha', state: 'completed' }),
      statusWith('/p/changes/archive/a', { id: UPSTREAM_ID, slug: 'alpha-old', state: 'active' }),
    ];
    const clean = statusWith('/p/changes/b', { id: THIRD_ID, slug: 'beta', state: 'completed' });
    for (const order of [[...conflictPair, clean], [clean, ...conflictPair]]) {
      const snapshot = buildChangeSnapshot(order);
      expect(snapshot.conflicts).toHaveLength(1);
      expect(snapshot.byId.get(canonicalId(THIRD_ID))?.slug).toBe('beta');
      expect(snapshot.bySlug.get('beta')?.state).toBe('completed');
      expect(resolveDependency(snapshot, THIRD_ID).kind).toBe('satisfied');
    }
  });

  it('skips missing and invalid entries from the trusted snapshot', () => {
    const snapshot = buildChangeSnapshot([
      { changeDir: '/p/changes/a', status: { kind: 'missing', path: '/p/changes/a/.tspec.yaml' } },
      { changeDir: '/p/changes/b', status: { kind: 'invalid', path: '/p/changes/b/.tspec.yaml', problems: ['x'] } },
    ]);
    expect(snapshot.bySlug.size).toBe(0);
    expect(snapshot.byId.size).toBe(0);
    expect(snapshot.conflicts).toEqual([]);
  });

  it('satisfies a dependency only on completed upstream', () => {
    for (const state of ['planning', 'active', 'aborted', 'cancelled'] as const) {
      const outcome = resolveDependency(buildChangeSnapshot([statusWith('/p/changes/a', { id: UPSTREAM_ID, slug: 'upstream-change', state })]), UPSTREAM_ID);
      expect(outcome.kind).toBe('blocked');
    }
    const outcome = resolveDependency(buildChangeSnapshot([statusWith('/p/changes/a', { id: UPSTREAM_ID, slug: 'upstream-change', state: 'completed' })]), UPSTREAM_ID);
    expect(outcome.kind).toBe('satisfied');
  });

  it('reports a dangling dependency when the uuid is absent from the snapshot', () => {
    const snapshot = buildChangeSnapshot([statusWith('/p/changes/a', {})]);
    const outcome = resolveDependency(snapshot, UPSTREAM_ID);
    expect(outcome.kind).toBe('dangling');
    if (outcome.kind === 'dangling') {
      expect(outcome.id).toBe(UPSTREAM_ID);
    }
  });
});
