---
name: openspec-apply-change
description: Implement tasks from an OpenSpec change. Use when the user wants to start implementing, continue implementation, or work through tasks. Also use when the user says "openspec apply", "opsx apply", or "openspec implement".
allowed-tools: Bash(openspec:*)
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
---

Implement tasks from an OpenSpec change.

**Org syntax for `.org` change documents (mandatory)**
- All `.org` change documents (`proposal.org`, `design.org`, `tasks.org`, `specs/**/*.org`) MUST use Org syntax (Org headings, property drawers, lists, inline code, source blocks, tables); never use Markdown syntax.
- Honor the `syntaxHint` returned by `openspec instructions <artifact-id> --change "<name>" --json`, follow its `template`, and keep `tasks.org` in the `leaf-v1` Org model.

**Living change:** Change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, and tasks as needed (including inserting or splitting tasks), following Org syntax and existing CLI steps.

**Store selection:** If targeting a registered store, run `openspec store list --json`, then pass `--store <id>` on all store-scoped CLI commands (treat `--store <id>` as sticky for the rest of the workflow). Every unscoped example of those commands below is shorthand: before running it, append the flag. Without a store, commands act on the nearest `openspec/` root.

**Project check:** Before any write (`new change`, `archive`, `sync`, or artifact edits), run `openspec list --json` (with `--store <id>` if a store is selected) and check `root` (a non-zero exit with `"root": null` is normal).
- If an error starts with `Declared in` or `Invalid store declaration in`, stop before writing and show its `message` and `fix`.
- **Auto-selected** (user did not name OpenSpec or this skill) with `"root": null`: drop OpenSpec and answer normally without mentioning OpenSpec setup.
- **Explicit OpenSpec request** (user named or invoked OpenSpec/this skill) with `"root": null`: stop before writing and ask whether to run `openspec init`, pass `--store <id>`, or continue without OpenSpec.
- Never run `openspec init` or create `openspec/` files as a side effect.

**Input**: Optionally specify a change name (e.g., `openspec-apply-change add-auth`). If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**Steps**

1. **Select the change**

   If a name is provided, use it. Otherwise:
   - Infer from conversation context if the user mentioned a change
   - Auto-select if only one active change exists
   - If ambiguous, run `openspec list --json` to get available changes and ask the user to select one

   Always announce: "Using change: <name>" and how to override (e.g., `openspec-apply-change <other>`).

2. **Check status to understand the schema**
   ```bash
   openspec status --change "<name>" --json
   ```
   Parse the JSON to understand:
   - `schemaName`: The workflow being used (e.g., "spec-driven", "spec-driven-org", or a custom fork)
   - `planningHome`, `changeRoot`, and `actionContext`: planning scope and edit constraints
   - Which artifact contains the tasks (typically "tasks" for spec-driven, check status for others)

3. **Get apply instructions**

   ```bash
   openspec instructions apply --change "<name>" --json --role <role>
   ```

   Pass the role this session actually runs as: `solo` (default), `planner`,
   `executor`, or `verifier`. The CLI rejects an unknown value, so never
   substitute a role you were not given.

   This returns:
   - `contextFiles`: artifact ID -> array of concrete file paths (varies by schema - could be proposal/specs/design/tasks or spec/tests/implementation/docs)
   - Progress (total, complete, remaining)
   - Task list with status, source path, and source line
   - Dynamic instruction based on current state
   - `role` and `roleContract`: the execution contract for the role you passed. Act inside it; never re-derive one from another role's wording.
   - Optional `context`: current required project instruction input from the selected root
   - Optional `operationGuidance`: current advisory guidance for apply
   - `missingArtifacts` (when present): required artifact ids with no output

   **Handle states:**
   - If `state: "blocked"`: show the message and pause implementation.
     - If `missingArtifacts` is non-empty: show the missing artifacts and the recovery step from the CLI’s `instruction` field. Keep the selected store on any follow-up command.
     - Otherwise, follow the CLI instruction to create or repair the schema-configured tracking file from existing planning artifacts. Do not assume another artifact is ready or start implementation while blocked.
   - If `state: "all_done"`: report that all tracked tasks are complete and suggest review or verification as appropriate before archiving
   - Otherwise: proceed to implementation

   Treat `context` as a required prompt-level input. Read and consider it, and
   apply relevant project facts, conventions, and constraints while implementing.
   Treat `operationGuidance` as optional additive advice. Read and consider every
   entry, and follow entries that are applicable and compatible with the built-in
   workflow.

   Keep both fields separate from CLI-returned state, missing artifacts, tasks,
   progress, `contextFiles`, and the built-in `instruction`. They are not
   evidence of task completion, do not replace the built-in instruction, and do
   not permit bypassing a blocked state. If context conflicts with the built-in
   instruction, an explicit user choice, or a CLI-controlled value, report the
   conflict and preserve the controlling value. If guidance is inapplicable or
   conflicts with those controlling inputs, do not follow it and explain why.
   These are prompt-level behavior contracts, not enforceable checks.

