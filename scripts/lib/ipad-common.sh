#!/usr/bin/env bash
# Shared local and remote helpers for scripts/{build,test,shot}-ipad.sh.

ipad_load_git_meta() {
  local repo_root="$1"
  BUILD_COMMIT="$(git -C "${repo_root}" rev-parse HEAD 2>/dev/null || echo "")"
  BUILD_BRANCH="$(git -C "${repo_root}" symbolic-ref --short HEAD 2>/dev/null || git -C "${repo_root}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")"
  BUILD_DIRTY="$(git -C "${repo_root}" status --porcelain 2>/dev/null | head -n 1 | grep -q . && echo 1 || echo 0)"
}

ipad_sync_workspace() {
  local repo_root="$1"
  local primary_root="$2"
  local mac_host="$3"
  local remote_dir="$4"
  local tag="$5"

  echo "[${tag}] Syncing crates + assets/fonts + vector NotoEmoji + 3D toolbar asset + AppIcon.icon + apps/canvas-ipad to ${mac_host}:~/${remote_dir}..."
  ssh -o BatchMode=yes "${mac_host}" "mkdir -p ~/${remote_dir}/apps/canvas-server ~/${remote_dir}/apps/canvas-ipad ~/${remote_dir}/apps/canvas-web/src/lib/gpu ~/${remote_dir}/apps/sidebar/resources/AppIcon.icon ~/${remote_dir}/crates ~/${remote_dir}/assets/fonts ~/${remote_dir}/assets/fallback-fonts"

  rsync -az \
    "${repo_root}/apps/canvas-web/src/lib/gpu/toolbar-icons-bezier.json" \
    "${mac_host}:${remote_dir}/apps/canvas-web/src/lib/gpu/toolbar-icons-bezier.json"
  rsync -az --delete \
    "${repo_root}/apps/sidebar/resources/AppIcon.icon/" \
    "${mac_host}:${remote_dir}/apps/sidebar/resources/AppIcon.icon/"
  rsync -az --delete \
    "${repo_root}/assets/fonts/" \
    "${mac_host}:${remote_dir}/assets/fonts/"
  rsync -az --delete --include='NotoEmoji-VariableFont_wght.ttf' --exclude='*' \
    "${repo_root}/assets/fallback-fonts/" \
    "${mac_host}:${remote_dir}/assets/fallback-fonts/"
  rsync -az --delete --exclude 'target/' --exclude 'Build/' --exclude '*.xcodeproj/' --exclude 'pkg/' \
    "${repo_root}/Cargo.toml" "${repo_root}/Cargo.lock" \
    "${mac_host}:${remote_dir}/"
  rsync -az --delete --exclude 'pkg/' \
    "${repo_root}/crates/" \
    "${mac_host}:${remote_dir}/crates/"
  rsync -az --delete \
    "${repo_root}/apps/canvas-server/" \
    "${mac_host}:${remote_dir}/apps/canvas-server/"
  rsync -az --delete --exclude 'Build/' --exclude '*.xcodeproj/' \
    "${repo_root}/apps/canvas-ipad/" \
    "${mac_host}:${remote_dir}/apps/canvas-ipad/"

  if [[ ! -f "${repo_root}/apps/canvas-ipad/Configs/Local.xcconfig" && -f "${primary_root}/apps/canvas-ipad/Configs/Local.xcconfig" ]]; then
    rsync -az "${primary_root}/apps/canvas-ipad/Configs/Local.xcconfig" \
      "${mac_host}:${remote_dir}/apps/canvas-ipad/Configs/Local.xcconfig"
  fi
}

# Prints remote shell functions for headless iPad Simulator lookup & audio-safe boot.
ipad_sim_remote_lib() {
  cat <<'SIM_LIB_EOF'
ipad_resolve_sim() {
  local tag="$1" preferred="$2" requested="$3"
  local info
  info="$(
    xcrun simctl list devices -j | python3 -c '
import json, sys
preferred, requested = sys.argv[1], sys.argv[2]
data = json.load(sys.stdin)
all_devs = [(rt, d) for rt, ds in data.get("devices", {}).items() for d in ds]
if requested:
    for _, d in all_devs:
        if d.get("udid") == requested:
            print(d["udid"] + "\t" + d.get("state", "") + "\t" + d.get("name", ""))
            sys.exit(0)
    sys.exit(2)
avail = [d for rt, d in all_devs if "iOS" in rt and d.get("isAvailable", True)]
for d in avail:
    if d.get("udid") == preferred:
        print(d["udid"] + "\t" + d.get("state", "") + "\t" + d.get("name", ""))
        sys.exit(0)
for pat in ("iPad Pro 11-inch (M4)", "iPad Pro", "iPad"):
    for d in avail:
        if pat in d.get("name", ""):
            print(d["udid"] + "\t" + d.get("state", "") + "\t" + d.get("name", ""))
            sys.exit(0)
sys.exit(1)
' "$preferred" "$requested"
  )" || {
    local rc=$?
    if [[ "$rc" -eq 2 ]]; then
      echo "[${tag}] ERROR: Simulator UDID not found on photon: ${requested}" >&2
    else
      echo "[${tag}] ERROR: No available iPad Simulator found on photon." >&2
    fi
    return 1
  }
  UDID="${info%%$'\t'*}"
  local rest="${info#*$'\t'}"
  DEVICE_STATE="${rest%%$'\t'*}"
  DEVICE_NAME="${rest#*$'\t'}"
}

ipad_boot_sim_headless() {
  local udid="$1"
  # Disable CoreAudio/telephony/media LaunchDaemons so headless Simulator boots never disrupt
  # Mac system audio or AirPods on photon.
  xcrun simctl boot "$udid" \
    --disabledJob=com.apple.audio.systemsoundserver-simd \
    --disabledJob=com.apple.telephonyutilities.callservicesd \
    --disabledJob=com.apple.avconferenced \
    --disabledJob=com.apple.mediaremoted
  xcrun simctl bootstatus "$udid" -b >/dev/null
}
SIM_LIB_EOF
}
