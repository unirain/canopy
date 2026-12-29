# Intent: wa-diff 项目树导航、提交图右侧改动与 Diff 行级提交者 (v3)

Type: Improvement
Status: Approved
Owner: lim (local macOS developer and sole decision owner)
Parent: wa-diff-ux-v2 (docs/plans/wa-diff-ux-v2/intent.md)
Last updated: 2026-12-29

## Context and Evidence

- **用户实测截图与体验反馈（2026-12-29）**：`lim` 实测刚刚安装交付的 `wa-diff-ux-v2`（`/Applications/wa-diff.app`，构建清单记录主程序 SHA-256 `71919359…`，仓库基线 `main@a9634f1`）并附真实界面截图（含 `fbr-env-project` 及拥有 2 个 Worktree 的 `sdlc-tickets`），指出三项高频日常痛点与产品改进方向：
  1. 左侧不必单独设立「待处理」入口——许多日常场景并无未提交改动，只是想浏览仓库或查看提交图；截图中同一仓库 `sdlc-tickets` 的两个 Worktree（`master` 与 `218fd3a`）被拍平拆成两条独立行，更期望左侧按「项目树 → 各个 Worktree」层级展示。
  2. 提交图（Commit Graph）中点选任意 Commit 后，应直接在右侧拉出该提交的改动详情，符合主流 Git 客户端与 IDE 的连续历史审阅习惯，而不是跳离提交图。
  3. Commit Detail 的 Diff 视图中需要支持展示每行代码的提交者（类似 IntelliJ IDEA 的 Git Blame 标注栏），方便审阅改动与上下文时即时溯源。
- **代码库实证基线（2026-12-29 实查 `main@a9634f1`）**：
  - `src/features/radar/RadarSidebar.tsx`、`src/features/radar/radarStore.ts`、`src/features/radar/IntakeConfirmSheet.tsx` 与 `src/App.tsx`：应用启动默认落点为 `mode = 'all_dirty'`（待审改动收件箱）；侧边栏顶部常驻「待审改动 (`radar-all-dirty-btn`)」及「待处理 / 全部 (`radar-segment`)」两段筛选；`buildRadarRows` 将同一仓库的所有 Worktree 拍平渲染为独立行并重复展示 `repoName`；多仓库批量导入（`IntakeConfirmSheet.tsx:140-142`、`radarStore.ts:386-399`）与失联草稿恢复条（`src/App.tsx:189` 的「返回收件箱」）均硬连接到收件箱落点；非本地卷 Worktree 行尾部保留手动刷新图标按钮（`RadarSidebar.tsx:94-96`）。
  - `src/features/graph/CommitGraphView.tsx`：选中提交仅更新顶部一条紧凑摘要栏（`graph-selected-summary`），点击「查看此次提交 Diff」或双击/回车通过 `onSelectCommit` 直接离开提交图切入主 Diff 视图（`mode = 'diff'`、`scope = commit`），每次翻阅历史提交都会打断提交图浏览位置。
  - `src-tauri/src/commands/blame_history.rs`、`src-tauri/src/git/blame.rs`、`src/features/diff/DiffWorkbench.tsx`、`src/features/diff/FileActions.tsx` 与 `src/features/files-blame/FilesBlameSlot.tsx`：Rust 后端已具备支持可选 `rev` 参数的 `get_file_blame(worktree_path, file_path, rev)` 接口（经 `GIT_OPTIONAL_LOCKS=0`、`GitExecutor` 最大 6 路读并发及 `SEC-002` 路径校验，返回每行的 `lineNumber`、`sha`、`shortSha`、`author`、`timestamp`、`summary`、`isUncommitted`）。但当前前端仅有两处独立单文件 Blame 入口：`⌘P` 仓库文件浏览页与主 Diff 文件卡片上的 `Blame` 按钮（`FileActions.tsx:47`），后者打开的是独立右侧抽屉 `diff-blame-drawer`（`DiffWorkbench.tsx:1043-1045, 1141-1186`），且 `FilesBlameSlot.tsx:216` 硬编码 `rev: null`（仅查工作区当前文件，不支持历史 Commit 与旧/新双侧 Diff 行内对照）。
  - `src/features/review/NotesDrawer.tsx` 与 `src/features/review/reviewStore.ts`：`NotesScopeFilter`（`reviewStore.ts:15`）已支持在任意 Worktree 视图内切换 `'current_worktree'` 与 `'all'`（界面文案「全部仓库」，`NotesDrawer.tsx:333`）查看并导出跨仓库审阅批注，不依赖「待审改动」收件箱页面。
