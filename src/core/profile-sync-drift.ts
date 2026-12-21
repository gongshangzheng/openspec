import path from 'path';
import * as fs from 'fs';
import { AI_TOOLS, TSPEC_SKILL_NAME } from './config.js';
import type { Delivery } from './global-config.js';
import { SKILL_WORKFLOWS, withRouter } from './profiles.js';
import { getConfiguredTools } from './shared/index.js';
import { isToolListed } from './shared-skill-target.js';
import { ownSkillFolderNeedsWork } from './shared/shared-skill-install.js';
import { DISK_VIEW, type FileView } from './file-view.js';
import {
  resolveToolSkillsDir,
  toolSupportsSkills,
  usesSharedSkills,
} from './shared/skill-paths.js';

type WorkflowId = (typeof SKILL_WORKFLOWS)[number];

/**
 * Maps workflow IDs to their skill directory names.
 */
export const WORKFLOW_TO_SKILL_DIR: Record<WorkflowId, string> = {
  'explore': 'openspec-explore',
  'new': 'openspec-new-change',
  'continue': 'openspec-continue-change',
  'apply': 'openspec-apply-change',
  'update': 'openspec-update-change',
  'ff': 'openspec-ff-change',
  'sync': 'openspec-sync-specs',
  'archive': 'openspec-archive-change',
  'bulk-archive': 'openspec-bulk-archive-change',
  'verify': 'openspec-verify-change',
  'onboard': 'openspec-onboard',
  'propose': 'openspec-propose',
  'router': TSPEC_SKILL_NAME,
};

/** The skills a set of workflows should have installed, which always includes the router. */
function toKnownWorkflows(workflows: readonly string[]): WorkflowId[] {
  return withRouter(workflows).filter(
    (workflow): workflow is WorkflowId =>
      (SKILL_WORKFLOWS as readonly string[]).includes(workflow)
  );
}

/**
 * Returns tools that are configured via either skills or commands.
 */
export function getConfiguredToolsForProfileSync(
  projectPath: string,
  view: FileView = DISK_VIEW
): string[] {
  return getConfiguredTools(projectPath, view);
}

/**
 * Detects if a single tool has profile/delivery drift against the desired state.
 *
 * This function covers:
 * - required artifacts missing for selected workflows
 * - artifacts that should not exist for the selected delivery mode
 * - artifacts for workflows that were deselected from the current profile
 */
export function hasToolProfileOrDeliveryDrift(
  projectPath: string,
  toolId: string,
  desiredWorkflows: readonly string[],
  _delivery: Delivery,
  view: FileView = DISK_VIEW
): boolean {
  const tool = AI_TOOLS.find((t) => t.value === toolId);
  if (!tool || !toolSupportsSkills(tool)) return false;

  const knownDesiredWorkflows = toKnownWorkflows(desiredWorkflows);
  const desiredWorkflowSet = new Set<WorkflowId>(knownDesiredWorkflows);
  const skillsDir = resolveToolSkillsDir(projectPath, tool);

  const shared = usesSharedSkills(tool);
  const listed = shared && isToolListed(projectPath, toolId, view);
  if (shared) {
    // The shared copy is common to every set-up tool, so only this tool's own
    // part is checked here: being listed, and its own skills folder.
    if (!listed) return true;
    const linked = new Set<string>(
      knownDesiredWorkflows.map((workflow) => WORKFLOW_TO_SKILL_DIR[workflow])
    );
    if (ownSkillFolderNeedsWork(projectPath, tool, linked, view)) return true;
  }

  for (const workflow of knownDesiredWorkflows) {
    const dirName = WORKFLOW_TO_SKILL_DIR[workflow];
    const skillFile = path.join(skillsDir, dirName, 'SKILL.md');
    if (!view.exists(skillFile)) {
      return true;
    }
  }

  // Deselecting workflows in a profile should trigger sync.
  for (const workflow of SKILL_WORKFLOWS) {
    if (desiredWorkflowSet.has(workflow)) continue;
    const dirName = WORKFLOW_TO_SKILL_DIR[workflow];
    const skillDir = path.join(skillsDir, dirName);
    if (!view.exists(path.join(skillDir, 'SKILL.md'))) continue;
    return true;
  }

  return false;
}

/**
 * Returns configured tools that currently need a profile/delivery sync.
 */
export function getToolsNeedingProfileSync(
  projectPath: string,
  desiredWorkflows: readonly string[],
  delivery: Delivery,
  configuredTools?: readonly string[],
  view: FileView = DISK_VIEW
): string[] {
  const tools = configuredTools
    ? [...new Set(configuredTools)]
    : getConfiguredToolsForProfileSync(projectPath, view);
  return tools.filter((toolId) =>
    hasToolProfileOrDeliveryDrift(projectPath, toolId, desiredWorkflows, delivery, view)
  );
}

function getInstalledWorkflowsForTool(projectPath: string, toolId: string): WorkflowId[] {
  const tool = AI_TOOLS.find((t) => t.value === toolId);
  if (!tool || !toolSupportsSkills(tool)) return [];

  const installed = new Set<WorkflowId>();
  const skillsDir = resolveToolSkillsDir(projectPath, tool);
  for (const workflow of SKILL_WORKFLOWS) {
    const dirName = WORKFLOW_TO_SKILL_DIR[workflow];
    const skillFile = path.join(skillsDir, dirName, 'SKILL.md');
    if (fs.existsSync(skillFile)) {
      installed.add(workflow);
    }
  }

  return [...installed];
}

/**
 * Detects whether the current project has any profile/delivery drift.
 */
export function hasProjectConfigDrift(
  projectPath: string,
  desiredWorkflows: readonly string[],
  delivery: Delivery
): boolean {
  const configuredTools = getConfiguredToolsForProfileSync(projectPath);
  if (getToolsNeedingProfileSync(projectPath, desiredWorkflows, delivery, configuredTools).length > 0) {
    return true;
  }

  const desiredSet = new Set(toKnownWorkflows(desiredWorkflows));

  for (const toolId of configuredTools) {
    const installed = getInstalledWorkflowsForTool(projectPath, toolId);
    if (installed.some((workflow) => !desiredSet.has(workflow))) {
      return true;
    }
  }

  return false;
}
