;;; openspec-org-test.el --- ERT tests for openspec-org.el -*- lexical-binding: t; -*-

;;; Commentary:

;; End-to-end ERT test suite exercising `openspec-org.el' against the real
;; built `node bin/openspec.js' CLI in isolated temporary directories.

;;; Code:

(require 'ert)
(require 'cl-lib)
(require 'subr-x)
(require 'openspec-org)

(defconst openspec-org-test--repo-root
  (file-truename
   (expand-file-name
    "../.."
    (file-name-directory (or load-file-name buffer-file-name default-directory))))
  "Absolute repository root directory containing `bin/openspec.js'.")

(defconst openspec-org-test--cli-bin
  (expand-file-name "bin/openspec.js" openspec-org-test--repo-root)
  "Path to the built OpenSpec CLI entrypoint.")

(defconst openspec-org-test--node-program
  (or (executable-find "node") "node")
  "Node.js executable path.")

(defconst openspec-org-test--sample-tasks
  (concat
   "#+TITLE: Tasks\n"
   "#+STARTUP: num\n\n"
   "* Implementation\n"
   "** TODO First task\n"
   ":PROPERTIES:\n"
   ":TASK_ID: 1.1\n"
   ":END:\n"
   "*** 描述\n"
   "Implement first task.\n"
   "*** 验收标准\n"
   "First task tests pass.\n\n"
   "** TODO Second task\n"
   ":PROPERTIES:\n"
   ":TASK_ID: 1.2\n"
   ":DEPENDS_ON: 1.1\n"
   ":END:\n"
   "*** 描述\n"
   "Implement second task.\n"
   "*** 验收标准\n"
   "Second task tests pass.\n")
  "Baseline `tasks.org' content for ERT tests.")

(defun openspec-org-test--write-file (path content)
  "Create parent directories as needed and write CONTENT to PATH."
  (make-directory (file-name-directory path) t)
  (let ((coding-system-for-write 'utf-8))
    (write-region content nil path nil 'silent)))

(defun openspec-org-test--read-file (path)
  "Read UTF-8 file contents from PATH."
  (with-temp-buffer
    (insert-file-contents path)
    (buffer-string)))

(defun openspec-org-test--raw-cli (cwd &rest args)
  "Run `node bin/openspec.js' directly in CWD with ARGS.
Returns plist `(:exit-code N :stdout STR :stderr STR)'."
  (let ((default-directory (file-name-as-directory cwd))
        (stdout-buf (generate-new-buffer " *openspec-test-raw-out*"))
        (stderr-file (make-temp-file "openspec-test-raw-err-")))
    (unwind-protect
        (let ((code (apply #'process-file
                           openspec-org-test--node-program
                           nil
                           (list stdout-buf stderr-file)
                           nil
                           openspec-org-test--cli-bin
                           args)))
          (list :exit-code code
                :stdout (with-current-buffer stdout-buf (buffer-string))
                :stderr (openspec-org-test--read-file stderr-file)))
      (when (buffer-live-p stdout-buf) (kill-buffer stdout-buf))
      (when (file-exists-p stderr-file) (delete-file stderr-file)))))

(defun openspec-org-test--setup-project (base-dir &optional config-yaml)
  "Initialize an Org OpenSpec project in BASE-DIR with optional CONFIG-YAML.
Returns plist `(:project-dir DIR :change \"demo\" :tasks-path PATH)'."
  (let ((project-dir (expand-file-name "project" base-dir)))
    (make-directory project-dir t)
    (let ((init-res (openspec-org-test--raw-cli project-dir "init" "--tools" "none")))
      (unless (eql (plist-get init-res :exit-code) 0)
        (error "openspec init failed: %s" (plist-get init-res :stderr))))
    (openspec-org-test--write-file
     (expand-file-name "openspec/config.yaml" project-dir)
     (or config-yaml "schema: spec-driven-org\n"))
    (let ((new-res (openspec-org-test--raw-cli project-dir "new" "change" "demo" "--json")))
      (unless (eql (plist-get new-res :exit-code) 0)
        (error "openspec new change failed: %s" (plist-get new-res :stderr))))
    (openspec-org-test--write-file
     (expand-file-name "openspec/changes/demo/proposal.org" project-dir)
     "* Why\nTest Emacs adapter.\n\n* What Changes\n- Verify Org adapter.\n")
    (let ((tasks-path (expand-file-name "openspec/changes/demo/tasks.org" project-dir)))
      (openspec-org-test--write-file tasks-path openspec-org-test--sample-tasks)
      (list :project-dir project-dir :change "demo" :tasks-path tasks-path))))

(defmacro openspec-org-test--with-sandbox (env-var &rest body)
  "Run BODY in an isolated temp root with HOME/XDG env bound and cleaned up."
  (declare (indent 1))
  `(let* ((,env-var (file-truename (make-temp-file "openspec-emacs-test-" t)))
          (home-dir (expand-file-name "home" ,env-var))
          (process-environment
           (append
            (list (concat "HOME=" home-dir)
                  (concat "USERPROFILE=" home-dir)
                  (concat "XDG_CONFIG_HOME=" (expand-file-name ".config" home-dir))
                  (concat "XDG_DATA_HOME=" (expand-file-name ".local/share" home-dir))
                  (concat "XDG_STATE_HOME=" (expand-file-name ".local/state" home-dir))
                  "OPENSPEC_TELEMETRY=0"
                  "DO_NOT_TRACK=1"
                  "OPEN_SPEC_INTERACTIVE=0"
                  "OPENSPEC_SKILLS_SCOPE=project")
            process-environment))
          (openspec-org-cli-program openspec-org-test--node-program)
          (openspec-org-cli-extra-args (list openspec-org-test--cli-bin))
          (openspec-org-store nil))
     (make-directory home-dir t)
     (unwind-protect
         (progn
           ,@body
           ;; Verify adapter never touched global Emacs config files.
           (should-not (file-exists-p (expand-file-name ".emacs" home-dir)))
           (should-not (file-exists-p (expand-file-name ".emacs.d/init.el" home-dir)))
           (should-not (file-exists-p (expand-file-name ".config/emacs" home-dir))))
       (when (get-buffer openspec-org-preview-buffer-name)
         (kill-buffer openspec-org-preview-buffer-name))
       (delete-directory ,env-var t))))

(ert-deftest openspec-org-test-direct-reads-and-non-structural-mutations ()
  "Read, edit, evidence, done, reopen, and ready run directly without confirmation."
  (openspec-org-test--with-sandbox tmp
    (let* ((ctx (openspec-org-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (confirm-calls 0)
           (openspec-org-confirm-function
            (lambda (_prompt)
              (setq confirm-calls (1+ confirm-calls))
              t)))
      ;; list & next & show
      (let* ((listed (openspec-org-list-tasks change))
             (tasks (plist-get listed :tasks)))
        (should (= (length tasks) 2))
        (should (equal (plist-get (car tasks) :id) "1.1")))
      (let* ((next-res (openspec-org-next-task change))
             (next-info (plist-get next-res :next)))
        (should (equal (plist-get next-info :state) "ready"))
        (should (equal (plist-get next-info :taskId) "1.1")))
      (let* ((shown (openspec-org-show-task change "1.1" "all"))
             (task (plist-get shown :task)))
        (should (equal (plist-get task :id) "1.1"))
        (should (string-match-p "First task tests pass" (plist-get task :criteria))))

      ;; ready when tasks are TODO returns :ready :false without signaling an error.
      (let ((unready (openspec-org-ready change)))
        (should (eq (plist-get unready :ready) :false))
        (should (> (length (plist-get unready :issues)) 0)))

      ;; edit (non-structural) directly modifies task
      (let ((edited (openspec-org-edit-task
                     change "1.1"
                     :title "First task updated"
                     :description "Updated description."
                     :custom '(("Notes" . "Custom note entry")))))
        (should (eq (plist-get edited :applied) t))
        (should (eq (plist-get edited :changed) t)))
      (let ((shown (openspec-org-show-task change "1.1" "all")))
        (should (equal (plist-get (plist-get shown :task) :title) "First task updated"))
        (should (equal (plist-get (car (plist-get (plist-get shown :task) :custom)) :title)
                       "Notes")))

      ;; evidence + done + reopen on 1.1
      (let ((ev (openspec-org-record-evidence
                 change "1.1" "pass" "All checks passed." "Verified 1.1")))
        (should (eq (plist-get ev :applied) t)))
      (let ((done-res (openspec-org-mark-done change "1.1")))
        (should (eq (plist-get done-res :applied) t)))
      (should (equal (plist-get (plist-get (openspec-org-next-task change) :next) :taskId) "1.2"))

      ;; Reopen 1.1 back to TODO
      (let ((reopen-res (openspec-org-reopen-task change "1.1" "Needs refinement")))
        (should (eq (plist-get reopen-res :applied) t)))
      (should (equal (plist-get (plist-get (openspec-org-next-task change) :next) :taskId) "1.1"))

      ;; Complete both tasks to verify ready = t
      (openspec-org-record-evidence change "1.1" "pass" "Re-verified 1.1.")
      (openspec-org-mark-done change "1.1")
      (openspec-org-record-evidence change "1.2" "pass" "Verified 1.2.")
      (openspec-org-mark-done change "1.2")
      (let ((ready-res (openspec-org-ready change)))
        (should (eq (plist-get ready-res :ready) t))
        (should (= (plist-get ready-res :verifiedDoneCount) 2)))

      ;; None of the read or non-structural operations may trigger confirmation.
      (should (= confirm-calls 0)))))

(ert-deftest openspec-org-test-structural-preview-cancel-and-approve ()
  "Structural mutations preview into *OpenSpec Preview*, abort on cancel, and apply on approve."
  (openspec-org-test--with-sandbox tmp
    (let* ((ctx (openspec-org-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path)))
      ;; 1. Decline preview -> no write, preview buffer populated
      (let* ((openspec-org-confirm-function (lambda (_prompt) nil))
             (cancel-res (openspec-org-create-task
                          change "1.3" "Third task"
                          :group "Implementation"
                          :description "Should not be written"
                          :criteria "Never written")))
        (should (eq (plist-get cancel-res :applied) :false))
        (should (eq (plist-get cancel-res :cancelled) t))
        (should (stringp (plist-get cancel-res :previewHash)))
        (should (equal (openspec-org-test--read-file tasks-path)
                       openspec-org-test--sample-tasks))
        (let ((preview-buf (get-buffer openspec-org-preview-buffer-name)))
          (should (buffer-live-p preview-buf))
          (with-current-buffer preview-buf
            (let ((text (buffer-string)))
              (should (string-match-p "PreviewHash:" text))
              (should (string-match-p "Third task" text))))))

      ;; 2. Approve create -> writes disk
      (let* ((openspec-org-confirm-function (lambda (_prompt) t))
             (create-res (openspec-org-create-task
                          change "1.3" "Third task"
                          :group "Implementation"
                          :description "Created via Emacs"
                          :criteria "Passes ERT")))
        (should (eq (plist-get create-res :applied) t))
        (should (string-match-p ":TASK_ID: 1.3" (openspec-org-test--read-file tasks-path)))

        ;; 3. Approve reorder, move, split, remove
        (let ((reorder-res (openspec-org-reorder-tasks change '("1.1" "1.3" "1.2"))))
          (should (eq (plist-get reorder-res :applied) t)))
        (let ((move-res (openspec-org-move-task change "1.3" :position "end")))
          (should (eq (plist-get move-res :applied) t)))
        (let ((split-res (openspec-org-split-task
                          change "1.3"
                          '((:id "1.3a" :title "Split part A" :criteria "Part A ready")
                            (:id "1.3b" :title "Split part B" :criteria "Part B ready")))))
          (should (eq (plist-get split-res :applied) t))
          (let ((disk (openspec-org-test--read-file tasks-path)))
            (should (string-match-p ":TASK_ID: 1.3a" disk))
            (should (string-match-p ":TASK_ID: 1.3b" disk))))
        (let ((remove-res (openspec-org-remove-task change "1.3b")))
          (should (eq (plist-get remove-res :applied) t))
          (should-not (string-match-p ":TASK_ID: 1.3b"
                                      (openspec-org-test--read-file tasks-path))))))))

(ert-deftest openspec-org-test-stale-preview-hash-mismatch ()
  "External file modification between preview and approval rejects with `preview_hash_mismatch'."
  (openspec-org-test--with-sandbox tmp
    (let* ((ctx (openspec-org-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path))
           (externally-edited
            (replace-regexp-in-string
             "First task tests pass\\."
             "External concurrent edit."
             openspec-org-test--sample-tasks))
           (openspec-org-confirm-function
            (lambda (_prompt)
              ;; Simulate another writer updating tasks.org during preview review.
              (openspec-org-test--write-file tasks-path externally-edited)
              t)))
      (let ((err (should-error
                  (openspec-org-create-task
                   change "1.3" "Stale preview task"
                   :group "Implementation")
                  :type 'openspec-org-cli-error)))
        (should (equal (openspec-org-error-code err) "preview_hash_mismatch"))
        (should (string-match-p "preview_hash_mismatch" (error-message-string err)))
        (should (equal (openspec-org-test--read-file tasks-path) externally-edited))))))

(ert-deftest openspec-org-test-project-switch-and-store-pointer ()
  "Respect `adapters.emacs.enabled: false', `--store', and `store:' pointer repos."
  (openspec-org-test--with-sandbox tmp
    ;; 1. Local project with `context: |' block scalar before `adapters.emacs.enabled: false'
    (let* ((disabled-cfg
            (concat
             "schema: spec-driven-org\n"
             "context: |\n"
             "  Multiline context mentioning adapters:\n"
             "    emacs:\n"
             "      enabled: true\n"
             "adapters:\n"
             "  emacs:\n"
             "    enabled: false\n"))
           (ctx (openspec-org-test--setup-project tmp disabled-cfg))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path)))
      (let ((err (should-error (openspec-org-list-tasks change)
                               :type 'openspec-org-disabled-error)))
        (should (equal (openspec-org-error-code err) "adapter_disabled")))
      (should-error (openspec-org-create-task change "1.3" "Blocked" :group "Implementation")
                    :type 'openspec-org-disabled-error)
      (should (equal (openspec-org-test--read-file tasks-path)
                     openspec-org-test--sample-tasks))
      ;; Direct CLI remains operational when Emacs adapter is disabled.
      (let ((cli-res (openspec-org-test--raw-cli
                      (plist-get ctx :project-dir)
                      "task" "list" "--change" change "--json")))
        (should (eql (plist-get cli-res :exit-code) 0))))

    ;; 2. Store + store: pointer repo switch resolution and --store routing
    (let* ((store-base (expand-file-name "team-store" tmp))
           (store-ctx (openspec-org-test--setup-project
                       store-base
                       "schema: spec-driven-org\nadapters:\n  emacs:\n    enabled: true\n"))
           (store-root (plist-get store-ctx :project-dir))
           (reg-res (openspec-org-test--raw-cli
                     tmp "store" "register" store-root "--id" "team-org" "--yes" "--json"))
           (pointer-repo (expand-file-name "pointer-repo" tmp))
           (other-dir (expand-file-name "unrelated-dir" tmp)))
      (unless (eql (plist-get reg-res :exit-code) 0)
        (error "openspec store register failed: %s" (plist-get reg-res :stderr)))
      (make-directory other-dir t)
      ;; Pointer repo sets local adapters.emacs.enabled: false (inert per spec),
      ;; while store config keeps emacs enabled.
      (openspec-org-test--write-file
       (expand-file-name "openspec/config.yaml" pointer-repo)
       "store: team-org\nadapters:\n  emacs:\n    enabled: false\n")

      ;; Pointer repo resolves authoritative store config -> enabled!
      (let ((default-directory (file-name-as-directory pointer-repo)))
        (let ((listed (openspec-org-list-tasks "demo")))
          (should (= (length (plist-get listed :tasks)) 2))))

      ;; Explicit --store from unrelated directory works too.
      (let ((default-directory (file-name-as-directory other-dir))
            (openspec-org-store "team-org"))
        (let ((edited (openspec-org-edit-task "demo" "1.1" :title "Edited via store")))
          (should (eq (plist-get edited :applied) t))
          (should (string-match-p "Edited via store"
                                  (openspec-org-test--read-file
                                   (plist-get store-ctx :tasks-path))))))

      ;; Now disable emacs in the authoritative store config -> both pointer repo & --store refuse.
      (openspec-org-test--write-file
       (expand-file-name "openspec/config.yaml" store-root)
       "schema: spec-driven-org\nadapters:\n  emacs:\n    enabled: false\n")
      (let ((default-directory (file-name-as-directory pointer-repo)))
        (should-error (openspec-org-list-tasks "demo")
                      :type 'openspec-org-disabled-error))
      (let ((default-directory (file-name-as-directory other-dir))
            (openspec-org-store "team-org"))
        (should-error (openspec-org-list-tasks "demo")
                      :type 'openspec-org-disabled-error)))))

(ert-deftest openspec-org-test-structured-cli-error-propagation ()
  "CLI validation errors preserve original `code', `message', and `fix' without fallback."
  (openspec-org-test--with-sandbox tmp
    (let* ((ctx (openspec-org-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (openspec-org-confirm-function (lambda (_prompt) t)))
      ;; Marking DONE without passing evidence preserves CLI code & fix.
      (let ((err (should-error (openspec-org-mark-done change "1.1")
                               :type 'openspec-org-cli-error)))
        (should (openspec-org--nonempty-string-p (openspec-org-error-code err)))
        (should-not (equal (openspec-org-error-code err) "cli_execution_failed"))
        (should (openspec-org--nonempty-string-p (openspec-org-error-message err)))
        (should (openspec-org--nonempty-string-p (openspec-org-error-fix err))))

      ;; Duplicate task ID surfaces `duplicate_task_id' during structural preview.
      (let ((err (should-error
                  (openspec-org-create-task change "1.1" "Duplicate" :group "Implementation")
                  :type 'openspec-org-cli-error)))
        (should (equal (openspec-org-error-code err) "duplicate_task_id"))))))

(provide 'openspec-org-test)
;;; openspec-org-test.el ends here
