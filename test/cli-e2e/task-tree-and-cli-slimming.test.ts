import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SpecCommand } from '../../src/commands/spec.js';
import { loadProjectedOrgTaskGraph } from '../../src/core/org-task-graph.js';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 30000 });

const UUID_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const UUID_A1 = 'aaaaaaaa-2222-4222-8222-222222222222';
const UUID_A1A = 'aaaaaaaa-3333-4333-8333-333333333333';
const UUID_B = 'bbbbbbbb-4444-4444-8444-444444444444';
const UUID_PREFIX_1 = 'abcdef12-1111-4111-8111-111111111111';
const UUID_PREFIX_2 = 'abcdef12-2222-4222-8222-222222222222';

function tasksOrg(ids: { a?: string; a1?: string; a1a?: string; b?: string } = {}): string {
  const { a = UUID_A, a1 = UUID_A1, a1a = UUID_A1A, b = UUID_B } = ids;
  return [
    '#+TITLE: Demo Tasks',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '* TODO Top A',
    ':PROPERTIES:',
    `:ID: ${a}`,
    ':HANDLE: top-a',
    ':END:',
    '** TODO Child A1',
    ':PROPERTIES:',
    `:ID: ${a1}`,
    ':HANDLE: child-a1',
    ':END:',
    '*** TODO Grandchild A1A',
    ':PROPERTIES:',
    `:ID: ${a1a}`,
    ':HANDLE: grandchild-a1a',
    ':FILES: src/c.ts',
    ':ROLE: executor',
    ':EFFORT: S',
    ':END:',
    '**** Criteria',
    '- grandchild criteria',
    '* TODO Top B',
    ':PROPERTIES:',
    `:ID: ${b}`,
    ':HANDLE: top-b',
    ':END:',
    '** Criteria',
    '- top criteria',
    '',
  ].join('\n');
}

function nextReadyTasks(): string {
  return [
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '* TODO Ready leaf',
    ':PROPERTIES:',
    `:ID: ${UUID_A}`,
    ':HANDLE: ready-leaf',
    ':END:',
    '** Criteria',
    '- ready criteria',
    '',
  ].join('\n');
}

