import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// These cases spawn the OpenSpec CLI for most assertions; the suite default of 10s
// is too tight on a slow volume and produces false reds. A hang still surfaces, later.
vi.setConfig({ testTimeout: 60_000 });

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getGlobalDataDir, registerStore } from '../../../src/core/index.js';
import type { OrgTaskDispatchCandidate } from '../../../src/core/org-task-dispatch.js';
import { InitCommand } from '../../../src/core/init.js';
import { UpdateCommand } from '../../../src/core/update.js';
import {
  PI_MANAGED_EXTENSION_HEADER,
  discoverPiOrgTaskDispatchCandidates,
  isManagedPiExtension,
  preflightPiOrgTaskDispatch,
  renderPiExtensionSource,
  resolvePiExtensionPath,
  runPiOrgTaskDispatchFlow,
  type PiOrgTaskDispatchFlowDeps,
} from '../../../src/integrations/pi/index.js';
import { buildOrgTaskGraphFromContent } from '../../../src/core/org-task-graph.js';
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
  sentMessages: string[];
  commands: Map<string, { description: string; handler: (args: string, ctx?: { cwd?: string; ui?: { notify?: (msg: string, level?: string) => void } }) => Promise<void> | void }>;
  events: Map<string, Array<(event: Record<string, unknown>, ctx?: { cwd?: string }) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void>>;
}

