import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 120_000 });

import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { renderPiExtensionFiles } from '../../../src/integrations/pi/index.js';
import { ensureCliBuilt } from '../../helpers/run-cli.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

const PI_BIN = process.env.PI_BIN || 'pi';
const HAS_PI = spawnSync(PI_BIN, ['--version'], { encoding: 'utf8' }).status === 0;
const EXPECTED_OPENSPEC_TOOLS = [
  'openspec_task_list',
  'openspec_task_show',
  'openspec_task_next',
  'openspec_task_ready',
  'openspec_validate',
];

interface StubRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

interface PiSessionResult {
  events: Array<Record<string, unknown>>;
  stderr: string;
  requests: StubRequest[];
}

interface PiRecordWaiter {
  predicate: (record: Record<string, unknown>) => boolean;
  resolve: (record: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

function recordString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function recordObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function requestMessages(body: Record<string, unknown>): Array<Record<string, unknown>> {
  const messages = body.messages;
  return Array.isArray(messages)
    ? messages.filter((message): message is Record<string, unknown> => recordObject(message) !== undefined)
    : [];
}

function messageText(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      const partRecord = recordObject(part);
      return partRecord ? recordString(partRecord, 'text') || '' : '';
    })
    .join('\n');
}

function requestToolNames(body: Record<string, unknown>): string[] {
  const tools = body.tools;
  if (!Array.isArray(tools)) return [];
  return tools
    .map((tool) => {
      const toolRecord = recordObject(tool);
      const fn = toolRecord ? recordObject(toolRecord.function) : undefined;
      return recordString(toolRecord || {}, 'name') || (fn ? recordString(fn, 'name') : undefined) || '';
    })
    .filter((name) => name.length > 0);
}

function systemPromptOf(requests: readonly StubRequest[]): string[] {
  return requests.map((request) => {
    const system = requestMessages(request.body).find((message) => message.role === 'system');
    return system ? messageText(system) : '';
  });
}

function harnessMessages(messages: readonly Record<string, unknown>[]): Array<Record<string, unknown>> {
  return messages.filter(
    (message) =>
      message.role === 'custom' ||
      message.customType === 'openspec-harness' ||
      messageText(message).includes('OpenSpec harness - change ')
  );
}

function createProject(projectDir: string): void {
  fs.mkdirSync(path.join(projectDir, 'openspec', 'changes', 'archive'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'openspec', 'specs'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n');
  for (const file of renderPiExtensionFiles()) {
    const target = path.join(projectDir, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content);
  }
}

function addChange(projectDir: string, name: string): void {
  const changeDir = path.join(projectDir, 'openspec', 'changes', name);
  fs.mkdirSync(path.join(changeDir, 'specs', 'sample'), { recursive: true });
  fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
  fs.writeFileSync(
    path.join(changeDir, 'proposal.org'),
    '* Why\nProbe runtime harness.\n\n* What Changes\n- Inject a stage prompt.\n'
  );
  fs.writeFileSync(path.join(changeDir, 'design.org'), '* Context\nProbe runtime harness.\n');
  fs.writeFileSync(
    path.join(changeDir, 'specs', 'sample', 'spec.org'),
    [
      '* ADDED Requirements',
      '** Requirement: Sample',
      'Sample SHALL work.',
      '',
      '*** Scenario: Works',
      '- *WHEN* invoked',
      '- *THEN* it works',
      '',
    ].join('\n')
  );
}

function stopChildGroup(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      return;
    }
  }
}

