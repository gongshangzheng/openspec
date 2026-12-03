#!/usr/bin/env node
// Packaged resource adapter. It is the only process the core starts for remote work:
// every action runs a fixed helper over the authenticated SSH alias and answers with
// one bounded JSON object. It never evaluates request data as code.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { join, resolve, sep } from "node:path";
import { sshGitProtocol } from "../ssh-protocol.js";
import { inheritedSshPin } from "../ssh-pin.js";

const MAX = 65536;
const CAPABILITIES = [
  "git-protocol-v1",
  "remote-resources-v1",
  "preserve-runtime-v1",
  "observe-progress-v1",
  "closeout-v1",
  "check",
  "run",
];

async function input(line = false) {
  const parts = [];
  let size = 0;
  // Keep stdin open after the first run request; EOF is a separate cancellation signal.
  for await (const chunk of process.stdin.iterator({ destroyOnReturn: false })) {
    const end = line ? chunk.indexOf(10) : -1;
    const part = end === -1 ? chunk : chunk.subarray(0, end);
    size += part.length;
    if (size > MAX) throw new Error("request too large");
    parts.push(part);
    if (end !== -1) return Buffer.concat(parts).toString("utf8");
  }
  return Buffer.concat(parts).toString("utf8");
}

const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function gitValue(cwd, args) {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 10000 });
  if (result.error || result.status !== 0) return null;
  return result.stdout.trimEnd();
}

function canonicalWorktreePath(root) {
  let resolved = realpathSync(root);
  if (process.platform === "win32") {
    resolved = resolved.replace(/^([A-Za-z]):/u, (_match, drive) => `${drive.toUpperCase()}:`);
  }
  return resolved.split(sep).join("/");
}

/** Resolve the local worktree root and common dir, then the shared configuration store file. */
function localStore() {
  const cwd = process.cwd();
  const top = gitValue(cwd, ["rev-parse", "--show-toplevel"]);
  const commonValue = gitValue(cwd, ["rev-parse", "--git-common-dir"]);
  if (!top || !commonValue) return null;
  const root = realpathSync(top);
  const common = realpathSync(resolve(root, commonValue));
  const digest = createHash("sha256").update(canonicalWorktreePath(root)).digest("hex");
  return { root, common, store: join(common, "openspec", "worktrees", `${digest}.json`) };
}

function readStore(store) {
  let stat;
  try {
    stat = lstatSync(store);
  } catch (error) {
    throw new Error("cannot read worktree configuration store", { cause: error });
  }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("worktree configuration store must be a regular file");
  try {
    return JSON.parse(readFileSync(store, "utf8"));
  } catch (error) {
    throw new Error("cannot read worktree configuration store", { cause: error });
  }
}

function resolveRemoteName(config, requested) {
  const remotes = config?.remotes && typeof config.remotes === "object" ? config.remotes : null;
  if (!remotes || Object.keys(remotes).length === 0) throw new Error("configured remotes required");
  if (requested !== undefined) {
    if (typeof requested !== "string" || !Object.hasOwn(remotes, requested)) throw new Error("configured remote not found");
    return requested;
  }
  const name = config.defaultRemote ?? (Object.keys(remotes).length === 1 ? Object.keys(remotes)[0] : undefined);
  if (typeof name !== "string" || !Object.hasOwn(remotes, name)) {
    throw new Error("multiple remotes configured; select one explicitly");
  }
  return name;
}

function remoteFromConfig(config, requested, expectedHost) {
  let name;
  if (requested === undefined && expectedHost !== undefined) {
    const remotes = config?.remotes && typeof config.remotes === "object" ? config.remotes : {};
    const matches = Object.keys(remotes).filter(candidate => remotes[candidate]?.host === expectedHost);
    name = matches.length === 1 ? matches[0] : resolveRemoteName(config, undefined);
  } else {
    name = resolveRemoteName(config, requested);
  }
  const host = config.remotes[name]?.host;
  if (typeof host !== "string" || !ALIAS.test(host)) throw new Error("configured SSH alias required");
  return { host, config, remoteName: name };
}

function explicitHost(request) {
  const value = request?.context?.host ?? request?.host;
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !ALIAS.test(value)) throw new Error("configured SSH alias required");
  return value;
}

/** Read the selected named remote from the shared store; temp cleanup supplies explicit context. */
function remoteConfig(request) {
  const explicit = explicitHost(request);
  const location = localStore();
  if (location) {
    const config = readStore(location.store);
    const resolved = remoteFromConfig(config, request?.remote, explicit);
    if (explicit !== undefined && explicit !== resolved.host) {
      throw new Error("explicit remote host does not match worktree configuration");
    }
    return resolved;
  }
  if (explicit !== undefined) return { host: explicit, config: null, remoteName: request?.remote };
  if (request?.config && typeof request.config === "object") return remoteFromConfig(request.config, request?.remote);
  throw new Error("cannot read worktree configuration");
}

