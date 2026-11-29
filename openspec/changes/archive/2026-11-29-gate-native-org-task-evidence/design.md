# Design

## Context

切片 2a 与 2b 已经建立了 `tasks.org` 的只读解析器（`src/core/parsers/org-tasks.ts`）、跨平台排他文件锁与保留权限原子写（`src/core/file-state.ts`），以及基于原始文件 SHA-256 快照与 `previewHash` 的编辑引擎（`src/core/org-task-editor.ts`）。然而，当前 `tasks.org` 中的 `验收结果` 仅作为原样文本读取，既没有统一的 `CRITERIA_SHA256` 规范化与失效判定，也没有 CLI 命令来追加结构化证据、校验门禁后流转 `TODO`/`DONE` 或评估归档就绪性。

与此同时，`schemas/spec-driven-org/schema.yaml` 目前的 `design`、`tasks` 和 `apply` 指引仍停留在简短占位说明，未能指导用户和 agent 按语义级原子粒度拆解任务、在 `design.org` 中写清文件落点与并行边界，也未说明 `openspec task` 的证据记录、完成门禁和推翻重开回退闭环。

## Goals / Non-Goals

- **Goals**
  - 实现跨平台一致的 `CRITERIA_SHA256` 规范化计算、结构化 `验收结果`/`Evidence` 记录解析以及变更失效判定。
  - 提供只读的任务就绪评估模型，显式区分原始 `DONE` 数量与通过当前证据校验的完成数量，供 `openspec task ready` 与后续切片 3b 归档门禁直接消费。
  - 扩展 `src/core/org-task-editor.ts`，新增 `evidence`、`done` 与 `reopen` 非结构写操作，复用既有的锁、快照校验与保留权限原子写契约。
  - 在 `openspec task` 下接入 `evidence <task-id>`、`done <task-id>`、`reopen <task-id>` 与 `ready` 子命令，同步补全注册表、`STORE_SELECTION_GUIDANCE`、`skills/` 及验证哈希，并补齐 `schemas/spec-driven-org/schema.yaml` 指引。
- **Non-Goals**
  - 不修改 `src/core/archive.ts` 归档流程，也不在当前阶段泛化派生自定义 Org schema（留待切片 3b）。
  - 不改写共享 workflow skills 或 OPSX 命令模板正文，仅按项目既有规则重新生成因 `STORE_SELECTION_GUIDANCE` 变更带来的技能文本与校验哈希。
  - 不自动迁移既有手写 `tasks.org` 中的自由格式历史证据子标题；它们继续保留原文，但不充当当前标准的有效 `[PASS]` 放行记录。

## Decisions

### 1. `CRITERIA_SHA256` 规范化、证据解析与就绪评估

新增核心模块 `src/core/org-task-evidence.ts`，承担纯函数解析与评估逻辑，供编辑器、CLI 命令与未来切片 3b 共用：

- **规范化与摘要计算**：`normalizeOrgTaskCriteria(criteria)` 先将 `\r\n` 与孤立 `\r` 统一转换为 `\n`，随后去除每行末尾的水平空白（`[ \t]+$`），最后执行整体 `.trim()`。对于非空规范化文本，`computeCriteriaSha256(criteria)` 使用 UTF-8 计算 64 位小写十六进制 SHA-256；若规范化后为空字符串则返回 `null`。该规则在 Windows 与 Unix 上输出完全一致，且与仓库既有单行验收标准记录（例如 `2026-11-29-edit-native-org-tasks/tasks.org` 中记录的哈希）100% 兼容。
- **结构化证据解析**：从任务 `验收结果`/`Evidence` 子节（依据 `OrgTaskStructure.sections` 定位行范围，并复用 `OrgDocument` 解析其直属子标题，即 `level === evidenceSection.level + 1`）提取记录。每条直属子标题若带有 `:PROPERTIES:` 抽屉且包含有效 `:RESULT:`（取小写 `pass`、`fail`、`partial`、`blocked`、`reopened`）与 64 位十六进制 `:CRITERIA_SHA256:`，即识别为结构化证据记录，同时记录 `:RECORDED_AT:`、标题文本与正文内容。未携带合法属性抽屉的自由格式旧子标题不会导致解析失败，只被当作非结构化历史记录保留。
- **最新记录优先与失效判定**：对单条任务评估证据状态时，先计算当前 `criteriaSha256`。若当前无验收标准，状态记为 `missing_criteria`；若不存在匹配 `criteriaSha256` 的结构化记录，但历史中存在其他 `criteriaSha256` 的结构化记录，判定为 `stale_evidence`（无任何结构化记录则判定为 `missing_evidence`）；若存在同哈希记录，则取文档顺序中最后一条，仅当其 `result === 'pass'` 时判定为 `verified_pass`，否则判定为 `latest_not_pass`。
- **任务就绪评估（`evaluateOrgTasksReadiness` 与 `readOrgTasksReadiness`）**：扫描全部 `OrgTask` 及其 `DEPENDS_ON` 依赖，汇总 `total`、`doneCount`、`verifiedDoneCount`、`ready`、逐任务明细与结构化 `issues`（`empty_tasks`、`incomplete_task`、`missing_criteria`、`missing_evidence`、`stale_evidence`、`latest_evidence_not_pass`、`unsatisfied_dependency`）。注意：当且仅当任务列表非空且每条任务均为 `DONE`、满足 `verified_pass` 且所有前置依赖存在并自身就绪时，`ready` 才为 `true`。将 `readOrgTasksReadiness` 与 `src/utils/task-progress.ts` 对接，使切片 3b 的 `archive` 可以直接消费该就绪结果而不重复解析 `tasks.org`。

