# Tasks: Verify Shared Org Store Workflow (Phase 5)

- [x] 1. Update `src/core/references.ts`, `src/core/view.ts`, and `src/core/completions/completion-provider.ts` to support `mainSpecFormat`-aware `spec.org` discovery and Org `* Purpose` / `* 目的` summary extraction
- [x] 2. Add unit tests in `test/core/org-references-view.test.ts` covering Org purpose extraction, cross-store references, `openspec view --store`, and `CompletionProvider.getSpecIds()`
- [x] 3. Add Phase 5 cross-project acceptance and host-adapter smoke tests in `test/cli-e2e/shared-org-store-cross-project.test.ts` covering shared Org store, two component projects, read-only Org/Markdown references, `workset`, Markdown regression, and `Pi`/`MCP`/`Emacs` smoke verification
- [x] 4. Run build, ESLint, targeted Vitest suites, 4-shell completion generation, strict validation, and cross-platform GitHub Actions CI
