import { createHash } from "node:crypto";
import { join, posix } from "node:path";
import type { RunLocalCommand } from "../platform/contracts.js";
import { readConfigSnapshot, type WorktreeConfig } from "../local/config.js";
import { currentRoot } from "../repository/checkouts.js";
import { runGit } from "../repository/git.js";
import { readWorktreeIdentity } from "../repository/identity.js";
import {
  checkBranchMerged,
  originSyncHints,
  type MergeState,
  type OriginSyncHints,
} from "../repository/merge-check.js";

const FULL_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

/**
 * A closeout snapshot is local evidence about one task checkout. It never contacts
 * the paired host: `not-observed` and `configured` stay separate from any claim
 * that the remote was reached, delivered or removed.
 */
export interface CloseoutReport {
  readonly observedAt: string;
  readonly repository: string;
  readonly task: string;
  /** SHA-256 of the accepted configuration bytes. */
  readonly configDigest: string;
  readonly local: {
    readonly worktree: string;
    readonly mainCheckout: string;
    readonly taskBranch: string;
    readonly taskSha: string;
    readonly targetBranch: string;
    readonly targetSha: string | null;
    readonly state: MergeState | "unknown";
    readonly diagnostic: string;
    readonly origin: OriginSyncHints;
  };
  readonly remote: CloseoutRemoteReport;
  /** Every declared remote, keyed by its configured name. */
  readonly remotes: Readonly<Record<string, CloseoutRemoteEntry>>;
  readonly resources: readonly CloseoutResource[];
}

export interface CloseoutRemoteEntry {
  readonly state: "configured";
  /** No remote connection is made while building or saving closeout evidence. */
  readonly observation: "not-observed";
  readonly cleanup: "pending";
  readonly runtime: "not-verified";
  /** The accepted pairing declaration; a reachable host is not required to record it. */
  readonly declared: {
    readonly host: string;
    readonly mainCheckout: string;
    readonly worktree: string;
    readonly syncedCommit: string | null;
    readonly syncedConfigDigest: string | null;
  };
}

export type CloseoutRemoteReport =
  | {
      readonly state: "not-configured";
      readonly observation: "not-observed";
      readonly cleanup: "pending";
      readonly runtime: "not-verified";
      readonly declared?: undefined;
    }
  | CloseoutRemoteEntry
  | (Omit<CloseoutRemoteEntry, "declared"> & { readonly declared?: undefined });

export interface CloseoutResource {
  readonly path: string;
  readonly mode: string;
  readonly local?: string;
  readonly remote?: string;
}

export interface CloseoutSnapshot {
  readonly config: WorktreeConfig;
  readonly report: CloseoutReport;
  /** Digest of the configuration bytes, Git identity, explicit target and target state. */
  readonly binding: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function resourceDeclaration(config: WorktreeConfig): CloseoutResource[] {
  return config.paths.map(rule => ({
    path: rule.path,
    mode: rule.mode,
    ...(rule.local?.source
      ? { local: rule.local.source }
      : rule.local?.base
        ? { local: join(rule.local.base, config.task) }
        : {}),
    ...(rule.remote?.source
      ? { remote: rule.remote.source }
      : rule.remote?.base
        ? { remote: posix.join(rule.remote.base, config.task) }
        : {}),
  }));
}

function remoteDeclarations(config: WorktreeConfig): {
  readonly summary: CloseoutRemoteReport;
  readonly remotes: Readonly<Record<string, CloseoutRemoteEntry>>;
} {
  const entries = Object.entries(config.remotes ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, remote]) => [
      name,
      {
        state: "configured" as const,
        observation: "not-observed" as const,
        cleanup: "pending" as const,
        runtime: "not-verified" as const,
        declared: {
          host: remote.host,
          mainCheckout: remote.mainCheckout,
          worktree: remote.worktree,
          syncedCommit: remote.syncedCommit,
          syncedConfigDigest: remote.syncedConfigDigest ?? null,
        },
      },
    ] as const);
  const remotes = Object.fromEntries(entries);
  if (entries.length === 0) {
    return {
      summary: { state: "not-configured", observation: "not-observed", cleanup: "pending", runtime: "not-verified" },
      remotes,
    };
  }
  return {
    summary:
      entries.length === 1
        ? entries[0][1]
        : { state: "configured", observation: "not-observed", cleanup: "pending", runtime: "not-verified" },
    remotes,
  };
}

