#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT_DIR/src-tauri/target}"

RUNS=1
MODE="smoke"
NO_BUILD=0
HOLD_MS=0
REPORT_JSON=""
BIN_PATH=""
# Reproduce the v2 timer protocol without changing the host's display settings.
# --sampling auto additionally supports measuring native foreground rAF frames.
export WA_DIFF_BENCH_SAMPLING=timer

usage() {
  cat <<'EOF'
Usage: run_30repo_bench.sh [--smoke | --runs N] [--no-build] [--app <bundle> | --bin <exe>] [--sampling timer|auto] [--report <json-path>] [--hold-ms N]

Builds the real Tauri v2 macOS arm64 release binary (with embedded Vite dist),
generates a real 30-repo APFS fixture, runs cold starts measuring:
  - NFR-001: Cold start to interactive 30-repo Radar + diff (p95 <= 2000 ms)
  - NFR-001: External file edit -> FSEvents -> UI paint latency (p95 <= 2000 ms)
  - NFR-001: Summed macOS phys_footprint across wa-diff + WebKit helpers (<= 300 MB)
             cross-checked with /usr/bin/footprint
  - NFR-001: 2,000-line diff scroll smoothness (P95 <= 33 / P99 <= 100 / max <= 200 ms)
  - Blame ON: Split with wrapping, uncached fetch p95 <= 800 ms, idle <= 300 MB,
    same scroll limits with independent /usr/bin/footprint sampling
  - A-SPEC-01: @pierre/diffs Shiki Web Worker active inside macOS WKWebView
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --smoke)
      MODE="smoke"
      RUNS=1
      shift
      ;;
    --runs)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --runs requires a positive integer" >&2
        exit 2
      fi
      MODE="runs"
      RUNS="$2"
      shift 2
      ;;
    --sampling)
      case "${2:-}" in
        auto|timer) WA_DIFF_BENCH_SAMPLING="$2" ;;
        *) echo "Expected --sampling timer or auto" >&2; exit 2 ;;
      esac
      shift 2
      ;;
    --app|--bin)
      if [[ $# -lt 2 || -z "$2" || -n "$BIN_PATH" ]]; then
        echo "ERROR: --app or --bin requires one explicit path" >&2
        exit 2
      fi
      BIN_PATH="$2"
      if [[ "$1" == --app ]]; then BIN_PATH="$2/Contents/MacOS/wa-diff"; fi
      NO_BUILD=1
      shift 2
      ;;
    --no-build)
      NO_BUILD=1
      shift
      ;;
    --report)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --report requires a file path" >&2
        exit 2
      fi
      REPORT_JSON="$2"
      shift 2
      ;;
    --hold-ms)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --hold-ms requires milliseconds" >&2
        exit 2
      fi
      HOLD_MS="$2"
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

if ! [[ "$RUNS" =~ ^[1-9][0-9]*$ ]]; then
  echo "ERROR: --runs must be a positive integer, got '$RUNS'" >&2
  exit 2
fi

if [[ "$NO_BUILD" -eq 0 ]]; then
  (cd "$ROOT_DIR" && CARGO_TARGET_DIR="$TARGET_DIR" bun run tauri build --target aarch64-apple-darwin --bundles app)
fi
BIN_PATH="${BIN_PATH:-$TARGET_DIR/aarch64-apple-darwin/release/bundle/macos/wa-diff.app/Contents/MacOS/wa-diff}"

if [[ ! -x "$BIN_PATH" ]]; then
  echo "ERROR: Compiled wa-diff binary not found or not executable at $BIN_PATH" >&2
  exit 1
fi

# Never start older packages that activate a foreground window on every run.
if ! LC_ALL=C grep -aFq WA_DIFF_HIDDEN_BENCH_V1 "$BIN_PATH"; then
  echo "ERROR: Candidate lacks background benchmark support; rebuild it before testing." >&2
  exit 1
fi

