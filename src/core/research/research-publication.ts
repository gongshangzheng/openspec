import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import {
  acquireFileLock,
  releaseFileLock,
  writeFileAtomically,
  type FileLockErrorInfo,
  type FileLockMetadata,
} from '../file-state.js';
import type { ResearchOrgDocument, ResearchRecord } from './org-entity-model.js';
import {
  buildSupportAdjacency,
  validateReasoningGraph,
  type ReasoningDiagnostic,
  type ReasoningEvent,
  type ReasoningGraphResult,
} from './reasoning-records.js';

export const PUBLICATION_MANIFEST_VERSION = 'research-publication-v1' as const;
export const PUBLICATION_JOURNAL_VERSION = 'research-publication-journal-v1' as const;
export const PUBLICATION_DIRNAME = 'publication';
export const PUBLICATION_MANIFEST_FILENAME = 'current.yaml';
export const PUBLICATION_LOCK_FILENAME = '.lock';
export const PUBLICATION_PREFIXES = ['research', 'specs', 'fsms'] as const;
export type PublicationPrefix = (typeof PUBLICATION_PREFIXES)[number];

export interface BaselineDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly modified: readonly string[];
}

export type PublicationErrorCode =
  | 'lock_busy'
  | 'lock_create_failed'
  | 'lock_owner_unverifiable'
  | 'lock_not_held'
  | 'generation_exists'
  | 'invalid_generation_id'
  | 'invalid_staged_path'
  | 'invalid_archive_move'
  | 'duplicate_staged_path'
  | 'manifest_missing'
  | 'manifest_invalid'
  | 'journal_missing'
  | 'journal_invalid'
  | 'journal_generation_mismatch'
  | 'journal_manifest_mismatch'
  | 'baseline_changed'
  | 'archive_revalidation_failed'
  | 'file_hash_mismatch'
  | 'file_not_in_generation'
  | 'archive_move_conflict'
  | 'archive_move_missing';

export class PublicationError extends Error {
  readonly code: PublicationErrorCode;
  readonly fix?: string;
  readonly owner?: FileLockMetadata;
  readonly committed: boolean;
  readonly baseline_diff?: BaselineDiff;

  constructor(
    code: PublicationErrorCode,
    detail: string,
    options: {
      fix?: string;
      owner?: FileLockMetadata;
      committed?: boolean;
      baseline_diff?: BaselineDiff;
    } = {}
  ) {
    super(detail);
    this.name = 'PublicationError';
    this.code = code;
    this.fix = options.fix;
    this.owner = options.owner;
    this.committed = options.committed ?? false;
    this.baseline_diff = options.baseline_diff;
  }
}

const SHA256_REGEX = /^[0-9a-f]{64}$/u;
const GENERATION_ID_REGEX = /^[0-9a-z][0-9a-z.-]*$/u;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SETTLED_HYPOTHESIS_STATES: ReadonlySet<string> = new Set(['confirmed', 'refuted', 'inconclusive']);

function isSafeRelativePath(value: string): boolean {
  if (value.length === 0 || path.isAbsolute(value)) return false;
  return value
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

const RelativePathSchema = z.string().min(1).refine(isSafeRelativePath, 'path must be relative without . or ..');
const GenerationIdSchema = z.string().regex(GENERATION_ID_REGEX, 'generation id must match [0-9a-z][0-9a-z.-]*');
const PublicationContentPathSchema = RelativePathSchema.refine(
  (value) => PUBLICATION_PREFIXES.some((prefix) => value.startsWith(`${prefix}/`)),
  'content path must start with research/, specs/ or fsms/'
);
const ISO_TIMESTAMP_SCHEMA = z.string().regex(
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u,
  'timestamp must be ISO-8601 with timezone'
);

const PublicationFileEntrySchema = z.strictObject({
  path: PublicationContentPathSchema,
  sha256: z.string().regex(SHA256_REGEX),
  bytes: z.number().int().nonnegative(),
});
export type PublicationFileEntry = z.infer<typeof PublicationFileEntrySchema>;

const ArchiveMovePlanSchema = z.strictObject({
  change: z.string().min(1),
  from: RelativePathSchema,
  to: RelativePathSchema,
});
export type ArchiveMovePlan = z.infer<typeof ArchiveMovePlanSchema>;

const PublicationManifestSchema = z.strictObject({
  version: z.literal(PUBLICATION_MANIFEST_VERSION),
  generation: GenerationIdSchema,
  journal: RelativePathSchema,
  created_at: ISO_TIMESTAMP_SCHEMA,
  files: z.array(PublicationFileEntrySchema),
  moves: z.array(ArchiveMovePlanSchema),
});
export type PublicationManifest = z.infer<typeof PublicationManifestSchema>;

const JournalMoveSchema = ArchiveMovePlanSchema.extend({
  status: z.enum(['pending', 'done']),
});

const PublicationJournalSchema = z.strictObject({
  version: z.literal(PUBLICATION_JOURNAL_VERSION),
  generation: GenerationIdSchema,
  status: z.enum(['staged', 'committed']),
  manifest_sha256: z.string().regex(SHA256_REGEX),
  created_at: ISO_TIMESTAMP_SCHEMA,
  files: z.array(PublicationFileEntrySchema),
  moves: z.array(JournalMoveSchema),
});
export type PublicationJournal = z.infer<typeof PublicationJournalSchema>;

function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeContentPath(value: string): string {
  return value.replace(/\\/gu, '/');
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] === undefined) continue;
      sorted[key] = canonicalize(record[key]);
    }
    return sorted;
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function publicationManifestHash(manifest: PublicationManifest): string {
  return sha256Hex(canonicalJson(manifest));
}

function publicationDir(root: string): string {
  return path.join(root, PUBLICATION_DIRNAME);
}

function publicationManifestPath(root: string): string {
  return path.join(publicationDir(root), PUBLICATION_MANIFEST_FILENAME);
}

