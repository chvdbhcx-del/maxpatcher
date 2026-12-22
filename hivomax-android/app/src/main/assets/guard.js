// What a Max page may touch on this phone. Runs in every frame of a Max page before the page's own code
// (WebViewCompat.addDocumentStartJavaScript, see Guard.kt). The Android port of hivomax/src/guard.rs.
//
// - No File System Access API: the page never gets a handle to a file or folder.
// - No folder uploads. Files reach the page only one by one, when the user picks them in the system
//   picker (the app has no storage permission at all). In the strict mode (FILES_OFF) not even that.
// - Microphone / camera follow the account's choice (Settings → «Звонки и микрофон»).
// - Blob URLs live a little longer, so that a file Max hands to the download manager can still be read.
(() => {
  'use strict';
  if (window.__hvGuard) return;
  const FILES_OFF = __FILES_OFF__;
  let MEDIA = __MEDIA__;
  const lock = (obj, key, value) => {
    try { Object.defineProperty(obj, key, { value, writable: false, configurable: false }); } catch (_) {}
  };
  lock(window, '__hvGuard', true);
  lock(window, '__hvMedia', (m) => { if (m && typeof m === 'object') MEDIA = m; });
  const post = (m) => { try { if (window.hivoMax) window.hivoMax.postMessage(JSON.stringify(m)); } catch (_) {} };
  // A report of labels.js that does not fit into the page title (the browser tells only its first 4096 characters):
  // it goes to the app as a message, as on Windows (guard.rs). False = put it into the title. The modules' own
  // scripts always use the title: the app reads it whole, straight from the page (AiEngine.eval and the others).
  lock(window, '__hvSay', (text) => {
    if (!window.hivoMax || !/^\u2063HV[MQ]:/.test(text) || String(text).length < 3500) return false;
    try { window.hivoMax.postMessage(JSON.stringify({ t: 'say', text: String(text) })); return true; } catch (_) { return false; }
  });

  // Max asks navigator.permissions before a call or a voice message and shows «Разрешите доступ к
  // микрофону в настройках браузера» unless the answer is «granted». Android WebView does not answer
  // these queries itself, so report the account's choice (the real prompt comes from Hivo Max).
  if (window.Permissions && Permissions.prototype.query) {
    const query = Permissions.prototype.query;
    const keyOf = (d) => { const n = d && d.name; return n === 'microphone' ? 'mic' : n === 'camera' ? 'camera' : null; };
    const status = (k) => {
      const t = new EventTarget();
      Object.defineProperty(t, 'state', { get() { const v = MEDIA[k]; return v === 'granted' || v === 'denied' ? v : 'prompt'; } });
      Object.defineProperty(t, 'name', { value: k === 'mic' ? 'microphone' : 'camera' });
      t.onchange = null;
      return t;
    };
    lock(Permissions.prototype, 'query', function (desc) {
      const k = keyOf(desc);
      if (!k) return query.apply(this, arguments);
      return Promise.resolve(status(k));
    });
  }

  // A device the page could not get although the account allows it: tell the app, it shows how to fix
  // it. Max's call code retries with other settings, so only a failure with no capture running a few
  // seconds later is reported; a later success takes the hint away.
  if (window.MediaDevices && MediaDevices.prototype.getUserMedia) {
    const gum = MediaDevices.prototype.getUserMedia;
    const live = { mic: new Set(), camera: new Set() };
    const wait = { mic: 0, camera: 0 };
    const shown = { mic: false, camera: false };
    const running = (d) => { for (const t of live[d]) { if (t.readyState === 'live') return true; live[d].delete(t); } return false; };
    Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { configurable: true, writable: true, value: function (c) {
      const dev = c && c.video ? 'camera' : 'mic';
      return gum.apply(this, arguments).then((s) => {
        try {
          for (const [d, tracks] of [['mic', s.getAudioTracks()], ['camera', s.getVideoTracks()]]) {
            if (!tracks.length) continue;
            tracks.forEach((t) => live[d].add(t));
            clearTimeout(wait[d]); wait[d] = 0;
            if (shown[d]) { shown[d] = false; post({ t: 'media-ok', d }); }
          }
        } catch (_) {}
        return s;
      }, (e) => {
        try {
          if (e && (e.name === 'NotAllowedError' || e.name === 'NotReadableError' || e.name === 'NotFoundError')) {
            clearTimeout(wait[dev]);
            wait[dev] = setTimeout(() => {
              wait[dev] = 0;
              if (running(dev)) return;
              shown[dev] = true;
              post({ t: 'media-error', d: dev, e: e.name });
            }, 4000);
          }
        } catch (_) {}
        throw e;
      });
    } });
  }

  // File System Access API: no handles to files or folders.
  for (const k of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker', 'chooseFileSystemEntries']) {
    lock(window, k, undefined);
  }
  if (window.DataTransferItem) {
    lock(DataTransferItem.prototype, 'getAsFileSystemHandle', undefined);
    const entry = DataTransferItem.prototype.webkitGetAsEntry;
    if (entry) {
      lock(DataTransferItem.prototype, 'webkitGetAsEntry', function () {
        const e = entry.call(this);
        return e && e.isDirectory ? null : e;
      });
    }
  }
  // No folder uploads.
  try {
    Object.defineProperty(HTMLInputElement.prototype, 'webkitdirectory', { get() { return false; }, set() {}, configurable: false });
  } catch (_) {}
  const setAttr = Element.prototype.setAttribute;
  lock(Element.prototype, 'setAttribute', function (name, value) {
    const n = String(name).toLowerCase();
    if (this instanceof HTMLInputElement && (n === 'webkitdirectory' || n === 'directory' || n === 'mozdirectory')) return;
    return setAttr.call(this, name, value);
  });

  // Downloads: a blob: URL is read by Hivo Max after the page hands it over, so keep it a while.
  if (window.URL && URL.revokeObjectURL) {
    const revoke = URL.revokeObjectURL;
    lock(URL, 'revokeObjectURL', function (u) { setTimeout(() => revoke.call(URL, u), 120000); });
  }

  if (!FILES_OFF) return;

  // Strict mode: no files at all.
  const isFile = (el) => el instanceof HTMLInputElement && String(el.type).toLowerCase() === 'file';
  const click = HTMLInputElement.prototype.click;
  lock(HTMLInputElement.prototype, 'click', function () {
    if (!isFile(this)) return click.call(this);
    post({ t: 'files-off' });
  });
  const showPicker = HTMLInputElement.prototype.showPicker;
  if (showPicker) {
    lock(HTMLInputElement.prototype, 'showPicker', function () { if (!isFile(this)) return showPicker.call(this); post({ t: 'files-off' }); });
  }
  const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  window.addEventListener('click', (e) => { if (isFile(e.target)) { stop(e); post({ t: 'files-off' }); } }, true);
  const hasFiles = (dt) => !!dt && Array.from(dt.types || []).includes('Files');
  for (const t of ['dragover', 'drop']) {
    window.addEventListener(t, (e) => { if (hasFiles(e.dataTransfer)) stop(e); }, true);
  }
  window.addEventListener('paste', (e) => { if (hasFiles(e.clipboardData)) stop(e); }, true);
})();
