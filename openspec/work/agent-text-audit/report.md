# OpenSpec agent 文本审计与强制化报告（最终版）

日期：2026-12-20。工作树：`/Volumes/LEGION_PSSD/Developer/worktrees/openspec/openspec/frigatebird`（分支 `gongshangzheng/item-139-agent-text`）。已整合 `main`（`36fc73be`）与阶段 1–2 审计提交（`76c4289f`）；未改动 `main` 或其它工作树、未推送、未安装生产。

按主人决定，已取消 18 副本 A/B/C 盲测与 judge 评分，清理临时实验目录 `/Volumes/LEGION_PSSD/tmp/item139-ablation/`，并删除未执行的 `preregistration.md` 与 `preregistration.sha256`（历史哈希 `7e79261fb639f081773b4313acdfa36b181a06b9ee3c4d4e09323f576e229f60`）。直接采用阶段 1–2 精简与强制化方案作为唯一版本。

## 1. 盘点与清理概览

逐文件盘点表见 `inventory.md` 与 `inventory.tsv`（阶段 1 基线 `25eabf78` 上共 307 条：304 个文件 + 3 个聚合/生成源条目；`main` `36fc73be` 后续另行删除了 `docs/community.md`、`docs/fork-release.md`、`openspec/changes/archive/**` 与 `test/fixtures/released-output/**`，并新增 `docs/design-principles-summary.org` 与 5 文件 `spec-driven-org` 布局）。

本次相对 `25eabf78` 与 `main`（`36fc73be`）删除/收缩的文本：

| 类别 | 文件 | 精简量 | 说明 |
|---|---|---:|---|
| 过期旧文档（仅本分支相对 `main` 新增删除） | `README_OLD.md`、`openspec-parallel-merge-plan.md` | 28,321 字节 | 已被现行文档与流程替代 |
| 过期 `docs/` 旧树（`76c4289f` 与 `main` 均已删除） | 26 个旧 Markdown（含 `docs/agent-contract.md`、`docs/cli.md`、`docs/commands.md` 等） | 395,598 字节 | 过期文本与无 parity 测试的类型复述；`docs/` 仅余 `docs/design-principles-summary.org` 与 `docs/assets/` |
| 取消的盲测预注册文档 | `openspec/work/agent-text-audit/preregistration.md`、`.sha256` | 10,622 字节 | 主人决定跳过 18 副本盲测后移除 |
| 根指令去重 | `AGENTS.md` | 2,644 → 2,053 字节（-591 字节 / -22.4%） | 删除可由测试捕获的逐条 Org markup 散文，改为指针 |
| 断链与漂移修复 | `README.md`、`docs-lab/README.md`、`docs-lab/customize/schemas.md`、`docs-lab/sources.md`、`docs-lab/reference/schemas/spec-driven/index.md` | 同步收缩/迁入唯一内容 | 移除已删 `docs/community.md` 断链、更新旧文档去向说明、迁入 Community Schemas 表、对齐模板块 |
| 模板缺项补全 | `schemas/spec-driven/templates/design.md`、`schemas/spec-driven-org/templates/proposal.org` | +14 行 | 补齐 `Migration Plan`/`Open Questions` 与 `Non-Goals`/`Open Questions` |

## 2. 提出的规则与强制落点

详见 `enforcement-map.md`。已落地规则：