function absoluteRelativePath(root: string, relative: string): string {
  const normalized = normalizeContentPath(relative);
  if (!isSafeRelativePath(normalized)) {
    throw new PublicationError('invalid_staged_path', `path '${relative}' escapes the planning root`);
  }
  return path.join(root, ...normalized.split('/'));
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function readManifestIfPresent(root: string): Promise<PublicationManifest | undefined> {
  const manifestPath = publicationManifestPath(root);
  if (!(await pathExists(manifestPath))) return undefined;
  const content = await fs.readFile(manifestPath, 'utf8');
  let raw: unknown;
  try {
    raw = parseYaml(content);
  } catch (error) {
    throw new PublicationError(
      'manifest_invalid',
      `active publication manifest ${manifestPath} is not valid YAML: ${(error as Error).message}`,
      { fix: 'repair the active manifest or restore a known generation before publishing' }
    );
  }
  const parsed = PublicationManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new PublicationError(
      'manifest_invalid',
      `active publication manifest ${manifestPath} is invalid: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
      { fix: 'repair the active manifest or restore a known generation before publishing' }
    );
  }
  return parsed.data;
}

async function readJournal(root: string, journalRelative: string): Promise<PublicationJournal> {
  const journalPath = absoluteRelativePath(root, journalRelative);
  if (!(await pathExists(journalPath))) {
    throw new PublicationError('journal_missing', `publication journal ${journalPath} is missing`, {
      fix: 'recover from the journal recorded in the active manifest before publishing again',
    });
  }
  let raw: unknown;
  try {
    raw = parseYaml(await fs.readFile(journalPath, 'utf8'));
  } catch (error) {
    throw new PublicationError(
      'journal_invalid',
      `publication journal ${journalPath} is not valid YAML: ${(error as Error).message}`,
      { fix: 'restore the journal from the recorded transaction evidence' }
    );
  }
  const parsed = PublicationJournalSchema.safeParse(raw);
  if (!parsed.success) {
    throw new PublicationError(
      'journal_invalid',
      `publication journal ${journalPath} is invalid: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
      { fix: 'restore the journal from the recorded transaction evidence' }
    );
  }
  return parsed.data;
}

async function writeJournal(root: string, journalRelative: string, journal: PublicationJournal): Promise<void> {
  await writeFileAtomically(absoluteRelativePath(root, journalRelative), stringifyYaml(journal), { mode: 0o644 });
}

function verifyFileEntry(entry: PublicationFileEntry, content: Uint8Array): boolean {
  return sha256Hex(content) === entry.sha256 && content.byteLength === entry.bytes;
}

export interface BaselineFile {
  readonly path: string;
  readonly content: string;
}

