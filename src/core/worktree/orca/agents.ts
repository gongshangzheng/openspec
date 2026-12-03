import type { RunLocalCommand } from "../platform/contracts.js";
import { runBoundedProcess } from "../platform/launch.js";
import { commonDirectory, currentRoot } from "../repository/checkouts.js";
import { createOrcaAgentObserver } from "./orca-agent-observer.js";
import { displayValue } from "../platform/display.js";

export type AgentRelation = "same-worktree" | "other-worktree" | "other-repository" | "unknown";

export interface AgentEntry {
  readonly address: string;
  readonly agent: string;
  readonly status: string;
  readonly cwd: string | null;
  readonly relation: AgentRelation;
  readonly self: "yes" | "no" | "unknown";
  readonly error?: string;
}

/**
 * Counts are source-local. A combined report has no aggregate agent count:
 * only its `sources` describe observed entries and coverage.
 */
export interface AgentObservation {
  readonly state: "observed" | "partial" | "unknown";
  readonly observedAt: string;
  readonly source: "Herdr" | "Orca" | "none" | "combined";
  readonly sources?: readonly AgentObservation[];
  readonly coverage: string;
  readonly sameWorktree: number;
  readonly otherWorktree: number;
  readonly entries: readonly AgentEntry[];
  readonly error?: string;
}

export interface AgentObserver {
  observe(cwd: string, selfAddress?: string): AgentObservation;
}

const HERDR_COVERAGE =
  "Herdr live terminals only; excludes other sources, remote agents and terminals without an identifiable agent; visibility or status does not prove whether another assistant is writing";

// Herdr reports a terminal's agent as the product name; Antigravity appears as
// both "antigravity" and its CLI name "agy", so both must be classifiable or the
// whole observation degrades to partial.
const KNOWN_AGENTS = new Set([
  "pi",
  "claude",
  "codex",
  "gemini",
  "opencode",
  "agy",
  "antigravity",
]);
const SHELLS = new Set(["zsh", "bash", "fish", "sh"]);

function unknown(error: string, source: AgentObservation["source"] = "Herdr"): AgentObservation {
  return {
    state: "unknown",
    observedAt: new Date().toISOString(),
    source,
    coverage: source === "Herdr" ? HERDR_COVERAGE : "Agent visibility is not proof of writer absence.",
    sameWorktree: 0,
    otherWorktree: 0,
    entries: [],
    error,
  };
}

function query(launch: typeof runBoundedProcess, argv: readonly string[], cwd: string, timeoutMs = 3_000): unknown {
  const result = launch("hc", argv, {
    cwd,
    timeoutMs,
    maxBuffer: 262_144,
  });
  if (result.code !== 0) throw new Error(`Herdr exited with code ${result.code}`);
  return JSON.parse(result.stdout) as unknown;
}

/**
 * Optional Pi-side Herdr adapter. It runs only when a trusted preflight or an
 * explicit `worktree_runtime action=agents` request asks for visible agents, and
 * reports unavailable or partial observation instead of an empty peer list.
 */
interface OptionalAgentObserver {
  observe(cwd: string, selfAddress?: string): AgentObservation | undefined;
}

