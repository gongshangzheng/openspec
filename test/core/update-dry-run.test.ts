import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs/promises';
import os from 'os';
import { UpdateCommand } from '../../src/core/update.js';
import { InitCommand } from '../../src/core/init.js';
import { ALL_WORKFLOWS } from '../../src/core/profiles.js';
import { getGlobalConfigPath, type GlobalConfig } from '../../src/core/global-config.js';
import type { UpdatePlanChange } from '../../src/core/update-plan.js';
import { CommandAdapterRegistry, generateCommands } from '../../src/core/command-generation/index.js';
import { getCommandContents } from '../../src/core/shared/skill-generation.js';
import {
  generateCopilotSetupSteps,
  persistCopilotCloudOptIn,
} from '../../src/core/github-copilot/cloud-agent.js';

const { confirmMock } = vi.hoisted(() => ({ confirmMock: vi.fn() }));

vi.mock('@inquirer/prompts', () => ({ confirm: confirmMock }));

vi.mock('../../src/utils/interactive.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/interactive.js')>();
  return { ...actual, isInteractive: () => false };
});

/**
 * Writes the real global config file, so the dry run and the real update read
 * the same settings the way they do in production.
 */
async function writeGlobalConfig(config: GlobalConfig): Promise<void> {
  const configPath = getGlobalConfigPath();
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, JSON.stringify(config, null, 2));
}

/** Absolute path -> file content, for every file under `root`. */
async function snapshotTree(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        // A skill link counts as one entry, as the plan lists it.
        files.set(full, `symlink:${await fs.readlink(full)}`);
      } else if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        files.set(full, await fs.readFile(full, 'utf-8'));
      }
    }
  }
  await walk(root);
  return files;
}