export function hashPublicationBaseline(files: readonly BaselineFile[]): string {
  const canonical = [...files]
    .map((file) => ({ path: normalizeContentPath(file.path), sha256: sha256Hex(file.content) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return sha256Hex(canonical.map((file) => `${file.path}\0${file.sha256}`).join('\n'));
}

export function diffResearchBaselines(
  expected: readonly BaselineFile[],
  current: readonly BaselineFile[]
): BaselineDiff {
  const expectedHashes = new Map(
    expected.map((file) => [normalizeContentPath(file.path), sha256Hex(file.content)])
  );
  const currentHashes = new Map(
    current.map((file) => [normalizeContentPath(file.path), sha256Hex(file.content)])
  );
  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];
  for (const [filePath, hash] of currentHashes) {
    const previous = expectedHashes.get(filePath);
    if (previous === undefined) {
      added.push(filePath);
    } else if (previous !== hash) {
      modified.push(filePath);
    }
  }
  for (const filePath of expectedHashes.keys()) {
    if (!currentHashes.has(filePath)) removed.push(filePath);
  }
  const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return {
    added: added.sort(byPath),
    removed: removed.sort(byPath),
    modified: modified.sort(byPath),
  };
}

function formatBaselineDiff(diff: BaselineDiff | undefined): string {
  if (diff === undefined) return '';
  const parts: string[] = [];
  if (diff.added.length > 0) parts.push(`added: ${diff.added.join(', ')}`);
  if (diff.removed.length > 0) parts.push(`removed: ${diff.removed.join(', ')}`);
  if (diff.modified.length > 0) parts.push(`modified: ${diff.modified.join(', ')}`);
  return parts.length === 0 ? '' : ` (${parts.join('; ')})`;
}

function baselineChangedError(
  expectedHash: string,
  currentHash: string,
  diff?: BaselineDiff
): PublicationError {
  return new PublicationError(
    'baseline_changed',
    `global baseline hash ${currentHash} differs from the locked baseline ${expectedHash}${formatBaselineDiff(diff)}`,
    {
      fix: 're-read the active generation and rerun merged-view and closure validation',
      ...(diff === undefined ? {} : { baseline_diff: diff }),
    }
  );
}

async function listScopedFiles(root: string, subdir: string): Promise<Array<{ path: string; absolute: string }>> {
  const dir = path.join(root, subdir);
  if (!(await pathExists(dir))) return [];
  const collected: Array<{ path: string; absolute: string }> = [];
  const visit = async (current: string): Promise<void> => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      collected.push({
        path: path.relative(root, absolute).split(path.sep).join('/'),
        absolute,
      });
    }
  };
  await visit(dir);
  return collected.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export interface ResearchBaseline {
  readonly hash: string;
  readonly files: readonly BaselineFile[];
}

export async function captureResearchBaseline(root: string): Promise<ResearchBaseline> {
  const discovered = (
    await Promise.all(PUBLICATION_PREFIXES.map((prefix) => listScopedFiles(root, prefix)))
  ).flat();
  const files: BaselineFile[] = [];
  for (const entry of discovered) {
    files.push({ path: entry.path, content: await fs.readFile(entry.absolute, 'utf8') });
  }
  const active = await readManifestIfPresent(root);
  if (active !== undefined) {
    files.push({ path: path.posix.join(PUBLICATION_DIRNAME, 'current.yaml'), content: canonicalJson(active) });
  }
  return { hash: hashPublicationBaseline(files), files };
}

export interface MergedResearchViewInput {
  readonly global_documents: readonly ResearchOrgDocument[];
  readonly local_documents: readonly ResearchOrgDocument[];
  readonly events?: readonly ReasoningEvent[];
}

export interface MergedResearchConflict {
  readonly entity_uuid: string;
  readonly global_path: string;
  readonly local_path: string;
}

export interface RefutationImpact {
  readonly entity_uuid: string;
  readonly status: 'needs_reverification';
  readonly via: readonly string[];
}

export interface MergedResearchView {
  readonly graph: ReasoningGraphResult;
  readonly conflicts: readonly MergedResearchConflict[];
  readonly refutation_impact: ReadonlyMap<string, RefutationImpact>;
  readonly valid: boolean;
}

function entityIdsByDocument(
  documents: readonly ResearchOrgDocument[]
): Map<string, string> {
  const ids = new Map<string, string>();
  for (const document of documents) {
    for (const record of document.records) {
      if (!UUID_REGEX.test(record.uuid)) continue;
      const id = record.uuid.toLowerCase();
      if (!ids.has(id)) ids.set(id, document.sourcePath);
    }
  }
  return ids;
}

/**
 * Propagates each REFUTES edge through the reverse support closure of the
 * merged graph. Records only derived status; immutable records stay untouched.
 */
function deriveRefutationImpact(graph: ReasoningGraphResult): Map<string, RefutationImpact> {
  const impact = new Map<string, RefutationImpact>();
  for (const [entityId, derived] of graph.derivedStatuses) {
    const via = derived.reasons.flatMap((reason) =>
      reason.startsWith('refuted_by:') ? [reason.slice('refuted_by:'.length)] : []
    );
    if (via.length === 0) continue;
    impact.set(entityId, {
      entity_uuid: entityId,
      status: 'needs_reverification',
      via,
    });
  }
  return impact;
}

export function buildMergedResearchView(input: MergedResearchViewInput): MergedResearchView {
  const graph = validateReasoningGraph(
    [...input.global_documents, ...input.local_documents],
    input.events ?? []
  );
  const refutationImpact = deriveRefutationImpact(graph);
  const globalIds = entityIdsByDocument(input.global_documents);
  const localIds = entityIdsByDocument(input.local_documents);
  const conflicts: MergedResearchConflict[] = [];
  for (const [entityId, localPath] of localIds) {
    const globalPath = globalIds.get(entityId);
    if (globalPath === undefined) continue;
    conflicts.push({ entity_uuid: entityId, global_path: globalPath, local_path: localPath });
  }
  return {
    graph,
    conflicts,
    refutation_impact: refutationImpact,
    valid: graph.valid && conflicts.length === 0,
  };
}

export type ResearchClosureReasonCode =
  | 'missing_entity'
  | 'cycle'
  | 'structural_invalid'
  | 'hypothesis_unsettled'
  | 'experiment_archived'
  | 'experiment_not_completed'
  | 'derived_pending_review'
  | 'derived_needs_reverification'
  | 'refuted_dependency';

export interface ResearchClosureReason {
  readonly code: ResearchClosureReasonCode;
  readonly entity_uuid?: string;
  readonly path: readonly string[];
  readonly detail?: string;
}

export interface ResearchClosureRoot {
  readonly root_uuid: string;
  readonly closed: boolean;
  readonly reasons: readonly ResearchClosureReason[];
  readonly visited: readonly string[];
}

export interface ResearchClosureEvaluation {
  readonly closed: boolean;
  readonly roots: readonly ResearchClosureRoot[];
  readonly reasons: readonly ResearchClosureReason[];
}

function structuralClosureReasons(
  diagnostics: readonly ReasoningDiagnostic[],
  visited: ReadonlySet<string>
): ResearchClosureReason[] {
  return diagnostics
    .filter(
      (entry) =>
        (entry.entityId !== undefined && visited.has(entry.entityId.toLowerCase())) ||
        (entry.code === 'cycle_detected' &&
          (entry.path ?? []).some((id) => visited.has(id.toLowerCase())))
    )
    .map((entry) => ({
      code: 'structural_invalid' as const,
      entity_uuid: entry.entityId,
      path: entry.path ?? (entry.entityId === undefined ? [] : [entry.entityId]),
      detail: entry.code,
    }));
}

function diagnoseClosureRecord(
  record: ResearchRecord,
  graph: ReasoningGraphResult,
  refutingSources: ReadonlyMap<string, readonly string[]>
): ResearchClosureReason[] {
  const id = record.uuid.toLowerCase();
  const reasons: ResearchClosureReason[] = [];
  const derived = graph.derivedStatuses.get(id);
  if (derived?.status === 'needs_reverification') {
    reasons.push({
      code: 'derived_needs_reverification',
      entity_uuid: id,
      path: [id],
      detail: derived.reasons.join(', '),
    });
  }
  if (derived?.status === 'pending_review') {
    reasons.push({
      code: 'derived_pending_review',
      entity_uuid: id,
      path: [id],
      detail: derived.reasons.join(', '),
    });
  }
  for (const source of refutingSources.get(id) ?? []) {
    reasons.push({
      code: 'refuted_dependency',
      entity_uuid: id,
      path: [source, id],
      detail: `record is refuted by ${source}`,
    });
  }
  if (record.type === 'HYP') {
    const state = record.properties.STATE ?? '';
    if (!SETTLED_HYPOTHESIS_STATES.has(state)) {
      reasons.push({
        code: 'hypothesis_unsettled',
        entity_uuid: id,
        path: [id],
        detail: `HYP state '${state}' is not settled`,
      });
    }
  }
  if (record.type === 'EXP') {
    const state = record.properties.STATE ?? '';
    if (state === 'archived') {
      reasons.push({ code: 'experiment_archived', entity_uuid: id, path: [id], detail: 'EXP is archived' });
    } else if (state !== 'completed') {
      reasons.push({
        code: 'experiment_not_completed',
        entity_uuid: id,
        path: [id],
        detail: `EXP state '${state}' is not completed`,
      });
    }
  }
  return reasons;
}

export function declaredResearchClosureRoots(graph: ReasoningGraphResult): string[] {
  return [...graph.entities.values()]
    .filter(
      (record) =>
        record.type === 'CONC' &&
        (record.properties.ANSWER_FOR !== undefined || record.properties.ANSWER_KIND !== undefined)
    )
    .map((record) => record.uuid.toLowerCase());
}

export function evaluateResearchClosure(input: {
  readonly graph: ReasoningGraphResult;
  readonly root_uuids: readonly string[];
}): ResearchClosureEvaluation {
  const adjacency = buildSupportAdjacency(input.graph.entities, input.graph.relations);
  const refutingSources = new Map<string, string[]>();
  for (const edge of input.graph.relations) {
    if (edge.kind !== 'REFUTES') continue;
    const sources = refutingSources.get(edge.to) ?? [];
    sources.push(edge.from);
    refutingSources.set(edge.to, sources);
  }

  const roots: ResearchClosureRoot[] = [];
  for (const rawRoot of input.root_uuids) {
    const rootId = rawRoot.toLowerCase();
    const reasons: ResearchClosureReason[] = [];
    const visited = new Set<string>();
    const stack: string[] = [];

    const visit = (id: string): void => {
      const cycleStart = stack.indexOf(id);
      if (cycleStart >= 0) {
        reasons.push({
          code: 'cycle',
          entity_uuid: id,
          path: [...stack.slice(cycleStart), id],
        });
        return;
      }
      if (visited.has(id)) return;
      visited.add(id);
      const record = input.graph.entities.get(id);
      if (record === undefined) {
        reasons.push({ code: 'missing_entity', entity_uuid: id, path: [...stack, id] });
        return;
      }
      stack.push(id);
      reasons.push(...diagnoseClosureRecord(record, input.graph, refutingSources));
      for (const target of adjacency.get(id) ?? []) visit(target);
      stack.pop();
    };

    visit(rootId);
    reasons.push(...structuralClosureReasons(input.graph.diagnostics, visited));
    roots.push({
      root_uuid: rootId,
      closed: reasons.length === 0,
      reasons,
      visited: [...visited],
    });
  }

  const seen = new Set<string>();
  const reasons: ResearchClosureReason[] = [];
  for (const root of roots) {
    for (const reason of root.reasons) {
      const key = canonicalJson(reason);
      if (seen.has(key)) continue;
      seen.add(key);
      reasons.push(reason);
    }
  }
  return {
    closed: roots.every((root) => root.closed),
    roots,
    reasons,
  };
}

export type ArchiveRevalidationCode =
  | 'baseline_changed'
  | 'merge_conflict'
  | 'structural_invalid'
  | 'closure_open'
  | 'spec_fsm_invalid';

export interface ArchiveRevalidationDiagnostic {
  readonly code: ArchiveRevalidationCode;
  readonly message: string;
  readonly entity_uuid?: string;
  readonly next: string;
}

export interface ArchiveRevalidationInput {
  readonly lock_baseline_hash: string;
  readonly current_baseline_hash: string;
  readonly merged_view: MergedResearchView;
  readonly closure_root_uuids?: readonly string[];
  readonly spec_fsm: {
    readonly valid: boolean;
    readonly diagnostics?: readonly string[];
  };
}

export interface ArchiveRevalidationResult {
  readonly ok: boolean;
  readonly diagnostics: readonly ArchiveRevalidationDiagnostic[];
  readonly closure: ResearchClosureEvaluation;
}

export function revalidateResearchArchive(input: ArchiveRevalidationInput): ArchiveRevalidationResult {
  const diagnostics: ArchiveRevalidationDiagnostic[] = [];
  if (input.lock_baseline_hash !== input.current_baseline_hash) {
    diagnostics.push({
      code: 'baseline_changed',
      message: 'global baseline changed after the publication lock was acquired',
      next: 're-read the locked baseline and rerun merged-view and closure validation',
    });
  }
  for (const conflict of input.merged_view.conflicts) {
    diagnostics.push({
      code: 'merge_conflict',
      entity_uuid: conflict.entity_uuid,
      message: `entity UUID ${conflict.entity_uuid} exists in both ${conflict.global_path} and ${conflict.local_path}`,
      next: 'remove the duplicate local entity or reference the global UUID without re-creating it',
    });
  }
  if (!input.merged_view.graph.valid) {
    diagnostics.push({
      code: 'structural_invalid',
      message: `merged reasoning graph reports ${input.merged_view.graph.diagnostics.length} structural diagnostics`,
      next: 'fix dangling references, cycles, types and state before archiving',
    });
  }
  const rootUuids = input.closure_root_uuids ?? declaredResearchClosureRoots(input.merged_view.graph);
  const closure = evaluateResearchClosure({ graph: input.merged_view.graph, root_uuids: rootUuids });
  for (const reason of closure.reasons) {
    diagnostics.push({
      code: 'closure_open',
      ...(reason.entity_uuid === undefined ? {} : { entity_uuid: reason.entity_uuid }),
      message: `${reason.code}${reason.detail === undefined ? '' : `: ${reason.detail}`} at ${reason.path.join(' -> ')}`,
      next: 'serve the declared conclusion chain with settled hypotheses and completed experiments or drop it from this publication',
    });
  }
  if (!input.spec_fsm.valid) {
    diagnostics.push({
      code: 'spec_fsm_invalid',
      message: `spec or FSM validation failed: ${(input.spec_fsm.diagnostics ?? []).join(', ') || 'no diagnostics supplied'}`,
      next: 'rerun spec and FSM validation under the publication lock',
    });
  }
  return { ok: diagnostics.length === 0, diagnostics, closure };
}

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export interface PublicationLockOptions {
  readonly root: string;
  readonly timeout_ms?: number;
  readonly operator_confirmed_stale_token?: string;
  readonly is_process_alive?: (pid: number) => boolean;
}

export interface PublicationLockHandle {
  readonly lock_path: string;
  readonly token: string;
  release(): Promise<void>;
}

async function readLockOwner(lockPath: string): Promise<FileLockMetadata | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(lockPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let parsed: Partial<FileLockMetadata> | null;
  try {
    parsed = JSON.parse(raw) as Partial<FileLockMetadata> | null;
  } catch {
    // A truncated or partially written lock file carries no verifiable owner.
    return undefined;
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    typeof parsed.token !== 'string' ||
    parsed.token.length === 0 ||
    typeof parsed.pid !== 'number' ||
    !Number.isInteger(parsed.pid) ||
    parsed.pid <= 0 ||
    typeof parsed.hostname !== 'string' ||
    parsed.hostname.length === 0 ||
    typeof parsed.createdAt !== 'string' ||
    !ISO_TIMESTAMP_SCHEMA.safeParse(parsed.createdAt).success
  ) {
    return undefined;
  }
  return { token: parsed.token, pid: parsed.pid, hostname: parsed.hostname, createdAt: parsed.createdAt };
}

async function removeLockIfOwner(lockPath: string, owner: FileLockMetadata): Promise<boolean> {
  const current = await readLockOwner(lockPath);
  if (current === undefined || current.token !== owner.token) return false;
  await fs.rm(lockPath, { force: true });
  return true;
}

function lockError(
  lockPath: string,
  kind: 'create-failed' | 'timeout',
  info: FileLockErrorInfo
): PublicationError {
  if (kind === 'create-failed') {
    return new PublicationError(
      'lock_create_failed',
      `cannot create publication lock ${lockPath} (${(info.cause as NodeJS.ErrnoException | undefined)?.code ?? info.cause})`
    );
  }
  const ownerText = info.owner === undefined ? 'unknown holder' : `pid ${info.owner.pid} on ${info.owner.hostname}`;
  return new PublicationError('lock_busy', `publication lock ${lockPath} is held by ${ownerText}`, {
    fix: `wait for the holder to release ${lockPath}; reclaim only with proof the holder exited`,
    ...(info.owner === undefined ? {} : { owner: info.owner }),
  });
}

async function acquirePublicationLockOnce(
  options: PublicationLockOptions,
  retried: boolean
): Promise<PublicationLockHandle> {
  const lockPath = path.join(publicationDir(options.root), PUBLICATION_LOCK_FILENAME);
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  try {
    const handle = await acquireFileLock({
      lockPath,
      timeoutMs: options.timeout_ms ?? 5000,
      errorFor: (kind, info) => lockError(lockPath, kind, info),
    });
    const owner = await readLockOwner(lockPath);
    if (owner === undefined) {
      await releaseFileLock(handle, lockPath);
      throw new PublicationError(
        'lock_owner_unverifiable',
        `publication lock ${lockPath} was created without readable owner evidence`,
        { fix: 'inspect the lock file before retrying the publication' }
      );
    }
    return { lock_path: lockPath, token: owner.token, release: () => releaseFileLock(handle, lockPath) };
  } catch (error) {
    if (!(error instanceof PublicationError) || error.code !== 'lock_busy') throw error;
    const owner = await readLockOwner(lockPath);
    if (owner === undefined) {
      if (!(await pathExists(lockPath)) && !retried) return acquirePublicationLockOnce(options, true);
      throw new PublicationError(
        'lock_owner_unverifiable',
        `publication lock ${lockPath} exists without readable holder evidence`,
        { fix: 'inspect the lock file and confirm the holder exited before removing it' }
      );
    }
    const operatorOverride = options.operator_confirmed_stale_token === owner.token;
    if (!operatorOverride && owner.hostname !== os.hostname()) {
      throw new PublicationError(
        'lock_owner_unverifiable',
        `publication lock ${lockPath} is held on host ${owner.hostname}; local liveness cannot be verified`,
        { fix: 'confirm on the owning host that the process exited, then reclaim with the explicit lock token', owner }
      );
    }
    const alive = options.is_process_alive ?? defaultIsProcessAlive;
    if (!operatorOverride && alive(owner.pid)) throw error;
    if (!(await removeLockIfOwner(lockPath, owner))) throw error;
    if (retried) throw error;
    return acquirePublicationLockOnce(options, true);
  }
}

export function acquirePublicationLock(options: PublicationLockOptions): Promise<PublicationLockHandle> {
  return acquirePublicationLockOnce(options, false);
}

export interface StagedPublicationFile {
  readonly path: string;
  readonly content: string;
}

export interface PublicationArchiveMove {
  readonly change: string;
  readonly from: string;
  readonly to: string;
}

export interface PublishResearchGenerationInput {
  readonly root: string;
  readonly generation: string;
  readonly files: readonly StagedPublicationFile[];
  readonly moves?: readonly PublicationArchiveMove[];
  readonly expected_baseline_hash?: string;
  readonly expected_baseline_files?: readonly BaselineFile[];
  readonly now?: Date;
  readonly lock_handle: PublicationLockHandle;
}

export interface PublicationMoveFailure {
  readonly change: string;
  readonly error: string;
}

export interface PublishResearchGenerationResult {
  readonly committed: true;
  readonly manifest: PublicationManifest;
  readonly manifest_path: string;
  readonly journal_path: string;
  readonly generation_dir: string;
  readonly move_failures: readonly PublicationMoveFailure[];
}

function validateGenerationId(generation: string): void {
  if (!GENERATION_ID_REGEX.test(generation)) {
    throw new PublicationError(
      'invalid_generation_id',
      `generation '${generation}' must match [0-9a-z][0-9a-z.-]*`
    );
  }
}

function validateMoves(moves: readonly PublicationArchiveMove[]): ArchiveMovePlan[] {
  return moves.map((move) => {
    if (!isSafeRelativePath(move.from) || !isSafeRelativePath(move.to)) {
      throw new PublicationError('invalid_archive_move', `archive move for '${move.change}' must use relative paths`);
    }
    if (!move.from.startsWith('changes/') || move.from.startsWith('changes/archive/') || !move.to.startsWith('changes/archive/')) {
      throw new PublicationError(
        'invalid_archive_move',
        `archive move for '${move.change}' must move an active changes/... directory into changes/archive/...`
      );
    }
    return { change: move.change, from: move.from, to: move.to };
  });
}

async function applyArchiveMove(root: string, move: ArchiveMovePlan): Promise<void> {
  const fromPath = absoluteRelativePath(root, move.from);
  const toPath = absoluteRelativePath(root, move.to);
  const fromExists = await pathExists(fromPath);
  const toExists = await pathExists(toPath);
  if (!fromExists && toExists) return;
  if (fromExists && toExists) {
    throw new PublicationError(
      'archive_move_conflict',
      `both ${move.from} and ${move.to} exist for change '${move.change}'`,
      { fix: 'inspect both directories and reconcile the archive move manually' }
    );
  }
  if (!fromExists) {
    throw new PublicationError('archive_move_missing', `archive move source ${move.from} does not exist`);
  }
  await fs.mkdir(path.dirname(toPath), { recursive: true });
  await fs.rename(fromPath, toPath);
}

async function executePendingMoves(
  root: string,
  journal: PublicationJournal,
  journalRelative: string
): Promise<PublicationMoveFailure[]> {
  const failures: PublicationMoveFailure[] = [];
  let changed = false;
  for (const move of journal.moves) {
    if (move.status === 'done') continue;
    try {
      await applyArchiveMove(root, move);
      move.status = 'done';
      changed = true;
    } catch (error) {
      failures.push({ change: move.change, error: (error as Error).message });
    }
  }
  if (changed) {
    await writeJournal(root, journalRelative, journal);
  }
  return failures;
}

function lockNotHeld(generation: string, lockPath: string): PublicationError {
  return new PublicationError(
    'lock_not_held',
    `publication of generation '${generation}' requires the exclusive lock token at ${lockPath}`,
    { fix: 'acquire the publication lock and commit through publishResearchArchive' }
  );
}

export async function publishResearchGeneration(
  input: PublishResearchGenerationInput
): Promise<PublishResearchGenerationResult> {
  validateGenerationId(input.generation);
  if (input.lock_handle === undefined) throw lockNotHeld(input.generation, publicationManifestPath(input.root));
  const lockOwner = await readLockOwner(input.lock_handle.lock_path);
  if (
    input.lock_handle.lock_path !== path.join(publicationDir(input.root), PUBLICATION_LOCK_FILENAME) ||
    lockOwner === undefined ||
    lockOwner.token !== input.lock_handle.token
  ) {
    throw lockNotHeld(input.generation, input.lock_handle.lock_path);
  }
  const root = input.root;
  const pubDir = publicationDir(root);
  const generationDir = path.join(pubDir, 'generations', input.generation);
  if (await pathExists(generationDir)) {
    throw new PublicationError('generation_exists', `generation '${input.generation}' already exists`);
  }

  const stagedPaths = new Map<string, string>();
  for (const file of input.files) {
    const normalized = normalizeContentPath(file.path);
    if (!isSafeRelativePath(normalized) || !PUBLICATION_PREFIXES.some((prefix) => normalized.startsWith(`${prefix}/`))) {
      throw new PublicationError(
        'invalid_staged_path',
        `staged path '${file.path}' must be a relative path under research/, specs/ or fsms/`
      );
    }
    if (stagedPaths.has(normalized)) {
      throw new PublicationError('duplicate_staged_path', `staged path '${normalized}' appears more than once`);
    }
    stagedPaths.set(normalized, file.content);
  }

  const journalRelative = path.posix.join(PUBLICATION_DIRNAME, 'journal', `${input.generation}.yaml`);
  const manifestPath = publicationManifestPath(root);
  const journalPath = absoluteRelativePath(root, journalRelative);
  if (await pathExists(journalPath)) {
    throw new PublicationError('generation_exists', `journal for generation '${input.generation}' already exists`);
  }
  const createdAt = (input.now ?? new Date()).toISOString();
  const files: PublicationFileEntry[] = [...stagedPaths.keys()].sort().map((stagedPath) => {
    const content = stagedPaths.get(stagedPath)!;
    return { path: stagedPath, sha256: sha256Hex(content), bytes: Buffer.byteLength(content, 'utf8') };
  });
  const moves = validateMoves(input.moves ?? []);
  const manifest: PublicationManifest = {
    version: PUBLICATION_MANIFEST_VERSION,
    generation: input.generation,
    journal: journalRelative,
    created_at: createdAt,
    files,
    moves,
  };
  const journal: PublicationJournal = {
    version: PUBLICATION_JOURNAL_VERSION,
    generation: input.generation,
    status: 'staged',
    manifest_sha256: publicationManifestHash(manifest),
    created_at: createdAt,
    files,
    moves: moves.map((move) => ({ ...move, status: 'pending' })),
  };

  let journalWritten = false;
  let manifestCommitted = false;
  try {
    await fs.mkdir(path.dirname(generationDir), { recursive: true });
    await fs.mkdir(generationDir, { recursive: false });
    for (const [stagedPath, content] of stagedPaths) {
      const target = absoluteRelativePath(path.join(root, PUBLICATION_DIRNAME, 'generations', input.generation), stagedPath);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await writeFileAtomically(target, content, { mode: 0o644 });
    }
    await writeJournal(root, journalRelative, journal);
    journalWritten = true;
    if (input.expected_baseline_hash !== undefined) {
      const preCommitBaseline = await captureResearchBaseline(root);
      if (preCommitBaseline.hash !== input.expected_baseline_hash) {
        const diff =
          input.expected_baseline_files === undefined
            ? undefined
            : diffResearchBaselines(input.expected_baseline_files, preCommitBaseline.files);
        throw baselineChangedError(input.expected_baseline_hash, preCommitBaseline.hash, diff);
      }
    }
    await writeFileAtomically(manifestPath, stringifyYaml(manifest), { mode: 0o644 });
    manifestCommitted = true;
    journal.status = 'committed';
    await writeJournal(root, journalRelative, journal);
  } catch (error) {
    if (manifestCommitted) {
      throw new PublicationError(
        'journal_invalid',
        `active manifest ${manifestPath} was committed but its journal could not record the commit: ${(error as Error).message}`,
        { fix: `recover with the existing journal at ${journalPath}; the new generation is already visible`, committed: true }
      );
    }
    await fs.rm(generationDir, { recursive: true, force: true }).catch(() => undefined);
    if (journalWritten) await fs.rm(journalPath, { force: true }).catch(() => undefined);
    throw error;
  }

  const moveFailures = await executePendingMoves(root, journal, journalRelative);
  return {
    committed: true,
    manifest,
    manifest_path: manifestPath,
    journal_path: journalPath,
    generation_dir: generationDir,
    move_failures: moveFailures,
  };
}

export interface RecoverPublicationResult {
  readonly status:
    | 'no_publication'
    | 'journal_generation_mismatch'
    | 'journal_manifest_mismatch'
    | 'generation_incomplete'
    | 'moves_completed'
    | 'moves_pending';
  readonly completed_moves: readonly string[];
  readonly cleaned_generations: readonly string[];
  readonly failures: readonly PublicationMoveFailure[];
}

export async function recoverPublication(
  root: string,
  options: {
    readonly lock_timeout_ms?: number;
    readonly operator_confirmed_stale_token?: string;
    readonly is_process_alive?: (pid: number) => boolean;
  } = {}
): Promise<RecoverPublicationResult> {
  const lock = await acquirePublicationLock({
    root,
    ...(options.lock_timeout_ms === undefined ? {} : { timeout_ms: options.lock_timeout_ms }),
    ...(options.operator_confirmed_stale_token === undefined
      ? {}
      : { operator_confirmed_stale_token: options.operator_confirmed_stale_token }),
    ...(options.is_process_alive === undefined ? {} : { is_process_alive: options.is_process_alive }),
  });
  try {
    return await recoverPublicationUnderLock(root);
  } finally {
    await lock.release();
  }
}

async function cleanupStagedJournalsUnderLock(
  root: string,
  activeManifest?: PublicationManifest
): Promise<string[]> {
  const journalDir = path.join(publicationDir(root), 'journal');
  if (!(await pathExists(journalDir))) return [];
  const entries = await fs.readdir(journalDir, { withFileTypes: true });
  const cleaned: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.yaml')) continue;
    const journalRelative = path.posix.join(PUBLICATION_DIRNAME, 'journal', entry.name);
    if (activeManifest !== undefined && journalRelative === activeManifest.journal) continue;
    const journal = await readJournal(root, journalRelative);
    if (entry.name !== `${journal.generation}.yaml`) {
      throw new PublicationError(
        'journal_generation_mismatch',
        `journal file '${journalRelative}' declares generation '${journal.generation}'`,
        { fix: 'inspect the mismatched journal before retrying recovery' }
      );
    }
    if (activeManifest !== undefined && journal.generation === activeManifest.generation) continue;
    if (journal.status !== 'staged') continue;
    await fs.rm(path.join(publicationDir(root), 'generations', journal.generation), { recursive: true, force: true });
    await fs.rm(absoluteRelativePath(root, journalRelative), { force: true });
    cleaned.push(journal.generation);
  }
  return cleaned.sort();
}