async function runPiSession(options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  prompts: string[];
  requestOffset: number;
  requests: StubRequest[];
}): Promise<PiSessionResult> {
  const events: Array<Record<string, unknown>> = [];
  const waiters: PiRecordWaiter[] = [];
  let stderr = '';
  let stdoutBuffer = '';
  let exitError: Error | undefined;

  const rejectWaiters = (error: Error): void => {
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  };

  const child = spawn(
    PI_BIN,
    [
      '--mode', 'rpc',
      '--provider', 'local-stub',
      '--model', 'stub-model',
      '--approve',
      '--offline',
      '--no-session',
      '--no-mcp',
      '--no-skills',
      '--no-prompt-templates',
      '--no-themes',
      '--no-context-files',
      '--thinking', 'off',
    ],
    {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    }
  );

  const dispatch = (record: Record<string, unknown>): void => {
    events.push(record);
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (!waiter.predicate(record)) continue;
      clearTimeout(waiter.timer);
      waiters.splice(index, 1);
      waiter.resolve(record);
    }
  };

  child.stdout.on('data', (chunk: Buffer) => {
    stdoutBuffer += chunk.toString('utf8');
    for (;;) {
      const newline = stdoutBuffer.indexOf('\n');
      if (newline === -1) break;
      const line = stdoutBuffer.slice(0, newline).replace(/\r$/, '');
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (!line.trim()) continue;
      dispatch(JSON.parse(line) as Record<string, unknown>);
    }
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  child.on('error', (error) => {
    exitError = error;
    rejectWaiters(error);
  });
  child.on('exit', (code, signal) => {
    exitError = new Error(`Pi exited before completion (code=${code}, signal=${signal}): ${stderr}`);
    rejectWaiters(exitError);
  });

  const waitFor = (predicate: (record: Record<string, unknown>) => boolean, label: string): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = waiters.findIndex((waiter) => waiter.timer === timer);
        if (index !== -1) waiters.splice(index, 1);
        reject(new Error(`Timed out waiting for ${label}: ${stderr}`));
      }, 30_000);
      waiters.push({ predicate, resolve, reject, timer });
    });

  const waitForExit = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stopChildGroup(child);
        reject(new Error(`Pi did not exit cleanly: ${stderr}`));
      }, 5_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  };

  try {
    for (let index = 0; index < options.prompts.length; index += 1) {
      const id = `prompt-${index + 1}`;
      const responsePromise = waitFor(
        (record) => record.type === 'response' && record.id === id,
        `${id} response`
      );
      const settledPromise = waitFor((record) => record.type === 'agent_settled', `${id} settle`);
      settledPromise.catch(() => undefined);
      if (!child.stdin.write(JSON.stringify({ id, type: 'prompt', message: options.prompts[index] }) + '\n')) {
        await new Promise<void>((resolve) => child.stdin.once('drain', resolve));
      }
      const response = await responsePromise;
      expect(response.success, JSON.stringify(response)).toBe(true);
      const responseData = recordObject(response.data);
      expect(responseData && responseData.disposition).toBe('started');
      await settledPromise;
    }
    child.stdin.end();
    await waitForExit();
  } finally {
    rejectWaiters(exitError || new Error('Pi session closed'));
    if (child.exitCode === null && child.signalCode === null) {
      child.stdin.end();
      stopChildGroup(child);
    }
  }

  if (exitError && child.exitCode !== 0 && child.exitCode !== null) {
    throw exitError;
  }
  return {
    events,
    stderr,
    requests: options.requests.slice(options.requestOffset),
  };
}

let tempRoot: string;
let projectDir: string;
let agentDir: string;
let baseEnv: NodeJS.ProcessEnv;
let server: http.Server;
let modelRequests: StubRequest[];

beforeEach(async () => {
  await ensureCliBuilt();
  tempRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-pi-runtime-')));
  projectDir = path.join(tempRoot, 'project');
  agentDir = path.join(tempRoot, 'agent');
  const homeDir = path.join(tempRoot, 'home');
  const xdgConfig = path.join(tempRoot, 'xdg-config');
  const xdgData = path.join(tempRoot, 'xdg-data');
  const xdgCache = path.join(tempRoot, 'xdg-cache');
  for (const dir of [projectDir, agentDir, homeDir, xdgConfig, xdgData, xdgCache]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  createProject(projectDir);
  modelRequests = [];
  server = http.createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      raw += chunk;
    });
    request.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end('{"error":"invalid_json"}');
        return;
      }
      modelRequests.push({ url: request.url || '', headers: request.headers, body });
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const created = Math.floor(Date.now() / 1000);
      const base = { id: 'chatcmpl-stub', object: 'chat.completion.chunk', created, model: 'stub-model' };
      response.write('data: ' + JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: { role: 'assistant', content: 'Stub reply.' }, finish_reason: null }],
      }) + '\n\n');
      response.write('data: ' + JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      }) + '\n\n');
      response.write('data: [DONE]\n\n');
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local model stub did not bind a port');
  fs.writeFileSync(
    path.join(agentDir, 'models.json'),
    JSON.stringify({
      providers: {
        'local-stub': {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          api: 'openai-completions',
          apiKey: 'local-stub-key',
          models: [
            {
              id: 'stub-model',
              name: 'Stub Model',
              reasoning: false,
              input: ['text'],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128000,
              maxTokens: 1024,
            },
          ],
        },
      },
    })
  );
  baseEnv = {
    PATH: process.env.PATH || '',
    HOME: homeDir,
    TMPDIR: tempRoot,
    XDG_CONFIG_HOME: xdgConfig,
    XDG_DATA_HOME: xdgData,
    XDG_CACHE_HOME: xdgCache,
    PI_CODING_AGENT_DIR: agentDir,
    PI_OFFLINE: '1',
    NO_COLOR: '1',
    OPENSPEC_TELEMETRY: '0',
    OPEN_SPEC_INTERACTIVE: '0',
    OPENSPEC_BIN: process.execPath,
    OPENSPEC_CLI_ARGS: JSON.stringify([
      path.resolve(import.meta.dirname, '..', '..', '..', 'bin', 'openspec.js'),
    ]),
  };
});

afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  cleanupTempPath(tempRoot);
});

describe.skipIf(!HAS_PI)('Pi CLI runtime harness integration', () => {
  it('loads the project extension, injects once after binding, stays silent without changes, and preserves the system prompt', async () => {
    const noChange = await runPiSession({
      cwd: projectDir,
      env: baseEnv,
      prompts: ['Follow add-runtime.'],
      requestOffset: modelRequests.length,
      requests: modelRequests,
    });
    expect(noChange.stderr).toBe('');
    expect(noChange.requests).toHaveLength(1);
    expect(noChange.requests[0].url).toBe('/v1/chat/completions');
    expect(requestToolNames(noChange.requests[0].body)).toEqual(
      expect.arrayContaining(EXPECTED_OPENSPEC_TOOLS)
    );
    const noChangeSystem = systemPromptOf(noChange.requests);
    expect(noChangeSystem[0].length).toBeGreaterThan(0);
    expect(harnessMessages(
      noChange.events
        .filter((event) => event.type === 'message_end')
        .map((event) => recordObject(event.message) || {})
    )).toHaveLength(0);
    expect(harnessMessages(requestMessages(noChange.requests[0].body))).toHaveLength(0);

    addChange(projectDir, 'add-runtime');
    const active = await runPiSession({
      cwd: projectDir,
      env: baseEnv,
      prompts: ['Follow add-runtime.', 'Continue.'],
      requestOffset: modelRequests.length,
      requests: modelRequests,
    });
    expect(active.stderr).toBe('');
    expect(active.requests).toHaveLength(2);
    expect(requestToolNames(active.requests[0].body)).toEqual(
      expect.arrayContaining(EXPECTED_OPENSPEC_TOOLS)
    );
    const activeMessages = active.events
      .filter((event) => event.type === 'message_end')
      .map((event) => recordObject(event.message) || {});
    const injected = harnessMessages(activeMessages);
    expect(injected).toHaveLength(1);
    expect(injected[0].customType).toBe('openspec-harness');
    const injectedText = messageText(injected[0]);
    expect(injectedText).toContain('OpenSpec harness - change add-runtime');
    expect(injectedText).toContain('openspec instructions tasks --change add-runtime --json');
    expect(injectedText).toContain('change documents are living');
    expect(injectedText).not.toContain('openspec task graph');
    expect(injectedText).toContain('Start or advance the current task with openspec task next --start --change add-runtime --json');
    expect(injectedText).toContain('openspec task next --runnable --waves --change add-runtime --json');
    expect(harnessMessages(requestMessages(active.requests[0].body))).toHaveLength(1);
    expect(harnessMessages(requestMessages(active.requests[1].body))).toHaveLength(1);
    expect(harnessMessages(activeMessages.filter(
      (message) => recordString(message, 'role') === 'custom'
    ))).toHaveLength(1);
    expect(systemPromptOf(active.requests)).toEqual(active.requests.map(() => noChangeSystem[0]));

    fs.rmSync(path.join(projectDir, '.pi', 'extensions', 'openspec'), { recursive: true });
    const control = await runPiSession({
      cwd: projectDir,
      env: baseEnv,
      prompts: ['Follow add-runtime.'],
      requestOffset: modelRequests.length,
      requests: modelRequests,
    });
    expect(control.stderr).toBe('');
    expect(control.requests).toHaveLength(1);
    const controlTools = requestToolNames(control.requests[0].body);
    expect(controlTools.filter((name) => EXPECTED_OPENSPEC_TOOLS.includes(name))).toEqual([]);
    expect(harnessMessages(
      control.events
        .filter((event) => event.type === 'message_end')
        .map((event) => recordObject(event.message) || {})
    )).toHaveLength(0);
    expect(systemPromptOf(control.requests)).toEqual([noChangeSystem[0]]);
  });
});
