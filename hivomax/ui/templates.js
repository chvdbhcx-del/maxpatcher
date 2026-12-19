// Шаблоны: the card in the settings (src/templates.js uses them in the Max pages).
(() => {
  let list = [];
  let editing = -1; // -1: none, list.length: a new one
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function paint() {
    const box = $('#tplList'); box.textContent = '';
    list.forEach((t, i) => {
      const el = document.createElement('div'); el.className = 'tpl-row'; el.setAttribute('role', 'listitem');
      el.innerHTML = `<span class="tpl-mid"><b>/${esc(t.title || 'без названия')}</b><small>${esc(t.text)}</small></span>
        <button class="ai-pp" data-a="edit" title="Изменить" aria-label="Изменить шаблон ${esc(t.title)}">${hvIcon('edit')}</button>
        <button class="ai-pp" data-a="rm" title="Удалить" aria-label="Удалить шаблон ${esc(t.title)}">${hvIcon('trash')}</button>`;
      el.querySelector('[data-a=edit]').addEventListener('click', () => edit(i));
      el.querySelector('[data-a=rm]').addEventListener('click', async () => {
        if (!(await hvDialog({ title: `Удалить шаблон «${t.title || t.text.slice(0, 30)}»?`, ok: 'Удалить', danger: true }))) return;
        save(list.filter((_, j) => j !== i));
      });
      el.dataset.k = t.title + '\n' + t.text;
      box.append(el);
    });
    hvNewRows(box, box.children, (el) => el.dataset.k); // a saved template rises in
    $('#tplNone').hidden = list.length > 0;
    hvToggle($('#tplForm'), editing >= 0, 200); // the form rises in and drops away (hv-m-rise)
    $('#tplAdd').hidden = editing >= 0;
  }
  function edit(i) {
    editing = i;
    const t = list[i] || { title: '', text: '' };
    $('#tplTitle').value = t.title; $('#tplText').value = t.text;
    paint();
    $('#tplTitle').focus();
  }
  async function save(next) {
    try { list = await invoke('tpl_set', { list: next }); editing = -1; paint(); } catch (e) { toast(String(e), { error: true }); }
  }
  $('#tplAdd').addEventListener('click', () => edit(list.length));
  $('#tplCancel').addEventListener('click', () => { editing = -1; paint(); });
  $('#tplSave').addEventListener('click', () => {
    const t = { title: $('#tplTitle').value.trim(), text: $('#tplText').value.trim() };
    if (!t.text) { toast('Напишите текст шаблона', { error: true }); hvPlay($('#tplText'), 'shake'); return; }
    const next = list.slice(); next[editing] = t; save(next);
  });
  invoke('tpl_get').then((l) => { list = l || []; paint(); }).catch(() => paint());
})();
