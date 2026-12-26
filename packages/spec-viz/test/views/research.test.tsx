// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  applyResearchFold,
  createDefaultResearchViewState,
  navigateResearchCrossGraph,
  resolveViewerTabs,
  setResearchGraphOpen,
  toggleResearchFoldEdgeKind,
  toggleResearchFoldNode,
  toggleResearchFoldSubgraph,
  validateResearchGraphsPayload,
  validateSnapshot,
  type ResearchGraphsPayload,
} from '../../src/contract/index';
import { ResearchGraphsView } from '../../src/views/index';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const HYP_A_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const RUNTIME_NODE_ID = 'd1111111-1111-4111-8111-111111111111';

function buildPayload(): ResearchGraphsPayload {
  return {
    schemaVersion: 1,
    worktreeRoot: '/worktrees/wt-audio',
    baselineRef: 'gen-1',
    graphs: {
      question: {
        status: 'open',
        graph: 'question',
        nodes: [
          { id: DOMAIN_ID, kind: 'DOMAIN', scope: ['audio-attention'] },
          { id: QUESTION_ID, kind: 'QUESTION', title: 'Does cross-frame attention help?', scope: ['audio-attention'] },
        ],
        edges: [{ from: DOMAIN_ID, to: QUESTION_ID, kind: 'child' }],
        crossGraphLinks: [
          {
            sourceId: QUESTION_ID,
            targetId: HYP_A_ID,
            kind: 'question_hyp',
            scope: ['audio-attention'],
            authorizationRef: 'research.read',
            displayOnly: false,
            entersMachineClosure: false,
          },
        ],
        foldedUnauthorized: [],
        unauthorizedCounts: {},
      },
      knowledge: {
        status: 'open',
        graph: 'knowledge',
        nodes: [
          { id: HYP_A_ID, type: 'HYP', title: 'HYP-A', scope: ['audio-attention'], state: 'researching', displayStatus: 'valid' },
          { id: EXP_ID, type: 'EXP', title: 'EXP-1', scope: ['audio-attention'], state: 'planned', displayStatus: 'valid' },
          { id: CONC_ID, type: 'CONC', title: 'CONC-1', scope: ['audio-attention'], displayStatus: 'valid' },
        ],
        edges: [{ from: CONC_ID, to: EXP_ID, kind: 'FROM' }],
        crossGraphLinks: [
          {
            sourceId: CONC_ID,
            targetId: 'criterion:task-1#c1',
            kind: 'conc_criterion',
            scope: ['audio-attention'],
            authorizationRef: 'research.read',
            displayOnly: true,
            entersMachineClosure: false,
            summary: 'Task 1 criterion',
          },
        ],
        foldedUnauthorized: [
          {
            sourceId: EXP_ID,
            kind: 'exp_runtime',
            code: 'authorization_missing',
            adjudicator: 'owner',
          },
        ],
        unauthorizedCounts: { exp_runtime: 1 },
      },
      execution: {
        status: 'blocked',
        graph: 'execution',
        code: 'authorization_missing',
        message: 'missing runtime.graph.read',
        missingPermission: 'runtime.graph.read',
        adjudicator: 'owner',
      },
    },
  };
}

