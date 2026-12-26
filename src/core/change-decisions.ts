import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import { FileSystemUtils } from '../utils/file-system.js';
import type { StoreDiagnostic } from './store/errors.js';
import { formatZodIssues } from './zod-issues.js';

export const CHANGE_DECISIONS_FILENAME = 'decisions.yaml';
export const CHANGE_DECISIONS_FORMAT_VERSION = 2 as const;

export const DECISION_DECIDERS = ['planner_or_coordinator', 'human'] as const;
export type DecisionDecider = (typeof DECISION_DECIDERS)[number];

export const DECISION_DECIDER_STATUSES = [
  'auto_resolution_pending',
  'needs_you_active',
  'decided',
  'escalated_to_human',
] as const;
export type DecisionDeciderStatus = (typeof DECISION_DECIDER_STATUSES)[number];

export const DECISION_BLOCKER_SOURCES = [
  'decision_node',
  'upstream_decision_node',
] as const;
export type DecisionBlockerSource = (typeof DECISION_BLOCKER_SOURCES)[number];

export const DECISION_OUTCOMES = ['decided', 'escalated_to_human'] as const;
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number];

const MIN_SLUG_LENGTH = 3;
const KEBAB_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SNAKE_SLUG_RE = /^[a-z0-9]+(?:_[a-z0-9]+)*$/u;
const SEMANTIC_WORD_RE = /[a-z]{2}/u;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// Reject unhyphenated 32-hex UUIDs as well as canonical hyphenated UUIDs.
const COMPACT_UUID_RE = /^[0-9a-f]{32}$/iu;
const RESUME_STATE_RE = /^[A-Za-z][A-Za-z0-9_-]*$/u;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
export const NEEDS_YOU_ID_RE = /^needs-you-[1-9][0-9]*$/u;

export type ChangeDecisionErrorCode =
  | 'invalid_path'
  | 'invalid_change_dir'
  | 'invalid_decisions_file'
  | 'invalid_slug'
  | 'duplicate_option_slug'
  | 'empty_reason'
  | 'empty_field'
  | 'invalid_resume_state'
  | 'already_pending'
  | 'already_escalated'
  | 'no_pending_decision'
  | 'unknown_slug'
  | 'missing_needs_you_id'
  | 'invalid_needs_you_id'
  | 'needs_you_mismatch'
  | 'invalid_decider_state'
  | 'io_error';

export class ChangeDecisionError extends Error {
  readonly diagnostic: StoreDiagnostic;

  constructor(
    message: string,
    public readonly code: ChangeDecisionErrorCode,
    public readonly decisionsPath: string,
    public readonly cause?: Error
  ) {
    super(message);
    this.name = 'ChangeDecisionError';
    this.diagnostic = {
      severity: 'error',
      code,
      message,
    };
  }
}

function getDecisionSlugProblem(value: string): string | null {
  if (value.length < MIN_SLUG_LENGTH) {
    return `Decision slug '${value}' must be at least ${MIN_SLUG_LENGTH} characters; bare letter or short labels such as A/B/C are not allowed`;
  }
  if (UUID_RE.test(value) || COMPACT_UUID_RE.test(value)) {
    return `Decision slug '${value}' must be a semantic name, not a UUID`;
  }
  if (!KEBAB_SLUG_RE.test(value) && !SNAKE_SLUG_RE.test(value)) {
    return `Decision slug '${value}' must be lowercase kebab-case or snake_case`;
  }
  if (!SEMANTIC_WORD_RE.test(value)) {
    return `Decision slug '${value}' must contain a semantic word (at least two consecutive lowercase letters)`;
  }
  return null;
}

const DecisionSlugSchema = z.string().superRefine((value, ctx) => {
  const problem = getDecisionSlugProblem(value);
  if (problem !== null) {
    ctx.addIssue({ code: 'custom', message: problem });
  }
});

const NonEmptyTrimmedStringSchema = z
  .string()
  .trim()
  .min(1, { message: 'must not be empty' });

const ResumeStateSchema = NonEmptyTrimmedStringSchema.regex(RESUME_STATE_RE, {
  message: 'must be a phase token starting with a letter',
});

const TimestampSchema = z
  .string()
  .regex(ISO_TIMESTAMP_RE, { message: 'must be an ISO 8601 timestamp' })
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: 'must be a valid calendar timestamp',
  });

const RecordUuidSchema = z
  .string()
  .regex(UUID_RE, { message: 'must be a UUID' });

