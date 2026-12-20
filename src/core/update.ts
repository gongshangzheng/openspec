/**
 * Update Command
 *
 * Refreshes OpenSpec skills and commands for configured tools.
 * Supports profile-aware updates and smart update detection.
 */

import path from 'path';
import chalk from 'chalk';
import ora from 'ora';
import { createRequire } from 'module';
import { FileSystemUtils } from '../utils/file-system.js';
import { AI_TOOLS, resolvePlanningDir } from './config.js';
import {
  getToolSkillStatus,
  getToolVersionStatus,
  resolveToolSkillsDir,
  toolSupportsSkills,
  type ToolVersionStatus,
  formatIdeRestart,
} from './shared/index.js';
import { keepsProjectSkills, rememberProjectSkills } from './project-skills-scope.js';
import { expectedSkillFiles, projectSkillText } from './skill-installer.js';
import { isInteractive } from '../utils/interactive.js';
import { getGlobalConfig, type Delivery, type Profile } from './global-config.js';
import { getProfileWorkflows, withRouter, SKILL_WORKFLOWS, CORE_WORKFLOWS } from './profiles.js';
import { formatOptionalWorkflowsNote } from './onboarding-commands.js';
import { getAvailableTools } from './available-tools.js';
import {
  getConfiguredToolsForProfileSync,
  getToolsNeedingProfileSync,
} from './profile-sync-drift.js';
import { normalizeGeneratedFile } from './shared/generated-fingerprint.js';
import { resolveSkillLinkDir, usesSharedSkills } from './shared/skill-paths.js';
import { WORKFLOW_TO_SKILL_DIR } from './profile-sync-drift.js';
import { isToolListed } from './shared-skill-target.js';
import { installSharedSkills, type SharedSkillInstallResult } from './shared/shared-skill-install.js';
import { DISK_VIEW, type FileView } from './file-view.js';
import { rememberProject } from './known-projects.js';
import {
  realFileOps,
  UpdatePlanRecorder,
  type UpdateFileOps,
  type UpdatePlan,
} from './update-plan.js';
import { includesGitHubCopilot, writeCopilotCloudFiles, removeCopilotCloudFiles, isCopilotCloudEnabled, readCopilotCloudOptIn, findUnmanagedCloudFiles } from './github-copilot/cloud-agent.js';
import { syncHostAdapters, type HostAdapterDefinition } from './host-adapters/index.js';

const require = createRequire(import.meta.url);
const { version: OPENSPEC_VERSION } = require('../../package.json');

type ToolFailure = { name: string; error: string };

function throwIfUpdateFailed(failedTools: readonly ToolFailure[]): void {
  if (failedTools.length > 0) {
    throw new Error(`OpenSpec update failed for: ${failedTools.map((tool) => tool.name).join(', ')}`);
  }
}

/**
 * Options for the update command.
 */
export interface UpdateCommandOptions {
  /** Force update even when tools are up to date */
  force?: boolean;
  /**
   * Record what the update would change and write nothing. Set by `plan()`;
   * callers use that instead of passing this directly.
   */
  dryRun?: boolean;
  /** Optional host adapter registry override (primarily for tests). */
  hostAdapters?: readonly HostAdapterDefinition[];
}

/**
 * Scans installed workflow skill directories across configured tools.
 */
export function scanInstalledWorkflows(
  projectPath: string,
  toolIds: string[],
  view: FileView = DISK_VIEW
): string[] {
  const installed = new Set<string>();
  for (const toolId of toolIds) {
    const tool = AI_TOOLS.find((t) => t.value === toolId);
    if (!tool || !toolSupportsSkills(tool)) continue;
    const dirs = [resolveToolSkillsDir(projectPath, tool)];
    const own = resolveSkillLinkDir(projectPath, tool);
    if (own) dirs.push(own);
    for (const dir of dirs) {
      for (const workflow of SKILL_WORKFLOWS) {
        if (view.exists(path.join(dir, WORKFLOW_TO_SKILL_DIR[workflow], 'SKILL.md'))) {
          installed.add(workflow);
        }
      }
    }
  }
  return [...installed];
}

