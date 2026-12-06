import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { resolveRepoPath, TARGETS } from '../scripts/targeted-verify.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = process.cwd();
const scriptPath = path.join(projectRoot, 'scripts', 'targeted-verify.mjs');
const tempDirs: string[] = [];

const FIXED_TEST_FILES = [
  'test/commands/graph.test.ts',
  'test/core/org-task-graph-changes.test.ts',
  'test/core/org-task-graph-svg-sample.test.ts',
];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTargetTestFixtures(rootDir: string, files: string[] = FIXED_TEST_FILES): void {
  for (const rel of files) {
    const abs = path.resolve(rootDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, '// fixture test file\n', 'utf8');
  }
}

function createFakePnpmBin(workDir: string): string {
  const binDir = path.join(workDir, 'fake-bin');
  fs.mkdirSync(binDir, { recursive: true });

  const runnerPath = path.join(binDir, 'fake-pnpm.mjs');
  fs.writeFileSync(
    runnerPath,
    [
      'const args = process.argv.slice(2);',
      'const failPhase = process.env.FAKE_FAIL_PHASE || "";',
      'const isMatch = failPhase && (args[0] === failPhase || (args[0] === "run" && args[1] === failPhase) || (args[0] === "exec" && failPhase === "test"));',
      'setTimeout(() => {',
      '  if (isMatch) {',
      '    process.stderr.write(`simulated failure for ${failPhase}\\n`);',
      '    process.exit(2);',
      '  }',
      '  process.stdout.write(`ok ${args.join(" ")}\\n`);',
      '}, 15);',
      '',
    ].join('\n'),
    'utf8'
  );

  if (process.platform === 'win32') {
    const cmdShim = path.join(binDir, 'pnpm.cmd');
    fs.writeFileSync(cmdShim, `@echo off\r\n"${process.execPath}" "${runnerPath}" %*\r\n`, 'utf8');
  } else {
    const shShim = path.join(binDir, 'pnpm');
    fs.writeFileSync(shShim, `#!/bin/sh\nexec "${process.execPath}" "${runnerPath}" "$@"\n`, 'utf8');
    fs.chmodSync(shShim, 0o755);
  }
  return binDir;
}

function runCliSync(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    env,
  });
}

