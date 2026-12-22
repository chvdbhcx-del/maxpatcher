# Hivo Max для iPhone

Несколько аккаунтов настоящего Max для браузера (web.max.ru) на вашем адресе в Cloudflare, с теми
же модулями, что в Windows-версии (`hivomax/`): «Входящие», «Автоповтор», «Автоответы», автоответ в
нерабочее время, «Рассылка по базе», шаблоны ответов через «/», метки, статусы и заметки чатов,
«Только личные». Открывается в Safari и ставится на экран «Домой» как приложение.
Сделано так же, как Hivo WA для iPhone (`whatsaihelper/hivowa-ios`): та же оболочка и те же модули.

Рабочий адрес: **https://hivomax.chvdbhcx-pill.workers.dev**. Выкладывается из репозитория
[whatsaihelper](https://github.com/chvdbhcx-del/whatsaihelper/actions/workflows/hivomax-ios.yml)
(Actions → «Hivo Max iPhone: выложить на Cloudflare» → Run workflow): там лежат ключи Cloudflare,
код берётся отсюда.

## Как устроено

- **Cloudflare Worker** (`src/worker.js`, `src/rewrite.js`) проксирует `web.max.ru` и хосты Max
  (`*.oneme.ru`, `*.max.ru`, `*.okcdn.ru`, `*.mycdn.me`) через `/_hv/p/<хост>/…`, включая соединение
  WebSocket с Origin `web.max.ru`. Max видит обычный Safari на Mac. Пароль на вход необязателен
  (секрет `APP_PASSWORD`); без него запросы к ИИ идут только к известным сервисам.
- **Оболочка** (`public/_hv/a/shell.*`, `ai.js`, `bcast.js`, `inbox.js`) — как у Hivo WA для iPhone:
  полоса аккаунтов сверху, спящий режим, нижняя панель модулей. Каждый бодрствующий аккаунт — фрейм
  с Max на этом же адресе. Запросы к сервисам ИИ идут через Worker (`/_hv/ai`).
- **Скрипты внутри Max** (`public/_hv/a/`):
  - `boot.js` — у каждого аккаунта своё хранилище (localStorage, IndexedDB, кэши, куки страницы),
    подмена адресов и браузера, без Service Worker;
  - `shared/*.js` — скрипты Windows-версии без изменений: `maxdom.js` (глаза: список чатов, открытый
    чат, поле ввода), метки, шаблоны, «Только личные» и шаги `autoreply.js` / `broadcast.js` /
    `repeat.js` (в `steps.js`). Не правятся здесь: копируются из `hivomax/src/` командой
    `sh hivomax-ios/tools/sync-shared.sh` из корня репозитория;
  - `app.js` ведёт эти шаги, как в Windows их ведёт Rust, и отдаёт оболочке окна `__hvBot`
    (автоответы и рассылка) и `__hvRepeat` (автоповтор).
- В Max нет внутренних данных страницы, как в WhatsApp Web: всё читается с экрана. Чтобы прочитать
  непрочитанный чат или отправить ответ, Hivo Max открывает этот чат на странице аккаунта. Если
  аккаунт сейчас на экране и вы трогали его меньше 2 минут назад или в поле есть черновик, чаты не
  открываются: работа ждёт следующей проверки.

### Ограничения iPhone

- iPhone не даёт сайтам работать в фоне. Повтор, автоответы и рассылка работают, пока Hivo Max
  открыт. Просроченный повтор уходит при следующем открытии, но не позже чем через 3 суток после срока.
- Сортировки чатов нет, как и в Windows-версии: Max держит на странице только видимые чаты.
- Фото и файлы в рассылке лежат только на этом iPhone (база `hv-bcast`), в резервную копию не входят.
- Не проверено на настоящем web.max.ru из облака Cloudflare: если Max не пустит вход с адреса
  Cloudflare, это будет видно на экране входа.

## Установка на Cloudflare

Нужен аккаунт Cloudflare (бесплатного тарифа Workers достаточно).

### Вариант 1: через GitHub (без компьютера)

1. В Cloudflare: **My Profile → API Tokens → Create Token → шаблон «Edit Cloudflare Workers»**.
   Скопируйте токен. Account ID — на главной странице Workers & Pages справа.
2. В GitHub: **Settings → Secrets and variables → Actions → New repository secret**, секреты:
   - `CLOUDFLARE_API_TOKEN` — токен из шага 1;
   - `CLOUDFLARE_ACCOUNT_ID` — Account ID;
   - `HIVOMAX_APP_PASSWORD` — необязательно: пароль на вход в Hivo Max. Без него сайт открывается сразу.
3. **Actions → «Hivo Max iPhone: выложить на Cloudflare» → Run workflow**.
4. Адрес будет вида `https://hivomax.<ваш-поддомен>.workers.dev`.

### Вариант 2: с компьютера

```
cd hivomax-ios
npm install
npx wrangler login
npx wrangler secret put APP_PASSWORD
npx wrangler deploy
```

## На iPhone

1. Откройте адрес в Safari (если задан пароль, введите его).
2. «Поделиться» → «На экран „Домой“». Дальше открывайте Hivo Max с иконки.
3. «Добавить первый аккаунт», название и цвет. На экране входа Max выберите «Войти по номеру
   телефона» и введите код из СМС (QR-код на том же iPhone не отсканировать).

## Проверка

```
npm test                              # правила прокси и разбор всех скриптов public/_hv/a
node tools/page-test.cjs              # app.js на демо-странице Max (hivomax/ui/demo.html)
node tools/shell-test.cjs             # оболочка: приветствие, аккаунты, разделы (SHOT_DIR=… — снимки)
```

`tools/serve.cjs` поднимает макет: оболочка на главной, во фреймах демо-страница Max с нашими
скриптами (как их ставит Worker). Нужен Playwright с Chromium.
