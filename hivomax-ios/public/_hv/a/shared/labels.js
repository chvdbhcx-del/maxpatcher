// Скопировано из hivomax/src/labels.js (HEAD, b8386b7) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь.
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
      const text = '\u2063HVM:' + JSON.stringify(meta);
      if (window.__hvSay && window.__hvSay(text)) return; // too long for a title (guard.rs)
      document.title = text;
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
  // names that several chats share: by the name alone nothing says which one it is, so a mark kept by
  // name is not shown for them (another person's status would be worse than none)
  let twinsAt = 0; let twinsSet = new Set();
  const twins = () => {
    if (Date.now() - twinsAt < 1000) return twinsSet;
    const seen = new Set(); const two = new Set();
    D.rows().forEach((r) => { const n = D.rowInfo(r).name; if (seen.has(n)) two.add(n); if (n) seen.add(n); });
    twinsAt = Date.now(); twinsSet = two;
    return two;
  };
  // where the marks of a chat are kept: under its address; under its name when only that is known
  const metaKey = (key, name) => {
    if (meta.chats[key] && !key.startsWith('n:')) return key;
    if (twins().has(name)) return '';
    if (meta.chats['n:' + name]) return 'n:' + name;
    if (!key.startsWith('n:')) return ''; // it has an address: another chat's marks are not its own
    const same = Object.keys(meta.chats).filter((k) => meta.chats[k].name === name);
    return same.length === 1 ? same[0] : '';
  };
  const metaOf = (key, name) => meta.chats[metaKey(key, name)] || null;
  const current = () => {
    const o = D && D.openKey();
    if (!o) return null;
    let key = o.key;
    // a chat first marked by name keeps its data once its address is known
    if (key.startsWith('u:') && !meta.chats[key] && meta.chats['n:' + o.name] && !twins().has(o.name)) { meta.chats[key] = meta.chats['n:' + o.name]; delete meta.chats['n:' + o.name]; }
    if (key.startsWith('n:') && !twins().has(o.name)) key = metaKey(key, o.name) || key;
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
  // white on a filled chip and coloured text on a tint: both keep a contrast of 4.5:1 or more
  const fillOf = (c) => `color-mix(in srgb, ${c} 74%, #000)`;
  const inkOf = (c) => `color-mix(in srgb, ${c} 50%, ${dark() ? '#fff' : '#000'})`;
  // our own line icons (the family's), drawn node by node: the page may forbid innerHTML
  const ICONS = {
    note: ['M5 4h14v10l-5 6H5z', 'M14 20v-6h5', 'M8.5 9h7'],
    bell: ['M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M12 9v4.5l2.8 1.8', 'M4 5.5 6.5 3.5', 'M20 5.5 17.5 3.5'],
    pin: ['M9 4h6l-1 6 3 3v2H7v-2l3-3z', 'M12 15v5'],
    check: ['M5 12.5l4.5 4.5L19 7.5'],
    down: ['M7 10l5 5 5-5'],
    sort: ['M8 5v14', 'M4.5 15.5 8 19l3.5-3.5', 'M16 19V5', 'M12.5 8.5 16 5l3.5 3.5'],
  };
  const icon = (name, size) => {
    const NS = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
    s.style.flex = 'none';
    for (const d of ICONS[name]) { const q = document.createElementNS(NS, 'path'); q.setAttribute('d', d); s.append(q); }
    return s;
  };
  const chip = (text, color, solid) => el('span', `display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:11px;font-size:12px;font-weight:500;white-space:nowrap;cursor:pointer;${solid ? `background:${fillOf(color)};color:#fff` : `background:${color}22;color:${inkOf(color)}`}`, text);
  const tinyOn = (bg) => (text, color, solid, ic) => {
    const s = el('span', `flex:none;display:inline-flex;align-items:center;gap:3px;height:18px;padding:0 7px;border-radius:9px;font:700 11px/18px Nunito,system-ui,-apple-system,'Segoe UI',sans-serif;white-space:nowrap;${solid ? `background:${fillOf(color)};color:#fff` : `background:color-mix(in srgb, ${color} 16%, ${bg});color:${inkOf(color)}`}`);
    if (ic) s.append(icon(ic, 12));
    s.append(el('span', 'min-width:0;overflow:hidden;text-overflow:ellipsis', text));
    return s;
  };
  // ---- a small menu under its button: comes in softly, ↑ ↓ Home End move, Enter chooses, Esc closes
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const EASE = 'cubic-bezier(.22,1,.36,1)';
  let pop = null;
  let popFrom = null; let popBack = null;
  const closePop = () => {
    const box = pop; if (!box) return;
    pop = null;
    const inside = box.contains(document.activeElement);
    if (popFrom && popFrom.isConnected) popFrom.setAttribute('aria-expanded', 'false');
    if (inside) {
      const back = popBack && popBack.isConnected && popBack !== document.body ? popBack : popFrom;
      if (back && back.isConnected) back.focus({ preventScroll: true });
    }
    if (calm() || !box.animate) { box.remove(); return; }
    box.style.pointerEvents = 'none';
    box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: 'ease-in', fill: 'forwards' }).finished.then(() => box.remove(), () => box.remove());
  };
  const popItems = () => (pop ? Array.from(pop.querySelectorAll('[role^=menuitem], button, input, textarea')) : []);
  const popup = (anchor, build, label) => {
    // the same menu again after a choice in it (labels): stays where it is, without coming in anew
    const again = !!pop && pop.dataset.label === label;
    const at = again ? { left: pop.style.left, top: pop.style.top, bottom: pop.style.bottom } : null;
    const focused = again ? popItems().indexOf(document.activeElement) : -1;
    if (again) { pop.remove(); pop = null; } else { closePop(); popFrom = anchor; popBack = document.activeElement; }
    const p = pal();
    pop = el('div', `position:fixed;z-index:2147483000;min-width:220px;max-width:340px;box-sizing:border-box;padding:6px;border-radius:12px;background:${p.pop};color:${p.fg};box-shadow:0 8px 28px rgba(11,20,26,.26);font:14px/1.35 Nunito,system-ui,-apple-system,'Segoe UI',sans-serif`);
    pop.dataset.label = label;
    pop.setAttribute('aria-label', label);
    pop.addEventListener('mousedown', (e) => e.stopPropagation());
    build(pop, p);
    pop.setAttribute('role', pop.querySelector('input, textarea') ? 'dialog' : 'menu');
    anchor.setAttribute('aria-expanded', 'true');
    document.body.append(pop);
    if (again) { Object.assign(pop.style, at); if (focused >= 0) (popItems()[focused] || pop).focus(); return; }
    const r = anchor.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.style.top = Math.max(8, Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8)) + 'px';
    pop.style.transformOrigin = '16px 0';
    if (!calm() && pop.animate) pop.animate([{ opacity: 0, transform: 'translateY(-6px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: EASE });
  };
  document.addEventListener('mousedown', (e) => { if (pop && !pop.contains(e.target)) closePop(); }, true);
  document.addEventListener('keydown', (e) => {
    if (!pop) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(); return; }
    const inside = pop.contains(document.activeElement);
    if (e.key === 'Tab' && !inside) { closePop(); return; }
    if (!/^(ArrowDown|ArrowUp|Home|End|Tab)$/.test(e.key)) return;
    const typing = inside && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
    if (typing && e.key !== 'Tab' && !(document.activeElement.type === 'text' && /^Arrow/.test(e.key))) return;
    const list = popItems(); if (!list.length) return;
    e.preventDefault(); e.stopPropagation();
    const i = list.indexOf(document.activeElement);
    const back = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : i < 0 ? (back ? list.length - 1 : 0) : (i + (back ? -1 : 1) + list.length) % list.length;
    list[n].focus();
  }, true);
  // the strip of a narrow chat scrolls sideways: a mouse does it with its wheel or by pulling the row, a finger
  // and a touchpad by themselves. The strip may be redrawn meanwhile, so the row is looked up each time.
  const laneOf = () => document.querySelector('#hv-lb [data-lane]');
  const laneEdge = (lane) => {
    const l = lane.scrollLeft > 1; const r = lane.scrollLeft < lane.scrollWidth - lane.clientWidth - 1;
    const m = l || r ? `linear-gradient(90deg,${l ? 'transparent,#000 24px' : '#000'},${r ? '#000 calc(100% - 24px),transparent' : '#000'})` : '';
    lane.style.webkitMaskImage = m; lane.style.maskImage = m;
  };
  const pull = (e, act) => {
    const x0 = e.clientX; let from = null;
    const move = (m) => {
      if (!(m.buttons & 1)) { end(); return; }
      const lane = laneOf(); if (!lane) return;
      if (from === null) { if (Math.abs(m.clientX - x0) < 5) return; from = lane.scrollLeft; }
      m.preventDefault();
      lane.scrollLeft = from - (m.clientX - x0);
    };
    const up = () => { const still = from === null; end(); if (still && act) act(); };
    const end = () => { removeEventListener('mousemove', move, true); removeEventListener('mouseup', up, true); };
    addEventListener('mousemove', move, true); addEventListener('mouseup', up, true);
  };
  const sideScroll = (lane) => {
    lane.dataset.lane = '';
    lane.addEventListener('wheel', (e) => {
      if (e.ctrlKey || lane.scrollWidth <= lane.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      lane.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? lane.clientWidth : 1);
      e.preventDefault(); e.stopPropagation();
    }, { passive: false });
    lane.addEventListener('mousedown', (e) => { if (!e.button && lane.scrollWidth > lane.clientWidth) { e.preventDefault(); pull(e, null); } });
    lane.addEventListener('scroll', () => laneEdge(lane), { passive: true });
  };
  // a button of ours: the mouse acts on press (the message field keeps its focus), the keyboard on Enter or Space
  const press = (b, act, menu) => {
    b.addEventListener('mousedown', (e) => {
      if (e.button) return;
      e.preventDefault(); e.stopPropagation();
      // in a row that scrolls the press may be the start of a pull: there the button acts on release
      const lane = b.closest('[data-lane]');
      if (lane && lane.scrollWidth > lane.clientWidth) pull(e, act); else act();
    });
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault(); e.stopPropagation(); act();
      if (menu && pop && !pop.contains(document.activeElement)) { const first = popItems()[0]; if (first) first.focus(); }
    });
    if (b.tagName !== 'BUTTON') { b.tabIndex = 0; b.setAttribute('role', 'button'); }
    if (menu) { b.setAttribute('aria-haspopup', 'true'); b.setAttribute('aria-expanded', 'false'); }
    return b;
  };
  // Ctrl+K: Hivo Max's account finder (main.rs reads the title, then the title is put back)
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== 'KeyK' || !e.isTrusted) return;
    e.preventDefault(); e.stopPropagation();
    const t = document.title;
    if (t.startsWith('\u2063')) return;
    document.title = '\u2063HVK:' + Date.now();
    setTimeout(() => { if (document.title.startsWith('\u2063HVK:')) document.title = t; }, 30);
  }, true);
  const item = (p, text, dot, on, click) => {
    const r = el('div', 'display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:8px;cursor:pointer');
    if (dot) r.append(el('span', `width:10px;height:10px;border-radius:50%;flex:none;background:${dot};transform:translateY(-.9px)`));
    r.append(el('span', 'flex:1', text));
    if (on) { const ok = el('span', 'display:flex;color:#007aff'); ok.append(icon('check', 18)); r.append(ok); }
    r.onmouseenter = () => { r.style.background = p.hov; }; r.onmouseleave = () => { r.style.background = ''; };
    r.onfocus = r.onmouseenter; r.onblur = r.onmouseleave;
    press(r, click);
    r.setAttribute('role', on == null ? 'menuitem' : 'menuitemcheckbox');
    if (on != null) r.setAttribute('aria-checked', String(!!on));
    return r;
  };

  // ---- the strip under the header
  const statusMenu = (a, c) => popup(a, (box, p) => {
    const r = rec(c);
    STATUSES.forEach((s) => box.append(item(p, s.name, s.color, r.status === s.id, () => { r.status = r.status === s.id ? '' : s.id; put(c, r); closePop(); })));
    if (r.status) box.append(item(p, 'Убрать статус', '', null, () => { r.status = ''; put(c, r); closePop(); }));
  }, 'Статус диалога');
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
    const b = el('button', 'border:0;border-radius:8px;padding:0 12px;background:#0068d9;color:#fff;font:inherit;font-weight:500;cursor:pointer', 'Добавить');
    press(b, add);
    row.append(inp, b); box.append(row);
    setTimeout(() => inp.focus(), 0);
  }, 'Метки этого чата');
  const noteEdit = (a, c) => popup(a, (box, p) => {
    const r = rec(c);
    box.style.width = '320px';
    box.append(el('div', `padding:4px 6px 6px;font-size:12px;color:${p.mut}`, 'Заметка видна только вам'));
    const t = el('textarea', `display:block;width:100%;box-sizing:border-box;min-height:90px;resize:vertical;border:1px solid ${p.line};border-radius:8px;padding:8px;background:transparent;color:${p.fg};font:inherit;outline:0`);
    t.value = r.note || ''; t.maxLength = 1000;
    const row = el('div', 'display:flex;justify-content:flex-end;gap:6px;padding-top:6px');
    const ok = el('button', 'border:0;border-radius:8px;padding:7px 14px;background:#0068d9;color:#fff;font:inherit;font-weight:500;cursor:pointer', 'Сохранить');
    const keep = () => { r.note = t.value.trim(); put(c, r); closePop(); };
    press(ok, keep);
    t.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) keep(); });
    row.append(ok); box.append(t, row);
    setTimeout(() => t.focus(), 0);
  }, 'Заметка');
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
    const n = tiny(noteLine(note), color, false, 'note');
    Object.assign(n.style, { flex: '0 1 auto', minWidth: '34px', maxWidth: max + 'px', overflow: 'hidden', textOverflow: 'ellipsis', fontStyle: 'italic' });
    n.title = note; n.dataset.note = '1';
    return n;
  };
  const remindEdit = (a, c) => popup(a, (box, p) => {
    const r = rec(c);
    box.style.width = '300px';
    box.append(el('div', `padding:4px 6px 6px;font-size:12px;color:${p.mut}`, 'Напомнить об этом чате'));
    const set = (at) => { r.remind = { at, text: norm(t.value).slice(0, 300) }; put(c, r); closePop(); };
    const at = (h, m, addDays) => { const d = new Date(); d.setDate(d.getDate() + addDays); d.setHours(h, m, 0, 0); return d.getTime(); };
    [['Через 1 час', () => Date.now() + 36e5], ['Через 3 часа', () => Date.now() + 3 * 36e5], ['Завтра в 10:00', () => at(10, 0, 1)], ['Через неделю', () => at(10, 0, 7)]]
      .forEach(([n, f]) => box.append(item(p, n, '', null, () => set(f()))));
    const row = el('div', 'display:flex;gap:6px;padding:6px 4px 2px');
    const dt = el('input', `flex:1;min-width:0;height:30px;border:1px solid ${p.line};border-radius:8px;padding:0 6px;background:transparent;color:${p.fg};font:inherit;outline:0`);
    dt.type = 'datetime-local';
    const base = new Date(r.remind ? r.remind.at : Date.now() + 36e5);
    dt.value = `${base.getFullYear()}-${two(base.getMonth() + 1)}-${two(base.getDate())}T${two(base.getHours())}:${two(base.getMinutes())}`;
    const ok = el('button', 'border:0;border-radius:8px;padding:0 12px;background:#0068d9;color:#fff;font:inherit;font-weight:500;cursor:pointer', 'OK');
    press(ok, () => { const v = new Date(dt.value).getTime(); if (v > Date.now()) set(v); });
    row.append(dt, ok);
    const t = el('input', `display:block;width:100%;box-sizing:border-box;height:30px;margin-top:6px;border:1px solid ${p.line};border-radius:8px;padding:0 9px;background:transparent;color:${p.fg};font:inherit;outline:0`);
    t.placeholder = 'О чём напомнить (необязательно)'; t.maxLength = 300; t.value = (r.remind && r.remind.text) || '';
    [dt, t].forEach((x) => x.addEventListener('keydown', (e) => e.stopPropagation()));
    box.append(row, t);
    if (r.remind) box.append(item(p, 'Убрать напоминание', '', null, () => { delete r.remind; put(c, r); closePop(); }));
  }, 'Напоминание');
  const btn = (p, text) => {
    const b = el('button', `border:0;background:none;font:inherit;font-size:13px;font-weight:500;color:${p.mut};padding:4px 8px;border-radius:12px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:3px`, text);
    b.onmouseenter = () => { b.style.background = p.hov; }; b.onmouseleave = () => { b.style.background = ''; };
    return b;
  };
  const drawStrip = () => {
    const head = D && D.header().el;
    let bar = document.getElementById('hv-lb');
    const c = head && current();
    if (!c) { if (bar) bar.remove(); return; }
    const p = pal(); const r = rec(c);
    // a very narrow chat: one line of chips to scroll, they must not push the messages out
    const slim = head.clientWidth < 320;
    const sig = JSON.stringify([c.key, r, meta.labels, dark(), slim]);
    if (bar && bar.dataset.sig === sig && bar.previousElementSibling === head) return;
    if (!bar) { bar = el('div'); bar.id = 'hv-lb'; }
    if (bar.previousElementSibling !== head) head.after(bar);
    // a redraw of the same chat leaves the row where it was scrolled
    const was = laneOf(); const left = was && bar.dataset.chat === c.key ? was.scrollLeft : 0;
    bar.dataset.sig = sig; bar.dataset.chat = c.key;
    // width 0, at least 100 %: as wide as the chat, never making the chat wider by its own chips
    bar.setAttribute('style', `flex:none;width:0;min-width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:6px 16px;background:${p.bar};border-bottom:1px solid ${p.line};font:13px/1.35 Nunito,system-ui,-apple-system,"Segoe UI",sans-serif;color:${p.fg};position:relative;z-index:2`);
    bar.textContent = '';
    const row = el('div', `display:flex;align-items:center;gap:6px;${slim ? 'overflow-x:auto;scrollbar-width:none' : 'flex-wrap:wrap'}`);
    const st = STATUSES.find((s) => s.id === r.status);
    const sb = st ? chip(st.name, st.color, true) : btn(p, 'Статус');
    sb.append(icon('down', 14));
    sb.title = 'Статус диалога';
    press(sb, () => statusMenu(sb, c), true);
    row.append(sb);
    r.labels.forEach((n) => { const ch = chip('# ' + n, labelColor(n)); ch.title = 'Изменить метки'; press(ch, () => labelMenu(ch, c), true); row.append(ch); });
    const lb = btn(p, '+ Метка');
    press(lb, () => labelMenu(lb, c), true);
    row.append(lb);
    if (r.remind) {
      const late = r.remind.at <= Date.now();
      const rc = chip(whenText(r.remind.at) + (r.remind.text ? ' · ' + r.remind.text.slice(0, 40) : ''), late ? '#e53935' : '#1e88e5', late);
      rc.prepend(icon('bell', 14));
      rc.title = 'Изменить напоминание';
      press(rc, () => remindEdit(rc, c), true);
      row.append(rc);
    } else { const rb = btn(p, '+ Напомнить'); press(rb, () => remindEdit(rb, c), true); row.append(rb); }
    if (!r.note) { const nb = btn(p, '+ Заметка'); press(nb, () => noteEdit(nb, c), true); row.append(nb); }
    // photos.js: every photo of this chat as a file (not on iPhone, where it is not loaded)
    if (window.__hvPhotos) {
      const ph = btn(p, 'Выгрузить фото'); ph.title = 'Сохранить все фото чата файлами в Загрузки/Hivo Max';
      press(ph, () => window.__hvPhotos.exportChat());
      row.append(ph);
    }
    if (slim) { sideScroll(row); Array.from(row.children).forEach((x) => { x.style.flex = 'none'; }); }
    bar.append(row);
    if (slim) { row.scrollLeft = left; laneEdge(row); }
    if (r.note) {
      const n = el('div', `display:flex;gap:8px;align-items:flex-start;padding:6px 10px;border-radius:8px;background:${p.note};color:${p.noteFg};cursor:pointer`);
      // whole lines only: three at most, one in a very narrow chat
      n.append(icon('note', 17), el('span', `flex:1;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${slim ? 1 : 3};overflow:hidden`, r.note));
      n.title = 'Изменить заметку';
      press(n, () => noteEdit(n, c), true);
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
  // the line with the last message: the chips stand on it, not between the lines
  const lastLine = (row) => {
    let best = null;
    for (const e of row.querySelectorAll('span, div, p, small')) {
      const t = norm(e.textContent);
      if (!t || /^\d{1,4}\+?$/.test(t) || Array.from(e.children).some((x) => /^(SPAN|DIV|P|SMALL)$/.test(x.tagName) && norm(x.textContent))) continue;
      const r = e.getBoundingClientRect();
      if (r.width && r.height && r.height < 34 && (!best || r.top > best.top + 4)) best = r;
    }
    return best;
  };
  // only whole chips: first the note keeps just its icon, then the last ones go, the status stays
  const fit = (box) => {
    const over = () => box.scrollWidth > box.clientWidth + 1 || (box.firstElementChild && box.firstElementChild.getBoundingClientRect().left < box.getBoundingClientRect().left);
    const note = box.querySelector('[data-note]');
    if (note && note.offsetWidth < 70) { note.lastElementChild.remove(); note.style.minWidth = '0'; note.style.flex = 'none'; }
    while (over() && box.children.length > 1) (box.children.length > 2 && box.lastElementChild === note ? note.previousElementSibling : box.lastElementChild).remove();
  };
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
      const line = lastLine(row) || { top: b.top + b.height / 2 + 1, height: 20 };
      const box2 = el('div', `position:absolute;box-sizing:border-box;display:flex;align-items:center;gap:4px;justify-content:flex-end;height:${Math.round(line.height + 2)}px;max-width:${Math.round(b.width * 0.46)}px;overflow:hidden;padding-left:18px;background:linear-gradient(90deg, transparent, ${bg} 16px);right:${Math.round(innerWidth - b.right + (badge ? 44 : 14))}px;top:${Math.round(line.top - 1)}px`);
      const st = STATUSES.find((s) => s.id === r.status);
      const tiny = tinyOn(bg);
      if (st) box2.append(tiny(st.name, st.color, true));
      // one label and a count: the last message stays readable next to them
      r.labels.slice(0, 1).forEach((n) => box2.append(tiny(n, labelColor(n))));
      if (r.labels.length > 1) box2.append(tiny('+' + (r.labels.length - 1), pal().mut));
      // the reminder's time and the note's first words, read without opening the chat
      if (r.remind) box2.append(tiny(remindShort(r.remind.at), r.remind.at <= Date.now() ? '#e53935' : '#1e88e5', r.remind.at <= Date.now(), 'bell'));
      if (r.note) box2.append(noteChip(tiny, r.note, pal().mut, 150));
      layer.append(box2); fit(box2);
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
    let above = now; // a row without a time of its own: as old as the one above it
    D.rows().forEach((r) => {
      const c = D.rowInfo(r);
      if (!c.name || c.saved) return;
      const mk = metaKey(c.key, c.name);
      const m = meta.chats[mk] || null;
      seen.add(c.key); if (mk) seen.add(mk);
      const t = D.rowTime(c.time);
      if (t) above = t[1] - t[0] < 60 ? t[1] : t[0];
      out.push(row(c.key, c.name, c.unread, (c.mine ? 'Вы: ' : '') + c.preview, above, m));
    });
    Object.keys(meta.chats).forEach((k) => {
      const m = meta.chats[k];
      if (seen.has(k) || !(OPEN.has(m.status) || m.labels.length)) return;
      out.push(row(k, m.name || '', 0, '', Math.floor((m.at || 0) / 1000), m));
    });
    // «Входящие» get the chats that wait (w), «Все чаты» every chat in the list: up to 60 of each kind
    out.sort((a, b) => (b.unread ? 1 : 0) - (a.unread ? 1 : 0) || b.t - a.t);
    return out.filter((r) => r.w).slice(0, 60).concat(out.filter((r) => !r.w).slice(0, 60));
  };
  window.__hvOpenChat = (key) => {
    const name = key.startsWith('n:') ? key.slice(2) : ((meta.chats[key] || {}).name || '');
    // by name only a row that has no address of its own, and only when the name is one person's
    const named = name && !twins().has(name) && D.rowByName(name);
    const r = (key.startsWith('n:') ? null : D.rowByKey(key)) || (named && (key.startsWith('n:') || D.rowInfo(named).key.startsWith('n:')) ? named : null);
    if (r) { D.click(r); return true; }
    if (key.startsWith('n:')) return false;
    // not in the list on screen: an address Max can open by itself
    if (key.startsWith('u:') && location.pathname !== key.slice(2)) {
      try { history.pushState({}, '', key.slice(2)); dispatchEvent(new PopStateEvent('popstate', { state: {} })); return true; } catch (e) { /* below */ }
    }
    return false;
  };

  let queued = false;
  const draw = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; if (!D) return; try { drawStrip(); drawList(); } catch (e) { /* the page is changing */ } }); };
  // the page changes many times a second while messages load: our marks follow eight times a second at most
  let soonTimer = 0;
  const soon = () => { if (!soonTimer) soonTimer = setTimeout(() => { soonTimer = 0; draw(); }, 120); };
  new MutationObserver(soon).observe(document, { childList: true, subtree: true, characterData: true });
  addEventListener('resize', draw); document.addEventListener('scroll', draw, true);
  addEventListener('storage', (e) => { if (e.key === KEY) { meta = load(); draw(); } });
  setInterval(draw, 1500);
  draw();
})();
