import { t } from "./i18n.js";
import { h, coverURL, fmtTime } from "./dom.js";
import { heartButton, retarget } from "./favs.js";
import { netMonitor, netChip } from "./net.js";
import { swipeToClose } from "./swipe.js";
import { renderViz, vizRisky } from "./viz.js";
import { fetchAudio, cachedBlob, storeBlob } from "./audiocache.js";

const SAVER_KEY = "bm.dataSaver";
const QUALITY_KEY = "bm.quality";
const FORMAT_KEY = "bm.originalFormat";
const PRELOAD_KEY = "bm.preload";
export const PRELOADS = ["on", "off"];
export const QUALITIES = ["auto", "original", "normal", "low"];
export const FORMATS = ["flac", "mp3"];
const TIERS = ["original", "normal", "low"];

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

const audio = new Audio();
audio.preload = "auto";
audio.setAttribute("x-webkit-airplay", "allow");
const preloader = new Audio();
preloader.preload = "auto";
preloader.muted = true;

const state = {
  queue: [],
  index: -1,
  shuffle: false,
  repeat: "off",
  quality: (() => {
    const q = store.get(QUALITY_KEY);
    if (QUALITIES.includes(q)) return q;
    return store.get(SAVER_KEY) === "1" ? "normal" : "auto";
  })(),
  format: FORMATS.includes(store.get(FORMAT_KEY)) ? store.get(FORMAT_KEY) : "flac",
  preload: store.get(PRELOAD_KEY) === "off" ? "off" : "on",
  scrobbled: false,
  order: [],
};

const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn());
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const syncTitle = () => {
  const s = state.queue[state.index];
  const name = s ? [s.title, s.artist].filter(Boolean).join(" - ") : "";
  const next = name ? `buddymusic: ${name}` : "buddymusic";
  if (document.title !== next) document.title = next;
};
listeners.add(syncTitle);
export const nowAlbum = () => (state.queue[state.index] || {}).albumId || "";
const syncNow = () => {
  const id = nowAlbum();
  document.documentElement.classList.toggle("is-playing", !audio.paused && !!id);
  document.querySelectorAll(".jc[data-album]").forEach((el) => el.classList.toggle("now", !!id && el.dataset.album === id));
};
listeners.add(syncNow);
for (const ev of ["play", "pause", "emptied", "ended"]) audio.addEventListener(ev, syncNow);

const appleWebKit = /iPhone|iPad|iPod/.test(navigator.userAgent || "") || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const OPUS_OFF_KEY = "bm.opusOff";
const OPUS_OFF_MS = 7 * 24 * 3600 * 1000;
const opusCanPlay = (() => {
  try { return audio.canPlayType("audio/ogg; codecs=opus") !== ""; } catch { return false; }
})();
export let opusSupported = opusCanPlay && Date.now() >= (+store.get(OPUS_OFF_KEY) || 0);

function opusFallback(why) {
  if (!appleWebKit || !opusSupported || !meter.playing || meter.playing.format !== "opus") return false;
  opusSupported = false;
  store.set(OPUS_OFF_KEY, String(Date.now() + OPUS_OFF_MS));
  logEvent("opus-fallback", why);
  dropPreload();
  return true;
}

const blobPlay = { ok: !appleWebKit };

const auto = { tier: 1, speed: 0, measuredKbps: 0, ups: 0, stalls: 0, next: null, song: null, songStalls: 0 };

function streamSpec(song, tier) {
  if (tier === "normal") return opusSupported ? { format: "opus", kbps: 128 } : { format: "mp3", kbps: 192 };
  if (tier === "low") return opusSupported ? { format: "opus", kbps: 80 } : { format: "mp3", kbps: 128 };
  if (state.format === "mp3") return { format: "mp3", kbps: 320 };
  const known = +song.bitRate > 0;
  return { format: "", kbps: known ? +song.bitRate : 1000, known, suffix: song.suffix || "" };
}

export function qualityHint(q) {
  if (q === "auto") return t("quality.byConnection");
  if (q === "original") return state.format === "mp3" ? "MP3 320" : t("quality.originalFile");
  const spec = streamSpec({}, q);
  return `${spec.format === "opus" ? "Opus" : "MP3"} ${spec.kbps}`;
}

const STORED = { mp3: [128, 192, 320], opus: [80, 128] };
const storedSpec = (spec) => (STORED[spec.format] || []).includes(spec.kbps);

function streamURL(song, spec) {
  const base = `/api/music/stream/${encodeURIComponent(song.id)}`;
  return spec.format ? `${base}?format=${spec.format}&maxBitRate=${spec.kbps}` : base;
}

function decideAuto(song) {
  let t = auto.tier;
  if (auto.stalls > 0) {
    auto.stalls = 0;
    auto.ups = 0;
    return Math.min(t + 1, TIERS.length - 1);
  }
  if (!auto.speed) return t;
  const throughput = auto.speed * auto.measuredKbps;
  if (throughput < 1.5 * streamSpec(song, TIERS[t]).kbps && t < TIERS.length - 1) {
    auto.ups = 0;
    return t + 1;
  }
  if (t > 0 && throughput > 4 * streamSpec(song, TIERS[t - 1]).kbps) {
    auto.ups += 1;
    if (auto.ups >= 2) { auto.ups = 0; return t - 1; }
  } else auto.ups = 0;
  return t;
}

function pickTier(song, commit) {
  if (state.quality !== "auto") return state.quality;
  if (auto.next && auto.next.id === song.id) {
    const t = auto.next.tier;
    if (commit) { auto.tier = t; auto.next = null; }
    return TIERS[t];
  }
  let t = decideAuto(song);
  if (t === 0 && document.visibilityState === "hidden") t = 1;
  if (commit) auto.tier = t;
  else auto.next = { id: song.id, tier: t };
  return TIERS[t];
}

const meter = { t0: 0, b0: 0, done: false, playing: null, started: false };
const play = { offset: 0, tries: 0, blob: "", heard: 0, heardAt: 0, gen: 0, okSince: 0, pending: false, wantSeek: 0, srcAt: 0, awaitSeek: false, from: 0, durLogged: 0 };
const heal = { song: null, n: 0 };
const RETRY_DELAYS = [0, 1500, 4000, 8000];
const STALL_MS = 15000;
const STALL_EMPTY_MS = 6000;
const stall = { t: 0, b: 0, at: 0 };
const watch = { t: -1, at: 0, stalled: false, sent: 0, song: "", songSent: 0 };
const LAST_PLAY_KEY = "bm.lastPlay";
const lastPlay = { at: 0 };
const pre = { ready: new Map(), jobs: new Map(), speed: 0 };
const PREFETCH_AHEAD = 2;
const startT = { at: 0, gen: 0, live: false };
let autoAdvance = false;
const adv = { gen: 0, stuck: false, retried: false, logged: false, fails: 0 };
const INTERRUPT_MAX = 30 * 60 * 1000;
const intr = { own: 0, on: false, at: 0, gen: 0, song: null, timer: 0, tries: 0 };
function ownPause() { intr.own = Date.now(); intr.on = false; clearTimeout(intr.timer); }

function bufferedEnd() {
  const b = audio.buffered;
  return b.length ? b.end(b.length - 1) : 0;
}

function measure() {
  if (meter.done || !meter.playing || !meter.t0) return;
  const now = performance.now();
  const secs = (now - meter.t0) / 1000;
  const ahead = bufferedEnd() - meter.b0;
  const d = duration();
  const full = d > 0 && play.offset + bufferedEnd() >= d - 0.5;
  if (secs >= 2 || full) {
    auto.speed = Math.max(0.01, ahead / Math.max(secs, 0.25));
    auto.measuredKbps = meter.playing.kbps;
  }
  if (full) meter.done = true;
}

export const current = () => state.queue[state.index] || null;
const net = netMonitor(audio, () => {
  const p = meter.playing || {};
  return {
    speedKbps: auto.speed && auto.measuredKbps ? auto.speed * auto.measuredKbps : 0,
    kbps: p.kbps || 0, format: p.format || "", known: !!p.known, full: meter.done,
    ahead: Math.max(0, bufferedEnd() - (audio.currentTime || 0)),
    down: state.quality === "auto" && !!p.tier && p.tier !== "original",
  };
});
export const queue = () => state.queue.slice();
export const isPlaying = () => !audio.paused;
export const duration = () => {
  const d = audio.duration;
  if (isFinite(d) && d > 0) return play.offset + d;
  const song = current();
  return song && song.duration > 0 ? +song.duration : 0;
};
export const position = () => (play.awaitSeek ? play.from : play.offset + (audio.currentTime || 0));

