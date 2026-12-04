import type { Confirmation, Confirm, ReviewRequest } from "../platform/contracts.js";
import type { RunLocalCommand } from "../platform/contracts.js";
import { readConfigSnapshot, serializeConfig, type WorktreeConfig } from "../local/config.js";
import { applyLocalRemoval, previewLocalRemoval } from "../local/remove.js";
import { assertWorktreeTarget, selectWorktreeTarget } from "../repository/targets.js";
import type { AdapterIdentity } from "../remote/adapter.js";
import { authorizeAfterRemoteRemoval } from "./authorization.js";
import { appendRemoteDisposition, assertSavedCloseout, previewCloseoutEvidence, saveCloseoutEvidence, type SavedCloseout } from "./evidence.js";
import { assertCloseout, previewCloseout } from "./report.js";
import { applyRemoteCleanupWithReceipt, previewRemoteCleanup, type RemoteCleanupResult } from "./remote-cleanup.js";
import { isMergedState } from "../repository/merge-check.js";

export type PairedRemovalRequest =
  | { readonly mode: "remote-only"; readonly target: string; readonly remoteName: string }
  | {
      readonly mode: "with-remote";
      readonly target: string;
      readonly remoteName: string;
      readonly targetBranch: string;
      readonly recordPath: string;
    };

export interface PairedRemovalOutcome {
  readonly state: "ok" | "cancelled" | "blocked" | "unknown";
  readonly local: "retained" | "not-started" | "removed" | "unknown";
  readonly remote: "not-started" | "removed" | "unknown";
  readonly diagnostic?: string;
  readonly recordPath?: string;
  readonly evidenceDiagnostic?: string;
}