export class UpdateCommand {
  private readonly force: boolean;
  private readonly dryRun: boolean;
  private recorder: UpdatePlanRecorder | null = null;
  /** Whether OpenSpec's skills are installed for this machine. */
  private hasGlobalSkills = false;
  /** The workflows the project update settled on, for the global refresh that follows it. */
  private settledWorkflows: readonly string[] | undefined;
  private removedGlobalSkills: string | undefined;
  private ops: UpdateFileOps = realFileOps;
  private readonly hostAdapters?: readonly HostAdapterDefinition[];

  constructor(options: UpdateCommandOptions = {}) {
    this.force = options.force ?? false;
    this.dryRun = options.dryRun ?? false;
    this.hostAdapters = options.hostAdapters;
  }

  /**
   * Reports what `execute` would add, change or delete, writing nothing.
   *
   * Same code path as the real update: the plan is recorded by the write seam
   * the generation loop already goes through, so it cannot drift from it.
   */
  async plan(projectPath: string): Promise<UpdatePlan> {
    if (!this.dryRun) {
      throw new Error('plan() requires the update command to be constructed with dryRun: true');
    }
    await this.execute(projectPath);
    return this.recorder?.getPlan() ?? { changes: [], notes: [], failures: [] };
  }

  /** Prints progress on a real run, stays quiet while planning. */
  private log(...args: unknown[]): void {
    if (this.dryRun) return;
    console.log(...args);
  }

  /** A spinner on a real run, a no-op while planning. */
  private startSpinner(text: string): {
    succeed(text: string): void;
    fail(text: string): void;
    info(text: string): void;
  } {
    if (this.dryRun) {
      return { succeed: () => {}, fail: () => {}, info: () => {} };
    }
    return ora(text).start();
  }

  /**
   * Refreshes OpenSpec skills and commands for all configured tools,
   * regenerating artifacts according to the effective profile and delivery mode.
   *
   * @param projectPath - Path to the project root containing the openspec directory
   */
  async execute(projectPath: string): Promise<void> {
    const resolvedProjectPath = path.resolve(projectPath);
    const { projectHasOwnSkills, isHomeFolder, readGlobalSkills } = await import('./global-skills.js');
    let globalSkillCount = 0;
    try {
      globalSkillCount = (await readGlobalSkills()).skills.length;
    } catch {
      // No readable global install: update the project as before.
    }
    this.hasGlobalSkills = globalSkillCount > 0;
    if (!this.dryRun) rememberProject(resolvedProjectPath);
    this.settledWorkflows = undefined;
    this.removedGlobalSkills = undefined;

    // With the global skills installed, update works from anywhere; a project is optional.
    // The home folder holds the global skills, so it is never updated as a project of its own.
    const planningDir = resolvePlanningDir();
    const hasProject =
      (await FileSystemUtils.directoryExists(path.join(resolvedProjectPath, planningDir))) &&
      !(this.hasGlobalSkills && isHomeFolder(resolvedProjectPath));
    if (hasProject && !this.dryRun && isInteractive() && !this.force) {
      const { select, confirm } = await import('@inquirer/prompts');
      const { InitCommand } = await import('./init.js');
      const hasProjectSkills = projectHasOwnSkills(resolvedProjectPath);
      if (hasProjectSkills && !keepsProjectSkills(resolvedProjectPath)) {
        const scope = await select({
          message: 'Where should OpenSpec keep this project’s skills?',
          choices: [
            { name: 'Keep in this project   Keep the skills in this repo.', value: 'project' },
            { name: 'Switch to global       Install the skills globally, for every project on this machine.', value: 'global' },
          ],
          default: 'project',
        });
        if (scope === 'project') {
          // A config that can't be written must not stop the update: the choice is asked again next time.
          const saved = await rememberProjectSkills(resolvedProjectPath).catch(() => undefined);
          console.log(
            saved
              ? `Commit ${FileSystemUtils.toPosixPath(path.relative(resolvedProjectPath, saved))} to keep this choice for the team.`
              : `Could not save this choice in ${planningDir}/config.yaml. Add "skillsScope: project" to it by hand to stop being asked.`
          );
        } else {
          const cloud = await isCopilotCloudEnabled(resolvedProjectPath);
          if (!cloud || await confirm({ message: 'Turn off hosted Copilot for this repo to switch to global skills?', default: false })) {
            await new InitCommand({ scope, tools: getConfiguredToolsForProfileSync(resolvedProjectPath).join(','), copilotCloud: cloud ? false : undefined }).execute(resolvedProjectPath);
            return;
          }
        }
      } else if (!hasProjectSkills && !this.hasGlobalSkills && process.env.TSPEC_SKILLS_SCOPE !== 'project' &&
        await confirm({ message: 'Set up OpenSpec skills for your coding tools on this machine?', default: false })) {
        await new InitCommand({ scope: 'global' }).execute(resolvedProjectPath);
        return;
      }
    }
    if (!this.hasGlobalSkills) {
      await this.updateProject(projectPath);
      return;
    }

    // A project that fails to update must not keep the global skills from being refreshed.
    let projectError: unknown;
    if (hasProject) {
      try {
        await this.updateProject(projectPath);
      } catch (error) {
        projectError = error;
      }
    }
    try {
      const refreshed = await this.refreshGlobalSkills(resolvedProjectPath);
      if (this.dryRun) {
        if (refreshed) {
          const recorder = this.recorder ?? (this.recorder = new UpdatePlanRecorder(resolvedProjectPath));
          recorder.addNote(
            'global-skills',
            'Update will also refresh the OpenSpec skills installed for this machine in ~/.agents/skills.'
          );
          if (this.removedGlobalSkills) recorder.addNote('removed-skills', this.removedGlobalSkills);


        }
      }
    } catch (error) {
      // Both failed: the project's error must not be lost behind this one.
      if (projectError instanceof Error && error instanceof Error) {
        throw new Error(`${projectError.message}\n${error.message}`);
      }
      throw error;
    }
    if (projectError) throw projectError;
  }

