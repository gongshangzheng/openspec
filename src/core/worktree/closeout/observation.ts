import { operationSnapshot, assertOperation } from "../local/snapshot.js";
import type { RunLocalCommand } from "../platform/contracts.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import type { AdapterIdentity } from "../remote/adapter.js";
import { readRemoteDrift, describeDrift, pairedServer } from "../remote/evidence.js";
import { primaryRemote } from "../local/config.js";
import { runAdapterProcess } from "../remote/process.js";
import { rootCommit } from "../remote/resources.js";
import { assertEnrolledAdapter } from "../remote/server-trust.js";
import { assertCloseout, type CloseoutSnapshot } from "./report.js";

export type RemoteCloseoutObservation =
  | { readonly state: "not-configured" | "unknown" | "drift"; readonly diagnostic: string }
  | { readonly state: "observed"; readonly sourceDelivery: "contains-target" | "missing-target";
      readonly mainHead: string; readonly taskWorktree: "observed" };

const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

/** Observe delivery only on explicit request; an unverified remote never implies delivery or removal. */
export async function observeCloseoutRemote(
  run: RunLocalCommand,
  snapshot: CloseoutSnapshot,
  adapter: AdapterIdentity,
  options: { readonly timeoutMs: number; readonly signal?: AbortSignal },
): Promise<RemoteCloseoutObservation> {
  const config = snapshot.config;
  const remote = primaryRemote(config);
  if (!remote) return { state: "not-configured", diagnostic: "No paired remote declared" };
  if (!remote.syncedCommit || !remote.syncedConfigDigest || !snapshot.report.local.targetSha) {
    return { state: "unknown", diagnostic: "Remote baseline or target revision is unverified" };
  }
  assertWorktreePlatformCapability("remote-guarded-execution");
  const cwd = snapshot.report.local.worktree;
  try {
    assertCloseout(run, snapshot);
    const local = operationSnapshot(run, cwd);
    const current = () => { options.signal?.throwIfAborted(); assertOperation(run, cwd, local.snapshot); assertCloseout(run, snapshot); };
    assertEnrolledAdapter(adapter, pairedServer(config));
    const exchange = { cwd, timeoutMs: options.timeoutMs, ...(options.signal ? { signal: options.signal } : {}), assertCurrent: current };
    const reading = await readRemoteDrift(run, cwd, config, { sha: remote.syncedCommit, commonCommit: rootCommit(run, cwd) }, adapter, exchange);
    if (reading.assessment.block) return {
      state: reading.assessment.state === "remote-drift" ? "drift" : "unknown",
      diagnostic: describeDrift(reading.assessment),
    };
    const targetSha = snapshot.report.local.targetSha;
    const reply = await runAdapterProcess(adapter, ["closeout-v1"], JSON.stringify({
      version: 1, host: remote.host, main: remote.mainCheckout, target: remote.worktree, targetSha,
      expectedHead: remote.syncedCommit, expectedDigest: remote.syncedConfigDigest,
      repository: config.repository, task: config.task,
    }), { ...exchange, label: "read-only closeout", maxOutputBytes: 65_536 });
    current();
    const value = JSON.parse(reply.stdout);
    if (value?.version !== 1 || value.main !== remote.mainCheckout || value.target !== remote.worktree ||
        value.targetSha !== targetSha || value.taskWorktree?.state !== "observed" || value.taskWorktree.head !== remote.syncedCommit ||
        typeof value.mainHead !== "string" || !SHA.test(value.mainHead) ||
        (value.sourceDelivery !== "contains-target" && value.sourceDelivery !== "missing-target")) {
      return { state: "unknown", diagnostic: "Remote closeout reply did not match the requested identity" };
    }
    return { state: "observed", sourceDelivery: value.sourceDelivery, mainHead: value.mainHead, taskWorktree: "observed" };
  } catch {
    return { state: "unknown", diagnostic: "No verified remote closeout result; local evidence is not remote delivery" };
  }
}
