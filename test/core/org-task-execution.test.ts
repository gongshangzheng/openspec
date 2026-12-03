import { describe, expect, it } from 'vitest';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { evaluateOrgTaskExecution, selectNextOrgTask } from '../../src/core/org-task-execution.js';
import { parseOrgTasksDocument, type OrgTaskState } from '../../src/core/parsers/org-tasks.js';

const MODEL = '#+OPENSPEC_TASK_MODEL: leaf-v1';

function evidenceEntry(
  result: 'pass' | 'fail' | 'partial' | 'blocked' | 'reopened',
  criteriaSha256: string,
  stars = '****',
  label = result.toUpperCase()
): string {
  return [
    `${stars} [${label}] Check`,
    ':PROPERTIES:',
    `:RESULT: ${result}`,
    `:CRITERIA_SHA256: ${criteriaSha256}`,
    ':RECORDED_AT: 2026-12-02T12:00:00Z',
    ':END:',
    `Recorded ${result}`,
  ].join('\n');
}

function makeTaskBlock(options: {
  stars: string;
  state: OrgTaskState;
  id: string;
  title: string;
  dependsOn?: string[];
  criteria?: string;
  evidence?: string[];
  cancellation?: string;
}): string {
  const childStars = options.stars + '*';
  const lines = [
    `${options.stars} ${options.state} ${options.title}`,
    ':PROPERTIES:',
    `:ID: ${options.id}`,
    ...(options.dependsOn?.length ? [`:DEPENDS_ON: ${options.dependsOn.join(', ')}`] : []),
    ':END:',
  ];
  if (options.criteria !== undefined) {
    lines.push(`${childStars} Acceptance Criteria`, options.criteria);
  }
  if (options.evidence?.length) {
    lines.push(`${childStars} Evidence`, ...options.evidence);
  }
  if (options.cancellation !== undefined) {
    lines.push(`${childStars} Cancellation`, options.cancellation);
  }
  return lines.join('\n');
}

