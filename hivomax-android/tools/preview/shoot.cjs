// Screenshots of the settings page at phone size, with a fake app bridge (no phone needed):
//   NODE_PATH=$(npm root -g) node hivomax-android/tools/preview/shoot.cjs <out dir> [<account strip dir>]
// The main screen (demo page + the account strip) needs the strip drawn by the real app code first:
//   cd hivomax-android && ./gradlew :app:testDebugUnitTest --tests '*RenderTest*' -Phivo.shots=<strip dir>
// Names and counters are made up (demo data), as for the desktop screenshots.
// The «ИИ-ответы» module: NODE_PATH=$(npm root -g) node hivomax-android/tools/preview/shoot.cjs <out dir> --ai
// (the account strip and the chat bar there are drawn in HTML after AccountBar.kt / AiBar.kt; the bridge is fake).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const args = process.argv.slice(2).filter((a) => a !== '--ai' && a !== '--rp' && a !== '--bc');
const out = path.resolve(args[0] || 'shots');
const aiOnly = process.argv.includes('--ai');
const rpOnly = process.argv.includes('--rp');
const bcOnly = process.argv.includes('--bc');
const barDir = args[1] ? path.resolve(args[1]) : null;
fs.mkdirSync(out, { recursive: true });

const ui = path.join(root, 'app/src/main/assets/ui');
const shared = path.resolve(root, '../hivomax/ui');
const files = {
  'settings.html': path.join(ui, 'settings.html'),
  'settings.css': path.join(ui, 'settings.css'),
  'settings.js': path.join(ui, 'settings.js'),
  'demo.html': path.join(ui, 'demo.html'),
  'bar-light.png': barDir && path.join(barDir, 'bar-light.png'),
  'bar-dark.png': barDir && path.join(barDir, 'bar-dark.png'),
  'main.html': 'MAIN',
  'chat.html': 'CHAT',
  'hivo.css': path.join(shared, 'hivo.css'),
  'icons.js': path.join(shared, 'icons.js'),
  'autoreply.css': path.join(shared, 'autoreply.css'),
  'autoreply.js': path.join(shared, 'autoreply.js'),
  'ai.css': path.join(ui, 'ai.css'),
  'repeat.css': path.join(shared, 'repeat.css'),
  'repeat.js': path.join(shared, 'repeat.js'),
  'rp.css': path.join(ui, 'rp.css'),
};
const ai = require('./ai-demo.cjs');
const rp = require('./rp-demo.cjs');
const bcd = require('./bc-demo.cjs');

const demo = (over = {}) => Object.assign({
  accounts: [
    { id: 'a1', phone: '79990001001', max_name: 'Андрей Смирнов', name: 'Работа', color: '#00A884', keep_awake: true, media: { mic: 'allow', camera: 'allow' }, unread: 3, asleep: false, checking: false, checked_ago_min: null },
    { id: 'a2', phone: '79990001002', max_name: 'Нина', name: 'Личный', color: '#F7891F', keep_awake: false, media: { mic: 'ask', camera: 'block' }, unread: 0, asleep: false, checking: false, checked_ago_min: null },
    { id: 'a3', name: 'Магазин «Ромашка»', color: '#7B61FF', keep_awake: false, media: { mic: 'allow', camera: 'ask' }, unread: 12, asleep: true, checking: false, checked_ago_min: 7 },
  ],
  active: 'a1',
  settings: { sleep: true, keep_recent: 2, sleep_after_min: 10, check_every_min: 15, files: 'picker', notifications: true, quiet: true, quiet_from: '22:00', quiet_to: '08:00', background: true, zoom: 100, hide_bar_on_keyboard: true },
  version: '0.1.0', build: 0, multi_profile: true,
  android: { mic: true, camera: false, notifications: true, notifications_on: true, installs: false },
  update: null, update_state: '', update_busy: false,
}, over);

// the phone screen: the open account's page above the account strip (60dp)
const MAIN = (scheme, id) => `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:calc(100% - 60px)}img{display:block;width:100%;height:60px}</style>
<iframe src="demo.html#${id}"></iframe><img src="bar-${scheme}.png">`;

