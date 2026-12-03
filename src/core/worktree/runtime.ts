import { join, posix } from "node:path";
import type { Confirmation, Confirm, ToolPresentation } from "./platform/contracts.js";
import type { RunLocalCommand } from "./platform/contracts.js";
import { applyPreservation, previewPreservation } from "./remote/preserve.js";
import { applyProgressObservation, previewProgressObservation } from "./remote/progress.js";
import { assertWorktreePlatformCapability } from "./platform-capability.js";
import { applyRemotePythonRun, previewRemotePythonRun } from "./remote/run.js";
import {
  applyRemoteResources,
  confirmRemotePythonIdentity,
  previewRemotePythonIdentity,
  previewRemoteResources,
} from "./remote/resources.js";
import { applyRemoteSync, confirmRemoteSync, previewRemoteSync } from "./remote/sync.js";
import type { AdapterIdentity } from "./remote/adapter.js";
import { PACKAGED_ADAPTER, previewAdapter, resolveAdapterPath } from "./remote/adapter.js";
import { validateResourceBudget, type ResourceBudget } from "./remote/budget.js";
import {
  enrolledAdapter,
  hasEnrollment,
  observeServer,
  probeEnrollment,
  readEnrollment,
  saveEnrollment,
  verifyEnrollment,
} from "./remote/server-trust.js";
import { applyRemoteCleanup, previewRemoteCleanup } from "./closeout/remote-cleanup.js";
import { observeCloseoutRemote } from "./closeout/observation.js";
import { previewCloseoutEvidence, saveCloseoutEvidence } from "./closeout/evidence.js";
import { previewCloseout, type CloseoutSnapshot } from "./closeout/report.js";
import { applyPairedRemoval, previewPairedRemoval, type PairedRemovalPlan } from "./closeout/removal.js";
import {
  previewConfig,
  readConfigSnapshot,
  resolveRemoteName,
  saveConfig,
  type WorktreeConfig,
} from "./local/config.js";
import { currentRoot } from "./repository/checkouts.js";
import { readWorktreeIdentity } from "./repository/identity.js";
import { formatOriginSyncHints, isMergedState } from "./repository/merge-check.js";
import { operationSnapshot } from "./local/snapshot.js";
import { previewProvision, applyProvision } from "./local/provision.js";
import { applyPythonRun, previewPythonRun } from "./local/python-run.js";
import { confirmPython, pythonCandidate } from "./local/python-trust.js";
import { removeCurrentWorktree, type CurrentRemovalRequest } from "./local/current-removal.js";
import { buildDispatchHint } from "./orca/dispatch-hint.js";

export interface RuntimeDependencies {
  readonly run: RunLocalCommand;
  readonly confirm: Confirm;
  readonly assertCurrent: () => void;
  readonly observeAgents?: (cwd: string, selfAddress?: string) => {
    readonly state: "observed" | "partial" | "unknown";
    readonly entries: readonly { readonly relation: string; readonly self: string }[];
    readonly error?: string;
    readonly sameWorktree: number;
    readonly otherWorktree: number;
  };

}

