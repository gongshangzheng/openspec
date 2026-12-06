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
      "<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="OpenSpec task graph sample-change" viewBox="0 0 600 276" width="600" height="276">
      <title>OpenSpec task graph: sample-change</title>
      <desc>Animated read-only task graph. Nodes contain task positions only; arrows are explicit dependencies.</desc>
      <metadata>template=org-task-graph-svg-v1; change=sample-change; mode=replay; depth=all; nodes=3; hidden=0; leaves=2; timestamped=1; unparsed=0; waves=2</metadata>
      <defs>
      <marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L8,4 L0,8 z" fill="#8da2bd"/></marker>
      <radialGradient id="nodeGlow"><stop offset="0" stop-color="#8fffe0" stop-opacity=".45"/><stop offset="1" stop-color="#8fffe0" stop-opacity="0"/></radialGradient>
      </defs>
      <style>
      :root{color-scheme:dark}.background{fill:#101722}.heading{fill:#f2f5fa;font:600 15px system-ui,sans-serif}.subheading{fill:#aebbd0;font:12px system-ui,sans-serif}.frame{fill:#172131;fill-opacity:.48;stroke:#54647d;stroke-width:1.5;stroke-dasharray:6 4}.frame-label{fill:#93a2b8;font:10px system-ui,sans-serif}.edge{fill:none;stroke:#71839c;stroke-width:1.5;marker-end:url(#arrow)}.pulse{fill:none;stroke:#8fffe0;stroke-width:3;stroke-linecap:round;stroke-dasharray:1 24;animation:flow 1600ms linear infinite}.node rect{stroke-width:1.5}.node text{fill:#f2f5fa;font:11px ui-monospace,monospace;text-anchor:middle;dominant-baseline:central}.node.doing rect{animation:breathe 1.3s ease-in-out infinite}.legend-label{fill:#d6deea;font:11px system-ui,sans-serif}.legend-note{fill:#aebbd0;font:11px system-ui,sans-serif}@keyframes breathe{50%{stroke-width:3}}@keyframes flow{to{stroke-dashoffset:-100}}@keyframes sweep{0%,100%{opacity:0;transform:translateX(-100%)}10%,35%{opacity:.18}60%{transform:translateX(120%)}}@keyframes light-1{0%,0%{opacity:.2}0%,95%,100%{opacity:1}}@keyframes glow-1{0%,0%,100%{opacity:0}0%,8%{opacity:.7}}@keyframes light-2{0%,0%{opacity:.2}0%,95%,100%{opacity:1}}@keyframes glow-2{0%,0%,100%{opacity:0}0%,8%{opacity:.7}}@media(prefers-reduced-motion:reduce){.node,.node.doing rect,.pulse,.glow,.sweep{animation:none!important}.node{opacity:.2!important}.node.done{opacity:1!important}.pulse,.glow,.sweep{display:none}}
      </style>
      <defs><linearGradient id="sweep" x1="0" x2="1"><stop offset="0" stop-color="#8fffe0" stop-opacity="0"/><stop offset=".5" stop-color="#8fffe0" stop-opacity=".55"/><stop offset="1" stop-color="#8fffe0" stop-opacity="0"/></linearGradient></defs>
      <rect class="background" width="600" height="276"/>
      <rect class="sweep" x="0" y="96" width="600" height="112" fill="url(#sweep)" style="animation:sweep 1600ms ease-in-out infinite"/>
      <text class="heading" x="28" y="30">sample-change</text>
      <text class="subheading" x="28" y="52">Replay · 0/2 delivered leaves · 3 nodes · 2 waves</text>
      <g class="parent-frame"><rect class="frame" x="16" y="84" width="232" height="112" rx="9"/>
      <text class="frame-label" x="23" y="95">1</text></g>
      <path class="edge" d="M 194 168 H 132 V 112 H 70"/>
      <path class="pulse" d="M 194 168 H 132 V 112 H 70" style="animation-delay:-0ms"/>
      <g class="node done" style="animation:light-1 1600ms linear infinite;animation-delay:0ms;opacity:1">
      <ellipse class="glow" style="animation:glow-1 1600ms linear infinite;animation-delay:0ms" cx="70" cy="112" rx="60" ry="34" fill="url(#nodeGlow)"/>
      <rect x="28" y="96" width="84" height="32" rx="6" fill="#123b32" stroke="#45d6a4"/>
      <text x="70" y="112">1.1</text>
      </g>
      <g class="node" style="animation:light-2 1600ms linear infinite;animation-delay:0ms;opacity:0.2">
      <ellipse class="glow" style="animation:glow-2 1600ms linear infinite;animation-delay:0ms" cx="194" cy="168" rx="60" ry="34" fill="url(#nodeGlow)"/>
      <rect x="152" y="152" width="84" height="32" rx="6" fill="#202a38" stroke="#66758b"/>
      <text x="194" y="168">1.2</text>
      </g>
      <text class="legend-note" x="28" y="202">Node labels are task positions only</text>
      <rect x="28" y="213" width="12" height="12" rx="3" fill="#202a38" stroke="#66758b"/>
      <text class="legend-label" x="46" y="222">TODO · not started</text>
      <rect x="218" y="213" width="12" height="12" rx="3" fill="#4c3510" stroke="#f0b84b"/>
      <text class="legend-label" x="236" y="222">DOING · in progress</text>
      <rect x="408" y="213" width="12" height="12" rx="3" fill="#392817" stroke="#d98d43"/>
      <text class="legend-label" x="426" y="222">WAITING · blocked</text>
      <rect x="28" y="233" width="12" height="12" rx="3" fill="#123b32" stroke="#45d6a4"/>
      <text class="legend-label" x="46" y="242">DONE · delivered</text>
      <rect x="218" y="233" width="12" height="12" rx="3" fill="#292d34" stroke="#7c8797"/>
      <text class="legend-label" x="236" y="242">CANCELLED</text>
      <rect x="408" y="233" width="12" height="12" rx="3" fill="#421f2a" stroke="#f07583"/>
      <text class="legend-label" x="426" y="242">ABORTED · failed</text>
      <text class="legend-note" x="28" y="268">State colors show task status · sample-change · 0/2 delivered leaves</text>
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
