import { createHash } from "node:crypto";
import type { Confirmation } from "../platform/contracts.js";
import type { RunLocalCommand, WorktreeIdentity, WorktreeTarget } from "../platform/contracts.js";
import {
  pairingConfigDigest,
  readConfigSnapshot,
  resolveRemoteName,
  savePairingCheck,
  validateConfig,
  type ConfigSnapshot,
  type LastPairingCheck,
  type WorktreeConfig,
} from "../local/config.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import { listCheckouts } from "../repository/checkouts.js";
import { readWorktreeIdentity } from "../repository/identity.js";
import { assertWorktreeTarget, selectWorktreeTarget } from "../repository/targets.js";
import { resolveAdapterPath } from "./adapter.js";
import { confirmedSyncBaseline, pairedServer, readRemoteDrift } from "./evidence.js";
import { rootCommit } from "./resources.js";
import { enrolledAdapter } from "./server-trust.js";

const PER_CHECK_MS = 8_000;
const BATCH_MS = 60_000;
const MAX_CHECKS = 30;
export type PairingSelection = ({ readonly target: string } | { readonly all: true }) & { readonly remote?: string };
export interface PairingRow {
  readonly path: string;
  readonly branch: string | null;
  readonly state: "unconfigured" | "declared" | "unknown";
  readonly remoteName?: string;
  readonly server?: string;
  readonly remotePath?: string;
  readonly lastCheck?: { readonly checkedAt: string; readonly state: LastPairingCheck["state"]; readonly reason: string; readonly stale: boolean };
}
export interface PairingCheckResult extends PairingRow {
  readonly outcome: "observed" | "unknown" | "not-checked";
  readonly result?: LastPairingCheck["state"];
  readonly reason?: string;
  readonly saved?: boolean;
}
type Entry = {
  target: WorktreeTarget;
  identity: WorktreeIdentity;
  disk: ConfigSnapshot & { config: WorktreeConfig };
  remoteName: string;
};
export interface PairingCheckPlan {
  readonly rows: readonly PairingRow[];
  readonly checking: readonly PairingRow[];
  readonly eligible: number;
  readonly skippedForLimit: number;
}
type PlannedEntries = { cwd: string; entries: readonly (Entry | undefined)[] };

interface Inspected {
  readonly row: PairingRow;
  readonly entry?: Entry;
  readonly config?: WorktreeConfig;
}

function inspectAll(
  run: RunLocalCommand,
  cwd: string,
  selector: string,
  requestedRemote?: string,
): readonly Inspected[] {
  let target: WorktreeTarget | undefined;
  try {
    const selected = selectWorktreeTarget(run, cwd, selector);
    target = selected;
    const { path, record: { branch } } = selected;
    const disk = readConfigSnapshot(path);
    const config = disk.config;
    if (!config) return [{ row: { path, branch, state: "unconfigured" } }];
    const identity = readWorktreeIdentity(run, path, config.repository, config.task);
    if (identity.worktree !== path || identity.commonDir !== target.repository || identity.mainCheckout !== config.local.mainCheckout ||
        identity.worktree !== config.local.worktree || identity.branch !== config.branch || identity.sha !== target.record.head || identity.branch !== branch) {
      throw new Error("invalid local Git identity");
    }
    if (!config.remotes) return [{ row: { path, branch, state: "unconfigured" } }];
    const names = requestedRemote === undefined ? Object.keys(config.remotes) : [requestedRemote];
    return names.map(remoteName => {
      const remote = config.remotes![remoteName];
      if (!remote) {
        throw new Error(
          `remote ${JSON.stringify(remoteName)} is not configured for ${path}; available remotes: ${Object.keys(config.remotes!).join(", ")}`,
        );
      }
      const cache = remote.lastPairingCheck;
      const row: PairingRow = {
        path,
        branch,
        state: "declared",
        remoteName,
        server: remote.host,
        remotePath: remote.worktree,
        ...(cache
          ? {
              lastCheck: {
                checkedAt: cache.checkedAt,
                state: cache.state,
                reason: cache.reason,
                stale: cache.localHead !== identity.sha || cache.configDigest !== pairingConfigDigest(config),
              },
            }
          : {}),
      };
      return { row, config, entry: { target: selected, identity, disk: { ...disk, config }, remoteName } };
    });
  } catch {
    return [{ row: { path: target?.path ?? selector, branch: target?.record.branch ?? null, state: "unknown" } }];
  }
}

