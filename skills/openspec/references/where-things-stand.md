# Where things stand

**Living change:** Change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, and tasks as needed (including inserting or splitting tasks), following Org syntax and existing CLI steps.

Use this when the user asks where things stand or what to do next. Look before you answer:

- `openspec list --json` lists the changes in progress.
- `openspec status --change "<name>" --json` shows which parts of a change's plan exist and what comes next. `openspec status --all --json` does this for every change.
- `openspec show "<name>"` prints a change or a spec.
- Dependencies and waves (波次) for one change: `openspec task graph --change "<name>"` prints the text summary (nodes, dependency edges, ready/blocked state, diagnostics). Add `--format html` for a single-file wave view, or `--serve` for the live read-only wave page. Use it when the user asks which task blocks which, what can start now, or how the work groups into waves.
- If the user names a store, add `--store <id>` to each of these. `openspec store list --json` lists the stores.

Say where things stand in a sentence or two, name the next step and the skill that does it, and offer to do it. Do not start it until they say so.
