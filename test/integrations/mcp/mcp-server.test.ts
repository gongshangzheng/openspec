import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getGlobalDataDir, registerStore } from '../../../src/core/index.js';
import { cliProjectRoot, ensureCliBuilt, runCLI } from '../../helpers/run-cli.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

interface JsonRpcResponseMessage {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

class StdioMcpClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<
    string | number,
    { resolve: (msg: JsonRpcResponseMessage) => void; reject: (err: Error) => void }
  >();
  private buffer = '';
  private nextId = 1;
  readonly rawStdoutLines: string[] = [];
  readonly stderrChunks: string[] = [];

  constructor(cwd: string, env: NodeJS.ProcessEnv) {
    const binPath = path.join(cliProjectRoot, 'bin', 'openspec.js');
    this.child = spawn(process.execPath, [binPath, 'mcp'], {
      cwd,
      env: {
        ...process.env,
        OPENSPEC_TELEMETRY: '0',
        OPEN_SPEC_INTERACTIVE: '0',
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.child.stdout.setEncoding('utf-8');
    this.child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx = this.buffer.indexOf('\n');
      while (idx !== -1) {
        const line = this.buffer.slice(0, idx).replace(/\r$/u, '');
        this.buffer = this.buffer.slice(idx + 1);
        if (line.trim().length > 0) {
          this.rawStdoutLines.push(line);
          let parsed: JsonRpcResponseMessage;
          try {
            parsed = JSON.parse(line) as JsonRpcResponseMessage;
          } catch (error) {
            for (const entry of this.pending.values()) {
              entry.reject(new Error(`Non-JSON line on stdout: ${line} (${String(error)})`));
            }
            this.pending.clear();
            return;
          }
          if (parsed.id !== null && parsed.id !== undefined) {
            const waiter = this.pending.get(parsed.id);
            if (waiter) {
              this.pending.delete(parsed.id);
              waiter.resolve(parsed);
            }
          }
        }
        idx = this.buffer.indexOf('\n');
      }
    });

    this.child.stderr.setEncoding('utf-8');
    this.child.stderr.on('data', (chunk: string) => {
      this.stderrChunks.push(chunk);
    });

    this.child.on('exit', (code, signal) => {
      for (const waiter of this.pending.values()) {
        waiter.reject(
          new Error(
            `MCP server exited unexpectedly (code=${code}, signal=${signal}): ${this.stderrChunks.join('')}`
          )
        );
      }
      this.pending.clear();
    });
  }

  async request(method: string, params?: Record<string, unknown>): Promise<JsonRpcResponseMessage> {
    const id = this.nextId++;
    const payload = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for MCP response to ${method} (id=${id})`));
      }, 20_000);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    const payload = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    };
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async sendRawLine(line: string): Promise<JsonRpcResponseMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for parse error response`));
      }, 10_000);
      const onData = (chunk: string) => {
        for (const candidate of chunk.split('\n')) {
          const trimmed = candidate.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed) as JsonRpcResponseMessage;
            if (parsed.id === null) {
              clearTimeout(timer);
              this.child.stdout.off('data', onData);
              resolve(parsed);
              return;
            }
          } catch {
            // Wait for full line
          }
        }
      };
      this.child.stdout.on('data', onData);
      this.child.stdin.write(`${line}\n`);
    });
  }

  async callTool(
    name: string,
    args: Record<string, unknown>
  ): Promise<{
    isError: boolean;
    structuredContent: Record<string, unknown>;
    content: Array<{ type: string; text: string }>;
  }> {
    const response = await this.request('tools/call', { name, arguments: args });
    expect(response.error, `Unexpected JSON-RPC error for ${name}: ${JSON.stringify(response.error)}`).toBeUndefined();
    const result = response.result as {
      isError: boolean;
      structuredContent: Record<string, unknown>;
      content: Array<{ type: string; text: string }>;
    };
    expect(Array.isArray(result.content)).toBe(true);
    expect(result.content[0]?.type).toBe('text');
    expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
    return result;
  }

  async close(): Promise<number | null> {
    return new Promise((resolve) => {
      if (this.child.exitCode !== null) {
        resolve(this.child.exitCode);
        return;
      }
      this.child.once('close', (code) => resolve(code));
      this.child.stdin.end();
    });
  }
}

