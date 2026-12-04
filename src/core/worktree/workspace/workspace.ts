import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { readProjectConfig } from '../../project-config.js';
import { readConfigSnapshot } from '../local/config.js';
import {
  collectSameWorktreePeers,
  formatAgentObservation,
  observeLeases,
  type AgentObservation,
  type AgentObserver,
  type LeaseAgentEntry,
  type LeaseAgentObservation,
} from '../orca/agents.js';
import { buildDispatchHint, type DispatchHint } from '../orca/dispatch-hint.js';
import type { RunLocalCommand } from '../platform/contracts.js';
import { displayValue } from '../platform/display.js';
import { relativeWithin } from '../platform/paths.js';
import { currentRoot, listCheckouts } from '../repository/checkouts.js';
import { gitText } from '../repository/git.js';

export interface WorkspaceSnapshot {
  readonly state: 'observed' | 'unknown';
  readonly root: string;
  readonly branch: string;
  readonly head: string;
  readonly status: string;
  /** Digest over the canonical root, branch, HEAD and porcelain status. */
  readonly fingerprint: string;
  readonly error?: string;
}

export interface WriteLeaseConflict {
  readonly sessionId: string;
  readonly agent: string;
  readonly host: string;
  readonly pid: number;
  readonly change: string;
  readonly worktree: string;
  readonly startedAt: string;
  readonly expiresAt: string;
}

export interface ProposalPreflight {
  readonly state: 'ready' | 'unknown';
  readonly workspace: WorkspaceSnapshot;
  readonly agents: AgentObservation;
  /** Other visible assistants in this checkout; zero when none were observed. */
  readonly sharedWith: number;
  readonly protectedBranch: boolean;
  readonly protectedBranches: readonly string[];
  readonly linkedWorktree: boolean;
  /** Active leases observed from the target checkout's Git common dir. */
  readonly leases?: LeaseAgentObservation;
  /** First active write lease held by another session on the target worktree. */
  readonly writeLeaseConflict?: WriteLeaseConflict;
  /** Environment-aware subagent dispatch advice for this invocation. */
  readonly dispatchHint: DispatchHint;
  /** Compact text only; raw Git status and agent entries are never copied here. */
  readonly summary: string;
}

export interface CanonicalTarget {
  /** Canonical absolute path, resolving the deepest existing ancestor. */
  readonly path: string;
  /** Path relative to the checkout root, using `/` separators. */
  readonly relative: string;
}

