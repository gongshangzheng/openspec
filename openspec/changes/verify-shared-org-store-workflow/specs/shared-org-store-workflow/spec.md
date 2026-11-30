# shared-org-store-workflow Specification

## Purpose

Define format-aware `spec.org` reference indexing, `openspec view` spec counting, completion discovery, and cross-project shared Org store read/write boundary verification across CLI and host adapters.

## ADDED Requirements

### Requirement: Index Org main specs in referenced stores without reading content inline

Referenced-store assembly SHALL resolve `mainSpecFormat` for each declared reference store, discover `spec.org` for Org stores, and extract the first body line under `* Purpose` or `* 目的` while skipping drawers, blocks, and keyword lines without modifying referenced stores.

#### Scenario: Reference store with native Org specs populates index summary

- **WHEN** a planning root declares a registered Org store in `references` whose `spec.org` has a `* Purpose` or `* 目的` section
- **THEN** `openspec instructions` and `openspec context` include the store specs with extracted one-line summaries and `openspec show <spec-id> --type spec --store <id>` fetch recipes
- **AND** the referenced store files remain untouched on disk

### Requirement: Support native Org main specs in openspec view and completion discovery

Both `openspec view` and `CompletionProvider.getSpecIds()` SHALL respect `mainSpecFormat` for the resolved root so Org main `spec.org` capabilities and requirement counts are displayed and completed without breaking Markdown roots.

#### Scenario: Dashboard and completion discover Org main specs

- **WHEN** `openspec view --store <org-store>` runs against an Org store or `CompletionProvider.getSpecIds()` inspects an Org root
- **THEN** `openspec view` parses each `spec.org` requirement count accurately
- **AND** `CompletionProvider.getSpecIds()` returns all `spec.org` capability IDs

### Requirement: Enforce shared Org store read and write boundaries across component projects

From both a `store:` pointer repo and a no-`openspec/` component repo using `--store`, Org CLI and `workset` commands SHALL write changes, tasks, and main specs exclusively inside the resolved Org planning store while keeping sibling repos, read-only reference stores, and standalone Markdown projects byte-unchanged.

#### Scenario: Multi-repo Org workflow and Markdown regression maintain strict isolation

- **WHEN** a full Org change lifecycle runs from a no-`openspec/` component with `--store` and a pointer component without `--store` alongside `workset` composition and a standalone Markdown change
- **THEN** Org artifacts and `spec.org` updates land only inside the registered Org planning store with zero `tasks.md` projections
- **AND** sibling repos, read-only Org and Markdown reference stores, and the Markdown project stay byte-identical on disk

### Requirement: Smoke-verify Pi, MCP, and Emacs adapters against a shared Org store

Delivered host adapters (`Pi`, stdio `MCP`, and `Emacs`) SHALL execute Org task operations against a shared Org store from component projects without writing to sibling projects or reference stores.

#### Scenario: Host adapters target shared Org store from component repositories

- **WHEN** `Pi` extension tools, spawned `openspec mcp` JSON-RPC calls, and `Emacs` (`openspec-org.el` / interactive protocol) mutate or query tasks with `cwd` in a component repository and target the shared Org store
- **THEN** direct `Pi` and `MCP` task mutations and preview-confirmed `Emacs` mutations persist exclusively in the Org store's `tasks.org`
- **AND** all sibling repos and reference stores remain untouched byte-for-byte