async function runCliAsync(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return execFileAsync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    env,
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('targeted-verify workflow contract', () => {
  const targetedRaw = fs.readFileSync(
    path.join(projectRoot, '.github', 'workflows', 'targeted-verify.yml'),
    'utf8'
  );
  const targeted = parse(targetedRaw) as Record<string, any>;
  const ci = parse(
    fs.readFileSync(path.join(projectRoot, '.github', 'workflows', 'ci.yml'), 'utf8')
  ) as Record<string, any>;

  it('triggers only on workflow_dispatch with read-only permissions and choice-only inputs', () => {
    expect(Object.keys(targeted.on)).toEqual(['workflow_dispatch']);
    expect(targeted.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(targeted.concurrency['cancel-in-progress']).toBe(false);
    expect(String(targeted.concurrency.group)).toContain('${{ inputs.target }}');
    expect(String(targeted.concurrency.group)).toContain('${{ inputs.cache_mode }}');

    const inputs = targeted.on.workflow_dispatch.inputs;
    expect(Object.keys(inputs).sort()).toEqual(['cache_mode', 'target']);
    for (const input of Object.values(inputs) as Array<Record<string, any>>) {
      expect(input.type).toBe('choice');
      expect(input.required).toBe(true);
      expect(Array.isArray(input.options)).toBe(true);
    }
    expect(inputs.target.default).toBe('windows-graph');
    expect(inputs.target.options).toEqual(['windows-graph']);
    expect(inputs.cache_mode.default).toBe('warm');
    expect(inputs.cache_mode.options).toEqual(['warm', 'cold']);
  });

  it('aligns pinned Action SHAs, Windows runner, pwsh, Node 22.20.0, and cache branches with ci.yml', () => {
    const job = targeted.jobs.targeted_verify;
    expect(job['runs-on']).toBe('windows-latest');
    expect(job.defaults.run.shell).toBe('pwsh');
    expect(job.env.VITEST_MAX_WORKERS).toBe('2');

    const ciUses = new Set<string>(
      (ci.jobs.test_matrix.steps as Array<Record<string, any>>)
        .map((step) => step.uses)
        .filter(Boolean)
    );
    const targetedSteps = job.steps as Array<Record<string, any>>;
    const targetedUses = targetedSteps.map((step) => step.uses).filter(Boolean);
    expect(targetedUses.length).toBeGreaterThanOrEqual(4);
    for (const actionRef of targetedUses) {
      expect(ciUses.has(actionRef), `Pinned action ${actionRef} must match ci.yml`).toBe(true);
    }

    const warmSetup = targetedSteps.find((s) => s.id === 'setup_node_warm');
    const coldSetup = targetedSteps.find((s) => s.id === 'setup_node_cold');
    expect(warmSetup?.if).toContain("inputs.cache_mode == 'warm'");
    expect(warmSetup?.with['node-version']).toBe('22.20.0');
    expect(warmSetup?.with.cache).toBe('pnpm');

    expect(coldSetup?.if).toContain("inputs.cache_mode == 'cold'");
    expect(coldSetup?.with['node-version']).toBe('22.20.0');
    expect(coldSetup?.with['package-manager-cache']).toBe(false);

    const finalizeStep = targetedSteps.find((s) => String(s.run || '').includes('finalize'));
    const uploadStep = targetedSteps.find((s) =>
      String(s.uses || '').startsWith('actions/upload-artifact@')
    );
    expect(finalizeStep?.if).toBe('always()');
    expect(uploadStep?.if).toBe('always()');
    expect(uploadStep?.with['retention-days']).toBe(14);
    expect(String(uploadStep?.with.name)).toContain('${{ inputs.target }}');
    expect(String(uploadStep?.with.name)).toContain('${{ inputs.cache_mode }}');
    expect(String(uploadStep?.with.name)).toContain('${{ github.run_id }}');
    expect(String(uploadStep?.with.name)).toContain('${{ github.run_attempt }}');
  });

  it('preserves existing full CI gates in ci.yml and uses only Node built-ins in targeted-verify.mjs', () => {
    expect(Object.keys(ci.on)).toEqual(['pull_request', 'merge_group', 'push', 'workflow_dispatch']);
    expect(ci.jobs.test_matrix).toBeDefined();
    expect(ci.jobs.docs).toBeDefined();
    expect(ci.jobs.test_pr_required).toBeDefined();
    const matrixLabels = (ci.jobs.test_matrix.strategy.matrix.include as Array<Record<string, any>>).map(
      (entry) => entry.label
    );
    expect(matrixLabels).toContain('windows-pwsh');
    expect(matrixLabels).toContain('linux-bash');
    expect(matrixLabels).toContain('macos-bash');

    const scriptSource = fs.readFileSync(scriptPath, 'utf8');
    const importMatches = [...scriptSource.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(importMatches.length).toBeGreaterThan(0);
    for (const specifier of importMatches) {
      expect(specifier.startsWith('node:'), `Expected built-in import, got ${specifier}`).toBe(true);
    }
    expect(Object.keys(TARGETS)).toEqual(['windows-graph']);
  });
});

describe('targeted-verify.mjs real subprocess execution', () => {
  it('rejects unknown targets with non-zero exit code without running phases', () => {
    const result = runCliSync(['preflight', '--target', 'unknown-target']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Unknown target');
    expect(result.stderr).toContain('windows-graph');
  });

  it('normalizes both Windows backslash and POSIX slash paths and fails fast on missing test files', () => {
    const workDir = createTempDir('tv-missing-');
    expect(resolveRepoPath(workDir, 'test\\commands\\graph.test.ts')).toBe(
      path.resolve(workDir, 'test', 'commands', 'graph.test.ts')
    );
    expect(resolveRepoPath(workDir, 'test/commands/graph.test.ts')).toBe(
      path.resolve(workDir, 'test', 'commands', 'graph.test.ts')
    );
    expect(() => resolveRepoPath(workDir, 'C:\\Windows\\System32\\cmd.exe')).toThrow();
    expect(() => resolveRepoPath(workDir, '../outside.test.ts')).toThrow();

    // Create only two of the three required files so one remains missing.
    createTargetTestFixtures(workDir, FIXED_TEST_FILES.slice(0, 2));
    const stateFile = path.join(workDir, 'state.json');
    const summaryFile = path.join(workDir, 'summary.md');

    const preflight = runCliSync([
      'preflight',
      '--target',
      'windows-graph',
      '--root',
      workDir,
      '--state',
      stateFile,
      '--cache-mode',
      'cold',
    ]);
    expect(preflight.status).not.toBe(0);
    expect(preflight.stderr).toContain('test/core/org-task-graph-svg-sample.test.ts');

    const finalize = runCliSync(['finalize', '--state', stateFile, '--summary-file', summaryFile]);
    expect(finalize.status).toBe(0);

    const evidence = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    expect(evidence.outcome).toBe('failed');
    expect(evidence.cacheMode).toBe('cold');
    expect(evidence.cacheHit).toBe('disabled');
    expect(evidence.missingFiles).toEqual(['test/core/org-task-graph-svg-sample.test.ts']);
    expect(evidence.phases.install.status).toBe('not_run');
    expect(evidence.phases.build.status).toBe('not_run');
    expect(evidence.phases.test.status).toBe('not_run');
  });

  it('executes full cold and warm runs and computes compare speedup', async () => {
    const workDir = createTempDir('tv-compare-');
    createTargetTestFixtures(workDir);
    const binDir = createFakePnpmBin(workDir);
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
      GITHUB_SHA: 'deadbeef1234',
      GITHUB_WORKFLOW: 'Targeted Verify',
      GITHUB_RUN_ID: '4242',
      GITHUB_RUN_ATTEMPT: '1',
      RUNNER_OS: 'Windows',
    };

    const coldState = path.join(workDir, 'cold.json');
    const coldSummary = path.join(workDir, 'cold-summary.md');
    expect(
      runCliSync(
        [
          'preflight',
          '--target',
          'windows-graph',
          '--root',
          workDir,
          '--state',
          coldState,
          '--cache-mode',
          'cold',
          '--job-started-ms',
          String(Date.now() - 30),
        ],
        baseEnv
      ).status
    ).toBe(0);
    for (const phase of ['install', 'build', 'test']) {
      expect(
        runCliSync(['run-phase', '--phase', phase, '--root', workDir, '--state', coldState], baseEnv)
          .status
      ).toBe(0);
    }
    expect(
      runCliSync(['finalize', '--state', coldState, '--summary-file', coldSummary], baseEnv).status
    ).toBe(0);

    const coldJson = JSON.parse(fs.readFileSync(coldState, 'utf8'));
    expect(coldJson.outcome).toBe('passed');
    expect(coldJson.commitSha).toBe('deadbeef1234');
    expect(coldJson.target).toBe('windows-graph');
    expect(coldJson.cacheMode).toBe('cold');
    expect(coldJson.cacheHit).toBe('disabled');
    expect(coldJson.testFiles).toEqual(FIXED_TEST_FILES);
    expect(coldJson.phases.queue.durationMs).toBeNull();
    expect(coldJson.phases.setup.durationMs).toBeGreaterThan(0);
    expect(coldJson.phases.install.durationMs).toBeGreaterThan(0);
    expect(coldJson.phases.build.durationMs).toBeGreaterThan(0);
    expect(coldJson.phases.test.durationMs).toBeGreaterThan(0);
    const coldSummaryText = fs.readFileSync(coldSummary, 'utf8');
    expect(coldSummaryText).toContain('does NOT replace full CI gates');
    expect(coldSummaryText).toContain('windows-graph');

    const warmState = path.join(workDir, 'warm.json');
    expect(
      runCliSync(
        [
          'preflight',
          '--target',
          'windows-graph',
          '--root',
          workDir,
          '--state',
          warmState,
          '--cache-mode',
          'warm',
          '--cache-hit',
          'true',
          '--job-started-ms',
          String(Date.now() - 15),
        ],
        baseEnv
      ).status
    ).toBe(0);
    for (const phase of ['install', 'build', 'test']) {
      expect(
        runCliSync(['run-phase', '--phase', phase, '--root', workDir, '--state', warmState], baseEnv)
          .status
      ).toBe(0);
    }
    expect(runCliSync(['finalize', '--state', warmState], baseEnv).status).toBe(0);

    const warmJson = JSON.parse(fs.readFileSync(warmState, 'utf8'));
    expect(warmJson.outcome).toBe('passed');
    expect(warmJson.cacheMode).toBe('warm');
    expect(warmJson.cacheHit).toBe(true);

    const compareRes = runCliSync([
      'compare',
      '--baseline-ms',
      '850000',
      '--cold',
      coldState,
      '--warm',
      warmState,
    ]);
    expect(compareRes.status).toBe(0);
    const comparison = JSON.parse(compareRes.stdout);
    expect(comparison.baselineMs).toBe(850000);
    expect(comparison.targetSpeedupRange).toEqual({
      min: 10,
      max: 20,
      unit: 'x',
      role: 'measurement_target',
      guaranteed: false,
    });
    expect(comparison.cold.speedupVsBaseline).toBeGreaterThan(1);
    expect(comparison.warm.speedupVsBaseline).toBeGreaterThan(1);
    expect(comparison.phaseDiffsMs.install).toBeDefined();
  }, 25_000);

  it('queries GitHub API for queue/job metadata and avoids faking 0 on non-2xx errors', async () => {
    const workDir = createTempDir('tv-gh-api-');
    createTargetTestFixtures(workDir);
    const runCreatedMs = Date.now() - 5_000;
    const runCreatedIso = new Date(runCreatedMs).toISOString();
    const jobStartedMs = runCreatedMs + 1_200;

    const server = http.createServer((req, res) => {
      if (req.url === '/repos/org/repo/actions/runs/4242') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            name: 'Targeted Verify',
            html_url: 'https://github.example.invalid/org/repo/actions/runs/4242',
            created_at: runCreatedIso,
          })
        );
      } else if (req.url?.startsWith('/repos/org/repo/actions/runs/4242/attempts/1/jobs')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jobs: [
              {
                id: 987654,
                name: 'Targeted Verify (windows-graph, warm)',
                html_url: 'https://github.example.invalid/org/repo/actions/runs/4242/job/987654',
                runner_name: 'win-runner-1',
              },
            ],
          })
        );
      } else {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Forbidden' }));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const apiUrl = `http://127.0.0.1:${port}`;
    const env = { ...process.env, RUNNER_NAME: 'win-runner-1' };

    try {
      const okState = path.join(workDir, 'ok-api.json');
      await runCliAsync(
        [
          'preflight',
          '--target',
          'windows-graph',
          '--root',
          workDir,
          '--state',
          okState,
          '--cache-mode',
          'warm',
          '--cache-hit',
          'true',
          '--job-started-ms',
          String(jobStartedMs),
          '--github-api',
          '--api-url',
          apiUrl,
          '--github-token',
          'test-token',
          '--repository',
          'org/repo',
          '--run-id',
          '4242',
          '--run-attempt',
          '1',
        ],
        env
      );
      const okJson = JSON.parse(fs.readFileSync(okState, 'utf8'));
      expect(okJson.job.id).toBe(987654);
      expect(okJson.phases.queue.status).toBe('passed');
      expect(okJson.phases.queue.durationMs).toBe(1200);

      const errState = path.join(workDir, 'err-api.json');
      await runCliAsync(
        [
          'preflight',
          '--target',
          'windows-graph',
          '--root',
          workDir,
          '--state',
          errState,
          '--cache-mode',
          'warm',
          '--cache-hit',
          'false',
          '--github-api',
          '--api-url',
          apiUrl,
          '--github-token',
          'test-token',
          '--repository',
          'org/repo',
          '--run-id',
          '9999',
        ],
        env
      );
      const errJson = JSON.parse(fs.readFileSync(errState, 'utf8'));
      expect(errJson.phases.queue.status).toBe('unavailable');
      expect(errJson.phases.queue.durationMs).toBeNull();
      expect(String(errJson.phases.queue.error)).toContain('403');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 15_000);

  it('preserves partial evidence and marks unexecuted phases as not_run when build fails', () => {
    const workDir = createTempDir('tv-fail-');
    createTargetTestFixtures(workDir);
    const binDir = createFakePnpmBin(workDir);
    const failEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
      FAKE_FAIL_PHASE: 'build',
    };
    const failState = path.join(workDir, 'fail.json');
    const failSummary = path.join(workDir, 'fail-summary.md');

    expect(
      runCliSync(
        [
          'preflight',
          '--target',
          'windows-graph',
          '--root',
          workDir,
          '--state',
          failState,
          '--cache-mode',
          'warm',
          '--cache-hit',
          'false',
        ],
        failEnv
      ).status
    ).toBe(0);
    expect(
      runCliSync(['run-phase', '--phase', 'install', '--root', workDir, '--state', failState], failEnv)
        .status
    ).toBe(0);
    const buildFail = runCliSync(
      ['run-phase', '--phase', 'build', '--root', workDir, '--state', failState],
      failEnv
    );
    expect(buildFail.status).toBe(2);
    expect(
      runCliSync(['finalize', '--state', failState, '--summary-file', failSummary], failEnv).status
    ).toBe(0);

    const failJson = JSON.parse(fs.readFileSync(failState, 'utf8'));
    expect(failJson.outcome).toBe('failed');
    expect(failJson.phases.install.status).toBe('passed');
    expect(failJson.phases.build.status).toBe('failed');
    expect(failJson.phases.build.exitCode).toBe(2);
    expect(failJson.phases.test.status).toBe('not_run');
    expect(failJson.phases.test.durationMs).toBeNull();
  }, 15_000);
});
