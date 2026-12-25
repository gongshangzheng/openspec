import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// These cases spawn the OpenSpec CLI for most assertions; the suite default of 10s
// is too tight on a slow volume and produces false reds. A hang still surfaces, later.
vi.setConfig({ testTimeout: 60_000 });

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import {
  ORG_TASK_GRAPH_FILENAME,
  computeOrgTaskSourceSha256,
  resolveOrgTaskGraphPaths,
} from '../../src/core/org-task-graph-store.js';
import { taskCommand } from '../../src/commands/task.js';

let cwd: string;
let changeDir: string;
let sourcePath: string;
const options = ['--change', 'demo'];
const evidence = '**** [PASS] Archived review\r\n:PROPERTIES:\r\n:ID: 14141414-1414-4414-8414-141414141414\r\n:SLUG: rec-archived\r\n:END:\r\n  source =literal=\r\n';
const header = '#+TSPEC_TASK_MODEL: leaf-v1\r\n#+TODO: TODO DOING | DONE CANCELLED\r\n';
const source = header + [
  '* TODO Group', ':PROPERTIES:', ':ID: grp', ':END:',
  '** TODO Pending title', ':PROPERTIES:', ':ID: pending', ':DEPENDS_ON: pre, missing', ':END:',
  'Unselected description ~value~', '*** Criteria', 'Selected criterion', '*** Evidences',
].join('\r\n') + '\r\n' + evidence + [
  '*** Rollback notes', 'Unselected notes', '** TODO Precondition', ':PROPERTIES:', ':ID: pre', ':END:', '',
].join('\r\n');

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-command-'));
  changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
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
  const minimalMetadata = {
    id: 'pending',
    handle: '1.1',
    shortId: 'pending',
    title: 'Pending title',
    state: 'TODO',
    dependencies: ['pre', 'missing'],
    sourcePath: await fs.realpath(sourcePath),
    line: 7,
  };
  const fullMetadata = {
    ...minimalMetadata,
    dependencyTasks: [{ id: 'pre' }, { id: 'missing' }],
    parent: { id: 'grp' },
    children: [],
    properties: { ID: 'pending', DEPENDS_ON: 'pre, missing' },
  };
  expect(JSON.parse(await run([...show, '--json'])).task).toEqual({
    ...minimalMetadata,
    description: 'Unselected description ~value~',
    criteria: 'Selected criterion',
  });
  expect(JSON.parse(await run([...show, '--full', '--json'])).task).toEqual({
    ...fullMetadata,
    description: 'Unselected description ~value~',
    criteria: 'Selected criterion',
  });
  const selected = ['--sections', 'criteria,evidence'];
  expect(JSON.parse(await run([...show, ...selected, '--json'])).task).toEqual({
    ...minimalMetadata,
    criteria: 'Selected criterion',
    evidence,
  });
  const rendered = await run([...show, ...selected]);
  expect(rendered).toContain('TODO Pending title (handle:1.1, shortId:pending)');
  expect(rendered).toContain(`${minimalMetadata.sourcePath}:7`);
  expect(rendered).toContain('Dependencies: pre, missing');
  expect(rendered).toContain('Selected criterion');
  expect(rendered).toContain(evidence);
  expect(rendered).not.toMatch(/Unselected/);
  expect(await run(show)).not.toContain('Archived review');
  expect(JSON.parse(await run([...show, '--sections', 'all', '--json'])).task).toEqual({
    ...minimalMetadata,
    description: 'Unselected description ~value~',
    criteria: 'Selected criterion',
    evidence,
    custom: [{ title: 'Rollback notes', content: 'Unselected notes\r\n' }],
  });
  const flatten = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    nodes.flatMap((node) => [
      node,
      ...flatten((node.children as Array<Record<string, unknown>> | undefined) ?? []),
    ]);
  const treeDefault = JSON.parse(
    await run(['task', 'tree', '--depth', '99', ...options, '--json'])
  );
  expect(flatten(treeDefault.nodes).map(({ handle, shortId, state, title }) => ({
    handle,
    shortId,
    state,
    title,
  }))).toEqual([
    { handle: '1', shortId: 'grp', state: 'TODO', title: 'Group' },
    { handle: '1.1', shortId: 'pending', state: 'TODO', title: 'Pending title' },
    { handle: '1.2', shortId: 'pre', state: 'TODO', title: 'Precondition' },
  ]);
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(source);
  await expect(fs.stat(path.join(changeDir, 'tasks.md'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('omits dispatch declarations by default on tree/show and exposes them on --full and runnable views', async () => {
  const dispatchSource = [
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* TODO Parent Group', ':PROPERTIES:', ':ID: group', ':END:',
    '** TODO Declared Leaf', ':PROPERTIES:', ':ID: declared',
    ':FILES: src/a.ts,src/{b,c}.ts,!src/generated/**',
    ':RESOURCES: test-db,gpu', ':DRIVER: orca', ':ROLE: executor', ':EFFORT: M',
    ':ACCEPTANCE: npx vitest run test/a.test.ts', ':OWNER: platform', ':END:',
    '*** Criteria', 'Verify declared leaf',
    '** TODO Undeclared Leaf', ':PROPERTIES:', ':ID: plain', ':END:',
    '*** Criteria', 'Verify plain leaf',
    '** TODO Partial Leaf', ':PROPERTIES:', ':ID: partial', ':DRIVER: local', ':ROLE: verifier', ':END:',
    '*** Criteria', 'Verify partial leaf',
    '',
  ].join('\n');
  await fs.writeFile(sourcePath, dispatchSource);
  const declaration = {
    files: ['src/a.ts', 'src/{b,c}.ts', '!src/generated/**'],
    resources: ['test-db', 'gpu'],
    driver: 'orca',
    taskRole: 'executor',
    effort: 'M',
  };
  const expectNoDeclaration = (task: Record<string, unknown>) => {
    expect(task).not.toHaveProperty('files');
    expect(task).not.toHaveProperty('resources');
    expect(task).not.toHaveProperty('driver');
    expect(task).not.toHaveProperty('taskRole');
    expect(task).not.toHaveProperty('effort');
  };
  const expectNoDrawerDump = (task: Record<string, unknown>) => {
    expect(task).not.toHaveProperty('properties');
    expect(task).not.toHaveProperty('ACCEPTANCE');
    expect(task).not.toHaveProperty('OWNER');
    expect(task).not.toHaveProperty('acceptance');
    expect(task).not.toHaveProperty('owner');
  };
  const expectNoFilesOrResources = (task: Record<string, unknown>) => {
    expect(task).not.toHaveProperty('files');
    expect(task).not.toHaveProperty('resources');
    expect(task).not.toHaveProperty('effort');
  };

  const flattenNodes = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    nodes.flatMap((node) => [
      node,
      ...flattenNodes((node.children as Array<Record<string, unknown>> | undefined) ?? []),
    ]);

  // Default task tree returns minimal decision fields only.
  const minimalTree = JSON.parse(
    await run(['task', 'tree', '--depth', '99', ...options, '--json'])
  );
  const minimalListed = flattenNodes(minimalTree.nodes);
  expect(minimalListed.map(({ handle, shortId, state, title }) => ({ handle, shortId, state, title }))).toEqual([
    { handle: '1', shortId: 'group', state: 'TODO', title: 'Parent Group' },
    { handle: '1.1', shortId: 'declared', state: 'TODO', title: 'Declared Leaf' },
    { handle: '1.2', shortId: 'plain', state: 'TODO', title: 'Undeclared Leaf' },
    { handle: '1.3', shortId: 'partial', state: 'TODO', title: 'Partial Leaf' },
  ]);
  for (const item of minimalListed) {
    expectNoDeclaration(item);
    expectNoDrawerDump(item);
  }

  // `task tree --full` expands dispatch declarations, hierarchy refs, and full property drawer.
  const fullTree = JSON.parse(
    await run(['task', 'tree', '--depth', '99', '--full', ...options, '--json'])
  );
  const fullListed = flattenNodes(fullTree.nodes);
  const fullDeclaredList = fullListed.find((task) => task.shortId === 'declared');
  expect(fullDeclaredList).toMatchObject({
    ...declaration,
    parent: { id: 'group' },
    children: [],
    dependencyTasks: [],
    properties: {
      ID: 'declared',
      FILES: 'src/a.ts,src/{b,c}.ts,!src/generated/**',
      RESOURCES: 'test-db,gpu',
      DRIVER: 'orca',
      ROLE: 'executor',
      EFFORT: 'M',
      ACCEPTANCE: 'npx vitest run test/a.test.ts',
      OWNER: 'platform',
    },
  });
  expectNoDeclaration(fullListed.find((task) => task.shortId === 'plain'));
  expectNoDeclaration(fullListed.find((task) => task.shortId === 'group'));
  expect(
    (fullListed.find((task) => task.shortId === 'group')!.children as Array<{ shortId: string }>).map(
      (child) => child.shortId
    )
  ).toEqual(['declared', 'plain', 'partial']);
  expect(fullListed.find((task) => task.shortId === 'partial')).toMatchObject({
    driver: 'local',
    taskRole: 'verifier',
  });
  expectNoFilesOrResources(fullListed.find((task) => task.shortId === 'partial'));

  // Default task show omits dispatch declarations, hierarchy refs, and property drawer.
  const minimalShown = JSON.parse(await run(['task', 'show', '1.1', ...options, '--json'])).task;
  expectNoDeclaration(minimalShown);
  expectNoDrawerDump(minimalShown);
  expect(minimalShown).not.toHaveProperty('parent');
  expect(minimalShown).not.toHaveProperty('children');
  expect(minimalShown).not.toHaveProperty('dependencyTasks');

  // `task show --full` expands dispatch declarations, hierarchy refs, and full property drawer.
  const fullShown = JSON.parse(await run(['task', 'show', '1.1', '--full', ...options, '--json'])).task;
  expect(fullShown).toMatchObject({
    ...declaration,
    parent: { id: 'group' },
    children: [],
    dependencyTasks: [],
    properties: {
      ID: 'declared',
      FILES: 'src/a.ts,src/{b,c}.ts,!src/generated/**',
      RESOURCES: 'test-db,gpu',
      DRIVER: 'orca',
      ROLE: 'executor',
      EFFORT: 'M',
      ACCEPTANCE: 'npx vitest run test/a.test.ts',
      OWNER: 'platform',
    },
  });
  expectNoDeclaration(JSON.parse(await run(['task', 'show', '1.2', '--full', ...options, '--json'])).task);

  // `task next --runnable` keeps dispatch declarations while omitting unrelated internal drawer keys.
  const runnablePayload = JSON.parse(
    await run(['task', 'next', '--runnable', ...options, '--json'])
  );
  // Node-level `:ROLE:` never becomes the top-level execution role contract.
  expect(runnablePayload).not.toHaveProperty('roleContract');
  expect(runnablePayload).not.toHaveProperty('role');
  expect(runnablePayload).not.toHaveProperty('waves');
  const runnable = runnablePayload.runnable;
  expect(runnable.state).toBe('runnable');
  const declaredRunnable = runnable.startable.find((task: { id: string }) => task.id === 'declared');
  expect(declaredRunnable).toMatchObject(declaration);
  expectNoDrawerDump(declaredRunnable);
  expectNoDeclaration(runnable.startable.find((task: { id: string }) => task.id === 'plain'));
  const partialRunnable = runnable.startable.find((task: { id: string }) => task.id === 'partial');
  expect(partialRunnable).toMatchObject({ driver: 'local', taskRole: 'verifier' });
  expectNoFilesOrResources(partialRunnable);

  const rejectedGraph = await runCLI(['task', 'graph', ...options, '--json'], { cwd });
  expect(rejectedGraph.exitCode).not.toBe(0);
  expect((await fs.readFile(sourcePath, 'utf8'))).toBe(dispatchSource);
});

it('groups runnable leaves into mutex waves and carries role/effort hints on wave items', async () => {
  const waveSource = [
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* TODO Wave A', ':PROPERTIES:', ':ID: wave-a', ':FILES: src/a.ts', ':ROLE: executor', ':EFFORT: M', ':END:',
    '*** Criteria', 'Wave A done',
    '* TODO Wave B', ':PROPERTIES:', ':ID: wave-b', ':FILES: src/b.ts', ':END:',
    '*** Criteria', 'Wave B done',
    '* TODO Wave C', ':PROPERTIES:', ':ID: wave-c', ':FILES: src/a.ts', ':ROLE: planner', ':END:',
    '*** Criteria', 'Wave C done',
    '* TODO Unscoped', ':PROPERTIES:', ':ID: wave-d', ':END:',
    '*** Criteria', 'Unscoped done',
    '',
  ].join('\n');
  await fs.writeFile(sourcePath, waveSource);

  const readWaves = async () => {
    const previousCwd = process.cwd();
    process.chdir(cwd);
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.join(' '));
    });
    try {
      await taskCommand('next', { change: 'demo', runnable: true, waves: true, json: true });
    } finally {
      spy.mockRestore();
      process.chdir(previousCwd);
    }
    return JSON.parse(lines.join('\n'));
  };

  const payload = await readWaves();
  const waves = payload.waves as Array<{
    index: number;
    tasks: Array<Record<string, unknown> & { id: string }>;
  }>;
  expect(waves.map((wave) => wave.index)).toEqual([1, 2, 3]);
  expect(waves.map((wave) => wave.tasks.map((task) => task.id))).toEqual([
    ['wave-a', 'wave-b'],
    ['wave-c'],
    ['wave-d'],
  ]);
  const byId = new Map(waves.flatMap((wave) => wave.tasks).map((task) => [task.id, task]));
  expect(byId.get('wave-a')).toMatchObject({
    id: 'wave-a',
    taskRole: 'executor',
    effort: 'M',
    files: ['src/a.ts'],
  });
  expect(byId.get('wave-b')).not.toHaveProperty('taskRole');
  expect(byId.get('wave-b')).not.toHaveProperty('effort');
  expect(byId.get('wave-c')).toMatchObject({ taskRole: 'planner' });
  expect(byId.get('wave-c')).not.toHaveProperty('effort');
  expect(byId.get('wave-d')).not.toHaveProperty('taskRole');
  expect(byId.get('wave-d')).not.toHaveProperty('effort');
  // The runnable view and the wave view share the same hint pass-through.
  expect(
    (payload.runnable.startable as Array<{ id: string }>).find(
      (task) => task.id === 'wave-a'
    )
  ).toMatchObject({ taskRole: 'executor', effort: 'M' });
  expect(payload).not.toHaveProperty('roleContract');
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(waveSource);

  // `--waves` never stands alone: it must not read or rewrite the task state.
  const previousCwd = process.cwd();
  process.chdir(cwd);
  try {
    await expect(
      taskCommand('next', { change: 'demo', waves: true, json: true })
    ).rejects.toThrow(/--waves requires --runnable/);
  } finally {
    process.chdir(previousCwd);
  }
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(waveSource);
});