/** Compare locally saved declarations and cache entries without running an adapter. */
export function listPairings(run: RunLocalCommand, cwd: string, requestedRemote?: string): readonly PairingRow[] {
  return listCheckouts(run, cwd).map(checkout => {
    return inspectAll(run, cwd, checkout.path, requestedRemote).map(({ row }) => ({
      ...row,
      branch: row.branch ?? checkout.branch,
    }));
  }).flat();
}

function inspectSelected(run: RunLocalCommand, cwd: string, selector: string, requestedRemote?: string): Inspected {
  const inspected = inspectAll(run, cwd, selector);
  if (inspected.length === 1 && inspected[0].entry === undefined) {
    if (requestedRemote !== undefined) {
      throw new Error(`remote ${JSON.stringify(requestedRemote)} is not configured for ${inspected[0].row.path}`);
    }
    return inspected[0];
  }
  const config = inspected[0]?.config;
  if (!config) return inspected[0];
  const name = resolveRemoteName(validateConfig(config), requestedRemote);
  if (name === undefined) return inspected[0];
  const selected = inspected.find(item => item.entry?.remoteName === name);
  if (!selected) throw new Error(`remote ${JSON.stringify(name)} is not configured for ${inspected[0].row.path}`);
  return selected;
}

function previewPairingCheck(run: RunLocalCommand, cwd: string, selection: PairingSelection, issuedPlans: WeakMap<PairingCheckPlan, PlannedEntries>): PairingCheckPlan {
  const hasTarget = "target" in selection && typeof selection.target === "string" && selection.target.trim().length > 0;
  const all = "all" in selection && selection.all === true;
  if (hasTarget === all) throw new Error("Select one exact worktree or --all");
  const rows = all
    ? listCheckouts(run, cwd).flatMap(row => inspectAll(run, cwd, row.path, selection.remote))
    : [inspectSelected(
        run,
        cwd,
        selectWorktreeTarget(run, cwd, (selection as { target: string }).target).record.path,
        selection.remote,
      )];
  const counts = new Map<string, Set<string>>();
  for (const { entry } of rows) {
    if (!entry) continue;
    const paths = counts.get(entry.target.directory) ?? new Set<string>();
    paths.add(entry.target.path);
    counts.set(entry.target.directory, paths);
  }
  let skippedForLimit = 0;
  let eligible = 0;
  const entries = rows.map(({ entry }) => {
    if (!entry || (counts.get(entry.target.directory)?.size ?? 0) !== 1) return undefined;
    if (eligible >= MAX_CHECKS) { skippedForLimit++; return undefined; }
    eligible++;
    return entry;
  });
  const review = Object.freeze(rows.map(({ row, entry }) => {
    const duplicate = entry && (counts.get(entry.target.directory)?.size ?? 0) > 1;
    return Object.freeze(duplicate ? { path: row.path, branch: row.branch, state: "unknown" as const } : row);
  }));
  const plan = Object.freeze({ rows: review, checking: Object.freeze(review.filter((_, i) => entries[i] !== undefined)), eligible, skippedForLimit });
  issuedPlans.set(plan, { cwd, entries });
  return plan;
}

function assertEntry(run: RunLocalCommand, cwd: string, entry: Entry): void {
  assertWorktreeTarget(run, cwd, entry.target);
  if (readConfigSnapshot(entry.target.path).text !== entry.disk.text) throw new Error("Pairing config changed since preview");
}

