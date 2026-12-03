import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as nodeFs } from 'node:fs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { acquireFileLock, releaseFileLock } from '../../src/core/file-state.js';
import {
  computeCriteriaSha256,
  evaluateOrgTasksReadiness,
} from '../../src/core/org-task-evidence.js';
import { parseOrgTasksDocument, readOrgTasks } from '../../src/core/parsers/org-tasks.js';
import { evaluateOrgTaskExecution, selectNextOrgTask } from '../../src/core/org-task-execution.js';
import {
  ORG_TASK_GRAPH_FILENAME,
  buildPersistedOrgTaskGraph,
  computeOrgTaskSourceSha256,
  loadOrgTaskGraph,
  validatePersistedOrgTaskGraph,
} from '../../src/core/org-task-graph-store.js';
import {
  OrgTaskEditError,
  applyOrgTaskMutation,
  computePreviewHash,
  computeSnapshotHash,
  planOrgTaskMutation,
  type OrgTaskMutation,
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
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Existing',
      ':PROPERTIES:',
      ':ID: existing',
      ':END:',
      'Initial work',
      '** Acceptance Criteria',
      'Works',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    const mutation = {
      type: 'edit' as const,
      taskId: 'id:existing',
      title: 'Follow up',
      description: 'Second task',
      criteria: 'Verified',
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
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toContain('* TODO Follow up');

    // Reset and simulate concurrent external modification -> stale previewHash must still fail.
    await nodeFs.writeFile(sourcePath, initial + '# external edit\n', 'utf-8');
    await expect(
      applyOrgTaskMutation(sourcePath, mutation, {
        previewHash: planA.previewHash,
      })
    ).rejects.toMatchObject({ name: 'OrgTaskEditError', diagnostic: { code: 'preview_hash_mismatch' } });
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(initial + '# external edit\n');
  });

  it('creates tasks with canonical direct body prose, parent positions, and unique ID checks', () => {
    const source = [
      '#+STARTUP: num',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Build',
      ':PROPERTIES:',
      ':ID: build',
      ':END:',
      '** TODO First',
      ':PROPERTIES:',
      ':ID: first',
      ':END:',
      'First body',
      '*** Acceptance Criteria',
      'First done',
      '',
      '* TODO Verify',
      ':PROPERTIES:',
      ':ID: verify',
      ':END:',
      '',
    ].join('\n');

    const created = planOrgTaskMutation(source, 'tasks.org', {
      type: 'create',
      id: '2.1',
      title: 'Middle check',
      description: 'Check build output',
      criteria: 'All checks pass',
      dependsOn: ['id:first'],
    });

    const parsed = readOrgTasks(created.nextContent, 'tasks.org');
    expect(parsed.map((t) => [t.position, t.state, t.dependencies])).toEqual([
      ['1', 'TODO', []],
      ['1.1', 'TODO', []],
      ['2', 'TODO', []],
      ['2.1', 'TODO', ['first']],
    ]);
    expect(created.nextContent).not.toMatch(/^\*+\s+Description\b/m);
    expect(created.nextContent).toContain('** TODO Middle check\n:PROPERTIES:\n:ID:');
    expect(created.nextContent).toContain(':DEPENDS_ON: first\n:END:\nCheck build output\n*** Acceptance Criteria\nAll checks pass');

    expect(() =>
      planOrgTaskMutation(created.nextContent, 'tasks.org', {
        type: 'create',
        id: '2.1',
        title: 'Duplicate position',
      })
    ).toThrow(/already occupied/);
  });

  it('edits title, description, criteria, dependencies, and custom sections while preserving DONE state and raw evidence', () => {
    const evidence = [
      '** Evidence',
      '*** DONE Verified earlier',
      '  raw ~evidence~ preserved',
      '',
    ].join('\n');
    const source = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Original title',
      ':PROPERTIES:',
      ':ID: 1.1',
      ':CUSTOM_PROP: keep-me',
      ':END:',
      'Old *desc*',
      '** Acceptance Criteria',
      'Old criteria',
      evidence.trimEnd(),
      '** Notes',
      'Old note',
      '',
    ].join('\n');

    const edited = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:1.1',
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
    expect(tasks[0].evidence).toContain('*** DONE Verified earlier\n  raw ~evidence~ preserved');
    expect(edited.nextContent).toContain(':CUSTOM_PROP: keep-me');
  });

  it('blocks removal of DONE tasks, tasks with evidence, and tasks referenced by DEPENDS_ON', () => {
    const source = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Completed',
      ':PROPERTIES:',
      ':ID: t0',
      ':END:',
      '* TODO With evidence',
      ':PROPERTIES:',
      ':ID: t1',
      ':END:',
      '** Evidence',
      'Recorded proof',
      '* TODO Referenced base',
      ':PROPERTIES:',
      ':ID: t2',
      ':END:',
      '* TODO Dependent',
      ':PROPERTIES:',
      ':ID: t3',
      ':DEPENDS_ON: t2',
      ':END:',
      '* TODO Isolated removable',
      ':PROPERTIES:',
      ':ID: t4',
      ':END:',
      '',
    ].join('\n');

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', { type: 'remove', taskId: 'id:t0' })
    ).toThrow(/DONE/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', { type: 'remove', taskId: 'id:t1' })
    ).toThrow(/existing Evidence/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', { type: 'remove', taskId: 'id:t2' })
    ).toThrow(/t3/);

    const removed = planOrgTaskMutation(source, 'tasks.org', { type: 'remove', taskId: 'id:t4' });
    expect(readOrgTasks(removed.nextContent, 'tasks.org').map((t) => t.id)).toEqual([
      't0',
      't1',
      't2',
      't3',
    ]);
  });

  it('reorders non-continuous sibling tasks while keeping unselected tasks in place', () => {
    const source = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Implementation',
      ':PROPERTIES:',
      ':ID: impl',
      ':END:',
      '** TODO A',
      ':PROPERTIES:',
      ':ID: A',
      ':END:',
      '** TODO B',
      ':PROPERTIES:',
      ':ID: B',
      ':END:',
      '** TODO C',
      ':PROPERTIES:',
      ':ID: C',
      ':END:',
      '** TODO D',
      ':PROPERTIES:',
      ':ID: D',
      ':END:',
      '** TODO E',
      ':PROPERTIES:',
      ':ID: E',
      ':END:',
      '',
    ].join('\n');

    const reordered = planOrgTaskMutation(source, 'tasks.org', {
      type: 'reorder',
      taskIds: ['id:D', 'id:A'],
    });
    expect(readOrgTasks(reordered.nextContent, 'tasks.org').map((t) => t.id)).toEqual([
      'impl',
      'D',
      'B',
      'C',
      'A',
      'E',
    ]);
  });

  it('moves task subtrees across parents with anchor resolution, descendant checks, and star-level shifts', () => {
    const source = [
      '\uFEFF#+TITLE: Tasks',
      '#+STARTUP: num',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO ParentA',
      ':PROPERTIES:',
      ':ID: parent-a',
      ':END:',
      '** TODO SharedA',
      ':PROPERTIES:',
      ':ID: shared-a',
      ':END:',
      '*** TODO Sibling A',
      ':PROPERTIES:',
      ':ID: sib-a',
      ':END:',
      '*** TODO Task A',
      ':PROPERTIES:',
      ':ID: A',
      ':END:',
      'Keep *inline* ~markup~.',
      '**** Evidence',
      '***** TODO Quoted evidence',
      '#+BEGIN_SRC org',
      '* Not a heading inside src',
      '#+END_SRC',
      '* TODO ParentB',
      ':PROPERTIES:',
      ':ID: parent-b',
      ':END:',
      '** TODO UniqueTarget',
      ':PROPERTIES:',
      ':ID: unique',
      ':END:',
      '*** TODO Task B',
      ':PROPERTIES:',
      ':ID: B',
      ':END:',
      '',
    ].join('\r\n');

    // Moving a parent after its own descendant fails loudly.
    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'move',
        taskId: 'id:parent-b',
        after: 'id:B',
      })
    ).toThrow(/descendant/i);

    // Move A from level 3 (ParentA/SharedA) before ParentA -> top-level level 1!
    const movedToRoot = planOrgTaskMutation(source, 'tasks.org', {
      type: 'move',
      taskId: 'id:A',
      before: 'id:parent-a',
    });
    expect(movedToRoot.nextContent.startsWith('\uFEFF#+TITLE: Tasks\r\n')).toBe(true);
    expect(movedToRoot.nextContent).toContain('\r\n* TODO Task A\r\n');
    expect(movedToRoot.nextContent).toContain('\r\nKeep *inline* ~markup~.\r\n');
    expect(movedToRoot.nextContent).toContain('\r\n** Evidence\r\n*** TODO Quoted evidence\r\n');
    expect(movedToRoot.nextContent).toContain('\r\n* Not a heading inside src\r\n');

    // Move A after B -> child of UniqueTarget at level 3!
    const movedToTarget = planOrgTaskMutation(movedToRoot.nextContent, 'tasks.org', {
      type: 'move',
      taskId: 'id:A',
      after: 'id:B',
    });
    expect(readOrgTasks(movedToTarget.nextContent, 'tasks.org').map((t) => [t.id, t.position])).toEqual([
      ['parent-a', '1'],
      ['shared-a', '1.1'],
      ['sib-a', '1.1.1'],
      ['parent-b', '2'],
      ['unique', '2.1'],
      ['B', '2.1.1'],
      ['A', '2.1.2'],
    ]);
    expect(movedToTarget.nextContent).toContain('*** TODO Task A\r\n');
    expect(movedToTarget.nextContent).toContain('***** TODO Quoted evidence\r\n');
  });

  it('rejects dependency inversions on create, edit, reorder, and move without rewriting dependencies', () => {
    const source = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Base',
      ':PROPERTIES:',
      ':ID: base',
      ':END:',
      '* TODO Consumer',
      ':PROPERTIES:',
      ':ID: consumer',
      ':DEPENDS_ON: base',
      ':END:',
      '',
    ].join('\n');

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'reorder',
        taskIds: ['id:consumer', 'id:base'],
      })
    ).toThrow(/Dependency conflict/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'move',
        taskId: 'id:consumer',
        before: 'id:base',
      })
    ).toThrow(/Dependency conflict/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'edit',
        taskId: 'id:base',
        dependsOn: ['id:consumer'],
      })
    ).toThrow(/Dependency cycle/);

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'create',
        id: '1.1',
        title: 'Too early',
        dependsOn: ['id:consumer'],
      })
    ).toThrow(/Dependency cycle/);
  });

  it('splits plain TODO leaves normally and preserves acceptance identity when criteria or evidence exist', () => {
    const source = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Setup',
      ':PROPERTIES:',
      ':ID: t0',
      ':END:',
      '* TODO Plain task',
      ':PROPERTIES:',
      ':ID: t1',
      ':DEPENDS_ON: t0',
      ':END:',
      'Plain scope',
      '* TODO Verified target',
      ':PROPERTIES:',
      ':ID: t2',
      ':DEPENDS_ON: t0',
      ':END:',
      'Original combined scope',
      '** Acceptance Criteria',
      'Original criteria',
      '** Evidence',
      '*** [FAIL] 2026-12-03T00:00:00.000Z Partial check',
      ':PROPERTIES:',
      ':RESULT: fail',
      ':CRITERIA_SHA256: none',
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'kept evidence',
      '* TODO Integrate',
      ':PROPERTIES:',
      ':ID: t3',
      ':DEPENDS_ON: t0, t1, t2',
      ':END:',
      '* DONE Already done',
      ':PROPERTIES:',
      ':ID: t4',
      ':END:',
      '',
    ].join('\n');

    expect(() =>
      planOrgTaskMutation(source, 'tasks.org', {
        type: 'split',
        taskId: 'id:t4',
        mode: 'children',
        parts: [
          { id: 't4a', title: 'Part A' },
          { id: 't4b', title: 'Part B' },
        ],
      })
    ).toThrow(/Only a TODO or DOING leaf task/);

    // Plain task without criteria/evidence splits normally into children.
    const plainSplit = planOrgTaskMutation(source, 'tasks.org', {
      type: 'split',
      taskId: 'id:t1',
      mode: 'children',
      parts: [
        { id: 't1a', title: 'Part 1A', criteria: 'A passes' },
        { id: 't1b', title: 'Part 1B', criteria: 'B passes', dependsOn: ['t1a'] },
      ],
    });
    expect(plainSplit.details.parentTaskId).toBeUndefined();
    expect(plainSplit.details.acceptanceTaskId).toBeUndefined();

    // Task with acceptance criteria and historical evidence delegates acceptance leaf while keeping t2 ID.
    const acceptanceSplit = planOrgTaskMutation(plainSplit.nextContent, 'tasks.org', {
      type: 'split',
      taskId: 'id:t2',
      mode: 'children',
      parts: [
        { id: 't2a', title: 'Build parser', description: 'Parser', criteria: 'Parser passes' },
        {
          id: 't2b',
          title: 'Build writer',
          description: 'Writer',
          criteria: 'Writer passes',
          dependsOn: ['t2a'],
        },
      ],
    });

    expect(acceptanceSplit.details.acceptanceTaskId).toBe('t2');
    const parentTaskId = acceptanceSplit.details.parentTaskId as string;
    expect(parentTaskId).toBeTruthy();
    const [partAId, partBId] = acceptanceSplit.details.newTaskIds as [string, string];
    const tasks = readOrgTasks(acceptanceSplit.nextContent, 'tasks.org');
    const parent = tasks.find((t) => t.id === parentTaskId)!;
    const partA = tasks.find((t) => t.id === partAId)!;
    const partB = tasks.find((t) => t.id === partBId)!;
    const accept = tasks.find((t) => t.id === 't2')!;
    const integrate = tasks.find((t) => t.id === 't3')!;
    expect(parent.dependencies).toEqual(['t0']);
    expect(partA.parentId).toBe(parentTaskId);
    expect(partB.parentId).toBe(parentTaskId);
    expect(accept.parentId).toBe(parentTaskId);
    expect(accept.evidence).toContain('kept evidence');
    expect(integrate.dependencies).toContain('t2');
  });

  it('writes atomically under .tasks.org.lock, preserves file permissions, and reports lock holder metadata on timeout', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const initial = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Initial',
      ':PROPERTIES:',
      ':ID: t1',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');
    if (process.platform !== 'win32') {
      await nodeFs.chmod(sourcePath, 0o644);
    }

    const editResult = await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: 'id:t1',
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
          { type: 'edit', taskId: 'id:t1', title: 'Blocked' },
          { lockTimeoutMs: 60 }
        )
      ).rejects.toThrow(new RegExp(`PID ${process.pid}`));
      expect(fs.existsSync(lockPath)).toBe(true);
    } finally {
      await releaseFileLock(held, lockPath);
    }
  });

  it('appends structured evidence into missing or existing Evidence sections while preserving BOM, CRLF, header, and inline markup', async () => {
    const crlfBom =
      '\uFEFF' +
      [
        '#+TITLE: Evidence Test',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Group',
        ':PROPERTIES:',
        ':ID: grp',
        ':END:',
        '** TODO Task without evidence',
        ':PROPERTIES:',
        ':ID: t1',
        ':END:',
        'Uses *bold* and ~code~.',
        '*** Acceptance Criteria',
        'Unit check passes.',
        '',
        '** TODO Task with English Evidence',
        ':PROPERTIES:',
        ':ID: t2',
        ':END:',
        '*** Acceptance Criteria',
        'Integration passes.',
        '*** Evidence',
        '**** DONE Legacy manual note',
        '  kept verbatim',
        '',
        '** TODO Task missing criteria',
        ':PROPERTIES:',
        ':ID: t3',
        ':END:',
        '',
      ].join('\r\n');

    expect(() =>
      planOrgTaskMutation(crlfBom, 'tasks.org', {
        type: 'evidence',
        taskId: 'id:t3',
        result: 'pass',
        body: 'Cannot pass without criteria',
      })
    ).toThrow(/no acceptance criteria/i);

    const step1 = planOrgTaskMutation(crlfBom, 'tasks.org', {
      type: 'evidence',
      taskId: 'id:t1',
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
      taskId: 'id:t2',
      result: 'partial',
      body: 'macOS passed, Windows pending',
      recordedAt: '2026-11-29T12:05:00.000Z',
    });
    const parsed = readOrgTasks(step2.nextContent, 'tasks.org');
    expect(parsed[1].state).toBe('TODO');
    expect(parsed[2].state).toBe('TODO');
    expect(parsed[2].evidence).toContain('**** DONE Legacy manual note');
    expect(parsed[2].evidence).toContain('**** [PARTIAL] 2026-11-29T12:05:00.000Z macOS passed, Windows pending');
  });

  it('gates DONE transitions on valid matching evidence and dependencies, supports idempotent DONE, and reopens cleanly', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const initial = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Phase',
      ':PROPERTIES:',
      ':ID: phase',
      ':END:',
      '** TODO First task',
      ':PROPERTIES:',
      ':ID: t1',
      ':END:',
      '*** Acceptance Criteria',
      'First check',
      '',
      '** TODO Second task',
      ':PROPERTIES:',
      ':ID: t2',
      ':DEPENDS_ON: t1',
      ':END:',
      '*** Acceptance Criteria',
      'Second check',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    // Must start first before done.
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:t1' })
    ).rejects.toThrow(/must be DOING/i);

    await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:t1' });
    const startedInitial = await nodeFs.readFile(sourcePath, 'utf-8');

    // Missing evidence blocks done without touching disk.
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:t1' })
    ).rejects.toThrow(/no passing verification evidence/i);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(startedInitial);

    // Record partial -> still blocks done.
    await applyOrgTaskMutation(sourcePath, {
      type: 'evidence',
      taskId: 'id:t1',
      result: 'partial',
      body: 'Only half done',
      recordedAt: '2026-11-29T12:00:00.000Z',
    });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:t1' })
    ).rejects.toThrow(/latest matching evidence result is 'partial'/i);

    // Record pass on t2 while t1 is still DOING -> starting/completing t2 is blocked by dependency t1.
    await applyOrgTaskMutation(sourcePath, {
      type: 'evidence',
      taskId: 'id:t2',
      result: 'pass',
      body: '2 passed locally',
      recordedAt: '2026-11-29T12:01:00.000Z',
    });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:t2' })
    ).rejects.toThrow(/dependency|t1/i);

    // Pass t1 -> done t1 -> idempotent done t1 -> start & done t2.
    await applyOrgTaskMutation(sourcePath, {
      type: 'evidence',
      taskId: 'id:t1',
      result: 'pass',
      body: '1 passed',
      recordedAt: '2026-11-29T12:02:00.000Z',
    });
    const done1 = await applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:t1' });
    expect(done1.applied).toBe(true);
    expect(done1.changed).toBe(true);

    const idempotent1 = await applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:t1' });
    expect(idempotent1.applied).toBe(false);
    expect(idempotent1.changed).toBe(false);

    await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:t2' });
    const done2 = await applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:t2' });
    expect(done2.applied).toBe(true);

    // Reopen t1: flips to TODO, preserves history, appends [REOPENED], reports downstream t2, blocks immediate re-done.
    const reopened = await applyOrgTaskMutation(sourcePath, {
      type: 'reopen',
      taskId: 'id:t1',
      reason: 'Regression spotted by user',
      recordedAt: '2026-11-29T12:10:00.000Z',
    });
    expect(reopened.applied).toBe(true);
    expect(reopened.details.dependentTaskIds).toEqual(['t2']);

    const afterReopen = readOrgTasks(reopened.nextContent, sourcePath);
    expect(afterReopen[1].state).toBe('TODO');
    expect(afterReopen[2].state).toBe('DONE');
    expect(afterReopen[1].evidence).toContain('**** [PASS] 2026-11-29T12:02:00.000Z');
    expect(afterReopen[1].evidence).toContain('**** [REOPENED] 2026-11-29T12:10:00.000Z');

    await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:t1' });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:t1' })
    ).rejects.toThrow(/reopened/i);

    // Editing criteria on a DONE task (t2) invalidates its done re-check.
    await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: 'id:t2',
      criteria: 'Second check updated',
    });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:t2' })
    ).rejects.toThrow(/stale/i);
  });

  it('bootstraps Day-0 missing and blank tasks.org with leaf-v1 while rejecting legacy files and protecting previewHash drift', async () => {
    const missingTopLevelPath = path.join(tempDir, 'day0-missing.org');
    const missingPreview = planOrgTaskMutation('', missingTopLevelPath, {
      type: 'create',
      id: '1',
      title: 'Bootstrap top task',
      description: 'First step',
      criteria: 'Initial check passes',
    });
    expect(missingPreview.nextContent).toContain('#+TITLE: Tasks\n#+STARTUP: num\n#+OPENSPEC_TASK_MODEL: leaf-v1\n#+TODO: TODO DOING | DONE CANCELLED\n\n* TODO Bootstrap top task\n');
    expect(missingPreview.nextContent).toContain('\nFirst step\n** Acceptance Criteria\nInitial check passes');
    expect(missingPreview.nextContent).not.toContain('** Description');

    const missingApplied = await applyOrgTaskMutation(
      missingTopLevelPath,
      {
        type: 'create',
        id: '1',
        title: 'Bootstrap top task',
        description: 'First step',
        criteria: 'Initial check passes',
      },
      { previewHash: missingPreview.previewHash }
    );
    expect(missingApplied.applied).toBe(true);
    expect(await nodeFs.readFile(missingTopLevelPath, 'utf-8')).toBe(missingPreview.nextContent);

    const blankCrlfBomPath = path.join(tempDir, 'day0-blank-crlf-bom.org');
    await nodeFs.writeFile(blankCrlfBomPath, '\uFEFF  \r\n', 'utf-8');
    const blankApplied = await applyOrgTaskMutation(blankCrlfBomPath, {
      type: 'create',
      id: '1',
      title: 'Blank init task',
      description: 'Direct prose.',
      criteria: 'Init passes',
    });
    expect(blankApplied.applied).toBe(true);
    expect(blankApplied.nextContent.startsWith('\uFEFF#+TITLE: Tasks\r\n#+STARTUP: num\r\n#+OPENSPEC_TASK_MODEL: leaf-v1\r\n#+TODO: TODO DOING | DONE CANCELLED\r\n')).toBe(true);

    // Non-blank legacy file without leaf-v1 is still strictly rejected.
    const legacyPath = path.join(tempDir, 'day0-legacy.org');
    const legacyRaw = '* TODO Legacy without directive\n';
    await nodeFs.writeFile(legacyPath, legacyRaw, 'utf-8');
    await expect(
      applyOrgTaskMutation(legacyPath, {
        type: 'create',
        id: '2',
        title: 'Should reject legacy',
      })
    ).rejects.toThrow(/missing #\+OPENSPEC_TASK_MODEL: leaf-v1 declaration/);
    expect(await nodeFs.readFile(legacyPath, 'utf-8')).toBe(legacyRaw);

    // Non-create mutations on missing or blank files still fail cleanly.
    await expect(
      applyOrgTaskMutation(path.join(tempDir, 'absent.org'), {
        type: 'edit',
        taskId: '1',
        title: 'Nope',
      })
    ).rejects.toMatchObject({ code: 'ENOENT' });

    const headerOnlyPath = path.join(tempDir, 'day0-leaf.org');
    const emptyLeafHeader = '#+TITLE: Tasks\n#+STARTUP: num\n#+OPENSPEC_TASK_MODEL: leaf-v1\n#+TODO: TODO DOING | DONE CANCELLED\n';
    await nodeFs.writeFile(headerOnlyPath, emptyLeafHeader, 'utf-8');
    const topPreview = planOrgTaskMutation(emptyLeafHeader, headerOnlyPath, {
      type: 'create',
      id: '1',
      title: 'Bootstrap top task',
      description: 'First step',
      criteria: 'Initial check passes',
    });
    expect(topPreview.preview).not.toContain('\n- \n');
    expect(topPreview.nextContent).toContain('* TODO Bootstrap top task\n');
    expect(topPreview.nextContent).toContain('\nFirst step\n** Acceptance Criteria\nInitial check passes');

    const topApplied = await applyOrgTaskMutation(
      headerOnlyPath,
      {
        type: 'create',
        id: '1',
        title: 'Bootstrap top task',
        description: 'First step',
        criteria: 'Initial check passes',
      },
      { previewHash: topPreview.previewHash }
    );
    expect(topApplied.applied).toBe(true);
    expect(await nodeFs.readFile(headerOnlyPath, 'utf-8')).toBe(topPreview.nextContent);

    // Concurrent modification between preview and apply fails with preview_hash_mismatch.
    const driftPath = path.join(tempDir, 'day0-drift.org');
    await nodeFs.writeFile(driftPath, emptyLeafHeader, 'utf-8');
    const driftPreview = planOrgTaskMutation(emptyLeafHeader, driftPath, {
      type: 'create',
      id: '1',
      title: 'Expected first',
    });
    await nodeFs.writeFile(driftPath, emptyLeafHeader + '# concurrent note\n', 'utf-8');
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

describe('org-task-editor (leaf-v1 execution graph validation)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-leaf-editor-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const LEAF_HEADER = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  async function expectRejectedPreviewAndCommit(
    filePath: string,
    rawBytes: Buffer,
    mutation: Parameters<typeof applyOrgTaskMutation>[1],
    expectedCode: string
  ): Promise<void> {
    const beforeContent = rawBytes.toString('utf-8');
    let previewError: unknown;
    try {
      planOrgTaskMutation(beforeContent, filePath, mutation);
    } catch (error) {
      previewError = error;
    }
    expect(previewError).toBeInstanceOf(OrgTaskEditError);
    expect((previewError as OrgTaskEditError).diagnostic.code).toBe(expectedCode);

    await expect(applyOrgTaskMutation(filePath, mutation)).rejects.toMatchObject({
      name: 'OrgTaskEditError',
      diagnostic: { code: expectedCode },
    });

    const afterBytes = await nodeFs.readFile(filePath);
    expect(Buffer.compare(afterBytes, rawBytes)).toBe(0);
  }

  it('rejects move that introduces an inheritance cycle on preview and commit while preserving raw bytes', async () => {
    const filePath = path.join(tempDir, 'move-cycle.org');
    const crlfContent =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Root Leaf',
        ':PROPERTIES:',
        ':ID: leaf-x',
        ':END:',
        '',
        '* TODO Parent Container',
        ':PROPERTIES:',
        ':ID: parent-p',
        ':DEPENDS_ON: leaf-x',
        ':END:',
        '** TODO Existing Child',
        ':PROPERTIES:',
        ':ID: child-p1',
        ':END:',
        '',
      ].join('\r\n');
    const rawBytes = Buffer.from(crlfContent, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    await expectRejectedPreviewAndCommit(
      filePath,
      rawBytes,
      { type: 'move', taskId: 'id:leaf-x', after: 'id:child-p1' },
      'dependency_cycle'
    );
  });

  it('rejects remove that leaves dangling references and allows removing unreferenced tasks', async () => {
    const filePath = path.join(tempDir, 'remove-dangling.org');
    const content = [
      LEAF_HEADER,
      '* TODO Upstream Parent',
      ':PROPERTIES:',
      ':ID: parent-u',
      ':END:',
      '** TODO Upstream Child',
      ':PROPERTIES:',
      ':ID: child-u1',
      ':END:',
      '* TODO Downstream Task',
      ':PROPERTIES:',
      ':ID: task-d',
      ':DEPENDS_ON: child-u1',
      ':END:',
      '* TODO Independent Unused',
      ':PROPERTIES:',
      ':ID: task-free',
      ':END:',
      '',
    ].join('\n');
    const rawBytes = Buffer.from(content, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    await expectRejectedPreviewAndCommit(
      filePath,
      rawBytes,
      { type: 'remove', taskId: 'id:parent-u' },
      'cannot_remove_referenced'
    );

    await expectRejectedPreviewAndCommit(
      filePath,
      rawBytes,
      { type: 'edit', taskId: 'id:task-d', dependsOn: ['id:child-u1', 'missing-task'] },
      'task_not_found'
    );

    await expectRejectedPreviewAndCommit(
      filePath,
      rawBytes,
      {
        type: 'create',
        id: '4',
        title: 'Dangling New Task',
        dependsOn: ['unknown-upstream'],
      },
      'task_not_found'
    );

    const applied = await applyOrgTaskMutation(filePath, {
      type: 'remove',
      taskId: 'id:task-free',
    });
    expect(applied.changed).toBe(true);
    expect(
      parseOrgTasksDocument(applied.nextContent, filePath).tasks.map((entry) => entry.task.id)
    ).toEqual(['parent-u', 'child-u1', 'task-d']);
  });

  it('rejects illegal leaf->parent and parent->leaf role conversions and allows clean container expansion', async () => {
    const filePath = path.join(tempDir, 'roles.org');
    const content = [
      LEAF_HEADER,
      '* TODO Clean Container',
      ':PROPERTIES:',
      ':ID: clean-leaf',
      ':END:',
      'Planning container only.',
      '* TODO Criteria Leaf',
      ':PROPERTIES:',
      ':ID: criteria-leaf',
      ':END:',
      '** Acceptance Criteria',
      '- Must remain leaf',
      '* DOING Active Leaf',
      ':PROPERTIES:',
      ':ID: doing-leaf',
      ':END:',
      '* TODO Evidenced Leaf',
      ':PROPERTIES:',
      ':ID: evidenced-leaf',
      ':END:',
      '** Evidence',
      'Recorded evidence',
      '* TODO Existing Parent',
      ':PROPERTIES:',
      ':ID: existing-parent',
      ':END:',
      '** TODO Only Child',
      ':PROPERTIES:',
      ':ID: only-child',
      ':END:',
      '',
    ].join('\n');
    const rawBytes = Buffer.from(content, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    for (const parentPos of ['2.1', '3.1', '4.1']) {
      await expectRejectedPreviewAndCommit(
        filePath,
        rawBytes,
        { type: 'create', id: parentPos, title: 'Illegal child' },
        'illegal_role_conversion'
      );
    }

    // Creating a child that depends on its own ancestor introduces an inheritance+delivery cycle.
    await expectRejectedPreviewAndCommit(
      filePath,
      rawBytes,
      {
        type: 'create',
        id: '1.1',
        title: 'Cyclic child',
        dependsOn: ['id:clean-leaf'],
      },
      'dependency_cycle'
    );

    // Removing or moving the last child of a parent would convert parent -> leaf illegally.
    await expectRejectedPreviewAndCommit(
      filePath,
      rawBytes,
      { type: 'remove', taskId: 'id:only-child' },
      'illegal_role_conversion'
    );
    await expectRejectedPreviewAndCommit(
      filePath,
      rawBytes,
      { type: 'move', taskId: 'id:only-child', after: 'id:evidenced-leaf' },
      'illegal_role_conversion'
    );

    // Clean TODO leaf without criteria/evidence/cancellation may become a parent.
    const createPreview = planOrgTaskMutation(content, filePath, {
      type: 'create',
      id: '1.1',
      title: 'Valid Child',
    });
    const created = await applyOrgTaskMutation(
      filePath,
      { type: 'create', id: '1.1', title: 'Valid Child' },
      { previewHash: createPreview.previewHash }
    );
    expect(created.applied).toBe(true);
    const parsedAfter = parseOrgTasksDocument(created.nextContent, filePath);
    const newChild = parsedAfter.tasks.find((entry) => entry.task.position === '1.1')?.task;
    expect(newChild?.parentId).toBe('clean-leaf');
  });

  it('rejects adding a new cycle edge inside an existing cyclic SCC even when witness path is unchanged', async () => {
    const filePath = path.join(tempDir, 'scc-extra-edge.org');
    // Pre-existing single cyclic SCC over A, B, C, D: A<->B, C<->D, B->C, D->A
    // Dependencies (target -> dep): A depends on B,D; B depends on A; C depends on B,D; D depends on C.
    const content = [
      LEAF_HEADER,
      '* TODO Task A',
      ':PROPERTIES:',
      ':ID: task-a',
      ':DEPENDS_ON: task-b, task-d',
      ':END:',
      '* TODO Task B',
      ':PROPERTIES:',
      ':ID: task-b',
      ':DEPENDS_ON: task-a',
      ':END:',
      '* TODO Task C',
      ':PROPERTIES:',
      ':ID: task-c',
      ':DEPENDS_ON: task-b, task-d',
      ':END:',
      '* TODO Task D',
      ':PROPERTIES:',
      ':ID: task-d',
      ':DEPENDS_ON: task-c',
      ':END:',
      '',
    ].join('\n');
    const rawBytes = Buffer.from(content, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    // Confirm SCC members (taskIds) and display witness (path) remain unchanged when adding C -> A
    // (C depends on B, D, A), while edgeKeys and the edge-set diagnostic key capture the new edge.
    const candidateDoc = parseOrgTasksDocument(
      content.replace(':DEPENDS_ON: task-b, task-d\n:END:\n* TODO Task D', ':DEPENDS_ON: task-b, task-d, task-a\n:END:\n* TODO Task D'),
      filePath
    );
    const beforeGraph = evaluateOrgTaskExecution(parseOrgTasksDocument(content, filePath));
    const afterGraph = evaluateOrgTaskExecution(candidateDoc);
    const beforeCycle = beforeGraph.diagnostics.find((d) => d.code === 'dependency_cycle');
    const afterCycle = afterGraph.diagnostics.find((d) => d.code === 'dependency_cycle');
    expect(beforeCycle?.code).toBe('dependency_cycle');
    expect(afterCycle?.code).toBe('dependency_cycle');
    if (beforeCycle?.code === 'dependency_cycle' && afterCycle?.code === 'dependency_cycle') {
      expect(afterCycle.taskIds).toEqual(beforeCycle.taskIds);
      expect(afterCycle.path).toEqual(beforeCycle.path);
      expect(afterCycle.edgeKeys.length).toBeGreaterThan(beforeCycle.edgeKeys.length);
    }

    await expectRejectedPreviewAndCommit(
      filePath,
      rawBytes,
      {
        type: 'edit',
        taskId: 'id:task-c',
        dependsOn: ['id:task-b', 'id:task-d', 'id:task-a'],
      },
      'dependency_cycle'
    );
  });

  it('permits legal repairs of pre-existing dangling deps, cycles, and ordering inversions while rejecting new inversions', async () => {
    const filePath = path.join(tempDir, 'repair-broken.org');
    const brokenContent = [
      LEAF_HEADER,
      '* TODO Task A',
      ':PROPERTIES:',
      ':ID: task-a',
      ':DEPENDS_ON: task-b, missing-id',
      ':END:',
      '* TODO Task B',
      ':PROPERTIES:',
      ':ID: task-b',
      ':DEPENDS_ON: task-a',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, brokenContent, 'utf-8');

    // Step 1: Repair dangling ref + cycle on A in one edit (A -> B inversion still remains pre-existing, allowed).
    await applyOrgTaskMutation(filePath, {
      type: 'edit',
      taskId: 'id:task-a',
      dependsOn: ['id:task-b'],
    });
    // Step 2: Repair remaining cycle on B (now only pre-existing ordering inversion A->B remains).
    await applyOrgTaskMutation(filePath, {
      type: 'edit',
      taskId: 'id:task-b',
      dependsOn: [],
    });
    // Step 3: Repair ordering inversion by reordering [B, A].
    const reordered = await applyOrgTaskMutation(filePath, {
      type: 'reorder',
      taskIds: ['id:task-b', 'id:task-a'],
    });
    expect(reordered.applied).toBe(true);

    // Step 4: Now that A->B is valid in document order, reordering back [A, B] introduces a NEW inversion and fails.
    const fixedBytes = await nodeFs.readFile(filePath);
    await expectRejectedPreviewAndCommit(
      filePath,
      fixedBytes,
      { type: 'reorder', taskIds: ['id:task-a', 'id:task-b'] },
      'dependency_conflict'
    );
  });

  it('validates split preview and commit in leaf-v1 without modifying files on error', async () => {
    const filePath = path.join(tempDir, 'split-validation.org');
    const content = [
      LEAF_HEADER,
      '* TODO Source Clean',
      ':PROPERTIES:',
      ':ID: src-clean',
      ':END:',
      '* TODO Downstream',
      ':PROPERTIES:',
      ':ID: downstream',
      ':DEPENDS_ON: src-clean',
      ':END:',
      '* TODO Source With Criteria',
      ':PROPERTIES:',
      ':ID: src-criteria',
      ':END:',
      '** Acceptance Criteria',
      '- Leaf criterion',
      '',
    ].join('\n');
    const rawBytes = Buffer.from(content, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    // Missing redirect on sibling split fails preview and leaves file intact.
    expect(() =>
      planOrgTaskMutation(content, filePath, {
        type: 'split',
        taskId: 'id:src-clean',
        mode: 'siblings',
        parts: [
          { id: 'part-1', title: 'Part One', criteria: '- Done 1' },
          { id: 'part-2', title: 'Part Two', criteria: '- Done 2' },
        ],
      })
    ).toThrow(OrgTaskEditError);
    expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);

    // Sibling split whose new part introduces a cycle with a redirected downstream task fails preview.
    let splitCycleErr: unknown;
    try {
      planOrgTaskMutation(content, filePath, {
        type: 'split',
        taskId: 'id:src-clean',
        mode: 'siblings',
        parts: [
          { id: 'part-1', title: 'Part One', criteria: '- Done 1', dependsOn: ['id:downstream'] },
          { id: 'part-2', title: 'Part Two', criteria: '- Done 2' },
        ],
        redirects: [{ taskId: 'id:downstream', partIds: ['part-1', 'part-2'] }],
      });
    } catch (error) {
      splitCycleErr = error;
    }
    expect(splitCycleErr).toBeInstanceOf(OrgTaskEditError);
    expect((splitCycleErr as OrgTaskEditError).diagnostic.code).toBe('dependency_cycle');
    expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);

    // Children split on a leaf with criteria preserves the original ID on an explicit acceptance leaf and keeps preview read-only.
    const acceptancePreview = planOrgTaskMutation(content, filePath, {
      type: 'split',
      taskId: 'id:src-criteria',
      mode: 'children',
      parts: [
        { id: 'part-1', title: 'Child One', criteria: '- Child done 1' },
        { id: 'part-2', title: 'Child Two', criteria: '- Child done 2' },
      ],
    });
    expect(acceptancePreview.details).toMatchObject({
      taskId: 'src-criteria',
      acceptanceTaskId: 'src-criteria',
    });
    expect((acceptancePreview.details.newTaskIds as string[]).length).toBe(2);
    expect(acceptancePreview.details.parentTaskId).toBeTruthy();
    expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);

    // Valid sibling split with redirect passes preview & commit.
    const splitPreview = planOrgTaskMutation(content, filePath, {
      type: 'split',
      taskId: 'id:src-clean',
      mode: 'siblings',
      parts: [
        { id: 'part-1', title: 'Part One', criteria: '- Done 1' },
        { id: 'part-2', title: 'Part Two', criteria: '- Done 2' },
      ],
      redirects: [{ taskId: 'id:downstream', partIds: ['part-1', 'part-2'] }],
    });
    const applied = await applyOrgTaskMutation(
      filePath,
      {
        type: 'split',
        taskId: 'id:src-clean',
        mode: 'siblings',
        parts: [
          { id: 'part-1', title: 'Part One', criteria: '- Done 1' },
          { id: 'part-2', title: 'Part Two', criteria: '- Done 2' },
        ],
        redirects: [{ taskId: 'id:downstream', partIds: ['part-1', 'part-2'] }],
      },
      { previewHash: splitPreview.previewHash }
    );
    expect(applied.applied).toBe(true);
  });

  it('rejects expanding a TODO leaf with direct Historical Evidence while ignoring code/example blocks', async () => {
    const filePath = path.join(tempDir, 'historical-evidence.org');
    const content = [
      LEAF_HEADER,
      '* TODO Leaf With History',
      ':PROPERTIES:',
      ':ID: leaf-history',
      ':END:',
      'Carry-over task from prior split.',
      '** Historical Evidence',
      'Source task: id:old-parent',
      '* TODO Leaf With Example Block',
      ':PROPERTIES:',
      ':ID: leaf-example',
      ':END:',
      '#+begin_example',
      '** Historical Evidence',
      'Example heading inside src/example block must not count as task history.',
      '#+end_example',
      '',
    ].join('\n');
    const rawBytes = Buffer.from(content, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    await expectRejectedPreviewAndCommit(
      filePath,
      rawBytes,
      { type: 'create', id: '1.1', title: 'Illegal child under history leaf' },
      'illegal_role_conversion'
    );

    const preview = planOrgTaskMutation(content, filePath, {
      type: 'create',
      id: '2.1',
      title: 'Allowed child under clean leaf with example block',
    });
    const applied = await applyOrgTaskMutation(
      filePath,
      {
        type: 'create',
        id: '2.1',
        title: 'Allowed child under clean leaf with example block',
      },
      { previewHash: preview.previewHash }
    );
    expect(applied.applied).toBe(true);
    const parsed = parseOrgTasksDocument(applied.nextContent, filePath);
    const addedChild = parsed.tasks.find((entry) => entry.task.position === '2.1')?.task;
    expect(addedChild?.parentId).toBe('leaf-example');
  });

  it('edits a non-top-level parent with multiple preamble directives and CRLF while preserving descendants', async () => {
    const filePath = path.join(tempDir, 'non-root-edit-crlf.org');
    const crlfContent = [
      '#+TITLE: Multi-directive Tasks',
      '#+STARTUP: num',
      '#+PROPERTY: CUSTOM_META value',
      '# Preamble comment preserved before headings',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Upstream Root',
      ':PROPERTIES:',
      ':ID: root-up',
      ':END:',
      '* TODO Outer Container',
      ':PROPERTIES:',
      ':ID: outer-parent',
      ':END:',
      '** TODO Mid Parent',
      ':PROPERTIES:',
      ':ID: mid-parent',
      ':DEPENDS_ON: root-up',
      ':END:',
      'Old direct description.',
      '*** Notes',
      'Original custom note.',
      '*** TODO Nested Child',
      ':PROPERTIES:',
      ':ID: nested-child',
      ':END:',
      '**** Acceptance Criteria',
      '- Child criterion stays intact',
      '**** Historical Evidence',
      'Preserved grandchild history.',
      '',
    ].join('\r\n');
    await nodeFs.writeFile(filePath, crlfContent, 'utf-8');

    const edited = await applyOrgTaskMutation(filePath, {
      type: 'edit',
      taskId: 'id:mid-parent',
      title: 'Updated Mid Parent',
      dependsOn: [],
      description: 'Updated mid description.',
      custom: [{ title: 'Notes', content: 'Updated custom note.' }],
    });

    expect(edited.applied).toBe(true);
    expect(edited.nextContent).toContain('\r\n');
    expect(edited.nextContent).not.toMatch(/[^\r]\n/);
    expect(edited.nextContent).toContain('#+PROPERTY: CUSTOM_META value\r\n');
    expect(edited.nextContent).toContain('# Preamble comment preserved before headings\r\n');

    const parsed = parseOrgTasksDocument(edited.nextContent, filePath);
    const midEntry = parsed.tasks.find((entry) => entry.task.id === 'mid-parent');
    const childEntry = parsed.tasks.find((entry) => entry.task.id === 'nested-child');
    expect(midEntry?.task.title).toBe('Updated Mid Parent');
    expect(midEntry?.task.parentId).toBe('outer-parent');
    expect(midEntry?.task.dependencies).toEqual([]);
    expect(midEntry?.task.description).toBe('Updated mid description.');
    expect(midEntry?.task.custom).toEqual([{ title: 'Notes', content: 'Updated custom note.\r\n' }]);
    expect(childEntry?.task.parentId).toBe('mid-parent');
    expect(childEntry?.task.criteria).toBe('- Child criterion stays intact');
    expect(
      childEntry?.sections.find((section) => section.title === 'Historical Evidence')
    ).toBeDefined();
  });
});

describe('org-task-editor (leaf-v1 direct body description)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-leaf-desc-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const LEAF_HEADER = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  it('creates tasks with direct body prose and omits Description headings', async () => {
    const filePath = path.join(tempDir, 'create-direct.org');
    const initial = `${LEAF_HEADER}\n`;
    await nodeFs.writeFile(filePath, initial, 'utf-8');

    const containerPreview = planOrgTaskMutation(initial, filePath, {
      type: 'create',
      id: '1',
      title: 'Parent Scope',
      description: '- Scope item\n#+begin_src org\n* Quoted heading\n#+end_src',
    });
    expect(containerPreview.nextContent).not.toContain('Description');
    expect(containerPreview.nextContent).not.toContain('Acceptance Criteria');

    const afterContainer = await applyOrgTaskMutation(
      filePath,
      {
        type: 'create',
        id: '1',
        title: 'Parent Scope',
        description: '- Scope item\n#+begin_src org\n* Quoted heading\n#+end_src',
      },
      { previewHash: containerPreview.previewHash }
    );

    const childPreview = planOrgTaskMutation(afterContainer.nextContent, filePath, {
      type: 'create',
      id: '1.1',
      title: 'Leaf Item',
      description: 'Use *bold* and ~code~.',
      criteria: '- Passes direct check',
    });
    const afterChild = await applyOrgTaskMutation(
      filePath,
      {
        type: 'create',
        id: '1.1',
        title: 'Leaf Item',
        description: 'Use *bold* and ~code~.',
        criteria: '- Passes direct check',
      },
      { previewHash: childPreview.previewHash }
    );

    expect(afterChild.nextContent).not.toMatch(/^\*+\s+Description\b/m);
    const parsed = parseOrgTasksDocument(afterChild.nextContent, filePath);
    expect(parsed.tasks[0].task.description).toBe(
      '- Scope item\n#+begin_src org\n* Quoted heading\n#+end_src'
    );
    expect(parsed.tasks[1].task.description).toBe('Use *bold* and ~code~.');
    expect(parsed.tasks[1].task.criteria).toBe('- Passes direct check');
  });

  it('edits empty, filled, and cleared direct descriptions without overwriting children, criteria, evidence, or custom sections', async () => {
    const filePath = path.join(tempDir, 'edit-direct.org');
    const initial = [
      LEAF_HEADER,
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':END:',
      '** TODO Leaf Item',
      ':PROPERTIES:',
      ':ID: leaf-1',
      ':END:',
      'Old leaf description.',
      '*** Acceptance Criteria',
      '- Verify direct body',
      '*** Evidence',
      '**** [PASS] Initial check',
      '  kept evidence',
      '*** Notes',
      'Kept note.',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, initial, 'utf-8');

    const addedParent = await applyOrgTaskMutation(filePath, {
      type: 'edit',
      taskId: 'id:parent-1',
      description: 'Added parent body.\n- Bullet 1',
    });
    expect(addedParent.nextContent).not.toMatch(/^\*+\s+Description\b/m);

    const updatedLeaf = await applyOrgTaskMutation(filePath, {
      type: 'edit',
      taskId: 'id:leaf-1',
      description: 'Updated leaf body with =literal=\n#+begin_example\n** Description\n#+end_example',
    });
    expect(updatedLeaf.nextContent).not.toContain('*** Description');

    let parsed = parseOrgTasksDocument(updatedLeaf.nextContent, filePath);
    expect(parsed.tasks[0].task.description).toBe('Added parent body.\n- Bullet 1');
    expect(parsed.tasks[1].task.parentId).toBe('parent-1');
    expect(parsed.tasks[1].task.description).toBe(
      'Updated leaf body with =literal=\n#+begin_example\n** Description\n#+end_example'
    );
    expect(parsed.tasks[1].task.criteria).toBe('- Verify direct body');
    expect(parsed.tasks[1].task.evidence).toContain('kept evidence');
    expect(parsed.tasks[1].task.custom).toEqual([{ title: 'Notes', content: 'Kept note.\n' }]);

    const clearedLeaf = await applyOrgTaskMutation(filePath, {
      type: 'edit',
      taskId: 'id:leaf-1',
      description: '',
    });
    parsed = parseOrgTasksDocument(clearedLeaf.nextContent, filePath);
    expect(parsed.tasks[1].task.description).toBe('');
    expect(parsed.tasks[1].task.criteria).toBe('- Verify direct body');

    const beforeInvalid = await nodeFs.readFile(filePath);
    await expect(
      applyOrgTaskMutation(filePath, {
        type: 'edit',
        taskId: 'id:leaf-1',
        description: '** Unquoted Heading',
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'invalid_description' } });
    for (const legacyTitle of ['Description', '描述', '验收标准', '验收结果']) {
      await expect(
        applyOrgTaskMutation(filePath, {
          type: 'edit',
          taskId: 'id:leaf-1',
          custom: [{ title: legacyTitle, content: 'Bad' }],
        })
      ).rejects.toMatchObject({ diagnostic: { code: 'reserved_section_title' } });
    }
    expect(Buffer.compare(await nodeFs.readFile(filePath), beforeInvalid)).toBe(0);
  });

  it('writes direct descriptions for split children and siblings and rejects legacy section headings on preview and commit', async () => {
    const filePath = path.join(tempDir, 'split-direct.org');
    const source = [
      LEAF_HEADER,
      '* TODO Container',
      ':PROPERTIES:',
      ':ID: container-1',
      ':END:',
      '* TODO Splittable Leaf',
      ':PROPERTIES:',
      ':ID: splittable-1',
      ':END:',
      'Split me cleanly.',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, source, 'utf-8');

    const childSplitPreview = planOrgTaskMutation(source, filePath, {
      type: 'split',
      taskId: 'id:container-1',
      mode: 'children',
      parts: [
        { id: 'c1', title: 'Child A', description: '- Desc A', criteria: '- Crit A' },
        { id: 'c2', title: 'Child B', description: '- Desc B', criteria: '- Crit B' },
      ],
    });
    expect(childSplitPreview.nextContent).not.toMatch(/^\*+\s+Description\b/m);
    const childSplitApplied = await applyOrgTaskMutation(
      filePath,
      {
        type: 'split',
        taskId: 'id:container-1',
        mode: 'children',
        parts: [
          { id: 'c1', title: 'Child A', description: '- Desc A', criteria: '- Crit A' },
          { id: 'c2', title: 'Child B', description: '- Desc B', criteria: '- Crit B' },
        ],
      },
      { previewHash: childSplitPreview.previewHash }
    );
    const parsedAfterChildSplit = parseOrgTasksDocument(childSplitApplied.nextContent, filePath);
    expect(parsedAfterChildSplit.tasks[1].task.description).toBe('- Desc A');
    expect(parsedAfterChildSplit.tasks[2].task.description).toBe('- Desc B');

    const siblingPreview = planOrgTaskMutation(childSplitApplied.nextContent, filePath, {
      type: 'split',
      taskId: 'id:splittable-1',
      mode: 'siblings',
      parts: [
        { id: 's1', title: 'Sibling A', description: 'Sib body A', criteria: '- Sib A' },
        { id: 's2', title: 'Sibling B', description: 'Sib body B', criteria: '- Sib B' },
      ],
    });
    expect(siblingPreview.nextContent).not.toMatch(/^\*+\s+Description\b/m);
    const siblingApplied = await applyOrgTaskMutation(
      filePath,
      {
        type: 'split',
        taskId: 'id:splittable-1',
        mode: 'siblings',
        parts: [
          { id: 's1', title: 'Sibling A', description: 'Sib body A', criteria: '- Sib A' },
          { id: 's2', title: 'Sibling B', description: 'Sib body B', criteria: '- Sib B' },
        ],
      },
      { previewHash: siblingPreview.previewHash }
    );
    const parsedAfterSiblingSplit = parseOrgTasksDocument(siblingApplied.nextContent, filePath);
    expect(parsedAfterSiblingSplit.tasks[3].task.description).toBe('Sib body A');
    expect(parsedAfterSiblingSplit.tasks[4].task.description).toBe('Sib body B');

    for (const legacyHeading of ['Description', '描述', '验收标准', '验收结果']) {
      const legacyPath = path.join(tempDir, `legacy-${legacyHeading}.org`);
      const legacyContent = [
        LEAF_HEADER,
        '* TODO Legacy Task',
        ':PROPERTIES:',
        ':ID: legacy-1',
        ':END:',
        `** ${legacyHeading}`,
        'Old content',
        '',
      ].join('\n');
      const rawBytes = Buffer.from(legacyContent, 'utf-8');
      await nodeFs.writeFile(legacyPath, rawBytes);

      expect(() =>
        planOrgTaskMutation(legacyContent, legacyPath, {
          type: 'edit',
          taskId: 'id:legacy-1',
          title: 'Cannot mutate legacy structure',
        })
      ).toThrow(`legacy section heading '${legacyHeading}' in task legacy-1 is not supported in leaf-v1`);
      await expect(
        applyOrgTaskMutation(legacyPath, {
          type: 'edit',
          taskId: 'id:legacy-1',
          title: 'Cannot mutate legacy structure',
        })
      ).rejects.toThrow(`legacy section heading '${legacyHeading}' in task legacy-1 is not supported in leaf-v1`);
      expect(Buffer.compare(await nodeFs.readFile(legacyPath), rawBytes)).toBe(0);
    }
  });
});

