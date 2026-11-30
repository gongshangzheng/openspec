# OpenSpec Emacs Org Adapter

Emacs 28+ integration for reading and updating OpenSpec native Org tasks (`openspec task`) using built-in `json-parse-string` and `process-file` APIs.

## Setup

Add `editors/emacs` to `load-path` in your Emacs configuration (never modified automatically by OpenSpec):

```elisp
(add-to-list 'load-path "/path/to/openspec/editors/emacs")
(require 'openspec-org)
```

### Customization

- `openspec-org-cli-program` (default `"openspec"`): CLI binary name or path.
- `openspec-org-cli-extra-args` (default `nil`): Optional prefix args (e.g. set program to `"node"` and extra args to `("/path/to/bin/openspec.js")` when running from a source checkout).
- `openspec-org-store` (default `nil`): Optional store ID passed via `--store`.
- `openspec-org-confirm-function` (default `#'y-or-n-p`): Confirmation predicate invoked for structural mutations.

## Commands

### Direct Read & Non-Structural Commands

These commands invoke `openspec task ... --json` directly without a preview confirmation prompt:

- `openspec-org-list-tasks` (`change`)
- `openspec-org-show-task` (`change task-id &optional sections`)
- `openspec-org-next-task` (`change`)
- `openspec-org-ready` (`change`)
- `openspec-org-edit-task` (`change task-id &rest args`)
- `openspec-org-record-evidence` (`change task-id result body &optional summary recorded-at`)
- `openspec-org-mark-done` (`change task-id`)
- `openspec-org-reopen-task` (`change task-id &optional reason recorded-at`)

### Interactive Preview-Then-Confirm Structural Commands

These commands always execute `--preview --json` first without writing to disk, populate `*OpenSpec Preview*` with the summary, diff, and `previewHash`, prompt with `openspec-org-confirm-function`, abort cleanly if declined, and pass `--preview-hash <hash>` when approved:

- `openspec-org-create-task` (`change id title &rest args`)
- `openspec-org-remove-task` (`change task-id`)
- `openspec-org-reorder-tasks` (`change task-ids`)
- `openspec-org-move-task` (`change task-id &rest args`)
- `openspec-org-split-task` (`change task-id parts`)

## Project Enablement Switch

Set `adapters.emacs.enabled: false` in the resolved planning home's `openspec/config.yaml` (or the target store's `openspec/config.yaml` for `store:` pointer repositories) to disable Emacs adapter execution without affecting the CLI or skills:

```yaml
adapters:
  emacs:
    enabled: false
```

## Running ERT Tests

```sh
node build.js
emacs --batch -L editors/emacs -l editors/emacs/openspec-org-test.el -f ert-run-tests-batch-and-exit
```
