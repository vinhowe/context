#!/bin/bash
# On photon (redeploy-sidebar.sh runs it): context.app, Electron under the name context with its
# icon, which run-sidebar.sh starts. Signed with the phone's Apple Development identity, from its
# keychain (context-signing, as day-proto/install-phone.sh does it), so macOS keeps the app's
# Accessibility and Screen Recording grants across rebuilds. Rebuilt only when Electron, the icon or
# this script change. The app's data stays where it was: the code still calls itself note-sidebar.
set -e
cd "$(dirname "$0")"
DEST="$HOME/Library/Application Support/context-sidebar"
APP="$DEST/context.app"
ICON=resources/AppIcon.icon
STAMP="$(grep '"version"' node_modules/electron/package.json) $(find "$ICON" -type f -print0 | sort -z | xargs -0 shasum context-app.sh | cut -c1-40 | tr '\n' ' ')"
if [ -d "$APP" ] && [ "$(cat "$DEST/stamp" 2>/dev/null)" = "$STAMP" ]; then
  echo CONTEXT_APP_UP_TO_DATE
  exit 0
fi

[ -d node_modules/electron/dist/Electron.app ] || node node_modules/electron/install.js
T=$(mktemp -d)
cp -R node_modules/electron/dist/Electron.app "$T/context.app"
R="$T/context.app/Contents/Resources"
PL="$T/context.app/Contents/Info.plist"
# The icon as Icon Composer layers (the phone's too): Assets.car, which macOS draws in glass, and
# AppIcon.icns from the same for anything older.
rm -f "$R/electron.icns"
xcrun actool "$ICON" --compile "$R" --platform macosx --minimum-deployment-target 26.0 --app-icon AppIcon \
  --output-partial-info-plist "$T/icon.plist" >/dev/null
/usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$PL" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier example.teste.context.sidebar" -c "Set :CFBundleName context" \
  -c "Set :CFBundleDisplayName context" -c "Set :CFBundleIconFile AppIcon" -c "Add :CFBundleIconName string AppIcon" "$PL"

# ssh can use the key only while its keychain is the default (and first): put both back after.
KC=$HOME/Library/Keychains/context-signing.keychain-db
security unlock-keychain -p "$(cat ~/.config/context-signing/keychain-password)" "$KC"
SAVED=()
while IFS= read -r k; do SAVED+=("$k"); done < <(security list-keychains -d user | sed -E 's/^ *"(.*)"$/\1/' | grep -v context-signing)
DEFAULT=$(security default-keychain -d user | sed -E 's/^ *"(.*)"$/\1/')
trap 'security list-keychains -d user -s "${SAVED[@]}"; security default-keychain -d user -s "$DEFAULT"; rm -rf "$T"' EXIT
security list-keychains -d user -s "$KC" "${SAVED[@]}"
security default-keychain -d user -s "$KC"
ID=$(security find-identity -v -p codesigning "$KC" | awk '/Apple Development/ { print $2; exit }')
codesign --force --deep --keychain "$KC" -s "$ID" "$T/context.app" 2>/dev/null
codesign --verify --deep --strict "$T/context.app"

mkdir -p "$DEST"
rm -rf "$APP"
mv "$T/context.app" "$APP"
echo "$STAMP" >"$DEST/stamp"
echo CONTEXT_APP_BUILT
