#!/usr/bin/env bash
# Launches the always-on Context.app Debug MCP server over stdio.
# Works locally on photon (direct 0600 Unix socket) or remotely from neutron (zero-port SSH bridge).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec node --import "${ROOT}/apps/sidebar/src/report/resolve.ts" "${ROOT}/apps/sidebar/src/debug-mcp/cli.ts" "$@"
