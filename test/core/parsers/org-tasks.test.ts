import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import {
  checkOrgTaskPosition,
  indexOrgTasks,
} from '../../../src/core/org-task-identity.js';
import {
  computeCriteriaSha256,
} from '../../../src/core/org-task-evidence.js';
import {
  evaluateOrgTaskExecution,
  selectNextOrgTask,
} from '../../../src/core/org-task-execution.js';
import {
  getOrgTaskDirectBodySpan,
  parseOrgTasksDocument,
  readOrgTaskDirectBody,
  readOrgTasks,
} from '../../../src/core/parsers/org-tasks.js';

const MODEL_HEADER = '#+TSPEC_TASK_MODEL: workflow-v1';

const CRITERIA_UUID_1 = '11111111-1111-4111-8111-111111111111';
const CRITERIA_UUID_2 = '22222222-2222-4222-8222-222222222222';
const EVIDENCE_UUID_1 = '33333333-3333-4333-8333-333333333333';
const EVIDENCE_UUID_2 = '44444444-4444-4444-8444-444444444444';

const task = (id: string, state = 'TODO', dependencies?: string) => [
  `** ${state} Task ${id}`, ':PROPERTIES:', `:ID: ${id}`,
  ...(dependencies ? [`:DEPENDS_ON: ${dependencies}`] : []), ':END:',
].join('\n');

it('accepts unique workflow-v1 declaration with BOM, CRLF, whitespace, case-insensitive directive, and empty plan', () => {
  const bomCrlf = `\uFEFF  #+tspec_task_model:   workflow-v1   \r\n* TODO First\r\n:PROPERTIES:\r\n:ID: t1\r\n:END:\r\n`;
  const parsed = parseOrgTasksDocument(bomCrlf, 'tasks.org');
  expect(parsed.taskModel).toBe('workflow-v1');
  expect(parsed.hasBom).toBe(true);
  expect(parsed.eol).toBe('\r\n');
  expect(parsed.tasks).toHaveLength(1);

  const emptyLeaf = parseOrgTasksDocument(`${MODEL_HEADER}\n#+TITLE: Empty\n`, 'empty.org');
  expect(emptyLeaf.taskModel).toBe('workflow-v1');
  expect(emptyLeaf.tasks).toEqual([]);
});

it('rejects missing model declarations at line 1', () => {
  expect(() => parseOrgTasksDocument('', 'empty.org')).toThrow(
    'empty.org:1: missing #+TSPEC_TASK_MODEL: workflow-v1 declaration'
  );
  expect(() => parseOrgTasksDocument('* TODO Task\n:PROPERTIES:\n:ID: t1\n:END:\n', 'native.org')).toThrow(
    'native.org:1: missing #+TSPEC_TASK_MODEL: workflow-v1 declaration'
  );
  expect(() => parseOrgTasksDocument('* TODO Task\n:PROPERTIES:\n:TASK_ID: 1.1\n:END:\n', 'legacy.org')).toThrow(
    'legacy.org:1: missing #+TSPEC_TASK_MODEL: workflow-v1 declaration'
  );
});

it('rejects unknown or empty model declarations with source line diagnostics', () => {
  expect(() => parseOrgTasksDocument('#+TSPEC_TASK_MODEL: legacy\n', 'tasks.org')).toThrow(
    "tasks.org:1: unsupported #+TSPEC_TASK_MODEL value 'legacy' (expected 'workflow-v1')"
  );
  expect(() => parseOrgTasksDocument('#+TITLE: Tasks\n#+TSPEC_TASK_MODEL: leaf-v2\n', 'tasks.org')).toThrow(
    "tasks.org:2: unsupported #+TSPEC_TASK_MODEL value 'leaf-v2' (expected 'workflow-v1')"
  );
  expect(() => parseOrgTasksDocument('#+TSPEC_TASK_MODEL: WORKFLOW-V2\n', 'tasks.org')).toThrow(
    "tasks.org:1: unsupported #+TSPEC_TASK_MODEL value 'WORKFLOW-V2' (expected 'workflow-v1')"
  );
  expect(() => parseOrgTasksDocument('#+TSPEC_TASK_MODEL:   \n', 'tasks.org')).toThrow(
    "tasks.org:1: unsupported #+TSPEC_TASK_MODEL value (empty) (expected 'workflow-v1')"
  );
  expect(() => parseOrgTasksDocument('#+TSPEC_TASK_MODEL: workflow-v1 extra\n', 'tasks.org')).toThrow(
    "tasks.org:1: unsupported #+TSPEC_TASK_MODEL value 'workflow-v1 extra' (expected 'workflow-v1')"
  );
  expect(() => parseOrgTasksDocument('#+OPENSPEC_TASK_MODEL: workflow-v1\n', 'tasks.org')).toThrow(
    'tasks.org:1: legacy #+OPENSPEC_TASK_MODEL directive is not supported; use #+TSPEC_TASK_MODEL: workflow-v1'
  );
});

it('rejects duplicate or misplaced model declarations', () => {
  expect(() => parseOrgTasksDocument(`${MODEL_HEADER}\n#+TITLE: T\n${MODEL_HEADER}\n`, 'dup.org')).toThrow(
    'dup.org:3: duplicate #+TSPEC_TASK_MODEL declaration (first defined at line 1)'
  );
  expect(() => parseOrgTasksDocument(`${MODEL_HEADER}\n#+TITLE: T\n#+TSPEC_TASK_MODEL: legacy\n`, 'mixed.org')).toThrow(
    'mixed.org:3: duplicate #+TSPEC_TASK_MODEL declaration (first defined at line 1)'
  );
  expect(() => parseOrgTasksDocument(`${MODEL_HEADER}\n* TODO Task\n:PROPERTIES:\n:ID: t1\n:END:\n${MODEL_HEADER}\n`, 'body-dup.org')).toThrow(
    'body-dup.org:6: duplicate #+TSPEC_TASK_MODEL declaration (first defined at line 1)'
  );
  expect(() => parseOrgTasksDocument(`* TODO Task\n:PROPERTIES:\n:ID: t1\n:END:\n${MODEL_HEADER}\n`, 'late.org')).toThrow(
    'late.org:5: #+TSPEC_TASK_MODEL declaration must appear before the first heading'
  );
});

