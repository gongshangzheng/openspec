---
name: openspec
description: The starting point for anything OpenSpec. Use when the user asks for OpenSpec work without naming a skill, is unsure how to do something in OpenSpec, asks where a change stands, what to do next, which tasks block which, or which tasks can start now (dependency or wave questions), or asks for several OpenSpec steps at once. Also use when the user says "openspec" and no more specific OpenSpec skill fits.
allowed-tools: Bash(openspec:*)
license: MIT
compatibility: Requires openspec CLI.
metadata:
  internal: true
  author: openspec
  version: "1.0"
  references: "f91ea8b957ec"
---

OpenSpec helps people and coding agents agree on what software should do, and keeps that agreement true as the code changes. Each change is planned as an update to the specs, reviewed before code is written, and merged into them once it is built.

You are the starting point for anything OpenSpec in this project. Work out what the user needs, then do one of three things: answer their question, hand the request to the skill that does it, or run several skills in order.

**How OpenSpec fits together**

- `openspec/specs/` says how the system behaves today.
- `openspec/changes/<name>/` holds one planned change: its proposal, spec updates, design and tasks.
- A change usually goes: explore (optional), propose, apply, verify (optional), archive. Archiving updates the specs and moves the change to `openspec/changes/archive/`.
- Change documents and tasks are living: update proposal, design, specs, and tasks whenever facts, constraints, errors, or missed tasks call for it, following Org syntax and existing CLI steps.
- For Org tasks, start or advance the current task with `openspec task next --start --change <name> --json` to receive the role contract and start guidance. View runnable tasks and parallel waves with `openspec task next --runnable --waves --change <name> --json`, and use `openspec task list --change <name>` to view tasks in document order. Use `openspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.

**When the user is unsure**

If they ask where things stand or what to do next, read `references/where-things-stand.md` and follow it.

If they ask how OpenSpec works or how to set something up, read `references/answers.md` and answer from it.

**Dependency and wave questions**

If the user asks about task dependencies, waves (波次), who blocks whom, or what can start now, answer from the task graph, not from the task list layout: run `openspec task graph --change "<name>"` for the text summary, and `--format html` or `--serve` when they want to see the wave view. Waves follow the dependency topology: a task with no unfinished dependency is in wave 0 (leftmost, can run first); otherwise its wave is 1 + the highest wave of its unfinished dependencies. Tasks in the same wave share a column, dependency edges run left to right, and finished dependencies do not block. Division of labor with torcho: the OpenSpec graph only presents dependencies and waves — the fact source stays the `openspec_entry` `ready`/`blockedBy` snapshot (`openspec task graph --json`). Whether a writer may actually be dispatched, and whether two tasks' write scopes conflict, is decided finally by `torcho graph`/`torcho delegate`; a graph page never substitutes for that admission check.

**Pick the skill**

When the user asks for work, find the row that matches, then use that skill and follow its steps.

| The user wants to | Use |
|---|---|
| think an idea or problem through before deciding what to build | `openspec-explore` |
| describe what to build and get the whole plan: proposal, specs, design, tasks | `openspec-propose` |
| start a change and write its plan one artifact at a time | `openspec-new-change` |
| write the next artifact of a change | `openspec-continue-change` |
| write every remaining artifact of a change at once | `openspec-ff-change` |
| revise the plan of an existing change | `openspec-update-change` |
| implement the tasks of a change | `openspec-apply-change` |
| check the code against a change before archiving it | `openspec-verify-change` |
| update the main specs from a change and keep the change open | `openspec-sync-specs` |
| finish a change and archive it | `openspec-archive-change` |
| archive several finished changes at once | `openspec-bulk-archive-change` |
| take a guided first run through OpenSpec | `openspec-onboard` |

- If the request could mean more than one row, ask which, naming the choices.
- If the skill for the row is not installed, say so, then read `references/without-skills.md` and follow the section for that skill. Tell the user they can install it with `openspec config profile`, then `openspec update`.

**Several steps at once**

If the request asks for more than one row, such as "verify this change, then archive it", do them in order, one skill at a time. Finish each before you start the next. Each skill's own rules still apply: when one tells you to stop and wait for the user, stop there and say what comes next.

**If this project does not use OpenSpec**

If you picked this skill yourself and `openspec list --json` reports `"root": null`, set OpenSpec aside and answer the request normally. If the user asked for OpenSpec, offer to set it up with `openspec init`.
