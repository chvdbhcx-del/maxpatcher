// Проверка app.js (окна __hvBot и __hvRepeat для оболочки) на демо-странице Max из Windows-версии
// (hivomax/ui/demo.html: те же классы сообщений и поле ввода, что у web.max.ru).
// Страница стоит во фрейме «hv:t1», как у оболочки; оболочка заменена поддельным __hvHost.
// Запуск: node hivomax-ios/tools/page-test.cjs
const http = require("http");
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "../..");
const UI = path.join(ROOT, "hivomax/ui");
const SRC = path.join(ROOT, "hivomax/src");
const A = path.join(ROOT, "hivomax-ios/public/_hv/a");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml" };

const TOP = `<!doctype html><meta charset="utf-8"><body style="margin:0">
<script>
  window.__logs = []; window.__reports = []; window.__layout = [];
  window.__onAt = Date.now() - 1000;
  window.__hvHost = {
    settings: () => ({ enabled: true, enabledAt: window.__onAt, delayHours: 24, mode: "same", customText: "", nightHold: false, nightFrom: 21, nightTo: 9, dailyLimit: 30 }),
    onAt: () => window.__onAt,
    log: (acc, e) => window.__logs.push(e),
    report: (acc, r) => window.__reports.push(r),
    layout: (acc, l) => window.__layout.push(l),
    templates: () => [], personal: () => false,
  };
</script>
<iframe name="hv:t1" src="/ui/demo.html#b" style="width:1100px;height:760px;border:0"></iframe>`;

function serve() {
  return new Promise((res) => {
    const srv = http.createServer((q, r) => {
      const p = decodeURIComponent(new URL(q.url, "http://x").pathname);
      if (p === "/") return r.writeHead(200, { "content-type": TYPES[".html"] }).end(TOP);
      const f = p.startsWith("/ui/") ? path.join(UI, p.slice(4)) : p.startsWith("/src/") ? path.join(SRC, p.slice(5)) : p.startsWith("/a/") ? path.join(A, p.slice(3)) : "";
      if (!f || ![UI, SRC, A].some((d) => f.startsWith(d + path.sep))) return r.writeHead(404).end();
      fs.readFile(f, (e, d) => {
        if (e) return r.writeHead(404).end();
        if (f.startsWith(SRC)) d = Buffer.from(String(d).replace("__TPL__", "[]").replace("__META__", "null").replace("__PERSONAL__", "false").replace("window.top !== window || ", ""));
        r.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }).end(d);
      });
    }).listen(0, "127.0.0.1", () => res(srv));
  });
}

