# Environment variables

> Every environment variable OpenSpec reads.

<!-- Skeleton: headings only. This page is the telemetry opt-out's home
(README TODO): TSPEC_TELEMETRY=0, DO_NOT_TRACK=1, auto-disabled in CI, plus
what's collected. start/installation.md's Deno section links here to explain
its network-permission flag. XDG vars move the config/data directories. -->

## TSPEC_DIR

Overrides the default repository-relative planning directory (`tspec/`). For example, `torcho` projects set `TSPEC_DIR=.torcho/tspec` (or configure the equivalent override in project configuration). The override must resolve inside the repository root; invalid or escaping paths fail immediately without falling back to `tspec/` or legacy `openspec/`. `tspec` does not automatically modify `.gitignore` — if your repository ignores `.torcho/` and you want to track planning artifacts, add `!.torcho/tspec/` manually.

## TSPEC_TELEMETRY

## DO_NOT_TRACK

## XDG_CONFIG_HOME and XDG_DATA_HOME

## TSPEC_SKILLS_SCOPE

Set to `global` or `project` to choose where `tspec init` installs skills for a new repo. An explicit `--scope` takes precedence. Existing repo skills stay in place.

For a CI job that needs agent skills in its checkout:

```bash
TSPEC_SKILLS_SCOPE=project tspec init --tools claude
```

A validation-only job can run `tspec change validate --all` directly.
