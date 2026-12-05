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
  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-graph-cli-')));
    const changeDir = path.join(cwd, 'openspec', 'changes', 'graph-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, 'tasks.org'), [
      '#+OPENSPEC_TASK_MODEL: leaf-v1', '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Example', ':PROPERTIES:', ':ID: example', ':END:', '',
    ].join('\n'));
  });
  afterEach(async () => fs.rm(cwd, { recursive: true, force: true }));

  async function freePort(): Promise<number> {
    const server = http.createServer();
    await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    return port;
  }

  function startGraph(args: string[], env: NodeJS.ProcessEnv = {}): ChildProcess {
    return spawn(process.execPath, [path.join(cliProjectRoot, 'dist', 'cli', 'index.js'), ...args], {
      cwd,
      env: { ...process.env, OPENSPEC_TELEMETRY: '0', OPEN_SPEC_INTERACTIVE: '0', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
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
        const timeout = setTimeout(resolve, 20);
        child.once('exit', () => { clearTimeout(timeout); reject(new Error('graph CLI exited before startup')); });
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
    first.kill('SIGINT');
    await new Promise<void>((resolve) => first.once('exit', () => resolve()));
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
      expect(output.stderr).toMatch(/mode: wave-demo · leaves: 1 · timestamps: 0 parsed, 0 unparsed · waves: \d+ · nodes: 1 · watching/u);
      child.kill('SIGINT');
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('graph CLI did not stop after SIGINT')), 10_000);
        child.once('exit', () => { clearTimeout(timeout); resolve(); });
      });
      await bindAgain(port);
    }
  });

  it('exposes the live command through both entry points with a shared port option', async () => {
    const help = await runCLI(['graph', '--help'], { cwd });
    expect(help.stdout).toContain('--port <n>');
    expect(help.stdout).toContain('--no-open');
    const taskHelp = await runCLI(['task', 'graph', '--help'], { cwd });
    expect(taskHelp.stdout).toContain('--serve');
    expect(taskHelp.stdout).toContain('--port <n>');
  });
});