it('shows the same native task by position and stable Org ID, including full tree and dependency references', async () => {
  const native = [
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* DONE Prerequisite', ':PROPERTIES:', ':ID: prerequisite', ':END:',
    '* TODO Parent', ':PROPERTIES:', ':ID: parent', ':END:',
    'Root work',
    '** TODO Child', ':PROPERTIES:', ':ID: child', ':DEPENDS_ON: prerequisite, missing', ':END:',
    '*** Criteria', 'Verify child', '',
  ].join('\r\n');
  await fs.writeFile(sourcePath, native);
  const listed = JSON.parse(await run(['task', 'tree', '--depth', '99', ...options, '--json']));
  const flattenListed = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    nodes.flatMap((node) => [
      node,
      ...flattenListed((node.children as Array<Record<string, unknown>> | undefined) ?? []),
    ]);
  expect(
    flattenListed(listed.nodes).map(({ handle, shortId, state, title }) => ({
      handle,
      shortId,
      state,
      title,
    }))
  ).toEqual([
    { handle: '1', shortId: 'prerequi', state: 'DONE', title: 'Prerequisite' },
    { handle: '2', shortId: 'parent', state: 'TODO', title: 'Parent' },
    { handle: '2.1', shortId: 'child', state: 'TODO', title: 'Child' },
  ]);
  const show = async (selector: string, extra: string[] = []) =>
    JSON.parse(await run(['task', 'show', selector, ...extra, ...options, '--json'])).task;
  const childMinimal = await show('2.1');
  expect(await show('id:child')).toEqual(childMinimal);
  expect(childMinimal).toMatchObject({
    id: 'child',
    handle: '2.1',
    shortId: 'child',
    line: 12,
    sourcePath: await fs.realpath(sourcePath),
    dependencies: ['prerequi', 'missing'],
  });
  expect(childMinimal).not.toHaveProperty('orgId');
  expect(childMinimal).not.toHaveProperty('position');
  expect(childMinimal).not.toHaveProperty('parent');
  expect(childMinimal).not.toHaveProperty('children');
  expect(childMinimal).not.toHaveProperty('dependencyTasks');
  expect(childMinimal).not.toHaveProperty('properties');

  const childFull = await show('2.1', ['--full']);
  expect(await show('id:child', ['--full'])).toEqual(childFull);
  expect(childFull).toMatchObject({
    id: 'child',
    line: 12,
    sourcePath: await fs.realpath(sourcePath),
    parent: { id: 'parent' },
    children: [],
    dependencies: ['prerequisite', 'missing'],
    dependencyTasks: [{ id: 'prerequisite' }, { id: 'missing' }],
    properties: { ID: 'child', DEPENDS_ON: 'prerequisite, missing' },
  });
  expect((await show('2', ['--full'])).children).toEqual([{ id: 'child' }]);
  expect(await run(['task', 'show', 'id:child', ...options])).toContain('TODO Child (handle:2.1, shortId:child)');
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
});

