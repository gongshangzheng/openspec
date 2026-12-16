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
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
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
      "<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="OpenSpec task graph sample-change" viewBox="0 0 608 313" width="608" height="313">
      <title>OpenSpec task graph: sample-change</title>
      <desc>Animated read-only task graph. Nodes contain task positions only; X is the dependency wave, and arrows run left to right from a prerequisite to its dependent.</desc>
      <metadata>template=org-task-graph-svg-v1; change=sample-change; mode=replay; depth=all; nodes=3; hidden=0; leaves=2; timestamped=1; unparsed=0; waves=2; unresolved=0; omitted=0</metadata>
      <defs>
      <radialGradient id="nodeGlow"><stop offset="0" stop-color="#8fffe0" stop-opacity=".45"/><stop offset="1" stop-color="#8fffe0" stop-opacity="0"/></radialGradient>
      </defs>
      <style>
      :root{color-scheme:dark}.background{fill:#101722}.heading{fill:#f2f5fa;font:600 15px system-ui,sans-serif}.subheading{fill:#aebbd0;font:12px system-ui,sans-serif}.column{fill:#141c28;stroke:#263244;stroke-width:1}.column-label{fill:#dbe4f0;font:600 12px system-ui,sans-serif}.column-count{fill:#94a4ba;font:11px system-ui,sans-serif}.frame{fill:#172131;fill-opacity:.42;stroke:#54647d;stroke-width:1.5;stroke-dasharray:6 4}.frame-label{fill:#93a2b8;font:10px system-ui,sans-serif}.edge{fill:none;stroke:#5b93ff;stroke-width:2}.edge.satisfied{stroke:#5d6b80;stroke-width:1.4;stroke-dasharray:5 4}.edge.cycle{stroke:#f07583;stroke-width:2;stroke-dasharray:6 3}.arrow{fill:#5b93ff}.arrow.satisfied{fill:#5d6b80}.arrow.cycle{fill:#f07583}.pulse{fill:none;stroke:#8fffe0;stroke-width:3;stroke-linecap:round;stroke-dasharray:1 24;animation:flow 1600ms linear infinite}.node rect{stroke-width:1.5}.node text{fill:#f2f5fa;font:11px ui-monospace,monospace;text-anchor:middle;dominant-baseline:central}.node.doing rect{animation:breathe 1.3s ease-in-out infinite}.legend-label{fill:#d6deea;font:11px system-ui,sans-serif}.legend-note{fill:#aebbd0;font:11px system-ui,sans-serif}@keyframes breathe{50%{stroke-width:3}}@keyframes flow{to{stroke-dashoffset:-100}}@keyframes sweep{0%,100%{opacity:0;transform:translateX(-100%)}10%,35%{opacity:.18}60%{transform:translateX(120%)}}@keyframes light-1{0%,0%{opacity:.2}0%,95%,100%{opacity:1}}@keyframes glow-1{0%,0%,100%{opacity:0}0%,8%{opacity:.7}}@keyframes light-2{0%,0%{opacity:.2}0%,95%,100%{opacity:1}}@keyframes glow-2{0%,0%,100%{opacity:0}0%,8%{opacity:.7}}@media(prefers-reduced-motion:reduce){.node,.node.doing rect,.pulse,.glow,.sweep{animation:none!important}.node{opacity:.2!important}.node.done{opacity:1!important}.pulse,.glow,.sweep{display:none}}
      </style>
      <rect class="background" width="608" height="313"/>
      <text class="heading" x="72" y="28">sample-change</text>
      <text class="subheading" x="72" y="48">Replay · 0/2 delivered leaves · 3 nodes · 2 waves · X = dependency wave</text>
      <g class="wave-column"><rect class="column" x="62" y="64" width="216" height="121" rx="10"/>
      <text class="column-label" x="72" y="77">Wave 0</text>
      <text class="column-count" x="72" y="91">1 node · 0 startable</text></g>
      <g class="wave-column"><rect class="column" x="330" y="64" width="216" height="121" rx="10"/>
      <text class="column-label" x="340" y="77">Wave 1</text>
      <text class="column-count" x="340" y="91">1 node · 0 startable</text></g>
      <g class="parent-frame"><rect class="frame" x="60" y="99" width="488" height="82" rx="9"/>
      <text class="frame-label" x="67" y="111">1</text></g>
      <path class="edge" d="M 268 149 H 304 V 149 H 340"/>
      <path class="pulse" d="M 268 149 H 304 V 149 H 340" style="animation-delay:-0ms"/>
      <polygon class="arrow" points="332,145 332,153 340,149"/>
      <g class="node done" style="animation:light-1 1600ms linear infinite;animation-delay:0ms;opacity:1">
      <ellipse class="glow" style="animation:glow-1 1600ms linear infinite;animation-delay:0ms" cx="170" cy="149" rx="60" ry="28" fill="url(#nodeGlow)"/>
      <rect x="72" y="129" width="196" height="40" rx="6" fill="#123b32" stroke="#45d6a4"/>
      <text x="170" y="149">1.1</text>
      </g>
      <g class="node" style="animation:light-2 1600ms linear infinite;animation-delay:0ms;opacity:0.2">
      <ellipse class="glow" style="animation:glow-2 1600ms linear infinite;animation-delay:0ms" cx="438" cy="149" rx="60" ry="28" fill="url(#nodeGlow)"/>
      <rect x="340" y="129" width="196" height="40" rx="6" fill="#202a38" stroke="#66758b"/>
      <text x="438" y="149">1.2</text>
      </g>
      <text class="legend-note" x="72" y="205">Node labels are task positions only · X = dependency wave (left starts first) · arrows: prerequisite → dependent</text>
      <rect x="72" y="218" width="12" height="12" rx="3" fill="#202a38" stroke="#66758b"/>
      <text class="legend-label" x="90" y="227">TODO · not started</text>
      <rect x="282" y="218" width="12" height="12" rx="3" fill="#4c3510" stroke="#f0b84b"/>
      <text class="legend-label" x="300" y="227">DOING · in progress</text>
      <rect x="492" y="218" width="12" height="12" rx="3" fill="#392817" stroke="#d98d43"/>
      <text class="legend-label" x="510" y="227">WAITING · blocked</text>
      <rect x="72" y="238" width="12" height="12" rx="3" fill="#123b32" stroke="#45d6a4"/>
      <text class="legend-label" x="90" y="247">DONE · delivered</text>
      <rect x="282" y="238" width="12" height="12" rx="3" fill="#292d34" stroke="#7c8797"/>
      <text class="legend-label" x="300" y="247">CANCELLED</text>
      <rect x="492" y="238" width="12" height="12" rx="3" fill="#421f2a" stroke="#f07583"/>
      <text class="legend-label" x="510" y="247">ABORTED · failed</text>
      <text class="legend-note" x="72" y="275">Dashed frames = parent containment (indent/group only, never an X shift) · dashed grey arrows = satisfied dependency · red arrows = cycle</text>
      <text class="legend-note" x="72" y="305">State colors show task status · sample-change · 0/2 delivered leaves</text>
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
    expect(first.source).toContain('template=org-task-graph-svg-v1');
    expect(first.source).toContain('mode=replay');
  });


  it('places leaves by dependency wave, keeps same-wave X equal, and draws every edge left to right', () => {
    const graph = buildOrgTaskGraphFromContent([
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Shape Parent', ':PROPERTIES:', ':ID: p-shape', ':END:',
      '** TODO Root A', ':PROPERTIES:', ':ID: a', ':END:',
      '** TODO Chain B', ':PROPERTIES:', ':ID: b', ':DEPENDS_ON: a', ':END:',
      '** TODO Chain C', ':PROPERTIES:', ':ID: c', ':DEPENDS_ON: b', ':END:',
      '** TODO Skip Join D', ':PROPERTIES:', ':ID: d', ':DEPENDS_ON: a, c', ':END:',
      '** TODO Root E', ':PROPERTIES:', ':ID: e', ':END:',
      '',
    ].join('\n'), 'tasks.org');
    const rendered = renderOrgTaskGraphSvg(graph, { changeName: 'waves' });
    const source = rendered.source;
    const nodeBoxes = new Map<string, { x: number; y: number }>();
    const nodePattern = /<g class="node[^"]*"[^>]*>[\s\S]*?<rect x="(\d+)" y="(\d+)" width="196" height="40"[\s\S]*?<text[^>]*>([^<]+)<\/text>/gu;
    for (const match of source.matchAll(nodePattern)) {
      nodeBoxes.set(match[3], { x: Number(match[1]), y: Number(match[2]) });
    }
    const layoutById = new Map(rendered.layout.nodes.map((node) => [node.id, node]));
    const positionOf = (id: string) => graph.nodes.find((node) => node.id === id)!.position;
    const boxOf = (id: string) => nodeBoxes.get(positionOf(id))!;
    expect([...nodeBoxes.keys()].sort()).toEqual(['1.1', '1.2', '1.3', '1.4', '1.5']);

    const wave0 = [boxOf('a').x, boxOf('e').x];
    expect(new Set(wave0).size).toBe(1);
    expect(boxOf('b').x).toBeGreaterThan(boxOf('a').x);
    expect(boxOf('c').x).toBeGreaterThan(boxOf('b').x);
    expect(boxOf('d').x).toBeGreaterThan(boxOf('c').x);
    expect(layoutById.get('a')?.wave).toBe(0);
    expect(layoutById.get('d')?.wave).toBe(3);
    // The skip-level edge A -> D crosses intermediate columns without disappearing.
    expect(rendered.layout.waves.leafEdges).toHaveLength(4);
    const edgeLines = source.split('\n').filter((line) => /^<path class="edge/.test(line));
    expect(edgeLines).toHaveLength(4);
    expect(source.match(/<polygon class="arrow/g)).toHaveLength(4);
    const arrows = [...source.matchAll(/<polygon class="arrow[^"]*" points="[^"]* (\d+),(\d+)"/gu)];
    expect(arrows).toHaveLength(4);
    for (const arrow of arrows) {
      expect(Number(arrow[1])).toBeGreaterThan(boxOf('a').x);
    }
    const skipPath = source.split('\n').find((line) => {
      if (!line.startsWith('<path class="edge')) return false;
      return /M \d+ \d+ H \d+ V \d+ H \d+ V \d+ H \d+/.test(line);
    });
    expect(skipPath).toBeDefined();
  });

  it('renders static reduced-motion rules in the terminal snapshot', () => {
    const result = renderOrgTaskGraphSvg(fixture());
    const media = result.source.match(/@media\(prefers-reduced-motion:reduce\)[\s\S]*?<\/style>/u)?.[0];
    expect(media).toMatchInlineSnapshot(`
      "@media(prefers-reduced-motion:reduce){.node,.node.doing rect,.pulse,.glow,.sweep{animation:none!important}.node{opacity:.2!important}.node.done{opacity:1!important}.pulse,.glow,.sweep{display:none}}
      </style>"
    `);
  });

  it('reports actual visible count and configured node limit', () => {
    const graph = buildOrgTaskGraphFromContent([
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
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
});