interface RemovalDependencies {
  readonly run: RunLocalCommand;
  readonly confirm: Confirm;
  readonly adapterFor: (config: WorktreeConfig) => AdapterIdentity;
  readonly assertCurrent: () => void;
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Preview and independently approve one exact pairing before applying either deletion. */
export async function removePairedWorktree(
  dependencies: RemovalDependencies,
  cwd: string,
  request: PairedRemovalRequest,
  signal?: AbortSignal,
): Promise<PairedRemovalOutcome> {
  const { run } = dependencies;
  const current = () => { signal?.throwIfAborted(); dependencies.assertCurrent(); };
  current();
  const target = selectWorktreeTarget(run, cwd, request.target);
  if (target.record.main || target.record.locked || (request.mode === "with-remote" && target.path === target.source)) {
    throw new Error("Cannot remove a main or locked worktree, or remove both sides from the current checkout");
  }
  const { config, text } = readConfigSnapshot(target.path);
  if (!config?.remotes) throw new Error("Target does not have a configured paired remote");
  const localKept = request.mode === "remote-only" ? "retained" : "not-started";
  const stop = (state: "cancelled" | "blocked", diagnostic: string): PairedRemovalOutcome =>
    ({ state, local: localKept, remote: "not-started", diagnostic });
  const assertTarget = () => {
    current();
    assertWorktreeTarget(run, cwd, target);
    if (readConfigSnapshot(target.path).text !== text) throw new Error("Pairing changed; preview again");
  };

  const closeout = request.mode === "with-remote" ? previewCloseout(run, target.path, request.targetBranch) : undefined;
  if (closeout && !isMergedState(closeout.report.local.state)) {
    throw new Error(`Task branch is ${closeout.report.local.state}; paired removal requires a merged target`);
  }
  if (closeout && serializeConfig(closeout.config) !== serializeConfig(config)) throw new Error("Pairing changed during preview");
  const local = closeout ? previewLocalRemoval(run, closeout.config) : undefined;
  const evidence = request.mode === "with-remote" && closeout
    ? previewCloseoutEvidence(closeout, request.recordPath, "remove") : undefined;
  const adapter = dependencies.adapterFor(config);
  const remoteOptions = { timeoutMs: 30_000, remoteName: request.remoteName, ...(signal ? { signal } : {}) };
  const remote = await previewRemoteCleanup(run, target.path, adapter, remoteOptions);
  const verifyLocal = () => {
    assertTarget();
    if (closeout) assertCloseout(run, closeout);
    if (local && JSON.stringify(previewLocalRemoval(run, config)) !== JSON.stringify(local)) {
      throw new Error("Local removal preview changed; preview again");
    }
  };
  verifyLocal();
  const ask = async (review: ReviewRequest): Promise<Confirmation> => {
    current();
    const decision = await dependencies.confirm(review, signal);
    current();
    return decision;
  };
  const remoteTarget = `${config.remotes?.[request.remoteName]?.host ?? request.remoteName}:${remote.target}`;
  if (evidence && await ask({ title: "保存收尾证据？", target: evidence.recordPath, detail: evidence.markdown }) !== "approved") {
    return stop("cancelled", "未确认保存收尾证据");
  }
  const remoteApproval = await ask({
    title: "移除配对远端工作树？",
    target: remoteTarget,
    detail: [
      `本机工作树：${target.path}（${request.mode === "remote-only" ? "保留" : "另行确认本机移除"}）`,
      `远端提交：${remote.sha}`,
      `远端保留资源：${JSON.stringify(remote.preserved)}`,
      "保留 Git 分支；未检查未纳入托管的远端进程。",
    ].join("\n"),
  });
  if (remoteApproval !== "approved") return stop("cancelled", "未确认远端移除");
  let localApproval: Confirmation = "unavailable";
  if (local) {
    localApproval = await ask({
      title: "在远端移除成功后移除本机工作树？",
      target: target.path,
      detail: [
        `配对远端：${remoteTarget}`,
        `保留本机分支：${local.identity.branch}`,
        `本机保留资源：${JSON.stringify(local.preserved)}`,
        `合入目标：${closeout?.report.local.targetBranch}`,
      ].join("\n"),
    });
    if (localApproval !== "approved") return stop("cancelled", "未确认本机移除");
  }

  let saved: SavedCloseout | undefined;
  const finish = (outcome: PairedRemovalOutcome): PairedRemovalOutcome => {
    if (!saved || !evidence) return outcome;
    const result = { ...outcome, recordPath: evidence.recordPath };
    if (outcome.remote === "removed") return result;
    try { appendRemoteDisposition(saved, request.remoteName, outcome.remote, "remote-first"); }
    catch (error) { return { ...result, evidenceDiagnostic: errorText(error) }; }
    return result;
  };
  let remoteResult: RemoteCleanupResult;
  try {
    verifyLocal();
    remoteResult = await applyRemoteCleanupWithReceipt(remote, adapter, remoteApproval, {
      ...remoteOptions,
      beforeRemove: () => {
        assertTarget();
        if (evidence) {
          saved = saveCloseoutEvidence(run, evidence, "approved");
          assertSavedCloseout(run, saved, config);
        }
      },
    });
  } catch (error) {
    return finish(stop("blocked", errorText(error)));
  }
  if (remoteResult.state === "unknown") {
    return finish({ state: "unknown", local: localKept, remote: "unknown", diagnostic: remoteResult.diagnostic });
  }
  if (!local || !saved) return { state: "ok", local: "retained", remote: "removed" };

  let localStarted = false;
  try {
    assertTarget();
    const authorization = authorizeAfterRemoteRemoval(run, saved, config, remote, remoteResult, localApproval);
    const trackRemoval: RunLocalCommand = (command, args, options) => {
      if (command === "git" && args[0] === "worktree" && args[1] === "remove") localStarted = true;
      return run(command, args, options);
    };
    applyLocalRemoval(trackRemoval, config, local, localApproval, authorization);
    return finish({ state: "ok", local: "removed", remote: "removed" });
  } catch (error) {
    return finish({ state: localStarted ? "unknown" : "blocked", local: localStarted ? "unknown" : "not-started", remote: "removed", diagnostic: errorText(error) });
  }
}