- **唯一决策者产品拍板（2026-12-29）**：`lim` 已明确确认全部 7 项产品边界决策：
  1. 彻底移除「待审改动」收件箱与「待处理 / 全部」分段切换，左侧只保留「项目树 → Worktree」，在搜索栏旁提供一个默认关闭的轻量「仅看有改动」过滤图标。
  2. 项目树统一采用「项目父节点 → Worktree 子节点」两级展示（无论仓库含 1 个还是多个 Worktree，结构统一，不再重复展示仓库名）。
  3. 项目树默认按项目名字母序排列（同项目下主 Worktree 置顶，其余 Worktree 按字母序）；开启「仅看有改动」过滤图标时按冲突 → 磁盘缺失 → 有改动/批注 → 待推送优先级置顶排序；非本地卷 Worktree 尾部手动刷新按钮保留；父目录批量导入多仓库后默认自动选中首个有改动（若均干净则首个可用）的 Worktree；内联编辑草稿对应的 Worktree 失联时，恢复条改为引导切换至其他可用 Worktree（无可用 Worktree 时进入恢复引导态）。
  4. 提交图采用可拖拽调宽的左右两栏主从结构（左：提交图 DAG；右：上区为 Commit 元信息与变更文件列表，下区为 Diff 预览），支持一键全屏展开至主 Diff 工作台。
  5. 提交图右侧面板保持**纯只读预览**职责（展示完整提交信息、文件清单、带行级 Blame 的 Diff、Revert 与复制 SHA）；选中 `WIP（待提交）` 节点时同样为只读预览未提交改动，需执行 Stage / Discard / 批注 / 内联编辑 / Commit 时通过一键「展开到改动页」切换回主工作台处理。
  6. Diff 行级提交者（IDEA 风格 Blame 标注列）在提交图右侧 Diff 与主 Diff 工作台统一支持，Commit Detail 默认开启并记住用户开关偏好。
  7. 在主 Diff 工作台中，以新的内联每行 Blame 标注列替代文件卡片上原有的旧侧滑 Blame 抽屉按钮（`file-blame-btn-*` / `diff-blame-drawer`），避免两套 Blame 交互入口重复；`⌘P` 仓库文件视图中的全文件 Blame 与单文件/单行历史能力完整保留。
- **对上游 `wa-diff-ux-v2` 已批准决策的显式取代**：经决策者 `lim` 明确指示，本次改进显式调整/取代 `wa-diff-ux-v2/spec.md` 中与收件箱及扁平侧栏相关的三项决策：（a）取代 `DEC-001` 中关于「待审改动收件箱操作边界」的条款（单 Worktree 单行 5 锚点顶栏与外部编辑器一键打开完整保留）；（b）取代 `DEC-002` 中「待处理 / 全部」两段筛选与默认扁平列表（明确保留非本地卷尾部手动刷新按钮，并将 `BR-004` 关注优先级排序收束为「仅看有改动」激活态排序规则）；（c）取代 `DEC-004` 中「默认启动进入待审改动收件箱」的条款（左下角嵌入式 Commit 框与右侧唯一 `NotesDrawer` 完整保留）。`DEC-003`（原生 Finder / 拖放添加与 `SEC-001`/`SEC-002` 加固）与 `DEC-005`（中文文案 + 29 个标准 Git 术语）全部保持不变。

## Affected Users or System Area

- **主要受影响用户与唯一决策者**：`lim`（macOS Apple Silicon 本机开发者，日常在 5–30 个本地 Git 仓库及多个并发 Worktree 之间执行代码审阅、提交历史追踪与代码溯源）。
- **受影响系统区域**：应用启动默认落点与导航模式（`src/App.tsx` 与原生菜单项）、左侧项目树与 Worktree 边栏（`RadarSidebar` / `radarStore`）、多仓库导入后导航（`IntakeConfirmSheet`）、失联草稿恢复条、提交图视图与新增右侧 Commit 详情/Diff 只读面板（`CommitGraphView`）、主 Diff 工作台与提交图 Diff 的行级 Blame 标注展示层（并替换主 Diff 卡片上的旧 `diff-blame-drawer` 入口）以及本地 UI 偏好存储。
- **不受影响的干系人**：无外部用户、团队协作角色或远端服务。