function createOrgProject(projectDir: string): string {
  fs.mkdirSync(path.join(projectDir, 'openspec', 'specs', 'sample'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'openspec', 'changes', 'archive'), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, 'openspec', 'config.yaml'),
    'schema: spec-driven-org\n',
    'utf-8'
  );
  fs.writeFileSync(
    path.join(projectDir, 'openspec', 'specs', 'sample', 'spec.org'),
    [
      '#+TITLE: sample Specification',
      '',
      '* Purpose',
      'Sample baseline spec for MCP validation.',
      '',
      '* Requirements',
      '** Requirement: Sample baseline',
      'The system SHALL provide a valid baseline spec.',
      '*** Scenario: Baseline check',
      '- *WHEN* validated',
      '- *THEN* it passes',
      '',
    ].join('\n'),
    'utf-8'
  );

  const changeDir = path.join(projectDir, 'openspec', 'changes', 'mcp-demo');
  fs.mkdirSync(path.join(changeDir, 'specs', 'sample'), { recursive: true });
  fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  fs.writeFileSync(
    path.join(changeDir, 'proposal.org'),
    '* Why\nTest MCP server.\n\n* What Changes\n- Exercise Org tasks over MCP.\n',
    'utf-8'
  );
  fs.writeFileSync(
    path.join(changeDir, 'specs', 'sample', 'spec.org'),
    [
      '* ADDED Requirements',
      '** Requirement: Added MCP requirement',
      'The MCP server SHALL execute tasks directly.',
      '*** Scenario: Direct execution',
      '- *WHEN* a tool is called',
      '- *THEN* it applies cleanly',
      '',
    ].join('\n'),
    'utf-8'
  );

  const tasksPath = path.join(changeDir, 'tasks.org');
  fs.writeFileSync(
    tasksPath,
    [
      '#+TITLE: Tasks',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Initial task',
      ':PROPERTIES:',
      ':ID: t1',
      ':END:',
      'First task description.',
      '** Acceptance Criteria',
      'First task passes checks.',
      '',
      '* TODO Follow-up task',
      ':PROPERTIES:',
      ':ID: t2',
      ':DEPENDS_ON: t1',
      ':END:',
      'Second task description.',
      '** Acceptance Criteria',
      'Second task passes checks.',
      '',
    ].join('\n'),
    'utf-8'
  );

  return tasksPath;
}

