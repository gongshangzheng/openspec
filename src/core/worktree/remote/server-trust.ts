import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import * as nodePath from "node:path";
import type { Confirmation } from "../platform/contracts.js";
import type { CommandResult } from "../platform/contracts.js";
import { assertPrivateDirectory } from "../platform/paths.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import { createSshHostPin, readEnrolledHostKey } from "./ssh-pin.js";
import {
  adapterIdentity,
  consumeAdapterPreview,
  PACKAGED_ADAPTER,
  type AdapterAuthorization,
  type AdapterIdentity,
} from "./adapter.js";

export interface ServerObservation {
  readonly alias: string;
  readonly hostname: string;
  readonly port: number;
  readonly user: string;
  /** SHA256 fingerprint reported by the authenticated OpenSSH connection itself. */
  readonly hostKey: string;
  /** Canonical absolute POSIX root returned by the remote bootstrap. */
  readonly root: string;
  readonly availableBytes: number;
}

export type ServerIdentity = Omit<ServerObservation, "availableBytes">;

export interface ServerBaseline {
  readonly version: 1;
  readonly server: ServerIdentity;
  readonly adapter: AdapterIdentity;
  readonly protocol: 1;
  readonly capabilities: readonly string[];
}

export interface EnrollmentCandidate {
  readonly server: ServerObservation;
  readonly adapter: AdapterIdentity;
  readonly protocol: 1;
  readonly capabilities: readonly string[];
}

export interface SshRunOptions {
  readonly timeoutMs: number;
  readonly maxBuffer: number;
  readonly input?: string;
}

/** Test seam only; production runs the local OpenSSH client. */
export type RunSsh = (argv: readonly string[], options: SshRunOptions) => CommandResult;

const SSH_TIMEOUT_MS = 10_000;
const SSH_MAX_BUFFER = 65_536;
const ADAPTER_TIMEOUT_MS = 10_000;
const ADAPTER_MAX_BUFFER = 65_536;
const STATE_DIRECTORY = "openspec-worktree";
const SERVERS_DIRECTORY = "servers";
const SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const HOST_KEY = /^debug1: Server host key: \S+ (SHA256:[A-Za-z0-9+/=]+)\r?$/gmu;
const SSH_FAILURES = [
  "Host key verification failed",
  "Permission denied (publickey)",
  "Permission denied",
  "Connection refused",
  "Connection timed out",
  "Connection reset",
  "Connection closed",
  "Could not resolve hostname",
  "No route to host",
  "Network is unreachable",
] as const;

const ROOT_BOOTSTRAP =
  "import json,os,sys\n" +
  'r=json.load(sys.stdin)["root"]\n' +
  "p=os.path.realpath(r)\n" +
  'if not os.path.isdir(p): raise ValueError("root unavailable")\n' +
  "s=os.statvfs(p)\n" +
  'print(json.dumps({"root":p,"availableBytes":s.f_bavail*s.f_frsize}))';

const candidates = new WeakMap<EnrollmentCandidate, string>();

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function assertAlias(alias: string): void {
  if (!SSH_ALIAS.test(alias)) throw new Error("invalid SSH alias");
}

function assertRemoteRoot(root: string): void {
  if (!nodePath.posix.isAbsolute(root) || /[\x00-\x1f\x7f]/u.test(root)) {
    throw new Error("absolute remote root required");
  }
}

function boundedSshFailure(stderr: string): string {
  return SSH_FAILURES.find(reason => stderr.includes(reason)) ?? "SSH command failed";
}

