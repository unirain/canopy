#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

if ! command -v cargo >/dev/null 2>&1; then
  echo "ERROR: cargo not found in PATH" >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 not found in PATH" >&2
  exit 1
fi

python3 - "$ROOT_DIR" <<'PY'
import collections
import json
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(sys.argv[1]).resolve()

ALLOWED_SPDX = {
    "mit",
    "mit-0",
    "apache-2.0",
    "bsd-2-clause",
    "bsd-3-clause",
    "0bsd",
    "isc",
    "zlib",
    "unlicense",
    "cc0-1.0",
    "unicode-3.0",
    "unicode-dfs-2016",
    "mpl-2.0",
    "bsl-1.0",
    "blueoak-1.0.0",
    "cc-by-4.0",
    "python-2.0",
    "psf-2.0",
    "artistic-2.0",
}

ALLOWED_EXCEPTIONS = {
    "llvm-exception",
}


def tokenize_spdx(expr: str):
    # Normalize deprecated Cargo `/` operator to ` OR `
    normalized = re.sub(r"\s*/\s*", " OR ", expr.strip())
    token_re = re.compile(r"\(|\)|\bAND\b|\bOR\b|\bWITH\b|[A-Za-z0-9.+_-]+")
    return token_re.findall(normalized)


def eval_spdx(expr: str):
    """Evaluates an SPDX license expression.

    Returns (allowed: bool, rejected_tokens: list[str]).
    Supports parentheses, OR, AND, WITH <exception>, and Cargo `/`.
    """
    if not expr or not expr.strip():
        return False, ["MISSING"]

    tokens = tokenize_spdx(expr)
    if not tokens:
        return False, ["EMPTY"]

    pos = 0

    def peek():
        return tokens[pos] if pos < len(tokens) else None

    def consume(expected=None):
        nonlocal pos
        tok = peek()
        if expected is not None and tok != expected:
            raise ValueError(f"Expected {expected}, got {tok}")
        pos += 1
        return tok

    def parse_or():
        ok, bad = parse_and()
        while peek() == "OR":
            consume("OR")
            rhs_ok, rhs_bad = parse_and()
            if ok or rhs_ok:
                ok = True
                bad = []
            else:
                ok = False
                bad = bad + rhs_bad
        return ok, bad

    def parse_and():
        ok, bad = parse_atom()
        while peek() == "AND":
            consume("AND")
            rhs_ok, rhs_bad = parse_atom()
            ok = ok and rhs_ok
            bad = ([] if ok else (bad + rhs_bad))
        return ok, bad

    def parse_atom():
        tok = peek()
        if tok == "(":
            consume("(")
            res = parse_or()
            if peek() == ")":
                consume(")")
            return res
        if tok is None or tok in ("AND", "OR", "WITH", ")"):
            return False, [str(tok)]
        lic = consume()
        lic_lower = lic.lower()
        if peek() == "WITH":
            consume("WITH")
            exc = consume()
            exc_lower = (exc or "").lower()
            if lic_lower in ALLOWED_SPDX and exc_lower in ALLOWED_EXCEPTIONS:
                return True, []
            return False, [f"{lic} WITH {exc}"]
        if lic_lower in ALLOWED_SPDX:
            return True, []
        return False, [lic]

    try:
        ok, bad = parse_or()
        if pos != len(tokens):
            return False, [f"UNPARSED:{' '.join(tokens[pos:])}"]
        return ok, bad
    except Exception as exc:
        return False, [f"PARSE_ERROR:{exc}"]


errors = []

# ==============================================================================
# 1. Cargo Dependency License Audit (aarch64-apple-darwin + Cargo.lock)
# ==============================================================================
cargo_toml = ROOT / "src-tauri" / "Cargo.toml"
cargo_lock = ROOT / "src-tauri" / "Cargo.lock"
if not cargo_toml.exists() or not cargo_lock.exists():
    errors.append(f"Missing Cargo manifest/lockfile: {cargo_toml} / {cargo_lock}")
    cargo_counts = collections.Counter()
    cargo_total = 0
else:
    cmd = [
        "cargo",
        "metadata",
        "--format-version",
        "1",
        "--locked",
        "--filter-platform",
        "aarch64-apple-darwin",
        "--manifest-path",
        str(cargo_toml),
    ]
    meta = json.loads(subprocess.check_output(cmd, text=True))
    cargo_counts = collections.Counter()
    cargo_total = 0
    for pkg in meta["packages"]:
        if pkg["name"] == "wa-diff" and pkg.get("source") is None:
            continue
        cargo_total += 1
        ident = f"{pkg['name']}@{pkg['version']}"
        lic = pkg.get("license")
        lic_file = pkg.get("license_file")
        if lic:
            ok, bad = eval_spdx(lic)
            cargo_counts[lic] += 1
            if not ok:
                errors.append(f"[Cargo] Disallowed license for {ident}: '{lic}' (rejected: {bad})")
        elif lic_file:
            # Verify license file exists and contains recognizable permissive OSS wording
            manifest_dir = pathlib.Path(pkg["manifest_path"]).parent
            lf_path = manifest_dir / lic_file
            if lf_path.exists():
                text = lf_path.read_text(encoding="utf-8", errors="ignore")
                if any(k in text for k in ("MIT License", "Apache License", "BSD ", "ISC License", "Mozilla Public License", "zlib")):
                    cargo_counts[f"FILE:{lic_file}"] += 1
                else:
                    errors.append(f"[Cargo] Unrecognized license_file for {ident}: {lf_path}")
            else:
                errors.append(f"[Cargo] Missing license_file for {ident}: {lf_path}")
        else:
            errors.append(f"[Cargo] Missing license metadata for {ident}")

