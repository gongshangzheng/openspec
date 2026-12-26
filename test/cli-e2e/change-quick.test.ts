import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveCommand } from '../../src/core/archive.js';
import { resolveOpenSpecRoot } from '../../src/core/root-selection.js';
import { runCLI } from '../helpers/run-cli.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf8' });
  return String(stdout);
}

const mainSpec = `#+TITLE: Demo Specification

* Purpose

Provide a small demonstration capability with stable behavior.

* Requirements

** Requirement: Demo behavior
The system SHALL provide a demo response.

*** Scenario: Demo works
- *WHEN* demo is requested
- *THEN* it responds
`;

const baselineFsm = `%% tspec-fsm: mode=full slug=demo lifecycle=terminating
stateDiagram-v2
    state "Idle" as Idle
    state "Done" as Done
    [*] --> Idle : start
    Idle --> Done : finish
    Done --> [*] : close
`;

async function createProject(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-quick-'));
  tempDirs.push(dir);
  await fs.mkdir(path.join(dir, 'tspec', 'specs', 'demo'), { recursive: true });
  await fs.mkdir(path.join(dir, 'tspec', 'fsms'), { recursive: true });
  await fs.mkdir(path.join(dir, 'src'), { recursive: true });
  await fs.mkdir(path.join(dir, 'schemas'), { recursive: true });
  await fs.writeFile(path.join(dir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  await fs.writeFile(path.join(dir, 'tspec', 'specs', 'demo', 'spec.org'), mainSpec, 'utf-8');
  await fs.writeFile(path.join(dir, 'tspec', 'fsms', 'demo.mmd'), baselineFsm, 'utf-8');
  await fs.writeFile(path.join(dir, 'src', 'business.ts'), 'export const value = 1;\n', 'utf-8');
  await fs.writeFile(path.join(dir, 'schemas', 'public.yaml'), 'name: demo\n', 'utf-8');
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'tester@example.com']);
  await git(dir, ['config', 'user.name', 'tester']);
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-qm', 'baseline']);
  return dir;
}

async function cli(cwd: string, args: string[]) {
  return runCLI(args, { cwd, timeoutMs: 60_000 });
}

function parseJson<T = Record<string, any>>(stdout: string): T {
  return JSON.parse(stdout) as T;
}

