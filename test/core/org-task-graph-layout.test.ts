import { describe, expect, it } from 'vitest';
import { buildOrgTaskGraphFromContent } from '../../src/core/org-task-graph.js';
import { computeOrgTaskGraphLayout } from '../../src/core/org-task-graph-layout.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';

function makePassLines(headingPrefix: string, criteriaText: string): string[] {
  const sha = computeCriteriaSha256(criteriaText);
  const sub = '*'.repeat(headingPrefix.length + 1);
  return [
    `${headingPrefix} Evidence`,
    `${sub} [PASS] 2026-12-03T00:00:00.000Z Verified`,
    ':PROPERTIES:',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${sha}`,
    ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
    ':END:',
    'All checks passed',
  ];
}

function fixture() {
  return buildOrgTaskGraphFromContent([
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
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
    expect(nodes.get('p-first')?.frameBounds).toEqual({ minLevel: 0, maxLevel: 0, firstOrder: 0, lastOrder: 1 });
    expect(nodes.get('p-nested')?.frameBounds).toEqual({ minLevel: 0, maxLevel: 0, firstOrder: 1, lastOrder: 1 });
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
    expect(layout.omittedDependencyCount).toBe(2);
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
    ]);
    expect(layout.omittedDependencyCount).toBe(1);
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
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Deep Parent', ':PROPERTIES:', ':ID: p-deep', ':END:',
      '** TODO Deep Child', ':PROPERTIES:', ':ID: l-deep', ':END:',
      '*** DONE Prerequisite', ':PROPERTIES:', ':ID: l-done', ':END:',
      '**** Acceptance Criteria', '- done', ...makePassLines('****', '- done'),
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
});