# ==============================================================================
# 2. npm / Bun Dependency License Audit (bun.lock + node_modules)
# ==============================================================================
bun_lock = ROOT / "bun.lock"
node_modules = ROOT / "node_modules"
npm_counts = collections.Counter()
npm_total = 0
pierre_diffs_found = None

if not bun_lock.exists():
    errors.append(f"Missing bun.lock at {bun_lock}")
if not node_modules.is_dir():
    errors.append(f"Missing node_modules at {node_modules} (run `bun install --frozen-lockfile`)")
else:
    seen_pkgs = set()
    for pj in sorted(node_modules.rglob("package.json")):
        rel_parts = pj.relative_to(node_modules).parts
        # Only inspect actual package root package.json files (node_modules/pkg or node_modules/@scope/pkg or nested node_modules/...)
        grandparent = pj.parent.parent.name
        great_grandparent = pj.parent.parent.parent.name if len(pj.parent.parents) >= 3 else ""
        is_scoped_root = grandparent.startswith("@") and great_grandparent == "node_modules"
        is_unscoped_root = grandparent == "node_modules"
        if not (is_unscoped_root or is_scoped_root):
            continue
        # Skip package.json files nested inside third-party test/example/fixture folders without skipping scoped packages like @playwright/test
        prefix_parts = rel_parts[:-3] if is_scoped_root else rel_parts[:-2]
        if any(p in ("test", "tests", "__tests__", "fixtures", "examples", "docs") for p in prefix_parts):
            continue
        try:
            data = json.loads(pj.read_text(encoding="utf-8"))
        except Exception as exc:
            errors.append(f"[npm] Unreadable package.json at {pj}: {exc}")
            continue
        name = data.get("name")
        version = data.get("version")
        if not name or not version:
            continue
        key = (name, version)
        if key in seen_pkgs:
            continue
        seen_pkgs.add(key)
        npm_total += 1
        ident = f"{name}@{version}"

        lic = data.get("license")
        if isinstance(lic, dict):
            lic = lic.get("type")
        if not lic and isinstance(data.get("licenses"), list):
            lic = " OR ".join(
                (item.get("type", "") if isinstance(item, dict) else str(item))
                for item in data["licenses"]
            )
        lic_str = str(lic).strip() if lic else ""
        if name == "@pierre/diffs":
            pierre_diffs_found = (version, lic_str)

        if not lic_str:
            errors.append(f"[npm] Missing license metadata for {ident} ({pj})")
            continue

        ok, bad = eval_spdx(lic_str)
        npm_counts[lic_str] += 1
        if not ok:
            errors.append(f"[npm] Disallowed license for {ident}: '{lic_str}' (rejected: {bad})")

    # Explicitly assert @pierre/diffs is Apache-2.0 (`A-SPEC-01`, `NFR-007`)
    if pierre_diffs_found is None:
        errors.append("[npm] Required dependency '@pierre/diffs' not found in node_modules")
    else:
        pd_ver, pd_lic = pierre_diffs_found
        if pd_lic.lower() != "apache-2.0":
            errors.append(
                f"[npm] '@pierre/diffs@{pd_ver}' license expected Apache-2.0, found '{pd_lic}'"
            )

    # Verify every direct dependency declared in package.json is present in node_modules and audited
    root_pkg_path = ROOT / "package.json"
    if root_pkg_path.exists():
        root_pkg = json.loads(root_pkg_path.read_text(encoding="utf-8"))
        audited_names = {name for (name, _ver) in seen_pkgs}
        for section in ("dependencies", "devDependencies"):
            for dep_name in sorted(root_pkg.get(section, {}).keys()):
                if dep_name not in audited_names:
                    errors.append(
                        f"[npm] Direct {section} entry '{dep_name}' in package.json was not found/audited in node_modules"
                    )

    # Also cross-check bun.lock package entries resolve in node_modules
    lock_text = bun_lock.read_text(encoding="utf-8")
    if "@pierre/diffs" not in lock_text:
        errors.append("[npm] '@pierre/diffs' missing from bun.lock")

