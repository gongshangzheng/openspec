import { describe, expect, it } from 'vitest';
import { RESEARCH_TYP_TODO_VALUE } from '../../../src/core/research/org-entity-model.js';
import {
  parseReasoningDocument,
  validateReasoningGraph,
} from '../../../src/core/research/reasoning-records.js';
import {
  createDefaultWorktreeGraphState,
  navigateCrossGraph,
  openResearchGraph,
  projectResearchGraphsPayload,
  RUNTIME_NODE_GRAPH_CONTRACT_VERSION,
  setGraphOpen,
  toggleFoldEdgeKind,
  toggleFoldNode,
  toggleFoldSubgraph,
  type RuntimeNodeGraphProjection,
  type WorktreeResearchBaseline,
} from '../../../src/core/research/research-graph-projection.js';
import {
  applyResearchFold,
  createDefaultResearchViewState,
  navigateResearchCrossGraph,
  resolveViewerTabs,
  toggleResearchFoldEdgeKind,
  toggleResearchFoldNode,
  toggleResearchFoldSubgraph,
  validateResearchGraphsPayload,
} from '../../../packages/spec-viz/src/contract/research.js';
import { validateSnapshot } from '../../../packages/spec-viz/src/contract/validate.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const HYP_A_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const HYP_B_ID = '89e74372-2cc4-4b41-a0b4-ba5ce3ec6c95';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const OBS_ANOMALY_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const RUNTIME_NODE_1 = 'd1111111-1111-4111-8111-111111111111';
const RUNTIME_NODE_2 = 'd2222222-2222-4222-8222-222222222222';
const RUNTIME_NODE_3 = 'd3333333-3333-4333-8333-333333333333';

function buildAudioBaseline(overrides: Partial<WorktreeResearchBaseline> = {}): WorktreeResearchBaseline {
  const content = [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
    '** QUESTION Does disabling cross-frame attention increase WER?',
    ':PROPERTIES:',
    `:ID: ${QUESTION_ID}`,
    `:DOMAIN_ID: ${DOMAIN_ID}`,
    ':QUESTION: Does disabling cross-frame attention increase WER?',
    ':METRIC_REF: wer',
    ':STOP_CONDITION: sample threshold reached',
    ':VERSION: 1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** HYP HYP-A cross-frame attention helps noisy speech',
    ':PROPERTIES:',
    `:ID: ${HYP_A_ID}`,
    ':STATE: researching',
    `:QUESTION: ${QUESTION_ID}`,
    ':AUTHOR_ID: research-agent@1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** HYP HYP-B cross-frame attention hurts noisy speech',
    ':PROPERTIES:',
    `:ID: ${HYP_B_ID}`,
    ':STATE: open',
    `:QUESTION: ${QUESTION_ID}`,
    ':AUTHOR_ID: research-agent@1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** EXP 音频注意力层消融实验',
    ':PROPERTIES:',
    `:ID: ${EXP_ID}`,
    ':STATE: planned',
    `:HYP: ${HYP_A_ID}`,
    ':AUTHOR_ID: research-agent@1',
    ':VARIABLE: attention.cross_frame.enabled false -> true',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** OBS Anomaly seed WER spike',
    ':PROPERTIES:',
    `:ID: ${OBS_ANOMALY_ID}`,
    ':ATTR: anomaly',
    ':AUTHOR_ID: research-agent@1',
    ':SOURCE: artifact:audio-seed-run@v1',
    ':OBSERVED_AT: 2026-12-23T00:00:00Z',
    `:EXP: ${EXP_ID}`,
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** CONC Audio conclusion placeholder',
    ':PROPERTIES:',
    `:ID: ${CONC_ID}`,
    `:HYP: ${HYP_A_ID}`,
    `:FROM: ${EXP_ID}`,
    ':AUTHOR_ID: research-agent@1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** JUDGMENT Acceptance judgment draft',
    ':PROPERTIES:',
    `:ID: ${JUDGMENT_ID}`,
    ':JUDGE_KIND: program',
    ':JUDGE_ID: acceptance-verifier@1',
    `:TARGET: ${CONC_ID}`,
    `:EVIDENCE: ${EXP_ID}`,
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
  ].join('\n');

  const doc = parseReasoningDocument(content, 'audio.org');
  const graph = validateReasoningGraph([doc]);
  expect(graph.valid).toBe(true);

  return {
    worktreeRoot: '/worktrees/wt-audio',
    baselineRef: 'gen-1',
    domains: [doc.domain!],
    referencedDomainIds: [DOMAIN_ID],
    graph,
    questionDagEdges: [{ from: DOMAIN_ID, to: QUESTION_ID, kind: 'child' }],
    bodyLinks: [
      {
        sourceId: CONC_ID,
        targetId: 'criterion:task-1#c1',
        kind: 'conc_criterion',
        scope: ['synthetic-noisy-speech@2026-12'],
        authorizationRef: 'research.read',
        authorized: true,
        summary: 'Task 1 criterion summary',
      },
      {
        sourceId: JUDGMENT_ID,
        targetId: 'evidence:task-1#e1',
        kind: 'judgment_evidence',
        scope: ['synthetic-noisy-speech@2026-12'],
        authorizationRef: 'research.read',
        authorized: true,
        summary: 'Evidence entry summary',
      },
    ],
    expRuntimeLinks: [
      {
        expId: EXP_ID,
        runtimeNodeId: RUNTIME_NODE_1,
        scope: ['synthetic-noisy-speech@2026-12'],
        authorizationRef: 'runtime.graph.read',
      },
    ],
    ...overrides,
  };
}

