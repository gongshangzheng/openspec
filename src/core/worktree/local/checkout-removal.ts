import { spawnSync } from 'node:child_process';
import { assertWorktreePlatformCapability } from '../platform-capability.js';
import type { Confirmation, RunLocalCommand, WorktreeTarget } from '../platform/contracts.js';
import { runBoundedProcess } from '../platform/launch.js';
import { listCheckouts } from '../repository/checkouts.js';
import { gitText, runGit } from '../repository/git.js';
import { assertWorktreeTarget, selectWorktreeTarget } from '../repository/targets.js';
import { readConfigSnapshot } from './config.js';

export type BranchCleanupPlan =
  | { readonly action: 'keep'; readonly branch: string | null; readonly reason: string }
  | {
      readonly action: 'delete';
      readonly branch: string;
      readonly head: string;
      readonly mainBranch: string;
      readonly mainHead: string;
      readonly mainPath: string;
    };

export interface CheckoutRemovalPlan {
  readonly target: WorktreeTarget;
  readonly config: string | null;
  readonly branch: BranchCleanupPlan;
  readonly keepBranch: boolean;
  readonly targetBranch?: string;
}

function ancestor(run: RunLocalCommand, cwd: string, head: string, target: string): boolean {
  const status = runGit(run, cwd, ['merge-base', '--is-ancestor', head, target]);
  if (status.code !== 0 && status.code !== 1) throw new Error('Cannot verify branch merge relationship');
  return status.code === 0;
}

function branchPlan(
  run: RunLocalCommand,
  cwd: string,
  target: WorktreeTarget,
  keepBranch: boolean,
  requested?: string
): BranchCleanupPlan {
  const { branch, head } = target.record;
  const keep = (reason: string): BranchCleanupPlan => ({ action: 'keep', branch, reason });
  if (keepBranch) return keep('requested');
  const [main, ...others] = listCheckouts(run, cwd);
  if (!branch || !head || /^0+$/u.test(head)) return keep('no-attached-task-branch');
  if (main.bare || main.prunable || !main.branch || !main.head || /^0+$/u.test(main.head) || main.branch === branch) {
    return keep('no-distinct-primary-branch');
  }
  if (requested !== undefined && requested !== main.branch) return keep('closeout-target-is-not-primary-branch');
  if (others.some((record) => record.branch === branch && record.path !== target.record.path)) {
    return keep('branch-checked-out-elsewhere');
  }
  if (JSON.stringify(selectWorktreeTarget(run, cwd, main.path).record) !== JSON.stringify(main)) {
    return keep('primary-checkout-not-verified');
  }
  if (!ancestor(run, cwd, head, main.head)) return keep('not-merged-into-primary-branch');
  return { action: 'delete', branch, head, mainBranch: main.branch, mainHead: main.head, mainPath: main.path };
}

function unmanagedClean(run: RunLocalCommand, targetPath: string): void {
  if (readConfigSnapshot(targetPath).text !== null) {
    throw new Error('Worktree configuration appeared; reassess before removing');
  }
  if (
    gitText(run, targetPath, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignored=matching',
      '--ignore-submodules=none',
    ])
  ) {
    throw new Error('Worktree has modified, untracked or ignored files; preserve them before removing');
  }
  if (
    gitText(run, targetPath, ['ls-files', '-v', '-z'])
      .split('\0')
      .some((entry) => entry && !entry.startsWith('H '))
  ) {
    throw new Error('Hidden or unmerged index entries prevent removal');
  }
  const scan = runBoundedProcess('/usr/sbin/lsof', ['-n', '-P', '-F', 'pn', '+D', targetPath], {
    cwd: '/',
    timeoutMs: 15_000,
    maxBuffer: 1024 * 1024,
  });
  if ((scan.code !== 0 && scan.code !== 1) || scan.stderr.trim()) {
    throw new Error('External worktree process check is unknown');
  }
  if (scan.stdout) throw new Error('Worktree has an external process or open files; removal stopped');
}