describe('org-task-execution', () => {
  it('enforces multi-level inherited prerequisites on unequal-depth trees separately from delivery', () => {
    const buildTree = (doneSet: { A?: boolean; X?: boolean; Y?: boolean; B1?: boolean }) => {
      const sha = computeCriteriaSha256('Check passes')!;
      return [
        MODEL,
        makeTaskBlock({
          stars: '*',
          state: doneSet.A ? 'DONE' : 'TODO',
          id: 'A',
          title: 'Prereq A',
          criteria: 'Check passes',
          evidence: doneSet.A ? [evidenceEntry('pass', sha, '***')] : undefined,
        }),
        makeTaskBlock({
          stars: '*',
          state: doneSet.X ? 'DONE' : 'TODO',
          id: 'X',
          title: 'Prereq X',
          criteria: 'Check passes',
          evidence: doneSet.X ? [evidenceEntry('pass', sha, '***')] : undefined,
        }),
        makeTaskBlock({
          stars: '*',
          state: doneSet.Y ? 'DONE' : 'TODO',
          id: 'Y',
          title: 'Prereq Y',
          criteria: 'Check passes',
          evidence: doneSet.Y ? [evidenceEntry('pass', sha, '***')] : undefined,
        }),
        makeTaskBlock({
          stars: '*',
          state: 'TODO',
          id: 'B',
          title: 'Parent B',
          dependsOn: ['A'],
        }),
        makeTaskBlock({
          stars: '**',
          state: doneSet.B1 ? 'DONE' : 'TODO',
          id: 'B1',
          title: 'Direct leaf B1',
          criteria: 'Check passes',
          evidence: doneSet.B1 ? [evidenceEntry('pass', sha, '****')] : undefined,
        }),
        makeTaskBlock({
          stars: '**',
          state: 'TODO',
          id: 'B2',
          title: 'Nested parent B2',
          dependsOn: ['X'],
        }),
        makeTaskBlock({
          stars: '***',
          state: 'TODO',
          id: 'B2a',
          title: 'Deep leaf B2a',
          dependsOn: ['Y'],
          criteria: 'Check passes',
        }),
      ].join('\n');
    };

    const blocked = evaluateOrgTaskExecution(parseOrgTasksDocument(buildTree({ B1: true }), 'tasks.org'));
    expect(blocked.byId.get('B')?.entry.ready).toBe(false);
    expect(blocked.byId.get('B1')?.entry).toMatchObject({
      ready: false,
      ownDependencies: [],
      effectiveDependencies: ['A'],
      blockedBy: [{ dependencyId: 'A', sourceTaskId: 'B', inherited: true, reason: 'not_delivered' }],
    });
    // B1 is marked DONE with passing evidence, but blocked entry prevents delivery.
    expect(blocked.byId.get('B1')?.delivery).toMatchObject({
      delivered: false,
      closed: false,
      reason: 'entry_blocked',
    });
    expect(blocked.byId.get('B2a')?.entry).toMatchObject({
      ready: false,
      effectiveDependencies: ['A', 'X', 'Y'],
      blockedBy: [
        { dependencyId: 'A', sourceTaskId: 'B', inherited: true, reason: 'not_delivered' },
        { dependencyId: 'X', sourceTaskId: 'B2', inherited: true, reason: 'not_delivered' },
        { dependencyId: 'Y', sourceTaskId: 'B2a', inherited: false, reason: 'not_delivered' },
      ],
    });

    const afterA = evaluateOrgTaskExecution(parseOrgTasksDocument(buildTree({ A: true, B1: true }), 'tasks.org'));
    expect(afterA.byId.get('B')?.entry.ready).toBe(true);
    expect(afterA.byId.get('B1')?.entry.ready).toBe(true);
    expect(afterA.byId.get('B1')?.delivery.delivered).toBe(true);
    expect(afterA.byId.get('B2')?.entry.ready).toBe(false);
    expect(afterA.byId.get('B2a')?.entry.blockedBy.map((b) => b.dependencyId)).toEqual(['X', 'Y']);

    const afterAX = evaluateOrgTaskExecution(parseOrgTasksDocument(buildTree({ A: true, X: true }), 'tasks.org'));
    expect(afterAX.byId.get('B2')?.entry.ready).toBe(true);
    expect(afterAX.byId.get('B2a')?.entry.ready).toBe(false);
    expect(afterAX.byId.get('B2a')?.entry.blockedBy).toEqual([
      { dependencyId: 'Y', sourceTaskId: 'B2a', inherited: false, reason: 'not_delivered' },
    ]);
  });

  it.each<OrgTaskState>(['TODO', 'DOING', 'DONE', 'CANCELLED'])(
    'derives parent delivery solely from entry and descendant leaves regardless of parent heading state %s',
    (parentState) => {
      const sha = computeCriteriaSha256('Leaf work verified')!;
      const deliveredDoc = [
        MODEL,
        makeTaskBlock({
          stars: '*',
          state: parentState,
          id: 'P',
          title: 'Parent summary',
        }),
        makeTaskBlock({
          stars: '**',
          state: 'DONE',
          id: 'L1',
          title: 'Leaf 1',
          criteria: 'Leaf work verified',
          evidence: [evidenceEntry('pass', sha, '****')],
        }),
        makeTaskBlock({
          stars: '**',
          state: 'TODO',
          id: 'P2',
          title: 'Nested parent',
        }),
        makeTaskBlock({
          stars: '***',
          state: 'DONE',
          id: 'L2',
          title: 'Leaf 2',
          criteria: 'Leaf work verified',
          evidence: [evidenceEntry('pass', sha, '*****')],
        }),
        makeTaskBlock({
          stars: '*',
          state: 'TODO',
          id: 'C',
          title: 'Downstream C',
          dependsOn: ['P'],
          criteria: 'Leaf work verified',
        }),
      ].join('\n');

      const deliveredGraph = evaluateOrgTaskExecution(parseOrgTasksDocument(deliveredDoc, 'tasks.org'));
      expect(deliveredGraph.byId.get('P')).toMatchObject({
        role: 'parent',
        ancestorIds: [],
        childIds: ['L1', 'P2'],
        descendantLeafIds: ['L1', 'L2'],
        entry: { ready: true },
        delivery: { delivered: true, closed: true, cancelled: false, reason: 'delivered', undeliveredChildIds: [] },
        summary: { leafCount: 2, deliveredLeafCount: 2, cancelledLeafCount: 0, closedLeafCount: 2, incompleteLeafCount: 0 },
      });
      expect(deliveredGraph.byId.get('P')?.delivery.evidence).toBeUndefined();
      expect(deliveredGraph.byId.get('C')?.entry.ready).toBe(true);
      expect(deliveredGraph.summary).toEqual({
        leafCount: 3,
        deliveredLeafCount: 2,
        cancelledLeafCount: 0,
        closedLeafCount: 2,
        incompleteLeafCount: 1,
      });

      const incompleteDoc = [
        MODEL,
        makeTaskBlock({
          stars: '*',
          state: 'DONE',
          id: 'P',
          title: 'Prematurely DONE parent with own pass evidence',
          criteria: 'Leaf work verified',
          evidence: [evidenceEntry('pass', sha, '***')],
        }),
        makeTaskBlock({
          stars: '**',
          state: 'DOING',
          id: 'L1',
          title: 'Still doing',
          criteria: 'Leaf work verified',
        }),
        makeTaskBlock({
          stars: '*',
          state: 'TODO',
          id: 'C',
          title: 'Downstream C',
          dependsOn: ['P'],
          criteria: 'Leaf work verified',
        }),
      ].join('\n');

      const blockedGraph = evaluateOrgTaskExecution(parseOrgTasksDocument(incompleteDoc, 'tasks.org'));
      expect(blockedGraph.byId.get('P')?.delivery).toMatchObject({
        delivered: false,
        closed: false,
        reason: 'undelivered_children',
        undeliveredChildIds: ['L1'],
      });
      expect(blockedGraph.byId.get('C')?.entry.ready).toBe(false);
      expect(blockedGraph.byId.get('C')?.entry.blockedBy).toEqual([
        { dependencyId: 'P', sourceTaskId: 'C', inherited: false, reason: 'not_delivered' },
      ]);
    }
  );

  it('blocks delivery and downstream entry on missing, stale, or overridden evidence, and recovers on fresh pass', () => {
    const oldSha = computeCriteriaSha256('Old criterion')!;
    const currentSha = computeCriteriaSha256('Current criterion')!;

    const docText = [
      MODEL,
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'stale-leaf',
        title: 'Stale leaf',
        criteria: 'Current criterion',
        evidence: [evidenceEntry('pass', oldSha, '***')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'reopened-leaf',
        title: 'Overridden by reopened',
        criteria: 'Current criterion',
        evidence: [evidenceEntry('pass', currentSha, '***'), evidenceEntry('reopened', currentSha, '***')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'failed-leaf',
        title: 'Overridden by fail',
        criteria: 'Current criterion',
        evidence: [evidenceEntry('pass', currentSha, '***'), evidenceEntry('fail', currentSha, '***')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'missing-criteria',
        title: 'No criteria',
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'missing-evidence',
        title: 'No evidence',
        criteria: 'Current criterion',
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'recovered-leaf',
        title: 'Reopened then re-passed',
        criteria: 'Current criterion',
        evidence: [
          evidenceEntry('pass', currentSha, '***'),
          evidenceEntry('reopened', currentSha, '***'),
          evidenceEntry('pass', currentSha, '***'),
        ],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'wait-stale',
        title: 'Waits on stale',
        dependsOn: ['stale-leaf'],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'wait-reopened',
        title: 'Waits on reopened',
        dependsOn: ['reopened-leaf'],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'wait-recovered',
        title: 'Waits on recovered',
        dependsOn: ['recovered-leaf'],
      }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.byId.get('stale-leaf')?.delivery).toMatchObject({ delivered: false, closed: false, reason: 'stale_evidence' });
    expect(graph.byId.get('reopened-leaf')?.delivery).toMatchObject({ delivered: false, closed: false, reason: 'latest_not_pass' });
    expect(graph.byId.get('failed-leaf')?.delivery).toMatchObject({ delivered: false, closed: false, reason: 'latest_not_pass' });
    expect(graph.byId.get('missing-criteria')?.delivery).toMatchObject({ delivered: false, closed: false, reason: 'missing_criteria' });
    expect(graph.byId.get('missing-evidence')?.delivery).toMatchObject({ delivered: false, closed: false, reason: 'missing_evidence' });
    expect(graph.byId.get('recovered-leaf')?.delivery).toMatchObject({ delivered: true, closed: true, reason: 'delivered' });

    expect(graph.byId.get('wait-stale')?.entry.ready).toBe(false);
    expect(graph.byId.get('wait-reopened')?.entry.ready).toBe(false);
    expect(graph.byId.get('wait-recovered')?.entry.ready).toBe(true);
  });

  it('treats cancelled leaves as closed without delivery and releases downstream depending on cancelled leaves or parents', () => {
    const sha = computeCriteriaSha256('Done criteria')!;
    const docText = [
      MODEL,
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'mixed-parent', title: 'Mixed parent' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'done-child',
        title: 'Done child',
        criteria: 'Done criteria',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({
        stars: '**',
        state: 'CANCELLED',
        id: 'cancelled-child',
        title: 'Cancelled child',
        cancellation: 'Superseded',
      }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'all-cancelled-parent', title: 'All cancelled parent' }),
      makeTaskBlock({
        stars: '**',
        state: 'CANCELLED',
        id: 'c1',
        title: 'Cancelled 1',
        cancellation: 'Dropped',
      }),
      makeTaskBlock({
        stars: '*',
        state: 'CANCELLED',
        id: 'invalid-cancel',
        title: 'Missing cancellation record',
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'after-leaf',
        title: 'Depends on cancelled leaf',
        dependsOn: ['cancelled-child'],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'after-parent',
        title: 'Depends on mixed parent',
        dependsOn: ['mixed-parent'],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'after-all-cancelled',
        title: 'Depends on all-cancelled parent',
        dependsOn: ['all-cancelled-parent'],
      }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.byId.get('cancelled-child')?.delivery).toMatchObject({
      delivered: false,
      closed: true,
      cancelled: true,
      reason: 'cancelled',
    });
    expect(graph.byId.get('invalid-cancel')?.delivery).toMatchObject({
      delivered: false,
      closed: false,
      cancelled: false,
      reason: 'invalid_cancellation',
    });
    expect(graph.byId.get('mixed-parent')?.delivery).toMatchObject({
      delivered: false,
      closed: true,
      cancelled: false,
      reason: 'undelivered_children',
      undeliveredChildIds: ['cancelled-child'],
    });
    expect(graph.byId.get('mixed-parent')?.summary).toEqual({
      leafCount: 2,
      deliveredLeafCount: 1,
      cancelledLeafCount: 1,
      closedLeafCount: 2,
      incompleteLeafCount: 0,
    });
    expect(graph.byId.get('all-cancelled-parent')?.delivery).toMatchObject({
      delivered: false,
      closed: true,
      reason: 'undelivered_children',
      undeliveredChildIds: ['c1'],
    });

    expect(graph.byId.get('after-leaf')?.entry).toMatchObject({
      ready: true,
      blockedBy: [],
    });
    expect(graph.byId.get('after-leaf')?.delivery).toMatchObject({ delivered: false, closed: false });
    expect(graph.byId.get('after-parent')?.entry).toMatchObject({ ready: true, blockedBy: [] });
    expect(graph.byId.get('after-all-cancelled')?.entry.ready).toBe(true);
    // The release covers parents too: a subtree closed by cancellation derives DONE state and
    // still delivers nothing of its own.
    expect(graph.byId.get('mixed-parent')?.derivedState).toBe('DONE');
    expect(graph.byId.get('all-cancelled-parent')?.derivedState).toBe('DONE');
    expect(graph.byId.get('mixed-parent')?.delivery.delivered).toBe(false);
    expect(graph.summary).toMatchObject({
      deliveredLeafCount: 1,
      cancelledLeafCount: 2,
      closedLeafCount: 3,
    });
  });

  it('keeps an ABORTED subtree WAITING and blocked while a cancelled sibling still releases its own dependents', () => {
    const sha = computeCriteriaSha256('Delivered')!;
    const docText = [
      MODEL,
      makeTaskBlock({ stars: '*', state: 'WAITING', id: 'mixed', title: 'Mixed subtree' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'mixed-done',
        title: 'Delivered leaf',
        criteria: 'Delivered',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
      makeTaskBlock({
        stars: '**',
        state: 'CANCELLED',
        id: 'mixed-dropped',
        title: 'Dropped leaf',
        cancellation: 'No longer needed',
      }),
      makeTaskBlock({ stars: '**', state: 'ABORTED', id: 'mixed-failed', title: 'Failed leaf' }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'after-mixed',
        title: 'Depends on mixed subtree',
        dependsOn: ['mixed'],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'after-dropped',
        title: 'Depends on the cancelled leaf',
        dependsOn: ['mixed-dropped'],
      }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.byId.get('mixed')).toMatchObject({
      materializedState: 'WAITING',
      derivedState: 'WAITING',
      staleState: false,
    });
    expect(graph.byId.get('mixed')?.delivery).toMatchObject({ delivered: false, closed: false });
    expect(graph.byId.get('after-mixed')?.entry).toMatchObject({
      ready: false,
      blockedBy: [{ dependencyId: 'mixed', sourceTaskId: 'after-mixed', inherited: false, reason: 'aborted' }],
    });
    // Cancelling one leaf releases the leaves that depend on it, but never the failed subtree.
    expect(graph.byId.get('after-dropped')?.entry.ready).toBe(true);
    // The ABORTED leaf is the earliest unfinished leaf, so next reports it instead of skipping
    // ahead to the blocked dependent or claiming everything is complete.
    expect(selectNextOrgTask(graph)).toEqual({
      state: 'blocked',
      taskId: '1.3',
      position: '1.3',
      orgId: 'mixed-failed',
      incomplete: [],
      unknown: [],
      reason: 'ABORTED leaf is not runnable; reopen it to retry or cancel it',
    });
  });

  it('derives TODO, DOING, DONE, and WAITING parent states from descendant leaves', () => {
    const sha = computeCriteriaSha256('Leaf verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'parent-todo', title: 'Parent todo' }),
      makeTaskBlock({ stars: '**', state: 'TODO', id: 'leaf-todo', title: 'Leaf todo' }),
      makeTaskBlock({ stars: '*', state: 'DOING', id: 'parent-doing', title: 'Parent doing' }),
      makeTaskBlock({ stars: '**', state: 'DOING', id: 'leaf-doing', title: 'Leaf doing' }),
      makeTaskBlock({ stars: '*', state: 'DONE', id: 'parent-done', title: 'Parent done' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'leaf-done',
        title: 'Leaf done',
        criteria: 'Leaf verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({ stars: '*', state: 'WAITING', id: 'parent-waiting', title: 'Parent waiting' }),
      makeTaskBlock({ stars: '**', state: 'TODO', id: 'nested-parent', title: 'Nested parent' }),
      makeTaskBlock({ stars: '***', state: 'ABORTED', id: 'leaf-aborted', title: 'Aborted leaf' }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));

    expect(graph.byId.get('parent-todo')).toMatchObject({
      materializedState: 'TODO',
      derivedState: 'TODO',
      staleState: false,
    });
    expect(graph.byId.get('parent-doing')).toMatchObject({
      materializedState: 'DOING',
      derivedState: 'DOING',
      staleState: false,
    });
    expect(graph.byId.get('parent-done')).toMatchObject({
      materializedState: 'DONE',
      derivedState: 'DONE',
      staleState: false,
    });
    expect(graph.byId.get('parent-waiting')).toMatchObject({
      materializedState: 'WAITING',
      derivedState: 'WAITING',
      staleState: false,
    });
    // ABORTED anywhere in the subtree waits the whole branch, including a still-unstarted nested parent.
    expect(graph.byId.get('nested-parent')).toMatchObject({
      materializedState: 'TODO',
      derivedState: 'WAITING',
      staleState: true,
    });
    expect(graph.byId.get('leaf-aborted')).toMatchObject({ derivedState: 'ABORTED', staleState: false });
    expect(graph.byId.get('leaf-todo')).toMatchObject({ derivedState: 'TODO', staleState: false });
    expect(graph.byId.get('leaf-doing')).toMatchObject({ derivedState: 'DOING', staleState: false });
    expect(graph.byId.get('leaf-done')).toMatchObject({ derivedState: 'DONE', staleState: false });
  });

  it('counts CANCELLED as closed and drops a DONE parent back to DOING when a leaf is reopened', () => {
    const sha = computeCriteriaSha256('Leaf verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'all-cancelled-parent', title: 'All cancelled parent' }),
      makeTaskBlock({
        stars: '**',
        state: 'CANCELLED',
        id: 'cancelled-one',
        title: 'Cancelled one',
        cancellation: 'No longer needed',
      }),
      makeTaskBlock({
        stars: '**',
        state: 'CANCELLED',
        id: 'cancelled-two',
        title: 'Cancelled two',
        cancellation: 'No longer needed',
      }),
      makeTaskBlock({ stars: '*', state: 'DONE', id: 'mixed-done-parent', title: 'Done with a dropped sibling' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'done-leaf',
        title: 'Done leaf',
        criteria: 'Leaf verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({
        stars: '**',
        state: 'CANCELLED',
        id: 'cancelled-sibling',
        title: 'Cancelled sibling',
        cancellation: 'No longer needed',
      }),
      makeTaskBlock({ stars: '*', state: 'DONE', id: 'reopened-parent', title: 'Parent whose leaf was reopened' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'finished-leaf',
        title: 'Finished leaf',
        criteria: 'Leaf verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({ stars: '**', state: 'DOING', id: 'reopened-leaf', title: 'Reopened leaf' }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));

    expect(graph.byId.get('all-cancelled-parent')).toMatchObject({
      materializedState: 'TODO',
      derivedState: 'DONE',
      staleState: true,
    });
    expect(graph.byId.get('mixed-done-parent')).toMatchObject({
      materializedState: 'DONE',
      derivedState: 'DONE',
      staleState: false,
    });
    expect(graph.byId.get('reopened-parent')).toMatchObject({
      materializedState: 'DONE',
      derivedState: 'DOING',
      staleState: true,
    });
    // The reopened leaf keeps its own DOING title while the finished sibling stays DONE.
    expect(graph.byId.get('reopened-leaf')).toMatchObject({ derivedState: 'DOING', staleState: false });
    // Delivery still requires a valid pass per leaf, so cancellation closes without delivering the parent.
    expect(graph.byId.get('mixed-done-parent')?.delivery).toMatchObject({
      delivered: false,
      closed: true,
      reason: 'undelivered_children',
      undeliveredChildIds: ['cancelled-sibling'],
    });
  });

  it('derives DOING for partially delivered subtrees and marks stale parent titles', () => {
    const sha = computeCriteriaSha256('Leaf verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'partial-parent', title: 'Partial parent' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'delivered-leaf',
        title: 'Delivered leaf',
        criteria: 'Leaf verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({ stars: '**', state: 'TODO', id: 'pending-leaf', title: 'Not started leaf' }),
      makeTaskBlock({ stars: '*', state: 'DOING', id: 'stale-parent', title: 'Stale heading' }),
      makeTaskBlock({ stars: '**', state: 'TODO', id: 'stale-child-one', title: 'Stale child one' }),
      makeTaskBlock({ stars: '**', state: 'TODO', id: 'stale-child-two', title: 'Stale child two' }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));

    expect(graph.byId.get('partial-parent')).toMatchObject({
      materializedState: 'TODO',
      derivedState: 'DOING',
      staleState: true,
      staleStateReason: 'Materialized state TODO does not match derived state DOING',
    });
    expect(graph.byId.get('partial-parent')?.delivery).toMatchObject({
      delivered: false,
      closed: false,
      reason: 'undelivered_children',
      undeliveredChildIds: ['pending-leaf'],
    });
    expect(graph.byId.get('stale-parent')).toMatchObject({
      materializedState: 'DOING',
      derivedState: 'TODO',
      staleState: true,
      staleStateReason: 'Materialized state DOING does not match derived state TODO',
    });
    expect(graph.byId.get('stale-child-one')?.staleState).toBe(false);
    expect(graph.byId.get('stale-child-one')?.staleStateReason).toBeUndefined();
  });

  it('prevents infinite recursion and false delivery on dependency/containment cycles while keeping independent branches working', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'self-loop',
        title: 'Depends on self',
        dependsOn: ['self-loop'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'anc-parent', title: 'Ancestor parent' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'anc-leaf',
        title: 'Leaf waits on own parent',
        dependsOn: ['anc-parent'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'P1', title: 'Subtree 1' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'L1',
        title: 'Leaf 1 waits on Subtree 2',
        dependsOn: ['P2'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'P2', title: 'Subtree 2' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'L2',
        title: 'Leaf 2 waits on Subtree 1',
        dependsOn: ['P1'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'U',
        title: 'Independent delivered',
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'V',
        title: 'Independent ready',
        dependsOn: ['U'],
      }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.byId.get('self-loop')?.entry.ready).toBe(false);
    expect(graph.byId.get('self-loop')?.delivery.delivered).toBe(false);
    expect(graph.byId.get('anc-leaf')?.entry.ready).toBe(false);
    expect(graph.byId.get('anc-leaf')?.delivery.delivered).toBe(false);
    expect(graph.byId.get('anc-parent')?.delivery.delivered).toBe(false);
    expect(graph.byId.get('P1')?.delivery.delivered).toBe(false);
    expect(graph.byId.get('L1')?.delivery.delivered).toBe(false);
    expect(graph.byId.get('P2')?.delivery.delivered).toBe(false);
    expect(graph.byId.get('L2')?.delivery.delivered).toBe(false);

    expect(graph.byId.get('U')?.delivery.delivered).toBe(true);
    expect(graph.byId.get('V')?.entry.ready).toBe(true);
    expect(graph.diagnostics.map((d) => d.code)).toEqual([
      'dependency_cycle',
      'dependency_cycle',
      'dependency_cycle',
    ]);
    expect(graph.cycleEdges.map((edge) => edge.key)).toContain(
      JSON.stringify(['L1', 'entry', 'depends_on', 'P2', 'delivery'])
    );
    expect(graph.cycleEdges.map((edge) => edge.key)).toContain(
      JSON.stringify(['L2', 'entry', 'depends_on', 'P1', 'delivery'])
    );
  });

  it('handles an empty leaf-v1 document cleanly', () => {
    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(`${MODEL}\n`, 'empty.org'));
    expect(graph.nodes).toEqual([]);
    expect(graph.byId.size).toBe(0);
    expect(graph.cycleEdges).toEqual([]);
    expect(graph.diagnostics).toEqual([]);
    expect(graph.summary).toEqual({
      leafCount: 0,
      deliveredLeafCount: 0,
      cancelledLeafCount: 0,
      closedLeafCount: 0,
      incompleteLeafCount: 0,
    });
  });

  it('produces zero diagnostics on acyclic graphs with real multi-level prerequisites and incomplete/cancelled tasks', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'A',
        title: 'Delivered A',
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'B',
        title: 'Waiting on A (ready) but still TODO',
        dependsOn: ['A'],
        criteria: 'Verified',
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'P',
        title: 'Parent P',
        dependsOn: ['B'],
      }),
      makeTaskBlock({
        stars: '**',
        state: 'DOING',
        id: 'P1',
        title: 'Child P1',
        criteria: 'Verified',
      }),
      makeTaskBlock({
        stars: '**',
        state: 'CANCELLED',
        id: 'P2',
        title: 'Cancelled P2',
        cancellation: 'Dropped cleanly',
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'C',
        title: 'Downstream C waits on P and P2',
        dependsOn: ['P', 'P2'],
      }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.cycleEdges).toEqual([]);
    expect(graph.diagnostics).toEqual([]);
    expect(graph.byId.get('B')?.entry.ready).toBe(true);
    expect(graph.byId.get('P')?.entry.ready).toBe(false);
    expect(graph.byId.get('P1')?.entry.ready).toBe(false);
    expect(graph.byId.get('C')?.entry.blockedBy).toEqual([
      { dependencyId: 'P', sourceTaskId: 'C', inherited: false, reason: 'not_delivered' },
    ]);
    // P2 is cancelled, so it releases C like a delivered prerequisite and adds no blocker.
    expect(graph.byId.get('C')?.entry.ready).toBe(false);
  });

  it('diagnoses dangling explicit dependencies with position, ID, and line while leaving independent branches ready', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'root-dangling',
        title: 'Root with unknown dep',
        dependsOn: ['missing-1'],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'parent-dangling',
        title: 'Parent with unknown dep',
        dependsOn: ['missing-2'],
      }),
      makeTaskBlock({
        stars: '**',
        state: 'TODO',
        id: 'child-ok',
        title: 'Child inherits missing-2',
        dependsOn: ['missing-3'],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'indep-done',
        title: 'Independent delivered',
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.cycleEdges).toEqual([]);
    expect(graph.diagnostics).toEqual([
      {
        code: 'dangling_dependency',
        key: JSON.stringify(['dangling_dependency', 'root-dangling', 'missing-1']),
        taskId: 'root-dangling',
        position: '1',
        line: 2,
        dependencyId: 'missing-1',
        message: 'Task 1 (id:root-dangling, line 2) depends on unknown task id:missing-1',
      },
      {
        code: 'dangling_dependency',
        key: JSON.stringify(['dangling_dependency', 'parent-dangling', 'missing-2']),
        taskId: 'parent-dangling',
        position: '2',
        line: 7,
        dependencyId: 'missing-2',
        message: 'Task 2 (id:parent-dangling, line 7) depends on unknown task id:missing-2',
      },
      {
        code: 'dangling_dependency',
        key: JSON.stringify(['dangling_dependency', 'child-ok', 'missing-3']),
        taskId: 'child-ok',
        position: '2.1',
        line: 12,
        dependencyId: 'missing-3',
        message: 'Task 2.1 (id:child-ok, line 12) depends on unknown task id:missing-3',
      },
    ]);
    expect(graph.byId.get('child-ok')?.entry).toMatchObject({
      ready: false,
      blockedBy: [
        { dependencyId: 'missing-2', sourceTaskId: 'parent-dangling', inherited: true, reason: 'unknown' },
        { dependencyId: 'missing-3', sourceTaskId: 'child-ok', inherited: false, reason: 'unknown' },
      ],
    });
    expect(graph.byId.get('indep-done')?.delivery.delivered).toBe(true);
  });

  it('distinguishes entry and delivery phases in direct self-loop and mutual cycles', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'A',
        title: 'Self loop A',
        dependsOn: ['A'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'B',
        title: 'Mutual B',
        dependsOn: ['C'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'C',
        title: 'Mutual C',
        dependsOn: ['B'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.byId.get('A')?.entry.blockedBy[0]).toMatchObject({ dependencyId: 'A', reason: 'cycle' });
    expect(graph.byId.get('B')?.entry.blockedBy[0]).toMatchObject({ dependencyId: 'C', reason: 'cycle' });

    const aEdges = [
      JSON.stringify(['A', 'delivery', 'entry_gate', 'A', 'entry']),
      JSON.stringify(['A', 'entry', 'depends_on', 'A', 'delivery']),
    ];
    const bcEdges = [
      JSON.stringify(['B', 'delivery', 'entry_gate', 'B', 'entry']),
      JSON.stringify(['B', 'entry', 'depends_on', 'C', 'delivery']),
      JSON.stringify(['C', 'delivery', 'entry_gate', 'C', 'entry']),
      JSON.stringify(['C', 'entry', 'depends_on', 'B', 'delivery']),
    ];

    expect(graph.diagnostics).toEqual([
      {
        code: 'dependency_cycle',
        key: JSON.stringify(['dependency_cycle', ...aEdges]),
        taskIds: ['A'],
        positions: ['1'],
        members: [
          { taskId: 'A', position: '1', line: 2, phase: 'entry' },
          { taskId: 'A', position: '1', line: 2, phase: 'delivery' },
        ],
        edgeKeys: aEdges,
        edges: [
          {
            key: aEdges[0],
            fromTaskId: 'A',
            fromPosition: '1',
            fromLine: 2,
            fromPhase: 'delivery',
            kind: 'entry_gate',
            toTaskId: 'A',
            toPosition: '1',
            toLine: 2,
            toPhase: 'entry',
          },
          {
            key: aEdges[1],
            fromTaskId: 'A',
            fromPosition: '1',
            fromLine: 2,
            fromPhase: 'entry',
            kind: 'depends_on',
            toTaskId: 'A',
            toPosition: '1',
            toLine: 2,
            toPhase: 'delivery',
          },
        ],
        path: [
          { taskId: 'A', position: '1', line: 2, phase: 'entry', edgeKind: 'depends_on' },
          { taskId: 'A', position: '1', line: 2, phase: 'delivery', edgeKind: 'entry_gate' },
          { taskId: 'A', position: '1', line: 2, phase: 'entry' },
        ],
        message: 'Dependency cycle: 1 (id:A, entry) --depends_on--> 1 (id:A, delivery) --entry_gate--> 1 (id:A, entry)',
      },
      {
        code: 'dependency_cycle',
        key: JSON.stringify(['dependency_cycle', ...bcEdges]),
        taskIds: ['B', 'C'],
        positions: ['2', '3'],
        members: [
          { taskId: 'B', position: '2', line: 17, phase: 'entry' },
          { taskId: 'B', position: '2', line: 17, phase: 'delivery' },
          { taskId: 'C', position: '3', line: 32, phase: 'entry' },
          { taskId: 'C', position: '3', line: 32, phase: 'delivery' },
        ],
        edgeKeys: bcEdges,
        edges: [
          {
            key: bcEdges[0],
            fromTaskId: 'B',
            fromPosition: '2',
            fromLine: 17,
            fromPhase: 'delivery',
            kind: 'entry_gate',
            toTaskId: 'B',
            toPosition: '2',
            toLine: 17,
            toPhase: 'entry',
          },
          {
            key: bcEdges[1],
            fromTaskId: 'B',
            fromPosition: '2',
            fromLine: 17,
            fromPhase: 'entry',
            kind: 'depends_on',
            toTaskId: 'C',
            toPosition: '3',
            toLine: 32,
            toPhase: 'delivery',
          },
          {
            key: bcEdges[2],
            fromTaskId: 'C',
            fromPosition: '3',
            fromLine: 32,
            fromPhase: 'delivery',
            kind: 'entry_gate',
            toTaskId: 'C',
            toPosition: '3',
            toLine: 32,
            toPhase: 'entry',
          },
          {
            key: bcEdges[3],
            fromTaskId: 'C',
            fromPosition: '3',
            fromLine: 32,
            fromPhase: 'entry',
            kind: 'depends_on',
            toTaskId: 'B',
            toPosition: '2',
            toLine: 17,
            toPhase: 'delivery',
          },
        ],
        path: [
          { taskId: 'B', position: '2', line: 17, phase: 'entry', edgeKind: 'depends_on' },
          { taskId: 'C', position: '3', line: 32, phase: 'delivery', edgeKind: 'entry_gate' },
          { taskId: 'C', position: '3', line: 32, phase: 'entry', edgeKind: 'depends_on' },
          { taskId: 'B', position: '2', line: 17, phase: 'delivery', edgeKind: 'entry_gate' },
          { taskId: 'B', position: '2', line: 17, phase: 'entry' },
        ],
        message:
          'Dependency cycle: 2 (id:B, entry) --depends_on--> 3 (id:C, delivery) --entry_gate--> 3 (id:C, entry) --depends_on--> 2 (id:B, delivery) --entry_gate--> 2 (id:B, entry)',
      },
    ]);
  });

  it('diagnoses leaf waiting on own ancestor delivery with phase-separated path and SCC edges', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'P', title: 'Parent P' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'L',
        title: 'Leaf L depends on P',
        dependsOn: ['P'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.byId.get('P')?.entry.ready).toBe(true);
    expect(graph.byId.get('P')?.delivery.delivered).toBe(false);
    expect(graph.byId.get('L')?.entry.ready).toBe(false);
    expect(graph.byId.get('L')?.entry.blockedBy).toEqual([
      { dependencyId: 'P', sourceTaskId: 'L', inherited: false, reason: 'cycle' },
    ]);

    const edgeKeys = [
      JSON.stringify(['L', 'delivery', 'entry_gate', 'L', 'entry']),
      JSON.stringify(['L', 'entry', 'depends_on', 'P', 'delivery']),
      JSON.stringify(['P', 'delivery', 'child_delivery', 'L', 'delivery']),
    ];
    expect(graph.diagnostics).toEqual([
      {
        code: 'dependency_cycle',
        key: JSON.stringify(['dependency_cycle', ...edgeKeys]),
        taskIds: ['L', 'P'],
        positions: ['1.1', '1'],
        members: [
          { taskId: 'L', position: '1.1', line: 6, phase: 'entry' },
          { taskId: 'L', position: '1.1', line: 6, phase: 'delivery' },
          { taskId: 'P', position: '1', line: 2, phase: 'delivery' },
        ],
        edgeKeys,
        edges: [
          {
            key: edgeKeys[0],
            fromTaskId: 'L',
            fromPosition: '1.1',
            fromLine: 6,
            fromPhase: 'delivery',
            kind: 'entry_gate',
            toTaskId: 'L',
            toPosition: '1.1',
            toLine: 6,
            toPhase: 'entry',
          },
          {
            key: edgeKeys[1],
            fromTaskId: 'L',
            fromPosition: '1.1',
            fromLine: 6,
            fromPhase: 'entry',
            kind: 'depends_on',
            toTaskId: 'P',
            toPosition: '1',
            toLine: 2,
            toPhase: 'delivery',
          },
          {
            key: edgeKeys[2],
            fromTaskId: 'P',
            fromPosition: '1',
            fromLine: 2,
            fromPhase: 'delivery',
            kind: 'child_delivery',
            toTaskId: 'L',
            toPosition: '1.1',
            toLine: 6,
            toPhase: 'delivery',
          },
        ],
        path: [
          { taskId: 'L', position: '1.1', line: 6, phase: 'entry', edgeKind: 'depends_on' },
          { taskId: 'P', position: '1', line: 2, phase: 'delivery', edgeKind: 'child_delivery' },
          { taskId: 'L', position: '1.1', line: 6, phase: 'delivery', edgeKind: 'entry_gate' },
          { taskId: 'L', position: '1.1', line: 6, phase: 'entry' },
        ],
        message:
          'Dependency cycle: 1.1 (id:L, entry) --depends_on--> 1 (id:P, delivery) --child_delivery--> 1.1 (id:L, delivery) --entry_gate--> 1.1 (id:L, entry)',
      },
    ]);
  });

  it('diagnoses inherited entry cycle when a parent depends on its own descendant', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'B',
        title: 'Parent B depends on child A',
        dependsOn: ['A'],
      }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'A',
        title: 'Child A',
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.byId.get('B')?.entry.ready).toBe(false);
    expect(graph.byId.get('A')?.entry.ready).toBe(false);
    const edgeKeys = [
      JSON.stringify(['A', 'delivery', 'entry_gate', 'A', 'entry']),
      JSON.stringify(['A', 'entry', 'inherited_entry', 'B', 'entry']),
      JSON.stringify(['B', 'entry', 'depends_on', 'A', 'delivery']),
    ];
    expect(graph.diagnostics).toEqual([
      {
        code: 'dependency_cycle',
        key: JSON.stringify(['dependency_cycle', ...edgeKeys]),
        taskIds: ['A', 'B'],
        positions: ['1.1', '1'],
        members: [
          { taskId: 'A', position: '1.1', line: 7, phase: 'entry' },
          { taskId: 'A', position: '1.1', line: 7, phase: 'delivery' },
          { taskId: 'B', position: '1', line: 2, phase: 'entry' },
        ],
        edgeKeys,
        edges: [
          {
            key: edgeKeys[0],
            fromTaskId: 'A',
            fromPosition: '1.1',
            fromLine: 7,
            fromPhase: 'delivery',
            kind: 'entry_gate',
            toTaskId: 'A',
            toPosition: '1.1',
            toLine: 7,
            toPhase: 'entry',
          },
          {
            key: edgeKeys[1],
            fromTaskId: 'A',
            fromPosition: '1.1',
            fromLine: 7,
            fromPhase: 'entry',
            kind: 'inherited_entry',
            toTaskId: 'B',
            toPosition: '1',
            toLine: 2,
            toPhase: 'entry',
          },
          {
            key: edgeKeys[2],
            fromTaskId: 'B',
            fromPosition: '1',
            fromLine: 2,
            fromPhase: 'entry',
            kind: 'depends_on',
            toTaskId: 'A',
            toPosition: '1.1',
            toLine: 7,
            toPhase: 'delivery',
          },
        ],
        path: [
          { taskId: 'A', position: '1.1', line: 7, phase: 'entry', edgeKind: 'inherited_entry' },
          { taskId: 'B', position: '1', line: 2, phase: 'entry', edgeKind: 'depends_on' },
          { taskId: 'A', position: '1.1', line: 7, phase: 'delivery', edgeKind: 'entry_gate' },
          { taskId: 'A', position: '1.1', line: 7, phase: 'entry' },
        ],
        message:
          'Dependency cycle: 1.1 (id:A, entry) --inherited_entry--> 1 (id:B, entry) --depends_on--> 1.1 (id:A, delivery) --entry_gate--> 1.1 (id:A, entry)',
      },
    ]);
  });

  it('diagnoses cross-subtree composite cycles and simultaneous dangling deps while preserving unrelated branches', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const buildDoc = (prefixUnrelated: boolean) => [
      MODEL,
      ...(prefixUnrelated
        ? [
            makeTaskBlock({
              stars: '*',
              state: 'DONE',
              id: 'U',
              title: 'Unrelated delivered',
              criteria: 'Verified',
              evidence: [evidenceEntry('pass', sha, '***')],
            }),
            makeTaskBlock({
              stars: '*',
              state: 'TODO',
              id: 'V',
              title: 'Unrelated ready',
              dependsOn: ['U'],
            }),
          ]
        : []),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'P1', title: 'Subtree 1' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'L1',
        title: 'Leaf 1 waits on Subtree 2',
        dependsOn: ['P2'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'P2', title: 'Subtree 2' }),
      makeTaskBlock({
        stars: '**',
        state: 'DONE',
        id: 'L2',
        title: 'Leaf 2 waits on Subtree 1',
        dependsOn: ['P1'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '****')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'D',
        title: 'Dangling node',
        dependsOn: ['ghost'],
      }),
    ].join('\n');

    const base = evaluateOrgTaskExecution(parseOrgTasksDocument(buildDoc(false), 'tasks.org'));
    expect(base.diagnostics.map((d) => d.code)).toEqual(['dangling_dependency', 'dependency_cycle']);
    expect(base.diagnostics[1]).toMatchObject({
      code: 'dependency_cycle',
      taskIds: ['L1', 'L2', 'P1', 'P2'],
      positions: ['1.1', '2.1', '1', '2'],
    });
    expect(base.byId.get('P1')?.delivery.delivered).toBe(false);
    expect(base.byId.get('L1')?.delivery.delivered).toBe(false);
    expect(base.byId.get('P2')?.delivery.delivered).toBe(false);
    expect(base.byId.get('L2')?.delivery.delivered).toBe(false);

    const shifted = evaluateOrgTaskExecution(parseOrgTasksDocument(buildDoc(true), 'tasks.org'));
    expect(shifted.byId.get('U')?.delivery.delivered).toBe(true);
    expect(shifted.byId.get('V')?.entry.ready).toBe(true);
    expect(shifted.diagnostics[1]).toMatchObject({
      code: 'dependency_cycle',
      key: base.diagnostics[1].key,
      positions: ['3.1', '4.1', '3', '4'],
    });
  });

  it('detects a newly added cycle edge inside an existing cyclic SCC even when witness paths do not change', () => {
    const buildSiamScc = (aDeps: string[], order: Array<'A' | 'B' | 'C' | 'D'>) => {
      const blocks: Record<'A' | 'B' | 'C' | 'D', string> = {
        A: makeTaskBlock({ stars: '*', state: 'TODO', id: 'A', title: 'Task A', dependsOn: aDeps }),
        B: makeTaskBlock({ stars: '*', state: 'TODO', id: 'B', title: 'Task B', dependsOn: ['A', 'C'] }),
        C: makeTaskBlock({ stars: '*', state: 'TODO', id: 'C', title: 'Task C', dependsOn: ['D'] }),
        D: makeTaskBlock({ stars: '*', state: 'TODO', id: 'D', title: 'Task D', dependsOn: ['C', 'A'] }),
      };
      return parseOrgTasksDocument([MODEL, ...order.map((id) => blocks[id])].join('\n'), 'scc.org');
    };

    const before = evaluateOrgTaskExecution(buildSiamScc(['B'], ['A', 'B', 'C', 'D']));
    const after = evaluateOrgTaskExecution(buildSiamScc(['B', 'C'], ['A', 'B', 'C', 'D']));
    const reorderedAfter = evaluateOrgTaskExecution(buildSiamScc(['B', 'C'], ['D', 'C', 'B', 'A']));

    expect(before.diagnostics).toHaveLength(1);
    expect(after.diagnostics).toHaveLength(1);
    const beforeCycle = before.diagnostics[0];
    const afterCycle = after.diagnostics[0];
    const reorderedCycle = reorderedAfter.diagnostics[0];
    expect(beforeCycle.code).toBe('dependency_cycle');
    expect(afterCycle.code).toBe('dependency_cycle');
    expect(reorderedCycle.code).toBe('dependency_cycle');

    if (
      beforeCycle.code !== 'dependency_cycle' ||
      afterCycle.code !== 'dependency_cycle' ||
      reorderedCycle.code !== 'dependency_cycle'
    ) {
      return;
    }

    // Display witness path remains identical (A <-> B), yet the new in-SCC edge A -> C is detected.
    expect(afterCycle.path.map((s) => `${s.taskId}:${s.phase}`)).toEqual(
      beforeCycle.path.map((s) => `${s.taskId}:${s.phase}`)
    );
    expect(afterCycle.members.map((m) => `${m.taskId}:${m.phase}`)).toEqual(
      beforeCycle.members.map((m) => `${m.taskId}:${m.phase}`)
    );

    const addedEdgeKey = JSON.stringify(['A', 'entry', 'depends_on', 'C', 'delivery']);
    expect(beforeCycle.edgeKeys).not.toContain(addedEdgeKey);
    expect(afterCycle.edgeKeys).toContain(addedEdgeKey);
    expect(after.cycleEdges.map((edge) => edge.key)).toContain(addedEdgeKey);
    expect(afterCycle.key).not.toBe(beforeCycle.key);

    // Reordering tasks updates positions/lines while preserving ID-based keys and cycleEdges.
    expect(reorderedCycle.key).toBe(afterCycle.key);
    expect(reorderedCycle.edgeKeys).toEqual(afterCycle.edgeKeys);
    expect(reorderedAfter.cycleEdges.map((edge) => edge.key)).toEqual(after.cycleEdges.map((edge) => edge.key));
    expect(reorderedCycle.positions).not.toEqual(afterCycle.positions);
  });

  it('uses collision-free keys for task IDs containing delimiters', () => {
    const docText = [
      MODEL,
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'A:entry', title: 'Tricky 1', dependsOn: ['B-->C'] }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'A', title: 'Tricky 2', dependsOn: ['entry-->B-->C'] }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'X:delivery', title: 'Cycle 1', dependsOn: ['Y'] }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'Y', title: 'Cycle 2', dependsOn: ['X:delivery'] }),
    ].join('\n');

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tricky.org'));
    const danglingKeys = graph.diagnostics.filter((d) => d.code === 'dangling_dependency').map((d) => d.key);
    expect(new Set(danglingKeys).size).toBe(2);
    expect(graph.cycleEdges.map((edge) => edge.key)).toContain(
      JSON.stringify(['X:delivery', 'entry', 'depends_on', 'Y', 'delivery'])
    );
  });

  it('evaluates long reverse-ordered prerequisite chains without recursion overflow', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const count = 1500;
    const lines = [MODEL];
    for (let idx = count; idx >= 1; idx--) {
      lines.push(
        makeTaskBlock({
          stars: '*',
          state: 'DONE',
          id: `t${idx}`,
          title: `Task ${idx}`,
          ...(idx > 1 ? { dependsOn: [`t${idx - 1}`] } : {}),
          criteria: 'Verified',
          evidence: [evidenceEntry('pass', sha, '***')],
        })
      );
    }

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(lines.join('\n'), 'chain.org'));
    expect(graph.cycleEdges).toEqual([]);
    expect(graph.diagnostics).toEqual([]);
    expect(graph.summary).toEqual({
      leafCount: count,
      deliveredLeafCount: count,
      cancelledLeafCount: 0,
      closedLeafCount: count,
      incompleteLeafCount: 0,
    });
    expect(graph.byId.get(`t${count}`)?.delivery.delivered).toBe(true);
  });

  it('evaluates and diagnoses a 1500-task cyclic chain in linear time without interfering with unrelated branches', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const count = 1500;
    const pad = (n: number) => String(n).padStart(4, '0');
    const lines = [
      MODEL,
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'unrelated-u',
        title: 'Unrelated delivered',
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
      makeTaskBlock({
        stars: '*',
        state: 'TODO',
        id: 'unrelated-v',
        title: 'Unrelated ready',
        dependsOn: ['unrelated-u'],
      }),
    ];

    for (let idx = 1; idx <= count; idx++) {
      const nextIdx = idx === count ? 1 : idx + 1;
      lines.push(
        makeTaskBlock({
          stars: '*',
          state: 'DONE',
          id: `c${pad(idx)}`,
          title: `Cycle ${idx}`,
          dependsOn: [`c${pad(nextIdx)}`],
          criteria: 'Verified',
          evidence: [evidenceEntry('pass', sha, '***')],
        })
      );
    }

    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(lines.join('\n'), 'long-cycle.org'));
    expect(graph.byId.get('unrelated-u')?.delivery.delivered).toBe(true);
    expect(graph.byId.get('unrelated-v')?.entry.ready).toBe(true);
    expect(graph.byId.get('c0001')?.entry.ready).toBe(false);
    expect(graph.byId.get('c1500')?.delivery.delivered).toBe(false);

    expect(graph.diagnostics).toHaveLength(1);
    const diag = graph.diagnostics[0];
    expect(diag.code).toBe('dependency_cycle');
    if (diag.code === 'dependency_cycle') {
      expect(diag.taskIds).toHaveLength(count);
      expect(diag.members).toHaveLength(2 * count);
      expect(diag.edges).toHaveLength(2 * count);
      expect(diag.edgeKeys).toHaveLength(2 * count);
      expect(diag.path).toHaveLength(2 * count + 1);
      expect(diag.path[0]).toMatchObject({ taskId: 'c0001', phase: 'entry', edgeKind: 'depends_on' });
      expect(diag.path[diag.path.length - 1]).toMatchObject({ taskId: 'c0001', phase: 'entry' });
    }
  });
});

