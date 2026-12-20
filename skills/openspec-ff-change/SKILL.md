---
name: openspec-ff-change
description: Fast-forward through OpenSpec artifact creation. Use when the user wants to quickly create all artifacts needed for implementation without stepping through each one individually. Also use when the user says "tspec ff" or "opsx ff".
allowed-tools: Bash(tspec:*)
license: MIT
compatibility: Requires tspec CLI.
metadata:
  author: tspec
  version: "1.0"
---

Fast-forward through artifact creation - generate everything needed to start implementation in one go.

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

**Input**: The user's request should include a change name (kebab-case) OR a description of what they want to build.

**Steps**

1. **If no clear input provided, ask what they want to build**

   Ask the user (open-ended, no preset options):
   > "What change do you want to work on? Describe what you want to build or fix."

   From their description, derive a kebab-case name (e.g., "add user authentication" → `add-user-auth`).

   **IMPORTANT**: Do NOT proceed without understanding what the user wants to build.

2. **Create the change directory**
   ```bash
   tspec new change "<name>"
   ```
   This creates a scaffolded change in the planning home resolved by the CLI.

3. **Get the artifact build order**
   ```bash
   tspec status --change "<name>" --json
   ```
   Parse the JSON to get:
   - `applyRequires`: array of artifact IDs needed before implementation (e.g., `["tasks"]`)
   - `artifacts`: list of all artifacts, each with its `status` and its `requires` edges (the artifact IDs it directly depends on)
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context. Use these instead of assuming repo-local paths.

4. **Create every artifact in the required set**

   Use a todo list to track progress through the artifacts.

   Loop through artifacts in dependency order (artifacts with no pending dependencies first):

   a. **For each artifact that is `ready` (dependencies satisfied)**:
      - Get instructions:
        ```bash
        tspec instructions <artifact-id> --change "<name>" --json
        ```
      - The instructions JSON includes:
        - `context`: Project background (constraints for you - do NOT include in output)
        - `rules`: Artifact-specific rules (constraints for you - do NOT include in output)
        - `template`: The structure to use for your output file
        - `instruction`: Schema-specific guidance for this artifact type
        - `syntaxHint`: mandatory Org syntax rules for `.org` artifacts; follow them exactly
        - `skipped`/`warning`: present when the change declares skip_specs and this artifact must NOT be created - stop and pick another artifact
        - `resolvedOutputPath`: Resolved path or pattern to write the artifact
        - `dependencies`: Completed artifacts to read for context
      - Read any completed dependency files for context - always re-read them from disk, even if you saw them earlier in the conversation (the user may have edited them)
      - **Inspect the relevant project before drafting**: Read `context` and `rules` first, then inspect relevant implementation, nearby tests, configuration, and documentation outside `tspec/`. Keep inspection read-only and proportional to the change; reuse findings for later artifacts and inspect more only as needed.
        - Identify the target project from the request and project context; the planning home may be separate from the code. If the target is unclear, ask. For greenfield or non-code changes, inspect the available structure and relevant documents. If source is unavailable, state the limitation and ask when it materially affects the plan.
        - Ground scope, approach, and tasks in what you find. Distinguish observed behavior from assumptions and proposed additions; surface conflicts with existing specs instead of silently deciding which is correct.
        - Do this discovery now, rather than leaving generic "explore the codebase" or "make a plan" tasks for implementation. Keep any necessary follow-up investigation specific to an unresolved question.
      - Choose the output path before creating anything. If `resolvedOutputPath` is a glob, follow `instruction` to choose a concrete path inside `changeRoot` that matches the glob, and verify it remains inside `changeRoot` after resolving symlinks, both in its parent directories and in the file itself if it already exists; if it does not, stop and tell the user. Otherwise the output path is `resolvedOutputPath`
      - If the `instruction` field delegates creation to a specific skill or command, invoke it only if it can write the artifact to that output path; otherwise stop and tell the user. Then verify the artifact file exists at that output path
      - Otherwise create the artifact file using `template` as the structure and write it to that output path
      - Apply `context` and `rules` as constraints - but do NOT copy them into the file
      - Show brief progress: "✓ Created <artifact-id>"

   b. **Continue until every artifact in the required set exists (not just `apply.requires`)**
      - After creating each artifact, re-run `tspec status --change "<name>" --json`
      - The required set is `applyRequires` plus every artifact reachable from those by following the `requires` edges in `status --json` - walk them transitively (spec-driven closes over proposal, specs, design, tasks). Leave artifacts outside that set alone
      - `status` is file-existence only, so an `applyRequires` artifact reading `done` does NOT mean its dependencies exist - writing `tasks.md` early marks `tasks` done while `specs` was never written. Use each artifact's `requires` edges, not its `status`, to build the required set: a `done` artifact still lists what it depends on
      - An artifact already reading `status: "skipped"` is satisfied: the change declares `skip_specs` in `.openspec.yaml`, so its files must NOT exist. Never try to create one
      - Create every artifact in the required set that is missing, then re-check - creating one can unblock others
      - Skip one only when `status` already reports it `skipped`, or when its own `instruction` says it is conditional: run `tspec instructions <artifact-id> --change "<name>" --json` and skip only if its `instruction` field marks it optional (e.g. "create only if..."). Spec-driven's `design.md` qualifies; `specs` qualifies only via the `skipped` status above, never by your own judgment. Tell the user, and do not reconsider it
      - Dependencies are enablers, not gates: if a required artifact is still `blocked` only because you skipped a conditional dependency, write it anyway
      - Stop when every artifact in the required set is `done`, `skipped`, or was deliberately skipped

   c. **If an artifact requires user input** (critically unclear context):
      - Ask the user to clarify
      - Then continue with creation