function displayValue(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

function present<T>(state: ToolPresentation<T>["state"], summary: string, details?: T): ToolPresentation<T> {
  return details === undefined ? { state, summary } : { state, summary, details };
}

export type ConfigureInput = Omit<WorktreeConfig, "version" | "revision" | "branch" | "local"> & {
  readonly local: { readonly mainPython?: string | null; readonly python?: string | null };
};


const DEFAULT_REMOVAL_BUDGET: ResourceBudget = { cpu: 1, rssBytes: 64 * 1024 * 1024, diskBytes: 1024 * 1024, timeoutMs: 30_000 };

export type RuntimeParams = {
  action: "inspect" | "agents" | "configure" | "provision" | "python" | "remote-sync" | "remote-preserve" |
  "remote-resources" | "remote-python" | "remote-observe" | "remove" | "remote-remove" | "server-enroll" | "closeout";
  run?: string;
  closeout?: {
    targetBranch: string;
    observeRemote?: boolean;
    recordPath?: string;
    retainRemote?: boolean;
  };
  task?: string;
  intent?: "read-only" | "continuing" | "independent";
  isolationReason?: string;
  selfAddress?: string;
  alias?: string;
  root?: string;
  change?: string;
  preset?: string;
  format?: string;
  adapter?: string;
  remote?: string;
  all?: boolean;
  config?: unknown;
  argv?: readonly string[];
  outputMaxBytes?: number;
  timeoutMs?: number;
  commonCommit?: string;
  budget?: unknown;
  previewOnly?: boolean;
};

function budgetOf(value: unknown): ResourceBudget {
  return validateResourceBudget(value);
}

function listState(config: WorktreeConfig | null): { readonly state: string; readonly remote: string } {
  if (!config) return { state: "unconfigured", remote: "unconfigured" };
  return { state: "configured", remote: config.remotes ? "unverified" : "unconfigured" };
}

function assertAlias(alias: string | undefined, root: string | undefined): { alias: string; root: string } {
  if (!alias || !root) throw new Error("server alias and absolute root required");
  return { alias, root };
}

function pairedAdapter(config: WorktreeConfig, requestedRemote?: string): AdapterIdentity {
  const name = resolveRemoteName(config, requestedRemote);
  if (name === undefined) throw new Error("remote is unconfigured");
  const remote = config.remotes![name];
  const root = posix.dirname(posix.dirname(remote.worktree));
  return enrolledAdapter(remote.host, root, resolveAdapterPath(config));
}

function taskSummary(report: CloseoutSnapshot["report"]): string {
  const local = isMergedState(report.local.state)
    ? report.local.state === "merged-by-patch"
      ? "已通过补丁等价合入目标分支"
      : "已合入目标分支"
    : report.local.state === "not-merged"
      ? "未合入目标分支"
      : "合入状态未知";
  const remote = report.remote.state === "not-configured"
    ? "未配置远端"
    : `远端已声明但未观测（清理 ${report.remote.cleanup}）`;
  const origin = formatOriginSyncHints(report.local.origin);
  return `收尾「${displayValue(report.task)}」：${local}；${remote}；资源 ${report.resources.length} 项${origin ? `；origin 提示：${origin}` : ""}。`;
}

/**
 * The lifecycle registration. Every mutating action requires its own confirmation;
 * remote actions use the enrolled adapter and report blocked or unknown outcomes
 * instead of turning them into success.
 */
export async function runRuntimeAction(
  dependencies: RuntimeDependencies,
  cwd: string,
  params: RuntimeParams,
  signal?: AbortSignal,
): Promise<ToolPresentation<unknown>> {
  const current = () => { signal?.throwIfAborted(); dependencies.assertCurrent(); };
  const confirm = async (title: string, detail: string): Promise<Confirmation> => {
    current();
    const decision = await dependencies.confirm({ title, target: "worktree_runtime", detail }, signal);
    current();
    return decision;
  };
  current();
  const previewOnly = params.previewOnly === true;
  if (params.action.startsWith("remote-")) assertWorktreePlatformCapability("remote-guarded-execution");
  if (params.action === "server-enroll") assertWorktreePlatformCapability("remote-enrollment");
  if (params.action === "python") assertWorktreePlatformCapability("guarded-python-run");
  if (params.action === "remove" || (params.action === "closeout" && params.closeout?.recordPath)) assertWorktreePlatformCapability("local-removal");
  if (params.action === "closeout" && params.closeout?.observeRemote) assertWorktreePlatformCapability("remote-guarded-execution");
  if (params.outputMaxBytes !== undefined && params.action !== "remote-python") throw new Error("outputMaxBytes is only allowed for remote-python");

  if (params.action === "remote-observe") {
    if (!params.run) throw new Error("remote-observe requires an explicit run directory");
    const observeOne = async (remote?: string) => {
      const plan = previewProgressObservation(dependencies.run, cwd, params.run!, remote);
      if (previewOnly) return { plan };
      const adapter = pairedAdapter(plan.config, plan.remoteName);
      const result = await applyProgressObservation(dependencies.run, cwd, plan, adapter,
        { cpu: 1, rssBytes: 64 * 1024 * 1024, diskBytes: 1024 * 1024, timeoutMs: 20_000 }, signal ? { signal } : {});
      current();
      return { plan, result };
    };
    if (params.all === true) {
      if (params.remote !== undefined) throw new Error("remote-observe accepts --remote or --all, not both");
      const config = operationSnapshot(dependencies.run, cwd).config;
      if (!config.remotes) throw new Error("remote is unconfigured");
      const observations = [];
      for (const remoteName of Object.keys(config.remotes)) {
        try {
          observations.push({ remoteName, state: "observed" as const, ...(await observeOne(remoteName)) });
        } catch (error) {
          observations.push({
            remoteName,
            state: "unknown" as const,
            diagnostic: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const failed = observations.some(entry => entry.state !== "observed");
      return present(failed ? "unknown" : "ok",
        failed ? "Remote progress observed for some remotes; per-remote outcomes are available on request."
          : "Remote progress observed for every configured remote.",
        { observations });
    }
    const observed = await observeOne(params.remote);
    if (previewOnly) return present("preview", "Remote progress preview; no remote results read.", observed.plan);
    const result = observed.result!;
    if (result.state !== "observed") return present(result.state, `Remote observation ${result.state}: ${displayValue(result.diagnostic)}`, result);
    return present("ok", "Remote progress observed; details are available on request.", result.observation);
  }

  if (params.action === "agents") {
    const observation = dependencies.observeAgents?.(cwd, params.selfAddress);
    const dispatchHint = buildDispatchHint(process.env, cwd);
    if (!observation) {
      return present(
        "unknown",
        "Agent observation is unavailable in this host; this does not establish that there are no peers.",
        { dispatchHint, reminders: [dispatchHint.text] },
      );
    }
    const peers = observation.entries.filter(entry => entry.relation === "same-worktree" && entry.self !== "yes");
    const reminders = [
      ...(peers.length ? [`当前工作树有 ${peers.length} 条可能属于其他助手的可见记录；状态不能证明其是否在写入。`] : []),
      ...(params.intent === "independent" && params.isolationReason?.trim()
        ? [`Independent task: ${params.isolationReason.trim()}. Consider /worktree before making separate changes.`]
        : []),
      dispatchHint.text,
    ];
    return present(observation.state === "observed" ? "ok" : "unknown",
      observation.state === "unknown"
        ? `可见 agent 观测不可用：${displayValue(observation.error ?? "unknown")}。这不是“没有其他助手”的证明。`
        : `可见 agent 观测${observation.state === "partial" ? "部分可用" : "可用"}：同工作区 ${observation.sameWorktree} / 其他工作区 ${observation.otherWorktree}。${observation.state === "partial" ? "未识别记录已按未知处理。" : ""}`,
      { observation, dispatchHint, reminders });
  }

  if (params.action === "inspect") {
    const root = currentRoot(dependencies.run, cwd);
    const disk = readConfigSnapshot(root);
    if (!disk.config || disk.text === null) {
      return present("unknown", "当前工作树未配置工作树生命周期。", { state: "unconfigured", remote: "unconfigured" });
    }
    const identity = readWorktreeIdentity(dependencies.run, cwd, disk.config.repository, disk.config.task);
    const fields: string[] = [];
    if (disk.config.local.worktree !== root) fields.push("local.worktree");
    if (disk.config.local.mainCheckout !== identity.mainCheckout) fields.push("local.mainCheckout");
    if (disk.config.branch !== identity.branch) fields.push("branch");
    if (fields.length) {
      return present("unknown", `工作树配置与 Git 身份不一致：${fields.join("、")}。`, { state: "identity-mismatch", fields });
    }
    const state = listState(disk.config);
    return present("ok", `工作树已配置；分支 ${displayValue(identity.branch)}；远端 ${state.remote}。`, {
      state: state.state,
      branch: identity.branch,
      remote: state.remote,
      change: disk.config.change ?? null,
      defaultRemote: disk.config.defaultRemote ?? null,
      remotes: disk.config.remotes ? Object.keys(disk.config.remotes) : [],
      paths: disk.config.paths.map(rule => ({ path: rule.path, mode: rule.mode })),
    });
  }

  if (params.action === "server-enroll") {
    const target = assertAlias(params.alias, params.root);
    const adapterPath = params.adapter ?? PACKAGED_ADAPTER;
    const preview = previewAdapter(adapterPath);
    if (previewOnly) {
      return present("preview", `已生成服务器登记预览：${displayValue(target.alias)}。未连接 SSH、未写入信任。`, {
        alias: target.alias,
        root: target.root,
        adapter: preview.identity,
      });
    }
    const previous = hasEnrollment(target.alias)
      ? readEnrollment(target.alias)
      : undefined;
    if (!previous) {
      const inspected = await confirm("Inspect remote server?", JSON.stringify({ alias: target.alias, root: target.root, adapter: preview.identity }));
      if (inspected !== "approved") throw new Error("server inspection not confirmed");
    }
    const server = observeServer(target.alias, target.root);
    const { availableBytes: _availableBytes, root, ...serverIdentity } = server;
    const previousEndpoint = previous && {
      alias: previous.baseline.server.alias,
      hostname: previous.baseline.server.hostname,
      port: previous.baseline.server.port,
      user: previous.baseline.server.user,
      hostKey: previous.baseline.server.hostKey,
    };
    if (
      previous &&
      previous.baseline.server.roots.includes(root) &&
      JSON.stringify(previousEndpoint) === JSON.stringify(serverIdentity) &&
      JSON.stringify(previous.baseline.adapter) === JSON.stringify(preview.identity)
    ) {
      return present("ok", `服务器登记仍匹配：${displayValue(target.alias)}。`, { state: "verified", baseline: previous.baseline });
    }
    const trusted = await confirm(
      previous ? "Trust changed server adapter?" : "Trust server adapter?",
      JSON.stringify({ server: { ...serverIdentity, root }, adapter: preview.identity }),
    );
    if (trusted !== "approved") throw new Error("adapter trust not confirmed");
    const candidate = probeEnrollment(server, adapterPath, preview.authorization, "approved");
    const saved = await confirm("Save server enrollment?", JSON.stringify({
      ...candidate,
      server: { ...serverIdentity, root },
      ...(previous ? { previousSnapshot: previous.snapshot } : {}),
    }));
    if (saved !== "approved") throw new Error("server enrollment not confirmed");
    const baseline = saveEnrollment(candidate, "approved", previous?.snapshot);
    return present("ok", `已登记服务器 ${displayValue(target.alias)}。`, {
      state: previous ? "reenrolled" : "enrolled",
      baseline,
    });
  }

  if (params.action === "configure") {
    const input = params.config as ConfigureInput | undefined;
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("configure requires a configuration object");
    const identity = readWorktreeIdentity(dependencies.run, cwd, input.repository, input.task);
    const old = readConfigSnapshot(identity.worktree).config;
    const local = input.local ?? {};
    const mainPython = local.mainPython === undefined
      ? old ? old.local.mainPython : join(identity.mainCheckout, ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python")
      : local.mainPython;
    const python = local.python === undefined ? (old ? old.local.python : mainPython) : local.python;
    const config = {
      ...input,
      version: 2 as const,
      revision: (old?.revision ?? 0) + 1,
      branch: identity.branch,
      local: { worktree: identity.worktree, mainCheckout: identity.mainCheckout, mainPython, python },
    } as WorktreeConfig;
    const preview = previewConfig(dependencies.run, cwd, config);
    if (previewOnly) return present("preview", "已生成配置预览；未写入配置。", preview);
    if (await confirm("Save worktree configuration?", JSON.stringify(preview)) !== "approved") {
      return present("cancelled", "未确认；配置未写入。");
    }
    saveConfig(dependencies.run, cwd, preview, "approved");
    const state = listState(preview.config);
    return present("ok", "已保存工作树配置。", { state: state.state, remote: state.remote, config: preview.config });
  }

  if (params.action === "provision" || params.action === "python") {
    const state = operationSnapshot(dependencies.run, cwd);
    const config = state.config;
    if (params.action === "python" && previewOnly) {
      return present("preview", "已生成本地 Python 执行预览；未启动解释器。", {
        python: pythonCandidate(config),
        argv: params.argv ?? [],
        timeoutMs: params.timeoutMs ?? 30_000,
        verification: "unconfirmed",
      });
    }
    if (params.action === "provision" && previewOnly) {
      return present("preview", "已生成本地资源预览；未写入资源。", previewProvision(dependencies.run, cwd).plan);
    }
    const needsPython = params.action === "python" || config.paths.some(rule => rule.mode === "shared-environment");
    let trust;
    if (needsPython) {
      const candidate = pythonCandidate(config);
      if (!candidate) throw new Error("configured Python interpreter required");
      if (await confirm("Trust local Python interpreter?", JSON.stringify({ python: candidate })) !== "approved") {
        throw new Error("interpreter trust not confirmed");
      }
      trust = confirmPython(config, "approved");
    }
    if (params.action === "python") {
      const argv = params.argv ?? [];
      const timeoutMs = params.timeoutMs ?? 30_000;
      const preview = previewPythonRun(dependencies.run, cwd, trust!, argv, timeoutMs);
      if (await confirm("Run local Python?", JSON.stringify({ python: preview.python, argv: preview.argv, timeoutMs: preview.timeoutMs })) !== "approved") {
        return present("cancelled", "未确认；未启动解释器。");
      }
      const result = await applyPythonRun(dependencies.run, cwd, preview, "approved", signal);
      const stateName: ToolPresentation<unknown>["state"] =
        result.code === 0 && !result.timedOut && !result.cancelled && !result.signal ? "ok" : "unknown";
      return present(stateName, `本地 Python 结束：退出 ${result.code}${result.timedOut ? "（超时）" : ""}${result.cancelled ? "（取消）" : ""}。`, result);
    }
    const preview = previewProvision(dependencies.run, cwd, trust);
    const blocked = preview.plan.items.filter(item => item.action === "blocked");
    if (blocked.length) throw new Error(`provisioning plan is blocked: ${blocked.map(item => `${item.path}: ${item.error ?? item.action}`).join("; ")}`);
    if (await confirm("Provision local resources?", JSON.stringify(preview.plan)) !== "approved") {
      return present("cancelled", "未确认；未写入资源。");
    }
    const result = applyProvision(dependencies.run, cwd, preview, "approved");
    return present("ok", "本地资源准备完成。", result);
  }

  if (params.action === "remote-sync") {
    if (!params.commonCommit) throw new Error("common commit required");
    if (params.all === true && params.remote !== undefined) {
      throw new Error("remote-sync accepts --remote or --all, not both");
    }
    const budget = budgetOf(params.budget);
    const syncOne = async (requestedRemote?: string) => {
      const config = operationSnapshot(dependencies.run, cwd).config;
      let pythonTrust;
      if (config.paths.some(rule => rule.mode === "shared-environment")) {
        const candidate = pythonCandidate(config);
        if (!candidate) throw new Error("configured Python interpreter required");
        if (await confirm("Trust local Python interpreter?", JSON.stringify({ python: candidate })) !== "approved") {
          throw new Error("local Python trust not confirmed");
        }
        pythonTrust = confirmPython(config, "approved");
      }
      const plan = previewRemoteSync(dependencies.run, cwd, {
        commonCommit: params.commonCommit!,
        ...(pythonTrust ? { pythonTrust } : {}),
        ...(requestedRemote === undefined ? {} : { remote: requestedRemote }),
      });
      if (previewOnly) return { remoteName: plan.remoteName, state: "preview" as const, plan };
      const adapter = pairedAdapter(plan.config, plan.remoteName);
      if (await confirm("Synchronize remote worktree?", JSON.stringify({
        remoteName: plan.remoteName,
        sha: plan.sha,
        commonCommit: plan.commonCommit,
        target: plan.target,
        expected: plan.expected,
      })) !== "approved") {
        throw new Error("synchronization not confirmed");
      }
      const trust = confirmRemoteSync(dependencies.run, cwd, plan, adapter, "approved", pythonTrust);
      verifyEnrollment(
        plan.config.remotes![plan.remoteName].host,
        posix.dirname(posix.dirname(plan.target)),
        resolveAdapterPath(plan.config),
      );
      const result = await applyRemoteSync(dependencies.run, cwd, plan, trust, {
        budget,
        ...(pythonTrust ? { pythonTrust } : {}),
        ...(signal ? { signal } : {}),
      });
      return { remoteName: plan.remoteName, state: result.state, result };
    };
    if (params.all === true) {
      const config = operationSnapshot(dependencies.run, cwd).config;
      if (!config.remotes) throw new Error("remote is unconfigured");
      const results: Record<string, unknown>[] = [];
      for (const remoteName of Object.keys(config.remotes)) {
        try {
          results.push(await syncOne(remoteName));
        } catch (error) {
          results.push({
            remoteName,
            state: "unknown",
            diagnostic: displayValue(error instanceof Error ? error.message : String(error)),
          });
        }
      }
      const states = results.map(entry => entry.state);
      const state: ToolPresentation<unknown>["state"] =
        previewOnly ? "preview"
          : states.length > 0 && states.every(value => value === "blocked") ? "blocked" : "unknown";
      return present(state,
        previewOnly ? "已生成全部远端同步预览；未连接远端、未写入。"
          : "远端同步已按远端逐项执行；每项状态见结果。",
        { preview: previewOnly, results });
    }
    const result = await syncOne(params.remote);
    if (previewOnly) return present("preview", "已生成远端同步预览；未连接远端、未写入。", result.plan);
    const synced = result as { remoteName: string; state: string; result: { stage: string; diagnostic: string } };
    const state: ToolPresentation<unknown>["state"] =
      synced.state === "blocked" ? "blocked" : "unknown";
    return present(state,
      `远端同步 ${displayValue(synced.remoteName)}：${displayValue(synced.result.stage)}；${displayValue(synced.result.diagnostic)}。`,
      synced.result);
  }

  if (params.action === "remote-preserve") {
    const budget = budgetOf(params.budget);
    const config = operationSnapshot(dependencies.run, cwd).config;
    const adapter = pairedAdapter(config, params.remote);
    const preview = await previewPreservation(dependencies.run, cwd, adapter, budget, "files", {
      ...(signal ? { signal } : {}),
      ...(params.remote === undefined ? {} : { remote: params.remote }),
    });
    if (preview.state !== "preview") {
      return present(preview.state, preview.diagnostic, preview);
    }
    if (previewOnly) return present("preview", "已生成远端保留预览；未移动或删除远端内容。", preview.plan);
    if (await confirm("Preserve exactly these remote runtime files?", JSON.stringify(preview.plan.preview)) !== "approved") {
      throw new Error("preservation not confirmed");
    }
    const result = await applyPreservation(dependencies.run, cwd, preview.plan, adapter, budget, "approved", signal ? { signal } : {});
    const state: ToolPresentation<unknown>["state"] =
      result.state === "preserved" ? "ok" : result.state === "blocked" ? "blocked" : "unknown";
    return present(state,
      result.state === "preserved" ? `已保留远端文件到 ${displayValue(result.report.destination)}。` : result.diagnostic,
      result);
  }

  if (params.action === "remote-resources" || params.action === "remote-python") {
    const budget = budgetOf(params.budget);
    const config = operationSnapshot(dependencies.run, cwd).config;
    const remoteName = resolveRemoteName(config, params.remote);
    if (remoteName === undefined) throw new Error("remote is unconfigured");
    const remote = config.remotes![remoteName];
    const adapter = pairedAdapter(config, remoteName);
    if (!remote?.syncedCommit) throw new Error("remote is not synchronized");
    let candidate = null;
    let pythonTrust;
    if (remote.python) {
      candidate = await previewRemotePythonIdentity(config, adapter, budget, {
        cwd: cwd,
        timeoutMs: budget.timeoutMs,
        ...(signal ? { signal } : {}),
        remote: remoteName,
      });
      if (await confirm("Trust remote Python?", JSON.stringify(candidate.identity)) !== "approved") {
        throw new Error("remote Python trust not confirmed");
      }
      pythonTrust = confirmRemotePythonIdentity(candidate, "approved");
    }
    const plan = await previewRemoteResources(dependencies.run, cwd, candidate, pythonTrust, adapter, budget, {
      ...(signal ? { signal } : {}),
      remote: remoteName,
    });
    if (params.action === "remote-python" && previewOnly) {
      return present("preview", "已生成远端资源预览与 Python 运行请求；未写入或启动。", {
        resources: plan,
        run: {
          cwd: remote.worktree,
          python: remote.python,
          argv: params.argv ?? [],
          budget,
          ...(params.outputMaxBytes === undefined ? {} : { outputMaxBytes: params.outputMaxBytes }),
        },
      });
    }
    if (previewOnly) return present("preview", "已生成远端资源预览；未应用。", plan);
    if (await confirm("Apply remote resource plan?", JSON.stringify(plan.report)) !== "approved") {
      throw new Error("remote resources not confirmed");
    }
    const applied = await applyRemoteResources(dependencies.run, cwd, plan, adapter, budget, "approved", signal ? { signal } : {});
    if (params.action === "remote-resources") return present("ok", "远端资源准备完成。", applied);
    if (!applied.verification) throw new Error("remote Python verification unavailable");
    const run = previewRemotePythonRun(config, applied.verification, params.argv ?? [], budget, params.outputMaxBytes);
    if (await confirm("Run remote Python?", JSON.stringify({
      python: remote.python,
      argv: run.argv,
      budget: run.budget,
      ...(run.outputMaxBytes === undefined ? {} : { outputMaxBytes: run.outputMaxBytes }),
    })) !== "approved") throw new Error("remote Python not confirmed");
    const result = await applyRemotePythonRun(dependencies.run, cwd, run, adapter, "approved", signal ? { signal } : {});
    const state: ToolPresentation<unknown>["state"] =
      result.state === "completed" && result.code === 0 ? "ok" : result.state === "blocked" ? "blocked" : "unknown";
    return present(state, `远端 Python：${displayValue(result.diagnostic)}${result.code === null ? "" : `（退出 ${result.code}）`}。`, result);
  }

  if (params.action === "remote-remove") {
    if (params.remote === undefined) {
      throw new Error("remote-remove requires an explicit --remote <name>");
    }
    const budget = params.budget === undefined ? DEFAULT_REMOVAL_BUDGET : budgetOf(params.budget);
    const config = operationSnapshot(dependencies.run, cwd).config;
    const adapter = pairedAdapter(config, params.remote);
    const preview = await previewRemoteCleanup(dependencies.run, cwd, adapter, {
      timeoutMs: budget.timeoutMs,
      ...(signal ? { signal } : {}),
      remoteName: params.remote,
    });
    if (previewOnly) {
      return present("preview", `已生成远端清理预览；保留 ${preview.preserved.length} 项；未删除。`, preview);
    }
    if (await confirm("Remove remote worktree?", JSON.stringify({
      target: preview.target,
      sha: preview.sha,
      preserved: preview.preserved,
      taskState: preview.taskState,
    })) !== "approved") throw new Error("remote removal not confirmed");
    const result = await applyRemoteCleanup(preview, adapter, "approved", {
      timeoutMs: budget.timeoutMs,
      ...(signal ? { signal } : {}),
    });
    return present(result.state === "removed" ? "ok" : "unknown",
      result.state === "removed" ? "远端工作区已移除。" : "远端移除结果未知；不要直接重试。", result);
  }

  if (params.action === "closeout") {
    if (!params.closeout?.targetBranch) throw new Error("closeout.targetBranch required");
    const snapshot = previewCloseout(dependencies.run, cwd, params.closeout.targetBranch);
    let observation;
    if (params.closeout.observeRemote && snapshot.config.remotes && !previewOnly) {
      if (!snapshot.report.local.targetSha) throw new Error("local target SHA unavailable");
      const adapter = pairedAdapter(snapshot.config);
      if (await confirm("Observe remote closeout (read only)?", JSON.stringify({
        target: snapshot.report.local.targetBranch,
        taskSha: snapshot.report.local.taskSha,
        targetSha: snapshot.report.local.targetSha,
      })) !== "approved") throw new Error("remote closeout observation not confirmed");
      observation = await observeCloseoutRemote(dependencies.run, snapshot, adapter, {
        timeoutMs: 20_000,
        ...(signal ? { signal } : {}),
      });
    }
    let record;
    if (params.closeout.recordPath) {
      const preview = previewCloseoutEvidence(snapshot, params.closeout.recordPath);
      if (previewOnly) {
        record = { path: preview.recordPath, markdown: preview.markdown, saved: false as const };
      } else {
        if (await confirm("Save closeout evidence?", preview.markdown) !== "approved") {
          throw new Error("closeout evidence not confirmed");
        }
        saveCloseoutEvidence(dependencies.run, preview, "approved");
        record = { path: preview.recordPath, saved: true as const };
      }
    }
    const remoteObservation = observation
      ? observation.state === "observed"
        ? `远端交付：${observation.sourceDelivery}；任务工作树：${observation.taskWorktree}。`
        : `远端观测：${observation.state}${observation.state === "unknown" || observation.state === "drift" ? `（${displayValue(observation.diagnostic)}）` : ""}。`
      : "远端未观测。";
    return present(snapshot.report.local.state === "unknown" || (observation !== undefined && observation.state !== "observed" && observation.state !== "not-configured") ? "unknown" : "ok",
      `${taskSummary(snapshot.report)} ${remoteObservation}${record ? ` 证据：${displayValue(record.path)}。` : ""}`,
      { report: snapshot.report, observation, record });
  }

  if (params.action === "remove") {
    let closeout: CurrentRemovalRequest["closeout"];
    if (params.closeout) {
      if (!params.closeout.targetBranch) throw new Error("remove closeout.targetBranch required");
      if (!params.closeout.recordPath) throw new Error("remove closeout.recordPath required");
      if (params.closeout.retainRemote !== true) throw new Error("paired removal requires retainRemote=true");
      closeout = {
        targetBranch: params.closeout.targetBranch,
        recordPath: params.closeout.recordPath,
        retainRemote: true as const,
      };
    }
    return await removeCurrentWorktree(dependencies.run, cwd, {
      ...(params.previewOnly === undefined ? {} : { previewOnly: params.previewOnly }),
      ...(closeout ? { closeout } : {}),
      pairedRunner: {
        previewPairedRemoval,
        applyPairedRemoval: (run, plan, approvals) =>
          applyPairedRemoval(run, plan as PairedRemovalPlan, approvals),
      },
    }, dependencies.confirm, current, signal);
  }

  throw new Error(`Unsupported worktree_runtime action: ${params.action}`);
}
