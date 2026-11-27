#!/usr/bin/env bash
# Quiet UserPromptSubmit hook: prints ONE compact summary line when open UI feedback pins exist
# in the repo's worktree-shared `.local/ui-feedback.json` (resolved via `git rev-parse --git-common-dir`).
# Silent when empty or missing.
set -euo pipefail

COMMON_DIR="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
if [[ -n "$COMMON_DIR" ]]; then
  FILE="$(dirname "$COMMON_DIR")/.local/ui-feedback.json"
else
  FILE=".local/ui-feedback.json"
fi

[[ -f "$FILE" ]] || exit 0

python3 - "$FILE" <<'PY' 2>/dev/null || exit 0
import collections, json, sys

path = sys.argv[1]
try:
    with open(path, "r", encoding="utf-8") as f:
        pins = json.load(f)
except Exception:
    sys.exit(0)

if not isinstance(pins, list):
    sys.exit(0)

open_pins = [p for p in pins if isinstance(p, dict) and p.get("status") == "open"]
if not open_pins:
    sys.exit(0)

counts = collections.Counter(p.get("app") or "untagged" for p in open_pins)
breakdown = ", ".join(f"{n} {app}" for app, n in counts.most_common())
noun = "pin" if len(open_pins) == 1 else "pins"
print(f"[ui-feedback] {len(open_pins)} open {noun} in {path} ({breakdown})")
PY
