// Static server for the preview: /ui/* -> hivomax/ui, everything else -> tools/preview. Injects mock.js.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const ui = path.resolve(here, '../../ui');
const src = path.resolve(here, '../../src');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const DEMO_SORT = { enabled: true, rules: [{ id: 'pinned', on: true }, { id: 'unread', on: true }, { id: 'status', on: true }, { id: 'labels', on: false }, { id: 'done', on: true }] };
const DEMO_TPL = [{ title: 'доставка', text: '{имя|Здравствуйте}, доставка по городу — 300 ₽, бесплатно от 5000 ₽. Самовывоз: ул. Садовая, 12.' }, { title: 'реквизиты', text: 'Реквизиты для оплаты: ИП Соколова А. В., ИНН 7700000000.' }, { title: 'часы', text: 'Мы работаем пн–сб с 9:00 до 20:00, в воскресенье выходной.' }];
export function serve(port = 0) {
  return new Promise((res) => {
    const srv = http.createServer((q, r) => {
      const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
      const f = p.startsWith('/ui/') ? path.join(ui, p.slice(4)) : p.startsWith('/src/') ? path.join(src, p.slice(5)) : path.join(here, p === '/' ? 'shell.html' : p.slice(1));
      if (!f.startsWith(ui) && !f.startsWith(here) && !f.startsWith(src)) { r.writeHead(403).end(); return; }
      fs.readFile(f, (e, d) => {
        if (e) { r.writeHead(404).end(); return; }
        const ext = path.extname(f);
        // the page scripts' list of templates: the demo one
        if (f.startsWith(src)) d = Buffer.from(String(d).replace('__TPL__', JSON.stringify(DEMO_TPL)).replace('__SORT__', JSON.stringify(DEMO_SORT)).replace('__META__', 'null').replace('__FONT__', () => fs.readFileSync(path.join(ui, 'fonts/Nunito.woff2')).toString('base64')).replace('__PERSONAL__', 'false').replace('window.top !== window || ', '')); // the demo page sits in an iframe
        if (ext === '.html') d = Buffer.from(String(d).replace('<head>', '<head><script src="/mock.js"></script>'));
        r.writeHead(200, { 'content-type': types[ext] || 'application/octet-stream' }).end(d);
      });
    }).listen(port, '127.0.0.1', () => res(srv));
  });
}
