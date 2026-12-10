// Screenshots of the settings page at phone size, with a fake app bridge (no phone needed):
//   NODE_PATH=$(npm root -g) node hivomax-android/tools/preview/shoot.cjs <out dir>
// Names and counters are made up (demo data), as for the desktop screenshots.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const out = path.resolve(process.argv[2] || 'shots');
fs.mkdirSync(out, { recursive: true });

const ui = path.join(root, 'app/src/main/assets/ui');
const shared = path.resolve(root, '../hivomax/ui');
const files = {
  'settings.html': path.join(ui, 'settings.html'),
  'settings.css': path.join(ui, 'settings.css'),
  'settings.js': path.join(ui, 'settings.js'),
  'hivo.css': path.join(shared, 'hivo.css'),
  'icons.js': path.join(shared, 'icons.js'),
};

const demo = (over = {}) => Object.assign({
  accounts: [
    { id: 'a1', name: 'Работа', color: '#007AFF', keep_awake: true, media: { mic: 'allow', camera: 'allow' }, unread: 3, asleep: false, checking: false, checked_ago_min: null },
    { id: 'a2', name: 'Личный', color: '#F7891F', keep_awake: false, media: { mic: 'ask', camera: 'block' }, unread: 0, asleep: false, checking: false, checked_ago_min: null },
    { id: 'a3', name: 'Магазин «Ромашка»', color: '#22B07D', keep_awake: false, media: { mic: 'allow', camera: 'ask' }, unread: 12, asleep: true, checking: false, checked_ago_min: 7 },
  ],
  active: 'a1',
  settings: { sleep: true, keep_recent: 2, sleep_after_min: 10, check_every_min: 15, files: 'picker', notifications: true, background: true, zoom: 100, hide_bar_on_keyboard: true },
  version: '0.1.0', build: 0, multi_profile: true,
  android: { mic: true, camera: false, notifications: true, notifications_on: true, installs: false },
  update: null, update_state: '', update_busy: false,
}, over);

const scenarios = [
  { name: 'settings-light', scheme: 'light', state: demo() },
  { name: 'settings-dark', scheme: 'dark', state: demo() },
  { name: 'settings-calls', scheme: 'light', state: demo(), section: 'calls' },
  { name: 'settings-update', scheme: 'dark', state: demo({ update: { version: '0.1.1', build: 4 }, update_state: 'Доступна версия 0.1.1 (сборка 4)' }), section: 'updates' },
  { name: 'settings-palette', scheme: 'light', state: demo(), click: '.acc[data-id=a2] .av' },
];

(async () => {
  const browser = await chromium.launch();
  for (const s of scenarios) {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 851 }, deviceScaleFactor: 2.75, isMobile: true, hasTouch: true, colorScheme: s.scheme, locale: 'ru-RU' });
    const page = await ctx.newPage();
    await page.route('https://appassets.local/**', (r) => {
      const name = new URL(r.request().url()).pathname.split('/').pop();
      const f = files[name];
      if (!f) return r.fulfill({ status: 404, body: '' });
      const type = name.endsWith('.css') ? 'text/css' : name.endsWith('.js') ? 'text/javascript' : 'text/html';
      r.fulfill({ status: 200, contentType: type + '; charset=utf-8', body: fs.readFileSync(f) });
    });
    await page.addInitScript((state) => {
      window.HivoNative = { state: () => JSON.stringify(state), call: (c, a) => console.log('call', c, a) };
    }, s.state);
    await page.goto('https://appassets.local/settings.html');
    await page.waitForTimeout(300);
    if (s.section) await page.evaluate((x) => hvOpened(x), s.section);
    if (s.click) await page.click(s.click);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, s.name + '.png') });
    await ctx.close();
  }
  await browser.close();
  console.log('saved to', out);
})();
