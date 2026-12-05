import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// These cases spawn the OpenSpec CLI for most assertions; the suite default of 10s
// is too tight on a slow volume and produces false reds. A hang still surfaces, later.
vi.setConfig({ testTimeout: 60_000 });

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getGlobalDataDir, registerStore } from '../../../src/core/index.js';
import { InitCommand } from '../../../src/core/init.js';
import { UpdateCommand } from '../../../src/core/update.js';
import {
  PI_MANAGED_EXTENSION_HEADER,
  isManagedPiExtension,
  renderPiExtensionSource,
  resolvePiExtensionPath,
} from '../../../src/integrations/pi/index.js';
import { createOpenSpecRoot } from '../../helpers/openspec-fixtures.js';
import { ensureCliBuilt, runCLI } from '../../helpers/run-cli.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

interface RegisteredPiTool {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: { cwd?: string; ui?: { confirm: () => never } }
  ) => Promise<{ content: Array<{ type: string; text: string }>; details?: Record<string, unknown> }>;
}

interface RegisteredPiHooks {
  tools: Map<string, RegisteredPiTool>;
  commands: string[];
  events: string[];
}

/**
 * Load the generated extension exactly as a Pi host would. Commands and event
 * hooks are recorded so a test can prove the extension registers none of them.
 */
async function loadGeneratedPiExtension(extensionPath: string): Promise<RegisteredPiHooks> {
  const mod = (await import(pathToFileURL(extensionPath).href)) as {
    default: (pi: {
      registerTool: (tool: RegisteredPiTool) => void;
      registerCommand?: (name: string, def: unknown) => void;
      on?: (event: string, handler: unknown) => void;
      sendUserMessage?: (content: string) => void;
    }) => void;
  };
  const tools = new Map<string, RegisteredPiTool>();
  const commands: string[] = [];
  const events: string[] = [];
  mod.default({
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
    registerCommand(name) {
      commands.push(name);
    },
    on(event) {
      events.push(event);
    },
    sendUserMessage() {
      // A pure extension never queues host messages.
    },
  });
  return { tools, commands, events };
}

async function loadGeneratedPiTools(
  extensionPath: string
): Promise<Map<string, RegisteredPiTool>> {
  return (await loadGeneratedPiExtension(extensionPath)).tools;
}

