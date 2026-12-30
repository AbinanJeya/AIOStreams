#!/bin/bash
# Fork only. Uses the TV app on an emulator as a remote would: signs in, opens a show, plays a video.
set -x
app=$1
server=http://10.0.2.2:8795/jellyfin/00000000-0000-0000-0000-000000000000
mkdir -p tv
shot() { adb exec-out screencap -p > "tv/$1.png"; }
key() { for k in "$@"; do adb shell input keyevent "KEYCODE_$k"; sleep 1; done; }
link() { adb shell "am start -a android.intent.action.VIEW -d '$1' $app"; }
# Play lists the versions, a single one too, with the remote on the first.
play() { link "aiostreams://play/$1"; sleep 5; key DPAD_CENTER; }

# Whether playback stopped within two seconds of a change; the emulator is slow enough to stop at other times.
waits_at() {
  awk -v change="$1" '{ split($2, t, ":"); now = t[1] * 3600 + t[2] * 60 + t[3] }
    $0 ~ change { at = now; changed = 1 }
    /playback waits/ && changed && now - at < 2 { print; found = 1 }
    END { exit !found }' "$2"
}

# Whether the sound had a gap while one picture took over from the other.
dry_at() {
  awk -v change="$1" '{ split($2, t, ":"); now = t[1] * 3600 + t[2] * 60 + t[3] }
    $0 ~ change { at = now; changed = 1 }
    /the sound ran dry/ && changed && now - at < 12 { print; found = 1 }
    END { exit !found }' "$2"
}