describe('ResearchGraphsView and contract validation', () => {
  it('omits Research tab for ordinary snapshots without research payload', () => {
    const ordinary = validateSnapshot({
      schemaVersion: 1,
      change: { id: 'ordinary', title: 'Ordinary' },
      revision: 'r1',
      nodes: [{ id: 'n1', kind: 'task', title: 'Task 1' }],
      edges: [],
    });
    expect(ordinary.ok).toBe(true);
    if (!ordinary.ok) return;
    expect(resolveViewerTabs(ordinary.value).map((tab) => tab.id)).toEqual([
      'tasks',
      'fsm',
      'waves',
      'lanes',
    ]);
  });

  it('renders all three graphs closed by default with zero nodes visible', () => {
    const html = renderToStaticMarkup(<ResearchGraphsView research={buildPayload()} />);
    expect(html).toContain('data-testid="research-closed-question"');
    expect(html).toContain('data-testid="research-closed-knowledge"');
    expect(html).toContain('data-testid="research-closed-execution"');
    expect(html).not.toContain(`data-testid="research-node-${QUESTION_ID}"`);
    expect(html).not.toContain(`data-testid="research-node-${HYP_A_ID}"`);
    expect(html).not.toContain(RUNTIME_NODE_ID);
  });

  it('renders open graphs, display-only body links, folded unauthorized counts, and blocked execution without partial nodes', () => {
    let viewState = createDefaultResearchViewState();
    viewState = setResearchGraphOpen(viewState, 'question', true);
    viewState = setResearchGraphOpen(viewState, 'knowledge', true);
    viewState = setResearchGraphOpen(viewState, 'execution', true);
    const html = renderToStaticMarkup(<ResearchGraphsView research={buildPayload()} viewState={viewState} />);

    expect(html).toContain('data-testid="research-open-question"');
    expect(html).toContain('data-testid="research-open-knowledge"');
    expect(html).toContain('data-testid="research-blocked-execution"');
    expect(html).toContain('runtime.graph.read');
    expect(html).toContain('owner');
    expect(html).toContain('data-testid="research-display-only-conc_criterion"');
    expect(html).toContain('exp_runtime: 1 folded (authorization_missing)');
    expect(html).not.toContain(RUNTIME_NODE_ID);
  });

  it('applies display-only folding and authorized cross-graph navigation without mutating the payload', () => {
    const payload = buildPayload();
    let viewState = setResearchGraphOpen(createDefaultResearchViewState(), 'knowledge', true);
    viewState = toggleResearchFoldNode(viewState, CONC_ID);
    viewState = toggleResearchFoldEdgeKind(viewState, 'FROM');
    viewState = toggleResearchFoldSubgraph(viewState, 'audio-attention');

    const knowledge = payload.graphs.knowledge;
    expect(knowledge.status).toBe('open');
    if (knowledge.status !== 'open' || knowledge.graph !== 'knowledge') return;

    const folded = applyResearchFold(knowledge.nodes, knowledge.edges, viewState.foldState);
    expect(folded.edges).toHaveLength(0);
    expect(folded.hiddenDisplayEdgeCount).toBe(1);
    expect(folded.nodes.every((node) => node.collapsed)).toBe(true);
    expect(knowledge.edges).toHaveLength(1);

    const nav = navigateResearchCrossGraph(payload, createDefaultResearchViewState(), CONC_ID, 'conc_criterion');
    expect(nav.status).toBe('navigated');
    if (nav.status === 'navigated') {
      expect(nav.targetGraph).toBe('criterion_evidence');
      expect(nav.links[0]?.displayOnly).toBe(true);
    }
  });

  it('rejects partial blocked nodes, snapshot view-state keys, structural body links, and anti-leakage violations', () => {
    const base = buildPayload();

    const blockedWithNodes = structuredClone(base);
    (blockedWithNodes.graphs.execution as unknown as Record<string, unknown>).nodes = [];
    expect(validateResearchGraphsPayload(blockedWithNodes).ok).toBe(false);

    const withFoldState = structuredClone(base) as unknown as Record<string, unknown>;
    withFoldState.foldState = { collapsedNodeIds: [], collapsedEdgeKinds: [], collapsedSubgraphs: [] };
    expect(validateResearchGraphsPayload(withFoldState).ok).toBe(false);

    const structuralBodyLink = structuredClone(base);
    if (structuralBodyLink.graphs.knowledge.status === 'open') {
      (structuralBodyLink.graphs.knowledge.edges as unknown as { from: string; to: string; kind: string }[]).push({
        from: CONC_ID,
        to: 'criterion:task-1#c1',
        kind: 'conc_criterion',
      });
    }
    expect(validateResearchGraphsPayload(structuralBodyLink).ok).toBe(false);

    const nonDisplayBodyLink = structuredClone(base);
    if (nonDisplayBodyLink.graphs.knowledge.status === 'open') {
      (nonDisplayBodyLink.graphs.knowledge.crossGraphLinks[0] as unknown as Record<string, unknown>).displayOnly = false;
    }
    expect(validateResearchGraphsPayload(nonDisplayBodyLink).ok).toBe(false);

    const countLeak = structuredClone(base);
    if (countLeak.graphs.knowledge.status === 'open') {
      (countLeak.graphs.knowledge.unauthorizedCounts as Record<string, number>).exp_runtime = 2;
    }
    expect(validateResearchGraphsPayload(countLeak).ok).toBe(false);

    const targetLeak = structuredClone(base);
    if (targetLeak.graphs.knowledge.status === 'open') {
      (targetLeak.graphs.knowledge.foldedUnauthorized[0] as unknown as Record<string, unknown>).targetId = RUNTIME_NODE_ID;
    }
    expect(validateResearchGraphsPayload(targetLeak).ok).toBe(false);

    const missingCountKey = structuredClone(base);
    if (missingCountKey.graphs.knowledge.status === 'open') {
      delete (missingCountKey.graphs.knowledge.unauthorizedCounts as Record<string, number>).exp_runtime;
    }
    expect(validateResearchGraphsPayload(missingCountKey)).toMatchObject({
      ok: false,
      error: { code: 'missing-field', path: '$.research.graphs.knowledge.unauthorizedCounts.exp_runtime' },
    });

    for (const key of ['crossGraphLinks', 'foldedUnauthorized', 'unauthorizedCounts'] as const) {
      const blockedLeak = structuredClone(base);
      (blockedLeak.graphs.execution as unknown as Record<string, unknown>)[key] = key === 'unauthorizedCounts' ? {} : [];
      expect(validateResearchGraphsPayload(blockedLeak)).toMatchObject({
        ok: false,
        error: { code: 'invalid-type', path: `$.research.graphs.execution.${key}` },
      });

      const closedLeak = structuredClone(base);
      (closedLeak.graphs as Record<string, unknown>).question = {
        status: 'closed',
        graph: 'question',
        reason: 'closed_by_default',
        [key]: key === 'unauthorizedCounts' ? {} : [],
      };
      expect(validateResearchGraphsPayload(closedLeak)).toMatchObject({
        ok: false,
        error: { code: 'invalid-type', path: `$.research.graphs.question.${key}` },
      });
    }

    const withFocusedNodeIds = structuredClone(base) as unknown as Record<string, unknown>;
    withFocusedNodeIds.focusedNodeIds = [HYP_A_ID];
    expect(validateResearchGraphsPayload(withFocusedNodeIds)).toMatchObject({
      ok: false,
      error: { code: 'layout-field', path: '$.research.focusedNodeIds' },
    });

    const danglingEdge = structuredClone(base);
    if (danglingEdge.graphs.knowledge.status === 'open') {
      (danglingEdge.graphs.knowledge.edges as { from: string; to: string; kind: string }[]).push({
        from: CONC_ID,
        to: '00000000-0000-4000-8000-000000000000',
        kind: 'FROM',
      });
    }
    expect(validateResearchGraphsPayload(danglingEdge)).toMatchObject({
      ok: false,
      error: { code: 'dangling-reference', path: '$.research.graphs.knowledge.edges[1].to' },
    });
  });
});
