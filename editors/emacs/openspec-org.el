;;; openspec-org.el --- Emacs integration for OpenSpec Org tasks -*- lexical-binding: t; -*-

;; Copyright (C) 2026 OpenSpec contributors
;; Version: 0.1.0
;; Package-Requires: ((emacs "28.1"))
;; Keywords: tools, outlines, org

;;; Commentary:

;; Native Emacs integration for OpenSpec Org task workflows (`openspec task`).
;;
;; Read-only queries and non-structural task mutations invoke
;; `openspec task ... --json` directly.  Structural task mutations
;; (`create', `remove', `reorder', `move', `split') always run
;; `--preview --json' first without modifying disk, render the summary, diff,
;; and `previewHash' in `*OpenSpec Preview*', request confirmation via
;; `openspec-org-confirm-function', abort cleanly on cancellation, and apply
;; only with `--preview-hash <hash>' so concurrent drift fails cleanly with
;; `preview_hash_mismatch'.
;;
;; Project enablement respects `adapters.emacs.enabled' from the resolved
;; planning home's `openspec/config.yaml' (including `store:' pointer
;; repositories and `openspec-org-store').

;;; Code:

(require 'cl-lib)
(require 'json)
(require 'subr-x)

(defgroup openspec-org nil
  "Emacs host adapter for OpenSpec native Org tasks."
  :group 'tools
  :prefix "openspec-org-")

(defcustom openspec-org-cli-program "openspec"
  "Executable name or path used to invoke the OpenSpec CLI."
  :type 'string
  :group 'openspec-org)

(defcustom openspec-org-cli-extra-args nil
  "Extra arguments prepended before OpenSpec CLI subcommands.
For example, set `openspec-org-cli-program' to \"node\" and this variable
to `(\"/path/to/bin/openspec.js\")' when running from a source checkout."
  :type '(repeat string)
  :group 'openspec-org)

(defcustom openspec-org-store nil
  "Optional OpenSpec store ID passed via `--store' to CLI commands.
When nil or empty, OpenSpec resolves the root from `default-directory'."
  :type '(choice (const :tag "Auto-detect" nil) string)
  :group 'openspec-org)

(defcustom openspec-org-confirm-function #'y-or-n-p
  "Predicate function called to confirm structural Org task mutations.
It receives a single prompt string and must return non-nil to proceed."
  :type 'function
  :group 'openspec-org)

(defcustom openspec-org-preview-buffer-name "*OpenSpec Preview*"
  "Buffer name used to display structural mutation previews."
  :type 'string
  :group 'openspec-org)

(define-error 'openspec-org-error "OpenSpec Org error")
(define-error 'openspec-org-disabled-error "OpenSpec Emacs adapter disabled" 'openspec-org-error)
(define-error 'openspec-org-cli-error "OpenSpec CLI failed" 'openspec-org-error)

(defun openspec-org-error-data (err)
  "Return the structured plist attached to an `openspec-org-error' ERR, if any."
  (when (consp err)
    (cl-find-if #'listp (cdr err))))

(defun openspec-org-error-code (err)
  "Return the diagnostic error code from ERR, or nil."
  (plist-get (openspec-org-error-data err) :code))

(defun openspec-org-error-message (err)
  "Return the diagnostic message from ERR, or nil."
  (plist-get (openspec-org-error-data err) :message))

(defun openspec-org-error-fix (err)
  "Return the remediation hint from ERR, or nil."
  (plist-get (openspec-org-error-data err) :fix))

(defun openspec-org-error-target (err)
  "Return the diagnostic target from ERR, or nil."
  (plist-get (openspec-org-error-data err) :target))

(defun openspec-org--signal-error (symbol code message &optional fix target exit-code)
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

(defun openspec-org--nonempty-string-p (value)
  "Return trimmed VALUE if VALUE is a non-empty string, otherwise nil."
  (when (stringp value)
    (let ((trimmed (string-trim value)))
      (unless (string-empty-p trimmed)
        trimmed))))

(defun openspec-org--parse-json (text)
  "Parse JSON TEXT into a plist, or signal `openspec-org-cli-error' on failure."
  (condition-case err
      (json-parse-string text
                         :object-type 'plist
                         :array-type 'list
                         :null-object nil
                         :false-object :false)
    (error
     (openspec-org--signal-error
      'openspec-org-cli-error
      "invalid_cli_json"
      (format "Failed to parse CLI JSON output: %s" (error-message-string err))))))

(defun openspec-org--try-parse-json (text)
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

(defun openspec-org--signal-cli-failure (exit-code stdout stderr)
  "Inspect STDOUT and STDERR from a failed CLI run (EXIT-CODE) and signal error."
  (let ((found nil))
    (dolist (candidate (list stdout stderr))
      (unless found
        (let* ((parsed (openspec-org--try-parse-json candidate))
               (statuses (and (listp parsed) (plist-get parsed :status)))
               (first (and (listp statuses) (car statuses))))
          (when (and (listp first)
                     (stringp (plist-get first :code))
                     (stringp (plist-get first :message)))
            (setq found first)))))
    (if found
        (openspec-org--signal-error
         'openspec-org-cli-error
         (plist-get found :code)
         (plist-get found :message)
         (plist-get found :fix)
         (plist-get found :target)
         exit-code)
      (let* ((detail (or (openspec-org--nonempty-string-p stderr)
                         (openspec-org--nonempty-string-p stdout)
                         (format "CLI exited with code %s" exit-code))))
        (openspec-org--signal-error
         'openspec-org-cli-error
         "cli_execution_failed"
         detail
         nil
         nil
         exit-code)))))

(defun openspec-org--run-cli (args &optional allow-unready-json)
  "Execute OpenSpec CLI with ARGS and return parsed JSON plist.
When ALLOW-UNREADY-JSON is non-nil, a non-zero exit whose stdout is a
valid readiness JSON payload (containing `:ready' without `:status') is
returned instead of signaling an error."
  (let ((stdout-buf (generate-new-buffer " *openspec-org-stdout*"))
        (stderr-file (make-temp-file "openspec-org-stderr-"))
        (full-args (append openspec-org-cli-extra-args args)))
    (unwind-protect
        (let* ((exit-code
                (condition-case err
                    (apply #'process-file
                           openspec-org-cli-program
                           nil
                           (list stdout-buf stderr-file)
                           nil
                           full-args)
                  (error
                   (openspec-org--signal-error
                    'openspec-org-cli-error
                    "cli_spawn_failed"
                    (error-message-string err)))))
               (stdout (with-current-buffer stdout-buf (buffer-string)))
               (stderr (with-temp-buffer
                         (insert-file-contents stderr-file)
                         (buffer-string))))
          (if (eql exit-code 0)
              (openspec-org--parse-json (string-trim stdout))
            (let ((maybe-json (and allow-unready-json
                                   (openspec-org--try-parse-json stdout))))
              (if (and (listp maybe-json)
                       (plist-member maybe-json :ready)
                       (not (plist-member maybe-json :status)))
                  maybe-json
                (openspec-org--signal-cli-failure exit-code stdout stderr)))))
      (when (buffer-live-p stdout-buf)
        (kill-buffer stdout-buf))
      (when (file-exists-p stderr-file)
        (delete-file stderr-file)))))

(defun openspec-org--append-store-arg (args)
  "Append `--store <openspec-org-store>' to ARGS when configured."
  (let ((store (openspec-org--nonempty-string-p openspec-org-store)))
    (if store
        (append args (list "--store" store))
      args)))

;;; Project config & `adapters.emacs.enabled' resolution

(defun openspec-org--strip-yaml-comment (line)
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

(defun openspec-org--unquote-yaml-scalar (raw)
  "Return `(VALUE . QUOTED-P)' for trimmed YAML scalar RAW."
  (let ((s (string-trim raw)))
    (cond
     ((and (>= (length s) 2) (eq (aref s 0) ?\") (eq (aref s (1- (length s))) ?\"))
      (cons (substring s 1 (1- (length s))) t))
     ((and (>= (length s) 2) (eq (aref s 0) ?\') (eq (aref s (1- (length s))) ?\'))
      (cons (substring s 1 (1- (length s))) t))
     (t (cons s nil)))))

(defun openspec-org--yaml-block-scalar-p (raw)
  "Return non-nil if RAW begins a YAML block scalar (`|' or `>')."
  (let ((s (string-trim raw)))
    (string-match-p "\\`[|>][+-0-9]*\\'" s)))

(defun openspec-org--parse-yaml-bool (raw)
  "Parse YAML 1.2 boolean RAW, returning `t', `:false', or `nil' if non-boolean."
  (pcase-let ((`(,val . ,quoted) (openspec-org--unquote-yaml-scalar raw)))
    (unless quoted
      (cond
       ((member val '("false" "False" "FALSE")) :false)
       ((member val '("true" "True" "TRUE")) t)
       (t nil)))))

(defun openspec-org--parse-flow-emacs-enabled (flow-str)
  "Extract `enabled' boolean from inline YAML flow mapping FLOW-STR, or nil."
  (when (string-match "{\\([^}]*\\)}" flow-str)
    (let ((inner (match-string 1 flow-str)))
      (when (string-match "\\benabled\\s-*:\\s-*\\([^,}]+\\)" inner)
        (openspec-org--parse-yaml-bool (match-string 1 inner))))))

(defun openspec-org--parse-yaml-config-file (config-path)
  "Read CONFIG-PATH and return plist `(:store STR :emacs-enabled BOOL)'."
  (let ((lines (with-temp-buffer
                 (insert-file-contents config-path)
                 (split-string (buffer-string) "\r?\n")))
        (stack nil)
        (block-key-indent nil)
        (store nil)
        (emacs-enabled nil))
    (dolist (raw-line lines)
      (let* ((no-comment (openspec-org--strip-yaml-comment raw-line))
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
                 ((openspec-org--yaml-block-scalar-p val)
                  (setq block-key-indent indent))
                 ((string-empty-p val)
                  (push (cons indent key) stack))
                 (t
                  (when (equal path '("store"))
                    (pcase-let ((`(,s . ,_) (openspec-org--unquote-yaml-scalar val)))
                      (unless (string-empty-p s)
                        (setq store s))))
                  (when (equal path '("adapters" "emacs" "enabled"))
                    (let ((parsed-bool (openspec-org--parse-yaml-bool val)))
                      (when parsed-bool
                        (setq emacs-enabled parsed-bool))))
                  ;; Support compact flow syntax on `emacs:' or `adapters:'.
                  (when (and (equal path '("adapters" "emacs"))
                             (string-prefix-p "{" val))
                    (let ((flow-bool (openspec-org--parse-flow-emacs-enabled val)))
                      (when flow-bool
                        (setq emacs-enabled flow-bool))))
                  (when (and (equal path '("adapters"))
                             (string-prefix-p "{" val)
                             (string-match "emacs\\s-*:\\s-*\\({[^}]*}\\)" val))
                    (let ((flow-bool (openspec-org--parse-flow-emacs-enabled
                                      (match-string 1 val))))
                      (when flow-bool
                        (setq emacs-enabled flow-bool)))))))))))))
    (list :store store :emacs-enabled emacs-enabled)))

(defun openspec-org--planning-dir-p (dir)
  "Return non-nil if DIR is a planning directory (not a store metadata dir)."
  (and (file-directory-p dir)
       (not (file-exists-p (expand-file-name ".openspec-store.yaml" dir)))))

(defun openspec-org--has-planning-shape-p (root-dir)
  "Return non-nil if ROOT-DIR/openspec contains `specs' or `changes' dirs."
  (let ((openspec-dir (expand-file-name "openspec" root-dir)))
    (or (openspec-org--planning-dir-p (expand-file-name "specs" openspec-dir))
        (openspec-org--planning-dir-p (expand-file-name "changes" openspec-dir)))))

(defun openspec-org--qualifying-openspec-root-p (dir)
  "Return non-nil if DIR contains a qualifying `openspec/' directory."
  (let ((openspec-dir (expand-file-name "openspec" dir)))
    (and (file-directory-p openspec-dir)
         (or (openspec-org--has-planning-shape-p dir)
             (file-regular-p (expand-file-name "config.yaml" openspec-dir))
             (file-regular-p (expand-file-name "project.md" openspec-dir))))))

(defun openspec-org--find-nearest-openspec-root (start-dir)
  "Locate the nearest ancestor of START-DIR containing a qualifying `openspec/'."
  (let ((found (locate-dominating-file
                (expand-file-name (or start-dir default-directory))
                #'openspec-org--qualifying-openspec-root-p)))
    (when found
      (directory-file-name (expand-file-name found)))))

(defun openspec-org--resolve-root-path-via-cli ()
  "Resolve the authoritative planning root path using `openspec list --json'."
  (let* ((res (openspec-org--run-cli (openspec-org--append-store-arg '("list" "--json"))))
         (root (plist-get res :root)))
    (plist-get root :path)))

(defun openspec-org--resolve-authoritative-config-path ()
  "Resolve the `openspec/config.yaml' path governing `adapters.emacs.enabled'."
  (let ((explicit-store (openspec-org--nonempty-string-p openspec-org-store)))
    (if explicit-store
        (let ((root-path (openspec-org--resolve-root-path-via-cli)))
          (when root-path
            (expand-file-name "openspec/config.yaml" root-path)))
      (let ((nearest (openspec-org--find-nearest-openspec-root default-directory)))
        (cond
         ((null nearest)
          (let ((root-path (openspec-org--resolve-root-path-via-cli)))
            (when root-path
              (expand-file-name "openspec/config.yaml" root-path))))
         ((openspec-org--has-planning-shape-p nearest)
          (expand-file-name "openspec/config.yaml" nearest))
         (t
          (let* ((local-config (expand-file-name "openspec/config.yaml" nearest))
                 (parsed (and (file-regular-p local-config)
                              (openspec-org--parse-yaml-config-file local-config))))
            (if (plist-get parsed :store)
                (let ((root-path (openspec-org--resolve-root-path-via-cli)))
                  (when root-path
                    (expand-file-name "openspec/config.yaml" root-path)))
              local-config))))))))

(defun openspec-org--ensure-adapter-enabled ()
  "Ensure `adapters.emacs.enabled' is not `false' in the resolved config."
  (let ((config-path (openspec-org--resolve-authoritative-config-path)))
    (when (and config-path (file-regular-p config-path))
      (let ((parsed (openspec-org--parse-yaml-config-file config-path)))
        (when (eq (plist-get parsed :emacs-enabled) :false)
          (openspec-org--signal-error
           'openspec-org-disabled-error
           "adapter_disabled"
           (format "Emacs OpenSpec adapter is disabled by adapters.emacs.enabled: false in %s"
                   config-path)
           (format "Set adapters.emacs.enabled to true (or remove it) in %s; CLI commands and skills remain available."
                   config-path)
           "adapters.emacs.enabled"))))))

;;; Interactive prompting & rendering helpers

(defun openspec-org--read-change ()
  "Prompt for an active OpenSpec change name."
  (let ((names nil))
    (condition-case nil
        (let* ((res (openspec-org--run-cli (openspec-org--append-store-arg '("list" "--json"))))
               (changes (plist-get res :changes)))
          (setq names (delq nil (mapcar (lambda (c) (plist-get c :name)) changes))))
      (error nil))
    (if names
        (completing-read "Change: " names nil nil)
      (read-string "Change: "))))

(defun openspec-org--read-task-id (change &optional prompt)
  "Prompt for a task ID inside CHANGE with PROMPT."
  (let ((ids nil))
    (condition-case nil
        (let* ((res (openspec-org--run-cli
                     (openspec-org--append-store-arg (list "task" "list" "--change" change "--json"))))
               (tasks (plist-get res :tasks)))
          (setq ids (delq nil (mapcar (lambda (task) (plist-get task :id)) tasks))))
      (error nil))
    (let ((label (or prompt "Task ID: ")))
      (if ids
          (completing-read label ids nil nil)
        (read-string label)))))

(defun openspec-org--render-preview-buffer (preview-result)
  "Render PREVIEW-RESULT into `openspec-org-preview-buffer-name' and return buffer."
  (let ((buf (get-buffer-create openspec-org-preview-buffer-name)))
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

(defun openspec-org--normalize-depends-on (value)
  "Convert VALUE (string or list of strings) into `--depends-on' CLI text."
  (cond
   ((stringp value) value)
   ((listp value) (mapconcat #'identity value ","))
   (t (format "%s" value))))

(defun openspec-org--build-task-command-args (subcommand change extra-args)
  "Construct CLI arguments for `openspec task SUBCOMMAND --change CHANGE --json'."
  (openspec-org--append-store-arg
   (append (list "task" subcommand)
           extra-args
           (list "--change" change "--json"))))

(defun openspec-org--run-structural-mutation (subcommand change mutation-args)
  "Preview, confirm, and apply structural task SUBCOMMAND for CHANGE.
MUTATION-ARGS are passed to both `--preview --json' and `--preview-hash <hash>'.
Returns the CLI apply plist on confirmation, or a cancellation plist when the
user declines via `openspec-org-confirm-function'."
  (openspec-org--ensure-adapter-enabled)
  (let* ((preview-args (openspec-org--build-task-command-args
                        subcommand change (append mutation-args '("--preview"))))
         (preview (openspec-org--run-cli preview-args))
         (preview-hash (plist-get preview :previewHash))
         (summary (or (plist-get preview :summary) (format "Apply %s" subcommand))))
    (unless (and (eq (plist-get preview :preview) t)
                 (eq (plist-get preview :applied) :false)
                 (openspec-org--nonempty-string-p preview-hash))
      (openspec-org--signal-error
       'openspec-org-cli-error
       "invalid_preview_response"
       "CLI preview response did not include previewHash."))
    (openspec-org--render-preview-buffer preview)
    (let ((approved (funcall openspec-org-confirm-function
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
        (let* ((apply-args (openspec-org--build-task-command-args
                            subcommand change
                            (append mutation-args (list "--preview-hash" preview-hash))))
               (result (openspec-org--run-cli apply-args)))
          (when (called-interactively-p 'any)
            (message "%s" (or (plist-get result :summary) "Applied.")))
          result)))))

;;; Read & non-structural commands (direct execution)

;;;###autoload
(defun openspec-org-list-tasks (change)
  "List native Org tasks for CHANGE."
  (interactive (list (openspec-org--read-change)))
  (openspec-org--ensure-adapter-enabled)
  (let ((res (openspec-org--run-cli
              (openspec-org--append-store-arg (list "task" "list" "--change" change "--json")))))
    (when (called-interactively-p 'any)
      (let ((buf (get-buffer-create "*OpenSpec Tasks*"))
            (tasks (plist-get res :tasks)))
        (with-current-buffer buf
          (unless (derived-mode-p 'special-mode) (special-mode))
          (let ((inhibit-read-only t))
            (erase-buffer)
            (insert (format "OpenSpec Tasks (%s)\n\n" change))
            (if (null tasks)
                (insert "No Org tasks have been defined.\n")
              (dolist (task tasks)
                (insert (format "%-8s %-6s %s\n"
                                (plist-get task :id)
                                (plist-get task :state)
                                (plist-get task :title)))))
            (goto-char (point-min))))
        (unless noninteractive (display-buffer buf))))
    res))

;;;###autoload
(defun openspec-org-show-task (change task-id &optional sections)
  "Show details for TASK-ID in CHANGE.
SECTIONS may be \"all\" or comma-separated section names."
  (interactive
   (let ((chg (openspec-org--read-change)))
     (list chg (openspec-org--read-task-id chg) nil)))
  (openspec-org--ensure-adapter-enabled)
  (let* ((args (append (list "task" "show" task-id "--change" change "--json")
                       (when (openspec-org--nonempty-string-p sections)
                         (list "--sections" (string-trim sections)))))
         (res (openspec-org--run-cli (openspec-org--append-store-arg args))))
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
(defun openspec-org-next-task (change)
  "Return the next actionable or blocked Org task in CHANGE."
  (interactive (list (openspec-org--read-change)))
  (openspec-org--ensure-adapter-enabled)
  (let ((res (openspec-org--run-cli
              (openspec-org--append-store-arg (list "task" "next" "--change" change "--json")))))
    (when (called-interactively-p 'any)
      (let* ((next (plist-get res :next))
             (state (plist-get next :state))
             (task-id (plist-get next :taskId)))
        (message "OpenSpec next (%s): %s%s"
                 change state (if task-id (format " (%s)" task-id) ""))))
    res))

;;;###autoload
(defun openspec-org-ready (change)
  "Check whether all Org tasks in CHANGE are DONE with valid passing evidence."
  (interactive (list (openspec-org--read-change)))
  (openspec-org--ensure-adapter-enabled)
  (let ((res (openspec-org--run-cli
              (openspec-org--append-store-arg (list "task" "ready" "--change" change "--json"))
              t)))
    (when (called-interactively-p 'any)
      (message "OpenSpec ready (%s): %s (%s/%s verified DONE)"
               change
               (if (eq (plist-get res :ready) t) "yes" "no")
               (or (plist-get res :verifiedDoneCount) 0)
               (or (plist-get res :total) 0)))
    res))

;;;###autoload
(defun openspec-org-edit-task (change task-id &rest args)
  "Directly edit non-structural fields of TASK-ID in CHANGE.
ARGS is a plist supporting `:title', `:description', `:criteria',
`:depends-on' (string or list of strings; nil clears dependencies),
`:custom' (list of `(TITLE . CONTENT)' pairs or \"TITLE=CONTENT\" strings),
and optional `:preview-hash'."
  (interactive
   (let* ((chg (openspec-org--read-change))
          (tid (openspec-org--read-task-id chg))
          (title (read-string "New title (leave empty to keep): "))
          (desc (read-string "New description (leave empty to keep): "))
          (crit (read-string "New criteria (leave empty to keep): ")))
     (nconc (list chg tid)
            (unless (string-empty-p title) (list :title title))
            (unless (string-empty-p desc) (list :description desc))
            (unless (string-empty-p crit) (list :criteria crit)))))
  (openspec-org--ensure-adapter-enabled)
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
                                   (openspec-org--normalize-depends-on
                                    (plist-get args :depends-on))))))
    (dolist (entry (plist-get args :custom))
      (let ((spec (cond
                   ((stringp entry) entry)
                   ((consp entry) (format "%s=%s" (car entry) (cdr entry)))
                   (t (error "Invalid :custom entry: %S" entry)))))
        (setq cli-args (append cli-args (list "--custom" spec)))))
    (when-let* ((hash (openspec-org--nonempty-string-p (plist-get args :preview-hash))))
      (setq cli-args (append cli-args (list "--preview-hash" hash))))
    (let ((res (openspec-org--run-cli
                (openspec-org--build-task-command-args
                 "edit" change (cons task-id cli-args)))))
      (when (called-interactively-p 'any)
        (message "%s" (or (plist-get res :summary) "Edited task.")))
      res)))

;;;###autoload
(defun openspec-org-record-evidence (change task-id result body &optional summary recorded-at)
  "Append verification evidence for TASK-ID in CHANGE.
RESULT must be one of `\"pass\"', `\"fail\"', `\"partial\"', or `\"blocked\"'.
BODY is the verification evidence text.  Optional SUMMARY and RECORDED-AT
set `--summary' and `--recorded-at'."
  (interactive
   (let* ((chg (openspec-org--read-change))
          (tid (openspec-org--read-task-id chg))
          (res (completing-read "Result: " '("pass" "fail" "partial" "blocked") nil t))
          (body (read-string "Evidence body: "))
          (sum (read-string "Summary (optional): ")))
     (list chg tid res body (unless (string-empty-p sum) sum))))
  (openspec-org--ensure-adapter-enabled)
  (let* ((extra (append (list task-id "--result" result "--body" body)
                        (when (openspec-org--nonempty-string-p summary)
                          (list "--summary" summary))
                        (when (openspec-org--nonempty-string-p recorded-at)
                          (list "--recorded-at" recorded-at))))
         (res (openspec-org--run-cli
               (openspec-org--build-task-command-args "evidence" change extra))))
    (when (called-interactively-p 'any)
      (message "%s" (or (plist-get res :summary) "Recorded evidence.")))
    res))

;;;###autoload
(defun openspec-org-mark-done (change task-id)
  "Mark TASK-ID in CHANGE as DONE after CLI evidence and dependency checks."
  (interactive
   (let ((chg (openspec-org--read-change)))
     (list chg (openspec-org--read-task-id chg))))
  (openspec-org--ensure-adapter-enabled)
  (let ((res (openspec-org--run-cli
              (openspec-org--build-task-command-args "done" change (list task-id)))))
    (when (called-interactively-p 'any)
      (message "%s" (or (plist-get res :summary) "Marked DONE.")))
    res))

;;;###autoload
(defun openspec-org-reopen-task (change task-id &optional reason recorded-at)
  "Reopen DONE TASK-ID in CHANGE back to TODO with optional REASON and RECORDED-AT."
  (interactive
   (let* ((chg (openspec-org--read-change))
          (tid (openspec-org--read-task-id chg))
          (why (read-string "Reopen reason (optional): ")))
     (list chg tid (unless (string-empty-p why) why))))
  (openspec-org--ensure-adapter-enabled)
  (let* ((extra (append (list task-id)
                        (when (openspec-org--nonempty-string-p reason)
                          (list "--reason" reason))
                        (when (openspec-org--nonempty-string-p recorded-at)
                          (list "--recorded-at" recorded-at))))
         (res (openspec-org--run-cli
               (openspec-org--build-task-command-args "reopen" change extra))))
    (when (called-interactively-p 'any)
      (message "%s" (or (plist-get res :summary) "Reopened task.")))
    res))

;;; Structural commands (interactive preview-then-confirm)

;;;###autoload
(defun openspec-org-create-task (change id title &rest args)
  "Create Org task ID with TITLE in CHANGE after interactive preview approval.
ARGS supports `:description', `:criteria', `:depends-on', `:group',
`:position', `:before', and `:after'."
  (interactive
   (let* ((chg (openspec-org--read-change))
          (tid (read-string "New task ID: "))
          (ttl (read-string "Title: "))
          (grp (read-string "Group (optional, '/' for top-level): "))
          (desc (read-string "Description (optional): "))
          (crit (read-string "Criteria (optional): "))
          (deps (read-string "Depends on (comma-separated IDs, optional): ")))
     (nconc (list chg tid ttl)
            (unless (string-empty-p grp) (list :group grp))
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
                                   (openspec-org--normalize-depends-on
                                    (plist-get args :depends-on))))))
    (when-let* ((group (openspec-org--nonempty-string-p (plist-get args :group))))
      (setq cli-args (append cli-args (list "--group" group))))
    (when-let* ((position (openspec-org--nonempty-string-p (plist-get args :position))))
      (setq cli-args (append cli-args (list "--position" position))))
    (when-let* ((before (openspec-org--nonempty-string-p (plist-get args :before))))
      (setq cli-args (append cli-args (list "--before" before))))
    (when-let* ((after (openspec-org--nonempty-string-p (plist-get args :after))))
      (setq cli-args (append cli-args (list "--after" after))))
    (openspec-org--run-structural-mutation "create" change cli-args)))

;;;###autoload
(defun openspec-org-remove-task (change task-id)
  "Remove TODO TASK-ID in CHANGE after interactive preview approval."
  (interactive
   (let ((chg (openspec-org--read-change)))
     (list chg (openspec-org--read-task-id chg "Task ID to remove: "))))
  (openspec-org--run-structural-mutation "remove" change (list task-id)))

;;;###autoload
(defun openspec-org-reorder-tasks (change task-ids)
  "Reorder TASK-IDS within the same group in CHANGE after preview approval."
  (interactive
   (let* ((chg (openspec-org--read-change))
          (raw (read-string "Task IDs in desired order (space or comma separated): ")))
     (list chg (split-string raw "[ ,]+" t))))
  (openspec-org--run-structural-mutation "reorder" change task-ids))

;;;###autoload
(defun openspec-org-move-task (change task-id &rest args)
  "Move TASK-ID in CHANGE after interactive preview approval.
ARGS supports `:group', `:position', `:before', and `:after'."
  (interactive
   (let* ((chg (openspec-org--read-change))
          (tid (openspec-org--read-task-id chg "Task ID to move: "))
          (grp (read-string "Target group (optional, '/' for top-level): "))
          (pos (read-string "Position (start/end, optional): "))
          (bef (read-string "Before task ID (optional): "))
          (aft (read-string "After task ID (optional): ")))
     (nconc (list chg tid)
            (unless (string-empty-p grp) (list :group grp))
            (unless (string-empty-p pos) (list :position pos))
            (unless (string-empty-p bef) (list :before bef))
            (unless (string-empty-p aft) (list :after aft)))))
  (let ((cli-args (list task-id)))
    (when-let* ((group (openspec-org--nonempty-string-p (plist-get args :group))))
      (setq cli-args (append cli-args (list "--group" group))))
    (when-let* ((position (openspec-org--nonempty-string-p (plist-get args :position))))
      (setq cli-args (append cli-args (list "--position" position))))
    (when-let* ((before (openspec-org--nonempty-string-p (plist-get args :before))))
      (setq cli-args (append cli-args (list "--before" before))))
    (when-let* ((after (openspec-org--nonempty-string-p (plist-get args :after))))
      (setq cli-args (append cli-args (list "--after" after))))
    (openspec-org--run-structural-mutation "move" change cli-args)))

(defun openspec-org--encode-split-part (part)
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
(defun openspec-org-split-task (change task-id parts)
  "Split TODO TASK-ID in CHANGE into PARTS after interactive preview approval.
PARTS is a list of at least two replacement specs (`\"id=title\"', JSON strings,
plists, or alists)."
  (interactive
   (let* ((chg (openspec-org--read-change))
          (tid (openspec-org--read-task-id chg "Task ID to split: "))
          (p1 (read-string "First replacement (<id>=<title>): "))
          (p2 (read-string "Second replacement (<id>=<title>): "))
          (more nil)
          (extra ""))
     (while (not (string-empty-p
                  (setq extra (read-string "Additional replacement (<id>=<title>, empty to finish): "))))
       (push extra more))
     (list chg tid (append (list p1 p2) (nreverse more)))))
  (let ((cli-args (list task-id)))
    (dolist (part parts)
      (setq cli-args (append cli-args (list "--into" (openspec-org--encode-split-part part)))))
    (openspec-org--run-structural-mutation "split" change cli-args)))

(provide 'openspec-org)
;;; openspec-org.el ends here
