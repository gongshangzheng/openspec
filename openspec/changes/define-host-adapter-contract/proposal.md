# Proposal: Define Shared Host Adapter Contract and Project Switches

## Why

Phase 4 adds project-scoped host and editor integrations across three independent lines: Pi extensions, a unified stdio MCP server for Codex, Antigravity CLI, and Magpie, and an Emacs adapter. Before those adapters can be built safely in parallel, OpenSpec must define one shared preview and confirmation contract alongside one project-level enablement switch schema stored in the resolved planning home's `openspec/config.yaml` and read uniformly by `openspec init` and `openspec update`. Without this shared contract, each adapter would risk inventing incompatible approval semantics, mutating disk on a stale preview, or drifting from CLI-owned validation and locking.

## What Changes

- **Shared preview, approval, and CLI execution protocol (`src/core/host-adapters/protocol.ts`, `src/core/host-adapters/index.ts`)**: Define typed two-phase preview/apply helpers (for two-step MCP, Codex, and Antigravity CLI callers) plus a single-call interactive orchestrator (`executeOrgTaskMutationInteractive`) for interactive hosts (Pi and Emacs) that previews first, requests real user confirmation, runs an optional post-confirmation target/session check (`verifyBeforeApply`), and applies under the same CLI `previewHash` and snapshot boundary without ever caching or reusing approvals across structural mutations. Keep the CLI as sole owner of file state, locking, snapshot hashing, and validation, reject stale previews (`preview_hash_mismatch`), reject missing explicit approval (`approval_required`), abort cleanly on cancellation/rejection, and propagate structured CLI diagnostics untouched.
- **Resilient project-level adapter switches (`src/core/project-config.ts`, `src/core/host-adapters/config.ts`, `src/commands/doctor.ts`)**: Parse an optional `adapters` section in the resolved planning home's `openspec/config.yaml` (`adapters.pi.enabled`, `adapters.mcp.enabled`, `adapters.mcp.hosts.<host>`, and `adapters.emacs.enabled`). Omitted switches default to enabled (`true`) for selected tools, invalid fields emit warnings without discarding other valid config, and `openspec doctor` warns with `pointer_declarations_inert` when a pointer repository declares `adapters` locally instead of in its resolved store.
- **Shared host-adapter lifecycle registry and sync seam (`src/core/host-adapters/registry.ts`, `src/core/init.ts`, `src/core/update.ts`)**: Provide a registration and sync seam (`syncHostAdapters`) invoked during `openspec init` and `openspec update` (including `openspec update --dry-run`) that reads switches from the resolved planning home's `openspec/config.yaml`, installs or refreshes self-contained, portable managed entry files for enabled registered adapters (invoking `openspec` via portable CLI commands or project-managed paths rather than hardcoding transient development checkout paths), removes only OpenSpec-managed entry files when disabled or deselected, leaves user-owned files, unrelated config, and user-level global configuration untouched, and keeps CLI commands and skills working when disabled.
- **Automated tests**: Add unit and integration suites covering resilient config parsing, pointer-repo planning-home resolution, approval/cancellation/rejection/stale-preview/lock propagation, and `init`/`update`/`update --dry-run` adapter synchronization and cleanup.

## Capabilities

### New Capabilities

- `host-adapter-contract`: Shared preview/approval execution protocol and project-scoped managed-entry lifecycle registry for host and editor integrations.

### Modified Capabilities

- `config-loading`: Resilient parsing of optional `adapters` enablement switches in `openspec/config.yaml` and `pointer_declarations_inert` reporting in `openspec doctor`.
- `cli-init`: Resolve `adapters` switches from the planning home's `openspec/config.yaml` (including pointer repositories) and sync/clean up registered host adapters during `openspec init`.
- `cli-update`: Resolve `adapters` switches from the planning home's `openspec/config.yaml`, refresh or remove managed host adapter entries during `openspec update`, and record planned changes in `--dry-run`.

## Non-Goals and Impact

- No concrete Pi (`src/integrations/pi`), stdio MCP (`src/integrations/mcp` / `openspec mcp`), or Emacs (`editors/emacs/`) implementations ship in this change; those follow in parallel once Slice 4a stabilizes the shared contract.
- No Git worktree workflows, hooks, dynamic rule injection, remote operations, subagent orchestration, or user-level global config mutations are introduced.
- Existing Markdown (`spec-driven`) and Org (`spec-driven-org` and forked `.org`) CLI workflows and `SKILL.md` / OPSX templates remain unchanged.
