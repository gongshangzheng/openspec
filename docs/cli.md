# CLI Reference

The OpenSpec CLI (`openspec`) provides terminal commands for project setup, validation, status inspection, and management. These commands complement the AI slash commands (like `/opsx:propose`) documented in [Commands](commands.md).

## Summary

| Category | Commands | Purpose |
|----------|----------|---------|
| **Setup** | `init`, `update` | Initialize and update OpenSpec in your project |
| **Stores (standalone OpenSpec repos)** | `store setup`, `store register`, `store unregister`, `store remove`, `store list`, `store doctor` | Manage stores — standalone OpenSpec repos you've registered |
| **Health** | `doctor` | Report relationship health for the resolved root |
| **Working context** | `context` | Assemble the working set (root + referenced stores) |
| **Org tasks** | `task list`, `task next`, `task start`, `task create`, `task edit`, `task evidence`, `task batch`, `task done` | Read and advance the leaf tasks of an Org change |
| **Browsing** | `list`, `view`, `graph`, `show` | Explore changes and specs |
| **Validation** | `validate` | Check changes and specs for issues |
| **Lifecycle** | `archive` | Finalize completed changes |
| **Workflow** | `new change`, `status`, `instructions`, `templates`, `schemas` | Artifact-driven workflow support |
| **Schemas** | `schema init`, `schema fork`, `schema validate`, `schema which` | Create and manage custom workflows |
| **Config** | `config` | View and modify settings |
| **Utility** | `completion` | Shell integration |

---

## Human vs Agent Commands

Most CLI commands are designed for **human use** in a terminal. Some commands also support **agent/script use** via JSON output.

### Human-Only Commands

These commands are interactive and designed for terminal use:

| Command | Purpose |
|---------|---------|
| `openspec init` | Initialize project (interactive prompts) |
| `openspec view` | Interactive dashboard |
| `openspec config edit` | Open config in editor |
| `openspec completion install` | Install shell completions |

### Agent-Compatible Commands

These commands support `--json` output for programmatic use by AI agents and scripts:

| Command | Human Use | Agent Use |
|---------|-----------|-----------|
| `openspec list` | Browse changes/specs | `--json` for structured data |
| `openspec show <item>` | Read content | `--json` for parsing |
| `openspec validate` | Check for issues | `--all --json` for bulk validation |
| `openspec status` | See artifact progress | `--json` for structured status |
| `openspec instructions` | Get next steps | `--json` for agent instructions |
| `openspec templates` | Find template paths | `--json` for path resolution |
| `openspec schemas` | List available schemas | `--json` for schema discovery; `--store <id>` to select a registered root |
| `openspec store setup <id>` | Create and register a local store | `--json` with explicit inputs for structured setup output |
| `openspec store register <path>` | Register an existing store | `--json` for structured registration output |
| `openspec store unregister <id>` | Forget a local store registration | `--json` for structured cleanup output |
| `openspec store remove <id>` | Delete a registered local store folder | `--yes --json` for non-interactive deletion |
| `openspec store list` | Browse registered stores | `--json` for structured registrations |
| `openspec store doctor` | Check local store setup | `--json` for structured diagnostics |
| `openspec new change <id>` | Create repo-local change scaffolding | `--json`, plus `--store <id>` to use a registered store as the OpenSpec root |
| `openspec task list` | Read the leaf tasks of an Org change | `--json` for structured tasks, including `taskRole` and `effort` hints |
| `openspec task next --runnable --waves` | Plan parallel work | `--json` for the same snapshot plus the waves |
| `openspec task batch` | Apply one gate to several leaf tasks at once | `--task id:<org-id> --preview --json` for a dry run |

---

## Global Options

These options work with all commands:

| Option | Description |
|--------|-------------|
| `--version`, `-V` | Show version number |
| `--no-color` | Disable color output |
| `--help`, `-h` | Display help for command |

---

## Root Selection

Commands that read or write OpenSpec files resolve a root before doing any work: `--store <id>` when you name a store, otherwise the nearest `openspec/` directory above the start directory.

`-C <dir>`, long form `--cwd <dir>`, sets that start directory:

| Option | Description |
|--------|-------------|
| `-C, --cwd <dir>` | Resolve the OpenSpec root from `<dir>` instead of the process working directory |

The value must be an existing directory. A missing path or a file exits 1 with `The --cwd path is not an existing directory: <dir>` and a pasteable fix. The search walks up from `<dir>` to the nearest qualifying root, so a subdirectory works. With `-C`, a directory that holds no root is an error (`No OpenSpec root found from <dir>.`) instead of an implicit root. Store resolution is untouched: `--store <id>`, a project `store:` pointer, and the global default store keep their precedence on the root that was found.

Omit `-C` and behavior is unchanged: the search starts at the working directory, and implicit roots stay available.

`-C` is per command, not global. It is accepted by `list`, `show`, `view`, `validate`, `sync`, `archive`, `status`, `instructions`, `schemas`, `new change`, `context`, `doctor`, and every `openspec task` subcommand.

```bash
# Read another checkout's change without leaving this one
openspec task list --change add-rate-limit -C ../checkout-api

# Insert into that change; only that root's tasks.org changes
openspec task create --change add-rate-limit -C ../checkout-api \
  --after id:5f1c9d2e-7a4b-4c1d-8e2f-3a4b5c6d7e8f \
  --title "Log rejected bursts" \
  --criteria "Each rejected burst is logged with its client id."
```

