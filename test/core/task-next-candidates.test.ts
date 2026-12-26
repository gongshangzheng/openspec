import { describe, expect, it } from 'vitest';
import { selectTaskNextCandidates } from '../../src/commands/task-next-candidates.js';
import { OrgTaskPriorityError } from '../../src/core/parsers/org-task-priority.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

const content = [
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '* TODO Parent', ':PROPERTIES:', ':ID: parent', ':HANDLE: parent', ':END:',
  '** TODO Ready', ':PROPERTIES:', ':ID: ready', ':HANDLE: shared', ':END:',
  '** TODO Blocked', ':PROPERTIES:', ':ID: blocked', ':HANDLE: blocked', ':DEPENDS_ON: id:ready', ':END:',
  '* DOING Running', ':PROPERTIES:', ':ID: running', ':HANDLE: running', ':END:',
  '* DONE Completed', ':PROPERTIES:', ':ID: done', ':HANDLE: done', ':END:',
].join('\n');

describe('read-only task candidates', () => {
  it('projects only newly startable leaves with their existing handles', () => {
    const doc = parseOrgTasksDocument(content, 'tasks.org');
    expect(selectTaskNextCandidates(doc, new Set(['ready']))).toEqual([{ task: 'shared', title: 'Ready' }]);
    expect(selectTaskNextCandidates(doc, new Set(['ready']))).toEqual([{ task: 'shared', title: 'Ready' }]);
    expect(selectTaskNextCandidates(doc, new Set())).toEqual([]);
  });

  it('does not expose hidden prerequisites or treat them as satisfied', () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '* TODO Hidden', ':PROPERTIES:', ':ID: hidden', ':END:',
      '* TODO Visible', ':PROPERTIES:', ':ID: visible', ':HANDLE: visible', ':DEPENDS_ON: id:hidden', ':END:',
    ].join('\n');
    expect(selectTaskNextCandidates(parseOrgTasksDocument(source, 'tasks.org'), new Set(['visible']))).toEqual([]);
  });

  it('reports missing handles without deriving one', () => {
    const doc = parseOrgTasksDocument(content.replace(':HANDLE: shared\n', ''), 'tasks.org');
    expect(() => selectTaskNextCandidates(doc, new Set(['ready']))).toThrow(/ready.*HANDLE.*migra/i);
  });

  it('ranks candidates by priority with deterministic position tie-breaking', () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '* TODO Low first', ':PROPERTIES:', ':ID: low-first', ':HANDLE: low-first', ':PRIORITY: low', ':END:',
      '* TODO Plain second', ':PROPERTIES:', ':ID: plain-second', ':HANDLE: plain-second', ':END:',
      '* TODO Normal third', ':PROPERTIES:', ':ID: normal-third', ':HANDLE: normal-third', ':PRIORITY: normal', ':END:',
      '* TODO High fourth', ':PROPERTIES:', ':ID: high-fourth', ':HANDLE: high-fourth', ':PRIORITY: high', ':END:',
      '* TODO High fifth', ':PROPERTIES:', ':ID: high-fifth', ':HANDLE: high-fifth', ':PRIORITY: high', ':END:',
    ].join('\n');
    const doc = parseOrgTasksDocument(source, 'tasks.org');
    const visible = new Set(['low-first', 'plain-second', 'normal-third', 'high-fourth', 'high-fifth']);
    expect(selectTaskNextCandidates(doc, visible)).toEqual([
      { task: 'high-fourth', title: 'High fourth', priority: 'high' },
      { task: 'high-fifth', title: 'High fifth', priority: 'high' },
      { task: 'plain-second', title: 'Plain second' },
      { task: 'normal-third', title: 'Normal third', priority: 'normal' },
      { task: 'low-first', title: 'Low first', priority: 'low' },
    ]);
    expect(selectTaskNextCandidates(doc, visible)[2]).not.toHaveProperty('priority');
  });

  it('uses numeric position order before orgId when priorities match', () => {
    const children = Array.from({ length: 10 }, (_, index) => {
      const n = index + 1;
      const priority = n === 10 || n === 2 ? [':PRIORITY: high'] : [];
      return [
        `** TODO Leaf ${n}`,
        ':PROPERTIES:',
        `:ID: leaf-${n}`,
        `:HANDLE: leaf-${n}`,
        ...priority,
        ':END:',
      ].join('\n');
    });
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '* TODO Parent', ':PROPERTIES:', ':ID: parent', ':HANDLE: parent', ':END:',
      ...children,
    ].join('\n');
    const doc = parseOrgTasksDocument(source, 'tasks.org');
    const candidates = selectTaskNextCandidates(doc, new Set(['leaf-2', 'leaf-10', 'leaf-1']));
    expect(candidates).toEqual([
      { task: 'leaf-2', title: 'Leaf 2', priority: 'high' },
      { task: 'leaf-10', title: 'Leaf 10', priority: 'high' },
      { task: 'leaf-1', title: 'Leaf 1' },
    ]);
  });

  it('rejects out-of-vocabulary leaf priority before returning candidates', () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '* TODO Valid ready', ':PROPERTIES:', ':ID: valid-ready', ':HANDLE: valid-ready', ':PRIORITY: high', ':END:',
      '* TODO Invalid hidden', ':PROPERTIES:', ':ID: invalid-hidden', ':HANDLE: invalid-hidden', ':PRIORITY: urgent', ':END:',
    ].join('\n');
    const doc = parseOrgTasksDocument(source, 'tasks.org');
    expect(() => selectTaskNextCandidates(doc, new Set(['valid-ready']))).toThrow(OrgTaskPriorityError);
    expect(() => selectTaskNextCandidates(doc, new Set(['valid-ready']))).toThrow(
      /invalid-hidden.*tasks\.org:12.*expected one of: high, normal, low/
    );
  });
});
