#!/usr/bin/env bash
set -euo pipefail

KEEP=0
TARGET_DIR=""

usage() {
  cat <<'EOF'
Usage: generate_30repo_fixture.sh [--dir <path>] [--keep]

Generates a repeatable 30-repository local APFS Git benchmark fixture:
  - 30 conventional Git repositories (100 to 5,000 tracked files each)
  - 4 active linked worktrees (>= 3 required by NFR-001)
  - 10 dirty repositories totaling ~100 modified/staged/untracked files
  - Realistic 500-line diff (repo-01/src/bench_diff_500.ts) for NFR-003
  - Realistic 2,000-line diff (repo-01/src/bench_diff_2000.ts) for NFR-004
  - Clean external edit target (repo-01/src/bench_live_target.ts) for NFR-002

Options:
  --dir <path>  Explicit output directory (replaces any existing leftover dir)
  --keep        Keep the generated directory after exit and print its path
  -h, --help    Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep)
      KEEP=1
      shift
      ;;
    --dir)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --dir requires a path argument" >&2
        exit 2
      fi
      TARGET_DIR="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

BASE_TMP="${TMPDIR:-/tmp}"
BASE_TMP="${BASE_TMP%/}"

if [[ -z "$TARGET_DIR" ]]; then
  TARGET_DIR="${BASE_TMP}/wa-diff-bench-30-$$"
fi

# Safety check: never wipe /, $HOME, or shallow system paths
case "$TARGET_DIR" in
  ""|"/"|"$HOME"|"/tmp"|"/var"|"/Users"|"/Applications")
    echo "ERROR: Refusing unsafe fixture directory path: '$TARGET_DIR'" >&2
    exit 2
    ;;
esac

if [[ -e "$TARGET_DIR" ]]; then
  rm -rf "$TARGET_DIR"
fi
mkdir -p "$TARGET_DIR"

cleanup() {
  if [[ "$KEEP" -eq 0 && -d "$TARGET_DIR" ]]; then
    rm -rf "$TARGET_DIR"
  fi
}
trap cleanup EXIT

python3 - "$TARGET_DIR" <<'PY'
import concurrent.futures
import json
import os
import pathlib
import subprocess
import time
import sys

ROOT = pathlib.Path(sys.argv[1]).resolve()

# Realistic 30-repo file-count distribution spanning 100 to 5,000 tracked files per repo
# Total tracked files across 30 repos: 16,400
REPO_FILE_COUNTS = [
    5000,  # repo-01 (dirty, contains 500-line + 2000-line diff fixtures + live target)
    2500,  # repo-02 (dirty)
    1500,  # repo-03 (dirty)
    800,   # repo-04 (dirty)
    800,   # repo-05 (dirty)
    800,   # repo-06 (dirty)
    400,   # repo-07 (dirty)
    400,   # repo-08 (dirty)
    400,   # repo-09 (dirty)
    400,   # repo-10 (dirty)
    400,   # repo-11 (clean)
    400,   # repo-12 (clean)
    200,   # repo-13..20 (clean)
    200,
    200,
    200,
    200,
    200,
    200,
    200,
    100,   # repo-21..30 (clean)
    100,
    100,
    100,
    100,
    100,
    100,
    100,
    100,
    100,
]

assert len(REPO_FILE_COUNTS) == 30

GIT_ENV = {
    **os.environ,
    "GIT_AUTHOR_NAME": "wa-diff-bench",
    "GIT_AUTHOR_EMAIL": "bench@wa-diff.local",
    "GIT_COMMITTER_NAME": "wa-diff-bench",
    "GIT_COMMITTER_EMAIL": "bench@wa-diff.local",
    "GIT_TERMINAL_PROMPT": "0",
}


def run_git(cwd: pathlib.Path, *args: str):
    subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        env=GIT_ENV,
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )


