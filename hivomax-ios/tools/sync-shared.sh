#!/bin/sh
# Берёт скрипты страницы Max из Windows-версии (hivomax/src/*.js и hivomax/ui/motion.js) и кладёт в public/_hv/a/shared/.
# Отличия для iPhone:
#  - страница живёт во фрейме оболочки, поэтому проверка `window.top !== window` убрана;
#  - шаблоны и «Только личные» берутся у оболочки (window.parent.__hvHost);
#  - шаги autoreply.js, broadcast.js и repeat.js (в Windows их по одному вызывает Rust через eval)
#    становятся функциями window.__hvSteps.<имя>(job) в steps.js; их по шагам ведёт app.js.
# Запуск из корня репозитория: sh hivomax-ios/tools/sync-shared.sh [ветка, по умолчанию HEAD]
set -e
REF="${1:-HEAD}"
OUT="hivomax-ios/public/_hv/a/shared"
mkdir -p "$OUT"
for f in maxdom phone templates labels personal; do
  {
    echo "// Скопировано из hivomax/src/$f.js ($REF, $(git rev-parse --short "$REF")) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь."
    git show "$REF:hivomax/src/$f.js" \
      | sed 's/if (window\.top !== window || /if (/' \
      | sed 's/__PERSONAL__/(function () { try { return !!window.parent.__hvHost.personal(window.__hvAccount); } catch (e) { return false; } })()/' \
      | sed 's/__META__/(function () { try { return window.parent.__hvHost.meta(); } catch (e) { return null; } })()/' \
      | sed 's/__TPL__/(function () { try { return window.parent.__hvHost.templates(); } catch (e) { return []; } })()/'
  } > "$OUT/$f.js"
  node --check "$OUT/$f.js"
done
{
  echo "// Скопировано из hivomax/src/{autoreply,broadcast,repeat}.js ($REF, $(git rev-parse --short "$REF")) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь."
  echo "window.__hvSteps = window.__hvSteps || {};"
  for f in autoreply broadcast repeat; do
    git show "$REF:hivomax/src/$f.js" \
      | sed "0,/^(() => {\$/s//window.__hvSteps.$f = (job) => {/" \
      | sed '/^  const job = __JOB__;$/d' \
      | sed '$s/^})();$/};/'
  done
} > "$OUT/steps.js"
node --check "$OUT/steps.js"
# Слой анимаций страницы Max (hivomax/ui/motion.js, как в Windows и Android): во фрейме оболочки и на адресе Worker,
# поэтому проверка «верхнее окно на web.max.ru» убрана.
{
  echo "// Скопировано из hivomax/ui/motion.js ($REF, $(git rev-parse --short "$REF")) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь."
  git show "$REF:hivomax/ui/motion.js" \
    | sed "s/if (window.__hvMotion || (!demo \&\& (window.top !== window || location.hostname !== 'web.max.ru'))) return;/if (window.__hvMotion) return;/"
} > "$OUT/motion.js"
node --check "$OUT/motion.js"
grep -q "web.max.ru'))) return" "$OUT/motion.js" && { echo "motion.js: guard left"; exit 1; }
grep -q "__JOB__" "$OUT/steps.js" && { echo "steps.js: __JOB__ left"; exit 1; }
echo "ok: $OUT"