function firstDiagnosticLine(stdout: string, stderr: string): string {
  return (
    `${stderr}\n${stdout}`
      .split(/\r?\n/u)
      .map(part => part.trim())
      .find(Boolean) ?? "no diagnostic output"
  );
}

/**
 * Read one closeout observation from the local checkout. The target branch is an
 * explicit input, never inferred from the main checkout, and the merge state is a
 * property of the resolved target commit rather than of the pairing.
 */
export function previewCloseout(run: RunLocalCommand, cwd: string, targetBranch: string): CloseoutSnapshot {
  const root = currentRoot(run, cwd);
  const disk = readConfigSnapshot(root);
  if (!disk.config || disk.text === null) {
    throw new Error("closeout requires the existing task configuration; pairing cannot be inferred");
  }
  const config = disk.config;
  const identity = readWorktreeIdentity(run, root, config.repository, config.task);
  if (
    identity.worktree !== root ||
    config.local.worktree !== root ||
    config.local.mainCheckout !== identity.mainCheckout ||
    config.branch !== identity.branch
  ) {
    throw new Error("closeout worktree identity mismatch");
  }
  if (typeof targetBranch !== "string" || !targetBranch || targetBranch.startsWith("-")) {
    throw new Error("explicit local targetBranch required");
  }
  const ref = `refs/heads/${targetBranch}`;
  if (runGit(run, root, ["check-ref-format", ref]).code !== 0) throw new Error("invalid local targetBranch");

  let targetSha: string | null = null;
  let state: CloseoutReport["local"]["state"] = "unknown";
  let diagnostic = "local target could not be resolved";
  const target = runGit(run, root, ["rev-parse", "--verify", ref]);
  if (target.code === 0) {
    const resolved = target.stdout.trim();
    if (FULL_SHA.test(resolved)) {
      targetSha = resolved;
      try {
        const merged = checkBranchMerged(run, root, identity.sha, resolved);
        state = merged.state;
        diagnostic = merged.diagnostic;
      } catch (error) {
        diagnostic = `Git merge observation failed: ${firstDiagnosticLine(
          "",
          error instanceof Error ? error.message : String(error)
        )}`;
      }
    } else {
      diagnostic = "Git returned an invalid target commit";
    }
  }
  const origin = originSyncHints(run, root, targetBranch, identity.branch);
  const remote = remoteDeclarations(config);

  const report: CloseoutReport = {
    observedAt: new Date().toISOString(),
    repository: config.repository,
    task: config.task,
    configDigest: sha256(disk.text),
    local: {
      worktree: root,
      mainCheckout: identity.mainCheckout,
      taskBranch: identity.branch,
      taskSha: identity.sha,
      targetBranch,
      targetSha,
      state,
      diagnostic,
      origin,
    },
    remote: remote.summary,
    remotes: remote.remotes,
    resources: resourceDeclaration(config),
  };
  const binding = sha256(
    JSON.stringify({
      config: disk.text,
      identity,
      targetBranch,
      targetSha: report.local.targetSha,
      state,
      origin,
      remotes: report.remotes,
    }),
  );
  return { config, report, binding };
}

/**
 * Re-read the local inputs and refuse a snapshot whose configuration bytes, Git
 * identity, explicit target or observed target state changed. No remote state is
 * re-read here; a paired remote stays declared and unobserved.
 */
export function assertCloseout(run: RunLocalCommand, snapshot: CloseoutSnapshot): void {
  const current = previewCloseout(run, snapshot.report.local.worktree, snapshot.report.local.targetBranch);
  if (current.binding !== snapshot.binding) {
    throw new Error("closeout configuration or Git target changed; preview again");
  }
}
