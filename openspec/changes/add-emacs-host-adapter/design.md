# Design: Emacs 原生 Org 宿主适配器

## Context

`host-adapter-contract` 规格已经确立了 CLI 作为文件锁、快照哈希、预览生成、结构校验与 `tasks.org` 原子写唯一所有者的地位，并区分了两类宿主调用模式：自动化宿主（Pi、MCP）直接执行，而交互式编辑器宿主（Emacs）必须对结构变更保留“预览 -> 展示 diff 与 `previewHash` -> 真实确认 -> `--preview-hash` 提交”的流程。同时，`openspec/config.yaml` 的 `adapters.emacs.enabled` 开关已经由 `src/core/host-adapters/config.ts` 纳入项目级解析。

## Goals / Non-Goals

- **Goals**:
  - 在 `editors/emacs/openspec-org.el` 中实现纯 Emacs 28+ 内置 API（`lexical-binding: t`、`json-parse-string`、`process-file`）驱动的原创 Elisp 适配器。
  - 将只读与非结构命令直接路由至 `openspec task ... --json`，将所有结构变更严格路由至 `--preview --json` -> `*OpenSpec Preview*` -> `openspec-org-confirm-function` -> `--preview-hash <hash>`。
  - 在执行任何适配器命令前解析项目根目录或 `store:` 指针指向 planning home 的 `openspec/config.yaml`，落实 `adapters.emacs.enabled` 开关语义，并将 CLI 结构化错误（`code`、`message`、`fix`）直接转换为 Emacs 错误信号。
  - 提供独立运行的 ERT 测试套件（`editors/emacs/openspec-org-test.el`）与 Vitest 桥接测试（`test/integrations/emacs/emacs-adapter.test.ts`）。
- **Non-Goals**:
  - 不修改 `src/core/host-adapters/registry.ts` 或 CLI 核心代码。
  - 不依赖外部 ELPA 包，不写入任何 `~/.emacs*` 或 XDG 全局目录。

## Decisions

### 1. CLI 进程抽象与可配置入口

通过四个 `defcustom` 控制调用方式：`openspec-org-cli-program`（默认 `"openspec"`）、`openspec-org-cli-extra-args`（默认 `nil`，测试或本地开发可设为 `("/path/to/bin/openspec.js")` 并配合 `"node"`）、`openspec-org-store`（默认 `nil`，非空时附加 `--store <id>`）与 `openspec-org-confirm-function`（默认 `#'y-or-n-p`）。底层使用 `process-file` 分离捕获 stdout 与 stderr（通过临时 stderr 文件），并在 `unwind-protect` 中清理临时缓冲区与文件，以保证 macOS、Linux、Windows（含 `node` 包装路径）及 TRAMP 环境下的行为一致。

### 2. JSON 解析与结构化错误透传

- 使用 Emacs 28+ 内置 `json-parse-string`（`:object-type 'plist :array-type 'list :null-object nil :false-object :false`）解析 CLI stdout。
- 对于 `openspec task ready --json`，当 `ready` 为 `:false` 时 CLI 会返回完整的 JSON 就绪报告并将退出码设为 `1`。适配器据此识别合法就绪响应（含 `:ready` 且无错误 `:status` 数组）并正常返回报告，而不将其误判为进程失败。
- 对于其他非零退出码，优先解析 stdout/stderr JSON 中的 `status[0]`（提取 `code`、`message`、`fix`、`target`），并统一抛出自定义 `openspec-org-cli-error` 信号，保证错误信息保留原始 `code` 与修复提示 `fix`，不做静默降级。

### 3. 结构变更交互确认状态机

