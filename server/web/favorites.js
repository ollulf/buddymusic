import { t } from "./i18n.js";
import { h, api, Unauthorized, cover } from "./dom.js";
import { albumCard, songRow } from "./library.js";
import { isStarred } from "./favs.js";
import * as player from "./player.js";

const CONCEPTS = ["a", "b", "c", "d"];
const FV_KEY = "bm.favConcept";

function concept() {
  const q = new URLSearchParams(location.search).get("fv");
  if (q === "off") localStorage.removeItem(FV_KEY);
  else if (CONCEPTS.includes(q)) localStorage.setItem(FV_KEY, q);
  const v = localStorage.getItem(FV_KEY);
  return CONCEPTS.includes(v) ? v : null;
}

const viewKey = (c) => `bm.favView.${c}`;
const savedView = (c) => (localStorage.getItem(viewKey(c)) === "albums" ? "albums" : "songs");

function songsBlock(songs, opts, withTitle) {
  const live = () => songs.filter((s) => isStarred(s, "song"));
  return h("section", {},
    withTitle ? h("h2", {}, t("favorites.songs", { n: songs.length })) : null,
    songs.length
      ? [h("div", { class: "actions fav-actions" },
          h("button", { class: "primary", onclick: () => { const l = live(); if (l.length) player.playList(l, 0); } }, t("favorites.playAll")),
          h("button", { onclick: () => { const l = live(); if (l.length) { player.playList(l, Math.floor(Math.random() * l.length)); if (!player.settings().shuffle) player.toggleShuffle(); } } }, t("player.shuffle")),
          h("button", { onclick: () => { const l = live(); if (l.length) player.addToQueue(l); } }, t("song.addToQueue"))),
        h("ol", { class: "songs" }, songs.map((_, i) => songRow(songs, i, { showArtist: true, showCover: true, onUnauthorized: opts.onUnauthorized })))]
      : h("p", { class: "card muted" }, t("favorites.noSongs")));
}

function albumsBlock(albums, withTitle) {
  return h("section", {},
    withTitle ? h("h2", {}, t("favorites.albums", { n: albums.length })) : null,
    albums.length
      ? h("div", { class: "grid" }, albums.map(albumCard))
      : h("p", { class: "card muted" }, t("favorites.noAlbums")));
}

function crateBlock(albums) {
  if (!albums.length) return h("section", {}, h("p", { class: "card muted" }, t("favorites.noAlbums")));
  const sleeves = albums.map((al) =>
    h("a", { class: "fv-sleeve", href: `#/library/album/${encodeURIComponent(al.id)}`, title: [al.name, al.artist].filter(Boolean).join(" · ") },
      cover(al.coverArt || al.id, 300, "art"),
      h("span", { class: "fv-sleeve-name" }, al.name || al.title || ""),
      h("span", { class: "fv-sleeve-sub" }, al.artist || "")));
  return h("section", {},
    h("div", { class: "fv-crate", role: "list", "aria-label": t("favorites.crate") },
      h("div", { class: "fv-crate-row" }, sleeves),
      h("div", { class: "fv-crate-front" })),
    h("div", { class: "grid fv-crate-grid" }, albums.map(albumCard)));
}

function swipeArea(el, get, set) {
  let s = null;
  el.addEventListener("touchstart", (e) => {
    s = null;
    if (e.touches.length !== 1 || e.target.closest(".fv-crate, input, textarea, select")) return;
    s = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, { passive: true });
  el.addEventListener("touchend", (e) => {
    if (!s) return;
    const p = e.changedTouches[0];
    const dx = p.clientX - s.x, dy = p.clientY - s.y;
    s = null;
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0 && get() === "songs") set("albums");
    if (dx > 0 && get() === "albums") set("songs");
  }, { passive: true });
}

function switcher(c, counts, get, set) {
  const label = (v) => t(v === "songs" ? "favorites.songs" : "favorites.albums", { n: counts[v] });
  const btn = (v, cls, kids) => {
    const b = h("button", { type: "button", role: "tab", class: cls, "data-v": v, onclick: () => set(v) }, kids);
    return b;
  };
  if (c === "a") {
    return h("div", { class: "fv-seg", role: "tablist", "aria-label": t("favorites.view") },
      h("span", { class: "fv-seg-thumb" }),
      btn("songs", "fv-seg-btn", label("songs")),
      btn("albums", "fv-seg-btn", label("albums")));
  }
  if (c === "b") {
    return h("div", { class: "fv-tabs", role: "tablist", "aria-label": t("favorites.view") },
      btn("songs", "fv-tab", [h("span", {}, t("favorites.songs", { n: "" }).replace(/\s*\(\)\s*/, "")), h("span", { class: "fv-count" }, String(counts.songs))]),
      btn("albums", "fv-tab", [h("span", {}, t("favorites.albums", { n: "" }).replace(/\s*\(\)\s*/, "")), h("span", { class: "fv-count" }, String(counts.albums))]));
  }
  if (c === "c") {
    const chip = (v, icon) => btn(v, "fv-chip", [
      h("span", { class: "fv-chip-ico", "aria-hidden": "true" }, icon),
      h("span", { class: "fv-chip-n" }, String(counts[v])),
      h("span", { class: "fv-chip-l" }, t(v === "songs" ? "favorites.songs" : "favorites.albums", { n: "" }).replace(/\s*\(\)\s*/, ""))]);
    return h("div", { class: "fv-chips", role: "tablist", "aria-label": t("favorites.view") }, chip("songs", "♫"), chip("albums", "▣"));
  }
  return vinylSwitch(counts, get, set);
}

