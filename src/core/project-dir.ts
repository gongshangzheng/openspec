import * as path from 'node:path';

import { FileSystemUtils } from '../utils/file-system.js';

export const TSPEC_DIR_NAME = 'tspec';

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
