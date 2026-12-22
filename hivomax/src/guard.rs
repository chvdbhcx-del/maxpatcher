//! What a Max page may touch on this computer.
//!
//! - No File System Access API (`showOpenFilePicker`, `showSaveFilePicker`, `showDirectoryPicker`,
//!   `getAsFileSystemHandle`): the page can never get a handle to a file or folder on disk, so it
//!   cannot read a folder, write back to a file or keep access between sessions.
//! - No folder uploads (`webkitdirectory`, dropped folders): a whole directory cannot be sent.
//! - Files reach the page only one at a time, when the user picks them in the system dialog,
//!   drags them in or pastes them. In the strict mode (`FilesMode::Off`) even that is blocked,
//!   the clipboard gives the page text only, and the one way left is the photos and documents the
//!   user attached to a broadcast in Hivo Max (broadcast.rs): the app itself hands their bytes to
//!   the page, which pastes them in script. A script-made paste or drop can only carry data the
//!   page already holds, so only the user's own (trusted) pastes and drops are stopped.
//! - Browser permissions that reach into the device are refused without asking: file system,
//!   fonts list, geolocation, sensors, MIDI, window management, automatic multiple downloads.
//!   Microphone, camera and screen sharing (calls) follow the account's choice (media.rs);
//!   notifications are allowed.
//! - Downloads go only to `Downloads\Hivo Max`, never to a path the page suggests.

use crate::media::{Access, Media};
use serde::{Deserialize, Serialize};
use tauri::webview::{PermissionKind, PermissionResponse};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FilesMode {
    /// Files only through the system file dialog, drag-and-drop or paste.
    #[default]
    Picker,
    /// No files at all: the page cannot open a file dialog and dropped / pasted files are ignored.
    Off,
}

