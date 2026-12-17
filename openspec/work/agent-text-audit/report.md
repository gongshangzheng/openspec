# OpenSpec agent 文本审计报告（阶段 1–2 + 阶段 3 准备）

日期：2026-12-17。worktree：`/Users/zhengxinyu/orca/workspaces/openspec/openspec-agent-text-audit`（分支 `gongshangzheng/openspec-agent-text-audit`）。未启动模型盲测批次；未推送、未安装生产、未改动主检出或其它 worktree。

## 1. 盘点表与分类统计

完整逐文件清单：`inventory.tsv`（307 条：304 个文件 + 3 个聚合/生成源条目；受测文本合计 2,941,402 字节；另有归档 `.md/.org` 694 个 2,639,364 字节与发布 fixtures 37 个 383,865 字节两个聚合条目）。

关键分组（详见 `inventory.md`）：

| 分组 | 文件数 | 字节数 | 判定 |
|---|---:|---:|---|
| 根/贡献者指令（`AGENTS.md`, `test/AGENTS.md`, `openspec/work/AGENTS.md`） | 3 | 4,836 | 保留精简判断；Org 排版规则移入测试 |
| schema 指令与模板（`schemas/`） | 10 | 31,201 | 权威；模板/任务模型机械校验 |
| workflow 模板生成源（`src/core/templates/workflows/`） | 15 | 292,821 | 权威生成源；一致性/契约测试 |
| 生成 skills（`skills/`） | 17 | 182,952 | 生成物；parity 测试 |
| 仓库本地 skills（`.agents/skills/`） | 19 | 150,776 | 维护 skills 保留；OpenSpec 副本存在漂移（见发现） |
| Pi prompts（`.pi/prompts/`） | 2 | 19,391 | 保留并记录 |
| 产品文档（`docs-lab/`） | 42+1 | 311,144 | 活文档；部分 reference 复述代码待生成化 |
| 主规格（`openspec/specs/`） | 55 | 502,797 | 行为契约权威；格式由 parser/validator 约束 |
| 活跃 change | 16 | 203,004 | 规划/任务；Org 解析器校验 |
| 归档 change（聚合） | 694 (.md/.org) | 2,639,364 | 历史归档，不删 |
| 规划/initiative/探索文档 | 108 | 949,859 | 判断/历史，保留 |
| 发布快照 fixtures（聚合） | 37 | 383,865 | 历史 fixture，不删 |
| 旧 docs 树（已删） | 26 个 Markdown | 约 379KB | 过期文本，删除并保留唯一内容 |

分类结论：
- **复述代码/类型**：`docs/agent-contract.md`（19,290 字节，无 parity 测试，已删）；`docs-lab/reference/cli.md`（102KB）、`skills.md`、`configuration/*`、`supported-tools.md` 及旧 `docs/cli.md` 等（旧树已删；活 docs-lab 中保留，部分由 docs-claims 测试钉住，标注后续生成化候选）。
- **可机械强制**：Org 标记/家目录、schema 模板存在/非空/Org 语法、leaf-v1 任务模板解析、内置 schema 模板必需章节、文档页模板/指令逐字 parity、skill frontmatter/references/command 配对、生成 skills 与模板 parity。均已给出落点并由测试验证。
- **不可约判断**：规划门、兼容策略、测试路径习惯、schema/workflow 提示词正文、产品指南解释性正文、历史规划/探索/归档。保留简洁文本。

## 2. 强制化映射与文本删除

详见 `enforcement-map.md`。本次落地：

1. 新增 `src/core/validation/org-markup.ts`，复用同一套 Org 强调标记检测器于仓库测试与 `openspec schema validate`；新增活跃 Org 制品（归档豁免）绝对家目录 `/Users/<name>` 检测。
2. `src/commands/schema.ts` 的 `validateSchema` 增加：模板为空错误；`.org` 模板标记错误；声明 `#+OPENSPEC_TASK_MODEL:` 的模板交给 `parseOrgTasksDocument` 校验（统一 schema/校验器约束 OpenSpec 自身创建的模板节点）。
3. 新增 `test/core/templates/schema-template-contract.test.ts`：两个内置 schema 的 instruction/模板非空、spec-driven-org 各模板可被对应解析器读取（proposal 六标题、design 六节、spec delta Requirement/Scenario/WHEN/THEN、tasks leaf-v1 叶任务验收标准与依赖完整）、Markdown 模板必需章节。
4. 扩展 `test/core/templates/schema-docs-instruction-parity.test.ts`：`docs-lab/reference/schemas/spec-driven/index.md` 的 Structure 模板块与 schema/templates 逐字一致。
5. 新增 `test/core/templates/skill-template-contract.test.ts`：生成 skill frontmatter 可 YAML 解析、description 单行、references 路径/内容合法、command 与 workflow skill 配对、元数据非空。
6. 修复漂移：`schemas/spec-driven/templates/design.md` 补 `Migration Plan`、`Open Questions`（对齐 schema 指令与 docs-lab 页）；`schemas/spec-driven-org/templates/proposal.org` 补 `Non-Goals`、`Open Questions`（对齐根 AGENTS 规划门）；同步更新 `docs-lab/reference/schemas/spec-driven/index.md`。
7. `AGENTS.md` 删除 Org markup 逐条散文（由新增/现有测试覆盖），保留一行指针指向测试与 `syntaxHint`。
8. 删除过期旧文档：`README_OLD.md`、`openspec-parallel-merge-plan.md`、`docs/agent-contract.md`、`docs/README.md` 及其余旧 `docs/` 文档（共 26 个旧 Markdown，约 379KB）；其中 `docs/community.md` 保留，`docs/customization.md` 的 Community Schemas 表迁入 `docs-lab/customize/schemas.md`；`docs/fork-release.md`、`docs/assets/` 保留。更新 `README.md` 断链、`docs-lab/README.md`、`docs-lab/sources.md` 与 `test/explore-docs-claims.test.ts`。

