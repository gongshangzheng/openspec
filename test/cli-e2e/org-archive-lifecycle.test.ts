import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

function isolatedEnv(home: string): NodeJS.ProcessEnv {
  return {
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_STATE_HOME: path.join(home, 'state'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    OPENSPEC_TELEMETRY: '0',
  };
}

async function runConfirmedTaskMutation(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
): Promise<Record<string, unknown>> {
  const previewRes = await runCLI([...args, '--preview', '--json'], { cwd, env });
  expect(previewRes.exitCode, previewRes.stdout + previewRes.stderr).toBe(0);
  const preview = JSON.parse(previewRes.stdout) as { preview: boolean; previewHash: string };
  expect(preview.preview).toBe(true);
  const confirmRes = await runCLI(
    [...args, '--preview-hash', preview.previewHash, '--json'],
    { cwd, env }
  );
  expect(confirmRes.exitCode, confirmRes.stdout + confirmRes.stderr).toBe(0);
  const applied = JSON.parse(confirmRes.stdout) as Record<string, unknown>;
  expect(applied.applied).toBe(true);
  return applied;
}

describe('CLI E2E: archive-native-org-workflow lifecycle', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-e2e-org-archive-'));
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('supports forked custom Org schema via --store from nested cwd with CRLF+BOM, task evidence lifecycle, sync, and idempotent archive', async () => {
    const storeRoot = path.join(tempRoot, 'org-store');
    const nestedCwd = path.join(tempRoot, 'local-repo', 'packages', 'app', 'src');
    const env = isolatedEnv(path.join(tempRoot, 'home'));

    await fs.mkdir(storeRoot, { recursive: true });
    await fs.mkdir(nestedCwd, { recursive: true });

    expect(
      (
        await runCLI(
          ['store', 'setup', 'org-store', '--path', storeRoot, '--no-init-git', '--json'],
          { cwd: tempRoot, env }
        )
      ).exitCode
    ).toBe(0);

    // Fork spec-driven-org into a custom schema inside the store root
    const forked = await runCLI(['schema', 'fork', 'spec-driven-org', 'custom-org', '--json'], {
      cwd: storeRoot,
      env,
    });
    expect(forked.exitCode, forked.stdout + forked.stderr).toBe(0);

    await fs.writeFile(
      path.join(storeRoot, 'openspec', 'config.yaml'),
      'schema: custom-org\n',
      'utf-8'
    );

    // Seed CRLF + UTF-8 BOM main spec.org in the store
    const mainSpecPath = path.join(storeRoot, 'openspec', 'specs', 'platform', 'auth', 'spec.org');
    await fs.mkdir(path.dirname(mainSpecPath), { recursive: true });
    await fs.writeFile(
      mainSpecPath,
      '\uFEFF' +
        [
          '#+TITLE: Platform Auth Specification',
          '#+STARTUP: overview',
          '',
          '* Purpose',
          'Authentication and session controls for platform APIs.',
          '',
          '* Requirements',
          '** Requirement: Token TTL',
          'Tokens SHALL expire after 15 minutes.',
          '*** Scenario: Expired token rejected',
          '- *WHEN* an expired token is presented',
          '- *THEN* the request is rejected',
          '',
          '** Requirement: Audit logging',
          'Audit logs SHALL retain caller identity.',
          '*** Scenario: Audit retained',
          '- *WHEN* login finishes',
          '- *THEN* caller identity is recorded',
          '',
        ].join('\r\n'),
      'utf-8'
    );

    // Create change from nested subdirectory targeting the external --store
    const created = await runCLI(
      ['new', 'change', 'org-life', '--store', 'org-store', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = JSON.parse(created.stdout).change.path as string;

    const meta = await fs.readFile(path.join(changeDir, '.openspec.yaml'), 'utf-8');
    expect(meta).toContain('schema: custom-org');

    await fs.writeFile(
      path.join(changeDir, 'proposal.org'),
      '\uFEFF' +
        [
          '* Why',
          'Support full Org workflow archiving with custom schema.',
          '',
          '* What Changes',
          '- Extend Token TTL with rotation and add session revocation.',
          '',
        ].join('\r\n'),
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'design.org'),
      '\uFEFF' +
        [
          '* Context',
          'Keep native Org artifacts end to end.',
          '',
          '* Decisions',
          'Use custom-org schema forked from spec-driven-org.',
          '',
        ].join('\r\n'),
      'utf-8'
    );

    const deltaDir = path.join(changeDir, 'specs', 'platform', 'auth');
    await fs.mkdir(deltaDir, { recursive: true });
    await fs.writeFile(
      path.join(deltaDir, 'spec.org'),
      '\uFEFF' +
        [
          '* MODIFIED Requirements',
          '** Requirement: Token TTL',
          'Tokens SHALL expire after 15 minutes and support rotation.',
          '*** Scenario: Expired token rejected',
          '- *WHEN* an expired token is presented',
          '- *THEN* the request is rejected',
          '',
          '*** Scenario: Rotation issued',
          '- *WHEN* token refresh runs',
          '- *THEN* a rotated token is issued',
          '',
          '* ADDED Requirements',
          '** Requirement: Session revocation',
          'Users SHALL be able to revoke active sessions.',
          '*** Scenario: Revoke active session',
          '- *WHEN* user revokes a session',
          '- *THEN* subsequent requests using that session fail',
          '',
        ].join('\r\n'),
      'utf-8'
    );

    // Seed CRLF+BOM skeleton tasks.org and manage it purely through `openspec task`
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      '\uFEFF' + ['#+TITLE: Tasks', '', '* Implementation', ''].join('\r\n'),
      'utf-8'
    );

    const createdTask = await runConfirmedTaskMutation(
      [
        'task',
        'create',
        '--change',
        'org-life',
        '--store',
        'org-store',
        '--id',
        '1.1',
        '--title',
        'Implement session revocation',
        '--description',
        'Implement session revocation endpoint and tests.',
        '--criteria',
        'Unit and CLI tests pass.',
      ],
      nestedCwd,
      env
    );

    const selector = `id:${(createdTask.details as { orgId: string }).orgId}`;
    const start = async () => {
      const started = await runCLI(['task', 'start', selector, '--change', 'org-life', '--store', 'org-store'], { cwd: nestedCwd, env });
      expect(started.exitCode, started.stdout + started.stderr).toBe(0);
    };

    // Exercise status, instructions, list, and strict validate
    const statusRes = await runCLI(
      ['status', '--change', 'org-life', '--store', 'org-store', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(statusRes.exitCode, statusRes.stdout + statusRes.stderr).toBe(0);
    expect(JSON.parse(statusRes.stdout).schemaName).toBe('custom-org');

    const applyInstr = await runCLI(
      ['instructions', 'apply', '--change', 'org-life', '--store', 'org-store', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(applyInstr.exitCode, applyInstr.stdout + applyInstr.stderr).toBe(0);
    const applyJson = JSON.parse(applyInstr.stdout);
    expect(applyJson.schemaName).toBe('custom-org');
    expect(applyJson.orgTaskPath).toContain('tasks.org');

    const validateRes = await runCLI(
      ['validate', 'org-life', '--store', 'org-store', '--strict', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(validateRes.exitCode, validateRes.stdout + validateRes.stderr).toBe(0);

    // Archive blocked before evidence & DONE (even with -y)
    const blockedText = await runCLI(
      ['archive', 'org-life', '-y', '--store', 'org-store'],
      { cwd: nestedCwd, env }
    );
    expect(blockedText.exitCode).toBe(1);

    const blockedJsonRes = await runCLI(
      ['archive', 'org-life', '-y', '--store', 'org-store', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(blockedJsonRes.exitCode).toBe(1);
    expect(JSON.parse(blockedJsonRes.stdout).status[0].code).toBe('archive_org_tasks_not_ready');

    await start();
    // Add PASS evidence -> DONE -> reopen -> confirm ready/archive blocked -> refresh -> DONE
    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            selector,
            '--change',
            'org-life',
            '--store',
            'org-store',
            '--result',
            'pass',
            '--summary',
            'Initial verification',
            '--body',
            'Initial tests passed.',
            '--json',
          ],
          { cwd: nestedCwd, env }
        )
      ).exitCode
    ).toBe(0);
    expect(
      (
        await runCLI(
          ['task', 'done', selector, '--change', 'org-life', '--store', 'org-store', '--json'],
          { cwd: nestedCwd, env }
        )
      ).exitCode
    ).toBe(0);

    // Reopen reverts DONE -> TODO and invalidates archive readiness
    expect(
      (
        await runCLI(
          [
            'task',
            'reopen',
            selector,
            '--change',
            'org-life',
            '--store',
            'org-store',
            '--reason',
            'Need edge-case check',
            '--json',
          ],
          { cwd: nestedCwd, env }
        )
      ).exitCode
    ).toBe(0);
    const notReadyRes = await runCLI(
      ['task', 'ready', '--change', 'org-life', '--store', 'org-store', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(notReadyRes.exitCode).toBe(1);
    expect(JSON.parse(notReadyRes.stdout).ready).toBe(false);

    // Edit acceptance criteria on 1.1 to verify stale-criteria invalidation, then re-verify
    await runConfirmedTaskMutation(
      [
        'task',
        'edit',
        selector,
        '--change',
        'org-life',
        '--store',
        'org-store',
        '--criteria',
        'Unit, edge-case, and CLI tests pass.',
      ],
      nestedCwd,
      env
    );

    await start();
    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            selector,
            '--change',
            'org-life',
            '--store',
            'org-store',
            '--result',
            'pass',
            '--summary',
            'Fresh verification',
            '--body',
            'Unit, edge-case, and CLI tests pass.',
            '--json',
          ],
          { cwd: nestedCwd, env }
        )
      ).exitCode
    ).toBe(0);
    expect(
      (
        await runCLI(
          ['task', 'done', selector, '--change', 'org-life', '--store', 'org-store', '--json'],
          { cwd: nestedCwd, env }
        )
      ).exitCode
    ).toBe(0);

    const readyRes = await runCLI(
      ['task', 'ready', '--change', 'org-life', '--store', 'org-store', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(readyRes.exitCode, readyRes.stdout + readyRes.stderr).toBe(0);
    expect(JSON.parse(readyRes.stdout).ready).toBe(true);

    // List reports 1/1 completed tasks while active
    const listRes = await runCLI(['list', '--store', 'org-store', '--json'], { cwd: nestedCwd, env });
    expect(listRes.exitCode).toBe(0);
    expect(JSON.parse(listRes.stdout).changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'org-life',
          totalTasks: 1,
          completedTasks: 1,
        }),
      ])
    );

    // First sync: updates main spec.org while keeping change active
    const syncRes = await runCLI(
      ['sync', 'org-life', '--store', 'org-store', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(syncRes.exitCode, syncRes.stdout + syncRes.stderr).toBe(0);
    await expect(fs.stat(changeDir)).resolves.toBeDefined();

    // Then archive: succeeds idempotently without duplicating requirements or creating tasks.md
    const archiveRes = await runCLI(
      ['archive', 'org-life', '-y', '--store', 'org-store', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(archiveRes.exitCode, archiveRes.stdout + archiveRes.stderr).toBe(0);
    const archiveJson = JSON.parse(archiveRes.stdout);
    expect(archiveJson.archive.change).toBe('org-life');

    const finalMainSpec = await fs.readFile(mainSpecPath, 'utf-8');
    expect(finalMainSpec.startsWith('#+TITLE: Platform Auth Specification\r\n')).toBe(true);
    expect(finalMainSpec).toContain('#+STARTUP: overview\r\n');
    expect(finalMainSpec).toContain('** Requirement: Audit logging');
    expect(finalMainSpec.match(/\*\* Requirement: Session revocation/g)).toHaveLength(1);
    expect(finalMainSpec).not.toMatch(/[^\r]\n/);

    await expect(fs.stat(changeDir)).rejects.toMatchObject({ code: 'ENOENT' });
    const archivedEntries = await fs.readdir(path.join(storeRoot, 'openspec', 'changes', 'archive'));
    const archivedFolder = archivedEntries.find((name) => name.endsWith('-org-life'));
    expect(archivedFolder).toBeDefined();
    await expect(
      fs.stat(path.join(storeRoot, 'openspec', 'changes', 'archive', archivedFolder!, 'tasks.md'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
    const archivedTasks = await fs.readFile(
      path.join(storeRoot, 'openspec', 'changes', 'archive', archivedFolder!, 'tasks.org'),
      'utf-8'
    );
    expect(archivedTasks.startsWith('\uFEFF#+TITLE: Tasks\r\n')).toBe(true);
    expect(archivedTasks).not.toMatch(/[^\r]\n/);
  }, 30_000);

  it('enforces scenario-loss protection, supports --no-validate -y bypass with warning, and retires Org capabilities with retire_capabilities: true', async () => {
    const projectDir = path.join(tempRoot, 'local-org');
    const env = isolatedEnv(path.join(tempRoot, 'home-local'));
    await fs.mkdir(projectDir, { recursive: true });
    expect((await runCLI(['init', '--tools', 'none'], { cwd: projectDir, env })).exitCode).toBe(0);
    await fs.writeFile(
      path.join(projectDir, 'openspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );

    const legacyMain = path.join(projectDir, 'openspec', 'specs', 'legacy', 'spec.org');
    await fs.mkdir(path.dirname(legacyMain), { recursive: true });
    const legacyContent = [
      '#+TITLE: Legacy Specification',
      '',
      '* Purpose',
      'Legacy behavior pending removal.',
      '',
      '* Requirements',
      '** Requirement: Legacy endpoint',
      'System SHALL respond on /legacy.',
      '*** Scenario: Respond 200',
      '- *WHEN* called',
      '- *THEN* returns 200',
      '',
      '*** Scenario: Audit call',
      '- *WHEN* called',
      '- *THEN* audits request',
      '',
    ].join('\n');
    await fs.writeFile(legacyMain, legacyContent, 'utf-8');

    // 1. MODIFIED scenario loss aborts cleanly without mutating main spec.org
    const lossDir = JSON.parse(
      (await runCLI(['new', 'change', 'drop-scenario', '--json'], { cwd: projectDir, env })).stdout
    ).change.path as string;
    await fs.writeFile(
      path.join(lossDir, 'proposal.org'),
      '* Why\nModify legacy.\n\n* What Changes\n- Modify legacy.\n',
      'utf-8'
    );
    await fs.mkdir(path.join(lossDir, 'specs', 'legacy'), { recursive: true });
    await fs.writeFile(
      path.join(lossDir, 'specs', 'legacy', 'spec.org'),
      [
        '* MODIFIED Requirements',
        '** Requirement: Legacy endpoint',
        'System SHALL respond on /legacy/v2.',
        '*** Scenario: Respond 200',
        '- *WHEN* called',
        '- *THEN* returns 200',
        '',
      ].join('\n'),
      'utf-8'
    );
    await fs.writeFile(
      path.join(lossDir, 'tasks.org'),
      '#+TITLE: Tasks\n\n* Work\n** TODO Pending\n:PROPERTIES:\n:TASK_ID: 1.1\n:END:\n*** 验收标准\nPass.\n',
      'utf-8'
    );

    // Unverified task is blocked without --no-validate even with -y
    const blockedLoss = await runCLI(['archive', 'drop-scenario', '-y'], { cwd: projectDir, env });
    expect(blockedLoss.exitCode).toBe(1);

    // Even with --no-validate -y, MODIFIED scenario loss must abort archive without touching legacy/spec.org
    const abortedLoss = await runCLI(['archive', 'drop-scenario', '--no-validate', '-y'], {
      cwd: projectDir,
      env,
    });
    expect(abortedLoss.exitCode).toBe(1);
    expect(await fs.readFile(legacyMain, 'utf-8')).toBe(legacyContent);

    // 2. --no-validate -y bypasses Org gate with warning when delta is empty / skipped, leaving zero tasks.md
    const bypassDir = JSON.parse(
      (await runCLI(['new', 'change', 'bypass-gate', '--json'], { cwd: projectDir, env })).stdout
    ).change.path as string;
    await fs.writeFile(
      path.join(bypassDir, 'proposal.org'),
      '* Why\nBypass test.\n\n* What Changes\n- Docs only.\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(bypassDir, 'tasks.org'),
      '#+TITLE: Tasks\n\n* Work\n** TODO Still pending\n:PROPERTIES:\n:TASK_ID: 1.1\n:END:\n*** 验收标准\nDone.\n',
      'utf-8'
    );
    const bypassRes = await runCLI(['archive', 'bypass-gate', '--no-validate', '-y'], {
      cwd: projectDir,
      env,
    });
    expect(bypassRes.exitCode, bypassRes.stdout + bypassRes.stderr).toBe(0);
    expect(bypassRes.stdout).toMatch(/Bypassing Org task evidence gate/i);

    // 3. retire_capabilities: true retires legacy/spec.org once task passes evidence verification
    const retireDir = JSON.parse(
      (await runCLI(['new', 'change', 'retire-legacy', '--json'], { cwd: projectDir, env })).stdout
    ).change.path as string;
    await fs.writeFile(
      path.join(retireDir, '.openspec.yaml'),
      'schema: spec-driven-org\nretire_capabilities: true\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(retireDir, 'proposal.org'),
      '* Why\nRetire legacy.\n\n* What Changes\n- Remove legacy.\n',
      'utf-8'
    );
    await fs.mkdir(path.join(retireDir, 'specs', 'legacy'), { recursive: true });
    await fs.writeFile(
      path.join(retireDir, 'specs', 'legacy', 'spec.org'),
      '* REMOVED Requirements\n** Requirement: Legacy endpoint\n*** Reason\nDeprecated.\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(retireDir, 'tasks.org'),
      '#+TITLE: Tasks\n\n* Work\n** TODO Verify legacy removal\n:PROPERTIES:\n:TASK_ID: 1.1\n:END:\n*** 验收标准\nDone.\n',
      'utf-8'
    );
    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            '1.1',
            '--change',
            'retire-legacy',
            '--result',
            'pass',
            '--body',
            'Legacy removal verified.',
            '--json',
          ],
          { cwd: projectDir, env }
        )
      ).exitCode
    ).toBe(0);
    expect(
      (
        await runCLI(['task', 'done', '1.1', '--change', 'retire-legacy', '--json'], {
          cwd: projectDir,
          env,
        })
      ).exitCode
    ).toBe(0);

    const retired = await runCLI(['archive', 'retire-legacy', '-y', '--json'], {
      cwd: projectDir,
      env,
    });
    expect(retired.exitCode, retired.stdout + retired.stderr).toBe(0);
    await expect(fs.stat(legacyMain)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('uses the same cancellation dependency gate for readiness and default archive', async () => {
    const env = isolatedEnv(path.join(tempRoot, 'home'));
    const openSpecDir = path.join(tempRoot, 'openspec');
    const changeDir = path.join(openSpecDir, 'changes', 'cancel-gate');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(openSpecDir, 'config.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n');
    await fs.writeFile(path.join(changeDir, 'proposal.org'), '* Why\nExercise cancellation and dependency readiness.\n* What Changes\nNo spec changes in this fixture.\n');
    const tasksPath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(tasksPath, [
      '* TODO Optional', ':PROPERTIES:', ':ID: optional', ':END:',
      '* TODO Dependent', ':PROPERTIES:', ':ID: dependent', ':DEPENDS_ON: optional', ':END:', '',
    ].join('\n'));
    const run = (args: string[]) => runCLI(args, { cwd: tempRoot, env });
    const cancel = (id: string) => run(['task', 'cancel', `id:${id}`, '--change', 'cancel-gate', '--reason', 'No longer needed']);
    expect((await cancel('optional')).exitCode).toBe(0);
    const readyArgs = ['task', 'ready', '--change', 'cancel-gate', '--json'];
    const archiveArgs = ['archive', 'cancel-gate', '--yes', '--json'];
    const blocked = await run(readyArgs);
    expect(blocked.exitCode).toBe(1);
    expect(JSON.parse(blocked.stdout).issues).toContainEqual(expect.objectContaining({ code: 'unsatisfied_dependency', taskId: 'dependent', dependencies: ['optional'] }));
    const failedArchive = await run(archiveArgs);
    expect(failedArchive.exitCode).toBe(1);
    expect(failedArchive.stdout + failedArchive.stderr).toContain('not archive-ready');
    expect(await fs.stat(tasksPath)).toBeTruthy();
    expect((await cancel('dependent')).exitCode).toBe(0);
    const ready = await run(readyArgs);
    expect(ready.exitCode, ready.stderr + ready.stdout).toBe(0);
    expect(JSON.parse(ready.stdout)).toMatchObject({ ready: true, total: 2, verifiedDoneCount: 0 });
    const archive = await run(archiveArgs);
    expect(archive.exitCode, archive.stdout + archive.stderr).toBe(0);
    await expect(fs.stat(tasksPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('preserves standard Markdown spec-driven archive behavior without regression', async () => {
    const mdDir = path.join(tempRoot, 'local-md');
    const env = isolatedEnv(path.join(tempRoot, 'home-md'));
    await fs.mkdir(mdDir, { recursive: true });
    expect((await runCLI(['init', '--tools', 'none'], { cwd: mdDir, env })).exitCode).toBe(0);

    const changeDir = JSON.parse(
      (await runCLI(['new', 'change', 'md-regression', '--json'], { cwd: mdDir, env })).stdout
    ).change.path as string;
    await fs.writeFile(
      path.join(changeDir, 'proposal.md'),
      '# Why\n\nAdd billing.\n\n# What Changes\n\n- Add billing spec.\n',
      'utf-8'
    );
    await fs.mkdir(path.join(changeDir, 'specs', 'billing'), { recursive: true });
    await fs.writeFile(
      path.join(changeDir, 'specs', 'billing', 'spec.md'),
      [
        '# Spec Delta',
        '',
        '## Purpose',
        'Billing rules.',
        '',
        '## ADDED Requirements',
        '',
        '### Requirement: Invoice generation',
        'System SHALL generate monthly invoices.',
        '',
        '#### Scenario: Monthly run',
        '- **WHEN** billing cycle closes',
        '- **THEN** an invoice is generated',
        '',
      ].join('\n'),
      'utf-8'
    );
    await fs.writeFile(path.join(changeDir, 'tasks.md'), '- [x] 1.1 Implement billing\n', 'utf-8');

    const res = await runCLI(['archive', 'md-regression', '-y', '--json'], { cwd: mdDir, env });
    expect(res.exitCode, res.stdout + res.stderr).toBe(0);
    const json = JSON.parse(res.stdout);
    expect(json.archive.change).toBe('md-regression');

    const mainMd = await fs.readFile(path.join(mdDir, 'openspec', 'specs', 'billing', 'spec.md'), 'utf-8');
    expect(mainMd).toContain('### Requirement: Invoice generation');
  });
});
