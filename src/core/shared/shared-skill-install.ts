import path from 'node:path';
import { realpathSync } from 'node:fs';
import { getSupportedAgents } from 'skills';
import { installerAgent, OPENSPEC_SKILL_NAMES, type AIToolOption } from '../config.js';
import { FileSystemUtils } from '../../utils/file-system.js';
import { normalizeGeneratedFile } from './generated-fingerprint.js';
import type { FileView } from '../file-view.js';
import type { UpdateFileOps } from '../update-plan.js';
import { formatSkillToolList, skillToolListPath } from '../shared-skill-target.js';
import { expectedSkillFiles, installReleaseSkills, projectSkillText, removeManagedSkills } from '../skill-installer.js';
import { resolveSharedSkillsDir, resolveSkillLinkDir, usesSharedSkills } from './skill-paths.js';

interface SharedSkillInstallInput {
  projectPath: string;
  tools: readonly AIToolOption[];
  version: string;
  workflowsFor: (toolId: string) => readonly string[];
  ops: UpdateFileOps;
  view: FileView;
  writesToDisk: boolean;
}

export interface SharedSkillInstallResult {
  writtenSkillCount: number;
  removedSkillCount: number;
  toolFailures: Map<string, Error>;
}

function readSkill(dir: string, name: string, view: FileView, forTool?: string) {
  try {
    const text = normalizeGeneratedFile(view.read(path.join(dir, name, 'SKILL.md')));
    return forTool ? projectSkillText(forTool, text) : text;
  } catch {
    return undefined;
  }
}

/** Whether any of a skill's reference files is missing or edited. */
function referencesDiffer(dir: string, name: string, files: ReadonlyMap<string, string>, view: FileView) {
  return [...files].some(([file, text]) => {
    if (file === 'SKILL.md') return false;
    try {
      return normalizeGeneratedFile(view.read(path.join(dir, name, file))) !== text;
    } catch {
      return true;
    }
  });
}

function present(dir: string, view: FileView) {
  return view.exists(dir) || view.linkTarget?.(dir) !== undefined;
}

export function ownSkillFolderNeedsWork(project: string, tool: AIToolOption, wanted: ReadonlySet<string>, view: FileView) {
  const shared = resolveSharedSkillsDir(project);
  const target = resolveSkillLinkDir(project, tool);
  return OPENSPEC_SKILL_NAMES.some(name => {
    if (!target || !wanted.has(name)) return false;
    const content = readSkill(target, name, view);
    return content === undefined || content !== readSkill(shared, name, view, tool.value);
  });
}

export async function installSharedSkills(input: SharedSkillInstallInput): Promise<SharedSkillInstallResult> {
  const { projectPath, ops, view } = input;
  const tools = input.tools.filter(usesSharedSkills);
  const result: SharedSkillInstallResult = { writtenSkillCount: 0, removedSkillCount: 0, toolFailures: new Map() };
  if (!tools.length) return result;
  const shared = resolveSharedSkillsDir(projectPath);
  FileSystemUtils.assertPathWithin(projectPath, shared);
  const workflows = [...new Set(tools.flatMap(tool => [...input.workflowsFor(tool.value)]))];
  const files = expectedSkillFiles(input.version, workflows);
  const contents = new Map([...files].map(([name, skill]) => [name, skill.get('SKILL.md')!]));
  const agents = new Set(['universal']);
  const targets = new Map<string, string>([[shared, 'openspec']]);
  const sharedPath = FileSystemUtils.canonicalizeExistingPath(shared);
  const sharesFolder = (dir: string) => path.relative(sharedPath, FileSystemUtils.canonicalizeExistingPath(dir)) === '';
  for (const tool of tools) {
    const target = resolveSkillLinkDir(projectPath, tool);
    try {
      if (target) FileSystemUtils.assertPathWithin(projectPath, target);
      if (!target || !sharesFolder(target)) {
        if (target) targets.set(target, tool.value);
        agents.add(installerAgent(tool.value).id);
      }
    } catch (error) {
      result.toolFailures.set(tool.value, error as Error);
    }
  }
  const install = new Set<string>();
  const remove = new Set<string>();
  for (const [dir, tool] of targets) {
    for (const name of OPENSPEC_SKILL_NAMES) {
      const spot = path.join(dir, name);
      const source = contents.get(name);
      if (source !== undefined) {
        if (readSkill(dir, name, view) !== projectSkillText(tool, source) || referencesDiffer(dir, name, files.get(name)!, view)) {
          install.add(name);
        }
      } else if (present(spot, view)) {
        remove.add(name);
        if (!input.writesToDisk) await ops.removeDirectory(spot, tool);
      }
    }
  }
  if (!input.writesToDisk) {
    // The package reinstalls a skill into every destination, replacing each
    // folder whole: one that needed nothing itself is replaced too, with any
    // file kept beside the skill.
    for (const name of install) {
      for (const [dir, tool] of targets) {
        const spot = path.join(dir, name);
        if (dir === shared || tool === 'eve' || process.platform === 'win32') {
          if (present(spot, view)) await ops.removeDirectory(spot, tool);
          for (const [file, text] of files.get(name)!) {
            await ops.writeFile(path.join(spot, file), file === 'SKILL.md' ? projectSkillText(tool, text) : text, tool);
          }
        }
        else await ops.linkSkill(spot, path.join(shared, name), tool);
      }
    }
  }
  if (input.writesToDisk) {
    const options = { scope: 'project', cwd: realpathSync(projectPath), agents: [...agents] } as const;
    const failures = await installReleaseSkills(options, [...install], input.version);
    for (const tool of tools) {
      const failure = failures.get(installerAgent(tool.value).id) ?? failures.get('universal');
      if (failure) result.toolFailures.set(tool.value, failure);
    }
    if (failures.size) return result;
    // All universal agents share the canonical folder. Letting one keep it
    // would leave excluded workflows visible after removal.
    const removeAgents = new Set([...agents, ...getSupportedAgents().filter(agent => agent.universal).map(agent => agent.id)]);
    await removeManagedSkills({ ...options, agents: [...removeAgents] }, [...remove]);
    // The package cannot discover a built-in with missing or invalid
    // frontmatter, or remove an untracked copy under a non-hidden tool root.
    for (const dir of targets.keys()) {
      for (const name of remove) {
        const spot = path.join(dir, name);
        if (present(spot, view)) await ops.removeDirectory(spot, 'openspec');
      }
    }
  }
  const marker = skillToolListPath(projectPath);
  if (contents.size) {
    const own = new Set(tools.filter(tool => resolveSkillLinkDir(projectPath, tool)).map(tool => tool.value));
    const list = formatSkillToolList(tools.map(tool => tool.value), own);
    if (!view.exists(marker) || view.read(marker) !== list) await ops.writeFile(marker, list, 'openspec');
  } else if (view.exists(marker)) {
    await ops.removeFile(marker, 'openspec');
  }
  if (input.writesToDisk) {
    const roots = new Set(targets.keys());
    for (const root of roots) {
      let current = path.resolve(root);
      while (current !== path.resolve(projectPath) && current.startsWith(path.resolve(projectPath) + path.sep)) {
        try {
          await ops.removeEmptyDirectory(current);
        } catch {
          break;
        }
        current = path.dirname(current);
      }
    }
  }
  result.writtenSkillCount = contents.size;
  result.removedSkillCount = remove.size;
  return result;
}
