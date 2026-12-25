// What MainActivity.PAGE_STATE_JS says about a page of Max on a phone: the floating capsule and the strip of accounts
// leave when one screen of Max is open ("inner"), only the capsule when a window lies under it ("busy").
// The shapes are those of web.max.ru, 25.12.2026: `.app--mainActive`, a composer with contenteditable="".
// Run: NODE_PATH=$(npm root -g) node hivomax-android/tools/preview/page-state-test.cjs
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const kt = fs.readFileSync(path.join(__dirname, '../../app/src/main/java/app/hivo/max/MainActivity.kt'), 'utf8');
const code = /const val PAGE_STATE_JS = ((?:\s*"(?:[^"\\]|\\.)*"\s*\+?)+)/.exec(kt)[1];
const js = Array.from(code.matchAll(/"(?:[^"\\]|\\.)*"/g)).map((m) => JSON.parse(m[0])).join('');

const page = (active, main, extra = '') => `<!DOCTYPE html><style>html,body{margin:0;height:100%}.app{height:100%;display:grid;grid-template:"aside" 1fr "tabbar" auto/1fr}
aside{grid-area:aside}main{display:none}.app--mainActive{grid-template-areas:"main" "tabbar"}.app--mainActive main{display:flex;flex-direction:column;grid-area:main;position:relative}
.app--mainActive aside{display:none}@media(min-width:926px){.app.app{grid-template:"aside main" 1fr/320px 1fr}.app.app aside,.app.app main{display:block}}
.scroll{flex:1}[role=textbox]{height:40px}.over{position:absolute;inset:0;background:#eee}dialog{position:fixed;inset:auto 0 0 0;height:300px;margin:0;width:100%;border:0}</style>
<div class="app ${active ? 'app--mainActive' : ''}"><aside>Чаты</aside><main>${main}</main></div>${extra}`;
const box = '<div class="scroll" style="height:calc(100% - 40px)"></div><div role="textbox" contenteditable=""></div>';
const cases = [
  ['the list of chats', 390, page(false, ''), ''],
  ['an open chat', 390, page(true, box), 'inner'],
  ['a channel without a box for the message', 390, page(true, '<div class="scroll"></div>'), 'inner'],
  ['«Новый контакт» over the chat', 390, page(true, box + '<div class="over"><input></div>'), 'inner'],
  ['a section of the settings', 390, page(true, '<div>Приватность</div>'), 'inner'],
  ['a chat, should Max rename its classes', 390, page(true, box).replace(/app--mainActive/g, 'other'), 'inner'],
  ['a window over the list', 390, page(false, '', '<dialog open>Найти по номеру</dialog>'), 'busy'],
  ['a chat beside the list on a tablet', 1100, page(true, box), 'busy'],
  ['the sign-in', 390, '<form class="auth">Войти</form>', 'signin'],
];
(async () => {
  const b = await chromium.launch();
  let failed = 0;
  for (const [name, width, html, want] of cases) {
    const p = await b.newPage({ viewport: { width, height: 800 } });
    await p.setContent(html);
    const got = await p.evaluate(js);
    console.log(`${got === want ? 'ok  ' : 'FAIL'} ${name}${got === want ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
    if (got !== want) failed++;
    await p.close();
  }
  await b.close();
  process.exit(failed ? 1 : 0);
})();
