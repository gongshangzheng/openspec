import { expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

it('completes the cross-platform Org evidence gate, criteria invalidation, and reopen loop from nested cwd and --store', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-evidence-e2e-'));
  const nested = path.join(root, 'packages', 'sub');
  const outsideCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-evidence-out-'));
  const storeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-evidence-store-'));
  const xdgConfig = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-evidence-cfg-'));
  const xdgData = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-task-evidence-data-'));

  const sharedEnv = {
    XDG_CONFIG_HOME: xdgConfig,
    XDG_DATA_HOME: xdgData,
  };

  const runJson = async (args: string[], cwd = nested, env?: NodeJS.ProcessEnv) => {
    const res = await runCLI([...args, '--json'], { cwd, env: { ...sharedEnv, ...env } });
    expect(res.exitCode, `${args.join(' ')}\n${res.stdout}\n${res.stderr}`).toBe(0);
    return JSON.parse(res.stdout);
  };

  try {
    expect((await runCLI(['init', '--tools', 'none'], { cwd: root, env: sharedEnv })).exitCode).toBe(0);
    await fs.mkdir(nested, { recursive: true });

    const mdChange = (await runJson(['new', 'change', 'md-change', '--schema', 'spec-driven'], root)).change;
    const mdTasksPath = path.join(mdChange.path, 'tasks.md');
    await fs.writeFile(mdTasksPath, '- [ ] Markdown item\n', 'utf-8');

    const orgChange = (
      await runJson(['new', 'change', 'org-change', '--schema', 'spec-driven-org'], root)
    ).change;
    const orgTasksPath = path.join(orgChange.path, 'tasks.org');
    const initialBytes =
      '\uFEFF' +
      [
        '#+TITLE: Evidence E2E',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Core',
        ':PROPERTIES:',
        ':ID: core',
        ':END:',
        '** TODO Implement feature',
        ':PROPERTIES:',
        ':ID: t1',
        ':END:',
        'Build *feature* module.',
        '*** Acceptance Criteria',
        'Unit checks pass.',
        '',
        '** TODO Verify integration',
        ':PROPERTIES:',
        ':ID: t2',
        ':DEPENDS_ON: t1',
        ':END:',
        'Verify ~CLI~ integration.',
        '*** Acceptance Criteria',
        'E2E checks pass.',
        '',
      ].join('\r\n');
    await fs.writeFile(orgTasksPath, initialBytes, 'utf-8');

    // 1. Initial task ready fails (exit 1, 0/2).
    const initialReady = await runCLI(['task', 'ready', '--change', 'org-change', '--json'], {
      cwd: nested,
      env: sharedEnv,
    });
    expect(initialReady.exitCode).toBe(1);
    expect(JSON.parse(initialReady.stdout)).toMatchObject({
      ready: false,
      total: 2,
      doneCount: 0,
      verifiedDoneCount: 0,
    });

    // 2. task done before start/evidence fails without mutating file.
    const earlyDone = await runCLI(['task', 'done', 'id:t1', '--change', 'org-change', '--json'], {
      cwd: nested,
      env: sharedEnv,
    });
    expect(earlyDone.exitCode).toBe(1);
    expect(await fs.readFile(orgTasksPath, 'utf-8')).toBe(initialBytes);

    // 3. start then partial evidence blocks done; pass evidence unlocks done for t1 and then t2.
    await runJson(['task', 'start', 'id:t1', '--change', 'org-change']);
    await runJson([
      'task',
      'evidence',
      'id:t1',
      '--change',
      'org-change',
      '--result',
      'partial',
      '--body',
      'Partial check only',
      '--recorded-at',
      '2026-11-29T13:00:00.000Z',
    ]);
    const partialDone = await runCLI(['task', 'done', 'id:t1', '--change', 'org-change', '--json'], {
      cwd: nested,
      env: sharedEnv,
    });
    expect(partialDone.exitCode).toBe(1);
    expect(JSON.parse(partialDone.stdout).status[0].code).toBe('latest_evidence_not_pass');

    await runJson([
      'task',
      'evidence',
      'id:t1',
      '--change',
      'org-change',
      '--result',
      'pass',
      '--body',
      'Unit check passed',
      '--recorded-at',
      '2026-11-29T13:01:00.000Z',
    ]);
    expect((await runJson(['task', 'done', 'id:t1', '--change', 'org-change'])).changed).toBe(true);

    await runJson(['task', 'start', 'id:t2', '--change', 'org-change']);
    await runJson([
      'task',
      'evidence',
      'id:t2',
      '--change',
      'org-change',
      '--result',
      'pass',
      '--body',
      'Integration check passed',
      '--recorded-at',
      '2026-11-29T13:02:00.000Z',
    ]);
    expect((await runJson(['task', 'done', 'id:t2', '--change', 'org-change'])).changed).toBe(true);

    const readyPass1 = await runJson(['task', 'ready', '--change', 'org-change']);
    expect(readyPass1).toMatchObject({ ready: true, total: 2, doneCount: 2, verifiedDoneCount: 2 });

    // 4. Criteria edit on t1 invalidates readiness (2 DONE, 0 verified DONE) while keeping old [PASS].
    await runJson([
      'task',
      'edit',
      'id:t1',
      '--change',
      'org-change',
      '--criteria',
      'Unit checks + Windows CRLF checks pass.',
    ]);
    const staleReady = await runCLI(['task', 'ready', '--change', 'org-change', '--json'], {
      cwd: nested,
      env: sharedEnv,
    });
    expect(staleReady.exitCode).toBe(1);
    const staleJson = JSON.parse(staleReady.stdout);
    expect(staleJson).toMatchObject({ ready: false, doneCount: 2, verifiedDoneCount: 0 });
    expect(staleJson.issues.map((issue: { code: string }) => issue.code)).toEqual([
      'stale_evidence',
      'unsatisfied_dependency',
    ]);

    const afterEditText = await fs.readFile(orgTasksPath, 'utf-8');
    expect(afterEditText).toContain('[PASS] 2026-11-29T13:01:00.000Z Unit check passed');

    // Fresh pass restores readiness.
    await runJson([
      'task',
      'evidence',
      'id:t1',
      '--change',
      'org-change',
      '--result',
      'pass',
      '--body',
      'Unit + CRLF checks passed',
      '--recorded-at',
      '2026-11-29T13:05:00.000Z',
    ]);
    expect((await runJson(['task', 'ready', '--change', 'org-change'])).ready).toBe(true);

    // 5. Reopen t1: flips t1 to TODO, appends [REOPENED], reports dependent t2, keeps t2 untouched.
    const reopened = await runJson([
      'task',
      'reopen',
      'id:t1',
      '--change',
      'org-change',
      '--reason',
      'Edge case discovered',
      '--recorded-at',
      '2026-11-29T13:10:00.000Z',
    ]);
    expect(reopened.details.dependentTaskIds).toEqual(['t2']);

    // Immediate done fails until started + fresh pass is appended.
    const blockedRedone = await runCLI(['task', 'done', 'id:t1', '--change', 'org-change', '--json'], {
      cwd: nested,
      env: sharedEnv,
    });
    expect(blockedRedone.exitCode).toBe(1);
    expect(JSON.parse(blockedRedone.stdout).status[0].code).toBe('task_not_doing');

    await runJson(['task', 'start', 'id:t1', '--change', 'org-change']);
    await runJson([
      'task',
      'evidence',
      'id:t1',
      '--change',
      'org-change',
      '--result',
      'pass',
      '--body',
      'Edge case fixed and verified',
      '--recorded-at',
      '2026-11-29T13:15:00.000Z',
    ]);
    expect((await runJson(['task', 'done', 'id:t1', '--change', 'org-change'])).changed).toBe(true);
    expect((await runJson(['task', 'ready', '--change', 'org-change'])).ready).toBe(true);

    // Verify BOM + CRLF fidelity, no tasks.md projection, non-Org rejection, and Markdown untouched.
    const finalBytes = await fs.readFile(orgTasksPath, 'utf-8');
    expect(finalBytes.startsWith('\uFEFF#+TITLE: Evidence E2E\r\n')).toBe(true);
    expect(finalBytes).toContain('\r\n');
    expect(finalBytes).not.toMatch(/[^\r]\n/);
    await expect(fs.stat(path.join(orgChange.path, 'tasks.md'))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const mdRejection = await runCLI(['task', 'ready', '--change', 'md-change'], {
      cwd: nested,
      env: sharedEnv,
    });
    expect(mdRejection.exitCode).toBe(1);
    expect(mdRejection.stderr + mdRejection.stdout).toContain('does not use the Org workflow');
    expect(await fs.readFile(mdTasksPath, 'utf-8')).toBe('- [ ] Markdown item\n');

    // 6. Verify --store from an outside directory without local openspec/.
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
        ['new', 'change', 'remote-ev', '--schema', 'spec-driven-org', '--store', 'orgstore'],
        outsideCwd
      )
    ).change;
    const storeTasksPath = path.join(storeChange.path, 'tasks.org');
    await fs.writeFile(
      storeTasksPath,
      '\uFEFF' +
        [
          '#+OPENSPEC_TASK_MODEL: leaf-v1',
          '#+TODO: TODO DOING | DONE CANCELLED',
          '* TODO Store verification',
          ':PROPERTIES:',
          ':ID: store-1',
          ':END:',
          '** Acceptance Criteria',
          'Store task passes.',
          '',
        ].join('\r\n'),
      'utf-8'
    );

    await runJson(['task', 'start', 'id:store-1', '--change', 'remote-ev', '--store', 'orgstore'], outsideCwd);
    await runJson(
      [
        'task',
        'evidence',
        'id:store-1',
        '--change',
        'remote-ev',
        '--store',
        'orgstore',
        '--result',
        'pass',
        '--body',
        'Store pass',
      ],
      outsideCwd
    );
    await runJson(['task', 'done', 'id:store-1', '--change', 'remote-ev', '--store', 'orgstore'], outsideCwd);
    const storeReady = await runJson(
      ['task', 'ready', '--change', 'remote-ev', '--store', 'orgstore'],
      outsideCwd
    );
    expect(storeReady.ready).toBe(true);
    expect(storeReady.root.store_id).toBe('orgstore');
    const storeBytes = await fs.readFile(storeTasksPath, 'utf-8');
    expect(storeBytes.startsWith('\uFEFF#+OPENSPEC_TASK_MODEL: leaf-v1\r\n')).toBe(true);
    expect(storeBytes).not.toMatch(/[^\r]\n/);
    await expect(fs.stat(path.join(storeChange.path, 'tasks.md'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outsideCwd, { recursive: true, force: true });
    await fs.rm(storeRoot, { recursive: true, force: true });
    await fs.rm(xdgConfig, { recursive: true, force: true });
    await fs.rm(xdgData, { recursive: true, force: true });
  }
}, 90_000);
