import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  migrateOrgTaskCriteriaContent,
  migrateOrgTaskCriteriaFile,
} from '../../src/core/org-task-criterion-migration.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const TASK_PARENT_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const TASK_CHILD_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const EXISTING_CRIT_ID = 'cccccccc-3333-4333-8333-333333333333';
const EXISTING_EVID_ID = 'dddddddd-4444-4444-8444-444444444444';

function buildLegacyFixture(eol: '\n' | '\r\n'): string {
  return [
    '#+TITLE: Migration Fixture',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '',
    '* TODO Parent task',
    ':PROPERTIES:',
    `:ID: ${TASK_PARENT_ID}`,
    ':HANDLE: parent-task',
    ':END:',
    'Parent direct body.',
    '',
    '** TODO Child task',
    ':PROPERTIES:',
    `:ID: ${TASK_CHILD_ID}`,
    ':HANDLE: child-task',
    `:DEPENDS_ON: ${TASK_PARENT_ID}`,
    ':DRIVER: orca',
    ':END:',
    'Child direct body.',
    '*** Acceptance Criteria',
    '**** Existing criterion',
    ':PROPERTIES:',
    `:ID: ${EXISTING_CRIT_ID}`,
    ':SLUG: existing-criterion',
    ':VERIFIER: script:checks/verify.py',
    ':INPUT: {"target":"staging"}',
    ':END:',
    'Checks staging policy.',
    '**** Unidentified criterion',
    ':PROPERTIES:',
    ':VERIFIER: intelligence',
    ':END:',
    'Manual review body.',
    '*** Evidence',
    '**** [PASS] Existing audit record',
    ':PROPERTIES:',
    `:ID: ${EXISTING_EVID_ID}`,
    ':SLUG: record-1',
    ':RESULT: pass',
    ':CRITERIA_SHA256: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    ':RECORDED_AT: 2026-12-26T12:00:00.000Z',
    ':STAGE: independent',
    ':RECORDER: verifier-a',
    ':END:',
    'Preserved audit evidence body.',
    '**** Shared material note',
    'Unstructured supporting note without a verdict.',
    '',
  ].join(eol);
}