adb install -r apks/*x86_64*.apk || exit 1
adb logcat -c
adb shell monkey -p "$app" -c android.intent.category.LEANBACK_LAUNCHER 1
sleep 3; shot 0-opening; sleep 22; shot 1-start
link "aiostreams://server?url=$server"
sleep 8; shot 2-server
key DPAD_DOWN DPAD_CENTER; sleep 8; shot 3-connected
# The first press after a page opens may only show where the remote is.
for press in 1 2 3; do
  grep -q AuthenticateByName server.log && break
  key DPAD_CENTER; sleep 4
done
sleep 8; shot 4-home
link "aiostreams://item/00000000000000000000000000000001"
sleep 10; shot 5-show
key DPAD_DOWN DPAD_DOWN; sleep 2; shot 6-episodes
key DPAD_DOWN DPAD_RIGHT; sleep 2; shot 6-episodes-on
link "aiostreams://open?url=http%3A%2F%2F10.0.2.2%3A8080%2F1080.mp4&name=Test"
sleep 15; shot 7-video
key DPAD_UP; shot 8-controls
# Live TV as a TV box moves: the menu, a group's channels, one in the corner and then over the whole screen.
key BACK BACK; sleep 3
adb shell am force-stop "$app"
adb shell monkey -p "$app" -c android.intent.category.LEANBACK_LAUNCHER 1
sleep 15
key DPAD_LEFT DPAD_LEFT DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN; shot live-0-rail; key DPAD_CENTER
sleep 8; shot live-1-menu
key DPAD_RIGHT DPAD_RIGHT DPAD_DOWN; sleep 1; shot live-2-card
key DPAD_LEFT DPAD_LEFT DPAD_CENTER; sleep 8; shot live-3-channels
key DPAD_DOWN DPAD_DOWN DPAD_CENTER; sleep 10; shot live-4-corner
key DPAD_RIGHT; sleep 3; key DPAD_DOWN; shot live-5-guide
key BACK; sleep 2; shot live-6-back
key DPAD_CENTER; sleep 2; shot live-7-full
sleep 6; key DPAD_CENTER; sleep 1; shot live-8-list
key DPAD_DOWN DPAD_DOWN DPAD_CENTER; sleep 3; shot live-9-zapped
sleep 8; key DPAD_LEFT; sleep 3; shot live-10-previous
sleep 6; key DPAD_RIGHT; shot live-11-bar
sleep 6; key BACK; sleep 3; shot live-12-corner-again
# A long press lets go at once, which the app takes for a short one.
adb shell input keyevent --duration 900 KEYCODE_DPAD_CENTER; sleep 2; shot live-13-options
key BACK DPAD_LEFT; sleep 2; shot live-14-menu-again
# Pairs with a computer that upscales anime, whose picture has its colours inverted. A field opens and
# closes its keyboard with the remote's middle button.
type() { key DPAD_CENTER; adb shell input text "$1"; sleep 1; key ENTER; }
key BACK BACK; sleep 3
adb shell am force-stop "$app"
adb shell monkey -p "$app" -c android.intent.category.LEANBACK_LAUNCHER 1
sleep 15
# More steps down than the menu has entries, as Settings is its last.
key DPAD_LEFT DPAD_LEFT DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_DOWN DPAD_CENTER
sleep 3; key DPAD_DOWN; sleep 2; key DPAD_RIGHT DPAD_DOWN; shot pc-0-settings; type 10.0.2.2
key DPAD_DOWN; type 424242; shot pc-0-typed
key DPAD_DOWN DPAD_CENTER; sleep 3; shot pc-0-paired
play 00000000000000000000000000000065
# The change to the computer's picture, which neither the picture nor the sound may stop for.
sleep 6; shot pc-1-original
for n in 2 3 4 5; do sleep 4; shot "pc-$n"; done
adb logcat -d | grep -E " (pc|exo) +: " | sed -n "/opening the computer's picture/,\$p" | tee tv/change.txt
key DPAD_CENTER; shot pc-6-paused; key DPAD_CENTER
# Far past what is ready, where the original comes back first.
key DPAD_RIGHT DPAD_RIGHT DPAD_RIGHT DPAD_RIGHT; shot pc-7-skipped
for n in 8 9; do sleep 7; shot "pc-$n"; done
# Back to what is ready still, where its picture stays.
key DPAD_LEFT DPAD_LEFT; sleep 1; shot pc-9-back
# The computer is told of the next episode a minute in, which then starts with its picture.
for wait in $(seq 40); do grep -q /s/test/next pc.log && break; sleep 2; done
sleep 8
play 00000000000000000000000000000066
for n in 1 2 3; do sleep 3; shot "pc-9-next-$n"; done
# A page that is open for a while has the computer start on it, so that Play begins with its picture.
key BACK BACK; sleep 2
link "aiostreams://item/00000000000000000000000000000001"
for wait in $(seq 15); do grep -q "/early" pc.log && break; sleep 2; done
sleep 8; shot pc-9-page
play 00000000000000000000000000000067
sleep 8; shot pc-9-early
# The Upscaler button, for another of the computer's.
# In one go, as the controls go away by themselves.
adb shell 'input keyevent KEYCODE_DPAD_DOWN; sleep 1; for n in 1 2 3 4 5 6 7 8 9 10; do input keyevent KEYCODE_DPAD_RIGHT; done; input keyevent KEYCODE_DPAD_CENTER'
sleep 1; shot pc-9-menu
# Without a screenshot during the change, which the emulator would have to make room for.
key DPAD_DOWN DPAD_DOWN DPAD_CENTER; sleep 18; shot pc-9-picked
for n in 1 2; do sleep 4; shot "pc-9-picked-$n"; done
# Without the computer the original goes on.
pkill -f tv-pc.py; sleep 25; shot pc-10-gone
# Again from the start, signing in from a phone that scans the code on the screen.
adb shell pm clear "$app"
adb shell monkey -p "$app" -c android.intent.category.LEANBACK_LAUNCHER 1
sleep 25; shot 9-code
page=$(zbarimg -q --raw tv/9-code.png)
port=$(sed -E 's|.*:([0-9]+)/.*|\1|' <<<"$page")
adb forward tcp:8900 "tcp:$port"
# The emulator's own network can't be reached from outside, so its ports are forwarded.
python3 .github/fork/tv-phone.py "http://127.0.0.1:8900/${page##*/}" "$server" tv || phone=failed
shot 10-signing-in
sleep 12; shot 11-signed-in
# An update, which installs by itself once the app is left, but not while a video is open.
code() { adb shell dumpsys package "$app" | sed -nE 's/.*versionCode=([0-9]+).*/\1/p' | head -1; }
restart() { adb shell am force-stop "$app"; adb shell monkey -p "$app" -c android.intent.category.LEANBACK_LAUNCHER 1; }
offered() { for wait in $(seq 30); do adb logcat -d | grep -q "is ready, installs by itself=$1" && break; sleep 2; done; sleep 3; }
old=$(code)
mkdir -p videos/android-nightly && cp apks/next/* videos/android-nightly/
new=$(jq .versionCode apks/next/update.json)
# Android has to be told once that the app may install apps. Until then the update asks.
restart; offered false; shot update-0-asks
key HOME; sleep 10; asked=$(code)
adb shell appops set "$app" REQUEST_INSTALL_PACKAGES allow
restart; offered true; shot update-1-quiet
link "aiostreams://open?url=http%3A%2F%2F10.0.2.2%3A8080%2F1080.mp4&name=Test"
sleep 12; key HOME; sleep 12; watching=$(code); shot update-2-watching
adb shell monkey -p "$app" -c android.intent.category.LEANBACK_LAUNCHER 1; sleep 4
key BACK BACK; sleep 4; shot update-3-closed
key HOME
for wait in $(seq 30); do [ "$(code)" = "$new" ] && break; sleep 2; done
left=$(code); shot update-4-left
echo "from $old to $new: asked $asked, watching $watching, left $left" | tee tv/update.txt
adb shell monkey -p "$app" -c android.intent.category.LEANBACK_LAUNCHER 1; sleep 20; shot update-5-new
adb shell input keyevent KEYCODE_HOME; sleep 5; shot 12-tv-home
adb logcat -d > tv/logcat.txt
adb shell dumpsys package "$app" | grep -E "versionName|versionCode|flags=" | tee tv/package.txt
cp server.log tv/ 2>/dev/null
cp videos.log pc.log tv/ 2>/dev/null
# A computer that is only slow to answer keeps its picture: it went away just once.
[ "$(grep -c "stopped answering" tv/logcat.txt)" = 1 ] || { echo "::error::The app gave up on a slow computer"; exit 1; }
# The next episode, ready before it opened, has to have kept the computer's picture for a while.
sed -n "/computer's picture from 0 ms/,\$p" tv/logcat.txt | grep -v "turned off" | grep -m1 "back to the original" | grep -q "stopped answering" ||
  { echo "::error::The next episode didn't keep the computer's picture"; exit 1; }
grep -m1 "computer's picture from" tv/change.txt || { echo "::error::The computer's picture never showed"; exit 1; }
! waits_at "computer's picture from [1-9]" tv/logcat.txt || { echo "::error::The sound stopped for the computer's picture"; exit 1; }
grep -q "original: turned off" tv/logcat.txt || { echo "::error::No other upscaler was picked"; exit 1; }
! grep -q "upscaler-slow" pc.log || { echo "::error::An upscaler that is too slow could be picked"; exit 1; }
! waits_at "original: turned off" tv/logcat.txt || { echo "::error::The sound stopped for another upscaler"; exit 1; }
! dry_at "computer's picture from [1-9]|back to the original" tv/logcat.txt || { echo "::error::The sound had a gap at a change of picture"; exit 1; }
! grep -E "FATAL EXCEPTION|Fatal signal" tv/logcat.txt || exit 1
# Each step has to have got as far as asking for what it shows.
for step in "server.log AuthenticateByName" "server.log /Episodes" "server.log imdb-ratings" "videos.log 1080.mp4" \
  "pc.log /pair" "pc.log /s/test/next" "pc.log /resume" "pc.log /early" "pc.log upscaler-grey" "tv/logcat.txt computer's picture from 0 ms" "tv/logcat.txt looks for a faster upscaler" "tv/logcat.txt showing the computer's picture" "tv/logcat.txt back to the original" \
  "server.log QuickConnect/Authorize" "server.log AuthenticateWithQuickConnect"; do
  read -r file text <<<"$step"
  grep -q "$text" "$file" || { echo "::error::The app never asked for $text"; exit 1; }
done
[ "$asked" = "$old" ] || { echo "::error::The app updated without being allowed to"; exit 1; }
[ "$watching" = "$old" ] || { echo "::error::The app updated while a video was open"; exit 1; }
[ "$left" = "$new" ] || { echo "::error::The app didn't update by itself"; exit 1; }
[ -z "$phone" ] || { echo "::error::Signing in from a phone failed"; exit 1; }
adb shell pidof "$app"
