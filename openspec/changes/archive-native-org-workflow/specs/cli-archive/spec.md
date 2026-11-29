# Spec Delta

## Purpose

让 Org 变更在归档前通过基于 `CRITERIA_SHA256` 的任务证据门禁校验，并以原生 `spec.org` 保真合入与退场语义完成单项目归档闭环，同时保持既有 Markdown 归档行为不变。

## ADDED Requirements

### Requirement: 原生 Org 变更归档证据门禁与规格合入

当归档使用 Org 工作流（含内建 `spec-driven-org` 与派生自定义 Org schema）的变更时，`openspec archive` SHALL 使用基于验收证据的就绪检查作为默认归档门禁，并通过格式感知路径验证与合入原生 `spec.org` 主规格；同时保持既有 Markdown 归档行为不变。

#### Scenario: 全部任务证据就绪时归档并同步 Org 主规格

- **GIVEN** Org 变更的 `tasks.org` 非空且全部任务为 `DONE`、验收标准非空、当前 `CRITERIA_SHA256` 最新结构化证据为 `pass` 且依赖满足，且变更 delta 与主规格格式一致
- **WHEN** 用户运行 `openspec archive <change-name>`（可选在归档前已先执行过 `openspec sync`）
- **THEN** CLI 校验 `proposal.org` 与 `specs/**/spec.org`，保真更新或退场主 `spec.org`，并将变更目录移入归档目录
- **AND** 若归档前已通过 `openspec sync` 应用过相同 delta，归档仍可幂等完成而不产生重复条目

#### Scenario: 任务未就绪或证据失效时默认阻断归档

- **GIVEN** Org 变更缺少 `tasks.org`、任务清单为空、存在 `TODO` 任务、缺少验收标准、缺少或失效的证据、最新证据非 `pass`，或存在未就绪前置依赖
- **WHEN** 用户运行 `openspec archive <change-name>`（即使传入 `--yes` / `-y`）
- **THEN** CLI 阻断归档并报告 `verifiedDoneCount`/`doneCount` 与结构化阻塞项，不修改任何主规格也不移动变更目录

#### Scenario: 显式传入 --no-validate 时允许告警绕过证据门禁

- **GIVEN** Org 变更存在未就绪的任务或失效证据
- **WHEN** 用户显式传入 `--no-validate`（并在交互确认中同意或在非交互模式下配合 `--yes`）执行 `openspec archive <change-name>`
- **THEN** CLI 打印包含当前未就绪状态摘要的明确告警日志后继续执行归档流程
- **AND** 若在非交互模式仅传入 `--no-validate` 而未提供 `--yes`，CLI 仍拒绝执行

#### Scenario: 跨格式不匹配或同步冲突时拒绝归档且不改写磁盘

- **GIVEN** Org 变更的目标主规格目录配置为 Markdown、目标能力目录已存在对立格式的主规格文件，或 `MODIFIED` 块遗漏原有场景、主 `spec.org` 结构损坏、清空全部条款但未声明 `retire_capabilities: true`
- **WHEN** 用户运行 `openspec archive <change-name>`
- **THEN** CLI 在写入任何主规格或移动变更目录前报错中止，磁盘文件保持原样

#### Scenario: Windows 嵌套路径与共享 store 下的端到端 Org 归档

- **GIVEN** Windows 仓库从子目录运行，或通过 `--store <id>` 指向含 CRLF 与 UTF-8 BOM 的 Org 规划目录，且变更包含嵌套 `specs/a/b/spec.org`
- **WHEN** 用户归档该 Org 变更
- **THEN** CLI 正确解析所属规划根与嵌套相对路径、保留原 CRLF 与 BOM，不在变更目录或归档目录生成 `tasks.md` 投影，且同仓既有 Markdown 变更归档行为保持不变
