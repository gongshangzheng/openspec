// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  SNAPSHOT_SCHEMA_VERSION,
  OVERLAY_SCHEMA_VERSION,
  mergeOverlay,
  validateOverlay,
  validateSnapshot
} from '../../src/contract/index';

const validSnapshot = {
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  change: { id: 'task-graph-ui-package', title: 'Task graph UI package' },
  revision: 'rev-1',
  nodes: [
    { id: 'root', kind: 'change', title: 'Root' },
    {
      id: 'task-1',
      parentId: 'root',
      kind: 'task',
      title: 'Task 1',
      status: 'TODO',
      data: { files: ['src/a.ts'] }
    },
    { id: 'task-2', parentId: 'root', kind: 'task', title: 'Task 2', status: 'TODO' }
  ],
  edges: [
    { id: 'tree-root', from: 'root', to: 'task-1', kind: 'tree' },
    { id: 'dep-1-2', from: 'task-1', to: 'task-2', kind: 'dependency', label: 'after', status: 'active' }
  ],
  graphs: [
    {
      id: 'fsm-task',
      kind: 'fsm',
      title: 'Task state machine',
      nodes: [
        { id: 'idle', label: 'Idle', text: 'waiting' },
        { id: 'run', label: 'Run' }
      ],
      edges: [{ id: 'start', from: 'idle', to: 'run', label: 'start' }]
    }
  ]
};

const validOverlay = {
  schemaVersion: OVERLAY_SCHEMA_VERSION,
  change: { ...validSnapshot.change },
  baseRevision: validSnapshot.revision,
  producedAt: '2026-12-21T00:00:00.000Z',
  nodes: {
    'task-1': {
      state: 'running',
      waitReason: 'dependency-wait',
      admissionBlock: 'lease-held',
      assignment: 'worker-a',
      evidence: ['cmd-1'],
      timeline: [{ at: '2026-12-21T00:00:01.000Z', kind: 'started', message: 'started task' }],
      conflicts: ['task-2']
    }
  }
};

function expectError(result: { ok: boolean; error?: { code: string; path: string } }, code: string, path?: string) {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected validation failure');
  expect(result.error?.code).toBe(code);
  if (path !== undefined) expect(result.error?.path).toBe(path);
}

