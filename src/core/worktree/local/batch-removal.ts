import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { assertWorktreePlatformCapability } from '../platform-capability.js';
import type { Confirmation, RunLocalCommand, WorktreeTarget } from '../platform/contracts.js';
import { listCheckouts } from '../repository/checkouts.js';
import { selectWorktreeTarget } from '../repository/targets.js';
import {
  applyUnmanagedCheckoutRemoval,
  previewCheckoutRemoval,
  type CheckoutRemovalPlan,
} from './checkout-removal.js';
import { readConfigSnapshot, type WorktreeConfig } from './config.js';
import { applyLocalRemoval, observeLocalRemoval, type LocalRemovalPreview } from './remove.js';

export const MAX_BATCH_REMOVALS = 10;
export const MAX_REMOVAL_REASON = 240;
export interface BatchRemovalRequest {
  readonly target: string;
  readonly reason: string;
}
export interface BatchRemovalRow extends BatchRemovalRequest {
  readonly path?: string;
  readonly branch?: string | null;
  readonly head?: string | null;
  readonly preserved?: readonly string[];
  readonly warnings?: readonly string[];
  readonly blocker?: string;
}

type Entry = {
  readonly checkout: CheckoutRemovalPlan;
  readonly managed?: { readonly config: WorktreeConfig; readonly preview: LocalRemovalPreview };
};
export interface BatchRemovalPlan {
  readonly rows: readonly BatchRemovalRow[];
  readonly ready: boolean;
}
export interface BatchRemovalResult extends BatchRemovalRow {
  readonly state: 'removed' | 'not-removed' | 'unknown' | 'not-attempted';
  readonly diagnostic?: string;
}

const pending = new WeakMap<BatchRemovalPlan, { cwd: string; entries: readonly Entry[] }>();
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const comparableEntry = (value: Entry): string =>
  JSON.stringify(value, (key, item) => (key === 'warnings' ? [] : item));

function assertNoNestedCheckouts(run: RunLocalCommand, cwd: string, target: WorktreeTarget): void {
  for (const record of listCheckouts(run, cwd)) {
    if (record.path === target.record.path) continue;
    // Registered paths are Git's own paths; compare both literal and physical paths when present.
    const nested = (candidatePath: string) => {
      const delta = relative(target.path, candidatePath);
      return delta && !isAbsolute(delta) && delta !== '..' && !delta.startsWith(`..${sep}`);
    };
    if (nested(record.path)) throw new Error('Target contains another registered Git checkout');
    try {
      if (nested(realpathSync.native(record.path))) throw new Error('Target contains another registered Git checkout');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function planEntry(run: RunLocalCommand, cwd: string, target: WorktreeTarget): Entry {
  if (target.record.detached || !target.record.branch || !target.record.head) {
    throw new Error('Batch removal requires a checkout attached to a branch; preserve detached commits first');
  }
  const checkout = previewCheckoutRemoval(run, cwd, target, true);
  assertNoNestedCheckouts(run, cwd, target);
  const disk = readConfigSnapshot(target.path);
  if (disk.text !== checkout.config) throw new Error('Local configuration changed during preview');
  if (disk.config?.remotes) throw new Error('Paired worktree requires the separate closeout flow');
  return disk.config
    ? { checkout, managed: { config: disk.config, preview: observeLocalRemoval(run, disk.config) } }
    : { checkout };
}

export function previewBatchRemoval(
  run: RunLocalCommand,
  cwd: string,
  requests: readonly BatchRemovalRequest[]
): BatchRemovalPlan {
  assertWorktreePlatformCapability('local-removal');
  if (requests.length < 2 || requests.length > MAX_BATCH_REMOVALS) {
    throw new Error(`Select 2–${MAX_BATCH_REMOVALS} exact worktree targets`);
  }
  const entries: Entry[] = [];
  const seen = new Set<string>();
  const rows = requests.map(({ target, reason }): BatchRemovalRow => {
    let row: BatchRemovalRow = { target, reason };
    try {
      if (!target || target.length > 4096 || /[\x00-\x1f\x7f]/u.test(target)) {
        throw new Error('Provide an exact worktree branch or path');
      }
      if (!reason.trim() || reason.length > MAX_REMOVAL_REASON || /[\x00-\x1f\x7f]/u.test(reason)) {
        throw new Error(`Provide a single-line reason (up to ${MAX_REMOVAL_REASON} characters)`);
      }
      const selected = selectWorktreeTarget(run, cwd, target);
      row = { ...row, path: selected.path, branch: selected.record.branch, head: selected.record.head };
      if (seen.has(selected.directory)) throw new Error('Duplicate worktree target');
      seen.add(selected.directory);
      const entry = planEntry(run, cwd, selected);
      entries.push(entry);
      const warnings = entry.managed?.preview.warnings ?? [];
      return {
        ...row,
        preserved: Object.freeze(entry.managed?.preview.preserved.map((item) => item.path) ?? []),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    } catch (error) {
      return { ...row, blocker: message(error) };
    }
  });
  const ready = entries.length === rows.length;
  const plan = Object.freeze({ rows: Object.freeze(rows.map((row) => Object.freeze(row))), ready });
  if (ready) pending.set(plan, { cwd, entries });
  return plan;
}

export function applyBatchRemoval(
  run: RunLocalCommand,
  plan: BatchRemovalPlan,
  approval: Confirmation,
  assertCurrent: () => void
): readonly BatchRemovalResult[] {
  const bound = pending.get(plan);
  if (approval !== 'approved' || !bound) throw new Error('A fresh, explicitly approved batch is required');
  pending.delete(plan);
  const { cwd, entries } = bound;
  const results: BatchRemovalResult[] = plan.rows.map((row) => ({ ...row, state: 'not-attempted' }));
  const check = (entry: Entry) => {
    assertCurrent();
    const latest = planEntry(run, cwd, selectWorktreeTarget(run, cwd, entry.checkout.target.record.path));
    if (comparableEntry(entry) !== comparableEntry(latest)) {
      throw new Error('Worktree removal plan changed; preview again');
    }
  };
  for (const [index, entry] of entries.entries()) {
    try {
      check(entry);
    } catch (error) {
      results[index] = { ...results[index], state: 'not-removed', diagnostic: message(error) };
      return results;
    }
  }
  for (const [index, entry] of entries.entries()) {
    const { target } = entry.checkout;
    let dispatched = false;
    const watchedRun: RunLocalCommand = (command, argv, options) => {
      if (command === 'git' && argv[0] === 'worktree' && argv[1] === 'remove') {
        assertCurrent();
        assertNoNestedCheckouts(run, cwd, target);
        dispatched = true;
      }
      return run(command, argv, options);
    };
    try {
      check(entry);
      if (entry.managed) applyLocalRemoval(watchedRun, entry.managed.config, entry.managed.preview, approval);
      else applyUnmanagedCheckoutRemoval(watchedRun, cwd, entry.checkout, approval);
      const registered = listCheckouts(run, cwd).some(
        (record) => record.path === target.record.path || record.path === target.path
      );
      let pathRemains = true;
      try {
        lstatSync(target.path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        pathRemains = false;
      }
      if (registered || pathRemains) throw new Error('Checkout removal could not be verified');
      results[index] = { ...results[index], state: 'removed' };
    } catch (error) {
      results[index] = {
        ...results[index],
        state: dispatched ? 'unknown' : 'not-removed',
        diagnostic: message(error),
      };
      break;
    }
  }
  return results;
}