it('ignores model directives inside src blocks, example blocks, and Org comments', () => {
  const onlyInSrc = [
    '#+BEGIN_SRC org',
    MODEL_HEADER,
    '#+END_SRC',
  ].join('\n');
  expect(() => parseOrgTasksDocument(onlyInSrc, 'src-only.org')).toThrow(
    'src-only.org:1: missing #+TSPEC_TASK_MODEL: workflow-v1 declaration'
  );

  const onlyInLowerExample = [
    '#+begin_example',
    MODEL_HEADER,
    '#+end_example',
  ].join('\n');
  expect(() => parseOrgTasksDocument(onlyInLowerExample, 'example-only.org')).toThrow(
    'example-only.org:1: missing #+TSPEC_TASK_MODEL: workflow-v1 declaration'
  );

  const onlyInComment = [
    `# ${MODEL_HEADER}`,
    '* TODO Task',
    ':PROPERTIES:',
    ':ID: t1',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(onlyInComment, 'comment-only.org')).toThrow(
    'comment-only.org:1: missing #+TSPEC_TASK_MODEL: workflow-v1 declaration'
  );

  const unclosedSrc = [
    '#+BEGIN_SRC org',
    MODEL_HEADER,
    '* TODO Never closed',
  ].join('\n');
  expect(() => parseOrgTasksDocument(unclosedSrc, 'unclosed-src.org')).toThrow(
    'unclosed-src.org:1: missing #+TSPEC_TASK_MODEL: workflow-v1 declaration'
  );

  const mismatchedEndInsideSrc = [
    '#+BEGIN_SRC org',
    '#+END_EXAMPLE',
    '#+TSPEC_TASK_MODEL: legacy',
    MODEL_HEADER,
    '#+END_SRC',
  ].join('\n');
  expect(() => parseOrgTasksDocument(mismatchedEndInsideSrc, 'mismatched-only.org')).toThrow(
    'mismatched-only.org:1: missing #+TSPEC_TASK_MODEL: workflow-v1 declaration'
  );

  const validWithExamples = [
    MODEL_HEADER,
    `# ${MODEL_HEADER}`,
    '* TODO Task',
    ':PROPERTIES:',
    ':ID: t1',
    ':END:',
    '#+BEGIN_SRC org',
    '#+END_EXAMPLE',
    MODEL_HEADER,
    '#+TSPEC_TASK_MODEL: legacy',
    '#+END_SRC',
    '#+begin_example',
    MODEL_HEADER,
    '#+end_example',
  ].join('\n');
  const parsed = parseOrgTasksDocument(validWithExamples, 'with-examples.org');
  expect(parsed.taskModel).toBe('workflow-v1');
  expect(parsed.tasks).toHaveLength(1);
});

it('rejects legacy TASK_ID property even when workflow-v1 is declared', () => {
  const source = [
    MODEL_HEADER,
    '* TODO Legacy task',
    ':PROPERTIES:',
    ':TASK_ID: 1.1',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(source, 'tasks.org')).toThrow(
    'tasks.org:2: legacy TASK_ID property is not supported in workflow-v1; use :ID:'
  );
});

