import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';
import {
  VALIDATION_CACHE_FORMAT_VERSION,
  computeMultiFileSha256,
  resolveValidationCachePath,
  resolveValidationCacheRoot,
  writeValidationCacheSnapshot,
} from '../../src/core/validation/incremental-cache.js';
import { FileSystemUtils } from '../../src/utils/file-system.js';

const VALID_SPEC_ORG = [
  '* ADDED Requirements',
  '** Requirement: Incremental dual checker',
  'The validator SHALL run Model and Graph checks incrementally by content SHA-256.',
  '*** Scenario: Valid change passes',
  '- *WHEN* ~tspec change validate~ runs',
  '- *THEN* both checkers validate the change',
  '',
].join('\n');

const VALID_MODEL_MMD = [
  '%% tspec-fsm: mode=full slug=dual-flow lifecycle=terminating',
  'stateDiagram-v2',
  '    [*] --> Draft : create [valid] / init # 初始状态',
  '    Draft --> Ready : verify [clean] / unlock # 校验通过',
  '    Ready --> [*] : finish # 结束',
  '',
].join('\n');

const FSM_REL_PATH = path.join('fsms', 'dual-flow.mmd');

const VALID_TASKS_ORG = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
  '',
  '* TODO Leaf 1',
  ':PROPERTIES:',
  ':ID: leaf-1',
  ':FILES: src/one.ts',
  ':END:',
  'First task.',
  '*** Criteria',
  'First passes.',
  '',
  '* TODO Leaf 2',
  ':PROPERTIES:',
  ':ID: leaf-2',
  ':DEPENDS_ON: leaf-1',
  ':FILES: src/two.ts',
  ':END:',
  'Second task.',
  '*** Criteria',
  'Second passes.',
  '',
].join('\n');

