/**
 * The router skill: the one place to start for anything tspec. It answers
 * questions about where things stand and how tspec works, hands a request
 * to the workflow skill that does it, and runs several of them in order. It
 * holds no workflow steps of its own. What it needs only sometimes lives in
 * its `references/` files.
 */
import type { SkillTemplate } from '../types.js';
import { FSM_CREATION_RULE, LIVING_CHANGE_GUIDANCE } from '../../org-authoring-guidance.js';

export const ROUTER_SKILL_NAME = 'openspec';

const WITHOUT_SKILLS = `# Doing a step without its skill

${LIVING_CHANGE_GUIDANCE}

Use this when the skill for a step is not installed. Each section is the CLI path for one skill. Run the commands from the project root and read their \`--json\` output. The user can install the skill instead with \`tspec config profile\`, then \`tspec update\`.

## /opsx:explore

Exploring is a conversation, not a command. Read \`tspec change list --json\`, the specs that matter, and the code, then think the problem through with the user. Write no code and no change files until they decide what to build.

## /opsx:propose, /opsx:new, /opsx:continue, /opsx:ff

1. Start the change: \`tspec change new "<name>"\`, using a short kebab-case name.
2. Run \`tspec status --change "<name>" --json\` to see which artifacts are ready.
3. For each artifact you write, run \`tspec instructions <artifact-id> --change "<name>" --detail instruction --json\` and \`tspec instructions <artifact-id> --change "<name>" --detail template --json\`; follow both returned \`detail.value\` fields. Write the file at its \`outputPath\`.
   For \`.org\` artifacts, follow the returned \`syntaxHint\` and write Org syntax only (never Markdown syntax).
4. Repeat steps 2 and 3. Stop after one artifact for a step-by-step change; keep going until planning is complete when the user wants the whole plan.

For state-machine changes, prefer the order proposal → FSMs → specs → design → tasks, subject to schema dependencies and the project planning gate. Put state and transition topology in change-local \`fsms/<slug>.mmd\` and guard/effect definitions, error codes, rules, and scenarios in \`specs/<capability-path>/spec.org\`. Use \`%% tspec-fsm: mode=full slug=<kebab-id> lifecycle=<terminating|persistent>\` for full files or \`%% tspec-fsm: mode=delta slug=<kebab-id> lifecycle=<terminating|persistent>\` with \`%% ADDED\`, \`%% MODIFIED\`, and \`%% REMOVED\` sections for deltas. Inspect existing topology with \`tspec fsm list\` and \`tspec fsm show <slug> [--state <id>] [--event <name>]\`; find semantics with \`tspec spec list\` and \`tspec spec search <query>\`. These commands support \`--json\`. ${FSM_CREATION_RULE}

## /opsx:update

Read the change's files, revise the ones the user asked about or that new facts require, then run \`tspec change validate "<name>"\` and fix what it reports. Change planning files only, never code. For \`.org\` artifacts, follow the returned \`syntaxHint\` and keep the files in Org syntax, never Markdown syntax.

## /opsx:apply

Run \`tspec instructions apply --change "<name>" --json\`, read the files it lists under \`contextFiles\`, then do the pending tasks. Markdown changes tick each task in \`tasks.md\` (\`- [ ]\` to \`- [x]\`); Org changes use \`tspec task\` commands on \`tasks.org\` and never use Markdown checkboxes. For Org tasks, start or advance the current task with \`tspec task next --start --change "<name>" --json\`, which returns the role contract and start guidance. View runnable tasks and parallel waves with \`tspec task next --runnable --waves --change "<name>" --json\`, advance the non-conflicting leaves of a wave in parallel, and use \`tspec task tree --change "<name>"\` to view the task tree. Use \`tspec graph\` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step. Manual \`tspec task start\` follows the same role contract and scope review.

## /opsx:verify

Read the change's tasks and specs, then check the code against each: every task done, every requirement and scenario implemented. Report what is missing and, when the change documents themselves need revision, recommend updating them and re-verifying before archiving. Change no files.

## /opsx:sync

No command updates the main specs and keeps the change open. Either merge each file under \`tspec/changes/<name>/specs/\` into the matching \`tspec/specs/<capability>/spec.md\` by hand and run \`tspec spec validate --all\`, or archive the change, which merges them for you.

## /opsx:archive, /opsx:bulk-archive

First check the change is finished: \`tspec status --change "<name>" --json\` shows its artifacts, and \`tspec change list --json\` shows \`completedTasks\` of \`totalTasks\`. If anything is unfinished, tell the user and ask before you go on. Then run \`tspec archive "<name>" --yes\`, which merges the change's spec updates into the main specs and moves the change to the archive. For several changes, do one at a time.

## /opsx:onboard

Walk the user through one small change in their own project: explore it, propose it, apply it, archive it, using the sections above.
`;

