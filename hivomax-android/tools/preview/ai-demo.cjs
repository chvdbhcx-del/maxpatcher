// Made-up data and screens for the «ИИ-ответы» previews (shoot.cjs --ai). Names, chats and texts are invented.
// The account strip and the chat bar are HTML copies of the native views (AccountBar.kt, AiBar.kt) with the
// same sizes and colours; the settings pages are the real assets/ui pages with a fake app bridge.

const now = Math.floor(Date.now() / 1000);
const ago = (min) => now - min * 60;

const providers = [
  ['openai', 'OpenAI', false, false, 'https://api.openai.com/v1', '', 'sk-proj-… (platform.openai.com)'],
  ['anthropic', 'Anthropic Claude', false, false, 'https://api.anthropic.com', 'claude-opus-5-5', 'sk-ant-… (console.anthropic.com)'],
  ['gemini', 'Google Gemini', false, false, 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-flash-latest', 'AIza… (aistudio.google.com)'],
  ['openrouter', 'OpenRouter', false, false, 'https://openrouter.ai/api/v1', '', 'sk-or-… (openrouter.ai/keys)'],
  ['groq', 'Groq', false, false, 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile', 'gsk_… (console.groq.com)'],
  ['xai', 'xAI Grok', false, false, 'https://api.x.ai/v1', '', 'xai-… (console.x.ai)'],
  ['deepseek', 'DeepSeek', false, false, 'https://api.deepseek.com', 'deepseek-chat', 'sk-… (platform.deepseek.com)'],
  ['mistral', 'Mistral', false, false, 'https://api.mistral.ai/v1', 'mistral-small-latest', 'console.mistral.ai → API Keys'],
  ['together', 'Together AI', false, false, 'https://api.together.xyz/v1', '', 'api.together.ai → API Keys'],
  ['perplexity', 'Perplexity', false, false, 'https://api.perplexity.ai', 'sonar', 'pplx-… (perplexity.ai/settings/api)'],
  ['ollama', 'Ollama (свой сервер)', true, true, 'http://localhost:11434/v1', '', 'не нужен'],
  ['custom', 'Свой (OpenAI-совместимый)', true, true, '', '', 'если сервер просит'],
].map(([id, title, keyless, own_base, base, default_model, key_hint]) => ({ id, title, keyless, own_base, base, default_model, key_hint }));

const view = (over = {}) => Object.assign({
  config: {
    enabled: true, provider: 'openrouter', base_url: '', model: 'deepseek/deepseek-chat-v3.1:free',
    persona: 'Ты Анна, помощник магазина «Сад и дом». Отвечай дружелюбно, на «вы». Предлагай оформить заказ на сайте.',
    knowledge: 'Часы работы: пн–сб 9:00–20:00.\nДоставка по городу — 300 ₽, бесплатно от 5000 ₽.\nАдрес: ул. Садовая, 12.\nСамовывоз — в тот же день после 14:00.',
    handoff_text: 'Сейчас подключу специалиста, он ответит вам в этом чате.',
    pause_s: 2, daily_limit: 100, operator_pause_min: 60, skip_muted: true, accounts: ['a1', 'a3'],
  },
  has_key: true,
  accounts: [
    { id: 'a1', on: true, paused: null, status: 'следит за новыми сообщениями', sent_day: 14 },
    { id: 'a2', on: false, paused: null, status: '', sent_day: 0 },
    { id: 'a3', on: true, paused: 'поставлено вами', status: '', sent_day: 3 },
  ],
  chats: [
    { account: 'a1', key: 'k1', name: 'Ольга Петрова', stopped: 'передан человеку: просит оформить возврат', paused_until: 0, reason: '', replied_at: ago(35) },
    { account: 'a3', key: 'k2', name: 'Дмитрий Козлов', stopped: null, paused_until: now + 42 * 60, reason: 'вы написали в чат сами', replied_at: 0 },
  ],
  answering: [
    { account: 'a1', key: 'k3', name: 'Екатерина Смирнова', stopped: null, paused_until: 0, reason: '', replied_at: ago(4) },
    { account: 'a1', key: 'k4', name: 'Сергей Волков', stopped: null, paused_until: 0, reason: '', replied_at: ago(27) },
    { account: 'a3', key: 'k5', name: 'Ирина Новикова', stopped: null, paused_until: 0, reason: '', replied_at: ago(80) },
  ],
  journal: [
    { at: ago(4), account: 'a1', chat: 'Екатерина Смирнова', text: 'Доставка по городу — 300 ₽, от 5000 ₽ бесплатно. Привезём завтра с 10 до 14, удобно?', result: 'sent', note: '' },
    { at: ago(27), account: 'a1', chat: 'Сергей Волков', text: 'Да, самовывоз с ул. Садовой, 12 — сегодня после 14:00.', result: 'sent', note: '' },
    { at: ago(35), account: 'a1', chat: 'Ольга Петрова', text: 'Сейчас подключу специалиста, он ответит вам в этом чате.', result: 'handoff', note: 'Передано человеку: просит оформить возврат. Бот больше не отвечает в этом чате, пока вы его не вернёте.' },
    { at: ago(41), account: 'a3', chat: 'Дмитрий Козлов', text: '', result: 'operator', note: 'Вы ответили в этом чате сами — бот молчит здесь 60 мин' },
    { at: ago(52), account: 'a3', chat: '', text: '', result: 'paused', note: 'ИИ-ответы поставлены на паузу вручную' },
    { at: ago(80), account: 'a3', chat: 'Ирина Новикова', text: 'Здравствуйте! Я виртуальный ассистент магазина. Позвать менеджера?', result: 'sent', note: '' },
    { at: ago(95), account: 'a1', chat: 'Алексей Морозов', text: 'Пн–сб с 9:00 до 20:00, в воскресенье выходной.', result: 'skip', note: 'Ответ не отправлен: в поле ввода есть недописанный текст' },
  ],
  idle_min: 2, operator_pause_min: 60, providers,
}, over);

const models = {
  provider: 'openrouter',
  recommended: 'deepseek/deepseek-chat-v3.1:free',
  models: [
    { id: 'deepseek/deepseek-chat-v3.1:free', free: true, recommended: true },
    { id: 'qwen/qwen3-235b-a22b:free', free: true, recommended: false },
    { id: 'meta-llama/llama-3.3-70b-instruct:free', free: true, recommended: false },
    { id: 'openai/gpt-5-mini', free: false, recommended: false },
    { id: 'google/gemini-3.5-flash', free: false, recommended: false },
    { id: 'anthropic/claude-opus-5-5', free: false, recommended: false },
    { id: 'mistralai/mistral-small-3.2', free: false, recommended: false },
  ],
};

const ICON = {
  bot: '<rect x="4.5" y="8" width="15" height="11" rx="3.5"/><path d="M12 4.5V8M9.5 12.5v1M14.5 12.5v1M2.5 13v2M21.5 13v2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  gear: '<path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  clip: '<path d="M21 11.5l-8.5 8.5a5 5 0 0 1-7-7L14 4.5a3.3 3.3 0 0 1 4.7 4.7L10.2 17.7a1.7 1.7 0 0 1-2.4-2.4L15.5 7.6"/>',
  send: '<path d="M4 12l16-8-6 16-2.5-6.5z"/>',
};
const svg = (name, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24">${ICON[name]}</svg>`;

/** The phone with a Max chat open: the bot bar (AiBar.kt) above the page, the account strip below. */
function chatScreen({ scheme, quiet }) {
  const dark = scheme === 'dark';
  const c = dark
    ? { bg: '#17181c', fg: '#f1f2f4', mut: '#8e939b', inb: '#25262b', outb: '#2b5ea6', outfg: '#fff', line: '#25262b', surface: '#0F0F12', pill: '#25262D', fg2: 'rgba(255,255,255,.68)', sep: 'rgba(255,255,255,.09)', field: '#222328' }
    : { bg: '#ffffff', fg: '#060708', mut: '#7d8188', inb: '#f1f2f4', outb: '#dcebff', outfg: '#060708', line: '#ececef', surface: '#EDEEF2', pill: '#FFFFFF', fg2: 'rgba(6,7,8,.68)', sep: 'rgba(157,164,172,.3)', field: '#f2f3f5' };
  const tiles = [['РА', '#007AFF', 0, true], ['ЛИ', '#F7891F', 1], ['МР', '#22B07D', 12], ['ДО', '#8E44AD', 2, false, true], ['А5', '#E53935', 0, false, true]];
  const msgs = quiet ? [
    [0, 'Здравствуйте! Хочу вернуть заказ 1042, не подошёл размер', '11:58'],
    [1, 'Сейчас подключу специалиста, он ответит вам в этом чате.', '11:58'],
    [0, 'Хорошо, жду', '11:59'],
  ] : [
    [0, 'Добрый день! Сколько стоит доставка по городу?', '12:01'],
    [1, 'Здравствуйте! Доставка по городу — 300 ₽, от 5000 ₽ бесплатно. Привезём завтра с 10 до 14, удобно?', '12:01'],
    [0, 'Да, отлично. А оплатить можно курьеру картой?', '12:03'],
  ];
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  *{box-sizing:border-box} html,body{margin:0;height:100%;overflow:hidden}
  body{font:15px/1.3 Roboto,system-ui,sans-serif;background:${c.bg};color:${c.fg};display:flex;flex-direction:column}
  svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
  /* AiBar.kt: 44dp, the strip's surface colour, a hairline under it; dot, text, a text button */
  .aibar{flex:none;height:44px;display:flex;align-items:center;gap:10px;padding:0 6px 0 14px;background:${c.surface};box-shadow:inset 0 -1px 0 ${c.sep}}
  .aibar .ic{width:20px;height:20px;color:${c.fg2};flex:none}
  .aibar .tx{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.2}
  .aibar b{font-weight:500;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .aibar small{font-size:12px;color:${c.fg2};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .aibar .dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:1px;background:${quiet ? '#9aa0a6' : '#22B07D'}}
  .aibar button{flex:none;border:0;background:none;color:#007AFF;font:500 14px Roboto,system-ui,sans-serif;padding:10px 10px;border-radius:18px}
  /* the demo Max chat */
  .hdr{flex:none;display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid ${c.line}}
  .hdr svg{width:24px;height:24px}
  .av{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;color:#fff;font-weight:600;background:${quiet ? '#e5574d' : '#7b61ff'}}
  .hdr b{display:block;font-weight:600} .hdr small{color:${c.mut};font-size:13px}
  .msgs{flex:1;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end;gap:6px;padding:12px}
  .m{max-width:80%;padding:7px 11px 6px;border-radius:16px;background:${c.inb};font-size:15px;line-height:1.35}
  .m.out{align-self:flex-end;background:${c.outb};color:${c.outfg}}
  .m time{float:right;margin:6px 0 0 10px;font-size:11px;color:${c.mut}}
  .m.out time{color:${dark ? 'rgba(255,255,255,.7)' : '#5a7da8'}}
  .day{align-self:center;font-size:12px;color:${c.mut};margin-bottom:4px}
  .comp{flex:none;display:flex;align-items:center;gap:10px;padding:8px 12px 10px}
  .comp .f{flex:1;padding:10px 14px;border-radius:20px;background:${c.field};color:${c.mut}}
  .comp svg{width:24px;height:24px;color:${c.mut}}
  .demo{position:absolute;right:12px;top:112px;padding:3px 9px;border-radius:8px;background:rgba(0,0,0,.55);color:#fff;font-size:11px}
  /* AccountBar.kt: 60dp, 56dp account tiles, 48dp «+», «ИИ-ответы», gear */
  .strip{flex:none;height:60px;display:flex;align-items:center;background:${c.surface};box-shadow:inset 0 1px 0 ${c.sep};padding:0 4px}
  .tiles{flex:1;display:flex;padding-left:4px}
  .t{position:relative;width:56px;height:60px;display:grid;place-items:center}
  .t .c{width:38px;height:38px;border-radius:50%;display:grid;place-items:center;color:#fff;font:500 15px Roboto,system-ui,sans-serif}
  .t.sel::before{content:'';position:absolute;left:3px;top:5px;width:50px;height:50px;border-radius:16px;background:${c.pill};box-shadow:0 1px 0 ${c.sep}}
  .t.sel .c{position:relative;box-shadow:0 0 0 2px ${c.pill},0 0 0 4px #007AFF}
  .t.sleep .c{opacity:.59}
  .bd{position:absolute;left:31px;top:5px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:#007AFF;color:#fff;font:500 10.5px/17px Roboto,system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px ${c.surface}}
  .t.sleep .bd{background:${dark ? '#5F6368' : '#707579'}}
  .moon{position:absolute;left:35px;top:37px;width:15px;height:15px;border-radius:50%;background:${c.surface};display:grid;place-items:center}
  .moon i{width:10px;height:10px;border-radius:50%;background:${dark ? '#5F6368' : '#707579'};-webkit-mask:radial-gradient(circle at 80% 25%,transparent 4px,#000 4.5px)}
  .b{position:relative;width:48px;height:60px;display:grid;place-items:center;color:${c.fg2}}
  .b svg{width:24px;height:24px}
  .b .st{position:absolute;left:31px;top:17px;width:11px;height:11px;border-radius:50%;background:${c.surface};display:grid;place-items:center}
  .b .st i{width:8px;height:8px;border-radius:50%;background:#22B07D}
</style>
<div class="aibar">${svg('bot', 'ic')}<span class="tx">${quiet
    ? '<b><span class="dot"></span>Бот молчит в этом чате</b><small>Передан человеку: просит оформить возврат</small>'
    : '<b><span class="dot"></span>Бот отвечает в этом чате</b><small>ИИ-ответы · сегодня ответов: 14 из 100</small>'}</span><button>${quiet ? 'Вернуть боту' : 'Пауза'}</button></div>
<div class="hdr">${svg('back')}<div class="av">${quiet ? 'ОП' : 'ЕС'}</div><div><b>${quiet ? 'Ольга Петрова' : 'Екатерина Смирнова'}</b><small>${quiet ? 'была 5 мин назад' : 'в сети'}</small></div></div>
<div class="msgs"><div class="day">Сегодня</div>${msgs.map(([o, t, tm]) => `<div class="m${o ? ' out' : ''}">${t}<time>${tm}</time></div>`).join('')}</div>
<div class="comp">${svg('clip')}<span class="f">Сообщение</span>${svg('send')}</div>
<div class="demo">демо-данные</div>
<div class="strip"><div class="tiles">${tiles.map(([ini, col, n, sel, sleep]) => `<div class="t${sel ? ' sel' : ''}${sleep ? ' sleep' : ''}"><span class="c" style="background:${col}">${ini}</span>${n ? `<span class="bd">${n}</span>` : ''}${sleep ? '<span class="moon"><i></i></span>' : ''}</div>`).join('')}</div>
<div class="b">${svg('plus')}</div><div class="b">${svg('bot')}<span class="st"><i></i></span></div><div class="b">${svg('gear')}</div></div>
</html>`;
}

/** The AI scenarios for shoot.cjs; `demo` makes the app snapshot. */
function scenarios(demo) {
  const st = demo({ version: '0.3.1' });
  const base = { state: st, ai: view(), models, section: 'ai' };
  return [
    { name: 'ai-1-settings-light', scheme: 'light', ...base },
    { name: 'ai-2-settings-dark', scheme: 'dark', ...base },
    { name: 'ai-3-service-light', scheme: 'light', ...base, run: "document.querySelector('#aiKinds').closest('.card').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'ai-4-models-dark', scheme: 'dark', ...base, run: "document.querySelector('#aiKinds').closest('.card').scrollIntoView({block:'start'}); setTimeout(() => { document.querySelector('#aiModel').focus(); }, 400)", wait: 1200 },
    { name: 'ai-5-test-light', scheme: 'light', ...base, test: 'Работает: deepseek/deepseek-chat-v3.1:free, ответ за 1,8 с. «Здравствуйте! Я Анна, виртуальный ассистент магазина «Сад и дом». Чем могу помочь?»', run: "document.querySelector('#aiKinds').closest('.card').scrollIntoView({block:'start'}); setTimeout(() => document.querySelector('#aiTest').click(), 400)", wait: 1300 },
    { name: 'ai-6-limits-light', scheme: 'light', ...base, run: "document.querySelector('#aiOpPause').closest('.card').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'ai-7-chats-light', scheme: 'light', ...base, click: '#aiTabChats' },
    { name: 'ai-8-chats-dark', scheme: 'dark', ...base, click: '#aiTabChats' },
    { name: 'ai-9-journal-light', scheme: 'light', ...base, click: '#aiTabJournal' },
    { name: 'ai-10-journal-dark', scheme: 'dark', ...base, click: '#aiTabJournal' },
    { name: 'ai-11-off-light', scheme: 'light', state: st, ai: view({ config: { ...view().config, enabled: false }, accounts: view().accounts.map((a) => ({ ...a, status: '' })) }), models, section: 'ai' },
    { name: 'ai-12-settings-link-light', scheme: 'light', state: st, ai: view(), models },
    { name: 'ai-13-chat-bar-light', scheme: 'light', chat: { scheme: 'light' } },
    { name: 'ai-14-chat-bar-dark', scheme: 'dark', chat: { scheme: 'dark' } },
    { name: 'ai-15-chat-quiet-light', scheme: 'light', chat: { scheme: 'light', quiet: true } },
  ];
}

module.exports = { view, models, chatScreen, scenarios };