async function recoverPublicationUnderLock(root: string): Promise<RecoverPublicationResult> {
  const manifest = await readManifestIfPresent(root);
  if (manifest === undefined) {
    const cleaned = await cleanupStagedJournalsUnderLock(root);
    return { status: 'no_publication', completed_moves: [], cleaned_generations: cleaned, failures: [] };
  }
  const journal = await readJournal(root, manifest.journal);
  if (journal.generation !== manifest.generation) {
    return { status: 'journal_generation_mismatch', completed_moves: [], cleaned_generations: [], failures: [] };
  }
  if (journal.manifest_sha256 !== publicationManifestHash(manifest)) {
    return { status: 'journal_manifest_mismatch', completed_moves: [], cleaned_generations: [], failures: [] };
  }
  if (journal.status === 'staged') {
    journal.status = 'committed';
    await writeJournal(root, manifest.journal, journal);
  }
  for (const entry of manifest.files) {
    const target = absoluteRelativePath(
      path.join(publicationDir(root), 'generations', manifest.generation),
      entry.path
    );
    if (!(await pathExists(target))) {
      return {
        status: 'generation_incomplete',
        completed_moves: [],
        cleaned_generations: [],
        failures: [{ change: `<generation:${manifest.generation}>`, error: `generation file ${entry.path} is missing` }],
      };
    }
    const content = await fs.readFile(target);
    if (!verifyFileEntry(entry, content)) {
      return {
        status: 'generation_incomplete',
        completed_moves: [],
        cleaned_generations: [],
        failures: [
          {
            change: `<generation:${manifest.generation}>`,
            error: `generation file ${entry.path} does not match its recorded hash`,
          },
        ],
      };
    }
  }
  const cleaned = await cleanupStagedJournalsUnderLock(root, manifest);
  const pendingBefore = journal.moves.filter((move) => move.status === 'pending').map((move) => move.change);
  const failures = await executePendingMoves(root, journal, manifest.journal);
  const completed = pendingBefore.filter((change) => !failures.some((failure) => failure.change === change));
  return {
    status: failures.length > 0 ? 'moves_pending' : 'moves_completed',
    completed_moves: completed,
    cleaned_generations: cleaned,
    failures,
  };
}