/** Run one fixed Python helper over SSH with request data on stdin. */
function remotePython(host, source, request, timeoutMs, maxBuffer) {
  const encoded = Buffer.from(source).toString("base64");
  return spawnSync(
    "ssh",
    [...inheritedSshPin(host), host, `python3 -c "import base64;exec(base64.b64decode('${encoded}'))"`],
    { input: JSON.stringify(request), encoding: "utf8", timeout: timeoutMs, maxBuffer },
  );
}

/** Print a helper reply and exit 0 when it is JSON, so the core can classify refusals. */
function printReply(output) {
  let value;
  try {
    value = JSON.parse(output);
  } catch {
    throw new Error("invalid helper response");
  }
  process.stdout.write(JSON.stringify(value));
}

const GPU_SOURCE = readFileSync(new URL("./gpu.py", import.meta.url), "utf8");
const GPU_BOOTSTRAP = `import sys, types\ngpu = types.ModuleType('gpu')\nexec(${JSON.stringify(GPU_SOURCE)}, gpu.__dict__)\nsys.modules['gpu'] = gpu\n`;
const CAPACITY_PROBE = GPU_BOOTSTRAP + readFileSync(new URL("./capacity-probe.py", import.meta.url), "utf8");
const RUNNER = GPU_BOOTSTRAP + readFileSync(new URL("./bounded-runner.py", import.meta.url), "utf8");
const RESOURCES = readFileSync(new URL("./remote-resources.py", import.meta.url), "utf8");
const PRESERVE = readFileSync(new URL("./preserve-runtime.py", import.meta.url), "utf8");
const OBSERVE = readFileSync(new URL("./observe-progress.py", import.meta.url), "utf8");
const CLOSEOUT = readFileSync(new URL("./closeout-probe.py", import.meta.url), "utf8");

function capacity(host, request, onDevice) {
  if (request?.action !== "check" || typeof request.cwd !== "string" || !request.cwd.startsWith("/") || !request.budget) {
    throw new Error("invalid capacity request");
  }
  const result = remotePython(host, CAPACITY_PROBE, request, Math.min(request.budget.timeoutMs, 15000), MAX);
  if (result.error || result.status !== 0 || result.signal) {
    const stage = result.stderr?.match(/^capacity (disk|cpu|memory|process|gpu): ([A-Za-z0-9_ -]{1,160})$/m)?.[0];
    throw new Error(stage ?? `capacity SSH: ${result.error?.code ?? result.signal ?? `exit code ${result.status}`}`);
  }
  let value;
  try {
    value = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error("invalid capacity response", { cause: error });
  }
  const processes = value?.processes;
  if (
    value?.version !== 1 ||
    !Number.isFinite(value.diskAvailable) ||
    !Number.isFinite(value.memoryAvailable) ||
    !Number.isFinite(value.cpus) ||
    !Number.isFinite(value.load) ||
    !processes ||
    ![processes.related, processes.unverified, processes.outOfScope].every(Number.isInteger)
  ) {
    throw new Error("invalid capacity response");
  }
  const multi = request.budget.gpus !== undefined;
  if (multi || request.budget.gpu) {
    const budgets = multi ? request.budget.gpus : [request.budget.gpu];
    const devices = multi ? value.gpus : [value.gpu].filter(Boolean);
    if (!Array.isArray(budgets) || !budgets.length || !Array.isArray(devices) || devices.length !== budgets.length) {
      throw new Error("invalid GPU capacity response");
    }
    const identities = devices.map((gpu, index) => {
      const budget = budgets[index];
      if (
        !gpu ||
        typeof gpu.uuid !== "string" ||
        !/^GPU-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(gpu.uuid) ||
        typeof gpu.index !== "string" ||
        !/^(0|[1-9]\d*)$/.test(gpu.index) ||
        ![gpu.index, gpu.uuid].includes(budget.device) ||
        !Number.isSafeInteger(gpu.freeBytes) ||
        !Number.isSafeInteger(gpu.totalBytes) ||
        gpu.freeBytes < 0 ||
        gpu.totalBytes <= 0 ||
        gpu.freeBytes > gpu.totalBytes ||
        gpu.sufficient !== (gpu.freeBytes >= budget.memoryBytes)
      ) {
        throw new Error("invalid GPU capacity response");
      }
      return { uuid: gpu.uuid, index: gpu.index };
    });
    if (new Set(identities.map(device => device.uuid)).size !== devices.length) {
      throw new Error("duplicate physical GPU requested");
    }
    if (devices.some(device => !device.sufficient)) return "blocked";
    onDevice?.(multi ? identities : identities[0]);
  } else if (value.gpu !== undefined || value.gpus !== undefined) {
    throw new Error("unexpected GPU capacity response");
  }
  if (
    value.diskAvailable < request.budget.diskBytes ||
    value.memoryAvailable < request.budget.rssBytes ||
    value.cpus < request.budget.cpu ||
    processes.related > 0
  ) {
    return "blocked";
  }
  // Coverage is the SSH user's processes only; other users' processes are reported, not claimed idle.
  console.error(`process coverage: ${processes.outOfScope} other-user processes not inspected`);
  return processes.unverified > 0 ? "unknown" : "ready";
}

