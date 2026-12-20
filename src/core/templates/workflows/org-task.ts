/**
 * Shared Org task guidance quoted verbatim by several workflow templates, so
 * the CLI contract is stated once and cannot drift between surfaces.
 */

/** How to create tracked Org tasks, aligned with `openspec task create` behavior. */
export const ORG_TASK_CREATE_GUIDANCE =
  'Create Org tasks with `openspec task create --change "<name>" --title "<text>" --description "..." --criteria "..."` plus exactly one placement: `--id <position>` (a new position, e.g. 1 or 1.2) or `--before/--after id:<orgId>` (beside an existing task). A direct run with `--json` needs no preview. Only a reference to an existing task by position number (a positional `--depends-on`, `--before`, or `--after`) needs the two-step form: run with `--preview --json`, read the top-level `previewHash`, then re-run unchanged with `--preview-hash <hash> --json`; switching that reference to `id:<orgId>` skips the preview entirely. `--title` is required; `create`/`edit` take `--description`/`--criteria`, while `--body` is only for `openspec task evidence`. The resulting `--json` output has no top-level `id`: the new task Org ID is at `details.orgId`; use `id:<orgId>` for later selectors and dependencies, or read `tasks[].orgId` back from `openspec task list --json`. Give every leaf concrete acceptance criteria: `openspec task evidence` refuses a task without them.';
