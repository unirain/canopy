# wa-diff UX v2 发布与恢复

本机 Apple Silicon 版本，使用 ad-hoc 签名。保留 v1 的 bundle ID、文件格式和 SQLite 架构。仓库、监控目录、批注和审阅记录仍由原有数据库管理。

## 构建与校验

在仓库根目录执行以下命令。安装使用的主程序 SHA-256 为 7191935922500b050f786520bd311527701a8d167489c21a119f712d9244cc0f。

~~~bash
set -e
export CARGO_TARGET_DIR="$PWD/src-tauri/target"
export APP="$CARGO_TARGET_DIR/aarch64-apple-darwin/release/bundle/macos/wa-diff.app"
bun run tauri build --target aarch64-apple-darwin
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
lipo -archs "$APP/Contents/MacOS/wa-diff"
shasum -a 256 "$APP/Contents/MacOS/wa-diff"
scripts/audit/check_licenses.sh
~~~

## 性能与验收

每组 5 次独立进程，30 个本地 Git 仓库、34 个 Worktree，其中 10 个仓库有改动。p95 按最近秩计算。签名包直接作为脚本输入，保留原有采样和判定逻辑。原始报告存放在主工作区的 .codex/tickets/reviews/wa-diff-ux-v2-bench-release.json。

| 指标 | v1 已记录基线 | v2 本次构建 | 通过上限 |
|---|---:|---:|---:|
| 冷启动 p50 / p95 | 722 / 1285 ms | 599 / 663 ms | p95 2000 ms |
| 外部编辑至刷新 p50 / p95 | 334 / 340 ms | 337 / 349 ms | p95 2000 ms |
| 静置 500 行，Rust 峰值 | 152.35 MB | 145.13 MB | 300 MB |
| 静置 500 行，footprint 峰值 | 212.50 MB | 210.46 MB | 300 MB |
| 滚动 2000 行，最长单帧 | 2 ms | 2.0 ms | 100 ms |
| 30 仓库目录发现 p95 | 未记录 | 0.541 ms | 1500 ms |

v1 存档使用脚本的息屏计时器，测量的是逐步滚动时主线程的耗时。当前候选包的滚动采样方式为 timer_display_asleep。亮屏时还需要计入显示刷新间隔。另一次亮屏 v1 对照运行的两轮最大值为冷启动 2242 ms、静置 319.96 MB、滚动 301 ms。各次运行的窗口像素数与屏幕刷新方式不同，存档仅供参考。

- v2 第一版候选包冷启动和静置内存超过上限（6996 ms、336.28 MB）。第二版统一在 Retina 屏幕以 1280×800 启动，Git 环境探测与窗口初始化并行。独立测试仍发现 2310 ms 的首次启动超时。
- 第三版在 WebKit 加载期间并行扫描已登记目录，保留从进程启动到交互的完整计时。签名后第一次执行曾达到 3218 ms，其中约 857 ms 发生在程序首条日志前。独立前台复测五轮冷启动 p95 为 1154 ms。首次安装启动仍有超时风险。
- 第四版修复了批注挡住右侧抽屉的问题。两组独立测试的冷启动 p95 分别为 2264 和 4165 ms，最大静置内存分别为 305 和 313 MB，未通过。
- 经授权复审后，最终候选版把并行 Git 读取上限从 8 调至 6，缩小了视口外预渲染范围，滚动条在独立列中更新。之前的候选包 cc9d99e3 还触发了 WebKit 局部补丁展开错误。当前版本按需读取文件两侧，缺少内容时保留现有补丁，并为滚动条预留固定列宽。发布前的只读审计还发现了两个阻断项。最终签名包保护了失联或移除目录时的编辑草稿，并在强推前检查工作区、分支、远端跟踪提交和差异。只有目标明确且已建立跟踪关系时才能强推，远端状态变化会使确认失效。最后一次复审还发现了文件增删行数不变时的审阅状态刷新遗漏。手动和溢出重扫已改为重新加载当前 Diff 并保留编辑草稿。编辑器沿用打开时的内容以检测磁盘冲突，卡片和文件树依据最新 Diff 显示审阅状态。上表为最终签名包在本机现有用户环境下运行的一组完整五次进程冷启动。数据库校验值在测试前后一致。
- 额外压力测试在临时空 HOME 下启动了先前的 cc9d99e3。两组完整测试的冷启动 p95 为 2647、2427 ms，详见本机 wa-diff-ux-v2-bench-tuned-*.json。另一次运行在第 5 轮滚动时窗口被系统遮挡，WebKit 停止派发帧，未形成完整结果。初次创建 WebKit 数据及系统繁忙时仍可能超出 2 秒。所有失败记录单独保留。
- 2000 行快速滚动结束即刻最高读数为 213.43 MB。亮屏压力测试中瞬时用量曾超过 1.2 GB。排查期间另一次采样中，WebKit 内容进程从 963 MB 在约 3 秒后回落至 176 MB。此读数与静置 500 行的门槛分开报告。

