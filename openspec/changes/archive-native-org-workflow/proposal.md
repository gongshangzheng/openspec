# Proposal

## Why

切片 2c 已提供基于 `CRITERIA_SHA256` 的任务证据评估与就绪检查，切片 3a 已交付原生 `spec.org` 保真写回与 `openspec sync`，但 `openspec archive` 仍只检查 Markdown 复选框并默认合并 `spec.md`，无法为 Org 变更提供证据门禁与原生规格归档。与此同时，多处代码仍按字面量判断 `spec-driven-org`，导致通过 `openspec schema fork spec-driven-org` 派生的自定义 Org schema 无法获得一致支持，且共享 workflow skills 与 OPSX 命令模板仍写死 `tasks.md` 复选框。

## What Changes

- 将 Org 工作流判定从字面量 `spec-driven-org` 泛化为按 schema 声明的 `.org` 产物识别，一致支持通过 `openspec schema fork spec-driven-org` 派生的自定义 Org schema，并拒绝混用 `.md` 与 `.org` 产物的非法自定义 schema。
- 将 `openspec archive` 接入切片 2c 的 `readOrgTasksReadiness` 证据门禁与切片 3a 的格式感知 `specs-apply` 路径：Org 变更存在未完成、缺失/失效/非通过证据或未满足依赖时默认阻断归档（即使传入 `-y` 也不绕过），仅显式传入 `--no-validate` 时经确认告警跳过；写入主规格前执行跨格式拦截并支持先 `sync` 后 `archive`（含已应用 delta、冲突拦截与 `retire_capabilities: true` 退场）。
- 对齐共享 workflow skills 与 OPSX 命令模板（重点更新 `apply-change`、`propose`、`update-change`、`verify-change`、`sync-specs`、`archive-change`，并在 `continue-change`、`ff-change`、`bulk-archive-change` 中做最小分流兼容），重新生成 `skills/` 及一致性校验哈希，使代理按选定 schema 分流到 `openspec task`、`openspec sync` 与基于证据的归档门禁。
- 新增涵盖派生 Org schema、从脚手架与任务证据到先 `sync` 后 `archive` 的跨平台端到端测试，并保留既有 Markdown 回归。
- 本轮不包含宿主/编辑器适配器（Pi、MCP、Emacs，留待阶段 4）或多项目共享 store 夹具验收（留待阶段 5）。

## Capabilities

### Modified Capabilities

- `cli-archive`：接入 Org 变更的证据就绪归档门禁、`--no-validate` 告警边界与原生 `spec.org` 保真合入。
- `cli-artifact-workflow`：按 schema 声明的 `.org` 产物泛化 Org 工作流识别以支持派生自定义 schema，并使共享 workflow skills 与 OPSX 模板按选定 schema 分流。

## Impact

本变更复用 `src/core/org-task-evidence.ts`、`src/utils/task-progress.ts` 的 `readOrgTasksReadiness` 以及 `src/core/specs-apply.ts`/`src/core/specs-apply-org.ts` 写回引擎。实现层将统一收口 `src/utils/change-utils.ts` 的格式判定，更新 `src/core/archive.ts`、`src/utils/spec-discovery.ts`、`src/commands/workflow/instructions.ts`、`src/commands/task.ts` 及 `src/core/templates/workflows/*.ts` 与 `skills/`，完成单项目 Org 生命周期端到端闭环。
