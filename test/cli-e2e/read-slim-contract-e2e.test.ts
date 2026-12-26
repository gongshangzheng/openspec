import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { runCLI } from '../helpers/run-cli.js';

const UPSTREAM_ID = '11111111-1111-4111-8111-111111111111';
const CHANGE_ID = '22222222-2222-4222-8222-222222222222';
const AMBIG_A = 'abcdef12-1111-4111-8111-111111111111';
const AMBIG_B = 'abcdef12-2222-4222-8222-222222222222';
const CHILD_ID = 'bbbbbbbb-3333-4333-8333-333333333333';
const GRANDCHILD_ID = 'cccccccc-4444-4444-8444-444444444444';
const DONE_ID = 'dddddddd-5555-4555-8555-555555555555';
const EVIDENCE_ID = 'eeeeeeee-6666-4666-8666-666666666666';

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
        const bytes = await fs.readFile(fullPath);
        result[relPath] = createHash('sha256').update(bytes).digest('hex');
      }
    }
  }
  await walk(root);
  return result;
}

describe('read-only slim contract end-to-end regression (entry-17)', () => {
  let workspace: string;

  async function write(relPath: string, content: string): Promise<void> {
    const fullPath = path.join(workspace, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, 'utf-8');
  }

  async function cli(args: string[]) {
    return runCLI(args, { cwd: workspace, env: { NO_COLOR: '1' } });
  }

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-entry17-'));
    await write('tspec/config.yaml', 'schema: spec-driven-org\n');
    await write(
      'tspec/specs/cap/spec.org',
      [
        '#+TITLE: cap Specification',
        '',
        '* Purpose',
        'Compact spec read contract.',
        '',
        '* Requirements',
        '',
        '** Requirement: Auth login',
        'AUTH_BODY_SENTINEL',
        '',
        '*** Scenario: Valid login',
        '- *WHEN* credentials are valid',
        '- *THEN* AUTH_SCENARIO_SENTINEL succeeds',
        '',
        '** Requirement: Token refresh',
        'REFRESH_BODY_SENTINEL',
        '',
        '*** Scenario: Expired token',
        '- *WHEN* token expires',
        '- *THEN* issue a new token',
        '',
      ].join('\n')
    );
    await write(
      'tspec/fsms/flow.mmd',
      [
        '%% tspec-fsm: mode=full slug=flow lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Idle : init',
        '    Idle --> Running : start',
        '    Running --> [*] : stop',
        '',
      ].join('\n')
    );
    await write(
      'tspec/changes/audio-encoder/.tspec.yaml',
      [
        'schema: spec-driven-org',
        `id: ${UPSTREAM_ID}`,
        'slug: audio-encoder',
        'state: aborted',
        'created: 2026-12-26',
        '',
      ].join('\n')
    );
    await write(
      'tspec/changes/audio-attention/.tspec.yaml',
      [
        'schema: spec-driven-org',
        `id: ${CHANGE_ID}`,
        'slug: audio-attention',
        'state: active',
        'created: 2026-12-26',
        'depends_on:',
        `  - ${UPSTREAM_ID}`,
        '',
      ].join('\n')
    );
    await write(
      'tspec/changes/audio-attention/proposal.org',
      '#+TITLE: Audio Attention\n\n* Why\nPROPOSAL_BODY_SENTINEL\n\n* What Changes\n- Slim reads\n'
    );
    const doneCriterion = '- Verified leaf';
    const doneSha = computeCriteriaSha256(doneCriterion);
    await write(
      'tspec/changes/audio-attention/tasks.org',
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO Parent Alpha',
        ':PROPERTIES:',
        `:ID: ${AMBIG_A}`,
        ':HANDLE: parent-alpha',
        ':END:',
        '** ABORTED Prepare data',
        ':PROPERTIES:',
        `:ID: ${CHILD_ID}`,
        ':HANDLE: prepare-data',
        ':END:',
        '** TODO Train model',
        ':PROPERTIES:',
        `:ID: ${GRANDCHILD_ID}`,
        ':HANDLE: train-model',
        `:DEPENDS_ON: ${CHILD_ID}`,
        ':END:',
        '* DONE Shipped leaf',
        ':PROPERTIES:',
        `:ID: ${DONE_ID}`,
        ':HANDLE: shipped-leaf',
        ':DRIVER: orca',
        ':END:',
        '** Criteria',
        doneCriterion,
        '** Evidences',
        '*** [PASS] 2026-12-26T00:00:00.000Z Verified shipped leaf',
        ':PROPERTIES:',
        `:ID: ${EVIDENCE_ID}`,
        ':SLUG: record-1',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${doneSha}`,
        ':RECORDED_AT: 2026-12-26T00:00:00.000Z',
        ':RECORDER: reviewer',
        ':END:',
        'Passed.',
        '* TODO Sibling Beta',
        ':PROPERTIES:',
        `:ID: ${AMBIG_B}`,
        ':HANDLE: sibling-beta',
        ':END:',
        '',
      ].join('\n')
    );
  });

  afterEach(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('verifies all eleven entry-17 scenarios with zero workspace writes', async () => {
    const before = await snapshotDir(workspace);
    const canonicalRoot = await fs.realpath(workspace);

    // 1. Default top-level task tree (depth 1).
    const treeDefault = await cli(['task', 'tree', '--change', 'audio-attention', '--json']);
    expect(treeDefault.exitCode, treeDefault.stdout + treeDefault.stderr).toBe(0);
    const treeDefaultPayload = JSON.parse(treeDefault.stdout);
    expect(treeDefaultPayload.depth).toBe(1);
    expect(treeDefaultPayload.nodes.map((n: { handle: string }) => n.handle)).toEqual([
      'parent-alpha',
      'shipped-leaf',
      'sibling-beta',
    ]);
    expect(treeDefault.stdout).not.toContain(AMBIG_A);

    // 2. Explicit depth expansion.
    const treeDepth2 = await cli(['task', 'tree', '--depth', '2', '--change', 'audio-attention', '--json']);
    expect(treeDepth2.exitCode, treeDepth2.stdout + treeDepth2.stderr).toBe(0);
    expect(JSON.parse(treeDepth2.stdout).nodes[0].children.map((n: { handle: string }) => n.handle)).toEqual([
      'prepare-data',
      'train-model',
    ]);

    // 3. Subtree focus only.
    const subtree = await cli(['task', 'tree', 'parent-alpha', '--depth', '2', '--change', 'audio-attention', '--json']);
    expect(subtree.exitCode, subtree.stdout + subtree.stderr).toBe(0);
    const subtreeNodes = JSON.parse(subtree.stdout).nodes;
    expect(subtreeNodes.map((n: { handle: string }) => n.handle)).toEqual(['parent-alpha']);
    expect(subtreeNodes[0].children.map((n: { handle: string }) => n.handle)).toEqual([
      'prepare-data',
      'train-model',
    ]);
    expect(subtree.stdout).not.toContain('sibling-beta');

    // 4. Ambiguous short prefix rejected with candidate handles.
    const ambiguous = await cli(['task', 'show', 'abcdef12', '--change', 'audio-attention', '--json']);
    expect(ambiguous.exitCode).not.toBe(0);
    expect(ambiguous.stdout).toContain('parent-alpha');
    expect(ambiguous.stdout).toContain('sibling-beta');

    // 5. task current and task graph rejected as unknown_command.
    for (const retired of ['current', 'graph']) {
      const res = await cli(['task', retired, '--change', 'audio-attention', '--json']);
      expect(res.exitCode, retired).toBe(1);
      expect(JSON.parse(res.stdout).status[0]?.code).toBe('unknown_command');
    }

    // 6. Missing selector or invalid --sections rejected as usage error.
    for (const args of [
      ['task', 'list'],
      ['task', 'list', '--change', 'audio-attention'],
      ['task', 'list', 'shipped-leaf', '--change', 'audio-attention'],
      ['task', 'list', 'shipped-leaf', '--change', 'audio-attention', '--sections', 'criterion'],
    ]) {
      const res = await cli(args);
      expect(res.exitCode, args.join(' ')).not.toBe(0);
    }

    // 7. spec show default directory output (no bodies/scenarios).
    const specDirText = await cli(['spec', 'show', 'cap']);
    expect(specDirText.exitCode, specDirText.stdout + specDirText.stderr).toBe(0);
    expect(specDirText.stdout).toContain('Auth login');
    expect(specDirText.stdout).not.toContain('AUTH_BODY_SENTINEL');
    expect(specDirText.stdout).not.toContain('AUTH_SCENARIO_SENTINEL');
    const specDirJson = await cli(['spec', 'show', 'cap', '--json']);
    expect(specDirJson.exitCode, specDirJson.stdout + specDirJson.stderr).toBe(0);
    const specDirPayload = JSON.parse(specDirJson.stdout);
    expect(specDirPayload.requirements).toEqual(['Auth login', 'Token refresh']);
    expect(specDirPayload.requirementCount).toBe(2);

    // 8. Single-target change show distinguishes upstream state from task blockers.
    const changeText = await cli(['change', 'show', 'audio-attention']);
    expect(changeText.exitCode, changeText.stdout + changeText.stderr).toBe(0);
    expect(changeText.stdout).toContain('DEPENDENCIES');
    expect(changeText.stdout).toContain('audio-encoder');
    expect(changeText.stdout).toContain('TASK ISSUES');
    expect(changeText.stdout).toContain('prepare-data');
    expect(changeText.stdout).toContain('blocked by prepare-data');
    expect(changeText.stdout).not.toContain('PROPOSAL_BODY_SENTINEL');
    expect(changeText.stdout).not.toContain('Next:');
    const changeJson = await cli(['change', 'show', 'audio-attention', '--json']);
    expect(changeJson.exitCode, changeJson.stdout + changeJson.stderr).toBe(0);
    expect(JSON.parse(changeJson.stdout).changes[0]).toMatchObject({
      change: 'audio-attention',
      state: 'active',
      startable: 0,
      dependencies: [{ slug: 'audio-encoder', state: 'aborted' }],
    });

    // 9. fsm show default state list and counts without transitions.
    const fsmText = await cli(['fsm', 'show', 'flow']);
    expect(fsmText.exitCode, fsmText.stdout + fsmText.stderr).toBe(0);
    expect(fsmText.stdout).toContain('States (2):');
    expect(fsmText.stdout).toContain('Transitions: 3');
    expect(fsmText.stdout).not.toContain('-->');
    const fsmJson = await cli(['fsm', 'show', 'flow', '--json']);
    expect(fsmJson.exitCode, fsmJson.stdout + fsmJson.stderr).toBe(0);
    const fsmPayload = JSON.parse(fsmJson.stdout);
    expect(fsmPayload.stateCount).toBe(2);
    expect(fsmPayload.transitionCount).toBe(3);
    expect(fsmPayload.transitions).toBeUndefined();

    // 10. instructions default one-line description, {key, description} JSON, and on-demand --content.
    const instrText = await cli(['instructions', 'proposal', '--change', 'audio-attention']);
    expect(instrText.exitCode, instrText.stdout + instrText.stderr).toBe(0);
    expect(instrText.stdout.trim().split('\n')).toHaveLength(1);
    expect(instrText.stdout).not.toContain('--detail');
    const instrJson = await cli(['instructions', 'proposal', '--change', 'audio-attention', '--json']);
    expect(instrJson.exitCode, instrJson.stdout + instrJson.stderr).toBe(0);
    expect(Object.keys(JSON.parse(instrJson.stdout)).sort()).toEqual(['description', 'key']);
    const pageContent = await cli(['instructions', 'clarify', '--content', '--json']);
    expect(pageContent.exitCode, pageContent.stdout + pageContent.stderr).toBe(0);
    expect(typeof JSON.parse(pageContent.stdout).content).toBe('string');

    // 11. Native path module resolution for spec show (JSON, --req, and missing diagnostic).
    expect(specDirPayload.root.path).toBe(canonicalRoot);
    expect(specDirPayload.root.path.includes(path.sep)).toBe(true);
    const specReq = await cli(['spec', 'show', 'cap', '--req', 'Auth login']);
    expect(specReq.exitCode, specReq.stdout + specReq.stderr).toBe(0);
    expect(specReq.stdout).toContain('AUTH_BODY_SENTINEL');
    const specMissing = await cli(['spec', 'show', 'missing', '--json']);
    expect(specMissing.exitCode).toBe(1);
    expect(JSON.parse(specMissing.stdout).status[0]?.message).toContain(
      path.join(canonicalRoot, 'tspec', 'specs', 'missing', 'spec.org')
    );

    expect(await snapshotDir(workspace)).toEqual(before);
  }, 60_000);
});
