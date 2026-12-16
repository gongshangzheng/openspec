import * as globalSkills from '../../src/core/global-skills.js';
import * as skillInstaller from '../../src/core/skill-installer.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UpdateCommand, scanInstalledWorkflows } from '../../src/core/update.js';
import { InitCommand } from '../../src/core/init.js';
import { rememberProjectSkills } from '../../src/core/project-skills-scope.js';
import { getConfiguredToolsForProfileSync } from '../../src/core/profile-sync-drift.js';
import { ALL_WORKFLOWS } from '../../src/core/profiles.js';
import { FileSystemUtils } from '../../src/utils/file-system.js';
import { OPENSPEC_MARKERS } from '../../src/core/config.js';
import type { GlobalConfig } from '../../src/core/global-config.js';
import { generateCopilotSetupSteps, persistCopilotCloudOptIn } from '../../src/core/github-copilot/cloud-agent.js';
import { getCommandContents } from '../../src/core/shared/index.js';
import {
  CommandAdapterRegistry,
  generateCommands,
} from '../../src/core/command-generation/index.js';
import path from 'path';
import fs from 'fs/promises';
import os from 'os';
import { execFileSync } from 'node:child_process';
import { isolatedGitEnv } from '../helpers/store-git.js';

const { selectMock, confirmMock, searchableMultiSelectMock, interactiveState } = vi.hoisted(() => ({
  selectMock: vi.fn(),
  confirmMock: vi.fn(),
  searchableMultiSelectMock: vi.fn(),
  interactiveState: { value: false },
}));

vi.mock('@inquirer/prompts', () => ({ confirm: confirmMock, select: selectMock }));

vi.mock('../../src/prompts/searchable-multi-select.js', () => ({
  searchableMultiSelect: searchableMultiSelectMock,
}));

vi.mock('../../src/utils/interactive.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/interactive.js')>();
  return { ...actual, isInteractive: () => interactiveState.value };
});

// Shared mutable mock config state
const mockState = {
  config: {
    featureFlags: {},
    profile: 'core' as const,
    delivery: 'both' as const,
  } as GlobalConfig,
};

// Mock global config module to isolate tests from the machine's actual config
vi.mock('../../src/core/global-config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/global-config.js')>();

  return {
    ...actual,
    getGlobalConfig: () => ({ ...mockState.config }),
    saveGlobalConfig: vi.fn(),
  };
});

// Helper to set mock config for tests
function setMockConfig(config: GlobalConfig) {
  mockState.config = config;
}

function resetMockConfig() {
  mockState.config = { featureFlags: {}, profile: 'core', delivery: 'both' };
}

async function writeReleasedSkill(skillsDir: string, name: string): Promise<string> {
  const target = path.join(skillsDir, name, 'SKILL.md');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `---\nname: ${name}\nmetadata:\n  generatedBy: "0.1.0"\n---\nstale content\n`);
  return target;
}

/**
 * Writes the command file OpenSpec itself would generate for `workflow`.
 * Fixtures that stand in a placeholder no longer exercise cleanup, because
 * cleanup now only deletes files whose content matches generated output.
 * A command's cross-references depend on which workflows were installed
 * beside it, so a fixture with several commands passes that whole set.
 */
async function writeGeneratedCommand(
  projectDir: string,
  toolId: string,
  workflow: string,
  installed: readonly string[] = [workflow]
): Promise<string> {
  const adapter = CommandAdapterRegistry.get(toolId)!;
  const commandPath = adapter.getFilePath(workflow);
  const generated = generateCommands(getCommandContents(installed), adapter)
    .find((command) => command.path === commandPath)!;
  const full = path.join(projectDir, generated.path);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, generated.fileContent);
  return full;
}

async function markCodexTarget(skillsDir: string): Promise<void> {
  await fs.mkdir(skillsDir, { recursive: true });
  await fs.writeFile(path.join(skillsDir, '.openspec-target'), 'codex\n');
}

function failSkillFetch(): void {
  vi.spyOn(skillInstaller, 'installReleaseSkills').mockRejectedValue(new Error('EACCES: permission denied'));
}

function failCodexSkillWrites(): void {
  failSkillFetch();
  const originalWriteFile = FileSystemUtils.writeFile.bind(FileSystemUtils);
  vi.spyOn(FileSystemUtils, 'writeFile').mockImplementation(async (filePath, content) => {
    // Nothing in `.agents/skills` can be written: a skill, or (where the
    // skills are already current and need no write) the list of tools.
    if (
      filePath.includes(`${path.sep}.agents${path.sep}`) &&
      (filePath.endsWith('SKILL.md') || filePath.endsWith('.openspec-target'))
    ) {
      throw new Error('EACCES: permission denied');
    }
    return originalWriteFile(filePath, content);
  });
}

