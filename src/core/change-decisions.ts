import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import { FileSystemUtils } from '../utils/file-system.js';
import { formatZodIssues } from './zod-issues.js';

export const CHANGE_DECISIONS_FILENAME = 'decisions.yaml';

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
  | 'no_pending_decision'
  | 'unknown_slug'
  | 'io_error';

export class ChangeDecisionError extends Error {
  constructor(
    message: string,
    public readonly code: ChangeDecisionErrorCode,
    public readonly decisionsPath: string,
    public readonly cause?: Error
  ) {
    super(message);
    this.name = 'ChangeDecisionError';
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
    question: NonEmptyTrimmedStringSchema,
    reason: NonEmptyTrimmedStringSchema,
    resume_state: ResumeStateSchema,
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
  .strict();

export type PendingDecision = z.infer<typeof PendingDecisionSchema>;

export const DecisionHistoryEntrySchema = z
  .object({
    question: NonEmptyTrimmedStringSchema,
    reason: NonEmptyTrimmedStringSchema,
    resume_state: ResumeStateSchema,
    selected_slug: DecisionSlugSchema,
    decision_reason: NonEmptyTrimmedStringSchema,
    decided_at: TimestampSchema,
  })
  .strict();

export type DecisionHistoryEntry = z.infer<typeof DecisionHistoryEntrySchema>;

export const ChangeDecisionsSchema = z
  .object({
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
  now?: Date;
}

export interface ResolveChangeDecisionInput {
  slug: string;
  reason: string;
  now?: Date;
}

export interface ResolveChangeDecisionResult {
  decisions: ChangeDecisions;
  entry: DecisionHistoryEntry;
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

  const next: ChangeDecisions = {
    pending: {
      id: randomUUID(),
      question,
      reason,
      resume_state: resumeState,
      options,
      created_at: (input.now ?? new Date()).toISOString(),
    },
    history: existing?.history ?? [],
  };

  writeDecisionsFileAtomically(decisionsPath, next);
  return next;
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

  const entry: DecisionHistoryEntry = {
    question: existing.pending.question,
    reason: existing.pending.reason,
    resume_state: existing.pending.resume_state,
    selected_slug: slug,
    decision_reason: decisionReason,
    decided_at: (input.now ?? new Date()).toISOString(),
  };

  const next: ChangeDecisions = {
    history: [...existing.history, entry],
  };

  writeDecisionsFileAtomically(decisionsPath, next);
  return {
    decisions: next,
    entry,
    resumeState: existing.pending.resume_state,
  };
}
