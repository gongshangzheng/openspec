import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { promises as fs, realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  applyOrgTaskMutation,
  type OrgTaskMutation,
} from '../../src/core/org-task-editor.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import {
  computeOrgTaskSourceSha256,
  loadOrgTaskGraph,
  resolveOrgTaskGraphPaths,
  validatePersistedOrgTaskGraph,
  type PersistedOrgTaskGraph,
} from '../../src/core/org-task-graph-store.js';
import { runCLI } from '../helpers/run-cli.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '..', '..');
const distEditorUrl = pathToFileURL(path.join(repoRoot, 'dist', 'core', 'org-task-editor.js')).href;

interface FailureCase {
  label: string;
  targetTaskId: string;
  initialLeafState: 'TODO' | 'DOING' | 'DONE';
  withInitialPass: boolean;
  mutation: OrgTaskMutation;
  assertCommittedGraph: (graph: PersistedOrgTaskGraph, committedText: string) => void;
  assertCommittedSource: (committedText: string) => void;
}

function buildPassEvidenceLines(criteriaText: string, recordedAt = '2026-12-03T00:00:00.000Z'): string[] {
  const criteriaSha = computeCriteriaSha256(criteriaText);
  return [
    '*** Evidences',
    `**** [PASS] ${recordedAt} Initial verified pass`,
    ':PROPERTIES:',
    ':ID: 00000000-0000-4000-8000-000000000001',
    ':SLUG: initial-verified-pass',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${criteriaSha}`,
    `:RECORDED_AT: ${recordedAt}`,
    ':END:',
    'Initial pass verified.',
  ];
}

function buildScenarioTasks(options: {
  initialLeafState: 'TODO' | 'DOING' | 'DONE';
  withInitialPass: boolean;
}): string {
  const criteriaText = '- Deliver primary leaf behavior cleanly';
  return [
    '#+TITLE: Two-File Commit Recovery Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
    '* TODO Parent Scope',
    ':PROPERTIES:',
    ':ID: p1',
    ':END:',
    `** ${options.initialLeafState} Primary Leaf`,
    ':PROPERTIES:',
    ':ID: a1',
    ':END:',
    '*** Criteria',
    criteriaText,
    ...(options.withInitialPass ? buildPassEvidenceLines(criteriaText) : []),
    '* TODO Downstream Dependent',
    ':PROPERTIES:',
    ':ID: b1',
    ':DEPENDS_ON: p1',
    ':END:',
    '*** Criteria',
    '- Runs after p1 delivery',
    '',
  ].join('\n');
}

function runCrashSubprocess(options: {
  sourcePath: string;
  changeDir: string;
  cacheDir: string;
  mutation: OrgTaskMutation;
  hookPhase: 'publishSource' | 'publishGraph';
  exitCode: number;
}): Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }> {
  const script = `
import { applyOrgTaskMutation } from ${JSON.stringify(distEditorUrl)};
const mutation = JSON.parse(process.env.CRASH_MUTATION);
const sourcePath = process.env.CRASH_SOURCE_PATH;
const changeDir = process.env.CRASH_CHANGE_DIR;
const hookPhase = process.env.CRASH_HOOK_PHASE;
const crashExitCode = Number(process.env.CRASH_EXIT_CODE);
await applyOrgTaskMutation(sourcePath, mutation, {
  changeDir,
  commitHooks: {
    [hookPhase]: async () => {
      process.exit(crashExitCode);
    },
  },
});
`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: repoRoot,
      env: {
        ...process.env,
        NODE_NO_WARNINGS: '1',
        TSPEC_CACHE_DIR: options.cacheDir,
        CRASH_MUTATION: JSON.stringify(options.mutation),
        CRASH_SOURCE_PATH: options.sourcePath,
        CRASH_CHANGE_DIR: options.changeDir,
        CRASH_HOOK_PHASE: options.hookPhase,
        CRASH_EXIT_CODE: String(options.exitCode),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (exitCode, signal) => resolve({ exitCode, signal, stdout, stderr }));
  });
}

describe('org-task two-file commit failure matrix and crash recovery', () => {

  it('starts every ready leaf in one commit and reports repair_needed without replay when the graph publish fails', async () => {
    const changeDir = path.join(rootDir, 'tspec', 'changes', 'batch-recovery');
    await fs.mkdir(changeDir, { recursive: true });
    const sourcePath = path.join(changeDir, 'tasks.org');
    const content = [
      '#+TITLE: Batch Recovery',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Scope',
      ':PROPERTIES:',
      ':ID: scope',
      ':END:',
      '** TODO First leaf',
      ':PROPERTIES:',
      ':ID: leaf-1',
      ':END:',
      '*** Criteria',
      '- First done',
      '** TODO Second leaf',
      ':PROPERTIES:',
      ':ID: leaf-2',
      ':END:',
      '*** Criteria',
      '- Second done',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, content, 'utf8');

    const failure = await applyOrgTaskMutation(
      sourcePath,
      { type: 'start-runnable' },
      {
        changeDir,
        commitHooks: {
          publishGraph: async () => {
            throw new Error('injected publishGraph failure');
          },
        },
      }
    );
    expect(failure.applied).toBe(true);
    expect(failure.graph).toMatchObject({ status: 'repair_needed', persisted: false });

    const committed = await fs.readFile(sourcePath, 'utf8');
    expect(committed).toMatch(/\*\* DOING First leaf/);
    expect(committed).toMatch(/\*\* DOING Second leaf/);
    expect(committed).toMatch(/\* DOING Scope/);

    const rebuilt = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    expect(rebuilt.missing).toBe(false);
    if (rebuilt.missing) throw new Error('unreachable');
    expect(rebuilt.source).toBe('rebuilt');
    expect(
      rebuilt.graph.nodes
        .filter((node) => node.role === 'leaf' && node.state === 'DOING')
        .map((node) => node.taskId)
        .sort()
    ).toEqual(['leaf-1', 'leaf-2']);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(committed);

    const noop = await applyOrgTaskMutation(sourcePath, { type: 'start-runnable' }, { changeDir });
    expect(noop.applied).toBe(false);
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(committed);
    expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);
  });

  let rootDir: string;
  let cacheDir: string;
  let changeDir: string;
  let sourcePath: string;
  let previousCacheDir: string | undefined;

  const expectedGraphPath = (sha: string) =>
    resolveOrgTaskGraphPaths(changeDir, sourcePath, { sourceSha256: sha }).graphPath;

  beforeEach(async () => {
    rootDir = realpathSync.native(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-commit-recovery-')));
    cacheDir = path.join(rootDir, '.os-cache');
    previousCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheDir;
    changeDir = path.join(rootDir, 'tspec', 'changes', 'recovery-case');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'id: 00000000-0000-4000-8000-000000000101',
        'slug: recovery-case',
        'state: active',
        'schema: spec-driven-org',
        'created: 2026-12-03',
        '',
      ].join('\n'),
      'utf-8'
    );
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    if (previousCacheDir === undefined) {
      delete process.env.TSPEC_CACHE_DIR;
    } else {
      process.env.TSPEC_CACHE_DIR = previousCacheDir;
    }
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const failureCases: FailureCase[] = [
    {
      label: 'evidence',
      targetTaskId: 'a1',
      initialLeafState: 'DOING',
      withInitialPass: false,
      mutation: {
        type: 'evidence',
        taskId: 'id:a1',
        result: 'pass',
        summary: 'Unique pass evidence',
        body: 'Evidence body recorded once',
        recordedAt: '2026-12-03T06:00:00.000Z',
      },
      assertCommittedSource: (text) => {
        expect(text).toContain('** DOING Primary Leaf\n');
        expect(text.match(/\*\*\*\* \[PASS\]/g)).toHaveLength(1);
        expect(text.match(/Evidence body recorded once/g)).toHaveLength(1);
      },
      assertCommittedGraph: (graph) => {
        expect(graph.nodes.find((n) => n.taskId === 'a1')).toMatchObject({
          state: 'DOING',
          delivery: {
            evidence: {
              status: 'verified_pass',
              validPass: true,
              recordCount: 1,
              latestResult: 'pass',
            },
          },
        });
      },
    },
    {
      label: 'reopen --continue',
      targetTaskId: 'a1',
      initialLeafState: 'DONE',
      withInitialPass: true,
      mutation: {
        type: 'reopen',
        taskId: 'id:a1',
        continue: true,
        reason: 'Reopen rework reason',
        recordedAt: '2026-12-03T06:10:00.000Z',
      },
      assertCommittedSource: (text) => {
        expect(text).toContain('** DOING Primary Leaf\n');
        expect(text.match(/\*\*\*\* \[REOPENED\]/g)).toHaveLength(1);
        expect(text.match(/Reopen rework reason/g)).toHaveLength(2);
      },
      assertCommittedGraph: (graph) => {
        expect(graph.nodes.find((n) => n.taskId === 'a1')).toMatchObject({
          state: 'DOING',
          delivery: {
            delivered: false,
            evidence: {
              status: 'latest_not_pass',
              validPass: false,
              recordCount: 2,
              latestResult: 'reopened',
            },
          },
        });
        expect(graph.nodes.find((n) => n.taskId === 'p1')?.delivery.delivered).toBe(false);
        expect(graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(false);
      },
    },
    {
      label: 'start',
      targetTaskId: 'a1',
      initialLeafState: 'TODO',
      withInitialPass: false,
      mutation: {
        type: 'start',
        taskId: 'id:a1',
      },
      assertCommittedSource: (text) => {
        expect(text).toContain('** DOING Primary Leaf\n');
      },
      assertCommittedGraph: (graph) => {
        expect(graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');
      },
    },
    {
      label: 'start-next',
      targetTaskId: 'a1',
      initialLeafState: 'TODO',
      withInitialPass: false,
      mutation: {
        type: 'start-next',
      },
      assertCommittedSource: (text) => {
        expect(text).toContain('** DOING Primary Leaf\n');
      },
      assertCommittedGraph: (graph) => {
        expect(graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');
      },
    },
    {
      label: 'edit',
      targetTaskId: 'a1',
      initialLeafState: 'TODO',
      withInitialPass: false,
      mutation: {
        type: 'edit',
        taskId: 'id:a1',
        title: 'Primary Leaf Renamed',
        criteria: 'Updated acceptance criterion',
      },
      assertCommittedSource: (text) => {
        expect(text).toContain('** TODO Primary Leaf Renamed\n');
        expect(text).toContain('Updated acceptance criterion');
      },
      assertCommittedGraph: (graph) => {
        const expectedSha = computeCriteriaSha256('Updated acceptance criterion');
        expect(graph.nodes.find((n) => n.taskId === 'a1')?.delivery.evidence?.criteriaSha256).toBe(
          expectedSha
        );
      },
    },
  ];

  const cleanEntries = ['.tspec.yaml', 'tasks.org'];

  describe.each(failureCases)('commit failure matrix ($label)', (testCase) => {
    it('aborts cleanly on stageSource and publishSource while preserving tasks.org and OS cache without writing repo graph files', async () => {
      await fs.writeFile(
        sourcePath,
        buildScenarioTasks({
          initialLeafState: testCase.initialLeafState,
          withInitialPass: testCase.withInitialPass,
        }),
        'utf-8'
      );
      const seeded = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
      expect(seeded.persisted).toBe(true);

      const initialSourceBytes = await fs.readFile(sourcePath);
      const initialSha = computeOrgTaskSourceSha256(initialSourceBytes);
      const initialGraphPath = expectedGraphPath(initialSha);
      const initialGraphBytes = await fs.readFile(initialGraphPath);

      // 1. stageSource failure: subsequent phases must never run.
      let stageGraphCalled = false;
      let publishSourceCalled = false;
      let publishGraphCalled = false;
      await expect(
        applyOrgTaskMutation(sourcePath, testCase.mutation, {
          changeDir,
          commitHooks: {
            stageSource: async () => {
              throw new Error('injected stageSource failure');
            },
            stageGraph: async () => {
              stageGraphCalled = true;
              throw new Error('unexpected stageGraph');
            },
            publishSource: async () => {
              publishSourceCalled = true;
            },
            publishGraph: async () => {
              publishGraphCalled = true;
            },
          },
        })
      ).rejects.toThrow('injected stageSource failure');
      expect(stageGraphCalled).toBe(false);
      expect(publishSourceCalled).toBe(false);
      expect(publishGraphCalled).toBe(false);
      expect(Buffer.compare(await fs.readFile(sourcePath), initialSourceBytes)).toBe(0);
      expect(Buffer.compare(await fs.readFile(initialGraphPath), initialGraphBytes)).toBe(0);
      expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

      // 2. publishSource failure: source temp exists during hook, then is swept cleanly; graph hooks never run.
      let stageGraphAfterPublishSourceFailure = false;
      await expect(
        applyOrgTaskMutation(sourcePath, testCase.mutation, {
          changeDir,
          commitHooks: {
            publishSource: async () => {
              const entries = await fs.readdir(changeDir);
              expect(entries.some((e) => /^\.tasks\.org\..+\.tmp$/.test(e))).toBe(true);
              throw new Error('injected publishSource failure');
            },
            stageGraph: async () => {
              stageGraphAfterPublishSourceFailure = true;
              throw new Error('unexpected stageGraph');
            },
          },
        })
      ).rejects.toThrow('injected publishSource failure');
      expect(stageGraphAfterPublishSourceFailure).toBe(false);
      expect(Buffer.compare(await fs.readFile(sourcePath), initialSourceBytes)).toBe(0);
      expect(Buffer.compare(await fs.readFile(initialGraphPath), initialGraphBytes)).toBe(0);
      expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

      // Readonly query still safely hits unchanged valid OS cache.
      const cacheHit = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
      expect(cacheHit).toMatchObject({
        missing: false,
        source: 'cache',
        sourceSha256: initialSha,
        persisted: true,
      });
    });

    it.each([
      { withExistingGraph: true },
      { withExistingGraph: false },
    ])(
      'commits tasks.org and reports repair_needed on publishGraph failure (existingCache=$withExistingGraph) without repo graph files or replay',
      async ({ withExistingGraph }) => {
        await fs.writeFile(
          sourcePath,
          buildScenarioTasks({
            initialLeafState: testCase.initialLeafState,
            withInitialPass: testCase.withInitialPass,
          }),
          'utf-8'
        );
        const initialSha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
        const initialGraphPath = expectedGraphPath(initialSha);
        let preGraphBytes: Buffer | undefined;
        if (withExistingGraph) {
          await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
          preGraphBytes = await fs.readFile(initialGraphPath);
        } else {
          await expect(fs.stat(initialGraphPath)).rejects.toMatchObject({ code: 'ENOENT' });
        }

        const res = await applyOrgTaskMutation(sourcePath, testCase.mutation, {
          changeDir,
          commitHooks: {
            publishGraph: async () => {
              throw new Error('injected publishGraph failure');
            },
          },
        });
        expect(res.applied).toBe(true);
        expect(res.changed).toBe(true);

        const committedBytes = await fs.readFile(sourcePath);
        const committedText = committedBytes.toString('utf-8');
        const committedSha = computeOrgTaskSourceSha256(committedBytes);
        const committedGraphPath = expectedGraphPath(committedSha);
        testCase.assertCommittedSource(committedText);

        expect(res.graph).toEqual({
          path: committedGraphPath,
          sourcePath: 'tasks.org',
          sourceSha256: committedSha,
          status: 'repair_needed',
          persisted: false,
        });

        // Old OS cache entry stayed intact (or absent), committed OS cache entry is absent, and changeDir is clean.
        if (withExistingGraph && preGraphBytes) {
          expect(Buffer.compare(await fs.readFile(initialGraphPath), preGraphBytes)).toBe(0);
        }
        await expect(fs.stat(committedGraphPath)).rejects.toMatchObject({ code: 'ENOENT' });
        expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

        // Next readonly query misses the new content-addressed cache and returns fresh committed view.
        const readonlyView = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
        expect(readonlyView).toMatchObject({
          missing: false,
          source: 'rebuilt',
          invalidationReason: 'missing',
          sourceSha256: committedSha,
          persisted: false,
        });
        if (!readonlyView.missing) {
          testCase.assertCommittedGraph(readonlyView.graph, committedText);
        }

        // Next refresh builds matching OS cache without replaying the mutation.
        const refreshed = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
        expect(refreshed).toMatchObject({
          missing: false,
          source: 'rebuilt',
          invalidationReason: 'missing',
          sourceSha256: committedSha,
          persisted: true,
        });
        if (!refreshed.missing) {
          testCase.assertCommittedGraph(refreshed.graph, committedText);
        }
        expect(Buffer.compare(await fs.readFile(sourcePath), committedBytes)).toBe(0);
        expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

        const cacheAfter = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
        expect(cacheAfter).toMatchObject({
          missing: false,
          source: 'cache',
          sourceSha256: committedSha,
          persisted: true,
        });
      }
    );
  });

  it('prevents concurrent readers from reusing a stale graph during the publishSource -> publishGraph window', async () => {
    await fs.writeFile(
      sourcePath,
      buildScenarioTasks({ initialLeafState: 'DOING', withInitialPass: false }),
      'utf-8'
    );
    await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });

    let signalPublishGraphEntered!: () => void;
    const publishGraphEntered = new Promise<void>((resolve) => {
      signalPublishGraphEntered = resolve;
    });
    let releasePublishGraph!: () => void;
    const publishGraphGate = new Promise<void>((resolve) => {
      releasePublishGraph = resolve;
    });

    const writerPromise = applyOrgTaskMutation(
      sourcePath,
      {
        type: 'evidence',
        taskId: 'id:a1',
        result: 'pass',
        summary: 'Concurrent window pass',
        body: 'Verified during lock window',
        recordedAt: '2026-12-03T07:00:00.000Z',
      },
      {
        changeDir,
        commitHooks: {
          publishGraph: async (staged) => {
            signalPublishGraphEntered();
            await publishGraphGate;
            await staged.publish();
          },
        },
      }
    );

    await publishGraphEntered;

    // 1. Readonly reader rebuilds from committed source immediately and never reuses stale cache.
    const readonlyDuringWindow = await loadOrgTaskGraph({
      changeDir,
      sourcePath,
      mode: 'readonly',
    });
    expect(readonlyDuringWindow).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: false,
    });
    if (!readonlyDuringWindow.missing) {
      expect(
        readonlyDuringWindow.graph.nodes.find((n) => n.taskId === 'a1')?.delivery.evidence
      ).toMatchObject({
        status: 'verified_pass',
        validPass: true,
        recordCount: 1,
      });
    }

    // 2. Refresh reader computes and caches the committed source immediately without blocking on .tasks.org.lock.
    const concurrentRefresh = await loadOrgTaskGraph({
      changeDir,
      sourcePath,
      mode: 'refresh',
    });
    expect(concurrentRefresh).toMatchObject({
      missing: false,
      persisted: true,
    });
    if (!concurrentRefresh.missing) {
      expect(concurrentRefresh.persistenceWarning).toBeUndefined();
    }

    releasePublishGraph();
    const writerRes = await writerPromise;
    expect(writerRes.graph?.status).toBe('refreshed');
    expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);
  });

  it.each<{
    label: string;
    initialLeafState: 'DOING' | 'DONE' | 'TODO';
    withInitialPass: boolean;
    mutation: OrgTaskMutation;
    assertSourceOnce: (text: string) => void;
    assertCliReadyAndNext: (nextJson: Record<string, unknown>, readyJson: Record<string, unknown>, graph: PersistedOrgTaskGraph) => void;
  }>([
    {
      label: 'evidence',
      initialLeafState: 'DOING',
      withInitialPass: false,
      mutation: {
        type: 'evidence',
        taskId: 'id:a1',
        result: 'pass',
        summary: 'Subprocess pass evidence',
        body: 'Subprocess verified body',
        recordedAt: '2026-12-03T08:00:00.000Z',
      },
      assertSourceOnce: (text) => {
        expect(text.match(/\*\*\*\* \[PASS\]/g)).toHaveLength(1);
        expect(text.match(/Subprocess verified body/g)).toHaveLength(1);
      },
      assertCliReadyAndNext: (nextJson, readyJson, graph) => {
        expect(nextJson.groups).toEqual([{ change: 'recovery-case', tasks: [] }]);
        expect(readyJson.ready).toBe(false);
        expect(graph.nodes.find((n) => n.taskId === 'a1')?.delivery.evidence).toMatchObject({
          status: 'verified_pass',
          validPass: true,
          recordCount: 1,
        });
      },
    },
    {
      label: 'reopen --continue',
      initialLeafState: 'DONE',
      withInitialPass: true,
      mutation: {
        type: 'reopen',
        taskId: 'id:a1',
        continue: true,
        reason: 'Subprocess atomic reopen reason',
        recordedAt: '2026-12-03T08:10:00.000Z',
      },
      assertSourceOnce: (text) => {
        expect(text).toContain('** DOING Primary Leaf\n');
        expect(text.match(/\*\*\*\* \[REOPENED\]/g)).toHaveLength(1);
        expect(text.match(/Subprocess atomic reopen reason/g)).toHaveLength(2);
      },
      assertCliReadyAndNext: (nextJson, readyJson, graph) => {
        expect(nextJson.groups).toEqual([{ change: 'recovery-case', tasks: [] }]);
        expect(readyJson.ready).toBe(false);
        expect(graph.nodes.find((n) => n.taskId === 'a1')).toMatchObject({
          state: 'DOING',
          delivery: {
            evidence: {
              status: 'latest_not_pass',
              validPass: false,
              recordCount: 2,
              latestResult: 'reopened',
            },
          },
        });
        expect(graph.nodes.find((n) => n.taskId === 'b1')?.entry.ready).toBe(false);
      },
    },
    {
      label: 'start',
      initialLeafState: 'TODO',
      withInitialPass: false,
      mutation: {
        type: 'start',
        taskId: 'id:a1',
      },
      assertSourceOnce: (text) => {
        expect(text).toContain('** DOING Primary Leaf\n');
      },
      assertCliReadyAndNext: (nextJson, readyJson, graph) => {
        expect(nextJson.groups).toEqual([{ change: 'recovery-case', tasks: [] }]);
        expect(readyJson.ready).toBe(false);
        expect(graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');
      },
    },
  ])(
    'recovers cleanly when a real subprocess crashes in publishGraph after committing tasks.org ($label)',
    async (crashCase) => {
      await fs.writeFile(
        sourcePath,
        buildScenarioTasks({
          initialLeafState: crashCase.initialLeafState,
          withInitialPass: crashCase.withInitialPass,
        }),
        'utf-8'
      );
      await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });

      const crash = await runCrashSubprocess({
        sourcePath,
        changeDir,
        cacheDir,
        mutation: crashCase.mutation,
        hookPhase: 'publishGraph',
        exitCode: 42,
      });
      expect(crash.exitCode, crash.stderr + crash.stdout).toBe(42);

      const committedBytes = await fs.readFile(sourcePath);
      const committedSha = computeOrgTaskSourceSha256(committedBytes);
      const committedPaths = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
        sourceSha256: committedSha,
      });
      crashCase.assertSourceOnce(committedBytes.toString('utf-8'));

      // Change dir never gets task-graph.json or cache temp files; only dead lock remains until cleared.
      const postCrashEntries = await fs.readdir(changeDir);
      expect(postCrashEntries.sort()).toEqual(['.tasks.org.lock', '.tspec.yaml', 'tasks.org']);
      const postCrashCacheEntries = await fs.readdir(committedPaths.cacheDir);
      expect(
        postCrashCacheEntries.some((e) => new RegExp(`^\\.${committedSha}\\.json\\..+\\.tmp$`).test(e))
      ).toBe(true);

      // Even before clearing the dead process's lock, readonly never serves stale cache.
      const preUnlockReadonly = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
      expect(preUnlockReadonly).toMatchObject({
        missing: false,
        source: 'rebuilt',
        invalidationReason: 'missing',
        sourceSha256: committedSha,
        persisted: false,
      });

      // Clear orphaned lock from the crashed PID, then query through the real CLI.
      await fs.rm(path.join(changeDir, '.tasks.org.lock'));
      const nextRes = await runCLI(['task', 'next', '--change', 'recovery-case', '--json'], {
        cwd: rootDir,
        env: { TSPEC_CACHE_DIR: cacheDir },
      });
      expect(nextRes.exitCode, nextRes.stderr + nextRes.stdout).toBe(0);

      // `task next` queries with mode: readonly, so it never writes the OS cache, replays the committed source change, or writes repo graph files.
      expect(Buffer.compare(await fs.readFile(sourcePath), committedBytes)).toBe(0);
      crashCase.assertSourceOnce(await fs.readFile(sourcePath, 'utf-8'));
      expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);
      await expect(fs.access(committedPaths.graphPath)).rejects.toMatchObject({ code: 'ENOENT' });

      const rebuilt = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
      expect(rebuilt.missing).toBe(false);
      if (rebuilt.missing) throw new Error('expected rebuilt graph');
      expect(rebuilt.source).toBe('rebuilt');
      expect(rebuilt.persisted).toBe(false);

      const readyRes = await runCLI(['task', 'ready', '--change', 'recovery-case', '--json'], {
        cwd: rootDir,
        env: { TSPEC_CACHE_DIR: cacheDir },
      });
      expect(readyRes.exitCode).toBe(1);
      crashCase.assertCliReadyAndNext(
        JSON.parse(nextRes.stdout),
        JSON.parse(readyRes.stdout),
        rebuilt.graph
      );
    },
    30_000
  );

  it('recovers cleanly when a real subprocess crashes in publishSource before renaming tasks.org', async () => {
    await fs.writeFile(
      sourcePath,
      buildScenarioTasks({ initialLeafState: 'TODO', withInitialPass: false }),
      'utf-8'
    );
    await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    const preCrashSource = await fs.readFile(sourcePath);
    const preCrashSha = computeOrgTaskSourceSha256(preCrashSource);
    const preCrashGraphPath = expectedGraphPath(preCrashSha);
    const preCrashGraph = await fs.readFile(preCrashGraphPath);

    const crash = await runCrashSubprocess({
      sourcePath,
      changeDir,
      cacheDir,
      mutation: { type: 'start', taskId: 'id:a1' },
      hookPhase: 'publishSource',
      exitCode: 42,
    });
    expect(crash.exitCode, crash.stderr + crash.stdout).toBe(42);

    // Source and OS cache were untouched, and staged source .tmp + lock remain in changeDir without any graph files.
    expect(Buffer.compare(await fs.readFile(sourcePath), preCrashSource)).toBe(0);
    expect(Buffer.compare(await fs.readFile(preCrashGraphPath), preCrashGraph)).toBe(0);
    const postCrashEntries = await fs.readdir(changeDir);
    expect(postCrashEntries.some((e) => /^\.tasks\.org\..+\.tmp$/.test(e))).toBe(true);
    expect(postCrashEntries.some((e) => e.includes('task-graph.json'))).toBe(false);
    expect(postCrashEntries).toContain('.tasks.org.lock');

    const cacheAfterCrash = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    expect(cacheAfterCrash).toMatchObject({
      missing: false,
      source: 'cache',
      persisted: true,
    });

    // Clear orphaned lock, run the commit cleanly, and verify orphaned source .tmp file is swept.
    await fs.rm(path.join(changeDir, '.tasks.org.lock'));
    const commitRes = await applyOrgTaskMutation(
      sourcePath,
      { type: 'start', taskId: 'id:a1' },
      { changeDir }
    );
    expect(commitRes.applied).toBe(true);
    expect(commitRes.graph?.status).toBe('refreshed');
    expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

    const committedSha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
    const validated = validatePersistedOrgTaskGraph(
      await fs.readFile(expectedGraphPath(committedSha), 'utf-8'),
      {
        sourcePath: 'tasks.org',
        sourceSha256: committedSha,
      }
    );
    expect(validated.valid).toBe(true);
    if (!validated.valid) throw new Error(validated.message);
    expect(validated.graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');
  }, 30_000);
});
