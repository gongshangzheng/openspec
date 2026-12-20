# Agent 文本盘点与分类（阶段 1）

日期：2026-12-17。范围：当前 worktree 中所有面向编码 agent 的非结构化文本及其生成源；完整逐文件清单见同目录 `inventory.tsv`（307 条：304 个文件 + 3 个聚合/源条目，内部文本合计 2,941,402 字节；另含 2 个聚合历史条目）。

## 口径

- 「面向 agent 的文本」指会被 agent 读取、注入或作为工作流指令使用的文本：根指令、项目/测试说明、skills、Pi prompts、schema 指令与模板、生成的 skills、产品文档（docs-lab）、specs、change 制品、规划/探索文档、历史归档与发布快照。
- 代码文件（如 `.pi/extensions/openspec.ts`、`src/core/validation/*`）不计入盘点，但其生成的文本计入。
- 「字节数」为当前 worktree 文件字节数；归档和发布快照按聚合行记录，避免把 694 个历史文件展开成噪声。
- 生成源与生成物同时盘点：`src/core/templates/workflows/*.ts`（292,821 字节）生成 `skills/`（182,952 字节）；`.agents/skills/openspec-*` 是仓库本地安装副本（11 个文件，102,012 字节）。

## 分组统计

| 分组 | 文件数 | 字节数 | 权威性 | 分类摘要 |
|---|---:|---:|---|---|
| 根/贡献者指令（`AGENTS.md`, `test/AGENTS.md`, `openspec/work/AGENTS.md`） | 3 | 4,836 | live | 不可约判断；Org 排版规则已机械强制并删去重复散文 |
| 项目配置（`openspec/config.yaml`） | 1 | 2,503 | live | agent 注入的 context/rules；由 CLI 读取 |
| schema 指令与模板（`schemas/`） | 10 | 31,201 | live（权威） | 模板结构/任务模型可机械强制；提示词正文为判断 |
| workflow 模板生成源（`src/core/templates/workflows/*.ts`） | 15 | 292,821 | live（权威源） | 生成 skills/commands；一致性/契约已测试；提示词正文为判断 |
| 生成的 skills.sh 分发（`skills/`） | 17 | 182,952 | live（生成物） | 由模板生成，`skillssh-parity` 强制一致 |
| 仓库本地已安装 skills（`.agents/skills/openspec*`） | 11 | 102,012 | live（重复副本） | 发现与模板漂移；`metadata.internal: true`；无一致性测试 |
| 仓库维护 skills（`.agents/skills/` 其余） | 8 | 48,764 | live | 发布/文档维护判断，保留 |
| 仓库 Pi prompts（`.pi/prompts/`） | 2 | 19,391 | live（生成面） | 命令提示；保留并纳入盘点 |
| 产品文档（`docs-lab/**/*.md`） | 42 | 308,058 | live | 解释性正文 + 复述 CLI/类型/配置的 reference；部分已有 docs-claims 测试 |
| 文档迁移记录（`docs-lab/sources.md`） | 1 | 3,086 | historical mapping | 保留作 cutover 记录 |
| 保留的旧文档（`docs/community.md`, `docs/fork-release.md`） | 2 | 6,434 | live | 唯一内容（社区展示、fork 发布流程），保留 |
| 主规格（`openspec/specs/**/*.org`） | 55 | 502,797 | live（行为契约权威） | 规范文本；由 parser/validator 机械约束格式 |
| 活跃 change（`openspec/changes/` 非归档） | 16 | 203,004 | live | 规划/任务；Org 任务模型可机械校验 |
| 归档 change（`openspec/changes/archive/**`） | 694(.md/.org) | 2,639,364 | historical archive | 历史归档，不删除 |
| 规划/work 文档（`openspec/work/`） | 39 | 540,400 | live（规划） | 判断与路线图，保留 |
| initiative 文档（`openspec/initiatives/`） | 64 | 296,546 | live（规划历史） | 判断与决策记录，保留 |
| exploration 文档（`openspec/explorations/`） | 5 | 112,913 | live（探索历史） | 判断与调研，保留 |
| 根文档（`README.md`, `CONTRIBUTING.md`, `MAINTAINERS.md`, `SECURITY.md`, `install.md`） | 5 | 29,742 | live | 混合：人类文档 + 部分 CLI 事实复述 |
| 根历史（`CHANGELOG.md`） | 1 | 233,408 | historical record | 历史发布记录，保留 |
| GitHub 贡献文档（`.github/**.md`） | 2 | 980 | live | 贡献者 prose |
| changeset 文档 | 1 | 2,774 | live | 发布流程 prose |
| 组件 README（editors/scripts/website/devcontainer） | 4 | 16,780 | live | 组件/贡献者 prose |
| 发布快照 fixtures（`test/fixtures/released-output/**`，聚合） | 37 | 383,865 | historical fixtures | 历史发布输出，保留 |
| 本次审计输出（`openspec/work/agent-text-audit/`） | 未计入统计 | — | live（审计） | 阶段 1/2 输出，保留；从盲测条件中排除 |

