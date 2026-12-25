import { describe, expect, it } from 'vitest';
import { selectTaskNextCandidates } from '../../src/commands/task-next-candidates.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

const content = [
  '#+TSPEC_TASK_MODEL: leaf-v1',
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
      '#+TSPEC_TASK_MODEL: leaf-v1',
      '* TODO Hidden', ':PROPERTIES:', ':ID: hidden', ':END:',
      '* TODO Visible', ':PROPERTIES:', ':ID: visible', ':HANDLE: visible', ':DEPENDS_ON: id:hidden', ':END:',
    ].join('\n');
    expect(selectTaskNextCandidates(parseOrgTasksDocument(source, 'tasks.org'), new Set(['visible']))).toEqual([]);
  });

  it('reports missing handles without deriving one', () => {
    const doc = parseOrgTasksDocument(content.replace(':HANDLE: shared\n', ''), 'tasks.org');
    expect(() => selectTaskNextCandidates(doc, new Set(['ready']))).toThrow(/ready.*HANDLE.*migra/i);
  });
});
