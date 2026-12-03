import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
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
});