describe('validateSnapshot', () => {
  it('accepts a valid layout-agnostic snapshot without adding fields', () => {
    const result = validateSnapshot(validSnapshot);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(validSnapshot);
  });

  it('accepts a minimal snapshot and does not backfill optional fields', () => {
    const minimal = {
      schemaVersion: 1,
      change: { id: 'change-1', title: 'Change 1' },
      revision: 'r1',
      nodes: [{ id: 'n1', kind: 'task', title: 'Task 1' }],
      edges: []
    };
    const result = validateSnapshot(minimal);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(minimal);
    expect(Object.hasOwn(result.value, 'graphs')).toBe(false);
    expect(Object.hasOwn(result.value.nodes[0] ?? {}, 'status')).toBe(false);
    expect(Object.hasOwn(result.value.nodes[0] ?? {}, 'data')).toBe(false);
  });

  it('rejects non-object input and missing schemaVersion', () => {
    expectError(validateSnapshot(null), 'invalid-type', '$');
    expectError(validateSnapshot([]), 'invalid-type', '$');
    expectError(validateSnapshot('snapshot'), 'invalid-type', '$');
    const { schemaVersion: _version, ...missingVersion } = validSnapshot;
    expectError(validateSnapshot(missingVersion), 'missing-field', '$.schemaVersion');
  });

  it('rejects unknown schema versions', () => {
    expectError(validateSnapshot({ ...validSnapshot, schemaVersion: 2 }), 'unsupported-version', '$.schemaVersion');
    expectError(validateSnapshot({ ...validSnapshot, schemaVersion: '1' }), 'unsupported-version', '$.schemaVersion');
  });

  it('rejects missing required fields', () => {
    const { change: _change, ...withoutChange } = validSnapshot;
    expectError(validateSnapshot(withoutChange), 'missing-field', '$.change');
    expectError(
      validateSnapshot({ ...validSnapshot, change: { id: 'c1' } }),
      'missing-field',
      '$.change.title'
    );
    const { revision: _revision, ...withoutRevision } = validSnapshot;
    expectError(validateSnapshot(withoutRevision), 'missing-field', '$.revision');
    const { nodes: _nodes, ...withoutNodes } = validSnapshot;
    expectError(validateSnapshot(withoutNodes), 'missing-field', '$.nodes');
    const { edges: _edges, ...withoutEdges } = validSnapshot;
    expectError(validateSnapshot(withoutEdges), 'missing-field', '$.edges');
    expectError(
      validateSnapshot({ ...validSnapshot, nodes: [{ kind: 'task', title: 'Missing id' }], edges: [] }),
      'missing-field',
      '$.nodes[0].id'
    );
    expectError(
      validateSnapshot({ ...validSnapshot, nodes: [{ id: 'n1', title: 'Missing kind' }], edges: [] }),
      'missing-field',
      '$.nodes[0].kind'
    );
  });

  it('rejects illegal field types', () => {
    expectError(validateSnapshot({ ...validSnapshot, change: 'c1' }), 'invalid-type', '$.change');
    expectError(validateSnapshot({ ...validSnapshot, change: { id: 1, title: 'x' } }), 'invalid-type', '$.change.id');
    expectError(validateSnapshot({ ...validSnapshot, revision: 1 }), 'invalid-type', '$.revision');
    expectError(validateSnapshot({ ...validSnapshot, nodes: {} }), 'invalid-type', '$.nodes');
    expectError(validateSnapshot({ ...validSnapshot, edges: {} }), 'invalid-type', '$.edges');
    expectError(
      validateSnapshot({ ...validSnapshot, nodes: [{ id: 'n1', kind: 'task', title: 'x', data: [] }], edges: [] }),
      'invalid-type',
      '$.nodes[0].data'
    );
    expectError(
      validateSnapshot({
        ...validSnapshot,
        nodes: [{ id: 'n1', kind: 'task', title: 'x' }],
        edges: [{ id: 'e1', from: 'n1', to: 'n1', kind: 'dep', label: 3 }]
      }),
      'invalid-type',
      '$.edges[0].label'
    );
    expectError(validateSnapshot({ ...validSnapshot, graphs: {} }), 'invalid-type', '$.graphs');
  });

  it('rejects duplicate ids', () => {
    expectError(
      validateSnapshot({
        ...validSnapshot,
        nodes: [
          { id: 'n1', kind: 'task', title: 'One' },
          { id: 'n1', kind: 'task', title: 'Two' }
        ],
        edges: []
      }),
      'duplicate-id',
      '$.nodes[1].id'
    );
    expectError(
      validateSnapshot({
        ...validSnapshot,
        edges: [
          { id: 'e1', from: 'root', to: 'task-1', kind: 'tree' },
          { id: 'e1', from: 'root', to: 'task-2', kind: 'tree' }
        ]
      }),
      'duplicate-id',
      '$.edges[1].id'
    );
    expectError(
      validateSnapshot({
        ...validSnapshot,
        graphs: [
          {
            id: 'g1',
            kind: 'fsm',
            nodes: [{ id: 's1', label: 'A' }, { id: 's1', label: 'B' }],
            edges: []
          }
        ]
      }),
      'duplicate-id',
      '$.graphs[0].nodes[1].id'
    );
  });

  it('rejects dangling references', () => {
    expectError(
      validateSnapshot({
        ...validSnapshot,
        nodes: [{ id: 'n1', parentId: 'missing', kind: 'task', title: 'One' }],
        edges: []
      }),
      'dangling-reference',
      '$.nodes[0].parentId'
    );
    expectError(
      validateSnapshot({
        ...validSnapshot,
        edges: [{ id: 'e1', from: 'root', to: 'missing', kind: 'tree' }]
      }),
      'dangling-reference',
      '$.edges[0].to'
    );
    expectError(
      validateSnapshot({
        ...validSnapshot,
        graphs: [
          {
            id: 'g1',
            kind: 'fsm',
            nodes: [{ id: 's1', label: 'A' }],
            edges: [{ id: 'e1', from: 's1', to: 'missing' }]
          }
        ]
      }),
      'dangling-reference',
      '$.graphs[0].edges[0].to'
    );
  });

  it('rejects layout and view state fields', () => {
    for (const field of ['layout', 'viewport', 'pinned', 'collapsed', 'filters', 'selection', 'theme', 'view']) {
      expect(validateSnapshot({ ...validSnapshot, [field]: {} }).ok).toBe(false);
      expectError(validateSnapshot({ ...validSnapshot, [field]: {} }), 'layout-field', `$.${field}`);
    }
    expectError(
      validateSnapshot({
        ...validSnapshot,
        nodes: [{ id: 'n1', kind: 'task', title: 'One', position: { x: 1, y: 2 } }],
        edges: []
      }),
      'layout-field',
      '$.nodes[0].position'
    );
    expectError(
      validateSnapshot({
        ...validSnapshot,
        edges: [{ id: 'e1', from: 'root', to: 'task-1', kind: 'tree', x: 1 }]
      }),
      'layout-field',
      '$.edges[0].x'
    );
  });

  it('rejects local absolute paths in change identity', () => {
    expectError(
      validateSnapshot({ ...validSnapshot, change: { id: '/tmp/change', title: 'Change' } }),
      'local-path',
      '$.change.id'
    );
    expectError(
      validateSnapshot({ ...validSnapshot, change: { id: 'change', title: '~/notes' } }),
      'local-path',
      '$.change.title'
    );
  });
});