4. **Read context files**

   Read every file path listed under `contextFiles` from the apply instructions output.
   The files depend on the schema being used:
   - **spec-driven**: proposal, specs, design, tasks
   - **Org schemas (`spec-driven-org` or custom `.org` forks)**: native `.org` 5-file layout (`proposal.org`, `specs/<capability-path>/spec.org`, optional `design.org`, optional `model.mmd`, `tasks.org`) returned in `contextFiles` — never create or maintain a `tasks.md` projection or `model.view.json`
   - Other schemas: follow the contextFiles from CLI output

   Do not copy `context` or `operationGuidance` verbatim into implementation
   files or planning artifacts unless the user separately asks for that content.

5. **Show current progress**

   Display:
   - Schema being used
   - Progress: "N/M tasks complete"
   - Remaining tasks overview
   - Dynamic instruction from CLI

**Parallel writers (Org schemas)**

- Read ready leaf tasks and mutex waves with `openspec task next --runnable --waves --change "<name>" --json`, and batch-read minimal task details as needed with `openspec task show <id...> --change "<name>" --json` (add `--full` only when you need the full property drawer, dispatch declarations, and hierarchy metadata). Candidates come from that snapshot alone — a task needs no parallel marker — and listing them starts no writer. Combine these reading and state-machine commands flexibly as needed; no rigid invocation sequence is required. Use `openspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.
- Dispatch writers only when this round already carries explicit user authorization for parallel execution. Without it, stop at the candidate list and ask once; never infer authorization from titles, readiness or dependencies.
- Pass each candidate's confirmed repository-relative files, its isolated workspace, its independent verification and that same snapshot to your host's own subagent dispatcher: one worker per accepted task, in its own workspace, started with `--role executor` so it receives the executor contract card. Never spawn writers as CLI subprocesses.
- An authorized round does not re-ask for each batch. Report started and not-started tasks together with their reasons, and do not retry a failed dispatch.
- The parent agent keeps `tasks.org`, the verification evidence and the merges. A dispatched `executor` implements and self-checks only: it must not run `openspec task done`, `abort`, `reopen`, or `evidence`, and must never edit `tasks.org`.

**Task graph views**

`openspec task graph --change "<name>"` renders the same snapshot in several formats; pick by audience, not by habit:

- Default text format (and `--json` for the machine-readable snapshot): the terminal summary of nodes, dependency edges, ready/blocked state and diagnostics. This is the format to quote when reporting who blocks whom or what can start now. The fact source is the `openspec_entry` `ready`/`blockedBy` fields in the JSON snapshot, never the drawing.
- `--format mermaid`: Mermaid flowchart source for embedding in docs or chat. Parents render as subgraphs carrying stable IDs and subtree progress; at a `--depth` boundary a parent collapses to a summary box.
- `--format svg`: a static rendered image (with a replay / wave-demo timeline). It writes to stdout, or to `--output <file>`; the summary line (mode, leaves, timestamps, waves, nodes) goes to stderr.
- `--format html`: a single-file interactive page with the wave view. It writes to stdout, or to `--output <file>` for sharing. Evidence bodies stay out of the page unless `--include-evidence-body` is passed.
- `--serve`: the live page at `http://127.0.0.1:4317/` by default (`--port <n>` to change it, `--no-open` to skip opening a browser). The server watches the tasks file and pushes updates to open pages. The page is read-only: it never edits `tasks.org` or task state — change tasks through `openspec task` commands (or torcho dispatch), then let the page refresh. `--serve` cannot be combined with `--format`, `--output`, or `--json`. Seeing a task in an early wave is not dispatch admission: write-scope conflicts and workspace leases are still decided finally by `torcho graph`/`torcho delegate`.

