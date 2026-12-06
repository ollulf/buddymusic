import { t } from "./i18n.js";
import { h, api, Unauthorized } from "./dom.js";
import { albumCard, songRow } from "./library.js";
import { isStarred } from "./favs.js";
import * as player from "./player.js";

const VIEW_KEY = "bm.favView";
const savedView = () => (localStorage.getItem(VIEW_KEY) === "albums" ? "albums" : "songs");

function songsBlock(songs, opts) {
  const live = () => songs.filter((s) => isStarred(s, "song"));
  return h("section", {},
    songs.length
      ? [h("div", { class: "actions fav-actions" },
          h("button", { class: "primary", onclick: () => { const l = live(); if (l.length) player.playList(l, 0); } }, t("favorites.playAll")),
          h("button", { onclick: () => { const l = live(); if (l.length) { player.playList(l, Math.floor(Math.random() * l.length)); if (!player.settings().shuffle) player.toggleShuffle(); } } }, t("player.shuffle")),
          h("button", { onclick: () => { const l = live(); if (l.length) player.addToQueue(l); } }, t("song.addToQueue"))),
        h("ol", { class: "songs" }, songs.map((_, i) => songRow(songs, i, { showArtist: true, showCover: true, onUnauthorized: opts.onUnauthorized })))]
      : h("p", { class: "card muted" }, t("favorites.noSongs")));
}

function albumsBlock(albums) {
  return h("section", {},
    albums.length
      ? h("div", { class: "grid" }, albums.map(albumCard))
      : h("p", { class: "card muted" }, t("favorites.noAlbums")));
}

function swipeArea(el, get, set) {
  let s = null;
  el.addEventListener("touchstart", (e) => {
    s = null;
    if (e.touches.length !== 1 || e.target.closest("input, textarea, select")) return;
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

function switcher(counts, set) {
  const btn = (v) => h("button", { type: "button", role: "tab", class: "fv-seg-btn", "data-v": v, onclick: () => set(v) },
    t(v === "songs" ? "favorites.songs" : "favorites.albums", { n: counts[v] }));
  return h("div", { class: "fv-seg", role: "tablist", "aria-label": t("favorites.view") },
    h("span", { class: "fv-seg-thumb" }), btn("songs"), btn("albums"));
}

export async function renderFavorites(container, opts = {}) {
  container.replaceChildren(h("div", { class: "muted" }, t("common.loading")));
  try {
    const data = await api("/api/music/starred");
    const songs = (data.song || []).filter((s) => isStarred(s, "song"));
    const albums = (data.album || []).filter((al) => isStarred(al, "album"));
    let view = savedView();
    const body = h("div", { class: "fv-body" });
    const root = h("div", { class: "fv" });
    const paint = () => {
      root.dataset.view = view;
      for (const b of root.querySelectorAll("[data-v]")) {
        const on = b.dataset.v === view;
        b.classList.toggle("on", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      }
      body.replaceChildren(view === "songs" ? songsBlock(songs, opts) : albumsBlock(albums));
    };
    const set = (v) => {
      if (v === view) return;
      view = v;
      localStorage.setItem(VIEW_KEY, v);
      paint();
    };
    root.append(h("div", { class: "fv-bar" }, switcher({ songs: songs.length, albums: albums.length }, set)), body);
    swipeArea(body, () => view, set);
    paint();
    container.replaceChildren(root);
  } catch (e) {
    if (e instanceof Unauthorized) return opts.onUnauthorized?.();
    container.replaceChildren(
      h("div", { class: "card muted" }, e.message === "navidrome-unreachable" ? t("common.navidrome") : t("favorites.loadFailed")));
  }
}