1. **共享 Org 标记校验**：新增 `src/core/validation/org-markup.ts`，`findOrgEmphasisViolations`（同字符闭合）复用于 `test/specs/org-emphasis.test.ts` 与 `openspec schema validate`；`findOrgAbsoluteHomePathViolations` 禁止活跃 `.org` 写入 `/Users/<name>`（归档豁免）。
2. **Schema 模板校验**：`src/commands/schema.ts` 的 `validateSchema` 拒绝空模板、拒绝 `.org` 模板标记错误、对含 `#+OPENSPEC_TASK_MODEL:` 的模板调用 `parseOrgTasksDocument` 校验任务模型。
3. **内置 Schema/模板契约测试**：新增 `test/core/templates/schema-template-contract.test.ts`（对齐 `main` `36fc73be` 的 `model.mmd` `stateDiagram-v2` 与新版 `design.org` 四节），校验两个内置 schema 的 instruction/模板非空、章节齐全、`.org` 无 ASCII backtick、叶任务验收标准与依赖合法。
4. **文档-模板逐字 parity 测试**：扩展 `test/core/templates/schema-docs-instruction-parity.test.ts` 锁定 `docs-lab/reference/schemas/spec-driven/index.md` 的 `Structure` 块与模板逐字一致。
5. **Skill/Command 契约测试**：新增 `test/core/templates/skill-template-contract.test.ts`，校验生成 skill frontmatter、单行 description、`references/` 路径与非空、command↔skill workflow 配对。
6. **活文档断言收缩**：`test/explore-docs-claims.test.ts` 收缩到 `README.md`、`docs-lab/start/quickstart.md`、`docs-lab/guides/explore.md`。

## 3. 三类受众当前规则

- **给机器看的**（类型 / schema / 校验器 / lint / 测试 / CI）：格式、标记、模板结构、必需章节、frontmatter 与 parity 全部由代码和测试强制拦截，不靠散文重复。
- **给模型看的**（`AGENTS.md`、`test/AGENTS.md`、`openspec/work/AGENTS.md`、`schemas/*/schema.yaml`、`src/core/templates/workflows/`、`skills/**`、`CLI --help`）：仅保留机器无法自动判定的决策准则（规划门、设计原则指针、破坏性默认策略、跨平台路径/canonical path 习惯、工作流编排与沟通判断）及指向自动检查的精简指针。
- **只给人看的**（`docs-lab/**`、`README.md`、`CONTRIBUTING.md`、`MAINTAINERS.md`、`SECURITY.md`、`install.md`、`CHANGELOG.md`、`docs/assets/**`、`openspec/work/**`、`openspec/initiatives/**`、`openspec/explorations/**`）：与模型默认注入上下文隔离；过时文档直接删除。

## 4. 门禁结果（最终）

- 环境：`PATH="/opt/homebrew/bin:$PATH"`，Node `v24.19.0`，pnpm `10.34.5`。
- `pnpm run build`：通过。
- `pnpm run lint`：通过。
- 定向测试（`VITEST_MAX_WORKERS=1`，6 个核心文件 18 个用例：`org-emphasis`、`schema-template-contract`、`schema-docs-instruction-parity`、`skill-template-contract`、`schema-template-validation`、`explore-docs-claims`）：全部通过（4.82s）。
- 全量串行 `vitest`（`VITEST_MAX_WORKERS=1`，日志 `/Volumes/LEGION_PSSD/tmp/item139-vitest.log`，耗时 806.87s）：
  - Test Files：`269 passed | 51 failed | 1 skipped (321)`
  - Tests：`6302 passed | 485 failed | 5 skipped (6792)`
  - 与本分支修改相关的测试文件（`org-emphasis`、`schema-template-*`、`schema-docs-instruction-parity`、`skill-template-contract`、`explore-docs-claims`、`docs-claims`、`commands/schema.test.ts`）：**0 失败**。
  - 51 个失败文件均属整合基线 `main`（`36fc73be`）的既有漂移：默认 schema 切换为 `spec-driven-org`（`fac47499`）、`task-graph.json` 迁出仓库至 OS 缓存目录（`a3052412`）、外部任务 CLI ID 统一（`a20a3284`），以及 Wave 3.1 更新工作流模板后 `skills/` 未同步重新生成（导致 `skillssh-parity`、`living-change-guidance`、`project-root-guard` 失败）。按最小变更原则未在本分支改动无关测试。

## 5. 后续候选

- 同步 `.agents/skills/openspec-*` 与 `skills/` 到当前模板并修复 `main` 既有 51 个失败测试文件。
- 将 `docs-lab/reference/` 中复述 CLI/配置/适配器的说明改为从代码/schema 自动生成。
