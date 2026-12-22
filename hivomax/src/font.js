// Nunito, the Hivo family's font, for our own elements inside the messenger's page (labels.js,
// templates.js, repeat.js, photos.js). The page's rules may forbid loading a font from an address, so
// the app puts the file's bytes here and the font is made from them; nothing is requested. The page's
// own text is not touched: it never names this font.
(() => {
  if (window.top !== window || window.__hvFont || typeof FontFace === 'undefined') return;
  window.__hvFont = true;
  const add = () => {
    try {
      const bin = atob('__FONT__');
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const f = new FontFace('Nunito', bytes, { weight: '200 1000' });
      document.fonts.add(f);
      f.load().catch(() => {});
    } catch (e) { /* the system font stays */ }
  };
  // after the page's own start: it must not wait for this
  if (document.readyState === 'complete') add(); else addEventListener('load', add, { once: true });
})();