const NeedsYouIdSchema = z
  .string()
  .regex(NEEDS_YOU_ID_RE, {
    message: 'must match needs-you-<seq> (positive integer without leading zeros)',
  });

export const DecisionOptionSchema = z
  .object({
    slug: DecisionSlugSchema,
    summary: NonEmptyTrimmedStringSchema,
  })
  .strict();

export type DecisionOption = z.infer<typeof DecisionOptionSchema>;

export const PendingDecisionSchema = z
  .object({
    id: RecordUuidSchema,
    node_id: NonEmptyTrimmedStringSchema.optional(),
    title: NonEmptyTrimmedStringSchema.optional(),
    question: NonEmptyTrimmedStringSchema,
    reason: NonEmptyTrimmedStringSchema,
    resume_state: ResumeStateSchema,
    blocker_source: z.enum(DECISION_BLOCKER_SOURCES).optional(),
    blocked_task_id: NonEmptyTrimmedStringSchema.optional(),
    decider: z.enum(DECISION_DECIDERS),
    decider_status: z.enum(DECISION_DECIDER_STATUSES),
    needs_you_id: NeedsYouIdSchema.optional(),
    options: z
      .array(DecisionOptionSchema)
      .min(1, { message: 'must include at least one option' })
      .superRefine((options, ctx) => {
        const seen = new Set<string>();
        for (const [index, option] of options.entries()) {
          if (seen.has(option.slug)) {
            ctx.addIssue({
              code: 'custom',
              path: [index, 'slug'],
              message: `Duplicate option slug '${option.slug}'`,
            });
          }
          seen.add(option.slug);
        }
      }),
    created_at: TimestampSchema,
  })
  .strict()
  .superRefine((pending, ctx) => {
    const hasNodeId = pending.node_id !== undefined;
    const hasTitle = pending.title !== undefined;
    const hasBlockerSource = pending.blocker_source !== undefined;
    if ((hasNodeId || hasTitle || hasBlockerSource) && !(hasNodeId && hasTitle && hasBlockerSource)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Task-level pending decisions must include node_id, title, and blocker_source together',
      });
    }
    if (pending.blocker_source === 'upstream_decision_node' && pending.blocked_task_id === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['blocked_task_id'],
        message: "blocked_task_id is required when blocker_source is 'upstream_decision_node'",
      });
    }
    if (pending.blocker_source !== 'upstream_decision_node' && pending.blocked_task_id !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['blocked_task_id'],
        message: "blocked_task_id is only allowed when blocker_source is 'upstream_decision_node'",
      });
    }
    if (pending.decider_status === 'auto_resolution_pending') {
      if (pending.decider !== 'planner_or_coordinator') {
        ctx.addIssue({
          code: 'custom',
          path: ['decider'],
          message: "decider must be 'planner_or_coordinator' when decider_status is 'auto_resolution_pending'",
        });
      }
      if (pending.needs_you_id !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['needs_you_id'],
          message: "needs_you_id is not allowed when decider_status is 'auto_resolution_pending'",
        });
      }
    } else if (pending.decider_status === 'needs_you_active') {
      if (pending.decider !== 'human') {
        ctx.addIssue({
          code: 'custom',
          path: ['decider'],
          message: "decider must be 'human' when decider_status is 'needs_you_active'",
        });
      }
      if (pending.needs_you_id === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['needs_you_id'],
          message: "needs_you_id is required when decider_status is 'needs_you_active'",
        });
      }
    } else {
      ctx.addIssue({
        code: 'custom',
        path: ['decider_status'],
        message: `Pending decision cannot have terminal decider_status '${pending.decider_status}'`,
      });
    }
  });

export type PendingDecision = z.infer<typeof PendingDecisionSchema>;

export const DecidedDecisionHistoryEntrySchema = z
  .object({
    outcome: z.literal('decided'),
    node_id: NonEmptyTrimmedStringSchema.optional(),
    title: NonEmptyTrimmedStringSchema.optional(),
    question: NonEmptyTrimmedStringSchema,
    reason: NonEmptyTrimmedStringSchema,
    resume_state: ResumeStateSchema,
    selected_slug: DecisionSlugSchema,
    decision_reason: NonEmptyTrimmedStringSchema,
    decider: z.enum(DECISION_DECIDERS),
    needs_you_id: NeedsYouIdSchema.optional(),
    decided_at: TimestampSchema,
  })
  .strict();

