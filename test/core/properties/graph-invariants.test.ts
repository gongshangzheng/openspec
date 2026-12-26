import { describe, expect, it } from 'vitest';
import { buildOrgTaskGraphFromContent } from '../../../src/core/org-task-graph.js';
import type { OrgTaskGraph } from '../../../src/core/org-task-graph.js';
import { computeOrgTaskGraphLayout } from '../../../src/core/org-task-graph-layout.js';
import type { OrgTaskGraphLayout } from '../../../src/core/org-task-graph-layout.js';
import { buildOrgTaskGraphTimeline } from '../../../src/core/org-task-graph-svg-timeline.js';
import type { OrgTaskGraphTimeline } from '../../../src/core/org-task-graph-svg-timeline.js';
import { renderOrgTaskGraphSvg } from '../../../src/core/org-task-graph-svg.js';
import { createRng, type SeededRng } from '../../helpers/property.js';

function generateTasks(rng: SeededRng): string {
  const ids: string[] = [];
  const lines = [
    '#+OPENSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
  ];
  const groups = rng.int(2, 5);
  for (let group = 0; group < groups; group += 1) {
    const parentId = `p-${group}`;
    ids.push(parentId);
    const asParent = rng.bool(0.5);
    lines.push(`* TODO Parent ${group}`);
    lines.push(':PROPERTIES:');
    lines.push(`:ID: ${parentId}`);
    lines.push(':END:');
    if (!asParent) continue;
    const children = rng.int(1, 4);
    for (let child = 0; child < children; child += 1) {
      const leafId = `l-${group}-${child}`;
      ids.push(leafId);
      lines.push(`** ${rng.bool(0.2) ? 'DOING' : 'TODO'} Leaf ${group}.${child}`);
      lines.push(':PROPERTIES:');
      lines.push(`:ID: ${leafId}`);
      const deps = Array.from(
        { length: rng.int(0, 2) },
        () => (rng.bool(0.1) ? `missing-${rng.int(0, 3)}` : rng.pick(ids))
      );
      if (deps.length > 0) lines.push(`:DEPENDS_ON: ${[...new Set(deps)].join(', ')}`);
      lines.push(':END:');
      lines.push(`Body line ${group}.${child}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function timelineFor(graph: OrgTaskGraph, layout: OrgTaskGraphLayout): OrgTaskGraphTimeline {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  return buildOrgTaskGraphTimeline({
    nodes: layout.nodes.map((node) => {
      const source = byId.get(node.id)!;
      return {
        id: node.id,
        role: node.role,
        level: node.level,
        wave: node.wave,
        parentId: source.parentId,
        childIds: node.childIds,
        dependencies: source.dependencies,
        evidence: source.evidence,
      };
    }),
    edges: layout.edges,
  });
}

describe('task graph layout and timeline invariants', () => {
  it('satisfies edge projection, depth visibility, timeline ordering, and determinism on random graphs', () => {
    const rng = createRng(0x6204);
    for (let example = 0; example < 60; example += 1) {
      const content = generateTasks(rng);
      const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
      const depth = rng.pick([undefined, 1, 2, 3]);
      const layout = computeOrgTaskGraphLayout(graph, depth === undefined ? {} : { depth });
      const visibleIds = new Set(layout.nodes.map((node) => node.id));
      const hiddenIds = new Set(layout.hiddenTaskIds);

      expect(layout.nodes.length + layout.hiddenTaskIds.length, `example ${example}`).toBe(graph.nodes.length);
      expect(layout.nodes.every((node) => node.visible && !hiddenIds.has(node.id))).toBe(true);
      if (depth !== undefined) {
        expect(layout.nodes.every((node) => node.depth <= depth)).toBe(true);
        expect(graph.nodes.filter((node) => hiddenIds.has(node.id)).every((node) => node.depth > depth)).toBe(true);
      }

      expect(layout.edges).toHaveLength(graph.edges.length);
      for (let index = 0; index < graph.edges.length; index += 1) {
        const edge = layout.edges[index];
        const source = graph.edges[index];
        expect(edge.resolved).toBe(source.resolved);
        expect(edge.visible).toBe(
          source.resolved && visibleIds.has(source.fromTaskId) && visibleIds.has(source.toTaskId)
        );
      }
      expect(layout.omittedDependencyCount).toBe(layout.edges.filter((edge) => edge.resolved && !edge.visible).length);
      expect(layout.unresolvedDependencyCount).toBe(layout.edges.filter((edge) => !edge.resolved).length);
      const treeOrders = layout.nodes.map((node) => node.treeOrder);
      expect(new Set(treeOrders).size, `example ${example} tree order unique`).toBe(treeOrders.length);
      expect(layout.nodes.every((node) => node.treeDepth >= 1 && node.treeOrder >= 0)).toBe(true);
      expect(layout.treeEdges.every((edge) => edge.kind === 'parent_child')).toBe(true);
      for (const edge of layout.treeEdges) {
        expect(edge.visible).toBe(visibleIds.has(edge.parentId) && visibleIds.has(edge.childId));
      }
      for (const node of layout.nodes) {
        if (node.parentId === undefined) continue;
        const parent = layout.nodes.find((candidate) => candidate.id === node.parentId);
        if (parent) expect(node.treeDepth, `example ${example} ${node.id} depth`).toBe(parent.treeDepth + 1);
      }
      for (const node of layout.nodes) {
        expect('frameBounds' in node, `example ${example} node ${node.id}`).toBe(false);
        expect(node.childIds.every((childId) => visibleIds.has(childId))).toBe(true);
        expect(node.collapsed).toBe(node.role === 'parent' && node.depth === (depth ?? Number.POSITIVE_INFINITY));
      }

      const timeline = timelineFor(graph, layout);
      const visibleLeaves = layout.nodes.filter((node) => node.role === 'leaf');
      const stepIndex = new Map<string, number>();
      timeline.steps.forEach((step, index) => {
        for (const id of step.nodeIds) {
          expect(stepIndex.has(id), `duplicate step node ${id}`).toBe(false);
          stepIndex.set(id, index);
        }
      });
      expect([...stepIndex.keys()].sort()).toEqual(visibleLeaves.map((node) => node.id).sort());
      for (let index = 1; index < timeline.steps.length; index += 1) {
        expect(timeline.steps[index].atMs).toBeGreaterThanOrEqual(timeline.steps[index - 1].atMs);
      }
      expect(timeline.durationMs).toBeLessThanOrEqual(9000);
      expect(timeline.loopPeriodMs).toBe(timeline.steps.length === 0 ? 0 : timeline.durationMs + 1600);
      const leafIds = new Set(visibleLeaves.map((node) => node.id));
      for (const edge of layout.edges) {
        if (!edge.visible || !edge.resolved || !leafIds.has(edge.fromTaskId) || !leafIds.has(edge.toTaskId)) continue;
        expect(
          stepIndex.get(edge.fromTaskId)!,
          `example ${example} ${edge.fromTaskId} before ${edge.toTaskId}`
        ).toBeGreaterThanOrEqual(stepIndex.get(edge.toTaskId)!);
      }

      const repeatLayout = computeOrgTaskGraphLayout(graph, depth === undefined ? {} : { depth });
      expect(JSON.stringify(repeatLayout)).toBe(JSON.stringify(layout));
      expect(JSON.stringify(timelineFor(graph, repeatLayout))).toBe(JSON.stringify(timeline));
      if (example < 15) {
        const svgOptions = { ...(depth !== undefined ? { depth } : {}), maxNodes: 400 };
        expect(renderOrgTaskGraphSvg(graph, svgOptions).source).toBe(renderOrgTaskGraphSvg(graph, svgOptions).source);
      }
    }
  });

  it('terminates deterministically on dependency cycles and reports cycle nodes', () => {
    const cycleContent = (order: string[]) => [
      '#+OPENSPEC_TASK_MODEL: workflow-v1',
      ...order.flatMap((id, index) => [
        '* TODO Task',
        ':PROPERTIES:',
        `:ID: ${id}`,
        `:DEPENDS_ON: ${order[(index + 1) % order.length]}`,
        ':END:',
      ]),
      '',
    ].join('\n');

    const two = computeOrgTaskGraphLayout(buildOrgTaskGraphFromContent(cycleContent(['a', 'b']), 'tasks.org'));
    expect(new Map(two.nodes.map((node) => [node.id, node.level]))).toEqual(new Map([['a', 2], ['b', 1]]));
    const reversed = computeOrgTaskGraphLayout(buildOrgTaskGraphFromContent(cycleContent(['b', 'a']), 'tasks.org'));
    expect(new Map(reversed.nodes.map((node) => [node.id, node.level]))).toEqual(new Map([['b', 2], ['a', 1]]));
    expect(two.waves.cycleLeafIds.sort()).toEqual(['a', 'b']);
    expect(two.nodes.every((node) => Number.isFinite(node.level) && node.level >= 0)).toBe(true);
    for (const node of two.nodes) {
      expect(two.waves.byTaskId.get(node.id)?.cycle).toBe(two.waves.cycleLeafIds.includes(node.id));
    }

    const rng = createRng(0xc1c1);
    for (let example = 0; example < 40; example += 1) {
      const count = rng.int(2, 8);
      const ids = Array.from({ length: count }, (_, index) => `c${index}`);
      const lines = ['#+OPENSPEC_TASK_MODEL: workflow-v1'];
      for (const [index, id] of ids.entries()) {
        const deps = Array.from({ length: rng.int(0, 3) }, () => rng.pick(ids)).filter((dep) => dep !== id);
        lines.push('* TODO Cyclic', ':PROPERTIES:', `:ID: ${id}`);
        if (deps.length > 0) lines.push(`:DEPENDS_ON: ${[...new Set(deps)].join(', ')}`);
        lines.push(':END:');
        if (rng.bool(0.3)) lines.push(`Body ${index}`);
      }
      const graph = buildOrgTaskGraphFromContent(`${lines.join('\n')}\n`, 'tasks.org');
      const depth = rng.pick([undefined, 1, 2]);
      const options = depth === undefined ? {} : { depth };
      const first = computeOrgTaskGraphLayout(graph, options);
      const second = computeOrgTaskGraphLayout(graph, options);
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
      expect(first.nodes.every((node) => Number.isFinite(node.level) && node.level >= 0)).toBe(true);
    }
  });
});
