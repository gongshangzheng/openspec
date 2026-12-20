# Answers to common questions

**Living change:** Change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, and tasks as needed (including inserting or splitting tasks), following Org syntax and existing CLI steps.

Use this when the user asks how OpenSpec works or how to set it up. Check an answer against the CLI's own help (`tspec <command> --help`) before you rely on a flag.

## Where things live

- `tspec/specs/<capability>/spec.md`: how the system behaves today, as requirements with scenarios.
- `tspec/changes/<name>/`: one planned change. Usually `proposal.md`, `specs/` (the spec updates), `design.md` (optional), and `tasks.md`.
- Org-schema changes (`spec-driven-org`) keep `proposal.org`, `specs/**/*.org`, `design.org`, and `tasks.org`; every `.org` change document uses Org syntax, never Markdown syntax.
- `tspec/changes/archive/`: finished changes.
- `tspec/config.yaml`: the project's schema, `context` lines every agent reads, and per-artifact `rules`.
- Override the planning root with a repository-relative path (for example `.torcho/tspec/` via `TSPEC_DIR`). `tspec` does not modify `.gitignore` automatically; if `.torcho/` is ignored and you want to track planning docs, add `!.torcho/tspec/` manually.

## Checking things

- What is in progress: `tspec list`. The specs: `tspec list --specs`.
- Where one change stands: `tspec status --change "<name>"`.
- Read a change or a spec: `tspec show "<name>"`.
- Check the files are well formed: `tspec validate "<name>"`, or `tspec validate --all`.
- A dashboard of everything: `tspec view`.

## Setting things up

- Set up a project, or add an agent to it: `tspec init`.
- Choose which skills are installed: `tspec config profile`, then `tspec update` in each project.
- Refresh the skills after upgrading OpenSpec: `tspec update`.
- Teach agents something about this project: add a short line under `context` in `tspec/config.yaml`. Edit the file only after the user approves the wording.
- See or change the artifact workflow: `tspec schemas` lists the schemas, `tspec templates` shows where each artifact's template comes from.

## Stores

A store is a separate OpenSpec repository registered on this machine, for specs that live outside the code. `tspec store --help` lists its commands. Most commands accept `--store <id>` to work in a store instead of this project.

## Something is wrong

- Run `tspec doctor` and read what it reports.
