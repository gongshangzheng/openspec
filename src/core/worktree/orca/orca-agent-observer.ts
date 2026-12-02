import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { RunLocalCommand } from "../platform/contracts.js";
import { commonDirectory, currentRoot, listCheckouts } from "../repository/checkouts.js";
import { runBoundedProcess } from "../platform/launch.js";
import type { AgentEntry } from "./agents.js";
import { resolveOrcaSessionCli } from "./orca-worktree.js";

const WORKSPACE_LIMIT = 100;
const AGENT_LIMIT = 200;
const SESSION_ID = /^(?:orca_session_id:)?([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/u;
const COVERAGE = "仅覆盖本机 Orca 返回且可关联到 Git 的聊天和终端；不含远端或未上报会话。";

export interface OrcaAgentObservation {
  readonly source: "Orca";
  readonly state: "observed" | "partial" | "unknown";
  readonly observedAt: string;
  readonly coverage: string;
  readonly sameWorktree: number;
  readonly otherWorktree: number;
  readonly entries: readonly AgentEntry[];
  readonly error?: string;
}

const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const safe = (value: unknown): value is string => typeof value === "string" && value.length > 0 && !/[\x00-\x1f\x7f]/u.test(value);
const session = (value: unknown) => typeof value === "string" ? SESSION_ID.exec(value)?.[1] : undefined;

/** Missing session configuration is omitted; configured but broken sources remain visible. */
export function createOrcaAgentObserver(run: RunLocalCommand, {
  env = process.env, resolveCli = resolveOrcaSessionCli, launch = runBoundedProcess, platform = process.platform,
  macLauncher = "/Applications/Orca.app/Contents/Resources/bin/orca",
}: {
  readonly env?: NodeJS.ProcessEnv;
  readonly resolveCli?: () => string;
  readonly launch?: typeof runBoundedProcess;
  readonly platform?: NodeJS.Platform;
  readonly macLauncher?: string;
} = {}) {
  const summary = (state: OrcaAgentObservation["state"], entries: readonly AgentEntry[], error?: string): OrcaAgentObservation => ({
    source: "Orca", state, observedAt: new Date().toISOString(), coverage: COVERAGE,
    sameWorktree: entries.filter(entry => entry.relation === "same-worktree" && entry.self !== "yes").length,
    otherWorktree: entries.filter(entry => entry.relation === "other-worktree").length,
    entries, ...(error ? { error } : {}),
  });
  return {
    observe(cwd: string): OrcaAgentObservation | undefined {
      const configured = Boolean(env.ORCA_CLI_COMMAND || env.ORCA_STRUCTURED_SESSION || env.ORCA_TERMINAL_HANDLE || env.ORCA_AGENT_SESSION_ID);
      if (!configured) {
        // Orca isn't necessarily the caller. Use the documented macOS launcher when installed.
        if (platform !== "darwin") return undefined;
        try { lstatSync(macLauncher); }
        catch (error) {
          return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : summary("unknown", [], "无法核实本机 Orca 安装。");
        }
      }
      try {
        const root = currentRoot(run, cwd);
        const repository = commonDirectory(run, root);
        const checkouts = new Set(listCheckouts(run, root).filter(row => !row.bare && !row.prunable).map(row => row.path));
        const cli = configured ? resolveCli() : macLauncher;
        const call = (args: string[]) => {
          const result = launch(cli, [...args, "--environment", "local", "--json"], { cwd: root, timeoutMs: 3_000, maxBuffer: 1024 * 1024 });
          if (result.code !== 0) throw new Error("Orca query failed");
          const body = record(JSON.parse(result.stdout));
          const value = record(body?.result);
          if (body?.ok !== true || !value) throw new Error("Invalid Orca query reply");
          return value;
        };
        const agents = call(["agent", "list"]);
        const worktrees = call(["worktree", "list", "--limit", String(WORKSPACE_LIMIT)]);
        if (!Array.isArray(agents.agents) || !Array.isArray(worktrees.worktrees)) throw new Error("Invalid Orca list");
        const covered = (value: Record<string, unknown>) => {
          const scope = record(value.hostScope);
          return Array.isArray(scope?.hostIds) && scope.hostIds.includes("local") && Array.isArray(scope.omittedHostIds) && !scope.omittedHostIds.includes("local");
        };
        if (!covered(agents) || !covered(worktrees)) return summary("unknown", [], "Orca 列表未能核实本机覆盖。");
        let partial = agents.truncated !== false || worktrees.truncated !== false || agents.agents.length > AGENT_LIMIT || worktrees.worktrees.length > WORKSPACE_LIMIT;
        const map = new Map<string, string | null>();
        for (const raw of worktrees.worktrees.slice(0, WORKSPACE_LIMIT)) {
          const row = record(raw);
          if (!safe(row?.hostId)) { partial = true; continue; }
          if (row.hostId !== "local") continue;
          if (!safe(row.id) || !safe(row.path) || !isAbsolute(row.path)) { partial = true; continue; }
          if (map.has(row.id)) { map.set(row.id, null); partial = true; continue; }
          map.set(row.id, row.path);
        }
        const own = session(env.ORCA_AGENT_SESSION_ID);
        const identities = new Map<string, { path: string; relation: AgentEntry["relation"] } | null>();
        const seen = new Set<string>();
        const entries: AgentEntry[] = [];
        for (const raw of agents.agents.slice(0, AGENT_LIMIT)) {
          const row = record(raw);
          if (!safe(row?.hostId)) { partial = true; continue; }
          if (row.hostId !== "local") continue;
          const id = session(row.orcaSessionId);
          const workspace = safe(row.worktreeId) ? map.get(row.worktreeId) : undefined;
          if (!id || !workspace || seen.has(id)) { partial = true; continue; }
          seen.add(id);
          if (!identities.has(workspace)) {
            try {
              const path = realpathSync.native(workspace);
              const otherRepository = commonDirectory(run, path);
              if (currentRoot(run, path) !== path) throw new Error("Not a checkout root");
              const local = otherRepository === repository;
              if (local && !checkouts.has(workspace) && !checkouts.has(path)) throw new Error("Not Git-registered");
              identities.set(workspace, { path, relation: path === root ? "same-worktree" : local ? "other-worktree" : "other-repository" });
            } catch { identities.set(workspace, null); }
          }
          const identity = identities.get(workspace);
          if (!identity) { partial = true; continue; }
          const name = typeof row.agent === "string" && /^[a-z0-9_-]{1,64}$/u.test(row.agent) ? row.agent : "unknown";
          const state = typeof row.state === "string" && /^[a-z_-]{1,32}$/u.test(row.state) ? row.state : "unknown";
          entries.push({ address: `orca_session_id:${id}`, agent: name, status: state, cwd: identity.path,
            relation: identity.relation, self: own ? own === id ? "yes" : "no" : "unknown" });
        }
        return summary(partial ? "partial" : "observed", entries);
      } catch (error) {
        return summary("unknown", [], (error as NodeJS.ErrnoException).code === "ENOENT" ? "已配置的 Orca CLI 不可用。" : "Orca 本机只读查询失败或回执不可核实。");
      }
    },
  };
}
