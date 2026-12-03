/**
 * Host-agnostic preflight for parallel writer dispatch.
 *
 * The input is already-confirmed candidates with stable task IDs, the exact
 * repository-relative files each writer claims, whether an isolated workspace is
 * available and how the parent verifies the result independently. Nothing here
 * dispatches, claims, spawns a process or reads the filesystem: callers prove
 * containment through `resolveRepoFile`, so one input always yields one result.
 * Tasks are never assumed safe because they look unrelated, and dispatch
 * authorization is an explicit round-level flag: a candidate without
 * authorization, a provable file claim, isolation or verification is rejected.
 */

/** Whether the host has a working isolated workspace for this writer. */
export type OrgTaskDispatchIsolation = 'available' | 'unavailable' | 'undeclared';

export type OrgTaskDispatchRejectionCode =
  /** The caller did not hold an explicit authorization for this dispatch round. */
  | 'dispatch_not_authorized'
  /** The same stable ID was declared twice with different files, isolation or verification. */
  | 'conflicting_candidate'
  /** No repository-relative file was declared, so ownership is undetermined. */
  | 'missing_file_declaration'
  /** The declared file cannot be proven to name one file inside the repository root. */
  | 'path_escape'
  /** The isolated workspace is unavailable, or the candidate did not declare one. */
  | 'isolation_unavailable'
  /** The candidate did not declare how its result is verified independently. */
  | 'missing_verification'
  /** A writer that is already running holds one of the declared files. */
  | 'writer_occupied'
  /** Two candidates claim the same file. */
  | 'file_ownership_overlap';

export interface OrgTaskDispatchCandidate {
  /** Stable task ID from the task graph. */
  readonly taskId: string;
  /** Exact repository-relative files this writer will write. Globs are not supported. */
  readonly files: readonly string[];
  readonly isolation: OrgTaskDispatchIsolation;
  /** How the parent verifies the result without trusting the writer. */
  readonly verification?: string;
}

export interface OrgTaskDispatchInput {
  /**
   * Whether the user authorized writer dispatch for this round. An explicit flag
   * from the caller, never inferred from task titles, readiness or dependencies.
   */
  readonly authorized: boolean;
  readonly candidates: readonly OrgTaskDispatchCandidate[];
  /** Declared repository-relative files held by writers that are already running. */
  readonly occupiedFiles?: readonly string[];
}

export interface OrgTaskDispatchPreflightOptions {
  /** Path semantics for case rules; defaults to the running platform. */
  readonly platform?: NodeJS.Platform;
  /**
   * Canonical repository-relative path of a declared file, given the normalized
   * (`/`-separated) declaration. Throw when the file cannot be proven to stay
   * inside the repository root, which is how a symlink escape is reported.
   * Without a probe no declared path is proven, so every candidate is rejected.
   */
  readonly resolveRepoFile?: (declaredPath: string) => string;
}

export interface OrgTaskDispatchRejection {
  readonly code: OrgTaskDispatchRejectionCode;
  readonly detail: string;
  /** Declared files involved in the rejection; empty when the reason is not file-specific. */
  readonly files: readonly string[];
}

export interface OrgTaskDispatchVerdict {
  readonly taskId: string;
  readonly status: 'accepted' | 'rejected';
  /** Empty exactly when the candidate is accepted. */
  readonly reasons: readonly OrgTaskDispatchRejection[];
}

export interface OrgTaskDispatchPreflight {
  readonly verdicts: readonly OrgTaskDispatchVerdict[];
  readonly acceptedTaskIds: readonly string[];
  readonly rejectedTaskIds: readonly string[];
  /** False when no candidate passed, so there is no batch to dispatch. */
  readonly dispatchable: boolean;
}

export type OrgTaskDispatchPathResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly detail: string };

/** Windows trims these from every path segment; refusing them keeps one declaration one file. */
const REWRITABLE_SEGMENT_END = /[ .]$/u;
const GLOB_CHARACTERS = /[*?[\]{}]/u;
const WINDOWS_VOLUME_PREFIX = /^[A-Za-z]:/u;

/**
 * Reduce a declared path to `/`-separated segments that name exactly one file
 * inside the repository. Both separators are accepted because declarations are
 * written by hand; a backslash is therefore never treated as a file-name
 * character. Absolute, volume-qualified, glob, empty, `.`/`..` and Windows-trimmed
 * segments are refused instead of repaired. Short (8.3) names are returned
 * verbatim: only the caller's real-path probe can prove two spellings equal.
 */
