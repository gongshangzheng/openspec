import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  posix,
  relative,
  resolve,
  sep,
} from 'node:path';
import type { Confirmation, RunLocalCommand } from '../platform/contracts.js';
import { getGlobalConfig } from '../../global-config.js';
import {
  readProjectConfig,
  type WorktreePathTemplate,
  type WorktreeRemotePreset,
} from '../../project-config.js';
import { listCheckouts } from '../repository/checkouts.js';
import { runGit, stripTrailingNewline } from '../repository/git.js';
import { readWorktreeIdentity } from '../repository/identity.js';
import type { WorktreeConfig } from './config.js';

export const WORKTREE_NAME_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';
export const WORKTREE_NAME_DESCRIPTION =
  'Task name in kebab-case, e.g. threejs-pilot; do not include feat/ or a path.';

/**
 * Resolve a worktree name into the branch this extension creates.
 *
 * The branch prefix comes from the project worktree policy when configured;
 * 'feat/' is the built-in default.
 */
export function branchForWorktreeName(name: string, branchPrefix = 'feat'): string {
  if (typeof name !== 'string' || !new RegExp(WORKTREE_NAME_PATTERN, 'u').test(name)) {
    throw new Error('Use a kebab-case task name such as threejs-pilot (no branch prefix or path).');
  }
  const prefix = branchPrefix.trim().replace(/\/+$/u, '');
  if (!prefix) throw new Error('worktree.branchPrefix must not normalize to an empty prefix');
  return `${prefix}/${name}`;
}

export interface ProposalWorktreeTarget {
  readonly root: string;
  readonly branch: string;
  readonly registered: boolean;
  readonly physicalRoot: string;
  readonly mainCheckout: string;
}

export interface WorktreeCreateOptions {
  readonly root?: string;
  readonly change?: string;
  readonly preset?: string;
  readonly task?: string;
}

export interface WorktreeCreationPlan extends ProposalWorktreeTarget {
  readonly checkout: string;
  readonly repository: string;
  readonly source: string;
  readonly startCommit: string;
  readonly existingBranch: boolean;
  readonly request: WorktreeCreateOptions;
}

export interface CreatedWorktree {
  readonly root: string;
  readonly branch: string;
  readonly startCommit: string;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Resolve the one worktree root for a repository from global configuration.
 * A per-repository override wins over the shared default; when neither is set
 * the built-in ~/.worktrees default applies. Unsafe settings never fall back.
 */
function configuredWorktreeRoot(mainCheckoutPath: string, explicitRoot?: string): string {
  if (explicitRoot !== undefined) return normalizedRoot(explicitRoot, 'CLI --root');
  const worktree = getGlobalConfig().worktree;
  const normalizedMain = normalize(mainCheckoutPath);
  const repoRoot =
    worktree?.repoRoots?.[mainCheckoutPath] ??
    worktree?.repoRoots?.[normalizedMain] ??
    Object.entries(worktree?.repoRoots ?? {}).find(([candidate]) => {
      const left = normalize(candidate);
      return process.platform === 'win32'
        ? left.toLowerCase() === normalizedMain.toLowerCase()
        : left === normalizedMain;
    })?.[1];
  const value = repoRoot ?? worktree?.root;
  if (value === undefined) return join(homedir(), '.worktrees');
  return normalizedRoot(value, repoRoot === undefined ? 'worktree.root' : 'worktree.repoRoots');
}

function normalizedRoot(value: string, label: string): string {
  if (typeof value !== 'string' || !value || /\0|\$|%[^%]+%/u.test(value)) {
    throw new Error(`${label} must be a non-empty path without NUL or shell variables`);
  }
  const root =
    value === '~'
      ? homedir()
      : value.startsWith('~/') || (process.platform === 'win32' && value.startsWith('~\\'))
        ? resolve(homedir(), value.slice(2))
        : value;
  if (!isAbsolute(root)) throw new Error(`${label} must be absolute or start with ~/`);
  return normalize(root);
}

/** Resolve a new worktree root: CLI --root, repo override, global root, then ~/.worktrees. */
export function resolveWorktreeRoot(mainCheckoutPath: string, explicitRoot?: string): string {
  return configuredWorktreeRoot(mainCheckoutPath, explicitRoot);
}

/** Branch prefix from project policy, with the built-in `feat` default. */
export function projectBranchPrefix(mainCheckoutPath: string): string {
  return readProjectConfig(mainCheckoutPath)?.worktree?.branchPrefix ?? 'feat';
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
  { newOnly = false, root: explicitRoot }: { newOnly?: boolean; root?: string } = {}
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
    return {
      root,
      branch,
      registered: true,
      physicalRoot: root,
      mainCheckout: realpathSync.native(records[0].path),
    };
  }

