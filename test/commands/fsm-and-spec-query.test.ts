import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

const ORDER_FSM = [
  '%% tspec-fsm: mode=full target=order-flow',
  'stateDiagram-v2',
  '    state "Draft Order" as Draft',
  '    state "Submitted Order" as Submitted',
  '    [*] --> Draft : create',
  '    Draft --> Submitted : submit [itemsReady] / lock # reserve inventory',
  '    Submitted --> [*] : close / release',
  '',
].join('\n');

const AUTH_SPEC = [
  '#+TITLE: Auth Spec',
  '',
  '* Requirements',
  '** Requirement: Authority check',
  'System SHALL validate =needs_authority= and emit =ERR_AUTH_DENIED= on denial.',
  '*** Scenario: Missing authority',
  '- *WHEN* request lacks authority',
  '- *THEN* return ERR_AUTH_DENIED',
  '',
].join('\n');

describe('tspec fsm and spec query CLI', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-fsm-spec-cli-'));
    await fs.mkdir(path.join(cwd, 'tspec', 'fsms'), { recursive: true });
    await fs.mkdir(path.join(cwd, 'tspec', 'specs', 'auth'), { recursive: true });
    await fs.writeFile(path.join(cwd, 'tspec', 'fsms', 'order-flow.mmd'), ORDER_FSM, 'utf-8');
    await fs.writeFile(path.join(cwd, 'tspec', 'specs', 'auth', 'spec.org'), AUTH_SPEC, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('lists and shows FSMs with --state and --event filters in human and --json modes', async () => {
    const listJson = await runCLI(['fsm', 'list', '--json'], { cwd });
    expect(listJson.exitCode, listJson.stderr).toBe(0);
    expect(JSON.parse(listJson.stdout).map((f: { name: string }) => f.name)).toEqual([
      'order-flow',
    ]);

    const listText = await runCLI(['fsm', 'list'], { cwd });
    expect(listText.exitCode, listText.stderr).toBe(0);
    expect(listText.stdout).toContain('order-flow');

    const showByState = await runCLI(['fsm', 'show', 'order-flow', '--state', 'Draft', '--json'], {
      cwd,
    });
    expect(showByState.exitCode, showByState.stderr).toBe(0);
    const statePayload = JSON.parse(showByState.stdout);
    expect(statePayload.states.map((s: { id: string }) => s.id)).toEqual(['Draft']);
    expect(statePayload.transitions).toHaveLength(2);

    const showByEvent = await runCLI(['fsm', 'show', 'order-flow', '--event', 'submit', '--json'], {
      cwd,
    });
    expect(showByEvent.exitCode, showByEvent.stderr).toBe(0);
    const eventPayload = JSON.parse(showByEvent.stdout);
    expect(eventPayload.transitions).toHaveLength(1);
    expect(eventPayload.transitions[0]).toMatchObject({
      from: 'Draft',
      to: 'Submitted',
      event: 'submit',
      guard: 'itemsReady',
      effect: 'lock',
    });

    const missing = await runCLI(['fsm', 'show', 'does-not-exist', '--json'], { cwd });
    expect(missing.exitCode).toBe(1);
  });

  it('reports validation diagnostics from fsm show when the FSM graph is invalid', async () => {
    await fs.writeFile(
      path.join(cwd, 'tspec', 'fsms', 'cycle-flow.mmd'),
      [
        '%% tspec-fsm: mode=full target=cycle-flow',
        'stateDiagram-v2',
        '    [*] --> Draft : create',
        '    Draft --> Review : submit',
        '    Review --> Draft : reject',
        '',
      ].join('\n'),
      'utf-8'
    );

    const jsonShow = await runCLI(['fsm', 'show', 'cycle-flow', '--json'], { cwd });
    expect(jsonShow.exitCode).toBe(1);
    const payload = JSON.parse(jsonShow.stdout);
    expect(payload.status[0].message).toContain("Failed to validate FSM 'cycle-flow'");
    expect(payload.status[0].message).toContain('Non-terminating state');

    const textShow = await runCLI(['fsm', 'show', 'cycle-flow'], { cwd });
    expect(textShow.exitCode).toBe(1);
    expect(textShow.stderr).toContain('Non-terminating state');
  });

  it('supports spec list and spec search in human and --json modes', async () => {
    const listJson = await runCLI(['spec', 'list', '--json'], { cwd });
    expect(listJson.exitCode, listJson.stderr).toBe(0);
    expect(JSON.parse(listJson.stdout)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'auth', title: 'Auth Spec' })])
    );

    const searchJson = await runCLI(['spec', 'search', 'ERR_AUTH_DENIED', '--json'], { cwd });
    expect(searchJson.exitCode, searchJson.stderr).toBe(0);
    const hits = JSON.parse(searchJson.stdout);
    expect(hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'auth', line: 5 }),
        expect.objectContaining({ id: 'auth', line: 8 }),
      ])
    );

    const searchText = await runCLI(['spec', 'search', 'needs_authority'], { cwd });
    expect(searchText.exitCode, searchText.stderr).toBe(0);
    expect(searchText.stdout).toContain('auth');
    expect(searchText.stdout).toContain('needs_authority');
  });
});
