/**
 * Agent Skill Templates
 *
 * Exports the single minimal tspec skill template and command templates.
 */

import { TSPEC_SKILL_NAME } from '../config.js';
import { FSM_CREATION_RULE, HUMAN_REVIEW_GUIDANCE } from '../org-authoring-guidance.js';
import type { SkillTemplate } from './types.js';

export type { SkillTemplate, CommandTemplate } from './types.js';
export { TSPEC_SKILL_NAME };

export function getTspecSkillTemplate(): SkillTemplate {
  return {
    name: TSPEC_SKILL_NAME,
    description:
      'Single workflow entry point for torcho-spec (tspec). Use when creating, checking, revising, implementing, validating, deciding, or archiving a tspec change or checking specs.',
    instructions: `Use the \`tspec\` CLI as the single source of truth for change workflow state.

## Triggers

Use this skill whenever the user asks to start, inspect, revise, execute, validate, resolve a pending decision for, or archive a \`tspec\` change, or asks what to do next in a \`tspec\` project.

## CLI Entry Points

- \`tspec change list --json\` — list active changes
- \`tspec change new "<name>"\` — print clarification prompt; add \`--clarified\` to create (and \`--artifacts proposal,specs,design,tasks\` to generate schema templates)
- \`tspec status --change "<name>" --json\` — inspect artifact status and next step
- \`tspec instructions <artifact-id|apply|archive> --change "<name>" --json\` — one-line description (\`{ key, description }\` in JSON); read semantic instruction pages with \`tspec instructions <key> --content\`, or one workflow field with \`--detail <key>\`
- \`tspec change show "<slug...>" [--actions] [--artifacts|--artifact <id,...>] --json\` — state, leaf progress, startable count, visible upstream dependencies, and task issues; read proposal or artifact source text with READ
- \`tspec spec show "<spec-id>" --json\` — requirement catalog; add \`--req <name>\` for one requirement and its scenarios
- \`tspec spec diff <capability> --change "<slug>" --json\` — diff one capability between a change delta spec and the main spec without modifying files
- \`tspec fsm list --json\` / \`tspec fsm show <slug> [--state <id>] [--event <name>] --json\` — slug, lifecycle, states and counts; expand matching transitions with \`--state\` or \`--event\`, and add \`--change <id>\` to either command to read only that change
- \`tspec task tree [id] [--depth <n>] --change "<name>" --json\` — task tree with short handles and short IDs; default depth 1 lists top-level tasks, \`--depth\` expands layers, and \`--identity-ids\`, \`--hierarchy\`, \`--dispatch\` add named fields
- \`tspec task list <handle|short-id> --change "<name>" --sections criteria,evidences --json\` — list direct Criteria or Evidences entry titles and short slugs (selector-less global \`task list\` is rejected)
- \`tspec task next --change "<name>" --json\` — next leaf task using short handles and short IDs
- \`tspec task show <handle|short-id> --change "<name>" --json\` — one task by handle, short ID, or \`id:<uuid>\`; \`--sections\` selects body parts, or \`--criterion <slug,...>\` / \`--evidence <slug,...>\` expands selected entry bodies (mutually exclusive with \`--sections\`)
- \`tspec task criterion add|edit <handle|short-id> --change "<name>" ...\` — manage stable Criterion entries (\`--verifier script:<path>|intelligence\`, optional single-line JSON \`--input\` for \`script:\`); see \`tspec instructions task.criterion.script --content\` for the script protocol
- \`tspec spec list --json\` / \`tspec spec search <query> --json\` — list specs or search symbols and error codes
- \`tspec decide <slug> --change "<name>" --reason "<why>"\` — resolve a pending decision node
- \`tspec change validate "<name>" --strict\` — validate a change
- \`tspec spec validate "<spec-id>" --strict\` — validate a spec

## Routing: All Baseline Changes Go Through Changes

All changes to global \`tspec/specs/\` and \`tspec/fsms/*.mmd\` go through a Change; never edit baseline specs or baseline FSMs directly. For lightweight spec or FSM-transition changes use \`tspec change quick <name> [--summary <org>] [--spec <cap>] [--fsm <slug>[=<terminating|persistent>]]\` to scaffold a minimal \`proposal.org\` plus optional delta/FSM skeletons and \`quick: true\` metadata (\`skip_specs: true\` when \`--spec\` is omitted); a baseline FSM uses \`<slug>\` and preserves its lifecycle, while a new FSM requires \`=<terminating|persistent>\`. \`tspec change quick <name> --apply\` works only on an existing quick change: it compares current uncommitted workspace changes (staged, unstaged, and untracked non-ignored files), rejects edits under \`src/\`, \`schemas/\`, \`skills/\`, \`bin/\`, \`packages/\`, \`package.json\`, or \`pnpm-lock.yaml\` and any FSM state-node addition or removal, validates strictly, then runs non-interactive sync/archive (skipping sync when there are no delta specs). Committed-only changes are ignored by the boundary guard; move protected edits or FSM state-node changes to a standard Change with independent verifier acceptance.

${HUMAN_REVIEW_GUIDANCE}

## Spec and Acceptance Evidence

Specs state the behavioral contract (What). Criteria entries state only how to prove it (verification commands, checks, and matching spec scenario references) and never copy requirement prose. Before accepting, a verifier checks the implementation diff, the matching spec scenarios, and the independent verification evidence together. Body Org links in Criterion or Evidence text are read-only projections; they never act as acceptance gates or legacy bridge fields.

## Optional Task Scope

\`:FILES:\` on leaf tasks is optional. Serial single-worker tasks need no \`:FILES:\`; when parallel worktrees in one repository may collide, declare at most one coarse directory- or module-level range instead of enumerating individual files.

## Optional FSM

${FSM_CREATION_RULE}

## Next / Decide Discipline

- After every CLI step, read the single-line \`next\` field (JSON) or \`Next:\` line (text) and follow it; do not guess or skip workflow steps from static manuals.
- Blocking states (pending decisions, authorization gaps, or active reverification blockers) take priority over normal progression; follow only the single next action reported by the CLI until the blocker clears.
- When the CLI reports a pending decision node, pause immediately, ask the user using the listed question and finite semantic slug options, and wait for an explicit choice.
- Resolve a pending decision only by running \`tspec decide <slug> --change "<name>" --reason "<why>"\` with a non-empty \`--reason\`, then follow the resumed \`next\` line.
- Never silently pick a slug, fabricate a reason, or advance tasks while a decision is pending.`,
    license: 'MIT',
    compatibility: 'Requires tspec CLI.',
    metadata: { author: 'tspec', version: '1.0' },
  };
}

export { getOpsxExploreCommandTemplate } from './workflows/explore.js';
export { getOpsxNewCommandTemplate } from './workflows/new-change.js';
export { getOpsxContinueCommandTemplate } from './workflows/continue-change.js';
export { getOpsxApplyCommandTemplate } from './workflows/apply-change.js';
export { getOpsxUpdateCommandTemplate } from './workflows/update-change.js';
export { getOpsxFfCommandTemplate } from './workflows/ff-change.js';
export { getOpsxSyncCommandTemplate } from './workflows/sync-specs.js';
export { getOpsxArchiveCommandTemplate } from './workflows/archive-change.js';
export { getOpsxBulkArchiveCommandTemplate } from './workflows/bulk-archive-change.js';
export { getOpsxVerifyCommandTemplate, getVerifyChangeSkillTemplate } from './workflows/verify-change.js';
export { getOpsxOnboardCommandTemplate } from './workflows/onboard.js';
export { getOpsxProposeCommandTemplate } from './workflows/propose.js';