it('supports batch reading via task show <id...> in input order and fails atomically when any selector is missing', async () => {
  const batchSource = [
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* TODO Parent', ':PROPERTIES:', ':ID: p-1', ':END:',
    '** TODO Alpha', ':PROPERTIES:', ':ID: alpha', ':FILES: src/alpha.ts', ':ACCEPTANCE: vitest alpha', ':OWNER: team-a', ':END:',
    'Alpha body',
    '*** Criteria', 'Alpha passes',
    '** DOING Beta', ':PROPERTIES:', ':ID: beta', ':DEPENDS_ON: alpha', ':DRIVER: orca', ':ROLE: executor', ':EFFORT: S', ':OWNER: team-b', ':END:',
    'Beta body',
    '*** Criteria', 'Beta passes',
    '',
  ].join('\r\n');
  await fs.writeFile(sourcePath, batchSource);
  const canonicalSourcePath = await fs.realpath(sourcePath);

  // Batch show in reverse order (minimal default payload).
  const batchDefault = JSON.parse(
    await run(['task', 'show', 'id:beta', 'id:alpha', ...options, '--json'])
  );
  expect(batchDefault).not.toHaveProperty('task');
  expect(batchDefault.tasks).toEqual([
    {
      id: 'beta',
      handle: '1.2',
      shortId: 'beta',
      state: 'DOING',
      title: 'Beta',
      dependencies: ['alpha'],
      sourcePath: canonicalSourcePath,
      line: 17,
      description: 'Beta body',
      criteria: 'Beta passes',
    },
    {
      id: 'alpha',
      handle: '1.1',
      shortId: 'alpha',
      state: 'TODO',
      title: 'Alpha',
      dependencies: [],
      sourcePath: canonicalSourcePath,
      line: 7,
      description: 'Alpha body',
      criteria: 'Alpha passes',
    },
  ]);
  for (const item of batchDefault.tasks) {
    expect(item).not.toHaveProperty('orgId');
    expect(item).not.toHaveProperty('position');
    expect(item).not.toHaveProperty('properties');
    expect(item).not.toHaveProperty('files');
    expect(item).not.toHaveProperty('driver');
    expect(item).not.toHaveProperty('taskRole');
    expect(item).not.toHaveProperty('effort');
    expect(item).not.toHaveProperty('parent');
    expect(item).not.toHaveProperty('children');
    expect(item).not.toHaveProperty('dependencyTasks');
  }

  // Batch show with --full expands properties, dispatch declarations, and hierarchy refs.
  const batchFull = JSON.parse(
    await run(['task', 'show', 'id:beta', '1.1', '--full', ...options, '--json'])
  );
  expect(batchFull.tasks).toHaveLength(2);
  expect(batchFull.tasks[0]).toMatchObject({
    id: 'beta',
    driver: 'orca',
    taskRole: 'executor',
    effort: 'S',
    parent: { id: 'p-1' },
    children: [],
    dependencyTasks: [{ id: 'alpha' }],
    properties: {
      ID: 'beta',
      DEPENDS_ON: 'alpha',
      DRIVER: 'orca',
      ROLE: 'executor',
      EFFORT: 'S',
      OWNER: 'team-b',
    },
  });
  expect(batchFull.tasks[1]).toMatchObject({
    id: 'alpha',
    files: ['src/alpha.ts'],
    parent: { id: 'p-1' },
    properties: {
      ID: 'alpha',
      FILES: 'src/alpha.ts',
      ACCEPTANCE: 'vitest alpha',
      OWNER: 'team-a',
    },
  });

  // Text mode batch output includes both tasks in order.
  const batchText = await run(['task', 'show', 'id:beta', 'id:alpha', ...options]);
  expect(batchText.indexOf('DOING Beta (handle:1.2, shortId:beta)')).toBeGreaterThanOrEqual(0);
  expect(batchText.indexOf('TODO Alpha (handle:1.1, shortId:alpha)')).toBeGreaterThan(
    batchText.indexOf('DOING Beta (handle:1.2, shortId:beta)')
  );

  // Any invalid selector fails the entire batch without partial task output.
  const invalidBatchJson = await runCLI(
    ['task', 'show', 'id:alpha', 'id:does-not-exist', ...options, '--json'],
    { cwd }
  );
  expect(invalidBatchJson.exitCode).toBe(1);
  const parsedErr = JSON.parse(invalidBatchJson.stdout);
  expect(parsedErr).not.toHaveProperty('tasks');
  expect(parsedErr).not.toHaveProperty('task');
  expect(parsedErr.status[0].message).toContain('id:does-not-exist');

  const invalidBatchText = await runCLI(
    ['task', 'show', 'id:alpha', 'id:does-not-exist', ...options],
    { cwd }
  );
  expect(invalidBatchText.exitCode).toBe(1);
  expect(invalidBatchText.stdout).toBe('');
  expect(invalidBatchText.stderr).toContain('id:does-not-exist');

  // Removed task current is rejected; task next default is short and --full expands refs.
  const rejectedCurrent = await runCLI(['task', 'current', ...options, '--json'], { cwd });
  expect(rejectedCurrent.exitCode).toBe(1);

  const nextDefault = JSON.parse(await run(['task', 'next', ...options, '--json']));
  expect(nextDefault.next).toEqual({
    state: 'ready',
    id: 'alpha',
    handle: '1.1',
    shortId: 'alpha',
    taskState: 'TODO',
  });
  const nextFull = JSON.parse(await run(['task', 'next', '--full', ...options, '--json']));
  expect(nextFull.next).toMatchObject({
    state: 'ready',
    id: 'alpha',
    taskState: 'TODO',
    title: 'Alpha',
    files: ['src/alpha.ts'],
    parent: { id: 'p-1' },
    properties: { ID: 'alpha', ACCEPTANCE: 'vitest alpha', OWNER: 'team-a' },
  });

  expect(await fs.readFile(sourcePath, 'utf8')).toBe(batchSource);
});

