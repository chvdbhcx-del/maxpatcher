// «ИИ» в чате на iPhone, на макете (tools/serve.cjs): страница спрашивает оболочку, та идёт в /_hv/ai.
// Запуск: NODE_PATH=$(npm root -g) node tools/ai-help-test.cjs  (SHOT_DIR=… для снимков)
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");
const PORT = 8796;
let failed = 0;
const check = (n, ok, got) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : " — " + JSON.stringify(got))); if (!ok) failed++; };
function seed() {
  if (location.pathname !== "/" || window.top !== window || localStorage.getItem("hv.shell")) return;
  localStorage.setItem("hv.shell", JSON.stringify({
    accounts: [{ id: "a1", name: "Работа", color: "#e0533d" }], active: "a1", maxAwake: 3,
    repeat: { enabled: false, enabledAt: 1, delayHours: 24, mode: "same", customText: "", nightHold: false, nightFrom: 21, nightTo: 9, dailyLimit: 30 }, waiting: {}, unread: {}, journal: [],
  }));
  localStorage.setItem("hv.ai", JSON.stringify({ key: "AIza-test", cfg: { persona: "Мастер" } }));
}
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, "serve.cjs"), String(PORT)], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 700));
  const b = await chromium.launch();
  try {
    const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOT_DIR ? 2 : 1, locale: "ru-RU" })).newPage();
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    let sent = null; let reply = { choices: [{ message: { content: "Да, завтра привезём." } }] };
    await p.route("**/_hv/ai", (r) => { sent = r.request().postDataJSON(); r.fulfill({ json: { status: 200, body: JSON.stringify(reply) } }); });
    await p.addInitScript(seed);
    await p.goto(`http://localhost:${PORT}/`);
    let f = null;
    for (let i = 0; i < 40 && !f; i++) { for (const x of p.frames()) if (await x.evaluate(() => window.__hvAccount === "a1" && !!window.__hvMeta).catch(() => false)) f = x; await p.waitForTimeout(200); }
    check("страница аккаунта загружена", !!f);
    const ask = (job) => p.evaluate((j) => window.__hvHost.ai("a1", j).then((t) => ["ok", t], (e) => ["no", e.message]), job);
    let r = await ask({ kind: "draft", messages: [{ out: false, who: "Ирина", text: "Когда привезёте?" }] });
    check("черновик приходит текстом", r[0] === "ok" && r[1] === "Да, завтра привезём.", r);
    check("запрос: простой текст, роль и переписка", !sent.body.response_format && sent.body.messages[1].content === "Ирина: Когда привезёте?" && /<persona>\nМастер/.test(sent.body.messages[0].content), sent);
    reply = { candidates: [{ content: { parts: [{ text: "Буду в пять. " }] } }] };
    r = await ask({ kind: "voice", mime: "audio/ogg", audio: "T2dn" });
    check("голосовое идёт в Gemini", r[1] === "Буду в пять." && /:generateContent$/.test(sent.url) && sent.headers["x-goog-api-key"] === "AIza-test", [r, sent.url]);
    r = await ask({ kind: "summary", messages: [] });
    check("пустой чат: понятная ошибка", r[0] === "no" && /не нашлось/.test(r[1]), r);
    check("без ошибок на странице", !errs.length, errs);
  } finally { await b.close(); srv.kill(); }
  if (failed) process.exit(1);
  console.log("все проверки прошли");
})();
