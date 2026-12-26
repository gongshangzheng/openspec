;;; openspec-test.el --- ERT tests for openspec.el -*- lexical-binding: t; -*-

;;; Commentary:

;; End-to-end ERT test suite exercising `openspec.el' against the real
;; built `node bin/tspec.js' CLI in isolated temporary directories.

;;; Code:

(require 'ert)
(require 'cl-lib)
(require 'org)
(require 'subr-x)
(require 'openspec)

(defconst openspec-test--repo-root
  (file-truename
   (expand-file-name
    "../.."
    (file-name-directory (or load-file-name buffer-file-name default-directory))))
  "Absolute repository root directory containing `bin/tspec.js'.")

(defconst openspec-test--cli-bin
  (expand-file-name "bin/tspec.js" openspec-test--repo-root)
  "Path to the built torcho-spec CLI entrypoint.")

(defconst openspec-test--node-program
  (or (executable-find "node") "node")
  "Node.js executable path.")

(defconst openspec-test--sample-tasks
  (concat
   "#+TITLE: Tasks\n"
   "#+STARTUP: num\n"
   "#+TSPEC_TASK_MODEL: workflow-v1\n"
   "#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED\n\n"
   "* TODO First task\n"
   ":PROPERTIES:\n"
   ":ID: t1\n"
   ":HANDLE: first-task\n"
   ":DRIVER: impl-agent\n"
   ":END:\n"
   "Implement first task.\n"
   "** Criteria\n"
   "First task tests pass.\n\n"
   "* TODO Second task\n"
   ":PROPERTIES:\n"
   ":ID: t2\n"
   ":HANDLE: second-task\n"
   ":DRIVER: impl-agent\n"
   ":DEPENDS_ON: t1\n"
   ":END:\n"
   "Implement second task.\n"
   "** Criteria\n"
   "Second task tests pass.\n")
  "Baseline `tasks.org' content for ERT tests.")

(defun openspec-test--write-file (path content)
  "Create parent directories as needed and write CONTENT to PATH."
  (make-directory (file-name-directory path) t)
  (let ((coding-system-for-write 'utf-8))
    (write-region content nil path nil 'silent)))

(defun openspec-test--read-file (path)
  "Read UTF-8 file contents from PATH."
  (with-temp-buffer
    (insert-file-contents path)
    (buffer-string)))

(defun openspec-test--raw-cli (cwd &rest args)
  "Run `node bin/tspec.js' directly in CWD with ARGS.
Returns plist `(:exit-code N :stdout STR :stderr STR)'."
  (let ((default-directory (file-name-as-directory cwd))
        (stdout-buf (generate-new-buffer " *openspec-test-raw-out*"))
        (stderr-file (make-temp-file "openspec-test-raw-err-")))
    (unwind-protect
        (let ((code (apply #'process-file
                           openspec-test--node-program
                           nil
                           (list stdout-buf stderr-file)
                           nil
                           openspec-test--cli-bin
                           args)))
          (list :exit-code code
                :stdout (with-current-buffer stdout-buf (buffer-string))
                :stderr (openspec-test--read-file stderr-file)))
      (when (buffer-live-p stdout-buf) (kill-buffer stdout-buf))
      (when (file-exists-p stderr-file) (delete-file stderr-file)))))

(defun openspec-test--setup-project (base-dir &optional config-yaml)
  "Initialize an Org OpenSpec project in BASE-DIR with optional CONFIG-YAML.
Returns plist `(:project-dir DIR :change \"demo\" :tasks-path PATH)'."
  (let ((project-dir (expand-file-name "project" base-dir)))
    (make-directory project-dir t)
    (let ((init-res (openspec-test--raw-cli project-dir "init" "--tools" "none")))
      (unless (eql (plist-get init-res :exit-code) 0)
        (error "tspec init failed: %s" (plist-get init-res :stderr))))
    (openspec-test--write-file
     (expand-file-name "tspec/config.yaml" project-dir)
     (or config-yaml "schema: spec-driven-org\n"))
    (let ((new-res (openspec-test--raw-cli project-dir "change" "new" "demo" "--clarified" "--json")))
      (unless (eql (plist-get new-res :exit-code) 0)
        (error "tspec change new failed: %s" (plist-get new-res :stderr))))
    (openspec-test--write-file
     (expand-file-name "tspec/changes/demo/proposal.org" project-dir)
     "* Why\nTest Emacs adapter.\n\n* What Changes\n- Verify Org adapter.\n")
    (let ((tasks-path (expand-file-name "tspec/changes/demo/tasks.org" project-dir)))
      (openspec-test--write-file tasks-path openspec-test--sample-tasks)
      (list :project-dir project-dir :change "demo" :tasks-path tasks-path))))

(defmacro openspec-test--with-sandbox (env-var &rest body)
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
                  "TSPEC_SKILLS_SCOPE=project")
            process-environment))
          (openspec-cli-program openspec-test--node-program)
          (openspec-cli-extra-args (list openspec-test--cli-bin))
          (openspec-store nil))
     (make-directory home-dir t)
     (unwind-protect
         (progn
           ,@body
           ;; Verify adapter never touched global Emacs config files.
           (should-not (file-exists-p (expand-file-name ".emacs" home-dir)))
           (should-not (file-exists-p (expand-file-name ".emacs.d/init.el" home-dir)))
           (should-not (file-exists-p (expand-file-name ".config/emacs" home-dir))))
       (when (get-buffer openspec-preview-buffer-name)
         (kill-buffer openspec-preview-buffer-name))
       (delete-directory ,env-var t))))

(defun openspec-test--register-store (home-dir store-id store-root)
  "Register STORE-ID pointing at STORE-ROOT under HOME-DIR's XDG data dir."
  (let* ((canonical (file-truename store-root))
         (registry-path (expand-file-name ".local/share/tspec/stores/registry.yaml" home-dir))
         (metadata-path (expand-file-name ".openspec-store/store.yaml" canonical)))
    (openspec-test--write-file
     registry-path
     (format "version: 1\nstores:\n  %s:\n    backend:\n      type: git\n      local_path: %s\n"
             store-id canonical))
    (openspec-test--write-file
     metadata-path
     (format "version: 1\nid: %s\n" store-id))))

(ert-deftest openspec-test-native-position-choices-bind-stable-identity ()
  "Choosing a display position captures an Org ID before later writes."
  (openspec-test--with-sandbox tmp
    (let* ((ctx (openspec-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path))
           (header "#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED\n")
           (a "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:HANDLE: alpha\n:END:\n")
           (b "* TODO Beta\n:PROPERTIES:\n:ID: beta\n:HANDLE: beta\n:END:\n")
           (confirm-calls 0)
           (openspec-confirm-function (lambda (_prompt) (cl-incf confirm-calls) t)))
      (openspec-test--write-file tasks-path (concat header a b))
      (let ((selector (cl-letf (((symbol-function 'completing-read)
                                 (lambda (_prompt choices &rest _args)
                                   (should (equal (cdr (assoc "1" choices)) "id:alpha"))
                                   "1")))
                        (openspec--read-task-id change))))
        (openspec-test--write-file tasks-path (concat header b a))
        (let* ((started (openspec-start-task change selector))
               (details (plist-get started :details)))
          (should (equal (plist-get details :position) "2"))
          (should (equal (plist-get (plist-get details :guidance) :code) "review_task_granularity")))
        (should (equal (plist-get (plist-get (openspec-show-task change selector) :task) :state) "DOING"))
        (should (eq (plist-get (openspec-cancel-task change selector "No longer in scope") :applied) t))
        (should (= confirm-calls 1))
        (should (equal (plist-get (plist-get (openspec-show-task change "2") :task) :state) "CANCELLED"))))))

(ert-deftest openspec-test-direct-reads-and-non-structural-mutations ()
  "Read, edit, evidence, done, reopen, and ready run directly without confirmation."
  (openspec-test--with-sandbox tmp
    (let* ((ctx (openspec-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (confirm-calls 0)
           (openspec-confirm-function
            (lambda (_prompt)
              (setq confirm-calls (1+ confirm-calls))
              t)))
      ;; list & next & show
      (let* ((listed (openspec-list-tasks change))
             (tasks (plist-get listed :tasks)))
        (should (= (length tasks) 2))
        (should (equal (plist-get (car tasks) :id) "t1")))
      (let* ((next-res (openspec-next-task change))
             (runnable (plist-get next-res :runnable))
             (first-startable (car (plist-get runnable :startable))))
        (should (equal (plist-get runnable :state) "runnable"))
        (should (equal (plist-get first-startable :id) "t1")))
      (let* ((shown (openspec-show-task change "id:t1" "description,criteria,evidence,custom"))
             (task (plist-get shown :task)))
        (should (equal (plist-get task :id) "t1"))
        (should (string-match-p "First task tests pass" (plist-get task :criteria))))

      ;; ready when tasks are TODO returns :ready :false without signaling an error.
      (let ((unready (openspec-ready change)))
        (should (eq (plist-get unready :ready) :false))
        (should (> (length (plist-get unready :issues)) 0)))

      ;; edit (non-structural) directly modifies task
      (let ((edited (openspec-edit-task
                     change "id:t1"
                     :title "First task updated"
                     :description "Updated description."
                     :custom '(("Notes" . "Custom note entry")))))
        (should (eq (plist-get edited :applied) t))
        (should (eq (plist-get edited :changed) t)))
      (let ((shown (openspec-show-task change "id:t1" "description,criteria,evidence,custom")))
        (should (equal (plist-get (plist-get shown :task) :title) "First task updated"))
        (should (equal (plist-get (car (plist-get (plist-get shown :task) :custom)) :title)
                       "Notes")))

      ;; start + evidence + submit/accept (via mark-done with explicit recorder) + reopen on t1
      (openspec-start-task change "id:t1")
      (let ((ev (openspec-record-evidence
                 change "id:t1" "pass" "All checks passed." "Verified t1")))
        (should (eq (plist-get ev :applied) t)))
      (let ((err (should-error (openspec-mark-done change "id:t1" nil)
                               :type 'openspec-error)))
        (should (equal (openspec-error-code err) "missing_recorder")))
      (let ((done-res (openspec-mark-done change "id:t1" "reviewer")))
        (should (eq (plist-get done-res :applied) t)))
      (should (equal (plist-get (car (plist-get (plist-get (openspec-next-task change) :runnable)
                                                :startable))
                                :id)
                     "t2"))

      ;; Reopen t1 back to TODO
      (let ((reopen-res (openspec-reopen-task change "id:t1" "Needs refinement")))
        (should (eq (plist-get reopen-res :applied) t)))
      (should (equal (plist-get (car (plist-get (plist-get (openspec-next-task change) :runnable)
                                                :startable))
                                :id)
                     "t1"))

      ;; Complete both tasks (testing explicit submit + accept and mark-done) to verify ready = t
      (openspec-start-task change "id:t1")
      (openspec-record-evidence change "id:t1" "pass" "Re-verified t1.")
      (should (eq (plist-get (openspec-submit-task change "id:t1") :applied) t))
      (should (eq (plist-get (openspec-accept-task change "id:t1" "reviewer") :applied) t))
      (openspec-start-task change "id:t2")
      (openspec-record-evidence change "id:t2" "pass" "Verified t2.")
      (openspec-mark-done change "id:t2" "reviewer")
      (let ((ready-res (openspec-ready change)))
        (should (eq (plist-get ready-res :ready) t))
        (should (= (plist-get ready-res :verifiedDoneCount) 2)))

      ;; None of the read or non-structural operations may trigger confirmation.
      (should (= confirm-calls 0)))))

(ert-deftest openspec-test-structural-preview-cancel-and-approve ()
  "Structural mutations preview into *OpenSpec Preview*, abort on cancel, and apply on approve."
  (openspec-test--with-sandbox tmp
    (let* ((ctx (openspec-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path)))
      ;; 1. Decline preview -> no write, preview buffer populated
      (let* ((openspec-confirm-function (lambda (_prompt) nil))
             (cancel-res (openspec-create-task
                          change "3" "Third task"
                          :description "Should not be written"
                          :criteria "Never written")))
        (should (eq (plist-get cancel-res :applied) :false))
        (should (eq (plist-get cancel-res :cancelled) t))
        (should (stringp (plist-get cancel-res :previewHash)))
        (should (equal (openspec-test--read-file tasks-path)
                       openspec-test--sample-tasks))
        (let ((preview-buf (get-buffer openspec-preview-buffer-name)))
          (should (buffer-live-p preview-buf))
          (with-current-buffer preview-buf
            (let ((text (buffer-string)))
              (should (string-match-p "PreviewHash:" text))
              (should (string-match-p "Third task" text))))))

      ;; 2. Approve create -> writes disk
      (let* ((openspec-confirm-function (lambda (_prompt) t))
             (create-res (openspec-create-task
                          change "3" "Third task"
                          :description "Created via Emacs"))
             (third-id (concat "id:" (plist-get (plist-get create-res :details) :orgId))))
        (should (eq (plist-get create-res :applied) t))
        (should (string-match-p "\\* TODO Third task" (openspec-test--read-file tasks-path)))

        ;; 3. Approve reorder, move, split, remove
        (let ((reorder-res (openspec-reorder-tasks change (list "id:t1" third-id "id:t2"))))
          (should (eq (plist-get reorder-res :applied) t)))
        (let ((move-res (openspec-move-task change third-id :after "id:t2")))
          (should (eq (plist-get move-res :applied) t)))
        (let* ((split-res (openspec-split-task
                           change third-id
                           '((:id "3a" :title "Split part A" :criteria "Part A ready")
                             (:id "3b" :title "Split part B" :criteria "Part B ready"))
                           "children"))
               (parts (plist-get (plist-get split-res :details) :newTaskIds))
               (part-b (concat "id:" (nth 1 parts))))
          (should (eq (plist-get split-res :applied) t))
          (let ((disk (openspec-test--read-file tasks-path)))
            (should (string-match-p "Split part A" disk))
            (should (string-match-p "Split part B" disk)))
          (let ((remove-res (openspec-remove-task change part-b)))
            (should (eq (plist-get remove-res :applied) t))
            (should-not (string-match-p "Split part B"
                                        (openspec-test--read-file tasks-path)))
            (should (string-match-p "Split part A"
                                    (openspec-test--read-file tasks-path)))))))))

(ert-deftest openspec-test-stale-preview-hash-mismatch ()
  "External file modification between preview and approval rejects with `preview_hash_mismatch'."
  (openspec-test--with-sandbox tmp
    (let* ((ctx (openspec-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path))
           (externally-edited
            (replace-regexp-in-string
             "First task tests pass\\."
             "External concurrent edit."
             openspec-test--sample-tasks))
           (openspec-confirm-function
            (lambda (_prompt)
              ;; Simulate another writer updating tasks.org during preview review.
              (openspec-test--write-file tasks-path externally-edited)
              t)))
      (let ((err (should-error
                  (openspec-create-task
                   change "3" "Stale preview task")
                  :type 'openspec-cli-error)))
        (should (equal (openspec-error-code err) "preview_hash_mismatch"))
        (should (string-match-p "preview_hash_mismatch" (error-message-string err)))
        (should (equal (openspec-test--read-file tasks-path) externally-edited))))))

(ert-deftest openspec-test-project-switch-and-store-pointer ()
  "Respect `adapters.emacs.enabled: false', `--store', and `store:' pointer repos."
  (openspec-test--with-sandbox tmp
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
           (ctx (openspec-test--setup-project tmp disabled-cfg))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path)))
      (let ((err (should-error (openspec-list-tasks change)
                               :type 'openspec-disabled-error)))
        (should (equal (openspec-error-code err) "adapter_disabled")))
      (should-error (openspec-create-task change "3" "Blocked")
                    :type 'openspec-disabled-error)
      (should (equal (openspec-test--read-file tasks-path)
                     openspec-test--sample-tasks))
      ;; Direct CLI remains operational when Emacs adapter is disabled.
      (let ((cli-res (openspec-test--raw-cli
                      (plist-get ctx :project-dir)
                      "task" "tree" "--change" change "--json")))
        (should (eql (plist-get cli-res :exit-code) 0))))

    ;; 2. Store + store: pointer repo switch resolution and --store routing
    (let* ((store-base (expand-file-name "team-store" tmp))
           (store-ctx (openspec-test--setup-project
                       store-base
                       "schema: spec-driven-org\nadapters:\n  emacs:\n    enabled: true\n"))
           (store-root (plist-get store-ctx :project-dir))
           (pointer-repo (expand-file-name "pointer-repo" tmp))
           (other-dir (expand-file-name "unrelated-dir" tmp)))
      (openspec-test--register-store home-dir "team-org" store-root)
      (make-directory other-dir t)
      ;; Pointer repo sets local adapters.emacs.enabled: false (inert per spec),
      ;; while store config keeps emacs enabled.
      (openspec-test--write-file
       (expand-file-name "tspec/config.yaml" pointer-repo)
       "store: team-org\nadapters:\n  emacs:\n    enabled: false\n")

      ;; Pointer repo resolves authoritative store config -> enabled!
      (let ((default-directory (file-name-as-directory pointer-repo)))
        (let ((listed (openspec-list-tasks "demo")))
          (should (= (length (plist-get listed :tasks)) 2))))

      ;; Explicit --store from unrelated directory works too.
      (let ((default-directory (file-name-as-directory other-dir))
            (openspec-store "team-org"))
        (let ((edited (openspec-edit-task "demo" "id:t1" :title "Edited via store")))
          (should (eq (plist-get edited :applied) t))
          (should (string-match-p "Edited via store"
                                  (openspec-test--read-file
                                   (plist-get store-ctx :tasks-path))))))

      ;; Now disable emacs in the authoritative store config -> both pointer repo & --store refuse.
      (openspec-test--write-file
       (expand-file-name "tspec/config.yaml" store-root)
       "schema: spec-driven-org\nadapters:\n  emacs:\n    enabled: false\n")
      (let ((default-directory (file-name-as-directory pointer-repo)))
        (should-error (openspec-list-tasks "demo")
                      :type 'openspec-disabled-error))
      (let ((default-directory (file-name-as-directory other-dir))
            (openspec-store "team-org"))
        (should-error (openspec-list-tasks "demo")
                      :type 'openspec-disabled-error)))))

(ert-deftest openspec-test-structured-cli-error-propagation ()
  "CLI validation errors preserve original `code', `message', and `fix' without fallback."
  (openspec-test--with-sandbox tmp
    (let* ((ctx (openspec-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (openspec-confirm-function (lambda (_prompt) t)))
      ;; Recording evidence without acceptance criteria preserves CLI code & fix.
      (openspec-start-task change "id:t1")
      (openspec-edit-task change "id:t1" :criteria "")
      (let ((err (should-error (openspec-record-evidence change "id:t1" "pass" "No criteria.")
                               :type 'openspec-cli-error)))
        (should (openspec--nonempty-string-p (openspec-error-code err)))
        (should-not (equal (openspec-error-code err) "cli_execution_failed"))
        (should (openspec--nonempty-string-p (openspec-error-message err)))
        (should (openspec--nonempty-string-p (openspec-error-fix err))))

      ;; Duplicate position surfaces `position_occupied' during structural preview.
      (let ((err (should-error
                  (openspec-create-task change "1" "Duplicate")
                  :type 'openspec-cli-error)))
        (should (equal (openspec-error-code err) "position_occupied"))))))

(ert-deftest openspec-test-recognizes-waiting-and-aborted-states ()
  "The adapter exposes workflow-v1 keywords and configures Org faces buffer-locally."
  (should (equal openspec-task-state-directive
                 "#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED"))
  (with-temp-buffer
    (insert "#+TITLE: Tasks\n#+TSPEC_TASK_MODEL: workflow-v1\n")
    (org-mode)
    (should (openspec-org-task-file-p))
    (openspec-configure-org-task-states)
    (should (equal org-todo-keywords
                   '((sequence "TODO" "DOING" "VERIFY" "WAITING"
                               "|" "DONE" "CANCELLED" "ABORTED"))))
    (should (eq (cdr (assoc "VERIFY" org-todo-keyword-faces))
                'openspec-task-verify-face))
    (should (eq (cdr (assoc "WAITING" org-todo-keyword-faces))
                'openspec-task-waiting-face))
    (should (eq (cdr (assoc "ABORTED" org-todo-keyword-faces))
                'openspec-task-aborted-face)))
  (with-temp-buffer
    (insert "#+TITLE: Other\n")
    (org-mode)
    (should-not (openspec-org-task-file-p))))

(ert-deftest openspec-test-org-task-model-parsing ()
  "`openspec-org-task-model' extracts the directive value or returns nil."
  (with-temp-buffer
    (insert "#+TITLE: Tasks\n#+TSPEC_TASK_MODEL: workflow-v1\n")
    (should (equal (openspec-org-task-model) "workflow-v1")))
  (with-temp-buffer
    (insert "#+TITLE: Tasks\n#+TSPEC_TASK_MODEL:   research-v1  \t\n")
    (should (equal (openspec-org-task-model) "research-v1")))
  (with-temp-buffer
    (insert "#+TITLE: Other\n")
    (should-not (openspec-org-task-model)))
  (with-temp-buffer
    (insert "#+TITLE: Blank\n#+TSPEC_TASK_MODEL:   \n")
    (should-not (openspec-org-task-model))))

(ert-deftest openspec-test-workflow-v1-font-lock-rules-installed ()
  "Configuring a workflow-v1 buffer records and installs its font-lock rules."
  (with-temp-buffer
    (insert "#+TITLE: Tasks\n#+TSPEC_TASK_MODEL: workflow-v1\n")
    (org-mode)
    (openspec-configure-org-task-states)
    (should (equal openspec--applied-font-lock-keywords
                   openspec-workflow-v1-font-lock-keywords))
    (should (cl-some (lambda (rule)
                       (and (consp rule)
                            (string-match-p "decision" (car rule))))
                     openspec--applied-font-lock-keywords))
    (should (cl-some (lambda (rule)
                       (and (consp rule)
                            (string-match-p "REVISITS" (car rule))))
                     openspec--applied-font-lock-keywords))))

(ert-deftest openspec-test-task-model-style-reconfigure-and-switch ()
  "Re-running or switching models replaces prior rules without mutating defaults."
  (let* ((default-keywords (default-value 'org-todo-keywords))
         (research-rules
          '(("^:KIND:[ \t]+\\(hypothesis\\)[ \t]*$"
             (1 'font-lock-type-face prepend))))
         (openspec-task-model-styles
          (cons `("research-v1"
                  :directive "#+TODO: TODO DOING | DONE"
                  :todo-keywords ((sequence "TODO" "DOING" "|" "DONE"))
                  :todo-keyword-faces (("DOING" . font-lock-warning-face))
                  :font-lock-keywords ,research-rules)
                openspec-task-model-styles)))
    (with-temp-buffer
      (insert "#+TITLE: Tasks\n#+TSPEC_TASK_MODEL: workflow-v1\n")
      (org-mode)
      (openspec-configure-org-task-states)
      (should (equal openspec--applied-font-lock-keywords
                     openspec-workflow-v1-font-lock-keywords))
      ;; Re-running stays idempotent (no duplicate face entries).
      (openspec-configure-org-task-states)
      (should (= (cl-count "VERIFY" org-todo-keyword-faces :key #'car :test #'equal) 1))
      ;; Switch buffer directive to research-v1 and reconfigure.
      (goto-char (point-min))
      (re-search-forward "workflow-v1")
      (replace-match "research-v1")
      (openspec-configure-org-task-states)
      (should (equal org-todo-keywords '((sequence "TODO" "DOING" "|" "DONE"))))
      (should (eq (cdr (assoc "DOING" org-todo-keyword-faces))
                  'font-lock-warning-face))
      (should (equal openspec--applied-font-lock-keywords research-rules)))
    (should (equal (default-value 'org-todo-keywords) default-keywords))))

(ert-deftest openspec-test-unregistered-task-model-does-not-fallback ()
  "Unregistered models return nil from `openspec-org-task-file-p' and apply no style."
  (let ((default-keywords (default-value 'org-todo-keywords))
        (default-faces (default-value 'org-todo-keyword-faces)))
    (with-temp-buffer
      (insert "#+TITLE: Unknown\n#+TSPEC_TASK_MODEL: future-unknown-v9\n")
      (org-mode)
      (should (equal (openspec-org-task-model) "future-unknown-v9"))
      (should-not (openspec-org-task-file-p))
      (openspec-configure-org-task-states)
      (should-not openspec--applied-font-lock-keywords)
      (should (equal org-todo-keywords default-keywords))
      (should (equal org-todo-keyword-faces default-faces)))))

(ert-deftest openspec-test-task-delivery-summary-shows-materialized-states ()
  "Delivery summary reports parent state, closed counts, and open reason."
  (openspec-test--with-sandbox tmp
    (let* ((ctx (openspec-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path))
           (content
            (concat
             "#+TITLE: Tasks\n"
             "#+STARTUP: num\n"
             "#+TSPEC_TASK_MODEL: workflow-v1\n"
             "#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED\n\n"
             "* DONE Parent Scope\n"
             ":PROPERTIES:\n:ID: p1\n:HANDLE: parent-scope\n:END:\n"
             "** ABORTED Failed Child\n"
             ":PROPERTIES:\n:ID: c1\n:HANDLE: failed-child\n:END:\n"
             "*** Cancellation\nRecorded at: 2026-12-03T01:00:00.000Z\nUpstream API removed\n"
             "** TODO Pending Child Two\n"
             ":PROPERTIES:\n:ID: c2\n:HANDLE: pending-child-two\n:END:\n"
             "** TODO Pending Child Three\n"
             ":PROPERTIES:\n:ID: c3\n:HANDLE: pending-child-three\n:END:\n"
             "** TODO Pending Child Four\n"
             ":PROPERTIES:\n:ID: c4\n:HANDLE: pending-child-four\n:END:\n"))
           (before nil))
      (openspec-test--write-file tasks-path content)
      (setq before (openspec-test--read-file tasks-path))
      (let ((summary (openspec-task-delivery-summary change)))
        (should (string-match-p "1 DONE Parent Scope (0/4 closed) \\[undelivered_children\\]" summary))
        (should (string-match-p "1\\.1 ABORTED Failed Child" summary)))
      (should (equal (openspec-test--read-file tasks-path) before)))))

(provide 'openspec-test)
;;; openspec-test.el ends here
