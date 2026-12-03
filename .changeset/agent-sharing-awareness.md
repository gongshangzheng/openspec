---
"@fission-ai/openspec": minor
---

Sessions now notice when another assistant is working in the same checkout. `openspec worktree agents` reports the visible peers with `--brief` for one injectable line and `--json` for structure; the Pi extension runs it at session start and injects a single invisible context message when peers exist or the observation is unavailable, staying silent on a clean checkout. Codex and Antigravity see the same rule through the MCP `initialize` instructions and through `openspec_workspace`, whose summary now leads with the peer findings.

`openspec worktree switch --handoff` refuses to add another writer where peers are visible (`shared_directory_busy`) or where the observation cannot be made (`agent_observation_unavailable`); `--allow-busy` proceeds and records the peer count. `worktree_switch` in Pi asks for an explicit `allowBusy` confirmation, and `/worktree switch` asks a second time when the target is shared.

Visibility is not proof of who is writing, and an unavailable observation is not a clean directory: both the brief and the injected message say so. `openspec worktree agents` also fixes a defect where the combined observation dropped per-source entries, so every caller — including the existing `worktree runtime agents` action — reported zero peers.
