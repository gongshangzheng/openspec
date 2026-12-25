import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { ensureOpenSpecRoot } from '../../src/core/index.js';
import { resolveSchemaForChange } from '../../src/utils/change-metadata.js';
import { runCLI } from '../helpers/run-cli.js';

describe('global defaultSchema configuration', () => {
  let tempDir: string;
  let env: NodeJS.ProcessEnv;
  let originalXdgConfigHome: string | undefined;

  beforeEach(() => {
    tempDir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-default-schema-'))
    );
    env = {
      XDG_DATA_HOME: path.join(tempDir, 'data'),
      XDG_CONFIG_HOME: path.join(tempDir, 'config'),
      OPEN_SPEC_INTERACTIVE: '0',
      OPENSPEC_TELEMETRY: '0',
    };
    originalXdgConfigHome = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = env.XDG_CONFIG_HOME;
  });

  afterEach(() => {
    if (originalXdgConfigHome === undefined) {
      delete process.env.XDG_CONFIG_HOME;
    } else {
      process.env.XDG_CONFIG_HOME = originalXdgConfigHome;
    }
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  function setGlobalDefaultSchema(schema: string): void {
    const configDir = path.join(tempDir, 'config', 'openspec');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'config.json'),
      JSON.stringify({ defaultSchema: schema }) + '\n'
    );
  }

  it('uses global defaultSchema in tspec init when creating config.yaml', async () => {
    setGlobalDefaultSchema('spec-driven-org');
    const projectDir = path.join(tempDir, 'init-project');
    fs.mkdirSync(projectDir, { recursive: true });

    const res = await runCLI(['init', '--tools', 'none'], { cwd: projectDir, env });
    expect(res.exitCode).toBe(0);

    const configYaml = fs.readFileSync(
      path.join(projectDir, 'openspec', 'config.yaml'),
      'utf-8'
    );
    expect(configYaml).toContain('schema: spec-driven-org');
  }, 30_000);

  it('uses global defaultSchema for new change without project schema while honoring project and CLI overrides', async () => {
    setGlobalDefaultSchema('spec-driven-org');

    const implicitProject = path.join(tempDir, 'implicit-project');
    fs.mkdirSync(path.join(implicitProject, 'openspec'), { recursive: true });
    const implicitRes = await runCLI(['change', 'new', 'org-by-global', '--clarified'], {
      cwd: implicitProject,
      env,
    });
    expect(implicitRes.exitCode).toBe(0);
    const implicitMeta = fs.readFileSync(
      path.join(implicitProject, 'openspec', 'changes', 'org-by-global', '.openspec.yaml'),
      'utf-8'
    );
    expect(implicitMeta).toContain('schema: spec-driven-org');

    const explicitProject = path.join(tempDir, 'explicit-project');
    fs.mkdirSync(path.join(explicitProject, 'openspec'), { recursive: true });
    fs.writeFileSync(
      path.join(explicitProject, 'openspec', 'config.yaml'),
      'schema: spec-driven\n'
    );

    const projectRes = await runCLI(['change', 'new', 'md-by-project', '--clarified'], {
      cwd: explicitProject,
      env,
    });
    expect(projectRes.exitCode).toBe(0);
    const projectMeta = fs.readFileSync(
      path.join(explicitProject, 'openspec', 'changes', 'md-by-project', '.openspec.yaml'),
      'utf-8'
    );
    expect(projectMeta).toContain('schema: spec-driven');

    const cliOverrideRes = await runCLI(
      ['change', 'new', 'org-by-flag', '--clarified', '--schema', 'spec-driven-org'],
      { cwd: explicitProject, env }
    );
    expect(cliOverrideRes.exitCode).toBe(0);
    const cliOverrideMeta = fs.readFileSync(
      path.join(explicitProject, 'openspec', 'changes', 'org-by-flag', '.openspec.yaml'),
      'utf-8'
    );
    expect(cliOverrideMeta).toContain('schema: spec-driven-org');
  }, 30_000);

  it('resolves .org templates by default in tspec templates --json when global defaultSchema is spec-driven-org', async () => {
    setGlobalDefaultSchema('spec-driven-org');
    const projectDir = path.join(tempDir, 'templates-project');
    fs.mkdirSync(projectDir, { recursive: true });

    const res = await runCLI(['templates', '--json'], { cwd: projectDir, env });
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout) as Record<string, { path: string }>;
    expect(parsed.proposal.path).toMatch(/proposal\.org$/);
    expect(parsed.specs.path).toMatch(/spec\.org$/);
    expect(parsed.design.path).toMatch(/design\.org$/);
    expect(parsed.tasks.path).toMatch(/tasks\.org$/);
  }, 30_000);

  it('writes global defaultSchema in ensureOpenSpecRoot and resolves it in resolveSchemaForChange', async () => {
    setGlobalDefaultSchema('spec-driven-org');
    const storeRoot = path.join(tempDir, 'store-root');

    await ensureOpenSpecRoot(storeRoot);
    const configYaml = fs.readFileSync(
      path.join(storeRoot, 'openspec', 'config.yaml'),
      'utf-8'
    );
    expect(configYaml).toContain('schema: spec-driven-org');

    const bareChangeDir = path.join(tempDir, 'bare-project', 'openspec', 'changes', 'demo');
    fs.mkdirSync(bareChangeDir, { recursive: true });
    expect(resolveSchemaForChange(bareChangeDir)).toBe('spec-driven-org');
  });
});
