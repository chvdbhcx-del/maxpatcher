// «Автоответы» → «Обычный» на макете: node tools/night-test.cjs
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");
const PORT = 8794;
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, "serve.cjs"), String(PORT)], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 500));
  const b = await chromium.launch();
  let bad = 0;
  const check = (name, ok, got) => { console.log((ok ? "ok   " : "FAIL ") + name + (ok ? "" : " — " + JSON.stringify(got))); if (!ok) bad++; };
  try {
    const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    p.on("pageerror", (e) => check("no page error", false, e.message));
    await p.addInitScript(() => {
      if (location.pathname !== "/" || window.top !== window || localStorage.getItem("hv.shell")) return;
      localStorage.setItem("hv.shell", JSON.stringify({ accounts: [{ id: "a1", name: "Работа", color: "#e0533d" }, { id: "a2", name: "Магазин", color: "#2f9e6e" }], active: "a1" }));
    });
    await p.goto(`http://localhost:${PORT}/`);
    await p.waitForTimeout(1200);
    const night = () => p.evaluate(() => JSON.parse(JSON.stringify(window.__hvAi.state().night)));
    await p.evaluate(() => document.querySelector("#tabs [data-act=settings]").click()); // на макете открыт чат, капсула спрятана
    await p.waitForTimeout(400);
    await p.click("[data-open=ai]");
    check("opens on «Обычный»", await p.isVisible("[data-n-text=text]"));
    await p.click("[data-n=enabled]");
    let n = await night();
    check("switched on: every account is in", n.enabled && n.accounts.a1 && n.accounts.a2, n);
    await p.click("[data-n-when=always]");
    n = await night();
    check("round the clock", n.from === n.to && !/\{/.test(n.text), n);
    await p.click("[data-n-when=hours]");
    n = await night();
    check("the hours return", n.from === "19:00" && n.to === "09:00" && n.text.includes("{до}"), n);
    await p.click("[data-n=enabled]");
    await p.click('[data-n-acc="a2"]');
    n = await night();
    check("an account switched on starts the reply only there", n.enabled && !n.accounts.a1 && n.accounts.a2, n);
    await p.click("[data-ai-mode=ai]");
    check("«ИИ» shows the key", await p.isVisible("#aiKey") && !(await p.isVisible("[data-n-text=text]")));
  } finally { await b.close(); srv.kill(); }
  process.exit(bad ? 1 : 0);
})();
