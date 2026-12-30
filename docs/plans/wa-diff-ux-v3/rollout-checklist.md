# wa-diff UX v3 本机发布与恢复

本次改动采用两层项目树，提交图右侧可以直接查看改动。主改动页的行提交者默认关闭，提交详情中默认开启。保留原有五张业务表，不执行数据库迁移。软件包使用本机 ad hoc 签名，仅供本机安装。

## 构建和复核

在仓库根目录使用 Bash 运行。每次重建后，重新核对候选包 SHA-256 并使用同一份可执行文件完成验收。

~~~bash
set -euo pipefail
export APP="$PWD/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/wa-diff.app"
bun run tauri build --target aarch64-apple-darwin
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
lipo -archs "$APP/Contents/MacOS/wa-diff"
shasum -a 256 "$APP/Contents/MacOS/wa-diff"
scripts/audit/check_licenses.sh
python3 -B scripts/bench/test_scroll_metrics.py
scripts/bench/run_30repo_bench.sh --smoke --no-build --app "$APP"
scripts/bench/run_30repo_bench.sh --runs 5 --no-build --app "$APP" --report .codex/tickets/reviews/wa-diff-ux-v3-bench-release.json
cargo test --manifest-path src-tauri/Cargo.toml --test workspace_intake_and_hardening_integration prescan_30_real_repositories -- --nocapture
~~~

## 验收数据

候选程序 SHA-256 为 `ee1bbe4c48ef35934d6184be03b1039bdf25cf1c28a5ba16244009b810eb7d35`，使用 [2026-12-30 补充决定](acceptance-update.md) 的分级标准。下表为本机构建验证。发布前须核对独立测试与只读审核结论。

| 指标 | v2 关闭 | v3 关闭 | v3 开启 | 上限 |
|---|---:|---:|---:|---:|
| 冷启动 p50 / p95，ms | 599 / 663 | 742 / 921 | 共用启动 | p95 2000 |
| 外部刷新 p50 / p95，ms | 337 / 349 | 327 / 332 | 共用刷新 | p95 2000 |
| 500 行静置峰值，Rust / footprint，MB | 145.13 / 210.46 | 202.52 / 201.72 | 194.24 / 194.24 | 300 |
| 2000 行滚动 P95，ms | 未记录 | 1 | 8 | 33 |
| 2000 行滚动 P99，ms | 未记录 | 2 | 19 | 100 |
| 2000 行滚动最大值，ms | 2 | 2 | 22 | 200 |
| 未缓存 Blame 的最高 p95，ms | — | — | 70.80 | 800 |
| 30 仓库发现 p95，ms | 0.541 | 2.279 | 共用发现 | 1500 |

- 使用 1280×800 Retina、30 个 APFS 仓库、34 个 Worktree 和 10 个有改动的仓库。两种模式各汇总 5 × 40 帧，对原值排序取第 190、198、200 项，表格数值已四舍五入。运行 `python3 -B scripts/bench/test_scroll_metrics.py` 验证边界。旧报告没有逐帧数据，不能从每轮最大值推算新标准。
- 根据使用者的要求，自动基准使用隐藏且不可聚焦的原生 WKWebView。进程在自动测量期间不会激活应用，每次采样均要求窗口隐藏且无焦点。保留真实渲染、键盘交互的无头 WebKit 检查、工作线程、文件系统事件及进程组内存测量。五轮均记录为 `timer_display_asleep`，表示没有收到帧回调，按固定 16 ms 间隔强制布局和测量主线程耗时。此结果不能推断前台帧率。后台窗口的 GPU 分配也可能与前台不同。
- 每轮启动前最多等 60 秒避开其他 CPU 工作，进程启动后不删除慢帧。仅对基准进程阻止系统空闲睡眠，不改变显示器设置。关闭 Blame 的冷启动、刷新、静置与滚动完成后才加载 Blame，开启时使用 Split 和自动换行。两组静置均等待 3.5 秒。常规渲染路径快速滚动后瞬时最高约 332 MB，300 MB 门槛用于 500 行静置。快速跨屏跳动期间源码、作者与行号即时显示，语法颜色在停止滚动时恢复。
- 首次签名后冒烟冷启动耗时 3297 ms，超过 2000 ms。相同程序后续五轮全部通过，另一次冒烟 651 ms 通过。首次启动仍有波动风险。保留主工作区 `.codex/tickets/reviews/wa-diff-ux-v3-hidden-{smoke,release,smoke-repeat}.json`。仅隔离应用数据和日志，真实库 SHA-256 保持不变。
- 长文件复现覆盖 420 行、105 处改动，需核验连续、单文件和提交详情中一次 End 到第 420 行、Home 回顶、滚轮、切换换行和窗口缩窄，并确认没有 ResizeObserver 页面错误。保留旧版失败记录。