export interface ArchiveCloseoutReminder {
  readonly remind: boolean;
  readonly message?: string;
  readonly worktree?: {
    readonly path: string;
    readonly branch: string | null;
    readonly hasRemote: boolean;
    readonly change?: string;
    readonly remotes?: readonly string[];
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Resolve a path that may not exist yet without following a redirect outside the
 * checkout. Existing ancestors are canonicalized; a missing tail is reattached.
 */
export function canonicalPath(targetPath: string): string {
  const tail: string[] = [];
  let current = resolve(targetPath);
  for (;;) {
    try {
      lstatSync(current);
      return join(realpathSync.native(current), ...tail);
    } catch (error) {
      if (!missing(error)) throw error;
      const parent = dirname(current);
      if (parent === current) throw new Error(`cannot resolve path: ${targetPath}`);
      tail.unshift(basename(current));
      current = parent;
    }
  }
}

/** A write target is accepted only when its canonical path stays inside the checkout. */
export function canonicalTargetWithin(root: string, cwd: string, input: string): CanonicalTarget {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw new Error('write target path is invalid');
  const canonicalRoot = realpathSync.native(root);
  const absolute = isAbsolute(input) ? input : resolve(cwd, input);
  const canonical = canonicalPath(absolute);
  const relative = relativeWithin(canonicalRoot, canonical).split(sep).join('/');
  return { path: canonical, relative };
}

/** `openspec/changes/<change>/proposal.org` or `proposal.md` inside the current checkout. */
export function proposalChange(relative: string): string | null {
  const match = /^openspec\/changes\/([A-Za-z0-9][A-Za-z0-9_-]*)\/proposal\.(?:md|org)$/u.exec(relative);
  return match ? match[1] : null;
}

/** Identify a proposal-shaped write target before the checkout root is known. */
export function looksLikeProposal(input: string): boolean {
  if (typeof input !== 'string' || !input) return false;
  return /(?:^|[\\/])openspec[\\/]changes[\\/][A-Za-z0-9][A-Za-z0-9_-]*[\\/]proposal\.(?:md|org)$/u.test(input);
}

export function captureWorkspace(run: RunLocalCommand, cwd: string): WorkspaceSnapshot {
  try {
    const root = currentRoot(run, cwd);
    const branch = gitText(run, root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    const head = gitText(run, root, ['rev-parse', '--verify', 'HEAD']);
    const status = gitText(run, root, ['status', '--porcelain=v1', '--untracked-files=all']);
    return {
      state: 'observed',
      root,
      branch,
      head,
      status,
      fingerprint: sha256(JSON.stringify({ root, branch, head, status })),
    };
  } catch (error) {
    return {
      state: 'unknown',
      root: '',
      branch: '',
      head: '',
      status: '',
      fingerprint: '',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const DEFAULT_PROTECTED_BRANCHES: readonly string[] = ['main', 'master'];

function protectedBranchNames(root: string): readonly string[] {
  return readProjectConfig(root)?.worktree?.protectedBranches ?? DEFAULT_PROTECTED_BRANCHES;
}

function writeLeaseConflictOf(entry: LeaseAgentEntry): WriteLeaseConflict {
  const lease = entry.lease;
  return {
    sessionId: lease.sessionId,
    agent: lease.agent,
    host: lease.host,
    pid: lease.pid,
    change: lease.change,
    worktree: lease.worktree,
    startedAt: lease.startedAt,
    expiresAt: lease.expiresAt,
  };
}

function preflightSummary(
  workspace: WorkspaceSnapshot,
  agents: AgentObservation,
  protectedBranch: boolean,
  linkedWorktree: boolean,
  protectedBranches: readonly string[],
  dispatchHint: DispatchHint,
  writeLeaseConflict?: WriteLeaseConflict
): string {
  if (workspace.state === 'unknown') {
    return `提案预检未知：${displayValue(workspace.error ?? 'Git 观测不可用')}。不能据此写入 proposal.org / proposal.md。${dispatchHint.text}`;
  }
  const dirty = workspace.status ? `${workspace.status.split('\n').length} 条未提交状态记录` : '无未提交改动';
  const branchGuard =
    protectedBranch
      ? ` 注意：当前分支 ${displayValue(workspace.branch)} 属于受保护分支（${protectedBranches.map(displayValue).join(' / ')}），新建独立变更建议先创建隔离 worktree。`
      : '';
  const leaseGuard = writeLeaseConflict
    ? ` 注意：目标工作树存在其他活跃写租约（${displayValue(writeLeaseConflict.agent)} · ${displayValue(writeLeaseConflict.change || '未绑定变更')} · session ${displayValue(writeLeaseConflict.sessionId)}），到期 ${displayValue(writeLeaseConflict.expiresAt)}；在租约释放前不要同时写入。`
    : '';
  const peers = collectSameWorktreePeers(agents);
  if (peers.length > 0) {
    const detail = peers.map((peer) => `${peer.agent}@${peer.source}`).join('、');
    return `同工作树还有其他可见助手 ${peers.length} 个（${detail}）；动手前先确认谁在写这一批文件。${formatAgentObservation(agents)}。预检只读，不授权实施。${branchGuard}${leaseGuard}${dispatchHint.text}`;
  }
  return `继续提案预检：${displayValue(workspace.branch || '未附着分支')} @ ${workspace.head.slice(0, 12)}；${dirty}；${formatAgentObservation(agents)}。预检只读，不授权实施、不创建或切换工作树。${branchGuard}${leaseGuard}${dispatchHint.text}`;
}

/**
 * Collect the automatic read-only proposal preflight. The Git snapshot determines
 * whether a write gate can proceed; visibility from each source is reported separately.
 */
export function buildPreflight(
  run: RunLocalCommand,
  cwd: string,
  agents: AgentObserver,
  selfAddress?: string,
  selfLeaseSessionId?: string
): ProposalPreflight {
  const workspace = captureWorkspace(run, cwd);
  let linkedWorktree = false;
  if (workspace.state === 'observed') {
    try {
      const checkouts = listCheckouts(run, workspace.root);
      const currentCheckout = checkouts.find((entry) => realpathSync.native(entry.path) === workspace.root);
      linkedWorktree = Boolean(currentCheckout && !currentCheckout.main);
    } catch {
      linkedWorktree = false;
    }
  }
  const protectedBranches =
    workspace.state === 'observed' ? protectedBranchNames(workspace.root) : DEFAULT_PROTECTED_BRANCHES;
  const protectedBranch = workspace.state === 'observed' && protectedBranches.includes(workspace.branch);
  const dispatchHint = buildDispatchHint(process.env, workspace.state === 'observed' ? workspace.root : cwd);
  let leases: LeaseAgentObservation | undefined;
  let writeLeaseConflict: WriteLeaseConflict | undefined;
  if (workspace.state === 'observed') {
    leases = observeLeases(run, workspace.root, selfLeaseSessionId);
    const conflict = leases?.state === 'observed'
      ? leases.entries.find(
          (entry) =>
            entry.relation === 'same-worktree' &&
            entry.lease.mode === 'write' &&
            entry.self !== 'yes'
        )
      : undefined;
    if (conflict) writeLeaseConflict = writeLeaseConflictOf(conflict);
  }
  let observation: AgentObservation;
  try {
    observation = agents.observe(cwd, selfAddress, selfLeaseSessionId);
  } catch (error) {
    observation = {
      state: 'unknown',
      observedAt: new Date().toISOString(),
      source: 'none',
      coverage: 'agent observation failed',
      sameWorktree: 0,
      otherWorktree: 0,
      entries: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
  return {
    state: workspace.state === 'observed' ? 'ready' : 'unknown',
    workspace,
    agents: observation,
    sharedWith: collectSameWorktreePeers(observation).length,
    protectedBranch,
    protectedBranches,
    linkedWorktree,
    dispatchHint,
    leases,
    writeLeaseConflict,
    summary: preflightSummary(
      workspace,
      observation,
      protectedBranch,
      linkedWorktree,
      protectedBranches,
      dispatchHint,
      writeLeaseConflict
    ),
  };
}

/**
 * Inspect whether an `openspec archive` completed inside a linked or remote-paired
 * worktree and build a concise closeout verification reminder without side effects.
 */
export function buildArchiveCloseoutReminder(run: RunLocalCommand, cwd: string): ArchiveCloseoutReminder {
  let root: string;
  try {
    root = currentRoot(run, cwd);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/not a git repository|not a linked worktree/iu.test(message)) return { remind: false };
    throw error;
  }
  const checkouts = listCheckouts(run, root);
  const current = checkouts.find((entry) => {
    try {
      return realpathSync.native(entry.path) === root;
    } catch {
      return false;
    }
  });
  if (!current || current.main) {
    return { remind: false };
  }
  const config = readConfigSnapshot(root).config;
  const change = config?.change;
  const remotes = config?.remotes ? Object.keys(config.remotes).sort() : [];
  const hasRemote = remotes.length > 0;
  const branchLabel = current.branch ?? '当前分支';
  const changeLabel = change ? `变更 ${displayValue(change)} 的` : '';
  const remoteLabel = hasRemote
    ? `已绑定远端：${remotes.map(displayValue).join('、')}。`
    : '';
  const nextHint = hasRemote
    ? '请运行 openspec worktree pairing-check --all 与 openspec worktree runtime closeout 检查全部远端同步与收尾状态。'
    : '请运行 openspec worktree list / openspec worktree remove 确认是否清理该隔离 worktree。';
  return {
    remind: true,
    message: `已在隔离 worktree（${displayValue(branchLabel)} @ ${displayValue(root)}）完成${changeLabel}归档。${remoteLabel}${nextHint}`,
    worktree: {
      path: root,
      branch: current.branch,
      hasRemote,
      ...(change ? { change } : {}),
      ...(remotes.length > 0 ? { remotes } : {}),
    },
  };
}
