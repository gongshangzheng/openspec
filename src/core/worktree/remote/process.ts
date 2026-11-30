import { spawn } from "node:child_process";
import * as nodePath from "node:path";
import type { AdapterIdentity } from "./adapter.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import { enrolledSshPin } from "./server-trust.js";
import { SSH_PIN_ENV } from "./ssh-pin.js";

export interface AdapterProcessOptions {
  /** Short label used in failure diagnostics, e.g. `adapter protocol failed (observe)`. */
  readonly label: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly signal?: AbortSignal;
  /** Called once the child exists so the caller can register or cancel its process group. */
  readonly onSpawn?: (pid: number) => void;
  /** Recheck the caller's configuration snapshot immediately before the spawn. */
  readonly assertCurrent?: () => void;
  /** Allowlist one bounded transport diagnostic drawn from the child's stderr. */
  readonly failureDetail?: (stderr: string) => string;
}

export interface AdapterProcessReply {
  readonly stdout: string;
  readonly stderr: string;
}

const MAX_STDERR_BYTES = 4_096;

function boundedMessage(options: AdapterProcessOptions, reason: string, code: number | null, stderr: string): string {
  const detail = options.failureDetail?.(stderr) ?? "";
  return [options.label, reason, `exit code ${code ?? "unavailable"}`, detail].filter(Boolean).join("; ");
}

/**
 * Run exactly one bounded adapter exchange with argv and stdin, then return its
 * output. The child gets its own process group; a timeout, cancellation, output
 * bound, signal or failed start refuses and never reports a partial result.
 */
export async function runAdapterProcess(
  adapter: AdapterIdentity,
  argv: readonly string[],
  input: string,
  options: AdapterProcessOptions,
): Promise<AdapterProcessReply> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  if (!nodePath.isAbsolute(adapter.path)) throw new Error("adapter path must be absolute");
  if (!nodePath.isAbsolute(options.cwd) || /[\x00-\x1f\x7f]/u.test(options.cwd)) {
    throw new Error("adapter working directory must be absolute");
  }
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 2_147_483_647) {
    throw new Error("invalid adapter timeout");
  }
  if (!Number.isSafeInteger(options.maxOutputBytes) || options.maxOutputBytes < 1) {
    throw new Error("invalid adapter output bound");
  }
  options.assertCurrent?.();
  if (options.signal?.aborted) throw new Error(`${options.label}; cancelled; remote state unknown`);

  const pin = enrolledSshPin(adapter);
  try { return await new Promise<AdapterProcessReply>((resolve, reject) => {
    const child = spawn(adapter.path, [...argv], {
      env: { ...process.env, [SSH_PIN_ENV]: pin.env },
      cwd: options.cwd,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    const output: Buffer[] = [];
    let stderr = "";
    let received = 0;
    let reason = "";

    const stop = (why: string): void => {
      if (reason) return;
      reason = why;
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") reason = "adapter termination failed; remote state unknown";
      }
    };
    const timer = setTimeout(() => stop("adapter timeout; remote state unknown"), options.timeoutMs);
    const abort = (): void => stop("cancelled; remote state unknown");
    options.signal?.addEventListener("abort", abort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received > options.maxOutputBytes) stop("adapter output too large");
      else output.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received > options.maxOutputBytes) stop("adapter output too large");
      else stderr = (stderr + chunk.toString("utf8")).slice(-MAX_STDERR_BYTES);
    });
    child.stdin.on("error", () => stop("adapter input failed"));
    child.on("spawn", () => {
      if (child.pid === undefined) return;
      try {
        options.onSpawn?.(child.pid);
      } catch (error) {
        stop(error instanceof Error ? error.message : String(error));
      }
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      reason = `adapter start failed: ${error.code ?? error.name}`;
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (reason) {
        reject(new Error(`${options.label}; ${reason}; ${signal ? `signal ${signal}` : `exit code ${code ?? "unavailable"}`}`));
        return;
      }
      if (code !== 0) {
        reject(new Error(boundedMessage(options, "adapter refused", code, stderr)));
        return;
      }
      try {
        resolve({ stdout: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(output)), stderr });
      } catch (error) { reject(new Error(`${options.label}; invalid UTF-8 response`, { cause: error })); }
    });
    // The guarded runner uses stdin EOF to detect that the controller disappeared.
    if (argv.length === 1 && argv[0] === "run") child.stdin.write(`${input}\n`);
    else child.stdin.end(input);
  }); } finally { pin.cleanup(); }
}
