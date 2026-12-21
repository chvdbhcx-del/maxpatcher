// Скопировано из hivomax/ui/motion.js (HEAD, aad7770) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь.
// Hivo Max motion layer for the Max page (web.max.ru), desktop WebView2 and Android WebView.
//
// Max draws the chat itself, so this cannot change its components. What it does instead:
//  - watches what Max inserts and removes, and animates the parts that Max shows without
//    a transition of its own: menus, popovers, dialogs, sheets, snackbars, new messages,
//    stickers / emoji / GIFs, reactions, selection checkboxes, the opened chat;
//  - gives removed menus, dialogs and deleted messages a short exit (a ghost copy fades out
//    while the remaining messages slide into place);
//  - adds colour / background transitions to hover and selected states.
// Rules: whatever Max already animates is left to Max (an element that has an animation of
// its own a frame later keeps only that one); bulk changes (opening a chat, loading history,
// scrolling) are never animated; everything is off with the system's «reduce motion».
// Uses only `scale`, `translate` and `opacity` with implicit end values, so Max's own
// transforms and opacity are never overridden.
(() => {
  'use strict';
  // only on Max itself, top frame; the demo page (ui/demo.html) opts in for screenshots and tests
  const demo = !!window.__hvMotionDemo;
  if (window.__hvMotion) return;
  window.__hvMotion = true;

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const off = () => reduce.matches || document.hidden;
  const EASE = 'cubic-bezier(0.25, 1, 0.5, 1)';     // Hivo --ease-slide
  const EASE_OUT = 'cubic-bezier(0.4, 0, 1, 1)';    // leaving: accelerate away
  const mine = new WeakSet();
  const run = (el, frames, opts) => {
    try {
      const a = el.animate(frames, { easing: EASE, ...opts });
      mine.add(a);
      return a;
    } catch (_) { return null; }
  };
  const now = () => performance.now();

  // ---- hover / selected states: short colour transitions (zero specificity, Max's own win) ----
  const CSS = `@media (prefers-reduced-motion: no-preference) {
  :where(button, a, [role=button], [role=menuitem], [role=option], [role=tab], .cell, .item, .listItem, .dropdownItem,
    .actionsMenuItem, .tabItem, .reaction, .emojiButton, .menuButton, .selection, .shareAction) {
    transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease, box-shadow 150ms ease, opacity 150ms ease;
  }
}`;
  const addCss = () => {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } catch (_) {
      const s = document.createElement('style');
      s.textContent = CSS;
      (document.head || document.documentElement).append(s);
    }
  };
  addCss();

  // ---- what animates how ----
  const KINDS = {
    // menus, popovers, tooltips, pickers: grow from slightly smaller
    pop: ['.dropdown', '.actionsMenu', '.contextMenu', '.menuContainer', '.more-menu', '.popover-content', '.playbackRateMenu',
      '.playbackRatePopover', '.permissionTooltip', '.micTooltip', '.tooltip', '.tooltipText', '.stickersMenu', '.emojisMenu',
      '.mobilePickerMenu', '.picker', '.timePicker', '[role=menu]', '[role=listbox]', '[role=tooltip]'],
    // dialogs, sheets, banners: rise a little
    rise: ['.modal', '.confirmation', '.sheet', '.callsMobileSheet', '.callsSidebarDrawerContent', '.snackbar', '.alert',
      '.selectionHeader', '.pinnedMessage', '.callPanel', '.streamPanel', '.composerBarContainer > *', '.replySwipeHint',
      '.video-quality-panel', '[role=dialog]', '[role=alertdialog]'],
    // dimmed backgrounds and overlays: fade only
    fade: ['.backdrop', '.modalBackground', '.callsMobileSheetOverlay', '.callsSidebarDrawerOverlay', '.hold-overlay',
      '.stickyDateOverlay', '.confirm', '.emptySearch', '.searchResultsList'],
    // small things inside an existing message: reactions, the selection checkbox
    bit: ['.reaction', '.reactions', '.selector', '.selected-avatar'],
  };
  const MSG = '.messageWrapper';
  const SEL = {};
  for (const k in KINDS) SEL[k] = KINDS[k].join(',');
  const ALL = [MSG, ...Object.values(SEL)].join(',');
  const kindOf = (el) => {
    if (el.matches(MSG)) return 'msg';
    for (const k in SEL) if (el.matches(SEL[k])) return k;
    return null;
  };

  const FRAMES = {
    pop: { f: [{ opacity: 0, scale: '0.94' }, { scale: '1' }], d: 180 },
    rise: { f: [{ opacity: 0, translate: '0 10px', scale: '0.98' }, { translate: '0 0', scale: '1' }], d: 220 },
    fade: { f: [{ opacity: 0 }, {}], d: 180 },
    bit: { f: [{ opacity: 0, scale: '0.5' }, { scale: '1' }], d: 200 },
    msg: { f: [{ opacity: 0, translate: '0 14px' }, { translate: '0 0' }], d: 220 },
    big: { f: [{ opacity: 0, scale: '0.6', translate: '0 10px' }, { scale: '1', translate: '0 0' }], d: 260 }, // sticker, emoji, GIF
  };
  const OUT = {
    pop: { f: [{ opacity: 1, scale: '1' }, { opacity: 0, scale: '0.96' }], d: 130 },
    rise: { f: [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 8px' }], d: 160 },
    fade: { f: [{ opacity: 1 }, { opacity: 0 }], d: 150 },
    bit: { f: [{ opacity: 1, scale: '1' }, { opacity: 0, scale: '0.6' }], d: 140 },
    msg: { f: [{ opacity: 1, scale: '1' }, { opacity: 0, scale: '0.9' }], d: 200 },
  };

  // ---- state for telling user actions from bulk updates ----
  let lastBulk = -1e9;      // a chat opened / history loaded: many messages at once
  let lastUserScroll = -1e9;
  let deleteIntent = -1e9;  // a «Удалить» control was clicked
  const rects = new WeakMap(); // last known on-screen box of messages and our animated elements
  const live = new Set();      // elements we animated in and may animate out
  const style = new WeakMap(); // inherited text style of those, for the ghost copy

  const userScroll = () => { lastUserScroll = now(); };
  addEventListener('wheel', userScroll, { capture: true, passive: true });
  addEventListener('touchmove', userScroll, { capture: true, passive: true });
  addEventListener('keydown', (e) => {
    if (/^(Page|Arrow(Up|Down)|Home|End)/.test(e.key)) userScroll();
    if (e.key === 'Enter' || e.key === ' ') snapshot();
  }, true);

  // Before any click: remember where things are, so a removal can slide the rest into place.
  function snapshot() {
    for (const el of document.querySelectorAll(MSG)) {
      const r = el.getBoundingClientRect();
      if (r.bottom > -200 && r.top < innerHeight + 200) rects.set(el, r);
    }
    for (const el of live) if (el.isConnected) rects.set(el, el.getBoundingClientRect());
  }
  addEventListener('pointerdown', snapshot, true);
  addEventListener('click', (e) => {
    const t = e.target instanceof Element && e.target.closest('button, [role=button], [role=menuitem], .actionsMenuItem, .dropdownItem');
    if (t && /удалить|delete/i.test(t.textContent || t.getAttribute('aria-label') || '')) { deleteIntent = now(); snapshot(); }
  }, true);

  // ---- entering ----
  function enter(el, kind) {
    if (el.closest('#hv-ghosts')) return;
    const fr = FRAMES[kind];
    if (!fr || el.getAnimations().some((x) => mine.has(x))) return; // already entering (e.g. <dialog> open + toggle)
    if (kind === 'msg' || kind === 'big') {
      const out = el.matches('.messageWrapper--out, .messageWrapper--isOut') || !!el.querySelector('.message--isOut');
      el.style.transformOrigin = out ? '100% 100%' : '0 100%';
    }
    const a = run(el, fr.f, { duration: fr.d });
    if (!a) return;
    a.finished.then(() => { if (kind === 'msg' || kind === 'big') el.style.transformOrigin = ''; }, () => {});
    // Max animates it itself (Svelte transition, its own keyframes): keep only Max's
    requestAnimationFrame(() => {
      const other = el.getAnimations().some((x) => !mine.has(x) && !(typeof CSSTransition !== 'undefined' && x instanceof CSSTransition));
      if (other) { a.cancel(); return; }
      if (kind !== 'msg' && kind !== 'big') {
        live.add(el);
        rects.set(el, el.getBoundingClientRect());
        const cs = getComputedStyle(el);
        style.set(el, { color: cs.color, font: cs.font, kind });
      }
    });
  }

  // ---- leaving: a ghost copy of the removed element fades out where it was ----
  let ghosts = null;
  function ghost(el, r, kind, inherited) {
    if (!r || r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > innerHeight) return;
    if (!ghosts || !ghosts.isConnected) {
      ghosts = document.createElement('div');
      ghosts.id = 'hv-ghosts';
      ghosts.setAttribute('aria-hidden', 'true');
      ghosts.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;contain:strict;';
      document.body.append(ghosts);
    }
    const g = el.cloneNode(true);
    g.removeAttribute('id');
    g.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
    if (g.tagName === 'DIALOG') g.setAttribute('open', '');
    const s = g.style;
    s.position = 'fixed'; s.inset = 'auto'; s.left = r.left + 'px'; s.top = r.top + 'px'; s.width = r.width + 'px'; s.height = r.height + 'px';
    s.margin = '0'; s.transform = 'none'; s.translate = 'none'; s.scale = 'none'; s.maxWidth = 'none'; s.maxHeight = 'none'; s.minWidth = '0'; s.minHeight = '0';
    s.pointerEvents = 'none'; s.animation = 'none'; s.transition = 'none'; s.display = getDisplay(el);
    if (inherited) { s.color = inherited.color; s.font = inherited.font; }
    if (kind === 'msg') s.transformOrigin = el.matches('.messageWrapper--out, .messageWrapper--isOut') ? '100% 50%' : '0 50%';
    ghosts.append(g);
    const o = OUT[kind] || OUT.fade;
    const a = run(g, o.f, { duration: o.d, easing: EASE_OUT, fill: 'forwards' });
    const done = () => g.remove();
    if (a) a.finished.then(done, done); else done();
  }
  function getDisplay(el) {
    // the inline display of a removed node is all we can read; a closed <dialog> has none
    const d = el.style.display;
    return d && d !== 'none' ? d : el.tagName === 'DIALOG' ? 'flex' : '';
  }

  // remaining messages slide from where they were to where they are now (FLIP)
  function slideRest() {
    for (const el of document.querySelectorAll(MSG)) {
      const was = rects.get(el);
      if (!was) continue;
      const r = el.getBoundingClientRect();
      const dy = was.top - r.top;
      if (Math.abs(dy) < 1 || Math.abs(dy) > innerHeight) continue;
      run(el, [{ translate: `0 ${dy}px` }, { translate: '0 0' }], { duration: 220 });
    }
  }

  // ---- the observer ----
  const observer = new MutationObserver((records) => {
    if (off()) { live.clear(); return; }
    const added = [];
    let addedMsgs = 0, removedMsgs = [];
    for (const rec of records) {
      if (rec.type === 'attributes') {
        // <dialog open> / popover shown by attribute
        const el = rec.target;
        if (el.hasAttribute('open') && !rec.oldValue && el.tagName === 'DIALOG') added.push([el, 'rise']);
        continue;
      }
      for (const n of rec.addedNodes) {
        if (n.nodeType !== 1 || n.id === 'hv-ghosts') continue;
        const k = kindOf(n);
        if (k) added.push([n, k]);
        if (n.firstElementChild) for (const c of n.querySelectorAll(ALL)) { const kc = kindOf(c); if (kc) added.push([c, kc]); }
      }
      for (const n of rec.removedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches(MSG)) removedMsgs.push(n);
        else if (n.firstElementChild && rects.size !== 0) for (const c of n.querySelectorAll(MSG)) removedMsgs.push(c);
      }
    }
    const t = now();
    for (const [, k] of added) if (k === 'msg') addedMsgs++;
    if (addedMsgs > 3 || removedMsgs.length > 12) lastBulk = t;
    const calm = t - lastBulk > 700 && t - lastUserScroll > 400;
    const newMsgs = new Set();
    for (const [el, k] of added) {
      if (!el.isConnected) continue;
      if (k === 'msg') {
        // a new message (sent or received), not a chat being opened, history or a pending → sent swap
        if (!calm || addedMsgs > 3 || removedMsgs.length >= addedMsgs) continue;
        const r = el.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) continue;
        newMsgs.add(el);
        const big = !!el.querySelector('.sticker, .bubble--hideBackground, .videoMessage, img[src*="gif" i], video') ;
        enter(el, big ? 'big' : 'msg');
      } else if (k === 'bit') {
        // reactions / checkboxes on a message that was already there
        const m = el.closest(MSG);
        if (!calm || !m || newMsgs.has(m) || added.length > 80) continue;
        enter(el, k);
      } else if (added.length <= 40) {
        enter(el, k);
      }
    }
    // deleted messages: ghost + the rest slides into place
    if (removedMsgs.length && t - deleteIntent < 5000 && removedMsgs.length <= 12 && !addedMsgs) {
      for (const el of removedMsgs) ghost(el, rects.get(el), 'msg');
      slideRest();
    }
    // closed menus / dialogs that Max removes without an exit
    if (live.size) {
      const back = new Set(added.map(([el]) => el));
      const gone = [...live].filter((el) => !el.isConnected || (el.tagName === 'DIALOG' && !el.open));
      for (const el of gone) {
        live.delete(el);
        if (back.has(el)) continue;
        // a dialog inside its backdrop: the backdrop's copy already shows it
        if (gone.some((o) => o !== el && o.contains(el))) continue;
        const st = style.get(el);
        // replaced by a fresh copy of the same thing (a re-render, not a close): no exit
        if (st && added.some(([n, k]) => k === st.kind && n !== el)) continue;
        if (st) ghost(el, rects.get(el), st.kind, st);
      }
    }
  });

  // popovers (top layer) open and close without being inserted
  addEventListener('toggle', (e) => {
    const el = e.target;
    if (!(el instanceof Element) || off()) return;
    if (e.newState === 'open') {
      const target = el.querySelector(SEL.pop) || el;
      enter(target, 'pop');
    } else if (e.newState === 'closed') {
      for (const x of [...live]) if (x === el || el.contains(x)) {
        live.delete(x);
        const st = style.get(x);
        if (st) ghost(x, rects.get(x), st.kind, st);
      }
    }
  }, true);

  // ---- the opened chat: a short slide when switching chats ----
  let lastPath = location.pathname + location.search;
  function chatChanged() {
    const p = location.pathname + location.search;
    if (p === lastPath) return;
    lastPath = p;
    lastBulk = now();
    if (off()) return;
    requestAnimationFrame(() => {
      const chat = document.querySelector('.openedChat, .windowChatScrollListContent, .composerContainer');
      const box = chat && (chat.closest('.openedChat') || chat.parentElement);
      if (box) run(box, [{ opacity: 0.4, translate: '12px 0' }, { opacity: 1, translate: '0 0' }], { duration: 200 });
    });
  }
  for (const m of ['pushState', 'replaceState']) {
    const orig = history[m];
    history[m] = function () { const r = orig.apply(this, arguments); queueMicrotask(chatChanged); return r; };
  }
  addEventListener('popstate', chatChanged);

  // ---- the whole page when Hivo Max shows this account (called by the app on switching) ----
  // `dir` 1: the account is lower on the rail than the one before, so its page comes up from below; -1: from
  // above; 0 (back from the settings): a short slide from the right. The family `slide` preset (300 ms, ease-slide).
  window.__hvEnter = (dir) => {
    if (off() || !document.body) return;
    const from = dir ? `0 ${dir > 0 ? 48 : -48}px` : '24px 0';
    run(document.body, [{ opacity: 0, translate: from }, { opacity: 1, translate: '0 0' }],
      { duration: 300, easing: 'cubic-bezier(.25, 1, .5, 1)' });
  };

  const start = () => observer.observe(document.body || document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['open'], attributeOldValue: true,
  });
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
