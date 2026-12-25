# Intent: wa-diff — macOS Multi-Project and Worktree Code Review Workbench

Type: Project
Status: Approved
Owner: lim (local macOS developer and sole decision owner)
Parent: Not applicable (standalone personal macOS product)
Last updated: 2026-12-25

## Purpose and Trigger

在并行使用多个 AI Coding Agents 与同时维护多个本地代码仓库的日常研发中，代码审阅（Code Review）已成为高频核心瓶颈。当前使用的 GitHub Desktop 4.0.1 只能一次查看单个仓库的单个 Worktree，功能过于单一，无法全局一览所有项目与 Worktree 的改动，也缺少深度审阅所需的 Diff 上下文、审阅进度与批注闭环。现在需要构建一款面向 macOS 的轻快本地独立应用 `wa-diff`，以「多项目与多 Worktree Diff 全景一览 + 深度 Code Review + 日常本地 Git 操作」为核心，替代 GitHub Desktop 成为主力审阅与提交工作台。

## Target Users and Stakeholders

- **主要用户与唯一决策者（Owner / Approver / Operator）**：`lim`（macOS 本机开发者与代码审阅者），日常同时处理约 5–30 个本地 Git 仓库及多个并发 Worktree，既审阅 AI Coding Agents 的并行改动，也进行日常多仓库自查与代码审阅。
- **间接交互对象（下游消费者）**：接收由 `wa-diff` 导出之结构化 Markdown 批注反馈的 AI Coding Agents 或协作同事，以及接收标准 Git Commit / Push 产出的远端代码仓库。
- **不在 v1 范围内的干系人**：无外部付费客户、无企业管理员或多租户团队权限角色。

## Current State and Evidence

- **本机已验证事实（2026-12-25）**：
  - 本机环境为 macOS 26.5.1（arm64 / Apple Silicon），Apple Git 2.50.1；已安装 GitHub Desktop 4.0.1（`com.github.GitHubClient`）、Orca 1.4.311、IntelliJ IDEA、OpenIDEA 0.1.62、Visual Studio Code 与 GitX。
- **用户实测基线与痛点证据**：
  - 决策者日常在约 5–30 个本地仓库与多个并发 Worktree 之间切换，同时承担 AI Agent 并发产出审阅与日常多仓研发。
  - 在需求澄清会话中检视了用户提供的本机 GitHub Desktop 4.0.1 截图（为避免将私人工作区界面提交进版本库，截图未纳入仓库文件）：在仓库 `influencer-outreach` / Worktree `influencer-outreach` / 分支 `main` 视图下，顶部工具栏强制串行下拉切换单一 Repository 与单一 Worktree；左侧仅有平铺的 `Changes` 与线性 `History` 列表，左下角常驻 Commit 表单占据约三分之一侧边栏高度；右侧仅展示单文件局部 Diff，缺少跨仓/跨 Worktree 全局视角、目录树、多文件合并审阅、已读进度、行内批注、分支拓扑图、任意双 Ref 对比以及 Blame/历史溯源。
- **竞品与同类工具调研证据（调研摘要）**：
  - **stablyai/orca** 与 **pingdotgg/t3code** 提供了合并 Diff、多视角 Source Picker 与行内批注回流机制，但二者均重度绑定 Agent 终端/对话会话，并非面向本机全量仓库的轻量独立 Git Review 中枢。
  - **IntelliJ IDEA / OpenIDEA** 具备顶尖的 Multi-Root Diff、词级高亮、内联编辑与 Blame 体验，但启动重、常驻内存高、按项目窗口隔离且需完整索引，不适合作为跨 5–30 个散落仓库的全局审阅雷达。
  - **VS Code + GitLens** 擅长 Commit Graph、Worktree Scoping 与 File/Line History，但寄生在多窗口编辑器内且缺少面向 Review 的跨项目聚合与批注导出流。

## Desired Outcome

让决策者在 macOS 上拥有一个随时常驻、轻快顺手的本地 Code Review 与 Git 工作台，在日常研发与 AI 协作中彻底替代 GitHub Desktop：