it('does not modify source text or file bytes when reading valid or invalid documents', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'org-tasks-read-only-'));
  try {
    const validPath = path.join(tmpDir, 'valid.org');
    const validSource = [
      MODEL_HEADER,
      '* TODO Preserve =inline= *markup*',
      ':PROPERTIES:',
      ':ID: t1',
      ':END:',
      '#+BEGIN_SRC org',
      '#+TSPEC_TASK_MODEL: legacy',
      '#+END_SRC',
      '',
    ].join('\r\n');
    const validBytes = Buffer.from('\uFEFF' + validSource, 'utf8');
    await fs.writeFile(validPath, validBytes);

    const rawBeforeValid = await fs.readFile(validPath);
    const parsed = parseOrgTasksDocument(rawBeforeValid.toString('utf8'), validPath);
    expect(parsed.lines.map((line) => line.raw).join('')).toBe(validSource);
    expect(await fs.readFile(validPath)).toEqual(validBytes);

    const invalidPath = path.join(tmpDir, 'invalid.org');
    const invalidBytes = Buffer.from('* TODO Missing model\r\n:PROPERTIES:\r\n:TASK_ID: 1.1\r\n:END:\r\n', 'utf8');
    await fs.writeFile(invalidPath, invalidBytes);
    const rawBeforeInvalid = await fs.readFile(invalidPath);
    expect(() => parseOrgTasksDocument(rawBeforeInvalid.toString('utf8'), invalidPath)).toThrow(
      `${invalidPath}:1: missing #+TSPEC_TASK_MODEL: workflow-v1 declaration`
    );
    expect(await fs.readFile(invalidPath)).toEqual(invalidBytes);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

it('reads parent/child tasks, direct descriptions, and canonical sections while preserving source text', () => {
  const source = [
    MODEL_HEADER,
    '#+STARTUP: num', '* TODO Group', ':PROPERTIES:', ':ID: grp', ':END:',
    task('3.2'), '*bold* /italic/ ~code~',
    '*** Criteria',
    '**** Keep literal', ':PROPERTIES:', `:ID: ${CRITERIA_UUID_1}`, ':SLUG: keep-literal', ':VERIFIER: intelligence', ':END:',
    'Keep =literal=.',
    '*** Evidences',
    '**** Recorded evidence', ':PROPERTIES:', `:ID: ${EVIDENCE_UUID_1}`, ':SLUG: recorded-evidence', ':END:',
    '  evidence ~*~',
    '*** Notes', '  custom notes', '**** Nested notes', 'Keep this.',
    task('1.1', 'DONE'), 'Direct task body', '',
  ].join('\n').replace(/\n/g, '\r\n');
  expect(readOrgTasks(source, 'tasks.org')).toEqual([
    { id: 'grp', state: 'TODO', title: 'Group', position: '1', line: 3, dependencies: [], tags: [],
      description: '', criteria: '', criteriaEntries: [], evidenceEntries: [], custom: [] },
    { id: '3.2', state: 'TODO', title: 'Task 3.2', position: '1.1', parentId: 'grp', line: 7, dependencies: [], tags: [],
      description: '*bold* /italic/ ~code~',
      criteria: [
        '**** Keep literal', ':PROPERTIES:', `:ID: ${CRITERIA_UUID_1}`, ':SLUG: keep-literal', ':VERIFIER: intelligence', ':END:',
        'Keep =literal=.',
      ].join('\r\n'),
      criteriaEntries: [
        {
          id: CRITERIA_UUID_1,
          slug: 'keep-literal',
          title: 'Keep literal',
          body: 'Keep =literal=.',
          verifier: { kind: 'intelligence' },
          line: 13,
        },
      ],
      evidence: [
        '**** Recorded evidence', ':PROPERTIES:', `:ID: ${EVIDENCE_UUID_1}`, ':SLUG: recorded-evidence', ':END:',
        '  evidence ~*~',
      ].join('\r\n') + '\r\n',
      evidenceEntries: [
        {
          id: EVIDENCE_UUID_1,
          slug: 'recorded-evidence',
          title: 'Recorded evidence',
          body: 'evidence ~*~',
          line: 21,
        },
      ],
      custom: [{ title: 'Notes', content: '  custom notes\r\n**** Nested notes\r\nKeep this.\r\n' }] },
    { id: '1.1', state: 'DONE', title: 'Task 1.1', position: '1.2', parentId: 'grp', line: 31, dependencies: [], tags: [],
      description: 'Direct task body', criteria: '', criteriaEntries: [], evidenceEntries: [], custom: [] },
  ]);
});

it('reports a duplicate task at its actual source line', () => {
  expect(() => readOrgTasks(`${MODEL_HEADER}\n${task('1.1')}\n${task('1.1')}`, 'tasks.org'))
    .toThrow('tasks.org:6: duplicate ID 1.1 (first defined at line 2)');
});

it('uses document order via shared execution graph, treating declared dependencies as hard constraints', () => {
  const blocked = `${MODEL_HEADER}\n${task('3.2', 'TODO', '1.1, 9.9')}\n${task('1.1')}\n${task('2.1')}`;
  expect(selectNextOrgTask(evaluateOrgTaskExecution(parseOrgTasksDocument(blocked, 'tasks.org')))).toMatchObject({
    state: 'blocked',
    orgId: '3.2',
    incomplete: ['2 (id:1.1)'],
    unknown: ['id:9.9'],
  });
  const doneCriteria = [
    '**** Done check',
    ':PROPERTIES:',
    `:ID: ${CRITERIA_UUID_1}`,
    ':SLUG: done-check',
    ':VERIFIER: intelligence',
    ':END:',
    'Done',
  ].join('\n');
  const ready = [
    MODEL_HEADER,
    '** DONE Task 2.1',
    ':PROPERTIES:',
    ':ID: 2.1',
    ':END:',
    '*** Criteria',
    doneCriteria,
    '*** Evidences',
    '**** [PASS] 2026-12-03T00:00:00.000Z Verified',
    ':PROPERTIES:',
    `:ID: ${EVIDENCE_UUID_1}`,
    ':SLUG: verified',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${computeCriteriaSha256(doneCriteria)}`,
    ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
    ':END:',
    'Verified pass.',
    task('3.2', 'TODO', '2.1'),
    task('1.1'),
  ].join('\n');
  expect(selectNextOrgTask(evaluateOrgTaskExecution(parseOrgTasksDocument(ready, 'tasks.org')))).toMatchObject({
    state: 'ready',
    orgId: '3.2',
  });
});

it('distinguishes an empty plan from a completed plan and ignores headings in examples', () => {
  expect(
    selectNextOrgTask(
      evaluateOrgTaskExecution(
        parseOrgTasksDocument(`${MODEL_HEADER}\n#+BEGIN_EXAMPLE\n${task('1.1')}\n#+END_EXAMPLE`, 'tasks.org')
      )
    )
  ).toEqual({ state: 'empty' });
  expect(
    selectNextOrgTask(
      evaluateOrgTaskExecution(parseOrgTasksDocument(`${MODEL_HEADER}\n${task('1.1', 'DONE')}`, 'tasks.org'))
    )
  ).toEqual({ state: 'all_done' });
});

it('reads direct body, Criteria, and Evidences while preserving raw inline markup', () => {
  const source = [
    MODEL_HEADER,
    '* TODO English task',
    ':PROPERTIES:',
    ':ID: 2.1',
    ':END:',
    'Keep *bold* and ~code~.',
    '** Criteria',
    '*** Result check',
    ':PROPERTIES:',
    `:ID: ${CRITERIA_UUID_2}`,
    ':SLUG: result-check',
    ':VERIFIER: intelligence',
    ':END:',
    'Check =result=.',
    '** Evidences',
    '*** Recorded check',
    ':PROPERTIES:',
    `:ID: ${EVIDENCE_UUID_2}`,
    ':SLUG: recorded-check',
    ':END:',
    '  raw evidence line',
    '',
  ].join('\n');

  expect(readOrgTasks(source, 'tasks.org')).toEqual([
    {
      id: '2.1',
      title: 'English task',
      state: 'TODO',
      position: '1',
      dependencies: [],
      tags: [],
      line: 2,
      description: 'Keep *bold* and ~code~.',
      criteria: [
        '*** Result check',
        ':PROPERTIES:',
        `:ID: ${CRITERIA_UUID_2}`,
        ':SLUG: result-check',
        ':VERIFIER: intelligence',
        ':END:',
        'Check =result=.',
      ].join('\n'),
      criteriaEntries: [
        {
          id: CRITERIA_UUID_2,
          slug: 'result-check',
          title: 'Result check',
          body: 'Check =result=.',
          verifier: { kind: 'intelligence' },
          line: 8,
        },
      ],
      evidence: [
        '*** Recorded check',
        ':PROPERTIES:',
        `:ID: ${EVIDENCE_UUID_2}`,
        ':SLUG: recorded-check',
        ':END:',
        '  raw evidence line',
      ].join('\n') + '\n',
      evidenceEntries: [
        {
          id: EVIDENCE_UUID_2,
          slug: 'recorded-check',
          title: 'Recorded check',
          body: 'raw evidence line',
          line: 16,
        },
      ],
      custom: [],
    },
  ]);
});

