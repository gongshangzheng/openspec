import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderPiExtensionFiles } from '../../../src/integrations/pi/index.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

interface PlanExtensionContext {
  cwd?: string;
  ui?: {
    notify?: (message: string, level?: 'info' | 'warning' | 'error') => void;
    setStatus?: (key: string, text: string | undefined) => void;
    select?: (title: string, options: string[]) => Promise<string | undefined>;
    input?: (title: string, placeholder?: string) => Promise<string | undefined>;
    editor?: (title: string, prefilled?: string) => Promise<string | undefined>;
  };
  sessionManager?: { getEntries?: () => unknown };
}

interface PlanToolDefinition {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: PlanExtensionContext
  ) => Promise<{ content: Array<{ type: string; text: string }>; details?: unknown }>;
}

interface PlanToolCallResult {
  block: boolean;
  reason: string;
}

interface PlanExtensionModule {
  isWritablePlanPath: (target: string, cwd: string) => boolean;
  isAllowedPlanCommand: (command: string) => boolean;
  default: (pi: Record<string, unknown>) => void;
}

interface PlanEventHook {
  event: string;
  handler: (event: Record<string, unknown>, ctx?: PlanExtensionContext) => unknown;
}

interface PlanCommandDefinition {
  handler: (args?: unknown, ctx?: PlanExtensionContext) => Promise<void>;
}

interface PlanHostState {
  hooks: PlanEventHook[];
  tools: Map<string, PlanToolDefinition>;
  commands: Map<string, PlanCommandDefinition>;
  entries: Array<Record<string, unknown>>;
  statuses: Array<string | undefined>;
  notifications: Array<string | undefined>;
  activeTools: string[];
}

function createPlanHost(activeTools: string[]): PlanHostState {
  return {
    hooks: [],
    tools: new Map(),
    commands: new Map(),
    entries: [],
    statuses: [],
    notifications: [],
    activeTools,
  };
}

function installPlanHost(
  module: PlanExtensionModule,
  state: PlanHostState,
  registeredTools?: string[]
): void {
  module.default({
    registerTool: (tool: PlanToolDefinition) => {
      state.tools.set(tool.name, tool);
    },
    registerCommand: (name: string, definition: PlanCommandDefinition) => {
      state.commands.set(name, definition);
    },
    on: (event: string, handler: PlanEventHook['handler']) => {
      state.hooks.push({ event, handler });
    },
    appendEntry: (customType: string, data: unknown) => {
      state.entries.push({ type: 'custom', customType, data });
    },
    getActiveTools: () => state.activeTools.slice(),
    setActiveTools: (next: string[]) => {
      const usable =
        registeredTools === undefined
          ? next
          : next.filter((name) => registeredTools.indexOf(name) !== -1);
      state.activeTools.splice(0, state.activeTools.length, ...usable);
    },
  });
}

interface PlanDialogAnswers {
  select?: string;
  input?: string;
  editor?: string;
  confirm?: boolean;
}

function createPlanContext(
  state: PlanHostState,
  cwd: string,
  answers: PlanDialogAnswers = {}
): PlanExtensionContext {
  return {
    cwd,
    ui: {
      notify: (message) => state.notifications.push(message),
      setStatus: (_key, text) => state.statuses.push(text),
      select: async () => answers.select,
      input: async () => answers.input,
      editor: async () => answers.editor,
      confirm: async () => answers.confirm ?? false,
    },
    sessionManager: { getEntries: () => state.entries },
  };
}

async function callToolCallHooks(
  state: PlanHostState,
  ctx: PlanExtensionContext,
  toolName: string,
  input: Record<string, unknown>
): Promise<PlanToolCallResult | undefined> {
  for (const hook of state.hooks) {
    if (hook.event !== 'tool_call') continue;
    const result = await hook.handler({ toolCallId: 'call-1', toolName, input }, ctx);
    if (result !== undefined) return result as PlanToolCallResult;
  }
  return undefined;
}

async function callSessionStartHooks(state: PlanHostState, ctx: PlanExtensionContext): Promise<void> {
  for (const hook of state.hooks) {
    if (hook.event !== 'session_start') continue;
    await hook.handler({}, ctx);
  }
}