1. **多项目与多 Worktree 一览无余**：打开即可在一屏内看清本机全部纳管仓库与关联 Worktree 的活跃改动、分支、增删规模与领先/落后状态，无需逐仓逐 Worktree 手动下拉切换。
2. **深度且连贯的代码审阅体验**：在同一工作台内顺滑完成工作区、分支、提交及任意两 Ref 的 Diff 审阅，结合已审阅状态追踪、跨文件行内批注导出、可视化分支拓扑、Blame/历史溯源与 Diff 内快捷微调，显著降低上下文切换成本。
3. **安全顺畅的本地 Git 闭环**：审阅后可直接完成 Hunk/行级 Stage、确认后 Discard/Revert、Stash、Commit/Amend、安全推送以及分支与 Worktree 管理，同时与外部并行工作的 AI Agents 和 IDE 和平共存、互不破坏。

## Scope

v1 正式纳入以下 8 项必须交付的核心用户能力（均已由决策者明确确认为 v1 必需范围）：

1. **多项目与多 Worktree 全景一览（核心能力）**：支持配置扫描根目录或手动纳管 5–30 个本地 Git 仓库，自动发现所有主工作区与关联 Worktree；一屏聚合展示各仓库/Worktree 的当前分支、变更文件数、增删行数、Ahead/Behind 及脏状态过滤；实时感知外部 AI Agent、IDE 或终端引起的文件与 Git 引用变化；支持在统一视图内跨项目/跨 Worktree 浏览和切换 Diff。
2. **审阅级 Diff 查看器**：支持多视角切换（Uncommitted 工作区改动、Branch vs Base 整条分支增量、单次或区间 Commit、任意两个 Branch/Tag/Commit 对比）；支持可折叠目录树 + 多文件合并连续滚动及单文件聚焦模式；支持 Split / Unified 双视图、语法高亮、词级差异高亮、折叠未改动上下文、空白符与自动换行切换、键盘快速跳转差异块与文件，以及大文件/二进制文件的安全降级展示。
3. **已审阅（Viewed）进度追踪**：支持按文件勾选「已审阅」并展示全局/单仓审阅进度；本地持久化已审阅状态；当已审阅文件被外部工具或用户再次修改导致 Diff 内容变化时，自动取消已审阅状态并标示「需重审」，未变更文件的已审阅状态保持不变。
4. **行内/选区批注与结构化导出**：支持在 Diff 的单行或多行范围添加审阅批注，支持跨文件与跨仓库累计管理待处理批注；支持一键汇总导出或复制为结构化 Markdown（包含仓库/Worktree、文件路径、行号范围、代码片段上下文与审阅意见），可直接贴回给 AI Coding Agent 或协作同事。
5. **日常本地 Git 操作与冲突交接（务实安全边界）**：
   - 支持行级与 Hunk 级 Stage / Unstage。
   - 支持带显式二次确认的丢弃未提交改动（Discard 工作区改动）与回滚历史提交（`git revert`）。
   - 支持 Stash 暂存、应用/弹出（Apply / Pop）与带确认的删除（Drop）。
   - 支持 Commit（含 Amend）以及复用本机 Git 凭证的 Fetch / Pull / Push；针对 Amend 等场景支持显式强确认且展示影响范围的安全强推（`git push --force-with-lease`）。
   - 支持 Branch 创建/切换/删除，以及 Worktree 创建/切换/打开/安全删除。
   - 当 `Pull`、`git revert` 或 `Stash apply/pop` 触发合并冲突时，清晰识别并高亮冲突文件状态，暂停不安全的后续写操作，并提供一键跳转外部 IDE/终端完成冲突解决；同时支持任意文件一键在外部编辑器（如 IDEA / OpenIDEA / VS Code）、Finder 或终端中打开并定位。
6. **可视化分支拓扑图（Commit Graph）**：提供清晰的本地与远端分支拓扑连线图、提交详情面板，以及按分支、作者、提交信息、文件路径和 Worktree 作用域进行筛选搜索的能力。
7. **Git Blame 与单文件/单行历史溯源**：在 Diff 或文件查看过程中按需查看每行代码的 Git Blame 归属，并下钻查看单文件历史与选中行区间历史演变，辅助判断代码修改背景。
8. **Diff 视图内直接内联编辑代码**：针对工作区可写文件，支持在 Diff 视图内直接进行小幅代码修改与保存（如修拼写、删调试语句；Split 与 Unified 视图中的具体编辑交互留待 `spec.md` 设计），保存前检测磁盘外部变更以防止静默覆盖并发写入。

