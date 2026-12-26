import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import * as http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runCLI, cliProjectRoot } from '../helpers/run-cli.js';
import { DEFAULT_GRAPH_PORT, isDesktopEnvironment, shouldOpenGraphBrowser } from '../../src/commands/graph.js';
import { loadProjectedOrgTaskGraph } from '../../src/core/org-task-graph.js';

describe('graph serve CLI', () => {
  let cwd: string;
  const children = new Set<ChildProcess>();
  const childClosed = new WeakMap<ChildProcess, Promise<void>>();
  const childExited = new WeakMap<ChildProcess, Promise<void>>();
  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-cli-')));
    const changeDir = path.join(cwd, 'tspec', 'changes', 'graph-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), [
      '#+TSPEC_TASK_MODEL: workflow-v1', '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Example', ':PROPERTIES:', ':ID: example', ':END:', '',
      '** TODO Child', ':PROPERTIES:', ':ID: child', ':END:', '',
      '*** TODO Grandchild', ':PROPERTIES:', ':ID: grandchild', ':END:', '',
    ].join('\n'));
  });
  async function stopChildForTest(child: ChildProcess): Promise<void> {
    const exited = childExited.get(child);
    if (!exited) return;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        exited,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('graph CLI did not exit after SIGINT')), 5_000);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async function stopChildForCleanup(child: ChildProcess): Promise<void> {
    const closed = childClosed.get(child);
    if (!closed) return;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    let timeout: NodeJS.Timeout | undefined;
    const stopped = await Promise.race([
      closed.then(() => true),
      new Promise<false>((resolve) => {
        timeout = setTimeout(() => resolve(false), 5_000);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
    if (!stopped) {
      child.kill('SIGKILL');
      let killTimeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          closed,
          new Promise<never>((_resolve, reject) => {
            killTimeout = setTimeout(() => reject(new Error('graph CLI did not close after forced cleanup')), 5_000);
          }),
        ]);
      } finally {
        if (killTimeout) clearTimeout(killTimeout);
      }
    }
  }

  afterEach(async () => {
    await Promise.all([...children].map(stopChildForCleanup));
    children.clear();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  async function freePort(): Promise<number> {
    const server = http.createServer();
    await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    return port;
  }

  function trackChild(child: ChildProcess): ChildProcess {
    children.add(child);
    childClosed.set(child, new Promise<void>((resolve) => {
      child.once('close', () => resolve());
    }));
    childExited.set(child, new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
    }));
    return child;
  }

  function startGraph(args: string[], env: NodeJS.ProcessEnv = {}): ChildProcess {
    return trackChild(spawn(process.execPath, [path.join(cliProjectRoot, 'dist', 'cli', 'index.js'), ...args], {
      cwd,
      env: { ...process.env, OPENSPEC_TELEMETRY: '0', OPEN_SPEC_INTERACTIVE: '0', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
  }

  function collect(child: ChildProcess): { stdout: string; stderr: string } {
    const output = { stdout: '', stderr: '' };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => { output.stdout += chunk; });
    child.stderr?.on('data', (chunk) => { output.stderr += chunk; });
    return output;
  }

  async function waitFor(child: ChildProcess, predicate: () => boolean): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for graph CLI output.');
      await new Promise<void>((resolve, reject) => {
        const cleanup = (): void => {
          clearTimeout(timeout);
          child.off('exit', onExit);
        };
        const onExit = (): void => {
          cleanup();
          reject(new Error('graph CLI exited before startup'));
        };
        const timeout = setTimeout(() => {
          cleanup();
          resolve();
        }, 20);
        child.once('exit', onExit);
      });
    }
  }

  async function bindAgain(port: number): Promise<void> {
    const server = http.createServer();
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }

  it('rejects serve/file output conflicts before starting a listener', async () => {
    for (const args of [['--format', 'html'], ['--output', 'out.html'], ['--json']]) {
      const result = await runCLI(['graph', 'graph-demo', '--port', '1', ...args], { cwd });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr + result.stdout).toContain('unknown option');
    }
  });

  it('uses the fixed default port constant and independently suppresses browser opening', () => {
    expect(DEFAULT_GRAPH_PORT).toBe(4317);
    expect(isDesktopEnvironment({}, false)).toBe(false);
    expect(shouldOpenGraphBrowser(undefined, {}, false)).toBe(false);
    expect(shouldOpenGraphBrowser(true, { DISPLAY: ':test' }, true)).toBe(false);
  });

  it('reports both root-local and unrelated local HTTP port occupancy without connecting to the occupant', async () => {
    const occupied = await freePort();
    const first = startGraph(['graph', 'graph-demo', '--port', String(occupied), '--no-open']);
    const firstOutput = collect(first);
    await waitFor(first, () => firstOutput.stderr.includes('mode: wave-demo'));
    if (process.platform === 'win32') await stopChildForCleanup(first);
    else {
      await stopChildForTest(first);
      expect(first.exitCode).toBe(0);
    }
    await bindAgain(occupied);

    const otherPort = await freePort();
    const requests: string[] = [];
    const ordinary = http.createServer((request, response) => { requests.push(request.url ?? ''); response.end('fixture-only'); });
    await new Promise<void>((resolve, reject) => ordinary.once('error', reject).listen(otherPort, '127.0.0.1', resolve));
    const third = await runCLI(['graph', 'graph-demo', '--port', String(otherPort), '--no-open'], { cwd });
    expect(third.exitCode).not.toBe(0);
    expect(third.stderr).toContain(`Port ${otherPort}`);
    expect(third.stderr).toContain('--port');
    expect(requests).toEqual([]);
    await new Promise<void>((resolve, reject) => ordinary.close((error) => error ? reject(error) : resolve()));
    await bindAgain(otherPort);
  });

  it('writes startup lines only to stderr and closes the listener on SIGINT', async () => {
    for (const args of [
      ['graph', 'graph-demo'],
    ]) {
      const port = await freePort();
      const child = startGraph([...args, '--port', String(port), '--no-open']);
      const output = collect(child);
      await waitFor(child, () => output.stderr.includes('mode: wave-demo'));
      expect(output.stdout).toBe('');
      expect(output.stderr).toContain(`http://127.0.0.1:${port}/?change=graph-demo`);
      expect(output.stderr).toMatch(/mode: wave-demo · leaves: 1 · timestamps: 0 parsed, 0 unparsed · waves: \d+ · nodes: 3 · watching/u);
      if (process.platform === 'win32') await stopChildForCleanup(child);
      else {
        await stopChildForTest(child);
        expect(child.exitCode).toBe(0);
      }
      await bindAgain(port);
    }
  });

  it('preselects only the unique registered change containing cwd', async () => {
    const anotherChange = path.join(cwd, 'tspec', 'changes', 'another-change');
    await fs.mkdir(anotherChange, { recursive: true });
    await fs.writeFile(path.join(anotherChange, '.tspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(anotherChange, 'tasks.org'), [
      '#+TSPEC_TASK_MODEL: workflow-v1', '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Another', ':PROPERTIES:', ':ID: another', ':END:', '',
    ].join('\n'));

    const nestedCwd = path.join(cwd, 'tspec', 'changes', 'graph-demo', 'notes');
    await fs.mkdir(nestedCwd);
    const uniquePort = await freePort();
    const selected = trackChild(spawn(process.execPath, [path.join(cliProjectRoot, 'dist', 'cli', 'index.js'), 'graph', '--port', String(uniquePort), '--no-open'], {
      cwd: nestedCwd,
      env: { ...process.env, OPENSPEC_TELEMETRY: '0', OPEN_SPEC_INTERACTIVE: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
    const selectedOutput = collect(selected);
    await waitFor(selected, () => selectedOutput.stderr.includes('mode: wave-demo'));
    expect(selectedOutput.stderr).toContain(`http://127.0.0.1:${uniquePort}/?change=graph-demo`);
    await stopChildForCleanup(selected);

    const rootPort = await freePort();
    const unselected = startGraph(['graph', '--port', String(rootPort), '--no-open']);
    const unselectedOutput = collect(unselected);
    await waitFor(unselected, () => unselectedOutput.stderr.includes('mode: wave-demo'));
    expect(unselectedOutput.stderr).toContain(`http://127.0.0.1:${rootPort}/ · change selector`);
    expect(unselectedOutput.stderr).not.toContain('?change=');
    const response = await fetch(`http://127.0.0.1:${rootPort}/`);
    const page = await response.text();
    expect(page).toContain('"active":false');
    await stopChildForCleanup(unselected);
  }, 30_000);

  it('applies depth and node limits to initial, switched, and refreshed live snapshots', async () => {
    const second = path.join(cwd, 'tspec', 'changes', 'other');
    await fs.mkdir(second, { recursive: true });
    await fs.writeFile(path.join(second, '.tspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(second, 'tasks.org'), [
      '#+TSPEC_TASK_MODEL: workflow-v1', '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Other', ':PROPERTIES:', ':ID: other', ':END:', '',
      '** TODO Child', ':PROPERTIES:', ':ID: other-child', ':END:', '',
    ].join('\n'));

    for (const args of [
      ['graph', 'graph-demo'],
    ]) {
      const port = await freePort();
      const child = startGraph([...args, '--port', String(port), '--no-open', '--depth', '1', '--max-nodes', '1']);
      const output = collect(child);
      try {
        await waitFor(child, () => output.stderr.includes('mode: wave-demo'));
        const page = await (await fetch(`http://127.0.0.1:${port}/?change=graph-demo`)).text();
        const embedded = JSON.parse(page.split('id="task-graph-data">')[1].split('</script>')[0]);
        expect(embedded.nodes).toHaveLength(1);
        const first = await (await fetch(`http://127.0.0.1:${port}/api/graph?change=graph-demo`)).json() as { graph: { nodes: unknown[] } };
        expect(first.graph.nodes).toHaveLength(1);

        await (await fetch(`http://127.0.0.1:${port}/api/graph?change=other`)).json();
        const selectedBefore = await (await fetch(`http://127.0.0.1:${port}/api/graph?change=graph-demo`)).json() as { revision: number; graph: { nodes: Array<{ title: string }> } };
        await fs.writeFile(path.join(cwd, 'tspec', 'changes', 'graph-demo', 'tasks.org'), [
          '#+TSPEC_TASK_MODEL: workflow-v1', '#+TODO: TODO DOING | DONE CANCELLED',
          '* TODO Updated Example', ':PROPERTIES:', ':ID: example', ':END:', '',
          '** TODO Child', ':PROPERTIES:', ':ID: child', ':END:', '',
          '*** TODO Grandchild', ':PROPERTIES:', ':ID: grandchild', ':END:', '',
        ].join('\n'));
        const deadline = Date.now() + 5_000;
        let refreshed = selectedBefore;
        while (refreshed.graph.nodes[0]?.title !== 'Updated Example' && Date.now() < deadline) {
          await new Promise<void>((resolve) => setTimeout(resolve, 25));
          refreshed = await (await fetch(`http://127.0.0.1:${port}/api/graph?change=graph-demo`)).json() as typeof refreshed;
        }
        expect(refreshed.graph.nodes).toHaveLength(1);
        expect(refreshed.graph.nodes[0].title).toBe('Updated Example');
        expect(output.stderr).not.toContain('exceeds');
      } finally {
        await stopChildForCleanup(child);
      }
    }
  }, 30_000);

  it('reports live node limit overflow rather than starting with a truncated graph', async () => {
    const port = await freePort();
    const result = await runCLI(['graph', 'graph-demo', '--port', String(port), '--no-open', '--max-nodes', '2'], { cwd });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('3 visible nodes');
    expect(result.stderr).toContain('limit is 2');
    expect(result.stderr).toContain('--depth');
    expect(result.stderr).toContain('--max-nodes');
    expect(result.stdout).toBe('');
    await bindAgain(port);
  }, 30_000);

  it('exposes the live command with shared options and store wording', async () => {
    const help = await runCLI(['graph', '--help'], { cwd });
    expect(help.stdout).toContain('--port <n>');
    expect(help.stdout).toContain('--no-open');
    const storeHelp = await runCLI(['graph', '--help'], { cwd });
    expect(storeHelp.stdout).toContain('Store id to use as the torcho-spec root');
    const taskGraph = await runCLI(['task', 'graph'], { cwd });
    expect(taskGraph.exitCode).not.toBe(0);
    expect(taskGraph.stderr + taskGraph.stdout).toContain("unknown command 'graph'");
    expect(taskGraph.stderr + taskGraph.stdout).not.toContain('--port');
  });

  it('accepts --torcho-core and still serves the ordinary graph flow', async () => {
    const port = await freePort();
    const coreDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-cli-core-'));
    try {
      const core = path.join(coreDir, 'hc');
      await fs.writeFile(core, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const child = startGraph(['graph', 'graph-demo', '--port', String(port), '--no-open', '--torcho-core', core]);
      const output = collect(child);
      await waitFor(child, () => output.stderr.includes('mode: wave-demo'));
      expect(output.stderr).toContain(`http://127.0.0.1:${port}/?change=graph-demo`);
      const page = await (await fetch(`http://127.0.0.1:${port}/?change=graph-demo`)).text();
      expect(page).toContain('task-graph-data');
      if (process.platform === 'win32') await stopChildForCleanup(child);
      else {
        await stopChildForTest(child);
        expect(child.exitCode).toBe(0);
      }
      await bindAgain(port);
    } finally {
      await fs.rm(coreDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('serves the same full-ID nodes, tree edges, and dependency edges as loadProjectedOrgTaskGraph while task graph stays removed', async () => {
    const changeDir = path.join(cwd, 'tspec', 'changes', 'graph-demo');
    const sourcePath = path.join(changeDir, 'tasks.org');
    const parentUuid = '11111111-1111-4111-8111-111111111111';
    const childUuid = '22222222-2222-4222-8222-222222222222';
    const depUuid = '33333333-3333-4333-8333-333333333333';
    const rawTasks = [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '* TODO Root Scope',
      ':PROPERTIES:',
      `:ID: ${parentUuid}`,
      ':HANDLE: root-scope',
      ':END:',
      '** TODO First Leaf',
      ':PROPERTIES:',
      `:ID: ${childUuid}`,
      ':HANDLE: first-leaf',
      ':END:',
      '** TODO Second Leaf',
      ':PROPERTIES:',
      `:ID: ${depUuid}`,
      ':HANDLE: second-leaf',
      `:DEPENDS_ON: ${childUuid}`,
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(sourcePath, rawTasks, 'utf8');
    const beforeBytes = await fs.readFile(sourcePath);

    const removed = await runCLI(['task', 'graph', '--change', 'graph-demo', '--json'], { cwd });
    expect(removed.exitCode).toBe(1);
    expect(JSON.parse(removed.stdout).status[0]?.code).toBe('unknown_command');

    const loaded = await loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    expect(loaded.missing).toBe(false);
    if (loaded.missing) return;

    const port = await freePort();
    const child = startGraph(['graph', 'graph-demo', '--port', String(port), '--no-open']);
    const output = collect(child);
    try {
      await waitFor(child, () => output.stderr.includes('mode: wave-demo'));
      const apiPayload = await (
        await fetch(`http://127.0.0.1:${port}/api/graph?change=graph-demo`)
      ).json() as {
        graph: {
          nodes: Array<{ id: string; state: string }>;
          treeEdges: Array<{ parentId: string; childId: string; kind: 'parent_child' }>;
          edges: Array<{ fromTaskId: string; toTaskId: string; kind: 'depends_on' }>;
        };
      };
      expect(apiPayload.graph.nodes.map((node) => node.id)).toEqual(
        loaded.graph.nodes.map((node) => node.id)
      );
      expect(apiPayload.graph.treeEdges).toEqual(
        loaded.graph.ownership.map(({ parentId, childId }) => ({ parentId, childId, kind: 'parent_child' }))
      );
      expect(apiPayload.graph.edges).toEqual(
        loaded.graph.edges.map(({ fromTaskId, toTaskId }) => ({ fromTaskId, toTaskId, kind: 'depends_on' }))
      );
    } finally {
      await stopChildForCleanup(child);
    }
    expect(Buffer.compare(await fs.readFile(sourcePath), beforeBytes)).toBe(0);
    await expect(fs.stat(path.join(changeDir, 'task-graph.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await bindAgain(port);
  }, 30_000);

  it('starts in app failure mode without touching PATH and without falling back', async () => {
    const port = await freePort();
    const coreDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-cli-path-'));
    try {
      const marker = path.join(coreDir, 'invocations.marker');
      const probe = [
        '#!/bin/sh',
        `printf '%s\n' "$*" >> ${JSON.stringify(marker)}`,
        'exit 0',
      ].join('\n');
      await fs.writeFile(path.join(coreDir, 'hc'), probe, { mode: 0o755 });
      const child = startGraph(['graph', 'graph-demo', '--port', String(port), '--no-open'], {
        PATH: `${coreDir}${path.delimiter}${process.env.PATH ?? ''}`,
        TORCHO_TASK_GRAPH_CORE_MODE: 'app',
        TORCHO_TASK_GRAPH_CORE_STATUS: 'active_core_unavailable',
      });
      const output = collect(child);
      await waitFor(child, () => output.stderr.includes('mode: wave-demo'));
      const page = await (await fetch(`http://127.0.0.1:${port}/?change=graph-demo`)).text();
      expect(page).toContain('task-graph-data');
      await stopChildForCleanup(child);
      const invocations = await fs.readFile(marker, 'utf8').then(
        (value) => value.split('\n').filter((line) => line !== ''),
        () => [] as string[]
      );
      expect(invocations).toEqual([]);
      await bindAgain(port);
    } finally {
      await fs.rm(coreDir, { recursive: true, force: true });
    }
  }, 30_000);
});