describe('org-task-editor (leaf-v1 start and next --start gating)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-leaf-start-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const LEAF_HEADER = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  it('rejects starting parent tasks, closed tasks, and leaves blocked by own or ancestor prerequisites', async () => {
    const filePath = path.join(tempDir, 'start-gates.org');
    const content = [
      LEAF_HEADER,
      '* DONE Unverified Upstream',
      ':PROPERTIES:',
      ':ID: up-unverified',
      ':END:',
      '** Acceptance Criteria',
      '- Needs evidence',
      '* TODO Ancestor Container',
      ':PROPERTIES:',
      ':ID: ancestor-p',
      ':DEPENDS_ON: up-unverified',
      ':END:',
      '** TODO Blocked Child Leaf',
      ':PROPERTIES:',
      ':ID: child-blocked',
      ':END:',
      '* DONE Closed Leaf',
      ':PROPERTIES:',
      ':ID: closed-done',
      ':END:',
      '* CANCELLED Cancelled Leaf',
      ':PROPERTIES:',
      ':ID: closed-cancelled',
      ':END:',
      '** Cancellation',
      'Dropped',
      '* TODO Ready Independent Leaf',
      ':PROPERTIES:',
      ':ID: ready-leaf',
      ':END:',
      '',
    ].join('\n');
    const rawBytes = Buffer.from(content, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    for (const [selector, expectedCode] of [
      ['id:ancestor-p', 'parent_task_not_startable'],
      ['id:child-blocked', 'unsatisfied_dependency'],
      ['id:closed-done', 'task_closed'],
      ['id:closed-cancelled', 'task_closed'],
    ] as const) {
      let previewErr: unknown;
      try {
        planOrgTaskMutation(content, filePath, { type: 'start', taskId: selector });
      } catch (error) {
        previewErr = error;
      }
      expect(previewErr).toBeInstanceOf(OrgTaskEditError);
      expect((previewErr as OrgTaskEditError).diagnostic.code).toBe(expectedCode);
      await expect(applyOrgTaskMutation(filePath, { type: 'start', taskId: selector })).rejects.toMatchObject({
        diagnostic: { code: expectedCode },
      });
    }

    // Even when a leaf is already DOING, starting it fails if an ancestor prerequisite is blocked.
    const doingBlocked = content.replace('** TODO Blocked Child Leaf', '** DOING Blocked Child Leaf');
    const doingBlockedBytes = Buffer.from(doingBlocked, 'utf-8');
    await nodeFs.writeFile(filePath, doingBlockedBytes);
    await expect(applyOrgTaskMutation(filePath, { type: 'start', taskId: 'id:child-blocked' })).rejects.toMatchObject({
      diagnostic: { code: 'unsatisfied_dependency' },
    });
    expect(Buffer.compare(await nodeFs.readFile(filePath), doingBlockedBytes)).toBe(0);

    await nodeFs.writeFile(filePath, rawBytes);
    const blockedNext = await applyOrgTaskMutation(filePath, { type: 'start-next' });
    expect(blockedNext.applied).toBe(false);
    expect(blockedNext.changed).toBe(false);
    expect(blockedNext.details.guidance).toBeUndefined();
    expect(blockedNext.details.next).toMatchObject({
      state: 'blocked',
      orgId: 'child-blocked',
      incomplete: ['1 (id:up-unverified)'],
    });
    expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);
  });

  it('emits review guidance only on initial TODO->DOING transition and re-checks latest disk state inside the write lock', async () => {
    const filePath = path.join(tempDir, 'start-guidance-and-lock.org');
    const content = [
      LEAF_HEADER,
      '* DONE Prereq Leaf Without Evidence',
      ':PROPERTIES:',
      ':ID: prereq-1',
      ':END:',
      '** Acceptance Criteria',
      '- Needs evidence',
      '* TODO Ancestor Container',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':END:',
      '** TODO Target Leaf',
      ':PROPERTIES:',
      ':ID: target-1',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    // Preview does not mutate disk or emit guidance.
    const preview = planOrgTaskMutation(content, filePath, { type: 'start', taskId: 'id:target-1' });
    expect(preview.changed).toBe(true);
    expect(preview.details.guidance).toBeUndefined();

    // First real transition TODO -> DOING returns guidance.
    const started = await applyOrgTaskMutation(filePath, { type: 'start', taskId: 'id:target-1' });
    expect(started.applied).toBe(true);
    expect(started.changed).toBe(true);
    expect(started.details.guidance).toMatchObject({ code: 'review_task_granularity' });

    const afterStartBytes = await nodeFs.readFile(filePath);
    // Repeated start on already-DOING leaf omits guidance and leaves file untouched.
    const repeated = await applyOrgTaskMutation(filePath, { type: 'start', taskId: 'id:target-1' });
    expect(repeated.applied).toBe(false);
    expect(repeated.changed).toBe(false);
    expect(repeated.details.guidance).toBeUndefined();
    expect(Buffer.compare(await nodeFs.readFile(filePath), afterStartBytes)).toBe(0);

    // Lock-held re-check: mutate file while lock is held so ancestor becomes blocked before next --start executes.
    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const lock = await acquireFileLock({
      lockPath,
      errorFor: () => new Error('unexpected'),
    });
    const pendingNext = applyOrgTaskMutation(filePath, { type: 'start-next' }, { lockTimeoutMs: 5000 });
    const blockedOnDisk = afterStartBytes
      .toString('utf-8')
      .replace(':ID: parent-1', ':ID: parent-1\n:DEPENDS_ON: prereq-1');
    try {
      await nodeFs.writeFile(filePath, blockedOnDisk, 'utf-8');
    } finally {
      await releaseFileLock(lock, lockPath);
    }

    const racedResult = await pendingNext;
    expect(racedResult.applied).toBe(false);
    expect(racedResult.changed).toBe(false);
    expect(racedResult.details.guidance).toBeUndefined();
    expect(racedResult.details.next).toMatchObject({
      state: 'blocked',
      orgId: 'target-1',
      incomplete: ['1 (id:prereq-1)'],
    });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(blockedOnDisk);
  });
});

