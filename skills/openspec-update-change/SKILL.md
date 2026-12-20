---
name: openspec-update-change
description: Update an OpenSpec change by revising its existing planning artifacts and keeping them coherent with one another. Use when the user wants to revise a change's plan, fold new decisions into it, or reconcile its artifacts after an edit. Also use when the user says "tspec update change" or "opsx update". If the user means the tspec update CLI command, which refreshes generated files, run that command instead. Never edits code.
allowed-tools: Bash(tspec:*)
license: MIT
compatibility: Requires tspec CLI.
metadata:
  author: tspec
  version: "1.0"
---

Revise a change's existing planning artifacts and keep them coherent. Never edit code.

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

Revise existing artifacts. If an artifact is missing, identify it and show the next ready artifact from `tspec status --change "<name>" --json`.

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

   Mark the most recently modified change as "(Recommended)" since it's likely what the user wants to update.

   Always announce: "Using change: <name>" and how to override (e.g., `openspec-update-change <other>`).

2. **Get the change's artifacts**
   ```bash
   tspec status --change "<name>" --json
   ```
   Parse the JSON to understand current state. The response includes:
   - `schemaName`: The workflow schema being used (e.g., "spec-driven-org", "spec-driven")
   - `artifacts`: Array of artifacts with their status ("done", "skipped", "ready", "blocked")
   - `isPlanningComplete`: Boolean indicating if all planning artifacts are complete. Older CLI versions expose the same value as `isComplete`.
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context. Use these instead of assuming repo-local paths.

   The artifact ids and paths come from the active schema - do NOT assume them, and do NOT branch on hardcoded artifact names. Custom schemas must work unchanged.

   The files to edit are `artifactPaths.<id>.existingOutputPaths` - the concrete files that exist on disk, already glob-expanded for glob artifacts (e.g. `specs/**/*.md`), plus any confirmed concrete path allowed under a partly populated glob artifact (step 4). Do NOT write to `resolvedOutputPath`: for a glob artifact it is still the glob pattern, not a real file.

3. **Understand the request**
   - If the user asked for a specific revision ("the design now uses X"), that is the starting edit.
   - If they only said "update" / "make this coherent", treat it as a coherence review: read the existing artifacts and check them against each other for contradictions, gaps, and duplication.

4. **Read and reconcile**
   - Read the artifact(s) the request touches and the change's other existing artifacts.
   - Draft the requested edit in the conversation, not in files. Work out exactly what it changes; step 5 owns every write. Then check every other existing artifact against the drafted edit - in ANY direction: an edit to a later artifact may require revising an earlier one, not only the other way around. Build order is a useful reading order, not a constraint on which artifacts may be revised.
   - Note everything that is now inconsistent, missing, or contradictory.
   - Propose revisions to files that already exist (`existingOutputPaths`). If an artifact has no existing output files and status `ready` or `blocked`, note it and show how to create the next ready artifact with `tspec instructions "<artifact-id>" --change "<name>" --json`. Leave `skipped` artifacts untouched; do not treat them as missing or defer them to the continue workflow.
   - A glob artifact (e.g. `specs/**/*.md`) is marked `done` after at least one file matches, and the continue workflow only handles `ready` artifacts. When reconciliation identifies a missing file for a glob artifact whose `existingOutputPaths` is non-empty:
     1. Run `tspec instructions "<artifact-id>" --change "<name>" --json` and use its `instruction` and `template`. Treat `context` and `rules` as constraints; do not copy them into the file. If instructions report `skipped: true`, do not create the file. Read current dependency files from disk; if a required non-skipped dependency is missing, stop and ask the user to restore it first.
     2. Choose a concrete path inside `changeRoot` that matches `artifactPaths.<id>.outputPath` and does not already exist. Verify it remains inside `changeRoot` after resolving any symlinked parent directories. The glob `resolvedOutputPath` is not a valid target.
     3. Include the new file in step 5's proposed revisions and create it only after the user confirms.
     4. After confirmation, immediately before creation, refresh status and instructions. Verify the artifact is still in scope, not skipped, and partially populated; repeat the concrete-path checks above.
     5. Use a create operation that fails if the target already exists. If `instruction` delegates creation to another skill or command, invoke it only if it can honor the confirmed path and these guardrails; otherwise stop. If any check fails or the confirmed draft is no longer valid, stop and reconcile with the user rather than replacing existing content or choosing a different path.
   - If the change is already coherent, say so and propose no revisions.