export async function discardUncommittedGeneration(
  root: string,
  generation: string,
  options: { readonly lock_timeout_ms?: number; readonly operator_confirmed_stale_token?: string } = {}
): Promise<boolean> {
  validateGenerationId(generation);
  const lock = await acquirePublicationLock({
    root,
    ...(options.lock_timeout_ms === undefined ? {} : { timeout_ms: options.lock_timeout_ms }),
    ...(options.operator_confirmed_stale_token === undefined
      ? {}
      : { operator_confirmed_stale_token: options.operator_confirmed_stale_token }),
  });
  try {
    const active = await readManifestIfPresent(root);
    if (active?.generation === generation) return false;
    const generationDir = path.join(publicationDir(root), 'generations', generation);
    const journalPath = path.join(publicationDir(root), 'journal', `${generation}.yaml`);
    if (!(await pathExists(generationDir))) return false;
    const journalRelative = path.posix.join(PUBLICATION_DIRNAME, 'journal', `${generation}.yaml`);
    if (await pathExists(journalPath)) {
      const journal = await readJournal(root, journalRelative);
      if (journal.generation !== generation || journal.status !== 'staged') return false;
    }
    await fs.rm(generationDir, { recursive: true, force: true });
    await fs.rm(journalPath, { force: true });
    return true;
  } finally {
    await lock.release();
  }
}

