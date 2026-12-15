// Settings → «Рассылка по базе». The sending itself runs in the app (src/broadcast.rs); this
// page edits the list, the text, the accounts and the limits, and shows the progress.
(() => {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  const q = (s) => document.querySelector(s);
  let bc = null;
  let editing = false;

  const STATUS = {
    pending: 'в очереди', sent: 'отправлено', not_found: 'нет в Max', failed: 'не отправлено', unknown: 'проверить вручную',
  };
  const PHASE = {
    draft: 'Не запущена. Сначала — пробная партия.',
    trial: 'Идёт пробная партия…',
    trial_done: 'Пробная партия отправлена. Откройте эти чаты в аккаунтах, проверьте, как выглядят сообщения, и продолжайте.',
    running: 'Идёт рассылка…',
    paused: 'Остановлена.',
    done: 'Готово: очередь пуста.',
  };
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const human = (s) => { if (s < 60) return `${s} с`; if (s < 3600) return `${Math.ceil(s / 60)} мин`; const m = Math.floor((s % 3600) / 60); return `${Math.floor(s / 3600)} ч${m ? ` ${m} мин` : ''}`; };
  const time = (sec) => (sec ? new Date(sec * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
  const accName = (id) => (snap?.accounts.find((a) => a.id === id)?.name) || 'удалённый аккаунт';
  const live = () => bc && ['trial', 'running'].includes(bc.campaign.phase);
  const fail = (e) => toast(String(e), { error: true });
  const plural = (n, one, few, many) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };
  const mb = (bytes) => { if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`; return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`; };
  const MAX_ATT = 60, MAX_FILE = 30 * 1024 * 1024, MAX_ALL = 400 * 1024 * 1024, PER_MSG = 10; // as in broadcast.rs
  const isMedia = (a) => (/^image\//.test(a.mime) && !/svg|icon/.test(a.mime)) || /^video\//.test(a.mime);
  const ext = (name) => { const m = /\.([^.]{1,5})$/.exec(name); return m ? m[1].toUpperCase() : 'ФАЙЛ'; };

  // Same rules as render() in broadcast.rs, for the preview only.
  function render(tpl, name) {
    let out = tpl.replace(/(\*\*|__|~~)?\{([^{}|]*)(?:\|([^{}]*))?\}(\*\*|__|~~)?/g, (m, a, key, fb, b) => {
      if (!/^(имя|name)$/i.test(key.trim())) return m;
      const v = name.trim() || (fb || '').trim();
      // «**{имя}**» with no name: the marks go too.
      return !v && a && a === b ? '' : (a || '') + v + (b || '');
    });
    for (const [a, b] of [[' ,', ','], [', !', '!'], [', .', '.'], [',!', '!'], ['  ', ' ']]) while (out.includes(a)) out = out.split(a).join(b);
    return out.trim();
  }
  // Same rules as parse_marks() in broadcast.rs: **жирный**, __курсив__, ~~зачёркнутый~~ → safe HTML
  // with <b>, <i>, <s>; a mark counts only when it closes on the same line with something inside.
  function marked(text) {
    const src = Array.from(text);
    const TAG = { '*': 'b', _: 'i', '~': 's' };
    const walk = (a, z) => {
      let out = '';
      for (let i = a; i < z; i++) {
        const c = src[i];
        if (TAG[c] && src[i + 1] === c && i + 1 < z) {
          let j = i + 2, close = -1;
          while (j + 1 < z && src[j] !== '\n') {
            if (src[j] === c && src[j + 1] === c && src.slice(i + 2, j).some((ch) => /\S/.test(ch))) { close = j; break; }
            j++;
          }
          if (close >= 0) { out += `<${TAG[c]}>${walk(i + 2, close)}</${TAG[c]}>`; i = close + 1; continue; }
        }
        out += esc(c);
      }
      return out;
    };
    return walk(0, src.length);
  }
  const variants = (t) => t.replace(/\r\n/g, '\n').split(/\n\s*-{3,}\s*(?:\n|$)/).map((v) => v.trim()).filter(Boolean);

  function limits() {
    const n = (id) => Number(q(id).value) || 0;
    return { pause_min_s: Math.round(n('#bcPmin') * 60), pause_max_s: Math.round(n('#bcPmax') * 60), per_hour: n('#bcHour'), per_day: n('#bcDay'), trial: n('#bcTrialN'), stop_errors: n('#bcErr'), photos: Number(q('#bcPhotos').value) || 0 };
  }
  function chosen() {
    return [...document.querySelectorAll('#bcAccounts input:checked')].map((i) => i.value);
  }
  let saveT = 0;
  function save() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      invoke('bc_configure', { text: q('#bcText').value, accounts: chosen(), limits: limits() })
        .then(() => { editing = false; })
        .catch(fail);
    }, 400);
  }

  // Photos and documents. Thumbnails come from the app's copy of the file.
  const thumbs = new Map();
  function thumb(a) {
    if (!/^image\//.test(a.mime) || /heic|heif|tiff/.test(a.mime)) return null;
    let t = thumbs.get(a.id);
    if (!t) {
      t = { url: null };
      thumbs.set(a.id, t);
      invoke('bc_attach_data', { id: a.id }).then((buf) => {
        t.url = URL.createObjectURL(new Blob([buf], { type: a.mime }));
        document.querySelectorAll(`img[data-att="${a.id}"]`).forEach((img) => { img.src = t.url; img.hidden = false; if (img.previousElementSibling) img.previousElementSibling.remove(); });
      }).catch(() => {});
    }
    return t;
  }
  const atts = () => bc?.campaign.attachments || [];
  // Same rules as photo_pool / docs_for / photos_per_message in broadcast.rs.
  const vsOf = (a) => a.variants || [];
  const pool = (list, v) => { const own = list.filter((a) => isMedia(a) && vsOf(a).includes(v)); return own.length ? own : list.filter((a) => isMedia(a) && !vsOf(a).length); };
  const docsOf = (list, v) => list.filter((a) => !isMedia(a) && (!vsOf(a).length || vsOf(a).includes(v)));
  const perMsg = (n) => { const k = bc?.campaign.limits.photos ?? 1; return Math.min(k === 0 ? n : Math.min(k, n), PER_MSG); };
  const nums = (vs) => vs.map((v) => v + 1).join(', ');
  // «С текстами 1, 2: 1 случайное из 3 фото» for each group of variants with the same photos.
  function poolsText(list, n) {
    if (!list.some(isMedia) || !n) return '';
    const groups = new Map();
    for (let v = 0; v < n; v++) {
      const p = pool(list, v);
      const key = p.map((a) => a.id).join(',');
      if (!groups.has(key)) groups.set(key, { vs: [], p });
      groups.get(key).vs.push(v);
    }
    return [...groups.values()].map(({ vs, p }) => {
      const who = n === 1 ? 'С текстом' : vs.length === n ? 'Со всеми текстами' : `${vs.length > 1 ? 'С текстами' : 'С текстом'} ${nums(vs)}`;
      if (!p.length) return `${who}: без фото`;
      const k = perMsg(p.length);
      const what = k >= p.length ? (p.length === 1 ? 'это фото' : `все ${p.length} фото`) : `${k} ${plural(k, 'случайное', 'случайных', 'случайных')} из ${p.length} фото`;
      return `${who}: ${what}`;
    }).join('\n');
  }
  const refresh = () => invoke('bc_get').then((v) => { bc = v; renderAll(); }).catch(() => {});
  function attFace(a, cls) {
    const t = thumb(a);
    if (t) return `<span class="${cls} pic">${t.url ? '' : hvIcon('image')}<img data-att="${esc(a.id)}" alt="" ${t.url ? `src="${t.url}"` : 'hidden'}></span>`;
    return `<span class="${cls}">${hvIcon(isMedia(a) ? 'image' : 'doc')}<i>${esc(ext(a.name))}</i></span>`;
  }
  function renderAtts() {
    const list = atts();
    const box = q('#bcAtts');
    const vs = variants(q('#bcText').value);
    const total = list.reduce((s, a) => s + a.size, 0);
    q('#bcAttSum').textContent = list.length
      ? `${list.length} ${plural(list.length, 'вложение', 'вложения', 'вложений')} · ${mb(total)} · файл до 30 МБ`
      : 'необязательно · файл до 30 МБ';
    const focus = document.activeElement?.closest?.('#bcAtts') ? document.activeElement.dataset.f : null;
    box.innerHTML = list.map((a) => {
      const mine = vsOf(a);
      const n = Math.max(vs.length, ...mine.map((v) => v + 1));
      const off = live() ? ' disabled' : '';
      // Chips: «Все» or the numbers of the texts this file goes with.
      let chips = '';
      if (n > 1 || mine.length) {
        chips = `<span class="bc-chips" role="group" aria-label="С какими текстами отправлять «${esc(a.name)}»"><button class="chip${mine.length ? '' : ' on'}" data-f="all-${esc(a.id)}" data-id="${esc(a.id)}" data-v="all" aria-pressed="${!mine.length}" title="С любым текстом"${off}>Все</button>`;
        for (let i = 0; i < n; i++) chips += `<button class="chip${mine.includes(i) ? ' on' : ''}${i >= vs.length ? ' gone' : ''}" data-f="v${i}-${esc(a.id)}" data-id="${esc(a.id)}" data-v="${i}" aria-pressed="${mine.includes(i)}" title="${i >= vs.length ? `Текста ${i + 1} больше нет` : `С текстом ${i + 1}`}"${off}>${i + 1}</button>`;
        chips += '</span>';
      }
      const bad = mine.some((v) => v >= vs.length);
      const kind = isMedia(a) ? 'фото' : 'документ';
      const goes = !mine.length ? (n > 1 ? ' · с любым текстом' : '') : ` · ${mine.length > 1 ? 'с текстами' : 'с текстом'} ${nums(mine)}`;
      return `<div class="bc-att${bad ? ' bad' : ''}" role="listitem">${attFace(a, 'face')}
        <span class="meta"><b title="${esc(a.name)}">${esc(a.name)}</b><small>${kind} · ${mb(a.size)}${goes}</small>${chips}</span>
        <button class="round rm" data-f="rm-${esc(a.id)}" data-id="${esc(a.id)}" aria-label="Убрать «${esc(a.name)}»"${off}>${hvIcon('close')}</button></div>`;
    }).join('');
    box.hidden = !list.length;
    box.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
      const a = list.find((x) => x.id === c.dataset.id);
      if (!a) return;
      let next = [];
      if (c.dataset.v !== 'all') {
        const v = Number(c.dataset.v);
        next = vsOf(a).includes(v) ? vsOf(a).filter((x) => x !== v) : [...vsOf(a), v];
      }
      invoke('bc_attach_variants', { ids: [a.id], variants: next }).then(refresh, fail);
    }));
    const hasPhotos = list.some(isMedia);
    q('#bcPhotoRow').hidden = !hasPhotos;
    q('#bcPools').textContent = poolsText(list, vs.length);
    box.querySelectorAll('.rm').forEach((b) => b.addEventListener('click', () => {
      const t = thumbs.get(b.dataset.id);
      invoke('bc_attach_remove', { id: b.dataset.id }).then(() => { if (t?.url) URL.revokeObjectURL(t.url); thumbs.delete(b.dataset.id); refresh(); }).catch(fail);
    }));
    if (focus) box.querySelector(`[data-f="${focus}"]`)?.focus();
    q('#bcAttBtn').setAttribute('aria-disabled', String(live() || list.length >= MAX_ATT));
  }
  async function addFiles(fileList) {
    let have = atts().length;
    let total = atts().reduce((s, a) => s + a.size, 0);
    for (const f of fileList) {
      if (have >= MAX_ATT) { fail(`Не больше ${MAX_ATT} вложений.`); break; }
      if (!f.size) { fail(`Файл «${f.name}» пустой.`); continue; }
      if (f.size > MAX_FILE) { fail(`Файл «${f.name}» больше 30 МБ.`); continue; }
      if (total + f.size > MAX_ALL) { fail('Все вложения вместе — не больше 400 МБ.'); break; }
      try {
        const buf = new Uint8Array(await f.arrayBuffer());
        await invoke('bc_attach_add', buf, { headers: { 'x-name': encodeURIComponent(f.name), 'x-type': encodeURIComponent(f.type || '') } });
        have++; total += f.size;
      } catch (e) { fail(e); }
    }
    refresh();
  }

  // Carousel of the variants: ‹ › flip through how each one reads for the next person.
  let shownVariant = 0;
  function renderPreview() {
    const vs = variants(q('#bcText').value);
    const box = q('#bcPreview');
    if (!vs.length) { box.hidden = true; return; }
    shownVariant = Math.min(shownVariant, vs.length - 1);
    const had = box.contains(document.activeElement) ? document.activeElement.id : null;
    const first = bc?.campaign.recipients.find((r) => r.status === 'pending');
    const name = first ? first.name : 'Анна';
    const who = first ? esc(first.phone) + (name ? ' (' + esc(name) + ')' : '') : 'человек по имени Анна';
    box.hidden = false;
    // One possible message: the first photos of the variant's set (random when it is sent).
    const all = atts();
    const set = pool(all, shownVariant), k = perMsg(set.length);
    const media = set.slice(0, k), docs = docsOf(all, shownVariant).slice(0, PER_MSG - k);
    const pickNote = k && k < set.length ? ` · фото: ${k} ${plural(k, 'случайное', 'случайных', 'случайных')} из ${set.length}` : '';
    const mediaHtml = media.length ? `<div class="pics n${Math.min(media.length, 4)}">${media.slice(0, 4).map((a, i) => attFace(a, 'pf') .replace('</span>', i === 3 && media.length > 4 ? `<em>+${media.length - 4}</em></span>` : '</span>')).join('')}</div>` : '';
    const docsHtml = docs.map((a) => `<div class="pdoc">${attFace(a, 'df')}<span><b>${esc(a.name)}</b><small>${mb(a.size)}</small></span></div>`).join('');
    box.innerHTML = `<div class="bc-car-head"><small>Так увидит ${who}${vs.length > 1 ? '' : pickNote}</small>${vs.length > 1 ? `<span class="bc-car"><button class="round" id="bcPrev" aria-label="Предыдущий вариант">‹</button><small aria-live="polite">Вариант ${shownVariant + 1} из ${vs.length} · выбирается случайно${pickNote}</small><button class="round" id="bcNext" aria-label="Следующий вариант">›</button></span>` : ''}</div><div class="msg${media.length ? ' has-pics' : ''}">${mediaHtml}${docsHtml}<div class="txt"></div></div>`;
    box.querySelector('.msg .txt').innerHTML = marked(render(vs[shownVariant], name));
    const flip = (d) => { shownVariant = (shownVariant + d + vs.length) % vs.length; renderPreview(); q(d > 0 ? '#bcNext' : '#bcPrev')?.focus(); };
    box.querySelector('#bcPrev')?.addEventListener('click', () => flip(-1));
    box.querySelector('#bcNext')?.addEventListener('click', () => flip(1));
    if (had) q('#' + had)?.focus();
  }

  function renderAccounts() {
    const box = q('#bcAccounts');
    const sel = new Set(bc.campaign.accounts);
    const st = new Map(bc.accounts.map((a) => [a.id, a]));
    const focusId = document.activeElement?.closest?.('#bcAccounts') ? document.activeElement.value : null;
    box.innerHTML = '';
    if (!snap?.accounts.length) { box.innerHTML = '<p class="empty">Сначала добавьте аккаунты.</p>'; return; }
    for (const a of snap.accounts) {
      const s = st.get(a.id);
      let info = '';
      if (s) {
        info = `за час ${s.sent_hour}, за сутки ${s.sent_day}`;
        if (s.cooldown) info += ` · отдыхает ещё ${human(s.cooldown)}`;
        else if (s.off) info += ` · выключен: ${s.off}`;
        else if (live() && s.next_in) info += ` · следующее через ${human(s.next_in)}`;
      }
      const row = document.createElement('label');
      row.className = 'row sw';
      row.innerHTML = `<span><b></b><small></small></span><input type="checkbox"><i></i>`;
      row.querySelector('b').textContent = a.name;
      row.querySelector('small').textContent = info || 'не участвует';
      const cb = row.querySelector('input');
      cb.value = a.id;
      cb.checked = sel.has(a.id);
      cb.disabled = live();
      cb.addEventListener('change', save);
      box.appendChild(row);
      if (focusId === a.id) cb.focus();
    }
  }

  function renderTable() {
    const rs = bc.campaign.recipients;
    const done = rs.filter((r) => r.status !== 'pending').sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 30);
    const next = rs.filter((r) => r.status === 'pending').slice(0, 5);
    if (!rs.length) { q('#bcTable').innerHTML = '<p class="empty">Список пуст.</p>'; return; }
    const row = (r) => `<tr class="st-${r.status}${bc.current === r.phone ? ' now' : ''}"><td>${esc(r.phone)}</td><td>${esc(r.name)}</td><td>${bc.current === r.phone ? 'отправляется…' : STATUS[r.status]}</td><td>${r.account ? esc(accName(r.account)) : ''}</td><td>${time(r.at)}</td><td>${esc(r.note)}</td></tr>`;
    q('#bcTable').innerHTML = `<table><thead><tr><th>Номер</th><th>Имя</th><th>Статус</th><th>Аккаунт</th><th>Время</th><th>Примечание</th></tr></thead><tbody>${done.map(row).join('')}${next.length ? `<tr class="sep"><td colspan="6">Дальше в очереди</td></tr>` + next.map(row).join('') : ''}</tbody></table>`;
  }

  function renderAll() {
    if (!bc) return;
    const c = bc.campaign;
    const count = (s) => c.recipients.filter((r) => r.status === s).length;
    const n = { pending: count('pending'), sent: count('sent'), not_found: count('not_found'), failed: count('failed'), unknown: count('unknown') };
    q('#bcCounts').innerHTML = `В списке ${c.recipients.length}: в очереди <b>${n.pending}</b>, отправлено <b>${n.sent}</b>, нет в Max <b>${n.not_found}</b>, не отправлено <b>${n.failed}</b>${n.unknown ? `, проверить вручную <b>${n.unknown}</b>` : ''}. Всего номеров, которым уже писали: ${bc.history}.`;
    q('#bcNotFound').hidden = !n.not_found;
    q('#bcNotFound').textContent = `Нет в Max → .txt (${n.not_found})`;
    const done = c.recipients.length - n.pending;
    q('#bcProgress').hidden = !c.recipients.length;
    q('#bcProgress i').style.width = c.recipients.length ? `${Math.round((done / c.recipients.length) * 100)}%` : '0';
    q('#bcLimitsSum').textContent = `пауза ${human(c.limits.pause_min_s)}–${human(c.limits.pause_max_s)} · до ${c.limits.per_hour} в час · до ${c.limits.per_day} в сутки · пробная партия ${c.limits.trial}`;
    let status = PHASE[c.phase] || '';
    if (c.phase === 'trial') status = `Идёт пробная партия: осталось ${c.trial_left}.`;
    if (c.stop_reason && c.phase === 'paused') status += ' ' + c.stop_reason;
    if (live() && bc.doing) status += ' ' + bc.doing;
    q('#bcStatus').textContent = status;
    q('#bcStatus').classList.toggle('warn', c.phase === 'paused' && !!c.stop_reason && c.stop_reason !== 'Остановлено вами.');
    q('#bcTrial').hidden = live();
    q('#bcTrial').textContent = `Пробная партия (${c.limits.trial})`;
    q('#bcRun').hidden = live() || c.phase === 'draft';
    q('#bcStop').hidden = !live();
    for (const id of ['#bcList', '#bcText', '#bcAdd', '#bcFile', '#bcAttFile', '#bcNew', '#bcDropPending', '#bcPmin', '#bcPmax', '#bcHour', '#bcDay', '#bcTrialN', '#bcErr', '#bcPhotos']) q(id).disabled = live();
    q('.bc-file').setAttribute('aria-disabled', String(live()));
    if (!editing && document.activeElement !== q('#bcText')) q('#bcText').value = c.variants.join('\n---\n');
    const L = c.limits;
    const setNum = (id, v) => { if (document.activeElement !== q(id)) q(id).value = v; };
    setNum('#bcPmin', +(L.pause_min_s / 60).toFixed(1)); setNum('#bcPmax', +(L.pause_max_s / 60).toFixed(1)); setNum('#bcHour', L.per_hour);
    setNum('#bcDay', L.per_day); setNum('#bcTrialN', L.trial); setNum('#bcErr', L.stop_errors);
    if (document.activeElement !== q('#bcPhotos')) q('#bcPhotos').value = String(L.photos ?? 1);
    renderAccounts();
    renderTable();
    renderAtts();
    renderPreview();
  }

  async function addList(text) {
    try {
      const r = await invoke('bc_import', { text });
      let msg = `Добавлено: ${r.added}.`;
      if (r.duplicates) msg += ` Повторы в списке пропущены: ${r.duplicates}.`;
      if (r.already_sent) msg += ` Им уже писали раньше, пропущены: ${r.already_sent}.`;
      if (r.invalid.length) msg += ` Не похожи на номер: ${r.invalid.length} (например «${r.invalid[0]}»).`;
      if (r.too_many) msg += ` Не влезли (больше 5000): ${r.too_many}.`;
      toast(msg, { error: !r.added });
      if (r.added) q('#bcList').value = '';
    } catch (e) { fail(e); }
  }

  q('#bcAdd').addEventListener('click', () => { const t = q('#bcList').value; if (t.trim()) addList(t); });
  q('#bcFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) { fail('Файл больше 2 МБ.'); return; }
    const buf = await f.arrayBuffer();
    let text = new TextDecoder('utf-8').decode(buf);
    // Excel in Russian Windows saves CSV in Windows-1251.
    if (text.includes('�')) text = new TextDecoder('windows-1251').decode(buf);
    addList(text);
  });
  // Formatted text pasted from Word, Google Docs, Telegram or a browser:
  // turn bold/italic/strike into the same ** __ ~~ marks the text uses.
  function htmlToMarks(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const runs = []; // [text, b, i, s]
    const BLOCK = /^(P|DIV|LI|H[1-6]|TR|BLOCKQUOTE|PRE|UL|OL|TABLE|SECTION|ARTICLE)$/;
    const nl = () => { const l = runs[runs.length - 1]; if (l && !l[0].endsWith('\n')) runs.push(['\n', 0, 0, 0]); };
    const walk = (n, b, i, s) => {
      if (n.nodeType === 3) { const t = n.nodeValue.replace(/[\r\n]+/g, ' '); if (t) runs.push([t, b, i, s]); return; }
      if (n.nodeType !== 1) return;
      const tag = n.tagName;
      if (/^(STYLE|SCRIPT|HEAD|TITLE|META)$/.test(tag)) return;
      if (tag === 'BR') { runs.push(['\n', 0, 0, 0]); return; }
      const st = n.style || {};
      const w = st.fontWeight;
      if (tag === 'B' || tag === 'STRONG' || /^H[1-6]$/.test(tag)) b = 1;
      if (w) b = (w === 'bold' || w === 'bolder' || +w >= 600) ? 1 : 0;
      if (tag === 'I' || tag === 'EM') i = 1;
      if (st.fontStyle) i = st.fontStyle === 'italic' || st.fontStyle === 'oblique' ? 1 : 0;
      if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') s = 1;
      const deco = (st.textDecoration || '') + ' ' + (st.textDecorationLine || '');
      if (deco.includes('line-through')) s = 1;
      const block = BLOCK.test(tag);
      if (block) nl();
      for (const c of n.childNodes) walk(c, b, i, s);
      if (block) nl();
    };
    walk(doc.body, 0, 0, 0);
    // Join into lines, then mark each run inside its line, spaces kept outside.
    let out = '';
    let any = false;
    for (const [t, b, i, s] of runs) {
      const parts = t.split('\n');
      parts.forEach((p, k) => {
        if (k) out += '\n';
        const m = /^(\s*)(.*?)(\s*)$/s.exec(p);
        if (!m[2] || !(b || i || s)) { out += p; return; }
        any = true;
        const open = (b ? '**' : '') + (i ? '__' : '') + (s ? '~~' : '');
        const close = (s ? '~~' : '') + (i ? '__' : '') + (b ? '**' : '');
        out += m[1] + open + m[2] + close + m[3];
      });
    }
    // Adjacent runs with the same style: "**a****b**" → "**ab**".
    out = out.replace(/\*\*\*\*/g, '').replace(/____/g, '').replace(/~~~~/g, '');
    out = out.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
    return any ? out : null;
  }
  q('#bcText').addEventListener('paste', (e) => {
    const html = e.clipboardData?.getData('text/html');
    if (!html || live()) return;
    const text = htmlToMarks(html);
    if (text == null) return; // nothing formatted: the usual paste
    e.preventDefault();
    // insertText keeps Ctrl+Z working and fires 'input'.
    if (!document.execCommand('insertText', false, text)) {
      const t = e.target, a = t.selectionStart, b = t.selectionEnd;
      t.value = t.value.slice(0, a) + text + t.value.slice(b);
      t.selectionStart = t.selectionEnd = a + text.length;
      t.dispatchEvent(new Event('input'));
    }
  });
  q('#bcText').addEventListener('input', () => { editing = true; renderPreview(); renderAtts(); save(); });
  q('#bcAttFile').addEventListener('change', (e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) addFiles(fs); });
  // Files dropped on the text card.
  const textCard = q('#bcText').closest('.card');
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  textCard.addEventListener('dragover', (e) => { if (!hasFiles(e) || live()) return; e.preventDefault(); textCard.classList.add('drop'); });
  textCard.addEventListener('dragleave', (e) => { if (!textCard.contains(e.relatedTarget)) textCard.classList.remove('drop'); });
  textCard.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); textCard.classList.remove('drop'); if (!live()) addFiles([...e.dataTransfer.files]); });
  document.querySelectorAll('.bc-grid input').forEach((i) => i.addEventListener('change', save));
  q('#bcPhotos').addEventListener('change', () => { bc.campaign.limits.photos = Number(q('#bcPhotos').value); renderAtts(); renderPreview(); save(); });

  q('#bcTrial').addEventListener('click', async () => {
    await invoke('bc_configure', { text: q('#bcText').value, accounts: chosen(), limits: limits() }).catch(fail);
    invoke('bc_start', { trial: true }).catch(fail);
  });
  q('#bcRun').addEventListener('click', async () => {
    if (bc.campaign.phase === 'paused' && bc.campaign.stop_reason && bc.campaign.stop_reason !== 'Остановлено вами.'
      && !confirm(`Рассылка остановилась сама: ${bc.campaign.stop_reason}\n\nТочно продолжить?`)) return;
    await invoke('bc_configure', { text: q('#bcText').value, accounts: chosen(), limits: limits() }).catch(fail);
    invoke('bc_start', { trial: false }).catch(fail);
  });
  q('#bcStop').addEventListener('click', () => invoke('bc_stop').catch(fail));
  q('#bcNotFound').addEventListener('click', () => invoke('bc_not_found_txt').then((p) => toast('Сохранено: ' + p + '. Загрузите файл в рассылку Hivogram через «Из файла…».')).catch(fail));
  q('#bcReport').addEventListener('click', () => invoke('bc_report').then((p) => toast('Отчёт сохранён: ' + p)).catch(fail));
  q('#bcNew').addEventListener('click', () => {
    if (bc.campaign.recipients.length && !confirm('Очистить список и начать новую рассылку? Текст и аккаунты останутся, номера, которым уже писали, по-прежнему будут пропускаться.')) return;
    invoke('bc_clear', { pendingOnly: false }).catch(fail);
  });
  q('#bcDropPending').addEventListener('click', () => invoke('bc_clear', { pendingOnly: true }).catch(fail));

  // The rail's «Рассылка» opens this page with only the broadcast; the gear — the settings without it.
  function mode(st) {
    const only = !!(st && st.panel_open && st.panel_broadcast);
    if (document.body.classList.contains('only-bc') === only) return;
    document.body.classList.toggle('only-bc', only);
    q('.head h1').textContent = only ? 'Рассылка по базе' : 'Настройки';
    document.title = (only ? 'Рассылка по базе' : 'Настройки') + ' — Hivo Max';
    q('#page').scrollTop = 0;
  }
  listen('state', (e) => mode(e.payload));
  invoke('state_get').then(mode).catch(() => {});
  listen('broadcast', (e) => { bc = e.payload; renderAll(); });
  // account names / list changed
  listen('state', () => { if (bc) { renderAccounts(); renderTable(); } });
  invoke('bc_get').then((v) => { bc = v; renderAll(); }).catch(() => {});
  // countdowns
  setInterval(() => { if (live() && !document.hidden) invoke('bc_get').then((v) => { bc = v; renderAll(); }).catch(() => {}); }, 5000);
})();
