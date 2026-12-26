import { mkdir, appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const WORKFLOW_ID = '.github/workflows/targeted-windows-verification.yml';
export const TARGET_ID = 'windows-graph';
export const INSTALL_COMMAND = 'pnpm install --frozen-lockfile';
export const BUILD_COMMAND = 'pnpm run build';
export const TEST_COMMAND =
  'pnpm exec vitest run test/commands/graph.test.ts test/core/org-task-graph-changes.test.ts test/core/org-task-graph-svg-sample.test.ts';
export const TEST_FILES = Object.freeze([
  'test/commands/graph.test.ts',
  'test/core/org-task-graph-changes.test.ts',
  'test/core/org-task-graph-svg-sample.test.ts',
]);
export const STAGE_NAMES = Object.freeze(['queue/init', 'install', 'build', 'test']);

function utc(value) {
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) {
    throw new Error(`Invalid UTC timestamp: ${value}`);
  }
  return timestamp.toISOString();
}

function duration(startedAt, endedAt) {
  return Math.max(0, Date.parse(endedAt) - Date.parse(startedAt));
}

function createStages(startedAt) {
  return Object.fromEntries(
    STAGE_NAMES.map((stage) => [stage, {
      result: 'skipped',
      startedAt,
      endedAt: startedAt,
      durationMs: 0,
    }]),
  );
}

function createEvidence(input) {
  return {
    schemaVersion: 1,
    commitSha: input.commitSha,
    workflow: { id: WORKFLOW_ID, name: input.workflowName },
    runId: input.runId,
    runAttempt: input.runAttempt,
    runnerOs: input.runnerOs,
    targetId: TARGET_ID,
    dependencyCache: {
      requestedMode: input.cacheMode,
      observedHit: input.cacheHit,
    },
    tests: {
      files: [...TEST_FILES],
      command: TEST_COMMAND,
    },
    stages: input.stages,
    overallResult: input.overallResult,
  };
}

function statePath(input) {
  return path.join(input.stateDirectory, `${input.cacheMode}.json`);
}

async function readState(input) {
  return JSON.parse(await readFile(statePath(input), 'utf8'));
}

async function startStage(input) {
  const startedAt = utc(input.startedAt);
  let state;
  try {
    state = await readState(input);
  } catch {
    if (input.stage !== 'queue/init') {
      throw new Error(`Evidence state must be initialized with queue/init before ${input.stage}`);
    }
    state = { queueInitStartedAt: startedAt, stages: createStages(startedAt) };
  }
  await mkdir(input.stateDirectory, { recursive: true });
  state.stages[input.stage] = {
    ...state.stages[input.stage],
    startedAt,
  };
  await writeFile(statePath(input), `${JSON.stringify(state)}\n`, 'utf8');
}

async function endStage(input) {
  const state = await readState(input);
  const stage = state.stages[input.stage];
  if (stage === undefined || stage.result !== 'skipped') {
    throw new Error(`Stage ${input.stage} is not open`);
  }
  stage.endedAt = utc(input.endedAt);
  stage.durationMs = duration(stage.startedAt, stage.endedAt);
  stage.result = input.result;
  await writeFile(statePath(input), `${JSON.stringify(state)}\n`, 'utf8');
}

async function finish(input) {
  const state = await readState(input);
  const evidence = createEvidence({
    ...input,
    stages: state.stages,
  });
  const artifact = `${JSON.stringify(evidence, null, 2)}\n`;
  await mkdir(path.dirname(input.artifactPath), { recursive: true });
  await writeFile(input.artifactPath, artifact, 'utf8');
  await appendFile(input.summaryPath, artifact, 'utf8');
}

function parseCli(argv) {
  const [command, ...arguments_] = argv;
  const shared = {
    mode: { type: 'string', short: 'm' },
    'state-directory': { type: 'string' },
  };
  const { values } = parseArgs({
    args: arguments_,
    options: {
      ...shared,
      stage: { type: 'string' },
      result: { type: 'string' },
      'started-at': { type: 'string' },
      'ended-at': { type: 'string' },
      'commit-sha': { type: 'string' },
      'workflow-name': { type: 'string' },
      'run-id': { type: 'string' },
      'run-attempt': { type: 'string' },
      'runner-os': { type: 'string' },
      'cache-hit': { type: 'string' },
      'artifact-path': { type: 'string' },
      'summary-path': { type: 'string' },
    },
    strict: true,
  });
  const required = (name) => {
    if (values[name] === undefined) {
      throw new Error(`Missing --${name}`);
    }
    return values[name];
  };
  const cacheMode = required('mode');
  if (cacheMode !== 'cold' && cacheMode !== 'warm') {
    throw new Error('Cache mode must be cold or warm');
  }
  const input = {
    cacheMode,
    stateDirectory: required('state-directory'),
  };
  if (command === 'start-stage' || command === 'end-stage') {
    input.stage = required('stage');
    if (!STAGE_NAMES.includes(input.stage)) {
      throw new Error(`Unknown stage: ${input.stage}`);
    }
    if (command === 'start-stage') {
      input.startedAt = required('started-at');
      return { command, input };
    }
    input.endedAt = required('ended-at');
    input.result = required('result');
    if (input.result !== 'success' && input.result !== 'failure') {
      throw new Error('Stage result must be success or failure');
    }
    return { command, input };
  }
  if (command === 'finish') {
    input.commitSha = required('commit-sha');
    input.workflowName = required('workflow-name');
    input.runId = required('run-id');
    input.runAttempt = Number(required('run-attempt'));
    input.runnerOs = required('runner-os');
    const cacheHitValue = required('cache-hit');
    if (cacheHitValue !== 'true' && cacheHitValue !== 'false') {
      throw new Error('Cache hit must be true or false');
    }
    input.cacheHit = cacheHitValue === 'true';
    input.overallResult = required('result');
    input.artifactPath = required('artifact-path');
    input.summaryPath = required('summary-path');
    if (!Number.isInteger(input.runAttempt) || input.runAttempt < 1) {
      throw new Error('Run attempt must be a positive integer');
    }
    if (!/^[0-9a-f]{40}$/i.test(input.commitSha)) {
      throw new Error('Commit SHA must be a 40-character hexadecimal string');
    }
    if (input.workflowName === '' || input.runnerOs === '' || input.runId === '') {
      throw new Error('Workflow name, run ID, and runner OS must not be empty');
    }
    if (input.overallResult !== 'success' && input.overallResult !== 'failure') {
      throw new Error('Overall result must be success or failure');
    }
    return { command, input };
  }
  throw new Error('Usage: start-stage | end-stage | finish');
}

const isCliExecution = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isCliExecution) {
  const { command, input } = parseCli(process.argv.slice(2));
  if (command === 'start-stage') {
    await startStage(input);
  } else if (command === 'end-stage') {
    await endStage(input);
  } else {
    await finish(input);
  }
}
