// Свой номер в списке аккаунтов (Настройки): what the account's Max page told (src/phone.js). A press copies it.
// Shared by Windows and Android; Max only (Hivo WA has no such line), called by renderAccounts in settings.js.
const hvPhone = (p) => { // hivomax-ios/public/_hv/a/shell.js shows it the same way
  const d = String(p || '').replace(/\D/g, '');
  return d && d.replace(/^7(\d{3})(\d{3})(\d\d)(\d\d)$/, '7 $1 $2-$3-$4').replace(/^/, '+');
};
function hvCopy(text) {
  const was = document.activeElement;
  const t = document.createElement('textarea');
  t.value = text; t.readOnly = true; t.style.cssText = 'position:fixed;top:0;opacity:0';
  document.body.append(t);
  t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { /* told below */ }
  t.remove();
  if (was && was.isConnected) was.focus({ preventScroll: true });
  return ok;
}
function hvNumber(row, a) {
  let b = row.querySelector('.num');
  if (!b) {
    b = document.createElement('button');
    b.type = 'button';
    b.className = 'num';
    b.addEventListener('click', () => toast(hvCopy(b.textContent) ? 'Номер скопирован' : 'Не удалось скопировать номер'));
    row.querySelector('.mid').append(b);
  }
  const text = hvPhone(a.phone);
  b.disabled = !text;
  b.textContent = text || 'Номер появится, когда аккаунт загрузится';
  b.title = text ? 'Скопировать номер' : '';
  if (text) b.setAttribute('aria-label', `Номер ${text}, скопировать`); else b.removeAttribute('aria-label');
}
