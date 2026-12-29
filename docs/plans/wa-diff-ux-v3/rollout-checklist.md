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

候选包 SHA-256 为 `0ceb37f0b7769cd028caf3aa3c0bfed5f4aa8f4597f010a80cad22232dc7e980`。当前记录只限于候选包，不能作为安装授权。正式发布须另行查验最新的独立报告。

使用 Apple Silicon、1280×800 Retina、30 个 APFS 仓库、34 个 Worktree 和 10 个有改动的仓库。两个目标文件各有 10 次不同时间和作者的提交。关闭 Blame 的冷启动、静置、外部编辑和滚动全部完成后才启动第二阶段，启用 Split 和自动换行。两组静置时间均为 3.5 秒。共用原 16 ms、40 步、强制布局的计时方案。有刷新回调时主动使用该算法会标记 `timer_requested`，无回调时标记 `timer_display_asleep`。使用 `--sampling auto` 可根据回调状态自动选择 rAF 或计时器。每轮启动前最多等 60 秒让其他 CPU 工作结束，启动后不重试、不去除慢帧。保留日常用户环境，仅把本应用的数据库和日志目录隔离到临时目录。

| 指标 | v2 基线 | v3 第一组 5 轮 | v3 第二组 5 轮 | 上限 |
|---|---:|---:|---:|---:|
| 冷启动 p50 / p95，ms | 599 / 663 | 1052 / 1727 | 1340 / 1522 | p95 2000 |
| 外部改动刷新 p50 / p95，ms | 337 / 349 | 333 / 450 | 341 / 634 | p95 2000 |
| 关闭 Blame，500 行静置峰值，Rust / footprint，MB | 145.13 / 210.46 | 310.08 / 281.52 | 308.77 / 304.24 | 300 |
| 开启 Blame，500 行静置峰值，Rust / footprint，MB | — | 240.02 / 240.02 | 238.54 / 238.54 | 300 |
| 关闭 Blame，2000 行最长滚动耗时，ms | 2 | 39 | 211 | 100 |
| 开启 Blame，2000 行最长滚动耗时，ms | — | 22 | 484 | 100 |
| 每轮 5 次未缓存 Blame 的最高 p95，ms | — | 156.68 | 322.70 | 800 |
| 30 仓库发现 p95，ms | 0.541 | 0.898 | 0.604 | 1500 |

**结果与风险**

- 两组均有超限，暂缓安装。首次签名启动另测到 2861 ms，第二次冒烟为 1056 ms。快速滚动结束时常规渲染路径的瞬时内存峰值约 1187 MB，表中列出的是静置时的进程组总量。仓库发现时间来自同版本扫描代码的两次独立五轮测试。
- 原始数据在主工作区 `.codex/tickets/reviews/` 下的 `wa-diff-ux-v3-data-only-release.json` 和 `wa-diff-ux-v3-standard-release.json`。两次测试中数据库 SHA-256 均未改变。旧版同时运行的早期样本曾测到仓库记录时间戳变化，数据库完整性检查为 ok，该样本未用于本次比较。
- 首轮复核发现 Hunk 按钮裁切，已将横向滚动限制在代码区域。第二轮发现 WebKit 横向滚动条会拦截末行点击，已保留底部空间。锁定的四个验收测试文件未发生变化。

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
NEW=0ceb37f0b7769cd028caf3aa3c0bfed5f4aa8f4597f010a80cad22232dc7e980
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
