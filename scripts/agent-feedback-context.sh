#!/usr/bin/env bash
# Quiet UserPromptSubmit hook: prints ONE compact summary line when ready or verify issues exist
# in the repo's worktree-shared `<git-common-dir>/issues/ops.jsonl`. Silent when empty or missing.
set -euo pipefail

COMMON_DIR="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
if [[ -n "${CONTEXT_ISSUES_DIR:-}" ]]; then
  FILE="${CONTEXT_ISSUES_DIR}/ops.jsonl"
elif [[ -n "$COMMON_DIR" ]]; then
  FILE="${COMMON_DIR}/issues/ops.jsonl"
else
  FILE=".local/issues/ops.jsonl"
fi

[[ -f "$FILE" ]] || exit 0

python3 - "$FILE" <<'PY' 2>/dev/null || exit 0
import collections, json, sys

path = sys.argv[1]
ops = {}
try:
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                op = json.loads(line)
            except Exception:
                continue
            oid = op.get("opId")
            if isinstance(oid, str) and oid not in ops:
                ops[oid] = op
except Exception:
    sys.exit(0)

ordered = sorted(ops.values(), key=lambda o: (str(o.get("at", "")), str(o.get("opId", ""))))
issues = {}
for op in ordered:
    t = op.get("type")
    if t == "copy":
        continue
    iid = op.get("issueId")
    if not isinstance(iid, str):
        continue
    if t == "create" and iid not in issues:
        issues[iid] = {
            "status": op.get("status", "open"),
            "app": op.get("app") or "repo",
            "blockedBy": list(op.get("blockedBy") or []),
        }
    elif iid in issues:
        item = issues[iid]
        if t == "update":
            if "status" in op:
                item["status"] = op["status"]
            if "app" in op:
                item["app"] = op["app"] or "repo"
        elif t == "link" and op.get("kind") == "blockedBy":
            tgt = op.get("targetId")
            if isinstance(tgt, str) and tgt not in item["blockedBy"]:
                item["blockedBy"].append(tgt)
        elif t == "unlink" and op.get("kind") == "blockedBy":
            tgt = op.get("targetId")
            item["blockedBy"] = [b for b in item["blockedBy"] if b != tgt]

unblocking = {"verify", "closed", "dismissed"}
ready = [
    i for i in issues.values()
    if i["status"] == "open" and all((issues.get(b, {}).get("status", "closed") in unblocking) for b in i["blockedBy"])
]
verify = [i for i in issues.values() if i["status"] == "verify"]

if not ready and not verify:
    sys.exit(0)

parts = []
if ready:
    counts = collections.Counter(i["app"] for i in ready)
    breakdown = ", ".join(f"{n} {app}" for app, n in counts.most_common())
    parts.append(f"{len(ready)} ready ({breakdown})")
if verify:
    parts.append(f"{len(verify)} awaiting verify")

print(f"[issues] {', '.join(parts)} — run: pnpm issue ready")
PY
