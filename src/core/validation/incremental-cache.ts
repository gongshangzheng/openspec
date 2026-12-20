import { createHash, randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import path from 'node:path';
import { FileSystemUtils } from '../../utils/file-system.js';
import { isNodeErrorCode } from '../file-state.js';
import {
  resolveOpenSpecCacheRoot,
  type ResolveOrgTaskGraphCacheRootOptions,
} from '../org-task-graph-store.js';

const fs = nodeFs.promises;

export const VALIDATION_CACHE_FORMAT_VERSION = 1 as const;

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const TRANSIENT_RENAME_DELAYS_MS = [15, 30, 60] as const;

export type IncrementalDomainStatus = 'skipped' | 'checked' | 'absent';

export interface IncrementalValidationStatus {
  model: IncrementalDomainStatus;
  graph: IncrementalDomainStatus;
}

export interface ValidationDomainSnapshot {
  sha256: string;
  strict: boolean;
  summary: {
    errors: number;
    warnings: number;
    info: number;
  };
}

export interface ValidationCacheSnapshot {
  formatVersion: typeof VALIDATION_CACHE_FORMAT_VERSION;
  changeDir: string;
  strict: boolean;
  specsSha256?: string;
  modelSha256?: string;
  graphSha256?: string;
  domains: {
    model?: ValidationDomainSnapshot;
    graph?: ValidationDomainSnapshot;
  };
  summary?: {
    errors: number;
    warnings: number;
    info: number;
  };
  updatedAt: string;
}

export type ResolveValidationCacheOptions = ResolveOrgTaskGraphCacheRootOptions;

function selectPathModule(platform: NodeJS.Platform): typeof path {
  if (platform === process.platform) return path;
  return platform === 'win32' ? path.win32 : path.posix;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isValidSummary(
  value: unknown
): value is { errors: number; warnings: number; info: number } {
  return (
    isPlainRecord(value) &&
    isNonNegativeInteger(value.errors) &&
    isNonNegativeInteger(value.warnings) &&
    isNonNegativeInteger(value.info)
  );
}

function isValidDomainSnapshot(value: unknown): value is ValidationDomainSnapshot {
  return (
    isPlainRecord(value) &&
    typeof value.sha256 === 'string' &&
    SHA256_PATTERN.test(value.sha256) &&
    typeof value.strict === 'boolean' &&
    isValidSummary(value.summary)
  );
}

function isTransientRenameError(error: unknown): boolean {
  return (
    isNodeErrorCode(error, 'EPERM') ||
    isNodeErrorCode(error, 'EACCES') ||
    isNodeErrorCode(error, 'EBUSY')
  );
}

async function renameWithRetry(fromPath: string, toPath: string): Promise<void> {
  let attempt = 0;
  while (true) {
    try {
      await fs.rename(fromPath, toPath);
      return;
    } catch (error) {
      if (!isTransientRenameError(error) || attempt >= TRANSIENT_RENAME_DELAYS_MS.length) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, TRANSIENT_RENAME_DELAYS_MS[attempt]));
      attempt += 1;
    }
  }
}

export function computeContentSha256(content: Buffer | Uint8Array | string): string {
  return createHash('sha256').update(content).digest('hex');
}

export function computeMultiFileSha256(
  entries: ReadonlyArray<{ relativePath: string; bytes: Buffer | Uint8Array }>
): string {
  const hash = createHash('sha256');
  const sorted = [...entries].sort((left, right) =>
    left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0
  );
  for (const entry of sorted) {
    hash.update(entry.relativePath, 'utf-8');
    hash.update('\0', 'utf-8');
    hash.update(String(entry.bytes.byteLength), 'utf-8');
    hash.update('\0', 'utf-8');
    hash.update(entry.bytes);
    hash.update('\0', 'utf-8');
  }
  return hash.digest('hex');
}

export function resolveValidationCacheRoot(
  options: ResolveValidationCacheOptions = {}
): string {
  const platform = options.platform ?? process.platform;
  const pathApi = selectPathModule(platform);
  return pathApi.join(resolveOpenSpecCacheRoot(options), 'validate');
}

export function computeValidationScopeHash(canonicalChangeDir: string): string {
  return createHash('sha256')
    .update(canonicalChangeDir, 'utf-8')
    .digest('hex')
    .slice(0, 16);
}

function canonicalizeChangeDir(changeDir: string): string {
  const resolved = path.resolve(changeDir);
  return nodeFs.existsSync(resolved)
    ? FileSystemUtils.canonicalizeExistingPath(resolved)
    : resolved;
}

