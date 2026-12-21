import { useEffect, useState } from 'react';
import type { MergedGraphSnapshot, ModelGraph } from '../contract/index.js';
import { genericSlotContent, resolveIconMap } from '../host/index.js';

type HostIconOverrides = NonNullable<Parameters<typeof resolveIconMap>[0]>;

export interface FsmViewProps {
  readonly snapshot: MergedGraphSnapshot;
  readonly iconOverrides?: HostIconOverrides;
}

export interface MermaidDiagramProps {
  readonly id: string;
  readonly source: string;
  readonly label?: string;
}

function mermaidIdentifier(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(safe) ? safe : `n_${safe}`;
}

function mermaidLabel(value: string): string {
  return value.replace(/"/g, "'").replace(/\|/g, '/').replace(/\r?\n/g, ' ').trim();
}

export function toMermaidStateDiagram(graph: ModelGraph): string {
  const lines = ['stateDiagram-v2'];
  const identifiers = new Map<string, string>();
  for (const node of graph.nodes) {
    const key = mermaidIdentifier(node.id);
    identifiers.set(node.id, key);
    lines.push(`  state "${mermaidLabel(node.label)}" as ${key}`);
    if (node.text) lines.push(`  note right of ${key} : ${mermaidLabel(node.text)}`);
  }
  for (const edge of graph.edges) {
    const source = identifiers.get(edge.from);
    const target = identifiers.get(edge.to);
    if (!source || !target) continue;
    const label = edge.label ?? edge.kind;
    lines.push(label ? `  ${source} --> ${target} : ${mermaidLabel(label)}` : `  ${source} --> ${target}`);
  }
  return lines.join('\n');
}

export function toMermaidFlowchart(graph: ModelGraph): string {
  const lines = ['flowchart LR'];
  const identifiers = new Map<string, string>();
  for (const node of graph.nodes) {
    const key = mermaidIdentifier(node.id);
    identifiers.set(node.id, key);
    const suffix = node.kind ? `${mermaidLabel(node.kind)}: ` : '';
    lines.push(`  ${key}["${suffix}${mermaidLabel(node.label)}"]`);
  }
  for (const edge of graph.edges) {
    const source = identifiers.get(edge.from);
    const target = identifiers.get(edge.to);
    if (!source || !target) continue;
    const label = edge.label ?? edge.kind;
    lines.push(label ? `  ${source} -->|${mermaidLabel(label)}| ${target}` : `  ${source} --> ${target}`);
  }
  return lines.join('\n');
}

export function MermaidDiagram({ id, source, label }: MermaidDiagramProps) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (!source) {
      setSvg(null);
      return;
    }
    void import('mermaid')
      .then(async ({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
        const rendered = await mermaid.render(`mermaid-${mermaidIdentifier(id)}`, source);
        if (active) setSvg(rendered.svg);
      })
      .catch(() => {
        if (active) setSvg(null);
      });
    return () => {
      active = false;
    };
  }, [id, source]);
  return (
    <div className="ltg-mermaid" data-testid={`mermaid-${id}`} role="img" aria-label={label ?? id}>
      {svg ? (
        <div className="ltg-mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <pre className="ltg-mermaid-source">{source}</pre>
      )}
    </div>
  );
}

function modelGraphs(snapshot: MergedGraphSnapshot, kind: 'fsm' | 'spec'): readonly ModelGraph[] {
  const graphs = snapshot.graphs ?? [];
  return graphs.filter((graph) => {
    const normalized = graph.kind.toLowerCase();
    if (kind === 'fsm') return normalized === 'fsm' || normalized.includes('state') || normalized.includes('machine');
    return normalized === 'spec' || normalized.includes('spec') || normalized.includes('requirement');
  });
}

function EmptyModelState({ testId }: { testId: string }) {
  const empty = genericSlotContent.empty;
  return (
    <div className="ltg-view ltg-empty-panel" data-testid={testId}>
      <h3>{empty?.title}</h3>
      <p>{empty?.detail}</p>
    </div>
  );
}

export function FsmView({ snapshot }: FsmViewProps) {
  const graphs = modelGraphs(snapshot, 'fsm');
  if (graphs.length === 0) return <EmptyModelState testId="fsm-empty-state" />;
  return (
    <div className="ltg-view ltg-view--fsm" data-testid="fsm-view">
      {graphs.map((graph) => {
        const source = toMermaidStateDiagram(graph);
        const title = graph.title ?? graph.id;
        return (
          <section key={graph.id} className="ltg-model-section" data-testid={`fsm-graph-${graph.id}`}>
            <h3>{title}</h3>
            <MermaidDiagram id={`fsm-${graph.id}`} source={source} label={title} />
          </section>
        );
      })}
    </div>
  );
}

export function SpecGraphView({ snapshot }: FsmViewProps) {
  const graphs = modelGraphs(snapshot, 'spec');
  if (graphs.length === 0) return <EmptyModelState testId="spec-empty-state" />;
  return (
    <div className="ltg-view ltg-view--spec" data-testid="spec-view">
      {graphs.map((graph) => {
        const source = toMermaidFlowchart(graph);
        const title = graph.title ?? graph.id;
        return (
          <section key={graph.id} className="ltg-model-section" data-testid={`spec-graph-${graph.id}`}>
            <h3>{title}</h3>
            <MermaidDiagram id={`spec-${graph.id}`} source={source} label={title} />
          </section>
        );
      })}
    </div>
  );
}