  /**
   * Bring the skills kept for this machine to this CLI's version and the
   * current profile. Returns whether anything changed, or in a dry run whether
   * anything would.
   */
  private async refreshGlobalSkills(planRoot: string): Promise<boolean> {
    const { describeRemovedSkills, describeSkillsError, installGlobalSkills } =
      await import('./global-skills.js');
    // The profile the project part of this run settled on, which a dry run
    // has not saved; outside a project, the saved one.
    const globalConfig = getGlobalConfig();
    const workflows =
      this.settledWorkflows ??
      withRouter(getProfileWorkflows(globalConfig.profile ?? 'core', globalConfig.workflows)).filter((workflow) =>
        (SKILL_WORKFLOWS as readonly string[]).includes(workflow)
      );
    let changed = false;
    try {
      const result = await installGlobalSkills({
        workflows,
        version: OPENSPEC_VERSION,
        force: this.force,
        dryRun: this.dryRun,
      });
      changed = !result.unchanged;
      const count = result.skills.length;
      this.log(
        result.unchanged
          ? chalk.green(`✓ The ${count} skills for this machine are up to date (v${OPENSPEC_VERSION})`)
          : count > 0
            ? chalk.green(`✓ Updated the ${count} skills for this machine in ~/.agents/skills (v${OPENSPEC_VERSION})`)
            : chalk.yellow('Removed the skills for this machine: your profile has no workflows.')
      );
      // A profile with no workflows has its own line above.
      const removed =
        !result.unchanged && (this.dryRun || result.skills.length > 0)
          ? describeRemovedSkills(result.removedSkills, !this.dryRun)
          : undefined;
      if (removed && this.dryRun) this.removedGlobalSkills = removed;
      else if (removed) this.log(chalk.yellow(removed));
    } catch (error) {
      const message = `Could not update the skills for this machine: ${describeSkillsError(error)}`;
      // A plan reports what would fail; it does not fail itself.
      if (!this.dryRun) throw new Error(message);
      // Outside a project nothing has made the plan yet.
      (this.recorder ??= new UpdatePlanRecorder(planRoot)).addFailure('global-skills', message);
    }
    return changed;
  }

