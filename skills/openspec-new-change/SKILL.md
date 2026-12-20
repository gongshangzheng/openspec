---
name: openspec-new-change
description: Start a new OpenSpec change using the experimental artifact workflow. Use when the user wants to create a new feature, fix, or modification with a structured step-by-step approach. Also use when the user says "tspec new change" or "opsx new".
allowed-tools: Bash(tspec:*)
license: MIT
compatibility: Requires tspec CLI.
metadata:
  author: tspec
  version: "1.0"
---

Start a new change using the experimental artifact-driven approach.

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

2. **Determine the workflow schema**

   Use the default schema (omit `--schema`) unless the user explicitly requests a different workflow.

   **Use a different schema only if the user mentions:**
   - A specific schema name → use `--schema <name>`
   - "show workflows" or "what workflows" → run `tspec schemas --json` and let them choose

   **Otherwise**: Omit `--schema` to use the default.

3. **Create the change directory**
   ```bash
   tspec new change "<name>"
   ```
   Add `--schema <name>` only if the user requested a specific workflow.
   This creates a scaffolded change in the planning home resolved by the CLI.

4. **Show the artifact status**
   ```bash
   tspec status --change "<name>" --json
   ```
   Use the returned `planningHome`, `changeRoot`, `artifactPaths`, and `nextSteps` instead of assuming repo-local paths.

5. **Get instructions for the first artifact**
   The first artifact depends on the schema (e.g., `proposal` for spec-driven-org or spec-driven).
   Check the status output to find the first artifact with status "ready".
   ```bash
   tspec instructions <first-artifact-id> --change "<name>"
   ```
   This outputs the template and context for creating the first artifact.
   For `.org` artifacts, treat the returned `syntaxHint` and Org syntax rules as mandatory.

6. **STOP and wait for user direction**

**Output**

After completing the steps, summarize:
- Change name and location
- Schema/workflow being used and its artifact sequence
- Current status (0/N artifacts complete)
- The template for the first artifact
- Prompt: "Ready to create the first artifact? Just describe what this change is about and I'll draft it, or ask me to continue."

**Guardrails**
- Do NOT create any artifacts yet - just show the instructions
- Do NOT advance beyond showing the first artifact template
- If the name is invalid (not kebab-case), ask for a valid name
- If a change with that name already exists, suggest continuing that change instead
- Pass --schema if using a non-default workflow