describe('pi plan mode', () => {
  let tempDir: string;
  let projectRoot: string;
  let module: PlanExtensionModule;
  const savedEnv = { ...process.env };

  beforeEach(async () => {
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-pi-plan-')));
    projectRoot = path.join(tempDir, 'project');
    fs.mkdirSync(path.join(projectRoot, 'openspec', 'changes', 'add-x'), { recursive: true });
    const files = renderPiExtensionFiles();
    for (const file of files) {
      const target = path.join(tempDir, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content, 'utf-8');
    }
    module = (await import(pathToFileURL(path.join(tempDir, files[0].path)).href)) as PlanExtensionModule;
    // The harness probe must not depend on an installed CLI outside this test.
    process.env.OPENSPEC_BIN = path.join(tempDir, 'missing-openspec-cli');
    delete process.env.OPENSPEC_CLI_ARGS;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    cleanupTempPath(tempDir);
  });

  it('allows writes only under openspec/ on both path bases', () => {
    expect(
      module.isWritablePlanPath(path.join('openspec', 'changes', 'add-x', 'proposal.org'), projectRoot)
    ).toBe(true);
    expect(
      module.isWritablePlanPath(
        path.join(projectRoot, 'openspec', 'specs', 'pi-host-adapter', 'spec.org'),
        projectRoot
      )
    ).toBe(true);
    expect(module.isWritablePlanPath('src/main.go', projectRoot)).toBe(false);
    expect(module.isWritablePlanPath(path.join(projectRoot, 'src', 'main.go'), projectRoot)).toBe(false);
    expect(module.isWritablePlanPath(path.join('..', 'openspec', 'x.org'), projectRoot)).toBe(false);
    expect(module.isWritablePlanPath('openspec', projectRoot)).toBe(false);
  });

  it('allows only read-only shell commands and blocks writes', () => {
    expect(module.isAllowedPlanCommand('rg -n foo src')).toBe(true);
    expect(module.isAllowedPlanCommand('cat README.md | head -5')).toBe(true);
    expect(module.isAllowedPlanCommand('rg foo | head -5')).toBe(true);
    expect(module.isAllowedPlanCommand('git status && git diff')).toBe(true);
    expect(module.isAllowedPlanCommand('git log --oneline; wc -l')).toBe(true);
    expect(module.isAllowedPlanCommand('openspec list --json')).toBe(true);
    expect(module.isAllowedPlanCommand('openspec new change x')).toBe(true);
    expect(module.isAllowedPlanCommand('openspec task next --change pi-plan-mode')).toBe(true);
    expect(module.isAllowedPlanCommand('torcho get abc --json')).toBe(true);
    expect(module.isAllowedPlanCommand('torcho delegate . change leaf --accept "true" -- sh')).toBe(true);
    expect(module.isAllowedPlanCommand('torcho decide abc accept --reason ok')).toBe(true);
    expect(module.isAllowedPlanCommand('myconf check-all')).toBe(true);
    expect(module.isAllowedPlanCommand('python3 -c "print(1)"')).toBe(false);
    expect(module.isAllowedPlanCommand('cat foo > file.txt')).toBe(false);
    expect(module.isAllowedPlanCommand('sed -i s/a/b/ file.ts')).toBe(false);
    expect(module.isAllowedPlanCommand('rg foo | tee out.txt')).toBe(false);
    expect(module.isAllowedPlanCommand('git commit -m x')).toBe(false);
    expect(module.isAllowedPlanCommand('npm install')).toBe(false);
    expect(module.isAllowedPlanCommand('openspec init --tools pi')).toBe(false);
    expect(module.isAllowedPlanCommand('rg foo && rm -rf openspec')).toBe(false);
  });

  it('toggles plan mode, persists the entry, gates writes and shells, and restores on session start', async () => {
    const state = createPlanHost(['bash', 'read', 'edit', 'write']);
    installPlanHost(module, state);
    const ctx = createPlanContext(state, projectRoot);

    const planCommand = state.commands.get('plan');
    expect(planCommand).toBeDefined();

    await planCommand!.handler(undefined, ctx);
    expect(state.activeTools).toEqual(['bash', 'read', 'edit', 'write', 'openspec_plan_ask', 'openspec_plan_todo']);
    expect(state.statuses.at(-1)).toBe('📋 plan');
    expect(state.notifications.at(-1)).toMatch(/openspec\/ is writable/);
    expect(state.entries.at(-1)).toMatchObject({
      customType: 'openspec-plan-mode',
      data: { enabled: true },
    });

    expect(
      await callToolCallHooks(
        state,
        ctx,
        'write',
        { path: path.join('openspec', 'changes', 'add-x', 'proposal.org'), content: 'x' }
      )
    ).toBeUndefined();
    const blockedWrite = await callToolCallHooks(state, ctx, 'write', {
      path: path.join('src', 'main.go'),
      content: 'x',
    });
    expect(blockedWrite).toMatchObject({ block: true });
    expect(blockedWrite!.reason).toMatch(/only paths under openspec\//);
    const blockedEdit = await callToolCallHooks(state, ctx, 'edit', {
      path: path.join(projectRoot, 'src', 'main.go'),
    });
    expect(blockedEdit).toMatchObject({ block: true });
    expect(
      await callToolCallHooks(state, ctx, 'bash', { command: 'rg foo src' })
    ).toBeUndefined();
    const blockedShell = await callToolCallHooks(state, ctx, 'bash', { command: 'rm -rf openspec' });
    expect(blockedShell).toMatchObject({ block: true });
    expect(blockedShell!.reason).toMatch(/may write/);
    expect(
      await callToolCallHooks(state, ctx, 'job_start', { command: 'git log -1' })
    ).toBeUndefined();
    expect(
      await callToolCallHooks(state, ctx, 'job_start', { command: 'openspec init --tools pi' })
    ).toMatchObject({ block: true });

    await planCommand!.handler(undefined, ctx);
    expect(state.activeTools).toEqual(['bash', 'read', 'edit', 'write']);
    expect(state.statuses.at(-1)).toBeUndefined();
    expect(
      await callToolCallHooks(state, ctx, 'write', {
        path: path.join('src', 'main.go'),
        content: 'x',
      })
    ).toBeUndefined();
    expect(
      await callToolCallHooks(state, ctx, 'bash', { command: 'rm -rf openspec' })
    ).toBeUndefined();
  });

  it('creates and switches to a named plan directory when /plan receives a slug', async () => {
    const state = createPlanHost(['bash', 'read', 'edit', 'write']);
    installPlanHost(module, state);
    const ctx = createPlanContext(state, projectRoot);
    const planCommand = state.commands.get('plan')!;

    await planCommand.handler('pi-widget', ctx);
    expect(state.activeTools).toEqual(['bash', 'read', 'edit', 'write', 'openspec_plan_ask', 'openspec_plan_todo']);
    expect(state.statuses.at(-1)).toBe('📋 plan');
    expect(state.entries.at(-1)).toMatchObject({ customType: 'openspec-plan-mode', data: { enabled: true } });
    const current = fs.readFileSync(path.join(projectRoot, 'openspec', 'plans', 'current.md'), 'utf-8').trim();
    expect(current).toMatch(/^\d{4}-\d{2}-\d{2}-pi-widget$/);
    expect(fs.existsSync(path.join(projectRoot, 'openspec', 'plans', current, 'plan.md'))).toBe(true);
    expect(fs.existsSync(path.join(projectRoot, 'openspec', 'plans', current, 'todo.md'))).toBe(true);
  });

  it('restores plan mode from the latest session entry', async () => {
    const state = createPlanHost(['bash', 'read', 'edit', 'write']);
    installPlanHost(module, state);
    const ctx = createPlanContext(state, projectRoot);

    await callSessionStartHooks(state, ctx);
    expect(
      await callToolCallHooks(state, ctx, 'write', { path: 'src/main.go', content: 'x' })
    ).toBeUndefined();

    state.entries.push(
      { type: 'custom', customType: 'openspec-plan-mode', data: { enabled: true } },
      { type: 'custom', customType: 'openspec-plan-mode', data: { enabled: false } }
    );

    await callSessionStartHooks(state, ctx);
    expect(state.activeTools).toEqual(['bash', 'read', 'edit', 'write']);
    expect(
      await callToolCallHooks(state, ctx, 'write', { path: 'src/main.go', content: 'x' })
    ).toBeUndefined();

    state.entries.push({
      type: 'custom',
      customType: 'openspec-plan-mode',
      data: { enabled: true },
    });
    await callSessionStartHooks(state, ctx);
    expect(state.activeTools).toEqual(['bash', 'read', 'edit', 'write', 'openspec_plan_ask', 'openspec_plan_todo']);
    expect(
      await callToolCallHooks(state, ctx, 'write', { path: 'src/main.go', content: 'x' })
    ).toMatchObject({ block: true });
  });

  it('keeps toggling when the host does not register the discussion tool', async () => {
    const state = createPlanHost(['bash', 'read', 'edit', 'write']);
    installPlanHost(module, state, ['bash', 'read', 'edit', 'write']);
    const ctx = createPlanContext(state, projectRoot);
    const planCommand = state.commands.get('plan')!;

    await planCommand.handler(undefined, ctx);
    expect(state.activeTools).toEqual(['bash', 'read', 'edit', 'write']);
    expect(state.statuses.at(-1)).toBe('📋 plan');
    expect(state.entries.at(-1)).toMatchObject({ data: { enabled: true } });

    await planCommand.handler(undefined, ctx);
    expect(state.activeTools).toEqual(['bash', 'read', 'edit', 'write']);
    expect(state.statuses.at(-1)).toBeUndefined();
    expect(state.entries.at(-1)).toMatchObject({ data: { enabled: false } });
  });

  it('registers the plan question tool with a pure JSON schema contract', () => {
    const state = createPlanHost(['bash', 'read']);
    installPlanHost(module, state, ['bash', 'read', 'openspec_plan_ask']);
    const tool = state.tools.get('openspec_plan_ask');
    expect(tool).toBeDefined();
    expect(tool!.parameters).toMatchObject({
      type: 'object',
      required: ['question', 'options'],
      properties: {
        question: { type: 'string' },
        options: { type: 'array', minItems: 2 },
        recommended: { type: 'string' },
        multiple: { type: 'boolean' },
        allowOther: { type: 'boolean' },
      },
    });
    const generated = renderPiExtensionFiles()
      .map((file) => file.content)
      .join('');
    expect(generated).not.toContain('@earendil-works/pi-coding-agent');
    expect(generated).not.toContain('pi-tui');
  });

  it('adds the question tool inside plan mode, removes it on exit, and blocks its calls outside', async () => {
    const state = createPlanHost(['bash', 'read', 'edit', 'write']);
    installPlanHost(module, state, ['bash', 'read', 'edit', 'write', 'openspec_plan_ask']);
    const ctx = createPlanContext(state, projectRoot);
    const planCommand = state.commands.get('plan')!;
    const ask = { question: 'Which change?', options: ['add-x', 'add-y'] };

    const blockedOutside = await callToolCallHooks(state, ctx, 'openspec_plan_ask', ask);
    expect(blockedOutside).toMatchObject({ block: true });
    expect(blockedOutside!.reason).toMatch(/only available inside plan mode/);

    await planCommand.handler(undefined, ctx);
    expect(state.activeTools).toEqual(['bash', 'read', 'edit', 'write', 'openspec_plan_ask']);
    expect(
      await callToolCallHooks(state, ctx, 'openspec_plan_ask', ask)
    ).toBeUndefined();

    await planCommand.handler(undefined, ctx);
    expect(state.activeTools).toEqual(['bash', 'read', 'edit', 'write']);
    const blockedAfterExit = await callToolCallHooks(state, ctx, 'openspec_plan_ask', ask);
    expect(blockedAfterExit).toMatchObject({ block: true });
    expect(blockedAfterExit!.reason).toMatch(/only available inside plan mode/);
  });

  it('returns the user answer and the recommendation verdict from the host dialogs', async () => {
    const state = createPlanHost(['bash', 'openspec_plan_ask']);
    installPlanHost(module, state, ['bash', 'openspec_plan_ask']);
    await state.commands.get('plan')!.handler(undefined, createPlanContext(state, projectRoot));
    const tool = state.tools.get('openspec_plan_ask')!;
    const ask = { question: 'Ship it?', options: ['ship', 'hold'], recommended: 'ship' };

    const adopted = await tool.execute(
      'call-adopted',
      ask,
      undefined,
      undefined,
      createPlanContext(state, projectRoot, { select: 'ship' })
    );
    expect(adopted.content[0].text).toContain('Answer: ship');
    expect(adopted.content[0].text).toContain('Recommendation adopted: yes');

    const overridden = await tool.execute(
      'call-overridden',
      ask,
      undefined,
      undefined,
      createPlanContext(state, projectRoot, { select: 'hold' })
    );
    expect(overridden.content[0].text).toContain('Answer: hold');
    expect(overridden.content[0].text).toContain('Recommendation adopted: no');
    expect(overridden.content[0].text).toContain('The user chose another answer.');

    const written = await tool.execute(
      'call-written',
      ask,
      undefined,
      undefined,
      createPlanContext(state, projectRoot, {
        select: 'Other (write your own answer)',
        input: 'stage it first',
      })
    );
    expect(written.content[0].text).toContain('Answer: stage it first');

    const multiple = await tool.execute(
      'call-multiple',
      { question: 'Which parts?', options: ['docs', 'specs', 'tests'], multiple: true },
      undefined,
      undefined,
      createPlanContext(state, projectRoot, { editor: '1, 3' + String.fromCharCode(10) + 'release notes' })
    );
    expect(multiple.content[0].text).toContain('Answer: docs; tests; release notes');
    expect(multiple.content[0].text).toContain('Recommendation adopted: n/a');
  });
});