describe('selectNextOrgTask (leaf-only next selection)', () => {
  const selectFrom = (lines: string[]) =>
    selectNextOrgTask(evaluateOrgTaskExecution(parseOrgTasksDocument(lines.join('\n'), 'tasks.org')));

  it('handles empty plans and distinguishes all_done from parent headings and evidence readiness', () => {
    const sha = computeCriteriaSha256('Verified')!;

    expect(selectFrom([MODEL])).toEqual({ state: 'empty' });

    // Parent heading stays TODO while all descendant leaves are validly delivered -> all_done, never selects parent.
    expect(
      selectFrom([
        MODEL,
        makeTaskBlock({ stars: '*', state: 'TODO', id: 'parent', title: 'Parent' }),
        makeTaskBlock({
          stars: '**',
          state: 'DONE',
          id: 'leaf-1',
          title: 'Leaf 1',
          criteria: 'Verified',
          evidence: [evidenceEntry('pass', sha, '***')],
        }),
      ])
    ).toEqual({ state: 'all_done' });

    // DONE leaves without evidence preserve all_done vs readiness distinction.
    expect(
      selectFrom([
        MODEL,
        makeTaskBlock({ stars: '*', state: 'DONE', id: 'unverified-done', title: 'Done without evidence' }),
      ])
    ).toEqual({ state: 'all_done' });
  });

  it('selects earliest TODO or DOING leaf in document order regardless of parent heading state', () => {
    const sha = computeCriteriaSha256('Verified')!;
    expect(
      selectFrom([
        MODEL,
        makeTaskBlock({ stars: '*', state: 'DONE', id: 'parent-done-title', title: 'Misleading DONE parent' }),
        makeTaskBlock({ stars: '**', state: 'DOING', id: 'child-doing', title: 'Active child' }),
        makeTaskBlock({ stars: '*', state: 'TODO', id: 'later', title: 'Later leaf' }),
      ])
    ).toEqual({
      state: 'ready',
      taskId: '1.1',
      position: '1.1',
      orgId: 'child-doing',
      taskState: 'DOING',
    });

    // CANCELLED parent heading also cannot hide an unfinished descendant leaf.
    expect(
      selectFrom([
        MODEL,
        makeTaskBlock({
          stars: '*',
          state: 'CANCELLED',
          id: 'parent-cancelled-title',
          title: 'Misleading CANCELLED parent',
        }),
        makeTaskBlock({
          stars: '**',
          state: 'DONE',
          id: 'child-done',
          title: 'Done child',
          criteria: 'Verified',
          evidence: [evidenceEntry('pass', sha, '***')],
        }),
        makeTaskBlock({ stars: '**', state: 'TODO', id: 'child-todo', title: 'Open child' }),
      ])
    ).toEqual({
      state: 'ready',
      taskId: '1.2',
      position: '1.2',
      orgId: 'child-todo',
      taskState: 'TODO',
    });
  });

  it('blocks on own or multi-level ancestor prerequisite failures without skipping later leaves', () => {
    const wrongSha = computeCriteriaSha256('Different')!;
    const sha = computeCriteriaSha256('Verified')!;

    // Predecessor DONE without valid matching evidence fails delivery -> blocks earliest child and does NOT skip later branch.
    expect(
      selectFrom([
        MODEL,
        makeTaskBlock({
          stars: '*',
          state: 'DONE',
          id: 'stale-dep',
          title: 'Stale DONE dep',
          criteria: 'Verified',
          evidence: [evidenceEntry('pass', wrongSha, '***')],
        }),
        makeTaskBlock({
          stars: '*',
          state: 'TODO',
          id: 'gp',
          title: 'Grandparent',
          dependsOn: ['stale-dep'],
        }),
        makeTaskBlock({ stars: '**', state: 'TODO', id: 'p', title: 'Parent' }),
        makeTaskBlock({
          stars: '***',
          state: 'TODO',
          id: 'leaf-blocked',
          title: 'Earliest leaf',
          dependsOn: ['missing-dep'],
        }),
        makeTaskBlock({
          stars: '*',
          state: 'TODO',
          id: 'later-unblocked',
          title: 'Independent later leaf',
        }),
      ])
    ).toEqual({
      state: 'blocked',
      taskId: '2.1.1',
      position: '2.1.1',
      orgId: 'leaf-blocked',
      incomplete: ['1 (id:stale-dep)'],
      unknown: ['id:missing-dep'],
      reason: 'inherited from ancestor 2 (id:gp)',
    });

    // Cycle on ancestor blocks descendant with cycle reason without skipping later leaf.
    const cycleBlocked = selectFrom([
      MODEL,
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'gp2', title: 'Parent', dependsOn: ['c1'] }),
      makeTaskBlock({ stars: '**', state: 'TODO', id: 'child2', title: 'Child' }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'c1', title: 'Cycle 1', dependsOn: ['c2'] }),
      makeTaskBlock({ stars: '*', state: 'TODO', id: 'c2', title: 'Cycle 2', dependsOn: ['c1'] }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'done-leaf',
        title: 'Done leaf',
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
    ]);
    expect(cycleBlocked.state).toBe('blocked');
    if (cycleBlocked.state === 'blocked') {
      expect(cycleBlocked.orgId).toBe('child2');
      expect(cycleBlocked.incomplete).toEqual(['2 (id:c1, CYCLE)']);
      expect(cycleBlocked.reason).toContain('inherited from ancestor 1 (id:gp2)');
      expect(cycleBlocked.reason).toContain('Dependency cycle:');
    }
  });

  it('never picks an all-cancelled parent and releases downstream parent-dependents while selecting acceptance leaves when ready', () => {
    const sha = computeCriteriaSha256('Verified')!;

    // Parent whose children are all CANCELLED is never picked; a leaf waiting on it may start.
    expect(
      selectFrom([
        MODEL,
        makeTaskBlock({ stars: '*', state: 'TODO', id: 'cancelled-parent', title: 'Parent with cancelled children' }),
        makeTaskBlock({
          stars: '**',
          state: 'CANCELLED',
          id: 'child-x',
          title: 'Cancelled child',
          cancellation: 'Not needed',
        }),
        makeTaskBlock({
          stars: '*',
          state: 'TODO',
          id: 'downstream',
          title: 'Depends on parent',
          dependsOn: ['cancelled-parent'],
        }),
      ])
    ).toEqual({
      state: 'ready',
      taskId: '2',
      position: '2',
      orgId: 'downstream',
      taskState: 'TODO',
    });

    // When another independent TODO leaf exists after an all-cancelled parent, that leaf is selected (not the parent).
    expect(
      selectFrom([
        MODEL,
        makeTaskBlock({ stars: '*', state: 'TODO', id: 'cancelled-parent', title: 'Parent' }),
        makeTaskBlock({
          stars: '**',
          state: 'CANCELLED',
          id: 'child-x',
          title: 'Cancelled child',
          cancellation: 'Not needed',
        }),
        makeTaskBlock({ stars: '*', state: 'TODO', id: 'independent', title: 'Independent leaf' }),
      ])
    ).toEqual({
      state: 'ready',
      taskId: '2',
      position: '2',
      orgId: 'independent',
      taskState: 'TODO',
    });

    // Explicit acceptance leaf waiting on delivered siblings is selected once siblings deliver; parent itself is not selected.
    expect(
      selectFrom([
        MODEL,
        makeTaskBlock({ stars: '*', state: 'TODO', id: 'parent', title: 'Parent' }),
        makeTaskBlock({
          stars: '**',
          state: 'DONE',
          id: 'impl-a',
          title: 'Impl A',
          criteria: 'Verified',
          evidence: [evidenceEntry('pass', sha, '****')],
        }),
        makeTaskBlock({
          stars: '**',
          state: 'TODO',
          id: 'accept-leaf',
          title: 'Overall acceptance',
          dependsOn: ['impl-a'],
          criteria: 'Verify overall outcome',
        }),
      ])
    ).toEqual({
      state: 'ready',
      taskId: '1.2',
      position: '1.2',
      orgId: 'accept-leaf',
      taskState: 'TODO',
    });
  });

  it('selects a DONE leaf released by a cancelled prerequisite instead of reporting a cancelled-dependency conflict', () => {
    const sha = computeCriteriaSha256('Verified')!;
    const docText = [
      MODEL,
      makeTaskBlock({
        stars: '*',
        state: 'CANCELLED',
        id: 'dropped',
        title: 'Cancelled prereq',
        cancellation: 'Cancelled',
      }),
      makeTaskBlock({
        stars: '*',
        state: 'DONE',
        id: 'done-waiting-cancelled',
        title: 'Done leaf depending on cancelled task',
        dependsOn: ['dropped'],
        criteria: 'Verified',
        evidence: [evidenceEntry('pass', sha, '***')],
      }),
    ].join('\n');

    expect(selectFrom([docText])).toEqual({ state: 'all_done' });
    const graph = evaluateOrgTaskExecution(parseOrgTasksDocument(docText, 'tasks.org'));
    expect(graph.byId.get('done-waiting-cancelled')?.entry.ready).toBe(true);
    expect(graph.byId.get('done-waiting-cancelled')?.delivery).toMatchObject({
      delivered: true,
      reason: 'delivered',
    });
    // Cancellation releases the dependency but never counts as delivery on its own.
    expect(graph.summary).toMatchObject({
      deliveredLeafCount: 1,
      cancelledLeafCount: 1,
      closedLeafCount: 2,
    });
  });
});
