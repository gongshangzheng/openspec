# Proposal: Add Pi Host Adapter

## Why

Phase 4 Slice 4a 已确定共享的宿主适配协议与项目级开关契约，现在需要为 Pi（`pi`）落地具体适配器。若缺少该适配器，选择 Pi 的项目仍需手写或复制 `.pi/extensions/openspec.ts`，既难以保证便携性与跨平台 CLI 调用一致，也无法随 `openspec init` 和 `openspec update` 自动同步或清理。

## What Changes

- **新增 Pi 宿主适配器（`src/integrations/pi/`）**：实现 `piHostAdapter`（`id: 'pi'`、`toolIds: ['pi']`），在项目启用 Pi 时生成可移植、自包含的 `.pi/extensions/openspec.ts` 扩展入口，并在文件头部写入受管标识注释 `// Managed by OpenSpec — do not edit manually`。
- **注册内置适配器（`src/core/host-adapters/registry.ts`）**：将 `piHostAdapter` 加入 `DEFAULT_HOST_ADAPTERS`，使 `openspec init`、`openspec update` 与 `openspec update --dry-run` 自动同步或按 `adapters.pi.enabled` 开关清理受管入口。
- **直接执行且零外部依赖的 Pi 工具封装**：生成的 `.pi/extensions/openspec.ts` 仅使用 Node.js 内置模块与纯 JSON Schema 对象注册 `openspec_task_list`、`openspec_task_show`、`openspec_task_next`、`openspec_task_ready`、`openspec_task_mutate` 和 `openspec_validate` 工具，通过 `OPENSPEC_BIN`（默认 `openspec`）及可选 `OPENSPEC_CLI_ARGS` 直接调用 `openspec ... --json`，不弹窗确认，支持可选 `preview`、`previewHash`、`store` 与 `cwd`，并原样透传结构化 CLI 错误。
- **端到端与生命周期测试（`test/integrations/pi/pi-adapter.test.ts`）**：覆盖 `init --tools pi`、`update`、`update --dry-run`、开关停用、用户自定义 `.pi/extensions/openspec.ts` 保护、`store:` 指针仓库解析、零全局配置写入，以及生成扩展工具对照已构建 CLI 的端到端执行。

## Capabilities

### New Capabilities

- `pi-host-adapter`: 项目级 Pi 宿主扩展生命周期同步与基于 OpenSpec CLI 的直接执行工具注册。

### Modified Capabilities

无现有 capability 的对外契约变更；本变更复用既有的 `host-adapter-contract`、`cli-init` 与 `cli-update` 规范。

## Impact

- 仅涉及新增 `src/integrations/pi/`、注册 `src/core/host-adapters/registry.ts`、新增 `test/integrations/pi/pi-adapter.test.ts` 及对应 OpenSpec 变更文档。
- 不修改 `SKILL.md` / OPSX 模板、不引入 Git worktree 工具、远端操作、子代理编排、hooks 或动态规则注入，也不写入用户级全局配置（`~/.pi`、`~/.config` 等）。
