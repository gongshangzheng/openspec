import type { RunLocalCommand } from '../platform/contracts.js';
import { runGit } from './git.js';

export type MergeState = 'merged-by-ancestry' | 'merged-by-patch' | 'not-merged';

export interface MergeCheck {
  readonly state: MergeState;
  readonly taskSha: string;
  readonly targetSha: string;
  readonly mergeBase: string | null;
  readonly diagnostic: string;
}

export type BranchRemoteState = 'compared' | 'local-missing' | 'remote-missing';

export interface BranchRemoteComparison {
  readonly branch: string;
  readonly localRef: string;
  readonly remoteRef: string;
  readonly state: BranchRemoteState;
  readonly localAhead: number | null;
  readonly remoteAhead: number | null;
}

export interface OriginSyncHints {
  readonly target: BranchRemoteComparison;
  readonly task: BranchRemoteComparison;
}

const FULL_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

function resolveCommit(run: RunLocalCommand, cwd: string, ref: string): string | null {
  const result = runGit(run, cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  if (result.code === 1 && !result.stderr.trim()) return null;
  if (result.code !== 0) {
    throw new Error(`git rev-parse ${ref} failed: ${result.stderr.trim() || result.stdout.trim() || result.code}`);
  }
  const sha = result.stdout.trim();
  if (!FULL_SHA.test(sha)) throw new Error(`Git returned an invalid commit for ${ref}`);
  return sha;
}

function patch(run: RunLocalCommand, cwd: string, left: string, right: string): string {
  const result = runGit(run, cwd, [
    'diff',
    '--binary',
    '--no-color',
    '--no-ext-diff',
    '--no-renames',
    '--full-index',
    left,
    right,
    '--',
  ]);
  if (result.code !== 0) {
    throw new Error(`git diff ${left} ${right} failed: ${result.stderr.trim() || result.code}`);
  }
  return result.stdout;
}

/**
 * Classify whether `taskRef` reached `targetRef`, first by commit ancestry and
 * then by local patch equivalence. No fetch, push or ref mutation is performed.
 */
export function checkBranchMerged(
  run: RunLocalCommand,
  cwd: string,
  taskRef: string,
  targetRef: string
): MergeCheck {
  const taskSha = resolveCommit(run, cwd, taskRef);
  const targetSha = resolveCommit(run, cwd, targetRef);
  if (!taskSha || !targetSha) {
    throw new Error(`Cannot resolve task ${taskRef} or target ${targetRef}`);
  }
  const ancestor = runGit(run, cwd, ['merge-base', '--is-ancestor', taskSha, targetSha]);
  if (ancestor.code !== 0 && ancestor.code !== 1) {
    throw new Error(`Cannot verify ancestry: ${ancestor.stderr.trim() || ancestor.code}`);
  }
  if (ancestor.code === 0) {
    return {
      state: 'merged-by-ancestry',
      taskSha,
      targetSha,
      mergeBase: taskSha,
      diagnostic: 'task HEAD is contained in the selected target snapshot',
    };
  }

  const mergeBaseResult = runGit(run, cwd, ['merge-base', taskSha, targetSha]);
  if (mergeBaseResult.code !== 0) {
    return {
      state: 'not-merged',
      taskSha,
      targetSha,
      mergeBase: null,
      diagnostic: 'task and target have no local merge base',
    };
  }
  const mergeBase = mergeBaseResult.stdout.trim();
  if (!FULL_SHA.test(mergeBase)) throw new Error('Git returned an invalid merge base');

  const counted = runGit(run, cwd, ['rev-list', '--count', `${mergeBase}..${taskSha}`]);
  if (counted.code !== 0) throw new Error(`Cannot count task commits: ${counted.stderr.trim() || counted.code}`);
  const taskCommitCount = Number(counted.stdout.trim());

  const cherry = runGit(run, cwd, ['cherry', targetSha, taskSha]);
  if (cherry.code === 0) {
    const lines = cherry.stdout.split(/\r?\n/u).filter(Boolean);
    if (taskCommitCount > 0 && lines.length === taskCommitCount && lines.every(line => line.startsWith('-'))) {
      return {
        state: 'merged-by-patch',
        taskSha,
        targetSha,
        mergeBase,
        diagnostic: 'every task commit has an equivalent patch in the target snapshot',
      };
    }
  }

  const branchPatch = patch(run, cwd, mergeBase, taskSha);
  if (branchPatch) {
    const listed = runGit(run, cwd, ['rev-list', '--reverse', `${mergeBase}..${targetSha}`]);
    if (listed.code !== 0) throw new Error(`Cannot list target commits: ${listed.stderr.trim() || listed.code}`);
    for (const candidate of listed.stdout.split(/\r?\n/u).filter(Boolean)) {
      if (!FULL_SHA.test(candidate)) throw new Error('Git returned an invalid target commit');
      if (patch(run, cwd, `${candidate}^`, candidate) === branchPatch) {
        return {
          state: 'merged-by-patch',
          taskSha,
          targetSha,
          mergeBase,
          diagnostic: `task patch is equivalent to target commit ${candidate}`,
        };
      }
    }
  }

  return {
    state: 'not-merged',
    taskSha,
    targetSha,
    mergeBase,
    diagnostic: 'task commits and patch are not present in the selected target snapshot',
  };
}

export function isMergedState(state: string): boolean {
  return state === 'merged-by-ancestry' || state === 'merged-by-patch';
}

function compareBranch(run: RunLocalCommand, cwd: string, branch: string): BranchRemoteComparison {
  const localRef = `refs/heads/${branch}`;
  const remoteRef = `refs/remotes/origin/${branch}`;
  const local = resolveCommit(run, cwd, localRef);
  const remote = resolveCommit(run, cwd, remoteRef);
  if (!local) {
    return { branch, localRef, remoteRef, state: 'local-missing', localAhead: null, remoteAhead: null };
  }
  if (!remote) {
    return { branch, localRef, remoteRef, state: 'remote-missing', localAhead: null, remoteAhead: null };
  }
  const counts = runGit(run, cwd, ['rev-list', '--left-right', '--count', `${localRef}...${remoteRef}`]);
  if (counts.code !== 0) throw new Error(`Cannot compare ${branch} with origin: ${counts.stderr.trim() || counts.code}`);
  const match = /^(\d+)\s+(\d+)$/u.exec(counts.stdout.trim());
  if (!match) throw new Error(`Git returned invalid origin counts for ${branch}`);
  return {
    branch,
    localRef,
    remoteRef,
    state: 'compared',
    localAhead: Number(match[1]),
    remoteAhead: Number(match[2]),
  };
}

/** Read-only local origin refs; never runs fetch or contacts the remote. */
export function originSyncHints(
  run: RunLocalCommand,
  cwd: string,
  targetBranch: string,
  taskBranch: string
): OriginSyncHints {
  return {
    target: compareBranch(run, cwd, targetBranch),
    task: compareBranch(run, cwd, taskBranch),
  };
}

export function formatOriginSyncHints(hints: OriginSyncHints): string {
  const parts: string[] = [];
  for (const [label, value] of [
    ['目标', hints.target],
    ['任务', hints.task],
  ] as const) {
    if (value.state === 'local-missing') {
      parts.push(`${label}分支 ${value.branch} 本地不存在`);
    } else if (value.state === 'remote-missing') {
      parts.push(`${label}分支 ${value.branch} 无本地 origin 跟踪引用`);
    } else if (value.localAhead || value.remoteAhead) {
      parts.push(
        `${label}分支 ${value.branch} 本地领先 ${value.localAhead ?? 0}、落后 ${value.remoteAhead ?? 0}`
      );
    }
  }
  return parts.join('；');
}