describe('org-task-editor (leaf-v1 evidence and done gating)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-leaf-ev-done-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const LEAF_HEADER = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  it('rejects evidence and done on parent tasks while preserving BOM and CRLF bytes', async () => {
    const filePath = path.join(tempDir, 'parent-rejected.org');
    const crlfContent =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* DOING Parent With Legacy Criteria',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':END:',
        '** Acceptance Criteria',
        '- Should still reject parent evidence and done',
        '** DOING Child Leaf',
        ':PROPERTIES:',
        ':ID: child-1',
        ':END:',
        '*** Acceptance Criteria',
        '- Verify child',
        '',
      ].join('\r\n');
    const rawBytes = Buffer.from(crlfContent, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    for (const [mutation, expectedCode] of [
      [
        {
          type: 'evidence',
          taskId: 'id:parent-1',
          result: 'pass',
          body: 'Parent cannot take evidence',
        },
        'parent_task_no_evidence',
      ],
      [{ type: 'done', taskId: 'id:parent-1' }, 'parent_task_not_completable'],
    ] as const) {
      let previewErr: unknown;
      try {
        planOrgTaskMutation(crlfContent, filePath, mutation);
      } catch (error) {
        previewErr = error;
      }
      expect(previewErr).toBeInstanceOf(OrgTaskEditError);
      expect((previewErr as OrgTaskEditError).diagnostic.code).toBe(expectedCode);

      await expect(applyOrgTaskMutation(filePath, mutation)).rejects.toMatchObject({
        diagnostic: { code: expectedCode },
      });
      expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);
    }
  });

  it('gates leaf done on DOING, valid matching pass evidence, and entry prerequisites while materializing ancestor headings', async () => {
    const filePath = path.join(tempDir, 'leaf-done-ancestors.org');
    const bomCrlf =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* DONE Unverified Upstream',
        ':PROPERTIES:',
        ':ID: up-1',
        ':END:',
        '** Acceptance Criteria',
        '- Needs upstream pass evidence',
        '* TODO Grandparent Scope',
        ':PROPERTIES:',
        ':ID: gp-1',
        ':DEPENDS_ON: up-1',
        ':END:',
        '** TODO Parent Scope',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':END:',
        '*** TODO Target Leaf',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':END:',
        '**** Notes',
        'Keep custom section intact.',
        '*** DONE Verified Sibling Leaf',
        ':PROPERTIES:',
        ':ID: sibling-delivered',
        ':END:',
        '**** Acceptance Criteria',
        '- Sibling verified',
        '**** Evidence',
        '***** [PASS] Checked',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${computeCriteriaSha256('- Sibling verified')!}`,
        ':RECORDED_AT: 2026-12-02T09:00:00Z',
        ':END:',
        'Sibling OK',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, Buffer.from(bomCrlf, 'utf-8'));

    // TODO leaf cannot be marked DONE directly.
    await expect(
      applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_doing' } });

    // Even moving heading to DOING, missing criteria blocks both evidence and done.
    await nodeFs.writeFile(
      filePath,
      Buffer.from(bomCrlf.replace('*** TODO Target Leaf', '*** DOING Target Leaf'), 'utf-8')
    );
    await expect(
      applyOrgTaskMutation(filePath, {
        type: 'evidence',
        taskId: 'id:leaf-1',
        result: 'pass',
        body: 'Blocked without criteria',
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'missing_criteria' } });
    await expect(
      applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'missing_criteria' } });

    // Add criteria, record fail then pass evidence while preserving BOM + CRLF + DOING + custom Notes.
    await applyOrgTaskMutation(filePath, {
      type: 'edit',
      taskId: 'id:leaf-1',
      criteria: '- Criterion v1',
    });
    await expect(
      applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'missing_evidence' } });

    await applyOrgTaskMutation(filePath, {
      type: 'evidence',
      taskId: 'id:leaf-1',
      result: 'fail',
      body: 'First attempt failed',
      recordedAt: '2026-12-02T10:00:00Z',
    });
    await expect(
      applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'latest_evidence_not_pass' } });

    await applyOrgTaskMutation(filePath, {
      type: 'evidence',
      taskId: 'id:leaf-1',
      result: 'pass',
      body: 'Second attempt passed',
      recordedAt: '2026-12-02T10:05:00Z',
    });

    // Ancestor prerequisite up-1 is still unverified -> done must reject.
    const beforeBlockedDone = await nodeFs.readFile(filePath);
    await expect(
      applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'unsatisfied_dependency' } });
    expect(Buffer.compare(await nodeFs.readFile(filePath), beforeBlockedDone)).toBe(0);

    // Verify up-1 properly, then mark leaf-1 DONE.
    await applyOrgTaskMutation(filePath, {
      type: 'evidence',
      taskId: 'id:up-1',
      result: 'pass',
      body: 'Upstream verified',
      recordedAt: '2026-12-02T10:06:00Z',
    });
    const completed = await applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf-1' });
    expect(completed.applied).toBe(true);
    expect(completed.details.deliveredAncestors).toEqual(['parent-1', 'gp-1']);

    // Parent & grandparent headings are materialized to the derived DONE state; BOM+CRLF preserved.
    const finalText = await nodeFs.readFile(filePath, 'utf-8');
    expect(finalText.startsWith('\uFEFF')).toBe(true);
    expect(finalText).toContain('\r\n');
    expect(finalText).not.toMatch(/[^\r]\n/);
    expect(finalText).toContain('* DONE Grandparent Scope\r\n');
    expect(finalText).toContain('** DONE Parent Scope\r\n');
    expect(finalText).toContain('First attempt failed');
    expect(finalText).toContain('Second attempt passed');
    expect(finalText).toContain('Keep custom section intact.');
    const parsedFinal = parseOrgTasksDocument(finalText, filePath);
    expect(parsedFinal.tasks.find((e) => e.task.id === 'parent-1')?.task.evidence).toBeUndefined();
    expect(parsedFinal.tasks.find((e) => e.task.id === 'gp-1')?.task.evidence).toBeUndefined();

    // Repeated done is idempotent when still valid.
    const idempotent = await applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf-1' });
    expect(idempotent.applied).toBe(false);
    expect(idempotent.changed).toBe(false);
    expect(idempotent.details).toMatchObject({
      alreadyDone: true,
      deliveredAncestors: ['parent-1', 'gp-1'],
    });
  });

  it('re-checks latest disk state under .tasks.org.lock before completing a leaf task', async () => {
    const filePath = path.join(tempDir, 'done-lock-recheck.org');
    const content = [
      LEAF_HEADER,
      '* DOING Leaf Task',
      ':PROPERTIES:',
      ':ID: leaf-1',
      ':END:',
      '** Acceptance Criteria',
      '- Old criterion',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    await applyOrgTaskMutation(filePath, {
      type: 'evidence',
      taskId: 'id:leaf-1',
      result: 'pass',
      body: 'Passed old criterion',
      recordedAt: '2026-12-02T11:00:00Z',
    });

    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const lock = await acquireFileLock({
      lockPath,
      errorFor: () => new Error('unexpected'),
    });
    const pendingDone = applyOrgTaskMutation(
      filePath,
      { type: 'done', taskId: 'id:leaf-1' },
      { lockTimeoutMs: 5000 }
    );
    const mutatedOnDisk = (await nodeFs.readFile(filePath, 'utf-8')).replace(
      '- Old criterion',
      '- Changed criterion while lock held'
    );
    try {
      await nodeFs.writeFile(filePath, mutatedOnDisk, 'utf-8');
    } finally {
      await releaseFileLock(lock, lockPath);
    }

    await expect(pendingDone).rejects.toMatchObject({
      diagnostic: { code: 'stale_evidence' },
    });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(mutatedOnDisk);
  });
});

describe('org-task-editor (leaf-v1 reopen gating and impact)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-leaf-reopen-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects reopening parent tasks, non-DONE leaves, and stale previews while preserving raw bytes', async () => {
    const filePath = path.join(tempDir, 'reopen-gates.org');
    const bomCrlf =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* DONE Parent With Done Heading',
        ':PROPERTIES:',
        ':ID: parent-done',
        ':END:',
        '** DONE Done Child',
        ':PROPERTIES:',
        ':ID: child-done',
        ':END:',
        '*** Acceptance Criteria',
        '- Pass child',
        '*** Evidence',
        '**** [PASS] Verified',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${computeCriteriaSha256('- Pass child')!}`,
        ':RECORDED_AT: 2026-12-02T10:00:00Z',
        ':END:',
        'Verified check',
        '** TODO Open Child',
        ':PROPERTIES:',
        ':ID: child-todo',
        ':END:',
        '',
      ].join('\r\n');
    const rawBytes = Buffer.from(bomCrlf, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    for (const [selector, expectedCode] of [
      ['id:parent-done', 'parent_task_not_reopenable'],
      ['id:child-todo', 'task_not_done'],
    ] as const) {
      let previewErr: unknown;
      try {
        planOrgTaskMutation(bomCrlf, filePath, { type: 'reopen', taskId: selector });
      } catch (error) {
        previewErr = error;
      }
      expect(previewErr).toBeInstanceOf(OrgTaskEditError);
      expect((previewErr as OrgTaskEditError).diagnostic.code).toBe(expectedCode);

      await expect(applyOrgTaskMutation(filePath, { type: 'reopen', taskId: selector })).rejects.toMatchObject({
        diagnostic: { code: expectedCode },
      });
      expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);
    }

    const preview = planOrgTaskMutation(bomCrlf, filePath, { type: 'reopen', taskId: 'id:child-done' });
    await expect(
      applyOrgTaskMutation(
        filePath,
        { type: 'reopen', taskId: 'id:child-done' },
        { previewHash: preview.previewHash.replace(/^./, (ch) => (ch === 'a' ? 'b' : 'a')) }
      )
    ).rejects.toMatchObject({ diagnostic: { code: 'preview_hash_mismatch' } });
    expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);
  });

  it('reopens DONE leaf with reopened record, materializes ancestor headings, reports impact, and blocks re-completion until new pass', async () => {
    const filePath = path.join(tempDir, 'reopen-impact.org');
    const leafSha = computeCriteriaSha256('- Leaf works')!;
    const downDoneSha = computeCriteriaSha256('- Down works')!;
    const content =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Grandparent Scope',
        ':PROPERTIES:',
        ':ID: gp-1',
        ':END:',
        '** DONE Parent Scope With Done Title',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':END:',
        '*** DONE Target Leaf',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':END:',
        '**** Acceptance Criteria',
        '- Leaf works',
        '**** Evidence',
        '***** [PASS] Initial verification',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${leafSha}`,
        ':RECORDED_AT: 2026-12-02T10:00:00Z',
        ':END:',
        'Passed before reopen',
        '* TODO Downstream Inheriting Parent',
        ':PROPERTIES:',
        ':ID: down-parent-holder',
        ':DEPENDS_ON: parent-1',
        ':END:',
        '** TODO Child Of Holder',
        ':PROPERTIES:',
        ':ID: down-child',
        ':END:',
        '* DONE Downstream Already Verified',
        ':PROPERTIES:',
        ':ID: down-done',
        ':DEPENDS_ON: leaf-1',
        ':END:',
        '** Acceptance Criteria',
        '- Down works',
        '** Evidence',
        '*** [PASS] Down verification',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${downDoneSha}`,
        ':RECORDED_AT: 2026-12-02T10:30:00Z',
        ':END:',
        'Down passed earlier',
        '* TODO Unrelated Branch',
        ':PROPERTIES:',
        ':ID: unrelated-1',
        ':END:',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, Buffer.from(content, 'utf-8'));

    const reopened = await applyOrgTaskMutation(filePath, {
      type: 'reopen',
      taskId: 'id:leaf-1',
      reason: 'Regression found in edge case',
      recordedAt: '2026-12-02T12:00:00Z',
    });

    expect(reopened.applied).toBe(true);
    expect(reopened.details).toMatchObject({
      taskId: 'leaf-1',
      state: 'TODO',
      criteriaSha256: leafSha,
      reason: 'Regression found in edge case',
      deliveredAncestors: [],
      invalidatedAncestors: ['parent-1', 'gp-1'],
      dependentTaskIds: ['down-parent-holder', 'down-child', 'down-done'],
    });
    expect(reopened.details.affectedDownstream).toEqual([
      { orgId: 'down-parent-holder', position: '2', role: 'parent', entryReady: false, delivered: false },
      { orgId: 'down-child', position: '2.1', role: 'leaf', entryReady: false, delivered: false },
      { orgId: 'down-done', position: '3', role: 'leaf', entryReady: false, delivered: false },
    ]);

    const afterText = await nodeFs.readFile(filePath, 'utf-8');
    expect(afterText.startsWith('\uFEFF')).toBe(true);
    expect(afterText).toContain('\r\n');
    expect(afterText).not.toMatch(/[^\r]\n/);
    // Only the affected ancestor heading is rewritten; downstream and evidence text stay untouched.
    expect(afterText).toContain('** TODO Parent Scope With Done Title\r\n');
    expect(afterText).toContain('*** TODO Target Leaf\r\n');
    expect(afterText).toContain('Passed before reopen');
    expect(afterText).toContain('Regression found in edge case');
    expect(afterText).toContain('* DONE Downstream Already Verified\r\n');
    const parsedAfter = parseOrgTasksDocument(afterText, filePath);
    expect(parsedAfter.tasks.find((e) => e.task.id === 'parent-1')?.task.evidence).toBeUndefined();

    // Starting leaf-1 and calling done without new pass evidence is blocked by the reopened record.
    await applyOrgTaskMutation(filePath, { type: 'start', taskId: 'id:leaf-1' });
    await expect(applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf-1' })).rejects.toMatchObject({
      diagnostic: { code: 'latest_evidence_not_pass' },
    });
  });

  it('re-checks latest disk state under .tasks.org.lock before reopening', async () => {
    const filePath = path.join(tempDir, 'reopen-lock.org');
    const initial = [
      '#+TITLE: Tasks',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Leaf',
      ':PROPERTIES:',
      ':ID: leaf-lock',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, initial, 'utf-8');

    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const lock = await acquireFileLock({
      lockPath,
      errorFor: () => new Error('unexpected'),
    });
    const pendingReopen = applyOrgTaskMutation(
      filePath,
      { type: 'reopen', taskId: 'id:leaf-lock' },
      { lockTimeoutMs: 5000 }
    );
    const mutatedOnDisk = initial.replace('* DONE Leaf', '* TODO Leaf');
    try {
      await nodeFs.writeFile(filePath, mutatedOnDisk, 'utf-8');
    } finally {
      await releaseFileLock(lock, lockPath);
    }

    await expect(pendingReopen).rejects.toMatchObject({
      diagnostic: { code: 'task_not_done' },
    });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(mutatedOnDisk);
  });

  it('atomically transitions DONE leaf to DOING on reopen --continue and rejects without downgrading when blocked or stale', async () => {
    const filePath = path.join(tempDir, 'reopen-continue.org');
    const upstreamSha = computeCriteriaSha256('- Upstream OK')!;
    const leafSha = computeCriteriaSha256('- Leaf OK')!;
    const initial =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* DONE Upstream Prereq',
        ':PROPERTIES:',
        ':ID: up-1',
        ':END:',
        '** Acceptance Criteria',
        '- Upstream OK',
        '** Evidence',
        '*** [PASS] Upstream pass',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${upstreamSha}`,
        ':RECORDED_AT: 2026-12-02T09:00:00Z',
        ':END:',
        'Upstream verified',
        '* DONE Parent Container',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':DEPENDS_ON: up-1',
        ':END:',
        '** DONE Target Leaf',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':END:',
        '*** Acceptance Criteria',
        '- Leaf OK',
        '*** Evidence',
        '**** [PASS] Leaf pass',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${leafSha}`,
        ':RECORDED_AT: 2026-12-02T09:30:00Z',
        ':END:',
        'Leaf verified earlier',
        '* TODO Downstream Dependent',
        ':PROPERTIES:',
        ':ID: down-1',
        ':DEPENDS_ON: parent-1',
        ':END:',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, Buffer.from(initial, 'utf-8'));

    // Preview shows DOING + reopened without guidance and without touching disk.
    const preview = planOrgTaskMutation(initial, filePath, {
      type: 'reopen',
      taskId: '2.1',
      continue: true,
      reason: 'Need immediate rework',
      recordedAt: '2026-12-02T12:00:00Z',
    });
    expect(preview.changed).toBe(true);
    expect(preview.details).toMatchObject({ state: 'DOING', continue: true });
    expect(preview.details.guidance).toBeUndefined();
    expect(preview.nextContent).toContain('** DOING Target Leaf\r\n');
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(initial);

    // Cross-mode previewHash (without continue) is rejected.
    const plainPreview = planOrgTaskMutation(initial, filePath, {
      type: 'reopen',
      taskId: '2.1',
      reason: 'Need immediate rework',
      recordedAt: '2026-12-02T12:00:00Z',
    });
    await expect(
      applyOrgTaskMutation(
        filePath,
        {
          type: 'reopen',
          taskId: '2.1',
          continue: true,
          reason: 'Need immediate rework',
          recordedAt: '2026-12-02T12:00:00Z',
        },
        { previewHash: plainPreview.previewHash }
      )
    ).rejects.toMatchObject({ diagnostic: { code: 'preview_hash_mismatch' } });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(initial);

    // Real commit atomically writes DOING + reopened record, preserves BOM/CRLF/history, returns guidance, and invalidates ancestors/downstream.
    const committed = await applyOrgTaskMutation(
      filePath,
      {
        type: 'reopen',
        taskId: '2.1',
        continue: true,
        reason: 'Need immediate rework',
        recordedAt: '2026-12-02T12:00:00Z',
      },
      { previewHash: preview.previewHash }
    );
    expect(committed.applied).toBe(true);
    expect(committed.details).toMatchObject({
      taskId: 'leaf-1',
      state: 'DOING',
      continue: true,
      guidance: { code: 'review_task_granularity' },
      invalidatedAncestors: ['parent-1'],
      dependentTaskIds: ['down-1'],
    });

    const afterText = await nodeFs.readFile(filePath, 'utf-8');
    expect(afterText.startsWith('\uFEFF')).toBe(true);
    expect(afterText).toContain('\r\n');
    expect(afterText).not.toMatch(/[^\r]\n/);
    expect(afterText).toContain('* DOING Parent Container\r\n');
    expect(afterText).toContain('** DOING Target Leaf\r\n');
    expect(afterText).toContain('Leaf verified earlier');
    expect(afterText).toContain('Need immediate rework');

    // Old pass record cannot carry done without fresh pass evidence.
    await expect(
      applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'latest_evidence_not_pass' } });

    // Restore clean DONE leaf and verify lock-held re-check blocks reopen --continue without downgrading to TODO or writing a record.
    await nodeFs.writeFile(filePath, Buffer.from(initial, 'utf-8'));
    const rawInitialBytes = await nodeFs.readFile(filePath);
    await expect(
      applyOrgTaskMutation(filePath, { type: 'reopen', taskId: 'id:parent-1', continue: true })
    ).rejects.toMatchObject({ diagnostic: { code: 'parent_task_not_reopenable' } });
    await expect(
      applyOrgTaskMutation(filePath, { type: 'reopen', taskId: 'id:down-1', continue: true })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_done' } });
    await expect(
      applyOrgTaskMutation(filePath, {
        type: 'reopen',
        taskId: 'id:leaf-1',
        continue: true,
        recordedAt: 'not-a-timestamp',
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'invalid_recorded_at' } });
    expect(Buffer.compare(await nodeFs.readFile(filePath), rawInitialBytes)).toBe(0);

    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const lock = await acquireFileLock({
      lockPath,
      errorFor: () => new Error('unexpected'),
    });
    const pendingContinue = applyOrgTaskMutation(
      filePath,
      { type: 'reopen', taskId: 'id:leaf-1', continue: true, reason: 'Blocked under lock' },
      { lockTimeoutMs: 5000 }
    );
    const invalidatedUpstream = initial.replace('- Upstream OK', '- Upstream changed while lock held');
    try {
      await nodeFs.writeFile(filePath, Buffer.from(invalidatedUpstream, 'utf-8'));
    } finally {
      await releaseFileLock(lock, lockPath);
    }

    await expect(pendingContinue).rejects.toMatchObject({
      diagnostic: { code: 'unsatisfied_dependency' },
    });
    const afterBlocked = await nodeFs.readFile(filePath, 'utf-8');
    expect(afterBlocked).toBe(invalidatedUpstream);
    expect(afterBlocked).toContain('** DONE Target Leaf\r\n');
    expect(afterBlocked).not.toContain('Blocked under lock');
  });
});