## 备份与安装

先检查两份独立报告、截图与性能数据并记录发布决定。确认旧版没有未保存的草稿，正常退出应用后再运行以下脚本。SQLite 在线备份合并 WAL 中已提交的数据。安装失败时还原完整旧包。

~~~bash
set -euo pipefail
umask 077
APP="$PWD/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/wa-diff.app"
LIVE=/Applications/wa-diff.app
SUPPORT="$HOME/Library/Application Support/wa-diff"
DB="$SUPPORT/wa-diff.db"
OLD=7191935922500b050f786520bd311527701a8d167489c21a119f712d9244cc0f
NEW=ee1bbe4c48ef35934d6184be03b1039bdf25cf1c28a5ba16244009b810eb7d35
if pgrep -x wa-diff >/dev/null; then echo "请先退出 wa-diff" >&2; exit 1; fi
test -d "$LIVE" && test ! -L "$LIVE" || exit 1
test -f "$DB"
test "$(shasum -a 256 "$APP/Contents/MacOS/wa-diff" | cut -d' ' -f1)" = "$NEW"
test "$(shasum -a 256 "$LIVE/Contents/MacOS/wa-diff" | cut -d' ' -f1)" = "$OLD"
test "$(lipo -archs "$APP/Contents/MacOS/wa-diff")" = arm64
codesign --verify --deep --strict "$APP"
codesign --verify --deep --strict "$LIVE"
mkdir -p "$SUPPORT/backups"
SAVE=$(mktemp -d "$SUPPORT/backups/ux-v3-$(date +%Y%m%d-%H%M%S).XXXXXX")
printf 'Backup %s\n' "$SAVE"
sqlite3 "$DB" ".backup '$SAVE/wa-diff.db'"
chmod 600 "$SAVE/wa-diff.db"
test "$(sqlite3 "$SAVE/wa-diff.db" 'PRAGMA integrity_check;')" = ok
for table in workspaces repos annotations viewed_states preferences; do
  n=$(sqlite3 "$DB" "SELECT count(*) FROM $table")
  test "$n" = "$(sqlite3 "$SAVE/wa-diff.db" "SELECT count(*) FROM $table")"
  printf '%s %s\n' "$table" "$n"
done
ditto "$LIVE" "$SAVE/wa-diff-v2.app"
codesign --verify --deep --strict "$SAVE/wa-diff-v2.app"
cmp "$LIVE/Contents/MacOS/wa-diff" "$SAVE/wa-diff-v2.app/Contents/MacOS/wa-diff"
STAGE=$(mktemp -d /Applications/.wa-diff-stage.XXXXXX)
ditto "$APP" "$STAGE/wa-diff.app"
codesign --verify --deep --strict "$STAGE/wa-diff.app"
cmp "$APP/Contents/MacOS/wa-diff" "$STAGE/wa-diff.app/Contents/MacOS/wa-diff"
if pgrep -x wa-diff >/dev/null; then exit 1; fi
mv "$LIVE" "$STAGE/previous.app"
if ! mv "$STAGE/wa-diff.app" "$LIVE" || ! codesign --verify --deep --strict "$LIVE" ||
   ! cmp "$APP/Contents/MacOS/wa-diff" "$LIVE/Contents/MacOS/wa-diff"; then
  if test -d "$LIVE"; then mv "$LIVE" "$SAVE/wa-diff-incomplete.app"; fi
  mv "$STAGE/previous.app" "$LIVE"
  exit 1
