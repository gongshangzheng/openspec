import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, normalize, relative, sep } from "node:path";
import type { Confirmation } from "../platform/contracts.js";
import type { RunLocalCommand } from "../platform/contracts.js";
import { assertWorktreePlatformCapability } from "../platform-capability.js";
import { CONFIG_FILENAME, serializeConfig, validateConfig, type WorktreeConfig } from "../local/config.js";
import { isMergedState } from "../repository/merge-check.js";
import { assertCloseout, type CloseoutSnapshot } from "./report.js";

declare const savedCloseoutBrand: unique symbol;

/** Opaque proof that one closeout evidence file was written and read back for this snapshot. */
export type SavedCloseout = { readonly [savedCloseoutBrand]: true };

/** What could be verified about the separately approved remote cleanup. */
export type RemoteDisposition = "removed" | "unknown" | "not-started";

export interface CloseoutEvidencePreview {
  readonly snapshot: CloseoutSnapshot;
  readonly recordPath: string;
  /** `dev:ino` of the verified parent directory at preview time. */
  readonly parentIdentity: string;
  readonly markdown: string;
}

interface SavedRecord {
  readonly snapshot: CloseoutSnapshot;
  readonly recordPath: string;
  /** SHA-256 of the exact bytes written and read back. */
  readonly digest: string;
  readonly parentIdentity: string;
  readonly fileIdentity: string;
}

const previews = new WeakMap<CloseoutEvidencePreview, string>();
const savedRecords = new WeakMap<SavedCloseout, SavedRecord>();

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function identity(stat: { readonly dev: bigint; readonly ino: bigint }): string {
  return `${stat.dev}:${stat.ino}`;
}

function previewSignature(preview: CloseoutEvidencePreview): string {
  return sha256(
    JSON.stringify({
      binding: preview.snapshot.binding,
      recordPath: preview.recordPath,
      parentIdentity: preview.parentIdentity,
      markdown: preview.markdown,
    }),
  );
}

/** JSON encoding keeps paths and control characters from creating Markdown sections. */
function line(label: string, value: unknown): string {
  return `${label}: ${JSON.stringify(value).replace(/</gu, "\\u003c").replace(/>/gu, "\\u003e")}`;
}

function markdown(snapshot: CloseoutSnapshot, remoteAction: "retain" | "remove"): string {
  const report = snapshot.report;
  return [
    "# Paired worktree closeout evidence",
    "",
    "Historical evidence only; not executable configuration, pairing recovery or authorization.",
    "",
    line("Observed at", report.observedAt),
    line("Repository", report.repository),
    line("Task", report.task),
    line("Config digest", report.configDigest),
    "",
    "## Local observation",
    line("Local", report.local),
    "",
    "## Remote declaration and observation",
    line("Remote", report.remote),
    "",
    "## Resources to preserve (declared paths; ownership not inferred)",
    line("Resources", report.resources),
    "",
    "## Remaining",
    remoteAction === "retain"
      ? "Remote worktree and resources are retained; remote cleanup is incomplete. Runtime and service loading are not verified."
      : "Remote cleanup has not started at the time of this record. Runtime and service loading are not verified.",
    "Any later remote inspection, delivery, removal or restart requires fresh verification and its own confirmation.",
    "",
  ].join("\n");
}

/**
 * Check that the record location is a canonical Markdown path inside the main
 * checkout and outside the task worktree, that no parent redirects, and (when
 * `missing`) that no file already exists. The preview writes nothing.
 */
