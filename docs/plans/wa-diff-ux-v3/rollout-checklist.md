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
caffeinate -du scripts/bench/run_30repo_bench.sh --smoke --no-build --app "$APP"
caffeinate -du scripts/bench/run_30repo_bench.sh --runs 5 --no-build --app "$APP" --report .codex/tickets/reviews/wa-diff-ux-v3-bench-release.json
cargo test --manifest-path src-tauri/Cargo.toml --test workspace_intake_and_hardening_integration prescan_30_real_repositories -- --nocapture
~~~

## 验收数据

候选程序 SHA-256 为 `9266ed2d3a1e160172e290f24d7b7e371d8a965668715fdcde7df3b193f9bcf3`，使用 [2026-12-30 补充决定](acceptance-update.md) 的分级标准。下表为本机构建验证。发布前须核对独立测试与只读审核结论。

| 指标 | v2 关闭 | v3 关闭 | v3 开启 | 上限 |
|---|---:|---:|---:|---:|
| 冷启动 p50 / p95，ms | 599 / 663 | 820 / 1012 | 共用启动 | p95 2000 |
| 外部刷新 p50 / p95，ms | 337 / 349 | 336 / 346 | 共用刷新 | p95 2000 |
| 500 行静置峰值，Rust / footprint，MB | 145.13 / 210.46 | 207.05 / 206.83 | 283.04 / 282.94 | 300 |
| 2000 行滚动 P95，ms | 未记录 | 2 | 9 | 33 |
| 2000 行滚动 P99，ms | 未记录 | 10 | 21 | 100 |
| 2000 行滚动最大值，ms | 2 | 12 | 22 | 200 |
| 未缓存 Blame 的最高 p95，ms | — | — | 51.68 | 800 |
| 30 仓库发现 p95，ms | 0.541 | 2.279 | 共用发现 | 1500 |

- 在 1280×800 Retina 上测量 30 个 APFS 仓库、34 个 Worktree、10 个有改动的仓库。首轮冒烟与五轮独立启动均通过。两种模式分别汇总 5 × 40 帧，按原始值排序取第 190、198 和 200 项，表格数值已四舍五入。运行 `python3 -B scripts/bench/test_scroll_metrics.py` 可验证判定边界。旧报告缺少逐帧数据，不能用各轮最大值重新推算。
- 采用固定 16 ms 间隔、40 步强制布局，测量主线程耗时。v2 为 `timer_display_asleep`，本次五轮为 `timer_requested`。若需使用可见窗口的刷新回调，追加 `--sampling auto`。测试期间仅临时阻止系统空闲睡眠，测试进程结束后解除。脚本等待测试进程报告的超时与各项性能门槛分别判定。每轮启动前最多等待 60 秒避开其他 CPU 工作。启动后不重试、不剔除慢帧。
- 关闭 Blame 的启动、刷新、静置及滚动完成后才加载 Blame。开启时使用 Split 和自动换行，两侧各来自真实 Git 数据，静置均等待 3.5 秒。快速滚动结束时常规渲染路径瞬时读数最高约 1221 MB，需留意大文件连续切换时的内存压力。表中 300 MB 对应 500 行静置时应用及辅助进程合计。
- 原始证据在主工作区 `.codex/tickets/reviews/wa-diff-ux-v3-graded-release.json`。运行时只隔离应用数据和日志，真实库 SHA-256 未变。之前的 0ceb37f0 候选在不同负载下有超时和长帧记录，旧数据仍保留。
- 长文件复现覆盖 420 行、105 处改动，连续、单文件、提交详情首次 End 均可看到第 420 行。复测需检查 Home、滚轮、切换换行、横向滚动后点击末行，以及 WebKit 页面错误。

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
NEW=9266ed2d3a1e160172e290f24d7b7e371d8a965668715fdcde7df3b193f9bcf3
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
open "$LIVE"
~~~

## 安装后检查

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
open "$LIVE"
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
