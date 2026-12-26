import { describe, expect, it } from 'vitest';
import { buildOrgTaskGraphFromContent } from '../../src/core/org-task-graph.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { renderOrgTaskGraphSvg } from '../../src/core/org-task-graph-svg.js';

const CRITERIA_SHA256 = computeCriteriaSha256('fixture criteria')!;

function passEvidence(recordedAt: string): string {
  return [
    `*** [PASS] ${recordedAt} fixture`,
    ':PROPERTIES:',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${CRITERIA_SHA256}`,
    `:RECORDED_AT: ${recordedAt}`,
    ':END:',
    'fixture evidence body',
  ].join('\n');
}

function fixture() {
  const graph = buildOrgTaskGraphFromContent([
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
    '* DONE Parent title must not appear',
    ':PROPERTIES:',
    ':ID: parent-id',
    ':END:',
    '** DONE First task title must not appear',
    ':PROPERTIES:',
    ':ID: first-id',
    ':END:',
    passEvidence('2026-01-01T00:00:00.000Z'),
    '** TODO Second task secret body must not appear',
    ':PROPERTIES:',
    ':ID: second-id',
    ':DEPENDS_ON: first-id',
    ':END:',
    '',
  ].join('\n'), 'tasks.org');
  graph.nodes.find((node) => node.id === 'first-id')!.evidence = passEvidence('2026-01-01T00:00:00.000Z');
  return graph;
}

describe('renderOrgTaskGraphSvg', () => {
  it('renders deterministic animated SVG and its reduced-motion final-frame rule', () => {
    const graph = fixture();
    const first = renderOrgTaskGraphSvg(graph, { changeName: 'sample-change' });
    const second = renderOrgTaskGraphSvg(graph, { changeName: 'sample-change' });

    expect(first.source).toBe(second.source);
    expect(first.source).toMatchInlineSnapshot(`
      "<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="OpenSpec task graph sample-change" viewBox="0 0 680 446" width="680" height="446">
      <title>OpenSpec task graph: sample-change</title>
      <desc>Animated read-only task tree and dependency graph. Every task and subtask is a node; columns are tree depth, rows are parent-first preorder, grey arrows are parent to child, and blue arrows are prerequisite to dependent.</desc>
      <metadata>template=org-task-graph-svg-v2; change=sample-change; mode=replay; depth=all; nodes=3; hidden=0; leaves=2; treeEdges=2; timestamped=1; unparsed=0; waves=2; unresolved=0; omitted=0; diagnostics=0</metadata>
      <defs>
      <radialGradient id="nodeGlow"><stop offset="0" stop-color="#8fffe0" stop-opacity=".45"/><stop offset="1" stop-color="#8fffe0" stop-opacity="0"/></radialGradient>
      </defs>
      <style>
      :root{color-scheme:dark}.background{fill:#101722}.heading{fill:#f2f5fa;font:600 15px system-ui,sans-serif}.subheading{fill:#aebbd0;font:12px system-ui,sans-serif}.tree-edge{fill:none;stroke:#6f7f96;stroke-width:1.6}.tree-arrow{fill:#6f7f96}.edge{fill:none;stroke:#5b93ff;stroke-width:2}.edge.satisfied{stroke:#5d6b80;stroke-width:1.4;stroke-dasharray:5 4}.edge.cycle{stroke:#f07583;stroke-width:2;stroke-dasharray:6 3}.arrow{fill:#5b93ff}.arrow.satisfied{fill:#5d6b80}.arrow.cycle{fill:#f07583}.pulse{fill:none;stroke:#8fffe0;stroke-width:3;stroke-linecap:round;stroke-dasharray:1 24;animation:flow 1600ms linear infinite}.node rect{stroke-width:1.5}.node.parent rect{stroke-width:2.4}.node text{fill:#f2f5fa;font:11px ui-monospace,monospace;text-anchor:middle;dominant-baseline:central}.node-note{fill:#aebbd0;font:10px system-ui,sans-serif}.node.doing rect{animation:breathe 1.3s ease-in-out infinite}.node.verify rect{stroke-dasharray:5 3}.legend-label{fill:#d6deea;font:11px system-ui,sans-serif}.legend-note{fill:#aebbd0;font:11px system-ui,sans-serif}@keyframes breathe{50%{stroke-width:3}}@keyframes flow{to{stroke-dashoffset:-100}}@keyframes light-1{0%,0%{opacity:.2}0%,95%,100%{opacity:1}}@keyframes glow-1{0%,0%,100%{opacity:0}0%,8%{opacity:.7}}@keyframes light-2{0%,0%{opacity:.2}0%,95%,100%{opacity:1}}@keyframes glow-2{0%,0%,100%{opacity:0}0%,8%{opacity:.7}}@media(prefers-reduced-motion:reduce){.node,.node.doing rect,.pulse,.glow{animation:none!important}.node{opacity:.2!important}.node.done{opacity:1!important}.pulse,.glow{display:none}}
      </style>
      <rect class="background" width="680" height="446"/>
      <text class="heading" x="72" y="28">sample-change</text>
      <text class="subheading" x="72" y="48">Replay · 0/2 delivered leaves · 3 nodes · 2 tree edges · 1 dependency edges · diagnostics 0</text>
      <path class="tree-edge" d="M 268 124 H 304 V 182 H 340"/>
      <polygon class="tree-arrow" points="332,178 332,186 340,182"/>
      <path class="tree-edge" d="M 268 124 H 304 V 240 H 340"/>
      <polygon class="tree-arrow" points="332,236 332,244 340,240"/>
      <path class="edge" d="M 438 202 V 211 H 438 V 220"/>
      <path class="pulse" d="M 438 202 V 211 H 438 V 220" style="animation-delay:-0ms"/>
      <polygon class="arrow" points="434,212 442,212 438,220"/>
      <g class="node parent doing" style="opacity:0.85">
      <rect x="72" y="104" width="196" height="40" rx="6" fill="#4c3510" stroke="#f0b84b"/>
      <text x="170" y="124">1</text>
      </g>
      <g class="node done" style="animation:light-1 1600ms linear infinite;animation-delay:0ms;opacity:1">
      <ellipse class="glow" style="animation:glow-1 1600ms linear infinite;animation-delay:0ms" cx="438" cy="182" rx="60" ry="28" fill="url(#nodeGlow)"/>
      <rect x="340" y="162" width="196" height="40" rx="6" fill="#123b32" stroke="#45d6a4"/>
      <text x="438" y="182">1.1</text>
      </g>
      <g class="node" style="animation:light-2 1600ms linear infinite;animation-delay:0ms;opacity:0.2">
      <ellipse class="glow" style="animation:glow-2 1600ms linear infinite;animation-delay:0ms" cx="438" cy="240" rx="60" ry="28" fill="url(#nodeGlow)"/>
      <rect x="340" y="220" width="196" height="40" rx="6" fill="#202a38" stroke="#66758b"/>
      <text x="438" y="240">1.2</text>
      </g>
      <text class="legend-note" x="72" y="298">Node labels are task positions only · columns = tree depth · rows = parent-first preorder</text>
      <rect x="72" y="311" width="12" height="12" rx="3" fill="#202a38" stroke="#66758b"/>
      <text class="legend-label" x="90" y="320">TODO · not started</text>
      <rect x="282" y="311" width="12" height="12" rx="3" fill="#4c3510" stroke="#f0b84b"/>
      <text class="legend-label" x="300" y="320">DOING · in progress</text>
      <rect x="492" y="311" width="12" height="12" rx="3" fill="#12314a" stroke="#58a6ff"/>
      <text class="legend-label" x="510" y="320">VERIFY · awaiting acceptance</text>
      <rect x="72" y="331" width="12" height="12" rx="3" fill="#392817" stroke="#d98d43"/>
      <text class="legend-label" x="90" y="340">WAITING · blocked</text>
      <rect x="282" y="331" width="12" height="12" rx="3" fill="#123b32" stroke="#45d6a4"/>
      <text class="legend-label" x="300" y="340">DONE · delivered</text>
      <rect x="492" y="331" width="12" height="12" rx="3" fill="#292d34" stroke="#7c8797"/>
      <text class="legend-label" x="510" y="340">CANCELLED</text>
      <rect x="72" y="351" width="12" height="12" rx="3" fill="#421f2a" stroke="#f07583"/>
      <text class="legend-label" x="90" y="360">ABORTED · failed</text>
      <text class="legend-note" x="72" y="384">Solid grey arrows = parent → child · blue arrows = prerequisite → dependent · dashed grey = satisfied dependency · red = cycle</text>
      <text class="legend-note" x="72" y="438">State colors show task status · sample-change · 0/2 delivered leaves</text>
      </svg>
      "
    `);
    expect(first.source.match(/<text\b[^>]*>([^<]*)<\/text>/gu)?.map((text) => text.replace(/^.*?>/u, '').replace(/<\/text>$/u, '')).filter((text) => /^\d+(?:\.\d+)*$/u.test(text))).toEqual(['1', '1.1', '1.2']);
    expect(first.source).not.toContain('Parent title');
    expect(first.source).not.toContain('First task title');
    expect(first.source).not.toContain('secret body');
    expect(first.source).not.toContain('parent-id');
    expect(first.source).toContain('Node labels are task positions only');
    expect(first.source).toContain('TODO · not started');
    expect(first.source).toContain('State colors show task status');
    expect(first.source).toContain('prefers-reduced-motion:reduce');
    expect(first.source).not.toMatch(/<(?:animate|animateTransform|set|filter|feGaussianBlur)\b/iu);
    expect(first.source).toContain('template=org-task-graph-svg-v2');
    expect(first.source).toContain('mode=replay');
  });


  it('lays out every task as a tree node by depth and preorder, with parent-child tree edges and dependency arrows', () => {
    const graph = buildOrgTaskGraphFromContent([
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Shape Parent', ':PROPERTIES:', ':ID: p-shape', ':END:',
      '** TODO Root A', ':PROPERTIES:', ':ID: a', ':END:',
      '** TODO Chain B', ':PROPERTIES:', ':ID: b', ':DEPENDS_ON: a', ':END:',
      '** TODO Chain C', ':PROPERTIES:', ':ID: c', ':DEPENDS_ON: b', ':END:',
      '** TODO Skip Join D', ':PROPERTIES:', ':ID: d', ':DEPENDS_ON: a, c', ':END:',
      '** TODO Root E', ':PROPERTIES:', ':ID: e', ':END:',
      '',
    ].join('\n'), 'tasks.org');
    const rendered = renderOrgTaskGraphSvg(graph, { changeName: 'tree' });
    const source = rendered.source;
    const nodeBoxes = new Map<string, { x: number; y: number }>();
    const nodePattern = /<g class="node[^"]*"[^>]*>[\s\S]*?<rect x="(\d+)" y="(\d+)" width="196" height="40"[\s\S]*?<text[^>]*>([^<]+)<\/text>/gu;
    for (const match of source.matchAll(nodePattern)) {
      nodeBoxes.set(match[3], { x: Number(match[1]), y: Number(match[2]) });
    }
    const layoutById = new Map(rendered.layout.nodes.map((node) => [node.id, node]));
    const positionOf = (id: string) => graph.nodes.find((node) => node.id === id)!.position;
    const boxOf = (id: string) => nodeBoxes.get(positionOf(id))!;
    expect([...nodeBoxes.keys()].sort()).toEqual(['1', '1.1', '1.2', '1.3', '1.4', '1.5']);

    // Parent sits one tree-depth column to the left; every child shares the next column.
    expect(boxOf('p-shape').x).toBeLessThan(boxOf('a').x);
    expect(new Set(['a', 'b', 'c', 'd', 'e'].map((id) => boxOf(id).x)).size).toBe(1);
    // Rows follow parent-first preorder: parent, then its children in document order.
    expect(boxOf('p-shape').y).toBeLessThan(boxOf('a').y);
    expect([boxOf('a').y, boxOf('b').y, boxOf('c').y, boxOf('d').y, boxOf('e').y]).toEqual(
      [...['a', 'b', 'c', 'd', 'e'].map((id) => boxOf(id).y)].sort((left, right) => left - right)
    );
    expect(layoutById.get('p-shape')).toMatchObject({ treeDepth: 1, treeOrder: 0, role: 'parent' });
    expect(layoutById.get('a')).toMatchObject({ treeDepth: 2, treeOrder: 1, parentId: 'p-shape' });
    expect(layoutById.get('e')).toMatchObject({ treeDepth: 2, treeOrder: 5, parentId: 'p-shape' });
    expect(layoutById.get('d')?.wave).toBe(3);

    // Five parent-child tree edges plus four explicit dependency edges.
    expect(rendered.layout.treeEdges.filter((edge) => edge.visible)).toHaveLength(5);
    expect(rendered.layout.waves.leafEdges).toHaveLength(4);
    expect(source.split('\n').filter((line) => /^<path class="tree-edge"/.test(line))).toHaveLength(5);
    expect(source.split('\n').filter((line) => /^<path class="edge/.test(line))).toHaveLength(4);
    expect(source.match(/<polygon class="tree-arrow/g)).toHaveLength(5);
    expect(source.match(/<polygon class="arrow/g)).toHaveLength(4);
    // Every tree arrow enters a child column from the left.
    const treeArrows = [...source.matchAll(/<polygon class="tree-arrow" points="([^"]+)"/gu)];
    for (const arrow of treeArrows) {
      const end = arrow[1].split(' ')[2].split(',').map(Number);
      expect(end[0]).toBe(boxOf('a').x);
    }
  });

  it('renders static reduced-motion rules in the terminal snapshot', () => {
    const result = renderOrgTaskGraphSvg(fixture());
    const media = result.source.match(/@media\(prefers-reduced-motion:reduce\)[\s\S]*?<\/style>/u)?.[0];
    expect(media).toMatchInlineSnapshot(`
      "@media(prefers-reduced-motion:reduce){.node,.node.doing rect,.pulse,.glow{animation:none!important}.node{opacity:.2!important}.node.done{opacity:1!important}.pulse,.glow{display:none}}
      </style>"
    `);
  });

  it('reports actual visible count and configured node limit', () => {
    const graph = buildOrgTaskGraphFromContent([
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO | DONE',
      ...Array.from({ length: 401 }, (_, index) => [`* TODO Task ${index}`, ':PROPERTIES:', `:ID: task-${index}`, ':END:'].join('\n')),
      '',
    ].join('\n'), 'tasks.org');

    expect(() => renderOrgTaskGraphSvg(graph)).toThrow(/401 visible nodes; the limit is 400/u);
  });

  it('uses the shared depth projection and reports collapsed descendants', () => {
    const result = renderOrgTaskGraphSvg(fixture(), { depth: 1 });
    expect(result.hiddenTaskCount).toBe(2);
    expect(result.source).toContain('2 hidden');
  });

  it('renders VERIFY leaves as distinct unfinished nodes separate from DOING and DONE', () => {
    const graph = buildOrgTaskGraphFromContent([
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING ABORTED | DONE CANCELLED',
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent-verify',
      ':END:',
      '** DOING In progress leaf',
      ':PROPERTIES:',
      ':ID: leaf-doing',
      ':DRIVER: worker-a',
      ':END:',
      '** VERIFY Awaiting acceptance leaf',
      ':PROPERTIES:',
      ':ID: leaf-verify',
      ':DRIVER: worker-a',
      ':END:',
      '** DONE Delivered leaf',
      ':PROPERTIES:',
      ':ID: leaf-done',
      ':END:',
    ].join('\n'), 'tasks.org');

    const { source } = renderOrgTaskGraphSvg(graph, { changeName: 'verify-change' });
    expect(source).toContain('.node.verify rect{stroke-dasharray:5 3}');
    expect(source).toContain('<g class="node doing"');
    expect(source).toContain('<g class="node verify"');
    expect(source).toContain('<g class="node done"');
    expect(source).toMatch(/<g class="node verify"[^>]*opacity:0\.2[^>]*>[\s\S]*?fill="#12314a" stroke="#58a6ff"/u);
    expect(source).toMatch(/<g class="node doing"[^>]*opacity:0\.2[^>]*>[\s\S]*?fill="#4c3510" stroke="#f0b84b"/u);
    expect(source).toMatch(/<g class="node done"[^>]*opacity:1[^>]*>[\s\S]*?fill="#123b32" stroke="#45d6a4"/u);
    expect(source).toContain('VERIFY · awaiting acceptance');
    expect(source).toContain('0/3 delivered leaves');
  });
});
