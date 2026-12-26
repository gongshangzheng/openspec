import { describe, expect, it } from 'vitest';
import {
  addOrgTaskCriterion,
  appendOrgTaskEvidence,
  editOrgTaskCriterion,
} from '../../../src/core/parsers/org-task-criterion-writer.js';
import { parseOrgTasksDocument } from '../../../src/core/parsers/org-tasks.js';

const HEADER = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
].join('\n');

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function parentWithNestedTask(): string {
  return [
    HEADER,
    '* TODO Parent',
    ':PROPERTIES:',
    ':ID: parent-1',
    ':END:',
    '** TODO Child',
    ':PROPERTIES:',
    ':ID: child-1',
    ':END:',
    'Child direct body.',
  ].join('\n');
}

function parsedTask(content: string, index = 1) {
  const doc = parseOrgTasksDocument(content, 'tasks.org');
  return { doc, task: doc.tasks[index].task };
}

describe('Org task Criterion and Evidence materials', () => {
  it('creates sibling containers and appends peer entries without changing the task graph', () => {
    const first = addOrgTaskCriterion({
      content: parentWithNestedTask(),
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Audio sync',
      body: 'The stream stays aligned.',
      verifier: 'script:release-check.py',
      input: { threshold: 0 },
    });
    const second = addOrgTaskCriterion({
      content: first.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Audio sync',
      body: 'The second criterion stays independent.',
      verifier: 'intelligence',
    });
    const evidence = appendOrgTaskEvidence({
      content: second.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Shared report',
      body: 'One task-level report can support multiple criteria.',
    });
    const { doc, task } = parsedTask(evidence.content);

    expect(doc.tasks).toHaveLength(2);
    expect(task.criteriaEntries.map((entry) => entry.slug)).toEqual(['audio-sync', 'audio-sync-2']);
    expect(task.evidenceEntries.map((entry) => entry.slug)).toEqual(['shared-report']);
    expect(task.criteriaEntries.every((entry) => ID_PATTERN.test(entry.id))).toBe(true);
    expect(task.criteriaEntries[0]?.input).toEqual({ threshold: 0 });
    expect(task.evidenceEntries[0]?.id).toMatch(ID_PATTERN);
    expect(evidence.content).toContain('*** Criteria');
    expect(evidence.content).toContain('*** Evidences');
    expect(evidence.content).not.toContain('Acceptance Criteria');
  });

  it('keeps nested task entries at their own depth and does not aggregate child entries upward', () => {
    const criterion = addOrgTaskCriterion({
      content: parentWithNestedTask(),
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Nested only',
      body: [
        'The criterion owns this prose.',
        '***** Deeper material heading',
        'Deeper material stays inside the criterion body.',
      ].join('\n'),
      verifier: 'intelligence',
    });
    const { doc, task } = parsedTask(criterion.content);

    expect(task.criteriaEntries).toHaveLength(1);
    expect(task.criteriaEntries[0]?.body).toContain('***** Deeper material heading');
    expect(doc.tasks[0].task.criteriaEntries).toEqual([]);
    expect(doc.tasks.map(({ task: entry }) => entry.criteriaEntries.length)).toEqual([0, 1]);
  });

  it('rejects duplicate containers, legacy section names, and duplicate entry identity', () => {
    const base = addOrgTaskCriterion({
      content: parentWithNestedTask(),
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Valid criterion',
      body: 'Valid body.',
      verifier: 'intelligence',
    }).content;
    const duplicateCriteria = `${base}\n*** Criteria\n`;
    const duplicateEvidence = `${base}\n*** Evidences\n*** Evidences\n`;
    const parsed = parseOrgTasksDocument(base, 'tasks.org');
    void parsed;

    expect(() => parseOrgTasksDocument(duplicateCriteria, 'tasks.org')).toThrow(
      'duplicate acceptance criteria section (Criteria) in task child-1'
    );
    expect(() => parseOrgTasksDocument(duplicateEvidence, 'tasks.org')).toThrow(
      'duplicate evidence section (Evidences) in task child-1'
    );
    expect(() =>
      parseOrgTasksDocument(
        `${parentWithNestedTask()}\n*** Acceptance Criteria\nOld prose criteria.\n`,
        'tasks.org'
      )
    ).toThrow("legacy section heading 'Acceptance Criteria' in task child-1");
    expect(() =>
      parseOrgTasksDocument(`${parentWithNestedTask()}\n*** Evidence\nOld prose evidence.\n`, 'tasks.org')
    ).toThrow("legacy section heading 'Evidence' in task child-1");
  });

  it('edits by slug while preserving Criterion identity', () => {
    const added = addOrgTaskCriterion({
      content: parentWithNestedTask(),
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Original title',
      body: 'Original body.',
      verifier: 'script:checks/release.py',
      input: { enabled: false, sample: null, count: 0, label: '' },
    });
    const edited = editOrgTaskCriterion({
      content: added.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      selector: 'original-title',
      title: 'Renamed title',
      body: 'Renamed body.',
    });
    const { task } = parsedTask(edited.content);

    expect(edited.entry.id).toBe(added.entry.id);
    expect(edited.entry.slug).toBe('renamed-title');
    expect(task.criteriaEntries).toHaveLength(1);
    expect(task.criteriaEntries[0]?.id).toBe(added.entry.id);
    expect(task.criteriaEntries[0]?.title).toBe('Renamed title');
    expect(task.criteriaEntries[0]?.input).toEqual({
      enabled: false,
      sample: null,
      count: 0,
      label: '',
    });
  });

  it('rejects invalid identity, verifier placement, and INPUT values before writing', () => {
    const criterion = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-1',
      ':END:',
      '*** Criteria',
      '**** Bad identity',
      ':PROPERTIES:',
      ':ID: NOT-A-UUID',
      ':SLUG: bad-identity',
      ':VERIFIER: intelligence',
      ':END:',
      'Body.',
    ].join('\n');
    const scriptInput = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-2',
      ':END:',
      '*** Criteria',
      '**** Script input',
      ':PROPERTIES:',
      ':ID: 7e57d12d-5b46-4c67-a5d6-59b039c7a2f1',
      ':SLUG: script-input',
      ':VERIFIER: script:check.py',
      ':INPUT: {"one":1,"one":2}',
      ':END:',
      'Body.',
    ].join('\n');

    expect(() => parseOrgTasksDocument(criterion, 'tasks.org')).toThrow(
      'requires a tool-generated lowercase UUID :ID:'
    );
    expect(() => parseOrgTasksDocument(scriptInput, 'tasks.org')).toThrow(
      "duplicate JSON key 'one'"
    );
    expect(() =>
      addOrgTaskCriterion({
        content: parentWithNestedTask(),
        sourcePath: 'tasks.org',
        taskId: 'child-1',
        title: 'Intelligence',
        body: 'Body.',
        verifier: 'intelligence',
        input: {},
      })
    ).toThrow('An intelligence Criterion must not have INPUT.');
  });

  it('rejects invalid script paths and keeps legal empty and falsy JSON values', () => {
    const emptyObject = addOrgTaskCriterion({
      content: parentWithNestedTask(),
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Empty input',
      body: 'Body.',
      verifier: 'script:check.py',
      input: {},
    });
    const { task } = parsedTask(emptyObject.content);

    expect(() =>
      addOrgTaskCriterion({
        content: parentWithNestedTask(),
        sourcePath: 'tasks.org',
        taskId: 'child-1',
        title: 'Absolute path',
        body: 'Body.',
        verifier: 'script:/absolute/check.py',
      })
    ).toThrow('expected a relative path inside Scripts/');
    expect(() =>
      addOrgTaskCriterion({
        content: parentWithNestedTask(),
        sourcePath: 'tasks.org',
        taskId: 'child-1',
        title: 'Traversal',
        body: 'Body.',
        verifier: 'script:../outside.py',
      })
    ).toThrow('expected a relative path inside Scripts/');
    expect(task.criteriaEntries[0]?.input).toEqual({});
  });

  it('keeps evidence Task-owned, peer-ordered, and free of Criterion or verdict fields', () => {
    const added = addOrgTaskCriterion({
      content: parentWithNestedTask(),
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Needs material',
      body: 'Criterion body.',
      verifier: 'intelligence',
    });
    const shared = appendOrgTaskEvidence({
      content: added.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Shared material',
      body: 'Shared Org material.',
    });
    const unowned = appendOrgTaskEvidence({
      content: shared.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Independent note',
      body: 'No criterion reference.',
    });
    const { task } = parsedTask(unowned.content);

    expect(task.evidenceEntries.map((entry) => entry.slug)).toEqual([
      'shared-material',
      'independent-note',
    ]);
    expect(JSON.stringify(task.evidenceEntries)).not.toContain('criteriaId');
    expect(JSON.stringify(task.evidenceEntries)).not.toContain('verdict');
    expect(unowned.content).not.toContain('Criterion: Shared material');
    expect(unowned.content).not.toContain('Evidence: Independent note');
  });

  it('does not treat material headings, properties, or direct file edits as verdicts', () => {
    const content = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-material',
      ':END:',
      '*** Criteria',
      '**** Material criterion',
      ':PROPERTIES:',
      ':ID: 7e57d12d-5b46-4c67-a5d6-59b039c7a2f2',
      ':SLUG: material-criterion',
      ':VERIFIER: intelligence',
      ':END:',
      'Criterion body.',
      '*** Evidences',
      '**** Claimed pass',
      ':PROPERTIES:',
      ':ID: 7e57d12d-5b46-4c67-a5d6-59b039c7a2f3',
      ':SLUG: claimed-pass',
      ':RESULT: pass',
      ':END:',
      'Directly written pass text.',
    ].join('\n');
    const { task } = parsedTask(content, 0);

    expect(task.criteriaEntries[0]?.verifier).toEqual({ kind: 'intelligence' });
    expect(task.evidenceEntries[0]?.body).toContain('Directly written pass text.');
    expect(JSON.stringify(task.evidenceEntries[0])).not.toContain('"result":"pass"');
  });
});
