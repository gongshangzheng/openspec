# emacs-host-adapter Specification

## Purpose

定义基于 OpenSpec CLI 的原创 Emacs Org 适配层，覆盖直接执行的只读与非结构命令、结构变更的交互式预览与确认流程、项目级 adapters.emacs.enabled 开关以及跨项目 --store 与结构化诊断透传。

## Requirements

### Requirement: Execute read and non-structural Org task commands directly via CLI

Emacs 适配器 SHALL 通过可配置 CLI 入口直接执行只读与非结构 Org 任务命令（list、show、next、ready、edit、evidence、done、reopen），并向调用方返回解析后的 JSON 结果。

#### Scenario: Direct read and non-structural mutations succeed without preview prompt

- **WHEN** 用户或 Elisp 调用方在已启用的项目中执行 `openspec-org-list-tasks`、`openspec-org-show-task`、`openspec-org-next-task`、`openspec-org-ready`、`openspec-org-edit-task`、`openspec-org-record-evidence`、`openspec-org-mark-done` 或 `openspec-org-reopen-task`
- **THEN** 适配器直接执行对应的 `openspec task ... --json` 命令而不触发交互确认提示
- **AND** 在 `openspec task ready --json` 返回 `ready: false` 时正常返回就绪报告而不是误报失败

### Requirement: Enforce interactive preview and approval for structural Org task mutations

Emacs 适配器 SHALL 对所有结构任务变更（create、remove、reorder、move、split）先执行 `--preview --json`，在 `*OpenSpec Preview*` 展示摘要、diff 与 `previewHash` 并请求确认，取消时不写盘，确认后才携带 `--preview-hash` 执行写入。

#### Scenario: Preview cancel or decline aborts without mutating disk

- **WHEN** 用户执行结构变更命令且 `openspec-org-confirm-function` 返回 `nil`
- **THEN** 适配器仅执行 `--preview --json` 并填充 `*OpenSpec Preview*` 缓冲区
- **AND** 中止执行且磁盘上的 `tasks.org` 保持原样未修改

#### Scenario: Approved structural mutation applies with previewHash and rejects stale drift

- **WHEN** 用户对结构变更的 `*OpenSpec Preview*` 确认批准后 `tasks.org` 在提交前未发生外部变化
- **THEN** 适配器携带匹配 `previewHash` 执行 CLI 写盘并应用变更
- **AND** 若确认期间文件被外部修改，适配器表面化 CLI 返回的 `preview_hash_mismatch` 错误且不修改磁盘

### Requirement: Respect project-level adapters.emacs.enabled switch and store routing

Emacs 适配器 SHALL 解析项目或 `store:` 指针指向 planning home 的 `openspec/config.yaml` 中的 `adapters.emacs.enabled` 开关，并在禁用时拒绝适配器命令执行而不影响 CLI 或 skills。

#### Scenario: Disabled adapters.emacs.enabled blocks adapter execution cleanly

- **WHEN** 已解析 planning home 的 `openspec/config.yaml` 显式配置 `adapters.emacs.enabled: false`
- **THEN** Emacs 适配器命令立即以清晰诊断拒绝执行且不修改磁盘
- **AND** 在使用 `--store <id>` 或 `store:` 指针仓库时同样以目标 store 的配置为准，且底层 CLI 与 skills 仍保持可用

### Requirement: Propagate structured CLI diagnostics without touching global Emacs config

Emacs 适配器 SHALL 将 CLI 返回的 `code`、`message` 与 `fix` 诊断完整传播为 Emacs 错误信号，且在任何运行与测试路径中都不读写用户级 Emacs 配置文件。

#### Scenario: Structured CLI errors surface original code and fix without global side effects

- **WHEN** 底层 `openspec` CLI 因校验失败、锁冲突或 `preview_hash_mismatch` 返回非零状态与 JSON `status`
- **THEN** Emacs 适配器抛出保留原始 `code`、`message` 与 `fix` 的错误信号
- **AND** 全程不创建或修改 `~/.emacs`、`~/.emacs.d/init.el`、`~/.config/emacs/` 或无关项目文件

### Requirement: Support cross-platform Emacs and Node verification bridge

Emacs 适配器 SHALL 提供针对真实 CLI 的 ERT 测试与跨平台 Vitest 桥接测试，在存在 `emacs` 的环境中运行完整 ERT，在缺少 `emacs` 的 runner 上执行 Node 侧开关与预览契约校验。

#### Scenario: Vitest bridge adapts cleanly across macOS, Linux, and Windows runners

- **WHEN** 在任意受支持操作系统上运行 `test/integrations/emacs/emacs-adapter.test.ts`
- **THEN** 若 `PATH` 上存在 `emacs` 可执行文件则运行 `editors/emacs/openspec-org-test.el` 全套 ERT 用例
- **AND** 若 `PATH` 上不存在 `emacs`，测试仍校验适配器文件存在性及 `adapters.emacs` 与 CLI 预览/过期哈希契约并正常通过