## Non-Goals and Must Remain Unchanged

以下排除边界与保留契约已于 2026-12-25 获决策者显式确认：

- **Non-goal（不做内嵌 AI Agent 运行时）**：v1 不内置 AI Agent 对话界面、模型调用或终端 Agent 编排器（保持工具轻量聚焦，不重做 Orca / T3 Code）。
- **Non-goal（不做远端 PR/CI 平台集成）**：v1 不接入 GitHub / GitLab / Bitbucket 远端 API 拉取 PR、同步远端审阅评论或展示远端 CI 检查状态。
- **Non-goal（不做内置复杂历史改写与三方合并编辑器）**：v1 不内置 Git `Merge`、`Rebase`（含交互式 Rebase）、`Cherry-pick` 操作，也不内置应用内三方合并冲突解决器；遇到合并冲突时负责清晰呈现并交接至外部 IDE 或终端。
- **Non-goal（不做全功能 IDE）**：v1 不提供语言服务器（LSP）智能补全、跨项目重构、编译构建或断点调试；重度编码通过一键跳转外部编辑器完成。
- **Non-goal（不做跨平台与云端化）**：v1 仅支持 macOS；不提供 Windows/Linux 版本，不做用户账号体系、云端同步或远程服务后端。
- **Non-goal（不做超大规模仓群特化）**：v1 性能保障面向 5–30 个常规中小型本地仓库与多 Worktree 并发场景，不针对 50 个以上超大规模仓群或数十 GB 级巨型 Monorepo 做极限索引特化。
- **Preserve（严格保持标准 Git 兼容性与仓库目录洁净）**：目标仓库的 `.git` 对象库、引用、Worktree 链接、Hooks、`.gitignore` 以及用户本机 Git 配置与 SSH/Keychain 凭证机制必须 100% 保持标准兼容；「已审阅状态（Viewed）」与「行内批注」等审阅元数据仅存储在 `wa-diff` 本机独立应用数据目录中，严禁向目标代码仓库目录内写入任何私有元数据文件。
- **Preserve（零静默破坏、安全失败与并发共存）**：严禁静默丢弃未提交改动、静默覆盖外部 Agent/IDE 并发写入的磁盘文件或静默改写已推送历史；所有高风险写操作（Discard 未提交改动、`git revert`、Stash Drop、删除分支/Worktree、`--force-with-lease` 强推）必须经用户显式确认；当 Git Hooks（如 `pre-commit`、`commit-msg`、`pre-push`）拒绝操作时，必须完整展示失败输出并保留用户的暂存区状态与提交信息草稿；必须与外部终端 `git`、AI Agents、IDEA/OpenIDEA、VS Code 并发安全共存。
- **Preserve（本地数据隐私边界）**：全部源代码、Diff 内容、审阅批注与已读状态仅保存在本机，不得向外部服务器上传代码、路径或遥测数据。

## Success Measures

以下可观测行为与量化阈值共同证明 v1 达成目标：

1. **GitHub Desktop 替代验证（核心实效检验）**：在连续 14 天的真实日常多项目与 AI 协作开发中，决策者能够完全在 `wa-diff` 内完成全部多项目/Worktree 巡检、审阅、批注导出与日常 Stage/Commit/Stash/Push/Worktree 操作，不再需要打开 GitHub Desktop。
2. **多项目与多 Worktree 实时全景与轻量化性能验证**：纳管 5–30 个常规本地仓库（含至少 3 个并发活跃 Worktree）时，冷启动至可交互全局概览 ≤ 2 秒；外部 AI Agent 在任意仓库/Worktree 写入文件或提交后，界面增量刷新 ≤ 2 秒；空闲常驻内存 ≤ 300 MB，且滚动常规 Diff 无明显掉帧卡顿。
3. **端到端 AI Review 批注与重审闭环验证**：一次跨越至少 2 个仓库/Worktree 的审阅中，用户可勾选部分文件为「已审阅」、在多处代码行添加批注并一键导出结构化 Markdown 给 AI 修改；当 AI 再次改动其中某已审阅文件后，`wa-diff` 自动将该文件重置为「需重审」，且未受影响文件的「已审阅」状态与原有批注不丢失。
4. **深度上下文与内联微调闭环验证**：在无需切出应用的前提下，用户能够对任意两个 Branch/Commit 发起 Diff 对比、在 Commit Graph 中定位目标提交、查看目标变更块的 Blame 与单文件/单行历史，并在 Diff 视图内完成一处安全内联修改（模拟外部并发改写同一文件时，保存操作能准确拦截并提示冲突而非静默覆盖）。
5. **并发安全、高风险操作与失败恢复验证**：在外部终端或 AI Agent 并发读写同一仓库的条件下，执行 Hunk/行级 Stage、Commit/Amend、Stash、带强确认的 Discard/`git revert`/`--force-with-lease` 以及 Worktree 管理，均不产生 `.git` 损坏或静默丢稿；模拟 `.git/index.lock` 锁冲突、Git Hook 拒绝提交以及 `Pull`/`revert`/`Stash pop` 合并冲突时，均能准确提示错误详情、保护暂存区与提交草稿，并支持安全重试或一键交接外部 IDE/终端。

