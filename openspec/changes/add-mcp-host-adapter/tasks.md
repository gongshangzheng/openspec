# Tasks: Add Shared Stdio MCP Server and Host Config Sync

## 1. Implementation

- [x] 1.1 Implement zero-dependency newline-delimited JSON-RPC 2.0 stdio MCP server (`src/integrations/mcp/protocol.ts`) and 14 CLI-backed tools (`src/integrations/mcp/tools.ts`).
- [x] 1.2 Register `openspec mcp` in `src/cli/commands/mcp.ts`, `src/cli/index.ts`, and `src/core/completions/command-registry.ts`.
- [x] 1.3 Implement `mcpHostAdapter` (`src/integrations/mcp/host-adapter.ts`, `src/integrations/mcp/index.ts`) and register it in `DEFAULT_HOST_ADAPTERS` (`src/core/host-adapters/registry.ts`).

## 2. Testing and Verification

- [x] 2.1 Add spawned stdio MCP E2E tests (`test/integrations/mcp/mcp-server.test.ts`) and cross-platform host config sync tests (`test/integrations/mcp/mcp-host-sync.test.ts`).
- [x] 2.2 Run local build, ESLint, Vitest suites (`mcp`, `host-adapters`, `completions`, `init`, `update`, `update-dry-run`), strict `openspec validate add-mcp-host-adapter --strict`, and `git diff --check`.
- [ ] 2.3 Run cross-platform Windows CI verification before merge.
