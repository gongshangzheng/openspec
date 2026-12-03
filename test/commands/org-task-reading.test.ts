import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// These cases spawn the OpenSpec CLI for most assertions; the suite default of 10s
// is too tight on a slow volume and produces false reds. A hang still surfaces, later.
vi.setConfig({ testTimeout: 60_000 });

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';

let cwd: string;
let changeDir: string;
let sourcePath: string;
const options = ['--change', 'demo'];
const evidence = '**** [PASS] Archived review\r\n  source =literal=\r\n';
const header = '#+OPENSPEC_TASK_MODEL: leaf-v1\r\n#+TODO: TODO DOING | DONE CANCELLED\r\n';
const source = header + [
  '* TODO Group', ':PROPERTIES:', ':ID: grp', ':END:',
  '** TODO Pending title', ':PROPERTIES:', ':ID: pending', ':DEPENDS_ON: pre, missing', ':END:',
  'Unselected description ~value~', '*** Acceptance Criteria', 'Selected criterion', '*** Evidence',
].join('\r\n') + '\r\n' + evidence + [
  '*** Rollback notes', 'Unselected notes', '** TODO Precondition', ':PROPERTIES:', ':ID: pre', ':END:', '',
].join('\r\n');

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-command-'));
  changeDir = path.join(cwd, 'openspec', 'changes', 'demo');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
  sourcePath = path.join(changeDir, 'tasks.org');
  await fs.writeFile(sourcePath, source);
});
afterEach(async () => {
  await fs.chmod(changeDir, 0o755).catch(() => undefined);
  await fs.rm(cwd, { recursive: true, force: true });
});

async function run(args: string[]) {
  const result = await runCLI(args, { cwd });
  expect(result.exitCode, result.stderr + result.stdout).toBe(0);
  return result.stdout;
}

