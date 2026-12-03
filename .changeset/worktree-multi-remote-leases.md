---
"@fission-ai/openspec": minor
---

Add multi-remote worktree support, host-independent leases, and environment-aware dispatch hints. Worktree configuration moves to `.git/openspec/worktrees` with v2 change and remote bindings; leases are available through the CLI, MCP, and Pi adapters, and Antigravity receives a managed `PreToolUse` guard hook for bare `git worktree add`.
