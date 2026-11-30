# host-adapter-contract Specification

## Purpose

Define the shared host-adapter execution, preview/approval, and project-scoped managed-entry lifecycle contracts used by automated adapters and interactive editor integrations.

## Requirements

### Requirement: Separate direct adapter execution from interactive editor approval

Automated host adapters (Pi extension and stdio MCP server) SHALL execute task mutations directly via `executeOrgTaskMutation` without human confirmation prompts while preserving optional preview and stale `previewHash` rejection, whereas interactive editor hosts (Emacs) SHALL require both a matching `previewHash` and an explicit `approved` user decision before applying structural mutations.

#### Scenario: Preview returns hashes without mutating disk

- **WHEN** a host adapter requests preview for a structural mutation
- **THEN** the protocol returns the diff summary, `snapshotHash`, and `previewHash` with `applied: false`
- **AND** no files on disk are modified

#### Scenario: Direct adapter execution applies without confirmation and blocks stale previewHash

- **WHEN** an automated host adapter invokes `executeOrgTaskMutation` directly
- **THEN** structural mutations execute cleanly without human confirmation prompts
- **AND** passing a stale `previewHash` still rejects the write with code `preview_hash_mismatch` without touching disk

#### Scenario: Apply without explicit approval is rejected

- **WHEN** an apply request provides a valid `previewHash` without an explicit `approved` decision
- **THEN** the protocol rejects execution with code `approval_required`
- **AND** no files on disk are modified

#### Scenario: Apply with cancelled or rejected decision aborts cleanly

- **WHEN** an apply request supplies a user decision of `cancelled` or `rejected`
- **THEN** the protocol aborts without writing to disk and returns an unapplied cancellation result

#### Scenario: Interactive single-call review enforces fresh preview, confirmation, and pre-apply verification

- **WHEN** an interactive host invokes `executeOrgTaskMutationInteractive` for a structural mutation
- **THEN** the helper previews first, requests real user confirmation, verifies the confirmed `previewHash` and any pre-apply guard before writing, and requires a fresh confirmation on every subsequent structural mutation

#### Scenario: Interactive pre-apply verification failure aborts cleanly

- **WHEN** `verifyBeforeApply` rejects after user confirmation
- **THEN** the protocol aborts without calling CLI apply and leaves disk untouched

### Requirement: Reject stale previews and propagate structured CLI diagnostics

Applying a preview after the target file or mutation inputs have changed SHALL fail with `preview_hash_mismatch` without mutating disk, and CLI lock or validation diagnostics SHALL propagate with their original error codes.

#### Scenario: Stale preview is blocked

- **WHEN** the target file or mutation parameters change between preview and apply
- **THEN** the protocol rejects the apply with code `preview_hash_mismatch`
- **AND** preserves the existing file content untouched

#### Scenario: CLI lock or validation error propagates without fallback

- **WHEN** the underlying CLI execution fails due to a file lock timeout, validation failure, or unexpected error
- **THEN** the protocol surfaces the original error code and diagnostic message without silent recovery or default values

### Requirement: Synchronize managed host entries without affecting CLI or skills

Registered host adapters SHALL default to enabled when selected, remove only OpenSpec-managed entry files when disabled or deselected, preserve user-owned and unrelated files, never modify user-level global configuration, and leave CLI commands and skills operational.

#### Scenario: Enabled selected adapter syncs its managed entry

- **WHEN** a selected tool has a registered host adapter and is enabled in project config
- **THEN** `syncHostAdapters` writes or refreshes only its OpenSpec-managed entry paths under the project root

#### Scenario: Disabled adapter removes managed entry while preserving user files and skills

- **WHEN** project config disables an adapter whose OpenSpec-managed entry already exists
- **THEN** `syncHostAdapters` removes only the OpenSpec-managed entry files
- **AND** leaves customized user-owned files, unrelated project files, CLI commands, and installed skills intact

#### Scenario: Adapter sync does not touch user-level global config

- **WHEN** `syncHostAdapters` runs during project setup or update
- **THEN** no files under user home or global XDG config directories are created or modified

#### Scenario: Managed host entries stay portable and project-scoped

- **WHEN** an enabled adapter generates a managed project entry
- **THEN** the entry invokes OpenSpec through a portable CLI command or project-managed path without embedding external development checkout paths or mutating user-level global config