function buildRuntimeSnapshot(
  overrides: Partial<RuntimeNodeGraphProjection> = {}
): RuntimeNodeGraphProjection {
  return {
    contractVersion: RUNTIME_NODE_GRAPH_CONTRACT_VERSION,
    worktreeRoot: '/worktrees/wt-audio',
    baselineRef: 'gen-1',
    authorizationRef: 'runtime.graph.read',
    nodes: [
      { id: RUNTIME_NODE_1, state: 'Verifying', kind: 'command', runId: 'run-1', terminationReason: 'succeeded', exitCode: 0 },
    ],
    edges: [],
    ...overrides,
  };
}

describe('per-worktree on-demand three-graph opening', () => {
  it('defaults all three graphs to closed and opens each independently without mutating records', () => {
    const baseline = buildAudioBaseline();
    const reader = { readerId: 'research-agent', permissions: ['research.read', 'runtime.graph.read'] };
    const defaultState = createDefaultWorktreeGraphState(baseline.worktreeRoot, baseline.baselineRef);

    expect(openResearchGraph(baseline, defaultState, reader, 'question')).toEqual({
      status: 'closed',
      graph: 'question',
      reason: 'closed_by_default',
    });
    expect(openResearchGraph(baseline, defaultState, reader, 'knowledge')).toEqual({
      status: 'closed',
      graph: 'knowledge',
      reason: 'closed_by_default',
    });
    expect(openResearchGraph(baseline, defaultState, reader, 'execution')).toEqual({
      status: 'closed',
      graph: 'execution',
      reason: 'closed_by_default',
    });

    const openState = setGraphOpen(setGraphOpen(setGraphOpen(defaultState, 'question', true), 'knowledge', true), 'execution', true);
    const runtime = buildRuntimeSnapshot();

    const qGraph = openResearchGraph(baseline, openState, reader, 'question', runtime);
    expect(qGraph.status).toBe('open');
    if (qGraph.status === 'open' && qGraph.graph === 'question') {
      expect(qGraph.nodes.map((n) => n.id)).toEqual([DOMAIN_ID, QUESTION_ID]);
    }

    const kGraph = openResearchGraph(baseline, openState, reader, 'knowledge', runtime);
    expect(kGraph.status).toBe('open');
    if (kGraph.status === 'open' && kGraph.graph === 'knowledge') {
      const obs = kGraph.nodes.find((n) => n.id === OBS_ANOMALY_ID)!;
      expect(obs.displayStatus).toBe('review_pending');
      const exp = kGraph.nodes.find((n) => n.id === EXP_ID)!;
      expect(exp.state).toBe('planned');
      // Body-link projections stay out of Research structural edges.
      expect(kGraph.edges.every((e) => e.kind === 'FROM' || e.kind === 'ASSUMES' || e.kind === 'BY' || e.kind === 'REFUTES')).toBe(true);
    }

    const eGraph = openResearchGraph(baseline, openState, reader, 'execution', runtime);
    expect(eGraph.status).toBe('open');
    if (eGraph.status === 'open' && eGraph.graph === 'execution') {
      expect(eGraph.nodes[0].state).toBe('Verifying');
      expect(eGraph.nodes[0].terminationReason).toBe('succeeded');
    }

    // Core runtime state never overwrites EXP or HYP state.
    expect(baseline.graph.entities.get(EXP_ID)?.properties.STATE).toBe('planned');
    expect(baseline.graph.entities.get(HYP_A_ID)?.properties.STATE).toBe('researching');
  });

  it('keeps knowledge graph closed without partial nodes when referencing an unauthorized domain', () => {
    const baseline = buildAudioBaseline();
    const unauthorizedReader = {
      readerId: 'guest-agent',
      permissions: ['research.read'],
      adjudicator: 'owner',
    };
    const state = setGraphOpen(createDefaultWorktreeGraphState(baseline.worktreeRoot, baseline.baselineRef), 'knowledge', true);
    const result = openResearchGraph(baseline, state, unauthorizedReader, 'knowledge');

    expect(result).toMatchObject({
      status: 'blocked',
      graph: 'knowledge',
      code: 'authorization_missing',
      missingPermission: 'research.read',
      adjudicator: 'owner',
    });
    expect('nodes' in result).toBe(false);
  });

  it('fails closed on missing or mismatched execution projection contract version', () => {
    const baseline = buildAudioBaseline();
    const reader = { readerId: 'research-agent', permissions: ['research.read', 'runtime.graph.read'], adjudicator: 'owner' };
    const state = setGraphOpen(createDefaultWorktreeGraphState(baseline.worktreeRoot, baseline.baselineRef), 'execution', true);

    expect(openResearchGraph(baseline, state, reader, 'execution')).toMatchObject({
      status: 'blocked',
      code: 'engine_unavailable',
    });
    expect(openResearchGraph(baseline, state, reader, 'execution', buildRuntimeSnapshot({ contractVersion: 'wrong-v0' }))).toMatchObject({
      status: 'blocked',
      code: 'contract_version_mismatch',
    });
    expect(openResearchGraph(baseline, state, reader, 'execution', buildRuntimeSnapshot({ worktreeRoot: '/other/wt' }))).toMatchObject({
      status: 'blocked',
      code: 'worktree_missing',
    });
  });
});

