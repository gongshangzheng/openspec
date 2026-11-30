import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getGlobalDataDir, registerStore } from '../../../src/core/index.js';
import { readProjectConfig } from '../../../src/core/project-config.js';
import { resolveHostAdapterSwitch } from '../../../src/core/host-adapters/config.js';
import { createOpenSpecRoot } from '../../helpers/openspec-fixtures.js';
import { runCLI } from '../../helpers/run-cli.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

describe('host-adapters config and inert-pointer warnings', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-adapter-cfg-')));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanupTempPath(tempDir);
  });

  function writeProjectConfig(rootDir: string, yamlContent: string): void {
    fs.mkdirSync(path.join(rootDir, 'openspec'), { recursive: true });
    fs.writeFileSync(path.join(rootDir, 'openspec', 'config.yaml'), yamlContent, 'utf-8');
  }

  it('parses valid adapters switches and resolves defaults vs explicit overrides', () => {
    writeProjectConfig(
      tempDir,
      [
        'schema: spec-driven-org',
        'adapters:',
        '  pi:',
        '    enabled: false',
        '  mcp:',
        '    enabled: true',
        '    hosts:',
        '      codex: true',
        '      antigravity: false',
        '  emacs:',
        '    enabled: true',
      ].join('\n') + '\n'
    );

    const config = readProjectConfig(tempDir);
    expect(config?.schema).toBe('spec-driven-org');
    expect(config?.adapters).toEqual({
      pi: { enabled: false },
      mcp: {
        enabled: true,
        hosts: { codex: true, antigravity: false },
      },
      emacs: { enabled: true },
    });

    expect(resolveHostAdapterSwitch(config, 'pi')).toEqual({ enabled: false, source: 'explicit' });
    expect(resolveHostAdapterSwitch(config, 'emacs')).toEqual({ enabled: true, source: 'explicit' });
    expect(resolveHostAdapterSwitch(config, 'mcp')).toEqual({ enabled: true, source: 'explicit' });
    expect(resolveHostAdapterSwitch(config, 'mcp', 'codex')).toEqual({
      enabled: true,
      source: 'host-explicit',
    });
    expect(resolveHostAdapterSwitch(config, 'mcp', 'antigravity')).toEqual({
      enabled: false,
      source: 'host-explicit',
    });
    expect(resolveHostAdapterSwitch(config, 'mcp', 'magpie')).toEqual({
      enabled: true,
      source: 'explicit',
    });
  });

  it('defaults omitted switches to enabled and applies master mcp.enabled: false across hosts', () => {
    expect(resolveHostAdapterSwitch(null, 'pi')).toEqual({ enabled: true, source: 'default' });
    expect(resolveHostAdapterSwitch(null, 'mcp', 'codex')).toEqual({
      enabled: true,
      source: 'default',
    });
    expect(resolveHostAdapterSwitch(null, 'emacs')).toEqual({
      enabled: true,
      source: 'default',
    });

    writeProjectConfig(
      tempDir,
      [
        'schema: spec-driven',
        'adapters:',
        '  mcp:',
        '    enabled: false',
        '    hosts:',
        '      codex: true',
      ].join('\n') + '\n'
    );
    const config = readProjectConfig(tempDir);
    expect(resolveHostAdapterSwitch(config, 'mcp', 'codex')).toEqual({
      enabled: false,
      source: 'explicit',
    });
    expect(resolveHostAdapterSwitch(config, 'pi')).toEqual({ enabled: true, source: 'default' });
  });

  it('drops invalid adapter entries with warnings without discarding valid fields', () => {
    const warnings: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    });

    writeProjectConfig(
      tempDir,
      [
        'schema: spec-driven-org',
        'adapters:',
        '  unknownTool:',
        '    enabled: true',
        '  pi:',
        '    enabled: "yes"',
        '  mcp:',
        '    enabled: true',
        '    hosts:',
        '      codex: false',
        '      magpie: "bad"',
        '  emacs:',
        '    enabled: false',
      ].join('\n') + '\n'
    );

    const config = readProjectConfig(tempDir);
    expect(config?.schema).toBe('spec-driven-org');
    expect(config?.adapters).toEqual({
      mcp: { enabled: true, hosts: { codex: false } },
      emacs: { enabled: false },
    });
    expect(warnings.some((line) => line.includes("Unknown adapter ID 'unknownTool'"))).toBe(true);
    expect(warnings.some((line) => line.includes("adapters.pi.enabled"))).toBe(true);
    expect(warnings.some((line) => line.includes("adapters.mcp.hosts.magpie"))).toBe(true);
  });

  it('reports adapters in pointer_declarations_inert via openspec doctor', async () => {
    const env = {
      XDG_DATA_HOME: path.join(tempDir, 'data'),
      XDG_CONFIG_HOME: path.join(tempDir, 'config'),
      OPEN_SPEC_INTERACTIVE: '0',
      OPENSPEC_TELEMETRY: '0',
    };
    const storeRoot = path.join(tempDir, 'store-root');
    createOpenSpecRoot(storeRoot);
    await registerStore({
      id: 'team-context',
      localPath: storeRoot,
      globalDataDir: getGlobalDataDir({ env }),
    });

    const pointerRepo = path.join(tempDir, 'pointer-repo');
    writeProjectConfig(
      pointerRepo,
      ['store: team-context', 'adapters:', '  pi:', '    enabled: false'].join('\n') + '\n'
    );

    const doctor = await runCLI(['doctor', '--json'], { cwd: pointerRepo, env });
    expect(doctor.exitCode, doctor.stderr + doctor.stdout).toBe(0);
    const parsed = JSON.parse(doctor.stdout) as {
      status: Array<{ code: string; message: string }>;
    };
    expect(parsed.status).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'pointer_declarations_inert',
          message: expect.stringContaining('adapters'),
        }),
      ])
    );
  });
});
