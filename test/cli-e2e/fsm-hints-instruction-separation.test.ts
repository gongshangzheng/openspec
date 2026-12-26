import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { INDEPENDENT_ACCEPTANCE_REMINDER } from '../../src/commands/task.js';
import { getRoleContract } from '../../src/commands/workflow/role-contract.js';
import { TASK_START_GUIDANCE } from '../../src/core/org-task-editor.js';
import { runCLI } from '../helpers/run-cli.js';

const temporaryDirectories: string[] = [];

async function createOrgProject(tasksOrg: string): Promise<{ root: string; changeDir: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-fsm-hints-sep-'));
  temporaryDirectories.push(root);
  const changeDir = path.join(root, 'tspec', 'changes', 'sep-demo');
  await fs.mkdir(path.join(changeDir, 'specs', 'demo'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'tspec', 'config.yaml'),
    'schema: spec-driven-org\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(changeDir, '.tspec.yaml'),
    [
      'schema: spec-driven-org',
      'id: 11111111-1111-4111-8111-111111111111',
      'slug: sep-demo',
      'state: active',
      'created: 2026-12-26',
      '',
    ].join('\n'),
    'utf8'
  );
  await fs.writeFile(
    path.join(changeDir, 'proposal.org'),
    '#+TITLE: Proposal\n\n* Why\nVerify separation.\n\n* What Changes\n- Separate FSM hints.\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(changeDir, 'design.org'),
    '#+TITLE: Design\n\n* Approach\nKeep static instruction pages separate from task next.\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(changeDir, 'specs', 'demo', 'spec.org'),
    [
      '#+TITLE: demo',
      '* ADDED Requirements',
      '** Requirement: Demo behavior',
      'The system SHALL separate hints.',
      '*** Scenario: Separated',
      '- *WHEN* queried',
      '- *THEN* hints stay in task output',
      '',
    ].join('\n'),
    'utf8'
  );
  await fs.writeFile(path.join(changeDir, 'tasks.org'), tasksOrg, 'utf8');
  return { root, changeDir };
}

