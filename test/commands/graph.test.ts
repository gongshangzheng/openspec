import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import * as http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runCLI, cliProjectRoot } from '../helpers/run-cli.js';
import { DEFAULT_GRAPH_PORT, isDesktopEnvironment, shouldOpenGraphBrowser } from '../../src/commands/graph.js';

describe('graph serve CLI', () => {
  let cwd: string;
  const children = new Set<ChildProcess>();
  const childClosed = new WeakMap<ChildProcess, Promise<void>>();
  const childExited = new WeakMap<ChildProcess, Promise<void>>();
  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-cli-')));
    const changeDir = path.join(cwd, 'openspec', 'changes', 'graph-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), [
      '#+OPENSPEC_TASK_MODEL: leaf-v1', '#+TODO: TODO DOING | DONE CANCELLED',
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
      expect(result.stderr + result.stdout).toContain('cannot be combined');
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
    await waitFor(first, () => firstOutput.stderr.includes('serving http://127.0.0.1:'));
    const second = await runCLI(['task', 'graph', '--change', 'graph-demo', '--serve', '--port', String(occupied), '--no-open'], { cwd });
    expect(second.exitCode).not.toBe(0);
    expect(second.stderr).toContain(`Port ${occupied}`);
    expect(second.stderr).toContain('--port');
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

  it('writes startup lines only to stderr through both entry points and closes each listener on SIGINT', async () => {
    for (const args of [
      ['graph', 'graph-demo'],
      ['task', 'graph', '--change', 'graph-demo', '--serve'],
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
    const anotherChange = path.join(cwd, 'openspec', 'changes', 'another-change');
    await fs.mkdir(anotherChange, { recursive: true });
    await fs.writeFile(path.join(anotherChange, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(anotherChange, 'tasks.org'), [
      '#+OPENSPEC_TASK_MODEL: leaf-v1', '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Another', ':PROPERTIES:', ':ID: another', ':END:', '',
    ].join('\n'));

    const nestedCwd = path.join(cwd, 'openspec', 'changes', 'graph-demo', 'notes');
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

  it('applies depth and node limits to initial, switched, and refreshed live snapshots through both entry points', async () => {
    const second = path.join(cwd, 'openspec', 'changes', 'other');
    await fs.mkdir(second, { recursive: true });
    await fs.writeFile(path.join(second, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(second, 'tasks.org'), [
      '#+OPENSPEC_TASK_MODEL: leaf-v1', '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Other', ':PROPERTIES:', ':ID: other', ':END:', '',
      '** TODO Child', ':PROPERTIES:', ':ID: other-child', ':END:', '',
    ].join('\n'));

    for (const args of [
      ['graph', 'graph-demo'],
      ['task', 'graph', '--change', 'graph-demo', '--serve'],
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
        await fs.writeFile(path.join(cwd, 'openspec', 'changes', 'graph-demo', 'tasks.org'), [
          '#+OPENSPEC_TASK_MODEL: leaf-v1', '#+TODO: TODO DOING | DONE CANCELLED',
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

  it('exposes the live command through both entry points with shared options and store wording', async () => {
    const help = await runCLI(['graph', '--help'], { cwd });
    expect(help.stdout).toContain('--port <n>');
    expect(help.stdout).toContain('--no-open');
    const storeHelp = await runCLI(['graph', '--help'], { cwd });
    expect(storeHelp.stdout).toContain('Store id to use as the OpenSpec root');
    const taskHelp = await runCLI(['task', 'graph', '--help'], { cwd });
    expect(taskHelp.stdout).toContain('--serve');
    expect(taskHelp.stdout).toContain('--port <n>');
  });
});
