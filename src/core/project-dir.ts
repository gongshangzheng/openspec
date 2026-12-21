import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';

import { FileSystemUtils } from '../utils/file-system.js';
import { getGlobalConfig } from './global-config.js';

export const TSPEC_DIR_NAME = 'tspec';

export interface PlanningDirOverrideOptions {
  overrideDir?: string;
  /** Repository root used to read a project-level planningDir setting. */
  repoRoot?: string;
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

function normalizePlanningDirOverride(rawOverride: string): string {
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

export function isValidPlanningDirPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    normalizePlanningDirOverride(value);
    return true;
  } catch {
    return false;
  }
}

function readPlanningDirField(configPath: string): string | undefined {
  let raw: unknown;
  try {
    raw = parseYaml(fs.readFileSync(configPath, 'utf-8'));
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const value = (raw as Record<string, unknown>).planningDir;
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new Error(
      `Invalid planningDir in ${configPath}: value must be a non-empty relative path inside the repository root.`
    );
  }
  return value;
}

function readProjectConfigPlanningDir(repoRoot: string): string | undefined {
  for (const name of ['config.yaml', 'config.yml']) {
    const configPath = path.join(repoRoot, TSPEC_DIR_NAME, name);
    if (!fs.existsSync(configPath)) continue;
    return readPlanningDirField(configPath);
  }
  return undefined;
}

function readConfiguredPlanningDir(repoRoot: string): string | undefined {
  const projectValue = readProjectConfigPlanningDir(repoRoot);
  if (projectValue !== undefined) {
    return normalizePlanningDirOverride(projectValue);
  }
  const globalValue = getGlobalConfig().planningDir;
  if (globalValue === undefined) {
    return undefined;
  }
  if (typeof globalValue !== 'string') {
    throw new Error(
      'Invalid planningDir in global config: value must be a non-empty relative path inside the repository root.'
    );
  }
  return normalizePlanningDirOverride(globalValue);
}

export function resolvePlanningDir(
  options: PlanningDirOverrideOptions = {}
): string {
  const rawEnvOverride = process.env.TSPEC_DIR ?? process.env.SPEC_DIR;
  const rawOverride =
    options.overrideDir !== undefined ? options.overrideDir : rawEnvOverride;
  if (rawOverride !== undefined) {
    return normalizePlanningDirOverride(rawOverride);
  }

  const configured = readConfiguredPlanningDir(options.repoRoot ?? process.cwd());
  if (configured !== undefined) {
    return configured;
  }
  return TSPEC_DIR_NAME;
}

export function resolvePlanningRootPath(
  repoRoot: string,
  options: PlanningDirOverrideOptions = {}
): string {
  const resolvedRepoRoot = path.resolve(repoRoot);
  const planningDir = resolvePlanningDir({ ...options, repoRoot: resolvedRepoRoot });
  const resolvedTarget = path.resolve(path.join(resolvedRepoRoot, planningDir));
  if (isOutsideOrEqual(resolvedRepoRoot, resolvedTarget)) {
    throw new Error(
      `Invalid planning directory override '${planningDir}': resolved path escapes repository root '${resolvedRepoRoot}'.`
    );
  }
  FileSystemUtils.assertPathWithin(resolvedRepoRoot, resolvedTarget);
  return resolvedTarget;
}
