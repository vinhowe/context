#!/usr/bin/env python3
"""Remote helper utilities for scripts/test-ipad.sh on photon.

Subcommands:
  fingerprint-rust <repo_root>
  fingerprint-xcodegen <repo_root>
  diagnose-xcresult <xcresult_path> <xcodebuild_log_path>
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any


SKIP_DIRS = {".git", "target", "Build", "pkg", "DerivedData", ".build", "node_modules"}


def _hash_files(root: Path, rel_paths: list[Path], content: bool) -> str:
    h = hashlib.sha256()
    for rel in sorted(rel_paths):
        full = root / rel
        if not full.is_file():
            continue
        h.update(rel.as_posix().encode("utf-8"))
        h.update(b"\0")
        if content:
            try:
                h.update(full.read_bytes())
            except OSError:
                h.update(b"<unreadable>")
            h.update(b"\0")
    return h.hexdigest()


def _walk_files(root: Path, subdir: str, suffixes: tuple[str, ...] | None = None) -> list[Path]:
    base = root / subdir
    if not base.exists():
        return []
    out: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.endswith(".xcodeproj"))
        for name in sorted(filenames):
            if suffixes and not name.endswith(suffixes):
                continue
            full = Path(dirpath) / name
            out.append(full.relative_to(root))
    return out


def cmd_fingerprint_rust(repo_root: Path) -> int:
    files: list[Path] = []
    for top in ("Cargo.toml", "Cargo.lock"):
        if (repo_root / top).is_file():
            files.append(Path(top))
    files.extend(_walk_files(repo_root, "crates"))
    print(_hash_files(repo_root, files, content=True))
    return 0


def cmd_fingerprint_xcodegen(repo_root: Path) -> int:
    h = hashlib.sha256()
    for cfg in ("apps/canvas-ipad/project.yml", "copy/catalog.toml"):
        p = repo_root / cfg
        if p.is_file():
            h.update(cfg.encode("utf-8"))
            h.update(b"\0")
            h.update(p.read_bytes())
            h.update(b"\0")
    layout_files: list[Path] = []
    for sub in (
        "apps/canvas-ipad/Sources",
        "apps/canvas-ipad/Tests",
        "apps/canvas-ipad/Resources",
        "apps/sidebar/resources/AppIcon.icon",
        "assets/fonts",
        "assets/fallback-fonts",
    ):
        layout_files.extend(_walk_files(repo_root, sub))
    h.update(_hash_files(repo_root, layout_files, content=False).encode("ascii"))
    print(h.hexdigest())
    return 0


def _run_xcresulttool(args: list[str]) -> dict[str, Any] | None:
    try:
        res = subprocess.run(
            ["xcrun", "xcresulttool", *args],
            capture_output=True,
            text=True,
            timeout=25,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if res.returncode != 0 or not res.stdout.strip():
        return None
    try:
        parsed = json.loads(res.stdout)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


def _collect_failed_nodes(node: Any, out: list[str]) -> None:
    if isinstance(node, list):
        for item in node:
            _collect_failed_nodes(item, out)
        return
    if not isinstance(node, dict):
        return
    result = str(node.get("result", ""))
    node_type = str(node.get("nodeType", ""))
    name = str(node.get("name", ""))
    if result.lower() == "failed" and node_type in ("Test Case", "Failure Message", "Source Code Context"):
        details = str(node.get("details", "")).strip()
        line = f"  - [{node_type}] {name}"
        if details and details != name:
            line += f": {details}"
        out.append(line)
    for key in ("children", "testNodes", "testFailures"):
        if key in node:
            _collect_failed_nodes(node[key], out)


def _extract_log_diagnostics(log_path: Path) -> list[str]:
    if not log_path.is_file():
        return []
    lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    pattern = re.compile(
        r"(Assertion Failure|UI Testing Failure|failed \(|error:|Fatal error|"
        r"AttributeGraph:|Publishing changes from within view updates|"
        r"UIKit.*warning|SwiftUI.*warning|EXC_BAD_ACCESS|SIGABRT|TEST FAILED)",
        re.IGNORECASE,
    )
    matched: list[str] = []
    seen: set[str] = set()
    for line in lines:
        s = line.strip()
        if not s or not pattern.search(s):
            continue
        if s not in seen:
            seen.add(s)
            matched.append(s)
    return matched[-40:]


def cmd_diagnose_xcresult(xcresult_path: Path, log_path: Path) -> int:
    print("\n[test-ipad] === Failure Diagnostics ===", file=sys.stderr)
    if xcresult_path.exists():
        summary = _run_xcresulttool(["get", "test-results", "summary", "--path", str(xcresult_path)])
        if summary:
            title = summary.get("title", "Test Run")
            passed = summary.get("passedTests", "?")
            failed = summary.get("failedTests", "?")
            total = summary.get("totalTestCount", "?")
            print(f"[test-ipad] Summary ({title}): {passed}/{total} passed, {failed} failed", file=sys.stderr)
            failures = summary.get("testFailures")
            if isinstance(failures, list) and failures:
                print("[test-ipad] Failing tests:", file=sys.stderr)
                for f in failures[:20]:
                    if not isinstance(f, dict):
                        continue
                    test_name = f.get("testName") or f.get("targetName") or "unknown"
                    msg = str(f.get("failureText", "")).strip().replace("\n", " | ")
                    print(f"  * {test_name}: {msg[:400]}", file=sys.stderr)
        tests = _run_xcresulttool(["get", "test-results", "tests", "--path", str(xcresult_path)])
        if tests:
            nodes: list[str] = []
            _collect_failed_nodes(tests, nodes)
            if nodes:
                print("[test-ipad] Failure tree:", file=sys.stderr)
                for line in nodes[:30]:
                    print(line, file=sys.stderr)
    else:
        print(f"[test-ipad] (No .xcresult bundle found at {xcresult_path})", file=sys.stderr)

    diag_lines = _extract_log_diagnostics(log_path)
    if diag_lines:
        print("[test-ipad] Key log / runtime warning lines:", file=sys.stderr)
        for line in diag_lines:
            print(f"  | {line[:400]}", file=sys.stderr)
    elif log_path.is_file():
        tail = log_path.read_text(encoding="utf-8", errors="replace").splitlines()[-30:]
        if tail:
            print("[test-ipad] Last 30 lines of xcodebuild output:", file=sys.stderr)
            for line in tail:
                print(f"  | {line[:400]}", file=sys.stderr)
    print("[test-ipad] === End Diagnostics ===\n", file=sys.stderr)
    return 0


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print("usage: ipad-test-helpers.py <fingerprint-rust|fingerprint-xcodegen|diagnose-xcresult> ...", file=sys.stderr)
        return 2
    cmd = argv[1]
    if cmd == "fingerprint-rust":
        return cmd_fingerprint_rust(Path(argv[2]))
    if cmd == "fingerprint-xcodegen":
        return cmd_fingerprint_xcodegen(Path(argv[2]))
    if cmd == "diagnose-xcresult" and len(argv) >= 4:
        return cmd_diagnose_xcresult(Path(argv[2]), Path(argv[3]))
    print(f"unknown command: {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
