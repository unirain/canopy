# Intent: wa-diff UX 体验与交互架构重构 (v2)

Type: Improvement
Status: Approved
Owner: lim (local macOS developer and sole decision owner)
Parent: wa-diff-v1 (docs/plans/wa-diff-v1/intent.md)
Last updated: 2026-12-28

## Context and Evidence

- **用户实测触发证据（2026-12-28）**：`lim` 实测已安装的 `wa-diff-v1`（`/Applications/wa-diff.app`）后给出直接产品反馈——当前界面像「功能的大杂烩」、缺乏「当下重点」、用户交互成本过高，尤其在「添加仓库」这一第一步体验上，界面一次性展示过量信息收集表单直接劝退用户；同时明确指出应对标 GitHub Desktop 等成熟竞品的低门槛交互与产品思维进行重构。
- **代码库与界面实证基线（2026-12-28 实查仓库代码与实跑截图）**：
  - `src/features/radar/WorkspaceSettingsModal.tsx` 与 `src-tauri/Cargo.toml`：未集成 macOS 原生文件选择器（缺少 `tauri-plugin-dialog`），亦不支持拖拽文件夹入窗；添加仓库要求手动输入 POSIX 绝对路径与可选 Label，且将「Workspace Scan Roots（含忽略目录技术说明）」「Individual Repositories」「Default External Editor（含下拉、Re-detect、原始 `/Applications/...` 二进制路径卡片墙与 handoff 工具标签）」全部混装在同一个大弹窗中。
  - `src/features/radar/RadarSidebar.tsx` 与 `src/features/radar/AllDirtyAggregator.tsx`：零仓库空状态时主区域仍展示完整 Diff 工具条、绿勾提示「All working trees are clean」及「Check Again」按钮（事实错误且引导绕远）；左侧边栏同时堆叠重复的「All Dirty Overview」按钮、搜索框、5 个彩色过滤胶囊，每条 Worktree 卡片最多展示 5–6 个彩色状态徽章。
  - `src/App.tsx`：生产顶栏直接暴露开发压测入口 `Bench`、排障抽屉 `Diagnostics`，并重复放置 `All Dirty Overview`。
  - `src/features/diff/ScopeBar.tsx`：双行常驻工具栏塞入 20 余个模式切换、范围选择、表单输入、视图开关与导航计数器控件，在 1280px–1440px 窗口下拥挤裁切。
  - `src/features/git-ops/GitOpsOverlays.tsx`：右下角固定悬浮 9 个常驻操作按钮（将极低频高危的 `Force Lease` 与高频 `Push` 平级摆放），直接遮挡 Diff 正文并与右侧 `NotesDrawer` 冲突；`Discard` 弹窗要求额外管理列表甚至手填未跟踪路径，`Revert` 弹窗要求用户手敲 Commit SHA。
  - `src/features/commit-drawer/CommitDrawer.tsx` 与 `src/features/diagnostics/DiagnosticsDrawer.tsx`：底部双抽屉叠起时会覆盖整个 Diff 视野；内部工程规格编号（`FR-016`、`OBS-002`、`OBS-003`、`scope: uncommitted`）直接泄露到用户可见界面中。
- **竞品交互调研与原型对齐证据（2026-12-28）**：
  - **GitHub Desktop**：`⌘O` 原生 Finder `Choose...` 与多文件夹拖拽添加仓库并自动探测 `.git`；顶栏收敛为 3 个核心锚点（当前仓库、当前分支、随状态自动切换的智能 Fetch/Pull/Push 主按钮）；Changes 列表与左下角 Commit 表单紧密闭环；低频/高危操作渐进式收纳。
  - **Fork / Tower / Sublime Merge / Kaleidoscope**：原生 `NSOpenPanel` + 拖拽入窗或扫描目录批量导入；冷静的三栏布局将 80%+ 屏幕面积留给代码本身；高危/次要动作收进上下文右键菜单、下拉弹出层或偏好设置。
  - **用户决策确认（2026-12-28，基于交互原型走查）**：决策者 `lim` 已明确确认三项核心产品决策：（1）Commit 框采用方案 B（GitHub Desktop 风格，固定嵌入当前 Worktree 文件列表左下角，右侧抽屉专留给审阅批注）；（2）应用启动默认落点为「待审改动收件箱」（跨项目/多 Worktree 未提交改动聚合视图）；（3）界面统一采用中文文案，同时保留清晰标准的 Git 动作与领域术语（如 Commit、Push、Pull、Fetch、Stash、Worktree、Branch、Blame、Diff、Amend、Revert、Stage、Unstage、Discard）。