it.each([
  [':ID: first', ':ID: first', 'duplicate ID first'],
  [':ID: first', ':TASK_ID: 2.1', 'legacy TASK_ID property is not supported in leaf-v1'],
  [':ID: first', ':DEPENDS_ON: first', 'heading is missing ID'],
])('reports native identity errors without rewriting tasks (%s, %s)', async (first, second, error) => {
  const native = [
    '#+TSPEC_TASK_MODEL: leaf-v1',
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
    const content = ['#+TSPEC_TASK_MODEL: leaf-v1', '#+TODO: TODO DOING | DONE CANCELLED', ...lines].join('\n');
    await fs.writeFile(sourcePath, content);
    const result = JSON.parse(await run(['task', 'next', ...options, '--json'])).next;
    expect(await fs.readFile(sourcePath, 'utf8')).toBe(content);
    return result;
  };
  expect(await next([
    ...heading('*', 'CANCELLED', 'skipped'), ...heading('*', 'TODO', 'parent'),
    ...heading('**', 'DOING', 'child'), ...heading('*', 'TODO', 'later'),
  ])).toMatchObject({ state: 'ready', id: 'child', taskState: 'DOING' });
  expect(await next([
    ...heading('*', 'CANCELLED', 'skipped'), ...heading('*', 'TODO', 'parent', 'skipped'),
    ...heading('**', 'TODO', 'child'), ...heading('*', 'TODO', 'later'),
  ])).toMatchObject({ state: 'blocked', id: 'child', incomplete: ['1 (id:skipped, CANCELLED)'] });
  expect(await next([
    ...heading('*', 'TODO', 'parent'),
    ...heading('**', 'CANCELLED', 'child'), ...heading('*', 'TODO', 'later'),
  ])).toMatchObject({ state: 'ready', id: 'later' });
});

