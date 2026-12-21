// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { mergeOverlay, validateOverlay, validateSnapshot } from '../../src/contract/index';
import {
  FsmView,
  LanesView,
  SpecGraphView,
  TasksView,
  WavesView,
  buildTaskFlow,
  groupNodesByLane,
  groupNodesByWave,
  toMermaidFlowchart,
  toMermaidStateDiagram
} from '../../src/views/index';
import fixture from '../fixtures/graph-snapshot.json';

function fixtureModels() {
  const snapshotResult = validateSnapshot(fixture.snapshot);
  if (!snapshotResult.ok) throw new Error(`fixture snapshot invalid: ${snapshotResult.error.code}`);
  const overlayResult = validateOverlay(fixture.overlay);
  if (!overlayResult.ok) throw new Error(`fixture overlay invalid: ${overlayResult.error.code}`);
  const mergedResult = mergeOverlay(snapshotResult.value, overlayResult.value);
  if (!mergedResult.ok) throw new Error(`fixture merge invalid: ${mergedResult.error.code}`);
  return { snapshot: snapshotResult.value, overlay: overlayResult.value, merged: mergedResult.value };
}

describe('task flow mapping', () => {
  it('maps the static snapshot tree and dependency modes', () => {
    const { snapshot } = fixtureModels();
    const tree = buildTaskFlow(snapshot, { mode: 'tree' });
    expect(tree.nodes).toHaveLength(5);
    expect(tree.edges).toHaveLength(4);
    expect(tree.nodes.every((node) => node.position.x >= 0 && node.position.y >= 0)).toBe(true);
    const alpha = tree.nodes.find((node) => node.id === 'task-alpha');
    expect(alpha?.data.label).toContain('Task Alpha');
    expect(alpha?.data.label).toContain('Done');

    const dependencies = buildTaskFlow(snapshot, { mode: 'dependencies' });
    expect(dependencies.edges.map((edge) => edge.id)).toEqual(['dep-alpha-beta', 'dep-beta-gamma']);
    const beta = dependencies.nodes.find((node) => node.id === 'task-beta');
    const alphaNode = dependencies.nodes.find((node) => node.id === 'task-alpha');
    expect((alphaNode?.position.x ?? 0) < (beta?.position.x ?? 0)).toBe(true);
  });

  it('maps execution and evolution labels from the runtime overlay', () => {
    const { merged } = fixtureModels();
    const execution = buildTaskFlow(merged, { mode: 'execution' });
    const beta = execution.nodes.find((node) => node.id === 'task-beta');
    expect(beta?.data.label).toContain('Running');
    expect(beta?.data.label).toContain('dependency pending');
    const staticExecution = buildTaskFlow(fixtureModels().snapshot, { mode: 'execution' });
    const staticBeta = staticExecution.nodes.find((node) => node.id === 'task-beta');
    expect(staticBeta?.data.label).toContain('Not started');
    expect(staticBeta?.data.label).not.toContain('dependency pending');

    const evolution = buildTaskFlow(merged, { mode: 'evolution' });
    const evolvedBeta = evolution.nodes.find((node) => node.id === 'task-beta');
    expect(evolvedBeta?.data.label).toContain('started');
  });
});

describe('wave and lane mapping', () => {
  it('groups tasks by dependency wave', () => {
    const { merged } = fixtureModels();
    const waves = groupNodesByWave(merged);
    expect(waves.map((group) => group.wave)).toEqual([1, 2, 3]);
    expect(waves[0]?.nodes.map((node) => node.id)).toEqual(['task-alpha']);
    expect(waves[1]?.nodes.map((node) => node.id)).toEqual(['task-beta']);
    expect(waves[2]?.nodes.map((node) => node.id)).toEqual(['task-gamma']);
  });

  it('groups nodes by lane with a kind fallback', () => {
    const { merged } = fixtureModels();
    const lanes = groupNodesByLane(merged);
    const alphaLane = lanes.find((group) => group.lane === 'alpha');
    const betaLane = lanes.find((group) => group.lane === 'beta');
    expect(alphaLane?.nodes.map((node) => node.id)).toEqual(['task-alpha', 'task-beta']);
    expect(betaLane?.nodes.map((node) => node.id)).toEqual(['task-gamma']);
    expect(lanes.some((group) => group.lane === 'change')).toBe(true);
  });
});