const SCRIPT: &str = r#"(() => {
  'use strict';
  const FILES_OFF = __FILES_OFF__;
  const SCREEN_OFF = __SCREEN_OFF__;
  const lock = (obj, key, value) => {
    try { Object.defineProperty(obj, key, { value, writable: false, configurable: false }); } catch (_) {}
  };
  // A report of our own scripts that does not fit into the page title (the browser cuts it at
  // 4096 characters): it goes to the app as a message. False = put it into the title.
  const wv = window.chrome && window.chrome.webview;
  const tell = wv && wv.postMessage ? wv.postMessage.bind(wv) : null;
  lock(window, '__hvSay', (text) => {
    if (!tell || String(text).length < 3500) return false;
    try { tell('hivomax:say:' + text); return true; } catch (_) { return false; }
  });
  // Microphone / camera as the account allows them (media.rs). Max asks the browser through
  // navigator.permissions before a call or a voice message and shows «Разрешите доступ к
  // микрофону в настройках браузера» unless it is «granted»: report the account's choice.
  let MEDIA = __MEDIA__;
  lock(window, '__hvMedia', (m) => { if (m && typeof m === 'object') MEDIA = m; });
  const PS = window.PermissionStatus && Object.getOwnPropertyDescriptor(PermissionStatus.prototype, 'state');
  if (window.Permissions && Permissions.prototype.query && PS && PS.get) {
    const query = Permissions.prototype.query;
    const keyOf = (d) => { const n = d && d.name; return n === 'microphone' ? 'mic' : n === 'camera' ? 'camera' : null; };
    lock(Permissions.prototype, 'query', function (desc) {
      const p = query.apply(this, arguments);
      const k = keyOf(desc);
      if (!k) return p;
      return p.then((st) => {
        try {
          Object.defineProperty(st, 'state', { configurable: true, get() { const v = MEDIA[k]; return v === 'granted' || v === 'denied' ? v : PS.get.call(this); } });
        } catch (_) {}
        return st;
      });
    });
  }
  // A device the page could not get although Hivo Max allows it: tell the app, it shows how to
  // fix it. Max's call code tries again with other settings or another microphone (Krisp, a
  // headset) when the first try fails, so a failure is reported only if no capture of that kind
  // works within a few seconds and none is running; a later success takes the hint away.
  if (window.MediaDevices && MediaDevices.prototype.getUserMedia) {
    const gum = MediaDevices.prototype.getUserMedia;
    const post = (m) => { try { if (window.chrome && chrome.webview) chrome.webview.postMessage(m); } catch (_) {} };
    const live = { mic: new Set(), camera: new Set() };
    const wait = { mic: 0, camera: 0 };
    const shown = { mic: false, camera: false };
    const running = (d) => { for (const t of live[d]) { if (t.readyState === 'live') return true; live[d].delete(t); } return false; };
    // writable: Max's WebRTC adapter assigns its own wrapper on navigator.mediaDevices
    Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { configurable: true, writable: true, value: function (c) {
      const dev = c && c.video ? 'camera' : 'mic';
      return gum.apply(this, arguments).then((s) => {
        try {
          for (const [d, tracks] of [['mic', s.getAudioTracks()], ['camera', s.getVideoTracks()]]) {
            if (!tracks.length) continue;
            tracks.forEach((t) => live[d].add(t));
            clearTimeout(wait[d]); wait[d] = 0;
            if (shown[d]) { shown[d] = false; post('hivomax:media-ok:' + d); }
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
              post('hivomax:media-error:' + dev + ':' + e.name);
            }, 4000);
          }
        } catch (_) {}
        throw e;
      });
    } });
  }
  // File System Access API: no handles to files or folders on disk.
  for (const k of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker', 'chooseFileSystemEntries']) {
    lock(window, k, undefined);
  }
  if (window.DataTransferItem) {
    lock(DataTransferItem.prototype, 'getAsFileSystemHandle', undefined);
    const entry = DataTransferItem.prototype.webkitGetAsEntry;
    if (entry) {
      lock(DataTransferItem.prototype, 'webkitGetAsEntry', function () {
        const e = entry.call(this);
        return e && e.isDirectory ? null : e;   // no dropped folders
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
  // Screen sharing refused for this account (Settings → «Звонки и микрофон»).
  if (SCREEN_OFF && window.MediaDevices && MediaDevices.prototype.getDisplayMedia) {
    lock(MediaDevices.prototype, 'getDisplayMedia', function () {
      return Promise.reject(new DOMException('Показ экрана запрещён в настройках Hivo Max', 'NotAllowedError'));
    });
  }
  if (!FILES_OFF) return;

  // Strict mode: no files at all.
  const isFile = (el) => el instanceof HTMLInputElement && String(el.type).toLowerCase() === 'file';
  const click = HTMLInputElement.prototype.click;
  lock(HTMLInputElement.prototype, 'click', function () { if (!isFile(this)) return click.call(this); });
  const showPicker = HTMLInputElement.prototype.showPicker;
  if (showPicker) {
    lock(HTMLInputElement.prototype, 'showPicker', function () { if (!isFile(this)) return showPicker.call(this); });
  }
  const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  window.addEventListener('click', (e) => { if (isFile(e.target)) stop(e); }, true);
  const hasFiles = (dt) => !!dt && Array.from(dt.types || []).includes('Files');
  for (const t of ['dragover', 'drop']) {
    window.addEventListener(t, (e) => { if (e.isTrusted && hasFiles(e.dataTransfer)) stop(e); }, true);
  }
  window.addEventListener('paste', (e) => { if (e.isTrusted && hasFiles(e.clipboardData)) stop(e); }, true);
  // Max's own «Вставить» menu reads the clipboard through the async API: text only.
  if (window.Clipboard && Clipboard.prototype.read && window.ClipboardItem) {
    const read = Clipboard.prototype.read;
    lock(Clipboard.prototype, 'read', function () {
      return read.apply(this, arguments).then((items) => items.map((it) => {
        const t = it.types.filter((x) => x.startsWith('text/'));
        if (t.length === it.types.length) return it;
        if (!t.length) return null;
        const o = {};
        for (const x of t) o[x] = it.getType(x);
        return new ClipboardItem(o);
      }).filter(Boolean));
    });
  }
})();"#;

/// The script that runs in every frame of a Max page before the page's own code.
pub fn init_script(mode: FilesMode, media: &Media) -> String {
    let flag = |on: bool| if on { "true" } else { "false" };
    SCRIPT
        .replace("__FILES_OFF__", flag(mode == FilesMode::Off))
        .replace("__SCREEN_OFF__", flag(media.screen_blocked()))
        .replace("__MEDIA__", &crate::media::page_state(media))
}

pub fn permission(kind: PermissionKind, media: &Media) -> PermissionResponse {
    let by = |a: Access| match a {
        Access::Allow => PermissionResponse::Allow,
        Access::Block => PermissionResponse::Deny,
        Access::Ask => PermissionResponse::Default,
    };
    match kind {
        PermissionKind::FileSystemAccess
        | PermissionKind::LocalFonts
        | PermissionKind::Geolocation
        | PermissionKind::Sensors
        | PermissionKind::Midi
        | PermissionKind::WindowManagement
        | PermissionKind::AutomaticDownloads => PermissionResponse::Deny,
        PermissionKind::Notifications => PermissionResponse::Allow,
        // On Windows our own WebView2 handler answers these (media::win), with Hivo Max's
        // prompt and without saving anything in the profile; here they must stay untouched.
        PermissionKind::Microphone | PermissionKind::Camera if cfg!(windows) => {
            PermissionResponse::Default
        }
        PermissionKind::Microphone => by(media.mic),
        PermissionKind::Camera => by(media.camera),
        PermissionKind::DisplayCapture if media.screen_blocked() => PermissionResponse::Deny,
        // Screen sharing (WebView2's own picker), clipboard: asked as in a browser.
        _ => PermissionResponse::Default,
    }
}

/// A file name the page suggested, reduced to a safe plain name.
pub fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim();
    let cleaned: String = cleaned.chars().take(150).collect();
    if cleaned.is_empty() {
        "file".into()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names() {
        assert_eq!(safe_file_name("..\\..\\evil.exe"), "_.._evil.exe");
        assert_eq!(safe_file_name("photo.jpg"), "photo.jpg");
        assert_eq!(safe_file_name("..."), "file");
        assert_eq!(safe_file_name("a:b"), "a_b");
    }

    #[test]
    fn script_modes() {
        let m = Media::default();
        let blocked = Media {
            screen: Access::Block,
            ..m
        };
        assert!(init_script(FilesMode::Off, &m).contains("const FILES_OFF = true;"));
        assert!(init_script(FilesMode::Picker, &m).contains("const FILES_OFF = false;"));
        assert!(init_script(FilesMode::Picker, &blocked).contains("const SCREEN_OFF = true;"));
        assert!(init_script(FilesMode::Picker, &m).contains(r#"let MEDIA = {"mic":"granted""#));
        assert!(!init_script(FilesMode::Picker, &m).contains("__MEDIA__"));
        assert!(!init_script(FilesMode::Picker, &m).contains("__FILES"));
        // Strict mode stops the user's pastes, not the broadcast's own (script-made) one.
        assert!(
            init_script(FilesMode::Off, &m).contains("e.isTrusted && hasFiles(e.clipboardData)")
        );
    }

    #[test]
    fn media_permissions() {
        let mut m = Media::default();
        assert_eq!(
            permission(PermissionKind::Geolocation, &m),
            PermissionResponse::Deny
        );
        m.screen = Access::Block;
        assert_eq!(
            permission(PermissionKind::DisplayCapture, &m),
            PermissionResponse::Deny
        );
        m.mic = Access::Allow;
        let expect = if cfg!(windows) {
            PermissionResponse::Default
        } else {
            PermissionResponse::Allow
        };
        assert_eq!(permission(PermissionKind::Microphone, &m), expect);
    }
}