~~~bash
RUN=$(mktemp -d)
mkdir -p "$RUN/release"
ln -s "$APP/Contents/MacOS/wa-diff" "$RUN/release/wa-diff"
CARGO_TARGET_DIR="$RUN" scripts/bench/run_30repo_bench.sh --runs 5 --no-build --report "$RUN/bench.json"
cargo test --manifest-path src-tauri/Cargo.toml --test workspace_intake_and_hardening_integration prescan_30_real_repositories -- --nocapture
~~~

## 备份和安装

只在独立测试和只读审计通过、发布获批后进行。先退出 wa-diff，将下面的命令作为 Bash 脚本运行，保留输出的备份路径。使用 SQLite 的 .backup 获取一致快照。此处使用普通连接以便 SQLite 为 WAL 模式数据库创建临时共享内存文件。先验证新包，再将旧包移出应用程序目录。保留原来的 GitHub Desktop 和所有目标仓库。重新构建时核对新哈希并重新验收。

~~~bash
export APP="$PWD/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/wa-diff.app"
export EXPECTED=7191935922500b050f786520bd311527701a8d167489c21a119f712d9244cc0f
set -euo pipefail
umask 077
LIVE=/Applications/wa-diff.app
SUPPORT="$HOME/Library/Application Support/wa-diff"
DB="$SUPPORT/wa-diff.db"
if pgrep -x wa-diff >/dev/null; then echo "应用仍在运行，请先退出。" >&2; exit 1; fi
test -d "$LIVE"
test ! -L "$LIVE"
test -f "$DB"
test "$(shasum -a 256 "$APP/Contents/MacOS/wa-diff" | cut -d' ' -f1)" = "$EXPECTED"
codesign --verify --deep --strict "$APP"
codesign --verify --deep --strict "$LIVE"
mkdir -p "$SUPPORT/backups"
SAVE=$(mktemp -d "$SUPPORT/backups/ux-v2-$(date +%Y%m%d-%H%M%S).XXXXXX")
printf 'Backup %s\n' "$SAVE"
sqlite3 "$DB" ".backup '$SAVE/wa-diff.db'"
chmod 600 "$SAVE/wa-diff.db"
test "$(sqlite3 "$SAVE/wa-diff.db" 'PRAGMA integrity_check;')" = ok
verify_rows () {
  sqlite3 "$DB" "ATTACH DATABASE '$SAVE/wa-diff.db' AS original;
  SELECT (SELECT COUNT(*) FROM workspaces)=(SELECT COUNT(*) FROM original.workspaces)
  AND (SELECT COUNT(*) FROM repos)=(SELECT COUNT(*) FROM original.repos)
  AND (SELECT COUNT(*) FROM annotations)=(SELECT COUNT(*) FROM original.annotations)
  AND (SELECT COUNT(*) FROM viewed_states)=(SELECT COUNT(*) FROM original.viewed_states)
  AND (SELECT COUNT(*) FROM preferences)=(SELECT COUNT(*) FROM original.preferences);"
}
test "$(verify_rows)" = 1
STAGE=$(mktemp -d /Applications/.wa-diff-stage.XXXXXX)
ditto "$APP" "$STAGE/wa-diff.app"
codesign --verify --deep --strict "$STAGE/wa-diff.app"
cmp "$APP/Contents/MacOS/wa-diff" "$STAGE/wa-diff.app/Contents/MacOS/wa-diff"
if pgrep -x wa-diff >/dev/null; then exit 1; fi
mv "$LIVE" "$SAVE/wa-diff-v1.app"
if ! mv "$STAGE/wa-diff.app" "$LIVE" || ! codesign --verify --deep --strict "$LIVE"; then
  if test -d "$LIVE"; then mv "$LIVE" "$SAVE/wa-diff-incomplete.app"; fi
  mv "$SAVE/wa-diff-v1.app" "$LIVE"
  exit 1
