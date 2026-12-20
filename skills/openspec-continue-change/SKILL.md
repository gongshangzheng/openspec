---
name: openspec-continue-change
description: Continue working on an OpenSpec change by creating the next artifact. Use when the user wants to progress their change, create the next artifact, or continue their workflow. Also use when the user says "tspec continue" or "opsx continue".
allowed-tools: Bash(tspec:*)
license: MIT
compatibility: Requires tspec CLI.
metadata:
  author: tspec
  version: "1.0"
---

Continue working on a change by creating the next artifact.

**Org syntax for `.org` change documents (mandatory)**
- All `.org` change documents (`proposal.org`, `design.org`, `tasks.org`, `specs/**/*.org`) MUST use Org syntax (Org headings, property drawers, lists, inline code, source blocks, tables); never use Markdown syntax.
- Honor the `syntaxHint` returned by `openspec instructions <artifact-id> --change "<name>" --json`, follow its `template`, and keep `tasks.org` in the `leaf-v1` Org model.

**Living change:** Change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, and tasks as needed (including inserting or splitting tasks), following Org syntax and existing CLI steps.

**Store selection:** If targeting a registered store, run `tspec store list --json`, then pass `--store <id>` on all store-scoped CLI commands (treat `--store <id>` as sticky for the rest of the workflow). Every unscoped example of those commands below is shorthand: before running it, append the flag. Without a store, commands act on the nearest `tspec/` root.

**Project check:** Before any write (`new change`, `archive`, `sync`, or artifact edits), run `tspec list --json` (with `--store <id>` if a store is selected) and check `root` (a non-zero exit with `"root": null` is normal).
- If an error starts with `Declared in` or `Invalid store declaration in`, stop before writing and show its `message` and `fix`.
- **Auto-selected** (user did not name OpenSpec or this skill) with `"root": null`: drop OpenSpec and answer normally without mentioning OpenSpec setup.
- **Explicit OpenSpec request** (user named or invoked OpenSpec/this skill) with `"root": null`: stop before writing and ask whether to run `tspec init`, pass `--store <id>`, or continue without OpenSpec.
- Never run `tspec init` or create `tspec/` files as a side effect. When a repository overrides the planning root (for example `.torcho/tspec/` via `TSPEC_DIR`), `tspec` does not modify `.gitignore` automatically; if `.torcho/` is ignored and you want to track planning docs, add `!.torcho/tspec/` manually.

**Input**: Optionally specify a change name. If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**Steps**

1. **Select the change**

   If a name is provided, use it. Otherwise:
   - Infer from conversation context if the user mentioned a change
   - Auto-select if only one active change exists
   - If ambiguous, run `tspec list --json` to get available changes sorted by most recently modified, and ask the user to select one

   When prompting, present the top 3-4 most recently modified changes as options, showing:
   - Change name
   - Status (e.g., "0/5 tasks", "complete", "no tasks")
   - How recently it was modified (from `lastModified` field)

   Mark the most recently modified change as "(Recommended)" since it's likely what the user wants to continue.

   Always announce: "Using change: <name>" and how to override (e.g., `openspec-continue-change <other>`).

2. **Check current status**
   ```bash
   tspec status --change "<name>" --json
   ```
   Parse the JSON to understand current state. The response includes:
   - `schemaName`: The workflow schema being used (e.g., "spec-driven-org", "spec-driven")
   - `artifacts`: Array of artifacts with their status ("done", "skipped", "ready", "blocked")
   - `isPlanningComplete`: Boolean indicating if all planning artifacts are complete. Older CLI versions expose the same value as `isComplete`.
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context. Use these instead of assuming repo-local paths.