## Affected Users or System Area

- **主要受影响用户与唯一决策者**：`lim`（macOS Apple Silicon 本机开发者，日常在 5–30 个本地仓库与多个并发 AI Coding Agent Worktree 之间高频审阅与提交代码）。
- **受影响系统范围**：`wa-diff` 全部面向用户的桌面交互层与工作台信息架构，包括：首次启动空状态与添加仓库流程、左侧项目/Worktree 雷达边栏、默认「待审改动收件箱」视图、单 Worktree 审阅顶栏与 Diff 工作台、左下角嵌入式 Commit 闭环与右侧批注抽屉、提交图（Commit Graph）上下文操作、文件/Hunk 就地操作菜单、独立 macOS 偏好设置与诊断入口、全量界面中文化文案，以及原生 Finder 选择与拖拽入窗所需的最小桥接能力。
- **不受影响的干系人**：无外部付费客户、团队协作角色或云端用户。

## Current Experience and Baseline

在当前已发布的 `wa-diff-v1` 中，虽然 8 项核心后端与功能能力均已通过验证，但日常操作路径存在明显体验断层：

- **首次接入仓库基线**：打开零仓库应用先看到矛盾的「All working trees are clean」空态；点「Configure Workspaces」后弹出包含 3 大板块的 `Workspace & Editor Settings` 弹窗；无法调用系统 Finder 选择目录，也不支持拖入文件夹，必须手动键入或粘贴完整 POSIX 路径（及可选 Label），同时被迫浏览忽略目录说明与外部编辑器原始安装路径卡片。
- **日常审阅主界面基线**：主工作台同时存在 5–6 层常驻视觉元素（顶栏 + 侧边栏过滤区 + 双行 `ScopeBar` + 文件树 + 卡片与 Hunk 头部 + 右下角 9 按钮悬浮条），合计约 38 个常驻一级交互控件与徽章类型；生产界面夹杂 `Bench`、`Diagnostics` 以及 `FR-016`/`OBS-002`/`OBS-003` 等工程内部编号；打开 Commit 与 Diagnostics 底部抽屉后会遮挡代码区，右下角悬浮条会遮挡 Diff 卡片并与右侧批注抽屉冲突。
- **上下文操作基线**：放弃改动（Discard）需点击全局浮条打开独立列表或手输路径；回滚提交（Revert）需点击全局浮条并手输 Commit SHA；分支/Worktree 切换与管理藏在右下角浮条而不是顶栏分支位置；界面文案为全英文工程风格。
- **已有性能与安全基线（来自 `wa-diff-v1` 验收记录）**：30 仓库压测冷启动 p95 约 1285 ms（目标 ≤ 2000 ms）、增量刷新 p95 约 334 ms（目标 ≤ 2000 ms）、空闲物理内存最大约 152 MB Rust / 212 MB CLI（目标 ≤ 300 MB）、全部 130 个 Rust 测试与 53 个前端单测及 5 个 WebKit E2E 测试通过。

## Problem or Limitation

1. **首屏与接入高门槛**：缺少原生 Finder 选择与拖拽支持，且将「添加仓库」与「监控根目录原理说明」「外部编辑器偏好」硬绑在同一表单，导致 0→1 认知负担过重。
2. **缺乏「当下重点」与视觉层级**：所有功能以“需求清单验收”思维等权平铺在一级界面，工程调试入口（`Bench`、`Diagnostics`）与高危低频操作（`Force Lease`）占据黄金视觉位，分散审阅注意力。
3. **高交互成本与空间冲突**：重复入口（两处 All Dirty Overview）、与操作对象脱节的全局弹窗（手敲 SHA 做 Revert、全局浮窗做 Discard）、遮挡代码的悬浮条和底部双抽屉，导致日常「浏览改动 → 批注/微调 → Stage → Commit → Push」动作频繁打断。
4. **阅读与心智负担**：英文工程标签夹杂规格文档 ID（`FR-*` / `OBS-*`），不符合本机日常主力工具的直觉与克制美学。