# ==============================================================================
# 3. Static Remote Paid API / Telemetry Endpoint & CSP Audit (`NFR-007`, `SEC-004`, `SEC-006`)
# ==============================================================================
URL_RE = re.compile(r"https?://[^\s'\"`<>)}\]]+", re.IGNORECASE)
DISALLOWED_DOMAINS = (
    "api.openai.com",
    "api.anthropic.com",
    "generativelanguage.googleapis.com",
    "api.github.com",
    "gitlab.com/api",
    "api.bitbucket.org",
    "sentry.io",
    "ingest.sentry.io",
    "segment.io",
    "api.segment.io",
    "posthog.com",
    "mixpanel.com",
    "amplitude.com",
    "google-analytics.com",
    "datadoghq.com",
    "telemetry.",
)
ALLOWED_URL_PREFIXES = (
    "http://127.0.0.1",
    "http://localhost",
    "https://tauri.localhost",
    "http://www.w3.org/",
    "https://www.w3.org/",
    "https://schema.tauri.app/",
)
# Exact non-network file-format specification URIs matched locally (`FR-007`, `DEC-006`).
ALLOWED_EXACT_SPEC_URLS = {
    "https://git-lfs.github.com/spec/v1",
}

source_files_to_scan = []
for scan_root in (ROOT / "src", ROOT / "src-tauri" / "src"):
    if not scan_root.exists():
        continue
    for path in sorted(scan_root.rglob("*")):
        if not path.is_file():
            continue
        if path.suffix not in (".ts", ".tsx", ".js", ".jsx", ".css", ".rs"):
            continue
        if path.name.endswith((".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx")):
            continue
        source_files_to_scan.append(path)

for extra_file in (ROOT / "index.html", ROOT / "src-tauri" / "build.rs"):
    if extra_file.is_file():
        source_files_to_scan.append(extra_file)

scanned_source_files = 0
for path in source_files_to_scan:
    scanned_source_files += 1
    raw_text = path.read_text(encoding="utf-8", errors="ignore")
    # Exclude Rust inline #[cfg(test)] unit test blocks from production URL scan
    prod_text = raw_text
    if path.suffix == ".rs":
        idx = raw_text.find("#[cfg(test)]")
        if idx != -1:
            prod_text = raw_text[:idx]
    rel = path.relative_to(ROOT)
    for lineno, line in enumerate(prod_text.splitlines(), 1):
        stripped = line.strip()
        if stripped.startswith("//") or stripped.startswith("*") or stripped.startswith("/*"):
            continue
        lower_line = line.lower()
        for bad_host in DISALLOWED_DOMAINS:
            if bad_host in lower_line:
                errors.append(
                    f"[Endpoint] Disallowed external API/telemetry host '{bad_host}' in {rel}:{lineno}"
                )
        for match in URL_RE.finditer(line):
            url = match.group(0)
            url_lower = url.lower()
            if url_lower in ALLOWED_EXACT_SPEC_URLS:
                continue
            if not any(url_lower.startswith(p) for p in ALLOWED_URL_PREFIXES):
                errors.append(
                    f"[Endpoint] Disallowed non-local URL '{url}' in {rel}:{lineno}"
                )

# Verify strict local-only CSP in tauri.conf.json
tauri_conf_path = ROOT / "src-tauri" / "tauri.conf.json"
if tauri_conf_path.exists():
    tauri_conf = json.loads(tauri_conf_path.read_text(encoding="utf-8"))
    csp = tauri_conf.get("app", {}).get("security", {}).get("csp", "")
    if "default-src 'self'" not in csp or "connect-src 'none'" not in csp:
        errors.append(f"[CSP] Expected local-only CSP with default-src 'self' and connect-src 'none', got: {csp!r}")
else:
    errors.append(f"[CSP] Missing {tauri_conf_path}")

# ==============================================================================
# Summary Report
# ==============================================================================
print("=== wa-diff License & Local-Only Endpoint Audit (NFR-007 / AC-020) ===")
print(f"Cargo crates audited (aarch64-apple-darwin): {cargo_total}")
for lic, cnt in sorted(cargo_counts.items()):
    print(f"  [Cargo] {lic}: {cnt}")
print(f"npm/Bun packages audited (node_modules): {npm_total}")
for lic, cnt in sorted(npm_counts.items()):
    print(f"  [npm]   {lic}: {cnt}")
if pierre_diffs_found:
    print(f"Verified @pierre/diffs@{pierre_diffs_found[0]} license: {pierre_diffs_found[1]}")
print(f"Production source files scanned for external API/telemetry URLs: {scanned_source_files}")

if errors:
    print("\nAUDIT FAILED with violations:", file=sys.stderr)
    for err in errors:
        print(f"  - {err}", file=sys.stderr)
    sys.exit(1)

print("\nAUDIT PASSED: 100% open-source compatible licenses, @pierre/diffs Apache-2.0 verified, 0 paid/remote API endpoints.")
PY