## Current Experience and Baseline

在当前已交付的 `wa-diff-ux-v2`（`main@a9634f1`，`/Applications/wa-diff.app`）中，日常浏览与历史审阅存在三处明显基线短板：

- **导航与启动基线**：已纳管仓库但均无未提交改动时，启动默认落在空的「待审改动收件箱」；左侧默认停在「待处理」分页并显示「暂无待处理事项」，要查看某仓库的提交图必须先点「全部」再点击目标项；拥有多个 Worktree 的项目（如 `sdlc-tickets` 的 `master` 与 `218fd3a`）在扁平列表中拆成多条重复显示仓库名的独立项。
- **提交图浏览基线**：在提交图点选任意 Commit 仅更新顶部单行摘要，无法看到变更文件清单与 Diff；点击「查看此次提交 Diff」会直接退出提交图切入「改动」页，连续审阅多个历史提交时需反复在两个视图间切换并丢失提交图上下文。
- **Diff 行级溯源基线**：提交图内无行级 Blame；主 Diff 视图虽在文件卡片头部提供旧 `Blame` 按钮打开右侧独立 `diff-blame-drawer`（`FilesBlameSlot mode="blame_drawer"`），但该抽屉硬编码 `rev: null` 仅展示当前工作区单文件文本、与 Diff 双侧改动行分离且无法查看任意历史 Commit 及其父提交的每行提交者。
- **性能与测试实测基线（测量条件：5 轮独立进程、30 个本地 APFS Git 仓库 / 34 个 Worktree / 10 个脏仓、macOS 26.5.1 Apple Silicon、`1280×800` Retina、`timer_display_asleep` 滚动采样）**：
  - 发布候选实测（`docs/plans/wa-diff-ux-v2/rollout-checklist.md:27-33`）：冷启动 p50/p95 `599 / 663 ms`（上限 ≤ 2000 ms）、外部编辑刷新 p50/p95 `337 / 349 ms`（上限 ≤ 2000 ms）、静置 500 行峰值 `145.13 MB` Rust / `210.46 MB` footprint（上限 ≤ 300 MB）、2000 行滚动最长单帧 `2.0 ms`（上限 ≤ 100 ms）、30 仓库发现 p95 `0.541 ms`（上限 ≤ 1500 ms）。
  - 独立 Stage 2 只读审计复测（`.codex/tickets/reviews/wa-diff-ux-v2-check-848ffe01.md:23-38`）：冷启动 p50/p95 `598 / 714 ms`、外部刷新 p50/p95 `344 / 347 ms`、静置 500 行峰值 `150.64 MB` Rust / `204.66 MB` footprint、2000 行滚动最长单帧 `2.0 ms`、30 仓库发现 p95 `1.139 ms`（外环测试 `0.4545 ms`）；自动化测试基线为 142 Rust + 73 前端 + 43 WebKit E2E + 14 生产预览安全回归全通过。

## Problem or Limitation

1. **“待处理”前置门槛与扁平列表增加认知和操作成本**：日常存在大量“工作区干净、只想看提交图或切分支”的场景，强制先经过「待审改动」收件箱与「待处理 / 全部」分页造成多余点击；扁平化的 Worktree 行割裂了「项目 → 多个 Worktree」的自然归属结构。
2. **提交图无法原地查看改动导致历史审阅割裂**：点选 Commit 不能在右侧即时拉出变更文件与 Diff，迫使用户在「提交图」与「改动」两个互斥视图间往返切换，打断历史排查心流。
3. **Diff 内缺少行级双侧提交者标注**：旧侧滑 `diff-blame-drawer` 独立于 Diff 文本之外且仅支持工作区版本（`rev: null`），在审阅 Commit Detail 或常规 Diff 时，无法像 IntelliJ IDEA 那样直接在每行代码旁对照看到新旧双侧的提交者、时间与来源提交。

## Desired Improvement

在保留 `wa-diff-ux-v2` 简洁视觉、安全护栏与性能基线的前提下，围绕“直达项目树、原地只读预览提交改动、Diff 内行级双侧溯源”完成三项体验升级：

