import { describe, expect, it } from 'vitest';
import {
  computeCriteriaSha256,
  evaluateOrgTaskEvidence,
  evaluateOrgTasksReadiness,
  normalizeOrgTaskCriteria,
  parseOrgTaskEvidenceRecords,
} from '../../src/core/org-task-evidence.js';
import { parseOrgTasksDocument, type OrgTask } from '../../src/core/parsers/org-tasks.js';

function makeTask(overrides: Partial<OrgTask> = {}): OrgTask {
  return {
    id: '1.1',
    title: 'Sample task',
    state: 'TODO',
    dependencies: [],
    line: 1,
    description: 'Do work',
    criteria: 'Unit tests pass.',
    custom: [],
    ...overrides,
  };
}

describe('org-task-evidence', () => {
  it('normalizes LF/CRLF and trailing horizontal whitespace identically and matches existing repo hash', () => {
    const repoCriteria =
      '`test/core/file-state.test.ts` 与 `test/core/parsers/org-tasks.test.ts` 验证锁超时信息与非强行删锁、保留权限的原子写及 Windows 重命名重试、中英文结构子节别名映射、重复特殊子节报错、非证据区嵌套 `TODO`/`DONE` 拒绝及证据区子标题豁免，既有 `store`/`workset` 锁和错误回归通过。';
    expect(computeCriteriaSha256(repoCriteria)).toBe(
      'f03ca25a42fd3f24580ff9e457c27f38a42058d26ddbf74651714e4747a3068f'
    );

    const lf = '\n  Line one  \nLine two\t \n\n';
    const crlf = '\r\n  Line one\t\r\nLine two   \r\n';
    expect(normalizeOrgTaskCriteria(lf)).toBe('Line one\nLine two');
    expect(normalizeOrgTaskCriteria(crlf)).toBe('Line one\nLine two');
    expect(computeCriteriaSha256(lf)).toBe(computeCriteriaSha256(crlf));
    expect(computeCriteriaSha256('   \r\n\t  ')).toBeNull();
  });

  it('parses all structured result types and ignores free-form historical subheadings safely', () => {
    const sha = computeCriteriaSha256('Criteria A')!;
    const evidence = [
      '*** Free-form manual note without properties',
      '  kept verbatim without crashing',
      '*** [FAIL] 2026-11-29T10:00:00.000Z First run failed',
      ':PROPERTIES:',
      ':RESULT: fail',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:00:00.000Z',
      ':END:',
      'failure log',
      '*** [PARTIAL] 2026-11-29T10:05:00.000Z macOS passed',
      ':PROPERTIES:',
      ':RESULT: partial',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:05:00.000Z',
      ':END:',
      'awaiting CI',
      '*** [BLOCKED] 2026-11-29T10:06:00.000Z Blocked on runner',
      ':PROPERTIES:',
      ':RESULT: blocked',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:06:00.000Z',
      ':END:',
      'runner offline',
      '*** [PASS] 2026-11-29T10:10:00.000Z Full pass',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:10:00.000Z',
      ':END:',
      'all green',
      '*** [REOPENED] 2026-11-29T10:20:00.000Z Reopened by reviewer',
      ':PROPERTIES:',
      ':RESULT: reopened',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:20:00.000Z',
      ':END:',
      'rework needed',
    ].join('\n');

    const records = parseOrgTaskEvidenceRecords(evidence, sha, 10);
    expect(records.map((r) => r.result)).toEqual([
      'fail',
      'partial',
      'blocked',
      'pass',
      'reopened',
    ]);
    expect(records[0].line).toBe(13);
    expect(records[0].summary).toBe('First run failed');
    expect(records[0].body).toBe('failure log');
    expect(records.every((r) => r.matchesCurrentCriteria)).toBe(true);

    // Free-form only evidence does not count as verified pass.
    const freeFormEval = evaluateOrgTaskEvidence(
      makeTask({
        state: 'DONE',
        criteria: 'Criteria A',
        evidence: '*** DONE Legacy note\n  no drawer',
      })
    );
    expect(freeFormEval.status).toBe('missing_evidence');
    expect(freeFormEval.validPass).toBe(false);
  });

  it('invalidates older pass evidence when criteria change and overrides pass with newer non-pass on same hash', () => {
    const oldSha = computeCriteriaSha256('Old criteria')!;
    const oldPass = [
      '*** [PASS] 2026-11-29T10:00:00.000Z Old pass',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${oldSha}`,
      ':RECORDED_AT: 2026-11-29T10:00:00.000Z',
      ':END:',
      'passed before edit',
    ].join('\n');

    const staleEval = evaluateOrgTaskEvidence(
      makeTask({ state: 'DONE', criteria: 'Updated criteria', evidence: oldPass })
    );
    expect(staleEval.status).toBe('stale_evidence');
    expect(staleEval.validPass).toBe(false);
    expect(staleEval.latestPassRecord?.criteriaSha256).toBe(oldSha);

    const newSha = computeCriteriaSha256('Updated criteria')!;
    const passThenFail = [
      '*** [PASS] 2026-11-29T10:10:00.000Z Passed',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${newSha}`,
      ':RECORDED_AT: 2026-11-29T10:10:00.000Z',
      ':END:',
      'passed',
      '*** [FAIL] 2026-11-29T10:15:00.000Z Regression',
      ':PROPERTIES:',
      ':RESULT: fail',
      `:CRITERIA_SHA256: ${newSha}`,
      ':RECORDED_AT: 2026-11-29T10:15:00.000Z',
      ':END:',
      'failed later',
    ].join('\n');

    const overriddenEval = evaluateOrgTaskEvidence(
      makeTask({ state: 'DONE', criteria: 'Updated criteria', evidence: passThenFail })
    );
    expect(overriddenEval.status).toBe('latest_not_pass');
    expect(overriddenEval.latestMatchingRecord?.result).toBe('fail');
    expect(overriddenEval.validPass).toBe(false);
  });

  it('evaluates readiness distinguishing raw DONE counts from verified DONE counts and reporting all issue types', () => {
    expect(evaluateOrgTasksReadiness([])).toEqual({
      ready: false,
      total: 0,
      doneCount: 0,
      verifiedDoneCount: 0,
      abortedCount: 0,
      tasks: [],
      issues: [{ code: 'empty_tasks', message: 'No Org tasks have been defined.' }],
    });

    const sha1 = computeCriteriaSha256('C1')!;
    const sha2 = computeCriteriaSha256('C2')!;
    const sha3 = computeCriteriaSha256('C3')!;
    const orgContent = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '* DONE Task 1 stale',
      ':PROPERTIES:',
      ':ID: 1.1',
      ':END:',
      '** Acceptance Criteria',
      'C1 updated',
      '** Evidence',
      '*** [PASS] 2026-11-29T09:00:00.000Z Old',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha1}`,
      ':END:',
      'old ok',
      '* DONE Task 2 depends on 1.1',
      ':PROPERTIES:',
      ':ID: 1.2',
      ':DEPENDS_ON: 1.1',
      ':END:',
      '** Acceptance Criteria',
      'C2',
      '** Evidence',
      '*** [PASS] 2026-11-29T09:05:00.000Z Passed',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha2}`,
      ':END:',
      'ok',
      '* DONE Task 3 latest fail',
      ':PROPERTIES:',
      ':ID: 1.3',
      ':END:',
      '** Acceptance Criteria',
      'C3',
      '** Evidence',
      '*** [FAIL] 2026-11-29T09:06:00.000Z Failed',
      ':PROPERTIES:',
      ':RESULT: fail',
      `:CRITERIA_SHA256: ${sha3}`,
      ':END:',
      'nope',
      '* TODO Task 4 incomplete and no criteria',
      ':PROPERTIES:',
      ':ID: 1.4',
      ':END:',
      '* DONE Task 5 missing evidence',
      ':PROPERTIES:',
      ':ID: 1.5',
      ':END:',
      '** Acceptance Criteria',
      'C5',
    ].join('\n');

    const doc = parseOrgTasksDocument(orgContent, 'tasks.org');
    const readiness = evaluateOrgTasksReadiness(doc);
    expect(readiness.ready).toBe(false);
    expect(readiness.total).toBe(5);
    expect(readiness.doneCount).toBe(4);
    expect(readiness.verifiedDoneCount).toBe(0);
    expect(readiness.issues.map((issue) => issue.code)).toEqual([
      'stale_evidence',
      'unsatisfied_dependency',
      'latest_evidence_not_pass',
      'missing_criteria',
      'incomplete_task',
      'missing_evidence',
    ]);
    expect(readiness.tasks.find((t) => t.taskId === '1.1')?.records[0].line).toBe(9);
  });
});

