import {
  accessSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  type Stats,
} from 'node:fs';
import * as nodePath from 'node:path';
import type { Confirmation, RunLocalCommand } from '../platform/contracts.js';
import { listCheckouts } from '../repository/checkouts.js';
import { gitText, runGit } from '../repository/git.js';
import { validateConfig, type PathMode, type WorktreeConfig } from './config.js';
import { verifyPython, type PythonTrust } from './python-trust.js';
import { assertOperation, operationSnapshot, type OperationSnapshot } from './snapshot.js';

export type ProvisionAction = 'link' | 'copy' | 'keep' | 'blocked';

export interface ProvisionItem {
  readonly path: string;
  readonly mode: PathMode;
  readonly target: string;
  readonly source?: string;
  readonly action: ProvisionAction;
  readonly warning?: string;
  readonly error?: string;
}

export interface ProvisionPlan {
  readonly items: readonly ProvisionItem[];
}

/** A confirmed plan plus the operation snapshot it must still match before writing. */
export interface ProvisionPreview {
  readonly config: WorktreeConfig;
  readonly plan: ProvisionPlan;
  readonly snapshot: OperationSnapshot;
  readonly trust?: PythonTrust;
}

/** Real local resources that were checked and may be treated as managed ignored paths. */
export interface VerifiedResources {
  readonly paths: readonly string[];
  readonly environmentPrefix: string | null;
}

interface MutableProvisionItem {
  path: string;
  mode: PathMode;
  target: string;
  source?: string;
  action: ProvisionAction;
  warning?: string;
  error?: string;
}

