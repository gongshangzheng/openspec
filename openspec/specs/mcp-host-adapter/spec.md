# mcp-host-adapter Specification

## Purpose

Define the shared stdio MCP server (`openspec mcp`), its CLI-backed task and validation tools, and project-scoped MCP configuration synchronization for Codex and Antigravity CLI.

## Requirements

### Requirement: Serve MCP tools over newline-delimited JSON-RPC 2.0 stdio

The `openspec mcp` command SHALL implement a newline-delimited JSON-RPC 2.0 stdio MCP server handling `initialize`, `notifications/initialized`, `ping`, `tools/list`, and `tools/call` using only `stdout` for JSON-RPC messages and `stderr` for diagnostics.

#### Scenario: Complete MCP handshake and tool discovery over stdio

- **WHEN** an MCP client launches `openspec mcp` and sends `initialize`, `notifications/initialized`, `ping`, and `tools/list`
- **THEN** the server responds with valid single-line JSON-RPC 2.0 payloads on `stdout` advertising `tools` capability and listing all 22 OpenSpec task, validation, worktree, and workspace tools
- **AND** no non-JSON-RPC log lines are emitted to `stdout`

#### Scenario: Unknown methods and malformed JSON return standard JSON-RPC errors

- **WHEN** a client sends malformed JSON or an unknown JSON-RPC method with an `id`
- **THEN** the server responds with JSON-RPC error `-32700` or `-32601` while keeping the stdio loop alive

### Requirement: Execute task, validation, worktree, and workspace tools directly through the OpenSpec CLI

All 22 OpenSpec MCP tools (task read/query, task mutation/evidence/lifecycle, `openspec_validate`, `openspec_worktree_*`, and `openspec_workspace`) SHALL accept optional `cwd` (and `store` for OpenSpec task/validate tools) parameters and execute directly via OpenSpec CLI protocol helpers, preserving `preview`/`previewHash` concurrency checks for Org tasks and explicit confirmation flags (`confirm`/`preview`) for destructive worktree actions.

#### Scenario: Task mutations apply directly without confirmation prompts

- **WHEN** a client invokes `openspec_task_create`, `openspec_task_edit`, `openspec_task_evidence`, or `openspec_task_done` without `preview: true`
- **THEN** the server executes the CLI mutation directly without waiting for human confirmation
- **AND** returns structured JSON output including `applied: true` and updated hashes or results

#### Scenario: Optional preview and stale previewHash checks remain enforced

- **WHEN** a client calls a structural task mutation with `preview: true` and later passes a stale `previewHash` after external edits
- **THEN** `preview: true` returns `previewHash` without modifying disk
- **AND** the stale apply returns a structured error (`isError: true`) with code `preview_hash_mismatch` without touching disk

#### Scenario: Tools resolve cross-platform working directories and registered stores

- **WHEN** a client invokes `openspec_task_list` or `openspec_validate` with `cwd` (including Windows or POSIX paths) or `store`
- **THEN** the server resolves the path with `path.resolve()` and passes `--store <id>` to the CLI, propagating structured CLI errors cleanly

### Requirement: Synchronize project-scoped MCP config for Codex and Antigravity CLI

The registered `mcpHostAdapter` SHALL manage `# BEGIN OPENSPEC MANAGED MCP` blocks in `.codex/config.toml` for `codex` and marker-guarded `.agents/plugins/openspec/` files for `antigravity`, performing per-host sync or cleanup based on `context.matchedTools` while preserving user-owned definitions, unrelated project files, and global configuration across macOS, Linux, and Windows.

#### Scenario: Codex managed block preserves unrelated TOML and user-owned servers

- **WHEN** `codex` is enabled during `openspec init` or `openspec update`
- **THEN** `.codex/config.toml` receives `# BEGIN OPENSPEC MANAGED MCP` ... `# END OPENSPEC MANAGED MCP` with `[mcp_servers.openspec]` (`command = "openspec"`, `args = ["mcp"]`) while unrelated TOML tables and comments remain intact
- **AND** if a user already defined `[mcp_servers.openspec]` outside the managed block, the adapter leaves it untouched

#### Scenario: Antigravity plugin sync respects managed marker and per-host toggles

- **WHEN** `antigravity` is enabled and later disabled via `adapters.mcp.hosts.antigravity: false` while `codex` remains enabled
- **THEN** sync first creates `.agents/plugins/openspec/plugin.json`, `.agents/plugins/openspec/mcp_config.json`, and `.agents/plugins/openspec/.openspec-managed` using `path.join()`
- **AND** disabling `antigravity` removes only the managed plugin files while keeping `.codex/config.toml` active and leaving any user-owned `.agents/plugins/openspec/` lacking `.openspec-managed` untouched

#### Scenario: Removal and dry-run planning respect project boundaries on all platforms

- **WHEN** `adapters.mcp.enabled: false` or `openspec update --dry-run` runs on POSIX or Windows paths
- **THEN** removal strips only the Codex managed block (deleting `.codex/config.toml` only if empty) and removes only marked Antigravity plugin files without touching global config files
- **AND** `--dry-run` reports exact planned paths through `context.view` and `context.ops` without writing to disk
