import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 30000 });

const ORDER_FSM = [
  '%% tspec-fsm: mode=full slug=order-flow lifecycle=terminating',
  'stateDiagram-v2',
  '    state "Draft Order" as Draft',
  '    state "Submitted Order" as Submitted',
  '    note right of Submitted : Requires review',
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

  it('lists FSMs and shows default summary without transitions', async () => {
    const listJson = await runCLI(['fsm', 'list', '--json'], { cwd });
    expect(listJson.exitCode, listJson.stderr).toBe(0);
    expect(JSON.parse(listJson.stdout)).toEqual([
      {
        slug: 'order-flow',
        lifecycle: 'terminating',
        path: 'fsms/order-flow.mmd',
      },
    ]);

    const listText = await runCLI(['fsm', 'list'], { cwd });
    expect(listText.exitCode, listText.stderr).toBe(0);
    expect(listText.stdout).toContain('order-flow: fsms/order-flow.mmd (terminating)');

    const fsmPath = path.join(cwd, 'tspec', 'fsms', 'order-flow.mmd');
    const beforeBytes = await fs.readFile(fsmPath);

    const showBySlug = await runCLI(['fsm', 'show', 'order-flow', '--json'], { cwd });
    expect(showBySlug.exitCode, showBySlug.stderr).toBe(0);
    expect(JSON.parse(showBySlug.stdout)).toMatchObject({
      slug: 'order-flow',
      lifecycle: 'terminating',
      mode: 'full',
      stateCount: 2,
      transitionCount: 3,
    });
    expect(JSON.parse(showBySlug.stdout)).not.toHaveProperty('notes');
    expect(JSON.parse(showBySlug.stdout)).not.toHaveProperty('transitions');
    expect(JSON.parse(showBySlug.stdout)).not.toHaveProperty('filters');

    const showBySlugText = await runCLI(['fsm', 'show', 'order-flow'], { cwd });
    expect(showBySlugText.exitCode, showBySlugText.stderr).toBe(0);
    expect(showBySlugText.stdout).toContain('States (2):');
    expect(showBySlugText.stdout).toContain('Transitions: 3');
    expect(showBySlugText.stdout).not.toContain('-->');

    expect(await fs.readFile(fsmPath)).toEqual(beforeBytes);
  });

  it('filters FSM transitions by --state and --event and intersects both filters', async () => {
    const fsmPath = path.join(cwd, 'tspec', 'fsms', 'order-flow.mmd');
    const beforeBytes = await fs.readFile(fsmPath);

    const showByState = await runCLI(['fsm', 'show', 'order-flow', '--state', 'Draft', '--json'], {
      cwd,
    });
    expect(showByState.exitCode, showByState.stderr).toBe(0);
    const statePayload = JSON.parse(showByState.stdout);
    expect(statePayload.filters).toEqual({ state: 'Draft' });
    expect(statePayload.stateCount).toBe(1);
    expect(statePayload.states.map((s: { id: string }) => s.id)).toEqual(['Draft']);
    expect(statePayload.transitionCount).toBe(2);
    expect(statePayload.transitions).toHaveLength(2);
    expect(statePayload.transitions.map((t: { event: string }) => t.event)).toEqual(['create', 'submit']);
    expect(statePayload).not.toHaveProperty('notes');

    const showByStateText = await runCLI(['fsm', 'show', 'order-flow', '--state', 'Draft'], { cwd });
    expect(showByStateText.exitCode, showByStateText.stderr).toBe(0);
    expect(showByStateText.stdout).toContain('Filters: state=Draft');
    expect(showByStateText.stdout).toContain('Transitions (2):');
    expect(showByStateText.stdout).toContain('[*] --> Draft : create');
    expect(showByStateText.stdout).toContain('Draft --> Submitted : submit [itemsReady] / lock # reserve inventory');
    expect(showByStateText.stdout).not.toContain('Submitted --> [*]');

    const showByEvent = await runCLI(['fsm', 'show', 'order-flow', '--event', 'submit', '--json'], {
      cwd,
    });
    expect(showByEvent.exitCode, showByEvent.stderr).toBe(0);
    const eventPayload = JSON.parse(showByEvent.stdout);
    expect(eventPayload.filters).toEqual({ event: 'submit' });
    expect(eventPayload.stateCount).toBe(2);
    expect(eventPayload.states.map((s: { id: string }) => s.id)).toEqual(['Draft', 'Submitted']);
    expect(eventPayload.transitionCount).toBe(1);
    expect(eventPayload.transitions).toHaveLength(1);
    expect(eventPayload.transitions[0]).toMatchObject({
      from: 'Draft',
      to: 'Submitted',
      event: 'submit',
      guard: 'itemsReady',
      effect: 'lock',
      note: 'reserve inventory',
    });

    const showIntersection = await runCLI(
      ['fsm', 'show', 'order-flow', '--state', 'Draft', '--event', 'submit', '--json'],
      { cwd }
    );
    expect(showIntersection.exitCode, showIntersection.stderr).toBe(0);
    expect(JSON.parse(showIntersection.stdout)).toMatchObject({
      filters: { state: 'Draft', event: 'submit' },
      stateCount: 2,
      transitionCount: 1,
    });
    expect(JSON.parse(showIntersection.stdout).transitions.map((t: { event: string }) => t.event)).toEqual(['submit']);

    const showDisjoint = await runCLI(
      ['fsm', 'show', 'order-flow', '--state', 'Draft', '--event', 'close', '--json'],
      { cwd }
    );
    expect(showDisjoint.exitCode, showDisjoint.stderr).toBe(0);
    expect(JSON.parse(showDisjoint.stdout)).toMatchObject({
      filters: { state: 'Draft', event: 'close' },
      stateCount: 0,
      transitionCount: 0,
      states: [],
      transitions: [],
    });

    const showDisjointText = await runCLI(
      ['fsm', 'show', 'order-flow', '--state', 'Draft', '--event', 'close'],
      { cwd }
    );
    expect(showDisjointText.exitCode, showDisjointText.stderr).toBe(0);
    expect(showDisjointText.stdout).toContain('Filters: state=Draft, event=close');
    expect(showDisjointText.stdout).toContain('States (0):');
    expect(showDisjointText.stdout).toContain('Transitions (0):');
    expect(showDisjointText.stdout).toContain('  (none)');

    expect(await fs.readFile(fsmPath)).toEqual(beforeBytes);
  });

  it('rejects unknown, empty, and --full options with available values', async () => {
    const missing = await runCLI(['fsm', 'show', 'does-not-exist', '--json'], { cwd });
    expect(missing.exitCode).toBe(1);

    const unknownState = await runCLI(['fsm', 'show', 'order-flow', '--state', 'Missing', '--json'], { cwd });
    expect(unknownState.exitCode).toBe(1);
    expect(JSON.parse(unknownState.stdout).status[0].message).toContain('Available states: Draft, Submitted');

    const unknownStateText = await runCLI(['fsm', 'show', 'order-flow', '--state', 'Missing'], { cwd });
    expect(unknownStateText.exitCode).toBe(1);
    expect(unknownStateText.stderr).toContain('Available states: Draft, Submitted');

    const unknownEvent = await runCLI(['fsm', 'show', 'order-flow', '--event', 'missing', '--json'], { cwd });
    expect(unknownEvent.exitCode).toBe(1);
    expect(JSON.parse(unknownEvent.stdout).status[0].message).toContain('Available events: create, submit, close');

    const unknownEventText = await runCLI(['fsm', 'show', 'order-flow', '--event', 'missing'], { cwd });
    expect(unknownEventText.exitCode).toBe(1);
    expect(unknownEventText.stderr).toContain('Available events: create, submit, close');

    const unknownStateWithValidEvent = await runCLI(
      ['fsm', 'show', 'order-flow', '--state', 'Missing', '--event', 'submit', '--json'],
      { cwd }
    );
    expect(unknownStateWithValidEvent.exitCode).toBe(1);
    expect(JSON.parse(unknownStateWithValidEvent.stdout).status[0].message).toContain(
      'Available states: Draft, Submitted'
    );

    const validStateWithUnknownEvent = await runCLI(
      ['fsm', 'show', 'order-flow', '--state', 'Draft', '--event', 'missing', '--json'],
      { cwd }
    );
    expect(validStateWithUnknownEvent.exitCode).toBe(1);
    expect(JSON.parse(validStateWithUnknownEvent.stdout).status[0].message).toContain(
      'Available events: create, submit, close'
    );

    const emptyState = await runCLI(['fsm', 'show', 'order-flow', '--state', '   ', '--json'], { cwd });
    expect(emptyState.exitCode).toBe(1);
    expect(JSON.parse(emptyState.stdout).status[0].message).toContain('--state must not be empty.');

    const emptyEvent = await runCLI(['fsm', 'show', 'order-flow', '--event', '', '--json'], { cwd });
    expect(emptyEvent.exitCode).toBe(1);
    expect(JSON.parse(emptyEvent.stdout).status[0].message).toContain('--event must not be empty.');

    const rejectedFull = await runCLI(['fsm', 'show', 'order-flow', '--full', '--json'], { cwd });
    expect(rejectedFull.exitCode).toBe(1);
    expect(rejectedFull.stdout + rejectedFull.stderr).toContain("unknown option '--full'");

    const rejectedFullText = await runCLI(['fsm', 'show', 'order-flow', '--full'], { cwd });
    expect(rejectedFullText.exitCode).toBe(1);
    expect(rejectedFullText.stderr).toContain("unknown option '--full'");
    expect(rejectedFullText.stdout).not.toContain('-->');
  });

  it('intersects shared event names with --state and reports (none) when an FSM has no events', async () => {
    await fs.writeFile(
      path.join(cwd, 'tspec', 'fsms', 'shared-event.mmd'),
      [
        '%% tspec-fsm: mode=full slug=shared-event lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Draft : create',
        '    Draft --> Review : submit',
        '    Review --> Running : retry',
        '    Draft --> Running : retry',
        '    Running --> [*] : finish',
        '',
      ].join('\n'),
      'utf-8'
    );

    const intersected = await runCLI(
      ['fsm', 'show', 'shared-event', '--state', 'Draft', '--event', 'retry', '--json'],
      { cwd }
    );
    expect(intersected.exitCode, intersected.stderr).toBe(0);
    const payload = JSON.parse(intersected.stdout);
    expect(payload.filters).toEqual({ state: 'Draft', event: 'retry' });
    expect(payload.transitionCount).toBe(1);
    expect(payload.transitions).toEqual([
      expect.objectContaining({ from: 'Draft', to: 'Running', event: 'retry' }),
    ]);
    expect(payload.states.map((s: { id: string }) => s.id)).toEqual(['Draft', 'Running']);

    await fs.writeFile(
      path.join(cwd, 'tspec', 'fsms', 'eventless.mmd'),
      [
        '%% tspec-fsm: mode=full slug=eventless lifecycle=persistent',
        'stateDiagram-v2',
        '    [*] --> Clear',
        '    Clear --> Clear',
        '',
      ].join('\n'),
      'utf-8'
    );

    const unknownOnEventless = await runCLI(
      ['fsm', 'show', 'eventless', '--event', 'tick', '--json'],
      { cwd }
    );
    expect(unknownOnEventless.exitCode).toBe(1);
    expect(JSON.parse(unknownOnEventless.stdout).status[0].message).toBe(
      "Unknown event 'tick'. Available events: (none)"
    );
  });

  it('reports validation diagnostics from fsm show when the FSM graph is invalid', async () => {
    await fs.writeFile(
      path.join(cwd, 'tspec', 'fsms', 'cycle-flow.mmd'),
      [
        '%% tspec-fsm: mode=full slug=cycle-flow lifecycle=terminating',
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

  it('isolates change-local machines from the published baseline', async () => {
    const directory = path.join(cwd, 'tspec', 'changes', 'draft', 'fsms');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'barrier.mmd'), [
      '%% tspec-fsm: mode=full slug=barrier lifecycle=persistent',
      'stateDiagram-v2',
      '    [*] --> Clear',
      '    Clear --> Clear : tick',
    ].join('\n'));
    const list = await runCLI(['fsm', 'list', '--change', 'draft', '--json'], { cwd });
    expect(list.exitCode, list.stderr).toBe(0);
    const item = { slug: 'barrier', lifecycle: 'persistent', path: 'changes/draft/fsms/barrier.mmd' };
    expect(JSON.parse(list.stdout)).toEqual([item]);
    const show = await runCLI(['fsm', 'show', 'barrier', '--change', 'draft', '--json'], { cwd });
    expect(show.exitCode, show.stderr).toBe(0);
    expect(JSON.parse(show.stdout)).toMatchObject({ ...item, stateCount: 1, transitionCount: 2 });
    const missing = await runCLI(['fsm', 'list', '--change', 'missing', '--json'], { cwd });
    expect(missing.exitCode).toBe(1);
    expect(JSON.parse(missing.stdout).status[0].message).toContain("Change 'missing' not found");
    for (const args of [
      ['show', 'barrier'],
      ['show', 'order-flow', '--change', 'draft'],
      ['list', '--change', '..'],
    ]) {
      const result = await runCLI(['fsm', ...args, '--json'], { cwd });
      expect(result.exitCode, result.stdout).toBe(1);
    }
  });

  it('rejects target aliases and missing lifecycle headers without fallbacks', async () => {
    for (const header of [
      '%% tspec-fsm: mode=full slug=legacy lifecycle=terminating target=legacy',
      '%% tspec-fsm: mode=full slug=legacy',
    ]) {
      await fs.writeFile(path.join(cwd, 'tspec', 'fsms', 'legacy.mmd'), `${header}\n`, 'utf-8');
      const invalidList = await runCLI(['fsm', 'list', '--json'], { cwd });
      expect(invalidList.exitCode).toBe(1);
      const listPayload = JSON.parse(invalidList.stdout);
      expect(listPayload.status[0].message).toContain('Invalid FSM files');
      expect(listPayload.status[0].message).toContain('fsms/legacy.mmd:1');
      const result = await runCLI(['fsm', 'show', 'legacy', '--json'], { cwd });
      expect(result.exitCode).toBe(1);
      const payload = JSON.parse(result.stdout);
      expect(payload.status[0].message).toContain("Failed to validate FSM 'legacy'");
    }
  });

  it('rejects a slug that does not match the FSM file name', async () => {
    await fs.writeFile(
      path.join(cwd, 'tspec', 'fsms', 'order-flow.mmd'),
      '%% tspec-fsm: mode=full slug=other-flow lifecycle=terminating\n',
      'utf-8'
    );
    const list = await runCLI(['fsm', 'list', '--json'], { cwd });
    expect(list.exitCode).toBe(1);
    const listPayload = JSON.parse(list.stdout);
    expect(listPayload.status[0].message).toContain('slug "other-flow"');
    expect(listPayload.status[0].message).toContain('"order-flow"');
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
