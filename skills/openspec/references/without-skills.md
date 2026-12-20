# Doing a step without its skill

**Living change:** Change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, and tasks as needed (including inserting or splitting tasks), following Org syntax and existing CLI steps.

Use this when the skill for a step is not installed. Each section is the CLI path for one skill. Run the commands from the project root and read their `--json` output. The user can install the skill instead with `tspec config profile`, then `tspec update`.

## openspec-explore

Exploring is a conversation, not a command. Read `tspec list --json`, the specs that matter, and the code, then think the problem through with the user. Write no code and no change files until they decide what to build.

## openspec-propose, openspec-new-change, openspec-continue-change, openspec-ff-change

1. Start the change: `tspec new change "<name>"`, using a short kebab-case name.
2. Run `tspec status --change "<name>" --json` to see which artifacts are ready.
3. For each artifact you write, run `tspec instructions <artifact-id> --change "<name>" --json` and follow its `instruction` and `template`. Write the file at its `outputPath`.
   For `.org` artifacts, follow the returned `syntaxHint` and write Org syntax only (never Markdown syntax).
4. Repeat steps 2 and 3. Stop after one artifact for a step-by-step change; keep going until planning is complete when the user wants the whole plan.

For state-machine changes, prefer the order proposal → FSMs → specs → design → tasks, subject to schema dependencies and the project planning gate. Put state and transition topology in change-local `fsms/<name>.mmd` and guard/effect definitions, error codes, rules, and scenarios in `specs/<capability-path>/spec.org`. Use `%% tspec-fsm: mode=full target=<kebab-id>` for full files or `%% tspec-fsm: mode=delta target=<kebab-id>` with `%% ADDED`, `%% MODIFIED`, and `%% REMOVED` sections for deltas. Inspect existing topology with `tspec fsm list` and `tspec fsm show <name> [--state <id>] [--event <name>]`; find semantics with `tspec spec list` and `tspec spec search <query>`. These commands support `--json`.

## openspec-update-change

Read the change's files, revise the ones the user asked about or that new facts require, then run `tspec validate "<name>"` and fix what it reports. Change planning files only, never code. For `.org` artifacts, follow the returned `syntaxHint` and keep the files in Org syntax, never Markdown syntax.

## openspec-apply-change

Run `tspec instructions apply --change "<name>" --json`, read the files it lists under `contextFiles`, then do the pending tasks. Markdown changes tick each task in `tasks.md` (`- [ ]` to `- [x]`); Org changes use `tspec task` commands on `tasks.org` and never use Markdown checkboxes. For Org tasks, start or advance the current task with `tspec task next --start --change "<name>" --json`, which returns the role contract and start guidance. View runnable tasks and parallel waves with `tspec task next --runnable --waves --change "<name>" --json`, advance the non-conflicting leaves of a wave in parallel, and use `tspec task list --change "<name>"` to view tasks in document order. Use `tspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step. Manual `tspec task start` follows the same role contract and scope review.

## openspec-verify-change

Read the change's tasks and specs, then check the code against each: every task done, every requirement and scenario implemented. Report what is missing and, when the change documents themselves need revision, recommend updating them and re-verifying before archiving. Change no files.

## openspec-sync-specs

No command updates the main specs and keeps the change open. Either merge each file under `tspec/changes/<name>/specs/` into the matching `tspec/specs/<capability>/spec.md` by hand and run `tspec validate --specs`, or archive the change, which merges them for you.

## openspec-archive-change, openspec-bulk-archive-change

First check the change is finished: `tspec status --change "<name>" --json` shows its artifacts, and `tspec list --json` shows `completedTasks` of `totalTasks`. If anything is unfinished, tell the user and ask before you go on. Then run `tspec archive "<name>" --yes`, which merges the change's spec updates into the main specs and moves the change to the archive. For several changes, do one at a time.

## openspec-onboard

Walk the user through one small change in their own project: explore it, propose it, apply it, archive it, using the sections above.
