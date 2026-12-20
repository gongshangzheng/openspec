# torcho-spec artifacts

## Planning gate

Large work — a new or removed command, changed behavior or compatibility, work that spans repositories, or anything whose design is still open — must be planned as a change before implementation. Write `proposal.org` with Why, What Changes, Non-Goals, Capabilities, Impact, and Open Questions, then wait for explicit user confirmation before writing `design.org`, the spec deltas, or `tasks.org`. Unresolved decisions live in Open Questions, not in conversation. The full definition of "large" is in the global `~/.agents/AGENTS.md` planning gate.

- Preserve schema-required headings and parser keywords, and keep existing requirement and scenario names verbatim when a delta must match them. Keep code, paths, commands, and identifiers unchanged.
- Before drafting an artifact, read and apply the `context` and `rules` from `tspec instructions <artifact-id> --change <id> --json` for the change's planning home. Use the template for structure, not as a language preference.

## Planning directory

Standalone projects store planning artifacts under `tspec/` at the repository root (tracked by Git). Projects may override the planning root with a relative path inside the repository (for example, `torcho` projects set `.torcho/tspec/`). `tspec` does not automatically modify `.gitignore` (users may add `!.torcho/tspec/` manually if they want to track it), provides no `tspec migrate` command, and never silently falls back to reading a legacy `openspec/` directory.

## Design principles

Before writing any proposal, design, spec, or task for state-machine, entity, or torcho-spec work, read `docs/design-principles-summary.org`.

## Compatibility during active development

Treat changes as breaking by default during active development. Target the current supported contract; do not add legacy query fallbacks, dual-format readers, or compatibility shims unless the user explicitly approves a concrete need. Check the supported interface directly and report mismatches clearly instead of silently trying an older path. Record deliberate breaking changes in the change artifacts. This default does not authorize deleting user data or weakening validation or permissions.

## Org artifacts

Org markup and the built-in schema/template contract are enforced by
`test/specs/org-emphasis.test.ts` and
`test/core/templates/schema-template-contract.test.ts`. When drafting `.org`
artifacts, follow the `syntaxHint` returned by `tspec instructions`; run
`tspec validate --strict` before finishing.
