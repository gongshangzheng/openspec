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
import type { OrgTaskPriority } from '../../src/core/parsers/org-task-priority.js';
import { evaluateOrgTaskExecution, selectNextOrgTask } from '../../src/core/org-task-execution.js';
import { buildOrgTaskDependencyDeclarations } from '../../src/core/org-task-dependencies.js';
import {
  buildPersistedOrgTaskGraph,
  computeOrgTaskSourceSha256,
  loadOrgTaskGraph,
  resolveOrgTaskGraphPaths,
  validatePersistedOrgTaskGraph,
} from '../../src/core/org-task-graph-store.js';
import {
  OrgTaskEditError,
  applyOrgTaskBatch,
  applyOrgTaskMutation,
  computeOrgTaskBatchPreviewHash,
  computePreviewHash,
  computeSnapshotHash,
  planOrgTaskBatch,
  planOrgTaskMutation,
  throwIfOrgTaskBatchRejected,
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Existing',
      ':PROPERTIES:',
      ':ID: existing',
      ':END:',
      'Initial work',
      '** Criteria',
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '*** Criteria',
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
    expect(created.nextContent).toContain(':DEPENDS_ON: first\n:END:\nCheck build output\n*** Criteria\nAll checks pass');

    expect(() =>
      planOrgTaskMutation(created.nextContent, 'tasks.org', {
        type: 'create',
        id: '2.1',
        title: 'Duplicate position',
      })
    ).toThrow(/already occupied/);
  });

  it('writes dispatch declarations on create and rejects invalid declarations without touching disk', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Build',
      ':PROPERTIES:',
      ':ID: build',
      ':END:',
      '** TODO Existing',
      ':PROPERTIES:',
      ':ID: existing',
      ':END:',
      '',
    ].join('\n');
    const sourcePath = path.join(tempDir, 'dispatch-create.org');
    await nodeFs.writeFile(sourcePath, source, 'utf-8');

    const created = planOrgTaskMutation(source, sourcePath, {
      type: 'create',
      id: '1.2',
      title: 'Declared',
      criteria: 'Declaration is written',
      files: 'src/a.ts,src/{b,c}.ts',
      resources: 'test-db,port:3000',
      driver: 'orca',
    });
    const declared = readOrgTasks(created.nextContent, sourcePath).find(
      (task) => task.title === 'Declared'
    );
    expect(declared).toMatchObject({
      files: ['src/a.ts', 'src/{b,c}.ts'],
      resources: ['test-db', 'port:3000'],
      driver: 'orca',
    });
    expect(created.nextContent).toContain(':FILES: src/a.ts,src/{b,c}.ts');
    expect(created.nextContent).toContain(':RESOURCES: test-db,port:3000');
    expect(created.nextContent).toContain(':DRIVER: orca');

    const invalidDeclarations: Array<{ files?: string; resources?: string; driver?: string }> = [
      { files: '/absolute/src/a.ts' },
      { files: '~/.config/tool' },
      { files: '!src/generated/**' },
      { files: 'src/a.ts,,src/b.ts' },
      { files: '' },
      { resources: 'test-db,' },
      { resources: '' },
      { driver: '' },
    ];
    for (const declaration of invalidDeclarations) {
      await expect(
        applyOrgTaskMutation(sourcePath, {
          type: 'create',
          id: '1.2',
          title: 'Invalid declaration',
          ...declaration,
        })
      ).rejects.toThrow();
      expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(source);
    }
  });

  it('preserves dispatch declarations on edit, updates only named keys, and clears with an empty string', () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Declared',
      ':PROPERTIES:',
      ':ID: declared',
      ':FILES: src/a.ts',
      ':RESOURCES: test-db',
      ':DRIVER: orca',
      ':END:',
      '* TODO Plain',
      ':PROPERTIES:',
      ':ID: plain',
      ':END:',
      '',
    ].join('\n');

    const titleEdit = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:declared',
      title: 'Renamed',
    });
    expect(readOrgTasks(titleEdit.nextContent, 'tasks.org')[0]).toMatchObject({
      title: 'Renamed',
      files: ['src/a.ts'],
      resources: ['test-db'],
      driver: 'orca',
    });

    const declaredEdit = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:declared',
      files: 'src/b.ts',
      resources: '',
      driver: 'codex',
    });
    const [declared] = readOrgTasks(declaredEdit.nextContent, 'tasks.org');
    expect(declared).toMatchObject({ files: ['src/b.ts'], driver: 'codex' });
    expect(declared.resources).toBeUndefined();
    expect(declaredEdit.nextContent).not.toContain(':RESOURCES:');

    const plainEdit = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:plain',
      title: 'Still plain',
    });
    const plain = readOrgTasks(plainEdit.nextContent, 'tasks.org')[1];
    expect(plain.files).toBeUndefined();
    expect(plain.resources).toBeUndefined();
    expect(plain.driver).toBeUndefined();

    const filesA = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:declared',
      files: 'src/a.ts',
    });
    const filesB = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:declared',
      files: 'src/b.ts',
    });
    const driverA = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:declared',
      driver: 'orca',
    });
    const driverB = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:declared',
      driver: 'codex',
    });
    const resourcesA = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:declared',
      resources: 'test-db',
    });
    const resourcesB = planOrgTaskMutation(source, 'tasks.org', {
      type: 'edit',
      taskId: 'id:declared',
      resources: 'migration',
    });
    expect(filesA.previewHash).not.toBe(filesB.previewHash);
    expect(driverA.previewHash).not.toBe(driverB.previewHash);
    expect(resourcesA.previewHash).not.toBe(resourcesB.previewHash);
  });

  it('does not copy dispatch declarations to split children and reports the original declaration as stale', () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Declared leaf',
      ':PROPERTIES:',
      ':ID: declared-leaf',
      ':FILES: src/a.ts',
      ':RESOURCES: test-db',
      ':DRIVER: orca',
      ':END:',
      '',
    ].join('\n');
    const parts = [
      { id: 'one', title: 'Part one', criteria: 'One passes' },
      { id: 'two', title: 'Part two', criteria: 'Two passes' },
    ];

    const children = planOrgTaskMutation(source, 'tasks.org', {
      type: 'split',
      taskId: 'id:declared-leaf',
      mode: 'children',
      parts,
    });
    expect(children.nextContent).not.toMatch(/:(?:FILES|RESOURCES|DRIVER):/);
    expect(children.details.guidance).toEqual({
      message: 'Dispatch props cleared; re-declare --files/--resources/--driver/--priority.',
    });
    expect(readOrgTasks(children.nextContent, 'tasks.org')).toHaveLength(3);

    const siblings = planOrgTaskMutation(source, 'tasks.org', {
      type: 'split',
      taskId: 'id:declared-leaf',
      mode: 'siblings',
      parts,
    });
    expect(siblings.nextContent).not.toMatch(/:(?:FILES|RESOURCES|DRIVER):/);
    expect(siblings.details.guidance).toEqual({
      message: 'Dispatch props cleared; re-declare --files/--resources/--driver/--priority.',
    });
    expect(readOrgTasks(siblings.nextContent, 'tasks.org')).toHaveLength(2);

    const declaredWithAcceptance = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Declared leaf',
      ':PROPERTIES:',
      ':ID: declared-leaf',
      ':FILES: src/a.ts',
      ':RESOURCES: test-db',
      ':DRIVER: orca',
      ':END:',
      'Direct body',
      '** Criteria',
      'Overall passes',
      '',
    ].join('\n');
    const acceptanceSplit = planOrgTaskMutation(declaredWithAcceptance, 'tasks.org', {
      type: 'split',
      taskId: 'id:declared-leaf',
      mode: 'children',
      parts,
    });
    expect(acceptanceSplit.details.acceptanceTaskId).toBe('declared-leaf');
    expect(acceptanceSplit.nextContent).not.toMatch(/:(?:FILES|RESOURCES|DRIVER):/);
    expect(readOrgTasks(acceptanceSplit.nextContent, 'tasks.org')).toHaveLength(4);
  });

  it('writes validated :PRIORITY: on task create, omits it when undeclared, and includes it in previewHash', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Existing',
      ':PROPERTIES:',
      ':ID: existing',
      ':HANDLE: existing',
      ':END:',
      '',
    ].join('\n');
    const sourcePath = path.join(tempDir, 'priority-create.org');
    await nodeFs.writeFile(sourcePath, source, 'utf-8');

    const plain = planOrgTaskMutation(source, sourcePath, {
      type: 'create',
      id: '2',
      title: 'Plain task',
      criteria: 'Passes',
    });
    expect(plain.nextContent).not.toContain(':PRIORITY:');
    expect(readOrgTasks(plain.nextContent, sourcePath)[1]).not.toHaveProperty('priority');

    const high = planOrgTaskMutation(source, sourcePath, {
      type: 'create',
      id: '2',
      title: 'High task',
      criteria: 'Passes',
      priority: 'high',
    });
    expect(high.nextContent).toContain(':PRIORITY: high');
    expect(readOrgTasks(high.nextContent, sourcePath)[1].priority).toBe('high');

    const low = planOrgTaskMutation(source, sourcePath, {
      type: 'create',
      id: '2',
      title: 'High task',
      criteria: 'Passes',
      priority: 'low',
    });
    expect(low.nextContent).toContain(':PRIORITY: low');
    expect(high.previewHash).not.toBe(low.previewHash);
    expect(high.previewHash).not.toBe(plain.previewHash);

    for (const invalid of ['', 'urgent', 'HIGH', '1', ' high ', 'high\nlow']) {
      await expect(
        applyOrgTaskMutation(sourcePath, {
          type: 'create',
          id: '2',
          title: 'Invalid priority task',
          priority: invalid as OrgTaskPriority,
        })
      ).rejects.toMatchObject({
        name: 'OrgTaskEditError',
        diagnostic: { code: 'invalid_priority' },
      });
      expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(source);
    }
  });

  it('preserves, updates, clears, hashes, and strips :PRIORITY: across edit and split', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':HANDLE: parent',
      ':END:',
      '** TODO Priority leaf',
      ':PROPERTIES:',
      ':ID: priority-leaf',
      ':HANDLE: priority-leaf',
      ':PRIORITY: high',
      ':END:',
      '** TODO Accepted priority leaf',
      ':PROPERTIES:',
      ':ID: accepted-priority',
      ':HANDLE: accepted-priority',
      ':PRIORITY: low',
      ':END:',
      'Direct body',
      '*** Criteria',
      'Passes',
      '',
    ].join('\n');
    const sourcePath = path.join(tempDir, 'priority-edit-split.org');
    await nodeFs.writeFile(sourcePath, source, 'utf-8');

    const titleOnly = planOrgTaskMutation(source, sourcePath, {
      type: 'edit',
      taskId: 'id:priority-leaf',
      title: 'Renamed priority leaf',
    });
    expect(readOrgTasks(titleOnly.nextContent, sourcePath)[1]).toMatchObject({
      title: 'Renamed priority leaf',
      priority: 'high',
    });

    const updated = planOrgTaskMutation(source, sourcePath, {
      type: 'edit',
      taskId: 'id:priority-leaf',
      priority: 'low',
    });
    const cleared = planOrgTaskMutation(source, sourcePath, {
      type: 'edit',
      taskId: 'id:priority-leaf',
      priority: '',
    });
    expect(readOrgTasks(updated.nextContent, sourcePath)[1].priority).toBe('low');
    expect(cleared.nextContent).not.toContain(':PRIORITY: high');
    expect(readOrgTasks(cleared.nextContent, sourcePath)[1]).not.toHaveProperty('priority');
    expect(readOrgTasks(cleared.nextContent, sourcePath)[2].priority).toBe('low');
    expect(updated.previewHash).not.toBe(cleared.previewHash);
    expect(updated.previewHash).not.toBe(titleOnly.previewHash);

    for (const invalid of ['urgent', 'HIGH', '1', ' high ', 'high\nlow']) {
      await expect(
        applyOrgTaskMutation(sourcePath, {
          type: 'edit',
          taskId: 'id:priority-leaf',
          priority: invalid as OrgTaskPriority,
        })
      ).rejects.toMatchObject({
        name: 'OrgTaskEditError',
        diagnostic: { code: 'invalid_priority' },
      });
      expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(source);
    }

    await expect(
      applyOrgTaskMutation(sourcePath, {
        type: 'edit',
        taskId: 'id:parent',
        priority: 'high',
      })
    ).rejects.toMatchObject({
      name: 'OrgTaskEditError',
      diagnostic: { code: 'invalid_priority' },
      message: expect.stringContaining(':PRIORITY: is only allowed on leaf tasks'),
    });
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(source);

    const parts = [
      { id: 'one', title: 'Part one', criteria: 'One passes' },
      { id: 'two', title: 'Part two', criteria: 'Two passes' },
    ];
    const cleanChildren = planOrgTaskMutation(source, sourcePath, {
      type: 'split',
      taskId: 'id:priority-leaf',
      mode: 'children',
      parts,
    });
    expect(cleanChildren.details.guidance).toEqual({
      message: 'Dispatch props cleared; re-declare --files/--resources/--driver/--priority.',
    });
    expect(
      readOrgTasks(cleanChildren.nextContent, sourcePath).filter(
        (task) => task.id === 'priority-leaf' || task.parentId === 'priority-leaf'
      )
    ).toEqual(expect.not.arrayContaining([expect.objectContaining({ priority: expect.anything() })]));

    const acceptanceChildren = planOrgTaskMutation(source, sourcePath, {
      type: 'split',
      taskId: 'id:accepted-priority',
      mode: 'children',
      parts,
    });
    expect(acceptanceChildren.details.guidance).toEqual({
      message: 'Dispatch props cleared; re-declare --files/--resources/--driver/--priority.',
    });
    expect(
      readOrgTasks(acceptanceChildren.nextContent, sourcePath).filter((task) => task.id !== 'priority-leaf')
    ).toEqual(expect.not.arrayContaining([expect.objectContaining({ priority: expect.anything() })]));

    const siblings = planOrgTaskMutation(source, sourcePath, {
      type: 'split',
      taskId: 'id:priority-leaf',
      mode: 'siblings',
      parts,
    });
    expect(siblings.details.guidance).toEqual({
      message: 'Dispatch props cleared; re-declare --files/--resources/--driver/--priority.',
    });
    expect(
      readOrgTasks(siblings.nextContent, sourcePath).filter(
        (task) => task.title === 'Part one' || task.title === 'Part two'
      )
    ).toEqual(expect.not.arrayContaining([expect.objectContaining({ priority: expect.anything() })]));
  });

  it('orders start-next and start-runnable by priority and rejects invalid :PRIORITY: before writing', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Low leaf',
      ':PROPERTIES:',
      ':ID: low-leaf',
      ':PRIORITY: low',
      ':END:',
      '* TODO Plain leaf',
      ':PROPERTIES:',
      ':ID: plain-leaf',
      ':END:',
      '* TODO High leaf',
      ':PROPERTIES:',
      ':ID: high-leaf',
      ':PRIORITY: high',
      ':END:',
      '',
    ].join('\n');
    const sourcePath = path.join(tempDir, 'priority-start.org');
    await nodeFs.writeFile(sourcePath, source, 'utf-8');

    const nextPlan = planOrgTaskMutation(source, sourcePath, { type: 'start-next' });
    expect(nextPlan.details.orgId).toBe('high-leaf');

    const runnablePlan = planOrgTaskMutation(source, sourcePath, { type: 'start-runnable' });
    expect((runnablePlan.details.started as Array<{ orgId: string }>).map((item) => item.orgId)).toEqual([
      'high-leaf',
      'plain-leaf',
      'low-leaf',
    ]);

    const invalidSource = source.replace(':PRIORITY: low', ':PRIORITY: urgent');
    await nodeFs.writeFile(sourcePath, invalidSource, 'utf-8');
    await expect(applyOrgTaskMutation(sourcePath, { type: 'start-next' })).rejects.toThrow(
      /low-leaf.*expected one of: high, normal, low/
    );
    await expect(applyOrgTaskMutation(sourcePath, { type: 'start-runnable' })).rejects.toThrow(
      /low-leaf.*expected one of: high, normal, low/
    );
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(invalidSource);
  });

  it('preserves :PRIORITY: when moving a leaf and rejects creating a child under a prioritized leaf', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Group',
      ':PROPERTIES:',
      ':ID: group',
      ':HANDLE: group',
      ':END:',
      '** TODO First child',
      ':PROPERTIES:',
      ':ID: first-child',
      ':HANDLE: first-child',
      ':END:',
      '** TODO Prioritized leaf',
      ':PROPERTIES:',
      ':ID: prioritized-leaf',
      ':HANDLE: prioritized-leaf',
      ':PRIORITY: high',
      ':END:',
      '* TODO Other leaf',
      ':PROPERTIES:',
      ':ID: other-leaf',
      ':HANDLE: other-leaf',
      ':END:',
      '',
    ].join('\n');
    const sourcePath = path.join(tempDir, 'priority-move.org');
    await nodeFs.writeFile(sourcePath, source, 'utf-8');

    const movedLeaf = planOrgTaskMutation(source, sourcePath, {
      type: 'move',
      taskId: 'id:prioritized-leaf',
      before: 'id:first-child',
    });
    const movedTasks = readOrgTasks(movedLeaf.nextContent, sourcePath);
    expect(movedTasks.find((task) => task.id === 'prioritized-leaf')?.priority).toBe('high');
    expect(movedTasks.map((task) => task.id)).toEqual([
      'group',
      'prioritized-leaf',
      'first-child',
      'other-leaf',
    ]);

    const invalidParentSource = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Prioritized leaf',
      ':PROPERTIES:',
      ':ID: prioritized-leaf',
      ':HANDLE: prioritized-leaf',
      ':PRIORITY: high',
      ':END:',
      '',
    ].join('\n');
    const invalidParentPath = path.join(tempDir, 'priority-create-child.org');
    await nodeFs.writeFile(invalidParentPath, invalidParentSource, 'utf-8');

    await expect(
      applyOrgTaskMutation(invalidParentPath, {
        type: 'create',
        id: '1.1',
        title: 'Child under prioritized leaf',
      })
    ).rejects.toThrow(/:PRIORITY:.*leaf/i);
    expect(await nodeFs.readFile(invalidParentPath, 'utf-8')).toBe(invalidParentSource);
  });

  it('edits title, description, criteria, dependencies, and custom sections while preserving DONE state and raw evidence', () => {
    const evidence = [
      '** Historical Evidence',
      'Verified earlier: raw ~evidence~ preserved',
      '',
    ].join('\n');
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Original title',
      ':PROPERTIES:',
      ':ID: 1.1',
      ':CUSTOM_PROP: keep-me',
      ':END:',
      'Old *desc*',
      '** Criteria',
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
        { title: 'Historical Evidence', content: 'Verified earlier: raw ~evidence~ preserved\n' },
        { title: 'Notes', content: 'Updated note\n' },
        { title: 'Links', content: 'https://example.com\n' },
      ],
    });
    expect(edited.nextContent).toContain(':CUSTOM_PROP: keep-me');
  });

  it('blocks removal of DONE tasks, tasks with evidence, and tasks referenced by DEPENDS_ON', () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Completed',
      ':PROPERTIES:',
      ':ID: t0',
      ':END:',
      '* TODO With evidence',
      ':PROPERTIES:',
      ':ID: t1',
      ':END:',
      '** Evidences',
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '**** Notes',
      '***** Quoted evidence',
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
    expect(movedToRoot.nextContent).toContain('\r\n** Notes\r\n*** Quoted evidence\r\n');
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
    expect(movedToTarget.nextContent).toContain('***** Quoted evidence\r\n');
  });

  it('rejects dependency inversions on create, edit, reorder, and move without rewriting dependencies', () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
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

  it('applies tag dependencies only in dependsOn and rejects cycles without writes', async () => {
    const sourcePath = path.join(tempDir, 'dynamic-dependency-cycles.org');
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Ready :ready:',
      ':PROPERTIES:',
      ':ID: ready',
      ':END:',
      '* TODO Consumer',
      ':PROPERTIES:',
      ':ID: consumer',
      ':END:',
      '* TODO Self :loop:',
      ':PROPERTIES:',
      ':ID: self',
      ':END:',
      '* TODO Parent',
      ':PROPERTIES:',
      ':ID: parent',
      ':END:',
      '** TODO Child',
      ':PROPERTIES:',
      ':ID: child',
      ':END:',
      '* TODO Mixed A',
      ':PROPERTIES:',
      ':ID: mixed-a',
      ':END:',
      '* TODO Mixed B :mixed:',
      ':PROPERTIES:',
      ':ID: mixed-b',
      ':DEPENDS_ON: mixed-a',
      ':END:',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, source, 'utf-8');

    const validTagMutation: OrgTaskMutation = {
      type: 'edit',
      taskId: 'id:consumer',
      dependsOn: ['tag:ready'],
    };
    const validTag = planOrgTaskMutation(source, sourcePath, validTagMutation);
    const validTagApplied = await applyOrgTaskMutation(sourcePath, validTagMutation);
    expect(validTagApplied.applied).toBe(true);
    expect(validTag.nextContent).toContain(':DEPENDS_ON: tag:ready');
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(validTag.nextContent);

    const explicitIdPath = path.join(tempDir, 'explicit-id-dependency.org');
    await nodeFs.writeFile(explicitIdPath, source, 'utf-8');
    const explicitIdMutation: OrgTaskMutation = {
      type: 'edit',
      taskId: 'id:consumer',
      dependsOn: ['id:ready'],
    };
    const explicitId = planOrgTaskMutation(source, explicitIdPath, explicitIdMutation);
    const explicitIdApplied = await applyOrgTaskMutation(explicitIdPath, explicitIdMutation);
    expect(explicitIdApplied.applied).toBe(true);
    expect(explicitId.nextContent).toContain(':DEPENDS_ON: ready');

    const splitPath = path.join(tempDir, 'split-tag-dependency.org');
    await nodeFs.writeFile(splitPath, source, 'utf-8');
    const splitMutation: OrgTaskMutation = {
      type: 'split',
      taskId: 'id:consumer',
      mode: 'children',
      parts: [
        {
          id: 'part-a',
          title: 'Split work',
          criteria: '- Split work done',
          dependsOn: ['tag:ready'],
        },
        { id: 'part-b', title: 'Remaining work', criteria: '- Remaining work done' },
      ],
    };
    const splitPreview = planOrgTaskMutation(source, splitPath, splitMutation);
    const splitApplied = await applyOrgTaskMutation(splitPath, splitMutation, {
      previewHash: splitPreview.previewHash,
    });
    expect(splitApplied.applied).toBe(true);
    expect(splitApplied.nextContent).toContain(':DEPENDS_ON: tag:ready');

    const selectorPath = path.join(tempDir, 'tag-is-not-a-task-selector.org');
    await nodeFs.writeFile(selectorPath, source, 'utf-8');
    const selectorMutations: OrgTaskMutation[] = [
      { type: 'edit', taskId: 'tag:ready', title: 'Must not match the tag' },
      { type: 'edit', taskId: 'tag:invalid!', title: 'Must not validate as a dependency' },
      { type: 'create', id: '', title: 'Anchored by a tag', before: 'tag:ready' },
      { type: 'move', taskId: 'id:consumer', before: 'tag:ready' },
      {
        type: 'split',
        taskId: 'id:consumer',
        mode: 'children',
        parts: [{ id: 'part-a', title: 'Split work' }],
        redirects: [{ taskId: 'tag:ready', partIds: ['part-a'] }],
      },
    ];
    for (const mutation of selectorMutations) {
      await expect(applyOrgTaskMutation(selectorPath, mutation)).rejects.toMatchObject({
        name: 'OrgTaskEditError',
        diagnostic: { code: 'task_not_found' },
      });
      expect(await nodeFs.readFile(selectorPath, 'utf-8')).toBe(source);
    }

    const cyclesPath = path.join(tempDir, 'dependency-cycles.org');
    await nodeFs.writeFile(cyclesPath, source, 'utf-8');
    const cycleMutations: OrgTaskMutation[] = [
      { type: 'edit', taskId: 'id:self', dependsOn: ['id:self'] },
      { type: 'edit', taskId: 'id:self', dependsOn: ['tag:loop'] },
      { type: 'edit', taskId: 'id:child', dependsOn: ['id:parent'] },
      {
        type: 'edit',
        taskId: 'id:mixed-a',
        dependsOn: ['id:mixed-b', 'tag:mixed'],
      },
    ];
    const expectedCycleLocations = [
      ['self', 'self'],
      ['self', 'self'],
      ['child', 'parent'],
      ['mixed-a', 'mixed-b'],
    ];
    const expectedCycleEdges = ['--depends_on-->', '--tag_depends_on-->'];
    for (const mutation of cycleMutations) {
      const mutationIndex = cycleMutations.indexOf(mutation);
      const [firstTaskId, secondTaskId] = expectedCycleLocations[mutationIndex]!;
      await expect(applyOrgTaskMutation(cyclesPath, mutation)).rejects.toSatisfy((error: unknown) => {
        expect(error).toBeInstanceOf(OrgTaskEditError);
        expect(error).toMatchObject({ diagnostic: { code: 'dependency_cycle' } });
        const message = (error as OrgTaskEditError).message;
        expect(message).toContain(`id:${firstTaskId}`);
        expect(message).toContain(`id:${secondTaskId}`);
        const expectedCycleEdge = expectedCycleEdges[mutationIndex];
        if (expectedCycleEdge !== undefined) expect(message).toContain(expectedCycleEdge);
        return true;
      });
      expect(await nodeFs.readFile(cyclesPath, 'utf-8')).toBe(source);
    }

    const mixedCandidate = source.replace(
      ':ID: mixed-a\n:END:',
      ':ID: mixed-a\n:DEPENDS_ON: id:mixed-b, tag:mixed\n:END:'
    );
    const mixedGraph = evaluateOrgTaskExecution(
      parseOrgTasksDocument(mixedCandidate, sourcePath, { expectedTaskModel: 'workflow-v1' })
    );
    const mixedCycle = mixedGraph.diagnostics.find((diagnostic) =>
      diagnostic.code === 'dependency_cycle' &&
      ['mixed-a', 'mixed-b'].every((taskId) => diagnostic.taskIds.includes(taskId))
    );
    expect(mixedCycle).toBeDefined();
    expect(mixedCycle?.edges.map((edge) => edge.kind)).toEqual(
      expect.arrayContaining(['depends_on', 'tag_depends_on'])
    );
  });

  it('encodes literal selector-like dependency IDs unambiguously across create, edit, and split', async () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Literal target',
      ':PROPERTIES:',
      ':ID: tag:literal',
      ':END:',
      '* TODO ID-prefixed literal target',
      ':PROPERTIES:',
      ':ID: id:literal',
      ':END:',
      '* TODO Handle-prefixed literal target',
      ':PROPERTIES:',
      ':ID: task:literal',
      ':END:',
      '* TODO Same headline tag :literal:',
      ':PROPERTIES:',
      ':ID: tagged-same-name',
      ':END:',
      '* TODO Ordinary target',
      ':PROPERTIES:',
      ':ID: ordinary-target',
      ':END:',
      '* TODO Consumer',
      ':PROPERTIES:',
      ':ID: consumer',
      ':END:',
      '',
    ].join('\n');
    const sourcePath = path.join(tempDir, 'literal-selector-like-dependency-ids.org');
    await nodeFs.writeFile(sourcePath, source, 'utf-8');

    const editMutation: OrgTaskMutation = {
      type: 'edit',
      taskId: 'id:consumer',
      dependsOn: [
        'id:id:literal',
        'id:task:literal',
        'id:tag:literal',
        'id:ordinary-target',
      ],
    };
    const editPlan = planOrgTaskMutation(source, sourcePath, editMutation);
    const editApplied = await applyOrgTaskMutation(sourcePath, editMutation);
    expect(editApplied.applied).toBe(true);
    expect(editPlan.nextContent).toContain(
      ':DEPENDS_ON: id:id:literal, id:task:literal, id:tag:literal, ordinary-target'
    );
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(editPlan.nextContent);

    const editDoc = parseOrgTasksDocument(editPlan.nextContent, sourcePath, {
      expectedTaskModel: 'workflow-v1',
    });
    const editDeclarations = buildOrgTaskDependencyDeclarations(editDoc).declarations.filter(
      (declaration) => declaration.sourceTaskId === 'consumer'
    );
    expect(editDeclarations).toEqual([
      expect.objectContaining({
        declaration: 'id:id:literal',
        type: 'direct',
        targetId: 'id:literal',
        memberIds: ['id:literal'],
      }),
      expect.objectContaining({
        declaration: 'id:task:literal',
        type: 'direct',
        targetId: 'task:literal',
        memberIds: ['task:literal'],
      }),
      expect.objectContaining({
        declaration: 'id:tag:literal',
        type: 'direct',
        targetId: 'tag:literal',
        memberIds: ['tag:literal'],
      }),
      expect.objectContaining({
        declaration: 'ordinary-target',
        type: 'direct',
        targetId: 'ordinary-target',
        memberIds: ['ordinary-target'],
      }),
    ]);
    const editNode = evaluateOrgTaskExecution(editDoc).byId.get('consumer')!;
    expect(editNode.entry.effectiveDependencies).toContain('id:literal');
    expect(editNode.entry.effectiveDependencies).toContain('task:literal');
    expect(editNode.entry.effectiveDependencies).toContain('tag:literal');
    expect(editNode.entry.effectiveDependencies).toContain('ordinary-target');
    expect(editNode.entry.effectiveDependencies).not.toContain('tagged-same-name');

    const createPath = path.join(tempDir, 'create-literal-selector-like-dependency.org');
    await nodeFs.writeFile(createPath, source, 'utf-8');
    const createMutation: OrgTaskMutation = {
      type: 'create',
      id: '7',
      title: 'Created consumer',
      dependsOn: [
        'id:id:literal',
        'id:task:literal',
        'id:tag:literal',
        'id:ordinary-target',
      ],
    };
    const createPlan = planOrgTaskMutation(source, createPath, createMutation);
    const createApplied = await applyOrgTaskMutation(createPath, createMutation);
    expect(createApplied.applied).toBe(true);
    expect(createPlan.nextContent).toContain(
      ':DEPENDS_ON: id:id:literal, id:task:literal, id:tag:literal, ordinary-target'
    );
    const createOrgId = createPlan.details.orgId as string;
    const createDoc = parseOrgTasksDocument(createPlan.nextContent, createPath, {
      expectedTaskModel: 'workflow-v1',
    });
    const createDeclarations = buildOrgTaskDependencyDeclarations(createDoc).declarations.filter(
      (declaration) => declaration.sourceTaskId === createOrgId
    );
    expect(createDeclarations).toEqual([
      expect.objectContaining({
        type: 'direct',
        targetId: 'id:literal',
        memberIds: ['id:literal'],
      }),
      expect.objectContaining({
        type: 'direct',
        targetId: 'task:literal',
        memberIds: ['task:literal'],
      }),
      expect.objectContaining({
        type: 'direct',
        targetId: 'tag:literal',
        memberIds: ['tag:literal'],
      }),
      expect.objectContaining({
        type: 'direct',
        targetId: 'ordinary-target',
        memberIds: ['ordinary-target'],
      }),
    ]);

    const splitPath = path.join(tempDir, 'split-literal-selector-like-dependency.org');
    await nodeFs.writeFile(splitPath, source, 'utf-8');
    const splitMutation: OrgTaskMutation = {
      type: 'split',
      taskId: 'id:consumer',
      mode: 'children',
      parts: [
        {
          id: 'part-a',
          title: 'Split work',
          criteria: '- Split work done',
          dependsOn: [
            'id:id:literal',
            'id:task:literal',
            'id:tag:literal',
            'id:ordinary-target',
          ],
        },
        { id: 'part-b', title: 'Remaining work', criteria: '- Remaining work done' },
      ],
    };
    const splitPreview = planOrgTaskMutation(source, splitPath, splitMutation);
    const splitApplied = await applyOrgTaskMutation(splitPath, splitMutation, {
      previewHash: splitPreview.previewHash,
    });
    expect(splitApplied.applied).toBe(true);
    expect(splitApplied.nextContent).toContain(
      ':DEPENDS_ON: id:id:literal, id:task:literal, id:tag:literal, ordinary-target'
    );
    const splitPartIds = splitApplied.details.newTaskIds as string[];
    const splitDoc = parseOrgTasksDocument(splitApplied.nextContent, splitPath, {
      expectedTaskModel: 'workflow-v1',
    });
    const splitDeclarations = buildOrgTaskDependencyDeclarations(splitDoc).declarations.filter(
      (declaration) => declaration.sourceTaskId === splitPartIds[0]
    );
    expect(splitDeclarations).toEqual([
      expect.objectContaining({
        type: 'direct',
        targetId: 'id:literal',
        memberIds: ['id:literal'],
      }),
      expect.objectContaining({
        type: 'direct',
        targetId: 'task:literal',
        memberIds: ['task:literal'],
      }),
      expect.objectContaining({
        type: 'direct',
        targetId: 'tag:literal',
        memberIds: ['tag:literal'],
      }),
      expect.objectContaining({
        type: 'direct',
        targetId: 'ordinary-target',
        memberIds: ['ordinary-target'],
      }),
    ]);
  });

  it('splits plain TODO leaves normally and preserves acceptance identity when criteria or evidence exist', () => {
    const source = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '** Criteria',
      'Original criteria',
      '** Evidences',
      '*** [FAIL] 2026-12-03T00:00:00.000Z Partial check',
      ':PROPERTIES:',
      ':ID: 0aaa063b-1529-5e32-9340-08d1ebfb8560',
      ':SLUG: rec-1',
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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

  it('repairs only the written leaf ancestors and leaves unrelated stale parents alone', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const sha = computeCriteriaSha256('Leaf verified')!;
    const content = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* DONE Parent P',
      ':PROPERTIES:',
      ':ID: p',
      ':END:',
      '** DONE Leaf L1',
      ':PROPERTIES:',
      ':ID: l1',
      ':END:',
      '*** Criteria',
      'Leaf verified',
      '*** Evidences',
      '*** [PASS] Verified',
      ':PROPERTIES:',
      ':ID: 411a103a-d4f5-5498-b463-479b3a9d6b50',
      ':SLUG: rec-2',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-12-02T12:00:00Z',
      ':END:',
      'Verified',
      '** TODO Leaf L2',
      ':PROPERTIES:',
      ':ID: l2',
      ':END:',
      '*** Criteria',
      'Leaf verified',
      '* DONE Unrelated Q',
      ':PROPERTIES:',
      ':ID: q',
      ':END:',
      '** TODO Unrelated Q1',
      ':PROPERTIES:',
      ':ID: q1',
      ':END:',
      '*** Criteria',
      'Q verified',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, content, 'utf-8');

    const result = await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:l2' });
    expect(result.applied).toBe(true);
    expect(result.details.materializedAncestors).toEqual([
      { orgId: 'p', from: 'DONE', to: 'DOING' },
    ]);
    const tasks = readOrgTasks(await nodeFs.readFile(sourcePath, 'utf-8'), sourcePath);
    expect(tasks.find((task) => task.id === 'l2')?.state).toBe('DOING');
    expect(tasks.find((task) => task.id === 'p')?.state).toBe('DOING');
    expect(tasks.find((task) => task.id === 'q')?.state).toBe('DONE');
  });

  it('materializes a parent to DONE when cancelling its last open leaf and to WAITING while an aborted leaf remains', async () => {
    const sha = computeCriteriaSha256('Leaf verified')!;
    const cancelledPath = path.join(tempDir, 'cancel.org');
    await nodeFs.writeFile(
      cancelledPath,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Parent P',
        ':PROPERTIES:',
        ':ID: p',
        ':END:',
        '** DONE Leaf L1',
        ':PROPERTIES:',
        ':ID: l1',
        ':END:',
        '*** Criteria',
        'Leaf verified',
        '*** Evidences',
        '*** [PASS] Verified',
        ':PROPERTIES:',
        ':ID: 51edb637-6005-5ca9-b1ac-ff7237d40a76',
        ':SLUG: rec-3',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${sha}`,
        ':RECORDED_AT: 2026-12-02T12:00:00Z',
        ':END:',
        'Verified',
        '** TODO Leaf L2',
        ':PROPERTIES:',
        ':ID: l2',
        ':END:',
        '*** Criteria',
        'Leaf verified',
        '',
      ].join('\n'),
      'utf-8'
    );
    const cancelled = await applyOrgTaskMutation(cancelledPath, {
      type: 'cancel',
      taskId: 'id:l2',
      reason: 'No longer needed',
      recordedAt: '2026-12-02T12:00:00Z',
    });
    expect(cancelled.details.materializedAncestors).toEqual([
      { orgId: 'p', from: 'TODO', to: 'DONE' },
    ]);
    expect(readOrgTasks(await nodeFs.readFile(cancelledPath, 'utf-8'), cancelledPath).find((task) => task.id === 'p')?.state).toBe('DONE');

    const waitingPath = path.join(tempDir, 'waiting.org');
    await nodeFs.writeFile(
      waitingPath,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Parent P',
        ':PROPERTIES:',
        ':ID: p',
        ':END:',
        '** DONE Leaf L1',
        ':PROPERTIES:',
        ':ID: l1',
        ':END:',
        '*** Criteria',
        'Leaf verified',
        '*** Evidences',
        '*** [PASS] Verified',
        ':PROPERTIES:',
        ':ID: 3d092909-3c09-58b0-a929-57a00df5ecd4',
        ':SLUG: rec-4',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${sha}`,
        ':RECORDED_AT: 2026-12-02T12:00:00Z',
        ':END:',
        'Verified',
        '** ABORTED Leaf L2',
        ':PROPERTIES:',
        ':ID: l2',
        ':END:',
        '** TODO Leaf L3',
        ':PROPERTIES:',
        ':ID: l3',
        ':END:',
        '*** Criteria',
        'Leaf verified',
        '',
      ].join('\n'),
      'utf-8'
    );
    const waiting = await applyOrgTaskMutation(waitingPath, { type: 'start', taskId: 'id:l3' });
    expect(waiting.details.materializedAncestors).toEqual([
      { orgId: 'p', from: 'TODO', to: 'WAITING' },
    ]);
    const waitingTasks = readOrgTasks(await nodeFs.readFile(waitingPath, 'utf-8'), waitingPath);
    expect(waitingTasks.find((task) => task.id === 'p')?.state).toBe('WAITING');
    expect(waitingTasks.find((task) => task.id === 'l3')?.state).toBe('DOING');
  });

  it('repairs against the latest file content read inside the write lock', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const initial = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO Parent P',
      ':PROPERTIES:',
      ':ID: p',
      ':END:',
      '** TODO Leaf L',
      ':PROPERTIES:',
      ':ID: l',
      ':END:',
      '*** Criteria',
      'Leaf verified',
      '',
    ].join('\n');
    const externallyEdited = initial
      .replace('* TODO Parent P', '* DONE Parent P')
      .replace('Leaf verified', 'Leaf verified\nExternal note');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    const held = await acquireFileLock({
      lockPath,
      errorFor: () => new Error('unexpected'),
    });
    const pending = applyOrgTaskMutation(
      sourcePath,
      { type: 'start', taskId: 'id:l' },
      { lockTimeoutMs: 5000 }
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      await nodeFs.writeFile(sourcePath, externallyEdited, 'utf-8');
    } finally {
      await releaseFileLock(held, lockPath);
    }

    const result = await pending;
    expect(result.details.materializedAncestors).toEqual([
      { orgId: 'p', from: 'DONE', to: 'DOING' },
    ]);
    const written = await nodeFs.readFile(sourcePath, 'utf-8');
    expect(written).toContain('External note');
    const tasks = readOrgTasks(written, sourcePath);
    expect(tasks.find((task) => task.id === 'p')?.state).toBe('DOING');
    expect(tasks.find((task) => task.id === 'l')?.state).toBe('DOING');
  });

  it('appends structured evidence into missing or existing Evidence sections while preserving BOM, CRLF, header, and inline markup', async () => {
    const crlfBom =
      '\uFEFF' +
      [
        '#+TITLE: Evidence Test',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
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
        '*** Criteria',
        'Unit check passes.',
        '',
        '** TODO Task with English Evidence',
        ':PROPERTIES:',
        ':ID: t2',
        ':END:',
        '*** Criteria',
        'Integration passes.',
        '*** Notes',
        'Legacy manual note kept verbatim',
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
    expect(step1.nextContent).toContain('*** Evidences\r\n**** [PASS] 2026-11-29T12:00:00.000Z Unit check ok');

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
    expect(parsed[2].evidence).toContain('**** [PARTIAL] 2026-11-29T12:05:00.000Z macOS passed, Windows pending');
  });

  it('gates VERIFY submission and acceptance on DOING, entry prerequisites, and an independent recorder, then reopens cleanly', async () => {
    const sourcePath = path.join(tempDir, 'tasks.org');
    const initial = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO Phase',
      ':PROPERTIES:',
      ':ID: phase',
      ':END:',
      '** TODO First task',
      ':PROPERTIES:',
      ':ID: t1',
      ':DRIVER: driver-1',
      ':END:',
      '*** Criteria',
      'First check',
      '',
      '** TODO Second task',
      ':PROPERTIES:',
      ':ID: t2',
      ':DRIVER: driver-2',
      ':DEPENDS_ON: t1',
      ':END:',
      '*** Criteria',
      'Second check',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'accept', taskId: 'id:t1', recorder: 'tester-1' })
    ).rejects.toThrow(/only a VERIFY task can be accepted/i);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(initial);

    await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:t1' });
    await applyOrgTaskMutation(sourcePath, { type: 'submit', taskId: 'id:t1' });
    const submitted = await nodeFs.readFile(sourcePath, 'utf-8');
    expect(submitted).toContain('** VERIFY First task');

    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'accept', taskId: 'id:t1', recorder: 'driver-1' })
    ).rejects.toThrow(/must differ from the :DRIVER:/i);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(submitted);

    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:t2' })
    ).rejects.toThrow(/dependency|t1/i);

    const accepted1 = await applyOrgTaskMutation(sourcePath, {
      type: 'accept',
      taskId: 'id:t1',
      recorder: 'tester-1',
    });
    expect(accepted1.applied).toBe(true);
    expect(accepted1.changed).toBe(true);
    expect(accepted1.nextContent).toContain('** DONE First task');
    expect(accepted1.nextContent).toContain(':RECORDER: tester-1');

    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'accept', taskId: 'id:t1', recorder: 'tester-1' })
    ).rejects.toThrow(/only a VERIFY task can be accepted/i);

    await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:t2' });
    await applyOrgTaskMutation(sourcePath, { type: 'submit', taskId: 'id:t2' });
    const accepted2 = await applyOrgTaskMutation(sourcePath, {
      type: 'accept',
      taskId: 'id:t2',
      recorder: 'tester-2',
    });
    expect(accepted2.applied).toBe(true);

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
    expect(afterReopen[1].evidence).toContain('**** [REOPENED] 2026-11-29T12:10:00.000Z');
    expect(afterReopen[1].evidence).toMatch(/\[PASS\].*Accepted by tester-1/);

    await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:t1' });
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'accept', taskId: 'id:t1', recorder: 'tester-1' })
    ).rejects.toThrow(/only a VERIFY task can be accepted/i);
    await applyOrgTaskMutation(sourcePath, { type: 'submit', taskId: 'id:t1' });
    await applyOrgTaskMutation(sourcePath, {
      type: 'reject',
      taskId: 'id:t1',
      recorder: 'tester-1',
      reason: 'still broken',
      recordedAt: '2026-11-29T12:20:00.000Z',
    });
    const afterReject = readOrgTasks(await nodeFs.readFile(sourcePath, 'utf-8'), sourcePath);
    expect(afterReject[1].state).toBe('DOING');
    expect(afterReject[1].evidence).toContain('**** [FAIL] 2026-11-29T12:20:00.000Z');

    await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: 'id:t2',
      criteria: 'Second check updated',
    });
    const readiness = evaluateOrgTasksReadiness(
      parseOrgTasksDocument(await nodeFs.readFile(sourcePath, 'utf-8'), sourcePath)
    );
    expect(readiness.verifiedDoneCount).toBe(0);
  });

  it('bootstraps Day-0 missing and blank tasks.org with workflow-v1 while rejecting legacy files and protecting previewHash drift', async () => {
    const missingTopLevelPath = path.join(tempDir, 'day0-missing.org');
    const missingPreview = planOrgTaskMutation('', missingTopLevelPath, {
      type: 'create',
      id: '1',
      title: 'Bootstrap top task',
      description: 'First step',
      criteria: 'Initial check passes',
    });
    expect(missingPreview.nextContent).toContain('#+TITLE: Tasks\n#+STARTUP: num\n#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED\n\n* TODO Bootstrap top task\n');
    expect(missingPreview.nextContent).toContain('\nFirst step\n** Criteria\nInitial check passes');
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
    expect(blankApplied.nextContent.startsWith('\uFEFF#+TITLE: Tasks\r\n#+STARTUP: num\r\n#+TSPEC_TASK_MODEL: workflow-v1\r\n#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED\r\n')).toBe(true);

    // Non-blank legacy file without workflow-v1 is still strictly rejected.
    const legacyPath = path.join(tempDir, 'day0-legacy.org');
    const legacyRaw = '* TODO Legacy without directive\n';
    await nodeFs.writeFile(legacyPath, legacyRaw, 'utf-8');
    await expect(
      applyOrgTaskMutation(legacyPath, {
        type: 'create',
        id: '2',
        title: 'Should reject legacy',
      })
    ).rejects.toThrow(/missing #\+TSPEC_TASK_MODEL: workflow-v1 declaration/);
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
    const emptyLeafHeader = '#+TITLE: Tasks\n#+STARTUP: num\n#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING | DONE CANCELLED\n';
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
    expect(topPreview.nextContent).toContain('\nFirst step\n** Criteria\nInitial check passes');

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

describe('org-task-editor (workflow-v1 execution graph validation)', () => {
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
    '#+TSPEC_TASK_MODEL: workflow-v1',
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
        '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '** Criteria',
      '- Must remain leaf',
      '* DOING Active Leaf',
      ':PROPERTIES:',
      ':ID: doing-leaf',
      ':END:',
      '* TODO Evidenced Leaf',
      ':PROPERTIES:',
      ':ID: evidenced-leaf',
      ':END:',
      '** Evidences',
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

  it('validates split preview and commit in workflow-v1 without modifying files on error', async () => {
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
      '** Criteria',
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '**** Criteria',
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

describe('org-task-editor (workflow-v1 direct body description)', () => {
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
    '#+TSPEC_TASK_MODEL: workflow-v1',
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
    expect(containerPreview.nextContent).not.toContain('Criteria');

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
      '*** Criteria',
      '- Verify direct body',
      '*** Evidences',
      '**** [PASS] Initial check',
      ':PROPERTIES:',
      ':ID: 33333333-3333-4333-8333-333333333301',
      ':SLUG: record-initial-check',
      ':END:',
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
      ).toThrow(`legacy section heading '${legacyHeading}' in task legacy-1 is not supported in workflow-v1`);
      await expect(
        applyOrgTaskMutation(legacyPath, {
          type: 'edit',
          taskId: 'id:legacy-1',
          title: 'Cannot mutate legacy structure',
        })
      ).rejects.toThrow(`legacy section heading '${legacyHeading}' in task legacy-1 is not supported in workflow-v1`);
      expect(Buffer.compare(await nodeFs.readFile(legacyPath), rawBytes)).toBe(0);
    }
  });
});

describe('org-task-editor (workflow-v1 start and next --start gating)', () => {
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
    '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '** Criteria',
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
      '** Criteria',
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
    const guidanceMessage = (started.details.guidance as { message: string }).message;
    expect(guidanceMessage).toContain('Confirm leaf scope and criteria');
    expect(guidanceMessage).toContain('split/insert tasks if needed');
    expect(guidanceMessage).toContain('executor/verifier report');
    expect(guidanceMessage).toContain('keep docs living');
    expect(guidanceMessage).toContain('use Org syntax.');
    expect(guidanceMessage).not.toMatch(/approval|approve/i);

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

describe('org-task-editor (workflow-v1 evidence and done gating)', () => {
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
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '',
  ].join('\n');

  it('rejects parent evidence and parent acceptance while preserving BOM and CRLF bytes', async () => {
    const filePath = path.join(tempDir, 'parent-rejected.org');
    const crlfContent =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '',
        '* DOING Parent With Legacy Criteria',
        ':PROPERTIES:',
        ':ID: parent-1',
        ':END:',
        '** Criteria',
        '- Should still reject parent evidence and acceptance',
        '** DOING Child Leaf',
        ':PROPERTIES:',
        ':ID: child-1',
        ':END:',
        '*** Criteria',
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
      [{ type: 'accept', taskId: 'id:parent-1', recorder: 'tester-1' }, 'parent_task_not_acceptable'],
      [{ type: 'submit', taskId: 'id:parent-1' }, 'parent_task_not_submittable'],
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

  it('gates VERIFY acceptance on criteria, independent recorder, and entry prerequisites while materializing ancestors', async () => {
    const filePath = path.join(tempDir, 'leaf-accept-ancestors.org');
    const bomCrlf =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
        '',
        '* DONE Unverified Upstream',
        ':PROPERTIES:',
        ':ID: up-1',
        ':END:',
        '** Criteria',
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
        '*** DOING Target Leaf',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':DRIVER: driver-1',
        ':END:',
        '**** Notes',
        'Keep custom section intact.',
        '*** DONE Verified Sibling Leaf',
        ':PROPERTIES:',
        ':ID: sibling-delivered',
        ':END:',
        '**** Criteria',
        '- Sibling verified',
        '**** Evidences',
        '***** [PASS] Checked',
        ':PROPERTIES:',
        ':ID: 887b4213-881f-5471-a143-f462ecabe5de',
        ':SLUG: rec-5',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${computeCriteriaSha256('- Sibling verified')!}`,
        ':RECORDED_AT: 2026-12-02T09:00:00Z',
        ':END:',
        'Sibling OK',
        '',
      ].join('\r\n');
    await nodeFs.writeFile(filePath, Buffer.from(bomCrlf, 'utf-8'));

    await expect(
      applyOrgTaskMutation(filePath, { type: 'accept', taskId: 'id:leaf-1', recorder: 'tester-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_verify' } });

    await applyOrgTaskMutation(filePath, { type: 'submit', taskId: 'id:leaf-1' });
    // Missing criteria blocks acceptance and rejection before any evidence write.
    await expect(
      applyOrgTaskMutation(filePath, { type: 'accept', taskId: 'id:leaf-1', recorder: 'tester-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'missing_criteria' } });
    await expect(
      applyOrgTaskMutation(filePath, {
        type: 'reject',
        taskId: 'id:leaf-1',
        recorder: 'tester-1',
        reason: 'No criteria yet',
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'missing_criteria' } });

    await applyOrgTaskMutation(filePath, {
      type: 'edit',
      taskId: 'id:leaf-1',
      criteria: '- Criterion v1',
    });

    // Ancestor prerequisite up-1 is still unverified -> accept must reject without writing.
    const beforeBlockedAccept = await nodeFs.readFile(filePath);
    await expect(
      applyOrgTaskMutation(filePath, { type: 'accept', taskId: 'id:leaf-1', recorder: 'tester-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'unsatisfied_dependency' } });
    expect(Buffer.compare(await nodeFs.readFile(filePath), beforeBlockedAccept)).toBe(0);

    // Reject sends the leaf back to DOING with fail evidence and keeps custom Notes.
    await applyOrgTaskMutation(filePath, {
      type: 'reject',
      taskId: 'id:leaf-1',
      recorder: 'tester-1',
      reason: 'First attempt failed',
      recordedAt: '2026-12-02T10:00:00Z',
    });
    const rejectedText = await nodeFs.readFile(filePath, 'utf-8');
    expect(rejectedText).toContain('*** DOING Target Leaf');
    expect(rejectedText).toContain('First attempt failed');
    expect(rejectedText).toContain(':RECORDER: tester-1');

    await applyOrgTaskMutation(filePath, { type: 'submit', taskId: 'id:leaf-1' });
    await applyOrgTaskMutation(filePath, {
      type: 'evidence',
      taskId: 'id:up-1',
      result: 'pass',
      body: 'Upstream verified',
      recordedAt: '2026-12-02T10:06:00Z',
    });
    const accepted = await applyOrgTaskMutation(filePath, {
      type: 'accept',
      taskId: 'id:leaf-1',
      recorder: 'tester-2',
      recordedAt: '2026-12-02T12:00:00Z',
    });
    expect(accepted.applied).toBe(true);
    expect(accepted.details.deliveredAncestors).toEqual(['parent-1', 'gp-1']);

    const finalText = await nodeFs.readFile(filePath, 'utf-8');
    expect(finalText.startsWith('\uFEFF')).toBe(true);
    expect(finalText).toContain('\r\n');
    expect(finalText).not.toMatch(/[^\r]\n/);
    expect(finalText).toContain('* DONE Grandparent Scope\r\n');
    expect(finalText).toContain('** DONE Parent Scope\r\n');
    expect(finalText).toContain('*** DONE Target Leaf');
    expect(finalText).toContain('Keep custom section intact.');
    const parsedFinal = parseOrgTasksDocument(finalText, filePath);
    expect(parsedFinal.tasks.find((e) => e.task.id === 'parent-1')?.task.evidence).toBeUndefined();
    expect(parsedFinal.tasks.find((e) => e.task.id === 'gp-1')?.task.evidence).toBeUndefined();

    // A second accept is rejected without touching the file.
    await expect(
      applyOrgTaskMutation(filePath, { type: 'accept', taskId: 'id:leaf-1', recorder: 'tester-2' })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_verify' } });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(finalText);
  });

  it('re-checks latest disk state under .tasks.org.lock before accepting a leaf task', async () => {
    const filePath = path.join(tempDir, 'accept-lock-recheck.org');
    const content = [
      LEAF_HEADER,
      '* VERIFY Leaf Task',
      ':PROPERTIES:',
      ':ID: leaf-1',
      ':DRIVER: driver-1',
      ':END:',
      '** Criteria',
      '- Old criterion',
      '',
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    const lockPath = path.join(tempDir, '.tasks.org.lock');
    const lock = await acquireFileLock({
      lockPath,
      errorFor: () => new Error('unexpected'),
    });
    const pendingAccept = applyOrgTaskMutation(
      filePath,
      { type: 'accept', taskId: 'id:leaf-1', recorder: 'tester-1', recordedAt: '2026-12-02T11:00:00Z' },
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

    const applied = await pendingAccept;
    expect(applied.applied).toBe(true);
    const finalContent = await nodeFs.readFile(filePath, 'utf-8');
    expect(finalContent).toContain('* DONE Leaf Task');
    expect(finalContent).toContain(`:CRITERIA_SHA256: ${computeCriteriaSha256('- Changed criterion while lock held')!}`);
    expect(finalContent).toContain(':RECORDER: tester-1');
  });
});

describe('org-task-editor (workflow-v1 reopen gating and impact)', () => {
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
        '#+TSPEC_TASK_MODEL: workflow-v1',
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
        '*** Criteria',
        '- Pass child',
        '*** Evidences',
        '**** [PASS] Verified',
        ':PROPERTIES:',
        ':ID: d458835b-b549-5180-9fa0-c3d396bce45b',
        ':SLUG: rec-6',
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

  it('reopens DONE leaf with reopened record, keeps ancestor/downstream text intact, reports impact, and blocks re-completion until new pass', async () => {
    const filePath = path.join(tempDir, 'reopen-impact.org');
    const leafSha = computeCriteriaSha256('- Leaf works')!;
    const downDoneSha = computeCriteriaSha256('- Down works')!;
    const content =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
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
        ':DRIVER: driver-1',
        ':END:',
        '**** Criteria',
        '- Leaf works',
        '**** Evidences',
        '***** [PASS] Initial verification',
        ':PROPERTIES:',
        ':ID: 993d0294-2601-5902-8dc2-a24066cbbac2',
        ':SLUG: rec-7',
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
        '** Criteria',
        '- Down works',
        '** Evidences',
        '*** [PASS] Down verification',
        ':PROPERTIES:',
        ':ID: afe348fd-170b-542a-9fc5-9f8d5ec82713',
        ':SLUG: rec-8',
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
    // Only leaf-1's ancestors materialize; downstream branches and evidence remain untouched.
    expect(afterText).toContain('** TODO Parent Scope With Done Title\r\n');
    expect(afterText).toContain('*** TODO Target Leaf\r\n');
    expect(afterText).toContain('Passed before reopen');
    expect(afterText).toContain('Regression found in edge case');
    expect(afterText).toContain('* DONE Downstream Already Verified\r\n');
    const parsedAfter = parseOrgTasksDocument(afterText, filePath);
    expect(parsedAfter.tasks.find((e) => e.task.id === 'parent-1')?.task.evidence).toBeUndefined();

    // Started leaf-1 cannot skip submission; acceptance requires a fresh VERIFY cycle by an independent recorder.
    await applyOrgTaskMutation(filePath, { type: 'start', taskId: 'id:leaf-1' });
    await expect(
      applyOrgTaskMutation(filePath, { type: 'accept', taskId: 'id:leaf-1', recorder: 'tester-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_verify' } });
    await applyOrgTaskMutation(filePath, { type: 'submit', taskId: 'id:leaf-1' });
    const acceptedAgain = await applyOrgTaskMutation(filePath, {
      type: 'accept',
      taskId: 'id:leaf-1',
      recorder: 'tester-1',
      recordedAt: '2026-12-02T12:30:00Z',
    });
    expect(acceptedAgain.applied).toBe(true);
    expect(acceptedAgain.nextContent).toMatch(/\[PASS\] 2026-12-02T12:30:00Z Accepted by tester-1/);
    expect(acceptedAgain.nextContent).toContain(':RECORDER: tester-1');
  });

  it('re-checks latest disk state under .tasks.org.lock before reopening', async () => {
    const filePath = path.join(tempDir, 'reopen-lock.org');
    const initial = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '',
        '* DONE Upstream Prereq',
        ':PROPERTIES:',
        ':ID: up-1',
        ':END:',
        '** Criteria',
        '- Upstream OK',
        '** Evidences',
        '*** [PASS] Upstream pass',
        ':PROPERTIES:',
        ':ID: 71ca05be-8456-5251-87c3-78d10a439182',
        ':SLUG: rec-9',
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
        '*** Criteria',
        '- Leaf OK',
        '*** Evidences',
        '**** [PASS] Leaf pass',
        ':PROPERTIES:',
        ':ID: 022f3328-4689-5028-9950-6c71cc89febc',
        ':SLUG: rec-10',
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

    // A reopened DOING leaf cannot be accepted until it is submitted to VERIFY again.
    await expect(
      applyOrgTaskMutation(filePath, { type: 'accept', taskId: 'id:leaf-1', recorder: 'tester-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_verify' } });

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

describe('org-task-editor (workflow-v1 cancel gating and impact)', () => {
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
        '#+TSPEC_TASK_MODEL: workflow-v1',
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

  it('cancels an open leaf atomically with CRLF/BOM and history preservation, counts closed not delivered, and unblocks downstream', async () => {
    const filePath = path.join(tempDir, 'cancel-impact.org');
    const criteriaSha = computeCriteriaSha256('- Sibling done criterion');
    const bomCrlf =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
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
        '*** Criteria',
        '- Sibling done criterion',
        '*** Evidences',
        '**** [PASS] 2026-12-02T09:00:00.000Z Verified sibling',
        ':PROPERTIES:',
        ':ID: 56e01392-19e1-5e89-b43f-ee601628ea78',
        ':SLUG: rec-11',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${criteriaSha}`,
        ':RECORDED_AT: 2026-12-02T09:00:00.000Z',
        ':END:',
        'Sibling verified.',
        '** DOING Target Leaf',
        ':PROPERTIES:',
        ':ID: target-leaf',
        ':END:',
        '*** Evidences',
        '**** [FAIL] 2026-12-02T10:00:00.000Z Initial failed attempt',
        ':PROPERTIES:',
        ':ID: e20d92fe-83f2-5d5a-8276-6eb15405fe51',
        ':SLUG: rec-12',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-02T10:00:00.000Z',
        ':END:',
        'Initial attempt failed.',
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

    const startedDownstream = await applyOrgTaskMutation(filePath, {
      type: 'start',
      taskId: 'id:parent-dep',
    });
    expect(startedDownstream.applied).toBe(true);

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
        '#+TSPEC_TASK_MODEL: workflow-v1',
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

describe('org-task-editor (workflow-v1 split preserving acceptance identity)', () => {
  let tempDir: string;
  const leafHeader = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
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
        '** Criteria',
        '- Upstream ready',
        '** Evidences',
        '*** [PASS] 2026-12-03T00:00:00.000Z Upstream verified',
        ':PROPERTIES:',
        ':ID: df13e276-a67e-5cc0-9603-2bdfb4f23448',
        ':SLUG: rec-13',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${upCriteriaSha}`,
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        'Upstream verified.',
        '* DOING Complex Feature',
        ':PROPERTIES:',
        ':ID: orig-id',
        ':DEPENDS_ON: up-1',
        ':OWNER: core-team',
        ':END:',
        'Direct prose for overall verification',
        '** Criteria',
        origCriteria,
        '** Evidences',
        '*** [FAIL] 2026-12-03T00:05:00.000Z First pass attempt failed',
        ':PROPERTIES:',
        ':ID: 346f51a2-1cf1-5ec5-9288-ec52e1ab4ca9',
        ':SLUG: rec-14',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-03T00:05:00.000Z',
        ':END:',
        'First pass attempt failed.',
        '** Historical Evidence',
        'Preserved audit note',
        '** Notes',
        'Keep extra custom section',
        '* TODO Downstream Integration',
        ':PROPERTIES:',
        ':ID: downstream',
        ':DEPENDS_ON: orig-id',
        ':END:',
        '** Criteria',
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
    for (const id of [childIds[0], childIds[1], 'orig-id', 'downstream'] as const) {
      await applyOrgTaskMutation(filePath, { type: 'edit', taskId: `id:${id}`, driver: 'driver-1' });
      await applyOrgTaskMutation(filePath, { type: 'start', taskId: `id:${id}` });
      await applyOrgTaskMutation(filePath, { type: 'submit', taskId: `id:${id}` });
      await applyOrgTaskMutation(filePath, { type: 'accept', taskId: `id:${id}`, recorder: 'tester-1' });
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
      '** Criteria',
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
      '*** Criteria',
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
        '** Criteria',
        '- Must verify all',
        '** Evidences',
        '*** [FAIL] 2026-12-03T00:00:00.000Z Keep me safe',
        ':PROPERTIES:',
        ':ID: 261cdbb0-1ad5-5a68-a3a7-b555afec8591',
        ':SLUG: rec-15',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        'Kept safe on rejection.',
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
  let tempRoot: string;
  let tempDir: string;
  let cacheDir: string;
  let sourcePath: string;
  let previousCacheDir: string | undefined;

  const expectedGraphPath = (sha: string) =>
    resolveOrgTaskGraphPaths(tempDir, sourcePath, { sourceSha256: sha }).graphPath;

  beforeEach(() => {
    tempRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-commit-graph-')));
    tempDir = path.join(tempRoot, 'change');
    cacheDir = path.join(tempRoot, 'cache');
    fs.mkdirSync(tempDir, { recursive: true });
    previousCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheDir;
    sourcePath = path.join(tempDir, 'tasks.org');
  });

  afterEach(() => {
    if (previousCacheDir === undefined) {
      delete process.env.TSPEC_CACHE_DIR;
    } else {
      process.env.TSPEC_CACHE_DIR = previousCacheDir;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const baseDoc = () => {
    const passSha = computeCriteriaSha256('Base passes');
    return [
      '#+TITLE: Tasks',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* DONE Base',
      ':PROPERTIES:',
      ':ID: base-1',
      ':END:',
      '** Criteria',
      'Base passes',
      '** Evidences',
      '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
      ':PROPERTIES:',
      ':ID: fc168a67-4ce2-507f-b3ad-c06ec123218d',
      ':SLUG: rec-16',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${passSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Base verified.',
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
  ])('$label refreshes OS-cached graph matching committed tasks.org without creating repo graph files', async ({ mutation, needsPreviewHash }) => {
    const initial = baseDoc();
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');
    const initialSha = computeOrgTaskSourceSha256(await nodeFs.readFile(sourcePath));

    const preview = planOrgTaskMutation(initial, sourcePath, mutation);
    expect(preview.changed).toBe(true);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(initial);
    await expect(nodeFs.stat(expectedGraphPath(initialSha))).rejects.toMatchObject({ code: 'ENOENT' });

    const commitRes = await applyOrgTaskMutation(sourcePath, mutation, {
      changeDir: tempDir,
      ...(needsPreviewHash ? { previewHash: preview.previewHash } : {}),
    });
    expect(commitRes.applied).toBe(true);
    expect(commitRes.changed).toBe(true);

    const committedBytes = await nodeFs.readFile(sourcePath);
    const committedSha = computeOrgTaskSourceSha256(committedBytes);
    const graphPath = expectedGraphPath(committedSha);
    expect(graphPath.startsWith(path.join(cacheDir, 'task-graph'))).toBe(true);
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
    expect(await nodeFs.readdir(tempDir)).toEqual(['tasks.org']);
  });

  it('keeps source untouched on no-op/rejection/publishSource failure, and completes writes even when OS cache fails or is unwritable', async () => {
    const initial = '\uFEFF' + baseDoc().replace(/\n/g, '\r\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');
    const seeded = await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: 'id:leaf-1',
      title: 'Seed Graph',
    });
    const stableBytes = await nodeFs.readFile(sourcePath);
    const stableGraphPath = seeded.graph!.path;
    const stableGraph = await nodeFs.readFile(stableGraphPath);

    // No-op does not rewrite source or cache.
    const noopRes = await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: 'id:leaf-1',
      title: 'Seed Graph',
    });
    expect(noopRes.applied).toBe(false);
    expect(noopRes.changed).toBe(false);
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableBytes)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(stableGraphPath), stableGraph)).toBe(0);

    // Rejected mutation (dependency conflict) leaves source and cache untouched.
    await expect(
      applyOrgTaskMutation(sourcePath, {
        type: 'edit',
        taskId: 'id:base-1',
        dependsOn: ['id:leaf-1'],
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'dependency_cycle' } });
    expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableBytes)).toBe(0);
    expect(Buffer.compare(await nodeFs.readFile(stableGraphPath), stableGraph)).toBe(0);

    // Failure during publishSource aborts commit cleanly without modifying source or leaving .tmp files.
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
    expect(Buffer.compare(await nodeFs.readFile(stableGraphPath), stableGraph)).toBe(0);
    expect(await nodeFs.readdir(tempDir)).toEqual(['tasks.org']);

    // Failure during publishGraph still commits tasks.org without warning noise, and next read rebuilds cleanly.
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
    const committedText = await nodeFs.readFile(sourcePath, 'utf-8');
    expect(committedText.startsWith('\uFEFF')).toBe(true);
    expect(committedText).toContain('\r\n');
    expect(committedText).toContain('Committed Despite Graph Failure');
    const committedSha = computeOrgTaskSourceSha256(await nodeFs.readFile(sourcePath));
    expect(committedWithRepair.graph).toEqual({
      path: expectedGraphPath(committedSha),
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
      status: 'repair_needed',
      persisted: false,
    });
    expect(await nodeFs.readdir(tempDir)).toEqual(['tasks.org']);

    const readonlyAfterCrash = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'readonly' });
    expect(readonlyAfterCrash).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: false,
    });
    const repaired = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'refresh' });
    expect(repaired).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: true,
      sourceSha256: committedSha,
    });

    // Unwritable OS cache directory never blocks task writes or reads.
    const blockerFile = path.join(tempRoot, 'cache-blocker');
    await nodeFs.writeFile(blockerFile, 'not-a-dir', 'utf-8');
    process.env.TSPEC_CACHE_DIR = blockerFile;
    const unwritableCommit = await applyOrgTaskMutation(sourcePath, {
      type: 'edit',
      taskId: 'id:leaf-1',
      title: 'Committed With Unwritable Cache',
    });
    expect(unwritableCommit.applied).toBe(true);
    expect(unwritableCommit.graph?.persisted).toBe(false);
    expect(unwritableCommit.graph?.warning).toBeUndefined();
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toContain('Committed With Unwritable Cache');
    expect(await nodeFs.readdir(tempDir)).toEqual(['tasks.org']);
  });
});

describe('OS-cached task graph refresh for status and evidence mutations', () => {
  let tempRoot: string;
  let tempDir: string;
  let cacheDir: string;
  let sourcePath: string;
  let previousCacheDir: string | undefined;

  const expectedGraphPath = (sha: string) =>
    resolveOrgTaskGraphPaths(tempDir, sourcePath, { sourceSha256: sha }).graphPath;

  beforeEach(() => {
    tempRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-org-status-graph-')));
    tempDir = path.join(tempRoot, 'change');
    cacheDir = path.join(tempRoot, 'cache');
    fs.mkdirSync(tempDir, { recursive: true });
    previousCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheDir;
    sourcePath = path.join(tempDir, 'tasks.org');
  });

  afterEach(() => {
    if (previousCacheDir === undefined) {
      delete process.env.TSPEC_CACHE_DIR;
    } else {
      process.env.TSPEC_CACHE_DIR = previousCacheDir;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  let passBlockSeq = 0;
  const makePassBlock = (headingPrefix: string, criteriaText: string, recordedAt = '2026-12-03T00:00:00.000Z') => {
    passBlockSeq += 1;
    const seq = String(passBlockSeq).padStart(2, '0');
    const sha = computeCriteriaSha256(criteriaText);
    const stars = '*'.repeat(headingPrefix.length + 1);
    return [
      `${headingPrefix} Evidences`,
      `${stars} [PASS] ${recordedAt} Verified`,
      ':PROPERTIES:',
      `:ID: 44444444-4444-4344-8344-4444000000${seq}`,
      `:SLUG: record-verified-${seq}`,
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
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Parent Alpha',
      ':PROPERTIES:',
      ':ID: parent-a',
      ':END:',
      '** TODO Ready Leaf A1',
      ':PROPERTIES:',
      ':ID: leaf-a1',
      ':END:',
      '*** Criteria',
      'A1 passes',
      `** ${activeState} Leaf A2`,
      ':PROPERTIES:',
      ':ID: leaf-a2',
      ':END:',
      '*** Criteria',
      'A2 passes',
      '',
      '* TODO Parent Beta',
      ':PROPERTIES:',
      ':ID: parent-b',
      ':END:',
      '** VERIFY Leaf B1',
      ':PROPERTIES:',
      ':ID: leaf-b1',
      ':DRIVER: driver-1',
      ':END:',
      '*** Criteria',
      'B1 passes',
      ...makePassBlock('***', 'B1 passes'),
      '* TODO Downstream Beta',
      ':PROPERTIES:',
      ':ID: down-b',
      ':DEPENDS_ON: parent-b',
      ':END:',
      '*** Criteria',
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
      '*** Criteria',
      'C1 passes',
      ...makePassBlock('***', 'C1 passes'),
      '* TODO Downstream Gamma',
      ':PROPERTIES:',
      ':ID: down-c',
      ':DEPENDS_ON: parent-c',
      ':END:',
      '*** Criteria',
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
      '*** Criteria',
      'D1 passes',
      '* TODO Downstream Delta',
      ':PROPERTIES:',
      ':ID: down-d',
      ':DEPENDS_ON: parent-d',
      ':END:',
      '*** Criteria',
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
      label: 'accept',
      includeActiveLeaf: true,
      mutation: {
        type: 'accept',
        taskId: 'id:leaf-b1',
        recorder: 'tester-1',
        recordedAt: '2026-12-03T01:30:00.000Z',
      },
      assertGraph: (graph, committedText) => {
        expect(committedText).toContain('** DONE Leaf B1\n');
        expect(committedText).toContain(':RECORDER: tester-1');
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
        expect(downD?.entry.ready).toBe(true);
        expect(downD?.entry.blockedBy.some((b) => b.dependencyId === 'parent-d')).toBe(false);
        expect(graphRaw).not.toContain('CANCEL_PROSE_SECRET_REASON');
      },
    },
  ])('$label refreshes OS-cached graph matching committed tasks.org while leaving preview non-writing', async ({
    includeActiveLeaf,
    mutation,
    assertGraph,
  }) => {
    const initial = buildStatusFixture({ includeActiveLeaf });
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');
    const initialSha = computeOrgTaskSourceSha256(await nodeFs.readFile(sourcePath));

    const preview = planOrgTaskMutation(initial, sourcePath, mutation);
    expect(preview.changed).toBe(true);
    expect(await nodeFs.readFile(sourcePath, 'utf-8')).toBe(initial);
    await expect(nodeFs.stat(expectedGraphPath(initialSha))).rejects.toMatchObject({ code: 'ENOENT' });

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
    const graphPath = expectedGraphPath(committedSha);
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
    expect(await nodeFs.readdir(tempDir)).toEqual(['tasks.org']);
  });

  it('tracks evidence append -> done -> reopen -> fresh pass recovery -> reopen --continue -> cancel in OS-cached graph', async () => {
    const initial = [
      '#+TITLE: Lifecycle Tasks',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: p1',
      ':END:',
      '** TODO Work Leaf',
      ':PROPERTIES:',
      ':ID: a1',
      ':DRIVER: driver-1',
      ':END:',
      '*** Criteria',
      '- Ship feature cleanly',
      '* TODO Downstream Leaf',
      ':PROPERTIES:',
      ':ID: b1',
      ':DEPENDS_ON: p1',
      ':END:',
      '*** Criteria',
      '- Consume p1 delivery',
      '',
    ].join('\n');
    await nodeFs.writeFile(sourcePath, initial, 'utf-8');

    const readValidatedGraph = async () => {
      const bytes = await nodeFs.readFile(sourcePath);
      const sha = computeOrgTaskSourceSha256(bytes);
      const validated = validatePersistedOrgTaskGraph(
        await nodeFs.readFile(expectedGraphPath(sha), 'utf-8'),
        {
          sourcePath: 'tasks.org',
          sourceSha256: sha,
        }
      );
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

    // Submission and independent acceptance deliver parent p1 and unblock downstream b1.
    await applyOrgTaskMutation(sourcePath, { type: 'submit', taskId: 'id:a1' });
    await applyOrgTaskMutation(sourcePath, {
      type: 'accept',
      taskId: 'id:a1',
      recorder: 'tester-1',
      recordedAt: '2026-12-03T04:06:00.000Z',
    });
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

    // Recover by re-starting, submitting to VERIFY, and accepting with a fresh recorder.
    await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:a1' });
    await applyOrgTaskMutation(sourcePath, { type: 'submit', taskId: 'id:a1' });
    await applyOrgTaskMutation(sourcePath, {
      type: 'accept',
      taskId: 'id:a1',
      recorder: 'tester-1',
      recordedAt: '2026-12-03T04:15:00.000Z',
    });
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

    // Cancel closes parent p1 without delivery so b1 remains blocked.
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

  it('keeps source and cache untouched on no-op/rejected status writes and handles commit failure recovery without replay', async () => {
    await nodeFs.writeFile(
      sourcePath,
      buildStatusFixture({ includeActiveLeaf: true }).replace('* TODO Parent Gamma', '* DONE Parent Gamma'),
      'utf-8'
    );
    const seeded = await applyOrgTaskMutation(sourcePath, { type: 'start', taskId: 'id:leaf-a1' });

    const stableSource = await nodeFs.readFile(sourcePath);
    const stableGraphPath = seeded.graph!.path;
    const stableGraph = await nodeFs.readFile(stableGraphPath);

    // Idempotent no-ops: start on DOING, start-next when active.
    for (const noopMutation of [
      { type: 'start', taskId: 'id:leaf-a1' } as const,
      { type: 'start-next' } as const,
    ]) {
      const res = await applyOrgTaskMutation(sourcePath, noopMutation);
      expect(res.applied).toBe(false);
      expect(res.changed).toBe(false);
      expect(Buffer.compare(await nodeFs.readFile(sourcePath), stableSource)).toBe(0);
      expect(Buffer.compare(await nodeFs.readFile(stableGraphPath), stableGraph)).toBe(0);
    }

    // Rejections leave both files unchanged.
    await expect(
      applyOrgTaskMutation(sourcePath, { type: 'accept', taskId: 'id:leaf-a2', recorder: 'tester-1' })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_verify' } });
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
    expect(Buffer.compare(await nodeFs.readFile(stableGraphPath), stableGraph)).toBe(0);

    // publishSource failure leaves source unchanged and cleans up temp files.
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
    expect(Buffer.compare(await nodeFs.readFile(stableGraphPath), stableGraph)).toBe(0);
    expect(await nodeFs.readdir(tempDir)).toEqual(['tasks.org']);

    // publishGraph failure after committed reopen --continue returns applied:true + repair_needed without replaying or warning noise.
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
      path: expectedGraphPath(committedSha),
      sourcePath: 'tasks.org',
      sourceSha256: committedSha,
      status: 'repair_needed',
      persisted: false,
    });
    const committedText = committedBytes.toString('utf-8');
    expect(committedText).toContain('** DOING Leaf C1\n');
    expect(committedText.match(/\*\*\*\* \[REOPENED\]/g)).toHaveLength(1);
    expect(await nodeFs.readdir(tempDir)).toEqual(['tasks.org']);

    // Next refresh rebuilds matching graph cleanly without duplicating the reopened record.
    const rebuilt = await loadOrgTaskGraph({ changeDir: tempDir, sourcePath, mode: 'refresh' });
    expect(rebuilt).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: true,
      sourceSha256: committedSha,
    });
    if (rebuilt.missing) throw new Error('expected non-missing');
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

describe('org-task-editor (workflow-v1 dispatch claim of preflight-approved subsets)', () => {
  let tempRoot: string;
  let tempDir: string;
  let cacheDir: string;
  let sourcePath: string;
  let previousCacheDir: string | undefined;

  const expectedGraphPath = (sha: string) =>
    resolveOrgTaskGraphPaths(tempDir, sourcePath, { sourceSha256: sha }).graphPath;

  beforeEach(() => {
    tempRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-claim-')));
    tempDir = path.join(tempRoot, 'change');
    cacheDir = path.join(tempRoot, 'cache');
    fs.mkdirSync(tempDir, { recursive: true });
    previousCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheDir;
    sourcePath = path.join(tempDir, 'tasks.org');
  });

  afterEach(() => {
    if (previousCacheDir === undefined) {
      delete process.env.TSPEC_CACHE_DIR;
    } else {
      process.env.TSPEC_CACHE_DIR = previousCacheDir;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const CLAIM_FIXTURE = [
    '#+TITLE: Claim',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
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
    '*** Criteria',
    '- First leaf passes',
    '** TODO Second leaf',
    ':PROPERTIES:',
    ':ID: leaf-a2',
    ':END:',
    '*** Criteria',
    '- Second leaf passes',
    '** DONE Finished leaf',
    ':PROPERTIES:',
    ':ID: leaf-done',
    ':END:',
    '*** Criteria',
    '- Finished earlier',
    '* TODO Unselected leaf',
    ':PROPERTIES:',
    ':ID: leaf-out',
    ':END:',
    '*** Criteria',
    '- Never selected',
    '* TODO Downstream',
    ':PROPERTIES:',
    ':ID: downstream',
    ':DEPENDS_ON: scope',
    ':END:',
    '*** Criteria',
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
    const beforeGraphPath = expectedGraphPath(computeOrgTaskSourceSha256(beforeSource));
    const beforeGraph = await nodeFs.readFile(beforeGraphPath);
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
    expect(Buffer.compare(await nodeFs.readFile(beforeGraphPath), beforeGraph)).toBe(0);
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
    const validated = validatePersistedOrgTaskGraph(
      await nodeFs.readFile(expectedGraphPath(committedSha), 'utf-8'),
      {
        sourcePath: 'tasks.org',
        sourceSha256: committedSha,
      }
    );
    expect(validated.valid).toBe(true);
    if (!validated.valid) throw new Error(validated.message);
    expect(
      validated.graph.nodes.filter((node) => node.state === 'DOING').map((node) => node.taskId)
    ).toEqual(['scope', 'leaf-a1']);
    expect(await nodeFs.readdir(tempDir)).toEqual(['tasks.org']);
  });

  it('reports a repeated claim as already claimed and never rewrites the source or cache', async () => {
    const preClaimHash = await seedFixture();
    const first = await applyOrgTaskMutation(sourcePath, claim(['leaf-a1'], preClaimHash));
    expect(first.applied).toBe(true);
    const claimedSource = await nodeFs.readFile(sourcePath);
    const claimedGraphPath = expectedGraphPath(computeOrgTaskSourceSha256(claimedSource));
    const claimedGraph = await nodeFs.readFile(claimedGraphPath);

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
    expect(Buffer.compare(await nodeFs.readFile(claimedGraphPath), claimedGraph)).toBe(0);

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
    const preClaimGraphPath = expectedGraphPath(preflightHash);
    const preClaimGraph = await nodeFs.readFile(preClaimGraphPath);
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
    expect(Buffer.compare(await nodeFs.readFile(preClaimGraphPath), preClaimGraph)).toBe(0);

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
    expect(Buffer.compare(await nodeFs.readFile(preClaimGraphPath), preClaimGraph)).toBe(0);
  });

  it('commits source and refreshes OS cache together and reports repair_needed without replaying when cache publish fails', async () => {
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
      invalidationReason: 'missing',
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
    expect(await nodeFs.readdir(tempDir)).toEqual(['tasks.org']);
  });
});

describe('org-task-editor (batch transactions)', () => {
  let tempRoot: string;
  let tempDir: string;
  let cacheDir: string;
  let previousCacheDir: string | undefined;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-org-batch-'));
    tempDir = path.join(tempRoot, 'change');
    cacheDir = path.join(tempRoot, 'cache');
    fs.mkdirSync(tempDir, { recursive: true });
    previousCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheDir;
  });

  afterEach(() => {
    if (previousCacheDir === undefined) {
      delete process.env.TSPEC_CACHE_DIR;
    } else {
      process.env.TSPEC_CACHE_DIR = previousCacheDir;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const BATCH_HEADER = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  function leaf(id: string, state: string, extra: string[] = []): string[] {
    return [
      `* ${state} ${id} title`,
      ':PROPERTIES:',
      `:ID: ${id}`,
      ...extra,
      ':END:',
      `** Criteria`,
      `- ${id} met`,
      '',
    ];
  }

  const threeReadyLeaves = [
    BATCH_HEADER,
    ...leaf('leaf-a', 'TODO'),
    ...leaf('leaf-b', 'TODO'),
    ...leaf('leaf-c', 'TODO'),
  ].join('\n');

  it('applies three stable-identity changes on one snapshot and commits once', async () => {
    const filePath = path.join(tempDir, 'tasks.org');
    await nodeFs.writeFile(filePath, threeReadyLeaves, 'utf-8');

    const request = {
      action: 'start' as const,
      taskIds: ['id:leaf-a', 'id:leaf-b', 'id:leaf-c'],
    };
    const plan = planOrgTaskBatch(threeReadyLeaves, filePath, request);

    expect(plan.applied).toBe(true);
    expect(plan.error).toBeUndefined();
    expect(plan.changed).toBe(true);
    expect(plan.items.map((item) => item.status)).toEqual(['applied', 'applied', 'applied']);
    expect(plan.items.map((item) => item.orgId)).toEqual(['leaf-a', 'leaf-b', 'leaf-c']);
    expect(plan.items.every((item) => item.position !== undefined)).toBe(true);
    // One chained snapshot: both the single nextContent and a single diff.
    expect(plan.nextContent.match(/^\* DOING /gm)?.length).toBe(3);
    expect(plan.nextContent.match(/^\* TODO /gm)).toBeNull();
    expect(plan.preview.match(/^--- a\/tasks\.org$/gm)?.length).toBe(1);
    expect(Object.keys(plan).filter((key) => key.toLowerCase().endsWith('content'))).toEqual([
      'nextContent',
    ]);
    expect(plan.previewHash).toBe(computeOrgTaskBatchPreviewHash(plan.snapshotHash, request));

    const committed = await applyOrgTaskBatch(filePath, request, {
      previewHash: plan.previewHash,
      changeDir: tempDir,
    });
    expect(committed.applied).toBe(true);
    expect(committed.changed).toBe(true);
    expect(committed.graph).toMatchObject({ status: 'refreshed', persisted: true });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(plan.nextContent);
  });

  it('abandons the whole batch byte-for-byte when one item fails its gate', async () => {
    const filePath = path.join(tempDir, 'tasks.org');
    const content = [
      BATCH_HEADER,
      ...leaf('leaf-a', 'TODO'),
      ...leaf('leaf-x', 'TODO'),
      ...leaf('leaf-b', 'TODO', [':DEPENDS_ON: leaf-x']),
      ...leaf('leaf-c', 'TODO'),
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');
    const rawBytes = await nodeFs.readFile(filePath);

    const plan = planOrgTaskBatch(content, filePath, {
      action: 'start',
      taskIds: ['id:leaf-a', 'id:leaf-b', 'id:leaf-c'],
    });
    expect(plan.applied).toBe(false);
    expect(plan.changed).toBe(false);
    expect(plan.nextContent).toBe(content);
    expect(plan.preview).toBe('');
    expect(plan.items.map((item) => item.status)).toEqual(['applied', 'rejected', 'applied']);
    const rejected = plan.items[1];
    expect(rejected).toMatchObject({
      orgId: 'leaf-b',
      code: 'unsatisfied_dependency',
    });
    expect(rejected.reason).toContain('unfinished prerequisites');
    expect(rejected.fix).toBeUndefined();
    expect(plan.error?.code).toBe('unsatisfied_dependency');
    expect(plan.error?.message).toContain('nothing was written');
    expect(plan.error?.message.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(1);

    let thrown: unknown;
    try {
      throwIfOrgTaskBatchRejected(plan);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(OrgTaskEditError);
    expect((thrown as OrgTaskEditError).diagnostic.code).toBe('unsatisfied_dependency');

    // Committing the rejected batch is a no-op write: bytes and graph untouched.
    const committed = await applyOrgTaskBatch(filePath, {
      action: 'start',
      taskIds: ['id:leaf-a', 'id:leaf-b', 'id:leaf-c'],
    });
    expect(committed.applied).toBe(false);
    expect(committed.changed).toBe(false);
    expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);
    expect((await nodeFs.readdir(tempDir)).sort()).toEqual(['tasks.org']);
  });

  it('rejects position selectors during planning without reading or rewriting the task file', async () => {
    const filePath = path.join(tempDir, 'tasks.org');
    await nodeFs.writeFile(filePath, threeReadyLeaves, 'utf-8');
    const rawBytes = await nodeFs.readFile(filePath);

    expect(() =>
      planOrgTaskBatch(threeReadyLeaves, filePath, { action: 'start', taskIds: ['1', 'id:leaf-a'] })
    ).toThrow(
      expect.objectContaining({
        name: 'OrgTaskEditError',
        diagnostic: expect.objectContaining({ code: 'batch_position_selector_rejected' }),
      })
    );
    expect(() =>
      planOrgTaskBatch(threeReadyLeaves, filePath, { action: 'start', taskIds: ['1.1'] })
    ).toThrow(expect.objectContaining({ diagnostic: expect.objectContaining({ code: 'batch_position_selector_rejected' }) }));

    await expect(
      applyOrgTaskBatch(filePath, { action: 'start', taskIds: ['1.1'] })
    ).rejects.toMatchObject({
      name: 'OrgTaskEditError',
      diagnostic: { code: 'batch_position_selector_rejected' },
    });
    expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);
    expect((await nodeFs.readdir(tempDir)).sort()).toEqual(['tasks.org']);
  });

  it('shares one preview hash between batch preview and apply and rejects concurrent drift', async () => {
    const filePath = path.join(tempDir, 'tasks.org');
    await nodeFs.writeFile(filePath, threeReadyLeaves, 'utf-8');

    const request = { action: 'start' as const, taskIds: ['id:leaf-a', 'id:leaf-b'] };
    const preview = planOrgTaskBatch(threeReadyLeaves, filePath, request);
    expect(preview.previewHash).toHaveLength(64);

    // Same hash with different parameters is a mismatch, not a partial apply.
    await expect(
      applyOrgTaskBatch(
        filePath,
        { action: 'start', taskIds: ['id:leaf-a', 'id:leaf-b', 'id:leaf-c'] },
        { previewHash: preview.previewHash }
      )
    ).rejects.toMatchObject({ diagnostic: { code: 'preview_hash_mismatch' } });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(threeReadyLeaves);

    // Concurrent file drift between preview and apply is rejected the same way.
    const drifted = threeReadyLeaves + '# concurrent note\n';
    await nodeFs.writeFile(filePath, drifted, 'utf-8');
    await expect(
      applyOrgTaskBatch(filePath, request, { previewHash: preview.previewHash })
    ).rejects.toMatchObject({ diagnostic: { code: 'preview_hash_mismatch' } });
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(drifted);

    // Re-previewing the drifted file yields a fresh hash that applies cleanly.
    const refreshed = planOrgTaskBatch(drifted, filePath, request);
    expect(refreshed.previewHash).not.toBe(preview.previewHash);
    const committed = await applyOrgTaskBatch(filePath, request, {
      previewHash: refreshed.previewHash,
      changeDir: tempDir,
    });
    expect(committed.applied).toBe(true);
    expect(await nodeFs.readFile(filePath, 'utf-8')).toBe(refreshed.nextContent);
  });

  it('rejects the removed batch done action without writing', async () => {
    const filePath = path.join(tempDir, 'tasks.org');
    const content = [
      BATCH_HEADER,
      ...leaf('leaf-a', 'DOING'),
      ...leaf('leaf-b', 'DOING', [':DEPENDS_ON: leaf-a']),
    ].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');
    const rawBytes = await nodeFs.readFile(filePath);

    expect(() =>
      planOrgTaskBatch(content, filePath, { action: 'done' as never, taskIds: ['id:leaf-a'] })
    ).toThrow("Invalid batch action 'done': expected start, cancel, or abort.");
    expect(Buffer.compare(await nodeFs.readFile(filePath), rawBytes)).toBe(0);
  });

  it('reports already-satisfied members as skipped while still committing the rest', async () => {
    const filePath = path.join(tempDir, 'tasks.org');
    const content = [BATCH_HEADER, ...leaf('leaf-a', 'DOING'), ...leaf('leaf-b', 'TODO')].join('\n');
    await nodeFs.writeFile(filePath, content, 'utf-8');

    const plan = planOrgTaskBatch(content, filePath, {
      action: 'start',
      taskIds: ['id:leaf-a', 'id:leaf-b'],
    });
    expect(plan.applied).toBe(true);
    expect(plan.items.map((item) => item.status)).toEqual(['skipped', 'applied']);
    expect(plan.details.changedTaskIds).toEqual(['leaf-b']);
    expect(plan.nextContent.match(/^\* DOING /gm)?.length).toBe(2);
  });
});
