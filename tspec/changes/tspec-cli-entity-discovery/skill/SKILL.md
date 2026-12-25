---
name: tspec
description: Discover and use tspec for offline specifications, changes, Org tasks, FSMs, and local decisions through scoped CLI entry points.
license: MIT
compatibility: Requires tspec CLI.
metadata:
  author: tspec
  version: "1.0"
---

<!-- Target design sample for tspec-cli-entity-discovery. Not generated from product templates and not verified against an implemented CLI. -->

# tspec

`tspec` manages offline specifications, Change artifacts, the Org task tree, FSMs, and local decisions. Runtime dispatch, agents, and execution permission belong to `torcho`; ordinary projects do not need Research or a running Core.

## Discovery

- Start with `tspec --help` to list scopes, `tspec <domain> --help` to list that scope's commands, and `tspec <domain> <command> --help` for required options and short examples.
- List one level with `tspec instructions [<key>] --list`. `tspec instructions <key>` shows only the description. Add `--content` to read that page; follow references only when needed.

## Scoped entry points

- Use `tspec task split` to subdivide a task, `tspec task dependency` to adjust prerequisites, and `tspec task tag` to manage membership. Read `tspec instructions task.split --content` for the preview and confirmation steps.

- Before creating a standard Change, run `tspec instructions clarify --content` to read the short checklist. `tspec change new <name>` prints a short prompt and writes nothing; once requirements are clear, `tspec change new <name> --clarified` creates from templates. `--clarified` confirms clarified requirements only, never permission. `tspec change quick` keeps its lightweight path.
- Query task candidates with `tspec task next`; it groups startable leaf tasks by visible Active Change and omits empty groups. Use `tspec task next --change <slug,...>` to select groups in input order and retain explicitly named empty groups. For directed reads use `tspec task tree --change <id>` and `tspec task show <handle> --change <id>`, address tasks by stable `handle`, and pass `--change` explicitly to reads, actions, and writes. Queries never claim, write, or dispatch; `task next` discovers candidates only.
- Write criteria with `tspec task criterion add <handle> --change <id> --verifier script:<path>` or `--verifier intelligence`; append task-level material with `tspec task evidence`; submit with `tspec task submit <handle> --change <id> --input-file <path>`. List child items with `task list <handle> --change <id> --sections criteria,evidences`; read the verification summary, including review-material handles, with `task show <handle> --change <id> --sections verification`, or read selected title and body only with `task show <handle> --change <id> --criterion` or `--evidence`. JSON details stay in `tspec instructions task.submit --content`.
- Inspect and write specs with `tspec spec show <id> --req "<name>"`, `spec requirement add`, `spec constraint add`, or `spec scenario add --under <slug>`; compare a capability against its base with `tspec spec diff <capability> --change <slug>`; inspect FSMs with `tspec fsm show <name> --state <state>`; force full Change revalidation with `tspec change validate <id> --strict --no-cache --json` only when cache reuse must be bypassed.

## Boundaries

- Facts in queries and permissions on writes are separate: `--role` selects guidance text only, and engines re-check state and authorization on every write. Do not decide on the user's behalf without authorization.
- `tspec graph` is a local web page host for a person or the App; read task dependencies with `task tree` or `task next` instead.
- Research commands and keys appear only when project configuration explicitly enables Research; tspec never executes experiments or starts agents.
