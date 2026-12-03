import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeCriteriaSha256, evaluateOrgTasksReadiness, evaluateOrgTasksReadinessFromGraph } from '../../src/core/org-task-evidence.js';
import { evaluateOrgTaskExecution } from '../../src/core/org-task-execution.js';
import { acquireFileLock, releaseFileLock } from '../../src/core/file-state.js';
import {
  ORG_TASK_GRAPH_FILENAME,
  ORG_TASK_GRAPH_FORMAT_VERSION,
  buildPersistedOrgTaskGraph,
  computeOrgTaskSourceSha256,
  loadOrgTaskGraph,
  resolveOrgTaskGraphPaths,
  serializeOrgTaskGraph,
  stageOrgTaskGraph,
  validatePersistedOrgTaskGraph,
  writeOrgTaskGraphAtomically,
} from '../../src/core/org-task-graph-store.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

describe('org-task-graph-store', () => {
  let tempRoot: string;
  let changeDir: string;
  let sourcePath: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-store-'));
    changeDir = path.join(tempRoot, 'openspec', 'changes', 'sample-change');
    await fs.mkdir(changeDir, { recursive: true });
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.chmod(changeDir, 0o755).catch(() => undefined);
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  function buildRichOrgTasks(): string {
    const passSha = computeCriteriaSha256('Done criteria prose sentinel.');
    return [
      '#+TITLE: Tasks',
      '#+STARTUP: num',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-1',
      ':END:',
      'Secret parent description prose must never enter graph JSON.',
      '** DONE Completed Leaf',
      ':PROPERTIES:',
      ':ID: leaf-done',
      ':END:',
      'Completed leaf direct body prose sentinel.',
      '*** Acceptance Criteria',
      'Done criteria prose sentinel.',
      '*** Evidence',
      '**** [PASS] 2026-12-03T00:00:00.000Z Confidential check summary',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${passSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Secret raw evidence log body sentinel.',
      '** CANCELLED Dropped Leaf',
      ':PROPERTIES:',
      ':ID: leaf-cancel',
      ':DEPENDS_ON: leaf-done',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Secret cancellation reason sentinel.',
      '** TODO Blocked Downstream Leaf',
      ':PROPERTIES:',
      ':ID: leaf-blocked',
      ':DEPENDS_ON: leaf-cancel, missing-dep',
      ':END:',
      '* TODO Cycle A',
      ':PROPERTIES:',
      ':ID: cycle-a',
      ':DEPENDS_ON: cycle-b',
      ':END:',
      '* TODO Cycle B',
      ':PROPERTIES:',
      ':ID: cycle-b',
      ':DEPENDS_ON: cycle-a',
      ':END:',
      '',
    ].join('\n');
  }

  it('produces deterministic JSON with nodes, edges, summary, diagnostics, and zero prose leakage', async () => {
    const raw = buildRichOrgTasks();
    await fs.writeFile(sourcePath, raw, 'utf-8');
    const bytes = await fs.readFile(sourcePath);
    const sha = computeOrgTaskSourceSha256(bytes);
    const doc = parseOrgTasksDocument(raw, sourcePath);
    const execution = evaluateOrgTaskExecution(doc);

    const graph1 = buildPersistedOrgTaskGraph(doc, {
      sourcePath: 'tasks.org',
      sourceSha256: sha,
      execution,
    });
    const graph2 = buildPersistedOrgTaskGraph(doc, {
      sourcePath: 'tasks.org',
      sourceSha256: sha,
    });

    const json1 = serializeOrgTaskGraph(graph1);
    const json2 = serializeOrgTaskGraph(graph2);
    expect(json1).toBe(json2);

    expect(graph1.formatVersion).toBe(ORG_TASK_GRAPH_FORMAT_VERSION);
    expect(graph1.taskModel).toBe('leaf-v1');
    expect(graph1.sourcePath).toBe('tasks.org');
    expect(graph1.sourceSha256).toBe(sha);
    expect(graph1.summary).toEqual({
      leafCount: 5,
      deliveredLeafCount: 1,
      cancelledLeafCount: 1,
      closedLeafCount: 2,
      incompleteLeafCount: 3,
    });
    expect(graph1.edges).toEqual([
      { fromTaskId: 'leaf-cancel', toTaskId: 'leaf-done', kind: 'depends_on', resolved: true },
      { fromTaskId: 'leaf-blocked', toTaskId: 'leaf-cancel', kind: 'depends_on', resolved: true },
      { fromTaskId: 'leaf-blocked', toTaskId: 'missing-dep', kind: 'depends_on', resolved: false },
      { fromTaskId: 'cycle-a', toTaskId: 'cycle-b', kind: 'depends_on', resolved: true },
      { fromTaskId: 'cycle-b', toTaskId: 'cycle-a', kind: 'depends_on', resolved: true },
    ]);
    expect(graph1.diagnostics.map((diag) => diag.code)).toEqual([
      'dangling_dependency',
      'dependency_cycle',
    ]);
    expect(graph1.cycleEdges.length).toBeGreaterThan(0);

    const doneNode = graph1.nodes.find((node) => node.taskId === 'leaf-done');
    expect(doneNode?.delivery.evidence).toEqual({
      criteriaSha256: computeCriteriaSha256('Done criteria prose sentinel.'),
      status: 'verified_pass',
      validPass: true,
      recordCount: 1,
      latestResult: 'pass',
      latestMatchingResult: 'pass',
      latestCriteriaSha256: computeCriteriaSha256('Done criteria prose sentinel.'),
      latestRecordedAt: '2026-12-03T00:00:00.000Z',
      latestPassCriteriaSha256: computeCriteriaSha256('Done criteria prose sentinel.'),
      latestPassRecordedAt: '2026-12-03T00:00:00.000Z',
    });

    // Evidence bodies, criteria prose, direct bodies, and cancellation reasons stay strictly in tasks.org.
    for (const leakedProse of [
      'Secret parent description prose must never enter graph JSON.',
      'Completed leaf direct body prose sentinel.',
      'Done criteria prose sentinel.',
      'Confidential check summary',
      'Secret raw evidence log body sentinel.',
      'Secret cancellation reason sentinel.',
    ]) {
      expect(json1).not.toContain(leakedProse);
    }

    expect(
      validatePersistedOrgTaskGraph(json1, { sourcePath: 'tasks.org', sourceSha256: sha })
    ).toEqual({ valid: true, graph: graph1 });

    // Persisted graph readiness evaluation stays consistent with direct document readiness evaluation.
    const docReadiness = evaluateOrgTasksReadiness(doc, execution);
    const graphReadiness = evaluateOrgTasksReadinessFromGraph(graph1);
    expect(graphReadiness.ready).toBe(docReadiness.ready);
    expect(graphReadiness.total).toBe(docReadiness.total);
    expect(graphReadiness.doneCount).toBe(docReadiness.doneCount);
    expect(graphReadiness.verifiedDoneCount).toBe(docReadiness.verifiedDoneCount);
    expect(graphReadiness.cancelledCount).toBe(docReadiness.cancelledCount);
    expect(graphReadiness.closedCount).toBe(docReadiness.closedCount);
    expect(graphReadiness.issues).toEqual(docReadiness.issues);
    expect(graphReadiness.parents).toEqual(docReadiness.parents);
  });

  it('reuses only matching graphs and rejects corrupt, stale, wrong-version, wrong-path, or malformed structures', async () => {
    const base = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO AlphaTask',
      ':PROPERTIES:',
      ':ID: t1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, base, 'utf-8');

    // Default readonly rebuilds without writing task-graph.json or .tasks.org.lock.
    const readonlyInitial = await loadOrgTaskGraph({ changeDir, sourcePath });
    expect(readonlyInitial).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: false,
    });
    expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);

    // Refresh writes task-graph.json cleanly and leaves no temp/lock files.
    const refreshWrite = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(refreshWrite).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: true,
    });
    expect((await fs.readdir(changeDir)).sort()).toEqual([ORG_TASK_GRAPH_FILENAME, 'tasks.org']);

    // Subsequent readonly and refresh loads both hit cache.
    const graphPath = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);
    const cachedText = await fs.readFile(graphPath, 'utf-8');
    const cachedGraph = JSON.parse(cachedText);

    const readonlyHit = await loadOrgTaskGraph({ changeDir, sourcePath });
    expect(readonlyHit).toMatchObject({ missing: false, source: 'cache', persisted: true });

    // Mutate tasks.org with identical length & position (AlphaTask -> BravoTask): hash must catch it.
    const sameLengthEdit = base.replace('AlphaTask', 'BravoTask');
    expect(Buffer.byteLength(sameLengthEdit)).toBe(Buffer.byteLength(base));
    await fs.writeFile(sourcePath, sameLengthEdit, 'utf-8');

    const staleReadonly = await loadOrgTaskGraph({ changeDir, sourcePath });
    expect(staleReadonly).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'source_hash_mismatch',
      persisted: false,
    });
    expect(await fs.readFile(graphPath, 'utf-8')).toBe(cachedText);

    const staleRefresh = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(staleRefresh).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'source_hash_mismatch',
      persisted: true,
    });
    const refreshedText = await fs.readFile(graphPath, 'utf-8');
    expect(refreshedText).not.toBe(cachedText);

    // Byte-sensitive invalidation: CRLF and UTF-8 BOM changes invalidate cache.
    await fs.writeFile(sourcePath, '\uFEFF' + sameLengthEdit.replace(/\n/g, '\r\n'), 'utf-8');
    const crlfBomLoad = await loadOrgTaskGraph({ changeDir, sourcePath });
    expect(crlfBomLoad).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'source_hash_mismatch',
      persisted: false,
    });

    // Restore base for validation failure matrix.
    await fs.writeFile(sourcePath, base, 'utf-8');
    const baseSha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
    const expected = { sourcePath: 'tasks.org', sourceSha256: baseSha };

    expect(validatePersistedOrgTaskGraph('{not valid json', expected)).toMatchObject({
      valid: false,
      reason: 'corrupt_json',
    });
    expect(
      validatePersistedOrgTaskGraph(JSON.stringify({ ...cachedGraph, formatVersion: 99 }), expected)
    ).toMatchObject({ valid: false, reason: 'unsupported_format_version' });
    expect(
      validatePersistedOrgTaskGraph(
        JSON.stringify({ ...cachedGraph, taskModel: 'legacy' }),
        expected
      )
    ).toMatchObject({ valid: false, reason: 'task_model_mismatch' });
    expect(
      validatePersistedOrgTaskGraph(
        JSON.stringify({ ...cachedGraph, sourcePath: 'other/tasks.org' }),
        expected
      )
    ).toMatchObject({ valid: false, reason: 'source_path_mismatch' });
    expect(
      validatePersistedOrgTaskGraph(
        JSON.stringify({ ...cachedGraph, sourceSha256: '0'.repeat(64) }),
        expected
      )
    ).toMatchObject({ valid: false, reason: 'source_hash_mismatch' });

    // Structural corruption checks (same hash/version/path, broken graph payload).
    expect(
      validatePersistedOrgTaskGraph(
        JSON.stringify({
          ...cachedGraph,
          summary: { ...cachedGraph.summary, leafCount: 99, incompleteLeafCount: 99 },
        }),
        expected
      )
    ).toMatchObject({ valid: false, reason: 'invalid_structure' });

    const leakedEvidenceNode = {
      ...cachedGraph.nodes[0],
      delivery: {
        ...cachedGraph.nodes[0].delivery,
        evidence: { ...cachedGraph.nodes[0].delivery.evidence, records: [] },
      },
    };
    expect(
      validatePersistedOrgTaskGraph(
        JSON.stringify({ ...cachedGraph, nodes: [leakedEvidenceNode] }),
        expected
      )
    ).toMatchObject({ valid: false, reason: 'invalid_structure' });

    const brokenParentNode = { ...cachedGraph.nodes[0], parentId: 'non-existent' };
    expect(
      validatePersistedOrgTaskGraph(
        JSON.stringify({ ...cachedGraph, nodes: [brokenParentNode] }),
        expected
      )
    ).toMatchObject({ valid: false, reason: 'invalid_structure' });

    // Corrupt file on disk triggers rebuild without reusing corrupt JSON.
    await fs.writeFile(graphPath, '{corrupt', 'utf-8');
    const rebuiltFromCorrupt = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(rebuiltFromCorrupt).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'corrupt_json',
      persisted: true,
    });
  });

  it('never writes when source is missing, during readonly reads, or on concurrent modification, and degrades safely on read-only dirs', async () => {
    // Missing tasks.org leaves directory completely untouched even under refresh mode.
    const missingRead = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(missingRead).toMatchObject({
      missing: true,
      source: 'missing',
      persisted: false,
    });
    expect(await fs.readdir(changeDir)).toEqual([]);

    const initial = '#+OPENSPEC_TASK_MODEL: leaf-v1\n* TODO First\n:PROPERTIES:\n:ID: t1\n:END:\n';
    await fs.writeFile(sourcePath, initial, 'utf-8');

    // Hold .tasks.org.lock so a concurrent writer mutates tasks.org before refresh acquires the lock.
    const paths = resolveOrgTaskGraphPaths(changeDir, sourcePath);
    const heldLock = await acquireFileLock({
      lockPath: paths.lockPath,
      errorFor: () => new Error('test lock failure'),
    });
    const refreshPromise = loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await fs.writeFile(
      sourcePath,
      '#+OPENSPEC_TASK_MODEL: leaf-v1\n* DONE Updated concurrently\n:PROPERTIES:\n:ID: t1\n:END:\n',
      'utf-8'
    );
    await releaseFileLock(heldLock, paths.lockPath);

    const concurrentResult = await refreshPromise;
    expect(concurrentResult).toMatchObject({
      missing: false,
      source: 'rebuilt',
      persisted: false,
      persistenceWarning: {
        code: 'graph_refresh_skipped_concurrent_change',
      },
    });
    await expect(fs.stat(paths.graphPath)).rejects.toMatchObject({ code: 'ENOENT' });

    // Simulated publish failure during refresh returns rebuilt result cleanly without leftover temp files.
    await fs.writeFile(sourcePath, initial, 'utf-8');
    const graphPath = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);
    await fs.rm(graphPath, { force: true });
    const failingPublish = await loadOrgTaskGraph({
      changeDir,
      sourcePath,
      mode: 'refresh',
      publishGraph: async () => {
        throw Object.assign(new Error('EROFS: simulated read-only publish'), { code: 'EROFS' });
      },
    });
    expect(failingPublish).toMatchObject({
      missing: false,
      source: 'rebuilt',
      persisted: false,
      persistenceWarning: {
        code: 'graph_not_persisted',
        message: expect.stringContaining('EROFS'),
      },
    });
    await expect(fs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'returns freshly computed graph with warning when changeDir is read-only and never reuses stale cache',
    async () => {
      await fs.writeFile(
        sourcePath,
        '#+OPENSPEC_TASK_MODEL: leaf-v1\n* TODO One\n:PROPERTIES:\n:ID: t1\n:END:\n',
        'utf-8'
      );
      await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });

      // Update tasks.org cleanly first, then make changeDir read-only so cache is stale & unwritable.
      await fs.writeFile(
        sourcePath,
        '#+OPENSPEC_TASK_MODEL: leaf-v1\n* TODO One updated\n:PROPERTIES:\n:ID: t1\n:END:\n* TODO Two\n:PROPERTIES:\n:ID: t2\n:END:\n',
        'utf-8'
      );
      await fs.chmod(changeDir, 0o555);
      try {
        const result = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
        expect(result.missing).toBe(false);
        if (result.missing) throw new Error('expected non-missing result');
        expect(result.source).toBe('rebuilt');
        expect(result.invalidationReason).toBe('source_hash_mismatch');
        expect(result.persisted).toBe(false);
        expect(result.persistenceWarning?.code).toBe('graph_not_persisted');
        expect(result.graph.nodes).toHaveLength(2);
      } finally {
        await fs.chmod(changeDir, 0o755);
      }
    }
  );

  it('enforces change-directory path confinement and supports two-phase stage/cleanup/publish', async () => {
    const outsideSource = path.join(tempRoot, 'outside.org');
    await fs.writeFile(outsideSource, '#+OPENSPEC_TASK_MODEL: leaf-v1\n', 'utf-8');
    expect(() => resolveOrgTaskGraphPaths(changeDir, outsideSource)).toThrow(/outside/i);
    expect(() => resolveOrgTaskGraphPaths(changeDir, '../outside.org')).toThrow(/outside/i);

    if (process.platform !== 'win32') {
      const symlinkGraph = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);
      await fs.symlink(path.join(tempRoot, 'escaped-graph.json'), symlinkGraph);
      expect(() => resolveOrgTaskGraphPaths(changeDir, sourcePath)).toThrow(/outside|dangling/i);
      await fs.rm(symlinkGraph, { force: true });

      await fs.symlink(outsideSource, sourcePath);
      expect(() => resolveOrgTaskGraphPaths(changeDir, sourcePath)).toThrow(/outside/i);
      await fs.rm(sourcePath, { force: true });
    }

    const validRaw = '#+OPENSPEC_TASK_MODEL: leaf-v1\n* TODO Staged\n:PROPERTIES:\n:ID: s1\n:END:\n';
    await fs.writeFile(sourcePath, validRaw, 'utf-8');
    const sha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
    const graph = buildPersistedOrgTaskGraph(parseOrgTasksDocument(validRaw, sourcePath), {
      sourcePath: 'tasks.org',
      sourceSha256: sha,
    });

    const paths = resolveOrgTaskGraphPaths(changeDir, sourcePath);
    const stagedClean = await stageOrgTaskGraph(paths.graphPath, graph);
    await expect(fs.stat(stagedClean.tempPath)).resolves.toBeDefined();
    await expect(fs.stat(paths.graphPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await stagedClean.cleanup();
    await expect(fs.stat(stagedClean.tempPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const writtenPath = await writeOrgTaskGraphAtomically(changeDir, sourcePath, graph);
    expect(writtenPath).toBe(paths.graphPath);
    expect(await fs.readFile(writtenPath, 'utf-8')).toBe(serializeOrgTaskGraph(graph));
  });
});