1. **统一「项目树 → Worktree」主导航与直达落点**：彻底移除「待审改动」收件箱与「待处理 / 全部」分段切换；有已纳管仓库时，启动直接打开上次选中的可用 Worktree（若不可用则落到项目树首个可用 Worktree）；左侧统一以可折叠两级「项目父节点（展示项目名与聚合状态提示）→ Worktree 子节点（展示分支/短 SHA、改动数、ahead/behind、批注、冲突标记及非本地卷手动刷新按钮）」呈现；搜索框旁提供默认关闭的轻量「仅看有改动」过滤图标，默认态按项目名字母序（主 Worktree 置顶）、过滤激活态按关注优先级（冲突 → 缺失 → 改动/批注 → 待推送）排序。
2. **提交图左右两栏主从分栏即时只读预览改动**：提交图升级为可拖拽调节宽度的左右两栏——左栏保留虚拟化 DAG 与多维筛选；鼠标点击或键盘上下切换任意 Commit（含 WIP 待提交节点）时，右栏原地只读刷新该提交的详情面板（上区：提交标题与说明、作者、时间、SHA、父提交、Revert、复制 SHA、一键全屏展开按钮及变更文件列表；下区：所选文件的 Diff 预览，保留 Split/Unified 等常用视图控制），不打断左栏浏览位置；需执行 Stage / Commit / 批注 / 内联编辑时通过一键展开切入主工作台。
3. **IDEA 风格 Diff 行级提交者（Git Blame）标注列**：在提交图右侧 Commit Detail Diff 与主 Diff 工作台（覆盖全部 5 种 Diff 对比范围）统一提供每行提交者标注列，在代码行号旁紧凑展示每行的提交者、时间与新旧色标，悬停查看完整提交摘要与 SHA，并提供点击溯源至对应提交的交互；Split 视图支持旧侧与新侧双侧标注，Unified 视图按行归属显示对应侧提交者；Commit Detail 默认开启并记住用户开关偏好，同时取代主 Diff 卡片上原有的冗余侧滑 Blame 抽屉按钮（`⌘P` 仓库文件全文件 Blame 保留）。

## Scope

本次改进包含以下 4 项明确范围：

1. **左侧项目树导航与无收件箱落点改造**：
   - 彻底移除左侧「待审改动」入口、`AllDirtyAggregator` 收件箱主视图路径以及「待处理 / 全部」两段筛选控件。
   - 左侧导航重构为统一两级可折叠「项目父节点 → Worktree 子节点」树（单/多 Worktree 仓库结构统一；缺失磁盘的仓库保持原有重新定位/移除入口；非本地卷 Worktree 保留尾部手动刷新按钮）。
   - 在搜索框旁新增默认关闭的「仅看有改动」轻量过滤图标按钮，并在默认态（项目名字母序、主 Worktree 置顶）与激活态（冲突 → 缺失 → 改动/批注 → 待推送优先级排序）之间切换。
   - 明确全部原收件箱落点的替代路由：应用启动恢复上次选中的可用 Worktree 或回退至首个可用 Worktree；父目录批量导入多仓库完成后自动选中新导入的首个有改动 Worktree（均干净则首个可用 Worktree）；全部已纳管仓库均缺失磁盘时在主区域展示清晰的重新定位/添加引导态；失联草稿保护条（`src/App.tsx:189`）的恢复按钮由「返回收件箱」改为「切换到其他可用 Worktree（无可用时返回引导态）」。
2. **提交图左右主从分栏与只读 Commit 详情/Diff 面板**：
   - 将提交图升级为支持拖拽调节宽度的左右两栏主从结构：左栏保持虚拟化提交图 DAG 与多维筛选，右栏采用「上：Commit 元信息与变更文件列表 + 下：只读 Diff 预览」结构。
   - 明确只读预览边界：无论是普通 Commit 还是 `WIP（待提交）` 节点，右栏均专注于只读审阅（含行级 Blame、变更文件切换、Split/Unified 与常用视图选项、Revert、复制 SHA 及一键「展开到改动页」），不在提交图右栏内混入 Stage / Discard / 内联编辑 / Commit 写操作。
   - 支持点击或键盘导航切换提交时防异步竞态覆盖，并保持左栏滚动位置与筛选条件不变。
