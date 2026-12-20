import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ORG_TASK_GRAPH_FILENAME,
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphPaths,
  validatePersistedOrgTaskGraph,
} from '../../src/core/org-task-graph-store.js';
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
      '\uFEFF' + [
        '#+TITLE: Tasks',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Implementation',
        ':PROPERTIES:',
        ':ID: impl',
        ':END:',
        '',
      ].join('\r\n'),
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
      '#+TITLE: Tasks\n#+OPENSPEC_TASK_MODEL: leaf-v1\n#+TODO: TODO DOING | DONE CANCELLED\n\n* TODO Pending\n:PROPERTIES:\n:ID: t1\n:END:\n** Acceptance Criteria\nPass.\n',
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
      '#+TITLE: Tasks\n#+OPENSPEC_TASK_MODEL: leaf-v1\n#+TODO: TODO DOING | DONE CANCELLED\n\n* TODO Still pending\n:PROPERTIES:\n:ID: t1\n:END:\n** Acceptance Criteria\nDone.\n',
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
      '#+TITLE: Tasks\n#+OPENSPEC_TASK_MODEL: leaf-v1\n#+TODO: TODO DOING | DONE CANCELLED\n\n* TODO Verify legacy removal\n:PROPERTIES:\n:ID: t1\n:END:\n** Acceptance Criteria\nDone.\n',
      'utf-8'
    );
    expect(
      (
        await runCLI(
          ['task', 'start', 'id:t1', '--change', 'retire-legacy', '--json'],
          { cwd: projectDir, env }
        )
      ).exitCode
    ).toBe(0);
    expect(
      (
        await runCLI(
          [
            'task',
            'evidence',
            'id:t1',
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
        await runCLI(['task', 'done', 'id:t1', '--change', 'retire-legacy', '--json'], {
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
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Optional', ':PROPERTIES:', ':ID: optional', ':END:',
      '* TODO Dependent', ':PROPERTIES:', ':ID: dependent', ':DEPENDS_ON: optional', ':END:', '',
      '** Acceptance Criteria',
      '- Dependent check',
      '',
    ].join('\n'));
    const run = (args: string[]) => runCLI(args, { cwd: tempRoot, env });
    const cancel = (id: string) => run(['task', 'cancel', `id:${id}`, '--change', 'cancel-gate', '--reason', 'No longer needed']);
    expect((await cancel('optional')).exitCode).toBe(0);
    const readyArgs = ['task', 'ready', '--change', 'cancel-gate', '--json'];
    const archiveArgs = ['archive', 'cancel-gate', '--yes', '--json'];
    const blocked = await run(readyArgs);
    expect(blocked.exitCode).toBe(1);
    const blockedIssues = JSON.parse(blocked.stdout).issues;
    expect(blockedIssues).not.toContainEqual(
      expect.objectContaining({ code: 'unsatisfied_dependency', taskId: 'dependent' })
    );
    expect(blockedIssues).toContainEqual(
      expect.objectContaining({ code: 'incomplete_task', taskId: 'dependent' })
    );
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
    await fs.writeFile(path.join(mdDir, 'openspec', 'config.yaml'), 'schema: spec-driven\n');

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

  it('uses unified leaf execution readiness for task ready and default archive in leaf-v1', async () => {
    const env = isolatedEnv(path.join(tempRoot, 'home-leaf'));
    const openSpecDir = path.join(tempRoot, 'openspec');
    await fs.mkdir(openSpecDir, { recursive: true });
    await fs.writeFile(path.join(openSpecDir, 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    const run = (args: string[]) => runCLI(args, { cwd: tempRoot, env });

    const blockedChangeDir = path.join(openSpecDir, 'changes', 'leaf-cancel-gate');
    await fs.mkdir(blockedChangeDir, { recursive: true });
    await fs.writeFile(
      path.join(blockedChangeDir, '.openspec.yaml'),
      'schema: spec-driven-org\nskip_specs: true\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(blockedChangeDir, 'proposal.org'),
      '* Why\nVerify leaf readiness and archive gating.\n* What Changes\nNo spec changes.\n',
      'utf-8'
    );
    const blockedTasksPath = path.join(blockedChangeDir, 'tasks.org');
    const initialBlockedTasks =
      '\uFEFF' +
      [
        '#+TITLE: Leaf Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Parent Scope',
        ':PROPERTIES:',
        ':ID: parent-scope',
        ':END:',
        '** DOING Verified Child',
        ':PROPERTIES:',
        ':ID: leaf-1',
        ':END:',
        '*** Acceptance Criteria',
        '- Criterion one',
        '** DOING Cancelled Child',
        ':PROPERTIES:',
        ':ID: leaf-2',
        ':END:',
        '*** Acceptance Criteria',
        '- Criterion two',
        '* TODO Downstream Leaf',
        ':PROPERTIES:',
        ':ID: down-leaf',
        ':DEPENDS_ON: parent-scope',
        ':END:',
        '** Acceptance Criteria',
        '- Downstream criterion',
        '',
      ].join('\r\n');
    await fs.writeFile(blockedTasksPath, initialBlockedTasks, 'utf-8');

    // Verify leaf-1 + down-leaf DONE cleanly, leaving leaf-2 DOING.
    expect(
      (
        await run([
          'task',
          'evidence',
          'id:leaf-1',
          '--change',
          'leaf-cancel-gate',
          '--result',
          'pass',
          '--body',
          'Leaf 1 verified',
          '--json',
        ])
      ).exitCode
    ).toBe(0);
    expect((await run(['task', 'done', 'id:leaf-1', '--change', 'leaf-cancel-gate', '--json'])).exitCode).toBe(0);

    // Cancel leaf-2 -> parent-scope closes because DONE and CANCELLED both settle; the cancelled
    // leaf is not content-delivered, but the parent entry gate is satisfied for downstream work.
    expect(
      (
        await run([
          'task',
          'cancel',
          'id:leaf-2',
          '--change',
          'leaf-cancel-gate',
          '--reason',
          'Dropped child leaf',
          '--json',
        ])
      ).exitCode
    ).toBe(0);

    const blockedSha = computeOrgTaskSourceSha256(await fs.readFile(blockedTasksPath));
    const blockedGraphPath = resolveOrgTaskGraphPaths(blockedChangeDir, 'tasks.org', {
      env,
      sourceSha256: blockedSha,
    }).graphPath;
    const preArchiveGraph = JSON.parse(await fs.readFile(blockedGraphPath, 'utf-8'));
    expect(preArchiveGraph.formatVersion).toBe(1);
    await fs.rm(blockedGraphPath);

    const beforeCheckBytes = await fs.readFile(blockedTasksPath);
    const blockedArchive = await run(['archive', 'leaf-cancel-gate', '--yes', '--json']);
    expect(blockedArchive.exitCode).toBe(1);
    expect(blockedArchive.stdout + blockedArchive.stderr).toContain('not archive-ready');
    expect(await fs.readFile(blockedTasksPath)).toEqual(beforeCheckBytes);
    await expect(fs.stat(blockedGraphPath)).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const partialReady = await run(['task', 'ready', '--change', 'leaf-cancel-gate', '--json']);
    expect(partialReady.exitCode).toBe(1);
    const partialJson = JSON.parse(partialReady.stdout);
    expect(partialJson).toMatchObject({
      ready: false,
      total: 3,
      doneCount: 1,
      verifiedDoneCount: 1,
      cancelledCount: 1,
      closedCount: 2,
    });
    expect(partialJson.issues).toContainEqual(
      expect.objectContaining({ code: 'incomplete_task', taskId: 'down-leaf' })
    );
    expect(partialJson.issues).not.toContainEqual(
      expect.objectContaining({ code: 'unsatisfied_dependency', taskId: 'down-leaf' })
    );
    expect(await fs.readFile(blockedTasksPath)).toEqual(beforeCheckBytes);
    const blockedGraph = JSON.parse(
      await fs.readFile(blockedGraphPath, 'utf-8')
    );
    expect(blockedGraph.formatVersion).toBe(1);
    expect(
      blockedGraph.nodes.find((node: { taskId: string }) => node.taskId === 'parent-scope')?.delivery
    ).toMatchObject({ closed: true, delivered: false });
    expect(
      blockedGraph.nodes.find((node: { taskId: string }) => node.taskId === 'down-leaf')?.entry.ready
    ).toBe(true);

    // Now cancel down-leaf as well -> 1 verified DONE + 2 cancelled = 3 closed, no undelivered blocker.
    expect(
      (
        await run([
          'task',
          'cancel',
          'id:down-leaf',
          '--change',
          'leaf-cancel-gate',
          '--reason',
          'Drop downstream because parent was not delivered',
          '--json',
        ])
      ).exitCode
    ).toBe(0);

    const closedReady = await run(['task', 'ready', '--change', 'leaf-cancel-gate', '--json']);
    expect(closedReady.exitCode, closedReady.stdout + closedReady.stderr).toBe(0);
    expect(JSON.parse(closedReady.stdout)).toMatchObject({
      ready: true,
      total: 3,
      doneCount: 1,
      verifiedDoneCount: 1,
      cancelledCount: 2,
      closedCount: 3,
      issues: [],
    });

    const closedArchive = await run(['archive', 'leaf-cancel-gate', '--yes', '--json']);
    expect(closedArchive.exitCode, closedArchive.stdout + closedArchive.stderr).toBe(0);
    const archiveEntries = await fs.readdir(path.join(openSpecDir, 'changes', 'archive'));
    const archivedCancelled = archiveEntries.find((name) => name.endsWith('-leaf-cancel-gate'));
    expect(archivedCancelled).toBeDefined();
    const archivedOrg = await fs.readFile(
      path.join(openSpecDir, 'changes', 'archive', archivedCancelled!, 'tasks.org'),
      'utf-8'
    );
    expect(archivedOrg.startsWith('\uFEFF')).toBe(true);
    expect(archivedOrg).toContain('\r\n');
    expect(archivedOrg.replace(/\r\n/g, '')).not.toContain('\n');
    expect(archivedOrg).toContain('* DONE Parent Scope\r\n');
    await expect(
      fs.stat(path.join(openSpecDir, 'changes', 'archive', archivedCancelled!, 'tasks.md'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
    const archivedCancelledDir = path.join(openSpecDir, 'changes', 'archive', archivedCancelled!);
    await expect(fs.stat(path.join(archivedCancelledDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    const archivedTasksPath = path.join(archivedCancelledDir, 'tasks.org');
    const archivedSha = computeOrgTaskSourceSha256(await fs.readFile(archivedTasksPath));
    const archivedGraphPath = resolveOrgTaskGraphPaths(blockedChangeDir, 'tasks.org', {
      env,
      sourceSha256: archivedSha,
    }).graphPath;
    await expect(fs.stat(archivedGraphPath).catch(() => null)).resolves.toBeDefined();

    // Delivered parent with TODO heading & no parent criteria unblocks downstream & archives cleanly.
    const passChangeDir = path.join(openSpecDir, 'changes', 'leaf-parent-pass');
    await fs.mkdir(passChangeDir, { recursive: true });
    await fs.writeFile(
      path.join(passChangeDir, '.openspec.yaml'),
      'schema: spec-driven-org\nskip_specs: true\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(passChangeDir, 'proposal.org'),
      '* Why\nVerify TODO parent delivery passes archive.\n* What Changes\nNo spec changes.\n',
      'utf-8'
    );
    const passTasksPath = path.join(passChangeDir, 'tasks.org');
    await fs.writeFile(
      passTasksPath,
      [
        '#+TITLE: Pass Parent Tasks',
        '#+STARTUP: num',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Parent Container',
        ':PROPERTIES:',
        ':ID: p-1',
        ':END:',
        '** DOING Leaf A',
        ':PROPERTIES:',
        ':ID: a-1',
        ':END:',
        '*** Acceptance Criteria',
        '- Criterion A',
        '** DOING Leaf B',
        ':PROPERTIES:',
        ':ID: b-1',
        ':END:',
        '*** Acceptance Criteria',
        '- Criterion B',
        '* TODO Downstream Leaf',
        ':PROPERTIES:',
        ':ID: c-1',
        ':DEPENDS_ON: p-1',
        ':END:',
        '** Acceptance Criteria',
        '- Criterion C',
        '',
      ].join('\n'),
      'utf-8'
    );

    for (const id of ['a-1', 'b-1', 'c-1']) {
      expect(
        (
          await run([
            'task',
            'evidence',
            `id:${id}`,
            '--change',
            'leaf-parent-pass',
            '--result',
            'pass',
            '--body',
            `Passed ${id}`,
            '--json',
          ])
        ).exitCode
      ).toBe(0);
      if (id === 'c-1') {
        expect(
          (await run(['task', 'start', `id:${id}`, '--change', 'leaf-parent-pass', '--json'])).exitCode
        ).toBe(0);
      }
      expect(
        (await run(['task', 'done', `id:${id}`, '--change', 'leaf-parent-pass', '--json'])).exitCode
      ).toBe(0);
    }

    const beforePassReady = await fs.readFile(passTasksPath);
    const passReady = await run(['task', 'ready', '--change', 'leaf-parent-pass', '--json']);
    expect(passReady.exitCode, passReady.stdout + passReady.stderr).toBe(0);
    expect(JSON.parse(passReady.stdout)).toMatchObject({
      ready: true,
      total: 3,
      doneCount: 3,
      verifiedDoneCount: 3,
      cancelledCount: 0,
      closedCount: 3,
      issues: [],
      parents: [expect.objectContaining({ taskId: 'p-1', delivered: true, closed: true })],
    });
    expect(await fs.readFile(passTasksPath)).toEqual(beforePassReady);

    const passArchive = await run(['archive', 'leaf-parent-pass', '--yes', '--json']);
    expect(passArchive.exitCode, passArchive.stdout + passArchive.stderr).toBe(0);
  }, 45_000);

  it('verifies nested cwd, --store isolation, CRLF+BOM, stale preview, reopen rework, archive gates, and graph recovery end-to-end', async () => {
    const base = realpathSync(tempRoot);
    const storeRoot = path.join(base, 'ext-store');
    const localProject = path.join(base, 'local-project');
    const localChangeDir = path.join(localProject, 'openspec', 'changes', 'local-only');
    const localTasksPath = path.join(localChangeDir, 'tasks.org');
    const nestedCwd = path.join(localProject, 'packages', 'app', 'src');
    const env = isolatedEnv(path.join(base, 'home'));

    await fs.mkdir(storeRoot, { recursive: true });
    await fs.mkdir(localChangeDir, { recursive: true });
    await fs.mkdir(nestedCwd, { recursive: true });

    const localSentinel = [
      '#+TITLE: Local Sentinel Tasks',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Stay Untouched',
      ':PROPERTIES:',
      ':ID: local-1',
      ':END:',
      '** Acceptance Criteria',
      '- Untouched when targeting external --store',
      '',
    ].join('\n');
    await fs.writeFile(
      path.join(localChangeDir, '.openspec.yaml'),
      'schema: spec-driven-org\nskip_specs: true\n',
      'utf-8'
    );
    await fs.writeFile(localTasksPath, localSentinel, 'utf-8');
    const localSentinelBytes = await fs.readFile(localTasksPath);

    expect(
      (
        await runCLI(
          ['store', 'setup', 'ext-store', '--path', storeRoot, '--no-init-git', '--json'],
          { cwd: base, env }
        )
      ).exitCode
    ).toBe(0);

    const changeDir = path.join(storeRoot, 'openspec', 'changes', 'xplat-gate');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.openspec.yaml'),
      'schema: spec-driven-org\nskip_specs: true\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'proposal.org'),
      '* Why\nCross-platform E2E leaf graph verification.\n* What Changes\nNo spec changes.\n',
      'utf-8'
    );

    const tasksPath = path.join(changeDir, 'tasks.org');
    const graphPath = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);
    await fs.writeFile(
      tasksPath,
      '\uFEFF' +
        [
          '#+TITLE: Cross-Platform Gate Tasks',
          '#+STARTUP: num',
          '#+OPENSPEC_TASK_MODEL: leaf-v1',
          '#+TODO: TODO DOING | DONE CANCELLED',
          '',
          '* TODO Primary Scope',
          ':PROPERTIES:',
          ':ID: p1',
          ':END:',
          '** TODO Core Leaf',
          ':PROPERTIES:',
          ':ID: a1',
          ':END:',
          '*** Acceptance Criteria',
          '- Core passes v1',
          '* TODO Downstream Leaf',
          ':PROPERTIES:',
          ':ID: b1',
          ':DEPENDS_ON: p1',
          ':END:',
          '** Acceptance Criteria',
          '- Downstream passes',
          '* TODO Optional Scope',
          ':PROPERTIES:',
          ':ID: p2',
          ':END:',
          '** TODO Optional Leaf',
          ':PROPERTIES:',
          ':ID: c1',
          ':END:',
          '*** Acceptance Criteria',
          '- Optional passes',
          '* TODO Waiting On Optional',
          ':PROPERTIES:',
          ':ID: d1',
          ':DEPENDS_ON: p2',
          ':END:',
          '** Acceptance Criteria',
          '- Needs optional',
          '',
        ].join('\r\n'),
      'utf-8'
    );

    const runExt = (args: string[]) => runCLI(args, { cwd: nestedCwd, env });
    const runTask = (args: string[]) =>
      runExt(['task', ...args, '--change', 'xplat-gate', '--store', 'ext-store', '--json']);

    const assertPersistedState = async (
      checkGraph?: (graph: NonNullable<ReturnType<typeof validatePersistedOrgTaskGraph> & { valid: true }>['graph']) => void
    ) => {
      const sourceBytes = await fs.readFile(tasksPath);
      const sourceText = sourceBytes.toString('utf-8');
      expect(sourceText.startsWith('\uFEFF')).toBe(true);
      expect(sourceText).toContain('\r\n');
      expect(sourceText.replace(/\r\n/g, '')).not.toContain('\n');

      const sha = computeOrgTaskSourceSha256(sourceBytes);
      const cachedGraphPath = resolveOrgTaskGraphPaths(changeDir, 'tasks.org', {
        env,
        sourceSha256: sha,
      }).graphPath;
      const validated = validatePersistedOrgTaskGraph(await fs.readFile(cachedGraphPath, 'utf-8'), {
        sourcePath: 'tasks.org',
        sourceSha256: sha,
      });
      expect(validated.valid).toBe(true);
      if (!validated.valid) throw new Error(validated.message);
      if (checkGraph) checkGraph(validated.graph);

      expect((await fs.readdir(changeDir)).sort()).toEqual([
        '.openspec.yaml',
        'proposal.org',
        'tasks.org',
      ]);
      expect(Buffer.compare(await fs.readFile(localTasksPath), localSentinelBytes)).toBe(0);
      await expect(fs.stat(path.join(localChangeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      return { sourceBytes, sha, graph: validated.graph };
    };

    // 1. Preview non-writing + stale preview rejection.
    const editPreview = await runTask(['edit', 'id:a1', '--title', 'Core Leaf Renamed', '--preview']);
    expect(editPreview.exitCode, editPreview.stdout + editPreview.stderr).toBe(0);
    const stalePreviewHash = JSON.parse(editPreview.stdout).previewHash as string;
    await expect(fs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const started = await runTask(['start', 'id:a1']);
    expect(started.exitCode, started.stdout + started.stderr).toBe(0);
    const afterStart = await assertPersistedState((g) => {
      expect(g.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');
    });

    const staleEdit = await runTask([
      'edit',
      'id:a1',
      '--title',
      'Core Leaf Renamed',
      '--preview-hash',
      stalePreviewHash,
    ]);
    expect(staleEdit.exitCode).toBe(1);
    expect(JSON.parse(staleEdit.stdout).status[0].code).toBe('preview_hash_mismatch');
    expect(Buffer.compare(await fs.readFile(tasksPath), afterStart.sourceBytes)).toBe(0);
    await assertPersistedState();

    // 2. Evidence -> done -> reopen -> downstream blocked -> fresh pass recovery -> reopen --continue.
    expect((await runTask(['evidence', 'id:a1', '--result', 'pass', '--body', 'Pass v1'])).exitCode).toBe(0);
    expect((await runTask(['done', 'id:a1'])).exitCode).toBe(0);
    await assertPersistedState((g) => {
      expect(g.nodes.find((n) => n.taskId === 'p1')?.delivery.delivered).toBe(true);
      expect(g.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(true);
    });

    expect((await runTask(['reopen', 'id:a1', '--reason', 'Rework needed'])).exitCode).toBe(0);
    await assertPersistedState((g) => {
      expect(g.nodes.find((n) => n.taskId === 'a1')?.state).toBe('TODO');
      expect(g.nodes.find((n) => n.taskId === 'p1')?.delivery.delivered).toBe(false);
      expect(g.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(false);
    });
    expect(await fs.readFile(tasksPath, 'utf-8')).toContain('* TODO Downstream Leaf\r\n');
    const blockedStartB1 = await runTask(['start', 'id:b1']);
    expect(blockedStartB1.exitCode).toBe(1);
    expect(JSON.parse(blockedStartB1.stdout).status[0].code).toBe('unsatisfied_dependency');

    expect((await runTask(['start', 'id:a1'])).exitCode).toBe(0);
    expect((await runTask(['evidence', 'id:a1', '--result', 'pass', '--body', 'Recovered pass v1'])).exitCode).toBe(0);
    expect((await runTask(['done', 'id:a1'])).exitCode).toBe(0);
    await assertPersistedState((g) => {
      expect(g.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(true);
    });

    const reopenCont = await runTask(['reopen', 'id:a1', '--continue', '--reason', 'Atomic check']);
    expect(reopenCont.exitCode).toBe(0);
    await assertPersistedState((g) => {
      expect(g.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');
      expect(g.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(false);
    });
    expect((await runTask(['evidence', 'id:a1', '--result', 'pass', '--body', 'Pass after continue'])).exitCode).toBe(0);
    expect((await runTask(['done', 'id:a1'])).exitCode).toBe(0);

    expect((await runTask(['start', 'id:b1'])).exitCode).toBe(0);
    expect((await runTask(['evidence', 'id:b1', '--result', 'pass', '--body', 'Downstream verified'])).exitCode).toBe(0);
    expect((await runTask(['done', 'id:b1'])).exitCode).toBe(0);

    // 3. Stale evidence invalidation blocks ready & default archive until fresh pass.
    await runConfirmedTaskMutation(
      ['task', 'edit', 'id:a1', '--change', 'xplat-gate', '--store', 'ext-store', '--criteria', '- Core passes v2'],
      nestedCwd,
      env
    );
    await assertPersistedState((g) => {
      expect(g.nodes.find((n) => n.taskId === 'a1')?.delivery.evidence?.status).toBe('stale_evidence');
      expect(g.nodes.find((n) => n.taskId === 'p1')?.delivery.delivered).toBe(false);
    });
    const staleReady = await runTask(['ready']);
    expect(staleReady.exitCode).toBe(1);
    expect(JSON.parse(staleReady.stdout).issues).toContainEqual(
      expect.objectContaining({ code: 'stale_evidence', taskId: 'a1' })
    );
    const staleArchive = await runExt(['archive', 'xplat-gate', '-y', '--store', 'ext-store', '--json']);
    expect(staleArchive.exitCode).toBe(1);
    expect(JSON.parse(staleArchive.stdout).status[0].code).toBe('archive_org_tasks_not_ready');

    expect((await runTask(['evidence', 'id:a1', '--result', 'pass', '--body', 'Pass v2'])).exitCode).toBe(0);
    await assertPersistedState((g) => {
      expect(g.nodes.find((n) => n.taskId === 'a1')?.delivery.evidence?.status).toBe('verified_pass');
      expect(g.nodes.find((n) => n.taskId === 'p1')?.delivery.delivered).toBe(true);
    });

    // 4. Cancel c1 closes p2 and releases d1; archive still fails until d1 is cancelled.
    expect((await runTask(['cancel', 'id:c1', '--reason', 'Dropped optional'])).exitCode).toBe(0);
    await assertPersistedState((g) => {
      expect(g.nodes.find((n) => n.taskId === 'p2')?.delivery).toMatchObject({
        closed: true,
        delivered: false,
      });
      expect(g.nodes.find((n) => n.taskId === 'd1')?.entry.ready).toBe(true);
    });
    const cancelBlockedArchive = await runExt(['archive', 'xplat-gate', '-y', '--store', 'ext-store', '--json']);
    expect(cancelBlockedArchive.exitCode).toBe(1);

    expect((await runTask(['cancel', 'id:d1', '--reason', 'Drop waiting leaf'])).exitCode).toBe(0);
    const readyFinal = await runTask(['ready']);
    expect(readyFinal.exitCode, readyFinal.stdout + readyFinal.stderr).toBe(0);
    expect(JSON.parse(readyFinal.stdout)).toMatchObject({
      ready: true,
      total: 4,
      verifiedDoneCount: 2,
      cancelledCount: 2,
      closedCount: 4,
    });

    // 5. Missing, corrupt, and hash-mismatched graph recovery without altering tasks.org bytes.
    const stableSourceBytes = await fs.readFile(tasksPath);
    const cachedGraphPath = resolveOrgTaskGraphPaths(changeDir, 'tasks.org', {
      env,
      sourceSha256: computeOrgTaskSourceSha256(stableSourceBytes),
    }).graphPath;
    await fs.rm(cachedGraphPath);
    expect((await runTask(['next'])).exitCode).toBe(0);
    await assertPersistedState();
    expect(Buffer.compare(await fs.readFile(tasksPath), stableSourceBytes)).toBe(0);

    await fs.writeFile(cachedGraphPath, '{corrupt', 'utf-8');
    expect((await runTask(['ready'])).exitCode).toBe(0);
    await assertPersistedState();

    const wrongHashGraph = JSON.parse(await fs.readFile(cachedGraphPath, 'utf-8')) as Record<string, unknown>;
    wrongHashGraph.sourceSha256 = '0'.repeat(64);
    await fs.writeFile(cachedGraphPath, JSON.stringify(wrongHashGraph), 'utf-8');
    expect((await runTask(['ready'])).exitCode).toBe(0);
    await assertPersistedState();
    expect(Buffer.compare(await fs.readFile(tasksPath), stableSourceBytes)).toBe(0);

    // 6. Default archive succeeds in external store and leaves local sentinel untouched.
    const archived = await runExt(['archive', 'xplat-gate', '-y', '--store', 'ext-store', '--json']);
    expect(archived.exitCode, archived.stdout + archived.stderr).toBe(0);
    const archiveEntries = await fs.readdir(path.join(storeRoot, 'openspec', 'changes', 'archive'));
    const archivedName = archiveEntries.find((name) => name.endsWith('-xplat-gate'));
    expect(archivedName).toBeDefined();
    const archivedTasks = await fs.readFile(
      path.join(storeRoot, 'openspec', 'changes', 'archive', archivedName!, 'tasks.org'),
      'utf-8'
    );
    expect(archivedTasks.startsWith('\uFEFF')).toBe(true);
    expect(archivedTasks).not.toMatch(/[^\r]\n/);
    expect(Buffer.compare(await fs.readFile(localTasksPath), localSentinelBytes)).toBe(0);
  }, 60_000);

  it('propagates WAITING and ABORTED through --store, blocks default archive on abort, and releases after cancel', async () => {
    const storeRoot = path.join(tempRoot, 'abort-store');
    const nestedCwd = path.join(tempRoot, 'outside', 'packages', 'app');
    const env = isolatedEnv(path.join(tempRoot, 'abort-home'));

    await fs.mkdir(storeRoot, { recursive: true });
    await fs.mkdir(nestedCwd, { recursive: true });

    expect(
      (
        await runCLI(
          ['store', 'setup', 'abort-store', '--path', storeRoot, '--no-init-git', '--json'],
          { cwd: tempRoot, env }
        )
      ).exitCode
    ).toBe(0);

    const changeDir = path.join(storeRoot, 'openspec', 'changes', 'abort-gate');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.openspec.yaml'),
      'schema: spec-driven-org\nskip_specs: true\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'proposal.org'),
      '* Why\nCross-platform abort gate verification.\n* What Changes\nNo spec changes.\n',
      'utf-8'
    );

    const tasksPath = path.join(changeDir, 'tasks.org');
    const graphPath = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);
    await fs.writeFile(
      tasksPath,
      '\uFEFF' +
        [
          '#+TITLE: Abort Gate Tasks',
          '#+STARTUP: num',
          '#+OPENSPEC_TASK_MODEL: leaf-v1',
          '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
          '',
          '* TODO Delivered branch',
          ':PROPERTIES:',
          ':ID: p-done',
          ':END:',
          '** TODO Ship API',
          ':PROPERTIES:',
          ':ID: l-done',
          ':END:',
          '*** Acceptance Criteria',
          '- API ships',
          '',
          '* TODO Failed branch',
          ':PROPERTIES:',
          ':ID: p-failed',
          ':END:',
          '** TODO Ship worker',
          ':PROPERTIES:',
          ':ID: l-abort',
          ':END:',
          '*** Acceptance Criteria',
          '- Worker ships',
          '',
          '* TODO Downstream',
          ':PROPERTIES:',
          ':ID: l-downstream',
          ':DEPENDS_ON: l-abort',
          ':END:',
          '*** Acceptance Criteria',
          '- Downstream ships',
          '',
        ].join('\r\n'),
      'utf-8'
    );

    const runTask = (args: string[]) =>
      runCLI(['task', ...args, '--change', 'abort-gate', '--store', 'abort-store', '--json'], {
        cwd: nestedCwd,
        env,
      });
    const runArchive = () =>
      runCLI(['archive', 'abort-gate', '-y', '--store', 'abort-store', '--json'], {
        cwd: nestedCwd,
        env,
      });

    const assertSourceFidelity = async () => {
      const bytes = await fs.readFile(tasksPath);
      const text = bytes.toString('utf-8');
      expect(text.startsWith('\uFEFF')).toBe(true);
      expect(text).toContain('\r\n');
      expect(text.replace(/\r\n/g, '')).not.toContain('\n');
      return { bytes, text };
    };

    const assertGraph = async (
      check: (graph: NonNullable<ReturnType<typeof validatePersistedOrgTaskGraph> & { valid: true }>['graph']) => void
    ) => {
      const { bytes } = await assertSourceFidelity();
      const cachedGraphPath = resolveOrgTaskGraphPaths(changeDir, 'tasks.org', {
        env,
        sourceSha256: computeOrgTaskSourceSha256(bytes),
      }).graphPath;
      const validated = validatePersistedOrgTaskGraph(await fs.readFile(cachedGraphPath, 'utf-8'), {
        sourcePath: 'tasks.org',
        sourceSha256: computeOrgTaskSourceSha256(bytes),
      });
      expect(validated.valid).toBe(true);
      if (!validated.valid) throw new Error(validated.message);
      check(validated.graph);
    };

    // 1. A delivered branch closes normally while the other branch is still open.
    expect((await runTask(['start', 'id:l-done'])).exitCode).toBe(0);
    expect((await runTask(['evidence', 'id:l-done', '--result', 'pass', '--body', 'API shipped'])).exitCode).toBe(0);
    expect((await runTask(['done', 'id:l-done'])).exitCode).toBe(0);
    await assertGraph((graph) => {
      expect(graph.nodes.find((node) => node.taskId === 'p-done')).toMatchObject({
        state: 'DONE',
        materializedState: 'DONE',
      });
    });

    // 2. Abort writes ABORTED and a failure record, materializes the parent WAITING,
    // and blocks the dependent leaf.
    expect((await runTask(['start', 'id:l-abort'])).exitCode).toBe(0);
    const aborted = await runTask(['abort', 'id:l-abort', '--reason', 'Upstream service removed']);
    expect(aborted.exitCode, aborted.stdout + aborted.stderr).toBe(0);
    expect(JSON.parse(aborted.stdout)).toMatchObject({
      applied: true,
      details: { taskId: 'l-abort', state: 'ABORTED', reason: 'Upstream service removed' },
    });

    const afterAbort = await assertSourceFidelity();
    expect(afterAbort.text).toContain('* WAITING Failed branch');
    expect(afterAbort.text).toContain('** ABORTED Ship worker');
    expect(afterAbort.text).toContain('*** Cancellation');
    expect(afterAbort.text).toContain('Upstream service removed');

    await assertGraph((graph) => {
      expect(graph.nodes.find((node) => node.taskId === 'l-abort')).toMatchObject({
        state: 'ABORTED',
        materializedState: 'ABORTED',
      });
      expect(graph.nodes.find((node) => node.taskId === 'p-failed')).toMatchObject({
        state: 'WAITING',
        materializedState: 'WAITING',
      });
      expect(graph.nodes.find((node) => node.taskId === 'l-downstream')?.entry).toMatchObject({
        ready: false,
      });
      expect(graph.nodes.find((node) => node.taskId === 'l-downstream')?.entry.blockedBy).toContainEqual(
        expect.objectContaining({ dependencyId: 'l-abort', reason: 'aborted' })
      );
    });

    const abortedGraphJson = await runCLI(
      ['task', 'graph', '--change', 'abort-gate', '--store', 'abort-store', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(abortedGraphJson.exitCode, abortedGraphJson.stdout + abortedGraphJson.stderr).toBe(0);
    const abortedProjection = JSON.parse(abortedGraphJson.stdout).graph;
    expect(
      abortedProjection.nodes.find((node: { id: string }) => node.id === 'p-failed')
    ).toMatchObject({ materializedState: 'WAITING', staleStates: false });
    expect(
      abortedProjection.nodes.find((node: { id: string }) => node.id === 'l-abort')
    ).toMatchObject({ materializedState: 'ABORTED', staleStates: false });

    const abortedGraphText = await runCLI(
      ['task', 'graph', '--change', 'abort-gate', '--store', 'abort-store'],
      { cwd: nestedCwd, env }
    );
    expect(abortedGraphText.exitCode, abortedGraphText.stdout + abortedGraphText.stderr).toBe(0);
    expect(abortedGraphText.stdout).toContain('WAITING');
    expect(abortedGraphText.stdout).toContain('ABORTED');

    // 3. task ready and default archive agree that the aborted subtree blocks.
    const blockedReady = await runTask(['ready']);
    expect(blockedReady.exitCode).toBe(1);
    const blockedReadyJson = JSON.parse(blockedReady.stdout);
    expect(blockedReadyJson).toMatchObject({
      ready: false,
      total: 3,
      abortedCount: 1,
      cancelledCount: 0,
      closedCount: 1,
    });
    expect(blockedReadyJson.issues).toContainEqual(
      expect.objectContaining({ code: 'incomplete_task', taskId: 'l-abort' })
    );

    const blockedArchive = await runArchive();
    expect(blockedArchive.exitCode).toBe(1);
    expect(JSON.parse(blockedArchive.stdout).status[0].code).toBe('archive_org_tasks_not_ready');
    await expect(fs.stat(changeDir)).resolves.toBeTruthy();

    // 4. Reopen retries the leaf, then cancel closes it; the parent leaves WAITING and
    // the dependent leaf becomes ready.
    const reopened = await runTask([
      'reopen',
      'id:l-abort',
      '--continue',
      '--reason',
      'Retry after upstream fix',
    ]);
    expect(reopened.exitCode, reopened.stdout + reopened.stderr).toBe(0);
    await assertGraph((graph) => {
      expect(graph.nodes.find((node) => node.taskId === 'l-abort')?.state).toBe('DOING');
      expect(graph.nodes.find((node) => node.taskId === 'p-failed')?.materializedState).toBe('DOING');
      expect(graph.nodes.find((node) => node.taskId === 'l-downstream')?.entry.ready).toBe(false);
    });

    const cancelled = await runTask([
      'cancel',
      'id:l-abort',
      '--reason',
      'Dropped after failure',
    ]);
    expect(cancelled.exitCode, cancelled.stdout + cancelled.stderr).toBe(0);
    const afterCancel = await assertSourceFidelity();
    expect(afterCancel.text).toContain('* DONE Failed branch');
    expect(afterCancel.text).toContain('** CANCELLED Ship worker');
    expect(afterCancel.text).toContain('Recorded at:');
    expect(afterCancel.text).toContain('Cancelled at');
    expect(afterCancel.text).toContain('Upstream service removed');
    expect(afterCancel.text).toContain('Dropped after failure');

    await assertGraph((graph) => {
      expect(graph.nodes.find((node) => node.taskId === 'l-abort')).toMatchObject({
        state: 'CANCELLED',
        materializedState: 'CANCELLED',
      });
      expect(graph.nodes.find((node) => node.taskId === 'p-failed')).toMatchObject({
        state: 'DONE',
        materializedState: 'DONE',
      });
      expect(graph.nodes.find((node) => node.taskId === 'l-downstream')?.entry.ready).toBe(true);
    });

    // 5. Cancelling instead of aborting releases the subtree; finish the dependent leaf.
    expect((await runTask(['start', 'id:l-downstream'])).exitCode).toBe(0);
    expect(
      (await runTask(['evidence', 'id:l-downstream', '--result', 'pass', '--body', 'Downstream verified']))
        .exitCode
    ).toBe(0);
    expect((await runTask(['done', 'id:l-downstream'])).exitCode).toBe(0);

    const finalReady = await runTask(['ready']);
    expect(finalReady.exitCode, finalReady.stdout + finalReady.stderr).toBe(0);
    expect(JSON.parse(finalReady.stdout)).toMatchObject({
      ready: true,
      total: 3,
      doneCount: 2,
      verifiedDoneCount: 2,
      cancelledCount: 1,
      abortedCount: 0,
      closedCount: 3,
    });

    // 6. Default archive now succeeds, preserving CRLF/BOM in the archived task file.
    const archived = await runArchive();
    expect(archived.exitCode, archived.stdout + archived.stderr).toBe(0);
    const archiveEntries = await fs.readdir(path.join(storeRoot, 'openspec', 'changes', 'archive'));
    const archivedName = archiveEntries.find((name) => name.endsWith('-abort-gate'));
    expect(archivedName).toBeDefined();
    const archivedTasks = await fs.readFile(
      path.join(storeRoot, 'openspec', 'changes', 'archive', archivedName!, 'tasks.org'),
      'utf-8'
    );
    expect(archivedTasks.startsWith('\uFEFF')).toBe(true);
    expect(archivedTasks).toContain('** CANCELLED Ship worker');
    expect(archivedTasks).toContain('Cancelled at');
    expect(archivedTasks).not.toMatch(/[^\r]\n/);
    await expect(fs.stat(changeDir)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 60_000);
});