BIN_SHA="$(shasum -a 256 "$BIN_PATH" | cut -d ' ' -f 1)"
echo "Executable: $BIN_PATH (sha256 $BIN_SHA)"
live_db_sha() {
  local db="$HOME/Library/Application Support/wa-diff/wa-diff.db"
  if [[ -f "$db" ]]; then shasum -a 256 "$db" | cut -d ' ' -f 1; else echo absent; fi
}
DB_BEFORE="$(live_db_sha)"

BASE_TMP="${TMPDIR:-/tmp}"
BASE_TMP="${BASE_TMP%/}"
RUN_TMP_DIR="$(mktemp -d "${BASE_TMP}/wa-diff-bench-run.XXXXXXXX")"
FIXTURE_DIR=""
ACTIVE_PID=""

cleanup() {
  if [[ -n "$ACTIVE_PID" ]] && kill -0 "$ACTIVE_PID" 2>/dev/null; then
    kill -TERM "$ACTIVE_PID" 2>/dev/null || true
    sleep 0.3
    kill -KILL "$ACTIVE_PID" 2>/dev/null || true
  fi
  if [[ -d "$RUN_TMP_DIR" ]]; then
    rm -rf "$RUN_TMP_DIR"
  fi
}
trap cleanup EXIT INT TERM

echo "=== Generating 30-repository APFS benchmark fixture ==="
FIXTURE_DIR="$("$SCRIPT_DIR/generate_30repo_fixture.sh" --keep --dir "$RUN_TMP_DIR/fixture")"
echo "Fixture ready: $FIXTURE_DIR (sampling=$WA_DIFF_BENCH_SAMPLING)"
# Let Git's 16k-file fixture writes settle before spawning the first cold process.
sleep 4

TARGET_EDIT_FILE="$FIXTURE_DIR/repo-01/src/bench_live_target.ts"
if [[ ! -f "$TARGET_EDIT_FILE" ]]; then
  echo "ERROR: Expected target edit file missing: $TARGET_EDIT_FILE" >&2
  exit 1
fi

RUN_RECORDS_FILE="$RUN_TMP_DIR/runs.jsonl"
: > "$RUN_RECORDS_FILE"

sample_footprint() {
  # Cross-check diagnostics/footprint.rs against /usr/bin/footprint while idle with 500-line diff open
  python3 - "$ACTIVE_PID" "$READY_FILE" "$1" <<'PY'
import ctypes
import json
import re
import subprocess
import sys

app_pid = int(sys.argv[1])
ready_path = sys.argv[2]
out_path = sys.argv[3]

ready = json.load(open(ready_path, "r", encoding="utf-8"))
rust_mem = ready.get("memoryIdle500", {})
rust_procs = rust_mem.get("processes", [])
rust_pids = [int(p["pid"]) for p in rust_procs if int(p.get("pid", 0)) > 0]
if app_pid not in rust_pids:
    rust_pids.insert(0, app_pid)

# Independently verify responsible PIDs using libSystem responsibility_get_pid_responsible_for_pid
independent_pids = {app_pid}
try:
    lib = ctypes.CDLL(None)
    resp_fn = lib.responsibility_get_pid_responsible_for_pid
    resp_fn.argtypes = [ctypes.c_int]
    resp_fn.restype = ctypes.c_int
    ps_out = subprocess.check_output(["ps", "-axo", "pid=,comm="], text=True)
    for line in ps_out.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) != 2:
            continue
        pid = int(parts[0])
        comm = parts[1]
        if pid <= 0 or pid == app_pid:
            continue
        if resp_fn(pid) == app_pid and ("WebKit" in comm or "wa-diff" in comm):
            independent_pids.add(pid)
except Exception:
    pass

all_pids = sorted(set(rust_pids) | independent_pids)

# Run /usr/bin/footprint on all attributed PIDs
fp_cmd = ["/usr/bin/footprint", "--noCategories", "-f", "bytes"]
for pid in all_pids:
    fp_cmd.extend(["-p", str(pid)])

proc = subprocess.run(fp_cmd, capture_output=True, text=True)
stdout = proc.stdout

# Parse each section: "<name> [<pid>]: ... Auxiliary data: phys_footprint: <bytes> B"
cli_procs = []
current_name = None
current_pid = None
header_re = re.compile(r"^(.+?)\s+\[(\d+)\]:\s+.*Footprint:\s+(\d+)\s+B")
aux_re = re.compile(r"^\s*phys_footprint:\s+(\d+)\s+B")