export function normalizeOrgTaskDispatchPath(declaredPath: string): OrgTaskDispatchPathResult {
  if (typeof declaredPath !== 'string' || !declaredPath) {
    return { ok: false, detail: 'declared file path is empty' };
  }
  if (declaredPath.includes('\0')) {
    return { ok: false, detail: `declared file path contains a NUL byte: ${JSON.stringify(declaredPath)}` };
  }
  const slashed = declaredPath.replace(/\\/gu, '/');
  if (slashed.startsWith('/')) {
    return { ok: false, detail: `declared file path is absolute or a device path: ${declaredPath}` };
  }
  if (WINDOWS_VOLUME_PREFIX.test(slashed)) {
    return { ok: false, detail: `declared file path is volume-qualified: ${declaredPath}` };
  }
  if (GLOB_CHARACTERS.test(slashed)) {
    return { ok: false, detail: `declared file path is not an exact file (globs are unsupported): ${declaredPath}` };
  }
  const segments = slashed.split('/');
  for (const segment of segments) {
    if (!segment) {
      return { ok: false, detail: `declared file path has an empty segment: ${declaredPath}` };
    }
    if (segment === '.' || segment === '..') {
      return { ok: false, detail: `declared file path leaves the repository root: ${declaredPath}` };
    }
    if (REWRITABLE_SEGMENT_END.test(segment)) {
      return { ok: false, detail: `declared file path names a file Windows would rewrite: ${declaredPath}` };
    }
  }
  return { ok: true, path: segments.join('/') };
}

/**
 * Windows and the default macOS filesystems fold case, so two spellings can be one
 * file there; Linux keeps them distinct. Folding only ever rejects more, never less.
 */
function ownershipKey(path: string, platform: NodeJS.Platform): string {
  return platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path;
}

function resolveDeclaration(
  declared: string,
  probe: OrgTaskDispatchPreflightOptions['resolveRepoFile']
): OrgTaskDispatchPathResult {
  const normalized = normalizeOrgTaskDispatchPath(declared);
  if (!normalized.ok) return normalized;
  if (!probe) {
    return { ok: false, detail: `declared file path is unproven (no repository path probe): ${declared}` };
  }
  let resolved: string;
  try {
    resolved = probe(normalized.path);
  } catch (error) {
    return { ok: false, detail: `declared file path does not stay inside the repository root: ${(error as Error).message}` };
  }
  if (typeof resolved !== 'string') {
    return { ok: false, detail: `repository path probe returned no path for ${declared}` };
  }
  const canonical = normalizeOrgTaskDispatchPath(resolved);
  if (!canonical.ok) {
    return { ok: false, detail: `repository path probe returned an unusable path for ${declared}: ${canonical.detail}` };
  }
  return canonical;
}

function declaredFiles(candidate: OrgTaskDispatchCandidate): readonly string[] {
  return Array.isArray(candidate?.files) ? candidate.files : [];
}

/** Declarations that differ in any field cannot be collapsed into one writer. */
function declarationFingerprint(candidate: OrgTaskDispatchCandidate): string {
  return JSON.stringify([declaredFiles(candidate), candidate?.isolation ?? null, candidate?.verification ?? null]);
}

function readTaskId(candidate: OrgTaskDispatchCandidate): string {
  const taskId = candidate?.taskId;
  if (typeof taskId !== 'string' || !taskId.trim()) {
    throw new Error('dispatch candidate must have a non-empty stable task id');
  }
  return taskId;
}

interface DeclaredFile {
  readonly key: string;
  readonly path: string;
}

interface CandidateRecord {
  readonly candidate: OrgTaskDispatchCandidate;
  readonly fingerprint: string;
  conflicting: boolean;
}

/**
 * Decide which confirmed candidates may be dispatched together. Verdicts keep the
 * first declaration order of each stable ID; rejecting everything leaves
 * `dispatchable` false. Ownership conflicts are computed across every uniquely
 * declared candidate, including candidates rejected for another reason, because an
 * overlapping claim stays unsafe whatever else failed.
 */
