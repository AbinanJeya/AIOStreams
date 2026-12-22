#!/bin/bash
# Fork only. Uses the TV app on an emulator as a remote would: signs in, opens a show, plays a video.
set -x
app=$1
server=http://10.0.2.2:8795/jellyfin/00000000-0000-0000-0000-000000000000
mkdir -p tv
shot() { adb exec-out screencap -p > "tv/$1.png"; }
key() { for k in "$@"; do adb shell input keyevent "KEYCODE_$k"; sleep 1; done; }
link() { adb shell "am start -a android.intent.action.VIEW -d '$1' $app"; }

adb install -r apks/*x86_64*.apk || exit 1
adb logcat -c
adb shell monkey -p "$app" -c android.intent.category.LEANBACK_LAUNCHER 1
sleep 25; shot 1-start
link "aiostreams://server?url=$server"
sleep 8; shot 2-server
key DPAD_CENTER; sleep 6; shot 3-picked
key DPAD_CENTER; sleep 10; shot 4-home
link "aiostreams://item/00000000000000000000000000000001"
sleep 10; shot 5-show
key DPAD_DOWN; sleep 2; key DPAD_DOWN DPAD_RIGHT; sleep 2; shot 6-episodes
link "aiostreams://open?url=http%3A%2F%2F10.0.2.2%3A8080%2F1080.mp4&name=Test"
sleep 15; shot 7-video
key DPAD_CENTER; sleep 1; shot 8-controls
adb logcat -d > tv/logcat.txt
adb shell dumpsys package "$app" | grep -E "versionName|versionCode|flags=" | tee tv/package.txt
cp server.log tv/ 2>/dev/null
grep -E "imdb-ratings" server.log | head -3
! grep -E "FATAL EXCEPTION|Fatal signal" tv/logcat.txt || exit 1
adb shell pidof "$app"