for line in stdout.splitlines():
    hm = header_re.match(line.strip())
    if hm:
        current_name = hm.group(1).strip()
        current_pid = int(hm.group(2))
        continue
    am = aux_re.match(line)
    if am and current_pid is not None:
        cli_procs.append({
            "pid": current_pid,
            "name": current_name,
            "physFootprintBytes": int(am.group(1)),
        })
        current_pid = None

cli_total_bytes = sum(p["physFootprintBytes"] for p in cli_procs)
cli_total_mb = round(cli_total_bytes / (1024.0 * 1024.0), 2)
rust_total_mb = round(float(rust_mem.get("totalMb", 0.0)), 2)

result = {
    "appPid": app_pid,
    "rustPids": sorted(set(rust_pids)),
    "independentResponsiblePids": sorted(independent_pids),
    "missingFromRustAttribution": sorted(independent_pids - set(rust_pids)),
    "cliExitCode": proc.returncode,
    "cliProcesses": cli_procs,
    "cliTotalBytes": cli_total_bytes,
    "cliTotalMb": cli_total_mb,
    "rustTotalMb": rust_total_mb,
    "deltaMb": round(cli_total_mb - rust_total_mb, 2),
}
with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(result, fh, indent=2)
PY
}

# Avoid overlapping the measured process with unrelated CPU-intensive work.
# This check runs before launch only. No run is retried, filtered or trimmed.
wait_for_quiet_host() {
  python3 - <<'PY'
import os, subprocess, time
cores = os.cpu_count() or 1
deadline = time.monotonic() + 60
quiet = 0
while True:
    raw = subprocess.check_output(["ps", "-A", "-o", "pcpu="], text=True,
                                  env={**os.environ, "LC_ALL": "C"})
    busy = sum(float(v) for v in raw.split()) / cores
    quiet = quiet + 1 if busy < 25 else 0
    if quiet >= 2 or time.monotonic() >= deadline:
        print(f"Host CPU before launch: {busy:.1f}% busy, quiet samples: {quiet}")
        break
    time.sleep(2)
PY
}

for (( run=1; run<=RUNS; run++ )); do
  echo ""
  echo "=== Run ${run}/${RUNS} (mode=${MODE}) ==="

  # Reset target file cleanly before each cold run so every run executes the exact same diff mutation
  git -C "$FIXTURE_DIR/repo-01" checkout -- src/bench_live_target.ts

  READY_FILE="$RUN_TMP_DIR/ready-${run}.json"
  OUT_FILE="$RUN_TMP_DIR/out-${run}.json"
  STDERR_FILE="$RUN_TMP_DIR/stderr-${run}.log"
  FOOTPRINT_JSON="$RUN_TMP_DIR/footprint-${run}.json"
  BLAME_FP="$RUN_TMP_DIR/blame-footprint-$run.json"
  export WA_DIFF_BENCH_BLAME_READY="$RUN_TMP_DIR/blame-ready-$run"
  export WA_DIFF_BENCH_BLAME_ACK="$RUN_TMP_DIR/blame-ack-$run"

  wait_for_quiet_host

  # Spawn wa-diff via macOS posix_spawn + responsibility_spawnattrs_setdisclaim(1),
  # matching standalone macOS .app / LaunchServices process responsibility so
  # responsibility_get_pid_responsible_for_pid attributes all com.apple.WebKit.* helpers
  # directly to wa-diff (NFR-003 / AC-015).
  SPAWN_INFO="$(python3 - "$BIN_PATH" "$FIXTURE_DIR" "$READY_FILE" "$OUT_FILE" "$HOLD_MS" "$STDERR_FILE" <<'PY'
import ctypes, os, sys, time

bin_path, fixture_dir, ready_file, out_file, hold_ms, stderr_file = sys.argv[1:7]

lib = ctypes.CDLL(None)
spawnattr_init = lib.posix_spawnattr_init
spawnattr_init.argtypes = [ctypes.c_void_p]
spawnattr_init.restype = ctypes.c_int