describe('openspec mcp spawned stdio JSON-RPC server', () => {
  let tempDir: string;
  let projectDir: string;
  let tasksPath: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    await ensureCliBuilt();
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-mcp-e2e-')));
    projectDir = path.join(tempDir, 'project');
    tasksPath = createOrgProject(projectDir);
    env = {
      HOME: path.join(tempDir, 'home'),
      USERPROFILE: path.join(tempDir, 'home'),
      XDG_CONFIG_HOME: path.join(tempDir, 'xdg-config'),
      XDG_DATA_HOME: path.join(tempDir, 'xdg-data'),
    };
    fs.mkdirSync(env.HOME!, { recursive: true });
    fs.mkdirSync(env.XDG_CONFIG_HOME!, { recursive: true });
    fs.mkdirSync(env.XDG_DATA_HOME!, { recursive: true });
  });

  afterEach(() => {
    cleanupTempPath(tempDir);
  });

  it('handles MCP handshake, ping, tools/list, and JSON-RPC errors without stdout noise', async () => {
    const client = new StdioMcpClient(projectDir, env);
    try {
      const initRes = await client.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'vitest-mcp', version: '1.0.0' },
      });
      expect(initRes.error).toBeUndefined();
      expect(initRes.result).toMatchObject({
        protocolVersion: '2025-03-26',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'openspec' },
      });

      const lineCountBeforeNotify = client.rawStdoutLines.length;
      client.notify('notifications/initialized');

      const pingRes = await client.request('ping');
      expect(pingRes.result).toEqual({});
      expect(client.rawStdoutLines.length).toBe(lineCountBeforeNotify + 1);

      expect(typeof (initRes.result as { instructions?: unknown }).instructions).toBe('undefined');

      const listRes = await client.request('tools/list');
      const tools = (listRes.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools;
      const toolNames = tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        'openspec_task_abort',
        'openspec_task_cancel',
        'openspec_task_create',
        'openspec_task_done',
        'openspec_task_edit',
        'openspec_task_evidence',
        'openspec_task_list',
        'openspec_task_move',
        'openspec_task_next',
        'openspec_task_ready',
        'openspec_task_remove',
        'openspec_task_reopen',
        'openspec_task_reorder',
        'openspec_task_show',
        'openspec_task_split',
        'openspec_task_start',
        'openspec_validate',
      ]);
      expect(toolNames.filter((name) => name.includes('worktree') || name.includes('workspace'))).toEqual(
        []
      );
      expect(toolNames.every((name) => name.startsWith('openspec_'))).toBe(true);

      const registeredTool = (name: string) => {
        const tool = tools.find((entry) => entry.name === name);
        if (!tool) throw new Error(`missing MCP tool ${name}`);
        return tool;
      };
      expect(Object.keys(registeredTool('openspec_task_list').inputSchema.properties)).toEqual(
        expect.arrayContaining(['change', 'cwd', 'store'])
      );
      expect(Object.keys(registeredTool('openspec_task_create').inputSchema.properties)).toEqual(
        expect.arrayContaining(['change', 'id', 'title', 'preview', 'previewHash'])
      );
      expect(registeredTool('openspec_validate').inputSchema.required).toBeUndefined();
      expect(JSON.stringify(tools)).not.toContain('agentDir');

      const unknownMethod = await client.request('resources/list');
      expect(unknownMethod.error?.code).toBe(-32601);

      const unknownTool = await client.request('tools/call', {
        name: 'nonexistent_tool',
        arguments: {},
      });
      expect(unknownTool.error?.code).toBe(-32602);

      const invalidArgs = await client.request('tools/call', {
        name: 'openspec_task_list',
        arguments: {},
      });
      expect(invalidArgs.error?.code).toBe(-32602);

      const parseErr = await client.sendRawLine('{not-valid-json');
      expect(parseErr.error?.code).toBe(-32700);
    } finally {
      const exitCode = await client.close();
      expect(exitCode).toBe(0);
    }
  }, 30_000);

  it('passes start, stable selectors, and cancellation previews to the CLI over stdio', async () => {
    const native = '#+OPENSPEC_TASK_MODEL: leaf-v1\n#+TODO: TODO DOING | DONE CANCELLED\n* TODO Native\n:PROPERTIES:\n:ID: native\n:END:\n';
    fs.writeFileSync(tasksPath, native);
    const client = new StdioMcpClient(projectDir, env);
    try {
      await client.request('initialize', { protocolVersion: '2025-03-26' });
      client.notify('notifications/initialized');
      const change = 'mcp-demo';
      const start = await client.callTool('openspec_task_next', { change, start: true });
      expect(start.isError).toBe(false);
      expect(start.structuredContent).toMatchObject({ details: { next: { orgId: 'native' }, guidance: { code: 'review_task_granularity' } } });
      const unsafe = await client.callTool('openspec_task_edit', { change, taskId: '1', title: 'Unsafe' });
      expect(unsafe.structuredContent).toMatchObject({ error: { code: 'position_preview_required' } });
      const preview = await client.callTool('openspec_task_cancel', { change, taskId: 'id:native', reason: 'Descoped', preview: true });
      expect(preview.isError).toBe(false);
      expect(preview.structuredContent).toMatchObject({ preview: true, details: { taskId: 'native', state: 'CANCELLED', reason: 'Descoped' } });
      expect(fs.readFileSync(tasksPath, 'utf8')).toBe(native.replace('* TODO Native', '* DOING Native'));
    } finally {
      expect(await client.close()).toBe(0);
    }
  });

  it('executes direct mutations without confirmation, supports preview/stale-hash checks, evidence/done/reopen, and validate', async () => {
    const client = new StdioMcpClient(projectDir, env);
    try {
      await client.request('initialize', { protocolVersion: '2025-03-26' });
      client.notify('notifications/initialized');

      // Read tools
      const listRes = await client.callTool('openspec_task_list', { change: 'mcp-demo' });
      expect(listRes.isError).toBe(false);
      expect((listRes.structuredContent.tasks as Array<{ id: string }>).map((t) => t.id)).toEqual([
        't1',
        't2',
      ]);

      const nextRes = await client.callTool('openspec_task_next', { change: 'mcp-demo' });
      expect(nextRes.structuredContent.next).toMatchObject({ state: 'ready', id: 't1' });

      const showRes = await client.callTool('openspec_task_show', {
        change: 'mcp-demo',
        taskId: 'id:t1',
        sections: ['description', 'criteria'],
      });
      expect(showRes.structuredContent.task).toMatchObject({
        id: 't1',
        title: 'Initial task',
        description: 'First task description.',
      });
      expect(showRes.structuredContent.task).not.toHaveProperty('orgId');
      expect(showRes.structuredContent.task).not.toHaveProperty('position');

      // Strict schema rejects removed legacy group field on create.
      const rejectedGroup = await client.request('tools/call', {
        name: 'openspec_task_create',
        arguments: {
          change: 'mcp-demo',
          id: '3',
          title: 'Rejected legacy group',
          group: 'Phase 1',
        },
      });
      expect(rejectedGroup.error?.code).toBe(-32602);

      // Preview without touching disk
      const beforePreview = fs.readFileSync(tasksPath, 'utf-8');
      const previewCreate = await client.callTool('openspec_task_create', {
        change: 'mcp-demo',
        id: '3',
        title: 'Previewed task',
        description: 'Created after preview check.',
        criteria: 'Preview hash check works.',
        preview: true,
      });
      expect(previewCreate.isError).toBe(false);
      expect(previewCreate.structuredContent).toMatchObject({
        preview: true,
        applied: false,
      });
      const stalePreviewHash = previewCreate.structuredContent.previewHash as string;
      expect(typeof stalePreviewHash).toBe('string');
      expect(fs.readFileSync(tasksPath, 'utf-8')).toBe(beforePreview);

      // Direct mutation without human confirmation applies cleanly
      const directCreate = await client.callTool('openspec_task_create', {
        change: 'mcp-demo',
        id: '3',
        title: 'Direct task',
        description: 'Added directly without prompt.',
      });
      expect(directCreate.isError).toBe(false);
      expect(directCreate.structuredContent).toMatchObject({
        applied: true,
        changed: true,
      });
      const directOrgId = String(
        (directCreate.structuredContent.details as { orgId: string }).orgId
      );
      expect(fs.readFileSync(tasksPath, 'utf-8')).toContain('* TODO Direct task');

      // Stale previewHash from earlier preview must reject with preview_hash_mismatch
      const diskBeforeStale = fs.readFileSync(tasksPath, 'utf-8');
      const staleApply = await client.callTool('openspec_task_create', {
        change: 'mcp-demo',
        id: '4',
        title: 'Previewed task',
        description: 'Created after preview check.',
        criteria: 'Preview hash check works.',
        previewHash: stalePreviewHash,
      });
      expect(staleApply.isError).toBe(true);
      expect(staleApply.structuredContent).toMatchObject({
        error: { code: 'preview_hash_mismatch' },
      });
      expect(fs.readFileSync(tasksPath, 'utf-8')).toBe(diskBeforeStale);

      // Structural tools: edit, reorder, move, split, remove
      const editRes = await client.callTool('openspec_task_edit', {
        change: 'mcp-demo',
        taskId: `id:${directOrgId}`,
        title: 'Edited direct task',
        custom: [{ title: 'Notes', content: 'Custom MCP note.' }],
      });
      expect(editRes.isError).toBe(false);
      expect(editRes.structuredContent.applied).toBe(true);

      const reorderRes = await client.callTool('openspec_task_reorder', {
        change: 'mcp-demo',
        taskIds: [`id:${directOrgId}`, 'id:t2'],
      });
      expect(reorderRes.isError).toBe(false);

      const moveRes = await client.callTool('openspec_task_move', {
        change: 'mcp-demo',
        taskId: `id:${directOrgId}`,
        after: 'id:t2',
      });
      expect(moveRes.isError).toBe(false);

      const splitPreview = await client.callTool('openspec_task_split', {
        change: 'mcp-demo',
        taskId: `id:${directOrgId}`,
        mode: 'children',
        parts: [
          { id: '3a', title: 'Split part A', criteria: 'Part A passes.' },
          { id: '3b', title: 'Split part B', criteria: 'Part B passes.' },
        ],
        preview: true,
      });
      expect(splitPreview.isError).toBe(false);
      const splitRes = await client.callTool('openspec_task_split', {
        change: 'mcp-demo',
        taskId: `id:${directOrgId}`,
        mode: 'children',
        parts: [
          { id: '3a', title: 'Split part A', criteria: 'Part A passes.' },
          { id: '3b', title: 'Split part B', criteria: 'Part B passes.' },
        ],
        previewHash: splitPreview.structuredContent.previewHash,
      });
      expect(splitRes.isError).toBe(false);
      const [splitAId, splitBId] = (
        splitRes.structuredContent.details as { newTaskIds: string[] }
      ).newTaskIds;

      const removeA = await client.callTool('openspec_task_remove', {
        change: 'mcp-demo',
        taskId: `id:${splitAId}`,
      });
      expect(removeA.isError).toBe(false);
      // Removing the sole remaining child of a parent rejects parent->leaf conversion; removing parent removes subtree cleanly.
      const removeBOnly = await client.callTool('openspec_task_remove', {
        change: 'mcp-demo',
        taskId: `id:${splitBId}`,
      });
      expect(removeBOnly.isError).toBe(true);
      const removeParent = await client.callTool('openspec_task_remove', {
        change: 'mcp-demo',
        taskId: `id:${directOrgId}`,
      });
      expect(removeParent.isError).toBe(false);

      // task_ready returns ready: false cleanly without throwing
      const notReady = await client.callTool('openspec_task_ready', { change: 'mcp-demo' });
      expect(notReady.isError).toBe(false);
      expect(notReady.structuredContent.ready).toBe(false);

      // start -> evidence -> done -> ready -> reopen
      expect(
        (await client.callTool('openspec_task_start', { change: 'mcp-demo', taskId: 'id:t1' })).isError
      ).toBe(false);
      expect(
        (
          await client.callTool('openspec_task_evidence', {
            change: 'mcp-demo',
            taskId: 'id:t1',
            result: 'pass',
            body: 'Verified t1 via unit tests.',
            summary: 't1 passed',
          })
        ).isError
      ).toBe(false);
      expect(
        (await client.callTool('openspec_task_done', { change: 'mcp-demo', taskId: 'id:t1' })).isError
      ).toBe(false);

      expect(
        (await client.callTool('openspec_task_start', { change: 'mcp-demo', taskId: 'id:t2' })).isError
      ).toBe(false);
      expect(
        (
          await client.callTool('openspec_task_evidence', {
            change: 'mcp-demo',
            taskId: 'id:t2',
            result: 'pass',
            body: 'Verified t2 via integration tests.',
            summary: 't2 passed',
          })
        ).isError
      ).toBe(false);
      expect(
        (await client.callTool('openspec_task_done', { change: 'mcp-demo', taskId: 'id:t2' })).isError
      ).toBe(false);
      expect(
        (
          await client.callTool('openspec_task_done', {
            change: 'mcp-demo',
            taskId: 'id:t2',
          })
        ).isError
      ).toBe(false);

      const readyNow = await client.callTool('openspec_task_ready', { change: 'mcp-demo' });
      expect(readyNow.isError).toBe(false);
      expect(readyNow.structuredContent.ready).toBe(true);

      const reopenRes = await client.callTool('openspec_task_reopen', {
        change: 'mcp-demo',
        taskId: 'id:t2',
        reason: 'Follow-up regression check',
      });
      expect(reopenRes.isError).toBe(false);
      expect(reopenRes.structuredContent.applied).toBe(true);

      // Structured CLI errors propagate cleanly
      const dupErr = await client.callTool('openspec_task_create', {
        change: 'mcp-demo',
        id: '1',
        title: 'Duplicate position',
      });
      expect(dupErr.isError).toBe(true);
      expect(dupErr.structuredContent).toMatchObject({
        error: { code: 'position_occupied' },
      });

      const evidenceGate = await client.callTool('openspec_task_done', {
        change: 'mcp-demo',
        taskId: '1',
        preview: true,
      });
      expect(evidenceGate.isError).toBe(false);
      expect(evidenceGate.structuredContent).toMatchObject({
        preview: true, applied: false,
      });

      // Validate change & invalid spec handling
      const validateValid = await client.callTool('openspec_validate', {
        item: 'mcp-demo',
        type: 'change',
        strict: true,
      });
      expect(validateValid.isError).toBe(false);
      expect(validateValid.structuredContent).toMatchObject({
        summary: { totals: { items: 1, passed: 1, failed: 0 } },
      });

      // Write an invalid spec and verify openspec_validate returns structured valid: false
      fs.writeFileSync(
        path.join(projectDir, 'openspec', 'specs', 'sample', 'spec.org'),
        '#+TITLE: sample Specification\n\n* Purpose\nMissing requirements.\n',
        'utf-8'
      );
      const validateInvalid = await client.callTool('openspec_validate', {
        item: 'sample',
        type: 'spec',
        strict: true,
      });
      expect(validateInvalid.isError).toBe(false);
      expect(validateInvalid.structuredContent).toMatchObject({
        summary: { totals: { items: 1, passed: 0, failed: 1 } },
      });
    } finally {
      const exitCode = await client.close();
      expect(exitCode).toBe(0);
    }
  }, 45_000);

  it('forwards runnable and waves to the CLI and returns the CLI wave structure unchanged', async () => {
    fs.writeFileSync(
      tasksPath,
      [
        '#+TITLE: Tasks',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Overlap A',
        ':PROPERTIES:',
        ':ID: wave-a',
        ':FILES: src/a.ts',
        ':RESOURCES: test-db',
        ':ROLE: verifier',
        ':EFFORT: S',
        ':END:',
        '',
        '* TODO Resource B',
        ':PROPERTIES:',
        ':ID: wave-b',
        ':FILES: src/b.ts',
        ':RESOURCES: test-db',
        ':END:',
        '',
        '* TODO Independent C',
        ':PROPERTIES:',
        ':ID: wave-c',
        ':FILES: src/c.ts',
        ':END:',
        '',
        '* TODO Overlap D',
        ':PROPERTIES:',
        ':ID: wave-d',
        ':FILES: src/a.ts',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );
    const change = 'mcp-demo';
    const client = new StdioMcpClient(projectDir, env);
    try {
      await client.request('initialize', { protocolVersion: '2025-03-26' });
      client.notify('notifications/initialized');

      const listRes = await client.request('tools/list');
      const tools = (
        listRes.result as {
          tools: Array<{
            name: string;
            inputSchema: { properties: Record<string, unknown>; required?: string[] };
          }>;
        }
      ).tools;
      const nextTool = tools.find((tool) => tool.name === 'openspec_task_next');
      expect(nextTool).toBeDefined();
      expect(nextTool!.inputSchema.properties).toMatchObject({
        runnable: expect.objectContaining({ type: 'boolean' }),
        waves: expect.objectContaining({ type: 'boolean' }),
      });
      expect(nextTool!.inputSchema.required ?? []).not.toContain('runnable');
      expect(nextTool!.inputSchema.required ?? []).not.toContain('waves');

      const toolRes = await client.callTool('openspec_task_next', {
        change,
        runnable: true,
        waves: true,
      });
      expect(toolRes.isError).toBe(false);
      const waves = toolRes.structuredContent.waves as Array<{
        index: number;
        tasks: Array<Record<string, unknown>>;
      }>;
      expect(waves.map((wave) => wave.tasks.map((task) => task.id))).toEqual([
        ['wave-a'],
        ['wave-b', 'wave-c', 'wave-d'],
      ]);
      const waveOf = (id: string) =>
        waves.findIndex((wave) => wave.tasks.some((task) => task.id === id));
      // Overlapping :FILES: and a shared :RESOURCES: name must land in separate waves.
      expect(waveOf('wave-a')).not.toBe(waveOf('wave-b'));
      expect(waveOf('wave-a')).not.toBe(waveOf('wave-d'));
      expect(waveOf('wave-b')).toBe(waveOf('wave-d'));
      expect(waves[0]!.tasks[0]).toMatchObject({
        id: 'wave-a',
        state: 'TODO',
        files: ['src/a.ts'],
        resources: ['test-db'],
        taskRole: 'verifier',
        effort: 'S',
      });
      expect(waves[0]!.tasks[0]).not.toHaveProperty('roleContract');

      // Byte-for-byte identical to a direct CLI invocation: the server never
      // re-derives, sorts, or filters the wave structure.
      const direct = await runCLI(
        ['task', 'next', '--change', change, '--runnable', '--waves', '--json'],
        { cwd: projectDir, env }
      );
      expect(direct.exitCode).toBe(0);
      expect(JSON.parse(direct.stdout)).toEqual(toolRes.structuredContent);

      const listed = await client.callTool('openspec_task_show', { change, taskId: 'id:wave-a', sections: ['all'] });
      expect(listed.isError).toBe(false);
      const hintedTask = listed.structuredContent.task as Record<string, unknown>;
      expect(hintedTask).toMatchObject({ id: 'wave-a' });
      expect(listed.structuredContent).not.toHaveProperty('roleContract');
    } finally {
      expect(await client.close()).toBe(0);
    }
  }, 45_000);

  it('returns the CLI rejection for waves without runnable as a structured tool error', async () => {
    const before = fs.readFileSync(tasksPath, 'utf-8');
    const change = 'mcp-demo';
    const client = new StdioMcpClient(projectDir, env);
    try {
      await client.request('initialize', { protocolVersion: '2025-03-26' });
      client.notify('notifications/initialized');

      const toolRes = await client.callTool('openspec_task_next', { change, waves: true });
      expect(toolRes.isError).toBe(true);

      // The same arguments against the CLI directly must produce the same
      // code and message: the host never retries with different arguments.
      const direct = await runCLI(['task', 'next', '--change', change, '--waves', '--json'], {
        cwd: projectDir,
        env,
      });
      expect(direct.exitCode).not.toBe(0);
      let directStatus: { code?: string; message?: string } | undefined;
      try {
        directStatus = (
          JSON.parse(direct.stdout) as { status?: Array<{ code?: string; message?: string }> }
        ).status?.[0];
      } catch {
        directStatus = undefined;
      }
      const error = toolRes.structuredContent.error as { code?: string; message?: string };
      expect(typeof error.code).toBe('string');
      expect(error.code!.length).toBeGreaterThan(0);
      if (directStatus?.code !== undefined && directStatus.message !== undefined) {
        expect(error).toMatchObject({ code: directStatus.code, message: directStatus.message });
      } else {
        expect(error).toMatchObject({
          code: 'cli_execution_failed',
          message: direct.stderr.trim(),
        });
      }
      expect(fs.readFileSync(tasksPath, 'utf-8')).toBe(before);
    } finally {
      expect(await client.close()).toBe(0);
    }
  }, 30_000);

  it('supports explicit cwd and registered --store resolution from outside the store directory', async () => {
    const storeRoot = path.join(tempDir, 'registered-store');
    const outsideCwd = path.join(tempDir, 'outside-cwd');
    fs.mkdirSync(outsideCwd, { recursive: true });
    const storeTasksPath = createOrgProject(storeRoot);

    const prevXdgConfig = process.env.XDG_CONFIG_HOME;
    const prevXdgData = process.env.XDG_DATA_HOME;
    process.env.XDG_CONFIG_HOME = env.XDG_CONFIG_HOME;
    process.env.XDG_DATA_HOME = env.XDG_DATA_HOME;
    try {
      await registerStore({
        id: 'team-store',
        localPath: storeRoot,
        globalDataDir: getGlobalDataDir(),
      });
    } finally {
      if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = prevXdgConfig;
      if (prevXdgData === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = prevXdgData;
    }

    // Sanity check CLI store resolution works under the same isolated env
    const cliCheck = await runCLI(['task', 'list', '--change', 'mcp-demo', '--store', 'team-store', '--json'], {
      cwd: outsideCwd,
      env,
    });
    expect(cliCheck.exitCode).toBe(0);

    const client = new StdioMcpClient(outsideCwd, env);
    try {
      await client.request('initialize', { protocolVersion: '2025-03-26' });
      client.notify('notifications/initialized');

      const storeList = await client.callTool('openspec_task_list', {
        change: 'mcp-demo',
        store: 'team-store',
      });
      expect(storeList.isError).toBe(false);
      expect((storeList.structuredContent.tasks as Array<{ id: string }>).map((t) => t.id)).toEqual([
        't1',
        't2',
      ]);

      const storeCreate = await client.callTool('openspec_task_create', {
        change: 'mcp-demo',
        store: 'team-store',
        id: '3',
        title: 'Store task',
        criteria: 'Created via store flag.',
      });
      expect(storeCreate.isError).toBe(false);
      expect(fs.readFileSync(storeTasksPath, 'utf-8')).toContain('* TODO Store task');

      const cwdList = await client.callTool('openspec_task_list', {
        change: 'mcp-demo',
        cwd: projectDir,
      });
      expect(cwdList.isError).toBe(false);
      expect((cwdList.structuredContent.tasks as Array<{ id: string }>).map((t) => t.id)).toEqual([
        't1',
        't2',
      ]);

      // Retired worktree and workspace tools must be rejected as unknown MCP tools.
      for (const retiredTool of ['openspec_worktree_list', 'openspec_worktree_lease', 'openspec_workspace']) {
        const retired = await client.request('tools/call', {
          name: retiredTool,
          arguments: { cwd: projectDir },
        });
        expect(retired.error?.code).toBe(-32602);
      }
    } finally {
      const exitCode = await client.close();
      expect(exitCode).toBe(0);
    }
  }, 30_000);
});