## Desired Improvement

将 `wa-diff` 从「功能平铺的工程控制台」重构为「冷静聚焦的 macOS 多项目代码审阅收件箱」，在不削减 `wa-diff-v1` 任何核心能力的前提下，通过明确的产品主线与 L1 / L2 / L3 渐进式披露显著降低交互成本与视觉噪音：

1. **一步零表单接入仓库**：空态聚焦单一引导，提供 macOS 原生 Finder 目录选择器（支持单选与多选）及整窗文件夹拖拽；自动识别选入路径是单个 Git 仓库还是包含多个项目的工作区父目录，单仓直接进入工作台，父目录仅需一次轻确认即可批量接入并持续监控；外部编辑器静默自动探测生效，不再出现在添加仓库流程中。
2. **打开即见当下重点（默认待审改动收件箱）**：应用启动默认进入「待审改动收件箱」，集中呈现本机所有有未提交改动的项目与 Worktree；左栏收敛为「有改动 / 全部」两段与降噪单行列表（冲突置顶标红、批注标轻状态点，消除每卡 5–6 个彩色方框堆砌），并统一收件箱与单仓 Diff 的阅读视觉体验。
3. **顶部单行 5 锚点 + 渐进式披露**：砍掉双行 20+ 控件 `ScopeBar`、重复入口、右下角遮挡浮条与顶栏调试按钮，主工作台顶栏收敛为简洁单行 5 个核心锚点：（a）当前项目与分支/Worktree 下拉切换器；（b）`改动 / 提交图` 主视图分段；（c）默认「未提交改动」的对比范围下拉（按需切换 Branch vs Base、指定提交/区间、任意两 Ref 及仓库全部文件浏览）；（d）收纳 Split/Unified、连续/单文件、折叠未改行、自动换行、空白符的单一「视图选项」弹出层；（e）随本地/远端状态自动切换的智能同步主按钮（`Push ↑N` / `Pull ↓N` / `Fetch`），其下拉菜单收纳其它同步动作、Stash 暂存、终端/Finder 打开及高危分隔区内的 `Force Push (with lease)`。
4. **顺手不遮挡的审阅与提交闭环**：在单 Worktree 视图中，Commit 表单固定嵌入左侧文件列表底部（GitHub Desktop 风格，就近勾选 Stage、填写摘要/说明、可选 Amend 并提交）；右侧唯一抽屉专用于审阅批注（Notes）查看与一键导出 Markdown 给 AI，彻底取消底部叠放抽屉与遮挡代码的悬浮条。
5. **操作就地触发（贴近对象本身）**：Discard 收纳到对应文件与 Hunk 的就地/右键菜单（保留二次确认与未跟踪文件移入废纸篓）；Revert 直接挂在提交图（Commit Graph）选中提交的详情操作上（彻底免去手敲 SHA）；Blame、文件历史与内联编辑位于当前文件头轻量操作区。
6. **独立偏好设置与干净界面语言**：将监控目录管理、默认外部编辑器配置与运行状态/Git 命令日志收纳进独立标准 macOS 偏好设置（`⌘,`）与快捷键诊断入口（`⌘⌥D`）；生产包彻底隐藏 `Bench`；清零全部 `FR-*` / `OBS-*` 等工程内部编号；统一为自然精炼的中文界面并保留清晰的标准 Git 术语。

## Scope

本次重构纳入以下 7 项明确范围内的改进：