/** Host-facing preflight; managed deletion still flows through its existing guarded core. */
export function previewCheckoutRemoval(
  run: RunLocalCommand,
  cwd: string,
  target: WorktreeTarget,
  keepBranch: boolean,
  targetBranch?: string
): CheckoutRemovalPlan {
  assertWorktreePlatformCapability('local-removal');
  if (target.record.main || target.source === target.path || target.record.locked) {
    throw new Error('Cannot remove the main, current or locked checkout');
  }
  assertWorktreeTarget(run, cwd, target);
  const { text, config } = readConfigSnapshot(target.path);
  if (text === null) unmanagedClean(run, target.path);
  const pairedTarget = config?.remote ? targetBranch : undefined;
  const holdBranch = keepBranch || Boolean(config?.remote && pairedTarget === undefined);
  return {
    target,
    config: text,
    branch: branchPlan(run, cwd, target, holdBranch, pairedTarget),
    keepBranch,
    ...(targetBranch === undefined ? {} : { targetBranch }),
  };
}

export function assertCheckoutRemoval(run: RunLocalCommand, cwd: string, plan: CheckoutRemovalPlan): void {
  if (JSON.stringify(previewCheckoutRemoval(run, cwd, plan.target, plan.keepBranch, plan.targetBranch)) !== JSON.stringify(plan)) {
    throw new Error('Local removal or branch cleanup plan changed; preview again');
  }
}

export function applyUnmanagedCheckoutRemoval(
  run: RunLocalCommand,
  cwd: string,
  plan: CheckoutRemovalPlan,
  approval: Confirmation
): void {
  if (approval !== 'approved' || plan.config !== null) {
    throw new Error('Unmanaged removal was not approved or no longer applies');
  }
  assertCheckoutRemoval(run, cwd, plan);
  const removed = run('git', ['worktree', 'remove', '--', plan.target.record.path], {
    cwd,
    timeoutMs: 60_000,
    maxBuffer: 1024 * 1024,
  });
  if (removed.code !== 0 || listCheckouts(run, cwd).some((record) => record.path === plan.target.record.path)) {
    throw new Error('Git worktree removal could not be verified; inspect before retrying');
  }
}

export function finishCheckoutBranch(
  run: RunLocalCommand,
  cwd: string,
  plan: CheckoutRemovalPlan,
  approval: Confirmation
) {
  const branch = plan.branch;
  if (approval !== 'approved' || branch.action !== 'delete') {
    return { state: 'retained', branch: branch.branch } as const;
  }
  let started = false;
  try {
    assertWorktreePlatformCapability('local-removal');
    const [main, ...others] = listCheckouts(run, cwd);
    if (
      main.path !== branch.mainPath ||
      main.branch !== branch.mainBranch ||
      main.head !== branch.mainHead ||
      main.bare ||
      main.prunable ||
      others.some((record) => record.path === plan.target.record.path || record.branch === branch.branch) ||
      gitText(run, cwd, ['rev-parse', '--verify', `refs/heads/${branch.branch}`]).trimEnd() !== branch.head ||
      !ancestor(run, cwd, branch.head, branch.mainHead)
    ) {
      throw new Error('Branch or primary checkout changed after approval');
    }
    selectWorktreeTarget(run, cwd, main.path);
    const input = `verify refs/heads/${branch.mainBranch} ${branch.mainHead}\ndelete refs/heads/${branch.branch} ${branch.head}\n`;
    started = true;
    const result = spawnSync('git', ['update-ref', '--no-deref', '--stdin'], {
      cwd,
      input,
      timeout: 5_000,
      killSignal: 'SIGKILL',
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    if (result.error || result.signal) throw new Error('Branch deletion outcome is unknown');
    if (result.status !== 0) {
      started = false;
      throw new Error('Git refused the conditional branch deletion');
    }
    return { state: 'deleted', branch: branch.branch } as const;
  } catch (error) {
    return {
      state: started ? 'unknown' : 'not-deleted',
      branch: branch.branch,
      reason: error instanceof Error ? error.message : String(error),
    } as const;
  }
}
