#!/bin/bash
# On photon (redeploy-sidebar.sh runs it): Context.app, Electron under the name Context with its
# icon, which run-sidebar.sh starts. Signed with the phone's Apple Development identity, from its
# keychain (context-signing, as day-proto/install-phone.sh does it), so macOS keeps the app's
# Accessibility and Screen Recording grants across rebuilds. Rebuilt only when Electron, the icon or
# this script change.
set -e
cd "$(dirname "$0")"
DEST="$HOME/Applications"
APP="$DEST/Context.app"
STAMP_FILE="$DEST/.Context.app.stamp"
ICON=resources/AppIcon.icon
STAMP="$(grep '"version"' node_modules/electron/package.json) $(find "$ICON" -type f -print0 | sort -z | xargs -0 shasum context-app.sh | cut -c1-40 | tr '\n' ' ')"
if [ -d "$APP" ] && [ "$(cat "$STAMP_FILE" 2>/dev/null)" = "$STAMP" ]; then
  echo CONTEXT_APP_UP_TO_DATE
  exit 0
fi

[ -d node_modules/electron/dist/Electron.app ] || node node_modules/electron/install.js
T=$(mktemp -d)
cp -R node_modules/electron/dist/Electron.app "$T/Context.app"
R="$T/Context.app/Contents/Resources"
PL="$T/Context.app/Contents/Info.plist"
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
/usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "$PL" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Delete :CFBundleDocumentTypes" "$PL" 2>/dev/null || true
/usr/libexec/PlistBuddy \
  -c "Set :CFBundleIdentifier ${APP_BUNDLE_ID:-vin.howe.context}" \
  -c "Set :CFBundleName Context" \
  -c "Set :CFBundleDisplayName Context" \
  -c "Set :CFBundleIconFile AppIcon" \
  -c "Add :CFBundleIconName string AppIcon" \
  -c "Add :CFBundleURLTypes array" \
  -c "Add :CFBundleURLTypes:0 dict" \
  -c "Add :CFBundleURLTypes:0:CFBundleURLName string 'Web site URL'" \
  -c "Add :CFBundleURLTypes:0:CFBundleTypeRole string Viewer" \
  -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" \
  -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string http" \
  -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:1 string https" \
  -c "Add :CFBundleDocumentTypes array" \
  -c "Add :CFBundleDocumentTypes:0 dict" \
  -c "Add :CFBundleDocumentTypes:0:CFBundleTypeName string 'HTML document'" \
  -c "Add :CFBundleDocumentTypes:0:CFBundleTypeRole string Viewer" \
  -c "Add :CFBundleDocumentTypes:0:LSHandlerRank string Alternate" \
  -c "Add :CFBundleDocumentTypes:0:CFBundleTypeExtensions array" \
  -c "Add :CFBundleDocumentTypes:0:CFBundleTypeExtensions:0 string html" \
  -c "Add :CFBundleDocumentTypes:0:CFBundleTypeExtensions:1 string htm" \
  -c "Add :CFBundleDocumentTypes:0:CFBundleTypeExtensions:2 string xhtml" \
  -c "Add :CFBundleDocumentTypes:0:CFBundleTypeExtensions:3 string shtml" \
  -c "Add :CFBundleDocumentTypes:0:CFBundleTypeExtensions:4 string xht" \
  -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes array" \
  -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes:0 string public.html" \
  -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes:1 string public.xhtml" \
  "$PL"

# Minimal self-contained entrypoint so macOS cold-launches (clicking a URL as default browser or
# opening Context.app from Spotlight/Finder) load the live sidebar build instead of Electron's demo
# screen, while keeping codesign --deep --strict happy (no external symlinks inside the bundle).
SIDEBAR_DIR="$(pwd)"
mkdir -p "$R/app"
cat >"$R/app/package.json" <<'JSON'
{
  "name": "context-bootstrap",
  "private": true,
  "type": "module",
  "main": "bootstrap.mjs"
}
JSON
printf '%s\n' "$SIDEBAR_DIR" >"$R/app/sidebar-dir.txt"
cat >"$R/app/bootstrap.mjs" <<'EOF'
import { app } from "electron";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SIDEBAR_DIR = readFileSync(join(here, "sidebar-dir.txt"), "utf8").trim();
const earlyUrls = [];
const earlyFiles = [];
const onOpenUrl = (event, url) => {
  event.preventDefault();
  earlyUrls.push(url);
};
const onOpenFile = (event, filePath) => {
  event.preventDefault();
  earlyFiles.push(filePath);
};
app.on("open-url", onOpenUrl);
app.on("open-file", onOpenFile);
globalThis.__contextEarlyLinks = {
  drain() {
    app.removeListener("open-url", onOpenUrl);
    app.removeListener("open-file", onOpenFile);
    return { urls: earlyUrls.splice(0), files: earlyFiles.splice(0) };
  },
};

if (!process.env.SIDEBAR_LAUNCHED_AT) process.env.SIDEBAR_LAUNCHED_AT = String(Date.now());
try {
  const envFile = join(homedir(), ".context.env");
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
      if (!m || process.env[m[1]] !== undefined) continue;
      const raw = m[2].trim();
      process.env[m[1]] =
        (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
          ? raw.slice(1, -1)
          : raw;
    }
  }
} catch {}

try {
  const nextMarker = join(SIDEBAR_DIR, "out.next", "update.json");
  if (existsSync(nextMarker)) {
    const outDir = join(SIDEBAR_DIR, "out");
    const prevDir = join(SIDEBAR_DIR, "out.prev");
    rmSync(prevDir, { recursive: true, force: true });
    if (existsSync(outDir)) renameSync(outDir, prevDir);
    renameSync(join(SIDEBAR_DIR, "out.next"), outDir);
    rmSync(prevDir, { recursive: true, force: true });
  }
} catch {}

process.chdir(SIDEBAR_DIR);
await import(pathToFileURL(join(SIDEBAR_DIR, "out/main/index.js")).href);
EOF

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
codesign --force --deep --keychain "$KC" -s "$ID" "$T/Context.app" 2>/dev/null
codesign --verify --deep --strict "$T/Context.app"

mkdir -p "$DEST"
rm -rf "$APP"
mv "$T/Context.app" "$APP"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" 2>/dev/null || true
echo "$STAMP" >"$STAMP_FILE"
echo CONTEXT_APP_BUILT
