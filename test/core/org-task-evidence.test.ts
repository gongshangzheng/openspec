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
      tasks: [],
      issues: [{ code: 'empty_tasks', message: 'No Org tasks have been defined.' }],
    });

    const sha1 = computeCriteriaSha256('C1')!;
    const sha2 = computeCriteriaSha256('C2')!;
    const sha3 = computeCriteriaSha256('C3')!;
    const orgContent = [
      '* Phase',
      '** DONE Task 1 stale',
      ':PROPERTIES:',
      ':TASK_ID: 1.1',
      ':END:',
      '*** 验收标准',
      'C1 updated',
      '*** 验收结果',
      '**** [PASS] 2026-11-29T09:00:00.000Z Old',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha1}`,
      ':END:',
      'old ok',
      '** DONE Task 2 depends on 1.1',
      ':PROPERTIES:',
      ':TASK_ID: 1.2',
      ':DEPENDS_ON: 1.1',
      ':END:',
      '*** 验收标准',
      'C2',
      '*** 验收结果',
      '**** [PASS] 2026-11-29T09:05:00.000Z Passed',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha2}`,
      ':END:',
      'ok',
      '** DONE Task 3 latest fail',
      ':PROPERTIES:',
      ':TASK_ID: 1.3',
      ':END:',
      '*** Acceptance Criteria',
      'C3',
      '*** Evidence',
      '**** [FAIL] 2026-11-29T09:06:00.000Z Failed',
      ':PROPERTIES:',
      ':RESULT: fail',
      `:CRITERIA_SHA256: ${sha3}`,
      ':END:',
      'nope',
      '** TODO Task 4 incomplete and no criteria',
      ':PROPERTIES:',
      ':TASK_ID: 1.4',
      ':END:',
      '** DONE Task 5 missing evidence',
      ':PROPERTIES:',
      ':TASK_ID: 1.5',
      ':END:',
      '*** 验收标准',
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
