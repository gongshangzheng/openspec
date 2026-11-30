# Design: Shared Host Adapter Contract and Project-Level Switches (Slice 4a)

## Context

Phase 4 introduces project-scoped host and editor integrations across three independent tracks: Pi extensions (`src/integrations/pi`), a single standard stdio OpenSpec MCP server (`src/integrations/mcp` / `openspec mcp` serving Codex, Antigravity CLI, and Magpie), and Emacs (`editors/emacs/`). Per `openspec/work/openspec-org/roadmap.md`, every adapter must delegate state, locking, preview generation, and validation solely to the OpenSpec CLI, enforce a unified preview-and-real-user-approval contract (`previewHash` never equals approval), never inject hooks or dynamic rules, never touch unrelated project config or user-level global config, and respect project-level enablement switches persisted in the resolved planning home's `openspec/config.yaml`.

Slice 4a establishes this shared contract and wiring first so all three concrete adapter tracks can subsequently execute in parallel against a single tested boundary.

## Goals and Non-Goals

### Goals

- Define a typed YAML configuration schema under `openspec/config.yaml`'s `adapters` key with resilient parsing in `readProjectConfig`, conservative defaults (enabled when omitted), host-level MCP overrides (`adapters.mcp.hosts.<host>`), and `openspec doctor` inert-pointer diagnostics.
- Define a reusable two-phase preview/approval and CLI-execution protocol in `src/core/host-adapters/protocol.ts` that keeps preview snapshot binding distinct from explicit user approval and surfaces `approval_required`, `preview_hash_mismatch`, lock errors, and validation diagnostics without silent fallbacks.
- Wire a registry-backed synchronization seam (`syncHostAdapters`) into both `InitCommand` (`openspec init`) and `UpdateCommand` (`openspec update` and `openspec update --dry-run`) using `UpdateFileOps` and planning-home root resolution (`resolveOpenSpecRoot` / fallback to `projectPath` for local projects) so managed adapter entries are created, refreshed, removed on opt-out, or recorded in dry-run plans identically across tools.

### Non-Goals

- Implementing concrete Pi, stdio MCP, or Emacs adapters or adding new top-level directories (`src/integrations/`, `editors/`). Those belong to separate changes after Slice 4a is merged.
- Modifying `SKILL.md` / OPSX templates, Git worktree tools, remote execution, or user-level global configuration files.

## Decisions

### 1. Module Placement Inside Existing `src/core/`

All Slice 4a runtime code lives inside a cohesive `src/core/host-adapters/` directory (`config.ts`, `protocol.ts`, `registry.ts`, `index.ts`) alongside existing `src/core/github-copilot/`, `src/core/shared/`, and `src/core/store/` submodules. No new top-level directory is added under `src/` or repository root in Slice 4a.

### 2. Project-Level Switch Schema in `openspec/config.yaml`

`ProjectConfigSchema` and `readProjectConfig` in `src/core/project-config.ts` parse an optional `adapters` object:

```yaml
adapters:
  pi:
    enabled: true
  mcp:
    enabled: true
    hosts:
      codex: true
      antigravity: true
      magpie: false
  emacs:
    enabled: true
```

Parsing rules follow OpenSpec's resilient field-by-field contract (`config-loading`):

- Unknown top-level adapter keys or invalid types emit `console.warn(...)` diagnostics and drop only the malformed entry without discarding `schema`, `context`, `rules`, `operations`, or sibling adapter entries.
- `resolveHostAdapterSwitch(projectConfig, adapterId, hostId?)` returns `{ enabled: boolean, source: 'explicit' | 'host-explicit' | 'default' }` defaulting to `true` when omitted, honoring `adapters.<id>.enabled: false` as a master off switch for all hosts under `mcp`, and honoring `adapters.mcp.hosts.<host>: false` when `adapters.mcp.enabled` is omitted or `true`.
- Notice that existing `ProjectConfigSchema` stays non-strict for `parse` diagnostics while `readProjectConfig` validates `adapters` independently alongside `operations` and `githubCopilot`.
- In `src/commands/doctor.ts`, when `root.source === 'declared'` and the pointer repository's own config-only `openspec/config.yaml` declares `adapters`, `doctor` appends `'adapters'` to `input.inertPointerDeclarations.fields` so users are told to move the switches into the store's `openspec/config.yaml`.

### 3. Unified Preview, Real Approval, and CLI Execution Contract

`src/core/host-adapters/protocol.ts` defines the contract shared by Pi, MCP, and Emacs callers when driving state-changing CLI operations (starting with `openspec task`):

- **Approval state (`HostAdapterApproval`)**: Explicitly discriminates `{ decision: 'approved'; previewHash: string }`, `{ decision: 'cancelled'; previewHash?: string; reason?: string }`, and `{ decision: 'rejected'; previewHash?: string; reason?: string }`.
- **Two-phase structural execution**:
  1. Preview phase runs CLI `--preview --json` (or an injected executor backed by `runCLI` / child-process CLI execution) without touching disk and returns `{ preview: true, applied: false, operation, snapshotHash, previewHash, summary, diff, details }`.
  2. Apply phase checks explicit user approval *before* invoking mutation execution: missing approval throws `HostAdapterProtocolError('approval_required', ...)`; `cancelled` or `rejected` returns `{ applied: false, cancelled: true, decision, reason }` without invoking any write; `approved` supplies `--confirm --preview-hash <previewHash> --json`.
