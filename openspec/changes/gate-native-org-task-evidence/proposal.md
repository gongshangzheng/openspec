# Proposal

## Why

切片 2b 已提供原生 `tasks.org` 的文件锁、快照校验与结构编辑能力，但任务验收证据记录、`CRITERIA_SHA256` 变更失效判定、受控 `TODO`/`DONE` 流转以及归档就绪检查尚未由 CLI 强制收口。与此同时，`schemas/spec-driven-org/schema.yaml` 中各制品与 `apply` 的指引仍过于简略，缺少语义级任务拆分、文件落点与并行边界、`openspec task` 流转和推翻 `DONE` 回退闭环的说明。

## What Changes

- 实现 `CRITERIA_SHA256` 规范化、结构化 `验收结果`/`Evidence` 解析与标准变更失效判定，并建立供阶段 3（切片 3b `archive`）消费的任务就绪评估模型。
- 扩展原生任务写引擎，支持以只追加方式记录验收证据（`pass`、`fail`、`partial`、`blocked`）和受控 `TODO`/`DONE` 状态流转：标 `DONE` 前必须校验当前有效通过证据与依赖完成；`reopen` 将 `DONE` 回退为 `TODO` 并追加 `reopened` 记录以阻止旧通过证据被直接复用，同时完整保留历史证据。
- 在 `openspec task` 下新增 `evidence <task-id>`、`done <task-id>`、`reopen <task-id>` 与只读 `ready` 子命令（均支持 `--change`、`--json`、`--store`），并同步更新命令补全注册表、`STORE_SELECTION_GUIDANCE`、`skills/` 及一致性校验哈希。
- 补齐 `schemas/spec-driven-org/schema.yaml` 中各制品（重点为 `design`、`tasks`）与 `apply` 的 Org 撰写和执行指引。
- 本轮不修改 `src/core/archive.ts` 归档门禁、不泛化自定义派生 Org schema，也不改写共享 workflow skills 或 OPSX 模板正文（留待切片 3b；本轮仅按既有约定同步 `STORE_SELECTION_GUIDANCE` 及其生成的 `skills/` 哈希）。

## Capabilities

### New Capabilities

- `org-task-evidence`：提供原生 Org 任务的追加式验收证据记录、`CRITERIA_SHA256` 规范化与失效判定、受控 `TODO`/`DONE` 状态流转，以及基于证据的任务就绪检查。

### Modified Capabilities

- `cli-artifact-workflow`：补齐 `spec-driven-org` schema 中各制品与 `apply` 的 Org 撰写和执行指引。

## Impact

本变更复用切片 2b 的跨平台文件锁、快照校验、保留权限原子写与 `org-tasks` 结构切片模型。实现层新增证据规范化与就绪评估模块，扩展 `src/core/org-task-editor.ts`、`src/commands/task.ts`、`src/cli/commands/task.ts`、`schemas/spec-driven-org/schema.yaml` 及补全/技能同步链路，并为后续切片 3b 的 `archive` 证据门禁提供可直接消费的只读就绪契约。
