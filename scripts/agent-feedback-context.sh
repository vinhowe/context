#!/usr/bin/env bash
# Quiet issue-queue context hook for both Claude Code (UserPromptSubmit -> plain stdout line)
# and Antigravity (PreInvocation/SessionStart -> JSON injectSteps).
# Reads the worktree-shared `<git-common-dir>/issues/ops.jsonl`. Silent when empty or missing.
set -euo pipefail

PAYLOAD=""
if [[ ! -t 0 ]]; then
  PAYLOAD="$(cat)"
fi

python3 - "$PAYLOAD" <<'PY' 2>/dev/null || exit 0
import collections, json, os, re, subprocess, sys

raw = sys.argv[1].strip() if len(sys.argv) > 1 else ""
payload = {}
if raw:
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            payload = parsed
    except Exception:
        payload = {}

is_agy = "hookEventName" in payload
cwd = payload.get("cwd") if isinstance(payload.get("cwd"), str) and os.path.isdir(payload.get("cwd")) else os.getcwd()

def emit(msg):
    if is_agy:
        if msg:
            print(json.dumps({"injectSteps": [{"systemMessage": {"systemMessage": msg}}]}))
        else:
            print("{}")
    elif msg:
        print(msg)

issues_dir = os.environ.get("CONTEXT_ISSUES_DIR", "").strip()
if issues_dir:
    path = os.path.join(issues_dir, "ops.jsonl")
else:
    try:
        common = subprocess.check_output(
            ["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"],
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
    except Exception:
        common = ""
    path = os.path.join(common, "issues", "ops.jsonl") if common else os.path.join(cwd, ".local", "issues", "ops.jsonl")

if not os.path.isfile(path):
    emit("")
    sys.exit(0)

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
    emit("")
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
in_progress = [i for i in issues.values() if i["status"] == "in_progress"]
verify = [i for i in issues.values() if i["status"] == "verify"]

if not ready and not in_progress and not verify:
    emit("")
    sys.exit(0)

parts = []
if ready:
    counts = collections.Counter(i["app"] for i in ready)
    breakdown = ", ".join(f"{n} {app}" for app, n in counts.most_common())
    parts.append(f"{len(ready)} ready ({breakdown})")
if in_progress:
    parts.append(f"{len(in_progress)} in progress")
if verify:
    parts.append(f"{len(verify)} awaiting verify")

msg = f"[issues] {', '.join(parts)} — run: pnpm issue ready"

# On Antigravity PreInvocation, fire once per user message (keyed by lastUserInput) or when the summary
# changes, so tool-call continuations inside the same turn don't inject duplicate system messages.
if is_agy and payload.get("hookEventName") == "PreInvocation":
    conv = re.sub(r"[^a-zA-Z0-9._-]", "_", str(payload.get("conversationId") or "default"))
    cache_path = f"/tmp/agy-issues-hook-{conv}.json"
    turn_key = str(payload.get("lastUserInput") or "")
    prev = {}
    try:
        with open(cache_path, "r", encoding="utf-8") as cf:
            prev = json.load(cf)
    except Exception:
        prev = {}
    if prev.get("turn") == turn_key and prev.get("msg") == msg:
        emit("")
        sys.exit(0)
    try:
        with open(cache_path, "w", encoding="utf-8") as cf:
            json.dump({"turn": turn_key, "msg": msg}, cf)
    except Exception:
        pass

emit(msg)
PY