export type DecidedDecisionHistoryEntry = z.infer<typeof DecidedDecisionHistoryEntrySchema>;

export const EscalatedDecisionHistoryEntrySchema = z
  .object({
    outcome: z.literal('escalated_to_human'),
    node_id: NonEmptyTrimmedStringSchema.optional(),
    title: NonEmptyTrimmedStringSchema.optional(),
    question: NonEmptyTrimmedStringSchema,
    reason: NonEmptyTrimmedStringSchema,
    resume_state: ResumeStateSchema,
    escalation_reason: NonEmptyTrimmedStringSchema,
    decider: z.literal('human'),
    needs_you_id: NeedsYouIdSchema,
    escalated_at: TimestampSchema,
  })
  .strict();

export type EscalatedDecisionHistoryEntry = z.infer<typeof EscalatedDecisionHistoryEntrySchema>;

export const DecisionHistoryEntrySchema = z.discriminatedUnion('outcome', [
  DecidedDecisionHistoryEntrySchema,
  EscalatedDecisionHistoryEntrySchema,
]);

export type DecisionHistoryEntry = z.infer<typeof DecisionHistoryEntrySchema>;

export const ChangeDecisionsSchema = z
  .object({
    format_version: z.literal(CHANGE_DECISIONS_FORMAT_VERSION),
    pending: PendingDecisionSchema.optional(),
    history: z.array(DecisionHistoryEntrySchema),
  })
  .strict();

export type ChangeDecisions = z.infer<typeof ChangeDecisionsSchema>;

export interface SuspendChangeDecisionInput {
  question: string;
  reason: string;
  resumeState: string;
  options: DecisionOption[];
  nodeId?: string;
  title?: string;
  blockerSource?: DecisionBlockerSource;
  blockedTaskId?: string;
  now?: Date;
}

export interface EscalateChangeDecisionInput {
  needsYouId: string;
  reason: string;
  nodeId?: string;
  now?: Date;
}

export interface EscalateChangeDecisionResult {
  decisions: ChangeDecisions;
  entry: EscalatedDecisionHistoryEntry;
  pending: PendingDecision;
}

export interface ResolveChangeDecisionInput {
  slug: string;
  reason: string;
  decider?: DecisionDecider;
  needsYouId?: string;
  nodeId?: string;
  now?: Date;
}

export interface ResolveChangeDecisionResult {
  decisions: ChangeDecisions;
  entry: DecidedDecisionHistoryEntry;
  resumeState: string;
}

export function resolveChangeDecisionsPath(changeDir: string): string {
  const resolvedChangeDir = path.resolve(changeDir);
  const decisionsPath = path.join(resolvedChangeDir, CHANGE_DECISIONS_FILENAME);
  try {
    FileSystemUtils.assertPathWithin(resolvedChangeDir, decisionsPath);
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    throw new ChangeDecisionError(
      `Decisions file escapes change directory: ${decisionsPath}`,
      'invalid_path',
      decisionsPath,
      cause
    );
  }
  return decisionsPath;
}

export function isValidDecisionSlug(slug: string): boolean {
  return getDecisionSlugProblem(slug) === null;
}

export function validateDecisionSlug(slug: string, decisionsPath = CHANGE_DECISIONS_FILENAME): string {
  const problem = getDecisionSlugProblem(slug);
  if (problem !== null) {
    throw new ChangeDecisionError(problem, 'invalid_slug', decisionsPath);
  }
  return slug;
}

export function validateNeedsYouId(
  value: string,
  decisionsPath = CHANGE_DECISIONS_FILENAME
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ChangeDecisionError(
      'Needs you identifier (needs_you_id) must not be empty',
      'missing_needs_you_id',
      decisionsPath
    );
  }
  if (!NEEDS_YOU_ID_RE.test(value)) {
    throw new ChangeDecisionError(
      `Invalid needs_you_id '${value}': must match needs-you-<seq> (positive integer without leading zeros)`,
      'invalid_needs_you_id',
      decisionsPath
    );
  }
  return value;
}

function requireNonEmptyText(
  value: string,
  label: string,
  code: 'empty_reason' | 'empty_field' | 'invalid_resume_state',
  decisionsPath: string
): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0) {
    throw new ChangeDecisionError(
      `${label} must not be empty`,
      code,
      decisionsPath
    );
  }
  return trimmed;
}