const tags = new WeakMap();
let batches = 0;
export const entryInfo = (song) => tags.get(song) || { manual: false, batch: 0, size: 0 };
const isManual = (i) => !!(state.queue[i] && tags.has(state.queue[i]));
const tagged = (songs) => {
  const batch = ++batches;
  return songs.map((s) => { const e = { ...s }; tags.set(e, { manual: true, batch, size: songs.length }); return e; });
};

function rebuildOrder() {
  const n = state.queue.length;
  state.order = [...Array(n).keys()];
  if (!state.shuffle) return;
  const head = [];
  for (let i = state.index + 1; isManual(i); i++) head.push(i);
  const rest = state.order.filter((i) => i !== state.index && !head.includes(i));
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  state.order = state.index >= 0 ? [state.index, ...head, ...rest] : rest;
}

function step(dir) {
  const pos = state.order.indexOf(state.index);
  let next = pos + dir;
  if (next >= state.order.length || next < 0) {
    if (state.repeat !== "all") return -1;
    next = (next + state.order.length) % state.order.length;
  }
  return state.order[next];
}

const listen = { song: null, secs: 0, last: -1, sent: 0 };

function report(playing) {
  const song = listen.song;
  if (!song) return;
  listen.sent = Date.now();
  const body = JSON.stringify({ seconds: Math.floor(listen.secs), playing, title: song.title || "", artist: song.artist || "" });
  const url = `/api/music/progress/${encodeURIComponent(song.id)}`;
  if (!playing && document.visibilityState === "hidden" && navigator.sendBeacon) {
    navigator.sendBeacon(url, new Blob([body], { type: "application/json" }));
    return;
  }
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
}

function startStream(song, tier, from = 0, why = "") {
  const spec = streamSpec(song, tier);
  const base = streamURL(song, spec);
  const off = spec.format && !storedSpec(spec) && from >= 1 ? Math.floor(from) : 0;
  let blob = "";
  if (!off && blobPlay.ok && pre.ready.has(base)) {
    blob = pre.ready.get(base);
    pre.ready.delete(base);
  }
  const stale = play.blob && play.blob !== blob ? play.blob : "";
  play.blob = blob;
  play.offset = off;
  play.heard = Math.max(0, from - off);
  play.heardAt = Date.now();
  play.gen += 1;
  play.pending = false;
  watch.t = -1;
  listen.last = -1;
  const seekTo = from - off;
  Object.assign(meter, { t0: performance.now(), b0: Math.max(0, seekTo), done: !!blob, started: false, playing: { ...spec, tier } });
  if (blob && pre.speed) { auto.speed = pre.speed; auto.measuredKbps = spec.kbps; }
  play.srcAt = Date.now();
  play.awaitSeek = seekTo > 0.05;
  play.from = from;
  if (why) logEvent("src", `${why} from ${from.toFixed(2)} off ${off} ${spec.format || "original"}${spec.kbps}`);
  audio.src = blob || (off ? `${base}&timeOffset=${off}` : base);
  if (stale) URL.revokeObjectURL(stale);
  const gen = play.gen;
  if (seekTo > 0.05) audio.addEventListener("loadedmetadata", () => { if (play.gen === gen) { play.awaitSeek = false; play.wantSeek = Date.now(); audio.currentTime = seekTo; } }, { once: true });
}

function load(i, autoplay = true, from = 0) {
  const before = listen.song;
  if (listen.song) report(false);
  state.index = i;
  Object.assign(listen, { song: current(), secs: 0, last: -1, sent: 0 });
  state.scrobbled = false;
  play.tries = 0;
  const song = current();
  if (!song) { audio.removeAttribute("src"); audio.load(); emit(); return; }
  startStream(song, pickTier(song, true), from, from > 0 ? "resume" : before === song ? "same-song" : "");
  dropPreload(audio.src);
  startT.live = false;
  if (autoplay) {
    Object.assign(startT, { at: performance.now(), gen: play.gen, live: true });
    adv.stuck = false;
    adv.retried = false;
    adv.gen = autoAdvance ? play.gen : 0;
    const hidden = document.visibilityState === "hidden";
    audio.play().catch((e) => {
      startT.live = false;
      if (adv.gen !== play.gen || !adv.gen) return;
      adv.stuck = true;
      if (hidden) logEvent("advance-refused", e && e.name);
    });
  }
  if (autoplay) fetch(`/api/music/scrobble/${encodeURIComponent(song.id)}?submission=false`, { method: "POST" }).catch(() => {});
  updateSession();
  bindSession();
  syncSession();
  emit();
}

export function playList(songs, start = 0) {
  const list = songs.slice();
  let manual = state.queue.filter((s, i) => i > state.index && tags.has(s));
  const first = list[start];
  if (manual.length && first) {
    const dup = manual.findIndex((s) => s.id === first.id);
    if (dup >= 0) manual = manual.filter((_, i) => i !== dup);
    list.splice(start + 1, 0, ...manual);
  }
  state.queue = list;
  state.index = start;
  rebuildOrder();
  load(start);
  window.dispatchEvent(new CustomEvent("bm:pbshow"));
}

function enqueue(songs, atEnd) {
  if (!songs || !songs.length) return;
  const items = tagged(songs);
  if (state.index < 0) {
    state.queue = items;
    state.index = 0;
    rebuildOrder();
    load(0);
    window.dispatchEvent(new CustomEvent("bm:pbshow"));
    return queued(songs);
  }
  let at = state.index + 1;
  if (atEnd) while (isManual(at)) at++;
  state.queue.splice(at, 0, ...items);
  rebuildOrder();
  emit();
  queued(songs);
}

export function playNext(songs) { enqueue(songs, false); }
export function addToQueue(songs) { enqueue(songs, true); }

const queued = (songs) => document.dispatchEvent(new CustomEvent("queueadd", { detail: { songs } }));

function removeWhere(drop) {
  const gone = state.queue.map((s, i) => drop(s, i));
  if (!gone.some(Boolean)) return;
  const cur = current();
  const curGone = state.index >= 0 && gone[state.index];
  const kept = gone.slice(0, Math.max(state.index, 0)).filter((g) => !g).length;
  state.queue = state.queue.filter((s, i) => !gone[i]);
  if (curGone) {
    const playing = !audio.paused;
    state.index = kept < state.queue.length ? kept : -1;
    rebuildOrder();
    load(state.index, playing);
    return;
  }
  state.index = state.queue.indexOf(cur);
  rebuildOrder();
  emit();
}

export function removeSongs(ids) {
  const gone = new Set(ids);
  removeWhere((s) => gone.has(s.id));
}
export function removeAt(indices) {
  const gone = new Set(indices);
  removeWhere((s, i) => gone.has(i));
}
export function clearManual() {
  removeWhere((s, i) => i > state.index && tags.has(s));
}

