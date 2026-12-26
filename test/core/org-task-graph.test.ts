import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { planOrgTaskMutation } from '../../src/core/org-task-editor.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { evaluateOrgTaskExecution } from '../../src/core/org-task-execution.js';
import {
  buildOrgTaskGraphFromContent,
  groupOrgTaskWaves,
  loadProjectedOrgTaskGraph,
  projectOrgTaskGraph,
  selectRunnableOrgTasks,
  type GroupOrgTaskWavesOptions,
} from '../../src/core/org-task-graph.js';
import {
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphPaths,
} from '../../src/core/org-task-graph-store.js';
import {
  parseOrgTaskGraphMermaidDepth,
  renderOrgTaskGraphMermaid,
} from '../../src/core/org-task-graph-mermaid.js';
import { OrgTaskParseError, parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

function makePassLines(headingPrefix: string, criteriaText: string, recordedAt = '2026-12-03T00:00:00.000Z'): string[] {
  const sha = computeCriteriaSha256(criteriaText);
  const sub = '*'.repeat(headingPrefix.length + 1);
  return [
    `${headingPrefix} Evidences`,
    `${sub} [FAIL] 2026-12-02T00:00:00.000Z Earlier failure`,
    ':PROPERTIES:',
    ':ID: 00000000-0000-4000-8000-000000000001',
    ':SLUG: record-1',
    ':RESULT: fail',
    `:CRITERIA_SHA256: ${sha}`,
    ':RECORDED_AT: 2026-12-02T00:00:00.000Z',
    ':END:',
    'Failed first pass',
    `${sub} [PASS] ${recordedAt} Verified`,
    ':PROPERTIES:',
    ':ID: 00000000-0000-4000-8000-000000000002',
    ':SLUG: record-2',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${sha}`,
    `:RECORDED_AT: ${recordedAt}`,
    ':END:',
    'All checks passed',
  ];
}

describe('org-task-graph projection', () => {
  let tempRoot: string;
  let tempDir: string;
  let cacheDir: string;
  let previousCacheDir: string | undefined;

  beforeEach(async () => {
    tempRoot = realpathSync.native(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-graph-')));
    tempDir = path.join(tempRoot, 'change');
    cacheDir = path.join(tempRoot, 'cache');
    await fs.mkdir(tempDir, { recursive: true });
    previousCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheDir;
  });

  afterEach(async () => {
    if (previousCacheDir === undefined) {
      delete process.env.TSPEC_CACHE_DIR;
    } else {
      process.env.TSPEC_CACHE_DIR = previousCacheDir;
    }
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('projects uneven-depth trees with stable IDs at every layer, separates ownership from explicit edges, and keeps content sections out of the graph', () => {
    const content = [
      '#+TITLE: Uneven Tree Graph',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '*** Criteria',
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
      '**** Criteria',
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
      '***** Criteria',
      '- Deep leaf check',
      '**** Historical Evidence',
      'Legacy history prose should stay out of graph nodes',
      '** TODO Overall Root Acceptance',
      ':PROPERTIES:',
      ':ID: l-accept',
      ':DEPENDS_ON: l-direct, p-mid',
      ':END:',
      '*** Criteria',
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
      '** Criteria',
      '- Standalone depends on parent delivery',
      '',
    ].join('\n');

    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    expect(graph.taskModel).toBe('workflow-v1');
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

    // Explicit edges reflect all 4 endpoint combinations plus explicit parent links emitted per child node.
    expect(graph.edges).toEqual([
      { declaration: 'l-direct', fromTaskId: 'p-mid', toTaskId: 'l-direct', kind: 'depends_on', resolved: true, fromRole: 'parent', toRole: 'leaf' },
      { declaration: 'l-direct', fromTaskId: 'l-mid', toTaskId: 'l-direct', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      { declaration: 'p-top-sibling', fromTaskId: 'p-deep', toTaskId: 'p-top-sibling', kind: 'depends_on', resolved: true, fromRole: 'parent', toRole: 'parent' },
      { declaration: 'l-direct', fromTaskId: 'l-accept', toTaskId: 'l-direct', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      { declaration: 'p-mid', fromTaskId: 'l-accept', toTaskId: 'p-mid', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { declaration: 'p-root', fromTaskId: 'l-solo', toTaskId: 'p-root', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'l-direct', toTaskId: 'p-root', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'p-mid', toTaskId: 'p-root', kind: 'parent', resolved: true, fromRole: 'parent', toRole: 'parent' },
      { fromTaskId: 'l-mid', toTaskId: 'p-mid', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'p-deep', toTaskId: 'p-mid', kind: 'parent', resolved: true, fromRole: 'parent', toRole: 'parent' },
      { fromTaskId: 'l-deep', toTaskId: 'p-deep', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'l-accept', toTaskId: 'p-root', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'l-cancel', toTaskId: 'p-top-sibling', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
    ]);
    expect(graph.diagnostics).toEqual([]);
  });

  it('keeps heading state and materialized state side by side and flags stale parents', () => {
    const content = [
      '#+TITLE: Materialized Projection',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '* DONE Parent Scope',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Upstream API removed',
      '** TODO Pending Leaf',
      ':PROPERTIES:',
      ':ID: pending',
      ':END:',
      '',
    ].join('\n');
    const doc = parseOrgTasksDocument(content, 'tasks.org');
    const execution = evaluateOrgTaskExecution(doc);
    const graph = projectOrgTaskGraph(doc, { execution });

    const parent = graph.nodes.find((node) => node.id === 'parent');
    expect(parent).toMatchObject({
      state: 'DONE',
      materializedState: 'WAITING',
      staleStates: true,
    });
    expect(parent?.summary).toMatchObject({ leafCount: 2, closedLeafCount: 0 });
    expect(graph.nodes.find((node) => node.id === 'failed')).toMatchObject({
      state: 'ABORTED',
      materializedState: 'ABORTED',
      staleStates: false,
    });
    expect(graph.nodes.find((node) => node.id === 'pending')).toMatchObject({
      state: 'TODO',
      materializedState: 'TODO',
      staleStates: false,
    });

    const aligned = buildOrgTaskGraphFromContent(
      content.replace('* DONE Parent Scope', '* WAITING Parent Scope'),
      'tasks.org'
    );
    expect(aligned.nodes.find((node) => node.id === 'parent')).toMatchObject({
      state: 'WAITING',
      materializedState: 'WAITING',
      staleStates: false,
    });
  });

  it('propagates dangling dependencies, self-locks, and cross-subtree cycles verbatim from the shared evaluator', () => {
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      declaration: 'missing-task',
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
      label: 'missing TSPEC_TASK_MODEL',
      content: [
        '#+TITLE: Legacy Tasks',
        '* TODO Item',
        ':PROPERTIES:',
        ':ID: t-1',
        ':END:',
      ].join('\n'),
      expectedMessage: /missing #\+TSPEC_TASK_MODEL: workflow-v1 declaration/,
      expectedLine: 1,
    },
    {
      label: 'legacy TASK_ID property',
      content: [
        '#+TSPEC_TASK_MODEL: workflow-v1',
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
        '#+TSPEC_TASK_MODEL: workflow-v1',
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
      label: 'unsupported TSPEC_TASK_MODEL value',
      content: [
        '#+TSPEC_TASK_MODEL: legacy',
        '* TODO Task',
        ':PROPERTIES:',
        ':ID: t-1',
        ':END:',
      ].join('\n'),
      expectedMessage: /unsupported #\+TSPEC_TASK_MODEL value 'legacy'/,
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '*** Criteria',
      '- One',
      '** TODO Step Two',
      ':PROPERTIES:',
      ':ID: l-2',
      ':DEPENDS_ON: l-1',
      ':END:',
      '*** Criteria',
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
      '*** Criteria',
      '- Three',
      '',
    ].join('\n');

    const beforeGraph = buildOrgTaskGraphFromContent(initial, 'tasks.org');

    // Reorder top-level parents only along non-inverted valid order? Wait: p-beta depends on p-alpha,
    // so reorder parents? Wait: workflow-v1 edit/reorder checks dependency inversions unless fixed;
    // test clean reordering of two independent roots + independent children alongside dependency consumers!
    const reorderDoc = [
      '#+TITLE: Independent + Dependent Reorder',
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      { declaration: 'p-2', fromTaskId: 'd-1', toTaskId: 'p-2', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { declaration: 'a-1', fromTaskId: 'd-1', toTaskId: 'a-1', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      { declaration: 'p-1', fromTaskId: 'd-1', toTaskId: 'p-1', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { declaration: 'b-1', fromTaskId: 'd-1', toTaskId: 'b-1', kind: 'depends_on', resolved: true, fromRole: 'leaf', toRole: 'leaf' },
      { fromTaskId: 'g-1', toTaskId: 'p-2', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'b-1', toTaskId: 'p-1', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
      { fromTaskId: 'a-1', toTaskId: 'p-1', kind: 'parent', resolved: true, fromRole: 'leaf', toRole: 'parent' },
    ]);
    expect(beforeGraph.edges).toHaveLength(6);
  });

  it('reuses validated OS-cached task graph and rebuilds cleanly across CRLF+BOM, in-place edits, and unwritable cache dirs', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const missingPaths = resolveOrgTaskGraphPaths(tempDir, sourcePath);

    const missingRes = await loadProjectedOrgTaskGraph({
      changeDir: tempDir,
      sourcePath,
      mode: 'readonly',
    });
    expect(missingRes).toEqual({
      missing: true,
      sourcePath,
      sourceRelativePath: 'tasks.org',
      graphPath: missingPaths.graphPath,
      source: 'missing',
      persisted: false,
    });
    expect(missingRes.graphPath.startsWith(path.join(cacheDir, 'task-graph'))).toBe(true);
    expect(await fs.readdir(tempDir)).toEqual([]);

    const lfContent = [
      '#+TITLE: Cache Store Projection',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Scope',
      ':PROPERTIES:',
      ':ID: p-1',
      ':END:',
      '** TODO First Leaf',
      ':PROPERTIES:',
      ':ID: l-1',
      ':END:',
      '*** Criteria',
      '- Criterion one',
      '** TODO Second Leaf',
      ':PROPERTIES:',
      ':ID: l-2',
      ':DEPENDS_ON: l-1',
      ':END:',
      '*** Criteria',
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
    expect(refreshed.graphPath).toBe(
      resolveOrgTaskGraphPaths(tempDir, sourcePath, { sourceSha256: expectedSha }).graphPath
    );
    expect(await fs.readdir(tempDir)).toEqual(['tasks.org']);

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

    // Edit dependency in-place without changing positions -> must detect new hash and rebuild cleanly.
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
    expect(rebuiltAfterEdit.invalidationReason).toBe('missing');
    expect(rebuiltAfterEdit.persisted).toBe(true);
    expect(await fs.readdir(tempDir)).toEqual(['tasks.org']);
    expect(rebuiltAfterEdit.graph.edges).toEqual([
      {
        declaration: 'p-1',
        fromTaskId: 'l-2',
        toTaskId: 'p-1',
        kind: 'depends_on',
        resolved: true,
        fromRole: 'leaf',
        toRole: 'parent',
      },
      {
        fromTaskId: 'l-1',
        toTaskId: 'p-1',
        kind: 'parent',
        resolved: true,
        fromRole: 'leaf',
        toRole: 'parent',
      },
      {
        fromTaskId: 'l-2',
        toTaskId: 'p-1',
        kind: 'parent',
        resolved: true,
        fromRole: 'leaf',
        toRole: 'parent',
      },
    ]);

    // Unwritable OS cache still projects on demand without persistence warnings or repo writes.
    const blockerFile = path.join(tempRoot, 'cache-blocker');
    await fs.writeFile(blockerFile, 'not-a-dir', 'utf-8');
    process.env.TSPEC_CACHE_DIR = blockerFile;
    const fallbackRes = await loadProjectedOrgTaskGraph({
      changeDir: tempDir,
      sourcePath,
      mode: 'refresh',
    });
    expect(fallbackRes.missing).toBe(false);
    if (fallbackRes.missing) throw new Error('expected fallback graph');
    expect(fallbackRes.source).toBe('rebuilt');
    expect(fallbackRes.persisted).toBe(false);
    expect(fallbackRes.persistenceWarning).toBeUndefined();
    expect(fallbackRes.graph.edges).toEqual(rebuiltAfterEdit.graph.edges);
    expect(await fs.readdir(tempDir)).toEqual(['tasks.org']);
  });
});

describe('selectRunnableOrgTasks', () => {
  it('classifies startable, resumable, and blocked leaves without hiding later branches or listing parents', () => {
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DOING Blocked Branch',
      ':PROPERTIES:',
      ':ID: p-blocked',
      ':DEPENDS_ON: l-upstream',
      ':END:',
      '** TODO Blocked Direct Leaf',
      ':PROPERTIES:',
      ':ID: l-branch-direct',
      ':END:',
      '** DOING Active But Blocked Leaf',
      ':PROPERTIES:',
      ':ID: l-doing-blocked',
      ':DEPENDS_ON: l-upstream',
      ':END:',
      '* TODO Upstream Branch',
      ':PROPERTIES:',
      ':ID: p-upstream',
      ':END:',
      '** DONE Done Upstream Leaf',
      ':PROPERTIES:',
      ':ID: l-upstream-done',
      ':END:',
      '*** Criteria',
      '- Upstream done',
      ...makePassLines('***', '- Upstream done'),
      '** TODO Remaining Upstream Leaf',
      ':PROPERTIES:',
      ':ID: l-upstream',
      ':END:',
      '* TODO Independent Later Branch',
      ':PROPERTIES:',
      ':ID: p-later',
      ':END:',
      '** TODO Ready Leaf One',
      ':PROPERTIES:',
      ':ID: l-ready-1',
      ':END:',
      '** TODO Ready Leaf Two',
      ':PROPERTIES:',
      ':ID: l-ready-2',
      ':DEPENDS_ON: l-upstream-done',
      ':END:',
      '** DOING Resumable Leaf',
      ':PROPERTIES:',
      ':ID: l-resume',
      ':END:',
      '** TODO Consumer Waiting On Two',
      ':PROPERTIES:',
      ':ID: l-wait-two',
      ':DEPENDS_ON: l-ready-1, l-ready-2',
      ':END:',
      '',
    ].join('\n');

    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    const first = selectRunnableOrgTasks(graph);
    const second = selectRunnableOrgTasks(graph);

    expect(second).toEqual(first);
    expect(first.state).toBe('runnable');
    expect(first.startable.map((item) => item.orgId)).toEqual(['l-upstream', 'l-ready-1', 'l-ready-2']);
    expect(first.resumable.map((item) => item.orgId)).toEqual(['l-resume']);
    expect(first.blocked.map((item) => item.orgId)).toEqual([
      'l-branch-direct',
      'l-doing-blocked',
      'l-wait-two',
    ]);

    const allListedIds = [
      ...first.startable.map((item) => item.orgId),
      ...first.resumable.map((item) => item.orgId),
      ...first.blocked.map((item) => item.orgId),
    ];
    expect(allListedIds).not.toContain('p-blocked');
    expect(allListedIds).not.toContain('p-upstream');
    expect(allListedIds).not.toContain('p-later');

    expect(first.blocked[0]).toMatchObject({
      orgId: 'l-branch-direct',
      state: 'TODO',
      incomplete: ['2.2 (id:l-upstream)'],
      reason: 'inherited from ancestor 1 (id:p-blocked)',
    });
    expect(first.blocked[1]).toMatchObject({
      orgId: 'l-doing-blocked',
      state: 'DOING',
      incomplete: ['2.2 (id:l-upstream)'],
    });
    expect(first.blocked[2]).toMatchObject({
      orgId: 'l-wait-two',
      incomplete: ['3.1 (id:l-ready-1)', '3.2 (id:l-ready-2)'],
    });
  });

  it('unlocks uneven-depth subtree leaves only after multi-level parent prerequisite delivers', () => {
    const buildTree = (upstreamDone: boolean) =>
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO Parent A',
        ':PROPERTIES:',
        ':ID: p-a',
        ':END:',
        ...(upstreamDone
          ? [
              '** DONE Step A',
              ':PROPERTIES:',
              ':ID: l-a',
              ':END:',
              '*** Criteria',
              '- A done',
              ...makePassLines('***', '- A done'),
            ]
          : [
              '** TODO Step A',
              ':PROPERTIES:',
              ':ID: l-a',
              ':END:',
              '*** Criteria',
              '- A done',
            ]),
        '* TODO Parent B',
        ':PROPERTIES:',
        ':ID: p-b',
        ':DEPENDS_ON: p-a',
        ':END:',
        '** TODO Direct Leaf B',
        ':PROPERTIES:',
        ':ID: l-b1',
        ':END:',
        '** TODO Nested Group B',
        ':PROPERTIES:',
        ':ID: p-b2',
        ':END:',
        '*** TODO Deep Leaf B',
        ':PROPERTIES:',
        ':ID: l-b2-1',
        ':DEPENDS_ON: l-b1',
        ':END:',
        '* TODO Later Independent Leaf C',
        ':PROPERTIES:',
        ':ID: l-c',
        ':END:',
        '',
      ].join('\n');

    const beforeDelivery = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(buildTree(false), 'tasks.org'));
    expect(beforeDelivery.startable.map((item) => item.orgId)).toEqual(['l-a', 'l-c']);
    expect(beforeDelivery.blocked.map((item) => item.orgId)).toEqual(['l-b1', 'l-b2-1']);
    expect(beforeDelivery.blocked[0].reason).toContain('inherited from ancestor 2 (id:p-b)');
    expect(beforeDelivery.blocked[1].reason).toContain('inherited from ancestor 2 (id:p-b)');

    const afterDelivery = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(buildTree(true), 'tasks.org'));
    expect(afterDelivery.startable.map((item) => item.orgId)).toEqual(['l-b1', 'l-c']);
    expect(afterDelivery.blocked).toHaveLength(1);
    expect(afterDelivery.blocked[0]).toMatchObject({
      orgId: 'l-b2-1',
      incomplete: ['2.1 (id:l-b1)'],
    });
    expect(afterDelivery.blocked[0].reason).toBeUndefined();
  });

  it('blocks on cancelled prerequisites, invalid evidence, dangling references, self-locks, and cross-subtree cycles', () => {
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* CANCELLED Cancelled Leaf',
      ':PROPERTIES:',
      ':ID: l-cancel',
      ':END:',
      '** Criteria',
      '- N/A',
      '** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Dropped',
      '* TODO Cancelled Parent Only',
      ':PROPERTIES:',
      ':ID: p-cancel',
      ':END:',
      '** CANCELLED Child Cancel',
      ':PROPERTIES:',
      ':ID: l-child-cancel',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Dropped child',
      '* DONE Done Missing Evidence',
      ':PROPERTIES:',
      ':ID: l-no-ev',
      ':END:',
      '** Criteria',
      '- Missing pass',
      '* DONE Done Stale Evidence',
      ':PROPERTIES:',
      ':ID: l-stale-ev',
      ':END:',
      '** Criteria',
      '- Updated criteria',
      ...makePassLines('**', '- Old criteria'),
      '* TODO Waiting On Cancelled Leaf',
      ':PROPERTIES:',
      ':ID: l-wait-cancel',
      ':DEPENDS_ON: l-cancel',
      ':END:',
      '* TODO Waiting On Cancelled Parent',
      ':PROPERTIES:',
      ':ID: l-wait-parent-cancel',
      ':DEPENDS_ON: p-cancel',
      ':END:',
      '* TODO Waiting On Evidence Issues',
      ':PROPERTIES:',
      ':ID: l-wait-ev',
      ':DEPENDS_ON: l-no-ev, l-stale-ev',
      ':END:',
      '* TODO Waiting On Missing',
      ':PROPERTIES:',
      ':ID: l-wait-missing',
      ':DEPENDS_ON: nope-id',
      ':END:',
      '* TODO Self Locked Parent',
      ':PROPERTIES:',
      ':ID: p-self',
      ':DEPENDS_ON: l-self',
      ':END:',
      '** TODO Self Locked Leaf',
      ':PROPERTIES:',
      ':ID: l-self',
      ':END:',
      '* TODO Cross A',
      ':PROPERTIES:',
      ':ID: p-xa',
      ':DEPENDS_ON: p-xb',
      ':END:',
      '** TODO Leaf Cross A',
      ':PROPERTIES:',
      ':ID: l-xa',
      ':END:',
      '* TODO Cross B',
      ':PROPERTIES:',
      ':ID: p-xb',
      ':END:',
      '** TODO Leaf Cross B',
      ':PROPERTIES:',
      ':ID: l-xb',
      ':DEPENDS_ON: p-xa',
      ':END:',
      '',
    ].join('\n');

    const result = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(content, 'tasks.org'));
    expect(result.state).toBe('runnable');
    expect(result.startable.map((item) => item.orgId)).toEqual(
      expect.arrayContaining(['l-wait-cancel', 'l-wait-parent-cancel'])
    );
    expect(result.resumable).toEqual([]);

    const byOrgId = new Map(result.blocked.map((item) => [item.orgId, item]));
    expect(byOrgId.has('l-wait-cancel')).toBe(false);
    expect(byOrgId.has('l-wait-parent-cancel')).toBe(false);
    expect(byOrgId.get('l-wait-ev')?.incomplete).toEqual([
      '3 (id:l-no-ev, missing_evidence)',
      '4 (id:l-stale-ev, stale_evidence)',
    ]);
    expect(byOrgId.get('l-wait-missing')?.unknown).toEqual(['id:nope-id']);
    expect(byOrgId.get('l-self')?.reason).toMatch(/cycle/i);
    expect(byOrgId.get('l-xa')?.reason).toMatch(/cycle/i);
    expect(byOrgId.get('l-xb')?.reason).toMatch(/cycle/i);
  });

  it('handles empty, all-done, and reopen --continue rework transitions', () => {
    const empty = selectRunnableOrgTasks(
      buildOrgTaskGraphFromContent('#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING | DONE CANCELLED\n', 'tasks.org')
    );
    expect(empty.state).toBe('empty');
    expect(empty.startable).toEqual([]);
    expect(empty.resumable).toEqual([]);
    expect(empty.blocked).toEqual([]);

    const completedDoc = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Finished Leaf',
      ':PROPERTIES:',
      ':ID: l-done',
      ':END:',
      '** Criteria',
      '- Complete',
      ...makePassLines('**', '- Complete'),
      '* TODO Consumer Leaf',
      ':PROPERTIES:',
      ':ID: l-consumer',
      ':DEPENDS_ON: l-done',
      ':END:',
      '',
    ].join('\n');

    const beforeReopen = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(completedDoc, 'tasks.org'));
    expect(beforeReopen.startable.map((item) => item.orgId)).toEqual(['l-consumer']);

    const reopened = planOrgTaskMutation(completedDoc, 'tasks.org', {
      type: 'reopen',
      taskId: 'id:l-done',
      continue: true,
      reason: 'Need follow-up fix',
    });
    const afterReopen = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(reopened.nextContent, 'tasks.org'));
    expect(afterReopen.state).toBe('runnable');
    expect(afterReopen.startable).toEqual([]);
    expect(afterReopen.resumable.map((item) => item.orgId)).toEqual(['l-done']);
    expect(afterReopen.blocked.map((item) => item.orgId)).toEqual(['l-consumer']);
    expect(afterReopen.blocked[0].incomplete).toEqual(['1 (id:l-done)']);

    const allDoneDoc = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Only Leaf',
      ':PROPERTIES:',
      ':ID: l-only',
      ':END:',
      '** Criteria',
      '- Only check',
      ...makePassLines('**', '- Only check'),
      '',
    ].join('\n');
    const allDone = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(allDoneDoc, 'tasks.org'));
    expect(allDone.state).toBe('all_done');
    expect(allDone.startable).toEqual([]);
    expect(allDone.resumable).toEqual([]);
    expect(allDone.blocked).toEqual([]);
  });

  it('classifies unclosed DONE/CANCELLED leaves as blocked with delivery reasons and never swallows them or falsely returns all_done', () => {
    const reproDoc = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Missing Evidence Leaf',
      ':PROPERTIES:',
      ':ID: s1',
      ':END:',
      '** Criteria',
      '- Requires passing evidence',
      '* TODO Ready Startable Leaf',
      ':PROPERTIES:',
      ':ID: r1',
      ':END:',
      '',
    ].join('\n');

    const repro = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(reproDoc, 'tasks.org'));
    expect(repro.state).toBe('runnable');
    expect(repro.summary).toMatchObject({ leafCount: 2, deliveredLeafCount: 0, incompleteLeafCount: 2 });
    expect(repro.startable.map((item) => item.orgId)).toEqual(['r1']);
    expect(repro.resumable).toEqual([]);
    expect(repro.blocked).toMatchObject([
      {
        orgId: 's1',
        state: 'DONE',
        deliveryReason: 'missing_evidence',
      },
    ]);
    expect(repro.blocked[0].reason).toContain('missing_evidence');
    expect(repro.startable.length + repro.resumable.length + repro.blocked.length).toBe(
      repro.summary.incompleteLeafCount
    );

    const failAfterPassCriteria = '- Latest check must pass';
    const failAfterPassSha = computeCriteriaSha256(failAfterPassCriteria);
    const allUndeliveredDoc = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Done Missing Evidence',
      ':PROPERTIES:',
      ':ID: d-missing',
      ':END:',
      '** Criteria',
      '- Check A',
      '* DONE Done Stale Evidence',
      ':PROPERTIES:',
      ':ID: d-stale',
      ':END:',
      '** Criteria',
      '- Updated criteria B',
      ...makePassLines('**', '- Old criteria B'),
      '* DONE Done Latest Fail',
      ':PROPERTIES:',
      ':ID: d-fail',
      ':END:',
      '** Criteria',
      failAfterPassCriteria,
      '** Evidences',
      '*** [PASS] 2026-12-01T00:00:00.000Z Old pass',
      ':PROPERTIES:',
      ':ID: 5549ecd4-1102-596b-bd10-d918960fd265',
      ':SLUG: rec-01',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${failAfterPassSha}`,
      ':RECORDED_AT: 2026-12-01T00:00:00.000Z',
      ':END:',
      'Passed initially',
      '*** [FAIL] 2026-12-03T00:00:00.000Z Latest fail',
      ':PROPERTIES:',
      ':ID: 7fb681a0-9ae7-5a9b-8738-54605e779918',
      ':SLUG: rec-02',
      ':RESULT: fail',
      `:CRITERIA_SHA256: ${failAfterPassSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Regressed',
      '* CANCELLED Invalid Cancelled Leaf',
      ':PROPERTIES:',
      ':ID: c-invalid',
      ':END:',
      '',
    ].join('\n');

    const allUndelivered = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(allUndeliveredDoc, 'tasks.org'));
    expect(allUndelivered.state).toBe('blocked');
    expect(allUndelivered.startable).toEqual([]);
    expect(allUndelivered.resumable).toEqual([]);
    expect(allUndelivered.blocked.map((item) => [item.orgId, item.deliveryReason])).toEqual([
      ['d-missing', 'missing_evidence'],
      ['d-stale', 'stale_evidence'],
      ['d-fail', 'latest_not_pass'],
      ['c-invalid', 'invalid_cancellation'],
    ]);
    for (const item of allUndelivered.blocked) {
      expect(item.reason).toContain(item.deliveryReason);
    }

    const mixedDoc = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Verified Closed Leaf',
      ':PROPERTIES:',
      ':ID: l-verified',
      ':END:',
      '** Criteria',
      '- Verified ok',
      ...makePassLines('**', '- Verified ok'),
      '* CANCELLED Valid Cancelled Leaf',
      ':PROPERTIES:',
      ':ID: l-cancelled-ok',
      ':END:',
      '** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Out of scope',
      '* TODO Startable Todo',
      ':PROPERTIES:',
      ':ID: l-startable',
      ':END:',
      '* DOING Resumable Doing',
      ':PROPERTIES:',
      ':ID: l-resumable',
      ':END:',
      '* TODO Entry Blocked Todo',
      ':PROPERTIES:',
      ':ID: l-entry-blocked',
      ':DEPENDS_ON: l-startable',
      ':END:',
      '* DONE Done Latest Fail',
      ':PROPERTIES:',
      ':ID: l-done-fail',
      ':END:',
      '** Criteria',
      failAfterPassCriteria,
      '** Evidences',
      '*** [FAIL] 2026-12-03T00:00:00.000Z Latest fail',
      ':PROPERTIES:',
      ':ID: c164b94b-16cc-5114-8574-4ba07eddc993',
      ':SLUG: rec-03',
      ':RESULT: fail',
      `:CRITERIA_SHA256: ${failAfterPassSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Failed check',
      '* DONE Done Entry Blocked And Missing Evidence',
      ':PROPERTIES:',
      ':ID: l-done-entry-and-ev',
      ':DEPENDS_ON: l-startable',
      ':END:',
      '** Criteria',
      '- Missing evidence',
      '',
    ].join('\n');

    const mixed = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(mixedDoc, 'tasks.org'));
    expect(mixed.state).toBe('runnable');
    expect(mixed.startable.map((item) => item.orgId)).toEqual(['l-startable']);
    expect(mixed.resumable.map((item) => item.orgId)).toEqual(['l-resumable']);
    expect(mixed.blocked.map((item) => item.orgId)).toEqual([
      'l-entry-blocked',
      'l-done-fail',
      'l-done-entry-and-ev',
    ]);
    expect(mixed.startable.length + mixed.resumable.length + mixed.blocked.length).toBe(
      mixed.summary.incompleteLeafCount
    );
    const doneBoth = mixed.blocked.find((item) => item.orgId === 'l-done-entry-and-ev');
    expect(doneBoth?.deliveryReason).toBe('entry_blocked');
    expect(doneBoth?.incomplete).toEqual(['3 (id:l-startable)']);
    expect(doneBoth?.reason).toContain('missing_evidence');
  });
});

