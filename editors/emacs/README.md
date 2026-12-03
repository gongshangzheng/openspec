# OpenSpec Emacs Org Adapter

Emacs 28+ integration for reading and updating OpenSpec native Org tasks (`openspec task`) using built-in `json-parse-string` and `process-file` APIs.

## Setup

Add `editors/emacs` to `load-path` in your Emacs configuration (never modified automatically by OpenSpec):

```elisp
(add-to-list 'load-path "/path/to/openspec/editors/emacs")
(require 'openspec)
```

### Customization

- `openspec-cli-program` (default `"openspec"`): CLI binary name or path.
- `openspec-cli-extra-args` (default `nil`): Optional prefix args (e.g. set program to `"node"` and extra args to `("/path/to/bin/openspec.js")` when running from a source checkout).
- `openspec-store` (default `nil`): Optional store ID passed via `--store`.
- `openspec-confirm-function` (default `#'y-or-n-p`): Confirmation predicate invoked for structural mutations.

#### Org TODO keywords and faces

`tasks.org` files open with `#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED`
from the `spec-driven-org` template.  To teach your global Org setup the same
states and color the failure states, load the adapter and add:

```elisp
(with-eval-after-load 'org
  (setq org-todo-keywords openspec-org-todo-keywords)
  (setq org-todo-keyword-faces
        (append openspec-org-todo-keyword-faces org-todo-keyword-faces)))
```

`WAITING` is unfinished and only appears on parent tasks whose subtree contains
an `ABORTED` leaf; `ABORTED` is on the completion side but marks the leaf task
that failed.  Keep `WAITING` before the `|` separator and `ABORTED` after it so
Org groups them as unfinished and finished states; merge the list with your own
keywords instead of replacing them if you define additional states.

## Commands

### Direct Read & Non-Structural Commands

These commands invoke `openspec task ... --json` directly without a preview confirmation prompt:

- `openspec-list-tasks` (`change`)
- `openspec-show-task` (`change task-id &optional sections`)
- `openspec-next-task` (`change`)
- `openspec-ready` (`change`)
- `openspec-edit-task` (`change task-id &rest args`)
- `openspec-record-evidence` (`change task-id result body &optional summary recorded-at`)
- `openspec-mark-done` (`change task-id`)
- `openspec-reopen-task` (`change task-id &optional reason recorded-at`)

### Interactive Preview-Then-Confirm Structural Commands

These commands always execute `--preview --json` first without writing to disk, populate `*OpenSpec Preview*` with the summary, diff, and `previewHash`, prompt with `openspec-confirm-function`, abort cleanly if declined, and pass `--preview-hash <hash>` when approved:

- `openspec-create-task` (`change id title &rest args`)
- `openspec-remove-task` (`change task-id`)
- `openspec-reorder-tasks` (`change task-ids`)
- `openspec-move-task` (`change task-id &rest args`)
- `openspec-split-task` (`change task-id parts`)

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
emacs --batch -L editors/emacs -l editors/emacs/openspec-test.el -f ert-run-tests-batch-and-exit
```