### 2. 非结构写操作：`evidence`、`done` 与 `reopen`

扩展 `src/core/org-task-editor.ts`（并保持现有 `create`/`edit`/`remove`/`reorder`/`move`/`split` 行为不变）：

- **免交互二次确认的写边界**：在 `OrgTaskMutation` 中新增 `evidence`、`done`、`reopen` 三种操作，`isStructuralOrgMutation` 对这三类操作返回 `false`。它们既不改变任务树分组与顺序，也不删除任何历史数据，因此在 `applyOrgTaskMutation` 中直接持有 `.tasks.org.lock`、重读并校验原始文件快照哈希后通过 `writeFileAtomically(..., { mode: 'preserve' })` 落盘，保留原有 BOM、主导换行符、尾随换行、文件头与行内标记。
- **追加证据（`evidence`）**：校验目标任务存在、验收标准非空、`result` 为 `pass`/`fail`/`partial`/`blocked`、`body` 经 `.trim()` 非空；若传入 `--recorded-at`，校验其为合法 ISO-8601 时间戳（或使用当前 `new Date().toISOString()`）；若省略 `--summary`，取规范化正文首行并截断至 80 个 Unicode 码点作为单行摘要。写入时：
  - 若任务已有 `验收结果` 或 `Evidence` 子节，保持其既有子节标题不变，在该子节末尾（保留原结尾空行节奏）追加记录。
  - 若任务尚无证据子节，在任务子树末尾新增 `** 验收结果`（星号层级为 `task.level + 1`）并插入记录。
  - 记录标题层级固定为 `task.level + 2`，格式为 `<stars> [<RESULT_UPPER>] <recordedAt> <summary>`，紧随 `:PROPERTIES:` 抽屉（`:RESULT:`、`:CRITERIA_SHA256:`、`:RECORDED_AT:`）与多行证据正文。操作绝不改动任务标题的 `TODO`/`DONE` 状态。
- **标为完成（`done`）**：按顺序校验任务存在、当前验收标准非空、当前任务已满足 `verified_pass`、以及 `DEPENDS_ON` 中所有前置任务均存在且自身为 `DONE` 并通过 `verified_pass` 校验。
  - 若任务当前为 `TODO` 且门禁全部通过，仅将任务标题行的 `TODO` 替换为 `DONE`，其余字节全部保持原样。
  - 若任务当前已是 `DONE` 且门禁全部有效，视作幂等完成，返回 `changed: false` 且不触发磁盘写入或重写文件。
  - 若任务当前已是 `DONE` 但验收标准修改或依赖失效导致门禁失败，明确报错拒绝，不静默放行。
- **推翻回退（`reopen`）**：校验目标任务存在且当前状态为 `DONE`（若已为 `TODO` 则报错拒绝）。写回时同时执行两处局部修改：将任务标题行 `DONE` 改回 `TODO`，并在 `验收结果`/`Evidence` 子节末尾追加一条 `reopened` 记录（`:RESULT: reopened`、当前 `:CRITERIA_SHA256:`、`:RECORDED_AT:`，正文采用传入原因或默认 `Reopened for rework`）。由于追加了同哈希的 `reopened` 记录，旧的 `[PASS]` 虽完整保留在历史中，却不会放行下一次 `done`，从而强制重新验证。结果中同时返回依赖该任务的下游任务 ID 列表以提醒复核，绝不静默改动下游任务。

### 3. CLI 子命令接口、补全同步与 `schema.yaml` 指引

- **CLI 子命令形态**：四种壳层补全生成器（`bash`、`zsh`、`fish`、`powershell`）当前均面向两级子命令（`<command> <subcommand>`）设计，因此直接在 `openspec task` 下注册 4 个平级子命令（保持两级结构）：
  - `openspec task evidence <task-id> --change <id> --result <pass|fail|partial|blocked> --body <text> [--summary <text>] [--recorded-at <iso>] [--json] [--store <id>]`
  - `openspec task done <task-id> --change <id> [--json] [--store <id>]`
  - `openspec task reopen <task-id> --change <id> [--reason <text>] [--json] [--store <id>]`
  - `openspec task ready --change <id> [--json] [--store <id>]`
  其中 `task ready` 在输出完整文本或 JSON 报告后，若 `ready === false` 则设置 `process.exitCode = 1`；若 `ready === true` 则保持退出码 `0`。所有命令在发现非 `spec-driven-org` change 时均直接报错拒绝。