5. **Confirm and apply, one artifact at a time**
   - This step performs every artifact write in this workflow; no earlier step edits an artifact.
   - Show each proposed revision and why - including the requested edit drafted in step 4. Write only after the user confirms.
   - If the user rejects a revision, do not write it - leave that artifact unchanged.
   - When a substantial rewrite is needed, get that artifact's rules and template first:
     ```bash
     tspec instructions "<artifact-id>" --change "<name>" --json
     ```

6. **Point to the next step (guidance only - NEVER act on it)**
   - Artifacts with empty `existingOutputPaths` and status `ready` or `blocked` -> give the CLI command for the next ready artifact.
   - Change already implemented (tasks checked off / already applied) -> the code may no longer match the revised plan; tell the user which implementation tasks need revisiting.
   - Everything done and implemented -> suggest archiving with `tspec archive "<name>"`.

**Output**

After each invocation, show:
- Which artifacts were revised (and which proposed revisions were rejected)
- Any file created under a glob artifact that was already partially populated
- Missing artifacts deferred to a separate step (ready or blocked, excluding skipped artifacts)
- Where the change stands and the recommended next skill

**Guardrails**
- Planning artifacts only - NEVER edit implementation code. If the revised plan implies code changes, stop after revising the plan and identify any code changes it calls for.
- Use the artifact ids and paths reported by `tspec status`; never branch on hardcoded artifact names.
- Edit only the concrete files in `existingOutputPaths`, plus any confirmed concrete path allowed under a partly populated glob artifact (step 4); never write to a glob `resolvedOutputPath`.
- Do not advance the build frontier: if an artifact has empty `existingOutputPaths` and status `ready` or `blocked`, create missing artifacts in a separate step. Leave `skipped` artifacts untouched. The only new-file scope is a confirmed concrete path under a glob artifact whose `existingOutputPaths` is non-empty.
- Confirm every edit with the user before writing.
- When revising a change whose schema uses `.org` artifacts (such as `spec-driven-org` or custom `.org` forks), follow the 5-file layout (required `proposal.org`, `specs/<capability-path>/spec.org`, `tasks.org`; optional `design.org` for architecture, module breakdown, technical trade-offs, risks, and boundaries; optional `model.mmd` for core state-machine and execution-flow abstractions in Mermaid `stateDiagram-v2` with `state "Title" as ID`, `event [guard] / effect # note`, and `note right of ID ... end note`; `scope=persistent target=<kebab-id>` promotes to `tspec/models/<target>.mmd` on archive while ephemeral models archive only with the change; never create `model.view.json`). Edit `.org` artifacts natively in Org syntax (never Markdown or plain text), honor any `syntaxHint` returned by `tspec instructions <artifact-id>`, and manage tracked `.org` tasks via `tspec task edit` / `create` / `remove` / `reorder` / `move` / `split` / `reopen` rather than creating Markdown task projections. Create Org tasks with `tspec task create --change "<name>" --title "<text>" --description "..." --criteria "..."` plus exactly one placement: `--id <position>` (a new position, e.g. 1 or 1.2) or `--before/--after id:<orgId>` (beside an existing task). A direct run with `--json` needs no preview. Only a reference to an existing task by position number (a positional `--depends-on`, `--before`, or `--after`) needs the two-step form: run with `--preview --json`, read the top-level `previewHash`, then re-run unchanged with `--preview-hash <hash> --json`; switching that reference to `id:<orgId>` skips the preview entirely. `--title` is required; `create`/`edit` take `--description`/`--criteria`, while `--body` is only for `tspec task evidence`. The resulting `--json` output has no top-level `id`: the new task Org ID is at `details.orgId`; use `id:<orgId>` for later selectors and dependencies, or read `tasks[].id` back from `tspec task list --json`. Give every leaf concrete acceptance criteria: `tspec task evidence` refuses a task without them.
- If the request changes the change's *intent* rather than refining it, ask for a distinct unused name and recommend `tspec new change "<new-change-name>"`.
