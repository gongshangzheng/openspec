import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ArchiveCommand } from '../../src/core/archive.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import {
  computeOrgTaskGraphScopeHash,
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphCachePath,
  resolveOrgTaskGraphCacheRoot,
} from '../../src/core/org-task-graph-store.js';
import { FileSystemUtils } from '../../src/utils/file-system.js';
import { runCLI } from '../helpers/run-cli.js';

function buildVerifiedTasksOrg(eol: '\n' | '\r\n' = '\n', bom = ''): string {
  const criteria1 = 'Core checks pass.';
  const criteria2 = 'Archive checks pass.';
  const sha1 = computeCriteriaSha256(criteria1)!;
  const sha2 = computeCriteriaSha256(criteria2)!;
  return (
    bom +
    [
      '#+TITLE: Tasks',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* DONE Implement core',
      ':PROPERTIES:',
      ':ID: core-1',
      ':END:',
      'Core work.',
      '** Acceptance Criteria',
      criteria1,
      '** Evidence',
      '*** [PASS] 2026-11-29T10:00:00.000Z Verified 1.1',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha1}`,
      ':RECORDED_AT: 2026-11-29T10:00:00.000Z',
      ':END:',
      'passed 1.1',
      '',
      '* DONE Prepare archive',
      ':PROPERTIES:',
      ':ID: prep-2',
      ':DEPENDS_ON: core-1',
      ':END:',
      'Archive prep.',
      '** Acceptance Criteria',
      criteria2,
      '** Evidence',
      '*** [PASS] 2026-11-29T10:05:00.000Z Verified 1.2',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha2}`,
      ':RECORDED_AT: 2026-11-29T10:05:00.000Z',
      ':END:',
      'passed 1.2',
      '',
    ].join(eol)
  );
}

