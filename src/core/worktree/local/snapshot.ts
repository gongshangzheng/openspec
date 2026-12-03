import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';
import type { RunLocalCommand } from '../platform/contracts.js';
import { currentRoot } from '../repository/checkouts.js';
import { readWorktreeIdentity } from '../repository/identity.js';
import { readConfigSnapshot, type WorktreeConfig } from './config.js';

/**
 * The state a preview was built from. A plan may only be applied while the
 * configuration bytes, the Git identity and every bound resource still match.
 */
export interface OperationSnapshot {
  readonly digest: string;
  /** Local paths the caller asked to bind in addition to the configured resources. */
  readonly extraPaths: readonly string[];
}

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Describe one path as the file system currently reports it. Symbolic links record
 * the link text and the state of their target, so retargeting or editing the target
 * both invalidate a preview. A missing path is a stable `null`, not an error.
 */
function pathState(targetPath: string): unknown {
  let stat;
  try {
    stat = lstatSync(targetPath, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const details = {
    dev: String(stat.dev),
    ino: String(stat.ino),
    mode: String(stat.mode),
    size: String(stat.size),
    mtime: String(stat.mtimeNs),
    ctime: String(stat.ctimeNs),
  };
  if (stat.isSymbolicLink()) {
    const link = readlinkSync(targetPath);
    let resolved: string;
    try {
      resolved = realpathSync.native(targetPath);
    } catch (error) {
      throw new Error(`Cannot verify resource link: ${targetPath}`, { cause: error });
    }
    const target = pathState(resolved);
    if (target === null) throw new Error(`Resource link target vanished: ${targetPath}`);
    return { details, link, resolved, target };
  }
  if (stat.isFile()) return { details, digest: sha256(readFileSync(targetPath)) };
  if (stat.isDirectory()) return { details };
  throw new Error(`Unsupported resource type: ${targetPath}`);
}

/** Every local path the configuration declares, plus the two checkouts and caller extras. */
function resourceStates(root: string, config: WorktreeConfig, extraPaths: readonly string[]): unknown {
  const paths = new Set<string>([root, config.local.mainCheckout]);
  for (const python of [config.local.mainPython, config.local.python]) {
    if (!python) continue;
    paths.add(python);
    const bin = dirname(python);
    paths.add(bin);
    const prefix = dirname(bin);
    paths.add(prefix);
    paths.add(join(prefix, 'pyvenv.cfg'));
    paths.add(join(prefix, 'conda-meta'));
  }
  for (const rule of config.paths) {
    let parent = dirname(join(root, rule.path));
    while (parent !== root && parent.startsWith(root + sep)) {
      paths.add(parent);
      parent = dirname(parent);
    }
    paths.add(join(root, rule.path));
    if (rule.local?.source) paths.add(rule.local.source);
    if (rule.local?.base) {
      paths.add(rule.local.base);
      paths.add(join(rule.local.base, config.task));
    }
  }
  for (const dependency of config.checks.dependencyFiles) {
    paths.add(join(root, dependency));
    paths.add(join(config.local.mainCheckout, dependency));
  }
  for (const extra of extraPaths) {
    if (
      !isAbsolute(extra) ||
      extra.includes('\0') ||
      (process.platform === 'win32' && !/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/u.test(extra))
    ) {
      throw new Error('Additional snapshot paths must be absolute local paths');
    }
    paths.add(extra);
  }
  return [...paths].sort().map((entryPath) => [entryPath, pathState(entryPath)]);
}

/**
 * Read the accepted configuration, Git identity and bound resources as one digest.
 * The configuration is bound by its exact bytes, so a rewrite that keeps the same
 * values still invalidates the preview.
 */
export function operationSnapshot(
  run: RunLocalCommand,
  cwd: string,
  extraPaths: readonly string[] = []
): { config: WorktreeConfig; snapshot: OperationSnapshot } {
  const root = currentRoot(run, cwd);
  const { config, text } = readConfigSnapshot(root);
  if (!config || text === null) throw new Error('worktree is not configured');
  const identity = readWorktreeIdentity(run, cwd, config.repository, config.task);
  if (
    config.local.worktree !== identity.worktree ||
    config.local.mainCheckout !== identity.mainCheckout ||
    config.branch !== identity.branch
  ) {
    throw new Error('configuration identity does not match Git');
  }
  const resources = resourceStates(root, config, extraPaths);
  const snapshotDigest = sha256(JSON.stringify({ config: sha256(text), identity, resources }));
  return { config, snapshot: { digest: snapshotDigest, extraPaths: [...extraPaths] } };
}

/**
 * Re-read the snapshot's inputs and refuse a plan whose configuration, Git identity
 * or resources changed. Git identity includes HEAD, so a new commit also refuses.
 */
export function assertOperation(run: RunLocalCommand, cwd: string, snapshot: OperationSnapshot): WorktreeConfig {
  const current = operationSnapshot(run, cwd, snapshot.extraPaths);
  if (current.snapshot.digest !== snapshot.digest) {
    throw new Error('configuration, Git identity or resources changed since preview');
  }
  return current.config;
}
