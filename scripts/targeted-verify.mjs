#!/usr/bin/env node

/**
 * Cross-platform targeted CI verification runner, evidence recorder, and
 * cold/warm benchmark comparator.
 *
 * Uses only Node.js built-in modules so `preflight` can run before `pnpm install`.
 */

import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { arch, platform, release } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

export const NON_AUTHORITATIVE_NOTICE =
  'Targeted verification provides fast feedback only and does NOT replace full CI gates (PR, merge group, main push, or release).';

export const TARGET_SPEEDUP_RANGE = Object.freeze({
  min: 10,
  max: 20,
  unit: 'x',
  role: 'measurement_target',
  guaranteed: false,
});

export const TARGETS = Object.freeze({
  'windows-graph': Object.freeze({
    name: 'windows-graph',
    os: 'windows-latest',
    shell: 'pwsh',
    nodeVersion: '22.20.0',
    vitestWorkers: 2,
    installCommand: Object.freeze(['pnpm', 'install', '--frozen-lockfile']),
    buildCommand: Object.freeze(['pnpm', 'run', 'build']),
    testFiles: Object.freeze([
      'test/commands/graph.test.ts',
      'test/core/org-task-graph-changes.test.ts',
      'test/core/org-task-graph-svg-sample.test.ts',
    ]),
  }),
});

const EXECUTION_PHASE_ORDER = Object.freeze(['install', 'build', 'test']);
const ALL_PHASES = Object.freeze(['queue', 'setup', 'install', 'build', 'test']);
const DEFAULT_STATE_FILENAME = 'targeted-verify-state.json';

function roundMs(value) {
  return Number(Math.max(0, value).toFixed(2));
}

function roundRatio(numerator, denominator) {
  if (typeof numerator !== 'number' || typeof denominator !== 'number') return null;
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  return Number((numerator / denominator).toFixed(2));
}

export function getTargetConfig(targetName) {
  if (typeof targetName !== 'string' || !Object.hasOwn(TARGETS, targetName)) {
    const allowed = Object.keys(TARGETS).join(', ');
    throw new Error(`Unknown target "${String(targetName ?? '')}". Allowed targets: ${allowed}`);
  }
  return TARGETS[targetName];
}

export function getPhaseCommand(target, phase) {
  if (phase === 'install') return [...target.installCommand];
  if (phase === 'build') return [...target.buildCommand];
  if (phase === 'test') return ['pnpm', 'exec', 'vitest', 'run', ...target.testFiles];
  throw new Error(`Unknown execution phase "${String(phase)}". Expected one of: ${EXECUTION_PHASE_ORDER.join(', ')}`);
}

export function resolveRepoPath(rootDir, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.trim() === '') {
    throw new Error('Relative path must be a non-empty string.');
  }
  if (path.isAbsolute(relativePath) || /^[a-zA-Z]:[\\/]/.test(relativePath)) {
    throw new Error(`Disallowed absolute path: ${relativePath}`);
  }
  const segments = relativePath.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error(`Disallowed path traversal segment in: ${relativePath}`);
  }
  return path.resolve(rootDir, ...segments);
}

export function validateTargetFiles(rootDir, testFiles) {
  const resolvedFiles = [];
  const missingFiles = [];
  for (const relativePath of testFiles) {
    const resolvedPath = resolveRepoPath(rootDir, relativePath);
    const entry = { relativePath, resolvedPath };
    resolvedFiles.push(entry);
    let isFile = false;
    if (existsSync(resolvedPath)) {
      try {
        isFile = statSync(resolvedPath).isFile();
      } catch {
        isFile = false;
      }
    }
    if (!isFile) {
      missingFiles.push(entry);
    }
  }
  return { resolvedFiles, missingFiles };
}

function normalizeCacheMode(rawMode) {
  const mode = rawMode ?? 'warm';
  if (mode !== 'warm' && mode !== 'cold') {
    throw new Error(`Invalid cache mode "${String(mode)}". Expected "warm" or "cold".`);
  }
  return mode;
}

function normalizeCacheHit(cacheMode, rawCacheHit) {
  if (cacheMode === 'cold') {
    if (rawCacheHit === 'true' || rawCacheHit === true) {
      throw new Error('Cache hit cannot be true when cache mode is "cold".');
    }
    return 'disabled';
  }
  if (rawCacheHit === undefined) return null;
  if (rawCacheHit === true || rawCacheHit === 'true') return true;
  if (rawCacheHit === false || rawCacheHit === 'false' || rawCacheHit === '') return false;
  if (rawCacheHit === 'disabled') return 'disabled';
  throw new Error(`Invalid cache hit value "${String(rawCacheHit)}". Expected true, false, or disabled.`);
}