it('starts only the task selected by next and resumes it without repeating the start prompt', async () => {
  const native = [
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '* TODO Parent', ':PROPERTIES:', ':ID: parent', ':END:',
    '** TODO Child', ':PROPERTIES:', ':ID: child', ':END:',
    '* TODO Later', ':PROPERTIES:', ':ID: later', ':END:', '',
  ].join('\n');
  await fs.writeFile(sourcePath, native);
  const args = ['task', 'next', ...options, '--json'];
  const read = JSON.parse(await run(args)).next;
  expect(read).toMatchObject({ state: 'ready', id: 'child', taskState: 'TODO' });
  const first = JSON.parse(await run([...args, '--start']));
  expect(first).toMatchObject({ applied: true, details: { next: { orgId: 'child', taskState: 'DOING' }, guidance: { code: 'review_task_granularity' } } });
  const changed = native.replace('** TODO Child', '** DOING Child');
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(changed);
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
    state: 'blocked', id: 'pending', incomplete: ['1.2 (id:pre)'], unknown: ['id:missing'],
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
  const expectedPrefix = `${await fs.realpath(sourcePath)}:1: missing #+TSPEC_TASK_MODEL: leaf-v1 declaration`;
  for (const subcommand of [['tree'], ['show', '1'], ['next'], ['ready']]) {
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
  const missing = await runCLI(['task', 'tree', ...options], { cwd });
  expect(missing.exitCode).toBe(1);
  expect(missing.stderr + missing.stdout).toContain('Missing Org tasks file:');
  await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven\n');
  const unsupported = await runCLI(['task', 'tree', ...options], { cwd });
  expect(unsupported.exitCode).toBe(1);
  expect(unsupported.stderr + unsupported.stdout).toContain('does not use the Org workflow');
  expect(await fs.readFile(markdown, 'utf8')).toBe('- [ ] Decoy\n');
});

describe('org-task-reading (leaf-v1 direct body description)', () => {
  let rootDir: string;
  let tasksFile: string;
  const leafModelHeader = [
    '#+TITLE: Leaf Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-read-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'leaf-read');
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
      '*** Criteria',
      '- Verify direct body output',
      '*** Evidences',
      '**** [PASS] Recorded proof',
      ':PROPERTIES:',
      ':ID: 8a125fae-2a01-599e-8082-5dba845a0b04',
      ':SLUG: rec-01',
      ':END:',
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
      ['验收标准', "use the direct 'Criteria' container instead"],
      ['验收结果', "use the direct 'Evidences' container instead"],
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
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
  ].join('\n');

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-leaf-next-'));
    const dir = path.join(rootDir, 'tspec', 'changes', 'leaf-next');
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
      '*** Criteria',
      'Pass check',
      '*** Evidences',
      '**** [PASS] Verified',
      ':PROPERTIES:',
      ':ID: c29be46c-edfb-5ee1-a4c2-7d57911f4e27',
      ':SLUG: rec-02',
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
      '*** Criteria',
      'Final verification',
      '',
    ].join('\n');
    expect(await runNext(acceptanceReady)).toEqual({
      state: 'ready',
      id: 'accept-l',
      handle: '1.2',
      shortId: 'accept-l',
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
      '** Criteria',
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
      id: 'child-fi',
      handle: '2.1',
      shortId: 'child-fi',
      incomplete: ['1 (id:unverifi)'],
      unknown: ['id:missing-dep'],
      reason: 'inherited from ancestor 2 (id:ancestor)',
    });

    const textOut = await runNext(blockedDoc, false);
    expect(textOut).toContain('Task 2.1 child-fi is blocked');
    expect(textOut).toContain('1 (id:unverifi)');
    expect(textOut).toContain('id:missing-dep');
    expect(textOut).toContain('inherited from ancestor 2 (id:ancestor)');
  });

  it('lets downstream dependents proceed past an all-cancelled parent and selects leaves instead of the parent', async () => {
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
      id: 'down-lea',
      handle: '2',
      shortId: 'down-lea',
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
      id: 'indep-le',
      handle: '2',
      shortId: 'indep-le',
      taskState: 'TODO',
    });
  });

  it('reports an aborted earliest leaf instead of skipping ahead or claiming all done', async () => {
    const abortedFirst = [
      '#+TITLE: Leaf Tasks',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '',
      '* ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed-leaf',
      ':END:',
      '** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Upstream API removed',
      '* TODO Later Independent Leaf',
      ':PROPERTIES:',
      ':ID: later-leaf',
      ':END:',
      '',
    ].join('\n');
    expect(await runNext(abortedFirst)).toEqual({
      state: 'blocked',
      id: 'failed-l',
      handle: '1',
      shortId: 'failed-l',
      incomplete: [],
      unknown: [],
      reason: 'task is ABORTED; reopen, cancel, or adjust dependencies',
    });

    const textOut = await runNext(abortedFirst, false);
    expect(textOut).toContain('Task 1 failed-l is blocked');
    expect(textOut).toContain('ABORTED');

    const dependentAfterAborted = [
      '#+TITLE: Leaf Tasks',
      '#+STARTUP: num',
      '#+TSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Downstream Dependent',
      ':PROPERTIES:',
      ':ID: downstream',
      ':DEPENDS_ON: failed-leaf',
      ':END:',
      '* ABORTED Failed Leaf',
      ':PROPERTIES:',
      ':ID: failed-leaf',
      ':END:',
      '** Cancellation',
      'Recorded at: 2026-12-03T01:00:00.000Z',
      'Upstream API removed',
      '',
    ].join('\n');
    expect(await runNext(dependentAfterAborted)).toEqual({
      state: 'blocked',
      id: 'downstre',
      handle: '1',
      shortId: 'downstre',
      incomplete: ['2 (id:failed-l, ABORTED)'],
      unknown: [],
      reason: 'aborted dependency; reopen, cancel, or adjust dependencies',
    });
  });
});