- **Single-call interactive orchestration (`executeOrgTaskMutationInteractive`)**: Interactive hosts (Pi and Emacs) can complete a structural mutation in one tool invocation without sacrificing snapshot safety by calling `executeOrgTaskMutationInteractive`: it runs the preview phase first, passes the rendered diff and `previewHash` to the caller's real confirmation prompt handler, rejects or cancels without touching disk unless `approved`, validates that the approved `previewHash` matches the active preview, invokes an optional `verifyBeforeApply` guard (allowing the host to verify the active session, worktree, or planning target has not shifted after user confirmation), and delegates to `applyOrgTaskMutationWithApproval`. Every subsequent structural mutation requires a fresh preview and fresh user confirmation; session-scoped approval reuse is never applied to structural edits.
- **Non-structural commands and read queries**: Pass through cleanly while failing loudly with structured CLI error codes (`preview_hash_mismatch`, lock timeout, validation failures, or non-zero exit codes) rather than falling back or swallowing errors.

### 4. Registry & Lifecycle Sync Seam in `init` and `update`

`src/core/host-adapters/registry.ts` mirrors the pattern established by `src/core/github-copilot/cloud-agent.ts` and `UpdateFileOps` in `src/core/update.ts`:

- A `HostAdapterDefinition` specifies `{ id, toolIds, sync(context), remove(context) }` where `sync` and `remove` operate purely on the target code repository via the caller's `UpdateFileOps` (making both `openspec update` and `openspec update --dry-run` automatic without separate dry-run code paths).
- Both `InitCommand` and `UpdateCommand` resolve the planning home config path via `resolveOpenSpecRoot` (falling back cleanly to local `projectPath` when `init` runs in a directory before `config.yaml` or tests without store setup, and reading the resolved store root when `init` or `update` runs inside a `store:` pointer repo!).
- **Portable, self-contained entries**: Concrete adapters registered through this seam must generate portable, self-contained project entries that invoke OpenSpec via standard CLI commands (or project-managed files under the repository's tool directory) rather than hardcoding transient local development checkout paths. Crucially: pointer repositories' own config-only `openspec/config.yaml` files are never written by adapter sync, disabled or deselected adapters remove only OpenSpec-managed entry files (preserving customized user files), and zero writes ever target user-level global config (`~/.config`, `~/.agents`, `~/.claude`, etc.).
- Because no concrete host adapters are registered by default in Slice 4a yet, `init` and `update` pass an explicit registry (defaulting to the built-in registry, which can receive test-scoped adapter definitions cleanly via parameter injection without monkeypatching module globals).

## File Map

- **New**:
  - `src/core/host-adapters/config.ts`: `HostAdapterId`, `HostAdaptersConfig`, resilient `parseHostAdaptersConfig`, and `resolveHostAdapterSwitch`.
  - `src/core/host-adapters/protocol.ts`: `HostAdapterApproval`, `HostAdapterProtocolError`, `CliExecutor`, `previewOrgTaskMutation`, `applyOrgTaskMutationWithApproval`, and `executeCliJsonCommand`.
  - `src/core/host-adapters/registry.ts`: `HostAdapterDefinition`, `HostAdapterSyncContext`, `syncHostAdapters`, and default empty built-in registry (ready for Phase 4 adapter tracks).
  - `src/core/host-adapters/index.ts`: Barrel exports for shared host-adapter contract.
  - `test/core/host-adapters/config.test.ts`: Tests for `readProjectConfig` `adapters` parsing, invalid-value resilience, switch resolution defaults, and `doctor` inert-pointer warnings.
  - `test/core/host-adapters/protocol.test.ts`: End-to-end tests against built CLI covering preview without writes, missing approval (`approval_required`), `cancelled`/`rejected`, stale preview (`preview_hash_mismatch`), lock/validation error propagation, and successful approved structural apply.
  - `test/core/host-adapters/init-update-sync.test.ts`: Integration tests verifying `InitCommand` and `UpdateCommand` (including `--dry-run`) resolve planning-home `openspec/config.yaml` (both local and `store:` pointer repos), invoke registered adapters when enabled, remove managed entries when disabled/deselected, preserve user files & unrelated config & skills, and never mutate global user config.
- **Modified**:
  - `src/core/project-config.ts`: Add `adapters` to `ProjectConfigSchema` and `readProjectConfig` via `parseHostAdaptersConfig`.
  - `src/commands/doctor.ts`: Report `adapters` in `inertPointerDeclarations` when declared inside a config-only pointer repo.
  - `src/core/init.ts`: Invoke `syncHostAdapters` using resolved planning-home config (supporting both local roots and `store:` pointer repos).
  - `src/core/update.ts`: Invoke `syncHostAdapters` in `UpdateCommand` (including `plan()` / `--dry-run`) using `UpdateFileOps` and resolved planning-home config.

## Execution Ordering and Parallelism Rationale

Tasks `1.1` through `1.4` inside Slice 4a execute strictly sequentially because `protocol.ts` and `registry.ts` share types with `config.ts`, `init.ts`/`update.ts` consume the completed `config` and `registry` exports, and final cross-platform regression validates the combined build, completions, and tests. There is no file-disjoint parallel split inside Slice 4a; instead, completing and merging Slice 4a establishes the shared boundary that unlocks parallel execution of the Pi, stdio MCP, and Emacs changes afterwards.

## Open Questions and Risks

- **Antigravity CLI project-level MCP configuration path**: Exact discovery paths for Antigravity CLI project MCP configs remain deferred to the follow-up stdio MCP change (after checking official Antigravity CLI MCP documentation and testing locally). Slice 4a's `adapters.mcp.hosts.<host>` map accommodates `antigravity`, `codex`, `magpie`, or additional host names without requiring schema changes.
- **Dry-run parity in `UpdateCommand`**: Existing `UpdateCommand.plan()` records every `UpdateFileOps` operation (create/update/remove/mkdir). Routing adapter sync through `UpdateFileOps` avoids creating a second dry-run code path and guarantees dry-run parity.