it('rejects duplicate acceptance criteria or evidence sections with source path and line', () => {
  const duplicateCriteria = [
    MODEL_HEADER,
    task('1.1'),
    '*** Criteria',
    'First criteria',
    '*** Criteria',
    'Second criteria',
  ].join('\n');
  expect(() => readOrgTasks(duplicateCriteria, 'change/tasks.org')).toThrow(
    'change/tasks.org:8: duplicate acceptance criteria section (Criteria) in task 1.1 (first defined at line 6)'
  );

  const duplicateEvidence = [
    MODEL_HEADER,
    task('1.2'),
    '*** Evidences',
    'First evidence',
    '*** Evidences',
    'Second evidence',
  ].join('\n');
  expect(() => readOrgTasks(duplicateEvidence, 'change/tasks.org')).toThrow(
    'change/tasks.org:8: duplicate evidence section (Evidences) in task 1.2 (first defined at line 6)'
  );
});

it('rejects nested task headings inside custom sections while allowing evidence and src blocks', () => {
  const nestedInCustom = [
    MODEL_HEADER,
    '* TODO Parent',
    ':PROPERTIES:',
    ':ID: 1.2',
    ':END:',
    '** Notes',
    '*** DONE Hidden subtask',
  ].join('\n');
  expect(() => readOrgTasks(nestedInCustom, 'tasks.org')).toThrow(
    "tasks.org:7: nested DONE heading inside non-task heading 'Notes' (line 6) of task 1.2 (line 2) is not allowed; pure grouping layers are not allowed in workflow-v1"
  );

  const allowedSrcAndEvidence = [
    MODEL_HEADER,
    '* TODO Parent',
    ':PROPERTIES:',
    ':ID: 1.3',
    ':END:',
    '#+BEGIN_SRC org',
    '** TODO Example inside src',
    '#+END_SRC',
    '** Evidences',
    '*** Verified evidence',
    ':PROPERTIES:',
    `:ID: ${EVIDENCE_UUID_1}`,
    ':SLUG: verified-evidence',
    ':END:',
    'Checked output.',
    '** Historical Evidence',
    '*** DONE Verified inside historical evidence',
  ].join('\n');
  expect(readOrgTasks(allowedSrcAndEvidence, 'tasks.org')).toHaveLength(1);
});

it('numbers native tasks by the tree without counting content sections, evidence, or examples', () => {
  const source = [
    MODEL_HEADER,
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* TODO Release', ':PROPERTIES:', ':ID: release', ':END:',
    '** DOING Parent', ':PROPERTIES:', ':ID: parent', ':END:',
    'Parent body',
    '*** TODO Child', ':PROPERTIES:', ':ID: child', ':END:',
    '**** Criteria', 'Child criteria',
    '**** TODO Grandchild', ':PROPERTIES:', ':ID: grandchild', ':END:',
    '*** Evidences',
    '**** Historical heading', ':PROPERTIES:', `:ID: ${EVIDENCE_UUID_1}`, ':SLUG: historical-heading', ':END:',
    'Evidence body',
    '*** CANCELLED Other child', ':PROPERTIES:', ':ID: cancelled', ':END:',
    '*** DONE Completed child', ':PROPERTIES:', ':ID: done', ':END:',
    '#+BEGIN_EXAMPLE', '*** TODO Fake child', '#+END_EXAMPLE',
    '* TODO Other phase', ':PROPERTIES:', ':ID: other', ':END:',
    '** TODO Subtask', ':PROPERTIES:', ':ID: sub', ':END:',
  ].join('\n');
  for (const content of [source, '\uFEFF' + source.replaceAll('\n', '\r\n')]) {
    const parsed = parseOrgTasksDocument(content, 'tasks.org');
    expect(parsed.taskModel).toBe('workflow-v1');
    expect(parsed.tasks.map(({ task }) => [task.position, task.id, task.parentId, task.state])).toEqual([
      ['1', 'release', undefined, 'TODO'],
      ['1.1', 'parent', 'release', 'DOING'],
      ['1.1.1', 'child', 'parent', 'TODO'],
      ['1.1.1.1', 'grandchild', 'child', 'TODO'],
      ['1.1.2', 'cancelled', 'parent', 'CANCELLED'],
      ['1.1.3', 'done', 'parent', 'DONE'],
      ['2', 'other', undefined, 'TODO'],
      ['2.1', 'sub', 'other', 'TODO'],
    ]);
    expect(parsed.tasks[1].task.description).toBe('Parent body');
    expect(parsed.tasks[1].task.evidence).toContain('Historical heading');
    expect(parsed.tasks[2].task.criteria).toBe('Child criteria');
  }
});

it('parses WAITING parents and ABORTED leaves with positions while preserving BOM and CRLF', () => {
  const source = [
    MODEL_HEADER,
    '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
    '* WAITING Release', ':PROPERTIES:', ':ID: release', ':END:',
    '** ABORTED Publish', ':PROPERTIES:', ':ID: publish', ':END:',
    '*** Criteria', 'Publish completes.',
    '** TODO Follow-up', ':PROPERTIES:', ':ID: follow-up', ':END:',
  ].join('\n');
  for (const content of [source, '\uFEFF' + source.replaceAll('\n', '\r\n')]) {
    const parsed = parseOrgTasksDocument(content, 'tasks.org');
    expect(parsed.tasks.map(({ task }) => [task.position, task.id, task.parentId, task.state])).toEqual([
      ['1', 'release', undefined, 'WAITING'],
      ['1.1', 'publish', 'release', 'ABORTED'],
      ['1.2', 'follow-up', 'release', 'TODO'],
    ]);
    expect(parsed.tasks[1].task.criteria).toBe('Publish completes.');
    expect(parsed.hasBom).toBe(content.startsWith('\uFEFF'));
    expect(parsed.eol).toBe(content.includes('\r\n') ? '\r\n' : '\n');
  }
});