(async () => {
  const srv = await serve();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, locale: "ru-RU", reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const ok = (name) => console.log("ok  " + name);
  try {
    await page.goto(`http://127.0.0.1:${srv.address().port}/`);
    await page.waitForFunction(() => window.frames[0] && window.frames[0].__hvDom && window.frames[0].document.querySelectorAll(".chat").length > 3);
    const frame = page.frames().find((f) => f.name() === "hv:t1");
    await frame.addScriptTag({ url: "/a/shared/steps.js" });
    await frame.addScriptTag({ url: "/a/app.js" });
    await frame.waitForFunction(() => window.__hvBot && window.__hvBot.ready());
    ok("ready: Max показал чаты");

    const m = await frame.evaluate(() => window.__hvBot.marks("**Привет**, __Ирина__! ~~скидка~~ 10%"));
    assert.deepStrictEqual(m, { text: "Привет, Ирина! скидка 10%", marks: [{ kind: "b", offset: 0, length: 6 }, { kind: "i", offset: 8, length: 5 }, { kind: "s", offset: 15, length: 6 }] });
    ok("форматы рассылки: **…** __…__ ~~…~~ → текст и отметки, как в broadcast.rs");

    const ids = await frame.evaluate(() => {
      const a = window.__hvBot.convert([{ out: false, text: "Да", t: "10:00" }, { out: false, text: "Да", t: "10:00" }]);
      return a.map((x) => x.id);
    });
    assert.notStrictEqual(ids[0], ids[1]);
    ok("одинаковые сообщения получают разные номера");

    const scan = await frame.evaluate(() => window.__hvBot.scan());
    const names = scan.chats.map((c) => c.name);
    assert.ok(names.includes("Ирина Соколова"), "Ирина в списке: " + names.join(", "));
    assert.ok(!names.includes("Клиенты VIP"), "группа не попадает к автоответам");
    const irina = scan.chats.find((c) => c.name === "Ирина Соколова");
    assert.strictEqual(irina.msgs.length, 3);
    assert.ok(!irina.msgs[2].out && irina.msgs[1].out, "направления сообщений");
    assert.strictEqual(irina.msgs[2].text, "Здравствуйте! Сколько стоит доставка по городу?");
    assert.ok(Math.abs(new Date(irina.msgs[2].t).getHours() * 60 + new Date(irina.msgs[2].t).getMinutes() - (14 * 60 + 31)) === 0, "время 14:31");
    ok("scan: непрочитанные личные чаты открыты и прочитаны (" + names.join(", ") + ")");

    const mid = await frame.evaluate((id) => window.__hvBot.send(id, "Доставка по городу — 300 ₽."), irina.id);
    assert.ok(typeof mid === "string" && mid.length > 3, "номер отправленного: " + mid);
    const last = await frame.evaluate(() => { const ms = [...document.querySelectorAll(".messageWrapper")]; const l = ms[ms.length - 1]; return { out: l.classList.contains("messageWrapper--out"), text: l.innerText }; });
    assert.ok(last.out && last.text.includes("Доставка по городу — 300 ₽."), "ответ в чате: " + JSON.stringify(last));
    ok("send: ответ ушёл в чат Ирины и вернул номер сообщения");

    const fresh = await frame.evaluate((id) => window.__hvBot.scan({ fresh: id }), irina.id);
    const again = fresh.chats.find((c) => c.id === irina.id);
    assert.ok(again && again.msgs[again.msgs.length - 1].out && again.msgs[again.msgs.length - 1].id === mid, "свежий взгляд видит ответ");
    ok("scan({fresh}): чат перечитан перед отправкой, последнее — наш ответ");

    // занятый аккаунт: на экране и человек только что трогал страницу — чаты не открываются
    await page.evaluate(() => document.querySelector("iframe").classList.add("on"));
    await frame.click("#msgs", { force: true }).catch(() => {});
    const busy = await frame.evaluate(() => window.__hvBot.sendTo("+7 900 000-00-00", "Привет"));
    assert.strictEqual(busy.r, "busy");
    await page.evaluate(() => document.querySelector("iframe").classList.remove("on"));
    ok("человек работает в аккаунте: рассылка ждёт");

    // фото и файлы рассылки: шаг из Windows-версии получает их по частям в __hvbParts (сам шаг — photos-test.mjs)
    const files = await frame.evaluate(async () => {
      const real = window.__hvSteps.broadcast;
      let got = null;
      window.__hvSteps.broadcast = (job) => {
        window.__hvb = window.__hvb || { oldTitle: document.title };
        got = { text: job.text, files: job.files, parts: window.__hvbParts[job.nonce] };
        document.title = "\u2063HVB:" + job.nonce + ":" + JSON.stringify({ r: "ok" });
      };
      try {
        const r = await window.__hvBot.sendTo("+7 900 000-00-00", "Привет", [{ name: "фото.png", mime: "image/png", media: true, data: new Uint8Array([1, 2, 3]).buffer }]);
        return { r, got, left: window.__hvbParts === undefined };
      } finally { window.__hvSteps.broadcast = real; delete window.__hvb; }
    });
    assert.deepStrictEqual(files, { r: { r: "sent" }, got: { text: "Привет", files: [{ name: "фото.png", type: "image/png", parts: 1 }], parts: { "0:0": "AQID" } }, left: true });
    ok("рассылка с файлами: шаг получает их содержимое, после отправки оно убрано");

    const rep = await frame.evaluate(() => window.__hvRepeat.scan({ dry: true }));
    assert.strictEqual(rep, true);
    const reports = await page.evaluate(() => window.__reports.length);
    assert.ok(reports > 0, "оболочка получила список «Ждут»");
    assert.ok(Array.isArray(await frame.evaluate(() => window.__hvRepeat.waiting())));
    ok("автоповтор: проверка прошла, список отдан оболочке");

    const title = await frame.evaluate(() => document.title);
    assert.ok(!title.startsWith("\u2063"), "заголовок страницы восстановлен: " + JSON.stringify(title));
    ok("заголовок страницы после шагов прежний: " + title);

    assert.deepStrictEqual(errors, []);
    console.log("page-test: passed");
  } catch (e) {
    console.error("FAIL page-test:", e.message, errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.close();
  }
})();
