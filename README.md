# Canopy

> **Above every branch. Review with calm.**
>
> 俯瞰全部仓库与分支，从容审阅每一行变更。

[![Release](https://img.shields.io/github/v/release/unirain/canopy?display_name=tag&style=flat-square)](https://github.com/unirain/canopy/releases)
[![Platform](https://img.shields.io/badge/macOS-15%2B%20Apple%20Silicon-black?style=flat-square&logo=apple)](https://github.com/unirain/canopy/releases/latest)

**Canopy** 是一款面向 macOS（Apple Silicon）的轻量、纯本地多项目与多 Worktree 代码审阅及 Git 工作台（内部开发代号 `wa-diff`），专为并行使用多个 AI Coding Agents、同时维护 5–30 个本地代码仓库的高频研发场景打造。

---

## 下载与安装

前往 [**GitHub Releases**](https://github.com/unirain/canopy/releases/latest) 下载最新的 macOS Apple Silicon（`arm64`）安装包：

- **`.dmg` 安装镜像**（推荐）：双击打开后将应用拖入 `Applications` 文件夹即可。
- **`.zip` 压缩包**：解压后移入 `/Applications`。

> **系统要求**：macOS 15.0+（Apple Silicon / arm64），本机已安装 Git CLI（建议 Git 2.40+）。
>
> **首次打开提示**：当前开源构建暂未接入 Apple Developer 公证签名。若 macOS 提示“无法验证开发者”或“应用已损坏”，可在终端执行以下任一方式后正常启动：
> ```bash
> xattr -cr /Applications/wa-diff.app
> ```
> （或右键应用选择 **打开**，或在「系统设置 → 隐私与安全性」中点击 **仍要打开**。）

---

## 产品故事：当代码开始并发涌来，人需要一片安静的树冠

过去很长一段时间，软件工程的节奏是线性的：一个人，打开一个仓库，切到一个分支，逐行写完，再打开桌面 Git 客户端检查、提交、推送。传统客户端就是为这种“单人、单仓、单分支”的世界设计的。

直到 AI Coding Agents 走进日常研发。

一夜之间，写代码不再是唯一的瓶颈。你的电脑里同时躺着十几个甚至二三十个本地仓库，同一个仓库下挂着好几个并行跑任务的 Worktree。终端与多个 Agent 会话中，代码正在多条分支上同时生长与重构。开发者越来越像一名**总编与架构审阅者**。

可手里的工具还停留在十年前：单仓客户端像一把钥匙孔，一次只能看一个仓库的一条 Worktree；重型 IDE 像一座工厂，为看一眼改动就得承受高内存占用与散落窗口；而绑定 Agent 聊天室的编排工具又过于喧闹，让人静不下心来读代码。

**Canopy**（树冠 / 穹顶）诞生在这条裂缝里。它不做 AI 聊天室，也不想变成另一个全能 IDE——它只把你托举到代码森林之上，在两秒内把全部仓库与并发 Worktree 摊平在一张清澈、安静的桌面上：

- **项目树**把同一仓库的 Worktree 放在一起，按 `⌘1` 可快速筛出需要关注的工作区。
- **审阅有记忆，更有闭环**：已审阅状态持久化并按内容指纹感知变动，AI 再次改写后自动标回「需重审」；行内批注一键导出为结构化 Markdown 反馈给 Agent。
- **绝对克制，和平共处**：纯本地、零云端、零遥测；绝不向目标代码仓库写入任何私有元数据或临时文件；与外部终端 `git`、AI Agents、IDE 并发共存、互不破坏。

---

## 核心能力

- **项目树与 Worktree 导航**
  - 支持原生 macOS Finder 选择（单选/多选）与整窗拖拽文件夹接入，自动识别单仓库与包含多个项目的工作区父目录。
  - 仓库名称旁显示彩色缩写。收起左栏后，点击图标可切换仓库，有多个 Worktree 时可从菜单中选择。
  - 启动、导入或选择 Worktree 时，有本地改动或冲突就进入「改动」，否则进入「提交图」。可以随时手动切换，后台刷新保留当前页面。
- **审阅级 Diff 工作台**
  - 支持 `Uncommitted`、`Branch vs Base`、`Commits`、`Compare Refs` 任意双引用对比以及仓库 `Files` 文件浏览。
  - 可折叠目录树 + 多文件连续滚动 / 单文件聚焦、Split / Unified 双视图、Shiki Web Worker 语法高亮、词级差异高亮、折叠未改动上下文与键盘导航（`F7` / `Shift+F7`、`j` / `k`）。
  - 对大文件、压缩单行文件、二进制文件、符号链接、Git LFS 与 Submodule 做安全降级展示。
- **已审阅进度与自动重审（Viewed & Auto-Stale）**
  - 按 `diff_sha256` 本地持久化已审阅状态；Stage / Unstage 不误重置；外部编辑改变 Diff 内容时自动标示「需重审」。
- **行内 / 多行批注与 AI Markdown 导出**
  - 支持单行与多行选区批注、跨仓库集中查看、一键复制结构化 Markdown 反馈（含仓库/Worktree、路径、行号与代码上下文）；代码变动导致锚点变化时保留原批注并标记 `Outdated`。
- **安全顺畅的日常本地 Git 闭环**
  - 文件列表左下角嵌入式 Commit / Amend 表单（改写已推送历史强警示、Git Hook 拒绝完整透出并保留暂存与草稿）。
  - 行级 / Hunk 级 Stage & Unstage、二次确认 Discard（未跟踪文件/目录安全移入 macOS 废纸篓）、Stash、Commit Graph 就地 Revert、智能同步按钮（`Push` / `Pull` / `Fetch`）与强确认 `git push --force-with-lease`、Branch 与 Worktree 安全管理。
  - 清晰识别合并冲突与待完成 Merge/Revert 状态，一键交接外部 IDE（IntelliJ IDEA / OpenIDEA / VS Code / Antigravity 等）、Terminal 或 Finder。
- **可视化 Commit Graph、Blame 与历史溯源**
  - 列表从左到右显示分支或标签、提交图、提交信息、作者、改动、提交时间和 SHA。拖动分隔线调整宽度，窄栏从 SHA 开始依次收起右侧列。点击引用数量可查看完整列表。
  - 「改动」显示新增及删除行数。合并提交相对第一父提交计算。只有文件变化而无增删行时显示文件数。
  - 左栏按目录列出本地分支、远端分支和标签。点击名称只筛选历史，切换工作区分支仍需在分支菜单点击「切换」。
  - 点击「精简日志」可将引用移到提交标题旁。宽窗口下可搜索提交信息，输入 SHA 并回车可从该提交回溯。高级搜索支持分支、作者、提交信息、路径和本地日期范围。
  - 点击提交或按空格，在右栏查看改动文件树和提交说明。收起后，点击右上角仓库图标可重新展开。单击文件在独立 Diff 弹框中查看对比，按 `⌥←` / `⌥→` 切换文件，`Esc` 返回列表。双击提交或按回车仍可进入完整改动页。
  - 按需查看单行 Git Blame，以及单文件历史（`git log --follow`）与选区行演变历史（`git log -L`）。
- **外观与字体**
  - 按 `⌘,` 打开「外观」。可跟随系统，也可选择 GitHub Light、GitHub Dark、IDE Dark、Solarized Light、Nord 或 Catppuccin Mocha。主题立即生效，并在本机记住选择。
  - 界面沿用 GitHub Desktop 的 12px 系统字体，代码优先使用 SFMono-Regular。
- **Diff 内安全内联微调**
  - 对工作区可写文本文件按需挂载 CodeMirror 6，支持未保存草稿拦截与保存前 `O_NOFOLLOW` + 磁盘指纹并发冲突校验，零临时文件污染仓库。

---

## 技术栈与架构概览

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 桌面容器 | **Tauri v2**（macOS `WKWebView`） | 复用系统 WebKit，避免 Chromium 内存开销 |
| 后端核心 | **Rust** + Tokio + `rusqlite`（WAL）+ `notify`（`FSEvents`） | 有界并发读取池（`GIT_OPTIONAL_LOCKS=0`）+ 按 `common-git-dir` 串行写互斥锁 |
| 前端界面 | **React 19** + TypeScript + Vite + Zustand | 虚拟滚动列表 + LRU Diff 缓存控制内存水位 |
| Diff 与内联编辑 | `@pierre/diffs`（Shiki Worker）+ **CodeMirror 6** | 流畅多文件审阅 + 按需内联编辑 |
| Git 执行 | 本机系统 `git` CLI | 100% 兼容 `.gitconfig`、Hooks、Worktree、SSH Agent 与 macOS Keychain |

---

## 本地开发与构建

### 环境要求

- macOS 15+（Apple Silicon / `arm64`）
- [Bun](https://bun.sh/)（1.3+）
- [Rust](https://rustup.rs/)（`>= 1.82`）
- Xcode Command Line Tools & Git CLI

### 常用命令

```bash
# 安装前端依赖
bun install

# 启动本地桌面开发模式
bun run tauri dev

# 类型检查 / 代码检查 / 测试
bun run typecheck
bun run lint
bun test src/
cargo test --manifest-path src-tauri/Cargo.toml

# 构建本地 macOS 应用包
bun run tauri build
```

---

## 自动打包与发布（GitHub Actions）

仓库已内置 [`.github/workflows/release.yml`](.github/workflows/release.yml)，在 `macos-latest`（Apple Silicon）Runner 上自动完成校验、Tauri 编译并打包上传至 GitHub Releases：

- **产物内容**：
  - `Canopy-<version>-macos-arm64.dmg`（内含应用与 `Applications` 快捷入口）
  - `Canopy-<version>-macos-arm64.zip`（使用 `ditto` 保留 macOS Bundle 属性）
  - `SHA256SUMS.txt`
- **触发方式**：
  1. **推送版本标签**（推荐）：
     ```bash
     git tag v0.1.0
     git push origin v0.1.0
     ```
  2. **手动触发**：在 GitHub 仓库的 **Actions → Release macOS App → Run workflow** 中点击运行（可留空 Tag 自动读取 `package.json` 版本号）。

---

## 项目目录说明

- `src/`：React 19 + TypeScript 前端应用
- `src-tauri/`：Tauri v2 Rust 后端服务、Git 执行器、FSEvents 监听与本地 SQLite 存储
- `docs/plans/`：产品意图、架构规格、实施计划与 Ticket 事件记录
- `scripts/`：30 仓库性能基准压测与许可证审计脚本
- `.agents/`：仓库级 SDLC Ticket 工作流插件与 Agent Skills
- `.github/workflows/`：GitHub Actions 自动打包发布工作流