1. **首次启动空状态与原生仓库接入体验**：重写零仓库空状态（消除误导的 clean 提示与空工具条）；支持 macOS 原生 Finder 选择目录（单选/多选）与拖放文件夹入窗；实现单仓库 vs 多项目父目录的自动识别与轻确认流程。
2. **左侧雷达边栏与默认「待审改动收件箱」重构**：默认启动落点设为「待审改动收件箱」；消除重复的 All Dirty 入口；简化左栏过滤为「有改动 / 全部」+ 搜索 + `+` 添加按钮；重排 Worktree 行视觉层级（冲突置顶标红、极简数字与状态点）；统一收件箱与单仓的 Diff 呈现风格。
3. **主工作台单行顶栏与 L1 / L2 / L3 信息分层重构**：将双行 `ScopeBar` 与右下角 `GitOps` 浮条收敛为单行 5 锚点顶栏及各上下文弹出层（分支/Worktree 切换器、对比范围下拉、视图选项弹出层、默认外部编辑器快捷打开、智能同步主按钮及下拉菜单）。
4. **Commit 与 Notes 布局重构**：将单 Worktree 的 Commit 表单固定嵌入文件列表左下角（保留已暂存/未暂存勾选、Amend 远端历史强警示、Git Hook 拒绝保稿与合并冲突完成引导）；将右侧抽屉专用于审阅批注管理与 Markdown 导出；移除底部 `app-bottom-dock` 双抽屉堆叠模式。
5. **上下文就地操作重构**：文件与 Hunk 级 Discard 迁移至对应文件/Hunk 操作菜单；Revert 迁移至 Commit Graph 提交详情操作区；移除全局手填 SHA 的 Revert 浮窗与全局手填路径的 Discard 浮窗；保留冲突横幅与外部工具一键交接。
6. **偏好设置解耦与调试/工程痕迹清理**：新增独立偏好设置界面（分「仓库与监控目录」「外部编辑器」「运行状态与日志」）；将 Diagnostics 迁出主顶栏至设置页与 `⌘⌥D` 入口；生产构建彻底隐藏 `Bench`；移除全部 UI 中泄露的规格编号与内部术语。
7. **全量界面中文化（保留标准 Git 术语）**：将全部主界面、空态、弹窗、二次确认框、错误/诊断提示统一为一致、克制的中文文案，并保留清晰的标准 Git 动作与领域词（Commit、Push、Pull、Fetch、Stash、Worktree、Branch、Blame、Diff、Amend、Revert、Stage、Unstage、Discard）。

## Non-Goals and Must Remain Unchanged

- **Non-goal（不新增 `wa-diff-v1` 边界外的新 Git 或平台能力）**：不新增 Merge、Rebase、Cherry-pick、内置三方合并冲突解决器、远端 GitHub/GitLab PR 与 CI API 集成、内置 AI Agent 对话运行时、跨平台（Windows/Linux）支持或云端同步/账号体系。
- **Non-goal（不重构核心后端引擎架构）**：不推倒重写 `wa-diff-v1` 已验证的 Rust `GitExecutor`、`FsWatcher`、SQLite `ReviewStore` 与 `@pierre/diffs` Diff 渲染引擎，仅在必要处做最小增量支持（如原生目录选择、拖放事件与父目录候选仓库预扫描）。
- **Non-goal（不做复杂自定义主题引擎或可拖拽多窗格框架）**：保持克制的 macOS 原生浅/深色自适应与稳定三栏布局，不引入用户自由拼接面板系统。
- **Preserve（100% 保留 `wa-diff-v1` 8 项核心能力）**：多项目与多 Worktree 实时全景监控、4 种 Diff 对比范围（Uncommitted / Branch vs Base / Commits / Compare Refs）与大文件/二进制降级、已审阅进度追踪及文件变动自动重置「需重审」、跨文件/跨仓行内批注与结构化 Markdown 导出、全套本地安全 Git 操作（行/Hunk Stage、Discard、Revert、Stash、Commit/Amend、Fetch/Pull/Push/Force-with-lease、Branch/Worktree 管理与冲突交接）、可视化 Commit Graph 与多维筛选、Blame 与单文件/单行历史溯源、安全内联编辑，以上能力均必须完整可达，不得因界面精简而丢失。
- **Preserve（严格保留数据兼容性与本地隐私/安全护栏）**：既有用户本机 SQLite 中的已纳管仓库、监控根目录、默认编辑器偏好、已审阅状态与批注数据升级后无缝保留不丢失；严禁向目标仓库目录写入私有元数据；全部高风险操作二次确认、未跟踪文件移入 macOS 废纸篓、严禁裸 `--force`、内联保存前磁盘指纹冲突检测、Git Hook 失败保稿、`.git/index.lock` 重试、`SEC-002` 已注册根目录路径边界校验及纯本地零遥测边界均必须保持不变。
- **Preserve（保持性能与内存护栏不退化）**：5–30 仓库与多 Worktree 并发条件下，冷启动 ≤ 2 秒、外部变动增量刷新 ≤ 2 秒、空闲常驻物理内存 ≤ 300 MB、常规 Diff 滚动流畅无明显掉帧。