export function jump(i) { if (state.queue[i]) { load(i); window.dispatchEvent(new CustomEvent("bm:pbshow")); } }
export function move(from, to) {
  const n = state.queue.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return;
  const [song] = state.queue.splice(from, 1);
  state.queue.splice(to, 0, song);
  const i = state.index;
  if (i === from) state.index = to;
  else if (from < i && to >= i) state.index = i - 1;
  else if (from > i && to <= i) state.index = i + 1;
  rebuildOrder();
  emit();
}
export function toggle() { if (!current()) return; if (audio.paused) audio.play().catch(() => {}); else { startT.live = false; ownPause(); audio.pause(); } }
export function next() { const i = step(1); if (i >= 0) load(i); else { ownPause(); audio.pause(); emit(); } }
export function prev() {
  if (position() > 3) { seek(0); return; }
  const i = step(-1);
  if (i >= 0) load(i); else seek(0);
}
function seekableTo(t) {
  const r = audio.seekable;
  try { return play.offset === 0 && r.length > 0 && r.start(0) <= 0.5 && r.end(r.length - 1) >= t && r.end(r.length - 1) > bufferedEnd() + 1; } catch { return false; }
}
export function seek(t) {
  if (!isFinite(t)) return;
  const song = current();
  const local = t - play.offset;
  if (song && meter.playing && (play.awaitSeek || (meter.playing.format && !play.blob && (local < 0 || (local > bufferedEnd() + 1 && !seekableTo(local)))))) {
    const playing = !audio.paused;
    startStream(song, meter.playing.tier, Math.max(0, t), "seek");
    if (playing) audio.play().catch(() => {});
    emit();
    return;
  }
  play.wantSeek = Date.now();
  audio.currentTime = Math.max(0, local);
}
export function toggleShuffle() { state.shuffle = !state.shuffle; rebuildOrder(); emit(); }
export function cycleRepeat() { state.repeat = { off: "all", all: "one", one: "off" }[state.repeat]; emit(); }
export const settings = () => ({ shuffle: state.shuffle, repeat: state.repeat, quality: state.quality, format: state.format, preload: state.preload });
export const streamInfo = () => (meter.playing && current() ? { ...meter.playing, auto: state.quality === "auto" } : null);
export function setFormat(f) {
  if (!FORMATS.includes(f)) return;
  state.format = f;
  store.set(FORMAT_KEY, f);
  if (meter.playing && meter.playing.tier === "original") restream("original");
  emit();
}
export function setPreload(m) {
  if (!PRELOADS.includes(m)) return;
  state.preload = m;
  store.set(PRELOAD_KEY, m);
  if (m === "off") dropPreload();
  emit();
}
function dropPreload(keep = "", wanted = null) {
  for (const [url, ctrl] of pre.jobs) if (!wanted || !wanted.has(url)) { ctrl.abort(); pre.jobs.delete(url); }
  for (const [url, blob] of pre.ready) if (!wanted || !wanted.has(url)) { URL.revokeObjectURL(blob); pre.ready.delete(url); }
  if (preloader.src && preloader.src !== keep) { preloader.removeAttribute("src"); preloader.load(); }
}
export function stopAll() {
  listen.song = null;
  autoAdvance = false;
  play.gen += 1;
  Object.assign(adv, { gen: 0, stuck: false, retried: false, logged: false, fails: 0 });
  Object.assign(startT, { gen: 0, live: false });
  meter.playing = null;
  stall.at = 0;
  ownPause();
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  if (play.blob) URL.revokeObjectURL(play.blob);
  Object.assign(play, { offset: 0, tries: 0, blob: "", heard: 0, pending: false });
  dropPreload();
  Object.assign(state, { queue: [], index: -1, order: [], scrobbled: false });
  Object.assign(session, { user: "", sig: "" });
  if ("mediaSession" in navigator) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = "none"; }
  emit();
}
export function setQuality(q) {
  if (!QUALITIES.includes(q)) return;
  state.quality = q;
  store.set(QUALITY_KEY, q);
  auto.next = null;
  if (q !== "auto") restream(q);
  emit();
}
function restream(tier) {
  const song = current();
  if (song) {
    const t = position();
    const playing = !audio.paused;
    startStream(song, tier, t, `quality-${tier}`);
    if (playing) audio.play().catch(() => {});
  }
  emit();
}

function upcoming() {
  const out = [];
  if (state.repeat === "one") return out;
  for (let k = 1; out.length < PREFETCH_AHEAD && k <= PREFETCH_AHEAD + 1; k++) {
    const song = state.queue[step(k)];
    if (!song || song === current() || out.includes(song)) continue;
    out.push(song);
  }
  return out;
}

function preloadNext() {
  if (state.preload === "off" || !blobPlay.ok) return;
  const later = state.quality === "auto" ? TIERS[auto.tier] : state.quality;
  const urls = upcoming().map((song, k) => {
    const spec = streamSpec(song, k === 0 ? pickTier(song, false) : later);
    return { url: streamURL(song, spec), spec };
  });
  dropPreload(audio.src, new Set(urls.map((u) => u.url)));
  prefetchChain(urls);
}

async function prefetchChain(urls) {
  for (const { url, spec } of urls) {
    if (state.preload === "off") return;
    if (pre.ready.has(url)) continue;
    if (pre.jobs.has(url)) return;
    const ctrl = new AbortController();
    pre.jobs.set(url, ctrl);
    try {
      let b = await cachedBlob(url);
      if (!b) {
        const t0 = performance.now();
        b = await fetchAudio(url, ctrl.signal);
        if (b.size < 4096) throw new Error("short");
        const secs = Math.max((performance.now() - t0) / 1000, 0.25);
        pre.speed = Math.max(0.01, (b.size * 8 / 1000 / secs) / spec.kbps);
        storeBlob(url, b);
      }
      if (pre.jobs.get(url) !== ctrl) return;
      pre.jobs.delete(url);
      pre.ready.set(url, URL.createObjectURL(b));
    } catch {
      if (pre.jobs.get(url) === ctrl) pre.jobs.delete(url);
      return;
    }
  }
}

function updateSession() {
  if (!("mediaSession" in navigator)) return;
  const song = current();
  if (!song) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: song.title || "", artist: song.artist || "", album: song.album || "",
    artwork: (song.coverArt || song.albumId) ? [96, 256, 512].map((s) => ({ src: coverURL(song.coverArt || song.albumId, s), sizes: `${s}x${s}` })) : [],
  });
}

const sessionActions = {
  play: () => audio.play().catch(() => {}),
  pause: () => { startT.live = false; ownPause(); audio.pause(); },
  stop: null,
  previoustrack: () => prev(),
  nexttrack: () => next(),
  seekto: (d) => { if (d && isFinite(d.seekTime)) seek(d.seekTime); },
  seekbackward: null,
  seekforward: null,
};
function bindSession() {
  if (!("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  for (const [a, fn] of Object.entries(sessionActions)) { try { ms.setActionHandler(a, fn); } catch {} }
}
bindSession();

function retryStream(song, at, tier) {
  const hidden = document.visibilityState === "hidden";
  const delay = hidden && navigator.onLine !== false ? 0 : RETRY_DELAYS[play.tries] || 0;
  play.tries += 1;
  const gen = play.gen;
  let done = false;
  play.pending = true;
  const go = () => {
    if (done || play.gen !== gen || current() !== song) return;
    done = true;
    logEvent("retry", `at ${at.toFixed(2)} try ${play.tries}`);
    startStream(song, tier || meter.playing.tier, Math.max(0, at));
    audio.play().catch(() => {});
    emit();
  };
  if (!delay) { go(); return; }
  setTimeout(() => {
    if (navigator.onLine !== false) { go(); return; }
    window.addEventListener("online", go, { once: true });
    setTimeout(go, 20000);
  }, delay);
}

function streamOver(failed, why = "") {
  const song = current();
  if (!song) return;
  const known = +song.duration > 0 ? +song.duration : 0;
  const t = audio.currentTime || 0;
  const at = play.offset + (heardOK(t) ? t : play.heard);
  const missing = known ? known - at > 3 : failed;
  if (why) logEvent(why, `ready ${audio.readyState} net ${audio.networkState} try ${play.tries}`);
  else if (failed) logEvent("error", `${audio.error ? `code ${audio.error.code}` : ""} at ${at.toFixed(2)} dur ${(+audio.duration || 0).toFixed(1)}`);
  else if (missing) logEvent("ended-early", `at ${at.toFixed(2)} known ${known.toFixed(1)} dur ${(+audio.duration || 0).toFixed(1)}`);
  if (failed && play.blob && audio.error && audio.error.code === 4) {
    blobPlay.ok = false;
    dropPreload();
  }
  if (failed && !why && audio.error && (audio.error.code === 3 || audio.error.code === 4) && opusFallback(`code ${audio.error.code} at ${at.toFixed(2)}`)) {
    play.tries = 0;
    retryStream(song, at);
    return;
  }
  if (meter.playing && missing && play.tries < RETRY_DELAYS.length) {
    const lighter = failed && document.visibilityState === "hidden" && state.quality === "auto" && meter.playing.tier === "original" ? "normal" : "";
    if (lighter) auto.tier = Math.max(auto.tier, 1);
    retryStream(song, at, lighter);
    return;
  }
  if (!failed && state.repeat === "one") { logEvent("repeat-one", `at ${at.toFixed(2)} known ${known.toFixed(1)}`); seek(0); audio.play().catch(() => {}); return; }
  if (failed && ++adv.fails > 3) { adv.fails = 0; ownPause(); audio.pause(); emit(); return; }
  autoAdvance = true;
  try { next(); } finally { autoAdvance = false; }
}
audio.addEventListener("ended", () => streamOver(false));
audio.addEventListener("error", () => { if (audio.getAttribute("src")) streamOver(true); });
audio.addEventListener("canplay", () => {
  if (!adv.stuck || adv.retried || adv.gen !== play.gen || !audio.paused) return;
  adv.retried = true;
  audio.play().then(() => { adv.stuck = false; }).catch(() => {});
});
audio.addEventListener("playing", () => {
  adv.fails = 0;
  play.okSince = Date.now();
  if (!adv.gen || adv.gen !== play.gen) return;
  adv.gen = 0;
  adv.stuck = false;
  if (!adv.logged && document.visibilityState === "hidden") { adv.logged = true; logEvent("advance-ok", ""); }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && current() && !life.closing) { markPlay(!audio.paused); saveSession(true); }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !adv.stuck || adv.gen !== play.gen || !audio.paused) return;
  adv.stuck = false;
  audio.play().catch(() => {});
});
setInterval(() => {
  if (audio.paused || audio.seeking || play.blob || play.pending || navigator.onLine === false || !current() || !audio.getAttribute("src") || audio.readyState >= 3) {
    stall.at = 0;
    return;
  }
  const t = audio.currentTime || 0;
  const b = bufferedEnd();
  if (!stall.at || t !== stall.t || b > stall.b + 0.05) { Object.assign(stall, { t, b, at: Date.now() }); return; }
  const empty = b - t < 0.5;
  const waited = Date.now() - stall.at;
  if (waited < (empty ? STALL_EMPTY_MS : STALL_MS)) return;
  stall.at = 0;
  logEvent("stall-restart", `waited ${Math.round(waited / 1000)}s ahead ${Math.max(0, b - t).toFixed(1)}s`);
  streamOver(true, "stall");
}, 2000);

