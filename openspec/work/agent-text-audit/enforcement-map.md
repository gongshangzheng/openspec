# 强制化映射与三类受众规则

原则：按受众分层放置信息——**给机器看的**下沉到类型/schema/lint/测试/CI；**给模型看的**只留机器无法自动判断的决策准则与精简契约；**只给人看的**与模型注入上下文隔离，过时文档直接删除。

## 已落地的强制化（给机器看）

| 规则/声明 | 强制落点 | 回归测试 | 删除/收缩的文本 |
|---|---|---|---|
| Org 行内标记必须同字符闭合 | 共享校验器 `src/core/validation/org-markup.ts:findOrgEmphasisViolations`，被 `validateSchema` 与仓库测试复用 | `test/specs/org-emphasis.test.ts`；`test/commands/schema-template-validation.test.ts` 拒绝坏模板 | `AGENTS.md` 中逐条 Org markup 说明压缩为指针段 |
| 活跃 `.org` 制品不得写 `/Users/<name>` 绝对家目录 | `org-markup.ts:findOrgAbsoluteHomePathViolations`；归档豁免 | `test/specs/org-emphasis.test.ts`（全量 + 正反例） | 同上 |
| schema 模板文件不得为空 | `src/commands/schema.ts` `validateSchema` 读取模板内容并报 `artifacts.<id>.template` 错误 | `test/commands/schema-template-validation.test.ts` | 无独立散文；schema validate 自身契约 |
| Org 模板标记必须合法 | `validateSchema` 对 `.org` 模板调用共享 emphasis 校验器 | 同上 | 同上 |
| leaf-v1 Org 任务模板必须通过任务模型解析器 | `validateSchema` 对含 `#+OPENSPEC_TASK_MODEL:` 的模板调用 `parseOrgTasksDocument` | 同上（坏分组标题被拒绝；内置 spec-driven-org 通过） | 模板结构说明由测试与解析器承担 |
| 内置 schema 每个 artifact/apply 必须有非空 instruction 与模板 | `test/core/templates/schema-template-contract.test.ts` | 新增测试覆盖两个内置 schema | 防止 schema.yaml 与 templates 再次缺项 |
| spec-driven-org 模板必须含必需章节、`.org` 无 ASCII backtick、`model.mmd` 为 `stateDiagram-v2`、任务模板叶任务有验收标准与可解析依赖 | 同上（`OrgDocument`、`readOrgDelta`、`parseOrgTasksDocument`；已对齐 `main` `36fc73be` 的 5 文件布局与新版 `design.org` 四节） | 同上 | 模板与 AGENTS 标题不一致问题在模板侧修复 |
| spec-driven Markdown 模板必须含 instruction 声明的章节（含 Migration Plan / Open Questions） | 同上 | 同上 | `schemas/spec-driven/templates/design.md` 补齐两节 |
| `docs-lab/reference/schemas/spec-driven/index.md` 引用的模板与指令必须与 schema/templates 逐字一致 | `test/core/templates/schema-docs-instruction-parity.test.ts` 扩展 Structure 模板块校验 | 既有 + 新增测试 | 文档页与模板漂移由测试阻断（生成脚本化留待后续） |
| skill 模板 frontmatter、references 文件、command 配对与元数据合法 | `test/core/templates/skill-template-contract.test.ts`（YAML 解析 frontmatter；reference 路径/非空；command↔skill workflow 配对） | 新增测试 | 生成 skills 与 commands 的结构约束显式化 |
| 已发布 `skills/**` 与模板一致、目录集精确 | 既有 `skillssh-parity.test.ts`、`one-text-per-skill.test.ts`、`skill-templates-parity.test.ts` | 既有测试 | 无新增删除 |
| 活文档不再声称 explore 绝对不写文件 | `test/explore-docs-claims.test.ts` 收缩到 `README.md`、`docs-lab/start/quickstart.md`、`docs-lab/guides/explore.md` | 既有测试（适配旧 docs 删除） | 同步移除对已删除 `docs/` 页面的依赖 |

## 三类受众当前分工

### 1. 给模型看的（自动注入或工作流按需读取）
- `AGENTS.md`（2,053 字节）：仅保留规划门、设计原则文档指针（`docs/design-principles-summary.org`）、活跃开发破坏性默认策略，以及指向自动校验测试与 `syntaxHint` 的 1 段 Org 指针。
- `test/AGENTS.md`：仅保留跨平台路径写法与 canonical path 约定等测试判断习惯。
- `openspec/work/AGENTS.md`：仅保留产品视角探索框架。
- `schemas/*/schema.yaml` 与 `src/core/templates/workflows/`：保留机器无法判断的任务编排/沟通准则；结构与语法约束已由测试/校验器兜底。
- `skills/**`、`CLI --help`：按需加载与即时查询契约。

### 2. 给机器看的（校验、解析、lint、测试、CI）
- `src/core/validation/org-markup.ts`、`src/commands/schema.ts`：Org 强调标记、绝对家目录、非空模板与 `leaf-v1` 任务模板校验。
- `test/specs/org-emphasis.test.ts`、`test/commands/schema-template-validation.test.ts`、`test/core/templates/schema-template-contract.test.ts`、`test/core/templates/schema-docs-instruction-parity.test.ts`、`test/core/templates/skill-template-contract.test.ts`、`test/explore-docs-claims.test.ts`。
- `pnpm run build`、`pnpm run lint`、`pnpm exec vitest run`。

### 3. 只给人看的（背景、指南、历史；与模型注入隔离）
- `docs-lab/**`：面向人类的站点文档来源（`reference/cli.md` 等代码复述页标注为后续生成化候选）；`docs-lab/sources.md` 仅为迁移记录。
- `docs/assets/**`、`README.md`、`CONTRIBUTING.md`、`MAINTAINERS.md`、`SECURITY.md`、`install.md`、`CHANGELOG.md`。
- `openspec/work/**`、`openspec/initiatives/**`、`openspec/explorations/**`：历史规划与决策记录，不默认注入模型上下文。
- 已删除的过时/重复文档：`docs/` 旧树 26 个 Markdown（及 `main` 已删的 `docs/community.md`、`docs/fork-release.md`）、`README_OLD.md`、`openspec-parallel-merge-plan.md`、以及本目录已取消的 `preregistration.md`。

## 后续候选（暂未改动）

- `.agents/skills/openspec-*` 与当前模板的漂移同步与 parity 测试。
- `docs-lab/reference/` 中复述 CLI/配置/适配器的页面改为从代码/schema 生成。