function requireExistingChangeDir(changeDir: string, decisionsPath: string): void {
  const resolvedChangeDir = path.resolve(changeDir);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolvedChangeDir);
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    throw new ChangeDecisionError(
      `Change directory does not exist: ${resolvedChangeDir}`,
      'invalid_change_dir',
      decisionsPath,
      cause
    );
  }
  if (!stats.isDirectory()) {
    throw new ChangeDecisionError(
      `Change path is not a directory: ${resolvedChangeDir}`,
      'invalid_change_dir',
      decisionsPath
    );
  }
}

function writeDecisionsFileAtomically(decisionsPath: string, decisions: ChangeDecisions): void {
  const tempPath = path.join(
    path.dirname(decisionsPath),
    `.${CHANGE_DECISIONS_FILENAME}.${process.pid}.${randomUUID()}.tmp`
  );
  // Write via temp file + rename so an interrupted decision never leaves partial YAML.
  try {
    fs.writeFileSync(tempPath, stringifyYaml(decisions), {
      encoding: 'utf-8',
      flag: 'wx',
    });
    fs.renameSync(tempPath, decisionsPath);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    const cause = error instanceof Error ? error : new Error(String(error));
    throw new ChangeDecisionError(
      `Failed to write decisions file: ${cause.message}`,
      'io_error',
      decisionsPath,
      cause
    );
  }
}

