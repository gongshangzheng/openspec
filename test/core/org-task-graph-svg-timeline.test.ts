import { describe, expect, it } from 'vitest';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import {
  ORG_TASK_GRAPH_TIMELINE_HOLD_MS,
  ORG_TASK_GRAPH_TIMELINE_MAX_DURATION_MS,
  ORG_TASK_GRAPH_TIMELINE_MIN_STEP_GAP_MS,
  ORG_TASK_GRAPH_TIMELINE_WAVE_MS,
  buildOrgTaskGraphTimeline,
  type OrgTaskGraphTimeline,
  type OrgTaskGraphTimelineEdge,
  type OrgTaskGraphTimelineInput,
  type OrgTaskGraphTimelineNode,
} from '../../src/core/org-task-graph-svg-timeline.js';

const CRITERIA_SHA256 = computeCriteriaSha256('timeline fixture criteria')!;

function evidenceBlock(
  result: 'pass' | 'fail' | 'partial' | 'blocked' | 'reopened',
  recordedAt: string,
  summary = 'fixture'
): string {
  return [
    `*** [${result.toUpperCase()}] ${recordedAt} ${summary}`,
    ':PROPERTIES:',
    `:RESULT: ${result}`,
    `:CRITERIA_SHA256: ${CRITERIA_SHA256}`,
    `:RECORDED_AT: ${recordedAt}`,
    ':END:',
    'recorded body',
  ].join('\n');
}

function passEvidence(recordedAt: string): string {
  return evidenceBlock('pass', recordedAt);
}

function leaf(
  id: string,
  level: number,
  overrides: Partial<OrgTaskGraphTimelineNode> = {}
): OrgTaskGraphTimelineNode {
  return { id, role: 'leaf', level, ...overrides };
}

function timeline(input: OrgTaskGraphTimelineInput): OrgTaskGraphTimeline {
  return buildOrgTaskGraphTimeline(input);
}

function stepIndexOf(timelineResult: OrgTaskGraphTimeline, nodeId: string): number {
  const index = timelineResult.steps.findIndex((step) => step.nodeIds.includes(nodeId));
  expect(index, `node '${nodeId}' must appear in exactly one step`).toBeGreaterThanOrEqual(0);
  return index;
}

function stepTimeOf(timelineResult: OrgTaskGraphTimeline, nodeId: string): number {
  return timelineResult.steps[stepIndexOf(timelineResult, nodeId)].atMs;
}

