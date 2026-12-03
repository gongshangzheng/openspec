;;; openspec-test.el --- ERT tests for openspec.el -*- lexical-binding: t; -*-

;;; Commentary:

;; End-to-end ERT test suite exercising `openspec.el' against the real
;; built `node bin/openspec.js' CLI in isolated temporary directories.

;;; Code:

(require 'ert)
(require 'cl-lib)
(require 'subr-x)
(require 'openspec)

(defconst openspec-test--repo-root
  (file-truename
   (expand-file-name
    "../.."
    (file-name-directory (or load-file-name buffer-file-name default-directory))))
  "Absolute repository root directory containing `bin/openspec.js'.")

(defconst openspec-test--cli-bin
  (expand-file-name "bin/openspec.js" openspec-test--repo-root)
  "Path to the built OpenSpec CLI entrypoint.")

(defconst openspec-test--node-program
  (or (executable-find "node") "node")
  "Node.js executable path.")

(defconst openspec-test--sample-tasks
  (concat
   "#+TITLE: Tasks\n"
   "#+STARTUP: num\n"
   "#+OPENSPEC_TASK_MODEL: leaf-v1\n"
   "#+TODO: TODO DOING | DONE CANCELLED\n\n"
   "* TODO First task\n"
   ":PROPERTIES:\n"
   ":ID: t1\n"
   ":END:\n"
   "Implement first task.\n"
   "** Acceptance Criteria\n"
   "First task tests pass.\n\n"
   "* TODO Second task\n"
   ":PROPERTIES:\n"
   ":ID: t2\n"
   ":DEPENDS_ON: t1\n"
   ":END:\n"
   "Implement second task.\n"
   "** Acceptance Criteria\n"
   "Second task tests pass.\n")
  "Baseline `tasks.org' content for ERT tests.")

(defconst openspec-test--waiting-aborted-tasks
  (concat
   "#+TITLE: Tasks\n"
   "#+STARTUP: num\n"
   "#+OPENSPEC_TASK_MODEL: leaf-v1\n"
   "#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED\n\n"
   "* WAITING Release\n"
   ":PROPERTIES:\n"
   ":ID: release\n"
   ":END:\n"
   "Release the deployment.\n"
   "** ABORTED Deploy\n"
   ":PROPERTIES:\n"
   ":ID: deploy\n"
   ":END:\n"
   "Deploy failed.\n"
   "*** Acceptance Criteria\n"
   "Deploy reaches production.\n\n"
   "** TODO Verify\n"
   ":PROPERTIES:\n"
   ":ID: verify\n"
   ":END:\n"
   "Verify the release.\n"
   "*** Acceptance Criteria\n"
   "Release is verified.\n")
  "Tasks.org content mixing a WAITING parent with an ABORTED leaf.")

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

(defun openspec-test--readme-elisp-block (needle)
  "Return the first ```elisp block in editors/emacs/README.md containing NEEDLE."
  (let* ((path (expand-file-name "editors/emacs/README.md" openspec-test--repo-root))
         (text (openspec-test--read-file path))
         (pos 0)
         (block nil))
    (while (and (not block) (string-match "^```elisp\n" text pos))
      (let ((start (match-end 0)))
        (if-let* ((end (string-match "^```" text start)))
            (let ((candidate (string-trim (substring text start end))))
              (setq pos end)
              (when (string-match-p needle candidate)
                (setq block candidate)))
          (setq pos (length text)))))
    (unless block
      (error "No Elisp README snippet containing %S" needle))
    block))

(defun openspec-test--raw-cli (cwd &rest args)
  "Run `node bin/openspec.js' directly in CWD with ARGS.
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
        (error "openspec init failed: %s" (plist-get init-res :stderr))))
    (openspec-test--write-file
     (expand-file-name "openspec/config.yaml" project-dir)
     (or config-yaml "schema: spec-driven-org\n"))
    (let ((new-res (openspec-test--raw-cli project-dir "new" "change" "demo" "--json")))
      (unless (eql (plist-get new-res :exit-code) 0)
        (error "openspec new change failed: %s" (plist-get new-res :stderr))))
    (openspec-test--write-file
     (expand-file-name "openspec/changes/demo/proposal.org" project-dir)
     "* Why\nTest Emacs adapter.\n\n* What Changes\n- Verify Org adapter.\n")
    (let ((tasks-path (expand-file-name "openspec/changes/demo/tasks.org" project-dir)))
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
                  "OPENSPEC_SKILLS_SCOPE=project")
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

(ert-deftest openspec-test-native-position-choices-bind-stable-identity ()
  "Choosing a display position captures an Org ID before later writes."
  (openspec-test--with-sandbox tmp
    (let* ((ctx (openspec-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path))
           (header "#+OPENSPEC_TASK_MODEL: leaf-v1\n#+TODO: TODO DOING | DONE CANCELLED\n")
           (a "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n")
           (b "* TODO Beta\n:PROPERTIES:\n:ID: beta\n:END:\n")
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
        (should (equal (plist-get (car tasks) :orgId) "t1")))
      (let* ((next-res (openspec-next-task change))
             (next-info (plist-get next-res :next)))
        (should (equal (plist-get next-info :state) "ready"))
        (should (equal (plist-get next-info :orgId) "t1")))
      (let* ((shown (openspec-show-task change "id:t1" "all"))
             (task (plist-get shown :task)))
        (should (equal (plist-get task :orgId) "t1"))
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
      (let ((shown (openspec-show-task change "id:t1" "all")))
        (should (equal (plist-get (plist-get shown :task) :title) "First task updated"))
        (should (equal (plist-get (car (plist-get (plist-get shown :task) :custom)) :title)
                       "Notes")))

      ;; start + evidence + done + reopen on t1
      (openspec-start-task change "id:t1")
      (let ((ev (openspec-record-evidence
                 change "id:t1" "pass" "All checks passed." "Verified t1")))
        (should (eq (plist-get ev :applied) t)))
      (let ((done-res (openspec-mark-done change "id:t1")))
        (should (eq (plist-get done-res :applied) t)))
      (should (equal (plist-get (plist-get (openspec-next-task change) :next) :orgId) "t2"))

      ;; Reopen t1 back to TODO
      (let ((reopen-res (openspec-reopen-task change "id:t1" "Needs refinement")))
        (should (eq (plist-get reopen-res :applied) t)))
      (should (equal (plist-get (plist-get (openspec-next-task change) :next) :orgId) "t1"))

      ;; Complete both tasks to verify ready = t
      (openspec-start-task change "id:t1")
      (openspec-record-evidence change "id:t1" "pass" "Re-verified t1.")
      (openspec-mark-done change "id:t1")
      (openspec-start-task change "id:t2")
      (openspec-record-evidence change "id:t2" "pass" "Verified t2.")
      (openspec-mark-done change "id:t2")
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
               (part-a (concat "id:" (nth 0 parts)))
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
                      "task" "list" "--change" change "--json")))
        (should (eql (plist-get cli-res :exit-code) 0))))

    ;; 2. Store + store: pointer repo switch resolution and --store routing
    (let* ((store-base (expand-file-name "team-store" tmp))
           (store-ctx (openspec-test--setup-project
                       store-base
                       "schema: spec-driven-org\nadapters:\n  emacs:\n    enabled: true\n"))
           (store-root (plist-get store-ctx :project-dir))
           (reg-res (openspec-test--raw-cli
                     tmp "store" "register" store-root "--id" "team-org" "--yes" "--json"))
           (pointer-repo (expand-file-name "pointer-repo" tmp))
           (other-dir (expand-file-name "unrelated-dir" tmp)))
      (unless (eql (plist-get reg-res :exit-code) 0)
        (error "openspec store register failed: %s" (plist-get reg-res :stderr)))
      (make-directory other-dir t)
      ;; Pointer repo sets local adapters.emacs.enabled: false (inert per spec),
      ;; while store config keeps emacs enabled.
      (openspec-test--write-file
       (expand-file-name "openspec/config.yaml" pointer-repo)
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
       (expand-file-name "openspec/config.yaml" store-root)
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
      ;; Marking DONE without passing evidence preserves CLI code & fix.
      (openspec-start-task change "id:t1")
      (let ((err (should-error (openspec-mark-done change "id:t1")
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

(ert-deftest openspec-test-displays-waiting-and-aborted-states ()
  "List and show commands pass WAITING and ABORTED states through unchanged."
  (openspec-test--with-sandbox tmp
    (let* ((ctx (openspec-test--setup-project tmp))
           (default-directory (file-name-as-directory (plist-get ctx :project-dir)))
           (change (plist-get ctx :change))
           (tasks-path (plist-get ctx :tasks-path)))
      (openspec-test--write-file tasks-path openspec-test--waiting-aborted-tasks)
      (let* ((listed (openspec-list-tasks change))
             (states (mapcar (lambda (task) (plist-get task :state))
                             (plist-get listed :tasks))))
        (should (equal states '("WAITING" "ABORTED" "TODO"))))
      ;; The interactive list summary renders both states without error.
      (cl-letf (((symbol-function 'completing-read) (lambda (&rest _args) change)))
        (call-interactively #'openspec-list-tasks))
      (unwind-protect
          (with-current-buffer (get-buffer "*OpenSpec Tasks*")
            (let ((text (buffer-string)))
              (should (string-match-p "^1\\s-+WAITING\\s-+Release" text))
              (should (string-match-p "^1\\.1\\s-+ABORTED\\s-+Deploy" text))))
        (when (get-buffer "*OpenSpec Tasks*")
          (kill-buffer "*OpenSpec Tasks*")))
      (let ((parent (plist-get (openspec-show-task change "id:release") :task)))
        (should (equal (plist-get parent :state) "WAITING"))
        (should (equal (plist-get parent :materializedState) "WAITING"))
        (should (eq (plist-get parent :staleState) :false)))
      (let ((leaf (plist-get (openspec-show-task change "id:deploy") :task)))
        (should (equal (plist-get leaf :state) "ABORTED"))
        (should (equal (plist-get leaf :materializedState) "ABORTED"))
        (should (eq (plist-get leaf :staleState) :false))))))

(ert-deftest openspec-test-readme-org-todo-keyword-snippet ()
  "The README Org snippet loads and registers WAITING/ABORTED keywords and faces."
  (require 'org)
  (let* ((snippet (openspec-test--readme-elisp-block "openspec-org-todo-keyword-faces"))
         (org-todo-keywords '((sequence "TODO" "|" "DONE")))
         (org-todo-keyword-faces nil))
    (eval (car (read-from-string (concat "(progn\n" snippet "\n)"))) t)
    (should (equal org-todo-keywords openspec-org-todo-keywords))
    (should (eq (cdr (assoc "WAITING" org-todo-keyword-faces)) 'warning))
    (should (eq (cdr (assoc "ABORTED" org-todo-keyword-faces)) 'error))
    (let ((sequence (car openspec-org-todo-keywords)))
      (should (< (cl-position "WAITING" sequence :test #'equal)
                 (cl-position "|" sequence :test #'equal)))
      (should (> (cl-position "ABORTED" sequence :test #'equal)
                 (cl-position "|" sequence :test #'equal))))))

(provide 'openspec-test)
;;; openspec-test.el ends here
