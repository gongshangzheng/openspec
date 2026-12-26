import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COMMAND_REGISTRY } from '../../src/cli/command-definitions/registry.js';
import {
  listInstructionChildren,
  loadInstructionIndex,
  readInstructionPage,
} from '../../src/core/instruction-registry.js';
import { runCLI } from '../helpers/run-cli.js';

const handleSource = [
  '#+TITLE: Static Versus Dynamic Authorization',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING | DONE CANCELLED',
  '',
  '* TODO Handle Edition',
  ':PROPERTIES:',
  ':ID: 6f4a2c1e-93bd-4f81-8a7d-2c6b9e1f0a3d',
  ':HANDLE: parser-timeout',
  ':END:',
  '** Criteria',
  'Title edit persists without a preview.',
  '',
  '* TODO Anchor Edition',
  ':PROPERTIES:',
  ':ID: 9d2e7b5a-1c04-4c96-b7f8-5a3d2e1c9b40',
  ':HANDLE: anchor-edition',
  ':END:',
  '** Criteria',
  'Anchored move persists only after preview.',
  '',
].join('\n');

const roleSource = [
  '#+TITLE: Static Versus Dynamic Authorization',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  '',
  '* TODO Driver Acceptance',
  ':PROPERTIES:',
  ':ID: leaf',
  ':HANDLE: driver-leaf',
  ':DRIVER: driver-1',
  ':END:',
  '** Criteria',
  'Leaf passes',
  '',
].join('\n');

async function createProject(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'static-vs-dynamic-auth-'));
  const changeDir = path.join(root, 'tspec', 'changes', 'auth-demo');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf8');
  await fs.writeFile(path.join(changeDir, 'tasks.org'), handleSource, 'utf8');
  return root;
}

describe('static versus dynamic authorization', () => {
  it('treats persistent handles as identity selectors but keeps position anchors behind preview', async () => {
    const root = await createProject();
    const tasksFile = path.join(root, 'tspec', 'changes', 'auth-demo', 'tasks.org');
    const run = (args: string[]) =>
      runCLI(['task', ...args, '--change', 'auth-demo', '--json'], { cwd: root });

    const handleEdit = await run(['edit', 'parser-timeout', '--title', 'Parser Timeout']);
    expect(handleEdit.exitCode, handleEdit.stderr + handleEdit.stdout).toBe(0);
    expect(JSON.parse(handleEdit.stdout)).toMatchObject({ applied: true });

    const prefixedEdit = await run(['edit', 'task:anchor-edition', '--title', 'Anchor Edition Updated']);
    expect(prefixedEdit.exitCode, prefixedEdit.stderr + prefixedEdit.stdout).toBe(0);
    expect(JSON.parse(prefixedEdit.stdout)).toMatchObject({ applied: true });

    const anchorMove = await run(['move', 'parser-timeout', '--after', '1']);
    expect(anchorMove.exitCode).toBe(1);
    expect(JSON.parse(anchorMove.stdout).status[0].code).toBe('position_preview_required');

    expect(await fs.readFile(tasksFile, 'utf8')).toContain('* TODO Parser Timeout');
    expect(await fs.readFile(tasksFile, 'utf8')).toContain('* TODO Anchor Edition Updated');
  });

  it('keeps --role a prompt selector without authorizing an independent acceptance', async () => {
    const root = await createProject();
    const tasksFile = path.join(root, 'tspec', 'changes', 'auth-demo', 'tasks.org');
    await fs.writeFile(tasksFile, roleSource, 'utf8');
    const start = await runCLI(
      ['task', 'next', '--start', '--change', 'auth-demo', '--role', 'verifier', '--json'],
      { cwd: root }
    );
    expect(start.exitCode, start.stderr + start.stdout).toBe(0);
    expect(JSON.parse(start.stdout).role).toBe('verifier');

    const submit = await runCLI(
      ['task', 'submit', 'driver-leaf', '--change', 'auth-demo', '--json'],
      { cwd: root }
    );
    expect(submit.exitCode, submit.stderr + submit.stdout).toBe(0);

    const selfAccept = await runCLI(
      [
        'task',
        'accept',
        'driver-leaf',
        '--change',
        'auth-demo',
        '--recorder',
        'driver-1',
        '--json',
      ],
      { cwd: root }
    );
    expect(selfAccept.exitCode, selfAccept.stderr + selfAccept.stdout).toBe(1);
    expect(JSON.parse(selfAccept.stdout).status[0].code).toBe('recorder_matches_driver');
    expect(await fs.readFile(tasksFile, 'utf8')).toContain('* VERIFY Driver Acceptance');
  });

  it('keeps leaf help static and rejects retired instruction options', async () => {
    const root = await createProject();
    const help = await runCLI(['change', 'new', '--help'], { cwd: root });
    expect(help.exitCode, help.stderr + help.stdout).toBe(0);
    expect(help.stdout).toContain('Usage: tspec change new');
    expect(help.stdout).toContain('not an authorization bypass');

    const retired = await runCLI(['instructions', 'clarify', '--full', '--json'], { cwd: root });
    expect(retired.exitCode, retired.stderr + retired.stdout).toBe(1);
    expect(JSON.parse(retired.stdout).status[0].code).toBe('unknown_option');
  });

  it('hides restricted instruction keys behind the same unknown-key shape', async () => {
    const root = await createProject();
    const unknown = await runCLI(['instructions', 'missing.key', '--content', '--json'], { cwd: root });
    expect(unknown.exitCode, unknown.stderr + unknown.stdout).toBe(1);
    expect(JSON.parse(unknown.stdout).status[0].code).toBe('unknown_instruction_key');

    const hiddenRoot = path.join(root, 'hidden-instructions');
    await fs.mkdir(path.join(hiddenRoot, 'restricted'), { recursive: true });
    await fs.writeFile(
      path.join(hiddenRoot, 'restricted', 'leaf.md'),
      '---\ndescription: Hidden leaf.\nvisibility: restricted\n---\nHidden body.\n',
      'utf8'
    );
    const load = await loadInstructionIndex(hiddenRoot);
    expect(() => listInstructionChildren(load, 'restricted')).toThrow(
      "Unknown Instruction key 'restricted'"
    );
    await expect(readInstructionPage(load, 'restricted.leaf')).rejects.toMatchObject({
      diagnostic: { code: 'unknown_instruction_key' },
    });
  });

  it('derives every cross-entity reason from the command definition source', () => {
    for (const definition of COMMAND_REGISTRY.commands) {
      if (definition.scopeKind !== 'cross-entity') continue;
      expect(definition.crossEntityReason).toMatch(/^[a-z-]+$/u);
    }
  });
});