## Constraints and Guardrails

- **运行平台**：仅面向 macOS 本地桌面环境（基线已验证为 macOS 26.5.1 Apple Silicon / arm64；最低支持的 macOS 版本与是否兼顾 Intel 架构留待 `spec.md` 确认）。
- **纯本地安全与隐私护栏**：零云端依赖、零遥测上报、零源码外传；除用户主动触发的 Git Fetch/Pull/Push（复用本机既有 Git/SSH/Keychain 凭证）外，不发起任何外部网络请求；不落盘或明文日志记录任何 Git 凭证/密钥。
- **轻量化与并发性能护栏**：在 5–30 个常规本地仓库与多 Worktree 并发条件下，必须满足冷启动 ≤ 2 秒、外部变动增量刷新 ≤ 2 秒、空闲常驻内存 ≤ 300 MB 的体验基线；文件监听与扫描必须尊重 `.gitignore` 并排除构建产物目录（如 `node_modules`、编译缓存），对超大文件与二进制文件做安全截断/降级。
- **破坏性操作与失败保护护栏**：Discard 未提交改动、`git revert`、Stash Drop、删除分支、删除 Worktree（尤其存在未提交或未合并改动时）与 `--force-with-lease` 强推必须具备显式二次确认与影响范围预览；严禁提供无保护的裸 `--force` 强推；Diff 内联编辑保存前必须校验磁盘内容一致性；Git Hook 拒绝与合并冲突必须安全失败并保留用户上下文。
- **意图与实现解耦**：具体技术栈选型（如原生 Swift/AppKit vs Rust vs Tauri vs Electron、Git 底层调用方案、Diff 渲染引擎与本地存储选型）不作为本阶段硬约束，统一延后至 `spec.md` 依据上述量化性能与 macOS 体验护栏评估拍板。

## Dependencies

- **本机 Git 工具链与仓库规范**：依赖宿主 macOS 已安装的 Git CLI（当前环境实测为 Apple Git 2.50.1）及标准本地 Git 仓库与 `git worktree` 目录结构。
- **操作系统与凭证环境**：依赖 macOS 文件系统事件监听机制以及用户本机既有 Git 认证配置（SSH Agent、macOS Keychain Credential Helper）支持 Fetch/Pull/Push。
- **外部编辑与终端工具**：依赖本机已安装的外部 IDE/编辑器（如 IntelliJ IDEA、OpenIDEA、VS Code）及 Finder/Terminal 以支撑「在外部工具中打开」与合并冲突交接能力。
- **下游流程前置**：`intent.md` 获决策者显式批准后，方可进入 `spec.md`（技术架构、基准验证与交互设计）与 `plan.md`（实施拆解与验证计划）。

## Assumptions

- **A1（常规仓库体量假设）**：本机纳管的 5–30 个仓库均为常规中小型本地 Git 仓库（含若干关联 Worktree），不包含数十 GB 级超巨型 Monorepo 或百万级未忽略文件。验证方式：在 `spec.md` 阶段使用本机真实工作目录进行扫描耗时、增量刷新与内存占用基准测试。
- **A2（单机本机应用假设）**：v1 仅部署运行在决策者本机 macOS 环境中，无需跨设备同步审阅批注/已读状态，也无需面向陌生外部用户的安装引导与自动更新分发体系。验证方式：若未来产生团队或公开分发需求，另立后续演进 Ticket。

## Risks and Failure Consequences

