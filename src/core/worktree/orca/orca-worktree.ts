import { createHash } from "node:crypto";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Confirmation } from "../platform/contracts.js";
import type { CommandResult, RunLocalCommand } from "../platform/contracts.js";
import { branchForWorktreeName, type CreatedWorktree } from "../local/create.js";
import { commonDirectory, currentRoot, listCheckouts } from "../repository/checkouts.js";
import { gitText, runGit } from "../repository/git.js";
import { selectWorktreeTarget } from "../repository/targets.js";
import { runBoundedProcess } from "../platform/launch.js";
import { displayValue } from "../platform/display.js";

export type WorktreeBackend = "git" | "orca";

export interface OrcaSetupObservation {
  readonly state: "unconfirmed";
  readonly warnings: readonly string[];
}

export interface OrcaCreatedWorktree extends CreatedWorktree {
  readonly setup: OrcaSetupObservation;
}

export interface OrcaWorktreePlan {
  readonly name: string;
  readonly branch: string;
  readonly startCommit: string;
  readonly checkout: string;
  readonly repository: string;
  readonly repoRoot: string;
  readonly repoId: string;
  readonly cli: string;
  readonly hookSettingsFingerprint: string;
}

export interface OrcaWorktrees {
  plan(cwd: string, name: string): OrcaWorktreePlan;
  create(cwd: string, plan: OrcaWorktreePlan, confirmation: Confirmation, signal?: AbortSignal): OrcaCreatedWorktree;
}

