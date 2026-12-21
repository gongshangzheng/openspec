import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystemUtils } from '../utils/file-system.js';
import { getDefaultSchema } from './global-config.js';
import {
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

function explicitPlanningDirOptions(
  options: PlanningDirOverrideOptions
): PlanningDirOverrideOptions {
  if (
    options.overrideDir !== undefined ||
    process.env.TSPEC_DIR !== undefined ||
    process.env.SPEC_DIR !== undefined
  ) {
    return { overrideDir: resolvePlanningDir(options) };
  }
  return {};
}

export function findRepoPlanningRootSync(
  startPath = process.cwd(),
  options: PlanningDirOverrideOptions = {}
): string | null {
  const overrideOptions = explicitPlanningDirOptions(options);
  return findNearestAncestor(startPath, (dirPath) =>
    pathExistsAsDirectory(resolvePlanningRootPath(dirPath, overrideOptions))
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
  const overrideOptions = explicitPlanningDirOptions(
    options.overrideDir !== undefined ? { overrideDir: options.overrideDir } : {}
  );
  const startPath = options.startPath ?? process.cwd();
  const searchStart = getSearchStartDirectory(startPath);
  const repoRoot = findRepoPlanningRootSync(searchStart, overrideOptions);

  if (repoRoot) {
    return repoPlanningHome(repoRoot, overrideOptions);
  }

  if (options.allowImplicitRepoRoot === false) {
    const planningDir = resolvePlanningDir({ ...overrideOptions, repoRoot: searchStart });
    throw new Error(
      `No tspec planning home (${FileSystemUtils.toPosixPath(planningDir)}/) found from the current directory.`
    );
  }

  return repoPlanningHome(FileSystemUtils.canonicalizeExistingPath(searchStart), overrideOptions);
}

export function getChangeDir(planningHome: PlanningHome, changeName: string): string {
  return FileSystemUtils.joinPath(planningHome.changesDir, changeName);
}

export function formatChangeLocation(planningHome: PlanningHome, changeName: string): string {
  // Repo homes always nest changesDir under the root.
  return path.relative(planningHome.root, getChangeDir(planningHome, changeName));
}
