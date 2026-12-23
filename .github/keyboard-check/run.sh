#!/usr/bin/env bash
# Temporary: does a tap on the bottom row of the keyboard reach it? $1 = before|after, $2 = apk, $3 = hide bar setting, $4 = out dir
set -u
T=$1-$3; PKG=app.hivo.max; OUT=$4; mkdir -p "$OUT"
shot() { adb exec-out screencap -p > "$OUT/$T-$1.png"; python3 -c "
import sys,base64,io
from PIL import Image
m=Image.open(sys.argv[1]).convert('RGB');m=m.resize((432,m.height*432//m.width));b=io.BytesIO();m.save(b,'JPEG',quality=45)
s=base64.b64encode(b.getvalue()).decode()
for i in range(0,len(s),3000):print('IMG',sys.argv[2],s[i:i+3000])" "$OUT/$T-$1.png" "$T-$1"; }
dump() { adb shell uiautomator dump /sdcard/u.xml >/dev/null 2>&1; adb shell cat /sdcard/u.xml | tr '>' '\n'; }
mid() { grep -oE 'bounds="[^"]*"' | head -1 | grep -oE '[0-9]+' | tr '\n' ' ' | awk '{print int(($1+$3)/2), int(($2+$4)/2)}'; }
kb() { adb shell dumpsys input | grep "name='[0-9a-f]* InputMethod'" | grep -oE "inputConfig=[A-Z_ |]*|touchableRegion=[^ ]*" | tr '\n' ' '; }
type_in() { # text of the field, name, then x,y of taps
  local t=$1 n=$2 f at i; shift 2
  for i in 1 2 3 4 5 6; do f=$(dump | grep EditText | grep "text=\"$t\"" | head -1); [ -n "$f" ] && break; adb shell input swipe 540 1700 540 1100 500; sleep 2; done
  at=$(echo "$f" | mid); echo "[$T] $n field at: $at"; [ -n "$at" ] || { shot "$n-nofield"; return; }
  adb shell input tap $at; sleep 4; echo "[$T] $n keyboard: $(kb)"; shot "$n-open"
  for p in "$@"; do adb shell input tap ${p/,/ }; sleep 1; done
  sleep 1; echo "[$T] $n focused field now:$(dump | grep EditText | grep 'focused="true"' | grep -oE ' text="[^"]*"')"; shot "$n-typed"
  adb shell input keyevent 4; sleep 2
}
adb uninstall $PKG >/dev/null 2>&1
adb install -r -g "$2" >/dev/null
S='{"version":1,"active":"aaaaaaaaaaaaaaaa","accounts":[{"id":"aaaaaaaaaaaaaaaa","name":"Test","color":"#007AFF"}],"settings":{"quiet":true,"quiet_from":"2:00","background":false,"hide_bar_on_keyboard":'$3'}}'
echo "$S" | adb shell "run-as $PKG sh -c 'mkdir -p files; cat > files/accounts.json'"
adb shell am start -W -n $PKG/.MainActivity >/dev/null; sleep 15; shot login
adb shell input tap 155 766; sleep 4; shot window; adb shell input tap 540 420; sleep 4; shot window-closed
adb shell input tap 900 2230; sleep 5
type_in Test letters 540,2070 830,2200; sleep 2; shot letters-closed
adb shell input keyevent 3; sleep 2; adb shell am start -W -n $PKG/.MainActivity >/dev/null; sleep 4; shot back-again
adb logcat -d | grep -E "WindowLeaked|FATAL" | head
