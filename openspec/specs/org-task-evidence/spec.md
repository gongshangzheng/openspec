# org-task-evidence Specification

## Purpose

让 Org 工作流能够以只追加方式记录可追溯的验收证据，通过跨平台 `CRITERIA_SHA256` 校验控制任务完成流转与重开回退，并向外提供准确的基于证据的任务就绪判定。

## Requirements

### Requirement: 追加式原生 Org 验收证据

CLI SHALL 提供 `openspec task evidence <task-id>`（支持 `--change`、`--result`、`--body`、`--summary`、`--recorded-at`、`--json`、`--store`），以只追加方式在 `验收结果`（或既有 `Evidence`）子节末尾写入结构化证据记录，不修改任务 `TODO`/`DONE` 状态及任何历史正文。

#### Scenario: 向待办任务追加结构化验收证据

- **GIVEN** Org 任务包含非空的 `验收标准`（或 `Acceptance Criteria`），且尚未存在 `验收结果` 子节或已有历史 `验收结果`/`Evidence` 子节
- **WHEN** 用户传入合法的 `--result`（`pass`、`fail`、`partial` 或 `blocked`）与 `--body`（可选 `--summary` 与 `--recorded-at`）执行 `openspec task evidence <task-id>`
- **THEN** CLI 在持锁复核原始文件快照后直接原子写入 `tasks.org`，无需交互二次确认
- **AND** 若原无证据子节则先在任务末尾新建 `** 验收结果`（层级为 `task.level + 1`），再在子节末尾追加 `task.level + 2` 级记录标题，自动写入 `:RESULT:`、规范化 `:CRITERIA_SHA256:`、`:RECORDED_AT:` 属性抽屉与证据正文
- **AND** 任务本身的 `TODO`/`DONE` 状态保持不变

#### Scenario: 空验收标准或非法结果值拒绝写入

- **GIVEN** 目标任务缺少非空 `验收标准`，或传入的 `--result` 不在 `pass`、`fail`、`partial`、`blocked` 之内，或目标变更不使用 `spec-driven-org`
- **WHEN** 用户执行 `openspec task evidence <task-id>`
- **THEN** CLI 明确报错并拒绝写入，磁盘文件字节保持不变

#### Scenario: 追加证据保留文件格式与历史记录

- **GIVEN** `tasks.org` 带有 UTF-8 BOM、CRLF 或 LF 换行、文件头、`TODO`/`DONE` 行内标记、自定义小节以及既有历史 `验收结果` 记录
- **WHEN** CLI 追加新的验收证据记录
- **THEN** 原有 BOM、主导换行符、文件头、其他任务原文、自定义小节与所有历史 `验收结果` 记录原文均完整保留

### Requirement: 验收标准规范化与证据失效判定

CLI SHALL 对任务的 `验收标准` 执行跨平台规范化后再计算 `CRITERIA_SHA256`，仅认可与当前哈希匹配的最新结构化通过记录，并在标准变更时将旧通过记录判定为失效同时保留历史原文。

#### Scenario: 跨换行符与行尾空白的一致哈希

- **GIVEN** 两份等价的验收标准正文分别采用 LF 与 CRLF 换行，或其中一份在行尾多出空白字符
- **WHEN** CLI 对两份内容计算 `CRITERIA_SHA256`
- **THEN** 两者规范化后得到完全相同的 SHA-256 摘要，并保留与既有单行标准摘要一致的哈希结果

#### Scenario: 修改验收标准使旧通过证据失效

- **GIVEN** 任务原有一条匹配旧标准哈希的 `[PASS]` 证据记录
- **WHEN** 用户修改该任务的 `验收标准` 正文
- **THEN** 既有 `[PASS]` 记录原文仍完整保留在 `验收结果` 中不被删除或改写
- **AND** 该任务针对当前验收标准的有效通过状态判定为失效，不能继续放行完成流转或就绪检查

#### Scenario: 同标准下较新的非通过记录覆盖旧通过记录

- **GIVEN** 任务针对同一 `CRITERIA_SHA256` 先记录了一条 `pass` 证据，随后又追加了一条 `fail`、`partial`、`blocked` 或 `reopened` 记录
- **WHEN** CLI 评估该任务的当前证据状态
- **THEN** CLI 仅采信同哈希下最后一条结构化记录的结果，判定当前标准尚未通过，直至再次追加新的 `pass` 记录

### Requirement: 受控的 TODO 与 DONE 状态流转

CLI SHALL 提供 `openspec task done <task-id>` 与 `openspec task reopen <task-id>`（均支持 `--change`、`--json`、`--store`），通过证据与依赖门禁控制状态切换，并支持推翻已完成项后的回退闭环。

