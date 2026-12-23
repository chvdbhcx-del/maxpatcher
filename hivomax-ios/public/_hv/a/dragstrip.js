// Аккаунты полосы перетаскиваются пальцем: долгое нажатие поднимает плитку, она едет за пальцем, соседние уступают
// место, у края полоса прокручивается. Отпустили на месте: открывается меню аккаунта.
// Один и тот же файл в Hivo WA, Hivo Max и Hivo Space (iPhone).
(function () {
  "use strict";
  var HOLD_MS = 450, GLIDE_MS = 160, SLOP = 8, EDGE = 28, STEP = 6;
  /**
   * o.tile: селектор плиток, которые можно двигать (у каждой data-id); o.menu(id); o.drop(id, targetId): плитка встала на
   * место другой, порядок пора сохранить и полосу перерисовать; o.held(): долгое нажатие сработало.
   * busy(redraw) → true, пока плитка в руке: полосу перерисовывать нельзя, redraw позовём, когда её отпустят.
   */
  window.hvDragStrip = function (strip, o) {
    var press = null, drag = null, later = null, swallow = 0;

    function tiles() { return Array.prototype.slice.call(strip.querySelectorAll(o.tile)); }
    function scroller(t) { return t.parentNode && t.parentNode.scrollWidth > t.parentNode.clientWidth ? t.parentNode : strip; }
    function put(t, x, glide) {
      t.style.transition = glide ? "transform " + GLIDE_MS + "ms ease-out" : "none";
      t.style.transform = x ? "translateX(" + x + "px)" : "";
    }
    function lift() {
      var id = press.id;
      // за время нажатия полоса могла перерисоваться
      var list = tiles(), t = list.filter(function (x) { return x.dataset.id === id; })[0];
      if (!t) { press = null; return; }
      var box = scroller(t);
      drag = {
        t: t, list: list, from: list.indexOf(t), to: list.indexOf(t), moved: false, box: box, scroll: box.scrollLeft,
        at: list.map(function (x) { var r = x.getBoundingClientRect(); return { l: r.left, w: r.width }; }),
      };
      t.style.position = "relative"; t.style.zIndex = "3";
      put(t, 0, true); t.style.transform = "scale(1.08)";
      if (o.held) o.held();
    }
    function follow() {
      var d = drag, n = d.list.length, me = d.at[d.from], last = d.at[n - 1];
      var x = press.x - press.x0 + d.box.scrollLeft - d.scroll;
      x = Math.max(d.at[0].l - me.l, Math.min(last.l + last.w - me.w - me.l, x));
      var l = me.l + x, r = l + me.w, to = d.from;
      d.at.forEach(function (c, i) {
        var mid = c.l + c.w / 2;
        if (i > d.from && r > mid) to++;
        if (i < d.from && l < mid) to--;
      });
      d.to = to;
      var room = n > 1 ? d.at[1].l - d.at[0].l : 0;
      d.list.forEach(function (t, i) {
        if (i !== d.from) put(t, i > d.from && i <= to ? -room : i < d.from && i >= to ? room : 0, true);
      });
      d.t.style.transition = "none";
      d.t.style.transform = "translateX(" + x + "px) scale(1.08)";
    }
    function edge() {
      if (!drag || !drag.moved || !press) return;
      var r = drag.box.getBoundingClientRect(), was = drag.box.scrollLeft;
      if (press.x < r.left + EDGE) drag.box.scrollLeft -= STEP;
      else if (press.x > r.right - EDGE) drag.box.scrollLeft += STEP;
      if (drag.box.scrollLeft !== was) follow();
      requestAnimationFrame(edge);
    }
    function end(cancelled) {
      if (press) clearTimeout(press.timer);
      var p = press, d = drag;
      press = null;
      if (!d) return;
      swallow = Date.now(); // нажатие, которым кончается перетаскивание, ничего не открывает
      var to = cancelled || !d.moved ? d.from : d.to, me = d.at[d.from], c = d.at[to];
      if (to === d.from) d.list.forEach(function (t) { put(t, 0, true); });
      else put(d.t, to > d.from ? c.l + c.w - me.w - me.l : c.l - me.l, true);
      setTimeout(function () {
        var redraw = later;
        later = null; drag = null;
        d.list.forEach(function (t) { t.style.transition = t.style.transform = t.style.position = t.style.zIndex = ""; });
        if (to !== d.from) o.drop(p.id, d.list[to].dataset.id);
        else if (redraw) redraw();
      }, GLIDE_MS);
      if (!d.moved && !cancelled) o.menu(p.id);
    }

    function move(e) {
      if (!press) return;
      var c = e.touches[0];
      press.x = c.clientX; press.y = c.clientY;
      if (!drag) {
        // палец поехал раньше долгого нажатия: это прокрутка полосы
        if (Math.abs(press.x - press.x0) > SLOP || Math.abs(press.y - press.y0) > SLOP) { clearTimeout(press.timer); press = null; }
        return;
      }
      if (e.cancelable) e.preventDefault();
      if (!drag.moved && Math.abs(press.x - press.x0) > SLOP) { drag.moved = true; requestAnimationFrame(edge); }
      if (drag.moved) follow();
    }
    function up(e) {
      // без «клика» следом: он закрыл бы только что открытое меню
      if (drag && e.cancelable) e.preventDefault();
      end(e.type === "touchcancel");
    }

    strip.addEventListener("touchstart", function (e) {
      if (press) { end(true); return; } // второй палец
      if (drag) return;
      var t = e.target.closest(o.tile), c = e.touches[0];
      if (!t || e.touches.length > 1) return;
      press = { id: t.dataset.id, x0: c.clientX, y0: c.clientY, x: c.clientX, y: c.clientY, timer: setTimeout(lift, HOLD_MS) };
      // плитку под пальцем могут перерисовать: её события до полосы тогда не дойдут
      ["touchend", "touchcancel"].forEach(function (ev) { e.target.addEventListener(ev, up, { once: true, passive: false }); });
      e.target.addEventListener("touchmove", function (ev) { if (!strip.contains(ev.target)) move(ev); }, { passive: false });
    }, { passive: true });
    strip.addEventListener("touchmove", move, { passive: false });
    strip.addEventListener("click", function (e) {
      if (Date.now() - swallow > 400) return;
      swallow = 0;
      e.preventDefault(); e.stopImmediatePropagation();
    }, true);
    strip.addEventListener("contextmenu", function (e) {
      var t = e.target.closest(o.tile);
      if (!t) return;
      e.preventDefault();
      if (!press && !drag) o.menu(t.dataset.id);
    });

    return { busy: function (redraw) { if (drag) later = redraw; return !!drag; } };
  };
})();
