// Скопировано из hivomax/src/labels.js (HEAD, 1228bfe) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь.
// Метки, статусы и заметки in a Max page (web.max.ru), as in Hivo WA and Hivogram.
// A strip under the open chat's header: the dialog's status (Новый / В работе / Ждёт клиента /
// Готово), its labels and a private note. The chat list shows the status and labels next to each
// chat. Everything stays in this account's own page storage: Max and the client never see it.
// Injected into every account page at start (main.rs), after maxdom.js. Nothing
// here edits Max's nodes: the strip and the chips are our own elements, redrawn when the page changes.
(() => {
  if (window.__hvLbOn) return;
  window.__hvLbOn = true;
  const KEY = 'hv-meta-v1';
  const STATUSES = [
    { id: 'new', name: 'Новый', color: '#1e88e5' },
    { id: 'work', name: 'В работе', color: '#f57c00' },
    { id: 'wait', name: 'Ждёт клиента', color: '#8e24aa' },
    { id: 'done', name: 'Готово', color: '#22b07d' },
  ];
  const COLORS = ['#e53935', '#f57c00', '#fbc02d', '#22b07d', '#1e88e5', '#8e24aa', '#6d4c41', '#546e7a'];
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const load = () => { try { const m = JSON.parse(localStorage.getItem(KEY)); if (m && m.chats) return m; } catch (e) { /* new */ } return { chats: {}, labels: [] }; };
  // Hivo Max keeps a copy (for the backup file and a fresh profile), given here at start
  const kept = null;
  const hadOwn = !!localStorage.getItem(KEY);
  let meta = hadOwn || !kept || !kept.chats ? load() : { chats: kept.chats, labels: kept.labels || [] };
  // after every change the copy goes to Hivo Max through the title (main.rs puts nothing on screen)
  let reportTimer = 0;
  const report = () => {
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => {
      const t = document.title;
      if (t.startsWith('\u2063')) { report(); return; }
      document.title = '\u2063HVM:' + JSON.stringify(meta);
      setTimeout(() => { if (document.title.startsWith('\u2063HVM:')) document.title = t; }, 30);
    }, 1200);
  };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(meta)); } catch (e) { /* full */ } report(); draw(); };
  if (!hadOwn && kept && kept.chats) { try { localStorage.setItem(KEY, JSON.stringify(meta)); } catch (e) { /* full */ } }
  else if (Object.keys(meta.chats).length && JSON.stringify(kept) !== JSON.stringify(meta)) report();
  // «Восстановить из файла»: the file's labels and notes replace these
  window.__hvMetaRestore = (m) => { if (m && m.chats) { meta = { chats: m.chats, labels: m.labels || [] }; save(); } };
  window.__hvMeta = () => meta; // «Входящие» and tests read it
  const dark = () => (window.__hvDom ? window.__hvDom.dark() : matchMedia('(prefers-color-scheme: dark)').matches);
  const pal = () => (dark()
    ? { bg: '#17181c', bar: '#1d1e22', fg: '#ffffff', mut: '#aaaaaa', line: '#303030', pop: '#25262d', hov: 'rgba(255,255,255,.07)', note: '#3b3522', noteFg: '#f1e3b0' }
    : { bg: '#fff', bar: '#f7f8fa', fg: '#060708', mut: '#707579', line: '#dadce0', pop: '#fff', hov: 'rgba(9,9,9,.05)', note: '#fff6d6', noteFg: '#54471a' });

  // ---- which chat is open (maxdom.js reads Max's screen)
  const D = window.__hvDom;
  const current = () => {
    const o = D && D.openKey();
    if (!o) return null;
    let key = o.key;
    // a chat first marked by name keeps its data once its address is known
    if (key.startsWith('u:') && !meta.chats[key] && meta.chats['n:' + o.name]) { meta.chats[key] = meta.chats['n:' + o.name]; delete meta.chats['n:' + o.name]; }
    if (key.startsWith('n:') && !meta.chats[key]) { const byName = Object.keys(meta.chats).find((k) => meta.chats[k].name === o.name); if (byName) key = byName; }
    return { key, name: o.name };
  };
  const rec = (c) => meta.chats[c.key] || { name: c.name, status: '', labels: [], note: '' };
  const put = (c, r) => {
    r.name = c.name; r.at = Date.now();
    if (!r.status && !r.labels.length && !r.note && !r.remind) delete meta.chats[c.key]; else meta.chats[c.key] = r;
    save();
  };
  const labelColor = (n) => (meta.labels.find((l) => l.name === n) || {}).color || '#546e7a';

  // ---- small helpers for our own elements
  const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.setAttribute('style', style); if (text != null) e.textContent = text; return e; };
  const chip = (text, color, solid) => el('span', `display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:11px;font-size:12px;font-weight:500;white-space:nowrap;cursor:pointer;${solid ? `background:${color};color:#fff` : `background:${color}22;color:${color}`}`, text);
  let pop = null;
  const closePop = () => { if (pop) pop.remove(); pop = null; };
  const popup = (anchor, build) => {
    closePop();
    const p = pal();
    pop = el('div', `position:fixed;z-index:2147483000;min-width:220px;max-width:340px;padding:6px;border-radius:12px;background:${p.pop};color:${p.fg};box-shadow:0 8px 28px rgba(11,20,26,.26);font:14px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif`);
    pop.addEventListener('mousedown', (e) => e.stopPropagation());
    build(pop, p);
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.style.top = (r.bottom + 6) + 'px';
  };
  document.addEventListener('mousedown', closePop, true);
  // Ctrl+K: Hivo Max's account finder (main.rs reads the title, then the title is put back)
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== 'KeyK' || !e.isTrusted) return;
    e.preventDefault(); e.stopPropagation();
    const t = document.title;
    if (t.startsWith('\u2063')) return;
    document.title = '\u2063HVK:' + Date.now();
    setTimeout(() => { if (document.title.startsWith('\u2063HVK:')) document.title = t; }, 30);
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePop(); }, true);
  const item = (p, text, dot, on, click) => {
    const r = el('div', 'display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:8px;cursor:pointer');
    if (dot) r.append(el('span', `width:10px;height:10px;border-radius:50%;flex:none;background:${dot}`));
    r.append(el('span', 'flex:1', text));
    if (on) r.append(el('span', `color:#007aff;font-weight:600`, '✓'));
    r.onmouseenter = () => { r.style.background = p.hov; }; r.onmouseleave = () => { r.style.background = ''; };
    r.addEventListener('mousedown', (e) => { e.preventDefault(); click(); });
    return r;
  };

  // ---- the strip under the header
  const statusMenu = (a, c) => popup(a, (box, p) => {
    const r = rec(c);
    STATUSES.forEach((s) => box.append(item(p, s.name, s.color, r.status === s.id, () => { r.status = r.status === s.id ? '' : s.id; put(c, r); closePop(); })));
    if (r.status) box.append(item(p, 'Убрать статус', '', false, () => { r.status = ''; put(c, r); closePop(); }));
  });
  const labelMenu = (a, c) => popup(a, (box, p) => {
    const r = rec(c);
    box.append(el('div', `padding:4px 10px 6px;font-size:12px;color:${p.mut}`, 'Метки этого чата'));
    meta.labels.forEach((l) => box.append(item(p, l.name, l.color, r.labels.includes(l.name), () => {
      r.labels = r.labels.includes(l.name) ? r.labels.filter((x) => x !== l.name) : r.labels.concat(l.name); put(c, r); labelMenu(a, c);
    })));
    const row = el('div', 'display:flex;gap:6px;padding:6px 4px 2px');
    const inp = el('input', `flex:1;min-width:0;height:30px;border:1px solid ${p.line};border-radius:8px;padding:0 9px;background:transparent;color:${p.fg};font:inherit;outline:0`);
    inp.placeholder = 'Новая метка'; inp.maxLength = 24;
    const add = () => {
      const n = norm(inp.value); if (!n) return;
      if (!meta.labels.some((l) => l.name === n)) meta.labels.push({ name: n, color: COLORS[meta.labels.length % COLORS.length] });
      if (!r.labels.includes(n)) r.labels.push(n);
      put(c, r); labelMenu(a, c);
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(); } });
    const b = el('button', 'border:0;border-radius:8px;padding:0 12px;background:#007aff;color:#fff;font:inherit;font-weight:500;cursor:pointer', 'Добавить');
    b.addEventListener('mousedown', (e) => { e.preventDefault(); add(); });
    row.append(inp, b); box.append(row);
    setTimeout(() => inp.focus(), 0);
  });
  const noteEdit = (a, c) => popup(a, (box, p) => {
    const r = rec(c);
    box.style.width = '320px';
    box.append(el('div', `padding:4px 6px 6px;font-size:12px;color:${p.mut}`, 'Заметка видна только вам'));
    const t = el('textarea', `display:block;width:100%;box-sizing:border-box;min-height:90px;resize:vertical;border:1px solid ${p.line};border-radius:8px;padding:8px;background:transparent;color:${p.fg};font:inherit;outline:0`);
    t.value = r.note || ''; t.maxLength = 1000;
    const row = el('div', 'display:flex;justify-content:flex-end;gap:6px;padding-top:6px');
    const ok = el('button', 'border:0;border-radius:8px;padding:7px 14px;background:#007aff;color:#fff;font:inherit;font-weight:500;cursor:pointer', 'Сохранить');
    ok.addEventListener('mousedown', (e) => { e.preventDefault(); r.note = t.value.trim(); put(c, r); closePop(); });
    t.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ok.dispatchEvent(new MouseEvent('mousedown')); });
    row.append(ok); box.append(t, row);
    setTimeout(() => t.focus(), 0);
  });
  // ---- Напоминание по чату (as in Hivogram and Hivo Space): Hivo Max shows it as a Windows notification
  // at its time (remind.rs), the strip keeps it until it is removed
  const two = (n) => String(n).padStart(2, '0');
  const whenText = (at) => {
    const d = new Date(at); const now = new Date();
    const day = d.toDateString() === now.toDateString() ? 'сегодня' : d.toDateString() === new Date(now.getTime() + 864e5).toDateString() ? 'завтра' : `${d.getDate()}.${two(d.getMonth() + 1)}`;
    return `${day} ${d.getHours()}:${two(d.getMinutes())}`;
  };
  // in the chat list: «17:00» today, «завтра 9:00», «23.12 9:00»
  const remindShort = (at) => whenText(at).replace(/^сегодня /, '');
  const noteLine = (n) => String(n || '').split('\n')[0].trim().slice(0, 80);
  // the note's first words as a chip that gives way first when the row is short
  const noteChip = (tiny, note, color, max) => {
    const n = tiny('📝 ' + noteLine(note), color);
    Object.assign(n.style, { flex: '0 1 auto', minWidth: '34px', maxWidth: max + 'px', overflow: 'hidden', textOverflow: 'ellipsis', fontStyle: 'italic' });
    n.title = note;
    return n;
  };
  const remindEdit = (a, c) => popup(a, (box, p) => {
    const r = rec(c);
    box.style.width = '300px';
    box.append(el('div', `padding:4px 6px 6px;font-size:12px;color:${p.mut}`, 'Напомнить об этом чате'));
    const set = (at) => { r.remind = { at, text: norm(t.value).slice(0, 300) }; put(c, r); closePop(); };
    const at = (h, m, addDays) => { const d = new Date(); d.setDate(d.getDate() + addDays); d.setHours(h, m, 0, 0); return d.getTime(); };
    [['Через 1 час', () => Date.now() + 36e5], ['Через 3 часа', () => Date.now() + 3 * 36e5], ['Завтра в 10:00', () => at(10, 0, 1)], ['Через неделю', () => at(10, 0, 7)]]
      .forEach(([n, f]) => box.append(item(p, n, '', false, () => set(f()))));
    const row = el('div', 'display:flex;gap:6px;padding:6px 4px 2px');
    const dt = el('input', `flex:1;min-width:0;height:30px;border:1px solid ${p.line};border-radius:8px;padding:0 6px;background:transparent;color:${p.fg};font:inherit;outline:0`);
    dt.type = 'datetime-local';
    const base = new Date(r.remind ? r.remind.at : Date.now() + 36e5);
    dt.value = `${base.getFullYear()}-${two(base.getMonth() + 1)}-${two(base.getDate())}T${two(base.getHours())}:${two(base.getMinutes())}`;
    const ok = el('button', 'border:0;border-radius:8px;padding:0 12px;background:#007aff;color:#fff;font:inherit;font-weight:500;cursor:pointer', 'OK');
    ok.addEventListener('mousedown', (e) => { e.preventDefault(); const v = new Date(dt.value).getTime(); if (v > Date.now()) set(v); });
    row.append(dt, ok);
    const t = el('input', `display:block;width:100%;box-sizing:border-box;height:30px;margin-top:6px;border:1px solid ${p.line};border-radius:8px;padding:0 9px;background:transparent;color:${p.fg};font:inherit;outline:0`);
    t.placeholder = 'О чём напомнить (необязательно)'; t.maxLength = 300; t.value = (r.remind && r.remind.text) || '';
    [dt, t].forEach((x) => x.addEventListener('keydown', (e) => e.stopPropagation()));
    box.append(row, t);
    if (r.remind) box.append(item(p, 'Убрать напоминание', '', false, () => { delete r.remind; put(c, r); closePop(); }));
  });
  const btn = (p, text) => {
    const b = el('button', `border:0;background:none;font:inherit;font-size:13px;font-weight:500;color:${p.mut};padding:4px 8px;border-radius:12px;cursor:pointer;white-space:nowrap`, text);
    b.onmouseenter = () => { b.style.background = p.hov; }; b.onmouseleave = () => { b.style.background = ''; };
    return b;
  };
  const drawStrip = () => {
    const head = D && D.header().el;
    let bar = document.getElementById('hv-lb');
    const c = head && current();
    if (!c) { if (bar) bar.remove(); return; }
    const p = pal(); const r = rec(c);
    const sig = JSON.stringify([c.key, r, meta.labels, dark()]);
    if (bar && bar.dataset.sig === sig && bar.previousElementSibling === head) return;
    if (!bar) { bar = el('div'); bar.id = 'hv-lb'; }
    if (bar.previousElementSibling !== head) head.after(bar);
    bar.dataset.sig = sig;
    bar.setAttribute('style', `flex:none;display:flex;flex-direction:column;gap:6px;padding:6px 16px;background:${p.bar};border-bottom:1px solid ${p.line};font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:${p.fg};position:relative;z-index:2`);
    bar.textContent = '';
    const row = el('div', 'display:flex;align-items:center;gap:6px;flex-wrap:wrap');
    const st = STATUSES.find((s) => s.id === r.status);
    const sb = st ? chip(st.name + ' ▾', st.color, true) : btn(p, 'Статус ▾');
    sb.title = 'Статус диалога';
    sb.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); statusMenu(sb, c); });
    row.append(sb);
    r.labels.forEach((n) => { const ch = chip('# ' + n, labelColor(n)); ch.title = 'Изменить метки'; ch.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); labelMenu(ch, c); }); row.append(ch); });
    const lb = btn(p, '+ Метка');
    lb.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); labelMenu(lb, c); });
    row.append(lb);
    if (r.remind) {
      const late = r.remind.at <= Date.now();
      const rc = chip('⏰ ' + whenText(r.remind.at) + (r.remind.text ? ' · ' + r.remind.text.slice(0, 40) : ''), late ? '#e53935' : '#1e88e5', late);
      rc.title = 'Изменить напоминание';
      rc.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); remindEdit(rc, c); });
      row.append(rc);
    } else { const rb = btn(p, '+ Напомнить'); rb.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); remindEdit(rb, c); }); row.append(rb); }
    if (!r.note) { const nb = btn(p, '+ Заметка'); nb.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); noteEdit(nb, c); }); row.append(nb); }
    // photos.js: every photo of this chat as a file (not on iPhone, where it is not loaded)
    if (window.__hvPhotos) {
      const ph = btn(p, 'Выгрузить фото'); ph.title = 'Сохранить все фото чата файлами в Загрузки/Hivo Max';
      ph.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); window.__hvPhotos.exportChat(); });
      row.append(ph);
    }
    bar.append(row);
    if (r.note) {
      const n = el('div', `display:flex;gap:8px;align-items:flex-start;padding:6px 10px;border-radius:8px;background:${p.note};color:${p.noteFg};cursor:pointer;white-space:pre-wrap;max-height:66px;overflow:hidden`);
      n.append(el('span', 'flex:none', '📝'), el('span', 'flex:1;min-width:0', r.note));
      n.title = 'Изменить заметку';
      n.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); noteEdit(n, c); });
      bar.append(n);
    }
  };

  // ---- chips in the chat list: our own layer over each row, never inside Max's nodes
  const rowBg = (row) => {
    for (let e = row; e; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor;
      if (c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) return c;
    }
    return pal().bg;
  };
  const metaOf = (key, name) => meta.chats[key] || meta.chats['n:' + name] || Object.values(meta.chats).find((r) => r.name === name) || null;
  let layer = null;
  const drawList = () => {
    if (!layer) { layer = el('div', 'position:fixed;inset:0;pointer-events:none;z-index:50'); layer.id = 'hv-lb-list'; document.body.append(layer); }
    const box = D.listBox();
    const clip = box ? box.getBoundingClientRect() : null;
    const want = [];
    D.rows().forEach((row) => {
      const i = D.rowInfo(row);
      const r = metaOf(i.key, i.name);
      if (!r || (!r.status && !r.labels.length && !r.note && !r.remind)) return;
      const b = row.getBoundingClientRect();
      if (!clip || b.bottom < clip.top || b.top > clip.bottom || !b.height) return;
      want.push({ r, b, row, badge: !!i.unread });
    });
    const sig = JSON.stringify(want.map((w) => [w.r.status, w.r.labels, w.r.note, w.r.remind && w.r.remind.at, Math.round(w.b.left), Math.round(w.b.top), Math.round(w.b.width), rowBg(w.row), w.badge]).concat(meta.labels.length));
    if (layer.dataset.sig === sig) return;
    layer.dataset.sig = sig; layer.textContent = '';
    want.forEach(({ r, b, row, badge }) => {
      // on the preview line, left of the unread counter, over the end of the preview text (with the row's own background)
      const bg = rowBg(row);
      const box2 = el('div', `position:absolute;display:flex;gap:4px;justify-content:flex-end;max-width:${Math.round(b.width * 0.55)}px;overflow:hidden;padding-left:18px;background:linear-gradient(90deg, transparent, ${bg} 16px);right:${Math.round(innerWidth - b.right + (badge ? 44 : 14))}px;top:${Math.round(b.top + b.height / 2 + 2)}px`);
      const st = STATUSES.find((s) => s.id === r.status);
      const tiny = (t, c, solid) => el('span', `height:17px;line-height:17px;padding:0 7px;border-radius:9px;font:600 11px system-ui,-apple-system,"Segoe UI",sans-serif;white-space:nowrap;${solid ? `background:${c};color:#fff` : `background:color-mix(in srgb, ${c} 16%, ${bg});color:${c}`}`, t);
      if (st) box2.append(tiny(st.name, st.color, true));
      r.labels.slice(0, 3).forEach((n) => box2.append(tiny(n, labelColor(n))));
      // the reminder's time and the note's first words, read without opening the chat
      if (r.remind) box2.append(tiny('⏰ ' + remindShort(r.remind.at), r.remind.at <= Date.now() ? '#e53935' : '#1e88e5', r.remind.at <= Date.now()));
      if (r.note) box2.append(noteChip(tiny, r.note, pal().mut, 150));
      layer.append(box2);
    });
  };

  // ---- «Входящие»: Hivo Max asks every loaded account for its chats that need an answer.
  // Max's list on screen is what there is: its chats with a counter, and chats with a status or a
  // label (those keep their last known line when Max has scrolled them out of the list).
  const OPEN = new Set(['new', 'work', 'wait']);
  const row = (key, name, unread, last, t, m) => ({
    key, name: name.slice(0, 80), unread, last: norm(last).slice(0, 90), t,
    status: (m && m.status) || '', labels: ((m && m.labels) || []).map((n) => ({ name: n, color: labelColor(n) })), note: !!(m && m.note),
    nt: m && m.note ? noteLine(m.note) : '', rem: (m && m.remind && m.remind.at) || 0,
    w: !!unread || !!(m && (OPEN.has(m.status) || m.labels.length)),
  });
  window.__hvInboxScan = () => {
    const out = []; const seen = new Set();
    const now = Math.floor(Date.now() / 1000);
    D.rows().forEach((r, i) => {
      const c = D.rowInfo(r);
      if (!c.name || c.saved) return;
      const m = metaOf(c.key, c.name);
      seen.add(c.key); if (m) seen.add('n:' + m.name);
      out.push(row(c.key, c.name, c.unread, (c.mine ? 'Вы: ' : '') + c.preview, now - i * 60, m));
    });
    Object.keys(meta.chats).forEach((k) => {
      const m = meta.chats[k];
      if (seen.has(k) || seen.has('n:' + m.name) || !(OPEN.has(m.status) || m.labels.length)) return;
      out.push(row(k, m.name || '', 0, '', Math.floor((m.at || 0) / 1000), m));
    });
    // «Входящие» get the chats that wait (w), «Все чаты» every chat in the list: up to 60 of each kind
    out.sort((a, b) => (b.unread ? 1 : 0) - (a.unread ? 1 : 0) || b.t - a.t);
    return out.filter((r) => r.w).slice(0, 60).concat(out.filter((r) => !r.w).slice(0, 60));
  };
  window.__hvOpenChat = (key) => {
    const name = key.startsWith('n:') ? key.slice(2) : ((meta.chats[key] || {}).name || '');
    const r = D.rowByKey(key) || (name && D.rowByName(name));
    if (r) { D.click(r); return true; }
    // not in the list on screen: an address Max can open by itself
    if (key.startsWith('u:') && location.pathname !== key.slice(2)) {
      try { history.pushState({}, '', key.slice(2)); dispatchEvent(new PopStateEvent('popstate', { state: {} })); return true; } catch (e) { /* below */ }
    }
    return false;
  };

  let queued = false;
  const draw = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; if (!D) return; try { drawStrip(); drawList(); } catch (e) { /* the page is changing */ } }); };
  new MutationObserver(draw).observe(document, { childList: true, subtree: true, characterData: true });
  addEventListener('resize', draw); document.addEventListener('scroll', draw, true);
  addEventListener('storage', (e) => { if (e.key === KEY) { meta = load(); draw(); } });
  setInterval(draw, 1500);
  draw();
})();