describe('org-task-criterion-migration (Scenario: 既有验收材料一次性迁移)', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-criterion-migrate-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  for (const [label, eol] of [
    ['LF (macOS/Linux)', '\n'],
    ['CRLF (Windows)', '\r\n'],
  ] as const) {
    it(`migrates legacy containers with ${label}, preserves identities/deps/bodies/history, and is idempotent on rerun`, async () => {
      const filePath = path.join(tempDir, 'tasks.org');
      const original = buildLegacyFixture(eol);
      await fs.writeFile(filePath, original, 'utf-8');

      const first = await migrateOrgTaskCriteriaFile(filePath);
      expect(first.ok).toBe(true);
      expect(first.changed).toBe(true);
      expect(first.diagnostics).toEqual([]);
      expect(first.migratedContainers).toBe(2);
      expect(first.assignedIds).toBe(2);
      expect(first.assignedSlugs).toBe(2);

      const migrated = await fs.readFile(filePath, 'utf-8');
      expect(migrated).toBe(first.content);
      if (eol === '\r\n') {
        expect(migrated).toContain('\r\n');
        expect(migrated.replace(/\r\n/g, '')).not.toContain('\n');
      } else {
        expect(migrated).not.toContain('\r');
      }

      const parsed = parseOrgTasksDocument(migrated, filePath);
      expect(parsed.tasks).toHaveLength(2);
      const child = parsed.tasks.find((entry) => entry.task.id === TASK_CHILD_ID)!.task;
      expect(child.parentId).toBe(TASK_PARENT_ID);
      expect(child.dependencies).toEqual([TASK_PARENT_ID]);
      expect(child.description).toBe('Child direct body.');

      expect(child.criteriaEntries).toHaveLength(2);
      expect(child.criteriaEntries[0]).toMatchObject({
        id: EXISTING_CRIT_ID,
        slug: 'existing-criterion',
        title: 'Existing criterion',
        body: 'Checks staging policy.',
        verifier: { kind: 'script', path: 'checks/verify.py' },
        input: { target: 'staging' },
      });
      expect(child.criteriaEntries[1].id).toMatch(UUID_PATTERN);
      expect(child.criteriaEntries[1]).toMatchObject({
        slug: 'unidentified-criterion',
        title: 'Unidentified criterion',
        body: 'Manual review body.',
        verifier: { kind: 'intelligence' },
      });

      expect(child.evidenceEntries).toHaveLength(2);
      expect(child.evidenceEntries[0]).toMatchObject({
        id: EXISTING_EVID_ID,
        slug: 'record-1',
        title: '[PASS] Existing audit record',
        body: 'Preserved audit evidence body.',
      });
      expect(migrated).toContain(':RESULT: pass');
      expect(migrated).toContain(':STAGE: independent');
      expect(migrated).toContain(':RECORDER: verifier-a');
      expect(migrated).toContain(':CRITERIA_SHA256: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
      expect(child.evidenceEntries[1].id).toMatch(UUID_PATTERN);
      expect(child.evidenceEntries[1]).toMatchObject({
        slug: 'shared-material-note',
        title: 'Shared material note',
        body: 'Unstructured supporting note without a verdict.',
      });

      const second = await migrateOrgTaskCriteriaFile(filePath);
      expect(second.ok).toBe(true);
      expect(second.changed).toBe(false);
      expect(second.content).toBe(migrated);
      expect(second.assignedIds).toBe(0);
      expect(second.assignedSlugs).toBe(0);
      expect(await fs.readFile(filePath, 'utf-8')).toBe(migrated);
    });
  }

  it('refuses to write on unsplittable prose, missing verifier, duplicate containers, container drawers, legacy prefixes, invalid input, or legacy bridge keys', async () => {
    const cases: Array<{ name: string; content: string; expectedCode: string }> = [
      {
        name: 'unsplittable bullet list',
        expectedCode: 'unsplittable_container_body',
        content: [
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
          '* TODO Leaf',
          ':PROPERTIES:',
          `:ID: ${TASK_PARENT_ID}`,
          ':END:',
          '** Acceptance Criteria',
          '- flat bullet without heading',
          '',
        ].join('\n'),
      },
      {
        name: 'missing verifier',
        expectedCode: 'missing_verifier',
        content: [
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
          '* TODO Leaf',
          ':PROPERTIES:',
          `:ID: ${TASK_PARENT_ID}`,
          ':END:',
          '** Acceptance Criteria',
          '*** No verifier entry',
          'Cannot guess script vs intelligence.',
          '',
        ].join('\n'),
      },
      {
        name: 'duplicate containers',
        expectedCode: 'duplicate_container',
        content: [
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
          '* TODO Leaf',
          ':PROPERTIES:',
          `:ID: ${TASK_PARENT_ID}`,
          ':END:',
          '** Acceptance Criteria',
          '** Criteria',
          '',
        ].join('\n'),
      },
      {
        name: 'container drawer',
        expectedCode: 'container_has_drawer',
        content: [
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
          '* TODO Leaf',
          ':PROPERTIES:',
          `:ID: ${TASK_PARENT_ID}`,
          ':END:',
          '** Criteria',
          ':PROPERTIES:',
          `:ID: ${EXISTING_CRIT_ID}`,
          ':END:',
          '',
        ].join('\n'),
      },
      {
        name: 'legacy Criterion prefix',
        expectedCode: 'ambiguous_entry_prefix',
        content: [
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
          '* TODO Leaf',
          ':PROPERTIES:',
          `:ID: ${TASK_PARENT_ID}`,
          ':END:',
          '** Criteria',
          '*** Criterion: Legacy prefixed item',
          ':PROPERTIES:',
          ':VERIFIER: intelligence',
          ':END:',
          'Body text.',
          '',
        ].join('\n'),
      },
      {
        name: 'direct legacy entry under task',
        expectedCode: 'direct_legacy_entry',
        content: [
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
          '* TODO Leaf',
          ':PROPERTIES:',
          `:ID: ${TASK_PARENT_ID}`,
          ':END:',
          '** Evidence: Stray entry',
          'Body text.',
          '',
        ].join('\n'),
      },
      {
        name: 'intelligence with INPUT',
        expectedCode: 'invalid_input',
        content: [
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
          '* TODO Leaf',
          ':PROPERTIES:',
          `:ID: ${TASK_PARENT_ID}`,
          ':END:',
          '** Criteria',
          '*** Wrong input placement',
          ':PROPERTIES:',
          ':VERIFIER: intelligence',
          ':INPUT: {"a":1}',
          ':END:',
          'Body text.',
          '',
        ].join('\n'),
      },
      {
        name: 'legacy bridge key',
        expectedCode: 'forbidden_legacy_bridge_key',
        content: [
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
          '* TODO Leaf',
          ':PROPERTIES:',
          `:ID: ${TASK_PARENT_ID}`,
          ':END:',
          '** Criteria',
          '*** Old bridge item',
          ':PROPERTIES:',
          ':VERIFIER: intelligence',
          ':ACCEPTANCE_DEPENDS_ON: foo',
          ':END:',
          'Body text.',
          '',
        ].join('\n'),
      },
    ];

    for (const testCase of cases) {
      const filePath = path.join(tempDir, `${testCase.expectedCode}.org`);
      await fs.writeFile(filePath, testCase.content, 'utf-8');
      const result = await migrateOrgTaskCriteriaFile(filePath);
      expect(result.ok, testCase.name).toBe(false);
      expect(result.changed, testCase.name).toBe(false);
      expect(result.diagnostics.some((diag) => diag.code === testCase.expectedCode), testCase.name).toBe(true);
      expect(await fs.readFile(filePath, 'utf-8'), testCase.name).toBe(testCase.content);
    }
  });

  it('supports dryRun without mutating valid files on disk', async () => {
    const filePath = path.join(tempDir, 'dryrun.org');
    const original = buildLegacyFixture('\n');
    await fs.writeFile(filePath, original, 'utf-8');

    const result = await migrateOrgTaskCriteriaFile(filePath, { dryRun: true });
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(await fs.readFile(filePath, 'utf-8')).toBe(original);
  });

  it('handles Chinese legacy container headings identically', () => {
    const input = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO 中文任务',
      ':PROPERTIES:',
      `:ID: ${TASK_PARENT_ID}`,
      ':END:',
      '** 验收标准',
      '*** Check build',
      ':PROPERTIES:',
      ':VERIFIER: intelligence',
      ':END:',
      '确认构建通过。',
      '** 验收结果',
      '*** Build log',
      '构建输出。',
      '',
    ].join('\n');

    const result = migrateOrgTaskCriteriaContent({ content: input, sourcePath: 'tasks.org' });
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.migratedContainers).toBe(2);
    expect(result.content).toContain('** Criteria');
    expect(result.content).toContain('** Evidences');
    const parsed = parseOrgTasksDocument(result.content, 'tasks.org');
    expect(parsed.tasks[0].task.criteriaEntries).toHaveLength(1);
    expect(parsed.tasks[0].task.evidenceEntries).toHaveLength(1);
  });
});