export function resolveValidationCachePath(
  changeDir: string,
  options: ResolveValidationCacheOptions = {}
): string {
  const platform = options.platform ?? process.platform;
  const pathApi = selectPathModule(platform);
  const canonical = canonicalizeChangeDir(changeDir);
  const scopeHash = computeValidationScopeHash(canonical);
  return pathApi.join(resolveValidationCacheRoot(options), `${scopeHash}.json`);
}

export function canReuseValidationDomain(
  snapshot: ValidationDomainSnapshot | undefined,
  currentSha256: string,
  strict: boolean
): boolean {
  if (!snapshot) return false;
  if (snapshot.sha256 !== currentSha256) return false;
  if (snapshot.summary.errors !== 0 || snapshot.summary.warnings !== 0) return false;
  if (strict && !snapshot.strict) {
    return false;
  }
  return true;
}

export function parseValidationCacheSnapshot(raw: string): ValidationCacheSnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isPlainRecord(parsed)) return null;
  if (parsed.formatVersion !== VALIDATION_CACHE_FORMAT_VERSION) return null;
  if (typeof parsed.changeDir !== 'string' || !parsed.changeDir) return null;
  if (typeof parsed.strict !== 'boolean') return null;
  if (typeof parsed.updatedAt !== 'string' || !parsed.updatedAt) return null;
  if (!isPlainRecord(parsed.domains)) return null;

  if (
    parsed.specsSha256 !== undefined &&
    (typeof parsed.specsSha256 !== 'string' || !SHA256_PATTERN.test(parsed.specsSha256))
  ) {
    return null;
  }
  if (
    parsed.modelSha256 !== undefined &&
    (typeof parsed.modelSha256 !== 'string' || !SHA256_PATTERN.test(parsed.modelSha256))
  ) {
    return null;
  }
  if (
    parsed.graphSha256 !== undefined &&
    (typeof parsed.graphSha256 !== 'string' || !SHA256_PATTERN.test(parsed.graphSha256))
  ) {
    return null;
  }
  if (parsed.summary !== undefined && !isValidSummary(parsed.summary)) {
    return null;
  }

  const domains: ValidationCacheSnapshot['domains'] = {};
  if (parsed.domains.model !== undefined) {
    if (!isValidDomainSnapshot(parsed.domains.model)) return null;
    domains.model = parsed.domains.model;
  }
  if (parsed.domains.graph !== undefined) {
    if (!isValidDomainSnapshot(parsed.domains.graph)) return null;
    domains.graph = parsed.domains.graph;
  }

  return {
    formatVersion: VALIDATION_CACHE_FORMAT_VERSION,
    changeDir: parsed.changeDir,
    strict: parsed.strict,
    ...(parsed.specsSha256 !== undefined ? { specsSha256: parsed.specsSha256 } : {}),
    ...(parsed.modelSha256 !== undefined ? { modelSha256: parsed.modelSha256 } : {}),
    ...(parsed.graphSha256 !== undefined ? { graphSha256: parsed.graphSha256 } : {}),
    domains,
    ...(parsed.summary !== undefined ? { summary: parsed.summary } : {}),
    updatedAt: parsed.updatedAt,
  };
}

export async function readValidationCacheSnapshot(
  changeDir: string,
  options: ResolveValidationCacheOptions = {}
): Promise<ValidationCacheSnapshot | null> {
  const cachePath = resolveValidationCachePath(changeDir, options);
  let raw: string;
  try {
    raw = await fs.readFile(cachePath, 'utf-8');
  } catch {
    return null;
  }
  const snapshot = parseValidationCacheSnapshot(raw);
  if (!snapshot) return null;
  const canonical = canonicalizeChangeDir(changeDir);
  if (snapshot.changeDir !== canonical) return null;
  return snapshot;
}

export async function writeValidationCacheSnapshot(
  changeDir: string,
  snapshot: ValidationCacheSnapshot,
  options: ResolveValidationCacheOptions = {}
): Promise<boolean> {
  const cachePath = resolveValidationCachePath(changeDir, options);
  const cacheDir = path.dirname(cachePath);
  const tempPath = path.join(
    cacheDir,
    `${path.basename(cachePath)}.${process.pid}.${randomUUID()}.tmp`
  );
  const serialized = JSON.stringify(snapshot, null, 2) + '\n';

  try {
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(tempPath, serialized, 'utf-8');
    await renameWithRetry(tempPath, cachePath);
    return true;
  } catch {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    return false;
  }
}
