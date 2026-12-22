// «Блокировка» на iPhone, на макете (tools/serve.cjs): пароль, экран блокировки, ожидание после ошибок, автоблокировка.
// Запуск: NODE_PATH=$(npm root -g) node tools/lock-test.cjs  (SHOT_DIR=… для снимков)
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");
const PORT = 8795;
let failed = 0;
const check = (n, ok, got) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : " — " + JSON.stringify(got))); if (!ok) failed++; };

function seed() {
  if (location.pathname !== "/" || window.top !== window || localStorage.getItem("hv.shell")) return;
  localStorage.setItem("hv.shell", JSON.stringify({ accounts: [{ id: "a1", name: "Работа", color: "#e0533d" }], active: "a1", maxAwake: 3 }));
}
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, "serve.cjs"), String(PORT)], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 700));
  const b = await chromium.launch();
  try {
    const dark = process.env.SHOT_DARK ? "dark" : "light";
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOT_DIR ? 2 : 1, locale: "ru-RU", colorScheme: dark });
    const p = await ctx.newPage();
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    const shot = async (n) => { if (process.env.SHOT_DIR) { await p.waitForTimeout(500); await p.screenshot({ path: path.join(process.env.SHOT_DIR, "lock-" + n + "-" + dark + ".png") }); } };
    const locked = () => p.evaluate(() => !!document.getElementById("lock"));
    const note = (s) => p.textContent(s + " .lk-note");
    // на макете может быть открыт чат, тогда нижняя панель спрятана: нажимаем её из страницы
    const tap = (q) => p.evaluate((x) => document.querySelector(x).click(), q);
    const settings = async () => { await tap('#tabs [data-act="settings"]'); await p.click('#sheet [data-open="lock"]'); };
    await p.clock.install();
    await p.addInitScript(seed);
    await p.goto(`http://localhost:${PORT}/`);
    await p.waitForFunction(() => window.__hvShell && window.__hvShell.ext.lock);
    check("без пароля открыто", !(await locked()));
    await settings();
    await p.click('[data-lk="set"]');
    await p.fill('[data-f="fresh"]', "123"); await p.click('[data-lk="send"]');
    check("короткий пароль не принят", /Не короче/.test(await note("#sheet")), await note("#sheet"));
    await p.fill('[data-f="fresh"]', "верный"); await p.fill('[data-f="again"]', "верный1"); await p.click('[data-lk="send"]');
    check("повтор должен совпасть", /не совпадают/.test(await note("#sheet")), await note("#sheet"));
    await shot("form");
    await p.fill('[data-f="again"]', "верный"); await p.click('[data-lk="send"]');
    await p.waitForSelector('[data-lk="now"]');
    const saved = await p.evaluate(() => localStorage.getItem("hv.lock"));
    check("пароль нигде не лежит", !saved.includes("верный") && JSON.parse(saved).hash.length === 44, saved);
    check("и не попадает в копию", !JSON.stringify(await p.evaluate(() => window.__hvShell.backupData())).includes(JSON.parse(saved).hash));
    await p.selectOption("[data-lkauto]", "5");
    await shot("settings");
    await p.click('#sheet [data-act="close"]'); await p.waitForTimeout(400);
    await tap('#tabs [data-act="features"]');
    await shot("menu");
    await tap('#fmenu [data-k="lock"]');
    check("кнопка в «Функциях» закрывает", await locked());
    check("под замком ничего не видно", await p.evaluate(() => ["strip", "tabs", "pages"].every((i) => getComputedStyle(document.getElementById(i)).visibility === "hidden") && [...document.querySelectorAll("#pages iframe")].every((f) => getComputedStyle(f).visibility === "hidden")));
    await shot("screen");
    await p.reload();
    check("после перезапуска закрыто", await locked());
    const enter = async (t) => { await p.fill("#lock input", t); await p.click("#lock .btn"); await p.waitForFunction(() => !document.getElementById("lock") || document.querySelector("#lock .lk-note.bad") && !document.querySelector("#lock input").value); };
    for (let i = 0; i < 4; i++) await enter("неверный");
    check("неверный пароль не открывает", (await locked()) && /Неверный/.test(await note("#lock")), await note("#lock"));
    await enter("неверный");
    check("после пяти ошибок ждать", /подождите (30|29) с/.test(await note("#lock")) && (await p.isDisabled("#lock .btn")), await note("#lock"));
    await shot("wait");
    await p.clock.runFor(31000);
    check("через 30 с можно снова", !(await p.isDisabled("#lock .btn")), await note("#lock"));
    await enter("верный");
    check("верный открывает", !(await locked()) && (await p.evaluate(() => getComputedStyle(document.getElementById("strip")).visibility === "visible")));
    const hide = (h) => p.evaluate((x) => { Object.defineProperty(document, "hidden", { value: x, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, h);
    await hide(true); await p.clock.runFor(4 * 60000); await hide(false);
    check("4 минуты в фоне — открыто", !(await locked()));
    await hide(true); await p.clock.runFor(5 * 60000); await hide(false);
    check("5 минут в фоне — закрыто", await locked());
    await enter("верный");
    await settings();
    await p.click('[data-lk="off"]'); await p.fill('[data-f="current"]', "нет"); await p.click('[data-lk="send"]');
    await p.waitForSelector("#sheet .lk-note.bad");
    check("выключить можно только с паролем", /Неверный/.test(await note("#sheet")), await note("#sheet"));
    await p.fill('[data-f="current"]', "верный"); await p.click('[data-lk="send"]');
    await p.waitForSelector('[data-lk="set"]');
    await p.reload(); await p.waitForTimeout(300);
    check("выключено", !(await locked()));
    check("ошибок на странице нет", !errs.length, errs);
  } finally { await b.close(); srv.kill(); }
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
