# Design

## Context

前序切片已完成原生 Org 制品工作流（`adopt-native-org-workflow`）、任务读取（`read-native-org-tasks`）、任务编辑（`edit-native-org-tasks`）、证据与门禁（`gate-native-org-task-evidence`）以及 `spec.org` 同步（`sync-native-org-specs`）。当前仅剩两处尚未合流：

1. `src/core/archive.ts` 仍沿用 `getTaskProgressForChange`（仅统计 Markdown 复选框）、硬编码 `.md` 发现/校验与无格式参数的 `specs-apply` 调用，导致 Org 变更在归档时既不校验 `CRITERIA_SHA256` 证据就绪性，也无法合入 `spec.org`。
2. `src/utils/change-utils.ts`、`src/utils/task-progress.ts`、`src/commands/workflow/instructions.ts` 与 `src/commands/task.ts` 中仍存在 4 处字面量 `spec-driven-org` 判断，使 `openspec schema fork spec-driven-org <custom>` 派生的自定义 Org schema 无法获得一致支持；同时 `src/core/templates/workflows/*.ts` 生成的共享 skills 与 OPSX 模板仍写死 `tasks.md` 复选框。

## Goals / Non-Goals

- **Goals**
  - 按已解析 schema 声明的 `.org`/`.md` 产物扩展名统一判定工作流格式，支持派生的自定义 Org schema，并明确拒绝混用两种格式的自定义 schema。
  - 将 `openspec archive` 接入 `readOrgTasksReadiness` 默认硬门禁（`-y` 不绕过，仅显式 `--no-validate` 告警跳过）以及复用于 `specs-apply.ts`/`specs-apply-org.ts` 的 `spec.org` 保真合入与退场事务。
  - 更新共享 workflow skills 与 OPSX 命令模板，使代理按所选 schema 分流到 `openspec task`、`openspec sync` 与基于证据的归档流程，并保持校验哈希与文档声明测试全量通过。
  - 保留既有 Markdown 归档与模板回归零破坏，并验证完整单项目 Org 端到端生命周期（含先 `sync` 后 `archive`、冲突拦截与派生 schema）。
- **Non-Goals**
  - 不实现宿主/编辑器适配器（Pi、MCP、Emacs，留待阶段 4）。
  - 不新增多项目共享 store + 只读参考的跨项目测试夹具（留待阶段 5）。

## Decisions

### 1. 统一 schema 产物格式判定与派生 Org schema 泛化

在 `src/utils/change-utils.ts` 新增共享识别函数，收口所有格式判断入口：

- **`classifySchemaArtifactFormat(schema: SchemaYaml): 'markdown' | 'org'`**：
  - 扫描 `schema.artifacts[].generates` 与 `schema.apply?.tracks` 中所有以 `.org` 或 `.md`（大小写不敏感）结尾的路径模式。
  - 若同时存在 `.org` 与 `.md` 声明，立即抛出明确错误，指出冲突扩展名并拒绝混用工作流。
  - 若声明 `.org` 且无 `.md`，返回 `'org'`；否则（声明 `.md` 或未声明扩展名）返回 `'markdown'`。
- **`resolveSchemaArtifactFormat(schemaName: string | undefined, projectRoot: string): 'markdown' | 'org'`**：
  - 未传入或解析不到 schema 时，若因配置/文件缺失无法读取自定义 schema，保留既有兼容行为返回 `'markdown'`；但只要 `resolveSchema` 成功且 `classifySchemaArtifactFormat` 检测到混用格式，错误必须直接向上抛出，绝不静默吞掉。
- **清除字面量 `spec-driven-org` 判断**：
  - `mainSpecFormat` 与 `changeArtifactFormat` 改由 `resolveSchemaArtifactFormat` 实现。
  - `src/utils/task-progress.ts` 的 `getListedTaskProgress`、 `readOrgTaskProgress` 与 `readOrgTasksReadiness`：先通过 `resolveSchemaArtifactFormat` 判定是否为 `'org'`，再从 `findTrackedTasksArtifact(schema)` 解析任务文件路径（校验其以 `.org` 结尾，兼容派生自定义 schema 而非写死字面量 `tasks.org`）。
  - `src/commands/workflow/instructions.ts` 的 `generateApplyInstructions`：通过 `resolveSchemaArtifactFormat(context.schemaName, projectRoot)` 判定 `org` 分支。
  - `src/commands/task.ts` 的 `resolveOrgTaskContext`：校验变更所属 schema 解析为 `'org'` 且追踪任务文件以 `.org` 结尾，报错文案调整为通用提示（如 `Change '${change}' uses the ${format} workflow, not an Org workflow.`）。

