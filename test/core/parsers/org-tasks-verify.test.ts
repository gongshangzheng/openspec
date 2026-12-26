import { describe, expect, it } from 'vitest';
import { parseOrgTasksDocument } from '../../../src/core/parsers/org-tasks.js';

const MODEL_HEADER = '#+TSPEC_TASK_MODEL: workflow-v1';
const CANONICAL_DIRECTIVE = '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED';

const leaf = (state: string, id = 'leaf') =>
  ['* ' + state + ' Pending acceptance', ':PROPERTIES:', ':ID: ' + id, ':END:'].join('\n');

describe('org-tasks VERIFY state and native TODO directive', () => {
  it('reads a VERIFY leaf under canonical and legacy directives while recording VERIFY coverage', () => {
    const canonical = [MODEL_HEADER, CANONICAL_DIRECTIVE, leaf('VERIFY')].join('\n');
    const canonicalDoc = parseOrgTasksDocument(canonical, 'tasks.org');
    const [task] = canonicalDoc.tasks.map((entry) => entry.task);
    expect(task.state).toBe('VERIFY');
    expect(task.id).toBe('leaf');
    expect(task.position).toBe('1');
    expect(canonicalDoc.todoDeclaration?.includesVerify).toBe(true);

    const legacy = [MODEL_HEADER, '#+TODO: TODO DOING | DONE CANCELLED', leaf('VERIFY')].join('\n');
    const parsed = parseOrgTasksDocument(legacy, 'tasks.org');
    expect(parsed.tasks[0].task).toMatchObject({ state: 'VERIFY', position: '1', line: 3 });
    expect(parsed.todoDeclaration).toMatchObject({
      value: 'TODO DOING | DONE CANCELLED',
      line: 2,
      includesVerify: false,
    });
  });

  it('records VERIFY coverage only from the incomplete-state side of the separator', () => {
    const verifyAfterSeparator = [
      MODEL_HEADER,
      '#+TODO: TODO DOING | DONE VERIFY CANCELLED ABORTED',
      leaf('VERIFY'),
    ].join('\n');
    const parsed = parseOrgTasksDocument(verifyAfterSeparator, 'tasks.org');
    expect(parsed.todoDeclaration).toMatchObject({
      value: 'TODO DOING | DONE VERIFY CANCELLED ABORTED',
      includesVerify: false,
    });
  });

  it('exposes VERIFY in the declared state list', async () => {
    const { ORG_TASK_STATES, NATIVE_TODO_DIRECTIVE_VALUE } = await import(
      '../../../src/core/parsers/org-tasks.js'
    );
    expect(ORG_TASK_STATES).toContain('VERIFY');
    expect(NATIVE_TODO_DIRECTIVE_VALUE).toBe('TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED');
  });

  it('rejects unsupported, empty, duplicate, and misplaced #+TODO directives with source lines', () => {
    expect(() =>
      parseOrgTasksDocument([MODEL_HEADER, '#+TODO: TODO DOING | DONE BOGUS', leaf('TODO')].join('\n'), 'tasks.org')
    ).toThrow(
      "tasks.org:2: unsupported #+TODO keyword 'BOGUS'; expected keywords from 'TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED'"
    );
    expect(() =>
      parseOrgTasksDocument([MODEL_HEADER, '#+TODO:   ', leaf('TODO')].join('\n'), 'tasks.org')
    ).toThrow('tasks.org:2: #+TODO declaration lists no task keywords');
    expect(() =>
      parseOrgTasksDocument(
        [MODEL_HEADER, leaf('TODO'), '#+TODO: TODO DOING | DONE'].join('\n'),
        'tasks.org'
      )
    ).toThrow('tasks.org:6: #+TODO declaration must appear before the first heading');
    expect(() =>
      parseOrgTasksDocument(
        [MODEL_HEADER, CANONICAL_DIRECTIVE, '#+TODO: TODO DOING | DONE', leaf('TODO')].join('\n'),
        'tasks.org'
      )
    ).toThrow('tasks.org:3: duplicate #+TODO declaration (first defined at line 2)');
  });

  it('rejects VERIFY on a parent heading', () => {
    const source = [
      MODEL_HEADER,
      '* VERIFY Parent pending acceptance',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** TODO Child',
      ':PROPERTIES:',
      ':ID: child',
      ':END:',
    ].join('\n');
    expect(() => parseOrgTasksDocument(source, 'tasks.org')).toThrow(
      "VERIFY is only allowed on leaf tasks; task parent at '1' has child tasks"
    );
  });
});