3. **IDEA 风格 Diff 行级提交者（Git Blame 标注列）集成**：
   - 在提交图右侧 Commit Detail Diff 与主 Diff 工作台（覆盖全部 5 种 Diff 范围：未提交改动、Branch vs Base、Commit、Range 区间、Compare Refs）统一支持每行提交者标注列，支持 Split 双侧与 Unified 单侧准确行对齐。
   - 提供紧凑作者名、时间、提交新旧色标、悬停完整提交摘要/SHA，以及点击行 Blame 溯源对应提交的入口；Commit Detail 默认开启，用户手动开关后持久化记住偏好。
   - 以新的内联行级 Blame 标注列取代主 Diff 文件卡片上的旧侧滑 `diff-blame-drawer` 按钮（`file-blame-btn-*`），保留 `⌘P` 仓库文件视图中的全文件 Blame 与单文件/单行历史能力。
   - 覆盖未提交行、新增/删除/重命名文件、根提交、合并提交、浅克隆、二进制与超大文件等边界的清晰优雅降级，绝不阻塞 Diff 首屏渲染。
4. **菜单、快捷键与一致中文化同步**：
   - 清理或合理重映射原「待审改动 (`focus_inbox` / `⌘1`)」原生菜单与快捷键入口。
   - 全部新增与改版 UI 文案、提示与属性严格遵循中文规范与既有标准 Git 术语表，确保零内部规格编号泄露。

## Non-Goals and Must Remain Unchanged

- **Non-goal（不再保留跨仓库聚合 Diff 收件箱）**：按决策者 `lim` 明确拍板彻底移除「待审改动」跨仓聚合 Diff 页面，不再另设同功能二级收件箱；跨仓状态巡检由项目树徽章与「仅看有改动」过滤承接，跨仓批注管理与 Markdown 导出继续由 `NotesDrawer` 的「全部仓库」视图（`scopeFilter = 'all'`）承接。
- **Non-goal（提交图右侧不做内联写操作或编辑）**：不在提交图右侧面板中嵌入 Stage、Discard、Commit 表单、内联编辑器或行内批注创建，所有写操作与批注均通过一键展开在主「改动」工作台完成。
- **Non-goal（不新增新 Git 写操作或外部平台集成）**：不新增 Merge、Rebase、Cherry-pick、三方合并解决器、远端 GitHub/GitLab PR/CI API、云端同步、内置 AI 运行时或非 macOS 平台。
- **Non-goal（不做自由多窗格停靠框架）**：仅在提交图主从分栏提供单条左右调宽分割线及合理上下分区，不引入任意面板停靠/拖放重排系统。
- **Preserve（保留 `wa-diff-ux-v2` 全部核心工作台能力）**：原生 Finder 与拖放添加仓库、单行 5 锚点顶栏、左下角嵌入式 Commit 框与右侧唯一 `NotesDrawer`（含 `scopeFilter = 'all'`「全部仓库」跨仓批注查看与 Markdown 导出）、全部 5 种 Diff 对比范围、已审阅进度与外部改动自动重置「需重审」、内联编辑与保存冲突拦截、Hunk/行级 Stage、就地 Discard（未跟踪走废纸篓）、Revert、Stash、Branch/Worktree 管理、冲突横幅与外部编辑器交接、非本地卷手动刷新按钮、独立偏好设置（`⌘,`）、诊断日志（`⌘⌥D`）、`⌘P` 仓库文件树与全文件 Blame / 单文件及单行历史均必须完整可达。
- **Preserve（数据兼容、安全与隐私护栏不变）**：SQLite `wa-diff.db` 既有 5 表结构与用户本地数据零迁移破坏、升级后零丢失；目标仓库零私有文件写入；纯本地零遥测与严格 CSP 不放宽；`SEC-002` 已注册路径作用域与 Ref 校验（含 `get_file_blame`）保持严格执行；全部高危写操作二次确认与禁裸 `--force` 规则保持不变。
- **Preserve（性能与内存预算不退化）**：在既有 30 仓库 / 34 Worktree / 10 脏仓基准（5 轮、macOS Apple Silicon、`1280×800` Retina、`timer_display_asleep` 滚动采样）下，冷启动 p95 ≤ 2000 ms、外部变动刷新 p95 ≤ 2000 ms、静置 500 行物理内存峰值 ≤ 300 MB、2000 行 Diff 滚动最长单帧 ≤ 100 ms、30 仓库发现 p95 ≤ 1500 ms；开启 Diff Blame 标注列后同样不得突破内存与流畅交互护栏。