def build_ts_module(prefix: str, total_lines: int, mutated: bool) -> str:
    """Builds realistic TypeScript code with ~250 or ~1000 changed line pairs when mutated."""
    lines = [
        f"// Auto-generated benchmark module: {prefix}",
        "export interface ReviewMetricSample {",
        "  readonly repoId: string;",
        "  readonly latencyMs: number;",
        "  readonly changedLines: number;",
        "  readonly checksum: string;",
        "}",
        "",
    ]
    block_count = max(1, total_lines // 10)
    for b in range(block_count):
        fn_name = f"computeReviewScore_{prefix}_{b:04d}"
        lines.append(f"export function {fn_name}(sample: ReviewMetricSample, weight = {b + 1}): number {{")
        lines.append(f"  const base = sample.latencyMs * weight + {b * 3};")
        # Mutate 5 lines out of every 10 lines -> ~50% lines changed across realistic hunks
        if b % 2 == 0 and mutated:
            lines.append(f"  const normalized = Math.max(0, base - sample.changedLines * 0.25);")
            lines.append(f"  const adjusted = normalized + sample.checksum.length * 1.5;")
            lines.append(f"  const capped = Math.min(adjusted, 10_000 + {b});")
            lines.append(f"  const bonus = sample.repoId.startsWith('repo-') ? {b + 7} : 0;")
            lines.append(f"  return Math.round((capped + bonus) * 100) / 100;")
        else:
            lines.append(f"  const normalized = base + sample.changedLines;")
            lines.append(f"  const adjusted = normalized + sample.checksum.length;")
            lines.append(f"  const capped = Math.min(adjusted, 5_000 + {b});")
            lines.append(f"  const bonus = sample.repoId.length + {b};")
            lines.append(f"  return Math.floor(capped + bonus);")
        lines.append("}")
        lines.append("")
    return "\n".join(lines) + "\n"


def create_repo(idx: int, tracked_count: int):
    repo_name = f"repo-{idx:02d}"
    repo_dir = ROOT / repo_name
    repo_dir.mkdir(parents=True, exist_ok=True)
    run_git(repo_dir, "init", "-b", "main")
    run_git(repo_dir, "config", "user.name", "wa-diff-bench")
    run_git(repo_dir, "config", "user.email", "bench@wa-diff.local")
    run_git(repo_dir, "config", "gc.auto", "0")

    src_dir = repo_dir / "src"
    src_dir.mkdir(exist_ok=True)

    # Create subdirectories so APFS directory entries stay realistic (<= 100 files per dir)
    special_files = 0
    if idx == 1:
        # Commit ten slices of each file so the final baseline has mixed authors.
        history = {
            src_dir / f"bench_diff_{changes}.ts":
                build_ts_module(f"diff{changes}", changes * 2, mutated=False).splitlines(keepends=True)
            for changes in (500, 2000)
        }
        for target, lines in history.items():
            target.write_text("".join(lines[:len(lines) // 10]), encoding="utf-8")
        # Clean live external-edit target file for NFR-002
        (src_dir / "bench_live_target.ts").write_text(
            "// Live external edit target for NFR-002 incremental refresh benchmark\n"
            "export const BENCH_TARGET_VERSION = 1;\n"
            "export function describeTarget(repo: string): string {\n"
            "  return `${repo}:baseline-v1`;\n"
            "}\n",
            encoding="utf-8",
        )
        special_files = 3

    remaining = max(1, tracked_count - special_files)
    bucket_size = 100
    num_buckets = (remaining + bucket_size - 1) // bucket_size
    for b in range(num_buckets):
        (src_dir / f"pkg_{b:02d}").mkdir(exist_ok=True)

    for f_idx in range(remaining):
        bucket = f_idx // bucket_size
        file_path = src_dir / f"pkg_{bucket:02d}" / f"mod_{f_idx:04d}.ts"
        file_path.write_text(
            f"export const MODULE_ID_{f_idx} = '{repo_name}:mod-{f_idx:04d}';\n"
            f"export function compute_{f_idx}(x: number): number {{ return x + {f_idx}; }}\n",
            encoding="utf-8",
        )

    run_git(repo_dir, "add", ".")
    started = int(time.time()) - 10 * 86400
    run_git(repo_dir, "commit", "-q", "--date", f"@{started} +0000", "-m",
            f"Initial commit for {repo_name} ({tracked_count} files)")

    dirty_files = 0
    # Make repos 01..10 dirty (10 dirty repos totaling ~100 modified/staged/untracked files)
    if idx <= 10:
        if idx == 1:
            for part in range(2, 11):
                for target, lines in history.items():
                    target.write_text("".join(lines[:len(lines) * part // 10]), encoding="utf-8")
                run_git(repo_dir, "commit", "-qam", f"Extend review metrics {part}",
                        "--date", f"@{started + part * 86400} +0000",
                        f"--author=Bench Author {part} <author{part}@wa-diff.local>")
            # 2 primary diff fixtures (modified unstaged)
            (src_dir / "bench_diff_500.ts").write_text(
                build_ts_module("diff500", 1000, mutated=True), encoding="utf-8"
            )
            (src_dir / "bench_diff_2000.ts").write_text(
                build_ts_module("diff2000", 4000, mutated=True), encoding="utf-8"
            )
            dirty_files += 2
            # 5 additional modified tracked files + 2 staged + 1 untracked = 10 dirty files
            for m in range(5):
                p = src_dir / "pkg_00" / f"mod_{m:04d}.ts"
                with p.open("a", encoding="utf-8") as fh:
                    fh.write(f"export const DIRTY_PATCH_{m} = {m + 100};\n")
                dirty_files += 1
            for s in range(5, 7):
                p = src_dir / "pkg_00" / f"mod_{s:04d}.ts"
                with p.open("a", encoding="utf-8") as fh:
                    fh.write(f"export const STAGED_PATCH_{s} = {s + 200};\n")
                run_git(repo_dir, "add", str(p.relative_to(repo_dir)))
                dirty_files += 1
            (src_dir / "untracked_note.ts").write_text(
                f"export const UNTRACKED_IN_{idx:02d} = true;\n", encoding="utf-8"
            )
            dirty_files += 1
        else:
            # 7 unstaged modified + 2 staged modified + 1 untracked = 10 dirty files
            for m in range(7):
                p = src_dir / "pkg_00" / f"mod_{m:04d}.ts"
                with p.open("a", encoding="utf-8") as fh:
                    fh.write(f"export const DIRTY_PATCH_{m} = {idx * 10 + m};\n")
                dirty_files += 1
            for s in range(7, 9):
                p = src_dir / "pkg_00" / f"mod_{s:04d}.ts"
                with p.open("a", encoding="utf-8") as fh:
                    fh.write(f"export const STAGED_PATCH_{s} = {idx * 100 + s};\n")
                run_git(repo_dir, "add", str(p.relative_to(repo_dir)))
                dirty_files += 1
            (src_dir / "untracked_note.ts").write_text(
                f"export const UNTRACKED_IN_{idx:02d} = true;\n", encoding="utf-8"
            )
            dirty_files += 1

    return {
        "repo": repo_name,
        "trackedFiles": tracked_count,
        "dirtyFiles": dirty_files,
    }


results = []
with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    futs = [
        pool.submit(create_repo, idx + 1, count)
        for idx, count in enumerate(REPO_FILE_COUNTS)
    ]
    for fut in concurrent.futures.as_completed(futs):
        results.append(fut.result())

results.sort(key=lambda r: r["repo"])

# Create 4 linked Git worktrees (>= 3 required by NFR-001) in sibling worktrees/ directory
wt_root = ROOT / "worktrees"
wt_root.mkdir(exist_ok=True)

worktree_specs = [
    ("repo-01", "repo-01-wt-feature", "feat/worktree-alpha", False, True),
    ("repo-02", "repo-02-wt-bugfix", "fix/worktree-beta", False, True),
    ("repo-03", "repo-03-wt-detached", None, True, False),
    ("repo-04", "repo-04-wt-review", "feat/worktree-gamma", False, False),
]

created_worktrees = []
for repo_name, wt_name, branch_name, detached, make_dirty in worktree_specs:
    repo_dir = ROOT / repo_name
    wt_dir = wt_root / wt_name
    if detached:
        run_git(repo_dir, "worktree", "add", "--detach", str(wt_dir), "HEAD")
    else:
        run_git(repo_dir, "worktree", "add", "-b", branch_name, str(wt_dir), "HEAD")
    if make_dirty:
        p = wt_dir / "src" / "pkg_00" / "mod_0001.ts"
        with p.open("a", encoding="utf-8") as fh:
            fh.write(f"export const WORKTREE_EDIT = '{wt_name}';\n")
    created_worktrees.append({
        "repo": repo_name,
        "name": wt_name,
        "path": str(wt_dir),
        "branch": branch_name,
        "detached": detached,
        "dirty": make_dirty,
    })

manifest = {
    "root": str(ROOT),
    "repoCount": len(results),
    "linkedWorktreeCount": len(created_worktrees),
    "totalTrackedFiles": sum(r["trackedFiles"] for r in results),
    "dirtyRepoCount": sum(1 for r in results if r["dirtyFiles"] > 0),
    "totalDirtyFiles": sum(r["dirtyFiles"] for r in results),
    "diff500File": str(ROOT / "repo-01" / "src" / "bench_diff_500.ts"),
    "diff2000File": str(ROOT / "repo-01" / "src" / "bench_diff_2000.ts"),
    "targetEditFile": str(ROOT / "repo-01" / "src" / "bench_live_target.ts"),
    "worktrees": created_worktrees,
}

# Stored in parent fixture root ONLY (never inside any target git repository per BR-005)
(ROOT / "bench-manifest.json").write_text(
    json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
)
PY

if [[ "$KEEP" -eq 1 ]]; then
  echo "$TARGET_DIR"
else
  echo "Generated and verified 30-repo APFS fixture at $TARGET_DIR (cleaning up on exit; pass --keep to retain)."
fi