## Success and Acceptance

以下可观测基线对比与实测验收条件共同证明本次 UX 重构成功：

1. **添加仓库零表单门槛达标**：
   - 基线：0 个原生 Finder 入口与 0 个拖拽入口；需在 3 板块大弹窗中手动输入完整路径；零仓空态误报 clean。
   - 目标：在零仓库与已有仓库状态下，均可通过原生 Finder 弹窗（单选/多选）或直接拖入文件夹完成添加，无需手输路径或 Label；选入单仓时直接进入该仓工作台，选入包含多个仓库的父目录时展示清晰发现数量并一键确认纳入持续监控；零仓空态不出现误导性的 clean 提示或无关 Diff 工具条；外部编辑器设置不混入添加流程。
2. **主工作台视觉降噪与零遮挡达标**：
   - 基线：主画面约 38 个常驻一级控件分散在 5–6 层工具栏/浮条中；右下角悬浮条遮挡代码并与批注抽屉碰撞；底部双抽屉叠起盖死 Diff；顶栏暴露 `Bench`/`Diagnostics` 且多处泄露 `FR-*`/`OBS-*`。
   - 目标：主工作台顶栏收敛为单行且常驻一级锚点不超过 5 组；彻底移除右下角固定悬浮 `GitOps` 条与底部堆叠抽屉；生产界面常驻区域 `Bench` 出现次数为 0、`Diagnostics` 常驻顶栏出现次数为 0、用户可见文本中 `FR-` 与 `OBS-` 内部编号出现次数为 0；在 `1280×800` 与 `1440×900` 浅/深色模式下无控件裁切与面板重叠，代码 Diff 主视图保持宽敞主视觉占比。
3. **核心任务流闭环顺畅达标**：
   - 基线：打开默认页与左侧按钮重复；Commit 弹起遮挡代码；Revert 需手敲 SHA；Discard 需点全局浮窗。
   - 目标：已纳管仓库时启动默认进入「待审改动收件箱」；切换至任意 Worktree 后，文件列表左下角常驻可操作的嵌入式 Commit 框，右侧抽屉专用于批注查看与 Markdown 导出，两者互不遮挡代码正文；在文件/Hunk 就地菜单可完成带确认的 Discard，在提交图选中任意提交可直接发起带确认的 Revert；智能同步主按钮能随 ahead/behind 状态准确呈现主要动作并通过下拉访问 `Force Push (with lease)` 与 `Stash`。
4. **中文界面一致性达标**：
   - 基线：全英文工程风文案夹杂规格编号。
   - 目标：所有一级界面、菜单、弹窗、确认框、空态与错误提示均使用一致、自然的中文文案，并准确保留标准 Git 术语（Commit、Push、Pull、Fetch、Stash、Worktree、Branch、Blame、Diff、Amend、Revert、Stage、Unstage、Discard）。
5. **真实日常替代实测（狗粮验证）**：
   - 测量窗口与对象：重建 `/Applications/wa-diff.app` 后，`lim` 在本机真实 5–30 个仓库与 AI Agent 协作研发中连续使用 7 天，能够在 `wa-diff` 中顺畅完成添加仓库、每日收件箱巡检、批注导出、Stage/Commit 与同步推送，不再因交互繁琐或添加成本退回 GitHub Desktop。

## Regression Boundary

以下任一退化均视为不可接受回归，必须阻断发布：

