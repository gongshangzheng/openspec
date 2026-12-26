import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// These cases spawn the OpenSpec CLI for most assertions; the suite default of 10s
// is too tight on a slow volume and produces false reds. A hang still surfaces, later.
vi.setConfig({ testTimeout: 60_000 });

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getGlobalDataDir } from '../../../src/core/index.js';
import { registerStore } from '../../helpers/store-registration.js';
import type { HostAdapterSyncContext } from '../../../src/core/host-adapters/registry.js';
import { InitCommand } from '../../../src/core/init.js';
import { UpdateCommand } from '../../../src/core/update.js';
import {
  LEGACY_PI_EXTENSION_FILE_NAMES,
  PI_EXTENSION_FILE_NAMES,
  PI_MANAGED_EXTENSION_HEADER,
  isManagedPiExtension,
  piHostAdapter,
  renderPiExtensionFiles,
  resolveLegacyPiExtensionPath,
  resolvePiExtensionDir,
  resolvePiExtensionFilePath,
} from '../../../src/integrations/pi/index.js';
import { ROLE_SET_CHANGE_PAUSE } from '../../../src/commands/workflow/role-contract.js';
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

function writeGeneratedPiExtension(projectDir: string): string {
  const files = renderPiExtensionFiles();
  for (const file of files) {
    const target = path.join(projectDir, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content, 'utf-8');
  }
  return path.join(projectDir, files[0].path);
}

interface MemoryHost {
  files: Map<string, string>;
  calls: string[];
  context: HostAdapterSyncContext;
}

function createMemoryHost(projectPath: string, initial: Record<string, string> = {}): MemoryHost {
  const files = new Map<string, string>();
  for (const [relative, content] of Object.entries(initial)) {
    files.set(path.join(projectPath, relative), content);
  }
  const calls: string[] = [];
  const filesUnder = (dir: string) =>
    [...files.keys()].filter((file) => file.startsWith(dir + path.sep));
  const context: HostAdapterSyncContext = {
    projectPath,
    planningRoot: projectPath,
    config: null,
    selectedTools: ['pi'],
    matchedTools: ['pi'],
    dryRun: false,
    view: {
      exists: (target) => files.has(target) || filesUnder(target).length > 0,
      read: (target) => {
        const content = files.get(target);
        if (content === undefined) throw new Error(`ENOENT: ${target}`);
        return content;
      },
      isDirectory: (target) => filesUnder(target).length > 0,
      listDirectory: (dir) => [
        ...new Set(
          filesUnder(dir).map((file) => path.relative(dir, file).split(path.sep)[0])
        ),
      ],
    },
    ops: {
      writeFile: async (filePath, content) => {
        files.set(filePath, content);
        calls.push(`write:${filePath}`);
      },
      removeFile: async (filePath) => {
        files.delete(filePath);
        calls.push(`remove:${filePath}`);
      },
      removeDirectory: async (dirPath) => {
        for (const file of filesUnder(dirPath)) files.delete(file);
        calls.push(`removeDir:${dirPath}`);
      },
      removeEmptyDirectory: async (dirPath) => {
        calls.push(`removeEmptyDir:${dirPath}`);
      },
      linkSkill: async () => {},
    },
  };
  return { files, calls, context };
}

