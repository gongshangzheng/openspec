# pi-host-adapter Specification

## Purpose

为使用 Pi 编码代理的项目提供项目级 `.pi/extensions/openspec.ts` 扩展同步与清理能力，并通过可移植的 OpenSpec CLI 调用直接暴露任务、校验、Worktree 生命周期管理、`/worktree` 命令与归档收尾提醒。

## Requirements

### Requirement: Synchronize and clean up project-local Pi extension safely

当项目选择 `pi` 工具且未在生效的 `openspec/config.yaml` 中关闭 `adapters.pi.enabled` 时，`piHostAdapter` SHALL 在项目根目录下同步受管的 `.pi/extensions/openspec.ts`，支持 `--dry-run` 规划；当适配器被禁用或不再选中时仅删除带受管头标识的文件，保留用户自管文件、技能、CLI 与全局配置。

#### Scenario: Init and update write managed Pi extension using resolved planning root

- **WHEN** 用户在本地仓库或 `store:` 指针仓库执行 `openspec init --tools pi` 或 `openspec update`，且规划归属配置中的 `adapters.pi.enabled` 未设为 `false`
- **THEN** 适配器使用跨平台路径解析写入带有受管头注释的 `.pi/extensions/openspec.ts`
- **AND** 不修改 `store:` 指针仓库自身的 `openspec/config.yaml`，也不创建或修改任何用户级全局配置文件

#### Scenario: Disable or deselect removes only OpenSpec-managed extension and supports dry-run

- **WHEN** `adapters.pi.enabled` 设为 `false` 并执行 `openspec update --dry-run` 及真实 `openspec update`
- **THEN** `--dry-run` 计划记录删除 `.pi/extensions/openspec.ts` 而不修改磁盘
- **AND** 真实更新仅删除带受管头注释的 `.pi/extensions/openspec.ts`，同时完整保留无关用户文件、`.agents/skills/` 技能与 CLI 命令

#### Scenario: User-owned extension without managed header is preserved

- **WHEN** 项目中的 `.pi/extensions/openspec.ts` 不包含 OpenSpec 受管头注释
- **THEN** 无论 `adapters.pi.enabled` 为启用还是禁用，`sync` 与 `remove` 均不得覆盖或删除该用户文件

#### Scenario: Cross-platform extension path resolution on Windows and POSIX

- **WHEN** 适配器在不同操作系统上构建或规划 `.pi/extensions/openspec.ts` 路径
- **THEN** 路径始终通过原生路径拼接 API 解析自项目根目录，并按所运行平台的路径分隔符与大小写规则正确读写文件

### Requirement: Register zero-dependency portable Pi tools with direct CLI execution

生成的 `.pi/extensions/openspec.ts` SHALL 不导入外部 Pi 运行期包且不硬编码本地检出路径，通过 `OPENSPEC_BIN` 与可选 `OPENSPEC_CLI_ARGS` 直接注册任务、校验、Worktree 生命周期与提案工作区工具，并在宿主支持时挂载 `/worktree` 命令与 `openspec archive` 后的 `tool_result` 收尾提醒钩子，无需触发 `ctx.ui.confirm`。

#### Scenario: Portable tool, command, and archive-reminder hook registration without external imports

- **WHEN** 在独立测试上下文或 Pi 宿主中加载生成的 `.pi/extensions/openspec.ts`
- **THEN** 扩展使用纯 JSON Schema 参数对象注册 `openspec_task_list`、`openspec_task_show`、`openspec_task_next`、`openspec_task_ready`、`openspec_task_mutate`、`openspec_validate`、`worktree_list`、`worktree_add`、`worktree_remove`、`worktree_remove_batch`、`worktree_pairing_check`、`worktree_switch`、`worktree_runtime` 和 `openspec_workspace`
- **AND** 当 `pi.registerCommand` 与 `pi.on` 可用时注册 `/worktree` 斜杠命令及 `tool_result` 归档收尾提醒钩子
- **AND** 模块仅依赖 Node.js 内置模块，不包含开发机本地仓库路径，也不调用 `ctx.ui.confirm`

#### Scenario: Direct task mutation execution supports optional preview and stale previewHash check

- **WHEN** 调用 `openspec_task_mutate` 执行结构化或状态类任务变更
- **THEN** 工具直接调用 `openspec task <op> ... --json`，不触发 `ctx.ui.confirm` 或其他人工确认交互
- **AND** 传入 `preview: true` 时透传 `--preview` 返回差异与哈希而不写入磁盘；传入过期的 `previewHash` 时由 CLI 拒绝并返回 `preview_hash_mismatch` 错误码

#### Scenario: Structured CLI errors and store scoping propagate without fallback

- **WHEN** 调用任务工具或 `openspec_validate` 时指定了 `--store`、无效任务参数或发生 CLI 锁定/校验失败
- **THEN** 扩展将 `--store` 与目标工作目录精确透传至 CLI，并将 CLI 返回的原始 `code`、`message` 与 `fix` 诊断信息作为异常抛出，不做静默吞错或默认回退