function vinylSwitch(counts, get, set) {
  const name = (v) => t(v === "songs" ? "favorites.songs" : "favorites.albums", { n: "" }).replace(/\s*\(\)\s*/, "");
  const disc = h("div", { class: "fv-disc", role: "slider", tabindex: "0", "aria-label": t("favorites.swipeHint"), "aria-valuemin": "0", "aria-valuemax": "1" },
    h("span", { class: "fv-disc-label" }));
  const track = h("div", { class: "fv-deck" },
    h("button", { type: "button", class: "fv-end fv-end-songs", "data-v": "songs", onclick: () => set("songs") },
      h("span", { class: "fv-sleeve-ico", "aria-hidden": "true" }), h("span", {}, name("songs")), h("b", {}, String(counts.songs))),
    h("div", { class: "fv-groove" }, disc),
    h("button", { type: "button", class: "fv-end fv-end-albums", "data-v": "albums", onclick: () => set("albums") },
      h("span", { class: "fv-box-ico", "aria-hidden": "true" }), h("span", {}, name("albums")), h("b", {}, String(counts.albums))));
  let drag = null;
  const groove = track.querySelector(".fv-groove");
  disc.addEventListener("pointerdown", (e) => {
    const r = groove.getBoundingClientRect();
    drag = { x0: e.clientX, start: get() === "albums" ? 1 : 0, w: Math.max(1, r.width - disc.offsetWidth), moved: false };
    disc.setPointerCapture(e.pointerId);
    disc.classList.add("dragging");
  });
  disc.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x0;
    if (Math.abs(dx) > 4) drag.moved = true;
    const p = Math.min(1, Math.max(0, drag.start + dx / drag.w));
    drag.p = p;
    disc.style.setProperty("--p", p.toFixed(3));
  });
  const end = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    disc.classList.remove("dragging");
    disc.style.removeProperty("--p");
    if (!d.moved) set(get() === "songs" ? "albums" : "songs");
    else set((d.p ?? d.start) > 0.5 ? "albums" : "songs");
  };
  disc.addEventListener("pointerup", end);
  disc.addEventListener("pointercancel", end);
  disc.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") set("albums");
    if (e.key === "ArrowLeft") set("songs");
  });
  return h("div", { class: "fv-vinyl" }, track, h("p", { class: "fv-hint muted" }, t("favorites.swipeHint")));
}

function renderConcept(container, c, songs, albums, opts) {
  let view = savedView(c);
  const counts = { songs: songs.length, albums: albums.length };
  const body = h("div", { class: "fv-body" });
  const root = h("div", { class: `fv fv-${c}` });
  const get = () => view;
  const paint = () => {
    root.dataset.view = view;
    for (const b of root.querySelectorAll("[data-v]")) {
      const on = b.dataset.v === view;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    }
    const disc = root.querySelector(".fv-disc");
    if (disc) disc.setAttribute("aria-valuenow", view === "albums" ? "1" : "0");
    body.replaceChildren(view === "songs" ? songsBlock(songs, opts, false) : c === "d" ? crateBlock(albums) : albumsBlock(albums, false));
  };
  const set = (v) => {
    if (v === view) return paint();
    view = v;
    localStorage.setItem(viewKey(c), v);
    paint();
  };
  root.append(h("div", { class: "fv-bar" }, switcher(c, counts, get, set)), body);
  swipeArea(body, get, set);
  paint();
  container.replaceChildren(root);
}

export async function renderFavorites(container, opts = {}) {
  container.replaceChildren(h("div", { class: "muted" }, t("common.loading")));
  try {
    const data = await api("/api/music/starred");
    const songs = (data.song || []).filter((s) => isStarred(s, "song"));
    const albums = (data.album || []).filter((al) => isStarred(al, "album"));
    const c = concept();
    if (c) return renderConcept(container, c, songs, albums, opts);
    container.replaceChildren(songsBlock(songs, opts, true), albumsBlock(albums, true));
  } catch (e) {
    if (e instanceof Unauthorized) return opts.onUnauthorized?.();
    container.replaceChildren(
      h("div", { class: "card muted" }, e.message === "navidrome-unreachable" ? t("common.navidrome") : t("favorites.loadFailed")));
  }
}
