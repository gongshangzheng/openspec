# Proposal: 添加 Emacs 原生 Org 宿主适配器

## Why

阶段 4 在统一宿主适配契约（`host-adapter-contract`）定型后，需要为 Emacs 用户提供项目级的原生 Org 任务交互入口。不同于自动化代理宿主（Pi 与 stdio MCP），Emacs 是交互式编辑器宿主：结构变更必须保留“先 `--preview --json` 预览、再显式确认、最后携带 `--preview-hash` 落盘”的保护边界，同时让只读查询与非结构变更直接调用 `openspec task ... --json`，并尊重项目级 `adapters.emacs.enabled` 开关。

## What Changes

- **Emacs Lisp 原生集成（`editors/emacs/openspec-org.el`）**：基于 Emacs 28+ 内置能力（`lexical-binding: t`、`json-parse-string`、`process-file`）提供原创 Elisp 适配器，不复制任何既有 `openspec.el` 源码，也不修改 `src/core/host-adapters/registry.ts` 或用户级 Emacs 配置（`~/.emacs`、`~/.emacs.d/init.el`、`~/.config/emacs/`）。
- **结构变更交互式预览确认与直接非结构操作**：只读与非结构命令（`openspec-org-list-tasks`、`openspec-org-show-task`、`openspec-org-next-task`、`openspec-org-ready`、`openspec-org-edit-task`、`openspec-org-record-evidence`、`openspec-org-mark-done`、`openspec-org-reopen-task`）直接执行 `openspec task ... --json`；结构命令（`openspec-org-create-task`、`openspec-org-remove-task`、`openspec-org-reorder-tasks`、`openspec-org-move-task`、`openspec-org-split-task`）始终先执行 `--preview --json`，在 `*OpenSpec Preview*` 展示摘要、diff 与 `previewHash` 后通过 `openspec-org-confirm-function` 请求用户确认，拒绝或取消时直接中止不写盘，确认后才携带 `--preview-hash` 落盘并拦截过期预览（`preview_hash_mismatch`）。
- **项目级 `adapters.emacs.enabled` 开关与 Store 解析**：从项目根目录或 `store:` 指针指向的 planning home 解析 `openspec/config.yaml` 中的 `adapters.emacs.enabled`（默认启用；显式为 `false` 时拒绝适配器命令执行并给出清晰诊断，同时保持 CLI 与 skills 不受影响），并完整透传结构化 CLI 诊断（`code`、`message`、`fix`）。
- **文档与自动化测试（`editors/emacs/README.md`、`editors/emacs/openspec-org-test.el`、`test/integrations/emacs/emacs-adapter.test.ts`）**：提供配置与命令说明、直接针对已构建 `node bin/openspec.js` 的 ERT 测试套件，以及在可用环境中运行 ERT、在无 `emacs` 的 runner 上验证 Node 侧契约的 Vitest 桥接测试。

## Capabilities

### New Capabilities

- `emacs-host-adapter`: 面向 Emacs 28+ 的原生 Org 任务适配器，提供直接只读/非结构操作、结构变更预览确认与过期哈希阻断、项目级 `adapters.emacs.enabled` 开关检查与结构化错误透传。

### Modified Capabilities

- 无。本变更不修改 `src/core/host-adapters/registry.ts`、`AI_TOOLS` 列表或任何核心 CLI 契约。

## Non-Goals and Impact

- 不将 `emacs` 加入 `AI_TOOLS` 或 `DEFAULT_HOST_ADAPTERS`，避免与并行宿主分支产生不必要的注册表合并冲突。
- 不创建或修改任何全局用户配置（`~/.emacs`、`~/.emacs.d/init.el`、`~/.config/emacs/`）。
- 不引入外部 Emacs 包依赖（如 `yaml.el`），所有 JSON 解析与进程调用均使用 Emacs 28+ 内置 API。
