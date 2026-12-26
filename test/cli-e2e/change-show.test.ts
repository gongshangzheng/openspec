import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { runCLI } from '../helpers/run-cli.js';

const UPSTREAM_AUDIO_ID = '11111111-1111-4111-8111-111111111111';
const HIDDEN_UPSTREAM_ID = '22222222-2222-4222-8222-222222222222';
const AUDIO_ATTENTION_ID = '33333333-3333-4333-8333-333333333333';
const VIDEO_SYNC_ID = '44444444-4444-4444-8444-444444444444';
const ABORTED_ONLY_ID = '55555555-5555-4555-8555-555555555555';

function makeUuid(n: number): string {
  return `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

async function snapshotDir(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(root, fullPath);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const content = await fs.readFile(fullPath);
        result[relPath] = createHash('sha256').update(content).digest('hex');
      }
    }
  }
  await walk(root);
  return result;
}

describe('tspec change show contracts', () => {
  let workspace: string;

  async function write(relPath: string, content: string): Promise<string> {
    const fullPath = path.join(workspace, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, 'utf-8');
    return fullPath;
  }

  async function cli(args: string[]) {
    return runCLI(args, { cwd: workspace, env: { NO_COLOR: '1' } });
  }

  function audioAttentionTasks(): string {
    const lines = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    ];
    for (let i = 1; i <= 4; i += 1) {
      const criterionLine = `- Verified done leaf ${i}`;
      const sha = computeCriteriaSha256(criterionLine);
      lines.push(
        `* DONE Done leaf ${i}`,
        ':PROPERTIES:',
        `:ID: ${makeUuid(i)}`,
        `:HANDLE: done-leaf-${i}`,
        ':DRIVER: orca',
        ':END:',
        '** Criteria',
        criterionLine,
        '** Evidences',
        `*** [PASS] 2026-12-26T00:00:00.000Z Verified leaf ${i}`,
        ':PROPERTIES:',
        `:ID: ${makeUuid(500 + i)}`,
        ':SLUG: record-1',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${sha}`,
        ':RECORDED_AT: 2026-12-26T00:00:00.000Z',
        ':RECORDER: reviewer',
        ':END:',
        'Passed.'
      );
    }
    lines.push(
      '* ABORTED Prepare data',
      ':PROPERTIES:',
      `:ID: ${makeUuid(5)}`,
      ':HANDLE: prepare-data',
      ':END:',
      '* TODO Train model',
      ':PROPERTIES:',
      `:ID: ${makeUuid(6)}`,
      ':HANDLE: train-model',
      `:DEPENDS_ON: ${makeUuid(5)}`,
      ':END:'
    );
    for (let i = 7; i <= 12; i += 1) {
      lines.push(
        `* TODO Open leaf ${i}`,
        ':PROPERTIES:',
        `:ID: ${makeUuid(i)}`,
        `:HANDLE: open-leaf-${i}`,
        ':END:'
      );
    }
    return lines.join('\n') + '\n';
  }

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-change-show-'));
    await write('tspec/config.yaml', 'schema: spec-driven-org\n');

    await write(
      'tspec/changes/audio-encoder/.tspec.yaml',
      [
        'schema: spec-driven-org',
        `id: ${UPSTREAM_AUDIO_ID}`,
        'slug: audio-encoder',
        'state: aborted',
        'created: 2026-12-26',
        '',
      ].join('\n')
    );

    await write(
      'tspec/changes/.secret-upstream/.tspec.yaml',
      [
        'schema: spec-driven-org',
        `id: ${HIDDEN_UPSTREAM_ID}`,
        'slug: secret-upstream',
        'state: aborted',
        'created: 2026-12-26',
        '',
      ].join('\n')
    );

    await write(
      'tspec/changes/audio-attention/.tspec.yaml',
      [
        'schema: spec-driven-org',
        `id: ${AUDIO_ATTENTION_ID}`,
        'slug: audio-attention',
        'state: active',
        'created: 2026-12-26',
        'depends_on:',
        `  - ${UPSTREAM_AUDIO_ID}`,
        `  - ${HIDDEN_UPSTREAM_ID}`,
        '',
      ].join('\n')
    );
    await write(
      'tspec/changes/audio-attention/proposal.org',
      '#+TITLE: Audio Attention\n\n* Why\nPROPOSAL_SUMMARY_SENTINEL\n\n* What Changes\n- PROPOSAL_BODY_SENTINEL\n'
    );
    await write('tspec/changes/audio-attention/specs/audio-sync/spec.org', '');
    await write('tspec/changes/audio-attention/specs/audio-encoder/spec.org', '');
    await write('tspec/changes/audio-attention/specs/.hidden-cap/spec.org', '');
    await write('tspec/changes/audio-attention/design.org', '');
    await write('tspec/changes/audio-attention/tasks.org', audioAttentionTasks());

    await write(
      'tspec/changes/video-sync/.tspec.yaml',
      [
        'schema: spec-driven-org',
        `id: ${VIDEO_SYNC_ID}`,
        'slug: video-sync',
        'state: active',
        'created: 2026-12-26',
        '',
      ].join('\n')
    );
    await write('tspec/changes/video-sync/proposal.org', '');
    await write(
      'tspec/changes/video-sync/tasks.org',
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Render frame',
        ':PROPERTIES:',
        `:ID: ${makeUuid(101)}`,
        ':HANDLE: render-frame',
        ':END:',
        '',
      ].join('\n')
    );

    await write(
      'tspec/changes/aborted-only/.tspec.yaml',
      [
        'schema: spec-driven-org',
        `id: ${ABORTED_ONLY_ID}`,
        'slug: aborted-only',
        'state: aborted',
        'created: 2026-12-26',
        '',
      ].join('\n')
    );
  });

  afterEach(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('shows single-target state, leaf progress, visible upstream deps, and task issues without proposal body or Next', async () => {
    const before = await snapshotDir(workspace);

    const listRes = await cli(['change', 'list', '--json']);
    expect(listRes.exitCode, listRes.stderr).toBe(0);
    const listEntry = JSON.parse(listRes.stdout).changes.find(
      (entry: { name: string }) => entry.name === 'audio-attention'
    );

    const text = await cli(['change', 'show', 'audio-attention']);
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    expect(text.stdout).toBe(
      [
        'CHANGE      audio-attention',
        'STATE       active',
        'PROGRESS    4/12',
        'STARTABLE   0',
        '',
        'DEPENDENCIES',
        '  audio-encoder    aborted',
        '',
        'TASK ISSUES',
        '  prepare-data     aborted',
        '  train-model      blocked by prepare-data',
      ].join('\n') + '\n'
    );
    expect(text.stdout).not.toContain('PROPOSAL_SUMMARY_SENTINEL');
    expect(text.stdout).not.toContain('PROPOSAL_BODY_SENTINEL');
    expect(text.stdout).not.toContain('secret-upstream');
    expect(text.stdout).not.toContain('Next:');
    expect(text.stdout).not.toContain('ACTIONS');

    const json = await cli(['change', 'show', 'audio-attention', '--json']);
    expect(json.exitCode, json.stdout + json.stderr).toBe(0);
    const payload = JSON.parse(json.stdout);
    expect(payload.changes).toEqual([
      {
        change: 'audio-attention',
        state: 'active',
        progress: {
          completed: listEntry.completedTasks,
          total: listEntry.totalTasks,
        },
        startable: 0,
        dependencies: [{ slug: 'audio-encoder', state: 'aborted' }],
        taskIssues: [
          { kind: 'issue', task: 'prepare-data', state: 'ABORTED' },
          { kind: 'blocked', task: 'train-model', blockedBy: ['prepare-data'] },
        ],
      },
    ]);
    expect(json.stdout).not.toContain('PROPOSAL_SUMMARY_SENTINEL');
    expect(json.stdout).not.toContain('secret-upstream');
    expect(json.stdout).not.toContain(HIDDEN_UPSTREAM_ID);
    expect(payload.changes[0].next).toBeUndefined();
    expect(payload.changes[0].artifacts).toBeUndefined();
    expect(payload.changes[0].actions).toBeUndefined();

    expect(await snapshotDir(workspace)).toEqual(before);
  });

  it('orders multi-target summaries identically to request order and isolates visible root causes', async () => {
    const first = await cli(['change', 'show', 'audio-attention', 'video-sync', '--json']);
    expect(first.exitCode, first.stdout + first.stderr).toBe(0);
    const firstPayload = JSON.parse(first.stdout);
    expect(firstPayload.changes.map((c: { change: string }) => c.change)).toEqual([
      'audio-attention',
      'video-sync',
    ]);
    expect(firstPayload.changes[0].dependencies).toEqual([{ slug: 'audio-encoder', state: 'aborted' }]);
    expect(firstPayload.changes[0].taskIssues).toHaveLength(2);
    expect(firstPayload.changes[1]).toEqual({
      change: 'video-sync',
      state: 'active',
      progress: { completed: 0, total: 1 },
      startable: 1,
      dependencies: [],
      taskIssues: [],
    });
    expect(first.stdout).not.toContain('secret-upstream');
    expect(first.stdout).not.toContain('PROPOSAL_SUMMARY_SENTINEL');

    const swapped = await cli(['change', 'show', 'video-sync', 'audio-attention', '--json']);
    expect(swapped.exitCode, swapped.stdout + swapped.stderr).toBe(0);
    expect(JSON.parse(swapped.stdout).changes).toEqual([
      firstPayload.changes[1],
      firstPayload.changes[0],
    ]);

    const multiText = await cli(['change', 'show', 'video-sync', 'audio-attention']);
    expect(multiText.exitCode, multiText.stdout + multiText.stderr).toBe(0);
    expect(multiText.stdout.indexOf('CHANGE      video-sync')).toBeLessThan(
      multiText.stdout.indexOf('CHANGE      audio-attention')
    );
  });

  it('projects artifact status without reading bodies, lists visible capability items, filters types, and handles optional legend', async () => {
    const before = await snapshotDir(workspace);

    const allText = await cli(['change', 'show', 'audio-attention', '--artifacts']);
    expect(allText.exitCode, allText.stdout + allText.stderr).toBe(0);
    expect(allText.stdout).toContain('proposal  created');
    expect(allText.stdout).toContain('specs     created  audio-encoder, audio-sync');
    expect(allText.stdout).not.toContain('.hidden-cap');
    expect(allText.stdout).toContain('design?   created');
    expect(allText.stdout).toContain('fsm?      ready');
    expect(allText.stdout).toContain('tasks     created');
    expect(allText.stdout.match(/\? optional/g)).toHaveLength(1);
    expect(allText.stdout).not.toContain('PROPOSAL_SUMMARY_SENTINEL');

    const allJson = await cli(['change', 'show', 'audio-attention', '--artifacts', '--json']);
    expect(allJson.exitCode, allJson.stdout + allJson.stderr).toBe(0);
    const allPayload = JSON.parse(allJson.stdout);
    expect(allPayload.changes[0].artifacts).toEqual([
      { id: 'proposal', status: 'created', optional: false, items: [] },
      { id: 'specs', status: 'created', optional: false, items: ['audio-encoder', 'audio-sync'] },
      { id: 'design', status: 'created', optional: true, items: [] },
      { id: 'fsm', status: 'ready', optional: true, items: [] },
      { id: 'tasks', status: 'created', optional: false, items: [] },
    ]);
    expect(allJson.stdout).not.toContain('spec.org');
    expect(allJson.stdout).not.toContain('.hidden-cap');

    const specsOnlyText = await cli(['change', 'show', 'audio-attention', '--artifact', 'specs']);
    expect(specsOnlyText.exitCode, specsOnlyText.stdout + specsOnlyText.stderr).toBe(0);
    expect(specsOnlyText.stdout).toContain('specs');
    expect(specsOnlyText.stdout).toContain('audio-encoder, audio-sync');
    expect(specsOnlyText.stdout).not.toContain('? optional');
    expect(specsOnlyText.stdout).not.toContain('fsm');

    const specsAndFsm = await cli(['change', 'show', 'audio-attention', '--artifact', 'specs,fsm', '--json']);
    expect(specsAndFsm.exitCode, specsAndFsm.stdout + specsAndFsm.stderr).toBe(0);
    expect(JSON.parse(specsAndFsm.stdout).changes[0].artifacts).toEqual([
      { id: 'specs', status: 'created', optional: false, items: ['audio-encoder', 'audio-sync'] },
      { id: 'fsm', status: 'ready', optional: true, items: [] },
    ]);

    expect(await snapshotDir(workspace)).toEqual(before);

    await write('tspec/changes/blocked-tasks/.tspec.yaml', [
      'schema: spec-driven-org',
      `id: ${makeUuid(199)}`,
      'slug: blocked-tasks',
      'state: planning',
      'created: 2026-12-26',
      '',
    ].join('\n'));
    await write('tspec/changes/blocked-tasks/proposal.org', '');

    const blockedTasksText = await cli(['change', 'show', 'blocked-tasks', '--artifact', 'tasks']);
    expect(blockedTasksText.exitCode, blockedTasksText.stdout + blockedTasksText.stderr).toBe(0);
    expect(blockedTasksText.stdout).toContain('tasks     blocked  requires specs');
    expect(blockedTasksText.stdout).not.toContain('? optional');

    const blockedTasksJson = await cli(['change', 'show', 'blocked-tasks', '--artifact', 'tasks', '--json']);
    expect(blockedTasksJson.exitCode, blockedTasksJson.stdout + blockedTasksJson.stderr).toBe(0);
    expect(JSON.parse(blockedTasksJson.stdout).changes[0].artifacts).toEqual([
      { id: 'tasks', status: 'blocked', optional: false, items: [], missingDeps: ['specs'] },
    ]);

    // Ready tasks with no false blocker when specs exists and tasks.org is absent.
    await write('tspec/changes/ready-tasks/.tspec.yaml', [
      'schema: spec-driven-org',
      `id: ${makeUuid(200)}`,
      'slug: ready-tasks',
      'state: planning',
      'created: 2026-12-26',
      '',
    ].join('\n'));
    await write('tspec/changes/ready-tasks/proposal.org', '');
    await write('tspec/changes/ready-tasks/specs/cap/spec.org', '');
    const readyTasksJson = await cli(['change', 'show', 'ready-tasks', '--artifact', 'tasks', '--json']);
    expect(readyTasksJson.exitCode, readyTasksJson.stdout + readyTasksJson.stderr).toBe(0);
    expect(JSON.parse(readyTasksJson.stdout).changes[0].artifacts).toEqual([
      { id: 'tasks', status: 'ready', optional: false, items: [] },
    ]);

    // Skipped specs when skip_specs is declared.
    await write('tspec/changes/skip-specs-change/.tspec.yaml', [
      'schema: spec-driven-org',
      `id: ${makeUuid(201)}`,
      'slug: skip-specs-change',
      'state: planning',
      'skip_specs: true',
      'created: 2026-12-26',
      '',
    ].join('\n'));
    await write('tspec/changes/skip-specs-change/proposal.org', '');
    const skippedJson = await cli(['change', 'show', 'skip-specs-change', '--artifact', 'specs', '--json']);
    expect(skippedJson.exitCode, skippedJson.stdout + skippedJson.stderr).toBe(0);
    expect(JSON.parse(skippedJson.stdout).changes[0].artifacts).toEqual([
      { id: 'specs', status: 'skipped', optional: false, items: [] },
    ]);

    // Multi-target --artifacts groups independently.
    const multiArtifacts = await cli(['change', 'show', 'audio-attention', 'video-sync', '--artifact', 'specs,tasks']);
    expect(multiArtifacts.exitCode, multiArtifacts.stdout + multiArtifacts.stderr).toBe(0);
    expect(multiArtifacts.stdout).toContain('CHANGE audio-attention');
    expect(multiArtifacts.stdout).toContain('CHANGE video-sync');

    // Empty tasks.org counts as created without altering closed leaf count.
    await write('tspec/changes/empty-tasks/.tspec.yaml', [
      'schema: spec-driven-org',
      `id: ${makeUuid(202)}`,
      'slug: empty-tasks',
      'state: active',
      'created: 2026-12-26',
      '',
    ].join('\n'));
    await write('tspec/changes/empty-tasks/tasks.org', '');
    const emptyTasksJson = await cli(['change', 'show', 'empty-tasks', '--artifact', 'tasks', '--json']);
    expect(emptyTasksJson.exitCode, emptyTasksJson.stdout + emptyTasksJson.stderr).toBe(0);
    const emptyPayload = JSON.parse(emptyTasksJson.stdout).changes[0];
    expect(emptyPayload.artifacts[0].status).toBe('created');
    expect(emptyPayload.progress).toEqual({ completed: null, total: null });
  });

  it('rejects invalid --artifact filters, retired flags, unavailable targets, and shows --actions read-only', async () => {
    const before = await snapshotDir(workspace);

    for (const badArgs of [
      ['change', 'show', 'audio-attention', '--artifacts', '--artifact', 'specs'],
      ['change', 'show', 'audio-attention', '--artifact'],
      ['change', 'show', 'audio-attention', '--artifact', ''],
      ['change', 'show', 'audio-attention', '--artifact', 'specs,'],
      ['change', 'show', 'audio-attention', '--artifact', 'specs,,fsm'],
      ['change', 'show', 'audio-attention', '--artifact', 'nonexistent'],
      ['change', 'show', 'audio-attention', '--section', 'Why'],
      ['change', 'show', 'audio-attention', 'video-sync', '--section', 'Why'],
      ['change', 'show', 'audio-attention', '--full'],
      ['change', 'show', 'audio-attention', 'video-sync', '--full'],
    ]) {
      const result = await cli(badArgs);
      expect(result.exitCode, badArgs.join(' ')).not.toBe(0);
      expect(result.stdout).not.toContain('PROPOSAL_SUMMARY_SENTINEL');
    }

    const diffHint = await cli(['change', 'show', 'audio-attention', '--diff']);
    expect(diffHint.exitCode).not.toBe(0);
    expect(diffHint.stderr).toContain('tspec spec diff <capability> --change <slug>');

    for (const slug of ['missing-change', '.secret-upstream', 'archive', '../escape']) {
      const result = await cli(['change', 'show', slug, '--json']);
      expect(result.exitCode, slug).not.toBe(0);
      const payload = JSON.parse(result.stdout);
      expect(payload.status[0].message).toBe(`Change '${slug}' is unavailable in this planning root.`);
    }

    const actionsText = await cli(['change', 'show', 'aborted-only', '--actions']);
    expect(actionsText.exitCode, actionsText.stdout + actionsText.stderr).toBe(0);
    expect(actionsText.stdout).toContain('CHANGE      aborted-only');
    expect(actionsText.stdout).toContain('STATE       aborted');
    expect(actionsText.stdout).toContain('ACTIONS');
    expect(actionsText.stdout).toContain('reopen');
    expect(actionsText.stdout).not.toContain('DEPENDENCIES');
    expect(actionsText.stdout).not.toContain('TASK ISSUES');

    const actionsJson = await cli(['change', 'show', 'aborted-only', '--actions', '--json']);
    expect(actionsJson.exitCode, actionsJson.stdout + actionsJson.stderr).toBe(0);
    expect(JSON.parse(actionsJson.stdout).changes[0]).toEqual({
      change: 'aborted-only',
      state: 'aborted',
      progress: { completed: 0, total: 0 },
      startable: 0,
      dependencies: [],
      taskIssues: [],
      actions: ['reopen', 'cancel'],
    });

    expect(await snapshotDir(workspace)).toEqual(before);
  });

  it('reports unknown progress on invalid tasks.org and fails closed on missing lifecycle metadata', async () => {
    await write('tspec/changes/invalid-tasks/.tspec.yaml', [
      'schema: spec-driven-org',
      `id: ${makeUuid(300)}`,
      'slug: invalid-tasks',
      'state: active',
      'created: 2026-12-26',
      '',
    ].join('\n'));
    await write('tspec/changes/invalid-tasks/tasks.org', '* TODO Bad\n:PROPERTIES:\n:ID: not-a-uuid\n:END:\n');

    const invalidJson = await cli(['change', 'show', 'invalid-tasks', '--json']);
    expect(invalidJson.exitCode, invalidJson.stdout + invalidJson.stderr).toBe(0);
    const invalidPayload = JSON.parse(invalidJson.stdout).changes[0];
    expect(invalidPayload.progress).toEqual({ completed: null, total: null });
    expect(invalidPayload.startable).toBeNull();

    const invalidText = await cli(['change', 'show', 'invalid-tasks']);
    expect(invalidText.exitCode, invalidText.stdout + invalidText.stderr).toBe(0);
    expect(invalidText.stdout).toContain('PROGRESS    -');
    expect(invalidText.stdout).toContain('STARTABLE   -');

    await write('tspec/changes/legacy-meta/.tspec.yaml', 'schema: spec-driven-org\n');
    const invalidMeta = await cli(['change', 'show', 'legacy-meta', '--json']);
    expect(invalidMeta.exitCode).not.toBe(0);
    expect(JSON.parse(invalidMeta.stdout).status[0].message).toContain('state must be a string');

    await fs.mkdir(path.join(workspace, 'tspec', 'changes', 'no-meta'), { recursive: true });
    const missingMeta = await cli(['change', 'show', 'no-meta', '--json']);
    expect(missingMeta.exitCode).not.toBe(0);
    expect(JSON.parse(missingMeta.stdout).status[0].message).toContain('Missing Change lifecycle metadata');
  });
});
