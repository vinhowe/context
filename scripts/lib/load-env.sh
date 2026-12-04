#!/usr/bin/env bash
# Worktree-aware `.env` loader for repo scripts.
# Loads `${REPO_ROOT}/.env`, falling back to the primary checkout's `.env` via `--git-common-dir`.
# Never overwrites environment variables already exported by the caller.

context_primary_repo_root() {
  local root="${1:-$(pwd)}"
  local common
  common="$(git -C "${root}" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  if [[ -n "${common}" ]]; then
    dirname "${common}"
  else
    printf '%s\n' "${root}"
  fi
}

context_load_env() {
  local root="${1:-$(pwd)}"
  local env_file=""
  if [[ -f "${root}/.env" ]]; then
    env_file="${root}/.env"
  else
    local primary
    primary="$(context_primary_repo_root "${root}")"
    if [[ -f "${primary}/.env" ]]; then
      env_file="${primary}/.env"
    fi
  fi
  [[ -n "${env_file}" ]] || return 0
  local line key val
  while IFS= read -r line || [[ -n "${line}" ]]; do
    line="${line%$'\r'}"
    [[ -z "${line}" || "${line}" =~ ^[[:space:]]*# ]] && continue
    [[ "${line}" == *=* ]] || continue
    key="${line%%=*}"
    val="${line#*=}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "${key}" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if [[ -z "${!key+x}" ]]; then
      val="${val#\"}"
      val="${val%\"}"
      val="${val#\'}"
      val="${val%\'}"
      export "${key}=${val}"
    fi
  done < "${env_file}"
}
