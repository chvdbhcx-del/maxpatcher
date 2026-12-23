#!/usr/bin/env bash
# Hivo WA and Hivo Max share one interface: the files in ui/ (Windows) and app/src/main/assets/ui/ (Android)
# are the same code, only the names differ (WhatsApp ↔ Max). This shows every difference left after
# swapping the names, so the twins do not drift apart again (they did: the new broadcast look was only
# in Max, the motion helpers had two versions).
#   tools/twin-check.sh <whatsaihelper checkout> <maxpatcher checkout>
# Allowed to differ: the brand colours (rail.css, hivo.css, autoreply.css, inbox.js status «Готово»,
# Android COLORS), the demo pages, and settings.html (Max has no «Сортировка чатов»: it keeps only the
# visible chats in the page), motion.js (each knows its own messenger's elements).
set -u
WA=${1:?whatsaihelper checkout}; MAX=${2:?maxpatcher checkout}
swap() { sed -e 's/web\.whatsapp\.com/web.max.ru/g' -e 's/Hivo WA/Hivo Max/g' -e 's/WhatsApp Web/Max/g' -e 's/WhatsApp/Max/g' -e 's/whatsapp/max/g' -e 's/hivowa/hivomax/g' "$1"; }
ALLOWED=' logo.png demo.html demo.js settings.html rail.css hivo.css autoreply.css inbox.js sort.js motion.js settings.js@android '
bad=0
check() { # dir in WA, dir in Max, tag
  for f in "$1"/*; do
    [ -f "$f" ] || continue
    n=$(basename "$f"); m="$2/$n"
    [ -f "$m" ] || continue
    case "$ALLOWED" in *" $n "*|*" $n@$3 "*) continue;; esac
    # number.js (the account's own number) is only in Max: its call in settings.js is not a difference
    if ! swap "$f" | diff -q - <(grep -v hvNumber "$m") >/dev/null; then echo "== $3/$n differs:"; swap "$f" | diff - <(grep -v hvNumber "$m") | head -20; bad=1; fi
  done
}
check "$WA/hivowa/ui" "$MAX/hivomax/ui" windows
check "$WA/hivowa-android/app/src/main/assets/ui" "$MAX/hivomax-android/app/src/main/assets/ui" android
[ $bad = 0 ] && echo "Hivo WA and Hivo Max interfaces are the same (names aside)."
exit $bad
