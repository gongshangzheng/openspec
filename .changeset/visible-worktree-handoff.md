---
"@fission-ai/openspec": minor
---

`openspec worktree switch <target> --handoff` now hands the task to a visible terminal in the target worktree instead of requiring an Orca structured chat. In Herdr Desktop it starts the agent with `hc run`, keeps the terminal on screen as a named tab, renames the tab, and reads the terminal back to prove it landed in the target directory with the brief delivered. In a legacy Herdr pane it splits a pane and starts the agent there. `--handoff-host`, `--handoff-agent`, and `--handoff-place` choose the backend, the agent kind, and where the terminal appears; all three default from the current session.

`--handoff` no longer defaults to Orca. Sessions already inside an Orca structured chat still get the Orca backend automatically, and `--handoff-host orca` keeps the previous structured handoff and its capability checks. `openspec worktree switch` without `--handoff` is unchanged: it still reports the target path and `cd` guidance.

A handoff fails loudly instead of falling back to a hidden terminal: an unsupported host, a missing host CLI, a terminal that never reached the screen, or a brief that never reached the agent each return a distinct error code with the steps already taken.