#### Scenario: 满足证据与依赖门禁时标记完成

- **GIVEN** 目标任务处于 `TODO` 状态、具有非空 `验收标准`、针对当前 `CRITERIA_SHA256` 的最新结构化记录为 `pass`，且其 `DEPENDS_ON` 列表中的所有前置任务均存在并处于通过当前证据校验的 `DONE` 状态
- **WHEN** 用户执行 `openspec task done <task-id>`
- **THEN** CLI 在持锁校验原始快照后将任务标题状态原子切换为 `DONE`，完整保留属性抽屉、正文、验收标准、自定义小节与历史证据

#### Scenario: 缺少有效通过证据或前置未就绪时拒绝标记完成

- **GIVEN** 目标任务缺少 `验收标准`、没有当前标准对应的有效 `pass` 记录（包括无记录、旧标准失效或最新记录非 `pass`），或存在未完成、不存在或证据失效的前置依赖
- **WHEN** 用户执行 `openspec task done <task-id>`
- **THEN** CLI 明确报错指出缺失或失效的原因，拒绝切换为 `DONE`，文件保持原样

#### Scenario: 对已完成任务重复执行完成校验

- **GIVEN** 目标任务当前已处于 `DONE` 状态
- **WHEN** 用户执行 `openspec task done <task-id>`
- **THEN** 若该任务的当前证据与前置依赖门禁仍然全部有效，CLI 幂等返回成功且标记未改写文件
- **AND** 若其验收标准变更或依赖状态导致门禁失效，CLI 明确报错而不静默放行

#### Scenario: 推翻已完成任务回退为待办

- **GIVEN** 目标任务当前处于 `DONE` 状态（可选存在依赖它的下游任务）
- **WHEN** 用户执行 `openspec task reopen <task-id>`（可选传入 `--reason`）
- **THEN** CLI 持锁原子将任务标题状态从 `DONE` 改回 `TODO`，完整保留全部历史证据，并在 `验收结果` 末尾追加一条绑定当前 `CRITERIA_SHA256` 的 `[REOPENED]` 记录，使该任务在重新验证通过前不可直接再次 `done`
- **AND** 若存在依赖该任务的下游任务，输出中列出这些下游任务 ID 提示复核，但不静默修改下游任务的状态或依赖
- **AND** 若目标任务当前已是 `TODO`，`task reopen` 明确报错拒绝

### Requirement: 基于证据的任务就绪检查与跨平台支持

CLI SHALL 提供只读的 `openspec task ready --change <id> [--json] [--store <id>]` 与共享就绪评估逻辑，区分原始 `DONE` 数量与基于当前验收标准验证通过的完成数量，并在 Windows、macOS 与 Linux 上保持一致的路径与结果语义。

#### Scenario: 全部任务完成且证据有效时判定就绪

- **GIVEN** `tasks.org` 非空且所有任务均为 `DONE`、验收标准非空、最新匹配当前 `CRITERIA_SHA256` 的证据均为 `pass`，且所有依赖关系满足就绪要求
- **WHEN** 用户运行 `openspec task ready --change <id>`（可选 `--json`）
- **THEN** CLI 以退出码 `0` 返回就绪结果，不写入磁盘文件
- **AND** JSON 输出包含 `ready: true`、任务总数、`doneCount`、`verifiedDoneCount` 与空的问题列表

#### Scenario: 存在未完成、失效或非通过证据时判定未就绪

- **GIVEN** `tasks.org` 为空清单，或存在仍为 `TODO` 的任务、缺少验收标准、无证据、标准变更导致旧通过证据失效、最新匹配记录非 `pass` 或前置依赖未就绪的 `DONE` 任务
- **WHEN** 用户运行 `openspec task ready --change <id>`（可选 `--json`）
- **THEN** CLI 输出完整诊断报告列出所有阻塞任务 ID 与原因，区分 `doneCount` 与 `verifiedDoneCount`，并以非零退出码退出且不改写磁盘

#### Scenario: Windows 嵌套目录与共享 store 下的跨平台验证

- **GIVEN** Windows 仓库从嵌套子目录运行，或通过 `--store <id>` 指向包含 CRLF 与 BOM 的 Org 规划目录
- **WHEN** 用户依次执行 `task evidence`、`task done`、`task reopen` 与 `task ready`
- **THEN** CLI 正确解析所属规划根路径，保留原 BOM 与 CRLF 换行并仅写入目标 `tasks.org`，不在源目录或规划目录生成 `tasks.md` 投影