fi
mv "$STAGE/previous.app" "$SAVE/original.app"
rmdir "$STAGE"
shasum -a 256 "$LIVE/Contents/MacOS/wa-diff"
~~~

## 安装后检查

本次安装只做后台校验，不自动拉起窗口。下列需要前台交互的步骤留到正常使用时验证。

- 从 Finder 或 Dock 启动，核对工作区、仓库、已审阅记录、批注和默认编辑器。重启后确认记住上次可用的 Worktree。
- 用 ⌘1 切换筛选，⌘O 打开原生选择框并取消，⌘, 打开偏好设置，⌘P 打开文件树并检查完整 Blame 和历史，Esc 返回。用 ⌘⇧N 查看全部仓库批注，⌘R 刷新。
- 用 Finder 拖入隔离的多仓库父目录，确认有拖放反馈、出现预览且取消后未增加监控目录。检查提交图点击、父提交、展开、主改动页 Blame 与草稿保护。
- 使用后复查 SQLite 完整性和记录。遇到权限、数据、核心功能或性能回归时立即回退。

## 回退

使用上面输出的备份目录作为 SAVE。正常退出应用，保留新包和当前数据库。v2 可以直接读取现有数据。仅在已确认数据库损坏时恢复备份，恢复会回退快照之后的改动。

~~~bash
set -euo pipefail
umask 077
: "${SAVE:?请设置备份目录 SAVE}"
if pgrep -x wa-diff >/dev/null; then exit 1; fi
LIVE=/Applications/wa-diff.app
DB="$HOME/Library/Application Support/wa-diff/wa-diff.db"
codesign --verify --deep --strict "$SAVE/wa-diff-v2.app"
test "$(shasum -a 256 "$SAVE/wa-diff-v2.app/Contents/MacOS/wa-diff" | cut -d' ' -f1)" = 7191935922500b050f786520bd311527701a8d167489c21a119f712d9244cc0f
NOW=$(mktemp -d "$SAVE/rollback.XXXXXX")
for suffix in '' -wal -shm; do
  if [[ -f "$DB$suffix" ]]; then ditto "$DB$suffix" "$NOW/wa-diff.db$suffix"; fi
done
mv "$LIVE" "$NOW/wa-diff-v3.app"
if ! ditto "$SAVE/wa-diff-v2.app" "$LIVE" || ! codesign --verify --deep --strict "$LIVE"; then
  if test -d "$LIVE"; then mv "$LIVE" "$NOW/incomplete.app"; fi
  mv "$NOW/wa-diff-v3.app" "$LIVE"
  exit 1
fi
if [[ "${RESTORE_DB:-0}" = 1 && "$(sqlite3 "$DB" 'PRAGMA integrity_check;')" != ok ]]; then
  test "$(sqlite3 "$SAVE/wa-diff.db" 'PRAGMA integrity_check;')" = ok
  for suffix in '' -wal -shm; do
    if [[ -f "$DB$suffix" ]]; then mv "$DB$suffix" "$NOW/damaged.db$suffix"; fi
  done
  ditto "$SAVE/wa-diff.db" "$DB"
  chmod 600 "$DB"
fi
test "$(sqlite3 "$DB" 'PRAGMA integrity_check;')" = ok
~~~

## 七天实际使用记录

每天记录项目切换、提交图、行提交者、草稿和数据保留情况。有异常时写明复现步骤和处理结果。自动化验收无法替代日常使用。

| 天数 | 日期 | 日常使用及发现 | 处理结果 |
|---|---|---|---|
| 1 | | | |
| 2 | | | |
| 3 | | | |
| 4 | | | |
| 5 | | | |
| 6 | | | |
| 7 | | | |
