import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { getGlobalDataDir, registerStore } from '../../../src/core/index.js';
import { InitCommand } from '../../../src/core/init.js';
import { UpdateCommand } from '../../../src/core/update.js';
import {
  ANTIGRAVITY_MANAGED_MARKER,
  ANTIGRAVITY_MANAGED_MARKER_CONTENT,
  CODEX_MCP_BEGIN_MARKER,
  CODEX_MCP_END_MARKER,
} from '../../../src/integrations/mcp/index.js';
import { createOpenSpecRoot } from '../../helpers/openspec-fixtures.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

describe('MCP project-scoped host config sync (Codex + Antigravity)', () => {
  let tempDir: string;
  let savedEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    savedEnv = { ...process.env };
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-mcp-sync-')));
    const homeDir = path.join(tempDir, 'home');
    const xdgConfig = path.join(tempDir, 'xdg-config');
    const xdgData = path.join(tempDir, 'xdg-data');
    const codexHome = path.join(tempDir, 'codex-home');
    for (const dir of [homeDir, xdgConfig, xdgData, codexHome]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    process.env.HOME = homeDir;
    process.env.USERPROFILE = homeDir;
    process.env.XDG_CONFIG_HOME = xdgConfig;
    process.env.XDG_DATA_HOME = xdgData;
    process.env.CODEX_HOME = codexHome;
  });

  afterEach(() => {
    process.env = savedEnv;
    cleanupTempPath(tempDir);
  });

  it('syncs valid .codex/config.toml (parsed with smol-toml) and .agents/plugins/openspec without touching global config', async () => {
    const projectDir = path.join(tempDir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });

    await new InitCommand({
      tools: 'codex,antigravity',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(projectDir);

    const codexConfigPath = path.join(projectDir, '.codex', 'config.toml');
    expect(fs.existsSync(codexConfigPath)).toBe(true);
    const codexTomlText = fs.readFileSync(codexConfigPath, 'utf-8');
    expect(codexTomlText).toContain(CODEX_MCP_BEGIN_MARKER);
    expect(codexTomlText).toContain(CODEX_MCP_END_MARKER);
    const parsedCodex = parseToml(codexTomlText) as {
      mcp_servers?: Record<string, { command?: string; args?: string[] }>;
    };
    expect(parsedCodex.mcp_servers?.openspec).toEqual({
      command: 'openspec',
      args: ['mcp'],
    });

    const pluginDir = path.join(projectDir, '.agents', 'plugins', 'openspec');
    expect(JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf-8'))).toEqual({
      name: 'openspec',
    });
    expect(JSON.parse(fs.readFileSync(path.join(pluginDir, 'mcp_config.json'), 'utf-8'))).toEqual({
      mcpServers: {
        openspec: {
          command: 'openspec',
          args: ['mcp'],
        },
      },
    });
    // Antigravity sync manages MCP config only: no worktree guard hooks or policy rules.
    expect(fs.existsSync(path.join(pluginDir, 'hooks.json'))).toBe(false);
    expect(fs.existsSync(path.join(pluginDir, 'rules'))).toBe(false);
    expect(fs.readFileSync(path.join(pluginDir, ANTIGRAVITY_MANAGED_MARKER), 'utf-8')).toBe(
      ANTIGRAVITY_MANAGED_MARKER_CONTENT
    );
    // Must NOT use .agents/mcp_config.json
    expect(fs.existsSync(path.join(projectDir, '.agents', 'mcp_config.json'))).toBe(false);

    // Zero writes to global user configs
    expect(fs.existsSync(path.join(process.env.HOME!, '.codex', 'config.toml'))).toBe(false);
    expect(fs.existsSync(path.join(process.env.HOME!, '.gemini', 'config', 'mcp_config.json'))).toBe(false);
    expect(fs.existsSync(path.join(process.env.CODEX_HOME!, 'config.toml'))).toBe(false);
    expect(fs.existsSync(path.join(process.env.XDG_CONFIG_HOME!, 'openspec'))).toBe(false);
  });

  it('preserves unrelated TOML tables/comments and user-owned [mcp_servers.openspec] or Antigravity plugin', async () => {
    const projectDir = path.join(tempDir, 'preserve-project');
    const codexConfigPath = path.join(projectDir, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(codexConfigPath), { recursive: true });
    const initialUserToml = [
      '# User Codex configuration',
      'model = "o3"',
      '',
      '[profiles.fast]',
      'approval_policy = "on-request"',
      '',
      '[mcp_servers.other]',
      'command = "npx"',
      'args = ["-y", "other-mcp"]',
      '',
    ].join('\n');
    fs.writeFileSync(codexConfigPath, initialUserToml, 'utf-8');

    await new InitCommand({
      tools: 'codex,antigravity',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(projectDir);

    const syncedToml = fs.readFileSync(codexConfigPath, 'utf-8');
    expect(syncedToml.startsWith(initialUserToml)).toBe(true);
    const parsedSynced = parseToml(syncedToml) as {
      model?: string;
      profiles?: Record<string, { approval_policy?: string }>;
      mcp_servers?: Record<string, { command?: string; args?: string[] }>;
    };
    expect(parsedSynced.model).toBe('o3');
    expect(parsedSynced.profiles?.fast?.approval_policy).toBe('on-request');
    expect(parsedSynced.mcp_servers?.other).toEqual({ command: 'npx', args: ['-y', 'other-mcp'] });
    expect(parsedSynced.mcp_servers?.openspec).toEqual({ command: 'openspec', args: ['mcp'] });

    // Disable MCP -> strips only the managed block and restores exact user TOML
    const configPath = path.join(projectDir, 'openspec', 'config.yaml');
    fs.appendFileSync(configPath, 'adapters:\n  mcp:\n    enabled: false\n', 'utf-8');
    await new UpdateCommand().execute(projectDir);

    expect(fs.readFileSync(codexConfigPath, 'utf-8')).toBe(initialUserToml);
    expect(fs.existsSync(path.join(projectDir, '.agents', 'plugins', 'openspec'))).toBe(false);

    // User-owned [mcp_servers.openspec] outside managed block and user-owned plugin lacking marker are never overwritten or deleted
    const customProject = path.join(tempDir, 'user-owned-project');
    const customCodex = path.join(customProject, '.codex', 'config.toml');
    const userOwnedToml = [
      '[mcp_servers.openspec]',
      'command = "/usr/local/bin/custom-openspec"',
      'args = ["mcp", "--custom"]',
      '',
    ].join('\n');
    fs.mkdirSync(path.dirname(customCodex), { recursive: true });
    fs.writeFileSync(customCodex, userOwnedToml, 'utf-8');

    const customPluginDir = path.join(customProject, '.agents', 'plugins', 'openspec');
    fs.mkdirSync(customPluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(customPluginDir, 'plugin.json'),
      JSON.stringify({ name: 'openspec', description: 'user custom' }),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(customPluginDir, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { openspec: { command: 'custom', args: [] } } }),
      'utf-8'
    );

    await new InitCommand({
      tools: 'codex,antigravity',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(customProject);

    expect(fs.readFileSync(customCodex, 'utf-8')).toBe(userOwnedToml);
    expect(fs.existsSync(path.join(customPluginDir, ANTIGRAVITY_MANAGED_MARKER))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(customPluginDir, 'plugin.json'), 'utf-8'))).toEqual({
      name: 'openspec',
      description: 'user custom',
    });

    // Disabling MCP must not delete user-owned entries either
    fs.appendFileSync(
      path.join(customProject, 'openspec', 'config.yaml'),
      'adapters:\n  mcp:\n    enabled: false\n',
      'utf-8'
    );
    await new UpdateCommand().execute(customProject);
    expect(fs.readFileSync(customCodex, 'utf-8')).toBe(userOwnedToml);
    expect(fs.existsSync(path.join(customPluginDir, 'mcp_config.json'))).toBe(true);
  });

  it('cleans up legacy Antigravity worktree hook and rule files while preserving user-owned plugin dirs', async () => {
    // Managed plugin dir from an older OpenSpec version that still shipped hooks and rules.
    const projectDir = path.join(tempDir, 'legacy-managed-project');
    fs.mkdirSync(projectDir, { recursive: true });
    await new InitCommand({
      tools: 'codex,antigravity',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(projectDir);

    const pluginDir = path.join(projectDir, '.agents', 'plugins', 'openspec');
    fs.mkdirSync(path.join(pluginDir, 'rules'), { recursive: true });
    fs.writeFileSync(
      path.join(pluginDir, 'hooks.json'),
      JSON.stringify({ hooks: { PreToolUse: [] } }),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(pluginDir, 'rules', 'AGENTS.md'),
      '# OpenSpec worktree policy\n',
      'utf-8'
    );

    const dryRun = await new UpdateCommand({ dryRun: true }).plan(projectDir);
    expect(dryRun.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'delete',
          path: '.agents/plugins/openspec/hooks.json',
          tool: 'antigravity',
        }),
        expect.objectContaining({
          action: 'delete',
          path: '.agents/plugins/openspec/rules/AGENTS.md',
          tool: 'antigravity',
        }),
      ])
    );
    expect(fs.existsSync(path.join(pluginDir, 'hooks.json'))).toBe(true);

    await new UpdateCommand().execute(projectDir);
    expect(fs.existsSync(path.join(pluginDir, 'hooks.json'))).toBe(false);
    expect(fs.existsSync(path.join(pluginDir, 'rules'))).toBe(false);
    expect(fs.existsSync(path.join(pluginDir, 'mcp_config.json'))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, ANTIGRAVITY_MANAGED_MARKER))).toBe(true);

    // User-owned plugin dir without the managed marker keeps its own hooks and rules.
    const userProject = path.join(tempDir, 'legacy-user-project');
    const userPluginDir = path.join(userProject, '.agents', 'plugins', 'openspec');
    fs.mkdirSync(path.join(userPluginDir, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(userPluginDir, 'hooks.json'), '{"hooks":{}}\n', 'utf-8');
    fs.writeFileSync(path.join(userPluginDir, 'rules', 'AGENTS.md'), '# user rules\n', 'utf-8');

    await new InitCommand({
      tools: 'codex,antigravity',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(userProject);

    expect(fs.readFileSync(path.join(userPluginDir, 'hooks.json'), 'utf-8')).toBe('{"hooks":{}}\n');
    expect(fs.readFileSync(path.join(userPluginDir, 'rules', 'AGENTS.md'), 'utf-8')).toBe('# user rules\n');
    expect(fs.existsSync(path.join(userPluginDir, ANTIGRAVITY_MANAGED_MARKER))).toBe(false);
  });

  it('supports per-host toggles (adapters.mcp.hosts.<host>: false), empty file deletion on remove, and --dry-run planning', async () => {
    const projectDir = path.join(tempDir, 'per-host-project');
    fs.mkdirSync(projectDir, { recursive: true });

    await new InitCommand({
      tools: 'codex,antigravity',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(projectDir);

    const codexConfigPath = path.join(projectDir, '.codex', 'config.toml');
    const pluginDir = path.join(projectDir, '.agents', 'plugins', 'openspec');
    expect(fs.existsSync(codexConfigPath)).toBe(true);
    expect(fs.existsSync(pluginDir)).toBe(true);

    // Disable only Antigravity via hosts.antigravity: false while keeping Codex enabled
    const configPath = path.join(projectDir, 'openspec', 'config.yaml');
    const baseConfig = fs.readFileSync(configPath, 'utf-8');
    fs.writeFileSync(
      configPath,
      `${baseConfig}adapters:\n  mcp:\n    hosts:\n      antigravity: false\n`,
      'utf-8'
    );

    const dryAntigravityOff = await new UpdateCommand({ dryRun: true }).plan(projectDir);
    expect(dryAntigravityOff.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'delete', path: '.agents/plugins/openspec/plugin.json', tool: 'antigravity' }),
        expect.objectContaining({ action: 'delete', path: '.agents/plugins/openspec/mcp_config.json', tool: 'antigravity' }),
        expect.objectContaining({ action: 'delete', path: '.agents/plugins/openspec/.openspec-managed', tool: 'antigravity' }),
      ])
    );
    expect(
      dryAntigravityOff.changes.some(
        (c) => c.path.includes('hooks.json') || c.path.includes('rules/')
      )
    ).toBe(false);
    expect(dryAntigravityOff.changes.some((c) => c.path === '.codex/config.toml')).toBe(false);
    expect(fs.existsSync(pluginDir)).toBe(true);

    await new UpdateCommand().execute(projectDir);
    expect(fs.existsSync(pluginDir)).toBe(false);
    expect(fs.existsSync(codexConfigPath)).toBe(true);

    // Flip: re-enable Antigravity and disable Codex -> deletes empty .codex/config.toml and restores plugin
    fs.writeFileSync(
      configPath,
      `${baseConfig}adapters:\n  mcp:\n    hosts:\n      codex: false\n      antigravity: true\n`,
      'utf-8'
    );

    const dryFlip = await new UpdateCommand({ dryRun: true }).plan(projectDir);
    expect(dryFlip.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'delete', path: '.codex/config.toml', tool: 'codex' }),
        expect.objectContaining({ action: 'add', path: '.agents/plugins/openspec/plugin.json', tool: 'antigravity' }),
        expect.objectContaining({ action: 'add', path: '.agents/plugins/openspec/mcp_config.json', tool: 'antigravity' }),
        expect.objectContaining({ action: 'add', path: '.agents/plugins/openspec/.openspec-managed', tool: 'antigravity' }),
      ])
    );
    expect(dryFlip.changes.some((c) => c.path.includes('hooks.json') || c.path.includes('rules/'))).toBe(
      false
    );
    expect(fs.existsSync(codexConfigPath)).toBe(true);
    expect(fs.existsSync(pluginDir)).toBe(false);

    await new UpdateCommand().execute(projectDir);
    expect(fs.existsSync(codexConfigPath)).toBe(false);
    expect(fs.existsSync(path.join(pluginDir, 'mcp_config.json'))).toBe(true);
  });

  it('resolves adapters.mcp switches from the store config in a pointer repo without modifying pointer config.yaml', async () => {
    const storeRoot = path.join(tempDir, 'shared-store');
    createOpenSpecRoot(storeRoot);
    fs.writeFileSync(
      path.join(storeRoot, 'openspec', 'config.yaml'),
      [
        'schema: spec-driven-org',
        'adapters:',
        '  mcp:',
        '    hosts:',
        '      codex: true',
        '      antigravity: false',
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

    await new InitCommand({
      tools: 'codex,antigravity',
      interactive: false,
      animation: false,
      scope: 'project',
    }).execute(pointerRepo);

    expect(fs.existsSync(path.join(pointerRepo, '.codex', 'config.toml'))).toBe(true);
    expect(fs.existsSync(path.join(pointerRepo, '.agents', 'plugins', 'openspec'))).toBe(false);
    expect(fs.existsSync(path.join(storeRoot, '.codex'))).toBe(false);
    expect(fs.readFileSync(pointerConfigPath, 'utf-8')).toBe(pointerYaml);

    // Flip in store config and verify UpdateCommand reflects it in pointerRepo
    fs.writeFileSync(
      path.join(storeRoot, 'openspec', 'config.yaml'),
      ['schema: spec-driven-org', 'adapters:', '  mcp:', '    enabled: false'].join('\n') + '\n',
      'utf-8'
    );
    await new UpdateCommand().execute(pointerRepo);
    expect(fs.existsSync(path.join(pointerRepo, '.codex', 'config.toml'))).toBe(false);
    expect(fs.readFileSync(pointerConfigPath, 'utf-8')).toBe(pointerYaml);
  });
});
