# Design: Shared Stdio MCP Server and Host Config Sync

## Context

Phase 4 Slice 4a established the shared host-adapter execution protocol (`executeCliJsonCommand`, `executeOrgTaskMutation`, `previewOrgTaskMutation`), resilient `adapters` configuration (`adapters.mcp.enabled`, `adapters.mcp.hosts.<host>`), and `syncHostAdapters` lifecycle integration in `init` and `update`. Slice 4c delivers one shared stdio MCP server (`openspec mcp`) for Codex, Antigravity CLI, and external clients like Magpie, plus `mcpHostAdapter` to register project-scoped MCP configuration for Codex and Antigravity CLI.

## Decisions

### 1. Zero-dependency newline-delimited JSON-RPC 2.0 stdio transport (`src/integrations/mcp/protocol.ts`)

- Parse UTF-8 newline-delimited JSON-RPC 2.0 messages from `stdin` (handling `\r\n` and `\n`) and write serialized single-line JSON-RPC responses to `stdout`. All diagnostics, if any, go strictly to `stderr`.
- Implement MCP handshake and tool lifecycle: `initialize` (negotiating supported protocol versions `2025-06-18`, `2025-03-26`, `2024-11-05` and advertising `tools` capability), `notifications/initialized`, `ping`, `tools/list`, and `tools/call`.
- Track in-flight requests so `stdin` EOF waits for active tool invocations to finish writing before exiting.

### 2. CLI-owned tool execution without human confirmation (`src/integrations/mcp/tools.ts`)

- Validate tool inputs with `zod` (already a runtime dependency) and expose clean JSON Schemas on `tools/list`.
- All 14 tools accept optional `cwd` (resolved relative to the server's `process.cwd()` via `path.resolve()`) and `store` (`--store <id>`).
- Read/validation tools (`openspec_task_list`, `openspec_task_show`, `openspec_task_next`, `openspec_task_ready`, `openspec_validate`) invoke `executeCliJsonCommand`. For `openspec_task_ready` and `openspec_validate`, an `exitCode === 1` response whose `stdout` is valid domain report JSON without a `status` error array (e.g. `ready: false` or validation `items`/`itemFindings` failures) passes through as structured tool output, while CLI/store/config errors (`status` array) propagate as structured `HostAdapterProtocolError` errors (`isError: true`).
- Task mutation tools (`openspec_task_create`, `openspec_task_edit`, `openspec_task_remove`, `openspec_task_reorder`, `openspec_task_move`, `openspec_task_split`, `openspec_task_evidence`, `openspec_task_done`, `openspec_task_reopen`) accept optional `preview?: boolean` and `previewHash?: string`. When `preview: true`, they call `previewOrgTaskMutation`; otherwise they call `executeOrgTaskMutation` directly with no human confirmation prompt while still enforcing `previewHash` concurrency checks.

### 3. Project-scoped Codex and Antigravity config sync (`src/integrations/mcp/host-adapter.ts`)

- Register `mcpHostAdapter` (`id: 'mcp'`, `toolIds: ['codex', 'antigravity']`, `mcpHostByToolId: { codex: 'codex', antigravity: 'antigravity' }`) in `DEFAULT_HOST_ADAPTERS`.
- **Per-host sync & cleanup inside `sync()`**: `syncHostAdapters` passes only enabled `matchedTools` to `sync()`. Therefore `mcpHostAdapter.sync()` evaluates each supported host (`codex`, `antigravity`): syncing it when present in `context.matchedTools` and removing its managed entry when absent.
- **Codex (`.codex/config.toml`)**: Use `path.join()` to target `.codex/config.toml`. Manage only the delimited block `# BEGIN OPENSPEC MANAGED MCP` ... `# END OPENSPEC MANAGED MCP` defining `[mcp_servers.openspec]` with `command = "openspec"` and `args = ["mcp"]`. Use a lightweight TOML scanner (avoiding `smol-toml` at runtime since it is a `devDependency`) to detect user-defined `[mcp_servers.openspec]` outside the managed block and avoid overwriting or deleting user-owned config. On `remove`, strip only the managed block and delete `.codex/config.toml` only if empty afterward.
- **Antigravity CLI (`.agents/plugins/openspec/`)**: Use `path.join()` to target `.agents/plugins/openspec/{plugin.json, mcp_config.json, .openspec-managed}`. Never overwrite or delete an existing `.agents/plugins/openspec/` directory lacking `.openspec-managed`. On `remove`, delete only the three OpenSpec-managed files and remove empty plugin directories via `context.ops.removeEmptyDirectory`.
- **Dry-run & cross-platform parity**: All reads use `context.view` and all mutations use `context.ops`, ensuring `openspec update --dry-run` matches disk effects identically across macOS, Linux, and Windows.