  const [main] = records;
  if (main.bare) throw new Error('Git main worktree unknown or bare; cannot suggest a path');
  const mainPath = main.path;
  const mainRoot = realpathSync.native(mainPath);
  const configuredRoot = configuredWorktreeRoot(mainRoot, explicitRoot);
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
    if (missing(error)) return { root, branch, registered: false, physicalRoot, mainCheckout: mainRoot };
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
  requestedBranch: string,
  startPoint?: string,
  options: WorktreeCreateOptions = {}
): WorktreeCreationPlan {
  const target = proposalWorktreeTarget(run, cwd, requestedBranch, { newOnly: true, root: options.root });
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
    request: { ...options },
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
  plan: WorktreeCreationPlan,
  confirmation: Confirmation,
  startPoint?: string,
  signal?: AbortSignal
): CreatedWorktree {
  signal?.throwIfAborted();
  if (confirmation !== 'approved') throw new Error(`Confirmation ${confirmation}; worktree not created`);
  const latest = planWorktreeCreate(run, cwd, plan.branch, startPoint, plan.request);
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
    proposalWorktreeTarget(run, cwd, plan.branch, { root: plan.request.root }).root !== root ||
    !branchAt(run, root, plan.branch) ||
    commit(run, root, 'HEAD') !== plan.startCommit
  ) {
    throw new Error(
      `Git created the worktree at ${plan.root}, but branch or start commit verification failed. The checkout was retained for inspection.`
    );
  }
  return { root, branch: plan.branch, startCommit: plan.startCommit };
}

function safeRepositoryId(mainCheckout: string): string {
  const candidate = basename(mainCheckout).replace(/[^A-Za-z0-9._-]/gu, '-');
  return /^[A-Za-z0-9]/u.test(candidate) ? candidate : `repo-${candidate.replace(/^[^A-Za-z0-9]+/u, '') || 'worktree'}`;
}

function localBinding(mainCheckout: string, template: WorktreePathTemplate): { source?: string; base?: string } | undefined {
  if (template.source !== undefined) return { source: join(mainCheckout, template.source) };
  if (template.base !== undefined) return { base: join(mainCheckout, template.base) };
  return undefined;
}

function remoteBinding(mainCheckout: string, template: WorktreePathTemplate): { source?: string; base?: string } | undefined {
  if (template.source !== undefined) return { source: posix.join(mainCheckout, template.source) };
  if (template.base !== undefined) return { base: posix.join(mainCheckout, template.base) };
  return undefined;
}

function configuredPaths(
  mainCheckout: string,
  templates: readonly WorktreePathTemplate[],
  preset?: WorktreeRemotePreset
): WorktreeConfig['paths'] {
  return templates.map((template) => {
    const local = localBinding(mainCheckout, template);
    const remote = preset ? remoteBinding(preset.mainCheckout, template) : undefined;
    if (local === undefined && ['shared', 'deps', 'config', 'per-task'].includes(template.mode)) {
      throw new Error(`worktree.paths entry ${template.path} is missing ${template.mode === 'per-task' ? 'base' : 'source'}`);
    }
    return {
      path: template.path,
      mode: template.mode,
      ...(local ? { local } : {}),
      ...(remote ? { remote } : {}),
    };
  });
}

/**
 * Build the initial version-2 configuration for a newly created checkout. The
 * project policy supplies branch/path templates; `--preset` adds one named remote
 * and resolves its bindings under the preset's remote main checkout.
 */
export function initialWorktreeConfig(
  run: RunLocalCommand,
  plan: WorktreeCreationPlan,
  options: WorktreeCreateOptions = {}
): WorktreeConfig {
  const policy = readProjectConfig(plan.mainCheckout)?.worktree;
  const task = options.task ?? plan.branch.split('/').at(-1) ?? plan.branch;
  const repository = safeRepositoryId(plan.mainCheckout);
  const identity = readWorktreeIdentity(run, plan.root, repository, task);
  if (identity.worktree !== plan.root || identity.mainCheckout !== plan.mainCheckout || identity.branch !== plan.branch) {
    throw new Error('created worktree identity changed before configuration initialization');
  }
  const change = options.change?.trim();
  if (options.change !== undefined && !change) throw new Error('--change requires a non-empty change id');
  if (change !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(change)) {
    throw new Error('--change must be a single OpenSpec change id');
  }
  const presetName = options.preset?.trim();
  if (options.preset !== undefined && !presetName) throw new Error('--preset requires a preset name');
  const preset = presetName ? policy?.remotePresets?.[presetName] : undefined;
  if (presetName && !preset) throw new Error(`Unknown worktree remote preset: ${presetName}`);
  const mainPython = join(plan.mainCheckout, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
  const remote = preset
    ? {
        host: preset.host,
        worktree: posix.join(preset.worktreeBase, basename(plan.mainCheckout), plan.branch.replaceAll('/', '-')),
        mainCheckout: preset.mainCheckout,
        mainPython: preset.mainPython ?? null,
        python: preset.python ?? null,
        gitRemote: preset.gitRemote,
        syncedCommit: null,
      }
    : undefined;
  return {
    version: 2,
    revision: 1,
    repository,
    task,
    branch: plan.branch,
    ...(change ? { change } : {}),
    local: {
      worktree: plan.root,
      mainCheckout: plan.mainCheckout,
      mainPython,
      python: mainPython,
    },
    ...(presetName && remote ? { remotes: { [presetName]: remote }, defaultRemote: presetName } : {}),
    paths: configuredPaths(plan.mainCheckout, policy?.paths ?? [], preset),
    checks: {
      dependencyFiles: [],
      projectModules: [],
      requiredEnvNames: [],
      resourceAdapter: null,
    },
    status: {
      provisioning: 'pending',
      verification: 'none',
    },
  };
}
