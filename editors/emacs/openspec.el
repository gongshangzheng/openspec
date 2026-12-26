;;; openspec.el --- Emacs integration for OpenSpec Org tasks -*- lexical-binding: t; -*-

;; Copyright (C) 2026 OpenSpec contributors
;; Version: 0.1.0
;; Package-Requires: ((emacs "28.1"))
;; Keywords: tools, outlines, org

;;; Commentary:

;; Native Emacs integration for torcho-spec Org task workflows (`tspec task`).
;;
;; Read-only queries and non-structural task mutations invoke
;; `tspec task ... --json' directly.  Structural task mutations
;; (`create', `remove', `reorder', `move', `split') always run
;; `--preview --json' first without modifying disk, render the summary, diff,
;; and `previewHash' in `*OpenSpec Preview*', request confirmation via
;; `openspec-confirm-function', abort cleanly on cancellation, and apply
;; only with `--preview-hash <hash>' so concurrent drift fails cleanly with
;; `preview_hash_mismatch'.
;;
;; Project enablement respects `adapters.emacs.enabled' from the resolved
;; planning home's `tspec/config.yaml' (including `store:' pointer
;; repositories and `openspec-store').
;;
;; Leaf-v1 task lists use TODO, DOING, VERIFY, and WAITING as active
;; states and DONE, CANCELLED, and ABORTED on the done side.  Call
;; `openspec-configure-org-task-states' in an Org buffer to install those
;; keywords and faces buffer-locally; this adapter never edits user config.

;;; Code:

(require 'cl-lib)
(require 'json)
(require 'subr-x)

(defgroup openspec nil
  "Emacs host adapter for OpenSpec native Org tasks."
  :group 'tools
  :prefix "openspec-")

(defcustom openspec-cli-program "tspec"
  "Executable name or path used to invoke the torcho-spec CLI."
  :type 'string
  :group 'openspec)

(defcustom openspec-cli-extra-args nil
  "Extra arguments prepended before torcho-spec CLI subcommands.
For example, set `openspec-cli-program' to \"node\" and this variable
to `(\"/path/to/bin/tspec.js\")' when running from a source checkout."
  :type '(repeat string)
  :group 'openspec)

(defcustom openspec-store nil
  "Optional OpenSpec store ID passed via `--store' to CLI commands.
When nil or empty, OpenSpec resolves the root from `default-directory'."
  :type '(choice (const :tag "Auto-detect" nil) string)
  :group 'openspec)

(defcustom openspec-confirm-function #'y-or-n-p
  "Predicate function called to confirm structural Org task mutations.
It receives a single prompt string and must return non-nil to proceed."
  :type 'function
  :group 'openspec)

(defcustom openspec-preview-buffer-name "*OpenSpec Preview*"
  "Buffer name used to display structural mutation previews."
  :type 'string
  :group 'openspec)

(defface openspec-task-verify-face
  '((t :foreground "#d35400" :weight bold))
  "Face used for VERIFY leaf tasks."
  :group 'openspec)

(defface openspec-task-waiting-face
  '((t :foreground "#8e44ad" :weight bold))
  "Face used for WAITING parent tasks."
  :group 'openspec)

(defface openspec-task-aborted-face
  '((t :foreground "#c0392b" :strike-through t))
  "Face used for ABORTED leaf tasks."
  :group 'openspec)

(defface openspec-kind-decision-face
  '((t :foreground "#2980b9" :weight bold))
  "Face used for `:KIND: decision' node values."
  :group 'openspec)

(defface openspec-kind-gate-face
  '((t :foreground "#b7950b" :weight bold))
  "Face used for `:KIND: gate' node values."
  :group 'openspec)

(defface openspec-kind-join-face
  '((t :foreground "#16a085" :weight bold))
  "Face used for `:KIND: join' node values."
  :group 'openspec)

(defface openspec-property-loop-face
  '((t :foreground "#7d3c98" :weight bold))
  "Face used for revision-loop property keys."
  :group 'openspec)

(defconst openspec-workflow-v1-font-lock-keywords
  '(("^:KIND:[ \t]+\\(decision\\)[ \t]*$" (1 'openspec-kind-decision-face prepend))
    ("^:KIND:[ \t]+\\(gate\\)[ \t]*$" (1 'openspec-kind-gate-face prepend))
    ("^:KIND:[ \t]+\\(join\\)[ \t]*$" (1 'openspec-kind-join-face prepend))
    ("^:\\(REVISITS\\|MAX_ROUNDS\\|UNTIL\\|ROUND\\):"
     (1 'openspec-property-loop-face prepend))
    ("^:\\(OPTIONS\\|BRANCH_[A-Za-z0-9_-]+\\|RESUME_STATE\\|CHECK\\|STAGE\\|JOIN_MODE\\):"
     (1 'font-lock-keyword-face prepend)))
  "Font-lock rules for `workflow-v1' node kinds and properties.")

(defcustom openspec-task-model-styles
  '(("workflow-v1"
     :directive "#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED"
     :todo-keywords ((sequence "TODO" "DOING" "VERIFY" "WAITING"
                               "|" "DONE" "CANCELLED" "ABORTED"))
     :todo-keyword-faces (("VERIFY" . openspec-task-verify-face)
                          ("WAITING" . openspec-task-waiting-face)
                          ("ABORTED" . openspec-task-aborted-face))
     :font-lock-keywords openspec-workflow-v1-font-lock-keywords))
  "Alist mapping `#+TSPEC_TASK_MODEL:' names to buffer-local Org style plists.
Each plist accepts `:directive', `:todo-keywords', `:todo-keyword-faces',
and `:font-lock-keywords' (either a keyword list or a symbol whose value is
a keyword list)."
  :type '(alist :key-type string :value-type plist)
  :group 'openspec)

(defconst openspec-task-state-directive
  (plist-get (cdr (assoc "workflow-v1" openspec-task-model-styles)) :directive)
  "Org state directive written by OpenSpec for workflow-v1 task lists.")

(defconst openspec-task-state-keywords
  (plist-get (cdr (assoc "workflow-v1" openspec-task-model-styles)) :todo-keywords)
  "Org TODO keyword sequence for workflow-v1 task lists.")

(defvar-local openspec--applied-font-lock-keywords nil
  "Font-lock rules last installed by `openspec-configure-org-task-states'.")

(defun openspec-org-task-model ()
  "Return the `#+TSPEC_TASK_MODEL:' value in the current buffer, or nil."
  (save-excursion
    (goto-char (point-min))
    (when (re-search-forward "^#\\+TSPEC_TASK_MODEL:[ \t]+\\([^ \t\r\n]+\\)[ \t]*$" nil t)
      (match-string-no-properties 1))))

(defun openspec-org-task-file-p ()
  "Return non-nil when the current buffer declares a registered task model."
  (when-let* ((model (openspec-org-task-model)))
    (and (assoc model openspec-task-model-styles) t)))

(defun openspec--resolve-font-lock-keywords (spec)
  "Resolve font-lock SPEC (a list of rules or symbol bound to one)."
  (if (and (symbolp spec) spec)
      (symbol-value spec)
    spec))

(defvar org-todo-keyword-faces)

(defun openspec-configure-org-task-states ()
  "Configure the current Org buffer from `openspec-task-model-styles'.
Installs buffer-local TODO keywords, keyword faces, and font-lock rules for
the declared `#+TSPEC_TASK_MODEL:'.  User configuration is never modified."
  (interactive)
  (let* ((model (openspec-org-task-model))
         (style (and model (cdr (assoc model openspec-task-model-styles)))))
    (cond
     ((null model)
      (when (called-interactively-p 'any)
        (message "OpenSpec: buffer has no #+TSPEC_TASK_MODEL: directive.")))
     ((null style)
      (message "OpenSpec: unregistered task model %S (no style configured)." model))
     (t
      (when-let* ((keywords (plist-get style :todo-keywords)))
        (setq-local org-todo-keywords keywords))
      (when-let* ((faces (plist-get style :todo-keyword-faces)))
        (setq-local org-todo-keyword-faces
                    (append faces
                            (cl-remove-if (lambda (entry)
                                            (assoc (car entry) faces))
                                          org-todo-keyword-faces))))
      (when openspec--applied-font-lock-keywords
        (font-lock-remove-keywords nil openspec--applied-font-lock-keywords))
      (let ((rules (openspec--resolve-font-lock-keywords
                    (plist-get style :font-lock-keywords))))
        (setq-local openspec--applied-font-lock-keywords rules)
        (when rules
          (font-lock-add-keywords nil rules 'append)))
      (when font-lock-mode
        (font-lock-flush))))))

(define-error 'openspec-error "OpenSpec Org error")
(define-error 'openspec-disabled-error "OpenSpec Emacs adapter disabled" 'openspec-error)
(define-error 'openspec-cli-error "OpenSpec CLI failed" 'openspec-error)

(defun openspec-error-data (err)
  "Return the structured plist attached to an `openspec-error' ERR, if any."
  (when (consp err)
    (cl-find-if #'listp (cdr err))))

(defun openspec-error-code (err)
  "Return the diagnostic error code from ERR, or nil."
  (plist-get (openspec-error-data err) :code))

(defun openspec-error-message (err)
  "Return the diagnostic message from ERR, or nil."
  (plist-get (openspec-error-data err) :message))

(defun openspec-error-fix (err)
  "Return the remediation hint from ERR, or nil."
  (plist-get (openspec-error-data err) :fix))

(defun openspec-error-target (err)
  "Return the diagnostic target from ERR, or nil."
  (plist-get (openspec-error-data err) :target))

(defun openspec--signal-error (symbol code message &optional fix target exit-code)
  "Signal SYMBOL with CODE, MESSAGE, FIX, TARGET, and EXIT-CODE diagnostics."
  (let* ((formatted (concat (format "[%s] %s" code message)
                            (if (and fix (not (string-empty-p fix)))
                                (format " (Fix: %s)" fix)
                              "")))
         (details (list :code code
                        :message message
                        :fix fix
                        :target target
                        :exit-code exit-code)))
    (signal symbol (list formatted details))))

(defun openspec--nonempty-string-p (value)
  "Return trimmed VALUE if VALUE is a non-empty string, otherwise nil."
  (when (stringp value)
    (let ((trimmed (string-trim value)))
      (unless (string-empty-p trimmed)
        trimmed))))

(defun openspec--parse-json (text)
  "Parse JSON TEXT into a plist, or signal `openspec-cli-error' on failure."
  (condition-case err
      (json-parse-string text
                         :object-type 'plist
                         :array-type 'list
                         :null-object nil
                         :false-object :false)
    (error
     (openspec--signal-error
      'openspec-cli-error
      "invalid_cli_json"
      (format "Failed to parse CLI JSON output: %s" (error-message-string err))))))

(defun openspec--try-parse-json (text)
  "Parse JSON TEXT into a Lisp plist, or return nil if TEXT is not valid JSON."
  (let ((trimmed (string-trim (or text ""))))
    (unless (string-empty-p trimmed)
      (condition-case nil
          (json-parse-string trimmed
                             :object-type 'plist
                             :array-type 'list
                             :null-object nil
                             :false-object :false)
        (error nil)))))

(defun openspec--signal-cli-failure (exit-code stdout stderr)
  "Inspect STDOUT and STDERR from a failed CLI run (EXIT-CODE) and signal error."
  (let ((found nil))
    (dolist (candidate (list stdout stderr))
      (unless found
        (let* ((parsed (openspec--try-parse-json candidate))
               (statuses (and (listp parsed) (plist-get parsed :status)))
               (first (and (listp statuses) (car statuses))))
          (when (and (listp first)
                     (stringp (plist-get first :code))
                     (stringp (plist-get first :message)))
            (setq found first)))))
    (if found
        (openspec--signal-error
         'openspec-cli-error
         (plist-get found :code)
         (plist-get found :message)
         (plist-get found :fix)
         (plist-get found :target)
         exit-code)
      (let* ((detail (or (openspec--nonempty-string-p stderr)
                         (openspec--nonempty-string-p stdout)
                         (format "CLI exited with code %s" exit-code))))
        (openspec--signal-error
         'openspec-cli-error
         "cli_execution_failed"
         detail
         nil
         nil
         exit-code)))))

(defun openspec--run-cli (args &optional allow-unready-json)
  "Execute OpenSpec CLI with ARGS and return parsed JSON plist.
When ALLOW-UNREADY-JSON is non-nil, a non-zero exit whose stdout is a
valid readiness JSON payload (containing `:ready' without `:status') is
returned instead of signaling an error."
  (let ((stdout-buf (generate-new-buffer " *openspec-stdout*"))
        (stderr-file (make-temp-file "openspec-stderr-"))
        (full-args (append openspec-cli-extra-args args)))
    (unwind-protect
        (let* ((exit-code
                (condition-case err
                    (apply #'process-file
                           openspec-cli-program
                           nil
                           (list stdout-buf stderr-file)
                           nil
                           full-args)
                  (error
                   (openspec--signal-error
                    'openspec-cli-error
                    "cli_spawn_failed"
                    (error-message-string err)))))
               (stdout (with-current-buffer stdout-buf (buffer-string)))
               (stderr (with-temp-buffer
                         (insert-file-contents stderr-file)
                         (buffer-string))))
          (if (eql exit-code 0)
              (openspec--parse-json (string-trim stdout))
            (let ((maybe-json (and allow-unready-json
                                   (openspec--try-parse-json stdout))))
              (if (and (listp maybe-json)
                       (plist-member maybe-json :ready)
                       (not (plist-member maybe-json :status)))
                  maybe-json
                (openspec--signal-cli-failure exit-code stdout stderr)))))
      (when (buffer-live-p stdout-buf)
        (kill-buffer stdout-buf))
      (when (file-exists-p stderr-file)
        (delete-file stderr-file)))))

(defun openspec--append-store-arg (args)
  "Append `--store <openspec-store>' to ARGS when configured."
  (let ((store (openspec--nonempty-string-p openspec-store)))
    (if store
        (append args (list "--store" store))
      args)))

;;; Project config & `adapters.emacs.enabled' resolution

(defun openspec--strip-yaml-comment (line)
  "Remove unquoted `# ...' trailing comments from YAML LINE."
  (let ((len (length line))
        (i 0)
        (in-single nil)
        (in-double nil)
        (escaped nil)
        (comment-pos nil))
    (while (and (< i len) (not comment-pos))
      (let ((ch (aref line i)))
        (cond
         (escaped (setq escaped nil))
         ((and in-double (eq ch ?\\)) (setq escaped t))
         ((and (not in-single) (eq ch ?\")) (setq in-double (not in-double)))
         ((and (not in-double) (eq ch ?\')) (setq in-single (not in-single)))
         ((and (not in-single) (not in-double) (eq ch ?#))
          (when (or (= i 0) (memq (aref line (1- i)) '(?\s ?\t)))
            (setq comment-pos i)))))
      (setq i (1+ i)))
    (if comment-pos
        (substring line 0 comment-pos)
      line)))

(defun openspec--unquote-yaml-scalar (raw)
  "Return `(VALUE . QUOTED-P)' for trimmed YAML scalar RAW."
  (let ((s (string-trim raw)))
    (cond
     ((and (>= (length s) 2) (eq (aref s 0) ?\") (eq (aref s (1- (length s))) ?\"))
      (cons (substring s 1 (1- (length s))) t))
     ((and (>= (length s) 2) (eq (aref s 0) ?\') (eq (aref s (1- (length s))) ?\'))
      (cons (substring s 1 (1- (length s))) t))
     (t (cons s nil)))))

(defun openspec--yaml-block-scalar-p (raw)
  "Return non-nil if RAW begins a YAML block scalar (`|' or `>')."
  (let ((s (string-trim raw)))
    (string-match-p "\\`[|>][+-0-9]*\\'" s)))

(defun openspec--parse-yaml-bool (raw)
  "Parse YAML 1.2 boolean RAW, returning `t', `:false', or `nil' if non-boolean."
  (pcase-let ((`(,val . ,quoted) (openspec--unquote-yaml-scalar raw)))
    (unless quoted
      (cond
       ((member val '("false" "False" "FALSE")) :false)
       ((member val '("true" "True" "TRUE")) t)
       (t nil)))))

(defun openspec--parse-flow-emacs-enabled (flow-str)
  "Extract `enabled' boolean from inline YAML flow mapping FLOW-STR, or nil."
  (when (string-match "{\\([^}]*\\)}" flow-str)
    (let ((inner (match-string 1 flow-str)))
      (when (string-match "\\benabled\\s-*:\\s-*\\([^,}]+\\)" inner)
        (openspec--parse-yaml-bool (match-string 1 inner))))))

(defun openspec--parse-yaml-config-file (config-path)
  "Read CONFIG-PATH and return plist `(:store STR :emacs-enabled BOOL)'."
  (let ((lines (with-temp-buffer
                 (insert-file-contents config-path)
                 (split-string (buffer-string) "\r?\n")))
        (stack nil)
        (block-key-indent nil)
        (store nil)
        (emacs-enabled nil))
    (dolist (raw-line lines)
      (let* ((no-comment (openspec--strip-yaml-comment raw-line))
             (trimmed (string-trim no-comment)))
        (cond
         ;; Blank / comment-only lines never terminate a block scalar.
         ((string-empty-p trimmed) nil)
         ;; Currently inside a block scalar (`|' or `>').
         ((and block-key-indent
               (> (string-match-p "[^ \t]" no-comment) block-key-indent))
          nil)
         (t
          (setq block-key-indent nil)
          (let ((indent (string-match-p "[^ \t]" no-comment)))
            ;; Pop keys at or deeper than the current indentation.
            (while (and stack (>= (caar stack) indent))
              (pop stack))
            (when (string-match "\\`\\([A-Za-z0-9_.-]+\\)\\s-*:\\(?:\\s-+\\(.*\\)\\)?\\'" trimmed)
              (let* ((key (match-string 1 trimmed))
                     (val (string-trim (or (match-string 2 trimmed) "")))
                     (path (append (mapcar #'cdr (reverse stack)) (list key))))
                (cond
                 ((openspec--yaml-block-scalar-p val)
                  (setq block-key-indent indent))
                 ((string-empty-p val)
                  (push (cons indent key) stack))
                 (t
                  (when (equal path '("store"))
                    (pcase-let ((`(,s . ,_) (openspec--unquote-yaml-scalar val)))
                      (unless (string-empty-p s)
                        (setq store s))))
                  (when (equal path '("adapters" "emacs" "enabled"))
                    (let ((parsed-bool (openspec--parse-yaml-bool val)))
                      (when parsed-bool
                        (setq emacs-enabled parsed-bool))))
                  ;; Support compact flow syntax on `emacs:' or `adapters:'.
                  (when (and (equal path '("adapters" "emacs"))
                             (string-prefix-p "{" val))
                    (let ((flow-bool (openspec--parse-flow-emacs-enabled val)))
                      (when flow-bool
                        (setq emacs-enabled flow-bool))))
                  (when (and (equal path '("adapters"))
                             (string-prefix-p "{" val)
                             (string-match "emacs\\s-*:\\s-*\\({[^}]*}\\)" val))
                    (let ((flow-bool (openspec--parse-flow-emacs-enabled
                                      (match-string 1 val))))
                      (when flow-bool
                        (setq emacs-enabled flow-bool)))))))))))))
    (list :store store :emacs-enabled emacs-enabled)))

(defun openspec--planning-dir-p (dir)
  "Return non-nil if DIR is a planning directory (not a store metadata dir)."
  (and (file-directory-p dir)
       (not (file-exists-p (expand-file-name ".openspec-store.yaml" dir)))))

(defun openspec--has-planning-shape-p (root-dir)
  "Return non-nil if ROOT-DIR/tspec contains `specs' or `changes' dirs."
  (let ((tspec-dir (expand-file-name "tspec" root-dir)))
    (or (openspec--planning-dir-p (expand-file-name "specs" tspec-dir))
        (openspec--planning-dir-p (expand-file-name "changes" tspec-dir)))))

(defun openspec--qualifying-openspec-root-p (dir)
  "Return non-nil if DIR contains a qualifying `tspec/' directory."
  (let ((tspec-dir (expand-file-name "tspec" dir)))
    (and (file-directory-p tspec-dir)
         (or (openspec--has-planning-shape-p dir)
             (file-regular-p (expand-file-name "config.yaml" tspec-dir))
             (file-regular-p (expand-file-name "project.md" tspec-dir))))))

(defun openspec--find-nearest-openspec-root (start-dir)
  "Locate the nearest ancestor of START-DIR containing a qualifying `tspec/'."
  (let ((found (locate-dominating-file
                (expand-file-name (or start-dir default-directory))
                #'openspec--qualifying-openspec-root-p)))
    (when found
      (directory-file-name (expand-file-name found)))))

(defun openspec--resolve-root-path-via-cli ()
  "Resolve the authoritative planning root path using `tspec change list --json'."
  (let* ((res (openspec--run-cli (openspec--append-store-arg '("change" "list" "--json"))))
         (root (plist-get res :root)))
    (plist-get root :path)))

(defun openspec--resolve-authoritative-config-path ()
  "Resolve the `tspec/config.yaml' path governing `adapters.emacs.enabled'."
  (let ((explicit-store (openspec--nonempty-string-p openspec-store)))
    (if explicit-store
        (let ((root-path (openspec--resolve-root-path-via-cli)))
          (when root-path
            (expand-file-name "tspec/config.yaml" root-path)))
      (let ((nearest (openspec--find-nearest-openspec-root default-directory)))
        (cond
         ((null nearest)
          (let ((root-path (openspec--resolve-root-path-via-cli)))
            (when root-path
              (expand-file-name "tspec/config.yaml" root-path))))
         ((openspec--has-planning-shape-p nearest)
          (expand-file-name "tspec/config.yaml" nearest))
         (t
          (let* ((local-config (expand-file-name "tspec/config.yaml" nearest))
                 (parsed (and (file-regular-p local-config)
                              (openspec--parse-yaml-config-file local-config))))
            (if (plist-get parsed :store)
                (let ((root-path (openspec--resolve-root-path-via-cli)))
                  (when root-path
                    (expand-file-name "tspec/config.yaml" root-path)))
              local-config))))))))

(defun openspec--ensure-adapter-enabled ()
  "Ensure `adapters.emacs.enabled' is not `false' in the resolved config."
  (let ((config-path (openspec--resolve-authoritative-config-path)))
    (when (and config-path (file-regular-p config-path))
      (let ((parsed (openspec--parse-yaml-config-file config-path)))
        (when (eq (plist-get parsed :emacs-enabled) :false)
          (openspec--signal-error
           'openspec-disabled-error
           "adapter_disabled"
           (format "Emacs OpenSpec adapter is disabled by adapters.emacs.enabled: false in %s"
                   config-path)
           (format "Set adapters.emacs.enabled to true (or remove it) in %s; CLI commands and skills remain available."
                   config-path)
           "adapters.emacs.enabled"))))))

;;; Interactive prompting & rendering helpers

(defun openspec--flatten-tree-nodes (nodes &optional prefix)
  "Flatten nested `tspec task tree' NODES in pre-order with `:position' added.
PREFIX is the parent hierarchical position string (e.g., \"1\")."
  (let ((index 0)
        (out nil))
    (dolist (node nodes)
      (setq index (1+ index))
      (let* ((pos (if prefix (format "%s.%d" prefix index) (number-to-string index)))
             (children (plist-get node :children))
             (entry (append (list :position pos) node)))
        (push entry out)
        (when children
          (dolist (child (openspec--flatten-tree-nodes children pos))
            (push child out)))))
    (nreverse out)))

(defun openspec--read-change ()
  "Prompt for an active OpenSpec change name."
  (let ((names nil))
    (condition-case nil
        (let* ((res (openspec--run-cli (openspec--append-store-arg '("change" "list" "--json"))))
               (changes (plist-get res :changes)))
          (setq names (delq nil (mapcar (lambda (c) (plist-get c :name)) changes))))
      (error nil))
    (if names
        (completing-read "Change: " names nil nil)
      (read-string "Change: "))))

(defun openspec--read-task-id (change &optional prompt)
  "Prompt by display position in CHANGE and return a stable selector."
  (let ((choices nil))
    (condition-case nil
        (let* ((res (openspec--run-cli
                     (openspec--append-store-arg
                      (list "task" "tree" "--depth" "100" "--identity-ids"
                            "--change" change "--json"))))
               (tasks (openspec--flatten-tree-nodes (plist-get res :nodes))))
          (setq choices
                (mapcar (lambda (task)
                          (let ((id (plist-get task :id)))
                            (cons (plist-get task :position)
                                  (if id (concat "id:" id) (plist-get task :shortId)))))
                        tasks)))
      (error nil))
    (let* ((label (or prompt "Task position or ID: "))
           (selected (if choices (completing-read label choices nil nil) (read-string label))))
      (or (cdr (assoc selected choices)) selected))))

(defun openspec--render-preview-buffer (preview-result)
  "Render PREVIEW-RESULT into `openspec-preview-buffer-name' and return buffer."
  (let ((buf (get-buffer-create openspec-preview-buffer-name)))
    (with-current-buffer buf
      (unless (derived-mode-p 'special-mode)
        (special-mode))
      (let ((inhibit-read-only t))
        (erase-buffer)
        (insert "OpenSpec Structural Preview\n")
        (insert (format "Operation:    %s\n" (or (plist-get preview-result :operation) "")))
        (insert (format "Change:       %s\n" (or (plist-get preview-result :change) "")))
        (insert (format "Source:       %s\n" (or (plist-get preview-result :sourcePath) "")))
        (insert (format "SnapshotHash: %s\n" (or (plist-get preview-result :snapshotHash) "")))
        (insert (format "PreviewHash:  %s\n" (or (plist-get preview-result :previewHash) "")))
        (insert (format "Summary:      %s\n\n" (or (plist-get preview-result :summary) "")))
        (insert (or (plist-get preview-result :diff) ""))
        (unless (bolp) (insert "\n"))
        (goto-char (point-min))))
    (unless noninteractive
      (display-buffer buf))
    buf))

(defun openspec--normalize-depends-on (value)
  "Convert VALUE (string or list of strings) into `--depends-on' CLI text."
  (cond
   ((stringp value) value)
   ((listp value) (mapconcat #'identity value ","))
   (t (format "%s" value))))

(defun openspec--build-task-command-args (subcommand change extra-args)
  "Construct CLI arguments for `tspec task SUBCOMMAND --change CHANGE --json'."
  (openspec--append-store-arg
   (append (list "task" subcommand)
           extra-args
           (list "--change" change "--json"))))

(defun openspec--run-structural-mutation (subcommand change mutation-args)
  "Preview, confirm, and apply structural task SUBCOMMAND for CHANGE.
MUTATION-ARGS are passed to both `--preview --json' and `--preview-hash <hash>'.
Returns the CLI apply plist on confirmation, or a cancellation plist when the
user declines via `openspec-confirm-function'."
  (openspec--ensure-adapter-enabled)
  (let* ((preview-args (openspec--build-task-command-args
                        subcommand change (append mutation-args '("--preview"))))
         (preview (openspec--run-cli preview-args))
         (preview-hash (plist-get preview :previewHash))
         (summary (or (plist-get preview :summary) (format "Apply %s" subcommand))))
    (unless (and (eq (plist-get preview :preview) t)
                 (eq (plist-get preview :applied) :false)
                 (openspec--nonempty-string-p preview-hash))
      (openspec--signal-error
       'openspec-cli-error
       "invalid_preview_response"
       "CLI preview response did not include previewHash."))
    (openspec--render-preview-buffer preview)
    (let ((approved (funcall openspec-confirm-function
                             (format "%s (previewHash %s)? "
                                     summary
                                     (substring preview-hash 0 (min 12 (length preview-hash)))))))
      (if (not approved)
          (progn
            (when (called-interactively-p 'any)
              (message "OpenSpec %s cancelled; no files modified." subcommand))
            (list :applied :false
                  :cancelled t
                  :decision 'cancelled
                  :operation (plist-get preview :operation)
                  :change change
                  :previewHash preview-hash))
        (let* ((apply-args (openspec--build-task-command-args
                            subcommand change
                            (append mutation-args (list "--preview-hash" preview-hash))))
               (result (openspec--run-cli apply-args)))
          (when (called-interactively-p 'any)
            (message "%s" (or (plist-get result :summary) "Applied.")))
          result)))))

;;; Read & non-structural commands (direct execution)

;;;###autoload
(defun openspec-list-tasks (change)
  "List native Org tasks for CHANGE via `tspec task tree'."
  (interactive (list (openspec--read-change)))
  (openspec--ensure-adapter-enabled)
  (let* ((res (openspec--run-cli
               (openspec--append-store-arg
                (list "task" "tree" "--depth" "100" "--identity-ids"
                      "--change" change "--json"))))
         (tasks (openspec--flatten-tree-nodes (plist-get res :nodes)))
         (payload (plist-put (copy-sequence res) :tasks tasks)))
    (when (called-interactively-p 'any)
      (let ((buf (get-buffer-create "*OpenSpec Tasks*")))
        (with-current-buffer buf
          (unless (derived-mode-p 'special-mode) (special-mode))
          (let ((inhibit-read-only t))
            (erase-buffer)
            (insert (format "OpenSpec Tasks (%s)\n\n" change))
            (if (null tasks)
                (insert "No Org tasks have been defined.\n")
              (dolist (task tasks)
                (insert (format "%-8s %-8s %s\n"
                                (plist-get task :position)
                                (plist-get task :state)
                                (plist-get task :title)))))
            (goto-char (point-min))))
        (unless noninteractive (display-buffer buf))))
    payload))

;;;###autoload
(defun openspec-show-task (change task-id &optional sections)
  "Show details for TASK-ID in CHANGE.
SECTIONS is a comma-separated list of description, criteria, evidence, custom."
  (interactive
   (let ((chg (openspec--read-change)))
     (list chg (openspec--read-task-id chg) nil)))
  (openspec--ensure-adapter-enabled)
  (let* ((args (append (list "task" "show" task-id "--change" change "--identity-ids" "--json")
                       (when (openspec--nonempty-string-p sections)
                         (list "--sections" (string-trim sections)))))
         (res (openspec--run-cli (openspec--append-store-arg args))))
    (when (called-interactively-p 'any)
      (let ((buf (get-buffer-create "*OpenSpec Task*"))
            (task (plist-get res :task)))
        (with-current-buffer buf
          (unless (derived-mode-p 'special-mode) (special-mode))
          (let ((inhibit-read-only t))
            (erase-buffer)
            (insert (format "%s %s %s\n"
                            (plist-get task :id)
                            (plist-get task :state)
                            (plist-get task :title)))
            (insert (format "Source: %s:%s\n"
                            (plist-get task :sourcePath)
                            (plist-get task :line)))
            (when (plist-get task :description)
              (insert (format "\nDescription:\n%s\n" (plist-get task :description))))
            (when (plist-get task :criteria)
              (insert (format "\nCriteria:\n%s\n" (plist-get task :criteria))))
            (when (plist-get task :evidence)
              (insert (format "\nEvidence:\n%s\n" (plist-get task :evidence))))
            (goto-char (point-min))))
        (unless noninteractive (display-buffer buf))))
    res))

;;;###autoload
(defun openspec-next-task (change)
  "Return the runnable task snapshot for CHANGE via `tspec task next --runnable'."
  (interactive (list (openspec--read-change)))
  (openspec--ensure-adapter-enabled)
  (let ((res (openspec--run-cli
              (openspec--append-store-arg
               (list "task" "next" "--runnable" "--identity-ids"
                     "--change" change "--json")))))
    (when (called-interactively-p 'any)
      (let* ((runnable (plist-get res :runnable))
             (state (plist-get runnable :state))
             (first (car (plist-get runnable :startable)))
             (task-id (and first (plist-get first :id))))
        (message "OpenSpec next (%s): %s%s"
                 change state (if task-id (format " (%s)" task-id) ""))))
    res))

;;;###autoload
(defun openspec-start-next-task (change)
  "Select and start the next task in CHANGE, returning CLI guidance."
  (interactive (list (openspec--read-change)))
  (openspec--ensure-adapter-enabled)
  (let* ((res (openspec--run-cli (openspec--build-task-command-args "next" change '("--start"))))
         (guidance (plist-get (plist-get (plist-get res :details) :guidance) :message)))
    (when (called-interactively-p 'any)
      (message "%s" (or guidance (plist-get res :summary))))
    res))

;;;###autoload
(defun openspec-start-task (change selector)
  "Start SELECTOR in CHANGE and return CLI guidance."
  (interactive (let ((change (openspec--read-change))) (list change (openspec--read-task-id change))))
  (openspec--ensure-adapter-enabled)
  (let* ((res (openspec--run-cli (openspec--build-task-command-args "start" change (list selector))))
         (guidance (plist-get (plist-get (plist-get res :details) :guidance) :message)))
    (when (called-interactively-p 'any)
      (message "%s" (or guidance (plist-get res :summary))))
    res))

;;;###autoload
(defun openspec-cancel-task (change selector reason)
  "Preview and confirm cancellation of SELECTOR in CHANGE with REASON."
  (interactive (let ((change (openspec--read-change)))
                 (list change (openspec--read-task-id change) (read-string "Cancellation reason: "))))
  (openspec--run-structural-mutation "cancel" change (list selector "--reason" reason)))

;;;###autoload
(defun openspec-ready (change)
  "Check whether all Org tasks in CHANGE are DONE with valid passing evidence."
  (interactive (list (openspec--read-change)))
  (openspec--ensure-adapter-enabled)
  (let ((res (openspec--run-cli
              (openspec--append-store-arg (list "task" "ready" "--change" change "--json"))
              t)))
    (when (called-interactively-p 'any)
      (message "OpenSpec ready (%s): %s (%s/%s verified DONE)"
               change
               (if (eq (plist-get res :ready) t) "yes" "no")
               (or (plist-get res :verifiedDoneCount) 0)
               (or (plist-get res :total) 0)))
    res))

(defun openspec--delivery-summary-line (tree-node parent-entry leaf-entry)
  "Format one delivery summary line for TREE-NODE using ready entries.
PARENT-ENTRY comes from `task ready --json' `:parents'; LEAF-ENTRY comes from
`:tasks'."
  (let ((title (plist-get tree-node :title)))
    (if parent-entry
        (let* ((summary (plist-get parent-entry :summary))
               (reason (plist-get parent-entry :reason))
               (closed (eq (plist-get parent-entry :closed) t))
               (status (if closed "" (format " [%s]" (or reason "open")))))
          (format "%s %s %s (%s/%s closed)%s"
                  (plist-get parent-entry :position)
                  (plist-get parent-entry :state)
                  title
                  (or (plist-get summary :closedLeafCount) 0)
                  (or (plist-get summary :leafCount) 0)
                  status))
      (let ((entry (or leaf-entry tree-node)))
        (format "%s %s %s"
                (or (plist-get entry :position) (plist-get tree-node :position))
                (plist-get entry :state)
                title)))))

;;;###autoload
(defun openspec-task-delivery-summary (change)
  "Return delivery summary lines for CHANGE from `task tree' and `task ready'.
Parent lines show the heading state, closed/leaf counts, and the CLI reason
when the parent is not closed."
  (interactive (list (openspec--read-change)))
  (openspec--ensure-adapter-enabled)
  (let* ((tree-res (openspec--run-cli
                    (openspec--append-store-arg
                     (list "task" "tree" "--depth" "100" "--identity-ids"
                           "--change" change "--json"))))
         (ready-res (openspec--run-cli
                     (openspec--append-store-arg
                      (list "task" "ready" "--change" change "--json"))
                     t))
         (flat-nodes (openspec--flatten-tree-nodes (plist-get tree-res :nodes)))
         (parent-by-id (make-hash-table :test 'equal))
         (leaf-by-id (make-hash-table :test 'equal)))
    (dolist (parent (plist-get ready-res :parents))
      (puthash (plist-get parent :taskId) parent parent-by-id))
    (dolist (leaf (plist-get ready-res :tasks))
      (puthash (plist-get leaf :taskId) leaf leaf-by-id))
    (let ((summary
           (mapconcat
            (lambda (node)
              (let ((id (plist-get node :id)))
                (openspec--delivery-summary-line
                 node
                 (gethash id parent-by-id)
                 (gethash id leaf-by-id))))
            flat-nodes
            "\n")))
      (when (called-interactively-p 'any)
        (let ((buf (get-buffer-create "*OpenSpec Delivery*")))
          (with-current-buffer buf
            (unless (derived-mode-p 'special-mode) (special-mode))
            (let ((inhibit-read-only t))
              (erase-buffer)
              (insert (format "OpenSpec Delivery (%s)\n\n%s\n" change summary))
              (goto-char (point-min))))
          (unless noninteractive (display-buffer buf))))
      summary)))

;;;###autoload
(defun openspec-edit-task (change task-id &rest args)
  "Directly edit non-structural fields of TASK-ID in CHANGE.
ARGS is a plist supporting `:title', `:description', `:criteria',
`:depends-on' (string or list of strings; nil clears dependencies),
`:custom' (list of `(TITLE . CONTENT)' pairs or \"TITLE=CONTENT\" strings),
and optional `:preview-hash'."
  (interactive
   (let* ((chg (openspec--read-change))
          (tid (openspec--read-task-id chg))
          (title (read-string "New title (leave empty to keep): "))
          (desc (read-string "New description (leave empty to keep): "))
          (crit (read-string "New criteria (leave empty to keep): ")))
     (nconc (list chg tid)
            (unless (string-empty-p title) (list :title title))
            (unless (string-empty-p desc) (list :description desc))
            (unless (string-empty-p crit) (list :criteria crit)))))
  (openspec--ensure-adapter-enabled)
  (let ((cli-args nil))
    (when (plist-member args :title)
      (setq cli-args (append cli-args (list "--title" (plist-get args :title)))))
    (when (plist-member args :description)
      (setq cli-args (append cli-args (list "--description" (plist-get args :description)))))
    (when (plist-member args :criteria)
      (setq cli-args (append cli-args (list "--criteria" (plist-get args :criteria)))))
    (when (plist-member args :depends-on)
      (setq cli-args (append cli-args
                             (list "--depends-on"
                                   (openspec--normalize-depends-on
                                    (plist-get args :depends-on))))))
    (dolist (entry (plist-get args :custom))
      (let ((spec (cond
                   ((stringp entry) entry)
                   ((consp entry) (format "%s=%s" (car entry) (cdr entry)))
                   (t (error "Invalid :custom entry: %S" entry)))))
        (setq cli-args (append cli-args (list "--custom" spec)))))
    (when-let* ((hash (openspec--nonempty-string-p (plist-get args :preview-hash))))
      (setq cli-args (append cli-args (list "--preview-hash" hash))))
    (let ((res (openspec--run-cli
                (openspec--build-task-command-args
                 "edit" change (cons task-id cli-args)))))
      (when (called-interactively-p 'any)
        (message "%s" (or (plist-get res :summary) "Edited task.")))
      res)))

;;;###autoload
(defun openspec-record-evidence (change task-id result body &optional summary recorded-at)
  "Append verification evidence for TASK-ID in CHANGE.
RESULT must be one of `\"pass\"', `\"fail\"', `\"partial\"', or `\"blocked\"'.
BODY is the verification evidence text.  Optional SUMMARY and RECORDED-AT
set `--summary' and `--recorded-at'."
  (interactive
   (let* ((chg (openspec--read-change))
          (tid (openspec--read-task-id chg))
          (res (completing-read "Result: " '("pass" "fail" "partial" "blocked") nil t))
          (body (read-string "Evidence body: "))
          (sum (read-string "Summary (optional): ")))
     (list chg tid res body (unless (string-empty-p sum) sum))))
  (openspec--ensure-adapter-enabled)
  (let* ((extra (append (list task-id "--result" result "--body" body)
                        (when (openspec--nonempty-string-p summary)
                          (list "--summary" summary))
                        (when (openspec--nonempty-string-p recorded-at)
                          (list "--recorded-at" recorded-at))))
         (res (openspec--run-cli
               (openspec--build-task-command-args "evidence" change extra))))
    (when (called-interactively-p 'any)
      (message "%s" (or (plist-get res :summary) "Recorded evidence.")))
    res))

;;;###autoload
(defun openspec-submit-task (change task-id)
  "Submit DOING TASK-ID in CHANGE for independent acceptance (DOING -> VERIFY)."
  (interactive
   (let ((chg (openspec--read-change)))
     (list chg (openspec--read-task-id chg))))
  (openspec--ensure-adapter-enabled)
  (let ((res (openspec--run-cli
              (openspec--build-task-command-args "submit" change (list task-id)))))
    (when (called-interactively-p 'any)
      (message "%s" (or (plist-get res :summary) "Submitted for acceptance.")))
    res))

;;;###autoload
(defun openspec-accept-task (change task-id recorder &optional recorded-at)
  "Accept VERIFY TASK-ID in CHANGE with independent RECORDER (VERIFY -> DONE).
RECORDER must be a non-empty string distinct from the task `:DRIVER:'."
  (interactive
   (let* ((chg (openspec--read-change))
          (tid (openspec--read-task-id chg))
          (rec (read-string "Independent recorder: ")))
     (list chg tid rec)))
  (openspec--ensure-adapter-enabled)
  (let ((trimmed-recorder (openspec--nonempty-string-p recorder)))
    (unless trimmed-recorder
      (openspec--signal-error
       'openspec-error
       "missing_recorder"
       "Independent acceptance requires an explicit non-empty recorder."
       "Pass a recorder distinct from the task :DRIVER:."))
    (let* ((extra (append (list task-id "--recorder" trimmed-recorder)
                          (when (openspec--nonempty-string-p recorded-at)
                            (list "--recorded-at" recorded-at))))
           (res (openspec--run-cli
                 (openspec--build-task-command-args "accept" change extra))))
      (when (called-interactively-p 'any)
        (message "%s" (or (plist-get res :summary) "Accepted task.")))
      res)))

;;;###autoload
(defun openspec-mark-done (change task-id recorder &optional recorded-at)
  "Submit TASK-ID in CHANGE and accept it as DONE with independent RECORDER.
Calls `openspec-submit-task' (DOING -> VERIFY) followed by
`openspec-accept-task' (VERIFY -> DONE).  Signals `openspec-error' when
RECORDER is omitted or blank."
  (interactive
   (let* ((chg (openspec--read-change))
          (tid (openspec--read-task-id chg))
          (rec (read-string "Independent recorder: ")))
     (list chg tid rec)))
  (unless (openspec--nonempty-string-p recorder)
    (openspec--signal-error
     'openspec-error
     "missing_recorder"
     "Marking a task DONE requires an explicit independent recorder."
     "Pass a recorder distinct from the task :DRIVER:, or call openspec-submit-task and openspec-accept-task separately."))
  (openspec-submit-task change task-id)
  (openspec-accept-task change task-id recorder recorded-at))

;;;###autoload
(defun openspec-reopen-task (change task-id &optional reason recorded-at)
  "Reopen DONE TASK-ID in CHANGE back to TODO with optional REASON and RECORDED-AT."
  (interactive
   (let* ((chg (openspec--read-change))
          (tid (openspec--read-task-id chg))
          (why (read-string "Reopen reason (optional): ")))
     (list chg tid (unless (string-empty-p why) why))))
  (openspec--ensure-adapter-enabled)
  (let* ((extra (append (list task-id)
                        (when (openspec--nonempty-string-p reason)
                          (list "--reason" reason))
                        (when (openspec--nonempty-string-p recorded-at)
                          (list "--recorded-at" recorded-at))))
         (res (openspec--run-cli
               (openspec--build-task-command-args "reopen" change extra))))
    (when (called-interactively-p 'any)
      (message "%s" (or (plist-get res :summary) "Reopened task.")))
    res))

;;; Structural commands (interactive preview-then-confirm)

;;;###autoload
(defun openspec-create-task (change id title &rest args)
  "Create Org task at position ID with TITLE in CHANGE after preview approval.
ARGS supports `:description', `:criteria', and `:depends-on'."
  (interactive
   (let* ((chg (openspec--read-change))
          (tid (read-string "New task position: "))
          (ttl (read-string "Title: "))
          (desc (read-string "Description (optional): "))
          (crit (read-string "Criteria (optional): "))
          (deps (read-string "Depends on (comma-separated selectors, optional): ")))
     (nconc (list chg tid ttl)
            (unless (string-empty-p desc) (list :description desc))
            (unless (string-empty-p crit) (list :criteria crit))
            (unless (string-empty-p deps) (list :depends-on deps)))))
  (let ((cli-args (list "--id" id "--title" title)))
    (when (plist-member args :description)
      (setq cli-args (append cli-args (list "--description" (plist-get args :description)))))
    (when (plist-member args :criteria)
      (setq cli-args (append cli-args (list "--criteria" (plist-get args :criteria)))))
    (when (plist-member args :depends-on)
      (setq cli-args (append cli-args
                             (list "--depends-on"
                                   (openspec--normalize-depends-on
                                    (plist-get args :depends-on))))))
    (openspec--run-structural-mutation "create" change cli-args)))

;;;###autoload
(defun openspec-remove-task (change task-id)
  "Remove TODO TASK-ID in CHANGE after interactive preview approval."
  (interactive
   (let ((chg (openspec--read-change)))
     (list chg (openspec--read-task-id chg "Task ID to remove: "))))
  (openspec--run-structural-mutation "remove" change (list task-id)))

;;;###autoload
(defun openspec-reorder-tasks (change task-ids)
  "Reorder sibling TASK-IDS under the same parent in CHANGE after preview approval."
  (interactive
   (let* ((chg (openspec--read-change))
          (raw (read-string "Task selectors in desired order (space or comma separated): ")))
     (list chg (split-string raw "[ ,]+" t))))
  (openspec--run-structural-mutation "reorder" change task-ids))

;;;###autoload
(defun openspec-move-task (change task-id &rest args)
  "Move TASK-ID in CHANGE after interactive preview approval.
ARGS supports `:position', `:before', and `:after'."
  (interactive
   (let* ((chg (openspec--read-change))
          (tid (openspec--read-task-id chg "Task selector to move: "))
          (pos (read-string "Top-level position (start/end, optional): "))
          (bef (read-string "Before task selector (optional): "))
          (aft (read-string "After task selector (optional): ")))
     (nconc (list chg tid)
            (unless (string-empty-p pos) (list :position pos))
            (unless (string-empty-p bef) (list :before bef))
            (unless (string-empty-p aft) (list :after aft)))))
  (let ((cli-args (list task-id)))
    (when-let* ((position (openspec--nonempty-string-p (plist-get args :position))))
      (setq cli-args (append cli-args (list "--position" position))))
    (when-let* ((before (openspec--nonempty-string-p (plist-get args :before))))
      (setq cli-args (append cli-args (list "--before" before))))
    (when-let* ((after (openspec--nonempty-string-p (plist-get args :after))))
      (setq cli-args (append cli-args (list "--after" after))))
    (openspec--run-structural-mutation "move" change cli-args)))

(defun openspec--encode-split-part (part)
  "Encode split PART (string, plist, or alist) as a CLI `--into' argument."
  (cond
   ((stringp part) part)
   ((and (listp part) (keywordp (car part)))
    (let ((ht (make-hash-table :test 'equal)))
      (when-let* ((id (plist-get part :id))) (puthash "id" id ht))
      (when-let* ((title (plist-get part :title))) (puthash "title" title ht))
      (when-let* ((desc (plist-get part :description))) (puthash "description" desc ht))
      (when-let* ((crit (plist-get part :criteria))) (puthash "criteria" crit ht))
      (when (plist-member part :depends-on)
        (let ((deps (plist-get part :depends-on)))
          (puthash "dependsOn" (vconcat (if (stringp deps) (split-string deps "," t) deps)) ht)))
      (json-serialize ht)))
   ((listp part)
    (json-serialize part))
   (t
    (error "Invalid split part specification: %S" part))))

;;;###autoload
(defun openspec-split-task (change task-id parts &optional mode redirects)
  "Split TODO TASK-ID in CHANGE into PARTS after interactive preview approval.
PARTS is a list of at least two replacement specs (`\"id=title\"', JSON strings,
plists, or alists). MODE selects children or siblings. REDIRECTS is a list
of selector=part-labels arguments for sibling replacements."
  (interactive
   (let* ((chg (openspec--read-change))
          (tid (openspec--read-task-id chg "Task ID to split: "))
          (p1 (read-string "First replacement (<id>=<title>): "))
          (p2 (read-string "Second replacement (<id>=<title>): "))
          (more nil)
          (extra ""))
     (while (not (string-empty-p
                  (setq extra (read-string "Additional replacement (<id>=<title>, empty to finish): "))))
       (push extra more))
     (list chg tid (append (list p1 p2) (nreverse more)))))
  (let ((cli-args (list task-id)))
    (when mode (setq cli-args (append cli-args (list "--mode" mode))))
    (dolist (redirect redirects)
      (setq cli-args (append cli-args (list "--redirect" redirect))))
    (dolist (part parts)
      (setq cli-args (append cli-args (list "--into" (openspec--encode-split-part part)))))
    (openspec--run-structural-mutation "split" change cli-args)))

(provide 'openspec)
;;; openspec.el ends here
