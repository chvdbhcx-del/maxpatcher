// Made-up data and screens for the «Авто-повтор» previews (shoot.cjs --rp). Names, chats and texts are invented.
// The module pages are the real assets/ui pages (repeat.js is shared with Windows: hivomax/ui/repeat.js) with a
// fake app bridge; the chat screen is an HTML copy of the native views (AccountBar.kt, RepeatBar.kt) over a
// Max-like demo chat.

const now = Math.floor(Date.now() / 1000);
const h = (x) => now - Math.round(x * 3600);
const w = (account, key, name, color, text, sentH, media) => ({ account, key, name, color, text, media: media || '', sent_at: h(sentH), due_at: h(sentH) + 24 * 3600 });

/** repeat::View, the same shape as on Windows (hivomax/src/repeat.rs). */
const view = (on = true) => ({
  config: { enabled: on, after_h: 24, what: 'same', text: 'Здравствуйте! Напомню о своём сообщении выше 🙂', night: false, daily_limit: 30, accounts: on ? ['a1', 'a3'] : [] },
  accounts: ['a1', 'a2', 'a3'].map((id) => ({ id, on: on && id !== 'a2', sent_day: { a1: 3, a3: 1 }[id] || 0 })),
  waiting: on ? [
    w('a1', 'r1', 'Ирина Соколова', '#00a7b5', 'Здравствуйте, Ирина! Это «Сад и дом». Вы оставляли заявку на саженцы яблони — подскажите, на какой адрес доставить?', 23.4),
    w('a1', 'r2', '+7 912 345-67-80', '#8696a0', 'Добрый вечер! Пишу по вашей заявке на сайте. Удобно сейчас обсудить заказ?', 20.8),
    w('a3', 'r3', 'Пётр Волков', '#7b61ff', 'Прайс на декабрь во вложении. Если что-то заинтересует, напишите — подберём.', 14.2, '📄 Прайс-декабрь.pdf'),
    w('a1', 'r4', 'Марина Л.', '#d1499b', 'Марина, здравствуйте! Ваш заказ собран, когда удобно получить?', 2.5),
  ] : [],
  journal: on ? [
    { at: h(0.6), account: 'a1', chat: 'Олег Р.', text: 'Здравствуйте, Олег! Это «Сад и дом». Готовы оформить ваш заказ — подтвердите, пожалуйста, адрес доставки.', result: 'sent', note: 'Через сутки без ответа: отправлено то же сообщение.' },
    { at: h(1.9), account: 'a3', chat: 'Денис К.', text: '', result: 'replied', note: 'Клиент ответил через 5 ч — повтор не нужен.' },
    { at: h(4.3), account: 'a1', chat: 'Анна', text: '', result: 'own', note: 'Вы написали в чат ещё раз сами — повтор отменён.' },
    { at: h(9.5), account: 'a1', chat: 'Сергей М.', text: 'Добрый день! Пишу по вашей заявке — когда удобно созвониться?', result: 'sent', note: 'Через сутки без ответа: отправлено то же сообщение.' },
    { at: h(26), account: 'a3', chat: 'Ольга', text: '', result: 'cancel', note: '' },
  ] : [],
});

