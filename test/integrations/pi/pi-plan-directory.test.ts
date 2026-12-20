import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderPiExtensionFiles } from '../../../src/integrations/pi/index.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

interface DirContext {
  cwd?: string;
  ui?: {
    notify?: (message: string, level?: 'info' | 'warning' | 'error') => void;
    setStatus?: (key: string, text: string | undefined) => void;
    setWidget?: (key: string, lines: string[] | undefined) => void;
    confirm?: (title: string, message: string) => Promise<boolean>;
  };
  sessionManager?: { getEntries?: () => unknown };
}

interface DirToolDefinition {
  name: string;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: DirContext
  ) => Promise<{ content: Array<{ type: string; text: string }> }>;
}

interface DirModule {
  default: (pi: Record<string, unknown>) => void;
  resolveCurrentPlanDir: (cwd: string) => string | undefined;
  renderPlanWidgetLines: (cwd: string) => string[];
}

interface HostState {
  tools: Map<string, DirToolDefinition>;
  commands: Map<string, { handler: (args?: unknown, ctx?: DirContext) => Promise<void> }>;
  hooks: Array<{ event: string; handler: (event: Record<string, unknown>, ctx?: DirContext) => unknown }>;
  entries: Array<Record<string, unknown>>;
  activeTools: string[];
  notifications: string[];
  widgets: Map<string, string[] | undefined>;
  confirmCalls: Array<{ title: string; message: string }>;
  sentMessages: Array<{ content: string; options?: unknown }>;
}

function createHost(): HostState {
  return {
    tools: new Map(),
    commands: new Map(),
    hooks: [],
    entries: [],
    activeTools: ['bash', 'read', 'edit', 'write'],
    notifications: [],
    widgets: new Map(),
    confirmCalls: [],
    sentMessages: [],
  };
}

function install(mod: DirModule, state: HostState): void {
  mod.default({
    registerTool: (tool: DirToolDefinition) => state.tools.set(tool.name, tool),
    registerCommand: (
      name: string,
      def: { handler: (args?: unknown, ctx?: DirContext) => Promise<void> }
    ) => state.commands.set(name, def),
    on: (event: string, handler: (event: Record<string, unknown>, ctx?: DirContext) => unknown) =>
      state.hooks.push({ event, handler }),
    appendEntry: (customType: string, data: unknown) =>
      state.entries.push({ type: 'custom', customType, data }),
    getActiveTools: () => state.activeTools.slice(),
    setActiveTools: (next: string[]) => state.activeTools.splice(0, state.activeTools.length, ...next),
    sendUserMessage: (content: string, options?: unknown) => state.sentMessages.push({ content, options }),
  });
}

function makeCtx(state: HostState, cwd: string, confirmResult = false): DirContext {
  return {
    cwd,
    ui: {
      notify: (message) => state.notifications.push(message),
      setStatus: () => undefined,
      setWidget: (key, lines) => state.widgets.set(key, lines),
      confirm: async (title, message) => {
        state.confirmCalls.push({ title, message });
        return confirmResult;
      },
    },
    sessionManager: { getEntries: () => state.entries },
  };
}

async function emit(
  state: HostState,
  eventName: string,
  event: Record<string, unknown>,
  ctx: DirContext
): Promise<unknown> {
  for (const hook of state.hooks) {
    if (hook.event !== eventName) continue;
    const result = await hook.handler(event, ctx);
    if (result !== undefined) return result;
  }
  return undefined;
}

