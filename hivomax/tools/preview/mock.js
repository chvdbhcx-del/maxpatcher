// Mock of the Tauri IPC for UI previews (tools/preview). Injected into every frame; state lives in
// the top frame so the rail and the right pane see the same snapshot, like in the real app.
// the AI services and model lists of the preview (ai::catalog, ai_models)
var AI_PROVIDERS = [
  ['openai', 'OpenAI', 'sk-proj-… (platform.openai.com)', ''], ['anthropic', 'Anthropic Claude', 'sk-ant-… (console.anthropic.com)', 'claude-opus-5-5'],
  ['gemini', 'Google Gemini', 'AIza… (aistudio.google.com)', 'gemini-flash-latest'], ['openrouter', 'OpenRouter', 'sk-or-… (openrouter.ai/keys)', ''],
  ['groq', 'Groq', 'gsk_… (console.groq.com)', 'llama-3.3-70b-versatile'], ['xai', 'xAI Grok', 'xai-… (console.x.ai)', ''],
  ['deepseek', 'DeepSeek', 'sk-… (platform.deepseek.com)', 'deepseek-chat'], ['mistral', 'Mistral', 'console.mistral.ai → API Keys', 'mistral-small-latest'],
  ['together', 'Together AI', 'api.together.ai → API Keys', ''], ['perplexity', 'Perplexity', 'pplx-… (perplexity.ai/settings/api)', 'sonar'],
  ['ollama', 'Ollama (на этом компьютере)', 'не нужен', ''], ['custom', 'Свой (OpenAI-совместимый)', 'если сервер просит', ''],
].map(([id, title, key_hint, default_model]) => ({ id, title, key_hint, default_model, keyless: id === 'ollama' || id === 'custom', own_base: id === 'ollama' || id === 'custom',
  base: { ollama: 'http://localhost:11434/v1', custom: '' }[id] ?? 'https://api.example/v1' }));