describe('org-task-reading (OS cache read recovery & zero in-repo graph files)', () => {
  it('rebuilds missing, corrupt, wrong-version, and mismatched-path cache entries across list/show/next/ready without writing into changeDir', async () => {
    const cacheRoot = path.join(cwd, 'cache-root');
    const env = { OPENSPEC_CACHE_DIR: cacheRoot };
    const inRepoGraphPath = path.join(changeDir, ORG_TASK_GRAPH_FILENAME);
    const passSha = computeCriteriaSha256('Pass check');
    const doc = [
      '#+TSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* DONE Completed Task',
      ':PROPERTIES:',
      ':ID: task-a',
      ':END:',
      '** Criteria',
      'Pass check',
      '** Evidences',
      '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
      ':PROPERTIES:',
      ':ID: 5d23bcfd-0444-5664-875d-cb9d3fe39346',
      ':SLUG: rec-03',
      ':RESULT: pass',
      `:CRITERIA_SHA256: ${passSha}`,
      ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
      ':END:',
      'Verified pass.',
      '* TODO Pending Task',
      ':PROPERTIES:',
      ':ID: task-b',
      ':DEPENDS_ON: task-a',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, doc, 'utf-8');
    const sha = computeOrgTaskSourceSha256(Buffer.from(doc, 'utf-8'));
    const graphPath = resolveOrgTaskGraphPaths(changeDir, sourcePath, { env, sourceSha256: sha }).graphPath;

    // 1. Missing cache recovered by task tree.
    await fs.rm(graphPath, { force: true });
    expect((await runCLI(['task', 'tree', ...options, '--json'], { cwd, env })).exitCode).toBe(0);
    const afterList = JSON.parse(await fs.readFile(graphPath, 'utf-8'));
    expect(afterList.sourcePath).toBe('tasks.org');
    expect(afterList.formatVersion).toBe(1);
    await expect(fs.stat(inRepoGraphPath)).rejects.toMatchObject({ code: 'ENOENT' });

    // 2. Corrupt JSON recovered by task show.
    await fs.writeFile(graphPath, '{corrupt json', 'utf-8');
    expect((await runCLI(['task', 'show', 'id:task-b', ...options, '--json'], { cwd, env })).exitCode).toBe(0);
    expect(JSON.parse(await fs.readFile(graphPath, 'utf-8'))).toEqual(afterList);

    // 3. Unsupported formatVersion recovered by task next.
    await fs.writeFile(graphPath, JSON.stringify({ ...afterList, formatVersion: 99 }), 'utf-8');
    const nextRes = await runCLI(['task', 'next', ...options, '--json'], { cwd, env });
    expect(nextRes.exitCode).toBe(0);
    expect(JSON.parse(nextRes.stdout).next).toMatchObject({ state: 'ready', id: 'task-b' });
    expect(JSON.parse(await fs.readFile(graphPath, 'utf-8'))).toEqual(afterList);

    // 4. Mismatched sourcePath recovered by task ready.
    await fs.writeFile(
      graphPath,
      JSON.stringify({ ...afterList, sourcePath: 'nested/other.org' }),
      'utf-8'
    );
    const readyRes = await runCLI(['task', 'ready', ...options, '--json'], { cwd, env });
    expect(readyRes.exitCode).toBe(1);
    expect(JSON.parse(readyRes.stdout).verifiedDoneCount).toBe(1);
    expect(JSON.parse(await fs.readFile(graphPath, 'utf-8'))).toEqual(afterList);
    await expect(fs.stat(inRepoGraphPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('never hits cache after a same-position and same-byte-length hand edit in tasks.org', async () => {
    const cacheRoot = path.join(cwd, 'cache-root');
    const env = { OPENSPEC_CACHE_DIR: cacheRoot };
    const doneSha = computeCriteriaSha256('Done');
    const makeDoc = (depId: 't-done' | 't-open') =>
      [
        '#+TSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* DONE Pre Done',
        ':PROPERTIES:',
        ':ID: t-done',
        ':END:',
        '** Criteria',
        'Done',
        '** Evidences',
        '*** [PASS] 2026-12-03T00:00:00.000Z Verified',
        ':PROPERTIES:',
        ':ID: 87ff66fe-cb53-547b-8520-d012e09deb8f',
        ':SLUG: rec-04',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${doneSha}`,
        ':RECORDED_AT: 2026-12-03T00:00:00.000Z',
        ':END:',
        'Done verified.',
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
    const firstSha = computeOrgTaskSourceSha256(Buffer.from(readyDoc, 'utf-8'));
    const firstGraphPath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
      env,
      sourceSha256: firstSha,
    }).graphPath;
    const firstNext = await runCLI(['task', 'next', ...options, '--json'], { cwd, env });
    expect(firstNext.exitCode).toBe(0);
    expect(JSON.parse(firstNext.stdout).next).toMatchObject({ state: 'ready', id: 't-open' });
    const firstGraph = JSON.parse(await fs.readFile(firstGraphPath, 'utf-8'));

    // Hand-edit tasks.org keeping task count, positions, and exact byte size identical.
    await fs.writeFile(sourcePath, blockedDoc, 'utf-8');
    const secondSha = computeOrgTaskSourceSha256(Buffer.from(blockedDoc, 'utf-8'));
    const secondGraphPath = resolveOrgTaskGraphPaths(changeDir, sourcePath, {
      env,
      sourceSha256: secondSha,
    }).graphPath;
    const targetShow = await runCLI(['task', 'show', 'id:t-main', ...options, '--json'], { cwd, env });
    expect(targetShow.exitCode).toBe(0);
    expect(JSON.parse(targetShow.stdout).task.dependencies).toEqual(['t-open']);
    const secondGraph = JSON.parse(await fs.readFile(secondGraphPath, 'utf-8'));
    expect(secondGraph.sourceSha256).not.toBe(firstGraph.sourceSha256);
    expect(
      secondGraph.nodes.find((node: { taskId: string }) => node.taskId === 't-main')?.entry.ready
    ).toBe(false);
    await expect(fs.stat(path.join(changeDir, ORG_TASK_GRAPH_FILENAME))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'returns current snapshot results cleanly when changeDir and cacheDir are read-only without persistence warnings',
    async () => {
      const cacheRoot = path.join(cwd, 'ro-cache');
      const env = { OPENSPEC_CACHE_DIR: cacheRoot };
      await fs.mkdir(cacheRoot, { recursive: true });
      const v1 = [
        '#+TSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '* TODO Step A',
        ':PROPERTIES:',
        ':ID: a1',
        ':END:',
        '',
      ].join('\n');
      await fs.writeFile(sourcePath, v1, 'utf-8');
      expect((await runCLI(['task', 'tree', ...options, '--json'], { cwd, env })).exitCode).toBe(0);

      const v2 = [
        '#+TSPEC_TASK_MODEL: leaf-v1',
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

      await fs.chmod(changeDir, 0o555);
      await fs.chmod(cacheRoot, 0o555);
      try {
        const listJson = await runCLI(['task', 'tree', ...options, '--json'], { cwd, env });
        expect(listJson.exitCode).toBe(0);
        const parsedList = JSON.parse(listJson.stdout);
        expect(parsedList.nodes).toHaveLength(2);
        expect(parsedList.warnings).toBeUndefined();

        const nextText = await runCLI(['task', 'next', ...options], { cwd, env });
        expect(nextText.exitCode).toBe(0);
        expect(nextText.stdout).toContain('Next task: 1 a1.');
        expect(nextText.stderr).not.toContain('task-graph.json was not persisted');

        const showJson = await runCLI(['task', 'show', 'id:b1', ...options, '--json'], { cwd, env });
        expect(showJson.exitCode).toBe(0);
        expect(JSON.parse(showJson.stdout).warnings).toBeUndefined();

        const readyJson = await runCLI(['task', 'ready', ...options, '--json'], { cwd, env });
        expect(readyJson.exitCode).toBe(1);
        const parsedReady = JSON.parse(readyJson.stdout);
        expect(parsedReady.total).toBe(2);
        expect(parsedReady.warnings).toBeUndefined();
      } finally {
        await fs.chmod(cacheRoot, 0o755);
        await fs.chmod(changeDir, 0o755);
      }
    }
  );

  it('keeps check-id, --preview, change list, status, and archive preflight non-writing for task-graph.json', async () => {
    const graphPath = path.join(changeDir, 'task-graph.json');
    await fs.writeFile(path.join(changeDir, 'proposal.org'), '* Why\nPreflight test.\n');
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n');
    await fs.writeFile(
      sourcePath,
      [
        '#+TSPEC_TASK_MODEL: leaf-v1',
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
    expect((await runCLI(['change', 'list', '--json'], { cwd })).exitCode).toBe(0);
    expect((await runCLI(['status', ...options, '--json'], { cwd })).exitCode).toBe(0);
    expect((await runCLI(['archive', 'demo', '--yes', '--json'], { cwd })).exitCode).toBe(1);

    await expect(fs.stat(graphPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(changeDir, '.tasks.org.lock'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

describe('removed tspec task current and task list commands', () => {
  it('rejects task list, current, and graph without writing tasks.org', async () => {
    const beforeBytes = await fs.readFile(sourcePath);
    for (const action of ['list', 'current', 'graph']) {
      const result = await runCLI(['task', action, ...options, '--json'], { cwd });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain('unknown command');
    }
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeBytes)).toBe(0);
  });
});

it('reads VERIFY leaves, keeps them out of the startable and resumable sets, and rejects unknown #+TODO keywords with source lines', async () => {
  const verifySource = [
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '* TODO Group', ':PROPERTIES:', ':ID: grp', ':END:',
    '** VERIFY Pending acceptance', ':PROPERTIES:', ':ID: pending', ':END:',
    '*** Criteria', 'Pending criterion',
    '* TODO Later', ':PROPERTIES:', ':ID: later', ':END:',
    '*** Criteria', 'Later criterion',
    '',
  ].join('\n');
  await fs.writeFile(sourcePath, verifySource, 'utf-8');

  const verifyTree = JSON.parse(await run(['task', 'tree', '--depth', '99', ...options, '--json']));
  const verifyFlatten = (nodes: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    nodes.flatMap((node) => [
      node,
      ...verifyFlatten((node.children as Array<Record<string, unknown>> | undefined) ?? []),
    ]);
  expect(
    verifyFlatten(verifyTree.nodes).map(({ handle, shortId, state, title }) => ({
      handle,
      shortId,
      state,
      title,
    }))
  ).toEqual([
    { handle: '1', shortId: 'grp', state: 'TODO', title: 'Group' },
    { handle: '1.1', shortId: 'pending', state: 'VERIFY', title: 'Pending acceptance' },
    { handle: '2', shortId: 'later', state: 'TODO', title: 'Later' },
  ]);
  expect(JSON.parse(await run(['task', 'show', '1.1', ...options, '--json'])).task).toMatchObject({
    id: 'pending',
    state: 'VERIFY',
  });

  const runnable = JSON.parse(await run(['task', 'next', '--runnable', ...options, '--json'])).runnable;
  expect(runnable.startable.map((task: { id: string }) => task.id)).toEqual(['later']);
  expect(runnable.resumable).toEqual([]);
  expect(runnable.blocked.map((task: { id: string }) => task.id)).toEqual(['pending']);
  expect(runnable.blocked[0].reason).toContain('task is VERIFY; awaiting independent acceptance');
  expect(await fs.readFile(sourcePath, 'utf-8')).toBe(verifySource);

  const badDirective = verifySource.replace(
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '#+TODO: TODO DOING | DONE MYSTERY'
  );
  await fs.writeFile(sourcePath, badDirective, 'utf-8');
  const rejected = await runCLI(['task', 'tree', ...options], { cwd });
  expect(rejected.exitCode).toBe(1);
  const output = rejected.stderr + rejected.stdout;
  expect(output).toContain(
    `${await fs.realpath(sourcePath)}:2: unsupported #+TODO keyword 'MYSTERY'; expected keywords from 'TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED'`
  );
  expect(await fs.readFile(sourcePath, 'utf-8')).toBe(badDirective);
});

it('closes runnable next text with the claim scope hint and rejects removed list, current, and graph', async () => {
  const hint = 'Next: Claim only a task matching your current role and scope.';
  const output = await run(['task', 'next', '--runnable', '--waves', ...options]);
  expect(output.trim().split('\n').at(-1)).toBe(hint);
  for (const action of ['list', 'current', 'graph']) {
    const result = await runCLI(['task', action, ...options], { cwd });
    expect(result.exitCode).toBe(1);
  }
});