function lstatIfPresent(targetPath: string): Stats | undefined {
  try {
    return lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function overlap(left: string, right: string): boolean {
  return left === right || left.startsWith(right + nodePath.sep) || right.startsWith(left + nodePath.sep);
}

/** Resolve a path that may not exist yet through its nearest canonical existing ancestor. */
function canonicalMissing(targetPath: string): string {
  const missing: string[] = [];
  let base = targetPath;
  while (!lstatIfPresent(base)) {
    const parent = nodePath.dirname(base);
    if (parent === base) throw new Error(`cannot resolve path: ${targetPath}`);
    missing.unshift(nodePath.basename(base));
    base = parent;
  }
  return nodePath.join(realpathSync.native(base), ...missing);
}

function environmentPrefix(executable: string): string {
  const directory = realpathSync.native(nodePath.dirname(executable));
  const prefix = nodePath.dirname(directory);
  if (!lstatIfPresent(nodePath.join(prefix, 'pyvenv.cfg')) && !lstatIfPresent(nodePath.join(prefix, 'conda-meta'))) {
    throw new Error(`cannot determine environment prefix: ${executable}`);
  }
  return prefix;
}

/** Refuse a resource whose existing ancestors are links or non-directories. */
function safeParents(root: string, relativePath: string): void {
  let current = root;
  for (const part of relativePath.split('/').slice(0, -1)) {
    current = nodePath.join(current, part);
    const stat = lstatIfPresent(current);
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error(`unsafe parent: ${current}`);
  }
}

function dependencyBytesMatch(config: WorktreeConfig, file: string): boolean {
  const main = readFileSync(nodePath.join(config.local.mainCheckout, file));
  const worktree = readFileSync(nodePath.join(config.local.worktree, file));
  return main.equals(worktree);
}

/**
 * Plan every local resource without writing anything. Unsafe paths, mismatched
 * sources, dependency drift and output containment failures become `blocked`
 * items so the caller can show them before any mutation.
 */
export function planProvision(run: RunLocalCommand, value: WorktreeConfig, trust?: PythonTrust): ProvisionPlan {
  const config = validateConfig(value);
  const settings = config.local;
  const items = config.paths.map((rule): ProvisionItem => {
    const target = nodePath.join(settings.worktree, rule.path);
    const item: MutableProvisionItem = { path: rule.path, mode: rule.mode, target, action: 'blocked' };
    try {
      safeParents(settings.worktree, rule.path);
      if (rule.mode === 'local') {
        item.action = 'keep';
        return item;
      }
      if (rule.mode === 'forbidden') throw new Error('path is forbidden');

      if (rule.mode === 'shared-environment') {
        if (!trust) throw new Error('environment requires verification');
        const verified = verifyPython(config, trust);
        item.source = verified.prefix;
        const existing = lstatIfPresent(target);
        if (existing) {
          if (existing.isSymbolicLink() && realpathSync.native(target) === realpathSync.native(verified.prefix)) {
            item.action = 'keep';
            return item;
          }
          throw new Error('destination already exists');
        }
        item.action = 'link';
        return item;
      }

      if (rule.mode === 'per-task') {
        const base = rule.local?.base;
        if (!base) throw new Error('missing output base');
        const output = nodePath.join(base, config.task);
        item.source = output;
        const realOutput = canonicalMissing(output);
        const main = realpathSync.native(settings.mainCheckout);
        const realBase = canonicalMissing(base);
        for (const record of listCheckouts(run, settings.worktree)) {
          const worktree = canonicalMissing(record.path);
          if (worktree === main) {
            if (realBase === main || main.startsWith(realBase + nodePath.sep)) {
              throw new Error('output overlaps main checkout');
            }
            if (realBase.startsWith(main + nodePath.sep)) {
              const relativeBase = nodePath.relative(main, realBase);
              if (gitText(run, main, ['ls-files', '--', relativeBase])) {
                throw new Error('output base contains tracked content');
              }
              const ignored = runGit(run, main, [
                'check-ignore',
                '-q',
                '--',
                `${nodePath.relative(main, realOutput)}${nodePath.sep}`,
              ]);
              if (ignored.code === 1) throw new Error('output target must be ignored by Git');
              if (ignored.code !== 0) throw new Error(`cannot verify ignored output: git exited with code ${ignored.code}`);
            }
          } else if (overlap(realBase, worktree)) {
            throw new Error('output overlaps a worktree');
          }
        }
        for (const protectedPath of [nodePath.join(main, '.git'), nodePath.join(main, '.worktree.json')]) {
          if (overlap(realBase, canonicalMissing(protectedPath))) throw new Error('output overlaps protected path');
        }
        for (const executable of new Set(
          [settings.mainPython, settings.python].filter((entry): entry is string => entry !== null)
        )) {
          const prefix =
            trust && executable === settings.python
              ? canonicalMissing(verifyPython(config, trust).prefix)
              : environmentPrefix(executable);
          if (overlap(realBase, prefix)) throw new Error('output overlaps environment');
        }
        for (const other of config.paths) {
          const sharedSource = other.local?.source;
          if (
            sharedSource &&
            (other.mode === 'shared' || other.mode === 'deps' || other.mode === 'config') &&
            overlap(realBase, canonicalMissing(sharedSource))
          ) {
            throw new Error('output overlaps shared input or protected source');
          }
          if (
            other !== rule &&
            other.mode === 'per-task' &&
            other.local?.base &&
            overlap(realOutput, canonicalMissing(nodePath.join(other.local.base, config.task)))
          ) {
            throw new Error('outputs overlap');
          }
        }
        const outputStat = lstatIfPresent(output);
        if (outputStat && (!outputStat.isDirectory() || outputStat.isSymbolicLink())) {
          throw new Error('output is not a real directory');
        }
        const existing = lstatIfPresent(target);
        if (existing) {
          if (existing.isSymbolicLink() && realpathSync.native(target) === realOutput) {
            item.action = 'keep';
            return item;
          }
          throw new Error('destination already exists');
        }
        if (outputStat) throw new Error('output directory already exists; refusing to claim');
        const baseStat = lstatIfPresent(base);
        if (!baseStat) throw new Error('output base does not exist');
        if (!statSync(base).isDirectory()) throw new Error('output base is not a directory');
        item.action = 'link';
        return item;
      }

      const source = rule.local?.source;
      if (!source) throw new Error('missing source binding');
      item.source = source;
      const realSource = realpathSync.native(source);
      if (rule.mode === 'config' && !lstatSync(source).isFile()) throw new Error('config source must be a file');
      if (rule.mode === 'deps') {
        if (!config.checks.dependencyFiles.length) throw new Error('dependency checks are required');
        for (const file of config.checks.dependencyFiles) {
          if (!dependencyBytesMatch(config, file)) throw new Error(`dependency mismatch: ${file}`);
        }
      }
      if (rule.mode === 'shared') {
        try {
          accessSync(source, constants.W_OK);
          item.warning = 'shared source is writable; symlinks do not enforce read-only access';
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'EACCES' && code !== 'EPERM') throw error;
        }
      }
      const existing = lstatIfPresent(target);
      if (existing) {
        if (rule.mode !== 'config' && existing.isSymbolicLink() && realpathSync.native(target) === realSource) {
          item.action = 'keep';
          return item;
        }
        throw new Error('destination already exists');
      }
      item.action = rule.mode === 'config' ? 'copy' : 'link';
      return item;
    } catch (error) {
      item.action = 'blocked';
      item.error = error instanceof Error ? error.message : String(error);
      return item;
    }
  });
  return { items };
}

function preparedTarget(root: string, relativePath: string): string {
  safeParents(root, relativePath);
  const target = nodePath.join(root, relativePath);
  mkdirSync(nodePath.dirname(target), { recursive: true });
  safeParents(root, relativePath);
  return target;
}

function verifyApplied(item: ProvisionItem): void {
  if (item.action === 'keep') return;
  if (!item.source) throw new Error(`missing source for ${item.path}`);
  const target = lstatSync(item.target);
  if (item.action === 'link') {
    if (!target.isSymbolicLink() || realpathSync.native(item.target) !== realpathSync.native(item.source)) {
      throw new Error(`provisioned link does not match its source: ${item.path}`);
    }
    return;
  }
  if (!target.isFile() || target.isSymbolicLink() || !readFileSync(item.target).equals(readFileSync(item.source))) {
    throw new Error(`provisioned copy does not match its source: ${item.path}`);
  }
}

function applyPlan(config: WorktreeConfig, plan: ProvisionPlan): ProvisionPlan {
  const completed: string[] = [];
  try {
    for (const item of plan.items) {
      if (item.action === 'keep') {
        completed.push(item.path);
        continue;
      }
      if (!item.source) throw new Error(`missing source for ${item.path}`);
      const target = preparedTarget(config.local.worktree, item.path);
      if (item.mode === 'per-task') {
        if (lstatIfPresent(item.source)) throw new Error('output directory already exists; refusing to claim');
        mkdirSync(item.source);
      }
      if (item.action === 'link') symlinkSync(item.source, target);
      else if (item.action === 'copy') copyFileSync(item.source, target, constants.COPYFILE_EXCL);
      else throw new Error(`unsupported provisioning action: ${item.action}`);
      verifyApplied(item);
      completed.push(item.path);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const prefix = completed.length ? ` after provisioning: ${completed.join(', ')}` : ' before any resource';
    throw new Error(`provisioning failed${prefix}: ${reason}`, { cause: error });
  }
  return plan;
}

/**
 * Read the configuration, plan local resources and pin the operation snapshot,
 * including verified environment prefixes. Nothing is written here.
 */
export function previewProvision(run: RunLocalCommand, cwd: string, trust?: PythonTrust): ProvisionPreview {
  const before = operationSnapshot(run, cwd);
  const plan = planProvision(run, before.config, trust);
  const extraPaths = plan.items
    .filter((item) => item.mode === 'shared-environment' && item.source)
    .map((item) => item.source as string);
  const after = operationSnapshot(run, cwd, extraPaths);
  assertOperation(run, cwd, before.snapshot);
  return {
    config: before.config,
    plan,
    snapshot: after.snapshot,
    ...(trust ? { trust } : {}),
  };
}

/**
 * Apply exactly the previewed, approved plan. A changed snapshot, a changed plan
 * or any blocked item refuses before the first write; an intermediate failure is
 * raised with the already-applied resources instead of being reported as success.
 */
export function applyProvision(
  run: RunLocalCommand,
  cwd: string,
  preview: ProvisionPreview,
  confirmation: Confirmation
): ProvisionPlan {
  if (confirmation !== 'approved') throw new Error(`Confirmation ${confirmation}; resources not provisioned`);
  const config = assertOperation(run, cwd, preview.snapshot);
  const plan = planProvision(run, config, preview.trust);
  if (JSON.stringify(plan) !== JSON.stringify(preview.plan)) throw new Error('provisioning preview changed');
  const blocked = plan.items.filter((item) => item.action === 'blocked');
  if (blocked.length) {
    throw new Error(
      `provisioning plan is blocked: ${blocked.map((item) => `${item.path}: ${item.error ?? item.action}`).join('; ')}`
    );
  }
  assertOperation(run, cwd, preview.snapshot);
  return applyPlan(config, plan);
}

/**
 * Verify the real managed resources and return their repository-relative paths
 * plus the verified environment prefix. This read-only result is the entry point
 * remote checks use to decide which ignored local paths are accounted for.
 */
export function verifiedIgnoredResources(
  run: RunLocalCommand,
  value: WorktreeConfig,
  trust?: PythonTrust
): VerifiedResources {
  const config = validateConfig(value);
  const plan = planProvision(run, config, trust);
  const verified: string[] = [];
  for (const item of plan.items) {
    const rule = config.paths.find((entry) => entry.path === item.path);
    if (!rule) throw new Error(`provision plan lost resource: ${item.path}`);
    if (rule.mode === 'local' || rule.mode === 'forbidden') continue;
    if (gitText(run, config.local.worktree, ['ls-files', '--', rule.path])) {
      throw new Error(`resource path is tracked: ${rule.path}`);
    }
    if (rule.mode === 'config') {
      safeParents(config.local.worktree, rule.path);
      const sourcePath = rule.local?.source;
      const target = lstatIfPresent(item.target);
      const source = sourcePath ? lstatIfPresent(sourcePath) : undefined;
      if (
        !target?.isFile() ||
        target.isSymbolicLink() ||
        !source?.isFile() ||
        source.isSymbolicLink() ||
        !sourcePath ||
        !readFileSync(item.target).equals(readFileSync(sourcePath))
      ) {
        throw new Error(`config resource mismatch: ${rule.path}`);
      }
    } else if (item.action !== 'keep') {
      throw new Error(`resource not verified: ${rule.path}: ${item.error ?? item.action}`);
    }
    verified.push(rule.path);
  }
  const environment = plan.items.find((item) => item.mode === 'shared-environment');
  return {
    paths: verified,
    environmentPrefix: environment?.source ? realpathSync.native(environment.source) : null,
  };
}