describe('UpdateCommand', () => {
  let testDir: string;
  let updateCommand: UpdateCommand;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    // Create a temporary test directory
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-test-'));
    process.env.CODEX_HOME = path.join(testDir, 'codex-home');
    process.env.HOME = path.join(testDir, 'home');
    process.env.USERPROFILE = path.join(testDir, 'home');

    // Create openspec directory
    const openspecDir = path.join(testDir, 'openspec');
    await fs.mkdir(openspecDir, { recursive: true });

    updateCommand = new UpdateCommand();

    // Reset mock config to defaults
    resetMockConfig();
    interactiveState.value = false;
    selectMock.mockReset().mockResolvedValue('project');
    confirmMock.mockReset();
    searchableMultiSelectMock.mockReset();

    // Clear all mocks before each test
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    process.env = originalEnv;
    // Restore all mocks after each test
    vi.restoreAllMocks();

    // Clean up test directory
    await fs.rm(testDir, { recursive: true, force: true });
  });

  it('remembers Keep across checkouts and still allows an explicit switch', async () => {
    await new InitCommand({ scope: 'project', tools: 'claude,cursor' }).execute(testDir);
    interactiveState.value = true;
    const install = vi.spyOn(globalSkills, 'installGlobalSkills').mockResolvedValue({
      skills: ['openspec-propose'], removedSkills: [], unchanged: false,
    });
    await updateCommand.execute(testDir);
    expect(selectMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Where should OpenSpec keep this project’s skills?', default: 'project',
    }));
    const skill = path.join(testDir, '.agents/skills/openspec-propose/SKILL.md');
    expect(await FileSystemUtils.fileExists(skill)).toBe(true);
    expect(install).not.toHaveBeenCalled();
    // The choice sits with the project's other settings, and the tool list stays a list of tools.
    expect(await fs.readFile(path.join(testDir, 'openspec/config.yaml'), 'utf8')).toMatch(/^skillsScope: project$/m);
    expect(await fs.readFile(path.join(testDir, '.agents/skills/.openspec-target'), 'utf8')).toBe('claude own-files\ncursor\n');
    const checkout = path.join(testDir, 'second-checkout');
    const env = { ...process.env, ...isolatedGitEnv(testDir) };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: testDir, env, stdio: 'pipe' });
    git('init', '--quiet');
    git('add', 'openspec', '.agents', '.claude');
    git('commit', '-qm', 'Keep skills in the project');
    git('clone', '--quiet', testDir, checkout);

    selectMock.mockClear();
    delete process.env.OPENSPEC_SKILLS_SCOPE;
    // Refreshing an edited skill also rewrites the tool list if it needs repair.
    await fs.appendFile(path.join(checkout, '.agents/skills/openspec-propose/SKILL.md'), 'edited');
    await new UpdateCommand().execute(checkout);
    await new UpdateCommand().execute(checkout);
    expect(selectMock).not.toHaveBeenCalled();
    expect(confirmMock).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();

    await new InitCommand({ scope: 'global' }).execute(testDir);
    expect(install).toHaveBeenCalledWith(expect.objectContaining({ toolIds: ['claude', 'cursor'] }));
    expect(await FileSystemUtils.fileExists(skill)).toBe(false);
  });

  it('switches to global when the developer chooses it during update', async () => {
    await new InitCommand({ scope: 'project', tools: 'claude' }).execute(testDir);
    interactiveState.value = true;
    selectMock.mockResolvedValue('global');
    const install = vi.spyOn(globalSkills, 'installGlobalSkills').mockResolvedValue({
      skills: ['openspec-propose'], removedSkills: [], unchanged: false,
    });
    await updateCommand.execute(testDir);
    expect(install).toHaveBeenCalledWith(expect.objectContaining({ toolIds: ['claude'] }));
    expect(await FileSystemUtils.directoryExists(path.join(testDir, '.agents', 'skills'))).toBe(false);
  });

  it('lets a teammate skip local skills or choose tools after pulling the removals', async () => {
    delete process.env.OPENSPEC_SKILLS_SCOPE;
    interactiveState.value = true;
    const install = vi.spyOn(globalSkills, 'installGlobalSkills').mockResolvedValue({
      skills: ['openspec-propose'], removedSkills: [], unchanged: false,
    });
    confirmMock.mockResolvedValueOnce(false);
    await updateCommand.execute(testDir);
    expect(install).not.toHaveBeenCalled();
    expect(searchableMultiSelectMock).not.toHaveBeenCalled();
    confirmMock.mockResolvedValueOnce(true);
    searchableMultiSelectMock.mockResolvedValue(['aider-desk']);
    await updateCommand.execute(testDir);
    expect(install).toHaveBeenCalledWith(expect.objectContaining({ toolIds: ['aider-desk'] }));
    expect(await FileSystemUtils.directoryExists(path.join(testDir, '.agents'))).toBe(false);
  });

  describe('basic validation', () => {
    it('should throw error if openspec directory does not exist', async () => {
      // Remove openspec directory
      await fs.rm(path.join(testDir, 'openspec'), {
        recursive: true,
        force: true,
      });

      await expect(updateCommand.execute(testDir)).rejects.toThrow(
        "No OpenSpec directory found. Run 'openspec init' first."
      );
    });

    it('should report no configured tools when none exist', async () => {
      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('No configured tools found')
      );

      consoleSpy.mockRestore();
    });

    it('should remove generated Copilot cloud files when no tools are configured', async () => {
      const initCommand = new InitCommand({
        tools: 'github-copilot',

        copilotCloud: true,
      });
      await initCommand.execute(testDir);
      await fs.rm(path.join(testDir, '.github', 'skills'), { recursive: true, force: true });
      await fs.rm(path.join(testDir, '.github', 'prompts'), { recursive: true, force: true });
      // Copilot's skills are the shared copy: removing it unconfigures Copilot.
      await fs.rm(path.join(testDir, '.agents'), { recursive: true, force: true });

      await updateCommand.execute(testDir);

      await expect(fs.stat(path.join(testDir, '.github', 'workflows', 'copilot-setup-steps.yml')))
        .rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.stat(path.join(testDir, '.github', 'agents', 'openspec.agent.md')))
        .rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  describe('skill updates', () => {

    it('keeps a tool with no folder of its own set up when delivery is later set to both', async () => {
      // Cursor reads the shared copy and gets no commands, so it has no folder
      // of its own; a delivery change must not take it for a deleted tool.
      setMockConfig({ featureFlags: {}, profile: 'core', delivery: 'skills' });
      await new InitCommand({ tools: 'cursor' }).execute(testDir);
      expect(await FileSystemUtils.directoryExists(path.join(testDir, '.cursor'))).toBe(false);

      setMockConfig({ featureFlags: {}, profile: 'core', delivery: 'both' });
      await updateCommand.execute(testDir);

      expect(await FileSystemUtils.directoryExists(path.join(testDir, '.cursor'))).toBe(false);
      expect(await FileSystemUtils.fileExists(
        path.join(testDir, '.agents', 'skills', 'openspec-propose', 'SKILL.md')
      )).toBe(true);
      expect(getConfiguredToolsForProfileSync(testDir)).toEqual(['cursor']);
    });

    it('drops a tool whose own folder the user deleted, instead of putting it back', async () => {
      // Kiro's links live in .kiro; Cursor has no folder of its own, so it stays.
      await new InitCommand({ tools: 'claude,kiro,cursor' }).execute(testDir);
      await fs.rm(path.join(testDir, '.kiro'), { recursive: true, force: true });

      await updateCommand.execute(testDir);

      expect(await FileSystemUtils.directoryExists(path.join(testDir, '.kiro'))).toBe(false);
      expect(getConfiguredToolsForProfileSync(testDir)).toEqual(['claude', 'cursor']);
    });

    it('refreshes the files the agent reads after a profile change', async () => {
      // On Windows without link rights, each link is a plain copy of the
      // shared skill. A profile change rewrites the shared text; the copies
      // are still OpenSpec's, not "your own changes".
      await new InitCommand({ tools: 'claude' }).execute(testDir);
      const skillsDir = path.join(testDir, '.claude', 'skills');
      for (const name of await fs.readdir(skillsDir)) {
        await fs.rm(path.join(skillsDir, name), { recursive: true });
        await fs.cp(path.join(testDir, '.agents', 'skills', name), path.join(skillsDir, name), { recursive: true });
      }
      setMockConfig({
        featureFlags: {}, profile: 'custom', delivery: 'both',
        workflows: ['propose', 'explore', 'apply', 'update', 'sync', 'archive', 'new', 'verify'],
      });
      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      expect(consoleSpy.mock.calls.flat().map(String).some((entry) => entry.includes('Kept'))).toBe(false);
      for (const name of await fs.readdir(skillsDir)) {
        expect(await fs.readFile(path.join(skillsDir, name, 'SKILL.md'), 'utf-8'), name).toBe(
          await fs.readFile(path.join(testDir, '.agents', 'skills', name, 'SKILL.md'), 'utf-8')
        );
      }
    });

    it('should update skill files for configured Claude tool', async () => {
      // A Claude install from before 2.0: its own copy of the skill.
      const skillsDir = path.join(testDir, '.claude', 'skills');
      const exploreSkillDir = path.join(skillsDir, 'openspec-explore');
      const oldSkill = await writeReleasedSkill(skillsDir, 'openspec-explore');
      const oldContent = await fs.readFile(oldSkill, 'utf-8');

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      // The old copy is now a link to the one shared copy, which is current.
      expect((await fs.lstat(exploreSkillDir)).isSymbolicLink()).toBe(process.platform !== 'win32');
      const updatedSkill = await fs.readFile(
        path.join(exploreSkillDir, 'SKILL.md'),
        'utf-8'
      );
      expect(updatedSkill).toBe(
        await fs.readFile(path.join(testDir, '.agents', 'skills', 'openspec-explore', 'SKILL.md'), 'utf-8')
      );
      expect(updatedSkill).not.toBe(oldContent);
      expect(updatedSkill).toContain('name: openspec-explore');
      expect(updatedSkill).toContain('license: MIT');

      // Check console output
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Updating 1 tool(s): claude')
      );

      consoleSpy.mockRestore();
    });


    it.each(['profile', 'delivery'] as const)(
      'should preserve custom DeepSeek Harness and shared skills when changing %s',
      async (setting) => {
        const customFiles = [
          path.join(testDir, '.dsh', 'skills', 'my-custom-skill', 'SKILL.md'),
          path.join(testDir, '.dsh', 'skills', 'openspec-user-notes', 'SKILL.md'),
          path.join(testDir, '.agents', 'skills', 'shared-custom-skill', 'SKILL.md'),
        ];
        for (const file of customFiles) {
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, 'custom skill instructions');
        }

        await new InitCommand({ tools: 'dsh' }).execute(testDir);
        const skillsDir = path.join(testDir, '.dsh', 'skills');
        expect(await FileSystemUtils.fileExists(
          path.join(testDir, '.agents', 'skills', 'openspec-apply-change', 'SKILL.md')
        )).toBe(true);

        setMockConfig(setting === 'profile'
          ? { featureFlags: {}, profile: 'custom', workflows: ['explore'], delivery: 'both' }
          : { featureFlags: {}, profile: 'core', delivery: 'commands' });

        const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        await updateCommand.execute(testDir);

        // The user's skills stay in .dsh; OpenSpec's are the shared copy. A
        // delivery change changes nothing: every tool gets skills.
        const expectedSkills = ['my-custom-skill', 'openspec-user-notes'];
        const expectedShared = ['shared-custom-skill', '.openspec-target'];
        if (setting === 'profile') {
          expectedShared.push('openspec', 'openspec-explore');
        } else {
          expectedShared.push(
            'openspec',
            'openspec-apply-change',
            'openspec-archive-change',
            'openspec-explore',
            'openspec-propose',
            'openspec-sync-specs',
            'openspec-update-change'
          );
          expect(consoleSpy.mock.calls.flat().map(String)
            .some((entry) => entry.includes('No skills or commands remain'))).toBe(false);
        }
        expect((await fs.readdir(skillsDir)).sort()).toEqual(expectedSkills.sort());
        expect(await FileSystemUtils.directoryExists(path.join(testDir, '.dsh', 'commands'))).toBe(false);
        expect((await fs.readdir(path.join(testDir, '.agents', 'skills'))).sort()).toEqual(expectedShared.sort());

        consoleSpy.mockClear();
        await updateCommand.execute(testDir);
        expect(consoleSpy.mock.calls.flat().map(String).join('\n')).not.toContain('Updating 1 tool(s)');
        expect((await fs.readdir(skillsDir)).sort()).toEqual(expectedSkills.sort());
        for (const file of customFiles) {
          expect(await fs.readFile(file, 'utf-8')).toBe('custom skill instructions');
        }
      }
    );

    it('should update MiniMax Code skills without touching unrelated global skills', async () => {
      const skillsDir = path.join(testDir, '.minimax', 'skills');
      const exploreSkill = path.join(skillsDir, 'openspec-explore', 'SKILL.md');
      const customSkill = path.join(skillsDir, 'my-custom-skill', 'SKILL.md');
      await fs.mkdir(path.dirname(exploreSkill), { recursive: true });
      await fs.writeFile(exploreSkill, 'old content');
      await fs.mkdir(path.dirname(customSkill), { recursive: true });
      await fs.writeFile(customSkill, 'custom content');

      await updateCommand.execute(testDir);

      expect(await fs.readFile(exploreSkill, 'utf-8')).toContain('name: openspec-explore');
      expect(await fs.readFile(customSkill, 'utf-8')).toBe('custom content');
      expect(await FileSystemUtils.directoryExists(path.join(testDir, 'home', '.minimax'))).toBe(false);
      expect(await FileSystemUtils.directoryExists(path.join(testDir, '.mavis'))).toBe(false);
    });

    it('should not update MiniMax skills through a linked directory outside the global skills root', async () => {
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-minimax-outside-'));
      const skillsRoot = path.join(testDir, '.minimax', 'skills');
      const linkedSkillDir = path.join(skillsRoot, 'openspec-explore');
      const skillFile = path.join(outsideDir, 'SKILL.md');
      const oldSkillContent = `---
name: openspec-explore
metadata:
  author: openspec
  version: "0.9"
---

Outside content
`;
      await fs.mkdir(skillsRoot, { recursive: true });
      await fs.writeFile(skillFile, oldSkillContent);

      try {
        await fs.symlink(
          outsideDir,
          linkedSkillDir,
          process.platform === 'win32' ? 'junction' : 'dir'
        );

        // A link the user made is theirs: kept, and nothing is written through it.

        await updateCommand.execute(testDir);

        expect(await fs.readFile(skillFile, 'utf-8')).toBe(oldSkillContent);
      } finally {
        await fs.rm(outsideDir, { recursive: true, force: true });
      }
    });

    it('should not delete MiniMax skills through a linked directory outside the global skills root', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'custom',
        workflows: ['propose'],
        delivery: 'skills',
      });
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-minimax-outside-'));
      const skillsRoot = path.join(testDir, '.minimax', 'skills');
      const linkedSkillDir = path.join(skillsRoot, 'openspec-explore');
      const skillFile = path.join(outsideDir, 'SKILL.md');
      const oldSkillContent = `---
name: openspec-explore
metadata:
  author: openspec
  version: "0.9"
---

Outside content
`;
      await fs.mkdir(skillsRoot, { recursive: true });
      await fs.writeFile(skillFile, oldSkillContent);

      try {
        await fs.symlink(
          outsideDir,
          linkedSkillDir,
          process.platform === 'win32' ? 'junction' : 'dir'
        );

        // A link the user made is theirs: kept, and nothing is written through it.

        await updateCommand.execute(testDir);

        expect(await fs.readFile(skillFile, 'utf-8')).toBe(oldSkillContent);
      } finally {
        await fs.rm(outsideDir, { recursive: true, force: true });
      }
    });

    it('should not update generated artifacts through a linked tool directory outside the project', async () => {
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-update-outside-'));
      const skillFile = path.join(
        outsideDir,
        'skills',
        'openspec-explore',
        'SKILL.md'
      );
      const oldSkillContent = `---
name: openspec-explore
metadata:
  author: openspec
  version: "0.9"
---

Outside content
`;
      await fs.mkdir(path.dirname(skillFile), { recursive: true });
      await fs.writeFile(skillFile, oldSkillContent);

      try {
        await fs.symlink(
          outsideDir,
          path.join(testDir, '.claude'),
          process.platform === 'win32' ? 'junction' : 'dir'
        );

        await expect(updateCommand.execute(testDir)).rejects.toThrow(
          'OpenSpec update failed for: Claude Code'
        );

        expect(await fs.readFile(skillFile, 'utf-8')).toBe(oldSkillContent);
        expect(await fs.readdir(path.join(outsideDir, 'skills'))).toEqual([
          'openspec-explore',
        ]);
      } finally {
        await fs.rm(outsideDir, { recursive: true, force: true });
      }
    });

    it('should not delete generated artifacts through a linked tool directory outside the project', async () => {
      setMockConfig({ featureFlags: {}, profile: 'core', delivery: 'commands' });
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-update-outside-'));
      const skillFile = path.join(
        outsideDir,
        'skills',
        'openspec-explore',
        'SKILL.md'
      );
      await fs.mkdir(path.dirname(skillFile), { recursive: true });
      await fs.writeFile(
        skillFile,
        `---
name: openspec-explore
metadata:
  author: openspec
  version: "0.9"
---
`
      );

      try {
        await fs.symlink(
          outsideDir,
          path.join(testDir, '.claude'),
          process.platform === 'win32' ? 'junction' : 'dir'
        );

        await expect(updateCommand.execute(testDir)).rejects.toThrow(
          'OpenSpec update failed for: Claude Code'
        );

        await expect(fs.stat(skillFile)).resolves.toBeDefined();
      } finally {
        await fs.rm(outsideDir, { recursive: true, force: true });
      }
    });

    it('should show the Hermes setup note when updating a configured Hermes tool', async () => {
      const exploreSkillDir = path.join(testDir, '.hermes', 'skills', 'openspec-explore');
      await fs.mkdir(exploreSkillDir, { recursive: true });
      await fs.writeFile(
        path.join(exploreSkillDir, 'SKILL.md'),
        `---\nname: openspec-explore\nmetadata:\n  author: openspec\n  version: "0.9"\n---\n\nOld instructions content\n`
      );

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      const logCalls = consoleSpy.mock.calls.flat().map(String);
      expect(
        logCalls.some(
          (entry) => entry.includes('Setup required for Hermes Agent') && entry.includes('skills.external_dirs'),
        ),
      ).toBe(true);

      consoleSpy.mockRestore();
    });

    it('should show the Hermes setup note even when Hermes is already up to date', async () => {
      const initCommand = new InitCommand({ tools: 'hermes' });
      await initCommand.execute(testDir);

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      const logCalls = consoleSpy.mock.calls.flat().map(String);
      expect(logCalls.some((entry) => entry.includes('up to date'))).toBe(true);
      expect(
        logCalls.some(
          (entry) => entry.includes('Setup required for Hermes Agent') && entry.includes('skills.external_dirs'),
        ),
      ).toBe(true);

      consoleSpy.mockRestore();
    });







    it('should refresh a listed Codex shared skill tree with the shared wording', async () => {
      await new InitCommand({ tools: 'codex,agents' }).execute(testDir);
      const consoleSpy = vi.spyOn(console, 'log');

      await new UpdateCommand({ force: true }).execute(testDir);

      const proposeSkill = await fs.readFile(
        path.join(testDir, '.agents', 'skills', 'openspec-propose', 'SKILL.md'),
        'utf-8'
      );
      expect(proposeSkill).toContain('ask me to apply it');
      expect(proposeSkill).not.toMatch(/\$openspec-|\/openspec-/);
      expect(
        consoleSpy.mock.calls.flat().map(String).some((entry) =>
          entry.includes('Force updating 2 tool(s): codex, agents')
        )
      ).toBe(true);
    });

    it('should refresh a shared skill tree listed for Amp', async () => {
      await new InitCommand({ tools: 'amp' }).execute(testDir);
      const skillsDir = path.join(testDir, '.agents', 'skills');
      const skillFile = path.join(skillsDir, 'openspec-propose', 'SKILL.md');
      await fs.writeFile(skillFile, 'stale Amp skill');

      await new UpdateCommand({ force: true }).execute(testDir);

      expect(await fs.readFile(path.join(skillsDir, '.openspec-target'), 'utf-8')).toBe('amp\n');
      const updated = await fs.readFile(skillFile, 'utf-8');
      expect(updated).toContain('name: openspec-propose');
      expect(updated).toContain('ask me to apply it');
      expect(updated).not.toContain('stale Amp skill');
    });

    it('refreshes the skills `npx skills add` put in the project, like any other install', async () => {
      await new InitCommand({ tools: 'agents' }).execute(testDir);
      const skillsDir = path.join(testDir, '.agents', 'skills');
      // `npx skills add Fission-AI/OpenSpec` leaves no list file, only its lock.
      await fs.rm(path.join(skillsDir, '.openspec-target'));
      await fs.writeFile(path.join(testDir, 'skills-lock.json'), JSON.stringify({
        version: 1,
        skills: { 'openspec-propose': { source: 'Fission-AI/OpenSpec', sourceType: 'github' } },
      }));
      const skillFile = path.join(skillsDir, 'openspec-propose', 'SKILL.md');
      await fs.writeFile(skillFile, 'stale package skill');

      await new UpdateCommand().execute(testDir);

      const updated = await fs.readFile(skillFile, 'utf-8');
      expect(updated).toContain('name: openspec-propose');
      expect(updated).not.toContain('stale package skill');
    });

    it('should refresh Antigravity workflows beside Codex in the one shared skills folder', async () => {
      await new InitCommand({ tools: 'antigravity,codex' }).execute(testDir);

      await new UpdateCommand({ force: true }).execute(testDir);

      // Antigravity gets no workflows any more, so it has no files of its own.
      const skillsDir = path.join(testDir, '.agents', 'skills');
      expect(await fs.readFile(path.join(skillsDir, '.openspec-target'), 'utf-8')).toBe('antigravity\ncodex\n');
      const proposeSkill = await fs.readFile(
        path.join(skillsDir, 'openspec-propose', 'SKILL.md'),
        'utf-8'
      );
      expect(proposeSkill).toContain('ask me to apply it');
      expect(proposeSkill).not.toMatch(/\$openspec-|\/openspec-/);
      expect(await FileSystemUtils.directoryExists(path.join(testDir, '.agents', 'workflows'))).toBe(false);
      expect(getConfiguredToolsForProfileSync(testDir)).toEqual([
        'antigravity',
        'codex',
      ]);
    });






    it('should add an explicit Codex init beside the agents target', async () => {
      await new InitCommand({ tools: 'agents' }).execute(testDir);

      await new InitCommand({ tools: 'codex' }).execute(testDir);

      const skillsDir = path.join(testDir, '.agents', 'skills');
      expect(await fs.readFile(path.join(skillsDir, '.openspec-target'), 'utf-8')).toBe('agents\ncodex\n');
      const proposeSkill = await fs.readFile(
        path.join(skillsDir, 'openspec-propose', 'SKILL.md'),
        'utf-8'
      );
      expect(proposeSkill).toContain('ask me to apply it');
      expect(proposeSkill).not.toMatch(/\$openspec-|\/openspec-/);
    });








    it('should update core profile skill files when tool is configured', async () => {
      // Set up a configured tool with one skill directory
      const skillsDir = path.join(testDir, '.claude', 'skills');

      // Create at least one skill to mark tool as configured
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      await updateCommand.execute(testDir);

      // Verify core profile skill files were created/updated (propose, explore, apply, update, sync, archive)
      const coreSkillNames = [
        'openspec-explore',
        'openspec-apply-change',
        'openspec-update-change',
        'openspec-sync-specs',
        'openspec-archive-change',
        'openspec-propose',
      ];

      for (const skillName of coreSkillNames) {
        const skillFile = path.join(skillsDir, skillName, 'SKILL.md');
        const exists = await FileSystemUtils.fileExists(skillFile);
        expect(exists).toBe(true);

        const content = await fs.readFile(skillFile, 'utf-8');
        expect(content).toContain('---');
        expect(content).toContain('name:');
        expect(content).toContain('description:');
      }

      // Verify non-core skills are NOT created
      const nonCoreSkillNames = [
        'openspec-new-change',
        'openspec-continue-change',
        'openspec-ff-change',
        'openspec-bulk-archive-change',
        'openspec-verify-change',
      ];

      for (const skillName of nonCoreSkillNames) {
        const skillFile = path.join(skillsDir, skillName, 'SKILL.md');
        const exists = await FileSystemUtils.fileExists(skillFile);
        expect(exists).toBe(false);
      }
    });

    it('should update skill files for configured shared agents target', async () => {
      const skillsDir = path.join(testDir, '.agents', 'skills');
      const proposeSkillDir = path.join(skillsDir, 'openspec-propose');
      await fs.mkdir(proposeSkillDir, { recursive: true });
      await fs.writeFile(path.join(skillsDir, '.openspec-target'), 'agents\n');
      await fs.writeFile(path.join(proposeSkillDir, 'SKILL.md'), 'stale content');

      await updateCommand.execute(testDir);

      const updatedSkill = await fs.readFile(
        path.join(proposeSkillDir, 'SKILL.md'),
        'utf-8'
      );
      expect(updatedSkill).toContain('name: openspec-propose');
      expect(updatedSkill).not.toBe('stale content');
    });
  });



  describe('multi-tool support', () => {
    it('should update multiple configured tools', async () => {
      await new InitCommand({ tools: 'claude,cursor' }).execute(testDir);
      const sharedSkill = path.join(testDir, '.agents', 'skills', 'openspec-explore', 'SKILL.md');
      await fs.writeFile(sharedSkill, 'stale content');

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Updating 2 tool(s)')
      );

      const claudeSkill = await fs.readFile(
        path.join(testDir, '.claude', 'skills', 'openspec-explore', 'SKILL.md'),
        'utf-8'
      );
      expect(claudeSkill).toContain('name: openspec-explore');
      expect(await fs.readFile(sharedSkill, 'utf-8')).toBe(claudeSkill);

      consoleSpy.mockRestore();
    });

    it('should report tool update failures to automation', async () => {
      // Set up a configured tool
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      // Mock writeFile to fail for skills
      failSkillFetch();
      const originalWriteFile = FileSystemUtils.writeFile.bind(FileSystemUtils);
      const writeSpy = vi
        .spyOn(FileSystemUtils, 'writeFile')
        .mockImplementation(async (filePath, content) => {
          if (filePath.includes('SKILL.md')) {
            throw new Error('EACCES: permission denied');
          }
          return originalWriteFile(filePath, content);
        });

      const consoleSpy = vi.spyOn(console, 'log');

      await expect(updateCommand.execute(testDir)).rejects.toThrow(
        'OpenSpec update failed for: Claude Code'
      );

      // Should report failure
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed')
      );

      writeSpy.mockRestore();
      consoleSpy.mockRestore();
    });

    // Kiro's own skills folder holds a 1.x copy that OpenSpec may not replace
    // (read-only folder), so Kiro's links fail. POSIX permissions only.
    async function lockKiroSkills(): Promise<() => Promise<void>> {
      const kiroSkills = path.join(testDir, '.kiro', 'skills');
      await writeReleasedSkill(kiroSkills, 'openspec-explore');
      await fs.chmod(kiroSkills, 0o555);
      return () => fs.chmod(kiroSkills, 0o755);
    }


    it.skipIf(process.platform === 'win32')('should not suggest an IDE restart when only the IDE tool fails', async () => {
      // Kiro is an IDE tool, Claude a CLI. Kiro's links fail; Claude's work.
      await writeReleasedSkill(path.join(testDir, '.claude', 'skills'), 'openspec-explore');
      const unlock = await lockKiroSkills();
      const consoleSpy = vi.spyOn(console, 'log');

      try {
        await expect(updateCommand.execute(testDir)).rejects.toThrow('OpenSpec update failed for: Kiro');
      } finally {
        await unlock();
      }
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Updated: Claude Code'));
      expect(consoleSpy).not.toHaveBeenCalledWith(expect.stringContaining('Restart your IDE'));
    });
  });

  describe('tool detection', () => {
    it('should detect tool as configured only when skill file exists', async () => {
      // Create skills directory but no skill files
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await fs.mkdir(skillsDir, { recursive: true });

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      // Should report no configured tools
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('No configured tools found')
      );

      consoleSpy.mockRestore();
    });

    it('should detect tool when any single skill exists', async () => {
      // Create only one skill file
      const skillDir = path.join(
        testDir,
        '.claude',
        'skills',
        'openspec-archive-change'
      );
      await fs.mkdir(skillDir, { recursive: true });
      await fs.writeFile(path.join(skillDir, 'SKILL.md'), 'old');

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      // Should detect and update Claude
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Updating 1 tool(s): claude')
      );

      consoleSpy.mockRestore();
    });
  });

  describe('skill content validation', () => {
    it('should generate valid YAML frontmatter in skill files', async () => {
      // Set up a configured tool
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      await updateCommand.execute(testDir);

      const skillContent = await fs.readFile(
        path.join(skillsDir, 'openspec-explore', 'SKILL.md'),
        'utf-8'
      );

      // Validate frontmatter structure
      expect(skillContent).toMatch(/^---\n/);
      expect(skillContent).toContain('name:');
      expect(skillContent).toContain('description:');
      expect(skillContent).toContain('license:');
      expect(skillContent).toContain('compatibility:');
      expect(skillContent).toContain('metadata:');
      expect(skillContent).toContain('author:');
      expect(skillContent).toContain('version:');
      expect(skillContent).toMatch(/---\n\n/);
    });

    it('should include proper instructions in skill files', async () => {
      // Set up a configured tool with apply-change skill (which is in core profile)
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-apply-change');

      await updateCommand.execute(testDir);

      const skillContent = await fs.readFile(
        path.join(skillsDir, 'openspec-apply-change', 'SKILL.md'),
        'utf-8'
      );

      // Apply skill should contain implementation instructions
      expect(skillContent.toLowerCase()).toContain('task');
    });
  });

  describe('success output', () => {
    it('should display success message with tool name', async () => {
      // Set up a configured tool
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      // The success output uses "✓ Updated: <name>"
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Updated: Claude Code')
      );

      consoleSpy.mockRestore();
    });

    it('should not suggest an IDE restart for CLI-only tools', async () => {
      // Set up a configured CLI tool
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      expect(consoleSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('Restart your IDE')
      );

      consoleSpy.mockRestore();
    });

    it.each(['both', 'commands', 'skills'] as const)('should name skills as the IDE surface with %s delivery', async (delivery) => {
      setMockConfig({ featureFlags: {}, profile: 'core', delivery });
      await new InitCommand({ tools: 'cursor' }).execute(testDir);
      await fs.writeFile(
        path.join(testDir, '.agents', 'skills', 'openspec-explore', 'SKILL.md'),
        'stale content'
      );

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Restart your IDE to refresh skills.')
      );
      expect(await FileSystemUtils.directoryExists(
        path.join(testDir, '.cursor', 'commands')
      )).toBe(false);
      expect(await FileSystemUtils.fileExists(
        path.join(testDir, '.agents', 'skills', 'openspec-explore', 'SKILL.md')
      )).toBe(true);

      consoleSpy.mockClear();
      await updateCommand.execute(testDir);

      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('up to date'));
      expect(consoleSpy).not.toHaveBeenCalledWith(expect.stringContaining('Restart your IDE'));

      consoleSpy.mockRestore();
    });

    it.each(['both', 'commands', 'skills'] as const)(
      'should describe removal-only IDE updates with %s delivery',
      async (delivery) => {
        setMockConfig({ featureFlags: {}, profile: 'core', delivery });
        await new InitCommand({ tools: 'cursor' }).execute(testDir);
        setMockConfig({ featureFlags: {}, profile: 'custom', workflows: [], delivery });
        const consoleSpy = vi.spyOn(console, 'log');

        await updateCommand.execute(testDir);

        expect(await FileSystemUtils.fileExists(
          path.join(testDir, '.cursor', 'commands', 'opsx-explore.md')
        )).toBe(false);
        expect(await FileSystemUtils.fileExists(
          path.join(testDir, '.cursor', 'skills', 'openspec-explore', 'SKILL.md')
        )).toBe(false);
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('Restart your IDE to refresh skills.')
        );
        expect(consoleSpy).not.toHaveBeenCalledWith(
          expect.stringContaining('Restart your IDE for the new')
        );
      }
    );

    it('should not suggest an IDE restart when only a CLI tool needs updating', async () => {
      await new InitCommand({ tools: 'claude,cursor' }).execute(testDir);
      await fs.rm(path.join(testDir, '.claude', 'skills', 'openspec-explore'), { recursive: true });
      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Updated: Claude Code'));
      expect(consoleSpy).not.toHaveBeenCalledWith(expect.stringContaining('Updated: Cursor'));
      expect(consoleSpy).not.toHaveBeenCalledWith(expect.stringContaining('Restart your IDE'));
      consoleSpy.mockRestore();
    });

  });

  describe('smart update detection', () => {
    it('should show "up to date" message when skills have current version', async () => {
      // Initialize full core profile output so there is no profile/delivery drift.
      const initCommand = new InitCommand({ tools: 'claude' });
      await initCommand.execute(testDir);

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('up to date')
      );
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('--force')
      );

      consoleSpy.mockRestore();
    });

    it('should create GitHub Copilot cloud files when github-copilot is up to date', async () => {
      const initCommand = new InitCommand({ tools: 'github-copilot', copilotCloud: true });
      await initCommand.execute(testDir);

      const setupStepsPath = path.join(testDir, '.github', 'workflows', 'copilot-setup-steps.yml');
      const agentPath = path.join(testDir, '.github', 'agents', 'openspec.agent.md');
      await fs.rm(setupStepsPath, { force: true });
      await fs.rm(agentPath, { force: true });

      await updateCommand.execute(testDir);

      await expect(fs.readFile(setupStepsPath, 'utf8')).resolves.toContain('copilot-setup-steps:');
      await expect(fs.readFile(agentPath, 'utf8')).resolves.toContain('# OpenSpec Agent');
    });

    it('should not create cloud files on update when Copilot is configured but not opted in', async () => {
      // Seed a configured github-copilot WITHOUT opting into cloud files.
      const initCommand = new InitCommand({ tools: 'github-copilot' });
      await initCommand.execute(testDir);

      await updateCommand.execute(testDir);

      await expect(
        fs.stat(path.join(testDir, '.github', 'workflows', 'copilot-setup-steps.yml'))
      ).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(
        fs.stat(path.join(testDir, '.github', 'agents', 'openspec.agent.md'))
      ).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('should remove managed cloud files on update when the user has opted out', async () => {
      await new InitCommand({ tools: 'github-copilot', copilotCloud: true }).execute(testDir);
      const setupStepsPath = path.join(testDir, '.github', 'workflows', 'copilot-setup-steps.yml');
      const agentPath = path.join(testDir, '.github', 'agents', 'openspec.agent.md');
      expect(await fs.stat(setupStepsPath)).toBeTruthy();

      await persistCopilotCloudOptIn(testDir, false); // explicit opt-out

      await new UpdateCommand({ force: true }).execute(testDir);

      await expect(fs.stat(setupStepsPath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.stat(agentPath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('should preserve a customized cloud file on update even when opted out', async () => {
      await new InitCommand({ tools: 'github-copilot', copilotCloud: true }).execute(testDir);
      const setupStepsPath = path.join(testDir, '.github', 'workflows', 'copilot-setup-steps.yml');
      await fs.writeFile(setupStepsPath, 'name: my own workflow\n');

      await persistCopilotCloudOptIn(testDir, false); // explicit opt-out

      await new UpdateCommand({ force: true }).execute(testDir);

      // A user-customized file is never removed, even on opt-out.
      await expect(fs.readFile(setupStepsPath, 'utf8')).resolves.toBe('name: my own workflow\n');
    });

    it('should warn when GitHub Copilot cloud files cannot be synchronized', async () => {
      const initCommand = new InitCommand({ tools: 'github-copilot', copilotCloud: true });
      await initCommand.execute(testDir);

      const agentsPath = path.join(testDir, '.github', 'agents');
      await fs.rm(agentsPath, { recursive: true, force: true });
      await fs.writeFile(agentsPath, 'blocks the generated agent directory');
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await updateCommand.execute(testDir);

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('failed to sync Copilot cloud agent files')
      );
    });

    it('should detect update needed when generatedBy is missing', async () => {
      // Set up a configured tool without generatedBy
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await fs.mkdir(path.join(skillsDir, 'openspec-explore'), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(skillsDir, 'openspec-explore', 'SKILL.md'),
        `---
name: openspec-explore
metadata:
  author: openspec
  version: "1.0"
---

Legacy content without generatedBy
`
      );

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      // Should show "unknown → version" in the update message
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('unknown')
      );

      consoleSpy.mockRestore();
    });

    it('should detect update needed when version differs', async () => {
      // Set up a configured tool with old version
      const skillsDir = path.join(testDir, '.claude', 'skills');
      const oldSkill = await writeReleasedSkill(skillsDir, 'openspec-explore');
      await fs.writeFile(
        oldSkill,
        (await fs.readFile(oldSkill, 'utf-8')).replace(/generatedBy:\s*"[^"]+"/, 'generatedBy: "0.1.0"')
      );

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      // Should show version transition
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('0.1.0')
      );

      consoleSpy.mockRestore();
    });

    it('should write updated skill files as the published text, with no generatedBy', async () => {
      // Set up a configured tool with a skill an earlier release stamped
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      await updateCommand.execute(testDir);

      const updatedContent = await fs.readFile(
        path.join(skillsDir, 'openspec-explore', 'SKILL.md'),
        'utf-8'
      );

      // The same file the repository publishes in skills/, for every release.
      expect(updatedContent).not.toContain('generatedBy');
      expect(updatedContent).toBe(
        await fs.readFile(path.join(process.cwd(), 'skills', 'openspec-explore', 'SKILL.md'), 'utf-8')
      );
    });
  });

  describe('--force flag', () => {
    it('should update when force is true even if up to date', async () => {
      // Set up a configured tool with current version
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await fs.mkdir(path.join(skillsDir, 'openspec-explore'), {
        recursive: true,
      });

      const { version } = await import('../../package.json');
      await fs.writeFile(
        path.join(skillsDir, 'openspec-explore', 'SKILL.md'),
        `---
metadata:
  generatedBy: "${version}"
---
Content
`
      );

      const consoleSpy = vi.spyOn(console, 'log');

      // Create update command with force option
      const forceUpdateCommand = new UpdateCommand({ force: true });
      await forceUpdateCommand.execute(testDir);

      // Should show "Force updating" message
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Force updating')
      );

      // Should show updated message
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Updated: Claude Code')
      );

      consoleSpy.mockRestore();
    });

    it('should not show --force hint when force is used', async () => {
      // Set up a configured tool
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      const consoleSpy = vi.spyOn(console, 'log');

      const forceUpdateCommand = new UpdateCommand({ force: true });
      await forceUpdateCommand.execute(testDir);

      // Get all console.log calls as strings
      const allCalls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );

      // Should not show "Use --force" since force was used
      const hasForceHint = allCalls.some(call => call.includes('Use --force'));
      expect(hasForceHint).toBe(false);

      consoleSpy.mockRestore();
    });

    it('should update all tools when force is used with mixed versions', async () => {
      await new InitCommand({ tools: 'claude,cursor' }).execute(testDir);
      await fs.writeFile(
        path.join(testDir, '.agents', 'skills', 'openspec-explore', 'SKILL.md'),
        'stale content'
      );

      const consoleSpy = vi.spyOn(console, 'log');

      const forceUpdateCommand = new UpdateCommand({ force: true });
      await forceUpdateCommand.execute(testDir);

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Force updating 2 tool(s)')
      );

      consoleSpy.mockRestore();
    });

  });

  describe('version tracking', () => {
    it('should show version in success message', async () => {
      // Set up a configured tool
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      // Should show version in success message
      const { version } = await import('../../package.json');
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining(`(v${version})`)
      );

      consoleSpy.mockRestore();
    });

    it('should only update tools that need updating', async () => {
      await new InitCommand({ tools: 'claude,cursor' }).execute(testDir);
      await fs.rm(path.join(testDir, '.claude', 'skills', 'openspec-explore'), { recursive: true });

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Updating 1 tool(s)')
      );
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Already up to date: cursor')
      );
      expect(consoleSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('Restart your IDE')
      );

      consoleSpy.mockRestore();
    });

  });



  describe('profile-aware updates', () => {
    it('should prune EasyCode profile changes while preserving user files', async () => {
      await new InitCommand({ tools: 'easycode' }).execute(testDir);

      const skillsDir = path.join(testDir, '.easycode', 'skills');
      const userSkill = path.join(skillsDir, 'personal', 'SKILL.md');
      await fs.mkdir(path.dirname(userSkill), { recursive: true });
      await fs.writeFile(userSkill, 'Keep my skill');

      setMockConfig({ featureFlags: {}, profile: 'custom', delivery: 'skills', workflows: ['explore', 'new'] });
      await updateCommand.execute(testDir);

      for (const skillName of ['openspec-explore', 'openspec-new-change']) {
        expect(await fs.readFile(path.join(testDir, '.agents', 'skills', skillName, 'SKILL.md'), 'utf-8')).toContain(`name: ${skillName}`);
      }
      expect(await FileSystemUtils.fileExists(path.join(testDir, '.agents', 'skills', 'openspec-propose', 'SKILL.md'))).toBe(false);
      expect(await fs.readFile(userSkill, 'utf-8')).toBe('Keep my skill');
    });

    it('should sync an AtomCode profile change and preserve custom files', async () => {
      setMockConfig({
        featureFlags: {}, profile: 'custom', delivery: 'both', workflows: ['explore', 'new'],
      });
      await new InitCommand({ tools: 'atomcode' }).execute(testDir);

      const skillsDir = path.join(testDir, '.atomcode', 'skills');
      const sharedDir = path.join(testDir, '.agents', 'skills');
      const customSkill = path.join(skillsDir, 'my-custom-skill', 'SKILL.md');
      await fs.mkdir(path.dirname(customSkill), { recursive: true });
      await fs.writeFile(customSkill, 'my custom skill');

      setMockConfig({ featureFlags: {}, profile: 'core', delivery: 'both' });
      await updateCommand.execute(testDir);

      expect(await FileSystemUtils.fileExists(
        path.join(sharedDir, 'openspec-new-change', 'SKILL.md')
      )).toBe(false);
      for (const skillName of ['openspec-propose', 'openspec-explore']) {
        expect(await FileSystemUtils.fileExists(path.join(sharedDir, skillName, 'SKILL.md'))).toBe(true);
      }
      expect(await fs.readFile(customSkill, 'utf-8')).toBe('my custom skill');
      expect(getConfiguredToolsForProfileSync(testDir)).toContain('atomcode');

      const consoleSpy = vi.spyOn(console, 'log');
      await updateCommand.execute(testDir);
      expect(consoleSpy.mock.calls.flat().map(String).some((line) => line.includes('up to date')))
        .toBe(true);
    });

    it('should generate only profile workflows when custom profile is set', async () => {
      // Set custom profile with only explore and new
      setMockConfig({
        featureFlags: {},
        profile: 'custom',
        delivery: 'both',
        workflows: ['explore', 'new'],
      });

      // Set up a configured tool
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      await updateCommand.execute(testDir);

      // Should create explore and new skills
      expect(await FileSystemUtils.fileExists(
        path.join(skillsDir, 'openspec-explore', 'SKILL.md')
      )).toBe(true);
      expect(await FileSystemUtils.fileExists(
        path.join(skillsDir, 'openspec-new-change', 'SKILL.md')
      )).toBe(true);

      // Should NOT create non-profile skills
      expect(await FileSystemUtils.fileExists(
        path.join(skillsDir, 'openspec-apply-change', 'SKILL.md')
      )).toBe(false);
      expect(await FileSystemUtils.fileExists(
        path.join(skillsDir, 'openspec-propose', 'SKILL.md')
      )).toBe(false);
    });


    it('should list a single missing core workflow when custom profile lacks only update', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'custom',
        delivery: 'both',
        workflows: ['propose', 'explore', 'apply', 'sync', 'archive'],
      });

      const initCommand = new InitCommand({ tools: 'claude' });
      await initCommand.execute(testDir);

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      const calls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );
      expect(calls.some(call =>
        call.includes('Your custom profile is missing 1 core workflow: update')
      )).toBe(true);
      expect(calls.some(call =>
        call.includes('to add it, or')
      )).toBe(true);

      consoleSpy.mockRestore();
    });

    it('should not display a missing-core note when custom profile covers core workflows', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'custom',
        delivery: 'both',
        workflows: ['propose', 'explore', 'apply', 'update', 'sync', 'archive', 'verify'],
      });

      const initCommand = new InitCommand({ tools: 'claude' });
      await initCommand.execute(testDir);

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      const calls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );
      expect(calls.some(call =>
        call.includes('Your custom profile is missing')
      )).toBe(false);

      consoleSpy.mockRestore();
    });

    it('should name the workflows the core profile leaves out (#1076)', async () => {
      setMockConfig({ featureFlags: {}, profile: 'core', delivery: 'both' });

      const initCommand = new InitCommand({ tools: 'claude' });
      await initCommand.execute(testDir);

      const consoleSpy = vi.spyOn(console, 'log');

      // The up-to-date path is where a user chasing a missing command lands:
      // troubleshooting tells them to run `openspec update` first.
      await updateCommand.execute(testDir);

      const calls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );
      const note = calls.find(call => call.includes('more workflows are available'));
      expect(note).toBeTruthy();
      for (const workflow of ['new', 'continue', 'ff', 'bulk-archive', 'verify', 'onboard']) {
        expect(note).toContain(workflow);
      }

      consoleSpy.mockRestore();
    });

    it('should not repeat the profile pointer when the missing-core note already gave it', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'custom',
        delivery: 'both',
        workflows: ['propose', 'explore', 'apply', 'sync', 'archive'],
      });

      const initCommand = new InitCommand({ tools: 'claude' });
      await initCommand.execute(testDir);

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      const calls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );
      expect(calls.some(call => call.includes('Your custom profile is missing'))).toBe(true);
      expect(calls.some(call => call.includes('more workflows are available'))).toBe(false);

      consoleSpy.mockRestore();
    });

    it('should not advertise missing workflows when the profile installs all of them', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'custom',
        delivery: 'both',
        workflows: [...ALL_WORKFLOWS],
      });

      const initCommand = new InitCommand({ tools: 'claude' });
      await initCommand.execute(testDir);

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      const calls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );
      expect(calls.some(call => call.includes('more workflows are available'))).toBe(false);
      expect(calls.some(call => call.includes('more workflow is available'))).toBe(false);

      consoleSpy.mockRestore();
    });

    it('should respect skills-only delivery setting', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'core',
        delivery: 'skills',
      });

      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      await updateCommand.execute(testDir);

      // Skills should be created
      expect(await FileSystemUtils.fileExists(
        path.join(skillsDir, 'openspec-explore', 'SKILL.md')
      )).toBe(true);

      // Commands should NOT be created
      const commandsDir = path.join(testDir, '.claude', 'commands', 'opsx');
      expect(await FileSystemUtils.fileExists(
        path.join(commandsDir, 'explore.md')
      )).toBe(false);

      // Skill content should name skills, not commands that were never
      // generated: the shared copy names them plainly.
      const skillContent = await fs.readFile(
        path.join(skillsDir, 'openspec-explore', 'SKILL.md'),
        'utf-8'
      );
      expect(skillContent).not.toContain('/opsx:');
      expect(skillContent).not.toContain('/opsx-');
      expect(skillContent).toContain('name: openspec-');

      // update-change references several other workflows; a command missing
      // from the reference map would leave a raw /opsx: reference behind
      const updateSkillContent = await fs.readFile(
        path.join(skillsDir, 'openspec-update-change', 'SKILL.md'),
        'utf-8'
      );
      expect(updateSkillContent).not.toContain('/opsx:');
      expect(updateSkillContent).not.toContain('/opsx-');
      expect(updateSkillContent).toContain('name: openspec-');
    });

    it('should install skills even when delivery is set to commands', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'core',
        delivery: 'commands',
      });

      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      await updateCommand.execute(testDir);

      // The setting is still read but changes nothing: skills, no commands.
      expect(await fs.readFile(
        path.join(skillsDir, 'openspec-explore', 'SKILL.md'), 'utf-8'
      )).toContain('name: openspec-explore');
      expect(await FileSystemUtils.directoryExists(
        path.join(testDir, '.claude', 'commands')
      )).toBe(false);
    });

    it('should be a no-op on second update run for commands-only delivery', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'core',
        delivery: 'commands',
      });

      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      // First run updates commands and removes skills
      await updateCommand.execute(testDir);

      const consoleSpy = vi.spyOn(console, 'log');

      // Second run should report all tools up to date without updating
      await updateCommand.execute(testDir);

      const logCalls = consoleSpy.mock.calls.flat().map(String);
      expect(logCalls.some((entry) => entry.includes('up to date'))).toBe(true);
      expect(logCalls.some((entry) => entry.includes('Updating 1 tool(s)'))).toBe(false);

      consoleSpy.mockRestore();
    });

    it.each(['both', 'skills', 'commands'] as const)(
      'should refresh Codex skills and not create global prompts when delivery=%s',
      async (delivery) => {
        setMockConfig({
          featureFlags: {},
          profile: 'core',
          delivery,
        });

        const skillsDir = path.join(testDir, '.agents', 'skills');
        await markCodexTarget(skillsDir);
        await writeReleasedSkill(skillsDir, 'openspec-explore');

        await updateCommand.execute(testDir);

        const skillFile = path.join(skillsDir, 'openspec-explore', 'SKILL.md');
        expect(await FileSystemUtils.fileExists(skillFile)).toBe(true);
        const skillContent = await fs.readFile(skillFile, 'utf-8');
        expect(skillContent).toContain('name: openspec-explore');

        const promptFile = path.join(process.env.CODEX_HOME!, 'prompts', 'opsx-explore.md');
        expect(await FileSystemUtils.fileExists(promptFile)).toBe(false);
      }
    );

    it.each(['both', 'skills'] as const)(
      'should refresh Grok Build skills and preserve user files when delivery=%s',
      async (delivery) => {
        setMockConfig({ featureFlags: {}, profile: 'core', delivery });

        const grokDir = path.join(testDir, '.grok');
        const skillsDir = path.join(grokDir, 'skills');
        const exploreSkill = path.join(skillsDir, 'openspec-explore', 'SKILL.md');
        const userNotes = path.join(grokDir, 'team-notes.md');
        const customSkill = path.join(skillsDir, 'my-custom-skill', 'SKILL.md');
        const userConfig = path.join(grokDir, 'settings.json');
        // Grok's own copy from before 2.0, with the user's notes beside it.
        await writeReleasedSkill(skillsDir, 'openspec-explore');
        await fs.writeFile(userNotes, 'my exploration notes');
        await fs.mkdir(path.dirname(customSkill), { recursive: true });
        await fs.writeFile(customSkill, 'my custom skill');
        await fs.writeFile(userConfig, '{"custom":true}\n');

        await updateCommand.execute(testDir);

        // Grok reads the one shared copy; its old SKILL.md is gone so it isn't
        // loaded twice, and the user's notes beside it stay.
        const sharedDir = path.join(testDir, '.agents', 'skills');
        for (const skillName of ['openspec-explore', 'openspec-update-change']) {
          const content = await fs.readFile(path.join(sharedDir, skillName, 'SKILL.md'), 'utf-8');
          expect(content).toContain(`name: ${skillName}`);
          expect(content).toContain('name: openspec-');
          expect(content).not.toMatch(/\/opsx[:-]/);
        }
        expect(await FileSystemUtils.fileExists(exploreSkill)).toBe(true);
        expect(await fs.readFile(userNotes, 'utf-8')).toBe('my exploration notes');
        expect(await fs.readFile(customSkill, 'utf-8')).toBe('my custom skill');
        expect(await fs.readFile(userConfig, 'utf-8')).toBe('{"custom":true}\n');
        expect((await fs.readdir(grokDir)).sort()).toEqual(['settings.json', 'skills', 'team-notes.md']);
      }
    );

    it('should sync Grok Build from a custom profile to core without removing unrelated files', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'custom',
        workflows: ['explore', 'new'],
        delivery: 'both',
      });
      await new InitCommand({ tools: 'grok' }).execute(testDir);

      const grokDir = path.join(testDir, '.grok');
      const skillsDir = path.join(grokDir, 'skills');
      const sharedDir = path.join(testDir, '.agents', 'skills');
      const openspecSkills = async () =>
        (await fs.readdir(sharedDir)).filter((name) => name === 'openspec' || name.startsWith('openspec-')).sort();
      expect(await openspecSkills()).toEqual(['openspec', 'openspec-explore', 'openspec-new-change']);
      const customSkill = path.join(skillsDir, 'openspec-custom', 'SKILL.md');
      await fs.mkdir(path.dirname(customSkill), { recursive: true });
      await fs.writeFile(customSkill, 'my custom skill');
      await fs.writeFile(path.join(grokDir, 'notes.md'), 'my Grok notes');

      setMockConfig({ featureFlags: {}, profile: 'core', delivery: 'both' });
      await updateCommand.execute(testDir);

      expect(await openspecSkills()).toEqual([
        'openspec',
        'openspec-apply-change',
        'openspec-archive-change',
        'openspec-explore',
        'openspec-propose',
        'openspec-sync-specs',
        'openspec-update-change',
      ]);
      expect((await fs.readdir(skillsDir)).sort()).toEqual([...(await openspecSkills()), 'openspec-custom'].sort());
      expect(await fs.readFile(customSkill, 'utf-8')).toBe('my custom skill');
      expect(await fs.readFile(path.join(grokDir, 'notes.md'), 'utf-8')).toBe('my Grok notes');
      expect((await fs.readdir(grokDir)).sort()).toEqual(['notes.md', 'skills']);
    });


    it('should refresh global MiniMax Code skills even with commands-only delivery', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'core',
        delivery: 'commands',
      });

      const skillFile = path.join(
        testDir,
        '.minimax',
        'skills',
        'openspec-explore',
        'SKILL.md'
      );
      await fs.mkdir(path.dirname(skillFile), { recursive: true });
      await fs.writeFile(skillFile, 'existing global skill');

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      await updateCommand.execute(testDir);

      expect(await fs.readFile(skillFile, 'utf-8')).toContain('name: openspec-explore');
      expect(await FileSystemUtils.directoryExists(path.join(testDir, 'home', '.minimax'))).toBe(false);
      const output = consoleSpy.mock.calls.flat().join('\n');
      expect(output).toContain('Updated: MiniMax Code');
      consoleSpy.mockRestore();
    });

    it('should keep skills for tools without command adapters under commands-only delivery', async () => {
      setMockConfig({
        featureFlags: {},
        profile: 'core',
        delivery: 'commands',
      });

      const { AI_TOOLS } = await import('../../src/core/config.js');
      const { resolveCommandSurfaceCapability } = await import('../../src/core/command-surface.js');
      // One with a folder of its own, where a pre-2.0 copy of its skill sits.
      const adapterlessTool = AI_TOOLS.find((tool) =>
        tool.skillsDir && tool.skillsDir !== '.agents' && resolveCommandSurfaceCapability(tool.value) === 'none'
      );
      expect(adapterlessTool).toBeDefined();
      if (!adapterlessTool?.skillsDir) {
        return;
      }

      const skillsDir = path.join(testDir, adapterlessTool.skillsDir, 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      const consoleSpy = vi.spyOn(console, 'log');
      await expect(updateCommand.execute(testDir)).resolves.toBeUndefined();

      // The tool keeps its skills (the one shared copy) and stays set up; no
      // "nothing remains" correction is due.
      expect(await fs.readFile(
        path.join(testDir, '.agents', 'skills', 'openspec-explore', 'SKILL.md'), 'utf-8'
      )).toContain('name: openspec-explore');
      expect(getConfiguredToolsForProfileSync(testDir)).toEqual([adapterlessTool.value]);
      const logCalls = consoleSpy.mock.calls.flat().map(String);
      expect(logCalls.some((entry) => entry.includes('No skills or commands remain'))).toBe(false);
    });



    it('should remove workflows outside profile during update sync', async () => {
      setMockConfig({ featureFlags: {}, profile: 'core', delivery: 'both' });

      const skillsDir = path.join(testDir, '.agents', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');
      await writeReleasedSkill(skillsDir, 'openspec-new-change');
      await fs.writeFile(path.join(skillsDir, '.openspec-target'), 'claude\n');

      await updateCommand.execute(testDir);

      expect(await FileSystemUtils.fileExists(
        path.join(skillsDir, 'openspec-new-change', 'SKILL.md')
      )).toBe(false);
    });

  });

  describe('new tool detection', () => {
    it('should detect new tool directories not currently configured', async () => {
      // Set up a configured Claude tool
      const claudeSkillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(claudeSkillsDir, 'openspec-explore');

      // Create a Cursor directory (not configured — no skills)
      await fs.mkdir(path.join(testDir, '.cursor'), { recursive: true });

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      // Should detect Cursor as a new tool
      const calls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );
      const hasNewToolMessage = calls.some(call =>
        call.includes("Detected new tool: Cursor. Run 'openspec init' to add it.")
      );
      expect(hasNewToolMessage).toBe(true);

      consoleSpy.mockRestore();
    });

    it('should consolidate multiple new tools into one message', async () => {
      const claudeSkillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(claudeSkillsDir, 'openspec-explore');

      await fs.mkdir(path.join(testDir, '.github'), { recursive: true });
      await fs.writeFile(path.join(testDir, '.github', 'copilot-instructions.md'), '');
      await fs.mkdir(path.join(testDir, '.devin'), { recursive: true });

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      const calls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );

      const consolidatedCalls = calls.filter(call =>
        call.includes('Detected new tools:')
      );
      expect(consolidatedCalls).toHaveLength(1);
      expect(consolidatedCalls[0]).toContain('GitHub Copilot');
      expect(consolidatedCalls[0]).toContain('Devin Desktop');
      expect(consolidatedCalls[0]).toContain("Run 'openspec init' to add them.");

      const repeatedSingularCalls = calls.filter(call =>
        call.includes('Detected new tool:')
      );
      expect(repeatedSingularCalls).toHaveLength(0);

      consoleSpy.mockRestore();
    });

    it('should not show new tool message when no new tools detected', async () => {
      // Set up a configured tool (only Claude, no other tool directories)
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      const calls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );
      const hasNewToolMessage = calls.some(call =>
        call.includes('Detected new tool')
      );
      expect(hasNewToolMessage).toBe(false);

      consoleSpy.mockRestore();
    });
  });

  describe('scanInstalledWorkflows', () => {
    it('should detect installed workflows across tools', async () => {
      // Create skills for Claude
      const claudeSkillsDir = path.join(testDir, '.claude', 'skills');
      await fs.mkdir(path.join(claudeSkillsDir, 'openspec-explore'), { recursive: true });
      await fs.writeFile(path.join(claudeSkillsDir, 'openspec-explore', 'SKILL.md'), 'content');
      await fs.mkdir(path.join(claudeSkillsDir, 'openspec-apply-change'), { recursive: true });
      await fs.writeFile(path.join(claudeSkillsDir, 'openspec-apply-change', 'SKILL.md'), 'content');

      const workflows = scanInstalledWorkflows(testDir, ['claude']);
      expect(workflows).toContain('explore');
      expect(workflows).toContain('apply');
      expect(workflows).not.toContain('propose');
    });

    it('should return union of workflows across multiple tools', async () => {
      const sharedSkillsDir = path.join(testDir, '.agents', 'skills');
      await fs.mkdir(path.join(sharedSkillsDir, 'openspec-explore'), { recursive: true });
      await fs.writeFile(path.join(sharedSkillsDir, 'openspec-explore', 'SKILL.md'), 'content');
      const claudeSkillsDir = path.join(testDir, '.claude', 'skills');
      await fs.mkdir(path.join(claudeSkillsDir, 'openspec-apply-change'), { recursive: true });
      await fs.writeFile(path.join(claudeSkillsDir, 'openspec-apply-change', 'SKILL.md'), 'content');

      const workflows = scanInstalledWorkflows(testDir, ['claude', 'cursor']);
      expect(workflows).toContain('explore');
      expect(workflows).toContain('apply');
    });

    it('should only match workflows in ALL_WORKFLOWS', async () => {
      // Create a custom skill directory that doesn't match any workflow
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await fs.mkdir(path.join(skillsDir, 'my-custom-skill'), { recursive: true });
      await fs.writeFile(path.join(skillsDir, 'my-custom-skill', 'SKILL.md'), 'content');

      const workflows = scanInstalledWorkflows(testDir, ['claude']);
      expect(workflows).toHaveLength(0);
    });

    it('should return empty array when no tools have skills', async () => {
      const workflows = scanInstalledWorkflows(testDir, ['claude']);
      expect(workflows).toHaveLength(0);
    });

  });

  describe('tools output', () => {
    it('should list affected tools in output', async () => {
      const skillsDir = path.join(testDir, '.claude', 'skills');
      await writeReleasedSkill(skillsDir, 'openspec-explore');

      const consoleSpy = vi.spyOn(console, 'log');

      await updateCommand.execute(testDir);

      const calls = consoleSpy.mock.calls.map(call =>
        call.map(arg => String(arg)).join(' ')
      );
      const hasToolsList = calls.some(call =>
        call.includes('Tools:') && call.includes('Claude Code')
      );
      expect(hasToolsList).toBe(true);

      consoleSpy.mockRestore();
    });
  });
});
