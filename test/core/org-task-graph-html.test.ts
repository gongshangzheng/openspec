import { describe, expect, it } from 'vitest';
import { buildOrgTaskGraphFromContent } from '../../src/core/org-task-graph.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { computeOrgTaskGraphLayout } from '../../src/core/org-task-graph-layout.js';
import { buildOrgTaskGraphTimeline } from '../../src/core/org-task-graph-svg-timeline.js';
import { renderOrgTaskGraphHtml } from '../../src/core/org-task-graph-html.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { TASK_GRAPH_HTML_DATA_PLACEHOLDER, TASK_GRAPH_HTML_TITLE_PLACEHOLDER } from '../../src/core/templates/task-graph-html.js';

const source = [
  '#+TSPEC_TASK_MODEL: leaf-v1',
  '* TODO Root <tag> & "quote"',
  ':PROPERTIES:',
  ':ID: root-id',
  ':END:',
  'Root description with <script> marker & separators \u2028 \u2029.',
  '** DONE </script><script>closed',
  ':PROPERTIES:',
  ':ID: leaf-a',
  ':END:',
  'Description: <unsafe> & text',
  '*** Criteria',
  '- Must remain structured',
  '*** Evidences',
  '**** [PASS] 2026-01-01T00:00:00.000Z evidence summary',
  ':PROPERTIES:',
  ':ID: a7f0eeb0-84a6-537f-a078-ace521434eeb',
  ':SLUG: rec-01',
  ':RESULT: pass',
  ':CRITERIA_SHA256: fixture',
  ':RECORDED_AT: 2026-01-01T00:00:00.000Z',
  ':END:',
  'PRIVATE_EVIDENCE_BODY',
  '** TODO Leaf B',
  ':PROPERTIES:',
  ':ID: leaf-b',
  ':DEPENDS_ON: leaf-a',
  ':FILES: src/example.ts',
  ':RESOURCES: lock',
  ':END:',
  'Second description',
  '*** Criteria',
  '- Second criterion',
].join('\n');

