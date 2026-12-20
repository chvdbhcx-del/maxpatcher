#!/usr/bin/env bash
# Все рендеры README заново: ПК (hivomax/tools/preview), Android (hivomax-android/tools/preview),
# потом сетки docs/make-grids.py. Демо-данные, аккаунты выдуманные.
#   bash docs/make-screens.sh        (нужны playwright с Chromium и Pillow)
# Копия whatsaihelper/docs/make-screens.sh (Hivo WA), меняются имена папок; рендеров iPhone пока нет (нет макета web.max.ru под телефон).
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_PATH="${NODE_PATH:-$(npm root -g)}"
APP=hivomax; S=hivomax/docs/screens; T=$(mktemp -d)

# ПК: окно 1440×900, масштаб 2. имя в README = сценарий shoot.mjs
DESK=(
  desktop-main:main-light desktop-welcome:welcome-light desktop-main-dark:main-dark
  desktop-inbox:in-1-light desktop-allchats:all-1-light desktop-broadcast:broadcast-light
  desktop-ai:ai-1-module-light desktop-ai-chats:ai-3-chats-light
  desktop-repeat:rp-1-settings-light desktop-repeat-waiting:rp-3-waiting-light desktop-repeat-chat:rp-9-chat-light
  desktop-night:night-light desktop-status:lb-3-status-light desktop-templates:tpl-3-chat-light
  desktop-switch:switch-1-light desktop-settings:settings-light
  desktop-add-account:add-light desktop-proxy:net-light desktop-calls:calls-light desktop-backup:backup-1-light
)
HV_SIZE=1440x900 node $APP/tools/preview/shoot.mjs "$T/desk" $(printf '%s\n' "${DESK[@]}" | cut -d: -f2) >/dev/null
for p in "${DESK[@]}"; do cp "$T/desk/${p#*:}.png" "$S/${p%%:*}.png"; done

# Android: экран 390×844 ×3
for m in "" --ai --rp --bc; do node $APP-android/tools/preview/shoot.cjs "$T/and$m" $m >/dev/null; done
PHONE=(
  android-settings:$T/and/settings-light android-modules:$T/and/settings-light android-calls:$T/and/settings-calls
  android-chat:$T/and--ai/ai-13-chat-bar-light android-chat-dark:$T/and--ai/ai-14-chat-bar-dark
  android-ai:$T/and--ai/ai-1-settings-light android-ai-chats:$T/and--ai/ai-7-chats-light
  android-repeat:$T/and--rp/rp-1-settings-light android-repeat-waiting:$T/and--rp/rp-5-waiting-light android-repeat-chat:$T/and--rp/rp-10-chat-light
  android-broadcast:$T/and--bc/bc-1-running-light android-night:$T/and--bc/set-2-night-light android-proxy:$T/and--bc/set-4-proxy-light
)
python3 - "$S" "${PHONE[@]}" <<'PY'
import sys
from PIL import Image
out = sys.argv[1]
for p in sys.argv[2:]:
    name, src = p.split(':', 1)
    Image.open(src + '.png').convert('RGB').resize((1080, 2338), Image.LANCZOS).save(f'{out}/{name}.png', optimize=True)
PY
rm -rf "$T"
python3 docs/make-grids.py