### 2. `openspec archive` 接入 Org 证据门禁与原生规格合入

在 `src/core/archive.ts` 保持既有 Markdown 路径行为不变的基础上，按变更格式分流：

- **预检与变更校验（`!skipValidation`）**：
  - 解析 `changeDir` 的 `schemaName` 与 `format = changeArtifactFormat(projectRoot, changeDir)`。
  - `discoverSpecFiles(changeSpecsDir, specFilenameFor(format))` 与 `findUnreadDeltaFiles(changeSpecsDir, specFilenameFor(format))` 按 `format` 查找 `spec.org` 或 `spec.md`。
  - delta 存在性检测对 Org 使用 `^\*[ \t]+(ADDED|MODIFIED|REMOVED|RENAMED)[ \t]+Requirements`（与 `readOrgDelta` 保持一致）。
  - 调用 `validator.validateChange(changeDir, { format })`（或在核对 `Validator` 实现后调用已支持格式感知的方法）与 `validator.validateChangeDeltaSpecs(changeDir, { format })`，确保校验 `proposal.org`、`design.org`、`tasks.org` 与 `specs/**/spec.org`（具体调用方式将在步骤 `1.2` 实现时对照 `src/core/validation/validator.ts` 确认并按最小范围对齐）。
- **Org 证据就绪门禁**：
  - 当 `format === 'org'` 时，调用 `readOrgTasksReadiness(changeDir, projectRoot, schemaName)`：
    - 若 `missing` 或 `!readiness.ready`：
      - 在 `!skipValidation`（默认模式）下，**即使传入 `--yes` / `-y` 也阻断归档**：文本模式打印 `Task status: ${readiness.verifiedDoneCount}/${readiness.total} verified DONE (raw DONE: ${readiness.doneCount})` 与逐条 `readiness.issues`，并提示运行 `openspec task ready --change ${changeName}` 或补齐证据后再归档，设 `process.exitCode = 1` 后返回 `null`；JSON 模式抛出 `ArchiveBlockedError('archive_org_tasks_not_ready', ...)`。
      - 在 `skipValidation`（显式 `--no-validate` 且已确认/`--yes`）模式下，保留既有 `--no-validate` 确认逻辑，并打印明确的 Org 任务未就绪告警（包含 `verifiedDoneCount`/`doneCount` 与阻塞条数）后放行归档。
    - 若 `readiness.ready === true`：文本模式打印 `Task status: ✓ Complete (${readiness.verifiedDoneCount}/${readiness.total} verified DONE)` 并继续归档。
- **格式感知规格合入与事务回滚**：
  - 在 `!options.skipSpecs` 分支进入时调用 `assertMatchingSpecWorkflowFormat(projectRoot, changeDir)`（在修改任何文件或写入 claim 前拦截跨格式冲突）。
  - 将 `format` 传入 `findSpecUpdates(changeDir, mainSpecsDir, format)`、`buildUpdatedSpec(update, changeName, { silent: true, format })`、`writeUpdatedSpec(update, rebuilt, format)`、`retireSpec(update, ..., format)`，并更新 `isRetirableSpec(update.id, built.rebuilt, format)` 内部对 `validateSpecContent` 的调用以支持 `spec.org` 退场判定。
  - 原有 `ArchiveClaim`、事务备份与失败回滚机制对 `.org` 与 `.md` 统一生效。

### 3. 共享 workflow skills 与 OPSX 命令模板对齐

更新 `src/core/templates/workflows/` 中的工作流模板：

