import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CriterionScriptPathError,
  executeCriterionScript,
  parseCriterionScriptOutput,
  resolveCriterionScriptPath,
  settleTaskCriterionScripts,
  summarizeCriterionSettlement,
  type CriterionScriptExecutionBoundary,
} from '../../src/core/org-task-criterion-script.js';
import { addOrgTaskCriterion } from '../../src/core/parsers/org-task-criterion-writer.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';

const HEADER = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
].join('\n');

function baseTasksContent(): string {
  return [
    HEADER,
    '* VERIFY Script settlement task',
    ':PROPERTIES:',
    ':ID: task-script-1',
    ':DRIVER: orca',
    ':END:',
    'Task body.',
  ].join('\n');
}

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function writeExecutableScript(
  changeDir: string,
  relativePath: string,
  source: string
): Promise<{ absolutePath: string; version: string }> {
  const absolutePath = path.join(changeDir, 'Scripts', ...relativePath.split('/'));
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, source, 'utf-8');
  await fs.chmod(absolutePath, 0o755);
  return { absolutePath, version: sha256(Buffer.from(source, 'utf-8')) };
}

function createScriptCriterion(
  scriptPath: string,
  options: { input?: Record<string, unknown>; title?: string } = {}
) {
  const added = addOrgTaskCriterion({
    content: baseTasksContent(),
    sourcePath: 'tasks.org',
    taskId: 'task-script-1',
    title: options.title ?? 'Script check',
    body: 'Checks the script contract.',
    verifier: `script:${scriptPath}`,
    ...(options.input === undefined ? {} : { input: options.input }),
  });
  const doc = parseOrgTasksDocument(added.content, 'tasks.org');
  return doc.tasks[0].task.criteriaEntries[0];
}

