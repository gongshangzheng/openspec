import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import {
  resolveOrgTaskGraphCacheRoot,
} from '../../src/core/org-task-graph-store.js';
import {
  resolveValidationCachePath,
} from '../../src/core/validation/incremental-cache.js';
import { FileSystemUtils } from '../../src/utils/file-system.js';
import { runCLI } from '../helpers/run-cli.js';

const MODEL_PERSISTENT_V1 = [
  '%% tspec-fsm: mode=full slug=order-flow lifecycle=terminating',
  'stateDiagram-v2',
  '    state "草稿订单" as Draft',
  '    state "已提交" as Submitted',
  '    state "已完成" as Completed',
  '    [*] --> Draft : create / init # 创建草稿',
  '    Draft --> Submitted : submit [itemsReady] / lock # 校验库存后提交',
  '    Submitted --> Completed : fulfill [paid] / notify # 履约完成',
  '    Completed --> [*]',
  '    note right of Submitted : 等待支付与出库确认',
  '',
].join('\n');

const MODEL_PERSISTENT_V2 = [
  '%% tspec-fsm: mode=full slug=order-flow lifecycle=terminating',
  'stateDiagram-v2',
  '    state "草稿订单" as Draft',
  '    state "已提交" as Submitted',
  '    state "已审核" as Approved',
  '    state "已完成" as Completed',
  '    [*] --> Draft : create / init',
  '    Draft --> Submitted : submit [itemsReady] / lock',
  '    Submitted --> Approved : approve [riskOk] / sign # 审核通过',
  '    Approved --> Completed : fulfill [paid] / notify',
  '    Completed --> [*]',
  '    note left of Approved : 记录审核签名',
  '',
].join('\n');

const MODEL_DELTA_V3 = [
  '%% tspec-fsm: mode=delta slug=order-flow lifecycle=terminating',
  'stateDiagram-v2',
  '%% ADDED',
  '    state "已取消" as Cancelled',
  '    Draft --> Cancelled : cancel [notSubmitted] / release',
  '    Cancelled --> [*]',
  '',
].join('\n');

const SPEC_ORG_DELTA = [
  '* ADDED Requirements',
  '** Requirement: Streamlined Org CLI workflow',
  'The CLI SHALL validate five-file Org changes incrementally, cache task graphs outside the repository, enforce full validation on archive, and support compact and full task reads.',
  '*** Scenario: Full journey completes',
  '- *WHEN* validating, reading tasks, and archiving an Org change',
  '- *THEN* caches remain outside the repository and persistent models are promoted',
  '',
].join('\n');

function buildTasksOrg(opts?: { verified?: boolean; criteriaSuffix?: string }): string {
  const verified = opts?.verified ?? false;
  const suffix = opts?.criteriaSuffix ?? '';
  const criteriaAlpha = `Alpha criteria pass.${suffix}`;
  const criteriaBeta = 'Beta criteria pass.';
  let evidenceSeq = 0;
  const evidenceBlock = (criteria: string, ts: string) =>
    verified
      ? (() => {
          evidenceSeq += 1;
          return [
          '*** Evidences',
          `**** [PASS] ${ts} Verified`,
          ':PROPERTIES:',
          `:ID: 13131313-1313-4313-8313-1313131313${String(evidenceSeq).padStart(2, '0')}`,
          `:SLUG: rec-verified-${evidenceSeq}`,
          ':RESULT: pass',
          `:CRITERIA_SHA256: ${computeCriteriaSha256(criteria)}`,
          `:RECORDED_AT: ${ts}`,
          ':END:',
          `Verified at ${ts}.`,
        ];
        })()
      : [];

  return [
    '#+TITLE: Order Flow Tasks',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
    '#+STARTUP: num',
    '',
    '* TODO Order Flow',
    ':PROPERTIES:',
    ':ID: parent-order',
    ':HANDLE: parent-order',
    ':END:',
    `** ${verified ? 'DONE' : 'TODO'} Alpha Task`,
    ':PROPERTIES:',
    ':ID: alpha',
    ':HANDLE: alpha',
    ':FILES: src/alpha.ts',
    ':DRIVER: orca',
    ':ROLE: executor',
    ':EFFORT: S',
    ':OWNER: team-a',
    ':END:',
    'Alpha body.',
    '*** Criteria',
    criteriaAlpha,
    ...evidenceBlock(criteriaAlpha, '2026-12-20T01:00:00.000Z'),
    `** ${verified ? 'DONE' : 'DOING'} Beta Task`,
    ':PROPERTIES:',
    ':ID: beta',
    ':HANDLE: beta',
    ':DEPENDS_ON: alpha',
    ':FILES: src/beta.ts',
    ':DRIVER: orca',
    ':ROLE: verifier',
    ':EFFORT: M',
    ':OWNER: team-b',
    ':END:',
    'Beta body.',
    '*** Criteria',
    criteriaBeta,
    ...evidenceBlock(criteriaBeta, '2026-12-20T02:00:00.000Z'),
    '',
  ].join('\n');
}