fi
rmdir "$STAGE"
codesign --verify --deep --strict --verbose=2 "$SAVE/wa-diff-v1.app"
codesign --verify --deep --strict --verbose=2 "$LIVE"
lipo -archs "$LIVE/Contents/MacOS/wa-diff"
shasum -a 256 "$LIVE/Contents/MacOS/wa-diff" "$SAVE/wa-diff-v1.app/Contents/MacOS/wa-diff"
open "$LIVE"
~~~

从 Finder 的「应用程序」或 Dock 打开应用，确认工作区直接进入待审改动。核对监控目录和仓库数、批注、审阅记录、默认编辑器。用 ⌘, 和 ⌘⌥D 分别检查偏好设置与运行日志。用 ⌘O 检查系统选择面板，在隔离测试目录核验单仓库直接进入、父目录预览和取消。验证 ⌘1、⌘P、Esc、⌘⇧N、⌘⇧A 与 ⌘R。编辑测试仓库时留意文字选择、拖放高亮，切换前确认未保存草稿提示。

## 恢复 v1

如果出现数据、权限、响应速度或关键操作回归，退出 wa-diff，再执行恢复。先保留新版和当前数据库。恢复旧数据会使之后的审阅修改暂时不可见，只有确认数据损坏时才需要恢复数据库。v1 原程序 SHA-256 为 e44e94b7ef70a45e46886c62b86e7df680b791b00ad33cc3db526cc4e818ecd7。也可从 3fa8ac7 的独立工作区重建 v1。

~~~bash
set -e
umask 077
: "$SAVE"  # 设为本次安装打印的备份目录
test -n "$SAVE"
if pgrep -x wa-diff >/dev/null; then exit 1; fi
LIVE=/Applications/wa-diff.app
DB="$HOME/Library/Application Support/wa-diff/wa-diff.db"
NOW=$(mktemp -d "$SAVE/before-rollback.XXXXXX")
codesign --verify --deep --strict "$SAVE/wa-diff-v1.app"
sqlite3 "$DB" ".backup '$NOW/wa-diff.db'"
mv "$LIVE" "$NOW/wa-diff-v2.app"
ditto "$SAVE/wa-diff-v1.app" "$LIVE"
codesign --verify --deep --strict "$LIVE"
# 仅在需要回退数据库时预先设置 RESTORE_DB=1
if test "${RESTORE_DB:-0}" = 1; then
  test "$(sqlite3 "$SAVE/wa-diff.db" 'PRAGMA integrity_check;')" = ok
  sqlite3 "$DB" ".restore '$SAVE/wa-diff.db'"
  chmod 600 "$DB"
  sqlite3 "$DB" 'PRAGMA integrity_check;'
fi
open "$LIVE"
~~~

安装和恢复已在临时目录演练，使用原应用副本、签名候选包和测试数据库。恢复后的旧程序逐字节一致，SQLite 完整性检查和仓库计数均通过。

## 七天实际使用记录

安装之日起由 lim 在 5–30 个真实仓库和 AI Worktree 上连续使用 7 天。每天记录是否借助 GitHub Desktop，尤其注明导致切换的任务和阻碍。自动化测试与临时仓库操作不能替代本项。

| 日期 | 添加与收件箱分拣 | 批注与 Markdown 导出 | Stage / Commit / 同步 | 是否切回及原因 |
|---|---|---|---|---|
| 第 1 天 | | | | |
| 第 2 天 | | | | |
| 第 3 天 | | | | |
| 第 4 天 | | | | |
| 第 5 天 | | | | |
| 第 6 天 | | | | |
| 第 7 天 | | | | |
