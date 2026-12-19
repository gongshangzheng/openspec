# OpenSpec artifacts

## Planning gate

Large work — a new or removed command, changed behavior or compatibility, work that spans repositories, or anything whose design is still open — must be planned as a change before implementation. Write `proposal.org` with Why, What Changes, Non-Goals, Capabilities, Impact, and Open Questions, then wait for explicit user confirmation before writing `design.org`, the spec deltas, or `tasks.org`. Unresolved decisions live in Open Questions, not in conversation. The full definition of "large" is in the global `~/.agents/AGENTS.md` planning gate.

- Preserve schema-required headings and parser keywords, and keep existing requirement and scenario names verbatim when a delta must match them. Keep code, paths, commands, and identifiers unchanged.
- Before drafting an artifact, read and apply the `context` and `rules` from `openspec instructions <artifact-id> --change <id> --json` for the change's planning home. Use the template for structure, not as a language preference.

## Design principles

Before writing any proposal, design, spec, or task for state-machine, entity, or OpenSpec work, read `docs/design-principles-summary.org`.

## Compatibility during active development

Treat changes as breaking by default during active development. Target the current supported contract; do not add legacy query fallbacks, dual-format readers, or compatibility shims unless the user explicitly approves a concrete need. Check the supported interface directly and report mismatches clearly instead of silently trying an older path. Record deliberate breaking changes in the change artifacts. This default does not authorize deleting user data or weakening validation or permissions.

## Org markup

These rules cover every `.org` file under `openspec/` and are enforced by `test/specs/org-emphasis.test.ts`.

- Wrap inline code in one marker per span and close it with the same character: `~...~` or `=...=`. Never open with `~` and close with `=`, or the reverse; the mismatch renders as literal text and is invisible in review.
- Use `=` in `openspec/specs/`, where main specs are written that way, and `~` in `proposal.org`, `design.org`, and `tasks.org`. Mixing the two kinds of span in one paragraph is allowed only when each span is internally matched.
- Do not put comparison expressions inside an inline-code span. Org closes `=...=` at the first `=`, so write the comparison as prose (`~target.path~ 与 ~ctx.cwd~ 相同`) instead of `=target.path === ctx.cwd=`.
- Write home directories as `~$HOME/.pi/agent~`, never as an absolute `/Users/<name>/...` path or a bare `~/...` inside a span.