- **能力缺失回归**：`wa-diff-v1` 的 8 项核心能力中任意一项在重构后不可达、功能残缺或核心端到端流程失效（包括但不限于：外部变动自动刷新与已审阅自动重置、跨仓 Markdown 批注导出、Hunk/行级 Stage、Amend 远端强提醒与 Hook 失败保稿、合并冲突横幅与外部交接、4 种 Diff 范围对比、Commit Graph 过滤、Blame 与单行历史、内联编辑外部冲突拦截）。
- **性能与资源回归**：在既有 30 仓库基准套件下，冷启动超过 2 秒、增量刷新超过 2 秒、空闲常驻物理内存超过 300 MB，或 Diff 滚动出现明显卡顿掉帧。
- **安全与数据回归**：升级打开后丢失既有 SQLite 审阅批注/已审阅记录或已配置仓库；任何高危操作缺失二次确认；未跟踪文件 Discard 未走 macOS 废纸篓；出现裸 `--force` 推送；破坏 `SEC-002` 已注册根目录路径访问限制或放宽 CSP 导致外部网络请求。
- **多尺寸与双主题可用性回归**：在最低支持尺寸 `1024×680` 以及主流 `1280×800`、`1440×900` 的 macOS 浅色与深色模式下，出现不可点击的被遮挡控件、横向溢出裁切，或左下角 Commit 框挤占导致文件列表无法正常浏览。

## Constraints and Guardrails

- **平台与打包约束**：继续面向 macOS Apple Silicon（arm64，macOS 15+）本地桌面应用，复用现有 Tauri v2 + React 19 工程，验收后重新构建签名并更新 `/Applications/wa-diff.app`。
- **纯本地安全与隐私护栏**：零云端依赖、零遥测上报、零源码外传；严格保持现有 CSP 与 `SEC-002` 路径作用域护栏，新增原生 Finder 选择与拖放能力仅用于显式注册用户主动选取的本地路径，不得引入静默全盘扫描或未授权路径访问。
- **体验与渐进式披露护栏**：所有高频主动作（L1）保持直观一眼可见，低频/配置项（L2/L3）通过上下文下拉、右键/就地菜单或独立 `偏好设置 (⌘,)` 披露；高危写操作（Discard、Revert、Stash Drop、删除分支/Worktree、Force Push with lease）即使收纳至二级菜单，触发时仍必须保留清晰的强确认弹窗。
- **意图与方案解耦**：具体的 Tauri 插件配置、前端组件拆分方案、CSS 视觉变量与微调交互细节、快捷键完整映射与测试改造清单统一留待 `spec.md` 与 `plan.md` 敲定。

## Risks and Failure Consequences

- **过度收纳导致高频操作变慢风险**：若某些 `lim` 高频使用的操作（如快速切换 Split/Unified、进入仓库文件查 Blame、查看 Stash）被藏得过深，可能从“视觉过载”滑向“点击过深”。应对策略：在 `spec.md` 明确 L1/L2/L3 动作清单与快捷键直达，并在 7 天实测中按真实点击频次微调。
- **左下角嵌入式 Commit 框在小屏高度下挤压文件树风险**：在 `1024×680` 或 `1280×800` 高度下，固定底部 Commit 框（尤其叠加 Amend 远端警告或 Hook 拒绝错误详情时）可能挤压上方改动文件列表的可视行数。应对策略：在 `spec.md` 明确紧凑默认态、描述框按需展开及错误提示防溢出的高度约束，并在 `1024×680` / `1280×800` 实机截图验收。
- **原生文件选择与拖放和 Tauri 权限/路径校验联动风险**：集成原生目录选择对话框或拖放路径时，若未处理符号链接、非本地挂载卷、重复添加子目录或嵌套 Git 仓库等边界情况，可能导致重复纳管或触发 `SEC-002` 拦截报错。应对策略：在 `spec.md` 明确路径归一化与边界判定规则并覆盖集成测试。
- **大规模前端布局重构引发回归风险**：本次涉及几乎所有前端容器组件的重组与文案中文化，原有基于旧 DOM 结构或英文文案定位的前端单测与 Playwright E2E 测试需要同步重构，存在漏测边缘状态（如冲突完成、未保存内联草稿拦截）的风险。应对策略：在 `plan.md` 中保留并更新全部核心行为与边缘状态测试，并执行双环验证（独立测试 + 只读实现审计 + 浅/深色多分辨率截图巡检）。

## Dependencies and Assumptions

