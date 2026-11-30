/**
 * One decision point for the native capabilities the worktree operations depend on.
 *
 * A capability is either verified on the running platform or the operation must refuse
 * before it spawns a process, takes a lock, or writes registry, evidence or enrollment
 * state. Windows has no verified equivalent for POSIX process groups and identity, the
 * macOS `lsof` process scan or private SSH pin files, so those operations stop here.
 * macOS keeps its verified scan, process groups and confirmations, and other POSIX hosts
 * keep the behavior they already had.
 */
export type WorktreePlatformCapability =
  | 'local-process-control'
  | 'local-removal'
  | 'guarded-python-run'
  | 'remote-guarded-execution'
  | 'remote-enrollment';

export type WorktreePlatformCapabilityDecision =
  | {
      readonly capability: WorktreePlatformCapability;
      readonly platform: NodeJS.Platform;
      readonly supported: true;
      readonly reason: null;
    }
  | {
      readonly capability: WorktreePlatformCapability;
      readonly platform: NodeJS.Platform;
      readonly supported: false;
      /** Names the unverified native behavior; shown instead of a generic fallback. */
      readonly reason: string;
    };

const WINDOWS = 'win32';

const reasons: Record<WorktreePlatformCapability, (platform: NodeJS.Platform) => string | null> = {
  'local-process-control': (platform) =>
    platform === WINDOWS
      ? 'local process control is unsupported on Windows: process groups and process identity are unverified'
      : null,
  'local-removal': (platform) =>
    platform === WINDOWS
      ? 'local removal is unsupported on Windows: process groups, process identity and the external process check are unverified'
      : platform === 'darwin'
        ? null
        : 'local removal is unsupported on this platform: the external process check is verified on macOS only',
  'guarded-python-run': (platform) =>
    platform === WINDOWS
      ? 'guarded Python execution is unsupported on Windows: process-group cancellation and process identity are unverified'
      : null,
  'remote-guarded-execution': (platform) =>
    platform === WINDOWS
      ? 'remote execution is unsupported on Windows: adapter process-group guards and private SSH pin files are unverified'
      : null,
  'remote-enrollment': (platform) =>
    platform === WINDOWS
      ? 'remote enrollment is unsupported on Windows: SSH host-key pin files and private baseline permissions are unverified'
      : null,
};

export function decideWorktreePlatformCapability(
  capability: WorktreePlatformCapability,
  platform: NodeJS.Platform = process.platform
): WorktreePlatformCapabilityDecision {
  const decide = reasons[capability];
  if (typeof decide !== 'function') throw new Error(`unknown worktree platform capability: ${String(capability)}`);
  const reason = decide(platform);
  return reason === null
    ? { capability, platform, supported: true, reason: null }
    : { capability, platform, supported: false, reason };
}

/** Refuse an unsupported operation before it spawns a process or writes local state. */
export function assertWorktreePlatformCapability(
  capability: WorktreePlatformCapability,
  platform: NodeJS.Platform = process.platform
): void {
  const decision = decideWorktreePlatformCapability(capability, platform);
  if (!decision.supported) throw new Error(decision.reason);
}
