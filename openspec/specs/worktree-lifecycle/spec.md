# worktree-lifecycle Specification

## Purpose

定义本地 Git worktree 的目标解析、创建、环境预置、受控 Python 执行、安全清理、批量移除以及跨平台路径与能力检查的核心行为契约。

## Requirements

### Requirement: 仓库标识与 worktree 目标解析

系统 SHALL 从当前工作目录识别 Git 主仓库根目录、工作区 checkout 身份（`WorktreeIdentity` / `WorktreeCheckout`），并支持按分支名、路径或目录命名约定解析目标 worktree（`WorktreeTarget`）。

#### Scenario: 按分支名或路径定位已有 worktree

- **WHEN** 调用方传入仓库内某个分支名或已存在的 worktree 路径
- **THEN** 系统解析并返回对应的规范化路径、当前分支及主仓库根信息
- **AND** 当目标不存在或不在同一仓库拓扑内时返回明确错误而不是返回空对象

#### Scenario: 跨平台路径拼接与比较（POSIX 与 Windows）

- **WHEN** 系统在 Windows 或 POSIX 系统上拼接主仓库、sibling worktree 或内部状态文件路径
- **THEN** 系统一律使用 `path.join()` 和 `path.resolve()` 处理路径，并对路径大小写与分隔符执行跨平台规范化比对
- **AND** 不会硬编码 `/` 分隔符导致 Windows 下误判目标不属于当前仓库

### Requirement: 本地 worktree 创建与配置持久化

系统 SHALL 支持基于目标分支或新建分支创建隔离的 Git worktree，读写 worktree 级与项目级配置（`config.ts`），并提供仓库快照查询（`snapshot.ts`）。

#### Scenario: 创建带独立分支的新 worktree

- **WHEN** 调用方请求为新特性创建 worktree 并指定分支名与目标路径
- **THEN** 系统调用 `git worktree add` 创建隔离工作目录并初始化元数据状态
- **AND** 返回包含路径、分支和创建状态的结果，同时允许后续查询列表与状态快照

#### Scenario: 目标分支已占用或路径冲突时显式报错

- **WHEN** 指定的分支已在其他 worktree 检出或目标目录非空
- **THEN** 系统中止创建并透传底层 Git 错误原因
- **AND** 不会静默覆盖现有目录或吞掉异常

### Requirement: 本地依赖预置与 Python 受控执行

系统 SHALL 支持按配置执行环境预置（`provision.ts`），记录进程注册表（`process-registry.ts`），并在执行 Python 脚本前校验虚拟环境与路径信任策略（`python-trust.ts`、`python-run.ts`）。

#### Scenario: 校验通过后执行受控 Python 任务

- **WHEN** 调用方通过 `python` 动作触发当前 worktree 下的 Python 脚本或命令
- **THEN** 系统检查解释器与信任配置后创建受控子进程，并在进程注册表中登记生命周期状态
- **AND** 未通过信任校验时拒绝执行并提示所需的信任配置动作

### Requirement: 单个清理、当前 worktree 卸载与批量删除

系统 SHALL 支持安全删除指定 worktree（`remove.ts`）、清理当前所在 worktree（`current-removal.ts`、`checkout-removal.ts`）以及批量清理多个已合入或指定 worktree（`batch-removal.ts`），并在删除分支前执行安全检查与确认边界校验。

#### Scenario: 批量清理前校验状态并拒绝无确认强制删除

- **WHEN** 调用方提交多个 worktree 进行批量清理且其中包含未提交改动或未合并分支
- **THEN** 系统在预检阶段报告受阻项与原因，未获得显式确认时拒绝强制删除（`force`）
- **AND** 仅对通过安全检查或明确获批的条目执行 worktree 移除与分支清理

#### Scenario: 卸载当前工作目录所在的 worktree

- **WHEN** 命令在目标 worktree 目录内部执行当前 worktree 移除动作
- **THEN** 系统基于主仓库上下文执行移除并返回切换回主仓库或目标路径的指引
- **AND** 不因当前进程工作目录位于被删目录内而静默损坏仓库状态

### Requirement: 平台能力探测与显式错误透传

系统 SHALL 在平台原语层（`platform/paths.ts`、`platform/launch.ts`、`platform-capability.ts`）统一探测系统工具可用性（如 Git、SSH、Python、Orca），并在受限平台或缺失依赖时给出明确可诊断错误。

#### Scenario: 运行时缺少可选平台工具

- **WHEN** 当前平台缺少执行某项动作所需的外部二进制（如非 macOS 环境缺少 `orca`）
- **THEN** 平台能力层返回结构化的不支持原因与前置条件说明
- **AND** 不影响本地纯 Git worktree 基础功能的正常运行
