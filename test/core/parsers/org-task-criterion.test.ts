import { describe, expect, it } from 'vitest';
import {
  addOrgTaskCriterion,
  appendOrgTaskEvidence,
  editOrgTaskCriterion,
} from '../../../src/core/parsers/org-task-criterion-writer.js';
import {
  OrgTaskParseError,
  parseOrgTasksDocument,
} from '../../../src/core/parsers/org-tasks.js';
import { buildOrgTaskGraphFromContent } from '../../../src/core/org-task-graph.js';
import { evaluateOrgTaskEvidence } from '../../../src/core/org-task-evidence.js';
import { checkOrgTaskGraph } from '../../../src/core/validation/graph-checker.js';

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
    const secondEvidence = appendOrgTaskEvidence({
      content: evidence.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Extra note',
      body: 'Unreferenced task material remains readable.',
    });
    const { doc, task } = parsedTask(secondEvidence.content);
    const graphBefore = buildOrgTaskGraphFromContent(parentWithNestedTask(), 'tasks.org');
    const graphAfter = buildOrgTaskGraphFromContent(secondEvidence.content, 'tasks.org');

    expect(doc.tasks).toHaveLength(2);
    expect(graphAfter.nodes).toHaveLength(graphBefore.nodes.length);
    expect(graphAfter.leafIds).toHaveLength(graphBefore.leafIds.length);
    expect(task.criteriaEntries.map((entry) => entry.slug)).toEqual(['audio-sync', 'audio-sync-2']);
    expect(task.evidenceEntries.map((entry) => entry.slug)).toEqual(['shared-report', 'extra-note']);
    expect(task.criteriaEntries.every((entry) => ID_PATTERN.test(entry.id))).toBe(true);
    expect(task.criteriaEntries[0]?.input).toEqual({ threshold: 0 });
    expect(task.evidenceEntries.every((entry) => ID_PATTERN.test(entry.id))).toBe(true);
    expect(secondEvidence.content).toContain('*** Criteria');
    expect(secondEvidence.content).toContain('*** Evidences');
    expect(secondEvidence.content).not.toContain('Acceptance Criteria');
  });

  it('keeps nested task entries at their own depth and does not aggregate child entries upward', () => {
    const first = addOrgTaskCriterion({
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
    const second = addOrgTaskCriterion({
      content: first.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Second nested',
      body: 'Second child criterion.',
      verifier: 'intelligence',
    });
    const { doc, task } = parsedTask(second.content);

    expect(task.criteriaEntries).toHaveLength(2);
    expect(task.criteriaEntries[0]?.body).toContain('***** Deeper material heading');
    expect(doc.tasks[0].task.criteriaEntries).toEqual([]);
    expect(doc.tasks.map(({ task: entry }) => entry.criteriaEntries.length)).toEqual([0, 2]);
  });

  it('rejects duplicate containers, container drawers, legacy sections, direct entries, and legacy prefixes with exact 1-based lines', () => {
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
    const containerWithDrawer = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-drawer',
      ':END:',
      '** Criteria',
      ':PROPERTIES:',
      ':ID: 7e57d12d-5b46-4c67-a5d6-59b039c7a2f9',
      ':END:',
    ].join('\n');
    const directCriterion = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-direct',
      ':END:',
      '** Criterion: Direct entry',
      'Body.',
    ].join('\n');
    const directEvidence = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-direct-ev',
      ':END:',
      '** Evidence: Direct note',
      'Body.',
    ].join('\n');
    const prefixedEntry = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-prefix',
      ':END:',
      '** Criteria',
      '*** Criterion: Prefixed title',
      ':PROPERTIES:',
      ':ID: 7e57d12d-5b46-4c67-a5d6-59b039c7a2fa',
      ':SLUG: prefixed-title',
      ':VERIFIER: intelligence',
      ':END:',
      'Body.',
    ].join('\n');

    expect(() => parseOrgTasksDocument(duplicateCriteria, 'tasks.org')).toThrow(
      'duplicate acceptance criteria section (Criteria) in task child-1'
    );
    expect(() => parseOrgTasksDocument(duplicateEvidence, 'tasks.org')).toThrow(
      'duplicate evidence section (Evidences) in task child-1'
    );
    expect(() => parseOrgTasksDocument(containerWithDrawer, 'tasks.org')).toThrow(
      "tasks.org:8: container 'Criteria' in task task-drawer must not have a PROPERTIES drawer"
    );
    expect(() => parseOrgTasksDocument(directCriterion, 'tasks.org')).toThrow(
      "tasks.org:8: direct entry heading 'Criterion: Direct entry' in task task-direct is not allowed"
    );
    expect(() => parseOrgTasksDocument(directEvidence, 'tasks.org')).toThrow(
      "tasks.org:8: direct entry heading 'Evidence: Direct note' in task task-direct-ev is not allowed"
    );
    expect(() => parseOrgTasksDocument(prefixedEntry, 'tasks.org')).toThrow(
      "tasks.org:9: entry title 'Criterion: Prefixed title' must not use legacy 'Criterion:' or 'Evidence:' prefix"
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
    expect(() =>
      addOrgTaskCriterion({
        content: parentWithNestedTask(),
        sourcePath: 'tasks.org',
        taskId: 'child-1',
        title: 'Criterion: Bad title',
        body: 'Body.',
        verifier: 'intelligence',
      })
    ).toThrow("must not use legacy 'Criterion:' or 'Evidence:' prefix");
    expect(() =>
      appendOrgTaskEvidence({
        content: parentWithNestedTask(),
        sourcePath: 'tasks.org',
        taskId: 'child-1',
        title: 'Evidence: Bad title',
        body: 'Body.',
      })
    ).toThrow("must not use legacy 'Criterion:' or 'Evidence:' prefix");
  });

  it('edits by slug while preserving both UUID identity and original slug', () => {
    const added = addOrgTaskCriterion({
      content: parentWithNestedTask(),
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Original title',
      body: 'Original body.',
      verifier: 'script:checks/release.py',
      input: { enabled: false, sample: null, count: 0, label: '' },
    });
    const second = addOrgTaskCriterion({
      content: added.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Second title',
      body: 'Second body.',
      verifier: 'intelligence',
    });
    const third = addOrgTaskCriterion({
      content: second.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Third title',
      body: 'Third body.',
      verifier: 'intelligence',
    });
    const edited = editOrgTaskCriterion({
      content: third.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      selector: 'original-title',
      title: 'Renamed title',
      body: 'Renamed body.',
    });
    const { task } = parsedTask(edited.content);

    expect(edited.entry.id).toBe(added.entry.id);
    expect(edited.entry.slug).toBe('original-title');
    expect(task.criteriaEntries).toHaveLength(3);
    const reloaded = task.criteriaEntries.find((entry) => entry.slug === 'original-title');
    expect(reloaded?.id).toBe(added.entry.id);
    expect(reloaded?.title).toBe('Renamed title');
    expect(reloaded?.body).toBe('Renamed body.');
    expect(reloaded?.input).toEqual({
      enabled: false,
      sample: null,
      count: 0,
      label: '',
    });
    expect(task.criteriaEntries.slice(1).map((entry) => entry.slug)).toEqual([
      'second-title',
      'third-title',
    ]);
  });

  it('rejects invalid identity, verifier placement, duplicate/proto INPUT keys, and reports exact line numbers as OrgTaskParseError', () => {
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
    const nestedDuplicateInput = [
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
      ':INPUT: {"outer":{"one":1,"\\u006fne":2}}',
      ':END:',
      'Body.',
    ].join('\n');
    const protoDuplicateInput = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-proto',
      ':END:',
      '*** Criteria',
      '**** Proto input',
      ':PROPERTIES:',
      ':ID: 7e57d12d-5b46-4c67-a5d6-59b039c7a2f8',
      ':SLUG: proto-input',
      ':VERIFIER: script:check.py',
      ':INPUT: {"__proto__":1,"__proto__":2}',
      ':END:',
      'Body.',
    ].join('\n');
    const intelligenceWithInput = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-intel',
      ':END:',
      '*** Criteria',
      '**** Intel input',
      ':PROPERTIES:',
      ':ID: 7e57d12d-5b46-4c67-a5d6-59b039c7a2f7',
      ':SLUG: intel-input',
      ':VERIFIER: intelligence',
      ':INPUT: {}',
      ':END:',
      'Body.',
    ].join('\n');
    const emptyInput = [
      HEADER,
      '* TODO Task',
      ':PROPERTIES:',
      ':ID: task-empty',
      ':END:',
      '*** Criteria',
      '**** Empty input',
      ':PROPERTIES:',
      ':ID: 7e57d12d-5b46-4c67-a5d6-59b039c7a2f6',
      ':SLUG: empty-input',
      ':VERIFIER: script:check.py',
      ':INPUT:   ',
      ':END:',
      'Body.',
    ].join('\n');

    expect(() => parseOrgTasksDocument(criterion, 'tasks.org')).toThrow(OrgTaskParseError);
    expect(() => parseOrgTasksDocument(criterion, 'tasks.org')).toThrow(
      'tasks.org:9: entry \'Bad identity\' requires a tool-generated lowercase UUID :ID:'
    );
    expect(() => parseOrgTasksDocument(nestedDuplicateInput, 'tasks.org')).toThrow(
      "tasks.org:14: invalid Criterion INPUT: duplicate JSON key 'one'"
    );
    expect(() => parseOrgTasksDocument(protoDuplicateInput, 'tasks.org')).toThrow(
      "tasks.org:14: invalid Criterion INPUT: duplicate JSON key '__proto__'"
    );
    expect(() => parseOrgTasksDocument(intelligenceWithInput, 'tasks.org')).toThrow(
      "tasks.org:14: intelligence Criterion 'intel-input' must not declare :INPUT:"
    );
    expect(() => parseOrgTasksDocument(emptyInput, 'tasks.org')).toThrow(
      'tasks.org:14: Criterion INPUT must not be empty'
    );
    const graphReport = checkOrgTaskGraph(intelligenceWithInput, { filePath: 'tasks.org' });
    expect(graphReport.valid).toBe(false);
    expect(graphReport.issues[0]).toMatchObject({
      level: 'ERROR',
      path: 'tasks.org',
      line: 14,
    });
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

    const scriptWithInput = addOrgTaskCriterion({
      content: parentWithNestedTask(),
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Script with input',
      body: 'Body.',
      verifier: 'script:check.py',
      input: { a: 1 },
    });
    expect(() =>
      editOrgTaskCriterion({
        content: scriptWithInput.content,
        sourcePath: 'tasks.org',
        taskId: 'child-1',
        selector: 'script-with-input',
        verifier: 'intelligence',
      })
    ).toThrow('An intelligence Criterion must not have INPUT.');
  });

  it('rejects invalid script paths and legacy verifier kinds while keeping empty and falsy JSON values', () => {
    const emptyObject = addOrgTaskCriterion({
      content: parentWithNestedTask(),
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'Empty input',
      body: 'Body.',
      verifier: 'script:check.py',
      input: {},
    });
    const omittedInput = addOrgTaskCriterion({
      content: emptyObject.content,
      sourcePath: 'tasks.org',
      taskId: 'child-1',
      title: 'No input',
      body: 'Body.',
      verifier: 'script:check.py',
    });
    const { task } = parsedTask(omittedInput.content);

    for (const badVerifier of [
      'hybrid',
      'human',
      'check:npm test',
      'script:',
      'script:/absolute/check.py',
      'script:C:/windows/check.py',
      'script:../outside.py',
      'script:dir\\check.py',
      'script:dir/./check.py',
      'script:dir//check.py',
      'script:check\0.py',
    ]) {
      expect(() =>
        addOrgTaskCriterion({
          content: parentWithNestedTask(),
          sourcePath: 'tasks.org',
          taskId: 'child-1',
          title: 'Bad verifier',
          body: 'Body.',
          verifier: badVerifier,
        })
      ).toThrow();
    }
    expect(task.criteriaEntries[0]?.input).toEqual({});
    expect(task.criteriaEntries[1]?.input).toBeUndefined();
    expect(Object.hasOwn(task.criteriaEntries[1]!, 'input')).toBe(false);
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
    const evaluation = evaluateOrgTaskEvidence(task);
    expect(evaluation.status).not.toBe('verified_pass');
    expect(evaluation.validPass).toBe(false);
  });
});
