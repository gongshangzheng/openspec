import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import type { ServerIdentity } from "./server-trust.js";

const PIN_NAME = "tangwen-enrolled-host";
export const SSH_PIN_ENV = "TANGWEN_ENROLLED_SSH";
const SHA256 = /^SHA256:[A-Za-z0-9+/]{43}$/u;
const KEY_TYPE = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)$/u;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;

/** Only an exact enrolled key can enter the private known_hosts file. */
export function selectEnrolledHostKey(records: string, expected: string): string {
  if (!SHA256.test(expected)) throw new Error("Invalid enrolled SSH fingerprint");
  let selected: string | undefined;
  for (const line of records.split(/\r?\n/u)) {
    const fields = line.trim().split(/\s+/u);
    if (!fields[0] || fields[0].startsWith("#")) continue;
    const marked = fields[0].startsWith("@");
    const type = fields[marked ? 2 : 1];
    const key = fields[marked ? 3 : 2];
    if (!type || !key || !BASE64.test(key)) continue;
    const bytes = Buffer.from(key, "base64");
    if (bytes.toString("base64").replace(/=+$/u, "") !== key.replace(/=+$/u, "")) continue;
    const digest = createHash("sha256").update(bytes).digest("base64").replace(/=+$/u, "");
    if (`SHA256:${digest}` !== expected) continue;
    if (fields[0] === "@revoked") throw new Error("The enrolled SSH host key is revoked");
    if (!marked && KEY_TYPE.test(type)) selected = `${type} ${key}`;
  }
  if (!selected) throw new Error("The enrolled public host key is not in the configured known_hosts files");
  return selected;
}

export function inheritedSshPin(alias: string): readonly string[] {
  const raw = process.env[SSH_PIN_ENV];
  if (!raw) throw new Error("Remote SSH requires a verified enrollment pin");
  const pin: unknown = JSON.parse(raw);
  if (!pin || typeof pin !== "object" || !("alias" in pin) || pin.alias !== alias ||
      !("options" in pin) || !Array.isArray(pin.options) || pin.options.some(option => typeof option !== "string")) {
    throw new Error("SSH pin does not match the requested alias");
  }
  return pin.options;
}

function localLookup(executable: "ssh" | "ssh-keygen", argv: string[]) {
  const result = spawnSync(executable, argv, {
    encoding: "utf8", timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 65_536,
    stdio: ["ignore", "pipe", "pipe"], shell: false, env: { ...process.env, LC_ALL: "C" },
  });
  if (result.error || result.signal || result.status === null) throw new Error(`${executable} local lookup failed`, { cause: result.error });
  return { code: result.status, stdout: result.stdout };
}

/** Read existing public keys locally. This does not contact the host or add a key. */
export function readEnrolledHostKey(server: ServerIdentity): string {
  assertWorktreePlatformCapability("remote-enrollment");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(server.alias)) throw new Error("Invalid SSH alias");
  const config = localLookup("ssh", ["-G", server.alias]);
  if (config.code !== 0) throw new Error("Cannot resolve enrolled SSH alias");
  const settings = new Map(config.stdout.trimEnd().split(/\r?\n/u).map(line => {
    const split = line.indexOf(" ");
    return [line.slice(0, split), line.slice(split + 1)];
  }));
  if (settings.get("hostname") !== server.hostname || settings.get("user") !== server.user ||
      settings.get("port") !== String(server.port)) throw new Error("SSH alias no longer matches enrollment");
  const query = settings.get("hostkeyalias") || (server.port === 22 ? server.hostname : `[${server.hostname}]:${server.port}`);
  if (!/^[A-Za-z0-9.:[\]_-]+$/u.test(query)) throw new Error("Cannot verify the known_hosts lookup name");
  const entries: string[] = [];
  for (const setting of ["userknownhostsfile", "globalknownhostsfile"]) {
    for (const item of (settings.get(setting) ?? "").split(/\s+/u).filter(Boolean)) {
      if (item === "none" || item === "/dev/null") continue;
      const file = item.startsWith("~/") ? join(homedir(), item.slice(2)) : item;
      if (!isAbsolute(file) || /[%$]/u.test(file)) throw new Error("Cannot verify configured known_hosts path");
      try { if (!statSync(file).isFile()) throw new Error("known_hosts must be a regular file"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      const lookup = localLookup("ssh-keygen", ["-F", query, "-f", file]);
      if (lookup.code !== 0 && lookup.code !== 1) throw new Error("known_hosts lookup failed");
      if (lookup.code === 0) entries.push(lookup.stdout);
    }
  }
  return selectEnrolledHostKey(entries.join("\n"), server.hostKey);
}

/**
 * Write one public pin into a private temporary directory. Pass these exact options
 * to OpenSSH before the destination. Ordinary known_hosts files and connection reuse
 * cannot authorize a second key. Never infer a pin from an unverified wire response.
 */
export function createSshHostPin(server: ServerIdentity, key?: string): {
  readonly options: readonly string[];
  readonly env: string;
  cleanup(): void;
} {
  assertWorktreePlatformCapability("remote-guarded-execution");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(server.alias)) throw new Error("Invalid SSH alias");
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(server.hostname) || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u.test(server.user) ||
      !Number.isInteger(server.port) || server.port < 1 || server.port > 65_535) throw new Error("Invalid enrolled SSH endpoint");
  const pinned = key ?? readEnrolledHostKey(server);
  if (selectEnrolledHostKey(`${PIN_NAME} ${pinned}`, server.hostKey) !== pinned) throw new Error("Invalid SSH host key pin");
  const directory = mkdtempSync(join(tmpdir(), "tangwen-ssh-pin-"));
  const file = join(directory, "known_hosts");
  try {
    writeFileSync(file, `${PIN_NAME} ${pinned}\n`, { flag: "wx", mode: 0o600 });
    // OpenSSH expands '%' and accepts a whitespace-separated file list here.
    if (!/^[A-Za-z0-9/_.-]+$/u.test(file)) throw new Error("Unsafe temporary SSH pin path");
    const options = [
        "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5",
        "-o", `HostName=${server.hostname}`, "-p", String(server.port), "-l", server.user,
        "-o", `HostKeyAlias=${PIN_NAME}`, "-o", `UserKnownHostsFile=${file}`, "-o", "GlobalKnownHostsFile=/dev/null",
        "-o", "KnownHostsCommand=none", "-o", "VerifyHostKeyDNS=no", "-o", "UpdateHostKeys=no",
        "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no",
        "-o", "ForwardX11=no", "-o", "PermitLocalCommand=no", "-o", "RemoteCommand=none",
        "-o", "ProxyCommand=none", "-o", "ForkAfterAuthentication=no",
    ];
    return { options, env: JSON.stringify({ alias: server.alias, options }), cleanup: () => rmSync(directory, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