/** Run one local OpenSSH query with a fixed timeout and output bound. */
export const runSsh: RunSsh = (argv, options) => {
  const result = spawnSync("ssh", [...argv], {
    input: options.input,
    encoding: "utf8",
    timeout: options.timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: options.maxBuffer,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    env: { ...process.env, LC_ALL: "C" },
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") throw new Error(`SSH timed out after ${options.timeoutMs}ms`, { cause: result.error });
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new Error("SSH output exceeded its bound", { cause: result.error });
    }
    throw new Error(`SSH could not start: ${result.error.message}`, { cause: result.error });
  }
  if (result.signal) throw new Error(`SSH terminated by signal ${result.signal}`);
  if (result.status === null) throw new Error("SSH did not return an exit code");
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

function runAdapter(executable: string, argv: readonly string[], input: string): CommandResult {
  const result = spawnSync(executable, [...argv], {
    input,
    encoding: "utf8",
    timeout: ADAPTER_TIMEOUT_MS,
    killSignal: "SIGKILL",
    maxBuffer: ADAPTER_MAX_BUFFER,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    env: { ...process.env, LC_ALL: "C" },
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") throw new Error("adapter probe timed out");
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("adapter probe output exceeded its bound");
    throw new Error(`adapter probe could not start: ${result.error.message}`, { cause: result.error });
  }
  if (result.signal) throw new Error(`adapter probe terminated by signal ${result.signal}`);
  if (result.status === null) throw new Error("adapter probe did not return an exit code");
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * Observe one SSH host through the authenticated connection itself. OpenSSH validates
 * known_hosts with `StrictHostKeyChecking=yes`, and the fingerprint is read from the
 * verbose log of that same connection; a failed connection never yields a baseline.
 */
export function observeServer(
  alias: string,
  root: string,
  options: { readonly run?: RunSsh; readonly pinned?: ServerIdentity } = {},
): ServerObservation {
  assertWorktreePlatformCapability("remote-enrollment");
  assertAlias(alias);
  assertRemoteRoot(root);
  const run = options.run ?? runSsh;
  const config = run(["-G", alias], { timeoutMs: SSH_TIMEOUT_MS, maxBuffer: SSH_MAX_BUFFER });
  if (config.code !== 0) throw new Error(`SSH configuration unavailable: ${boundedSshFailure(config.stderr)}`);
  const setting = (name: string): string => {
    const match = config.stdout.match(new RegExp(`^${name} (.+)$`, "mu"));
    if (!match) throw new Error(`SSH ${name} unavailable`);
    return match[1];
  };

  const script = ROOT_BOOTSTRAP.replace(/'/gu, "'\\''");
  if (options.pinned && (options.pinned.alias !== alias || options.pinned.root !== root)) {
    throw new Error("SSH observation target does not match enrollment");
  }
  const pin = options.pinned && !options.run ? createSshHostPin(options.pinned) : undefined;
  let result: CommandResult;
  try {
    result = run(
    pin ? ["-v", ...pin.options, alias, `python3 -c '${script}'`] : [
      "-v",
      "-T",
      "-o",
      "ControlMaster=no",
      "-o",
      "ControlPath=none",
      "-o",
      "ClearAllForwardings=yes",
      "-o",
      "ForwardAgent=no",
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "ConnectTimeout=5",
      alias,
      `python3 -c '${script}'`,
    ],
    { timeoutMs: SSH_TIMEOUT_MS, maxBuffer: SSH_MAX_BUFFER, input: JSON.stringify({ root }) },
    );
  } finally { pin?.cleanup(); }
  if (result.code !== 0) throw new Error(`SSH observation failed: ${boundedSshFailure(result.stderr)}`);
  const hostKeys = [...result.stderr.matchAll(HOST_KEY)];
  if (hostKeys.length !== 1) throw new Error("authenticated SSH host key unavailable or ambiguous");
  const hostKey = hostKeys[0][1];

  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error("invalid bootstrap response", { cause: error });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid bootstrap response");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(",") !== "availableBytes,root") {
    throw new Error("invalid bootstrap response");
  }
  if (
    typeof record.root !== "string" ||
    !nodePath.posix.isAbsolute(record.root) ||
    nodePath.posix.normalize(record.root) !== record.root ||
    /[\x00-\x1f\x7f]/u.test(record.root)
  ) {
    throw new Error("invalid bootstrap response");
  }
  if (!Number.isSafeInteger(record.availableBytes) || (record.availableBytes as number) < 0) {
    throw new Error("invalid bootstrap response");
  }

  const port = Number(setting("port"));
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("invalid SSH port");
  const hostname = setting("hostname");
  const user = setting("user");
  if (!hostname || /[\x00-\x1f\x7f]/u.test(hostname) || !user || /[\x00-\x1f\x7f]/u.test(user)) {
    throw new Error("invalid SSH identity");
  }
  return {
    alias,
    hostname,
    port,
    user,
    hostKey,
    root: record.root,
    availableBytes: record.availableBytes as number,
  };
}

function stable(server: ServerObservation): ServerIdentity {
  const { availableBytes: _availableBytes, ...identity } = server;
  return identity;
}

function capability(name: unknown): name is string {
  return typeof name === "string" && /^[a-z0-9-]+$/u.test(name);
}

/**
 * Run the adapter's read-only capability probe only after its preview was approved.
 * The adapter identity is rechecked after the probe so a changed file cannot be enrolled.
 */
export function probeEnrollment(
  server: ServerObservation,
  adapterPath: string,
  authorization: AdapterAuthorization,
  confirmation: Confirmation,
): EnrollmentCandidate {
  assertWorktreePlatformCapability("remote-enrollment");
  const adapter = consumeAdapterPreview(authorization, adapterPath, confirmation);
  const result = runAdapter(
    adapter.path,
    ["capabilities-v1"],
    JSON.stringify({ version: 1, server: { alias: server.alias, root: server.root } }),
  );
  if (result.code !== 0) throw new Error("adapter capability probe failed");
  let response: unknown;
  try {
    response = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error("invalid capability response", { cause: error });
  }
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new Error("invalid capability response");
  }
  const record = response as Record<string, unknown>;
  if (
    record.version !== 1 ||
    !Array.isArray(record.capabilities) ||
    record.capabilities.length === 0 ||
    !record.capabilities.every(capability)
  ) {
    throw new Error("invalid capability response");
  }
  if (JSON.stringify(adapterIdentity(adapterPath)) !== JSON.stringify(adapter)) {
    throw new Error("adapter changed during probe");
  }
  const candidate: EnrollmentCandidate = {
    server,
    adapter,
    protocol: 1,
    capabilities: [...new Set(record.capabilities)].sort(),
  };
  candidates.set(candidate, sha256(JSON.stringify(candidate)));
  return candidate;
}

function assertPrivateFile(file: string): void {
  const stat = lstatSync(file);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === "function" && stat.uid !== process.getuid())
  ) {
    throw new Error("unsafe server baseline");
  }
}

