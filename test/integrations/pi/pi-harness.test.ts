import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getGlobalDataDir } from '../../../src/core/index.js';
import { registerStore } from '../../helpers/store-registration.js';
import { renderPiExtensionFiles } from '../../../src/integrations/pi/index.js';
import { ensureCliBuilt, runCLI } from '../../helpers/run-cli.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

const PLANNING_REMINDER =
  'torcho-spec change documents are living: update proposal, design, specs, or tasks as facts change, then continue.';
const EXECUTION_REMINDER =
  'torcho-spec change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, or tasks to keep them aligned with the work.';
const VERIFY_REMINDER =
  'torcho-spec change documents and tasks are living: when verification finds a mismatch or new constraint, update the change and re-verify before archiving.';

type HarnessHandler = (
  event: Record<string, unknown>,
  ctx?: Record<string, unknown>
) => unknown | Promise<unknown>;

interface LoadedHarness {
  handlers: Map<string, HarnessHandler[]>;
  commands: string[];
  entries: Array<{ type: string; customType: string; data: unknown }>;
  sentMessages: unknown[];
  sentUserMessages: unknown[];
}

async function loadHarness(extensionPath: string): Promise<LoadedHarness> {
  const mod = (await import(pathToFileURL(extensionPath).href)) as {
    default: (pi: Record<string, unknown>) => void;
  };
  const handlers = new Map<string, HarnessHandler[]>();
  const commands: string[] = [];
  const entries: Array<{ type: string; customType: string; data: unknown }> = [];
  const sentMessages: unknown[] = [];
  const sentUserMessages: unknown[] = [];
  mod.default({
    registerTool() {
      return undefined;
    },
    registerCommand(name: string) {
      commands.push(name);
    },
    on(event: string, handler: HarnessHandler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {
        const current = handlers.get(event) ?? [];
        const index = current.indexOf(handler);
        if (index !== -1) current.splice(index, 1);
      };
    },
    appendEntry(customType: string, data?: unknown) {
      entries.push({ type: 'custom', customType, data });
    },
    sendMessage(message: unknown) {
      sentMessages.push(message);
    },
    sendUserMessage(content: unknown) {
      sentUserMessages.push(content);
    },
  });
  return { handlers, commands, entries, sentMessages, sentUserMessages };
}

async function emit(
  harness: LoadedHarness,
  eventName: string,
  payload: Record<string, unknown>,
  ctx?: Record<string, unknown>
): Promise<unknown> {
  const handlers = harness.handlers.get(eventName) ?? [];
  let result: unknown;
  for (const handler of handlers) {
    const next = await handler(payload, ctx);
    if (next !== undefined) result = next;
  }
  return result;
}

function writeExtension(projectDir: string): string {
  const files = renderPiExtensionFiles();
  for (const file of files) {
    const target = path.join(projectDir, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content, 'utf-8');
  }
  return path.join(projectDir, files[0].path);
}

