# Design: Shared Org Store Support & Cross-Project Verification

## Architecture Decisions

### 1. Format-Aware Main Spec Discovery for References, View, and Completion
- `src/core/references.ts`:
  - `collectSpecEntries(referencedRoot)` checks `mainSpecFormat(referencedRoot)` and discovers `specFilenameFor(format)` (`spec.org` or `spec.md`) rather than hardcoding `spec.md`.
  - Adds `extractFirstOrgPurposeLine(orgContent)` which skips `#+BEGIN_*` / `#+END_*` blocks and `:PROPERTIES:` / `:END:` drawers, locates `* Purpose` or `* 目的` headings (ignoring trailing Org tags), skips `#+` keyword lines, and returns the first non-empty body line passed through `sanitizeInline()`.
- `src/core/view.ts`:
  - `getSpecsData(openspecDir)` resolves `mainSpecFormat(path.dirname(openspecDir))`, discovers `specFilenameFor(format)`, and parses Org specs with `readOrgMainSpec` while keeping `MarkdownParser` for Markdown roots.
- `src/core/completions/completion-provider.ts`:
  - `getSpecIds()` uses a lightweight zero-dependency check of `openspec/config.yaml` and project `openspec/schemas/<schema>/schema.yaml` to detect `spec.org` vs `spec.md` without importing `yaml`/`zod`/`change-utils.ts`, preserving CLI `__complete` startup-module isolation.

### 2. Cross-Project Fixture & Byte-Level Write Boundaries
- `test/cli-e2e/shared-org-store-cross-project.test.ts` creates isolated temp roots with isolated `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `HOME`, and `USERPROFILE` so store/workset state never reads or writes global user directories.
- `snapshotDirectory` captures byte-level snapshots of sibling component repos (`service-a`, `service-b`), read-only reference stores (`org-standards`, `md-standards`), and the standalone Markdown repo (`legacy-web`) before and after every lifecycle stage (CLI workflow, `workset`, and `Pi`/`MCP`/`Emacs` smoke calls) to prove zero unintended writes.
- In `Emacs` smoke verification, CI runners with `emacs` installed execute the real Elisp `openspec-org.el` preview-then-confirm batch flow against `service-b` + `--store org-planning`, while all platforms also verify `executeOrgTaskMutationInteractive` across the `--store` boundary.