describe('task tree and compact read contracts', () => {
  let workspace: string;
  let changeDir: string;
  let tasksPath: string;

  async function write(file: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, 'utf-8');
  }

  async function cli(args: string[], input?: string) {
    return runCLI(args, { cwd: workspace, ...(input ? { input } : {}) });
  }

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-tree-slim-'));
    await write(
      path.join(workspace, 'tspec', 'config.yaml'),
      [
        'schema: spec-driven-org',
        'context: PROJECT_CONTEXT_SENTINEL',
        'rules:',
        '  proposal:',
        '    - PROJECT_RULE_SENTINEL',
        '',
      ].join('\n')
    );
    changeDir = path.join(workspace, 'tspec', 'changes', 'demo');
    tasksPath = path.join(changeDir, 'tasks.org');
    await write(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000001',
        'slug: demo',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    await write(
      path.join(changeDir, 'proposal.org'),
      [
        '#+TITLE: Demo change',
        '',
        '* Why',
        'A short rationale line for the summary.',
        '',
        '* What Changes',
        '- FULL_PROPOSAL_SENTINEL body that should only appear when full is requested.',
        '',
      ].join('\n')
    );
    await write(
      path.join(changeDir, 'specs', 'cap', 'spec.org'),
      [
        '* ADDED Requirements',
        '** Requirement: Delta requirement',
        'The system SHALL do the delta thing. DELTA_BODY_SENTINEL',
        '*** Scenario: Delta scenario',
        '- *WHEN* delta',
        '- *THEN* done',
        '',
      ].join('\n')
    );
    await write(tasksPath, tasksOrg());
    await write(
      path.join(workspace, 'tspec', 'specs', 'cap', 'spec.org'),
      [
        '#+TITLE: cap',
        '* Purpose',
        'Purpose text that should stay hidden.',
        '* Requirements',
        '** Requirement: Auth login',
        'The system SHALL authenticate users. AUTH_BODY_SENTINEL',
        '*** Scenario: Login works',
        '- *WHEN* user logs in',
        '- *THEN* ok LOGIN_SCENARIO_SENTINEL',
        '** Requirement: Token refresh',
        'The system SHALL refresh tokens. TOKEN_BODY_SENTINEL',
        '*** Scenario: Refresh works',
        '- *WHEN* expired',
        '- *THEN* new token',
        '',
      ].join('\n')
    );
    await write(
      path.join(workspace, 'tspec', 'fsms', 'flow.mmd'),
      [
        '%% tspec-fsm: mode=full slug=flow lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Idle : init',
        '    Idle --> Running : start [ok] / go',
        '    Running --> [*] : stop',
        '',
      ].join('\n')
    );
  });

  afterEach(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('shows top-level tasks at depth 1 and expands layers or one subtree', async () => {
    const before = await fs.readFile(tasksPath);
    const listed = await fs.readdir(changeDir);

    const flat = await cli(['task', 'tree', '--change', 'demo', '--json']);
    expect(flat.exitCode, flat.stdout + flat.stderr).toBe(0);
    const flatPayload = JSON.parse(flat.stdout);
    expect(flatPayload.depth).toBe(1);
    expect(flatPayload.focus).toBeNull();
    expect(flatPayload.nodes.map((node: { handle: string }) => node.handle)).toEqual(['top-a', 'top-b']);
    expect(flatPayload.nodes[0].childCount).toBe(1);
    expect(flatPayload.nodes[0]).not.toHaveProperty('children');
    expect(flat.stdout).not.toContain(UUID_A);
    expect(flat.stdout).not.toContain(UUID_B);

    const deep = await cli(['task', 'tree', '--change', 'demo', '--depth', '2', '--json']);
    expect(deep.exitCode, deep.stdout + deep.stderr).toBe(0);
    const deepPayload = JSON.parse(deep.stdout);
    expect(deepPayload.depth).toBe(2);
    expect(deepPayload.nodes[0].children.map((node: { handle: string }) => node.handle)).toEqual(['child-a1']);
    expect(deepPayload.nodes[0].children[0]).not.toHaveProperty('children');
    expect(deep.stdout).not.toContain('grandchild-a1a');

    const focused = await cli(['task', 'tree', 'aaaaaaaa-2222', '--change', 'demo', '--depth', '2', '--json']);
    expect(focused.exitCode, focused.stdout + focused.stderr).toBe(0);
    const focusPayload = JSON.parse(focused.stdout);
    expect(focusPayload.focus).toBe('child-a1');
    expect(focusPayload.nodes.map((node: { handle: string }) => node.handle)).toEqual(['child-a1']);
    expect(focusPayload.nodes[0].children.map((node: { handle: string }) => node.handle)).toEqual(['grandchild-a1a']);
    expect(focused.stdout).not.toContain('Top B');

    const full = await cli(['task', 'tree', '--change', 'demo', '--json', '--identity-ids', '--hierarchy', '--dispatch']);
    expect(full.exitCode, full.stdout + full.stderr).toBe(0);
    expect(full.stdout).toContain(UUID_A);
    const fullRoot = JSON.parse(full.stdout).nodes.find((node: { handle: string }) => node.handle === 'top-a');
    expect(fullRoot).toMatchObject({ id: UUID_A });
    expect(Array.isArray(fullRoot.children)).toBe(true);

    const fullDeep = await cli(['task', 'tree', '--depth', '3', '--change', 'demo', '--json', '--identity-ids', '--hierarchy', '--dispatch']);
    expect(fullDeep.exitCode, fullDeep.stdout + fullDeep.stderr).toBe(0);
    const fullGrandchild = JSON.parse(fullDeep.stdout).nodes
      .find((node: { handle: string }) => node.handle === 'top-a')
      .children.find((node: { handle: string }) => node.handle === 'child-a1')
      .children.find((node: { handle: string }) => node.handle === 'grandchild-a1a');
    expect(fullGrandchild).toMatchObject({
      id: UUID_A1A,
      parent: { id: UUID_A1 },
      files: ['src/c.ts'],
      taskRole: 'executor',
      effort: 'S',
    });
    expect(Array.isArray(fullGrandchild.children)).toBe(true);

    const text = await cli(['task', 'tree', '--change', 'demo']);
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    expect(text.stdout).toContain('top-a');
    expect(text.stdout).toContain('aaaaaaaa-1');
    expect(text.stdout).not.toContain(UUID_A);
    expect(text.stdout).toContain('hidden');

    expect(await fs.readFile(tasksPath)).toEqual(before);
    expect(await fs.readdir(changeDir)).toEqual(listed);
  });

  it('rejects invalid depth and unknown or ambiguous selectors', async () => {
    const before = await fs.readFile(tasksPath);
    const depthZero = await cli(['task', 'tree', '--depth', '0', '--change', 'demo']);
    expect(depthZero.exitCode).not.toBe(0);
    const depthNaN = await cli(['task', 'tree', '--depth', 'abc', '--change', 'demo']);
    expect(depthNaN.exitCode).not.toBe(0);
    const unknown = await cli(['task', 'tree', 'nope', '--change', 'demo']);
    expect(unknown.exitCode).not.toBe(0);

    await write(tasksPath, tasksOrg({ a: UUID_PREFIX_1, a1: UUID_PREFIX_2 }));
    const beforeAmbiguous = await fs.readFile(tasksPath);
    const ambiguous = await cli(['task', 'show', 'abcdef12', '--change', 'demo', '--json']);
    expect(ambiguous.exitCode).not.toBe(0);
    expect(ambiguous.stdout).toContain('top-a');
    expect(ambiguous.stdout).toContain('child-a1');
    expect(await fs.readFile(tasksPath)).toEqual(beforeAmbiguous);
  });

  it('resolves positional handles, short IDs, and id:<short> to the same task without full UUIDs', async () => {
    const byHandle = await cli(['task', 'show', '1.1', '--change', 'demo', '--json']);
    const byShort = await cli(['task', 'show', 'aaaaaaaa-2222', '--change', 'demo', '--json']);
    const byPrefixed = await cli(['task', 'show', 'id:aaaaaaaa-2222', '--change', 'demo', '--json']);
    expect(byHandle.exitCode, byHandle.stdout + byHandle.stderr).toBe(0);
    expect(JSON.parse(byShort.stdout).task).toEqual(JSON.parse(byHandle.stdout).task);
    expect(JSON.parse(byPrefixed.stdout).task).toEqual(JSON.parse(byHandle.stdout).task);
    const payload = JSON.parse(byHandle.stdout);
    expect(payload.task.handle).toBe('child-a1');
    expect(payload.task.shortId.length).toBeGreaterThanOrEqual(8);
    expect(byHandle.stdout).not.toContain(UUID_A1);

    const full = await cli(['task', 'show', '1.1', '--change', 'demo', '--json', '--identity-ids', '--hierarchy', '--dispatch']);
    expect(full.exitCode, full.stdout + full.stderr).toBe(0);
    expect(full.stdout).toContain(UUID_A1);
  });

  it('rejects global task list, current, graph, and done while read-only help lists next, tree, list, and show', async () => {
    const before = await fs.readFile(tasksPath);
    const filesBefore = await fs.readdir(changeDir);
    for (const action of ['current', 'graph', 'done']) {
      const result = await cli(['task', action, '--change', 'demo']);
      expect(result.exitCode, action).not.toBe(0);
      const jsonResult = await cli(['task', action, '--change', 'demo', '--json']);
      expect(jsonResult.exitCode, `${action} --json`).toBe(1);
      expect(JSON.parse(jsonResult.stdout).status[0]?.code, `${action} --json`).toBe('unknown_command');
    }
    for (const args of [
      ['task', 'list'],
      ['task', 'list', '--change', 'demo'],
      ['task', 'list', 'top-a', '--change', 'demo'],
      ['task', 'list', 'top-a', '--change', 'demo', '--sections', 'criterion'],
      ['task', 'list', 'top-a', '--change', 'demo', '--sections', 'evidence'],
      ['task', 'list', 'top-a', '--change', 'demo', '--sections', ''],
      ['task', 'list', 'top-a', '--change', 'demo', '--sections', 'criteria,evidences', '--criterion', 'c1'],
      ['task', 'list', 'top-a', '--change', 'demo', '--sections', 'criteria,evidences', '--evidence', 'e1'],
    ]) {
      const result = await cli(args);
      expect(result.exitCode, args.join(' ')).not.toBe(0);
    }
    const help = await cli(['task', '--help']);
    expect(help.exitCode).toBe(0);
    for (const name of ['next', 'tree', 'list', 'show']) {
      expect(help.stdout).toMatch(new RegExp(`^  ${name}(?:\\s|$)`, 'm'));
    }
    expect(help.stdout).not.toMatch(/^\s+(current|graph|done)\b/m);
    expect(await fs.readFile(tasksPath)).toEqual(before);
    expect(await fs.readdir(changeDir)).toEqual(filesBefore);
  });

  it('lists direct Criteria and Evidences entries without altering task tree depth, leaf count, or graph', async () => {
    const criterionUuid = '11111111-1111-4111-8111-111111111111';
    const evidenceUuid = '22222222-2222-4222-8222-222222222222';
    const childCriterionUuid = '33333333-3333-4333-8333-333333333333';
    const baseTasks = [
      '#+TITLE: Demo Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO Parent',
      ':PROPERTIES:',
      `:ID: ${UUID_A}`,
      ':HANDLE: parent-task',
      ':END:',
      '** TODO Leaf',
      ':PROPERTIES:',
      `:ID: ${UUID_A1}`,
      ':HANDLE: leaf-task',
      ':END:',
      '',
    ].join('\n');
    await write(tasksPath, baseTasks);
    const baseTree = JSON.parse((await cli(['task', 'tree', '--depth', '3', '--change', 'demo', '--json'])).stdout);
    const baseGraph = await loadProjectedOrgTaskGraph({ changeDir, sourcePath: tasksPath, mode: 'readonly' });
    expect(baseGraph.missing).toBe(false);

    const enrichedTasks = [
      '#+TITLE: Demo Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO Parent',
      ':PROPERTIES:',
      `:ID: ${UUID_A}`,
      ':HANDLE: parent-task',
      ':END:',
      '** Criteria',
      '*** Parent criterion',
      ':PROPERTIES:',
      `:ID: ${childCriterionUuid}`,
      ':SLUG: parent-criterion',
      ':VERIFIER: intelligence',
      ':END:',
      'Parent criterion body sentinel.',
      '** TODO Leaf',
      ':PROPERTIES:',
      `:ID: ${UUID_A1}`,
      ':HANDLE: leaf-task',
      ':END:',
      '*** Criteria',
      '**** First check',
      ':PROPERTIES:',
      `:ID: ${criterionUuid}`,
      ':SLUG: first-check',
      ':VERIFIER: script:checks/run.py',
      ':INPUT: {"secret":"INPUT_SENTINEL"}',
      ':END:',
      'CRITERION_BODY_SENTINEL',
      '***** Deeper body heading',
      'Should not become a criterion entry.',
      '*** Evidences',
      '**** Run log',
      ':PROPERTIES:',
      `:ID: ${evidenceUuid}`,
      ':SLUG: run-log',
      ':END:',
      'EVIDENCE_BODY_SENTINEL',
      '',
    ].join('\n');
    await write(tasksPath, enrichedTasks);
    const before = await fs.readFile(tasksPath);
    const filesBefore = await fs.readdir(changeDir);

    const enrichedTree = JSON.parse((await cli(['task', 'tree', '--depth', '3', '--change', 'demo', '--json'])).stdout);
    const enrichedGraph = await loadProjectedOrgTaskGraph({ changeDir, sourcePath: tasksPath, mode: 'readonly' });
    expect(enrichedTree.nodes).toEqual(baseTree.nodes);
    expect(enrichedGraph.missing).toBe(false);
    if (!baseGraph.missing && !enrichedGraph.missing) {
      expect(enrichedGraph.graph.nodes.map((node) => node.id)).toEqual(baseGraph.graph.nodes.map((node) => node.id));
      expect(enrichedGraph.graph.edges).toEqual(baseGraph.graph.edges);
    }

    const both = await cli(['task', 'list', 'leaf-task', '--change', 'demo', '--sections', 'criteria,evidences', '--json']);
    expect(both.exitCode, both.stdout + both.stderr).toBe(0);
    const bothPayload = JSON.parse(both.stdout);
    expect(bothPayload.task).toBe('leaf-task');
    expect(bothPayload.sections).toEqual(['criteria', 'evidences']);
    expect(bothPayload.criteria).toEqual([{ slug: 'first-check', title: 'First check' }]);
    expect(bothPayload.evidences).toEqual([{ slug: 'run-log', title: 'Run log' }]);
    for (const forbidden of [
      UUID_A1,
      criterionUuid,
      evidenceUuid,
      'CRITERION_BODY_SENTINEL',
      'EVIDENCE_BODY_SENTINEL',
      'INPUT_SENTINEL',
      'VERIFIER',
      'parent-criterion',
      'Deeper body heading',
    ]) {
      expect(both.stdout).not.toContain(forbidden);
    }

    const criteriaOnly = await cli(['task', 'list', 'leaf-task', '--change', 'demo', '--sections', 'criteria', '--json']);
    expect(criteriaOnly.exitCode, criteriaOnly.stdout + criteriaOnly.stderr).toBe(0);
    const criteriaPayload = JSON.parse(criteriaOnly.stdout);
    expect(criteriaPayload.criteria).toEqual([{ slug: 'first-check', title: 'First check' }]);
    expect(criteriaPayload).not.toHaveProperty('evidences');

    const evidencesOnly = await cli(['task', 'list', 'leaf-task', '--change', 'demo', '--sections', 'evidences', '--json']);
    expect(evidencesOnly.exitCode, evidencesOnly.stdout + evidencesOnly.stderr).toBe(0);
    const evidencesPayload = JSON.parse(evidencesOnly.stdout);
    expect(evidencesPayload.evidences).toEqual([{ slug: 'run-log', title: 'Run log' }]);
    expect(evidencesPayload).not.toHaveProperty('criteria');

    const text = await cli(['task', 'list', 'leaf-task', '--change', 'demo', '--sections', 'criteria,evidences']);
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    expect(text.stdout).toContain('first-check');
    expect(text.stdout).toContain('First check');
    expect(text.stdout).toContain('run-log');
    expect(text.stdout).toContain('Run log');
    expect(text.stdout).not.toContain('CRITERION_BODY_SENTINEL');
    expect(text.stdout).not.toContain('INPUT_SENTINEL');
    expect(text.stdout).not.toContain(criterionUuid);

    const parentEmptyEvidences = await cli(['task', 'list', 'parent-task', '--change', 'demo', '--sections', 'evidences', '--json']);
    expect(parentEmptyEvidences.exitCode, parentEmptyEvidences.stdout + parentEmptyEvidences.stderr).toBe(0);
    expect(JSON.parse(parentEmptyEvidences.stdout).evidences).toEqual([]);

    expect(await fs.readFile(tasksPath)).toEqual(before);
    expect(await fs.readdir(changeDir)).toEqual(filesBefore);
  });

  it('filters task tree with --tag respecting explicit membership, depth, subtree focus, and dynamic updates without writes', async () => {
    const uuidConsumer = 'cccccccc-5555-4555-8555-555555555555';
    const taggedTasks = (withDeepGpu: boolean) => [
      '#+TITLE: Tagged Demo',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* DONE Parent A :gpu:',
      ':PROPERTIES:',
      `:ID: ${UUID_A}`,
      ':HANDLE: parent-a',
      ':END:',
      '** TODO Middle A1',
      ':PROPERTIES:',
      `:ID: ${UUID_A1}`,
      ':HANDLE: middle-a1',
      ':END:',
      `*** TODO Deep A1A${withDeepGpu ? ' :gpu:' : ''}`,
      ':PROPERTIES:',
      `:ID: ${UUID_A1A}`,
      ':HANDLE: deep-a1a',
      ':END:',
      '**** Criteria',
      '- deep check',
      '* TODO Plain B',
      ':PROPERTIES:',
      `:ID: ${UUID_B}`,
      ':HANDLE: plain-b',
      ':END:',
      '**** Criteria',
      '- plain check',
      '* TODO Waiter',
      ':PROPERTIES:',
      `:ID: ${uuidConsumer}`,
      ':HANDLE: waiter',
      ':DEPENDS_ON: tag:gpu',
      ':END:',
      '** Criteria',
      '- waiter check',
      '',
    ].join('\n');

    await write(tasksPath, taggedTasks(true));
    const before = await fs.readFile(tasksPath);
    const filesBefore = await fs.readdir(changeDir);

    const depth3 = await cli(['task', 'tree', '--tag', 'gpu', '--depth', '3', '--change', 'demo', '--json']);
    expect(depth3.exitCode, depth3.stdout + depth3.stderr).toBe(0);
    const depth3Payload = JSON.parse(depth3.stdout);
    expect(depth3Payload.tag).toBe('gpu');
    expect(depth3Payload.nodes.map((node: { handle: string; level: number }) => ({
      handle: node.handle,
      level: node.level,
    }))).toEqual([{ handle: 'parent-a', level: 1 }]);
    expect(depth3Payload.nodes[0].children.map((node: { handle: string; level: number }) => ({
      handle: node.handle,
      level: node.level,
    }))).toEqual([{ handle: 'deep-a1a', level: 3 }]);
    expect(depth3.stdout).not.toContain('middle-a1');
    expect(depth3.stdout).not.toContain('plain-b');
    expect(depth3Payload.truncation).toBeUndefined();

    const depth3Text = await cli(['task', 'tree', '--tag', 'gpu', '--depth', '3', '--change', 'demo']);
    expect(depth3Text.exitCode, depth3Text.stdout + depth3Text.stderr).toBe(0);
    expect(depth3Text.stdout).toContain('parent-a');
    expect(depth3Text.stdout).toContain('deep-a1a');
    expect(depth3Text.stdout).not.toContain('middle-a1');

    const depth2 = await cli(['task', 'tree', '--tag', 'gpu', '--depth', '2', '--change', 'demo', '--json']);
    expect(depth2.exitCode, depth2.stdout + depth2.stderr).toBe(0);
    const depth2Payload = JSON.parse(depth2.stdout);
    expect(depth2Payload.nodes[0].children).toEqual([]);
    expect(depth2Payload.truncation).toMatchObject({
      visibleTaskCount: 1,
      hiddenTaskCount: 1,
      totalTaskCount: 2,
      depth: 2,
      expandArgs: ['task', 'tree', '--tag', 'gpu', '--depth', '3', '--change', 'demo', '--json'],
    });

    const depth1 = await cli(['task', 'tree', '--tag', 'gpu', '--change', 'demo', '--json']);
    expect(depth1.exitCode, depth1.stdout + depth1.stderr).toBe(0);
    const depth1Payload = JSON.parse(depth1.stdout);
    expect(depth1Payload.depth).toBe(1);
    expect(depth1Payload.nodes.map((node: { handle: string }) => node.handle)).toEqual(['parent-a']);
    expect(depth1Payload.nodes[0]).not.toHaveProperty('children');

    const focused = await cli(['task', 'tree', 'middle-a1', '--tag', 'gpu', '--depth', '2', '--change', 'demo', '--json']);
    expect(focused.exitCode, focused.stdout + focused.stderr).toBe(0);
    const focusedPayload = JSON.parse(focused.stdout);
    expect(focusedPayload.focus).toBe('middle-a1');
    expect(focusedPayload.nodes.map((node: { handle: string; level: number }) => ({
      handle: node.handle,
      level: node.level,
    }))).toEqual([{ handle: 'deep-a1a', level: 2 }]);

    const badTag = await cli(['task', 'tree', '--tag', 'bad:tag', '--change', 'demo']);
    expect(badTag.exitCode).not.toBe(0);

    const beforeBlockedRunnable = JSON.parse((await cli(['task', 'next', '--runnable', '--change', 'demo', '--json'])).stdout);
    expect(beforeBlockedRunnable.runnable.startable.map((task: { handle: string }) => task.handle)).not.toContain('waiter');

    const beforeChangeList = JSON.parse((await cli(['change', 'list', '--json'])).stdout);
    const demoBefore = beforeChangeList.changes.find((entry: { name: string }) => entry.name === 'demo');
    expect(await fs.readFile(tasksPath)).toEqual(before);
    expect(await fs.readdir(changeDir)).toEqual(filesBefore);

    await write(tasksPath, taggedTasks(false));
    const afterUpdateTree = JSON.parse((await cli(['task', 'tree', '--tag', 'gpu', '--depth', '3', '--change', 'demo', '--json'])).stdout);
    expect(afterUpdateTree.nodes[0].children).toEqual([]);
    const afterUpdateRunnable = JSON.parse((await cli(['task', 'next', '--runnable', '--change', 'demo', '--json'])).stdout);
    expect(afterUpdateRunnable.runnable.startable.map((task: { handle: string }) => task.handle)).not.toContain('waiter');
    const afterChangeList = JSON.parse((await cli(['change', 'list', '--json'])).stdout);
    const demoAfter = afterChangeList.changes.find((entry: { name: string }) => entry.name === 'demo');
    expect(demoAfter.totalTasks).toBe(demoBefore.totalTasks);
  });

  it('keeps repeated read queries isolated from write deltas, cursors, and change statistics', async () => {
    const beforeBytes = await fs.readFile(tasksPath);
    const filesBefore = await fs.readdir(changeDir);

    const changeFirst = JSON.parse((await cli(['change', 'list', '--json'])).stdout);
    const runnableFirst = JSON.parse((await cli(['task', 'next', '--runnable', '--change', 'demo', '--json'])).stdout);
    const treeFiltered = JSON.parse((await cli(['task', 'tree', '--depth', '1', '--change', 'demo', '--json'])).stdout);
    const listRes = JSON.parse((await cli(['task', 'list', 'top-b', '--change', 'demo', '--sections', 'criteria,evidences', '--json'])).stdout);
    const showRes = JSON.parse((await cli(['task', 'show', 'top-b', '--change', 'demo', '--json'])).stdout);
    const runnableSecond = JSON.parse((await cli(['task', 'next', '--runnable', '--change', 'demo', '--json'])).stdout);
    const changeSecond = JSON.parse((await cli(['change', 'list', '--json'])).stdout);

    expect(treeFiltered.nodes).toHaveLength(2);
    expect(listRes.criteria).toEqual([]);
    expect(listRes.evidences).toEqual([]);
    expect(showRes.task.handle).toBe('top-b');
    expect(runnableSecond).toEqual(runnableFirst);
    expect(changeSecond).toEqual(changeFirst);

    const demoSummary = changeSecond.changes.find((entry: { name: string }) => entry.name === 'demo');
    expect(demoSummary.startableTasks ?? runnableSecond.runnable.startable.length).toBe(runnableSecond.runnable.startable.length);
    for (const payload of [treeFiltered, listRes, showRes, runnableSecond]) {
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toMatch(/delta|cursor|observed|previousCount|notifications/i);
    }
    expect(await fs.readFile(tasksPath)).toEqual(beforeBytes);
    expect(await fs.readdir(changeDir)).toEqual(filesBefore);
  });

  it('keeps task next output short while the internal graph interface keeps full IDs', async () => {
    await write(tasksPath, nextReadyTasks());
    const before = await fs.readFile(tasksPath);
    const filesBefore = await fs.readdir(changeDir);
    const next = await cli(['task', 'next', '--runnable', '--change', 'demo', '--json', '--identity-ids', '--hierarchy', '--dispatch']);
    expect(next.exitCode, next.stdout + next.stderr).toBe(0);
    expect(next.stdout).toContain(UUID_A);

    const compact = await cli(['task', 'next', '--change', 'demo', '--json']);
    expect(compact.exitCode, compact.stdout + compact.stderr).toBe(0);
    const nextPayload = JSON.parse(compact.stdout);
    expect(nextPayload.groups).toEqual([
      { change: 'demo', tasks: [{ task: 'ready-leaf', title: 'Ready leaf' }] },
    ]);
    expect(compact.stdout).not.toContain(UUID_A);

    const text = await cli(['task', 'next', '--change', 'demo']);
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    expect(text.stdout).toContain('ready-leaf');
    expect(text.stdout).not.toContain(UUID_A);

    const loaded = await loadProjectedOrgTaskGraph({
      changeDir,
      sourcePath: tasksPath,
      mode: 'readonly',
    });
    expect(loaded.missing).toBe(false);
    if (!loaded.missing) {
      expect(loaded.graph.nodes.some((node) => node.id === UUID_A)).toBe(true);
      expect(loaded.graph.edges.every((edge) => typeof edge.fromTaskId === 'string')).toBe(true);
    }
    expect(await fs.readFile(tasksPath)).toEqual(before);
    expect(await fs.readdir(changeDir)).toEqual(filesBefore);
  });

  it('slims spec show by default and expands one requirement through --req', async () => {
    const before = await fs.readFile(path.join(workspace, 'tspec', 'specs', 'cap', 'spec.org'));
    const text = await cli(['spec', 'show', 'cap']);
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    expect(text.stdout).toContain('Auth login');
    expect(text.stdout).toContain('Token refresh');
    expect(text.stdout).not.toContain('AUTH_BODY_SENTINEL');
    expect(text.stdout).not.toContain('LOGIN_SCENARIO_SENTINEL');

    const json = await cli(['spec', 'show', 'cap', '--json']);
    expect(json.exitCode, json.stdout + json.stderr).toBe(0);
    const payload = JSON.parse(json.stdout);
    expect(payload.id).toBe('cap');
    expect(payload.requirementCount).toBe(2);
    expect(payload.requirements).toEqual(['Auth login', 'Token refresh']);

    const one = await cli(['spec', 'show', 'cap', '--req', 'Auth login', '--json']);
    expect(one.exitCode, one.stdout + one.stderr).toBe(0);
    const onePayload = JSON.parse(one.stdout);
    expect(onePayload.requirementCount).toBe(1);
    expect(onePayload.requirements).toHaveLength(1);
    expect(onePayload.requirements[0].text).toContain('AUTH_BODY_SENTINEL');
    expect(onePayload.requirements[0].scenarios[0].rawText).toContain('LOGIN_SCENARIO_SENTINEL');
    expect(one.stdout).not.toContain('Token refresh');
    expect(one.stdout).not.toContain('TOKEN_BODY_SENTINEL');

    const oneText = await cli(['spec', 'show', 'cap', '--req', 'Auth login']);
    expect(oneText.exitCode, oneText.stdout + oneText.stderr).toBe(0);
    expect(oneText.stdout).toContain('Requirement: Auth login');
    expect(oneText.stdout).toContain('AUTH_BODY_SENTINEL');
    expect(oneText.stdout).toContain('LOGIN_SCENARIO_SENTINEL');
    expect(oneText.stdout).not.toContain('Token refresh');
    expect(oneText.stdout).not.toContain('TOKEN_BODY_SENTINEL');

    const fullText = await cli(['spec', 'show', 'cap', '--full']);
    expect(fullText.exitCode).not.toBe(0);

    const unknownReq = await cli(['spec', 'show', 'cap', '--req', 'Missing requirement']);
    expect(unknownReq.exitCode).not.toBe(0);
    expect(unknownReq.stdout + unknownReq.stderr).toContain('Auth login');
    expect(unknownReq.stdout + unknownReq.stderr).toContain('Token refresh');

    const unknownReqJson = await cli(['spec', 'show', 'cap', '--req', 'Missing requirement', '--json']);
    expect(unknownReqJson.exitCode).not.toBe(0);
    const unknownReqPayload = JSON.parse(unknownReqJson.stdout);
    expect(unknownReqPayload.status[0].message).toContain('Auth login');
    expect(unknownReqPayload.status[0].message).toContain('Token refresh');
    for (const retired of [
      ['--requirements'],
      ['--no-scenarios'],
      ['--requirement', '1'],
    ]) {
      const result = await cli(['spec', 'show', 'cap', ...retired]);
      expect(result.exitCode, retired.join(' ')).not.toBe(0);
    }
    expect(await fs.readFile(path.join(workspace, 'tspec', 'specs', 'cap', 'spec.org'))).toEqual(before);
  });

  it('slims change show to summary and sections while --section reads one proposal section', async () => {
    const proposalPath = path.join(changeDir, 'proposal.org');
    const before = await fs.readFile(proposalPath);
    const text = await cli(['change', 'show', 'demo']);
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    expect(text.stdout).toContain('demo');
    expect(text.stdout).toContain('Why');
    expect(text.stdout).toContain('What Changes');
    expect(text.stdout).toContain('Next:');
    expect(text.stdout).not.toContain('FULL_PROPOSAL_SENTINEL');
    expect(text.stdout).not.toContain('DELTA_BODY_SENTINEL');

    const json = await cli(['change', 'show', 'demo', '--json']);
    expect(json.exitCode, json.stdout + json.stderr).toBe(0);
    const payload = JSON.parse(json.stdout);
    expect(payload.id).toBe('demo');
    expect(payload.sections).toEqual(['Why', 'What Changes']);
    expect(typeof payload.summary).toBe('string');
    expect(payload.deltas).toBeUndefined();
    expect(json.stdout).not.toContain('FULL_PROPOSAL_SENTINEL');
    expect(json.stdout).not.toContain('DELTA_BODY_SENTINEL');

    const section = await cli(['change', 'show', 'demo', '--section', 'What Changes', '--json']);
    expect(section.exitCode, section.stdout + section.stderr).toBe(0);
    const sectionPayload = JSON.parse(section.stdout);
    expect(sectionPayload.section.name).toBe('What Changes');
    expect(sectionPayload.section.body).toContain('FULL_PROPOSAL_SENTINEL');
    expect(sectionPayload.root).toBeDefined();
    expect(sectionPayload.deltas).toBeUndefined();
    expect(section.stdout).not.toContain('DELTA_BODY_SENTINEL');

    const whySection = await cli(['change', 'show', 'demo', '--section', 'Why', '--json']);
    expect(whySection.exitCode, whySection.stdout + whySection.stderr).toBe(0);
    const whyPayload = JSON.parse(whySection.stdout);
    expect(whyPayload.section.name).toBe('Why');
    expect(whyPayload.section.body).toContain('A short rationale line for the summary.');
    expect(whySection.stdout).not.toContain('FULL_PROPOSAL_SENTINEL');
    expect(whySection.stdout).not.toContain('DELTA_BODY_SENTINEL');

    const sectionText = await cli(['change', 'show', 'demo', '--section', 'What Changes']);
    expect(sectionText.exitCode, sectionText.stdout + sectionText.stderr).toBe(0);
    expect(sectionText.stdout).toContain('Section: What Changes');
    expect(sectionText.stdout).toContain('FULL_PROPOSAL_SENTINEL');
    expect(sectionText.stdout).not.toContain('DELTA_BODY_SENTINEL');

    const unknownSection = await cli(['change', 'show', 'demo', '--section', 'Missing section']);
    expect(unknownSection.exitCode).not.toBe(0);
    expect(unknownSection.stdout + unknownSection.stderr).toContain('Why');
    expect(unknownSection.stdout + unknownSection.stderr).toContain('What Changes');

    const unknownSectionJson = await cli(['change', 'show', 'demo', '--section', 'Missing section', '--json']);
    expect(unknownSectionJson.exitCode).not.toBe(0);
    const unknownSectionPayload = JSON.parse(unknownSectionJson.stdout);
    expect(unknownSectionPayload.status[0].message).toContain('Why');
    expect(unknownSectionPayload.status[0].message).toContain('What Changes');

    const full = await cli(['change', 'show', 'demo', '--full']);
    expect(full.exitCode).not.toBe(0);
    expect(await fs.readFile(proposalPath)).toEqual(before);
  });

  it('slims fsm show to states and counts and expands transitions through filters', async () => {
    const flowPath = path.join(workspace, 'tspec', 'fsms', 'flow.mmd');
    const before = await fs.readFile(flowPath);

    const text = await cli(['fsm', 'show', 'flow']);
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    expect(text.stdout).toContain('Idle');
    expect(text.stdout).toContain('Running');
    expect(text.stdout).toContain('2');
    expect(text.stdout).toContain('3');
    expect(text.stdout).not.toContain('-->');

    const json = await cli(['fsm', 'show', 'flow', '--json']);
    expect(json.exitCode, json.stdout + json.stderr).toBe(0);
    const payload = JSON.parse(json.stdout);
    expect(payload.stateCount).toBe(2);
    expect(payload.transitionCount).toBe(3);
    expect(payload.transitions).toBeUndefined();
    expect(payload.states.map((state: { id: string }) => state.id)).toEqual(['Idle', 'Running']);

    const byEvent = await cli(['fsm', 'show', 'flow', '--event', 'start', '--json']);
    expect(byEvent.exitCode, byEvent.stdout + byEvent.stderr).toBe(0);
    const eventPayload = JSON.parse(byEvent.stdout);
    expect(eventPayload.filters).toEqual({ event: 'start' });
    expect(eventPayload.transitions).toHaveLength(1);
    expect(eventPayload.transitions[0].guard).toBe('ok');
    expect(eventPayload.states.map((state: { id: string }) => state.id)).toEqual(['Idle', 'Running']);

    const byState = await cli(['fsm', 'show', 'flow', '--state', 'Idle', '--json']);
    expect(byState.exitCode, byState.stdout + byState.stderr).toBe(0);
    const statePayload = JSON.parse(byState.stdout);
    expect(statePayload.filters).toEqual({ state: 'Idle' });
    expect(statePayload.states.map((state: { id: string }) => state.id)).toEqual(['Idle']);
    expect(statePayload.transitions).toHaveLength(2);

    const intersected = await cli(['fsm', 'show', 'flow', '--state', 'Idle', '--event', 'start', '--json']);
    expect(intersected.exitCode, intersected.stdout + intersected.stderr).toBe(0);
    expect(JSON.parse(intersected.stdout)).toMatchObject({
      filters: { state: 'Idle', event: 'start' },
      stateCount: 2,
      transitionCount: 1,
    });

    const disjoint = await cli(['fsm', 'show', 'flow', '--state', 'Idle', '--event', 'stop', '--json']);
    expect(disjoint.exitCode, disjoint.stdout + disjoint.stderr).toBe(0);
    expect(JSON.parse(disjoint.stdout)).toMatchObject({
      filters: { state: 'Idle', event: 'stop' },
      stateCount: 0,
      transitionCount: 0,
      states: [],
      transitions: [],
    });

    const unknownState = await cli(['fsm', 'show', 'flow', '--state', 'Missing', '--json']);
    expect(unknownState.exitCode).not.toBe(0);
    expect(JSON.parse(unknownState.stdout).status[0].message).toContain('Available states: Idle, Running');

    const unknownEvent = await cli(['fsm', 'show', 'flow', '--event', 'missing', '--json']);
    expect(unknownEvent.exitCode).not.toBe(0);
    expect(JSON.parse(unknownEvent.stdout).status[0].message).toContain('Available events: init, start, stop');

    const full = await cli(['fsm', 'show', 'flow', '--full', '--json']);
    expect(full.exitCode).not.toBe(0);
    expect(await fs.readFile(flowPath)).toEqual(before);
  });

  it('rejects full expansion and cache-bypass aliases on read and validation surfaces', async () => {
    const specFile = path.join(workspace, 'tspec', 'specs', 'cap', 'spec.org');
    const proposalFile = path.join(changeDir, 'proposal.org');
    const specBefore = await fs.readFile(specFile);
    const proposalBefore = await fs.readFile(proposalFile);
    const tasksBefore = await fs.readFile(tasksPath);
    const filesBefore = await fs.readdir(changeDir);

    const cases: Array<{ args: string[]; expectedFlag: string }> = [
      { args: ['task', 'tree', '--full', '--change', 'demo', '--json'], expectedFlag: '--full' },
      { args: ['task', 'show', '1', '--full', '--change', 'demo', '--json'], expectedFlag: '--full' },
      { args: ['task', 'next', '--full', '--change', 'demo', '--json'], expectedFlag: '--full' },
      { args: ['change', 'show', 'demo', '--full', '--json'], expectedFlag: '--full' },
      { args: ['spec', 'show', 'cap', '--full', '--json'], expectedFlag: '--full' },
      { args: ['fsm', 'show', 'flow', '--full', '--json'], expectedFlag: '--full' },
      { args: ['instructions', 'proposal', '--change', 'demo', '--full'], expectedFlag: '--full' },
      { args: ['instructions', 'proposal', '--change', 'demo', '--full', '--json'], expectedFlag: '--full' },
      { args: ['change', 'validate', 'demo', '--full'], expectedFlag: '--full' },
      { args: ['change', 'validate', 'demo', '--full', '--json'], expectedFlag: '--full' },
      { args: ['change', 'validate', 'demo', '--cache'], expectedFlag: '--cache' },
      { args: ['spec', 'validate', 'cap', '--requirement', '1'], expectedFlag: '--requirement' },
      { args: ['spec', 'validate', 'cap', '--requirement', '1', '--json'], expectedFlag: '--requirement' },
      { args: ['spec', 'validate', 'cap', '--requirements'], expectedFlag: '--requirements' },
      { args: ['spec', 'validate', 'cap', '--requirements', '--json'], expectedFlag: '--requirements' },
      { args: ['spec', 'validate', 'cap', '--no-scenarios'], expectedFlag: '--no-scenarios' },
      { args: ['spec', 'validate', 'cap', '--no-scenarios', '--json'], expectedFlag: '--no-scenarios' },
      { args: ['spec', 'validate', 'cap', '--full'], expectedFlag: '--full' },
      { args: ['spec', 'validate', 'cap', '--full', '--json'], expectedFlag: '--full' },
      { args: ['spec', 'validate', 'cap', '--no-cache'], expectedFlag: '--no-cache' },
      { args: ['spec', 'validate', 'cap', '--no-cache', '--json'], expectedFlag: '--no-cache' },
    ];

    for (const { args, expectedFlag } of cases) {
      const result = await cli(args);
      expect(result.exitCode, args.join(' ')).not.toBe(0);
      const output = result.stdout + result.stderr;
      expect(output, args.join(' ')).toContain(`unknown option '${expectedFlag}'`);
      expect(output, args.join(' ')).not.toContain('AUTH_BODY_SENTINEL');
      expect(output, args.join(' ')).not.toContain('LOGIN_SCENARIO_SENTINEL');
      expect(output, args.join(' ')).not.toContain('TOKEN_BODY_SENTINEL');
      expect(output, args.join(' ')).not.toContain('DELTA_BODY_SENTINEL');
    }

    expect(await fs.readFile(specFile)).toEqual(specBefore);
    expect(await fs.readFile(proposalFile)).toEqual(proposalBefore);
    expect(await fs.readFile(tasksPath)).toEqual(tasksBefore);
    expect(await fs.readdir(changeDir)).toEqual(filesBefore);
  });

  it('uses native path.join expectations for spec show and task show diagnostics without mutating files', async () => {
    const canonicalWorkspace = realpathSync.native(workspace);
    const specFile = path.join(workspace, 'tspec', 'specs', 'cap', 'spec.org');
    const specsBefore = await fs.readdir(path.join(workspace, 'tspec', 'specs'));
    const specBefore = await fs.readFile(specFile);
    const tasksBefore = await fs.readFile(tasksPath);
    const filesBefore = await fs.readdir(changeDir);

    const specMissing = await cli(['spec', 'show', 'missing-cap', '--json']);
    expect(specMissing.exitCode).toBe(1);
    expect(JSON.parse(specMissing.stdout).status[0]?.message).toContain(
      path.join(canonicalWorkspace, 'tspec', 'specs', 'missing-cap', 'spec.org')
    );

    const specOne = await cli(['spec', 'show', 'cap', '--req', 'Auth login', '--json']);
    expect(specOne.exitCode, specOne.stdout + specOne.stderr).toBe(0);
    expect(JSON.parse(specOne.stdout).requirementCount).toBe(1);

    const originalCwd = process.cwd();
    try {
      process.chdir(workspace);
      await expect(new SpecCommand().show('missing-cap')).rejects.toThrow(
        path.join('tspec', 'specs', 'missing-cap', 'spec.org')
      );
    } finally {
      process.chdir(originalCwd);
    }

    const taskMissing = await cli(['task', 'show', 'missing-leaf', '--change', 'demo', '--json']);
    expect(taskMissing.exitCode).toBe(1);
    expect(JSON.parse(taskMissing.stdout).status[0]?.message).toContain(
      path.join(canonicalWorkspace, 'tspec', 'changes', 'demo', 'tasks.org')
    );

    const emptyChangeDir = path.join(workspace, 'tspec', 'changes', 'missing-tasks-demo');
    await write(
      path.join(emptyChangeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000003',
        'slug: missing-tasks-demo',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    const missingTasks = await cli(['task', 'show', 'top-a', '--change', 'missing-tasks-demo', '--json']);
    expect(missingTasks.exitCode).toBe(1);
    expect(JSON.parse(missingTasks.stdout).status[0]?.message).toContain(
      path.join(canonicalWorkspace, 'tspec', 'changes', 'missing-tasks-demo', 'tasks.org')
    );
    expect(await fs.readdir(emptyChangeDir)).toEqual(['.tspec.yaml']);

    const dispatchShow = await cli(['task', 'show', 'grandchild-a1a', '--dispatch', '--change', 'demo', '--json']);
    expect(dispatchShow.exitCode, dispatchShow.stdout + dispatchShow.stderr).toBe(0);
    expect(JSON.parse(dispatchShow.stdout).task.files).toEqual(['src/c.ts']);

    expect(await fs.readdir(path.join(workspace, 'tspec', 'specs'))).toEqual(specsBefore);
    expect(await fs.readFile(specFile)).toEqual(specBefore);
    expect(await fs.readFile(tasksPath)).toEqual(tasksBefore);
    expect(await fs.readdir(changeDir)).toEqual(filesBefore);
  });

  it('slims instructions to one line and reads details by key', async () => {
    const before = await fs.readFile(tasksPath);
    const proposal = await cli(['instructions', 'proposal', '--change', 'demo']);
    expect(proposal.exitCode, proposal.stdout + proposal.stderr).toBe(0);
    expect(proposal.stdout.trim().split('\n')).toHaveLength(1);
    expect(proposal.stdout).toContain('--detail <key>');
    expect(proposal.stdout).not.toContain('<rules>');
    expect(proposal.stdout).not.toContain('<template>');
    expect(proposal.stdout).not.toContain('PROJECT_CONTEXT_SENTINEL');
    expect(proposal.stdout).not.toContain('PROJECT_RULE_SENTINEL');

    const apply = await cli(['instructions', 'apply', '--change', 'demo']);
    expect(apply.exitCode, apply.stdout + apply.stderr).toBe(0);
    expect(apply.stdout).toContain('--detail <key>');
    expect(apply.stdout).toContain('Role Contract');

    const archive = await cli(['instructions', 'archive', '--change', 'demo']);
    expect(archive.exitCode, archive.stdout + archive.stderr).toBe(0);
    expect(archive.stdout.trim().split('\n')).toHaveLength(1);
    expect(archive.stdout).toContain('--detail <key>');

    const json = await cli(['instructions', 'proposal', '--change', 'demo', '--json']);
    expect(json.exitCode, json.stdout + json.stderr).toBe(0);
    const payload = JSON.parse(json.stdout);
    expect(payload.artifactId).toBe('proposal');
    expect(payload.changeName).toBe('demo');
    expect(payload.hint).toContain('--detail <key>');
    expect(payload.detailPath).toContain('--detail <key>');
    expect(payload.details).toEqual(expect.arrayContaining(['instruction', 'rules', 'template']));
    expect(payload.rules).toBeUndefined();
    expect(payload.template).toBeUndefined();
    expect(payload.context).toBeUndefined();
    expect(json.stdout).not.toContain('PROJECT_CONTEXT_SENTINEL');
    expect(json.stdout).not.toContain('PROJECT_RULE_SENTINEL');

    const details = await cli(['instructions', 'proposal', '--change', 'demo', '--detail', 'rules', '--json']);
    expect(details.exitCode, details.stdout + details.stderr).toBe(0);
    expect(JSON.parse(details.stdout).detail).toMatchObject({ key: 'rules' });
    expect(details.stdout).toContain('PROJECT_RULE_SENTINEL');
    const template = await cli(['instructions', 'proposal', '--change', 'demo', '--detail', 'template', '--json']);
    expect(template.exitCode, template.stdout + template.stderr).toBe(0);
    expect(JSON.parse(template.stdout).detail).toMatchObject({ key: 'template' });
    const context = await cli(['instructions', 'proposal', '--change', 'demo', '--detail', 'context', '--json']);
    expect(context.exitCode, context.stdout + context.stderr).toBe(0);
    expect(JSON.parse(context.stdout).detail.value).toContain('PROJECT_CONTEXT_SENTINEL');
    const detailText = await cli(['instructions', 'proposal', '--change', 'demo', '--detail', 'rules']);
    expect(detailText.exitCode, detailText.stdout + detailText.stderr).toBe(0);
    expect(detailText.stdout).toContain('PROJECT_RULE_SENTINEL');
    const full = await cli(['instructions', 'proposal', '--change', 'demo', '--full', '--json']);
    expect(full.exitCode).toBe(1);
    expect(JSON.parse(full.stdout).status[0]).toMatchObject({
      code: 'unknown_option',
      message: "unknown option '--full'",
    });
    expect(await fs.readFile(tasksPath)).toEqual(before);
  }, 30000);
});

describe('task named field projection contract (4d8b3e6f)', () => {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const PARENT_ID = '11111111-1111-4111-8111-111111111111';
  const FIRST_ID = '22222222-2222-4222-8222-222222222222';
  const SECOND_ID = '33333333-3333-4333-8333-333333333333';
  const AMBIG_A = 'abcdef12-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const AMBIG_B = 'abcdef12-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  let workspace: string;
  let changeDir: string;
  let tasksPath: string;

  async function write(file: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, 'utf-8');
  }

  async function cli(args: string[]) {
    return runCLI(args, { cwd: workspace });
  }

  function projectionTasksOrg(): string {
    return [
      '#+TITLE: Projection Demo',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO Parent Node',
      ':PROPERTIES:',
      `:ID: ${PARENT_ID}`,
      ':HANDLE: parent-node',
      ':END:',
      '** TODO First Leaf',
      ':PROPERTIES:',
      `:ID: ${FIRST_ID}`,
      ':HANDLE: first-leaf',
      ':FILES: src/first.ts',
      ':RESOURCES: db',
      ':DRIVER: orca',
      ':ROLE: executor',
      ':EFFORT: M',
      ':PRIORITY: high',
      ':OWNER: platform-sentinel',
      ':END:',
      'DESC_SENTINEL_FIRST',
      '*** Criteria',
      'CRITERIA_SENTINEL_FIRST',
      '*** Evidences',
      '**** [PASS] 2026-12-26T00:00:00.000Z Evidence note',
      ':PROPERTIES:',
      ':ID: 44444444-4444-4444-8444-444444444444',
      ':SLUG: record-1',
      ':RESULT: pass',
      ':RECORDED_AT: 2026-12-26T00:00:00.000Z',
      ':END:',
      'EVIDENCE_SENTINEL_FIRST',
      '*** Custom Notes',
      'CUSTOM_SENTINEL_FIRST',
      '** TODO Second Leaf',
      ':PROPERTIES:',
      `:ID: ${SECOND_ID}`,
      ':HANDLE: second-leaf',
      `:DEPENDS_ON: ${FIRST_ID}`,
      ':END:',
      'DESC_SENTINEL_SECOND',
      '*** Criteria',
      'CRITERIA_SENTINEL_SECOND',
      '',
    ].join('\n');
  }

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-task-projection-'));
    changeDir = path.join(workspace, 'tspec', 'changes', 'demo');
    tasksPath = path.join(changeDir, 'tasks.org');
    await write(path.join(workspace, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    await write(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000002',
        'slug: demo',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n')
    );
    await write(tasksPath, projectionTasksOrg());
  });

  afterEach(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('projects task tree depth and each named field flag independently without mutating files', async () => {
    const before = await fs.readFile(tasksPath);
    const listedBefore = await fs.readdir(changeDir);

    const flat = await cli(['task', 'tree', '--change', 'demo', '--json']);
    expect(flat.exitCode, flat.stdout + flat.stderr).toBe(0);
    const flatPayload = JSON.parse(flat.stdout);
    expect(flatPayload.depth).toBe(1);
    expect(flatPayload.truncation).toMatchObject({ visibleTaskCount: 1, hiddenTaskCount: 2, totalTaskCount: 3 });
    expect(flatPayload.nodes[0]).not.toHaveProperty('id');
    expect(flatPayload.nodes[0]).not.toHaveProperty('dependencies');
    expect(flatPayload.nodes[0]).not.toHaveProperty('parent');
    expect(flatPayload.nodes[0]).not.toHaveProperty('dependencyTasks');
    expect(flatPayload.nodes[0]).not.toHaveProperty('files');

    const byIdentity = await cli(['task', 'tree', '--depth', '2', '--identity-ids', '--change', 'demo', '--json']);
    expect(byIdentity.exitCode, byIdentity.stdout + byIdentity.stderr).toBe(0);
    const secondIdentity = JSON.parse(byIdentity.stdout).nodes[0].children[1];
    expect(secondIdentity.id).toBe(SECOND_ID);
    expect(secondIdentity.dependencies).toEqual([FIRST_ID]);
    expect(typeof secondIdentity.line).toBe('number');
    expect(secondIdentity).not.toHaveProperty('parent');
    expect(secondIdentity).not.toHaveProperty('dependencyTasks');
    expect(secondIdentity).not.toHaveProperty('files');

    const byDispatch = await cli(['task', 'tree', '--depth', '2', '--dispatch', '--change', 'demo', '--json']);
    expect(byDispatch.exitCode, byDispatch.stdout + byDispatch.stderr).toBe(0);
    const firstDispatch = JSON.parse(byDispatch.stdout).nodes[0].children[0];
    expect(firstDispatch).toMatchObject({
      files: ['src/first.ts'],
      resources: ['db'],
      driver: 'orca',
      taskRole: 'executor',
      effort: 'M',
      priority: 'high',
    });
    expect(firstDispatch).not.toHaveProperty('id');
    expect(firstDispatch).not.toHaveProperty('dependencies');
    expect(firstDispatch).not.toHaveProperty('parent');
    expect(firstDispatch).not.toHaveProperty('properties');
    expect(byDispatch.stdout).not.toContain('platform-sentinel');

    const byHierarchy = await cli(['task', 'tree', '--depth', '2', '--hierarchy', '--change', 'demo', '--json']);
    expect(byHierarchy.exitCode, byHierarchy.stdout + byHierarchy.stderr).toBe(0);
    const secondHierarchy = JSON.parse(byHierarchy.stdout).nodes[0].children[1];
    expect(secondHierarchy.parent).toEqual({ id: PARENT_ID });
    expect(secondHierarchy.dependencyTasks).toEqual([{ id: FIRST_ID }]);
    expect(secondHierarchy).not.toHaveProperty('id');
    expect(secondHierarchy).not.toHaveProperty('dependencies');
    expect(secondHierarchy).not.toHaveProperty('files');

    expect(await fs.readFile(tasksPath)).toEqual(before);
    expect(await fs.readdir(changeDir)).toEqual(listedBefore);
  });

  it('projects task show body sections and dispatch fields individually and rejects invalid --sections', async () => {
    const before = await fs.readFile(tasksPath);

    const onlyDesc = await cli(['task', 'show', 'first-leaf', '--sections', 'description', '--change', 'demo', '--json']);
    expect(onlyDesc.exitCode, onlyDesc.stdout + onlyDesc.stderr).toBe(0);
    const descTask = JSON.parse(onlyDesc.stdout).task;
    expect(descTask.description).toContain('DESC_SENTINEL_FIRST');
    expect(descTask).not.toHaveProperty('criteria');
    expect(descTask).not.toHaveProperty('evidence');
    expect(descTask).not.toHaveProperty('custom');

    const onlyCriteria = await cli(['task', 'show', 'first-leaf', '--sections', 'criteria', '--change', 'demo', '--json']);
    expect(onlyCriteria.exitCode, onlyCriteria.stdout + onlyCriteria.stderr).toBe(0);
    const criteriaTask = JSON.parse(onlyCriteria.stdout).task;
    expect(criteriaTask.criteria).toContain('CRITERIA_SENTINEL_FIRST');
    expect(criteriaTask).not.toHaveProperty('description');
    expect(criteriaTask).not.toHaveProperty('evidence');
    expect(criteriaTask).not.toHaveProperty('custom');

    const onlyEvidence = await cli(['task', 'show', 'first-leaf', '--sections', 'evidence', '--change', 'demo', '--json']);
    expect(onlyEvidence.exitCode, onlyEvidence.stdout + onlyEvidence.stderr).toBe(0);
    const evidenceTask = JSON.parse(onlyEvidence.stdout).task;
    expect(evidenceTask.evidence).toContain('EVIDENCE_SENTINEL_FIRST');
    expect(evidenceTask).not.toHaveProperty('description');
    expect(evidenceTask).not.toHaveProperty('criteria');
    expect(evidenceTask).not.toHaveProperty('custom');

    const customDispatch = await cli([
      'task', 'show', 'first-leaf', '--sections', 'custom', '--dispatch', '--change', 'demo', '--json',
    ]);
    expect(customDispatch.exitCode, customDispatch.stdout + customDispatch.stderr).toBe(0);
    const customTask = JSON.parse(customDispatch.stdout).task;
    expect(customTask.custom).toEqual([{ title: 'Custom Notes', content: 'CUSTOM_SENTINEL_FIRST\n' }]);
    expect(customTask).toMatchObject({
      files: ['src/first.ts'],
      resources: ['db'],
      driver: 'orca',
      taskRole: 'executor',
      effort: 'M',
      priority: 'high',
    });
    expect(customTask).not.toHaveProperty('description');
    expect(customTask).not.toHaveProperty('criteria');
    expect(customTask).not.toHaveProperty('evidence');
    expect(customTask).not.toHaveProperty('properties');
    expect(customDispatch.stdout).not.toContain('platform-sentinel');

    const criteriaText = await cli(['task', 'show', 'first-leaf', '--sections', 'criteria', '--change', 'demo']);
    expect(criteriaText.exitCode, criteriaText.stdout + criteriaText.stderr).toBe(0);
    expect(criteriaText.stdout).toContain('CRITERIA_SENTINEL_FIRST');
    expect(criteriaText.stdout).not.toContain('DESC_SENTINEL_FIRST');
    expect(criteriaText.stdout).not.toContain('EVIDENCE_SENTINEL_FIRST');
    expect(criteriaText.stdout).not.toContain('CUSTOM_SENTINEL_FIRST');

    for (const bad of ['all', '', 'description,']) {
      const invalid = await cli(['task', 'show', 'first-leaf', '--sections', bad, '--change', 'demo', '--json']);
      expect(invalid.exitCode, bad).not.toBe(0);
      expect(invalid.stdout).toContain('Invalid --sections selection');
    }

    expect(await fs.readFile(tasksPath)).toEqual(before);
  });

  it('exposes consistent 36-char UUIDs and dependencyTasks to machine consumers and keeps waves short by default', async () => {
    const before = await fs.readFile(tasksPath);

    const shownFull = await cli([
      'task', 'show', 'second-leaf', '--identity-ids', '--hierarchy', '--dispatch', '--change', 'demo', '--json',
    ]);
    expect(shownFull.exitCode, shownFull.stdout + shownFull.stderr).toBe(0);
    const task = JSON.parse(shownFull.stdout).task;
    expect(task.id).toMatch(UUID_RE);
    expect(task.id).toBe(SECOND_ID);
    expect(task.parent).toEqual({ id: PARENT_ID });
    expect(task.dependencies).toEqual([FIRST_ID]);
    expect(task.dependencyTasks.map((entry: { id: string }) => entry.id)).toEqual(task.dependencies);

    const treeFull = await cli([
      'task', 'tree', '--depth', '2', '--identity-ids', '--hierarchy', '--dispatch', '--change', 'demo', '--json',
    ]);
    expect(treeFull.exitCode, treeFull.stdout + treeFull.stderr).toBe(0);
    const treeSecond = JSON.parse(treeFull.stdout).nodes[0].children[1];
    expect(treeSecond.id).toMatch(UUID_RE);
    expect(treeSecond.dependencies).toEqual([FIRST_ID]);
    expect(treeSecond.dependencyTasks.map((entry: { id: string }) => entry.id)).toEqual(treeSecond.dependencies);

    const runnableFull = await cli([
      'task', 'next', '--runnable', '--waves', '--identity-ids', '--hierarchy', '--dispatch', '--change', 'demo', '--json',
    ]);
    expect(runnableFull.exitCode, runnableFull.stdout + runnableFull.stderr).toBe(0);
    const runnableFullPayload = JSON.parse(runnableFull.stdout);
    expect(runnableFullPayload.runnable.startable[0]).toMatchObject({
      id: FIRST_ID,
      parent: { id: PARENT_ID },
      dependencies: [],
      dependencyTasks: [],
      priority: 'high',
    });
    expect(runnableFullPayload.waves[0].tasks[0]).toMatchObject({
      id: FIRST_ID,
      parent: { id: PARENT_ID },
      dependencies: [],
      dependencyTasks: [],
      priority: 'high',
    });

    const runnableShort = await cli([
      'task', 'next', '--runnable', '--waves', '--hierarchy', '--change', 'demo', '--json',
    ]);
    expect(runnableShort.exitCode, runnableShort.stdout + runnableShort.stderr).toBe(0);
    expect(runnableShort.stdout).not.toContain(PARENT_ID);
    expect(runnableShort.stdout).not.toContain(FIRST_ID);
    expect(runnableShort.stdout).not.toContain(SECOND_ID);
    const shortPayload = JSON.parse(runnableShort.stdout);
    expect(shortPayload.waves[0].tasks[0].parent).toEqual(shortPayload.runnable.startable[0].parent);
    expect(shortPayload.waves[0].tasks[0].dependencyTasks).toEqual(shortPayload.runnable.startable[0].dependencyTasks);

    expect(await fs.readFile(tasksPath)).toEqual(before);
  });

  it('rejects ambiguous selectors on both task show and task tree without mutating files', async () => {
    await write(
      tasksPath,
      [
        '#+TITLE: Ambiguous Demo',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO Alpha Task',
        ':PROPERTIES:',
        `:ID: ${AMBIG_A}`,
        ':HANDLE: alpha-task',
        ':END:',
        '* TODO Beta Task',
        ':PROPERTIES:',
        `:ID: ${AMBIG_B}`,
        ':HANDLE: beta-task',
        ':END:',
        '',
      ].join('\n')
    );
    const before = await fs.readFile(tasksPath);

    for (const args of [
      ['task', 'show', 'abcdef12', '--change', 'demo', '--json'],
      ['task', 'show', 'id:abcdef12', '--change', 'demo', '--json'],
      ['task', 'tree', 'abcdef12', '--change', 'demo', '--json'],
    ]) {
      const result = await cli(args);
      expect(result.exitCode, args.join(' ')).not.toBe(0);
      expect(result.stdout).toContain('alpha-task');
      expect(result.stdout).toContain('beta-task');
    }

    expect(await fs.readFile(tasksPath)).toEqual(before);
  });

  it('returns only the next executable task from task next and rejects field flags without --runnable', async () => {
    const before = await fs.readFile(tasksPath);

    const nextJson = await cli(['task', 'next', '--change', 'demo', '--json']);
    expect(nextJson.exitCode, nextJson.stdout + nextJson.stderr).toBe(0);
    expect(JSON.parse(nextJson.stdout).groups).toEqual([
      {
        change: 'demo',
        tasks: [{ task: 'first-leaf', title: 'First Leaf', priority: 'high' }],
      },
    ]);
    expect(nextJson.stdout).not.toContain('second-leaf');
    expect(nextJson.stdout).not.toContain(FIRST_ID);

    const nextText = await cli(['task', 'next', '--change', 'demo']);
    expect(nextText.exitCode, nextText.stdout + nextText.stderr).toBe(0);
    expect(nextText.stdout).toContain('first-leaf');
    expect(nextText.stdout).not.toContain('second-leaf');
    expect(nextText.stdout).not.toContain(FIRST_ID);

    for (const flag of ['--identity-ids', '--hierarchy', '--dispatch']) {
      const rejected = await cli(['task', 'next', flag, '--change', 'demo', '--json']);
      expect(rejected.exitCode, flag).not.toBe(0);
      expect(rejected.stdout).toContain('--runnable');
    }

    expect(await fs.readFile(tasksPath)).toEqual(before);
  });
});

describe('legacy reading and validation caller migration (b1e1d6f2)', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..', '..');

  async function readRepoFile(relativePath: string): Promise<string> {
    return fs.readFile(path.join(repoRoot, relativePath), 'utf-8');
  }

  function findUnexpectedLegacyLines(
    content: string,
    pattern: RegExp,
    allowedLineSubstrings: readonly string[] = []
  ): string[] {
    return content
      .split(/\r?\n/)
      .filter((line) => pattern.test(line))
      .filter((line) => !allowedLineSubstrings.some((allowed) => line.includes(allowed)));
  }

  it('removes retired task reading and validate --full recommendations from active guidance surfaces', async () => {
    const legacyCommandPattern =
      /\btspec task (?:graph|current|done)\b|\btask tree\s+--full\b|\bchange validate\b[^\n]*--full\b/;

    const workflowDir = path.join(repoRoot, 'src', 'core', 'templates', 'workflows');
    const workflowFiles = (await fs.readdir(workflowDir))
      .filter((name) => name.endsWith('.ts'))
      .sort()
      .map((name) => path.join('src', 'core', 'templates', 'workflows', name));

    const surfaces: Array<{ file: string; allowed: string[] }> = [
      { file: path.join('src', 'core', 'templates', 'skill-templates.ts'), allowed: [] },
      { file: path.join('skills', 'tspec', 'SKILL.md'), allowed: [] },
      ...workflowFiles.map((file) => ({ file, allowed: [] })),
      {
        file: path.join('schemas', 'spec-driven-org', 'schema.yaml'),
        allowed: ['removed ~tspec task done~'],
      },
      { file: path.join('src', 'integrations', 'pi', 'adapter.ts'), allowed: [] },
      { file: path.join('src', 'cli', 'command-definitions', 'registry.ts'), allowed: [] },
      {
        file: path.join('docs-lab', 'reference', 'cli.md'),
        allowed: ['replaces the removed `change validate --full` option'],
      },
      {
        file: 'README.md',
        allowed: ['The former `tspec task graph` CLI subcommand has been removed'],
      },
    ];

    for (const surface of surfaces) {
      const content = await readRepoFile(surface.file);
      expect(
        findUnexpectedLegacyLines(content, legacyCommandPattern, surface.allowed),
        `unexpected legacy command reference in ${surface.file}`
      ).toEqual([]);
    }

    const skillSource = await readRepoFile(path.join('src', 'core', 'templates', 'skill-templates.ts'));
    const generatedSkill = await readRepoFile(path.join('skills', 'tspec', 'SKILL.md'));
    const cliDoc = await readRepoFile(path.join('docs-lab', 'reference', 'cli.md'));
    const registry = await readRepoFile(path.join('src', 'cli', 'command-definitions', 'registry.ts'));

    for (const [label, text] of [
      ['skill-templates.ts', skillSource],
      ['skills/tspec/SKILL.md', generatedSkill],
      ['docs-lab/reference/cli.md', cliDoc],
      ['registry.ts', registry],
    ] as const) {
      expect(text, label).toMatch(/task tree/);
      expect(text, label).toMatch(/task list.*--sections/);
    }
    expect(cliDoc).toContain('Global selector-less `task list`, `task current`, and `task graph` are rejected');
  });

  it('keeps task-verify-state, change-quick, and human-decision-authorization-contract aligned with slim commands', async () => {
    const verifyDesign = await readRepoFile(
      path.join('tspec', 'changes', 'task-verify-state', 'design.org')
    );
    const verifyTasks = await readRepoFile(
      path.join('tspec', 'changes', 'task-verify-state', 'tasks.org')
    );
    const verifyReadingSpec = await readRepoFile(
      path.join('tspec', 'changes', 'task-verify-state', 'specs', 'org-task-reading', 'spec.org')
    );
    expect(verifyDesign).toContain('tspec change validate task-verify-state --strict --no-cache');
    expect(verifyTasks).toContain('tspec change validate task-verify-state --strict --no-cache');
    expect(verifyReadingSpec).toContain('task tree --change <name>');
    expect(verifyReadingSpec).toContain('task list <task> --change <name> --sections criteria,evidences');
    expect(verifyReadingSpec).toContain('task show <selector> --change <name>');
    for (const content of [verifyDesign, verifyTasks, verifyReadingSpec]) {
      expect(content).not.toMatch(/\btask tree\s+--full\b|\bchange validate\b[^\n]*--full\b/);
    }

    const quickSpec = await readRepoFile(
      path.join('tspec', 'changes', 'change-quick', 'specs', 'change-lifecycle', 'spec.org')
    );
    const quickDesign = await readRepoFile(
      path.join('tspec', 'changes', 'change-quick', 'design.org')
    );
    expect(quickSpec).toContain('quick --apply 的机器边界守卫');
    for (const content of [quickSpec, quickDesign]) {
      expect(content).not.toMatch(
        /\btspec task (?:graph|current|done)\b|\btask tree\s+--full\b|\bchange validate\b[^\n]*--full\b/
      );
    }

    const humanDecisionDesign = await readRepoFile(
      path.join('tspec', 'changes', 'human-decision-authorization-contract', 'design.org')
    );
    expect(humanDecisionDesign).not.toContain('仍写已移除的 ~tspec task done~');
    expect(humanDecisionDesign).toContain('~apply-change.ts~ 已改用 ~task submit~ / ~task accept~ / ~task reject~');
  });

  it('enforces migrated task list and change validate CLI contracts without mutating files', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-b1e1d6f2-'));
    try {
      const changeDir = path.join(workspace, 'tspec', 'changes', 'demo');
      const tasksPath = path.join(changeDir, 'tasks.org');
      await fs.mkdir(changeDir, { recursive: true });
      await fs.writeFile(
        path.join(workspace, 'tspec', 'config.yaml'),
        'schema: spec-driven-org\n',
        'utf-8'
      );
      await fs.writeFile(
        path.join(changeDir, '.tspec.yaml'),
        [
          'schema: spec-driven-org',
          'id: 00000000-0000-4000-8000-0000000000b1',
          'slug: demo',
          'state: active',
          'skip_specs: true',
          'created: 2026-01-01',
          '',
        ].join('\n'),
        'utf-8'
      );
      await fs.writeFile(
        path.join(changeDir, 'proposal.org'),
        [
          '#+TITLE: Migration demo',
          '',
          '* Why',
          'Confirm migrated task list and change validate CLI behavior end to end.',
          '',
          '* What Changes',
          '- Exercise task list and change validate --no-cache.',
          '',
        ].join('\n'),
        'utf-8'
      );
      await fs.writeFile(
        tasksPath,
        [
          '#+TITLE: Demo Tasks',
          '#+TSPEC_TASK_MODEL: workflow-v1',
          '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
          '* TODO Leaf task',
          ':PROPERTIES:',
          `:ID: ${UUID_A}`,
          ':HANDLE: leaf-task',
          ':END:',
          '** Criteria',
          '*** Check passes',
          ':PROPERTIES:',
          ':ID: 11111111-1111-4111-8111-0000000000c1',
          ':SLUG: check-passes',
          ':VERIFIER: intelligence',
          ':END:',
          'Run verification.',
          '',
        ].join('\n'),
        'utf-8'
      );
      const before = await fs.readFile(tasksPath);

      const globalList = await runCLI(['task', 'list', '--change', 'demo'], { cwd: workspace });
      expect(globalList.exitCode).not.toBe(0);

      const scopedList = await runCLI(
        ['task', 'list', 'leaf-task', '--change', 'demo', '--sections', 'criteria,evidences', '--json'],
        { cwd: workspace }
      );
      expect(scopedList.exitCode, scopedList.stdout + scopedList.stderr).toBe(0);
      expect(scopedList.stdout).not.toContain(UUID_A);
      expect(JSON.parse(scopedList.stdout).criteria).toEqual([
        { slug: 'check-passes', title: 'Check passes' },
      ]);

      const retiredValidate = await runCLI(
        ['change', 'validate', 'demo', '--full', '--strict'],
        { cwd: workspace }
      );
      expect(retiredValidate.exitCode).not.toBe(0);
      expect(retiredValidate.stderr + retiredValidate.stdout).toMatch(/unknown option/i);

      const noCacheValidate = await runCLI(
        ['change', 'validate', 'demo', '--no-cache', '--strict', '--json'],
        { cwd: workspace }
      );
      expect(noCacheValidate.exitCode, noCacheValidate.stdout + noCacheValidate.stderr).toBe(0);
      expect(await fs.readFile(tasksPath)).toEqual(before);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});
