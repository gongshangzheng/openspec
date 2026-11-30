# Tasks: 添加 Emacs 原生 Org 宿主适配器

## 1. 规划与契约对齐

- [x] 1.1 创建并严格校验 `openspec/changes/add-emacs-host-adapter/` 规划制品（`proposal.md`、`design.md`、`specs/emacs-host-adapter/spec.md`、`tasks.md`）。

## 2. Emacs Lisp 适配器实现

- [x] 2.1 在 `editors/emacs/openspec-org.el` 实现 `lexical-binding: t` 原创适配器：定义 `openspec-org-cli-program`、`openspec-org-cli-extra-args`、`openspec-org-store`、`openspec-org-confirm-function`，实现结构化错误透传与 `process-file` / `json-parse-string` 封装。
- [x] 2.2 实现只读与非结构命令直接调用（`openspec-org-list-tasks`、`openspec-org-show-task`、`openspec-org-next-task`、`openspec-org-ready`、`openspec-org-edit-task`、`openspec-org-record-evidence`、`openspec-org-mark-done`、`openspec-org-reopen-task`）。
- [x] 2.3 实现结构变更预览确认管道（`openspec-org-create-task`、`openspec-org-remove-task`、`openspec-org-reorder-tasks`、`openspec-org-move-task`、`openspec-org-split-task`），渲染 `*OpenSpec Preview*`，拒绝/取消不写盘，确认后携带 `--preview-hash` 落盘。
- [x] 2.4 实现 `openspec/config.yaml` 中 `adapters.emacs.enabled` 开关解析（含 `store:` 指针仓库与 `--store` 支持），确保禁用时拒绝执行且不影响 CLI、skills 或全局 Emacs 配置。
- [x] 2.5 编写简洁的安装与命令参考文档 `editors/emacs/README.md`。

## 3. 自动化测试与跨平台验证

- [x] 3.1 编写 `editors/emacs/openspec-org-test.el` ERT 测试套件，针对真实构建的 `node bin/openspec.js` 覆盖只读/非结构直调、结构预览取消、结构预览确认写入、过期预览 `preview_hash_mismatch`、`adapters.emacs.enabled: false` 拒绝、`--store`、指针仓库以及结构化 CLI 错误传播。
- [x] 3.2 编写 `test/integrations/emacs/emacs-adapter.test.ts` Vitest 桥接测试，使用 `path.join` 处理路径并在有 `emacs` 时运行 ERT、无 `emacs` 时运行 Node 侧契约校验。
- [x] 3.3 在本地运行 `node build.js`、`eslint src/`、Emacs ERT、Vitest、`openspec validate add-emacs-host-adapter --strict` 与 `git diff --check`，并确保跨平台路径处理无硬编码斜杠与外部 checkout 路径泄漏。
