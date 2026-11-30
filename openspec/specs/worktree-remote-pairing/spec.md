# worktree-remote-pairing Specification

## Purpose

定义远端 SSH 服务器登记、配对预检、单向目录同步、远端环境保留与资源探测、GPU 与任务进度观测（基于远端辅助脚本），以及带证据核验的安全 closeout 清理契约。

## Requirements

### Requirement: 远端服务器登记与配对检查

系统 SHALL 支持登记远端 SSH 目标（`server-enroll`），维护主机的固定连接指纹与信任策略（`ssh-pin.ts`、`server-trust.ts`），并提供 `pairing-check` 校验本地 worktree 与远端工作目录的映射关系及工具可用性。

#### Scenario: 登记并固定远端 SSH 主机配置

- **WHEN** 调用方执行服务器登记并提供主机别名、工作区根路径与认证策略
- **THEN** 系统持久化服务器配置并验证 SSH 连通性与基础运行时依赖
- **AND** 后续远端操作复用已固定连接参数而不是静默降级为不安全主机检查

#### Scenario: 配对检查诊断缺失或漂移状态

- **WHEN** 调用方在本地 worktree 上触发 `pairing-check`
- **THEN** 系统核对本地仓库、远端绑定目录、辅助脚本协议版本以及目录漂移状态（`drift.ts`）
- **AND** 输出结构化检查报告，明确标出未登记、路径不匹配或远端缺失项

### Requirement: 远端单向同步与环境保留

系统 SHALL 支持从本地 worktree 向远端配对目录同步源码（`sync.ts`），并支持保留或迁移远端运行时环境目录（`preserve.ts`），同时在同步前执行路径与预算约束校验（`budget.ts`）。

#### Scenario: 执行受控单向源码同步

- **WHEN** 配对检查通过且调用方触发 `remote-sync`
- **THEN** 系统按照忽略规则与路径边界将本地 worktree 内容同步至远端目录并记录同步证据（`evidence.ts`）
- **AND** 在跨平台客户端运行时通过 `path.join()` 与 `path.resolve()` 构造本地源路径参数，避免拼接错误

#### Scenario: 保留远端运行时缓存与虚拟环境

- **WHEN** 调用方执行 `remote-preserve` 或在重同步前保护远端运行时资产
- **THEN** 系统通过远端 helper（`preserve-runtime.py`）安全保留指定环境目录并报告结果
- **AND** 若远端目录未命中预期状态，透传明确异常而不吞错继续覆盖

### Requirement: 远端资源、GPU 与进度观测辅助脚本分发

系统 SHALL 在核心模块中打包并分发 8 个远端辅助脚本（`bounded-runner.py`、`capacity-probe.py`、`closeout-probe.py`、`gpu.py`、`observe-progress.py`、`preserve-runtime.py`、`remote-resources.py`、`generic-adapter.mjs`），支持 `remote-resources`、`remote-python` 与 `remote-observe` 动作。

#### Scenario: 探测远端算力容量与 GPU 状态

- **WHEN** 调用方执行 `remote-resources` 请求远端主机资源信息
- **THEN** 系统通过 SSH 协议驱动 `capacity-probe.py`、`remote-resources.py` 与 `gpu.py` 采集 CPU、内存、磁盘与 GPU 占用信息
- **AND** 返回可供决策的结构化资源快照

#### Scenario: 发起有界远端 Python 任务并观测进度

- **WHEN** 调用方执行 `remote-python` 或 `remote-observe`
- **THEN** 系统结合 `bounded-runner.py` 与 `observe-progress.py` 执行受控进程、记录远端 PID/日志状态并持续读取进度摘要
- **AND** 在脚本文件定位时兼容编译产物目录（`dist/core/worktree/remote/helpers/`）及 Windows/POSIX 路径格式

### Requirement: 带授权与证据校验的安全 Closeout

系统 SHALL 提供独立的 closeout 子系统（`authorization.ts`、`evidence.ts`、`observation.ts`、`remote-cleanup.ts`、`removal-modes.ts`、`removal.ts`、`report.ts`），在删除远端配对目录或本地 worktree 前完成运行进程观测、授权确认与清理报告生成。

#### Scenario: 远端仍有活跃进程时阻断自动清理

- **WHEN** `closeout` 运行 `closeout-probe.py` 并检测到远端或本地仍有受管进程在运行
- **THEN** 系统阻断破坏性删除动作并上报活跃进程观测详情
- **AND** 要求用户先终止进程或显式授权后方可推进收尾清理

#### Scenario: 完成安全 closeout 并输出清理报告

- **WHEN** 远端与本地均无阻塞进程且清理模式通过授权校验
- **THEN** 系统按选定清理模式执行 `remote-cleanup` 与本地 worktree 释放，并生成包含证据摘要的 closeout 报告
