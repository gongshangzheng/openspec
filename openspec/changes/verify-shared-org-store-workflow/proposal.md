# Proposal: Verify Shared Org Store Workflow (Phase 5)

## Why

While Phases 1–4 implemented native Org workflows, shared store selection (`store:` pointers and `--store`), and the `Pi`, `MCP`, and `Emacs` host adapters, three read surfaces (`references` indexing, `openspec view`, and `CompletionProvider.getSpecIds()`) still assume main specs live in `spec.md`, and the end-to-end cross-project Org topology (one shared Org planning store, two component projects, read-only Org/Markdown references, `workset`, and host-adapter smoke tests) does not yet have a dedicated verification suite.

## What Changes

- Reuse `mainSpecFormat` and `specFilenameFor` in `src/core/references.ts`, `src/core/view.ts`, and `src/core/completions/completion-provider.ts` so referencing an Org store extracts `* Purpose` / `* 目的` summaries from `spec.org`, `openspec view` counts Org main specs and requirements accurately, and tab completion discovers Org spec IDs.
- Add focused unit coverage in `test/core/org-references-view.test.ts` for Org purpose extraction, cross-store references, `view --store`, and completion spec discovery.
- Add comprehensive Phase 5 cross-project acceptance and host-adapter smoke verification in `test/cli-e2e/shared-org-store-cross-project.test.ts` covering:
  - One registered Org planning store (`schema: spec-driven-org`), two read-only reference stores (one Org, one Markdown), a pointer-configured component project (`service-a`), a component project with no local `openspec/` directory (`service-b`), and an independent Markdown project (`legacy-web`).
  - CLI `--store` and pointer target resolution, read-only references, byte-identical sibling/reference preservation, `workset` zero-footprint composition, and Markdown regression.
  - Cross-project host-adapter smoke tests across `Pi`, stdio `MCP`, and `Emacs` targeting the shared Org store from component projects without mutating siblings or references.
