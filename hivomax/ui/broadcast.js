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
  // «с текстом 1», «с 1 и 2», «с любым».
  const goesText = (mine) => !mine.length ? 'с любым' : mine.length === 1 ? `с текстом ${mine[0] + 1}`
    : `с ${mine.slice(0, -1).map((v) => v + 1).join(', ')} и ${mine[mine.length - 1] + 1}`;
  let picking = null; // the tile whose «Все 1 2 …» chips are open
  function renderAtts() {
    const list = atts();
    const box = q('#bcAtts');
    const vs = variants(q('#bcText').value);
    const total = list.reduce((s, a) => s + a.size, 0);
    q('#bcAttN').textContent = `${list.length} из ${MAX_ATT}`;
    q('#bcAttSum').textContent = list.length
      ? `${list.length} ${plural(list.length, 'вложение', 'вложения', 'вложений')} · ${mb(total)}. Фото уйдут альбомом, текст в подписи. До ${PER_MSG} в сообщении.`
      : `Фото уйдут альбомом, текст в подписи. До ${PER_MSG} в сообщении, файл до 30 МБ.`;
    const focus = document.activeElement?.closest?.('#bcAtts') ? document.activeElement.dataset.f : null;
    if (picking && !list.some((a) => a.id === picking)) picking = null;
    box.innerHTML = list.map((a) => {
      const mine = vsOf(a);
      const n = Math.max(vs.length, ...mine.map((v) => v + 1));
      const off = live() ? ' disabled' : '';
      // Chips: «Все» or the numbers of the texts this file goes with; shown on a click on the label.
      let chips = '';
      if (picking === a.id) {
        chips = `<span class="bc-chips" role="group" aria-label="С какими текстами отправлять «${esc(a.name)}»"><button class="chip${mine.length ? '' : ' on'}" data-f="all-${esc(a.id)}" data-id="${esc(a.id)}" data-v="all" aria-pressed="${!mine.length}" title="С любым текстом"${off}>Все</button>`;
        for (let i = 0; i < Math.max(n, 1); i++) chips += `<button class="chip${mine.includes(i) ? ' on' : ''}${i >= vs.length ? ' gone' : ''}" data-f="v${i}-${esc(a.id)}" data-id="${esc(a.id)}" data-v="${i}" aria-pressed="${mine.includes(i)}" title="${i >= vs.length ? `Текста ${i + 1} больше нет` : `С текстом ${i + 1}`}"${off}>${i + 1}</button>`;
        chips += '</span>';
      }
      const bad = mine.some((v) => v >= vs.length);
      const kind = isMedia(a) ? 'фото' : 'документ';
      const t = thumb(a);
      const face = t
        ? `<span class="face">${t.url ? '' : hvIcon('image')}<img data-att="${esc(a.id)}" alt="" ${t.url ? `src="${t.url}"` : 'hidden'}></span>`
        : `<span class="face">${hvIcon(isMedia(a) ? 'image' : 'doc')}<i>${esc(ext(a.name))}</i><em>${esc(a.name)}</em></span>`;
      return `<div class="bc-att${bad ? ' bad' : ''}" role="listitem" title="${esc(a.name)}\n${kind} · ${mb(a.size)}">${face}
        <button class="rm" data-f="rm-${esc(a.id)}" data-id="${esc(a.id)}" aria-label="Убрать «${esc(a.name)}»"${off}>${hvIcon('close')}</button>
        <button class="goes${mine.length ? ' some' : ''}" data-f="goes-${esc(a.id)}" data-id="${esc(a.id)}" aria-expanded="${picking === a.id}" title="К каким текстам подходит: человеку уйдёт фото только из тех, что отмечены для его текста"${off}>${goesText(mine)}</button>${chips}</div>`;
    }).join('');
    box.hidden = !list.length;
    box.querySelectorAll('.goes').forEach((g) => g.addEventListener('click', (e) => {
      e.stopPropagation();
      picking = picking === g.dataset.id ? null : g.dataset.id;
      renderAtts();
      box.querySelector(`[data-f="goes-${g.dataset.id}"]`)?.focus();
    }));
    box.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', (e) => {
      e.stopPropagation();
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
  document.addEventListener('click', (e) => { if (picking && !e.target.closest?.('.bc-chips')) { picking = null; renderAtts(); } });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && picking) { e.stopPropagation(); const id = picking; picking = null; renderAtts(); q(`[data-f="goes-${id}"]`)?.focus(); } }, true);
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

  // The variant shown in the preview; «вариант 1 из 3» in the card title flips through them.
  let shownVariant = 0;
  const nowTime = () => new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  function renderPreview() {
    const vs = variants(q('#bcText').value);
    const box = q('#bcPreview');
    const n = q('#bcVarN');
    shownVariant = Math.min(shownVariant, Math.max(vs.length - 1, 0));
    n.textContent = vs.length ? `вариант ${shownVariant + 1} из ${vs.length}` : 'нет текста';
    n.disabled = vs.length < 2;
    if (!vs.length) { box.hidden = true; return; }
    const first = bc?.campaign.recipients.find((r) => r.status === 'pending');
    const name = first ? first.name : 'Анна';
    const who = first ? (name ? esc(name) + ' · ' : '') + esc(first.phone) : 'Анна · +7 999 000-10-01';
    box.hidden = false;
    // One possible message: the first photos of the variant's set (random when it is sent).
    const all = atts();
    const set = pool(all, shownVariant), k = perMsg(set.length);
    const media = set.slice(0, k), docs = docsOf(all, shownVariant).slice(0, PER_MSG - k);
    const pickNote = k && k < set.length ? ` · фото: ${k} ${plural(k, 'случайное', 'случайных', 'случайных')} из ${set.length}` : '';
    const mediaHtml = media.length ? `<div class="pics n${Math.min(media.length, 4)}">${media.slice(0, 4).map((a, i) => attFace(a, 'pf') .replace('</span>', i === 3 && media.length > 4 ? `<em>+${media.length - 4}</em></span>` : '</span>')).join('')}</div>` : '';
    const docsHtml = docs.map((a) => `<div class="pdoc">${attFace(a, 'df')}<span><b>${esc(a.name)}</b><small>${mb(a.size)}</small></span></div>`).join('');
    box.innerHTML = `<small>Так увидит ${who}${pickNote}</small><div class="msg${media.length ? ' has-pics' : ''}">${mediaHtml}${docsHtml}<div class="txt"></div><time>${nowTime()}</time></div>`;
    box.querySelector('.msg .txt').innerHTML = marked(render(vs[shownVariant], name));
  }
  q('#bcVarN').addEventListener('click', () => {
    const n = variants(q('#bcText').value).length;
    if (n > 1) { shownVariant = (shownVariant + 1) % n; renderPreview(); }
  });

  function renderAccounts() {
    const box = q('#bcAccounts');
    const sel = new Set(bc.campaign.accounts);
    const st = new Map(bc.accounts.map((a) => [a.id, a]));
    const focusId = document.activeElement?.closest?.('#bcAccounts') ? document.activeElement.value : null;
    box.innerHTML = '';
    q('#bcAccN').textContent = `${(snap?.accounts || []).filter((a) => sel.has(a.id)).length} из ${snap?.accounts.length || 0}`;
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
      row.innerHTML = `<em class="bc-ava"></em><span><b></b><small></small></span><input type="checkbox"><i></i>`;
      const ava = row.querySelector('.bc-ava');
      ava.textContent = hvInitials(a.name || '?');
      if (a.color) ava.style.setProperty('--c', a.color);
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
    const next = rs.filter((r) => r.status === 'pending').slice(0, 10);
    q('#bcDropPending').hidden = !next.length;
    if (!rs.length) { q('#bcTable').innerHTML = '<p class="empty">Пока пусто: добавьте людей в очередь.</p>'; return; }
    const today = new Date().toDateString();
    const short = (sec) => { if (!sec) return ''; const d = new Date(sec * 1000); return d.toDateString() === today ? d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : time(sec); };
    const row = (r) => {
      const now = bc.current === r.phone;
      const tip = [r.account ? 'Аккаунт: ' + accName(r.account) : '', r.note].filter(Boolean).join('\n');
      return `<tr${tip ? ` title="${esc(tip)}"` : ''}><td>${esc(r.name) || '—'}</td><td class="k">${esc(r.phone)}</td><td><span class="bc-st ${now ? 'now' : esc(r.status)}">${now ? 'отправляется…' : STATUS[r.status]}</span></td><td class="a">${r.account && r.status !== 'pending' ? esc(accName(r.account)) : ''}</td><td class="t">${short(r.at)}</td></tr>`;
    };
    // Sending now first, then the handled ones (newest first), then the queue.
    const sending = rs.filter((r) => bc.current === r.phone);
    q('#bcTable').innerHTML = `<table><tbody>${[...sending, ...done.filter((r) => bc.current !== r.phone), ...next.filter((r) => bc.current !== r.phone)].map(row).join('')}</tbody></table>`;
  }

  function renderAll() {
    if (!bc) return;
    const c = bc.campaign;
    const count = (s) => c.recipients.filter((r) => r.status === s).length;
    const n = { pending: count('pending'), sent: count('sent'), not_found: count('not_found'), failed: count('failed'), unknown: count('unknown') };
    const tiles = [[n.pending, 'в очереди', 'var(--color-control-off)'], [n.sent, 'отправлено', 'var(--bc-good)'], [n.not_found, 'нет в Max', 'var(--bc-warn)'], [n.failed + n.unknown, 'не отправлено', 'var(--bc-bad)']];
    const was = [...q('#bcTiles').querySelectorAll('.bc-tile b')].map((b) => b.textContent);
    q('#bcTiles').innerHTML = tiles.map(([v, l, c]) => `<div class="bc-tile" style="--c:${c}"><b>${v}</b><span>${l}</span></div>`).join('');
    // a counter that moved (sent, failed…) pops like a badge
    if (was.length) q('#bcTiles').querySelectorAll('.bc-tile b').forEach((b, i) => { if (was[i] !== b.textContent) hvPlay(b, 'badge'); });
    q('#bcTiles').title = `Всего номеров, которым уже писали: ${bc.history}${n.unknown ? `. Проверить вручную: ${n.unknown}` : ''}`;
    q('#bcListed').textContent = `${c.recipients.length} в списке`;
    q('#bcNotFound').hidden = !n.not_found;
    q('#bcNotFound .t').textContent = `Нет в Max → .txt (${n.not_found})`;
    // the header pill and the steps
    const state = q('#bcState');
    const stopped = c.phase === 'paused' && !!c.stop_reason && c.stop_reason !== 'Остановлено вами.';
    const stateWas = state.className.replace(' hv-m-badge', '');
    state.className = 'bc-state' + (live() ? ' live' : stopped ? ' stop' : ['trial_done', 'paused'].includes(c.phase) ? ' pause' : '');
    if (stateWas && stateWas !== state.className) hvPlay(state, 'badge'); // started, paused, stopped
    state.querySelector('span').textContent = c.phase === 'trial' ? 'Идёт пробная партия' : c.phase === 'running' ? 'Идёт рассылка'
      : stopped ? 'Остановлена' : c.phase === 'trial_done' || c.phase === 'paused' ? 'Пауза' : c.phase === 'done' ? 'Готово' : 'Не запущена';
    const steps = [c.recipients.length > 0, (editing ? variants(q('#bcText').value) : c.variants).length > 0, atts().length > 0, c.accounts.length > 0];
    document.querySelectorAll('#bcSteps li').forEach((li, i) => li.classList.toggle('on', steps[i]));
    const pause = c.limits.pause_max_s < 3600 ? `пауза ${Math.round(c.limits.pause_min_s / 60)}–${Math.round(c.limits.pause_max_s / 60)} мин` : `пауза ${human(c.limits.pause_min_s)}–${human(c.limits.pause_max_s)}`;
    q('#bcLimitsSum').innerHTML = [pause, `${c.limits.per_hour} в час`, `${c.limits.per_day} в сутки`, `пробная ${c.limits.trial}`].map((t) => `<span>${esc(t)}</span>`).join('');
    let status = PHASE[c.phase] || '';
    if (c.phase === 'trial') status = `Идёт пробная партия: осталось ${c.trial_left}.`;
    if (c.stop_reason && c.phase === 'paused') status += ' ' + c.stop_reason;
    if (live() && bc.doing) status += ' ' + bc.doing;
    // «Не запущена» is in the header pill; the line is for a run, a pause and a stop.
    q('#bcStatus').textContent = c.phase === 'draft' ? '' : status;
    q('#bcStatus').classList.toggle('warn', c.phase === 'paused' && !!c.stop_reason && c.stop_reason !== 'Остановлено вами.');
    q('#bcTrial').hidden = live();
    q('#bcTrial .t').textContent = `Пробная партия · ${c.limits.trial}`;
    q('#bcRun').hidden = live() || c.phase === 'draft';
    q('#bcStop').hidden = !live();
    document.querySelectorAll('.bc-tools button').forEach((b) => { b.disabled = live(); });
    for (const id of ['#bcList', '#bcText', '#bcAdd', '#bcFile', '#bcAttFile', '#bcNew', '#bcDropPending', '#bcPmin', '#bcPmax', '#bcHour', '#bcDay', '#bcTrialN', '#bcErr', '#bcPhotos']) { const el = q(id); el.disabled = live(); }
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
    renderPeople();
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
      if (!r.added) hvPlay(q('#bcList'), 'shake'); // nothing in it looked like a number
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
  // «По статусу» (only where chats have phone numbers): the people of the own chats with a status or a label.
  // A chip shows one status or label; people are ticked one by one or all at once and go into the same queue.
  const ppl = q('#bcPeople') && { data: null, f: 'all', q: '', picked: new Set(), chosen: false };
  const ROWS = 300; // drawn at once; «Отметить всех» takes everyone found
  function setSource(src) {
    for (const t of document.querySelectorAll('#bcSrc [role=tab]')) { const on = t.dataset.src === src; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; }
    q('#bcNums').hidden = src !== 'nums';
    q('#bcPeople').hidden = src !== 'people';
    q(src === 'nums' ? '#bcNums .bc-line' : '#bcPeople .bc-line').append(q('#bcNew'));
  }
  const inFilter = (p, f) => f === 'all' || (f.startsWith('s:') ? p.status === f.slice(2) : p.labels.includes(f.slice(2)));
  // why this person cannot be added, if so
  const taken = (p) => {
    const r = bc?.campaign.recipients.find((x) => x.phone === p.phone);
    return r ? (r.status === 'pending' ? 'уже в очереди' : STATUS[r.status]) : p.sent ? 'уже писали' : '';
  };
  const foundPeople = () => {
    const text = ppl.q.trim().toLowerCase(), digits = text.replace(/\D/g, '');
    return ppl.data.people.filter((p) => inFilter(p, ppl.f) && (!text || p.name.toLowerCase().includes(text) || (digits && p.phone.includes(digits))));
  };
  const freePhones = (list) => [...new Set(list.filter((p) => !taken(p)).map((p) => p.phone))];
  function renderPeople() {
    if (!ppl?.data) return;
    const { statuses, labels, people, no_number: lost } = ppl.data;
    const free = new Set(freePhones(people));
    ppl.picked.forEach((p) => { if (!free.has(p)) ppl.picked.delete(p); });
    const none = !people.length && !lost; // «lost» have a status, only their number is not known yet
    q('#bcPplNone').hidden = !none;
    q('#bcPplBox').hidden = !people.length;
    q('#bcPplLost').hidden = !lost;
    q('#bcPplLost span:last-child').textContent = `Без номера телефона: ${lost}. Откройте ${lost === 1 ? 'этот чат' : 'эти чаты'} в аккаунте, и номер появится здесь.`;
    // every status of the user has its chip, also an empty one: the set is the one they know from the chats
    const chips = [['all', 'Все', '']].concat(statuses.map((x) => ['s:' + x.id, x.name, x.color]),
      [...new Set(people.flatMap((p) => p.labels))].sort().map((l) => ['l:' + l, '# ' + l, labels[l] || '#546e7a']));
    if (!chips.some((c) => c[0] === ppl.f)) ppl.f = 'all';
    const focus = document.activeElement?.closest?.('#bcPplChips')?.contains(document.activeElement) ? document.activeElement.dataset.f : null;
    q('#bcPplChips').innerHTML = chips.map(([f, name, color]) => {
      const n = people.filter((p) => inFilter(p, f)).length;
      return `<button type="button" class="bc-fchip${n ? '' : ' zero'}" data-f="${esc(f)}" aria-pressed="${f === ppl.f}"${color ? ` style="--c:${esc(color)}"` : ''}>${f.startsWith('s:') ? '<i></i>' : ''}${esc(name)} <b>${n}</b></button>`;
    }).join('');
    if (focus) [...q('#bcPplChips').children].find((c) => c.dataset.f === focus)?.focus();
    const list = foundPeople();
    const st = new Map(statuses.map((x) => [x.id, x]));
    const off = live() ? ' disabled' : '';
    q('#bcPplList').innerHTML = list.slice(0, ROWS).map((p) => {
      const why = taken(p), s = st.get(p.status);
      const tags = (s ? `<em class="st" style="--c:${esc(s.color)}">${esc(s.name)}</em>` : '') + p.labels.slice(0, 1).map((l) => `<em style="--c:${esc(labels[l] || '#546e7a')}">${esc(l)}</em>`).join('') + (p.labels.length > 1 ? `<em>+${p.labels.length - 1}</em>` : '');
      return `<label class="bc-person${why ? ' off' : ''}"><input type="checkbox" value="${esc(p.phone)}"${ppl.picked.has(p.phone) ? ' checked' : ''}${why ? ' disabled' : off}><span><b>${esc(p.name || p.phone)}</b><small>${[why, p.name ? p.phone : '', accName(p.account)].filter(Boolean).map(esc).join(' · ')}</small></span><span class="bc-tags">${tags}</span></label>`;
    }).join('') + (list.length > ROWS ? `<p class="empty">И ещё ${list.length - ROWS}. Найдите по имени или отметьте всех.</p>` : '')
      || `<p class="empty">${ppl.q.trim() ? 'Никого не нашлось' : 'С этим статусом чатов пока нет'}</p>`;
    countPeople();
  }
  function countPeople() {
    const free = freePhones(foundPeople()), n = ppl.picked.size, on = free.filter((p) => ppl.picked.has(p)).length;
    q('#bcPplN').textContent = n ? `Выбрано ${n}` : 'Отметьте, кому написать';
    const all = q('#bcPplAll');
    all.hidden = !free.length;
    all.disabled = live();
    all.dataset.off = on === free.length ? '1' : '';
    all.textContent = on === free.length ? 'Снять отметки' : `Отметить всех (${free.length})`;
    q('#bcPplAdd').disabled = !n || live();
    q('#bcPplAdd .t').textContent = n ? `В очередь (${n})` : 'В очередь';
  }
  function loadPeople() {
    if (!ppl) return Promise.resolve();
    return invoke('bc_chat_people').then((v) => {
      ppl.data = v;
      // the page opens with the statuses, also when no chat has one yet: otherwise nothing shows that they exist
      if (!ppl.chosen) setSource('people');
      ppl.chosen = true;
      renderPeople();
    }).catch(() => {});
  }
  if (ppl) {
    const tabs = [...document.querySelectorAll('#bcSrc [role=tab]')];
    tabs.forEach((t) => {
      t.addEventListener('click', () => { ppl.chosen = true; setSource(t.dataset.src); if (t.dataset.src === 'people') loadPeople(); });
      t.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { const o = tabs.find((x) => x !== t); o.click(); o.focus(); } });
    });
    q('#bcPplChips').addEventListener('click', (e) => { const c = e.target.closest('[data-f]'); if (c) { ppl.f = c.dataset.f; renderPeople(); q('#bcPplList').scrollTop = 0; } });
    q('#bcPplQ').addEventListener('input', (e) => { ppl.q = e.target.value; renderPeople(); });
    q('#bcPplList').addEventListener('change', (e) => {
      const { value, checked } = e.target;
      if (checked) ppl.picked.add(value); else ppl.picked.delete(value);
      // the same person in two accounts is one tick
      q('#bcPplList').querySelectorAll('input').forEach((i) => { if (i.value === value) i.checked = checked; });
      countPeople();
    });
    q('#bcPplAll').addEventListener('click', (e) => {
      const off = !!e.currentTarget.dataset.off;
      freePhones(foundPeople()).forEach((p) => { if (off) ppl.picked.delete(p); else ppl.picked.add(p); });
      renderPeople();
    });
    q('#bcPplAdd').addEventListener('click', () => {
      const names = new Map(ppl.data.people.map((p) => [p.phone, p.name]));
      addList([...ppl.picked].map((p) => `${p};${names.get(p) || ''}`).join('\n')).then(loadPeople);
    });
    // statuses are set in the accounts' chats, in the same window
    addEventListener('focus', loadPeople);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) loadPeople(); });
    loadPeople();
  }
  // «Шаблон»: a saved template (Настройки → Шаблоны, the same as the quick replies in chats) goes into the
  // text; the text in the field can be kept as a new template
  const tools = q('.bc-tools');
  if (tools && !q('#bcTpl')) {
    const tb = document.createElement('button');
    tb.className = 'bc-chip'; tb.id = 'bcTpl'; tb.type = 'button';
    tb.title = 'Вставить сохранённый шаблон или сохранить этот текст как шаблон';
    tb.innerHTML = '<span class="ic">' + hvIcon('bolt') + '</span>шаблон';
    tools.append(tb);
    tb.addEventListener('click', async () => {
      let list = [];
      try { list = (await invoke('tpl_get')) || []; } catch (e) { list = []; }
      const cur = q('#bcText').value.trim();
      const box = document.createElement('div');
      box.innerHTML = '<div class="hv-pick"></div>' + (cur ? '<div class="hv-pick-bar"><span></span><button type="button" class="hv-link">Сохранить текст как шаблон</button></div>' : '');
      let chosen = null;
      list.forEach((t) => {
        const b = document.createElement('button'); b.className = 'hv-pick-row'; b.value = 'yes';
        b.innerHTML = '<b></b><small></small>'; b.querySelector('b').textContent = t.title || 'Без названия'; b.querySelector('small').textContent = t.text;
        b.addEventListener('click', () => { chosen = t; });
        box.querySelector('.hv-pick').append(b);
      });
      const saveBtn = box.querySelector('.hv-link');
      if (saveBtn) saveBtn.addEventListener('click', async () => {
        try {
          await invoke('tpl_set', { list: list.concat({ title: cur.split('\n')[0].slice(0, 30), text: cur }) });
          saveBtn.disabled = true; saveBtn.textContent = 'Сохранено'; toast('Шаблон сохранён');
        } catch (e) { fail(e); }
      });
      const ok = await hvDialog({ title: 'Шаблоны', text: list.length ? 'Выберите шаблон: он заменит текст рассылки.' : 'Шаблонов пока нет. Сохраните этот текст или добавьте шаблоны в Настройках.', ok: null, cancel: 'Закрыть', body: box });
      if (ok && chosen) { const ta = q('#bcText'); ta.value = chosen.text; ta.dispatchEvent(new Event('input')); ta.focus(); }
    });
  }
  // {имя}, Ж, К, З: put the marks around the selection (or the cursor between them).
  const textArea = q('#bcText');
  const typeIn = (before, after = '') => {
    textArea.focus();
    const a = textArea.selectionStart, b = textArea.selectionEnd;
    const sel = textArea.value.slice(a, b);
    if (!document.execCommand('insertText', false, before + sel + after)) {
      textArea.value = textArea.value.slice(0, a) + before + sel + after + textArea.value.slice(b);
      textArea.dispatchEvent(new Event('input'));
    }
    if (!sel && after) textArea.selectionStart = textArea.selectionEnd = a + before.length;
  };
  document.querySelectorAll('.bc-tools [data-ins]').forEach((b) => b.addEventListener('click', () => typeIn(b.dataset.ins)));
  document.querySelectorAll('.bc-tools [data-wrap]').forEach((b) => b.addEventListener('click', () => typeIn(b.dataset.wrap, b.dataset.wrap)));
  q('#bcAddVar').addEventListener('click', () => {
    textArea.focus();
    textArea.selectionStart = textArea.selectionEnd = textArea.value.length;
    shownVariant = 1e9; // the new (last) variant is shown
    typeIn(textArea.value.trim() ? '\n---\n' : '');
  });
  const toggle = (btn, box) => btn.addEventListener('click', () => { const open = !hvIsShown(box); hvToggle(box, open); btn.setAttribute('aria-expanded', String(open)); });
  toggle(q('#bcMore'), q('#bcMoreText'));
  toggle(q('#bcFormat'), q('#bcFormatText'));
  document.querySelectorAll('#bcSteps [data-go]').forEach((b) => b.addEventListener('click', () => {
    const card = document.getElementById(b.dataset.go);
    card.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    card.classList.add('focus');
    setTimeout(() => card.classList.remove('focus'), 900);
  }));
  q('#bcText').addEventListener('input', () => { editing = true; renderPreview(); renderAtts(); save(); });
  q('#bcAttFile').addEventListener('change', (e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) addFiles(fs); });
  // Files dropped on the text card.
  const textCard = q('#bcAtts').closest('.card');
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
      && !(await hvDialog({ title: 'Продолжить рассылку?', text: `Она остановилась сама: ${bc.campaign.stop_reason}`, ok: 'Продолжить' }))) return;
    await invoke('bc_configure', { text: q('#bcText').value, accounts: chosen(), limits: limits() }).catch(fail);
    invoke('bc_start', { trial: false }).catch(fail);
  });
  q('#bcStop').addEventListener('click', () => invoke('bc_stop').catch(fail));
  q('#bcNotFound').addEventListener('click', () => invoke('bc_not_found_txt').then((p) => toast('Сохранено: ' + p + '. Загрузите файл в рассылку Hivogram через «Из файла…».')).catch(fail));
  q('#bcReport').addEventListener('click', () => invoke('bc_report').then((p) => toast('Отчёт сохранён: ' + p)).catch(fail));
  q('#bcNew').addEventListener('click', async () => {
    if (bc.campaign.recipients.length && !(await hvDialog({ title: 'Начать новую рассылку?', text: 'Список очистится. Текст и аккаунты останутся, номера, которым уже писали, по-прежнему будут пропускаться.', ok: 'Начать заново' }))) return;
    invoke('bc_clear', { pendingOnly: false }).catch(fail);
  });
  q('#bcDropPending').addEventListener('click', async () => {
    const n = bc.campaign.recipients.filter((r) => r.status === 'pending').length;
    if (n && !(await hvDialog({ title: 'Убрать из очереди всех, кому ещё не писали?', text: `Номеров: ${n}. Вернуть их можно, только загрузив базу снова.`, ok: 'Убрать', danger: true }))) return;
    invoke('bc_clear', { pendingOnly: true }).catch(fail);
  });

  listen('broadcast', (e) => { bc = e.payload; renderAll(); });
  // account names / list changed
  listen('state', () => { if (bc) { renderAccounts(); renderTable(); } });
  invoke('bc_get').then((v) => { bc = v; renderAll(); }).catch(() => {});
  // countdowns
  setInterval(() => { if (live() && !document.hidden) invoke('bc_get').then((v) => { bc = v; renderAll(); }).catch(() => {}); }, 5000);
})();
