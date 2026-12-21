import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  applyOrgTaskMutation,
  OrgTaskEditError,
  planOrgTaskMutation,
} from '../../src/core/org-task-editor.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

const DOING_TREE = [
  '#+TITLE: Tasks',
  '#+STARTUP: num',
  '#+TSPEC_TASK_MODEL: leaf-v1',
  '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
  '',
  '* DOING Parent',
  ':PROPERTIES:',
  ':ID: parent-1',
  ':END:',
  '** DOING Leaf',
  ':PROPERTIES:',
  ':ID: leaf-1',
  ':END:',
  '*** Acceptance Criteria',
  '- Leaf OK',
  '** TODO Downstream',
  ':PROPERTIES:',
  ':ID: down-1',
  ':DEPENDS_ON: parent-1',
  ':END:',
  '',
].join('\n');

const ABORTED_TREE = [
  '#+TITLE: Tasks',
  '#+STARTUP: num',
  '#+TSPEC_TASK_MODEL: leaf-v1',
  '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
  '',
  '* WAITING Parent',
  ':PROPERTIES:',
  ':ID: parent-2',
  ':END:',
  '** ABORTED Leaf',
  ':PROPERTIES:',
  ':ID: leaf-2',
  ':END:',
  '*** Acceptance Criteria',
  '- Leaf OK',
  '*** Cancellation',
  ':PROPERTIES:',
  ':REASON: crash',
  ':RECORDED_AT: 2026-12-08T00:00:00Z',
  ':END:',
  'The worker crashed.',
  '',
].join('\n');

describe('task unstart', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-unstart-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('refuses a DOING leaf without --force and leaves the bytes untouched', async () => {
    const filePath = path.join(tempDir, 'doing.org');
    const raw = Buffer.from(DOING_TREE, 'utf-8');
    fs.writeFileSync(filePath, raw);

    let error: unknown;
    try {
      planOrgTaskMutation(DOING_TREE, filePath, {
        type: 'unstart',
        taskId: 'id:leaf-1',
        reason: 'nobody is running it',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(OrgTaskEditError);
    expect((error as OrgTaskEditError).diagnostic.code).toBe('task_in_progress');

    await expect(
      applyOrgTaskMutation(filePath, {
        type: 'unstart',
        taskId: 'id:leaf-1',
        reason: 'nobody is running it',
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_in_progress' } });
    expect(Buffer.compare(fs.readFileSync(filePath), raw)).toBe(0);
  });

  it('returns a DOING leaf to TODO with --force, appends the audit record, and returns its parent to TODO', async () => {
    const filePath = path.join(tempDir, 'doing-force.org');
    fs.writeFileSync(filePath, DOING_TREE, 'utf-8');

    const mutation = {
      type: 'unstart' as const,
      taskId: 'id:leaf-1',
      reason: 'orch run ended before dispatch',
      force: true,
      recordedAt: '2026-12-08T02:00:00Z',
    };
    const preview = planOrgTaskMutation(DOING_TREE, filePath, mutation);
    expect(preview.changed).toBe(true);
    expect(preview.summary).toContain('DOING to TODO');
    expect(preview.details).toMatchObject({
      taskId: 'leaf-1',
      state: 'TODO',
      fromState: 'DOING',
      force: true,
      reason: 'orch run ended before dispatch',
    });
    expect(preview.nextContent).toContain('** TODO Leaf');
    expect(preview.nextContent).toContain('* TODO Parent');
    expect(preview.nextContent).toContain('[REOPENED]');
    expect(preview.nextContent).toContain('orch run ended before dispatch');

    const applied = await applyOrgTaskMutation(filePath, mutation, {
      previewHash: preview.previewHash,
    });
    expect(applied.applied).toBe(true);

    const after = parseOrgTasksDocument(fs.readFileSync(filePath, 'utf-8'), filePath);
    const states = new Map(after.tasks.map((entry) => [entry.task.id, entry.task.state]));
    expect(states.get('leaf-1')).toBe('TODO');
    expect(states.get('parent-1')).toBe('TODO');
    expect(states.get('down-1')).toBe('TODO');
  });

  it('returns an ABORTED leaf to TODO without --force and keeps its cancellation history', async () => {
    const filePath = path.join(tempDir, 'aborted.org');
    fs.writeFileSync(filePath, ABORTED_TREE, 'utf-8');

    const preview = planOrgTaskMutation(ABORTED_TREE, filePath, {
      type: 'unstart',
      taskId: 'id:leaf-2',
      reason: 'retry after crash',
      recordedAt: '2026-12-08T03:00:00Z',
    });
    expect(preview.details).toMatchObject({ state: 'TODO', fromState: 'ABORTED' });
    expect(preview.details.force).toBeUndefined();
    expect(preview.nextContent).toContain('** TODO Leaf');

    await applyOrgTaskMutation(
      filePath,
      {
        type: 'unstart',
        taskId: 'id:leaf-2',
        reason: 'retry after crash',
        recordedAt: '2026-12-08T03:00:00Z',
      },
      { previewHash: preview.previewHash }
    );

    const after = fs.readFileSync(filePath, 'utf-8');
    expect(after).toContain('** TODO Leaf');
    expect(after).toContain('*** Cancellation');
    expect(after).toContain('The worker crashed.');
  });

  it('refuses parents and DONE leaves', async () => {
    const filePath = path.join(tempDir, 'gates.org');
    fs.writeFileSync(filePath, DOING_TREE, 'utf-8');

    for (const [taskId, code] of [
      ['id:parent-1', 'parent_task_not_unstartable'],
      ['id:down-1', 'task_not_doing'],
    ] as const) {
      await expect(
        applyOrgTaskMutation(filePath, {
          type: 'unstart',
          taskId,
          reason: 'gate check',
          force: true,
        })
      ).rejects.toMatchObject({ diagnostic: { code } });
    }
  });

  it('rejects a late acceptance after the leaf returns to TODO', async () => {
    const filePath = path.join(tempDir, 'late-done.org');
    fs.writeFileSync(filePath, DOING_TREE, 'utf-8');
    const preview = planOrgTaskMutation(DOING_TREE, filePath, {
      type: 'unstart',
      taskId: 'id:leaf-1',
      reason: 'worker stopped',
      force: true,
    });
    await applyOrgTaskMutation(
      filePath,
      { type: 'unstart', taskId: 'id:leaf-1', reason: 'worker stopped', force: true },
      { previewHash: preview.previewHash }
    );

    await expect(
      applyOrgTaskMutation(filePath, { type: 'accept', taskId: 'id:leaf-1', recorder: 'tester-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_verify' } });
  });

  it('rejects a stale preview hash', async () => {
    const filePath = path.join(tempDir, 'stale.org');
    fs.writeFileSync(filePath, DOING_TREE, 'utf-8');
    const preview = planOrgTaskMutation(DOING_TREE, filePath, {
      type: 'unstart',
      taskId: 'id:leaf-1',
      reason: 'worker stopped',
      force: true,
    });

    await expect(
      applyOrgTaskMutation(
        filePath,
        { type: 'unstart', taskId: 'id:leaf-1', reason: 'worker stopped', force: true },
        { previewHash: preview.previewHash.replace(/^./, (ch) => (ch === 'a' ? 'b' : 'a')) }
      )
    ).rejects.toMatchObject({ diagnostic: { code: 'preview_hash_mismatch' } });
  });
});
