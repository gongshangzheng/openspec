<p align="center">
  <a href="https://github.com/gongshangzheng/torcho-spec">
    <picture>
      <source srcset="assets/openspec_bg.png">
      <img src="assets/openspec_bg.png" alt="Torcho Spec logo">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/gongshangzheng/torcho-spec/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/gongshangzheng/torcho-spec/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square" /></a>
</p>

<details>
<summary><strong>The most loved spec framework.</strong></summary>

[![Stars](https://img.shields.io/github/stars/gongshangzheng/torcho-spec?style=flat-square&label=Stars)](https://github.com/gongshangzheng/torcho-spec/stargazers)
[![Contributors](https://img.shields.io/github/contributors/gongshangzheng/torcho-spec?style=flat-square&label=Contributors)](https://github.com/gongshangzheng/torcho-spec/graphs/contributors)

</details>
<p></p>
Our philosophy:

```text
→ fluid not rigid
→ iterative not waterfall
→ easy not complex
→ built for brownfield not just greenfield
→ scalable from personal projects to enterprises
```

<p align="center">
  Follow <a href="https://x.com/0xTab">@0xTab on X</a> for updates · Join the <a href="https://discord.gg/YctCnvvshC">torcho-spec Discord</a> for help and questions.
</p>

<!-- TODO: Add GIF demo of /openspec-propose → /openspec-archive-change workflow -->

## See it in action

```text
You: /openspec-explore
AI:  What would you like to explore?
You: I want dark mode but I'm not sure how to do it cleanly.
AI:  Let me look at your styling setup...
     Cleanest path here: CSS variables + a small theme context,
     with system-preference detection. No new dependencies. Scope it?
You: Yes, let's do it.

You: /openspec-propose add-dark-mode
AI:  Created tspec/changes/add-dark-mode/
     ✓ proposal.md — why we're doing this, what's changing
     ✓ specs/       — requirements and scenarios
     ✓ design.md    — technical approach
     ✓ tasks.md     — implementation checklist
     Ready for implementation!

You: /openspec-apply-change
AI:  Implementing tasks...
     ✓ 1.1 Add theme context provider
     ✓ 1.2 Create toggle component
     ✓ 2.1 Add CSS variables
     ✓ 2.2 Wire up localStorage
     All tasks complete!

You: /openspec-archive-change
AI:  Archived to tspec/changes/archive/2025-01-23-add-dark-mode/
     Specs updated. Ready for the next feature.
```

<p align="center">
  <img src="docs/assets/task-graph-demo/task-graph-demo.svg" alt="An torcho-spec task graph replaying a demo change's tasks to completion" width="100%">
</p>

`tspec task graph` draws a change's `tasks.org` as a task tree with dependency edges and replays its execution history: every task and subtask is one node placed by parent-child depth and preorder, grey arrows run from parent to child, blue arrows run from a prerequisite to its dependent, each task lights up in the order its recorded `RECORDED_AT` timestamp puts it, and a dependency edge pulses only after the task behind it has lit up. The picture above is a self-contained animated SVG rendered from a demo task list in replay mode, so what it shows is recorded completion order, not a hand-drawn mock.

```bash
tspec task graph --change <id> --format svg --output task-graph.svg
```

Start or advance the current task with `tspec task next --start`, and view runnable tasks and parallel waves with `tspec task next --runnable --waves`. Use `tspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.

<details>
<summary><strong>What do the specs actually look like?</strong></summary>

Plain Markdown — requirements with concrete scenarios, no special syntax to learn. Here's what goes in the `specs/` folder created above:

```markdown
## ADDED Requirements

### Requirement: Theme selection
The app SHALL let users switch between light and dark themes,
defaulting to the system preference.

#### Scenario: User toggles dark mode
- **WHEN** the user clicks the theme toggle
- **THEN** the app switches to dark mode and persists the choice
```

Your AI writes these; you review the plan before any code is written.

torcho-spec is built with torcho-spec — browse this repo's live [specs](tspec/specs) and in-flight [changes](openspec/changes) for real examples at scale.

</details>

<details>
<summary><strong>torcho-spec Dashboard</strong></summary>

<p align="center">
  <img src="assets/openspec_dashboard.png" alt="torcho-spec dashboard preview" width="90%">
</p>

</details>

## Why teams adopt torcho-spec

Solo, torcho-spec keeps you and your AI honest on a single repo. On a team, the hard part moves: a feature spans the API server, the web app, and a shared library; requirements are owned by one team and consumed by others; planning starts before any code exists.

**[Stores](https://openspec.dev/docs/stores)** are the answer — planning in a repo of its own. The same `tspec/` shape you already know (specs and changes), shared by `git push` like anything else. One source of truth your whole team and every coding agent can read, across every repo.

- **Cross-repo features** — one change, one plan, even when the code lands in three repos.
- **Shared requirements** — a platform team owns the specs; product teams reference them read-only, right where their coding agent can read them. No drifting wiki.
- **Plan before code** — capture the plan in the store now; the code repos catch up later.

> Stores are in **beta**. Start with the [Stores guide](https://openspec.dev/docs/stores).

## Quick Start

The production installation command is not enabled yet because Torcho Spec has not published a trusted installer with its formal release assets. Do not download and execute the installer from a branch. Until then, the only supported manual path is a checkout at an exact release tag, with the same exact version bound for the installer:

```bash
git clone --branch <version> https://github.com/gongshangzheng/torcho-spec.git
cd torcho-spec
TSPEC_VERSION=<version> TSPEC_INSTALL_DIR="$HOME/.local/bin" sh scripts/binary/install.sh
```

On Windows, from a checked-out release tag in PowerShell:

```powershell
git clone --branch <version> https://github.com/gongshangzheng/torcho-spec.git
cd torcho-spec
$env:TSPEC_VERSION = '<version>'; $env:TSPEC_INSTALL_DIR = "$env:LOCALAPPDATA\Programs\tspec"; powershell -NoProfile -ExecutionPolicy Bypass -File scripts/binary/install.ps1
```

The installers use only formal releases from the `gongshangzheng/torcho-spec` GitHub Releases page. When `TSPEC_VERSION` is omitted and the official release feed is available, they select the latest stable release; isolated loopback fixtures instead require an exact version and an HTTP loopback asset base.

Prereleases, drafts, other projects, npm packages, and remote fixture mirrors are not candidates. A mismatched version, missing version or formal release, or an other-project source stops the installer and leaves an existing installation byte-for-byte unchanged. The standalone CLI needs no Node.js; the read-only task graph module shipped in the same release requires Node.js 22.20.0 or higher. Supported standalone targets are macOS 13+ (x64, arm64), Linux (x64, arm64; glibc or musl), and Windows 10+ (x64, arm64). On Alpine Linux, install `libstdc++` and `libgcc` first.

An existing package-manager installation keeps its own update and removal commands and needs Node.js 22.20.0 or higher.

Standalone projects store planning artifacts under `tspec/` at the repository root (tracked by Git). Projects may override the planning root with a repository-relative path such as `.torcho/tspec/` (via `TSPEC_DIR` or project configuration); `tspec` does not modify `.gitignore` automatically — add `!.torcho/tspec/` manually if your repository ignores `.torcho/` and you want to track planning files. `tspec` provides no `migrate` command and does not fall back to legacy `openspec/`.

Then navigate to your project directory and initialize:

```bash
cd your-project
tspec init
```

> **Want your AI to do it?** Paste the [setup prompt](https://github.com/gongshangzheng/torcho-spec/blob/main/install.md) into your coding assistant — it installs the CLI, runs `tspec init`, and verifies the result.

Now talk to your AI:

- **Not sure what to build yet?** Start with `/openspec-explore`, a no-stakes thinking partner that reads your code, weighs options, and shapes a plan before any code gets written. ([Quickstart](https://openspec.dev/docs/quickstart))
- **Already know what you want?** Go straight to `/openspec-propose <what-you-want-to-build>`.

Both are in the default profile. If you want the expanded workflow (`openspec-new-change`, `openspec-continue-change`, `openspec-ff-change`, `openspec-verify-change`, `openspec-bulk-archive-change`, `openspec-onboard`), select it with `tspec config profile` and apply with `tspec update`.

These are skills. Most tools invoke them as `/openspec-propose` and Codex as `$openspec-propose`, or you can ask for the work in plain words. `tspec init` prints the right form for the tools you picked — see [Supported Tools](https://openspec.dev/docs/supported-tools). Coming from 1.x and its `/opsx:*` commands? See [Upgrade to 2.0](https://openspec.dev/docs/upgrade-to-2).

> [!NOTE]
> Not sure if your tool is supported? [View the full list](https://openspec.dev/docs/supported-tools) – we support 30+ tools and growing.
>
> Also works with npm, Homebrew, pnpm, yarn, bun, and Nix. [See installation options](https://openspec.dev/docs/installation).

## Docs

Full documentation lives at **[openspec.dev/docs](https://openspec.dev/docs)**.

→ **[Quickstart](https://openspec.dev/docs/quickstart)**: your first change, start to finish<br>
→ **[Set up your project](https://openspec.dev/docs/setup)**: what `tspec init` installs<br>
→ **[CLI](https://openspec.dev/docs/cli)**: terminal reference<br>
→ **[Supported Tools](https://openspec.dev/docs/supported-tools)**: tool integrations & install paths<br>
→ **[Customize](https://openspec.dev/docs/customize)**: profiles, project config, and schemas<br>
→ **[Stores](https://openspec.dev/docs/stores)**: plan in a separate repo, shared across your team (beta)

## Optional graph visualization package

`packages/spec-viz` is an optional subpackage in this repository for rendering layout-agnostic graph snapshots and optional runtime overlays. The core `tspec` CLI does not depend on it: root `dependencies` and `optionalDependencies` exclude `@xyflow/react`, `mermaid`, `elkjs`, and `spec-viz`, and the CLI package manifest publishes only `dist`, `bin`, and `schemas`.

Hosts consume the subpackage from a fixed Git tag or a prebuilt `dist/` artifact pinned to that tag, rather than tracking `main` or copying source into the host repository. The static host entry mounts a viewer from snapshot JSON through a host-supplied `GraphDataSource` and starts no bridge server, process, or CLI command. See [packages/spec-viz/docs/integration.md](packages/spec-viz/docs/integration.md) for the tag and `dist/` consumption flow, local file and static URL loading, and the core CLI zero-dependency check.

## Community schemas

Third-party schema bundles distributed via standalone repositories — these provide opinionated workflows that integrate torcho-spec with other tools, similar to how [github/spec-kit's community extension catalog](https://github.com/github/spec-kit/tree/main/extensions) handles tool integrations.

→ **[Browse the catalog](docs-lab/customize/schemas.md#community-schemas)** in the customization docs.


## Why torcho-spec?

AI coding assistants are powerful but unpredictable when requirements live only in chat history. torcho-spec adds a lightweight spec layer so you agree on what to build before any code is written.

- **Agree before you build** — human and AI align on specs before code gets written
- **Stay organized** — each change gets its own folder with proposal, specs, design, and tasks
- **Work fluidly** — update any artifact anytime, no rigid phase gates
- **Use your tools** — works with 30+ AI assistants via skills

### How we compare

**vs. [Spec Kit](https://github.com/github/spec-kit)** (GitHub) — Thorough but heavyweight. Rigid phase gates, lots of Markdown, Python setup. torcho-spec is lighter and lets you iterate freely.

**vs. [Kiro](https://kiro.dev)** (AWS) — Powerful but you're locked into their IDE and limited to Claude models. torcho-spec works with the tools you already use.

**vs. nothing** — AI coding without specs means vague prompts and unpredictable results. torcho-spec brings predictability without the ceremony.

## Updating torcho-spec

**Upgrade the CLI**

With the standalone install, run `tspec install <version>` to pin an exact stable release. Until the trusted installer artifact is published, the command reports the missing trusted installer and stops rather than executing a branch script. If torcho-spec was installed with a package manager, update it with that package manager.

**Refresh agent instructions**

Run this once to refresh the skills installed on your machine. If your team keeps skills in Git, run it in each project that commits them.

```bash
tspec update
```

## Usage Notes

**Model selection**: torcho-spec works best with high-reasoning models. We recommend Codex 5.5 and Opus 4.7 for both planning and implementation.

**Context hygiene**: torcho-spec benefits from a clean context window. Clear your context before starting implementation and maintain good context hygiene throughout your session.

## Contributing

Every change starts as an issue. We discuss it there, and if we agree to pursue it, a maintainer implements the change or invites you to build it with us.

→ **[CONTRIBUTING.md](CONTRIBUTING.md)**: the full process, from first issue to merged PR

## Other

<details>
<summary><strong>Telemetry</strong></summary>

torcho-spec collects anonymous usage stats.

We collect only command names and version to understand usage patterns. No arguments, paths, content, or PII. Automatically disabled in CI.

**Opt-out (any one is enough):**
- `tspec config set telemetry.enabled false` (global config; unset means on)
- `export TSPEC_TELEMETRY=0` or `export DO_NOT_TRACK=1` (env overrides config)

</details>

<details>
<summary><strong>Maintainers & Advisors</strong></summary>

See [MAINTAINERS.md](MAINTAINERS.md) for the list of core maintainers and advisors who help guide the project.

</details>



## License

MIT