async function readOptional(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function listOptional(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('tspec change quick', () => {
  it('creates a minimal quick change with stable JSON, metadata, proposal and help options', async () => {
    const project = await createProject();
    const created = await cli(project, ['change', 'quick', 'docs-fix', '--summary', '更新文档', '--json']);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const payload = parseJson(created.stdout);
    expect(payload).toMatchObject({
      change: { id: 'docs-fix', quick: true, schema: 'spec-driven-org' },
      skipSpecs: true,
      applied: false,
      sync: null,
      archive: null,
      root: { path: expect.any(String) },
    });
    expect(payload.artifacts).toEqual([
      expect.objectContaining({ kind: 'proposal', relativePath: 'tspec/changes/docs-fix/proposal.org' }),
    ]);

    const changeDir = path.join(project, 'tspec', 'changes', 'docs-fix');
    const metadata = await fs.readFile(path.join(changeDir, '.tspec.yaml'), 'utf-8');
    expect(metadata).toContain('quick: true');
    expect(metadata).toContain('skip_specs: true');
    const proposal = await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf-8');
    expect(proposal).toContain('更新文档');
    expect(await readOptional(path.join(changeDir, 'design.org'))).toBeNull();
    expect(await readOptional(path.join(changeDir, 'tasks.org'))).toBeNull();
    expect(await readOptional(path.join(changeDir, 'specs'))).toBeNull();
    expect(await readOptional(path.join(changeDir, 'fsms'))).toBeNull();

    const help = await cli(project, ['change', 'quick', '--help']);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('--summary <org>');
    expect(help.stdout).not.toContain('--summary <text>');
    expect(help.stdout).toContain('--spec');
    expect(help.stdout).toContain('--fsm');
    expect(help.stdout).toContain('--apply');
    expect(help.stdout).toContain('--json');
    expect(help.stdout).toContain('--store');
    expect(help.stdout).not.toContain('--add-req');
    expect(help.stdout).not.toContain('--remove-req');

    const unsupportedOption = await cli(project, ['change', 'quick', 'other', '--add-req', 'x']);
    expect(unsupportedOption.exitCode).not.toBe(0);
  });

  it('creates delta and FSM skeletons when requested without skip_specs', async () => {
    const project = await createProject();
    const created = await cli(project, [
      'change',
      'quick',
      'small-fix',
      '--summary',
      '修正演示行为',
      '--spec',
      'demo',
      '--fsm',
      'demo',
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const payload = parseJson(created.stdout);
    expect(payload.skipSpecs).toBe(false);
    expect(payload.artifacts.map((artifact: { kind: string }) => artifact.kind)).toEqual([
      'proposal',
      'spec',
      'fsm',
    ]);

    const changeDir = path.join(project, 'tspec', 'changes', 'small-fix');
    const metadata = await fs.readFile(path.join(changeDir, '.tspec.yaml'), 'utf-8');
    expect(metadata).toContain('quick: true');
    expect(metadata).not.toContain('skip_specs');
    const specSkeleton = await fs.readFile(path.join(changeDir, 'specs', 'demo', 'spec.org'), 'utf-8');
    expect(specSkeleton).toContain('* MODIFIED Requirements');
    const fsmSkeleton = await fs.readFile(path.join(changeDir, 'fsms', 'demo.mmd'), 'utf-8');
    expect(fsmSkeleton).toBe(baselineFsm);
    const proposal = await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf-8');
    expect(proposal).toContain('tspec/specs/demo/spec.org');
  });

  it('requires lifecycle only when creating a new FSM and preserves baseline lifecycle', async () => {
    const project = await createProject();
    const missingLifecycle = await cli(project, [
      'change',
      'quick',
      'new-flow',
      '--summary',
      'create FSM',
      '--fsm',
      'new-flow',
      '--json',
    ]);
    expect(missingLifecycle.exitCode).toBe(1);
    const missingPayload = parseJson(missingLifecycle.stdout);
    expect(missingPayload.status[0].code).toBe('quick_invalid_argument');
    expect(missingPayload.change).toBeNull();
    expect(missingPayload.artifacts).toEqual([]);
    expect(await listOptional(path.join(project, 'tspec', 'changes'))).toEqual([]);

    const created = await cli(project, [
      'change',
      'quick',
      'created-flow',
      '--summary',
      'create FSM',
      '--fsm',
      'created-flow=terminating',
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const fsmSkeleton = await fs.readFile(
      path.join(project, 'tspec', 'changes', 'created-flow', 'fsms', 'created-flow.mmd'),
      'utf-8'
    );
    expect(fsmSkeleton).toContain(
      '%% tspec-fsm: mode=full slug=created-flow lifecycle=terminating'
    );

    const persistentCreated = await cli(project, [
      'change',
      'quick',
      'created-persistent',
      '--summary',
      'create persistent FSM',
      '--fsm=created-persistent=persistent',
      '--json',
    ]);
    expect(persistentCreated.exitCode, persistentCreated.stdout + persistentCreated.stderr).toBe(0);
    const persistentSkeleton = await fs.readFile(
      path.join(project, 'tspec', 'changes', 'created-persistent', 'fsms', 'created-persistent.mmd'),
      'utf-8'
    );
    expect(persistentSkeleton).toContain(
      '%% tspec-fsm: mode=full slug=created-persistent lifecycle=persistent'
    );
    expect(persistentSkeleton).toContain('Running --> Running : tick');
    expect(persistentSkeleton).not.toContain('Running --> [*]');

    const baselineUse = await cli(project, [
      'change',
      'quick',
      'baseline-flow',
      '--summary',
      'revise baseline FSM',
      '--fsm',
      'demo',
      '--json',
    ]);
    expect(baselineUse.exitCode, baselineUse.stdout + baselineUse.stderr).toBe(0);
    expect(
      await fs.readFile(
        path.join(project, 'tspec', 'changes', 'baseline-flow', 'fsms', 'demo.mmd'),
        'utf-8'
      )
    ).toBe(baselineFsm);
  });

  it('rejects missing and non-quick changes with a single JSON document and no changes', async () => {
    const project = await createProject();
    const standard = await cli(project, ['change', 'new', 'standard-change', '--clarified', '--json']);
    expect(standard.exitCode, standard.stdout + standard.stderr).toBe(0);

    const standardApply = await cli(project, ['change', 'quick', 'standard-change', '--apply', '--json']);
    expect(standardApply.exitCode).toBe(1);
    const standardPayload = parseJson(standardApply.stdout);
    expect(standardPayload).toMatchObject({ applied: false, sync: null, archive: null });
    expect(standardPayload.status[0].code).toBe('quick_change_not_quick');
    expect((await fs.stat(path.join(project, 'tspec', 'changes', 'standard-change'))).isDirectory()).toBe(true);

    const missing = await cli(project, ['change', 'quick', 'missing-change', '--apply', '--json']);
    expect(missing.exitCode).toBe(1);
    const missingPayload = parseJson(missing.stdout);
    expect(missingPayload.status[0].code).toBe('quick_change_not_found');
    expect(await readOptional(path.join(project, 'tspec', 'changes', 'missing-change'))).toBeNull();
  });

  it('rejects unstaged and staged source/public-interface changes without side effects, ignoring committed-only changes', async () => {
    const project = await createProject();
    const created = await cli(project, ['change', 'quick', 'boundary', '--summary', 'boundary check', '--json']);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = path.join(project, 'tspec', 'changes', 'boundary');
    const specPath = path.join(project, 'tspec', 'specs', 'demo', 'spec.org');
    const fsmPath = path.join(project, 'tspec', 'fsms', 'demo.mmd');
    const archiveDir = path.join(project, 'tspec', 'changes', 'archive');

    await fs.writeFile(path.join(project, 'src', 'business.ts'), 'export const value = 2;\n', 'utf-8');
    const unstaged = await cli(project, ['change', 'quick', 'boundary', '--apply', '--json']);
    expect(unstaged.exitCode).toBe(1);
    const unstagedPayload = parseJson(unstaged.stdout);
    expect(unstagedPayload.status[0].code).toBe('quick_boundary_violation');
    expect(unstagedPayload.violations).toEqual([
      expect.objectContaining({ kind: 'forbidden_path', path: 'src/business.ts' }),
    ]);
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).not.toBeNull();
    expect(await readOptional(specPath)).toBe(mainSpec);
    expect(await readOptional(fsmPath)).toBe(baselineFsm);
    expect(await listOptional(archiveDir)).toEqual([]);

    await git(project, ['checkout', '--', 'src/business.ts']);
    await fs.writeFile(path.join(project, 'schemas', 'public.yaml'), 'name: changed\n', 'utf-8');
    await git(project, ['add', 'schemas/public.yaml']);
    const staged = await cli(project, ['change', 'quick', 'boundary', '--apply', '--json']);
    expect(staged.exitCode).toBe(1);
    const stagedPayload = parseJson(staged.stdout);
    expect(stagedPayload.status[0].code).toBe('quick_boundary_violation');
    expect(stagedPayload.violations).toEqual([
      expect.objectContaining({ kind: 'forbidden_path', path: 'schemas/public.yaml' }),
    ]);
    expect(await readOptional(specPath)).toBe(mainSpec);
    expect(await readOptional(fsmPath)).toBe(baselineFsm);
    expect(await listOptional(archiveDir)).toEqual([]);

    await git(project, ['restore', '--staged', 'schemas/public.yaml']);
    await git(project, ['checkout', '--', 'schemas/public.yaml']);
    await fs.writeFile(path.join(project, 'src', 'business.ts'), 'export const value = 3;\n', 'utf-8');
    await git(project, ['add', 'src/business.ts']);
    await git(project, ['commit', '-qm', 'committed source change']);

    const committedApply = await cli(project, ['change', 'quick', 'boundary', '--apply', '--json']);
    expect(committedApply.exitCode, committedApply.stdout + committedApply.stderr).toBe(0);
    const committedPayload = parseJson(committedApply.stdout);
    expect(committedPayload).toMatchObject({ applied: true, sync: null });
    expect(committedPayload.archive.archivedAs).toContain('boundary');
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).toBeNull();
    expect(await listOptional(archiveDir)).toEqual([committedPayload.archive.archivedAs]);
    const archivedMeta = await fs.readFile(
      path.join(archiveDir, committedPayload.archive.archivedAs, '.tspec.yaml'),
      'utf-8'
    );
    expect(archivedMeta).toContain('state: completed');
    expect(archivedMeta).toContain('quick: true');
    expect(archivedMeta).toContain('skip_specs: true');
  });

  it('rejects FSM state-node additions/removals in change or workspace FSMs and allows transition-only edits', async () => {
    const project = await createProject();
    const created = await cli(project, [
      'change',
      'quick',
      'fsm-fix',
      '--summary',
      'adjust transition',
      '--fsm',
      'demo',
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = path.join(project, 'tspec', 'changes', 'fsm-fix');
    const changeFsmPath = path.join(changeDir, 'fsms', 'demo.mmd');
    const globalFsmPath = path.join(project, 'tspec', 'fsms', 'demo.mmd');

    await fs.writeFile(
      changeFsmPath,
      `%% tspec-fsm: mode=full slug=demo lifecycle=terminating
stateDiagram-v2
    state "Idle" as Idle
    state "Done" as Done
    state "Extra" as Extra
    [*] --> Idle : start
    Idle --> Done : finish
    Done --> Extra : extra
    Extra --> [*] : close
`,
      'utf-8'
    );
    const changeFsmAdd = await cli(project, ['change', 'quick', 'fsm-fix', '--apply', '--json']);
    expect(changeFsmAdd.exitCode).toBe(1);
    const changePayload = parseJson(changeFsmAdd.stdout);
    expect(changePayload.status[0].code).toBe('quick_boundary_violation');
    expect(changePayload.violations).toEqual([
      expect.objectContaining({ kind: 'fsm_state_change' }),
    ]);
    expect(await readOptional(globalFsmPath)).toBe(baselineFsm);

    await fs.writeFile(changeFsmPath, baselineFsm, 'utf-8');
    const globalWithExtra = `%% tspec-fsm: mode=full slug=demo lifecycle=terminating
stateDiagram-v2
    state "Idle" as Idle
    state "Done" as Done
    state "Extra" as Extra
    [*] --> Idle : start
    Idle --> Done : finish
    Done --> Extra : extra
    Extra --> [*] : close
`;
    await fs.writeFile(globalFsmPath, globalWithExtra, 'utf-8');
    await git(project, ['add', 'tspec/fsms/demo.mmd']);
    const globalFsmAdd = await cli(project, ['change', 'quick', 'fsm-fix', '--apply', '--json']);
    expect(globalFsmAdd.exitCode).toBe(1);
    expect(parseJson(globalFsmAdd.stdout).status[0].code).toBe('quick_boundary_violation');
    expect(await readOptional(globalFsmPath)).toBe(globalWithExtra);

    await git(project, ['restore', '--staged', 'tspec/fsms/demo.mmd']);
    await git(project, ['checkout', '--', 'tspec/fsms/demo.mmd']);
    const transitionOnly = baselineFsm.replace('Idle --> Done : finish', 'Idle --> Done : finish_clean');
    await fs.writeFile(changeFsmPath, transitionOnly, 'utf-8');
    const applied = await cli(project, ['change', 'quick', 'fsm-fix', '--apply', '--json']);
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0);
    const appliedPayload = parseJson(applied.stdout);
    expect(appliedPayload).toMatchObject({ applied: true, sync: null });
    expect(appliedPayload.archive.fsmsPromoted).toEqual([
      expect.objectContaining({ slug: 'demo', updated: true }),
    ]);
    expect(await readOptional(globalFsmPath)).toBe(transitionOnly);
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).toBeNull();
    const archivedMeta = await fs.readFile(
      path.join(project, 'tspec', 'changes', 'archive', appliedPayload.archive.archivedAs, '.tspec.yaml'),
      'utf-8'
    );
    expect(archivedMeta).toContain('state: completed');
  });

  it('fails invalid delta skeleton before sync/archive and applies valid delta non-interactively', async () => {
    const project = await createProject();
    const created = await cli(project, [
      'change',
      'quick',
      'delta-fix',
      '--summary',
      'update demo behavior',
      '--spec',
      'demo',
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = path.join(project, 'tspec', 'changes', 'delta-fix');
    const specPath = path.join(project, 'tspec', 'specs', 'demo', 'spec.org');
    const archiveDir = path.join(project, 'tspec', 'changes', 'archive');

    const invalid = await cli(project, ['change', 'quick', 'delta-fix', '--apply', '--json']);
    expect(invalid.exitCode).toBe(1);
    expect(parseJson(invalid.stdout).status[0].code).toBe('quick_validation_failed');
    expect(await readOptional(specPath)).toBe(mainSpec);
    expect(await listOptional(archiveDir)).toEqual([]);
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).not.toBeNull();

    const validDelta = `#+TITLE: demo Specification Delta

* MODIFIED Requirements

** Requirement: Demo behavior
The system SHALL provide a clean demo response.

*** Scenario: Demo works
- *WHEN* demo is requested
- *THEN* it responds cleanly
`;
    await fs.writeFile(path.join(changeDir, 'specs', 'demo', 'spec.org'), validDelta, 'utf-8');
    const applied = await cli(project, ['change', 'quick', 'delta-fix', '--apply', '--json']);
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0);
    const payload = parseJson(applied.stdout);
    expect(payload).toMatchObject({
      applied: true,
      skipSpecs: false,
      sync: {
        change: 'delta-fix',
        format: 'org',
        synced: true,
        specsUpdated: true,
        changeActive: false,
        totals: { added: 0, modified: 1, removed: 0, renamed: 0 },
      },
      archive: {
        specsUpdated: true,
      },
    });
    expect(payload.sync.specs).toEqual([
      expect.objectContaining({ id: 'demo', action: 'updated' }),
    ]);
    expect(payload.archive.archivedAs).toContain('delta-fix');
    expect(await fs.readFile(specPath, 'utf-8')).toContain('responds cleanly');
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).toBeNull();
    expect(await listOptional(archiveDir)).toEqual([payload.archive.archivedAs]);
    const archivedMeta = await fs.readFile(
      path.join(archiveDir, payload.archive.archivedAs, '.tspec.yaml'),
      'utf-8'
    );
    expect(archivedMeta).toContain('state: completed');
    expect(archivedMeta).toContain('quick: true');
    expect(archivedMeta).not.toContain('skip_specs');
  });

  it('rejects untracked protected paths and untracked FSMs without writes while allowing ignored files', async () => {
    const project = await createProject();
    const created = await cli(project, [
      'change',
      'quick',
      'untracked-check',
      '--summary',
      'check untracked workspace files',
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = path.join(project, 'tspec', 'changes', 'untracked-check');
    const archiveDir = path.join(project, 'tspec', 'changes', 'archive');
    const specPath = path.join(project, 'tspec', 'specs', 'demo', 'spec.org');
    const globalFsmPath = path.join(project, 'tspec', 'fsms', 'demo.mmd');

    const newSource = path.join(project, 'src', 'new-business.ts');
    await fs.writeFile(newSource, 'export const bypass = true;\n', 'utf-8');
    const sourceRejected = await cli(project, ['change', 'quick', 'untracked-check', '--apply', '--json']);
    expect(sourceRejected.exitCode).toBe(1);
    const sourcePayload = parseJson(sourceRejected.stdout);
    expect(sourcePayload.status[0].code).toBe('quick_boundary_violation');
    expect(sourcePayload.violations).toEqual([
      expect.objectContaining({ kind: 'forbidden_path', path: 'src/new-business.ts' }),
    ]);
    expect(sourcePayload.violations[0].detail).toContain('Untracked');
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).not.toBeNull();
    expect(await readOptional(specPath)).toBe(mainSpec);
    expect(await readOptional(globalFsmPath)).toBe(baselineFsm);
    expect(await listOptional(archiveDir)).toEqual([]);

    await fs.rm(newSource);
    const untrackedFsmPath = path.join(project, 'tspec', 'fsms', 'untracked.mmd');
    const untrackedFsm = `%% tspec-fsm: mode=full slug=untracked lifecycle=terminating
stateDiagram-v2
    state "Idle" as Idle
    state "Done" as Done
    [*] --> Idle : start
    Idle --> Done : finish
    Done --> [*] : close
`;
    await fs.writeFile(untrackedFsmPath, untrackedFsm, 'utf-8');
    const fsmRejected = await cli(project, ['change', 'quick', 'untracked-check', '--apply', '--json']);
    expect(fsmRejected.exitCode).toBe(1);
    const fsmPayload = parseJson(fsmRejected.stdout);
    expect(fsmPayload.status[0].code).toBe('quick_boundary_violation');
    expect(fsmPayload.violations).toEqual([
      expect.objectContaining({ kind: 'fsm_state_change', path: 'tspec/fsms/untracked.mmd' }),
    ]);
    expect(fsmPayload.violations[0].detail).toContain('Untracked');
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).not.toBeNull();
    expect(await readOptional(specPath)).toBe(mainSpec);
    expect(await readOptional(globalFsmPath)).toBe(baselineFsm);
    expect(await listOptional(archiveDir)).toEqual([]);

    await fs.rm(untrackedFsmPath);
    await fs.writeFile(path.join(project, '.gitignore'), 'src/ignored-business.ts\n', 'utf-8');
    const ignoredSource = path.join(project, 'src', 'ignored-business.ts');
    await fs.writeFile(ignoredSource, 'export const ignored = true;\n', 'utf-8');
    const applied = await cli(project, ['change', 'quick', 'untracked-check', '--apply', '--json']);
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0);
    const appliedPayload = parseJson(applied.stdout);
    expect(appliedPayload).toMatchObject({ applied: true, sync: null });
    expect(await readOptional(ignoredSource)).not.toBeNull();
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).toBeNull();
    expect(await listOptional(archiveDir)).toEqual([appliedPayload.archive.archivedAs]);
  });

  it('reports FSM syntax corruption as quick_fsm_validation_failed rather than boundary violation', async () => {
    const project = await createProject();
    const created = await cli(project, [
      'change',
      'quick',
      'broken-fsm',
      '--summary',
      'check fsm syntax failure',
      '--fsm',
      'demo',
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = path.join(project, 'tspec', 'changes', 'broken-fsm');
    const changeFsmPath = path.join(changeDir, 'fsms', 'demo.mmd');
    const globalFsmPath = path.join(project, 'tspec', 'fsms', 'demo.mmd');
    const archiveDir = path.join(project, 'tspec', 'changes', 'archive');
    const corruptedFsm = `%% tspec-fsm: mode=full slug=demo lifecycle=terminating
stateDiagram-v2
    [*] --> ;;;
`;

    await fs.writeFile(changeFsmPath, corruptedFsm, 'utf-8');
    const changeRejected = await cli(project, ['change', 'quick', 'broken-fsm', '--apply', '--json']);
    expect(changeRejected.exitCode).toBe(1);
    const changePayload = parseJson(changeRejected.stdout);
    expect(changePayload.status[0].code).toBe('quick_fsm_validation_failed');
    expect(JSON.stringify(changePayload)).not.toContain('quick_boundary_violation');
    expect(Array.isArray(changePayload.issues)).toBe(true);
    expect(changePayload.issues.length).toBeGreaterThan(0);
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).not.toBeNull();
    expect(await readOptional(globalFsmPath)).toBe(baselineFsm);
    expect(await listOptional(archiveDir)).toEqual([]);

    await fs.writeFile(changeFsmPath, baselineFsm, 'utf-8');
    await fs.writeFile(globalFsmPath, corruptedFsm, 'utf-8');
    const globalRejected = await cli(project, ['change', 'quick', 'broken-fsm', '--apply', '--json']);
    expect(globalRejected.exitCode).toBe(1);
    const globalPayload = parseJson(globalRejected.stdout);
    expect(globalPayload.status[0].code).toBe('quick_fsm_validation_failed');
    expect(JSON.stringify(globalPayload)).not.toContain('quick_boundary_violation');
    expect(await readOptional(globalFsmPath)).toBe(corruptedFsm);
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).not.toBeNull();
    expect(await listOptional(archiveDir)).toEqual([]);
  });

  it('emits quick failure fields for quick --json parse errors without changing other commands', async () => {
    const project = await createProject();
    for (const args of [
      ['change', 'quick', '--apply', '--json'],
      ['change', 'quick', '--json'],
      ['change', 'quick', 'other', '--add-req', 'x', '--json'],
    ]) {
      const result = await cli(project, args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe('');
      const payload = parseJson(result.stdout);
      expect(payload).toMatchObject({
        change: null,
        artifacts: [],
        skipSpecs: false,
        applied: false,
        sync: null,
        archive: null,
        root: null,
      });
      expect(payload.status[0]).toMatchObject({ severity: 'error', code: expect.any(String) });
      expect(payload.status[0].message).toBeTruthy();
    }

    const otherParseError = await cli(project, ['change', 'list', '--json', '--nope']);
    expect(otherParseError.exitCode).toBe(1);
    const otherPayload = parseJson(otherParseError.stdout);
    expect(otherPayload).toEqual({
      status: [expect.objectContaining({ severity: 'error', code: 'unknown_option' })],
    });
  });

  it('rejects non-planning quick changes with zero side effects', async () => {
    const project = await createProject();
    const created = await cli(project, ['change', 'quick', 'non-planning', '--summary', 'state guard', '--json']);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const metaPath = path.join(project, 'tspec', 'changes', 'non-planning', '.tspec.yaml');
    const originalMeta = await fs.readFile(metaPath, 'utf-8');
    const archiveDir = path.join(project, 'tspec', 'changes', 'archive');

    for (const state of ['active', 'aborted', 'completed', 'cancelled']) {
      await fs.writeFile(metaPath, originalMeta.replace('state: planning', `state: ${state}`), 'utf-8');
      const rejected = await cli(project, ['change', 'quick', 'non-planning', '--apply', '--json']);
      expect(rejected.exitCode).toBe(1);
      const payload = parseJson(rejected.stdout);
      expect(payload).toMatchObject({ applied: false, sync: null, archive: null });
      expect(payload.status[0].code).toBe('quick_change_not_quick');
      expect(payload.status[0].message).toContain(state);
      expect(await readOptional(path.join(project, 'tspec', 'changes', 'non-planning', 'proposal.org'))).not.toBeNull();
      expect(await listOptional(archiveDir)).toEqual([]);
    }
  });

  it('rejects FSM state-node deletions, rejects package.json/bin edits, and allows comment/transition edits in global FSM', async () => {
    const project = await createProject();
    const created = await cli(project, [
      'change',
      'quick',
      'fsm-del',
      '--summary',
      'check state removal and protected paths',
      '--fsm',
      'demo',
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = path.join(project, 'tspec', 'changes', 'fsm-del');
    const changeFsmPath = path.join(changeDir, 'fsms', 'demo.mmd');
    const globalFsmPath = path.join(project, 'tspec', 'fsms', 'demo.mmd');
    const archiveDir = path.join(project, 'tspec', 'changes', 'archive');

    const removedStateFsm = `%% tspec-fsm: mode=full slug=demo lifecycle=terminating
stateDiagram-v2
    state "Idle" as Idle
    [*] --> Idle : start
    Idle --> [*] : close
`;
    await fs.writeFile(changeFsmPath, removedStateFsm, 'utf-8');
    const changeRemoved = await cli(project, ['change', 'quick', 'fsm-del', '--apply', '--json']);
    expect(changeRemoved.exitCode).toBe(1);
    const changePayload = parseJson(changeRemoved.stdout);
    expect(changePayload.status[0].code).toBe('quick_boundary_violation');
    expect(changePayload.status[0].message).toContain('Done');
    expect(changePayload.violations).toEqual([
      expect.objectContaining({ kind: 'fsm_state_change' }),
    ]);
    expect(await readOptional(globalFsmPath)).toBe(baselineFsm);
    expect(await listOptional(archiveDir)).toEqual([]);

    await fs.writeFile(changeFsmPath, baselineFsm, 'utf-8');
    await fs.writeFile(globalFsmPath, removedStateFsm, 'utf-8');
    const globalRemoved = await cli(project, ['change', 'quick', 'fsm-del', '--apply', '--json']);
    expect(globalRemoved.exitCode).toBe(1);
    const globalPayload = parseJson(globalRemoved.stdout);
    expect(globalPayload.status[0].code).toBe('quick_boundary_violation');
    expect(globalPayload.status[0].message).toContain('Done');
    expect(await readOptional(globalFsmPath)).toBe(removedStateFsm);
    expect(await listOptional(archiveDir)).toEqual([]);

    await git(project, ['checkout', '--', 'tspec/fsms/demo.mmd']);
    await fs.writeFile(path.join(project, 'package.json'), '{}\n', 'utf-8');
    const pkgRejected = await cli(project, ['change', 'quick', 'fsm-del', '--apply', '--json']);
    expect(pkgRejected.exitCode).toBe(1);
    const pkgPayload = parseJson(pkgRejected.stdout);
    expect(pkgPayload.status[0].code).toBe('quick_boundary_violation');
    expect(pkgPayload.status[0].message).toContain('package.json');
    expect(await listOptional(archiveDir)).toEqual([]);
    await fs.rm(path.join(project, 'package.json'));

    await fs.mkdir(path.join(project, 'bin'), { recursive: true });
    await fs.writeFile(path.join(project, 'bin', 'tool.js'), 'console.log(1);\n', 'utf-8');
    const binRejected = await cli(project, ['change', 'quick', 'fsm-del', '--apply', '--json']);
    expect(binRejected.exitCode).toBe(1);
    expect(parseJson(binRejected.stdout).status[0].code).toBe('quick_boundary_violation');
    expect(parseJson(binRejected.stdout).status[0].message).toContain('bin/tool.js');
    await fs.rm(path.join(project, 'bin'), { recursive: true, force: true });

    const commentAndTransition = baselineFsm
      .replace('Idle --> Done : finish', 'Idle --> Done : finish_v2\n    %% transition comment');
    await fs.writeFile(globalFsmPath, commentAndTransition, 'utf-8');
    await fs.writeFile(changeFsmPath, commentAndTransition, 'utf-8');
    const allowed = await cli(project, ['change', 'quick', 'fsm-del', '--apply', '--json']);
    expect(allowed.exitCode, allowed.stdout + allowed.stderr).toBe(0);
    const allowedPayload = parseJson(allowed.stdout);
    expect(allowedPayload).toMatchObject({ applied: true, sync: null });
    expect(await readOptional(globalFsmPath)).toBe(commentAndTransition);
    expect(await listOptional(archiveDir)).toEqual([allowedPayload.archive.archivedAs]);
  });

  it('rolls back synced specs, promoted FSMs, and planning state when quick archive commit fails', async () => {
    const project = await createProject();
    const created = await cli(project, [
      'change',
      'quick',
      'rollback-check',
      '--summary',
      'verify atomic rollback',
      '--spec',
      'demo',
      '--fsm',
      'demo',
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = path.join(project, 'tspec', 'changes', 'rollback-check');
    const specPath = path.join(project, 'tspec', 'specs', 'demo', 'spec.org');
    const globalFsmPath = path.join(project, 'tspec', 'fsms', 'demo.mmd');
    const archiveDir = path.join(project, 'tspec', 'changes', 'archive');
    const validDelta = `#+TITLE: demo Specification Delta

* MODIFIED Requirements

** Requirement: Demo behavior
The system SHALL provide a rolled-back demo response.

*** Scenario: Demo works
- *WHEN* demo is requested
- *THEN* it responds cleanly
`;
    const transitionOnly = baselineFsm.replace('Idle --> Done : finish', 'Idle --> Done : finish_rollback');
    await fs.writeFile(path.join(changeDir, 'specs', 'demo', 'spec.org'), validDelta, 'utf-8');
    await fs.writeFile(path.join(changeDir, 'fsms', 'demo.mmd'), transitionOnly, 'utf-8');

    const root = await resolveOpenSpecRoot({ startPath: project });
    await expect(
      new ArchiveCommand().executeQuick('rollback-check', root, {
        skipSpecs: false,
        beforeArchiveMove: async () => {
          throw new Error('simulated archive failure before move');
        },
      })
    ).rejects.toThrow('simulated archive failure before move');

    expect(await readOptional(specPath)).toBe(mainSpec);
    expect(await readOptional(globalFsmPath)).toBe(baselineFsm);
    expect(await readOptional(path.join(changeDir, 'proposal.org'))).not.toBeNull();
    expect(await fs.readFile(path.join(changeDir, '.tspec.yaml'), 'utf-8')).toContain('state: planning');
    expect(await listOptional(archiveDir)).toEqual([]);

    const createdNoSpec = await cli(project, [
      'change',
      'quick',
      'rollback-no-spec',
      '--summary',
      'verify no-spec atomic rollback',
      '--fsm',
      'demo',
      '--json',
    ]);
    expect(createdNoSpec.exitCode, createdNoSpec.stdout + createdNoSpec.stderr).toBe(0);
    const noSpecDir = path.join(project, 'tspec', 'changes', 'rollback-no-spec');
    await fs.writeFile(path.join(noSpecDir, 'fsms', 'demo.mmd'), transitionOnly, 'utf-8');

    await expect(
      new ArchiveCommand().executeQuick('rollback-no-spec', root, {
        skipSpecs: true,
        beforeArchiveMove: async () => {
          throw new Error('simulated no-spec failure before move');
        },
      })
    ).rejects.toThrow('simulated no-spec failure before move');

    expect(await readOptional(globalFsmPath)).toBe(baselineFsm);
    expect(await readOptional(path.join(noSpecDir, 'proposal.org'))).not.toBeNull();
    expect(await fs.readFile(path.join(noSpecDir, '.tspec.yaml'), 'utf-8')).toContain('state: planning');
    expect(await listOptional(archiveDir)).toEqual([]);
  });

  it('preserves multiline Org lists and links in --summary and keeps skill/schema quick docs aligned', async () => {
    const project = await createProject();
    const orgSummary = '- Update [[tspec/specs/demo/spec.org][demo spec]] wording\n- Keep [[file:proposal.org][proposal]] concise';
    const created = await cli(project, [
      'change',
      'quick',
      'org-summary',
      '--summary',
      orgSummary,
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const proposal = await fs.readFile(
      path.join(project, 'tspec', 'changes', 'org-summary', 'proposal.org'),
      'utf-8'
    );
    expect(proposal).toContain(`* Why\n\n${orgSummary}\n\nThis quick change`);
    expect(proposal).toContain(`* What Changes\n\n${orgSummary}\n\n* Non-Goals`);
    expect(proposal).not.toContain('- - Update');

    const validated = await cli(project, ['change', 'validate', 'org-summary', '--strict', '--no-cache']);
    expect(validated.exitCode, validated.stdout + validated.stderr).toBe(0);

    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const skillText = await fs.readFile(path.join(repoRoot, 'skills', 'tspec', 'SKILL.md'), 'utf-8');
    const schemaText = await fs.readFile(path.join(repoRoot, 'schemas', 'spec-driven-org', 'schema.yaml'), 'utf-8');
    expect(skillText).toContain('tspec change quick <name> [--summary <org>]');
    expect(skillText).toContain('--apply');
    expect(skillText).toContain('src/');
    expect(skillText).not.toContain('尚未实现');
    expect(skillText).not.toMatch(/not yet implemented/i);
    expect(schemaText).toContain('tspec change quick <name> [--summary <org>]');
    expect(schemaText).toContain('--apply');
    expect(schemaText).toContain('src/');
    expect(schemaText).not.toContain('尚未实现');
    expect(schemaText).not.toMatch(/not yet implemented/i);
  });

  it('covers remaining protected paths, quick_change_exists, staged FSM corruption, and quick_archive_failed JSON shapes', async () => {
    const project = await createProject();
    const created = await cli(project, [
      'change',
      'quick',
      'full-coverage',
      '--summary',
      'verify remaining boundary and JSON codes',
      '--spec',
      'demo',
      '--json',
    ]);
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = path.join(project, 'tspec', 'changes', 'full-coverage');
    const specPath = path.join(project, 'tspec', 'specs', 'demo', 'spec.org');
    const globalFsmPath = path.join(project, 'tspec', 'fsms', 'demo.mmd');
    const archiveDir = path.join(project, 'tspec', 'changes', 'archive');

    const duplicate = await cli(project, [
      'change',
      'quick',
      'full-coverage',
      '--summary',
      'duplicate',
      '--json',
    ]);
    expect(duplicate.exitCode).toBe(1);
    const duplicatePayload = parseJson(duplicate.stdout);
    expect(duplicatePayload).toMatchObject({
      change: null,
      artifacts: [],
      skipSpecs: false,
      applied: false,
      sync: null,
      archive: null,
    });
    expect(duplicatePayload.status[0].code).toBe('quick_change_exists');

    const validDelta = `#+TITLE: demo Specification Delta

* MODIFIED Requirements

** Requirement: Demo behavior
The system SHALL provide a coverage-checked demo response.

*** Scenario: Demo works
- *WHEN* demo is requested
- *THEN* it responds with coverage
`;
    await fs.writeFile(path.join(changeDir, 'specs', 'demo', 'spec.org'), validDelta, 'utf-8');

    for (const relPath of ['skills/tspec/SKILL.md', 'packages/pkg/index.ts', 'pnpm-lock.yaml']) {
      const target = path.join(project, ...relPath.split('/'));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, 'protected\n', 'utf-8');
      const rejected = await cli(project, ['change', 'quick', 'full-coverage', '--apply', '--json']);
      expect(rejected.exitCode, relPath).toBe(1);
      const payload = parseJson(rejected.stdout);
      expect(payload, relPath).toMatchObject({ applied: false, sync: null, archive: null });
      expect(payload.status[0].code, relPath).toBe('quick_boundary_violation');
      expect(payload.status[0].message, relPath).toContain(relPath);
      expect(await readOptional(specPath)).toBe(mainSpec);
      expect(await readOptional(globalFsmPath)).toBe(baselineFsm);
      expect(await listOptional(archiveDir)).toEqual([]);
      await fs.rm(target);
    }

    const corruptedFsm = `%% tspec-fsm: mode=full slug=demo lifecycle=terminating
stateDiagram-v2
    [*] --> ;;;
`;
    await fs.writeFile(globalFsmPath, corruptedFsm, 'utf-8');
    await git(project, ['add', 'tspec/fsms/demo.mmd']);
    const stagedCorrupt = await cli(project, ['change', 'quick', 'full-coverage', '--apply', '--json']);
    expect(stagedCorrupt.exitCode).toBe(1);
    const corruptPayload = parseJson(stagedCorrupt.stdout);
    expect(corruptPayload).toMatchObject({ applied: false, sync: null, archive: null });
    expect(corruptPayload.status[0].code).toBe('quick_fsm_validation_failed');
    expect(JSON.stringify(corruptPayload)).not.toContain('quick_boundary_violation');
    expect(await readOptional(specPath)).toBe(mainSpec);
    expect(await listOptional(archiveDir)).toEqual([]);
    await git(project, ['restore', '--staged', 'tspec/fsms/demo.mmd']);
    await git(project, ['checkout', '--', 'tspec/fsms/demo.mmd']);

    const now = new Date();
    const localDate = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    const existingArchiveName = `${localDate}-full-coverage`;
    await fs.mkdir(path.join(archiveDir, existingArchiveName), { recursive: true });
    const collision = await cli(project, ['change', 'quick', 'full-coverage', '--apply', '--json']);
    expect(collision.exitCode).toBe(1);
    const collisionPayload = parseJson(collision.stdout);
    expect(collisionPayload).toMatchObject({ applied: false, sync: null, archive: null });
    expect(collisionPayload.status[0].code).toBe('quick_archive_failed');
    expect(await readOptional(specPath)).toBe(mainSpec);
    expect(await fs.readFile(path.join(changeDir, '.tspec.yaml'), 'utf-8')).toContain('state: planning');
    expect(await listOptional(archiveDir)).toEqual([existingArchiveName]);
  });
});
