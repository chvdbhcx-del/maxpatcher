// «Группы аккаунтов» на iPhone, на макете (tools/serve.cjs): создание, состав, выбор группы, «Входящие», уведомления, копия.
// Запуск: NODE_PATH=$(npm root -g) node tools/groups-test.cjs  (SHOT_DIR=… для снимков, SHOT_DARK=1 — тёмные)
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");
const PORT = 8797;
let failed = 0;
const check = (n, ok, got) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : " — " + JSON.stringify(got))); if (!ok) failed++; };

function seed() {
  if (location.pathname !== "/" || window.top !== window || localStorage.getItem("hv.shell")) return;
  localStorage.setItem("hv.shell", JSON.stringify({ accounts: [{ id: "a1", name: "Работа", color: "#e0533d" }, { id: "a2", name: "Личный", color: "#2a9df4" }, { id: "a3", name: "Магазин «Ромашка»", color: "#22b07d" }], active: "a1", maxAwake: 3, unread: { a2: 4 } }));
}
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, "serve.cjs"), String(PORT)], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 700));
  const b = await chromium.launch();
  try {
    const dark = process.env.SHOT_DARK ? "dark" : "light";
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOT_DIR ? 2 : 1, locale: "ru-RU", colorScheme: dark, hasTouch: true });
    const p = await ctx.newPage();
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    const shot = async (n) => { if (process.env.SHOT_DIR) { await p.waitForTimeout(600); await p.screenshot({ path: path.join(process.env.SHOT_DIR, "groups-" + n + "-" + dark + ".png") }); } };
    const tap = (q) => p.evaluate((x) => document.querySelector(x).click(), q);
    const strip = () => p.evaluate(() => [...document.querySelectorAll("#strip .tile[data-id]")].map((t) => t.dataset.id).join());
    const G = (f, ...a) => p.evaluate(([x, y]) => window.__hvShell.ext.groups[x](...y), [f, a]);
    await p.addInitScript(seed);
    await p.goto(`http://localhost:${PORT}/`);
    await p.waitForFunction(() => window.__hvShell && window.__hvShell.ext.groups);
    check("без групп кнопки нет", (await strip()) === "a1,a2,a3" && !(await p.$("#strip .grp")));
    await tap('#tabs [data-act="settings"]');
    await p.click('#sheet [data-open="groups"]');
    await shot("empty");
    await p.click("[data-gadd]");
    await p.keyboard.type("Продажи"); await p.keyboard.press("Tab");
    await p.click('.gr [data-ga="a1"]'); await p.click('.gr [data-ga="a3"]');
    await p.click("[data-gadd]");
    await p.keyboard.type("Личное"); await p.keyboard.press("Tab");
    await p.click('.gr:nth-of-type(2) [data-ga="a2"]');
    const saved = () => p.evaluate(() => window.__hvShell.S.groups);
    let g = await saved();
    check("две группы со своими аккаунтами", g.list.map((x) => x.name + ":" + x.accounts).join("|") === "Продажи:a1,a3|Личное:a2", g);
    await p.click('.gr:nth-of-type(2) [data-ga="a3"]');
    g = await saved();
    check("аккаунт только в одной группе", g.list.map((x) => x.accounts.join()).join("|") === "a1|a2,a3", g);
    await p.click('.gr:nth-of-type(1) [data-ga="a3"]');
    await p.click('.gr:nth-of-type(1) [data-gk="quiet"]');
    await shot("settings");
    await p.click('#sheet [data-act="close"]'); await p.waitForTimeout(400);
    await tap("#strip .grp");
    await shot("menu");
    await p.click('#menu [data-m^="group:"]:nth-of-type(2)');
    check("в полосе только аккаунты группы", (await strip()) === "a1,a3", await strip());
    check("точка: в остальных есть непрочитанные", !!(await p.$("#strip .grp .dot")));
    await p.waitForTimeout(400);
    await shot("strip");
    await p.evaluate(() => window.__hvShell.openSheet("inbox"));
    const n = await p.evaluate(() => { const H = window.__hvShell, u = H.S.unread; return { badge: Number(H.ext.inbox.tile().badge) || 0, group: (u.a1 || 0) + (u.a3 || 0), rest: u.a2 || 0 }; });
    check("«Входящие» считают только группу", n.badge === n.group && n.rest > 0, n);
    await p.evaluate(() => { window.__hvShell.closeSheet(); window.__hvShell.show("a2"); });
    check("открытый вне группы аккаунт возвращает «Все»", (await strip()) === "a1,a2,a3", await strip());
    // уведомления
    g = await saved();
    const silent = async (patch) => p.evaluate((x) => { Object.assign(window.__hvShell.S.groups.list[0], x); return window.__hvShell.ext.groups.silent("a1"); }, patch);
    check("уведомления группы выключены", (await silent({ notify: false })) === true);
    check("круглые сутки тихо", (await silent({ notify: true, quiet: true, quiet_from: "10:00", quiet_to: "10:00" })) === true);
    check("без тихих часов уведомления есть", (await silent({ quiet: false })) === false);
    check("аккаунт без группы не молчит", (await G("silent", "нет")) === false);
    // удалённый аккаунт уходит из группы, копия возвращает группы
    const back = await p.evaluate(() => window.__hvShell.backupData());
    check("группы есть в копии", back.groups.list.length === 2, back.groups);
    const again = await p.evaluate((x) => { const H = window.__hvShell; H.S.groups = { list: [], current: "" }; H.restore(x); return H.S.groups.list.map((y) => y.name + ":" + y.accounts).join("|"); }, back);
    check("и возвращаются из неё", again === "Продажи:a1,a3|Личное:a2", again);
    const bad = await G("clean", { list: [{ id: "<b>", name: "x" }, { id: "g1", name: "", color: "red", accounts: ["a1", "нет"], quiet_from: "7:5" }, { id: "g2", accounts: ["a1"] }], current: "нет" });
    check("чужие данные чистятся", bad.list.length === 2 && bad.list[0].name === "Группа 1" && /^#/.test(bad.list[0].color) && bad.list[0].accounts.join() === "a1" && bad.list[0].quiet_from === "07:05" && !bad.list[1].accounts.length && bad.current === "", bad);
    await p.reload();
    await p.waitForFunction(() => window.__hvShell && window.__hvShell.ext.groups);
    check("после перезапуска кнопка на месте", !!(await p.$("#strip .grp")));
    check("ошибок на странице нет", !errs.length, errs);
  } finally { await b.close(); srv.kill(); }
  process.exit(failed ? 1 : 0);
})();
