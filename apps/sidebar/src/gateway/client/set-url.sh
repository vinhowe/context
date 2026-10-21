#!/bin/sh
# Point this machine's thread hook at the gateway's address (or another one, given):
#   curl -fsSL <gateway>/set-url.sh | sh            (the address it was fetched from)
#   sh set-url.sh https://host:port                 (any address)
# It checks this machine's token there first, and changes nothing if the gateway doesn't take it.
set -eu
url="${1:-@URL@}"
url="${url%/}"
config="${CLAUDE_THREAD_DIR:-$HOME/.claude/thread-hook}/config.json"

if [ ! -f "$config" ]; then
  echo "There's no thread hook on this machine ($config): install it instead." >&2
  exit 1
fi

# The token goes to curl on stdin, never on a command line.
token=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).token)' "$config")
code=$(printf 'header = "Authorization: Bearer %s"\n' "$token" |
  curl -s -o /dev/null -w "%{http_code}" --max-time 10 -K - -X POST -H "content-type: application/json" -d "{}" "$url/go" || true)
case "$code" in
  400) ;;
  401) echo "$url doesn't know this machine's token: nothing changed." >&2; exit 1 ;;
  *) echo "$url didn't answer as the gateway (got ${code:-nothing}): nothing changed." >&2; exit 1 ;;
esac

node -e '
const fs = require("fs");
const [file, url] = process.argv.slice(1);
const c = JSON.parse(fs.readFileSync(file, "utf8"));
const was = c.url;
c.url = url;
fs.writeFileSync(file + ".new", JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
fs.renameSync(file + ".new", file);
console.log("The thread hook now talks to " + url + " (was " + was + ").");
' "$config" "$url"
