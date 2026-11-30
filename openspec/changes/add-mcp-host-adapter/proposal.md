# Proposal: Add Shared Stdio MCP Server and Host Config Sync

## Why

Codex, Antigravity CLI, and external managers such as Magpie all need a standard Model Context Protocol (MCP) surface to inspect OpenSpec changes, edit native Org tasks, record verification evidence, and validate specs/changes without spawning brittle ad-hoc CLI glue. Building on the shared host-adapter contract (`host-adapter-contract`), OpenSpec needs a single project-agnostic stdio MCP server (`openspec mcp`) and automatic project-scoped host config synchronization for Codex and Antigravity CLI.

## What Changes

- **Shared stdio MCP server (`src/integrations/mcp/`, `src/cli/commands/mcp.ts`, `src/cli/index.ts`, `src/core/completions/command-registry.ts`)**: Add `openspec mcp`, speaking newline-delimited JSON-RPC 2.0 over stdio (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`) with zero new npm runtime dependencies and no non-JSON-RPC output on `stdout`.
- **Direct CLI-backed task & validation tools (`src/integrations/mcp/tools.ts`)**: Expose 14 typed tools (`openspec_task_list`, `openspec_task_show`, `openspec_task_next`, `openspec_task_ready`, `openspec_task_create`, `openspec_task_edit`, `openspec_task_remove`, `openspec_task_reorder`, `openspec_task_move`, `openspec_task_split`, `openspec_task_evidence`, `openspec_task_done`, `openspec_task_reopen`, `openspec_validate`). Every tool accepts optional `cwd` and `store`, and task mutations execute directly via `executeOrgTaskMutation` / `previewOrgTaskMutation` without human confirmation prompts while preserving optional `preview: true` and `previewHash` concurrency checks.
- **Project-scoped host config sync (`src/integrations/mcp/host-adapter.ts`, `src/core/host-adapters/registry.ts`)**: Register `mcpHostAdapter` (`id: 'mcp'`, `toolIds: ['codex', 'antigravity']`) in `DEFAULT_HOST_ADAPTERS` to manage delimited `# BEGIN OPENSPEC MANAGED MCP` blocks in `.codex/config.toml` and marker-guarded `.agents/plugins/openspec/` files during `openspec init` and `openspec update` (including `--dry-run`), with per-host cleanup and zero global config writes.
- **Automated tests (`test/integrations/mcp/`)**: Add spawned stdio JSON-RPC E2E tests and host config sync tests covering TOML preservation, user-owned collisions, per-host toggles, pointer repos, `--dry-run`, and global isolation.

## Capabilities

### New Capabilities

- `mcp-host-adapter`: Shared stdio MCP server (`openspec mcp`), CLI-backed task and validation tools, and project-scoped Codex / Antigravity host config synchronization.

### Modified Capabilities

- `host-adapter-contract`: Register `mcpHostAdapter` in `DEFAULT_HOST_ADAPTERS` for concrete Codex and Antigravity project-scoped MCP synchronization.

## Non-Goals and Impact

- No Git worktree tools, remote repository operations, subagent orchestration, hooks, or dynamic rule injection are included.
- User-level global configuration (`~/.codex/config.toml`, `~/.gemini/config/mcp_config.json`, XDG config directories) is never modified.
- Existing Markdown (`spec-driven`) and Org (`spec-driven-org`) CLI commands and installed skills remain intact when `adapters.mcp` or individual hosts are disabled.