Two limits shape every rendered view:

- `--depth <n>` (mermaid/svg/html only): a positive integer counting the top level as 1. Omit it to expand the whole tree. At the boundary, parents collapse into summary boxes with a hidden-task count, and dependency edges touching hidden tasks are dropped and counted rather than reattached to the summary box — a dropped edge at the boundary is an omission, not a missing dependency.
- `--max-nodes <n>` (svg/html/`--serve`): an integer from 1 to 5000, default 400. Omitting it means the default 400, not unlimited. When the visible nodes exceed the limit the command fails and names the count; shrink the view with `--depth` or raise `--max-nodes`.

Waves (波次) in these views follow the dependency topology, computed over unfinished dependencies only: a task with no unfinished dependency is in wave 0 (the leftmost column — it can run first); otherwise its wave is 1 + the highest wave of its unfinished dependencies. Tasks in the same wave share a column, dependency edges run left to right, and a finished dependency does not block or push a task right. (The mutex groups from `openspec task next --runnable --waves` are a different thing: a greedy packing of dispatch candidates by disjoint write claims, not dependency waves.)

Diagnostics printed with the graph mean the plan itself needs repair before dispatch:

- A dependency cycle (`dependency_cycle` diagnostic): the named tasks depend on each other in a loop. Every task in the cycle is blocked (`blockedBy` reason `cycle`); the layout ignores cycle edges so the page still renders deterministically, which hides the loop visually — trust the diagnostic, not the drawing. Break the cycle in `tasks.org`.
- An unresolved / dangling dependency (`dangling_dependency` diagnostic, counted as unresolved dependencies): a task depends on an unknown task ID. That edge never resolves and the dependent task never becomes ready until the target ID exists or the dependency line is corrected in `tasks.org`.

6. **Implement tasks (loop until done or blocked)**

   For each pending task:
   - Show which task is being worked on
   - Make the code changes required
   - Keep changes minimal and focused
   - **Markdown tracked tasks (`.md`)**:
     - Before editing, confirm the checkbox at the returned `sourcePath` and `line` still matches the task description; if it does not, rerun the apply instructions and use the refreshed location
     - Mark the task complete at its returned `sourcePath` and `line`: `- [ ]` → `- [x]`
   - **Org tracked tasks (`.org`, e.g., `tasks.org` from `spec-driven-org` or custom `.org` forks)**:
     - Inspect and navigate tasks flexibly (no fixed command order is required) using minimal-payload defaults: `openspec task list --change "<name>"`, batch `openspec task show <id...> --change "<name>"`, `openspec task current --change "<name>"`, and `openspec task next --runnable --waves --change "<name>" --json` (add `--full` only when you need the full property drawer and hierarchy metadata); advance the non-conflicting leaves of a wave in parallel.
     - Call `openspec task next --start --change "<name>" --json --role <role>` before implementation (or `openspec task batch --action start|done --task id:<org-id> --change "<name>"` for atomic multi-leaf transitions when your role owns task state). Read and follow any returned guidance and `roleContract`, and use the stable `id:<org-id>` selector for writes. Manual `openspec task start <id> --change "<name>" --json` returns the same start guidance and a hint to read the role contract; follow the same role contract and scope review before implementing.
     - As `solo` or `planner` you own task state: record verification evidence first via `openspec task evidence <id> --change "<name>" --result pass --body "..."`, then mark complete via `openspec task done <id> --change "<name>"` (or `openspec task reopen <id> --change "<name>"` if follow-up work is needed). `task evidence` requires the leaf to have acceptance criteria — create leaves with `--criteria` or add them first via `openspec task edit <id> --criteria "..."`
     - As `executor` or `verifier` you do not own task state: implement and report, and leave `openspec task evidence` / `done` / `abort` / `reopen` to the parent
     - Verify archive readiness with `openspec task ready --change "<name>"` and never create a `tasks.md` projection
     - If your role owns task edits, keep `tasks.org` in Org syntax (star headings, `:PROPERTIES:` drawers, `~code~`); never write Markdown syntax or `- [ ]` checkboxes
   - Rerun the apply instructions and confirm that task is now done and progress changed
   - Continue to next task

   **Pause if:**
   - Task is unclear → ask for clarification
   - Implementation reveals changed facts or a design issue → check and update proposal, design, specs, or tasks to match, then continue
   - A task needs work beyond what the spec and tasks describe, or you are tempted to drop, narrow, defer, or accept exceptions to specified behavior to make it fit → check and update proposal, design, specs, and tasks to cover the added scope, surface the added scope and pause only if it needs user agreement, and do not absorb it silently
   - Error or blocker encountered → report and wait for guidance
   - User interrupts