describe('validateOverlay', () => {
  it('accepts a valid overlay', () => {
    const result = validateOverlay(validOverlay);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(validOverlay);
  });

  it('rejects non-object input, missing fields and unknown versions', () => {
    expectError(validateOverlay(null), 'invalid-type', '$');
    const { schemaVersion: _version, ...missingVersion } = validOverlay;
    expectError(validateOverlay(missingVersion), 'missing-field', '$.schemaVersion');
    expectError(validateOverlay({ ...validOverlay, schemaVersion: 2 }), 'unsupported-version', '$.schemaVersion');
    const { change: _change, ...withoutChange } = validOverlay;
    expectError(validateOverlay(withoutChange), 'missing-field', '$.change');
    const { baseRevision: _baseRevision, ...withoutRevision } = validOverlay;
    expectError(validateOverlay(withoutRevision), 'missing-field', '$.baseRevision');
    const { producedAt: _producedAt, ...withoutProducedAt } = validOverlay;
    expectError(validateOverlay(withoutProducedAt), 'missing-field', '$.producedAt');
    const { nodes: _nodes, ...withoutNodes } = validOverlay;
    expectError(validateOverlay(withoutNodes), 'missing-field', '$.nodes');
  });

  it('rejects illegal runtime fact types', () => {
    expectError(validateOverlay({ ...validOverlay, baseRevision: 1 }), 'invalid-type', '$.baseRevision');
    expectError(validateOverlay({ ...validOverlay, nodes: [] }), 'invalid-type', '$.nodes');
    expectError(
      validateOverlay({ ...validOverlay, nodes: { 'task-1': 'running' } }),
      'invalid-type',
      '$.nodes["task-1"]'
    );
    expectError(
      validateOverlay({ ...validOverlay, nodes: { 'task-1': { state: 1 } } }),
      'invalid-type',
      '$.nodes["task-1"].state'
    );
    expectError(
      validateOverlay({ ...validOverlay, nodes: { 'task-1': { evidence: 'cmd-1' } } }),
      'invalid-type',
      '$.nodes["task-1"].evidence'
    );
    expectError(
      validateOverlay({ ...validOverlay, nodes: { 'task-1': { evidence: ['cmd-1', 2] } } }),
      'invalid-type',
      '$.nodes["task-1"].evidence[1]'
    );
    expectError(
      validateOverlay({ ...validOverlay, nodes: { 'task-1': { timeline: {} } } }),
      'invalid-type',
      '$.nodes["task-1"].timeline'
    );
    expectError(
      validateOverlay({ ...validOverlay, nodes: { 'task-1': { timeline: [{ kind: 'started' }] } } }),
      'missing-field',
      '$.nodes["task-1"].timeline[0].at'
    );
    expectError(
      validateOverlay({ ...validOverlay, nodes: { 'task-1': { conflicts: [1] } } }),
      'invalid-type',
      '$.nodes["task-1"].conflicts[0]'
    );
  });
});