describe('tspec change validate Model/Graph dual checkers and incremental cache', () => {
  let workspaceDir: string;
  let cacheDir: string;
  let changeDir: string;
  const changeId = 'dual-check-change';

  const cliEnv = () => ({ TSPEC_CACHE_DIR: cacheDir });

  async function seedOrgChange(opts?: {
    model?: string | null;
    tasks?: string | null;
    spec?: string;
  }): Promise<void> {
    await fs.mkdir(path.join(workspaceDir, 'tspec', 'specs'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
    await fs.mkdir(path.join(changeDir, 'specs', 'dual-cap'), { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'proposal.org'),
      '* Why\nValidate dual checkers.\n\n* What Changes\n- Add checks.\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'specs', 'dual-cap', 'spec.org'),
      opts?.spec ?? VALID_SPEC_ORG,
      'utf-8'
    );
    if (opts?.model !== null) {
      await fs.mkdir(path.join(changeDir, 'fsms'), { recursive: true });
      await fs.writeFile(
        path.join(changeDir, FSM_REL_PATH),
        opts?.model ?? VALID_MODEL_MMD,
        'utf-8'
      );
    }
    if (opts?.tasks !== null) {
      await fs.writeFile(
        path.join(changeDir, 'tasks.org'),
        opts?.tasks ?? VALID_TASKS_ORG,
        'utf-8'
      );
    }
  }

  beforeEach(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-validate-inc-ws-'));
    cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-validate-inc-cache-'));
    changeDir = path.join(workspaceDir, 'tspec', 'changes', changeId);
  });

  afterEach(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true });
    await fs.rm(cacheDir, { recursive: true, force: true });
  });

  it('passes strict validation, caches fingerprints in OS cache dir only, skips unchanged domains, and honors --no-cache', async () => {
    await seedOrgChange();

    // Run 1: both Model and Graph run
    const run1 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run1.exitCode, run1.stderr).toBe(0);
    const json1 = JSON.parse(run1.stdout);
    expect(json1.items[0].valid).toBe(true);
    expect(json1.items[0].issues).toEqual([]);
    expect(json1.incremental).toEqual({ model: 'checked', graph: 'checked' });
    expect(json1.items[0].incremental).toEqual({ model: 'checked', graph: 'checked' });

    // Confirm zero cache or derived graph files inside changeDir, and cache exists in OS cacheDir
    const changeEntries = await fs.readdir(changeDir);
    expect(changeEntries).not.toContain('task-graph.json');
    expect(changeEntries).not.toContain('graph.json');
    expect(changeEntries).not.toContain('model.view.json');
    const cacheFile = resolveValidationCachePath(changeDir, { env: cliEnv() });
    expect(cacheFile.startsWith(path.resolve(cacheDir))).toBe(true);
    const cachedSnapshot = JSON.parse(await fs.readFile(cacheFile, 'utf-8'));
    expect(cachedSnapshot.modelSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(cachedSnapshot.graphSha256).toMatch(/^[a-f0-9]{64}$/);

    // Run 2: edit ONLY tasks.org -> Graph checked, Model skipped
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      VALID_TASKS_ORG.replace('Second passes.', 'Second passes after edit.'),
      'utf-8'
    );
    const run2 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run2.exitCode, run2.stderr).toBe(0);
    const json2 = JSON.parse(run2.stdout);
    expect(json2.incremental).toEqual({ model: 'skipped', graph: 'checked' });
    expect(json2.items[0].incremental).toEqual({ model: 'skipped', graph: 'checked' });

    // Run 3: edit ONLY fsms/dual-flow.mmd -> Model checked, Graph skipped
    await fs.writeFile(
      path.join(changeDir, FSM_REL_PATH),
      VALID_MODEL_MMD.replace('# 校验通过', '# 更新备注后仍通过'),
      'utf-8'
    );
    const run3 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run3.exitCode, run3.stderr).toBe(0);
    const json3 = JSON.parse(run3.stdout);
    expect(json3.incremental).toEqual({ model: 'checked', graph: 'skipped' });
    expect(json3.items[0].incremental).toEqual({ model: 'checked', graph: 'skipped' });

    // Run 4: no edits -> both skipped
    const run4 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run4.exitCode, run4.stderr).toBe(0);
    const json4 = JSON.parse(run4.stdout);
    expect(json4.incremental).toEqual({ model: 'skipped', graph: 'skipped' });

    // Run 5: --no-cache forces both Model and Graph to run despite cache hit
    const run5 = await runCLI(['change', 'validate', changeId, '--strict', '--no-cache', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run5.exitCode, run5.stderr).toBe(0);
    const json5 = JSON.parse(run5.stdout);
    expect(json5.incremental).toEqual({ model: 'checked', graph: 'checked' });
    expect(json5.items[0].incremental).toEqual({ model: 'checked', graph: 'checked' });
  });

  it('reports ERROR for dependency cycles and dangling dependencies in tasks.org and never caches a failed Graph domain', async () => {
    const danglingTasks = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Broken task',
      ':PROPERTIES:',
      ':ID: leaf-broken',
      ':DEPENDS_ON: missing-upstream-id',
      ':END:',
    ].join('\n');
    await seedOrgChange({ tasks: danglingTasks });

    const fail1 = await runCLI(['change', 'validate', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(fail1.exitCode).toBe(1);
    const json1 = JSON.parse(fail1.stdout);
    expect(json1.items[0].valid).toBe(false);
    expect(json1.incremental).toEqual({ model: 'checked', graph: 'checked' });
    expect(json1.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: 'tasks.org',
          line: 3,
          message: expect.stringContaining('missing-upstream-id'),
        }),
      ])
    );

    // Re-running without edits MUST re-run Graph (never skipped) and still fail
    const fail2 = await runCLI(['change', 'validate', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(fail2.exitCode).toBe(1);
    const json2 = JSON.parse(fail2.stdout);
    expect(json2.incremental).toEqual({ model: 'skipped', graph: 'checked' });
    expect(json2.items[0].valid).toBe(false);
    expect(json2.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: 'tasks.org',
          line: 3,
        }),
      ])
    );

    // Replace with a cycle -> still fails with cycle ERROR and line number
    const cyclicTasks = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Cycle A',
      ':PROPERTIES:',
      ':ID: cyc-a',
      ':DEPENDS_ON: cyc-b',
      ':END:',
      '* TODO Cycle B',
      ':PROPERTIES:',
      ':ID: cyc-b',
      ':DEPENDS_ON: cyc-a',
      ':END:',
    ].join('\n');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), cyclicTasks, 'utf-8');

    const cycleRes = await runCLI(['change', 'validate', changeId], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(cycleRes.exitCode).toBe(1);
    expect(cycleRes.stderr).toContain('tasks.org:');
    expect(cycleRes.stderr).toMatch(/dependency cycle/i);
  });

  it('reports ERROR for invalid fsms/dual-flow.mmd guard or unreachable state and never caches a failed Model domain', async () => {
    const brokenModel = [
      '%% tspec-fsm: mode=full slug=dual-flow lifecycle=terminating',
      'stateDiagram-v2',
      '    [*] --> Start : boot [unclosed_guard / init',
      '    Orphan --> Start : jump',
    ].join('\n');
    await seedOrgChange({ model: brokenModel });

    const run1 = await runCLI(['change', 'validate', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run1.exitCode).toBe(1);
    const json1 = JSON.parse(run1.stdout);
    expect(json1.items[0].valid).toBe(false);
    expect(json1.incremental).toEqual({ model: 'checked', graph: 'checked' });
    expect(json1.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: FSM_REL_PATH,
          line: 3,
          message: expect.stringMatching(/unclosed guard/i),
        }),
        expect.objectContaining({
          level: 'ERROR',
          path: FSM_REL_PATH,
          line: 4,
          message: expect.stringMatching(/unreachable isolated state.*Orphan/i),
        }),
      ])
    );

    // Re-running without edits MUST re-run Model and still fail
    const run2 = await runCLI(['change', 'validate', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run2.exitCode).toBe(1);
    const json2 = JSON.parse(run2.stdout);
    expect(json2.incremental).toEqual({ model: 'checked', graph: 'skipped' });
    expect(json2.items[0].valid).toBe(false);
  });

  it('warns on forbidden model.view.json sidecar even when model/graph are cached, and fails under --strict', async () => {
    await seedOrgChange();

    const cleanRun = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(cleanRun.exitCode).toBe(0);

    // Manually drop forbidden model.view.json without touching model.mmd or tasks.org
    await fs.writeFile(path.join(changeDir, 'model.view.json'), '{"zoom":1}\n', 'utf-8');

    const nonStrict = await runCLI(['change', 'validate', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(nonStrict.exitCode).toBe(0);
    const nonStrictJson = JSON.parse(nonStrict.stdout);
    expect(nonStrictJson.items[0].valid).toBe(true);
    expect(nonStrictJson.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'WARNING',
          path: 'model.view.json',
          message: expect.stringContaining('model.view.json'),
        }),
      ])
    );

    const strict = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(strict.exitCode).toBe(1);
    const strictJson = JSON.parse(strict.stdout);
    expect(strictJson.items[0].valid).toBe(false);
    expect(strictJson.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'WARNING',
          path: 'model.view.json',
        }),
      ])
    );
  });

  it('re-checks a domain when switching from non-strict pass with warnings to --strict', async () => {
    const parallelWarningModel = [
      '%% tspec-fsm: mode=full slug=dual-flow lifecycle=terminating',
      'stateDiagram-v2',
      '    [*] --> Active : begin',
      '    Active --> Done : finish [ok]',
      '    Active --> Done : force_finish [admin]',
      '    Done --> [*]',
    ].join('\n');
    await seedOrgChange({ model: parallelWarningModel });

    const nonStrict = await runCLI(['change', 'validate', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(nonStrict.exitCode).toBe(0);

    const strict = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(strict.exitCode).toBe(1);
    const strictJson = JSON.parse(strict.stdout);
    expect(strictJson.incremental.model).toBe('checked');
    expect(strictJson.items[0].valid).toBe(false);
  });

  it('degrades gracefully when OPENSPEC_CACHE_DIR is unwritable and handles CRLF + BOM inputs', async () => {
    const crlfModel = '\uFEFF' + VALID_MODEL_MMD.replace(/\n/g, '\r\n');
    const crlfTasks = '\uFEFF' + VALID_TASKS_ORG.replace(/\n/g, '\r\n');
    await seedOrgChange({ model: crlfModel, tasks: crlfTasks });

    // Point OPENSPEC_CACHE_DIR to a regular file so mkdir/write fails
    const blockerFile = path.join(cacheDir, 'not-a-dir');
    await fs.writeFile(blockerFile, 'blocked', 'utf-8');

    const res = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: { TSPEC_CACHE_DIR: blockerFile },
    });
    expect(res.exitCode, res.stderr).toBe(0);
    const json = JSON.parse(res.stdout);
    expect(json.items[0].valid).toBe(true);
    expect(json.incremental).toEqual({ model: 'checked', graph: 'checked' });
  });

  it('recovers from corrupt cache files, marks absent artifacts, supports bulk --all --no-cache, and resolves cross-platform cache roots', async () => {
    await seedOrgChange({ model: null });

    const run1 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run1.exitCode, run1.stderr).toBe(0);
    expect(JSON.parse(run1.stdout).incremental).toEqual({ model: 'absent', graph: 'checked' });

    const cacheFile = resolveValidationCachePath(changeDir, { env: cliEnv() });
    await fs.writeFile(cacheFile, '{corrupt json', 'utf-8');

    const run2 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run2.exitCode, run2.stderr).toBe(0);
    expect(JSON.parse(run2.stdout).incremental).toEqual({ model: 'absent', graph: 'checked' });

    const bulkSkip = await runCLI(['change', 'validate', '--all', '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(bulkSkip.exitCode, bulkSkip.stderr).toBe(0);
    expect(JSON.parse(bulkSkip.stdout).items[0].incremental).toEqual({
      model: 'absent',
      graph: 'skipped',
    });

    const bulkFull = await runCLI(['change', 'validate', '--all', '--strict', '--no-cache', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(bulkFull.exitCode, bulkFull.stderr).toBe(0);
    expect(JSON.parse(bulkFull.stdout).items[0].incremental).toEqual({
      model: 'absent',
      graph: 'checked',
    });

    const winRoot = resolveValidationCacheRoot({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
      tmpdir: 'C:\\Temp',
    });
    expect(winRoot).toBe(path.win32.join('C:\\Users\\dev\\AppData\\Local', 'tspec', 'cache', 'validate'));

    const linuxRoot = resolveValidationCacheRoot({
      platform: 'linux',
      env: { XDG_CACHE_HOME: '/home/dev/.cache' },
      tmpdir: '/tmp',
    });
    expect(linuxRoot).toBe(path.posix.join('/home/dev/.cache', 'tspec', 'validate'));
  });

  it('rejects --full and --no-cache on spec validate and validates all selected specs directly without caching', async () => {
    const validMainSpec = (title: string) => [
      '* Purpose',
      `${title} validates directly without an incremental cache domain.`,
      '',
      '* Requirements',
      `** Requirement: ${title}`,
      `The validator SHALL check ${title} directly on every invocation.`,
      '*** Scenario: Direct validation succeeds',
      '- *WHEN* tspec spec validate runs',
      '- *THEN* the specification passes without writing cache files',
      '',
    ].join('\n');

    await fs.mkdir(path.join(workspaceDir, 'tspec', 'specs', 'cap-one'), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, 'tspec', 'specs', 'cap-two'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(workspaceDir, 'tspec', 'specs', 'cap-one', 'spec.org'),
      validMainSpec('Capability one'),
      'utf-8'
    );
    await fs.writeFile(
      path.join(workspaceDir, 'tspec', 'specs', 'cap-two', 'spec.org'),
      validMainSpec('Capability two'),
      'utf-8'
    );

    for (const [args, expectedError] of [
      [['change', 'validate', '--all', '--full', '--json'], "unknown option '--full'"],
      [['spec', 'validate', 'cap-one', '--full', '--json'], "unknown option '--full'"],
      [['spec', 'validate', '--all', '--full', '--json'], "unknown option '--full'"],
      [['spec', 'validate', 'cap-one', '--no-cache', '--json'], "unknown option '--no-cache'"],
      [['spec', 'validate', '--all', '--no-cache', '--json'], "unknown option '--no-cache'"],
    ] as const) {
      const rejected = await runCLI([...args], { cwd: workspaceDir, env: cliEnv() });
      expect(rejected.exitCode, args.join(' ')).not.toBe(0);
      expect(rejected.stdout + rejected.stderr).toContain(expectedError);
    }

    const bulk = await runCLI(['spec', 'validate', '--all', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(bulk.exitCode, bulk.stderr).toBe(0);
    const bulkJson = JSON.parse(bulk.stdout);
    expect(bulkJson.incremental).toBeUndefined();
    expect(bulkJson.items.map((item: { id: string }) => item.id)).toEqual(['cap-one', 'cap-two']);
    for (const item of bulkJson.items) {
      expect(item.valid).toBe(true);
      expect(item.incremental).toBeUndefined();
    }

    const single = await runCLI(['spec', 'validate', 'cap-one', '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(single.exitCode, single.stderr).toBe(0);
    const singleJson = JSON.parse(single.stdout);
    expect(singleJson.incremental).toBeUndefined();
    expect(singleJson.items[0].incremental).toBeUndefined();
    expect(await fs.readdir(cacheDir)).toEqual([]);
  });

  it('keeps --report findings and --report full independent of --no-cache and bypasses cached pass snapshots', async () => {
    const cleanDir = path.join(workspaceDir, 'tspec', 'changes', 'clean-change');
    const staleDir = path.join(workspaceDir, 'tspec', 'changes', 'stale-change');
    const cyclicTasks = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Cycle A',
      ':PROPERTIES:',
      ':ID: cyc-a',
      ':DEPENDS_ON: cyc-b',
      ':END:',
      '* TODO Cycle B',
      ':PROPERTIES:',
      ':ID: cyc-b',
      ':DEPENDS_ON: cyc-a',
      ':END:',
      '',
    ].join('\n');

    await fs.mkdir(path.join(workspaceDir, 'tspec', 'specs'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
    for (const [dir, tasks] of [
      [cleanDir, VALID_TASKS_ORG],
      [staleDir, cyclicTasks],
    ] as const) {
      await fs.mkdir(path.join(dir, 'specs', 'dual-cap'), { recursive: true });
      await fs.writeFile(path.join(dir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
      await fs.writeFile(
        path.join(dir, 'proposal.org'),
        '* Why\nValidate report independence.\n\n* What Changes\n- Check cache bypass.\n',
        'utf-8'
      );
      await fs.writeFile(path.join(dir, 'specs', 'dual-cap', 'spec.org'), VALID_SPEC_ORG, 'utf-8');
      await fs.writeFile(path.join(dir, 'tasks.org'), tasks, 'utf-8');
    }

    const warmClean = await runCLI(['change', 'validate', 'clean-change', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(warmClean.exitCode, warmClean.stderr).toBe(0);

    const staleGraphSha = computeMultiFileSha256([
      { relativePath: 'tasks.org', bytes: Buffer.from(cyclicTasks, 'utf-8') },
      { relativePath: '.tspec.yaml#task_model', bytes: Buffer.from('workflow-v1', 'utf-8') },
    ]);
    const canonicalStaleDir = FileSystemUtils.canonicalizeExistingPath(path.resolve(staleDir));
    const wrote = await writeValidationCacheSnapshot(
      staleDir,
      {
        formatVersion: VALIDATION_CACHE_FORMAT_VERSION,
        changeDir: canonicalStaleDir,
        strict: false,
        graphSha256: staleGraphSha,
        domains: {
          graph: {
            sha256: staleGraphSha,
            strict: false,
            summary: { errors: 0, warnings: 0, info: 0 },
          },
        },
        summary: { errors: 0, warnings: 0, info: 0 },
        updatedAt: '2026-12-26T00:00:00.000Z',
      },
      { env: cliEnv() }
    );
    expect(wrote).toBe(true);

    const cachedFindings = await runCLI(
      ['change', 'validate', '--all', '--report', 'findings', '--json'],
      { cwd: workspaceDir, env: cliEnv() }
    );
    expect(cachedFindings.exitCode, cachedFindings.stderr).toBe(0);
    const cachedFindingsJson = JSON.parse(cachedFindings.stdout);
    expect(cachedFindingsJson.report).toEqual({
      kind: 'validation-findings',
      version: '1.0',
      scope: 'changes',
      returnedItems: 0,
      totalItems: 2,
    });
    expect(cachedFindingsJson.itemFindings).toEqual([]);

    const forcedFindings = await runCLI(
      ['change', 'validate', '--all', '--report', 'findings', '--no-cache', '--json'],
      { cwd: workspaceDir, env: cliEnv() }
    );
    expect(forcedFindings.exitCode).toBe(1);
    const forcedFindingsJson = JSON.parse(forcedFindings.stdout);
    expect(forcedFindingsJson.report).toEqual({
      kind: 'validation-findings',
      version: '1.0',
      scope: 'changes',
      returnedItems: 1,
      totalItems: 2,
    });
    expect(forcedFindingsJson.itemFindings).toHaveLength(1);
    expect(forcedFindingsJson.itemFindings[0].id).toBe('stale-change');
    expect(forcedFindingsJson.itemFindings[0].incremental).toEqual({
      model: 'absent',
      graph: 'checked',
    });
    expect(
      forcedFindingsJson.itemFindings[0].issues.some((issue: { message: string }) =>
        /dependency cycle/i.test(issue.message)
      )
    ).toBe(true);

    const directFindings = await runCLI(
      ['change', 'validate', 'stale-change', '--report', 'findings', '--no-cache', '--json'],
      { cwd: workspaceDir, env: cliEnv() }
    );
    expect(directFindings.exitCode).toBe(1);
    const directFindingsJson = JSON.parse(directFindings.stdout);
    expect(directFindingsJson.report).toEqual({
      kind: 'validation-findings',
      version: '1.0',
      returnedItems: 1,
      totalItems: 1,
    });
    expect(directFindingsJson.itemFindings[0].id).toBe('stale-change');

    const forcedFull = await runCLI(
      ['change', 'validate', '--all', '--report', 'full', '--no-cache', '--json'],
      { cwd: workspaceDir, env: cliEnv() }
    );
    expect(forcedFull.exitCode).toBe(1);
    const forcedFullJson = JSON.parse(forcedFull.stdout);
    expect(forcedFullJson.items.map((item: { id: string }) => item.id)).toEqual([
      'clean-change',
      'stale-change',
    ]);
    expect(forcedFullJson.items[0].incremental).toEqual({ model: 'absent', graph: 'checked' });
    expect(forcedFullJson.items[0].valid).toBe(true);
    expect(forcedFullJson.items[1].incremental).toEqual({ model: 'absent', graph: 'checked' });
    expect(forcedFullJson.items[1].valid).toBe(false);
  });

  it('runs full validation during archive even when a valid formatVersion 1 cache snapshot claims pass', async () => {
    const cyclicTasks = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Cycle A',
      ':PROPERTIES:',
      ':ID: cyc-a',
      ':DEPENDS_ON: cyc-b',
      ':END:',
      '* TODO Cycle B',
      ':PROPERTIES:',
      ':ID: cyc-b',
      ':DEPENDS_ON: cyc-a',
      ':END:',
      '',
    ].join('\n');
    await seedOrgChange({ model: null, tasks: cyclicTasks });

    const graphSha = computeMultiFileSha256([
      { relativePath: 'tasks.org', bytes: Buffer.from(cyclicTasks, 'utf-8') },
      { relativePath: '.tspec.yaml#task_model', bytes: Buffer.from('workflow-v1', 'utf-8') },
    ]);
    const canonicalChangeDir = FileSystemUtils.canonicalizeExistingPath(path.resolve(changeDir));
    const wrote = await writeValidationCacheSnapshot(
      changeDir,
      {
        formatVersion: VALIDATION_CACHE_FORMAT_VERSION,
        changeDir: canonicalChangeDir,
        strict: false,
        graphSha256: graphSha,
        domains: {
          graph: {
            sha256: graphSha,
            strict: false,
            summary: { errors: 0, warnings: 0, info: 0 },
          },
        },
        summary: { errors: 0, warnings: 0, info: 0 },
        updatedAt: '2026-12-26T00:00:00.000Z',
      },
      { env: cliEnv() }
    );
    expect(wrote).toBe(true);

    const cachedValidate = await runCLI(['change', 'validate', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(cachedValidate.exitCode, cachedValidate.stderr).toBe(0);
    expect(JSON.parse(cachedValidate.stdout).incremental).toEqual({
      model: 'absent',
      graph: 'skipped',
    });

    const archiveResult = await runCLI(['archive', changeId, '-y'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(archiveResult.exitCode).toBe(1);
    expect(archiveResult.stdout + archiveResult.stderr).toMatch(/dependency cycle/i);
    await expect(fs.stat(changeDir)).resolves.toBeDefined();
  });

  it('bypasses a matching stale cache entry under --no-cache in JSON and text modes', async () => {
    await seedOrgChange();

    const run1 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(run1.exitCode, run1.stderr).toBe(0);
    expect(JSON.parse(run1.stdout).incremental).toEqual({ model: 'checked', graph: 'checked' });

    const cleanNoCacheText = await runCLI(['change', 'validate', changeId, '--strict', '--no-cache'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(cleanNoCacheText.exitCode, cleanNoCacheText.stderr).toBe(0);
    expect(cleanNoCacheText.stdout).toContain(`Change '${changeId}' is valid`);
    expect(cleanNoCacheText.stdout + cleanNoCacheText.stderr).not.toMatch(/skipped|cache hit/i);

    // Poison the graph cache entry with the real SHA-256 of a broken tasks.org so only --no-cache catches the cycle.
    const cyclicTasks = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Cycle A',
      ':PROPERTIES:',
      ':ID: cyc-a',
      ':DEPENDS_ON: cyc-b',
      ':END:',
      '* TODO Cycle B',
      ':PROPERTIES:',
      ':ID: cyc-b',
      ':DEPENDS_ON: cyc-a',
      ':END:',
      '',
    ].join('\n');
    const cyclicBytes = Buffer.from(cyclicTasks, 'utf-8');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), cyclicBytes);

    const poisonedGraphSha = computeMultiFileSha256([
      { relativePath: 'tasks.org', bytes: cyclicBytes },
      { relativePath: '.tspec.yaml#task_model', bytes: Buffer.from('workflow-v1', 'utf-8') },
    ]);
    const cacheFile = resolveValidationCachePath(changeDir, { env: cliEnv() });
    const snapshot = JSON.parse(await fs.readFile(cacheFile, 'utf-8'));
    snapshot.graphSha256 = poisonedGraphSha;
    snapshot.domains.graph.sha256 = poisonedGraphSha;
    await fs.writeFile(cacheFile, JSON.stringify(snapshot, null, 2) + '\n', 'utf-8');

    const cachedRun = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(cachedRun.exitCode, cachedRun.stderr).toBe(0);
    expect(JSON.parse(cachedRun.stdout).incremental).toEqual({ model: 'skipped', graph: 'skipped' });

    const bypassedJson = await runCLI(['change', 'validate', changeId, '--strict', '--no-cache', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(bypassedJson.exitCode).toBe(1);
    const bypassedPayload = JSON.parse(bypassedJson.stdout);
    expect(bypassedPayload.incremental).toEqual({ model: 'checked', graph: 'checked' });
    expect(bypassedPayload.items[0].incremental).toEqual({ model: 'checked', graph: 'checked' });
    expect(bypassedPayload.items[0].valid).toBe(false);
    expect(bypassedPayload.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: 'tasks.org',
          message: expect.stringMatching(/dependency cycle/i),
        }),
      ])
    );

    const bypassedText = await runCLI(['change', 'validate', changeId, '--strict', '--no-cache'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(bypassedText.exitCode).toBe(1);
    expect(bypassedText.stderr).toMatch(/dependency cycle/i);
    expect(bypassedText.stdout + bypassedText.stderr).not.toMatch(/skipped|cache hit/i);
  });

  it('invalidates cache on file path rename, task_model metadata change, baseline FSM change, spec change, and directory move', async () => {
    await seedOrgChange();

    const warm1 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(warm1.exitCode, warm1.stderr).toBe(0);
    const warm2 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(warm2.exitCode, warm2.stderr).toBe(0);
    expect(JSON.parse(warm2.stdout).incremental).toEqual({ model: 'skipped', graph: 'skipped' });

    // Global baseline FSM change invalidates only the model domain.
    const baselineFile = path.join(workspaceDir, 'tspec', 'fsms', 'dual-flow.mmd');
    await fs.mkdir(path.dirname(baselineFile), { recursive: true });
    await fs.writeFile(
      baselineFile,
      VALID_MODEL_MMD.replace('# 初始状态', '# 基线变更'),
      'utf-8'
    );
    const afterBaseline = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(afterBaseline.exitCode, afterBaseline.stderr).toBe(0);
    expect(JSON.parse(afterBaseline.stdout).incremental).toEqual({ model: 'checked', graph: 'skipped' });

    // Rename FSM file with identical bytes -> path change invalidates model domain and reports slug mismatch.
    const originalFsmPath = path.join(changeDir, FSM_REL_PATH);
    const renamedFsmPath = path.join(changeDir, 'fsms', 'renamed-flow.mmd');
    await fs.rename(originalFsmPath, renamedFsmPath);
    const afterRename = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(afterRename.exitCode).toBe(1);
    const afterRenameJson = JSON.parse(afterRename.stdout);
    expect(afterRenameJson.incremental).toEqual({ model: 'checked', graph: 'skipped' });
    expect(afterRenameJson.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: path.join('fsms', 'renamed-flow.mmd'),
          message: expect.stringMatching(/slug.*does not match filename/i),
        }),
      ])
    );

    // Restore FSM and re-warm both domains.
    await fs.rename(renamedFsmPath, originalFsmPath);
    const rewarm1 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(rewarm1.exitCode, rewarm1.stderr).toBe(0);
    const rewarm2 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(rewarm2.exitCode, rewarm2.stderr).toBe(0);
    expect(JSON.parse(rewarm2.stdout).incremental).toEqual({ model: 'skipped', graph: 'skipped' });

    // Metadata change in .tspec.yaml invalidates graph domain without touching tasks.org.
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      'schema: spec-driven-org\ntask_model: unsupported-model\n',
      'utf-8'
    );
    const afterMetadata = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(afterMetadata.exitCode).toBe(1);
    const afterMetadataJson = JSON.parse(afterMetadata.stdout);
    expect(afterMetadataJson.incremental).toBeUndefined();
    expect(afterMetadataJson.items[0].valid).toBe(false);
    expect(afterMetadataJson.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: '.tspec.yaml',
          message: expect.stringMatching(/task_model|workflow-v1/i),
        }),
      ])
    );

    // Restore metadata and break spec.org -> specs are always re-checked even with cached model/graph.
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await fs.writeFile(path.join(changeDir, 'specs', 'dual-cap', 'spec.org'), '* BROKEN\n', 'utf-8');
    const afterSpec = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(afterSpec.exitCode).toBe(1);

    // Move change directory to a new path -> new canonical path does not reuse old cache entry.
    await fs.writeFile(path.join(changeDir, 'specs', 'dual-cap', 'spec.org'), VALID_SPEC_ORG, 'utf-8');
    const movedChangeId = 'moved-dual-check-change';
    const movedChangeDir = path.join(workspaceDir, 'tspec', 'changes', movedChangeId);
    await fs.cp(changeDir, movedChangeDir, { recursive: true });
    const afterMove = await runCLI(['change', 'validate', movedChangeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(afterMove.exitCode, afterMove.stderr).toBe(0);
    expect(JSON.parse(afterMove.stdout).incremental).toEqual({ model: 'checked', graph: 'checked' });
  });
});