## Success and Acceptance

以下可观测的基线对比与验收标准共同证明本次改进成功：

1. **项目树导航、直达落点与替代路由验收**：
   - 基线：无改动时启动落在空「待审改动收件箱」；左侧默认停在「待处理」隐藏干净仓库；多 Worktree 拆成多条重复项目名的扁平行；多仓导入与失联草稿均跳回收件箱。
   - 目标：已纳管仓库（含全仓干净场景）启动直接进入上次选中的可用 Worktree（或项目树首个可用 Worktree）；左侧不再存在「待审改动」按钮与「待处理 / 全部」分段控件；所有仓库统一呈现为可折叠「项目父节点 → Worktree 子节点」两级树且不再重复项目名，非本地卷保留尾部手动刷新按钮；搜索栏旁「仅看有改动」过滤图标默认关闭（默认按项目名字母序 + 主 Worktree 置顶，开启后仅显示待关注节点并按冲突 → 缺失 → 改动/批注 → 待推送排序）；父目录多仓导入后自动选中首个有改动/首个可用 Worktree，全仓失联时展示明确恢复引导，失联草稿条提供切换到其他可用 Worktree 入口。
2. **提交图左右分栏原地只读预览验收**：
   - 基线：点选 Commit 仅展示顶部摘要条，查看改动必须跳出提交图切到「改动」页。
   - 目标：进入提交图即展示可拖拽调宽的左右两栏；点击或键盘 `↑/↓` 切换任意 Commit（含 WIP 节点）时，右栏在提交图内即时只读刷新 Commit 元信息、变更文件列表与选中文件 Diff，快速连切无竞态错乱，左栏滚动位置与筛选条件保持不变；支持右栏切换文件、切换 Split/Unified、执行 Revert / 复制 SHA，并可一键展开至主「改动」工作台继续 Stage / Commit / 批注 / 编辑。
3. **IDEA 风格 Diff 行级提交者（Blame 标注列）验收**：
   - 基线：提交图无行级 Blame；主 Diff 视图仅提供独立于 Diff 之外且硬编码 `rev: null` 的旧侧滑 `diff-blame-drawer`。
   - 目标：提交图右侧 Commit Detail Diff 默认展示每行提交者标注列（作者、时间、短 SHA / 新旧色标，悬停见完整摘要，支持点击溯源对应提交）；主 Diff 工作台（5 种对比范围）统一提供 Blame 标注列开关并记住偏好，同时移除冗余的旧文件卡片侧滑 Blame 抽屉按钮（`⌘P` 仓库文件全文件 Blame 完整保留）；Split 视图准确对齐展示旧侧与新侧双侧行级提交者，Unified 视图按行归属准确展示对应侧提交者；未提交行、新增/删除/重命名文件、根提交、合并提交、浅克隆、二进制或超大文件不报错且降级清晰。
4. **多分辨率视觉、跨仓批注、性能与实机验证验收**：
   - 在 `1280×800` 与 `1440×900` 浅/深色模式下，项目树、提交图左右分栏与 Diff Blame 列均完整呈现且无重叠遮挡、横向裁切或内部规格编号泄露；在最小窗口 `1024×680` 浅/深色模式下，允许按 `spec.md` 定义的响应式收窄/折叠规则收窄次要列宽或自动折叠侧边元数据，但主导航、提交图与代码 Diff 必须始终清晰可读、零重叠、零不可点控件且零横向溢出。
   - `NotesDrawer` 在任意 Worktree 内均可切换「全部仓库」（`scopeFilter = 'all'`）浏览并导出跨仓 Markdown 批注。
   - 在 30 仓库 / 34 Worktree / 10 脏仓 5 轮基准下满足冷启动 p95 ≤ 2000 ms、刷新 p95 ≤ 2000 ms、静置内存 ≤ 300 MB、2000 行滚动最长单帧 ≤ 100 ms（同时验证常规模式与开启 Blame 模式下的内存与滚动流畅性）；重新构建签名并安装至 `/Applications/wa-diff.app` 后，由 `lim` 在本机真实多仓库与多 Worktree 日常研发中连续使用 7 天验证核心体验无阻塞回归。

## Regression Boundary

出现以下任一问题均视为不可接受回归，必须阻断发布：

