# torcho-spec (tspec) Emacs Org Adapter

Emacs 28+ integration for reading and updating torcho-spec native Org tasks (`tspec task`) using built-in `json-parse-string` and `process-file` APIs.

## Setup

Add `editors/emacs` to `load-path` in your Emacs configuration (never modified automatically by torcho-spec):

```elisp
(add-to-list 'load-path "/path/to/torcho-spec/editors/emacs")
(require 'openspec)
```

### Org task states

Leaf-v1 task lists use `TODO`, `DOING`, `VERIFY`, and `WAITING` as active states, and `DONE`, `CANCELLED`, and `ABORTED` on the done side. Add the following snippet to your own Emacs configuration if you want arbitrary Org buffers to recognize these keywords. The adapter never edits user configuration; `openspec-configure-org-task-states` only sets buffer-local variables.

```elisp
(add-hook 'org-mode-hook
          (lambda ()
            (when (and (buffer-file-name)
                       (openspec-org-task-file-p))
              (openspec-configure-org-task-states))))
```

The adapter defines `openspec-task-waiting-face` and `openspec-task-aborted-face`, and `openspec-configure-org-task-states` sets buffer-local `org-todo-keywords` and `org-todo-keyword-faces`. The directive it expects matches the `#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED` line written into new `tasks.org` files.

### Customization

- `openspec-cli-program` (default `"tspec"`): CLI binary name or path.
- `openspec-cli-extra-args` (default `nil`): Optional prefix args (e.g. set program to `"node"` and extra args to `("/path/to/bin/tspec.js")` when running from a source checkout).
- `openspec-store` (default `nil`): Optional store ID passed via `--store`.
- `openspec-confirm-function` (default `#'y-or-n-p`): Confirmation predicate invoked for structural mutations.

## Commands

### Direct Read & Non-Structural Commands

These commands invoke `tspec task ... --json` directly without a preview confirmation prompt:

- `openspec-list-tasks` (`change`)
- `openspec-show-task` (`change task-id &optional sections`)
- `openspec-next-task` (`change`)
- `openspec-ready` (`change`)
- `openspec-task-delivery-summary` (`change`)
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

Set `adapters.emacs.enabled: false` in the resolved planning home's `tspec/config.yaml` (or the target store's `tspec/config.yaml` for `store:` pointer repositories) to disable Emacs adapter execution without affecting the CLI or skills:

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
