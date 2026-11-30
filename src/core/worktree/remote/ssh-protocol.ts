import { spawn } from "node:child_process";
import * as nodePath from "node:path";
import { SSH_GIT_BOOTSTRAP } from "./bootstrap.js";
import { inheritedSshPin } from "./ssh-pin.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import {
  validateObservationReply,
  validateObserveRequest,
  validateRemoteState,
  validateRemoteStateRequest,
  validateSyncRequest,
  validateObservation,
  type GitObservation,
  type RemoteState,
  type RemoteStateRequest,
  type RemoteWriteRequest,
  type ObserveRequest,
} from "./protocol.js";

/** Any `git-protocol-v1` payload the packaged adapter may receive. */
export type AdapterGitRequest = ObserveRequest | RemoteStateRequest | RemoteWriteRequest;

export interface SshGitOptions {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  /** Test seam: an absolute path to a transport stand-in speaking the OpenSSH argv contract. */
  readonly transport?: string;
}

const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const OUTPUT_LIMIT = 65_536;
const STDERR_LIMIT = 4_096;

/**
 * Validate one adapter request before it reaches the SSH transport. Every action
 * shares the same path and identity contract, so a request cannot borrow the
 * identity of a different checkout.
 */
export function validateAdapterGitRequest(request: AdapterGitRequest): void {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("invalid Git observation protocol");
  }
  switch (request.action) {
    case "observe":
      validateObserveRequest(request);
      return;
    case "state":
      validateRemoteStateRequest(request);
      return;
    case "checkout":
    case "config-write":
    case "config-verify":
      validateSyncRequest(request);
      return;
    default:
      throw new Error("invalid Git observation protocol");
  }
}

function assertAlias(alias: string): void {
  if (!ALIAS.test(alias)) throw new Error("invalid SSH alias");
}

function failureDetail(stderr: string): string {
  const reasons = [
    "existing target changed",
    "target missing",
    "target state changed",
    "remote configuration baseline mismatch",
    "remote configuration identity mismatch",
    "HEAD changed",
    "Host key verification failed",
    "Permission denied",
    "Connection refused",
    "Connection timed out",
    "Could not resolve hostname",
    "Connection reset",
    "index.lock",
    "would be overwritten by checkout",
  ] as const;
  const nested = stderr.match(
    /SSH Git (?:observe|state|checkout|config-write|config-verify) failed: (?:exit code \d{1,3}|signal SIG[A-Z]{1,12})/u,
  );
  const git = stderr.match(/\bgit (?:checkout|worktree|rev-parse|merge-base|status|ls-files) exit code -?\d{1,3}\b/u);
  const timeout = stderr.match(/\b(?:remote Git|SSH transport) timed out\b/u);
  const reason = reasons.find(item => stderr.includes(item));
  return [nested?.[0], git?.[0], timeout?.[0], reason].filter(Boolean).join("; ");
}

/**
 * Execute one fixed `git-protocol-v1` request over the authenticated SSH alias.
 * The remote program is a fixed bootstrap that receives only base64 JSON, never
 * path data as code, and replies with one bounded JSON object.
 */
export async function sshGitProtocol(
  alias: string,
  request: AdapterGitRequest,
  options: SshGitOptions,
): Promise<GitObservation | RemoteState> {
  assertWorktreePlatformCapability("remote-guarded-execution");
  assertAlias(alias);
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 2_147_483_647) {
    throw new Error("invalid transport timeout");
  }
  const transport = options.transport ?? "ssh";
  const sshOptions = inheritedSshPin(alias);
  if (options.transport !== undefined && !nodePath.isAbsolute(options.transport)) {
    throw new Error("transport override must be absolute");
  }
  validateAdapterGitRequest(request);
  if (options.signal?.aborted) throw new Error("cancelled; remote state unknown");

  const encoded = Buffer.from(JSON.stringify(request)).toString("base64");
  // The bootstrap is compiled locally and shipped as the SSH command; request data is a quoted literal.
  const payload = SSH_GIT_BOOTSTRAP.replace(
    "r=json.loads(base64.b64decode(sys.stdin.readline(),validate=True))",
    `r=json.loads(base64.b64decode('${encoded}',validate=True))`,
  );
  const reply = await new Promise<string>((resolve, reject) => {
    const child = spawn(transport, [...sshOptions, alias, "python3 -"], {
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
      shell: false,
      windowsHide: true,
    });
    let output = "";
    let stderr = "";
    let size = 0;
    let reason = "";
    const stop = (why: string): void => {
      if (reason) return;
      reason = why;
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") reason = "transport termination failed";
      }
    };
    const timer = setTimeout(() => stop("transport timeout; remote state unknown"), options.timeoutMs);
    const abort = (): void => stop("cancelled; remote state unknown");
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > OUTPUT_LIMIT) stop("transport output too large");
      else output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > OUTPUT_LIMIT) stop("transport output too large");
      else stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_LIMIT);
    });
    child.stdin.on("error", () => stop("transport input failed"));
    child.on("error", () => {
      reason = "transport not started";
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (reason || code !== 0 || signal) {
        reject(
          new Error(
            [
              `SSH Git ${request.action} failed: ${signal ? `signal ${signal}` : `exit code ${code ?? "unavailable"}`}`,
              reason,
              failureDetail(stderr),
            ]
              .filter(Boolean)
              .join("; "),
          ),
        );
        return;
      }
      resolve(output);
    });
    child.stdin.end(payload);
  });

  let value: unknown;
  try {
    value = JSON.parse(reply);
  } catch {
    throw new Error("invalid transport response");
  }
  if (request.action === "state") return validateRemoteState(request, value);
  return validateObservationReply(request, value);
}

/**
 * Fixed bootstrap for the remote POSIX side of `git-protocol-v1`, shared by the
 * packaged adapter. Request data is appended as a quoted base64 literal, so path
 * text never becomes code on the remote host.
 */
export { SSH_GIT_BOOTSTRAP } from "./bootstrap.js";