- **导航与边界态回归**：移除收件箱后在“已添加仓库但全部磁盘缺失”、“多仓父目录导入完成”或“删除/移除当前选中 Worktree 且存在未保存草稿”时出现白屏、不可恢复选区或丢失草稿；非本地卷手动刷新按钮丢失；`NotesDrawer` 的「全部仓库」跨仓批注导出不可达。
- **提交图分栏稳定性回归**：快速切换 Commit 时右栏展示错位提交的改动（异步竞态）；点击提交图既有能力（筛选、分页加载更多、Revert、复制 SHA）失效；在 `1024×680` 最小尺寸下左右栏遮挡或不可操作。
- **Diff Blame 正确性与性能回归**：关闭 Blame 时仍后台触发 `git blame`；开启 Blame 后出现 Blame 行与代码行错位、阻塞 Diff 首屏渲染、在自动换行或 Split 模式下行高失配、破坏主 Diff 的行选区批注/Hunk Stage/内联编辑，或导致 30 仓库空闲内存超过 300 MB 或 2000 行滚动掉帧超 100 ms。
- **既有能力与安全基线回归**：`wa-diff-ux-v2` 既有 SQLite 数据丢失、`SEC-002` 路径/Ref 校验绕过、CSP 放宽、高危操作缺少二次确认、未跟踪文件未走废纸篓、`⌘P` 仓库文件 Blame/历史失效，或任一 30 仓库基准指标超出上限。

## Constraints and Guardrails

- **平台与安全边界**：保持 macOS Apple Silicon（arm64，macOS 15+）纯本地桌面形态、零遥测与严格 CSP；行级 Blame 全部经现有本地 Rust `GitExecutor`（`GIT_OPTIONAL_LOCKS=0`、最大 6 路读并发、`SEC-002` 路径与 Ref 校验）执行，严禁引入外部网络调用或修改目标仓库工作区文件。
- **按需加载与资源护栏**：Blame 仅对当前处于激活展示状态的文件按需异步拉取并做有限容量缓存，不得在切换 Commit 时批量并发 blame 整个提交的全部文件；对超大文件与二进制文件执行明确保护阈值，确保守住 300 MB 内存与流畅滚动红线。
- **意图与方案边界**：项目树虚拟化与折叠状态数据结构、提交图左右分栏默认比例与拖拽边界、Diff 行级 Blame 的渲染对齐方案、`get_all_dirty_diff` 后端 IPC 去留与 `⌘1` 菜单快捷键处置均留待 `spec.md` 与 `plan.md` 敲定。

## Risks and Failure Consequences

- **`@pierre/diffs` Shadow DOM 与行级 Blame 对齐冲突风险（高技术不确定性）**：`src/components/diff/DiffRendererAdapter.tsx` 使用 `@pierre/diffs` Shadow DOM 与 `DiffVirtualizer` 分块渲染，且默认开启 `wordWrap = true`；Shadow DOM 本身未提供原生逐行自定义文字 Blame 列 API，强行叠加外部同步列在自动换行与虚拟化滚动下极易产生行高错位或破坏内存护栏。**可接受权衡**：未开启 Blame 时完整保留现有 `@pierre/diffs` 零退化路径；开启 Blame 时允许在 `spec.md` 评估并采用原生行对齐的带语法高亮 Diff 渲染层（或受控的单行/行级对齐容器），优先确保每一行代码与双侧 Blame 绝对像素对齐、不破坏行选区/批注且守住 300 MB 内存红线。
- **`1024×680` 窄窗口下三层并排挤压风险**：项目树 + 提交图左栏 + Commit Detail 右栏（含 Blame 列）同时出现在 `1024×680` 宽度下存在代码区过窄风险。**可接受权衡**：在 `1024×680` 下允许自动收窄 Blame 列为极简格式（如缩写作者/仅悬停看时间）或提供一键收起左栏/一键展开全宽 Diff，确保正文始终可读且零重叠裁切。
- **在完成 v2 七天狗粮试用前即移除「待审改动收件箱」的产品取舍风险**：`wa-diff-ux-v2` 刚完成安装尚未跑满 7 天试用即彻底撤除跨仓聚合 Diff 收件箱，未来多仓同时有改动时需逐仓在项目树切看（配合「仅看有改动」过滤）。**可接受权衡**：该取舍系唯一决策者 `lim` 基于实机体验做出的明确产品选择；保留 `NotesDrawer`「全部仓库」跨仓批注导出以兜底跨仓评审收口，并在 `wa-diff-ux-v3` 安装后重新起算 7 天真实日常试用验证。