describe('groupOrgTaskWaves', () => {
  const header = ['#+TSPEC_TASK_MODEL: workflow-v1', '#+TODO: TODO DOING | DONE CANCELLED'];

  function groupFor(content: string, options?: GroupOrgTaskWavesOptions) {
    const runnable = selectRunnableOrgTasks(buildOrgTaskGraphFromContent(content, 'tasks.org'));
    return { runnable, waves: groupOrgTaskWaves(runnable, options) };
  }

  function waveIds(waves: ReturnType<typeof groupOrgTaskWaves>): string[][] {
    return waves.map((wave) => wave.tasks.map((task) => task.orgId));
  }

  it('packs provably disjoint write scopes into one wave and pushes an overlapping or multi-file scope to the next', () => {
    const { waves } = groupFor(
      [
        ...header,
        '* TODO Alpha',
        ':PROPERTIES:',
        ':ID: l-alpha',
        ':FILES: src/alpha.ts',
        ':END:',
        '* TODO Beta',
        ':PROPERTIES:',
        ':ID: l-beta',
        ':FILES: src/beta.ts',
        ':END:',
        '* TODO Gamma Overlaps Alpha',
        ':PROPERTIES:',
        ':ID: l-gamma',
        ':FILES: src/alpha.ts, src/gamma.ts',
        ':END:',
        '',
      ].join('\n')
    );

    expect(waveIds(waves)).toEqual([['l-alpha', 'l-beta'], ['l-gamma']]);
    expect(waves.map((wave) => wave.index)).toEqual([1, 2]);
    expect(waves[0].tasks[0]).toMatchObject({
      orgId: 'l-alpha',
      id: '1',
      position: '1',
      title: 'Alpha',
      state: 'TODO',
      files: ['src/alpha.ts'],
    });
    expect(waves[0].tasks[1]).toMatchObject({ orgId: 'l-beta', position: '2', files: ['src/beta.ts'] });
    expect(waves[1].tasks[0].files).toEqual(['src/alpha.ts', 'src/gamma.ts']);
  });

  it('keeps tasks that name the same exclusive resource in separate waves and ignores a side that declares none', () => {
    const { waves } = groupFor(
      [
        ...header,
        '* TODO Database Alpha',
        ':PROPERTIES:',
        ':ID: l-db-a',
        ':FILES: src/db-a.ts',
        ':RESOURCES: test-db',
        ':END:',
        '* TODO Database Beta',
        ':PROPERTIES:',
        ':ID: l-db-b',
        ':FILES: src/db-b.ts',
        ':RESOURCES: test-db, shared-lock',
        ':END:',
        '* TODO Plain Gamma',
        ':PROPERTIES:',
        ':ID: l-plain',
        ':FILES: src/plain.ts',
        ':END:',
        '',
      ].join('\n')
    );

    expect(waveIds(waves)).toEqual([['l-db-a'], ['l-db-b', 'l-plain']]);
    expect(waves[1].tasks[0].resources).toEqual(['test-db', 'shared-lock']);
    expect(waves[1].tasks[1].resources).toBeUndefined();
  });

  it('gives every candidate without a provable write scope its own wave', () => {
    const { waves } = groupFor(
      [
        ...header,
        '* TODO Bare One',
        ':PROPERTIES:',
        ':ID: l-bare-one',
        ':END:',
        '* TODO Scoped',
        ':PROPERTIES:',
        ':ID: l-scoped',
        ':FILES: src/scoped.ts',
        ':END:',
        '* TODO Bare Two',
        ':PROPERTIES:',
        ':ID: l-bare-two',
        ':END:',
        '* TODO Resource Only',
        ':PROPERTIES:',
        ':ID: l-resource-only',
        ':RESOURCES: test-db',
        ':END:',
        '',
      ].join('\n')
    );

    expect(waveIds(waves)).toEqual([['l-bare-one'], ['l-scoped'], ['l-bare-two'], ['l-resource-only']]);
  });

  it('ignores picomatch exclusions when they do not claim the other task file', () => {
    const { waves } = groupFor(
      [
        ...header,
        '* TODO Primary',
        ':PROPERTIES:',
        ':ID: l-primary',
        ':FILES: src/a.ts, !src/b.ts',
        ':END:',
        '* TODO Secondary',
        ':PROPERTIES:',
        ':ID: l-secondary',
        ':FILES: src/b.ts',
        ':END:',
        '',
      ].join('\n')
    );

    expect(waveIds(waves)).toEqual([['l-primary', 'l-secondary']]);
  });

  it('folds case per platform and treats an unusable pattern as unprovable instead of repairing it', () => {
    const content = [
      ...header,
      '* TODO Upper',
      ':PROPERTIES:',
      ':ID: l-upper',
      ':FILES: src/Alpha.ts',
      ':END:',
      '* TODO Lower',
      ':PROPERTIES:',
      ':ID: l-lower',
      ':FILES: src/alpha.ts',
      ':END:',
      '* TODO Globbed',
      ':PROPERTIES:',
      ':ID: l-glob',
      ':FILES: src/*.ts',
      ':END:',
      '',
    ].join('\n');

    expect(waveIds(groupFor(content, { platform: 'darwin' }).waves)).toEqual([
      ['l-upper'],
      ['l-lower'],
      ['l-glob'],
    ]);
    expect(waveIds(groupFor(content, { platform: 'linux' }).waves)).toEqual([
      ['l-upper', 'l-lower'],
      ['l-glob'],
    ]);
  });

  it('orders startable and resumable candidates by document position and repeats the same grouping for the same snapshot', () => {
    const content = [
      ...header,
      '* DOING Earlier Resume',
      ':PROPERTIES:',
      ':ID: l-resume',
      ':FILES: src/resume.ts',
      ':END:',
      '* TODO Later Start',
      ':PROPERTIES:',
      ':ID: l-start',
      ':FILES: src/start.ts',
      ':END:',
      '',
    ].join('\n');

    const first = groupFor(content);
    const second = groupFor(content);
    expect(first.runnable.startable.map((item) => item.orgId)).toEqual(['l-start']);
    expect(first.runnable.resumable.map((item) => item.orgId)).toEqual(['l-resume']);
    expect(waveIds(first.waves)).toEqual([['l-resume', 'l-start']]);
    expect(first.waves[0].tasks[0]).toMatchObject({ orgId: 'l-resume', position: '1', state: 'DOING' });
    expect(second.waves).toEqual(first.waves);
    expect(JSON.stringify(second.waves)).toBe(JSON.stringify(first.waves));
  });

  it('returns no waves when the snapshot has no startable or resumable candidates', () => {
    const { runnable, waves } = groupFor(
      [
        ...header,
        '* DONE Complete Without Evidence',
        ':PROPERTIES:',
        ':ID: l-complete',
        ':END:',
        '',
      ].join('\n')
    );

    expect(runnable.startable).toEqual([]);
    expect(runnable.resumable).toEqual([]);
    expect(runnable.state).toBe('blocked');
    expect(waves).toEqual([]);
  });

  it('writes no repo graph files and changes neither cache nor task state while grouping', async () => {
    const tempRoot = realpathSync.native(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-waves-')));
    const changeDir = path.join(tempRoot, 'change');
    const cacheDir = path.join(tempRoot, 'cache');
    await fs.mkdir(changeDir, { recursive: true });
    const previousCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheDir;
    try {
      const sourcePath = path.join(changeDir, 'tasks.org');
      await fs.writeFile(
        sourcePath,
        [
          ...header,
          '* TODO Alpha',
          ':PROPERTIES:',
          ':ID: l-alpha',
          ':FILES: src/alpha.ts',
          ':END:',
          '* TODO Beta',
          ':PROPERTIES:',
          ':ID: l-beta',
          ':FILES: src/alpha.ts',
          ':END:',
          '',
        ].join('\n'),
        'utf-8'
      );

      const loaded = await loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
      if (loaded.missing) throw new Error('expected a loaded graph');
      expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);
      const graphPath = loaded.graphPath;
      const tasksBefore = await fs.readFile(sourcePath);
      const graphBefore = await fs.readFile(graphPath);

      const runnable = selectRunnableOrgTasks(loaded.graph);
      const waves = groupOrgTaskWaves(runnable);

      expect(waveIds(waves)).toEqual([['l-alpha'], ['l-beta']]);
      expect(Buffer.compare(await fs.readFile(sourcePath), tasksBefore)).toBe(0);
      expect(Buffer.compare(await fs.readFile(graphPath), graphBefore)).toBe(0);
      expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);
      expect(selectRunnableOrgTasks(loaded.graph)).toEqual(runnable);
    } finally {
      if (previousCacheDir === undefined) {
        delete process.env.TSPEC_CACHE_DIR;
      } else {
        process.env.TSPEC_CACHE_DIR = previousCacheDir;
      }
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('org-task-graph Mermaid export', () => {
  function mermaidFixture(): string {
    return [
      '#+TITLE: Mermaid Export',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Platform Root',
      ':PROPERTIES:',
      ':ID: p-root',
      ':END:',
      'Top-level summary that must not leak into the diagram',
      '** DONE Direct "Leaf" <tag> & #1',
      ':PROPERTIES:',
      ':ID: l-direct',
      ':END:',
      '*** Criteria',
      '- Direct check',
      ...makePassLines('***', '- Direct check'),
      '*** Notes',
      '%%{init: {"theme":"dark"}}%%',
      '--> leaked evidence arrow',
      '** TODO Nested "Domain" <tag>',
      ':PROPERTIES:',
      ':ID: p-mid',
      ':END:',
      '*** TODO Deep Leaf',
      ':PROPERTIES:',
      ':ID: l-deep',
      ':END:',
      '* TODO Consumer Parent',
      ':PROPERTIES:',
      ':ID: p-consumer',
      ':DEPENDS_ON: p-root, l-deep',
      ':END:',
      '** TODO Consumer Leaf',
      ':PROPERTIES:',
      ':ID: l-consumer',
      ':DEPENDS_ON: l-deep',
      ':END:',
    ].join('\n');
  }

  function subgraphIdFor(source: string, stableId: string): string | undefined {
    return new RegExp(`^\\s*subgraph (\\w+)\\["[^"]*id:${stableId}`, 'mu').exec(source)?.[1];
  }

  function summaryIdFor(source: string, stableId: string): string | undefined {
    return new RegExp(
      `^\\s*(\\w+)\\["[^"]*id:${stableId}[^"]*hidden task`,
      'mu'
    ).exec(source)?.[1];
  }

  function nodeIdFor(source: string, position: string): string | undefined {
    return new RegExp(`^\\s*(\\w+)\\["${position.replace(/\./gu, '\\.')} · `, 'mu').exec(source)?.[1];
  }

  it('renders every task and subtask as a node with parent-child edges and separate dependency arrows', async () => {
    const graph = buildOrgTaskGraphFromContent(mermaidFixture(), 'tasks.org');
    const rendered = renderOrgTaskGraphMermaid(graph);
    const source = rendered.source;

    expect(source.startsWith('%% OpenSpec Org task tree and dependency graph.')).toBe(true);
    expect(source).toContain('\nflowchart TD\n');
    expect(rendered.depth).toBeNull();
    expect(rendered.visibleTaskIds).toEqual([
      'p-root',
      'l-direct',
      'p-mid',
      'l-deep',
      'p-consumer',
      'l-consumer',
    ]);
    expect(rendered.hiddenTaskCount).toBe(0);
    expect(rendered.omittedDependencyCount).toBe(0);

    const rootNode = nodeIdFor(source, '1');
    const directNode = nodeIdFor(source, '1.1');
    const midNode = nodeIdFor(source, '1.2');
    const deepNode = nodeIdFor(source, '1.2.1');
    const consumerNode = nodeIdFor(source, '2');
    const consumerLeafNode = nodeIdFor(source, '2.1');
    expect(rootNode).toBeDefined();
    expect(directNode).toBeDefined();
    expect(midNode).toBeDefined();
    expect(deepNode).toBeDefined();
    expect(consumerNode).toBeDefined();
    expect(consumerLeafNode).toBeDefined();
    expect(new Set([rootNode, directNode, midNode, deepNode, consumerNode, consumerLeafNode]).size).toBe(6);

    // Parent tasks are nodes too and carry the stable ID and derived subtree progress.
    expect(source).toContain('id:p-root · 1/2 leaves closed');
    expect(source).toContain('id:p-mid · 0/1 leaves closed');
    expect(source).not.toContain('subgraph frame_');
    expect(source).not.toMatch(/^  subgraph (?!legend\[)/mu);

    // Parent-child ownership is drawn as --> edges between task nodes.
    const treeArrows = source.split('\n').filter((line) => /^\s+\w+ --> \w+$/u.test(line));
    expect(treeArrows).toHaveLength(4);
    expect(treeArrows).toEqual(expect.arrayContaining([
      `  ${rootNode} --> ${directNode}`,
      `  ${rootNode} --> ${midNode}`,
      `  ${midNode} --> ${deepNode}`,
      `  ${consumerNode} --> ${consumerLeafNode}`,
    ]));

    // Only the explicit DEPENDS_ON edges become ==> arrows from prerequisite to dependent.
    const dependencyArrows = source.split('\n').filter((line) => /^\s+\w+ ==> \w+$/u.test(line));
    expect(dependencyArrows).toHaveLength(3);
    expect(dependencyArrows).toEqual(expect.arrayContaining([
      `  ${rootNode} ==> ${consumerNode}`,
      `  ${deepNode} ==> ${consumerNode}`,
      `  ${deepNode} ==> ${consumerLeafNode}`,
    ]));
    expect(source).not.toContain('--> id:p-root');
    expect(source).not.toContain('==> id:p-root');
    // Nodes carry their dependency wave and the legend lists wave membership.
    expect(source).toContain('· W0');
    expect(source).toContain('· W1');
    expect(source).toContain('legend_waves["Waves: 0: 1.1, 1.2.1; 1: 2.1"]');
    expect(source).toContain('legend_diagnostics["Diagnostics: none"]');
  });

  it('keeps collapsed parent nodes at --depth, counts hidden tasks and omitted edges, and restores the original edges when expanded', async () => {
    const graph = buildOrgTaskGraphFromContent(mermaidFixture(), 'tasks.org');

    const collapsed = renderOrgTaskGraphMermaid(graph, { depth: 1 });
    expect(collapsed.hiddenTaskCount).toBe(4);
    expect(collapsed.omittedDependencyCount).toBe(2);
    const rootSummary = summaryIdFor(collapsed.source, 'p-root');
    const consumerSummary = summaryIdFor(collapsed.source, 'p-consumer');
    expect(rootSummary).toBeDefined();
    expect(consumerSummary).toBeDefined();
    expect(collapsed.source).toContain('3 hidden tasks');
    expect(collapsed.source).toContain('1 hidden task');
    expect(collapsed.source).not.toContain('subgraph frame_');
    expect(collapsed.source.split('\n').filter((line) => /^\s+\w+ --> \w+$/u.test(line))).toEqual([]);
    // The direct parent-to-parent dependency keeps its boundary endpoints.
    expect(collapsed.source).toContain(`  ${rootSummary} ==> ${consumerSummary}`);
    // Arrows to hidden descendants are dropped, not reattached to the parent nodes.
    expect(collapsed.source).not.toContain('--> node_');
    expect(collapsed.source).toContain(
      'hidden tasks: 4 · omitted dependencies: 2 · unresolved dependencies: 0 · tree edges: 0 · diagnostics: 0'
    );

    const midDepth = renderOrgTaskGraphMermaid(graph, { depth: 2 });
    expect(midDepth.hiddenTaskCount).toBe(1);
    expect(midDepth.omittedDependencyCount).toBe(2);
    expect(summaryIdFor(midDepth.source, 'p-mid')).toBeDefined();
    expect(nodeIdFor(midDepth.source, '1')).toBeDefined();
    expect(midDepth.source).toContain('hidden tasks: 1 · omitted dependencies: 2');

    const expanded = renderOrgTaskGraphMermaid(graph, { depth: 3 });
    expect(expanded.hiddenTaskCount).toBe(0);
    expect(expanded.omittedDependencyCount).toBe(0);
    expect(expanded.visibleTaskIds).toHaveLength(graph.nodes.length);
    expect(nodeIdFor(expanded.source, '1.2')).toBeDefined();
    const expandedDeep = nodeIdFor(expanded.source, '1.2.1');
    expect(expandedDeep).toBeDefined();
    expect(expanded.source).toContain(`  ${expandedDeep} ==> `);
  });

  it('escapes titles and never inserts evidence bodies into the diagram', async () => {
    const graph = buildOrgTaskGraphFromContent(mermaidFixture(), 'tasks.org');
    const rendered = renderOrgTaskGraphMermaid(graph);

    expect(rendered.source).toContain('Direct #quot;Leaf#quot; &lt;tag&gt; &amp; #35;1');
    expect(rendered.source).toContain('Nested #quot;Domain#quot; &lt;tag&gt;');
    expect(rendered.source).not.toContain('<tag>');
    expect(rendered.source).not.toContain('init:');
    expect(rendered.source).not.toContain('leaked evidence arrow');
    expect(rendered.source).not.toContain('All checks passed');
  });

  it('accepts only positive integer depths and adds no rendering dependency', async () => {
    expect(parseOrgTaskGraphMermaidDepth('1')).toBe(1);
    expect(parseOrgTaskGraphMermaidDepth(' 12 ')).toBe(12);
    for (const invalid of ['0', '-1', '1.5', 'abc', '']) {
      expect(() => parseOrgTaskGraphMermaidDepth(invalid)).toThrow(/positive integer/u);
    }
    const graph = buildOrgTaskGraphFromContent(mermaidFixture(), 'tasks.org');
    expect(() => renderOrgTaskGraphMermaid(graph, { depth: 0 })).toThrow(/positive integer/u);
    expect(() => renderOrgTaskGraphMermaid(graph, { depth: 1.5 })).toThrow(/positive integer/u);

    const packageJson = JSON.parse(
      await fs.readFile(path.join(__dirname, '..', '..', 'package.json'), 'utf8')
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const dependencyNames = [
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.devDependencies ?? {}),
    ];
    expect(dependencyNames.filter((name) => /mermaid|puppeteer|playwright|viz/iu.test(name))).toEqual([]);
  });

  it('orders runnable startable/resumable and packs waves by priority while keeping blocked in document order', () => {
    const source = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO Low leaf',
      ':PROPERTIES:',
      ':ID: low-leaf',
      ':FILES: src/a.ts',
      ':PRIORITY: low',
      ':END:',
      '* DOING Plain doing',
      ':PROPERTIES:',
      ':ID: plain-doing',
      ':FILES: src/b.ts',
      ':END:',
      '* TODO High conflict',
      ':PROPERTIES:',
      ':ID: high-conflict',
      ':FILES: src/a.ts',
      ':PRIORITY: high',
      ':END:',
      '* TODO High blocked',
      ':PROPERTIES:',
      ':ID: high-blocked',
      ':DEPENDS_ON: id:low-leaf',
      ':PRIORITY: high',
      ':END:',
      '* TODO Plain blocked',
      ':PROPERTIES:',
      ':ID: plain-blocked',
      ':DEPENDS_ON: id:low-leaf',
      ':END:',
      '* DOING High doing',
      ':PROPERTIES:',
      ':ID: high-doing',
      ':FILES: src/c.ts',
      ':PRIORITY: high',
      ':END:',
      '',
    ].join('\n');
    const graph = buildOrgTaskGraphFromContent(source, 'tasks.org');
    const runnable = selectRunnableOrgTasks(graph);

    expect(runnable.startable.map((item) => ({ id: item.orgId, priority: item.priority }))).toEqual([
      { id: 'high-conflict', priority: 'high' },
      { id: 'low-leaf', priority: 'low' },
    ]);
    expect(runnable.resumable.map((item) => ({ id: item.orgId, priority: item.priority }))).toEqual([
      { id: 'high-doing', priority: 'high' },
      { id: 'plain-doing', priority: undefined },
    ]);
    expect(runnable.blocked.map((item) => item.orgId)).toEqual(['high-blocked', 'plain-blocked']);

    const waves = groupOrgTaskWaves(runnable);
    expect(waves.map((wave) => wave.tasks.map((task) => task.orgId))).toEqual([
      ['high-conflict', 'high-doing', 'plain-doing'],
      ['low-leaf'],
    ]);
  });

  it('keeps VERIFY distinct from DOING and DONE in both the graph snapshot and Mermaid output', () => {
    const graph = buildOrgTaskGraphFromContent([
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
      '** VERIFY Pending acceptance leaf',
      ':PROPERTIES:',
      ':ID: leaf-verify',
      ':DRIVER: worker-a',
      ':END:',
      '** DONE Delivered leaf',
      ':PROPERTIES:',
      ':ID: leaf-done',
      ':END:',
    ].join('\n'), 'tasks.org');

    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    expect(byId.get('parent-verify')?.materializedState).toBe('DOING');
    expect(byId.get('leaf-doing')?.materializedState).toBe('DOING');
    expect(byId.get('leaf-verify')?.materializedState).toBe('VERIFY');
    expect(byId.get('leaf-verify')?.delivery.closed).toBe(false);
    expect(byId.get('leaf-done')?.materializedState).toBe('DONE');

    const mermaid = renderOrgTaskGraphMermaid(graph).source;
    expect(mermaid).toContain('legend_verify["VERIFY · awaiting acceptance"]:::stateVerify');
    expect(mermaid).toContain('classDef stateVerify fill:#dff1ff,stroke:#0969da,color:#04203a,stroke-dasharray: 4 2;');
    expect(mermaid).toMatch(/VERIFY · Pending acceptance leaf[^\n]*:::stateVerify/u);
    expect(mermaid).toMatch(/DOING · Working leaf[^\n]*:::stateDoing/u);
    expect(mermaid).toMatch(/DONE · Delivered leaf[^\n]*:::stateDone/u);
  });
});