async function loadGeneratedPiExtension(extensionPath: string): Promise<RegisteredPiHooks> {
  const mod = (await import(pathToFileURL(extensionPath).href)) as {
    default: (pi: {
      registerTool: (tool: RegisteredPiTool) => void;
      registerCommand?: RegisteredPiHooks['commands'] extends Map<string, infer V> ? (name: string, def: V) => void : never;
      on?: (event: string, handler: (event: Record<string, unknown>, ctx?: { cwd?: string }) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void) => void;
      sendUserMessage?: (content: string, options?: { expandPromptTemplates?: boolean }) => void;
    }) => void;
  };
  const tools = new Map<string, RegisteredPiTool>();
  const commands = new Map<string, { description: string; handler: (args: string, ctx?: { cwd?: string; ui?: { notify?: (msg: string, level?: string) => void } }) => Promise<void> | void }>();
  const events = new Map<string, Array<(event: Record<string, unknown>, ctx?: { cwd?: string }) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void>>();
  const sentMessages: string[] = [];
  mod.default({
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
    registerCommand(name, def) {
      commands.set(name, def);
    },
    on(event, handler) {
      const list = events.get(event) ?? [];
      list.push(handler);
      events.set(event, list);
    },
    sendUserMessage(content) {
      sentMessages.push(content);
    },
  });
  return { tools, commands, events, sentMessages };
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
    // The switch path intentionally confirms with the user; task and validate tools are
    // covered by the strict contexts below, which throw if they ever prompt.
    expect(generated).toContain('confirmSwitchTarget');
    expect(generated).not.toContain('@mariozechner/pi-coding-agent');
    expect(generated).not.toContain('@sinclair/typebox');
    expect(generated).toContain('worktree_list');
    expect(generated).toContain('worktree_lease');
    expect(generated).not.toContain('agentDir');
    expect(generated).toContain('openspec_workspace');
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

    const tools = await loadGeneratedPiTools(resolvePiExtensionPath(projectDir));
    expect([...tools.keys()].sort()).toEqual([
      'openspec_task_list',
      'openspec_task_mutate',
      'openspec_task_next',
      'openspec_task_ready',
      'openspec_task_show',
      'openspec_validate',
      'openspec_workspace',
      'worktree_add',
      'worktree_lease',
      'worktree_list',
      'worktree_pairing_check',
      'worktree_remove',
      'worktree_remove_batch',
      'worktree_runtime',
      'worktree_switch',
    ]);
    for (const tool of tools.values()) {
      expect(tool.parameters.type).toBe('object');
      expect(typeof tool.execute).toBe('function');
    }
    const addProperties = tools.get('worktree_add')!.parameters.properties as Record<string, unknown>;
    expect(Object.keys(addProperties)).toEqual(expect.arrayContaining(['root', 'change', 'preset']));
    const pairingProperties = tools.get('worktree_pairing_check')!.parameters.properties as Record<string, unknown>;
    expect(Object.keys(pairingProperties)).toContain('remote');
    const switchProperties = tools.get('worktree_switch')!.parameters.properties as Record<string, unknown>;
    expect(Object.keys(switchProperties)).toEqual(expect.arrayContaining(['target', 'cwd']));
    expect(Object.keys(switchProperties)).not.toContain('format');
    const runtimeProperties = tools.get('worktree_runtime')!.parameters.properties as Record<string, unknown>;
    expect(Object.keys(runtimeProperties)).toEqual(expect.arrayContaining(['remote', 'all']));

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
    const started = await invoke('openspec_task_next', { start: true });
    expect(started.details).toMatchObject({ details: { next: { orgId: 'a', taskState: 'DOING' }, guidance: { code: 'review_task_granularity' } } });
    fs.writeFileSync(tasksPath, header + task('b') + task('a').replace('TODO', 'DOING'));
    await expect(invoke('openspec_task_mutate', { operation: 'edit', taskId: '1', title: 'Wrong target' })).rejects.toMatchObject({ code: 'position_preview_required' });
    const shown = await invoke('openspec_task_show', { taskId: 'id:a' });
    expect(shown.details).toMatchObject({ task: { position: '2', orgId: 'a' } });
    const before = fs.readFileSync(tasksPath, 'utf8');
    const preview = await invoke('openspec_task_mutate', { operation: 'cancel', taskId: 'id:a', reason: 'Out of scope', preview: true });
    expect(preview.details).toMatchObject({ preview: true, details: { taskId: 'a', state: 'CANCELLED', reason: 'Out of scope' } });
    expect(fs.readFileSync(tasksPath, 'utf8')).toBe(before);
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

  it('executes Pi worktree tools, /worktree slash command, and archive-reminder tool_result hook', async () => {
    const repoDir = path.join(tempDir, 'pi-worktree-repo');
    const wtDir = path.join(tempDir, 'pi-worktree-linked');
    fs.mkdirSync(repoDir, { recursive: true });
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-b', 'main', repoDir]);
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Pi WT\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
    execFileSync('git', ['worktree', 'add', '-b', 'feat/pi-wt', wtDir], { cwd: repoDir });

    const extensionPath = resolvePiExtensionPath(repoDir);
    fs.mkdirSync(path.dirname(extensionPath), { recursive: true });
    fs.writeFileSync(extensionPath, renderPiExtensionSource(), 'utf-8');
    const { tools, commands, events } = await loadGeneratedPiExtension(extensionPath);

    const listRes = await tools.get('worktree_list')!.execute('wt-1', { cwd: repoDir });
    expect(listRes.details?.worktrees).toHaveLength(2);

    const leaseAcquire = await tools.get('worktree_lease')!.execute('lease-1', {
      cwd: repoDir,
      op: 'acquire',
      sessionId: 'pi-holder',
      agent: 'pi',
      mode: 'write',
      change: 'demo-change',
    });
    expect(leaseAcquire.details).toMatchObject({
      acquired: true,
      lease: { sessionId: 'pi-holder', mode: 'write', change: 'demo-change' },
    });

    const leaseConflict = await tools.get('worktree_lease')!.execute('lease-2', {
      cwd: repoDir,
      op: 'acquire',
      sessionId: 'pi-contender',
      agent: 'pi',
      mode: 'write',
    });
    expect(leaseConflict.details).toMatchObject({
      acquired: false,
      conflict: {
        sessionId: 'pi-holder',
        dispatchHint: { target: path.resolve(repoDir) },
      },
    });

    const leaseList = await tools.get('worktree_lease')!.execute('lease-3', {
      cwd: repoDir,
      op: 'list',
    });
    expect((leaseList.details?.leases as unknown[]).length).toBe(1);

    const leaseRelease = await tools.get('worktree_lease')!.execute('lease-4', {
      cwd: repoDir,
      op: 'release',
      sessionId: 'pi-holder',
    });
    expect(leaseRelease.details).toEqual({ released: true, sessionId: 'pi-holder' });

    const wsRes = await tools.get('openspec_workspace')!.execute('ws-1', {
      cwd: repoDir,
      intent: 'continuing',
    });
    expect(wsRes.details?.protectedBranch).toBe(true);

    const worktreeCmd = commands.get('worktree');
    expect(worktreeCmd).toBeDefined();
    let notified = '';
    await worktreeCmd!.handler('list', {
      cwd: repoDir,
      ui: {
        notify: (msg) => {
          notified = msg;
        },
      },
    });
    expect(notified).toContain('feat/pi-wt');

    const hookHandlers = events.get('tool_result') ?? [];
    expect(hookHandlers.length).toBeGreaterThan(0);

    // No reminder on main checkout
    const mainHookRes = await hookHandlers[0](
      {
        toolName: 'bash',
        input: { command: 'openspec archive demo-change' },
        content: [{ type: 'text', text: 'Archived demo-change' }],
        isError: false,
      },
      { cwd: repoDir }
    );
    expect(mainHookRes).toBeUndefined();

    // Emits reminder inside linked worktree
    const linkedHookRes = await hookHandlers[0](
      {
        toolName: 'bash',
        input: { command: 'openspec archive demo-change' },
        content: [{ type: 'text', text: 'Archived demo-change' }],
        isError: false,
      },
      { cwd: wtDir }
    );
    expect(linkedHookRes).toBeDefined();
    const content = (linkedHookRes as { content: Array<{ text: string }> }).content;
    expect(content[content.length - 1].text).toContain('openspec worktree');
  }, 30_000);
});