function heardOK(t) {
  return t >= play.heard && t - play.heard < 2 + Math.max(0, Date.now() - play.heardAt) / 1000 * (audio.playbackRate || 1);
}

function agentFamily() {
  const ua = navigator.userAgent || "";
  const standalone = navigator.standalone === true || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
  const os = /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : /Mac OS X/.test(ua) ? "mac" : /Windows/.test(ua) ? "windows" : /Linux/.test(ua) ? "linux" : "other";
  const br = /CriOS|Chrome\//.test(ua) ? "chrome" : /FxiOS|Firefox\//.test(ua) ? "firefox" : /Safari\//.test(ua) ? "safari" : "webview";
  return `${os}-${br}${standalone ? "-app" : ""}`;
}

function logEvent(event, detail) {
  const t = audio.currentTime || 0;
  reportJump(t, t, t, event, detail || "");
}

function reportJump(from, to, expected, event = "", detail = "") {
  const song = current();
  const id = song ? song.id : "";
  if (watch.song !== id) Object.assign(watch, { song: id, songSent: 0 });
  if (watch.sent >= 80 || watch.songSent >= 8) return;
  watch.sent += 1;
  watch.songSent += 1;
  const spec = meter.playing || {};
  const body = JSON.stringify({
    track: song ? song.id : "", format: spec.format || "original", kbps: spec.kbps || 0, quality: state.quality,
    from: play.offset + from, to: play.offset + to, expected: play.offset + expected, gap: to - expected,
    visibility: document.visibilityState, stalled: watch.stalled, buffered: play.offset + bufferedEnd(),
    ready: audio.readyState, blob: !!play.blob, offset: play.offset, agent: agentFamily(), event, detail,
  });
  fetch("/api/music/jumplog", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
}

audio.addEventListener("playing", () => {
  if (!startT.live) return;
  startT.live = false;
  if (startT.gen === play.gen) { const ms = performance.now() - startT.at; net.noteStart(ms); }
});

function checkJump() {
  const t = audio.currentTime || 0;
  const now = Date.now();
  if (audio.paused || audio.seeking) { watch.t = -1; return; }
  if (watch.t >= 0) {
    const expected = watch.t + Math.max(0, now - watch.at) / 1000 * (audio.playbackRate || 1);
    if (t < watch.t - 0.75 || t > expected + 0.75) reportJump(watch.t, t, expected);
    if (t < watch.t - 3 && watch.t > 5 && healJump(play.offset + watch.t)) return;
  }
  watch.t = t;
  watch.at = now;
  watch.stalled = false;
}

function healJump(at) {
  const song = current();
  if (!song || audio.paused) return false;
  if (heal.song !== song) Object.assign(heal, { song, n: 0 });
  if (heal.n >= 3) return false;
  heal.n += 1;
  watch.t = -1;
  logEvent("restart-heal", `back to ${at.toFixed(2)} try ${heal.n}`);
  seek(at);
  return true;
}

function checkRewind(t) {
  if (audio.paused || audio.seeking || play.awaitSeek || play.heard <= 5 || t >= play.heard - 3) return;
  const now = Date.now();
  if (now - play.wantSeek < 1500 || now - play.srcAt < 1500) return;
  logEvent("rewind", `to ${(play.offset + t).toFixed(2)} heard ${(play.offset + play.heard).toFixed(2)}`);
  healJump(play.offset + play.heard);
}

function syncSession() {
  if (!("mediaSession" in navigator) || !current()) return;
  const ms = navigator.mediaSession;
  const stalled = audio.readyState < 3 && !audio.paused;
  try { ms.playbackState = audio.paused || stalled ? "paused" : "playing"; } catch {}
  const d = duration();
  if (!d || !ms.setPositionState) return;
  try { ms.setPositionState({ duration: d, position: Math.min(Math.max(0, position()), d), playbackRate: audio.playbackRate || 1 }); } catch {}
}

const rebase = () => { watch.t = -1; };
for (const ev of ["loadstart", "emptied"]) audio.addEventListener(ev, () => {
  if (!current() || !audio.getAttribute("src") || Date.now() - play.srcAt < 1500) return;
  logEvent(`reload-${ev}`, `heard ${(play.offset + play.heard).toFixed(2)} age ${Math.round((Date.now() - play.srcAt) / 1000)}s`);
});
audio.addEventListener("durationchange", () => {
  const song = current();
  const d = audio.duration;
  if (!song || !(+song.duration > 0) || !isFinite(d) || d <= 0 || play.durLogged === play.gen) return;
  if (Math.abs(play.offset + d - song.duration) < 5) return;
  play.durLogged = play.gen;
  logEvent("duration", `element ${(play.offset + d).toFixed(1)} song ${(+song.duration).toFixed(1)}`);
  if (!meter.playing || meter.playing.format !== "opus") return;
  const t = audio.currentTime || 0;
  const at = play.offset + (heardOK(t) ? t : play.heard);
  const resume = !audio.paused;
  const tier = meter.playing.tier;
  const gen = play.gen;
  if (!opusFallback(`duration ${(play.offset + d).toFixed(1)} song ${(+song.duration).toFixed(1)}`)) return;
  setTimeout(() => {
    if (current() !== song || play.gen !== gen) return;
    play.tries = 0;
    startStream(song, tier, at, "opus-fallback");
    if (resume) audio.play().catch(() => {});
    emit();
  }, 0);
});
for (const ev of ["play", "pause", "seeking", "seeked", "emptied", "loadstart", "ratechange"]) audio.addEventListener(ev, rebase);
audio.addEventListener("playing", () => { watch.t = audio.currentTime || 0; watch.at = Date.now(); });
for (const ev of ["play", "pause", "playing", "waiting", "seeked", "ratechange", "loadedmetadata", "durationchange"]) audio.addEventListener(ev, syncSession);

audio.addEventListener("pause", () => { listen.last = -1; report(false); if (!life.closing) markPlay(false); });
audio.addEventListener("play", () => { listen.last = audio.currentTime; report(true); });
audio.addEventListener("seeking", () => { listen.last = -1; });
audio.addEventListener("seeking", () => {
  const t = audio.currentTime || 0;
  if (Date.now() - play.wantSeek < 1500 || play.heard <= 5 || t >= play.heard - 3) return;
  healJump(play.offset + play.heard);
});
audio.addEventListener("seeked", () => { play.heard = audio.currentTime; play.heardAt = Date.now(); });
audio.addEventListener("progress", measure);
audio.addEventListener("playing", () => { meter.started = true; });
audio.addEventListener("playing", () => {
  if (!("mediaSession" in navigator) || !current()) return;
  if (!navigator.mediaSession.metadata) updateSession();
  bindSession();
});
audio.addEventListener("waiting", () => {
  watch.stalled = true;
  if (!meter.started || audio.seeking || state.quality !== "auto") return;
  auto.stalls += 1;
  auto.next = null;
  const song = current();
  if (auto.song !== song) Object.assign(auto, { song, songStalls: 0 });
  auto.songStalls += 1;
  const tier = meter.playing ? TIERS.indexOf(meter.playing.tier) : -1;
  if (auto.songStalls < 2 || tier < 0 || tier >= TIERS.length - 1 || audio.paused || play.pending) return;
  Object.assign(auto, { songStalls: 0, stalls: 0, ups: 0, tier: tier + 1 });
  const at = position();
  logEvent("step-down", `${TIERS[tier]} to ${TIERS[tier + 1]} at ${at.toFixed(2)}`);
  setTimeout(() => {
    if (current() !== song || audio.paused || !meter.playing || meter.playing.tier !== TIERS[tier]) return;
    startStream(song, TIERS[tier + 1], at);
    audio.play().catch(() => {});
    emit();
  }, 0);
});
const life = { closing: false };
function shutdown(e) {
  if (!life.closing) { markPlay(!audio.paused); saveSession(true); }
  if (e.persisted && vizRisky) return;
  report(false);
  life.closing = true;
  play.gen += 1;
  play.pending = false;
  autoAdvance = false;
  startT.live = false;
  adv.stuck = false;
  stall.at = 0;
  ownPause();
  audio.pause();
  preloader.pause();
  if (!e.persisted) {
    audio.removeAttribute("src");
    audio.load();
    dropPreload();
  }
  if ("mediaSession" in navigator) {
    try { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = "none"; } catch {}
  }
}
window.addEventListener("pagehide", shutdown);

audio.addEventListener("pause", () => {
  clearTimeout(intr.timer);
  if (life.closing || audio.ended || !current() || !audio.getAttribute("src") || Date.now() - intr.own < 1500 || Date.now() - route.at < 2500) { intr.on = false; return; }
  Object.assign(intr, { on: true, at: Date.now(), gen: play.gen, song: current(), tries: 0 });
  logEvent("interrupted", `at ${position().toFixed(2)}`);
});
audio.addEventListener("playing", () => { intr.on = false; clearTimeout(intr.timer); });
const route = { at: 0 };
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener("devicechange", () => {
  route.at = Date.now();
  if (intr.on && Math.abs(route.at - intr.at) < 2500) { intr.on = false; clearTimeout(intr.timer); }
});
for (const ev of ["emptied", "ended"]) audio.addEventListener(ev, () => { if (play.gen !== intr.gen) intr.on = false; });
function resumeAfterInterruption(why) {
  clearTimeout(intr.timer);
  if (intr.on && Date.now() - intr.at > INTERRUPT_MAX) intr.on = false;
  if (!intr.on || life.closing || !audio.paused || play.gen !== intr.gen || current() !== intr.song) return;
  const gen = play.gen;
  audio.play().then(() => {
    if (play.gen === gen) logEvent("resumed", `${why} try ${intr.tries}`);
  }).catch(() => {
    if (!intr.on || play.gen !== gen || intr.tries >= 6) return;
    intr.tries += 1;
    intr.timer = setTimeout(() => resumeAfterInterruption(why), 700 * intr.tries);
  });
}
const resumeSoon = (why) => () => { if (document.visibilityState === "visible") setTimeout(() => resumeAfterInterruption(why), 300); };
document.addEventListener("visibilitychange", resumeSoon("visible"));
window.addEventListener("focus", resumeSoon("focus"));
window.addEventListener("pageshow", resumeSoon("pageshow"));
if (navigator.audioSession && "onstatechange" in navigator.audioSession) {
  const sess = { last: navigator.audioSession.state };
  navigator.audioSession.addEventListener("statechange", () => {
    const st = navigator.audioSession.state;
    const was = sess.last;
    sess.last = st;
    if (was === "interrupted" && st !== "interrupted") setTimeout(() => resumeAfterInterruption("session"), 300);
  });
}

function markPlay(playing) {
  const song = current();
  lastPlay.at = Date.now();
  store.set(LAST_PLAY_KEY, JSON.stringify({ id: song ? song.id : "", pos: Math.round(position()), at: lastPlay.at, playing: playing && !!song }));
}

const startedWith = (() => {
  let last = null;
  try { last = JSON.parse(store.get(LAST_PLAY_KEY) || "null"); } catch {}
  if (!last || !last.id) return null;
  if (last.playing) store.set(LAST_PLAY_KEY, JSON.stringify({ ...last, playing: false }));
  return last;
})();

const SESSION_KEY = "bm.session";
const SESSION_MAX_AGE = 12 * 3600 * 1000;
const SESSION_LIVE = 120 * 1000;
const SESSION_SONGS = 500;
const session = { user: "", sig: "", restored: false };

function saveSession(force = false) {
  if (!session.user) return;
  const q = state.queue;
  const sig = `${state.index}|${state.shuffle}|${state.repeat}|${q.map((s) => s.id + (tags.has(s) ? "+" + tags.get(s).batch : "")).join(",")}`;
  if (!force && sig === session.sig) return;
  session.sig = sig;
  if (!q.length || state.index < 0) { try { localStorage.removeItem(SESSION_KEY); } catch {} return; }
  const lo = Math.max(0, Math.min(state.index - 100, q.length - SESSION_SONGS));
  const hi = Math.min(q.length, lo + SESSION_SONGS);
  const songs = q.slice(lo, hi).map((s) => {
    const e = tags.get(s);
    return e ? { ...s, _m: [e.batch, e.size] } : s;
  });
  const order = state.shuffle ? state.order.filter((i) => i >= lo && i < hi).map((i) => i - lo) : [];
  store.set(SESSION_KEY, JSON.stringify({ user: session.user, at: Date.now(), index: state.index - lo, shuffle: state.shuffle, repeat: state.repeat, order, songs }));
}
listeners.add(() => saveSession());

export function forgetSession() {
  session.user = "";
  session.sig = "";
  try { localStorage.removeItem(SESSION_KEY); localStorage.removeItem(LAST_PLAY_KEY); } catch {}
}

export function restoreSession(user) {
  if (!user) return;
  const first = !session.restored;
  session.restored = true;
  if (state.index >= 0) { session.user = user; saveSession(true); return; }
  let saved = null;
  try { saved = JSON.parse(store.get(SESSION_KEY) || "null"); } catch {}
  const last = startedWith;
  const startNote = (what) => {
    if (!first || !last || !last.playing) return;
    const age = Math.round((Date.now() - (+last.at || 0)) / 1000);
    if (age < 0 || age > 900) return;
    logEvent("page-start", `was ${String(last.id).slice(0, 24)} at ${+last.pos || 0} age ${age}s ${document.visibilityState} ${what}`);
  };
  const ok = saved && saved.user === user && Array.isArray(saved.songs) && saved.songs.length && Date.now() - (+saved.at || 0) < SESSION_MAX_AGE;
  if (!ok) {
    if (saved && saved.user !== user) try { localStorage.removeItem(SESSION_KEY); } catch {}
    session.user = user;
    startNote("restored none");
    return;
  }
  const remap = new Map();
  const songs = saved.songs.filter((s) => s && s.id).map((s) => {
    const { _m, ...song } = s;
    if (!Array.isArray(_m)) return song;
    if (!remap.has(_m[0])) remap.set(_m[0], ++batches);
    tags.set(song, { manual: true, batch: remap.get(_m[0]), size: +_m[1] || 1 });
    return song;
  });
  const index = Math.min(Math.max(0, +saved.index || 0), songs.length - 1);
  state.queue = songs;
  state.index = index;
  state.shuffle = !!saved.shuffle;
  state.repeat = ["off", "all", "one"].includes(saved.repeat) ? saved.repeat : "off";
  const order = Array.isArray(saved.order) ? saved.order : [];
  if (state.shuffle && order.length === songs.length && order[0] === index && new Set(order).size === songs.length && order.every((i) => i >= 0 && i < songs.length)) state.order = order;
  else rebuildOrder();
  const song = songs[index];
  let from = last && last.id === song.id && Date.now() - (+last.at || 0) < SESSION_MAX_AGE ? Math.max(0, +last.pos || 0) : 0;
  if (+song.duration > 0 && from >= +song.duration - 3) from = 0;
  const live = !!(last && last.playing && last.id === song.id && Date.now() - (+last.at || 0) < SESSION_LIVE);
  session.user = user;
  load(index, live, from);
  startNote(`restored ${from}${live ? " autoplay" : ""}`);
}
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  life.closing = false;
  if (!current()) return;
  updateSession();
  bindSession();
  syncSession();
});
audio.addEventListener("play", () => { if (life.closing) { ownPause(); audio.pause(); } });
audio.addEventListener("timeupdate", () => {
  const song = current();
  if (!song) return;
  const t = audio.currentTime;
  checkJump();
  checkRewind(t);
  if (heardOK(t)) play.heard = t;
  if (play.tries && play.okSince && !audio.paused && Date.now() - play.okSince > 30000) play.tries = 0;
  play.heardAt = Date.now();
  if (listen.last >= 0 && t > listen.last && t - listen.last < 2) listen.secs += t - listen.last;
  listen.last = t;
  if (!audio.paused && Date.now() - listen.sent > 30000) report(true);
  const d = duration();
  const p = position();
  if (!audio.paused && Date.now() - lastPlay.at > 5000) markPlay(true);
  if (!state.scrobbled && d > 30 && (p >= d / 2 || p >= 240)) {
    state.scrobbled = true;
    fetch(`/api/music/scrobble/${encodeURIComponent(song.id)}`, { method: "POST" }).catch(() => {});
  }
  if (d && p > 3 && (meter.done || d - p < 90)) preloadNext();
});
for (const ev of ["play", "pause", "loadedmetadata", "durationchange", "seeking", "seeked", "emptied"]) audio.addEventListener(ev, emit);

