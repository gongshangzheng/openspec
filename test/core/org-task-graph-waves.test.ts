import { describe, expect, it } from 'vitest';
import { buildOrgTaskGraphFromContent } from '../../src/core/org-task-graph.js';
import { computeOrgTaskGraphWaves } from '../../src/core/org-task-graph-waves.js';
import { computeOrgTaskGraphLayout } from '../../src/core/org-task-graph-layout.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';

function passEvidence(headingPrefix: string, criteriaText: string): string[] {
  const sub = '*'.repeat(headingPrefix.length + 1);
  return [
    `${headingPrefix} Evidences`,
    `${sub} [PASS] 2026-12-03T00:00:00.000Z Verified`,
    ':PROPERTIES:',
    ':ID: 00000000-0000-4000-8000-000000000001',
    ':SLUG: pass-verified',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${computeCriteriaSha256(criteriaText)}`,
    ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
    ':END:',
    'All checks passed',
  ];
}

function leaf(lines: string[], state: string, title: string, id: string, extra: string[] = []): void {
  lines.push(`* ${state} ${title}`, ':PROPERTIES:', `:ID: ${id}`, ...extra, ':END:');
}

function graphOf(lines: string[]) {
  return buildOrgTaskGraphFromContent(
    ['#+TSPEC_TASK_MODEL: workflow-v1', '#+TODO: TODO DOING | DONE CANCELLED', ...lines, ''].join('\n'),
    'tasks.org'
  );
}

describe('computeOrgTaskGraphWaves', () => {
  it('computes a chain, a diamond, skip-level longest path and multiple roots', () => {
    const lines: string[] = [];
    leaf(lines, 'TODO', 'A', 'a');
    leaf(lines, 'TODO', 'B', 'b', [':DEPENDS_ON: a']);
    leaf(lines, 'TODO', 'C', 'c', [':DEPENDS_ON: b']);
    leaf(lines, 'TODO', 'D', 'd', [':DEPENDS_ON: a, c']);
    leaf(lines, 'TODO', 'Independent', 'root2');
    leaf(lines, 'TODO', 'Diamond left', 'dl', [':DEPENDS_ON: root2']);
    leaf(lines, 'TODO', 'Diamond right', 'dr', [':DEPENDS_ON: root2']);
    leaf(lines, 'TODO', 'Diamond join', 'dj', [':DEPENDS_ON: dl, dr']);
    const graph = graphOf(lines);
    const waves = computeOrgTaskGraphWaves(graph, { platform: 'linux' });
    const byId = new Map(waves.nodes.map((node) => [node.taskId, node]));

    expect(byId.get('a')?.wave).toBe(0);
    expect(byId.get('b')?.wave).toBe(1);
    expect(byId.get('c')?.wave).toBe(2);
    // D depends on A (wave 0) and C (wave 2): the skip-level edge keeps the longest path.
    expect(byId.get('d')?.wave).toBe(3);
    expect(byId.get('root2')?.wave).toBe(0);
    expect(byId.get('dl')?.wave).toBe(1);
    expect(byId.get('dr')?.wave).toBe(1);
    expect(byId.get('dj')?.wave).toBe(2);
    expect(waves.groups.map((group) => group.wave)).toEqual([0, 1, 2, 3]);
    expect(waves.groups[0].leafIds).toEqual(['a', 'root2']);
    expect(waves.groups[0].startableLeafIds).toEqual(['a', 'root2']);
    expect(waves.groups[1].startableLeafIds).toEqual([]);

    const layout = computeOrgTaskGraphLayout(graph);
    const layoutById = new Map(layout.nodes.map((node) => [node.id, node]));
    expect(layoutById.get('d')?.wave).toBe(3);
    expect(layoutById.get('a')?.wave).toBe(0);
    // Every incomplete-dependency edge points from a lower wave to a higher wave.
    for (const edge of waves.leafEdges) {
      const dependencyNode = graph.nodes.find((node) => node.id === edge.toTaskId)!;
      if (dependencyNode.delivery.closed) continue;
      expect(byId.get(edge.fromTaskId)!.wave).toBeGreaterThan(byId.get(edge.toTaskId)!.wave);
    }
  });

  it('ignores completed dependencies and parent-child tree depth for X placement', () => {
    const lines: string[] = [];
    lines.push(
      '* DONE Done prerequisite',
      ':PROPERTIES:',
      ':ID: done',
      ':FILES: src/done.ts',
      ':END:',
      '*** Criteria',
      '- Done criterion',
      ...passEvidence('***', '- Done criterion')
    );
    // Deeply nested leaf under two parents has no dependency and must stay in wave 0.
    lines.push('* TODO Deep Parent', ':PROPERTIES:', ':ID: parent-deep', ':END:');
    lines.push('** TODO Deep Middle', ':PROPERTIES:', ':ID: parent-mid', ':END:');
    lines.push('*** TODO Deep Leaf', ':PROPERTIES:', ':ID: deep-leaf', ':END:');
    // A consumed completed dependency: still wave 0 and immediately startable.
    leaf(lines, 'TODO', 'After done', 'after-done', [':DEPENDS_ON: done']);
    // Blocked by the incomplete deep leaf: must be to the right of it despite a shallow tree.
    leaf(lines, 'TODO', 'Dependent shallow', 'dependent', [':DEPENDS_ON: deep-leaf']);
    const graph = graphOf(lines);
    const waves = computeOrgTaskGraphWaves(graph, { platform: 'linux' });
    const byId = new Map(waves.nodes.map((node) => [node.taskId, node]));

    expect(byId.get('done')?.wave).toBe(0);
    expect(byId.get('done')?.startable).toBe(false);
    expect(byId.get('deep-leaf')?.wave).toBe(0);
    expect(byId.get('deep-leaf')?.startable).toBe(true);
    expect(byId.get('after-done')?.wave).toBe(0);
    expect(byId.get('after-done')?.startable).toBe(true);
    expect(byId.get('dependent')?.wave).toBe(1);
    expect(byId.get('dependent')?.incompleteDependencyIds).toEqual(['deep-leaf']);
    expect(byId.get('dependent')?.startable).toBe(false);

    const layout = computeOrgTaskGraphLayout(graph);
    const layoutById = new Map(layout.nodes.map((node) => [node.id, node]));
    expect(layoutById.get('done')?.wave).toBe(0);
    expect(layoutById.get('after-done')?.wave).toBe(0);
    expect(layoutById.get('deep-leaf')?.wave).toBe(0);
    expect(layoutById.get('dependent')?.wave).toBe(1);
    expect(layoutById.get('deep-leaf')?.depth).toBe(3);
    expect(layoutById.get('after-done')?.depth).toBe(1);
    // The completed dependency edge is the documented wave-monotonicity exception.
    expect(byId.get('done')?.wave).toBe(byId.get('after-done')?.wave);
  });

  it('reports dependency cycles deterministically without looping and marks every member', () => {
    const lines: string[] = [];
    leaf(lines, 'TODO', 'Cycle A', 'cycle-a', [':DEPENDS_ON: cycle-b']);
    leaf(lines, 'TODO', 'Cycle B', 'cycle-b', [':DEPENDS_ON: cycle-a']);
    leaf(lines, 'TODO', 'After cycle', 'after-cycle', [':DEPENDS_ON: cycle-a']);
    const graph = graphOf(lines);
    const waves = computeOrgTaskGraphWaves(graph, { platform: 'linux' });
    const byId = new Map(waves.nodes.map((node) => [node.taskId, node]));

    expect(waves.cycles).toEqual([['cycle-a', 'cycle-b']]);
    expect(waves.cycleLeafIds).toEqual(['cycle-a', 'cycle-b']);
    expect(byId.get('cycle-a')?.cycle).toBe(true);
    expect(byId.get('cycle-b')?.cycle).toBe(true);
    expect(byId.get('after-cycle')?.cycle).toBe(false);
    expect(waves.groups.map((group) => group.wave)).toEqual([0, 1]);
    expect(waves.groups[1].leafIds).toEqual(['after-cycle']);
  });

  it('keeps unresolved dependencies out of wave math and lists both endpoints', () => {
    const lines: string[] = [];
    leaf(lines, 'TODO', 'Dangling consumer', 'consumer', [':DEPENDS_ON: missing-dep']);
    leaf(lines, 'TODO', 'Ready leaf', 'ready');
    const graph = graphOf(lines);
    const waves = computeOrgTaskGraphWaves(graph, { platform: 'linux' });
    const byId = new Map(waves.nodes.map((node) => [node.taskId, node]));

    expect(byId.get('consumer')?.wave).toBe(0);
    expect(byId.get('consumer')?.startable).toBe(false);
    expect(waves.unresolvedEdges).toEqual([
      { fromTaskId: 'consumer', toTaskId: 'missing-dep', fromPosition: '1', fromRole: 'leaf' },
    ]);
    expect(byId.get('ready')?.wave).toBe(0);
    expect(byId.get('ready')?.startable).toBe(true);
    expect(computeOrgTaskGraphLayout(graph).unresolvedDependencyCount).toBe(1);
  });

  it('marks same-wave FILES intersections and shared RESOURCES on both leaves', () => {
    const lines: string[] = [];
    leaf(lines, 'TODO', 'Writer one', 'w1', [':FILES: src/shared.ts, !ignored.ts', ':RESOURCES: build-lock']);
    leaf(lines, 'TODO', 'Writer two', 'w2', [':FILES: src/shared.ts', ':RESOURCES: build-lock']);
    leaf(lines, 'TODO', 'Independent', 'w3', [':FILES: src/other.ts', ':RESOURCES: other-lock']);
    const graph = graphOf(lines);
    const waves = computeOrgTaskGraphWaves(graph, { platform: 'linux' });
    const byId = new Map(waves.nodes.map((node) => [node.taskId, node]));

    expect(byId.get('w1')?.wave).toBe(0);
    expect(byId.get('w2')?.wave).toBe(0);
    expect(byId.get('w1')?.conflicts).toEqual([
      { otherTaskId: 'w2', kind: 'files', pattern: 'src/shared.ts', detail: 'FILES 相交：src/shared.ts' },
      { otherTaskId: 'w2', kind: 'resources', pattern: 'build-lock', detail: 'RESOURCES 共享：build-lock' },
    ]);
    expect(byId.get('w2')?.conflicts).toEqual([
      { otherTaskId: 'w1', kind: 'files', pattern: 'src/shared.ts', detail: 'FILES 相交：src/shared.ts' },
      { otherTaskId: 'w1', kind: 'resources', pattern: 'build-lock', detail: 'RESOURCES 共享：build-lock' },
    ]);
    expect(byId.get('w3')?.conflicts).toEqual([]);
  });
});
