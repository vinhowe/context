#!/usr/bin/env bash
exec node "$(dirname "$0")/agent-feedback-context.ts" "$@"