describe('pi dispatch preflight refuses unsafe writer batches', () => {
  let root: string;
  let projectPath: string;

  const candidate = (
    taskId: string,
    overrides: Partial<OrgTaskDispatchCandidate> = {}
  ): OrgTaskDispatchCandidate => ({
    taskId,
    files: [`src/core/${taskId}.ts`],
    isolation: 'available',
    verification: `pnpm exec vitest run test/core/${taskId}.test.ts`,
    ...overrides,
  });

  /** Every path, directory and link under the temp root with its content. */
  const snapshotTree = (): Record<string, string> => {
    const snapshot: Record<string, string> = {};
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const relative = path.relative(root, full).split(path.sep).join('/');
        if (entry.isSymbolicLink()) {
          snapshot[relative] = `-> ${fs.readlinkSync(full)}`;
        } else if (entry.isDirectory()) {
          snapshot[`${relative}/`] = '';
          walk(full);
        } else {
          snapshot[relative] = fs.readFileSync(full, 'utf-8');
        }
      }
    };
    walk(root);
    return snapshot;
  };

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-pi-dispatch-')));
    projectPath = path.join(root, 'project');
    fs.mkdirSync(path.join(projectPath, 'src', 'core'), { recursive: true });
    fs.mkdirSync(path.join(projectPath, 'test', 'core'), { recursive: true });
    fs.mkdirSync(path.join(root, 'outside'), { recursive: true });
  });

  afterEach(() => {
    cleanupTempPath(root);
  });

  // The preflight entry owns no dispatch hook and touches no file, so a rejected
  // batch is proof that the host starts no writer for it.
  it('accepts an authorized batch with disjoint files and still writes nothing', () => {
    const before = snapshotTree();
    const decision = preflightPiOrgTaskDispatch({
      projectPath,
      authorized: true,
      candidates: [candidate('alpha'), candidate('beta')],
    });

    expect(decision.verdicts).toEqual([
      { taskId: 'alpha', status: 'accepted', reasons: [] },
      { taskId: 'beta', status: 'accepted', reasons: [] },
    ]);
    expect(decision.acceptedTaskIds).toEqual(['alpha', 'beta']);
    expect(decision.dispatchable).toBe(true);
    expect(snapshotTree()).toEqual(before);
  });

  it('rejects writers whose declared files overlap and starts none', () => {
    const before = snapshotTree();
    const decision = preflightPiOrgTaskDispatch({
      projectPath,
      authorized: true,
      candidates: [
        candidate('alpha', { files: ['src/core/shared.ts'] }),
        candidate('beta', { files: ['src\\core\\shared.ts'] }),
      ],
    });

    expect(decision.verdicts.map((verdict) => verdict.status)).toEqual(['rejected', 'rejected']);
    for (const verdict of decision.verdicts) {
      expect(verdict.reasons).toHaveLength(1);
      expect(verdict.reasons[0]).toMatchObject({
        code: 'file_ownership_overlap',
        files: ['src/core/shared.ts'],
      });
    }
    expect(decision.acceptedTaskIds).toEqual([]);
    expect(decision.dispatchable).toBe(false);
    expect(snapshotTree()).toEqual(before);
  });

  it('rejects every candidate when the round was not authorized and starts none', () => {
    const before = snapshotTree();
    const decision = preflightPiOrgTaskDispatch({
      projectPath,
      authorized: false,
      candidates: [candidate('alpha'), candidate('beta')],
    });

    expect(decision.verdicts.map((verdict) => verdict.status)).toEqual(['rejected', 'rejected']);
    for (const verdict of decision.verdicts) {
      expect(verdict.reasons).toHaveLength(1);
      expect(verdict.reasons[0]).toMatchObject({ code: 'dispatch_not_authorized', files: [] });
    }
    expect(decision.acceptedTaskIds).toEqual([]);
    expect(decision.dispatchable).toBe(false);
    expect(snapshotTree()).toEqual(before);
  });

  it('rejects declarations that leave the project root, including through a symlink, and starts none', () => {
    fs.symlinkSync(
      path.join(root, 'outside'),
      path.join(projectPath, 'docs'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    const before = snapshotTree();
    const decision = preflightPiOrgTaskDispatch({
      projectPath,
      authorized: true,
      candidates: [
        candidate('alpha', { files: ['../outside/key.md'] }),
        candidate('beta', { files: ['docs/key.md'] }),
      ],
    });

    expect(decision.verdicts.map((verdict) => verdict.reasons.map((reason) => reason.code))).toEqual([
      ['path_escape'],
      ['path_escape'],
    ]);
    expect(decision.verdicts[0].reasons[0].detail).toContain('leaves the repository root');
    expect(decision.verdicts[1].reasons[0].detail).toContain('outside the allowed directory');
    expect(decision.acceptedTaskIds).toEqual([]);
    expect(decision.dispatchable).toBe(false);
    expect(snapshotTree()).toEqual(before);
  });

  it('rejects candidates without an available isolated workspace and starts none', () => {
    const before = snapshotTree();
    const decision = preflightPiOrgTaskDispatch({
      projectPath,
      authorized: true,
      candidates: [
        candidate('alpha', { isolation: 'unavailable' }),
        candidate('beta', { isolation: 'undeclared' }),
      ],
    });

    expect(decision.verdicts.map((verdict) => verdict.reasons[0].code)).toEqual([
      'isolation_unavailable',
      'isolation_unavailable',
    ]);
    expect(decision.verdicts[0].reasons[0].detail).toContain('not available');
    expect(decision.verdicts[1].reasons[0].detail).toContain('not declared');
    expect(decision.acceptedTaskIds).toEqual([]);
    expect(decision.dispatchable).toBe(false);
    expect(snapshotTree()).toEqual(before);
  });

  it('rejects candidates without an independently verifiable result and starts none', () => {
    const before = snapshotTree();
    const decision = preflightPiOrgTaskDispatch({
      projectPath,
      authorized: true,
      candidates: [
        candidate('alpha', { verification: '   ' }),
        candidate('beta', { verification: undefined }),
      ],
    });

    expect(decision.verdicts.map((verdict) => verdict.reasons[0].code)).toEqual([
      'missing_verification',
      'missing_verification',
    ]);
    expect(decision.acceptedTaskIds).toEqual([]);
    expect(decision.dispatchable).toBe(false);
    expect(snapshotTree()).toEqual(before);
  });
});

