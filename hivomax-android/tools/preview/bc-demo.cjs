// Made-up data for the «Рассылка», «Прокси» and «Автоответ в нерабочее время» previews (shoot.cjs --bc).
const ai = require('./ai-demo.cjs');
const now = Math.floor(Date.now() / 1000);
const ago = (min) => now - min * 60;

const rec = (phone, name, status, extra = {}) => Object.assign({ phone, name, status, account: null, at: null, variant: null, photos: [], note: '' }, extra);
const bcView = (phase = 'running') => ({
  campaign: {
    variants: ['{имя|Здравствуйте}, вы оставляли заявку на доставку саженцев. **Весенний каталог** уже готов — прислать?', 'Добрый день, {имя}! Вы спрашивали про саженцы — открылся __предзаказ__ на весну. Рассказать подробнее?'],
    attachments: [
      { id: 'f1', name: 'каталог-весна.jpg', mime: 'image/jpeg', size: 412000, variants: [] },
      { id: 'f2', name: 'прайс.pdf', mime: 'application/pdf', size: 186000, variants: [] },
    ],
    accounts: ['a1', 'a3'],
    limits: { pause_min_s: 2100, pause_max_s: 3600, per_hour: 2, per_day: 20, trial: 3, stop_errors: 3, photos: 1 },
    recipients: [
      rec('+79991234501', 'Анна', 'sent', { account: 'a1', at: ago(160), variant: 0 }),
      rec('+79991234502', 'Пётр', 'sent', { account: 'a3', at: ago(120), variant: 1 }),
      rec('+79991234503', '', 'not_found', { account: 'a1', at: ago(80), note: 'Max не нашёл номер (нет в Max или скрыт поиск по номеру)' }),
      rec('+79991234504', 'Ирина', 'sent', { account: 'a3', at: ago(40), variant: 0 }),
      rec('+79991234505', 'Олег', 'pending'), rec('+79991234506', 'Мария', 'pending'), rec('+79991234507', '', 'pending'),
      rec('+79991234508', 'Сергей', 'pending'), rec('+79991234509', 'Елена', 'pending'),
    ],
    phase, stop_reason: '', trial_left: 0, created_at: ago(200),
  },
  history: 4,
  accounts: [
    { id: 'a1', sent_hour: 0, sent_day: 2, off: null, next_in: 1260, cooldown: 0 },
    { id: 'a3', sent_hour: 1, sent_day: 2, off: null, next_in: 2280, cooldown: 0 },
  ],
  doing: phase === 'running' ? 'Пауза: следующее сообщение через 21 мин' : '',
  current: null,
});

const nightView = () => Object.assign(ai.view(), {
  night: { enabled: true, from: '19:00', to: '09:00', zone: 'kyiv', away_min: 10, text: 'Здравствуйте! Спасибо за сообщение. Сейчас нерабочее время — менеджер ответит вам после {до}.', accounts: ['a1', 'a2'], texts: {} },
  night_now: true, away_for: 25,
  night_log: [{ at: ago(30), account: 'a1', chat: 'Светлана', text: '' }, { at: ago(95), account: 'a2', chat: 'Игорь Н.', text: '' }],
});

function scenarios(demo) {
  const st = demo();
  return [
    { name: 'bc-1-running-light', scheme: 'light', state: st, bc: bcView(), section: 'bc' },
    { name: 'bc-2-running-dark', scheme: 'dark', state: st, bc: bcView(), section: 'bc' },
    { name: 'bc-3-text-light', scheme: 'light', state: st, bc: bcView('trial_done'), section: 'bc', run: "document.querySelector('#bcText').closest('.card').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'bc-4-accounts-light', scheme: 'light', state: st, bc: bcView(), section: 'bc', run: "document.querySelector('#bcAccounts').closest('.card').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'bc-5-progress-light', scheme: 'light', state: st, bc: bcView(), section: 'bc', run: "document.querySelector('#bcTable').closest('.card').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'set-1-links-light', scheme: 'light', state: st, bc: bcView(), ai: nightView(), run: "document.querySelector('#aiLink').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'set-6-groups-light', scheme: 'light', state: { ...st, groups }, bc: bcView(), ai: nightView(), section: 'groupsCard', wait: 2200 },
    { name: 'set-7-groups-dark', scheme: 'dark', state: { ...st, groups }, bc: bcView(), ai: nightView(), section: 'groupsCard', wait: 2200 },
    { name: 'set-2-night-light', scheme: 'light', state: st, bc: bcView(), ai: nightView(), run: "document.querySelector('#night').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'set-3-night-dark', scheme: 'dark', state: st, bc: bcView(), ai: nightView(), run: "document.querySelector('#nAccounts').scrollIntoView({block:'start'})", wait: 900 },
    { name: 'set-4-proxy-light', scheme: 'light', state: st, bc: bcView(), ai: nightView(), px: { supported: true, on: true, label: 'http://185.22.10.4:3128', login: true, applied: true }, run: "document.querySelector('#proxy').scrollIntoView({block:'start'})", wait: 900 },
  ];
}

// «Группы аккаунтов»
const groups = { current: '', list: [
  { id: 'g1', name: 'Работа', color: '#7B61FF', accounts: ['a1', 'a3'], notify: true, quiet: true, quiet_from: '19:00', quiet_to: '09:00' },
  { id: 'g2', name: 'Личное', color: '#F7891F', accounts: ['a2'], notify: false, quiet: false, quiet_from: '22:00', quiet_to: '08:00' },
] };

module.exports = { bcView, scenarios };
