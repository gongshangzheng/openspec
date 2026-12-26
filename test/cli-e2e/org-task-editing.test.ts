import { expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { getGlobalDataDir } from '../../src/core/index.js';
import { INDEPENDENT_ACCEPTANCE_REMINDER } from '../../src/commands/task.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { runCLI } from '../helpers/run-cli.js';
import { registerStore } from '../helpers/store-registration.js';

it('completes the cross-platform Org task editing journey from nested cwd without affecting Markdown', async () => {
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

    const mdChange = (await runJson(['change', 'new', 'md-change', '--clarified'], root)).change;
    const mdTasksPath = path.join(mdChange.path, 'tasks.md');
    await fs.writeFile(mdTasksPath, '- [ ] Markdown item\n', 'utf-8');

    const orgChange = (
      await runJson(['change', 'new', 'org-change', '--clarified', '--schema', 'spec-driven-org'], root)
    ).change;
    const templates = await runJson(['templates', '--schema', 'spec-driven-org'], root);
    const templateContent = await fs.readFile(templates.tasks.path, 'utf-8');
    expect(templateContent).toMatch(/^#\+STARTUP: num\r?$/m);
    expect(templateContent).toMatch(/^#\+TSPEC_TASK_MODEL: workflow-v1\r?$/m);
    expect(templateContent).toMatch(/^#\+TODO: TODO DOING VERIFY WAITING \| DONE CANCELLED ABORTED\r?$/m);
    expect(templateContent).toMatch(/^\* TODO Deployment\r?\n:PROPERTIES:\r?\n:ID: [a-f0-9-]{36}\r?\n:END:\r?\n[^\n*]+\r?\n\r?\n\*\* TODO /m);
    expect(templateContent).toMatch(/^:ID: [a-f0-9-]{36}\r?$/m);
    expect(templateContent).not.toContain(':TASK_ID:');
    expect(templateContent).not.toMatch(/^\*+ Description\r?$/m);
    expect(templateContent).toMatch(/^\*\*\* Criteria\r?$/m);
    const parsedTemplate = parseOrgTasksDocument(templateContent, templates.tasks.path);
    expect(parsedTemplate.taskModel).toBe('workflow-v1');
    expect(parsedTemplate.tasks).toHaveLength(3);
    expect(await fs.readFile(templates.tasks.path, 'utf-8')).toBe(templateContent);

    // Write CRLF + UTF-8 BOM fixture scaffolded with workflow-v1.
    const orgTasksPath = path.join(orgChange.path, 'tasks.org');
    const crlfBomInitial =
      '\uFEFF' +
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
        '',
        '* TODO Build',
        ':PROPERTIES:',
        ':ID: build',
        ':HANDLE: build',
        ':END:',
        '** DONE Bootstrap environment',
        ':PROPERTIES:',
        ':ID: bootstrap',
        ':HANDLE: bootstrap',
        ':END:',
        'Setup workspace with ~pnpm~.',
        '*** Criteria',
        'Environment ready.',
        '*** Evidences',
        '**** [PASS] 2026-12-03T00:00:00.000Z Checked on runner',
        ':PROPERTIES:',
        ':ID: dee74a38-342f-576e-9125-c0ea137ec33f',
        ':SLUG: rec-01',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${computeCriteriaSha256('Environment ready.')}`,
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        '  passed',
        '',
        '** TODO Build module',
        ':PROPERTIES:',
        ':ID: module',
        ':HANDLE: module',
        ':DEPENDS_ON: bootstrap',
        ':END:',
        'Build *core* module.',
        '*** Criteria',
        'Core builds.',
        '*** Evidences',
        '**** [FAIL] 2026-12-03T00:00:00.000Z Pending review',
        ':PROPERTIES:',
        ':ID: 2eaa8062-e821-5d8d-ac23-4111b0f1bb3d',
        ':SLUG: rec-02',
        ':RESULT: fail',
        ':CRITERIA_SHA256: none',
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        '  draft log',
        '',
        '** TODO Extra cleanup',
        ':PROPERTIES:',
        ':ID: cleanup',
        ':HANDLE: cleanup',
        ':END:',
        'Temporary item.',
        '*** Criteria',
        'Clean.',
        '',
        '* TODO Verify',
        ':PROPERTIES:',
        ':ID: verify',
        ':HANDLE: verify',
        ':END:',
        '** TODO Integration',
        ':PROPERTIES:',
        ':ID: integration',
        ':HANDLE: integration',
        ':END:',
        '*** TODO Verify integration',
        ':PROPERTIES:',
        ':ID: verify-int',
        ':HANDLE: verify-int',
        ':DEPENDS_ON: module',
        ':END:',
        'Run E2E.',
        '*** Criteria',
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
      await runJson(['task', 'show', 'id:bootstrap', '--change', 'org-change', '--sections', 'description,criteria,evidence,custom'])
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

    const flattenNodes = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
      nodes.flatMap((node) => [
        node,
        ...flattenNodes((node.children as Array<Record<string, unknown>> | undefined) ?? []),
      ]);
    const finalList = flattenNodes(
      (await runJson(['task', 'tree', '--depth', '99', '--identity-ids', '--change', 'org-change'])).nodes
    );
    expect(finalList.map((t) => t.id)).toEqual([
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

    const shownVerifyInt = (await runJson(['task', 'show', 'id:verify-int', '--change', 'org-change', '--identity-ids', '--hierarchy', '--dispatch'])).task;
    expect(shownVerifyInt.dependencyTasks).toEqual([expect.objectContaining({ id: 'module' })]);

    // 7. Verify next runnable task selection selects earliest ready leaf in document order.
    expect((await runJson(['task', 'next', '--runnable', '--identity-ids', '--change', 'org-change'])).runnable.startable[0]).toMatchObject({
      state: 'TODO',
      id: partAId,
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

  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outsideCwd, { recursive: true, force: true });
    await fs.rm(storeRoot, { recursive: true, force: true });
    await fs.rm(xdgConfig, { recursive: true, force: true });
    await fs.rm(xdgData, { recursive: true, force: true });
  }
}, 90_000);

it('creates a brand-new spec-driven-org change with Day-0 check-id/create using workflow-v1 while rejecting legacy tasks', async () => {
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
    const freshChange = (await runJson(['change', 'new', 'fresh-org', '--clarified', '--schema', 'spec-driven-org'])).change;
    const freshTasksPath = path.join(freshChange.path, 'tasks.org');

    const initialList = await runJson(['change', 'list']);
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
    expect(generatedBytes).toContain('#+TSPEC_TASK_MODEL: workflow-v1\n');
    expect(generatedBytes).toContain('#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED\n');
    expect(generatedBytes).toContain('\nImplement Day-0 behavior.\n*** Criteria\nTests pass');
    expect(generatedBytes).not.toMatch(/^\*+ Description$/m);
    expect(parseOrgTasksDocument(generatedBytes, freshTasksPath).tasks).toHaveLength(2);

    expect((await runJson(['change', 'list'])).changes).toEqual([
      expect.objectContaining({ name: 'fresh-org', completedTasks: 0, totalTasks: 1, status: 'in-progress' }),
    ]);
    expect((await runJson(['status', '--change', 'fresh-org'])).schemaName).toBe('spec-driven-org');
    expect((await runJson(['task', 'next', '--runnable', '--change', 'fresh-org'])).runnable.startable[0]).toMatchObject({
      state: 'TODO',
      id: expect.any(String),
    });

    // Legacy tasks.org in the same repo stays rejected on task commands without auto-migration.
    const legacyChange = (await runJson(['change', 'new', 'legacy-org', '--clarified', '--schema', 'spec-driven-org'])).change;
    const legacyTasksPath = path.join(legacyChange.path, 'tasks.org');
    const legacyRaw = '* Tasks\n** TODO Legacy item\n:PROPERTIES:\n:TASK_ID: 1.1\n:END:\n';
    await fs.writeFile(legacyTasksPath, legacyRaw, 'utf-8');

    for (const args of [
      ['task', 'tree', '--change', 'legacy-org'],
      ['task', 'check-id', '1', '--change', 'legacy-org'],
      ['task', 'create', '--change', 'legacy-org', '--id', '1', '--title', 'Nope'],
    ]) {
      const res = await runCLI(args, { cwd: root, env: sharedEnv });
      expect(res.exitCode, `${args.join(' ')} unexpectedly succeeded`).not.toBe(0);
      expect(res.stdout + res.stderr).toContain('missing #+TSPEC_TASK_MODEL: workflow-v1 declaration');
    }
    expect(await fs.readFile(legacyTasksPath, 'utf-8')).toBe(legacyRaw);

    const mixedList = await runJson(['change', 'list', '--sort', 'name']);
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
  const changeDir = path.join(root, 'tspec', 'changes', 'demo');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  await fs.writeFile(
    path.join(changeDir, 'tasks.org'),
    [
      '#+TITLE: Tasks',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '',
      '* DOING Parent',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':END:',
      '** DOING Leaf',
      ':PROPERTIES:',
      ':ID: leaf-1',
      ':END:',
      '*** Criteria',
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
    expect(JSON.parse(runnable.stdout).runnable.startable.map((task: { id: string }) => task.id)).toEqual([expect.any(String)]);

    const raw = await fs.readFile(path.join(changeDir, 'tasks.org'), 'utf-8');
    expect(raw).toContain('** TODO Leaf');
    expect(raw).toContain('* TODO Parent');
    expect(raw).toContain('[REOPENED]');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}, 60_000);

it('runs submit/reject/accept E2E with nested cwd, --store, BOM+CRLF, reminders, retired task done, and absent --attempt', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-verify-e2e-'));
  const nested = path.join(root, 'packages', 'nested');
  const outsideCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-verify-outside-'));
  const storeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-verify-store-'));
  const xdgConfig = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-verify-xdg-cfg-'));
  const xdgData = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-verify-xdg-data-'));
  const env = { XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData };
  const storeChangeDir = path.join(storeRoot, 'tspec', 'changes', 'verify-e2e');
  const tasksPath = path.join(storeChangeDir, 'tasks.org');
  const criteriaText = 'Leaf passes verification.';
  const priorPassSha = computeCriteriaSha256(criteriaText)!;

  try {
    await fs.mkdir(nested, { recursive: true });
    await fs.mkdir(storeChangeDir, { recursive: true });
    await fs.writeFile(path.join(storeRoot, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await fs.writeFile(path.join(storeChangeDir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await registerStore({
      id: 'verify-store',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir({ env }),
    });
    const fixture =
      '\uFEFF' +
      [
        '#+TITLE: Verify E2E',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '',
        '* DOING Verify Target',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':HANDLE: verify-target',
        ':DRIVER: driver-a',
        ':END:',
        '** Criteria',
        criteriaText,
        '** Evidences',
        '*** [PASS] 2026-12-20T09:00:00Z Earlier pass',
        ':PROPERTIES:',
        ':ID: 71717171-7171-4717-8717-717171717171',
        ':SLUG: rec-prev',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${priorPassSha}`,
        ':RECORDED_AT: 2026-12-20T09:00:00Z',
        ':RECORDER: verifier-0',
        ':END:',
        'Prior acceptance.',
        '',
      ].join('\r\n');
    await fs.writeFile(tasksPath, fixture, 'utf-8');

    const runStore = (args: string[], cwd = nested) =>
      runCLI(['task', ...args, '--change', 'verify-e2e', '--store', 'verify-store', '--json'], { cwd, env });

    // Retired task done rejected without touching file.
    const doneRes = await runStore(['done', 'id:leaf-1']);
    expect(doneRes.exitCode).toBe(1);
    expect(JSON.parse(doneRes.stdout).status[0].code).toBe('unknown_command');
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(fixture);

    // Direct accept from DOING rejected with reminder and zero byte changes.
    const earlyAccept = await runStore(['accept', 'id:leaf-1', '--recorder', 'verifier-b']);
    expect(earlyAccept.exitCode).toBe(1);
    const earlyPayload = JSON.parse(earlyAccept.stdout);
    expect(earlyPayload.status[0].code).toBe('task_not_verify');
    expect(earlyPayload.status[0].message).toContain(INDEPENDENT_ACCEPTANCE_REMINDER);
    expect(await fs.readFile(tasksPath, 'utf-8')).toBe(fixture);

    // Submit DOING -> VERIFY emits reminder and does not write a new verdict.
    const submitted = await runStore(['submit', 'id:leaf-1']);
    expect(submitted.exitCode, submitted.stdout + submitted.stderr).toBe(0);
    const submittedPayload = JSON.parse(submitted.stdout);
    expect(submittedPayload.details).toMatchObject({ state: 'VERIFY', driver: 'driver-a' });
    expect(submittedPayload.reminder).toBe(INDEPENDENT_ACCEPTANCE_REMINDER);
    const afterSubmit = await fs.readFile(tasksPath, 'utf-8');
    expect(afterSubmit).toContain('* VERIFY Verify Target\r\n');
    expect(afterSubmit).not.toContain('verifier-b');

    // --attempt and self-verification rejected without changing bytes.
    for (const [argv, expectedCode] of [
      [['accept', 'id:leaf-1', '--recorder', 'verifier-b', '--attempt', '1'], 'unknown_option'],
      [['reject', 'id:leaf-1', '--reason', 'bad', '--recorder', 'verifier-b', '--attempt', '1'], 'unknown_option'],
      [['accept', 'id:leaf-1', '--recorder', 'driver-a'], 'recorder_matches_driver'],
      [['reject', 'id:leaf-1', '--reason', 'bad', '--recorder', 'driver-a'], 'recorder_matches_driver'],
    ] as const) {
      const denied = await runStore([...argv], outsideCwd);
      expect(denied.exitCode, denied.stdout + denied.stderr).toBe(1);
      expect(JSON.parse(denied.stdout).status[0].code).toBe(expectedCode);
      expect(await fs.readFile(tasksPath, 'utf-8')).toBe(afterSubmit);
    }

    // Reject from VERIFY -> DOING invalidates earlier pass and omits reminder.
    const rejected = await runStore(['reject', 'id:leaf-1', '--reason', 'missing edge test', '--recorder', 'verifier-b'], outsideCwd);
    expect(rejected.exitCode, rejected.stdout + rejected.stderr).toBe(0);
    const rejectedPayload = JSON.parse(rejected.stdout);
    expect(rejectedPayload.details).toMatchObject({ state: 'DOING', recorder: 'verifier-b' });
    expect(rejectedPayload.reminder).toBeUndefined();

    // Re-submit and accept independently -> DONE, omits reminder, preserves BOM+CRLF, no tasks.md.
    const resubmitted = await runStore(['submit', 'id:leaf-1']);
    expect(resubmitted.exitCode, resubmitted.stdout + resubmitted.stderr).toBe(0);
    expect(JSON.parse(resubmitted.stdout).reminder).toBe(INDEPENDENT_ACCEPTANCE_REMINDER);

    const accepted = await runStore(['accept', 'id:leaf-1', '--recorder', 'verifier-b'], outsideCwd);
    expect(accepted.exitCode, accepted.stdout + accepted.stderr).toBe(0);
    const acceptedPayload = JSON.parse(accepted.stdout);
    expect(acceptedPayload.details).toMatchObject({ state: 'DONE', recorder: 'verifier-b' });
    expect(acceptedPayload.reminder).toBeUndefined();

    const finalContent = await fs.readFile(tasksPath, 'utf-8');
    expect(finalContent.startsWith('\uFEFF#+TITLE: Verify E2E\r\n')).toBe(true);
    expect(finalContent.replace(/\r\n/g, '')).not.toContain('\n');
    expect(finalContent).toContain('* DONE Verify Target\r\n');
    expect(finalContent).toContain('missing edge test');
    expect(finalContent).toContain(':RECORDER: verifier-b');
    await expect(fs.stat(path.join(storeChangeDir, 'tasks.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outsideCwd, { recursive: true, force: true });
    await fs.rm(storeRoot, { recursive: true, force: true });
    await fs.rm(xdgConfig, { recursive: true, force: true });
    await fs.rm(xdgData, { recursive: true, force: true });
  }
}, 90_000);