const scenarios = bcOnly ? bcd.scenarios(demo) : rpOnly ? rp.scenarios(demo) : aiOnly ? ai.scenarios(demo) : [
  ...(barDir ? [
    { name: 'main-light', scheme: 'light', main: 'd000000000000001' },
    { name: 'main-dark', scheme: 'dark', main: 'd000000000000001' },
  ] : []),
  { name: 'settings-light', scheme: 'light', state: demo() },
  { name: 'settings-dark', scheme: 'dark', state: demo() },
  { name: 'settings-calls', scheme: 'light', state: demo(), section: 'calls' },
  { name: 'settings-update', scheme: 'dark', state: demo({ update: { version: '0.1.1', build: 4 }, update_state: 'Доступна версия 0.1.1 (сборка 4)' }), section: 'updates' },
  { name: 'settings-palette', scheme: 'light', state: demo(), click: '.acc[data-id=a2] .av' },
];

(async () => {
  const browser = await chromium.launch();
  for (const s of scenarios) {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 851 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: s.scheme, locale: 'ru-RU' });
    const page = await ctx.newPage();
    await page.route('https://appassets.local/**', (r) => {
      const name = new URL(r.request().url()).pathname.split('/').pop();
      let f = files[name];
      // any other page file: the app's own, else the one shared with Windows
      if (!f && fs.existsSync(path.join(ui, name))) f = path.join(ui, name);
      if (!f && fs.existsSync(path.join(shared, name))) f = path.join(shared, name);
      if (!f) return r.fulfill({ status: 404, body: '' });
      if (f === 'MAIN') return r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: MAIN(s.scheme, s.main) });
      if (f === 'CHAT') return r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: (rpOnly ? rp : ai).chatScreen(s.chat) });
      if (name.endsWith('.png')) return r.fulfill({ status: 200, contentType: 'image/png', body: fs.readFileSync(f) });
      const type = name.endsWith('.css') ? 'text/css' : name.endsWith('.js') ? 'text/javascript' : 'text/html';
      r.fulfill({ status: 200, contentType: type + '; charset=utf-8', body: fs.readFileSync(f) });
    });
    await page.addInitScript(({ state, view, models, test, rpv, bcv, pxv }) => {
      // the app's answers to the «ИИ-ответы» and «Повтор» modules (SettingsPanel.kt → AiEngine / RepeatEngine), made up
      const answer = (cmd) => ({ ai_get: view, ai_set: view, ai_models: models, ai_test: test, ai_detect: { provider: 'openrouter', sure: true }, rp_get: rpv, rp_set: rpv, bc_get: bcv, px_get: pxv, tpl_get: [], night_set: view, groups_set: true, sort_get: { enabled: true, rules: [{ id: 'pinned', on: true }, { id: 'unread', on: true }, { id: 'status', on: true }, { id: 'labels', on: false }, { id: 'done', on: true }] } })[cmd];
      window.HivoNative = {
        state: () => JSON.stringify(state),
        call: (c, a) => {
          const x = JSON.parse(a);
          if (c === 'ai' || c === 'rp' || c === 'bc' || c === 'app') {
            const v = answer(x.cmd);
            if (v !== undefined && v !== null) setTimeout(() => window.hvAiResult(x.id, true, v), 10);
          }
          if (c === 'rp' && x.cmd === 'rp_set') { Object.assign(rpv.config, x.args.config); setTimeout(() => window.hvRp(rpv), 20); }
        },
      };
      if (bcv) setTimeout(() => window.hvBc && window.hvBc(bcv), 50);
    }, { state: s.state, view: s.ai || null, models: s.models || null, test: s.test || '', rpv: s.rp || null, bcv: s.bc || null, pxv: s.px || { supported: true, on: false, label: '', login: false, applied: true } });
    await page.goto(`https://appassets.local/${s.main ? 'main' : s.chat ? 'chat' : 'settings'}.html`);
    await page.waitForTimeout(300);
    if (s.section) await page.evaluate((x) => hvOpened(x), s.section);
    if (s.click) await page.click(s.click);
    if (s.run) await page.evaluate(s.run);
    await page.waitForTimeout(s.wait || 500);
    await page.screenshot({ path: path.join(out, s.name + '.png') });
    await ctx.close();
  }
  await browser.close();
  console.log('saved to', out);
})();