it('rejects WAITING leaves and ABORTED parents with source-position diagnostics', () => {
  const waitingLeaf = [
    MODEL_HEADER,
    '* WAITING Solo', ':PROPERTIES:', ':ID: solo', ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(waitingLeaf, 'tasks.org')).toThrow(
    "tasks.org:2: WAITING is only allowed on parent tasks; task solo at '1' has no child tasks"
  );

  const abortedParent = [
    MODEL_HEADER,
    '* ABORTED Group', ':PROPERTIES:', ':ID: group', ':END:',
    '** TODO Child', ':PROPERTIES:', ':ID: child', ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(abortedParent, 'tasks.org')).toThrow(
    "tasks.org:2: ABORTED is only allowed on leaf tasks; task group at '1' has child tasks"
  );
});

it('reports the line of a native task hidden inside a content section', () => {
  const source = [
    MODEL_HEADER,
    '* TODO Parent', ':PROPERTIES:', ':ID: parent', ':END:',
    '** Notes', '*** DOING Hidden', ':PROPERTIES:', ':ID: hidden', ':END:',
  ].join('\n');
  expect(() => readOrgTasks(source, 'tasks.org')).toThrow(
    "tasks.org:7: nested DOING heading inside non-task heading 'Notes' (line 6) of task parent (line 2) is not allowed; pure grouping layers are not allowed in workflow-v1"
  );
});

it('exports structural model with BOM, dominant EOL, drawer spans, and raw line slices', () => {
  const source =
    '\uFEFF' +
    [
      MODEL_HEADER,
      '#+STARTUP: num',
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: p1',
      ':END:',
      '** TODO Child',
      ':PROPERTIES:',
      ':ID: p2',
      ':END:',
      '*** TODO Nested task',
      ':PROPERTIES:',
      ':ID: 1.1',
      ':DEPENDS_ON: 0.9',
      ':END:',
      'Body',
      '**** Criteria',
      'Done',
    ].join('\r\n');

  const doc = parseOrgTasksDocument(source, 'tasks.org');
  expect(doc.taskModel).toBe('workflow-v1');
  expect(doc.hasBom).toBe(true);
  expect(doc.eol).toBe('\r\n');
  expect(doc.trailingNewline).toBe(false);
  expect(doc.tasks).toHaveLength(3);
  expect(doc.tasks[2]).toMatchObject({
    level: 3,
    startLine: 10,
    endLine: 18,
    propertyDrawer: {
      startLine: 11,
      endLine: 14,
      properties: [
        { key: 'ID', value: '1.1', line: 12 },
        { key: 'DEPENDS_ON', value: '0.9', line: 13 },
      ],
    },
  });
  const span = getOrgTaskDirectBodySpan(doc.tasks[2]);
  expect(readOrgTaskDirectBody(doc.lines, span)).toBe('Body');
  expect(doc.tasks[2].sections.map((section) => section.kind)).toEqual(['criteria']);
});

it('tracks unequal-depth parent/child trees with stable IDs and position checks', () => {
  const source = [
    MODEL_HEADER,
    '* DONE Root leaf', ':PROPERTIES:', ':ID: root-leaf', ':END:',
    '* DOING Mixed parent', ':PROPERTIES:', ':ID: mixed', ':END:',
    '** TODO Direct leaf A', ':PROPERTIES:', ':ID: leaf-a', ':END:',
    '** TODO Deep parent', ':PROPERTIES:', ':ID: deep-parent', ':END:',
    '*** TODO Deep leaf 1', ':PROPERTIES:', ':ID: deep-1', ':END:',
    '*** DONE Deep leaf 2', ':PROPERTIES:', ':ID: deep-2', ':END:',
    '** TODO Direct leaf B', ':PROPERTIES:', ':ID: leaf-b', ':END:',
    '* TODO Four-level root', ':PROPERTIES:', ':ID: level-1', ':END:',
    '** TODO Level 2', ':PROPERTIES:', ':ID: level-2', ':END:',
    '*** TODO Level 3', ':PROPERTIES:', ':ID: level-3', ':END:',
    '**** TODO Level 4', ':PROPERTIES:', ':ID: level-4', ':END:',
    '** CANCELLED Closed sibling', ':PROPERTIES:', ':ID: closed-sib', ':END:',
  ].join('\n');

  for (const content of [source, '\uFEFF' + source.replaceAll('\n', '\r\n')]) {
    const doc = parseOrgTasksDocument(content, 'tasks.org');
    expect(doc.tasks.map(({ task, level }) => [task.position, task.id, task.parentId, level])).toEqual([
      ['1', 'root-leaf', undefined, 1],
      ['2', 'mixed', undefined, 1],
      ['2.1', 'leaf-a', 'mixed', 2],
      ['2.2', 'deep-parent', 'mixed', 2],
      ['2.2.1', 'deep-1', 'deep-parent', 3],
      ['2.2.2', 'deep-2', 'deep-parent', 3],
      ['2.3', 'leaf-b', 'mixed', 2],
      ['3', 'level-1', undefined, 1],
      ['3.1', 'level-2', 'level-1', 2],
      ['3.1.1', 'level-3', 'level-2', 3],
      ['3.1.1.1', 'level-4', 'level-3', 4],
      ['3.2', 'closed-sib', 'level-1', 2],
    ]);

    const index = indexOrgTasks(doc.tasks.map(({ task }) => task));
    expect(index.resolve('2.2.1')?.id).toBe('deep-1');
    expect(index.resolve('3.1.1.1')?.id).toBe('level-4');
    expect(index.resolve('id:deep-1')?.position).toBe('2.2.1');
    expect(index.resolve('deep-1')).toBeUndefined();

    expect(checkOrgTaskPosition(doc, '4')).toMatchObject({ valid: true, position: '4', level: 1 });
    expect(checkOrgTaskPosition(doc, '2.4')).toMatchObject({
      valid: true,
      position: '2.4',
      parentPosition: '2',
      parentOrgId: 'mixed',
      level: 2,
    });
    expect(checkOrgTaskPosition(doc, '2.2.3')).toMatchObject({
      valid: true,
      position: '2.2.3',
      parentPosition: '2.2',
      parentOrgId: 'deep-parent',
      level: 3,
    });
    expect(checkOrgTaskPosition(doc, '3.1.2')).toMatchObject({
      valid: true,
      position: '3.1.2',
      parentPosition: '3.1',
      parentOrgId: 'level-2',
      level: 3,
    });
    expect(checkOrgTaskPosition(doc, '2.2')).toMatchObject({ valid: false, code: 'position_occupied' });
    expect(checkOrgTaskPosition(doc, '2.5')).toMatchObject({ valid: false, code: 'invalid_position' });
    expect(checkOrgTaskPosition(doc, '9.1')).toMatchObject({ valid: false, code: 'parent_not_found' });
    expect(checkOrgTaskPosition(doc, '1.1')).toMatchObject({ valid: false, code: 'parent_closed' });
    expect(checkOrgTaskPosition(doc, '3.2.1')).toMatchObject({ valid: false, code: 'parent_closed' });
  }
});