describe('authorized cross-graph navigation and anti-leakage folding', () => {
  it('navigates QUESTION -> competing HYP-A and HYP-B and CONC -> Criterion display projection', () => {
    const baseline = buildAudioBaseline();
    const reader = { readerId: 'research-agent', permissions: ['research.read'] };

    const navHyp = navigateCrossGraph(baseline, reader, QUESTION_ID, 'question_hyp');
    expect(navHyp.status).toBe('navigated');
    if (navHyp.status === 'navigated') {
      expect(navHyp.targetGraph).toBe('knowledge');
      expect(navHyp.focusIds).toEqual([HYP_A_ID, HYP_B_ID]);
    }

    const navConc = navigateCrossGraph(baseline, reader, CONC_ID, 'conc_criterion');
    expect(navConc.status).toBe('navigated');
    if (navConc.status === 'navigated') {
      expect(navConc.targetGraph).toBe('criterion_evidence');
      expect(navConc.links[0].displayOnly).toBe(true);
      expect(navConc.links[0].entersMachineClosure).toBe(false);
    }
  });

  it('folds unauthorized execution edge without leaking hidden target count or existence', () => {
    const reader = { readerId: 'research-agent', permissions: ['research.read'], adjudicator: 'owner' };
    const oneHidden = buildAudioBaseline({
      expRuntimeLinks: [
        { expId: EXP_ID, runtimeNodeId: RUNTIME_NODE_1, scope: ['synthetic-noisy-speech@2026-12'], authorizationRef: 'runtime.graph.read' },
      ],
    });
    const threeHidden = buildAudioBaseline({
      expRuntimeLinks: [
        { expId: EXP_ID, runtimeNodeId: RUNTIME_NODE_1, scope: ['synthetic-noisy-speech@2026-12'], authorizationRef: 'runtime.graph.read' },
        { expId: EXP_ID, runtimeNodeId: RUNTIME_NODE_2, scope: ['synthetic-noisy-speech@2026-12'], authorizationRef: 'runtime.graph.read' },
        { expId: EXP_ID, runtimeNodeId: RUNTIME_NODE_3, scope: ['synthetic-noisy-speech@2026-12'], authorizationRef: 'runtime.graph.read' },
      ],
    });

    const state = setGraphOpen(createDefaultWorktreeGraphState(oneHidden.worktreeRoot, oneHidden.baselineRef), 'knowledge', true);
    const resOne = openResearchGraph(oneHidden, state, reader, 'knowledge');
    const resThree = openResearchGraph(threeHidden, state, reader, 'knowledge');

    expect(resOne.status).toBe('open');
    expect(resThree.status).toBe('open');
    expect(JSON.stringify(resThree)).toBe(JSON.stringify(resOne));

    if (resOne.status === 'open' && resOne.graph === 'knowledge') {
      expect(resOne.unauthorizedCounts).toEqual({ exp_runtime: 1 });
      expect(resOne.foldedUnauthorized).toEqual([
        { sourceId: EXP_ID, kind: 'exp_runtime', code: 'authorization_missing', adjudicator: 'owner' },
      ]);
      expect(JSON.stringify(resOne)).not.toContain(RUNTIME_NODE_1);
      expect(JSON.stringify(resOne)).not.toContain(RUNTIME_NODE_2);
    }

    expect(navigateCrossGraph(threeHidden, reader, EXP_ID, 'exp_runtime')).toEqual({
      status: 'folded',
      sourceId: EXP_ID,
      kind: 'exp_runtime',
      code: 'authorization_missing',
      adjudicator: 'owner',
    });
  });

  it('supports folding by node, edge kind and subgraph as display-only state', () => {
    const baseline = buildAudioBaseline();
    const reader = { readerId: 'research-agent', permissions: ['research.read'] };
    let state = setGraphOpen(createDefaultWorktreeGraphState(baseline.worktreeRoot, baseline.baselineRef), 'knowledge', true);
    state = toggleFoldNode(state, CONC_ID);
    state = toggleFoldEdgeKind(state, 'FROM');
    state = toggleFoldSubgraph(state, 'synthetic-noisy-speech@2026-12');

    const res = openResearchGraph(baseline, state, reader, 'knowledge');
    expect(res.status).toBe('open');
    if (res.status === 'open' && res.graph === 'knowledge') {
      expect(res.edges).toEqual([]);
      expect(res.fold.hiddenDisplayEdgeCount).toBe(1);
      expect(res.nodes.every((node) => node.collapsed)).toBe(true);
    }
    // Underlying Research graph relations remain intact.
    expect(baseline.graph.relations).toHaveLength(1);
    expect(baseline.bodyLinks).toHaveLength(2);
  });
});