  private async updateProject(projectPath: string): Promise<void> {
    const resolvedProjectPath = path.resolve(projectPath);
    const openspecPath = path.join(resolvedProjectPath, resolvePlanningDir());
    if (this.dryRun) {
      this.recorder = new UpdatePlanRecorder(resolvedProjectPath);
      this.ops = this.recorder;
    }

    // 1. Check openspec directory exists
    if (!await FileSystemUtils.directoryExists(openspecPath)) {
      throw new Error(`No torcho-spec directory found at ${openspecPath}. Run 'tspec init' first.`);
    }

    // 2. Read global config for profile/delivery.
    const globalConfig = getGlobalConfig();
    const profile = globalConfig.profile ?? 'core';
    const delivery: Delivery = globalConfig.delivery ?? 'both';
    const profileWorkflows = withRouter(getProfileWorkflows(profile, globalConfig.workflows));
    const desiredWorkflows = profileWorkflows.filter((workflow): workflow is (typeof SKILL_WORKFLOWS)[number] =>
      (SKILL_WORKFLOWS as readonly string[]).includes(workflow)
    );
    this.settledWorkflows = desiredWorkflows;

    // 5. Find configured tools
    const configuredTools = getConfiguredToolsForProfileSync(resolvedProjectPath, this.view);


    if (configuredTools.length === 0) {
      await this.syncCopilotCloudFiles(resolvedProjectPath, configuredTools);
      await this.syncConfiguredHostAdapters(resolvedProjectPath, configuredTools);
      if (this.hasGlobalSkills) return;
      this.log(chalk.yellow('No configured tools found.'));
      this.log(chalk.dim('Run "openspec init" to set up tools.'));
      return;
    }

    // 6. Check version status for all configured tools, against the workflow set
    //    the generation loop below writes.
    const toolStatuses = configuredTools.map((toolId) =>
      getToolVersionStatus(resolvedProjectPath, toolId, OPENSPEC_VERSION, {
        workflows: desiredWorkflows,
        view: this.view,
      })
    );
    const statusByTool = new Map(toolStatuses.map((status) => [status.toolId, status] as const));

    // 7. Smart update detection
    const toolsNeedingVersionUpdate = toolStatuses
      .filter((s) => s.needsUpdate)
      .map((s) => s.toolId);
    const toolsNeedingConfigSync = getToolsNeedingProfileSync(
      resolvedProjectPath,
      desiredWorkflows,
      delivery,
      configuredTools,
      this.view
    );
    const toolsWithDriftedSkills = this.findToolsWithDriftedSkills(resolvedProjectPath, configuredTools, desiredWorkflows);
    const toolsToUpdateSet = new Set<string>([
      ...toolsNeedingVersionUpdate,
      ...toolsNeedingConfigSync,
      ...toolsWithDriftedSkills,
    ]);
    const toolsUpToDate = toolStatuses.filter((s) => !toolsToUpdateSet.has(s.toolId));

    if (!this.force && toolsToUpdateSet.size === 0) {
      // All tools are up to date
      this.displayUpToDateMessage(toolStatuses);
      await this.syncCopilotCloudFiles(resolvedProjectPath, configuredTools);
      await this.syncConfiguredHostAdapters(resolvedProjectPath, configuredTools);

      // Still check for new tool directories and extra workflows
      this.detectNewTools(resolvedProjectPath, configuredTools);
      this.displayProfileNotes(resolvedProjectPath, configuredTools, desiredWorkflows, profile);
      this.displaySetupNotes(configuredTools);
      return;
    }

    // 8. Display update plan
    if (this.force) {
      this.log(`Force updating ${configuredTools.length} tool(s): ${configuredTools.join(', ')}`);
    } else if (toolsToUpdateSet.size === 0) {
      this.log('No additional refresh needed.');
    } else {
      this.displayUpdatePlan(
        [...toolsToUpdateSet],
        statusByTool,
        toolsUpToDate,
        new Set(toolsWithDriftedSkills)
      );
    }
    this.log();

    // 9. (Skills only: there is no command delivery to decide.)
    // 10. Update tools (all if force, otherwise only those needing update)
    const toolsToUpdate = this.force ? configuredTools : [...toolsToUpdateSet];
    const updatedTools: string[] = [];
    const updatedToolIds: string[] = [];
    const failedTools: ToolFailure[] = [];
    let removedSkillCount = 0;
    let removedDeselectedSkillCount = 0;

    // Every tool's project skills are one shared copy in `.agents/skills/`.
    const sharedInstall = await this.installSharedSkillsForRun(
      resolvedProjectPath,
      configuredTools,
      toolsToUpdate,
      () => desiredWorkflows
    );
    if (sharedInstall.writtenSkillCount === 0) {
      removedSkillCount += sharedInstall.removedSkillCount;
    } else {
      removedDeselectedSkillCount += sharedInstall.removedSkillCount;
    }

    for (const toolId of toolsToUpdate) {
      const tool = AI_TOOLS.find((t) => t.value === toolId);
      if (!tool || !toolSupportsSkills(tool)) continue;

      const spinner = this.startSpinner(`Updating ${tool.name}...`);

      try {
        const ownFolderError = sharedInstall.toolFailures.get(tool.value);
        if (ownFolderError) throw ownFolderError;

        spinner.succeed(`Updated ${tool.name}`);
        updatedTools.push(tool.name);
        updatedToolIds.push(tool.value);
      } catch (error) {
        spinner.fail(`Failed to update ${tool.name}`);
        const message = error instanceof Error ? error.message : String(error);
        failedTools.push({ name: tool.name, error: message });
        // A dry run reports the failure in the plan rather than throwing it:
        // one broken tool must not cost the caller the other tools' changes.
        this.recorder?.addFailure(tool.value, message);
      }
    }

    // 11. Summary
    this.log();
    if (updatedTools.length > 0) {
      this.log(chalk.green(`✓ Updated: ${updatedTools.join(', ')} (v${OPENSPEC_VERSION})`));
    }
    if (failedTools.length > 0) {
      this.log(chalk.red(`✗ Failed: ${failedTools.map(f => `${f.name} (${f.error})`).join(', ')}`));
    }
    if (removedSkillCount > 0) {
      this.log(chalk.dim(`Removed: ${removedSkillCount} skill directories`));
    }

    if (removedDeselectedSkillCount > 0) {
      this.log(chalk.dim(`Removed: ${removedDeselectedSkillCount} skill directories (deselected workflows)`));
    }

    await this.syncCopilotCloudFiles(resolvedProjectPath, configuredTools);
    await this.syncConfiguredHostAdapters(resolvedProjectPath, configuredTools);

    // 13. Detect new tool directories not currently configured
    this.detectNewTools(resolvedProjectPath, configuredTools);

    // 14. Display the profile notes
    this.displayProfileNotes(resolvedProjectPath, configuredTools, desiredWorkflows, profile);
    this.displaySetupNotes(configuredTools);

    // 15. List affected tools
    if (updatedTools.length > 0) {
      const toolDisplayNames = updatedTools;
      this.log(chalk.dim(`Tools: ${toolDisplayNames.join(', ')}`));
    }

    this.log();
    const affectedToolIds = [...new Set(updatedToolIds)];
    const restartHint = formatIdeRestart(affectedToolIds, delivery);
    if (restartHint) {
      this.log(chalk.dim(restartHint));
    }
    if (!this.dryRun) throwIfUpdateFailed(failedTools);
  }

