import { expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

it('reads the graph-demo runnable snapshot from the tspec planning root', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-next-'));
  try {
    const dir = path.join(cwd, 'tspec', 'changes', 'graph-demo');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(dir, 'tasks.org'), [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '* TODO Ready', ':PROPERTIES:', ':ID: ready', ':HANDLE: ready', ':END:',
      '* DOING Running', ':PROPERTIES:', ':ID: running', ':HANDLE: running', ':END:',
      '* TODO Blocked', ':PROPERTIES:', ':ID: blocked', ':HANDLE: blocked', ':DEPENDS_ON: id:ready', ':END:', '',
    ].join('\n'));
    const result = await runCLI(['task', 'next', '--runnable', '--change', 'graph-demo', '--json'], { cwd });
    expect(result.exitCode, result.stderr + result.stdout).toBe(0);
    const runnable = JSON.parse(result.stdout).runnable;
    expect(runnable.startable.map((task: { title: string }) => task.title)).toEqual(['Ready']);
    expect(runnable.resumable.map((task: { title: string }) => task.title)).toEqual(['Running']);
    expect(runnable.blocked.map((task: { title: string }) => task.title)).toEqual(['Blocked']);
    const text = await runCLI(['task', 'next', '--runnable', '--change', 'graph-demo'], { cwd });
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain('- TODO Ready (ready');
    expect(text.stdout).not.toContain('undefined');
    expect((await fs.readdir(dir)).sort()).toEqual(['.openspec.yaml', 'tasks.org']);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

async function withPlanningRoot(run: (cwd: string, changes: string) => Promise<void>): Promise<void> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-next-groups-'));
  try {
    await run(cwd, path.join(cwd, 'tspec', 'changes'));
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

function heading(title: string, id: string, handle?: string, dependsOn?: string, level = 1): string {
  return [
    `${"*".repeat(level)} ${title}`, ':PROPERTIES:', `:ID: ${id}`,
    ...(handle ? [`:HANDLE: ${handle}`] : []),
    ...(dependsOn ? [`:DEPENDS_ON: ${dependsOn}`] : []), ':END:', '',
  ].join('\n');
}

async function writeChange(changes: string, slug: string, number: number, tasks: string, state = 'active', dirName = slug, dependsOn?: number) {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const dir = path.join(changes, dirName);
  await fs.mkdir(dir, { recursive: true });
  const metadata = ['schema: spec-driven-org', `id: ${uuid(number)}`, `slug: ${slug}`, `state: ${state}`, 'created: 2026-01-01',
    ...(dependsOn !== undefined ? [`depends_on: [${uuid(dependsOn)}]`] : []), '',
  ].join('\n');
  await fs.writeFile(path.join(dir, '.tspec.yaml'), metadata);
  await fs.writeFile(path.join(dir, 'tasks.org'), '#+TSPEC_TASK_MODEL: workflow-v1\n' + tasks);
}

it('lists startable leaves by visible Active Change and preserves requested empty groups and order', async () => {
  await withPlanningRoot(async (cwd, changes) => {
    await writeChange(changes, 'video-export', 1,
      heading('TODO Render blocked', 'v-blocked', 'blocked', 'id:missing') + heading('DOING Render running', 'v-running', 'running'));
    await writeChange(changes, 'beta', 2, heading('TODO Render metadata', 'b-ready', 'shared'));
    await writeChange(changes, 'audio-sync', 3, [
      heading('TODO Parent', 'a-parent', 'parent'),
      heading('TODO Check audio', 'a-ready', 'shared', undefined, 2),
      heading('TODO Wait for audio', 'a-blocked', 'waiting', 'id:a-ready', 2),
      heading('DOING Running audio', 'a-running', 'running', undefined, 2),
      '#+begin_src text\n' + heading('TODO Hidden example', 'a-hidden') + '#+end_src\n',
    ].join(''));
    await writeChange(changes, 'planning', 4, heading('TODO Draft task', 'p-draft'), 'planning');
    await writeChange(changes, 'hidden', 5, heading('TODO Hidden change', 'h-hidden'), 'active', '.hidden');
    await writeChange(changes, 'previous', 6, heading('DONE Finished work', 'p-done'), 'completed', 'archive/2026-01-01-previous');
    await writeChange(changes, 'after-archive', 7, heading('TODO Unblocked by archive', 'archive-ready', 'ready'), 'active', 'after-archive', 6);
    await writeChange(changes, 'change-waiting', 8, heading('TODO Waiting for change', 'c-blocked'), 'active', 'change-waiting', 2);
    const files = async (dir: string): Promise<unknown[]> => Promise.all(
      (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name)).map(async (entry) => {
        const local = path.join(dir, entry.name);
        return [entry.name, entry.isDirectory() ? await files(local) : await fs.readFile(local, 'utf8')];
      })
    );
    const before = await files(cwd);
    const groups = [
      { change: 'after-archive', tasks: [{ task: 'ready', title: 'Unblocked by archive' }] },
      { change: 'audio-sync', tasks: [{ task: 'shared', title: 'Check audio' }] },
      { change: 'beta', tasks: [{ task: 'shared', title: 'Render metadata' }] },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await runCLI(['task', 'next', '--json'], { cwd });
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      expect(JSON.parse(result.stdout).groups).toEqual(groups);
    }
    const text = await runCLI(['task', 'next'], { cwd });
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout.match(/^CHANGE .+$/gm)).toEqual(groups.map(({ change }) => 'CHANGE ' + change));
    const filter = ['task', 'next', '--change', 'video-export,audio-sync'];
    const explicitText = await runCLI(filter, { cwd });
    expect(explicitText.exitCode, explicitText.stderr).toBe(0);
    expect(explicitText.stdout).toMatch(/^CHANGE video-export\nTASK +TITLE\nNo startable tasks\n\nCHANGE audio-sync\nTASK +TITLE\nshared +Check audio\s*$/);
    const explicitJSON = await runCLI([...filter, '--json'], { cwd });
    expect(explicitJSON.exitCode, explicitJSON.stderr).toBe(0);
    expect(JSON.parse(explicitJSON.stdout).groups).toEqual([{ change: 'video-export', tasks: [] }, groups[1]]);
    const notActive = await runCLI(['task', 'next', '--change', 'planning', '--json'], { cwd });
    expect(notActive.exitCode, notActive.stderr).toBe(0);
    expect(JSON.parse(notActive.stdout).groups).toEqual([]);
    const invisible = await runCLI(['task', 'next', '--change', 'hidden', '--json'], { cwd });
    expect(invisible.exitCode).not.toBe(0);
    expect(invisible.stdout + invisible.stderr).toContain("Change 'hidden' is unavailable");
    for (const args of [
      [...filter, '--start'], [...filter, '--runnable'],
      ['task', 'next', '--start'], ['task', 'next', '--runnable'],
      ['task', 'next', '--start', '--change', 'audio-sync', '--change', 'beta'],
      ['task', 'show', 'shared', '--change', 'audio-sync,beta'],
      ['task', 'start', 'shared', '--change', 'audio-sync,beta'],
      ['task', 'show', 'shared'],
    ]) {
      const rejected = await runCLI(args, { cwd });
      expect(rejected.exitCode, rejected.stdout).not.toBe(0);
      expect(rejected.stdout + rejected.stderr).toMatch(/--change/);
    }
    expect(await files(cwd)).toEqual(before);
  });
});

it('diagnoses unmigrated handles and lifecycle metadata without writing them', async () => {
  await withPlanningRoot(async (cwd, changes) => {
    await writeChange(changes, 'migrated', 1, heading('TODO Ready after migration', 'm-ready', 'ready'));
    const legacy = path.join(changes, 'unmigrated');
    await fs.mkdir(legacy);
    await fs.writeFile(path.join(legacy, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(legacy, 'tasks.org'), heading('TODO Needs lifecycle metadata', 'u-ready', 'ready'));
    const scanned = await runCLI(['task', 'next', '--json'], { cwd });
    expect(scanned.exitCode, scanned.stderr).toBe(0);
    expect(JSON.parse(scanned.stdout).groups).toEqual([
      { change: 'migrated', tasks: [{ task: 'ready', title: 'Ready after migration' }] },
    ]);
    const missing = await runCLI(['task', 'next', '--change', 'unmigrated', '--json'], { cwd });
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stdout + missing.stderr).toMatch(/\.tspec\.yaml.*migrate/i);
    expect(await fs.readdir(legacy)).toEqual(['.openspec.yaml', 'tasks.org']);
    await writeChange(changes, 'audio-sync', 2, heading('TODO Needs a handle', '12345678-aaaa'));
    const taskPath = path.join(changes, 'audio-sync', 'tasks.org');
    const before = await fs.readFile(taskPath, 'utf8');
    const handle = await runCLI(['task', 'next', '--change', 'audio-sync', '--json'], { cwd });
    expect(handle.exitCode).not.toBe(0);
    expect(handle.stdout + handle.stderr).toMatch(/:HANDLE:.*migrate/i);
    expect(await fs.readFile(taskPath, 'utf8')).toBe(before);
    expect((await fs.readdir(path.join(changes, 'audio-sync'))).sort()).toEqual(['.tspec.yaml', 'tasks.org']);
  });
});