- **Dependency（既有 `wa-diff-v1` 代码与数据基线）**：依赖当前 `main` 分支已完成的 Rust 后端服务（`WorkspaceRegistry`、`GitExecutor`、`FsWatcher`、`ReviewStore`、`OsBridge`）与 SQLite 本地持久化结构。
- **Dependency（macOS 原生桌面能力）**：依赖 Tauri v2 在 macOS 上对原生文件选择面板、窗口文件拖放与标准菜单栏快捷键的支持。
- **Assumption A1（后端增量改动有限）**：本次重构核心工作量集中在前端交互架构重塑、中文化与少量原生选择/预扫描桥接，绝大多数既有 Rust Git 与 Review IPC 命令可直接复用。验证方式：在 `spec.md` 阶段逐一核对现有 IPC 契约并列出精确增量接口。
- **Assumption A2（常用屏幕分辨率足以承载三栏布局）**：`lim` 日常在 Mac 上以 ≥ 1280px 宽度使用（最低兼容 `1024×680`），因此「左栏精简雷达 + 中左文件列表与嵌入式 Commit + 中右宽敞 Diff + 可收起右侧批注抽屉」能在不出现横向拥挤的前提下自然工作。验证方式：在 `spec.md` 规定各栏宽与折衷折叠策略，并在 `1024×680`、`1280×800`、`1440×900` 实测截图验证。
- **Assumption A3（保留开发态压测入口）**：将 `Bench` 移出生产界面但保留开发态或显式参数访问，既消除生产污染又维持后续性能回归压测能力。验证方式：在 `spec.md` 与验证阶段确认既有 30 仓库性能基准脚本仍可无损执行。

## Open Questions

- **非阻塞（留待 `spec.md` 确认）**：当用户拖入或选中的目录本身既是 Git 仓库、内部又包含子模块或嵌套 Git 仓库时，默认按单仓库直接纳入还是提示选择；以及扫描父目录发现大量仓库时的深度上限与轻量勾选预览形式。负责人：`lim`；目标决策点：Specification 阶段。
- **非阻塞（留待 `spec.md` 确认）**：左下角嵌入式 Commit 框在常规态、Amend 远端历史警示态与 Git Hook 拒绝报错态下的紧凑交互与高度上限（保证在 `680px–800px` 窗高下不挤死文件列表）。负责人：`lim`；目标决策点：Specification 阶段。
- **非阻塞（留待 `spec.md` 确认）**：完整 macOS 菜单栏项与全局快捷键清单（如 `⌘O` 添加仓库/目录、`⌘,` 偏好设置、`⌘⌥D` 运行诊断、`⌘P` 浏览仓库全部文件、`⌘↵` 提交、`j/k` 与 `F7/Shift+F7` 导航）。负责人：`lim`；目标决策点：Specification 阶段。
- **非阻塞（留待 `spec.md` / `plan.md` 确认）**：`wa-diff-v1` 遗留的两项非阻塞防御性加固随访（`FU-001` 与 `FU-002`）是否顺带纳入 `wa-diff-ux-v2` 一并清理，或在 `wa-diff-v1` 单独闭环。负责人：`lim`；目标决策点：Specification / Planning 阶段。

## Human Approval

- Decision: Approved
- Approver: lim
- Approval evidence: Explicit user approval ("Approve（批准）") on 2026-12-28 for evaluated draft sha256 6f30c6c56e223cbc1c07e3defd1be84ddba46dccd7269e4d2d6b1006509a5164 (independent readiness-eval Round 1: 85/100, READY FOR HUMAN APPROVAL, report .codex/tickets/reviews/wa-diff-ux-v2-intent-6f30c6c5.md).
- Conditions or accepted risks: Carry the 4 IMPORTANT clarifications and minor accuracy notes from Round 1 independent readiness evaluation into spec.md: (1) explicit topbar 5-anchor inventory covering Notes toggle and External Editor placement, (2) Review Inbox chrome and action boundary, (3) denoised sidebar `有改动` filter semantics plus `Missing on Disk` (`Relocate`/`Remove`) and non-local `Manual refresh` reachability, (4) Rust-owned native Finder/drag-drop pre-scan authorization under SEC-002, plus exact v1 refresh baseline (`p50=334 ms / p95=340 ms`), explicit `Bench` production-UI hiding while retaining `WA_DIFF_BENCH_ROOT` bench harness access, statistical basis for 30-repo regression thresholds, and complete retained English Git glossary.
