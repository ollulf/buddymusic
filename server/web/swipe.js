const targets = [];
const DIST = 80;
const FLICK = 0.5;
let installed = false;

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function scrolledAway(target, el, sign) {
  for (let n = target; n; n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)) {
      if (sign > 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true;
    }
    if (n === el) break;
  }
  return false;
}

function reset(el) {
  el.style.transition = "";
  el.style.transform = "";
  el.style.opacity = "";
}

function install() {
  if (installed) return;
  installed = true;
  let g = null;
  document.addEventListener("touchstart", (e) => {
    g = null;
    if (e.touches.length !== 1) return;
    const hit = targets.map((tg) => ({ tg, el: e.target.closest?.(tg.selector) })).find((x) => x.el);
    if (!hit) return;
    if (e.target.closest("input, textarea, select")) return;
    if (hit.tg.ignore && e.target.closest(hit.tg.ignore)) return;
    const dir = hit.tg.dir;
    const horiz = dir === "left" || dir === "right";
    const sign = dir === "up" || dir === "left" ? -1 : 1;
    if (!horiz && scrolledAway(e.target, hit.el, sign)) return;
    const p = e.touches[0];
    g = { ...hit, sign, horiz, x0: p.clientX, y0: p.clientY, t0: e.timeStamp, d: 0, drag: false };
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (!g) return;
    const p = e.touches[0];
    const mx = p.clientX - g.x0;
    const my = p.clientY - g.y0;
    const dx = g.horiz ? my : mx;
    const d = (g.horiz ? mx : my) * g.sign;
    if (!g.drag) {
      if (Math.abs(dx) < 8 && Math.abs(d) < 8) return;
      if (d <= 0 || Math.abs(dx) * (g.horiz ? 1.5 : 1) > Math.abs(d)) { g = null; return; }
      g.drag = true;
      g.el.style.transition = "none";
    }
    e.preventDefault();
    g.d = Math.max(0, d);
    g.el.style.transform = `${g.horiz ? "translateX" : "translateY"}(${g.sign * g.d}px)`;
    g.el.style.opacity = String(Math.max(0.4, 1 - g.d / 400));
  }, { passive: false });
  const end = (e) => {
    if (!g) return;
    const cur = g;
    g = null;
    if (!cur.drag) return;
    const eat = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    document.addEventListener("click", eat, { capture: true, once: true });
    setTimeout(() => document.removeEventListener("click", eat, { capture: true }), 400);
    const speed = cur.d / Math.max(1, e.timeStamp - cur.t0);
    const ms = reduced() ? 0 : 180;
    if (cur.tg.snap && (cur.d > DIST || (speed > FLICK && cur.d > 30))) {
      reset(cur.el);
      cur.tg.close(cur.el);
    } else if (cur.d > DIST || (speed > FLICK && cur.d > 30)) {
      cur.el.style.transition = `transform ${ms}ms ease-out, opacity ${ms}ms ease-out`;
      cur.el.style.transform = cur.horiz
        ? `translateX(${cur.sign * (cur.el.offsetWidth + 40)}px)`
        : `translateY(${cur.sign * (cur.el.offsetHeight + 40)}px)`;
      cur.el.style.opacity = "0";
      setTimeout(() => { cur.tg.close(cur.el); reset(cur.el); }, ms);
    } else {
      cur.el.style.transition = `transform ${ms}ms ease-out, opacity ${ms}ms ease-out`;
      cur.el.style.transform = "";
      cur.el.style.opacity = "";
      setTimeout(() => { if (!cur.el.style.transform) cur.el.style.transition = ""; }, ms);
    }
  };
  document.addEventListener("touchend", end, { passive: true });
  document.addEventListener("touchcancel", end, { passive: true });
}

export function swipeToClose(selector, dir, close, opts = {}) {
  targets.push({ selector, dir, close, snap: !!opts.snap, ignore: opts.ignore || "" });
  install();
}
