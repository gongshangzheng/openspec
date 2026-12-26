import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { runHelper } from './helpers/targeted-verification-evidence.js';
import {
  BUILD_COMMAND,
  INSTALL_COMMAND,
  STAGE_NAMES,
  TARGET_ID,
  TEST_COMMAND,
  TEST_FILES,
  WORKFLOW_ID,
} from '../scripts/ci/targeted-verification-evidence.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflowPath = path.join(projectRoot, WORKFLOW_ID);

function readWorkflow(): Record<string, any> {
  return parse(fs.readFileSync(workflowPath, 'utf8'));
}

async function runSuccessfulEvidence(tempRoot: string, cacheMode: 'cold' | 'warm'): Promise<{
  artifact: any;
  summary: string;
}> {
  const stateDirectory = path.join(tempRoot, `${cacheMode}-state`);
  const artifactPath = path.join(tempRoot, `${cacheMode}-evidence.json`);
  const summaryPath = path.join(tempRoot, `${cacheMode}-summary.md`);
  const start = new Date('2026-12-26T08:00:00.000Z').toISOString();
  const installEnd = new Date('2026-12-26T08:00:10.000Z').toISOString();
  const buildEnd = new Date('2026-12-26T08:00:20.000Z').toISOString();
  const testEnd = new Date('2026-12-26T08:00:30.000Z').toISOString();
  const shared = ['--mode', cacheMode, '--state-directory', stateDirectory];
  const commands = [
    ['start-stage', ...shared, '--stage', 'queue/init', '--started-at', start],
    ['end-stage', ...shared, '--stage', 'queue/init', '--ended-at', start, '--result', 'success'],
    ['start-stage', ...shared, '--stage', 'install', '--started-at', start],
    ['end-stage', ...shared, '--stage', 'install', '--ended-at', installEnd, '--result', 'success'],
    ['start-stage', ...shared, '--stage', 'build', '--started-at', installEnd],
    ['end-stage', ...shared, '--stage', 'build', '--ended-at', buildEnd, '--result', 'success'],
    ['start-stage', ...shared, '--stage', 'test', '--started-at', buildEnd],
    ['end-stage', ...shared, '--stage', 'test', '--ended-at', testEnd, '--result', 'success'],
    ['finish', ...shared,
      '--commit-sha', '0123456789abcdef0123456789abcdef01234567',
      '--workflow-name', 'Targeted Windows Graph Verification',
      '--run-id', '123', '--run-attempt', '2', '--runner-os', 'Windows',
      '--cache-hit', cacheMode === 'warm' ? 'true' : 'false',
      '--artifact-path', artifactPath, '--summary-path', summaryPath,
      '--result', 'success',
    ],
  ];
  for (const arguments_ of commands) {
    const result = await runHelper(arguments_);
    expect(result.exitCode, result.stderr).toBe(0);
  }
  const [artifact, summary] = await Promise.all([
    fsp.readFile(artifactPath, 'utf8'),
    fsp.readFile(summaryPath, 'utf8'),
  ]);
  return { artifact: JSON.parse(artifact), summary };
}

