import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { assertWorktreePlatformCapability } from '../platform-capability.js';
import type { Confirmation, RunLocalCommand, WorktreeIdentity } from '../platform/contracts.js';
import { runBoundedProcess } from '../platform/launch.js';
import { listCheckouts } from '../repository/checkouts.js';
import { runGit, stripTrailingNewline } from '../repository/git.js';
import { readWorktreeIdentity } from '../repository/identity.js';
import { CONFIG_FILENAME, readConfigSnapshot, serializeConfig, validateConfig, type WorktreeConfig } from './config.js';
import { assertTasksStopped, observeTasksStopped, withWorktreeLock } from './process-registry.js';

declare const pairedRemovalBrand: unique symbol;

/**
 * Opaque proof of a verified closeout record and an approved local removal of
 * a paired checkout, either retaining its remote or after verified remote removal.
 */
export type PairedRemovalAuthorization = { readonly [pairedRemovalBrand]: true };

export type PairedRemovalConsumer = (
  run: RunLocalCommand,
  authorization: PairedRemovalAuthorization | undefined,
  config: WorktreeConfig
) => void;

let pairedRemovalConsumer: PairedRemovalConsumer | undefined;

/** Wire the closeout consumer once the closeout module loads without creating a module cycle. */
export function registerPairedRemovalConsumer(consumer: PairedRemovalConsumer): void {
  pairedRemovalConsumer = consumer;
}

export interface PreservedResource {
  readonly path: string;
  readonly target: string;
}

export interface LocalRemovalPreview {
  readonly identity: WorktreeIdentity;
  readonly configDigest: string;
  readonly status: string;
  readonly ignored: readonly string[];
  readonly preserved: readonly PreservedResource[];
  /** A paired worktree keeps its remote unless a separate closeout flow authorizes it. */
  readonly remote:
    | { readonly state: 'not-configured' }
    | { readonly state: 'configured'; readonly retention: 'required' };
}

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Run one Git query that must succeed and return its stdout without one trailing newline. */
function gitLine(run: RunLocalCommand, cwd: string, argv: readonly string[]): string {
  const result = runGit(run, cwd, argv);
  if (result.code !== 0) {
    throw new Error(`git ${argv.join(' ')} exited with code ${result.code}`);
  }
  return stripTrailingNewline(result.stdout);
}

/**
 * The external process check is implemented with `lsof` on macOS only. The capability
 * decision refuses other hosts before any check, lock or Git call is attempted.
 */