describe('org-task-editor (leaf-v1 cancel gating and impact)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-leaf-cancel-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects cancelling parent tasks, DONE leaves, already cancelled leaves, empty reasons, and stale previews while preserving raw bytes', async () => {
    const filePath = path.join(tempDir, 'cancel-gates.org');
    const bomCrlf =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Parent Scope',
        ':PROPERTIES:',
        ':ID: parent-open',
        ':END:',
        '** TODO Child Open',
        ':PROPERTIES:',
        ':ID: child-open',
        ':END:',
        '* DONE Leaf Done',
        ':PROPERTIES:',
        ':ID: leaf-done',
        ':END:',
        '* CANCELLED Leaf Already Cancelled',
        ':PROPERTIES:',
        ':ID: leaf-cancelled',
        ':END:',
        '** Cancellation',
        'Recorded at: 2026-12-02T10:00:00.000Z',
        'Dropped earlier',
        '',
      ].join('\r\n');
    const rawBytes = Buffer.from(bomCrlf, 'utf-8');
    await nodeFs.writeFile(filePath, rawBytes);

    for (const [mutation, expectedCode] of [
      [{ type: 'cancel', taskId: 'id:parent-open', reason: 'Try parent' }, 'parent_task_not_cancellable'],
      [{ type: 'cancel', taskId: 'id:leaf-done', reason: 'Try done' }, 'task_done'],
      [{ type: 'cancel', taskId: 'id:leaf-cancelled', reason: 'Try repeat' }, 'already_cancelled'],
      [{ type: 'cancel', taskId: 'id:child-open', reason: '   ' }, 'missing_cancellation_reason'],
    ] as const) {
      let previewError: unknown;
      try {
        planOrgTaskMutation(bomCrlf, filePath, mutation);
      } catch (error) {
        previewError = error;
      }
      expect(previewError).toBeInstanceOf(OrgTaskEditError);
      expect((previewError as OrgTaskEditError).diagnostic.code).toBe(expectedCode);

      await expect(applyOrgTaskMutation(filePath, mutation)).rejects.toMatchObject({
        diagnostic: { code: expectedCode },
      });
      expect(await nodeFs.readFile(filePath)).toEqual(rawBytes);
    }

    const preview = planOrgTaskMutation(bomCrlf, filePath, {
      type: 'cancel',
      taskId: 'id:child-open',
      reason: 'Preview before concurrent change',
    });
    const modifiedBytes = Buffer.from(
      bomCrlf.replace('** TODO Child Open', '** DOING Child Open'),
      'utf-8'
    );
    await nodeFs.writeFile(filePath, modifiedBytes);

    await expect(
      applyOrgTaskMutation(
        filePath,
        { type: 'cancel', taskId: 'id:child-open', reason: 'Preview before concurrent change' },
        { previewHash: preview.previewHash }
      )
    ).rejects.toMatchObject({
      diagnostic: { code: 'preview_hash_mismatch' },
    });
    expect(await nodeFs.readFile(filePath)).toEqual(modifiedBytes);
  });

  it('cancels an open leaf atomically with CRLF/BOM and history preservation, counts closed not delivered, and releases downstream without rewriting them', async () => {
    const filePath = path.join(tempDir, 'cancel-impact.org');
    const criteriaSha = computeCriteriaSha256('- Sibling done criterion');
    const bomCrlf =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Parent Scope',
        ':PROPERTIES:',
        ':ID: parent-scope',
        ':END:',
        '** DONE Done Sibling',
        ':PROPERTIES:',
        ':ID: sibling-done',
        ':END:',
        '*** Acceptance Criteria',
        '- Sibling done criterion',
        '*** Evidence',
        '**** [PASS] 2026-12-02T09:00:00.000Z Verified sibling',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${criteriaSha}`,
        ':RECORDED_AT: 2026-12-02T09:00:00.000Z',
        ':END:',
        '** DOING Target Leaf',
        ':PROPERTIES:',
        ':ID: target-leaf',
        ':END:',
        '*** Evidence',
        '**** [FAIL] 2026-12-02T10:00:00.000Z Initial failed attempt',
        ':PROPERTIES:',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-02T10:00:00.000Z',
        ':END:',
        '*** Notes',
        'Keep existing notes',
        '* TODO Direct Dependent',
        ':PROPERTIES:',
        ':ID: direct-dep',
        ':DEPENDS_ON: target-leaf',
        ':END:',
        '* TODO Parent Dependent',
        ':PROPERTIES:',
        ':ID: parent-dep',
        ':DEPENDS_ON: parent-scope',
        ':END:',
        '* CANCELLED Already Cancelled Downstream',
        ':PROPERTIES:',
        ':ID: cancelled-dep',
        ':DEPENDS_ON: target-leaf',
        ':END:',
        '** Cancellation',
        'Recorded at: 2026-12-02T08:00:00.000Z',
        'Already out of scope',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, Buffer.from(bomCrlf, 'utf-8'));

    const preview = planOrgTaskMutation(bomCrlf, filePath, {
      type: 'cancel',
      taskId: 'id:target-leaf',
      reason: 'Requirement removed',
    });
    expect(preview.changed).toBe(true);
    expect(preview.details).toMatchObject({
      taskId: 'target-leaf',
      state: 'CANCELLED',
      reason: 'Requirement removed',
      dependentTaskIds: [],
      deliveredAncestors: [],
      ancestors: [
        expect.objectContaining({
          orgId: 'parent-scope',
          closed: true,
          delivered: false,
        }),
      ],
    });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(bomCrlf);

    const committed = await applyOrgTaskMutation(
      filePath,
      {
        type: 'cancel',
        taskId: 'id:target-leaf',
        reason: 'Requirement removed',
      },
      { previewHash: preview.previewHash }
    );
    expect(committed.changed).toBe(true);
    expect(committed.details).toEqual(preview.details);

    const updated = await nodeFs.readFile(filePath, 'utf-8');
    expect(updated.startsWith('\uFEFF')).toBe(true);
    expect(updated).toContain('\r\n');
    expect(updated.replace(/\r\n/g, '')).not.toContain('\n');
    expect(updated).toContain('* DONE Parent Scope\r\n');
    expect(updated).toContain('** CANCELLED Target Leaf\r\n');
    expect(updated).toContain('**** [FAIL] 2026-12-02T10:00:00.000Z Initial failed attempt\r\n');
    expect(updated).toContain('*** Notes\r\nKeep existing notes\r\n');
    expect(updated).toContain('*** Cancellation\r\nRecorded at: ');
    expect(updated).toContain('Requirement removed\r\n');
    expect(updated).toContain('* TODO Direct Dependent\r\n');
    expect(updated).toContain('* TODO Parent Dependent\r\n');
    expect(updated.match(/\[PASS\]/g)).toHaveLength(1);

    const afterDoc = parseOrgTasksDocument(updated, filePath);
    const execution = evaluateOrgTaskExecution(afterDoc);
    expect(execution.byId.get('target-leaf')?.delivery).toMatchObject({
      delivered: false,
      closed: true,
      cancelled: true,
    });
    expect(execution.byId.get('parent-scope')?.delivery).toMatchObject({
      delivered: false,
      closed: true,
      cancelled: false,
    });
    expect(execution.byId.get('parent-dep')?.entry.ready).toBe(true);

    // Cancellation releases the parent-dependent leaf: starting it now succeeds without touching
    // the downstream rows that the cancel itself left alone.
    const startedDependent = await applyOrgTaskMutation(filePath, { type: 'start', taskId: 'id:parent-dep' });
    expect(startedDependent.applied).toBe(true);
    const afterStart = await nodeFs.readFile(filePath, 'utf-8');
    expect(afterStart).toContain('* DOING Parent Dependent\r\n');
    expect(afterStart.match(/\[PASS\]/g)).toHaveLength(1);

    await expect(
      applyOrgTaskMutation(filePath, {
        type: 'cancel',
        taskId: 'id:target-leaf',
        reason: 'Second attempt',
      })
    ).rejects.toMatchObject({
      diagnostic: { code: 'already_cancelled' },
    });
  });

  it('re-validates cancellation eligibility inside the write lock when a concurrent writer closes the target leaf', async () => {
    const filePath = path.join(tempDir, 'cancel-lock.org');
    const initial =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* DOING Target Leaf',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':END:',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, Buffer.from(initial, 'utf-8'));

    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const lock = await acquireFileLock({
      lockPath,
      errorFor: () => new Error('unexpected'),
    });
    const pendingCancel = applyOrgTaskMutation(
      filePath,
      { type: 'cancel', taskId: 'id:leaf-1', reason: 'Lost race under lock' },
      { lockTimeoutMs: 5000 }
    );
    const closedByOther = initial.replace('* DOING Target Leaf', '* DONE Target Leaf');
    try {
      await nodeFs.writeFile(filePath, Buffer.from(closedByOther, 'utf-8'));
    } finally {
      await releaseFileLock(lock, lockPath);
    }

    await expect(pendingCancel).rejects.toMatchObject({
      diagnostic: { code: 'task_done' },
    });
    const finalContent = await nodeFs.readFile(filePath, 'utf-8');
    expect(finalContent).toBe(closedByOther);
    expect(finalContent).not.toContain('Lost race under lock');
  });
});

describe('org-task-editor (write-time ancestor materialization)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-org-materialize-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const header = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ];

  const passEvidence = (criteria: string, stars: string) => [
    `${stars} Evidence`,
    `${stars}* [PASS] Checked`,
    ':PROPERTIES:',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${computeCriteriaSha256(criteria)!}`,
    ':RECORDED_AT: 2026-12-02T10:00:00Z',
    ':END:',
    'Checked',
  ];

  const parseStates = (content: string, sourcePath: string) => {
    const execution = evaluateOrgTaskExecution(parseOrgTasksDocument(content, sourcePath));
    return new Map(execution.nodes.map((node) => [node.taskId, node]));
  };

  it('materializes a completed leaf parent to DONE and propagates to every ancestor in one commit', async () => {
    const filePath = path.join(tempDir, 'done-ancestors.org');
    const criteria = '- Leaf ok';
    const content = [
      ...header,
      '* TODO Grandparent',
      ':PROPERTIES:',
      ':ID: gp',
      ':END:',
      '** TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '*** DOING Leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      ':END:',
      '**** Acceptance Criteria',
      criteria,
      ...passEvidence(criteria, '****'),
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    const result = await applyOrgTaskMutation(filePath, { type: 'done', taskId: 'id:leaf' });
    expect(result.applied).toBe(true);

    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('* DONE Grandparent\n');
    expect(committed).toContain('** DONE Parent\n');
    expect(committed).toContain('*** DONE Leaf\n');
    const nodes = parseStates(committed, filePath);
    for (const taskId of ['gp', 'parent', 'leaf']) {
      expect(nodes.get(taskId)).toMatchObject({ staleState: false });
      expect(nodes.get(taskId)?.state).toBe('DONE');
    }
  });

  it('materializes the parent to DONE when its last open leaf is cancelled', async () => {
    const filePath = path.join(tempDir, 'cancel-ancestor.org');
    const content = [
      ...header,
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** DOING Leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    await applyOrgTaskMutation(filePath, { type: 'cancel', taskId: 'id:leaf', reason: 'No longer needed' });
    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('* DONE Parent\n');
    expect(committed).toContain('** CANCELLED Leaf\n');
    expect(parseStates(committed, filePath).get('parent')).toMatchObject({
      materializedState: 'DONE',
      derivedState: 'DONE',
      staleState: false,
    });
  });

  it('starts a leaf released by a cancelled prerequisite while the closed parent stays undelivered', async () => {
    const filePath = path.join(tempDir, 'released-start.org');
    const criteria = '- Delivered check';
    const content = [
      ...header,
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** DONE Delivered Leaf',
      ':PROPERTIES:',
      ':ID: delivered',
      ':END:',
      '*** Acceptance Criteria',
      criteria,
      ...passEvidence(criteria, '***'),
      '** CANCELLED Dropped Leaf',
      ':PROPERTIES:',
      ':ID: dropped',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-02T11:00:00Z',
      'Out of scope.',
      '* TODO Dependent Of Cancelled Leaf',
      ':PROPERTIES:',
      ':ID: dependent',
      ':DEPENDS_ON: dropped',
      ':END:',
      '* TODO Dependent Of Closed Parent',
      ':PROPERTIES:',
      ':ID: late',
      ':DEPENDS_ON: parent',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    const before = parseStates(content, filePath);
    expect(before.get('parent')?.derivedState).toBe('DONE');
    expect(before.get('dependent')?.entry.ready).toBe(true);
    expect(before.get('late')?.entry.ready).toBe(true);

    const startedDependent = await applyOrgTaskMutation(filePath, { type: 'start', taskId: 'id:dependent' });
    expect(startedDependent.applied).toBe(true);
    const startedLate = await applyOrgTaskMutation(filePath, { type: 'start', taskId: 'id:late' });
    expect(startedLate.applied).toBe(true);

    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('* DOING Dependent Of Cancelled Leaf\n');
    expect(committed).toContain('* DOING Dependent Of Closed Parent\n');
    expect(committed).toContain('** CANCELLED Dropped Leaf\n');
    // Cancellation releases the dependency without writing any passing evidence.
    expect(committed.match(/\[PASS\]/g)).toHaveLength(1);
    const nodes = parseStates(committed, filePath);
    expect(nodes.get('dropped')?.delivery).toMatchObject({ delivered: false, cancelled: true, closed: true });
    expect(nodes.get('parent')?.delivery).toMatchObject({ delivered: false, closed: true });
  });

  it('materializes the parent to WAITING when the subtree already carries an ABORTED leaf', async () => {
    const filePath = path.join(tempDir, 'aborted-ancestor.org');
    const content = [
      ...header,
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed',
      ':END:',
      '** TODO Recovery Leaf',
      ':PROPERTIES:',
      ':ID: recovery',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    await applyOrgTaskMutation(filePath, { type: 'start', taskId: 'id:recovery' });
    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('* WAITING Parent\n');
    expect(committed).toContain('** DOING Recovery Leaf\n');
    expect(committed).toContain('** ABORTED Failed Leaf\n');
    expect(parseStates(committed, filePath).get('parent')).toMatchObject({
      materializedState: 'WAITING',
      derivedState: 'WAITING',
      staleState: false,
    });
  });

  it('aborts a leaf with a failure record, keeps its history, and materializes every ancestor to WAITING', async () => {
    const filePath = path.join(tempDir, 'abort-leaf.org');
    const criteria = '- Leaf ok';
    const content = [
      ...header,
      '* TODO Grandparent',
      ':PROPERTIES:',
      ':ID: gp',
      ':END:',
      '** DOING Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '*** DOING Leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      ':END:',
      'Body prose kept',
      '**** Acceptance Criteria',
      criteria,
      '**** Evidence',
      '***** [FAIL] 2026-12-02T10:00:00Z Prior run',
      ':PROPERTIES:',
      ':RESULT: fail',
      `:CRITERIA_SHA256: ${computeCriteriaSha256(criteria)!}`,
      ':RECORDED_AT: 2026-12-02T10:00:00Z',
      ':END:',
      'Prior run failed.',
      '* TODO Downstream After Abort',
      ':PROPERTIES:',
      ':ID: down',
      ':DEPENDS_ON: leaf',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    const result = await applyOrgTaskMutation(filePath, {
      type: 'abort',
      taskId: 'id:leaf',
      reason: 'Upstream token exchange failed\nwith HTTP 503',
      recordedAt: '2026-12-05T09:00:00.000Z',
    });
    expect(result.applied).toBe(true);
    expect(result.details).toMatchObject({
      taskId: 'leaf',
      state: 'ABORTED',
      reason: 'Upstream token exchange failed\nwith HTTP 503',
      recordedAt: '2026-12-05T09:00:00.000Z',
      ancestors: [
        expect.objectContaining({ orgId: 'parent' }),
        expect.objectContaining({ orgId: 'gp' }),
      ],
    });

    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('* WAITING Grandparent\n');
    expect(committed).toContain('** WAITING Parent\n');
    expect(committed).toContain('*** ABORTED Leaf\n');
    // The failure record keeps the given timestamp and the raw reason, and the
    // leaf's own body, criteria, and earlier non-pass evidence survive.
    expect(committed).toContain(
      '**** Cancellation\nRecorded at: 2026-12-05T09:00:00.000Z\nUpstream token exchange failed\nwith HTTP 503\n'
    );
    expect(committed).toContain('Body prose kept\n');
    expect(committed).toContain('**** Acceptance Criteria\n- Leaf ok\n');
    expect(committed).toContain('***** [FAIL] 2026-12-02T10:00:00Z Prior run\n');
    expect(committed).toContain('Prior run failed.\n');
    expect(committed).not.toContain('[PASS]');

    const nodes = parseStates(committed, filePath);
    expect(nodes.get('leaf')?.delivery).toMatchObject({
      delivered: false,
      cancelled: false,
      closed: false,
    });
    for (const taskId of ['parent', 'gp']) {
      expect(nodes.get(taskId)).toMatchObject({
        materializedState: 'WAITING',
        derivedState: 'WAITING',
        staleState: false,
      });
    }
    // Aborting closes nothing, so the dependent stays blocked.
    expect(nodes.get('down')?.entry.ready).toBe(false);
    expect(nodes.get('parent')?.delivery.delivered).toBe(false);
  });

  it('rejects aborting parent, DONE, CANCELLED, and already ABORTED tasks, and an empty reason, without writing', async () => {
    const filePath = path.join(tempDir, 'abort-rejects.org');
    const criteria = '- Done ok';
    const content = [
      ...header,
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** TODO Leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      ':END:',
      '* DONE Finished',
      ':PROPERTIES:',
      ':ID: finished',
      ':END:',
      '** Acceptance Criteria',
      criteria,
      ...passEvidence(criteria, '**'),
      '* CANCELLED Dropped',
      ':PROPERTIES:',
      ':ID: dropped',
      ':END:',
      '** Cancellation',
      'Recorded at: 2026-12-02T11:00:00Z',
      'Out of scope.',
      '* ABORTED Failed',
      ':PROPERTIES:',
      ':ID: failed',
      ':END:',
      '** Cancellation',
      'Recorded at: 2026-12-02T12:00:00Z',
      'Broke down.',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    const reject = async (mutation: OrgTaskMutation, code: string) => {
      await expect(applyOrgTaskMutation(filePath, mutation)).rejects.toMatchObject({
        name: 'OrgTaskEditError',
        diagnostic: { code },
      });
      expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(content);
    };

    await reject({ type: 'abort', taskId: 'id:parent', reason: 'Parent failed' }, 'parent_task_not_abortable');
    await reject({ type: 'abort', taskId: 'id:finished', reason: 'Fail it' }, 'task_done');
    await reject({ type: 'abort', taskId: 'id:dropped', reason: 'Fail it' }, 'already_cancelled');
    await reject({ type: 'abort', taskId: 'id:failed', reason: 'Fail again' }, 'already_aborted');
    await reject({ type: 'abort', taskId: 'id:leaf', reason: '   ' }, 'missing_abort_reason');
  });

  it('preserves BOM and CRLF when aborting a leaf', async () => {
    const filePath = path.join(tempDir, 'abort-bom-crlf.org');
    const content =
      '\uFEFF' +
      [
        ...header,
        '* TODO Parent',
        ':PROPERTIES:',
        ':ID: parent',
        ':END:',
        '** DOING Leaf',
        ':PROPERTIES:',
        ':ID: leaf',
        ':END:',
        'Existing body',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    await applyOrgTaskMutation(filePath, {
      type: 'abort',
      taskId: 'id:leaf',
      reason: 'Deploy failed',
      recordedAt: '2026-12-05T09:00:00.000Z',
    });

    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed.startsWith('\uFEFF')).toBe(true);
    expect(committed.replace(/\r\n/g, '')).not.toContain('\n');
    expect(committed).toContain('* WAITING Parent\r\n');
    expect(committed).toContain('** ABORTED Leaf\r\n');
    expect(committed).toContain('Existing body\r\n');
    expect(committed).toContain('*** Cancellation\r\nRecorded at: 2026-12-05T09:00:00.000Z\r\nDeploy failed\r\n');
  });

  it('drops a DONE ancestor back to DOING when a leaf is reopened --continue', async () => {
    const filePath = path.join(tempDir, 'reopen-ancestor.org');
    const first = '- First ok';
    const second = '- Second ok';
    const content = [
      ...header,
      '* DONE Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** DONE Reopened Leaf',
      ':PROPERTIES:',
      ':ID: leaf-a',
      ':END:',
      '*** Acceptance Criteria',
      first,
      ...passEvidence(first, '***'),
      '** DONE Sibling Leaf',
      ':PROPERTIES:',
      ':ID: leaf-b',
      ':END:',
      '*** Acceptance Criteria',
      second,
      ...passEvidence(second, '***'),
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    await applyOrgTaskMutation(filePath, {
      type: 'reopen',
      taskId: 'id:leaf-a',
      continue: true,
      reason: 'Rework needed',
      recordedAt: '2026-12-02T12:00:00Z',
    });
    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('* DOING Parent\n');
    expect(committed).toContain('** DOING Reopened Leaf\n');
    expect(committed).toContain('** DONE Sibling Leaf\n');
    expect(parseStates(committed, filePath).get('parent')).toMatchObject({
      materializedState: 'DOING',
      derivedState: 'DOING',
      staleState: false,
    });
  });

  it('reopens an ABORTED leaf --continue with its failure record intact and lifts the parent out of WAITING', async () => {
    const filePath = path.join(tempDir, 'reopen-aborted-continue.org');
    const content =
      '\uFEFF' +
      [
        ...header,
        '* TODO Parent Scope',
        ':PROPERTIES:',
        ':ID: parent',
        ':END:',
        '** ABORTED Work Leaf',
        ':PROPERTIES:',
        ':ID: leaf',
        ':END:',
        '*** Acceptance Criteria',
        '- Leaf works',
        '*** Cancellation',
        'Recorded at: 2026-12-05T09:00:00.000Z',
        'Token exchange failed',
        '** DONE Follow-up Leaf',
        ':PROPERTIES:',
        ':ID: sibling',
        ':END:',
        '*** Acceptance Criteria',
        '- Follow-up works',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    const result = await applyOrgTaskMutation(filePath, {
      type: 'reopen',
      taskId: 'id:leaf',
      continue: true,
      reason: 'Retry after config fix',
      recordedAt: '2026-12-06T09:00:00.000Z',
    });
    expect(result.applied).toBe(true);
    expect(result.details).toMatchObject({
      taskId: 'leaf',
      state: 'DOING',
      continue: true,
      guidance: { code: 'review_task_granularity' },
    });

    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed.startsWith('\uFEFF')).toBe(true);
    expect(committed.replace(/\r\n/g, '')).not.toContain('\n');
    expect(committed).toContain('** DOING Work Leaf\r\n');
    // The failure record survives verbatim and the reopened entry lands as separate evidence.
    expect(committed).toContain(
      '*** Cancellation\r\nRecorded at: 2026-12-05T09:00:00.000Z\r\nToken exchange failed\r\n'
    );
    expect(committed).toContain(
      '*** Evidence\r\n**** [REOPENED] 2026-12-06T09:00:00.000Z Retry after config fix\r\n'
    );
    // The reopened leaf is open again, so the parent leaves WAITING for DOING rather than DONE.
    expect(committed).toContain('* DOING Parent Scope\r\n');
    expect(committed).toContain('** DONE Follow-up Leaf\r\n');

    const nodes = parseStates(committed, filePath);
    expect(nodes.get('leaf')?.delivery).toMatchObject({
      delivered: false,
      cancelled: false,
      closed: false,
    });
    expect(nodes.get('parent')).toMatchObject({
      materializedState: 'DOING',
      derivedState: 'DOING',
      staleState: false,
    });
  });

  it('reopens an ABORTED leaf to TODO and appends a later failure below the kept record', async () => {
    const filePath = path.join(tempDir, 'reopen-aborted-todo.org');
    const content = [
      ...header,
      '* WAITING Parent Scope',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** ABORTED Work Leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      ':END:',
      '*** Acceptance Criteria',
      '- Leaf works',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:00:00.000Z',
      'Token exchange failed',
      '** DONE Follow-up Leaf',
      ':PROPERTIES:',
      ':ID: sibling',
      ':END:',
      '*** Acceptance Criteria',
      '- Follow-up works',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    const reopened = await applyOrgTaskMutation(filePath, {
      type: 'reopen',
      taskId: 'id:leaf',
      reason: 'Back to backlog',
      recordedAt: '2026-12-06T10:00:00.000Z',
    });
    expect(reopened.details).toMatchObject({ taskId: 'leaf', state: 'TODO' });
    expect(reopened.details.guidance).toBeUndefined();
    let committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('** TODO Work Leaf\n');
    expect(committed).toContain('* DOING Parent Scope\n');
    expect(committed).toContain('Token exchange failed\n');

    // Retrying after a reopen fails again: the second failure joins the one Cancellation section.
    await applyOrgTaskMutation(filePath, {
      type: 'abort',
      taskId: 'id:leaf',
      reason: 'Retry failed too',
      recordedAt: '2026-12-06T11:00:00.000Z',
    });
    committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed.match(/\*\*\* Cancellation\n/g)).toHaveLength(1);
    expect(committed).toContain(
      '*** Cancellation\nRecorded at: 2026-12-05T09:00:00.000Z\nToken exchange failed\n\nRecorded at: 2026-12-06T11:00:00.000Z\nRetry failed too\n'
    );
    expect(committed).toContain('[REOPENED] 2026-12-06T10:00:00.000Z Back to backlog');
    expect(committed).toContain('** ABORTED Work Leaf\n');
    expect(committed).toContain('* WAITING Parent Scope\n');
    expect(parseStates(committed, filePath).get('parent')).toMatchObject({
      materializedState: 'WAITING',
      derivedState: 'WAITING',
      staleState: false,
    });
  });

  it('cancels an ABORTED leaf without overwriting its failure record and materializes the parent to DONE', async () => {
    const filePath = path.join(tempDir, 'cancel-aborted.org');
    const content =
      '\uFEFF' +
      [
        ...header,
        '* WAITING Parent Scope',
        ':PROPERTIES:',
        ':ID: parent',
        ':END:',
        '** ABORTED Work Leaf',
        ':PROPERTIES:',
        ':ID: leaf',
        ':END:',
        'Body prose kept',
        '*** Acceptance Criteria',
        '- Leaf works',
        '*** Cancellation',
        'Recorded at: 2026-12-05T09:00:00.000Z',
        'Token exchange failed',
        '* TODO Downstream Dependent',
        ':PROPERTIES:',
        ':ID: down',
        ':DEPENDS_ON: leaf',
        ':END:',
        '** Acceptance Criteria',
        '- Downstream works',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    const result = await applyOrgTaskMutation(filePath, {
      type: 'cancel',
      taskId: 'id:leaf',
      reason: 'No longer needed',
      recordedAt: '2026-12-06T09:00:00.000Z',
    });
    expect(result.applied).toBe(true);
    expect(result.details).toMatchObject({
      taskId: 'leaf',
      state: 'CANCELLED',
      reason: 'No longer needed',
      recordedAt: '2026-12-06T09:00:00.000Z',
    });

    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed.startsWith('\uFEFF')).toBe(true);
    expect(committed.replace(/\r\n/g, '')).not.toContain('\n');
    expect(committed).toContain('** CANCELLED Work Leaf\r\n');
    expect(committed).toContain('Body prose kept\r\n');
    // The failure record is kept and the cancellation is appended in the same section.
    expect(committed.match(/\*\*\* Cancellation\r\n/g)).toHaveLength(1);
    expect(committed).toContain(
      '*** Cancellation\r\nRecorded at: 2026-12-05T09:00:00.000Z\r\nToken exchange failed\r\n\r\nCancelled at: 2026-12-06T09:00:00.000Z\r\nNo longer needed\r\n'
    );
    // Cancelling the last open leaf closes the subtree without claiming a delivery.
    expect(committed).toContain('* DONE Parent Scope\r\n');

    const nodes = parseStates(committed, filePath);
    expect(nodes.get('leaf')?.delivery).toMatchObject({
      delivered: false,
      cancelled: true,
      closed: true,
    });
    expect(nodes.get('down')?.entry.ready).toBe(true);
    expect(nodes.get('parent')).toMatchObject({
      materializedState: 'DONE',
      derivedState: 'DONE',
      staleState: false,
    });
  });

  it('repairs only the affected ancestor chain and leaves an unrelated stale parent heading untouched', async () => {
    const filePath = path.join(tempDir, 'unrelated-stale.org');
    const staleCriteria = '- Stale ok';
    const content = [
      ...header,
      '* TODO Clean Parent',
      ':PROPERTIES:',
      ':ID: clean-parent',
      ':END:',
      '** DOING Clean Leaf',
      ':PROPERTIES:',
      ':ID: clean-leaf',
      ':END:',
      '* TODO Stale Parent',
      ':PROPERTIES:',
      ':ID: stale-parent',
      ':END:',
      '** DONE Stale Leaf',
      ':PROPERTIES:',
      ':ID: stale-leaf',
      ':END:',
      '*** Acceptance Criteria',
      staleCriteria,
      ...passEvidence(staleCriteria, '***'),
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    await applyOrgTaskMutation(filePath, {
      type: 'cancel',
      taskId: 'id:clean-leaf',
      reason: 'Out of scope',
    });
    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('* DONE Clean Parent\n');
    expect(committed).toContain('* TODO Stale Parent\n');
    expect(committed).toContain('** DONE Stale Leaf\n');
    const nodes = parseStates(committed, filePath);
    expect(nodes.get('clean-parent')).toMatchObject({ staleState: false, state: 'DONE' });
    expect(nodes.get('stale-parent')).toMatchObject({
      materializedState: 'TODO',
      derivedState: 'DONE',
      staleState: true,
    });
  });

  it('keeps preview read-only and byte-identical, then repairs on commit while preserving BOM and CRLF', async () => {
    const filePath = path.join(tempDir, 'preview-no-repair.org');
    const content =
      '\uFEFF' +
      [
        ...header,
        '* TODO Parent',
        ':PROPERTIES:',
        ':ID: parent',
        ':END:',
        '** DOING Leaf',
        ':PROPERTIES:',
        ':ID: leaf',
        ':END:',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, Buffer.from(content, 'utf-8'));
    const originalBytes = await nodeFs.readFile(filePath);

    const mutation = {
      type: 'cancel' as const,
      taskId: 'id:leaf',
      reason: 'Dropped requirement',
    };
    const preview = planOrgTaskMutation(content, filePath, mutation);
    expect(preview.changed).toBe(true);
    expect(preview.nextContent).toContain('* TODO Parent\r\n');
    expect(preview.nextContent).toContain('** CANCELLED Leaf\r\n');
    expect(Buffer.compare(await nodeFs.readFile(filePath), originalBytes)).toBe(0);

    await applyOrgTaskMutation(filePath, mutation, { previewHash: preview.previewHash });
    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed.startsWith('\uFEFF')).toBe(true);
    expect(committed).toContain('* DONE Parent\r\n');
    expect(committed).toContain('** CANCELLED Leaf\r\n');
    expect(committed.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('recovers from a graph publish failure without replaying and rebuilds the repaired source', async () => {
    const filePath = path.join(tempDir, 'graph-failure.org');
    const content = [
      ...header,
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** DOING Leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');
    await loadOrgTaskGraph({ changeDir: tempDir, sourcePath: filePath, mode: 'refresh' });

    const failure = await applyOrgTaskMutation(
      filePath,
      { type: 'cancel', taskId: 'id:leaf', reason: 'Dropped requirement' },
      {
        changeDir: tempDir,
        commitHooks: {
          publishGraph: async () => {
            throw new Error('injected publishGraph failure');
          },
        },
      }
    );
    expect(failure.applied).toBe(true);
    expect(failure.graph).toMatchObject({ status: 'repair_needed', persisted: false });

    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('* DONE Parent\n');
    expect(committed).toContain('** CANCELLED Leaf\n');

    const rebuilt = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath: filePath, mode: 'readonly' });
    expect(rebuilt).toMatchObject({ missing: false, source: 'rebuilt', persisted: false });
    if (rebuilt.missing) throw new Error('unreachable');
    expect(rebuilt.execution?.byId.get('parent')).toMatchObject({
      materializedState: 'DONE',
      derivedState: 'DONE',
      staleState: false,
    });
  });

  it('recomputes repairs from the latest content read inside the write lock', async () => {
    const filePath = path.join(tempDir, 'lock-latest.org');
    const criteria = '- Leaf ok';
    const initial = [
      ...header,
      '* TODO Grandparent',
      ':PROPERTIES:',
      ':ID: gp',
      ':END:',
      '** TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '*** DOING Leaf',
      ':PROPERTIES:',
      ':ID: leaf',
      ':END:',
      '**** Acceptance Criteria',
      criteria,
      ...passEvidence(criteria, '****'),
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, initial, 'utf-8');

    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const lock = await acquireFileLock({ lockPath, errorFor: () => new Error('unexpected') });
    const pendingDone = applyOrgTaskMutation(
      filePath,
      { type: 'done', taskId: 'id:leaf' },
      { lockTimeoutMs: 5000 }
    );
    const changedUnderLock = initial.replace('* TODO Grandparent', '* CANCELLED Grandparent');
    try {
      await nodeFs.writeFile(filePath, changedUnderLock, 'utf-8');
    } finally {
      await releaseFileLock(lock, lockPath);
    }

    const result = await pendingDone;
    expect(result.applied).toBe(true);
    const committed = await nodeFs.readFile(filePath, 'utf-8');
    expect(committed).toContain('* DONE Grandparent\n');
    expect(committed).toContain('** DONE Parent\n');
    expect(committed).toContain('*** DONE Leaf\n');
  });
});

describe('org-task-editor (leaf-v1 split preserving acceptance identity)', () => {
  let tempDir: string;
  const leafHeader = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\r\n');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-leaf-split-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('preserves original ID, criteria, direct body, evidence, history, custom sections, and CRLF+BOM on an explicit acceptance leaf without ancestor self-lock', async () => {
    const filePath = path.join(tempDir, 'split-acceptance.org');
    const upCriteriaSha = computeCriteriaSha256('- Upstream ready')!;
    const origCriteria = '- Whole deliverable passes\r\n#+begin_src org\r\n** Literal inside code block\r\n#+end_src';
    const initial =
      '\uFEFF' +
      [
        leafHeader,
        '* DONE Upstream Work',
        ':PROPERTIES:',
        ':ID: up-1',
        ':END:',
        '** Acceptance Criteria',
        '- Upstream ready',
        '** Evidence',
        '*** [PASS] 2026-12-03T00:00:00.000Z Upstream verified',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${upCriteriaSha}`,
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        '* DOING Complex Feature',
        ':PROPERTIES:',
        ':ID: orig-id',
        ':DEPENDS_ON: up-1',
        ':OWNER: core-team',
        ':END:',
        'Direct prose for overall verification',
        '** Acceptance Criteria',
        origCriteria,
        '** Evidence',
        '*** [FAIL] 2026-12-03T00:05:00.000Z First pass attempt failed',
        ':PROPERTIES:',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-03T00:05:00.000Z',
        ':END:',
        '** Historical Evidence',
        'Preserved audit note',
        '** Notes',
        'Keep extra custom section',
        '* TODO Downstream Integration',
        ':PROPERTIES:',
        ':ID: downstream',
        ':DEPENDS_ON: orig-id',
        ':END:',
        '** Acceptance Criteria',
        '- Integration succeeds',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, Buffer.from(initial, 'utf-8'));

    const splitMutation = {
      type: 'split' as const,
      taskId: 'id:orig-id',
      mode: 'children' as const,
      parts: [
        {
          id: 'part-1',
          title: 'Implement Core',
          description: 'Core direct body prose',
          criteria: '- Core unit tests pass',
        },
        {
          id: 'part-2',
          title: 'Wire Integration',
          description: 'Integration direct body prose',
          criteria: '- Wiring tests pass',
          dependsOn: ['part-1'],
        },
      ],
    };

    const preview = planOrgTaskMutation(initial, filePath, splitMutation);
    const childIds = preview.details.newTaskIds as string[];
    const parentTaskId = preview.details.parentTaskId as string;
    expect(childIds).toHaveLength(2);
    expect(parentTaskId).toBeTruthy();
    expect(parentTaskId).not.toBe('orig-id');
    expect(preview.details.acceptanceTaskId).toBe('orig-id');

    const committed = await applyOrgTaskMutation(filePath, splitMutation, {
      previewHash: preview.previewHash,
    });
    expect(committed.details).toEqual(preview.details);

    const updated = await nodeFs.readFile(filePath, 'utf-8');
    expect(updated.startsWith('\uFEFF')).toBe(true);
    expect(updated).toContain('\r\n');
    expect(updated.replace(/\r\n/g, '')).not.toContain('\n');
    expect(updated).not.toContain('** Description');
    expect(updated).toContain('\r\n** Literal inside code block\r\n');

    const doc = parseOrgTasksDocument(updated, filePath);
    const parentTask = doc.tasks.find((entry) => entry.task.id === parentTaskId)!;
    const part1Task = doc.tasks.find((entry) => entry.task.id === childIds[0])!;
    const part2Task = doc.tasks.find((entry) => entry.task.id === childIds[1])!;
    const acceptanceTask = doc.tasks.find((entry) => entry.task.id === 'orig-id')!;
    const downstreamTask = doc.tasks.find((entry) => entry.task.id === 'downstream')!;

    expect(parentTask.task).toMatchObject({
      state: 'TODO',
      title: 'Complex Feature',
      dependencies: ['up-1'],
      description: '',
      criteria: '',
    });
    expect(part1Task.task).toMatchObject({
      parentId: parentTaskId,
      state: 'TODO',
      description: 'Core direct body prose',
      criteria: '- Core unit tests pass',
      dependencies: [],
    });
    expect(part2Task.task).toMatchObject({
      parentId: parentTaskId,
      state: 'TODO',
      description: 'Integration direct body prose',
      criteria: '- Wiring tests pass',
      dependencies: [childIds[0]],
    });
    expect(acceptanceTask.task).toMatchObject({
      parentId: parentTaskId,
      state: 'TODO',
      title: 'Complex Feature',
      description: 'Direct prose for overall verification',
      dependencies: childIds,
    });
    expect(acceptanceTask.task.evidence).toContain('[FAIL] 2026-12-03T00:05:00.000Z First pass attempt failed');
    expect(acceptanceTask.task.custom.map((section) => section.title)).toEqual([
      'Historical Evidence',
      'Notes',
    ]);
    expect(acceptanceTask.propertyDrawer?.properties).toContainEqual(
      expect.objectContaining({ key: 'OWNER', value: 'core-team' })
    );
    expect(downstreamTask.task.dependencies).toEqual(['orig-id']);

    // Graph evaluation has zero cycles/diagnostics and walks part-1 -> part-2 -> orig-id -> downstream.
    const initialGraph = evaluateOrgTaskExecution(doc);
    expect(initialGraph.diagnostics).toEqual([]);
    expect(initialGraph.cycleEdges).toEqual([]);
    expect(selectNextOrgTask(initialGraph)).toMatchObject({
      state: 'ready',
      orgId: childIds[0],
    });
    expect(evaluateOrgTasksReadiness(doc, initialGraph).ready).toBe(false);

    // Complete part-1, part-2, acceptance (orig-id), and downstream sequentially; verify readiness becomes true.
    for (const [id, body, evidenceText] of [
      [childIds[0], 'Part 1 passed', '- Core unit tests pass'],
      [childIds[1], 'Part 2 passed', '- Wiring tests pass'],
      ['orig-id', 'Overall acceptance passed', origCriteria],
      ['downstream', 'Integration passed', '- Integration succeeds'],
    ] as const) {
      await applyOrgTaskMutation(filePath, { type: 'start', taskId: `id:${id}` });
      await applyOrgTaskMutation(filePath, {
        type: 'evidence',
        taskId: `id:${id}`,
        result: 'pass',
        body,
      });
      await applyOrgTaskMutation(filePath, { type: 'done', taskId: `id:${id}` });
      expect(body && evidenceText).toBeTruthy();
    }

    const finalDoc = parseOrgTasksDocument(await nodeFs.readFile(filePath, 'utf-8'), filePath);
    const finalReadiness = evaluateOrgTasksReadiness(finalDoc);
    expect(finalReadiness.ready).toBe(true);
    expect(finalReadiness.total).toBe(5);
    expect(finalReadiness.verifiedDoneCount).toBe(5);
    expect(finalReadiness.parents).toEqual([
      expect.objectContaining({
        taskId: parentTaskId,
        delivered: true,
        closed: true,
      }),
    ]);
  });

  it('keeps ordinary child split on clean TODO leaves and shifts nested subtasks properly', async () => {
    const filePath = path.join(tempDir, 'split-ordinary-and-nested.org');
    const content = [
      leafHeader,
      '* TODO Upstream Root',
      ':PROPERTIES:',
      ':ID: up-root',
      ':END:',
      '** Acceptance Criteria',
      '- Root ready',
      '* TODO Clean TODO Leaf',
      ':PROPERTIES:',
      ':ID: clean-leaf',
      ':DEPENDS_ON: up-root',
      ':END:',
      'Summary prose only',
      '* TODO Outer Parent',
      ':PROPERTIES:',
      ':ID: outer-parent',
      ':DEPENDS_ON: up-root',
      ':END:',
      '** DOING Nested With History',
      ':PROPERTIES:',
      ':ID: nested-leaf',
      ':END:',
      '*** Acceptance Criteria',
      '- Nested overall',
      '*** Historical Evidence',
      'Old run context',
      '',
    ].join('\r\n');
    await nodeFs.writeFile(filePath, Buffer.from(content, 'utf-8'));

    const cleanPreview = planOrgTaskMutation(content, filePath, {
      type: 'split',
      taskId: 'id:clean-leaf',
      mode: 'children',
      parts: [
        { id: 'c1', title: 'Child A', criteria: '- Crit A' },
        { id: 'c2', title: 'Child B', criteria: '- Crit B' },
      ],
    });
    expect(cleanPreview.details.parentTaskId).toBeUndefined();
    expect(cleanPreview.details.acceptanceTaskId).toBeUndefined();

    await applyOrgTaskMutation(
      filePath,
      {
        type: 'split',
        taskId: 'id:clean-leaf',
        mode: 'children',
        parts: [
          { id: 'c1', title: 'Child A', criteria: '- Crit A' },
          { id: 'c2', title: 'Child B', criteria: '- Crit B' },
        ],
      },
      { previewHash: cleanPreview.previewHash }
    );

    const afterClean = await nodeFs.readFile(filePath, 'utf-8');
    const cleanDoc = parseOrgTasksDocument(afterClean, filePath);
    const cleanParent = cleanDoc.tasks.find((entry) => entry.task.id === 'clean-leaf')!;
    const cleanChildren = cleanDoc.tasks.filter((entry) => entry.task.parentId === 'clean-leaf');
    expect(cleanChildren).toHaveLength(2);
    expect(cleanParent.task.description).toBe('Summary prose only');

    // Now split nested-leaf under outer-parent (level 2 -> parent level 2, children + acceptance at level 3).
    const nestedPreview = planOrgTaskMutation(afterClean, filePath, {
      type: 'split',
      taskId: 'id:nested-leaf',
      mode: 'children',
      parts: [
        { id: 'n1', title: 'Sub One', criteria: '- Sub 1' },
        { id: 'n2', title: 'Sub Two', criteria: '- Sub 2', dependsOn: ['n1'] },
      ],
    });
    expect(nestedPreview.details.acceptanceTaskId).toBe('nested-leaf');
    await applyOrgTaskMutation(
      filePath,
      {
        type: 'split',
        taskId: 'id:nested-leaf',
        mode: 'children',
        parts: [
          { id: 'n1', title: 'Sub One', criteria: '- Sub 1' },
          { id: 'n2', title: 'Sub Two', criteria: '- Sub 2', dependsOn: ['n1'] },
        ],
      },
      { previewHash: nestedPreview.previewHash }
    );

    const finalDoc = parseOrgTasksDocument(await nodeFs.readFile(filePath, 'utf-8'), filePath);
    const newParentId = nestedPreview.details.parentTaskId as string;
    const nestedParent = finalDoc.tasks.find((entry) => entry.task.id === newParentId)!;
    const nestedAcceptance = finalDoc.tasks.find((entry) => entry.task.id === 'nested-leaf')!;
    expect(nestedParent.level).toBe(2);
    expect(nestedParent.task.parentId).toBe('outer-parent');
    expect(nestedAcceptance.level).toBe(3);
    expect(nestedAcceptance.task.parentId).toBe(newParentId);
    expect(nestedAcceptance.task.state).toBe('TODO');
    expect(evaluateOrgTaskExecution(finalDoc).diagnostics).toEqual([]);
  });

  it('rejects reversed/cyclic part dependencies, DONE targets, stale previews, and concurrent lock modifications without losing history', async () => {
    const filePath = path.join(tempDir, 'split-errors.org');
    const initial =
      '\uFEFF' +
      [
        leafHeader,
        '* DOING Split Target',
        ':PROPERTIES:',
        ':ID: target-1',
        ':END:',
        '** Acceptance Criteria',
        '- Must verify all',
        '** Evidence',
        '*** [FAIL] 2026-12-03T00:00:00.000Z Keep me safe',
        ':PROPERTIES:',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        '* TODO Downstream Task',
        ':PROPERTIES:',
        ':ID: down-1',
        ':DEPENDS_ON: target-1',
        ':END:',
        '',
      ].join('\r\n');
    const initialBytes = Buffer.from(initial, 'utf-8');
    await nodeFs.writeFile(filePath, initialBytes);

    // Reversed sequential dependency (part-1 -> part-2) rejected cleanly.
    expect(() =>
      planOrgTaskMutation(initial, filePath, {
        type: 'split',
        taskId: 'id:target-1',
        mode: 'children',
        parts: [
          { id: 'part-1', title: 'First', criteria: '- C1', dependsOn: ['part-2'] },
          { id: 'part-2', title: 'Second', criteria: '- C2' },
        ],
      })
    ).toThrow(OrgTaskEditError);
    expect(Buffer.compare(await nodeFs.readFile(filePath), initialBytes)).toBe(0);

    // Part depending on target-1 (acceptance leaf) introduces a cycle with acceptance leaf depending on parts.
    let cycleError: unknown;
    try {
      planOrgTaskMutation(initial, filePath, {
        type: 'split',
        taskId: 'id:target-1',
        mode: 'children',
        parts: [
          { id: 'part-1', title: 'First', criteria: '- C1', dependsOn: ['id:target-1'] },
          { id: 'part-2', title: 'Second', criteria: '- C2' },
        ],
      });
    } catch (error) {
      cycleError = error;
    }
    expect(cycleError).toBeInstanceOf(OrgTaskEditError);
    expect((cycleError as OrgTaskEditError).diagnostic.code).toBe('dependency_cycle');
    expect(Buffer.compare(await nodeFs.readFile(filePath), initialBytes)).toBe(0);

    // Missing preview rejects commit without writing; unexpected redirect on children mode fails preview cleanly.
    await expect(
      applyOrgTaskMutation(filePath, {
        type: 'split',
        taskId: 'id:target-1',
        mode: 'children',
        parts: [
          { id: 'part-1', title: 'First', criteria: '- C1' },
          { id: 'part-2', title: 'Second', criteria: '- C2' },
        ],
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'split_preview_required' } });
    expect(() =>
      planOrgTaskMutation(initial, filePath, {
        type: 'split',
        taskId: 'id:target-1',
        mode: 'children',
        parts: [
          { id: 'part-1', title: 'First', criteria: '- C1' },
          { id: 'part-2', title: 'Second', criteria: '- C2' },
        ],
        redirects: [{ taskId: 'id:down-1', partIds: ['part-1'] }],
      })
    ).toThrow(expect.objectContaining({ diagnostic: expect.objectContaining({ code: 'unexpected_split_redirect' }) }));
    expect(Buffer.compare(await nodeFs.readFile(filePath), initialBytes)).toBe(0);

    // Lock-held concurrent completion blocks pending split without losing history.
    const validMutation = {
      type: 'split' as const,
      taskId: 'id:target-1',
      mode: 'children' as const,
      parts: [
        { id: 'part-1', title: 'First', criteria: '- C1' },
        { id: 'part-2', title: 'Second', criteria: '- C2' },
      ],
    };
    const validPreview = planOrgTaskMutation(initial, filePath, validMutation);
    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const lock = await acquireFileLock({
      lockPath,
      errorFor: () => new Error('unexpected'),
    });
    const pendingSplit = applyOrgTaskMutation(filePath, validMutation, {
      previewHash: validPreview.previewHash,
      lockTimeoutMs: 5000,
    });
    const completedUnderLock = initial.replace('* DOING Split Target', '* DONE Split Target');
    try {
      await nodeFs.writeFile(filePath, Buffer.from(completedUnderLock, 'utf-8'));
    } finally {
      await releaseFileLock(lock, lockPath);
    }
    await expect(pendingSplit).rejects.toMatchObject({
      diagnostic: { code: 'preview_hash_mismatch' },
    });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(completedUnderLock);

    // Previewing split on a DONE task rejects with cannot_split_task without touching the file.
    expect(() =>
      planOrgTaskMutation(completedUnderLock, filePath, validMutation)
    ).toThrow(expect.objectContaining({ diagnostic: expect.objectContaining({ code: 'cannot_split_task' }) }));
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(completedUnderLock);
  });
});

describe('org-task-editor (unified commit graph refresh for structural writes)', () => {
  let tempDir: string;
  let sourcePath: string;
  let graphPath: string;

  beforeEach(() => {
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-commit-graph-')));
    sourcePath = path.join(tempDir, 'tasks.org');
    graphPath = path.join(tempDir, ORG_TASK_GRAPH_FILENAME);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const baseDoc = () => {
    const passSha = computeCriteriaSha256('Base passes');
    return [
      '#+TITLE: Tasks',
      '#+STARTUP: num',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* DONE Base',
      ':PROPERTIES:',
      ':ID: base-1',
      ':END:',
      '** Acceptance Criteria',
      'Base passes',
      '** Evidence',
      '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${passSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      '* TODO Container A',
      ':PROPERTIES:',
      ':ID: parent-a',
      ':END:',
      '** TODO First Leaf',
      ':PROPERTIES:',
      ':ID: leaf-1',
      ':DEPENDS_ON: base-1',
      ':END:',
      '** TODO Second Leaf',
      ':PROPERTIES:',
      ':ID: leaf-2',
      ':DEPENDS_ON: leaf-1',
      ':END:',
      '* TODO Container B',
      ':PROPERTIES:',
      ':ID: parent-b',
      ':END:',
      '** TODO Target Sibling',
      ':PROPERTIES:',
      ':ID: leaf-3',
      ':END:',
      '* TODO Extra Removable',
      ':PROPERTIES:',
      ':ID: extra-1',
      ':END:',
      '',
    ].join('\n');
  };

  it.each<{ label: string; mutation: OrgTaskMutation; needsPreviewHash?: boolean }>([
    {
      label: 'create',
      mutation: {
        type: 'create',
        id: '2.3',
        title: 'Added Leaf',
        description: 'Direct body.',
        criteria: 'Passes',
        dependsOn: ['id:leaf-2'],
      },
      needsPreviewHash: true,
    },
    {
      label: 'edit',
      mutation: {
        type: 'edit',
        taskId: 'id:leaf-1',
        title: 'First Leaf Edited',
        description: 'Updated prose.',
        criteria: 'Updated criteria',
      },
    },
    {
      label: 'move',
      mutation: {
        type: 'move',
        taskId: 'id:leaf-2',
        after: 'id:leaf-3',
      },
    },
    {
      label: 'reorder',
      mutation: {
        type: 'reorder',
        taskIds: ['id:base-1', 'id:parent-b', 'id:parent-a', 'id:extra-1'],
      },
    },
    {
      label: 'split',
      mutation: {
        type: 'split',
        taskId: 'id:leaf-3',
        mode: 'children',
        parts: [
          { id: 's-1', title: 'Sub A', criteria: 'C-A' },
          { id: 's-2', title: 'Sub B', criteria: 'C-B', dependsOn: ['s-1'] },
        ],
      },
      needsPreviewHash: true,
    },
    {
      label: 'remove',
      mutation: {
        type: 'remove',
        taskId: 'id:extra-1',
      },
    },
  ])('$label refreshes task-graph.json matching committed tasks.org while leaving preview non-writing', async ({ mutation, needsPreviewHash }) => {
    const initial = baseDoc();
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    const preview = planOrgTaskMutation(initial, sourcePath, mutation);
    expect(preview.changed).toBe(true);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(initial);
    await expect(nodeFs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const commitRes = await applyOrgTaskMutation(sourcePath, mutation, {
      changeDir: tempDir,
      ...(needsPreviewHash ? { previewHash: preview.previewHash } : {}),
    });
    expect(commitRes.applied).toBe(true);
    expect(commitRes.changed).toBe(true);

    const committedBytes = await nodeFs.readFile(sourcePath);
    const committedSha = computeOrgTaskSourceSha256(committedBytes);
    expect(commitRes.graph).toEqual({
      path: graphPath,
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
      status: 'refreshed',
      persisted: true,
    });

    const graphRaw = await nodeFs.readFile(graphPath, 'utf-8');
    const validated = validatePersistedOrgTaskGraph(graphRaw, {
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
    });
    expect(validated.valid).toBe(true);
    if (!validated.valid) throw new Error('expected valid graph');

    const expectedGraph = buildPersistedOrgTaskGraph(
      parseOrgTasksDocument(committedBytes.toString('utf-8'), sourcePath),
      { sourcePath: 'tasks.org', sourceSha256: committedSha }
    );
    expect(validated.graph).toEqual(expectedGraph);

    const cacheLoad = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'readonly' });
    expect(cacheLoad).toMatchObject({ missing: false, source: 'cache', persisted: true });
    expect(await nodeFs.readdir(tempDir)).toEqual([ORG_TASK_GRAPH_FILENAME, 'tasks.org']);
  });

  it('keeps both files untouched on no-op or rejection, and isolates stage/publish failure recovery', async () => {
    const initial = baseDoc();
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');
    await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: 'id:leaf-1',
      title: 'Seed Graph',
    });
    const stableBytes = await nodeFs.readFile(sourcePath);
    const stableGraph = await nodeFs.readFile(graphPath);

    // No-op does not rewrite source or graph.
    const noopRes = await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: 'id:leaf-1',
      title: 'Seed Graph',
    });
    expect(noopRes.applied).toBe(false);
    expect(noopRes.changed).toBe(false);
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableBytes)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), stableGraph)).toBe(0);

    // Rejected mutation (dependency conflict) leaves both files untouched.
    await expect(
      applyOrgTaskMutation(sourcePath, {
        type: 'edit',
        taskId: 'id:base-1',
        dependsOn: ['id:leaf-1'],
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'dependency_cycle' } });
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableBytes)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), stableGraph)).toBe(0);

    // Failure during stageGraph aborts commit cleanly without modifying source or leaving temp files.
    await expect(
      applyOrgTaskMutation(
        sourcePath,
        { type: 'edit', taskId: 'id:leaf-1', title: 'Should Not Land' },
        {
          commitHooks: {
            stageGraph: async () => {
              throw new Error('simulated stageGraph failure');
            },
          },
        }
      )
    ).rejects.toThrow('simulated stageGraph failure');
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableBytes)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), stableGraph)).toBe(0);
    expect((await nodeFs.readdir(tempDir)).sort()).toEqual([ORG_TASK_GRAPH_FILENAME, 'tasks.org']);

    // Failure during publishSource aborts commit cleanly without modifying either formal file or leaving .tmp files.
    await expect(
      applyOrgTaskMutation(
        sourcePath,
        { type: 'edit', taskId: 'id:leaf-1', title: 'Should Not Publish' },
        {
          commitHooks: {
            publishSource: async () => {
              throw new Error('simulated publishSource failure');
            },
          },
        }
      )
    ).rejects.toThrow('simulated publishSource failure');
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableBytes)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), stableGraph)).toBe(0);
    expect((await nodeFs.readdir(tempDir)).sort()).toEqual([ORG_TASK_GRAPH_FILENAME, 'tasks.org']);

    // Failure during publishGraph reports source committed + repair_needed, keeps committed source, and next read rebuilds cleanly.
    const committedWithRepair = await applyOrgTaskMutation(
      sourcePath,
      { type: 'edit', taskId: 'id:leaf-1', title: 'Committed Despite Graph Failure' },
      {
        commitHooks: {
          publishGraph: async () => {
            throw new Error('simulated publishGraph failure');
          },
        },
      }
    );
    expect(committedWithRepair.applied).toBe(true);
    expect(committedWithRepair.changed).toBe(true);
    const committedSha = computeOrgTaskSourceSha256(await nodeFs.readFile(sourcePath));
    expect(committedWithRepair.graph).toEqual({
      path: graphPath,
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
      status: 'repair_needed',
      persisted: false,
      warning: {
        code: 'graph_repair_needed',
        message: expect.stringContaining('Do not replay this task mutation'),
      },
    });
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toContain('Committed Despite Graph Failure');
    expect((await nodeFs.readdir(tempDir)).sort()).toEqual([ORG_TASK_GRAPH_FILENAME, 'tasks.org']);

    // Old graph is rejected (never reused), and refresh rebuilds the matching graph from source without replaying mutation.
    const readonlyAfterCrash = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'readonly' });
    expect(readonlyAfterCrash).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'source_hash_mismatch',
      persisted: false,
    });
    const repaired = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'refresh' });
    expect(repaired).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'source_hash_mismatch',
      persisted: true,
      sourceSha256: committedSha,
    });
  });
});

describe('persisted task-graph.json refresh for status and evidence mutations', () => {
  let tempDir: string;
  let sourcePath: string;
  let graphPath: string;

  beforeEach(() => {
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-org-status-graph-')));
    sourcePath = path.join(tempDir, 'tasks.org');
    graphPath = path.join(tempDir, ORG_TASK_GRAPH_FILENAME);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const makePassBlock = (headingPrefix: string, criteriaText: string, recordedAt = '2026-12-03T00:00:00.000Z') => {
    const sha = computeCriteriaSha256(criteriaText);
    const stars = '*'.repeat(headingPrefix.length + 1);
    return [
      `${headingPrefix} Evidence`,
      `${stars} [PASS] ${recordedAt} Verified`,
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha}`,
      `:RECORDED_AT: ${recordedAt}`,
      ':END:',
      'Initial pass body',
    ];
  };

  const buildStatusFixture = (options: { includeActiveLeaf?: boolean } = {}) => {
    const activeState = options.includeActiveLeaf ? 'DOING' : 'TODO';
    return [
      '#+TITLE: Tasks',
      '#+STARTUP: num',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Parent Alpha',
      ':PROPERTIES:',
      ':ID: parent-a',
      ':END:',
      '** TODO Ready Leaf A1',
      ':PROPERTIES:',
      ':ID: leaf-a1',
      ':END:',
      '*** Acceptance Criteria',
      'A1 passes',
      `** ${activeState} Leaf A2`,
      ':PROPERTIES:',
      ':ID: leaf-a2',
      ':END:',
      '*** Acceptance Criteria',
      'A2 passes',
      '',
      '* TODO Parent Beta',
      ':PROPERTIES:',
      ':ID: parent-b',
      ':END:',
      '** DOING Leaf B1',
      ':PROPERTIES:',
      ':ID: leaf-b1',
      ':END:',
      '*** Acceptance Criteria',
      'B1 passes',
      ...makePassBlock('***', 'B1 passes'),
      '* TODO Downstream Beta',
      ':PROPERTIES:',
      ':ID: down-b',
      ':DEPENDS_ON: parent-b',
      ':END:',
      '*** Acceptance Criteria',
      'Downstream B passes',
      '',
      '* TODO Parent Gamma',
      ':PROPERTIES:',
      ':ID: parent-c',
      ':END:',
      '** DONE Leaf C1',
      ':PROPERTIES:',
      ':ID: leaf-c1',
      ':END:',
      '*** Acceptance Criteria',
      'C1 passes',
      ...makePassBlock('***', 'C1 passes'),
      '* TODO Downstream Gamma',
      ':PROPERTIES:',
      ':ID: down-c',
      ':DEPENDS_ON: parent-c',
      ':END:',
      '*** Acceptance Criteria',
      'Downstream C passes',
      '',
      '* TODO Parent Delta',
      ':PROPERTIES:',
      ':ID: parent-d',
      ':END:',
      '** TODO Leaf D1',
      ':PROPERTIES:',
      ':ID: leaf-d1',
      ':END:',
      '*** Acceptance Criteria',
      'D1 passes',
      '* TODO Downstream Delta',
      ':PROPERTIES:',
      ':ID: down-d',
      ':DEPENDS_ON: parent-d',
      ':END:',
      '*** Acceptance Criteria',
      'Downstream D passes',
      '',
    ].join('\n');
  };

  it.each<{
    label: string;
    includeActiveLeaf?: boolean;
    mutation: OrgTaskMutation;
    assertGraph: (
      graph: ReturnType<typeof buildPersistedOrgTaskGraph>,
      committedText: string,
      graphRaw: string,
      publishGraphCalls: number
    ) => void;
  }>([
    {
      label: 'start',
      mutation: { type: 'start', taskId: 'id:leaf-a1' },
      assertGraph: (graph) => {
        const a1 = graph.nodes.find((n) => n.taskId === 'leaf-a1');
        expect(a1?.state).toBe('DOING');
        expect(graph.nodes.find((n) => n.taskId === 'parent-a')?.delivery.delivered).toBe(false);
      },
    },
    {
      label: 'start-next',
      includeActiveLeaf: false,
      mutation: { type: 'start-next' },
      assertGraph: (graph) => {
        const a1 = graph.nodes.find((n) => n.taskId === 'leaf-a1');
        expect(a1?.state).toBe('DOING');
      },
    },
    {
      label: 'evidence (heading unchanged)',
      includeActiveLeaf: true,
      mutation: {
        type: 'evidence',
        taskId: 'id:leaf-a2',
        result: 'pass',
        body: 'PROSE_SECRET_MUST_NOT_LEAK: all integration assertions green',
        summary: 'All integration assertions green',
        recordedAt: '2026-12-03T01:00:00.000Z',
      },
      assertGraph: (graph, committedText, graphRaw) => {
        expect(committedText).toContain('** DOING Leaf A2\n');
        const a2 = graph.nodes.find((n) => n.taskId === 'leaf-a2');
        expect(a2?.state).toBe('DOING');
        expect(a2?.delivery.evidence).toMatchObject({
          status: 'verified_pass',
          validPass: true,
          recordCount: 1,
          latestResult: 'pass',
          latestMatchingResult: 'pass',
        });
        expect(graphRaw).not.toContain('PROSE_SECRET_MUST_NOT_LEAK');
      },
    },
    {
      label: 'done',
      includeActiveLeaf: true,
      mutation: { type: 'done', taskId: 'id:leaf-b1' },
      assertGraph: (graph) => {
        expect(graph.nodes.find((n) => n.taskId === 'leaf-b1')?.delivery.delivered).toBe(true);
        expect(graph.nodes.find((n) => n.taskId === 'parent-b')?.delivery.delivered).toBe(true);
        expect(graph.nodes.find((n) => n.taskId === 'down-b')?.entry.ready).toBe(true);
      },
    },
    {
      label: 'reopen',
      includeActiveLeaf: true,
      mutation: {
        type: 'reopen',
        taskId: 'id:leaf-c1',
        reason: 'REOPEN_PROSE_ONLY_BUG_DETAIL',
        recordedAt: '2026-12-03T02:00:00.000Z',
      },
      assertGraph: (graph, committedText, graphRaw) => {
        expect(committedText).toContain('* TODO Downstream Gamma\n');
        expect(graph.nodes.find((n) => n.taskId === 'leaf-c1')).toMatchObject({
          state: 'TODO',
          delivery: {
            delivered: false,
            evidence: {
              status: 'latest_not_pass',
              validPass: false,
              recordCount: 2,
              latestResult: 'reopened',
              latestMatchingResult: 'reopened',
            },
          },
        });
        expect(graph.nodes.find((n) => n.taskId === 'parent-c')?.delivery.delivered).toBe(false);
        const downC = graph.nodes.find((n) => n.taskId === 'down-c');
        expect(downC?.entry.ready).toBe(false);
        expect(downC?.entry.blockedBy.some((b) => b.dependencyId === 'parent-c')).toBe(true);
        expect(graphRaw).not.toContain('REOPEN_PROSE_ONLY_BUG_DETAIL');
      },
    },
    {
      label: 'reopen --continue',
      includeActiveLeaf: true,
      mutation: {
        type: 'reopen',
        taskId: 'id:leaf-c1',
        continue: true,
        reason: 'REOPEN_CONTINUE_PROSE',
        recordedAt: '2026-12-03T02:30:00.000Z',
      },
      assertGraph: (graph, committedText, graphRaw, publishGraphCalls) => {
        expect(publishGraphCalls).toBe(1);
        expect(committedText).toContain('* TODO Downstream Gamma\n');
        expect(committedText).toContain('** DOING Leaf C1\n');
        expect(graph.nodes.find((n) => n.taskId === 'leaf-c1')).toMatchObject({
          state: 'DOING',
          delivery: {
            delivered: false,
            evidence: {
              status: 'latest_not_pass',
              validPass: false,
              recordCount: 2,
              latestResult: 'reopened',
            },
          },
        });
        expect(graph.nodes.find((n) => n.taskId === 'parent-c')?.delivery.delivered).toBe(false);
        expect(graph.nodes.find((n) => n.taskId === 'down-c')?.entry.ready).toBe(false);
        expect(graphRaw).not.toContain('REOPEN_CONTINUE_PROSE');
      },
    },
    {
      label: 'cancel',
      includeActiveLeaf: true,
      mutation: {
        type: 'cancel',
        taskId: 'id:leaf-d1',
        reason: 'CANCEL_PROSE_SECRET_REASON',
        recordedAt: '2026-12-03T03:00:00.000Z',
      },
      assertGraph: (graph, committedText, graphRaw) => {
        expect(committedText).toContain('* TODO Downstream Delta\n');
        expect(graph.nodes.find((n) => n.taskId === 'leaf-d1')).toMatchObject({
          state: 'CANCELLED',
          delivery: {
            delivered: false,
            closed: true,
            cancelled: true,
          },
        });
        expect(graph.nodes.find((n) => n.taskId === 'parent-d')?.delivery).toMatchObject({
          delivered: false,
          closed: true,
          cancelled: false,
        });
        const downD = graph.nodes.find((n) => n.taskId === 'down-d');
        // Cancelling the last open leaf closes parent-d and releases the downstream dependent.
        expect(downD?.entry.ready).toBe(true);
        expect(downD?.entry.blockedBy.some((b) => b.dependencyId === 'parent-d')).toBe(false);
        expect(graphRaw).not.toContain('CANCEL_PROSE_SECRET_REASON');
      },
    },
  ])('$label refreshes task-graph.json matching committed tasks.org while leaving preview non-writing', async ({
    includeActiveLeaf,
    mutation,
    assertGraph,
  }) => {
    const initial = buildStatusFixture({ includeActiveLeaf });
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    const preview = planOrgTaskMutation(initial, sourcePath, mutation);
    expect(preview.changed).toBe(true);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(initial);
    await expect(nodeFs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });

    let publishGraphCalls = 0;
    const commitRes = await applyOrgTaskMutation(sourcePath, mutation, {
      changeDir: tempDir,
      commitHooks: {
        publishGraph: async (staged) => {
          publishGraphCalls += 1;
          await staged.publish();
        },
      },
    });
    expect(commitRes.applied).toBe(true);
    expect(commitRes.changed).toBe(true);
    expect(publishGraphCalls).toBe(1);

    const committedBytes = await nodeFs.readFile(sourcePath);
    const committedText = committedBytes.toString('utf-8');
    const committedSha = computeOrgTaskSourceSha256(committedBytes);
    expect(commitRes.graph).toEqual({
      path: graphPath,
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
      status: 'refreshed',
      persisted: true,
    });

    const graphRaw = await nodeFs.readFile(graphPath, 'utf-8');
    const validated = validatePersistedOrgTaskGraph(graphRaw, {
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
    });
    expect(validated.valid).toBe(true);
    if (!validated.valid) throw new Error('expected valid graph');

    const expectedGraph = buildPersistedOrgTaskGraph(
      parseOrgTasksDocument(committedText, sourcePath),
      { sourcePath: 'tasks.org', sourceSha256: committedSha }
    );
    expect(validated.graph).toEqual(expectedGraph);
    assertGraph(validated.graph, committedText, graphRaw, publishGraphCalls);

    const cacheLoad = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'readonly' });
    expect(cacheLoad).toMatchObject({ missing: false, source: 'cache', persisted: true });
    expect((await nodeFs.readdir(tempDir)).sort()).toEqual([ORG_TASK_GRAPH_FILENAME, 'tasks.org']);
  });

  it('tracks evidence append -> done -> reopen -> fresh pass recovery -> reopen --continue -> cancel in persisted graph', async () => {
    const initial = [
      '#+TITLE: Lifecycle Tasks',
      '#+STARTUP: num',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: p1',
      ':END:',
      '** TODO Work Leaf',
      ':PROPERTIES:',
      ':ID: a1',
      ':END:',
      '*** Acceptance Criteria',
      '- Ship feature cleanly',
      '* TODO Downstream Leaf',
      ':PROPERTIES:',
      ':ID: b1',
      ':DEPENDS_ON: p1',
      ':END:',
      '*** Acceptance Criteria',
      '- Consume p1 delivery',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    const readValidatedGraph = async () => {
      const bytes = await nodeFs.readFile(sourcePath);
      const sha = computeOrgTaskSourceSha256(bytes);
      const validated = validatePersistedOrgTaskGraph(await nodeFs.readFile(graphPath, 'utf-8'), {
        sourcePath: 'tasks.org',
        sourceSha256: sha,
      });
      if (!validated.valid) throw new Error(`Invalid persisted graph: ${validated.message}`);
      return { sha, graph: validated.graph };
    };

    const started = await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:a1' });
    expect(started.graph?.status).toBe('refreshed');
    const afterStart = await readValidatedGraph();
    expect(afterStart.graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');
    expect(afterStart.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(false);

    // Append failing evidence -> heading stays DOING, hash & evidence summary update.
    await applyOrgTaskMutation(sourcePath, {
      type: 'evidence',
      taskId: 'id:a1',
      result: 'fail',
      body: 'First verification failed',
      recordedAt: '2026-12-03T04:00:00.000Z',
    });
    const afterFailEv = await readValidatedGraph();
    expect(afterFailEv.sha).not.toBe(afterStart.sha);
    expect(afterFailEv.graph.nodes.find((n) => n.taskId === 'a1')).toMatchObject({
      state: 'DOING',
      delivery: {
        evidence: {
          status: 'latest_not_pass',
          validPass: false,
          recordCount: 1,
          latestResult: 'fail',
        },
      },
    });

    // Append passing evidence -> heading stays DOING, validPass becomes true.
    await applyOrgTaskMutation(sourcePath, {
      type: 'evidence',
      taskId: 'id:a1',
      result: 'pass',
      body: 'Second verification passed',
      recordedAt: '2026-12-03T04:05:00.000Z',
    });
    const afterPassEv = await readValidatedGraph();
    expect(afterPassEv.sha).not.toBe(afterFailEv.sha);
    expect(afterPassEv.graph.nodes.find((n) => n.taskId === 'a1')).toMatchObject({
      state: 'DOING',
      delivery: {
        evidence: {
          status: 'verified_pass',
          validPass: true,
          recordCount: 2,
          latestResult: 'pass',
        },
      },
    });

    // Done delivers parent p1 and unblocks downstream b1.
    await applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:a1' });
    const afterDone = await readValidatedGraph();
    expect(afterDone.graph.nodes.find((n) => n.taskId === 'p1')?.delivery.delivered).toBe(true);
    expect(afterDone.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(true);

    // Reopen revokes p1 delivery and blocks b1 without altering b1 heading.
    await applyOrgTaskMutation(sourcePath, {
      type: 'reopen',
      taskId: 'id:a1',
      reason: 'Found regression',
      recordedAt: '2026-12-03T04:10:00.000Z',
    });
    const afterReopen = await readValidatedGraph();
    expect(afterReopen.graph.nodes.find((n) => n.taskId === 'p1')?.delivery.delivered).toBe(false);
    expect(afterReopen.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(false);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toContain('* TODO Downstream Leaf\n');

    // Recover by re-starting, recording fresh pass evidence, and marking done.
    await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:a1' });
    await applyOrgTaskMutation(sourcePath, {
      type: 'evidence',
      taskId: 'id:a1',
      result: 'pass',
      body: 'Regression fixed',
      recordedAt: '2026-12-03T04:15:00.000Z',
    });
    await applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:a1' });
    const afterRecover = await readValidatedGraph();
    expect(afterRecover.graph.nodes.find((n) => n.taskId === 'p1')?.delivery.delivered).toBe(true);
    expect(afterRecover.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(true);

    // Atomic reopen --continue publishes once and blocks downstream again.
    let reopenPublishCount = 0;
    await applyOrgTaskMutation(
      sourcePath,
      {
        type: 'reopen',
        taskId: 'id:a1',
        continue: true,
        reason: 'Atomic second rework',
        recordedAt: '2026-12-03T04:20:00.000Z',
      },
      {
        commitHooks: {
          publishGraph: async (staged) => {
            reopenPublishCount += 1;
            await staged.publish();
          },
        },
      }
    );
    expect(reopenPublishCount).toBe(1);
    const afterContinue = await readValidatedGraph();
    expect(afterContinue.graph.nodes.find((n) => n.taskId === 'a1')).toMatchObject({
      state: 'DOING',
      delivery: {
        evidence: { latestResult: 'reopened', validPass: false },
      },
    });
    expect(afterContinue.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(false);

    // Cancel closes parent p1 without delivery, which releases b1 without writing evidence.
    await applyOrgTaskMutation(sourcePath, {
      type: 'cancel',
      taskId: 'id:a1',
      reason: 'Superseded by another plan',
      recordedAt: '2026-12-03T04:25:00.000Z',
    });
    const afterCancel = await readValidatedGraph();
    expect(afterCancel.graph.nodes.find((n) => n.taskId === 'a1')?.delivery).toMatchObject({
      closed: true,
      delivered: false,
      cancelled: true,
    });
    expect(afterCancel.graph.nodes.find((n) => n.taskId === 'p1')?.delivery).toMatchObject({
      closed: true,
      delivered: false,
    });
    expect(afterCancel.graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(true);
  });

  it('keeps source and graph untouched on no-op/rejected status writes and handles two-file commit failure recovery without replay', async () => {
    await nodeFs.writeFile(sourcePath, buildStatusFixture({ includeActiveLeaf: true }), 'utf-8');
    await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:leaf-a1' });

    const stableSource = await nodeFs.readFile(sourcePath);
    const stableGraph = await nodeFs.readFile(graphPath);

    // Idempotent no-ops: start on DOING, start-next when active, done on already-delivered DONE.
    for (const noopMutation of [
      { type: 'start', taskId: 'id:leaf-a1' } as const,
      { type: 'start-next' } as const,
      { type: 'done', taskId: 'id:leaf-c1' } as const,
    ]) {
      const res = await applyOrgTaskMutation(sourcePath, noopMutation);
      expect(res.applied).toBe(false);
      expect(res.changed).toBe(false);
      expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableSource)).toBe(0);
      expect(Buffer.compare(await nodeFs.readFile(graphPath), stableGraph)).toBe(0);
    }

    // Rejections leave both files unchanged.
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'done', taskId: 'id:leaf-a2' })
    ).rejects.toMatchObject({ diagnostic: { code: 'missing_evidence' } });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'cancel', taskId: 'id:leaf-d1', reason: '   ' })
    ).rejects.toMatchObject({ diagnostic: { code: 'missing_cancellation_reason' } });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'reopen', taskId: 'id:leaf-d1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_done' } });
    await expect(
      applyOrgTaskMutation(sourcePath, {
        type: 'evidence',
        taskId: 'id:parent-a',
        result: 'pass',
        body: 'Parent cannot hold evidence',
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'parent_task_no_evidence' } });
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableSource)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), stableGraph)).toBe(0);

    // stageGraph / publishSource failure leaves both files unchanged and cleans up temp files.
    await expect(
      applyOrgTaskMutation(
        sourcePath,
        {
          type: 'evidence',
          taskId: 'id:leaf-a2',
          result: 'pass',
          body: 'Aborted before source commit',
        },
        {
          commitHooks: {
            stageGraph: async () => {
              throw new Error('injected stageGraph error');
            },
          },
        }
      )
    ).rejects.toThrow('injected stageGraph error');
    await expect(
      applyOrgTaskMutation(
        sourcePath,
        {
          type: 'cancel',
          taskId: 'id:leaf-d1',
          reason: 'Aborted during publishSource',
        },
        {
          commitHooks: {
            publishSource: async () => {
              throw new Error('injected publishSource error');
            },
          },
        }
      )
    ).rejects.toThrow('injected publishSource error');
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableSource)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), stableGraph)).toBe(0);
    expect((await nodeFs.readdir(tempDir)).sort()).toEqual([ORG_TASK_GRAPH_FILENAME, 'tasks.org']);

    // publishGraph failure after committed reopen --continue returns applied:true + repair_needed without replaying.
    const repairNeeded = await applyOrgTaskMutation(
      sourcePath,
      {
        type: 'reopen',
        taskId: 'id:leaf-c1',
        continue: true,
        reason: 'Reopen committed before graph publish failure',
        recordedAt: '2026-12-03T05:00:00.000Z',
      },
      {
        commitHooks: {
          publishGraph: async () => {
            throw new Error('injected publishGraph error');
          },
        },
      }
    );
    expect(repairNeeded.applied).toBe(true);
    expect(repairNeeded.changed).toBe(true);
    const committedBytes = await nodeFs.readFile(sourcePath);
    const committedSha = computeOrgTaskSourceSha256(committedBytes);
    expect(repairNeeded.graph).toEqual({
      path: graphPath,
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
      status: 'repair_needed',
      persisted: false,
      warning: {
        code: 'graph_repair_needed',
        message: expect.stringContaining('Do not replay this task mutation'),
      },
    });
    const committedText = committedBytes.toString('utf-8');
    expect(committedText).toContain('** DOING Leaf C1\n');
    expect(committedText.match(/\*\*\*\* \[REOPENED\]/g)).toHaveLength(1);
    expect((await nodeFs.readdir(tempDir)).sort()).toEqual([ORG_TASK_GRAPH_FILENAME, 'tasks.org']);

    // Next refresh rebuilds matching graph cleanly without duplicating the reopened record.
    const rebuilt = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'refresh' });
    expect(rebuilt).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'source_hash_mismatch',
      persisted: true,
      sourceSha256: committedSha,
    });
    expect(rebuilt.graph.nodes.find((n) => n.taskId === 'leaf-c1')).toMatchObject({
      state: 'DOING',
      delivery: {
        evidence: {
          recordCount: 2,
          latestResult: 'reopened',
          validPass: false,
        },
      },
    });
  });
});