const ICON = {
  bot: '<rect x="4.5" y="8" width="15" height="11" rx="3.5"/><path d="M12 4.5V8M9.5 12.5v1M14.5 12.5v1M2.5 13v2M21.5 13v2"/>',
  repeat: '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  gear: '<path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  clip: '<path d="M21 11.5l-8.5 8.5a5 5 0 0 1-7-7L14 4.5a3.3 3.3 0 0 1 4.7 4.7L10.2 17.7a1.7 1.7 0 0 1-2.4-2.4L15.5 7.6"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>',
  dots: '<path d="M12 5h.01M12 12h.01M12 19h.01"/>',
  ticks: '<path d="M2 12.5l4 4 8-9M10 16.5l1 1 8-10"/>',
};
const svg = (name, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24">${ICON[name]}</svg>`;

/**
 * The phone with a Max chat open. kind: 'wait' (our first message, the repeat is coming: RepeatBar over
 * the chat), 'sent' (the repeat went out: our message twice, the bar says so once and then hides).
 */
function chatScreen({ scheme, kind }) {
  const dark = scheme === 'dark';
  const c = dark
    ? { bg: '#0b141a', head: '#202c33', fg: '#e9edef', mut: '#8696a0', inb: '#202c33', outb: '#005c4b', outfg: '#e9edef', field: '#2a3942', surface: '#111b21', pill: '#202c33', fg2: 'rgba(233,237,239,.7)', sep: 'rgba(134,150,160,.18)', wall: '#0b141a', tick: '#53bdeb', day: '#182229' }
    : { bg: '#efeae2', head: '#f0f2f5', fg: '#111b21', mut: '#667781', inb: '#ffffff', outb: '#d9fdd3', outfg: '#111b21', field: '#ffffff', surface: '#ffffff', pill: '#f0f2f5', fg2: 'rgba(17,27,33,.68)', sep: 'rgba(134,150,160,.28)', wall: '#efeae2', tick: '#53bdeb', day: '#ffffff' };
  const accent = dark ? '#00a884' : '#008069';
  const tiles = [['РА', '#00A884', 3, true], ['ЛИ', '#F7891F', 0, false, false, true], ['МР', '#7B61FF', 12, false, true], ['СЕ', '#E53935', 2, false, true]];
  const first = 'Здравствуйте, Ирина! Это «Сад и дом». Вы оставляли заявку на саженцы яблони — подскажите, на какой адрес доставить?';
  const msgs = kind === 'sent'
    ? `<div class="day">Вчера</div><div class="m out">${first}<time>19:42 ${svg('ticks', 'tk')}</time></div><div class="day">Сегодня</div><div class="m out">${first}<time>19:42 ${svg('ticks', 'tk')}</time></div>`
    : `<div class="day">Вчера</div><div class="m out">${first}<time>19:42 ${svg('ticks', 'tk')}</time></div>`;
  const bar = kind === 'sent'
    ? `<div class="rpbar">${svg('repeat', 'ic')}<span class="tx"><b>Повтор отправлен в 19:42</b><small>Больше повторов в этот чат не будет</small></span><button>OK</button></div>`
    : `<div class="rpbar">${svg('repeat', 'ic')}<span class="tx"><b>Повтор через 36 мин</b><small>если клиент молчит · в 19:42</small></span><button>Сейчас</button><button class="q">Отменить</button></div>`;
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  *{box-sizing:border-box} html,body{margin:0;height:100%;overflow:hidden}
  body{font:15px/1.3 Roboto,system-ui,sans-serif;background:${c.bg};color:${c.fg};display:flex;flex-direction:column}
  svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
  /* Max, narrow layout: header, wallpaper, bubbles, composer */
  .hdr{flex:none;display:flex;align-items:center;gap:10px;padding:8px 10px;background:${c.head};color:${c.fg}}
  .hdr svg{width:24px;height:24px;color:${c.mut}} .hdr .sp{flex:1;min-width:0}
  .av{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;color:#fff;font-weight:600;background:#00a7b5;flex:none}
  .hdr b{display:block;font-weight:500;font-size:16px} .hdr small{color:${c.mut};font-size:13px}
  .msgs{flex:1;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end;gap:4px;padding:12px 14px;background:${c.wall}}
  .m{max-width:82%;padding:6px 8px 8px 9px;border-radius:8px;background:${c.inb};font-size:14.5px;line-height:1.35;box-shadow:0 1px .5px rgba(11,20,26,.13)}
  .m.out{align-self:flex-end;background:${c.outb};color:${c.outfg};border-top-right-radius:0}
  .m time{float:right;margin:8px 0 -4px 10px;font-size:11px;color:${c.mut};display:inline-flex;align-items:center;gap:3px}
  .m time .tk{width:16px;height:16px;color:${c.tick};stroke-width:1.6}
  .day{align-self:center;font-size:12.5px;color:${c.mut};background:${c.day};padding:5px 12px;border-radius:8px;margin:8px 0 4px;box-shadow:0 1px .5px rgba(11,20,26,.13)}
  .comp{flex:none;display:flex;align-items:center;gap:8px;padding:6px 8px 8px;background:${c.wall}}
  .comp .f{flex:1;display:flex;align-items:center;gap:10px;padding:11px 14px;border-radius:24px;background:${c.field};color:${c.mut}}
  .comp .f svg{width:22px;height:22px} .comp .f span{flex:1}
  .comp .mic{width:48px;height:48px;border-radius:50%;background:#00a884;color:#fff;display:grid;place-items:center} .comp .mic svg{width:22px;height:22px}
  .demo{position:absolute;right:12px;top:136px;padding:3px 9px;border-radius:8px;background:rgba(0,0,0,.55);color:#fff;font-size:11px}
  /* RepeatBar.kt (like AiBar.kt): 52dp, the strip's surface colour, a hairline under it; icon, two lines, text buttons */
  .rpbar{flex:none;min-height:52px;display:flex;align-items:center;gap:10px;padding:4px 4px 4px 14px;background:${c.surface};box-shadow:inset 0 -1px 0 ${c.sep}}
  .rpbar .ic{width:20px;height:20px;color:${accent};flex:none}
  .rpbar .tx{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.25}
  .rpbar b{font-weight:500;font-size:14px}
  .rpbar small{font-size:12px;color:${c.fg2};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .rpbar button{flex:none;border:0;background:none;color:${accent};font:500 14px Roboto,system-ui,sans-serif;padding:10px 8px;border-radius:18px}
  .rpbar button.q{color:${c.fg2}}
  /* AccountBar.kt: 60dp, 56dp account tiles, 48dp «+», «ИИ-ответы», «Повтор», gear */
  .strip{flex:none;height:60px;display:flex;align-items:center;background:${c.surface};box-shadow:inset 0 1px 0 ${c.sep};padding:0 2px}
  .tiles{flex:1;display:flex;padding-left:4px;overflow:hidden}
  .t{position:relative;width:52px;height:60px;display:grid;place-items:center;flex:none}
  .t .c{width:38px;height:38px;border-radius:50%;display:grid;place-items:center;color:#fff;font:500 15px Roboto,system-ui,sans-serif}
  .t.sel::before{content:'';position:absolute;left:1px;top:5px;width:50px;height:50px;border-radius:16px;background:${c.pill}}
  .t.sel .c{position:relative;box-shadow:0 0 0 2px ${c.pill},0 0 0 4px #00a884}
  .t.sleep .c{opacity:.59}
  .bd{position:absolute;left:29px;top:5px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:#25d366;color:${dark ? '#111b21' : '#fff'};font:500 10.5px/17px Roboto,system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px ${c.surface}}
  .t.sleep .bd{background:${dark ? '#5F6368' : '#8696a0'};color:#fff}
  .moon{position:absolute;left:33px;top:37px;width:15px;height:15px;border-radius:50%;background:${c.surface};display:grid;place-items:center}
  .moon i{width:10px;height:10px;border-radius:50%;background:${dark ? '#5F6368' : '#8696a0'};-webkit-mask:radial-gradient(circle at 80% 25%,transparent 4px,#000 4.5px)}
  .bolt{position:absolute;left:6px;top:36px;width:15px;height:15px;border-radius:50%;background:#00a884;box-shadow:0 0 0 2px ${c.surface};color:#fff;font:700 9px/15px sans-serif;text-align:center}
  .b{position:relative;width:44px;height:60px;display:grid;place-items:center;color:${c.fg2};flex:none}
  .b svg{width:24px;height:24px}
  .b .st{position:absolute;left:29px;top:16px;width:11px;height:11px;border-radius:50%;background:${c.surface};display:grid;place-items:center}
  .b .st i{width:8px;height:8px;border-radius:50%;background:#00a884}
  .b .st.off i{background:#8696a0}
</style>
<div class="hdr">${svg('back')}<div class="av">ИС</div><div class="sp"><b>Ирина Соколова</b><small>был(а) вчера в 21:15</small></div>${svg('dots')}</div>
${bar}
<div class="msgs">${msgs}</div>
<div class="comp"><div class="f">${svg('smile')}<span>Сообщение</span>${svg('clip')}</div><div class="mic">${svg('mic')}</div></div>
<div class="demo">демо-данные</div>
<div class="strip"><div class="tiles">${tiles.map(([ini, col, n, sel, sleep, bolt]) => `<div class="t${sel ? ' sel' : ''}${sleep ? ' sleep' : ''}"><span class="c" style="background:${col}">${ini}</span>${n ? `<span class="bd">${n}</span>` : ''}${sleep ? '<span class="moon"><i></i></span>' : ''}${bolt ? '<span class="bolt">ϟ</span>' : ''}</div>`).join('')}</div>
<div class="b">${svg('plus')}</div><div class="b">${svg('bot')}<span class="st off"><i></i></span></div><div class="b">${svg('repeat')}<span class="st"><i></i></span></div><div class="b">${svg('gear')}</div></div>
</html>`;
}

/** The repeat scenarios for shoot.cjs; `demo` makes the app snapshot. */
function scenarios(demo) {
  const st = demo({ version: '0.1.0' });
  const base = { state: st, rp: view(), section: 'rp' };
  return [
    { name: 'rp-1-settings-light', scheme: 'light', ...base },
    { name: 'rp-2-settings-dark', scheme: 'dark', ...base },
    { name: 'rp-3-when-light', scheme: 'light', ...base, run: "document.querySelector('#rpAfter').closest('.card').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'rp-4-own-text-light', scheme: 'light', ...base, run: "document.querySelector('#rpOwn').click(); document.querySelector('#rpAfter').closest('.card').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'rp-5-waiting-light', scheme: 'light', ...base, click: '#rpTabWaiting' },
    { name: 'rp-6-waiting-dark', scheme: 'dark', ...base, click: '#rpTabWaiting' },
    { name: 'rp-7-journal-light', scheme: 'light', ...base, click: '#rpTabJournal' },
    { name: 'rp-8-off-light', scheme: 'light', state: st, rp: view(false), section: 'rp' },
    { name: 'rp-9-settings-link-light', scheme: 'light', state: st, rp: view(), run: "document.querySelector('#rpLink').scrollIntoView({block:'center'})" },
    { name: 'rp-10-chat-light', scheme: 'light', chat: { scheme: 'light', kind: 'wait' } },
    { name: 'rp-11-chat-dark', scheme: 'dark', chat: { scheme: 'dark', kind: 'wait' } },
    { name: 'rp-12-chat-sent-light', scheme: 'light', chat: { scheme: 'light', kind: 'sent' } },
  ];
}

module.exports = { view, chatScreen, scenarios };
