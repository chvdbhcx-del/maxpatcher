// Скопировано из hivomax/src/templates.js (HEAD, d0e93dd) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь.
// Шаблоны in a Max page (web.max.ru, as in Hivo WA; maxdom.js finds the field): «/» at the start of the message field opens the list of the
// user's templates above the field (filtered by what follows the «/»); ↑/↓ choose, Enter or Tab or
// a click puts the template in, Esc closes. {имя} becomes the chat's first name, {дата} and
// {время} today's date and the time now. Injected into every account page at start (main.rs);
// the list comes from Hivo Max (window.__hvTplSet) and changes when the user edits it.
(() => {
  if (window.__hvTplOn) return;
  window.__hvTplOn = true;
  window.__hvTpl = (function () { try { return window.parent.__hvHost.templates(); } catch (e) { return []; } })();
  window.__hvTplSet = (l) => { window.__hvTpl = Array.isArray(l) ? l : []; };
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  let box = null; let items = []; let sel = 0; let field = null;
  const fieldOf = (t) => { const f = t && t.closest && t.closest('[contenteditable], textarea'); return f && window.__hvDom && f === window.__hvDom.composer() ? f : null; };
  const dark = () => (window.__hvDom ? window.__hvDom.dark() : matchMedia('(prefers-color-scheme: dark)').matches);
  const close = () => { if (box) box.remove(); box = null; items = []; };
  const firstName = () => {
    const n = window.__hvDom ? window.__hvDom.header().name : '';
    return /^\+?\d[\d\s()-]+$/.test(n) ? '' : n.split(' ')[0];
  };
  const fill = (t) => {
    const d = new Date();
    const name = firstName();
    return t.replace(/\{имя(?:\|([^}]*))?\}/g, (_, def) => name || def || '').replace(/\{дата\}/g, d.toLocaleDateString('ru-RU'))
      .replace(/\{время\}/g, d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })).replace(/ {2,}/g, ' ');
  };
  const put = (f, t) => window.__hvDom.put(f, t);
  const choose = (i) => { const it = items[i]; const f = field; close(); if (it && f) put(f, fill(it.text)); };
  const paint = () => {
    if (!box) return;
    box.querySelectorAll('[data-i]').forEach((el) => {
      const on = Number(el.dataset.i) === sel;
      el.setAttribute('aria-selected', String(on));
      el.style.background = on ? 'rgba(127,127,127,.14)' : 'transparent';
      if (on) el.scrollIntoView({ block: 'nearest' });
    });
  };
  const open = (f, q) => {
    const list = (window.__hvTpl || []).filter((t) => !q || norm(t.title + ' ' + t.text).toLowerCase().includes(q.toLowerCase()));
    if (!list.length) { close(); return; }
    field = f; items = list.slice(0, 30); sel = Math.min(sel, items.length - 1);
    const footer = f.closest('footer, form') || f.parentElement;
    if (!box) {
      box = document.createElement('div');
      box.id = 'hv-tpl';
      box.setAttribute('role', 'listbox'); box.setAttribute('aria-label', 'Шаблоны');
      box.setAttribute('style', 'position:fixed;box-sizing:border-box;z-index:1000;max-height:300px;overflow-y:auto;padding:6px;border-radius:12px;'
        + (dark() ? 'background:#25262d;color:#fff;' : 'background:#fff;color:#060708;') + 'box-shadow:0 8px 28px rgba(0,0,0,.22);'
        + 'font:14px/1.35 Nunito,system-ui,-apple-system,"Segoe UI",sans-serif;');
      box.addEventListener('mousedown', (e) => { e.preventDefault(); const r = e.target.closest('[data-i]'); if (r) choose(Number(r.dataset.i)); });
      document.body.append(box);
      if (box.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) box.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
    box.innerHTML = '<div style="padding:4px 10px 6px;font-size:12px;color:' + (dark() ? '#aaaaaa' : '#707579') + '">Шаблоны' + (matchMedia('(pointer: coarse)').matches ? '' : ' · ↑↓ выбрать · Enter вставить · Esc закрыть') + '</div>';
    items.forEach((t, i) => {
      const r = document.createElement('div');
      r.dataset.i = i; r.setAttribute('role', 'option');
      r.setAttribute('style', 'padding:7px 10px;border-radius:8px;cursor:pointer');
      const b = document.createElement('div'); b.textContent = t.title || t.text.slice(0, 40); b.style.fontWeight = '500';
      const s = document.createElement('div'); s.textContent = fill(t.text); s.setAttribute('style', 'color:' + (dark() ? '#aaaaaa' : '#707579') + ';font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis');
      r.append(b, s); box.append(r);
    });
    const rc = (footer || f).getBoundingClientRect();
    box.style.left = rc.left + 12 + 'px';
    box.style.width = Math.min(520, rc.width - 24) + 'px';
    box.style.bottom = (window.innerHeight - rc.top + 6) + 'px';
    paint();
  };
  document.addEventListener('input', (e) => {
    const f = fieldOf(e.target); if (!f) return;
    const t = String(f.value != null && f.tagName === 'TEXTAREA' ? f.value : f.innerText || '').replace(/\n$/, '');
    const m = t.match(/^\/([^\n/]{0,40})$/);
    if (m && (window.__hvTpl || []).length) { sel = 0; open(f, m[1].trim()); } else close();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!box || !fieldOf(e.target)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); sel = (sel + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; paint(); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); choose(sel); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  }, true);
  document.addEventListener('focusout', (e) => { if (fieldOf(e.target)) setTimeout(() => { if (!fieldOf(document.activeElement)) close(); }, 150); }, true);
})();