export interface LockedResearchPublicationInput {
  readonly root: string;
  readonly generation: string;
  readonly expected_baseline_hash: string;
  readonly expected_baseline_files?: readonly BaselineFile[];
  readonly global_documents: readonly ResearchOrgDocument[];
  readonly local_documents: readonly ResearchOrgDocument[];
  readonly events?: readonly ReasoningEvent[];
  readonly closure_root_uuids?: readonly string[];
  readonly spec_fsm: ArchiveRevalidationInput['spec_fsm'];
  readonly files: readonly StagedPublicationFile[];
  readonly moves?: readonly PublicationArchiveMove[];
  readonly now?: Date;
  readonly lock_timeout_ms?: number;
  readonly operator_confirmed_stale_token?: string;
  readonly is_process_alive?: (pid: number) => boolean;
}

export async function publishResearchArchive(
  input: LockedResearchPublicationInput
): Promise<PublishResearchGenerationResult> {
  const lock = await acquirePublicationLock({
    root: input.root,
    ...(input.lock_timeout_ms === undefined ? {} : { timeout_ms: input.lock_timeout_ms }),
    ...(input.operator_confirmed_stale_token === undefined
      ? {}
      : { operator_confirmed_stale_token: input.operator_confirmed_stale_token }),
    ...(input.is_process_alive === undefined ? {} : { is_process_alive: input.is_process_alive }),
  });
  try {
    const currentBaseline = await captureResearchBaseline(input.root);
    if (currentBaseline.hash !== input.expected_baseline_hash) {
      const diff =
        input.expected_baseline_files === undefined
          ? undefined
          : diffResearchBaselines(input.expected_baseline_files, currentBaseline.files);
      throw baselineChangedError(input.expected_baseline_hash, currentBaseline.hash, diff);
    }
    const mergedView = buildMergedResearchView({
      global_documents: input.global_documents,
      local_documents: input.local_documents,
      ...(input.events === undefined ? {} : { events: input.events }),
    });
    const revalidation = revalidateResearchArchive({
      lock_baseline_hash: input.expected_baseline_hash,
      current_baseline_hash: currentBaseline.hash,
      merged_view: mergedView,
      ...(input.closure_root_uuids === undefined ? {} : { closure_root_uuids: input.closure_root_uuids }),
      spec_fsm: input.spec_fsm,
    });
    if (!revalidation.ok) {
      throw new PublicationError(
        'archive_revalidation_failed',
        `archive revalidation rejected the increment: ${revalidation.diagnostics.map((diagnostic) => `${diagnostic.code} (${diagnostic.message})`).join('; ')}`,
        { fix: 'resolve each reported diagnostic and rerun publication under the lock' }
      );
    }
    return await publishResearchGeneration({
      root: input.root,
      generation: input.generation,
      files: input.files,
      lock_handle: lock,
      expected_baseline_hash: currentBaseline.hash,
      expected_baseline_files: currentBaseline.files,
      ...(input.moves === undefined ? {} : { moves: input.moves }),
      ...(input.now === undefined ? {} : { now: input.now }),
    });
  } finally {
    await lock.release();
  }
}