export function resolveOrcaSessionCli(): string {
  if (process.platform !== "darwin") throw new Error("The Orca worktree integration is supported only on macOS.");
  const cli = process.env.ORCA_CLI_COMMAND;
  if (!cli || !isAbsolute(cli) || cli.includes("\0")) {
    throw new Error("The Orca worktree integration requires an absolute ORCA_CLI_COMMAND from this session.");
  }
  const path = realpathSync.native(cli);
  if (!statSync(path).isFile()) throw new Error("ORCA_CLI_COMMAND must resolve to a regular executable file.");
  accessSync(path, constants.X_OK);
  return path;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function diagnostic(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  return displayValue(value.trim().slice(0, 450));
}

function readReply(result: CommandResult): Record<string, unknown> {
  let body: Record<string, unknown> | undefined;
  try {
    body = record(JSON.parse(result.stdout));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const payload = record(body?.result);
  if (result.code !== 0 || body?.ok !== true || !payload) {
    const detail = diagnostic(record(body?.error)?.message) ?? diagnostic(result.stderr);
    throw new Error(`Orca command failed (exit ${result.code}): ${detail ?? "no valid success reply"}`);
  }
  return payload;
}

export function formatOrcaSetup(setup: OrcaSetupObservation): string {
  const status = "Orca setup 结果未确认；请在 Orca 查看 setup 输出。";
  return setup.warnings.length ? `${status}\nOrca 警告：${setup.warnings.join("；")}` : status;
}

export function createOrcaWorktrees(run: RunLocalCommand, {
  resolveCli = resolveOrcaSessionCli,
  launch = runBoundedProcess,
}: {
  readonly resolveCli?: () => string;
  readonly launch?: typeof runBoundedProcess;
} = {}): OrcaWorktrees {
  const invoke = (cli: string, cwd: string, argv: readonly string[], timeoutMs: number) =>
    readReply(launch(cli, [...argv, "--environment", "local", "--json"], { cwd, timeoutMs, maxBuffer: 1024 * 1024 }));

  const plan = (cwd: string, name: string): OrcaWorktreePlan => {
    const branch = branchForWorktreeName(name);
    const checkout = currentRoot(run, cwd);
    const repository = commonDirectory(run, checkout);
    const [main] = listCheckouts(run, checkout);
    if (main.bare) throw new Error("Cannot create an Orca worktree for a bare repository.");
    const repoRoot = realpathSync.native(main.path);
    const ref = runGit(run, checkout, ["show-ref", "--exists", `refs/heads/${branch}`]);
    if (ref.code === 0) throw new Error(`Branch ${branch} already exists; Orca may rename it. Use the existing Git flow instead.`);
    if (ref.code !== 2) throw new Error(`Cannot verify branch availability: ${diagnostic(ref.stderr) ?? `Git exited ${ref.code}`}`);
    const startCommit = gitText(run, checkout, ["rev-parse", "--verify", "HEAD^{commit}"]);
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(startCommit)) throw new Error("Cannot verify the exact starting commit.");

    const cli = resolveCli();
    const payload = invoke(cli, checkout, ["repo", "show", "--repo", `path:${repoRoot}`], 5_000);
    const repo = record(payload.repo);
    if (!repo || repo.kind !== "git" || typeof repo.id !== "string" || !repo.id.trim() ||
        typeof repo.path !== "string" || !isAbsolute(repo.path) || realpathSync.native(repo.path) !== repoRoot ||
        commonDirectory(run, repoRoot) !== repository) {
      throw new Error("Orca did not return the registered local Git repository for this checkout.");
    }
    // Detect local setup configuration drift without displaying or storing the command.
    const hookSettingsFingerprint = createHash("sha256").update(JSON.stringify(repo.hookSettings ?? null)).digest("hex");
    return { name, branch, startCommit, checkout, repository, repoRoot, repoId: repo.id, cli, hookSettingsFingerprint };
  };

  return {
    plan,
    create(cwd, approved, confirmation, signal) {
      signal?.throwIfAborted();
      if (confirmation !== "approved") throw new Error(`Confirmation ${confirmation}; Orca worktree not created.`);
      if (JSON.stringify(plan(cwd, approved.name)) !== JSON.stringify(approved)) {
        throw new Error("Orca worktree creation plan changed during confirmation; reassess before retrying.");
      }
      signal?.throwIfAborted();
      try {
        const payload = invoke(approved.cli, approved.checkout, [
          "worktree", "create", "--repo", `id:${approved.repoId}`, "--name", approved.name, "--no-parent",
          "--branch", approved.branch, "--base-branch", approved.startCommit, "--setup", "inherit",
        ], 60_000);
        const response = record(payload.worktree);
        if (!response || response.repoId !== approved.repoId || response.branch !== `refs/heads/${approved.branch}` ||
            response.head !== approved.startCommit || typeof response.path !== "string" || !isAbsolute(response.path)) {
          throw new Error("Orca returned an unexpected worktree repository, path, branch or commit.");
        }
        const target = selectWorktreeTarget(run, approved.checkout, approved.branch);
        if (target.record.main || target.record.locked || target.record.detached || target.path === approved.checkout ||
            target.repository !== approved.repository || target.path !== realpathSync.native(response.path) ||
            target.record.head !== approved.startCommit ||
            gitText(run, target.path, ["symbolic-ref", "--quiet", "HEAD"]) !== `refs/heads/${approved.branch}` ||
            gitText(run, target.path, ["rev-parse", "--verify", "HEAD^{commit}"]) !== approved.startCommit) {
          throw new Error("The Orca checkout did not pass independent Git verification.");
        }
        const warnings = [payload.warning, ...(Array.isArray(payload.warnings) ? payload.warnings.slice(0, 4).map(
          value => typeof value === "string" ? value : record(value)?.message,
        ) : [])].map(diagnostic).filter((message): message is string => message !== undefined);
        return {
          root: target.path,
          branch: approved.branch,
          startCommit: approved.startCommit,
          setup: { state: "unconfirmed", warnings: [...new Set(warnings)] },
        };
      } catch (error) {
        throw new Error(
          `${error instanceof Error ? error.message : String(error)} Check Orca and Git before retrying; a checkout may already exist. No automatic retry or cleanup was attempted.`,
          { cause: error },
        );
      }
    },
  };
}