describe('mergeOverlay', () => {
  it('returns a renderable snapshot when no overlay is supplied', () => {
    const snapshotResult = validateSnapshot(validSnapshot);
    expect(snapshotResult.ok).toBe(true);
    if (!snapshotResult.ok) return;
    const merged = mergeOverlay(snapshotResult.value);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.value).toEqual(validSnapshot);
    expect(merged.value.nodes.every((node) => !Object.hasOwn(node, 'runtime'))).toBe(true);
  });

  it('merges runtime facts by node id without mutating the base snapshot', () => {
    const snapshotResult = validateSnapshot(validSnapshot);
    const overlayResult = validateOverlay(validOverlay);
    expect(snapshotResult.ok).toBe(true);
    expect(overlayResult.ok).toBe(true);
    if (!snapshotResult.ok || !overlayResult.ok) return;
    const merged = mergeOverlay(snapshotResult.value, overlayResult.value);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    const mergedTask = merged.value.nodes.find((node) => node.id === 'task-1');
    expect(mergedTask?.runtime).toEqual(validOverlay.nodes['task-1']);
    const untouched = merged.value.nodes.find((node) => node.id === 'task-2');
    expect(untouched && Object.hasOwn(untouched, 'runtime')).toBe(false);
    const baseTask = snapshotResult.value.nodes.find((node) => node.id === 'task-1');
    expect(baseTask && Object.hasOwn(baseTask, 'runtime')).toBe(false);
  });

  it('accepts an overlay with empty runtime facts', () => {
    const snapshotResult = validateSnapshot(validSnapshot);
    const overlayResult = validateOverlay({ ...validOverlay, nodes: {} });
    expect(snapshotResult.ok).toBe(true);
    expect(overlayResult.ok).toBe(true);
    if (!snapshotResult.ok || !overlayResult.ok) return;
    const merged = mergeOverlay(snapshotResult.value, overlayResult.value);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.value).toEqual(validSnapshot);
  });

  it('rejects mismatched change identity', () => {
    const snapshotResult = validateSnapshot(validSnapshot);
    expect(snapshotResult.ok).toBe(true);
    if (!snapshotResult.ok) return;
    expectError(
      mergeOverlay(snapshotResult.value, { ...validOverlay, change: { id: 'other', title: validOverlay.change.title } }),
      'change-mismatch',
      '$.change'
    );
    expectError(
      mergeOverlay(snapshotResult.value, { ...validOverlay, change: { id: validOverlay.change.id, title: 'Other' } }),
      'change-mismatch',
      '$.change'
    );
  });

  it('rejects a mismatched base revision', () => {
    const snapshotResult = validateSnapshot(validSnapshot);
    expect(snapshotResult.ok).toBe(true);
    if (!snapshotResult.ok) return;
    expectError(
      mergeOverlay(snapshotResult.value, { ...validOverlay, baseRevision: 'rev-2' }),
      'revision-mismatch',
      '$.baseRevision'
    );
  });

  it('rejects overlay facts for unknown node ids', () => {
    const snapshotResult = validateSnapshot(validSnapshot);
    expect(snapshotResult.ok).toBe(true);
    if (!snapshotResult.ok) return;
    expectError(
      mergeOverlay(snapshotResult.value, { ...validOverlay, nodes: { ghost: { state: 'running' } } }),
      'dangling-reference',
      '$.nodes["ghost"]'
    );
  });
});