- **只读与非结构命令**（`list-tasks`、`show-task`、`next-task`、`ready`、`edit-task`、`record-evidence`、`mark-done`、`reopen-task`）直接执行 `openspec task <subcommand> ... --json`。
- **结构命令**（`create-task`、`remove-task`、`reorder-tasks`、`move-task`、`split-task`）全部走共享预览确认管道：
  1. 追加 `--preview --json` 调用 CLI，禁止提前写盘。
  2. 将返回字段（`operation`、`change`、`sourcePath`、`summary`、`snapshotHash`、`previewHash` 与 `diff`）写入 `*OpenSpec Preview*` 缓冲区（在交互模式下弹出显示）。
  3. 调用 `openspec-org-confirm-function` 请求确认。若返回 `nil`，立即中止并返回取消结果 plist（`:applied :false :cancelled t :decision cancelled :previewHash <hash>`），绝不发起第二次 CLI 调用。
  4. 若返回非 `nil`，则以相同操作参数加上 `--preview-hash <hash>` 调用 CLI 执行写盘；若期间文件被外部修改或参数漂移，CLI 将返回 `preview_hash_mismatch` 并由适配器直接抛出。

### 4. `adapters.emacs.enabled` 与 `store:` 指针解析

由于 Emacs 标准库不包含 YAML 解析器，适配器内置轻量且具备块标量（`|` / `>`）跳过与缩进栈感知能力的配置扫描器，从 `openspec/config.yaml` 中提取顶层 `store:` 与 `adapters.emacs.enabled`：

- 若设置了 `openspec-org-store`，或从 `default-directory` 向上查找到的最近 `openspec/` 属于仅含 `store:` 指针、无 `specs/` 与 `changes/` 的指针仓库，或本地未找到 `openspec/`（可能存在全局 `defaultStore`），则调用 `openspec list --json`（必要时附带 `--store`）获取权威 `root.path`，并读取 `<root.path>/openspec/config.yaml`。
- 若最近 `openspec/` 自身具备规划目录（`specs/` 或 `changes/`）且未指定 `openspec-org-store`，则直接读取该目录的 `openspec/config.yaml`，无需额外进程开销。
- 仅当 `adapters.emacs.enabled` 显式为布尔 `false` 时抛出 `openspec-org-disabled-error` 拒绝适配器调用；省略或非布尔值按既有契约默认视为启用（`t`）。

### 5. 跨平台测试与 Vitest 桥接策略

- `editors/emacs/openspec-org-test.el` 使用 Emacs 内置 `ert` 对已构建的 `node bin/openspec.js` 进行端到端测试，每个测试用例在独立临时目录中创建临时 HOME/XDG 隔离环境、`openspec` 项目、store（含指针仓库场景）与 `tasks.org`。
- `test/integrations/emacs/emacs-adapter.test.ts` 使用 Node.js `path.join` / `path.resolve` 定位路径：当 `PATH` 上存在 `emacs` 可执行文件时，在 Vitest 中直接运行 `emacs --batch -L editors/emacs -l editors/emacs/openspec-org-test.el -f ert-run-tests-batch-and-exit`；当 CI runner 未安装 `emacs` 时，校验 `editors/emacs/openspec-org.el` 文件与自定义符号声明存在，并通过 `runCLI` 与 `resolveHostAdapterSwitch` 在 Node 侧验证 `adapters.emacs` 开关及 CLI `--preview` / `--preview-hash` 过期阻断契约，确保跨平台 CI 均不误报失败。

## Risks / Trade-offs

- **自研缩进敏感 YAML 扫描器**：只解析 `store:` 与 `adapters.emacs.enabled` 所需子集（含块标量跳过、行内流映射 `{ enabled: false }` 与注释剥离），不支持锚点/别名等复杂 YAML 特性；权衡在于零外部 ELPA 依赖且对典型 `openspec/config.yaml` 稳定可靠。
- **Windows 上 `emacs --batch` 与路径分隔符**：Elisp 与 Node 桥接测试统一使用 `path.join` / `expand-file-name` 避免硬编码斜杠，并在未安装 `emacs` 的 runner 上自动降级执行 Node 侧契约测试。
