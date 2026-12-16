import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  buildOrgTaskGraphFromContent,
  type OrgTaskGraph,
} from '../../src/core/org-task-graph.js';
import { renderOrgTaskGraphSvg } from '../../src/core/org-task-graph-svg.js';
import type { OrgTaskGraphTimeline } from '../../src/core/org-task-graph-svg-timeline.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SAMPLE_DIR = path.join(REPO_ROOT, 'docs', 'assets', 'task-graph-demo');
const SAMPLE_TASKS = path.join(SAMPLE_DIR, 'tasks.org');
const SAMPLE_SVG = path.join(SAMPLE_DIR, 'task-graph-demo.svg');

const SAMPLE_CHANGE_NAME = 'task-graph-demo';
const UPDATE_ENV_VAR = 'UPDATE_TASK_GRAPH_SAMPLE';
const REGENERATE_COMMAND = `${UPDATE_ENV_VAR}=1 pnpm exec vitest run test/core/org-task-graph-svg-sample.test.ts`;
const MAX_SAMPLE_SVG_BYTES = 64 * 1024;

/**
 * Renders the committed demo task list exactly like `openspec task graph
 * --format svg --change task-graph-demo` does: default depth, default node limit
 * and the change name the demo directory stands for.
 */
async function renderSample(): Promise<{
  source: string;
  graph: OrgTaskGraph;
  timeline: OrgTaskGraphTimeline;
}> {
  const content = await fs.readFile(SAMPLE_TASKS, 'utf8');
  const graph = buildOrgTaskGraphFromContent(content, SAMPLE_TASKS);
  const rendered = renderOrgTaskGraphSvg(graph, { changeName: SAMPLE_CHANGE_NAME });
  return { source: rendered.source, graph, timeline: rendered.timeline };
}

describe('task graph SVG sample asset', () => {
  it('keeps the demo task list shaped like the documented example', async () => {
    const { graph, timeline } = await renderSample();
    const leaves = graph.nodes.filter((node) => node.role === 'leaf');

    expect(graph.nodes.filter((node) => node.role === 'parent' && node.childIds.length > 0)).toHaveLength(3);
    expect(graph.edges.filter((edge) => edge.kind === 'depends_on')).toHaveLength(4);
    expect(leaves).toHaveLength(6);
    expect(new Set(leaves.map((leaf) => leaf.materializedState))).toEqual(
      new Set(['TODO', 'DOING', 'DONE', 'CANCELLED'])
    );
    expect(graph.summary.deliveredLeafCount).toBe(3);
    expect(timeline.mode).toBe('replay');
    expect(timeline.timestampedLeafCount).toBe(3);
    expect(timeline.unparsedTimestampCount).toBe(0);
  });

  it('matches the committed animated SVG byte for byte', async () => {
    const first = await renderSample();
    const second = await renderSample();
    expect(second.source, 'rendering the same task list twice must produce the same text').toBe(first.source);
    expect(first.source).not.toContain('\r');

    if (process.env[UPDATE_ENV_VAR] === '1') {
      await fs.mkdir(SAMPLE_DIR, { recursive: true });
      await fs.writeFile(SAMPLE_SVG, first.source, 'utf8');
    }

    const committedBytes = await fs.readFile(SAMPLE_SVG);
    const expectedBytes = Buffer.from(first.source, 'utf8');
    if (!committedBytes.equals(expectedBytes)) {
      // The asset is committed with LF. A Windows checkout may hand back CRLF, so the
      // fallback still compares every byte of content while tolerating that conversion.
      expect(
        committedBytes.toString('utf8').replace(/\r\n/gu, '\n'),
        `docs/assets/task-graph-demo/task-graph-demo.svg is stale — regenerate it with: ${REGENERATE_COMMAND}`
      ).toBe(first.source);
    }
    expect(expectedBytes.byteLength).toBeLessThan(MAX_SAMPLE_SVG_BYTES);
  });

  it('draws positions, mode metadata and the state legend without leaking titles', async () => {
    const { source, graph } = await renderSample();

    expect(source).toContain('template=org-task-graph-svg-v2');
    expect(source).toContain('treeEdges=');
    expect(source).toContain('diagnostics=0');
    expect(source).toContain(`change=${SAMPLE_CHANGE_NAME}`);
    expect(source).toContain('mode=replay');
    expect(source).toContain('timestamped=3');
    expect(source).toContain('unparsed=0');

    const drawnLabels = [...source.matchAll(/<text\b[^>]*>([^<]*)<\/text>/gu)]
      .map((match) => match[1])
      .filter((label) => /^\d+(?:\.\d+)*$/u.test(label));
    expect(new Set(drawnLabels)).toEqual(new Set(graph.nodes.map((node) => node.position)));

    for (const legendLabel of ['TODO · not started', 'DOING · in progress', 'DONE · delivered', 'CANCELLED']) {
      expect(source).toContain(legendLabel);
    }
    expect(source).toContain('Node labels are task positions only');
    expect(source).toContain('prefers-reduced-motion:reduce');

    for (const node of graph.nodes) {
      expect(source, `task titles must stay out of the SVG (${node.position})`).not.toContain(node.title);
    }
    expect(source).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/u);
    expect(source).not.toMatch(/<(?:script|image|foreignObject)\b/iu);
  });
});
