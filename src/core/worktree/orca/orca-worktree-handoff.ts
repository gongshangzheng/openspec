import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Confirmation } from "../platform/contracts.js";
import type { RunLocalCommand, WorktreeTarget } from "../platform/contracts.js";
import { selectWorktreeTarget, assertWorktreeTarget } from "../repository/targets.js";
import { runBoundedProcess } from "../platform/launch.js";
import { resolveOrcaSessionCli } from "./orca-worktree.js";
import { displayValue } from "../platform/display.js";

export const MAX_HANDOFF_LENGTH = 2000;
const SESSION_ID = /^(?:orca_session_id:)?([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/u;
const OPERATION_ID = /^[0-9]{1,20}-[a-f0-9]{32}$/u;
const REQUIRED = ["agent.launch.v2", "agent.launch.prompt-carry.v1", "agent.launch.surface.v1", "agent.launch.local-presentation.v1", "agent-session.structured.v1"];

export interface OrcaHandoffPlan {
  readonly source: WorktreeTarget;
  readonly target: WorktreeTarget;
  readonly cli: string;
  readonly runtime: string;
  readonly sourceSession: string;
  readonly sourceWorkspace: OrcaWorkspace;
  readonly targetWorkspace: OrcaWorkspace;
  readonly summary: string;
  readonly prompt: string;
}
interface OrcaWorkspace { readonly id: string; readonly repo: string; readonly instance: string }
export interface OrcaHandoffReceipt { readonly sessionId: string; readonly operationId?: string }
export interface OrcaHandoff {
  managed(): boolean;
  plan(cwd: string, target: WorktreeTarget, summary: string): OrcaHandoffPlan;
  start(cwd: string, plan: OrcaHandoffPlan, approval: Confirmation, signal?: AbortSignal): OrcaHandoffReceipt;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[\x00-\x1f\x7f]/u.test(value);
}
function sessionId(value: unknown): string | undefined {
  return typeof value === "string" ? SESSION_ID.exec(value)?.[1] : undefined;
}
function operation(value: unknown): string | undefined {
  return typeof value === "string" && OPERATION_ID.test(value) ? value : undefined;
}

export function createOrcaHandoff(run: RunLocalCommand, {
  env = process.env, resolveCli = resolveOrcaSessionCli, launch = runBoundedProcess,
}: {
  readonly env?: NodeJS.ProcessEnv;
  readonly resolveCli?: () => string;
  readonly launch?: typeof runBoundedProcess;
} = {}): OrcaHandoff {
  const managed = () => Boolean(env.ORCA_STRUCTURED_SESSION || env.ORCA_AGENT_SESSION_ID || env.ORCA_TERMINAL_HANDLE);

  function invoke(cli: string, cwd: string, args: readonly string[], timeoutMs = 8_000) {
    const result = launch(cli, [...args, "--environment", "local", "--json"], { cwd, timeoutMs, maxBuffer: 1024 * 1024 });
    let body: Record<string, unknown> | undefined;
    try { body = object(JSON.parse(result.stdout)); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    const payload = object(body?.result);
    if (result.code === 0 && body?.ok === true && payload) return payload;
    const error = object(body?.error);
    const data = object(error?.data);
    const id = operation(data?.operationId);
    const code = nonempty(error?.code) && /^[a-z_0-9]{1,80}$/u.test(error.code) ? ` (${error.code})` : "";
    // Orca may echo the request command (including the approved prompt) in an error.
    const detail = args[0] === "agent" && args[1] === "launch" ? "" : (typeof error?.message === "string" ? `: ${displayValue(error.message.slice(0, 300))}` : "");
    throw new Error(`Orca ${args[0]} ${args[1] ?? ""} failed${code}, exit ${result.code}${detail}${id ? `; operation ${id}` : ""}`);
  }

  function verifyChat(cli: string, cwd: string, id: string, worktreeId: string) {
    const shown = invoke(cli, cwd, ["agent", "show", `orca_session_id:${id}`]);
    const place = Array.isArray(shown.places) && shown.places.length === 1 ? object(shown.places[0]) : undefined;
    if (shown.kind !== "chat" || sessionId(shown.orcaSessionId) !== id || place?.hostId !== "local" ||
        place.agent !== "pi" || place.kind !== "chat" || sessionId(place.orcaSessionId) !== id || place.worktreeId !== worktreeId) {
      throw new Error("Cannot verify one local Orca Pi chat bound to the expected worktree.");
    }
  }

  function workspace(cli: string, cwd: string, target: WorktreeTarget): OrcaWorkspace {
    const payload = invoke(cli, cwd, ["worktree", "show", "--worktree", `path:${target.path}`]);
    const row = object(payload.worktree);
    if (!row || row.hostId !== "local" || row.isBare !== false || !nonempty(row.id) || !nonempty(row.repoId) ||
        !nonempty(row.instanceId) || !nonempty(row.path) || !isAbsolute(row.path) || realpathSync.native(row.path) !== target.path ||
        row.head !== target.record.head || row.branch !== (target.record.branch ? `refs/heads/${target.record.branch}` : "")) {
      throw new Error("Cannot verify the exact local Orca worktree against Git.");
    }
    return { id: row.id, repo: row.repoId, instance: row.instanceId };
  }

  function plan(cwd: string, target: WorktreeTarget, summary: string): OrcaHandoffPlan {
    const sourceSession = sessionId(env.ORCA_AGENT_SESSION_ID);
    if (env.ORCA_STRUCTURED_SESSION !== "1" || !sourceSession) {
      throw new Error("Worktree handoff requires a verified local Orca structured Pi chat; this Orca session is unsupported.");
    }
    const brief = summary.trim();
    if (!brief || brief.length > MAX_HANDOFF_LENGTH || /[\x00-\x08\x0b-\x1f\x7f]/u.test(brief)) {
      throw new Error(`Provide a plain-text task summary of at most ${MAX_HANDOFF_LENGTH} characters, without credentials or inherited approvals.`);
    }
    assertWorktreeTarget(run, cwd, target);
    if (target.path === target.source || target.record.locked || target.record.detached || !target.record.branch || !target.record.head) {
      throw new Error("Choose a different, unlocked Orca worktree with a verified Git branch and commit.");
    }
    const source = selectWorktreeTarget(run, cwd, target.source);
    const cli = resolveCli();
    const status = invoke(cli, cwd, ["status"]);
    const caller = object(status.caller);
    const runtime = object(status.runtime);
    if (object(status.target)?.kind !== "local" || caller?.live !== true || sessionId(caller.orcaSessionId) !== sourceSession ||
        runtime?.reachable !== true || !nonempty(runtime.runtimeId) || !Array.isArray(runtime.capabilities) ||
        !REQUIRED.every(item => (runtime.capabilities as unknown[]).includes(item))) {
      throw new Error("Cannot verify the live local Orca caller and required structured launch capabilities.");
    }
    const sourceWorkspace = workspace(cli, cwd, source);
    verifyChat(cli, cwd, sourceSession, sourceWorkspace.id);
    const targetWorkspace = workspace(cli, cwd, target);
    if (targetWorkspace.repo !== sourceWorkspace.repo || targetWorkspace.id === sourceWorkspace.id) {
      throw new Error("Source and target must be distinct Orca worktrees in the same registered repository.");
    }
    const prompt = [
      "Continue the task outlined below in this new chat. First verify your target checkout and Git commit.",
      `Target: ${target.path} · ${target.record.branch} · ${target.record.head}`,
      "Uncommitted changes were not transferred. Reassess the OpenSpec workspace before writing a proposal. Do not inherit any approval from the prior chat; verify your authorization before gated actions.",
      "", "Task handoff summary:", brief,
    ].join("\n");
    return { source, target, cli, runtime: runtime.runtimeId, sourceSession, sourceWorkspace, targetWorkspace, summary: brief, prompt };
  }

  const issued = new WeakMap<OrcaHandoffPlan, string>();
  return {
    managed,
    plan(cwd, target, summary) {
      const preview = plan(cwd, target, summary);
      issued.set(preview, JSON.stringify(preview));
      return preview;
    },
    start(cwd, approved, approval, signal) {
      signal?.throwIfAborted();
      const original = issued.get(approved);
      if (approval !== "approved" || !original || JSON.stringify(approved) !== original) throw new Error("A fresh, unchanged explicit Orca handoff approval is required.");
      issued.delete(approved);
      if (JSON.stringify(plan(cwd, approved.target, approved.summary)) !== original) {
        throw new Error("Orca session or worktree changed after approval; no handoff was sent.");
      }
      signal?.throwIfAborted();
      let operationId: string | undefined;
      try {
        const result = invoke(approved.cli, cwd, ["agent", "launch", "--agent", "pi", "--surface", "chat", "--worktree",
          `id:${approved.targetWorkspace.id}`, "--prompt", approved.prompt, "--focus"], 45_000);
        operationId = operation(result.operationId);
        const outcome = object(result.outcome);
        const delivery = object(result.prompt);
        const id = sessionId(outcome?.sessionId);
        if (result.worktreeId !== approved.targetWorkspace.id || outcome?.kind !== "structured" || !nonempty(outcome.handle) || !id ||
            id === approved.sourceSession || delivery?.outcome !== "journaled" || !nonempty(delivery.messageId)) {
          throw new Error("Orca did not verify a new structured chat and a journaled summary in the approved target.");
        }
        verifyChat(approved.cli, cwd, id, approved.targetWorkspace.id);
        assertWorktreeTarget(run, cwd, approved.target);
        return { sessionId: id, ...(operationId ? { operationId } : {}) };
      } catch (error) {
        throw new Error(`${error instanceof Error ? error.message : String(error)}${operationId ? ` Operation: ${operationId}.` : ""} A chat may already exist; inspect Orca before retrying. No second launch was attempted.`, { cause: error });
      }
    },
  };
}