- **主要对齐 6 组模板**：`apply-change.ts`、`propose.ts`、`update-change.ts`、`verify-change.ts`、`sync-specs.ts`、`archive-change.ts`。
- **最小分流兼容 3 组相关模板**：`continue-change.ts`、`ff-change.ts`、`bulk-archive-change.ts`（将涉及任务进度与复选框的硬编码描述补充 Org 判定提示，避免代理在 Org 变更中误写 `- [ ]`）。
- 分流规则统一遵循：先通过 `openspec status --change "<id>" --json` 或 `openspec instructions ... --json` 读取实际产物路径（`tasks.org`/`spec.org` 与 `tasks.md`/`spec.md`）；Markdown 变更保留既有复选框操作，Org 变更引导代理使用 `openspec task`（`list`/`show`/`next`/`create`/`edit`/`remove`/`reorder`/`move`/`split`/`evidence`/`done`/`reopen`/`ready`）、`openspec sync` 与带证据门禁的 `openspec archive`，不得手写 `tasks.md` 投影。
- 更新后运行 `node build.js && node scripts/generate-skillssh.mjs && node scripts/regen-parity-hashes.mjs`，并验证 `test/core/templates/` 与 `test/skills-docs-claims.test.ts` 通过。

## Verification and File Ownership

本 change 内部 4 项任务存在严格依赖，全部按顺序串行执行，不拆并行子任务：

1. **任务 `1.1`（泛化 Org schema 识别）**：归属 `src/utils/change-utils.ts`、`src/utils/task-progress.ts`、`src/commands/workflow/instructions.ts`、`src/commands/task.ts`；新增 `test/core/org-schema-resolution.test.ts`，联动复验 `test/commands/artifact-workflow.test.ts` 与 `test/commands/org-task-evidence.test.ts`。
2. **任务 `1.2`（`openspec archive` 接入 Org 门禁与规格合入）**：归属 `src/core/archive.ts`（及按需调整 `src/utils/spec-discovery.ts`、`src/core/validation/validator.ts` 调用路径）；新增 `test/commands/archive-org.test.ts`，联动复验 `test/core/archive.test.ts` 与 `test/core/specs-apply.test.ts`。
3. **任务 `1.3`（共享 workflow skills 与 OPSX 模板对齐）**：归属 `src/core/templates/workflows/*.ts`、`skills/`、`test/core/templates/skill-templates-parity.test.ts`、`test/core/templates/workflow-org-routing.test.ts`；验证 `test/core/templates/`、`test/skills-docs-claims.test.ts`、`node build.js`、`eslint src/` 及四种壳层补全生成。
4. **任务 `1.4`（完整跨平台生命周期端到端验收）**：归属 `test/cli-e2e/org-archive-lifecycle.test.ts` 与 `.github/workflows/ci.yml` 远端矩阵；覆盖 `openspec schema fork spec-driven-org` 派生 schema、子目录与 `--store`、CRLF+BOM、`task` 全流程、先 `sync` 后 `archive`（含幂等与冲突拦截）、证据门禁阻断与 `--no-validate` 边界、Markdown 完整回归与零 `tasks.md` 投影。

## Risks / Trade-offs

- **模板与文档声明测试耦合**：修改 `src/core/templates/workflows/*.ts` 会影响生成的 `skills/` 以及 `test/core/templates/`、`test/skills-docs-claims.test.ts`、`test/apply-docs-claims.test.ts` 的断言，必须全量运行模板与 claims 测试确保措辞一致、无回归。
- **归档校验与 `Validator` 边界**：`openspec archive` 内部同时调用变更校验与增量规格校验，若当前 `Validator` 某个入口尚未透传 `format`，将在任务 `1.2` 中显式核对并沿用既有 `specs-apply` 的严格跨格式检查。
- **-y 与 --no-validate 语义区分**：对 Org 变更，`-y` 仅确认非交互执行与规格更新确认，不再静默放行未就绪任务；这与路线图要求的硬证据门禁一致，而 `--no-validate` 保留了显式告警逃生通道。

## Migration Plan

既有 `spec-driven` 与 `spec-driven-org` 项目无需任何迁移脚本；通过 `openspec schema fork spec-driven-org <custom>` 派生的自定义 Org schema 将自动被识别并纳入完整生命周期支持。
