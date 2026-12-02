import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as nodeFs } from 'node:fs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { acquireFileLock, releaseFileLock } from '../../src/core/file-state.js';
import { parseOrgTasksDocument, readOrgTasks } from '../../src/core/parsers/org-tasks.js';
import {
  OrgTaskEditError,
  applyOrgTaskMutation,
  computePreviewHash,
  computeSnapshotHash,
  planOrgTaskMutation,
} from '../../src/core/org-task-editor.js';

describe('org-task-editor', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-org-editor-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('computes deterministic snapshot and preview hashes, applies directly without confirmation, and rejects stale previewHash drift', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const initial = [
      '#+TITLE: Tasks',
      '',
      '* TODO Existing',
      ':PROPERTIES:',
      ':TASK_ID: 1.1',
      ':END:',
      '** 描述',
      'Initial work',
      '** 验收标准',
      'Works',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    const mutation = {
      type: 'create' as const,
      id: '1.2',
      title: 'Follow up',
      description: 'Second task',
      criteria: 'Verified',
      dependsOn: ['1.1'],
    };
    const planA = planOrgTaskMutation(initial, sourcePath, mutation);
    const planB = planOrgTaskMutation(initial, sourcePath, mutation);
    expect(planA.snapshotHash).toBe(computeSnapshotHash(initial));
    expect(planA.previewHash).toBe(planB.previewHash);
    expect(planA.previewHash).toBe(
      computePreviewHash(planA.snapshotHash, { ...mutation, title: '  Follow up  ' })
    );

    // Direct execution without confirmation writes cleanly.
    const applied = await applyOrgTaskMutation(sourcePath, mutation);
    expect(applied.applied).toBe(true);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toContain(':TASK_ID: 1.2');

    // Reset and simulate concurrent external modification -> stale previewHash must still fail.
    await nodeFs.writeFile(sourcePath, initial + '# external edit\n', 'utf-8');
    await expect(
      applyOrgTaskMutation(sourcePath, mutation, {
        previewHash: planA.previewHash,
      })
    ).rejects.toMatchObject({ name: 'OrgTaskEditError', diagnostic: { code: 'preview_hash_mismatch' } });
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(initial + '# external edit\n');
  });

  it('creates tasks with canonical English sections, target groups, anchors, and unique ID checks', () => {
    const source = [
      '#+STARTUP: num',
      '',
      '* Build',
      '** TODO First',
      ':PROPERTIES:',
      ':TASK_ID: 1.1',
      ':END:',
      '*** 描述',
      'First body',
      '*** 验收标准',
      'First done',
      '',
      '* Verify',
      '',
    ].join('\n');

    const created = planOrgTaskMutation(source, 'tasks.org', {
      type: 'create',
      id: '1.2',
      title: 'Middle check',
      description: 'Check build output',
      criteria: 'All checks pass',
      dependsOn: ['1.1'],
      group: 'Verify',
      position: 'start',
    });

    const parsed = readOrgTasks(created.nextContent, 'tasks.org');
    expect(parsed.map((t) => [t.id, t.state, t.dependencies])).toEqual([
      ['1.1', 'TODO', []],
      ['1.2', 'TODO', ['1.1']],
    ]);
    expect(created.nextContent).toContain('** TODO Middle check\n:PROPERTIES:\n:TASK_ID: 1.2\n:DEPENDS_ON: 1.1\n:END:\n*** Description\nCheck build output\n*** Acceptance Criteria\nAll checks pass');

    expect(() =>
      planOrgTaskMutation(created.nextContent, 'tasks.org', {
        type: 'create',
        id: '1.2',
        title: 'Duplicate ID',
      })
    ).toThrow(/already exists/);
  });

  it('edits title, description, criteria, dependencies, and custom sections while preserving DONE state and raw evidence', () => {
    const evidence = [
      '*** Evidence',
      '**** DONE Verified earlier',
      '  raw ~evidence~ preserved',
      '',
    ].join('\n');
    const source = [
      '* Group',
      '** DONE Original title',
      ':PROPERTIES:',
      ':TASK_ID: 1.1',
      ':CUSTOM_PROP: keep-me',
      ':END:',
      '*** 描述',
      'Old *desc*',
      '*** 验收标准',
      'Old criteria',
      evidence.trimEnd(),
      '*** Notes',
      'Old note',
      '',
    ].join('\n');

    const edited = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: '1.1',
      title: 'Updated title',
      description: 'New *desc*',
      criteria: 'New criteria',
      custom: [
        { title: 'Notes', content: 'Updated note' },
        { title: 'Links', content: 'https://example.com' },
      ],
    });

    const tasks = readOrgTasks(edited.nextContent, 'tasks.org');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: '1.1',
      state: 'DONE',
      title: 'Updated title',
      description: 'New *desc*',
      criteria: 'New criteria',
      custom: [
        { title: 'Notes', content: 'Updated note\n' },
        { title: 'Links', content: 'https://example.com\n' },
      ],
    });
    expect(tasks[0].evidence).toContain('**** DONE Verified earlier\n  raw ~evidence~ preserved');
    expect(edited.nextContent).toContain(':CUSTOM_PROP: keep-me');
  });

  it('blocks removal of DONE tasks, tasks with evidence, and tasks referenced by DEPENDS_ON', () => {
    const source = [
      '* DONE Completed',
      ':PROPERTIES:',
      ':TASK_ID: 1.0',
      ':END:',
      '* TODO With evidence',
      ':PROPERTIES:',
      ':TASK_ID: 1.1',
      ':END:',
      '** 验收结果',
      'Recorded proof',
      '* TODO Referenced base',
      ':PROPERTIES:',
      ':TASK_ID: 1.2',
      ':END:',
      '* TODO Dependent',
      ':PROPERTIES:',
      ':TASK_ID: 1.3',
      ':DEPENDS_ON: 1.2',
      ':END:',
      '* TODO Isolated removable',
      ':PROPERTIES:',
      ':TASK_ID: 1.4',
      ':END:',
      '',
    ].join('\n');

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', { type: 'remove', taskId: '1.0' })
    ).toThrow(/DONE/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', { type: 'remove', taskId: '1.1' })
    ).toThrow(/existing Evidence/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', { type: 'remove', taskId: '1.2' })
    ).toThrow(/1\.3/);

    const removed = planOrgTaskMutation(source, 'tasks.org', { type: 'remove', taskId: '1.4' });
    expect(readOrgTasks(removed.nextContent, 'tasks.org').map((t) => t.id)).toEqual([
      '1.0',
      '1.1',
      '1.2',
      '1.3',
    ]);
  });

  it('reorders non-continuous tasks within the same group while keeping unselected tasks in place', () => {
    const source = [
      '* Implementation',
      '** TODO A',
      ':PROPERTIES:',
      ':TASK_ID: A',
      ':END:',
      '** TODO B',
      ':PROPERTIES:',
      ':TASK_ID: B',
      ':END:',
      '** TODO C',
      ':PROPERTIES:',
      ':TASK_ID: C',
      ':END:',
      '** TODO D',
      ':PROPERTIES:',
      ':TASK_ID: D',
      ':END:',
      '** TODO E',
      ':PROPERTIES:',
      ':TASK_ID: E',
      ':END:',
      '',
    ].join('\n');

    const reordered = planOrgTaskMutation(source, 'tasks.org', {
      type: 'reorder',
      taskIds: ['D', 'A'],
    });
    expect(readOrgTasks(reordered.nextContent, 'tasks.org').map((t) => t.id)).toEqual([
      'D',
      'B',
      'C',
      'A',
      'E',
    ]);
  });

  it('moves task subtrees across groups with path resolution, ambiguity checks, and star-level shifts', () => {
    const source = [
      '\uFEFF#+TITLE: Tasks',
      '#+STARTUP: num',
      '',
      '* ParentA',
      '** Shared',
      '*** TODO Task A',
      ':PROPERTIES:',
      ':TASK_ID: A',
      ':END:',
      '**** 描述',
      'Keep *inline* ~markup~.',
      '**** 验收结果',
      '***** TODO Quoted evidence',
      '#+BEGIN_SRC org',
      '* Not a heading inside src',
      '#+END_SRC',
      '* ParentB',
      '** Shared',
      '** UniqueTarget',
      '*** TODO Task B',
      ':PROPERTIES:',
      ':TASK_ID: B',
      ':END:',
      '',
    ].join('\r\n');

    // Ambiguous short group name fails loudly.
    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'move',
        taskId: 'A',
        group: 'Shared',
      })
    ).toThrow(/ParentA\/Shared, ParentB\/Shared/);

    // Move A from level 3 (ParentA/Shared) to top-level ('/') at start -> level 1!
    const movedToRoot = planOrgTaskMutation(source, 'tasks.org', {
      type: 'move',
      taskId: 'A',
      group: '/',
      position: 'start',
    });
    expect(movedToRoot.nextContent.startsWith('\uFEFF#+TITLE: Tasks\r\n')).toBe(true);
    expect(movedToRoot.nextContent).toContain('\r\n* TODO Task A\r\n');
    expect(movedToRoot.nextContent).toContain('\r\n** 描述\r\nKeep *inline* ~markup~.\r\n');
    expect(movedToRoot.nextContent).toContain('\r\n** 验收结果\r\n*** TODO Quoted evidence\r\n');
    expect(movedToRoot.nextContent).toContain('\r\n* Not a heading inside src\r\n');

    // Move A into ParentB/Shared using full path -> level 3!
    const movedToPath = planOrgTaskMutation(source, 'tasks.org', {
      type: 'move',
      taskId: 'A',
      group: 'ParentB/Shared',
      position: 'end',
    });
    expect(readOrgTasks(movedToPath.nextContent, 'tasks.org').map((t) => t.id)).toEqual(['A', 'B']);
    expect(movedToPath.nextContent).toContain('*** TODO Task A\r\n');
    expect(movedToPath.nextContent).toContain('***** TODO Quoted evidence\r\n');
  });

  it('rejects dependency inversions on create, edit, reorder, and move without rewriting dependencies', () => {
    const source = [
      '* TODO Base',
      ':PROPERTIES:',
      ':TASK_ID: 1.1',
      ':END:',
      '* TODO Consumer',
      ':PROPERTIES:',
      ':TASK_ID: 1.2',
      ':DEPENDS_ON: 1.1',
      ':END:',
      '',
    ].join('\n');

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'reorder',
        taskIds: ['1.2', '1.1'],
      })
    ).toThrow(/Dependency conflict.*1\.2.*1\.1/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'move',
        taskId: '1.2',
        before: '1.1',
      })
    ).toThrow(/Dependency conflict/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'edit',
        taskId: '1.1',
        dependsOn: ['1.2'],
      })
    ).toThrow(/Dependency conflict/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'create',
        id: '1.0',
        title: 'Too early',
        dependsOn: ['1.2'],
        before: '1.1',
      })
    ).toThrow(/Dependency conflict/);
  });

  it('splits TODO tasks, inherits dependencies & evidence on first task, updates downstream DEPENDS_ON, and rejects DONE', () => {
    const source = [
      '* TODO Setup',
      ':PROPERTIES:',
      ':TASK_ID: 1.0',
      ':END:',
      '* TODO Build core',
      ':PROPERTIES:',
      ':TASK_ID: 1.2',
      ':DEPENDS_ON: 1.0',
      ':END:',
      '** 描述',
      'Original combined scope',
      '** 验收标准',
      'Original criteria',
      '** 验收结果',
      '*** TODO Partial check',
      '  kept evidence',
      '* TODO Integrate',
      ':PROPERTIES:',
      ':TASK_ID: 2.1',
      ':DEPENDS_ON: 1.0, 1.2',
      ':END:',
      '* DONE Already done',
      ':PROPERTIES:',
      ':TASK_ID: 3.0',
      ':END:',
      '',
    ].join('\n');

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'split',
        taskId: '3.0',
        parts: [
          { id: '3.0a', title: 'Part A' },
          { id: '3.0b', title: 'Part B' },
        ],
      })
    ).toThrow(/DONE/);

    const split = planOrgTaskMutation(source, 'tasks.org', {
      type: 'split',
      taskId: '1.2',
      parts: [
        { id: '1.2a', title: 'Build parser', description: 'Parser', criteria: 'Parser passes' },
        {
          id: '1.2b',
          title: 'Build writer',
          description: 'Writer',
          criteria: 'Writer passes',
          dependsOn: ['1.2a'],
        },
      ],
    });

    const tasks = readOrgTasks(split.nextContent, 'tasks.org');
    expect(tasks.map((t) => [t.id, t.dependencies])).toEqual([
      ['1.0', []],
      ['1.2a', ['1.0']],
      ['1.2b', ['1.2a']],
      ['2.1', ['1.0', '1.2a', '1.2b']],
      ['3.0', []],
    ]);
    expect(tasks[1].evidence).toContain('kept evidence');
    expect(tasks[2].evidence).toBeUndefined();
  });

  it('writes atomically under .tasks.org.lock, preserves file permissions, and reports lock holder metadata on timeout', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const initial = [
      '* TODO Initial',
      ':PROPERTIES:',
      ':TASK_ID: 1.1',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');
    if (process.platform !== 'win32') {
      await nodeFs.chmod(sourcePath, 0o644);
    }

    const editResult = await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: '1.1',
      title: 'Updated via lock',
    });
    expect(editResult.applied).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
    if (process.platform !== 'win32') {
      expect(fs.statSync(sourcePath).mode & 0o777).toBe(0o644);
    }

    const held = await acquireFileLock({
      lockPath,
      errorFor: () => new Error('unexpected'),
    });
    try {
      await expect(
        applyOrgTaskMutation(
          sourcePath,
          { type: 'edit', taskId: '1.1', title: 'Blocked' },
          { lockTimeoutMs: 60 }
        )
      ).rejects.toThrow(new RegExp(`PID ${process.pid}`));
      expect(fs.existsSync(lockPath)).toBe(true);
    } finally {
      await releaseFileLock(held, lockPath);
    }
  });

  it('appends structured evidence into missing or existing Evidence/验收结果 sections while preserving BOM, CRLF, header, and inline markup', async () => {
    const crlfBom =
      '\uFEFF' +
      [
        '#+TITLE: Evidence Test',
        '#+STARTUP: num',
        '',
        '* Group',
        '** TODO Task without evidence',
        ':PROPERTIES:',
        ':TASK_ID: 1.1',
        ':END:',
        '*** 描述',
        'Uses *bold* and ~code~.',
        '*** 验收标准',
        'Unit check passes.',
        '',
        '** TODO Task with English Evidence',
        ':PROPERTIES:',
        ':TASK_ID: 1.2',
        ':END:',
        '*** Acceptance Criteria',
        'Integration passes.',
        '*** Evidence',
        '**** DONE Legacy manual note',
        '  kept verbatim',
        '',
        '** TODO Task missing criteria',
        ':PROPERTIES:',
        ':TASK_ID: 1.3',
        ':END:',
        '',
      ].join('\r\n');

    expect(() =>
      planOrgTaskMutation(crlfBom, 'tasks.org', {
        type: 'evidence',
        taskId: '1.3',
        result: 'pass',
        body: 'Cannot pass without criteria',
      })
    ).toThrow(/no acceptance criteria/i);

    const step1 = planOrgTaskMutation(crlfBom, 'tasks.org', {
      type: 'evidence',
      taskId: '1.1',
      result: 'pass',
      body: 'vitest passed',
      summary: 'Unit check ok',
      recordedAt: '2026-11-29T12:00:00.000Z',
    });
    expect(step1.nextContent.startsWith('\uFEFF')).toBe(true);
    expect(step1.nextContent.includes('\r\n')).toBe(true);
    expect(step1.nextContent.replace(/\r\n/g, '')).not.toContain('\n');
    expect(step1.nextContent).toContain('Uses *bold* and ~code~.');
    expect(step1.nextContent).toContain('*** Evidence\r\n**** [PASS] 2026-11-29T12:00:00.000Z Unit check ok');

    const step2 = planOrgTaskMutation(step1.nextContent, 'tasks.org', {
      type: 'evidence',
      taskId: '1.2',
      result: 'partial',
      body: 'macOS passed, Windows pending',
      recordedAt: '2026-11-29T12:05:00.000Z',
    });
    const parsed = readOrgTasks(step2.nextContent, 'tasks.org');
    expect(parsed[0].state).toBe('TODO');
    expect(parsed[1].state).toBe('TODO');
    expect(parsed[1].evidence).toContain('**** DONE Legacy manual note');
    expect(parsed[1].evidence).toContain('**** [PARTIAL] 2026-11-29T12:05:00.000Z macOS passed, Windows pending');
  });

  it('gates DONE transitions on valid matching evidence and dependencies, supports idempotent DONE, and reopens cleanly', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const initial = [
      '* Phase',
      '** TODO First task',
      ':PROPERTIES:',
      ':TASK_ID: 1.1',
      ':END:',
      '*** 验收标准',
      'First check',
      '',
      '** TODO Second task',
      ':PROPERTIES:',
      ':TASK_ID: 1.2',
      ':DEPENDS_ON: 1.1',
      ':END:',
      '*** 验收标准',
      'Second check',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    // Missing evidence blocks done without touching disk.
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: '1.1' })
    ).rejects.toThrow(/no passing verification evidence/i);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(initial);

    // Record partial -> still blocks done.
    await applyOrgTaskMutation(sourcePath, {
      type: 'evidence',
      taskId: '1.1',
      result: 'partial',
      body: 'Only half done',
      recordedAt: '2026-11-29T12:00:00.000Z',
    });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: '1.1' })
    ).rejects.toThrow(/latest matching evidence result is 'partial'/i);

    // Record pass on 1.2 while 1.1 is still TODO -> dependency blocks 1.2 done.
    await applyOrgTaskMutation(sourcePath, {
      type: 'evidence',
      taskId: '1.2',
      result: 'pass',
      body: '2 passed locally',
      recordedAt: '2026-11-29T12:01:00.000Z',
    });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: '1.2' })
    ).rejects.toThrow(/prerequisite dependencies.*1\.1/i);

    // Pass 1.1 -> done 1.1 -> idempotent done 1.1 -> done 1.2.
    await applyOrgTaskMutation(sourcePath, {
      type: 'evidence',
      taskId: '1.1',
      result: 'pass',
      body: '1 passed',
      recordedAt: '2026-11-29T12:02:00.000Z',
    });
    const done1 = await applyOrgTaskMutation(sourcePath, { type: 'done', taskId: '1.1' });
    expect(done1.applied).toBe(true);
    expect(done1.changed).toBe(true);

    const idempotent1 = await applyOrgTaskMutation(sourcePath, { type: 'done', taskId: '1.1' });
    expect(idempotent1.applied).toBe(false);
    expect(idempotent1.changed).toBe(false);

    const done2 = await applyOrgTaskMutation(sourcePath, { type: 'done', taskId: '1.2' });
    expect(done2.applied).toBe(true);

    // Reopen 1.1: flips to TODO, preserves history, appends [REOPENED], reports downstream 1.2, blocks immediate re-done.
    const reopened = await applyOrgTaskMutation(sourcePath, {
      type: 'reopen',
      taskId: '1.1',
      reason: 'Regression spotted by user',
      recordedAt: '2026-11-29T12:10:00.000Z',
    });
    expect(reopened.applied).toBe(true);
    expect(reopened.details.dependentTaskIds).toEqual(['1.2']);

    const afterReopen = readOrgTasks(reopened.nextContent, sourcePath);
    expect(afterReopen[0].state).toBe('TODO');
    expect(afterReopen[1].state).toBe('DONE');
    expect(afterReopen[0].evidence).toContain('**** [PASS] 2026-11-29T12:02:00.000Z');
    expect(afterReopen[0].evidence).toContain('**** [REOPENED] 2026-11-29T12:10:00.000Z');

    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: '1.1' })
    ).rejects.toThrow(/reopened/i);

    // Editing criteria on a DONE task (1.2) invalidates its done re-check.
    await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: '1.2',
      criteria: 'Second check updated',
    });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: '1.2' })
    ).rejects.toThrow(/stale/i);
  });

  it('initializes missing tasks.org and uses existing group headings on Day-0 create with previewHash drift protection', async () => {
    const missingTopLevelPath = path.join(tempDir, 'day0-top.org');
    const topPreview = planOrgTaskMutation('', missingTopLevelPath, {
      type: 'create',
      id: '1',
      title: 'Bootstrap top task',
      description: 'First step',
      criteria: 'Initial check passes',
    });
    expect(topPreview.preview).not.toContain('\n- \n');
    expect(topPreview.nextContent).toContain('#+TITLE: Tasks\n#+STARTUP: num\n#+TODO: TODO DOING | DONE CANCELLED\n\n* TODO Bootstrap top task\n');

    const topApplied = await applyOrgTaskMutation(missingTopLevelPath, {
      type: 'create',
      id: '1',
      title: 'Bootstrap top task',
      description: 'First step',
      criteria: 'Initial check passes',
    }, { previewHash: topPreview.previewHash });
    expect(topApplied.applied).toBe(true);
    expect(await nodeFs.readFile(missingTopLevelPath, 'utf-8')).toBe(topPreview.nextContent);

    const missingGroupedPath = path.join(tempDir, 'day0-grouped.org');
    const groupedSource = '#+TITLE: Tasks\n#+STARTUP: num\n\n* Phase 1\n** Build\n';
    await nodeFs.writeFile(missingGroupedPath, groupedSource);
    const groupedPreview = planOrgTaskMutation(groupedSource, missingGroupedPath, {
      type: 'create',
      id: '1.1.1',
      title: 'Nested setup',
      description: 'Create groups too',
      criteria: 'Group headings exist',
    });
    expect(groupedPreview.nextContent).toContain(
      '#+TITLE: Tasks\n#+STARTUP: num\n\n#+TODO: TODO DOING | DONE CANCELLED\n* Phase 1\n** Build\n*** TODO Nested setup\n'
    );

    const groupedApplied = await applyOrgTaskMutation(missingGroupedPath, {
      type: 'create',
      id: '1.1.1',
      title: 'Nested setup',
      description: 'Create groups too',
      criteria: 'Group headings exist',
    }, { previewHash: groupedPreview.previewHash });
    expect(groupedApplied.applied).toBe(true);
    expect(
      parseOrgTasksDocument(groupedApplied.nextContent, missingGroupedPath).tasks[0].groupPath
    ).toEqual(['Phase 1', 'Build']);

    // Concurrent creation between preview (missing file) and apply must fail with preview_hash_mismatch.
    const driftPath = path.join(tempDir, 'day0-drift.org');
    const driftPreview = planOrgTaskMutation('', driftPath, {
      type: 'create',
      id: '1',
      title: 'Expected first',
    });
    await nodeFs.writeFile(driftPath, '#+TITLE: Tasks\n#+STARTUP: num\n', 'utf-8');
    await expect(
      applyOrgTaskMutation(
        driftPath,
        { type: 'create', id: '1', title: 'Expected first' },
        { previewHash: driftPreview.previewHash }
      )
    ).rejects.toMatchObject({
      name: 'OrgTaskEditError',
      diagnostic: { code: 'preview_hash_mismatch' },
    });
  });
});
