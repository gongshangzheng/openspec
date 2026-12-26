import { describe, expect, it } from 'vitest';
import {
  allocateOrgTaskHandle,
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
    expect(() => requireOrgTaskHandle(tasks[1], 'tasks.org')).toThrow(/12345678-bbbb.*HANDLE.*migra/i);
  });

  it('allocates deterministic unique kebab-case handles without missing-handle fallbacks', () => {
    const used = new Set(['check-audio']);
    expect(allocateOrgTaskHandle('Check Audio', 'id-1', used)).toBe('check-audio-2');
    expect(allocateOrgTaskHandle('Check Audio', 'id-2', used)).toBe('check-audio-3');
    expect(allocateOrgTaskHandle('任务标题', 'fallback_id_9', used)).toBe('fallback-id-9');
    expect(allocateOrgTaskHandle('!!!', '!!!', used)).toBe('task');
  });
});