spawnattr_destroy = lib.posix_spawnattr_destroy
spawnattr_destroy.argtypes = [ctypes.c_void_p]
spawnattr_destroy.restype = ctypes.c_int

disclaim = lib.responsibility_spawnattrs_setdisclaim
disclaim.argtypes = [ctypes.c_void_p, ctypes.c_int]
disclaim.restype = ctypes.c_int

file_actions_init = lib.posix_spawn_file_actions_init
file_actions_init.argtypes = [ctypes.c_void_p]
file_actions_init.restype = ctypes.c_int

file_actions_destroy = lib.posix_spawn_file_actions_destroy
file_actions_destroy.argtypes = [ctypes.c_void_p]
file_actions_destroy.restype = ctypes.c_int

file_actions_addopen = lib.posix_spawn_file_actions_addopen
file_actions_addopen.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_uint16]
file_actions_addopen.restype = ctypes.c_int

posix_spawn = lib.posix_spawn
posix_spawn.argtypes = [
    ctypes.POINTER(ctypes.c_int),
    ctypes.c_char_p,
    ctypes.c_void_p,
    ctypes.c_void_p,
    ctypes.POINTER(ctypes.c_char_p),
    ctypes.POINTER(ctypes.c_char_p),
]
posix_spawn.restype = ctypes.c_int

attr = ctypes.c_void_p()
assert spawnattr_init(ctypes.byref(attr)) == 0
assert disclaim(ctypes.byref(attr), 1) == 0

actions = ctypes.c_void_p()
assert file_actions_init(ctypes.byref(actions)) == 0
assert file_actions_addopen(ctypes.byref(actions), 1, b"/dev/null", os.O_WRONLY, 0o644) == 0
assert file_actions_addopen(ctypes.byref(actions), 2, stderr_file.encode(), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644) == 0

env = dict(os.environ)
# Keep the same macOS, WebKit and Git environment as the installed baseline.
# Only application data and diagnostics go to a disposable support directory.
env["WA_DIFF_BENCH_HOME"] = os.path.join(os.path.dirname(ready_file), "bench-home")
os.makedirs(env["WA_DIFF_BENCH_HOME"], mode=0o700, exist_ok=True)
env["WA_DIFF_BENCH_ROOT"] = fixture_dir
env["WA_DIFF_BENCH_READY"] = ready_file
env["WA_DIFF_BENCH_OUT"] = out_file
env["WA_DIFF_BENCH_HOLD_MS"] = hold_ms

launch_ms = int(time.time() * 1000)
env["WA_DIFF_BENCH_LAUNCH_EPOCH_MS"] = str(launch_ms)

argv = (ctypes.c_char_p * 2)(bin_path.encode(), None)
env_list = [f"{k}={v}".encode() for k, v in env.items()]
envp = (ctypes.c_char_p * (len(env_list) + 1))(*env_list, None)

pid = ctypes.c_int(0)
rc = posix_spawn(ctypes.byref(pid), bin_path.encode(), ctypes.byref(actions), ctypes.byref(attr), argv, envp)
file_actions_destroy(ctypes.byref(actions))
spawnattr_destroy(ctypes.byref(attr))
if rc != 0:
    raise SystemExit(f"posix_spawn failed with errno={rc}")
print(f"{pid.value} {launch_ms}")
PY
)"
  ACTIVE_PID="${SPAWN_INFO%% *}"
  # Suppress idle sleep only during this run. The assertion ends with the
  # benchmark PID and does not change the user's power settings.
  /usr/bin/caffeinate -i -w "$ACTIVE_PID" &
  LAUNCH_EPOCH_MS="${SPAWN_INFO#* }"

  # Wait up to 30 seconds for READY_FILE
  READY_DEADLINE=$(( $(date +%s) + 30 ))
  while [[ ! -f "$READY_FILE" ]]; do
    if ! kill -0 "$ACTIVE_PID" 2>/dev/null; then
      echo "ERROR: wa-diff exited before signaling READY on run ${run}" >&2
      cat "$STDERR_FILE" >&2 || true
      exit 1
    fi
    if [[ "$(date +%s)" -ge "$READY_DEADLINE" ]]; then
      echo "ERROR: Timed out waiting for READY_FILE on run ${run}" >&2
      cat "$STDERR_FILE" >&2 || true
      exit 1
    fi
    sleep 0.05
  done

  sample_footprint "$FOOTPRINT_JSON"

  # Trigger real external file modification and capture exact syscall timestamp
  EDIT_EPOCH_MS="$(python3 - "$TARGET_EDIT_FILE" "$run" <<'PY'