describe('pi dispatch flow hands ready candidates to isolated writers once', () => {
  let root: string;
  let projectPath: string;
  let sourcePath: string;

  const DISPATCH_FIXTURE = [
    '#+TITLE: Dispatch Round',
    '#+STARTUP: num',
    '#+OPENSPEC_TASK_MODEL: leaf-v1',
    '#+TODO: TODO DOING | DONE CANCELLED',
    '',
    '* TODO Scope',
    ':PROPERTIES:',
    ':ID: scope',
    ':END:',
    '** TODO First leaf',
    ':PROPERTIES:',
    ':ID: leaf-a1',
    ':END:',
    '*** Acceptance Criteria',
    '- First leaf passes',
    '** TODO Second leaf',
    ':PROPERTIES:',
    ':ID: leaf-a2',
    ':END:',
    '*** Acceptance Criteria',
    '- Second leaf passes',
    '** TODO Third leaf',
    ':PROPERTIES:',
    ':ID: leaf-a3',
    ':END:',
    '*** Acceptance Criteria',
    '- Third leaf passes',
    '** TODO Waiting leaf',
    ':PROPERTIES:',
    ':ID: leaf-wait',
    ':DEPENDS_ON: leaf-a1',
    ':END:',
    '*** Acceptance Criteria',
    '- Runs after the first leaf',
    '',
  ].join('\n');

  const candidate = (
    taskId: string,
    overrides: Partial<OrgTaskDispatchCandidate> = {}
  ): OrgTaskDispatchCandidate => ({
    taskId,
    files: [`src/core/${taskId}.ts`],
    isolation: 'available',
    verification: `pnpm exec vitest run test/core/${taskId}.test.ts`,
    ...overrides,
  });

  const writeSource = (content = DISPATCH_FIXTURE): void => {
    fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
    fs.writeFileSync(sourcePath, content, 'utf-8');
  };

  const snapshotOf = (content = DISPATCH_FIXTURE) => buildOrgTaskGraphFromContent(content, sourcePath);

  let bound: Array<{ taskId: string; position: string; boundAt: string }>;
  let dispatched: Array<{
    taskId: string;
    position: string;
    title: string;
    workspace: string;
    files: readonly string[];
    verification: string;
  }>;

  // Only the host capabilities are injected; the claim is the real editor write.
  const flowDeps = (overrides: Partial<PiOrgTaskDispatchFlowDeps> = {}): PiOrgTaskDispatchFlowDeps => ({
    bindWorkspace: async (request) => {
      bound.push({ taskId: request.taskId, position: request.position, boundAt: request.boundAt });
      return { workspace: `writers/${request.taskId}` };
    },
    dispatch: async (writer) => {
      dispatched.push({
        taskId: writer.taskId,
        position: writer.position,
        title: writer.title,
        workspace: writer.workspace,
        files: writer.files,
        verification: writer.verification,
      });
    },
    clock: () => '2026-12-03T10:00:00.000Z',
    ...overrides,
  });

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-pi-flow-')));
    projectPath = path.join(root, 'project');
    sourcePath = path.join(projectPath, 'openspec', 'changes', 'dispatch-demo', 'tasks.org');
    bound = [];
    dispatched = [];
  });

  afterEach(() => {
    cleanupTempPath(root);
  });

  it('discovers every ready leaf from the snapshot without a parallel marker and starts nothing', () => {
    expect(DISPATCH_FIXTURE).not.toMatch(/parallel/iu);
    const snapshot = snapshotOf();

    expect(discoverPiOrgTaskDispatchCandidates(snapshot)).toEqual([
      { taskId: 'leaf-a1', position: '1.1', title: 'First leaf' },
      { taskId: 'leaf-a2', position: '1.2', title: 'Second leaf' },
      { taskId: 'leaf-a3', position: '1.3', title: 'Third leaf' },
    ]);
    expect(bound).toEqual([]);
    expect(dispatched).toEqual([]);
    expect(fs.existsSync(sourcePath)).toBe(false);
  });

  it('returns the candidates and asks for authorization without starting a writer', async () => {
    writeSource();
    const before = fs.readFileSync(sourcePath, 'utf-8');
    const result = await runPiOrgTaskDispatchFlow(
      {
        projectPath,
        taskSourcePath: sourcePath,
        authorized: false,
        snapshot: snapshotOf(),
        candidates: [candidate('leaf-a1'), candidate('leaf-a2'), candidate('leaf-a3')],
      },
      flowDeps()
    );

    expect(result.state).toBe('authorization_required');
    expect(result.candidates.map((entry) => entry.taskId)).toEqual(['leaf-a1', 'leaf-a2', 'leaf-a3']);
    expect(result.preflight).toBeUndefined();
    expect(result.claimed).toEqual([]);
    expect(result.started).toEqual([]);
    expect(result.message).toContain('explicit authorization');
    expect(bound).toEqual([]);
    expect(dispatched).toEqual([]);
    expect(fs.readFileSync(sourcePath, 'utf-8')).toBe(before);
  });

  it('claims the preflight-approved stable IDs and dispatches each writer once in its own workspace', async () => {
    writeSource();
    const result = await runPiOrgTaskDispatchFlow(
      {
        projectPath,
        taskSourcePath: sourcePath,
        authorized: true,
        snapshot: snapshotOf(),
        candidates: [
          candidate('leaf-a1'),
          candidate('leaf-a2'),
          candidate('leaf-a3', { verification: '   ' }),
        ],
      },
      flowDeps()
    );

    expect(result.preflight?.verdicts.map((verdict) => verdict.status)).toEqual([
      'accepted',
      'accepted',
      'rejected',
    ]);
    expect(result.preflight?.verdicts[2].reasons[0].code).toBe('missing_verification');
    expect(result.state).toBe('dispatched');
    expect(result.claimed).toEqual(['leaf-a1', 'leaf-a2']);
    expect(result.notStarted).toEqual([]);

    // Each claimed task is bound and dispatched exactly once, with its stable ID.
    expect(bound).toEqual([
      { taskId: 'leaf-a1', position: '1.1', boundAt: '2026-12-03T10:00:00.000Z' },
      { taskId: 'leaf-a2', position: '1.2', boundAt: '2026-12-03T10:00:00.000Z' },
    ]);
    expect(dispatched).toEqual([
      {
        taskId: 'leaf-a1',
        position: '1.1',
        title: 'First leaf',
        workspace: 'writers/leaf-a1',
        files: ['src/core/leaf-a1.ts'],
        verification: 'pnpm exec vitest run test/core/leaf-a1.test.ts',
      },
      {
        taskId: 'leaf-a2',
        position: '1.2',
        title: 'Second leaf',
        workspace: 'writers/leaf-a2',
        files: ['src/core/leaf-a2.ts'],
        verification: 'pnpm exec vitest run test/core/leaf-a2.test.ts',
      },
    ]);
    expect(new Set(result.started.map((writer) => writer.workspace)).size).toBe(2);
    expect(result.message).toContain('Started 2 of 2 claimed writers');

    const committed = fs.readFileSync(sourcePath, 'utf-8');
    expect(committed).toContain('** DOING First leaf\n');
    expect(committed).toContain('** DOING Second leaf\n');
    expect(committed).toContain('** TODO Third leaf\n');
    expect(committed).toContain('* DOING Scope\n');
  });

  it('reports started and not-started writers separately and never retries a failed dispatch', async () => {
    writeSource();
    const result = await runPiOrgTaskDispatchFlow(
      {
        projectPath,
        taskSourcePath: sourcePath,
        authorized: true,
        snapshot: snapshotOf(),
        candidates: [candidate('leaf-a1'), candidate('leaf-a2'), candidate('leaf-a3')],
      },
      flowDeps({
        bindWorkspace: async (request) => {
          bound.push({ taskId: request.taskId, position: request.position, boundAt: request.boundAt });
          if (request.taskId === 'leaf-a2') throw new Error('no isolated worktree available');
          return { workspace: `writers/${request.taskId}` };
        },
        dispatch: async (writer) => {
          dispatched.push({
            taskId: writer.taskId,
            position: writer.position,
            title: writer.title,
            workspace: writer.workspace,
            files: writer.files,
            verification: writer.verification,
          });
          if (writer.taskId === 'leaf-a1') throw new Error('subagent start failed');
        },
      })
    );

    expect(result.state).toBe('dispatched');
    expect(result.claimed).toEqual(['leaf-a1', 'leaf-a2', 'leaf-a3']);
    expect(result.started).toEqual([
      { taskId: 'leaf-a3', position: '1.3', title: 'Third leaf', workspace: 'writers/leaf-a3' },
    ]);
    expect(result.notStarted.map((entry) => [entry.taskId, entry.reason])).toEqual([
      ['leaf-a1', 'dispatch_failed'],
      ['leaf-a2', 'isolation_unavailable'],
    ]);
    expect(result.notStarted[0].detail).toContain('subagent start failed');
    expect(result.notStarted[1].detail).toContain('no isolated worktree available');
    // The failed writer was dispatched once; nothing was re-dispatched.
    expect(dispatched.map((writer) => writer.taskId)).toEqual(['leaf-a1', 'leaf-a3']);
    expect(bound.map((entry) => entry.taskId)).toEqual(['leaf-a1', 'leaf-a2', 'leaf-a3']);
    expect(fs.readFileSync(sourcePath, 'utf-8')).toContain('** DOING First leaf\n');
  });

  it('starts no writer when the task source changed after the snapshot was read', async () => {
    writeSource();
    const snapshot = snapshotOf();
    fs.appendFileSync(sourcePath, '\n');
    const before = fs.readFileSync(sourcePath, 'utf-8');

    const result = await runPiOrgTaskDispatchFlow(
      {
        projectPath,
        taskSourcePath: sourcePath,
        authorized: true,
        snapshot,
        candidates: [candidate('leaf-a1'), candidate('leaf-a2')],
      },
      flowDeps()
    );

    expect(result.state).toBe('claim_rejected');
    expect(result.claimed).toEqual([]);
    expect(result.started).toEqual([]);
    expect(result.notStarted.map((entry) => [entry.taskId, entry.reason])).toEqual([
      ['leaf-a1', 'claim_rejected'],
      ['leaf-a2', 'claim_rejected'],
    ]);
    expect(result.message).toContain('changed after the preflight snapshot');
    expect(bound).toEqual([]);
    expect(dispatched).toEqual([]);
    expect(fs.readFileSync(sourcePath, 'utf-8')).toBe(before);
  });
});

