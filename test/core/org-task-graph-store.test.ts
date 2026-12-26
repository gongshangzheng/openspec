import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeCriteriaSha256,
  evaluateOrgTasksReadiness,
  evaluateOrgTasksReadinessFromGraph,
} from '../../src/core/org-task-evidence.js';
import { evaluateOrgTaskExecution } from '../../src/core/org-task-execution.js';
import {
  ORG_TASK_GRAPH_FILENAME,
  ORG_TASK_GRAPH_FORMAT_VERSION,
  buildPersistedOrgTaskGraph,
  computeOrgTaskSourceSha256,
  loadOrgTaskGraph,
  resolveOpenSpecCacheRoot,
  resolveOrgTaskGraphCachePath,
  resolveOrgTaskGraphCacheRoot,
  resolveOrgTaskGraphPaths,
  serializeOrgTaskGraph,
  stageOrgTaskGraph,
  validatePersistedOrgTaskGraph,
  writeOrgTaskGraphAtomically,
} from '../../src/core/org-task-graph-store.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

describe('org-task-graph-store', () => {
  let tempRoot: string;
  let cacheRoot: string;
  let changeDir: string;
  let sourcePath: string;
  let previousCacheDir: string | undefined;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-store-'));
    cacheRoot = path.join(tempRoot, 'system-cache');
    previousCacheDir = process.env.TSPEC_CACHE_DIR;
    process.env.TSPEC_CACHE_DIR = cacheRoot;
    changeDir = path.join(tempRoot, 'openspec', 'changes', 'sample-change');
    await fs.mkdir(changeDir, { recursive: true });
    sourcePath = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    if (previousCacheDir === undefined) {
      delete process.env.TSPEC_CACHE_DIR;
    } else {
      process.env.TSPEC_CACHE_DIR = previousCacheDir;
    }
    await fs.chmod(changeDir, 0o755).catch(() => undefined);
    await fs.chmod(cacheRoot, 0o755).catch(() => undefined);
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  function buildRichOrgTasks(): string {
    const passSha = computeCriteriaSha256('Done criteria prose sentinel.');
    return [
      '#+TITLE: Tasks',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: workflow-v1',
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
      '*** Criteria',
      'Done criteria prose sentinel.',
      '*** Evidences',
      '**** [PASS] 2026-12-03T00:00:00.000Z Confidential check summary',
      ':PROPERTIES:',
      ':ID: e734f9a4-b269-594c-a165-8f0e11172940',
      ':SLUG: rec-01',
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

  it('resolves OS cache roots across TSPEC_CACHE_DIR, Linux/macOS XDG, Windows LOCALAPPDATA, and tmpdir fallbacks', () => {
    expect(
      resolveOpenSpecCacheRoot({
        env: { TSPEC_CACHE_DIR: '/custom/tspec-cache', XDG_CACHE_HOME: '/ignored' },
        platform: 'linux',
        tmpdir: '/tmp',
      })
    ).toBe('/custom/tspec-cache');
    expect(
      resolveOrgTaskGraphCacheRoot({
        env: { TSPEC_CACHE_DIR: '/custom/tspec-cache' },
        platform: 'darwin',
        tmpdir: '/tmp',
      })
    ).toBe('/custom/tspec-cache/task-graph');

    expect(
      resolveOrgTaskGraphCacheRoot({
        env: { XDG_CACHE_HOME: '/home/dev/.cache' },
        platform: 'linux',
        tmpdir: '/tmp',
      })
    ).toBe('/home/dev/.cache/tspec/task-graph');

    expect(
      resolveOrgTaskGraphCacheRoot({
        env: {},
        platform: 'darwin',
        tmpdir: '/var/tmp',
      })
    ).toBe('/var/tmp/tspec-cache/task-graph');

    expect(
      resolveOrgTaskGraphCacheRoot({
        env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
        platform: 'win32',
        tmpdir: 'C:\\Temp',
      })
    ).toBe('C:\\Users\\dev\\AppData\\Local\\tspec\\cache\\task-graph');

    expect(
      resolveOrgTaskGraphCacheRoot({
        env: {},
        platform: 'win32',
        tmpdir: 'C:\\Temp',
      })
    ).toBe('C:\\Temp\\tspec-cache\\task-graph');
  });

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
    expect(graph1.taskModel).toBe('workflow-v1');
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
      latestPassCriteriaSha256: computeCriteriaSha256('Done criteria prose sentinel.'),
    });
    expect(doneNode?.delivery.evidence).not.toHaveProperty('latestCriteriaSha256');
    expect(doneNode?.delivery.evidence).not.toHaveProperty('latestRecordedAt');
    expect(doneNode?.delivery.evidence).not.toHaveProperty('latestPassRecordedAt');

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

  it('caches only in the OS cache directory scoped by canonical path and sourceSha256, never writing repo graph or view files', async () => {
    const base = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO AlphaTask',
      ':PROPERTIES:',
      ':ID: t1',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, base, 'utf-8');
    const baseSha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));

    // Default readonly rebuilds without writing to changeDir or system cache.
    const readonlyInitial = await loadOrgTaskGraph({ changeDir, sourcePath });
    expect(readonlyInitial).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: false,
    });
    expect(readonlyInitial.graphPath.startsWith(path.join(cacheRoot, 'task-graph'))).toBe(true);
    expect(path.basename(readonlyInitial.graphPath)).toBe(`${baseSha}.json`);
    expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);

    // Refresh writes ONLY to the OS cache directory, never task-graph.json, graph.json, or model.view.json in changeDir.
    const refreshWrite = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(refreshWrite).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: true,
    });
    expect(refreshWrite.graphPath).toBe(readonlyInitial.graphPath);
    expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);
    await expect(fs.stat(path.join(changeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(changeDir, 'graph.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(changeDir, 'model.view.json'))).rejects.toMatchObject({ code: 'ENOENT' });

    const cachedText = await fs.readFile(refreshWrite.graphPath, 'utf-8');
    const cachedGraph = JSON.parse(cachedText);

    // Subsequent readonly and refresh loads hit the system cache.
    const readonlyHit = await loadOrgTaskGraph({ changeDir, sourcePath });
    expect(readonlyHit).toMatchObject({ missing: false, source: 'cache', persisted: true });

    // Mutate tasks.org with identical byte length (AlphaTask -> BravoTask): new sourceSha256 recomputes cleanly.
    const sameLengthEdit = base.replace('AlphaTask', 'BravoTask');
    expect(Buffer.byteLength(sameLengthEdit)).toBe(Buffer.byteLength(base));
    await fs.writeFile(sourcePath, sameLengthEdit, 'utf-8');
    const editedSha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
    expect(editedSha).not.toBe(baseSha);

    const staleReadonly = await loadOrgTaskGraph({ changeDir, sourcePath });
    expect(staleReadonly).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: false,
    });
    expect(path.basename(staleReadonly.graphPath)).toBe(`${editedSha}.json`);

    const staleRefresh = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(staleRefresh).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: true,
    });
    expect(await fs.readFile(staleRefresh.graphPath, 'utf-8')).not.toBe(cachedText);
    expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);

    // Byte-sensitive invalidation: CRLF and UTF-8 BOM changes produce a distinct sourceSha256 and recompute.
    await fs.writeFile(sourcePath, '\uFEFF' + sameLengthEdit.replace(/\n/g, '\r\n'), 'utf-8');
    const crlfBomLoad = await loadOrgTaskGraph({ changeDir, sourcePath });
    expect(crlfBomLoad).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: false,
    });

    // Deleting the cache entry recomputes immediately.
    await fs.writeFile(sourcePath, base, 'utf-8');
    await fs.rm(refreshWrite.graphPath, { force: true });
    const afterDelete = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(afterDelete).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'missing',
      persisted: true,
    });

    // Corrupt cache file triggers rebuild without reusing corrupt JSON.
    await fs.writeFile(refreshWrite.graphPath, '{corrupt', 'utf-8');
    const rebuiltFromCorrupt = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(rebuiltFromCorrupt).toMatchObject({
      missing: false,
      source: 'rebuilt',
      invalidationReason: 'corrupt_json',
      persisted: true,
    });

    // Validation failure matrix for persisted payloads.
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
  });

  it('recomputes in memory without warnings when system cache is unwritable and never writes when source is missing', async () => {
    const missingRead = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(missingRead).toMatchObject({
      missing: true,
      source: 'missing',
      persisted: false,
    });
    expect(await fs.readdir(changeDir)).toEqual([]);

    const initial = '#+TSPEC_TASK_MODEL: workflow-v1\n* TODO First\n:PROPERTIES:\n:ID: t1\n:END:\n';
    await fs.writeFile(sourcePath, initial, 'utf-8');

    // Simulated publish failure during refresh returns rebuilt graph cleanly with no warning noise.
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
    });
    if (failingPublish.missing) throw new Error('expected non-missing');
    expect(failingPublish.persistenceWarning).toBeUndefined();
    expect(failingPublish.graph.nodes).toHaveLength(1);
    expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);

    // Unwritable cache root (regular file at TSPEC_CACHE_DIR — works cross-platform including Windows & root).
    const fileAsCacheRoot = path.join(tempRoot, 'not-a-directory');
    await fs.writeFile(fileAsCacheRoot, 'blocker', 'utf-8');
    process.env.TSPEC_CACHE_DIR = fileAsCacheRoot;

    const unwritableRes = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
    expect(unwritableRes).toMatchObject({
      missing: false,
      source: 'rebuilt',
      persisted: false,
    });
    if (unwritableRes.missing) throw new Error('expected non-missing');
    expect(unwritableRes.persistenceWarning).toBeUndefined();
    expect(unwritableRes.graph.nodes).toHaveLength(1);
    expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'handles read-only changeDir by caching in the OS cache dir, and degrades cleanly when OS cache dir is chmod 0o555',
    async () => {
      await fs.writeFile(
        sourcePath,
        '#+TSPEC_TASK_MODEL: workflow-v1\n* TODO One\n:PROPERTIES:\n:ID: t1\n:END:\n* TODO Two\n:PROPERTIES:\n:ID: t2\n:END:\n',
        'utf-8'
      );

      // Read-only changeDir still succeeds and caches in the writable OS cache dir.
      await fs.chmod(changeDir, 0o555);
      try {
        const readOnlyChangeRes = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
        expect(readOnlyChangeRes.missing).toBe(false);
        if (readOnlyChangeRes.missing) throw new Error('expected non-missing');
        expect(readOnlyChangeRes.persisted).toBe(true);
        expect(readOnlyChangeRes.persistenceWarning).toBeUndefined();
        expect(readOnlyChangeRes.graph.nodes).toHaveLength(2);
      } finally {
        await fs.chmod(changeDir, 0o755);
      }

      // Read-only OS cache dir falls back to in-memory recomputation with no warning noise.
      const roCache = path.join(tempRoot, 'ro-cache');
      await fs.mkdir(roCache, { recursive: true });
      await fs.chmod(roCache, 0o555);
      process.env.TSPEC_CACHE_DIR = roCache;
      try {
        const roCacheRes = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
        expect(roCacheRes.missing).toBe(false);
        if (roCacheRes.missing) throw new Error('expected non-missing');
        expect(roCacheRes.source).toBe('rebuilt');
        expect(roCacheRes.persisted).toBe(false);
        expect(roCacheRes.persistenceWarning).toBeUndefined();
        expect(roCacheRes.graph.nodes).toHaveLength(2);
      } finally {
        await fs.chmod(roCache, 0o755);
      }
    }
  );

  it('enforces change-directory path confinement, ignores legacy in-repo task-graph.json, and supports two-phase stage/cleanup/publish in OS cache', async () => {
    const outsideSource = path.join(tempRoot, 'outside.org');
    await fs.writeFile(outsideSource, '#+TSPEC_TASK_MODEL: workflow-v1\n', 'utf-8');
    expect(() => resolveOrgTaskGraphPaths(changeDir, outsideSource)).toThrow(/outside/i);
    expect(() => resolveOrgTaskGraphPaths(changeDir, '../outside.org')).toThrow(/outside/i);

    const validRaw = '#+TSPEC_TASK_MODEL: workflow-v1\n* TODO Staged\n:PROPERTIES:\n:ID: s1\n:END:\n';
    await fs.writeFile(sourcePath, validRaw, 'utf-8');
    const sha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));

    if (process.platform !== 'win32') {
      // A leftover legacy task-graph.json (even a corrupt file or dangling symlink) is ignored completely.
      const legacyGraph = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);
      await fs.symlink(path.join(tempRoot, 'escaped-graph.json'), legacyGraph);
      const loadedWithLegacy = await loadOrgTaskGraph({ changeDir, sourcePath, mode: 'refresh' });
      expect(loadedWithLegacy.missing).toBe(false);
      expect(loadedWithLegacy.persisted).toBe(true);
      await fs.rm(legacyGraph, { force: true });

      await fs.rm(sourcePath, { force: true });
      await fs.symlink(outsideSource, sourcePath);
      expect(() => resolveOrgTaskGraphPaths(changeDir, sourcePath)).toThrow(/outside/i);
      await fs.rm(sourcePath, { force: true });
      await fs.writeFile(sourcePath, validRaw, 'utf-8');
    }

    const graph = buildPersistedOrgTaskGraph(parseOrgTasksDocument(validRaw, sourcePath), {
      sourcePath: 'tasks.org',
      sourceSha256: sha,
    });

    const paths = resolveOrgTaskGraphPaths(changeDir, sourcePath, { sourceSha256: sha });
    expect(paths.graphPath).toBe(resolveOrgTaskGraphCachePath(paths.cacheDir, sha));
    expect(paths.graphPath.startsWith(path.join(cacheRoot, 'task-graph'))).toBe(true);

    // Clean any previously cached entry before staging test.
    await fs.rm(paths.graphPath, { force: true });
    const stagedClean = await stageOrgTaskGraph(paths.graphPath, graph);
    await expect(fs.stat(stagedClean.tempPath)).resolves.toBeDefined();
    await expect(fs.stat(paths.graphPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await stagedClean.cleanup();
    await expect(fs.stat(stagedClean.tempPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const writtenPath = await writeOrgTaskGraphAtomically(changeDir, sourcePath, graph);
    expect(writtenPath).toBe(paths.graphPath);
    expect(await fs.readFile(writtenPath, 'utf-8')).toBe(serializeOrgTaskGraph(graph));
    expect(await fs.readdir(changeDir)).toEqual(['tasks.org']);
  });

  it('persists VERIFY leaves with a DOING parent and rejects unknown graph states', async () => {
    const source = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO Group',
      ':PROPERTIES:',
      ':ID: grp',
      ':END:',
      '** VERIFY Pending acceptance',
      ':PROPERTIES:',
      ':ID: pending-acceptance',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, source, 'utf-8');
    const sha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
    const graph = buildPersistedOrgTaskGraph(parseOrgTasksDocument(source, sourcePath), {
      sourcePath: 'tasks.org',
      sourceSha256: sha,
    });
    expect(graph.nodes.find((node) => node.taskId === 'pending-acceptance')).toMatchObject({
      state: 'VERIFY',
      materializedState: 'VERIFY',
    });
    expect(graph.nodes.find((node) => node.taskId === 'grp')?.materializedState).toBe('DOING');
    const expected = { sourcePath: 'tasks.org', sourceSha256: sha };
    expect(validatePersistedOrgTaskGraph(serializeOrgTaskGraph(graph), expected).valid).toBe(true);
    const unknownState = {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.taskId === 'pending-acceptance' ? { ...node, state: 'BOGUS' } : node
      ),
    };
    expect(validatePersistedOrgTaskGraph(JSON.stringify(unknownState), expected)).toMatchObject({
      valid: false,
      reason: 'invalid_structure',
    });
  });

  it('rejects persisted decisionContext with empty question or empty options', async () => {
    const source = [
      '#+TITLE: Decision Graph',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '* WAITING Choose rollout',
      ':PROPERTIES:',
      ':ID: dec-1',
      ':KIND: decision',
      ':OPTIONS: keep-dual, single-format',
      ':END:',
      'Which rollout strategy?',
      '** Criteria',
      '- Strategy chosen',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, source, 'utf-8');
    const sha = computeOrgTaskSourceSha256(await fs.readFile(sourcePath));
    const doc = parseOrgTasksDocument(source, sourcePath, { expectedTaskModel: 'workflow-v1' });
    const graph = buildPersistedOrgTaskGraph(doc, {
      sourcePath: 'tasks.org',
      sourceSha256: sha,
    });
    const expected = { sourcePath: 'tasks.org', sourceSha256: sha, taskModel: 'workflow-v1' as const };
    expect(validatePersistedOrgTaskGraph(serializeOrgTaskGraph(graph), expected).valid).toBe(true);

    for (const invalidContext of [
      { title: 'Choose rollout', question: '', options: ['keep-dual'] },
      { title: 'Choose rollout', question: '   ', options: ['keep-dual'] },
      { title: 'Choose rollout', question: 'Which rollout strategy?', options: [] },
      { title: 'Choose rollout', question: 'Which rollout strategy?', options: ['   '] },
    ]) {
      const invalidGraph = {
        ...graph,
        nodes: graph.nodes.map((node) => ({ ...node, decisionContext: invalidContext })),
      };
      expect(
        validatePersistedOrgTaskGraph(JSON.stringify(invalidGraph), expected)
      ).toMatchObject({ valid: false, reason: 'invalid_structure' });
    }
  });
});