import os, sys, time

target = sys.argv[1]
run_idx = int(sys.argv[2])
with open(target, "a", encoding="utf-8") as fh:
    t_ms = int(time.time() * 1000)
    fh.write(f"\n// External AI agent edit run={run_idx} ts={t_ms}\nexport const EXTERNAL_EDIT_RUN_{run_idx} = {t_ms};\n")
    fh.flush()
    os.fsync(fh.fileno())
print(t_ms)
PY
)"

  # The renderer waits for this independent second measurement before scrolling.
  BLAME_DEADLINE=$(( $(date +%s) + 90 ))
  while [[ ! -f "$WA_DIFF_BENCH_BLAME_READY" ]]; do
    if [[ -f "$OUT_FILE" ]]; then
      cat "$OUT_FILE" >&2
      exit 1
    fi
    if ! kill -0 "$ACTIVE_PID" 2>/dev/null || [[ "$(date +%s)" -ge "$BLAME_DEADLINE" ]]; then
      echo "ERROR: No Blame sample on run $run" >&2
      cat "$STDERR_FILE" >&2 || true
      exit 1
    fi
    sleep 0.05
  done
  sample_footprint "$BLAME_FP"
  touch "$WA_DIFF_BENCH_BLAME_ACK"
  OUT_DEADLINE=$(( $(date +%s) + 90 ))
  while [[ ! -f "$OUT_FILE" ]]; do
    if ! kill -0 "$ACTIVE_PID" 2>/dev/null; then
      echo "ERROR: wa-diff exited before writing OUT_FILE on run ${run}" >&2
      cat "$STDERR_FILE" >&2 || true
      exit 1
    fi
    if [[ "$(date +%s)" -ge "$OUT_DEADLINE" ]]; then
      echo "ERROR: Timed out waiting for OUT_FILE on run ${run}" >&2
      cat "$STDERR_FILE" >&2 || true
      exit 1
    fi
    sleep 0.05
  done

  # Cleanly shut down wa-diff before next cold run
  kill -TERM "$ACTIVE_PID" 2>/dev/null || true
  for _ in $(seq 1 40); do
    if ! kill -0 "$ACTIVE_PID" 2>/dev/null; then
      break
    fi
    sleep 0.1
  done
  if kill -0 "$ACTIVE_PID" 2>/dev/null; then
    kill -KILL "$ACTIVE_PID" 2>/dev/null || true
  fi
  wait "$ACTIVE_PID" 2>/dev/null || true
  ACTIVE_PID=""

  # Combine run metrics and print per-run line
  python3 - "$run" "$EDIT_EPOCH_MS" "$OUT_FILE" "$FOOTPRINT_JSON" "$RUN_RECORDS_FILE" "$BLAME_FP" <<'PY'
import json, sys

run_idx = int(sys.argv[1])
edit_epoch_ms = int(sys.argv[2])
out_data = json.load(open(sys.argv[3], "r", encoding="utf-8"))
if "error" in out_data:
    raise SystemExit(f"Run {run_idx} failed: {out_data['error']}")
fp_data = json.load(open(sys.argv[4], "r", encoding="utf-8"))
records_path = sys.argv[5]
blame_fp = json.load(open(sys.argv[6], encoding="utf-8"))
# Cross-check the sampled process set against the live Rust ON snapshot.
blame_mem = out_data["blameMemoryIdle500"]
blame_fp["rustPids"] = sorted(p["pid"] for p in blame_mem["processes"])
blame_fp["missingFromRustAttribution"] = sorted(set(blame_fp["independentResponsiblePids"]) - set(blame_fp["rustPids"]))
blame_fp["rustTotalMb"] = blame_mem["totalMb"]
blame_fp["deltaMb"] = round(blame_fp["cliTotalMb"] - blame_mem["totalMb"], 2)