  /**
   * Writes the shared copy in `.agents/skills/`, the links, and moves old
   * per-tool copies, once per run, when any tool that shares that folder is
   * being refreshed. If the shared copy itself can't be written, every tool
   * sharing it fails with that error, so nothing old of theirs is cleaned up
   * in this run.
   */
  private async installSharedSkillsForRun(
    projectPath: string,
    setUpToolIds: readonly string[],
    toolsToRefresh: readonly string[],
    workflowsFor: (toolId: string) => readonly string[]
  ): Promise<SharedSkillInstallResult> {
    const toolOptions = (ids: readonly string[]) =>
      ids
        .map((toolId) => AI_TOOLS.find((tool) => tool.value === toolId))
        .filter((tool): tool is NonNullable<typeof tool> => tool !== undefined);
    const empty: SharedSkillInstallResult = {
      writtenSkillCount: 0,
      removedSkillCount: 0,
      toolFailures: new Map(),
    };
    if (!toolOptions(toolsToRefresh).some(usesSharedSkills)) return empty;
    try {
      const result = await installSharedSkills({
        projectPath,
        tools: toolOptions(setUpToolIds),
        version: OPENSPEC_VERSION,
        workflowsFor,
        ops: this.ops,
        view: this.view,
        writesToDisk: !this.dryRun,
      });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Each tool sharing the folder fails with this; the plan lists those
      // failures, so there is no separate one to add.
      this.log(chalk.red(`✗ Could not write the shared skills in .agents/skills: ${message}`));
      const failure = new Error(`the shared skills in .agents/skills could not be written: ${message}`);
      return {
        ...empty,
        toolFailures: new Map(
          toolOptions(setUpToolIds).filter(usesSharedSkills).map((tool) => [tool.value, failure])
        ),
      };
    }
  }