describe('buildOrgTaskGraphTimeline', () => {
  it('replays recorded timestamps and never starts a leaf before its predecessor', () => {
    const result = timeline({
      nodes: [
        leaf('a', 0, { evidence: passEvidence('2026-01-01T00:00:00.000Z') }),
        leaf('b', 1, {
          dependencies: ['a'],
          evidence: passEvidence('2026-01-01T00:10:00.000Z'),
        }),
        leaf('c', 2, { dependencies: ['b'] }),
      ],
    });

    expect(result.mode).toBe('replay');
    expect(result.timestampedLeafCount).toBe(2);
    expect(result.unparsedTimestampCount).toBe(0);
    expect(result.waves).toBe(3);
    expect(result.steps.map((step) => step.nodeIds.join(','))).toEqual(['a', 'b,c']);
    expect(result.steps[0].atMs).toBe(0);
    expect(result.steps[0].atMs).toBeLessThan(result.steps[1].atMs);
    expect(stepTimeOf(result, 'c')).toBeGreaterThanOrEqual(stepTimeOf(result, 'b'));
    expect(result.durationMs).toBe(result.steps[result.steps.length - 1].atMs);
    expect(result.durationMs).toBeLessThanOrEqual(ORG_TASK_GRAPH_TIMELINE_MAX_DURATION_MS);
    expect(result.loopPeriodMs).toBe(result.durationMs + ORG_TASK_GRAPH_TIMELINE_HOLD_MS);
  });

  it('clamps a successor whose own timestamp precedes its predecessor', () => {
    const result = timeline({
      nodes: [
        leaf('a', 0, { evidence: passEvidence('2026-01-01T00:10:00.000Z') }),
        leaf('b', 1, {
          dependencies: ['a'],
          evidence: passEvidence('2026-01-01T00:00:00.000Z'),
        }),
        leaf('c', 2, {
          dependencies: ['b'],
          evidence: passEvidence('2026-01-01T00:20:00.000Z'),
        }),
      ],
    });

    expect(result.mode).toBe('replay');
    expect(result.timestampedLeafCount).toBe(3);
    expect(stepIndexOf(result, 'a')).toBeLessThanOrEqual(stepIndexOf(result, 'b'));
    expect(stepIndexOf(result, 'b')).toBeLessThanOrEqual(stepIndexOf(result, 'c'));
    expect(stepTimeOf(result, 'b')).toBeGreaterThanOrEqual(stepTimeOf(result, 'a'));
    expect(stepTimeOf(result, 'c')).toBeGreaterThanOrEqual(stepTimeOf(result, 'b'));
  });

  it('groups equal timestamps by document order into one step', () => {
    const shared = '2026-01-01T00:00:00.000Z';
    const result = timeline({
      nodes: [
        leaf('first', 0, { evidence: passEvidence(shared) }),
        leaf('second', 0, { evidence: passEvidence(shared) }),
      ],
    });

    expect(result.steps).toEqual([{ atMs: 0, nodeIds: ['first', 'second'] }]);
    expect(result.timestampedLeafCount).toBe(2);
    expect(result.durationMs).toBe(0);
    expect(result.loopPeriodMs).toBe(ORG_TASK_GRAPH_TIMELINE_HOLD_MS);
  });

  it('prefers the latest pass timestamp and otherwise the latest timestamped record', () => {
    const passThenFail = [
      evidenceBlock('pass', '2026-01-01T00:00:00.000Z', 'first pass'),
      evidenceBlock('fail', '2026-01-03T00:00:00.000Z', 'later regression'),
    ].join('\n');
    const failThenBlocked = [
      evidenceBlock('fail', '2026-01-01T00:00:00.000Z', 'first failure'),
      evidenceBlock('blocked', '2026-01-02T00:00:00.000Z', 'later block'),
    ].join('\n');

    const result = timeline({
      nodes: [
        leaf('pass-leaf', 0, { evidence: passThenFail }),
        leaf('blocked-leaf', 0, { evidence: failThenBlocked }),
      ],
    });

    expect(result.mode).toBe('replay');
    expect(result.timestampedLeafCount).toBe(2);
    // The pass leaf keeps 2026-01-01; the other leaf uses its latest 2026-01-02.
    // Picking the later fail record instead would reverse the order.
    expect(stepIndexOf(result, 'pass-leaf')).toBeLessThan(
      stepIndexOf(result, 'blocked-leaf')
    );
  });

  it('counts a free-text timestamp as unparsed and keeps it out of the sort', () => {
    const result = timeline({
      nodes: [
        leaf('dated', 0, { evidence: passEvidence('2026-01-01T00:00:00.000Z') }),
        leaf('free-text', 1, { evidence: passEvidence('yesterday at noon') }),
      ],
    });

    expect(result.mode).toBe('replay');
    expect(result.timestampedLeafCount).toBe(1);
    expect(result.unparsedTimestampCount).toBe(1);
    // The free-text leaf has no usable time, so it waits at the current event
    // time instead of sorting between recorded timestamps.
    expect(result.steps[0].nodeIds).toEqual(['dated', 'free-text']);
  });

  it('falls back to equal-length level waves when no leaf has a usable timestamp', () => {
    const result = timeline({
      nodes: [
        leaf('a0', 0),
        leaf('b0', 0),
        leaf('c1', 1),
        leaf('d2', 2),
        { id: 'parent', role: 'parent', level: 0, childIds: ['a0', 'b0'] },
      ],
    });

    expect(result.mode).toBe('wave-demo');
    expect(result.waves).toBe(3);
    expect(result.timestampedLeafCount).toBe(0);
    expect(result.unparsedTimestampCount).toBe(0);
    expect(result.steps).toEqual([
      { atMs: 0, nodeIds: ['a0', 'b0'] },
      { atMs: ORG_TASK_GRAPH_TIMELINE_WAVE_MS, nodeIds: ['c1'] },
      { atMs: 2 * ORG_TASK_GRAPH_TIMELINE_WAVE_MS, nodeIds: ['d2'] },
    ]);
    for (let index = 1; index < result.steps.length; index += 1) {
      expect(result.steps[index].atMs - result.steps[index - 1].atMs).toBe(
        ORG_TASK_GRAPH_TIMELINE_WAVE_MS
      );
    }
    expect(result.durationMs).toBe(2 * ORG_TASK_GRAPH_TIMELINE_WAVE_MS);
    expect(result.loopPeriodMs).toBe(result.durationMs + ORG_TASK_GRAPH_TIMELINE_HOLD_MS);
  });


  it('groups wave-demo steps by dependency wave instead of layout level', () => {
    const result = timeline({
      nodes: [
        leaf('wave-zero-a', 0, { wave: 0 }),
        leaf('wave-zero-b', 2, { wave: 0 }),
        leaf('wave-one', 1, { wave: 1 }),
        leaf('wave-two', 0, { wave: 2 }),
      ],
    });
    expect(result.mode).toBe('wave-demo');
    expect(result.waves).toBe(3);
    expect(result.steps).toEqual([
      { atMs: 0, nodeIds: ['wave-zero-a', 'wave-zero-b'] },
      { atMs: ORG_TASK_GRAPH_TIMELINE_WAVE_MS, nodeIds: ['wave-one'] },
      { atMs: 2 * ORG_TASK_GRAPH_TIMELINE_WAVE_MS, nodeIds: ['wave-two'] },
    ]);
  });

  it('still demos waves when every recorded timestamp is unusable', () => {
    const result = timeline({
      nodes: [
        leaf('soon', 0, { evidence: passEvidence('soon') }),
        leaf('bad-month', 1, { evidence: passEvidence('2026-13-01T00:00:00Z') }),
      ],
    });

    expect(result.mode).toBe('wave-demo');
    expect(result.waves).toBe(2);
    expect(result.timestampedLeafCount).toBe(0);
    expect(result.unparsedTimestampCount).toBe(2);
    expect(result.steps.map((step) => step.atMs)).toEqual([
      0,
      ORG_TASK_GRAPH_TIMELINE_WAVE_MS,
    ]);
  });

  it('compresses a long event span into the 9 second budget with 350 ms minimum gaps', () => {
    const recorded = [
      '2026-01-01T00:00:00.000Z',
      '2026-01-03T00:00:00.000Z',
      '2026-01-07T00:00:00.000Z',
      '2026-01-20T00:00:00.000Z',
      '2026-02-09T00:00:00.000Z',
    ];
    const nodes = recorded.map((timestamp, index) =>
      leaf(`leaf-${index}`, index, {
        ...(index > 0 ? { dependencies: [`leaf-${index - 1}`] } : {}),
        evidence: passEvidence(timestamp),
      })
    );

    const result = timeline({ nodes });

    expect(result.mode).toBe('replay');
    expect(result.steps).toHaveLength(recorded.length);
    expect(result.durationMs).toBeLessThanOrEqual(ORG_TASK_GRAPH_TIMELINE_MAX_DURATION_MS);
    for (let index = 1; index < result.steps.length; index += 1) {
      expect(
        result.steps[index].atMs - result.steps[index - 1].atMs
      ).toBeGreaterThanOrEqual(ORG_TASK_GRAPH_TIMELINE_MIN_STEP_GAP_MS);
    }
    expect(result.steps[result.steps.length - 1].atMs).toBe(result.durationMs);
    expect(result.loopPeriodMs).toBe(result.durationMs + ORG_TASK_GRAPH_TIMELINE_HOLD_MS);
  });

  it('shrinks the gap only as far as the budget requires when steps outnumber the 350 ms slots', () => {
    const stepCount = 40;
    const nodes = Array.from({ length: stepCount }, (_, index) =>
      leaf(`leaf-${index}`, index, {
        ...(index > 0 ? { dependencies: [`leaf-${index - 1}`] } : {}),
        evidence: passEvidence(
          new Date(Date.UTC(2026, 0, 1 + index)).toISOString()
        ),
      })
    );

    const result = timeline({ nodes });

    expect(result.steps).toHaveLength(stepCount);
    expect(result.durationMs).toBeLessThanOrEqual(ORG_TASK_GRAPH_TIMELINE_MAX_DURATION_MS);
    expect(result.steps.some((step, index) => index > 0 && step.atMs > 0)).toBe(true);
    for (let index = 1; index < result.steps.length; index += 1) {
      expect(result.steps[index].atMs).toBeGreaterThan(result.steps[index - 1].atMs);
    }
  });

  it('resolves dependencies declared as layout edges and ignores unresolved ones', () => {
    const nodes = [
      leaf('dependent', 1, { evidence: passEvidence('2026-01-01T00:00:00.000Z') }),
      leaf('predecessor', 0, { evidence: passEvidence('2026-01-02T00:00:00.000Z') }),
    ];
    const resolvedEdges: OrgTaskGraphTimelineEdge[] = [
      { fromTaskId: 'dependent', toTaskId: 'predecessor', resolved: true },
    ];

    const withEdge = timeline({ nodes, edges: resolvedEdges });
    // The recorded order would put `dependent` first; the resolved edge clamps it
    // to the predecessor's event instead, so it can no longer start earlier.
    expect(stepTimeOf(withEdge, 'dependent')).toBeGreaterThanOrEqual(
      stepTimeOf(withEdge, 'predecessor')
    );
    expect(stepIndexOf(withEdge, 'dependent')).toBeLessThanOrEqual(
      stepIndexOf(withEdge, 'predecessor')
    );

    const ignored = timeline({
      nodes,
      edges: [{ ...resolvedEdges[0], resolved: false }],
    });
    expect(stepIndexOf(ignored, 'dependent')).toBeLessThan(
      stepIndexOf(ignored, 'predecessor')
    );
  });

  it('inherits the dependency constraints of owning parents', () => {
    const result = timeline({
      nodes: [
        leaf('gate', 0, { evidence: passEvidence('2026-01-02T00:00:00.000Z') }),
        {
          id: 'group',
          role: 'parent',
          level: 0,
          dependencies: ['gate'],
          childIds: ['child'],
        },
        leaf('child', 1, {
          parentId: 'group',
          evidence: passEvidence('2026-01-01T00:00:00.000Z'),
        }),
      ],
    });

    expect(result.mode).toBe('replay');
    expect(result.waves).toBe(2);
    expect(stepTimeOf(result, 'child')).toBeGreaterThanOrEqual(stepTimeOf(result, 'gate'));
  });

  it('accepts zone-less and space separated ISO timestamps', () => {
    const result = timeline({
      nodes: [
        leaf('dated', 0, { evidence: passEvidence('2026-01-01 00:00:00') }),
        leaf('zoned', 1, { evidence: passEvidence('2026-01-01T01:00:00Z') }),
      ],
    });

    expect(result.mode).toBe('replay');
    expect(result.unparsedTimestampCount).toBe(0);
    expect(result.timestampedLeafCount).toBe(2);
    expect(stepIndexOf(result, 'dated')).toBeLessThan(stepIndexOf(result, 'zoned'));
  });

  it('returns an empty timeline without a loop for an empty graph', () => {
    const result = timeline({ nodes: [] });

    expect(result).toEqual({
      mode: 'wave-demo',
      steps: [],
      waves: 0,
      timestampedLeafCount: 0,
      unparsedTimestampCount: 0,
      durationMs: 0,
      loopPeriodMs: 0,
    });
  });

  it('is deterministic and free of clock, random and filesystem data', () => {
    const input: OrgTaskGraphTimelineInput = {
      nodes: [
        leaf('a', 0, { evidence: passEvidence('2026-01-01T00:00:00.000Z') }),
        leaf('b', 1, { dependencies: ['a'] }),
        leaf('c', 1),
      ],
    };

    const first = timeline(input);
    const second = timeline(input);
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));

    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain(process.cwd());
    expect(serialized).not.toContain('/Users/');
    expect(serialized).not.toContain('\\\\');
    expect(serialized).not.toMatch(/[A-Za-z]:[\\/]/u);
    expect(serialized).not.toContain('undefined');
  });
});
