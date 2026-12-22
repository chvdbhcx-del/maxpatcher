// Usage: node tools/preview/shoot.mjs <outdir> [scenario...]
// Renders the Hivo Max window (rail + account page / settings) with mocked IPC and demo data.
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright'); import { serve } from './serve.mjs'; import fs from 'node:fs';
const out = process.argv[2] || 'shots'; fs.mkdirSync(out, { recursive: true });
const ALL = {
  // «Группы аккаунтов»
  'groups-1-light': { s: 'settings-group', scheme: 'light', el: '#groupsCard', dpr: 2 }, 'groups-2-dark': { s: 'settings-group', scheme: 'dark', el: '#groupsCard', dpr: 2 },
  'groups-3-empty-light': { s: 'settings', scheme: 'light', el: '#groupsCard', dpr: 2 }, 'groups-4-rail-light': { s: 'main-group', scheme: 'light', dpr: 2 },
  'groups-5-picked-dark': { s: 'main-grouppick', scheme: 'dark', dpr: 2 }, 'groups-6-add-light': { s: 'settings-group', scheme: 'light', el: '#groupsCard', click: 'pane:#grAdd', dpr: 2 },
  // «Блокировка»
  'lock-1-off-light': { s: 'settings', scheme: 'light', el: '#lockCard', dpr: 2 }, 'lock-2-on-dark': { s: 'settings-lock', scheme: 'dark', el: '#lockCard', dpr: 2 },
  'lock-3-dialog-light': { s: 'settings-lock', scheme: 'light', click: 'pane:#lockChange', dpr: 2 }, 'lock-4-rail-light': { s: 'main-lock', scheme: 'light', dpr: 2 },
  // «Тихие часы»
  'quiet-1-light': { s: 'settings-quiet', scheme: 'light', el: '#generalCard', dpr: 2 }, 'quiet-2-off-dark': { s: 'settings', scheme: 'dark', el: '#generalCard', dpr: 2 },
  // «Кнопки на полосе»
  'railbtn-1-settings-light': { s: 'settings-railhide', scheme: 'light', el: '#railCard', dpr: 2 }, 'railbtn-2-settings-dark': { s: 'settings-railhide', scheme: 'dark', el: '#railCard', dpr: 2 },
  'railbtn-3-main-light': { s: 'main-railhide', scheme: 'light', dpr: 2 }, 'railbtn-4-row-click': { s: 'settings-railhide', scheme: 'light', el: '#railCard', click: 'pane:label[for="s-rail_bcast"] b' },
  'tpl-3-chat-light': { s: 'main', scheme: 'light', slash: true, dpr: 2 }, 'tpl-4-chat-dark': { s: 'main', scheme: 'dark', slash: true, dpr: 2 },
  'tpl-1-settings-light': { s: 'settings', scheme: 'light', el: '#tpl', dpr: 2 }, 'tpl-2-edit-dark': { s: 'settings', scheme: 'dark', el: '#tpl', click: 'pane:#tplAdd', dpr: 2 },
  // Резервная копия
  'backup-1-light': { s: 'settings', scheme: 'light', el: '#backup', dpr: 2 },
  // Ctrl+K
  'switch-1-light': { s: 'settings', scheme: 'light', dpr: 2, sw: '' }, 'switch-2-dark': { s: 'settings', scheme: 'dark', dpr: 2, sw: 'pod' },
  // Сортировка чатов
  // «Входящие»
  'in-1-light': { s: 'inpage', scheme: 'light', dpr: 2 }, 'in-2-dark': { s: 'inpage', scheme: 'dark', dpr: 2 },
  'in-3-filter-light': { s: 'inpage', scheme: 'light', click: 'pane:.in-f >> nth=2', dpr: 2 }, 'in-4-empty-light': { s: 'inpage-inempty', scheme: 'light', dpr: 2 },
  'all-1-light': { s: 'inpage-inall', scheme: 'light', dpr: 2 }, 'all-2-dark': { s: 'inpage-inall', scheme: 'dark', dpr: 2 }, 'all-3-rail-click': { s: 'main', scheme: 'light', click: 'rail:#chBtn' },
  // Метки, статусы, заметки (src/labels.js)
  'lb-1-chat-light': { s: 'main', scheme: 'light', dpr: 2 }, 'lb-2-chat-dark': { s: 'main', scheme: 'dark', dpr: 2 },
  'lb-3-status-light': { s: 'main', scheme: 'light', dpr: 2, lbclick: '#hv-lb span' }, 'lb-4-labels-dark': { s: 'main', scheme: 'dark', dpr: 2, lbclick: '#hv-lb span >> nth=1' },
  'lb-5-remind-light': { s: 'main', scheme: 'light', dpr: 2, lbclick: '#hv-lb button:has-text("Напомнить")' },
  // «Автоповтор» (deviceScaleFactor 2)
  'rp-1-settings-light': { s: 'rppage', scheme: 'light', h: 1250, dpr: 2 }, 'rp-2-settings-dark': { s: 'rppage', scheme: 'dark', h: 1250, dpr: 2 },
  'rp-3-waiting-light': { s: 'rppage', scheme: 'light', click: 'pane:#rpTabWaiting', dpr: 2 }, 'rp-4-waiting-dark': { s: 'rppage', scheme: 'dark', click: 'pane:#rpTabWaiting', dpr: 2 },
  'rp-5-journal-light': { s: 'rppage', scheme: 'light', click: 'pane:#rpTabJournal', dpr: 2 }, 'rp-6-journal-dark': { s: 'rppage', scheme: 'dark', click: 'pane:#rpTabJournal', dpr: 2 },
  'rp-7-off-light': { s: 'rppage-rpoff', scheme: 'light', dpr: 2 },
  'rp-8-own-text-light': { s: 'rppage', scheme: 'light', h: 1250, click: 'pane:#rpOwn + i', dpr: 2 },
  'rp-9-chat-light': { s: 'main-rp', scheme: 'light', dpr: 2 }, 'rp-10-chat-dark': { s: 'main-rp', scheme: 'dark', dpr: 2 },
  'rp-11-small': { s: 'rppage', scheme: 'light', w: 600, h: 600, click: 'pane:#rpTabWaiting', dpr: 2 },
  'main-light': { s: 'main', scheme: 'light' }, 'main-dark': { s: 'main', scheme: 'dark' },
  'settings-light': { s: 'settings', scheme: 'light' }, 'settings-dark': { s: 'settings', scheme: 'dark' },
  'settings-scrolled': { s: 'settings', scheme: 'light', scroll: 9999 },
  'update-light': { s: 'main-update', scheme: 'light' }, 'settings-update': { s: 'settings-update', scheme: 'dark' },
  'many-dark': { s: 'many', scheme: 'dark' }, 'one-light': { s: 'one', scheme: 'light' },
  'empty-dark': { s: 'empty', scheme: 'dark' },
  'welcome-light': { s: 'settings-empty', scheme: 'light', dpr: 2 }, 'welcome-dark': { s: 'settings-empty', scheme: 'dark', dpr: 2 },
  'small-light': { s: 'main', scheme: 'light', w: 600, h: 440 }, 'small-settings': { s: 'settings', scheme: 'light', w: 600, h: 440 },
  'hover-rail': { s: 'main', scheme: 'dark', hover: 'rail:.acct[data-id=a3]' },
  'focus-keyboard': { s: 'settings', scheme: 'light', tabs: 6 },
  'focus-rail-active': { s: 'main', scheme: 'dark', rail: ['Tab'] },
  'focus-rail-next': { s: 'many', scheme: 'dark', rail: ['Tab', 'ArrowDown'] },
  'focus-rail-end': { s: 'many', scheme: 'light', rail: ['Tab', 'End', 'Tab'] },
  'rail-reorder': { s: 'many', scheme: 'dark', rail: ['Tab', 'ArrowDown', 'Alt+ArrowDown', 'Alt+ArrowDown'] },
  'install-busy': { s: 'settings-update', scheme: 'dark', click: 'pane:#install', confirm: true },
  'rail-install-busy': { s: 'main-update', scheme: 'light', click: 'rail:#update', confirm: true },
  'check-busy': { s: 'settings', scheme: 'light', scroll: 9999, click: 'pane:#check' },
  'settings-allremoved': { s: 'settings-one', scheme: 'light', click: 'pane:.acc .rm', confirm: true },
  'settings-one': { s: 'settings-one', scheme: 'dark' },
  // Hivo dialogs (instead of the system confirm) and the rail asking through the panel
  'dialog-remove': { s: 'settings', scheme: 'light', click: 'pane:.acc .rm' }, 'dialog-remove-dark': { s: 'main', scheme: 'dark', menu: ['remove', 'a2'] },
  'longname-small': { s: 'settings-longname', scheme: 'dark', w: 600, h: 440 },
  'small-update': { s: 'main-update', scheme: 'light', w: 600, h: 440 },
  'sleep-off': { s: 'settings-nosleep', scheme: 'dark' },
  'symbols-light': { s: 'settings-symbols', scheme: 'light' }, 'symbols-dark': { s: 'symbols', scheme: 'dark' },
  'install-fail': { s: 'settings-update-fail', scheme: 'dark', click: 'pane:#install', confirm: true },
  'install-fail-light': { s: 'settings-update-fail', scheme: 'light', click: 'pane:#install', confirm: true },
  'small-settings-update': { s: 'settings-update', scheme: 'light', w: 600, h: 440, scroll: 9999 },
  'broadcast-light': { s: 'bcpage', scheme: 'light' }, 'broadcast-dark': { s: 'bcpage', scheme: 'dark' },
  'broadcast-paused': { s: 'bcpage-bcpaused', scheme: 'light', h: 1400 }, 'broadcast-small': { s: 'bcpage', scheme: 'light', w: 600, h: 440 },
  'd1-empty-light': { s: 'bcpage-bcempty', scheme: 'light', h: 1300 }, 'd2-draft-light': { s: 'bcpage-bcdraft', scheme: 'light', h: 2000 },
  'd3-running-light': { s: 'bcpage', scheme: 'light', h: 2000 }, 'd4-running-dark': { s: 'bcpage', scheme: 'dark', h: 2000 },
  'd5-trialdone-light': { s: 'bcpage-bctrial', scheme: 'light' }, 'd6-paused-dark': { s: 'bcpage-bcpaused', scheme: 'dark', h: 2000 },
  'd7-variant2-light': { s: 'bcpage-bcdraft', scheme: 'light', el: '#bcPreview', click: 'pane:#bcVarN' },
  // **жирный**, __курсив__, ~~зачёркнутый~~ in the text
  'bold-1-text-light': { s: 'bcpage-bcdraft-bcbold', scheme: 'light', el: '#bcCard2', h: 1100 },
  'bold-2-text-dark': { s: 'bcpage-bcdraft-bcbold', scheme: 'dark', el: '#bcCard2', h: 1100 },
  // photos and documents in the broadcast
  'att-1-text-light': { s: 'bcpage-bcdraft-bcatt', scheme: 'light', el: '#bcCard2', h: 1000 },
  'att-2-text-dark': { s: 'bcpage-bcdraft-bcatt', scheme: 'dark', el: '#bcCard2', h: 1000 },
  'att-3-variant2-light': { s: 'bcpage-bcdraft-bcatt', scheme: 'light', el: '#bcCard2', h: 1000, click: 'pane:#bcVarN' },
  'att-4-variant3-dark': { s: 'bcpage-bcdraft-bcatt', scheme: 'dark', el: '#bcCard2', h: 1000, click: 'pane:#bcVarN', click2: 'pane:#bcVarN' },
  'att-5-running-light': { s: 'bcpage-bcatt', scheme: 'light', h: 2000 },
  'att-6-small': { s: 'bcpage-bcdraft-bcatt', scheme: 'light', el: '#bcCard3', w: 600, h: 440 },
  // a set of photos per company (texts 1–2 and 3–4)
  'pool-1-light': { s: 'bcpage-bcdraft-bccompany', scheme: 'light', el: '#bcCard2', h: 1100 },
  'pool-2-company2-dark': { s: 'bcpage-bcdraft-bccompany', scheme: 'dark', el: '#bcCard2', h: 1100, click: 'pane:#bcVarN', click2: 'pane:#bcVarN' },
  'pool-3-tap-chip-light': { s: 'bcpage-bcdraft-bccompanyedit', scheme: 'light', el: '#bcCard2', h: 1100, click: 'pane:.goes[data-id=p6]', click2: 'pane:.chip[data-id=p6][data-v="2"]' },
  'pool-4-small': { s: 'bcpage-bcdraft-bccompany', scheme: 'light', el: '.bc-atts', w: 600, h: 440 },
  'att-7-empty-light': { s: 'bcpage-bcdraft', scheme: 'light', el: '#bcCard2', h: 900 },
  // the new look (2026-12-18): cards in two columns, tiles, steps
  'nl-wide-dark': { s: 'bcpage-bcatt', scheme: 'dark', w: 1440, h: 2000 }, 'nl-wide-light': { s: 'bcpage-bcatt', scheme: 'light', w: 1440, h: 2000 },
  'nl-draft-dark': { s: 'bcpage-bcdraft-bcatt', scheme: 'dark', w: 1440, h: 1900 }, 'nl-narrow-dark': { s: 'bcpage-bcatt', scheme: 'dark', w: 760, h: 3400 },
  'nl-pick-light': { s: 'bcpage-bcdraft-bccompany', scheme: 'light', w: 1440, h: 1500, click: 'pane:.bc-att .goes' },
  'rail-bc-click': { s: 'main', scheme: 'light', click: 'rail:#bcast' },
  // «шаблон» over the text of the broadcast
  'bc-templates': { s: 'bcpage-bcdraft', scheme: 'dark', el: '#bcCard2', click: 'pane:#bcTpl' },
  'calls-light': { s: 'settings-calls', scheme: 'light', calls: true }, 'calls-dark': { s: 'settings-calls', scheme: 'dark', calls: true },
  'calls-small': { s: 'settings-calls', scheme: 'light', w: 600, h: 440, calls: true },
  'calls-mictest': { s: 'settings-calls', scheme: 'light', calls: true, click: 'pane:#micTest', wait: 1200 },
  // «Автоответы» → «Обычные»: off, on by the clock, at night with its log, round the clock, both modes on
  'night-off-light': { s: 'aipage-aioff', scheme: 'light', h: 1250, dpr: 2 }, 'night-light': { s: 'aipage-aioff-night', scheme: 'light', h: 1250, dpr: 2 },
  'night-dark': { s: 'aipage-aioff-night', scheme: 'dark', h: 1250, dpr: 2 }, 'night-now-light': { s: 'aipage-aioff-nightnow', scheme: 'light', h: 1500, dpr: 2 },
  'night-always-light': { s: 'aipage-aioff', scheme: 'light', h: 1250, click: 'pane:#nWhen [data-when=always]', click2: 'pane:#nOn + i', dpr: 2 },
  'night-both-light': { s: 'aipage-night', scheme: 'light', dpr: 2 }, 'night-small': { s: 'aipage-aioff-night', scheme: 'light', w: 600, h: 440 },
  'night-to-ai-light': { s: 'aipage-aioff', scheme: 'light', click: 'pane:#arMode [data-mode=ai]', dpr: 2 },
  'net-light': { s: 'settings-net', scheme: 'light', el: '#net' }, 'net-dark': { s: 'settings-net', scheme: 'dark', el: '#net' },
  'net-app-proxy-light': { s: 'settings-net', scheme: 'light', el: '#net', click: 'pane:.net-acc[data-lane=app] .net-change', then: 'pane:.net-acc[data-lane=app] .net-kind >> nth=1', type: ['pane:.net-acc[data-lane=app] .net-field', 'socks5://login:pass@45.10.22.7:1080'] },
  'net-acc-wg-dark': { s: 'settings-net', scheme: 'dark', el: '#net', click: 'pane:.net-acc[data-lane=a3] .net-change', then: 'pane:.net-acc[data-lane=a3] .net-kind >> nth=3' },
  'net-fail-light': { s: 'settings-netfail', scheme: 'light', el: '#net', click: 'pane:.net-acc[data-lane=a3] .net-change', then: 'pane:.net-acc[data-lane=a3] .net-kind >> nth=2', type: ['pane:.net-acc[data-lane=a3] .net-field', '1.2.3.4:1080:login:pass'], then2: 'pane:.net-acc[data-lane=a3] .net-save', wait: 900 },
  'net-small': { s: 'settings-net', scheme: 'dark', el: '#net', w: 600, h: 440 },
  'add-light': { s: 'settings-net', scheme: 'light', click: 'pane:#add', then: 'pane:#addForm .net-kind >> nth=2', type: ['pane:#addForm .net-field', 'socks5://login:pass@45.10.22.7:1080'] },
  'add-dark': { s: 'settings-net', scheme: 'dark', click: 'pane:#add', then: 'pane:#addForm .net-kind >> nth=3' },
  // «Пул VPN и прокси» (deviceScaleFactor 2)
  'vpnpool-1-light': { s: 'settings-pool', scheme: 'light', el: '#pool', h: 1280, dpr: 2 },
  'vpnpool-2-dark': { s: 'settings-pool', scheme: 'dark', el: '#pool', h: 1280, dpr: 2 },
  'vpnpool-3-exits-light': { s: 'settings-pool', scheme: 'light', el: '#poolAcc', h: 1280, click: 'pane:#poolExitsSum', dpr: 2 },
  'vpnpool-4-surfshark-dark': { s: 'settings-pool', scheme: 'dark', el: '#poolAcc', h: 1100, click: 'pane:#pool details:last-of-type summary', dpr: 2 },
  'vpnpool-5-paste-light': { s: 'settings-pool', scheme: 'light', el: '#pool', h: 1000, click: 'pane:#poolPasteBtn', type: ['pane:#poolList', 'socks5://login:pass@194.87.11.20:8000 DE\n45.130.70.3:8000:login:pass NL\nhttp://91.200.14.77:3128'], dpr: 2 },
  'vpnpool-6-small': { s: 'settings-pool', scheme: 'light', el: '#pool', w: 600, h: 440, dpr: 2 },
  'vpnpool-7-small-dark': { s: 'settings-pool', scheme: 'dark', el: '#poolAcc', w: 600, h: 440, dpr: 2 },
  'vpnpool-8-new-account': { s: 'settings-pool', scheme: 'light', click: 'pane:#add', dpr: 2 },
  'vpnpool-9-net-card': { s: 'settings-pool', scheme: 'dark', el: '#net', dpr: 2 },
  'add-from-rail': { s: 'main', scheme: 'light', click: 'rail:#add', wait: 900 },
  // Автоответы (deviceScaleFactor 2)
  // the «Автоответы» module: rail button → its own panel with tabs «Настройки», «Чаты», «Журнал»
  'ai-1-module-light': { s: 'aipage', scheme: 'light', h: 1900, dpr: 2 },
  'ai-2-module-dark': { s: 'aipage', scheme: 'dark', h: 1900, dpr: 2 },
  'ai-3-chats-light': { s: 'aipage', scheme: 'light', click: 'pane:#aiTabChats', dpr: 2 },
  'ai-4-journal-light': { s: 'aipage', scheme: 'light', click: 'pane:#aiTabJournal', dpr: 2 },
  'ai-3-chats-dark': { s: 'aipage', scheme: 'dark', click: 'pane:#aiTabChats', dpr: 2 },
  'ai-4-journal-dark': { s: 'aipage', scheme: 'dark', click: 'pane:#aiTabJournal', dpr: 2 },
  'ai-rail-click': { s: 'main-ai', scheme: 'light', click: 'rail:#aiBtn', dpr: 2 },
  'ai-rail-light': { s: 'main-ai', scheme: 'light', dpr: 2 }, 'ai-rail-dark': { s: 'main-ai', scheme: 'dark', dpr: 2 },
  'ai-off-light': { s: 'aipage-aioff', scheme: 'light', dpr: 2 },
  'ai-test-light': { s: 'aipage', scheme: 'light', el: '#aiKinds', click: 'pane:#aiTest', wait: 900, dpr: 2 },
  'ai-small': { s: 'aipage', scheme: 'light', w: 600, h: 600, dpr: 2 },
  'ai-small-chats': { s: 'aipage', scheme: 'dark', w: 600, h: 600, click: 'pane:#aiTabChats', dpr: 2 },
  // the key tells the service, the model list comes from the service (0.3.x: «все ИИ»)
  'ai-5-key-openrouter-light': { s: 'aipage-aipaste', scheme: 'light', el: 'section.card:has(#aiKinds)', type: ['pane:#aiKey', 'sk-or-v1-8d2f4a1c9b7e6d5f3a2b1c0d9e8f7a6b'], typeWait: 1400, click2: 'pane:#aiModel', wait: 600, dpr: 2 },
  'ai-6-key-openrouter-dark': { s: 'aipage-aipaste', scheme: 'dark', el: 'section.card:has(#aiKinds)', type: ['pane:#aiKey', 'sk-or-v1-8d2f4a1c9b7e6d5f3a2b1c0d9e8f7a6b'], typeWait: 1400, click2: 'pane:#aiModel', wait: 600, dpr: 2 },
  'ai-7-model-retired-light': { s: 'aipage-aiold', scheme: 'light', el: 'section.card:has(#aiKinds)', wait: 700, dpr: 2 },
  'ai-7b-model-retired-dark': { s: 'aipage-aiold', scheme: 'dark', el: 'section.card:has(#aiKinds)', wait: 700, dpr: 2 },
  'ai-settings-link': { s: 'settings-ai', scheme: 'light', el: '#aiLink', h: 700, dpr: 2 },
  'ask-mic-light': { s: 'main-ask-mic', scheme: 'light' }, 'ask-mic-dark': { s: 'main-ask-mic', scheme: 'dark' },
  'ask-blocked': { s: 'main-ask-blocked', scheme: 'light' }, 'ask-system': { s: 'main-ask-system', scheme: 'light' }, 'ask-busy': { s: 'main-ask-busy', scheme: 'light' }, 'ask-busy-dark': { s: 'main-ask-busy', scheme: 'dark' }, 'ask-system-dark': { s: 'main-ask-system', scheme: 'dark' }, 'ask-small': { s: 'main-ask-mic', scheme: 'dark', w: 600, h: 440 },
  // README screenshots in the Hivogram README style: window 1440×900 @2x, dark theme (grid.mjs puts them together)
  'readme-main': { s: 'main', scheme: 'dark', w: 1440, h: 900, dpr: 2 },
  'readme-broadcast': { s: 'bcpage-bcatt', scheme: 'dark', w: 1440, h: 900, dpr: 2 },
  'readme-ai': { s: 'aipage', scheme: 'dark', w: 1440, h: 900, dpr: 2 },
  'readme-pool': { s: 'settings-pool', scheme: 'dark', el: '#pool', w: 1440, h: 900, dpr: 2 },
  'readme-night': { s: 'settings-night', scheme: 'dark', el: '#night', w: 1440, h: 900, dpr: 2 },
  'readme-net': { s: 'settings-net', scheme: 'dark', el: '#net', w: 1440, h: 900, dpr: 2 },
  'readme-calls': { s: 'settings-calls', scheme: 'dark', calls: true, w: 1440, h: 900, dpr: 2 },
  'readme-settings': { s: 'settings', scheme: 'dark', w: 1440, h: 900, dpr: 2 },
  'readme-ask': { s: 'main-ask-mic', scheme: 'dark', w: 1440, h: 900, dpr: 2 },
};
// HV_SIZE=1440x900: every shot at that window size, scale 2 (README grids, docs/make-grids.py)
const SIZE = process.env.HV_SIZE ? process.env.HV_SIZE.split('x').map(Number) : null;
const pick = process.argv.slice(3).length ? process.argv.slice(3) : Object.keys(ALL);
const srv = await serve(); const port = srv.address().port;
// fake microphone / camera for «Проверить» (a beep and a test picture), no permission prompt
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
for (const name of pick) {
  const c = ALL[name];
  const ctx = await browser.newContext({ viewport: SIZE ? { width: SIZE[0], height: SIZE[1] } : { width: c.w || 1280, height: c.h || 820 }, colorScheme: c.scheme, deviceScaleFactor: SIZE ? 2 : c.dpr || 1, reducedMotion: 'reduce', locale: 'ru-RU' });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept()); const errs = []; page.on('pageerror', (e) => errs.push(String(e))); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}/?s=${c.s}`); await page.waitForTimeout(700);
  if (c.calls) { await page.evaluate(() => window.__HV.emit('focus-calls')); await page.waitForTimeout(500); }
  if (c.el) await page.frameLocator('#pane').locator(c.el).evaluate((el) => el.scrollIntoView());
  if (c.scroll) await page.frameLocator('#pane').locator('#page').evaluate((el, y) => el.scrollTo(0, y), c.scroll);
  if (c.hover) { const [fr, sel] = c.hover.split(':'); await page.frameLocator('#' + fr).locator(sel).hover(); await page.waitForTimeout(400); }
  if (c.rail) { await page.frameLocator('#rail').locator('body').evaluate((b) => { b.tabIndex = -1; b.focus(); }); for (const k of c.rail) { await page.keyboard.press(k); await page.waitForTimeout(60); } await page.waitForTimeout(200); }
  if (c.select) { const [fr, sel] = c.select[0].split(':'); await page.frameLocator('#' + fr).locator(sel).selectOption(c.select[1]); await page.waitForTimeout(400); }
  if (c.click) { const [fr, sel] = c.click.split(':'); await page.frameLocator('#' + fr).locator(sel).first().click(); await page.waitForTimeout(300); await page.mouse.move(0, 0); }
  if (c.then) { const [fr, sel] = c.then.split(':'); await page.frameLocator('#' + fr).locator(sel).first().click(); await page.waitForTimeout(300); }
  if (c.type) { const [fr, sel] = c.type[0].split(':'); await page.frameLocator('#' + fr).locator(sel).fill(c.type[1]); await page.waitForTimeout(c.typeWait || 150); }
  if (c.then2) { const [fr, sel] = c.then2.split(':'); await page.frameLocator('#' + fr).locator(sel).first().click(); await page.waitForTimeout(300); }
  if (c.click2) { const [fr, sel] = c.click2.split(':'); await page.frameLocator('#' + fr).locator(sel).first().click(); await page.waitForTimeout(300); await page.mouse.move(0, 0); }
  if (c.menu) { await page.evaluate(([action, id]) => window.__HV.emit('menu', { action, id }), c.menu); await page.waitForTimeout(900); }
  if (c.confirm) { await page.frameLocator('#pane').locator('dialog.hv-dialog button[value=yes]').click(); await page.waitForTimeout(500); }
  if (c.tabs) { await page.frameLocator('#pane').locator('body').click({ position: { x: 5, y: 5 } }); for (let i = 0; i < c.tabs; i++) await page.keyboard.press('Tab'); await page.waitForTimeout(200); }
  if (c.sw !== undefined) { const f = page.frameLocator('#pane'); await f.locator('body').evaluate(() => window.hvSwitcher(false)); await page.waitForTimeout(300); if (c.sw) await page.keyboard.type(c.sw); await page.waitForTimeout(300); }
  if (c.lbclick) { const f = page.frameLocator('#pane'); await f.locator(c.lbclick).first().dispatchEvent('mousedown'); await page.waitForTimeout(300); }
  if (c.slash) { const inp = page.frameLocator('#pane').locator('#input'); await inp.click(); await page.keyboard.type('/д'); await page.waitForTimeout(300); await page.keyboard.press('Backspace'); await page.waitForTimeout(300); }
  await page.waitForTimeout(c.wait || 300);
  await page.screenshot({ path: `${out}/${name}.png` });
  if (errs.length) console.log(name, 'ERRORS:', errs.join(' | '));
  await ctx.close();
}
await browser.close(); srv.close(); console.log('ok', pick.length, '->', out);
