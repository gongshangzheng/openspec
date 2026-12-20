import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystemUtils } from '../utils/file-system.js';
import { getDefaultSchema } from './global-config.js';
import {
  formatLegacyOpenSpecError,
  hasLegacyOpenSpecDir,
  resolvePlanningDir,
  resolvePlanningRootPath,
  type PlanningDirOverrideOptions,
} from './project-dir.js';

export type PlanningHomeKind = 'repo';

export interface PlanningHome {
  kind: PlanningHomeKind;
  root: string;
  changesDir: string;
  defaultSchema: string;
}

export interface ResolvePlanningHomeOptions extends PlanningDirOverrideOptions {
  startPath?: string;
  allowImplicitRepoRoot?: boolean;
}

function pathExistsAsDirectory(candidatePath: string): boolean {
  try {
    return fs.statSync(candidatePath).isDirectory();
  } catch {
    return false;
  }
}

function getSearchStartDirectory(startPath: string): string {
  const resolved = path.resolve(startPath);

  try {
    const stats = fs.statSync(resolved);
    const searchStart = stats.isDirectory() ? resolved : path.dirname(resolved);
    return FileSystemUtils.canonicalizeExistingPath(searchStart);
  } catch {
    return resolved;
  }
}

function findNearestAncestor(startPath: string, predicate: (dirPath: string) => boolean): string | null {
  let currentDir = getSearchStartDirectory(startPath);

  while (true) {
    if (predicate(currentDir)) {
      return FileSystemUtils.canonicalizeExistingPath(currentDir);
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return null;
    }

    currentDir = parentDir;
  }
}

export function findRepoPlanningRootSync(
  startPath = process.cwd(),
  options: PlanningDirOverrideOptions = {}
): string | null {
  const planningDir = resolvePlanningDir(options);
  return findNearestAncestor(startPath, (dirPath) =>
    pathExistsAsDirectory(resolvePlanningRootPath(dirPath, { overrideDir: planningDir }))
  );
}

export function findLegacyOpenSpecRootSync(
  startPath = process.cwd(),
  planningDir: string = resolvePlanningDir()
): string | null {
  return findNearestAncestor(startPath, (dirPath) =>
    hasLegacyOpenSpecDir(dirPath, planningDir)
  );
}

function repoPlanningHome(
  repoRoot: string,
  options: PlanningDirOverrideOptions = {}
): PlanningHome {
  return {
    kind: 'repo',
    root: repoRoot,
    changesDir: path.join(resolvePlanningRootPath(repoRoot, options), 'changes'),
    defaultSchema: getDefaultSchema(),
  };
}

export function resolveCurrentPlanningHomeSync(
  options: ResolvePlanningHomeOptions = {}
): PlanningHome {
  const planningDir = resolvePlanningDir(
    options.overrideDir !== undefined ? { overrideDir: options.overrideDir } : {}
  );
  const startPath = options.startPath ?? process.cwd();
  const searchStart = getSearchStartDirectory(startPath);
  const repoRoot = findRepoPlanningRootSync(searchStart, { overrideDir: planningDir });

  if (repoRoot) {
    return repoPlanningHome(repoRoot, { overrideDir: planningDir });
  }

  const legacyRoot = findLegacyOpenSpecRootSync(searchStart, planningDir);
  if (legacyRoot) {
    throw new Error(formatLegacyOpenSpecError(legacyRoot, planningDir));
  }

  if (options.allowImplicitRepoRoot === false) {
    throw new Error(
      `No tspec planning home (${FileSystemUtils.toPosixPath(planningDir)}/) found from the current directory.`
    );
  }

  return repoPlanningHome(FileSystemUtils.canonicalizeExistingPath(searchStart), {
    overrideDir: planningDir,
  });
}

export function getChangeDir(planningHome: PlanningHome, changeName: string): string {
  return FileSystemUtils.joinPath(planningHome.changesDir, changeName);
}

export function formatChangeLocation(planningHome: PlanningHome, changeName: string): string {
  // Repo homes always nest changesDir under the root.
  return path.relative(planningHome.root, getChangeDir(planningHome, changeName));
}