  private get view(): FileView {
    return this.recorder?.view ?? DISK_VIEW;
  }

  /** The update's write seam, in the shape cloud-agent writers take. */
  private fileOps(tool: string) {
    return {
      writeFile: (filePath: string, content: string) => this.ops.writeFile(filePath, content, tool),
      removeFile: (filePath: string) => this.ops.removeFile(filePath, tool),
      removeEmptyDirectory: (dirPath: string) => this.ops.removeEmptyDirectory(dirPath),
    };
  }

  private async syncConfiguredHostAdapters(
    projectPath: string,
    configuredTools: readonly string[]
  ): Promise<void> {
    await syncHostAdapters({
      projectPath,
      selectedTools: configuredTools,
      ops: this.ops,
      view: this.view,
      dryRun: this.dryRun,
      adapters: this.hostAdapters,
    });
  }

  private async syncCopilotCloudFiles(projectPath: string, configuredTools: string[]): Promise<void> {
    const ops = this.fileOps('github-copilot');
    try {
      if (includesGitHubCopilot(configuredTools)) {
        // Cloud files are opt-in (see cloud-agent.ts). `update` never prompts,
        // so it only refreshes files the user has already opted into (via
        // `openspec init` or a `githubCopilot.cloudAgent: true` config), or that
        // a pre-opt-in project already has. Opting in is a deliberate init/config
        // step, never a silent side effect of running update.
        if (await isCopilotCloudEnabled(projectPath)) {
          await writeCopilotCloudFiles(projectPath, ops);
          const collisions = await findUnmanagedCloudFiles(projectPath);
          if (collisions.length > 0) {
            this.log(
              chalk.dim(
                `Left your existing ${collisions.join(' and ')} untouched — add the OpenSpec ` +
                  `install step by hand so the Copilot cloud agent can run openspec.`
              )
            );
          }
          return;
        }

        // Explicit opt-out (githubCopilot.cloudAgent: false) means "not here":
        // remove any managed files a prior opt-in left behind (customized files
        // are preserved). If the user simply never decided, stay quiet unless
        // we're at an interactive terminal, where a one-line hint aids discovery.
        if (readCopilotCloudOptIn(projectPath) === false) {
          const removed = await removeCopilotCloudFiles(projectPath, ops);
          if (removed > 0) {
            this.log(
              chalk.dim(`Removed: ${removed} Copilot cloud agent file(s) (opted out of cloud files)`)
            );
          }
        } else if (isInteractive()) {
          this.log(
            chalk.dim(
              "GitHub Copilot cloud coding-agent files are available (opt-in). Enable with 'openspec init --copilot-cloud'."
            )
          );
        }
        return;
      }

      const removed = await removeCopilotCloudFiles(projectPath, ops);
      if (removed > 0) {
        this.log(chalk.dim(`Removed: ${removed} Copilot cloud agent file(s) (github-copilot not configured)`));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Warning: failed to sync Copilot cloud agent files: ${message}`);
    }
  }

  /**
   * Tools whose skill files (SKILL.md and any references) no longer match
   * what this CLI generates.
   *
   * Skill freshness was decided solely by the `generatedBy:` line, so a body
   * edited after generation — a "helpful" PR touching `.claude/skills/**`, a
   * dotfile sync, another agent — left `update` reporting the install healthy.
   * A missing SKILL.md is left to the profile-sync check, which already knows
   * what a partial install means. A missing reference is drift: the skill is
   * there but points at a file that isn't.
   */
  private findToolsWithDriftedSkills(
    projectPath: string,
    toolIds: string[],
    workflows: readonly (typeof SKILL_WORKFLOWS)[number][]
  ): string[] {
    return toolIds.filter((toolId) => {
      const tool = AI_TOOLS.find((t) => t.value === toolId);
      if (!tool || !toolSupportsSkills(tool)) return false;
      if (!getToolSkillStatus(projectPath, tool.value, this.view).configured) return false;
      // The shared copy is a tool's own only once it is listed; until then its
      // skills are in its own folder and the update moves them (config sync).
      if (usesSharedSkills(tool) && !isToolListed(projectPath, tool.value, this.view)) return false;

      const dirs = [resolveToolSkillsDir(projectPath, tool)];
      const own = resolveSkillLinkDir(projectPath, tool);
      if (own) dirs.push(own);
      const skills = expectedSkillFiles(OPENSPEC_VERSION, workflows);
      return dirs.some(dir => [...skills].some(([name, files]) => {
        if (!this.view.exists(path.join(dir, name, 'SKILL.md'))) return false;
        return [...files].some(([file, generated]) => {
          try {
            const expected = dir === own && file === 'SKILL.md' ? projectSkillText(toolId, generated) : generated;
            return normalizeGeneratedFile(this.view.read(path.join(dir, name, file))) !== expected;
          } catch {
            return true;
          }
        });
      }));
    });
  }

  /**
   * Display message when all tools are up to date.
   */
  private displayUpToDateMessage(toolStatuses: ToolVersionStatus[]): void {
    const toolNames = toolStatuses.map((s) => s.toolId);
    this.log(chalk.green(`✓ All ${toolStatuses.length} tool(s) up to date (v${OPENSPEC_VERSION})`));
    this.log(chalk.dim(`  Tools: ${toolNames.join(', ')}`));
    this.log();
    this.log(chalk.dim('Use --force to refresh files anyway.'));
  }

  /**
   * Display the update plan showing which tools need updating.
   */
  private displayUpdatePlan(
    toolsToUpdate: string[],
    statusByTool: Map<string, ToolVersionStatus>,
    upToDate: ToolVersionStatus[],
    driftedSkills: ReadonlySet<string> = new Set()
  ): void {
    const updates = toolsToUpdate.map((toolId) => {
      const status = statusByTool.get(toolId);
      // A skill with no version to read, whose text differs, is reported as that.
      if (status?.needsUpdate && !(status.generatedByVersion === null && driftedSkills.has(toolId))) {
        const fromVersion = status.generatedByVersion ?? 'unknown';
        return `${status.toolId} (${fromVersion} → ${OPENSPEC_VERSION})`;
      }
      // Say why: a user who edited a SKILL.md on purpose is owed the reason
      // their edit is about to be overwritten.
      if (driftedSkills.has(toolId)) {
        return `${toolId} (skill files differ from the generated content)`;
      }
      return `${toolId} (config sync)`;
    });

    this.log(`Updating ${toolsToUpdate.length} tool(s): ${updates.join(', ')}`);

    if (upToDate.length > 0) {
      const upToDateNames = upToDate.map((s) => s.toolId);
      this.log(chalk.dim(`Already up to date: ${upToDateNames.join(', ')}`));
    }
  }

  /**
   * Shows manual setup notes for configured tools that need extra
   * configuration before they pick up generated files.
   */
  private displaySetupNotes(toolIds: string[]): void {
    for (const toolId of toolIds) {
      const tool = AI_TOOLS.find((t) => t.value === toolId);
      if (tool?.setupNote) {
        this.log(chalk.yellow(`Setup required for ${tool.name}: ${tool.setupNote}`));
      }
    }
  }

  /**
   * Detects new tool directories that aren't currently configured and displays a hint.
   */
  private detectNewTools(projectPath: string, configuredTools: string[]): void {
    // A project that uses the global skills has no tools of its own to add.
    if (this.hasGlobalSkills && configuredTools.length === 0) return;
    const availableTools = getAvailableTools(projectPath);
    const configuredSet = new Set(configuredTools);

    const newTools = availableTools.filter((t) => !configuredSet.has(t.value));

    if (newTools.length > 0) {
      const newToolNames = newTools.map((tool) => tool.name);
      const isSingleTool = newToolNames.length === 1;
      const toolNoun = isSingleTool ? 'tool' : 'tools';
      const pronoun = isSingleTool ? 'it' : 'them';
      this.log();
      this.log(
        chalk.yellow(
          `Detected new ${toolNoun}: ${newToolNames.join(', ')}. Run 'openspec init' to add ${pronoun}.`
        )
      );
    }
  }

  /**
   * Prints the profile notes, in order, with one pointer at
   * `openspec config profile` rather than three.
   *
   * Every note is evaluated: reading them as one short-circuited `||` chain
   * would swallow whichever ran second.
   */
  private displayProfileNotes(
    projectPath: string,
    configuredTools: string[],
    desiredWorkflows: readonly string[] | undefined,
    profile: Profile
  ): void {
    const printedExtraNote = this.displayExtraWorkflowsNote(
      projectPath,
      configuredTools,
      desiredWorkflows ?? []
    );
    const printedMissingCoreNote = this.displayMissingCoreWorkflowsNote(profile, desiredWorkflows);
    this.displayOptionalWorkflowsNote(
      configuredTools,
      desiredWorkflows,
      printedExtraNote || printedMissingCoreNote
    );
  }

  /**
   * Displays a note about extra workflows installed that aren't in the current profile.
   */
  private displayExtraWorkflowsNote(
    projectPath: string,
    configuredTools: string[],
    profileWorkflows: readonly string[]
  ): boolean {
    const installedWorkflows = scanInstalledWorkflows(projectPath, configuredTools);
    const profileSet = new Set(profileWorkflows);
    const extraWorkflows = installedWorkflows.filter((w) => !profileSet.has(w));

    if (extraWorkflows.length > 0) {
      this.log(chalk.dim(`Note: ${extraWorkflows.length} extra ${extraWorkflows.length === 1 ? 'workflow' : 'workflows'} not in profile (use \`openspec config profile\` to manage)`));
      return true;
    }
    return false;
  }

  /**
   * Point out core workflows a custom profile is missing, so releases that
   * grow CORE_WORKFLOWS stay discoverable. Keep custom profiles user-owned;
   * do not mutate them.
   */
  private displayMissingCoreWorkflowsNote(profile: Profile, workflows?: readonly string[]): boolean {
    if (profile !== 'custom' || !workflows) {
      return false;
    }

    const workflowSet = new Set(workflows);
    const missing = CORE_WORKFLOWS.filter((workflow) => !workflowSet.has(workflow));

    if (missing.length === 0) {
      return false;
    }

    const label = missing.length === 1 ? 'workflow' : 'workflows';
    const pronoun = missing.length === 1 ? 'it' : 'them';
    this.log(chalk.dim(`Note: Your custom profile is missing ${missing.length} core ${label}: ${missing.join(', ')}`));
    this.log(chalk.dim(`Run \`openspec config profile\` to add ${pronoun}, or \`openspec config profile core\` to use the core set.`));
    return true;
  }

  /**
   * Fallback pointer to the workflows the profile leaves out.
   *
   * `update` already points at `openspec config profile` when files drift from
   * the profile, and when a custom profile is missing core workflows. Neither
   * fires for the default `core` profile, so the user `update` is most likely
   * to be helping — the one who ran it because a command they read about never
   * appeared — learns nothing (#1076). This covers that gap.
   *
   * Silent when another note already pointed at the same command, and when no
   * tool is configured: adding workflows would write nothing there.
   */
  private displayOptionalWorkflowsNote(
    configuredTools: string[],
    workflows: readonly string[] | undefined,
    alreadyPointedAtProfileConfig: boolean
  ): void {
    if (alreadyPointedAtProfileConfig || !workflows) {
      return;
    }

    if (configuredTools.length === 0) {
      return;
    }

    const note = formatOptionalWorkflowsNote(workflows);
    if (!note) {
      return;
    }
    for (const line of note) {
      this.log(chalk.dim(line));
    }
  }

}
