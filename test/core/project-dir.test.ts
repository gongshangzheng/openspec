import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as projectDir from '../../src/core/project-dir.js';
import { ProjectConfigSchema, readProjectConfig } from '../../src/core/project-config.js';
import { resolveOpenSpecRoot } from '../../src/core/root-selection.js';

describe('project-dir planning root resolution', () => {
  const previousEnv = {
    TSPEC_DIR: process.env.TSPEC_DIR,
    SPEC_DIR: process.env.SPEC_DIR,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  };
  let originalCwd: string;
  let temp: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-project-dir-'));
    process.env.XDG_CONFIG_HOME = path.join(temp, 'xdg-config');
    delete process.env.TSPEC_DIR;
    delete process.env.SPEC_DIR;
  });

  afterEach(() => {
    process.chdir(originalCwd);
    for (const key of ['TSPEC_DIR', 'SPEC_DIR', 'XDG_CONFIG_HOME'] as const) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
    fs.rmSync(temp, { recursive: true, force: true });
  });

  function writeProjectConfig(root: string, content: string): void {
    fs.mkdirSync(path.join(root, 'tspec'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tspec', 'config.yaml'), content);
  }

  function writeGlobalConfig(config: Record<string, unknown>): void {
    const dir = path.join(temp, 'xdg-config', 'tspec');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config) + '\n');
  }

  it('defaults to tspec/ and never auto-detects .torcho/tspec/', async () => {
    const repo = path.join(temp, 'repo');
    fs.mkdirSync(path.join(repo, '.torcho', 'tspec', 'specs'), { recursive: true });
    fs.mkdirSync(path.join(repo, '.torcho', 'tspec', 'changes'), { recursive: true });
    process.chdir(repo);

    expect(projectDir.resolvePlanningDir()).toBe('tspec');
    expect(projectDir.resolvePlanningRootPath(repo)).toBe(path.join(repo, 'tspec'));
    await expect(
      resolveOpenSpecRoot({ startPath: repo, allowImplicitRoot: false })
    ).rejects.toThrow(/No OpenSpec root found/);
  });

  it('uses planningDir from project config', async () => {
    const repo = path.join(temp, 'repo');
    writeProjectConfig(repo, 'schema: spec-driven-org\nplanningDir: .torcho/tspec\n');
    fs.mkdirSync(path.join(repo, '.torcho', 'tspec', 'specs'), { recursive: true });
    fs.mkdirSync(path.join(repo, '.torcho', 'tspec', 'changes', 'archive'), { recursive: true });
    process.chdir(repo);

    expect(projectDir.resolvePlanningDir()).toBe('.torcho/tspec');
    expect(projectDir.resolvePlanningRootPath(repo)).toBe(path.join(repo, '.torcho', 'tspec'));
    const root = await resolveOpenSpecRoot({ startPath: repo, allowImplicitRoot: false });
    expect(root.path).toBe(fs.realpathSync.native(repo));
    expect(root.changesDir).toBe(path.join(fs.realpathSync.native(repo), '.torcho', 'tspec', 'changes'));
    expect(root.specsDir).toBe(path.join(fs.realpathSync.native(repo), '.torcho', 'tspec', 'specs'));
  });

  it('parses planningDir in project config and rejects unsafe schema values', () => {
    const repo = path.join(temp, 'repo');
    writeProjectConfig(repo, 'schema: spec-driven-org\nplanningDir: .torcho/tspec\n');
    process.chdir(repo);

    expect(readProjectConfig(repo)?.planningDir).toBe('.torcho/tspec');
    expect(
      ProjectConfigSchema.safeParse({ schema: 'spec-driven-org', planningDir: '.torcho/tspec' }).success
    ).toBe(true);
    expect(
      ProjectConfigSchema.safeParse({ schema: 'spec-driven-org', planningDir: '../escape' }).success
    ).toBe(false);
  });

  it('uses planningDir from global config when project config has none', () => {
    const repo = path.join(temp, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    writeGlobalConfig({ planningDir: 'global-plans' });
    process.chdir(repo);

    expect(projectDir.resolvePlanningDir()).toBe('global-plans');
    expect(projectDir.resolvePlanningRootPath(repo)).toBe(path.join(repo, 'global-plans'));
  });

  it('lets TSPEC_DIR and SPEC_DIR override config planningDir', () => {
    const repo = path.join(temp, 'repo');
    writeProjectConfig(repo, 'schema: spec-driven-org\nplanningDir: .torcho/tspec\n');
    writeGlobalConfig({ planningDir: 'global-plans' });
    process.chdir(repo);

    process.env.TSPEC_DIR = 'env-plans';
    expect(projectDir.resolvePlanningDir()).toBe('env-plans');
    expect(projectDir.resolvePlanningRootPath(repo)).toBe(path.join(repo, 'env-plans'));

    delete process.env.TSPEC_DIR;
    process.env.SPEC_DIR = 'spec-plans';
    expect(projectDir.resolvePlanningDir()).toBe('spec-plans');
  });

  it.each(['/absolute/plans', '../escape', 'safe/../../escape', '   ', '.'])(
    'rejects unsafe planningDir value %j from config',
    (planningDir) => {
      const repo = path.join(temp, 'repo');
      writeProjectConfig(repo, `schema: spec-driven-org\nplanningDir: ${JSON.stringify(planningDir)}\n`);
      process.chdir(repo);

      expect(() => projectDir.resolvePlanningDir()).toThrow(
        /Invalid planning directory override|Invalid planningDir/
      );
      expect(() => projectDir.resolvePlanningRootPath(repo)).toThrow(
        /Invalid planning directory override|Invalid planningDir/
      );
    }
  );

  it('uses TSPEC_DIR when explicitly set', () => {
    process.env.TSPEC_DIR = '.torcho/tspec';
    expect(projectDir.resolvePlanningDir()).toBe('.torcho/tspec');
    expect(projectDir.resolvePlanningRootPath('/repo')).toBe('/repo/.torcho/tspec');
  });

  it('exposes no legacy openspec directory compatibility surface', () => {
    expect('LEGACY_OPENSPEC_DIR_NAME' in projectDir).toBe(false);
    expect('hasLegacyOpenSpecDir' in projectDir).toBe(false);
    expect('formatLegacyOpenSpecError' in projectDir).toBe(false);
  });
});