- **轻量化目标不达标风险（含止损/重选型触发器）**：若所选桌面技术栈或 Git 轮询/监听方案在 5–30 个仓库下无法达到冷启动 ≤ 2 秒、增量刷新 ≤ 2 秒、空闲内存 ≤ 300 MB，产品将沦为又一个笨重工具而失去替代 GitHub Desktop 与区分 IDEA 的核心价值。应对与止损触发器：在 `spec.md` 阶段先跑原型基准验证；若实测无法满足上述阈值，必须触发架构重选型或由决策者重评估范围，不得带病推进全量开发。
- **范围体量与打磨深度风险**：v1 包含 8 项实质性核心能力，若缺乏合理实施顺序与质量门禁，可能导致核心「多项目/Worktree Diff 一览」体验被次要功能拖慢。应对与止损触发器：在 `plan.md` 合理组织增量可验证的实施路径并优先保障主路径体验；若实施过程中发现某项能力严重危及核心稳定性或维护成本，主动提请决策者评审调整，不静默缩水或带缺陷交付。
- **并发文件读写、锁冲突与 Hook/冲突失败风险**：多个 AI Agent 和 IDE 同时改文件与执行 Git 命令时，可能触发 `.git/index.lock` 竞争、缓存失同步、Git Hook 拒绝提交或 `Pull`/`revert`/`Stash pop` 合并冲突；处理不当会导致陈旧 Diff、丢失提交草稿或半残状态。应对策略：只读查询尽量避免持有索引锁；写操作支持锁冲突检测与安全重试；Hook 失败完整透出输出并保留暂存区与提交草稿；冲突状态即刻清晰标示并安全交接外部 IDE/终端。
- **本地写操作导致数据丢失风险（含安全止损线）**：Discard 未提交改动、Worktree 删除、`--force-with-lease` 或 Diff 内联编辑若存在补丁计算缺陷或竞态覆盖，可能直接损失未提交工作成果。应对与止损触发器：强制二次确认与脏状态拦截、保存前磁盘指纹校验与自动化回归测试；若在日常自用前无法通过并发写与冲突保护验证以保证零静默丢稿，必须暂停上线自用并优先修复。
- **多仓文件监听与大 Diff 性能退化风险**：同时监听 5–30 个仓库及其 Worktree（尤其在构建或 AI 批量改代码瞬间）可能引发 CPU 飙升、耗电或 Diff 视图卡顿。应对策略：严格排除忽略目录与构建缓存、事件防抖合并、Diff 懒加载与超大/二进制文件安全截断。

## Open Questions

- **非阻塞（留待 `spec.md` 决策）**：最低支持的 macOS 版本以及是否需要兼容 Intel Mac（当前本机为 macOS 26.5.1 arm64）。负责人：`lim`；目标决策点：Specification 阶段。
- **非阻塞（留待 `spec.md` 决策）**：批注导出为 Markdown 给 AI Agent 时偏好的模板格式，以及一键跳转外部编辑器的默认优先级清单（如 IntelliJ IDEA、OpenIDEA、VS Code、Cursor 等）。负责人：`lim`；目标决策点：Specification 阶段。
- **非阻塞（留待 `spec.md` 决策）**：`wa-diff` 技术栈选型（在满足冷启动 ≤ 2 秒、刷新 ≤ 2 秒、空闲内存 ≤ 300 MB 护栏下的具体桌面框架与 Diff 渲染方案）。负责人：`lim`；目标决策点：Specification 阶段。

## Human Approval

- Decision: Approved
- Approver: lim
- Approval evidence: Explicit user approval ("Approve（批准）") on 2026-12-25 for evaluated draft sha256 f62646b2f6e7551f442c6b95aa76a80ad822c17b595dfc3d359de229fe1471d9 (independent readiness-eval Round 2: 88/100, READY FOR HUMAN APPROVAL).
- Conditions or accepted risks: Accepted v1 8-capability scope-size risk with main-path priority preserved in spec.md and plan.md; carry the 5 IMPORTANT clarifications from Round 2 independent readiness evaluation into spec.md (unchanged-file browsing boundary for Blame, untracked Discard and dirty Worktree deletion semantics, 30-repo upper-bound benchmark pass bar and memory accounting, and macOS GUI env/auth inheritance plus Git submodule/LFS/network-mount assumptions).
