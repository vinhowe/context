#!/bin/sh
# The thread hook for Claude Code, on any machine: curl -fsSL <gateway>/install.sh | sh
# It downloads the hook into ~/.claude/thread-hook, asks for this machine's token (made on
# neutron: pnpm gateway token <machine>), and adds the hook to ~/.claude/settings.json. Run again,
# it updates the hook, keeping the token it has.
set -eu
url="@URL@"
dir="${CLAUDE_THREAD_DIR:-$HOME/.claude/thread-hook}"

node_ok=$(node -e 'const [a,b]=process.versions.node.split(".").map(Number);console.log(a>22||(a===22&&b>=6)?"yes":"no")' 2>/dev/null || echo no)
if [ "$node_ok" != yes ]; then
  echo "The thread hook needs Node 22.6 or later on this machine." >&2
  exit 1
fi

echo "Downloading the thread hook into $dir"
mkdir -p "$dir"
chmod 700 "$dir"
for f in hook.ts answer.ts convo.ts unthreaded.ts choose.ts held.ts lineage.ts wait.ts prompt.ts common.ts setup.ts; do
  curl -fsSL "$url/$f" -o "$dir/$f"
done

# Installed already: the token it has (so running this again is how to update).
if [ -z "${THREAD_TOKEN:-}" ] && [ -f "$dir/config.json" ]; then
  THREAD_TOKEN=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).token)' "$dir/config.json")
fi
if [ -z "${THREAD_TOKEN:-}" ] && ! (: </dev/tty) 2>/dev/null; then
  echo "There's no terminal here to ask for this machine's token in. Run it in a terminal, or give it:" >&2
  echo "  curl -fsSL $url/install.sh | THREAD_TOKEN=<token> sh" >&2
  exit 1
fi
if [ -z "${THREAD_TOKEN:-}" ]; then
  printf "This machine's token: " >/dev/tty
  stty -echo </dev/tty
  read -r THREAD_TOKEN </dev/tty
  stty echo </dev/tty
  echo >/dev/tty
fi
THREAD_TOKEN="$THREAD_TOKEN" node --experimental-strip-types --no-warnings "$dir/setup.ts" "$url"
