import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getGlobalDataDir, registerStore } from '../../../src/core/index.js';
import { InitCommand } from '../../../src/core/init.js';
import { UpdateCommand } from '../../../src/core/update.js';
import type { HostAdapterDefinition } from '../../../src/core/host-adapters/index.js';
import { createOpenSpecRoot } from '../../helpers/openspec-fixtures.js';
import { runCLI } from '../../helpers/run-cli.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

const MANAGED_HEADER = '// openspec-managed-adapter: v1';

function createFixtureAdapters(): readonly HostAdapterDefinition[] {
  const piEntry = (projectPath: string) => path.join(projectPath, '.pi', 'extensions', 'openspec.ts');
  const mcpEntry = (projectPath: string) => path.join(projectPath, '.codex', 'openspec-mcp.json');

  return [
    {
      id: 'pi',
      toolIds: ['pi'],
      async sync(context) {
        const target = piEntry(context.projectPath);
        await context.ops.writeFile(
          target,
          `${MANAGED_HEADER}\nexport const planningRoot = ${JSON.stringify(context.planningRoot)};\n`,
          'pi'
        );
        return [target];
      },
      async remove(context) {
        const target = piEntry(context.projectPath);
        if (!context.view.exists(target)) return [];
        const content = context.view.read(target);
        if (!content.startsWith(MANAGED_HEADER)) return [];
        await context.ops.removeFile(target, 'pi');
        return [target];
      },
    },
    {
      id: 'mcp',
      toolIds: ['codex'],
      mcpHostByToolId: { codex: 'codex' },
      async sync(context) {
        const target = mcpEntry(context.projectPath);
        await context.ops.writeFile(
          target,
          `${MANAGED_HEADER}\n${JSON.stringify({ planningRoot: context.planningRoot, hosts: context.matchedTools })}\n`,
          'codex'
        );
        return [target];
      },
      async remove(context) {
        const target = mcpEntry(context.projectPath);
        if (!context.view.exists(target)) return [];
        const content = context.view.read(target);
        if (!content.startsWith(MANAGED_HEADER)) return [];
        await context.ops.removeFile(target, 'codex');
        return [target];
      },
    },
  ];
}