describe('model graph mappings', () => {
  it('maps FSM and specification graphs to Mermaid sources', () => {
    const { snapshot } = fixtureModels();
    const fsmGraph = snapshot.graphs?.find((graph) => graph.kind === 'fsm');
    const specGraph = snapshot.graphs?.find((graph) => graph.kind === 'spec');
    if (!fsmGraph || !specGraph) throw new Error('fixture graphs missing');
    const fsmSource = toMermaidStateDiagram(fsmGraph);
    expect(fsmSource).toContain('stateDiagram-v2');
    expect(fsmSource).toContain('state "Idle" as start');
    expect(fsmSource).toContain('note right of start : waiting for work');
    expect(fsmSource).toContain('start --> active : start');
    const specSource = toMermaidFlowchart(specGraph);
    expect(specSource).toContain('flowchart LR');
    expect(specSource).toContain('req_1["requirement: Snapshot contract"]');
    expect(specSource).toContain('req_1 -->|extends| req_2');
  });
});

describe('view rendering', () => {
  it('renders the static snapshot without runtime facts', () => {
    const { snapshot } = fixtureModels();
    const waves = renderToStaticMarkup(<WavesView snapshot={snapshot} />);
    expect(waves).toContain('data-testid="waves-view"');
    expect(waves).toContain('Task Alpha');
    expect(waves).toContain('Done');
    expect(waves).not.toContain('dependency pending');

    const lanes = renderToStaticMarkup(<LanesView snapshot={snapshot} />);
    expect(lanes).toContain('data-testid="lanes-view"');
    expect(lanes).toContain('data-testid="lane-alpha"');
    expect(lanes).toContain('data-testid="lane-beta"');

    const fsm = renderToStaticMarkup(<FsmView snapshot={snapshot} />);
    expect(fsm).toContain('data-testid="fsm-view"');
    expect(fsm).toContain('stateDiagram-v2');

    const spec = renderToStaticMarkup(<SpecGraphView snapshot={snapshot} />);
    expect(spec).toContain('data-testid="spec-view"');
    expect(spec).toContain('flowchart LR');

    const tasks = renderToStaticMarkup(<TasksView snapshot={snapshot} mode="tree" />);
    expect(tasks).toContain('data-testid="tasks-view"');
  });

  it('renders runtime overlay facts and host icon overrides', () => {
    const { merged } = fixtureModels();
    const waves = renderToStaticMarkup(<WavesView snapshot={merged} />);
    expect(waves).toContain('Running');
    expect(waves).toContain('dependency pending');
    const lanes = renderToStaticMarkup(<LanesView snapshot={merged} />);
    expect(lanes).toContain('Running');
    expect(lanes).toContain('dependency pending');
    const overridden = renderToStaticMarkup(
      <WavesView snapshot={merged} iconOverrides={{ taskStatus: { done: 'OK' } }} />
    );
    expect(overridden).toContain('OK Done');
  });

  it('renders empty states when no nodes or graphs are present', () => {
    const { snapshot } = fixtureModels();
    const emptySnapshot = { ...snapshot, nodes: [], edges: [], graphs: [] };
    expect(renderToStaticMarkup(<WavesView snapshot={emptySnapshot} />)).toContain('waves-empty-state');
    expect(renderToStaticMarkup(<LanesView snapshot={emptySnapshot} />)).toContain('lanes-empty-state');
    expect(renderToStaticMarkup(<FsmView snapshot={emptySnapshot} />)).toContain('fsm-empty-state');
    expect(renderToStaticMarkup(<SpecGraphView snapshot={emptySnapshot} />)).toContain('spec-empty-state');
  });
});
