import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import type { Confirmation, RunLocalCommand } from '../platform/contracts.js';
import { listCheckouts } from '../repository/checkouts.js';
import { runGit, stripTrailingNewline } from '../repository/git.js';

export const WORKTREE_NAME_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';
export const WORKTREE_NAME_DESCRIPTION =
  'Task name in kebab-case, e.g. threejs-pilot; do not include feat/ or a path.';

/** Turn a task name into the one branch prefix this extension creates. */
export function branchForWorktreeName(name: string): string {
  if (typeof name !== 'string' || !new RegExp(WORKTREE_NAME_PATTERN, 'u').test(name)) {
    throw new Error('Use a kebab-case task name such as threejs-pilot (no branch prefix or path).');
  }
  return `feat/${name}`;
}

export interface ProposalWorktreeTarget {
  readonly root: string;
  readonly branch: string;
  readonly registered: boolean;
  readonly physicalRoot: string;
}

export interface WorktreeCreationPlan extends ProposalWorktreeTarget {
  readonly checkout: string;
  readonly repository: string;
  readonly source: string;
  readonly startCommit: string;
  readonly existingBranch: boolean;
}

export interface CreatedWorktree {
  readonly root: string;
  readonly branch: string;
  readonly startCommit: string;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Read pi-worktree's configured root; an unreadable or unsafe setting never falls back. */
function configuredWorktreeRoot(agentDir: string): string {
  const file = join(agentDir, 'pi-worktree.json');
  try {
    let stat;
    try {
      stat = lstatSync(file);
    } catch (error) {
      if (missing(error)) return join(homedir(), '.worktrees');
      throw error;
    }
    if (!stat.isFile()) throw new Error('expected a regular file (not a symlink)');
    const config: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('expected a JSON object');
    if (!('worktreeRoot' in config)) return join(homedir(), '.worktrees');
    const value = (config as Record<string, unknown>).worktreeRoot;
    if (typeof value !== 'string' || !value || /\0|\$|%[^%]+%/u.test(value)) {
      throw new Error('worktreeRoot must be a non-empty path without NUL or shell variables');
    }
    const root =
      value === '~'
        ? homedir()
        : value.startsWith('~/') || (process.platform === 'win32' && value.startsWith('~\\'))
          ? resolve(homedir(), value.slice(2))
          : value;
    if (!isAbsolute(root)) throw new Error('worktreeRoot must be absolute or start with ~/');
    return normalize(root);
  } catch (error) {
    throw new Error(
      `Cannot determine the pi-worktree root from ${file}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}

function resolveAncestor(targetPath: string): string {
  const tail: string[] = [];
  let current = targetPath;
  for (;;) {
    try {
      lstatSync(current);
    } catch (error) {
      const parent = dirname(current);
      if (!missing(error) || parent === current) throw error;
      tail.unshift(basename(current));
      current = parent;
      continue;
    }
    return join(realpathSync.native(current), ...tail);
  }
}

/**
 * Suggest the one path for a branch without creating anything. Registered branches
 * stay at their existing checkout; new paths must be outside the main checkout and
 * must not redirect through a symlink below the configured root.
 */
export function proposalWorktreeTarget(
  run: RunLocalCommand,
  cwd: string,
  requestedBranch: string,
  agentDir: string,
  { newOnly = false }: { newOnly?: boolean } = {}
): ProposalWorktreeTarget {
  const requested = requestedBranch.trim();
  const format = runGit(run, cwd, ['check-ref-format', '--branch', requested]);
  const branch = stripTrailingNewline(format.stdout);
  if (format.code !== 0 || branch !== requested) {
    throw new Error('Use a literal branch name, not a checkout shorthand');
  }
  const records = listCheckouts(run, cwd);
  const existing = records.find((record) => record.branch === branch);
  if (existing) {
    if (newOnly) throw new Error(`Branch ${branch} already has a registered worktree`);
    const root = realpathSync.native(existing.path);
    return { root, branch, registered: true, physicalRoot: root };
  }

  const [main] = records;
  if (main.bare) throw new Error('Git main worktree unknown or bare; cannot suggest a path');
  const mainPath = main.path;
  const mainRoot = realpathSync.native(mainPath);
  const configuredRoot = configuredWorktreeRoot(agentDir);
  const segments = [basename(mainPath), branch.replaceAll('/', '-')];
  const root = resolve(configuredRoot, ...segments);
  const physicalRoot = resolveAncestor(root);
  if (physicalRoot !== resolve(resolveAncestor(configuredRoot), ...segments)) {
    throw new Error(`The pi-worktree target redirects through a symlink below the configured root: ${root}`);
  }
  const fromMain = relative(mainRoot, physicalRoot);
  if (!fromMain || (!isAbsolute(fromMain) && fromMain !== '..' && !fromMain.startsWith(`..${sep}`))) {
    throw new Error(`The pi-worktree target must be outside the main checkout: ${root}`);
  }
  if (records.some((record) => record.path === root || record.path === physicalRoot)) {
    throw new Error(`The pi-worktree target is already registered for another checkout: ${root}`);
  }
  try {
    lstatSync(root);
  } catch (error) {
    if (missing(error)) return { root, branch, registered: false, physicalRoot };
    throw error;
  }
  throw new Error(`The pi-worktree target already exists: ${root}; choose a different branch or fix the root setting`);
}

function commit(run: RunLocalCommand, cwd: string, ref: string, optional = false): string | undefined {
  const result = runGit(run, cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  if (optional && result.code === 1 && !result.stderr) return undefined;
  if (result.code !== 0) {
    const diagnostic =
      `${result.stderr}\n${result.stdout}`
        .split(/\r?\n/u)
        .map((part) => part.trim())
        .find(Boolean) ?? 'no diagnostic output';
    throw new Error(`git rev-parse ${ref} exited with code ${result.code}: ${diagnostic}`);
  }
  const oid = stripTrailingNewline(result.stdout);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(oid)) {
    throw new Error(`Git did not return a full commit ID for ${JSON.stringify(ref)}`);
  }
  return oid;
}

/**
 * Resolve the branch, checkout, source and starting commit without creating anything.
 * A new branch records its exact starting commit, so a later HEAD move cannot change it.
 */
export function planWorktreeCreate(
  run: RunLocalCommand,
  cwd: string,
  agentDir: string,
  requestedBranch: string,
  startPoint?: string
): WorktreeCreationPlan {
  const target = proposalWorktreeTarget(run, cwd, requestedBranch, agentDir, { newOnly: true });
  const topLevel = runGit(run, cwd, ['rev-parse', '--show-toplevel']);
  const commonDir = runGit(run, cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (topLevel.code !== 0 || commonDir.code !== 0) {
    throw new Error('Cannot read the Git checkout and common directory');
  }
  const checkout = realpathSync.native(stripTrailingNewline(topLevel.stdout));
  const repository = realpathSync.native(stripTrailingNewline(commonDir.stdout));
  const branchRef = `refs/heads/${target.branch}`;
  const attachedCommit = commit(run, cwd, branchRef, true);
  if (attachedCommit && startPoint !== undefined) {
    throw new Error('The branch already exists; omit startPoint to use its current tip.');
  }
  const source = attachedCommit ? branchRef : (startPoint ?? 'HEAD').trim();
  if (!source) throw new Error('startPoint cannot be empty');
  const startCommit = attachedCommit ?? commit(run, cwd, source);
  if (!startCommit) throw new Error(`Cannot resolve the starting commit for ${JSON.stringify(source)}`);
  return {
    ...target,
    checkout,
    repository,
    source,
    startCommit,
    existingBranch: attachedCommit !== undefined,
  };
}

function branchAt(run: RunLocalCommand, root: string, branch: string): boolean {
  const result = runGit(run, root, ['symbolic-ref', '--quiet', 'HEAD']);
  return result.code === 0 && stripTrailingNewline(result.stdout) === `refs/heads/${branch}`;
}

/**
 * Create exactly the approved plan. The plan is re-resolved after confirmation and
 * `git worktree add` runs once; the new checkout is verified or retained for inspection.
 */
export function createWorktree(
  run: RunLocalCommand,
  cwd: string,
  agentDir: string,
  plan: WorktreeCreationPlan,
  confirmation: Confirmation,
  startPoint?: string,
  signal?: AbortSignal
): CreatedWorktree {
  signal?.throwIfAborted();
  if (confirmation !== 'approved') throw new Error(`Confirmation ${confirmation}; worktree not created`);
  const latest = planWorktreeCreate(run, cwd, agentDir, plan.branch, startPoint);
  if (JSON.stringify(latest) !== JSON.stringify(plan)) {
    throw new Error('Worktree creation plan changed during confirmation; reassess before retrying.');
  }
  signal?.throwIfAborted();
  const argv = plan.existingBranch
    ? ['worktree', 'add', plan.root, plan.branch]
    : ['worktree', 'add', '-b', plan.branch, plan.root, plan.startCommit];
  const result = run('git', argv, { cwd, timeoutMs: 60_000, maxBuffer: 1024 * 1024 });
  if (result.code !== 0) {
    throw new Error(
      `Git worktree add did not complete cleanly (exit ${result.code}). Inspect Git and ${plan.root} before retrying.${result.stderr ? `\n${result.stderr.trim()}` : ''}`
    );
  }
  const root = realpathSync.native(plan.root);
  if (
    root !== plan.physicalRoot ||
    proposalWorktreeTarget(run, cwd, plan.branch, agentDir).root !== root ||
    !branchAt(run, root, plan.branch) ||
    commit(run, root, 'HEAD') !== plan.startCommit
  ) {
    throw new Error(
      `Git created the worktree at ${plan.root}, but branch or start commit verification failed. The checkout was retained for inspection.`
    );
  }
  return { root, branch: plan.branch, startCommit: plan.startCommit };
}
