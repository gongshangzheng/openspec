import { describe, expect, it } from 'vitest';
import { buildOrgTaskGraphFromContent } from '../../src/core/org-task-graph.js';
import { computeOrgTaskGraphLayout } from '../../src/core/org-task-graph-layout.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';

function makePassLines(headingPrefix: string, criteriaText: string): string[] {
  const sha = computeCriteriaSha256(criteriaText);
  const sub = '*'.repeat(headingPrefix.length + 1);
  return [
    `${headingPrefix} Evidences`,
    `${sub} [PASS] 2026-12-03T00:00:00.000Z Verified`,
    ':PROPERTIES:',
    ':ID: 00000000-0000-4000-8000-000000000001',
    ':SLUG: pass-verified',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${sha}`,
    ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
    ':END:',
    'All checks passed',
  ];
}

function fixture() {
  return buildOrgTaskGraphFromContent([
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* TODO First Parent',
    ':PROPERTIES:',
    ':ID: p-first',
    ':END:',
    '** TODO First Child',
    ':PROPERTIES:',
    ':ID: l-first',
    ':END:',
    '** TODO Nested Parent',
    ':PROPERTIES:',
    ':ID: p-nested',
    ':END:',
    '*** TODO Nested Child',
    ':PROPERTIES:',
    ':ID: l-nested',
    ':END:',
    '* TODO Second Parent',
    ':PROPERTIES:',
    ':ID: p-second',
    ':END:',
    '** TODO Second Child',
    ':PROPERTIES:',
    ':ID: l-second',
    ':DEPENDS_ON: l-first',
    ':END:',
    '* TODO Parent Consumer',
    ':PROPERTIES:',
    ':ID: p-consumer',
    ':DEPENDS_ON: p-first, l-nested',
    ':END:',
    '** TODO Consumer Child',
    ':PROPERTIES:',
    ':ID: l-consumer',
    ':DEPENDS_ON: missing-id',
    ':END:',
    '',
  ].join('\n'), 'tasks.org');
}

describe('org task graph shared layout', () => {
  it('returns every node when fully expanded, with dependency levels and document order within each level', () => {
    const graph = fixture();
    const layout = computeOrgTaskGraphLayout(graph);
    const nodes = new Map(layout.nodes.map((node) => [node.id, node]));

    expect(layout.depth).toBeNull();
    expect(layout.nodes.map((node) => node.id)).toEqual(graph.nodes.map((node) => node.id));
    expect(layout.hiddenTaskIds).toEqual([]);
    expect(nodes.get('l-first')).toMatchObject({ level: 0, orderInLevel: 0, parentId: 'p-first' });
    expect(nodes.get('l-nested')).toMatchObject({ level: 0, orderInLevel: 1, parentId: 'p-nested' });
    expect(nodes.get('l-second')).toMatchObject({ level: 1, orderInLevel: 0 });
    expect(nodes.get('l-consumer')).toMatchObject({ level: 0, orderInLevel: 2 });
    expect(layout.omittedDependencyCount).toBe(0);
    expect(layout.unresolvedDependencyCount).toBe(1);
    expect(layout.edges.find((edge) => edge.fromTaskId === 'p-consumer' && edge.toTaskId === 'p-first')).toMatchObject({
      visible: true,
      resolved: true,
    });
    expect(layout.nodes.some((node) => 'x' in node || 'y' in node)).toBe(false);
  });

  it('collapses at the requested depth and counts all descendants hidden behind the boundary', () => {
    const layout = computeOrgTaskGraphLayout(fixture(), { depth: 1 });
    const nodes = new Map(layout.nodes.map((node) => [node.id, node]));

    expect(layout.depth).toBe(1);
    expect(layout.hiddenTaskIds).toEqual(['l-first', 'p-nested', 'l-nested', 'l-second', 'l-consumer']);
    expect(nodes.get('p-first')).toMatchObject({ collapsed: true, hiddenDescendantCount: 3, childIds: [] });
    expect(nodes.get('p-second')).toMatchObject({ collapsed: true, hiddenDescendantCount: 1 });
    expect(nodes.get('p-consumer')).toMatchObject({ collapsed: true, hiddenDescendantCount: 1 });
    expect(layout.omittedDependencyCount).toBe(7);
    expect(layout.edges.find((edge) => edge.fromTaskId === 'p-consumer' && edge.toTaskId === 'p-first')).toMatchObject({
      visible: true,
      resolved: true,
    });
    expect(layout.edges.find((edge) => edge.fromTaskId === 'p-consumer' && edge.toTaskId === 'l-nested')).toMatchObject({
      visible: false,
      resolved: true,
    });
  });

  it('counts dependencies to hidden descendants as omitted without reconnecting them to a summary', () => {
    const layout = computeOrgTaskGraphLayout(fixture(), { depth: 2 });
    const omitted = layout.edges.filter((edge) => edge.resolved && !edge.visible);

    expect(omitted).toEqual([
      { fromTaskId: 'p-consumer', toTaskId: 'l-nested', resolved: true, visible: false },
      { fromTaskId: 'l-nested', toTaskId: 'p-nested', resolved: true, visible: false },
    ]);
    expect(layout.omittedDependencyCount).toBe(2);
    expect(layout.unresolvedDependencyCount).toBe(1);
  });


  it('adds dependency waves to layout nodes and keeps every blocking edge monotone', () => {
    const layout = computeOrgTaskGraphLayout(fixture());
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    expect(byId.get('l-first')?.wave).toBe(0);
    expect(byId.get('l-nested')?.wave).toBe(0);
    expect(byId.get('l-second')?.wave).toBe(1);
    // l-consumer inherits p-consumer's dependencies on p-first (l-first, l-nested) and l-nested.
    expect(byId.get('l-consumer')?.wave).toBe(1);
    expect(byId.get('p-first')?.wave).toBe(0);
    expect(byId.get('l-second')?.level).toBe(1);
    for (const edge of layout.waves.leafEdges) {
      const dependency = layout.waves.byTaskId.get(edge.toTaskId)!;
      const dependent = layout.waves.byTaskId.get(edge.fromTaskId)!;
      const dependencyNode = fixture().nodes.find((node) => node.id === edge.toTaskId)!;
      if (dependencyNode.delivery.closed) continue;
      expect(
        dependent.wave,
        `blocking edge ${edge.fromTaskId} -> ${edge.toTaskId} must cross waves`
      ).toBeGreaterThan(dependency.wave);
    }
    // The wave monotonicity exception is a completed dependency excluded from wave counting;
    // its edge may stay inside wave 0 and is drawn as a satisfied same-wave edge.
  });

  it('keeps a leaf that only depends on a delivered leaf in wave 0 regardless of tree depth', () => {
    const graph = buildOrgTaskGraphFromContent([
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Deep Parent', ':PROPERTIES:', ':ID: p-deep', ':END:',
      '** TODO Deep Child', ':PROPERTIES:', ':ID: l-deep', ':END:',
      '*** DONE Prerequisite', ':PROPERTIES:', ':ID: l-done', ':END:',
      '**** Criteria', '- done', ...makePassLines('****', '- done'),
      '*** TODO Consumer', ':PROPERTIES:', ':ID: l-consumer', ':DEPENDS_ON: l-done', ':END:',
      '',
    ].join('\n'), 'tasks.org');
    const layout = computeOrgTaskGraphLayout(graph);
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    expect(byId.get('l-done')?.wave).toBe(0);
    expect(byId.get('l-consumer')?.wave).toBe(0);
    expect(byId.get('l-consumer')?.depth).toBe(3);
    expect(byId.get('l-deep')?.wave).toBe(0);
  });

  it('rejects invalid depths', () => {
    expect(() => computeOrgTaskGraphLayout(fixture(), { depth: 0 })).toThrow(/positive integer/u);
    expect(() => computeOrgTaskGraphLayout(fixture(), { depth: 1.5 })).toThrow(/positive integer/u);
  });

  it('projects every task and subtask as a parent-first tree node with parent-child tree edges and preserved metadata', () => {
    const layout = computeOrgTaskGraphLayout(fixture());
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));

    expect(byId.get('p-first')).toMatchObject({ role: 'parent', treeDepth: 1, treeOrder: 0 });
    expect(byId.get('l-first')).toMatchObject({ parentId: 'p-first', treeDepth: 2, treeOrder: 1 });
    expect(byId.get('p-nested')).toMatchObject({ parentId: 'p-first', treeDepth: 2, treeOrder: 2 });
    expect(byId.get('l-nested')).toMatchObject({ parentId: 'p-nested', treeDepth: 3, treeOrder: 3 });
    expect(byId.get('p-second')).toMatchObject({ role: 'parent', treeDepth: 1, treeOrder: 4 });
    expect(byId.get('l-second')).toMatchObject({ parentId: 'p-second', treeDepth: 2, treeOrder: 5 });
    expect(byId.get('p-consumer')).toMatchObject({ role: 'parent', treeDepth: 1, treeOrder: 6 });
    expect(byId.get('l-consumer')).toMatchObject({ parentId: 'p-consumer', treeDepth: 2, treeOrder: 7 });
    expect(layout.treeEdges).toEqual([
      { parentId: 'p-first', childId: 'l-first', kind: 'parent_child', visible: true },
      { parentId: 'p-first', childId: 'p-nested', kind: 'parent_child', visible: true },
      { parentId: 'p-nested', childId: 'l-nested', kind: 'parent_child', visible: true },
      { parentId: 'p-second', childId: 'l-second', kind: 'parent_child', visible: true },
      { parentId: 'p-consumer', childId: 'l-consumer', kind: 'parent_child', visible: true },
    ]);
    expect(layout.diagnostics).toEqual([]);
    expect(layout.edges.find((edge) => edge.fromTaskId === 'p-consumer' && edge.toTaskId === 'p-first')).toMatchObject({
      visible: true,
      resolved: true,
    });

    const collapsed = computeOrgTaskGraphLayout(fixture(), { depth: 1 });
    expect(collapsed.treeEdges.every((edge) => !edge.visible)).toBe(true);

    const withMetadata = buildOrgTaskGraphFromContent([
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO | DONE',
      '* TODO Parent', ':PROPERTIES:', ':ID: p-meta', ':END:',
      '** TODO Leaf', ':PROPERTIES:', ':ID: l-meta', ':FILES: src/a.ts, src/b.ts', ':RESOURCES: gpu', ':END:',
      '',
    ].join('\n'), 'tasks.org');
    const metadataNodes = new Map(computeOrgTaskGraphLayout(withMetadata).nodes.map((node) => [node.id, node]));
    expect(metadataNodes.get('l-meta')).toMatchObject({
      state: 'TODO',
      files: ['src/a.ts', 'src/b.ts'],
      resources: ['gpu'],
    });
  });

  it('reports multiple parents, orphan nodes and dependency cycles without dropping the affected tasks', () => {
    const base = fixture();
    const multiple = computeOrgTaskGraphLayout({
      ...base,
      ownership: [...base.ownership, { parentId: 'p-nested', childId: 'l-second', kind: 'owns' }],
    });
    expect(multiple.diagnostics.filter((item) => item.code === 'multiple_parents')).toEqual([
      {
        code: 'multiple_parents',
        taskId: 'l-second',
        parentIds: ['p-nested', 'p-second'],
        message: "Node 'l-second' has multiple parents: p-nested, p-second. The tree keeps one parent and reports the rest.",
      },
    ]);
    expect(multiple.nodes.find((node) => node.id === 'l-second')).toMatchObject({ parentId: 'p-second', treeDepth: 2 });

    const orphan = computeOrgTaskGraphLayout({
      ...base,
      ownership: [
        ...base.ownership,
        { parentId: 'missing-parent', childId: 'l-second', kind: 'owns' },
        { parentId: 'p-first', childId: 'ghost-child', kind: 'owns' },
      ],
    });
    const orphanDiagnostics = orphan.diagnostics.filter((item) => item.code === 'orphan_node');
    expect(orphanDiagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId: 'l-second', parentId: 'missing-parent' }),
      expect.objectContaining({ taskId: 'ghost-child', parentId: 'p-first' }),
    ]));
    expect(orphan.nodes.map((node) => node.id)).toEqual(base.nodes.map((node) => node.id));

    const cyclic = buildOrgTaskGraphFromContent([
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO | DONE',
      '* TODO Cycle A', ':PROPERTIES:', ':ID: cyc-a', ':DEPENDS_ON: cyc-b', ':END:',
      '* TODO Cycle B', ':PROPERTIES:', ':ID: cyc-b', ':DEPENDS_ON: cyc-a', ':END:',
      '',
    ].join('\n'), 'tasks.org');
    const cyclicLayout = computeOrgTaskGraphLayout(cyclic);
    const cycleDiagnostics = cyclicLayout.diagnostics.filter((item) => item.code === 'dependency_cycle');
    expect(cycleDiagnostics).toHaveLength(1);
    expect([...cycleDiagnostics[0].taskIds].sort()).toEqual(['cyc-a', 'cyc-b']);
    expect(cycleDiagnostics[0].message).toContain('Dependency cycle');
  });
});