function createProject(name: string): string {
  const projectDir = path.join(tempDir, name);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'openspec', 'specs'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'openspec', 'changes', 'archive'), { recursive: true });
  fs.symlinkSync(path.join(projectDir, 'openspec'), path.join(projectDir, 'tspec'), 'junction');
  fs.writeFileSync(path.join(projectDir, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  return projectDir;
}

function createChange(projectDir: string, name: string): string {
  const changeDir = path.join(projectDir, 'openspec', 'changes', name);
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  return changeDir;
}

function writePlanningArtifacts(changeDir: string, options: { proposal?: boolean; specs?: boolean; design?: boolean } = {}): void {
  if (options.proposal !== false) {
    fs.writeFileSync(
      path.join(changeDir, 'proposal.org'),
      '* Why\nPi harness follows the change lifecycle.\n\n* What Changes\n- Inject stage prompts.\n',
      'utf-8'
    );
  }
  if (options.specs !== false) {
    const specDir = path.join(changeDir, 'specs', 'sample');
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(
      path.join(specDir, 'spec.org'),
      [
        '* ADDED Requirements',
        '** Requirement: Sample behavior',
        'The sample SHALL work.',
        '',
        '*** Scenario: Works',
        '- *WHEN* invoked',
        '- *THEN* it works',
        '',
      ].join('\n'),
      'utf-8'
    );
  }
  if (options.design !== false) {
    fs.writeFileSync(
      path.join(changeDir, 'design.org'),
      '* Context\nFixture design.\n\n* Goals / Non-Goals\n- one goal\n',
      'utf-8'
    );
  }
}

function writeLeafTasks(changeDir: string, state = 'TODO'): string {
  const tasks = [
    '#+TITLE: Tasks',
    '#+STARTUP: num',
    '#+TSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '',
    `* ${state} Leaf one`,
    ':PROPERTIES:',
    ':ID: t1',
    ':DRIVER: driver-1',
    ':END:',
    'Implement leaf one.',
    '** Acceptance Criteria',
    'Leaf one passes.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(changeDir, 'tasks.org'), tasks, 'utf-8');
  return tasks;
}

function makeCtx(cwd: string, sessionEntries: Array<Record<string, unknown>> = []): Record<string, unknown> {
  return {
    cwd,
    sessionManager: { getEntries: () => sessionEntries },
    ui: {
      confirm() {
        throw new Error('harness must not call confirm');
      },
      notify() {
        throw new Error('harness must not call notify');
      },
    },
  };
}

async function cliJson(args: string[], cwd: string): Promise<Record<string, unknown>> {
  const result = await runCLI(args, { cwd, env: process.env });
  expect(result.exitCode, result.stderr + result.stdout).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

let tempDir: string;

describe('Pi extension lifecycle harness', () => {
  let savedEnv: NodeJS.ProcessEnv;
  const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
  const cliBin = path.join(repoRoot, 'bin', 'tspec.js');

  beforeEach(async () => {
    await ensureCliBuilt();
    savedEnv = { ...process.env };
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-pi-harness-')));
    const homeDir = path.join(tempDir, 'home');
    const xdgConfig = path.join(tempDir, 'xdg-config');
    const xdgData = path.join(tempDir, 'xdg-data');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(xdgConfig, { recursive: true });
    fs.mkdirSync(xdgData, { recursive: true });
    Object.assign(process.env, {
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_CONFIG_HOME: xdgConfig,
      XDG_DATA_HOME: xdgData,
      TSPEC_DIR: 'openspec',
      TSPEC_TELEMETRY: '0',
      OPEN_SPEC_INTERACTIVE: '0',
      TSPEC_BIN: process.execPath,
      TSPEC_CLI_ARGS: JSON.stringify([cliBin]),
    });
  });

  afterEach(() => {
    process.env = savedEnv;
    cleanupTempPath(tempDir);
  });

  it('follows one active change from proposal through verify, archive, and stops following', async () => {
    const projectDir = createProject('lifecycle-project');
    const changeDir = createChange(projectDir, 'add-auth');
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);
    expect(await cliJson(['change', 'list', '--json'], projectDir)).toMatchObject({ changes: [{ name: 'add-auth' }], root: { path: projectDir } });

    expect(await emit(harness, 'session_start', { reason: 'startup' }, ctx)).toBeUndefined();

    const first = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'continue' },
      ctx
    )) as { message: { customType: string; content: string; display: boolean } };
    expect(first.message.customType).toBe('tspec-harness');
    expect(first.message.display).toBe(false);
    expect(first.message.content).toContain('[planning: proposal]');
    expect(first.message.content).toContain('tspec instructions proposal --change add-auth --json');
    expect(first.message.content).toContain(PLANNING_REMINDER);
    expect(first.message.content).toContain('tspec task next --start --change add-auth --json');
    expect(first.message.content).toContain('tspec task next --runnable --waves --change add-auth --json');
    expect(first.message.content).toContain('roleContract');
    expect(first.message.content).toContain('MUST use Org syntax');
    expect(first.message.content).toContain('never use Markdown syntax');
    expect(first.message.content).toContain('syntaxHint');
    expect(first).not.toHaveProperty('systemPrompt');
    expect(first).not.toHaveProperty('systemPromptOptions');

    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'continue' }, ctx)
    ).toBeUndefined();
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'custom' }, ctx)
    ).toBeUndefined();

    writePlanningArtifacts(changeDir, { proposal: true, specs: false, design: false });
    const specsStage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'next' },
      ctx
    )) as { message: { content: string } };
    expect(specsStage.message.content).toContain('[planning: specs]');
    expect(specsStage.message.content).toContain(PLANNING_REMINDER);
    expect(specsStage.message.content).toContain('tspec instructions specs --change add-auth --json');

    writePlanningArtifacts(changeDir, { proposal: true, specs: true, design: true });
    const tasksPlanStage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'next' },
      ctx
    )) as { message: { content: string } };
    expect(tasksPlanStage.message.content).toContain('[planning: tasks]');
    expect(tasksPlanStage.message.content).toContain(PLANNING_REMINDER);
    expect(tasksPlanStage.message.content).toContain('smallest coherent behavior');
    expect(tasksPlanStage.message.content).toContain('MUST use Org syntax');
    expect(tasksPlanStage.message.content).toContain('never use Markdown syntax');

    const tasksText = writeLeafTasks(changeDir);
    const readyStage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'start' },
      ctx
    )) as { message: { content: string } };
    expect(readyStage.message.content).toContain('[tasks: ready to start]');
    expect(readyStage.message.content).toContain(EXECUTION_REMINDER);
    expect(readyStage.message.content).toContain('id:t1');
    expect(readyStage.message.content).toContain('Parallel waves: Wave 1:');
    expect(readyStage.message.content).toContain('smallest coherent behavior');
    expect(readyStage.message.content).toContain('Recommended start or advance: tspec task next --start --change add-auth --json');
    expect(readyStage.message.content).toContain('roleContract');
    expect(readyStage.message.content).toContain('tspec task next --runnable --waves --change add-auth --json');
    expect(readyStage.message.content).toContain(
      'Optional graph view (not a pre-start step): tspec task graph --change add-auth --json (or tspec graph) only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans.'
    );
    expect(readyStage.message.content).not.toContain('; full graph:');
    expect(readyStage.message.content).toContain(
      'Document order: tspec task list --change add-auth --json; advance the non-conflicting leaves of a wave in parallel.'
    );
    expect(fs.readFileSync(path.join(changeDir, 'tasks.org'), 'utf-8')).toBe(tasksText);

    await cliJson(['task', 'next', '--start', '--change', 'add-auth', '--json'], projectDir);
    const implementationStage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'implement' },
      ctx
    )) as { message: { content: string } };
    expect(implementationStage.message.content).toContain('[tasks: in progress]');
    expect(implementationStage.message.content).toContain(EXECUTION_REMINDER);
    expect(implementationStage.message.content).toContain('id:t1');
    expect(implementationStage.message.content).toContain(
      'a manual task start follows the same role contract and scope review'
    );
    expect(implementationStage.message.content).toContain('roleContract');
    expect(implementationStage.message.content).toContain('tspec task evidence id:t1 --change add-auth --result pass');
    expect(implementationStage.message.content).toContain('tspec task submit id:t1 --change add-auth --json');
    expect(implementationStage.message.content).toContain(
      'tspec task accept id:t1 --change add-auth --recorder <name> --json'
    );
    expect(implementationStage.message.content).toContain(
      'tspec task reject id:t1 --change add-auth --reason "<why>" --recorder <name> --json'
    );
    expect(implementationStage.message.content).toContain('the recorder must differ from the task :DRIVER:');

    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'still implementing' }, ctx)
    ).toBeUndefined();

    await cliJson(
      ['task', 'evidence', 'id:t1', '--change', 'add-auth', '--result', 'pass', '--body', 'Verified in fixture', '--json'],
      projectDir
    );
    await cliJson(['task', 'submit', 'id:t1', '--change', 'add-auth', '--json'], projectDir);
    await cliJson(
      ['task', 'accept', 'id:t1', '--change', 'add-auth', '--recorder', 'tester-1', '--json'],
      projectDir
    );
    const verifyStage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'finish' },
      ctx
    )) as { message: { content: string } };
    expect(verifyStage.message.content).toContain('[verify and archive]');
    expect(verifyStage.message.content).toContain(VERIFY_REMINDER);
    expect(verifyStage.message.content).toContain('tspec change validate add-auth --strict --json');
    expect(verifyStage.message.content).toContain('tspec archive add-auth');
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'finish' }, ctx)
    ).toBeUndefined();

    await cliJson(['archive', 'add-auth', '--yes', '--json'], projectDir);
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'after archive' }, ctx)
    ).toBeUndefined();
    expect(harness.entries.at(-1)).toMatchObject({
      type: 'custom',
      customType: 'tspec-harness-binding',
      data: { change: null },
    });
  });

  it('injects Org syntax guidance when an Org change has no tasks yet', async () => {
    const projectDir = createProject('empty-tasks-project');
    const changeDir = createChange(projectDir, 'empty-tasks');
    writePlanningArtifacts(changeDir);
    fs.writeFileSync(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '',
      ].join('\n'),
      'utf-8'
    );
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);

    const stage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'start' },
      ctx
    )) as { message: { content: string } };
    expect(stage.message.content).toContain('[tasks: empty]');
    expect(stage.message.content).toContain(EXECUTION_REMINDER);
    expect(stage.message.content).toContain('tspec task next --runnable --waves --change empty-tasks --json');
    expect(stage.message.content).toContain('tspec task next --start --change empty-tasks --json');
    expect(stage.message.content).toContain('roleContract');
    expect(stage.message.content).toContain('MUST use Org syntax');
    expect(stage.message.content).toContain('never use Markdown syntax');
    expect(stage.message.content).toContain('leaf-v1');
  });

  it('requires exact unique active change names and never guesses across multiple changes', async () => {
    const projectDir = createProject('multi-change-project');
    createChange(projectDir, 'alpha');
    createChange(projectDir, 'beta');
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);

    const listNotice = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'hello' },
      ctx
    )) as { message: { content: string } };
    expect(listNotice.message.content).toContain('no target change bound');
    expect(listNotice.message.content).toContain('alpha, beta');
    expect(listNotice.message.content).toContain('Name exactly one active change');
    expect(listNotice.message.content).not.toContain('[planning:');
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'hello again' }, ctx)
    ).toBeUndefined();

    const alphaStage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'please implement alpha' },
      ctx
    )) as { message: { content: string } };
    expect(alphaStage.message.content).toContain('change alpha');
    expect(alphaStage.message.content).toContain('[planning: proposal]');
    expect(alphaStage.message.content).toContain(PLANNING_REMINDER);
    expect(
      await emit(
        harness,
        'before_agent_start',
        { messageType: 'user', prompt: 'compare alpha and beta' },
        ctx
      )
    ).toBeUndefined();

    const betaStage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'work on beta' },
      ctx
    )) as { message: { content: string } };
    expect(betaStage.message.content).toContain('change beta');
    expect(betaStage.message.content).toContain(PLANNING_REMINDER);
    expect(betaStage.message.content).not.toContain('change alpha [');
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'beta' }, ctx)
    ).toBeUndefined();

    const boundaryProject = createProject('boundary-project');
    createChange(boundaryProject, 'auth');
    createChange(boundaryProject, 'billing');
    const boundaryHarness = await loadHarness(writeExtension(boundaryProject));
    const boundaryCtx = makeCtx(boundaryProject);
    const boundaryNotice = (await emit(
      boundaryHarness,
      'before_agent_start',
      { messageType: 'user', prompt: 'inspect oauth-flow' },
      boundaryCtx
    )) as { message: { content: string } };
    expect(boundaryNotice.message.content).toContain('no target change bound');
    const authStage = (await emit(
      boundaryHarness,
      'before_agent_start',
      { messageType: 'user', prompt: 'open auth now' },
      boundaryCtx
    )) as { message: { content: string } };
    expect(authStage.message.content).toContain('change auth');

    const otherProject = createProject('other-project');
    createChange(otherProject, 'gamma');
    const otherStage = (await emit(
      boundaryHarness,
      'before_agent_start',
      { messageType: 'user', prompt: 'continue' },
      makeCtx(otherProject)
    )) as { message: { content: string } };
    expect(otherStage.message.content).toContain('change gamma');
    expect(otherStage.message.content).not.toContain('change auth');

    const noRootDir = path.join(tempDir, 'no-root-project');
    fs.mkdirSync(noRootDir, { recursive: true });
    const noRootHarness = await loadHarness(writeExtension(noRootDir));
    const noRootCtx = makeCtx(noRootDir);
    expect(await emit(noRootHarness, 'session_start', { reason: 'startup' }, noRootCtx)).toBeUndefined();
    expect(
      await emit(noRootHarness, 'before_agent_start', { messageType: 'user', prompt: 'hello' }, noRootCtx)
    ).toBeUndefined();
  });

  it('shows parallel waves and the recommended start path before task execution', async () => {
    const projectDir = createProject('waves-project');
    const changeDir = createChange(projectDir, 'waves');
    writePlanningArtifacts(changeDir);
    fs.writeFileSync(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
        '',
        '* TODO Wave A',
        ':PROPERTIES:',
        ':ID: wa',
        ':FILES: src/a.ts',
        ':END:',
        'Implement A.',
        '** Acceptance Criteria',
        'A passes.',
        '',
        '* TODO Wave B',
        ':PROPERTIES:',
        ':ID: wb',
        ':FILES: src/b.ts',
        ':END:',
        'Implement B.',
        '** Acceptance Criteria',
        'B passes.',
        '',
        '* TODO Wave C',
        ':PROPERTIES:',
        ':ID: wc',
        ':FILES: src/a.ts',
        ':END:',
        'Implement C.',
        '** Acceptance Criteria',
        'C passes.',
        '',
      ].join('\n'),
      'utf-8'
    );
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);

    const stage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'prepare work' },
      ctx
    )) as { message: { content: string } };
    expect(stage.message.content).toContain('Parallel waves: Wave 1:');
    expect(stage.message.content).toContain('id:wa');
    expect(stage.message.content).toContain('id:wb');
    expect(stage.message.content).toContain('Wave 2:');
    expect(stage.message.content).toContain('id:wc');
    expect(stage.message.content).toContain('Recommended start or advance: tspec task next --start --change waves --json');
    expect(stage.message.content).toContain('tspec task next --runnable --waves --change waves --json');
    expect(stage.message.content).toContain(
      'Optional graph view (not a pre-start step): tspec task graph --change waves --json (or tspec graph) only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans.'
    );
    expect(stage.message.content).not.toContain('; full graph:');
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'again' }, ctx)
    ).toBeUndefined();

    const started = await cliJson(['task', 'start', 'id:wa', '--change', 'waves', '--json'], projectDir);
    expect(String((started as { hint?: string }).hint)).toContain('tspec task next --start');
    const input = { command: 'tspec task start id:wa --change waves --json' };
    await emit(harness, 'tool_call', { toolCallId: 'manual-start', toolName: 'bash', input }, ctx);
    await emit(
      harness,
      'tool_result',
      {
        toolCallId: 'manual-start',
        toolName: 'bash',
        input,
        isError: false,
        content: [{ type: 'text', text: JSON.stringify(started) }],
        details: started,
      },
      ctx
    );
    const turnEnd = (await emit(
      harness,
      'turn_end',
      { toolResults: [{}], entries: [] },
      ctx
    )) as { entries: Array<Record<string, unknown>> };
    const content = String(turnEnd.entries[0].content);
    expect(content).toContain('[tasks: in progress]');
    expect(content).toContain('CLI guidance: Confirm leaf scope and criteria; split/insert tasks if needed');
    expect(content).toContain('a manual task start follows the same role contract and scope review');
  });

  it('reminds once after change edits with an unchanged fingerprint and ignores read-only calls', async () => {
    const projectDir = createProject('living-edit-project');
    const changeDir = createChange(projectDir, 'living');
    writePlanningArtifacts(changeDir);
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);

    const initial = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'start' },
      ctx
    )) as { message: { content: string } };
    expect(initial.message.content).toContain('[planning: tasks]');
    expect(initial.message.content).toContain(PLANNING_REMINDER);

    fs.writeFileSync(
      path.join(changeDir, 'proposal.org'),
      '* Why\nWikimedia facts updated.\n\n* What Changes\n- Revisited proposal.\n',
      'utf-8'
    );
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'edit plan' }, ctx)
    ).toBeUndefined();

    const editInput = { path: path.join(projectDir, 'tspec', 'changes', 'living', 'proposal.org') };
    await emit(
      harness,
      'tool_call',
      { toolCallId: 'doc-edit-1', toolName: 'edit', input: editInput },
      ctx
    );
    await emit(
      harness,
      'tool_result',
      {
        toolCallId: 'doc-edit-1',
        toolName: 'edit',
        input: editInput,
        isError: false,
        content: [{ type: 'text', text: 'edited' }],
      },
      ctx
    );
    const turnEnd = (await emit(
      harness,
      'turn_end',
      { toolResults: [{}], entries: [] },
      ctx
    )) as { entries: Array<Record<string, unknown>> };
    expect(turnEnd.entries).toHaveLength(1);
    expect(turnEnd.entries[0]).toMatchObject({
      type: 'custom_message',
      customType: 'tspec-harness',
      display: false,
    });
    expect(String(turnEnd.entries[0].content)).toContain('[living change]');
    expect(String(turnEnd.entries[0].content)).toContain(PLANNING_REMINDER);
    expect(String(turnEnd.entries[0].content)).not.toContain('[planning: tasks]');
    expect(
      await emit(harness, 'turn_end', { toolResults: [{}], entries: [] }, ctx)
    ).toBeUndefined();

    await emit(
      harness,
      'tool_call',
      { toolCallId: 'doc-edit-2', toolName: 'write', input: editInput },
      ctx
    );
    await emit(
      harness,
      'tool_result',
      {
        toolCallId: 'doc-edit-2',
        toolName: 'write',
        input: editInput,
        isError: false,
        content: [{ type: 'text', text: 'written' }],
      },
      ctx
    );
    expect(
      await emit(harness, 'turn_end', { toolResults: [{}], entries: [] }, ctx)
    ).toBeUndefined();
    expect(
      await emit(harness, 'agent_before_settle', { aborted: false, entries: [] }, ctx)
    ).toBeUndefined();

    await emit(harness, 'agent_settled', {}, ctx);
    await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'review' }, ctx);
    const showInput = { change: 'living' };
    await emit(
      harness,
      'tool_call',
      { toolCallId: 'show-1', toolName: 'tspec_task_show', input: showInput },
      ctx
    );
    await emit(
      harness,
      'tool_result',
      {
        toolCallId: 'show-1',
        toolName: 'tspec_task_show',
        input: showInput,
        isError: false,
        content: [{ type: 'text', text: '{"tasks":[]}' }],
      },
      ctx
    );
    expect(
      await emit(harness, 'turn_end', { toolResults: [{}], entries: [] }, ctx)
    ).toBeUndefined();
  });

  it('reminds the bound change to stay living while readiness gaps remain', async () => {
    const projectDir = createProject('readiness-project');
    const readinessCli = path.join(projectDir, 'readiness-cli.mjs');
    fs.writeFileSync(
      readinessCli,
      [
        "const args = process.argv.slice(2);",
        "const out = (payload) => process.stdout.write(JSON.stringify(payload));",
        "if (args.includes('list')) out({ changes: [{ name: 'ready-check' }], root: { path: process.cwd() } });",
        "else if (args.includes('status')) out({ isPlanningComplete: true, artifacts: [] });",
        "else if (args.includes('next')) out({ runnable: { state: 'all_done', startable: [], resumable: [], blocked: [] } });",
        "else if (args.includes('ready')) out({ ready: false, verifiedDoneCount: 0, total: 1, issues: [{ code: 'missing_evidence', taskId: 't1', message: 'Missing pass evidence.' }] });",
        '',
      ].join('\n'),
      'utf-8'
    );
    process.env.TSPEC_BIN = process.execPath;
    process.env.TSPEC_CLI_ARGS = JSON.stringify([readinessCli]);
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);

    const stage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'review readiness' },
      ctx
    )) as { message: { content: string } };
    expect(stage.message.content).toContain('[verify: tasks not ready]');
    expect(stage.message.content).toContain('Missing pass evidence.');
    expect(stage.message.content).toContain(EXECUTION_REMINDER);
  });

  it('persists explicit multi-change binding and restores only compatible active targets', async () => {
    const projectDir = createProject('restore-project');
    createChange(projectDir, 'alpha');
    createChange(projectDir, 'beta');
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);

    const first = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'work on beta' },
      ctx
    )) as { message: { content: string } };
    expect(first.message.content).toContain('change beta');
    expect(harness.entries.at(-1)).toEqual({
      type: 'custom',
      customType: 'tspec-harness-binding',
      data: { change: 'beta', rootPath: projectDir },
    });

    const resumed = await loadHarness(writeExtension(projectDir));
    const resumedCtx = makeCtx(projectDir, harness.entries as unknown as Array<Record<string, unknown>>);
    expect(await emit(resumed, 'session_start', { reason: 'resume' }, resumedCtx)).toBeUndefined();
    const restored = (await emit(
      resumed,
      'before_agent_start',
      { messageType: 'user', prompt: 'continue' },
      resumedCtx
    )) as { message: { content: string } };
    expect(restored.message.content).toContain('change beta');
    expect(restored.message.content).toContain('[planning: proposal]');

    const fresh = await loadHarness(writeExtension(projectDir));
    const freshCtx = makeCtx(projectDir, harness.entries as unknown as Array<Record<string, unknown>>);
    await emit(fresh, 'session_start', { reason: 'new' }, freshCtx);
    const notRestored = (await emit(
      fresh,
      'before_agent_start',
      { messageType: 'user', prompt: 'continue' },
      freshCtx
    )) as { message: { content: string } };
    expect(notRestored.message.content).toContain('no target change bound');

    const incompatible = await loadHarness(writeExtension(projectDir));
    const incompatibleCtx = makeCtx(projectDir, [
      {
        type: 'custom',
        customType: 'tspec-harness-binding',
        data: { change: 'beta', rootPath: path.join(projectDir, 'elsewhere') },
      },
    ]);
    await emit(incompatible, 'session_start', { reason: 'resume' }, incompatibleCtx);
    const stillUnbound = (await emit(
      incompatible,
      'before_agent_start',
      { messageType: 'user', prompt: 'continue' },
      incompatibleCtx
    )) as { message: { content: string } };
    expect(stillUnbound.message.content).toContain('no target change bound');
  });

  it('refreshes on tool events, relays CLI guidance, injects at turn_end, and reminds once before settle', async () => {
    const projectDir = createProject('events-project');
    const changeDir = createChange(projectDir, 'add');
    writePlanningArtifacts(changeDir);
    writeLeafTasks(changeDir);
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);

    const initial = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'start task' },
      ctx
    )) as { message: { content: string } };
    expect(initial.message.content).toContain('[tasks: ready to start]');

    const toolInput = { change: 'add', start: true };
    const beforeInput = JSON.stringify(toolInput);
    const toolCallResult = await emit(
      harness,
      'tool_call',
      { toolCallId: 'call-1', toolName: 'tspec_task_next', input: toolInput },
      ctx
    );
    expect(toolCallResult).toBeUndefined();
    expect(JSON.stringify(toolInput)).toBe(beforeInput);

    const started = await cliJson(['task', 'next', '--start', '--change', 'add', '--json'], projectDir);
    const resultContent = [{ type: 'text', text: 'tool output' }];
    const resultBefore = JSON.stringify(resultContent);
    const toolResult = await emit(
      harness,
      'tool_result',
      {
        toolCallId: 'call-1',
        toolName: 'tspec_task_next',
        input: toolInput,
        isError: false,
        content: resultContent,
        details: started,
      },
      ctx
    );
    expect(toolResult).toBeUndefined();
    expect(JSON.stringify(resultContent)).toBe(resultBefore);

    const existingEntry = { type: 'custom', id: 'existing' };
    const turnEnd = (await emit(
      harness,
      'turn_end',
      { toolResults: [{}], entries: [existingEntry] },
      ctx
    )) as { entries: Array<Record<string, unknown>>; continue?: unknown };
    expect(turnEnd.entries).toHaveLength(2);
    expect(turnEnd.entries[0]).toEqual(existingEntry);
    expect(turnEnd.entries[1]).toMatchObject({
      type: 'custom_message',
      customType: 'tspec-harness',
      display: false,
    });
    expect(String(turnEnd.entries[1].content)).toContain('[tasks: in progress]');
    expect(String(turnEnd.entries[1].content)).toContain('CLI guidance: Confirm leaf scope and criteria; split/insert tasks if needed');
    expect(turnEnd).not.toHaveProperty('continue');
    expect(await emit(harness, 'turn_end', { toolResults: [{}], entries: [] }, ctx)).toBeUndefined();

    const settle = (await emit(
      harness,
      'agent_before_settle',
      { aborted: false, entries: [] },
      ctx
    )) as { entries: Array<Record<string, unknown>>; continue?: unknown };
    expect(settle.entries).toHaveLength(1);
    expect(String(settle.entries[0].content)).toContain('[tasks: in progress]');
    expect(String(settle.entries[0].content)).toContain('CLI guidance: Confirm leaf scope and criteria; split/insert tasks if needed');
    expect(settle).not.toHaveProperty('continue');
    expect(
      await emit(harness, 'agent_before_settle', { aborted: false, entries: [] }, ctx)
    ).toBeUndefined();

    await emit(harness, 'agent_settled', {}, ctx);
    expect(
      await emit(harness, 'agent_before_settle', { aborted: false, entries: [] }, ctx)
    ).toBeUndefined();

    await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'edit code' }, ctx);
    await emit(
      harness,
      'tool_call',
      { toolCallId: 'edit-1', toolName: 'edit', input: { path: path.join(projectDir, 'src', 'a.ts') } },
      ctx
    );
    await emit(
      harness,
      'tool_result',
      {
        toolCallId: 'edit-1',
        toolName: 'edit',
        input: { path: path.join(projectDir, 'src', 'a.ts') },
        isError: false,
        content: [{ type: 'text', text: 'edited' }],
      },
      ctx
    );
    const editSettle = (await emit(
      harness,
      'agent_before_settle',
      { aborted: false, entries: [] },
      ctx
    )) as { entries: Array<Record<string, unknown>> };
    expect(editSettle.entries).toHaveLength(1);
    expect(String(editSettle.entries[0].content)).toContain('[tasks: in progress]');

    await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'abort run' }, ctx);
    await emit(
      harness,
      'tool_result',
      {
        toolCallId: 'edit-2',
        toolName: 'edit',
        input: { path: path.join(projectDir, 'src', 'b.ts') },
        isError: false,
        content: [{ type: 'text', text: 'edited' }],
      },
      ctx
    );
    expect(
      await emit(harness, 'agent_before_settle', { aborted: true, entries: [] }, ctx)
    ).toBeUndefined();
  });

  it('re-injects the current stage after session_compact', async () => {
    const projectDir = createProject('compact-project');
    createChange(projectDir, 'compact');
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);

    const first = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'begin' },
      ctx
    )) as { message: { content: string } };
    expect(first.message.content).toContain('[planning: proposal]');
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'again' }, ctx)
    ).toBeUndefined();

    expect(await emit(harness, 'session_compact', {}, ctx)).toBeUndefined();
    expect(
      await emit(harness, 'turn_end', { toolResults: [], entries: [] }, ctx)
    ).toBeUndefined();
    const afterEmptyTurn = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'after empty turn' },
      ctx
    )) as { message: { content: string } };
    expect(afterEmptyTurn.message.content).toContain('[planning: proposal]');

    expect(await emit(harness, 'session_compact', {}, ctx)).toBeUndefined();
    const turnEnd = (await emit(
      harness,
      'turn_end',
      { toolResults: [{}], entries: [] },
      ctx
    )) as { entries: Array<Record<string, unknown>> };
    expect(turnEnd.entries).toHaveLength(1);
    expect(String(turnEnd.entries[0].content)).toContain('[planning: proposal]');
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'next user turn' }, ctx)
    ).toBeUndefined();
  });

  it('injects store-scoped commands when the root resolves to a store', async () => {
    const storeRoot = path.join(tempDir, 'harness-store');
    fs.mkdirSync(path.join(storeRoot, 'openspec', 'specs'), { recursive: true });
    fs.mkdirSync(path.join(storeRoot, 'openspec', 'changes', 'archive'), { recursive: true });
    fs.writeFileSync(path.join(storeRoot, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await registerStore({ id: 'harness-store', localPath: storeRoot, globalDataDir: getGlobalDataDir() });
    createChange(storeRoot, 'store-change');
    const componentDir = path.join(tempDir, 'harness-component');
    fs.mkdirSync(path.join(componentDir, 'openspec'), { recursive: true });
    fs.writeFileSync(path.join(componentDir, 'openspec', 'config.yaml'), 'store: harness-store\n', 'utf-8');
    const harness = await loadHarness(writeExtension(componentDir));
    const ctx = makeCtx(componentDir, [
      { type: 'custom', customType: 'tspec-harness-binding', data: { change: 'store-change', rootPath: storeRoot, store: 'harness-store' } },
    ]);

    await emit(harness, 'session_start', { reason: 'resume' }, ctx);
    const stage = (await emit(
      harness,
      'before_agent_start',
      { messageType: 'user', prompt: 'continue' },
      ctx
    )) as { message: { content: string } };
    expect(stage.message.content).toContain('change store-change');
    expect(stage.message.content).toContain('--store harness-store');
    expect(fs.existsSync(path.join(componentDir, 'openspec', 'changes'))).toBe(false);
  });

  it('fails open silently for failing, malformed, and timing-out CLI calls with cooldown', async () => {
    const projectDir = createProject('failure-project');
    const callsPath = path.join(projectDir, 'calls.jsonl');
    const failingStub = path.join(projectDir, 'failing-cli.mjs');
    fs.writeFileSync(
      failingStub,
      [
        "import * as fs from 'node:fs';",
        `fs.appendFileSync(${JSON.stringify(callsPath)}, 'call\\n');`,
        "process.stdout.write('not json');",
        'process.exitCode = 1;',
        '',
      ].join('\n'),
      'utf-8'
    );
    process.env.TSPEC_BIN = process.execPath;
    process.env.TSPEC_CLI_ARGS = JSON.stringify([failingStub]);
    const harness = await loadHarness(writeExtension(projectDir));
    const ctx = makeCtx(projectDir);
    expect(await emit(harness, 'session_start', { reason: 'startup' }, ctx)).toBeUndefined();
    expect(
      await emit(harness, 'before_agent_start', { messageType: 'user', prompt: 'hello' }, ctx)
    ).toBeUndefined();
    expect(fs.readFileSync(callsPath, 'utf-8').trim().split('\n')).toHaveLength(1);
    expect(harness.commands).toEqual([]);
    expect(harness.sentMessages).toEqual([]);
    expect(harness.sentUserMessages).toEqual([]);

    process.env.TSPEC_CLI_ARGS = '{not-json';
    const malformedEnvHarness = await loadHarness(writeExtension(projectDir));
    expect(await emit(malformedEnvHarness, 'session_start', { reason: 'startup' }, ctx)).toBeUndefined();
    expect(
      await emit(
        malformedEnvHarness,
        'before_agent_start',
        { messageType: 'user', prompt: 'hello' },
        ctx
      )
    ).toBeUndefined();

    process.env.TSPEC_BIN = path.join(projectDir, 'missing-openspec-binary');
    delete process.env.TSPEC_CLI_ARGS;
    const missingHarness = await loadHarness(writeExtension(projectDir));
    expect(await emit(missingHarness, 'session_start', { reason: 'startup' }, ctx)).toBeUndefined();
    expect(
      await emit(missingHarness, 'before_agent_start', { messageType: 'user', prompt: 'hello' }, ctx)
    ).toBeUndefined();

    const timeoutCalls = path.join(projectDir, 'timeout-calls.jsonl');
    const timeoutStub = path.join(projectDir, 'timeout-cli.mjs');
    fs.writeFileSync(
      timeoutStub,
      [
        "import * as fs from 'node:fs';",
        `fs.appendFileSync(${JSON.stringify(timeoutCalls)}, 'call\\n');`,
        'setTimeout(() => { process.stdout.write(\'{}\'); }, 10000);',
        '',
      ].join('\n'),
      'utf-8'
    );
    process.env.TSPEC_BIN = process.execPath;
    process.env.TSPEC_CLI_ARGS = JSON.stringify([timeoutStub]);
    const timeoutHarness = await loadHarness(writeExtension(projectDir));
    const startedAt = Date.now();
    expect(await emit(timeoutHarness, 'session_start', { reason: 'startup' }, ctx)).toBeUndefined();
    expect(Date.now() - startedAt).toBeLessThan(7000);
    expect(
      await emit(timeoutHarness, 'before_agent_start', { messageType: 'user', prompt: 'hello' }, ctx)
    ).toBeUndefined();
    expect(fs.readFileSync(timeoutCalls, 'utf-8').trim().split('\n')).toHaveLength(1);
  });
});