export function readChangeDecisions(changeDir: string): ChangeDecisions | null {
  const decisionsPath = resolveChangeDecisionsPath(changeDir);
  let raw: string;
  try {
    raw = fs.readFileSync(decisionsPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    const cause = error instanceof Error ? error : new Error(String(error));
    throw new ChangeDecisionError(
      `Failed to read decisions file: ${cause.message}`,
      'io_error',
      decisionsPath,
      cause
    );
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    throw new ChangeDecisionError(
      `Invalid YAML in ${CHANGE_DECISIONS_FILENAME}: ${cause.message}`,
      'invalid_decisions_file',
      decisionsPath,
      cause
    );
  }

  const result = ChangeDecisionsSchema.safeParse(parsed);
  if (!result.success) {
    throw new ChangeDecisionError(
      `Invalid ${CHANGE_DECISIONS_FILENAME}: ${formatZodIssues(result.error)}`,
      'invalid_decisions_file',
      decisionsPath
    );
  }

  return result.data;
}

export function suspendChangeDecision(
  changeDir: string,
  input: SuspendChangeDecisionInput
): ChangeDecisions {
  const decisionsPath = resolveChangeDecisionsPath(changeDir);
  requireExistingChangeDir(changeDir, decisionsPath);

  const existing = readChangeDecisions(changeDir);
  if (existing?.pending !== undefined) {
    throw new ChangeDecisionError(
      `Change already has a pending decision (${existing.pending.question}); resolve it before suspending again`,
      'already_pending',
      decisionsPath
    );
  }

  const question = requireNonEmptyText(input.question, 'Decision question', 'empty_field', decisionsPath);
  const reason = requireNonEmptyText(input.reason, 'Suspension reason', 'empty_reason', decisionsPath);
  const resumeState = requireNonEmptyText(
    input.resumeState,
    'resume_state',
    'invalid_resume_state',
    decisionsPath
  );
  if (!RESUME_STATE_RE.test(resumeState)) {
    throw new ChangeDecisionError(
      `Invalid resume_state '${resumeState}': must be a phase token starting with a letter`,
      'invalid_resume_state',
      decisionsPath
    );
  }

  if (input.options.length === 0) {
    throw new ChangeDecisionError(
      'Decision must include at least one semantic slug option',
      'empty_field',
      decisionsPath
    );
  }

  const seenSlugs = new Set<string>();
  const options: DecisionOption[] = input.options.map((option) => {
    const slug = validateDecisionSlug(option.slug, decisionsPath);
    if (seenSlugs.has(slug)) {
      throw new ChangeDecisionError(
        `Duplicate option slug '${slug}'`,
        'duplicate_option_slug',
        decisionsPath
      );
    }
    seenSlugs.add(slug);
    return {
      slug,
      summary: requireNonEmptyText(
        option.summary,
        `Summary for option '${slug}'`,
        'empty_field',
        decisionsPath
      ),
    };
  });

  const hasNodeContext =
    input.nodeId !== undefined ||
    input.title !== undefined ||
    input.blockerSource !== undefined;
  let nodeContextFields: Partial<
    Pick<PendingDecision, 'node_id' | 'title' | 'blocker_source' | 'blocked_task_id'>
  > = {};
  if (hasNodeContext) {
    const nodeId = requireNonEmptyText(input.nodeId ?? '', 'Decision node_id', 'empty_field', decisionsPath);
    const title = requireNonEmptyText(input.title ?? '', 'Decision title', 'empty_field', decisionsPath);
    const blockerSource = input.blockerSource;
    if (blockerSource !== 'decision_node' && blockerSource !== 'upstream_decision_node') {
      throw new ChangeDecisionError(
        `Invalid blocker_source '${String(blockerSource)}': expected one of ${DECISION_BLOCKER_SOURCES.join(', ')}`,
        'invalid_decider_state',
        decisionsPath
      );
    }
    const blockedTaskId =
      blockerSource === 'upstream_decision_node'
        ? requireNonEmptyText(
            input.blockedTaskId ?? '',
            'blocked_task_id',
            'empty_field',
            decisionsPath
          )
        : undefined;
    if (blockerSource !== 'upstream_decision_node' && input.blockedTaskId !== undefined) {
      throw new ChangeDecisionError(
        "blocked_task_id is only allowed when blocker_source is 'upstream_decision_node'",
        'invalid_decider_state',
        decisionsPath
      );
    }
    nodeContextFields = {
      node_id: nodeId,
      title,
      blocker_source: blockerSource,
      ...(blockedTaskId !== undefined ? { blocked_task_id: blockedTaskId } : {}),
    };
  }

  const next: ChangeDecisions = {
    format_version: CHANGE_DECISIONS_FORMAT_VERSION,
    pending: {
      id: randomUUID(),
      ...nodeContextFields,
      question,
      reason,
      resume_state: resumeState,
      decider: 'planner_or_coordinator',
      decider_status: 'auto_resolution_pending',
      options,
      created_at: (input.now ?? new Date()).toISOString(),
    },
    history: existing?.history ?? [],
  };

  writeDecisionsFileAtomically(decisionsPath, next);
  return next;
}

export function escalateChangeDecision(
  changeDir: string,
  input: EscalateChangeDecisionInput
): EscalateChangeDecisionResult {
  const decisionsPath = resolveChangeDecisionsPath(changeDir);
  requireExistingChangeDir(changeDir, decisionsPath);

  const existing = readChangeDecisions(changeDir);
  if (existing?.pending === undefined) {
    throw new ChangeDecisionError(
      'No pending decision exists for this change',
      'no_pending_decision',
      decisionsPath
    );
  }
  if (
    existing.pending.decider_status === 'needs_you_active' ||
    existing.pending.needs_you_id !== undefined
  ) {
    throw new ChangeDecisionError(
      `Pending decision is already escalated to Needs you item '${existing.pending.needs_you_id ?? 'unknown'}'`,
      'already_escalated',
      decisionsPath
    );
  }
  if (input.nodeId !== undefined && input.nodeId !== existing.pending.node_id) {
    throw new ChangeDecisionError(
      `Escalation node_id '${input.nodeId}' does not match active pending decision node '${existing.pending.node_id ?? 'none'}'`,
      'needs_you_mismatch',
      decisionsPath
    );
  }

  const needsYouId = validateNeedsYouId(input.needsYouId, decisionsPath);
  if (existing.history.some((entry) => entry.needs_you_id === needsYouId)) {
    throw new ChangeDecisionError(
      `Needs you item '${needsYouId}' is already bound to a prior decision record`,
      'needs_you_mismatch',
      decisionsPath
    );
  }
  const escalationReason = requireNonEmptyText(
    input.reason,
    'Escalation reason',
    'empty_reason',
    decisionsPath
  );

  const updatedPending: PendingDecision = {
    ...existing.pending,
    decider: 'human',
    decider_status: 'needs_you_active',
    needs_you_id: needsYouId,
  };
  const entry: EscalatedDecisionHistoryEntry = {
    outcome: 'escalated_to_human',
    ...(existing.pending.node_id !== undefined ? { node_id: existing.pending.node_id } : {}),
    ...(existing.pending.title !== undefined ? { title: existing.pending.title } : {}),
    question: existing.pending.question,
    reason: existing.pending.reason,
    resume_state: existing.pending.resume_state,
    escalation_reason: escalationReason,
    decider: 'human',
    needs_you_id: needsYouId,
    escalated_at: (input.now ?? new Date()).toISOString(),
  };

  const next: ChangeDecisions = {
    format_version: CHANGE_DECISIONS_FORMAT_VERSION,
    pending: updatedPending,
    history: [...existing.history, entry],
  };

  writeDecisionsFileAtomically(decisionsPath, next);
  return {
    decisions: next,
    entry,
    pending: updatedPending,
  };
}

export function resolveChangeDecision(
  changeDir: string,
  input: ResolveChangeDecisionInput
): ResolveChangeDecisionResult {
  const decisionsPath = resolveChangeDecisionsPath(changeDir);
  requireExistingChangeDir(changeDir, decisionsPath);

  const existing = readChangeDecisions(changeDir);
  if (existing?.pending === undefined) {
    throw new ChangeDecisionError(
      'No pending decision exists for this change',
      'no_pending_decision',
      decisionsPath
    );
  }

  if (input.nodeId !== undefined && input.nodeId !== existing.pending.node_id) {
    throw new ChangeDecisionError(
      `Decision node_id '${input.nodeId}' does not match active pending decision node '${existing.pending.node_id ?? 'none'}'`,
      'needs_you_mismatch',
      decisionsPath
    );
  }

  if (existing.pending.decider_status === 'needs_you_active') {
    if (
      input.needsYouId === undefined ||
      (typeof input.needsYouId === 'string' && input.needsYouId.trim().length === 0)
    ) {
      throw new ChangeDecisionError(
        `Pending decision is escalated to Needs you item '${existing.pending.needs_you_id}'; replay requires matching needs_you_id`,
        'missing_needs_you_id',
        decisionsPath
      );
    }
    const providedQueueId = validateNeedsYouId(input.needsYouId, decisionsPath);
    if (providedQueueId !== existing.pending.needs_you_id) {
      throw new ChangeDecisionError(
        `Provided needs_you_id '${providedQueueId}' does not match active Needs you item '${existing.pending.needs_you_id}'`,
        'needs_you_mismatch',
        decisionsPath
      );
    }
  } else if (input.needsYouId !== undefined) {
    throw new ChangeDecisionError(
      `Cannot replay needs_you_id '${input.needsYouId}' against a decision with decider_status '${existing.pending.decider_status}'`,
      'needs_you_mismatch',
      decisionsPath
    );
  }

  const slug = validateDecisionSlug(input.slug, decisionsPath);
  const allowedSlugs = existing.pending.options.map((option) => option.slug);
  if (!allowedSlugs.includes(slug)) {
    throw new ChangeDecisionError(
      `Unknown decision slug '${slug}'. Allowed: ${allowedSlugs.join(', ')}`,
      'unknown_slug',
      decisionsPath
    );
  }

  const decisionReason = requireNonEmptyText(
    input.reason,
    'Decision reason (--reason)',
    'empty_reason',
    decisionsPath
  );

  const decider: DecisionDecider = input.decider ?? existing.pending.decider;
  if (!DECISION_DECIDERS.includes(decider)) {
    throw new ChangeDecisionError(
      `Invalid decider '${String(decider)}': expected one of ${DECISION_DECIDERS.join(', ')}`,
      'invalid_decider_state',
      decisionsPath
    );
  }
  if (
    existing.pending.decider_status === 'needs_you_active' &&
    decider === 'planner_or_coordinator'
  ) {
    throw new ChangeDecisionError(
      `Pending decision escalated to Needs you item '${existing.pending.needs_you_id}' cannot be resolved with decider 'planner_or_coordinator'; human decider is required`,
      'invalid_decider_state',
      decisionsPath
    );
  }

  const entry: DecidedDecisionHistoryEntry = {
    outcome: 'decided',
    ...(existing.pending.node_id !== undefined ? { node_id: existing.pending.node_id } : {}),
    ...(existing.pending.title !== undefined ? { title: existing.pending.title } : {}),
    question: existing.pending.question,
    reason: existing.pending.reason,
    resume_state: existing.pending.resume_state,
    selected_slug: slug,
    decision_reason: decisionReason,
    decider,
    ...(existing.pending.needs_you_id !== undefined
      ? { needs_you_id: existing.pending.needs_you_id }
      : {}),
    decided_at: (input.now ?? new Date()).toISOString(),
  };

  const next: ChangeDecisions = {
    format_version: CHANGE_DECISIONS_FORMAT_VERSION,
    history: [...existing.history, entry],
  };

  writeDecisionsFileAtomically(decisionsPath, next);
  return {
    decisions: next,
    entry,
    resumeState: existing.pending.resume_state,
  };
}