function observeHerdr(run: RunLocalCommand, launch: typeof runBoundedProcess): OptionalAgentObserver {
  return {
    observe(cwd, selfAddress) {
      let list: unknown;
      try {
        list = query(launch, ["ls", "--json"], cwd);
      } catch (error) {
        const cause = error instanceof Error ? error.cause as NodeJS.ErrnoException | undefined : undefined;
        if (cause?.code === "ENOENT" && cause.syscall?.includes("spawn")) return undefined;
        return unknown(`Herdr unavailable: ${error instanceof Error ? error.message : String(error)}`);
      }
      let current: { root: string; common: string };
      try {
        const root = currentRoot(run, cwd);
        current = { root, common: commonDirectory(run, root) };
      } catch (error) {
        return unknown(`current worktree unknown: ${error instanceof Error ? error.message : String(error)}`);
      }
      const terminals = list && typeof list === "object" && !Array.isArray(list)
        ? (list as Record<string, unknown>).terminals
        : undefined;
      if (!Array.isArray(terminals)) return unknown("invalid Herdr list");

      const entries: AgentEntry[] = [];
      const deadline = Date.now() + 3_000;
      let partial = terminals.length > 64;
      for (const item of terminals.slice(0, 64)) {
        if (Date.now() >= deadline) { partial = true; break; }
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          partial = true;
          continue;
        }
        const record = item as Record<string, unknown>;
        if (typeof record.address !== "string") { partial = true; continue; }
        // Herdr names remote terminals <machine>/t…; never ask its router for those details.
        if (/^[^/]+\/t[0-9a-z]+$/u.test(record.address)) continue;
        if (!/^t[0-9a-z]+$/u.test(record.address) || typeof record.agent !== "string") {
          partial = true;
          continue;
        }
        if (SHELLS.has(record.agent)) continue;
        if (!KNOWN_AGENTS.has(record.agent)) {
          partial = true;
          continue;
        }
        const entry: AgentEntry = {
          address: record.address,
          agent: record.agent,
          status: typeof record.status === "string" ? record.status : "unknown",
          cwd: null,
          relation: "unknown",
          self: selfAddress === undefined ? "unknown" : selfAddress === record.address ? "yes" : "no",
        };
        try {
          const detail = query(launch, ["get", record.address, "--json"], cwd, Math.max(1, deadline - Date.now()));
          const foreground = detail && typeof detail === "object" && !Array.isArray(detail)
            ? (detail as Record<string, unknown>).foreground
            : undefined;
          const entryCwd = foreground && typeof foreground === "object" && !Array.isArray(foreground)
            ? (foreground as Record<string, unknown>).cwd
            : undefined;
          if (typeof entryCwd !== "string") throw new Error("foreground cwd unavailable");
          const root = currentRoot(run, entryCwd);
          const common = commonDirectory(run, entryCwd);
          entries.push({
            ...entry,
            cwd: root,
            relation: root === current.root ? "same-worktree"
              : common === current.common ? "other-worktree" : "other-repository",
          });
        } catch (error) {
          partial = true;
          entries.push({ ...entry, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return {
        state: partial ? "partial" : "observed",
        observedAt: new Date().toISOString(),
        source: "Herdr",
        coverage: HERDR_COVERAGE,
        sameWorktree: entries.filter(entry => entry.relation === "same-worktree" && entry.self !== "yes").length,
        otherWorktree: entries.filter(entry => entry.relation === "other-worktree").length,
        entries,
      };
    },
  };
}

export function createJointAgentObserver(run: RunLocalCommand, {
  herdr = observeHerdr(run, runBoundedProcess), orca = createOrcaAgentObserver(run),
}: { readonly herdr?: OptionalAgentObserver; readonly orca?: OptionalAgentObserver } = {}): AgentObserver {
  return {
    observe(cwd, selfAddress) {
      const collect = (label: "Herdr" | "Orca", observer: OptionalAgentObserver, own?: string) => {
        try { return observer.observe(cwd, own); }
        catch { return unknown(`${label} 查询失败。`, label); }
      };
      const sources = [collect("Herdr", herdr, selfAddress), collect("Orca", orca)].filter(source => source !== undefined);
      if (sources.length === 0) return unknown("没有可观测的本机来源", "none");
      if (sources.length === 1) return sources[0];
      return {
        source: "combined", sources, observedAt: new Date().toISOString(),
        state: sources.every(source => source.state === "observed") ? "observed"
          : sources.every(source => source.state === "unknown") ? "unknown" : "partial",
        coverage: "Reported independently; the same agent may appear in multiple sources.",
        sameWorktree: 0, otherWorktree: 0, entries: [],
      };
    },
  };
}

/**
 * Peer entries live on each source, never on the combined object: the combined
 * report drops entries so the same agent appearing in Herdr and Orca is not
 * counted twice. Every caller that needs "who else is in this checkout" must
 * therefore read the sources.
 */
export function collectSameWorktreePeers(
  observation: AgentObservation
): Array<AgentEntry & { readonly source: string }> {
  const sources = observation.source === "combined" ? observation.sources ?? [] : [observation];
  return sources.flatMap((source) =>
    source.entries
      .filter((entry) => entry.relation === "same-worktree" && entry.self !== "yes")
      .map((entry) => ({ ...entry, source: source.source }))
  );
}

/** Shared phrasing for explicit and automatic preflight and for `worktree_runtime agents`. */
export function formatAgentObservation(observation: AgentObservation): string {
  if (observation.source === "none") return "可见 agent 观测不可用；这不等于没有其他助手";
  const lines = (observation.sources ?? [observation]).map(source => {
    if (source.state === "unknown") return `${source.source}：未知${source.error ? `（${displayValue(source.error.slice(0, 250))}）` : ""}`;
    return `${source.source}：同工作区 ${source.sameWorktree} / 其他工作区 ${source.otherWorktree}${source.state === "partial" ? "（部分覆盖）" : ""}`;
  });
  const prefix = observation.state === "unknown" ? "可见 agent 观测不可用" : observation.state === "partial" ? "可见 agent 观测部分可用" : "可见 agent 观测可用";
  const limit = observation.state === "unknown" ? "这不等于没有其他助手" : "不覆盖远端或未上报会话，不能证明无人写入";
  return `${prefix}（${lines.join("；")}）；${lines.length > 1 ? "各来源可能重复，不合计；" : ""}${limit}`;
}
