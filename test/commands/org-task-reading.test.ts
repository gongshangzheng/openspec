import { afterEach, beforeEach, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

let cwd: string;
let changeDir: string;
let sourcePath: string;
const options = ['--change', 'demo'];
const evidence = '**** [PASS] Archived review\r\n  source =literal=\r\n';
const source = [
  '* Group', '** TODO Pending title', ':PROPERTIES:', ':TASK_ID: 3.2', ':DEPENDS_ON: 1.1, 7.2', ':END:',
  'Unselected description ~value~', '*** 验收标准', 'Selected criterion', '*** 验收结果',
].join('\r\n') + '\r\n' + evidence + [
  '*** Rollback notes', 'Unselected notes', '** TODO Precondition', ':PROPERTIES:', ':TASK_ID: 1.1', ':END:', '',
].join('\r\n');

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-org-task-command-'));
  changeDir = path.join(cwd, 'openspec', 'changes', 'demo');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
  sourcePath = path.join(changeDir, 'tasks.org');
  await fs.writeFile(sourcePath, source);
});
afterEach(async () => { await fs.rm(cwd, { recursive: true, force: true }); });

async function run(args: string[]) {
  const result = await runCLI(args, { cwd });
  expect(result.exitCode, result.stderr + result.stdout).toBe(0);
  return result.stdout;
}

it('shares section selection between text and JSON without writing any task artifacts', async () => {
  const show = ['task', 'show', '3.2', ...options];
  const metadata = { id: '3.2', title: 'Pending title', state: 'TODO', dependencies: ['1.1', '7.2'],
    sourcePath: await fs.realpath(sourcePath), line: 2 };
  expect(JSON.parse(await run([...show, '--json'])).task).toEqual({ ...metadata,
    description: 'Unselected description ~value~', criteria: 'Selected criterion' });
  const selected = ['--sections', 'criteria,evidence'];
  expect(JSON.parse(await run([...show, ...selected, '--json'])).task).toEqual({ ...metadata,
    criteria: 'Selected criterion', evidence });
  const rendered = await run([...show, ...selected]);
  expect(rendered).toContain('3.2 TODO Pending title');
  expect(rendered).toContain(`${metadata.sourcePath}:2`);
  expect(rendered).toContain('Dependencies: 1.1, 7.2');
  expect(rendered).toContain('Selected criterion');
  expect(rendered).toContain(evidence);
  expect(rendered).not.toMatch(/Unselected/);
  expect(await run(show)).not.toContain('Archived review');
  expect(JSON.parse(await run([...show, '--sections', 'all', '--json'])).task).toEqual({ ...metadata,
    description: 'Unselected description ~value~', criteria: 'Selected criterion', evidence,
    custom: [{ title: 'Rollback notes', content: 'Unselected notes\r\n' }],
  });
  expect(JSON.parse(await run(['task', 'list', ...options, '--json'])).tasks).toEqual([
    { id: '3.2', state: 'TODO', title: 'Pending title' }, { id: '1.1', state: 'TODO', title: 'Precondition' },
  ]);
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(source);
  await expect(fs.stat(path.join(changeDir, 'tasks.md'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('shows the same native task by position and stable Org ID, including tree and dependency references', async () => {
  const native = [
    '* DONE Prerequisite', ':PROPERTIES:', ':ID: prerequisite', ':END:',
    '* DOING Parent', ':PROPERTIES:', ':ID: parent', ':END:',
    '** Description', 'Root work',
    '** TODO Child', ':PROPERTIES:', ':ID: child', ':DEPENDS_ON: prerequisite, missing', ':END:',
    '*** Acceptance Criteria', 'Verify child', '',
  ].join('\r\n');
  await fs.writeFile(sourcePath, native);
  const listed = JSON.parse(await run(['task', 'list', ...options, '--json']));
  expect(listed.tasks).toEqual([
    { id: '1', position: '1', orgId: 'prerequisite', state: 'DONE', title: 'Prerequisite' },
    { id: '2', position: '2', orgId: 'parent', state: 'DOING', title: 'Parent' },
    { id: '2.1', position: '2.1', orgId: 'child', state: 'TODO', title: 'Child' },
  ]);
  const show = async (selector: string) => JSON.parse(await run(['task', 'show', selector, ...options, '--json'])).task;
  const child = await show('2.1');
  expect(await show('id:child')).toEqual(child);
  expect(child).toMatchObject({
    orgId: 'child', position: '2.1', line: 11, sourcePath: await fs.realpath(sourcePath),
    parent: { orgId: 'parent', position: '2' }, children: [],
    dependencies: ['1', 'id:missing'], dependencyTasks: [{ orgId: 'prerequisite', position: '1' }, { orgId: 'missing' }],
  });
  expect((await show('2')).children).toEqual([{ orgId: 'child', position: '2.1' }]);
  expect(await run(['task', 'show', 'id:child', ...options])).toContain('Org ID: child');
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
});

it.each([
  [':ID: first', ':ID: first', 'duplicate ID first'],
  [':ID: first', ':TASK_ID: 2.1', 'cannot mix ID and TASK_ID'],
  [':ID: first', ':DEPENDS_ON: first', 'heading is missing ID'],
])('reports native identity errors without rewriting tasks (%s, %s)', async (first, second, error) => {
  const native = ['* TODO First', ':PROPERTIES:', first, ':END:', '* TODO Second', ':PROPERTIES:', second, ':END:'].join('\n');
  await fs.writeFile(sourcePath, native);
  const result = await runCLI(['task', 'show', '2', ...options, '--json'], { cwd });
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout).status[0].message).toContain(`${await fs.realpath(sourcePath)}:5:`);
  expect(JSON.parse(result.stdout).status[0].message).toContain(error);
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(native);
});

it('selects the earliest native branch without changing the task file', async () => {
  const heading = (stars: string, state: string, id: string, dependsOn?: string) => [
    `${stars} ${state} ${id}`, ':PROPERTIES:', `:ID: ${id}`, ...(dependsOn ? [`:DEPENDS_ON: ${dependsOn}`] : []), ':END:',
  ];
  const next = async (lines: string[]) => {
    const content = lines.join('\n');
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
    ...heading('*', 'TODO', 'parent'), '** Acceptance Criteria', 'Verify overall outcome',
    ...heading('**', 'CANCELLED', 'child'), ...heading('*', 'TODO', 'later'),
  ])).toMatchObject({ state: 'ready', position: '1', orgId: 'parent' });
  expect(await next([
    ...heading('*', 'TODO', 'parent'), ...heading('**', 'CANCELLED', 'child'), ...heading('*', 'TODO', 'later'),
  ])).toMatchObject({ state: 'blocked', position: '1', reason: expect.stringContaining('All children are cancelled') });
});

it('starts only the task selected by next and resumes it without repeating the start prompt', async () => {
  const native = [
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
  expect(JSON.parse(await run(['task', 'next', ...options, '--json'])).next).toEqual({
    state: 'blocked', taskId: '3.2', incomplete: ['1.1'], unknown: ['7.2'],
  });
  expect(await run(['task', 'next', ...options])).toContain('incomplete dependencies: 1.1; unknown dependencies: 7.2');
  for (const value of ['bogus', 'all,criteria']) {
    const invalid = await runCLI(['task', 'show', '3.2', ...options, '--sections', value, '--json'], { cwd });
    expect(invalid.exitCode).toBe(1);
    expect(JSON.parse(invalid.stdout).status[0].message).toContain('Invalid --sections selection');
  }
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
