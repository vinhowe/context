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
# a full 10-slot Retina AppIcon.icns (up to 512x512@2x = 1024px) because actool's fallback .icns
# stops at 256px and looks aliased in the macOS App Switcher for macOS-15-SDK Electron apps.
rm -f "$R/electron.icns"
xcrun actool "$ICON" --compile "$R" --platform macosx --minimum-deployment-target 26.0 --app-icon AppIcon \
  --output-partial-info-plist "$T/icon.plist" >/dev/null
ICTOOL="/Applications/Xcode.app/Contents/Applications/Icon Composer.app/Contents/Executables/ictool"
if [ -x "$ICTOOL" ]; then
  "$ICTOOL" "$ICON" --export-image --output-file "$T/raw-1024.png" \
    --platform macOS --rendition Default --width 512 --height 512 --scale 2 >/dev/null
  # Inset to Apple HIG 824x824 inside 1024x1024 with subtle drop shadow (matching actool's framing)
  # and generate every standard + @2x slot so Cmd+Tab / Dock stay razor-sharp at every size.
  swift - "$T/raw-1024.png" "$T/AppIcon.iconset" <<'SWIFT'
import AppKit
import Foundation

let srcPath = CommandLine.arguments[1]
let outDir = CommandLine.arguments[2]
try FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
guard let src = NSImage(contentsOfFile: srcPath) else { exit(1) }

func renderPng(canvasPx: Int) -> Data? {
  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: canvasPx, pixelsHigh: canvasPx,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
  ) else { return nil }
  rep.size = NSSize(width: canvasPx, height: canvasPx)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSGraphicsContext.current?.imageInterpolation = .high
  let s = CGFloat(canvasPx)
  let inset = s * (100.0 / 1024.0)
  let side = s - inset * 2
  let shadow = NSShadow()
  shadow.shadowColor = NSColor(white: 0, alpha: 0.28)
  shadow.shadowOffset = NSSize(width: 0, height: -s * 0.012)
  shadow.shadowBlurRadius = s * 0.024
  shadow.set()
  src.draw(in: NSRect(x: inset, y: inset, width: side, height: side))
  NSGraphicsContext.restoreGraphicsState()
  return rep.representation(using: .png, properties: [:])
}

let slots: [(String, Int)] = [
  ("icon_16x16.png", 16), ("icon_16x16@2x.png", 32),
  ("icon_32x32.png", 32), ("icon_32x32@2x.png", 64),
  ("icon_128x128.png", 128), ("icon_128x128@2x.png", 256),
  ("icon_256x256.png", 256), ("icon_256x256@2x.png", 512),
  ("icon_512x512.png", 512), ("icon_512x512@2x.png", 1024),
]
for (name, px) in slots {
  if let data = renderPng(canvasPx: px) {
    try data.write(to: URL(fileURLWithPath: "\(outDir)/\(name)"))
  }
}
SWIFT
  iconutil --convert icns "$T/AppIcon.iconset" -o "$R/AppIcon.icns"
fi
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
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" 2>/dev/null || true
echo "$STAMP" >"$DEST/stamp"
echo CONTEXT_APP_BUILT