const WHERE_THINGS_STAND = `# Where things stand

${LIVING_CHANGE_GUIDANCE}

Use this when the user asks where things stand or what to do next. Look before you answer:

- \`tspec change list --json\` lists the changes in progress.
- \`tspec status --change "<name>" --json\` shows which parts of a change's plan exist and what comes next. \`tspec status --all --json\` does this for every change.
- \`tspec change show "<slug...>" [--actions] [--artifacts|--artifact <id,...>]\` prints state, leaf progress, startable count, visible upstream dependencies, and task issues (read proposal or artifact bodies with READ); \`tspec spec show "<spec-id>"\` prints a requirement catalog (\`--req <name>\` expands one requirement); \`tspec spec diff <capability> --change "<slug>"\` diffs one capability between delta and main specs.
- Dependencies and waves (波次) for one change: \`tspec graph --change "<name>"\` opens the live read-only wave page, backed by the internal read-only task graph interface. Use it when the user asks which task blocks which, what can start now, or how the work groups into waves.
- If the user names a store, add \`--store <id>\` to each of these.

Say where things stand in a sentence or two, name the next step and the skill that does it, and offer to do it. Do not start it until they say so.
`;

const ANSWERS = `# Answers to common questions

${LIVING_CHANGE_GUIDANCE}

Use this when the user asks how tspec works or how to set it up. Check an answer against the CLI's own help (\`tspec <command> --help\`) before you rely on a flag.

## Where things live

- \`tspec/specs/<capability>/spec.md\`: how the system behaves today, as requirements with scenarios.
- \`tspec/changes/<name>/\`: one planned change. Usually \`proposal.md\`, \`specs/\` (the spec updates), \`design.md\` (optional), and \`tasks.md\`.
- Org-schema changes (\`spec-driven-org\`) keep \`proposal.org\`, \`specs/**/*.org\`, \`design.org\`, and \`tasks.org\`; every \`.org\` change document uses Org syntax, never Markdown syntax.
- \`tspec/changes/archive/\`: finished changes.
- \`tspec/config.yaml\`: the project's schema, \`context\` lines every agent reads, and per-artifact \`rules\`.
- Override the planning root with a repository-relative path (for example \`.torcho/tspec/\` via \`TSPEC_DIR\`). \`tspec\` does not modify \`.gitignore\` automatically; if \`.torcho/\` is ignored and you want to track planning docs, add \`!.torcho/tspec/\` manually.

## Checking things

- What is in progress: \`tspec change list\`. The specs: \`tspec spec list\`.
- Where one change stands: \`tspec status --change "<name>"\`.
- Read a change or a spec: \`tspec change show "<name>"\` / \`tspec spec show "<spec-id>"\`.
- Check the files are well formed: \`tspec change validate "<name>"\`, or \`tspec change validate --all\`.
- A dashboard of everything: \`tspec graph\`.

## Setting things up

- Set up a project, or add an agent to it: \`tspec init\`.
- Choose which skills are installed: \`tspec config profile\`, then \`tspec update\` in each project.
- Refresh the skills after upgrading tspec: \`tspec update\`.
- Teach agents something about this project: add a short line under \`context\` in \`tspec/config.yaml\`. Edit the file only after the user approves the wording.
- See or change the artifact workflow: \`tspec schemas\` lists the schemas, \`tspec templates\` shows where each artifact's template comes from.

## Stores

A store is a separate tspec repository registered on this machine, for specs that live outside the code. Most commands accept \`--store <id>\` to work in a store instead of this project.

## Something is wrong

- Run \`tspec doctor\` and read what it reports.
`;

