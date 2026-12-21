# Skills

> The `tspec` skill and its decision workflow.

## tspec

The `tspec` skill is the single workflow entry point installed by `tspec init` and refreshed by `tspec update`. Ask your agent to use it to plan, implement, validate, or archive a change.

For a project installation, the shared skill is at `.agents/skills/tspec/SKILL.md`. Tool-specific skill directories may link to that copy.

## Next step

After each CLI step, follow the single-line `next` field in JSON output or the `Next:` line in text output. The CLI supplies the next instruction for the current change.

## Pending decisions

A pending decision suspends the change. The `next` instruction presents the question and the available option slugs. The agent asks the user to select an option before continuing.

Resolve the decision with the selected slug and a non-empty reason:

```sh
tspec decide <slug> --change "<name>" --reason "<why>"
```

The CLI records the decision, resumes the recorded state, and prints the next instruction. A change suspended while revising resumes in `Revising`.

Inspect a decision with `tspec decide --change "<name>" --json`.