describe('pi host adapter lifecycle and extension tools', () => {
  let tempDir: string;
  let savedEnv: NodeJS.ProcessEnv;
  const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
  const cliBin = path.join(repoRoot, 'bin', 'tspec.js');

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

    const extensionDir = resolvePiExtensionDir(projectDir);
    expect(extensionDir).toBe(path.join(projectDir, '.pi', 'extensions', 'tspec'));
    expect(fs.readdirSync(extensionDir).sort()).toEqual([...PI_EXTENSION_FILE_NAMES].sort());

    const generatedFiles = renderPiExtensionFiles();
    for (const file of generatedFiles) {
      const written = fs.readFileSync(path.join(projectDir, file.path), 'utf-8');
      expect(written).toBe(file.content);
      expect(written.startsWith(PI_MANAGED_EXTENSION_HEADER)).toBe(true);
      expect(written).not.toContain(repoRoot);
    }
    const generated = generatedFiles.map((file) => file.content).join('\n');
    expect(fs.existsSync(resolveLegacyPiExtensionPath(projectDir))).toBe(false);
    // Zero external dependencies: only Node.js built-ins, no Pi runtime package and no
    // worktree/workspace surface or host hooks — task and validate tools never prompt.
    expect(generated).not.toContain('@earendil-works/pi-coding-agent');
    expect(generated).not.toContain('@mariozechner/pi-coding-agent');
    expect(generated).not.toContain('@sinclair/typebox');
    expect(generated).not.toContain('worktree');
    expect(generated).not.toContain('tspec_workspace');
    expect(generated).toContain('registerHarness(pi)');
    expect(generated).not.toContain('agentDir');
    expect(generated).not.toContain('SessionManager');
    expect(fs.existsSync(path.join(projectDir, '.agents', 'skills', 'tspec', 'SKILL.md'))).toBe(true);
    expect(fs.readFileSync(customPiFile, 'utf-8')).toBe('// user-owned note\n');
    expect(fs.existsSync(path.join(tempDir, 'home', '.pi'))).toBe(false);
    expect(fs.existsSync(path.join(tempDir, 'xdg-config', 'tspec'))).toBe(false);

    // Outdated managed extension is detected by update --dry-run and refreshed by update.
    const entryFile = resolvePiExtensionFilePath(projectDir, 'index.ts');
    fs.writeFileSync(entryFile, `${PI_MANAGED_EXTENSION_HEADER}\n// stale managed version\n`, 'utf-8');
    const dryRefreshPlan = await new UpdateCommand({ dryRun: true }).plan(projectDir);
    expect(dryRefreshPlan.changes).toContainEqual(
      expect.objectContaining({
        action: 'update',
        path: '.pi/extensions/tspec/index.ts',
        tool: 'pi',
      })
    );
    expect(fs.readFileSync(entryFile, 'utf-8')).toContain('// stale managed version');

    await new UpdateCommand().execute(projectDir);
    expect(fs.readFileSync(entryFile, 'utf-8')).toBe(generatedFiles[0].content);
    const xdgSnapshotAfterFirstUpdate = fs.readdirSync(path.join(tempDir, 'xdg-config'));

    // Disable adapters.pi in openspec/config.yaml -> dry-run plans delete, real update removes managed file only.
    const configPath = path.join(projectDir, 'tspec', 'config.yaml');
    fs.appendFileSync(configPath, 'adapters:\n  pi:\n    enabled: false\n', 'utf-8');

    const dryDeletePlan = await new UpdateCommand({ dryRun: true }).plan(projectDir);
    for (const name of PI_EXTENSION_FILE_NAMES) {
      expect(dryDeletePlan.changes).toContainEqual(
        expect.objectContaining({
          action: 'delete',
          path: `.pi/extensions/tspec/${name}`,
          tool: 'pi',
        })
      );
    }
    expect(fs.existsSync(extensionDir)).toBe(true);

    await new UpdateCommand().execute(projectDir);
    expect(fs.existsSync(extensionDir)).toBe(false);
    expect(fs.readFileSync(customPiFile, 'utf-8')).toBe('// user-owned note\n');
    expect(fs.existsSync(path.join(projectDir, '.agents', 'skills', 'tspec', 'SKILL.md'))).toBe(true);
    expect((await runCLI(['status', '--json'], { cwd: projectDir })).exitCode).toBe(0);
    expect(fs.existsSync(path.join(tempDir, 'home', '.pi'))).toBe(false);
    expect(fs.existsSync(path.join(tempDir, 'xdg-config', 'pi'))).toBe(false);
    expect(fs.readdirSync(path.join(tempDir, 'xdg-config'))).toEqual(xdgSnapshotAfterFirstUpdate);
  });

  it('preserves user-owned .pi/extensions/tspec.ts without managed header when enabled or disabled', async () => {
    const projectDir = path.join(tempDir, 'user-owned-pi');
    fs.mkdirSync(projectDir, { recursive: true });
    const legacyPath = resolveLegacyPiExtensionPath(projectDir);
    const userContent = '// custom user Pi extension\nexport default function () {}\n';
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(legacyPath, userContent, 'utf-8');

    expect(isManagedPiExtension(userContent)).toBe(false);
    expect(isManagedPiExtension(`\uFEFF${PI_MANAGED_EXTENSION_HEADER}\n`)).toBe(true);

    await new InitCommand({
      tools: 'pi',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(projectDir);
    expect(fs.readFileSync(legacyPath, 'utf-8')).toBe(userContent);
    expect(fs.readdirSync(resolvePiExtensionDir(projectDir)).sort()).toEqual(
      [...PI_EXTENSION_FILE_NAMES].sort()
    );

    await new UpdateCommand().execute(projectDir);
    expect(fs.readFileSync(legacyPath, 'utf-8')).toBe(userContent);

    fs.appendFileSync(path.join(projectDir, 'tspec', 'config.yaml'), 'adapters:\n  pi:\n    enabled: false\n', 'utf-8');
    await new UpdateCommand().execute(projectDir);
    expect(fs.readFileSync(legacyPath, 'utf-8')).toBe(userContent);
    expect(fs.existsSync(resolvePiExtensionDir(projectDir))).toBe(false);
  });

  it('preserves user-owned files inside the managed extension directory', async () => {
    const projectDir = path.join(tempDir, 'user-owned-dir-pi');
    fs.mkdirSync(projectDir, { recursive: true });
    await new InitCommand({
      tools: 'pi',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(projectDir);

    const userPlan = '// user plan module\nexport const userPlan = true;\n';
    const planPath = resolvePiExtensionFilePath(projectDir, LEGACY_PI_EXTENSION_FILE_NAMES[0]);
    fs.writeFileSync(planPath, userPlan, 'utf-8');
    const notesPath = path.join(resolvePiExtensionDir(projectDir), 'notes.ts');
    fs.writeFileSync(notesPath, '// user notes\n', 'utf-8');

    await new UpdateCommand().execute(projectDir);
    expect(fs.readFileSync(planPath, 'utf-8')).toBe(userPlan);
    expect(fs.readFileSync(notesPath, 'utf-8')).toBe('// user notes\n');

    fs.appendFileSync(path.join(projectDir, 'tspec', 'config.yaml'), 'adapters:\n  pi:\n    enabled: false\n', 'utf-8');
    await new UpdateCommand().execute(projectDir);
    expect(fs.readFileSync(planPath, 'utf-8')).toBe(userPlan);
    expect(fs.readFileSync(notesPath, 'utf-8')).toBe('// user notes\n');
  });

  it('replaces a managed single-file extension with the directory and removes the legacy file', async () => {
    const projectDir = path.join(tempDir, 'legacy-managed-pi');
    fs.mkdirSync(projectDir, { recursive: true });
    await new InitCommand({
      tools: 'pi',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(projectDir);

    const extensionDir = resolvePiExtensionDir(projectDir);
    fs.rmSync(extensionDir, { recursive: true });
    const legacyPath = resolveLegacyPiExtensionPath(projectDir);
    fs.writeFileSync(legacyPath, `${PI_MANAGED_EXTENSION_HEADER}\n// legacy managed extension\n`, 'utf-8');

    const dryPlan = await new UpdateCommand({ dryRun: true }).plan(projectDir);
    expect(dryPlan.changes).toContainEqual(
      expect.objectContaining({ action: 'delete', path: '.pi/extensions/tspec.ts', tool: 'pi' })
    );
    expect(dryPlan.changes).toContainEqual(
      expect.objectContaining({ action: 'add', path: '.pi/extensions/tspec/index.ts', tool: 'pi' })
    );
    expect(fs.existsSync(legacyPath)).toBe(true);

    await new UpdateCommand().execute(projectDir);
    expect(fs.existsSync(legacyPath)).toBe(false);
    expect(fs.readdirSync(extensionDir).sort()).toEqual([...PI_EXTENSION_FILE_NAMES].sort());
  });

  it('resolves managed directory paths with native joins and writes or removes through view/ops', async () => {
    const projectPath = path.join(tempDir, 'native-paths');
    const extensionDir = path.join(projectPath, '.pi', 'extensions', 'tspec');
    expect(piHostAdapter.managedPaths).toEqual(['.pi/extensions/tspec']);
    expect(resolvePiExtensionDir(projectPath)).toBe(extensionDir);
    expect(resolvePiExtensionFilePath(projectPath, 'index.ts')).toBe(
      path.join(extensionDir, 'index.ts')
    );

    const host = createMemoryHost(projectPath);
    const written = await piHostAdapter.sync(host.context);
    expect(written).toEqual(
      PI_EXTENSION_FILE_NAMES.map((name) => path.join(extensionDir, name))
    );
    expect([...host.files.keys()].sort()).toEqual(written.slice().sort());
    for (const name of PI_EXTENSION_FILE_NAMES) {
      expect(
        host.files.get(path.join(extensionDir, name))!.startsWith(PI_MANAGED_EXTENSION_HEADER)
      ).toBe(true);
    }

    host.calls.length = 0;
    expect(await piHostAdapter.sync(host.context)).toEqual([]);
    expect(host.calls).toEqual([]);

    expect(await piHostAdapter.remove(host.context)).toEqual([extensionDir]);
    expect(host.calls).toEqual([`removeDir:${extensionDir}`]);
    expect(host.files.size).toBe(0);
  });

  it('writes the six managed files before deleting the legacy single file through view/ops', async () => {
    const projectPath = path.join(tempDir, 'legacy-native-paths');
    const extensionDir = path.join(projectPath, '.pi', 'extensions', 'tspec');
    const legacyPath = resolveLegacyPiExtensionPath(projectPath);
    const host = createMemoryHost(projectPath, {
      '.pi/extensions/tspec.ts': `${PI_MANAGED_EXTENSION_HEADER}\n// legacy\n`,
    });

    const written = await piHostAdapter.sync(host.context);
    expect(written).toEqual([
      ...PI_EXTENSION_FILE_NAMES.map((name) => path.join(extensionDir, name)),
      legacyPath,
    ]);
    expect(host.calls).toEqual([
      ...PI_EXTENSION_FILE_NAMES.map((name) => `write:${path.join(extensionDir, name)}`),
      `remove:${legacyPath}`,
    ]);
    expect(host.files.has(legacyPath)).toBe(false);
  });

  it('keeps user-owned files inside the managed directory on sync and remove through view/ops', async () => {
    const projectPath = path.join(tempDir, 'user-owned-native-paths');
    const extensionDir = path.join(projectPath, '.pi', 'extensions', 'tspec');
    const initial: Record<string, string> = { '.pi/extensions/tspec/notes.ts': '// user\n' };
    for (const file of renderPiExtensionFiles()) {
      initial[file.path] = file.content;
    }
    const host = createMemoryHost(projectPath, initial);

    expect(await piHostAdapter.remove(host.context)).toEqual([]);
    expect(host.files.get(path.join(extensionDir, 'notes.ts'))).toBe('// user\n');
    expect(host.files.has(path.join(extensionDir, 'index.ts'))).toBe(true);

    const overridden = createMemoryHost(projectPath, {
      [path.join('.pi', 'extensions', 'tspec', LEGACY_PI_EXTENSION_FILE_NAMES[0])]: '// user plan\n',
    });
    expect(await piHostAdapter.sync(overridden.context)).toEqual(
      PI_EXTENSION_FILE_NAMES.map((name) => path.join(extensionDir, name))
    );
    expect(overridden.files.get(path.join(extensionDir, LEGACY_PI_EXTENSION_FILE_NAMES[0]))).toBe('// user plan\n');
    expect(overridden.files.has(path.join(extensionDir, 'index.ts'))).toBe(true);
  });

  it('removes only managed legacy modules while preserving user-owned legacy modules', async () => {
    const projectPath = path.join(tempDir, 'legacy-native-paths');
    const extensionDir = resolvePiExtensionDir(projectPath);
    for (const managed of LEGACY_PI_EXTENSION_FILE_NAMES) {
      const user = LEGACY_PI_EXTENSION_FILE_NAMES.find((name) => name !== managed)!;
      const host = createMemoryHost(projectPath, {
        [path.join('.pi', 'extensions', 'tspec', managed)]: `${PI_MANAGED_EXTENSION_HEADER}\n`,
        [path.join('.pi', 'extensions', 'tspec', user)]: '// user-owned\n',
      });

      await piHostAdapter.sync(host.context);
      expect(host.files.has(path.join(extensionDir, managed))).toBe(false);
      expect(host.files.get(path.join(extensionDir, user))).toBe('// user-owned\n');
      expect(host.calls).toContain(`remove:${path.join(extensionDir, managed)}`);
      expect(host.calls).not.toContain(`remove:${path.join(extensionDir, user)}`);
    }
  });

  it('resolves adapters.pi switch from declared store config in pointer repos without touching pointer config.yaml or store .pi', async () => {
    const storeRoot = path.join(tempDir, 'pi-store');
    createOpenSpecRoot(storeRoot);
    fs.writeFileSync(
      path.join(storeRoot, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\nadapters:\n  pi:\n    enabled: false\n',
      'utf-8'
    );
    await registerStore({
      id: 'pi-store',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir(),
    });

    const pointerRepo = path.join(tempDir, 'pointer-repo');
    const pointerConfigPath = path.join(pointerRepo, 'tspec', 'config.yaml');
    fs.mkdirSync(path.dirname(pointerConfigPath), { recursive: true });
    const pointerYaml = 'store: pi-store\n';
    fs.writeFileSync(pointerConfigPath, pointerYaml, 'utf-8');

    await new InitCommand({
      tools: 'pi',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(pointerRepo);

    const pointerExtensionDir = resolvePiExtensionDir(pointerRepo);
    expect(fs.existsSync(pointerExtensionDir)).toBe(false);
    expect(fs.readFileSync(pointerConfigPath, 'utf-8')).toBe(pointerYaml);

    fs.writeFileSync(
      path.join(storeRoot, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\nadapters:\n  pi:\n    enabled: true\n',
      'utf-8'
    );

    const dryPlan = await new UpdateCommand({ dryRun: true }).plan(pointerRepo);
    expect(dryPlan.changes).toContainEqual(
      expect.objectContaining({
        action: 'add',
        path: '.pi/extensions/tspec/index.ts',
        tool: 'pi',
      })
    );
    expect(fs.existsSync(pointerExtensionDir)).toBe(false);

    await new UpdateCommand().execute(pointerRepo);
    expect(fs.readdirSync(pointerExtensionDir).sort()).toEqual([...PI_EXTENSION_FILE_NAMES].sort());
    expect(fs.readFileSync(pointerConfigPath, 'utf-8')).toBe(pointerYaml);
    expect(fs.existsSync(path.join(storeRoot, '.pi'))).toBe(false);
  });

  it('registers portable tools and executes Org task reads directly against the built CLI without confirmation', async () => {
    const projectDir = path.join(tempDir, 'pi-runtime-project');
    fs.mkdirSync(projectDir, { recursive: true });
    expect(
      (await runCLI(['init', '--tools', 'pi', '--scope', 'project'], { cwd: projectDir, env: process.env })).exitCode
    ).toBe(0);
    fs.writeFileSync(path.join(projectDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');

    const created = JSON.parse(
      (await runCLI(['change', 'new', 'pi-change', '--clarified', '--json'], { cwd: projectDir, env: process.env })).stdout
    ) as { change: { path: string } };
    const changeDir = created.change.path;
    fs.rmSync(path.join(changeDir, '.openspec.yaml'), { force: true });
    fs.writeFileSync(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000001',
        'slug: pi-change',
        'state: active',
        'created: 2026-01-01',
        '',
      ].join('\n'),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(changeDir, 'proposal.org'),
      '* Why\nValidate Pi adapter execution directly against CLI.\n\n* What Changes\n- Run Pi tools.\n',
      'utf-8'
    );
    const tasksPath = path.join(changeDir, 'tasks.org');
    const initialTasks = [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '',
      '* TODO Existing task',
      ':PROPERTIES:',
      ':ID: t1',
      ':HANDLE: existing-task',
      ':END:',
      'Initial task.',
      '** Criteria',
      'Initial criteria passes.',
      '',
    ].join('\n');
    fs.writeFileSync(tasksPath, initialTasks, 'utf-8');

    const { tools, commands, events } = await loadGeneratedPiExtension(
      resolvePiExtensionFilePath(projectDir, 'index.ts')
    );
    expect([...tools.keys()].sort()).toEqual([
      'tspec_task_next',
      'tspec_task_ready',
      'tspec_task_show',
      'tspec_task_tree',
      'tspec_validate',
    ]);
    expect(commands).toEqual([]);
    expect([...events].sort()).toEqual([
      'agent_before_settle',
      'agent_settled',
      'before_agent_start',
      'session_compact',
      'session_shutdown',
      'session_start',
      'tool_call',
      'tool_result',
      'turn_end',
    ]);
    for (const tool of tools.values()) {
      expect(tool.parameters.type).toBe('object');
      expect(typeof tool.execute).toBe('function');
    }
    const nextProperties = tools.get('tspec_task_next')!.parameters.properties as Record<
      string,
      { enum?: string[] }
    >;
    expect(nextProperties.role?.enum).toEqual(['solo', 'planner', 'executor', 'verifier']);
    expect(
      (tools.get('tspec_task_next')!.parameters.required as string[])
    ).toEqual(['change']);

    const strictCtx = {
      cwd: projectDir,
      ui: {
        confirm(): never {
          throw new Error('Pi extension must never prompt ctx.ui.confirm');
        },
      },
    };

    // Read operations: tree, show, next, ready
    const treeRes = await tools.get('tspec_task_tree')!.execute(
      'call-tree',
      { change: 'pi-change', id: '1', depth: '2' },
      undefined,
      undefined,
      strictCtx
    );
    expect(treeRes.details).toMatchObject({
      change: 'pi-change',
      depth: 2,
      focus: 'existing-task',
      nodes: [{ handle: 'existing-task', shortId: 't1', state: 'TODO', title: 'Existing task', childCount: 0 }],
    });

    const showRes = await tools.get('tspec_task_show')!.execute(
      'call-show',
      { change: 'pi-change', taskId: 'id:t1', sections: 'description,criteria,evidence,custom' },
      undefined,
      undefined,
      strictCtx
    );
    expect(showRes.details).toMatchObject({
      change: 'pi-change',
      task: { id: 't1', criteria: 'Initial criteria passes.' },
    });
    expect((showRes.details as { task: Record<string, unknown> }).task).not.toHaveProperty('orgId');
    expect((showRes.details as { task: Record<string, unknown> }).task).not.toHaveProperty('position');

    const nextRes = await tools.get('tspec_task_next')!.execute(
      'call-next',
      { change: 'pi-change' },
      undefined,
      undefined,
      strictCtx
    );
    expect(nextRes.details).toMatchObject({
      groups: [
        {
          change: 'pi-change',
          tasks: [{ task: 'existing-task', title: 'Existing task' }],
        },
      ],
    });

    const notReadyRes = await tools.get('tspec_task_ready')!.execute(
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

  }, 60_000);

  it('relays native stable selectors and start guidance from the CLI', async () => {
    const projectDir = path.join(tempDir, 'native-task-pi');
    const changeDir = path.join(projectDir, 'tspec', 'changes', 'native');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    const tasksPath = path.join(changeDir, 'tasks.org');
    const header = '#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING | DONE CANCELLED\n';
    const task = (id: string) =>
      `* TODO ${id}\n:PROPERTIES:\n:ID: ${id}\n:HANDLE: ${id}\n:END:\n`;
    fs.writeFileSync(tasksPath, header + task('a') + task('b'));
    const tools = await loadGeneratedPiTools(writeGeneratedPiExtension(projectDir));
    const ctx = { cwd: projectDir };
    const invoke = (name: string, params = {}) => tools.get(name)!.execute('native', { change: 'native', ...params }, undefined, undefined, ctx);
    const started = await invoke('tspec_task_next', { start: true, role: 'executor' });
    expect(started.details).toMatchObject({ details: { next: { orgId: 'a', taskState: 'DOING' }, guidance: { code: 'review_task_granularity' } } });
    // The optional role is forwarded verbatim to `tspec task next --role`.
    expect(started.details).toMatchObject({ role: 'executor' });
    expect((started.details as { roleContract?: string }).roleContract ?? '').toContain(
      'Read tasks.org; do not edit it, reorder or split the task graph, or change states other than submitting your own task.'
    );
    expect((started.details as { roleContract?: string }).roleContract ?? '').toContain(
      ROLE_SET_CHANGE_PAUSE
    );
    await expect(invoke('tspec_task_next', { start: true, role: 'architect' })).rejects.toMatchObject({
      name: 'TspecCliError',
      code: 'task_error',
    });
    await expect(invoke('tspec_task_next', { start: true, role: 'architect' })).rejects.toThrow(
      /Invalid role/
    );
    fs.writeFileSync(tasksPath, header + task('b') + task('a').replace('TODO', 'DOING'));
    const shown = await invoke('tspec_task_show', { taskId: 'id:a' });
    expect(shown.details).toMatchObject({ task: { id: 'a' } });
    expect((shown.details as { task: Record<string, unknown> }).task).not.toHaveProperty('orgId');
    expect((shown.details as { task: Record<string, unknown> }).task).not.toHaveProperty('position');
  });

  it('returns declared :ROLE: and :EFFORT: hints from task reads and runnable candidates unchanged', async () => {
    const projectDir = path.join(tempDir, 'prompt-hints-pi');
    const changeDir = path.join(projectDir, 'tspec', 'changes', 'hints');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
    fs.writeFileSync(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Verifier leaf',
        ':PROPERTIES:',
        ':ID: a',
        ':HANDLE: verifier-leaf',
        ':ROLE: verifier',
        ':EFFORT: S',
        ':END:',
        '',
        '* TODO Plain leaf',
        ':PROPERTIES:',
        ':ID: b',
        ':HANDLE: plain-leaf',
        ':END:',
        '',
      ].join('\n'),
      'utf-8'
    );
    const tools = await loadGeneratedPiTools(writeGeneratedPiExtension(projectDir));
    const ctx = { cwd: projectDir };
    const invoke = (name: string, params = {}) =>
      tools.get(name)!.execute('hints', { change: 'hints', ...params }, undefined, undefined, ctx);

    // `:ROLE:`/`:EFFORT:` are weak hints: read back verbatim, never interpreted by the host.
    const treeRes = await invoke('tspec_task_tree');
    expect(treeRes.details).toMatchObject({
      nodes: [
        { handle: 'verifier-leaf', shortId: 'a' },
        { handle: 'plain-leaf', shortId: 'b' },
      ],
    });
    const plainListed = (treeRes.details as { nodes: Array<Record<string, unknown>> }).nodes[1];
    expect(plainListed).not.toHaveProperty('taskRole');
    expect(plainListed).not.toHaveProperty('effort');

    const showRes = await invoke('tspec_task_show', { taskId: 'id:a', sections: 'description,criteria,evidence,custom' });
    expect(showRes.details).toMatchObject({
      task: { id: 'a' },
    });

    const runnableRes = await invoke('tspec_task_next', { runnable: true });
    expect(runnableRes.details).toMatchObject({
      runnable: {
        startable: [
          expect.objectContaining({ id: 'a', taskRole: 'verifier', effort: 'S' }),
          expect.objectContaining({ id: 'b' }),
        ],
      },
    });
    const startable = (
      runnableRes.details as { runnable: { startable: Array<Record<string, unknown>> } }
    ).runnable.startable;
    const plainRunnable = startable.find((candidate) => candidate.id === 'b')!;
    expect(plainRunnable).not.toHaveProperty('taskRole');
    expect(plainRunnable).not.toHaveProperty('effort');
  });

  it('forwards --waves verbatim and surfaces the CLI structured error without retrying', async () => {
    const projectDir = path.join(tempDir, 'waves-pi');
    fs.mkdirSync(projectDir, { recursive: true });
    const tools = await loadGeneratedPiTools(writeGeneratedPiExtension(projectDir));

    const nextParameters = tools.get('tspec_task_next')!.parameters.properties as Record<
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

    const savedBin = process.env.TSPEC_BIN;
    const savedArgs = process.env.TSPEC_CLI_ARGS;
    process.env.TSPEC_BIN = process.execPath;
    process.env.TSPEC_CLI_ARGS = JSON.stringify([stubPath]);
    const readCalls = () =>
      fs.readFileSync(callsPath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as string[]);
    try {
      const ctx = { cwd: projectDir };
      const invoke = (id: string, params: Record<string, unknown>) =>
        tools.get('tspec_task_next')!.execute(id, { change: 'hints', ...params }, undefined, undefined, ctx);

      const wavesRes = await invoke('waves-forward', { runnable: true, waves: true });
      // Wave payloads pass through untouched, hints included.
      expect(wavesRes.details).toEqual(stubPayload);
      expect(readCalls()).toEqual([
        ['task', 'next', '--change', 'hints', '--json', '--runnable', '--waves'],
      ]);

      // `waves` without `runnable` is the CLI's rejection to make: the host neither
      // injects --runnable nor drops --waves nor retries with another shape.
      await expect(invoke('waves-error', { waves: true })).rejects.toMatchObject({
        name: 'TspecCliError',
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
      if (savedBin === undefined) delete process.env.TSPEC_BIN;
      else process.env.TSPEC_BIN = savedBin;
      if (savedArgs === undefined) delete process.env.TSPEC_CLI_ARGS;
      else process.env.TSPEC_CLI_ARGS = savedArgs;
    }
  });

  it('runs tspec_validate and propagates structured CLI and environment errors without fallback', async () => {
    const projectDir = path.join(tempDir, 'pi-validate-project');
    fs.mkdirSync(projectDir, { recursive: true });
    expect(
      (await runCLI(['init', '--tools', 'pi', '--scope', 'project'], { cwd: projectDir, env: process.env })).exitCode
    ).toBe(0);
    fs.writeFileSync(path.join(projectDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');

    const created = JSON.parse(
      (await runCLI(['change', 'new', 'pi-val-change', '--clarified', '--json'], { cwd: projectDir, env: process.env })).stdout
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
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Task one',
        ':PROPERTIES:',
        ':ID: v1',
        ':END:',
        'Task one.',
        '** Criteria',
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

    const tools = await loadGeneratedPiTools(resolvePiExtensionFilePath(projectDir, 'index.ts'));
    const strictCtx = {
      cwd: projectDir,
      ui: {
        confirm(): never {
          throw new Error('Pi extension must never prompt ctx.ui.confirm');
        },
      },
    };

    // Validate change (with explicit cwd param overriding ctx).
    const validateValid = await tools.get('tspec_validate')!.execute(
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
    const validateInvalid = await tools.get('tspec_validate')!.execute(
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
      tools.get('tspec_task_ready')!.execute(
        'call-ready-missing',
        { change: 'non-existent-change' },
        undefined,
        undefined,
        strictCtx
      )
    ).rejects.toMatchObject({
      name: 'TspecCliError',
    });

    // Malformed TSPEC_CLI_ARGS fails explicitly with invalid_cli_args_env.
    const prevCliArgs = process.env.TSPEC_CLI_ARGS;
    process.env.TSPEC_CLI_ARGS = '{not-json';
    try {
      await expect(
        tools.get('tspec_task_tree')!.execute(
          'call-bad-env',
          { change: 'pi-val-change' },
          undefined,
          undefined,
          strictCtx
        )
      ).rejects.toMatchObject({
        name: 'TspecCliError',
        code: 'invalid_cli_args_env',
      });
    } finally {
      if (prevCliArgs === undefined) delete process.env.TSPEC_CLI_ARGS;
      else process.env.TSPEC_CLI_ARGS = prevCliArgs;
    }
  }, 30_000);

  it('supports --store targeting from a component repo without local openspec/ and propagates invalid store errors', async () => {
    const storeRoot = path.join(tempDir, 'shared-org-store');
    createOpenSpecRoot(storeRoot);
    fs.writeFileSync(path.join(storeRoot, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
    await registerStore({
      id: 'shared-org',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir(),
    });

    const storeChange = JSON.parse(
      (await runCLI(['change', 'new', 'store-change', '--clarified', '--json'], { cwd: storeRoot, env: process.env })).stdout
    ) as { change: { path: string } };
    const storeTasksPath = path.join(storeChange.change.path, 'tasks.org');
    fs.writeFileSync(
      storeTasksPath,
      [
        '#+TITLE: Tasks',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Store task',
        ':PROPERTIES:',
        ':ID: s1',
        ':HANDLE: store-task',
        ':END:',
        'Shared store task.',
        '** Criteria',
        'Store check passes.',
        '',
      ].join('\n'),
      'utf-8'
    );

    const componentRepo = path.join(tempDir, 'component-repo');
    fs.mkdirSync(componentRepo, { recursive: true });
    const tools = await loadGeneratedPiTools(writeGeneratedPiExtension(componentRepo));

    const treeRes = await tools.get('tspec_task_tree')!.execute(
      'store-tree',
      { change: 'store-change', store: 'shared-org', cwd: componentRepo }
    );
    expect(treeRes.details).toMatchObject({
      change: 'store-change',
      depth: 1,
      focus: null,
      nodes: [{ handle: 'store-task', shortId: 's1', state: 'TODO', title: 'Store task', childCount: 0 }],
    });

    const startRes = await tools.get('tspec_task_next')!.execute(
      'store-start',
      { change: 'store-change', store: 'shared-org', cwd: componentRepo, start: true }
    );
    expect(startRes.details).toMatchObject({ applied: true, operation: 'start-next' });
    expect(fs.readFileSync(storeTasksPath, 'utf-8')).toContain('* DOING Store task');
    expect(fs.existsSync(path.join(componentRepo, 'openspec'))).toBe(false);

    await expect(
      tools.get('tspec_task_tree')!.execute(
        'bad-store',
        { change: 'store-change', store: 'missing-store', cwd: componentRepo }
      )
    ).rejects.toMatchObject({
      name: 'TspecCliError',
      code: 'unknown_store',
    });
  });
});