describe('pi worktree session switch', () => {
  let tempDir: string;
  let savedEnv: NodeJS.ProcessEnv;
  let repoDir: string;
  let worktreeDir: string;
  let extensionPath: string;
  const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
  const cliBin = path.join(repoRoot, 'bin', 'openspec.js');

  interface SwitchCall {
    file: string;
    replacementCwd?: string;
  }

  function makeContext(options: {
    sessionFile?: string;
    confirm?: boolean;
    idle?: boolean;
    hasUI?: boolean;
    cancelled?: boolean;
    replacementCwd?: string;
  } = {}) {
    const calls: { switched: SwitchCall[]; notified: Array<{ message: string; level?: string }> } = {
      switched: [],
      notified: [],
    };
    const branchEntry = { id: 'leaf-1', type: 'message' };
    const ctx = {
      cwd: repoDir,
      hasUI: options.hasUI ?? true,
      isIdle: () => options.idle ?? true,
      sessionManager: {
        getSessionFile: () => options.sessionFile,
        getSessionId: () => 'session-1',
        getLeafId: () => 'leaf-1',
        getBranch: () => [branchEntry],
      },
      ui: {
        notify: (message: string, level?: string) => {
          calls.notified.push({ message, level });
        },
        confirm: async () => options.confirm ?? true,
        select: async () => undefined,
      },
      switchSession: async (file: string, switchOptions?: { withSession?: (ctx: unknown) => Promise<void> }) => {
        calls.switched.push({ file, replacementCwd: options.replacementCwd });
        if (switchOptions?.withSession) {
          await switchOptions.withSession({
            cwd: options.replacementCwd ?? worktreeDir,
            ui: { notify: calls.notified.push.bind(calls.notified) && ((message: string) => calls.notified.push({ message })) },
            sendMessage: async () => undefined,
          });
        }
        return { cancelled: options.cancelled === true };
      },
    };
    return { ctx, calls, branchEntry };
  }

  beforeEach(async () => {
    await ensureCliBuilt();
    savedEnv = { ...process.env };
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-pi-switch-')));
    const homeDir = path.join(tempDir, 'home');
    fs.mkdirSync(homeDir, { recursive: true });
    Object.assign(process.env, {
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_CONFIG_HOME: path.join(tempDir, 'xdg-config'),
      XDG_DATA_HOME: path.join(tempDir, 'xdg-data'),
      OPENSPEC_TELEMETRY: '0',
      OPEN_SPEC_INTERACTIVE: '0',
      OPENSPEC_BIN: process.execPath,
      OPENSPEC_CLI_ARGS: JSON.stringify([cliBin]),
      PI_SESSION_STUB_DIR: path.join(tempDir, 'sessions'),
    });
    fs.mkdirSync(process.env.XDG_CONFIG_HOME!, { recursive: true });
    fs.mkdirSync(process.env.XDG_DATA_HOME!, { recursive: true });

    repoDir = path.join(tempDir, 'repo');
    worktreeDir = path.join(tempDir, 'linked');
    fs.mkdirSync(repoDir, { recursive: true });
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-b', 'main', repoDir]);
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# switch\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
    execFileSync('git', ['worktree', 'add', '-b', 'feat/switch', worktreeDir], { cwd: repoDir });

    extensionPath = path.join(repoDir, '.pi', 'extensions', 'openspec.ts');
    fs.mkdirSync(path.dirname(extensionPath), { recursive: true });
    fs.writeFileSync(extensionPath, renderPiExtensionSource(), 'utf-8');
  });

  afterEach(() => {
    process.env = savedEnv;
    cleanupTempPath(tempDir);
  });

  function fakeAgentsCli(payload: string | undefined, exitCode = 0): void {
    const binDir = path.join(tempDir, 'fake-agents-bin');
    fs.mkdirSync(binDir, { recursive: true });
    // Run the stub through node: a shell script cannot be spawned on Windows.
    const script = path.join(binDir, 'fake-openspec.mjs');
    fs.writeFileSync(
      script,
      [
        "import { execFileSync } from 'node:child_process';",
        'const args = process.argv.slice(2);',
        "if (args[0] === 'worktree' && args[1] === 'agents') {",
        `  process.stdout.write(${JSON.stringify(payload ?? '{}')});`,
        `  process.exit(${exitCode});`,
        '}',
        `execFileSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(cliBin)}, ...args], { stdio: 'inherit' });`,
      ].join('\n'),
      'utf-8'
    );
    process.env.OPENSPEC_BIN = process.execPath;
    process.env.OPENSPEC_CLI_ARGS = JSON.stringify([script]);
  }

  async function startSession(extension: RegisteredPiHooks, ctx: unknown): Promise<void> {
    await extension.events.get('session_start')![0]({ reason: 'startup' }, ctx as never);
  }

  async function beforeAgentStart(extension: RegisteredPiHooks, ctx: unknown): Promise<unknown> {
    return extension.events.get('before_agent_start')![0]({ type: 'before_agent_start' }, ctx as never);
  }

  async function queueSwitch(
    extension: RegisteredPiHooks,
    params: Record<string, unknown>,
    ctx: ReturnType<typeof makeContext>['ctx']
  ): Promise<{ queued: { terminate?: boolean; details?: Record<string, unknown> } }> {
    const tool = extension.tools.get('worktree_switch')!;
    expect(tool).toBeDefined();
    const result = await tool.execute('switch-1', params, undefined, undefined, ctx as never);
    return { queued: result as never };
  }

  it('prepares a target session, queues the switch, and replaces the session after the reply settles', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext({ sessionFile: path.join(tempDir, 'source.jsonl') });

    const { queued } = await queueSwitch(extension, { target: 'feat/switch' }, ctx);
    expect(queued.terminate).toBe(true);
    expect(queued.details?.state).toBe('queued');
    expect(calls.switched).toHaveLength(0);

    await extension.events.get('agent_settled')![0]({ aborted: false }, ctx as never);
    const dispatched = extension.sentMessages.at(-1);
    expect(dispatched).toBeDefined();
    expect(dispatched.startsWith('/worktree-switch-approved ')).toBe(true);
    const nonce = dispatched.slice('/worktree-switch-approved '.length).trim();

    await extension.commands.get('worktree-switch-approved')!.handler(nonce, ctx as never);
    expect(calls.switched).toHaveLength(1);
    const switched = calls.switched[0];
    expect(fs.existsSync(switched.file)).toBe(true);
    const written = fs
      .readFileSync(switched.file, 'utf-8')
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(written[0].type).toBe('session');
    expect(written[0].cwd).toBe(worktreeDir);
    expect(written.slice(1)).toEqual([{ id: 'leaf-1', type: 'message' }]);
    expect(calls.notified.some((entry) => entry.message.includes('Switched to ' + worktreeDir))).toBe(true);
  });

  it('switches a conversation that has not been persisted yet', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext();

    await queueSwitch(extension, { target: 'feat/switch' }, ctx);
    await extension.events.get('agent_settled')![0]({ aborted: false }, ctx as never);
    const nonce = extension.sentMessages.at(-1)!.slice('/worktree-switch-approved '.length).trim();
    await extension.commands.get('worktree-switch-approved')!.handler(nonce, ctx as never);

    expect(calls.switched).toHaveLength(1);
    const written = fs
      .readFileSync(calls.switched[0].file, 'utf-8')
      .split('\n')
      .filter((line) => line.trim().length > 0);
    expect(written).toHaveLength(2);
  });

  it('keeps the session when the user declines the confirmation', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext({ confirm: false });

    const { queued } = await queueSwitch(extension, { target: 'feat/switch' }, ctx);
    expect(queued.details?.state).toBe('cancelled');
    expect(calls.switched).toHaveLength(0);
    expect(extension.sentMessages).toHaveLength(0);
  });

  it('rejects a switch while Pi is not idle and preserves the queued target', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext({ idle: false });

    await queueSwitch(extension, { target: 'feat/switch' }, ctx);
    await extension.events.get('agent_settled')![0]({ aborted: false }, ctx as never);
    const nonce = extension.sentMessages.at(-1)!.slice('/worktree-switch-approved '.length).trim();
    await extension.commands.get('worktree-switch-approved')!.handler(nonce, ctx as never);

    expect(calls.switched).toHaveLength(0);
    expect(calls.notified.some((entry) => entry.message.includes('not idle'))).toBe(true);
  });

  it('reports the retained session file when the replacement is cancelled', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext({ cancelled: true });

    await queueSwitch(extension, { target: 'feat/switch' }, ctx);
    await extension.events.get('agent_settled')![0]({ aborted: false }, ctx as never);
    const nonce = extension.sentMessages.at(-1)!.slice('/worktree-switch-approved '.length).trim();
    await extension.commands.get('worktree-switch-approved')!.handler(nonce, ctx as never);

    expect(calls.switched).toHaveLength(1);
    expect(calls.notified.some((entry) => entry.message.includes('kept at'))).toBe(true);
  });

  it('fails loudly when the host does not expose the session helpers', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext();

    await queueSwitch(extension, { target: 'feat/switch' }, ctx);
    await extension.events.get('agent_settled')![0]({ aborted: false }, ctx as never);
    const nonce = extension.sentMessages.at(-1)!.slice('/worktree-switch-approved '.length).trim();

    process.env.PI_SESSION_STUB = 'no-api';
    try {
      await extension.commands.get('worktree-switch-approved')!.handler(nonce, ctx as never);
    } finally {
      delete process.env.PI_SESSION_STUB;
    }

    expect(calls.switched).toHaveLength(0);
    expect(calls.notified.some((entry) => entry.message.includes('SessionManager'))).toBe(true);
  });

  it('drops a queued switch that belongs to a previous session', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext();

    await queueSwitch(extension, { target: 'feat/switch' }, ctx);
    await extension.events.get('session_shutdown')![0]({}, ctx as never);
    await extension.events.get('agent_settled')![0]({ aborted: false }, ctx as never);

    expect(extension.sentMessages).toHaveLength(0);
    expect(calls.switched).toHaveLength(0);
  });

  it('blocks other tools while a switch is queued', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx } = makeContext();

    expect(await extension.events.get('tool_call')![0]({ toolName: 'bash' }, ctx as never)).toBeUndefined();
    await queueSwitch(extension, { target: 'feat/switch' }, ctx);
    const blocked = await extension.events.get('tool_call')![0]({ toolName: 'bash' }, ctx as never);
    expect(blocked).toMatchObject({ block: true, terminate: true });
  });

  it('switches through the slash command without going through the queue', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext();

    await extension.commands.get('worktree')!.handler('switch feat/switch', ctx as never);

    expect(calls.switched).toHaveLength(1);
    expect(extension.sentMessages).toHaveLength(0);
  });

  it('does nothing when the slash command confirmation is declined', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext({ confirm: false });

    await extension.commands.get('worktree')!.handler('switch feat/switch', ctx as never);

    expect(calls.switched).toHaveLength(0);
    expect(calls.notified.some((entry) => entry.message.includes('cancelled'))).toBe(true);
  });

  it('injects one sharing notice when peers are visible', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx } = makeContext();
    fakeAgentsCli(
      JSON.stringify({
        observation: { state: 'observed' },
        peers: [{ agent: 'codex', source: 'Herdr', status: 'working' }],
        peerCount: 1,
      })
    );

    await startSession(extension, ctx);
    const first = (await beforeAgentStart(extension, ctx)) as {
      message?: { customType?: string; content?: string };
    };
    expect(first?.message?.customType).toBe('openspec-agent-sharing');
    expect(first?.message?.content).toContain('codex');

    const second = await beforeAgentStart(extension, ctx);
    expect(second).toBeUndefined();
  });

  it('stays quiet when no peer is visible', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx } = makeContext();
    fakeAgentsCli(JSON.stringify({ observation: { state: 'observed' }, peers: [], peerCount: 0 }));

    await startSession(extension, ctx);
    expect(await beforeAgentStart(extension, ctx)).toBeUndefined();
  });

  it('reports unavailable observation without failing the session', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext();
    fakeAgentsCli(JSON.stringify({ observation: { state: 'unknown' }, peers: [], peerCount: 0 }), 1);

    await startSession(extension, ctx);
    const notice = (await beforeAgentStart(extension, ctx)) as { message?: { content?: string } };
    expect(notice?.message?.content).toContain('not proof');
    expect(calls.switched).toHaveLength(0);
  });

  it('refuses to switch into a shared worktree unless allowBusy is set', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx, calls } = makeContext();
    fakeAgentsCli(
      JSON.stringify({
        observation: { state: 'observed' },
        peers: [{ agent: 'codex', source: 'Herdr', status: 'working' }],
        peerCount: 1,
      })
    );

    const blocked = await extension.tools
      .get('worktree_switch')!
      .execute('switch-shared', { target: 'feat/switch' }, undefined, undefined, ctx as never);
    expect(blocked.details?.state).toBe('shared');
    expect(calls.switched).toHaveLength(0);
    expect(extension.sentMessages).toHaveLength(0);
  });

  it('switches into a shared worktree when allowBusy is explicit', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const { ctx } = makeContext();
    fakeAgentsCli(
      JSON.stringify({
        observation: { state: 'observed' },
        peers: [{ agent: 'codex', source: 'Herdr', status: 'working' }],
        peerCount: 1,
      })
    );

    const queued = await extension.tools
      .get('worktree_switch')!
      .execute('switch-shared-ok', { target: 'feat/switch', allowBusy: true }, undefined, undefined, ctx as never);
    expect((queued.details as Record<string, unknown>).state).toBe('queued');
  });

  it('asks again when the command target is shared and stops on refusal', async () => {
    const extension = await loadGeneratedPiExtension(extensionPath);
    const confirmations: string[] = [];
    const { ctx, calls } = makeContext();
    (ctx.ui as { confirm: unknown }).confirm = async (title: string) => {
      confirmations.push(title);
      return false;
    };
    fakeAgentsCli(
      JSON.stringify({
        observation: { state: 'observed' },
        peers: [{ agent: 'codex', source: 'Herdr', status: 'working' }],
        peerCount: 1,
      })
    );

    await extension.commands.get('worktree')!.handler('switch feat/switch', ctx as never);
    expect(confirmations[0]).toBe('Target worktree is shared');
    expect(calls.switched).toHaveLength(0);
  });
});