ui_paint_ms = int(out_data["uiRefreshPaintEpochMs"])
refresh_ms = max(0, ui_paint_ms - edit_epoch_ms)
cold_start_ms = int(out_data["coldStartMs"])
radar_ms = int(out_data.get("radarInteractiveMs", cold_start_ms))
mem_idle = out_data["memoryIdle500"]
mem_after_2k = out_data.get("memoryAfter2000", mem_idle)
scroll = out_data["scroll2000"]
worker = out_data["workerHealth"]

record = {
    "run": run_idx,
    "repoCount": out_data["repoCount"],
    "worktreeCount": out_data["worktreeCount"],
    "dirtyRepoCount": out_data["dirtyRepoCount"],
    "watchedCount": out_data["watchedCount"],
    "backendScanMs": out_data["backendScanMs"],
    "radarInteractiveMs": radar_ms,
    "coldStartMs": cold_start_ms,
    "refreshMs": refresh_ms,
    "refreshBackendMs": out_data["refreshBackendMs"],
    "memoryIdle500": mem_idle,
    "memoryAfter2000": mem_after_2k,
    "footprintCliCheck": fp_data,
    "blameFootprintCliCheck": blame_fp,
    "blameIdle500FootprintCliMb": blame_fp["cliTotalMb"],
    **{k: v for k, v in out_data.items() if k.startswith("blame")},
    "scroll2000": scroll,
    "workerHealth": worker,
    "updatedDiffSha256": out_data.get("updatedDiffSha256"),
}

with open(records_path, "a", encoding="utf-8") as fh:
    fh.write(json.dumps(record) + "\n")

print(
    f"Run {run_idx}: repos={record['repoCount']} wt={record['worktreeCount']} dirty={record['dirtyRepoCount']} | "
    f"cold={cold_start_ms}ms (radar={radar_ms}ms, backend={record['backendScanMs']}ms) | "
    f"refresh={refresh_ms}ms (backend={record['refreshBackendMs']}ms) | "
    f"mem500={mem_idle['totalMb']:.2f}MB (cli={fp_data['cliTotalMb']:.2f}MB, procs={len(mem_idle['processes'])}) | "
    f"scroll2k_max={scroll['maxFrameMs']:.2f}ms (p95={scroll['p95FrameMs']:.2f}ms) | "
    f"worker={worker['managerState']} ready={worker['readyWorkers']} failed={worker['workersFailed']}"
)
PY

  # Brief pause between cold runs so macOS reaps WebKit helpers cleanly
  if [[ "$run" -lt "$RUNS" ]]; then
    sleep 0.6
  fi
done

echo ""
echo "=== Dual benchmark aggregate evaluation (${RUNS} run(s)) ==="

python3 -B - "$RUN_RECORDS_FILE" "$REPORT_JSON" "$BIN_SHA" "$DB_BEFORE" "$(live_db_sha)" "$SCRIPT_DIR" "$RUNS" <<'PY'
import json
import math
import os
import sys

sys.path.insert(0, sys.argv[6])
from scroll_metrics import LIMITS_MS, evaluate_scroll

records_path = sys.argv[1]
report_out = sys.argv[2]

records = [
    json.loads(line)
    for line in open(records_path, "r", encoding="utf-8")
    if line.strip()
]

if not records:
    print("ERROR: No benchmark runs recorded", file=sys.stderr)
    sys.exit(1)


def pct(vals, p):
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, math.ceil(len(s) * p) - 1))
    return round(s[idx], 2)


cold_vals = [r["coldStartMs"] for r in records]
radar_vals = [r["radarInteractiveMs"] for r in records]
refresh_vals = [r["refreshMs"] for r in records]
mem_vals = [float(r["memoryIdle500"]["totalMb"]) for r in records]
cli_mem_vals = [float(r["footprintCliCheck"]["cliTotalMb"]) for r in records]
scroll_max_vals = [float(r["scroll2000"]["maxFrameMs"]) for r in records]