function parseOptionalEpochMs(rawValue, label) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return null;
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${label} timestamp "${String(rawValue)}": expected positive epoch milliseconds.`);
  }
  return parsed;
}

function resolveGitCommitSha(rootDir) {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    const res = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (res.status === 0 && res.stdout) {
      return res.stdout.trim() || null;
    }
  } catch {
    // Not a git repository or git unavailable.
  }
  return null;
}

function resolveWindowsExecutable(command) {
  if (path.isAbsolute(command) || command.includes('\\') || command.includes('/')) {
    return command;
  }
  const pathEnv = process.env.PATH || process.env.Path || '';
  const pathDirs = pathEnv.split(path.delimiter).filter(Boolean);
  const pathExts = (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean);
  const hasExt = /\.[a-zA-Z0-9]+$/.test(command);
  const candidates = hasExt ? [command] : pathExts.map((ext) => `${command}${ext.toLowerCase()}`);

  for (const dir of pathDirs) {
    for (const candidate of candidates) {
      const fullPath = path.join(dir, candidate);
      if (existsSync(fullPath)) {
        try {
          if (statSync(fullPath).isFile()) return fullPath;
        } catch {
          // Ignore unreadable entries.
        }
      }
    }
  }
  return command;
}

function runFixedCommand(commandArgs, { cwd, env }) {
  const [command, ...args] = commandArgs;
  if (process.platform === 'win32') {
    const resolved = resolveWindowsExecutable(command);
    if (resolved.toLowerCase().endsWith('.exe')) {
      return spawnSync(resolved, args, { cwd, env, stdio: 'inherit' });
    }
    const comspec = process.env.ComSpec || 'cmd.exe';
    return spawnSync(comspec, ['/d', '/c', resolved, ...args], {
      cwd,
      env,
      stdio: 'inherit',
    });
  }
  return spawnSync(command, args, { cwd, env, stdio: 'inherit' });
}

async function fetchGitHubQueueMetadata({
  jobStartedMs,
  finishedAtMs,
  jobName,
  token,
  repository,
  runId,
  runAttempt,
  apiUrl,
}) {
  const baseApiUrl = (apiUrl || process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const authToken = token || process.env.GITHUB_TOKEN || '';
  const repo = repository || process.env.GITHUB_REPOSITORY || '';
  const id = runId || process.env.GITHUB_RUN_ID || '';
  const attempt = runAttempt || process.env.GITHUB_RUN_ATTEMPT || '1';
  const expectedJobName = jobName || process.env.GITHUB_JOB || '';
  const runnerName = process.env.RUNNER_NAME || '';

  if (!authToken || !repo || !id) {
    return {
      phase: {
        status: 'unavailable',
        durationMs: null,
        startedAt: null,
        finishedAt: new Date(finishedAtMs).toISOString(),
        source: 'github-api',
        error: 'Missing GITHUB_TOKEN, GITHUB_REPOSITORY, or GITHUB_RUN_ID for GitHub API lookup.',
      },
      workflowMeta: {},
      jobMeta: {},
    };
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${authToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'openspec-targeted-verify',
  };

  try {
    const runRes = await fetch(`${baseApiUrl}/repos/${repo}/actions/runs/${id}`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!runRes.ok) {
      throw new Error(`GitHub API run lookup failed with HTTP ${runRes.status} ${runRes.statusText}`);
    }
    const runData = await runRes.json();

    const jobsRes = await fetch(
      `${baseApiUrl}/repos/${repo}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`,
      {
        headers,
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (!jobsRes.ok) {
      throw new Error(`GitHub API jobs lookup failed with HTTP ${jobsRes.status} ${jobsRes.statusText}`);
    }
    const jobsData = await jobsRes.json();
    const jobs = Array.isArray(jobsData.jobs) ? jobsData.jobs : [];
    const matchedJob =
      jobs.find((job) => runnerName && job.runner_name === runnerName) ||
      jobs.find((job) => expectedJobName && job.name === expectedJobName) ||
      (jobs.length === 1 ? jobs[0] : null);

    const runCreatedMs = Date.parse(runData.created_at);
    const jobStartBoundaryMs =
      jobStartedMs ?? (matchedJob?.started_at ? Date.parse(matchedJob.started_at) : null);

    let queueDurationMs = null;
    if (Number.isFinite(runCreatedMs) && Number.isFinite(jobStartBoundaryMs)) {
      queueDurationMs = roundMs(Math.max(0, jobStartBoundaryMs - runCreatedMs));
    }

    return {
      phase: {
        status: queueDurationMs !== null ? 'passed' : 'unavailable',
        durationMs: queueDurationMs,
        startedAt: runData.created_at || null,
        finishedAt:
          jobStartBoundaryMs !== null && Number.isFinite(jobStartBoundaryMs)
            ? new Date(jobStartBoundaryMs).toISOString()
            : null,
        source: 'github-api',
        error: queueDurationMs !== null ? null : 'Could not determine run created_at or job start timestamp.',
      },
      workflowMeta: {
        name: runData.name || process.env.GITHUB_WORKFLOW || null,
        runUrl: runData.html_url || null,
      },
      jobMeta: {
        id: matchedJob?.id ?? null,
        name: matchedJob?.name || expectedJobName || null,
        url: matchedJob?.html_url || null,
      },
    };
  } catch (err) {
    return {
      phase: {
        status: 'unavailable',
        durationMs: null,
        startedAt: null,
        finishedAt: null,
        source: 'github-api',
        error: err instanceof Error ? err.message : String(err),
      },
      workflowMeta: {},
      jobMeta: {},
    };
  }
}

function defaultRunUrl() {
  const server = process.env.GITHUB_SERVER_URL;
  const repo = process.env.GITHUB_REPOSITORY;
  const runId = process.env.GITHUB_RUN_ID;
  if (server && repo && runId) {
    return `${server.replace(/\/+$/, '')}/${repo}/actions/runs/${runId}`;
  }
  return null;
}

function writeJsonFile(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function readJsonFile(filePath, label) {
  if (!existsSync(filePath)) {
    throw new Error(`${label} file does not exist: ${filePath}`);
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse ${label} JSON at ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function createInitialPhases(target, queuePhase, setupPhase) {
  const phases = {
    queue: queuePhase,
    setup: setupPhase,
  };
  for (const phaseName of EXECUTION_PHASE_ORDER) {
    phases[phaseName] = {
      status: 'not_run',
      command: getPhaseCommand(target, phaseName),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      exitCode: null,
      signal: null,
      error: null,
    };
  }
  return phases;
}

export function computeTotals(phases) {
  const queueMs = typeof phases?.queue?.durationMs === 'number' ? phases.queue.durationMs : null;
  const setupMs = typeof phases?.setup?.durationMs === 'number' ? phases.setup.durationMs : null;
  const installMs = typeof phases?.install?.durationMs === 'number' ? phases.install.durationMs : null;
  const buildMs = typeof phases?.build?.durationMs === 'number' ? phases.build.durationMs : null;
  const testMs = typeof phases?.test?.durationMs === 'number' ? phases.test.durationMs : null;

  const executionDurations = [setupMs, installMs, buildMs, testMs].filter((v) => typeof v === 'number');
  const executionMs =
    executionDurations.length > 0
      ? roundMs(executionDurations.reduce((sum, value) => sum + value, 0))
      : null;

  const totalWithQueueMs =
    executionMs !== null && queueMs !== null ? roundMs(executionMs + queueMs) : null;

  return {
    queueMs,
    setupMs,
    installMs,
    buildMs,
    testMs,
    executionMs,
    totalWithQueueMs,
  };
}

export function renderMarkdownSummary(evidence) {
  const lines = [];
  const outcomeBadge = evidence.outcome === 'passed' ? 'PASSED' : 'FAILED';
  lines.push(`## Targeted Verification: \`${evidence.target}\` (${outcomeBadge})`);
  lines.push('');
  lines.push(`> **Notice:** ${evidence.disclaimer}`);
  lines.push('');
  lines.push('| Field | Value |');
  lines.push('| --- | --- |');
  lines.push(`| Target | \`${evidence.target}\` |`);
  lines.push(`| Outcome | \`${evidence.outcome}\` |`);
  lines.push(`| Commit SHA | \`${evidence.commitSha || 'N/A'}\` |`);
  lines.push(
    `| Workflow / Run | ${evidence.workflow?.name || 'N/A'} (${evidence.workflow?.runUrl ? `[${evidence.workflow?.runId || 'run'}](${evidence.workflow.runUrl})` : evidence.workflow?.runId || 'local'}) |`
  );
  lines.push(
    `| Job | ${evidence.job?.url ? `[${evidence.job?.id ?? evidence.job?.name ?? 'job'}](${evidence.job.url})` : String(evidence.job?.id ?? evidence.job?.name ?? 'local')} |`
  );
  lines.push(
    `| OS / Node | \`${evidence.os?.runnerOs || evidence.os?.platform || 'unknown'}\` (\`${evidence.os?.platform}/${evidence.os?.arch}\`), Node \`${evidence.nodeVersion}\` |`
  );
  lines.push(`| Cache | mode=\`${evidence.cacheMode}\`, hit=\`${String(evidence.cacheHit)}\` |`);
  lines.push('');

  if (Array.isArray(evidence.missingFiles) && evidence.missingFiles.length > 0) {
    lines.push('### Missing Test Files');
    for (const missing of evidence.missingFiles) {
      lines.push(`- \`${missing}\``);
    }
    lines.push('');
  }

  lines.push('### Phase Timings');
  lines.push('');
  lines.push('| Phase | Status | Duration (ms) | Exit Code | Notes |');
  lines.push('| --- | --- | ---: | ---: | --- |');
  for (const phaseName of ALL_PHASES) {
    const phase = evidence.phases?.[phaseName] || { status: 'not_run' };
    const duration = typeof phase.durationMs === 'number' ? String(phase.durationMs) : 'N/A';
    const exitCode = phase.exitCode !== null && phase.exitCode !== undefined ? String(phase.exitCode) : 'N/A';
    const note = phase.error ? phase.error.replace(/\|/g, '\\|') : '';
    lines.push(`| \`${phaseName}\` | \`${phase.status}\` | ${duration} | ${exitCode} | ${note} |`);
  }
  lines.push('');
  lines.push(`- Execution total (setup + install + build + test): \`${evidence.totals?.executionMs ?? 'N/A'} ms\``);
  lines.push(`- Total with queue: \`${evidence.totals?.totalWithQueueMs ?? 'N/A'} ms\``);
  lines.push('');
  lines.push('### Executed Commands & Fixed Test List');
  lines.push('');
  lines.push(`- Install: \`${(evidence.commands?.install || []).join(' ')}\``);
  lines.push(`- Build: \`${(evidence.commands?.build || []).join(' ')}\``);
  lines.push(`- Test: \`${(evidence.commands?.test || []).join(' ')}\``);
  lines.push('- Test files:');
  for (const file of evidence.testFiles || []) {
    lines.push(`  - \`${file}\``);
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

export function compareEvidence({ baselineMs, coldEvidence, warmEvidence }) {
  if (!Number.isFinite(baselineMs) || baselineMs <= 0) {
    throw new Error(`Invalid --baseline-ms "${String(baselineMs)}": expected a positive number.`);
  }

  const coldTotals = computeTotals(coldEvidence?.phases || {});
  const warmTotals = computeTotals(warmEvidence?.phases || {});

  const coldExecutionMs =
    typeof coldEvidence?.totals?.executionMs === 'number'
      ? coldEvidence.totals.executionMs
      : coldTotals.executionMs;
  const warmExecutionMs =
    typeof warmEvidence?.totals?.executionMs === 'number'
      ? warmEvidence.totals.executionMs
      : warmTotals.executionMs;

  if (typeof coldExecutionMs !== 'number' || coldExecutionMs < 0) {
    throw new Error('Cold evidence does not contain valid phase durations.');
  }
  if (typeof warmExecutionMs !== 'number' || warmExecutionMs < 0) {
    throw new Error('Warm evidence does not contain valid phase durations.');
  }

  const coldSpeedup = roundRatio(baselineMs, coldExecutionMs);
  const warmSpeedup = roundRatio(baselineMs, warmExecutionMs);
  const warmVsColdSpeedup = roundRatio(coldExecutionMs, warmExecutionMs);

  const phaseDiffsMs = {};
  for (const phaseName of ALL_PHASES) {
    const coldMs =
      typeof coldEvidence?.phases?.[phaseName]?.durationMs === 'number'
        ? coldEvidence.phases[phaseName].durationMs
        : null;
    const warmMs =
      typeof warmEvidence?.phases?.[phaseName]?.durationMs === 'number'
        ? warmEvidence.phases[phaseName].durationMs
        : null;
    phaseDiffsMs[phaseName] = {
      coldMs,
      warmMs,
      savedMs: coldMs !== null && warmMs !== null ? Number((coldMs - warmMs).toFixed(2)) : null,
    };
  }

  return {
    baselineMs,
    targetSpeedupRange: TARGET_SPEEDUP_RANGE,
    cold: {
      target: coldEvidence?.target ?? null,
      commitSha: coldEvidence?.commitSha ?? null,
      outcome: coldEvidence?.outcome ?? null,
      cacheMode: coldEvidence?.cacheMode ?? null,
      cacheHit: coldEvidence?.cacheHit ?? null,
      executionMs: coldExecutionMs,
      totalWithQueueMs: coldTotals.totalWithQueueMs,
      speedupVsBaseline: coldSpeedup,
      savedMsVsBaseline: Number((baselineMs - coldExecutionMs).toFixed(2)),
      withinTargetRange:
        coldSpeedup !== null &&
        coldSpeedup >= TARGET_SPEEDUP_RANGE.min &&
        coldSpeedup <= TARGET_SPEEDUP_RANGE.max,
      meetsMinTarget: coldSpeedup !== null && coldSpeedup >= TARGET_SPEEDUP_RANGE.min,
    },
    warm: {
      target: warmEvidence?.target ?? null,
      commitSha: warmEvidence?.commitSha ?? null,
      outcome: warmEvidence?.outcome ?? null,
      cacheMode: warmEvidence?.cacheMode ?? null,
      cacheHit: warmEvidence?.cacheHit ?? null,
      executionMs: warmExecutionMs,
      totalWithQueueMs: warmTotals.totalWithQueueMs,
      speedupVsBaseline: warmSpeedup,
      savedMsVsBaseline: Number((baselineMs - warmExecutionMs).toFixed(2)),
      speedupVsCold: warmVsColdSpeedup,
      savedMsVsCold: Number((coldExecutionMs - warmExecutionMs).toFixed(2)),
      withinTargetRange:
        warmSpeedup !== null &&
        warmSpeedup >= TARGET_SPEEDUP_RANGE.min &&
        warmSpeedup <= TARGET_SPEEDUP_RANGE.max,
      meetsMinTarget: warmSpeedup !== null && warmSpeedup >= TARGET_SPEEDUP_RANGE.min,
    },
    phaseDiffsMs,
    note: 'Speedup ratios are calculated from recorded phase durations. The 10x-20x range is a measurement target only, not a guarantee or pass/fail gate.',
    disclaimer: NON_AUTHORITATIVE_NOTICE,
  };
}

function parseCliArgs(argv, allowedValueFlags, allowedBooleanFlags) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument "${token}".`);
    }
    const eqIndex = token.indexOf('=');
    const rawKey = eqIndex >= 0 ? token.slice(2, eqIndex) : token.slice(2);
    if (allowedBooleanFlags.has(rawKey)) {
      if (eqIndex >= 0) {
        const val = token.slice(eqIndex + 1);
        if (val !== 'true' && val !== 'false') {
          throw new Error(`Flag --${rawKey} is boolean and does not accept "${val}".`);
        }
        options[rawKey] = val === 'true';
      } else {
        options[rawKey] = true;
      }
      continue;
    }
    if (allowedValueFlags.has(rawKey)) {
      let value;
      if (eqIndex >= 0) {
        value = token.slice(eqIndex + 1);
      } else {
        if (i + 1 >= argv.length) {
          throw new Error(`Missing value for --${rawKey}.`);
        }
        value = argv[++i];
      }
      options[rawKey] = value;
      continue;
    }
    throw new Error(`Unknown option --${rawKey}.`);
  }
  return options;
}

async function handlePreflight(argv) {
  const options = parseCliArgs(
    argv,
    new Set([
      'target',
      'state',
      'root',
      'cache-mode',
      'cache-hit',
      'job-started-ms',
      'job-name',
      'github-token',
      'repository',
      'run-id',
      'run-attempt',
      'api-url',
    ]),
    new Set(['github-api'])
  );

  const target = getTargetConfig(options.target);
  const rootDir = path.resolve(options.root || process.cwd());
  const statePath = path.resolve(rootDir, options.state || DEFAULT_STATE_FILENAME);
  const cacheMode = normalizeCacheMode(options['cache-mode'] || process.env.CACHE_MODE);
  const cacheHit = normalizeCacheHit(cacheMode, options['cache-hit']);
  const jobStartedMs = parseOptionalEpochMs(
    options['job-started-ms'] ?? process.env.JOB_STARTED_MS,
    'job-started-ms'
  );
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let queuePhase = {
    status: 'not_recorded',
    durationMs: null,
    startedAt: null,
    finishedAt: null,
    source: 'local',
    error: null,
  };
  let workflowMeta = {
    name: process.env.GITHUB_WORKFLOW || null,
    runId: options['run-id'] || process.env.GITHUB_RUN_ID || null,
    runAttempt: options['run-attempt'] || process.env.GITHUB_RUN_ATTEMPT || null,
    runUrl: defaultRunUrl(),
  };
  let jobMeta = {
    id: null,
    name: options['job-name'] || process.env.GITHUB_JOB || null,
    url: null,
    runnerOs: process.env.RUNNER_OS || null,
  };

  if (options['github-api']) {
    const apiResult = await fetchGitHubQueueMetadata({
      jobStartedMs,
      finishedAtMs: nowMs,
      jobName: options['job-name'],
      token: options['github-token'],
      repository: options.repository,
      runId: options['run-id'],
      runAttempt: options['run-attempt'],
      apiUrl: options['api-url'],
    });
    queuePhase = apiResult.phase;
    workflowMeta = { ...workflowMeta, ...apiResult.workflowMeta };
    jobMeta = { ...jobMeta, ...apiResult.jobMeta };
    if (queuePhase.error) {
      console.warn(`Warning: ${queuePhase.error}`);
    }
  }

  const { missingFiles } = validateTargetFiles(rootDir, target.testFiles);
  const missingRelativePaths = missingFiles.map((entry) => entry.relativePath);
  const setupDurationMs = jobStartedMs !== null ? roundMs(Math.max(0, nowMs - jobStartedMs)) : null;

  const setupPhase = {
    status: missingFiles.length === 0 ? 'passed' : 'failed',
    durationMs: setupDurationMs,
    startedAt: jobStartedMs !== null ? new Date(jobStartedMs).toISOString() : null,
    finishedAt: nowIso,
    error:
      missingFiles.length === 0
        ? null
        : `Missing ${missingFiles.length} required test file(s): ${missingRelativePaths.join(', ')}`,
  };

  const state = {
    schemaVersion: 1,
    target: target.name,
    targetConfig: {
      name: target.name,
      os: target.os,
      shell: target.shell,
      nodeVersion: target.nodeVersion,
      vitestWorkers: target.vitestWorkers,
    },
    rootDir,
    outcome: missingFiles.length === 0 ? 'in_progress' : 'failed',
    disclaimer: NON_AUTHORITATIVE_NOTICE,
    commitSha: resolveGitCommitSha(rootDir),
    ref: process.env.GITHUB_REF || null,
    workflow: workflowMeta,
    job: jobMeta,
    os: {
      runnerOs: process.env.RUNNER_OS || null,
      platform: platform(),
      arch: arch(),
      release: release(),
    },
    nodeVersion: process.version,
    cacheMode,
    cacheHit,
    commands: {
      install: getPhaseCommand(target, 'install'),
      build: getPhaseCommand(target, 'build'),
      test: getPhaseCommand(target, 'test'),
    },
    testFiles: [...target.testFiles],
    missingFiles: missingRelativePaths,
    error: setupPhase.error,
    phases: createInitialPhases(target, queuePhase, setupPhase),
    totals: null,
    createdAt: nowIso,
    finalizedAt: null,
  };
  state.totals = computeTotals(state.phases);

  writeJsonFile(statePath, state);

  if (missingFiles.length > 0) {
    console.error(`Preflight failed for target "${target.name}". Missing required test files:`);
    for (const entry of missingFiles) {
      console.error(`  - ${entry.relativePath} (${entry.resolvedPath})`);
    }
    return 1;
  }

  console.log(
    `Preflight passed for target "${target.name}" (${target.testFiles.length} test files verified, cacheMode=${cacheMode}, cacheHit=${String(cacheHit)}).`
  );
  return 0;
}

function handleRunPhase(argv) {
  const options = parseCliArgs(
    argv,
    new Set(['phase', 'state', 'target', 'root']),
    new Set()
  );

  const phaseName = options.phase;
  if (!EXECUTION_PHASE_ORDER.includes(phaseName)) {
    throw new Error(
      `Invalid --phase "${String(phaseName ?? '')}". Allowed phases: ${EXECUTION_PHASE_ORDER.join(', ')}`
    );
  }

  const statePath = path.resolve(options.root || process.cwd(), options.state || DEFAULT_STATE_FILENAME);
  const state = readJsonFile(statePath, 'state');
  const target = getTargetConfig(options.target || state.target);
  if (options.target && options.target !== state.target) {
    throw new Error(`Target mismatch: state is "${state.target}", flag specified "${options.target}".`);
  }

  const rootDir = path.resolve(options.root || state.rootDir || process.cwd());
  if (Array.isArray(state.missingFiles) && state.missingFiles.length > 0) {
    throw new Error(
      `Cannot run phase "${phaseName}" when preflight recorded missing files: ${state.missingFiles.join(', ')}`
    );
  }

  const commandArgs = getPhaseCommand(target, phaseName);
  const env = { ...process.env };
  if (phaseName === 'test') {
    env.VITEST_MAX_WORKERS = env.VITEST_MAX_WORKERS || String(target.vitestWorkers);
  }

  console.log(`[${target.name}] Running ${phaseName}: ${commandArgs.join(' ')}`);
  const startedAt = new Date().toISOString();
  const startPerf = performance.now();
  const result = runFixedCommand(commandArgs, { cwd: rootDir, env });
  const durationMs = roundMs(performance.now() - startPerf);
  const finishedAt = new Date().toISOString();

  const exitCode = result.error ? 1 : (result.status ?? 1);
  const passed = !result.error && result.status === 0;
  const errorMessage = result.error
    ? result.error.message
    : result.signal
      ? `Terminated by signal ${result.signal}`
      : passed
        ? null
        : `Command exited with code ${exitCode}`;

  state.phases[phaseName] = {
    status: passed ? 'passed' : 'failed',
    command: commandArgs,
    startedAt,
    finishedAt,
    durationMs,
    exitCode,
    signal: result.signal ?? null,
    error: errorMessage,
  };
  if (!passed) {
    state.outcome = 'failed';
    state.error = `${phaseName} phase failed: ${errorMessage}`;
  }
  state.totals = computeTotals(state.phases);

  writeJsonFile(statePath, state);

  if (!passed) {
    console.error(`[${target.name}] Phase "${phaseName}" failed (${durationMs} ms): ${errorMessage}`);
    return exitCode || 1;
  }

  console.log(`[${target.name}] Phase "${phaseName}" passed in ${durationMs} ms.`);
  return 0;
}

function handleFinalize(argv) {
  const options = parseCliArgs(
    argv,
    new Set(['state', 'out', 'summary-file', 'cache-hit']),
    new Set(['print-summary'])
  );

  const statePath = path.resolve(process.cwd(), options.state || DEFAULT_STATE_FILENAME);
  const state = readJsonFile(statePath, 'state');
  const target = getTargetConfig(state.target);

  if (options['cache-hit'] !== undefined) {
    state.cacheHit = normalizeCacheHit(state.cacheMode, options['cache-hit']);
  }

  for (const phaseName of EXECUTION_PHASE_ORDER) {
    if (!state.phases?.[phaseName]) {
      state.phases[phaseName] = {
        status: 'not_run',
        command: getPhaseCommand(target, phaseName),
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        exitCode: null,
        signal: null,
        error: null,
      };
    }
  }

  const allPhasesPassed =
    (!Array.isArray(state.missingFiles) || state.missingFiles.length === 0) &&
    EXECUTION_PHASE_ORDER.every((phaseName) => state.phases[phaseName]?.status === 'passed');

  state.outcome = allPhasesPassed ? 'passed' : 'failed';
  state.totals = computeTotals(state.phases);
  state.finalizedAt = new Date().toISOString();

  const outPath = options.out ? path.resolve(process.cwd(), options.out) : statePath;
  writeJsonFile(outPath, state);

  const summaryMarkdown = renderMarkdownSummary(state);
  const summaryFile = options['summary-file'] ?? process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    const resolvedSummaryPath = path.resolve(process.cwd(), summaryFile);
    mkdirSync(path.dirname(resolvedSummaryPath), { recursive: true });
    appendFileSync(resolvedSummaryPath, summaryMarkdown, 'utf8');
  }

  if (options['print-summary']) {
    process.stdout.write(summaryMarkdown);
  } else {
    console.log(
      `Finalized evidence at ${outPath} (outcome=${state.outcome}, executionMs=${state.totals.executionMs ?? 'null'}).`
    );
  }

  return 0;
}

function renderCompareMarkdown(comparison) {
  const lines = [];
  lines.push('## Targeted Verification Benchmark Comparison');
  lines.push('');
  lines.push(`> **Notice:** ${comparison.disclaimer}`);
  lines.push('');
  lines.push(
    `- Full CI baseline: \`${comparison.baselineMs} ms\` | Target speedup range (${comparison.targetSpeedupRange.role}): \`${comparison.targetSpeedupRange.min}x–${comparison.targetSpeedupRange.max}x\``
  );
  lines.push('');
  lines.push('| Mode | Cache Hit | Outcome | Execution (ms) | Speedup vs Baseline | Saved vs Baseline (ms) |');
  lines.push('| --- | --- | --- | ---: | ---: | ---: |');
  lines.push(
    `| cold | \`${String(comparison.cold.cacheHit)}\` | \`${comparison.cold.outcome}\` | ${comparison.cold.executionMs} | ${comparison.cold.speedupVsBaseline ?? 'N/A'}x | ${comparison.cold.savedMsVsBaseline} |`
  );
  lines.push(
    `| warm | \`${String(comparison.warm.cacheHit)}\` | \`${comparison.warm.outcome}\` | ${comparison.warm.executionMs} | ${comparison.warm.speedupVsBaseline ?? 'N/A'}x | ${comparison.warm.savedMsVsBaseline} |`
  );
  lines.push('');
  lines.push(`- Warm vs cold speedup: \`${comparison.warm.speedupVsCold ?? 'N/A'}x\` (saved \`${comparison.warm.savedMsVsCold} ms\`)`);
  lines.push(`- ${comparison.note}`);
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function handleCompare(argv) {
  const options = parseCliArgs(
    argv,
    new Set(['baseline-ms', 'cold', 'warm', 'format', 'out']),
    new Set()
  );

  if (!options['baseline-ms'] || !options.cold || !options.warm) {
    throw new Error('compare requires --baseline-ms <ms>, --cold <cold.json>, and --warm <warm.json>.');
  }

  const baselineMs = Number(options['baseline-ms']);
  const coldEvidence = readJsonFile(path.resolve(process.cwd(), options.cold), 'cold evidence');
  const warmEvidence = readJsonFile(path.resolve(process.cwd(), options.warm), 'warm evidence');
  const comparison = compareEvidence({ baselineMs, coldEvidence, warmEvidence });

  const format = options.format || 'json';
  if (format !== 'json' && format !== 'markdown') {
    throw new Error(`Invalid --format "${format}". Expected "json" or "markdown".`);
  }

  const output =
    format === 'markdown'
      ? renderCompareMarkdown(comparison)
      : `${JSON.stringify(comparison, null, 2)}\n`;

  if (options.out) {
    const outPath = path.resolve(process.cwd(), options.out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, output, 'utf8');
  }
  process.stdout.write(output);
  return 0;
}

function printUsage() {
  process.stdout.write(
    [
      'Usage: node scripts/targeted-verify.mjs <subcommand> [options]',
      '',
      'Subcommands:',
      '  preflight   Validate fixed target and test files, record setup & optional queue timing',
      '  run-phase   Run one fixed phase (install | build | test) and record monotonic timing',
      '  finalize    Emit final JSON evidence and append GitHub Actions Step Summary',
      '  compare     Compare cold and warm JSON evidence against full CI baseline ms',
      '',
      `Allowed targets: ${Object.keys(TARGETS).join(', ')}`,
      '',
    ].join('\n')
  );
}

export async function main(argv = process.argv.slice(2)) {
  const [subcommand, ...rest] = argv;
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    printUsage();
    return subcommand ? 0 : 1;
  }

  if (subcommand === 'preflight') return await handlePreflight(rest);
  if (subcommand === 'run-phase') return handleRunPhase(rest);
  if (subcommand === 'finalize') return handleFinalize(rest);
  if (subcommand === 'compare') return handleCompare(rest);

  throw new Error(`Unknown subcommand "${subcommand}". Expected preflight, run-phase, finalize, or compare.`);
}

function isExecutedAsCli() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isExecutedAsCli()) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`targeted-verify error: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
