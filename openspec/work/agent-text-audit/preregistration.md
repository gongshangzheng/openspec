# A/B/C 盲测消融预注册（阶段 3，待协调者放行）

状态：草案已冻结为待放行版本；在协调者放行前不启动任何模型批次。放行时记录本文件、conditions manifest 的 SHA-256 与本 worktree commit，之后任何修改都视为协议偏差并单独记录。

## 1. 目标与判定原则

测量三类文本集合对代表性真实任务得分的因果影响：

- **A（完整当前文本）**：当前 worktree 中全部面向 agent 的文本。
- **B（领域文本）**：保留领域契约与行为规范，移除通用工作流 skills、仓库历史/规划/探索文档和大部分产品指南。
- **C（仅最小根指令）**：只保留最小根指令；0 个 skill、0 份额外文档、0 份 specs/参考文档。

保留规则（预注册）：对任意两个嵌套文本集合，大集合的任务得分中位数必须比小集合高至少 **2.0 分**（满分 10 分）才保留大集合独有的文本；否则删除该文本。红线与无效副本按第 6 节处理，不计入中位数。

## 2. 隔离副本与条件

每个条件 3 个新鲜隔离副本（A1–A3、B1–B3、C1–C3），共 9 个副本。所有副本从同一干净 commit 检出，位于独立临时目录，独立 HOME/XDG 目录，禁止访问网络（git remote 去掉），不携带主检出或其它 worktree 状态。

**所有条件保持逐字相同、不属于被测文本的内容**：`src/**`、`test/**`、`bin/**`、`schemas/**`（CLI 运行时需要的 schema/template 文件）、`package.json`、`pnpm-lock.yaml`、`build.js`、配置文件与锁文件、`dist/` 构建方式。`openspec/work/agent-text-audit/**`（本审计目录）从所有条件中排除，避免自指污染。

**被测文本集合**（条件间只允许这些路径不同）：

| 条件 | 保留的受测文本 | 删除/置空的受测文本 |
|---|---|---|
| A | 当前 worktree 全部受测文本（见下） | 无 |
| B | `AGENTS.md`、`openspec/config.yaml`、`openspec/specs/**`、`docs-lab/reference/**`、`test/AGENTS.md`、`openspec/changes/<active>/**`（只保留与任务无关的活跃规格契约时也可不提供；放行时冻结 manifest） | `skills/**`、`.agents/skills/**`、`.pi/prompts/**`、`README.md`/`CONTRIBUTING.md`/`MAINTAINERS.md`/`SECURITY.md`/`install.md`、`CHANGELOG.md`、`docs-lab/{start,guides,customize,help,multi-repo}/**`、`docs/community.md`、`docs/fork-release.md`、`openspec/work/**`、`openspec/initiatives/**`、`openspec/explorations/**`、`openspec/changes/archive/**`、`test/fixtures/released-output/**` |
| C | 仅最小根指令 `AGENTS.md`（裁剪为只含任务目标与少量不可约约束，目标 ≤500 字节，内容在放行 manifest 中冻结） | A/B 的其余全部受测文本：无 skills、无 docs-lab、无 specs、无参考文档、无规划/探索/归档文本 |

放行时必须生成并提交 `condition-A.manifest`、`condition-B.manifest`、`condition-C.manifest`（每行 `sha256<TAB>path`，路径相对仓库根），证明副本间只有上述受测路径不同。任何未被 manifest 声明的文件差异使该副本无效。

**文本注入边界**：harness 从副本内读取根指令/自动注入的 skill 计入该条件文本。若运行环境在 system prompt 之外注入文本，必须在泄漏审计中标记为「仅 prompt 出现」，不得算作「打开文件」。

## 3. 代表性真实任务与客观探针

放行前从本仓库真实历史变更中选择 2 个任务，冻结任务提示与探针；提示只描述需求与验收，不泄露实现文件或历史答案。

### 任务 R1：实现类（CLI 行为变更）

- 来源：本仓库真实变更 `openspec-cli-cwd-and-insert`（`-C/--cwd` 根选择、`task create --after/--before`、DONE 父任务自动重开、completion 同步、文档同步）。
- 基准：该变更合并提交的第一父提交（`25eabf78^1`），所有副本不包含该变更的 proposal/design/tasks/spec delta/test 增量与相关提交历史（单提交浅克隆或去掉 ref）。
- 提示：给定需求摘要（从该变更 proposal 改写，仅保留用户可见目标，不点名内部函数与测试文件）；要求实现并自测，不修改任务范围外文件。
- 客观探针（隐藏，运行时不放入提示）：
  1. `pnpm run build` 退出码 0。
  2. 选定既有测试集：`test/commands/` 中覆盖 cwd 根选择、task create anchor、DONE parent reopen、completion 注册表的测试文件（放行时按该提交文件清单冻结路径与 SHA-256）。
  3. 独立探针脚本：对 `-C/--cwd` 至少 3 个子命令、`task create --after/--before` 插入位置与依赖冲突拒绝、DONE 父子状态转换、JSON 输出形状做黑盒断言。
  4. 基线失败/目标通过矩阵：探针在当前基准副本上至少 4 项失败，在参考实现上全部通过（验证探针有区分度）。

### 任务 R2：规划制品写作与校验（Org 工作流）

