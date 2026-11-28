#!/usr/bin/env bash
# PreToolUse guardrail: blocks AI agents from setting `status = "approved"` in any `copy/catalog.toml`.
# Supports both Claude Code (`tool_input`, exit 2 on block) and Antigravity (`toolCall`, JSON decision).
set -euo pipefail

PAYLOAD="$(cat)"
IS_ANTIGRAVITY="$(printf '%s' "$PAYLOAD" | jq -r 'has("toolCall")')"

if [[ "$IS_ANTIGRAVITY" == "true" ]]; then
  TARGET="$(printf '%s' "$PAYLOAD" | jq -r '.toolCall.args.Path // .toolCall.args.TargetFile // .toolCall.args.path // ""')"
  NEW_TEXT="$(printf '%s' "$PAYLOAD" | jq -r '.toolCall.args.Replacement // .toolCall.args.Content // ""')"
else
  TARGET="$(printf '%s' "$PAYLOAD" | jq -r '.tool_input.file_path // ""')"
  NEW_TEXT="$(printf '%s' "$PAYLOAD" | jq -r '
    [
      .tool_input.new_string // empty,
      .tool_input.content // empty,
      (.tool_input.edits // [] | map(.new_string // empty) | join("\n"))
    ] | join("\n")
  ')"
fi

allow() {
  if [[ "$IS_ANTIGRAVITY" == "true" ]]; then
    printf '{"decision":"allow"}\n'
  fi
  exit 0
}

case "$TARGET" in
  */copy/catalog.toml | copy/catalog.toml)
    if printf '%s\n' "$NEW_TEXT" | grep -Eq '^[[:space:]]*status[[:space:]]*=[[:space:]]*"approved"'; then
      MSG='Confirm marking UI copy as approved in copy/catalog.toml (agents must never self-approve; proceed only when the user explicitly approved this wording).'
      if [[ "$IS_ANTIGRAVITY" == "true" ]]; then
        jq -n --arg reason "$MSG" '{ decision: "force_ask", reason: $reason }'
        exit 0
      fi
      jq -n --arg reason "$MSG" '{
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason: $reason
        }
      }'
      exit 0
    fi
    allow
    ;;
  *)
    allow
    ;;
esac