function diffTrees(
  before: Map<string, string>,
  after: Map<string, string>,
  projectPath: string
): Array<{ path: string; action: 'add' | 'update' | 'delete' }> {
  const changes: Array<{ path: string; action: 'add' | 'update' | 'delete' }> = [];
  const rel = (file: string) => path.relative(projectPath, file).split(path.sep).join('/');

  for (const [file, content] of after) {
    if (!before.has(file)) {
      changes.push({ path: rel(file), action: 'add' });
    } else if (before.get(file) !== content) {
      changes.push({ path: rel(file), action: 'update' });
    }
  }
  for (const file of before.keys()) {
    if (!after.has(file)) {
      changes.push({ path: rel(file), action: 'delete' });
    }
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

function withoutTool(changes: UpdatePlanChange[]) {
  return changes
    .map(({ path: filePath, action }) => ({ path: filePath, action }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

describe('openspec update --dry-run', () => {
  let testDir: string;

  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-dry-run-'));
    process.env.CODEX_HOME = path.join(testDir, 'codex-home');
    process.env.HOME = path.join(testDir, 'home');
    process.env.USERPROFILE = path.join(testDir, 'home');
    process.env.XDG_CONFIG_HOME = path.join(testDir, 'xdg-config');
    await writeGlobalConfig({ profile: 'core', delivery: 'both' });
    confirmMock.mockReset();
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await new InitCommand({ tools: 'claude' }).execute(testDir);
  });

  afterEach(async () => {
    process.env = originalEnv;
    vi.restoreAllMocks();
    await fs.rm(testDir, { recursive: true, force: true });
  });

  /**
   * The contract: the plan lists exactly what a real update then changes.
   */
  async function expectPlanMatchesRealUpdate(
    options: { force?: boolean } = {}
  ): Promise<UpdatePlanChange[]> {
    return (await expectFullPlanMatchesRealUpdate(options)).changes;
  }

  /**
   * The same contract, including failures: a tool the real update fails on is
   * one the plan reports in `failures`, and the files either side of the
   * failure are the ones the real update leaves.
   */
  async function expectFullPlanMatchesRealUpdate(options: { force?: boolean } = {}) {
    const before = await snapshotTree(testDir);

    const plan = await new UpdateCommand({ ...options, dryRun: true }).plan(testDir);

    // A dry run writes nothing.
    expect(await snapshotTree(testDir)).toEqual(before);

    let realError: Error | undefined;
    try {
      await new UpdateCommand(options).execute(testDir);
    } catch (error) {
      realError = error as Error;
    }
    const after = await snapshotTree(testDir);

    expect(withoutTool(plan.changes)).toEqual(diffTrees(before, after, testDir));
    const failedTools = realError?.message.match(/^OpenSpec update failed for: (.*)$/u)?.[1];
    expect(new Set(plan.failures.map((failure) => failure.tool)).size).toBe(
      failedTools ? failedTools.split(', ').length : 0
    );
    if (!failedTools && realError) throw realError;
    return plan;
  }

  // #2089: the deprecation notice is progress output, so a dry run, which
  // prints only its plan, keeps it out.
  it('prints no command deprecation notice while planning', async () => {
    const log = vi.mocked(console.log);
    log.mockClear();
    await new UpdateCommand({ dryRun: true }).plan(testDir);
    expect(log.mock.calls.flat().join('\n')).not.toContain('Command files are deprecated');
  });

  it('plans nothing for a fresh install', async () => {
    const changes = await expectPlanMatchesRealUpdate();
    expect(changes).toEqual([]);
  });

  it('plans an update for a skill file that drifted from the generated content', async () => {
    const skillFile = path.join(testDir, '.claude', 'skills', 'openspec-propose', 'SKILL.md');
    await fs.writeFile(skillFile, 'hand-edited\n');

    const changes = await expectPlanMatchesRealUpdate();

    const copied = process.platform === 'win32';
    expect(changes).toContainEqual({
      path: copied ? '.claude/skills/openspec-propose/SKILL.md' : '.agents/skills/openspec-propose/SKILL.md',
      action: 'update',
      tool: copied ? 'claude' : 'openspec',
    });
  });

  it('plans additions for newly selected workflows', async () => {
    await writeGlobalConfig({ profile: 'custom', delivery: 'both', workflows: [...ALL_WORKFLOWS] });

    const changes = await expectPlanMatchesRealUpdate();

    // The shared skill, and Claude's link to it.
    expect(changes).toContainEqual({
      path: '.agents/skills/openspec-verify-change/SKILL.md',
      action: 'add',
      tool: 'openspec',
    });
    expect(changes).toContainEqual({
      path: process.platform === 'win32' ? '.claude/skills/openspec-verify-change/SKILL.md' : '.claude/skills/openspec-verify-change',
      action: 'add',
      tool: 'claude',
    });
    expect(changes.every((change) => ['claude', 'openspec'].includes(change.tool))).toBe(true);
  });

  it('plans deletions for deselected workflows', async () => {
    await writeGlobalConfig({ profile: 'custom', delivery: 'both', workflows: ['propose'] });

    const changes = await expectPlanMatchesRealUpdate();

    expect(changes).toContainEqual({
      path: '.agents/skills/openspec-archive-change/SKILL.md',
      action: 'delete',
      tool: 'openspec',
    });
    expect(changes).toContainEqual({
      path: process.platform === 'win32' ? '.claude/skills/openspec-archive-change/SKILL.md' : '.claude/skills/openspec-archive-change',
      action: 'delete',
      tool: 'claude',
    });
  });


  // #2087: a command file the user edited is kept, so the plan must not list
  // it as a deletion, and must still list the generated ones it removes.

  it('previews a project-scoped MiniMax refresh without changing the working copy', async () => {
    await new InitCommand({ tools: 'minimax-code' }).execute(testDir);
    const skill = path.join(testDir, '.minimax/skills/openspec-propose/SKILL.md');
    await fs.writeFile(skill, 'hand-edited');
    const plan = await new UpdateCommand({ dryRun: true }).plan(testDir);
    expect(plan.changes.some(change => change.path.includes('openspec-propose'))).toBe(true);
    expect(await fs.readFile(skill, 'utf8')).toBe('hand-edited');
  });

  it('plans a missing Copilot cloud file a real update creates', async () => {
    await new InitCommand({ tools: 'github-copilot', copilotCloud: true }).execute(testDir);
    const setupSteps = path.join(testDir, '.github', 'workflows', 'copilot-setup-steps.yml');
    await fs.rm(setupSteps);

    const changes = await expectPlanMatchesRealUpdate({ force: true });

    expect(changes).toContainEqual({
      path: '.github/workflows/copilot-setup-steps.yml',
      action: 'add',
      tool: 'github-copilot',
    });
  });

  it('plans the Copilot cloud files an opt-out removes', async () => {
    await new InitCommand({ tools: 'github-copilot', copilotCloud: true }).execute(
      testDir
    );
    await persistCopilotCloudOptIn(testDir, false);

    const changes = await expectPlanMatchesRealUpdate({ force: true });

    expect(changes).toContainEqual({
      path: '.github/agents/openspec.agent.md',
      action: 'delete',
      tool: 'github-copilot',
    });
  });

  it('plans the Copilot cloud files left behind once Copilot is no longer configured', async () => {
    await new InitCommand({ tools: 'github-copilot', copilotCloud: true }).execute(
      testDir
    );
    await fs.rm(path.join(testDir, '.github', 'skills'), { recursive: true, force: true });
    await fs.rm(path.join(testDir, '.github', 'prompts'), { recursive: true, force: true });
    // Copilot's skills are in the shared folder: taking it off the list of
    // tools set up here is what leaves it unconfigured.
    await fs.writeFile(path.join(testDir, '.agents', 'skills', '.openspec-target'), 'claude\n');

    const changes = await expectPlanMatchesRealUpdate();

    expect(changes).toContainEqual({
      path: '.github/workflows/copilot-setup-steps.yml',
      action: 'delete',
      tool: 'github-copilot',
    });
  });






  it('lists the file naming the tools set up here that it would write', async () => {
    // Every tool's skills share `.agents/skills`, so the update records which
    // tools are set up in a file there. It goes through the same write seam,
    // and a preview that skipped it would under-report.
    await new InitCommand({ tools: 'codex' }).execute(testDir);
    await fs.rm(path.join(testDir, '.agents', 'skills', '.openspec-target'), { force: true });

    // Nothing has drifted, so force the refresh the marker is written during.
    const plan = await new UpdateCommand({ dryRun: true, force: true }).plan(testDir);

    expect(plan.changes).toContainEqual({
      path: '.agents/skills/.openspec-target',
      action: 'add',
      tool: 'openspec',
    });
  });

  it('keeps a skill link the user pointed elsewhere, and never touches what it points at', async () => {
    // OpenSpec's links point at the shared copy. One pointing anywhere else is
    // the user's: deselecting the skill removes the shared copy, not the link
    // and never the files behind it.
    await writeGlobalConfig({ profile: 'custom', delivery: 'both', workflows: ['propose'] });
    const skills = path.join(testDir, '.claude', 'skills');
    const real = path.join(testDir, 'elsewhere', 'openspec-archive-change');
    await fs.mkdir(real, { recursive: true });
    await fs.writeFile(path.join(real, 'SKILL.md'), 'kept\n');
    await fs.rm(path.join(skills, 'openspec-archive-change'), { recursive: true, force: true });
    // A junction needs no privilege on Windows, and Node reports it as a link.
    await fs.symlink(real, path.join(skills, 'openspec-archive-change'), 'junction');

    const changes = await expectPlanMatchesRealUpdate();

    expect(changes).toContainEqual({
      path: '.agents/skills/openspec-archive-change/SKILL.md',
      action: 'delete',
      tool: 'openspec',
    });
    const paths = changes.map((change) => change.path);
    expect(paths).toContain('.claude/skills/openspec-archive-change');
    expect(paths).not.toContain('elsewhere/openspec-archive-change/SKILL.md');
    await expect(fs.lstat(path.join(skills, 'openspec-archive-change'))).rejects.toThrow();
    expect(await fs.readFile(path.join(real, 'SKILL.md'), 'utf-8')).toBe('kept\n');
  });











  it('stops planning a tool where the real write would fail, as the real update stops', async () => {
    // A directory where a SKILL.md belongs: the real write fails with EISDIR
    // and the tool's remaining files are never written. A plan that recorded
    // the write would list them.
    const blocked = path.join(testDir, '.claude', 'skills', 'openspec-explore', 'SKILL.md');
    await fs.rm(blocked);
    await fs.mkdir(blocked);
    await fs.writeFile(path.join(blocked, 'x'), 'x');

    const plan = await expectFullPlanMatchesRealUpdate({ force: true });

    expect(plan.failures).toEqual([]);
    expect(await fs.readFile(blocked, 'utf8')).toContain('name: openspec-explore');
  });




  it('refuses to plan without dryRun', async () => {
    await expect(new UpdateCommand().plan(testDir)).rejects.toThrow('dryRun: true');
  });
});