it('does not treat body, criteria, evidence, cancellation, or custom sections as nodes or position slots', () => {
  const source = [
    MODEL_HEADER,
    '* TODO Parent',
    ':PROPERTIES:',
    ':ID: parent',
    ':END:',
    'Direct body paragraph.',
    '#+BEGIN_SRC org',
    '** TODO Fake task in src',
    '#+END_SRC',
    '#+BEGIN_EXAMPLE',
    '** DONE Fake task in example',
    '#+END_EXAMPLE',
    '** Criteria',
    'Parent criteria.',
    '** Notes',
    'Plain custom notes.',
    '*** Sub-note heading',
    'Still content, not a task.',
    '** TODO Child 1',
    ':PROPERTIES:',
    ':ID: child-1',
    ':END:',
    '*** Criteria',
    'Child 1 criteria.',
    '*** Evidences',
    '**** Historical record',
    ':PROPERTIES:',
    `:ID: ${EVIDENCE_UUID_1}`,
    ':SLUG: historical-record',
    ':END:',
    'Recorded check output.',
    '** Historical Evidence',
    '*** CANCELLED Legacy attempt',
    ':PROPERTIES:',
    ':ID: hist-1',
    ':END:',
    '** Cancellation',
    'Cancelled note.',
    '** TODO Child 2',
    ':PROPERTIES:',
    ':ID: child-2',
    ':END:',
  ].join('\n');

  const doc = parseOrgTasksDocument(source, 'tasks.org');
  expect(doc.tasks.map(({ task }) => [task.position, task.id, task.parentId])).toEqual([
    ['1', 'parent', undefined],
    ['1.1', 'child-1', 'parent'],
    ['1.2', 'child-2', 'parent'],
  ]);
  expect(doc.tasks[0].task.custom).toEqual([
    { title: 'Notes', content: 'Plain custom notes.\n*** Sub-note heading\nStill content, not a task.\n' },
    { title: 'Historical Evidence', content: '*** CANCELLED Legacy attempt\n:PROPERTIES:\n:ID: hist-1\n:END:\n' },
  ]);
  expect(doc.tasks[0].task.cancellation).toBe('Cancelled note.\n');
  expect(checkOrgTaskPosition(doc, '1.3')).toMatchObject({
    valid: true,
    position: '1.3',
    parentPosition: '1',
    parentOrgId: 'parent',
    level: 2,
  });
});

it('rejects root pure grouping headings with source path and line', () => {
  const emptyRootGroup = [
    MODEL_HEADER,
    '* Empty phase',
    '* TODO Real task',
    ':PROPERTIES:',
    ':ID: t1',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(emptyRootGroup, 'tasks.org')).toThrow(
    "tasks.org:2: pure grouping heading 'Empty phase' is not allowed in workflow-v1; every task-tree level must be a task heading with :ID:"
  );

  const wrappingRootGroup = [
    MODEL_HEADER,
    '* Release',
    '** TODO Child task',
    ':PROPERTIES:',
    ':ID: child',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(wrappingRootGroup, 'tasks.org')).toThrow(
    "tasks.org:2: pure grouping heading 'Release' is not allowed in workflow-v1; every task-tree level must be a task heading with :ID:"
  );

  const rootGroupWithId = [
    MODEL_HEADER,
    '* Release phase',
    ':PROPERTIES:',
    ':ID: release-phase',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(rootGroupWithId, 'tasks.org')).toThrow(
    "tasks.org:2: pure grouping heading 'Release phase' is not allowed in workflow-v1; every task-tree level must be a task heading with :ID:"
  );
});

it('rejects intermediate pure grouping layers inside tasks with exact source lines', () => {
  const directIntermediateGroup = [
    MODEL_HEADER,
    '* TODO Parent',
    ':PROPERTIES:',
    ':ID: parent',
    ':END:',
    '** Phase A',
    '*** TODO Child',
    ':PROPERTIES:',
    ':ID: child',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(directIntermediateGroup, 'tasks.org')).toThrow(
    "tasks.org:7: nested TODO heading inside non-task heading 'Phase A' (line 6) of task parent (line 2) is not allowed; pure grouping layers are not allowed in workflow-v1"
  );

  const multiLevelIntermediateGroup = [
    MODEL_HEADER,
    '* TODO Parent',
    ':PROPERTIES:',
    ':ID: parent',
    ':END:',
    '** Phase A',
    '*** Subphase B',
    '**** TODO Deep',
    ':PROPERTIES:',
    ':ID: deep',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(multiLevelIntermediateGroup, 'tasks.org')).toThrow(
    "tasks.org:8: nested TODO heading inside non-task heading 'Subphase B' (line 7) of task parent (line 2) is not allowed; pure grouping layers are not allowed in workflow-v1"
  );
});

it('rejects missing and duplicate stable IDs across tasks and within a drawer', () => {
  const missingRootDrawer = [
    MODEL_HEADER,
    '* TODO Missing drawer',
  ].join('\n');
  expect(() => parseOrgTasksDocument(missingRootDrawer, 'tasks.org')).toThrow(
    'tasks.org:2: TODO heading is missing ID'
  );

  const emptyChildId = [
    MODEL_HEADER,
    '* TODO Parent',
    ':PROPERTIES:',
    ':ID: parent',
    ':END:',
    '** TODO Child',
    ':PROPERTIES:',
    ':ID:   ',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(emptyChildId, 'tasks.org')).toThrow(
    'tasks.org:6: TODO heading is missing ID'
  );

  const duplicateInDrawer = [
    MODEL_HEADER,
    '* TODO Task',
    ':PROPERTIES:',
    ':ID: first-id',
    ':ID: second-id',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(duplicateInDrawer, 'tasks.org')).toThrow(
    'tasks.org:5: duplicate ID property in task at line 2'
  );

  const duplicateAcrossTree = [
    MODEL_HEADER,
    '* TODO Parent',
    ':PROPERTIES:',
    ':ID: shared-id',
    ':END:',
    '** TODO Child',
    ':PROPERTIES:',
    ':ID: shared-id',
    ':END:',
  ].join('\n');
  expect(() => parseOrgTasksDocument(duplicateAcrossTree, 'tasks.org')).toThrow(
    'tasks.org:6: duplicate ID shared-id (first defined at line 2)'
  );
});

