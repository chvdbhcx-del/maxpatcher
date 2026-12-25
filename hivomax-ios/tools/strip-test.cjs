// Открытый чат на iPhone: полоса аккаунтов сворачивается, страница занимает её место, капсула уезжает; список возвращает всё.
// Запуск: node hivomax-ios/tools/strip-test.cjs  (SHOT_DIR=… — снимки)
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");
const PORT = 8797;

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, "serve.cjs"), String(PORT)], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 700));
  const b = await chromium.launch();
  let failed = 0;
  const check = (n, v, got) => { console.log((v ? "ok   " : "FAIL ") + n + (v ? "" : " " + JSON.stringify(got))); if (!v) failed++; };
  try {
    const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOT_DIR ? 2 : 1, locale: "ru-RU" })).newPage();
    await p.addInitScript(() => {
      if (window.top !== window) return;
      localStorage.setItem("hv.shell", JSON.stringify({
        accounts: [{ id: "a1", name: "Работа", color: "#e0533d" }, { id: "a2", name: "Магазин", color: "#2f9e6e" }], active: "a1",
        repeat: { enabled: false }, waiting: {}, unread: {}, journal: [],
      }));
    });
    await p.goto(`http://localhost:${PORT}/`);
    await p.waitForSelector('#strip .tile');
    await p.waitForFunction(() => window.__hvHost && window.__hvHost.layout);
    await p.waitForTimeout(2500);
    const shot = (n) => process.env.SHOT_DIR && p.screenshot({ path: path.join(process.env.SHOT_DIR, n + ".png") });
    const state = () => p.evaluate(() => {
      const r = (q) => { const x = document.querySelector(q).getBoundingClientRect(); return [Math.round(x.top), Math.round(x.bottom)]; };
      return { strip: r("#strip"), pages: r("#pages"), tabs: r("#tabs") };
    });
    const put = (open) => p.evaluate((o) => window.__hvHost.layout("a1", { chat: o }), open);
    // каждый кадр: высота фрейма меняется не больше одного раза, полоса идёт в одну сторону
    const film = (open) => p.evaluate((o) => new Promise((done) => {
      const f = []; const t0 = performance.now();
      window.__hvHost.layout("a1", { chat: o });
      const step = () => {
        const s = document.querySelector("#strip").getBoundingClientRect(), g = document.querySelector("#pages");
        f.push({ y: s.top, h: g.offsetHeight, top: g.getBoundingClientRect().top });
        if (performance.now() - t0 < 600) requestAnimationFrame(step); else done(f);
      };
      requestAnimationFrame(step);
    }), open);
    await put(false); await p.waitForTimeout(500);
    let s = await state(); check("список: полоса и капсула на месте", s.strip[0] === 0 && s.pages[0] === 76 && s.tabs[1] <= 844, s); await shot("list");
    for (const open of [true, false]) {
      const f = await film(open); const ys = f.map((x) => x.y), n = open ? "чат" : "список";
      check(`${n}: полоса едет плавно и в одну сторону`, new Set(ys).size > 4 && ys.every((y, i) => !i || (open ? y <= ys[i - 1] + 0.01 : y >= ys[i - 1] - 0.01)), ys);
      check(`${n}: страница едет вместе с ней`, new Set(f.map((x) => Math.round(x.top))).size > 4, f.map((x) => x.top));
      check(`${n}: высота страницы меняется не больше раза`, f.filter((x, i) => i && x.h !== f[i - 1].h).length <= 1, f.map((x) => x.h));
      s = await state();
      if (open) check("чат: ни полосы, ни капсулы, страница во весь экран", s.strip[1] <= 0 && s.pages[0] === 0 && s.pages[1] === 844 && s.tabs[0] >= 844, s);
      else check("список: всё вернулось", s.strip[0] === 0 && s.pages[0] === 76 && s.pages[1] === 844 && s.tabs[1] <= 844, s);
      await shot(open ? "chat" : "back");
    }
  } finally { await b.close(); srv.kill(); }
  process.exit(failed ? 1 : 0);
})();