## Dependencies and Assumptions

- **Dependency**：基于 `wa-diff-ux-v2` 已验证并合入 `main`（`a9634f1`）的代码基线、既有 `get_worktree_diff` / `get_commit_graph` / `get_file_blame` Rust IPC 能力（`GitExecutor` 6 路读并发）及 SQLite 5 表结构。
- **Assumption（高优先级技术验证项）**：`@pierre/diffs` Shadow DOM 在 `wordWrap = true` 与虚拟化分块下难以直接安全注入双侧像素对齐的行级 Blame 文字列，需在 `spec.md` 阶段完成架构比选（决定开启 Blame 时采用专用行对齐 Diff 渲染层还是受控扩展方案）并验证内存与滚动开销。
- **Assumption**：现有 `get_file_blame` 传入明确父提交 SHA（来自 `CommitGraphNode.parents`）与重命名旧路径 `oldPath` 可直接复用或仅需最小增量扩展（例如按需获取完整 Commit 正文描述）；将在 `spec.md` 阶段逐项核查 Rust `validate_git_ref` 与边界行为。
- **Assumption**：上次选中的 Worktree ID、项目树折叠状态、「仅看有改动」过滤开关、提交图分栏宽度与 Blame 开关偏好均可存储在既有本地轻量 UI 偏好存储中，无需新增 SQLite 表结构迁移；将在 `spec.md` 明确键名、默认值与坏值回退。

## Open Questions

- **Non-blocking（留待 `spec.md` 确认）**：移除「待审改动」收件箱后，原 macOS 菜单项与快捷键 `⌘1`（`focus_inbox`）应直接移除还是重映射为「聚焦项目树 / 切换仅看有改动」，以及后端现有 `get_all_dirty_diff` IPC（`src-tauri/src/lib.rs:221`）是同步注销还是保留供兼容测试？
- **Non-blocking（留待 `spec.md` 确认）**：点击 Diff Blame 标注列中的某一行提交记录时，是先弹出轻量提交详情气泡（展示完整标题、作者、时间、SHA 及「查看此提交」按钮），还是单击直接切换当前查看的 Commit？
- **Non-blocking（留待 `spec.md` 确认）**：合并提交（存在 2 个及以上父提交）在提交图右侧展示的改动与旧侧 Blame 是否沿用现有 `src-tauri/src/diff/service.rs:953` 的第一父提交（first-parent）基线，还是提供父提交切换？
- **Non-blocking（留待 `spec.md` 确认）**：为兼顾大文件性能与 300 MB 内存红线，Diff 行级 Blame 自动跳过或转为「按需手动加载」的文件大小/行数阈值定在多少最合适？

## Human Approval

- Decision: Approved
- Approver: lim (owner, 2026-12-29)
- Approval evidence: Explicit human reply "批准" (2026-12-29 15:43 +08:00) on evaluated draft sha256 `165a08d3e2413b824e5f3cfd49b6503f1e8589f3b9ad3d3e7636459735cc6c9e` (Round 2 independent eval: 89/100 `READY FOR HUMAN APPROVAL`, report `.codex/tickets/reviews/wa-diff-ux-v3-intent-165a08d3.md`).
- Conditions or accepted risks: Carry the four Round-2 independent evaluation IMPORTANT items into `spec.md`: (1) remove both legacy `blame_drawer` triggers (`DiffWorkbench.tsx:1043-1045` and `FileActions.tsx:47`) while explicitly preserving `history_drawer` (`FileActions.tsx:53-54` / `DiffWorkbench.tsx:1132-1187`); (2) lock down Main Diff initial Blame default (e.g. OFF on startup `uncommitted` vs Commit Detail ON) and preference key scoping; (3) apply the unified multi-repo post-intake selection rule to both parent-folder imports and multi-repo standalone drops/picks (`IntakeConfirmSheet.tsx:143-145`) and specify mixed dirty/clean child visibility under active「仅看有改动」filtering; (4) define the Blame-enabled benchmark fixture, file-line workload, and large-file skip threshold. Accepted tradeoff: retiring Review Inbox prior to completing v2's 7-day trial, with `NotesDrawer` (`scopeFilter = 'all'`「全部仓库」) retained for cross-repo annotation export.
