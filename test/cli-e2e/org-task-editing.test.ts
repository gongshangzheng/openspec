import { expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { runCLI } from '../helpers/run-cli.js';

it('completes the cross-platform Org task editing journey from nested cwd and --store without affecting Markdown', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-edit-e2e-'));
  const nested = path.join(root, 'packages', 'feature');
  const outsideCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-edit-outside-'));
  const storeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-edit-store-'));
  const xdgConfig = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-edit-xdg-cfg-'));
  const xdgData = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-edit-xdg-data-'));

  const sharedEnv = {
    XDG_CONFIG_HOME: xdgConfig,
    XDG_DATA_HOME: xdgData,
  };

  const runJson = async (args: string[], cwd = nested, env?: NodeJS.ProcessEnv) => {
    const res = await runCLI([...args, '--json'], { cwd, env: { ...sharedEnv, ...env } });
    expect(res.exitCode, `${args.join(' ')}\n${res.stdout}\n${res.stderr}`).toBe(0);
    return JSON.parse(res.stdout);
  };

  const confirmMutation = async (args: string[], cwd = nested) => {
    const preview = await runJson([...args, '--preview'], cwd);
    expect(preview.preview).toBe(true);
    expect(preview.applied).toBe(false);
    const applied = await runJson(
      [...args, '--preview-hash', preview.previewHash],
      cwd
    );
    expect(applied.applied).toBe(true);
    return applied;
  };

  try {
    expect((await runCLI(['init', '--tools', 'none'], { cwd: root, env: sharedEnv })).exitCode).toBe(0);
    await fs.mkdir(nested, { recursive: true });

    const mdChange = (await runJson(['new', 'change', 'md-change'], root)).change;
    const mdTasksPath = path.join(mdChange.path, 'tasks.md');
    await fs.writeFile(mdTasksPath, '- [ ] Markdown item\n', 'utf-8');

    const orgChange = (
      await runJson(['new', 'change', 'org-change', '--schema', 'spec-driven-org'], root)
    ).change;
    const templates = await runJson(['templates', '--schema', 'spec-driven-org'], root);
    const templateContent = await fs.readFile(templates.tasks.path, 'utf-8');
    expect(templateContent).toMatch(/^#\+STARTUP: num\r?$/m);
    expect(templateContent).toMatch(/^#\+OPENSPEC_TASK_MODEL: leaf-v1\r?$/m);
    expect(templateContent).toMatch(/^#\+TODO: TODO DOING WAITING \| DONE CANCELLED ABORTED\r?$/m);
    expect(templateContent).toMatch(/^\* TODO Deployment\r?\n:PROPERTIES:\r?\n:ID: [a-f0-9-]{36}\r?\n:END:\r?\n[^\n*]+\r?\n\r?\n\*\* TODO /m);
    expect(templateContent).toMatch(/^:ID: [a-f0-9-]{36}\r?$/m);
    expect(templateContent).not.toContain(':TASK_ID:');
    expect(templateContent).not.toMatch(/^\*+ Description\r?$/m);
    expect(templateContent).toMatch(/^\*\*\* Acceptance Criteria\r?$/m);
    const parsedTemplate = parseOrgTasksDocument(templateContent, templates.tasks.path);
    expect(parsedTemplate.taskModel).toBe('leaf-v1');
    expect(parsedTemplate.tasks).toHaveLength(3);
    expect(await fs.readFile(templates.tasks.path, 'utf-8')).toBe(templateContent);

    // Write CRLF + UTF-8 BOM fixture scaffolded with leaf-v1.
    const orgTasksPath = path.join(orgChange.path, 'tasks.org');
    const crlfBomInitial =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Build',
        ':PROPERTIES:',
        ':ID: build',
        ':END:',
        '** DONE Bootstrap environment',
        ':PROPERTIES:',
        ':ID: bootstrap',
        ':END:',
        'Setup workspace with ~pnpm~.',
        '*** Acceptance Criteria',
        'Environment ready.',
        '*** Evidence',
        '**** [PASS] 2026-12-03T00:00:00.000Z Checked on runner',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${computeCriteriaSha256('Environment ready.')}`,
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        '  passed',
        '',
        '** TODO Build module',
        ':PROPERTIES:',
        ':ID: module',
        ':DEPENDS_ON: bootstrap',
        ':END:',
        'Build *core* module.',
        '*** Acceptance Criteria',
        'Core builds.',
        '*** Evidence',
        '**** [FAIL] 2026-12-03T00:00:00.000Z Pending review',
        ':PROPERTIES:',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        '  draft log',
        '',
        '** TODO Extra cleanup',
        ':PROPERTIES:',
        ':ID: cleanup',
        ':END:',
        'Temporary item.',
        '*** Acceptance Criteria',
        'Clean.',
        '',
        '* TODO Verify',
        ':PROPERTIES:',
        ':ID: verify',
        ':END:',
        '** TODO Integration',
        ':PROPERTIES:',
        ':ID: integration',
        ':END:',
        '*** TODO Verify integration',
        ':PROPERTIES:',
        ':ID: verify-int',
        ':DEPENDS_ON: module',
        ':END:',
        'Run E2E.',
        '*** Acceptance Criteria',
        'All green.',
        '',
      ].join('\r\n');
    await fs.writeFile(orgTasksPath, crlfBomInitial, 'utf-8');

    // 1. Create a task inside Build (from nested cwd).
    const createdLint = await confirmMutation([
      'task',
      'create',
      '--change',
      'org-change',
      '--id',
      '1.4',
      '--title',
      'Lint module',
      '--description',
      'Run linter.',
      '--criteria',
      'Zero warnings.',
      '--depends-on',
      'id:bootstrap',
    ]);
    const lintOrgId = String(createdLint.details.orgId);

    // 2. Edit text without losing DONE state or evidence.
    await runJson([
      'task',
      'edit',
      'id:bootstrap',
      '--change',
      'org-change',
      '--title',
      'Bootstrap build environment',
    ]);
    const shown10 = (
      await runJson(['task', 'show', 'id:bootstrap', '--change', 'org-change', '--sections', 'all'])
    ).task;
    expect(shown10.state).toBe('DONE');
    expect(shown10.sourcePath).toBe(fsSync.realpathSync.native(orgTasksPath));
    expect(shown10.evidence).toContain('Checked on runner');

    // 3. Protected remove rejects DONE, evidence-bearing, and referenced tasks without mutating disk.
    const beforeProtectedRemove = await fs.readFile(orgTasksPath, 'utf-8');
    for (const protectedId of ['id:bootstrap', 'id:module']) {
      const res = await runCLI(['task', 'remove', protectedId, '--change', 'org-change', '--preview', '--json'], {
        cwd: nested,
        env: sharedEnv,
      });
      expect(res.exitCode).toBe(1);
    }
    expect(await fs.readFile(orgTasksPath, 'utf-8')).toBe(beforeProtectedRemove);

    // Remove isolated TODO task 1.3 (id:cleanup) after preview + confirm.
    await confirmMutation(['task', 'remove', 'id:cleanup', '--change', 'org-change']);

    // 4. Non-continuous reorder in Build: [bootstrap, module, lint] -> select (lint, module) -> [bootstrap, lint, module]
    const beforeConflict = await fs.readFile(orgTasksPath, 'utf-8');
    const conflictRes = await runCLI(
      ['task', 'reorder', 'id:module', 'id:bootstrap', '--change', 'org-change', '--preview', '--json'],
      { cwd: nested, env: sharedEnv }
    );
    expect(conflictRes.exitCode).toBe(1);
    expect(JSON.parse(conflictRes.stdout).status[0].code).toBe('dependency_conflict');
    expect(await fs.readFile(orgTasksPath, 'utf-8')).toBe(beforeConflict);

    await confirmMutation(['task', 'reorder', `id:${lintOrgId}`, 'id:module', '--change', 'org-change']);

    // 5. Cross-parent move of lint into Verify/Integration (before verify-int).
    await confirmMutation([
      'task',
      'move',
      `id:${lintOrgId}`,
      '--change',
      'org-change',
      '--before',
      'id:verify-int',
    ]);

    // 6. Split id:module (which has criteria + historical evidence) into children with explicit acceptance leaf.
    const splitRes = await confirmMutation([
      'task',
      'split',
      'id:module',
      '--change',
      'org-change',
      '--mode',
      'children',
      '--into',
      JSON.stringify({ id: 'module-a', title: 'Build parser', criteria: 'Parser ready.' }),
      '--into',
      JSON.stringify({ id: 'module-b', title: 'Build serializer', criteria: 'Serializer ready.', dependsOn: ['module-a'] }),
    ]);
    const [partAId, partBId] = splitRes.details.newTaskIds as [string, string];

    const finalList = (await runJson(['task', 'list', '--change', 'org-change'])).tasks;
    expect(finalList.map((t: { orgId: string }) => t.orgId)).toEqual([
      'build',
      'bootstrap',
      splitRes.details.parentTaskId,
      partAId,
      partBId,
      'module',
      'verify',
      'integration',
      lintOrgId,
      'verify-int',
    ]);

    const shownVerifyInt = (await runJson(['task', 'show', 'id:verify-int', '--change', 'org-change'])).task;
    expect(shownVerifyInt.dependencyTasks).toEqual([expect.objectContaining({ orgId: 'module' })]);

    // 7. Verify next task selection selects earliest ready leaf in document order.
    expect((await runJson(['task', 'next', '--change', 'org-change'])).next).toMatchObject({
      state: 'ready',
      orgId: partAId,
    });

    // Verify BOM & CRLF preserved and zero tasks.md projection created.
    const finalBytes = await fs.readFile(orgTasksPath, 'utf-8');
    expect(finalBytes.startsWith('\uFEFF#+TITLE: Tasks\r\n')).toBe(true);
    expect(finalBytes).toContain('\r\n');
    expect(finalBytes).not.toMatch(/[^\r]\n/);
    await expect(fs.stat(path.join(orgChange.path, 'tasks.md'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await fs.readFile(mdTasksPath, 'utf-8')).toBe('- [ ] Markdown item\n');

    // 8. Verify --store cross-directory writes from an unrelated cwd.
    expect(
      (
        await runCLI(
          ['store', 'setup', 'orgstore', '--path', storeRoot, '--no-init-git', '--json'],
          { cwd: outsideCwd, env: sharedEnv }
        )
      ).exitCode
    ).toBe(0);
    const storeChange = (
      await runJson(
        ['new', 'change', 'remote-org', '--schema', 'spec-driven-org', '--store', 'orgstore'],
        outsideCwd
      )
    ).change;
    const storeTasksPath = path.join(storeChange.path, 'tasks.org');
    await fs.writeFile(
      storeTasksPath,
      [
        '#+TITLE: Tasks',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Root Leaf',
        ':PROPERTIES:',
        ':ID: root-1',
        ':END:',
        '** Acceptance Criteria',
        'Done',
        '',
      ].join('\n'),
      'utf-8'
    );
    await confirmMutation(
      [
        'task',
        'create',
        '--change',
        'remote-org',
        '--id',
        '2',
        '--title',
        'Store task',
        '--depends-on',
        'id:root-1',
        '--store',
        'orgstore',
      ],
      outsideCwd
    );
    const storeList = (
      await runJson(['task', 'list', '--change', 'remote-org', '--store', 'orgstore'], outsideCwd)
    ).tasks;
    expect(storeList.map((t: { position: string }) => t.position)).toEqual(['1', '2']);
    expect(await fs.readFile(storeTasksPath, 'utf-8')).toMatch(/^\* TODO Store task\r?$/m);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outsideCwd, { recursive: true, force: true });
    await fs.rm(storeRoot, { recursive: true, force: true });
    await fs.rm(xdgConfig, { recursive: true, force: true });
    await fs.rm(xdgData, { recursive: true, force: true });
  }
}, 90_000);

it('creates a brand-new spec-driven-org change with Day-0 check-id/create using leaf-v1 while rejecting legacy tasks', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-day0-e2e-'));
  const xdgConfig = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-day0-cfg-'));
  const xdgData = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-day0-data-'));
  const sharedEnv = { XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData };

  const runJson = async (args: string[]) => {
    const res = await runCLI([...args, '--json'], { cwd: root, env: sharedEnv });
    expect(res.exitCode, `${args.join(' ')}\n${res.stdout}\n${res.stderr}`).toBe(0);
    return JSON.parse(res.stdout);
  };

  try {
    expect((await runCLI(['init', '--tools', 'none'], { cwd: root, env: sharedEnv })).exitCode).toBe(0);
    const freshChange = (await runJson(['new', 'change', 'fresh-org', '--schema', 'spec-driven-org'])).change;
    const freshTasksPath = path.join(freshChange.path, 'tasks.org');

    const initialList = await runJson(['list']);
    expect(initialList.changes).toEqual([
      expect.objectContaining({ name: 'fresh-org', completedTasks: 0, totalTasks: 0, status: 'no-tasks' }),
    ]);
    const initialStatus = await runJson(['status', '--change', 'fresh-org']);
    expect(initialStatus.schemaName).toBe('spec-driven-org');

    const initialCheck = await runJson(['task', 'check-id', '1', '--change', 'fresh-org']);
    expect(initialCheck).toMatchObject({ valid: true, position: '1' });
    expect(initialCheck.parentPosition).toBeUndefined();
    await expect(fs.stat(freshTasksPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const createParentPreview = await runJson([
      'task',
      'create',
      '--change',
      'fresh-org',
      '--id',
      '1',
      '--title',
      'Rollout phase',
      '--description',
      'Coordinate delivery scope.',
      '--preview',
    ]);
    const createParentApplied = await runJson([
      'task',
      'create',
      '--change',
      'fresh-org',
      '--id',
      '1',
      '--title',
      'Rollout phase',
      '--description',
      'Coordinate delivery scope.',
      '--preview-hash',
      createParentPreview.previewHash,
    ]);
    expect(createParentApplied.applied).toBe(true);

    const childCheck = await runJson(['task', 'check-id', '1.1', '--change', 'fresh-org']);
    expect(childCheck).toMatchObject({ valid: true, position: '1.1', parentPosition: '1' });
    const createLeafPreview = await runJson([
      'task',
      'create',
      '--change',
      'fresh-org',
      '--id',
      '1.1',
      '--title',
      'Ship CLI update',
      '--description',
      'Implement Day-0 behavior.',
      '--criteria',
      'Tests pass',
      '--preview',
    ]);
    const createLeafApplied = await runJson([
      'task',
      'create',
      '--change',
      'fresh-org',
      '--id',
      '1.1',
      '--title',
      'Ship CLI update',
      '--description',
      'Implement Day-0 behavior.',
      '--criteria',
      'Tests pass',
      '--preview-hash',
      createLeafPreview.previewHash,
    ]);
    expect(createLeafApplied.applied).toBe(true);

    const generatedBytes = await fs.readFile(freshTasksPath, 'utf-8');
    expect(generatedBytes).toContain('#+OPENSPEC_TASK_MODEL: leaf-v1\n');
    expect(generatedBytes).toContain('#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED\n');
    expect(generatedBytes).toContain('\nImplement Day-0 behavior.\n*** Acceptance Criteria\nTests pass');
    expect(generatedBytes).not.toMatch(/^\*+ Description$/m);
    expect(parseOrgTasksDocument(generatedBytes, freshTasksPath).tasks).toHaveLength(2);

    expect((await runJson(['list'])).changes).toEqual([
      expect.objectContaining({ name: 'fresh-org', completedTasks: 0, totalTasks: 1, status: 'in-progress' }),
    ]);
    expect((await runJson(['status', '--change', 'fresh-org'])).schemaName).toBe('spec-driven-org');
    expect((await runJson(['task', 'next', '--change', 'fresh-org'])).next).toMatchObject({
      state: 'ready',
      position: '1.1',
    });

    // Legacy tasks.org in the same repo stays rejected on task commands without auto-migration.
    const legacyChange = (await runJson(['new', 'change', 'legacy-org', '--schema', 'spec-driven-org'])).change;
    const legacyTasksPath = path.join(legacyChange.path, 'tasks.org');
    const legacyRaw = '* Tasks\n** TODO Legacy item\n:PROPERTIES:\n:TASK_ID: 1.1\n:END:\n';
    await fs.writeFile(legacyTasksPath, legacyRaw, 'utf-8');

    for (const args of [
      ['task', 'list', '--change', 'legacy-org'],
      ['task', 'check-id', '1', '--change', 'legacy-org'],
      ['task', 'create', '--change', 'legacy-org', '--id', '1', '--title', 'Nope'],
    ]) {
      const res = await runCLI(args, { cwd: root, env: sharedEnv });
      expect(res.exitCode, `${args.join(' ')} unexpectedly succeeded`).not.toBe(0);
      expect(res.stdout + res.stderr).toContain('missing #+OPENSPEC_TASK_MODEL: leaf-v1 declaration');
    }
    expect(await fs.readFile(legacyTasksPath, 'utf-8')).toBe(legacyRaw);

    const mixedList = await runJson(['list', '--sort', 'name']);
    expect(mixedList.changes).toMatchObject([
      { name: 'fresh-org', completedTasks: 0, totalTasks: 1, status: 'in-progress' },
      { name: 'legacy-org', completedTasks: 0, totalTasks: 0, status: 'invalid-tasks' },
    ]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(xdgConfig, { recursive: true, force: true });
    await fs.rm(xdgData, { recursive: true, force: true });
  }
}, 90_000);

it('returns a DOING leaf to TODO through task unstart with preview, force, and JSON auditing', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-unstart-e2e-'));
  const changeDir = path.join(root, 'openspec', 'changes', 'demo');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(root, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  await fs.writeFile(
    path.join(changeDir, 'tasks.org'),
    [
      '#+TITLE: Tasks',
      '#+STARTUP: num',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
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
    ].join('\n'),
    'utf-8'
  );

  try {
    const refused = await runCLI(
      ['task', 'unstart', 'id:leaf-1', '--change', 'demo', '--reason', 'orch run ended', '--json'],
      { cwd: root }
    );
    expect(refused.exitCode).toBe(1);
    expect(refused.stdout).toContain('task_in_progress');

    const preview = await runCLI(
      [
        'task',
        'unstart',
        'id:leaf-1',
        '--change',
        'demo',
        '--reason',
        'orch run ended',
        '--force',
        '--preview',
        '--json',
      ],
      { cwd: root }
    );
    expect(preview.exitCode, preview.stdout + preview.stderr).toBe(0);
    const previewJson = JSON.parse(preview.stdout);
    expect(previewJson.preview).toBe(true);
    expect(previewJson.details).toMatchObject({ state: 'TODO', fromState: 'DOING', force: true });

    const applied = await runCLI(
      [
        'task',
        'unstart',
        'id:leaf-1',
        '--change',
        'demo',
        '--reason',
        'orch run ended',
        '--force',
        '--preview-hash',
        previewJson.previewHash,
        '--json',
      ],
      { cwd: root }
    );
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0);
    expect(JSON.parse(applied.stdout).applied).toBe(true);

    const runnable = await runCLI(['task', 'next', '--runnable', '--change', 'demo', '--json'], {
      cwd: root,
    });
    expect(runnable.exitCode).toBe(0);
    expect(JSON.parse(runnable.stdout).runnable.startable.map((task: { position: string }) => task.position)).toEqual(['1.1']);

    const raw = await fs.readFile(path.join(changeDir, 'tasks.org'), 'utf-8');
    expect(raw).toContain('** TODO Leaf');
    expect(raw).toContain('* TODO Parent');
    expect(raw).toContain('[REOPENED]');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}, 60_000);