describe('org-task-editor (leaf-v1 dispatch claim of preflight-approved subsets)', () => {
  let tempDir: string;
  let sourcePath: string;
  let graphPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-claim-'));
    sourcePath = path.join(tempDir, 'tasks.org');
    graphPath = path.join(tempDir, ORG_TASK_GRAPH_FILENAME);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const CLAIM_FIXTURE = [
    '#+TITLE: Claim',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
    '* TODO Scope',
    ':PROPERTIES:',
    ':ID: scope',
    ':END:',
    '** TODO First leaf',
    ':PROPERTIES:',
    ':ID: leaf-a1',
    ':END:',
    '*** Acceptance Criteria',
    '- First leaf passes',
    '** TODO Second leaf',
    ':PROPERTIES:',
    ':ID: leaf-a2',
    ':END:',
    '*** Acceptance Criteria',
    '- Second leaf passes',
    '** DONE Finished leaf',
    ':PROPERTIES:',
    ':ID: leaf-done',
    ':END:',
    '*** Acceptance Criteria',
    '- Finished earlier',
    '* TODO Unselected leaf',
    ':PROPERTIES:',
    ':ID: leaf-out',
    ':END:',
    '*** Acceptance Criteria',
    '- Never selected',
    '* TODO Downstream',
    ':PROPERTIES:',
    ':ID: downstream',
    ':DEPENDS_ON: scope',
    ':END:',
    '*** Acceptance Criteria',
    '- Runs after scope delivery',
    '',
  ].join('\n');

  const claim = (taskIds: string[], sourceSha256: string, acceptedTaskIds = taskIds) => ({
    type: 'claim' as const,
    taskIds,
    preflight: { acceptedTaskIds, sourceSha256 },
  });

  const seedFixture = async () => {
    await nodeFs.writeFile(sourcePath, CLAIM_FIXTURE, 'utf-8');
    const seeded = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'refresh' });
    expect(seeded.persisted).toBe(true);
    return computeSnapshotHash(CLAIM_FIXTURE);
  };

  const expectRejectedWithoutWrites = async (
    mutation: ReturnType<typeof claim>,
    expectedCode: string
  ) => {
    const beforeSource = await nodeFs.readFile(sourcePath);
    const beforeGraph = await nodeFs.readFile(graphPath);
    let previewError: unknown;
    try {
      planOrgTaskMutation(CLAIM_FIXTURE, sourcePath, mutation);
    } catch (error) {
      previewError = error;
    }
    expect(previewError).toBeInstanceOf(OrgTaskEditError);
    expect((previewError as OrgTaskEditError).diagnostic.code).toBe(expectedCode);
    await expect(applyOrgTaskMutation(sourcePath, mutation)).rejects.toMatchObject({
      diagnostic: { code: expectedCode },
    });
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), beforeSource)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), beforeGraph)).toBe(0);
  };

  it('claims only the approved subset, leaves every other ready leaf TODO, and refreshes the matching graph', async () => {
    const snapshotHash = await seedFixture();

    const preview = planOrgTaskMutation(CLAIM_FIXTURE, sourcePath, claim(['leaf-a1'], snapshotHash));
    expect(preview.changed).toBe(true);
    expect((preview.details.claimed as Array<Record<string, unknown>>)[0].guidance).toBeUndefined();

    const result = await applyOrgTaskMutation(sourcePath, claim(['leaf-a1'], snapshotHash));
    expect(result.applied).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.summary).toBe('Claimed 1 Org task');
    expect(result.details.claimed).toEqual([
      {
        taskId: 'leaf-a1',
        orgId: 'leaf-a1',
        position: '1.1',
        title: 'First leaf',
        state: 'DOING',
        guidance: { code: 'review_task_granularity', message: expect.any(String) },
      },
    ]);
    expect(result.details.alreadyClaimed).toEqual([]);
    expect(result.graph).toMatchObject({ status: 'refreshed', persisted: true });

    const committed = await nodeFs.readFile(sourcePath, 'utf-8');
    expect(committed).toContain('** DOING First leaf\n');
    expect(committed).toContain('** TODO Second leaf\n');
    expect(committed).toContain('** DONE Finished leaf\n');
    expect(committed).toContain('* TODO Unselected leaf\n');
    expect(committed).toContain('* TODO Downstream\n');
    expect(committed).toContain('* DOING Scope\n');

    const committedSha = computeOrgTaskSourceSha256(await nodeFs.readFile(sourcePath));
    expect(result.graph?.sourceSha256).toBe(committedSha);
    const validated = validatePersistedOrgTaskGraph(await nodeFs.readFile(graphPath, 'utf-8'), {
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
    });
    expect(validated.valid).toBe(true);
    if (!validated.valid) throw new Error(validated.message);
    expect(
      validated.graph.nodes.filter((node) => node.state === 'DOING').map((node) => node.taskId)
    ).toEqual(['scope', 'leaf-a1']);
  });

  it('reports a repeated claim as already claimed and never rewrites the source or graph', async () => {
    const preClaimHash = await seedFixture();
    const first = await applyOrgTaskMutation(sourcePath, claim(['leaf-a1'], preClaimHash));
    expect(first.applied).toBe(true);
    const claimedSource = await nodeFs.readFile(sourcePath);
    const claimedGraph = await nodeFs.readFile(graphPath);

    // The literal repeat still carries the pre-claim snapshot; the candidate is already DOING.
    const repeated = await applyOrgTaskMutation(sourcePath, claim(['leaf-a1'], preClaimHash));
    expect(repeated.applied).toBe(false);
    expect(repeated.changed).toBe(false);
    expect(repeated.summary).toBe('Already claimed 1 Org task');
    expect(repeated.details.claimed).toEqual([]);
    expect(repeated.details.alreadyClaimed).toEqual([
      { taskId: 'leaf-a1', orgId: 'leaf-a1', position: '1.1', title: 'First leaf', state: 'DOING' },
    ]);
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), claimedSource)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), claimedGraph)).toBe(0);

    // A re-preflight of the committed source hashes the claim itself; it stays a no-op.
    const refreshed = await applyOrgTaskMutation(
      sourcePath,
      claim(['leaf-a1'], computeSnapshotHash(claimedSource.toString('utf-8')))
    );
    expect(refreshed.applied).toBe(false);
    expect(refreshed.changed).toBe(false);
    expect(refreshed.details.alreadyClaimed).toHaveLength(1);
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), claimedSource)).toBe(0);
  });

  it('rejects unapproved, parent, closed, blocked, missing, malformed and stale-snapshot batches without writing', async () => {
    const snapshotHash = await seedFixture();
    const staleHash = '0'.repeat(64);

    await expectRejectedWithoutWrites(
      claim(['leaf-a1', 'leaf-a2'], snapshotHash, ['leaf-a1']),
      'claim_task_not_approved'
    );
    await expectRejectedWithoutWrites(claim(['scope'], snapshotHash), 'claim_parent_task');
    await expectRejectedWithoutWrites(claim(['leaf-done'], snapshotHash), 'claim_state_conflict');
    await expectRejectedWithoutWrites(claim(['downstream'], snapshotHash), 'unsatisfied_dependency');
    await expectRejectedWithoutWrites(claim(['missing'], snapshotHash), 'claim_task_not_found');
    await expectRejectedWithoutWrites(claim(['leaf-a1'], staleHash), 'claim_snapshot_mismatch');
    await expectRejectedWithoutWrites(claim([], snapshotHash), 'invalid_claim_request');
    await expectRejectedWithoutWrites(
      claim(['leaf-a1', 'leaf-a1'], snapshotHash),
      'invalid_claim_request'
    );

    // One rejected batch reports every reason instead of only the first one.
    let batchError: unknown;
    try {
      planOrgTaskMutation(CLAIM_FIXTURE, sourcePath, claim(['leaf-done', 'downstream', 'scope'], snapshotHash));
    } catch (error) {
      batchError = error;
    }
    expect(batchError).toBeInstanceOf(OrgTaskEditError);
    const message = (batchError as OrgTaskEditError).message;
    expect(message).toContain("task 'leaf-done' is already DONE");
    expect(message).toContain("task 'downstream' has unfinished prerequisites: scope");
    expect(message).toContain("task 'scope' is a parent task");
    expect((batchError as OrgTaskEditError).message.split('\n')).toHaveLength(4);

    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(CLAIM_FIXTURE);
  });

  it('rejects a batch whose candidates changed inside the write lock and leaves both files byte-identical', async () => {
    const preflightHash = await seedFixture();
    const preClaimGraph = await nodeFs.readFile(graphPath);
    const lockPath = path.join(tempDir, '.tasks.org.lock');

    // A concurrent writer starts one candidate while this claim waits for the lock.
    const lock = await acquireFileLock({ lockPath, errorFor: () => new Error('unexpected') });
    const waitingClaim = applyOrgTaskMutation(
      sourcePath,
      claim(['leaf-a1', 'leaf-a2'], preflightHash),
      { lockTimeoutMs: 5000 }
    );
    const startedElsewhere = CLAIM_FIXTURE.replace('** TODO First leaf', '** DOING First leaf');
    try {
      await nodeFs.writeFile(sourcePath, startedElsewhere, 'utf-8');
    } finally {
      await releaseFileLock(lock, lockPath);
    }
    await expect(waitingClaim).rejects.toMatchObject({
      diagnostic: { code: 'claim_snapshot_mismatch' },
    });
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(startedElsewhere);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), preClaimGraph)).toBe(0);

    // A candidate closed inside the lock is rejected as a state conflict, not replayed.
    const refreshedHash = computeSnapshotHash(startedElsewhere);
    const lockAgain = await acquireFileLock({ lockPath, errorFor: () => new Error('unexpected') });
    const waitingClosedClaim = applyOrgTaskMutation(
      sourcePath,
      claim(['leaf-a1', 'leaf-a2'], refreshedHash),
      { lockTimeoutMs: 5000 }
    );
    const closedElsewhere = startedElsewhere.replace('** TODO Second leaf', '** DONE Second leaf');
    try {
      await nodeFs.writeFile(sourcePath, closedElsewhere, 'utf-8');
    } finally {
      await releaseFileLock(lockAgain, lockPath);
    }
    await expect(waitingClosedClaim).rejects.toMatchObject({
      diagnostic: { code: 'claim_state_conflict' },
    });
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(closedElsewhere);
    expect(Buffer.compare(await nodeFs.readFile(graphPath), preClaimGraph)).toBe(0);
  });

  it('commits source and graph together and reports repair_needed without replaying when the graph publish fails', async () => {
    const snapshotHash = await seedFixture();

    const failure = await applyOrgTaskMutation(sourcePath, claim(['leaf-a1', 'leaf-a2'], snapshotHash), {
      changeDir: tempDir,
      commitHooks: {
        publishGraph: async () => {
          throw new Error('injected publishGraph failure');
        },
      },
    });
    expect(failure.applied).toBe(true);
    expect(failure.changed).toBe(true);
    expect(failure.graph).toMatchObject({ status: 'repair_needed', persisted: false });

    const committed = await nodeFs.readFile(sourcePath);
    expect(committed.toString('utf-8')).toContain('** DOING First leaf\n');
    expect(committed.toString('utf-8')).toContain('** DOING Second leaf\n');
    const committedSha = computeOrgTaskSourceSha256(committed);
    expect(failure.graph?.sourceSha256).toBe(committedSha);

    const rebuilt = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'readonly' });
    expect(rebuilt).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'source_hash_mismatch',
      sourceSha256: committedSha,
      persisted: false,
    });
    if (rebuilt.missing) throw new Error('unreachable');
    expect(
      rebuilt.graph.nodes.filter((node) => node.state === 'DOING').map((node) => node.taskId).sort()
    ).toEqual(['leaf-a1', 'leaf-a2', 'scope']);

    // Replaying the committed batch is an idempotent no-op, not a second write.
    const noop = await applyOrgTaskMutation(sourcePath, claim(['leaf-a1', 'leaf-a2'], snapshotHash));
    expect(noop.applied).toBe(false);
    expect(noop.changed).toBe(false);
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), committed)).toBe(0);

    const refreshed = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'refresh' });
    expect(refreshed).toMatchObject({ missing: false, persisted: true, sourceSha256: committedSha });
    expect((await nodeFs.readdir(tempDir)).sort()).toEqual([ORG_TASK_GRAPH_FILENAME, 'tasks.org']);
  });
});