function run(host, request) {
  if (request?.action !== "run" || typeof request.python !== "string" || !request.budget) {
    throw new Error("invalid run request");
  }
  if (request.budget.gpu || request.budget.gpus) {
    let device;
    const state = capacity(host, { ...request, action: "check" }, gpu => {
      device = gpu;
    });
    if (state !== "ready") throw new Error(`GPU launch capacity ${state}`);
    if (request.gpuIdentity && JSON.stringify(request.gpuIdentity) !== JSON.stringify(device)) {
      throw new Error("GPU identity changed before launch");
    }
    request = { ...request, gpuIdentity: device };
  }
  const encoded = Buffer.from(RUNNER).toString("base64");
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", [...inheritedSshPin(host), host, `python3 -c "import base64;exec(base64.b64decode('${encoded}'))"`], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    let size = 0;
    const stop = () => child.kill("SIGKILL");
    const lostController = () => child.stdin.end();
    process.stdin.once("end", lostController);
    process.stdin.resume();
    if (process.stdin.readableEnded) lostController();
    const timer = setTimeout(stop, request.budget.timeoutMs);
    const take = (chunk, sink) => {
      size += chunk.length;
      if (size > MAX) stop();
      else sink(chunk);
    };
    child.stdout.on("data", chunk => take(chunk, value => { out += value; }));
    child.stderr.on("data", chunk => take(chunk, value => { err += value; }));
    child.on("error", reject);
    child.stdin.on("error", stop);
    // stdin stays open so the remote runner can stop the task if this process disappears.
    child.stdin.write(`${JSON.stringify(request)}\n`);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      process.stdin.removeListener("end", lostController);
      process.stdin.destroy();
      if (code !== 0 || signal) reject(new Error(`remote run failed; state unknown: ${err.slice(-500)}`));
      else resolve(out);
    });
  });
}

try {
  const action = process.argv[2];
  const raw = await input(action === "run");
  if (action === "capabilities-v1") {
    process.stdout.write(JSON.stringify({ version: 1, capabilities: CAPABILITIES }));
  } else if (action === "git-protocol-v1") {
    const request = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    const { host } = remoteConfig(request);
    const reply = await sshGitProtocol(host, request, { timeoutMs: 30000 });
    process.stdout.write(
      JSON.stringify(request.action === "state" ? { version: 1, ...reply } : { version: 1, observation: reply }),
    );
  } else if (action === "remote-resources-v1") {
    const request = JSON.parse(raw);
    const { host } = remoteConfig(request);
    if (!["identity", "preview", "apply", "remove-preview", "remove-apply"].includes(request.action))
      throw new Error("invalid resource action");
    const result = remotePython(host, RESOURCES, request, 30000, MAX);
    if (result.error || result.signal) throw new Error("resource transport failed; state unknown");
    printReply(result.stdout);
  } else if (action === "preserve-runtime-v1") {
    const request = JSON.parse(raw);
    const { host } = remoteConfig(request);
    const result = remotePython(host, PRESERVE, request, 45000, 1024 * 1024);
    if (result.error || result.signal) throw new Error("preservation transport failed; state unknown");
    printReply(result.stdout);
  } else if (action === "observe-progress-v1") {
    const request = JSON.parse(raw);
    const { host } = remoteConfig(request);
    if (request.version !== 1) throw new Error("invalid observation request");
    const result = remotePython(host, OBSERVE, request, 20000, 16384);
    if (result.error || result.signal) throw new Error("progress observation failed; state unknown");
    printReply(result.stdout);
  } else if (action === "closeout-v1") {
    const request = JSON.parse(raw);
    const { host } = remoteConfig(request);
    if (request.version !== 1 || request.host !== host) throw new Error("invalid closeout request");
    const result = remotePython(host, CLOSEOUT, request, 20000, MAX);
    if (result.error || result.signal || result.status !== 0) throw new Error("closeout observation unavailable");
    printReply(result.stdout);
  } else if (action === "run") {
    const request = JSON.parse(raw);
    const { host } = remoteConfig(request);
    process.stdout.write(await run(host, request));
  } else if (action === "check") {
    try {
      const request = JSON.parse(raw);
      const { host } = remoteConfig(request);
      let gpuIdentity;
      const state = capacity(host, request, identity => {
        gpuIdentity = identity;
      });
      process.stdout.write(
        JSON.stringify({
          state,
          gpuIdentity: state === "ready" ? gpuIdentity : undefined,
          ...(state === "unknown" ? { diagnostic: "capacity process: worktree ownership could not be verified" } : {}),
        }),
      );
    } catch (error) {
      process.stdout.write(
        JSON.stringify({
          state: "unknown",
          diagnostic: error instanceof SyntaxError ? "invalid capacity request JSON" : error.message,
        }),
      );
    }
  } else {
    throw new Error("unsupported operation");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