async function listRelativeFiles(root: string): Promise<string[]> {
  const results: string[] = [];
  const walk = async (dir: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        results.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  };
  await walk(root);
  return results;
}

describe('E2E: five-file Org model workflow, OS cache, incremental validate, archive promotion, and streamlined task CLI', () => {
  let workspaceDir: string;
  let cacheDir: string;

  const cliEnv = () => ({ TSPEC_CACHE_DIR: cacheDir });

  beforeEach(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-e2e-streamline-ws-'));
    cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-e2e-streamline-cache-'));
    const init = await runCLI(['init', '--tools', 'none'], { cwd: workspaceDir, env: cliEnv() });
    expect(init.exitCode, init.stdout + init.stderr).toBe(0);
    await fs.writeFile(
      path.join(workspaceDir, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true });
    await fs.rm(cacheDir, { recursive: true, force: true });
  });

  async function createFiveFileChange(
    changeId: string,
    opts?: { model?: string; verified?: boolean; includeDesign?: boolean }
  ): Promise<string> {
    const created = await runCLI(
      ['change', 'new', changeId, '--clarified', '--schema', 'spec-driven-org', '--json'],
      { cwd: workspaceDir, env: cliEnv() }
    );
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    const changeDir = JSON.parse(created.stdout).change.path as string;

    await fs.writeFile(
      path.join(changeDir, 'proposal.org'),
      '* Why\nVerify end-to-end Org streamline workflow.\n\n* What Changes\n- Add five-file model and CLI workflow.\n',
      'utf-8'
    );
    await fs.mkdir(path.join(changeDir, 'specs', 'order-flow'), { recursive: true });
    await fs.writeFile(
      path.join(changeDir, 'specs', 'order-flow', 'spec.org'),
      SPEC_ORG_DELTA,
      'utf-8'
    );
    if (opts?.includeDesign ?? true) {
      await fs.writeFile(
        path.join(changeDir, 'design.org'),
        '* Architecture\nKeep derived caches outside the repository.\n',
        'utf-8'
      );
    }
    await fs.mkdir(path.join(changeDir, 'fsms'), { recursive: true });
    await fs.writeFile(
      path.join(changeDir, 'fsms', 'order-flow.mmd'),
      opts?.model ?? MODEL_PERSISTENT_V1,
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      buildTasksOrg({ verified: opts?.verified ?? false }),
      'utf-8'
    );
    return changeDir;
  }

  it('covers five-file layout, OS cache task graph, model.view.json warning/strict, incremental validate + --no-cache, archive fallback & model promotion, and batch task show named fields', async () => {
    const changeId = 'order-flow-v1';
    const changeDir = await createFiveFileChange(changeId, { model: MODEL_PERSISTENT_V1, verified: false });

    // 1. Validate run 1: five-file layout including model.mmd title/ID separation and note passes strict mode.
    const val1 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(val1.exitCode, val1.stdout + val1.stderr).toBe(0);
    const val1Json = JSON.parse(val1.stdout);
    expect(val1Json.items[0].valid).toBe(true);
    expect(val1Json.incremental).toEqual({ model: 'checked', graph: 'checked' });

    // 2. Validate run 2 (no change): both domains skipped via OS cache.
    const val2 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(val2.exitCode, val2.stdout + val2.stderr).toBe(0);
    expect(JSON.parse(val2.stdout).incremental).toEqual({ model: 'skipped', graph: 'skipped' });

    // 3. Validate run 3 (only tasks.org modified): only graph re-checked.
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      buildTasksOrg({ verified: false, criteriaSuffix: ' Updated.' }),
      'utf-8'
    );
    const val3 = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(val3.exitCode, val3.stdout + val3.stderr).toBe(0);
    expect(JSON.parse(val3.stdout).incremental).toEqual({ model: 'skipped', graph: 'checked' });

    // 4. Validate run 4 (--no-cache): forces both domains to run even on cache hit.
    const val4 = await runCLI(['change', 'validate', changeId, '--strict', '--no-cache', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(val4.exitCode, val4.stdout + val4.stderr).toBe(0);
    expect(JSON.parse(val4.stdout).incremental).toEqual({ model: 'checked', graph: 'checked' });

    // 5. Forbidden model.view.json sidecar warns when non-strict and fails under --strict even when model/graph are cached.
    const sidecarPath = path.join(changeDir, 'model.view.json');
    await fs.writeFile(sidecarPath, '{"zoom":1}\n', 'utf-8');
    const sidecarWarn = await runCLI(['change', 'validate', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(sidecarWarn.exitCode, sidecarWarn.stdout + sidecarWarn.stderr).toBe(0);
    const sidecarWarnJson = JSON.parse(sidecarWarn.stdout);
    expect(sidecarWarnJson.incremental).toEqual({ model: 'skipped', graph: 'skipped' });
    expect(sidecarWarnJson.items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'WARNING',
          path: 'model.view.json',
          message: expect.stringContaining('model.view.json'),
        }),
      ])
    );

    const sidecarStrict = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(sidecarStrict.exitCode).toBe(1);
    expect(JSON.parse(sidecarStrict.stdout).items[0].valid).toBe(false);
    await fs.rm(sidecarPath);

    // 6. Task read commands: compact default batch show in input order, atomic failure on invalid selector, and named-field expansion.
    const batchCompact = await runCLI(
      ['task', 'show', 'id:beta', '1.1', '--change', changeId, '--json'],
      { cwd: workspaceDir, env: cliEnv() }
    );
    expect(batchCompact.exitCode, batchCompact.stdout + batchCompact.stderr).toBe(0);
    const batchCompactJson = JSON.parse(batchCompact.stdout);
    expect(batchCompactJson).not.toHaveProperty('task');
    expect(batchCompactJson.tasks.map((t: { id: string }) => t.id)).toEqual(['beta', 'alpha']);
    for (const item of batchCompactJson.tasks) {
      expect(item).not.toHaveProperty('orgId');
      expect(item).not.toHaveProperty('position');
      expect(item).not.toHaveProperty('properties');
      expect(item).not.toHaveProperty('files');
      expect(item).not.toHaveProperty('driver');
      expect(item).not.toHaveProperty('taskRole');
      expect(item).not.toHaveProperty('effort');
      expect(item).not.toHaveProperty('parent');
      expect(item).not.toHaveProperty('children');
      expect(item).not.toHaveProperty('dependencyTasks');
    }

    const batchFull = await runCLI(
      ['task', 'show', 'id:beta', 'id:alpha', '--change', changeId, '--identity-ids', '--hierarchy', '--dispatch', '--json'],
      { cwd: workspaceDir, env: cliEnv() }
    );
    expect(batchFull.exitCode, batchFull.stdout + batchFull.stderr).toBe(0);
    const batchFullJson = JSON.parse(batchFull.stdout);
    expect(batchFullJson.tasks[0]).toMatchObject({
      id: 'beta',
      driver: 'orca',
      taskRole: 'verifier',
      effort: 'M',
      parent: { id: 'parent-order' },
      dependencyTasks: [{ id: 'alpha' }],
    });
    expect(batchFullJson.tasks[1]).toMatchObject({
      id: 'alpha',
      files: ['src/alpha.ts'],
      parent: { id: 'parent-order' },
    });
    expect(batchFullJson.tasks[0]).not.toHaveProperty('properties');
    expect(batchFullJson.tasks[1]).not.toHaveProperty('properties');

    const batchMissing = await runCLI(
      ['task', 'show', 'id:alpha', 'id:does-not-exist', '--change', changeId, '--json'],
      { cwd: workspaceDir, env: cliEnv() }
    );
    expect(batchMissing.exitCode).toBe(1);
    expect(batchMissing.stdout + batchMissing.stderr).toContain('does-not-exist');
    expect(batchMissing.stdout).not.toContain('"Alpha Task"');

    // Trigger task tree/next (readonly) and task ready (cache refresh), confirming caches live strictly in OS cache dir with zero repo graph.json/task-graph.json.
    for (const args of [
      ['task', 'tree', '--change', changeId, '--json'],
      ['task', 'next', '--runnable', '--change', changeId, '--json'],
    ]) {
      const res = await runCLI(args, { cwd: workspaceDir, env: cliEnv() });
      expect(res.exitCode, res.stdout + res.stderr).toBe(0);
    }
    const readyCacheRes = await runCLI(['task', 'ready', '--change', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(readyCacheRes.exitCode).toBe(1);
    const removedGraph = await runCLI(['task', 'graph', '--change', changeId, '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(removedGraph.exitCode).toBe(1);

    const repoFiles = await listRelativeFiles(workspaceDir);
    expect(repoFiles.filter((f) => f.endsWith('task-graph.json') || f.endsWith('graph.json'))).toEqual([]);
    expect(repoFiles.filter((f) => f.endsWith('model.view.json'))).toEqual([]);

    const validationCacheFile = resolveValidationCachePath(changeDir, { env: cliEnv() });
    expect(validationCacheFile.startsWith(path.resolve(cacheDir))).toBe(true);
    await expect(fs.stat(validationCacheFile)).resolves.toBeDefined();

    const graphCacheRoot = resolveOrgTaskGraphCacheRoot({ env: cliEnv() });
    expect(graphCacheRoot.startsWith(path.resolve(cacheDir))).toBe(true);
    const graphCacheFiles = await listRelativeFiles(graphCacheRoot);
    expect(graphCacheFiles.length).toBeGreaterThan(0);

    // 7. Archive full fallback: even with a cached pass snapshot on disk, an invalid fsms/order-flow.mmd blocks archive.
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      buildTasksOrg({ verified: true }),
      'utf-8'
    );
    const passBeforeCorrupt = await runCLI(['change', 'validate', changeId, '--strict', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(passBeforeCorrupt.exitCode, passBeforeCorrupt.stdout + passBeforeCorrupt.stderr).toBe(0);

    const changeFsmPath = path.join(changeDir, 'fsms', 'order-flow.mmd');
    const savedValidModel = await fs.readFile(changeFsmPath, 'utf-8');
    await fs.writeFile(
      changeFsmPath,
      [
        '%% tspec-fsm: mode=full slug=order-flow lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Draft : start [unclosedGuard',
        '    Orphan --> [*] : orphan',
        '',
      ].join('\n'),
      'utf-8'
    );
    const blockedArchive = await runCLI(['archive', changeId, '-y', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(blockedArchive.exitCode).toBe(1);
    await expect(fs.stat(path.join(workspaceDir, 'tspec', 'fsms', 'order-flow.mmd'))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    // Restore valid fsms/order-flow.mmd and archive: FSM is promoted to tspec/fsms/order-flow.mmd.
    await fs.writeFile(changeFsmPath, savedValidModel, 'utf-8');
    const archiveV1 = await runCLI(['archive', changeId, '-y', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(archiveV1.exitCode, archiveV1.stdout + archiveV1.stderr).toBe(0);
    const archiveV1Json = JSON.parse(archiveV1.stdout);
    const expectedModelPath = path.join(
      FileSystemUtils.canonicalizeExistingPath(workspaceDir),
      'tspec',
      'fsms',
      'order-flow.mmd'
    );
    expect(archiveV1Json.archive.fsmsPromoted).toEqual([
      {
        slug: 'order-flow',
        path: expectedModelPath,
        updated: false,
      },
    ]);
    expect(await fs.readFile(expectedModelPath, 'utf-8')).toBe(MODEL_PERSISTENT_V1);

    // 8. Second full change updates the promoted FSM (updated: true); delta change merges and strips delta headers.
    const changeV2 = 'order-flow-v2';
    await createFiveFileChange(changeV2, { model: MODEL_PERSISTENT_V2, verified: true });
    const archiveV2 = await runCLI(['archive', changeV2, '-y', '--skip-specs', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(archiveV2.exitCode, archiveV2.stdout + archiveV2.stderr).toBe(0);
    expect(JSON.parse(archiveV2.stdout).archive.fsmsPromoted).toEqual([
      {
        slug: 'order-flow',
        path: expectedModelPath,
        updated: true,
      },
    ]);
    expect(await fs.readFile(expectedModelPath, 'utf-8')).toBe(MODEL_PERSISTENT_V2);

    const changeDelta = 'order-flow-delta-v3';
    await createFiveFileChange(changeDelta, { model: MODEL_DELTA_V3, verified: true, includeDesign: false });
    const archiveDelta = await runCLI(['archive', changeDelta, '-y', '--skip-specs', '--json'], {
      cwd: workspaceDir,
      env: cliEnv(),
    });
    expect(archiveDelta.exitCode, archiveDelta.stdout + archiveDelta.stderr).toBe(0);
    expect(JSON.parse(archiveDelta.stdout).archive.fsmsPromoted).toEqual([
      {
        slug: 'order-flow',
        path: expectedModelPath,
        updated: true,
      },
    ]);
    const mergedGlobal = await fs.readFile(expectedModelPath, 'utf-8');
    expect(mergedGlobal).toContain('%% tspec-fsm: mode=full slug=order-flow lifecycle=terminating');
    expect(mergedGlobal).toContain('Draft --> Cancelled : cancel [notSubmitted] / release');
    expect(mergedGlobal).not.toMatch(/^%%\s*(ADDED|MODIFIED|REMOVED)\s*$/m);
  }, 120_000);
});
