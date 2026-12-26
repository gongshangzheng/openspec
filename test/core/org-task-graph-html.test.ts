import { describe, expect, it } from 'vitest';
import { buildOrgTaskGraphFromContent } from '../../src/core/org-task-graph.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { computeOrgTaskGraphLayout } from '../../src/core/org-task-graph-layout.js';
import { buildOrgTaskGraphTimeline } from '../../src/core/org-task-graph-svg-timeline.js';
import { renderOrgTaskGraphHtml } from '../../src/core/org-task-graph-html.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { TASK_GRAPH_HTML_DATA_PLACEHOLDER, TASK_GRAPH_HTML_TEMPLATE, TASK_GRAPH_HTML_TITLE_PLACEHOLDER } from '../../src/core/templates/task-graph-html.js';
import { WIKI_UNAVAILABLE_MESSAGES, wikiUnavailableMessage } from '../../src/core/org-task-graph-wiki.js';

const source = [
  '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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

class WikiClassList {
  private readonly values = new Set<string>();
  add(...names: string[]): void { names.forEach((name) => this.values.add(name)); }
  remove(...names: string[]): void { names.forEach((name) => this.values.delete(name)); }
  contains(name: string): boolean { return this.values.has(name); }
}

class WikiTextNode {
  constructor(public textContent: string) {}
}

class WikiNode {
  readonly children: WikiNode[] = [];
  readonly attributes: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly listeners: Record<string, Array<(event: WikiEvent) => void>> = {};
  readonly classList = new WikiClassList();
  parent: WikiNode | null = null;
  className = '';
  private explicitText = '';
  hidden = false;
  disabled = false;
  id = '';
  focused = false;
  scrolled = false;
  clientWidth = 800;
  readonly namespaceURI = 'http://www.w3.org/2000/svg';
  constructor(public readonly tagName: string) {}
  get textContent(): string {
    if (this.children.length) return this.children.map((child) => child.textContent).join('');
    return this.explicitText;
  }
  set textContent(value: string) {
    this.children.length = 0;
    this.explicitText = value;
  }
  appendChild(child: WikiNode): WikiNode { this.children.push(child); child.parent = this; return child; }
  removeChild(child: WikiNode): void {
    const index = this.children.indexOf(child);
    if (index !== -1) this.children.splice(index, 1);
  }
  get firstChild(): WikiNode | null { return this.children[0] ?? null; }
  setAttribute(name: string, value: string): void { this.attributes[name] = String(value); }
  getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
  addEventListener(type: string, handler: (event: WikiEvent) => void): void {
    (this.listeners[type] ??= []).push(handler);
  }
  dispatch(type: string, event: WikiEvent): void {
    let node: WikiNode | null = this;
    while (node) {
      (node.listeners[type] ?? []).forEach((handler) => handler(event));
      node = node.parent;
    }
  }
  closest(selector: string): WikiNode | null {
    const attribute = selector.slice(1, -1);
    let node: WikiNode | null = this;
    while (node) {
      if (node.attributes[attribute] !== undefined) return node;
      node = node.parent;
    }
    return null;
  }
  focus(): void { this.focused = true; }
  scrollIntoView(): void { this.scrolled = true; }
}

interface WikiEvent { target: WikiNode; key?: string }

function wikiDocument() {
  const ids = [
    'app', 'graph', 'change-name', 'mode-line', 'state-filters', 'search', 'wave-chips', 'startable-filter',
    'wave-toggle', 'zoom-out', 'zoom-in', 'zoom-fit', 'theme-toggle', 'wiki-open', 'sidebar', 'connection-status',
    'change-list', 'canvas', 'warnings', 'legend', 'viewport', 'canvas-empty', 'wiki-view', 'wiki-title', 'wiki-status',
    'wiki-refresh', 'wiki-back', 'wiki-meta', 'wiki-source', 'wiki-version', 'wiki-checksum', 'wiki-toc', 'wiki-content',
    'detail', 'detail-title', 'detail-close', 'detail-body', 'play', 'wave-prev', 'wave-next', 'speed', 'clock',
    'timeline-legend', 'scrub', 'fill', 'status-bar', 'task-graph-data',
  ];
  const byId: Record<string, WikiNode> = {};
  for (const id of ids) {
    byId[id] = new WikiNode(id === 'graph' ? 'svg' : 'div');
    byId[id].id = id;
  }
  const findById = (nodes: WikiNode[], id: string): WikiNode | null => {
    for (const node of nodes) {
      if (node.id === id) return node;
      const found = findById(node.children.filter((child) => child instanceof WikiNode), id);
      if (found) return found;
    }
    return null;
  };
  const document = Object.assign(new WikiNode('document'), {
    documentElement: new WikiNode('html'),
    getElementById: (id: string): WikiNode | null => byId[id] ?? findById(Object.values(byId), id),
    createElement: (tag: string): WikiNode => new WikiNode(tag),
    createElementNS: (_namespace: string, tag: string): WikiNode => new WikiNode(tag),
    createTextNode: (text: string): WikiTextNode => new WikiTextNode(text),
  });
  return {
    byId,
    document,
  };
}

function wikiRuntime(html: string, initialNodes: Array<Record<string, unknown>> = []) {
  const dom = wikiDocument();
  const requests: string[] = [];
  const requestOptions: Array<Record<string, unknown>> = [];
  let payload: unknown = { status: 'unavailable', reason: 'active_core_unavailable' };
  let responder: ((url: string, options: Record<string, unknown>) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>) | null = null;
  const window = {
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => undefined,
    location: { search: '' },
    history: { replaceState: () => undefined },
    EventSource: class {
      addEventListener(): void {}
      close(): void {}
    },
  };
  dom.byId['task-graph-data'].textContent = JSON.stringify({
    change: 'demo', stats: { nodes: initialNodes.length }, nodes: initialNodes, edges: [], treeEdges: [], steps: [], changes: [],
    serve: { change: 'demo', eventsUrl: '/api/events', snapshotUrl: '/api/graph', evidenceUrl: '/api/evidence', changeListUrl: '/api/changes' },
  });
  const script = html.split('<script>\n')[1].split('</script>')[0];
  new Function('document', 'window', 'fetch', 'AbortController', 'URLSearchParams', 'EventSource', script)(
    dom.document,
    window,
    async (url: string, options: Record<string, unknown>) => {
      requests.push(url);
      requestOptions.push(options);
      if (responder) return await responder(url, options);
      return { ok: true, status: 200, json: async () => payload };
    },
    class { abort(): void {} get signal() { return { aborted: false }; } },
    URLSearchParams,
    window.EventSource
  );
  return {
    dom,
    requests,
    requestOptions,
    setPayload(next: unknown) { payload = next; responder = null; },
    setResponder(next: ((url: string, options: Record<string, unknown>) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>) | null) {
      responder = next;
    },
    click(id: string) { dom.byId[id].dispatch('click', { target: dom.byId[id] }); },
  };
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe('task graph HTML design principles view', () => {
  it('loads once into a toc and returns without replacing the graph DOM', async () => {
    const html = renderOrgTaskGraphHtml(fixture());
    const runtime = wikiRuntime(html);
    const graphFirstChild = runtime.dom.byId.graph.children[0];
    runtime.click('theme-toggle');
    expect(runtime.dom.document.documentElement.getAttribute('data-theme')).toBe('light');
    runtime.setPayload({
      status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'a'.repeat(64),
      content: '#+TITLE: x\n* Top\nBody with ~code~.\n- one\n| a | b |\n|---+---|\n| c | d |\n** Sub\nEnd\n',
    });
    runtime.click('wiki-open');
    await settle();
    expect(runtime.requests).toEqual(['/api/wiki']);
    expect(runtime.requestOptions[0]).toMatchObject({
      headers: { accept: 'application/json' }, cache: 'no-store',
    });
    expect(runtime.dom.byId.app.classList.contains('is-wiki')).toBe(true);
    expect(runtime.dom.byId['wiki-view'].hidden).toBe(false);
    expect(runtime.dom.byId['wiki-source'].textContent).toBe('torcho-core/docs/design-principles.org');
    expect(runtime.dom.byId['wiki-toc'].children.map((node) => node.textContent)).toEqual(['Top', 'Sub']);
    expect(runtime.dom.byId['wiki-content'].children.filter((node) => node.className === 'wiki-doc__heading').map((node) => ({
      id: node.id, text: node.textContent, level: node.attributes['data-level'],
    }))).toEqual([{ id: 'wiki-section-1', text: 'Top', level: '1' }, { id: 'wiki-section-2', text: 'Sub', level: '2' }]);
    expect(runtime.dom.byId['wiki-version'].textContent).toBe('torcho-core 9.9.3');
    expect(runtime.dom.byId['wiki-checksum'].textContent).toBe('a'.repeat(64));
    expect(runtime.dom.byId['wiki-meta'].hidden).toBe(false);
    expect(runtime.dom.byId.graph.children.length).toBeGreaterThan(0);
    runtime.dom.byId['wiki-toc'].children[1].dispatch('click', { target: runtime.dom.byId['wiki-toc'].children[1] });
    expect(runtime.dom.byId['wiki-content'].children.find((node) => node.id === 'wiki-section-2')?.focused).toBe(true);
    expect(runtime.dom.byId['wiki-content'].children.find((node) => node.id === 'wiki-section-2')?.scrolled).toBe(true);
    expect(runtime.dom.byId['wiki-toc'].children[0].style.paddingLeft).toBe('6px');
    expect(runtime.dom.byId['wiki-toc'].children[1].style.paddingLeft).toBe('18px');
    expect(runtime.dom.byId['wiki-open'].getAttribute('aria-pressed')).toBe('true');
    runtime.click('wiki-back');
    expect(runtime.dom.byId.app.classList.contains('is-wiki')).toBe(false);
    expect(runtime.dom.byId['wiki-view'].hidden).toBe(true);
    expect(runtime.dom.byId['wiki-open'].getAttribute('aria-pressed')).toBe('false');
    expect(runtime.dom.byId.graph.children[0]).toBe(graphFirstChild);
    expect(runtime.dom.document.documentElement.getAttribute('data-theme')).toBe('light');
    runtime.dom.document.dispatch('keydown', { key: 'Escape', target: runtime.dom.document });
    expect(runtime.dom.byId['wiki-view'].hidden).toBe(true);
  });

  it('shows loading state immediately and ignores stale responses after closing wiki', async () => {
    const runtime = wikiRuntime(renderOrgTaskGraphHtml(fixture()));
    let resolveFirst!: (value: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
    runtime.setResponder(() => new Promise((resolve) => { resolveFirst = resolve; }));
    runtime.click('wiki-open');
    expect(runtime.dom.byId['wiki-status'].textContent).toBe('正在读取设计原则…');
    expect(runtime.dom.byId['wiki-refresh'].disabled).toBe(true);
    expect(runtime.dom.byId['wiki-meta'].hidden).toBe(true);
    expect(runtime.dom.byId['wiki-content'].children).toEqual([]);
    runtime.dom.document.dispatch('keydown', { key: 'Escape', target: runtime.dom.document });
    expect(runtime.dom.byId['wiki-view'].hidden).toBe(true);
    expect(runtime.dom.byId['wiki-refresh'].disabled).toBe(false);
    resolveFirst({
      ok: true,
      status: 200,
      json: async () => ({ status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'a'.repeat(64), content: '* Late\nlate\n' }),
    });
    await settle();
    expect(runtime.dom.byId['wiki-status'].textContent).toBe('尚未读取');
    expect(runtime.dom.byId['wiki-content'].children).toEqual([]);
    expect(runtime.dom.byId['wiki-toc'].children).toEqual([]);
  });

  it('preserves selected node detail and graph state when exiting wiki via Escape or back', async () => {
    const runtime = wikiRuntime(renderOrgTaskGraphHtml(fixture()), [
      { id: 'task-1', position: '1', title: 'Keep Selected', state: 'TODO', role: 'leaf', treeDepth: 1, treeOrder: 0, wave: 0, dependencies: [], dependents: [], waveDependencies: [], incompleteDependencies: [], files: [], resources: [], conflicts: [], blockedBy: [], descriptionBlocks: [], criteriaBlocks: [], evidenceSummaries: [], evidenceBlocks: [] },
    ]);
    const findNode = (nodes: WikiNode[]): WikiNode | undefined => {
      for (const node of nodes) {
        if (node.getAttribute('data-id') === 'task-1') return node;
        const found = findNode(node.children.filter((child) => child instanceof WikiNode));
        if (found) return found;
      }
      return undefined;
    };
    const nodeGroup = findNode(runtime.dom.byId.graph.children);
    expect(nodeGroup).toBeDefined();
    nodeGroup!.dispatch('click', { target: nodeGroup! });
    expect(runtime.dom.byId.detail.hidden).toBe(false);
    expect(runtime.dom.byId['detail-title'].textContent).toContain('Keep Selected');
    runtime.click('theme-toggle');
    const graphFirstChild = runtime.dom.byId.graph.children[0];
    runtime.setPayload({ status: 'ready', schemaVersion: 1, coreVersion: '1.2.3', contentSha256: 'f'.repeat(64), content: '* Heading   \nBody\n' });
    runtime.click('wiki-open');
    await settle();
    expect(runtime.dom.byId['wiki-toc'].children.map((node) => node.textContent)).toEqual(['Heading']);
    runtime.dom.document.dispatch('keydown', { key: 'Escape', target: runtime.dom.document });
    expect(runtime.dom.byId.app.classList.contains('is-wiki')).toBe(false);
    expect(runtime.dom.byId.detail.hidden).toBe(false);
    expect(runtime.dom.byId['detail-title'].textContent).toContain('Keep Selected');
    expect(runtime.dom.byId.graph.children[0]).toBe(graphFirstChild);
    expect(runtime.dom.document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('refreshes with fresh content and clears old text on failure', async () => {
    const runtime = wikiRuntime(renderOrgTaskGraphHtml(fixture()));
    runtime.setPayload({ status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'a'.repeat(64), content: '* Old\nold body\n' });
    runtime.click('wiki-open');
    await settle();
    expect(runtime.dom.byId['wiki-content'].children[1].textContent).toBe('old body');
    runtime.setPayload({ status: 'ready', schemaVersion: 1, coreVersion: '10.0.0', contentSha256: 'b'.repeat(64), content: '* New\nnew body\n' });
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-content'].children[1].textContent).toBe('new body');
    expect(runtime.dom.byId['wiki-version'].textContent).toBe('torcho-core 10.0.0');
    expect(runtime.dom.byId['wiki-checksum'].textContent).toBe('b'.repeat(64));
    runtime.setPayload({ status: 'unavailable', reason: 'active_core_unavailable', content: '* Leaked\nsecret\n' });
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-content'].children.map((node) => node.textContent)).toEqual([
      'Design principles are unavailable: no installed torcho-core was found. Install torcho-core and retry.',
    ]);
    expect(runtime.dom.byId['wiki-toc'].children).toEqual([]);
    expect(runtime.dom.byId['wiki-meta'].hidden).toBe(true);
    expect(runtime.dom.byId['wiki-status'].textContent).toBe('设计原则不可用');
    runtime.setPayload({ status: 'ready', schemaVersion: 1, coreVersion: '10.0.1', contentSha256: 'c'.repeat(64), content: '* Restored\nrestored body\n' });
    runtime.click('wiki-refresh');
    await settle();
    runtime.setResponder(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-status'].textContent).toBe('设计原则不可用');
    expect(runtime.dom.byId['wiki-content'].children.map((node) => node.textContent)).toEqual([
      '设计原则不可用：读取服务失败。 HTTP 500',
    ]);
    expect(runtime.dom.byId['wiki-toc'].children).toEqual([]);
    expect(runtime.dom.byId['wiki-meta'].hidden).toBe(true);
    expect(runtime.dom.byId['wiki-refresh'].disabled).toBe(false);
    runtime.setPayload(null);
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-status'].textContent).toBe('设计原则不可用');
    expect(runtime.dom.byId['wiki-refresh'].disabled).toBe(false);
    expect(runtime.dom.byId['wiki-meta'].hidden).toBe(true);
  });

  it('rejects incomplete or invalid ready payloads without rendering content', async () => {
    const runtime = wikiRuntime(renderOrgTaskGraphHtml(fixture()));
    runtime.click('wiki-open');
    await settle();
    const invalidPayloads = [
      { status: 'ready', schemaVersion: 2, coreVersion: '9.9.3', contentSha256: 'a'.repeat(64), content: '* Bad\nbody' },
      { status: 'ready', schemaVersion: 1, coreVersion: '', contentSha256: 'a'.repeat(64), content: '* Bad\nbody' },
      { status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'a'.repeat(63), content: '* Bad\nbody' },
      { status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'A'.repeat(64), content: '* Bad\nbody' },
      { status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'a'.repeat(64) },
    ];
    for (const invalid of invalidPayloads) {
      runtime.setPayload(invalid);
      runtime.click('wiki-refresh');
      await settle();
      expect(runtime.dom.byId['wiki-status'].textContent).toBe('设计原则不可用');
      expect(runtime.dom.byId['wiki-meta'].hidden).toBe(true);
      expect(runtime.dom.byId['wiki-toc'].children).toEqual([]);
      expect(runtime.dom.byId['wiki-content'].children.map((node) => node.textContent)).toEqual([
        '设计原则不可用：服务返回的就绪结果不完整。',
      ]);
    }
  });

  it('shows version mismatch without content and never loads document links', async () => {
    const runtime = wikiRuntime(renderOrgTaskGraphHtml(fixture()));
    runtime.setPayload({
      status: 'version-mismatch',
      receivedSchemaVersion: 2,
      supportedSchemaVersion: 1,
      binaryVersion: '9.9.3',
      content: '* Leaked\nsecret\n',
    });
    runtime.click('wiki-open');
    await settle();
    expect(runtime.dom.byId['wiki-status'].textContent).toBe('设计原则版本不匹配');
    expect(runtime.dom.byId['wiki-content'].children[0].textContent).toBe('更新 torcho-core 或 tspec 后重试。');
    expect(runtime.dom.byId['wiki-content'].children[1].children.map((node) => node.textContent)).toEqual([
      '已安装 torcho-core 版本', '9.9.3', '收到的契约版本', '2', '当前支持的契约版本', '1',
    ]);
    expect(runtime.dom.byId['wiki-meta'].hidden).toBe(true);
    expect(runtime.dom.byId['wiki-toc'].children).toEqual([]);
    runtime.setPayload({
      status: 'version-mismatch',
      receivedSchemaVersion: 1,
      supportedSchemaVersion: 1,
      binaryVersion: '0.1.23',
      declaredCoreVersion: '0.1.22',
      content: '* Leaked\nsecret\n',
    });
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-status'].textContent).toBe('设计原则版本不匹配');
    expect(runtime.dom.byId['wiki-content'].children[1].children.map((node) => node.textContent)).toEqual([
      '已安装 torcho-core 版本', '0.1.23', '收到的契约版本', '1', '当前支持的契约版本', '1', '输出声明的内核版本', '0.1.22',
    ]);
    expect(runtime.dom.byId['wiki-meta'].hidden).toBe(true);
    expect(runtime.dom.byId['wiki-toc'].children).toEqual([]);
    runtime.setPayload({
      status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'c'.repeat(64),
      content: '* Top\n<script>alert(1)</script> [[https://example.test][link]]\n',
    });
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-content'].children
      .filter((node) => node.className === 'wiki-doc__paragraph')
      .map((node) => node.textContent)).toEqual(['<script>alert(1)</script> [[https://example.test][link]]']);
    expect(runtime.dom.byId['wiki-content'].children.some((node) => node.tagName === 'a')).toBe(false);
  });

  it('renders supported org structures as text-only nodes and exits wiki before clearing selection', async () => {
    const runtime = wikiRuntime(renderOrgTaskGraphHtml(fixture()));
    runtime.setPayload({
      status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'd'.repeat(64),
      content: [
        '#+TITLE: ignored',
        '* Structures',
        'Inline ~alpha~ and =beta=.',
        '- bullet one',
        '+ bullet two',
        '1. first',
        '2) second',
        '| a | b |',
        '|---+---|',
        '| c | <script>d</script> |',
        '#+begin_src\tts',
        'const x = 1;',
        '#+end_src',
        '#+begin_example',
        'raw <tag>',
        '#+end_example',
        '#+TITLE: split directive',
        'same paragraph',
        '[[https://example.test][link]]',
        '',
      ].join('\r\n'),
    });
    runtime.click('wiki-open');
    await settle();
    const content = runtime.dom.byId['wiki-content'].children;
    expect(content.find((node) => node.className === 'wiki-doc__paragraph' && node.textContent.includes('alpha'))?.children
      .filter((node) => node.className === 'wiki-doc__code')
      .map((node) => node.textContent)).toEqual(['alpha', 'beta']);
    expect(content.find((node) => node.tagName === 'ul')?.children.map((node) => node.textContent)).toEqual(['bullet one', 'bullet two']);
    expect(content.find((node) => node.tagName === 'ol')?.children.map((node) => node.textContent)).toEqual(['first', 'second']);
    expect(content.find((node) => node.tagName === 'table')?.children[0].children.map((row) => row.children.map((cell) => cell.textContent)))
      .toEqual([['a', 'b'], ['c', '<script>d</script>']]);
    expect(content.find((node) => node.className === 'wiki-doc__source')?.textContent).toBe('const x = 1;');
    expect(content.filter((node) => node.className === 'wiki-doc__source')[1].textContent).toBe('raw <tag>');
    expect(content.some((node) => node.className === 'wiki-doc__paragraph' && node.textContent === '#+TITLE: split directive\nsame paragraph\n[[https://example.test][link]]')).toBe(true);
    expect(content.some((node) => node.tagName === 'img' || node.tagName === 'a')).toBe(false);
  });

  it('keeps separate verbatim spans and unmatched tilde prefixes intact', async () => {
    const runtime = wikiRuntime(renderOrgTaskGraphHtml(fixture()));
    runtime.setPayload({
      status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'e'.repeat(64),
      content: [
        '* Inline',
        'Use =first= and =second= together.',
        'Prefix ~foo=bar= tail.',
        'Mixed ~a=b~ and =c~d= stay distinct.',
        'Empty ~~ and == stay plain.',
        '',
      ].join('\n'),
    });
    runtime.click('wiki-open');
    await settle();
    const paragraph = runtime.dom.byId['wiki-content'].children.find((node) => node.className === 'wiki-doc__paragraph');
    expect(paragraph).toBeDefined();
    expect(paragraph!.children.filter((node) => node.className === 'wiki-doc__code').map((node) => node.textContent))
      .toEqual(['first', 'second', 'bar', 'a=b', 'c~d']);
    expect(paragraph!.textContent).toBe([
      'Use first and second together.',
      'Prefix ~foobar tail.',
      'Mixed a=b and c~d stay distinct.',
      'Empty ~~ and == stay plain.',
    ].join('\n'));
  });

  it('maps every server unavailable reason to the same stable message', async () => {
    const runtime = wikiRuntime(renderOrgTaskGraphHtml(fixture()));
    runtime.click('wiki-open');
    await settle();
    for (const [reason, message] of Object.entries(WIKI_UNAVAILABLE_MESSAGES)) {
      runtime.setPayload({ status: 'unavailable', reason });
      runtime.click('wiki-refresh');
      await settle();
      expect(runtime.dom.byId['wiki-content'].children.map((node) => node.textContent)).toEqual([message]);
    }
    runtime.setPayload({ status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'f'.repeat(64), content: '' });
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-content'].children.map((node) => node.textContent)).toEqual(['文档没有可显示内容。']);
    expect(runtime.dom.byId['wiki-toc'].children.map((node) => node.textContent)).toEqual(['文档没有标题。']);
    runtime.setPayload({ status: 'ready', schemaVersion: 1, coreVersion: '9.9.3', contentSha256: 'f'.repeat(64), content: 'Plain paragraph only\n' });
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-content'].children.map((node) => node.textContent)).toEqual(['Plain paragraph only']);
    expect(runtime.dom.byId['wiki-toc'].children.map((node) => node.textContent)).toEqual(['文档没有标题。']);
    for (const unknownReason of ['unknown_fixture_reason', 'constructor', 'toString']) {
      runtime.setPayload({ status: 'unavailable', reason: unknownReason });
      runtime.click('wiki-refresh');
      await settle();
      expect(runtime.dom.byId['wiki-content'].children[0].textContent).toBe(wikiUnavailableMessage(unknownReason));
      expect(runtime.dom.byId['wiki-content'].children[0].textContent).toBe(WIKI_UNAVAILABLE_MESSAGES.active_core_fixed_failed);
    }
  });

  it('updates TOC headings on refresh, clears old content on version-mismatch, and keeps fixed failures stable', async () => {
    const runtime = wikiRuntime(renderOrgTaskGraphHtml(fixture()));
    runtime.setPayload({
      status: 'ready',
      schemaVersion: 1,
      coreVersion: '1.0.0',
      contentSha256: 'a'.repeat(64),
      content: '* Old Top\nold paragraph\n',
    });
    runtime.click('wiki-open');
    await settle();
    expect(runtime.dom.byId['wiki-toc'].children.map((node) => node.textContent)).toEqual(['Old Top']);

    runtime.setPayload({
      status: 'ready',
      schemaVersion: 1,
      coreVersion: '1.1.0',
      contentSha256: 'b'.repeat(64),
      content: '* New Top\n** New Sub\nnew paragraph\n',
    });
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-toc'].children.map((node) => node.textContent)).toEqual(['New Top', 'New Sub']);
    expect(runtime.dom.byId['wiki-version'].textContent).toBe('torcho-core 1.1.0');
    expect(runtime.dom.byId['wiki-checksum'].textContent).toBe('b'.repeat(64));

    runtime.setPayload({
      status: 'version-mismatch',
      receivedSchemaVersion: 2,
      supportedSchemaVersion: 1,
      binaryVersion: '1.2.0',
      content: '* Leaked\nold or leaked\n',
    });
    runtime.click('wiki-refresh');
    await settle();
    expect(runtime.dom.byId['wiki-status'].textContent).toBe('设计原则版本不匹配');
    expect(runtime.dom.byId['wiki-meta'].hidden).toBe(true);
    expect(runtime.dom.byId['wiki-toc'].children).toEqual([]);
    expect(runtime.dom.byId['wiki-content'].textContent).not.toContain('new paragraph');
    expect(runtime.dom.byId['wiki-content'].textContent).not.toContain('Leaked');

    for (const reason of ['active_core_outside_repository', 'wsl_guest_path_unsupported'] as const) {
      runtime.setPayload({ status: 'unavailable', reason });
      runtime.click('wiki-refresh');
      await settle();
      const firstText = runtime.dom.byId['wiki-content'].children.map((node) => node.textContent);
      runtime.click('wiki-refresh');
      await settle();
      expect(runtime.dom.byId['wiki-content'].children.map((node) => node.textContent)).toEqual(firstText);
      expect(firstText).toEqual([WIKI_UNAVAILABLE_MESSAGES[reason]]);
    }
  });
});

describe('renderOrgTaskGraphHtml VERIFY state rendering', () => {
  it('renders distinct VERIFY theme tokens, legend, CSS class, and snapshot state alongside DOING and DONE', () => {
    const verifySource = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING ABORTED | DONE CANCELLED',
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent-verify',
      ':END:',
      '** DOING Working leaf',
      ':PROPERTIES:',
      ':ID: leaf-doing',
      ':DRIVER: worker-a',
      ':END:',
      '** VERIFY Waiting acceptance leaf',
      ':PROPERTIES:',
      ':ID: leaf-verify',
      ':DRIVER: worker-a',
      ':END:',
      '** DONE Done leaf',
      ':PROPERTIES:',
      ':ID: leaf-done',
      ':END:',
    ].join('\n');
    const document = parseOrgTasksDocument(verifySource, 'tasks.org');
    const graph = buildOrgTaskGraphFromContent(verifySource, 'tasks.org');
    const layout = computeOrgTaskGraphLayout({
      ...graph,
      edges: graph.edges.filter((edge) => edge.kind === 'depends_on'),
    });
    const timeline = buildOrgTaskGraphTimeline({
      nodes: layout.nodes.map((node) => {
        const entry = graph.nodes.find((item) => item.id === node.id)!;
        return {
          id: node.id,
          role: node.role,
          level: node.level,
          wave: node.wave,
          parentId: node.parentId,
          childIds: node.childIds,
          dependencies: entry.dependencies,
          evidence: entry.evidence,
        };
      }),
      edges: layout.edges,
    });
    const html = renderOrgTaskGraphHtml({ document, graph, layout, timeline, changeName: 'verify-change' });

    const verifyNode = graph.nodes.find((node) => node.id === 'leaf-verify')!;
    expect(verifyNode.state).toBe('VERIFY');
    expect(verifyNode.materializedState).toBe('VERIFY');
    expect(verifyNode.delivery.closed).toBe(false);

    expect(html).toContain('--state-verify: #58a6ff;');
    expect(html).toContain('--state-verify: #0969da;');
    expect(html).toContain('.state-VERIFY { color: var(--state-verify); }');
    expect(html).toContain('.node.is-verify .node__box { stroke: var(--state-verify); stroke-dasharray: 4 2; }');
    expect(html).toContain('background:var(--state-verify)');
    expect(html).toContain('◔ 待验收');
    expect(html).toContain("if (node.state === 'VERIFY') { return { cls: 'verify', label: '待验收', icon: '◔' }; }");
    expect(html).toContain("if (status.cls === 'verify') { classes.push('is-verify'); }");
    expect(html).toContain('"id":"leaf-verify"');
    expect(html).toContain('"state":"VERIFY"');
  });
});
