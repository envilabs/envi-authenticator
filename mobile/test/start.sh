#!/bin/bash
# Installs the app on a running Android emulator and checks that its first screen appears.
set -euo pipefail

app=com.envilabs.authenticator
adb install -r "$1"
adb logcat -c

launch() {
  # Start the activity directly. Going through the launcher (monkey) can leave the app
  # behind a "Pixel Launcher isn't responding" dialog on a slow emulator, so the first
  # screen never becomes the foreground window even though the app itself started.
  adb shell am start -W -n "$app/.MainActivity" > /dev/null 2>&1 ||
    adb shell monkey -p "$app" -c android.intent.category.LAUNCHER 1 > /dev/null
}
launch

screen=""
for i in $(seq 40); do
  sleep 3
  screen=$(adb exec-out uiautomator dump /dev/tty 2> /dev/null || true)
  if grep -q "Add your first code" <<< "$screen"; then
    echo "The app starts and shows its first screen."
    exit 0
  fi
  # A system "isn't responding" dialog sits on top of the app and hides it from the dump.
  # Dismiss it and bring the app forward again instead of waiting on the dialog.
  if grep -q "isn't responding" <<< "$screen"; then
    echo "Dismissing a system dialog that is covering the app."
    adb shell input keyevent 4 || true
    launch
  elif [ $((i % 5)) -eq 0 ]; then
    # The app may not have come to the front on a slow emulator. Ask again.
    launch
  fi
done

echo "The first screen never appeared."
grep -o 'text="[^"]\+' <<< "$screen" || true
adb shell dumpsys window windows | grep -E "mCurrentFocus|mFocusedApp" || true
adb logcat -d -s AndroidRuntime:E ReactNativeJS:V | tail -60
exit 1
