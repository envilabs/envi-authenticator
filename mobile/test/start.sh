#!/bin/bash
# Installs the app on a running Android emulator and checks that its first screen appears.
set -euo pipefail

app=com.envilabs.authenticator
adb install -r "$1"
adb logcat -c
adb shell monkey -p "$app" -c android.intent.category.LAUNCHER 1 > /dev/null

for _ in $(seq 30); do
  sleep 3
  screen=$(adb exec-out uiautomator dump /dev/tty 2> /dev/null || true)
  if grep -q "Add your first code" <<< "$screen"; then
    echo "The app starts and shows its first screen."
    exit 0
  fi
done

echo "The first screen never appeared."
grep -o 'text="[^"]\+"' <<< "$screen" || true
adb logcat -d -s AndroidRuntime:E ReactNativeJS:V | tail -60
exit 1