describe('Criterion script path resolution, isolated execution, and three-state settlement', () => {
  let tempRoot: string;
  let changeDir: string;
  let worktreeRoot: string;
  let outsideDir: string;
  let trustedBoundary: CriterionScriptExecutionBoundary;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-criterion-script-'));
    changeDir = path.join(tempRoot, 'tspec', 'changes', 'demo');
    worktreeRoot = path.join(tempRoot, 'worktree');
    outsideDir = path.join(tempRoot, 'outside');
    await fs.mkdir(path.join(changeDir, 'Scripts'), { recursive: true });
    await fs.mkdir(worktreeRoot, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    trustedBoundary = {
      authorized: true,
      isolated: true,
      worktreeRoot,
      timeoutMs: 5_000,
    };
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('resolves valid Scripts/ paths with pinned SHA-256 and rejects unsafe paths, shell strings, symlinks, and version mismatches', async () => {
    const scriptSource = '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"ok"}\')\n';
    const written = await writeExecutableScript(changeDir, 'checks/release-check.py', scriptSource);

    const resolved = await resolveCriterionScriptPath(
      changeDir,
      'checks/release-check.py',
      written.version
    );
    expect(resolved.absolutePath).toBe(await fs.realpath(written.absolutePath));
    expect(resolved.version).toBe(written.version);
    expect(resolved.relativePath).toBe('checks/release-check.py');

    await expect(
      resolveCriterionScriptPath(changeDir, 'checks/release-check.py', '0'.repeat(64))
    ).rejects.toMatchObject({ code: 'script_version_mismatch' });

    for (const badPath of [
      '',
      '/abs/release-check.py',
      'C:/windows/release-check.py',
      '../outside/evil.py',
      'checks/../release-check.py',
      './release-check.py',
      'checks//release-check.py',
      'checks\\release-check.py',
      'release-check.py\0.sh',
      'release-check.py && whoami',
      'release-check.py;id',
      '$(whoami).py',
      '`whoami`.py',
      'python3 release-check.py',
      'release-check.py|cat',
      "'release-check.py'",
    ]) {
      await expect(resolveCriterionScriptPath(changeDir, badPath), badPath).rejects.toMatchObject({
        code: 'invalid_script_path',
      });
    }

    const outsideScript = path.join(outsideDir, 'evil.py');
    await fs.writeFile(outsideScript, scriptSource, 'utf-8');
    await fs.chmod(outsideScript, 0o755);

    const fileSymlink = path.join(changeDir, 'Scripts', 'link-outside.py');
    await fs.symlink(outsideScript, fileSymlink);
    await expect(resolveCriterionScriptPath(changeDir, 'link-outside.py')).rejects.toMatchObject({
      code: 'script_symlink_escape',
    });

    const dirSymlink = path.join(changeDir, 'Scripts', 'linked-dir');
    await fs.symlink(outsideDir, dirSymlink);
    await expect(resolveCriterionScriptPath(changeDir, 'linked-dir/evil.py')).rejects.toMatchObject(
      { code: 'script_symlink_escape' }
    );

    const internalSymlink = path.join(changeDir, 'Scripts', 'internal-link.py');
    await fs.symlink(written.absolutePath, internalSymlink);
    await expect(resolveCriterionScriptPath(changeDir, 'internal-link.py')).rejects.toMatchObject(
      { code: 'script_symlink_escape' }
    );

    const symlinkChangeDir = path.join(tempRoot, 'symlink-change');
    await fs.mkdir(symlinkChangeDir, { recursive: true });
    await fs.symlink(path.join(changeDir, 'Scripts'), path.join(symlinkChangeDir, 'Scripts'));
    await expect(
      resolveCriterionScriptPath(symlinkChangeDir, 'checks/release-check.py')
    ).rejects.toMatchObject({ code: 'script_symlink_escape' });

    await expect(resolveCriterionScriptPath(changeDir, 'missing.py')).rejects.toBeInstanceOf(
      CriterionScriptPathError
    );
    await expect(resolveCriterionScriptPath(changeDir, 'missing.py')).rejects.toMatchObject({
      code: 'script_missing',
    });
    await expect(resolveCriterionScriptPath(changeDir, 'checks')).rejects.toMatchObject({
      code: 'script_not_file',
    });
  });

  it('refuses to execute scripts when trust authorization, isolation, or worktree root is missing', async () => {
    const markerPath = path.join(worktreeRoot, 'executed.marker');
    await writeExecutableScript(
      changeDir,
      'sentinel.py',
      [
        '#!/usr/bin/env python3',
        'import json, pathlib',
        `pathlib.Path(${JSON.stringify(markerPath)}).write_text("ran", encoding="utf-8")`,
        'print(json.dumps({"verdict": "pass", "evidence": "should not run"}))',
        '',
      ].join('\n')
    );
    const criterion = createScriptCriterion('sentinel.py');

    for (const boundary of [
      { ...trustedBoundary, authorized: false },
      { ...trustedBoundary, isolated: false },
      { ...trustedBoundary, authorized: false, isolated: false },
    ]) {
      const result = await executeCriterionScript({ changeDir, criterion, boundary });
      expect(result).toMatchObject({
        kind: 'execution_error',
        errorCode: 'trust_boundary_missing',
        criterionId: criterion.id,
        scriptVersion: null,
      });
      await expect(fs.access(markerPath)).rejects.toThrow();
    }

    const badRootResult = await executeCriterionScript({
      changeDir,
      criterion,
      boundary: { ...trustedBoundary, worktreeRoot: path.join(tempRoot, 'no-such-worktree') },
    });
    expect(badRootResult).toMatchObject({
      kind: 'execution_error',
      errorCode: 'invalid_worktree_root',
    });
    await expect(fs.access(markerPath)).rejects.toThrow();

    const summary = summarizeCriterionSettlement([criterion], [badRootResult]);
    expect(summary).toMatchObject({
      outcome: 'execution_blocked',
      taskState: 'VERIFY',
      dispatchVerifier: false,
    });
  });

  it('runs scripts in the fixed worktree root with no args, exact stdin EOF/UTF-8 JSON protocol, and no injected context', async () => {
    const probeScript = [
      '#!/usr/bin/env python3',
      'import json, os, sys',
      'raw = sys.stdin.buffer.read()',
      'payload = {',
      '    "cwd": os.getcwd(),',
      '    "args": sys.argv[1:],',
      '    "stdin": raw.decode("utf-8"),',
      '    "has_leak": "TSPEC_LEAK_CONTEXT" in os.environ or "TORCHO_LEAK_CONTEXT" in os.environ,',
      '}',
      'print(json.dumps({"verdict": "pass", "evidence": json.dumps(payload, ensure_ascii=False)}, ensure_ascii=False))',
      '',
    ].join('\n');
    await writeExecutableScript(changeDir, 'probe.py', probeScript);
    const realWorktreeRoot = await fs.realpath(worktreeRoot);

    const previousTs = process.env.TSPEC_LEAK_CONTEXT;
    const previousTorcho = process.env.TORCHO_LEAK_CONTEXT;
    process.env.TSPEC_LEAK_CONTEXT = 'secret-task-properties';
    process.env.TORCHO_LEAK_CONTEXT = 'secret-submit-json';
    try {
      const noInput = createScriptCriterion('probe.py');
      const noInputResult = await executeCriterionScript({
        changeDir,
        criterion: noInput,
        boundary: trustedBoundary,
      });
      expect(noInputResult.kind).toBe('verdict');
      if (noInputResult.kind !== 'verdict') return;
      expect(noInputResult.inputSha256).toBeNull();
      expect(JSON.parse(noInputResult.evidence)).toEqual({
        cwd: realWorktreeRoot,
        args: [],
        stdin: '',
        has_leak: false,
      });

      const inputObject = {
        enabled: false,
        empty: null,
        count: 0,
        note: '',
        label: '音频同步',
      };
      const withInput = createScriptCriterion('probe.py', { input: inputObject });
      const withInputResult = await executeCriterionScript({
        changeDir,
        criterion: withInput,
        boundary: trustedBoundary,
      });
      const expectedSerialized = JSON.stringify(inputObject);
      expect(withInputResult.kind).toBe('verdict');
      if (withInputResult.kind !== 'verdict') return;
      expect(withInputResult.inputSha256).toBe(sha256(Buffer.from(expectedSerialized, 'utf-8')));
      expect(JSON.parse(withInputResult.evidence)).toEqual({
        cwd: realWorktreeRoot,
        args: [],
        stdin: expectedSerialized,
        has_leak: false,
      });

      const emptyObjCriterion = createScriptCriterion('probe.py', { input: {} });
      const emptyObjResult = await executeCriterionScript({
        changeDir,
        criterion: emptyObjCriterion,
        boundary: trustedBoundary,
      });
      expect(emptyObjResult.kind).toBe('verdict');
      if (emptyObjResult.kind !== 'verdict') return;
      expect(emptyObjResult.inputSha256).toBe(sha256('{}'));
      expect(JSON.parse(emptyObjResult.evidence).stdin).toBe('{}');
    } finally {
      if (previousTs === undefined) delete process.env.TSPEC_LEAK_CONTEXT;
      else process.env.TSPEC_LEAK_CONTEXT = previousTs;
      if (previousTorcho === undefined) delete process.env.TORCHO_LEAK_CONTEXT;
      else process.env.TORCHO_LEAK_CONTEXT = previousTorcho;
    }
  });

  it('records missing required input keys as execution errors and keeps the Task in VERIFY without dispatching', async () => {
    await writeExecutableScript(
      changeDir,
      'require-key.py',
      [
        '#!/usr/bin/env python3',
        'import json, sys',
        'data = json.loads(sys.stdin.buffer.read().decode("utf-8"))',
        'if "limit_ms" not in data:',
        '    print("missing required key: limit_ms", file=sys.stderr)',
        '    sys.exit(2)',
        'print(json.dumps({"verdict": "pass", "evidence": "limit_ms present"}))',
        '',
      ].join('\n')
    );

    const added = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Requires limit_ms',
      body: 'Script enforces required key.',
      verifier: 'script:require-key.py',
      input: {},
    });
    const settled = await settleTaskCriterionScripts({
      content: added.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      changeDir,
      boundary: trustedBoundary,
    });

    expect(settled.criteriaResults[0]).toMatchObject({
      kind: 'execution_error',
      errorCode: 'script_nonzero_exit',
      exitCode: 2,
      criterionId: added.entry.id,
    });
    if (settled.criteriaResults[0].kind === 'execution_error') {
      expect(settled.criteriaResults[0].stderr).toContain('missing required key: limit_ms');
    }
    expect(settled.savedEvidences).toEqual([]);
    expect(settled.summary).toMatchObject({
      outcome: 'execution_blocked',
      taskState: 'VERIFY',
      dispatchVerifier: false,
      blockedCriterionIds: [added.entry.id],
      failedCriterionIds: [],
      passedCriterionIds: [],
      pendingJudgmentCriterionIds: [],
    });
  });

  it('preserves pass, fail, and review verdicts unchanged when exit code is 0 and diagnostics go to stderr', async () => {
    await writeExecutableScript(
      changeDir,
      'three-state.py',
      [
        '#!/usr/bin/env python3',
        'import json, sys',
        'data = json.loads(sys.stdin.buffer.read().decode("utf-8"))',
        'verdict = data["verdict"]',
        'print(f"warning: diagnostic progress for {verdict}", file=sys.stderr)',
        'print(json.dumps({"verdict": verdict, "evidence": f"Result {verdict}: [[file:reports/latest.org][record]]"}, ensure_ascii=False))',
        '',
      ].join('\n')
    );

    const first = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Pass check',
      body: 'Returns pass.',
      verifier: 'script:three-state.py',
      input: { verdict: 'pass' },
    });
    const second = addOrgTaskCriterion({
      content: first.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Review check',
      body: 'Returns review.',
      verifier: 'script:three-state.py',
      input: { verdict: 'review' },
    });
    const third = addOrgTaskCriterion({
      content: second.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Fail check',
      body: 'Returns fail.',
      verifier: 'script:three-state.py',
      input: { verdict: 'fail' },
    });

    const settled = await settleTaskCriterionScripts({
      content: third.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      changeDir,
      boundary: trustedBoundary,
      recordedAt: '2026-12-26T16:00:00.000Z',
    });

    expect(settled.criteriaResults.map((entry) => entry.kind)).toEqual([
      'verdict',
      'verdict',
      'verdict',
    ]);
    expect(settled.savedEvidences).toHaveLength(3);
    expect(settled.savedEvidences.map((entry) => [entry.criterionId, entry.verdict])).toEqual([
      [first.entry.id, 'pass'],
      [second.entry.id, 'review'],
      [third.entry.id, 'fail'],
    ]);
    for (const saved of settled.savedEvidences) {
      expect(saved.stderr).toContain(`warning: diagnostic progress for ${saved.verdict}`);
      expect(saved.scriptVersion).toMatch(/^[0-9a-f]{64}$/);
      expect(saved.inputSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(saved.evidenceId).toMatch(/^[0-9a-f-]{36}$/);
    }

    const doc = parseOrgTasksDocument(settled.content, 'tasks.org');
    expect(doc.tasks[0].task.evidenceEntries).toHaveLength(3);
    expect(doc.tasks[0].task.evidenceEntries[0]?.body).toContain('[[file:reports/latest.org][record]]');
    expect(settled.content).not.toContain(':RESULT:');
    expect(settled.content).not.toContain(':CRITERIA_ID:');
    expect(settled.summary).toMatchObject({
      outcome: 'failed',
      taskState: 'DOING',
      dispatchVerifier: false,
      passedCriterionIds: [first.entry.id],
      failedCriterionIds: [third.entry.id],
      pendingJudgmentCriterionIds: [],
    });
  });

  it('treats invalid outputs, timeouts, output overflows, and extra task/signing fields as execution errors', async () => {
    const cases: Array<{ name: string; source: string; expectedCode: string; timeoutMs?: number; maxOutputBytes?: number }> = [
      {
        name: 'empty.py',
        source: '#!/usr/bin/env python3\n',
        expectedCode: 'invalid_script_output',
      },
      {
        name: 'plain-text.py',
        source: '#!/usr/bin/env python3\nprint("not json")\n',
        expectedCode: 'invalid_script_output',
      },
      {
        name: 'two-objects.py',
        source: '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"a"}{"verdict":"fail","evidence":"b"}\')\n',
        expectedCode: 'invalid_script_output',
      },
      {
        name: 'dup-key.py',
        source: '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","verdict":"fail","evidence":"a"}\')\n',
        expectedCode: 'invalid_script_output',
      },
      {
        name: 'unknown-verdict.py',
        source: '#!/usr/bin/env python3\nprint(\'{"verdict":"PASS","evidence":"a"}\')\n',
        expectedCode: 'invalid_verdict',
      },
      {
        name: 'empty-evidence.py',
        source: '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"   "}\')\n',
        expectedCode: 'invalid_evidence',
      },
      {
        name: 'spoof-task.py',
        source: '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"ok","taskId":"other-task"}\')\n',
        expectedCode: 'unexpected_output_field',
      },
      {
        name: 'self-sign.py',
        source: '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"ok","recorder":"verifier","signature":"sig"}\')\n',
        expectedCode: 'unexpected_output_field',
      },
      {
        name: 'proto-key.py',
        source: '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"ok","__proto__":{"signed":true}}\')\n',
        expectedCode: 'unexpected_output_field',
      },
      {
        name: 'timeout.py',
        source: '#!/usr/bin/env python3\nimport time\ntime.sleep(5)\n',
        expectedCode: 'script_timeout',
        timeoutMs: 1_000,
      },
      {
        name: 'huge-output.py',
        source: '#!/usr/bin/env python3\nprint("x" * 2048)\n',
        expectedCode: 'script_output_limit_exceeded',
        maxOutputBytes: 512,
      },
    ];

    for (const testCase of cases) {
      await writeExecutableScript(changeDir, testCase.name, testCase.source);
      const criterion = createScriptCriterion(testCase.name);
      const result = await executeCriterionScript({
        changeDir,
        criterion,
        boundary: {
          ...trustedBoundary,
          timeoutMs: testCase.timeoutMs ?? trustedBoundary.timeoutMs,
          maxOutputBytes: testCase.maxOutputBytes,
        },
      });
      expect(result, testCase.name).toMatchObject({
        kind: 'execution_error',
        errorCode: testCase.expectedCode,
      });
    }

    expect(parseCriterionScriptOutput('["pass"]')).toMatchObject({
      ok: false,
      errorCode: 'invalid_script_output',
    });
    expect(parseCriterionScriptOutput('{"verdict":"pass","evidence":"ok","reason":"extra"}')).toMatchObject({
      ok: false,
      errorCode: 'unexpected_output_field',
    });
  });

  it('prioritizes effective fail over review, execution error, and intelligence without dispatching', async () => {
    await writeExecutableScript(
      changeDir,
      'verdict-fail.py',
      '#!/usr/bin/env python3\nprint(\'{"verdict":"fail","evidence":"failed"}\')\n'
    );
    await writeExecutableScript(
      changeDir,
      'verdict-review.py',
      '#!/usr/bin/env python3\nprint(\'{"verdict":"review","evidence":"needs review"}\')\n'
    );
    await writeExecutableScript(
      changeDir,
      'verdict-err.py',
      '#!/usr/bin/env python3\nimport sys\nsys.exit(3)\n'
    );

    const cFail = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Fail',
      body: 'Fails.',
      verifier: 'script:verdict-fail.py',
    });
    const cReview = addOrgTaskCriterion({
      content: cFail.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Review',
      body: 'Needs review.',
      verifier: 'script:verdict-review.py',
    });
    const cErr = addOrgTaskCriterion({
      content: cReview.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Error',
      body: 'Errors.',
      verifier: 'script:verdict-err.py',
    });
    const cIntel = addOrgTaskCriterion({
      content: cErr.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Intel',
      body: 'Human/agent judgment.',
      verifier: 'intelligence',
    });

    const settled = await settleTaskCriterionScripts({
      content: cIntel.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      changeDir,
      boundary: trustedBoundary,
    });
    expect(settled.summary).toMatchObject({
      outcome: 'failed',
      taskState: 'DOING',
      dispatchVerifier: false,
      failedCriterionIds: [cFail.entry.id],
      blockedCriterionIds: [cErr.entry.id],
      pendingJudgmentCriterionIds: [],
    });
  });

  it('blocks in VERIFY without dispatching when there is no fail and a script times out alongside review and intelligence', async () => {
    await writeExecutableScript(
      changeDir,
      'slow.py',
      '#!/usr/bin/env python3\nimport time\ntime.sleep(5)\n'
    );
    await writeExecutableScript(
      changeDir,
      'review.sh',
      '#!/bin/sh\nprintf \'%s\\n\' \'{"verdict":"review","evidence":"check manually"}\'\n'
    );

    const cSlow = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Slow',
      body: 'Times out.',
      verifier: 'script:slow.py',
    });
    const cReview = addOrgTaskCriterion({
      content: cSlow.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Review',
      body: 'Review.',
      verifier: 'script:review.sh',
    });
    const cIntel = addOrgTaskCriterion({
      content: cReview.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Intel',
      body: 'Intelligence.',
      verifier: 'intelligence',
    });

    const settled = await settleTaskCriterionScripts({
      content: cIntel.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      changeDir,
      boundary: { ...trustedBoundary, timeoutMs: 1_500 },
    });
    expect(settled.criteriaResults[0]).toMatchObject({
      kind: 'execution_error',
      errorCode: 'script_timeout',
      timedOut: true,
    });
    expect(settled.criteriaResults[1]).toMatchObject({
      kind: 'verdict',
      verdict: 'review',
    });
    expect(settled.summary).toMatchObject({
      outcome: 'execution_blocked',
      taskState: 'VERIFY',
      dispatchVerifier: false,
      failedCriterionIds: [],
      blockedCriterionIds: [cSlow.entry.id],
      pendingJudgmentCriterionIds: [],
    });
    expect(settled.savedEvidences.map((entry) => entry.criterionId)).toEqual([cReview.entry.id]);
  });

  it('refuses to auto-pass empty Criteria and keeps tasks.org unchanged', async () => {
    const raw = baseTasksContent();
    const settled = await settleTaskCriterionScripts({
      content: raw,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      changeDir,
      boundary: trustedBoundary,
    });
    expect(settled.content).toBe(raw);
    expect(settled.criteriaResults).toEqual([]);
    expect(settled.savedEvidences).toEqual([]);
    expect(settled.summary).toMatchObject({
      outcome: 'empty_criteria',
      taskState: 'VERIFY',
      dispatchVerifier: false,
    });
  });

  it('merges review and intelligence without passed scripts, auto-passes all-pass scripts, and rejects spoofed criterion IDs', async () => {
    await writeExecutableScript(
      changeDir,
      'pass.py',
      '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"ok"}\')\n'
    );
    await writeExecutableScript(
      changeDir,
      'review.py',
      '#!/usr/bin/env python3\nprint(\'{"verdict":"review","evidence":"look"}\')\n'
    );

    const pOnly = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Pass only',
      body: 'Passes.',
      verifier: 'script:pass.py',
    });
    const allPassed = await settleTaskCriterionScripts({
      content: pOnly.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      changeDir,
      boundary: trustedBoundary,
    });
    expect(allPassed.summary).toMatchObject({
      outcome: 'passed',
      taskState: 'DONE',
      dispatchVerifier: false,
      passedCriterionIds: [pOnly.entry.id],
      pendingJudgmentCriterionIds: [],
    });

    const withReview = addOrgTaskCriterion({
      content: pOnly.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Needs review',
      body: 'Review.',
      verifier: 'script:review.py',
    });
    const withIntel = addOrgTaskCriterion({
      content: withReview.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      title: 'Needs judgment',
      body: 'Judgment.',
      verifier: 'intelligence',
    });
    const awaiting = await settleTaskCriterionScripts({
      content: withIntel.content,
      sourcePath: 'tasks.org',
      taskId: 'task-script-1',
      changeDir,
      boundary: trustedBoundary,
    });
    expect(awaiting.summary).toMatchObject({
      outcome: 'awaiting_judgment',
      taskState: 'VERIFY',
      dispatchVerifier: true,
      passedCriterionIds: [pOnly.entry.id],
      pendingJudgmentCriterionIds: [withReview.entry.id, withIntel.entry.id],
    });

    const doc = parseOrgTasksDocument(withIntel.content, 'tasks.org');
    const criteria = doc.tasks[0].task.criteriaEntries;
    expect(() =>
      summarizeCriterionSettlement(criteria, [
        {
          kind: 'verdict',
          criterionId: '00000000-0000-4000-8000-000000000000',
          criterionSlug: 'other-task-criterion',
          scriptPath: 'pass.py',
          scriptVersion: '0'.repeat(64),
          inputSha256: null,
          verdict: 'pass',
          evidence: 'spoofed',
          stderr: '',
          exitCode: 0,
        },
      ])
    ).toThrow(/unknown Criterion/);
    expect(() =>
      summarizeCriterionSettlement(criteria, [awaiting.criteriaResults[0]])
    ).toThrow(/Missing script execution result/);
    expect(() =>
      summarizeCriterionSettlement(criteria, [
        awaiting.criteriaResults[0],
        awaiting.criteriaResults[0],
      ])
    ).toThrow(/Duplicate script result/);
    expect(() =>
      summarizeCriterionSettlement(criteria, [
        {
          kind: 'verdict',
          criterionId: withIntel.entry.id,
          criterionSlug: withIntel.entry.slug,
          scriptPath: 'pass.py',
          scriptVersion: '0'.repeat(64),
          inputSha256: null,
          verdict: 'pass',
          evidence: 'wrong verifier kind',
          stderr: '',
          exitCode: 0,
        },
      ])
    ).toThrow(/intelligence Criterion/);
  });
});