function doingTaskOrg(): string {
  return [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '* DOING Implement separation',
    ':PROPERTIES:',
    ':ID: 22222222-2222-4222-8222-222222222222',
    ':HANDLE: impl-sep',
    ':DRIVER: worker-alpha',
    ':END:',
    '** Criteria',
    'Static instructions do not duplicate task next.',
    '',
  ].join('\n');
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

describe('FSM hints and instructions query separation', () => {
  it('keeps transition, role restriction, and acceptance context on DOING and VERIFY task outputs without copying them into instruction pages', async () => {
    const { root } = await createOrgProject(doingTaskOrg());

    const doingStart = await runCLI(
      ['task', 'next', '--start', '--change', 'sep-demo', '--role', 'executor', '--json'],
      { cwd: root }
    );
    expect(doingStart.exitCode, doingStart.stdout + doingStart.stderr).toBe(0);
    const doingPayload = JSON.parse(doingStart.stdout);
    expect(doingPayload.changed).toBe(false);
    expect(doingPayload.details.state).toBe('DOING');
    expect(doingPayload.details.guidance).toBeUndefined();
    expect(doingPayload.details.next).toMatchObject({
      state: 'ready',
      taskState: 'DOING',
    });
    expect(doingPayload.role).toBe('executor');
    expect(doingPayload.roleContract).toBe(getRoleContract('executor'));

    const doingRunnable = await runCLI(
      ['task', 'next', '--runnable', '--change', 'sep-demo', '--json'],
      { cwd: root }
    );
    expect(doingRunnable.exitCode, doingRunnable.stdout + doingRunnable.stderr).toBe(0);
    const doingRunnablePayload = JSON.parse(doingRunnable.stdout);
    expect(doingRunnablePayload.runnable.resumable).toHaveLength(1);
    expect(doingRunnablePayload.runnable.resumable[0]).toMatchObject({
      handle: 'impl-sep',
      state: 'DOING',
    });
    expect(doingRunnablePayload).not.toHaveProperty('roleContract');
    expect(doingRunnable.stdout).not.toContain(INDEPENDENT_ACCEPTANCE_REMINDER);

    const submitted = await runCLI(
      ['task', 'submit', 'impl-sep', '--change', 'sep-demo', '--json'],
      { cwd: root }
    );
    expect(submitted.exitCode, submitted.stdout + submitted.stderr).toBe(0);
    const submittedPayload = JSON.parse(submitted.stdout);
    expect(submittedPayload.details.state).toBe('VERIFY');
    expect(submittedPayload.reminder).toBe(INDEPENDENT_ACCEPTANCE_REMINDER);

    const verifyStart = await runCLI(
      ['task', 'next', '--start', '--change', 'sep-demo', '--role', 'verifier', '--json'],
      { cwd: root }
    );
    expect(verifyStart.exitCode, verifyStart.stdout + verifyStart.stderr).toBe(0);
    const verifyPayload = JSON.parse(verifyStart.stdout);
    expect(verifyPayload.changed).toBe(false);
    expect(verifyPayload.details.next).toMatchObject({
      state: 'blocked',
      reason: 'task is VERIFY; awaiting independent acceptance',
    });
    expect(verifyPayload.role).toBe('verifier');
    expect(verifyPayload.roleContract).toBe(getRoleContract('verifier'));

    const verifyText = await runCLI(
      ['task', 'next', '--start', '--change', 'sep-demo', '--role', 'verifier'],
      { cwd: root }
    );
    expect(verifyText.exitCode, verifyText.stdout + verifyText.stderr).toBe(0);
    expect(verifyText.stdout).toContain('task is VERIFY; awaiting independent acceptance');
    expect(verifyText.stdout).toContain('### Role Contract (verifier)');
    expect(verifyText.stdout).toContain('tspec task accept');
    expect(verifyText.stdout).toContain('tspec task reject');

    const verifyRunnable = await runCLI(
      ['task', 'next', '--runnable', '--change', 'sep-demo'],
      { cwd: root }
    );
    expect(verifyRunnable.exitCode, verifyRunnable.stdout + verifyRunnable.stderr).toBe(0);
    expect(verifyRunnable.stdout).toContain('Blocked:');
    expect(verifyRunnable.stdout).toContain('VERIFY');
    expect(verifyRunnable.stdout).toContain('task is VERIFY; awaiting independent acceptance');

    const pageKeys = [
      'role-contract.solo',
      'role-contract.planner',
      'role-contract.executor',
      'role-contract.verifier',
      'task.start',
      'task.submit',
      'task.next-runnable',
    ] as const;

    for (const key of pageKeys) {
      const descResult = await runCLI(['instructions', key, '--json'], { cwd: root });
      expect(descResult.exitCode, descResult.stdout + descResult.stderr).toBe(0);
      const descPayload = JSON.parse(descResult.stdout);
      expect(Object.keys(descPayload).sort()).toEqual(['description', 'key']);
      expect(descPayload.key).toBe(key);
      expect(descPayload.description).not.toContain('\n');

      const contentResult = await runCLI(['instructions', key, '--content', '--json'], {
        cwd: root,
      });
      expect(contentResult.exitCode, contentResult.stdout + contentResult.stderr).toBe(0);
      const contentPayload = JSON.parse(contentResult.stdout) as { key: string; content: string };
      expect(Object.keys(contentPayload).sort()).toEqual(['content', 'key']);
      expect(contentPayload.content).not.toContain(INDEPENDENT_ACCEPTANCE_REMINDER);
      expect(contentPayload.content).not.toContain(TASK_START_GUIDANCE.message);
      expect(contentPayload.content).not.toContain('task next');
      for (const role of ['solo', 'planner', 'executor', 'verifier'] as const) {
        expect(contentPayload.content).not.toContain(getRoleContract(role));
      }
    }
  }, 60_000);

  it('does not repeat task next candidate selection on default instructions <artifact> or instructions apply', async () => {
    const { root } = await createOrgProject(doingTaskOrg());

    const artifactJson = await runCLI(
      ['instructions', 'proposal', '--change', 'sep-demo', '--json'],
      { cwd: root }
    );
    expect(artifactJson.exitCode, artifactJson.stdout + artifactJson.stderr).toBe(0);
    const artifactPayload = JSON.parse(artifactJson.stdout);
    expect(Object.keys(artifactPayload).sort()).toEqual(['description', 'key']);
    expect(artifactPayload.key).toBe('proposal');
    expect(artifactPayload).not.toHaveProperty('instruction');
    expect(artifactPayload).not.toHaveProperty('rules');
    expect(artifactPayload).not.toHaveProperty('template');
    expect(artifactPayload).not.toHaveProperty('syntaxHint');
    expect(artifactPayload).not.toHaveProperty('roleContract');
    expect(artifactJson.stdout).not.toContain('impl-sep');
    expect(artifactJson.stdout).not.toContain('22222222-2222-4222-8222-222222222222');

    const artifactText = await runCLI(['instructions', 'proposal', '--change', 'sep-demo'], {
      cwd: root,
    });
    expect(artifactText.exitCode, artifactText.stdout + artifactText.stderr).toBe(0);
    expect(artifactText.stdout.trim().split('\n')).toHaveLength(1);
    expect(artifactText.stdout).not.toContain('--detail <key>');
    expect(artifactText.stdout).not.toContain('Next task:');

    const applyDoingJson = await runCLI(
      ['instructions', 'apply', '--change', 'sep-demo', '--json'],
      { cwd: root }
    );
    expect(applyDoingJson.exitCode, applyDoingJson.stdout + applyDoingJson.stderr).toBe(0);
    const applyDoingPayload = JSON.parse(applyDoingJson.stdout);
    expect(Object.keys(applyDoingPayload).sort()).toEqual(['description', 'key']);
    expect(applyDoingPayload.key).toBe('apply');
    expect(applyDoingPayload).not.toHaveProperty('next');
    expect(applyDoingPayload).not.toHaveProperty('instruction');
    expect(applyDoingJson.stdout).not.toContain('22222222-2222-4222-8222-222222222222');

    const applyDoingText = await runCLI(['instructions', 'apply', '--change', 'sep-demo'], {
      cwd: root,
    });
    expect(applyDoingText.exitCode, applyDoingText.stdout + applyDoingText.stderr).toBe(0);
    expect(applyDoingText.stdout.trim().split('\n')).toHaveLength(1);
    expect(applyDoingText.stdout).not.toContain('--detail <key>');
    expect(applyDoingText.stdout).not.toContain('### Role Contract (solo)');
    expect(applyDoingText.stdout).not.toContain('Next task:');
    expect(applyDoingText.stdout).not.toContain('Resumable:');
    expect(applyDoingText.stdout).not.toContain('Startable:');

    const submitted = await runCLI(
      ['task', 'submit', 'impl-sep', '--change', 'sep-demo', '--json'],
      { cwd: root }
    );
    expect(submitted.exitCode, submitted.stdout + submitted.stderr).toBe(0);

    const applyVerifyJson = await runCLI(
      ['instructions', 'apply', '--change', 'sep-demo', '--json'],
      { cwd: root }
    );
    expect(applyVerifyJson.exitCode, applyVerifyJson.stdout + applyVerifyJson.stderr).toBe(0);
    expect(Object.keys(JSON.parse(applyVerifyJson.stdout)).sort()).toEqual(['description', 'key']);
    expect(applyVerifyJson.stdout).not.toContain('task is VERIFY; awaiting independent acceptance');

    const applyDetailNext = await runCLI(
      ['instructions', 'apply', '--change', 'sep-demo', '--detail', 'next', '--json'],
      { cwd: root }
    );
    expect(applyDetailNext.exitCode, applyDetailNext.stdout + applyDetailNext.stderr).toBe(0);
    expect(JSON.parse(applyDetailNext.stdout).detail.value).toMatchObject({
      state: 'blocked',
      id: '22222222-2222-4222-8222-222222222222',
      reason: 'task is VERIFY; awaiting independent acceptance',
    });
  }, 60_000);
});
