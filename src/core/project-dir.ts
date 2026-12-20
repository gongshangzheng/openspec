import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystemUtils } from '../utils/file-system.js';
import { getStoreMetadataPath } from './store/foundation.js';

export const TSPEC_DIR_NAME = 'tspec';
export const LEGACY_OPENSPEC_DIR_NAME = 'openspec';

export interface PlanningDirOverrideOptions {
  overrideDir?: string;
}

function isOutsideOrEqual(baseDir: string, targetPath: string): boolean {
  const relative = path.relative(baseDir, targetPath);
  return (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
}

function isSamePlanningDirName(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

export function resolvePlanningDir(
  options: PlanningDirOverrideOptions = {}
): string {
  const rawOverride =
    options.overrideDir !== undefined ? options.overrideDir : process.env.TSPEC_DIR;
  if (rawOverride === undefined) {
    return TSPEC_DIR_NAME;
  }

  const trimmed = rawOverride.trim();
  if (trimmed.length === 0) {
    throw new Error(
      'Invalid planning directory override: value must be a non-empty relative path inside the repository root.'
    );
  }
  if (
    path.isAbsolute(trimmed) ||
    path.win32.isAbsolute(trimmed) ||
    path.posix.isAbsolute(trimmed) ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    throw new Error(
      `Invalid planning directory override '${rawOverride}': absolute or drive-prefixed paths are not allowed; use a relative path inside the repository root.`
    );
  }

  const segments = trimmed
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.length === 0) {
    throw new Error(
      `Invalid planning directory override '${rawOverride}': value must point to a subdirectory inside the repository root.`
    );
  }

  // Resolve against a synthetic root so escaping overrides fail immediately even before a repoRoot is known.
  const syntheticRoot = path.resolve(path.sep, '__tspec_root__');
  const candidate = path.resolve(syntheticRoot, path.join(...segments));
  if (isOutsideOrEqual(syntheticRoot, candidate)) {
    throw new Error(
      `Invalid planning directory override '${rawOverride}': path must stay inside the repository root.`
    );
  }

  return path.relative(syntheticRoot, candidate);
}

export function resolvePlanningRootPath(
  repoRoot: string,
  options: PlanningDirOverrideOptions = {}
): string {
  const resolvedRepoRoot = path.resolve(repoRoot);
  const planningDir = resolvePlanningDir(options);
  const resolvedTarget = path.resolve(path.join(resolvedRepoRoot, planningDir));
  if (isOutsideOrEqual(resolvedRepoRoot, resolvedTarget)) {
    throw new Error(
      `Invalid planning directory override '${planningDir}': resolved path escapes repository root '${resolvedRepoRoot}'.`
    );
  }
  FileSystemUtils.assertPathWithin(resolvedRepoRoot, resolvedTarget);
  return resolvedTarget;
}

function isDirectorySync(candidatePath: string): boolean {
  try {
    return fs.statSync(candidatePath).isDirectory();
  } catch {
    return false;
  }
}

export function hasLegacyOpenSpecDir(
  repoRoot: string,
  planningDir: string = resolvePlanningDir()
): boolean {
  if (isSamePlanningDirName(planningDir, LEGACY_OPENSPEC_DIR_NAME)) {
    return false;
  }
  const legacyDir = path.join(repoRoot, LEGACY_OPENSPEC_DIR_NAME);
  if (!isDirectorySync(legacyDir)) {
    return false;
  }
  if (
    fs.existsSync(path.join(legacyDir, 'config.yaml')) ||
    fs.existsSync(path.join(legacyDir, 'config.yml')) ||
    (isDirectorySync(path.join(legacyDir, 'specs')) &&
      !fs.existsSync(getStoreMetadataPath(path.join(legacyDir, 'specs')))) ||
    (isDirectorySync(path.join(legacyDir, 'changes')) &&
      !fs.existsSync(getStoreMetadataPath(path.join(legacyDir, 'changes'))))
  ) {
    return true;
  }
  // Skip ~/openspec/<store-id> containers so registered stores under home never trigger the legacy error.
  try {
    const entries = fs.readdirSync(legacyDir, { withFileTypes: true });
    return (
      entries.length === 0 ||
      !entries.some(
        (entry) =>
          entry.isDirectory() &&
          fs.existsSync(getStoreMetadataPath(path.join(legacyDir, entry.name)))
      )
    );
  } catch {
    return false;
  }
}

export function formatLegacyOpenSpecError(
  repoRoot: string,
  planningDir: string = resolvePlanningDir()
): string {
  const legacyPath = path.join(repoRoot, LEGACY_OPENSPEC_DIR_NAME);
  const targetPath = path.join(repoRoot, planningDir);
  return `Found legacy planning directory at ${legacyPath}, but ${targetPath} does not exist. Legacy ${LEGACY_OPENSPEC_DIR_NAME}/ is not read automatically. Move ${legacyPath} to ${targetPath} manually, then rerun the command.`;
}