describe('host-adapters init/update lifecycle and dry-run sync', () => {
  let tempDir: string;
  let adapters: readonly HostAdapterDefinition[];
  let prevXdgConfig: string | undefined;
  let prevXdgData: string | undefined;

  beforeEach(() => {
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-adapter-sync-')));
    adapters = createFixtureAdapters();
    prevXdgConfig = process.env.XDG_CONFIG_HOME;
    prevXdgData = process.env.XDG_DATA_HOME;
    process.env.XDG_CONFIG_HOME = path.join(tempDir, 'xdg-config');
    process.env.XDG_DATA_HOME = path.join(tempDir, 'xdg-data');
  });

  afterEach(() => {
    if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdgConfig;
    if (prevXdgData === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdgData;
    cleanupTempPath(tempDir);
  });

  it('syncs enabled entries on init/update, removes managed entries on disable while keeping user files and skills, and plans dry-run writes/removals', async () => {
    const projectDir = path.join(tempDir, 'local-project');
    fs.mkdirSync(projectDir, { recursive: true });
    const unrelatedFile = path.join(projectDir, '.pi', 'custom-user.ts');
    fs.mkdirSync(path.dirname(unrelatedFile), { recursive: true });
    fs.writeFileSync(unrelatedFile, '// user-owned extension\n', 'utf-8');

    // Initial init defaults enabled -> creates managed Pi entry and skills, leaves unrelated & global config untouched.
    await new InitCommand({
      tools: 'pi,codex',
      interactive: false,
      animation: false,
      scope: 'project',
      hostAdapters: adapters,
    }).execute(projectDir);

    const piEntry = path.join(projectDir, '.pi', 'extensions', 'openspec.ts');
    const mcpEntry = path.join(projectDir, '.codex', 'openspec-mcp.json');
    expect(fs.existsSync(piEntry)).toBe(true);
    expect(fs.existsSync(mcpEntry)).toBe(true);
    expect(fs.existsSync(path.join(projectDir, '.agents', 'skills', 'openspec-apply-change', 'SKILL.md'))).toBe(true);
    expect(fs.readFileSync(unrelatedFile, 'utf-8')).toBe('// user-owned extension\n');
    expect(fs.existsSync(path.join(tempDir, 'xdg-config', 'openspec'))).toBe(false);

    // Disable Pi via config.yaml and opt out Codex MCP host via hosts.codex: false
    const configPath = path.join(projectDir, 'openspec', 'config.yaml');
    const originalConfig = fs.readFileSync(configPath, 'utf-8');
    const updatedConfig =
      originalConfig +
      ['adapters:', '  pi:', '    enabled: false', '  mcp:', '    hosts:', '      codex: false'].join('\n') +
      '\n';
    fs.writeFileSync(configPath, updatedConfig, 'utf-8');

    // Dry-run plans both removals without modifying disk
    const dryPlan = await new UpdateCommand({
      dryRun: true,
      hostAdapters: adapters,
    }).plan(projectDir);
    const removedPaths = dryPlan.changes
      .filter((change) => change.action === 'delete')
      .map((change) => change.path);
    expect(removedPaths).toContain('.pi/extensions/openspec.ts');
    expect(removedPaths).toContain('.codex/openspec-mcp.json');
    expect(fs.existsSync(piEntry)).toBe(true);
    expect(fs.existsSync(mcpEntry)).toBe(true);

    // Real update removes only OpenSpec-managed adapter files, keeping user-owned file & skills & CLI working
    await new UpdateCommand({ hostAdapters: adapters }).execute(projectDir);
    expect(fs.existsSync(piEntry)).toBe(false);
    expect(fs.existsSync(mcpEntry)).toBe(false);
    expect(fs.readFileSync(unrelatedFile, 'utf-8')).toBe('// user-owned extension\n');
    expect(fs.existsSync(path.join(projectDir, '.agents', 'skills', 'openspec-apply-change', 'SKILL.md'))).toBe(true);
    expect(fs.readFileSync(configPath, 'utf-8')).toBe(updatedConfig);

    // User-owned file occupying managed path without header is preserved when disabled
    fs.mkdirSync(path.dirname(piEntry), { recursive: true });
    fs.writeFileSync(piEntry, '// customized manually by user\n', 'utf-8');
    await new UpdateCommand({ hostAdapters: adapters }).execute(projectDir);
    expect(fs.readFileSync(piEntry, 'utf-8')).toBe('// customized manually by user\n');

    // CLI continues working normally with adapters disabled
    const statusRes = await runCLI(['status', '--json'], { cwd: projectDir });
    expect(statusRes.exitCode, statusRes.stderr + statusRes.stdout).toBe(0);
  });

  it('resolves adapters switches from the store config in a pointer repo without modifying pointer config.yaml', async () => {
    const storeRoot = path.join(tempDir, 'shared-store');
    createOpenSpecRoot(storeRoot);
    fs.writeFileSync(
      path.join(storeRoot, 'openspec', 'config.yaml'),
      [
        'schema: spec-driven-org',
        'adapters:',
        '  pi:',
        '    enabled: false',
        '  mcp:',
        '    enabled: true',
        '    hosts:',
        '      codex: true',
      ].join('\n') + '\n',
      'utf-8'
    );
    await registerStore({
      id: 'shared-store',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir(),
    });

    const pointerRepo = path.join(tempDir, 'pointer-repo');
    const pointerConfigPath = path.join(pointerRepo, 'openspec', 'config.yaml');
    fs.mkdirSync(path.dirname(pointerConfigPath), { recursive: true });
    const pointerYaml = 'store: shared-store\n';
    fs.writeFileSync(pointerConfigPath, pointerYaml, 'utf-8');

    // Init in pointer repo: resolves store config -> Pi disabled, Codex MCP enabled targeting storeRoot
    await new InitCommand({
      tools: 'pi,codex',
      interactive: false,
      animation: false,
      scope: 'project',
      hostAdapters: adapters,
    }).execute(pointerRepo);

    const piEntry = path.join(pointerRepo, '.pi', 'extensions', 'openspec.ts');
    const mcpEntry = path.join(pointerRepo, '.codex', 'openspec-mcp.json');
    expect(fs.existsSync(piEntry)).toBe(false);
    expect(fs.existsSync(mcpEntry)).toBe(true);
    expect(fs.readFileSync(mcpEntry, 'utf-8')).toContain(JSON.stringify(storeRoot));
    expect(fs.readFileSync(pointerConfigPath, 'utf-8')).toBe(pointerYaml);

    // Flip switches in store config -> UpdateCommand in pointer repo follows store config cleanly
    fs.writeFileSync(
      path.join(storeRoot, 'openspec', 'config.yaml'),
      [
        'schema: spec-driven-org',
        'adapters:',
        '  pi:',
        '    enabled: true',
        '  mcp:',
        '    enabled: false',
      ].join('\n') + '\n',
      'utf-8'
    );

    const dryPlan = await new UpdateCommand({
      dryRun: true,
      hostAdapters: adapters,
    }).plan(pointerRepo);
    expect(dryPlan.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'add', path: '.pi/extensions/openspec.ts' }),
        expect.objectContaining({ action: 'delete', path: '.codex/openspec-mcp.json' }),
      ])
    );

    await new UpdateCommand({ hostAdapters: adapters }).execute(pointerRepo);
    expect(fs.existsSync(piEntry)).toBe(true);
    expect(fs.existsSync(mcpEntry)).toBe(false);
    expect(fs.readFileSync(pointerConfigPath, 'utf-8')).toBe(pointerYaml);
    expect(fs.existsSync(path.join(storeRoot, '.pi'))).toBe(false);
  });
});