describe('targeted windows graph workflow', () => {
  it('keeps one isolated manual entry with two fixed windows jobs', () => {
    const workflow = readWorkflow();
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    expect(workflow.on.workflow_dispatch).toBeNull();
    expect(Object.keys(workflow.jobs)).toEqual(['cold', 'warm']);
    expect(workflow.permissions).toEqual({ actions: 'read', contents: 'read' });
    for (const job of Object.values(workflow.jobs)) {
      expect(job['runs-on']).toBe('windows-latest');
    }
  });

  it('runs only the fixed lockfile install, build, and combined graph test command', () => {
    const workflow = readWorkflow();
    const commands = (job: any): string[] => job.steps
      .filter((step: any) => step.run !== undefined)
      .map((step: any) => step.run.trim().replace(/\s+/gu, ' '));
    for (const job of Object.values(workflow.jobs)) {
      expect(commands(job)).toContain(INSTALL_COMMAND);
      expect(commands(job)).toContain(BUILD_COMMAND);
      expect(commands(job)).toContain(TEST_COMMAND);
      expect(commands(job).filter((command) => command.includes('vitest run'))).toEqual([TEST_COMMAND]);
    }
    expect([...TEST_FILES].sort()).toEqual([
      'test/commands/graph.test.ts',
      'test/core/org-task-graph-changes.test.ts',
      'test/core/org-task-graph-svg-sample.test.ts',
    ]);
  });

  it('separates cold from warm dependency-cache restoration without workflow inputs', () => {
    const workflow = readWorkflow();
    const warm = workflow.jobs.warm;
    const cacheSteps = warm.steps.filter((step: any) => step.uses?.startsWith('actions/cache@'));
    const cacheStep = cacheSteps.at(-1);
    expect(workflow.jobs.cold.steps).not.toContainEqual(
      expect.objectContaining({ uses: expect.stringMatching(/^actions\/cache@/u) }),
    );
    expect(cacheSteps).toHaveLength(1);
    expect(cacheStep.id).toBe('dependency-cache');
    expect(cacheStep.with.path).toBe('${{ steps.pnpm-store.outputs.path }}');
    expect(warm.steps.find((step: any) => step.run?.includes('--cache-hit'))?.run)
      .toContain('--cache-hit ${{ steps.dependency-cache.outputs.cache-hit == \'true\' }}');
    expect(workflow.on).not.toHaveProperty('inputs');
    expect(JSON.stringify(workflow)).not.toContain('github.event.inputs');
    expect(JSON.stringify(workflow)).not.toContain('inputs.');
    expect(JSON.stringify(workflow)).not.toMatch(/release|publish|changeset/u);
  });

  it('uploads one 14-day evidence artifact and writes the identical summary JSON', async () => {
    const workflow = readWorkflow();
    const uploads = (job: any): any[] => job.steps.filter((step: any) => step.uses?.startsWith('actions/upload-artifact@'));
    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      expect(uploads(job)).toHaveLength(1);
      expect(uploads(job)[0].with).toMatchObject({
        name: `targeted-verification-${TARGET_ID}-${jobName}`,
        'if-no-files-found': 'error',
        'retention-days': 14,
      });
      expect(uploads(job)[0].with.path).toContain('evidence.json');
    }
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'targeted-evidence-'));
    for (const cacheMode of ['cold', 'warm'] as const) {
      const { artifact, summary } = await runSuccessfulEvidence(tempRoot, cacheMode);
      expect(JSON.parse(summary)).toEqual(artifact);
      expect(artifact).toMatchObject({
        schemaVersion: 1,
        commitSha: '0123456789abcdef0123456789abcdef01234567',
        workflow: { id: WORKFLOW_ID, name: 'Targeted Windows Graph Verification' },
        runId: '123',
        runAttempt: 2,
        runnerOs: 'Windows',
        targetId: TARGET_ID,
        dependencyCache: {
          requestedMode: cacheMode,
          observedHit: cacheMode === 'warm',
        },
        tests: { files: [...TEST_FILES], command: TEST_COMMAND },
        overallResult: 'success',
      });
      expect(Object.keys(artifact.stages)).toEqual([...STAGE_NAMES]);
      expect(artifact.stages.install).toMatchObject({
        result: 'success',
        durationMs: 10_000,
      });
      for (const stage of Object.values(artifact.stages)) {
        expect(stage).toMatchObject({ result: expect.any(String), startedAt: expect.any(String), endedAt: expect.any(String), durationMs: expect.any(Number) });
        expect(new Date((stage as any).startedAt).toISOString()).toBe((stage as any).startedAt);
        expect(Number.isInteger((stage as any).durationMs)).toBe(true);
      }
    }
    await fsp.rm(tempRoot, { recursive: true });
  });

  it('executes cold and warm Open queue/init stage scripts with populated created_at in bash', async () => {
    const workflow = readWorkflow();
    const expectedCreatedAt = '2026-12-26T08:00:00.000Z';
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'targeted-queue-init-'));
    try {
      const binDirectory = path.join(tempRoot, 'bin');
      await fsp.mkdir(binDirectory);
      await fsp.writeFile(
        path.join(binDirectory, 'gh'),
        `#!/usr/bin/env bash\nprintf '%s\\n' '${expectedCreatedAt}'\n`,
        { mode: 0o755 },
      );

      for (const jobName of ['cold', 'warm'] as const) {
        const step = workflow.jobs[jobName].steps.find(
          (candidate: { name?: string }) => candidate.name === 'Open queue/init stage',
        );
        expect(step?.run).toBeTypeOf('string');
        const stateDirectory = path.join(tempRoot, `${jobName}-state`);
        const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], {
          cwd: projectRoot,
          env: {
            ...process.env,
            PATH: `${binDirectory}${path.delimiter}${process.env.PATH ?? ''}`,
            GITHUB_REPOSITORY: 'owner/repo',
            GITHUB_RUN_ID: '12345',
            TARGETED_STATE_DIRECTORY: stateDirectory,
          },
          encoding: 'utf8',
        });
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        const state = JSON.parse(await fsp.readFile(path.join(stateDirectory, `${jobName}.json`), 'utf8'));
        expect(state.stages['queue/init'].startedAt).toBe(expectedCreatedAt);
      }
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true });
    }
  });
});
