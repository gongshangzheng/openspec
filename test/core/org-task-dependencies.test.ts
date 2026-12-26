import { describe, expect, it } from 'vitest';
import {
  buildOrgTaskGraphFromContent,
  projectOrgTaskDependencyIndex,
} from '../../src/core/org-task-graph.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import {
  buildPersistedOrgTaskGraph,
  computeOrgTaskSourceSha256,
  validatePersistedOrgTaskGraph,
} from '../../src/core/org-task-graph-store.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { indexOrgTasks } from '../../src/core/org-task-identity.js';

const MODEL = '#+TSPEC_TASK_MODEL: workflow-v1';

describe('Org task tags, stable selectors, and dependency projection', () => {
  it('parses explicit headline tags and HANDLE properties without inheriting tags', () => {
    const content = [
      MODEL,
      '* TODO Parent :gpu:shared:',
      ':PROPERTIES:',
      ':ID: p-root',
      ':HANDLE: gpu-parent',
      ':END:',
      '** TODO Child',
      ':PROPERTIES:',
      ':ID: l-child',
      ':END:',
    ].join('\n');
    const doc = parseOrgTasksDocument(content, 'tasks.org');

    expect(doc.tasks[0].task.title).toBe('Parent');
    expect(doc.tasks[0].task.tags).toEqual(['gpu', 'shared']);
    expect(doc.tasks[0].task.handle).toBe('gpu-parent');
    expect(doc.tasks[1].task.tags).toEqual([]);
    expect(doc.tasks[1].task.handle).toBeUndefined();
  });

  it('rejects duplicate and invalid HANDLE properties', () => {
    const duplicate = [
      MODEL,
      '* TODO First',
      ':PROPERTIES:',
      ':ID: first',
      ':HANDLE: same',
      ':END:',
      '* TODO Second',
      ':PROPERTIES:',
      ':ID: second',
      ':HANDLE: same',
      ':END:',
    ].join('\n');
    expect(() => parseOrgTasksDocument(duplicate, 'tasks.org')).toThrow(
      'tasks.org:7: duplicate :HANDLE: same in task second (first assigned to task first)'
    );

    const invalid = [
      MODEL,
      '* TODO First',
      ':PROPERTIES:',
      ':ID: first',
      ':HANDLE: bad slug',
      ':END:',
    ].join('\n');
    expect(() => parseOrgTasksDocument(invalid, 'tasks.org')).toThrow(
      "tasks.org:2: invalid :HANDLE: value 'bad slug' in task first: expected a slug"
    );
  });

  it('resolves task and id selectors to one persistent target and preserves declaration sources', () => {
    const content = [
      MODEL,
      '* TODO Target',
      ':PROPERTIES:',
      ':ID: target-id',
      ':HANDLE: target-handle',
      ':END:',
      '* TODO Task Selector',
      ':PROPERTIES:',
      ':ID: task-ref',
      ':DEPENDS_ON: task:target-handle',
      ':END:',
      '* TODO Identity Selector',
      ':PROPERTIES:',
      ':ID: identity-ref',
      ':DEPENDS_ON: id:target-id',
      ':END:',
      '* TODO Missing Selector',
      ':PROPERTIES:',
      ':ID: missing-ref',
      ':DEPENDS_ON: task:absent, tag:empty',
      ':END:',
    ].join('\n');
    const doc = parseOrgTasksDocument(content, 'tasks.org');
    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    const index = indexOrgTasks(doc.tasks.map(({ task }) => task));

    expect(index.resolveSelector('task:target-handle')).toMatchObject({ status: 'found' });
    expect(index.resolveSelector('id:target-id')).toMatchObject({ status: 'found' });
    expect(graph.dependencyDeclarations).toEqual([
      { sourceTaskId: 'task-ref', declaration: 'task:target-handle', type: 'direct', targetId: 'target-id', memberIds: ['target-id'] },
      { sourceTaskId: 'identity-ref', declaration: 'id:target-id', type: 'direct', targetId: 'target-id', memberIds: ['target-id'] },
      { sourceTaskId: 'missing-ref', declaration: 'task:absent', type: 'direct', memberIds: [] },
      { sourceTaskId: 'missing-ref', declaration: 'tag:empty', type: 'tag', tagSlug: 'empty', memberIds: [] },
    ]);
    expect(graph.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromTaskId: 'task-ref', toTaskId: 'target-id', declaration: 'task:target-handle' }),
      expect.objectContaining({ fromTaskId: 'identity-ref', toTaskId: 'target-id', declaration: 'id:target-id' }),
    ]));
  });

  it('reports empty tags without inventing an unknown task and keeps reverse source kinds separate', () => {
    const content = [
      MODEL,
      '* TODO Empty Consumer',
      ':PROPERTIES:',
      ':ID: consumer',
      ':DEPENDS_ON: tag:nobody',
      ':END:',
      '* TODO Tagged Target :gpu:',
      ':PROPERTIES:',
      ':ID: target',
      ':END:',
      '* TODO Tag Consumer',
      ':PROPERTIES:',
      ':ID: tag-consumer',
      ':DEPENDS_ON: tag:gpu',
      ':END:',
      '* TODO Direct Consumer',
      ':PROPERTIES:',
      ':ID: direct-consumer',
      ':DEPENDS_ON: target',
      ':END:',
    ].join('\n');
    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    const consumer = graph.nodes.find((node) => node.id === 'consumer')!;
    expect(consumer.entry.ready).toBe(false);
    expect(consumer.entry.blockedBy).toEqual([
      { dependencyId: 'tag:nobody', sourceTaskId: 'consumer', inherited: false, reason: 'empty_tag' },
    ]);
    expect(consumer.entry.effectiveDependencies).toEqual(['tag:nobody']);

    const index = projectOrgTaskDependencyIndex(graph);
    const reverse = new Map(index.reverse.map((entry) => [entry.targetId, entry]));
    expect(reverse.get('target')?.direct.map((entry) => entry.sourceTaskId)).toEqual(['direct-consumer']);
    expect(reverse.get('target')?.viaTags.map((entry) => entry.sourceTaskId)).toEqual(['tag-consumer']);
    expect(reverse.get('target')?.viaTags[0].declaration).toBe('tag:gpu');
    expect(index.forward.find((entry) => entry.declaration === 'tag:nobody')).toMatchObject({
      visibleMemberIds: [],
      hasHiddenMembers: false,
      satisfied: false,
    });
  });

  it('hides invisible members and quantities without letting visible closure satisfy the group', () => {
    const criteria = '- Visible member passed';
    const content = [
      MODEL,
      '* DOING Hidden Member :gpu:',
      ':PROPERTIES:',
      ':ID: hidden',
      ':END:',
      '* DONE Visible Member :gpu:',
      ':PROPERTIES:',
      ':ID: visible',
      ':END:',
      '** Criteria',
      '- Done',
      '** Evidences',
      `*** [PASS] 2026-12-03T00:00:00.000Z Verified ${criteria}`,
      ':PROPERTIES:',
      ':ID: 99999999-9999-4999-8999-999900000001',
      ':SLUG: rec-visible',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${computeCriteriaSha256(criteria)}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Verified',
      '* TODO Consumer',
      ':PROPERTIES:',
      ':ID: consumer',
      ':DEPENDS_ON: tag:gpu',
      ':END:',
    ].join('\n');
    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    const index = projectOrgTaskDependencyIndex(graph, new Set(['visible', 'consumer']));
    const declaration = index.forward.find((entry) => entry.sourceTaskId === 'consumer')!;

    expect(declaration.visibleMemberIds).toEqual(['visible']);
    expect(declaration.memberIds).toEqual(['hidden', 'visible']);
    expect(declaration.hasHiddenMembers).toBe(true);
    expect(declaration.satisfied).toBe(false);
    expect(index.reverse.some((entry) => entry.targetId === 'hidden')).toBe(false);
  });

  it('rejects direct, tag, parent-child, and combined cycles in the complete candidate graph', () => {
    const content = [
      MODEL,
      '* TODO Tag Self :loop:',
      ':PROPERTIES:',
      ':ID: tag-self',
      ':DEPENDS_ON: tag:loop',
      ':END:',
      '* TODO Direct Self',
      ':PROPERTIES:',
      ':ID: direct-self',
      ':DEPENDS_ON: id:direct-self',
      ':END:',
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':DEPENDS_ON: child',
      ':END:',
      '** TODO Child',
      ':PROPERTIES:',
      ':ID: child',
      ':END:',
      '* TODO Combined Direct :shared:',
      ':PROPERTIES:',
      ':ID: combined-direct',
      ':DEPENDS_ON: combined-tag',
      ':END:',
      '* TODO Combined Tag',
      ':PROPERTIES:',
      ':ID: combined-tag',
      ':DEPENDS_ON: tag:shared',
      ':END:',
    ].join('\n');
    const graph = buildOrgTaskGraphFromContent(content, 'tasks.org');
    expect(graph.diagnostics.filter((diagnostic) => diagnostic.code === 'dependency_cycle')).toHaveLength(4);
    expect(graph.cycleEdges).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromTaskId: 'tag-self', kind: 'tag_depends_on', toTaskId: 'tag-self' }),
      expect.objectContaining({ fromTaskId: 'combined-tag', kind: 'tag_depends_on', toTaskId: 'combined-direct' }),
      expect.objectContaining({ fromTaskId: 'child', kind: 'inherited_entry', toTaskId: 'parent' }),
    ]));
    for (const taskId of ['tag-self', 'direct-self', 'parent', 'child', 'combined-direct', 'combined-tag']) {
      expect(graph.nodes.find((node) => node.id === taskId)?.entry.ready).toBe(false);
    }

    const doc = parseOrgTasksDocument(content, 'tasks.org');
    const persisted = buildPersistedOrgTaskGraph(doc, {
      sourcePath: 'tasks.org',
      sourceSha256: computeOrgTaskSourceSha256(Buffer.from(content, 'utf8')),
    });
    expect(validatePersistedOrgTaskGraph(JSON.stringify(persisted), {
      sourcePath: 'tasks.org',
      sourceSha256: persisted.sourceSha256,
    })).toEqual({ valid: true, graph: persisted });
  });
});