## 逐条声明分类（代表性声明）

| 文本/位置 | 声明 | 分类 | 落点/处理 |
|---|---|---|---|
| `AGENTS.md` Org markup 四条规则 | 行内标记必须同字符闭合、禁止 `/Users/...` 绝对家目录 | 可机械强制 | `test/specs/org-emphasis.test.ts` + `src/core/validation/org-markup.ts`；已删去根指令中的重复条目 |
| `AGENTS.md` 规划门 | 大型改动先写 `proposal.org` 再等确认 | 不可约判断 | 保留简洁表述；proposal 六标题已同步进 `schemas/spec-driven-org/templates/proposal.org` 并由契约测试锁定 |
| `AGENTS.md` 兼容策略 | 活跃开发默认破坏性变更、不加兼容回退 | 不可约判断 | 保留 |
| `test/AGENTS.md` 路径规范 | Windows 路径、canonical path 断言 | 部分可机械观察，主要不可约 | 保留；现有工具函数与测试覆盖部分行为，未新增硬编码分隔符扫描 |
| `schemas/*/schema.yaml` 模板文件必须存在且非空 | schema 模板契约 | 可机械强制 | `src/commands/schema.ts` 的 `validateSchema` 新增空模板拒绝；内置 schema 契约测试覆盖 |
| `schemas/spec-driven-org/templates/tasks.org` leaf-v1 结构 | 每层任务有 `:ID:`、叶任务有 Acceptance Criteria、依赖可解析 | 可机械强制 | `validateSchema` 对声明 `#+OPENSPEC_TASK_MODEL:` 的模板调用 `parseOrgTasksDocument`；`schema-template-contract.test.ts` 验证全部内置模板 |
| `schemas/spec-driven/templates/design.md` 六节结构 | 模板应含 Migration Plan / Open Questions 等指令要求章节 | 可机械强制 | 补全模板；`schema-docs-instruction-parity.test.ts` 新增模板逐字校验 |
| `docs-lab/reference/schemas/spec-driven/index.md` 引用模板与指令 | 页面引文与 schema/templates 同步 | 可机械强制（当前为 parity 检查） | 扩展 `schema-docs-instruction-parity.test.ts` 对 Structure 模板块逐字比对 |
| `docs-lab/reference/schemas/spec-driven/index.md` 指令正文 | 指令片段手写复制自 `schema.yaml` | 复述代码/类型（可生成） | 已由 parity 测试守住漂移；生成脚本列入后续改进，未在阶段 2 扩大改动面 |
| `docs-lab/reference/cli.md`（102KB） | CLI 命令、参数、JSON 输出契约 | 复述代码/类型 | 部分由 docs-claims 测试钉住；完整生成需后续从 commander/JSON schema 抽取，列入待办 |
| `docs-lab/reference/skills.md`（15KB） | 各 skill 参数与响应 | 复述代码/类型 | 部分 docs-claims 测试；与 skills 模板漂移由测试捕获具体片段 |
| `docs-lab/reference/configuration/*.md`、`supported-tools.md` | 配置字段、工具适配表复述 zod/adapters | 复述代码/类型 | 保留；建议后续从 schema/registry 生成（本次未新增生成器） |
| `skills/**/SKILL.md` | 与 workflow 模板一致、frontmatter 合法、引用文件存在 | 可机械强制 | `skillssh-parity.test.ts` + 新增 `skill-template-contract.test.ts` |
| `.agents/skills/openspec-*` | 与当前模板同步 | 可机械强制但当前未强制 | 发现内容已落后于模板（如 store selection 文案）；本次只记录，未批量刷新以避免扩大改动面 |
| `.pi/prompts/opsx-*.md` | Pi prompt 面 | 生成面 | 纳入盘点；未改 |
| `docs/agent-contract.md`（19,290 字节） | 逐条复述 CLI JSON shapes/诊断码 | 复述代码/类型且无 parity 测试 | 已删除；若需要机器契约，后续应从类型/测试生成 |
| `docs/README.md`、`docs/agent-contract.md` 及 24 个旧 workflow/guide 文档（含 `stores-beta/user-guide.md`） | 旧版产品工作流说明与类型复述，已被 docs-lab 取代 | 过期文本（docs-lab README 已声明未使用） | 已删除 26 个 Markdown（约 379KB）；保留 `docs/community.md`、`docs/fork-release.md`、`docs/assets/` |
| `README_OLD.md`（19,872 字节）、`openspec-parallel-merge-plan.md`（8,449 字节） | 过期 README/旧合并计划 | 过期文本 | 已删除 |
| `openspec/specs/**/*.org` | 行为契约本身 | 权威规范，非复述代码 | 保留；由 validator/parser 约束格式 |
| `openspec/changes/archive/**` | 历史 change 的 proposal/design/spec/tasks | 历史归档 | 保留，不删不改写；含旧 `/Users/...` 路径，家目录检查对归档豁免 |
| `test/fixtures/released-output/**` | 历史发布输出快照 | 历史测试 fixture | 保留 |
| `test/AGENTS.md` / 根 `AGENTS.md` 中剩余规则 | 测试运行方式、跨平台断言习惯、规划门、兼容策略 | 不可约判断 | 保留简洁表述 |

