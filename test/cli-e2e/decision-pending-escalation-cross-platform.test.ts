import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  escalateChangeDecision,
  readChangeDecisions,
  resolveChangeDecisionsPath,
} from '../../src/core/change-decisions.js';
import {
  resumeOrgDecisionTask,
  suspendOrgDecisionTask,
} from '../../src/core/org-task-execution.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import {
  findRepoPlanningRootSync,
  getChangeDir,
  resolveCurrentPlanningHomeSync,
} from '../../src/core/planning-home.js';
import { runCLI } from '../helpers/run-cli.js';

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-dec-xplat-e2e-')));
  tempRoots.push(root);
  return root;
}

const DECISION_ID = '11111111-1111-4111-8111-111111111111';
const DUAL_TASK_ID = '22222222-2222-4222-8222-222222222222';
const SINGLE_TASK_ID = '33333333-3333-4333-8333-333333333333';

function createFixture(
  root: string,
  options: {
    planningRelDir: string;
    slug: string;
    eol: '\n' | '\r\n';
    bom: boolean;
  }
): {
  changeDir: string;
  tasksPath: string;
  nestedCwd: string;
} {
  const planningRoot = path.join(root, ...options.planningRelDir.split('/'));
  const changeDir = path.join(planningRoot, 'changes', options.slug);
  const nestedCwd = path.join(root, 'packages', 'app');
  fs.mkdirSync(changeDir, { recursive: true });
  fs.mkdirSync(nestedCwd, { recursive: true });
  fs.writeFileSync(path.join(planningRoot, 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  fs.writeFileSync(
    path.join(changeDir, '.tspec.yaml'),
    [
      'schema: spec-driven-org',
      'id: 44444444-4444-4444-8444-444444444444',
      `slug: ${options.slug}`,
      'state: active',
      'created: 2026-12-26',
      'skip_specs: true',
      'task_model: workflow-v1',
      '',
    ].join(options.eol),
    'utf-8'
  );
  const tasksPath = path.join(changeDir, 'tasks.org');
  const raw = [
    '#+TITLE: Cross Platform Decision Escalation',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
    '* TODO Choose rollout mode',
    ':PROPERTIES:',
    `:ID: ${DECISION_ID}`,
    ':HANDLE: dec-rollout',
    ':KIND: decision',
    ':OPTIONS: keep-dual, single-format',
    `:BRANCH_keep-dual: ${DUAL_TASK_ID}`,
    `:BRANCH_single-format: ${SINGLE_TASK_ID}`,
    ':END:',
    'Which rollout mode should apply?',
    '** Criteria',
    '- Rollout mode decided',
    '* TODO Implement dual format',
    ':PROPERTIES:',
    `:ID: ${DUAL_TASK_ID}`,
    ':HANDLE: task-dual',
    `:DEPENDS_ON: ${DECISION_ID}`,
    ':END:',
    '** Criteria',
    '- Dual format implemented',
    '* TODO Implement single format',
    ':PROPERTIES:',
    `:ID: ${SINGLE_TASK_ID}`,
    ':HANDLE: task-single',
    ':END:',
    '** Criteria',
    '- Single format implemented',
    '',
  ].join(options.eol);
  fs.writeFileSync(tasksPath, Buffer.from((options.bom ? '\uFEFF' : '') + raw, 'utf-8'));
  return { changeDir, tasksPath, nestedCwd };
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('cross-platform decision pending escalation end-to-end flow', () => {
  it.each([
    { label: 'LF default planning root', planningRelDir: 'tspec', slug: 'xplat-lf', eol: '\n' as const, bom: false },
    { label: 'BOM+CRLF overridden planning root', planningRelDir: '.torcho/tspec', slug: 'xplat-crlf', eol: '\r\n' as const, bom: true },
  ])('completes suspend, direct/upstream projection, escalation, guarded replay, and resume ($label)', async (cfg) => {
    const root = makeTempRoot();
    const { changeDir, tasksPath, nestedCwd } = createFixture(root, cfg);
    const overrideDir = cfg.planningRelDir === 'tspec' ? undefined : cfg.planningRelDir;
    const cliEnv = overrideDir ? { TSPEC_DIR: overrideDir } : undefined;

    expect(findRepoPlanningRootSync(nestedCwd, { overrideDir })).toBe(root);
    const planningHome = resolveCurrentPlanningHomeSync({
      startPath: nestedCwd,
      overrideDir,
      allowImplicitRepoRoot: false,
    });
    expect(planningHome.root).toBe(root);
    expect(planningHome.changesDir).toBe(path.join(root, ...cfg.planningRelDir.split('/'), 'changes'));
    expect(getChangeDir(planningHome, cfg.slug)).toBe(changeDir);
    expect(resolveChangeDecisionsPath(changeDir)).toBe(path.join(changeDir, 'decisions.yaml'));

    const doc = parseOrgTasksDocument(fs.readFileSync(tasksPath, 'utf-8'), tasksPath, {
      expectedTaskModel: 'workflow-v1',
    });
    const suspended = suspendOrgDecisionTask(changeDir, doc, DECISION_ID, {
      now: new Date('2026-12-26T10:00:00.000Z'),
    });
    const suspendedBytes = Buffer.from(suspended.content, 'utf-8');
    if (cfg.bom) {
      expect([suspendedBytes[0], suspendedBytes[1], suspendedBytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    }
    if (cfg.eol === '\r\n') {
      expect(suspended.content).not.toMatch(/(^|[^\r])\n/);
      expect(suspended.content).toContain('\r\n');
    } else {
      expect(suspended.content).not.toContain('\r');
    }
    fs.writeFileSync(tasksPath, suspendedBytes);

    const directNext = await runCLI(['task', 'next', '--change', cfg.slug, '--json'], {
      cwd: nestedCwd,
      env: cliEnv,
    });
    expect(directNext.exitCode, `${directNext.stdout}\n${directNext.stderr}`).toBe(0);
    const directPayload = JSON.parse(directNext.stdout);
    expect(directPayload).toMatchObject({ state: 'blocked', reason: 'decision_pending' });
    expect(directPayload.pendingDecisions).toEqual([
      {
        node_id: DECISION_ID,
        title: 'Choose rollout mode',
        question: 'Which rollout mode should apply?',
        declared_options: [
          { slug: 'keep-dual', summary: 'keep-dual' },
          { slug: 'single-format', summary: 'single-format' },
        ],
        blocker_source: 'decision_node',
        decider: 'planner_or_coordinator',
        decider_status: 'auto_resolution_pending',
      },
    ]);

    const runnableNext = await runCLI(
      ['task', 'next', '--runnable', '--waves', '--change', cfg.slug, '--json'],
      { cwd: nestedCwd, env: cliEnv }
    );
    expect(runnableNext.exitCode, `${runnableNext.stdout}\n${runnableNext.stderr}`).toBe(0);
    const runnablePayload = JSON.parse(runnableNext.stdout);
    const downstream = runnablePayload.runnable.blocked.find(
      (entry: { handle?: string }) => entry.handle === 'task-dual'
    );
    expect(downstream.reason).toContain('decision_pending');
    expect(downstream.pendingDecisions).toEqual([
      {
        node_id: DECISION_ID,
        title: 'Choose rollout mode',
        question: 'Which rollout mode should apply?',
        declared_options: [
          { slug: 'keep-dual', summary: 'keep-dual' },
          { slug: 'single-format', summary: 'single-format' },
        ],
        blocker_source: 'upstream_decision_node',
        blocked_task_id: DUAL_TASK_ID,
        decider: 'planner_or_coordinator',
        decider_status: 'auto_resolution_pending',
      },
    ]);

    escalateChangeDecision(changeDir, {
      nodeId: DECISION_ID,
      needsYouId: 'needs-you-1',
      reason: 'Requires owner signoff',
      now: new Date('2026-12-26T10:05:00.000Z'),
    });

    const escalatedNext = await runCLI(['task', 'next', '--change', cfg.slug, '--json'], {
      cwd: nestedCwd,
      env: cliEnv,
    });
    expect(escalatedNext.exitCode, `${escalatedNext.stdout}\n${escalatedNext.stderr}`).toBe(0);
    expect(JSON.parse(escalatedNext.stdout).pendingDecisions[0]).toMatchObject({
      node_id: DECISION_ID,
      decider: 'human',
      decider_status: 'needs_you_active',
      needs_you_id: 'needs-you-1',
    });

    const decisionsPath = resolveChangeDecisionsPath(changeDir);
    const beforeReplayBytes = fs.readFileSync(decisionsPath);
    const badReplay = await runCLI(
      [
        'decide',
        'keep-dual',
        '--change',
        cfg.slug,
        '--reason',
        'Wrong queue item',
        '--needs-you-id',
        'needs-you-2',
        '--json',
      ],
      { cwd: nestedCwd, env: cliEnv }
    );
    expect(badReplay.exitCode).toBe(1);
    expect(JSON.parse(badReplay.stdout).status[0].code).toBe('needs_you_mismatch');
    expect(fs.readFileSync(decisionsPath)).toEqual(beforeReplayBytes);

    const replay = await runCLI(
      [
        'decide',
        'keep-dual',
        '--change',
        cfg.slug,
        '--reason',
        'Approved via Needs you item',
        '--decider',
        'human',
        '--needs-you-id',
        'needs-you-1',
        '--json',
      ],
      { cwd: nestedCwd, env: cliEnv }
    );
    expect(replay.exitCode, `${replay.stdout}\n${replay.stderr}`).toBe(0);
    const persisted = readChangeDecisions(changeDir);
    expect(persisted?.pending).toBeUndefined();
    expect(persisted?.history).toHaveLength(2);
    expect(persisted?.history[0]).toMatchObject({
      outcome: 'escalated_to_human',
      needs_you_id: 'needs-you-1',
    });
    expect(persisted?.history[1]).toMatchObject({
      outcome: 'decided',
      selected_slug: 'keep-dual',
      decider: 'human',
      needs_you_id: 'needs-you-1',
    });

    const waitingDoc = parseOrgTasksDocument(fs.readFileSync(tasksPath, 'utf-8'), tasksPath, {
      expectedTaskModel: 'workflow-v1',
    });
    const resumed = resumeOrgDecisionTask(changeDir, waitingDoc, DECISION_ID);
    expect(resumed).toMatchObject({
      status: 'resumed',
      state: 'DOING',
      selectedSlug: 'keep-dual',
      cancelledTaskIds: [SINGLE_TASK_ID],
    });
    if (resumed.status !== 'resumed') {
      throw new Error(`Expected resumed, got ${resumed.status}`);
    }
    const resumedBytes = Buffer.from(resumed.content, 'utf-8');
    if (cfg.bom) {
      expect([resumedBytes[0], resumedBytes[1], resumedBytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    }
    if (cfg.eol === '\r\n') {
      expect(resumed.content).not.toMatch(/(^|[^\r])\n/);
      expect(resumed.content).toContain('\r\n');
    } else {
      expect(resumed.content).not.toContain('\r');
    }
    expect(resumed.content).toContain('* DOING Choose rollout mode');
    expect(resumed.content).toContain('* CANCELLED Implement single format');
    fs.writeFileSync(tasksPath, resumedBytes);

    const postResumeNext = await runCLI(
      ['task', 'next', '--runnable', '--waves', '--change', cfg.slug, '--json'],
      { cwd: nestedCwd, env: cliEnv }
    );
    expect(postResumeNext.exitCode, `${postResumeNext.stdout}\n${postResumeNext.stderr}`).toBe(0);
    const postResumePayload = JSON.parse(postResumeNext.stdout);
    expect(postResumePayload.pendingDecisions ?? []).toEqual([]);
    expect(
      postResumePayload.runnable.resumable.map((entry: { handle?: string }) => entry.handle)
    ).toEqual(['dec-rollout']);
    const postDual = postResumePayload.runnable.blocked.find(
      (entry: { handle?: string }) => entry.handle === 'task-dual'
    );
    expect(postDual).toBeDefined();
    expect(postDual.incomplete).toEqual(['1 (id:11111111)']);
    expect(postDual.reason).toBeUndefined();
    expect(postDual.pendingDecisions ?? []).toEqual([]);
    expect(
      postResumePayload.runnable.blocked.some(
        (entry: { handle?: string }) => entry.handle === 'task-single'
      )
    ).toBe(false);
  }, 45_000);

  it('builds planning-root, change-dir, tasks.org, and decisions.yaml paths consistently with path.win32.join', () => {
    const winRepoRoot = 'C:\\workspace\\torcho-spec';
    const defaultChangesDir = path.win32.join(winRepoRoot, 'tspec', 'changes');
    const defaultChangeDir = path.win32.join(defaultChangesDir, 'decision-pending-escalation');
    expect(defaultChangeDir).toBe('C:\\workspace\\torcho-spec\\tspec\\changes\\decision-pending-escalation');
    expect(path.win32.join(defaultChangeDir, 'tasks.org')).toBe(
      'C:\\workspace\\torcho-spec\\tspec\\changes\\decision-pending-escalation\\tasks.org'
    );
    expect(path.win32.join(defaultChangeDir, 'decisions.yaml')).toBe(
      'C:\\workspace\\torcho-spec\\tspec\\changes\\decision-pending-escalation\\decisions.yaml'
    );

    const overrideChangesDir = path.win32.join(winRepoRoot, '.torcho', 'tspec', 'changes');
    const overrideChangeDir = path.win32.resolve(overrideChangesDir, 'decision-pending-escalation');
    expect(overrideChangeDir).toBe(
      'C:\\workspace\\torcho-spec\\.torcho\\tspec\\changes\\decision-pending-escalation'
    );
    expect(path.win32.relative(winRepoRoot, overrideChangeDir)).toBe(
      '.torcho\\tspec\\changes\\decision-pending-escalation'
    );
  });
});
