// README grids in the Hivogram README style: 2×2 desktop windows or 4 phones in a row, a caption pill
// under each, transparent background.
// Usage: node tools/preview/grid.mjs <out.png> <desktop|phone> <file.png>=<caption> ...
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright'); import fs from 'node:fs'; import path from 'node:path';
const [out, kind, ...items] = process.argv.slice(2);
if (!out || !['desktop', 'phone'].includes(kind) || !items.length) { console.error('usage: grid.mjs <out.png> <desktop|phone> <file.png>=<caption> ...'); process.exit(1); }
// desktop: 1440×900 tiles, 2 per row, pill 99 px; phone: 540×1169 tiles, 4 per row, pill 83 px
const K = kind === 'desktop'
  ? { w: 1440, h: 900, cols: 2, pill: 99, font: 52, pad: 50, row: 39, radius: 20 }
  : { w: 540, h: 1169, cols: 4, pill: 83, font: 44, pad: 40, row: 39, radius: 28 };
const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cells = items.map((it) => {
  const i = it.indexOf('='); const file = path.resolve(it.slice(0, i)); const cap = it.slice(i + 1);
  const src = 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
  return `<figure><img src="${src}"><figcaption>${esc(cap)}</figcaption></figure>`;
}).join('');
const rows = Math.ceil(items.length / K.cols);
const width = K.cols * K.w + (K.cols - 1) * 40;
const height = rows * (K.h + 20 + K.pill) + (rows - 1) * K.row;
const html = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:transparent}
body{width:${width}px;display:grid;grid-template-columns:repeat(${K.cols},${K.w}px);column-gap:40px;row-gap:${K.row}px;font-family:Inter,'Segoe UI',system-ui,sans-serif}
figure{margin:0;display:flex;flex-direction:column;align-items:center}
img{width:${K.w}px;height:${K.h}px;object-fit:cover;object-position:top;border-radius:${K.radius}px;display:block}
figcaption{margin-top:20px;height:${K.pill}px;line-height:${K.pill}px;padding:0 ${K.pad}px;border-radius:${K.pill / 2}px;background:#282a2e;color:#f0f0f2;font-size:${K.font}px;font-weight:500;white-space:nowrap}
</style>${cells}`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
await page.setContent(html); await page.waitForTimeout(300);
await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width, height } });
await browser.close(); console.log('ok', out, width + '×' + height);