An `id:<org-id>` anchor resolves to that task wherever it currently sits, so the insert needs no preview hash. Position anchors and the DONE-parent reopen are documented in the [CLI reference](../docs-lab/reference/cli.md#openspec-task-create).

---

## Setup Commands

### `openspec init`

Initialize OpenSpec in your project. Creates the folder structure and configures AI tool integrations.

Default behavior uses global config defaults: profile `core`, delivery `both`, workflows `propose, explore, apply, update, sync, archive`.

```
openspec init [path] [options]
```

Use `--language <language>` to add a language instruction to a new project's
`openspec/config.yaml`. For an existing project, edit the config's `context`
field so OpenSpec never overwrites project-specific guidance.

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `path` | No | Target directory (default: current directory) |

**Options:**

| Option | Description |
|--------|-------------|
| `--tools <list>` | Configure AI tools non-interactively. Use `all`, `none`, or comma-separated list |
| `--language <language>` | Write artifacts in this language when creating a new config |
| `--force` | Auto-cleanup legacy files without prompting |
| `--profile <profile>` | Override global profile for this init run (`core` or `custom`) |
| `--no-animation` | Show a static welcome screen instead of the animated one |
| `--copilot-cloud` | Set up GitHub Copilot [cloud coding-agent files](supported-tools.md#github-copilot-cloud-coding-agent) without prompting |
| `--no-copilot-cloud` | Skip GitHub Copilot cloud coding-agent files without prompting |

`--profile custom` uses whatever workflows are currently selected in global config (`openspec config profile`).

The welcome animation is also skipped when the `OPENSPEC_NO_ANIMATION` environment variable is set (any value, including empty), when `NO_COLOR` is set to a non-empty value, or when the OS reduced-motion preference is enabled (macOS Reduce Motion, GNOME animations disabled).

**Supported tool IDs (`--tools`)** — `windsurf` is also accepted, as an alias for `devin`: `amazon-q`, `antigravity`, `auggie`, `bob`, `claude`, `cline`, `command-code`, `codeartsagent`, `codex`, `devin`, `forgecode`, `codebuddy`, `continue`, `costrict`, `crush`, `cursor`, `factory`, `gemini`, `github-copilot`, `hermes`, `iflow`, `junie`, `kilocode`, `kimi`, `kiro`, `lingma`, `minimax-code`, `vibe`, `oh-my-pi`, `opencode`, `pi`, `codeassistant`, `qoder`, `qwen`, `rovodev`, `roocode`, `trae`, `zed`, `zcode`, `agents`

> This list mirrors `AI_TOOLS` in `src/core/config.ts`. See [Supported Tools](supported-tools.md) for each tool's skill and command paths.

**Examples:**

```bash
# Interactive initialization
openspec init

# Initialize in a specific directory
openspec init ./my-project

# Non-interactive: configure for Claude and Cursor
openspec init --tools claude,cursor

# Non-interactive: configure global MiniMax Code skills
openspec init --tools minimax-code

# Configure for all supported tools
openspec init --tools all

# Override profile for this run
openspec init --profile core

# Skip prompts and auto-cleanup legacy files
openspec init --force
```

**What it creates:**

```
openspec/
├── specs/              # Your specifications (source of truth)
├── changes/            # Proposed changes
└── config.yaml         # Project configuration

.claude/skills/         # Claude Code skills (if claude selected)
.cursor/skills/         # Cursor skills (if cursor selected)
.cursor/commands/       # Cursor OPSX commands (if delivery includes commands)
.agents/skills/         # Shared skills for AGENTS.md-compatible tools (if agents selected)
... (other tool configs)
```

---

### `openspec update`

Update OpenSpec instruction files after upgrading the CLI. Re-generates AI tool configuration files using your current global profile, selected workflows, and delivery mode.

```
openspec update [path] [options]
```

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `path` | No | Target directory (default: current directory) |

**Options:**

| Option | Description |
|--------|-------------|
| `--force` | Force update even when files are up to date |
| `--dry-run` | Report what the update would change and write nothing |
| `--json` | With `--dry-run`, print the planned changes as JSON |

**Example:**

```bash
# Update instruction files after npm upgrade
npm install -g @fission-ai/openspec@latest
openspec update
```

**Previewing an update:**

`--dry-run` reports the files an update would add, change or delete, and writes
nothing. Paths are relative to the project; files outside it (skills in your
home directory) are shown with a `~/` prefix.

```bash
openspec update --dry-run --json
```

```json
{
  "changes": [
    { "path": ".claude/skills/openspec-explore/SKILL.md", "action": "update", "tool": "claude" },
    { "path": "~/.minimax/skills/openspec-propose/SKILL.md", "action": "add", "tool": "minimax-code" }
  ],
  "notes": [],
  "failures": []
}
```

The plan is what a non-interactive run does, and lists every file it would
touch: moves out of a tool's former directory, the global config save for an
install from before profiles, the Copilot cloud agent files, and, with
`--force`, legacy-artifact cleanup. Files that belong to OpenSpec itself rather
than one tool have `tool: "openspec"`. `notes` flags steps a terminal user
would be asked about, each with a stable `code`: `legacy-tool-directories` (a
move listed as made) and `legacy-artifacts` (old-layout files the update leaves
alone without `--force`). `failures` lists tools the real update would fail on,
including writes it cannot make (a directory in a file's place, no write
permission); for that tool the plan stops where the update would, and one
broken tool does not cost you the rest of the plan. Both are empty for
an ordinary refresh.
The full reference is [openspec.dev/docs/cli](https://openspec.dev/docs/cli).

A `--dry-run --json` failure still prints exactly one JSON document, the empty
plan plus a `status` array, and exits non-zero.

Upgrade the package first. Instruction files are generated by the installed CLI, so running `openspec update` against a stale install reports everything up to date without adding the workflows newer releases ship.

To make that visible, `openspec update` asks the npm registry whether a newer CLI has been published. When yours is behind, it offers to upgrade:

```text
A newer OpenSpec CLI is available (v1.6.0 → v1.7.0).
  Running from: /usr/local/lib/node_modules/@fission-ai/openspec
? Upgrade to v1.7.0 now? (Y/n)
```

Answer yes and it runs `npm install -g @fission-ai/openspec@latest`, then re-runs the update with the new CLI so the new workflows land in the same command. It confirms the upgrade by asking the installed binary its version rather than trusting npm's exit code, so if another install earlier on your `PATH` is still answering, it tells you instead of claiming success. Answer no and it prints the command and updates with the CLI you have. Ctrl-C stops the command.

The offer appears only in an interactive terminal, and only when npm owns the install — the one case `npm install -g` actually fixes. Everything else gets the command that matches how it was installed instead:

| How OpenSpec is installed | What you get |
|---------------------------|--------------|
| Global npm install | The prompt, and the upgrade run for you — in an interactive terminal; piped output gets the printed command instead |
| Global pnpm, bun, yarn, or volta install | That manager's own command: `pnpm add -g …@latest`, `bun add -g …@latest`, `yarn global add …@latest`, or `volta install …@latest` |
| A dependency of the project | A note to update the dependency, since its package manager owns the lockfile |
| An `npx` / `dlx` cache | `npx @fission-ai/openspec@latest update` — that command is the update, so there is no second step |
| A git clone | Nothing — your version is whatever the branch says |

Whenever anything is printed, it names the directory the running CLI was loaded from — the thing to check when you did upgrade but a stale shim still owns your `PATH`.

It asks the registry in `npm_config_registry` when npm exports it, and `https://registry.npmjs.org` otherwise. No `.npmrc` is read: letting file contents choose where an outbound request goes is a flow worth avoiding, and a project's `.npmrc` travels with the repository. On a private mirror, export `npm_config_registry` — or set `OPENSPEC_NO_UPDATE_CHECK` to skip the check entirely. The check is skipped when `CI` is set to anything but an explicit off-value (`false`, `0`, `no`, `off`, or empty), under `NODE_ENV=test`, and whenever `OPENSPEC_NO_UPDATE_CHECK` (any value), `DO_NOT_TRACK=1`, or `OPENSPEC_TELEMETRY=0` is set. It runs before the update and can delay it by at most 1.5 seconds — it gives up after that even when the network drops packets silently, and stays quiet when the registry is unreachable.

**How "up to date" is decided:** skill files record the version that generated
them, so OpenSpec compares that against the installed CLI. Command files carry no
version stamp, so for a tool that has commands but no skills (delivery
`commands`), OpenSpec compares the file contents against what it would generate
now — edits to those files count as drift and are overwritten. With delivery
`skills` or `both`, only the recorded version is checked, so a hand-edited file
whose version still matches is left alone; use `--force` to rewrite it. Either
way, generated files are OpenSpec's to own — keep your own instructions
elsewhere.

---

## Stores (standalone OpenSpec repos)

> **Beta.** Stores and the features built on them (references, working context) are new; command names, flags, file formats, and JSON output may change shape between releases. For the problem-first walkthrough, see the [stores guide](stores-beta/user-guide.md).

A store is a standalone OpenSpec repo you've registered on this machine — for example a planning repo or a contracts repo. Registering a store lets normal commands (`list`, `show`, `status`, `validate`, `new change`, `archive`, ...) act in it from anywhere by passing `--store <id>`.

### `openspec store setup`

Create and register a local store. With no arguments in a terminal,
OpenSpec guides the user through setup. Agents and scripts should pass explicit
inputs and use `--json`.

```bash
openspec store setup [id] [options]
```

**Options:**

| Option | Description |
|--------|-------------|
| `--path <path>` | Folder where the store should live (for example `~/openspec/<id>`) |
| `--remote <url>` | Record the canonical remote in the new store's `store.yaml` |
| `--init-git` | Initialize a Git repository with an initial commit (default) |
| `--no-init-git` | Skip every Git action: no init, no initial commit |
| `--json` | Output JSON |

Non-interactive runs (`--json`, scripts, agents) must pass both the store id and `--path`. In an interactive terminal, setup prompts for the location with an editable suggestion in a visible, user-owned place (for example `~/openspec/<id>`); it never defaults to OpenSpec's managed data directory.

Examples:

```bash
openspec store setup
openspec store setup team-context
openspec store setup team-context --path ~/openspec/team-context --no-init-git
openspec store setup team-context --path ~/openspec/team-context --no-init-git --json
```

### `openspec store register`

Register an existing local store folder. During the stores beta, a root may be
registered before any changes exist, specs have been applied, or changes have
been archived; in that case `openspec/changes/`, `openspec/specs/`, and
`openspec/changes/archive/` may be absent until normal commands create them.
A config-only repo that declares `store: <id>` remains a pointer to another
store and is not registered as a store root unless that pointer is removed.

```bash
openspec store register [path] [options]
```

**Options:**

| Option | Description |
|--------|-------------|
| `--id <id>` | Store id; defaults to store metadata or folder name |
| `--yes` | Confirm creating store identity metadata for a healthy OpenSpec root |
| `--json` | Output JSON |

### `openspec store unregister`

Forget a local store registration without deleting files.

```bash
openspec store unregister <id> [--json]
```

Use this when a store was moved, cloned somewhere else, or should no longer be
shown by OpenSpec on this machine.

### `openspec store remove`

Forget a local store registration and delete its local folder.

```bash
openspec store remove <id> [--yes] [--json]
```

`remove` shows the exact folder before deleting in an interactive terminal.
Agents, scripts, and JSON callers must pass `--yes` to confirm deletion.
OpenSpec refuses to delete a folder that does not contain matching
store metadata.

### `openspec store list`

List locally registered stores.

```bash
openspec store list [--json]
openspec store ls [--json]
```

### `openspec store doctor`

Check local store registration, metadata, and Git presence.

```bash
openspec store doctor [id] [--json]
```

Doctor is diagnostic-only; it reports missing roots, metadata mismatches, and invalid local registry state without modifying the store.

### Referencing stores from a project

A project repo can declare which stores its work draws on in `openspec/config.yaml`:

```yaml
schema: spec-driven
references:
  - team-context
```

From then on, `openspec instructions` output in that repo (both the per-artifact and `apply` surfaces, JSON and human modes) carries an index of each referenced store's specs — spec ids, a one-line summary from each spec's Purpose section, and the fetch command (`openspec show <spec-id> --type spec --store <id>`). The index is built live from the registered checkout on every run; spec content is never copied into the output.

References are read-only context. They never change where commands act: work stays in the repo's own root, and writing to a referenced store remains an explicit `--store` action. A reference that cannot be resolved (for example, a store not registered on this machine) degrades to a warning in the index with the exact fix, and instructions still generate. `openspec doctor` reports reference health in one place.

### Recording where a store is cloned from

A store can record its canonical clone source in its committed identity file, so onboarding never dead-ends at "register the store":

```bash
openspec store setup team-context --path ~/openspec/team-context \
  --remote git@github.com:acme/team-context.git
```

The remote lands in `.openspec-store/store.yaml` inside the initial commit, so every clone is born knowing it. For an existing store, edit `store.yaml` by hand and commit. `store doctor` shows the recorded remote (and the checkout's observed Git origin); setup/register sharing guidance names it; and register records the checkout's origin in the machine-local registry.

A reference declaration can carry the clone source too, so a teammate who doesn't have the store yet gets a complete, pasteable fix (`git clone <remote> <path> && openspec store register <path> --id <id>`):

```yaml
references:
  - { id: team-context, remote: "git@github.com:acme/team-context.git" }
```

Recording a remote is not sync: OpenSpec never clones, pulls, or pushes on its own.

### Declaring a default store

A repo whose planning is fully externalized — no local `openspec/specs/` or `openspec/changes/` — can declare its store once instead of passing `--store` on every command:

```yaml
# openspec/config.yaml (the only file under openspec/)
store: team-context
```

Normal commands then resolve to the declared store automatically; the root banner and JSON `root` block report `source: "declared"` with the store id, and printed hints still carry `--store <id>`. The declaration is a fallback, never an override: explicit `--store` always wins, and a directory with real planning folders ignores the pointer (with a warning). To convert a pointer repo into a local OpenSpec root, remove the `store:` line and run `openspec init` — init refuses to scaffold while the declaration is present.

A machine-level variant covers every repo at once: `openspec config set defaultStore <id>` (see Configuration). It is consulted only after `--store`, a local root, and a project pointer have all failed to resolve; the root banner and JSON `root` block then report `source: "global_default"`.

## Doctor (relationship health)

One read-only question, one place: is the OpenSpec root healthy, and are the stores it references available on this machine?

```bash
openspec doctor [--store <id>] [--json]
```

The report separates root health, store metadata health (including a note when the recorded remote and the checkout's origin diverge, and a note when the store checkout has drifted behind its last-fetched upstream tracking ref), and reference health (the same diagnostics instructions show, with clone fixes for unresolved references). Health findings of any severity exit 0 — agents read the `status` arrays; only command failures (no root, unknown store) exit 1. Doctor never clones, syncs, or repairs. To get the assembled set itself rather than its health, use `openspec context`.

## Working context (the assembled set)

Everything this work relates to through OpenSpec declarations, in one working set: the OpenSpec root and the stores it references.

```bash
openspec context [--store <id>] [--json] [--code-workspace <path> [--force]]
```

The JSON brief is agent-consumable (each available referenced store carries its fetch recipe; unresolved members carry the same fixes instructions and doctor show). `--code-workspace` additionally writes a VS Code workspace file containing the root plus the available referenced stores (`ref:<id>` folders) — the one write this command performs, refused without `--force` if the file exists. Unavailable members are reported, never guessed at.

"Working context" is the assembled set; the `context:` field in `openspec/config.yaml` is project background injected into instructions — two different things. `openspec doctor` answers whether the set is healthy; `openspec context` answers what the set is.

---

## Browsing Commands

### `openspec list`

List changes or specs in your project.

```
openspec list [options]
```

**Options:**

| Option | Description |
|--------|-------------|
| `--specs` | List specs instead of changes |
| `--changes` | List changes (default) |
| `--sort <order>` | Sort by `recent` (default) or `name` |
| `--json` | Output as JSON |

**Examples:**

```bash
# List all active changes
openspec list

# List all specs
openspec list --specs

# JSON output for scripts
openspec list --json
```

**Output (text):**

```
Changes:
  add-dark-mode     No tasks      just now
```

---

### `openspec view`

Display an interactive dashboard for exploring specs and changes.

```
openspec view
```

Opens a terminal-based interface for navigating your project's specifications and changes.

---

### `openspec graph`

Open a read-only live task graph page in the browser.

```
openspec graph [change] [options]
```

`openspec graph add-auth` is the short form of `openspec task graph --change add-auth --serve`: both entries run the same service, and `--change`, `--depth`, `--max-nodes`, `--port`, `--no-open`, and `--store` mean the same thing on both. A positional `change` and `--change <id>` mean the same thing, and naming two different changes in one call is an error.

**Options:**

| Option | Description |
|--------|-------------|
| `--change <id>` | Change to select (same as the positional argument) |
| `--port <n>` | Port to listen on: an integer from `1` to `65535` (default: `4317`) |
| `--depth <n>` | Expansion depth, counting the top level as `1` |
| `--max-nodes <n>` | Maximum visible nodes: an integer from `1` to `5000` (default: `400`) |
| `--no-open` | Print the URL without opening a browser |
| `--store <id>` | Select a registered OpenSpec store |

**Selection and view limits.** With no positional change and no `--change`, the page opens on the change selector. The current directory only picks a change when it sits inside exactly one readable change directory; the planning root itself and the `openspec/changes` directory select nothing, because neither names a change. `--depth` and `--max-nodes` are the same limits the file formats use, and the live page applies them to the first snapshot, to every change selected from the sidebar, and to every refresh after a write to `tasks.org`. A graph over the node cap is an error naming the actual visible count and the cap, never a silently truncated picture.

**Fixed port.** The page starts on port `4317` unless `--port` names another one. When that port is taken — by any process at all, including another OpenSpec graph page — the command exits non-zero with `Port 4317 is already in use. Choose another port with --port <n>.` It does not ask the occupant who it is, does not reuse a page that is already running, and does not fall back to a free port. Two pages at once therefore means giving the second one an explicit `--port`.

**Read-only and loopback.** The server binds `127.0.0.1` only, never a wildcard address, and answers GET requests for the page, the graph, the change list, the event stream, and evidence. Any other method returns `405` with a read-only explanation, and a request addressed to a host other than `127.0.0.1` or `localhost` on that port is rejected. No route writes a file or changes a task.

**Startup output.** Two lines go to standard error and standard output stays empty: the URL with its port and selected change, then the same summary line the file formats print. `--no-open` keeps the browser closed even on a desktop. With no desktop session — an SSH connection, a CI environment, or no TTY — the command prints the URL instead and never calls an open command.

**Change list and live refresh.** The sidebar lists every readable change in the planning root, sorted by name, with its delivered and total leaf counts, and marks a change it cannot draw with the reason. Selecting a change reopens the page's single event stream for it. After a write to `tasks.org` the page updates in place: changed nodes and edges arrive as a revisioned delta, the sidebar refreshes from a lighter event, and nothing reloads. A dropped connection reconnects and replays the revisions it missed, or replaces the page with a full snapshot when the gap is too wide. A manifest that fails to parse raises an error bar and leaves the last good graph on screen.

**Evidence on demand.** The page holds evidence summaries only. Expanding a record asks the read-only server for that task's rendered evidence body, so a shared page or a screenshot carries no more than the reader opened. A one-off HTML file keeps the separate `--include-evidence-body` switch described under [Task Commands](#task-commands).

**Stopping.** The page runs in the foreground. `Ctrl+C` closes the listeners and the file watchers, releases the port, and exits; there is no pid file and no process left behind.

**File output is refused.** `--format`, `--output`, and `--json` belong to `task graph`. Pairing any of them with the live page fails with `--serve cannot be combined with --format, --output, or --json.` instead of picking one behaviour.

```bash
openspec graph add-auth
openspec graph --change add-auth --port 4318
openspec graph add-auth --depth 2 --max-nodes 800
openspec graph add-auth --no-open
openspec task graph --change add-auth --serve
openspec task graph --change add-auth --serve --depth 2 --max-nodes 800
```

---

### `openspec show`

Display details of a change or spec.

```
openspec show [item-name] [options]
```

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `item-name` | No | Name of change or spec (prompts if omitted) |

**Options:**

| Option | Description |
|--------|-------------|
| `--type <type>` | Specify type: `change` or `spec` (auto-detected if unambiguous) |
| `--json` | Output as JSON |
| `--no-interactive` | Disable prompts |

**Change-specific options:**

| Option | Description |
|--------|-------------|
| `--deltas-only` | Show only delta specs (JSON mode) |

**Spec-specific options:**

| Option | Description |
|--------|-------------|
| `--requirements` | Show only requirements, exclude scenarios (JSON mode) |
| `--no-scenarios` | Exclude scenario content (JSON mode) |
| `-r, --requirement <id>` | Show specific requirement by 1-based index (JSON mode) |

**Examples:**

```bash
# Interactive selection
openspec show

# Show a specific change
openspec show add-dark-mode

# Show a specific spec
openspec show auth --type spec

# JSON output for parsing
openspec show add-dark-mode --json
```

---

## Validation Commands

### `openspec validate`

Validate changes and specs for structural issues, and check a change's MODIFIED requirements against the main specs they would replace.

```
openspec validate [item-name] [options]
```

A change with zero spec deltas fails validation unless its `.openspec.yaml` declares `skip_specs: true` (for pure refactors, tooling, or docs work — see [Recipe 5](examples.md#recipe-5-a-refactor-with-no-behavior-change)).

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `item-name` | No | Specific item to validate (prompts if omitted) |

**Options:**

| Option | Description |
|--------|-------------|
| `--all` | Validate all changes and specs |
| `--changes` | Validate all changes |
| `--specs` | Validate all specs |
| `--archived` | Validate that archived changes have all tasks completed (for pre-commit linting) |
| `--type <type>` | Specify type when name is ambiguous: `change` or `spec` |
| `--strict` | Enable strict validation mode |
| `--full` | Bypass the incremental validation cache and run all applicable checkers |
| `--json` | Output as JSON |
| `--concurrency <n>` | Max parallel validations (default: 6, or `OPENSPEC_CONCURRENCY` env) |
| `--no-interactive` | Disable prompts |

`--archived` is its own scope: it does not validate spec deltas (already applied at archive time), it verifies that every change under `changes/archive/` has all of its `tasks.md` checkboxes ticked, exiting non-zero if any are unchecked. This catches changes that were archived with unfinished work — handy in a pre-commit hook.

**Org Model/Graph dual checkers and incremental cache.** For Org changes, `openspec validate` runs the built-in state-machine checker on `model.mmd` (when present) and the dependency-graph checker on `tasks.org` (when present). Passing domain fingerprints (SHA-256) are stored in the OS cache directory under `<cacheRoot>/validate` (`OPENSPEC_CACHE_DIR`, `XDG_CACHE_HOME`/`openspec`, `LOCALAPPDATA`/`openspec/cache` on Windows, or `<tmpdir>/openspec-cache`) — never inside the repository. Unchanged passing domains are skipped on subsequent runs; pass `--full` to bypass the cache and re-run all checkers. JSON output reports `{ model, graph }` statuses (`checked`, `skipped`, or `absent`) under `incremental`. A `model.view.json` sidecar inside a change directory is always reported as a `WARNING` (even when `model` and `graph` are cached) and fails under `--strict`.

**Baseline warnings and changed issues.** JSON reports carry two additive triage fields next to the unchanged `items` and `summary`:

- `changedIssues`: everything the current work owns — every `ERROR`, plus every `WARNING` outside the main specs directory.
- `baselineWarnings`: `WARNING`s located in the main specs directory, the standing state of the committed specs.

Each entry is `{ itemType, itemId, issue }`, where `issue` is the same object that appears in that item's `issues` array. The split is informational only: `--strict` still fails on any warning and the exit code is unchanged, so CI fails on the sum unless it reads `changedIssues` itself. Validating one item by name counts all of its issues as the increment.

**Examples:**

```bash
# Interactive validation
openspec validate

# Validate a specific change
openspec validate add-dark-mode

# Validate all changes
openspec validate --changes

# Validate everything with JSON output (for CI/scripts)
openspec validate --all --json

# Strict validation with increased parallelism
openspec validate --all --strict --concurrency 12

# Fail if any archived change still has unchecked tasks
openspec validate --archived
```

**Output (text):**

```
Validating add-dark-mode...
  ✓ proposal.md valid
  ✓ specs/ui/spec.md valid
  ⚠ design.md: missing "Technical Approach" section

1 warning found
```

**Output (JSON):**

```json
{
  "items": [
    {
      "id": "add-dark-mode",
      "type": "change",
      "valid": true,
      "issues": [
        {
          "level": "WARNING",
          "path": "/Users/you/projects/my-app/openspec/changes/add-dark-mode/design.md",
          "message": "design.md: missing 'Technical Approach' section"
        }
      ],
      "durationMs": 3
    }
  ],
  "summary": {
    "totals": { "items": 1, "passed": 1, "failed": 0 },
    "byType": { "change": { "items": 1, "passed": 1, "failed": 0 } }
  },
  "version": "1.0",
  "root": { "path": "/Users/you/projects/my-app", "source": "nearest" },
  "changedIssues": [
    {
      "itemType": "change",
      "itemId": "add-dark-mode",
      "issue": {
        "level": "WARNING",
        "path": "/Users/you/projects/my-app/openspec/changes/add-dark-mode/design.md",
        "message": "design.md: missing 'Technical Approach' section"
      }
    }
  ],
  "baselineWarnings": []
}
```

---

## Lifecycle Commands

### `openspec archive`

Archive a completed change and merge delta specs into main specs.

```
openspec archive [change-name] [options]
```

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `change-name` | No | Change to archive (prompts if omitted; required when nothing can answer the prompt) |

**Options:**

| Option | Description |
|--------|-------------|
| `-y, --yes` | Skip confirmation prompts. Required when nothing can answer them — an AI agent, a CI job, or any run with stdin closed |
| `--skip-specs` | Skip spec updates for one archive run. A change that permanently has no spec deltas should declare `skip_specs: true` in its `.openspec.yaml` instead — it archives with no flag |
| `--no-validate` | Skip validation (requires confirmation). Also disables capability retirement — with no validator verdict, nothing is retired |

**Examples:**

```bash
# Interactive archive (asks which change, then confirms)
openspec archive

# Archive specific change
openspec archive add-dark-mode

# Archive without prompts (agents, CI, scripts)
openspec archive add-dark-mode --yes

# Archive a tooling change that doesn't affect specs
openspec archive update-ci-config --skip-specs
```

**Retire a capability:** Add the retirement marker to the change metadata:

```yaml
# openspec/changes/retire-legacy/.openspec.yaml
schema: spec-driven
retire_capabilities: true
```

Then archive the change normally:

```bash
openspec archive retire-legacy --yes
```

**Keep your own metadata:** a top-level key starting with a lowercase `x-` is
yours. OpenSpec never reads, writes or reports it, so `openspec validate
--strict` stays green on a change that carries tool-specific data:

```yaml
# openspec/changes/add-dark-mode/.openspec.yaml
schema: spec-driven
x-tracker: SB-5497
x-jiraKey: ABC-1
```

The name after the prefix is yours to choose, in any case or spelling, as long
as it is not empty and has no whitespace in it. Two limits: the prefix itself is
lowercase, so `X-Tracker` is still reported, and extensions are top-level only —
a key inside `initiative:` is rejected whatever it is called. Any other
unrecognized top-level key is still reported as having no effect.

When the change removes the capability's last requirement, OpenSpec deletes its
live `spec.md`. Other capability deltas in the same change still update their
main specs. Without the marker, archive stops before changing any files and
tells you to add it.

**What it does:**

1. Validates the change with full fallback checks (unless `--no-validate`) — for Org changes, specs, optional `model.mmd`, and the `tasks.org` graph are always read directly from disk, bypassing incremental validation caches
2. Prompts for confirmation (unless `--yes`)
3. Claims the archive destination before changing any main spec
4. Validates and merges the active delta specs into `openspec/specs/` — a capability whose last requirement the change removes is retired, and its spec file deleted, but only when the change's `.openspec.yaml` declares `retire_capabilities: true` next to its `schema:`
5. Promotes `model.mmd` to `openspec/models/<target>.mmd` when its header declares `%% openspec-model: scope=persistent target=<kebab-name>` (leaving `ephemeral` models inside the archived change only; JSON reports `archive.modelPromoted` with `target`, `path`, and `updated`)
6. Moves the change folder to `openspec/changes/archive/YYYY-MM-DD-<name>/`
7. If a spec mutation, model promotion, or final move fails before a complete archive is secured, restores specs and `openspec/models/` and leaves or returns the change at its active path
8. If a verified fallback copy completes but staged-source cleanup fails, retains the complete archive and committed spec state for recovery

**Without a terminal:** an AI agent, a CI job, or any run with stdin closed cannot
answer step 2, so archive stops before touching anything, exits 1, and names the
command to rerun — `openspec archive <name> --yes`, carrying whatever other flags
you passed. Pass `--yes` (and the change name) up front to skip the round trip.

---

## Workflow Commands

These commands support the artifact-driven OPSX workflow. They're useful for both humans checking progress and agents determining next steps.

### `openspec new change`

Create a change directory and optional checked-in metadata in the resolved OpenSpec root.

```bash
openspec new change <name> [options]
```

Change names must use lowercase kebab-case: lowercase letters, numbers, and
single hyphens. They cannot contain spaces, underscores, uppercase letters,
consecutive hyphens, or leading/trailing hyphens. A leading number is allowed,
so you can prefix names to order or tier changes, for example `100-add-feature`
or `00001-add-auth`.

**Options:**

| Option | Description |
|--------|-------------|
| `--description <text>` | Description to add to `README.md` |
| `--goal <text>` | Optional goal metadata to store with the change |
| `--schema <name>` | Workflow schema to use |
| `--store <id>` | Store id to use as the OpenSpec root (a store is a standalone OpenSpec repo you've registered) |
| `--json` | Output JSON |

Examples:

```bash
openspec new change add-billing-api
openspec new change add-billing-api --store team-context --json
```

### `openspec status`

Display artifact completion status for a change.

```
openspec status [options]
```

**Options:**

| Option | Description |
|--------|-------------|
| `--change <id>` | Change name (prompts if omitted) |
| `--schema <name>` | Schema override (auto-detected from change's config) |
| `--json` | Output as JSON |

**Examples:**

```bash
# Interactive status check
openspec status

# Status for specific change
openspec status --change add-dark-mode

# JSON for agent use
openspec status --change add-dark-mode --json
```

**Output (text):**

```
Change: add-dark-mode
Schema: spec-driven
Progress: 2/4 artifacts complete

[x] proposal
[x] specs
[ ] design
[-] tasks (blocked by: design)
```

A change that declares `skip_specs: true` shows its specs stage as `[~] specs (skipped: change declares skip_specs)` and excludes it from the progress count.

**Output (JSON):**

```json
{
  "changeName": "add-dark-mode",
  "schemaName": "spec-driven",
  "isPlanningComplete": false,
  "isComplete": false,
  "applyRequires": ["tasks"],
  "artifacts": [
    {"id": "proposal", "outputPath": "proposal.md", "status": "done", "requires": []},
    {"id": "specs", "outputPath": "specs/**/*.md", "status": "done", "requires": ["proposal"]},
    {"id": "design", "outputPath": "design.md", "status": "ready", "requires": ["proposal"]},
    {"id": "tasks", "outputPath": "tasks.md", "status": "blocked", "requires": ["specs", "design"], "missingDeps": ["design"]}
  ]
}
```

`isPlanningComplete` reports whether every non-skipped planning artifact exists;
skipped artifacts count as satisfied without being created. It does not report
whether implementation tasks are complete. `isComplete` is retained as a
compatibility alias with the same value.

Artifacts are listed in dependency order - a dependency never appears after
something that requires it - and artifacts that become ready at the same time
(spec-driven's `specs` and `design` both need only `proposal`) keep the order the
schema declares them rather than an alphabetical one. So the first `ready` entry
is the artifact to write next.

---

### `openspec instructions`

Get enriched instructions for creating an artifact or applying tasks. Used by AI agents to understand what to create next.

```
openspec instructions [artifact] [options]
```

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `artifact` | No | Artifact ID, or workflow input surface: `apply` or `archive` |

**Options:**

| Option | Description |
|--------|-------------|
| `--change <id>` | Change name (required in non-interactive mode) |
| `--schema <name>` | Schema override |
| `--json` | Output as JSON |

**Special cases:** Use `apply` to get task implementation instructions. Use
`archive` to fetch current, read-only archive inputs (`context` and
`operationGuidance`) for a valid change; it does not archive or mutate anything.

**Examples:**

```bash
# Get instructions for next artifact
openspec instructions --change add-dark-mode

# Get specific artifact instructions
openspec instructions design --change add-dark-mode

# Get apply/implementation instructions
openspec instructions apply --change add-dark-mode

# Get current archive operation inputs without archiving
openspec instructions archive --change add-dark-mode --json

# JSON for agent consumption
openspec instructions design --change add-dark-mode --json
```

**Output includes:**

- Template content for the artifact
- Project context from config
- Content from dependency artifacts
- Per-artifact rules from config
- Current project context and matching operation guidance for `apply`/`archive`

Operation inputs are read from the resolved repo or selected store on every
invocation. Project context is a required prompt-level input: agents read it and
apply relevant project facts, conventions, and constraints. Operation guidance is
optional additive advice: agents consider every entry and follow only entries that
are applicable and compatible with the built-in workflow. Both fields remain
separate from explicit user choices, CLI-controlled state, built-in instructions,
and artifact rules. Conflicting context is reported; conflicting or inapplicable
guidance is not followed and the reason is explained. These are behavioral
contracts for generated agents, not enforceable CLI checks. `instructions archive`
returns only the selected change, optional inputs, and root metadata; it does not
include the static archive workflow.

For an artifact skipped via `skip_specs: true`, the output is a warning only (JSON adds `skipped`/`warning` fields) — the artifact must not be created.

---

### `openspec templates`

Show resolved template paths for all artifacts in a schema.

```
openspec templates [options]
```

**Options:**

| Option | Description |
|--------|-------------|
| `--schema <name>` | Schema to inspect (default: `spec-driven`) |
| `--json` | Output as JSON |

**Examples:**

```bash
# Show template paths for default schema
openspec templates

# Show templates for custom schema
openspec templates --schema my-workflow

# JSON for programmatic use
openspec templates --json
```

**Output (text):**

```
Schema: spec-driven

Templates:
  proposal  → ~/.openspec/schemas/spec-driven/templates/proposal.md
  specs     → ~/.openspec/schemas/spec-driven/templates/specs.md
  design    → ~/.openspec/schemas/spec-driven/templates/design.md
  tasks     → ~/.openspec/schemas/spec-driven/templates/tasks.md
```

---

### `openspec schemas`

List available workflow schemas with their descriptions and artifact flows.

```
openspec schemas [options]
```

**Options:**

| Option | Description |
|--------|-------------|
| `--json` | Output as JSON |
| `--store <id>` | Use a registered store as the OpenSpec root |

**Example:**

```bash
openspec schemas
```

**Output:**

```
Available schemas:

  spec-driven (package)
    The default spec-driven development workflow
    Flow: proposal → specs → design → tasks

  my-custom (project)
    Custom workflow for this project
    Flow: research → proposal → tasks
```

---

## Task Commands

An Org change keeps its work in a native Org tree (`tasks.org`), and `openspec task` reads and advances it. Every subcommand takes `--change <id>` (or prompts for the change), `--store <id>`, and `--json`.

```bash
openspec task list [--change <id>] [--full]
openspec task current [--change <id>] [--full]
openspec task show <task-id...> [--change <id>] [--full]
openspec task next [--change <id>] [--runnable] [--waves] [--full]
openspec task next --start [--role <role>]
openspec task graph [--change <id>] [--format <text|mermaid|svg|html>] [--depth <n>] [--output <file>] [--max-nodes <n>] [--include-evidence-body] [--full]
openspec task graph --change <id> --serve [--depth <n>] [--max-nodes <n>] [--port <n>] [--no-open]
openspec task start <selector>
openspec task create --id <position> --title <text> [--task-role <hint>] [--effort <hint>]
openspec task edit <task-id> [--task-role <hint>] [--effort <hint>]
openspec task evidence <task-id> (--body <text> | --report-file <path>)
openspec task batch --action <start|done> --task id:<org-id> [--task id:<org-id>]... [--preview]
openspec task done <task-id>
```

**Streamlined read payloads, `--full`, and batch `task show`.** `task list`, `task current`, `task show`, `task next`, and `task graph` omit raw property drawers, dispatch declarations (`files`, `driver`, `taskRole`, `effort`), and hierarchy reference objects (`parent`, `children`, `dependencyTasks`) by default to keep payloads compact. Pass `--full` to expand those fields (runnable views on `task next --runnable` continue to include dispatch hints needed for scheduling). `task show <task-id...>` accepts one or more selectors (positions or `id:<org-id>`), returning `{ task }` for a single selector or `{ tasks }` in input order for multiple selectors; if any selector fails to resolve, the whole batch fails atomically with no partial task output. Task-graph snapshots are cached exclusively in the OS cache directory (`<cacheRoot>/task-graph`), never as `task-graph.json` or `graph.json` inside the repository.

**`task next --runnable --waves`.** `--runnable` prints the startable, resumable, and blocked leaves without writing. `--waves` groups that same snapshot into execution waves: candidates pack in document order, and two of them share a wave only when their `:FILES:` write scopes are provably disjoint and no `:RESOURCES:` name is declared by both. A scope that cannot be proven disjoint (a glob, an absolute path, or no declaration at all) counts as a conflict and lands in a later wave. Each task carries `orgId`, its stable identity, alongside `position`, `state`, and `files`, plus `taskRole` and `effort` when the leaf declares them. `--waves` without `--runnable` is an error.

**`task graph`.** Renders the change's Org tree as text (the default), Mermaid, an animated SVG, or a self-contained HTML page. Each file format is one self-contained document: the SVG draws with inline styles, and the HTML page inlines its styles and scripts. Neither fetches a stylesheet, font, script, or bitmap.

**Animation and modes.** Both file formats animate by default, and no flag changes that. When at least one visible leaf carries a parseable `RECORDED_AT`, the graph replays completion in recorded timestamp order, and an edge pulses only after its predecessor has lit up. With no parseable timestamp it falls back to a wave demo that lights one dependency level at a time. Both modes read only task, dependency, and evidence data, and both keep positions, legend, change name, and counts readable while the timeline runs. A viewer that declares reduced motion gets the final frame held still, with the same positions, legend, change name, and delivered-leaf count as the end of playback. That preference is the only way to get the still frame, and there is no flag for choosing replay over the wave demo.

**File output.** `--output <file>` writes the body to that path, resolving a relative path against the current directory, and works only with `--format svg` and `--format html`. Pairing it with `text` or `mermaid` fails with `--output is only supported with --format svg or html.` and writes nothing. Without `--output`, standard output carries the file body alone. The summary always goes to standard error.

**Summary.** One line reports `mode`, `leaves`, `timestamps` (parsed and unparsed), `waves`, `nodes`, and the `loop` period, for example `mode: replay · leaves: 3 · timestamps: 2 parsed, 0 unparsed · waves: 2 · nodes: 4 · loop: 10.3s`. `mode` is `replay` or `wave-demo`. With `--output`, a second line reports the written path and byte count.

**HTML view.** The page embeds the same graph and plays the same timeline. Clicking a node, or focusing it and pressing Enter, opens its details. A parent badge collapses or expands that subtree. The toolbar filters by state, searches by position or title, plays, pauses, scrubs, and changes playback speed, toggles the wave view, switches between light and dark themes, and zooms or pans the canvas. Hovering or selecting a node highlights its upstream and downstream chain. The page cannot export images and does not contact a server.

**Node limit.** `--max-nodes <n>` caps visible nodes, defaults to `400`, and accepts `1` to `5000`. Exceeding the limit is an error rather than a truncated view: `Cannot render <count> visible nodes; the limit is <limit>. Use --depth to collapse descendants or raise --max-nodes.` Nothing is written in that case.

**Evidence privacy.** Evidence bodies can hold sensitive detail, so they stay out of HTML output by default: the view shows each record's result, time, and summary line only. `--include-evidence-body` embeds the full bodies and is valid only with `--format html`; any other format fails with `--include-evidence-body is only supported with --format html.`

**Other format rules.** `--depth <n>` counts the top level as `1` and works with `mermaid`, `svg`, and `html`; `text` rejects it with `--depth is only supported with --format mermaid, svg, or html.` Hidden descendants collapse into their ancestor's frame, which labels the hidden count, and edges into hidden nodes are omitted. `--json` cannot be combined with `svg` or `html`.

```bash
openspec task graph --change add-auth --format svg --output task-graph.svg
openspec task graph --change add-auth --format html --output task-graph.html
openspec task graph --change add-auth --format svg --depth 2 --max-nodes 800
openspec task graph --change add-auth --format html --include-evidence-body
```

**`task graph --serve`.** `openspec task graph --change add-auth --serve` is the long form of `openspec graph add-auth` and runs the same service, so the fixed default port `4317`, the `--port` override, `--depth`, `--max-nodes`, the read-only loopback binding, the no-probing port rule, `--no-open`, and `Ctrl+C` all behave as described under [`openspec graph`](#openspec-graph). The live page and the file formats are mutually exclusive: `--serve` together with `--format`, `--output`, or `--json` fails instead of picking one, and `--port` or `--no-open` without `--serve` is an error too. The page lists the root's changes with their progress, refreshes a changed `tasks.org` in place instead of reloading, and shows evidence summaries until a reader expands one record. `--include-evidence-body` keeps its meaning for `--format html` only.

**Execution role contract.** `task next --start` prints a role contract card that frames the work for whoever executes it, and `--role` picks the card: `solo` (the default), `planner`, `executor`, or `verifier`. An unknown value is an error rather than a silent fallback, and the card changes no task state.

**`task evidence`.** Exactly one of `--body` and `--report-file` is required. `--report-file` reads a UTF-8 report and composes the evidence body from it: a report of at most 2048 characters is used whole, a longer one is cut at the 2048-character boundary and followed by a `Report: <absolute path> (N bytes, M lines)` line. A missing, unreadable, or empty file fails without writing anything.

**`task batch`.** Applies one gate (`--action start` or `--action done`) to several leaves in a single locked write. Members are named by stable identity only, `--task id:<org-id>` repeated; a position selector is rejected. All members succeed or none does: a rejected member leaves the file byte-identical and reports `applied: false` with a per-item reason and fix. `--preview` prints the diff and a `previewHash`, and `--preview-hash` refuses to write when the source has changed since that preview.

**Hints.** `--task-role` and `--effort` on `task create` and `task edit` write the optional `:ROLE:` and `:EFFORT:` properties: free-form, single-line values without commas, kept verbatim and never validated against a fixed set. They are weak hints for whoever dispatches the leaf task — never a role contract, never a reason to pick a driver, and never a reason to block or unlock delivery. An empty value clears the property.

---

## Schema Commands

Commands for creating and managing custom workflow schemas.

### `openspec schema init`

Create a new project-local schema.

```
openspec schema init <name> [options]
```

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `name` | Yes | Schema name (kebab-case) |

**Options:**

| Option | Description |
|--------|-------------|
| `--description <text>` | Schema description |
| `--artifacts <list>` | Comma-separated artifact IDs (default: `proposal,specs,design,tasks`) |
| `--default` | Set as project default schema |
| `--no-default` | Don't prompt to set as default |
| `--force` | Overwrite existing schema |
| `--json` | Output as JSON |

**Examples:**

```bash
# Interactive schema creation
openspec schema init research-first

# Non-interactive with specific artifacts
openspec schema init rapid \
  --description "Rapid iteration workflow" \
  --artifacts "proposal,tasks" \
  --default
```

**What it creates:**

```
openspec/schemas/<name>/
├── schema.yaml           # Schema definition
└── templates/
    ├── proposal.md       # Template for each artifact
    ├── specs.md
    ├── design.md
    └── tasks.md
```

---

### `openspec schema fork`

Copy an existing schema to your project for customization.

```
openspec schema fork <source> [name] [options]
```

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `source` | Yes | Schema to copy |
| `name` | No | New schema name (default: `<source>-custom`) |

**Options:**

| Option | Description |
|--------|-------------|
| `--force` | Overwrite existing destination |
| `--json` | Output as JSON |

**Example:**

```bash
# Fork the built-in spec-driven schema
openspec schema fork spec-driven my-workflow
```

---

### `openspec schema validate`

Validate a schema's structure and templates.

```
openspec schema validate [name] [options]
```

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `name` | No | Schema to validate (validates all if omitted) |

**Options:**

| Option | Description |
|--------|-------------|
| `--verbose` | Show detailed validation steps |
| `--json` | Output as JSON |

**Example:**

```bash
# Validate a specific schema
openspec schema validate my-workflow

# Validate all schemas
openspec schema validate
```

---

### `openspec schema which`

Show where a schema resolves from (useful for debugging precedence).

```
openspec schema which [name] [options]
```

**Arguments:**

| Argument | Required | Description |
|----------|----------|-------------|
| `name` | No | Schema name |

**Options:**

| Option | Description |
|--------|-------------|
| `--all` | List all schemas with their sources |
| `--json` | Output as JSON |

**Example:**

```bash
# Check where a schema comes from
openspec schema which spec-driven
```

**Output:**

```
spec-driven resolves from: package
  Source: /usr/local/lib/node_modules/@fission-ai/openspec/schemas/spec-driven
```

**Schema precedence:**

1. Project: `openspec/schemas/<name>/`
2. User: `~/.local/share/openspec/schemas/<name>/`
3. Package: Built-in schemas

---

## Configuration Commands

### `openspec config`

View and modify global OpenSpec configuration.

```
openspec config <subcommand> [options]
```

**Subcommands:**

| Subcommand | Description |
|------------|-------------|
| `path` | Show config file location |
| `list` | Show all current settings |
| `get <key>` | Get a specific value |
| `set <key> <value>` | Set a value |
| `unset <key>` | Remove a key |
| `reset` | Reset to defaults |
| `edit` | Open in `$EDITOR` |
| `profile [preset]` | Configure workflow profile interactively or via preset |

**Examples:**

```bash
# Show config file path
openspec config path

# List all settings
openspec config list

# Get a specific value
openspec config get telemetry.enabled

# Set a value (disable anonymous usage telemetry)
openspec config set telemetry.enabled false

# Set a string value explicitly
openspec config set user.name "My Name" --string

# Remove a custom setting
openspec config unset user.name

# Set a machine-level default store (fallback root when no --store,
# local root, or project store: pointer resolves)
openspec config set defaultStore team-plans

# Reset all configuration
openspec config reset --all --yes

# Edit config in your editor
openspec config edit

# Configure profile with action-based wizard
openspec config profile

# Fast preset: switch workflows to core (keeps delivery mode)
openspec config profile core
```

**Telemetry opt-out:** `telemetry.enabled` defaults to on when unset (opt-out model).
Set it to `false` to disable anonymous usage stats and the `openspec update` version check.
Environment variables take precedence over config: `OPENSPEC_TELEMETRY=0`, `DO_NOT_TRACK=1`,
and a truthy `CI` value (e.g. `true`/`1`/`yes`) always disable telemetry regardless of the config value.

`openspec config profile` starts with a current-state summary, then lets you choose:
- Change delivery + workflows
- Change delivery only
- Change workflows only
- Keep current settings (exit)

If you keep current settings, no changes are written and no update prompt is shown.
If there are no config changes but the current project files are out of sync with your global profile/delivery, OpenSpec will show a warning and suggest `openspec update`.
Pressing `Ctrl+C` also cancels the flow cleanly (no stack trace) and exits with code `130`.
In the workflow checklist, `[x]` means the workflow is selected in global config. To apply those selections to project files, run `openspec update` (or choose `Apply changes to this project now?` when prompted inside a project).

**Interactive examples:**

```bash
# Delivery-only update
openspec config profile
# choose: Change delivery only
# choose delivery: Skills only

# Workflows-only update
openspec config profile
# choose: Change workflows only
# toggle workflows in the checklist, then confirm
```

---

## Utility Commands

### `openspec completion`

Manage shell completions for the OpenSpec CLI.

```
openspec completion <subcommand> [shell]
```

**Subcommands:**

| Subcommand | Description |
|------------|-------------|
| `generate [shell]` | Output completion script to stdout |
| `install [shell]` | Install completion for your shell |
| `uninstall [shell]` | Remove installed completions |

**Supported shells:** `bash`, `zsh`, `fish`, `powershell`

**Examples:**

```bash
# Install completions (auto-detects shell)
openspec completion install

# Install for specific shell
openspec completion install zsh

# Generate script for manual installation (bash)
openspec completion generate bash > ~/.bash_completion.d/openspec

# Uninstall
openspec completion uninstall
```

**Windows (PowerShell):** Install completions for the current PowerShell host:

```powershell
$env:PROFILE = $PROFILE
openspec completion install powershell
. $PROFILE
```

`$env:PROFILE` tells OpenSpec which profile to configure in this session. The
installer creates missing profile directories and adds a managed block that loads
`OpenSpecCompletion.ps1`. Reloading the profile enables completions immediately.

To uninstall from the current host, run:

```powershell
$env:PROFILE = $PROFILE
openspec completion uninstall powershell
```

Restart PowerShell after uninstalling to clear completions from the current session.

Completions are opt-in. The CLI mentions them once, on stderr, the first time you
run a command in an interactive terminal, and never again — it also stays quiet
if you already have completions installed. Set `OPENSPEC_NO_COMPLETIONS=1` to
suppress that tip entirely.

---

## Exit Codes

| Code | Meaning |
|------|---------|
| `0` | Success |
| `1` | Error (validation failure, missing files, etc.) |

---

## Environment Variables

| Variable | Description |
|----------|-------------|
| `OPENSPEC_TELEMETRY` | Set to `0` to disable telemetry and the `openspec update` version check (overrides `telemetry.enabled` in global config) |
| `DO_NOT_TRACK` | Set to `1` to disable telemetry and the `openspec update` version check (standard DNT signal; overrides config) |
| `OPENSPEC_CONCURRENCY` | Default concurrency for bulk validation (default: 6) |
| `EDITOR` or `VISUAL` | Editor for `openspec config edit` |
| `NO_COLOR` | Disable color output when set |
| `OPENSPEC_NO_ANIMATION` | Disable the `openspec init` welcome animation when set |
| `OPENSPEC_NO_COMPLETIONS` | Set to `1` to suppress the one-time tip about shell completions |
| `OPENSPEC_NO_UPDATE_CHECK` | Disable the `openspec update` check for a newer published CLI when set (any value, including empty). Also skipped when `CI` is set (unless `false`/`0`/`no`/`off`) or `NODE_ENV=test` |
| `npm_config_registry` | Registry the `openspec update` version check asks. Must be an `http(s)` URL or it falls back to `https://registry.npmjs.org`. No `.npmrc` file is read |

---

## Related Documentation

- [Commands](commands.md) - AI slash commands (`/opsx:propose`, `/opsx:apply`, etc.)
- [Workflows](workflows.md) - Common patterns and when to use each command
- [Customization](customization.md) - Create custom schemas and templates
- [Getting Started](getting-started.md) - First-time setup guide