## 权威活集合与归档边界

**权威活集合（修改时以这些为准）**

1. 机器契约与生成源：`schemas/*/schema.yaml`、`schemas/*/templates/*`、`src/core/templates/workflows/*.ts`、`src/core/artifact-graph/instruction-loader.ts`（`ORG_SYNTAX_HINT`）、`openspec/config.yaml`。
2. 行为规范：`openspec/specs/**/*.org`。
3. 根指令：`AGENTS.md`；测试约定：`test/AGENTS.md`；`openspec/work/AGENTS.md`。
4. 产品文档：`docs-lab/**`（站点唯一来源）；保留的 `docs/community.md`、`docs/fork-release.md`。
5. 生成物：`skills/**`（由模板生成，不手改）；`.agents/skills/**` 是仓库本地安装副本（维护 skills 手写，OpenSpec 副本应与模板同步但当前存在漂移）。
6. 活跃规划：`openspec/changes/<active>`、`openspec/work/**`、`openspec/initiatives/**`、`openspec/explorations/**`。

**归档/历史边界（不删除、不批量改写）**

- `openspec/changes/archive/**`（694 个 `.md`/`.org`，约 2.64MB）
- `test/fixtures/released-output/**`（37 个文件，383,865 字节）
- `CHANGELOG.md`
- `docs-lab/sources.md`（旧文档到 docs-lab 的历史映射）

## 阶段 1 发现

1. `schemas/spec-driven/templates/design.md` 缺少 `schema.yaml` 指令列出的 `Migration Plan` 与 `Open Questions` 两节，文档页引用同一模板；已修复并加测试。
2. `schemas/spec-driven-org/templates/proposal.org` 缺少 `AGENTS.md` 要求的 `Non-Goals` 与 `Open Questions` 标题；已补全并加契约测试。
3. `docs/` 旧树（26 个 Markdown，约 379KB）与 `docs-lab/README.md` 声明不符仍在仓库中，且 `docs/agent-contract.md` 是无 parity 测试的 19KB 类型复述；已清理，保留唯一内容。
4. `.agents/skills/openspec-*` 与当前模板存在可观测漂移（如 apply 的 Store selection 文案、references 哈希），且没有测试锁定；记为阶段 2 未强制项和后续候选。
5. `docs-lab` reference 页大量复述 CLI/配置/适配器代码，只有少量 docs-claims 测试钉住具体句子；完整生成化留作后续。
6. `test/explore-docs-claims.test.ts` 把 9 个已废弃 `docs/` 页面列入永不回归扫描，删除旧 docs 后同步收缩到 docs-lab 活页面。