describe('spec-viz snapshot projection wiring and ordinary-project isolation', () => {
  it('omits Research payload completely when research.enabled is false', () => {
    const baseline = buildAudioBaseline();
    const reader = { readerId: 'research-agent', permissions: ['research.read', 'runtime.graph.read'] };
    const openState = setGraphOpen(
      setGraphOpen(
        setGraphOpen(createDefaultWorktreeGraphState(baseline.worktreeRoot, baseline.baselineRef), 'question', true),
        'knowledge',
        true
      ),
      'execution',
      true
    );

    const payload = projectResearchGraphsPayload({
      enablement: { enabled: false, researchRoot: '/worktrees/wt-audio/tspec/research', rootPresent: true },
      baseline,
      viewState: openState,
      reader,
      runtimeSnapshot: buildRuntimeSnapshot(),
    });
    expect(payload).toBeUndefined();

    const ordinarySnapshot = {
      schemaVersion: 1,
      change: { id: 'ordinary-change', title: 'Ordinary change' },
      revision: 'rev-1',
      nodes: [{ id: 'task-1', kind: 'task', title: 'Task 1' }],
      edges: [],
    };
    const validated = validateSnapshot(ordinarySnapshot);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.value.research).toBeUndefined();
      expect(resolveViewerTabs(validated.value).map((tab) => tab.id)).toEqual([
        'tasks',
        'fsm',
        'waves',
        'lanes',
      ]);
    }
  });

  it('emits default-closed and on-demand authorized payloads validated by spec-viz contract', () => {
    const baseline = buildAudioBaseline();
    const reader = { readerId: 'research-agent', permissions: ['research.read'], adjudicator: 'owner' };
    const enablement = { enabled: true, researchRoot: '/worktrees/wt-audio/tspec/research', rootPresent: true };

    const defaultPayload = projectResearchGraphsPayload({
      enablement,
      baseline,
      viewState: createDefaultWorktreeGraphState(baseline.worktreeRoot, baseline.baselineRef),
      reader,
    });
    expect(defaultPayload).toBeDefined();
    expect(defaultPayload?.graphs.question).toEqual({ status: 'closed', graph: 'question', reason: 'closed_by_default' });
    expect(defaultPayload?.graphs.knowledge).toEqual({ status: 'closed', graph: 'knowledge', reason: 'closed_by_default' });
    expect(defaultPayload?.graphs.execution).toEqual({ status: 'closed', graph: 'execution', reason: 'closed_by_default' });

    const selectiveState = setGraphOpen(
      setGraphOpen(createDefaultWorktreeGraphState(baseline.worktreeRoot, baseline.baselineRef), 'question', true),
      'knowledge',
      true
    );
    const activePayload = projectResearchGraphsPayload({
      enablement,
      baseline,
      viewState: toggleFoldNode(selectiveState, CONC_ID),
      reader,
    });
    expect(activePayload).toBeDefined();

    const rawJson = JSON.stringify(activePayload);
    expect(rawJson).not.toContain('"collapsed"');
    expect(rawJson).not.toContain('"foldState"');
    expect(rawJson).not.toContain('"openGraphs"');
    expect(rawJson).not.toContain(RUNTIME_NODE_1);

    const researchSnapshot = {
      schemaVersion: 1,
      change: { id: 'audio-research', title: 'Audio research' },
      revision: 'gen-1',
      nodes: [{ id: 'task-1', kind: 'task', title: 'Task 1' }],
      edges: [],
      research: activePayload,
    };
    const validated = validateSnapshot(researchSnapshot);
    expect(validated.ok).toBe(true);
    if (!validated.ok || !validated.value.research) return;

    expect(resolveViewerTabs(validated.value).map((tab) => tab.id)).toEqual([
      'tasks',
      'fsm',
      'waves',
      'lanes',
      'research',
    ]);
    expect(validated.value.research.graphs.execution.status).toBe('closed');

    const knowledge = validated.value.research.graphs.knowledge;
    expect(knowledge.status).toBe('open');
    if (knowledge.status === 'open' && knowledge.graph === 'knowledge') {
      expect(knowledge.unauthorizedCounts).toEqual({ exp_runtime: 1 });
      let viewState = createDefaultResearchViewState();
      viewState = toggleResearchFoldNode(viewState, CONC_ID);
      viewState = toggleResearchFoldEdgeKind(viewState, 'FROM');
      viewState = toggleResearchFoldSubgraph(viewState, 'synthetic-noisy-speech@2026-12');
      const folded = applyResearchFold(knowledge.nodes, knowledge.edges, viewState.foldState);
      expect(folded.edges).toEqual([]);
      expect(folded.hiddenDisplayEdgeCount).toBe(1);
      expect(folded.nodes.every((node) => node.collapsed)).toBe(true);
      // Underlying snapshot payload stays unmodified.
      expect(knowledge.edges).toHaveLength(1);
      expect(baseline.graph.relations).toHaveLength(1);
    }

    const navHyp = navigateResearchCrossGraph(
      validated.value.research,
      createDefaultResearchViewState(),
      QUESTION_ID,
      'question_hyp'
    );
    expect(navHyp.status).toBe('navigated');
    if (navHyp.status === 'navigated') {
      expect(navHyp.targetGraph).toBe('knowledge');
      expect(navHyp.focusIds).toEqual([HYP_A_ID, HYP_B_ID]);
      expect(navHyp.nextViewState.openGraphs.knowledge).toBe(true);
    }

    const navExec = navigateResearchCrossGraph(
      validated.value.research,
      createDefaultResearchViewState(),
      EXP_ID,
      'exp_runtime'
    );
    expect(navExec).toEqual({
      status: 'folded',
      sourceId: EXP_ID,
      kind: 'exp_runtime',
      code: 'authorization_missing',
      adjudicator: 'owner',
    });

    const invalidLeak = structuredClone(activePayload!);
    if (invalidLeak.graphs.knowledge.status === 'open') {
      (invalidLeak.graphs.knowledge.foldedUnauthorized[0] as unknown as Record<string, unknown>).targetCount = 3;
    }
    expect(validateResearchGraphsPayload(invalidLeak).ok).toBe(false);

    const missingCountKey = structuredClone(activePayload!);
    if (missingCountKey.graphs.knowledge.status === 'open') {
      delete (missingCountKey.graphs.knowledge.unauthorizedCounts as Record<string, number>).exp_runtime;
    }
    expect(validateResearchGraphsPayload(missingCountKey)).toMatchObject({
      ok: false,
      error: { code: 'missing-field', path: '$.research.graphs.knowledge.unauthorizedCounts.exp_runtime' },
    });

    for (const key of ['crossGraphLinks', 'foldedUnauthorized', 'unauthorizedCounts'] as const) {
      const closedLeak = structuredClone(activePayload!);
      (closedLeak.graphs as Record<string, unknown>).execution = {
        status: 'closed',
        graph: 'execution',
        reason: 'closed_by_default',
        [key]: key === 'unauthorizedCounts' ? {} : [],
      };
      expect(validateResearchGraphsPayload(closedLeak)).toMatchObject({
        ok: false,
        error: { code: 'invalid-type', path: `$.research.graphs.execution.${key}` },
      });

      const blockedLeak = structuredClone(activePayload!);
      (blockedLeak.graphs as Record<string, unknown>).execution = {
        status: 'blocked',
        graph: 'execution',
        code: 'authorization_missing',
        message: 'blocked',
        [key]: key === 'unauthorizedCounts' ? {} : [],
      };
      expect(validateResearchGraphsPayload(blockedLeak)).toMatchObject({
        ok: false,
        error: { code: 'invalid-type', path: `$.research.graphs.execution.${key}` },
      });
    }

    const withFocusedNodeIds = structuredClone(activePayload!) as unknown as Record<string, unknown>;
    withFocusedNodeIds.focusedNodeIds = [HYP_A_ID];
    expect(validateResearchGraphsPayload(withFocusedNodeIds)).toMatchObject({
      ok: false,
      error: { code: 'layout-field', path: '$.research.focusedNodeIds' },
    });

    const danglingFromEdge = structuredClone(activePayload!);
    if (danglingFromEdge.graphs.knowledge.status === 'open' && danglingFromEdge.graphs.knowledge.graph === 'knowledge') {
      (danglingFromEdge.graphs.knowledge.edges as { from: string; to: string; kind: string }[]).push({
        from: '00000000-0000-4000-8000-000000000000',
        to: EXP_ID,
        kind: 'FROM',
      });
    }
    expect(validateResearchGraphsPayload(danglingFromEdge)).toMatchObject({
      ok: false,
      error: { code: 'dangling-reference', path: '$.research.graphs.knowledge.edges[1].from' },
    });

    const danglingToEdge = structuredClone(activePayload!);
    if (danglingToEdge.graphs.knowledge.status === 'open' && danglingToEdge.graphs.knowledge.graph === 'knowledge') {
      (danglingToEdge.graphs.knowledge.edges as { from: string; to: string; kind: string }[]).push({
        from: CONC_ID,
        to: '00000000-0000-4000-8000-000000000000',
        kind: 'FROM',
      });
    }
    expect(validateResearchGraphsPayload(danglingToEdge)).toMatchObject({
      ok: false,
      error: { code: 'dangling-reference', path: '$.research.graphs.knowledge.edges[1].to' },
    });
  });
});
