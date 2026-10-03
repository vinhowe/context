#!/usr/bin/env bash
# New sidebar problems on photon (and hub problems here) since the last call, summarized; silent
# when there are none or photon is unreachable. Wired as a Claude Code UserPromptSubmit hook so errors and crashes are
# ambiently visible. Reads ~/Library/Logs/note-sidebar/errors.jsonl; remembers its byte offset.
# The hub (here on neutron): the service down, or problems it logged since the last check.
HSTATE="${XDG_CACHE_HOME:-$HOME/.cache}/note-hub-diag.since"
HSINCE=$(cat "$HSTATE" 2>/dev/null || date +%s)
HNOW=$(date +%s)
HSTATUS=$(systemctl --user is-active note-hub 2>/dev/null)
[ "$HSTATUS" = active ] || echo "[note-hub on neutron] service is ${HSTATUS:-unknown} (journalctl --user -u note-hub)"
HERR=$(journalctl --user -u note-hub --since "@$HSINCE" -o cat --no-pager 2>/dev/null | grep -iE 'error|skipped|fail' | tail -5)
[ -n "$HERR" ] && { echo "[note-hub on neutron] problems since last check:"; printf '%s\n' "$HERR" | sed 's/^/- /'; }
mkdir -p "$(dirname "$HSTATE")" && echo "$HNOW" > "$HSTATE"

STATE="${XDG_CACHE_HOME:-$HOME/.cache}/note-sidebar-diag.offset"
mkdir -p "$(dirname "$STATE")"
OFF=$(cat "$STATE" 2>/dev/null || echo 0)
# photon's login shell is fish, so the remote side runs explicitly under bash.
OUT=$(ssh -o BatchMode=yes -o ConnectTimeout=2 photon bash -s -- "$OFF" 2>/dev/null <<'REMOTE'
f="$HOME/Library/Logs/note-sidebar/errors.jsonl"
[ -f "$f" ] || exit 0
s=$(stat -f %z "$f"); o=$1
[ "$s" -lt "$o" ] && o=0   # rotated: start over
echo "SIZE=$s"
tail -c +$((o + 1)) "$f"
REMOTE
) || exit 0
SIZE=$(printf '%s\n' "$OUT" | sed -n 's/^SIZE=//p' | head -1)
NEW=$(printf '%s\n' "$OUT" | grep -v '^SIZE=' | grep -v '^$')
if [ -n "$NEW" ]; then
  FMT=$(cat <<'PY'
import sys, json
rows = []
for line in sys.stdin:
    try:
        rows.append(json.loads(line))
    except Exception:
        pass
if not rows:
    sys.exit(0)
errs = sum(1 for r in rows if r.get("level") == "error")
print(f"[sidebar diagnostics on photon] {len(rows)} new ({errs} errors) in ~/Library/Logs/note-sidebar/errors.jsonl:")
for r in rows[-10:]:
    where = f" ({r['where']})" if r.get("where") else ""
    print(f"- {r.get('at', '')[11:19]} {r.get('source')} {r.get('level')}: {r.get('message', '')[:240]}{where}")
    stack = (r.get("stack") or "").splitlines()
    if r.get("level") == "error" and stack:
        for s in (stack[:5] if r.get("source") == "crash" else stack[1:4]):
            print(f"    {s.strip()[:160]}")
if len(rows) > 10:
    print(f"  (+{len(rows) - 10} earlier)")
PY
)
  printf '%s\n' "$NEW" | python3 -c "$FMT" || exit 0
fi
# Only now that it's been shown: remember how far we've read.
[ -n "$SIZE" ] && echo "$SIZE" > "$STATE"
exit 0
