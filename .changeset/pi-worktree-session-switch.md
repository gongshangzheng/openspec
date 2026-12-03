---
"@fission-ai/openspec": minor
---

The Pi extension installed by `openspec init` now switches the whole session into another worktree instead of printing a `cd` path or starting an Orca handoff. `worktree_switch` asks for confirmation, copies the current conversation branch into a session whose working directory is the target worktree, verifies the prepared file, and replaces the session; the original session file is kept. `/worktree switch <target>` does the same thing immediately from an interactive Pi session.

`worktree_switch` therefore changes meaning: scripts that relied on it resolving a path or launching an Orca chat should call `openspec worktree switch` (path guidance) or `openspec worktree switch --handoff` (Orca handoff) instead. Run `openspec update` in a project to refresh the managed `.pi/extensions/openspec.ts`.

CLI, MCP, Codex, and Antigravity behavior is unchanged: `openspec worktree switch` still returns `switched: false` with `cd` guidance, and Orca handoff still starts only on an explicit `--handoff`.