function externalProcesses(root: string): void {
  let scan;
  try {
    scan = runBoundedProcess('/usr/sbin/lsof', ['-n', '-P', '-F', 'pcn', '+D', root], {
      cwd: '/',
      timeoutMs: 15_000,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    throw new Error(
      `external process check unknown: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
  if ((scan.code !== 0 && scan.code !== 1) || scan.stderr.trim()) {
    throw new Error(`external process check unknown: ${scan.stderr.trim() || `exit code ${scan.code}`}`);
  }
  let pid = 0;
  let command = '';
  for (const line of scan.stdout.split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1));
      command = '';
    } else if (line.startsWith('c')) {
      command = line.slice(1);
    } else if (line.startsWith('n') && pid !== process.pid) {
      throw new Error(`worktree has an external process: ${pid}${command ? ` (${command})` : ''}`);
    }
  }
}

/**
 * Re-read the removal inputs under the worktree lock: the Git identity, the exact
 * configuration bytes, task state, Git status, ignored entries and local processes.
 * Managed resource links are preserved by name; any other ignored entry blocks removal.
 */
function removalPlan(run: RunLocalCommand, config: WorktreeConfig, checkTasks: (worktree: string) => void): LocalRemovalPreview {
  const id = readWorktreeIdentity(run, config.local.worktree, config.repository, config.task);
  if (id.worktree === id.mainCheckout) throw new Error('cannot remove main checkout');
  if (
    id.worktree !== config.local.worktree ||
    id.mainCheckout !== config.local.mainCheckout ||
    id.branch !== config.branch
  ) {
    throw new Error('worktree identity changed');
  }
  const records = listCheckouts(run, id.worktree).filter(
    (record) => !record.bare && !record.prunable && realpathSync.native(record.path) === id.worktree
  );
  if (records.length !== 1 || records[0].locked) throw new Error('worktree is locked or not uniquely registered');
  const disk = readConfigSnapshot(id.worktree);
  if (!disk.config || disk.text === null || serializeConfig(disk.config) !== serializeConfig(config)) {
    throw new Error('configuration changed');
  }
  checkTasks(id.worktree);
  const status = gitLine(run, id.worktree, [
    'status',
    '--porcelain=v1',
    '--untracked-files=all',
    '--ignore-submodules=none',
  ]);
  if (status) throw new Error('worktree has uncommitted changes');
  if (
    gitLine(run, id.worktree, ['ls-files', '-v', '-z'])
      .split('\0')
      .some((entry) => entry && !entry.startsWith('H '))
  ) {
    throw new Error('hidden or unmerged index entries prevent removal');
  }
  const ignored = gitLine(run, id.worktree, [
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '-z',
  ])
    .split('\0')
    .filter(Boolean)
    .sort();
  const preserved: PreservedResource[] = [];
  for (const name of ignored) {
    const full = join(id.worktree, name);
    const stat = lstatSync(full);
    if (name === CONFIG_FILENAME && stat.isFile() && !stat.isSymbolicLink()) continue;
    if (stat.isSymbolicLink() && config.paths.some((item) => item.path === name)) {
      const target = realpathSync.native(full);
      if (target === id.worktree || target.startsWith(id.worktree + sep)) {
        throw new Error(`unsafe resource link: ${name}`);
      }
      preserved.push({ path: name, target });
      continue;
    }
    throw new Error(`ignored artifact prevents removal: ${name}`);
  }
  externalProcesses(id.worktree);
  return {
    identity: id,
    configDigest: sha256(disk.text),
    status,
    ignored,
    preserved,
    remote: config.remote
      ? { state: 'configured', retention: 'required' }
      : { state: 'not-configured' },
  };
}

/** Read-only removal checks. Nothing is removed by a preview. */
export function previewLocalRemoval(run: RunLocalCommand, value: WorktreeConfig): LocalRemovalPreview {
  assertWorktreePlatformCapability('local-removal');
  const config = validateConfig(value);
  return withWorktreeLock(run, config, (dir) => removalPlan(run, config, (worktree) => assertTasksStopped(dir, worktree)));
}

/** Same removal checks without creating a lock or registry directories during preview. */
export function observeLocalRemoval(run: RunLocalCommand, value: WorktreeConfig): LocalRemovalPreview {
  assertWorktreePlatformCapability('local-removal');
  const config = validateConfig(value);
  return observeTasksStopped(run, config, () => removalPlan(run, config, () => {}));
}

/**
 * Remove one approved local worktree after re-running every preview check. The main
 * checkout is never a target. A paired worktree additionally requires the one-time
 * closeout authorization, which is consumed immediately before deletion, so this
 * path cannot bypass the paired closeout evidence and retention confirmation.
 */
export function applyLocalRemoval(
  run: RunLocalCommand,
  value: WorktreeConfig,
  preview: LocalRemovalPreview,
  confirmation: Confirmation,
  authorization?: PairedRemovalAuthorization
): void {
  assertWorktreePlatformCapability('local-removal');
  if (confirmation !== 'approved') throw new Error(`Confirmation ${confirmation}; removal not confirmed`);
  const config = validateConfig(value);
  if (config.remote === undefined) {
    if (authorization !== undefined) throw new Error('unpaired removal does not accept paired closeout authorization');
  } else if (authorization === undefined) {
    throw new Error('paired removal requires closeout authorization; local removal stopped');
  }
  withWorktreeLock(run, config, (dir) => {
    const current = removalPlan(run, config, (worktree) => assertTasksStopped(dir, worktree));
    if (JSON.stringify(current) !== JSON.stringify(preview)) throw new Error('removal preview changed');
    if (config.remote !== undefined) {
      if (!pairedRemovalConsumer) {
        throw new Error('paired removal requires closeout authorization consumer; closeout module is not initialized');
      }
      pairedRemovalConsumer(run, authorization, config);
    }
    const result = run('git', ['worktree', 'remove', '--force', current.identity.worktree], {
      cwd: current.identity.mainCheckout,
      timeoutMs: 60_000,
      maxBuffer: 1024 * 1024,
    });
    if (result.code !== 0) {
      throw new Error(
        `Git worktree removal did not complete cleanly; inspect before retrying. ${result.stderr.trim()}`
      );
    }
    if (listCheckouts(run, current.identity.mainCheckout).some((entry) => entry.path === current.identity.worktree)) {
      throw new Error('Git still registers the target; inspect before retrying');
    }
  });
}
