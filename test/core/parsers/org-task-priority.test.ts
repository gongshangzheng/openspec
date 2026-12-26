import { describe, expect, it } from 'vitest';
import {
  ORG_TASK_DEFAULT_PRIORITY,
  ORG_TASK_PRIORITIES,
  ORG_TASK_PRIORITY_RANKS,
  OrgTaskPriorityError,
  assertDispatchPriorities,
  collectOrgTaskPriorityIssues,
  compareOrgTaskPriorityOrder,
  getOrgTaskPriorityPropertyError,
  getOrgTaskPriorityRank,
  isOrgTaskPriority,
} from '../../../src/core/parsers/org-task-priority.js';
import {
  OrgTaskParseError,
  parseOrgTasksDocument,
  readOrgTasks,
} from '../../../src/core/parsers/org-tasks.js';

const MODEL_HEADER = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
].join('\n');

function leafWithProperties(id: string, extraLines: string[]): string {
  return [
    MODEL_HEADER,
    `* TODO Task ${id}`,
    ':PROPERTIES:',
    `:ID: ${id}`,
    ...extraLines,
    ':END:',
  ].join('\n');
}

describe('org-task-priority vocabulary and rank', () => {
  it('defines the closed vocabulary high, normal, low with ordered ranks', () => {
    expect(ORG_TASK_PRIORITIES).toEqual(['high', 'normal', 'low']);
    expect(ORG_TASK_DEFAULT_PRIORITY).toBe('normal');
    expect(ORG_TASK_PRIORITY_RANKS).toEqual({ high: 0, normal: 1, low: 2 });

    expect(isOrgTaskPriority('high')).toBe(true);
    expect(isOrgTaskPriority('normal')).toBe(true);
    expect(isOrgTaskPriority('low')).toBe(true);

    expect(getOrgTaskPriorityRank(undefined)).toBe(1);
    expect(getOrgTaskPriorityRank('high')).toBe(0);
    expect(getOrgTaskPriorityRank('normal')).toBe(1);
    expect(getOrgTaskPriorityRank('low')).toBe(2);
  });

  it('rejects numeric, uppercase, empty, and alias values', () => {
    for (const invalid of ['', 'urgent', 'HIGH', 'Normal', 'LOW', '1', '0', 'p0', 'med', 'high,low']) {
      expect(isOrgTaskPriority(invalid)).toBe(false);
      expect(() => getOrgTaskPriorityRank(invalid)).toThrow(
        `Invalid priority '${invalid}'; expected one of: high, normal, low`
      );
    }
  });

  it('validates raw property values for emptiness and line breaks', () => {
    expect(getOrgTaskPriorityPropertyError('high')).toBeUndefined();
    expect(getOrgTaskPriorityPropertyError('urgent')).toBeUndefined();
    expect(getOrgTaskPriorityPropertyError('')).toBe('must not be empty');
    expect(getOrgTaskPriorityPropertyError('high\nlow')).toBe(
      'must be a single-line value; line breaks are not allowed'
    );
    expect(getOrgTaskPriorityPropertyError('high\rlow')).toBe(
      'must be a single-line value; line breaks are not allowed'
    );
  });

  it('compares tasks by priority rank, numeric position segments, and orgId', () => {
    const items = [
      { orgId: 'z', position: '1.2', priority: 'low' },
      { orgId: 'b', position: '1.10', priority: 'high' },
      { orgId: 'a', position: '1.2', priority: 'high' },
      { orgId: 'm', position: '1.1' },
      { orgId: 'n', position: '1.1', priority: 'normal' },
    ];
    expect([...items].sort(compareOrgTaskPriorityOrder).map((item) => item.orgId)).toEqual([
      'a',
      'b',
      'm',
      'n',
      'z',
    ]);
    expect(() =>
      compareOrgTaskPriorityOrder(
        { orgId: 'a', position: '1', priority: 'urgent' },
        { orgId: 'b', position: '2', priority: 'high' }
      )
    ).toThrow("Invalid priority 'urgent'; expected one of: high, normal, low");
  });
});