3. **Act based on status**:

   ---

   **Before anything else, finish a partly written artifact**:
   - An artifact whose output is a glob pattern (e.g. `specs/**/*.md`) reads `done` as soon as one matching file exists, so a run interrupted while writing its files leaves it `done` with some still missing
   - For each such `done` artifact, first get its instructions and read any completed dependencies needed to determine the expected files. Then compare those files with `artifactPaths.<id>.existingOutputPaths`. For spec-driven's `specs`, read the proposal and check for one `specs/<capability-path>/spec.md` per capability it lists; resolve each expected path against `changeRoot` before comparing path identity, and verify each one remains inside `changeRoot` after resolving symlinks, both in its parent directories and in the file itself if it already exists
   - Never write an expected path that fails that check; stop and tell the user. If any are missing, write only the missing files, each at its checked path - when the `instruction` field delegates creation to a skill or command, invoke it only if it can write each file to its checked path; otherwise stop and tell the user - and STOP - that counts as this invocation's ONE artifact. If you cannot tell whether a file was left out on purpose, ask the user

   ---

   **If all planning artifacts are complete (`isPlanningComplete: true`, or legacy `isComplete: true`)**:
   - Congratulate the user
   - Show final status including the schema used
   - Suggest: "Planning is complete! The plan is ready for review. When you’re ready, ask me to apply it."
   - STOP

   ---

   **If artifacts are ready to create** (status shows artifacts with `status: "ready"`):
   - Pick the FIRST artifact with `status: "ready"` from the status output
   - Get its instructions:
     ```bash
     tspec instructions <artifact-id> --change "<name>" --json
     ```
   - Parse the JSON. The key fields are:
     - `context`: Project background (constraints for you - do NOT include in output)
     - `rules`: Artifact-specific rules (constraints for you - do NOT include in output)
     - `template`: The structure to use for your output file
     - `instruction`: Schema-specific guidance
     - `syntaxHint`: mandatory Org syntax rules for `.org` artifacts; follow them exactly
     - `resolvedOutputPath`: Resolved path or pattern to write the artifact
     - `dependencies`: Completed artifacts to read for context (entries with `skipped: true` have no files - do not look for them)
     - `skipped`/`warning`: present when the change declares skip_specs and this artifact must NOT be created - pick another artifact
   - **Create the artifact file**:
     - Read any completed dependency files for context - always re-read them from disk, even if you saw them earlier in the conversation (the user may have edited them)
     - Choose the output path before creating anything. If the `resolvedOutputPath` specified in instructions is a glob pattern, choose a concrete path inside `changeRoot` using the schema instruction and the change's context, and verify it remains inside `changeRoot` after resolving symlinks, both in its parent directories and in the file itself if it already exists; if it does not, stop and tell the user. Otherwise the output path is `resolvedOutputPath`
     - If the `instruction` field delegates creation to a specific skill or command, invoke it only if it can write the artifact to that output path; otherwise stop and tell the user
     - Otherwise, write it yourself:
       - Use `template` as the structure - fill in its sections
       - Apply `context` and `rules` as constraints when writing - but do NOT copy them into the file
       - Write the file to that output path
     - Either way, verify the artifact file exists at that output path
   - Show what was created and what's now unlocked
   - STOP after creating ONE artifact

   ---

   **If no artifacts are ready (all blocked)**:
   - This shouldn't happen with a valid schema
   - Show status and suggest checking for issues

4. **After creating an artifact, show progress**
   ```bash
   tspec status --change "<name>"
   ```

**Output**

After each invocation, show:
- Which artifact was created
- Schema workflow being used
- Current progress (N/M complete)
- What artifacts are now unlocked
- Prompt: "Want to continue? Just ask me to continue or tell me what to do next."

**Artifact Creation Guidelines**

The artifact types and their purpose depend on the schema. The `instruction` field from the instructions output is the authoritative guidance for each artifact - follow it even when the artifact has a familiar name (proposal.md, tasks.md, etc.), since custom schemas may define different content or a different process for the same file names.

If the `instruction` field directs you to use a specific skill or command to create the artifact, invoke it instead of writing the artifact directly - but only once you have chosen and checked the output path, and only if it can write there.

**Guardrails**
- Create ONE artifact per invocation
- Always read dependency artifacts before creating a new one - re-read from disk, not from conversation memory (files may have changed since you last saw them)
- Never skip artifacts or create out of order
- If context is unclear, ask the user before creating
- Verify the artifact file exists after writing before marking progress
- Use the schema's artifact sequence, don't assume specific artifact names
- For native Org schemas (`spec-driven-org` or custom `.org` forks), follow the schema-resolved 5-file layout: required `proposal.org`, `specs/<capability-path>/spec.org`, and `tasks.org`; optional `design.org` (architecture, module breakdown, technical trade-offs, risks, and boundaries); and optional `model.mmd` (core state-machine and execution-flow abstractions in Mermaid `stateDiagram-v2`, supporting `state "Title" as ID`, `event [guard] / effect # note`, and `note right of ID ... end note`; `scope=persistent target=<kebab-id>` promotes to `tspec/models/<target>.mmd` on archive, while ephemeral models archive only with the change; never create `model.view.json`). Manage tracked tasks via `tspec task` (such as `tspec task check-id <position>` and `tspec task create`). New task lists use the `leaf-v1` model (`#+TSPEC_TASK_MODEL: leaf-v1`, real task headings with CLI-assigned `:ID:` properties at every tree level — never hand-write UUIDs — and direct body prose — never plain group headings or `Description` subsections); starting on a missing or blank `tasks.org` initializes `leaf-v1` automatically. Never create `tasks.md`. Create Org tasks with `tspec task create --change "<name>" --title "<text>" --description "..." --criteria "..."` plus exactly one placement: `--id <position>` (a new position, e.g. 1 or 1.2) or `--before/--after id:<orgId>` (beside an existing task). A direct run with `--json` needs no preview. Only a reference to an existing task by position number (a positional `--depends-on`, `--before`, or `--after`) needs the two-step form: run with `--preview --json`, read the top-level `previewHash`, then re-run unchanged with `--preview-hash <hash> --json`; switching that reference to `id:<orgId>` skips the preview entirely. `--title` is required; `create`/`edit` take `--description`/`--criteria`, while `--body` is only for `tspec task evidence`. The resulting `--json` output has no top-level `id`: the new task Org ID is at `details.orgId`; use `id:<orgId>` for later selectors and dependencies, or read `tasks[].id` back from `tspec task list --json`. Give every leaf concrete acceptance criteria: `tspec task evidence` refuses a task without them.
- Every `.org` change artifact must use Org syntax (Org headings, property drawers, lists, inline code, source blocks, tables); never write Markdown syntax
- **IMPORTANT**: `context` and `rules` are constraints for YOU, not content for the file
  - Do NOT copy `<context>`, `<rules>`, `<project_context>` blocks into the artifact
  - These guide what you write, but should never appear in the output
