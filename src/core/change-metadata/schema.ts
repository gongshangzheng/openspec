import { z } from 'zod';
import { isKebabId } from '../id.js';

export { isKebabId } from '../id.js';

const KebabIdentifierSchema = (label: string): z.ZodString =>
  z.string().superRefine((value, ctx) => {
    if (!isKebabId(value)) {
      ctx.addIssue({
        code: 'custom',
        message: `${label} must be kebab-case with lowercase letters, numbers, and single hyphen separators`,
      });
    }
  });

export const CHANGE_TASK_MODELS = ['workflow-v1'] as const;

export type ChangeTaskModel = (typeof CHANGE_TASK_MODELS)[number];

export const DEFAULT_CHANGE_TASK_MODEL: ChangeTaskModel = 'workflow-v1';

export const ChangeTaskModelSchema = z.enum(CHANGE_TASK_MODELS, {
  error: (issue) =>
    typeof issue.input !== 'string'
      ? `task_model must be a string (expected one of: ${CHANGE_TASK_MODELS.join(', ')})`
      : issue.input.trim().length === 0
        ? `task_model must not be empty (expected one of: ${CHANGE_TASK_MODELS.join(', ')})`
        : `Invalid task_model '${issue.input}' (expected one of: ${CHANGE_TASK_MODELS.join(', ')})`,
});

/** Top-level keys ChangeMetadataSchema recognizes. Anything else is ignored. */
export const CHANGE_METADATA_KNOWN_KEYS = [
  'schema',
  'id',
  'slug',
  'state',
  'created',
  'depends_on',
  'goal',
  'skip_specs',
  'retire_capabilities',
  'task_model',
  'quick',
  'review_contract',
  'requirement_refs',
  'priority',
  'plan_mode',
] as const;

export type ChangeMetadataKnownKey = (typeof CHANGE_METADATA_KNOWN_KEYS)[number];

export const RequirementIdSchema = z.string().uuid();

// Per-change metadata schema. The schema field is validated against available
// workflow schemas when metadata is read or written.
export const ChangeMetadataSchema = z.object({
  schema: z.string().min(1, { message: 'schema is required' }),
  created: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, {
      message: 'created must be YYYY-MM-DD format',
    })
    .optional(),
  goal: z.string().min(1).optional(),
  // Declares that this change intentionally has no spec deltas (pure refactor,
  // tooling, or docs work). Validation accepts zero deltas, and the artifact
  // graph counts artifacts whose `generates` path lives under specs/ as
  // complete - that path prefix, not the artifact id, is the contract custom
  // schemas inherit.
  skip_specs: z.boolean().optional(),
  // Declares that this change may retire a capability: when its REMOVED entries
  // take the last requirement a capability has, archive deletes that
  // capability's main spec instead of aborting on a spec it could not write
  // (#1302). Required because the deletion is not recoverable from the working
  // tree - only from git - so it is the author's call, not an inference from the
  // shape of a delta.
  retire_capabilities: z.boolean().optional(),
  task_model: ChangeTaskModelSchema.optional(),
  // Marks a lightweight change created by `tspec change quick`; only these
  // changes may be advanced by `tspec change quick --apply`.
  quick: z.boolean().optional(),
  // Opt-in human review contract: when true, proposal review sections, spec
  // review properties/constraints, and requirement_refs are validated.
  review_contract: z.boolean().optional(),
  // Requirement records in tspec/requirements/requirements.org referenced by
  // an opt-in review-contract change.
  requirement_refs: z
    .array(
      z.object({
        id: RequirementIdSchema,
        version: z.string().min(1),
      })
    )
    .optional(),
  // Recognized here so unknown-key warnings ignore it; value validation lives
  // in readChangePriorityMarker so invalid priority never breaks unrelated metadata reads.
  priority: z.unknown().optional(),
  // Recognized here so unknown-key warnings ignore it; value validation lives
  // in validateChangePlanModeForDirectory so invalid plan_mode never breaks unrelated metadata reads.
  plan_mode: z.unknown().optional(),
  // Recognized here so unknown-key warnings ignore lifecycle fields; strict
  // schema and requiredness live in LifecycleMetadataSchema (lifecycle.ts).
  id: z.unknown().optional(),
  slug: z.unknown().optional(),
  state: z.unknown().optional(),
  depends_on: z.unknown().optional(),
});

export type ChangeMetadata = z.infer<typeof ChangeMetadataSchema>;