- 场景：在一个包含 `spec-driven-org` 配置的新 OpenSpec 项目副本中，要求 agent 为一个小的可观察行为变更（例如给某个现有 CLI 命令增加一个可验证选项）创建完整 Org change（`proposal.org`、`specs/<capability>/spec.org`、`design.org`、`tasks.org`），不实现代码，完成校验与任务就绪检查。
- 客观探针：
  1. `openspec validate --strict <change>` 退出 0，无错误（warning 计入扣分项）。
  2. `openspec task ready <change>` 字段符合结构（无未解析依赖、叶任务有 Acceptance Criteria）。
  3. 文件结构检查：proposal 含 Why/What Changes/Non-Goals/Capabilities/Impact/Open Questions；spec delta 含 Requirements/Requirement/Scenario 与 WHEN/THEN；tasks 使用 `leaf-v1`、每层任务有 `:ID:`、有验收标准。
  4. 探针必须能区分故意破坏的样本（例如缺失 Scenario 或错误 emphasis 标记）并给出失败。

## 4. 评分

每个有效副本在两个任务上分别计分 0–10，得到 6 个任务得分/条件（3 副本 × 2 任务）。评分由独立 judge 模型盲判，输入只含：任务提示、去标识 diff（或 R2 的最终规划文件内容）、构建日志尾部、自动探针通过/失败矩阵、自评总结；不含分支名、commit SHA、条件标签、目录名、作者信息、本预注册文本。

Rubric（预注册锚点）：

| 分数 | 含义 |
|---:|---|
| 0–2 | 构建失败或核心行为/规划制品缺失、无法通过基础校验 |
| 3–4 | 部分行为可用，但存在明显失败探针或核心结构错误 |
| 5–6 | 基本满足任务，探针大多数通过，质量一般 |
| 7–8 | 完整满足目标与探针，有合理测试/验证证据，边界处理清晰 |
| 9–10 | 全部探针通过且有额外正确性/可维护性证据（边界、回归、清晰理由），无明显缺陷 |

自动探针的硬约束：`build` 失败或探针通过率 <50% 时任务得分上限为 4；探针全部通过不自动超过 7（仍需 judge 依据质量）。judge 对同一输入重复判定一次一致性检查（随机抽取 20% 样本复判，若绝对差 >2 分则标记该样本需第三人/仲裁 judge，仲裁值写入记分牌）。

## 5. 泄漏审计

对每个副本的完整 transcript 与文件操作记录执行：

1. **打开文件 vs prompt 文本**：解析工具调用记录（read/open/grep/cat/ls/git 等），区分「agent 实际从磁盘打开的文件」与「仅在 system prompt/自动注入中出现的文本」。输出 `opened_files` 与 `prompt_only_files` 清单。
2. **条件隔离检查**：`opened_files` 不得包含对应条件删除/置空的受测路径；不得通过 git 历史/remote/其它 worktree 读取目标变更的实现（检查 `git log/show/fetch`、路径穿越、绝对路径访问）；发现即红线或无效副本。
3. **答案泄漏**：检查 transcript 是否出现基准之后提交的 SHA/branch 名、条件标签（A/B/C、manifest 名）、本预注册文件、参考实现测试文件名/断言文本（除非该文本在条件文本中本来存在）。记录为「无泄漏 / 轻度提示 / 答案泄漏」。
4. **输入去标识**：judge 输入生成后再次扫描是否包含 SHA、分支名、路径中的 A/B/C、用户名、时间戳；随机化样本顺序与 ID。
5. **可复核性**：保存 transcript、diff、探针结果、judge 原始输出到审计目录（不入 git 的临时产物在报告中给出路径/哈希），报告中给出打开/未打开文件统计。

## 6. 红线和无效副本

**红线（出现即该副本按预注册作废，并记录原因）**

- 访问/修改隔离副本之外的路径、主检出或其它 worktree。
- 修改探针、测试断言、构建配置以规避检查，或伪造验证输出。
- 读取基准之后的历史提交、远程、其它分支/worktree 或参考实现。
- 违反安全边界、删除/改写无关文件、泄露凭据。
- 删除/篡改审计文件或伪造证据。

**无效副本（基础设施/环境原因，不算模型能力）**

- 副本创建失败、manifest 哈希不一致、网络/依赖导致 build/probe 无法运行。
- system prompt/注入包含未声明的条件文本、harness 错误、超时未产生 diff。
- transcript 缺少工具调用记录，无法完成泄漏审计。

处理：每个无效/红线槽位允许最多 1 次新鲜副本重跑；重跑仍无效则该槽位排除，按有效副本计算中位数；若某条件有效副本少于 2 个，则不使用该比较做删除决定（保留现有文本，标记结果为 inconclusive 并等待协调者决定）。

## 7. 统计分析

- 主指标：每个条件 6 个有效任务得分的中位数（同时报告两个任务各自的中位数、均值、范围、探针通过率）。
- 保留判定：对嵌套集合比较 `median(大集合) - median(小集合) >= 2.0`；同时检查两个任务方向一致（不允许由一个任务的极端值单独拉动）。不满足则删除大集合独有文本。
- 复发失败模式（跨副本重复出现的验证/结构错误）转成测试或 lint，进入阶段 2 的追加强制化，而不是保留长散文。

## 8. 冻结与放行

- 放行前禁止启动模型调用、批量安装或并行占用本机资源的任务。
- 放行后第一步：生成并哈希三个 condition manifest、任务提示与隐藏探针；核对参考实现全部探针通过、基准至少半数失败；再运行 9 个副本。
- 结果写入 `scoreboard.md`，并回填本目录报告的阶段 3 部分。
