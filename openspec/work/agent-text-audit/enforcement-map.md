# 强制化映射（阶段 2）

原则：先让自动检查能捕获回归，再删除对应散文；根指令只保留自动检查覆盖不到的内容；模板/文档漂移用 schema 校验器或逐字 parity 测试锁定。

## 已落地的强制化

| 规则/声明 | 强制落点 | 回归测试 | 删除/收缩的文本 |
|---|---|---|---|
| Org 行内标记必须同字符闭合 | 共享校验器 `src/core/validation/org-markup.ts:findOrgEmphasisViolations`，被 `validateSchema` 与仓库测试复用 | `test/specs/org-emphasis.test.ts`；`test/commands/schema-template-validation.test.ts` 拒绝坏模板 | `AGENTS.md` 中逐条 Org markup 说明压缩为指针段 |
| 活跃 `.org` 制品不得写 `/Users/<name>` 绝对家目录 | `org-markup.ts:findOrgAbsoluteHomePathViolations`；归档豁免 | `test/specs/org-emphasis.test.ts`（全量 + 正反例） | 同上 |
| schema 模板文件不得为空 | `src/commands/schema.ts` `validateSchema` 读取模板内容并报 `artifacts.<id>.template` 错误 | `test/commands/schema-template-validation.test.ts` | 无独立散文；schema validate 自身契约 |
| Org 模板标记必须合法 | `validateSchema` 对 `.org` 模板调用共享 emphasis 校验器 | 同上 | 同上 |
| leaf-v1 Org 任务模板必须通过任务模型解析器 | `validateSchema` 对含 `#+OPENSPEC_TASK_MODEL:` 的模板调用 `parseOrgTasksDocument` | 同上（坏分组标题被拒绝；内置 spec-driven-org 通过） | 模板结构说明由测试与解析器承担 |
| 内置 schema 每个 artifact/apply 必须有非空 instruction 与模板 | `test/core/templates/schema-template-contract.test.ts` | 新增测试覆盖两个内置 schema | 防止 schema.yaml 与 templates 再次缺项 |
| spec-driven-org 模板必须含 proposal/design/spec/tasks 必需章节、无 ASCII backtick、任务模板叶任务有验收标准与可解析依赖 | 同上（`OrgDocument`、`readOrgDelta`、`parseOrgTasksDocument`） | 同上 | 模板与 AGENTS 标题不一致问题在模板侧修复 |
| spec-driven Markdown 模板必须含 instruction 声明的章节（含 Migration Plan / Open Questions） | 同上 | 同上 | `schemas/spec-driven/templates/design.md` 补齐两节 |
| `docs-lab/reference/schemas/spec-driven/index.md` 引用的模板与指令必须与 schema/templates 逐字一致 | `test/core/templates/schema-docs-instruction-parity.test.ts` 扩展 Structure 模板块校验 | 既有 + 新增测试 | 文档页与模板漂移由测试阻断（生成脚本化留待后续） |
| skill 模板 frontmatter、references 文件、command 配对与元数据合法 | `test/core/templates/skill-template-contract.test.ts`（YAML 解析 frontmatter；reference 路径/非空；command↔skill workflow 配对） | 新增测试 | 生成 skills 与 commands 的结构约束显式化 |
| 已发布 `skills/**` 与模板一致、目录集精确 | 既有 `skillssh-parity.test.ts`、`one-text-per-skill.test.ts`、`skill-templates-parity.test.ts` | 既有测试 | 无新增删除 |
| Org 仓库文档不再声称 explore 绝对不写文件（仅保留活页面扫描） | `test/explore-docs-claims.test.ts` 收缩到 `README.md`、`docs-lab/start/quickstart.md`、`docs-lab/guides/explore.md` | 既有测试（适配旧 docs 删除） | 同步移除对已删除 `docs/` 页面的依赖 |

## 未强制化、按「不可约判断/后续候选」保留

| 内容 | 原因 | 处理 |
|---|---|---|
| `test/AGENTS.md` 跨平台路径与 canonical path 约定 | 属于测试作者的判断与习惯；无法用无噪声规则完全表达 | 保留简洁文本 |
| `AGENTS.md` 规划门与兼容策略 | 设计/范围判断，非可判定规则 | 保留简洁文本 |
| `schemas/*/schema.yaml` 与 workflow 模板中的流程指导正文 | 任务编排/沟通判断；只能做结构契约和关键句回归 | 保留；结构部分已测试 |
| `docs-lab` 解释性指南与 reference 页大部分正文 | 人类文档质量与产品叙述判断；reference 的代码复述可在后续从 CLI/schema 生成 | 保留；标注待生成化候选 |
| `.agents/skills/openspec-*` 与模板的同步 | 本次聚焦根指令/schema/template/skill 生成契约，未批量刷新仓库安装副本 | 记录漂移，后续用生成器刷新并加 parity 测试 |
| `openspec/work/**`、`initiatives/**`、`explorations/**` | 历史规划/决策记录，删除会丢失上下文 | 保留 |

## 门禁

- `pnpm run build`
- `pnpm run lint`
- `pnpm exec vitest run`（受资源约束串行执行，记录结果）
