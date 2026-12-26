# CLI

> The `tspec` terminal commands.

<!-- Installing, updating, and uninstalling the CLI itself live in installation.md. -->

## Commands

**Set up**

| Command | What it does |
|---|---|
| [`tspec init`](#openspec-init) | Initialize OpenSpec in a project. |
| [`tspec update`](#openspec-update) | Update OpenSpec's installed instruction files. |
| [`openspec config`](#openspec-config) | View and change global configuration. |

**Changes and specs**

| Command | What it does |
|---|---|
| [`tspec change`](#change) | Create, list, show, validate, and quick-create changes (`change new`, `change list`, `change show`, `change validate`, `change quick`). |
| [`tspec spec`](#spec) | List, show, validate, search, and diff specifications (`spec list`, `spec show`, `spec validate`, `spec search`, `spec diff`). |
| [`tspec archive`](#openspec-archive) | Move a completed change to the archive and update the main specs. |
| [`tspec fsm`](#tspec-fsm) | List and inspect state machines under `fsms/`. |
| [`tspec automation`](#tspec-automation) | List and inspect automation definitions under `automations/`. |

**Workflows and schemas**

Your agent runs most of these during the workflow.

| Command | What it does |
|---|---|
| [`tspec change new`](#tspec-change-new) | Create a new change directory. |
| [`tspec status`](#openspec-status) | Artifact completion status for one or every active change. |
| [`tspec instructions`](#openspec-instructions) | Instructions for creating an artifact, applying, or archiving. |
| [`tspec templates`](#openspec-templates) | Resolved template paths for a schema's artifacts. |
| [`tspec schemas`](#openspec-schemas) | List available workflow schemas. |
| [`openspec schema`](#openspec-schema) | Inspect, fork, or create a schema (experimental). |

**Org tasks**

| Command | What it does |
|---|---|
| [`openspec task`](#openspec-task) | Read, start, edit, evidence, and batch-close the leaf tasks of an Org change. |

**Multi-repo (beta)**

| Command | What it does |
|---|---|
| [`tspec doctor`](#openspec-doctor) | Report relationship health and working context for the resolved torcho-spec root. |

**Utilities**

| Command | What it does |
|---|---|
| [`tspec version`](#openspec-version) | Report the installed version and optionally check for an update. |
| [`tspec install`](#openspec-install) | Install the standalone `tspec`, which runs without Node.js. |

Every command takes `-h, --help`. The bare `openspec` command also takes:

- `-V, --version`: print the CLI version.
- `--no-color`: disable colored output.

## Choosing the OpenSpec root

A command that reads or writes OpenSpec files resolves a root first. `-C <dir>`, long form `--cwd <dir>`, picks the directory that search starts from.

```bash
tspec change list -C ../checkout-api                              # another checkout's changes
tspec task next --change add-rate-limit -C ../checkout-api  # work in that change
```

| Fact | Contract |
|---|---|
| Option | `-C <dir>` and `--cwd <dir>` are one option; both resolve the same root. |
| Default start directory | The process working directory. |
| Search | The nearest ancestor of the start directory that holds a qualifying `tspec/` root. The start directory can be a subdirectory deep inside that root. |
| Missing value or not a directory | Exits 1 with `The --cwd path is not an existing directory: <dir>` and `Fix: Rerun with -C <existing-directory>.` No OpenSpec file is read. |
| No root above the start directory | With no `--store`, no `store:` pointer, and no global default store to fall back on, exits 1 with `No OpenSpec root found from <dir>.` and `Fix: Run tspec init to create a root here.` When registered stores exist, the message lists them and the fix is `--store <id>` instead. With `-C`, the start directory is never accepted as an implicit root. |
| Store resolution | Unchanged. `--store <id>`, a project `store:` pointer, and the global default store keep their precedence, evaluated against the root the search finds. |
| Without the option | Behavior is unchanged: the search starts at the working directory, and the commands that accept an implicit root still do. |
| Reported root | `--json` puts the resolved root in `root`: `path` is that root's directory and `source` is `nearest`, `declared`, `store`, `global_default`, or `implicit`. |

`-C` is declared per command, not as a global option. It is offered on `list`, `show`, `view`, `validate`, `sync`, `archive`, `status`, `instructions`, `schemas`, `change new`, `context`, `doctor`, `graph`, and every `openspec task` subcommand. Commands that resolve no root, such as `init`, `update`, `completion`, `version`, `store`, `config`, and `schema`, do not accept it.

**Exit codes**

- `0`: the command ran against the root it resolved.
- `1`: the start directory is missing, is not a directory, or has no OpenSpec root above it.

## tspec init

Initializes OpenSpec in a project.

```bash
tspec init                        # current directory, interactive tool picker
tspec init --tools claude,cursor  # set up specific tools, no prompts
tspec init --tools none           # openspec/ structure only, no tool files
```

With no `--tools`, init prompts you to pick tools in an interactive terminal. Outside one, it sets up the tools it detects in the project. With none detected it exits 1 and lists the valid ids, unless the [global skills](../start/setup.md#install-the-skills-once-for-every-project) are installed: then the project uses those.

**Store-only repositories**

When `tspec/config.yaml` contains a `store:` line and the repo has no local specs or changes, run init from the repository root:

```bash
# install Claude Code integration files in the code repo
tspec init --scope project --tools claude
```

- **Integration files**: written in the code repo.
- **`tspec/config.yaml`**: preserved byte-for-byte.
- **`tspec/specs/` and `tspec/changes/`**: not created in the code repo.

Running init from a subdirectory exits 1 and tells you to run it from the repository root. `--language` also exits 1 because the language belongs in the external store's config. Run init in the store root or edit that config directly.

**Arguments**

| Argument | What it is |
|---|---|
| `path` | The project directory to initialize. Default: current directory. Created if missing. |

**Options**

| Flag | Effect |
|---|---|
| `--tools <tools>` | Comma-separated tool ids, `all`, or `none`. Skips the picker. Ids are listed in [Supported tools](supported-tools.md). |
| `--language <language>` | Add a language instruction to a new project config. Rejected when the repo's `store:` line points to an external store. |
| `--profile <profile>` | Override the global config profile for this run: `core` (the standard workflow set) or `custom` (the workflows saved in global config). |
| `--no-animation` | Show a static welcome screen instead of the animated one. |
| `--copilot-cloud`, `--no-copilot-cloud` | Write, or don't write, the files GitHub's hosted Copilot agent needs. They need the skills in the project. See [GitHub Copilot](supported-tools.md#github-copilot). |
| `--scope <scope>` | Install skills for this machine (`global`) or commit them with the repo (`project`). |

Without `--scope`, existing repo skills stay in the project. `--scope global` in such a repo installs the skills on your machine and removes the repo copies without asking. For new setups, `--scope` takes precedence over `TSPEC_SKILLS_SCOPE`, then the machine’s `skillsScope` setting. The default is global unless a requested tool needs project scope or you request hosted Copilot.

**Output**

With the skills in the project (`--scope project`), OpenSpec writes them once, to `.agents/skills/`. Tools that need them get links in their own folder. Windows uses copies.

```
▌ OpenSpec structure created
✔ Setup complete for Claude Code

OpenSpec Setup Complete

Created: Claude Code
7 skills in .agents/skills/ (also in .claude/skills/)
Config: tspec/config.yaml (schema: spec-driven)

Getting started:
  Start your first change: /openspec-propose "your idea"
```

With the skills on this machine, the summary line reads `7 skills in ~/.agents/skills/ for every project on this machine` and the project holds only `tspec/`.

`--tools none` creates only the `tspec/` folder and sets up no tool. On an already-initialized project, init rewrites the installed files in place and the summary reads `Refreshed: Claude Code` with `Config: tspec/config.yaml (exists)`.

**Exit codes**

- `0`: setup completed.
- `1`: invalid `--tools`, `--profile` or `--scope` value (or `TSPEC_SKILLS_SCOPE`), a non-interactive run with no tools detected and no `--tools`, a global install that failed or that none of the selected tools can use, or an invalid store-only invocation.

## tspec update

Updates OpenSpec's installed instruction files.

```bash
tspec update             # refresh tools whose files are older than the CLI
tspec update --force     # rewrite files even when they're current
tspec update --dry-run   # list what an update would change, and change nothing
```

Run update in a terminal to switch an existing project to global skills. Enter keeps the project skills. After the maintainer commits the removals, teammates run update in their checkouts to set up their tools. Runs without a terminal keep the current scope.

Update refreshes the installed instructions from the running CLI, including after a downgrade. A pending global refresh appears as a note in the dry-run plan. Set `TSPEC_NO_UPDATE_CHECK=1` to skip the CLI upgrade offer.

**Arguments**

| Argument | What it is |
|---|---|
| `path` | The project directory to update. Default: current directory. |

**Options**

| Flag | Effect |
|---|---|
| `--force` | Rewrite every configured tool's files even when they're up to date. |
| `--dry-run` | Report every file the update would add, change, or delete, and write nothing. No CLI upgrade check, no prompts. Combine with `--force` to preview a forced update. |
| `--json` | With `--dry-run`, print the plan as JSON. Without `--dry-run` it exits 1. |

**Previewing an update**

`--dry-run` plans the update a non-interactive run would make: the same code path, with every write and delete recorded instead of performed. Every file the real update would touch is listed, including:

- syncing the GitHub Copilot cloud agent files.

```bash
tspec update --dry-run
```

```
2 file(s) would change:
  update  .agents/skills/openspec-propose/SKILL.md  (openspec)
  add     ~/.config/tspec/config.json  (openspec)
```

`--dry-run --json` prints the same plan as one JSON document:

```json
{
  "changes": [
    { "path": ".agents/skills/openspec-propose/SKILL.md", "action": "update", "tool": "openspec" },
    { "path": "~/.config/tspec/config.json", "action": "add", "tool": "openspec" }
  ],
  "notes": [],
  "failures": []
}
```

| Field | What it holds |
|---|---|
| `changes[].path` | Project-relative path. A file outside the project, such as a global skill or the global config, is shown from your home directory as `~/...`, or as an absolute path when it is outside home too. |
| `changes[].action` | `add`, `update`, or `delete`. A file whose new bytes match the old ones is not listed. |
| `changes[].tool` | The configured tool the file belongs to, such as `claude`. Files that belong to no one tool are `openspec`: the shared skills in `.agents/skills/` and the global config. |
| `notes[]` | `{ code, message }` for a step a terminal user would be asked about or warned of. Empty for an ordinary refresh. |
| `failures[]` | `{ tool, error }` for each tool the real update would fail on, including a write it cannot make: a directory where a file belongs, a file where a directory belongs, or a file or folder without write permission. For that tool, `changes` stops where the real update stops; the other tools are still planned. Failures the disk only reports while writing, such as running out of space, cannot be foreseen. |

A failure before planning, such as no OpenSpec directory, still prints exactly one JSON document: the empty plan plus a `status` array with `severity`, `code` (`update_error`), and `message`. The exit code is 1.

**Output**

When every tool's files match the CLI version:

```
✓ All 1 tool(s) up to date (v1.7.0)
  Tools: claude

Use --force to refresh files anyway.
```

When a tool's files came from an older CLI (or with `--force`, which prints `Force updating 1 tool(s): claude` instead):

```
Updating 1 tool(s): claude (1.6.0 → 1.7.0)

✔ Updated Claude Code

✓ Updated: Claude Code (v1.7.0)
Tools: Claude Code
```

An update that touches an IDE-based tool, such as Cursor or Kiro, ends with `Restart your IDE to refresh skills.`

In a directory without OpenSpec, update refuses:

```
✖ Error: No OpenSpec directory found. Run 'tspec init' first.
```

**Exit codes**

- `0`: files updated, or everything already up to date.
- `1`: no OpenSpec directory at the path, or the update failed.

## openspec config

Views and changes global configuration.

```bash
tspec config list                  # see current settings
tspec config set profile core      # change one value
tspec config profile               # interactive workflow picker
```

| Subcommand | What it does |
|---|---|
| `path` | Print the config file location. |
| `list` | Show all current settings. |
| `get <key>` | Print one value, raw and scriptable. |
| `set <key> <value>` | Set a value, coercing its type. |
| `unset <key>` | Remove a key so its default applies. |
| `reset` | Reset all configuration to defaults. |
| `edit` | Open the config file in `$EDITOR`. |
| `profile [preset]` | Configure which workflows are installed. |

Config is global to your machine, stored as JSON where `config path` points: `$XDG_CONFIG_HOME/tspec/config.json` if set, else `~/.config/tspec/config.json` (macOS, Linux) or `%APPDATA%\tspec\config.json` (Windows).

### tspec config path

```bash
tspec config path
```

```
/Users/you/.config/tspec/config.json
```

### tspec config list

```bash
tspec config list          # readable settings plus profile summary
tspec config list --json   # raw config as JSON
```

**Options**

| Flag | Effect |
|---|---|
| `--json` | Print the config object as JSON. |

**Output**

Each setting, then a profile summary. It marks the profile as explicit or default:

```
profile: core

Profile settings:
  profile: core (default)
  workflows: propose, explore, apply, update, sync, archive (from core profile)
```

### tspec config get

```bash
tspec config get profile
```

**Arguments**

| Argument | What it is |
|---|---|
| `key` | The key to read. Dots reach nested values (`telemetry.enabled`). |

**Output**

The bare value, ready for scripts. Objects print as compact JSON:

```
core
```

**Exit codes**

- `0`: value printed.
- `1`: key has no value, and nothing is printed.

### tspec config set

```bash
tspec config set profile core
tspec config set telemetry.enabled true
```

**Arguments**

| Argument | What it is |
|---|---|
| `key` | The key to write, dotted for nested values. |
| `value` | The new value. `true`/`false` become booleans, numeric strings become numbers. |

**Options**

| Flag | Effect |
|---|---|
| `--string` | Store the value as a string, skipping type coercion. |
| `--allow-unknown` | Permit keys the schema doesn't know. |

**Output**

```
Set telemetry.enabled = true
```

Unknown keys and invalid values fail with exit 1 before anything is saved:

```
Error: Invalid configuration key "bogus.key". Unknown top-level key "bogus".
Use "tspec config list" to see available keys.
Pass --allow-unknown to bypass this check.
```

```
Error: Invalid configuration - profile: Invalid option: expected one of "core"|"custom"
```

If the config file exists but does not hold a JSON object, whether because it is not valid JSON at all or because its root is something else such as `null` or an array, `config set`, `config unset` and `config profile` exit 1 and leave the file unchanged. Fix it with `tspec config edit`, or replace it with `tspec config reset --all`:

```
Error: /home/you/.config/tspec/config.json could not be parsed, so it was left unchanged.
Fix it with "tspec config edit", or reset it with "tspec config reset --all".
```

Until it is fixed, telemetry and the background update check in `tspec update` stay off. An explicit `tspec version --check` still runs.

### tspec config unset

```bash
tspec config unset profile
```

Removes the key so the default applies again. Keys with built-in defaults always count as set, so this reports success even if you never set them:

```
Unset profile (reverted to default)
```

A key with no value at all prints `Key "defaultSchema.nothere" was not set`. Both cases exit 0. A config file that cannot be parsed exits 1 instead, as for `config set`.

### tspec config reset

```bash
tspec config reset --all      # asks for confirmation
tspec config reset --all -y   # no prompt
```

**Options**

| Flag | Effect |
|---|---|
| `--all` | Required. Reset everything. |
| `-y, --yes` | Skip the confirmation prompt. |

**Output**

```
Configuration reset to defaults
```

Without `--all` it exits 1 and prints the usage line.

**Exit codes**

- `0`: reset done, or you answered no at the prompt.
- `1`: `--all` missing.
- `130`: prompt cancelled with Ctrl-C.

### tspec config edit

```bash
tspec config edit
```

Opens the config file in `$EDITOR` (falling back to `$VISUAL`), creating it with defaults first if missing. When the editor closes, the file is validated. Invalid JSON or an invalid config exits 1.

The editor value may carry arguments and quoted paths, for example `code --wait` or `"/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl" -w`. It is split into words without a shell, so `$VAR`, `~` and `;` are passed through literally. An editor that cannot start, or exits non-zero, prints a one-line error and exits 1.

With no editor configured it exits 1:

```
Error: No editor configured
Set the EDITOR or VISUAL environment variable to your preferred editor
Example: export EDITOR=vim
```

### tspec config profile

```bash
tspec config profile        # interactive picker (needs a terminal)
tspec config profile core   # apply the core preset directly
```

**Arguments**

| Argument | What it is |
|---|---|
| `preset` | Optional preset name. Only `core` exists. It selects the core workflows. |

With no preset, an interactive picker shows your current workflows, lets you change them (a checkbox list), prints the diff, and inside an OpenSpec project offers to run `tspec update` for you. Outside a terminal it exits 1:

```
Interactive mode required. Use `tspec config profile core` or set config via environment/flags.
```

**Output**

Changed config doesn't reach projects until they update:

```
Config updated. Run `tspec update` in your projects to apply.
```

**Exit codes**

- `0`: profile saved, or you kept current settings.
- `1`: unknown preset, no terminal, or the offered `tspec update` failed.
- `130`: picker cancelled with Ctrl-C.

## Why
Unauthenticated clients can exhaust the API.

## What Changes
- Add per-client rate limiting to the public API.
```

For a change, `--diff` prints the proposal first, then a `Specifications Changed (diffs)` section. ADDED requirements include their full text. REMOVED requirements retain the authored Reason and Migration. RENAMED requirements show FROM and TO. MODIFIED requirements show a unified diff against the matching main requirement.

If a MODIFIED header matches only after folding case or whitespace, the output includes both the diff and a warning that archive matching is exact. If the main spec or requirement is missing, the output warns and prints the full delta block. A MODIFIED block with no textual difference prints `(no textual changes)`.

A change with `--json` is delta-shaped:

```json
{
  "id": "add-rate-limit",
  "title": "Add rate limiting",
  "deltaCount": 1,
  "deltas": [
    {
      "spec": "api",
      "operation": "ADDED",
      "description": "Add requirement: The API SHALL limit each client to 100 requests per minute.",
      "requirement": {
        "name": "Rate limit",
        "text": "The API SHALL limit each client to 100 requests per minute.",
        "scenarios": [
          {
            "name": "Client exceeds the limit",
            "rawText": "- **WHEN** a client sends its 101st request within a minute\n- **THEN** the API responds 429"
          }
        ]
      },
      ...
    }
  ],
  "root": {
    "path": "/Users/you/projects/my-app",
    "source": "nearest"
  }
}
```

Each requirement carries its `name`, the header text after `Requirement:`. This is the name archive matches MODIFIED, REMOVED and RENAMED entries against. Each scenario carries its `name`, the header text after `Scenario:`. A closing `#` run on either header is not part of the name.

`--json --diff` keeps this top-level shape. A MODIFIED delta gains a `diff` string, a `warning` string, or both. Other operations are unchanged. An empty `diff` string means the main and delta blocks are textually identical.

A spec with `--json` lists its requirements with scenarios. Requirements and scenarios carry the same `name` fields as change JSON:

```json
{
  "id": "api",
  "title": "api",
  "overview": "Public HTTP API behavior.",
  "requirementCount": 1,
  "requirements": [
    {
      "name": "Health endpoint",
      "text": "The API SHALL expose a health endpoint.",
      "scenarios": [
        {
          "name": "Health check succeeds",
          "rawText": "- **WHEN** a client requests GET /health\n- **THEN** the API responds 200"
        }
      ]
    }
  ],
  "metadata": {
    "version": "1.0.0",
    "format": "openspec"
  },
  "root": {
    "path": "/Users/you/projects/my-app",
    "source": "nearest"
  }
}
```

An unknown name suggests near matches: `Unknown item 'does-not-exist'. Did you mean: add-rate-limit, api?`. A name that matches both a change and a spec errors and asks for `--type`.

**Exit codes**

- `0`: item printed.
- `1`: unknown or ambiguous name, no name outside a terminal, an unknown `--req` name, or a delta or main spec cannot be read for `--diff`.

## tspec graph

Prints a one-screen dashboard of specs and changes.

```bash
tspec graph   # project summary in one screen
```

view prints the dashboard once and exits. It reads no keystrokes. Changes group by task progress: Draft (no tasks yet), Active (tasks underway, with a progress bar and percent), Completed (every task checked). Specs list with requirement counts, largest first.

**Options**

| Flag | Effect |
|---|---|
| `--store <id>` | Use a registered store as the OpenSpec root instead of the current project. |

**Output**

[1396 more lines in file. Use offset=601 to continue.]

```
OpenSpec Dashboard

════════════════════════════════════════════════════════════
Summary:
  ● Specifications: 1 specs, 1 requirements
  ● Draft Changes: 1
  ● Active Changes: 0 in progress
  ● Completed Changes: 0

Draft Changes
────────────────────────────────────────────────────────────
  ○ add-rate-limit

Specifications
────────────────────────────────────────────────────────────
  ▪ api                            1 requirement

════════════════════════════════════════════════════════════

Use tspec change list --changes or tspec spec list for detailed views
```

A `Task Progress` summary line appears when any change has tasks underway.

Each active change also shows its schema and artifact states below its task progress bar:

```text
    └─ [spec-driven] proposal✓ specs→ design→ tasks✓
```

| Marker | Artifact state |
|---|---|
| `✓` | Its output exists. An existing tasks artifact is done even when its checklist is unfinished. |
| `→` | It is ready to create. |
| No marker | It is blocked by a missing dependency. |
| `(skipped)` | The change skips it. |

If a workflow cannot be loaded, view prints a warning and keeps that change's task progress visible. Run `tspec status --change <name>` to inspect the workflow separately. After `tspec graph --store <id>`, pass the same `--store <id>` to status.

**Exit codes**

- `0`: dashboard printed.
- `1`: no OpenSpec root found (outside a project, no `--store`).

## change

Create and manage torcho-spec changes.

```bash
tspec change new <name> [--description <text>] [--goal <text>] [--schema <name>] [--json] [--store <id>]
tspec change list [--archived] [--all] [--sort recent|name|priority] [--json]
tspec change show <slug...> [--actions] [--artifacts | --artifact <id,...>] [--json]
tspec change validate [change-name] [--all] [--archived] [--strict] [--no-cache] [--json] [--report full|findings]
tspec change quick <name> [--summary <text>] [--spec <capability>] [--fsm <name>] [--apply] [--json] [--store <id>]
```

`change list --sort` accepts `recent` (default), `name`, or `priority`; any other value exits non-zero listing those three values. With `--sort priority`, `tspec` reads top-level `priority` from each change's `.tspec.yaml` (`high`, `normal`, or `low`; omitted counts as `normal`), breaks ties by change name ascending without consulting modification times, emits `priority` in `--json` only when declared, and exits non-zero without partial table or JSON output if any listed change declares an invalid `priority`. Default `recent` and `name` neither read nor emit `priority`. `tspec change validate` reports invalid change-level `priority` as an `ERROR` on `.tspec.yaml` while leaving `status`, `instructions`, and `archive` unaffected. Minimum CLI version for priority support: `0.1.0`; older CLI versions were not tested and may silently ignore priority declarations without error.

`change show <slug...>` prints state, leaf progress, startable count, visible upstream dependencies (`DEPENDENCIES`), and visible task issues (`TASK ISSUES`) in input order without proposal summaries, section headings, artifact bodies, or default next-step hints. Add `--actions` to list legal lifecycle actions on demand, or `--artifacts` / `--artifact <id,...>` (mutually exclusive) to inspect visible artifact statuses and capability/FSM names without file paths or contents. Use READ to inspect proposal or artifact bodies. Retired `--section`, `--full`, and `--diff` flags are rejected as unknown options (`--diff` prints a migration hint to `tspec spec diff <capability> --change <slug>`). `change validate --no-cache` replaces the removed `change validate --full` option: it bypasses the incremental validation cache and re-runs all applicable checkers while keeping default cached runs and `--report full|findings` unchanged.

## spec

Manage specifications.

```bash
tspec spec list [--json] [--long]
tspec spec show <spec-id> [--json] [--req <name>]
tspec spec validate [spec-id] [--all] [--strict] [--json] [--report full|findings]
tspec spec search <query> [--json]
tspec spec diff <capability> --change <id> [--json] [--store <id>]
```

`spec show <spec-id>` prints the requirement catalog by default; add `--req <name>` to expand one requirement and its scenarios. `spec diff <capability> --change <id>` compares only `<capability>` between the change delta spec and the main spec (`ADDED`, `REMOVED`, `RENAMED`, `MODIFIED`) without modifying files or echoing other capabilities or Git history. `spec validate` always checks all selected specs directly without an incremental cache: the unused `--full` option was removed, and `--no-cache` is rejected as an unknown option.

## tspec archive

Moves a completed change to the archive and updates the main specs.

```bash
tspec archive add-rate-limit -y                # archive one change, merge its deltas
tspec archive add-rate-limit -y --skip-specs   # archive without touching the specs
```

With no name, archive prompts you to pick a change. Outside an interactive terminal it exits 1 and prints the rerun command instead.

**Arguments**

| Argument | What it is |
|---|---|
| `change-name` | The change to archive, by folder name (`add-rate-limit`). |

**Options**

| Flag | Effect |
|---|---|
| `-y, --yes` | Answer yes to every confirmation: spec updates, incomplete tasks, skipped validation. |
| `--skip-specs` | Archive without touching the main specs (infrastructure, tooling, or doc-only changes). |
| `--no-validate` | Skip validation. Archive asks you to confirm first, and `-y` answers it. |
| `--json` | Print a structured result instead of text. Needs `--yes` to confirm spec updates. |
| `--store <id>` | Use a registered store as the OpenSpec root instead of the current project. |

**Output**

A successful run reports task status, previews the spec updates, applies them, and names the archive folder:

```
Task status: ✓ Complete

Specs to update:
  api: update
Applying changes to tspec/specs/api/spec.md:
  + 1 added
Totals: + 1, ~ 0, - 0, → 0
Specs updated successfully.
Change 'add-rate-limit' archived as '2026-08-11-add-rate-limit'.
```

The change folder moves whole to `tspec/changes/archive/2026-08-11-add-rate-limit/`, today's date prefixed to its name. Each delta merges into its main spec: the ADDED requirement above was appended to `tspec/specs/api/spec.md`. Without `-y`, archive shows the preview and asks before updating. Declining still archives the change and leaves the specs alone.

With `--json --yes`:

```json
{
  "archive": {
    "change": "add-rate-limit",
    "archivedAs": "2026-08-11-add-rate-limit",
    "path": "/Users/you/projects/my-app/tspec/changes/archive/2026-08-11-add-rate-limit",
    "specsUpdated": true,
    "totals": {
      "added": 1,
      "modified": 0,
      "removed": 0,
      "renamed": 0
    }
  },
  "root": {
    "path": "/Users/you/projects/my-app",
    "source": "nearest"
  }
}
```

Archive runs full fallback validation first — for Org changes, specs, optional `fsms/<slug>.mmd`, and the `tasks.org` graph are always read directly from disk, bypassing incremental validation caches — and refuses a change that fails:

```
Validation errors in change delta specs:
  ✗ ADDED "Rate limiting" must include at least one scenario

Validation failed. Please fix the errors before archiving.
To skip validation (not recommended), use --no-validate flag.
```

**FSM promotion and delta merge**

Each `fsms/<slug>.mmd` describes one machine. Its header must match the filename, for example `%% tspec-fsm: mode=full slug=barrier lifecycle=persistent`. A `mode=delta` file uses the same slug and lifecycle as its baseline. Archive merges the delta into `tspec/fsms/<slug>.mmd`, removes the delta section markers, and reports `{ slug, path, updated }` entries in `archive.fsmsPromoted` with `--json`. If a spec mutation or final archive move fails, promoted files are rolled back alongside the specs. The old `target` header field is rejected.

Incomplete tasks warn but don't block. Interactively archive asks whether to continue, and `-y` continues on its own:

```
Task status: 1/2 tasks
Warning: 1 incomplete task(s) found. Continuing due to --yes flag.
```

**Exit codes**

- `0`: the change was archived, with or without spec updates.
- `1`: validation failed, the change name is unknown, or a confirmation was needed and no answer could be read.

## tspec change new

Creates a new change directory.

```bash
tspec change new add-caching                                # metadata only
tspec change new add-search --goal "Users can search docs"  # record a goal
```

`change new <name>` creates `tspec/changes/<name>/` containing a single [`.openspec.yaml` metadata file](configuration/change-metadata.md):

```yaml
schema: spec-driven
created: 2026-08-11
```

Artifacts (proposal, specs, design, tasks) aren't scaffolded here. You write them later, and `tspec status` tells you which one is next.

**Arguments**

| Argument | What it is |
|---|---|
| `name` | Folder name for the change (`add-caching`). |

**Options**

| Flag | Effect |
|---|---|
| `--description <text>` | Also create a `README.md` in the change directory with this text. |
| `--goal <text>` | Store a `goal:` line in `.openspec.yaml`. |
| `--schema <name>` | Workflow schema for the change. Default: `spec-driven-org` (built-in default; `spec-driven` also ships for Markdown artifacts). |
| `--json` | Print the created change as JSON instead of text. |
| `--store <id>` | Use a registered store as the OpenSpec root instead of the current project. |

**Output**

```
Created change 'add-caching' at tspec/changes/add-caching/
Schema: spec-driven
Next: tspec status --change add-caching

[1511 more lines in file. Use offset=1201 to continue.]
```

When no `tspec/` directory was found, `change new` creates one where you are and says so:

```
Created change 'add-caching' at tspec/changes/add-caching/
Schema: spec-driven
Next: tspec status --change add-caching

Note: no OpenSpec root was found here, so one was created at openspec/.
Run `tspec init` to finish setting this project up, or delete that directory if you meant a different project.
```

The notice goes to stdout with the rest of the human output, and never appears with `--json`.

With `--json`, in a project that already has `tspec/`:

```json
{
  "change": {
    "id": "add-caching",
    "path": "/Users/you/projects/my-app/tspec/changes/add-caching",
    "metadataPath": "/Users/you/projects/my-app/tspec/changes/add-caching/.openspec.yaml",
    "schema": "spec-driven"
  },
  "root": {
    "path": "/Users/you/projects/my-app",
    "source": "nearest"
  }
}
```

When no `tspec/` directory was found and `change new` created one, the JSON has the same shape. `root.path` is the directory you ran it from, and `root.source` reads `implicit`:

```json
"root": {
  "path": "/Users/you/projects/my-app",
  "source": "implicit"
}
```

**Exit codes**

- `0`: change created.
- `1`: the change already exists, or the schema is unknown.

## tspec task create

Creates one Org task in a change's `tasks.org`, either at the next free position or next to an existing task.

The change must use the Org workflow (`spec-driven-org`), where tasks live in `tasks.org`. A change on a markdown schema exits 1 with `Change '<id>' uses schema '<schema>' and does not use the Org workflow.`

```bash
tspec task create --change add-rate-limit --id 2.3 \
  --title "Return 429" --criteria "Burst traffic is rejected with Retry-After."
tspec task create --change add-rate-limit \
  --after id:5f1c9d2e-7a4b-4c1d-8e2f-3a4b5c6d7e8f \
  --title "Log rejected bursts" --criteria "Each rejected burst is logged with its client id."
```

**Options**

| Flag | Effect |
|---|---|
| `--change <id>` | Change that owns `tasks.org`. Required. |
| `--id <position>` | Next free position (`1`, `2.3`). Refused when occupied, when the parent is missing, and when it skips a sibling. Mutually exclusive with `--after` and `--before`. |
| `--after <selector>` | Insert as the next sibling after the selector, past the end of its subtree. |
| `--before <selector>` | Insert as the previous sibling before the selector. |
| `--title <text>` | Task title. Required. |
| `--description <text>` | Description body. |
| `--criteria <text>` | Acceptance criteria body. |
| `--depends-on <ids>` | Comma-separated dependency task selectors. |
| `--files <patterns>` | Optional comma-separated coarse write scope (repository-relative directory or module range; exact files are not required). |
| `--resources <names>` | Comma-separated exclusive resource names. |
| `--driver <name>` | Preferred dispatch driver. |
| `--priority <level>` | Optional leaf `:PRIORITY:` (`high`, `normal`, or `low`; omitted defaults to `normal`). |
| `--preview` | Print the summary, `previewHash`, and diff without writing. |
| `--preview-hash <hash>` | Write only when the hash still matches the current file and parameters. |
| `-C, --cwd <dir>` | Start [root discovery](#choosing-the-openspec-root) from this directory. |
| `--store <id>` | Use a registered store as the OpenSpec root. |
| `--json` | Print the result as JSON. |

Pass exactly one of `--id`, `--after`, or `--before`.

**Anchor selectors**

An anchor accepts a task selector in one of two forms:

| Form | Example | Stable |
|---|---|---|
| Position | `7.3` | No. Positions are recomputed from document order, so every later sibling shifts on insert. |
| Native id | `id:5f1c9d2e-7a4b-4c1d-8e2f-3a4b5c6d7e8f` | Yes. The id lives in the task's `:ID:` property and does not change. |

`--after` inserts past the anchor's whole subtree, `--before` inserts ahead of the anchor's first line. The new task becomes the anchor's sibling, so the anchor decides the parent and the level. Later same-level tasks take the next number; their `:ID:` and `DEPENDS_ON` values stay as they were.

A position anchor follows the same rule as every write by position: preview, then write with the returned hash. Without that pair, create exits 1 and writes nothing:

```text
✖ Error: Writing by task position requires --preview and a matching --preview-hash. Use id:<org-id> for a stable selector.
```

```bash
tspec task create --change add-rate-limit --before 2 \
  --title "Log rejected bursts" --criteria "Each rejected burst is logged with its client id." --preview
tspec task create --change add-rate-limit --before 2 \
  --title "Log rejected bursts" --criteria "Each rejected burst is logged with its client id." \
  --preview-hash c803f93dd382924128457708d8a4d2e9f54d17cf4b26f2e2a5a65e63931dfc73@77ebb224db5f5cea37f59d29b9ff31ee
```

An `id:<org-id>` anchor needs neither flag, because it names the task rather than its current number.

**Output**

```text
Created task at '3'
```

With `--preview`, the same summary prints first, then the hash and the diff:

```text
Created task at '2'
Preview hash: c803f93dd382924128457708d8a4d2e9f54d17cf4b26f2e2a5a65e63931dfc73@77ebb224db5f5cea37f59d29b9ff31ee

--- a/tasks.org
+++ b/tasks.org
@@ line 19 @@
  :ID: 33333333-3333-4333-8333-333333333333
  :END:
+ * TODO Log rejected bursts
+ :PROPERTIES:
+ :ID: fdfd0935-09a5-42c3-9b7c-99b6de202ddd
+ :END:
+ ** Acceptance Criteria
+ Each rejected burst is logged with its client id.
  * TODO Ship search
  :PROPERTIES:
```

With `--json`, the payload carries `previewHash`, `snapshotHash`, `applied`, `summary`, `details`, and `root`. `details` holds the new task's `position` and `orgId`, the anchor it was placed against, and `positionChanges` listing every task whose number moved.

**DONE parents**

Create writes the child and changes a DONE parent's title line back to DOING in the same write. The summary names the parent, its position, and its id:

```text
Created task at '1.3'. Reopened parent task '1' (:ID: 11111111-1111-4111-8111-111111111111) from DONE to DOING.
```

`--preview` prints that sentence in its summary and shows the `DONE` to `DOING` title change in the diff. `--json` adds `details.reopenedParents`:

```json
"details": {
  "position": "1.3",
  "parentPosition": "1",
  "reopenedParents": [
    {
      "orgId": "11111111-1111-4111-8111-111111111111",
      "position": "1",
      "from": "DONE",
      "to": "DOING"
    }
  ]
}
```

Only the parent's title line changes. Its acceptance criteria, evidence, and other content stay byte for byte, and no reopen evidence entry is added. A CANCELLED parent still refuses the create with `parent_closed`, and the message gives both ways out: reopen the parent, or attach the new task under the next open parent.

**Failures**

| Situation | Result |
|---|---|
| `--id` together with `--after` or `--before`, or `--after` together with `--before` | Exits 1 with `conflicting_position`; `tasks.org` is untouched. |
| None of `--id`, `--after`, `--before` | Exits 1 with `missing_position`. |
| Position anchor without `--preview` and a matching `--preview-hash` | Exits 1 with `position_preview_required`. |
| A `--preview-hash` from an older preview | Exits 1 with `preview_hash_mismatch`; re-run `--preview` for a fresh hash. |
| The insert leaves a task depending on one that now appears later in the document | Exits 1 with `dependency_conflict`, naming both tasks. |
| The anchor sits under a CANCELLED parent | Exits 1 with `parent_closed` and the two fixes above. |

**Exit codes**

- `0`: the task was created, or a preview printed.
- `1`: a placement, anchor, hash, or dependency rule refused the write.

## tspec status

Reports artifact completion status for one change or every active change.

```bash
tspec status --change add-rate-limit          # checklist view
tspec status --change add-rate-limit --json   # structured report
tspec status --all                            # every active change
tspec status --all --json                     # one batch report
```

When active changes exist, use exactly one of `--change` or `--all`. Without either, status exits 1 and lists the available changes, even when only one exists:

```text
✖ Error: Missing required option --change (or --all for every active change). Available changes:
  add-rate-limit
```

When the project has no active changes, status prints `No active changes. Create one with: tspec change new <name>` and exits 0 even without either flag. With `--all --json`, the same empty state is `{ "changes": [], "message": "No active changes.", "root": ... }`.

**Options**

| Flag | Effect |
|---|---|
| `--change <id>` | The change to report on, by folder name. |
| `--all` | Report every active change, sorted by name. Can't be combined with `--change`. |
| `--schema <name>` | Override the schema auto-detected from `tspec/config.yaml`. An unknown name is an error. |
| `--json` | Print a structured report instead of text. |
| `--store <id>` | Use a registered store as the OpenSpec root instead of the current project. |

**Output**

A checklist of the schema's artifacts: `[x]` done, `[ ]` ready to write, `[-]` blocked until the artifacts it depends on exist.

```
Change: add-rate-limit
Schema: spec-driven
Change root: /Users/you/projects/my-app/tspec/changes/add-rate-limit
Progress: 2/4 artifacts complete

[x] proposal
[x] specs
[ ] design
[-] tasks (blocked by: design)

Next: tspec instructions design --change "add-rate-limit" --json
```

The `Next:` line names the one command that moves the change forward, so `tspec status` is enough to pick a change back up in a fresh session. It names the next ready artifact while planning is unfinished, and `tspec instructions apply` once every planning artifact exists:

```
[x] proposal
[x] specs
[x] design
[x] tasks

All planning artifacts complete!
Next: tspec instructions apply --change "add-rate-limit" --json
```

It carries `--store <id>` whenever the resolved root is a store, and names the same command as the JSON `nextSteps` sentence.

`--json` adds per-artifact dependencies, resolved file paths, and a suggested next step. Trimmed:

```json
{
  "changeName": "add-rate-limit",
  "schemaName": "spec-driven",
  "isComplete": false,
  "nextSteps": [
    "Run tspec instructions design --change \"add-rate-limit\" --json before writing that artifact."
  ],
  "artifacts": [
    {
      "id": "proposal",
      "outputPath": "proposal.md",
      "status": "done",
      "requires": []
    },
    {
      "id": "design",
      "outputPath": "design.md",
      "status": "ready",
      "requires": [
        "proposal"
      ]
    },
    {
      "id": "tasks",
      "outputPath": "tasks.md",
      "status": "blocked",
      "requires": [
        "specs",
        "design"
      ],
      "missingDeps": [
        "design"
      ]
    }
  ]
}
```

With `--all --json`, `changes` contains the same status object for each change, without a per-change `root`. The selected root appears once on the envelope. This example trims the per-change status fields shown above:

```json
{
  "changes": [
    {
      "changeName": "add-rate-limit",
      "schemaName": "spec-driven",
      "artifacts": []
    }
  ],
  "root": {
    "path": "/Users/you/projects/my-app",
    "source": "nearest"
  }
}
```

If one change can't load, the batch continues. Its entry contains `changeName` and a `status` diagnostic while the other entries remain available. The command exits 1, including in JSON mode, so CI doesn't accept an incomplete report as successful. JSON output remains one parseable document.

**Exit codes**

- `0`: every requested status printed; an empty `--all` report also exits 0.
- `1`: a requested change failed to load, `--change` or `--all` is missing, the two flags were combined, the change doesn't exist, or the schema override is unknown.

## tspec instructions

Prints instructions for creating an artifact, applying, or archiving. Your agent runs this during the workflow to fetch the instruction text for its next step.

```bash
tspec instructions proposal --change add-rate-limit   # how to write one artifact
tspec instructions apply --change add-rate-limit      # how to implement the change
tspec instructions archive --change add-rate-limit    # inputs for archiving
```

**Arguments**

| Argument | What it is |
|---|---|
| `artifact` | An artifact id from the schema (`proposal`, `specs`, `design`, `tasks` in `spec-driven`), or the reserved words `apply` and `archive`. |

**Options**

| Flag | Effect |
|---|---|
| `--change <id>` | The change to generate instructions for. Required. |
| `--schema <name>` | Override the schema. Auto-detected from `config.yaml` otherwise. |
| `--detail <key>` | Read one detail key from the artifact, apply, or archive instruction result. |
| `--json` | Print a structured object instead of text. |
| `--store <id>` | Use a registered store as the OpenSpec root instead of the current project. |

**Output**

By default text mode prints only a one-line `description` for artifact, `apply`, and `archive` surfaces (no query path, rules, template, context, or role contract). `--json` returns only `{ "key": "...", "description": "..." }`. Use `--detail <key>` to read one workflow field or `tspec instructions <key> --content` to read one semantic Instruction page.

The artifact surface accepts `description`, `instruction`, `syntaxHint`, `context`, `rules`, `template`, `dependencies`, `unlocks`, and `references`. The apply surface accepts `instruction`, `tasks`, `contextFiles`, `progress`, `next`, `missingArtifacts`, `missingPrerequisites`, `warnings`, `references`, `context`, `operationGuidance`, and `roleContract`. The archive surface accepts `context`, `operationGuidance`, and `next`.

With `--json`, each default surface returns one compact object:

```json
{
  "key": "proposal",
  "description": "Initial proposal for human review of intent, scope, permission requests, and acceptance"
}
```

`--detail instruction --json` returns only `changeName`, `artifactId`, `schemaName`, `detail`, and `root`, where `detail` is `{ "key": "instruction", "value": ... }`.

The Markdown Instruction pages use a separate surface: `tspec instructions <key>` prints the page description, `--content` prints only that page body, and bare or `--list` lists visible direct children. Unknown or hidden keys return `unknown_instruction_key`.

`--detail tasks` on the apply surface returns the task list described below.

Each `tasks` entry carries `id`, `description`, `done`, `sourcePath`, and `line`. `sourcePath` is the absolute path to the tracked file that supplied the task. `line` is the task checkbox's one-based line number in that file. `description` is the task's full text: a task wrapped onto several lines comes back as one line, with a trailing `\` line break removed.

`taskTrackingConfigured` is always a boolean: `true` when the schema sets a non-null [`apply.tracks`](schemas/schema-yaml.md#tracks), even if no file matches, and `false` otherwise. If a matched tracking file cannot be read, `unavailableTrackingFiles` contains its absolute `path` and error `reason`. This field is omitted when every matched file is readable. Readable files still contribute to `tasks` and `progress`, but `state` cannot be `all_done` until every matched file is read.

**Exit codes**

- `0`: instructions printed.
- `1`: unknown artifact, unknown change, unknown schema, or missing `--change`. Each error lists the valid values.

## tspec templates

Prints the resolved template paths for a schema's artifacts.

```bash
tspec templates          # default schema: spec-driven-org
tspec templates --json   # map of artifact ids to paths
```

**Options**

| Flag | Effect |
|---|---|
| `--schema <name>` | Schema to resolve. Default: `spec-driven-org`. |
| `--json` | Print a JSON map of artifact ids to template paths. |

**Output**

```
Schema: spec-driven
Source: package

proposal:
  /usr/local/lib/node_modules/torcho-spec/schemas/spec-driven/templates/proposal.md
specs:
  /usr/local/lib/node_modules/torcho-spec/schemas/spec-driven/templates/spec.md
design:
  /usr/local/lib/node_modules/torcho-spec/schemas/spec-driven/templates/design.md
tasks:
  /usr/local/lib/node_modules/torcho-spec/schemas/spec-driven/templates/tasks.md
```

`Source` names where the schema resolved from: `project` (`tspec/schemas/` in your project), `user` (a global override), or `package` (built into the CLI). Project wins over user, user over package.

```json
{
  "proposal": {
    "path": "/usr/local/lib/node_modules/torcho-spec/schemas/spec-driven/templates/proposal.md",
    "source": "package"
  },
  "specs": {
    "path": "/usr/local/lib/node_modules/torcho-spec/schemas/spec-driven/templates/spec.md",
    "source": "package"
  },
  "design": {
    "path": "/usr/local/lib/node_modules/torcho-spec/schemas/spec-driven/templates/design.md",
    "source": "package"
  },
  "tasks": {
    "path": "/usr/local/lib/node_modules/torcho-spec/schemas/spec-driven/templates/tasks.md",
    "source": "package"
  }
}
```

**Exit codes**

- `0`: paths printed.
- `1`: unknown schema. The error lists available schemas.

## tspec schemas

Lists available workflow schemas.

```bash
tspec schemas          # names, descriptions, artifact order
tspec schemas --json   # machine-readable, for agent use
```

**Options**

| Flag | Effect |
|---|---|
| `--json` | Output as JSON (for agent use). |

**Output**

```
Available schemas:

  spec-driven
    Default OpenSpec workflow - proposal → specs → design → tasks
    Artifacts: proposal → specs → design → tasks
```

Schemas from your project are labeled `(project)`, and global overrides are labeled `(user override)`.

```json
[
  {
    "name": "spec-driven",
    "description": "Default OpenSpec workflow - proposal → specs → design → tasks",
    "artifacts": [
      "proposal",
      "specs",
      "design",
      "tasks"
    ],
    "source": "package"
  }
]
```

**Exit codes**

- `0`: schemas listed.
- `1`: the schema list couldn't be read.

## openspec schema

Inspects, forks, or creates a schema (experimental). Every subcommand first prints `Note: Schema commands are experimental and may change.` on stderr.

```bash
tspec schema which spec-driven          # where a schema resolves from
tspec schema fork spec-driven my-flow   # copy a schema into the project
tspec schema init my-schema             # create a schema from scratch
```

| Subcommand | What it does |
|---|---|
| `which` | Show where a schema resolves from. |
| `validate` | Check a schema's structure and templates. |
| `fork` | Copy an existing schema into the project for customization. |
| `init` | Create a new project-local schema. |

Schemas resolve from three locations. The first match wins:

| Source | Location |
|---|---|
| `project` | `tspec/schemas/` in the current project. |
| `user` | `~/.local/share/tspec/schemas/` (`XDG_DATA_HOME` and Windows `%LOCALAPPDATA%` respected). |
| `package` | The schemas shipped with the CLI. `spec-driven` lives here. |

### tspec schema which

Shows which copy of a schema the CLI will use.

```bash
tspec schema which spec-driven
tspec schema which --all        # every schema, grouped by source
```

**Arguments**

| Argument | What it is |
|---|---|
| `name` | The schema to look up. Required unless `--all` is set. Without either, which exits 1. |

**Options**

| Flag | Effect |
|---|---|
| `--all` | List every schema with its resolution source. |
| `--json` | Print the resolution as JSON. |

**Output**

```
Schema: spec-driven
Source: package
Path: /usr/local/lib/node_modules/torcho-spec/schemas/spec-driven
```

When a higher-priority copy hides another, a `Shadows:` section lists the hidden copies. With `--json`:

```json
{
  "name": "my-flow",
  "source": "project",
  "path": "/Users/you/projects/my-app/tspec/schemas/my-flow",
  "shadows": []
}
```

An unknown name exits 1 and lists the available schemas.

### tspec schema validate

Checks a schema's structure and templates.

```bash
tspec schema validate spec-driven   # one schema, from any source
tspec schema validate               # every project-local schema
```

It verifies that `schema.yaml` exists and parses, that the structure matches the schema format, that every artifact's template file exists inside the schema's `templates/` directory, and that the dependency graph has no cycles or unknown references, including in `apply.requires`. An `apply.tracks` value that isn't exactly equal to some artifact's `generates` value prints a `warning:` line but does not fail validation, because OpenSpec then can't tell which artifact's progress that file belongs to.

**Options**

| Flag | Effect |
|---|---|
| `--json` | Print a structured report instead of text. |
| `--verbose` | Print each validation step. |


[911 more lines in file. Use offset=1801 to continue.]
**Output**

```
✓ Schema 'spec-driven' is valid
```

With no name, each project schema gets one line under a `Validation Results:` header. A failing schema lists its issues and the run exits 1:

```
✗ Schema 'my-schema' has errors:
  error: Template file 'tasks.md' not found for artifact 'tasks'
```

### tspec schema fork

Copies an existing schema into the project so you can customize it.

```bash
tspec schema fork spec-driven my-flow
```

**Arguments**

| Argument | What it is |
|---|---|
| `source` | The schema to copy, from any source location. |
| `name` | Name for the copy. Kebab-case (`my-workflow`). Default: `<source>-custom`. |

**Options**

| Flag | Effect |
|---|---|
| `--force` | Overwrite an existing destination schema. |
| `--json` | Print the result as JSON. |

**Output**

```
✔ Forked 'spec-driven' to 'my-flow'

Source: /usr/local/lib/node_modules/torcho-spec/schemas/spec-driven (package)
Destination: /Users/you/projects/my-app/tspec/schemas/my-flow
```

The fork lands in `tspec/schemas/`, and the `name:` field in its `schema.yaml` is rewritten to the new name:

```
tspec/schemas/my-flow/
├── schema.yaml
└── templates/
    ├── design.md
    ├── proposal.md
    ├── spec.md
    └── tasks.md
```

An existing destination is an error unless you pass `--force`. A fork that keeps the source's name shadows the original.

### tspec schema init

Creates a new project-local schema with starter templates.

```bash
tspec schema init my-schema --description "Lightweight flow" --artifacts proposal,tasks
```

With no `--description` and no `--artifacts` in an interactive terminal, init prompts for a description, an artifact checklist, and whether to make the schema the project default. Outside a terminal it uses the defaults below.

**Arguments**

| Argument | What it is |
|---|---|
| `name` | Name for the new schema. Kebab-case (`my-workflow`). |

**Options**

| Flag | Effect |
|---|---|
| `--description <text>` | Schema description. Default: `Custom workflow schema for <name>`. |
| `--artifacts <list>` | Comma-separated artifact IDs from `proposal`, `specs`, `design`, `tasks`. Default: all four. |
| `--default` | Writes `schema: <name>` to the existing `tspec/config.yaml` or `tspec/config.yml`. Creates `tspec/config.yaml` if neither exists. New changes use this schema. |
| `--no-default` | Skip the prompt about the default. |
| `--force` | Overwrite an existing schema with the same name. |
| `--json` | Print the result as JSON. |

Schema creation and the `--default` config update are one operation. If OpenSpec cannot validate or write the config, it leaves both the config and any existing schema unchanged.

**Output**

```
✔ Created schema 'my-schema'

Schema created at: /Users/you/projects/my-app/tspec/schemas/my-schema

Artifacts: proposal, tasks
```

The layout on disk:

```
tspec/schemas/my-schema/
├── schema.yaml
└── templates/
    ├── proposal.md
    └── tasks.md
```

`schema.yaml` wires the selected artifacts with their dependencies. When `tasks` is included it also gets an `apply` phase that tracks `tasks.md`. Use the schema with `tspec change new <name> --schema my-schema`.

## tspec doctor

Reports relationship health for the resolved OpenSpec root.

```bash
tspec doctor                       # nearest openspec/ root above your cwd
tspec doctor --store team-context  # a registered store as the root
tspec doctor --change my-change    # diagnose that Change's task model declaration
```

Doctor is read-only: it never clones, syncs, or repairs. It reports whether the root is healthy and whether each reference declared in `tspec/config.yaml` resolves on this machine. With no root above your cwd and no `--store`, it exits 1 and names your registered stores.

**Options**

| Flag | Effect |
|---|---|
| `--store <id>` | Use a registered store as the OpenSpec root instead of the current project. |
| `--change <name>` | Read one active Change's Org task file and report a `#+OPENSPEC_TASK_MODEL:` declaration as a diagnostic without rewriting the file. |
| `--json` | Print the health report as JSON. |

**Output**

```
Doctor

Root
  Location: /Users/you/projects/my-app
  OpenSpec root: ok

References
  - team-context: ok (/Users/you/stores/team-context)
```

With `--store`, the root is the store and the report adds a store line:

```
Using OpenSpec root: team-context (/Users/you/stores/team-context)
Doctor

Root
  Location: /Users/you/stores/team-context
  OpenSpec root: ok
  Store: team-context (metadata ok)

References
  (none declared)
```

```json
{
  "root": {
    "path": "/Users/you/projects/my-app",
    "source": "nearest",
    "healthy": true,
    "status": []
  },
  "store": null,
  "references": [
    {
      "store_id": "team-context",
      "root": "/Users/you/stores/team-context",
      "status": []
    }
  ],
  "status": []
}
```

With `--change`, the report contains a `change` object. When the Org task file declares `#+OPENSPEC_TASK_MODEL:`, each diagnostic carries the root-relative file path, line, declared value, and a fix that names the current `#+TSPEC_TASK_MODEL:` directive. The run exits 1 for that finding and leaves the task file unchanged. A `workflow-v1` finding also requires matching `task_model: workflow-v1` in `.openspec.yaml`:

```json
{
  "change": {
    "name": "my-change",
    "tasksPath": "tspec/changes/my-change/tasks.org",
    "status": [
      {
        "severity": "error",
        "code": "legacy_openspec_task_model",
        "message": "legacy #+OPENSPEC_TASK_MODEL directive declares 'workflow-v1'",
        "target": "tasks",
        "path": "tspec/changes/my-change/tasks.org",
        "line": 2,
        "declaredValue": "workflow-v1",
        "fix": "Replace #+OPENSPEC_TASK_MODEL with #+TSPEC_TASK_MODEL: workflow-v1, and set or keep task_model: workflow-v1 in .openspec.yaml."
      }
    ]
  }
}
```

**Exit codes**

- `0`: the report printed without a `--change` legacy task model finding, including when relationship health lists issues.
- `1`: no root resolved (no `tspec/` above your cwd and no `--store`), an unknown `--store` id, or `--change` found `#+OPENSPEC_TASK_MODEL:`.

## openspec task

Reads and advances the work inside an Org change. Org-format changes keep the task tree in `tasks.org`; every task has a stable org id that selectors accept as `id:<org-id>`, and a document position such as `4.2` works wherever it is unambiguous.

```bash
tspec task tree [id] [--depth <n>] --change add-rate-limit
tspec task tree --depth 2 --change add-rate-limit --json
tspec task list 1.2 --change add-rate-limit --sections criteria,evidences --json
tspec task next --change add-rate-limit --runnable --waves
tspec task next --change add-rate-limit --start --role executor
tspec task show 1.2 --change add-rate-limit --json
tspec task evidence 4.1 --result pass --report-file /tmp/report.md
tspec task batch --action start --task id:0d1f… --task id:5c2a…
```

**Subcommands**

| Subcommand | What it does |
|---|---|
| `tree [id] [--depth <n>]` | Show the task tree with short handles and short IDs; default depth 1 lists top-level tasks, `<id>` narrows to one subtree, and `--depth` expands layers. |
| `list <task-id>` | List direct `Criteria` or `Evidences` entries of one task; requires `--sections <criteria,evidences>` and `--change <id>`. |
| `show <task-id...>` | Show one or more tasks by handle, short ID, or `id:<org-id>` in input order (fails atomically if any selector is ambiguous or invalid). |
| `next` | Find the next leaf task, or list every candidate with `--runnable`. |
| `check-id <position>` | Check whether a position is free without writing. |
| `create`, `edit` | Change titles, bodies, criteria, dependencies, write scope, resources, driver, and the `:ROLE:` / `:EFFORT:` hints. |
| `remove`, `reorder`, `move`, `split` | Restructure the tree. |
| `start <selector>` | Start a task and print its scope before implementation. |
| `evidence <task-id>` | Append verification evidence without changing state. |
| `batch` | Apply one gate to several leaves in one atomic write. |
| `submit <task-id>` | Submit a `DOING` task for independent acceptance (`DOING → VERIFY`). |
| `accept <task-id>` | Accept a `VERIFY` task with `--recorder` distinct from `:DRIVER:` (`VERIFY → DONE`). |
| `reject <task-id>` | Reject a `VERIFY` task back to `DOING` with `--reason` and `--recorder` (`VERIFY → DOING`). |
| `reopen`, `cancel`, `abort`, `unstart` | Undo delivery, cancel unfinished work, record a failed attempt, or return a `DOING`/`ABORTED` leaf to `TODO`. |
| `ready` | Check that every task is DONE with passing evidence. |

Every subcommand takes `--change <id>`, `--store <id>`, and `--json`. Read subcommands (`tree`, `show`, `next`) use positional handles and change-unique short IDs (at least 8 characters) by default. Use `--identity-ids` for full UUIDs, `--hierarchy` for `parent`, `children`, and `dependencyTasks`, and `--dispatch` for `files`, `resources`, `driver`, `taskRole`, `effort`, and `priority`. `show` also selects body fields with `--sections`, and `list <task-id>` requires `--sections <criteria,evidences>` to list direct child titles and slugs of one task without bodies or properties. Subcommands that write also take `--preview` and `--preview-hash <hash>`. `tree`, `list`, `show`, `next`, `check-id`, and `ready` never write into the repository; derived task-graph cache entries live exclusively in the OS cache directory (`<cacheRoot>/task-graph`), never as `task-graph.json` or `graph.json` in the change folder. Global selector-less `task list`, `task current`, and `task graph` are rejected as unknown usage or unknown commands; consumers read the internal read-only task graph interface, while `tspec graph` remains the human-facing live graph.

`task unstart <selector> --reason <text> [--force]` returns a `DOING` or `ABORTED` leaf to `TODO`. A `DOING` target requires `--force`, which the caller passes only after stopping the task's orch run and lease; without it the command fails with `task_in_progress` and writes nothing. The write appends a `[REOPENED]` record bound to the current criteria hash, so an older `PASS` no longer counts, and re-materializes the parent to `TODO` when no other `DOING` or delivered leaf remains.

### tspec task next

Prints the next leaf task to work on; `--start` also starts it and prints its scope. Start or advance the current task with `tspec task next --start`; view runnable tasks and parallel waves with `tspec task next --runnable --waves`. Use `tspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.

| Flag | Effect |
|---|---|
| `--runnable` | List every startable, resumable, and blocked leaf task without writing. |
| `--waves` | Group the `--runnable` snapshot into execution waves. Requires `--runnable`; passing it alone exits 1. |
| `--start` | Start the next task atomically. |
| `--role <role>` | Execution role for the `--start` contract card: `solo` (default), `planner`, `executor`, or `verifier`. An unknown value is an error, not a fallback to `solo`. |

**`--waves`** packs the same snapshot in effective priority (`high`, `normal`, `low`; undeclared counts as `normal`), numeric position, and stable `orgId` order into 1-based waves. Two candidates share a wave only when their `:FILES:` write scopes are provably disjoint and they declare no common `:RESOURCES:` name. A scope that cannot be proven disjoint — a glob, an absolute path, or no `:FILES:` declaration at all — counts as a conflict and falls into a later wave. `:FILES:` is optional: serial single-worker tasks need none, and parallel worktrees in the same repository may declare one coarse directory- or module-level range rather than enumerating exact files. Each task carries `orgId`, its stable identity, next to `position`, `state`, and `files`, plus `taskRole`, `effort`, and `priority` when the leaf declares them. The same input always produces the same grouping, and the grouping neither reads nor writes `task-graph.json`.

```json
{
  "change": "add-rate-limit",
  "runnable": { "state": "runnable", "startable": [], "resumable": [], "blocked": [] },
  "waves": [
    { "index": 1, "tasks": [
      { "id": "1.1", "position": "1.1", "orgId": "0d1f…", "title": "…", "state": "TODO", "files": ["src/a.ts"], "taskRole": "executor", "effort": "small" }
    ] }
  ]
}
```

The text form prints `Runnable` sections followed by one `Wave <n>:` block per wave.

### tspec task submit, accept, and reject

Org leaf tasks follow the state flow `TODO → DOING → VERIFY → DONE`. Rejection returns the leaf via `VERIFY → DOING` and appends a `fail` record that invalidates prior `pass` records without auto-redispatching. The former `task done` command and `--attempt` option have been removed and are rejected as unknown.

```bash
tspec task submit <task-id> --change add-rate-limit [--input <json> | --input-file <path>]
tspec task accept <task-id> --change add-rate-limit --recorder <id> [--recorded-at <iso>]
tspec task reject <task-id> --change add-rate-limit --reason "<why>" --recorder <id> [--recorded-at <iso>]
```

| Command | Flag | Effect |
|---|---|---|
| `submit <task-id>` | `--input <json>` / `--input-file <path>` | Optional submit payload (`report` and `verifier` only; mutually exclusive). Moves `DOING → VERIFY`; requires a non-empty `:DRIVER:` on the task. |
| `accept <task-id>` | `--recorder <id>` | Independent acceptance recorder; must differ from `:DRIVER:`. Moves `VERIFY → DONE` and appends a `CRITERIA_SHA256`-bound `pass` record in the same write. |
| `accept <task-id>` | `--recorded-at <iso>` | Optional ISO-8601 timestamp. |
| `reject <task-id>` | `--reason <text>` | Required non-empty rejection reason. Moves `VERIFY → DOING` and appends a `fail` record that invalidates older `pass` records. |
| `reject <task-id>` | `--recorder <id>` | Independent acceptance recorder; must differ from `:DRIVER:`. |
| `reject <task-id>` | `--recorded-at <iso>` | Optional ISO-8601 timestamp. |

**Standalone CLI vs `torcho-core` boundary**

- Standalone CLI retains `--recorder <id>` on `accept` and `reject` (Option A) until `torcho-core` authenticated session integration binds the independent recorder directly (and adds `--criterion <slug>` for per-criterion rejection binding).
- `tspec` performs offline structural validation only (`:DRIVER:` required on `submit`, `:RECORDER:` must differ from `:DRIVER:`). It does not authenticate the caller's principal identity; runtime principal verification and self-verification denial are enforced by `torcho-core`.
- On a successful `submit` (`DOING → VERIFY`) and when `accept` is rejected from a non-`VERIFY` state (such as `DOING`), `tspec` emits one independent acceptance reminder line:

```text
Independent acceptance reminder: a recorder other than the task :DRIVER: must verify the acceptance criteria with tspec task accept --recorder <name> or tspec task reject --reason "<why>" --recorder <name>; torcho-core enforces this at runtime.
```

### tspec task evidence

Appends one evidence entry without changing the task's state.

| Flag | Effect |
|---|---|
| `--result <pass\|fail\|partial\|blocked>` | Evidence result. |
| `--body <text>` | Inline evidence body. Exactly one of `--body` and `--report-file` is required. |
| `--report-file <path>` | Compose the body from a UTF-8 report file. Exactly one of `--body` and `--report-file` is required. |
| `--summary <text>` | Optional single-line summary. |
| `--recorded-at <iso>` | Optional ISO-8601 timestamp. |

A report of at most 2048 characters becomes the body whole. A longer one is cut at the 2048-character boundary and followed by one line:

```text
Report: /Users/you/reports/verify-4-2.md (7132 bytes, 148 lines)
```

The path is absolute. A missing, unreadable, or empty report fails and writes nothing, so evidence is never half-recorded.

### tspec task batch

Applies one gate to two or more leaves as a single locked write.

| Flag | Effect |
|---|---|
| `--action <start\|cancel\|abort>` | Batch gate to apply. Required. |
| `--task <selector>` | Stable leaf selector `id:<org-id>`. Repeat once per member; at least one is required. |

Positions are rejected: a batch must name identities it can re-resolve after the file changes, and `--task 4.1` fails with `batch_position_selector_rejected`. Members all succeed or none does. A rejected member returns `applied: false`, the per-item reason and fix, and leaves the file byte-identical. Success serializes once and writes once.

```bash
tspec task batch --change add-rate-limit --action start \
  --task id:0d1f… --task id:5c2a… --preview
```

**Output**

`--json` prints one document with `operation`, `action`, `preview`, `applied`, `changed`, `snapshotHash`, `previewHash`, `summary`, `diff`, `items`, and `details`, plus `error` when the batch was rejected and `sourcePath` and `root` for the resolved tree. `--preview` returns `applied: false` with the diff; pass its `previewHash` to `--preview-hash` to write only if the source still matches.

### tspec task create and tspec task edit

Besides the structural fields, both accept the two optional hints:

| Flag | Effect |
|---|---|
| `--task-role <hint>` | Writes the leaf's `:ROLE:` property. |
| `--effort <hint>` | Writes the leaf's `:EFFORT:` property. |

Both take a free-form single-line value without commas; it is kept verbatim, with no case folding or alias mapping, and is never checked against a known role or effort list. Only leaf tasks may declare them. They describe execution constraints only: they never create or override a role contract, never select a driver, and never block or unlock delivery. `--task-role ""` or `--effort ""` clears the property.

Both commands also accept `--priority <level>` for leaf tasks only. Unlike `--task-role` and `--effort`, `:PRIORITY:` is a closed vocabulary (`high`, `normal`, or `low`; omitted defaults to `normal`): invalid values and parent-task declarations are rejected, omitted `--priority` keeps the existing value, `task edit --priority ""` clears the property, and `task split` does not inherit `:PRIORITY:`. `task next`, `--runnable`, and `--waves` order eligible leaves by priority, then position, then `orgId`, keep `blocked` in document order, and reject out-of-vocabulary `:PRIORITY:` values before sorting with task ID, line number, and allowed values; `tspec change validate` reports out-of-vocabulary `:PRIORITY:` as an `ERROR`. JSON output emits `priority` only when declared on a leaf task (`task next --runnable --json`, `--waves --json`, `task show --dispatch --json`, and `task tree --dispatch --json`); `task tree` keeps document order, parent tasks omit `priority`, and the task-graph cache does not store `priority`. Minimum CLI version for priority support: `0.1.0`; older CLI versions were not tested and may silently ignore `:PRIORITY:` declarations without error.

## openspec worktree

[311 more lines in file. Use offset=2401 to continue.]

Manages Git worktrees for parallel tasks, the remote servers they pair with, and the handoff of work from one checkout to another.

```bash
openspec worktree list
openspec worktree add checkout-fix
openspec worktree switch feat/checkout-fix --handoff
openspec worktree agents --brief
openspec worktree remove feat/checkout-fix --yes

[196 more lines in file. Use offset=1801 to continue.]
```

| Subcommand | What it does |
|---|---|
| `list` | Show registered checkouts with branch, current marker, and clean/dirty state. |
| `add <name>` | Plan or create a `feat/<name>` checkout under the configured worktree root. |
| `remove <target>` | Remove one local or paired checkout after its safety checks. |
| `remove-batch <targets...>` | Remove 2-10 unmanaged or unpaired checkouts in one approved batch. |
| `pairing-check [target]` | Report local pairing declarations, or probe the enrolled server. |
| `agents` | Report the other assistants visible in this checkout. |
| `switch <target>` | Resolve the target path, or hand the task to a visible agent there. |
| `runtime <action>` | Drive remote pairing, sync, execution, observation, and closeout. |
| `workspace` | Read-only preflight before writing a proposal. |
| `archive-reminder` | Report whether the current checkout still needs closeout work after `tspec archive`. |

`switch` is the only subcommand that changes where you work, and it never moves anything by itself: without `--handoff` it prints the target path and the `cd` command, and the interactive Pi extension replaces the session instead.

### openspec worktree agents

Reports who else is working in this checkout, using the assistants the host can see (Herdr terminals and Orca sessions).

```bash
openspec worktree agents --brief
openspec worktree agents --json
openspec worktree agents --json --self-address t12x
```

**Options**

| Flag | Effect |
|---|---|
| `--brief` | Print one line that can be pasted into a prompt. |
| `--json` | Print the observation plus the peer list. |
| `--self-address <address>` | Treat this terminal as the caller so it is not counted as a peer. |

Observation is visibility, not proof: an assistant that is not visible may still be writing, and an unavailable observation is not a clean directory. `openspec worktree agents` exits 1 with `agent_observation_unavailable` when the host cannot report anything, and the Pi extension injects that same caveat at session start.

### openspec worktree switch

Resolves a registered checkout, or hands the task to a new agent working there.

```bash
openspec worktree switch feat/checkout-fix
openspec worktree switch feat/checkout-fix --handoff
openspec worktree switch feat/checkout-fix --handoff --handoff-agent codex --handoff-place right
```

Without `--handoff` the command is read-only: it prints the path, branch, and `cd` line. With `--handoff` it starts the agent in the target checkout, keeps the new terminal on screen, and reports the receipt.

**Options**

| Flag | Effect |
|---|---|
| `--handoff` | Start a visible agent in the target checkout instead of printing a path. |
| `--summary <text>` | Brief delivered as the new agent's first message. |
| `--handoff-host <host>` | `herdr-desktop`, `herdr-tui`, or `orca`. Defaults to the host detected from the current session. |
| `--handoff-agent <kind>` | Agent to start. Defaults to this session's agent, then `pi`. |
| `--handoff-place <place>` | `tab`, `right`, or `down`. |
| `--allow-busy` | Hand off even when the target already has other visible assistants. |
| `--preview` | Print the plan without starting anything. |
| `--yes` | Confirm the handoff. |

A handoff fails closed: `shared_directory_busy` when peers are visible in the target, and `agent_observation_unavailable` when the target cannot be observed at all. Both are refusals, not warnings; `--allow-busy` is the explicit override, and the receipt then records how many peers were there.

## tspec version

Reports the running OpenSpec version and how this copy was installed.

```bash
tspec version                 # local version and install details
tspec version --json          # structured local report
tspec version --check         # also check for an update
tspec version --check --json  # structured local and update report
```

Without `--check`, this command is local and makes no network request. It works outside an OpenSpec project. The existing `tspec --version` flag remains the shortest form and prints only the bare version number.

**Options**

| Flag | Effect |
|---|---|
| `--json` | Print one versioned JSON document instead of text. |
| `--check` | Check for a newer release. npm, project and source installs ask the configured npm registry. The standalone install asks GitHub releases instead (see below). |

**Output**

For a global npm install:

```text
OpenSpec 1.13.2 (npm, global)
```

The install scope is `global`, `project`, `temporary` for an ephemeral runner such as npx, `source` for a checkout, or `standalone` for the [standalone install](../start/installation.md#install). OpenSpec omits details it cannot identify instead of guessing.

`--json` keeps unknown details as explicit `null` values:

```json
{
  "schemaVersion": 1,
  "version": "1.13.2",
  "install": {
    "location": "/opt/homebrew/lib/node_modules/torcho-spec",
    "packageManager": "npm",
    "scope": "global"
  }
}
```

With `--check`, an available update adds the latest version and a command when OpenSpec can identify a safe command for that install:

```text
OpenSpec 1.13.2 (npm, global)
Update available: 1.14.0
  npm install -g torcho-spec@latest
```

```json
{
  "schemaVersion": 1,
  "version": "1.13.2",
  "install": {
    "location": "/opt/homebrew/lib/node_modules/torcho-spec",
    "packageManager": "npm",
    "scope": "global"
  },
  "update": {
    "status": "available",
    "latest": "1.14.0",
    "command": "npm install -g torcho-spec@latest",
    "canSelfUpgrade": true
  }
}
```

Update status values:

| Status | Meaning |
|---|---|
| `available` | A safe version newer than the running version can be installed. |
| `current` | The check completed and found no newer version. |
| `disabled` | `TSPEC_NO_UPDATE_CHECK` is set, or (npm installs only) a registry override was rejected. `latest` is `null`. |
| `offline` | The registry or GitHub was unavailable, refused the request (for example a rate limit), or returned an unusable response. `latest` is `null`. |

For the standalone install, the update command is `tspec install`, and the check matches what that command can get: the newest stable release on GitHub that has its `SHA256SUMS` attached. A release published minutes ago whose files are not attached yet is not offered. npm registry settings do not apply to this check.

Because `--check` is an explicit request, it runs even when telemetry is off (`DO_NOT_TRACK`, `TSPEC_TELEMETRY=0`, `telemetry.enabled: false`) and in CI. It is turned off only by `TSPEC_NO_UPDATE_CHECK`, or, for npm installs, by a rejected non-HTTPS registry override. The background check in `tspec update` still stays off for all of these. Disabled and offline checks still exit 0 because update availability is advisory. This command never upgrades OpenSpec; `canSelfUpgrade` only reports whether the existing `tspec update` path could safely upgrade this copy.

**Exit codes**

- `0`: the local report printed, including disabled or offline update checks.
- `1`: command syntax was invalid, such as the unsupported `--upgrade` option.

## tspec install

Installs the standalone `openspec`. Run it from an npm or Homebrew install to switch, or from the standalone install to upgrade it in place.

```bash
tspec install          # newest release
tspec install 1.15.0   # a specific release
```

It runs the [install script](../start/installation.md#install), which picks the newest release whose files are all attached and the file for your machine, and checks it against that release's `SHA256SUMS`:

- **From a package manager**: installs to `~/.local/bin` (Windows: `%LOCALAPPDATA%\Programs\openspec`) and prints the command that removes the old copy, such as `npm uninstall -g torcho-spec`. It never removes that copy itself.
- **From the standalone install**: replaces the running file where it is, under its own name.

Afterwards it says which copy `openspec` now runs, since a package-manager copy earlier on your PATH keeps running until you remove it.

**Arguments**

| Argument | What it is |
|---|---|
| `version` | Release to install, like `1.15.0`. Optional; defaults to the latest. |

`OPENSPEC_INSTALL_DIR` and `OPENSPEC_INSTALL_NAME` choose another folder or file name.

**Exit codes**

- `0`: installed.
- `1`: the version isn't a release version, or the download or install failed. Your current copy is left as it was.

## tspec fsm

List and inspect published machines under `tspec/fsms/`. With `--change <id>`, read only `tspec/changes/<id>/fsms/`. The returned path identifies the source. A missing local machine never selects a published one.

```bash
tspec fsm list
tspec fsm list --json
tspec fsm list --change global-fsm --json
tspec fsm show node --change global-fsm --state N_Verifying
tspec fsm show <slug> --event <name>
tspec fsm show <slug> --json
```

By default `fsm show <slug>` prints the lifecycle, state list and state/transition counts. Add `--state <id>` or `--event <name>` to expand matching transitions and their referenced states (intersected when both are set).

## tspec automation

Lists and inspects `automation-v1` definitions stored under `tspec/automations/<auto-id>/auto.org`. `tspec` validates the schema and reads definitions only; scheduling, trigger execution, and agent dispatch belong to `torcho-core`.

```bash
tspec automation list
tspec automation list --json
tspec automation show <auto-id>
tspec automation show <auto-id> --full
tspec automation show <auto-id> --json
tspec automation list -C <dir>
```

Both commands resolve the planning root the same way as other root-scoped commands: `TSPEC_DIR` (or `SPEC_DIR`), then the project or global `planningDir`, then the default `tspec/`; automations live in `automations/` under that planning root, and `-C, --cwd <dir>` starts root discovery from another directory.

Each automation lives in `tspec/automations/<auto-id>/` with a lowercase kebab-case `<auto-id>` and an `auto.org` file. The root heading declares `:ID:`, `:TRIGGER:` (`cron <5 fields>` or `event <event-name>`), and `:ENABLED:` (`true` or `false`); child headings declare node properties and must not declare `:TRIGGER:` or `:ENABLED:`.

By default `automation show <auto-id>` prints the root trigger and switch with node ids and titles; add `--full` to expand root and node properties. Errors exit non-zero and report the relative path plus a line number and property name for schema errors, or just the relative entry path and reason for directory and missing-file errors.

Both lifecycle types require reachable states, unambiguous transitions and no deadlocks. Multiple initial states must belong to the same connected graph, excluding the `[*]` markers. Only `terminating` machines require a path from every reachable state to a local terminal. A `persistent` machine may run indefinitely.

For `tspec change quick`, use `--fsm <slug>` to copy an existing baseline, or specify the lifecycle of a new machine explicitly, for example `--fsm barrier=persistent` or `--fsm node=terminating`.