export function preflightOrgTaskDispatch(
  input: OrgTaskDispatchInput,
  options: OrgTaskDispatchPreflightOptions = {}
): OrgTaskDispatchPreflight {
  const platform = options.platform ?? process.platform;
  const probe = options.resolveRepoFile;

  const order: string[] = [];
  const records = new Map<string, CandidateRecord>();
  for (const candidate of input.candidates) {
    const taskId = readTaskId(candidate);
    const fingerprint = declarationFingerprint(candidate);
    const existing = records.get(taskId);
    if (!existing) {
      records.set(taskId, { candidate, fingerprint, conflicting: false });
      order.push(taskId);
      continue;
    }
    if (existing.fingerprint !== fingerprint) existing.conflicting = true;
  }

  const occupiedKeys = new Set<string>();
  const occupiedBlockers: string[] = [];
  for (const declared of input.occupiedFiles ?? []) {
    const resolved = resolveDeclaration(declared, probe);
    if (!resolved.ok) {
      occupiedBlockers.push(resolved.detail);
      continue;
    }
    occupiedKeys.add(ownershipKey(resolved.path, platform));
  }

  const claims = new Map<string, { path: string; taskIds: string[] }>();
  const evaluated: { taskId: string; files: DeclaredFile[]; reasons: OrgTaskDispatchRejection[] }[] = [];

  for (const taskId of order) {
    const record = records.get(taskId)!;
    const reasons: OrgTaskDispatchRejection[] = [];
    const files: DeclaredFile[] = [];
    if (record.conflicting) {
      reasons.push({
        code: 'conflicting_candidate',
        detail: `task ${taskId} was declared more than once with different files, isolation or verification`,
        files: [],
      });
      evaluated.push({ taskId, files, reasons });
      continue;
    }

    if (input.authorized !== true) {
      reasons.push({
        code: 'dispatch_not_authorized',
        detail: 'parallel dispatch was not authorized for this round',
        files: [],
      });
    }

    const candidate = record.candidate;
    const declared = declaredFiles(candidate);
    const claimedKeys = new Set<string>();
    for (const entry of declared) {
      const resolved = resolveDeclaration(entry, probe);
      if (!resolved.ok) {
        reasons.push({ code: 'path_escape', detail: resolved.detail, files: [entry] });
        continue;
      }
      const key = ownershipKey(resolved.path, platform);
      if (claimedKeys.has(key)) continue;
      claimedKeys.add(key);
      files.push({ key, path: resolved.path });
      const claim = claims.get(key);
      if (claim) claim.taskIds.push(taskId);
      else claims.set(key, { path: resolved.path, taskIds: [taskId] });
    }
    if (declared.length === 0) {
      reasons.push({ code: 'missing_file_declaration', detail: 'no repository-relative files were declared', files: [] });
    }

    if (candidate.isolation !== 'available') {
      reasons.push({
        code: 'isolation_unavailable',
        detail: candidate.isolation === 'unavailable' ? 'the isolated workspace is not available' : 'an isolated workspace was not declared',
        files: [],
      });
    }

    if (typeof candidate.verification !== 'string' || !candidate.verification.trim()) {
      reasons.push({ code: 'missing_verification', detail: 'no independent verification method was declared', files: [] });
    }

    for (const blocker of occupiedBlockers) {
      reasons.push({ code: 'writer_occupied', detail: `an occupied file cannot be proven inside the repository root: ${blocker}`, files: [] });
    }
    for (const file of files) {
      if (occupiedKeys.has(file.key)) {
        reasons.push({ code: 'writer_occupied', detail: `file ${file.path} is already held by a running writer`, files: [file.path] });
      }
    }

    evaluated.push({ taskId, files, reasons });
  }

  for (const entry of evaluated) {
    for (const file of entry.files) {
      const claim = claims.get(file.key);
      if (!claim || claim.taskIds.length < 2) continue;
      const others = claim.taskIds.filter((taskId) => taskId !== entry.taskId).sort();
      entry.reasons.push({
        code: 'file_ownership_overlap',
        detail: `file ${claim.path} is also claimed by task ${others.join(', ')}`,
        files: [claim.path],
      });
    }
  }

  const verdicts: OrgTaskDispatchVerdict[] = evaluated.map((entry) => ({
    taskId: entry.taskId,
    status: entry.reasons.length === 0 ? 'accepted' : 'rejected',
    reasons: entry.reasons,
  }));
  const acceptedTaskIds = verdicts.filter((verdict) => verdict.status === 'accepted').map((verdict) => verdict.taskId);
  const rejectedTaskIds = verdicts.filter((verdict) => verdict.status === 'rejected').map((verdict) => verdict.taskId);
  return {
    verdicts,
    acceptedTaskIds,
    rejectedTaskIds,
    dispatchable: acceptedTaskIds.length > 0,
  };
}
