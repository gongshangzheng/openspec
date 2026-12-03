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
  ORG_TASK_GRAPH_FILENAME,
  computeOrgTaskSourceSha256,
  loadOrgTaskGraph,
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
    '*** Evidence',
    `**** [PASS] ${recordedAt} Initial verified pass`,
    ':PROPERTIES:',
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
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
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
    '*** Acceptance Criteria',
    criteriaText,
    ...(options.withInitialPass ? buildPassEvidenceLines(criteriaText) : []),
    '* TODO Downstream Dependent',
    ':PROPERTIES:',
    ':ID: b1',
    ':DEPENDS_ON: p1',
    ':END:',
    '*** Acceptance Criteria',
    '- Runs after p1 delivery',
    '',
  ].join('\n');
}

function runCrashSubprocess(options: {
  sourcePath: string;
  changeDir: string;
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
    const changeDir = path.join(rootDir, 'openspec', 'changes', 'batch-recovery');
    await fs.mkdir(changeDir, { recursive: true });
    const sourcePath = path.join(changeDir, 'tasks.org');
    const content = [
      '#+TITLE: Batch Recovery',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Scope',
      ':PROPERTIES:',
      ':ID: scope',
      ':END:',
      '** TODO First leaf',
      ':PROPERTIES:',
      ':ID: leaf-1',
      ':END:',
      '*** Acceptance Criteria',
      '- First done',
      '** TODO Second leaf',
      ':PROPERTIES:',
      ':ID: leaf-2',
      ':END:',
      '*** Acceptance Criteria',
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
  });

  let rootDir: string;
  let changeDir: string;
  let sourcePath: string;
  let graphPath: string;

  beforeEach(async () => {
    rootDir = realpathSync.native(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-commit-recovery-')));
    changeDir = path.join(rootDir, 'openspec', 'changes', 'recovery-case');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    sourcePath = path.join(changeDir, 'tasks.org');
    graphPath = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);
  });

  afterEach(async () => {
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

  const cleanEntries = ['.openspec.yaml', ORG_TASK_GRAPH_FILENAME, 'tasks.org'];

  describe.each(failureCases)('4-point commit failure matrix ($label)', (testCase) => {
    it('aborts cleanly on stageSource, stageGraph, and publishSource while preserving old formal files and cleaning temp files', async () => {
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
      const initialGraphBytes = await fs.readFile(graphPath);
      const initialSha = computeOrgTaskSourceSha256(initialSourceBytes);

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
      expect(Buffer.compare(await fs.readFile(graphPath), initialGraphBytes)).toBe(0);
      expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

      // 2. stageGraph failure: source temp file exists during hook, then is swept cleanly.
      await expect(
        applyOrgTaskMutation(sourcePath, testCase.mutation, {
          changeDir,
          commitHooks: {
            stageGraph: async () => {
              const entries = await fs.readdir(changeDir);
              expect(entries.some((e) => /^\.tasks\.org\..+\.tmp$/.test(e))).toBe(true);
              throw new Error('injected stageGraph failure');
            },
          },
        })
      ).rejects.toThrow('injected stageGraph failure');
      expect(Buffer.compare(await fs.readFile(sourcePath), initialSourceBytes)).toBe(0);
      expect(Buffer.compare(await fs.readFile(graphPath), initialGraphBytes)).toBe(0);
      expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

      // 3. publishSource failure: both temp files exist during hook, then both are swept cleanly.
      await expect(
        applyOrgTaskMutation(sourcePath, testCase.mutation, {
          changeDir,
          commitHooks: {
            publishSource: async () => {
              const entries = await fs.readdir(changeDir);
              expect(entries.some((e) => /^\.tasks\.org\..+\.tmp$/.test(e))).toBe(true);
              expect(entries.some((e) => /^\.task-graph\.json\..+\.tmp$/.test(e))).toBe(true);
              throw new Error('injected publishSource failure');
            },
          },
        })
      ).rejects.toThrow('injected publishSource failure');
      expect(Buffer.compare(await fs.readFile(sourcePath), initialSourceBytes)).toBe(0);
      expect(Buffer.compare(await fs.readFile(graphPath), initialGraphBytes)).toBe(0);
      expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

      // Readonly query still safely hits unchanged valid graph.
      const cacheHit = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
      expect(cacheHit).toMatchObject({
        missing: false,
        source: 'cache',
        sourceSha256: initialSha,
        persisted: true,
      });
    });

    it.each([
      { withExistingGraph: true, expectedInvalidReason: 'source_hash_mismatch' as const },
      { withExistingGraph: false, expectedInvalidReason: 'missing' as const },
    ])(
      'reports repair_needed on publishGraph failure (existingGraph=$withExistingGraph), never reuses stale graph, and rebuilds without replaying',
      async ({ withExistingGraph, expectedInvalidReason }) => {
        await fs.writeFile(
          sourcePath,
          buildScenarioTasks({
            initialLeafState: testCase.initialLeafState,
            withInitialPass: testCase.withInitialPass,
          }),
          'utf-8'
        );
        let preGraphBytes: Buffer | undefined;
        if (withExistingGraph) {
          await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
          preGraphBytes = await fs.readFile(graphPath);
        } else {
          await expect(fs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });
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
        testCase.assertCommittedSource(committedText);

        expect(res.graph).toEqual({
          path: graphPath,
          sourcePath: 'tasks.org',
          sourceSha256: committedSha,
          status: 'repair_needed',
          persisted: false,
          warning: {
            code: 'graph_repair_needed',
            message: expect.stringContaining('Do not replay this task mutation'),
          },
        });

        // Graph file remained stale (or absent) and zero .tmp/.lock files remain.
        if (withExistingGraph && preGraphBytes) {
          expect(Buffer.compare(await fs.readFile(graphPath), preGraphBytes)).toBe(0);
          expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);
        } else {
          await expect(fs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });
          expect((await fs.readdir(changeDir)).sort()).toEqual(['.openspec.yaml', 'tasks.org']);
        }

        // Next readonly query must reject mismatched/missing graph and return fresh committed view.
        const readonlyView = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
        expect(readonlyView).toMatchObject({
          missing: false,
          source: 'rebuilt',
          invalidationReason: expectedInvalidReason,
          sourceSha256: committedSha,
          persisted: false,
        });
        if (!readonlyView.missing) {
          testCase.assertCommittedGraph(readonlyView.graph, committedText);
        }

        // Next refresh rebuilds matching task-graph.json without replaying the mutation.
        const refreshed = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
        expect(refreshed).toMatchObject({
          missing: false,
          source: 'rebuilt',
          invalidationReason: expectedInvalidReason,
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

    // 1. Readonly reader rebuilds from committed source immediately and never reuses stale graph.
    const readonlyDuringWindow = await loadOrgTaskGraph({
      changeDir,
      sourcePath,
      mode: 'readonly',
    });
    expect(readonlyDuringWindow).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'source_hash_mismatch',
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

    // 2. Refresh reader with short lock timeout degrades cleanly to current rebuilt source without stale data.
    const busyRefresh = await loadOrgTaskGraph({
      changeDir,
      sourcePath,
      mode: 'refresh',
      lockTimeoutMs: 120,
    });
    expect(busyRefresh).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'source_hash_mismatch',
      persisted: false,
      persistenceWarning: { code: 'graph_not_persisted' },
    });

    // 3. Waiting refresh reader acquires lock once writer finishes and observes published graph.
    const waitingRefreshPromise = loadOrgTaskGraph({
      changeDir,
      sourcePath,
      mode: 'refresh',
      lockTimeoutMs: 3000,
    });

    releasePublishGraph();
    const [writerRes, waitingRefresh] = await Promise.all([writerPromise, waitingRefreshPromise]);
    expect(writerRes.graph?.status).toBe('refreshed');
    expect(waitingRefresh).toMatchObject({
      missing: false,
      sourceSha256: writerRes.graph?.sourceSha256,
      persisted: true,
    });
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
        expect(nextJson.next).toMatchObject({ state: 'ready', orgId: 'a1', taskState: 'DOING' });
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
        expect(nextJson.next).toMatchObject({ state: 'ready', orgId: 'a1', taskState: 'DOING' });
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
        expect(nextJson.next).toMatchObject({ state: 'ready', orgId: 'a1', taskState: 'DOING' });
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
      const oldGraphBytes = await fs.readFile(graphPath);

      const crash = await runCrashSubprocess({
        sourcePath,
        changeDir,
        mutation: crashCase.mutation,
        hookPhase: 'publishGraph',
        exitCode: 42,
      });
      expect(crash.exitCode, crash.stderr + crash.stdout).toBe(42);

      const committedBytes = await fs.readFile(sourcePath);
      const committedSha = computeOrgTaskSourceSha256(committedBytes);
      crashCase.assertSourceOnce(committedBytes.toString('utf-8'));

      // Old graph was not replaced and orphan temp + dead lock remain immediately after abrupt exit.
      expect(Buffer.compare(await fs.readFile(graphPath), oldGraphBytes)).toBe(0);
      const postCrashEntries = await fs.readdir(changeDir);
      expect(postCrashEntries.some((e) => /^\.task-graph\.json\..+\.tmp$/.test(e))).toBe(true);
      expect(postCrashEntries).toContain('.tasks.org.lock');

      // Even before clearing the dead process's lock, readonly & refresh never serve stale graph.
      const preUnlockReadonly = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
      expect(preUnlockReadonly).toMatchObject({
        missing: false,
        source: 'rebuilt',
        invalidationReason: 'source_hash_mismatch',
        sourceSha256: committedSha,
        persisted: false,
      });
      const preUnlockRefresh = await loadOrgTaskGraph({
        changeDir,
        sourcePath,
        mode: 'refresh',
        lockTimeoutMs: 100,
      });
      expect(preUnlockRefresh).toMatchObject({
        missing: false,
        source: 'rebuilt',
        invalidationReason: 'source_hash_mismatch',
        sourceSha256: committedSha,
        persisted: false,
        persistenceWarning: { code: 'graph_not_persisted' },
      });

      // Clear orphaned lock from the crashed PID, then query through the real CLI.
      await fs.rm(path.join(changeDir, '.tasks.org.lock'));
      const nextRes = await runCLI(['task', 'next', '--change', 'recovery-case', '--json'], {
        cwd: rootDir,
      });
      expect(nextRes.exitCode, nextRes.stderr + nextRes.stdout).toBe(0);

      // CLI rebuilt matching graph, swept orphaned temp files, and never replayed the committed source change.
      expect(Buffer.compare(await fs.readFile(sourcePath), committedBytes)).toBe(0);
      crashCase.assertSourceOnce(await fs.readFile(sourcePath, 'utf-8'));
      expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

      const validated = validatePersistedOrgTaskGraph(await fs.readFile(graphPath, 'utf-8'), {
        sourcePath: 'tasks.org',
        sourceSha256: committedSha,
      });
      expect(validated.valid).toBe(true);
      if (!validated.valid) throw new Error(validated.message);

      const readyRes = await runCLI(['task', 'ready', '--change', 'recovery-case', '--json'], {
        cwd: rootDir,
      });
      expect(readyRes.exitCode).toBe(1);
      crashCase.assertCliReadyAndNext(
        JSON.parse(nextRes.stdout),
        JSON.parse(readyRes.stdout),
        validated.graph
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
    const preCrashGraph = await fs.readFile(graphPath);

    const crash = await runCrashSubprocess({
      sourcePath,
      changeDir,
      mutation: { type: 'start', taskId: 'id:a1' },
      hookPhase: 'publishSource',
      exitCode: 42,
    });
    expect(crash.exitCode, crash.stderr + crash.stdout).toBe(42);

    // Neither formal file was touched, and both staged .tmp files + lock remain on disk.
    expect(Buffer.compare(await fs.readFile(sourcePath), preCrashSource)).toBe(0);
    expect(Buffer.compare(await fs.readFile(graphPath), preCrashGraph)).toBe(0);
    const postCrashEntries = await fs.readdir(changeDir);
    expect(postCrashEntries.some((e) => /^\.tasks\.org\..+\.tmp$/.test(e))).toBe(true);
    expect(postCrashEntries.some((e) => /^\.task-graph\.json\..+\.tmp$/.test(e))).toBe(true);
    expect(postCrashEntries).toContain('.tasks.org.lock');

    const cacheAfterCrash = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    expect(cacheAfterCrash).toMatchObject({
      missing: false,
      source: 'cache',
      persisted: true,
    });

    // Clear orphaned lock, run the commit cleanly, and verify both orphaned .tmp files are swept.
    await fs.rm(path.join(changeDir, '.tasks.org.lock'));
    const commitRes = await applyOrgTaskMutation(
      sourcePath,
      { type: 'start', taskId: 'id:a1' },
      { changeDir }
    );
    expect(commitRes.applied).toBe(true);
    expect(commitRes.graph?.status).toBe('refreshed');
    expect((await fs.readdir(changeDir)).sort()).toEqual(cleanEntries);

    const validated = validatePersistedOrgTaskGraph(await fs.readFile(graphPath, 'utf-8'), {
      sourcePath: 'tasks.org',
      sourceSha256: computeOrgTaskSourceSha256(await fs.readFile(sourcePath)),
    });
    expect(validated.valid).toBe(true);
    if (!validated.valid) throw new Error(validated.message);
    expect(validated.graph.nodes.find((n) => n.taskId === 'a1')?.state).toBe('DOING');
  }, 30_000);
});