describe('org-task-evidence (leaf-v1 execution readiness)', () => {
  const leafHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  function verifiedLeafLines(id: string, title: string, deps: string[] = []): string[] {
    const sha = computeCriteriaSha256(`Criteria for ${id}`)!;
    return [
      `** DONE ${title}`,
      ':PROPERTIES:',
      `:ID: ${id}`,
      ...(deps.length > 0 ? [`:DEPENDS_ON: ${deps.join(', ')}`] : []),
      ':END:',
      '*** Acceptance Criteria',
      `Criteria for ${id}`,
      '*** Evidence',
      `**** [PASS] 2026-12-03T00:00:00.000Z Verified ${id}`,
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      `Passed ${id}.`,
    ];
  }

  it('ignores parent TODO heading and absence of parent criteria when all descendant leaves are verified DONE', () => {
    const content = [
      leafHeader,
      '* TODO Parent Deliverable',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':END:',
      ...verifiedLeafLines('leaf-1', 'Leaf One'),
      ...verifiedLeafLines('leaf-2', 'Leaf Two'),
      '* DONE Downstream Consumer',
      ':PROPERTIES:',
      ':ID: down-1',
      ':DEPENDS_ON: parent-1',
      ':END:',
      '** Acceptance Criteria',
      'Criteria for down-1',
      '** Evidence',
      '*** [PASS] 2026-12-03T00:05:00.000Z Downstream verified',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${computeCriteriaSha256('Criteria for down-1')}`,
      ':RECORDED_AT: 2026-12-03T00:05:00.000Z',
      ':END:',
      'Ready.',
      '',
    ].join('\n');

    const readiness = evaluateOrgTasksReadiness(parseOrgTasksDocument(content, 'tasks.org'));
    expect(readiness.ready).toBe(true);
    expect(readiness.total).toBe(3);
    expect(readiness.doneCount).toBe(3);
    expect(readiness.verifiedDoneCount).toBe(3);
    expect(readiness.cancelledCount).toBe(0);
    expect(readiness.closedCount).toBe(3);
    expect(readiness.issues).toEqual([]);
    expect(readiness.tasks.map((entry) => entry.taskId)).toEqual(['leaf-1', 'leaf-2', 'down-1']);
    expect(readiness.parents).toEqual([
      expect.objectContaining({
        taskId: 'parent-1',
        state: 'TODO',
        delivered: true,
        closed: true,
        undeliveredChildIds: [],
      }),
    ]);
  });

  it('does not inflate leaf counts from a DONE parent heading when a child leaf has stale evidence', () => {
    const staleSha = computeCriteriaSha256('Old child criteria')!;
    const content = [
      leafHeader,
      '* DONE Stale Parent',
      ':PROPERTIES:',
      ':ID: parent-done',
      ':END:',
      '** DONE Stale Child',
      ':PROPERTIES:',
      ':ID: child-stale',
      ':END:',
      '*** Acceptance Criteria',
      'Updated child criteria',
      '*** Evidence',
      '**** [PASS] 2026-12-03T00:00:00.000Z Old pass',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${staleSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      '* DONE Downstream Leaf',
      ':PROPERTIES:',
      ':ID: down-leaf',
      ':DEPENDS_ON: parent-done',
      ':END:',
      '** Acceptance Criteria',
      'Criteria for down-leaf',
      '** Evidence',
      '*** [PASS] 2026-12-03T00:05:00.000Z Verified downstream',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${computeCriteriaSha256('Criteria for down-leaf')}`,
      ':RECORDED_AT: 2026-12-03T00:05:00.000Z',
      ':END:',
      '',
    ].join('\n');

    const readiness = evaluateOrgTasksReadiness(parseOrgTasksDocument(content, 'tasks.org'));
    expect(readiness.ready).toBe(false);
    expect(readiness.total).toBe(2);
    expect(readiness.doneCount).toBe(2);
    expect(readiness.verifiedDoneCount).toBe(0);
    expect(readiness.issues.map((issue) => [issue.code, issue.taskId])).toEqual([
      ['stale_evidence', 'child-stale'],
      ['unsatisfied_dependency', 'down-leaf'],
    ]);
  });

  it('counts valid cancellation as closed but not delivered and releases parent-dependent downstream', () => {
    const baseContent = [
      leafHeader,
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-scope',
      ':END:',
      ...verifiedLeafLines('leaf-ok', 'Verified Sibling'),
      '** CANCELLED Dropped Sibling',
      ':PROPERTIES:',
      ':ID: leaf-cancelled',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-03T00:02:00.000Z',
      'Removed from scope.',
      '* DONE Downstream Of Parent',
      ':PROPERTIES:',
      ':ID: down-parent',
      ':DEPENDS_ON: parent-scope',
      ':END:',
      '** Acceptance Criteria',
      'Criteria for down-parent',
      '** Evidence',
      '*** [PASS] 2026-12-03T00:05:00.000Z Pass evidence present',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${computeCriteriaSha256('Criteria for down-parent')}`,
      ':RECORDED_AT: 2026-12-03T00:05:00.000Z',
      ':END:',
      '',
    ].join('\n');

    const releasedReadiness = evaluateOrgTasksReadiness(parseOrgTasksDocument(baseContent, 'tasks.org'));
    expect(releasedReadiness.ready).toBe(true);
    expect(releasedReadiness.total).toBe(3);
    expect(releasedReadiness.doneCount).toBe(2);
    expect(releasedReadiness.verifiedDoneCount).toBe(2);
    expect(releasedReadiness.cancelledCount).toBe(1);
    expect(releasedReadiness.closedCount).toBe(3);
    expect(releasedReadiness.parents).toEqual([
      expect.objectContaining({
        taskId: 'parent-scope',
        delivered: false,
        closed: true,
      }),
    ]);
    // The cancelled sibling releases the parent, so the downstream leaf delivers on its own pass.
    expect(releasedReadiness.tasks).toContainEqual(
      expect.objectContaining({ taskId: 'down-parent', delivered: true, cancelled: false, ready: true })
    );
    expect(releasedReadiness.tasks).toContainEqual(
      expect.objectContaining({ taskId: 'leaf-cancelled', delivered: false, cancelled: true })
    );
    expect(releasedReadiness.issues).toEqual([]);

    const resolvedContent = [
      leafHeader,
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-scope',
      ':END:',
      ...verifiedLeafLines('leaf-ok', 'Verified Sibling'),
      '** CANCELLED Dropped Sibling',
      ':PROPERTIES:',
      ':ID: leaf-cancelled',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-03T00:02:00.000Z',
      'Removed from scope.',
      '* CANCELLED Downstream Of Parent',
      ':PROPERTIES:',
      ':ID: down-parent',
      ':DEPENDS_ON: parent-scope',
      ':END:',
      '** Cancellation',
      'Recorded at: 2026-12-03T00:06:00.000Z',
      'Cancelled after parent partial cancellation.',
      '',
    ].join('\n');

    const readyResult = evaluateOrgTasksReadiness(parseOrgTasksDocument(resolvedContent, 'tasks.org'));
    expect(readyResult.ready).toBe(true);
    expect(readyResult.total).toBe(3);
    expect(readyResult.doneCount).toBe(1);
    expect(readyResult.verifiedDoneCount).toBe(1);
    expect(readyResult.cancelledCount).toBe(2);
    expect(readyResult.closedCount).toBe(3);
    expect(readyResult.issues).toEqual([]);
  });

  it('counts ABORTED leaves apart from cancelled and verified leaves and reports the failure as a blocking issue', () => {
    const content = [
      leafHeader.replace(
        '#+TODO: TODO DOING | DONE CANCELLED',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED'
      ),
      '* WAITING Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-abort',
      ':END:',
      '** ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: leaf-failed',
      ':END:',
      '*** Acceptance Criteria',
      'Failed leaf criteria',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:00:00.000Z',
      'Token exchange failed',
      '** CANCELLED Dropped Leaf',
      ':PROPERTIES:',
      ':ID: leaf-dropped',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:01:00.000Z',
      'No longer needed',
      '* TODO Downstream Dependent',
      ':PROPERTIES:',
      ':ID: down-abort',
      ':DEPENDS_ON: leaf-failed',
      ':END:',
      '** Acceptance Criteria',
      'Downstream criteria',
      '',
    ].join('\n');

    const readiness = evaluateOrgTasksReadiness(parseOrgTasksDocument(content, 'tasks.org'));
    expect(readiness.ready).toBe(false);
    expect(readiness.total).toBe(3);
    expect(readiness.doneCount).toBe(0);
    expect(readiness.verifiedDoneCount).toBe(0);
    expect(readiness.cancelledCount).toBe(1);
    expect(readiness.abortedCount).toBe(1);
    // Cancellation closes its leaf without counting as delivered; a failure closes nothing.
    expect(readiness.closedCount).toBe(1);
    expect(readiness.issues).toEqual([
      expect.objectContaining({
        code: 'aborted_task',
        taskId: 'leaf-failed',
        message: expect.stringContaining('ABORTED'),
      }),
      expect.objectContaining({ code: 'incomplete_task', taskId: 'down-abort' }),
      expect.objectContaining({
        code: 'unsatisfied_dependency',
        taskId: 'down-abort',
        message: expect.stringContaining('aborted'),
      }),
    ]);
    expect(readiness.tasks.map((entry) => entry.taskId)).toEqual([
      'leaf-failed',
      'leaf-dropped',
      'down-abort',
    ]);
    // The WAITING parent is reported next to the leaves and never becomes a readiness issue itself.
    expect(readiness.parents).toEqual([
      expect.objectContaining({ taskId: 'parent-abort', state: 'WAITING', delivered: false, closed: false }),
    ]);
    expect(readiness.tasks.find((entry) => entry.taskId === 'leaf-dropped')).toMatchObject({
      cancelled: true,
      closed: true,
      delivered: false,
    });
  });

  it('rejects invalid cancellations and inherited unsatisfied ancestor dependencies while allowing an all-cancelled unreferenced parent', () => {
    const content = [
      leafHeader,
      '* CANCELLED Unrecorded Cancel',
      ':PROPERTIES:',
      ':ID: bad-cancel',
      ':END:',
      '* TODO Cancelled Only Parent',
      ':PROPERTIES:',
      ':ID: all-cancelled-parent',
      ':END:',
      '** CANCELLED Only Child',
      ':PROPERTIES:',
      ':ID: only-child',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-03T00:01:00.000Z',
      'Dropped.',
      '* TODO Blocking Parent',
      ':PROPERTIES:',
      ':ID: blocking-parent',
      ':DEPENDS_ON: bad-cancel',
      ':END:',
      ...verifiedLeafLines('inherited-leaf', 'Child With Inherited Dep'),
      '',
    ].join('\n');

    const readiness = evaluateOrgTasksReadiness(parseOrgTasksDocument(content, 'tasks.org'));
    expect(readiness.ready).toBe(false);
    expect(readiness.total).toBe(3);
    expect(readiness.doneCount).toBe(1);
    expect(readiness.verifiedDoneCount).toBe(0);
    expect(readiness.cancelledCount).toBe(1);
    expect(readiness.closedCount).toBe(1);
    expect(readiness.issues).toEqual([
      expect.objectContaining({
        code: 'invalid_cancellation',
        taskId: 'bad-cancel',
      }),
      // A cancellation without a record still blocks: only valid cancellations release.
      expect.objectContaining({
        code: 'unsatisfied_dependency',
        taskId: 'inherited-leaf',
        dependencies: ['bad-cancel'],
        message: expect.stringContaining('inherited from blocking-parent'),
      }),
    ]);

    const onlyCancelledParent = [
      leafHeader,
      '* TODO Cancelled Only Parent',
      ':PROPERTIES:',
      ':ID: all-cancelled-parent',
      ':END:',
      '** CANCELLED Only Child',
      ':PROPERTIES:',
      ':ID: only-child',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-03T00:01:00.000Z',
      'Dropped.',
      '',
    ].join('\n');
    const cleanCancelled = evaluateOrgTasksReadiness(
      parseOrgTasksDocument(onlyCancelledParent, 'tasks.org')
    );
    expect(cleanCancelled.ready).toBe(true);
    expect(cleanCancelled.total).toBe(1);
    expect(cleanCancelled.doneCount).toBe(0);
    expect(cleanCancelled.verifiedDoneCount).toBe(0);
    expect(cleanCancelled.cancelledCount).toBe(1);
    expect(cleanCancelled.closedCount).toBe(1);
    expect(cleanCancelled.issues).toEqual([]);
  });
});
