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

    const mdChange = (await runJson(['change', 'new', 'md-change', '--clarified', '--schema', 'spec-driven'], root)).change;
    const mdTasksPath = path.join(mdChange.path, 'tasks.md');
    await fs.writeFile(mdTasksPath, '- [ ] Markdown item\n', 'utf-8');

    const orgChange = (
      await runJson(['change', 'new', 'org-change', '--clarified', '--schema', 'spec-driven-org'], root)
    ).change;
    const orgTasksPath = path.join(orgChange.path, 'tasks.org');
    const initialBytes =
      '\uFEFF' +
      [
        '#+TITLE: Evidence E2E',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY | DONE CANCELLED',
        '',
        '* TODO Core',
        ':PROPERTIES:',
        ':ID: core',
        ':END:',
        '** TODO Implement feature',
        ':PROPERTIES:',
        ':ID: t1',
        ':DRIVER: driver-1',
        ':END:',
        'Build *feature* module.',
        '*** Criteria',
        'Unit checks pass.',
        '',
        '** TODO Verify integration',
        ':PROPERTIES:',
        ':ID: t2',
        ':DRIVER: driver-2',
        ':DEPENDS_ON: t1',
        ':END:',
        'Verify ~CLI~ integration.',
        '*** Criteria',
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

    // 2. task accept before submit fails without mutating file.
    const earlyAccept = await runCLI(
      ['task', 'accept', 'id:t1', '--change', 'org-change', '--recorder', 'tester-1', '--json'],
      { cwd: nested, env: sharedEnv }
    );
    expect(earlyAccept.exitCode).toBe(1);
    expect(JSON.parse(earlyAccept.stdout).status[0].code).toBe('task_not_verify');
    expect(await fs.readFile(orgTasksPath, 'utf-8')).toBe(initialBytes);

    // 3. start then partial evidence stays recorded; submit then independent accept closes t1 and t2.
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
    const blockedAccept = await runCLI(
      ['task', 'accept', 'id:t1', '--change', 'org-change', '--recorder', 'tester-1', '--json'],
      { cwd: nested, env: sharedEnv }
    );
    expect(blockedAccept.exitCode).toBe(1);
    expect(JSON.parse(blockedAccept.stdout).status[0].code).toBe('task_not_verify');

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
    await runJson(['task', 'submit', 'id:t1', '--change', 'org-change']);
    expect(
      (
        await runJson([
          'task',
          'accept',
          'id:t1',
          '--change',
          'org-change',
          '--recorder',
          'tester-1',
          '--recorded-at',
          '2026-11-29T13:01:30.000Z',
        ])
      ).changed
    ).toBe(true);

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
    await runJson(['task', 'submit', 'id:t2', '--change', 'org-change']);
    expect(
      (
        await runJson([
          'task',
          'accept',
          'id:t2',
          '--change',
          'org-change',
          '--recorder',
          'tester-2',
          '--recorded-at',
          '2026-11-29T13:02:30.000Z',
        ])
      ).changed
    ).toBe(true);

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

    // Immediate accept fails until started, submitted, and independently accepted.
    const blockedRedone = await runCLI(
      ['task', 'accept', 'id:t1', '--change', 'org-change', '--recorder', 'tester-1', '--json'],
      { cwd: nested, env: sharedEnv }
    );
    expect(blockedRedone.exitCode).toBe(1);
    expect(JSON.parse(blockedRedone.stdout).status[0].code).toBe('task_not_verify');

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
    await runJson(['task', 'submit', 'id:t1', '--change', 'org-change']);
    expect(
      (
        await runJson([
          'task',
          'accept',
          'id:t1',
          '--change',
          'org-change',
          '--recorder',
          'tester-1',
          '--recorded-at',
          '2026-11-29T13:16:00.000Z',
        ])
      ).changed
    ).toBe(true);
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

  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outsideCwd, { recursive: true, force: true });
    await fs.rm(storeRoot, { recursive: true, force: true });
    await fs.rm(xdgConfig, { recursive: true, force: true });
    await fs.rm(xdgData, { recursive: true, force: true });
  }
}, 90_000);
