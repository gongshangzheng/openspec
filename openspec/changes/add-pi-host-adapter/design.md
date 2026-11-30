# Design: Pi Host Adapter (Slice 4b)

## Context

`host-adapter-contract`（Slice 4a）已在 `src/core/host-adapters/` 提供统一的项目级开关解析（`adapters.pi.enabled`）、`syncHostAdapters` 注册表缝隙以及 `UpdateFileOps` / `FileView` 干跑抽象。在此基础上，Slice 4b 为 `pi` 工具交付项目级扩展适配器，入口固定为项目根目录下的 `.pi/extensions/openspec.ts`。

## Goals and Non-Goals

### Goals

- 实现 `piHostAdapter: HostAdapterDefinition` 并注册到 `DEFAULT_HOST_ADAPTERS`。
- 通过 `path.join` 构造跨平台路径，利用 `context.view` 与 `context.ops` 实现对 `init`、`update` 及 `update --dry-run` 的一致行为。
- 生成零外部运行期依赖的 `.pi/extensions/openspec.ts`，不引用任何外部包或开发者本地检出路径。
- 通过 `OPENSPEC_BIN || 'openspec'` 与可选 JSON 数组 `OPENSPEC_CLI_ARGS` 解析 CLI，直接执行命令并透传结构化错误。

### Non-Goals

- 不引入 `ctx.ui.confirm` 或任何人类交互确认弹窗。
- 不实现 Git worktree 管理、远端操作、子代理编排、hooks 或动态规则注入。
- 不修改用户级全局目录（例如 `~/.pi` 或 `~/.config`）。

## Decisions

### 1. 模块布局与受管入口常量

在 `src/integrations/pi/` 下组织实现：

- `src/integrations/pi/adapter.ts`：定义常量 `PI_EXTENSION_PATH_SEGMENTS = ['.pi', 'extensions', 'openspec.ts']` 与受管头注释 `PI_MANAGED_EXTENSION_HEADER = '// Managed by OpenSpec — do not edit manually'`，实现 `renderPiExtensionSource()`、`isManagedPiExtension(content)` 与 `piHostAdapter`。
- `src/integrations/pi/index.ts`：导出 `piHostAdapter`、受管头标识及源码渲染辅助函数。
- `src/core/host-adapters/registry.ts`：将 `piHostAdapter` 注册到 `DEFAULT_HOST_ADAPTERS`。

受管判定显式检查去除可选 UTF-8 BOM 后的首行是否以 `PI_MANAGED_EXTENSION_HEADER` 开头，不依赖正则猜测。若目标路径已存在用户自管文件或目录，同步与清理操作均跳过该路径并返回空数组。

### 2. 跨平台路径与干跑语义

- 目标文件绝对路径统一使用 `path.join(context.projectPath, ...PI_EXTENSION_PATH_SEGMENTS)` 拼接，避免硬编码正斜杠，兼容 POSIX 与 Windows 路径分隔符。
- `sync(context)` 与 `remove(context)` 全部通过 `context.view` 读取状态，通过 `context.ops.writeFile(..., 'pi')` 与 `context.ops.removeFile(..., 'pi')` 执行写入和删除。
- 当已有受管文件内容与最新生成结果字节一致时，`sync` 直接返回空数组而不重复写盘；在 `--dry-run` 下，`UpdatePlanRecorder` 会据此保持规划与真实更新完全对齐。

### 3. 可移植的 `.pi/extensions/openspec.ts` 运行时契约

生成的扩展文件只从 Node.js 内置模块（`node:child_process`、`node:path`、`node:util`）导入 `execFile`、`path` 和 `promisify`，不导入任何第三方 Pi SDK 或 TypeBox 包：

- **默认导出函数**：`export default function openspecExtension(pi: PiExtensionAPI): void`，使用纯 JSON Schema 对象注册以下六个工具：
  - `openspec_task_list`：执行 `openspec task list --change <change> --json [--store <store>]`。
  - `openspec_task_show`：执行 `openspec task show <taskId> --change <change> --json [--sections <sections>] [--store <store>]`。
  - `openspec_task_next`：执行 `openspec task next --change <change> --json [--store <store>]`。
  - `openspec_task_ready`：执行 `openspec task ready --change <change> --json [--store <store>]`。即使 `ready: false` 导致退出码为 1，只要标准输出包含结构化 JSON 就绪报告（无 `status` 错误数组），仍原样返回该报告。
  - `openspec_task_mutate`：覆盖 `create`、`edit`、`remove`、`reorder`、`move`、`split`、`evidence`、`done` 与 `reopen` 九种操作，直接拼装对应 `openspec task <op> ... --change <change> --json` 参数执行，无任何 `ctx.ui.confirm` 调用；结构化操作支持可选 `preview`（透传 `--preview`）与 `previewHash`（透传 `--preview-hash`）。若对 `evidence`、`done` 或 `reopen` 传入 `preview` 或 `previewHash`，扩展立即抛出带 `unsupported_preview_operation` 错误码的异常。
  - `openspec_validate`：执行 `openspec validate [item] [--all] [--changes] [--specs] [--archived] [--report <full|findings>] [--type <change|spec>] [--strict] --no-interactive --json [--store <store>]`。当 CLI 返回含 `items` 或 `itemFindings` 的校验报告 JSON 时直接返回，即便存在校验失败条目导致退出码为 1 也不丢弃报告细节；若返回 `status` 错误（如损坏配置或非法请求），则抛出结构化错误。
- **工作目录解析**：所有工具接受可选 `cwd?: string`，未提供时依次回退到 `ctx?.cwd` 与 `process.cwd()`，再通过 `path.resolve` 规范化。
- **CLI 可执行解析**：优先读取 `process.env.OPENSPEC_BIN`（默认 `'openspec'`），并支持将 `process.env.OPENSPEC_CLI_ARGS` 解析为字符串数组作为前置参数（非法 JSON 或非字符串数组时显式报错，不做静默回退）。
- **结构化错误传播**：定义 `OpenSpecCliError`（携带 `code`、`fix`、`target`、`exitCode`、`stderr`）。CLI 非零退出时优先解析 `stdout`/`stderr` 中的 `{ status: [{ code, message, fix, target }] }`，抛出带有原始错误码与修复提示的 `OpenSpecCliError`，确保 Pi 运行时能将工具调用标记为失败并保留完整诊断。

## File Map

- **New**:
  - `src/integrations/pi/adapter.ts`
  - `src/integrations/pi/index.ts`
  - `test/integrations/pi/pi-adapter.test.ts`
- **Modified**:
  - `src/core/host-adapters/registry.ts`（将 `piHostAdapter` 注册进 `DEFAULT_HOST_ADAPTERS`）
