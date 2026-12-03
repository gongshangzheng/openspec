import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { planOrgTaskMutation } from '../../src/core/org-task-editor.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { evaluateOrgTaskExecution } from '../../src/core/org-task-execution.js';
import {
  buildOrgTaskGraphFromContent,
  loadProjectedOrgTaskGraph,
  projectOrgTaskGraph,
} from '../../src/core/org-task-graph.js';
import { ORG_TASK_GRAPH_FILENAME, computeOrgTaskSourceSha256 } from '../../src/core/org-task-graph-store.js';
import { OrgTaskParseError, parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

function makePassLines(headingPrefix: string, criteriaText: string, recordedAt = '2026-12-03T00:00:00.000Z'): string[] {
  const sha = computeCriteriaSha256(criteriaText);
  const sub = '*'.repeat(headingPrefix.length + 1);
  return [
    `${headingPrefix} Evidence`,
    `${sub} [FAIL] 2026-12-02T00:00:00.000Z Earlier failure`,
    ':PROPERTIES:',
    ':RESULT: fail',
    `:CRITERIA_SHA256: ${sha}`,
    ':RECORDED_AT: 2026-12-02T00:00:00.000Z',
    ':END:',
    'Failed first pass',
    `${sub} [PASS] ${recordedAt} Verified`,
    ':PROPERTIES:',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${sha}`,
    `:RECORDED_AT: ${recordedAt}`,
    ':END:',
    'All checks passed',
  ];
}

describe('org-task-graph projection', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-graph-')));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('projects uneven-depth trees with stable IDs at every layer, separates ownership from explicit edges, and keeps content sections out of the graph', () => {
    const content = [
      '#+TITLE: Uneven Tree Graph',
      '#+STARTUP: num',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Platform Root',
      ':PROPERTIES:',
      ':ID: p-root',
      ':END:',
      'Top-level initiative summary',
      '** DONE Direct Leaf',
      ':PROPERTIES:',
      ':ID: l-direct',
      ':END:',
      '*** Acceptance Criteria',
      '- Direct check passes',
      ...makePassLines('***', '- Direct check passes'),
      '*** Custom Notes',
      'Keep custom notes outside graph',
      '#+BEGIN_SRC org',
      '* TODO Fake Heading Inside Code Block',
      ':PROPERTIES:',
      ':ID: fake-id',
      ':END:',
      '#+END_SRC',
      '** TODO Nested Domain',
      ':PROPERTIES:',
      ':ID: p-mid',
      ':DEPENDS_ON: l-direct',
      ':END:',
      '*** DOING Sub Leaf',
      ':PROPERTIES:',
      ':ID: l-mid',
      ':DEPENDS_ON: l-direct',
      ':END:',
      '**** Acceptance Criteria',
      '- Sub leaf criterion',
      '*** TODO Deep Module',
      ':PROPERTIES:',
      ':ID: p-deep',
      ':DEPENDS_ON: p-top-sibling',
      ':END:',
      '**** TODO Deepest Leaf',
      ':PROPERTIES:',
      ':ID: l-deep',
      ':END:',
      '***** Acceptance Criteria',
      '- Deep leaf check',
      '**** Historical Evidence',
      'Legacy history prose should stay out of graph nodes',
      '** TODO Overall Root Acceptance',
      ':PROPERTIES:',
      ':ID: l-accept',
      ':DEPENDS_ON: l-direct, p-mid',
      ':END:',
      '*** Acceptance Criteria',
      '- Holistic acceptance criterion',
      '* TODO Independent Subtree',
      ':PROPERTIES:',
      ':ID: p-top-sibling',
      ':END:',
      '** CANCELLED Dropped Branch Task',
      ':PROPERTIES:',
      ':ID: l-cancel',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Superseded by new design',
      '* TODO Standalone Top Leaf',
      ':PROPERTIES:',
      ':ID: l-solo',
      ':DEPENDS_ON: p-root',
      ':END:',
      '** Acceptance Criteria',
      '- Standalone depends on parent delivery',
      '',
    ].join('\n');

    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    expect(graph.taskModel).toBe('leaf-v1');
    expect(graph.rootIds).toEqual(['p-root', 'p-top-sibling', 'l-solo']);
    expect(graph.parentIds).toEqual(['p-root', 'p-mid', 'p-deep', 'p-top-sibling']);
    expect(graph.leafIds).toEqual(['l-direct', 'l-mid', 'l-deep', 'l-accept', 'l-cancel', 'l-solo']);
    expect(graph.nodes.map((n) => n.id)).toEqual([
      'p-root',
      'l-direct',
      'p-mid',
      'l-mid',
      'p-deep',
      'l-deep',
      'l-accept',
      'p-top-sibling',
      'l-cancel',
      'l-solo',
    ]);
    expect(graph.nodes.some((n) => n.id === 'fake-id')).toBe(false);

    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    expect(byId.get('p-root')).toMatchObject({
      level: 1,
      depth: 1,
      position: '1',
      role: 'parent',
      ancestorIds: [],
      childIds: ['l-direct', 'p-mid', 'l-accept'],
      descendantLeafIds: ['l-direct', 'l-mid', 'l-deep', 'l-accept'],
    });
    expect(byId.get('p-root')?.evidence).toBeUndefined();
    expect(byId.get('p-root')?.delivery.evidence).toBeUndefined();

    expect(byId.get('l-direct')).toMatchObject({
      level: 2,
      depth: 2,
      position: '1.1',
      role: 'leaf',
      parentId: 'p-root',
      ancestorIds: ['p-root'],
      delivery: {
        delivered: true,
        closed: true,
        evidence: {
          status: 'verified_pass',
          validPass: true,
          recordCount: 2,
          latestResult: 'pass',
        },
      },
    });
    expect(byId.get('l-direct')?.evidence).toContain('All checks passed');

    expect(byId.get('l-deep')).toMatchObject({
      level: 4,
      depth: 4,
      position: '1.2.2.1',
      role: 'leaf',
      parentId: 'p-deep',
      ancestorIds: ['p-root', 'p-mid', 'p-deep'],
    });
    expect(byId.get('l-accept')).toMatchObject({
      role: 'leaf',
      parentId: 'p-root',
      position: '1.3',
    });
    expect(byId.get('l-solo')).toMatchObject({
      level: 1,
      depth: 1,
      position: '3',
      role: 'leaf',
    });
    expect(byId.get('l-solo')?.parentId).toBeUndefined();

    // Ownership edges reflect tree containment only, never DEPENDS_ON.
    expect(graph.ownership).toEqual([
      { parentId: 'p-root', childId: 'l-direct', kind: 'owns' },
      { parentId: 'p-root', childId: 'p-mid', kind: 'owns' },
      { parentId: 'p-mid', childId: 'l-mid', kind: 'owns' },
      { parentId: 'p-mid', childId: 'p-deep', kind: 'owns' },
      { parentId: 'p-deep', childId: 'l-deep', kind: 'owns' },
      { parentId: 'p-root', childId: 'l-accept', kind: 'owns' },
      { parentId: 'p-top-sibling', childId: 'l-cancel', kind: 'owns' },
    ]);

    // Explicit edges reflect all 4 endpoint combinations: parent->leaf, leaf->leaf, parent->parent, leaf->parent.
    expect(graph.edges).toEqual([
      { fromTaskId: 'p-mid', toTaskId: 'l-direct', kind: 'depends_on', resolved: true, fromRole: 'parent', toRole: 'leaf' },
      { fromTaskId: 'l-mid', toTaskId: 'l-direct', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      { fromTaskId: 'p-deep', toTaskId: 'p-top-sibling', kind: 'depends_on', resolved: true, fromRole: 'parent', toRole: 'parent' },
      { fromTaskId: 'l-accept', toTaskId: 'l-direct', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      { fromTaskId: 'l-accept', toTaskId: 'p-mid', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'l-solo', toTaskId: 'p-root', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'parent' },
    ]);
    expect(graph.diagnostics).toEqual([]);
  });

  it('propagates dangling dependencies, self-locks, and cross-subtree cycles verbatim from the shared evaluator', () => {
    const content = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Parent A',
      ':PROPERTIES:',
      ':ID: p-a',
      ':DEPENDS_ON: p-b',
      ':END:',
      '** TODO Child A',
      ':PROPERTIES:',
      ':ID: l-a',
      ':DEPENDS_ON: p-a, missing-task',
      ':END:',
      '* TODO Parent B',
      ':PROPERTIES:',
      ':ID: p-b',
      ':END:',
      '** TODO Child B',
      ':PROPERTIES:',
      ':ID: l-b',
      ':END:',
      '* TODO Parent Self',
      ':PROPERTIES:',
      ':ID: p-self',
      ':DEPENDS_ON: l-self',
      ':END:',
      '** TODO Leaf Self',
      ':PROPERTIES:',
      ':ID: l-self',
      ':END:',
      '',
    ].join('\n');

    const doc = parseOrgTasksDocument(content, 'tasks.org');
    const sharedExec = evaluateOrgTaskExecution(doc);
    const projected = projectOrgTaskGraph(doc, { execution: sharedExec });

    expect(projected.cycleEdges).toEqual(sharedExec.cycleEdges);
    expect(projected.diagnostics).toEqual(sharedExec.diagnostics);
    expect(projected.edges).toContainEqual({
      fromTaskId: 'l-a',
      toTaskId: 'missing-task',
      kind: 'depends_on',
      resolved: false,
      fromRole: 'leaf',
    });
    expect(projected.diagnostics.some((d) => d.code === 'dangling_dependency' && d.dependencyId === 'missing-task')).toBe(true);
    expect(projected.diagnostics.some((d) => d.code === 'dependency_cycle')).toBe(true);
  });

  it.each<{ label: string; content: string; expectedMessage: RegExp; expectedLine: number }>([
    {
      label: 'missing OPENSPEC_TASK_MODEL',
      content: [
        '#+TITLE: Legacy Tasks',
        '* TODO Item',
        ':PROPERTIES:',
        ':ID: t-1',
        ':END:',
      ].join('\n'),
      expectedMessage: /missing #\+OPENSPEC_TASK_MODEL: leaf-v1 declaration/,
      expectedLine: 1,
    },
    {
      label: 'legacy TASK_ID property',
      content: [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '* TODO Legacy Item',
        ':PROPERTIES:',
        ':TASK_ID: 1.1',
        ':END:',
      ].join('\n'),
      expectedMessage: /legacy TASK_ID property is not supported/i,
      expectedLine: 2,
    },
    {
      label: 'plain top-level grouping without task state',
      content: [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '* 1. Plain Group',
        '** TODO Child',
        ':PROPERTIES:',
        ':ID: c-1',
        ':END:',
      ].join('\n'),
      expectedMessage: /pure grouping heading/i,
      expectedLine: 2,
    },
    {
      label: 'unsupported OPENSPEC_TASK_MODEL value',
      content: [
        '#+OPENSPEC_TASK_MODEL: legacy',
        '* TODO Task',
        ':PROPERTIES:',
        ':ID: t-1',
        ':END:',
      ].join('\n'),
      expectedMessage: /unsupported #\+OPENSPEC_TASK_MODEL value 'legacy'/,
      expectedLine: 1,
    },
  ])('rejects $label with shared format diagnostics', ({ content, expectedMessage, expectedLine }) => {
    try {
      buildOrgTaskGraphFromContent(content, 'bad/tasks.org');
      throw new Error('Expected buildOrgTaskGraphFromContent to reject legacy/invalid format');
    } catch (error) {
      expect(error).toBeInstanceOf(OrgTaskParseError);
      const parseErr = error as OrgTaskParseError;
      expect(parseErr.sourcePath).toBe('bad/tasks.org');
      expect(parseErr.line).toBe(expectedLine);
      expect(parseErr.message).toMatch(expectedMessage);
    }
  });

  it('preserves dependency endpoint IDs across task reordering while updating display positions', () => {
    const initial = [
      '#+TITLE: Reorder Test',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Phase Alpha',
      ':PROPERTIES:',
      ':ID: p-alpha',
      ':END:',
      '** TODO Step One',
      ':PROPERTIES:',
      ':ID: l-1',
      ':END:',
      '*** Acceptance Criteria',
      '- One',
      '** TODO Step Two',
      ':PROPERTIES:',
      ':ID: l-2',
      ':DEPENDS_ON: l-1',
      ':END:',
      '*** Acceptance Criteria',
      '- Two',
      '* TODO Phase Beta',
      ':PROPERTIES:',
      ':ID: p-beta',
      ':DEPENDS_ON: p-alpha',
      ':END:',
      '** TODO Step Three',
      ':PROPERTIES:',
      ':ID: l-3',
      ':DEPENDS_ON: l-2',
      ':END:',
      '*** Acceptance Criteria',
      '- Three',
      '',
    ].join('\n');

    const beforeGraph = buildOrgTaskGraphFromContent(initial, 'tasks.org');

    // Reorder top-level parents only along non-inverted valid order? Wait: p-beta depends on p-alpha,
    // so reorder parents? Wait: leaf-v1 edit/reorder checks dependency inversions unless fixed;
    // test clean reordering of two independent roots + independent children alongside dependency consumers!
    const reorderDoc = [
      '#+TITLE: Independent + Dependent Reorder',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Group First',
      ':PROPERTIES:',
      ':ID: p-1',
      ':END:',
      '** TODO Alpha',
      ':PROPERTIES:',
      ':ID: a-1',
      ':END:',
      '** TODO Beta',
      ':PROPERTIES:',
      ':ID: b-1',
      ':END:',
      '* TODO Group Second',
      ':PROPERTIES:',
      ':ID: p-2',
      ':END:',
      '** TODO Gamma',
      ':PROPERTIES:',
      ':ID: g-1',
      ':END:',
      '* TODO Downstream Consumer',
      ':PROPERTIES:',
      ':ID: d-1',
      ':DEPENDS_ON: p-2, a-1, p-1, b-1',
      ':END:',
      '',
    ].join('\n');

    const graphBeforeReorder = buildOrgTaskGraphFromContent(reorderDoc, 'tasks.org');
    const reorderedChildrenPlan = planOrgTaskMutation(reorderDoc, 'tasks.org', {
      type: 'reorder',
      taskIds: ['id:b-1', 'id:a-1'],
    });
    const reorderedParentsPlan = planOrgTaskMutation(reorderedChildrenPlan.nextContent, 'tasks.org', {
      type: 'reorder',
      taskIds: ['id:p-2', 'id:p-1'],
    });
    const graphAfterReorder = buildOrgTaskGraphFromContent(reorderedParentsPlan.nextContent, 'tasks.org');

    const posBefore = new Map(graphBeforeReorder.nodes.map((n) => [n.id, n.position]));
    const posAfter = new Map(graphAfterReorder.nodes.map((n) => [n.id, n.position]));
    expect(posBefore.get('a-1')).toBe('1.1');
    expect(posAfter.get('a-1')).toBe('2.2');
    expect(posBefore.get('b-1')).toBe('1.2');
    expect(posAfter.get('b-1')).toBe('2.1');
    expect(posBefore.get('p-1')).toBe('1');
    expect(posAfter.get('p-1')).toBe('2');

    // Node IDs, ownership edges, and explicit dependency endpoints remain strictly invariant.
    expect(new Set(graphAfterReorder.nodes.map((n) => n.id))).toEqual(
      new Set(graphBeforeReorder.nodes.map((n) => n.id))
    );
    expect(new Set(graphAfterReorder.ownership)).toEqual(new Set(graphBeforeReorder.ownership));
    expect(graphAfterReorder.edges).toEqual([
      { fromTaskId: 'd-1', toTaskId: 'p-2', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'd-1', toTaskId: 'a-1', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      { fromTaskId: 'd-1', toTaskId: 'p-1', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'd-1', toTaskId: 'b-1', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
    ]);
    expect(beforeGraph.edges).toHaveLength(3);
  });

  it('reuses validated persisted task-graph.json and rebuilds cleanly across CRLF+BOM and in-place edits', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const graphPath = path.join(tempDir, ORG_TASK_GRAPH_FILENAME);

    const missingRes = await loadProjectedOrgTaskGraph({
      changeDir: tempDir,
      sourcePath,
      mode: 'readonly',
    });
    expect(missingRes).toEqual({
      missing: true,
      sourcePath,
      sourceRelativePath: 'tasks.org',
      graphPath,
      source: 'missing',
      persisted: false,
    });

    const lfContent = [
      '#+TITLE: Cache Store Projection',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Scope',
      ':PROPERTIES:',
      ':ID: p-1',
      ':END:',
      '** TODO First Leaf',
      ':PROPERTIES:',
      ':ID: l-1',
      ':END:',
      '*** Acceptance Criteria',
      '- Criterion one',
      '** TODO Second Leaf',
      ':PROPERTIES:',
      ':ID: l-2',
      ':DEPENDS_ON: l-1',
      ':END:',
      '*** Acceptance Criteria',
      '- Criterion two',
      '',
    ].join('\n');
    const crlfBomBuffer = Buffer.from('\uFEFF' + lfContent.replace(/\n/g, '\r\n'), 'utf-8');
    await fs.writeFile(sourcePath, crlfBomBuffer);
    const expectedSha = computeOrgTaskSourceSha256(crlfBomBuffer);

    const refreshed = await loadProjectedOrgTaskGraph({
      changeDir: tempDir,
      sourcePath,
      mode: 'refresh',
    });
    expect(refreshed.missing).toBe(false);
    if (refreshed.missing) throw new Error('expected loaded graph');
    expect(refreshed.source).toBe('rebuilt');
    expect(refreshed.persisted).toBe(true);
    expect(refreshed.sourceSha256).toBe(expectedSha);

    const cached = await loadProjectedOrgTaskGraph({
      changeDir: tempDir,
      sourcePath,
      mode: 'readonly',
    });
    expect(cached.missing).toBe(false);
    if (cached.missing) throw new Error('expected cache hit');
    expect(cached.source).toBe('cache');
    expect(cached.persisted).toBe(true);
    expect(cached.graph).toEqual(refreshed.graph);

    const fromLf = buildOrgTaskGraphFromContent(lfContent, 'tasks.org');
    expect(cached.graph.nodes.map(({ id, position, role, state, parentId, dependencies }) => ({
      id,
      position,
      role,
      state,
      parentId,
      dependencies,
    }))).toEqual(
      fromLf.nodes.map(({ id, position, role, state, parentId, dependencies }) => ({
        id,
        position,
        role,
        state,
        parentId,
        dependencies,
      }))
    );
    expect(cached.graph.edges).toEqual(fromLf.edges);

    // Edit dependency in-place without changing positions -> must detect mismatch and rebuild.
    const editedContent = '\uFEFF' + lfContent.replace(':DEPENDS_ON: l-1', ':DEPENDS_ON: p-1').replace(/\n/g, '\r\n');
    await fs.writeFile(sourcePath, Buffer.from(editedContent, 'utf-8'));

    const rebuiltAfterEdit = await loadProjectedOrgTaskGraph({
      changeDir: tempDir,
      sourcePath,
      mode: 'refresh',
    });
    expect(rebuiltAfterEdit.missing).toBe(false);
    if (rebuiltAfterEdit.missing) throw new Error('expected rebuilt graph');
    expect(rebuiltAfterEdit.source).toBe('rebuilt');
    expect(rebuiltAfterEdit.invalidationReason).toBe('source_hash_mismatch');
    expect(rebuiltAfterEdit.persisted).toBe(true);
    expect(rebuiltAfterEdit.graph.edges).toEqual([
      {
        fromTaskId: 'l-2',
        toTaskId: 'p-1',
        kind: 'depends_on',
        resolved: true,
        fromRole: 'leaf',
        toRole: 'parent',
      },
    ]);
  });
});