function recordLocation(snapshot: CloseoutSnapshot, filename: string, missing: boolean): string {
  const main = snapshot.report.local.mainCheckout;
  const task = snapshot.report.local.worktree;
  if (!isAbsolute(filename) || normalize(filename) !== filename) {
    throw new Error("recordPath must be an absolute canonical path");
  }
  if (!filename.startsWith(main + sep) || filename === task || filename.startsWith(task + sep)) {
    throw new Error("recordPath must be inside the main checkout and outside the task worktree");
  }
  const parts = relative(main, filename).split(sep);
  if (
    parts.some(part => part.toLowerCase() === ".git") ||
    parts.at(-1) === CONFIG_FILENAME ||
    !filename.endsWith(".md")
  ) {
    throw new Error("unsafe closeout recordPath");
  }
  let cursor = dirname(filename);
  for (;;) {
    const stat = lstatSync(cursor);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(cursor) !== cursor) {
      throw new Error("unsafe closeout record parent");
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  if (missing) {
    try {
      lstatSync(filename);
      throw new Error("closeout record already exists; select a new path");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return identity(lstatSync(dirname(filename), { bigint: true }));
}

/**
 * Build the evidence record this snapshot would write. Nothing is written and the
 * snapshot binding is rechecked only when the record is saved.
 */
export function previewCloseoutEvidence(
  snapshot: CloseoutSnapshot,
  recordPath: string,
  remoteAction: "retain" | "remove" = "retain",
): CloseoutEvidencePreview {
  const parentIdentity = recordLocation(snapshot, recordPath, true);
  const preview: CloseoutEvidencePreview = {
    snapshot,
    recordPath,
    parentIdentity,
    markdown: markdown(snapshot, remoteAction),
  };
  previews.set(preview, previewSignature(preview));
  return preview;
}

/**
 * Write one approved evidence record and read it back. A missing confirmation, a
 * changed preview, a changed parent or a changed snapshot refuses, and a failed
 * readback reports that the file exists but is not verified.
 */
export function saveCloseoutEvidence(
  run: RunLocalCommand,
  preview: CloseoutEvidencePreview,
  confirmation: Confirmation,
): SavedCloseout {
  assertWorktreePlatformCapability("local-removal");
  if (confirmation !== "approved") throw new Error("closeout evidence not approved");
  if (previews.get(preview) !== previewSignature(preview)) {
    throw new Error("closeout evidence preview missing or changed");
  }
  previews.delete(preview);
  assertCloseout(run, preview.snapshot);
  if (recordLocation(preview.snapshot, preview.recordPath, true) !== preview.parentIdentity) {
    throw new Error("closeout evidence parent changed");
  }
  let written = false;
  let fileIdentity: string;
  try {
    const fd = openSync(
      preview.recordPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      fileIdentity = identity(fstatSync(fd, { bigint: true }));
      writeFileSync(fd, preview.markdown);
      written = true;
    } finally {
      closeSync(fd);
    }
    const stat = lstatSync(preview.recordPath, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || identity(stat) !== fileIdentity || readFileSync(preview.recordPath, "utf8") !== preview.markdown) {
      throw new Error("closeout evidence readback mismatch");
    }
    if (recordLocation(preview.snapshot, preview.recordPath, false) !== preview.parentIdentity) {
      throw new Error("closeout evidence parent changed");
    }
    assertCloseout(run, preview.snapshot);
    const saved = {} as SavedCloseout;
    savedRecords.set(saved, {
      snapshot: preview.snapshot,
      recordPath: preview.recordPath,
      digest: sha256(preview.markdown),
      parentIdentity: preview.parentIdentity,
      fileIdentity,
    });
    return saved;
  } catch (error) {
    throw new Error(
      `closeout evidence ${written ? "saved but not verified" : "write failed"}; local worktree not removed: ` +
        `${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/**
 * Append one remote disposition to the original verified evidence. The record is
 * only appended to, never read back as configuration; changed bytes or a shared
 * inode refuse.
 */
export function appendRemoteDisposition(
  saved: SavedCloseout,
  disposition: RemoteDisposition,
  phase: "after-local" | "remote-first" = "after-local",
): void {
  assertWorktreePlatformCapability("local-removal");
  const record = savedRecords.get(saved);
  if (!record) throw new Error("closeout record not available");
  if (recordLocation(record.snapshot, record.recordPath, false) !== record.parentIdentity) throw new Error("closeout evidence parent changed");
  const fd = openSync(
    record.recordPath,
    constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || identity(stat) !== record.fileIdentity || sha256(readFileSync(fd, "utf8")) !== record.digest) {
      throw new Error("closeout evidence changed; not appending");
    }
    writeFileSync(
      fd,
      `\n## ${phase === "remote-first" ? "Remote cleanup result" : "Remote cleanup after local removal"}\n` +
        `${new Date().toISOString()} — ${disposition}. ` +
        "Remote delivery and service state were not verified.\n",
    );
  } finally {
    closeSync(fd);
  }
}

/**
 * Verify that this exact saved evidence still matches the accepted configuration
 * and the current local closeout snapshot. Used before any paired removal.
 */
export function assertSavedCloseout(
  run: RunLocalCommand,
  saved: SavedCloseout,
  value: WorktreeConfig,
): { readonly recordPath: string } {
  const record = savedRecords.get(saved);
  if (!record || !isMergedState(record.snapshot.report.local.state)) {
    throw new Error("verified closeout record missing or task branch not merged");
  }
  const config = validateConfig(value);
  if (serializeConfig(record.snapshot.config) !== serializeConfig(config)) {
    throw new Error("closeout record does not match the current configuration");
  }
  assertCloseout(run, record.snapshot);
  if (recordLocation(record.snapshot, record.recordPath, false) !== record.parentIdentity) throw new Error("closeout evidence parent changed");
  const fd = openSync(record.recordPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || identity(stat) !== record.fileIdentity || sha256(readFileSync(fd, "utf8")) !== record.digest) {
      throw new Error("saved closeout record changed");
    }
  } finally { closeSync(fd); }
  return { recordPath: record.recordPath };
}
