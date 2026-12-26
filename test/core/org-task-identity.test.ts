import { describe, expect, it } from 'vitest';
import {
  allocateOrgTaskHandle,
  claimOrgTaskHandle,
  indexOrgTasks,
  requireOrgTaskHandle,
} from '../../src/core/org-task-identity.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

const source = [
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '* TODO First', ':PROPERTIES:', ':ID: 12345678-aaaa', ':HANDLE: check-audio', ':END:',
  '* TODO Second', ':PROPERTIES:', ':ID: 12345678-bbbb', ':END:',
].join('\n');

describe('persisted task handles', () => {
  it('resolves and projects an existing handle without using position or UUID', () => {
    const tasks = parseOrgTasksDocument(source, 'tasks.org').tasks.map(({ task }) => task);
    const index = indexOrgTasks(tasks);
    expect(index.resolveSelector('check-audio')).toMatchObject({ status: 'found', task: { id: '12345678-aaaa' } });
    expect(index.resolveSelector('task:check-audio')).toMatchObject({ status: 'found', task: { id: '12345678-aaaa' } });
    expect(requireOrgTaskHandle(tasks[0], 'tasks.org')).toBe('check-audio');
    expect(() => requireOrgTaskHandle(tasks[1], 'tasks.org')).toThrow(
      /12345678-bbbb.*:HANDLE:.*tspec task migrate-handles --change <name>/
    );
  });

  it('allocates deterministic unique handles with UUID-derived suffixes on collision', () => {
    const used = new Set(['check-audio']);
    expect(
      allocateOrgTaskHandle('Check Audio', 'a1b2c3d4-0000-4000-8000-000000000001', used)
    ).toBe('check-audio-a1b2c3d4');
    expect(
      allocateOrgTaskHandle('Check Audio', 'a1b2c3d4-9999-4000-8000-000000000002', used)
    ).toBe('check-audio-a1b2c3d49');
    expect(
      claimOrgTaskHandle('check-audio', 'e5f6a7b8-1111-4000-8000-000000000003', used)
    ).toBe('check-audio-e5f6a7b8');
    expect(allocateOrgTaskHandle('任务标题', 'fallback_id_9', used)).toBe('fallback-id-9');
    expect(allocateOrgTaskHandle('!!!', '!!!', used)).toBe('task');
    expect(claimOrgTaskHandle('custom_slug', '11112222-3333-4444-5555-666677778888', used)).toBe(
      'custom_slug'
    );
  });
});
