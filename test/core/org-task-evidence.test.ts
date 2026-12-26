import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ORG_TASK_EVIDENCE_REPORT_MAX_CHARS,
  OrgTaskAcceptanceError,
  OrgTaskEvidenceReportError,
  composeOrgTaskEvidenceReportBody,
  computeCriteriaSha256,
  countOrgTaskEvidenceReportLines,
  evaluateOrgTaskEvidence,
  evaluateOrgTasksReadiness,
  isOrgTaskEvidenceReportError,
  normalizeOrgTaskCriteria,
  parseOrgTaskEvidenceRecords,
  validateOrgTaskAcceptanceDriver,
  validateOrgTaskAcceptanceRecorder,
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
      ':ID: 78e7908f-23f1-5688-8b28-f46470354edc',
      ':SLUG: rec-01',
      ':RESULT: fail',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:00:00.000Z',
      ':END:',
      'failure log',
      '*** [PARTIAL] 2026-11-29T10:05:00.000Z macOS passed',
      ':PROPERTIES:',
      ':ID: ff025ee9-3415-5f02-b890-2b92207f7020',
      ':SLUG: rec-02',
      ':RESULT: partial',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:05:00.000Z',
      ':END:',
      'awaiting CI',
      '*** [BLOCKED] 2026-11-29T10:06:00.000Z Blocked on runner',
      ':PROPERTIES:',
      ':ID: 23e14563-3112-5197-aa94-d567ca60ac66',
      ':SLUG: rec-03',
      ':RESULT: blocked',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:06:00.000Z',
      ':END:',
      'runner offline',
      '*** [PASS] 2026-11-29T10:10:00.000Z Full pass',
      ':PROPERTIES:',
      ':ID: b29bdd90-c278-507d-9954-a74977abd8f0',
      ':SLUG: rec-04',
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
      ':ID: e8692a00-8e17-5b4a-9781-2f30fe7d44c1',
      ':SLUG: rec-05',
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
      ':ID: 6c7c7e66-12b1-5f09-bc13-df20abba1a8d',
      ':SLUG: rec-06',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${newSha}`,
      ':RECORDED_AT: 2026-11-29T10:10:00.000Z',
      ':END:',
      'passed',
      '*** [FAIL] 2026-11-29T10:15:00.000Z Regression',
      ':PROPERTIES:',
      ':ID: 7ea652e1-b1d9-5e36-977b-548ad92f9b37',
      ':SLUG: rec-07',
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '* DONE Task 1 stale',
      ':PROPERTIES:',
      ':ID: 1.1',
      ':END:',
      '** Criteria',
      'C1 updated',
      '** Evidences',
      '*** [PASS] 2026-11-29T09:00:00.000Z Old',
      ':PROPERTIES:',
      ':ID: 5ba47e00-d5f0-5225-97f6-6e15e4def866',
      ':SLUG: rec-08',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha1}`,
      ':END:',
      'old ok',
      '* DONE Task 2 depends on 1.1',
      ':PROPERTIES:',
      ':ID: 1.2',
      ':DEPENDS_ON: 1.1',
      ':END:',
      '** Criteria',
      'C2',
      '** Evidences',
      '*** [PASS] 2026-11-29T09:05:00.000Z Passed',
      ':PROPERTIES:',
      ':ID: f4e3f4d1-b30e-59d5-83c4-91d918f6f7ea',
      ':SLUG: rec-09',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha2}`,
      ':END:',
      'ok',
      '* DONE Task 3 latest fail',
      ':PROPERTIES:',
      ':ID: 1.3',
      ':END:',
      '** Criteria',
      'C3',
      '** Evidences',
      '*** [FAIL] 2026-11-29T09:06:00.000Z Failed',
      ':PROPERTIES:',
      ':ID: 7f40f88d-a887-5c7d-bca7-9af869b1785d',
      ':SLUG: rec-10',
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
      '** Criteria',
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

describe('org-task-evidence (workflow-v1 execution readiness)', () => {
  const leafHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '*** Criteria',
      `Criteria for ${id}`,
      '*** Evidences',
      `**** [PASS] 2026-12-03T00:00:00.000Z Verified ${id}`,
      ':PROPERTIES:',
      `:ID: 77777777-7777-4777-8777-${String([...id].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 1e12, 7)).padStart(12, '0')}`,
      ':SLUG: record-verified',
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
      '** Criteria',
      'Criteria for down-1',
      '** Evidences',
      '*** [PASS] 2026-12-03T00:05:00.000Z Downstream verified',
      ':PROPERTIES:',
      ':ID: 5d20e037-ebd6-5b91-8221-76df6f235ff5',
      ':SLUG: rec-11',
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
      '*** Criteria',
      'Updated child criteria',
      '*** Evidences',
      '**** [PASS] 2026-12-03T00:00:00.000Z Old pass',
      ':PROPERTIES:',
      ':ID: c33c3b2d-9b29-506b-b1f1-283345da3181',
      ':SLUG: rec-12',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${staleSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Old pass record.',
      '* DONE Downstream Leaf',
      ':PROPERTIES:',
      ':ID: down-leaf',
      ':DEPENDS_ON: parent-done',
      ':END:',
      '** Criteria',
      'Criteria for down-leaf',
      '** Evidences',
      '*** [PASS] 2026-12-03T00:05:00.000Z Verified downstream',
      ':PROPERTIES:',
      ':ID: e5fed5dd-8bdd-5385-beb7-7429e8f01620',
      ':SLUG: rec-13',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${computeCriteriaSha256('Criteria for down-leaf')}`,
      ':RECORDED_AT: 2026-12-03T00:05:00.000Z',
      ':END:',
      'Downstream verified.',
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

  it('counts valid cancellation as closed but not delivered and lets parent-dependent downstream proceed', () => {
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
      '** Criteria',
      'Criteria for down-parent',
      '** Evidences',
      '*** [PASS] 2026-12-03T00:05:00.000Z Pass evidence present',
      ':PROPERTIES:',
      ':ID: 28c2b98b-6cea-5376-bb02-2f684b5686f1',
      ':SLUG: rec-14',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${computeCriteriaSha256('Criteria for down-parent')}`,
      ':RECORDED_AT: 2026-12-03T00:05:00.000Z',
      ':END:',
      'Down-parent verified.',
    ].join('\n');

    const blockedReadiness = evaluateOrgTasksReadiness(parseOrgTasksDocument(baseContent, 'tasks.org'));
    expect(blockedReadiness.ready).toBe(true);
    expect(blockedReadiness.total).toBe(3);
    expect(blockedReadiness.doneCount).toBe(2);
    expect(blockedReadiness.verifiedDoneCount).toBe(2);
    expect(blockedReadiness.cancelledCount).toBe(1);
    expect(blockedReadiness.closedCount).toBe(3);
    expect(blockedReadiness.parents).toEqual([
      expect.objectContaining({
        taskId: 'parent-scope',
        delivered: false,
        closed: true,
      }),
    ]);
    expect(blockedReadiness.issues).toEqual([]);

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
      ':DEPENDS_ON: only-child',
      ':END:',
      ...verifiedLeafLines('inherited-leaf', 'Child With Inherited Dep'),
      '',
    ].join('\n');

    const readiness = evaluateOrgTasksReadiness(parseOrgTasksDocument(content, 'tasks.org'));
    expect(readiness.ready).toBe(false);
    expect(readiness.total).toBe(3);
    expect(readiness.doneCount).toBe(1);
    expect(readiness.verifiedDoneCount).toBe(1);
    expect(readiness.cancelledCount).toBe(1);
    expect(readiness.closedCount).toBe(2);
    expect(readiness.issues).toEqual([
      expect.objectContaining({
        code: 'invalid_cancellation',
        taskId: 'bad-cancel',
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

describe('org-task-evidence report files', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-org-evidence-report-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function writeReport(name: string, content: string | Buffer): string {
    const reportPath = path.join(tempDir, name);
    fs.writeFileSync(reportPath, content);
    return reportPath;
  }

  it('uses a short report verbatim without a Report reference line', () => {
    const content = 'npm test passed\nall suites green\n';
    const reportPath = writeReport('short.txt', content);

    const result = composeOrgTaskEvidenceReportBody(reportPath);

    expect(result.body).toBe(content);
    expect(result.body).not.toContain('Report:');
    expect(result.absolutePath).toBe(path.join(tempDir, 'short.txt'));
    expect(result.byteLength).toBe(Buffer.byteLength(content, 'utf8'));
    expect(result.lineCount).toBe(2);
    expect(result.truncated).toBe(false);
  });

  it('truncates a long report to the character budget and appends the reference line', () => {
    const content = 'a'.repeat(3000);
    const reportPath = writeReport('long.txt', content);

    const result = composeOrgTaskEvidenceReportBody(reportPath);

    expect(result.truncated).toBe(true);
    expect(result.absolutePath).toBe(path.join(tempDir, 'long.txt'));
    expect(result.body).toBe(
      `${'a'.repeat(ORG_TASK_EVIDENCE_REPORT_MAX_CHARS)}\nReport: ${path.join(tempDir, 'long.txt')} (3000 bytes, 1 lines)`
    );
    expect(result.body.slice(0, ORG_TASK_EVIDENCE_REPORT_MAX_CHARS)).toHaveLength(
      ORG_TASK_EVIDENCE_REPORT_MAX_CHARS
    );
  });

  it('never splits a surrogate pair when truncating multi-byte characters', () => {
    const content = `${'a'.repeat(ORG_TASK_EVIDENCE_REPORT_MAX_CHARS - 1)}😀${'b'.repeat(50)}`;
    const reportPath = writeReport('unicode.txt', content);

    const result = composeOrgTaskEvidenceReportBody(reportPath);
    const summary = result.body.split('\nReport: ')[0];

    expect(result.truncated).toBe(true);
    expect(summary).toBe(`${'a'.repeat(ORG_TASK_EVIDENCE_REPORT_MAX_CHARS - 1)}😀`);
    expect(Array.from(summary)).toHaveLength(ORG_TASK_EVIDENCE_REPORT_MAX_CHARS);
    expect(summary.isWellFormed()).toBe(true);
  });

  it('counts the same lines for LF and CRLF renderings while reporting their byte difference', () => {
    const lines = ['alpha', 'beta', 'gamma'];
    const lfPath = writeReport('lf.txt', `${lines.join('\n')}\n`);
    const crlfPath = writeReport('crlf.txt', `${lines.join('\r\n')}\r\n`);

    const lf = composeOrgTaskEvidenceReportBody(lfPath);
    const crlf = composeOrgTaskEvidenceReportBody(crlfPath);

    expect(lf.lineCount).toBe(3);
    expect(crlf.lineCount).toBe(3);
    expect(lf.lineCount).toBe(crlf.lineCount);
    expect(crlf.byteLength - lf.byteLength).toBe(3);
    expect(countOrgTaskEvidenceReportLines('alpha\nbeta\ngamma\n')).toBe(3);
    expect(countOrgTaskEvidenceReportLines('alpha\r\nbeta\r\ngamma\r\n')).toBe(3);
  });

  it('rejects missing, unreadable, and empty report files with diagnosable errors', () => {
    const missingPath = path.join(tempDir, 'missing.txt');
    expect(() => composeOrgTaskEvidenceReportBody(missingPath)).toThrowError(
      OrgTaskEvidenceReportError
    );
    try {
      composeOrgTaskEvidenceReportBody(missingPath);
      expect.unreachable('missing report must throw');
    } catch (error) {
      expect(isOrgTaskEvidenceReportError(error)).toBe(true);
      const reportError = error as OrgTaskEvidenceReportError;
      expect(reportError.diagnostic.code).toBe('report_file_missing');
      expect(reportError.diagnostic.target).toBe(path.join(tempDir, 'missing.txt'));
      expect(reportError.message).toContain(path.join(tempDir, 'missing.txt'));
    }

    const directoryPath = path.join(tempDir, 'directory');
    fs.mkdirSync(directoryPath);
    try {
      composeOrgTaskEvidenceReportBody(directoryPath);
      expect.unreachable('directory report must throw');
    } catch (error) {
      expect(isOrgTaskEvidenceReportError(error)).toBe(true);
      expect((error as OrgTaskEvidenceReportError).diagnostic.code).toBe(
        'report_file_unreadable'
      );
    }

    const emptyPath = writeReport('empty.txt', '');
    try {
      composeOrgTaskEvidenceReportBody(emptyPath);
      expect.unreachable('empty report must throw');
    } catch (error) {
      expect(isOrgTaskEvidenceReportError(error)).toBe(true);
      const reportError = error as OrgTaskEvidenceReportError;
      expect(reportError.diagnostic.code).toBe('report_file_empty');
      expect(reportError.diagnostic.target).toBe(path.join(tempDir, 'empty.txt'));
      expect(reportError.message).toContain(path.join(tempDir, 'empty.txt'));
    }
  });

  it('validates acceptance driver and independent recorder combinations', () => {
    expect(() => validateOrgTaskAcceptanceDriver(makeTask({ driver: undefined }))).toThrow(OrgTaskAcceptanceError);
    expect(() => validateOrgTaskAcceptanceDriver(makeTask({ driver: '   ' }))).toThrow(/has no :DRIVER:/);
    expect(validateOrgTaskAcceptanceDriver(makeTask({ driver: '  driver-a  ' }))).toBe('driver-a');

    expect(() => validateOrgTaskAcceptanceRecorder(makeTask({ driver: undefined }), 'verifier-b')).toThrow(
      expect.objectContaining({ code: 'missing_driver' })
    );
    expect(() => validateOrgTaskAcceptanceRecorder(makeTask({ driver: 'driver-a' }), undefined)).toThrow(
      expect.objectContaining({ code: 'missing_recorder' })
    );
    expect(() => validateOrgTaskAcceptanceRecorder(makeTask({ driver: 'driver-a' }), '   ')).toThrow(
      expect.objectContaining({ code: 'missing_recorder' })
    );
    expect(() => validateOrgTaskAcceptanceRecorder(makeTask({ driver: 'driver-a' }), 'driver-a')).toThrow(
      expect.objectContaining({ code: 'recorder_matches_driver' })
    );
    expect(validateOrgTaskAcceptanceRecorder(makeTask({ driver: 'driver-a' }), '  verifier-b  ')).toBe(
      'verifier-b'
    );
  });
});
