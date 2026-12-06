import { describe, expect, it } from 'vitest';
import { buildOrgTaskGraphFromContent } from '../../src/core/org-task-graph.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { computeOrgTaskGraphLayout } from '../../src/core/org-task-graph-layout.js';
import { buildOrgTaskGraphTimeline } from '../../src/core/org-task-graph-svg-timeline.js';
import { renderOrgTaskGraphHtml } from '../../src/core/org-task-graph-html.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { TASK_GRAPH_HTML_DATA_PLACEHOLDER, TASK_GRAPH_HTML_TITLE_PLACEHOLDER } from '../../src/core/templates/task-graph-html.js';

const source = [
  '#+OPENSPEC_TASK_MODEL: leaf-v1',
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
  '*** Acceptance Criteria',
  '- Must remain structured',
  '*** Evidence',
  '**** [PASS] 2026-01-01T00:00:00.000Z evidence summary',
  ':PROPERTIES:',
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
  '*** Acceptance Criteria',
  '- Second criterion',
].join('\n');

function fixture(includeEvidenceBody = false) {
  const document = parseOrgTasksDocument(source, 'tasks.org');
  const graph = buildOrgTaskGraphFromContent(source);
  const evidence = [
    '**** [PASS] 2026-01-01T00:00:00.000Z evidence summary',
    ':PROPERTIES:',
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

  it('rejects templates with missing or duplicated placeholders', () => {
    const options = fixture();
    expect(() => renderOrgTaskGraphHtml({ ...options, template: 'missing placeholders' })).toThrow(/exactly once/u);
    expect(() => renderOrgTaskGraphHtml({
      ...options,
      template: `${TASK_GRAPH_HTML_TITLE_PLACEHOLDER}${TASK_GRAPH_HTML_TITLE_PLACEHOLDER}${TASK_GRAPH_HTML_DATA_PLACEHOLDER}`,
    })).toThrow(/exactly once/u);
  });
});
