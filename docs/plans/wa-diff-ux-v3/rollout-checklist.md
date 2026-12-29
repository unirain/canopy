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
scripts/bench/run_30repo_bench.sh --smoke --no-build --app "$APP"
scripts/bench/run_30repo_bench.sh --runs 5 --no-build --app "$APP" --report .codex/tickets/reviews/wa-diff-ux-v3-bench-release.json
cargo test --manifest-path src-tauri/Cargo.toml --test workspace_intake_and_hardening_integration prescan_30_real_repositories -- --nocapture
~~~

## 验收数据

发布候选程序的 SHA-256 为 `ad7b3cc0b6baaf006def091ef58c0f5d021b404b6d1f05505324e33387ae711b`。本机为 Apple Silicon，1280×800 Retina。每轮使用 30 个 APFS 仓库、34 个 Worktree 和 10 个有改动的仓库。两个文件各有 10 次不同作者和时间的提交。冷启动、刷新和常规滚动完成后才开始加载 Blame。两组静置测量都等待 3.5 秒。开启 Blame 时使用 Split 和自动换行。

| 指标 | v2 关闭 | v3 关闭 | v3 开启 | 上限 |
|---|---:|---:|---:|---:|
| 冷启动 p50 / p95，ms | 599 / 663 | 1051 / 1385 | 共用启动阶段 | p95 2000 |
| 外部改动刷新 p50 / p95，ms | 337 / 349 | 347 / 511 | 共用刷新阶段 | p95 2000 |
| 500 行静置内存峰值，Rust / footprint，MB | 145.13 / 210.46 | 286.78 / 286.85 | 279.75 / 279.74 | 300 |
| 2000 行滚动最长耗时，ms | 2 | 11 | 72 | 100 |
| 每轮 5 次未缓存 Blame 的最高 p95，ms | — | — | 160.77 | 800 |
| 30 仓库发现 p95，ms | 0.541 | 0.898 | 共用发现阶段 | 1500 |

五轮数据保存在本机 `.codex/tickets/reviews/wa-diff-ux-v3-bench-release.json`。v2 在显示器休眠时使用 `timer_display_asleep`。本次五轮使用相同的 16 ms 计时、40 步滚动和强制布局算法，显示器无刷新时标为 `timer_display_asleep`，其余主动选择计时器的样本标为 `timer_requested`，不改变用户的显示器状态。固定间隔耗时衡量主线程阻塞，不能推断屏幕实际刷新帧率。可追加 `--sampling auto` 复测原来的自动选择方式。启动前等待临时仓库写入完成，冷启动从进程创建起算。测试进程使用隔离 HOME。

**风险和排查记录**
- 分析了前一版本切换后过早采样导致的瞬时内存偏高。新版本记录了静置和滚动后两种数据。上表的内存门槛只针对静置。关闭 Blame 的 2000 行快速滚动结束时，原渲染路径的瞬时占用最高约 1224 MB。切到仅有行提交者的视图时释放不再需要的 Shiki Worker，避免旧版本在两个渲染器之间切换后持续占用内存。
- 在旧版同时运行时测到一次真实库指纹变化，仓库记录时间戳更新，完整性检查为 ok。未覆盖用户数据。排除这一轮，正常退出旧版，并为各轮基准进程分配临时 HOME。上表五轮真实库 SHA-256 保持一致。
- 主机负载会影响读数。在不同负载下的早期样本及额外自动模式中有超限，保留所有失败报告。返工前的候选包 be5d8dac 在自动模式一次测到冷启动 2632 ms、关闭 Blame 时静置 311.28 MB、开启后滚动最长 343 ms。修复前独立冒烟测到 305.02 MB。修复后候选包 ad7b3cc0 在固定间隔冒烟测试为 213.39 MB。修复后的额外自动模式单轮中内存 204.05 MB，滚动最长 137 ms，仍有偶发卡顿。该次两个视图的驱动均为 timer_display_asleep。详见本地 wa-diff-ux-v3-rework1-auto.json。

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
NEW=ad7b3cc0b6baaf006def091ef58c0f5d021b404b6d1f05505324e33387ae711b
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