describe('pi host adapter lifecycle and extension tools', () => {
  let tempDir: string;
  let savedEnv: NodeJS.ProcessEnv;
  const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
  const cliBin = path.join(repoRoot, 'bin', 'openspec.js');

  beforeEach(async () => {
    await ensureCliBuilt();
    savedEnv = { ...process.env };
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-pi-adapter-')));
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
      OPENSPEC_TELEMETRY: '0',
      OPEN_SPEC_INTERACTIVE: '0',
      OPENSPEC_BIN: process.execPath,
      OPENSPEC_CLI_ARGS: JSON.stringify([cliBin]),
    });
  });

  afterEach(() => {
    process.env = savedEnv;
    cleanupTempPath(tempDir);
  });

  it('syncs on init --tools pi, refreshes on update, plans dry-run, removes only managed files on disable, and touches zero global config', async () => {
    const projectDir = path.join(tempDir, 'local-pi-project');
    fs.mkdirSync(projectDir, { recursive: true });
    const customPiFile = path.join(projectDir, '.pi', 'custom-note.ts');
    fs.mkdirSync(path.dirname(customPiFile), { recursive: true });
    fs.writeFileSync(customPiFile, '// user-owned note\n', 'utf-8');

    const initRes = await runCLI(['init', '--tools', 'pi', '--scope', 'project'], {
      cwd: projectDir,
      env: process.env,
    });
    expect(initRes.exitCode, initRes.stderr + initRes.stdout).toBe(0);

    const extensionPath = resolvePiExtensionPath(projectDir);
    expect(extensionPath).toBe(path.join(projectDir, '.pi', 'extensions', 'openspec.ts'));
    expect(fs.existsSync(extensionPath)).toBe(true);

    const generated = fs.readFileSync(extensionPath, 'utf-8');
    expect(generated.startsWith(PI_MANAGED_EXTENSION_HEADER)).toBe(true);
    expect(generated).toBe(renderPiExtensionSource());
    expect(generated).not.toContain(repoRoot);
    // Zero external dependencies: only Node.js built-ins, no Pi runtime package and no
    // worktree/workspace surface or host hooks — task and validate tools never prompt.
    expect(generated).not.toContain('@earendil-works/pi-coding-agent');
    expect(generated).not.toContain('@mariozechner/pi-coding-agent');
    expect(generated).not.toContain('@sinclair/typebox');
    expect(generated).not.toContain('worktree');
    expect(generated).not.toContain('openspec_workspace');
    expect(generated).not.toContain('ctx.ui.confirm');
    expect(generated).not.toContain('registerCommand');
    expect(generated).not.toContain('agentDir');
    expect(generated).not.toContain('SessionManager');
    expect(fs.existsSync(path.join(projectDir, '.agents', 'skills', 'openspec-apply-change', 'SKILL.md'))).toBe(true);
    expect(fs.readFileSync(customPiFile, 'utf-8')).toBe('// user-owned note\n');
    expect(fs.existsSync(path.join(tempDir, 'home', '.pi'))).toBe(false);
    expect(fs.existsSync(path.join(tempDir, 'xdg-config', 'openspec'))).toBe(false);

    // Outdated managed extension is detected by update --dry-run and refreshed by update.
    fs.writeFileSync(extensionPath, `${PI_MANAGED_EXTENSION_HEADER}\n// stale managed version\n`, 'utf-8');
    const dryRefreshPlan = await new UpdateCommand({ dryRun: true }).plan(projectDir);
    expect(dryRefreshPlan.changes).toContainEqual(
      expect.objectContaining({
        action: 'update',
        path: '.pi/extensions/openspec.ts',
        tool: 'pi',
      })
    );
    expect(fs.readFileSync(extensionPath, 'utf-8')).toContain('// stale managed version');

    await new UpdateCommand().execute(projectDir);
    expect(fs.readFileSync(extensionPath, 'utf-8')).toBe(renderPiExtensionSource());
    const xdgSnapshotAfterFirstUpdate = fs.readdirSync(path.join(tempDir, 'xdg-config'));

    // Disable adapters.pi in openspec/config.yaml -> dry-run plans delete, real update removes managed file only.
    const configPath = path.join(projectDir, 'openspec', 'config.yaml');
    fs.appendFileSync(configPath, 'adapters:\n  pi:\n    enabled: false\n', 'utf-8');

    const dryDeletePlan = await new UpdateCommand({ dryRun: true }).plan(projectDir);
    expect(dryDeletePlan.changes).toContainEqual(
      expect.objectContaining({
        action: 'delete',
        path: '.pi/extensions/openspec.ts',
        tool: 'pi',
      })
    );
    expect(fs.existsSync(extensionPath)).toBe(true);

    await new UpdateCommand().execute(projectDir);
    expect(fs.existsSync(extensionPath)).toBe(false);
    expect(fs.readFileSync(customPiFile, 'utf-8')).toBe('// user-owned note\n');
    expect(fs.existsSync(path.join(projectDir, '.agents', 'skills', 'openspec-apply-change', 'SKILL.md'))).toBe(true);
    expect((await runCLI(['status', '--json'], { cwd: projectDir })).exitCode).toBe(0);
    expect(fs.existsSync(path.join(tempDir, 'home', '.pi'))).toBe(false);
    expect(fs.existsSync(path.join(tempDir, 'xdg-config', 'pi'))).toBe(false);
    expect(fs.readdirSync(path.join(tempDir, 'xdg-config'))).toEqual(xdgSnapshotAfterFirstUpdate);
  });

  it('preserves user-owned .pi/extensions/openspec.ts without managed header when enabled or disabled', async () => {
    const projectDir = path.join(tempDir, 'user-owned-pi');
    fs.mkdirSync(projectDir, { recursive: true });
    const extensionPath = resolvePiExtensionPath(projectDir);
    const userContent = '// custom user Pi extension\nexport default function () {}\n';
    fs.mkdirSync(path.dirname(extensionPath), { recursive: true });
    fs.writeFileSync(extensionPath, userContent, 'utf-8');

    expect(isManagedPiExtension(userContent)).toBe(false);
    expect(isManagedPiExtension(`\uFEFF${PI_MANAGED_EXTENSION_HEADER}\n`)).toBe(true);

    await new InitCommand({
      tools: 'pi',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(projectDir);
    expect(fs.readFileSync(extensionPath, 'utf-8')).toBe(userContent);

    await new UpdateCommand().execute(projectDir);
    expect(fs.readFileSync(extensionPath, 'utf-8')).toBe(userContent);

    fs.appendFileSync(path.join(projectDir, 'openspec', 'config.yaml'), 'adapters:\n  pi:\n    enabled: false\n', 'utf-8');
    await new UpdateCommand().execute(projectDir);
    expect(fs.readFileSync(extensionPath, 'utf-8')).toBe(userContent);
  });

  it('resolves adapters.pi switch from declared store config in pointer repos without touching pointer config.yaml or store .pi', async () => {
    const storeRoot = path.join(tempDir, 'pi-store');
    createOpenSpecRoot(storeRoot);
    fs.writeFileSync(
      path.join(storeRoot, 'openspec', 'config.yaml'),
      'schema: spec-driven-org\nadapters:\n  pi:\n    enabled: false\n',
      'utf-8'
    );
    await registerStore({
      id: 'pi-store',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir(),
    });

    const pointerRepo = path.join(tempDir, 'pointer-repo');
    const pointerConfigPath = path.join(pointerRepo, 'openspec', 'config.yaml');
    fs.mkdirSync(path.dirname(pointerConfigPath), { recursive: true });
    const pointerYaml = 'store: pi-store\n';
    fs.writeFileSync(pointerConfigPath, pointerYaml, 'utf-8');

    await new InitCommand({
      tools: 'pi',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(pointerRepo);

    const pointerExtension = resolvePiExtensionPath(pointerRepo);
    expect(fs.existsSync(pointerExtension)).toBe(false);
    expect(fs.readFileSync(pointerConfigPath, 'utf-8')).toBe(pointerYaml);

    fs.writeFileSync(
      path.join(storeRoot, 'openspec', 'config.yaml'),
      'schema: spec-driven-org\nadapters:\n  pi:\n    enabled: true\n',
      'utf-8'
    );

    const dryPlan = await new UpdateCommand({ dryRun: true }).plan(pointerRepo);
    expect(dryPlan.changes).toContainEqual(
      expect.objectContaining({
        action: 'add',
        path: '.pi/extensions/openspec.ts',
        tool: 'pi',
      })
    );
    expect(fs.existsSync(pointerExtension)).toBe(false);

    await new UpdateCommand().execute(pointerRepo);
    expect(fs.existsSync(pointerExtension)).toBe(true);
    expect(fs.readFileSync(pointerConfigPath, 'utf-8')).toBe(pointerYaml);
    expect(fs.existsSync(path.join(storeRoot, '.pi'))).toBe(false);
  });

  it('registers portable tools and executes Org task reads and mutations directly against the built CLI without confirmation', async () => {
    const projectDir = path.join(tempDir, 'pi-runtime-project');
    fs.mkdirSync(projectDir, { recursive: true });
    expect(
      (await runCLI(['init', '--tools', 'pi', '--scope', 'project'], { cwd: projectDir, env: process.env })).exitCode
    ).toBe(0);
    fs.writeFileSync(path.join(projectDir, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');

    const created = JSON.parse(
      (await runCLI(['new', 'change', 'pi-change', '--json'], { cwd: projectDir, env: process.env })).stdout
    ) as { change: { path: string } };
    const changeDir = created.change.path;
    fs.writeFileSync(
      path.join(changeDir, 'proposal.org'),
      '* Why\nValidate Pi adapter execution directly against CLI.\n\n* What Changes\n- Run Pi tools.\n',
      'utf-8'
    );
    const tasksPath = path.join(changeDir, 'tasks.org');
    const initialTasks = [
      '#+TITLE: Tasks',
      '#+OPENSPEC_TASK_MODEL: leaf-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Existing task',
      ':PROPERTIES:',
      ':ID: t1',
      ':END:',
      'Initial task.',
      '** Acceptance Criteria',
      'Initial criteria passes.',
      '',
    ].join('\n');
    fs.writeFileSync(tasksPath, initialTasks, 'utf-8');

    const { tools, commands, events } = await loadGeneratedPiExtension(resolvePiExtensionPath(projectDir));
    expect([...tools.keys()].sort()).toEqual([
      'openspec_task_list',
      'openspec_task_mutate',
      'openspec_task_next',
      'openspec_task_ready',
      'openspec_task_show',
      'openspec_validate',
    ]);
    // Single pure extension: no slash commands and no lifecycle hooks.
    expect(commands).toEqual([]);
    expect(events).toEqual([]);
    for (const tool of tools.values()) {
      expect(tool.parameters.type).toBe('object');
      expect(typeof tool.execute).toBe('function');
    }
    const nextProperties = tools.get('openspec_task_next')!.parameters.properties as Record<
      string,
      { enum?: string[] }
    >;
    expect(nextProperties.role?.enum).toEqual(['solo', 'planner', 'executor', 'verifier']);
    expect(
      (tools.get('openspec_task_next')!.parameters.required as string[])
    ).toEqual(['change']);

    const strictCtx = {
      cwd: projectDir,
      ui: {
        confirm(): never {
          throw new Error('Pi extension must never prompt ctx.ui.confirm');
        },
      },
    };

    // Read operations: list, show, next, ready
    const listRes = await tools.get('openspec_task_list')!.execute(
      'call-list',
      { change: 'pi-change' },
      undefined,
      undefined,
      strictCtx
    );
    expect(listRes.details).toMatchObject({
      change: 'pi-change',
      tasks: [{ id: '1', orgId: 't1', state: 'TODO', title: 'Existing task' }],
    });

    const showRes = await tools.get('openspec_task_show')!.execute(
      'call-show',
      { change: 'pi-change', taskId: 'id:t1', sections: 'all' },
      undefined,
      undefined,
      strictCtx
    );
    expect(showRes.details).toMatchObject({
      change: 'pi-change',
      task: { id: '1', orgId: 't1', criteria: 'Initial criteria passes.' },
    });

    const nextRes = await tools.get('openspec_task_next')!.execute(
      'call-next',
      { change: 'pi-change' },
      undefined,
      undefined,
      strictCtx
    );
    expect(nextRes.details).toMatchObject({
      change: 'pi-change',
      next: { state: 'ready', orgId: 't1' },
    });

    const notReadyRes = await tools.get('openspec_task_ready')!.execute(
      'call-ready-1',
      { change: 'pi-change' },
      undefined,
      undefined,
      strictCtx
    );
    expect(notReadyRes.details).toMatchObject({
      change: 'pi-change',
      ready: false,
      total: 1,
      verifiedDoneCount: 0,
    });

    // Optional preview does not mutate disk; stale previewHash rejects cleanly.
    const previewRes = await tools.get('openspec_task_mutate')!.execute(
      'call-preview',
      {
        change: 'pi-change',
        operation: 'create',
        id: '2',
        title: 'Previewed task',
        description: 'Added via Pi tool.',
        criteria: 'Preview hash works.',
        preview: true,
      },
      undefined,
      undefined,
      strictCtx
    );
    expect(previewRes.details).toMatchObject({
      preview: true,
      applied: false,
      operation: 'create',
    });
    const staleHash = String(previewRes.details?.previewHash);
    expect(fs.readFileSync(tasksPath, 'utf-8')).toBe(initialTasks);

    const externallyEdited = initialTasks.replace('Initial criteria passes.', 'External concurrent edit.');
    fs.writeFileSync(tasksPath, externallyEdited, 'utf-8');

    await expect(
      tools.get('openspec_task_mutate')!.execute(
        'call-stale',
        {
          change: 'pi-change',
          operation: 'create',
          id: '2',
          title: 'Previewed task',
          description: 'Added via Pi tool.',
          criteria: 'Preview hash works.',
          previewHash: staleHash,
        },
        undefined,
        undefined,
        strictCtx
      )
    ).rejects.toMatchObject({
      name: 'OpenSpecCliError',
      code: 'preview_hash_mismatch',
    });
    expect(fs.readFileSync(tasksPath, 'utf-8')).toBe(externallyEdited);

    // Direct structural mutations without previewHash or human confirmation.
    const createdRes = await tools.get('openspec_task_mutate')!.execute(
      'call-create',
      {
        change: 'pi-change',
        operation: 'create',
        id: '2',
        title: 'Direct task',
        description: 'Direct Pi mutation.',
        dependsOn: ['id:t1'],
      },
      undefined,
      undefined,
      strictCtx
    );
    expect(createdRes.details).toMatchObject({ applied: true, changed: true, operation: 'create' });
    const createdOrgId = String(
      ((createdRes.details as { details?: { orgId?: string } }).details ?? {}).orgId
    );

    const editRes = await tools.get('openspec_task_mutate')!.execute(
      'call-edit',
      {
        change: 'pi-change',
        operation: 'edit',
        taskId: `id:${createdOrgId}`,
        title: 'Edited direct task',
        custom: [{ title: 'Notes', content: 'Updated via Pi.' }],
      },
      undefined,
      undefined,
      strictCtx
    );
    expect(editRes.details).toMatchObject({ applied: true, operation: 'edit' });

    const splitPreview = await tools.get('openspec_task_mutate')!.execute(
      'call-split-preview',
      {
        change: 'pi-change',
        operation: 'split',
        taskId: `id:${createdOrgId}`,
        mode: 'children',
        parts: [
          { id: '2a', title: 'Part A', criteria: 'Part A passes.' },
          { id: '2b', title: 'Part B', criteria: 'Part B passes.' },
        ],
        preview: true,
      },
      undefined,
      undefined,
      strictCtx
    );
    const splitRes = await tools.get('openspec_task_mutate')!.execute(
      'call-split',
      {
        change: 'pi-change',
        operation: 'split',
        taskId: `id:${createdOrgId}`,
        mode: 'children',
        parts: [
          { id: '2a', title: 'Part A', criteria: 'Part A passes.' },
          { id: '2b', title: 'Part B', criteria: 'Part B passes.' },
        ],
        previewHash: String((splitPreview.details as { previewHash?: string }).previewHash),
      },
      undefined,
      undefined,
      strictCtx
    );
    expect(splitRes.details).toMatchObject({ applied: true, operation: 'split' });
    const [partAId, partBId] = (
      (splitRes.details as { details?: { newTaskIds?: string[] } }).details?.newTaskIds ?? []
    );

    const reorderRes = await tools.get('openspec_task_mutate')!.execute(
      'call-reorder',
      {
        change: 'pi-change',
        operation: 'reorder',
        taskIds: [`id:${partBId}`, `id:${partAId}`],
      },
      undefined,
      undefined,
      strictCtx
    );
    expect(reorderRes.details).toMatchObject({ applied: true, operation: 'reorder' });

    const moveRes = await tools.get('openspec_task_mutate')!.execute(
      'call-move',
      {
        change: 'pi-change',
        operation: 'move',
        taskId: `id:${partAId}`,
        before: `id:${partBId}`,
      },
      undefined,
      undefined,
      strictCtx
    );
    expect(moveRes.details).toMatchObject({ applied: true, operation: 'move' });

    const removeRes = await tools.get('openspec_task_mutate')!.execute(
      'call-remove',
      {
        change: 'pi-change',
        operation: 'remove',
        taskId: `id:${partAId}`,
      },
      undefined,
      undefined,
      strictCtx
    );
    expect(removeRes.details).toMatchObject({ applied: true, operation: 'remove' });

    // Non-structural mutations: start + evidence + done + reopen + ready.
    for (const id of ['id:t1', `id:${partBId}`]) {
      await tools.get('openspec_task_mutate')!.execute(
        `call-start-${id}`,
        {
          change: 'pi-change',
          operation: 'start',
          taskId: id,
        },
        undefined,
        undefined,
        strictCtx
      );
      await tools.get('openspec_task_mutate')!.execute(
        `call-ev-${id}`,
        {
          change: 'pi-change',
          operation: 'evidence',
          taskId: id,
          result: 'pass',
          body: `Verified ${id} directly via Pi.`,
        },
        undefined,
        undefined,
        strictCtx
      );
      await tools.get('openspec_task_mutate')!.execute(
        `call-done-${id}`,
        {
          change: 'pi-change',
          operation: 'done',
          taskId: id,
        },
        undefined,
        undefined,
        strictCtx
      );
    }

    const readyRes = await tools.get('openspec_task_ready')!.execute(
      'call-ready-2',
      { change: 'pi-change' },
      undefined,
      undefined,
      strictCtx
    );
    expect(readyRes.details).toMatchObject({
      change: 'pi-change',
      ready: true,
      total: 2,
      verifiedDoneCount: 2,
    });

    await tools.get('openspec_task_mutate')!.execute(
      'call-reopen',
      {
        change: 'pi-change',
        operation: 'reopen',
        taskId: `id:${partBId}`,
        reason: 'Re-check via Pi',
      },
      undefined,
      undefined,
      strictCtx
    );
    const afterReopen = await tools.get('openspec_task_ready')!.execute(
      'call-ready-3',
      { change: 'pi-change' },
      undefined,
      undefined,
      strictCtx
    );
    expect(afterReopen.details).toMatchObject({ ready: false, verifiedDoneCount: 1 });

    // Preview also forwards non-structural operations; CLI still enforces start & evidence.
    await expect(
      tools.get('openspec_task_mutate')!.execute(
        'call-bad-preview',
        {
          change: 'pi-change',
          operation: 'done',
          taskId: `id:${partBId}`,
          preview: true,
        },
        undefined,
        undefined,
        strictCtx
      )
    ).rejects.toMatchObject({
      name: 'OpenSpecCliError',
      code: 'task_not_doing',
    });
  }, 60_000);

  it('relays native stable selectors, start guidance, and cancellation previews from the CLI', async () => {
    const projectDir = path.join(tempDir, 'native-task-pi');
    const changeDir = path.join(projectDir, 'openspec', 'changes', 'native');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    const tasksPath = path.join(changeDir, 'tasks.org');
    const header = '#+OPENSPEC_TASK_MODEL: leaf-v1\n#+TODO: TODO DOING | DONE CANCELLED\n';
    const task = (id: string) => `* TODO ${id}\n:PROPERTIES:\n:ID: ${id}\n:END:\n`;
    fs.writeFileSync(tasksPath, header + task('a') + task('b'));
    const extension = path.join(projectDir, 'openspec.ts');
    fs.writeFileSync(extension, renderPiExtensionSource());
    const tools = await loadGeneratedPiTools(extension);
    const ctx = { cwd: projectDir };
    const invoke = (name: string, params = {}) => tools.get(name)!.execute('native', { change: 'native', ...params }, undefined, undefined, ctx);
    const started = await invoke('openspec_task_next', { start: true, role: 'executor' });
    expect(started.details).toMatchObject({ details: { next: { orgId: 'a', taskState: 'DOING' }, guidance: { code: 'review_task_granularity' } } });
    // The optional role is forwarded verbatim to `openspec task next --role`.
    expect(started.details).toMatchObject({ role: 'executor' });
    expect((started.details as { roleContract?: string[] }).roleContract ?? []).toContain(
      'Do not edit tasks.org, reorder or split the task graph, or change any task state.'
    );
    await expect(invoke('openspec_task_next', { start: true, role: 'architect' })).rejects.toMatchObject({
      name: 'OpenSpecCliError',
    });
    await expect(invoke('openspec_task_next', { start: true, role: 'architect' })).rejects.toThrow(
      /Invalid role/
    );
    fs.writeFileSync(tasksPath, header + task('b') + task('a').replace('TODO', 'DOING'));
    await expect(invoke('openspec_task_mutate', { operation: 'edit', taskId: '1', title: 'Wrong target' })).rejects.toMatchObject({ code: 'position_preview_required' });
    const shown = await invoke('openspec_task_show', { taskId: 'id:a' });
    expect(shown.details).toMatchObject({ task: { position: '2', orgId: 'a' } });
    const before = fs.readFileSync(tasksPath, 'utf8');
    const preview = await invoke('openspec_task_mutate', { operation: 'cancel', taskId: 'id:a', reason: 'Out of scope', preview: true });
    expect(preview.details).toMatchObject({ preview: true, details: { taskId: 'a', state: 'CANCELLED', reason: 'Out of scope' } });
    expect(fs.readFileSync(tasksPath, 'utf8')).toBe(before);
  });

  it('returns declared :ROLE: and :EFFORT: hints from task reads and runnable candidates unchanged', async () => {
    const projectDir = path.join(tempDir, 'prompt-hints-pi');
    const changeDir = path.join(projectDir, 'openspec', 'changes', 'hints');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    fs.writeFileSync(
      path.join(changeDir, 'tasks.org'),
      [
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Verifier leaf',
        ':PROPERTIES:',
        ':ID: a',
        ':ROLE: verifier',
        ':EFFORT: S',
        ':END:',
        '',
        '* TODO Plain leaf',
        ':PROPERTIES:',
        ':ID: b',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );
    const extension = path.join(projectDir, 'openspec.ts');
    fs.writeFileSync(extension, renderPiExtensionSource());
    const tools = await loadGeneratedPiTools(extension);
    const ctx = { cwd: projectDir };
    const invoke = (name: string, params = {}) =>
      tools.get(name)!.execute('hints', { change: 'hints', ...params }, undefined, undefined, ctx);

    // `:ROLE:`/`:EFFORT:` are weak hints: read back verbatim, never interpreted by the host.
    const listRes = await invoke('openspec_task_list');
    expect(listRes.details).toMatchObject({
      tasks: [
        { orgId: 'a', taskRole: 'verifier', effort: 'S' },
        { orgId: 'b' },
      ],
    });
    const plainListed = (listRes.details as { tasks: Array<Record<string, unknown>> }).tasks[1];
    expect(plainListed).not.toHaveProperty('taskRole');
    expect(plainListed).not.toHaveProperty('effort');

    const showRes = await invoke('openspec_task_show', { taskId: 'id:a', sections: 'all' });
    expect(showRes.details).toMatchObject({
      task: { orgId: 'a', taskRole: 'verifier', effort: 'S' },
    });

    const runnableRes = await invoke('openspec_task_next', { runnable: true });
    expect(runnableRes.details).toMatchObject({
      runnable: {
        startable: [
          expect.objectContaining({ orgId: 'a', taskRole: 'verifier', effort: 'S' }),
          expect.objectContaining({ orgId: 'b' }),
        ],
      },
    });
    const startable = (
      runnableRes.details as { runnable: { startable: Array<Record<string, unknown>> } }
    ).runnable.startable;
    const plainRunnable = startable.find((candidate) => candidate.orgId === 'b')!;
    expect(plainRunnable).not.toHaveProperty('taskRole');
    expect(plainRunnable).not.toHaveProperty('effort');
  });

  it('forwards --waves verbatim and surfaces the CLI structured error without retrying', async () => {
    const projectDir = path.join(tempDir, 'waves-pi');
    fs.mkdirSync(projectDir, { recursive: true });
    const extension = path.join(projectDir, 'openspec.ts');
    fs.writeFileSync(extension, renderPiExtensionSource());
    const tools = await loadGeneratedPiTools(extension);

    const nextParameters = tools.get('openspec_task_next')!.parameters.properties as Record<
      string,
      { type?: string }
    >;
    expect(nextParameters.waves).toMatchObject({ type: 'boolean' });

    // The host owns argv construction only: a scripted CLI process records the
    // exact arguments, so the forwarding and the no-retry contract stay
    // observable without the CLI's own flag implementation.
    const callsPath = path.join(projectDir, 'calls.jsonl');
    const stubPath = path.join(projectDir, 'stub-cli.mjs');
    const stubPayload = {
      change: 'hints',
      runnable: {
        startable: [
          { orgId: 'a', position: '1', title: 'Verifier leaf', state: 'TODO', taskRole: 'verifier', effort: 'S' },
        ],
        resumable: [],
        blocked: [],
      },
      waves: [
        {
          index: 1,
          tasks: [
            { orgId: 'a', position: '1', title: 'Verifier leaf', state: 'TODO', taskRole: 'verifier', effort: 'S' },
          ],
        },
      ],
    };
    const stubError = {
      status: [
        {
          severity: 'error',
          code: 'task_error',
          message: '--waves requires --runnable: pass both flags to inspect execution waves.',
        },
      ],
    };
    fs.writeFileSync(
      stubPath,
      [
        "import * as fs from 'node:fs';",
        'const args = process.argv.slice(2);',
        `fs.appendFileSync(${JSON.stringify(callsPath)}, \`\${JSON.stringify(args)}\\n\`);`,
        "if (args.includes('--waves') && !args.includes('--runnable')) {",
        `  process.stdout.write(${JSON.stringify(JSON.stringify(stubError, null, 2))});`,
        '  process.exitCode = 1;',
        '} else {',
        `  process.stdout.write(${JSON.stringify(JSON.stringify(stubPayload, null, 2))});`,
        '}',
        '',
      ].join('\n'),
      'utf-8'
    );

    const savedBin = process.env.OPENSPEC_BIN;
    const savedArgs = process.env.OPENSPEC_CLI_ARGS;
    process.env.OPENSPEC_BIN = process.execPath;
    process.env.OPENSPEC_CLI_ARGS = JSON.stringify([stubPath]);
    const readCalls = () =>
      fs.readFileSync(callsPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as string[]);
    try {
      const ctx = { cwd: projectDir };
      const invoke = (id: string, params: Record<string, unknown>) =>
        tools.get('openspec_task_next')!.execute(id, { change: 'hints', ...params }, undefined, undefined, ctx);

      const wavesRes = await invoke('waves-forward', { runnable: true, waves: true });
      // Wave payloads pass through untouched, hints included.
      expect(wavesRes.details).toEqual(stubPayload);
      expect(readCalls()).toEqual([
        ['task', 'next', '--change', 'hints', '--json', '--runnable', '--waves'],
      ]);

      // `waves` without `runnable` is the CLI's rejection to make: the host neither
      // injects --runnable nor drops --waves nor retries with another shape.
      await expect(invoke('waves-error', { waves: true })).rejects.toMatchObject({
        name: 'OpenSpecCliError',
        code: 'task_error',
        message: expect.stringContaining(
          '--waves requires --runnable: pass both flags to inspect execution waves.'
        ),
        exitCode: 1,
      });
      const calls = readCalls();
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual(['task', 'next', '--change', 'hints', '--json', '--waves']);
    } finally {
      if (savedBin === undefined) delete process.env.OPENSPEC_BIN;
      else process.env.OPENSPEC_BIN = savedBin;
      if (savedArgs === undefined) delete process.env.OPENSPEC_CLI_ARGS;
      else process.env.OPENSPEC_CLI_ARGS = savedArgs;
    }
  });

  it('runs openspec_validate and propagates structured CLI and environment errors without fallback', async () => {
    const projectDir = path.join(tempDir, 'pi-validate-project');
    fs.mkdirSync(projectDir, { recursive: true });
    expect(
      (await runCLI(['init', '--tools', 'pi', '--scope', 'project'], { cwd: projectDir, env: process.env })).exitCode
    ).toBe(0);
    fs.writeFileSync(path.join(projectDir, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');

    const created = JSON.parse(
      (await runCLI(['new', 'change', 'pi-val-change', '--json'], { cwd: projectDir, env: process.env })).stdout
    ) as { change: { path: string } };
    const changeDir = created.change.path;
    fs.writeFileSync(
      path.join(changeDir, 'proposal.org'),
      '* Why\nValidate Pi error and validation reporting.\n\n* What Changes\n- Check validate tool.\n',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Task one',
        ':PROPERTIES:',
        ':ID: v1',
        ':END:',
        'Task one.',
        '** Acceptance Criteria',
        'Passes.',
        '',
      ].join('\n'),
      'utf-8'
    );

    const specDir = path.join(changeDir, 'specs', 'pi-check');
    fs.mkdirSync(specDir, { recursive: true });
    const specFile = path.join(specDir, 'spec.org');
    fs.writeFileSync(
      specFile,
      [
        '#+TITLE: Spec Delta',
        '',
        '* Purpose',
        'Enable portable Pi host extension tools that call the OpenSpec CLI directly.',
        '',
        '* ADDED Requirements',
        '** Requirement: Execute Pi tools cleanly',
        'Pi tools SHALL invoke the OpenSpec CLI directly.',
        '',
        '*** Scenario: Direct CLI invocation',
        '- *WHEN* a Pi tool runs',
        '- *THEN* it executes the OpenSpec CLI without confirmation',
        '',
      ].join('\n'),
      'utf-8'
    );

    const tools = await loadGeneratedPiTools(resolvePiExtensionPath(projectDir));
    const strictCtx = {
      cwd: projectDir,
      ui: {
        confirm(): never {
          throw new Error('Pi extension must never prompt ctx.ui.confirm');
        },
      },
    };

    // Structured CLI error propagation (duplicate_task_id).
    await expect(
      tools.get('openspec_task_mutate')!.execute(
        'call-dup',
        {
          change: 'pi-val-change',
          operation: 'create',
          id: '1',
          title: 'Duplicate ID',
          criteria: 'Fails.',
        },
        undefined,
        undefined,
        strictCtx
      )
    ).rejects.toMatchObject({
      name: 'OpenSpecCliError',
      code: 'position_occupied',
    });

    // Validate change (with explicit cwd param overriding ctx).
    const validateValid = await tools.get('openspec_validate')!.execute(
      'call-validate-ok',
      { item: 'pi-val-change', strict: true, cwd: projectDir },
      undefined,
      undefined,
      undefined
    );
    expect(validateValid.details).toMatchObject({
      summary: { totals: { items: 1, passed: 1, failed: 0 } },
    });

    // Invalid delta spec returns validation report JSON cleanly without throwing away issues.
    fs.writeFileSync(
      specFile,
      '* ADDED Requirements\n** Requirement: Missing scenario\nNo scenario body.\n',
      'utf-8'
    );
    const validateInvalid = await tools.get('openspec_validate')!.execute(
      'call-validate-fail',
      { item: 'pi-val-change', strict: true },
      undefined,
      undefined,
      strictCtx
    );
    expect(validateInvalid.details).toMatchObject({
      summary: { totals: { items: 1, passed: 0, failed: 1 } },
    });

    // Missing change throws structured CLI error instead of returning a ready report.
    await expect(
      tools.get('openspec_task_ready')!.execute(
        'call-ready-missing',
        { change: 'non-existent-change' },
        undefined,
        undefined,
        strictCtx
      )
    ).rejects.toMatchObject({
      name: 'OpenSpecCliError',
    });

    // Malformed OPENSPEC_CLI_ARGS fails explicitly with invalid_cli_args_env.
    const prevCliArgs = process.env.OPENSPEC_CLI_ARGS;
    process.env.OPENSPEC_CLI_ARGS = '{not-json';
    try {
      await expect(
        tools.get('openspec_task_list')!.execute(
          'call-bad-env',
          { change: 'pi-val-change' },
          undefined,
          undefined,
          strictCtx
        )
      ).rejects.toMatchObject({
        name: 'OpenSpecCliError',
        code: 'invalid_cli_args_env',
      });
    } finally {
      if (prevCliArgs === undefined) delete process.env.OPENSPEC_CLI_ARGS;
      else process.env.OPENSPEC_CLI_ARGS = prevCliArgs;
    }
  }, 30_000);

  it('supports --store targeting from a component repo without local openspec/ and propagates invalid store errors', async () => {
    const storeRoot = path.join(tempDir, 'shared-org-store');
    createOpenSpecRoot(storeRoot);
    fs.writeFileSync(path.join(storeRoot, 'openspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await registerStore({
      id: 'shared-org',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir(),
    });

    const storeChange = JSON.parse(
      (await runCLI(['new', 'change', 'store-change', '--json'], { cwd: storeRoot, env: process.env })).stdout
    ) as { change: { path: string } };
    const storeTasksPath = path.join(storeChange.change.path, 'tasks.org');
    fs.writeFileSync(
      storeTasksPath,
      [
        '#+TITLE: Tasks',
        '#+OPENSPEC_TASK_MODEL: leaf-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Store task',
        ':PROPERTIES:',
        ':ID: s1',
        ':END:',
        'Shared store task.',
        '** Acceptance Criteria',
        'Store check passes.',
        '',
      ].join('\n'),
      'utf-8'
    );

    const componentRepo = path.join(tempDir, 'component-repo');
    fs.mkdirSync(componentRepo, { recursive: true });
    const extensionPath = resolvePiExtensionPath(componentRepo);
    fs.mkdirSync(path.dirname(extensionPath), { recursive: true });
    fs.writeFileSync(extensionPath, renderPiExtensionSource(), 'utf-8');
    const tools = await loadGeneratedPiTools(extensionPath);

    const listRes = await tools.get('openspec_task_list')!.execute(
      'store-list',
      { change: 'store-change', store: 'shared-org', cwd: componentRepo }
    );
    expect(listRes.details).toMatchObject({
      change: 'store-change',
      tasks: [{ id: '1', orgId: 's1', state: 'TODO', title: 'Store task' }],
    });

    await tools.get('openspec_task_mutate')!.execute(
      'store-create',
      {
        change: 'store-change',
        store: 'shared-org',
        cwd: componentRepo,
        operation: 'create',
        id: '2',
        title: 'Created from component',
        criteria: 'Written only to store.',
      }
    );
    expect(fs.readFileSync(storeTasksPath, 'utf-8')).toContain('* TODO Created from component');
    expect(fs.existsSync(path.join(componentRepo, 'openspec'))).toBe(false);

    await expect(
      tools.get('openspec_task_list')!.execute(
        'bad-store',
        { change: 'store-change', store: 'missing-store', cwd: componentRepo }
      )
    ).rejects.toMatchObject({
      name: 'OpenSpecCliError',
    });
  });
});