export function getRouterSkillTemplate(): SkillTemplate {
  return {
    name: ROUTER_SKILL_NAME,
    description: 'The starting point for anything tspec. Use when the user asks for tspec work without naming a skill, is unsure how to do something in tspec, asks where a change stands, what to do next, which tasks block which, or which tasks can start now (dependency or wave questions), or asks for several tspec steps at once. Also use when the user says "openspec" and no more specific tspec skill fits.',
    instructions: `tspec helps people and coding agents agree on what software should do, and keeps that agreement true as the code changes. Each change is planned as an update to the specs, reviewed before code is written, and merged into them once it is built.

You are the starting point for anything tspec in this project. Work out what the user needs, then do one of three things: answer their question, hand the request to the skill that does it, or run several skills in order.

**How tspec fits together**

- \`tspec/specs/\` says how the system behaves today.
- \`tspec/changes/<name>/\` holds one planned change: its proposal, spec updates, design and tasks.
- A change usually goes: explore (optional), propose, apply, verify (optional), archive. Archiving updates the specs and moves the change to \`tspec/changes/archive/\`.
- Change documents and tasks are living: update proposal, design, specs, and tasks whenever facts, constraints, errors, or missed tasks call for it, following Org syntax and existing CLI steps.
- For Org tasks, start or advance the current task with \`tspec task next --start --change <name> --json\` to receive the role contract and start guidance. View runnable tasks and parallel waves with \`tspec task next --runnable --waves --change <name> --json\`, and use \`tspec task tree [id] [--depth <n>] --change <name>\` to view the task tree (default depth 1; \`--identity-ids\`, \`--hierarchy\`, and \`--dispatch\` add named fields). Use \`tspec graph\` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.

**When the user is unsure**

If they ask where things stand or what to do next, read \`references/where-things-stand.md\` and follow it.

If they ask how tspec works or how to set something up, read \`references/answers.md\` and answer from it.

**Dependency and wave questions**

If the user asks about task dependencies, waves (波次), who blocks whom, or what can start now, answer from the task graph, not from the task tree layout: run \`tspec graph --change "<name>"\` for the read-only wave view. Waves follow the dependency topology: a task with no unfinished dependency is in wave 0 (leftmost, can run first); otherwise its wave is 1 + the highest wave of its unfinished dependencies. Tasks in the same wave share a column, dependency edges run left to right, and finished dependencies do not block. Division of labor with torcho: the tspec graph only presents dependencies and waves — the fact source stays the read-only task graph interface's \`ready\`/\`blockedBy\` snapshot. Whether a writer may actually be dispatched, and whether two tasks' write scopes conflict, is decided finally by \`torcho graph\`/\`torcho delegate\`; a graph page never substitutes for that admission check.

**Pick the skill**

When the user asks for work, find the row that matches, then use that skill and follow its steps.

| The user wants to | Use |
|---|---|
| think an idea or problem through before deciding what to build | \`/opsx:explore\` |
| describe what to build and get the whole plan: proposal, specs, design, tasks | \`/opsx:propose\` |
| start a change and write its plan one artifact at a time | \`/opsx:new\` |
| write the next artifact of a change | \`/opsx:continue\` |
| write every remaining artifact of a change at once | \`/opsx:ff\` |
| revise the plan of an existing change | \`/opsx:update\` |
| implement the tasks of a change | \`/opsx:apply\` |
| check the code against a change before archiving it | \`/opsx:verify\` |
| update the main specs from a change and keep the change open | \`/opsx:sync\` |
| finish a change and archive it | \`/opsx:archive\` |
| archive several finished changes at once | \`/opsx:bulk-archive\` |
| take a guided first run through tspec | \`/opsx:onboard\` |

- If the request could mean more than one row, ask which, naming the choices.
- If the skill for the row is not installed, say so, then read \`references/without-skills.md\` and follow the section for that skill. Tell the user they can install it with \`tspec config profile\`, then \`tspec update\`.

**Several steps at once**

If the request asks for more than one row, such as "verify this change, then archive it", do them in order, one skill at a time. Finish each before you start the next. Each skill's own rules still apply: when one tells you to stop and wait for the user, stop there and say what comes next.

**If this project does not use tspec**

If you picked this skill yourself and \`tspec change list --json\` reports \`"root": null\`, set tspec aside and answer the request normally. If the user asked for tspec, offer to set it up with \`tspec init\`.`,
    references: {
      'without-skills.md': WITHOUT_SKILLS,
      'answers.md': ANSWERS,
      'where-things-stand.md': WHERE_THINGS_STAND,
    },
    license: 'MIT',
    compatibility: 'Requires tspec CLI.',
    metadata: { author: 'tspec', version: '1.0' },
  };
}
