# worktree-cli-and-host-integration Specification

## Purpose

定义统一的 `openspec worktree` CLI 命令树、`openspec mcp` 新增工具契约、Pi 宿主扩展（`.pi/extensions/openspec.ts`）同步内容以及构建产物打包规则。

## Requirements

### Requirement: 统一 openspec worktree CLI 命令树

系统 SHALL 在 `src/cli/commands/worktree.ts` 与 `src/commands/worktree.ts` 中注册 `openspec worktree` 命令树并挂载到 `src/cli/index.ts`，提供本地、批量、远端与运行时子命令。

#### Scenario: 执行 worktree 基础与批量管理子命令

- **WHEN** 用户运行 `openspec worktree list`、`add`、`remove`、`remove-batch`、`pairing-check` 或 `switch`
- **THEN** CLI 解析参数并调用 `src/core/worktree/` 对应服务执行操作
- **AND** 支持 `--json` 机器可读输出并在错误时返回非零退出码

#### Scenario: 执行 worktree runtime 复合动作与安全确认标志

- **WHEN** 用户运行 `openspec worktree runtime <action>`（覆盖 `inspect`、`agents`、`configure`、`provision`、`python`、`server-enroll`、`remote-sync`、`remote-preserve`、`remote-resources`、`remote-python`、`remote-observe`、`closeout`、`remove`、`remote-remove`）
- **THEN** CLI 将参数校验后分发到 `src/core/worktree/runtime.ts` 执行
- **AND** 破坏性操作在缺少显式确认标识时拒绝执行并返回交互提示

### Requirement: 统一 MCP 工具暴露（openspec mcp）

系统 SHALL 扩展 `src/integrations/mcp/tools.ts`，在 `openspec mcp` 中注册 worktree 管理与 `openspec_workspace` MCP 工具，同步更新 `openspec/specs/mcp-host-adapter/spec.md` 及 MCP 测试断言，并不再维护独立的外挂 MCP 服务器。

#### Scenario: 通过 openspec mcp 列出并调用 worktree 与 workspace 工具

- **WHEN** MCP 客户端连接 `openspec mcp` 并请求 `tools/list` 或调用 `openspec_worktree_*` / `openspec_workspace` 工具
- **THEN** 服务端返回包含完整输入 Schema 的工具定义并委托给 `src/core/worktree/` 或 `openspec worktree` 执行
- **AND** 错误结果以规范化的 `isError: true` MCP 响应透传给调用方

### Requirement: Pi 宿主扩展自动同步（.pi/extensions/openspec.ts）

系统 SHALL 扩展 `src/integrations/pi/adapter.ts`，使生成并同步到项目的 `.pi/extensions/openspec.ts` 包含 `/worktree` 斜杠命令、Worktree 与 `openspec_workspace` 工具以及归档后收尾提示钩子，同时同步更新 `openspec/specs/pi-host-adapter/spec.md` 与相关测试。

#### Scenario: 在 Pi 中执行 openspec init 或 update 后获得完整 worktree 能力

- **WHEN** 用户运行 `openspec init --tools pi` 或 `openspec update` 同步 Pi 宿主适配文件
- **THEN** 生成的 `.pi/extensions/openspec.ts` 除既有 6 个任务与校验工具外，同时注册 `/worktree` 命令、Worktree 工具、`openspec_workspace` 门禁工具与 `tool_result` 归档收尾提醒
- **AND** 工具实现优先通过 `openspec` CLI 执行，保持扩展自身的零外部 npm 依赖特性

### Requirement: 构建阶段远端辅助脚本打包与跨平台路径安全

系统 SHALL 更新 `build.js`，在执行构建时将 `src/core/worktree/remote/helpers/` 下的 8 个远端辅助脚本（Python 与 MJS）原样复制到 `dist/core/worktree/remote/helpers/`，并在全部定位逻辑中使用跨平台路径拼接。

#### Scenario: 构建产物包含完整远端辅助脚本并在全局安装后可定位

- **WHEN** 开发者运行 `node build.js` 并通过全局安装执行 `openspec worktree` 远端动作
- **THEN** `dist/core/worktree/remote/helpers/` 中存在全部 8 个脚本且保留可执行逻辑
- **AND** 脚本路径解析全部通过 `path.join()` / `path.resolve()` 基于包目录推导，在 macOS、Linux 与 Windows 下均能准确定位