var mods = (rec, ids, free = []) => ({ recommended: rec, models: [rec, ...ids].map((id) => ({ id, recommended: id === rec, free: free.includes(id) || id.endsWith(':free') })) });
var AI_MODELS = {
  openrouter: mods('deepseek/deepseek-chat-v3.1:free', ['z-ai/glm-4.5-air:free', 'qwen/qwen3-coder:free', 'openai/gpt-5-mini', 'openai/gpt-5', 'mistralai/mistral-small-3.2-24b-instruct:free',
    'meta-llama/llama-3.3-70b-instruct:free', 'google/gemini-3.5-flash', 'google/gemma-3-27b-it:free', 'anthropic/claude-sonnet-5-5', 'anthropic/claude-opus-5-5', 'x-ai/grok-4-fast']),
  gemini: mods('gemini-3.5-flash', ['gemini-flash-latest', 'gemini-3.5-pro', 'gemini-3-flash', 'gemini-3-pro', 'gemma-3-27b-it']),
  openai: mods('gpt-5.1-mini', ['gpt-5.1', 'gpt-5-mini', 'gpt-5', 'o4-mini', 'gpt-4.1-mini']),
  deepseek: mods('deepseek-chat', ['deepseek-reasoner']),
  anthropic: mods('claude-opus-5-5', ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5', 'claude-sonnet-5']),
};

(() => {
  const top = window.top;
  if (window === top) {
    const now = Math.floor(Date.now() / 1000);
    const scen = new URLSearchParams(location.search).get('s') || 'main';
    const base = [
      { id: 'a1', phone: '79990001001', max_name: 'Андрей Смирнов', name: 'Работа', color: '#e5574d', unread: 3 },
      { id: 'a2', phone: '79990001002', max_name: 'Нина', name: 'Личный', color: '#2a9df4', unread: 0, keep_awake: true },
      { id: 'a3', phone: '79990001003', name: 'Магазин', color: '#22b07d', unread: 12, asleep: true, checked_at: now - 600 },
      { id: 'a4', phone: '79990001004', name: 'Поддержка клиентов', color: '#7b61ff', unread: 0, checking: true },
      { id: 'a5', name: 'Семья', color: '#f7891f', unread: 128, asleep: true, checked_at: now - 3000 },
    ];
    let accounts = base.map((a) => ({ unread: 0, asleep: false, checking: false, keep_awake: false, checked_at: 0, audio: false, media: { mic: 'allow', camera: 'allow', screen: 'allow' }, ...a }));
    if (/calls|ask/.test(scen)) { accounts[0].media = { mic: 'allow', camera: 'ask', screen: 'allow' }; accounts[1].media = { mic: 'block', camera: 'block', screen: 'block' }; accounts[0].audio = /calls/.test(scen); }
    if (scen === 'many') for (let i = 6; i <= 16; i++) accounts.push({ id: 'a' + i, name: 'Аккаунт ' + i, color: ['#00a7b5', '#d1499b', '#8a6a4f'][i % 3], unread: i % 4 ? 0 : i, asleep: i % 2 === 0, checking: false, keep_awake: false, checked_at: now - 900, audio: false, media: { mic: 'ask', camera: 'ask', screen: 'allow' } });
    // network: the app through a proxy; accounts: a tunnel that works, one connecting, one failed, one straight
    const D = { kind: 'direct', label: '', login: false };
    const appNet = /net/.test(scen) ? { kind: 'proxy', label: 'socks5://45.10.22.7:1080', login: true } : D;
    accounts.forEach((a) => { a.net = null; a.net_now = appNet; a.net_waiting = false; a.net_restart = false; });
    if (/net/.test(scen)) {
      const wg = (label) => ({ kind: 'wg', label, login: false });
      accounts[0].net = accounts[0].net_now = wg('185.12.40.7:51820');
      accounts[1].net = accounts[1].net_now = wg('nl1.vpn.example:51820');
      accounts[3].net = accounts[3].net_now = wg('203.0.113.9:51820');
      accounts[4].net = accounts[4].net_now = D;
    }
    // the AI auto-reply: on in «Работа» and «Магазин» (paused after an AI error), off elsewhere
    if (/\bai\b|-ai|aipage/.test(scen) && !/aioff/.test(scen)) {
      accounts[0].ai = { paused: false, note: 'следит за новыми сообщениями' };
      accounts[2].ai = { paused: true, note: 'на паузе: Ошибка ИИ: HTTP 429: слишком много запросов или закончилась квота' };
      accounts[2].asleep = false; accounts[2].checked_at = 0;
    }
    // «Пул VPN и прокси»: Surfshark configs and a few proxies, four accounts in the pool
    const day = 86400;
    const X = (id, name, kind, country, ip, city) => ({ id, name, kind, label: kind === 'wg' ? name + '.prod.surfshark.com:51820' : name, country, seen: ip ? { ip, country, city, at: now - 3600, error: null } : null, taken_by: null });
    const exits = /pool/.test(scen) ? [
      X('x1', 'de-fra', 'wg', 'de', '185.216.33.104', 'Frankfurt am Main'), X('x2', 'de-ber', 'wg', 'de', '89.36.76.141', 'Berlin'), X('x3', 'de-muc', 'wg', 'de', '149.34.244.67', 'Munich'),
      X('x4', 'de-fra-st001', 'wg', 'de', '217.138.216.45', 'Frankfurt am Main'), X('x5', 'nl-ams', 'wg', 'nl', '81.19.209.12', 'Amsterdam'), X('x6', 'nl-ams-st002', 'wg', 'nl', '146.70.102.9', 'Amsterdam'),
      X('x7', 'pl-waw', 'wg', 'pl', '37.120.211.88', 'Warsaw'), X('x8', 'pl-gdn', 'wg', 'pl', null, ''), X('x9', 'fi-hel', 'wg', 'fi', '196.196.203.20', 'Helsinki'),
      X('x10', 'socks5://194.87.11.20:8000', 'proxy', 'de', '194.87.11.20', 'Düsseldorf'), X('x11', 'socks5://45.130.70.3:8000', 'proxy', 'nl', '45.130.70.3', 'Rotterdam'),
      X('x12', 'http://91.200.14.77:3128', 'proxy', '', null, ''),
    ] : [];
    if (exits.length) exits[11].seen = { ip: '', country: '', city: '', at: now - 600, error: 'выход не отвечает: сайты через него не открываются' };
    const pool = { exits, countries: [], every_days: 7, same_country: true };
    const recount = () => { const m = new Map(); pool.exits.forEach((e) => m.set(e.country || '?', (m.get(e.country || '?') || 0) + 1)); pool.countries = [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); };
    recount();
    const badge = (x, since, extra = {}) => { const e = exits.find((v) => v.id === x); e.taken_by = null; return { exit: x, name: e.name, country: e.country, seen: e.seen, since, next: since + 7 * day + 9000, short: null, waiting: null, ...extra }; };
    accounts.forEach((a) => { a.pool = null; });
    if (exits.length) {
      const own = { a1: badge('x1', now - 2 * day - 4000), a2: badge('x5', now - 6 * day - 50000), a3: badge('x2', now - 7 * day - 30000, { waiting: 'с этого аккаунта идёт рассылка' }), a4: badge('x7', now - 3 * day) };
      Object.entries(own).forEach(([id, b]) => { const a = accounts.find((v) => v.id === id); a.pool = b; exits.find((e) => e.id === b.exit).taken_by = id; const v = { kind: exits.find((e) => e.id === b.exit).kind, label: exits.find((e) => e.id === b.exit).label, login: false }; a.net_now = v; });
    }
    if (/one\b/.test(scen)) accounts = [accounts[0]];
    if (/(^|-)empty$/.test(scen)) accounts = [];
    if (/longname/.test(scen)) accounts[0].name = 'Очень длинное название аккаунта для теста';
    // names people really type: emoji, guillemets, symbols
    if (/symbols/.test(scen)) ['🏠 Дом', '«Ромашка» опт', 'ООО «Вектор»', '#1 магазин', '📱'].forEach((n, i) => { accounts[i].name = n; });
    top.__HV = {
      scen,
      listeners: [],
      state: {
        accounts, active: accounts[0]?.id ?? null, panel_open: /settings|bcpage|aipage|rppage|inpage/.test(scen), panel_repeat: /rppage/.test(scen), panel_inbox: /inpage/.test(scen), panel_all: /inall/.test(scen), inbox_unread: 5, repeat: { on: /rp/.test(scen) && !/rpoff/.test(scen), waiting: /rp/.test(scen) && !/rpoff/.test(scen) ? 4 : 0 }, panel_broadcast: /bcpage/.test(scen), panel_ai: /aipage/.test(scen), broadcasting: /bcpage/.test(scen) && !/bcempty|bcdraft|bcpaused|bctrial/.test(scen),
        lock: { on: /lock/.test(scen), auto: /lock/.test(scen) ? 5 : 0 },
        groups: /group/.test(scen) ? { current: /pick/.test(scen) ? 'g1' : '', list: [
          { id: 'g1', name: 'Работа и магазин', color: '#7B61FF', accounts: ['a1', 'a3', 'a4'], notify: true, quiet: true, quiet_from: '19:00', quiet_to: '09:00' },
          { id: 'g2', name: 'Личное', color: '#F7891F', accounts: ['a2'], notify: false, quiet: false, quiet_from: '22:00', quiet_to: '08:00' },
        ] } : { current: '', list: [] },
        app_net: appNet, calls_direct_now: false, pool,
        update: /update/.test(scen) ? { version: '0.1.4', build: 42 } : null,
        version: '0.1.3', build: 17,
        settings: { sleep: !/nosleep/.test(scen), keep_recent: 2, sleep_after_min: 10, check_every_min: 15, files: 'picker', notifications: true, quiet: /quiet/.test(scen), quiet_from: '22:00', quiet_to: '08:00', zoom: 100, autostart: false, close_to_tray: false, rail_inbox: true, rail_chats: true, rail_bcast: !/railhide/.test(scen), rail_ai: true, rail_repeat: !/railhide/.test(scen) },
      },
      log: [],
      asks: /ask-mic/.test(scen) ? [{ id: 1, account: 'a1', name: 'Работа', color: '#e5574d', device: 'mic', blocked: false }, { id: 2, account: 'a1', name: 'Работа', color: '#e5574d', device: 'camera', blocked: false }]
        : /ask-blocked/.test(scen) ? [{ id: 3, account: 'a2', name: 'Личный', color: '#2a9df4', device: 'camera', blocked: true }]
        : /ask-busy/.test(scen) ? [{ id: 5, account: 'a1', name: 'Работа', color: '#e5574d', device: 'mic', blocked: false, system: true, busy: true }]
        : /ask-system/.test(scen) ? [{ id: 4, account: 'a1', name: 'Работа', color: '#e5574d', device: 'mic', blocked: false, system: true }] : [],
      fail: /fail/.test(scen),
      ai: aiDemo(scen, now),
      rp: rpDemo(scen, now),
      emit(ev, payload) { for (const l of this.listeners) if (l.ev === ev) try { l.cb({ payload }); } catch (e) { console.error(e); } },
      push() { this.emit('state', structuredClone(this.state)); if (this.onchange) this.onchange(this.state); },
    };
  }
  const H = () => top.__HV;
  const cmds = {
    state_get: () => structuredClone(H().state),
    account_select: ({ id }) => { const s = H().state; s.active = id; s.panel_open = false; const a = s.accounts.find((x) => x.id === id); if (a) a.asleep = false; },
    panel_open: ({ intent } = {}) => {
      const s = H().state;
      if (intent && s.panel_open) setTimeout(() => H().emit('intent', { intent, solo: false }), 0);
      else if (intent) H().intent = 'solo:' + intent;
      s.panel_open = true; s.panel_broadcast = false; s.panel_ai = false; s.panel_repeat = false; s.panel_inbox = false;
    },
    broadcast_open: () => { Object.assign(H().state, { panel_open: true, panel_broadcast: true, panel_ai: false, panel_repeat: false, panel_inbox: false }); },
    ai_open: () => { Object.assign(H().state, { panel_open: true, panel_broadcast: false, panel_ai: true, panel_repeat: false, panel_inbox: false }); },
    repeat_open: () => { Object.assign(H().state, { panel_open: true, panel_broadcast: false, panel_ai: false, panel_repeat: true, panel_inbox: false }); },
    inbox_open: () => { Object.assign(H().state, { panel_open: true, panel_broadcast: false, panel_ai: false, panel_repeat: false, panel_inbox: true, panel_all: false }); },
    chats_open: () => { Object.assign(H().state, { panel_open: true, panel_broadcast: false, panel_ai: false, panel_repeat: false, panel_inbox: true, panel_all: true }); },
    inbox_get: () => inDemo(H().scen, H().state.accounts),
    inbox_act: (a) => { (H().acts ||= []).push(a); return null; },
    inbox_go: ({ account }) => { const s = H().state; s.active = account; s.panel_open = false; s.panel_inbox = false; },
    backup_export: () => 'C:\\Users\\Andi\\Downloads\\Hivo Max\\HivoMax-копия-2026-12-18.json',
    sort_get: () => structuredClone(H().sort || (H().sort = { enabled: true, rules: [{ id: 'pinned', on: true }, { id: 'unread', on: true }, { id: 'status', on: true }, { id: 'labels', on: false }, { id: 'done', on: true }] })),
    sort_set: ({ config }) => { H().sort = structuredClone(config); return structuredClone(config); },
    tpl_get: () => structuredClone(H().tpl || (H().tpl = [
      { title: 'доставка', text: '{имя|Здравствуйте}, доставка по городу — 300 ₽, бесплатно от 5000 ₽. Самовывоз: ул. Садовая, 12.' },
      { title: 'реквизиты', text: 'Реквизиты для оплаты: ИП Соколова А. В., ИНН 7700000000, р/с 40802810000000000000.' },
      { title: 'часы', text: 'Мы работаем пн–сб с 9:00 до 20:00, в воскресенье выходной.' },
    ])),
    tpl_set: ({ list }) => { H().tpl = structuredClone(list); return structuredClone(list); },
    rp_get: () => structuredClone(H().rp),
    rp_set: ({ config }) => { const r = H().rp; r.config = { ...config, accounts: r.config.accounts }; rpSync(); return structuredClone(r); },
    rp_account: ({ id, on }) => { const r = H().rp; r.config.accounts = on ? [...new Set([...r.config.accounts, id])] : r.config.accounts.filter((x) => x !== id); rpSync(); },
    rp_chat: ({ key, action }) => { const r = H().rp; const w = r.waiting.find((x) => x.key === key); r.waiting = r.waiting.filter((x) => x.key !== key); if (w) r.journal.unshift({ at: Math.floor(Date.now() / 1000), account: w.account, chat: w.name, text: action === 'now' ? w.text : '', result: action === 'now' ? 'sent' : 'cancel', note: '' }); rpSync(); },
    panel_close: () => { H().state.panel_open = false; },
    account_update: ({ id, patch }) => { Object.assign(H().state.accounts.find((x) => x.id === id), patch); },
    net_set: ({ id, net }) => { const s = H().state; const v = !net ? null : net.kind === 'direct' ? { kind: 'direct', label: '', login: false } : net.kind === 'proxy' ? { kind: 'proxy', label: 'socks5://198.51.100.20:1080', login: true } : { kind: 'wg', label: '198.51.100.20:51820', login: false }; if (id == null) { s.app_net = v || { kind: 'direct', label: '', login: false }; s.accounts.forEach((a) => { if (!a.net) a.net_now = s.app_net; }); } else { const a = s.accounts.find((x) => x.id === id); a.net = v; a.net_now = v || s.app_net; } },
    pool_add: ({ files, list }) => { const s = H().state; const n = (files || []).length + (list ? list.split('\n').filter((l) => l.trim()).length : 0); for (let i = 0; i < n; i++) s.pool.exits.push({ id: 'n' + Math.random(), name: (files[i] || {}).name || 'socks5://198.51.100.' + i + ':1080', kind: files[i] ? 'wg' : 'proxy', label: '', country: 'de', seen: null, taken_by: null }); return { added: n, same: 0, errors: [] }; },
    pool_remove: ({ exit }) => { const s = H().state; s.pool.exits = exit ? s.pool.exits.filter((e) => e.id !== exit) : []; },
    pool_config: ({ everyDays, sameCountry }) => { const s = H().state; s.pool.every_days = everyDays; s.pool.same_country = sameCountry; },
    pool_account: ({ id, on }) => { const s = H().state; const a = s.accounts.find((x) => x.id === id); const free = s.pool.exits.find((e) => !e.taken_by); if (on && free) { free.taken_by = id; a.pool = { exit: free.id, name: free.name, country: free.country, seen: free.seen, since: Math.floor(Date.now() / 1000), next: Math.floor(Date.now() / 1000) + 7 * 86400, short: null, waiting: null }; } else a.pool = null; },
    pool_rotate: () => new Promise((ok) => setTimeout(() => ok(true), 500)),
    pool_check: () => null,
    net_check: () => new Promise((ok, no) => setTimeout(() => (/netfail/.test(H().scen) ? no('Прокси не принял логин или пароль') : ok(184)), 400)),
    net_status: () => ({ a1: { state: 'up', handshake_ago: 14, rx: 0, tx: 0 }, a2: { state: 'connecting', rx: 0, tx: 0 }, a4: { state: 'failed', error: 'Не нашёл сервер WireGuard «203.0.113.9:51820»', rx: 0, tx: 0 } }),
    account_move: ({ id, to }) => { const l = H().state.accounts; const i = l.findIndex((x) => x.id === id); const [a] = l.splice(i, 1); l.splice(to, 0, a); },
    account_remove: ({ id }) => { const s = H().state; s.accounts = s.accounts.filter((x) => x.id !== id); if (s.active === id) s.active = s.accounts[0]?.id ?? null; },
    account_add: ({ name } = {}) => { const s = H().state; const id = 'n' + s.accounts.length; s.accounts.push({ net: null, net_now: s.app_net, id, name: name || 'Аккаунт ' + (s.accounts.length + 1), color: '#00a7b5', unread: 0, asleep: false, checking: false, keep_awake: false, checked_at: 0, audio: false, media: { mic: 'ask', camera: 'ask', screen: 'allow' } }); s.active = id; s.panel_open = false; },
    settings_set: ({ settings }) => { H().state.settings = settings; },
    lock_now: () => {},
    groups_set: ({ list }) => { H().state.groups.list = structuredClone(list); },
    groups_menu: () => {},
    lock_auto: ({ minutes }) => { H().state.lock.auto = minutes; },
    lock_set: ({ password, current }) => { const s = H().state; if (s.lock.on && current !== '1234') throw 'Неверный пароль'; if (password.length < 4) throw 'Не короче 4 символов'; s.lock = { on: true, auto: s.lock.auto }; },
    lock_off: ({ current }) => { if (current !== '1234') throw 'Неверный пароль'; H().state.lock = { on: false, auto: 0 }; },
    lock_open: ({ password }) => { if (password === '1234') return; H().tries = (H().tries || 0) + 1; throw H().tries >= 5 ? 'wait:30' : 'Неверный пароль'; },
    ask_list: () => structuredClone(H().asks),
    ask_answer: ({ id }) => { H().asks = H().asks.filter((a) => a.id !== id); H().emit('asks', structuredClone(H().asks)); },
    ask_settings: () => { H().state.panel_open = true; setTimeout(() => H().emit('focus-calls'), 300); },
    privacy_open: () => {},
    // Photos and documents of the broadcast (scenario «bcatt»): demo pictures drawn on a canvas.
    bc_attach_add: (buf, opts) => {
      const h = (opts && opts.headers) || {};
      const name = decodeURIComponent(h['x-name'] || 'file'), mime = decodeURIComponent(h['x-type'] || '') || 'application/octet-stream';
      bcAtts().push({ id: 'f' + Math.random().toString(16).slice(2, 10), name, mime, size: buf.byteLength || buf.length || 0, variants: [] });
    },
    bc_attach_remove: ({ id }) => { H().bcAtts = bcAtts().filter((a) => a.id !== id); },
    bc_attach_variants: ({ ids, variants }) => { for (const a of bcAtts()) if (ids.includes(a.id)) a.variants = [...new Set(variants)].sort((x, y) => x - y); },
    bc_configure: ({ limits }) => { if (limits) H().bcPhotos = limits.photos; },
    bc_attach_data: async ({ id }) => {
      const pal = { p1: ['#ffb36b', '#ff6f91', '☀'], p2: ['#58c7f3', '#2f6fdb', '≈'], p3: ['#8be38b', '#1f9e74', '✿'], p4: ['#c9a2ff', '#6b4ee6', '★'], p5: ['#ffd36b', '#ff8a3d', '◆'], p6: ['#7ce0d3', '#2a8c9e', '●'] }[id] || ['#ffd36b', '#ff8a3d', '◆'];
      const c = new OffscreenCanvas(480, 360), g = c.getContext('2d');
      const gr = g.createLinearGradient(0, 0, 480, 360); gr.addColorStop(0, pal[0]); gr.addColorStop(1, pal[1]);
      g.fillStyle = gr; g.fillRect(0, 0, 480, 360);
      g.fillStyle = 'rgba(255,255,255,0.22)'; g.beginPath(); g.arc(380, 80, 120, 0, 7); g.fill(); g.beginPath(); g.arc(60, 330, 150, 0, 7); g.fill();
      g.fillStyle = 'rgba(255,255,255,0.9)'; g.font = '120px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(pal[2], 240, 180);
      return (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
    },
    bc_get: () => {
      const now = Math.floor(Date.now() / 1000);
      const sc = H().scen;
      const empty = /bcempty/.test(sc), draft = /bcdraft/.test(sc), paused = /bcpaused/.test(sc), trialDone = /bctrial/.test(sc);
      const st = draft ? [] : trialDone ? ['sent', 'sent', 'not_found', 'sent', 'sent'] : ['sent', 'sent', 'not_found', 'sent', 'failed', 'sent'];
      const names = ['Анна', 'Пётр', '', 'Ирина', 'Олег', 'Мария', 'Сергей', '', 'Ольга', 'Денис', 'Алексей', 'Наталья'];
      const recipients = empty ? [] : names.map((name, i) => ({
        phone: '+7999000' + String(1001 + i), name, status: st[i] || 'pending', account: st[i] ? (i % 2 ? 'a2' : 'a1') : null,
        at: st[i] ? now - (6 - i) * 140 : null, variant: st[i] ? (i * 7) % 3 : null,
        note: st[i] === 'not_found' ? 'Max не нашёл номер (нет в Max или скрыт поиск по номеру)' : st[i] === 'failed' ? 'в чате нет поля ввода (человек, вероятно, запретил писать ему)' : '',
      }));
      const live = !empty && !draft && !paused && !trialDone;
      return {
        campaign: { attachments: bcAtts(), variants: empty ? [] : /bcbold/.test(sc) ? ['Здравствуйте, **{имя}**! Вы оставляли заявку — теперь мы __отвечаем здесь__.\nСкидка **20%** до пятницы, ~~старый адрес~~ больше не работает.\nСайт: sad.example.ru, 2*3*4, file_name_x'] : /bccompany/.test(sc) ? ['{имя|Здравствуйте}, это «Сад и дом». Вы оставляли заявку — отвечаем теперь здесь: sad.example.ru', 'Добрый день, {имя}! «Сад и дом» на связи: каталог и ответы тут: sad.example.ru', '{имя|Здравствуйте}, это «Пример Авто». Запись на сервис теперь здесь: auto.example.ru', 'Добрый день, {имя}! «Пример Авто»: все акции и запись тут: auto.example.ru'] : ['{имя|Здравствуйте}, вы оставляли заявку у нас. Теперь мы отвечаем здесь: example.ru/chat', 'Добрый день, {имя}! Мы переехали — все новости и ответы теперь тут: example.ru/chat', '{имя|Добрый день}, это «Пример». Наш новый канал для заявок: example.ru/chat'], accounts: empty ? [] : ['a1', 'a2'],
          limits: { pause_min_s: 2100, pause_max_s: 3600, per_hour: 2, per_day: 20, trial: 3, stop_errors: 3, photos: H().bcPhotos ?? 1 }, recipients,
          phase: empty || draft ? 'draft' : paused ? 'paused' : trialDone ? 'trial_done' : 'running',
          stop_reason: paused ? 'Max пишет об ограничении: «Слишком много сообщений, попробуйте позже». Рассылка остановлена, чтобы аккаунт не заблокировали. Сделайте перерыв хотя бы на сутки и уменьшите лимиты.' : '', trial_left: 0, created_at: now - 3600 },
        history: st.filter((x) => x === 'sent').length, current: live ? '+79990001007' : null, doing: live ? 'Отправляется: +79990001007' : '',
        accounts: empty ? [] : [{ id: 'a1', sent_hour: draft ? 0 : 3, sent_day: draft ? 0 : 3, off: null, next_in: 0, cooldown: 0 }, { id: 'a2', sent_hour: draft ? 0 : 2, sent_day: draft ? 0 : 2, off: paused ? 'Max пишет об ограничении' : null, next_in: live ? 96 : 0, cooldown: paused ? 86000 : 0 }],
      };
    },
    ai_get: () => structuredClone(H().ai),
    ai_set: ({ config, key }) => { const a = H().ai; a.config = { ...config, accounts: a.config.accounts }; if (key) a.has_key = true; if (key === '') a.has_key = false; aiSync(); return structuredClone(a); },
    ai_account: ({ id, on }) => { const a = H().ai; a.config.accounts = on ? [...new Set([...a.config.accounts, id])] : a.config.accounts.filter((x) => x !== id); aiSync(); },
    ai_pause: ({ id, paused }) => { const r = H().ai.accounts.find((x) => x.id === id); r.paused = paused ? 'поставлено вами' : null; aiSync(); },
    ai_chat: ({ key, action }) => { const a = H().ai; const c = [...a.chats, ...a.answering].find((x) => x.key === key); a.chats = a.chats.filter((x) => x.key !== key); a.answering = a.answering.filter((x) => x.key !== key); if (c && action === 'stop') a.chats.push({ ...c, stopped: 'остановлено вами' }); if (c && action === 'resume' && c.replied_at) a.answering.unshift({ ...c, stopped: null, paused_until: 0, reason: '' }); aiSync(); },
    ai_journal_clear: () => { H().ai.journal = []; aiSync(); },
    night_set: ({ config }) => { const a = H().ai; a.night = structuredClone(config); aiSync(); return structuredClone(a); },
    // the same prefixes as ai::detect
    ai_detect: ({ key }) => {
      const k = key.trim();
      const m = [['sk-ant-', 'anthropic'], ['sk-or-', 'openrouter'], ['sk-proj-', 'openai'], ['gsk_', 'groq'], ['xai-', 'xai'], ['pplx-', 'perplexity'], ['AIza', 'gemini'], ['AQ.', 'gemini']].find(([p]) => k.startsWith(p));
      if (m) return { provider: m[1], sure: true };
      return k.startsWith('sk-') ? { provider: 'openai', sure: false } : { provider: null, sure: false };
    },
    ai_models: ({ provider, key }) => new Promise((ok) => setTimeout(() => {
      const p = provider || (key && key.startsWith('sk-') ? 'deepseek' : 'gemini');
      ok({ provider: p, ...AI_MODELS[p] || { models: [{ id: 'model-1', free: false, recommended: true }], recommended: 'model-1' } });
    }, 250)),
    ai_test: () => new Promise((ok, no) => setTimeout(() => (/aifail/.test(H().scen) ? no('HTTP 401: ключ API не подошёл или нет доступа (API key not valid. Please pass a valid API key.)') : ok('Работает: ' + H().ai.config.model + ', ответ за 1,8 с. «Здравствуйте! Я виртуальный ассистент магазина «Сад и дом». Чем могу помочь?»')), 500)),
    update_install: () => (H().fail ? Promise.reject('не удалось проверить подпись пакета обновления (ошибка сети: соединение сброшено)') : new Promise(() => { [0, 21].forEach((mb, i) => setTimeout(() => H().emit('update-progress', { done: mb * 1048576, total: 48 * 1048576 }), 100 + i * 200)); })), // download in progress: stops at 21 of 48 МБ in the preview
  };
  // the auto-reply's view (autoreply::View) and the rail marks it drives
  function aiSync() {
    const h = H(); const a = h.ai;
    for (const r of a.accounts) r.on = a.config.accounts.includes(r.id);
    for (const acc of h.state.accounts) {
      const r = a.accounts.find((x) => x.id === acc.id);
      acc.ai = a.config.enabled && r && r.on ? { paused: !!r.paused, note: r.paused ? 'на паузе: ' + r.paused : r.status || 'включён' } : undefined;
    }
    setTimeout(() => h.emit('autoreply', structuredClone(a)), 0);
  }
  function rpSync() {
    const h = H(); const r = h.rp;
    for (const a of r.accounts) a.on = r.config.accounts.includes(a.id);
    h.state.repeat = { on: r.config.enabled, waiting: r.waiting.length };
    setTimeout(() => h.emit('repeat', structuredClone(r)), 0);
  }
  function bcAtts() {
    const h = H();
    if (!h.bcAtts) {
      const co = (id, name, variants) => ({ id, name, mime: 'image/jpeg', size: 1_200_000 + id.charCodeAt(1) * 90_000, variants });
      h.bcAtts = /bccompany/.test(h.scen) ? [
        co('p1', 'Сад-1.jpg', [0, 1]), co('p2', 'Сад-2.jpg', [0, 1]), co('p3', 'Сад-3.jpg', [0, 1]),
        co('p4', 'Авто-1.jpg', [2, 3]), co('p5', 'Авто-2.jpg', [2, 3]), co('p6', 'Авто-3.jpg', /bccompanyedit/.test(h.scen) ? [] : [2, 3]),
      ] : /bcatt/.test(h.scen) ? [
        { id: 'p1', name: 'Новое-меню.jpg', mime: 'image/jpeg', size: 1_840_000, variants: [] },
        { id: 'p2', name: 'Зал.jpg', mime: 'image/jpeg', size: 2_310_000, variants: [] },
        { id: 'p3', name: 'Терраса.png', mime: 'image/png', size: 3_020_000, variants: [] },
        { id: 'd1', name: 'Прайс-лист декабрь.pdf', mime: 'application/pdf', size: 412_000, variants: [] },
        { id: 'p4', name: 'Акция.jpg', mime: 'image/jpeg', size: 980_000, variants: [1] },
        { id: 'd2', name: 'Условия доставки.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 58_000, variants: [2] },
      ] : [];
    }
    return h.bcAtts;
  }
  window.__TAURI__ = {
    core: { invoke: async (cmd, args = {}, opts) => { H().log.push(cmd); const f = cmds[cmd]; const r = f ? f(args, opts) : null; if (cmd !== 'state_get') setTimeout(() => H().push(), 0); return r; } },
    event: { listen: async (ev, cb) => { H().listeners.push({ ev, cb }); return () => {}; }, emit: async (ev, p) => { H().emit(ev, p); } },
  };
})();

function aiDemo(scen, now) {
  const on = /\bai\b|-ai|aipage/.test(scen) && !/aioff/.test(scen);
  const ids = ['a1', 'a2', 'a3', 'a4', 'a5'];
  const status = { a1: 'следит за новыми сообщениями', a3: '', ...(/nightnow/.test(scen) ? { a2: 'следит за новыми сообщениями', a4: 'следит за новыми сообщениями' } : {}) };
  const t = (min) => now - min * 60;
  return {
    config: {
      enabled: on, provider: 'gemini', base_url: '', model: /aiold/.test(scen) ? 'gemini-2.5-flash' : /aipaste/.test(scen) ? '' : 'gemini-flash-latest',
      persona: on ? 'Ты Анна, помощник магазина «Сад и дом». Отвечай дружелюбно и на «вы», коротко. Предлагай оформить заказ на сайте sad.example.ru.' : '',
      knowledge: on ? 'Часы работы: пн–сб 9:00–20:00, вс — выходной.\nДоставка по городу — 300 ₽, бесплатно от 5000 ₽. Самовывоз: ул. Садовая, 12.\nОплата: картой при получении или на сайте.\nСаженцы приходят в апреле, предзаказ открыт.' : '',
      handoff_text: 'Сейчас подключу специалиста, он ответит вам в этом чате.', pause_s: 2, daily_limit: 100, accounts: on ? ['a1', 'a3'] : [],
    },
    has_key: on && !/aipaste/.test(scen), idle_min: 2, operator_pause_min: 60, providers: AI_PROVIDERS,
    accounts: ids.map((id) => ({ id, on: on && (id === 'a1' || id === 'a3'), paused: on && id === 'a3' ? 'Ошибка ИИ: HTTP 429: слишком много запросов или закончилась квота' : null, status: status[id] || '', sent_day: { a1: 23, a3: 41 }[id] || 0 })),
    chats: on ? [
      { account: 'a1', key: 'k1', name: 'Олег Р.', stopped: 'передан человеку: просит вернуть деньги за заказ', paused_until: 0, reason: '', replied_at: t(11) },
      { account: 'a1', key: 'k2', name: 'Марина Л.', stopped: null, paused_until: t(-42), reason: 'вы написали в чат сами', replied_at: t(40) },
    ] : [],
    answering: on ? [
      { account: 'a1', key: 'k3', name: 'Ирина Соколова', stopped: null, paused_until: 0, reason: '', replied_at: t(3) },
      { account: 'a3', key: 'k4', name: 'Пётр Волков', stopped: null, paused_until: 0, reason: '', replied_at: t(34) },
      { account: 'a1', key: 'k5', name: 'Анна', stopped: null, paused_until: 0, reason: '', replied_at: t(52) },
    ] : [],
    journal: on ? [
      { at: t(3), account: 'a1', chat: 'Ирина Соколова', text: 'Здравствуйте! Доставка по городу — 300 ₽, а от 5000 ₽ бесплатно. Оформить заказ можно на sad.example.ru', result: 'sent', note: '' },
      { at: t(11), account: 'a1', chat: 'Олег Р.', text: 'Сейчас подключу специалиста, он ответит вам в этом чате.', result: 'handoff', note: 'Передано человеку: просит вернуть деньги за заказ. Бот больше не отвечает в этом чате, пока вы его не вернёте.' },
      { at: t(18), account: 'a1', chat: 'Марина Л.', text: '', result: 'operator', note: 'Вы ответили в этом чате сами — бот молчит здесь 60 мин' },
      { at: t(26), account: 'a3', chat: 'Денис К.', text: '', result: 'error', note: 'Ошибка ИИ: HTTP 429: слишком много запросов или закончилась квота. Аккаунт на паузе — нажмите «Продолжить», когда проверите.' },
      { at: t(34), account: 'a3', chat: 'Пётр Волков', text: 'Да, я виртуальный ассистент магазина. Если хотите, позову живого специалиста.', result: 'sent', note: '' },
      { at: t(52), account: 'a1', chat: 'Анна', text: 'Мы работаем с понедельника по субботу, с 9:00 до 20:00. В воскресенье выходной.', result: 'sent', note: '' },
    ] : [],
    // «Автоответ в нерабочее время» (night::Config) — scenarios with «night»
    night: {
      enabled: /night/.test(scen) && !/nightoff/.test(scen), from: '19:00', to: '09:00', zone: 'kyiv', away_min: 10,
      text: /night/.test(scen) ? 'Здравствуйте! Спасибо, что написали в «Сад и дом». Рабочий день уже закончился — менеджер ответит вам завтра после {до}.' : 'Здравствуйте! Спасибо за сообщение. Сейчас нерабочее время — менеджер ответит вам после {до}.',
      accounts: /night/.test(scen) && !/nightoff/.test(scen) ? ['a2', 'a4'] : [], texts: /night/.test(scen) ? { a4: 'Добрый вечер! Склад работает до 18:00, завтра с {до} мы сразу ответим.' } : {},
    },
    night_now: /nightnow/.test(scen), away_for: /nightnow/.test(scen) ? 23 : 0,
    night_log: /nightnow/.test(scen) ? [
      { at: t(6), account: 'a2', chat: 'Ирина Соколова', text: '', result: 'night', note: '' },
      { at: t(19), account: 'a4', chat: 'Олег Р.', text: '', result: 'night', note: '' },
      { at: t(47), account: 'a2', chat: 'Анна', text: '', result: 'night', note: '' },
    ] : [],
  };
}

// «Автоповтор» (repeat::View): scenarios with «rp»; «rpoff» — as after install (off)
function rpDemo(scen, now) {
  const on = /rp/.test(scen) && !/rpoff/.test(scen);
  const h = (x) => now - Math.round(x * 3600);
  const w = (account, key, name, color, text, sentH, media) => ({ account, key, name, color, text, media: media || '', sent_at: h(sentH), due_at: h(sentH) + 24 * 3600 });
  return {
    config: { enabled: on, after_h: 24, what: 'same', text: 'Здравствуйте! Напомню о своём сообщении выше 🙂', night: false, daily_limit: 30, accounts: on ? ['a1', 'a3'] : [] },
    accounts: ['a1', 'a2', 'a3', 'a4', 'a5'].map((id) => ({ id, on: on && (id === 'a1' || id === 'a3'), sent_day: { a1: 3, a3: 1 }[id] || 0 })),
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
  };
}

// «Входящие»: chats of the loaded accounts (sleeping ones are not in it)
function inDemo(scen, accs) {
  const now = Math.floor(Date.now() / 1000);
  const L = (name, color) => ({ name, color });
  const r = (account, key, name, unread, last, ago, status, labels, note) => ({ account, key, name, unread, last, t: now - ago, status: status || '', labels: labels || [], note: !!note, w: !!unread || !!status || !!(labels && labels.length) });
  const rows = /inempty/.test(scen) ? [] : [
    r('a1', 'k1', 'Клиенты VIP', 4, 'Новый заказ #1042', 120, 'work', [L('VIP', '#e53935'), L('опт', '#1e88e5')], true),
    r('a4', 'k2', 'Анна Белова', 2, 'А можно с доставкой в субботу?', 560, 'new', [L('доставка', '#f57c00')]),
    r('a1', 'k3', 'Ирина Соколова', 1, 'Здравствуйте! Сколько стоит доставка в Химки?', 900, 'new', [L('доставка', '#f57c00')]),
    r('a2', 'k4', 'Мама', 3, 'Ты сегодня заедешь?', 1500),
    r('a1', 'k5', 'Олег Р.', 1, 'Скинь прайс', 3600, 'wait'),
    r('a4', 'k6', 'Сергей (сервис)', 0, 'Вы: Счёт отправил, жду оплату', 7200, 'wait', [L('опт', '#1e88e5')]),
    r('a2', 'k7', '+7 916 555-12-34', 1, 'Фото', 86400 + 400),
    r('a1', 'k8', 'ООО «Вектор»', 0, 'Вы: Договор во вложении', 86400 * 2, 'work', [L('VIP', '#e53935')], true),
    // read and unmarked: only in «Все чаты»
    r('a2', 'k9', 'Дмитрий', 0, 'Вы: Договорились, до завтра', 2400),
    r('a1', 'k10', 'Склад', 0, 'Отгрузка ушла', 5400),
    r('a4', 'k11', 'Курьер Алексей', 0, 'Буду через 20 минут', 86400 + 3600),
  ];
  const accounts = accs.map((a) => ({ id: a.id, name: a.name, color: a.color, on: !a.asleep }));
  return { accounts, rows };
}
