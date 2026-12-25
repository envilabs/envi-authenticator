#!/bin/bash
# Installs an old version on a running emulator, presses Update in it, agrees to Android's question, and checks that
# the new version is there. The workflow "Update test" builds both and puts the new one in `served`.
set -uo pipefail

app=com.envilabs.authenticator
mkdir -p screens
python3 -m http.server 8973 --directory served > served.log 2>&1 &
trap 'kill %1' EXIT

adb install -r out/0.0.1.apk
# What a person allows once, in Android's settings.
adb shell appops set "$app" REQUEST_INSTALL_PACKAGES allow
adb logcat -c
adb shell monkey -p "$app" -c android.intent.category.LAUNCHER 1 > /dev/null

# Waits for something on the screen, then taps the middle of it.
tap() {
  for _ in $(seq 40); do
    sleep 2
    screen=$(adb exec-out uiautomator dump /dev/tty 2> /dev/null || true)
    where=$(grep -oE "<node [^>]*(text|content-desc)=\"$1\"[^>]*>" <<< "$screen" | grep -oE 'bounds="[^"]+"' | tail -1 | grep -oE '[0-9]+' | tr '\n' ' ')
    if [ -n "$where" ]; then
      read -r x1 y1 x2 y2 <<< "$where"
      adb exec-out screencap -p > "screens/$2.png"
      adb shell input tap $(((x1 + x2) / 2)) $(((y1 + y2) / 2))
      echo "Pressed $1"
      return 0
    fi
  done
  echo "Never saw $1"
  grep -oE 'text="[^"]+"' <<< "$screen"
  adb exec-out screencap -p > "screens/$2-missing.png"
  adb logcat -d -s AndroidRuntime:E ReactNativeJS:V | tail -40
  cat served.log
  exit 1
}
tap Update bar
tap '(Update|UPDATE)' question

for _ in $(seq 30); do
  sleep 2
  if adb shell dumpsys package "$app" | grep -q versionName=9.0.0; then
    echo "The old version was replaced by the new one."
    exit 0
  fi
done
adb exec-out screencap -p > screens/end.png
echo "Still the old version."
exit 1
