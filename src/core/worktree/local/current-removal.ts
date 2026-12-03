import { assertWorktreePlatformCapability } from '../platform-capability.js';
import type { Confirmation, Confirm, RunLocalCommand, ToolPresentation } from '../platform/contracts.js';
import { currentRoot } from '../repository/checkouts.js';
import { selectWorktreeTarget } from '../repository/targets.js';
import { readConfigSnapshot } from './config.js';
import { applyLocalRemoval, previewLocalRemoval } from './remove.js';

export interface PairedCloseoutPlanLike {
  readonly evidence: { readonly markdown: string; readonly recordPath: string };
  readonly local: { readonly preserved: readonly { readonly path: string }[] };
}

export interface PairedCloseoutRunner {
  previewPairedRemoval(
    run: RunLocalCommand,
    cwd: string,
    options: { readonly targetBranch: string; readonly recordPath: string }
  ): PairedCloseoutPlanLike;
  applyPairedRemoval(
    run: RunLocalCommand,
    plan: PairedCloseoutPlanLike,
    approvals: { readonly evidence: Confirmation; readonly retainRemote: Confirmation }
  ): { readonly recordPath: string };
}

let pairedCloseoutRunner: PairedCloseoutRunner | undefined;

export function registerPairedCloseoutRunner(runner: PairedCloseoutRunner): void {
  pairedCloseoutRunner = runner;
}

export interface CurrentRemovalRequest {
  readonly previewOnly?: boolean;
  readonly closeout?: { readonly targetBranch: string; readonly recordPath: string; readonly retainRemote: true };
  readonly pairedRunner?: PairedCloseoutRunner;
}

/** Apply the guarded, explicitly approved configured current-checkout removal. */
export async function removeCurrentWorktree(
  run: RunLocalCommand,
  cwd: string,
  request: CurrentRemovalRequest,
  confirm: Confirm,
  assertCurrent: () => void,
  signal?: AbortSignal
): Promise<ToolPresentation<unknown>> {
  assertWorktreePlatformCapability('local-removal');
  signal?.throwIfAborted();
  assertCurrent();
  const root = currentRoot(run, cwd);
  const disk = readConfigSnapshot(root);
  if (!disk.config || disk.text === null) {
    throw new Error('Runtime removal requires a configured bound worktree; use worktree_remove from another checkout');
  }
  if (disk.config.local.worktree !== root) {
    throw new Error('Worktree configuration identity does not match the current checkout');
  }
  const selected = selectWorktreeTarget(run, root, root);
  if (selected.record.main || selected.record.locked) throw new Error('Cannot remove the main or locked checkout');
  const previewOnly = request.previewOnly === true;
  const ask: Confirm = async (review) => {
    signal?.throwIfAborted();
    assertCurrent();
    const decision = await confirm(review, signal);
    signal?.throwIfAborted();
    assertCurrent();
    return decision;
  };
  if (disk.config.remotes) {
    const runner = request.pairedRunner ?? pairedCloseoutRunner;
    if (!runner) {
      throw new Error('Paired removal requires closeout handler; closeout module is not initialized');
    }
    if (!request.closeout || request.closeout.retainRemote !== true) {
      throw new Error(
        'Paired removal requires explicit closeout.targetBranch, closeout.recordPath and closeout.retainRemote'
      );
    }
    const { targetBranch, recordPath } = request.closeout;
    const plan = runner.previewPairedRemoval(run, root, { targetBranch, recordPath });
    const summary =
      `Paired closeout preview for ${root} on ${disk.config.branch}: ` +
      `evidence ${recordPath}; local target ${targetBranch} contains the task HEAD; remote is declared and retained.`;
    if (previewOnly) return { state: 'preview', summary, details: plan };
    const evidence = await ask({
      title: 'Save closeout evidence?',
      target: recordPath,
      detail: `${plan.evidence.markdown}\n\nLocal worktree: ${root}\nRemote disposition after this decision: retained.`,
    });
    if (evidence !== 'approved') return { state: 'cancelled', summary: `Closeout evidence ${evidence}; nothing removed.` };
    const retain = await ask({
      title: 'Remove local worktree and retain remote?',
      target: root,
      detail:
        `Branch: ${disk.config.branch}\nLocal worktree: ${root}\n` +
        `Resources preserved by name: ${plan.local.preserved.map((item) => item.path).join(', ') || '(none)'}\n` +
        'Remote worktree and resources are retained; remote deletion is not part of this plan. Branch cleanup: retained (current worktree).',
    });
    if (retain !== 'approved') return { state: 'cancelled', summary: `Remote retention ${retain}; nothing removed.` };
    assertCurrent();
    const result = runner.applyPairedRemoval(run, plan, { evidence: 'approved', retainRemote: 'approved' });
    return {
      state: 'ok',
      summary: `Removed ${root}; evidence ${result.recordPath}; remote retained; branch retained (current worktree).`,
    };
  }
  const preview = previewLocalRemoval(run, disk.config);
  const summary =
    `Local removal preview for ${root} on ${disk.config.branch}: clean, no managed task activity; ` +
    `resources preserved: ${preview.preserved.map((item) => item.path).join(', ') || '(none)'}. Remote is not configured.`;
  if (previewOnly) return { state: 'preview', summary, details: preview };
  const confirmation = await ask({
    title: 'Remove local worktree?',
    target: root,
    detail:
      `Branch: ${disk.config.branch}\nLocal worktree: ${root}\n` +
      `Resources preserved by name: ${preview.preserved.map((item) => item.path).join(', ') || '(none)'}\n` +
      'Remote is not configured; branch cleanup: retained (current worktree).',
  });
  if (confirmation !== 'approved') return { state: 'cancelled', summary: `Local removal ${confirmation}; nothing removed.` };
  assertCurrent();
  applyLocalRemoval(run, disk.config, preview, confirmation);
  return { state: 'ok', summary: `Removed ${root}; branch retained (current worktree).` };
}
