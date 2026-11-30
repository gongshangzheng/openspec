# worktree-orca-and-agents Specification

## Purpose

定义 Orca worktree 发现与交接、Herdr 与 Orca 联合 Agent 观测计数、提案前 `openspec_workspace` 工作区门禁，以及 `openspec archive` 归档后的收尾提醒行为。

## Requirements

### Requirement: Orca worktree 发现与交接

系统 SHALL 在 `src/core/worktree/orca/` 中实现与 Orca CLI 的集成（`orca-worktree.ts`、`orca-worktree-handoff.ts`），识别仓库关联的 Orca worktree 状态并生成标准化的 handoff 上下文。

#### Scenario: 发现 Orca 托管的 worktree 状态

- **WHEN** 当前环境可用 `orca` CLI 且系统检查 worktree 列表或运行时动作（`inspect`）
- **THEN** 系统查询 Orca 托管的 worktree 与上下文状态并合并展示给调用方
- **AND** 在 `orca` 不可用的平台或环境中明确标明 Orca 观测不可用而不崩溃

#### Scenario: 为指定 worktree 生成交接摘要

- **WHEN** 调用方触发 Orca worktree handoff 流程
- **THEN** 系统采集目标 worktree 的仓库路径、分支、变更摘要与配对上下文并传递给交接入口

### Requirement: Herdr 与 Orca 联合 Agent 观测计数

系统 SHALL 实现联合 Agent 观测器（`orca-agent-observer.ts`、`agents.ts`），分别统计当前仓库下 Herdr 与 Orca 两类运行中的 Agent 数量及分布，供 `worktree agents` 动作和状态展示使用。

#### Scenario: 汇总 Herdr 与 Orca 的独立运行计数

- **WHEN** 调用方请求查看当前 worktree 关联的运行中 Agent 状态
- **THEN** 系统分别读取 Herdr 与 Orca 侧的活动会话信息并输出各自独立的计数与状态摘要
- **AND** 当某一侧 CLI 缺失或无活动会话时保留另一侧真实计数并在缺失侧标明原因

### Requirement: 提案前工作区门禁（openspec_workspace）

系统 SHALL 在 `src/core/worktree/workspace/` 中提供 `ProposalController` 与 `openspec_workspace` 门禁检查，核验当前分支、工作树隔离状态以及目标变更目录中的提案文件是否存在。

#### Scenario: 同时识别 proposal.org 与 proposal.md 提案文件

- **WHEN** `ProposalController` 检查某项 OpenSpec 变更是否已有提案文件
- **THEN** 系统使用 `path.join()` 探测变更目录下的 `proposal.org` 与 `proposal.md`，任一存在即视为已有提案
- **AND** 在 `spec-driven-org` 项目下优先遵循 `proposal.org` 路径规则而不要求必须存在 `proposal.md`

#### Scenario: 处于主分支且未启用隔离 worktree 时阻断直接提案

- **WHEN** 调用方在受保护主分支（如 `main` / `master`）上调用 `openspec_workspace` 准备新建变更
- **THEN** 门禁返回明确的工作区隔离检查结果，提示先创建或切换到独立 worktree，或按既定策略显式放行

### Requirement: 归档后的 worktree 收尾提醒

系统 SHALL 在 OpenSpec 变更归档（`openspec archive`）完成后检测当前仓库是否关联活跃的本地或远端 worktree，并向宿主提供收尾验证提醒信息。

#### Scenario: 归档在独立 worktree 中完成时提醒执行 closeout 检查

- **WHEN** 用户或 Agent 完成 `openspec archive` 操作且当前处于非主工作树的特性 worktree 中
- **THEN** 系统生成包含工作区收尾建议（如执行 `pairing-check` / `closeout` / worktree 清理）的验证提醒文本
- **AND** 在主分支普通工作目录中不产生多余的错误提示