summary = {
    "runs": len(records),
    "executableSha256": sys.argv[3],
    "sampling": os.environ["WA_DIFF_BENCH_SAMPLING"],
    "isolatedAppData": True,
    "windowMode": "hidden_nonactivating",
    "liveDbUnchanged": sys.argv[4] == sys.argv[5],
    "thresholds": {
        "coldStartP95Ms": 2000,
        "refreshP95Ms": 2000,
        "memoryIdle500MaxMb": 300.0,
        "scrollFrameMs": LIMITS_MS,
        "scroll2000MaxFrameMs": LIMITS_MS["max"],
        "blameScroll2000MaxFrameMs": LIMITS_MS["max"],
    },
    "aggregates": {
        "coldStartMs": {
            "p50": pct(cold_vals, 0.50),
            "p95": pct(cold_vals, 0.95),
            "max": round(max(cold_vals), 2),
        },
        "radarInteractiveMs": {
            "p50": pct(radar_vals, 0.50),
            "p95": pct(radar_vals, 0.95),
            "max": round(max(radar_vals), 2),
        },
        "refreshMs": {
            "p50": pct(refresh_vals, 0.50),
            "p95": pct(refresh_vals, 0.95),
            "max": round(max(refresh_vals), 2),
        },
        "memoryIdle500Mb": {
            "p50": pct(mem_vals, 0.50),
            "p95": pct(mem_vals, 0.95),
            "max": round(max(mem_vals), 2),
        },
        "footprintCliMb": {
            "p50": pct(cli_mem_vals, 0.50),
            "p95": pct(cli_mem_vals, 0.95),
            "max": round(max(cli_mem_vals), 2),
        },
        "scroll2000MaxFrameMs": {
            "p50": pct(scroll_max_vals, 0.50),
            "p95": pct(scroll_max_vals, 0.95),
            "max": round(max(scroll_max_vals), 2),
        },
    },
    "rawRuns": records,
}

failures = []
if len(records) != int(sys.argv[7]):
    failures.append("Incorrect number of cold runs")
for field in ("scroll2000", "blameScroll2000"):
    try:
        stats, violations = evaluate_scroll(records, field)
    except (ValueError, KeyError) as error:
        failures.append(str(error))
        continue
    summary["aggregates"][field] = stats
    failures.extend(violations)
    print(f"{field} ({stats['samples']} frames): P95 {stats['p95']:.2f} ms, "
          f"P99 {stats['p99']:.2f} ms, max {stats['max']:.2f} ms")
# Preserve the legacy maximum-of-runs field for existing report readers.
if "blameScroll2000" in summary["aggregates"]:
    values = [r["blameScroll2000MaxFrameMs"] for r in records]
    summary["aggregates"]["blameScroll2000MaxFrameMs"] = {
        "p50": pct(values, .50), "p95": pct(values, .95), "max": max(values),
    }
if not summary["liveDbUnchanged"]:
    failures.append("Live database changed during benchmark")
for field, limit in {
    "blameIdle500MemMb": 300, "blameIdle500FootprintCliMb": 300,
    "blameFetch500P95Ms": 800,
}.items():
    values = [r[field] for r in records]
    summary["thresholds"][field] = limit
    summary["aggregates"][field] = {
        "p50": pct(values, .50), "p95": pct(values, .95), "max": round(max(values), 2),
    }
    print(f"{field}: max={max(values):.2f} (limit {limit})")
    if not all(0 < value <= limit for value in values):
        failures.append(f"{field} out of bounds: {values}")
