#!/usr/bin/env bash
# Finishes the Xcode project that `npx cap add ios` generates. Runs on the
# macOS build machine (see .github/workflows/ios.yml); nothing here needs a
# Mac of your own.
#   - app name, dark appearance (light status-bar text), no export-compliance
#     question on every TestFlight upload
#   - the app icon and a plain dark launch screen from resources/
set -euo pipefail

APP=ios/App/App
PLIST="$APP/Info.plist"
NAME=$(node -p "require('./capacitor.config.json').appName")

setp() { # key type value
  /usr/libexec/PlistBuddy -c "Delete :$1" "$PLIST" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c "Add :$1 $2 $3" "$PLIST"
}
setp CFBundleDisplayName string "$NAME"
setp UIUserInterfaceStyle string Dark
setp UIStatusBarStyle string UIStatusBarStyleLightContent
setp ITSAppUsesNonExemptEncryption bool false

ICON="$APP/Assets.xcassets/AppIcon.appiconset"
mkdir -p "$ICON"
rm -f "$ICON"/*.png
cp resources/icon-1024.png "$ICON/AppIcon-1024.png"
cat > "$ICON/Contents.json" <<'JSON'
{
  "images": [
    { "filename": "AppIcon-1024.png", "idiom": "universal", "platform": "ios", "size": "1024x1024" }
  ],
  "info": { "author": "xcode", "version": 1 }
}
JSON

SPLASH="$APP/Assets.xcassets/Splash.imageset"
if [ -d "$SPLASH" ]; then
  for f in "$SPLASH"/*.png; do cp resources/splash-2732.png "$f"; done
fi

echo "iOS project set up: $NAME"
