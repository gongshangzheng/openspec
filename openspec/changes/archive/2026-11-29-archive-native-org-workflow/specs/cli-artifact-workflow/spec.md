# Spec Delta

## ADDED Requirements

### Requirement: 按 schema 声明的 Org 产物识别派生工作流

OpenSpec SHALL 根据已解析 schema 声明的产物扩展名（`.org` 与 `.md`）识别 Org 工作流，使通过 `openspec schema fork spec-driven-org` 派生的自定义 Org schema 在全链路命令中获得一致支持，同时拒绝混用 `.md` 与 `.org` 产物的自定义 schema，并使共享 workflow skills 与 OPSX 模板按选定 schema 分流。

#### Scenario: 通过 schema fork 派生的自定义 Org schema 获得完整 Org 工作流支持

- **GIVEN** 用户使用 `openspec schema fork spec-driven-org <custom>` 派生自定义 Org schema，并将其配置为项目或变更 schema
- **WHEN** 用户执行 `new change`、`status`、`instructions`、`list`、`validate`、`task`、`sync` 与 `archive`
- **THEN** 全链路命令均按原生 Org 工作流运行，不再依赖字面量 `spec-driven-org`

#### Scenario: 拒绝混用 Markdown 与 Org 产物的自定义 schema

- **GIVEN** 自定义 schema 同时声明了 `.org` 与 `.md` 规划产物（例如 `proposal.md` 与 `tasks.org`，或 `spec.org` 与 `tasks.md`）
- **WHEN** CLI 解析该 schema 的工作流格式
- **THEN** CLI 明确报错指出该 schema 混用 Markdown 与 Org 产物格式，不静默回退到任一格式

#### Scenario: 共享 workflow skills 与 OPSX 模板按所选 schema 分流

- **GIVEN** CLI 重新生成共享 workflow skills 与 OPSX 命令模板
- **WHEN** 代理阅读生成的 `apply-change`、`propose`、`update-change`、`verify-change`、`sync-specs`、`archive-change`（以及 `continue-change`、`ff-change`、`bulk-archive-change` 中的任务追踪指引）
- **THEN** 指引依据所选 schema 或追踪任务路径分流：Markdown 变更沿用复选框流程，Org 变更使用 `openspec task`、`openspec sync` 与基于证据的 `openspec archive`，不再写死 `tasks.md` 复选框