export function createPairingChecks(run: RunLocalCommand, {
  observe = readRemoteDrift, enroll = enrolledAdapter, now = Date.now,
}: { readonly observe?: typeof readRemoteDrift; readonly enroll?: typeof enrolledAdapter; readonly now?: () => number } = {}) {
  const issuedPlans = new WeakMap<PairingCheckPlan, PlannedEntries>();
  return {
    list: (cwd: string, remote?: string) => listPairings(run, cwd, remote),
    preview: (cwd: string, selection: PairingSelection) => previewPairingCheck(run, cwd, selection, issuedPlans),
    /**
     * Stable identity of one issued preview: the launching worktree, repository and the
     * exact verified pairing targets. Returns null for a plan this module did not issue.
     */
    scope: (plan: PairingCheckPlan, cwd: string): string | null => {
      const issued = issuedPlans.get(plan);
      if (!issued) return null;
      const targets = issued.entries
        .flatMap(entry => entry === undefined ? [] : [{
          path: entry.target.path,
          directory: entry.target.directory,
          branch: entry.target.record.branch,
          sha: entry.identity.sha,
          remoteName: entry.remoteName,
          server: entry.disk.config.remotes![entry.remoteName].host,
          remotePath: entry.disk.config.remotes![entry.remoteName].worktree,
          configDigest: confirmedSyncBaseline(entry.disk.config, entry.remoteName)?.configDigest ?? null,
        }])
        .sort((left, right) => left.path.localeCompare(right.path) || left.remoteName.localeCompare(right.remoteName));
      return createHash("sha256").update(JSON.stringify({ operation: "pairing-check", cwd: issued.cwd, targets })).digest("hex");
    },
    async apply(plan: PairingCheckPlan, approval: Confirmation, assertCurrent: () => void, signal?: AbortSignal): Promise<readonly PairingCheckResult[]> {
      if (approval !== "approved") throw new Error("Explicit pairing check approval is required");
      const issued = issuedPlans.get(plan);
      if (!issued) throw new Error("A fresh pairing check preview is required");
      issuedPlans.delete(plan);
      if (plan.eligible) assertWorktreePlatformCapability("remote-guarded-execution");
      const results: PairingCheckResult[] = [];
      const deadline = now() + BATCH_MS;
      for (const [index, row] of plan.rows.entries()) {
        const entry = issued.entries[index];
        if (!entry) {
          results.push({ ...row, outcome: "not-checked", reason: row.state === "unconfigured" ? "no remote pairing" : row.state === "unknown" ? "local identity or configuration not verified" : "batch check limit" });
          continue;
        }
        const recheck = () => { signal?.throwIfAborted(); assertCurrent(); assertEntry(run, issued.cwd, entry); };
        try { recheck(); }
        catch { results.push({ ...row, outcome: "not-checked", reason: "session, target or configuration changed" }); continue; }
        if (now() >= deadline) { results.push({ ...row, outcome: "not-checked", reason: "batch time budget reached" }); continue; }
        const { config } = entry.disk;
        const baseline = confirmedSyncBaseline(config, entry.remoteName);
        let state: LastPairingCheck["state"] = "unknown";
        let reason = "no verified sync baseline";
        let outcome: PairingCheckResult["outcome"] = "unknown";
        if (baseline?.configDigest) {
          try {
            const server = pairedServer(config, entry.remoteName);
            const adapter = enroll(server.alias, server.root, resolveAdapterPath(config));
            const sha = baseline.commit;
            const commonCommit = rootCommit(run, entry.target.path);
            recheck();
            const available = deadline - now();
            if (available <= 0) { results.push({ ...row, outcome: "not-checked", reason: "batch time budget reached" }); continue; }
            const reading = await observe(run, entry.target.path, config, { sha, commonCommit }, adapter, {
              cwd: entry.target.path,
              timeoutMs: Math.min(PER_CHECK_MS, available),
              assertCurrent: recheck,
              remote: entry.remoteName,
              ...(signal ? { signal } : {}),
            });
            state = reading.assessment.state;
            reason = reading.assessment.reason;
            outcome = state === "unknown" ? "unknown" : "observed";
          } catch { reason = "remote observation or approved enrollment unavailable"; }
        }
        const check: LastPairingCheck = { checkedAt: new Date(now()).toISOString(), state, reason, localHead: entry.identity.sha, configDigest: pairingConfigDigest(config) };
        let saved = false;
        try {
          recheck();
          savePairingCheck(run, entry.target.path, entry.disk, entry.identity, entry.remoteName, check, approval);
          saved = true;
        } catch { /* Report the observation separately from the refused local write. */ }
        results.push({ ...row, outcome, result: state, reason, saved });
      }
      return results;
    },
  };
}
export type PairingChecks = ReturnType<typeof createPairingChecks>;
