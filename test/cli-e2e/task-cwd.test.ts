import { expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

it('selects task roots using -C and --cwd without touching the calling root', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-task-cwd-'));
  const a = path.join(temp, 'a');
  const b = path.join(temp, 'b');
  const env = { XDG_CONFIG_HOME: path.join(temp, 'config'), XDG_DATA_HOME: path.join(temp, 'data') };
  try {
    for (const [root, title] of [[a, 'Root A'], [b, 'Root B']]) {
      await fs.mkdir(root);
      const init = await runCLI(['init', '--tools', 'none'], { cwd: root, env });
      expect(init.exitCode, init.stderr).toBe(0);
      const create = await runCLI(['change', 'new', 'example', '--clarified', '--schema', 'spec-driven-org', '--json'], { cwd: root, env });
      expect(create.exitCode, create.stdout + create.stderr).toBe(0);
      await fs.rm(path.join(root, 'tspec', 'changes', 'example', '.openspec.yaml'));
      await fs.writeFile(path.join(root, 'tspec', 'changes', 'example', '.tspec.yaml'),
        'schema: spec-driven-org\nid: 00000000-0000-4000-8000-000000000001\nslug: example\nstate: active\ncreated: 2026-01-01\n');
      await fs.writeFile(path.join(root, 'tspec', 'changes', 'example', 'tasks.org'),
        `#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING | DONE CANCELLED\n* TODO ${title}\n:PROPERTIES:\n:ID: example\n:HANDLE: example\n:END:\n`);
    }
    const aTasks = path.join(a, 'tspec', 'changes', 'example', 'tasks.org');
    const before = await fs.readFile(aTasks);
    for (const flag of ['-C', '--cwd']) {
      const result = await runCLI(['task', 'tree', '--change', 'example', flag, b, '--json'], { cwd: a, env });
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.nodes[0].title).toBe('Root B');
      expect(data.root).toMatchObject({ path: await fs.realpath(b), source: 'nearest' });
    }
    const defaultResult = await runCLI(['task', 'tree', '--change', 'example', '--json'], { cwd: a, env });
    expect(JSON.parse(defaultResult.stdout).nodes[0].title).toBe('Root A');
    expect(await fs.readFile(aTasks)).toEqual(before);

    const nested = path.join(b, 'nested');
    await fs.mkdir(nested);
    const next = await runCLI(['task', 'next', '--change', 'example', '-C', nested, '--json'], { cwd: a, env });
    expect(next.exitCode, next.stdout + next.stderr).toBe(0);
    expect(JSON.parse(next.stdout).root.path).toBe(await fs.realpath(b));

    const created = await runCLI(['task', 'create', '--change', 'example', '--id', '2', '--title', 'Added in B', '-C', b, '--json'], { cwd: a, env });
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    expect(await fs.readFile(aTasks)).toEqual(before);
    expect(await fs.readFile(path.join(b, 'tspec', 'changes', 'example', 'tasks.org'), 'utf8')).toContain('Added in B');

    const file = path.join(temp, 'file');
    await fs.writeFile(file, 'not a directory');
    for (const bad of [file, path.join(temp, 'missing')]) {
      const result = await runCLI(['task', 'tree', '--change', 'example', '-C', bad], { cwd: a, env });
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain(bad);
      expect(result.stderr).toContain('-C <existing-directory>');
      const json = await runCLI(['task', 'tree', '--change', 'example', '--cwd', bad, '--json'], { cwd: a, env });
      expect(json.exitCode).not.toBe(0);
      expect(JSON.parse(json.stdout).status[0]).toMatchObject({ code: 'invalid_cwd' });
    }
    const empty = path.join(temp, 'empty');
    await fs.mkdir(empty);
    const noRoot = await runCLI(['task', 'tree', '--change', 'example', '-C', empty, '--json'], { cwd: a, env });
    expect(noRoot.exitCode).not.toBe(0);
    const diagnostic = JSON.parse(noRoot.stdout).status[0];
    expect(diagnostic.code).toBe('no_openspec_root');
    expect(diagnostic.message).toContain(empty);
    expect(diagnostic.fix).toContain('tspec init');
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}, 60_000);