it('reads direct body with lists, Org markup, and src/example blocks without pulling in sections or descendants', () => {
  const source = [
    MODEL_HEADER,
    '* TODO Parent Task',
    ':PROPERTIES:',
    ':ID: parent-1',
    ':END:',
    '- Parent *bold* item',
    '  - Nested ~code~ sub-item',
    '#+begin_src org',
    '** Description',
    '*** TODO Fake nested task in src',
    '#+end_src',
    '** Notes',
    'Parent custom note',
    '** TODO Child Task',
    ':PROPERTIES:',
    ':ID: child-1',
    ':END:',
    'Child direct prose with =literal= and #+begin_example:',
    '#+begin_example',
    '*** 验收标准',
    '#+end_example',
    '*** Criteria',
    '- Child passes',
    '*** Evidences',
    '**** Checked',
    ':PROPERTIES:',
    `:ID: ${EVIDENCE_UUID_1}`,
    ':SLUG: checked',
    ':END:',
    'Pass output.',
    '',
  ].join('\n');

  const doc = parseOrgTasksDocument(source, 'tasks.org');
  expect(doc.tasks).toHaveLength(2);
  expect(doc.tasks[0].task.description).toBe(
    [
      '- Parent *bold* item',
      '  - Nested ~code~ sub-item',
      '#+begin_src org',
      '** Description',
      '*** TODO Fake nested task in src',
      '#+end_src',
    ].join('\n')
  );
  expect(doc.tasks[0].task.custom).toEqual([{ title: 'Notes', content: 'Parent custom note\n' }]);
  expect(doc.tasks[1].task.description).toBe(
    [
      'Child direct prose with =literal= and #+begin_example:',
      '#+begin_example',
      '*** 验收标准',
      '#+end_example',
    ].join('\n')
  );
  expect(doc.tasks[1].task.criteria).toBe('- Child passes');
  expect(readOrgTaskDirectBody(doc.lines, getOrgTaskDirectBodySpan(doc.tasks[1]))).toBe(
    doc.tasks[1].task.description
  );
});

it('parses optional dispatch declarations on leaf tasks and omits them when undeclared', () => {
  const source = [
    MODEL_HEADER,
    '* TODO Dispatch leaf',
    ':PROPERTIES:',
    ':ID: leaf',
    ':FILES:  src/a.ts , src/{b,c}.ts, !src/generated/** ',
    ':RESOURCES: test-db, port:3000',
    ':DRIVER: orca',
    ':END:',
    '* TODO Plain leaf',
    ':PROPERTIES:',
    ':ID: plain',
    ':END:',
  ].join('\n');

  const [declared, plain] = readOrgTasks(source, 'tasks.org');
  expect(declared.files).toEqual(['src/a.ts', 'src/{b,c}.ts', '!src/generated/**']);
  expect(declared.resources).toEqual(['test-db', 'port:3000']);
  expect(declared.driver).toBe('orca');
  expect(plain).not.toHaveProperty('files');
  expect(plain).not.toHaveProperty('resources');
  expect(plain).not.toHaveProperty('driver');
});

it('parses ROLE and EFFORT as scalar hints that never leak into resources', () => {
  const source = [
    MODEL_HEADER,
    '* TODO Hinted leaf',
    ':PROPERTIES:',
    ':ID: hinted',
    ':FILES: src/a.ts',
    ':RESOURCES: test-db, port:3000',
    ':DRIVER: orca',
    ':ROLE: Platform Reviewer',
    ':EFFORT: XL',
    ':END:',
    '* TODO Hinted only',
    ':PROPERTIES:',
    ':ID: hinted-only',
    ':ROLE: verifier',
    ':EFFORT: S',
    ':END:',
    '* TODO Plain leaf',
    ':PROPERTIES:',
    ':ID: plain',
    ':END:',
  ].join('\n');

  const [hinted, hintedOnly, plain] = readOrgTasks(source, 'tasks.org');
  expect(typeof hinted.role).toBe('string');
  expect(typeof hinted.effort).toBe('string');
  expect(hinted.role).toBe('Platform Reviewer');
  expect(hinted.effort).toBe('XL');
  expect(hinted.resources).toEqual(['test-db', 'port:3000']);
  expect(hinted.resources).not.toContain(hinted.role);
  expect(hinted.resources).not.toContain(hinted.effort);
  expect(hinted.files).toEqual(['src/a.ts']);
  expect(hinted.driver).toBe('orca');
  expect(hintedOnly).not.toHaveProperty('resources');
  expect(hintedOnly.role).toBe('verifier');
  expect(hintedOnly.effort).toBe('S');
  expect(plain).not.toHaveProperty('role');
  expect(plain).not.toHaveProperty('effort');
});

it('returns ROLE and EFFORT hints verbatim without normalising case or aliases', () => {
  const source = [
    MODEL_HEADER,
    '* TODO Hinted leaf',
    ':PROPERTIES:',
    ':ID: leaf',
    ':ROLE: Executor',
    ':EFFORT: xl',
    ':END:',
  ].join('\n');

  const first = readOrgTasks(source, 'tasks.org');
  const second = readOrgTasks(source, 'tasks.org');
  expect(first[0].role).toBe('Executor');
  expect(first[0].effort).toBe('xl');
  expect(second).toEqual(first);
});