7. **On completion or pause, show status**

   Display:
   - Tasks completed this session
   - Overall progress: "N/M tasks complete"
   - If all done: report that tracked tasks are complete and suggest review or verification as appropriate before archiving
   - If paused: explain why and wait for guidance

**Output During Implementation**

```
## Implementing: <change-name> (schema: <schema-name>)

Working on task 3/7: <task description>
[...implementation happening...]
✓ Task complete

Working on task 4/7: <task description>
[...implementation happening...]
✓ Task complete
```

**Output On Completion**

```
## Implementation Complete

**Change:** <change-name>
**Schema:** <schema-name>
**Progress:** 7/7 tasks complete ✓

### Completed This Session
- [x] Task 1
- [x] Task 2
...

All tracked tasks are complete. Review or verify the change as appropriate
before archiving. Review the completed work, then ask to archive this change.
```

**Output On Pause (Issue Encountered)**

```
## Implementation Paused

**Change:** <change-name>
**Schema:** <schema-name>
**Progress:** 4/7 tasks complete

### Issue Encountered
<description of the issue>

**Options:**
1. <option 1>
2. <option 2>
3. Other approach

What would you like to do?
```

**Guardrails**
- Keep going through tasks until done or blocked
- Always read context files before starting (from the apply instructions output)
- If task is ambiguous, pause and ask before implementing
- If implementation reveals changed facts or issues, check and update proposal, design, specs, or tasks as needed
- Keep code changes minimal and scoped to each task
- Update task checkbox immediately after completing each task
- Pause on errors, blockers, or unclear requirements - don't guess
- When a task needs work beyond what the spec describes, update proposal, design, specs, and tasks to cover the added scope, surface the added scope and pause only if it needs user agreement - never silently narrow, defer, or simplify away specified behavior
- Only mark a task `- [x]` (or `openspec task done` for `.org` tasks, when your role owns task state) when its specified behavior is fully implemented and verified, not when it is partially done or deferred
- Stay inside the returned `roleContract`: `executor` and `verifier` never run `openspec task evidence`, `done`, `abort`, or `reopen`, and never edit `tasks.org`
- Use contextFiles from CLI output, don't assume specific file names
- Use each Markdown task's sourcePath and line to update its exact checkbox; if your role owns task state, update `tasks.org` through `openspec task` (`list`/`show`/`current`/`next`/`batch`/`evidence`/`done`/`reopen`/`ready`) rather than Markdown checkboxes or generating `tasks.md`
- Do not use context or operation guidance as proof that a task is complete
- Apply relevant project context; report conflicts with controlling workflow inputs
- Consider every guidance entry; explain any inapplicable or conflicting advice
- Do not copy runtime context or operation guidance into implementation files or planning artifacts
- Preserve CLI-controlled blocked/ready/all-done behavior and completion criteria

**Fluid Workflow Integration**

This skill supports the "actions on a change" model:

- **Can be invoked anytime**: Before all artifacts are done (if tasks exist), after partial implementation, interleaved with other actions
- **Living change documents**: If implementation reveals changed facts, constraints, or design issues, check and update proposal, design, specs, and tasks as needed, then continue - not phase-locked, work fluidly