describe('openspec archive for native Org workflow', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-archive-org-'));
    expect((await runCLI(['init', '--tools', 'none'], { cwd })).exitCode).toBe(0);
    await fs.writeFile(path.join(cwd, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  async function scaffoldOrgChange(name: string, specOrg: string, tasksOrg: string): Promise<string> {
    const created = JSON.parse(
      (await runCLI(['new', 'change', name, '--json'], { cwd })).stdout
    ).change;
    const changeDir = created.path as string;
    await fs.writeFile(
      path.join(changeDir, 'proposal.org'),
      '* Why\nSupport Org archiving.\n\n* What Changes\n- Update capability.\n',
      'utf-8'
    );
    await fs.writeFile(path.join(changeDir, 'design.org'), '* Context\nDesign.\n', 'utf-8');
    const capDir = path.join(changeDir, 'specs', 'platform', 'auth');
    await fs.mkdir(capDir, { recursive: true });
    await fs.writeFile(path.join(capDir, 'spec.org'), specOrg, 'utf-8');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), tasksOrg, 'utf-8');
    return changeDir;
  }

  it('archives a verified Org change after sync idempotently while preserving main spec.org headers and CRLF', async () => {
    const mainSpecDir = path.join(cwd, 'openspec', 'specs', 'platform', 'auth');
    await fs.mkdir(mainSpecDir, { recursive: true });
    const mainSpecPath = path.join(mainSpecDir, 'spec.org');
    await fs.writeFile(
      mainSpecPath,
      [
        '#+TITLE: Auth Spec',
        '#+STARTUP: overview',
        '',
        '* Purpose',
        'Authentication specification for platform services.',
        '',
        '* Requirements',
        '** Requirement: Existing token rule',
        'Tokens SHALL expire with *strict* TTL.',
        '*** Scenario: Token expires',
        '- *WHEN* TTL elapses',
        '- *THEN* token is rejected',
        '',
        '** Requirement: Untouched audit rule',
        'Audit SHALL keep ~raw~ entries.',
        '*** Scenario: Audit kept',
        '- *WHEN* login runs',
        '- *THEN* entry is written',
        '',
      ].join('\r\n'),
      'utf-8'
    );

    const deltaSpec = [
      '* MODIFIED Requirements',
      '** Requirement: Existing token rule',
      'Tokens SHALL expire with *strict* TTL and rotation.',
      '*** Scenario: Token expires',
      '- *WHEN* TTL elapses',
      '- *THEN* token is rejected',
      '',
      '*** Scenario: Token rotates',
      '- *WHEN* refresh runs',
      '- *THEN* a new token is issued',
      '',
      '* ADDED Requirements',
      '** Requirement: Session revocation',
      'Users SHALL be able to revoke sessions.',
      '*** Scenario: Revoke active session',
      '- *WHEN* user revokes session',
      '- *THEN* session is invalidated',
      '',
    ].join('\r\n');

    const changeDir = await scaffoldOrgChange(
      'sync-then-archive',
      deltaSpec,
      buildVerifiedTasksOrg('\r\n', '\uFEFF')
    );

    // First sync -> keeps change active and updates main spec.org.
    const syncRes = await runCLI(['sync', 'sync-then-archive', '--json'], { cwd });
    expect(syncRes.exitCode, syncRes.stderr + syncRes.stdout).toBe(0);
    await expect(fs.stat(changeDir)).resolves.toBeDefined();

    // Then archive -> succeeds idempotently without duplicating requirements.
    const archiveRes = await runCLI(['archive', 'sync-then-archive', '-y', '--json'], { cwd });
    expect(archiveRes.exitCode, archiveRes.stderr + archiveRes.stdout).toBe(0);
    const archivedJson = JSON.parse(archiveRes.stdout);
    expect(archivedJson.archive.change).toBe('sync-then-archive');

    const updatedMain = await fs.readFile(mainSpecPath, 'utf-8');
    expect(updatedMain).toContain('#+TITLE: Auth Spec\r\n#+STARTUP: overview\r\n');
    expect(updatedMain).toContain('Audit SHALL keep ~raw~ entries.');
    expect(updatedMain).toContain('** Requirement: Session revocation');
    expect(updatedMain.match(/\*\* Requirement: Session revocation/g)).toHaveLength(1);
    expect(updatedMain).not.toMatch(/[^\r]\n/);

    await expect(fs.stat(changeDir)).rejects.toMatchObject({ code: 'ENOENT' });
    const archivedEntries = await fs.readdir(path.join(cwd, 'openspec', 'changes', 'archive'));
    expect(archivedEntries.some((name) => name.endsWith('-sync-then-archive'))).toBe(true);
    const archivedDir = path.join(
      cwd,
      'openspec',
      'changes',
      'archive',
      archivedEntries.find((name) => name.endsWith('-sync-then-archive'))!
    );
    await expect(fs.stat(path.join(archivedDir, 'tasks.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('blocks Org archive even with -y when tasks are unverified or stale, and allows bypass only with --no-validate -y', async () => {
    const deltaSpec = [
      '* ADDED Requirements',
      '** Requirement: Gated behavior',
      'Gate SHALL block unverified archives.',
      '*** Scenario: Blocked until ready',
      '- *WHEN* evidence is missing or stale',
      '- *THEN* archive aborts',
      '',
    ].join('\n');

    // 1. DONE without evidence -> blocked even with -y.
    const noEvidenceDir = await scaffoldOrgChange(
      'no-evidence',
      deltaSpec,
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* DONE Unverified task',
        ':PROPERTIES:',
        ':ID: unverified-1',
        ':END:',
        '** Acceptance Criteria',
        'Needs verification.',
        '',
      ].join('\n')
    );
    const blockedNoEv = await runCLI(['archive', 'no-evidence', '-y', '--json'], { cwd });
    expect(blockedNoEv.exitCode).toBe(1);
    expect(JSON.parse(blockedNoEv.stdout).status[0].code).toBe('archive_org_tasks_not_ready');
    await expect(fs.stat(noEvidenceDir)).resolves.toBeDefined();
    await expect(
      fs.stat(path.join(cwd, 'openspec', 'specs', 'platform', 'auth', 'spec.org'))
    ).rejects.toMatchObject({ code: 'ENOENT' });

    // 2. Stale evidence after editing criteria -> blocked even with -y (text output).
    const staleDir = await scaffoldOrgChange('stale-ev', deltaSpec, buildVerifiedTasksOrg());
    expect(
      (
        await runCLI(
          ['task', 'edit', 'id:core-1', '--change', 'stale-ev', '--criteria', 'Updated criteria'],
          { cwd }
        )
      ).exitCode
    ).toBe(0);
    const blockedStale = await runCLI(['archive', 'stale-ev', '-y'], { cwd });
    expect(blockedStale.exitCode).toBe(1);
    expect(blockedStale.stdout).toContain('0/2 verified DONE (raw DONE: 2;');
    expect(blockedStale.stdout).toContain('stale_evidence');
    await expect(fs.stat(staleDir)).resolves.toBeDefined();

    // 3. --no-validate without -y in non-interactive mode -> blocked; --no-validate -y -> warns and archives.
    const noYesBypass = await runCLI(['archive', 'stale-ev', '--no-validate'], { cwd });
    expect(noYesBypass.exitCode).toBe(1);
    expect(await fs.stat(staleDir)).toBeDefined();

    const bypassRes = await runCLI(['archive', 'stale-ev', '--no-validate', '-y'], { cwd });
    expect(bypassRes.exitCode, bypassRes.stderr + bypassRes.stdout).toBe(0);
    expect(bypassRes.stdout).toContain('Bypassing Org task evidence gate due to --no-validate');
    await expect(fs.stat(staleDir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(
      await fs.readFile(path.join(cwd, 'openspec', 'specs', 'platform', 'auth', 'spec.org'), 'utf-8')
    ).toContain('** Requirement: Gated behavior');
  });

  it('rejects scenario loss, cross-format conflicts, and retires capabilities only with retire_capabilities: true', async () => {
    const mainSpecDir = path.join(cwd, 'openspec', 'specs', 'platform', 'auth');
    await fs.mkdir(mainSpecDir, { recursive: true });
    const mainSpecPath = path.join(mainSpecDir, 'spec.org');
    await fs.writeFile(
      mainSpecPath,
      [
        '* Purpose',
        'Auth capability.',
        '',
        '* Requirements',
        '** Requirement: Token rule',
        'Tokens SHALL expire.',
        '*** Scenario: Token expires',
        '- *WHEN* TTL elapses',
        '- *THEN* rejected',
        '',
        '*** Scenario: Extra scenario',
        '- *WHEN* revoked',
        '- *THEN* rejected',
        '',
      ].join('\n'),
      'utf-8'
    );

    // Scenario loss in MODIFIED aborts with zero mutation.
    const lossDelta = [
      '* MODIFIED Requirements',
      '** Requirement: Token rule',
      'Tokens SHALL expire.',
      '*** Scenario: Token expires',
      '- *WHEN* TTL elapses',
      '- *THEN* rejected',
      '',
    ].join('\n');
    const lossDir = await scaffoldOrgChange('loss-change', lossDelta, buildVerifiedTasksOrg());
    const lossRes = await runCLI(['archive', 'loss-change', '-y', '--json'], { cwd });
    expect(lossRes.exitCode).toBe(1);
    expect(await fs.stat(lossDir)).toBeDefined();
    expect(await fs.readFile(mainSpecPath, 'utf-8')).toContain('*** Scenario: Extra scenario');

    // Cross-format conflict when opposite spec.md exists in capability dir.
    await fs.writeFile(path.join(mainSpecDir, 'spec.md'), '## Purpose\nMarkdown conflict\n', 'utf-8');
    const addDelta = [
      '* ADDED Requirements',
      '** Requirement: New rule',
      'SHALL work.',
      '*** Scenario: Works',
      '- *WHEN* invoked',
      '- *THEN* works',
      '',
    ].join('\n');
    const crossDir = await scaffoldOrgChange('cross-change', addDelta, buildVerifiedTasksOrg());
    const crossRes = await runCLI(['archive', 'cross-change', '-y', '--json'], { cwd });
    expect(crossRes.exitCode).toBe(1);
    expect(crossRes.stdout).toContain('Cross-format spec conflict');
    await expect(fs.stat(crossDir)).resolves.toBeDefined();
    await fs.unlink(path.join(mainSpecDir, 'spec.md'));

    // Retire capability with retire_capabilities: true.
    const removeDelta = [
      '* REMOVED Requirements',
      '** Requirement: Token rule',
      '*** Reason: Retired.',
      '',
    ].join('\n');
    const retireDir = await scaffoldOrgChange('retire-change', removeDelta, buildVerifiedTasksOrg());
    await fs.writeFile(
      path.join(retireDir, '.openspec.yaml'),
      'schema: spec-driven-org\nretire_capabilities: true\n',
      'utf-8'
    );
    const retireRes = await runCLI(['archive', 'retire-change', '-y'], { cwd });
    expect(retireRes.exitCode, retireRes.stderr + retireRes.stdout).toBe(0);
    await expect(fs.stat(mainSpecPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(retireDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('enforces full Spec/Model/Graph validation before archive even when incremental or graph caches claim pass', async () => {
    const cacheDir = path.join(cwd, '.tmp-openspec-cache');
    const validDelta = [
      '* ADDED Requirements',
      '** Requirement: Archive gate',
      'Archive SHALL validate model and graph.',
      '*** Scenario: Full fallback runs',
      '- *WHEN* archiving a change',
      '- *THEN* invalid model or graph blocks archive',
      '',
    ].join('\n');

    // 1. Invalid model.mmd (unclosed [guard and unreachable state) blocks archive even with cached pass marker.
    const badModelDir = await scaffoldOrgChange('bad-model', validDelta, buildVerifiedTasksOrg());
    const badModelContent = [
      '%% openspec-model: scope=persistent target=broken-flow',
      'stateDiagram-v2',
      '  [*] --> Ready : start [unclosed',
      '  Orphan --> [*]',
      '',
    ].join('\n');
    const badModelPath = path.join(badModelDir, 'model.mmd');
    await fs.writeFile(badModelPath, badModelContent, 'utf-8');

    // Plant a simulated incremental validation pass cache entry in OPENSPEC_CACHE_DIR.
    const canonicalBadModelDir = FileSystemUtils.canonicalizeExistingPath(badModelDir);
    const validateCacheDir = path.join(cacheDir, 'validate');
    await fs.mkdir(validateCacheDir, { recursive: true });
    const badModelScopeHash = createHash('sha256')
      .update(canonicalBadModelDir, 'utf-8')
      .digest('hex')
      .slice(0, 16);
    await fs.writeFile(
      path.join(validateCacheDir, `${badModelScopeHash}.json`),
      JSON.stringify({
        strict: false,
        modelSha256: createHash('sha256').update(badModelContent, 'utf-8').digest('hex'),
        graphSha256: computeOrgTaskSourceSha256(
          await fs.readFile(path.join(badModelDir, 'tasks.org'))
        ),
        valid: true,
      }),
      'utf-8'
    );

    const badModelRes = await runCLI(['archive', 'bad-model', '-y'], {
      cwd,
      env: { OPENSPEC_CACHE_DIR: cacheDir },
    });
    expect(badModelRes.exitCode).toBe(1);
    expect(badModelRes.stdout).toMatch(/Unclosed guard|Unreachable/i);
    await expect(fs.stat(badModelDir)).resolves.toBeDefined();
    await expect(fs.stat(path.join(cwd, 'openspec', 'models'))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    // 2. Cyclic tasks.org blocks archive even when a forged passing task-graph cache exists for its SHA-256.
    const criteria = 'Cycle task criteria.';
    const sha = computeCriteriaSha256(criteria)!;
    const cyclicTasks = [
      '#+TITLE: Tasks',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* DONE Task A',
      ':PROPERTIES:',
      ':ID: task-a',
      ':DEPENDS_ON: task-b',
      ':END:',
      '** Acceptance Criteria',
      criteria,
      '** Evidence',
      '*** [PASS] 2026-11-29T10:00:00.000Z Pass A',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:00:00.000Z',
      ':END:',
      'ok',
      '',
      '* DONE Task B',
      ':PROPERTIES:',
      ':ID: task-b',
      ':DEPENDS_ON: task-a',
      ':END:',
      '** Acceptance Criteria',
      criteria,
      '** Evidence',
      '*** [PASS] 2026-11-29T10:01:00.000Z Pass B',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:01:00.000Z',
      ':END:',
      'ok',
      '',
    ].join('\n');
    const cyclicDir = await scaffoldOrgChange('cyclic-tasks', validDelta, cyclicTasks);
    const cyclicTasksPath = path.join(cyclicDir, 'tasks.org');
    const cyclicBytes = await fs.readFile(cyclicTasksPath);
    const cyclicSha = computeOrgTaskSourceSha256(cyclicBytes);
    const canonicalCyclicDir = FileSystemUtils.canonicalizeExistingPath(cyclicDir);
    const cyclicScopeHash = computeOrgTaskGraphScopeHash(canonicalCyclicDir, 'tasks.org');
    const graphCacheDir = path.join(
      resolveOrgTaskGraphCacheRoot({ env: { OPENSPEC_CACHE_DIR: cacheDir } }),
      cyclicScopeHash
    );
    await fs.mkdir(graphCacheDir, { recursive: true });
    await fs.writeFile(
      resolveOrgTaskGraphCachePath(graphCacheDir, cyclicSha),
      JSON.stringify({
        formatVersion: 1,
        taskModel: 'leaf-v1',
        sourcePath: 'tasks.org',
        sourceSha256: cyclicSha,
        nodes: [],
        edges: [],
        summary: {
          leafCount: 0,
          deliveredLeafCount: 0,
          cancelledLeafCount: 0,
          closedLeafCount: 0,
          incompleteLeafCount: 0,
        },
        cycleEdges: [],
        diagnostics: [],
      }),
      'utf-8'
    );

    const cyclicRes = await runCLI(['archive', 'cyclic-tasks', '-y', '--json'], {
      cwd,
      env: { OPENSPEC_CACHE_DIR: cacheDir },
    });
    expect(cyclicRes.exitCode).toBe(1);
    const cyclicJson = JSON.parse(cyclicRes.stdout);
    expect(cyclicJson.status[0].code).toBe('archive_validation_failed');
    await expect(fs.stat(cyclicDir)).resolves.toBeDefined();
    await expect(
      fs.stat(path.join(cwd, 'openspec', 'specs', 'platform', 'auth', 'spec.org'))
    ).rejects.toMatchObject({ code: 'ENOENT' });

    // 3. Dangling dependency in tasks.org blocks archive.
    const danglingTasks = [
      '#+TITLE: Tasks',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* DONE Task With Missing Dep',
      ':PROPERTIES:',
      ':ID: task-x',
      ':DEPENDS_ON: does-not-exist',
      ':END:',
      '** Acceptance Criteria',
      criteria,
      '** Evidence',
      '*** [PASS] 2026-11-29T10:00:00.000Z Pass X',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${sha}`,
      ':RECORDED_AT: 2026-11-29T10:00:00.000Z',
      ':END:',
      'ok',
      '',
    ].join('\n');
    const danglingDir = await scaffoldOrgChange('dangling-dep', validDelta, danglingTasks);
    const danglingRes = await runCLI(['archive', 'dangling-dep', '-y'], {
      cwd,
      env: { OPENSPEC_CACHE_DIR: cacheDir },
    });
    expect(danglingRes.exitCode).toBe(1);
    expect(danglingRes.stdout).toContain('does-not-exist');
    await expect(fs.stat(danglingDir)).resolves.toBeDefined();
  });

  it('promotes persistent models to openspec/models/<target>.mmd and archives ephemeral models without touching openspec/models/', async () => {
    const modelsDir = path.join(cwd, 'openspec', 'models');

    // 1. Implicit ephemeral model must NOT create openspec/models/.
    const implicitEphDelta = [
      '* ADDED Requirements',
      '** Requirement: Ephemeral model archive',
      'Archive SHALL keep ephemeral models in archive only.',
      '*** Scenario: Archive implicit ephemeral',
      '- *WHEN* archiving implicit ephemeral model',
      '- *THEN* openspec/models/ is not created',
      '',
    ].join('\n');
    const implicitEphModel = [
      'stateDiagram-v2',
      '  [*] --> Idle : begin',
      '  Idle --> Finished : complete',
      '  Finished --> [*]',
      '',
    ].join('\n');
    const implicitEphDir = await scaffoldOrgChange(
      'archive-ephemeral-implicit',
      implicitEphDelta,
      buildVerifiedTasksOrg()
    );
    await fs.writeFile(path.join(implicitEphDir, 'model.mmd'), implicitEphModel, 'utf-8');

    const implicitEphRes = await runCLI(['archive', 'archive-ephemeral-implicit', '-y', '--json'], {
      cwd,
    });
    expect(implicitEphRes.exitCode, implicitEphRes.stderr + implicitEphRes.stdout).toBe(0);
    expect(JSON.parse(implicitEphRes.stdout).archive.modelPromoted).toBeUndefined();
    await expect(fs.stat(modelsDir)).rejects.toMatchObject({ code: 'ENOENT' });

    const archiveEntriesAfterImplicit = await fs.readdir(
      path.join(cwd, 'openspec', 'changes', 'archive')
    );
    const archivedImplicitName = archiveEntriesAfterImplicit.find((entry) =>
      entry.endsWith('-archive-ephemeral-implicit')
    )!;
    expect(
      await fs.readFile(
        path.join(cwd, 'openspec', 'changes', 'archive', archivedImplicitName, 'model.mmd'),
        'utf-8'
      )
    ).toBe(implicitEphModel);

    // 2. Persistent model creates openspec/models/change-lifecycle.mmd without any global registry or model.view.json.
    const persistentDelta = [
      '* ADDED Requirements',
      '** Requirement: Persistent model promotion',
      'Archive SHALL promote persistent models.',
      '*** Scenario: Promote model',
      '- *WHEN* archiving persistent model',
      '- *THEN* target file is written under openspec/models/',
      '',
    ].join('\n');
    const persistentModelV1 = [
      '%% openspec-model: scope=persistent target=change-lifecycle',
      'stateDiagram-v2',
      '  [*] --> Draft : create',
      '  Draft --> Active : approve [ready] / activate #中文注释',
      '  Active --> Archived : archive [verified]',
      '  Archived --> [*]',
      '',
    ].join('\n');

    const persistentDir1 = await scaffoldOrgChange(
      'promote-persistent-v1',
      persistentDelta,
      buildVerifiedTasksOrg()
    );
    await fs.writeFile(path.join(persistentDir1, 'model.mmd'), persistentModelV1, 'utf-8');

    const promoteRes1 = await runCLI(['archive', 'promote-persistent-v1', '-y', '--json'], { cwd });
    expect(promoteRes1.exitCode, promoteRes1.stderr + promoteRes1.stdout).toBe(0);
    const expectedModelPath = path.join(
      FileSystemUtils.canonicalizeExistingPath(cwd),
      'openspec',
      'models',
      'change-lifecycle.mmd'
    );
    expect(JSON.parse(promoteRes1.stdout).archive.modelPromoted).toEqual({
      target: 'change-lifecycle',
      path: expectedModelPath,
      updated: false,
    });
    expect(await fs.readdir(modelsDir)).toEqual(['change-lifecycle.mmd']);
    expect(await fs.readFile(path.join(modelsDir, 'change-lifecycle.mmd'), 'utf-8')).toBe(
      persistentModelV1
    );
    await expect(fs.stat(path.join(modelsDir, 'model.view.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(fs.stat(persistentDir1)).rejects.toMatchObject({ code: 'ENOENT' });

    // 3. Updating an existing persistent model overwrites target and reports updated: true.
    const persistentModelV2 = [
      '%% openspec-model: scope=persistent target=change-lifecycle',
      'stateDiagram-v2',
      '  [*] --> Draft : create',
      '  Draft --> Reviewing : submit',
      '  Reviewing --> Active : approve [ready]',
      '  Active --> Archived : archive [verified]',
      '  Archived --> [*]',
      '',
    ].join('\n');
    const persistentDir2 = await scaffoldOrgChange(
      'promote-persistent-v2',
      persistentDelta,
      buildVerifiedTasksOrg()
    );
    await fs.writeFile(path.join(persistentDir2, 'model.mmd'), persistentModelV2, 'utf-8');

    const promoteRes2 = await runCLI(
      ['archive', 'promote-persistent-v2', '-y', '--skip-specs', '--json'],
      { cwd }
    );
    expect(promoteRes2.exitCode, promoteRes2.stderr + promoteRes2.stdout).toBe(0);
    expect(JSON.parse(promoteRes2.stdout).archive.modelPromoted).toEqual({
      target: 'change-lifecycle',
      path: expectedModelPath,
      updated: true,
    });
    expect(await fs.readFile(path.join(modelsDir, 'change-lifecycle.mmd'), 'utf-8')).toBe(
      persistentModelV2
    );

    // 4. Explicit scope=ephemeral leaves existing openspec/models/ untouched.
    const explicitEphModel = [
      '%% openspec-model: scope=ephemeral',
      'stateDiagram-v2',
      '  [*] --> OneOff : run',
      '  OneOff --> [*]',
      '',
    ].join('\n');
    const explicitEphDir = await scaffoldOrgChange(
      'archive-ephemeral-explicit',
      implicitEphDelta,
      buildVerifiedTasksOrg()
    );
    await fs.writeFile(path.join(explicitEphDir, 'model.mmd'), explicitEphModel, 'utf-8');

    const explicitEphRes = await runCLI(
      ['archive', 'archive-ephemeral-explicit', '-y', '--skip-specs', '--json'],
      { cwd }
    );
    expect(explicitEphRes.exitCode, explicitEphRes.stderr + explicitEphRes.stdout).toBe(0);
    expect(JSON.parse(explicitEphRes.stdout).archive.modelPromoted).toBeUndefined();
    expect(await fs.readdir(modelsDir)).toEqual(['change-lifecycle.mmd']);
    expect(await fs.readFile(path.join(modelsDir, 'change-lifecycle.mmd'), 'utf-8')).toBe(
      persistentModelV2
    );
  });

  it('rolls back openspec/models/ writes and preserves active change when final archive move fails', async () => {
    const delta = [
      '* ADDED Requirements',
      '** Requirement: Transactional model rollback',
      'Archive SHALL roll back model writes on move failure.',
      '*** Scenario: Roll back model on move error',
      '- *WHEN* move fails after model write',
      '- *THEN* openspec/models/ and active change are restored',
      '',
    ].join('\n');

    const newModel = [
      '%% openspec-model: scope=persistent target=rollback-target',
      'stateDiagram-v2',
      '  [*] --> Ready : init',
      '  Ready --> Done : finish',
      '  Done --> [*]',
      '',
    ].join('\n');

    // Case 1: Newly created openspec/models/ and target file are removed on move failure.
    const changeDir1 = await scaffoldOrgChange('rollback-new-model', delta, buildVerifiedTasksOrg());
    await fs.writeFile(path.join(changeDir1, 'model.mmd'), newModel, 'utf-8');

    const modelsDir = path.join(cwd, 'openspec', 'models');
    const targetModelPath = path.join(modelsDir, 'rollback-target.mmd');
    const prevCwd = process.cwd();
    const archiveCommand = new ArchiveCommand();
    try {
      process.chdir(cwd);
      await expect(
        archiveCommand.execute('rollback-new-model', {
          yes: true,
          beforeArchiveMove: async () => {
            expect(await fs.readFile(targetModelPath, 'utf-8')).toBe(newModel);
            throw new Error('simulated final archive move failure');
          },
        })
      ).rejects.toThrow('simulated final archive move failure');
    } finally {
      process.chdir(prevCwd);
    }

    await expect(fs.stat(changeDir1)).resolves.toBeDefined();
    await expect(fs.stat(targetModelPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(modelsDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      fs.stat(path.join(cwd, 'openspec', 'specs', 'platform', 'auth', 'spec.org'))
    ).rejects.toMatchObject({ code: 'ENOENT' });

    // Case 2: Updating an existing model restores its previous contents on move failure (even with --skip-specs).
    await fs.mkdir(modelsDir, { recursive: true });
    const previousModel = [
      '%% openspec-model: scope=persistent target=rollback-target',
      'stateDiagram-v2',
      '  [*] --> OldState : boot',
      '  OldState --> [*]',
      '',
    ].join('\n');
    await fs.writeFile(targetModelPath, previousModel, 'utf-8');

    try {
      process.chdir(cwd);
      await expect(
        archiveCommand.execute('rollback-new-model', {
          yes: true,
          skipSpecs: true,
          beforeArchiveMove: async () => {
            expect(await fs.readFile(targetModelPath, 'utf-8')).toBe(newModel);
            throw new Error('simulated skip-specs move failure');
          },
        })
      ).rejects.toThrow('simulated skip-specs move failure');
    } finally {
      process.chdir(prevCwd);
    }

    await expect(fs.stat(changeDir1)).resolves.toBeDefined();
    expect(await fs.readFile(targetModelPath, 'utf-8')).toBe(previousModel);
  });

  it('rejects persistent model targets escaping openspec/models/ even when --no-validate is passed', async () => {
    const delta = [
      '* ADDED Requirements',
      '** Requirement: Safe containment',
      'Archive SHALL reject escaping model targets.',
      '*** Scenario: Reject traversal target',
      '- *WHEN* target contains traversal or backslashes',
      '- *THEN* archive aborts without writing outside openspec/models/',
      '',
    ].join('\n');
    const escapingModel = [
      '%% openspec-model: scope=persistent target=..\\outside-escape',
      'stateDiagram-v2',
      '  [*] --> Ready : init',
      '  Ready --> [*]',
      '',
    ].join('\n');

    const escapeDir = await scaffoldOrgChange('escape-model', delta, buildVerifiedTasksOrg());
    await fs.writeFile(path.join(escapeDir, 'model.mmd'), escapingModel, 'utf-8');

    const res = await runCLI(['archive', 'escape-model', '-y', '--no-validate', '--json'], { cwd });
    expect(res.exitCode).toBe(1);
    await expect(fs.stat(escapeDir)).resolves.toBeDefined();
    await expect(
      fs.stat(path.join(cwd, 'openspec', 'outside-escape.mmd'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(cwd, 'openspec', 'models'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
