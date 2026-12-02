import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Confirmation } from "../platform/contracts.js";
import { validateConfig, type WorktreeConfig } from "../local/config.js";

/** Fixed scripts shipped next to the packaged adapter; all of them are part of its identity. */
const PACKAGED_HELPERS = [
  "bounded-runner.py",
  "capacity-probe.py",
  "closeout-probe.py",
  "gpu.py",
  "observe-progress.py",
  "preserve-runtime.py",
  "remote-resources.py",
  "../bootstrap.js",
  "../protocol.js",
  "../ssh-protocol.js",
  "../ssh-pin.js",
] as const;

function resolvePackagedAdapterPath(): string {
  const local = fileURLToPath(new URL("./helpers/generic-adapter.mjs", import.meta.url));
  if (existsSync(join(dirname(local), "../bootstrap.js"))) {
    return local;
  }
  const distCandidate = fileURLToPath(
    new URL("../../../../dist/core/worktree/remote/helpers/generic-adapter.mjs", import.meta.url)
  );
  if (existsSync(distCandidate)) {
    return distCandidate;
  }
  return local;
}

/** The adapter installed with this package; a null `checks.resourceAdapter` selects it. */
export const PACKAGED_ADAPTER = resolvePackagedAdapterPath();

/**
 * Resolve the adapter for one configuration. A null `checks.resourceAdapter` means
 * the packaged adapter at execution time; the saved configuration is not rewritten.
 */
export function resolveAdapterPath(value: WorktreeConfig): string {
  const config = validateConfig(value);
  return config.checks.resourceAdapter ?? PACKAGED_ADAPTER;
}

export interface AdapterIdentity {
  /** Canonical executable path; `digest` is taken from this file. */
  readonly path: string;
  readonly digest: string;
}

export interface AdapterPreview {
  readonly identity: AdapterIdentity;
  readonly authorization: AdapterAuthorization;
}

declare const adapterAuthorizationBrand: unique symbol;

/** Opaque proof that this exact adapter identity was shown for confirmation. */
export type AdapterAuthorization = { readonly [adapterAuthorizationBrand]: true };

const previews = new WeakMap<AdapterAuthorization, string>();

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Identify one adapter executable by canonical path, file bytes and inode metadata.
 * Replacing, rewriting or touching the file changes the digest even when the path stays,
 * and the packaged adapter also binds the helper scripts it executes.
 */
export function adapterIdentity(file: string): AdapterIdentity {
  if (!isAbsolute(file)) throw new Error("adapter path must be absolute");
  const path = realpathSync.native(file);
  const stat = statSync(path, { bigint: true });
  if (!stat.isFile()) throw new Error("adapter must be a regular executable file");
  accessSync(path, constants.X_OK);
  const parts = [readFileSync(path), Buffer.from(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`)];
  if (path === realpathSync.native(PACKAGED_ADAPTER)) {
    for (const name of PACKAGED_HELPERS) {
      const helper = join(dirname(path), name);
      let helperStat;
      try {
        helperStat = statSync(helper, { bigint: true });
      } catch (error) {
        throw new Error(`packaged adapter helper unavailable: ${name}`, { cause: error });
      }
      if (!helperStat.isFile()) throw new Error(`packaged adapter helper is not a regular file: ${name}`);
      parts.push(
        Buffer.from(name),
        readFileSync(helper),
        Buffer.from(`${helperStat.dev}:${helperStat.ino}:${helperStat.size}:${helperStat.mtimeNs}:${helperStat.ctimeNs}`),
      );
    }
  }
  return { path, digest: sha256(Buffer.concat(parts)) };
}

/** Show the identity a user is about to trust; the token is valid only for that identity. */
export function previewAdapter(file: string): AdapterPreview {
  const identity = adapterIdentity(file);
  const authorization = {} as AdapterAuthorization;
  previews.set(authorization, sha256(JSON.stringify(identity)));
  return { identity, authorization };
}

/**
 * Consume an adapter preview for one confirmed use. A missing confirmation, a reused
 * token or a changed executable refuses before the adapter is started.
 */
export function consumeAdapterPreview(
  authorization: AdapterAuthorization,
  file: string,
  confirmation: Confirmation,
): AdapterIdentity {
  if (confirmation !== "approved") throw new Error("adapter trust not confirmed");
  const expected = previews.get(authorization);
  const identity = adapterIdentity(file);
  if (expected === undefined || expected !== sha256(JSON.stringify(identity))) {
    throw new Error("adapter trust not confirmed or changed");
  }
  previews.delete(authorization);
  return identity;
}