**保留清单**：`AGENTS.md`、`test/AGENTS.md`、`openspec/work/AGENTS.md`、`openspec/config.yaml`、`schemas/**`、`src/core/templates/**`、`skills/**`、`.agents/skills/**`、`.pi/prompts/**`、`docs-lab/**`、`docs/community.md`、`docs/fork-release.md`、`docs/assets/**`、`README.md`、`CONTRIBUTING.md`、`MAINTAINERS.md`、`SECURITY.md`、`install.md`、`CHANGELOG.md`、`openspec/specs/**`、活跃 `openspec/changes/**`、`openspec/work/**`、`openspec/initiatives/**`、`openspec/explorations/**`、`openspec/changes/archive/**`、`test/fixtures/released-output/**`。

## 3. 盲测准备（阶段 3 尚未启动）

预注册草案：`preregistration.md`（含条件 A/B/C 定义、隔离副本、两个代表性真实任务 R1/R2、客观探针、0–10 评分、泄漏审计、红线/无效副本处理、`median(大集合)-median(小集合) >= 2.0` 保留规则与冻结协议）。哈希固定见 `preregistration.sha256`。等待协调者放行后生成三条件 manifest、冻结探针并运行 9 个副本；记分牌待填：

| 条件 | 有效副本 | R1 中位数 | R2 中位数 | 合计中位数 | 探针通过率 |
|---|---:|---:|---:|---:|---:|
| A 完整当前文本 | 待运行 | — | — | — | — |
| B 领域文本 | 待运行 | — | — | — | — |
| C 最小根指令 | 待运行 | — | — | — | — |

## 4. 未打开文件与额外文本证据

阶段 3 未运行，尚无 transcript 打开统计与 judge 记分牌；预注册第 5 节定义 `opened_files` 与 `prompt_only_files` 的采集和泄漏审计方法。当前工作树层面发现：
- `.agents/skills/openspec-*` 已与当前模板存在漂移（如 `openspec-apply-change` 的 Store selection 文案和 references 哈希），且无 parity 测试；作为后续强制化候选。
- `docs-lab/reference/` 的大量说明复述 CLI/配置/适配器实现，只有少量 docs-claims 测试；建议后续从 commander/JSON schema/Zod 生成或补充 parity 测试。

## 5. 门禁结果

- 环境：`PATH=/opt/homebrew/bin:$PATH`，`node v26.15.0`（`/opt/homebrew/bin/node`），`pnpm 10.34.5`（`/opt/homebrew/bin/pnpm`）。`/opt/homebrew/opt/node@22/bin/node` 因缺少 `libsimdjson.33.dylib` 不可用。`pnpm install --offline --frozen-lockfile --ignore-scripts` 已离线完成（仅当前 worktree）。
- `pnpm run build`：通过。
- `pnpm run lint`：通过（eslint src/ 无输出）。
- 定向门禁（`VITEST_MAX_WORKERS=1`，13 个相关测试文件，84 个用例）：全部通过。覆盖 `org-emphasis`、`schema-template-contract`、`schema-docs-instruction-parity`、`org-schema-markup-instructions`、`skill-template-contract`、`skillssh-parity`、`schema-template-validation`、`schema`、`explore-docs-claims`、`upgrade-to-2-docs-claims`、`setup-docs-claims`、`apply-docs-claims`、`skills-docs-claims`。
- 全量 `pnpm exec vitest run`（`VITEST_MAX_WORKERS=2`）：在宿主机 load average 97–135（item 85 盲测等并发任务占用）下运行约 16 分钟，出现 `init.test.ts`、`org-task-editing.test.ts` 及若干 CLI 测试的 10s 超时失败（时间点日志 `/tmp/openspec-item139-vitest.log`），失败项均属未改动的既有测试且为负载超时；为遵守资源协调要求已停止全量批次，改为串行定向门禁。全量套件未完成，需在负载恢复后补跑。

## 6. 边界

- graph 相关代码与 item 132/140 未介入；graph 将迁往 Torcho 的边界保持原状，本次审计仅在盘点中记录 `openspec/specs/org-task-graph`、活跃 change `task-graph-animated-svg`、`docs-lab` graph 文档等文本，不在 OpenSpec 内重新设计 graph 前端。
- 未启动模型批量调用、未做全盘扫描、未做共享 Cargo 构建。