for r in records:
    on = r["blameFootprintCliCheck"]
    observed = {p["pid"] for p in on["cliProcesses"]}
    if (on["cliExitCode"] or on["missingFromRustAttribution"] or len(observed) < 2
            or not set(on["rustPids"]).issubset(observed)):
        failures.append(f"Run {r['run']}: incomplete Blame footprint attribution")
    durations = r["blameFetch500RunsMs"]
    if len(durations) != 5 or min(durations) <= 0 or max(durations) != r["blameFetch500P95Ms"]:
        failures.append(f"Run {r['run']}: invalid Blame fetch samples")
    scroll_on = r["blameScroll2000"]
    if scroll_on["framesMeasured"] < 10 or scroll_on["scrollDistancePx"] <= 0:
        failures.append(f"Run {r['run']}: missing Blame scroll frames")
    if (r["repoCount"], r["worktreeCount"], r["dirtyRepoCount"]) != (30, 34, 10):
        failures.append(f"Run {r['run']}: expected 30 repos / 34 worktrees / 10 dirty repos")
    wh = r["workerHealth"]
    if wh.get("workersFailed") or int(wh.get("readyWorkers", 0)) < 1:
        failures.append(f"Run {r['run']}: @pierre/diffs Shiki Web Worker failed or not ready ({wh})")
    fp = r["footprintCliCheck"]
    if fp.get("cliExitCode", 1) != 0 or fp.get("cliTotalBytes", 0) <= 0:
        failures.append(f"Run {r['run']}: /usr/bin/footprint cross-check failed ({fp})")
    if fp.get("missingFromRustAttribution"):
        failures.append(
            f"Run {r['run']}: diagnostics/footprint.rs missed responsible PIDs: {fp['missingFromRustAttribution']}"
        )
    if len(r["memoryIdle500"].get("processes", [])) < 2:
        failures.append(
            f"Run {r['run']}: diagnostics/footprint.rs attributed <2 processes (missing WebKit helpers): {r['memoryIdle500']}"
        )
    if r["scroll2000"].get("framesMeasured", 0) < 10:
        failures.append(f"Run {r['run']}: 2,000-line scroll bench measured too few frames ({r['scroll2000']})")

agg = summary["aggregates"]
if agg["coldStartMs"]["p95"] > 2000:
    failures.append(f"NFR-001 BREACH: coldStartMs p95 = {agg['coldStartMs']['p95']} ms > 2000 ms")
if agg["refreshMs"]["p95"] > 2000:
    failures.append(f"NFR-001 BREACH: refreshMs p95 = {agg['refreshMs']['p95']} ms > 2000 ms")
if agg["memoryIdle500Mb"]["max"] > 300.0:
    failures.append(f"NFR-001 BREACH: Rust phys_footprint max = {agg['memoryIdle500Mb']['max']} MB > 300.0 MB")
if agg["footprintCliMb"]["max"] > 300.0:
    failures.append(f"NFR-001 BREACH: /usr/bin/footprint max = {agg['footprintCliMb']['max']} MB > 300.0 MB")
summary["passed"] = len(failures) == 0
summary["failures"] = failures

if report_out:
    with open(report_out, "w", encoding="utf-8") as fh:
        json.dump(summary, fh, indent=2)

print(f"NFR-001 Cold Start (<= 2000 ms p95):      p50={agg['coldStartMs']['p50']} ms | p95={agg['coldStartMs']['p95']} ms | max={agg['coldStartMs']['max']} ms")
print(f"        Radar Interactive:                p50={agg['radarInteractiveMs']['p50']} ms | p95={agg['radarInteractiveMs']['p95']} ms | max={agg['radarInteractiveMs']['max']} ms")
print(f"NFR-001 External Edit Refresh (<= 2000):  p50={agg['refreshMs']['p50']} ms | p95={agg['refreshMs']['p95']} ms | max={agg['refreshMs']['max']} ms")
print(f"NFR-001 Idle 500-Line Footprint (<=300M): p50={agg['memoryIdle500Mb']['p50']} MB | p95={agg['memoryIdle500Mb']['p95']} MB | max={agg['memoryIdle500Mb']['max']} MB")
print(f"        /usr/bin/footprint Cross-Check:   p50={agg['footprintCliMb']['p50']} MB | p95={agg['footprintCliMb']['p95']} MB | max={agg['footprintCliMb']['max']} MB")

if failures:
    print("\nDual benchmark failed:", file=sys.stderr)
    for f in failures:
        print(f"  - {f}", file=sys.stderr)
    sys.exit(1)

print("\nDual benchmark passed (Blame OFF + ON).")
PY