describe('pi plan directory', () => {
  let tempDir: string;
  let projectRoot: string;
  let mod: DirModule;

  beforeEach(async () => {
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-pi-plan-dir-')));
    projectRoot = path.join(tempDir, 'project');
    fs.mkdirSync(path.join(projectRoot, 'openspec'), { recursive: true });
    const files = renderPiExtensionFiles();
    for (const file of files) {
      const target = path.join(tempDir, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content, 'utf-8');
    }
    mod = (await import(pathToFileURL(path.join(tempDir, files[0].path)).href)) as DirModule;
  });

  afterEach(() => {
    cleanupTempPath(tempDir);
  });

  it('creates default and named plan directories without overwriting history', async () => {
    const state = createHost();
    install(mod, state);
    const ctx = makeCtx(state, projectRoot);
    const plan = state.commands.get('plan')!;

    await plan.handler(undefined, ctx);
    const firstDir = mod.resolveCurrentPlanDir(projectRoot)!;
    expect(path.basename(firstDir)).toMatch(/^\d{4}-\d{2}-\d{2}-plan$/);
    expect(fs.existsSync(path.join(firstDir, 'plan.md'))).toBe(true);
    expect(fs.existsSync(path.join(firstDir, 'todo.md'))).toBe(true);
    fs.appendFileSync(path.join(firstDir, 'plan.md'), 'keep-me\n', 'utf-8');

    await plan.handler('pi-widget', ctx);
    const secondDir = mod.resolveCurrentPlanDir(projectRoot)!;
    expect(path.basename(secondDir)).toMatch(/^\d{4}-\d{2}-\d{2}-pi-widget$/);
    expect(fs.readFileSync(path.join(firstDir, 'plan.md'), 'utf-8')).toContain('keep-me');

    await plan.handler(undefined, ctx);
    expect(state.widgets.get('openspec-plan')).toBeUndefined();
    expect(state.notifications.at(-1)).toContain('清单为空');

    await plan.handler(undefined, ctx);
    expect(mod.resolveCurrentPlanDir(projectRoot)).toBe(secondDir);
    expect(state.widgets.get('openspec-plan')).toBeDefined();
  });

  it('refreshes widget on todo tool calls and plan file edits', async () => {
    const state = createHost();
    install(mod, state);
    const ctx = makeCtx(state, projectRoot);
    await state.commands.get('plan')!.handler('ui-check', ctx);

    const todo = state.tools.get('todo')!;
    await todo.execute('t1', { action: 'add', text: '实现 widget' }, undefined, undefined, ctx);
    await todo.execute('t2', { action: 'add', text: '补测试' }, undefined, undefined, ctx);
    await todo.execute('t3', { action: 'toggle', id: 1 }, undefined, undefined, ctx);

    const dir = mod.resolveCurrentPlanDir(projectRoot)!;
    const todoContent = fs.readFileSync(path.join(dir, 'todo.md'), 'utf-8');
    expect(todoContent).toContain('- [x] 实现 widget');
    expect(todoContent).toContain('- [ ] 补测试');

    const widget = state.widgets.get('openspec-plan')!;
    expect(widget.some((line) => line.includes('☑ 1. 实现 widget'))).toBe(true);
    expect(widget.some((line) => line.includes('☐ 2. 补测试'))).toBe(true);

    const planFile = path.join(dir, 'plan.md');
    fs.writeFileSync(
      planFile,
      [
        '#+TITLE: UI Check',
        '',
        '## 目标',
        '挂在输入框上方',
        '',
        '## 清单',
        '- [ ] 自动同步 A',
        '- [x] 自动同步 B',
        '',
        '## 开放问题',
        'q1',
        'q2',
        'q3',
        'q4',
      ].join('\n'),
      'utf-8'
    );
    await emit(state, 'tool_result', { toolName: 'write', input: { path: planFile } }, ctx);
    const updated = state.widgets.get('openspec-plan')!;
    expect(updated[0]).toContain('UI Check');
    expect(updated.some((line) => line.includes('☐ 1. 自动同步 A'))).toBe(true);
    expect(updated.some((line) => line.includes('☑ 2. 自动同步 B'))).toBe(true);
    expect(updated.filter((line) => line.trim().startsWith('q'))).toHaveLength(3);
    expect(fs.readFileSync(path.join(dir, 'todo.md'), 'utf-8')).toContain('- [ ] 自动同步 A');

    const todosCmd = state.commands.get('todos')!;
    await todosCmd.handler(undefined, ctx);
    expect(state.widgets.get('openspec-plan')).toBeUndefined();
    await todosCmd.handler(undefined, ctx);
    expect(state.widgets.get('openspec-plan')).toBeDefined();
  });

  it('asks for confirmation before injecting follow-up execution on exit', async () => {
    const state = createHost();
    install(mod, state);
    const plan = state.commands.get('plan')!;
    const enterCtx = makeCtx(state, projectRoot, true);
    await plan.handler('exec-flow', enterCtx);

    const todo = state.tools.get('todo')!;
    await todo.execute('t1', { action: 'add', text: 'step A' }, undefined, undefined, enterCtx);
    await todo.execute('t2', { action: 'add', text: 'step B' }, undefined, undefined, enterCtx);

    await plan.handler(undefined, makeCtx(state, projectRoot, false));
    expect(state.confirmCalls).toHaveLength(1);
    expect(state.confirmCalls[0].title).toContain('2');
    expect(state.sentMessages).toHaveLength(0);

    await plan.handler(undefined, enterCtx);
    await plan.handler(undefined, makeCtx(state, projectRoot, true));
    expect(state.confirmCalls).toHaveLength(2);
    expect(state.sentMessages).toHaveLength(1);
    expect(state.sentMessages[0].content).toContain('todo.md');
  });

  it('prompts for confirmation on non-allowlisted scripts while hard-blocking redirects', async () => {
    const state = createHost();
    install(mod, state);
    await state.commands.get('plan')!.handler(undefined, makeCtx(state, projectRoot));

    const denied = await emit(
      state,
      'tool_call',
      { toolName: 'bash', input: { command: 'python3 -c "print(1)"' } },
      makeCtx(state, projectRoot, false)
    );
    expect(denied).toMatchObject({ block: true });
    expect(state.confirmCalls).toHaveLength(1);

    const allowed = await emit(
      state,
      'tool_call',
      { toolName: 'bash', input: { command: 'python3 -c "print(1)"' } },
      makeCtx(state, projectRoot, true)
    );
    expect(allowed).toBeUndefined();
    expect(state.confirmCalls).toHaveLength(2);

    const hardBlocked = await emit(
      state,
      'tool_call',
      { toolName: 'bash', input: { command: 'echo x > a.txt' } },
      makeCtx(state, projectRoot, true)
    );
    expect(hardBlocked).toMatchObject({ block: true });
    expect(state.confirmCalls).toHaveLength(2);
  });
});
