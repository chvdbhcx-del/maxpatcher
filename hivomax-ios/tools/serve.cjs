// Макет для проверки без настоящего Max: "/" — оболочка (shell.html), а во фреймах (sec-fetch-dest: iframe)
// — демо-страница Max из Windows-версии (hivomax/ui/demo.html) с нашими скриптами, как их ставит
// Worker (src/rewrite.js). Запуск из корня репозитория: node hivomax-ios/tools/serve.cjs [порт]
const http = require("http"), fs = require("fs"), path = require("path");
const PUB = path.join(__dirname, "..", "public");
const TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html; charset=utf-8", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const port = Number(process.argv[2] || 8790);
http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/_hv/ai") {
    // как Worker /_hv/ai, но вместо сервиса ИИ — готовые ответы
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const job = JSON.parse(raw || "{}");
      res.writeHead(200, { "content-type": "application/json" });
      if (job.method === "GET") return res.end(JSON.stringify({ status: 200, body: JSON.stringify({ data: ["gemini-3.5-flash", "gemini-3.5-pro", "gemini-3-flash", "gemini-flash-latest", "text-embedding-004", "imagen-4"].map((id) => ({ id: "models/" + id })) }) }));
      const user = (job.body.messages || []).filter((m) => m.role === "user").pop();
      const reply = /человек|оператор/i.test(user && user.content) ? { reply: "", handoff: true, handoff_reason: "просит человека" } : { reply: "Здравствуйте! Доставка в Подольск — 500 ₽, при заказе от 5000 ₽ бесплатно. Можем привезти в пятницу с 14 до 18. Оформить?", handoff: false };
      res.end(JSON.stringify({ status: 200, body: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] }) }));
    });
    return;
  }
  let file;
  const UI = path.join(__dirname, "..", "..", "hivomax", "ui");
  if (url.pathname.startsWith("/_hv/a/")) file = path.join(PUB, url.pathname);
  else if (url.pathname === "/" && req.headers["sec-fetch-dest"] === "iframe") {
    // демо Max: свои /src/*.js у него — это наши shared/*.js; скрипты Worker — первыми в <head>
    const { rewriteHtml } = require("../src/rewrite.js");
    const html = fs.readFileSync(path.join(UI, "demo.html"), "utf8").replace(/src="\/src\//g, 'src="/_hv/a/shared/').replace(/src="(motion|demo)\.js"/g, 'src="/ui/$1.js"');
    res.writeHead(200, { "content-type": TYPES[".html"], "cache-control": "no-store" });
    return res.end(rewriteHtml(html, "http://localhost:" + port));
  } else if (url.pathname === "/") file = path.join(PUB, "_hv/a/shell.html");
  else if (url.pathname.startsWith("/ui/")) file = path.join(UI, url.pathname.slice(4));
  if (!file || !file.startsWith(PUB) && !file.startsWith(UI) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log("mock on http://localhost:" + port));