function fixture(includeEvidenceBody = false) {
  const document = parseOrgTasksDocument(source, 'tasks.org');
  const graph = buildOrgTaskGraphFromContent(source);
  const evidence = [
    '**** [PASS] 2026-01-01T00:00:00.000Z evidence summary',
    ':PROPERTIES:',
    ':ID: 3cadd19a-68c2-54b0-8ce6-b970c8924fe4',
    ':SLUG: rec-02',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${computeCriteriaSha256('Must remain structured')}`,
    ':RECORDED_AT: 2026-01-01T00:00:00.000Z',
    ':END:',
    'PRIVATE_EVIDENCE_BODY',
  ].join('\n');
  const evidenceTask = document.tasks.find(({ task }) => task.id === 'leaf-a')!.task;
  evidenceTask.evidence = evidence;
  graph.nodes.find((node) => node.id === 'leaf-a')!.evidence = evidence;
  const layout = computeOrgTaskGraphLayout(graph);
  const timeline = buildOrgTaskGraphTimeline({
    nodes: layout.nodes.map((layoutNode) => {
      const node = graph.nodes.find((candidate) => candidate.id === layoutNode.id)!;
      return {
        id: node.id,
        role: node.role,
        level: layoutNode.level,
        wave: layoutNode.wave,
        parentId: node.parentId,
        childIds: node.childIds,
        dependencies: node.dependencies,
        evidence: node.evidence,
      };
    }),
    edges: graph.edges,
  });
  return {
    graph,
    layout,
    timeline,
    document,
    changeName: '<tag> & "quote"',
    ...(includeEvidenceBody ? { includeEvidenceBody: true } : {}),
  };
}

function embeddedData(html: string): Record<string, unknown> {
  const match = html.match(/<script type="application\/json" id="task-graph-data">([\s\S]*?)<\/script>/u);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]) as Record<string, unknown>;
}

describe('renderOrgTaskGraphHtml', () => {
  it('serializes stable graph data and omits evidence bodies unless explicitly requested', () => {
    const options = fixture();
    const html = renderOrgTaskGraphHtml(options);
    const data = embeddedData(html);
    const nodes = data.nodes as Array<Record<string, unknown>>;
    const edges = data.edges as unknown[];
    const treeEdges = data.treeEdges as unknown[];

    expect(renderOrgTaskGraphHtml(options)).toBe(html);
    expect(html).not.toContain('</script><script>closed');
    expect(html).toContain('\\u003c/script\\u003e');
    expect(html).toContain('&lt;tag&gt; &amp; &quot;quote&quot;');
    expect(html).not.toContain(TASK_GRAPH_HTML_TITLE_PLACEHOLDER);
    expect(html).not.toContain(TASK_GRAPH_HTML_DATA_PLACEHOLDER);
    expect(data.changes).toEqual([]);
    expect(data.serve).toBeNull();
    expect(data.change).toBe('<tag> & "quote"');
    expect(nodes).toHaveLength(options.layout.nodes.length);
    expect(edges).toHaveLength(options.layout.edges.filter((edge) => edge.visible).length);
    expect(treeEdges).toEqual([
      { parentId: 'root-id', childId: 'leaf-a', kind: 'parent_child' },
      { parentId: 'root-id', childId: 'leaf-b', kind: 'parent_child' },
    ]);
    expect(nodes.find((node) => node.id === 'root-id')).toMatchObject({ treeDepth: 1, treeOrder: 0, role: 'parent' });
    expect(nodes.find((node) => node.id === 'leaf-b')).toMatchObject({
      treeDepth: 2,
      treeOrder: 2,
      parentId: 'root-id',
      files: ['src/example.ts'],
      resources: ['lock'],
    });
    expect(data.stats).toMatchObject({ treeEdges: 2, diagnostics: 0 });
    expect(nodes.find((node) => node.id === 'leaf-a')).toMatchObject({
      title: '</script><script>closed',
      descriptionBlocks: expect.any(Array),
      criteriaBlocks: expect.any(Array),
    });
    expect(JSON.stringify(data)).not.toContain('PRIVATE_EVIDENCE_BODY');
    expect(nodes.every((node) => !('evidenceBlocks' in node))).toBe(true);
  });

  it('includes structured evidence only when requested', () => {
    const html = renderOrgTaskGraphHtml(fixture(true));
    const data = embeddedData(html);
    const nodes = data.nodes as Array<Record<string, unknown>>;
    const leaf = nodes.find((node) => node.id === 'leaf-a')!;
    expect(JSON.stringify(leaf.evidenceBlocks)).toContain('PRIVATE_EVIDENCE_BODY');
    expect(leaf.evidenceSummaries).toEqual([
      expect.objectContaining({ result: 'pass', summary: 'evidence summary' }),
    ]);
  });


  it('serializes tree nodes, tree edges, blocked-by, conflicts and data-quality warnings', () => {
    const content = [
      '#+TSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Upstream',
      ':PROPERTIES:',
      ':ID: up',
      ':FILES: src/shared.ts',
      ':RESOURCES: gpu',
      ':END:',
      '* TODO Peer',
      ':PROPERTIES:',
      ':ID: peer',
      ':FILES: src/shared.ts',
      ':RESOURCES: gpu',
      ':END:',
      '* TODO Writer',
      ':PROPERTIES:',
      ':ID: writer',
      ':DEPENDS_ON: up',
      ':FILES: src/shared.ts',
      ':END:',
      '* TODO Dangling',
      ':PROPERTIES:',
      ':ID: dangling',
      ':DEPENDS_ON: missing-id',
      ':END:',
      '* TODO Cycle A',
      ':PROPERTIES:',
      ':ID: cyc-a',
      ':DEPENDS_ON: cyc-b',
      ':END:',
      '* TODO Cycle B',
      ':PROPERTIES:',
      ':ID: cyc-b',
      ':DEPENDS_ON: cyc-a',
      ':END:',
      '',
    ].join('\n');
    const document = parseOrgTasksDocument(content, 'tasks.org');
    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    const layout = computeOrgTaskGraphLayout(graph);
    const timeline = buildOrgTaskGraphTimeline({
      nodes: layout.nodes.map((layoutNode) => {
        const node = graph.nodes.find((candidate) => candidate.id === layoutNode.id)!;
        return {
          id: node.id,
          role: node.role,
          level: layoutNode.level,
          wave: layoutNode.wave,
          parentId: node.parentId,
          childIds: node.childIds,
          dependencies: node.dependencies,
          evidence: node.evidence,
        };
      }),
      edges: graph.edges,
    });
    const html = renderOrgTaskGraphHtml({ graph, layout, timeline, document, changeName: 'wave-data' });
    const data = embeddedData(html);
    const nodes = data.nodes as Array<Record<string, any>>;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const edges = data.edges as Array<{ fromTaskId: string; toTaskId: string; kind: string }>;

    expect(byId.get('up')?.wave).toBe(0);
    expect(byId.get('writer')?.wave).toBe(1);
    expect(byId.get('writer')?.blockedBy).toEqual([
      expect.objectContaining({ dependencyId: 'up', dependencyPosition: '1', inherited: false, reason: 'not_delivered' }),
    ]);
    expect(byId.get('dangling')?.wave).toBe(0);
    expect(byId.get('dangling')?.blockedBy).toEqual([
      expect.objectContaining({ dependencyId: 'missing-id', reason: 'unknown' }),
    ]);
    expect(byId.get('cyc-a')?.cycle).toBe(true);
    expect(byId.get('cyc-b')?.cycle).toBe(true);
    expect(byId.get('cyc-a')?.conflicts).toEqual([]);
    expect(byId.get('up')?.conflicts).toEqual([
      expect.objectContaining({ otherTaskId: 'peer', kind: 'files', pattern: 'src/shared.ts' }),
      expect.objectContaining({ otherTaskId: 'peer', kind: 'resources', pattern: 'gpu' }),
    ]);
    expect(byId.get('peer')?.conflicts).toEqual([
      expect.objectContaining({ otherTaskId: 'up', kind: 'files', pattern: 'src/shared.ts' }),
      expect.objectContaining({ otherTaskId: 'up', kind: 'resources', pattern: 'gpu' }),
    ]);
    expect(byId.get('writer')?.conflicts).toEqual([]);
    expect(edges).toEqual(expect.arrayContaining([
      { fromTaskId: 'writer', toTaskId: 'up', kind: 'depends_on' },
      { fromTaskId: 'cyc-a', toTaskId: 'cyc-b', kind: 'depends_on' },
      { fromTaskId: 'cyc-b', toTaskId: 'cyc-a', kind: 'depends_on' },
    ]));
    expect(data.treeEdges).toEqual([]);
    expect(data.waveMeta).toEqual([
      expect.objectContaining({ wave: 0, totalLeaves: 5, visibleLeaves: 5, hiddenLeaves: 0 }),
      expect.objectContaining({ wave: 1, totalLeaves: 1, visibleLeaves: 1, hiddenLeaves: 0 }),
    ]);
    expect(data.warnings).toMatchObject({
      unresolvedEdges: [{ fromTaskId: 'dangling', toTaskId: 'missing-id', fromPosition: '4' }],
      cycles: [{ taskIds: ['cyc-a', 'cyc-b'], positions: ['5', '6'] }],
      multipleParents: [],
      orphans: [],
      hiddenLeaves: 0,
      omittedDependencies: 0,
      depth: null,
    });
    expect((data.stats as Record<string, number>).conflictPairs).toBe(2);
    expect((data.stats as Record<string, number>).cycleLeaves).toBe(2);
    expect((data.stats as Record<string, number>).unresolvedDependencies).toBe(1);
    expect((data.stats as Record<string, number>).diagnostics).toBe(1);
  });

  it('reports multiple parents and orphan nodes in the page warnings while keeping the tree shape', () => {
    const document = parseOrgTasksDocument(source, 'tasks.org');
    const graph = buildOrgTaskGraphFromContent(source);
    const mutated = {
      ...graph,
      ownership: [
        ...graph.ownership,
        { parentId: 'leaf-a', childId: 'leaf-b', kind: 'owns' as const },
        { parentId: 'missing-parent', childId: 'leaf-b', kind: 'owns' as const },
        { parentId: 'missing-child-parent', childId: 'ghost-child', kind: 'owns' as const },
      ],
    };
    const layout = computeOrgTaskGraphLayout(mutated);
    const html = renderOrgTaskGraphHtml({
      graph: mutated,
      layout,
      timeline: buildOrgTaskGraphTimeline({ nodes: layout.nodes.map((layoutNode) => {
        const node = mutated.nodes.find((candidate) => candidate.id === layoutNode.id)!;
        return {
          id: node.id,
          role: node.role,
          level: layoutNode.level,
          wave: layoutNode.wave,
          parentId: layoutNode.parentId,
          childIds: layoutNode.childIds,
          dependencies: node.dependencies,
          evidence: node.evidence,
        };
      }), edges: layout.edges }),
      document,
      changeName: 'diagnostics',
    });
    const data = embeddedData(html);
    expect(data.warnings).toMatchObject({
      multipleParents: [
        expect.objectContaining({
          taskId: 'leaf-b',
          parentIds: ['root-id', 'leaf-a'],
          positions: ['1', '1.1'],
        }),
      ],
      orphans: expect.arrayContaining([
        expect.objectContaining({ taskId: 'leaf-b', parentId: 'missing-parent' }),
        expect.objectContaining({ taskId: 'ghost-child', parentId: 'missing-child-parent' }),
      ]),
    });
    expect(data.treeEdges).toEqual([
      { parentId: 'root-id', childId: 'leaf-a', kind: 'parent_child' },
      { parentId: 'root-id', childId: 'leaf-b', kind: 'parent_child' },
    ]);
  });

  it('renders task text and change names with placeholders and replacement patterns literally', () => {
    const hostile = '__TASK_GRAPH_DATA__ __TASK_GRAPH_TITLE__ $& $` $\' $$ $1';
    const hostileSource = [
      '#+TSPEC_TASK_MODEL: leaf-v1',
      `* TODO ${hostile}`,
      ':PROPERTIES:',
      ':ID: hostile-id',
      ':END:',
      hostile,
    ].join('\n');
    const document = parseOrgTasksDocument(hostileSource, 'tasks.org');
    const graph = buildOrgTaskGraphFromContent(hostileSource);
    const layout = computeOrgTaskGraphLayout(graph);
    const timeline = buildOrgTaskGraphTimeline({
      nodes: layout.nodes.map((layoutNode) => {
        const node = graph.nodes.find((candidate) => candidate.id === layoutNode.id)!;
        return {
          id: node.id,
          role: node.role,
          level: layoutNode.level,
          wave: layoutNode.wave,
          parentId: node.parentId,
          childIds: node.childIds,
          dependencies: node.dependencies,
          evidence: node.evidence,
        };
      }),
      edges: graph.edges,
    });

    const html = renderOrgTaskGraphHtml({ graph, layout, timeline, document, changeName: hostile });
    const data = embeddedData(html);
    expect(data.change).toBe(hostile);
    const nodes = data.nodes as Array<Record<string, unknown>>;
    expect(nodes.find((node) => node.id === 'hostile-id')?.title).toBe(hostile);
    const escapedTitle = hostile
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
    expect(html).toContain(`<title>${escapedTitle}</title>`);
  });

  it('rejects templates with missing or duplicated placeholders', () => {
    const options = fixture();
    expect(() => renderOrgTaskGraphHtml({ ...options, template: 'missing placeholders' })).toThrow(/exactly once/u);
    expect(() => renderOrgTaskGraphHtml({
      ...options,
      template: `${TASK_GRAPH_HTML_TITLE_PLACEHOLDER}${TASK_GRAPH_HTML_TITLE_PLACEHOLDER}${TASK_GRAPH_HTML_DATA_PLACEHOLDER}`,
    })).toThrow(/exactly once/u);
  });
});
