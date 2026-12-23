#!/usr/bin/env bash
# Temporary: does a tap on the bottom row of the keyboard reach it? $1 = before|after, $2 = apk, $3 = hide bar setting, $4 = out dir
set -u
T=$1-$3; PKG=app.hivo.max; OUT=$4; mkdir -p "$OUT"
adb uninstall $PKG >/dev/null 2>&1
adb install -r -g "$2" >/dev/null
S='{"version":1,"active":"aaaaaaaaaaaaaaaa","accounts":[{"id":"aaaaaaaaaaaaaaaa","name":"Test","color":"#007AFF"}],"settings":{"quiet":true,"background":false,"hide_bar_on_keyboard":'$3'}}'
echo "$S" | adb shell "run-as $PKG sh -c 'mkdir -p files; cat > files/accounts.json'"
adb shell am start -W -n $PKG/.MainActivity >/dev/null; sleep 12
read -r W H < <(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1 | tr x ' ')
dump() { adb shell uiautomator dump /sdcard/u.xml >/dev/null 2>&1; adb shell cat /sdcard/u.xml | tr '>' '\n'; }
field() { dump | grep 'EditText' | head -1; }
ext() { dump | grep -E 'QR-код|text="\+7|Hivo|Чаты' | grep -oE '(text|content-desc|bounds)="[^"]+"' | tr '\n' ' '; }
[ "$3" = true ] && {
  adb exec-out screencap -p > "$OUT/$T-login.png"; echo "[$T] login: $(ext)"
  read -r a b c d < <(dump | grep 'text="+7' | head -1 | grep -oE 'bounds="[^"]*"' | grep -oE '[0-9]+' | tr '\n' ' ')
  # the page's own window (the list of countries), then back
  if [ -n "${a:-}" ]; then adb shell input tap $(((a+c)/2)) $(((b+d)/2)); sleep 3; adb exec-out screencap -p > "$OUT/$T-window.png"
  adb shell dumpsys window windows | grep -A25 "app.hivo.max" | grep -E "Window #|isOnScreen|isVisible" | sed "s/^/[$T] window: /"; adb shell input keyevent 111; sleep 3; fi
}
adb shell input tap $((W*5/6)) $((H-170)); sleep 5
for i in 1 2 3 4; do f=$(field); [ -n "$f" ] && break; adb shell input swipe 540 1500 540 1000 400; sleep 2; done
echo "[$T] field: $f"
read -r a b c d < <(echo "$f" | grep -oE 'bounds="[^"]*"' | grep -oE '[0-9]+' | tr '\n' ' ')
adb shell input tap $(((a+c)/2)) $(((b+d)/2)); sleep 4
adb exec-out screencap -p > "$OUT/$T-open.png"
adb shell dumpsys window windows | grep -E "Window #|mHasSurface|isOnScreen|touchable region|Frames:" | grep -A3 -E "InputMethod|hivo" | sed "s/^/[$T] /"
adb shell dumpsys input | grep -E "name=.*(InputMethod|hivo)" | cut -c1-400 | sed "s/^/[$T] input: /"
val() { field | grep -oE ' text="[^"]*"'; }
clear() { adb shell input keyevent 123; for i in 1 2 3 4 5 6; do adb shell input keyevent 67; done; }
for dy in 330 200 150; do for x in 400 540; do
  clear; adb shell input tap $x $((H-dy)); sleep 1; echo "[$T] tap x=$x, $dy px from the bottom ->$(val)"
done; done
adb exec-out screencap -p > "$OUT/$T-end.png"
adb shell input keyevent 4; sleep 3; adb exec-out screencap -p > "$OUT/$T-closed.png"