5. **Show final status**
   ```bash
   tspec status --change "<name>"
   ```

**Output**

After completing all artifacts, summarize:
- Change name and location
- List of artifacts created with brief descriptions, plus any conditional artifact you skipped and why
- What's ready: "All artifacts needed for implementation are ready."
- Prompt: "The plan is ready for review. When you’re ready, ask me to apply it."

**Artifact Creation Guidelines**

- Follow the `instruction` field from `tspec instructions` for each artifact type - it is the authoritative guidance, even for familiar artifact names
- For `.org` artifacts, apply the Org syntax guidance above and the returned `syntaxHint`; write each file in Org syntax
- If the `instruction` field directs you to use a specific skill or command to create the artifact, invoke it instead of writing the artifact directly - but only once you have chosen and checked the output path, and only if it can write there
- The schema defines what each artifact should contain - follow it
- Read dependency artifacts for context before creating new ones
- Use `template` as the structure for your output file - fill in its sections
- **IMPORTANT**: `context` and `rules` are constraints for YOU, not content for the file
  - Do NOT copy `<context>`, `<rules>`, `<project_context>` blocks into the artifact
  - These guide what you write, but should never appear in the output

**Guardrails**
- Create every artifact the apply phase transitively depends on, not just the ids listed in `apply.requires`
- Always read dependency artifacts before creating a new one - re-read from disk, not from conversation memory (files may have changed since you last saw them)
- If context is critically unclear, ask the user - but prefer making reasonable decisions to keep momentum
- If a change with that name already exists, suggest continuing that change instead
- Verify each artifact file exists after writing before proceeding to next
- For native Org schemas (`spec-driven-org` or custom `.org` forks), follow the 5-file layout: required `proposal.org`, `specs/<capability-path>/spec.org`, and `tasks.org`; optional `design.org` (architecture, module breakdown, technical trade-offs, risks, and boundaries); and optional `model.mmd` (core state-machine and execution-flow abstractions in Mermaid `stateDiagram-v2`, supporting `state "Title" as ID`, `event [guard] / effect # note`, and `note right of ID ... end note`; `scope=persistent target=<kebab-id>` promotes to `tspec/models/<target>.mmd` on archive, while ephemeral models archive only with the change; never create `model.view.json`). Seed tasks via `tspec task create` (auto-assigns stable `:ID:` — never hand-write UUIDs), and never generate a `tasks.md` projection; every `.org` artifact must use Org syntax, never Markdown syntax. Create Org tasks with `tspec task create --change "<name>" --title "<text>" --description "..." --criteria "..."` plus exactly one placement: `--id <position>` (a new position, e.g. 1 or 1.2) or `--before/--after id:<orgId>` (beside an existing task). A direct run with `--json` needs no preview. Only a reference to an existing task by position number (a positional `--depends-on`, `--before`, or `--after`) needs the two-step form: run with `--preview --json`, read the top-level `previewHash`, then re-run unchanged with `--preview-hash <hash> --json`; switching that reference to `id:<orgId>` skips the preview entirely. `--title` is required; `create`/`edit` take `--description`/`--criteria`, while `--body` is only for `tspec task evidence`. The resulting `--json` output has no top-level `id`: the new task Org ID is at `details.orgId`; use `id:<orgId>` for later selectors and dependencies, or read `tasks[].id` back from `tspec task list --json`. Give every leaf concrete acceptance criteria: `tspec task evidence` refuses a task without them.