const mobileVolume = (() => {
  if (/iPhone|iPad|iPod|Android/.test(navigator.userAgent || "") || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return true;
  try { return matchMedia("(pointer: coarse)").matches && matchMedia("(hover: none)").matches; } catch { return false; }
})();
const vol = (() => {
  let v = 25, m = false;
  if (mobileVolume) return { v: 100, m: false };
  try { const n = parseInt(localStorage.getItem("bm.volume"), 10); if (n >= 0 && n <= 100) v = n; m = localStorage.getItem("bm.muted") === "1"; } catch {}
  return { v, m };
})();
function applyVolume() {
  audio.volume = vol.v / 100;
  audio.muted = vol.m;
  preloader.volume = vol.v / 100;
  try { localStorage.setItem("bm.volume", String(vol.v)); localStorage.setItem("bm.muted", vol.m ? "1" : "0"); } catch {}
}
applyVolume();
const volumeSettable = (() => {
  if (/iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return false;
  try { const t = new Audio(); t.volume = 0.5; return t.volume === 0.5; } catch { return false; }
})();

const SVG = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
const SETTING_TAGS = { auto: "AUTO", original: "ORIG", normal: "NORM", low: "LOW" };
const LOSSLESS = new Set(["flac", "wav", "alac", "ape", "wv", "aif", "aiff"]);
function streamTag(info) {
  const set = SETTING_TAGS[state.quality] || "AUTO";
  if (!info) return set;
  if (info.format) return `${set} · ${info.format.toUpperCase()} ${info.kbps}`;
  const suf = (info.suffix || "").toLowerCase();
  const name = suf ? suf.toUpperCase() : "FILE";
  return `${set} · ${name}${info.known && !LOSSLESS.has(suf) ? ` ${info.kbps}` : ""}`;
}

function volumeControl() {
  const btn = h("button", { type: "button", class: "pb-b sm vol", "aria-haspopup": "true", "aria-expanded": "false" });
  const range = h("input", { type: "range", min: 0, max: 100, step: 1, "aria-label": t("player.volumeLabel") });
  const mute = h("button", { type: "button", class: "pb-b sm vol mute" });
  const pop = h("div", { class: "pb-vol-pop", hidden: true }, range, mute);
  const wrap = h("div", { class: "pb-vol" }, btn, pop);
  const level = () => (vol.m || vol.v === 0 ? "mute" : vol.v < 50 ? "low" : "high");
  const paint = () => {
    btn.dataset.level = level();
    mute.dataset.level = vol.m ? "high" : "mute";
    const label = vol.m ? t("player.unmute") : volumeSettable ? t("player.volume", { v: vol.v }) : t("player.mutePhone");
    btn.title = volumeSettable ? label : vol.m ? t("player.unmutePhone") : t("player.mutePhone");
    btn.setAttribute("aria-label", volumeSettable ? (vol.m ? t("player.volumeMuted") : t("player.volume", { v: vol.v })) : btn.title);
    if (!volumeSettable) btn.setAttribute("aria-pressed", String(vol.m)); else btn.removeAttribute("aria-pressed");
    mute.title = vol.m ? t("player.unmute") : t("player.mute");
    mute.setAttribute("aria-label", mute.title);
    mute.setAttribute("aria-pressed", String(vol.m));
    range.value = String(vol.m ? 0 : vol.v);
    range.setAttribute("aria-valuenow", range.value);
    range.setAttribute("aria-valuetext", vol.m ? t("player.volumeMuted") : vol.v + "%");
    range.style.setProperty("--p", String(+range.value / 100));
  };
  const toggleMute = () => {
    if (vol.m || vol.v > 0 || !volumeSettable) vol.m = !vol.m; else { vol.v = 25; vol.m = false; }
    applyVolume(); paint();
  };
  const open = (on) => {
    pop.hidden = !on;
    btn.setAttribute("aria-expanded", String(on));
    if (on) { document.addEventListener("pointerdown", outside, true); document.addEventListener("keydown", esc, true); range.focus(); }
    else { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", esc, true); }
  };
  const outside = (e) => { if (!wrap.contains(e.target)) open(false); };
  const esc = (e) => { if (e.key === "Escape") { e.preventDefault(); open(false); btn.focus(); } };
  btn.addEventListener("click", () => { if (!volumeSettable) toggleMute(); else open(pop.hidden); });
  mute.addEventListener("click", toggleMute);
  range.addEventListener("input", () => { vol.v = +range.value; vol.m = false; applyVolume(); paint(); });
  wrap.addEventListener("wheel", (e) => { if (!volumeSettable) return; e.preventDefault(); vol.v = Math.max(0, Math.min(100, vol.v + (e.deltaY < 0 ? 5 : -5))); vol.m = false; applyVolume(); paint(); }, { passive: false });
  if (!volumeSettable) btn.removeAttribute("aria-haspopup"), btn.removeAttribute("aria-expanded");
  paint();
  return wrap;
}

function castButton() {
  if (!window.WebKitPlaybackTargetAvailabilityEvent || typeof audio.webkitShowPlaybackTargetPicker !== "function") return null;
  const b = h("button", { type: "button", class: "pb-b sm cast", hidden: true });
  const paint = () => {
    const on = !!audio.webkitCurrentPlaybackTargetIsWireless;
    const label = on ? t("player.castOn") : t("player.cast");
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", label);
    b.title = label;
  };
  audio.addEventListener("webkitplaybacktargetavailabilitychanged", (e) => { b.hidden = e.availability !== "available" && !audio.webkitCurrentPlaybackTargetIsWireless; });
  audio.addEventListener("webkitcurrentplaybacktargetiswirelesschanged", paint);
  b.addEventListener("click", () => { try { audio.webkitShowPlaybackTargetPicker(); } catch {} });
  paint();
  return b;
}

function fitMarquee(box, span) {
  box.classList.remove("run");
  if (box.childNodes.length > 1) box.lastChild.remove();
  span.style.removeProperty("--mq-gap");
  if (!span.textContent) return;
  void box.offsetWidth;
  const px = Math.max(1, Math.round(parseFloat(getComputedStyle(box).fontSize) / 10));
  const unit = px * Math.max(1, Math.round(6 / px));
  const textW = span.getBoundingClientRect().width;
  const total = Math.ceil((textW + Math.max(40, box.clientWidth - textW)) / unit) * unit;
  const gap = total - textW;
  span.style.setProperty("--mq-gap", `${gap}px`);
  const copy = h("span", { class: "mq-t", "aria-hidden": "true" }, span.textContent);
  copy.style.setProperty("--mq-gap", `${gap}px`);
  box.append(copy);
  box.classList.add("run");
  const w = total;
  box.style.setProperty("--mq-w", `${w}px`);
  box.style.setProperty("--mq-steps", String(Math.max(1, w / unit)));
  box.style.setProperty("--mq-dur", `${Math.max(4, w / 40).toFixed(1)}s`);
}

function setMarquee(box, span, text) {
  if (span.textContent === text && box.dataset.fit === String(box.clientWidth)) return;
  span.textContent = text;
  box.dataset.ghost = text.replace(/\S/g, "8");
  box.dataset.fit = String(box.clientWidth);
  fitMarquee(box, span);
  if (!box._mqObs && window.ResizeObserver) {
    let lastW = box.clientWidth;
    box._mqObs = new ResizeObserver(() => { if (box.clientWidth !== lastW) { lastW = box.clientWidth; box.dataset.fit = String(lastW); fitMarquee(box, span); } });
    box._mqObs.observe(box);
  }
}

export function renderBar(opts = {}) {
  const titleText = h("span", { class: "mq-t" });
  const title = h("div", { class: "pb-title mq" }, titleText);
  const sub = h("div", { class: "pb-sub" });
  const info = h("a", { class: "pb-info", "aria-label": t("player.openAlbum") }, title, sub);
  const pos = h("span", { class: "bar-time" }, "0:00");
  const dur = h("span", { class: "bar-time" }, "0:00");
  const range = h("input", { type: "range", min: 0, max: 0, step: "any", value: 0, "aria-label": t("player.seek") });
  let dragging = false;
  const paintSeek = () => { const m = +range.max; range.style.setProperty("--p", String(m > 0 ? Math.min(1, Math.max(0, +range.value / m)) : 0)); };
  range.addEventListener("input", () => { dragging = true; pos.textContent = fmtTime(+range.value); paintSeek(); });
  range.addEventListener("change", () => { dragging = false; seek(+range.value); });
  const btn = (label, cls, fn) => h("button", { type: "button", class: `pb-b ${cls}`, "aria-label": label, title: label, onclick: fn });
  const prevB = btn(t("player.previous"), "prev", prev);
  const playB = btn(t("player.play"), "play big", toggle);
  const nextB = btn(t("player.next"), "next", next);
  const shuffleB = btn(t("player.shuffle"), "sm shuffle", toggleShuffle);
  const repeatB = btn(t("player.repeat"), "sm repeat", cycleRepeat);
  const heartB = heartButton(null, "song", { cls: "pb-b sm bar-heart", get: current, onUnauthorized: opts.onUnauthorized });
  const rateB = h("button", { type: "button", class: "pb-rate", "aria-haspopup": "true" });
  rateB.addEventListener("click", (e) => { e.stopPropagation(); if (full) setFull(false); if (opts.onQuality) opts.onQuality(); });

  const labelImg = h("img", { alt: "", decoding: "async", draggable: "false" });
  const rim = svgEl("svg", { viewBox: "0 0 40 40", "aria-hidden": "true" });
  rim.append(
    svgEl("circle", { cx: 20, cy: 20, r: 20, fill: "#0b0c14" }),
    svgEl("circle", { cx: 20, cy: 20, r: 19.2, fill: "#ffffff" }),
    svgEl("circle", { cx: 20, cy: 20, r: 18.6, fill: "#0b0c14" }));
  const label = h("div", { class: "pb-label" }, labelImg, h("span", { class: "hole" }));
  const disc = h("button", { type: "button", class: "pb-disc" }, h("div", { class: "pb-spin" }, rim, label));

  const expandB = btn(t("player.expand"), "sm expand", () => setFull(true));
  const artistB = h("a", { class: "pb-artist" });
  const collapseB = h("button", { type: "button", class: "pb-collapse", "aria-label": t("player.collapse"), title: t("player.collapse"), onclick: () => setFull(false) });
  const head = h("div", { class: "pb-head" }, artistB, collapseB, h("span", { class: "pb-esc", "aria-hidden": "true" }, "Esc"));

  const bar = h("footer", { class: "player pb", hidden: true },
    head,
    h("div", { class: "pb-bay" }, disc),
    h("div", { class: "pb-tab" }, prevB, playB, nextB),
    h("div", { class: "pb-main" },
      h("div", { class: "pb-screen" }, info, h("div", { class: "pb-chips" }, netChip(net), rateB)),
      h("div", { class: "bar-seek" }, pos, range, dur),
      h("div", { class: "pb-btns" }, h("i", { class: "pb-grille" }), heartB, repeatB, shuffleB, castButton(), mobileVolume ? null : volumeControl(), expandB, h("i", { class: "pb-grille" }))));

  bar.append(renderViz(audio, bar));

  const setMin = (on) => {
    bar.classList.toggle("min", on);
    store.set("bm.pbMin", on ? "1" : "0");
  };
  const minB = h("button", { type: "button", class: "pb-min", "aria-label": t("player.minimize"), title: t("player.minimize"), onclick: () => setMin(true) });
  const restoreB = h("button", { type: "button", class: "pb-restore", "aria-label": t("player.restore"), title: t("player.restore"), onclick: () => setMin(false) });
  bar.append(minB, restoreB);
  setMin(store.get("bm.pbMin") === "1");
  window.addEventListener("bm:pbshow", () => setMin(false));
  swipeToClose("footer.player.pb:not(.min):not(.full):not(.tucked):not([hidden])", "down", () => setMin(true), { snap: true, ignore: "button:not(.pb-disc), a, [role=slider], .bar-seek, .vol, [aria-haspopup], .qpanel, .pb-vol-pop, .pb-net-pop, .pb-chips" });

  swipeToClose("footer.player.pb.full:not([hidden])", "down", () => { if (narrow.matches) setFull(false); }, { snap: true, ignore: "button:not(.pb-disc), a, [role=slider], .bar-seek, .vol, [aria-haspopup], .qpanel, .pb-vol-pop, .pb-net-pop, .pb-chips" });
  const narrow = window.matchMedia ? window.matchMedia("(max-width: 760px)") : { matches: false };
  const reducedMotion = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  let full = false;
  let settle = 0;
  let pendingNav = "";
  const queueOpen = () => !!bar.querySelector(".qpanel:not([hidden])");
  const closeQueue = () => { const x = bar.querySelector(".qp-x"); if (x) x.click(); };
  const slide = (open) => {
    clearTimeout(settle);
    bar.classList.remove("dragging");
    if (open) {
      if (!bar.classList.contains("full")) { bar.style.setProperty("--y", `${window.innerHeight}px`); bar.classList.add("full"); void bar.offsetHeight; }
      bar.style.setProperty("--y", "0px");
      return;
    }
    if (!bar.classList.contains("full")) return;
    bar.style.setProperty("--y", `${window.innerHeight}px`);
    settle = setTimeout(() => { bar.classList.remove("full"); bar.style.removeProperty("--y"); }, reducedMotion() ? 0 : 320);
  };
  const setFull = (on, fromHistory = false) => {
    if (on && !current()) return;
    if (full === on) { slide(on); return; }
    full = on;
    slide(on);
    if (on) {
      bar.setAttribute("role", "dialog");
      bar.setAttribute("aria-modal", "true");
      bar.setAttribute("aria-label", t("player.fullView"));
    } else {
      bar.removeAttribute("role");
      bar.removeAttribute("aria-modal");
      bar.removeAttribute("aria-label");
    }
    if (bar.parentElement) for (const el of bar.parentElement.children) if (el !== bar) el.inert = on;
    if (on) {
      if (bar.classList.contains("tucked")) { bar.classList.remove("tucked"); paint(); }
      if (!fromHistory) history.pushState({ bmFull: true }, "");
      collapseB.focus({ preventScroll: true });
    } else {
      if (!fromHistory && history.state && history.state.bmFull) history.back();
      if (expandB.offsetParent) expandB.focus({ preventScroll: true });
    }
  };
  const goTo = (href) => {
    if (history.state && history.state.bmFull) { pendingNav = href; history.back(); }
    else { setFull(false, true); location.hash = href; }
  };
  const navFromFull = (e) => {
    if (!full) return;
    const href = e.currentTarget.getAttribute("href");
    if (!href) return;
    e.preventDefault();
    goTo(href);
  };
  sub.addEventListener("click", (e) => {
    const el = e.target.closest(".pb-sub-artist");
    if (!el || !el.dataset.href) return;
    e.preventDefault();
    e.stopPropagation();
    if (full) goTo(el.dataset.href);
    else location.hash = el.dataset.href;
  });
  artistB.addEventListener("click", navFromFull);
  info.addEventListener("click", navFromFull);
  window.addEventListener("popstate", () => {
    if (!full || (history.state && history.state.bmFull)) return;
    if (queueOpen()) { closeQueue(); history.pushState({ bmFull: true }, ""); return; }
    setFull(false, true);
    if (pendingNav) { const to = pendingNav; pendingNav = ""; location.hash = to; }
  });
  window.addEventListener("hashchange", () => { if (full) setFull(false, true); });
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (full && e.key === "Escape") {
      if (queueOpen() || bar.querySelector(".pb-vol-pop:not([hidden]), .pb-net-pop:not([hidden])")) return;
      setFull(false);
      return;
    }
    if (full && e.key === "Tab") {
      const items = [...bar.querySelectorAll("a[href], button, input, [tabindex='0']")].filter((el) => !el.disabled && el.offsetParent && !el.closest("[hidden]"));
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      return;
    }
    if ((e.key === "f" || e.key === "F") && !e.shiftKey && !bar.hidden) {
      const tg = e.target;
      if (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName))) return;
      e.preventDefault();
      setFull(!full);
    }
  });

  let drag = null;
  let swallow = false;
  bar.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    if (e.target.closest("input, .qpanel, .pb-vol-pop, .pb-net-pop, .pb-chips")) return;
    if (full && !e.target.closest(".pb-head, .pb-bay")) return;
    if (!full && !narrow.matches) return;
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t: e.timeStamp, y: e.clientY, on: false, from: full };
  });
  window.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y0;
    if (!drag.on) {
      if (Math.abs(dy) < 10 || Math.abs(dy) < Math.abs(e.clientX - drag.x0)) return;
      if (drag.from ? dy < 0 : dy > 0) { drag = null; return; }
      drag.on = true;
      swallow = true;
      clearTimeout(settle);
      bar.classList.add("full", "dragging");
    }
    const vh = window.innerHeight;
    const y = drag.from ? Math.max(0, dy) : Math.min(vh, Math.max(0, e.clientY));
    bar.style.setProperty("--y", `${y}px`);
    drag.v = (e.clientY - drag.y) / Math.max(1, e.timeStamp - drag.t);
    drag.y = e.clientY;
    drag.t = e.timeStamp;
    drag.p = 1 - y / vh;
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.on) return;
    const v = d.v || 0;
    const open = d.from ? !(v > 0.5 || d.p < 0.7) : (v < -0.5 || d.p > 0.3);
    if (e.type === "pointercancel") setFull(d.from, false);
    else if (open === full) slide(open);
    else setFull(open);
    setTimeout(() => { swallow = false; }, 0);
  };
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);
  bar.addEventListener("click", (e) => { if (swallow) { swallow = false; e.preventDefault(); e.stopPropagation(); } }, true);

  const setTucked = (on) => {
    if (full && on) return;
    if (bar.classList.contains("tucked") === on) return;
    bar.classList.toggle("tucked", on);
    paint();
  };
  disc.addEventListener("click", () => { if (narrow.matches && bar.classList.contains("min")) setMin(false); else if (bar.classList.contains("tucked")) setTucked(false); else toggle(); });
  let lastY = window.scrollY;
  let holdUntil = 0;
  window.addEventListener("bm:tuck", () => {
    if (!narrow.matches) return;
    holdUntil = Date.now() + 600;
    setTucked(true);
  });
  window.addEventListener("scroll", () => {
    const y = window.scrollY;
    if (Date.now() < holdUntil) { lastY = y; return; }
    if (!narrow.matches) setTucked(false);
    else if (y <= 0) { if (y < lastY - 6) setTucked(false); }
    else if (y > lastY + 6) setTucked(true);
    else if (y < lastY - 6) setTucked(false);
    lastY = y;
  }, { passive: true });

  const paintSpin = () => bar.classList.toggle("spinning", !audio.paused && audio.readyState >= 3 && !!current());
  for (const ev of ["play", "playing", "pause", "waiting", "stalled", "canplay", "emptied", "ended", "seeking", "seeked"]) audio.addEventListener(ev, paintSpin);

  let lastCover = null;
  const paint = () => {
    const song = current();
    bar.hidden = !song;
    paintSpin();
    if (!song) { if (full) setFull(false); return; }
    const name = song.title || t("player.unknownTitle");
    setMarquee(title, titleText, name);
    const subKey = [song.artist, song.artistId, song.album].join("|");
    if (sub.dataset.key !== subKey) {
      sub.dataset.key = subKey;
      sub.replaceChildren(
        song.artist && song.artistId
          ? h("span", { class: "pb-sub-artist", "data-href": `#/library/artist/${encodeURIComponent(song.artistId)}`, title: t("player.goArtist", { name: song.artist }) }, song.artist)
          : song.artist || "",
        song.album ? `${song.artist ? " · " : ""}${song.album}` : "");
    }
    const what = bar.classList.contains("tucked") ? t("player.showDisc") : isPlaying() ? t("player.pause") : t("player.play");
    disc.setAttribute("aria-label", `${what}: ${name}${song.artist ? `, ${song.artist}` : ""}`);
    if (heartB.dataset.id !== song.id) retarget(heartB, song);
    const ids = [...new Set((song.albumId ? [song.albumId] : [song.coverArt]).filter(Boolean))];
    const key = ids.join("|");
    if (lastCover !== key) {
      lastCover = key;
      const tryNext = (i) => {
        if (i >= ids.length) { labelImg.removeAttribute("src"); labelImg.hidden = true; return; }
        labelImg.hidden = false;
        labelImg.onerror = () => tryNext(i + 1);
        labelImg.src = coverURL(ids[i], 256);
      };
      tryNext(0);
    }
    if (song.artistId) { artistB.href = `#/library/artist/${encodeURIComponent(song.artistId)}`; artistB.hidden = false; }
    else { artistB.removeAttribute("href"); artistB.hidden = true; }
    artistB.textContent = song.artist || "";
    artistB.title = song.artist || "";
    artistB.setAttribute("aria-label", t("player.goArtist", { name: song.artist || "" }));
    if (song.albumId) info.href = `#/library/album/${encodeURIComponent(song.albumId)}`;
    else info.removeAttribute("href");
    const si = streamInfo();
    rateB.textContent = streamTag(si);
    const down = !!si && si.auto && si.tier !== "original";
    rateB.classList.toggle("down", down);
    const tier = t(`quality.${si ? si.tier : "auto"}`);
    const tip = si ? `${t(si.auto ? "player.autoQuality" : "player.fixedQuality", { tier })}${si.format ? `, ${si.format} ${si.kbps} kbps` : `, ${t("quality.originalFile")}`}${down ? ` ${t("player.steppedDown")}` : ""}` : t("settings.quality");
    rateB.title = t("player.tapToChange", { tip });
    rateB.setAttribute("aria-label", t("player.rateLabel", { tag: rateB.textContent }));
    const s = settings();
    playB.classList.toggle("pause", isPlaying());
    playB.setAttribute("aria-label", isPlaying() ? t("player.pause") : t("player.play"));
    playB.title = isPlaying() ? t("player.pause") : t("player.play");
    shuffleB.classList.toggle("on", s.shuffle);
    shuffleB.setAttribute("aria-pressed", String(s.shuffle));
    repeatB.classList.toggle("on", s.repeat !== "off");
    repeatB.dataset.mode = s.repeat;
    repeatB.title = t(`player.repeat.${s.repeat}`);
    repeatB.setAttribute("aria-label", repeatB.title);
    const d = duration();
    const at = d ? Math.min(position(), d) : position();
    range.max = String(d);
    range.disabled = !d;
    dur.textContent = fmtTime(d);
    if (!dragging) { range.value = String(at); pos.textContent = fmtTime(at); }
    paintSeek();
  };
  onChange(paint);
  audio.addEventListener("timeupdate", paint);
  paint();
  return bar;
}
