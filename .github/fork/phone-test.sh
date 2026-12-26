#!/bin/bash
# Fork only. Opens the app on a phone emulator, and has it update itself: not while it is only left for a
# moment, but some minutes after.
set -x
app=$1
mkdir -p phone
shot() { adb exec-out screencap -p > "phone/$1.png"; }
code() { adb shell dumpsys package "$app" | sed -nE 's/.*versionCode=([0-9]+).*/\1/p' | head -1; }
open() { adb shell am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n "$app/io.github.viren070.aiostreams.MainActivity"; }
# Of the alarms still to come: Android lists cancelled and past ones further down.
waiting() {
  adb shell dumpsys alarm > "phone/alarms-$1.txt"
  awk '/^ *(ELAPSED|RTC)[A-Z_]* #[0-9]+: Alarm\{/ { coming = 1; next } /^ *$|^ *[A-Z][A-Za-z ]+:$/ { coming = 0 }
    coming && /tag=.*INSTALL_WHEN_LEFT/ { found = 1 } END { print found ? "yes" : "no" }' "phone/alarms-$1.txt"
}

adb install -r apks/app-x86_64-release.apk || exit 1
old=$(code)
new=$(jq .versionCode apks/next/update.json)
adb logcat -c
open; sleep 3; shot 0-opening; sleep 22; shot 1-start
# As the user does once for the first update.
adb shell appops set "$app" REQUEST_INSTALL_PACKAGES allow
mkdir -p feed/android-nightly && cp apks/next/* feed/android-nightly/
adb shell am force-stop "$app"; open
for wait in $(seq 30); do adb logcat -d | grep -q "is ready, installs by itself=true" && break; sleep 2; done
adb shell input keyevent KEYCODE_HOME; sleep 8; left=$(waiting left); shot 2-left
open; sleep 5; back=$(waiting back); moment=$(code); shot 3-back
adb shell input keyevent KEYCODE_HOME
# Android may put it off by some minutes.
for wait in $(seq 75); do [ "$(code)" = "$new" ] && break; sleep 10; done
updated=$(code); shot 4-updated
open; sleep 20; shot 5-new
running=$(adb shell pidof "$app")
adb logcat -d > phone/logcat.txt
echo "from $old to $new: waits after leaving $left, once back $back and still $moment, later $updated" | tee phone/update.txt
! grep -E "FATAL EXCEPTION|Fatal signal" phone/logcat.txt || exit 1
[ "$left" = yes ] || { echo "::error::Leaving the app didn't plan the update"; exit 1; }
[ "$back" = no ] && [ "$moment" = "$old" ] || { echo "::error::Coming back didn't call the update off"; exit 1; }
[ "$updated" = "$new" ] || { echo "::error::The app didn't update by itself"; exit 1; }
[ -n "$running" ] || { echo "::error::The new version didn't open"; exit 1; }