function existingPrivateDirectory(directory: string): void {
  lstatSync(directory);
  assertPrivateDirectory(directory);
}

function stateDirectory(agentDir: string, create: boolean): string {
  if (!nodePath.isAbsolute(agentDir) || /[\x00-\x1f\x7f]/u.test(agentDir)) {
    throw new Error("absolute agent directory required");
  }
  const stateRoot = nodePath.join(agentDir, STATE_DIRECTORY);
  const servers = nodePath.join(stateRoot, SERVERS_DIRECTORY);
  if (!create) {
    existingPrivateDirectory(stateRoot);
    existingPrivateDirectory(servers);
    return servers;
  }
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  assertPrivateDirectory(stateRoot);
  try {
    mkdirSync(servers, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  assertPrivateDirectory(servers);
  return servers;
}

function baselineFilename(directory: string, alias: string): string {
  return nodePath.join(directory, `${sha256(alias)}.json`);
}

function validBaseline(value: unknown, alias: string): value is ServerBaseline {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const baseline = value as Partial<ServerBaseline>;
  if (baseline.version !== 1 || baseline.protocol !== 1) return false;
  if (!baseline.server || typeof baseline.server !== "object" || !baseline.adapter || typeof baseline.adapter !== "object") {
    return false;
  }
  if (!Array.isArray(baseline.capabilities) || baseline.capabilities.length === 0) return false;
  if (!baseline.capabilities.every(item => typeof item === "string")) return false;
  const server = baseline.server as ServerIdentity;
  if (server.alias !== alias) return false;
  for (const key of ["hostname", "user", "hostKey", "root"] as const) {
    const field = server[key];
    if (typeof field !== "string" || !field || /[\x00-\x1f\x7f]/u.test(field)) return false;
  }
  if (!Number.isInteger(server.port) || server.port < 1 || server.port > 65_535) return false;
  if (!nodePath.posix.isAbsolute(server.root)) return false;
  if (typeof baseline.adapter.path !== "string" || !nodePath.isAbsolute(baseline.adapter.path)) return false;
  if (typeof baseline.adapter.digest !== "string" || !/^[a-f0-9]{64}$/u.test(baseline.adapter.digest)) return false;
  return true;
}

/** Persist one confirmed enrollment. A changed baseline requires its explicit old snapshot. */
export function saveEnrollment(
  agentDir: string,
  candidate: EnrollmentCandidate,
  confirmation: Confirmation,
  expectedSnapshot?: string,
  options: { readonly run?: RunSsh } = {},
): ServerBaseline {
  assertWorktreePlatformCapability("remote-enrollment");
  if (confirmation !== "approved" || candidates.get(candidate) !== sha256(JSON.stringify(candidate))) {
    throw new Error("enrollment not confirmed or changed");
  }
  if (JSON.stringify(adapterIdentity(candidate.adapter.path)) !== JSON.stringify(candidate.adapter)) {
    throw new Error("adapter identity changed");
  }
  const server = observeServer(candidate.server.alias, candidate.server.root, { ...options, pinned: stable(candidate.server) });
  if (JSON.stringify(stable(server)) !== JSON.stringify(stable(candidate.server))) {
    throw new Error("server identity changed");
  }

  const directory = stateDirectory(agentDir, true);
  const file = baselineFilename(directory, server.alias);
  const lock = `${file}.lock`;
  let lockFd: number;
  try {
    lockFd = openSync(lock, "wx", 0o600);
  } catch (error) {
    throw new Error("server enrollment locked", { cause: error });
  }
  let temporary: string | undefined;
  const assertPreviousBaseline = () => {
    if (expectedSnapshot !== undefined) {
      if (readEnrollment(agentDir, server.alias).snapshot !== expectedSnapshot) {
        throw new Error("server baseline changed since preview");
      }
    } else {
      try {
        lstatSync(file);
        throw new Error("server baseline already exists");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  };
  try {
    assertPreviousBaseline();
    const current = observeServer(server.alias, server.root, { ...options, pinned: stable(candidate.server) });
    if (
      JSON.stringify(stable(current)) !== JSON.stringify(stable(candidate.server)) ||
      JSON.stringify(adapterIdentity(candidate.adapter.path)) !== JSON.stringify(candidate.adapter)
    ) {
      throw new Error("server or adapter changed before save");
    }

    const baseline: ServerBaseline = {
      version: 1,
      server: stable(server),
      adapter: candidate.adapter,
      protocol: 1,
      capabilities: [...candidate.capabilities],
    };
    assertPreviousBaseline();
    const tempPath = nodePath.join(directory, `.${randomUUID()}.tmp`);
    writeFileSync(tempPath, JSON.stringify(baseline), { flag: "wx", mode: 0o600 });
    temporary = tempPath;
    renameSync(temporary, file);
    temporary = undefined;
    candidates.delete(candidate);
    return baseline;
  } finally {
    try { if (temporary) unlinkSync(temporary); }
    finally { try { closeSync(lockFd); } finally { unlinkSync(lock); } }
  }
}

export function hasEnrollment(agentDir: string, alias: string): boolean {
  try {
    const directory = stateDirectory(agentDir, false);
    lstatSync(baselineFilename(directory, alias));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function readEnrollment(
  agentDir: string,
  alias: string,
): { readonly baseline: ServerBaseline; readonly snapshot: string } {
  const file = baselineFilename(stateDirectory(agentDir, false), alias);
  assertPrivateFile(file);
  const text = readFileSync(file, "utf8");
  let baseline: unknown;
  try {
    baseline = JSON.parse(text);
  } catch (error) {
    throw new Error("invalid server baseline", { cause: error });
  }
  if (!validBaseline(baseline, alias)) throw new Error("invalid server baseline");
  return { baseline, snapshot: sha256(text) };
}

/** Re-observe the host and adapter before any remote use; a mismatch requires re-enrollment. */
export function verifyEnrollment(
  agentDir: string,
  alias: string,
  root: string,
  adapterPath: string,
  options: { readonly run?: RunSsh } = {},
): ServerBaseline {
  assertWorktreePlatformCapability("remote-enrollment");
  const { baseline } = readEnrollment(agentDir, alias);
  const now = observeServer(alias, root, { ...options, pinned: baseline.server });
  if (
    JSON.stringify(stable(now)) !== JSON.stringify(baseline.server) ||
    JSON.stringify(adapterIdentity(adapterPath)) !== JSON.stringify(baseline.adapter)
  ) {
    throw new Error("server or adapter identity changed; reenrollment required");
  }
  return baseline;
}

const enrolledAdapters = new WeakMap<AdapterIdentity, {
  agentDir: string; alias: string; snapshot: string; baseline: ServerBaseline; key: string;
}>();

/** Bind this operation to a previously approved, private enrollment record. */
export function enrolledAdapter(
  agentDir: string,
  alias: string,
  root: string,
  path: string,
  readKey: (server: ServerIdentity) => string = readEnrolledHostKey,
): AdapterIdentity {
  assertWorktreePlatformCapability("remote-enrollment");
  const { baseline, snapshot } = readEnrollment(agentDir, alias);
  const adapter = Object.freeze(adapterIdentity(path));
  // A custom executable can ignore the pin. Only the packaged transport is supported
  // in production; local fixture code may inject a key reader and trusted stand-in.
  if (readKey === readEnrolledHostKey && adapter.path !== adapterIdentity(PACKAGED_ADAPTER).path) {
    throw new Error("This adapter has no verified pinned SSH transport");
  }
  if (baseline.server.root !== root || adapter.path !== baseline.adapter.path || adapter.digest !== baseline.adapter.digest) {
    throw new Error("The paired target or adapter does not match the approved enrollment");
  }
  enrolledAdapters.set(adapter, { agentDir, alias, baseline, snapshot, key: readKey(baseline.server) });
  return adapter;
}

/** Make a short-lived pin for the actual connection, never for a sibling probe only. */
export function assertEnrolledAdapter(adapter: AdapterIdentity, target?: { alias: string; root: string }): void {
  resolveEnrollment(adapter, target);
}

function resolveEnrollment(adapter: AdapterIdentity, target?: { alias: string; root: string }) {
  const record = enrolledAdapters.get(adapter);
  if (!record) throw new Error("Remote operation requires an enrolled adapter");
  const { baseline, snapshot } = readEnrollment(record.agentDir, record.alias);
  if (snapshot !== record.snapshot) throw new Error("SSH enrollment changed before operation");
  if (target && (target.alias !== baseline.server.alias || target.root !== baseline.server.root)) {
    throw new Error("Remote operation target does not match the approved enrollment");
  }
  const now = adapterIdentity(adapter.path);
  if (now.path !== baseline.adapter.path || now.digest !== baseline.adapter.digest) throw new Error("adapter identity changed");
  return { server: baseline.server, key: record.key };
}

export function enrolledSshPin(adapter: AdapterIdentity, target?: { alias: string; root: string }) {
  const { server, key } = resolveEnrollment(adapter, target);
  return createSshHostPin(server, key);
}