describe('org-tasks :PRIORITY: parsing and structural errors', () => {
  it('parses valid priorities on leaf tasks and omits priority when undeclared', () => {
    const source = [
      MODEL_HEADER,
      '* TODO High leaf',
      ':PROPERTIES:',
      ':ID: high-leaf',
      ':PRIORITY: high',
      ':END:',
      '* TODO Normal leaf',
      ':PROPERTIES:',
      ':ID: normal-leaf',
      ':PRIORITY:  normal  ',
      ':END:',
      '* TODO Low leaf',
      ':PROPERTIES:',
      ':ID: low-leaf',
      ':priority: low',
      ':END:',
      '* TODO Plain leaf',
      ':PROPERTIES:',
      ':ID: plain-leaf',
      ':END:',
    ].join('\n');

    const [highLeaf, normalLeaf, lowLeaf, plainLeaf] = readOrgTasks(source, 'tasks.org');
    expect(highLeaf.priority).toBe('high');
    expect(normalLeaf.priority).toBe('normal');
    expect(lowLeaf.priority).toBe('low');
    expect(plainLeaf).not.toHaveProperty('priority');

    const doc = parseOrgTasksDocument(source, 'tasks.org');
    expect(collectOrgTaskPriorityIssues(doc)).toEqual([]);
    expect(() => assertDispatchPriorities(doc)).not.toThrow();
  });

  it('does not leak priority into array-based dispatch fields', () => {
    const source = leafWithProperties('leaf', [
      ':FILES: src/a.ts',
      ':RESOURCES: db',
      ':DRIVER: orca',
      ':ROLE: executor',
      ':EFFORT: M',
      ':PRIORITY: high',
    ]);

    const [task] = readOrgTasks(source, 'tasks.org');
    expect(task.priority).toBe('high');
    expect(task.files).toEqual(['src/a.ts']);
    expect(task.resources).toEqual(['db']);
    expect(task.driver).toBe('orca');
    expect(task.role).toBe('executor');
    expect(task.effort).toBe('M');
  });

  it('rejects parent task priority declarations with source path and line', () => {
    const source = [
      MODEL_HEADER,
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':PRIORITY: high',
      ':END:',
      '** TODO Child',
      ':PROPERTIES:',
      ':ID: child',
      ':END:',
    ].join('\n');

    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(OrgTaskParseError);
    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(
      "tasks.org:7: :PRIORITY: is only allowed on leaf tasks; task parent at '1' has child tasks"
    );
  });

  it('rejects duplicate priority declarations and reports both lines', () => {
    const source = leafWithProperties('leaf', [':PRIORITY: high', ':PRIORITY: low']);

    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(OrgTaskParseError);
    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(
      'tasks.org:8: duplicate :PRIORITY: declaration in task leaf (first defined at line 7)'
    );
  });

  it('rejects empty priority values with source line', () => {
    for (const raw of [':PRIORITY:', ':PRIORITY:   ']) {
      const source = leafWithProperties('leaf', [raw]);
      expect(() => readOrgTasks(source, 'tasks.org')).toThrow(OrgTaskParseError);
      expect(() => readOrgTasks(source, 'tasks.org')).toThrow(
        'tasks.org:7: invalid :PRIORITY: value in task leaf: must not be empty'
      );
    }
  });

  it('rejects multi-line continuation values instead of truncating', () => {
    const source = leafWithProperties('leaf', [':PRIORITY: high', '  continued']);

    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(OrgTaskParseError);
    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(
      'tasks.org:7: invalid :PRIORITY: value in task leaf: must be a single-line value; line breaks are not allowed'
    );
  });

  it('preserves out-of-vocabulary values on read and rejects them in validation and assertions', () => {
    const source = [
      MODEL_HEADER,
      '* TODO First invalid',
      ':PROPERTIES:',
      ':ID: invalid-1',
      ':PRIORITY: urgent',
      ':END:',
      '* TODO Valid leaf',
      ':PROPERTIES:',
      ':ID: valid-1',
      ':PRIORITY: low',
      ':END:',
      '* TODO Second invalid',
      ':PROPERTIES:',
      ':ID: invalid-2',
      ':PRIORITY: HIGH',
      ':END:',
      '* TODO Third invalid',
      ':PROPERTIES:',
      ':ID: invalid-3',
      ':PRIORITY: 1',
      ':END:',
      '* TODO Fourth invalid',
      ':PROPERTIES:',
      ':ID: invalid-4',
      ':PRIORITY: high,low',
      ':END:',
    ].join('\n');

    const doc = parseOrgTasksDocument(source, 'tasks.org');
    expect(doc.tasks.map((entry) => entry.task.priority)).toEqual([
      'urgent',
      'low',
      'HIGH',
      '1',
      'high,low',
    ]);

    const issues = collectOrgTaskPriorityIssues(doc);
    expect(issues).toEqual([
      {
        taskId: 'invalid-1',
        position: '1',
        line: 7,
        value: 'urgent',
        message:
          "Invalid :PRIORITY: value 'urgent' on task invalid-1 at '1' (tasks.org:7); expected one of: high, normal, low",
      },
      {
        taskId: 'invalid-2',
        position: '3',
        line: 17,
        value: 'HIGH',
        message:
          "Invalid :PRIORITY: value 'HIGH' on task invalid-2 at '3' (tasks.org:17); expected one of: high, normal, low",
      },
      {
        taskId: 'invalid-3',
        position: '4',
        line: 22,
        value: '1',
        message:
          "Invalid :PRIORITY: value '1' on task invalid-3 at '4' (tasks.org:22); expected one of: high, normal, low",
      },
      {
        taskId: 'invalid-4',
        position: '5',
        line: 27,
        value: 'high,low',
        message:
          "Invalid :PRIORITY: value 'high,low' on task invalid-4 at '5' (tasks.org:27); expected one of: high, normal, low",
      },
    ]);

    let caught: unknown;
    try {
      assertDispatchPriorities(doc);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OrgTaskPriorityError);
    const priorityError = caught as OrgTaskPriorityError;
    expect(priorityError.sourcePath).toBe('tasks.org');
    expect(priorityError.issues).toEqual(issues);
    expect(priorityError.message).toContain('tasks.org:7');
    expect(priorityError.message).toContain('invalid-1');
    expect(priorityError.message).toContain('expected one of: high, normal, low');
  });
});