export interface ActivePublication {
  readonly manifest: PublicationManifest;
  readonly generation_dir: string;
}

export async function readActivePublication(root: string): Promise<ActivePublication | undefined> {
  const manifest = await readManifestIfPresent(root);
  if (manifest === undefined) return undefined;
  return {
    manifest,
    generation_dir: path.join(publicationDir(root), 'generations', manifest.generation),
  };
}

export interface ActivePublicationFile {
  readonly entry: PublicationFileEntry;
  readonly content: string;
}

export async function readActivePublicationFile(root: string, relativePath: string): Promise<ActivePublicationFile> {
  const active = await readActivePublication(root);
  if (active === undefined) {
    throw new PublicationError('manifest_missing', `no active publication manifest under ${publicationDir(root)}`);
  }
  const normalized = normalizeContentPath(relativePath);
  return readGenerationFile(active, normalized);
}

async function readGenerationFile(active: ActivePublication, entryPath: string): Promise<ActivePublicationFile> {
  const entry = active.manifest.files.find((candidate) => candidate.path === entryPath);
  if (entry === undefined) {
    throw new PublicationError(
      'file_not_in_generation',
      `path '${entryPath}' is not in generation ${active.manifest.generation}`
    );
  }
  const content = await fs.readFile(absoluteRelativePath(active.generation_dir, entry.path));
  if (!verifyFileEntry(entry, content)) {
    throw new PublicationError(
      'file_hash_mismatch',
      `generation file '${entry.path}' does not match its recorded hash`,
      { fix: 'repair the generation from the journal or restore an intact generation before reading' }
    );
  }
  return { entry, content: content.toString('utf8') };
}

export async function listActivePublicationFiles(
  root: string,
  prefix?: PublicationPrefix
): Promise<readonly ActivePublicationFile[]> {
  const active = await readActivePublication(root);
  if (active === undefined) {
    throw new PublicationError('manifest_missing', `no active publication manifest under ${publicationDir(root)}`);
  }
  const entries =
    prefix === undefined
      ? active.manifest.files
      : active.manifest.files.filter((entry) => entry.path.startsWith(`${prefix}/`));
  return Promise.all(entries.map((entry) => readGenerationFile(active, entry.path)));
}

export function listActiveResearchFiles(root: string): Promise<readonly ActivePublicationFile[]> {
  return listActivePublicationFiles(root, 'research');
}