- **完善 `schemas/spec-driven-org/schema.yaml` 指引**：
  - `design` 指引明确要求说明新增或变更文件的具体路径、职责、可并行任务组的依赖关系与独占文件边界（无并行空间时亦需说明原因）。
  - `tasks` 指引明确要求按语义级可验收成果拆解任务（每个条目对应可验证结果与明确测试/命令依据，禁用 Markdown 复选框），并声明并发边界或串行顺序。
  - `apply` 指引完整描述 Org 执行闭环：使用 `openspec task list/show/next/ready` 推进任务；通过 `openspec task evidence` 记录结果，仅在当前标准有效 `pass` 与前置就绪满足时才可通过 `openspec task done` 标为 `DONE`；需要拆改任务结构时使用 `create/edit/remove/reorder/move/split` 的预览与真实确认流程；当用户推翻已完成项时执行 `openspec task reopen` 回退并重新验证。
- **补全与技能同步**：同步更新 `src/core/completions/command-registry.ts`、`src/core/templates/workflows/store-selection.ts`、`test/core/completions/command-registry.test.ts`，并运行 `node scripts/generate-skillssh.mjs` 与 `node scripts/regen-parity-hashes.mjs` 刷新 `skills/` 与 `test/core/templates/skill-templates-parity.test.ts`。

## Verification and File Ownership

本 change 内部 4 项任务存在严格的逐层代码依赖（证据规范化 -> 写引擎 -> CLI 与指引 -> 跨平台 e2e），因此全部按顺序串行推进，不拆出并行子任务：

1. **任务 `1.1`（证据规范化、解析与就绪评估）**：归属 `src/core/org-task-evidence.ts`、按需扩展 `src/core/parsers/org-tasks.ts` 与 `src/utils/task-progress.ts`，配套测试 `test/core/org-task-evidence.test.ts`。验证 LF/CRLF 与行尾空白规范化哈希一致、五类结构化结果解析、自由格式旧子标题兼容、标准变更失效判定、同哈希新非通过覆盖旧通过，以及就绪评估报告全部阻塞原因与计数区分。
2. **任务 `1.2`（写引擎扩展）**：归属 `src/core/org-task-editor.ts` 与 `test/core/org-task-editor.test.ts`。验证 `evidence` 追加至新建或已有证据子节、空验收标准拦截、`done` 的证据与依赖门禁校验及幂等完成、`reopen` 回退与 `[REOPENED]` 防复用及下游提醒，以及 BOM/CRLF/文件头/行内标记保真。
3. **任务 `1.3`（CLI 接入、`schema.yaml` 指引与补全技能同步）**：归属 `src/cli/commands/task.ts`、`src/commands/task.ts`、`schemas/spec-driven-org/schema.yaml`、`src/core/completions/command-registry.ts`、`src/core/templates/workflows/store-selection.ts`、`skills/`、`test/commands/org-task-evidence.test.ts`、`test/commands/artifact-workflow.test.ts`、`test/core/completions/command-registry.test.ts`、`test/core/templates/skill-templates-parity.test.ts`。验证四个子命令的真实 CLI 文本/JSON 输出、`--store`、非 Org 报错、`ready` 退出码、`schema.yaml` 指引内容及四种壳层补全脚本生成。
4. **任务 `1.4`（Windows 与 Unix 跨平台端到端验收）**：归属 `test/cli-e2e/org-task-evidence.test.ts` 与 `.github/workflows/ci.yml` 远端矩阵。验证从子目录与 `--store` 针对含 CRLF+BOM 的 `tasks.org` 跑通 `evidence` -> `done` -> 修改标准失效 -> 重新 `evidence` -> `reopen` 回退重验 -> `ready` 全流程，确认 Markdown 回归与无 `tasks.md` 投影。

## Risks / Trade-offs

- **技能校验哈希联动**：往 `STORE_SELECTION_GUIDANCE` 新增四个 `task` 子命令会同步更新生成的 `skills/` 文本；必须重新运行 `scripts/generate-skillssh.mjs` 和 `scripts/regen-parity-hashes.mjs`，确保 `test/core/templates/skill-templates-parity.test.ts` 通过。
- **读取兼容性边界**：`openspec task show --sections evidence` 仍按 `org-task-reading` 既有契约原样返回 `验收结果` 文本，不注入派生计算字段，避免破坏既有读取行为；结构化状态与阻塞原因统一通过 `openspec task ready` 与内部就绪模型暴露。
- **幂等 `done` 与锁开销**：`task done` 在文件未变动场景仍需先读取并校验快照再决定是否跳过写入，确保并发情况下不会误判已完成状态。

## Migration Plan

不自动迁移现有 `tasks.org` 中的历史证据文本。手写或历史遗留的自由格式子标题在读取、编辑与追加新证据时均原样保留；当任务需要通过 CLI 门禁标为 `DONE` 或通过 `openspec task ready` 时，只需针对当前验收标准追加一条 `pass` 结构化证据记录即可。