it('shares section selection between text and JSON without writing any task artifacts', async () => {
  const show = ['task', 'show', '1.1', ...options];
  const metadata = {
    id: '1.1',
    position: '1.1',
    orgId: 'pending',
    title: 'Pending title',
    state: 'TODO',
    materializedState: 'TODO',
    derivedState: 'TODO',
    staleState: false,
    dependencies: ['1.2', 'id:missing'],
    dependencyTasks: [{ orgId: 'pre', position: '1.2' }, { orgId: 'missing' }],
    parent: { orgId: 'grp', position: '1' },
    children: [],
    sourcePath: await fs.realpath(sourcePath),
    line: 7,
  };
  expect(JSON.parse(await run([...show, '--json'])).task).toEqual({
    ...metadata,
    description: 'Unselected description ~value~',
    criteria: 'Selected criterion',
  });
  const selected = ['--sections', 'criteria,evidence'];
  expect(JSON.parse(await run([...show, ...selected, '--json'])).task).toEqual({
    ...metadata,
    criteria: 'Selected criterion',
    evidence,
  });
  const rendered = await run([...show, ...selected]);
  expect(rendered).toContain('1.1 TODO Pending title');
  expect(rendered).toContain(`${metadata.sourcePath}:7`);
  expect(rendered).toContain('Dependencies: 1.2, id:missing');
  expect(rendered).toContain('Selected criterion');
  expect(rendered).toContain(evidence);
  expect(rendered).not.toMatch(/Unselected/);
  expect(await run(show)).not.toContain('Archived review');
  expect(JSON.parse(await run([...show, '--sections', 'all', '--json'])).task).toEqual({
    ...metadata,
    description: 'Unselected description ~value~',
    criteria: 'Selected criterion',
    evidence,
    custom: [{ title: 'Rollback notes', content: 'Unselected notes\r\n' }],
  });
  expect(JSON.parse(await run(['task', 'list', ...options, '--json'])).tasks).toEqual([
    { id: '1', position: '1', orgId: 'grp', state: 'TODO', title: 'Group' },
    { id: '1.1', position: '1.1', orgId: 'pending', state: 'TODO', title: 'Pending title' },
    { id: '1.2', position: '1.2', orgId: 'pre', state: 'TODO', title: 'Precondition' },
  ]);
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(source);
  await expect(fs.stat(path.join(changeDir, 'tasks.md'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('shows the same native task by position and stable Org ID, including tree and dependency references', async () => {
  const native = [
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* DONE Prerequisite', ':PROPERTIES:', ':ID: prerequisite', ':END:',
    '* TODO Parent', ':PROPERTIES:', ':ID: parent', ':END:',
    'Root work',
    '** TODO Child', ':PROPERTIES:', ':ID: child', ':DEPENDS_ON: prerequisite, missing', ':END:',
    '*** Acceptance Criteria', 'Verify child', '',
  ].join('\r\n');
  await fs.writeFile(sourcePath, native);
  const listed = JSON.parse(await run(['task', 'list', ...options, '--json']));
  expect(listed.tasks).toEqual([
    { id: '1', position: '1', orgId: 'prerequisite', state: 'DONE', title: 'Prerequisite' },
    { id: '2', position: '2', orgId: 'parent', state: 'TODO', title: 'Parent' },
    { id: '2.1', position: '2.1', orgId: 'child', state: 'TODO', title: 'Child' },
  ]);
  const show = async (selector: string) => JSON.parse(await run(['task', 'show', selector, ...options, '--json'])).task;
  const child = await show('2.1');
  expect(await show('id:child')).toEqual(child);
  expect(child).toMatchObject({
    orgId: 'child', position: '2.1', line: 12, sourcePath: await fs.realpath(sourcePath),
    parent: { orgId: 'parent', position: '2' }, children: [],
    dependencies: ['1', 'id:missing'], dependencyTasks: [{ orgId: 'prerequisite', position: '1' }, { orgId: 'missing' }],
  });
  expect((await show('2')).children).toEqual([{ orgId: 'child', position: '2.1' }]);
  expect(await run(['task', 'show', 'id:child', ...options])).toContain('Org ID: child');
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
});

it.each([
  [':ID: first', ':ID: first', 'duplicate ID first'],
  [':ID: first', ':TASK_ID: 2.1', 'legacy TASK_ID property is not supported in leaf-v1'],
  [':ID: first', ':DEPENDS_ON: first', 'heading is missing ID'],
])('reports native identity errors without rewriting tasks (%s, %s)', async (first, second, error) => {
  const native = [
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* TODO First', ':PROPERTIES:', first, ':END:',
    '* TODO Second', ':PROPERTIES:', second, ':END:',
  ].join('\n');
  await fs.writeFile(sourcePath, native);
  const result = await runCLI(['task', 'show', '2', ...options, '--json'], { cwd });
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout).status[0].message).toContain(await fs.realpath(sourcePath));
  expect(JSON.parse(result.stdout).status[0].message).toContain(error);
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
});

it('selects only the earliest executable leaf without changing the task file', async () => {
  const heading = (stars: string, state: string, id: string, dependsOn?: string) => [
    `${stars} ${state} ${id}`, ':PROPERTIES:', `:ID: ${id}`, ...(dependsOn ? [`:DEPENDS_ON: ${dependsOn}`] : []), ':END:',
  ];
  const next = async (lines: string[]) => {
    const content = ['#+OPENSPEC_TASK_MODEL: leaf-v1', '#+TODO: TODO DOING | DONE CANCELLED', ...lines].join('\n');
    await fs.writeFile(sourcePath, content);
    const result = JSON.parse(await run(['task', 'next', ...options, '--json'])).next;
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(content);
    return result;
  };
  expect(await next([
    ...heading('*', 'CANCELLED', 'skipped'), ...heading('*', 'TODO', 'parent'),
    ...heading('**', 'DOING', 'child'), ...heading('*', 'TODO', 'later'),
  ])).toMatchObject({ state: 'ready', position: '2.1', orgId: 'child', taskState: 'DOING' });
  expect(await next([
    ...heading('*', 'CANCELLED', 'skipped'), ...heading('*', 'TODO', 'parent', 'skipped'),
    ...heading('**', 'TODO', 'child'), ...heading('*', 'TODO', 'later'),
  ])).toMatchObject({ state: 'blocked', position: '2.1', orgId: 'child', incomplete: ['1 (id:skipped, CANCELLED)'] });
  expect(await next([
    ...heading('*', 'TODO', 'parent'),
    ...heading('**', 'CANCELLED', 'child'), ...heading('*', 'TODO', 'later'),
  ])).toMatchObject({ state: 'ready', position: '2', orgId: 'later' });
});

it('starts only the task selected by next and resumes it without repeating the start prompt', async () => {
  const native = [
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* TODO Parent', ':PROPERTIES:', ':ID: parent', ':END:',
    '** TODO Child', ':PROPERTIES:', ':ID: child', ':END:',
    '* TODO Later', ':PROPERTIES:', ':ID: later', ':END:', '',
  ].join('\n');
  await fs.writeFile(sourcePath, native);
  const args = ['task', 'next', ...options, '--json'];
  const read = JSON.parse(await run(args)).next;
  expect(read).toMatchObject({ state: 'ready', orgId: 'child', taskState: 'TODO' });
  const first = JSON.parse(await run([...args, '--start']));
  expect(first).toMatchObject({ applied: true, details: { next: { orgId: 'child', taskState: 'DOING' }, guidance: { code: 'review_task_granularity' } } });
  const changed = native.replace('** TODO Child', '** DOING Child');
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(changed.replace('* TODO Parent', '* DOING Parent'));
  const again = JSON.parse(await run([...args, '--start']));
  expect(again).toMatchObject({ applied: false, details: { next: { orgId: 'child', taskState: 'DOING' } } });
  expect(again.details.guidance).toBeUndefined();
  const blocked = native.replace(':ID: child', ':ID: child\n:DEPENDS_ON: missing');
  await fs.writeFile(sourcePath, blocked);
  expect(JSON.parse(await run([...args, '--start']))).toMatchObject({ applied: false, details: { next: { state: 'blocked', orgId: 'child' } } });
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(blocked);
});

it('reports a blocked first task and rejects unknown section names', async () => {
  expect(JSON.parse(await run(['task', 'next', ...options, '--json'])).next).toMatchObject({
    state: 'blocked', orgId: 'pending', incomplete: ['1.2 (id:pre)'], unknown: ['id:missing'],
  });
  expect(await run(['task', 'next', ...options])).toContain('incomplete dependencies: 1.2 (id:pre); unknown dependencies: id:missing');
  for (const value of ['bogus', 'all,criteria']) {
    const invalid = await runCLI(['task', 'show', '1.1', ...options, '--sections', value, '--json'], { cwd });
    expect(invalid.exitCode).toBe(1);
    expect(JSON.parse(invalid.stdout).status[0].message).toContain('Invalid --sections selection');
  }
});

it('rejects legacy pre-leaf-v1 tasks.org with a clear file:line diagnostic across read commands', async () => {
  const legacy = ['* Group', '** TODO Legacy task', ':PROPERTIES:', ':TASK_ID: 1.1', ':END:', ''].join('\n');
  await fs.writeFile(sourcePath, legacy);
  const expectedPrefix = `${await fs.realpath(sourcePath)}:1: missing #+OPENSPEC_TASK_MODEL: leaf-v1 declaration`;
  for (const subcommand of [['list'], ['show', '1'], ['next'], ['ready']]) {
    const res = await runCLI(['task', ...subcommand, ...options], { cwd });
    expect(res.exitCode).toBe(1);
    const output = res.stderr + res.stdout;
    expect(output).toContain(expectedPrefix);
    expect(output).not.toContain('    at ');
  }
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(legacy);
});

it('reports a missing Org file and rejects a Markdown change without rewriting either', async () => {
  await fs.rm(sourcePath);
  const markdown = path.join(changeDir, 'tasks.md');
  await fs.writeFile(markdown, '- [ ] Decoy\n');
  const missing = await runCLI(['task', 'list', ...options], { cwd });
  expect(missing.exitCode).toBe(1);
  expect(missing.stderr + missing.stdout).toContain('Missing Org tasks file:');
  await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven\n');
  const unsupported = await runCLI(['task', 'list', ...options], { cwd });
  expect(unsupported.exitCode).toBe(1);
  expect(unsupported.stderr + unsupported.stdout).toContain('does not use the Org workflow');
  expect(await fs.readFile(markdown, 'utf8')).toBe('- [ ] Decoy\n');
});

it('reports materialized versus derived parent state as stale in show and graph JSON without rewriting tasks.org', async () => {
  const stale = header + [
    '* TODO Parent', ':PROPERTIES:', ':ID: parent', ':END:',
    '** DONE Child', ':PROPERTIES:', ':ID: child', ':END:', '',
  ].join('\r\n');
  await fs.writeFile(sourcePath, stale);

  const showJson = JSON.parse(await run(['task', 'show', '1', ...options, '--json']));
  expect(showJson.task).toMatchObject({
    orgId: 'parent',
    materializedState: 'TODO',
    derivedState: 'DONE',
    staleState: true,
  });
  expect(showJson.task.staleStateReason).toContain('does not match derived state');

  const graphJson = JSON.parse(await run(['task', 'graph', ...options, '--json']));
  expect(graphJson.staleStates).toEqual([
    expect.objectContaining({
      orgId: 'parent',
      position: '1',
      materializedState: 'TODO',
      derivedState: 'DONE',
    }),
  ]);
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(stale);
}, 20_000);

describe('org-task-reading (leaf-v1 direct body description)', () => {
  let rootDir: string;
  let tasksFile: string;
  const leafModelHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-read-'));
    const dir = path.join(rootDir, 'openspec', 'changes', 'leaf-read');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    tasksFile = path.join(dir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('returns direct body descriptions with lists, markup, and code blocks while isolating sections and descendants', async () => {
    const content = [
      leafModelHeader,
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-id',
      ':END:',
      'Parent overview:',
      '- Step *one*',
      '  - Detail ~code~',
      '#+begin_src org',
      '** Description',
      '*** TODO Quoted task inside src',
      '#+end_src',
      '** Notes',
      'Parent custom note',
      '** TODO Leaf Delivery',
      ':PROPERTIES:',
      ':ID: leaf-id',
      ':END:',
      'Leaf body with =literal= and example:',
      '#+begin_example',
      '*** 验收标准',
      '#+end_example',
      '*** Acceptance Criteria',
      '- Verify direct body output',
      '*** Evidence',
      '**** [PASS] Recorded proof',
      '  evidence body',
      '*** Extras',
      'Leaf extra note',
      '',
    ].join('\n');
    await fs.writeFile(tasksFile, content, 'utf-8');

    const parentShow = await runCLI(
      ['task', 'show', 'id:parent-id', '--change', 'leaf-read', '--json'],
      { cwd: rootDir }
    );
    expect(parentShow.exitCode, parentShow.stderr + parentShow.stdout).toBe(0);
    const parentTask = JSON.parse(parentShow.stdout).task;
    expect(parentTask.description).toBe(
      [
        'Parent overview:',
        '- Step *one*',
        '  - Detail ~code~',
        '#+begin_src org',
        '** Description',
        '*** TODO Quoted task inside src',
        '#+end_src',
      ].join('\n')
    );
    expect(parentTask.description).not.toContain('Parent custom note');
    expect(parentTask.description).not.toContain('Leaf body');

    const leafShow = await runCLI(
      ['task', 'show', '1.1', '--change', 'leaf-read', '--json'],
      { cwd: rootDir }
    );
    expect(leafShow.exitCode, leafShow.stderr + leafShow.stdout).toBe(0);
    const leafTask = JSON.parse(leafShow.stdout).task;
    expect(leafTask.description).toBe(
      [
        'Leaf body with =literal= and example:',
        '#+begin_example',
        '*** 验收标准',
        '#+end_example',
      ].join('\n')
    );
    expect(leafTask.criteria).toBe('- Verify direct body output');

    const textShow = await runCLI(['task', 'show', 'id:leaf-id', '--change', 'leaf-read'], {
      cwd: rootDir,
    });
    expect(textShow.exitCode, textShow.stderr + textShow.stdout).toBe(0);
    expect(textShow.stdout).toContain('Description\nLeaf body with =literal= and example:');
    expect(textShow.stdout).toContain('*** 验收标准');
    expect(await fs.readFile(tasksFile, 'utf8')).toBe(content);
  });

  it('rejects legacy Description and Chinese alias sections with clear diagnostics', async () => {
    for (const [heading, hint] of [
      ['Description', 'use direct body prose after the task properties instead'],
      ['描述', 'use direct body prose after the task properties instead'],
      ['验收标准', "use 'Acceptance Criteria' instead"],
      ['验收结果', "use 'Evidence' instead"],
    ] as const) {
      const legacy = [
        leafModelHeader,
        '* TODO Legacy Item',
        ':PROPERTIES:',
        ':ID: legacy-item',
        ':END:',
        `** ${heading}`,
        'Old body',
        '',
      ].join('\n');
      await fs.writeFile(tasksFile, legacy, 'utf-8');

      const showRes = await runCLI(
        ['task', 'show', '1', '--change', 'leaf-read', '--json'],
        { cwd: rootDir }
      );
      expect(showRes.exitCode).toBe(1);
      expect(showRes.stderr + showRes.stdout).toContain(
        `legacy section heading '${heading}' in task legacy-item is not supported in leaf-v1; ${hint}`
      );
      expect(await fs.readFile(tasksFile, 'utf-8')).toBe(legacy);
    }
  });
});

describe('org-task-reading (leaf-v1 next selection)', () => {
  let rootDir: string;
  let tasksFile: string;
  const leafModelHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-next-'));
    const dir = path.join(rootDir, 'openspec', 'changes', 'leaf-next');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    tasksFile = path.join(dir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const runNext = async (content: string, json = true) => {
    await fs.writeFile(tasksFile, content, 'utf-8');
    const res = await runCLI(
      ['task', 'next', '--change', 'leaf-next', ...(json ? ['--json'] : [])],
      { cwd: rootDir }
    );
    expect(res.exitCode, res.stderr + res.stdout).toBe(0);
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(content);
    return json ? JSON.parse(res.stdout).next : res.stdout;
  };

  const runRunnable = async (content: string, json = true) => {
    await fs.writeFile(tasksFile, content, 'utf-8');
    const res = await runCLI(
      ['task', 'next', '--runnable', '--change', 'leaf-next', ...(json ? ['--json'] : [])],
      { cwd: rootDir }
    );
    expect(res.exitCode, res.stderr + res.stdout).toBe(0);
    expect(await fs.readFile(tasksFile, 'utf-8')).toBe(content);
    return json ? JSON.parse(res.stdout).runnable : res.stdout;
  };

  it('never picks parent tasks and selects explicit acceptance or DOING leaves in document order', async () => {
    expect(await runNext(`${leafModelHeader}\n`)).toEqual({ state: 'empty' });

    const passCheckSha = computeCriteriaSha256('Pass check')!;
    const acceptanceReady = [
      leafModelHeader,
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-scope',
      ':END:',
      '** DONE Impl Child',
      ':PROPERTIES:',
      ':ID: impl-child',
      ':END:',
      '*** Acceptance Criteria',
      'Pass check',
      '*** Evidence',
      '**** [PASS] Verified',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${passCheckSha}`,
      ':RECORDED_AT: 2026-12-02T12:00:00Z',
      ':END:',
      'Verified check.',
      '** DOING Acceptance Leaf',
      ':PROPERTIES:',
      ':ID: accept-leaf',
      ':DEPENDS_ON: impl-child',
      ':END:',
      '*** Acceptance Criteria',
      'Final verification',
      '',
    ].join('\n');
    expect(await runNext(acceptanceReady)).toEqual({
      state: 'ready',
      taskId: '1.2',
      position: '1.2',
      orgId: 'accept-leaf',
      taskState: 'DOING',
    });

    // Parent heading stays TODO even after all leaves complete -> returns all_done, not parent.
    const allFinished = [
      leafModelHeader,
      '* TODO Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-scope',
      ':END:',
      '** DONE Finished Leaf',
      ':PROPERTIES:',
      ':ID: done-leaf',
      ':END:',
      '',
    ].join('\n');
    expect(await runNext(allFinished)).toEqual({ state: 'all_done' });
  });

  it('blocks earliest leaf on ancestor or unverified prerequisite failures without skipping later leaves', async () => {
    const blockedDoc = [
      leafModelHeader,
      '* DONE Unverified Upstream',
      ':PROPERTIES:',
      ':ID: unverified-up',
      ':END:',
      '** Acceptance Criteria',
      'Must have evidence',
      '* TODO Ancestor Container',
      ':PROPERTIES:',
      ':ID: ancestor-p',
      ':DEPENDS_ON: unverified-up',
      ':END:',
      '** TODO Earliest Child',
      ':PROPERTIES:',
      ':ID: child-first',
      ':DEPENDS_ON: missing-dep',
      ':END:',
      '* TODO Independent Later Leaf',
      ':PROPERTIES:',
      ':ID: later-leaf',
      ':END:',
      '',
    ].join('\n');

    expect(await runNext(blockedDoc)).toEqual({
      state: 'blocked',
      taskId: '2.1',
      position: '2.1',
      orgId: 'child-first',
      incomplete: ['1 (id:unverified-up)'],
      unknown: ['id:missing-dep'],
      reason: 'inherited from ancestor 2 (id:ancestor-p)',
    });

    const textOut = await runNext(blockedDoc, false);
    expect(textOut).toContain('Task 2.1 is blocked');
    expect(textOut).toContain('1 (id:unverified-up)');
    expect(textOut).toContain('id:missing-dep');
    expect(textOut).toContain('inherited from ancestor 2 (id:ancestor-p)');
  });

  it('releases downstream dependents of an all-cancelled parent and selects independent leaves instead of the parent', async () => {
    const blockedByCancelledParent = [
      leafModelHeader,
      '* TODO Cancelled Parent',
      ':PROPERTIES:',
      ':ID: cancelled-parent',
      ':END:',
      '** CANCELLED Dropped Child',
      ':PROPERTIES:',
      ':ID: dropped-child',
      ':END:',
      '*** Cancellation',
      'Scope removed',
      '* TODO Downstream Dependent',
      ':PROPERTIES:',
      ':ID: down-leaf',
      ':DEPENDS_ON: cancelled-parent',
      ':END:',
      '',
    ].join('\n');
    expect(await runNext(blockedByCancelledParent)).toEqual({
      state: 'ready',
      taskId: '2',
      position: '2',
      orgId: 'down-leaf',
      taskState: 'TODO',
    });

    const readyIndependent = [
      leafModelHeader,
      '* TODO Cancelled Parent',
      ':PROPERTIES:',
      ':ID: cancelled-parent',
      ':END:',
      '** CANCELLED Dropped Child',
      ':PROPERTIES:',
      ':ID: dropped-child',
      ':END:',
      '*** Cancellation',
      'Scope removed',
      '* TODO Independent Ready Leaf',
      ':PROPERTIES:',
      ':ID: indep-leaf',
      ':END:',
      '',
    ].join('\n');
    expect(await runNext(readyIndependent)).toEqual({
      state: 'ready',
      taskId: '2',
      position: '2',
      orgId: 'indep-leaf',
      taskState: 'TODO',
    });
  });

  it('reports an ABORTED leaf as blocked instead of claiming every task is complete', async () => {
    const abortedOnly = [
      leafModelHeader,
      '* WAITING Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-scope',
      ':END:',
      '** ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed-leaf',
      ':END:',
      '*** Acceptance Criteria',
      'Exchange tokens',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:00:00.000Z',
      'Token exchange failed',
      '',
    ].join('\n');

    expect(await runNext(abortedOnly)).toEqual({
      state: 'blocked',
      taskId: '1.1',
      position: '1.1',
      orgId: 'failed-leaf',
      incomplete: [],
      unknown: [],
      reason: 'ABORTED leaf is not runnable; reopen it to retry or cancel it',
    });
    const textOut = await runNext(abortedOnly, false);
    expect(textOut).toContain('Task 1.1 is blocked');
    expect(textOut).toContain('ABORTED');
  });

  it('names ABORTED for a failed dependency or waiting parent and keeps cancelled dependencies released', async () => {
    // The dependent is first in document order so next reports it blocked by the later failure.
    const blockedByFailedLeaf = [
      leafModelHeader,
      '* TODO Downstream First',
      ':PROPERTIES:',
      ':ID: down-leaf',
      ':DEPENDS_ON: failed-leaf',
      ':END:',
      '** Acceptance Criteria',
      'Downstream works',
      '* WAITING Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-scope',
      ':END:',
      '** ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed-leaf',
      ':END:',
      '*** Acceptance Criteria',
      'Exchange tokens',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:00:00.000Z',
      'Token exchange failed',
      '',
    ].join('\n');
    expect(await runNext(blockedByFailedLeaf)).toEqual({
      state: 'blocked',
      taskId: '1',
      position: '1',
      orgId: 'down-leaf',
      incomplete: ['2.1 (id:failed-leaf, ABORTED)'],
      unknown: [],
    });
    const failedText = await runNext(blockedByFailedLeaf, false);
    expect(failedText).toContain('incomplete dependencies: 2.1 (id:failed-leaf, ABORTED)');
    expect(failedText).not.toContain('CANCELLED');

    // Depending on a WAITING parent reports the failure that waits it, not a generic undelivered task.
    const blockedByWaitingParent = [
      leafModelHeader,
      '* TODO Child Of Failed Parent',
      ':PROPERTIES:',
      ':ID: down-parent-leaf',
      ':DEPENDS_ON: failed-parent',
      ':END:',
      '** Acceptance Criteria',
      'Child works',
      '* WAITING Failed Parent',
      ':PROPERTIES:',
      ':ID: failed-parent',
      ':END:',
      '** ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed-leaf',
      ':END:',
      '*** Acceptance Criteria',
      'Exchange tokens',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:00:00.000Z',
      'Token exchange failed',
      '',
    ].join('\n');
    expect(await runNext(blockedByWaitingParent)).toEqual({
      state: 'blocked',
      taskId: '1',
      position: '1',
      orgId: 'down-parent-leaf',
      incomplete: ['2 (id:failed-parent, ABORTED)'],
      unknown: [],
    });

    // A recorded cancellation satisfies its dependents exactly like delivery, so it never blocks.
    const releasedByCancellation = [
      leafModelHeader,
      '* CANCELLED Dropped Upstream',
      ':PROPERTIES:',
      ':ID: dropped-upstream',
      ':END:',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:10:00.000Z',
      'Scope removed',
      '* TODO Released Downstream',
      ':PROPERTIES:',
      ':ID: released-downstream',
      ':DEPENDS_ON: dropped-upstream',
      ':END:',
      '** Acceptance Criteria',
      'Downstream works',
      '',
    ].join('\n');
    expect(await runNext(releasedByCancellation)).toEqual({
      state: 'ready',
      taskId: '2',
      position: '2',
      orgId: 'released-downstream',
      taskState: 'TODO',
    });
  });

  it('does not skip an earlier ABORTED leaf for a later independent leaf', async () => {
    const abortedBeforeIndependent = [
      leafModelHeader,
      '* WAITING Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-scope',
      ':END:',
      '** ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed-leaf',
      ':END:',
      '*** Acceptance Criteria',
      'Exchange tokens',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:00:00.000Z',
      'Token exchange failed',
      '* TODO Independent Later Leaf',
      ':PROPERTIES:',
      ':ID: later-leaf',
      ':END:',
      '** Acceptance Criteria',
      'Later leaf works',
      '',
    ].join('\n');

    expect(await runNext(abortedBeforeIndependent)).toEqual({
      state: 'blocked',
      taskId: '1.1',
      position: '1.1',
      orgId: 'failed-leaf',
      incomplete: [],
      unknown: [],
      reason: 'ABORTED leaf is not runnable; reopen it to retry or cancel it',
    });
  });

  it('classifies ABORTED leaves and their dependents as blocked while WAITING parents stay out of every candidate list', async () => {
    const content = [
      leafModelHeader,
      '* WAITING Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-scope',
      ':END:',
      '** ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed-leaf',
      ':END:',
      '*** Acceptance Criteria',
      'Exchange tokens',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:00:00.000Z',
      'Token exchange failed',
      '** TODO Sibling Leaf',
      ':PROPERTIES:',
      ':ID: sibling-leaf',
      ':END:',
      '*** Acceptance Criteria',
      'Sibling works',
      '* TODO Downstream Dependent',
      ':PROPERTIES:',
      ':ID: down-leaf',
      ':DEPENDS_ON: failed-leaf',
      ':END:',
      '** Acceptance Criteria',
      'Downstream works',
      '',
    ].join('\n');

    const runnable = await runRunnable(content);
    expect(runnable.state).toBe('runnable');
    expect(runnable.startable.map((candidate: { orgId: string }) => candidate.orgId)).toEqual([
      'sibling-leaf',
    ]);
    expect(runnable.resumable).toEqual([]);
    expect(runnable.blocked.map((candidate: { orgId: string }) => candidate.orgId)).toEqual([
      'failed-leaf',
      'down-leaf',
    ]);
    expect(runnable.blocked[0]).toMatchObject({
      state: 'ABORTED',
      reason: 'ABORTED leaf is not runnable; reopen it to retry or cancel it',
    });
    expect(runnable.blocked[1]).toMatchObject({
      incomplete: ['1.1 (id:failed-leaf, ABORTED)'],
      blockedBy: [
        expect.objectContaining({ dependencyId: 'failed-leaf', reason: 'aborted' }),
      ],
    });
    expect(
      [...runnable.startable, ...runnable.resumable, ...runnable.blocked].map(
        (candidate: { orgId: string }) => candidate.orgId
      )
    ).not.toContain('parent-scope');
    expect(await runRunnable(content, false)).toContain('ABORTED');

    // With nothing startable left the runnable view reports the blocked failure instead of all_done.
    const abortedOnly = [
      leafModelHeader,
      '* WAITING Parent Scope',
      ':PROPERTIES:',
      ':ID: parent-scope',
      ':END:',
      '** ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed-leaf',
      ':END:',
      '*** Acceptance Criteria',
      'Exchange tokens',
      '*** Cancellation',
      'Recorded at: 2026-12-05T09:00:00.000Z',
      'Token exchange failed',
      '',
    ].join('\n');
    const abortedRunnable = await runRunnable(abortedOnly);
    expect(abortedRunnable.state).toBe('blocked');
    expect(abortedRunnable.startable).toEqual([]);
    expect(abortedRunnable.resumable).toEqual([]);
    expect(abortedRunnable.blocked.map((candidate: { orgId: string }) => candidate.orgId)).toEqual([
      'failed-leaf',
    ]);
  });
});

describe('org-task-reading (task-graph.json read recovery & non-writing)', () => {
  it('rebuilds missing, corrupt, wrong-version, and mismatched-path task-graph.json across list/show/next/ready', async () => {
    const graphPath = path.join(changeDir, 'task-graph.json');
    const passSha = computeCriteriaSha256('Pass check');
    const doc = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Completed Task',
      ':PROPERTIES:',
      ':ID: task-a',
      ':END:',
      '** Acceptance Criteria',
      'Pass check',
      '** Evidence',
      '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${passSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      '* TODO Pending Task',
      ':PROPERTIES:',
      ':ID: task-b',
      ':DEPENDS_ON: task-a',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, doc, 'utf-8');

    // 1. Missing graph recovered by task list.
    await fs.rm(graphPath, { force: true });
    expect((await runCLI(['task', 'list', ...options, '--json'], { cwd })).exitCode).toBe(0);
    const afterList = JSON.parse(await fs.readFile(graphPath, 'utf-8'));
    expect(afterList.sourcePath).toBe('tasks.org');
    expect(afterList.formatVersion).toBe(1);

    // 2. Corrupt JSON recovered by task show.
    await fs.writeFile(graphPath, '{corrupt json', 'utf-8');
    expect((await runCLI(['task', 'show', 'id:task-b', ...options, '--json'], { cwd })).exitCode).toBe(0);
    expect(JSON.parse(await fs.readFile(graphPath, 'utf-8'))).toEqual(afterList);

    // 3. Unsupported formatVersion recovered by task next.
    await fs.writeFile(graphPath, JSON.stringify({ ...afterList, formatVersion: 99 }), 'utf-8');
    const nextRes = await runCLI(['task', 'next', ...options, '--json'], { cwd });
    expect(nextRes.exitCode).toBe(0);
    expect(JSON.parse(nextRes.stdout).next).toMatchObject({ state: 'ready', orgId: 'task-b' });
    expect(JSON.parse(await fs.readFile(graphPath, 'utf-8'))).toEqual(afterList);

    // 4. Mismatched sourcePath recovered by task ready.
    await fs.writeFile(
      graphPath,
      JSON.stringify({ ...afterList, sourcePath: 'nested/other.org' }),
      'utf-8'
    );
    const readyRes = await runCLI(['task', 'ready', ...options, '--json'], { cwd });
    expect(readyRes.exitCode).toBe(1);
    expect(JSON.parse(readyRes.stdout).verifiedDoneCount).toBe(1);
    expect(JSON.parse(await fs.readFile(graphPath, 'utf-8'))).toEqual(afterList);
  });

  it('never hits cache after a same-position and same-byte-length hand edit in tasks.org', async () => {
    const graphPath = path.join(changeDir, 'task-graph.json');
    const doneSha = computeCriteriaSha256('Done');
    const makeDoc = (depId: 't-done' | 't-open') =>
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* DONE Pre Done',
        ':PROPERTIES:',
        ':ID: t-done',
        ':END:',
        '** Acceptance Criteria',
        'Done',
        '** Evidence',
        '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
        ':PROPERTIES:',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${doneSha}`,
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        '* TODO Pre Open',
        ':PROPERTIES:',
        ':ID: t-open',
        ':END:',
        '* TODO Target',
        ':PROPERTIES:',
        ':ID: t-main',
        `:DEPENDS_ON: ${depId}`,
        ':END:',
        '',
      ].join('\n');

    const readyDoc = makeDoc('t-done');
    const blockedDoc = makeDoc('t-open');
    expect(Buffer.byteLength(blockedDoc)).toBe(Buffer.byteLength(readyDoc));

    await fs.writeFile(sourcePath, readyDoc, 'utf-8');
    const firstNext = await runCLI(['task', 'next', ...options, '--json'], { cwd });
    expect(firstNext.exitCode).toBe(0);
    expect(JSON.parse(firstNext.stdout).next).toMatchObject({ state: 'ready', orgId: 't-open' });
    const firstGraph = JSON.parse(await fs.readFile(graphPath, 'utf-8'));

    // Hand-edit tasks.org keeping task count, positions, and exact byte size identical.
    await fs.writeFile(sourcePath, blockedDoc, 'utf-8');
    const targetShow = await runCLI(['task', 'show', 'id:t-main', ...options, '--json'], { cwd });
    expect(targetShow.exitCode).toBe(0);
    expect(JSON.parse(targetShow.stdout).task.dependencies).toEqual(['2']);
    const secondGraph = JSON.parse(await fs.readFile(graphPath, 'utf-8'));
    expect(secondGraph.sourceSha256).not.toBe(firstGraph.sourceSha256);
    expect(
      secondGraph.nodes.find((node: { taskId: string }) => node.taskId === 't-main')?.entry.ready
    ).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'returns current snapshot results with non-persisted warnings in read-only directories and never uses stale cache',
    async () => {
      const graphPath = path.join(changeDir, 'task-graph.json');
      const v1 = [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO Step A',
        ':PROPERTIES:',
        ':ID: a1',
        ':END:',
        '',
      ].join('\n');
      await fs.writeFile(sourcePath, v1, 'utf-8');
      expect((await runCLI(['task', 'list', ...options, '--json'], { cwd })).exitCode).toBe(0);

      // Update tasks.org cleanly (so task-graph.json becomes stale), then chmod changeDir read-only.
      const v2 = [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO Step A',
        ':PROPERTIES:',
        ':ID: a1',
        ':END:',
        '* TODO Step B',
        ':PROPERTIES:',
        ':ID: b1',
        ':END:',
        '',
      ].join('\n');
      await fs.writeFile(sourcePath, v2, 'utf-8');
      const staleGraphRaw = await fs.readFile(graphPath, 'utf-8');

      await fs.chmod(changeDir, 0o555);
      try {
        const listJson = await runCLI(['task', 'list', ...options, '--json'], { cwd });
        expect(listJson.exitCode).toBe(0);
        const parsedList = JSON.parse(listJson.stdout);
        expect(parsedList.tasks).toHaveLength(2);
        expect(parsedList.warnings).toEqual([
          expect.objectContaining({ code: 'graph_not_persisted' }),
        ]);

        const nextText = await runCLI(['task', 'next', ...options], { cwd });
        expect(nextText.exitCode).toBe(0);
        expect(nextText.stdout).toContain('Next task: 1.');
        expect(nextText.stderr).toContain('task-graph.json was not persisted');

        const showJson = await runCLI(['task', 'show', 'id:b1', ...options, '--json'], { cwd });
        expect(showJson.exitCode).toBe(0);
        expect(JSON.parse(showJson.stdout).warnings).toEqual([
          expect.objectContaining({ code: 'graph_not_persisted' }),
        ]);

        const readyJson = await runCLI(['task', 'ready', ...options, '--json'], { cwd });
        expect(readyJson.exitCode).toBe(1);
        const parsedReady = JSON.parse(readyJson.stdout);
        expect(parsedReady.total).toBe(2);
        expect(parsedReady.warnings).toEqual([
          expect.objectContaining({ code: 'graph_not_persisted' }),
        ]);
        expect(await fs.readFile(graphPath, 'utf-8')).toBe(staleGraphRaw);
      } finally {
        await fs.chmod(changeDir, 0o755);
      }
    }
  );

  it('keeps check-id, --preview, list, status, and archive preflight non-writing for task-graph.json', async () => {
    const graphPath = path.join(changeDir, 'task-graph.json');
    await fs.writeFile(path.join(changeDir, 'proposal.org'), '* Why\nPreflight test.\n');
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n');
    await fs.writeFile(
      sourcePath,
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO Initial Leaf',
        ':PROPERTIES:',
        ':ID: init-1',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );

    expect((await runCLI(['task', 'check-id', '2', ...options, '--json'], { cwd })).exitCode).toBe(0);
    expect(
      (
        await runCLI(
          ['task', 'create', ...options, '--id', '2', '--title', 'Preview Only', '--preview', '--json'],
          { cwd }
        )
      ).exitCode
    ).toBe(0);
    expect(
      (
        await runCLI(
          ['task', 'edit', 'id:init-1', ...options, '--title', 'Preview Edit', '--preview', '--json'],
          { cwd }
        )
      ).exitCode
    ).toBe(0);
    expect((await runCLI(['list', '--json'], { cwd })).exitCode).toBe(0);
    expect((await runCLI(['status', ...options, '--json'], { cwd })).exitCode).toBe(0);
    expect((await runCLI(['archive', 'demo', '--yes', '--json'], { cwd })).exitCode).toBe(1);

    await expect(fs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(changeDir, '.tasks.org.lock'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

describe('openspec task current', () => {
  it('lists all DOING leaf tasks in document order across depths, excluding DOING parents and preserving raw bytes', async () => {
    const content =
      '\uFEFF' +
      [
        '#+TITLE: Current Tasks',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* DOING Parent Scope',
        ':PROPERTIES:',
        ':ID: p-1',
        ':END:',
        '** DOING First Leaf',
        ':PROPERTIES:',
        ':ID: l-1',
        ':END:',
        '*** Acceptance Criteria',
        '- First criterion',
        '** DONE Completed Leaf',
        ':PROPERTIES:',
        ':ID: l-2',
        ':END:',
        '*** Acceptance Criteria',
        '- Done criterion',
        '** TODO Pending Leaf',
        ':PROPERTIES:',
        ':ID: l-3',
        ':END:',
        '* TODO Second Parent',
        ':PROPERTIES:',
        ':ID: p-2',
        ':END:',
        '** DOING Deep Parent',
        ':PROPERTIES:',
        ':ID: p-2-1',
        ':END:',
        '*** DOING Deep Leaf',
        ':PROPERTIES:',
        ':ID: l-4',
        ':END:',
        '**** Acceptance Criteria',
        '- Deep criterion',
        '** CANCELLED Dropped Leaf',
        ':PROPERTIES:',
        ':ID: l-5',
        ':END:',
        '* DOING Top Level Leaf',
        ':PROPERTIES:',
        ':ID: l-6',
        ':END:',
        '** Acceptance Criteria',
        '- Solo criterion',
        '',
      ].join('\r\n');
    await fs.writeFile(sourcePath, Buffer.from(content, 'utf-8'));
    const beforeBytes = await fs.readFile(sourcePath);

    const jsonRes = await runCLI(['task', 'current', ...options, '--json'], { cwd });
    expect(jsonRes.exitCode, jsonRes.stderr + jsonRes.stdout).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout);
    expect(parsed.change).toBe('demo');
    expect(parsed.tasks).toEqual([
      { id: '1.1', position: '1.1', orgId: 'l-1', title: 'First Leaf', state: 'DOING' },
      { id: '2.1.1', position: '2.1.1', orgId: 'l-4', title: 'Deep Leaf', state: 'DOING' },
      { id: '3', position: '3', orgId: 'l-6', title: 'Top Level Leaf', state: 'DOING' },
    ]);

    const textRes = await runCLI(['task', 'current', ...options], { cwd });
    expect(textRes.exitCode, textRes.stderr + textRes.stdout).toBe(0);
    expect(textRes.stdout).toBe(
      [
        '1.1 DOING First Leaf (id:l-1)',
        '2.1.1 DOING Deep Leaf (id:l-4)',
        '3 DOING Top Level Leaf (id:l-6)',
      ].join('\n') + '\n'
    );

    expect(Buffer.compare(await fs.readFile(sourcePath), beforeBytes)).toBe(0);
  });

  it('continues listing DOING leaves that later became blocked without re-evaluating resume conditions or mutating tasks.org', async () => {
    const passSha = computeCriteriaSha256('- Upstream pass');
    const content = [
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Unverified Upstream',
      ':PROPERTIES:',
      ':ID: up-unverified',
      ':END:',
      '** Acceptance Criteria',
      '- Requires fresh pass',
      '* DONE Valid Upstream',
      ':PROPERTIES:',
      ':ID: up-reopen',
      ':END:',
      '** Acceptance Criteria',
      '- Upstream pass',
      '** Evidence',
      '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
      ':PROPERTIES:',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${passSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      '* DOING Blocked Active Leaf',
      ':PROPERTIES:',
      ':ID: l-blocked',
      ':DEPENDS_ON: up-unverified, missing-dep',
      ':END:',
      '** Acceptance Criteria',
      '- Blocked criterion',
      '* TODO Ready Later Leaf',
      ':PROPERTIES:',
      ':ID: l-later',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, content, 'utf-8');

    // Also reopen up-reopen with --continue -> enters DOING directly in document order.
    const reopened = await runCLI(
      ['task', 'reopen', 'id:up-reopen', '--continue', '--reason', 'Need rework', ...options, '--json'],
      { cwd }
    );
    expect(reopened.exitCode, reopened.stderr + reopened.stdout).toBe(0);

    const beforeBytes = await fs.readFile(sourcePath);
    const curRes = await runCLI(['task', 'current', ...options, '--json'], { cwd });
    expect(curRes.exitCode, curRes.stderr + curRes.stdout).toBe(0);
    expect(JSON.parse(curRes.stdout).tasks).toEqual([
      { id: '2', position: '2', orgId: 'up-reopen', title: 'Valid Upstream', state: 'DOING' },
      { id: '3', position: '3', orgId: 'l-blocked', title: 'Blocked Active Leaf', state: 'DOING' },
    ]);
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeBytes)).toBe(0);
  });

  it('supports empty results cleanly in both text and JSON even when a parent is marked DOING', async () => {
    await fs.writeFile(
      sourcePath,
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* DOING Parent Only',
        ':PROPERTIES:',
        ':ID: p-only',
        ':END:',
        '** TODO Child Todo',
        ':PROPERTIES:',
        ':ID: c-todo',
        ':END:',
        '* CANCELLED Dropped Leaf',
        ':PROPERTIES:',
        ':ID: l-drop',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );
    const beforeBytes = await fs.readFile(sourcePath);

    const jsonRes = await runCLI(['task', 'current', ...options, '--json'], { cwd });
    expect(jsonRes.exitCode).toBe(0);
    expect(JSON.parse(jsonRes.stdout).tasks).toEqual([]);

    const textRes = await runCLI(['task', 'current', ...options], { cwd });
    expect(textRes.exitCode).toBe(0);
    expect(textRes.stdout.trim()).toBe('No Org tasks are currently in progress.');
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeBytes)).toBe(0);
  });

  it('lists only DOING leaves and omits ABORTED, WAITING, and parent rows', async () => {
    await fs.writeFile(
      sourcePath,
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '* WAITING Active Parent',
        ':PROPERTIES:',
        ':ID: p-active',
        ':END:',
        '** DOING Active Leaf',
        ':PROPERTIES:',
        ':ID: l-active',
        ':END:',
        '*** Acceptance Criteria',
        '- Active criterion',
        '** WAITING Waiting Parent',
        ':PROPERTIES:',
        ':ID: p-waiting',
        ':END:',
        '*** ABORTED Failed Leaf',
        ':PROPERTIES:',
        ':ID: l-aborted',
        ':END:',
        '**** Acceptance Criteria',
        '- Failed criterion',
        '**** Cancellation',
        'Recorded at: 2026-12-05T09:00:00.000Z',
        'Token exchange failed',
        '',
      ].join('\n'),
      'utf-8'
    );
    const beforeBytes = await fs.readFile(sourcePath);

    const jsonRes = await runCLI(['task', 'current', ...options, '--json'], { cwd });
    expect(jsonRes.exitCode, jsonRes.stderr + jsonRes.stdout).toBe(0);
    expect(JSON.parse(jsonRes.stdout).tasks).toEqual([
      { id: '1.1', position: '1.1', orgId: 'l-active', title: 'Active Leaf', state: 'DOING' },
    ]);

    const textRes = await runCLI(['task', 'current', ...options], { cwd });
    expect(textRes.exitCode, textRes.stderr + textRes.stdout).toBe(0);
    expect(textRes.stdout).toBe('1.1 DOING Active Leaf (id:l-active)\n');
    expect(textRes.stdout).not.toContain('ABORTED');
    expect(textRes.stdout).not.toContain('WAITING');
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeBytes)).toBe(0);
  });

  it('rejects legacy plain groupings and supports --store from nested subdirectories', async () => {
    await fs.writeFile(
      sourcePath,
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '* 1. Plain Group',
        '** DOING Child',
        ':PROPERTIES:',
        ':ID: c-1',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );
    const badRes = await runCLI(['task', 'current', ...options, '--json'], { cwd });
    expect(badRes.exitCode).toBe(1);
    expect(badRes.stdout + badRes.stderr).toMatch(/pure grouping heading/i);

    const storeRoot = path.join(cwd, 'ext-store');
    const nestedCwd = path.join(cwd, 'packages', 'sub', 'src');
    const env = {
      XDG_CONFIG_HOME: path.join(cwd, 'xdg-config'),
      XDG_DATA_HOME: path.join(cwd, 'xdg-data'),
      XDG_STATE_HOME: path.join(cwd, 'xdg-state'),
      XDG_CACHE_HOME: path.join(cwd, 'xdg-cache'),
      OPENSPEC_TELEMETRY: '0',
    };
    await fs.mkdir(storeRoot, { recursive: true });
    await fs.mkdir(nestedCwd, { recursive: true });
    expect(
      (await runCLI(['store', 'setup', 'ext', '--path', storeRoot, '--no-init-git', '--json'], { cwd, env })).exitCode
    ).toBe(0);

    const storeChange = path.join(storeRoot, 'openspec', 'changes', 'store-demo');
    const storeTasks = path.join(storeChange, 'tasks.org');
    await fs.mkdir(storeChange, { recursive: true });
    await fs.writeFile(path.join(storeChange, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(
      storeTasks,
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* DOING Store Active Leaf',
        ':PROPERTIES:',
        ':ID: store-1',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );
    const beforeStoreBytes = await fs.readFile(storeTasks);

    const storeRes = await runCLI(
      ['task', 'current', '--change', 'store-demo', '--store', 'ext', '--json'],
      { cwd: nestedCwd, env }
    );
    expect(storeRes.exitCode, storeRes.stderr + storeRes.stdout).toBe(0);
    const parsed = JSON.parse(storeRes.stdout);
    expect(parsed.root).toMatchObject({ source: 'store', store_id: 'ext' });
    expect(parsed.tasks).toEqual([
      { id: '1', position: '1', orgId: 'store-1', title: 'Store Active Leaf', state: 'DOING' },
    ]);
    expect(Buffer.compare(await fs.readFile(storeTasks), beforeStoreBytes)).toBe(0);
  });
});
