# Torcho Spec (tspec)

> Torcho Spec gives you and your coding agent a shared, reviewable plan before code is written. This file installs the `tspec` CLI and sets up your project.

I want you to install Torcho Spec (`tspec`) and set up my project. Follow the steps below in order, and stop where a step tells you to stop.

OBJECTIVE: Install the Torcho Spec CLI and initialize the user's project.

DONE WHEN:

- `tspec --version` prints a version number
- the project the user confirmed has a `tspec/` folder created or refreshed by `tspec init`
- the user has been told the exact spelling to invoke Torcho Spec in their AI coding tool

TODO:

- [ ] Install the standalone CLI from this project's formal GitHub Releases through a checked-out release-tag installer, with the user's confirmation
- [ ] Verify `tspec` is on PATH
- [ ] Confirm which folder to set up, then run `tspec init --tools <ids>` there
- [ ] Report what init actually created and how to invoke it

## 1. Install

Run `tspec --version` first. If it already prints a version, the CLI is installed: say so, run `tspec version --check` (it prints the update command for how `tspec` was installed when it can tell; otherwise update it the way it was installed), offer to run that command, and skip ahead to step 3. If it was installed with npm or another package manager, update it with that package manager. Do not offer a switch to the standalone install while its trusted installer is unavailable; switching methods on your own leaves two copies competing on PATH.

The production `tspec install` command is not enabled yet because Torcho Spec has not published a trusted installer with its formal release assets. Do not download and execute `scripts/binary/install.sh` or `install.ps1` from a branch. Clone or update a checkout at the exact release tag and run the installer from that checkout (on Alpine Linux, `apk add libstdc++ libgcc` first). The standalone CLI needs no Node.js. The read-only task graph module delivered in the same release requires Node.js 22.20.0 or higher; do not install Node.js yourself. Supported platforms are macOS 13+ (x64, arm64), Linux (x64, arm64; glibc or musl), and Windows 10+ (x64, arm64). Show the command for the user's OS and run it only once they confirm, then skip to step 3:

```bash
# macOS / Linux, from the checked-out tag
git clone --branch <version> https://github.com/gongshangzheng/torcho-spec.git
cd torcho-spec
TSPEC_VERSION=<version> TSPEC_INSTALL_DIR="$HOME/.local/bin" sh scripts/binary/install.sh
```

```powershell
# Windows PowerShell, from the checked-out tag
git clone --branch <version> https://github.com/gongshangzheng/torcho-spec.git
cd torcho-spec
$env:TSPEC_VERSION = '<version>'; $env:TSPEC_INSTALL_DIR = "$env:LOCALAPPDATA\Programs\tspec"; powershell -NoProfile -ExecutionPolicy Bypass -File scripts/binary/install.ps1
```

When `TSPEC_VERSION` is omitted and the official release feed is available, the installer selects the latest stable release of `gongshangzheng/torcho-spec`; set `TSPEC_VERSION` to pin an exact stable release and use the same version as the checked-out tag. Pre-releases, drafts, other projects, npm packages, and remote fixture mirrors are not candidates. If the requested version is missing, its package reports another version, only a pre-release exists, or the source points to another project, the installer reports the version or source problem and stops without changing an existing installation. Report that error and stop; do not switch to another version, upstream OpenSpec, or npm, and do not improvise an install.

## 2. PATH

Run `tspec --version`. If the command isn't found, it may only be missing from this shell: say where it was installed (the standalone installer prints the folder, `~/.local/bin` by default, and `%LOCALAPPDATA%\Programs\tspec` on Windows; a package manager has its own global bin folder) and how to add that folder to PATH for the user's shell and OS, then stop until they confirm. If it prints an older version than the one the install just reported, an earlier copy is shadowing it on PATH; report both versions instead of continuing. If the user uses a version manager, say so rather than editing PATH around it: with nvm or fnm the CLI is tied to the Node version that was active at install time, and with asdf or volta a shim may need regenerating. Never edit shell startup files (.bashrc, .zshrc, .profile, fish, PowerShell profile), and never run a setup command that edits them; show the change and let the user make it.

## 3. Initialize

Work out where `tspec/` should go, and lead with your best guess rather than an open question: the root of the project the user is working in is almost always right. Name the folder you picked and let them correct it, for example "you're in ~/code/acme-api, so I'll set up Torcho Spec there". Prefer the version control root over the current directory, and in a monorepo say which package you chose and why. To target a folder other than the current one, pass it: `tspec init <path> --tools <ids>`.

init creates `tspec/` wherever you point it and won't warn you when that's wrong. If the folder is a home directory, a temp directory, or holds no project at all, stop and ask where the project is.

Then work out which AI coding tools the user works with, and again lead with an inference instead of an open question: you are probably running inside one of them, so name it and ask what else they use, suggesting a few common options (Claude Code, Cursor, Copilot, Codex). Explain that new projects use machine-wide skills by default. Each selected tool can read them across projects, and one `tspec update` refreshes them. If the team wants to share the skills through Git, use `--scope project` and run `tspec update` in each repo that commits them. Map each tool to an id from `tspec init --help` (Copilot is `github-copilot`, Zoo Code is `roocode`). `--tools` takes a comma-separated list, so name all of them.

`tspec init --tools <ids>` refreshes the selected tools' skills. An existing `tspec/` folder is not a problem: init refreshes it and leaves specs and changes alone.

Then run: `tspec init --tools <ids>`, adding the path when it isn't the current folder.

## 4. Report

Don't assume what should exist; relay what init actually printed: how many skills it created and where, the config file line, any "Setup required" note, and what to restart or reload. Torcho Spec installs skills only, so zero command files is expected, not a failure.

Finish by telling the user how to invoke Torcho Spec in their tool, using the "Getting started" line init printed: skills are invoked by name, or the user can ask for the work in plain words.

EXECUTE NOW: Complete the TODO list above to achieve: the Torcho Spec CLI installed, this project initialized, and the user told exactly how to invoke Torcho Spec in their AI coding tool.

More context for agents: https://github.com/gongshangzheng/torcho-spec/blob/main/install.md
