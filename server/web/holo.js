const STEPS = 16;
const live = new Set();
const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
let queued = false;

function update() {
  queued = false;
  if (motion.matches) return;
  const vh = window.innerHeight || 1;
  for (const el of live) {
    const r = el.getBoundingClientRect();
    const p = Math.max(0, Math.min(1, 1 - (r.top + r.height / 2) / vh));
    el.style.setProperty("--p", (Math.round(p * STEPS) / STEPS).toFixed(4));
  }
}

function queue() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(update);
}

const io = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) live.add(e.target);
    else {
      live.delete(e.target);
      if (!e.target.isConnected) io.unobserve(e.target);
    }
  }
  queue();
}) : null;

document.addEventListener("scroll", queue, { passive: true, capture: true });
window.addEventListener("resize", queue);

export function holo() {
  const el = document.createElement("span");
  el.className = "holo";
  el.setAttribute("aria-hidden", "true");
  if (io) io.observe(el);
  return el;
}

function seededRandom(seed) {
  if (seed == null || seed === "") return Math.random;
  let a = 2166136261;
  for (const ch of String(seed)) a = Math.imul(a ^ ch.codePointAt(0), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sparkles(seed) {
  const rnd = seededRandom(seed);
  const el = document.createElement("span");
  el.className = "sparkles";
  el.setAttribute("aria-hidden", "true");
  const count = 3 + Math.floor(rnd() * 3);
  const turn = rnd();
  const dur = 2 + rnd() * 1.2;
  for (let n = 0; n < count; n++) {
    const ang = (turn + (n + 0.2 + rnd() * 0.6) / count) * Math.PI * 2;
    const r = 0.42 + rnd() * 0.14;
    const x = Math.max(-0.06, Math.min(1.06, 0.5 + Math.cos(ang) * r * 1.25));
    const y = Math.max(-0.06, Math.min(1.06, 0.5 + Math.sin(ang) * r * 1.25));
    const size = [7, 14, 14, 21][Math.floor(rnd() * 4)];
    const s = document.createElement("i");
    s.className = "sp";
    s.style.cssText = `left:calc(${(x * 100).toFixed(1)}% - ${size / 2}px);top:calc(${(y * 100).toFixed(1)}% - ${size / 2}px);width:${size}px;height:${size}px;animation-duration:${(dur + rnd() * 0.6).toFixed(2)}s;animation-delay:${((n / count) * dur + rnd() * 0.3).toFixed(2)}s`;
    el.append(s);
  }
  return el;
}

export function unholo(el) {
  if (!el) return;
  if (io) io.unobserve(el);
  live.delete(el);
  el.remove();
}