it('rejects empty or comma-separated ROLE and EFFORT hints with source lines', () => {
  const invalidValues = [
    { key: 'ROLE', value: '   ', message: 'invalid :ROLE: value in task leaf: must not be empty' },
    { key: 'EFFORT', value: '', message: 'invalid :EFFORT: value in task leaf: must not be empty' },
    {
      key: 'ROLE',
      value: 'planner,executor',
      message: 'invalid :ROLE: value in task leaf: must be a single value; commas are not allowed',
    },
    {
      key: 'EFFORT',
      value: 'M,',
      message: 'invalid :EFFORT: value in task leaf: must be a single value; commas are not allowed',
    },
  ];

  for (const { key, value, message } of invalidValues) {
    const source = [
      MODEL_HEADER,
      '* TODO Hinted leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      `:${key}: ${value}`,
      ':END:',
    ].join('\n');
    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(`tasks.org:5: ${message}`);
  }
});

it('rejects multi-line ROLE and EFFORT values instead of truncating them', () => {
  for (const key of ['ROLE', 'EFFORT'] as const) {
    const source = [
      MODEL_HEADER,
      '* TODO Hinted leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      `:${key}: M`,
      '  continued on the next line',
      ':END:',
    ].join('\n');
    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(
      `tasks.org:5: invalid :${key}: value in task leaf: must be a single-line value; line breaks are not allowed`
    );
  }
});

it('rejects empty dispatch entries, exclusion-only FILES, empty DRIVER, and parent declarations', () => {
  const invalidValues = [
    {
      key: 'FILES',
      value: 'src/a.ts,,src/b.ts',
      message: 'invalid :FILES: value in task leaf: entry 2 is empty; comma-separated entries must not be empty',
    },
    {
      key: 'FILES',
      value: 'src/a.ts,   ',
      message: 'invalid :FILES: value in task leaf: entry 2 is empty; comma-separated entries must not be empty',
    },
    {
      key: 'RESOURCES',
      value: 'test-db,  ,port:3000',
      message: 'invalid :RESOURCES: value in task leaf: entry 2 is empty; comma-separated entries must not be empty',
    },
    {
      key: 'RESOURCES',
      value: '   ',
      message: 'invalid :RESOURCES: value in task leaf: entry 1 is empty; comma-separated entries must not be empty',
    },
    {
      key: 'FILES',
      value: '!src/generated/**',
      message: 'invalid :FILES: value in task leaf: at least one non-excluded entry is required when using ! exclusions',
    },
    {
      key: 'DRIVER',
      value: '   ',
      message: 'invalid :DRIVER: value in task leaf: must not be empty',
    },
  ];

  for (const { key, value, message } of invalidValues) {
    const source = [
      MODEL_HEADER,
      '* TODO Dispatch leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      `:${key}: ${value}`,
      ':END:',
    ].join('\n');
    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(`tasks.org:5: ${message}`);
  }

  for (const [key, value] of [
    ['FILES', 'src/a.ts'],
    ['RESOURCES', 'test-db'],
    ['DRIVER', 'orca'],
    ['ROLE', 'planner'],
    ['EFFORT', 'M'],
  ] as const) {
    const source = [
      MODEL_HEADER,
      '* TODO Parent', ':PROPERTIES:', ':ID: parent', `:${key}: ${value}`, ':END:',
      '** TODO Child', ':PROPERTIES:', ':ID: child', ':END:',
    ].join('\n');
    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(
      `tasks.org:5: :${key}: is only allowed on leaf tasks; task parent at '1' has child tasks`
    );
  }
});

it('rejects absolute and home-relative FILES entries with source line diagnostics', () => {
  for (const value of [
    '/Users/someone/repo/src/a.ts',
    '~/src/a.ts',
    '!/Users/someone/repo/src/a.ts',
  ]) {
    const source = [
      MODEL_HEADER,
      '* TODO Dispatch leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      `:FILES: ${value}`,
      ':END:',
    ].join('\n');
    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(
      `tasks.org:5: invalid :FILES: value in task leaf: entry '${value}' must be relative to the change's tspec root; absolute paths and paths starting with ~ are not allowed`
    );
  }
});

it('rejects duplicate dispatch declarations and reports both source lines', () => {
  for (const [key, value] of [
    ['FILES', 'src/a.ts'],
    ['RESOURCES', 'test-db'],
    ['DRIVER', 'orca'],
    ['ROLE', 'planner'],
    ['EFFORT', 'M'],
  ] as const) {
    const source = [
      MODEL_HEADER,
      '* TODO Dispatch leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      `:${key}: ${value}`,
      `:${key}: ${value}`,
      ':END:',
    ].join('\n');
    expect(() => readOrgTasks(source, 'tasks.org')).toThrow(
      `tasks.org:6: duplicate :${key}: declaration in task leaf (first defined at line 5)`
    );
  }
});

it('treats a leading ! in RESOURCES entries as a literal identifier, not an exclusion', () => {
  const source = [
    MODEL_HEADER,
    '* TODO Dispatch leaf',
    ':PROPERTIES:',
    ':ID: leaf',
    ':RESOURCES: !test-db, test-db, !migration',
    ':END:',
  ].join('\n');

  const [leaf] = readOrgTasks(source, 'tasks.org');
  expect(leaf.resources).toEqual(['!test-db', 'test-db', '!migration']);
});

it('rejects legacy Description headings and Chinese section aliases with unified diagnostics', () => {
  for (const [heading, expectedHint] of [
    ['Description', 'use direct body prose after the task properties instead'],
    ['描述', 'use direct body prose after the task properties instead'],
    ['Acceptance Criteria', "use the direct 'Criteria' container instead"],
    ['Evidence', "use the direct 'Evidences' container instead"],
    ['验收标准', "use the direct 'Criteria' container instead"],
    ['验收结果', "use the direct 'Evidences' container instead"],
  ] as const) {
    const legacy = [
      MODEL_HEADER,
      '* TODO Legacy task',
      ':PROPERTIES:',
      ':ID: t-legacy',
      ':END:',
      `** ${heading}`,
      'Legacy content',
    ].join('\n');
    expect(() => parseOrgTasksDocument(legacy, 'tasks.org')).toThrow(
      `tasks.org:6: legacy section heading '${heading}' in task t-legacy is not supported in workflow-v1; ${expectedHint}`
    );
  }
});
