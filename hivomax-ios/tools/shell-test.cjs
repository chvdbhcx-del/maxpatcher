// Оболочка Hivo Max для iPhone на макете (tools/serve.cjs: во фреймах демо-страница Max):
// приветствие без аккаунтов, два аккаунта, счётчик из заголовка Max, разделы нижней панели.
// Запуск: node hivomax-ios/tools/shell-test.cjs  (SHOT_DIR=… — снимки)
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");
const assert = require("assert");
const PORT = 8792;

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, "serve.cjs"), String(PORT)], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 700));
  const b = await chromium.launch();
  const errors = [];
  const ok = (n) => console.log("ok  " + n);
  try {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOT_DIR ? 2 : 1, locale: "ru-RU" });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(e.message));

    await p.goto(`http://localhost:${PORT}/`);
    await p.waitForSelector("#home h1");
    assert.strictEqual(await p.textContent("#home h1"), "Hivo Max");
    assert.match(await p.textContent("#home"), /Добавить первый аккаунт/);
    if (process.env.SHOT_DIR) await p.screenshot({ path: path.join(process.env.SHOT_DIR, "welcome.png") });
    ok("без аккаунтов — приветствие Hivo Max");

    // оболочка сохраняет себя при уходе со страницы: два аккаунта кладём до её запуска
    await p.addInitScript(() => {
      if (window.top !== window) return;
      localStorage.setItem("hv.shell", JSON.stringify({
        accounts: [{ id: "a1", name: "Работа", color: "#e0533d", repeatOn: true, repeatOnAt: 1 }, { id: "a2", name: "Магазин", color: "#2f9e6e", repeatOn: false, repeatOnAt: 0 }],
        active: "a1",
        repeat: { enabled: true, enabledAt: 1, delayHours: 24, mode: "same", customText: "", nightHold: false, nightFrom: 21, nightTo: 9, dailyLimit: 30 },
        waiting: {}, unread: {}, journal: [],
      }));
    });
    await p.goto(`http://localhost:${PORT}/?two`);
    await p.waitForFunction(() => { const f = document.querySelector('iframe[name="hv:a1"]'); return f && f.contentWindow.__hvBot && f.contentWindow.__hvBot.ready(); }, null, { timeout: 20000 });
    ok("аккаунт загружен во фрейме, модули Max готовы");

    await p.waitForFunction(() => { try { const t = document.querySelector('iframe[name="hv:a1"]').contentWindow.document.title; const n = Number((/\((\d+)\)/.exec(t) || [])[1]); return n > 0 && JSON.parse(localStorage.getItem("hv.shell")).unread.a1 === n; } catch (e) { return false; } }, null, { timeout: 15000 });
    ok("счётчик непрочитанных взят из заголовка Max «(N) …»");

    for (const k of ["chats", "settings"]) {
      const has = await p.evaluate((k) => !!document.querySelector('#tabs [data-act="' + k + '"]'), k);
      if (!has) continue;
      await p.evaluate((k) => document.querySelector('#tabs [data-act="' + k + '"]').click(), k);
      await p.waitForFunction(() => !document.getElementById("sheet").hidden);
      const text = await p.textContent("#sheet");
      assert.ok(text.length > 20, k + ": раздел пустой");
      if (process.env.SHOT_DIR) await p.screenshot({ path: path.join(process.env.SHOT_DIR, k + ".png") });
      await p.evaluate(() => { const x = document.querySelector('#sheet [data-act="close"]'); if (x) x.click(); });
      ok("раздел «" + k + "» открывается");
    }
    // нижнюю панель самого Max закрывает капсула: «Профиль в Max» в настройках нажимает в ней «Настройки», «Чаты» возвращают назад
    await p.evaluate(() => {
      const d = document.querySelector('iframe[name="hv:a1"]').contentWindow.document;
      const nav = d.createElement("nav"); nav.className = "tabbar svelte-x";
      nav.innerHTML = ["Контакты", "Звонки", "Чаты", "Настройки"].map((t) => `<div class="item"><button class="button">${t}</button></div>`).join("");
      nav.onclick = (e) => { nav.dataset.on = e.target.textContent; nav.querySelectorAll("button").forEach((x) => x.classList.toggle("button--active", x === e.target)); };
      d.body.append(nav);
      document.querySelector('iframe[name="hv:a1"]').contentWindow.__hvOwnNumber = "79990001001";
      document.querySelector('iframe[name="hv:a1"]').contentWindow.__hvOwnName = "Нина <b>";
      document.querySelector('#tabs [data-act="settings"]').click();
    });
    assert.ok((await p.textContent("#sheet")).includes("+7 999 000-10-01"), "свой номер под именем аккаунта");
    assert.ok((await p.textContent("#sheet")).includes("В Max: Нина <b>"), "имя из профиля Max под подписью");
    if (process.env.SHOT_DIR) await p.waitForTimeout(600), await p.screenshot({ path: path.join(process.env.SHOT_DIR, "number.png") });
    await p.evaluate(() => document.querySelector('#sheet [data-act="maxprofile"]').click());
    const rows = await p.$$eval("#menu button.acc", (l) => l.map((x) => x.innerText.replace(/\s+/g, " ").trim() + (x.querySelector(".who + svg") ? " ✓" : "")));
    assert.strictEqual(rows.length, 2);
    assert.ok(/Работа В Max: Нина <b> ✓$/.test(rows[0]), rows[0]);
    if (process.env.SHOT_DIR) await p.waitForTimeout(700), await p.screenshot({ path: path.join(process.env.SHOT_DIR, "profiles.png") });
    await p.evaluate(() => document.querySelector('#menu [data-m="profile:a1"]').click());
    const on = () => p.evaluate(() => document.querySelector('iframe[name="hv:a1"]').contentWindow.document.querySelector("nav.tabbar").dataset.on);
    assert.strictEqual(await on(), "Настройки");
    await p.waitForFunction(() => document.getElementById("sheet").hidden, null, { timeout: 3000 });
    await p.evaluate(() => document.querySelector('#tabs [data-act="chats"]').click());
    assert.strictEqual(await on(), "Чаты");
    await p.evaluate(() => { document.querySelector('iframe[name="hv:a1"]').contentWindow.document.querySelector("nav.tabbar").remove(); document.querySelector('#sheet [data-act="close"]').click(); });
    ok("свой номер виден в настройках, «Профиль в Max» открывает настройки самого Max, «Чаты» возвращают к чатам");
    // чужой профиль: аккаунт спит, страница загружается, потом в ней открываются «Настройки»
    await p.evaluate(() => { document.querySelector('#tabs [data-act="settings"]').click(); document.querySelector('#sheet [data-act="maxprofile"]').click(); document.querySelector('#menu [data-m="profile:a2"]').click(); });
    await p.waitForFunction(() => { const f = document.querySelector('iframe[name="hv:a2"]'); return f && f.contentWindow.__hvDom && f.contentWindow.document.body; }, null, { timeout: 15000 });
    await p.evaluate(() => {
      const d = document.querySelector('iframe[name="hv:a2"]').contentWindow.document;
      const nav = d.createElement("nav"); nav.className = "tabbar";
      nav.innerHTML = "<div><button></button></div>".repeat(3) + '<div><button class="set"></button></div>';
      nav.querySelector(".set").onclick = (e) => { nav.dataset.on = "Настройки"; e.target.className += " button--active"; };
      d.body.append(nav);
    });
    await p.waitForFunction(() => document.querySelector('iframe[name="hv:a2"]').contentWindow.document.querySelector("nav.tabbar").dataset.on === "Настройки", null, { timeout: 5000 });
    assert.strictEqual(await p.evaluate(() => JSON.parse(localStorage.getItem("hv.shell")).active), "a2");
    await p.evaluate(() => document.querySelector('iframe[name="hv:a2"]').contentWindow.document.querySelector("nav.tabbar").remove());
    ok("«Профиль в Max» спрашивает, чей: спящий аккаунт загружается, и в нём открываются настройки");
    const settings = await p.evaluate(() => { document.querySelector('#tabs [data-act="settings"]').click(); return document.getElementById("sheet").innerText; });
    assert.ok(!/Сортировка чатов/.test(settings), "в Max нет сортировки чатов");
    assert.ok(/Шаблоны/.test(settings));
    ok("настройки: шаблоны есть, сортировки нет (как в Windows-версии Max)");
    assert.ok(await p.evaluate(() => document.querySelectorAll("#tabs [data-act]").length) <= 3, "внизу больше 3 вкладок");
    for (const k of ["inbox", "bcast", "ai", "repeat"]) {
      await p.evaluate(() => document.querySelector('#tabs [data-act="features"]').click());
      if (process.env.SHOT_DIR && k === "inbox") await p.waitForTimeout(500), await p.screenshot({ path: path.join(process.env.SHOT_DIR, "fmenu.png") });
      await p.evaluate((k) => document.querySelector('#fmenu [data-k="' + k + '"]').click(), k);
      await p.waitForFunction(() => !document.getElementById("sheet").hidden);
      const text = await p.textContent("#sheet");
      assert.ok(text.length > 20, k + ": раздел пустой");
      if (process.env.SHOT_DIR) await p.screenshot({ path: path.join(process.env.SHOT_DIR, k + ".png") });
      await p.evaluate(() => { const x = document.querySelector('#sheet [data-act="close"]'); if (x) x.click(); });
      ok("«Функции» → «" + k + "» открывается");
    }

    assert.deepStrictEqual(errors, []);
    console.log("shell-test: passed");
  } catch (e) {
    console.error("FAIL shell-test:", e.message, errors);
    process.exitCode = 1;
  } finally {
    await b.close();
    srv.kill();
  }
})();
