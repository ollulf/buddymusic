import { t } from "./i18n.js";
import { h, api, apiSend, apiJSON, cover, fmtTime, Unauthorized, setPageTitle } from "./dom.js";
import * as player from "./player.js";
import { heartButton, isStarred, toggleStar } from "./favs.js";
import { openAddSheet, toast } from "./playlists.js";
import { rowMenuButton, swipeRow } from "./rowactions.js";
import { flyFrom } from "./fly.js";
import { holo, sparkles, unholo } from "./holo.js";
import { openAlbumEdit } from "./albumedit.js";
import { openRecommendSheet, openAlbumRecommendSheet } from "./recs.js";

const deletedSongs = new Set();
const deletedAlbums = new Set();
const liveAlbums = (list) => (list || []).filter((al) => !deletedAlbums.has(al.id));

const LISTS = [["home", t("library.home")], ["newest", t("library.all")], ["artists", t("library.artists")]];
const DEFAULT_LIST = "home";
const EXTRA_LISTS = ["recent"];

const EAGER_COVERS = 12;

function caseCover(al, size, cls, eager = false) {
  const box = cover(al.coverArt || al.id, size, `${cls} jc`, eager);
  if (al.id) {
    box.dataset.album = al.id;
    if (player.nowAlbum() === al.id) box.classList.add("now");
  }
  if (al.vinyl || vinylAlbums.has(al.id)) box.append(h("span", { class: "vinyl-tag", title: t("library.vinylTag") }, "VINYL"));
  return box;
}

const backCovers = new Map();
const backVersions = new Map();
const backURL = (id) => `/api/music/back/${encodeURIComponent(id)}${backVersions.has(id) ? `?v=${backVersions.get(id)}` : ""}`;

export function setBackVersion(id, v) {
  if (!id || !v || backVersions.get(id) === v) return;
  backVersions.set(id, v);
  backCovers.delete(id);
}

function loadBack(id) {
  if (!backCovers.has(id)) {
    backCovers.set(id, new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = backURL(id);
    }));
  }
  return backCovers.get(id);
}

function showBack(box, id, on) {
  if (on && !box.querySelector("img.back")) box.append(h("img", { class: "back", src: backURL(id), alt: "", decoding: "async" }));
  box.classList.toggle("show-back", on);
}

function hoverBack(target, box, id) {
  let timer = 0;
  let inside = false;
  target.addEventListener("pointerenter", (e) => {
    if (e.pointerType === "touch") return;
    inside = true;
    clearTimeout(timer);
    timer = setTimeout(() => loadBack(id).then((ok) => { if (ok && inside) showBack(box, id, true); }), 150);
  });
  target.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "touch") return;
    inside = false;
    clearTimeout(timer);
    if (box.classList.contains("show-back")) showBack(box, id, false);
  });
}

function flipBack(box, id) {
  backCovers.set(id, Promise.resolve(true));
  hoverBack(box, box, id);
  box.classList.add("flippable");
  box.setAttribute("role", "button");
  box.setAttribute("tabindex", "0");
  box.setAttribute("aria-label", t("library.flipCover"));
  box.setAttribute("aria-pressed", "false");
  const toggle = () => {
    const on = !box.classList.contains("show-back");
    showBack(box, id, on);
    box.setAttribute("aria-pressed", String(on));
  };
  box.addEventListener("click", (e) => { if (e.pointerType === "touch" || !matchMedia("(hover: hover)").matches) toggle(); });
  box.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
}

let newSince = Infinity;
let ownAlbums = new Set();
let openedAlbums = new Set();
let renewedAlbums = new Map();
let vinylAlbums = new Set();
const albumKey = (artist, name) => `${(artist || "").trim().toLowerCase()}|${(name || "").trim().toLowerCase()}`;

export function setVinylAlbums(ids) {
  vinylAlbums = new Set(ids || []);
}

export function setNewAlbums(since, own, opened, renewed) {
  newSince = Number(since) > 0 ? Number(since) * 1000 : Infinity;
  ownAlbums = new Set(own || []);
  openedAlbums = new Set(opened || []);
  renewedAlbums = new Map(Object.entries(renewed || {}).map(([id, at]) => [id, Number(at) * 1000]));
}

function clearNewCards(ids) {
  const hrefs = new Set(ids.map((id) => `#/library/album/${encodeURIComponent(id)}`));
  for (const card of document.querySelectorAll("a.album.is-new")) {
    if (!hrefs.has(card.getAttribute("href"))) continue;
    card.classList.remove("is-new");
    card.querySelector(".new-ribbon")?.remove();
    card.querySelector(".sparkles")?.remove();
    unholo(card.querySelector(".holo"));
  }
}

function markAlbumOpened(al) {
  if (!al.id || !isNewAlbum(al)) return;
  openedAlbums.add(al.id);
  clearNewCards([al.id]);
  fetch(`/api/music/album/${encodeURIComponent(al.id)}/opened`, { method: "POST" }).catch(() => {});
}

const OPENED_BATCH = 1000;

async function markAllSeen(albums) {
  const ids = [...new Set(albums.map((al) => al.id).filter(Boolean))].filter((id) => !openedAlbums.has(id));
  for (let i = 0; i < ids.length; i += OPENED_BATCH) {
    await apiJSON("POST", "/api/music/albums/opened", { ids: ids.slice(i, i + OPENED_BATCH) });
  }
  ids.forEach((id) => openedAlbums.add(id));
  clearNewCards(ids);
}

function isNewAlbum(al) {
  if (openedAlbums.has(al.id)) return false;
  if (renewedAlbums.get(al.id) > newSince) return true;
  const created = Date.parse(al.created || "");
  return created > newSince && !ownAlbums.has(albumKey(al.artist, al.name || al.title));
}

export function albumCard(al, i = EAGER_COVERS) {
  const fresh = isNewAlbum(al);
  const art = caseCover(al, 300, "art", i < EAGER_COVERS);
  if (fresh) art.append(holo());
  const card = h("a", { class: fresh ? "album is-new" : "album", href: `#/library/album/${encodeURIComponent(al.id)}` },
    art,
    fresh ? sparkles(al.id) : null,
    fresh ? h("span", { class: "new-ribbon", "aria-label": t("library.newSince") }, h("span", {}, t("library.newBadge"))) : null,
    h("span", { class: "a-name" }, al.name || al.title || t("library.unknownAlbum")),
    h("span", { class: "a-sub" }, [al.artist, al.year].filter(Boolean).join(" · ")));
  if (al.id) hoverBack(card, art, al.id);
  return card;
}

function markNow(li) {
  const cur = player.current();
  const on = !!cur && cur.id === li.dataset.song;
  li.classList.toggle("now-playing", on);
  if (on) li.setAttribute("aria-current", "true"); else li.removeAttribute("aria-current");
}

player.onChange(() => {
  for (const li of document.querySelectorAll("li.song-row[data-song]")) markNow(li);
});

function artistNames(list, fallback) {
  const split = (v) => String(v || "").split(/\s*;\s*/).map((n) => n.trim()).filter(Boolean);
  const names = Array.isArray(list) ? list.flatMap((a) => split(a?.name)) : [];
  return names.length ? names : split(fallback);
}

function guestLine(s, al) {
  const album = new Set(artistNames(al.artists, al.artist).map((n) => n.toLowerCase()));
  const own = artistNames(s.artists, s.artist);
  const extra = own.filter((n) => !album.has(n.toLowerCase()));
  const mine = new Set(own.map((n) => n.toLowerCase()));
  const partial = album.size > 1 && own.length > 0 && [...album].some((n) => !mine.has(n));
  if (partial) return own.join(", ");
  if (!extra.length) return "";
  if (Array.isArray(s.artists) && s.artists.length) return "feat. " + extra.join(", ");
  return s.artist || "";
}

function albumGuests(al, songs) {
  const seen = new Set(artistNames(al.artists, al.artist).map((n) => n.toLowerCase()));
  const out = [];
  for (const s of songs || []) {
    const list = Array.isArray(s.artists) && s.artists.length
      ? s.artists.filter((a) => a?.name).map((a) => ({ id: a.id, name: a.name.trim() }))
      : (s.artist || "").split(/\s*;\s*/).filter(Boolean).map((name) => ({ name }));
    for (const a of list) {
      const key = a.name.toLowerCase();
      if (!a.name || seen.has(key)) continue;
      seen.add(key);
      out.push(a);
    }
  }
  return out;
}

function artistLink(a) {
  return h("a", { class: "muted", href: a.id ? `#/library/artist/${encodeURIComponent(a.id)}` : "#/library/artists", title: a.id ? t("player.goArtist", { name: a.name }) : null }, a.name);
}

function albumArtistLinks(al, songs) {
  const ids = new Map((songs || []).filter((s) => s.artistId && s.artist).map((s) => [s.artist.toLowerCase(), s.artistId]));
  const list = (Array.isArray(al.artists) && al.artists.length ? al.artists : [{ id: al.artistId, name: al.artist }])
    .map((a) => (a && !a.id && a.name ? { ...a, id: ids.get(a.name.toLowerCase()) || "" } : a));
  const join = (els) => els.flatMap((el, i) => i ? [h("span", { class: "muted" }, ", "), el] : [el]);
  const links = join(list.filter((a) => a?.name).map(artistLink));
  const guests = albumGuests(al, songs).map(artistLink);
  const tail = guests.length ? [h("span", { class: "muted" }, " · feat. "), ...join(guests)] : [];
  return h("div", { class: "album-artists" }, ...links, ...tail);
}

const artistHref = (id) => `#/library/artist/${encodeURIComponent(id)}`;

function songSub(s) {
  const album = s.album ? [s.artist ? " · " : "", s.album].join("") : "";
  const artist = s.artist && s.artistId
    ? h("span", { class: "s-artist", role: "link", title: t("player.goArtist", { name: s.artist }), onclick: (e) => { e.stopPropagation(); location.hash = artistHref(s.artistId); } }, s.artist)
    : s.artist || "";
  return h("span", { class: "s-sub" }, artist, album);
}

export function songRow(songs, i, opts = {}) {
  const s = songs[i];
  const fav = () => isStarred(s, "song");
  const toggleFav = () => {
    const on = !fav();
    toggleStar(s, "song", opts);
    toast(t(on ? "song.faved" : "song.unfaved", { title: s.title || t("player.unknownTitle") }));
  };
  const queue = () => {
    flyFrom(li);
    player.addToQueue([s]);
  };
  const next = () => {
    flyFrom(li);
    player.playNext([s]);
  };
  const menu = rowMenuButton(() => [
    { icon: fav() ? "♥" : "♡", label: t(fav() ? "song.unfav" : "song.fav"), run: toggleFav },
    { icon: "⤵", label: t("song.playNext"), run: next },
    { icon: "+", label: t("song.addToQueue"), run: queue },
    { icon: "☰", label: `${t("playlists.addTo")}…`, run: () => openAddSheet([s], opts) },
    s.id ? { icon: "✉", label: `${t("recs.recommendTo")}…`, run: () => openRecommendSheet(s, opts) } : null,
    ...(opts.menu || []),
    opts.onDelete ? { icon: "✕", label: t("library.deleteTrack"), danger: true, run: () => opts.onDelete(s) } : null,
  ]);
  const fg = h("div", { class: "row-fg" },
    h("button", { class: "song-main", onclick: () => player.playList(songs, i) },
      h("span", { class: "s-no" }, opts.showCover ? cover(s.coverArt, 64, "art tiny") : String(s.track || i + 1)),
      h("span", { class: "s-meta" },
        h("span", { class: "s-title" }, s.title || t("player.unknownTitle")),
        opts.showArtist ? songSub(s)
          : opts.album && guestLine(s, opts.album) ? h("span", { class: "s-sub" }, guestLine(s, opts.album)) : null),
      h("span", { class: "s-dur" }, fmtTime(s.duration))),
    menu);
  const li = h("li", { class: "song-row" }, fg);
  if (s.id) { li.dataset.song = s.id; markNow(li); }
  swipeRow(li, fg, {
    right: { icon: "+", label: () => t("song.swipeQueue"), run: queue },
    left: { icon: "♥", label: () => t(fav() ? "song.unfav" : "song.swipeFav"), run: toggleFav },
  });
  return li;
}

export function artistList(artists) {
  return h("ul", { class: "artist-list" }, artists.map((ar) => h("li", {},
    h("a", { href: `#/library/artist/${encodeURIComponent(ar.id)}` },
      h("span", {}, ar.name),
      h("span", { class: "muted" }, ar.featured && !ar.albumCount
        ? t("library.featuredCount", { n: ar.appearsOnCount || 0 })
        : t("library.albumCount", { n: ar.albumCount || 0 }))))));
}

function failBox(e, opts) {
  if (e instanceof Unauthorized) { opts.onUnauthorized?.(); return h("div"); }
  return h("div", { class: "card muted" }, e.message === "navidrome-unreachable" ? t("common.navidrome") : t("library.loadFailed"));
}

let prefetched = null;

const genreSel = new Set();
let genresPromise = null;
const genreQuery = () => [...genreSel].map((g) => `&genre=${encodeURIComponent(g)}`).join("");
const PAGE = 60;
const SORT_KEY = "bm.libSort";
const SORTS = ["added", "yearDesc", "yearAsc"];
let sortMode = (() => { try { const v = sessionStorage.getItem(SORT_KEY); return SORTS.includes(v) ? v : "added"; } catch { return "added"; } })();
let curDecade = 0;

function setSort(v) {
  sortMode = v;
  try { sessionStorage.setItem(SORT_KEY, v); } catch {}
}

function listType(kind) {
  if (kind === "decade") return `byYear&fromYear=${curDecade}&toYear=${curDecade + 9}`;
  if (kind === "newest" && sortMode === "yearDesc") return "byYear&fromYear=9999&toYear=0";
  if (kind === "newest" && sortMode === "yearAsc") return "byYear&fromYear=0&toYear=9999";
  return kind;
}

const albumsPath = (kind, offset = 0) => `/api/music/albums?type=${listType(kind)}&size=${PAGE}${offset ? `&offset=${offset}` : ""}${genreQuery()}`;

function loadGenres() {
  if (!genresPromise) {
    genresPromise = api("/api/music/genres");
    genresPromise.catch(() => { genresPromise = null; });
  }
  return genresPromise;
}

export function filterByGenre(name) {
  genreSel.clear();
  genreSel.add(name);
  setFilterOpen(true);
}

const FILTER_KEY = "bm.libFilter";
let filterOpen = (() => { try { return sessionStorage.getItem(FILTER_KEY) === "1"; } catch { return false; } })();
let filterBtn = null;
let filterPanel = null;

function setFilterOpen(on) {
  filterOpen = on;
  try { sessionStorage.setItem(FILTER_KEY, on ? "1" : "0"); } catch {}
  if (filterPanel) filterPanel.hidden = !on;
  paintFilterButton();
}

function paintFilterButton() {
  if (!filterBtn) return;
  const n = genreSel.size;
  const label = n ? t("filter.active", { n }) : t("filter.title");
  filterBtn.classList.toggle("on", filterOpen);
  filterBtn.classList.toggle("active", n > 0);
  filterBtn.setAttribute("aria-expanded", String(filterOpen));
  filterBtn.setAttribute("aria-label", label);
  filterBtn.title = label;
  const badge = filterBtn.querySelector(".filter-badge");
  badge.textContent = n ? String(n) : "";
  badge.hidden = !n;
}

export function filterButton(icon) {
  filterBtn = h("button", { type: "button", class: "filter-btn", "aria-controls": "lib-filter", onclick: () => setFilterOpen(!filterOpen) },
    icon, h("span", { class: "filter-badge", "aria-hidden": "true", hidden: true }));
  paintFilterButton();
  return filterBtn;
}

export function libraryHasFilter(parts) {
  const [kind, id] = parts;
  return !((kind === "album" || kind === "artist") && id);
}

function genreEntries(d) {
  const counts = new Map((d.genres || []).map((g) => [g.name, g.albums]));
  const names = [...(d.list || [])];
  for (const g of d.genres || []) if (!names.includes(g.name)) names.push(g.name);
  return names.map((name) => ({ name, albums: counts.get(name) || 0 }));
}

function filterPanelEl(kind, onChange) {
  const names = [...genreSel];
  const lists = h("nav", { class: "chips-nav filter-row", "aria-label": t("filter.lists") },
    LISTS.map(([k, label]) => h("a", { class: `pill${k === kind ? " on" : ""}`, href: `#/library/${k}` }, label)));
  const applied = h("div", { class: "filter-row", role: "group", "aria-label": t("genre.filter") },
    names.length
      ? [...names.map((n) => h("button", { type: "button", class: "pill genre-chip on", "aria-label": t("genre.remove", { name: n }), onclick: () => { genreSel.delete(n); onChange(); } }, `${n} ✕`)),
        h("button", { type: "button", class: "pill genre-clear", onclick: () => { genreSel.clear(); onChange(); } }, `✕ ${t("genre.clear")}`)]
      : [h("span", { class: "muted filter-none" }, t("genre.none"))]);
  const avail = h("div", { class: "filter-row filter-genres", role: "group", "aria-label": t("genre.available") });
  loadGenres().then((d) => {
    avail.replaceChildren(...genreEntries(d).filter((g) => !genreSel.has(g.name)).map(({ name, albums }) =>
      h("button", { type: "button", class: `pill genre-chip${albums ? "" : " empty"}`, "aria-label": t("genre.add", { name }), onclick: () => { genreSel.add(name); onChange(); } },
        name, h("span", { class: "genre-count", "aria-hidden": "true" }, String(albums)))));
  }).catch(() => {});
  filterPanel = h("div", { id: "lib-filter", class: "lib-filter", hidden: !filterOpen }, lists, applied, avail);
  paintFilterButton();
  return filterPanel;
}

function genreEmpty(key) {
  return h("div", { class: "card muted" }, h("div", {}, t(key)), h("div", { class: "genre-hint" }, t("genre.adminHint")));
}

async function genreArtists() {
  const data = await api(`/api/music/albums?type=alphabeticalByName&size=500${genreQuery()}`);
  const byId = new Map();
  for (const al of liveAlbums(data.album)) {
    const key = al.artistId || al.artist;
    if (!key) continue;
    const ar = byId.get(key) || { id: al.artistId || "", name: al.artist, albumCount: 0 };
    ar.albumCount++;
    byId.set(key, ar);
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function prefetchLibrary(parts) {
  const kind = parts[0] || DEFAULT_LIST;
  if (kind === "artists" || kind === "home" || !(LISTS.some(([k]) => k === kind) || EXTRA_LISTS.includes(kind))) return;
  const path = albumsPath(kind);
  const promise = api(path);
  promise.catch(() => {});
  prefetched = { path, promise };
}

export function dropLibraryPrefetch() {
  prefetched = null;
}

function albumsFor(kind) {
  const p = prefetched;
  prefetched = null;
  const path = albumsPath(kind);
  return p && p.path === path ? p.promise : api(path);
}

async function renderLists(container, kind, opts) {
  const body = h("div", { class: "muted" }, t("common.loading"));
  container.replaceChildren(filterPanelEl(kind, () => renderLists(container, kind, opts)), body);
  try {
    if (kind === "artists" && genreSel.size) {
      const artists = await genreArtists();
      body.replaceWith(artists.length ? h("div", { class: "artists" }, artistList(artists)) : genreEmpty("genre.noArtists"));
      return;
    }
    if (kind === "artists") {
      const data = await api("/api/music/artists");
      const groups = data.index || [];
      const sections = groups.map((g) => h("section", {}, h("h2", {}, g.name), artistList(g.artist || [])));
      body.replaceWith(groups.length ? h("div", { class: "artists" }, sections) : h("div", { class: "card muted" }, t("library.noArtists")));
      return;
    }
    const data = await albumsFor(kind);
    const albums = liveAlbums(data.album);
    if (!albums.length && (kind === "decade" || kind === "recent")) {
      body.replaceWith(h("div", {}, listHead(kind), h("div", { class: "card muted" }, t("library.noAlbums"))));
      return;
    }
    if (!albums.length) {
      body.replaceWith(genreSel.size ? genreEmpty("genre.noAlbums") : h("div", { class: "card muted" }, t("library.noAlbums")));
      return;
    }
    const top = kind === "decade" || kind === "recent" ? listHead(kind) : kind === "newest" ? sortRow(() => renderLists(container, kind, opts)) : null;
    const grid = h("div", { class: "grid" }, albums.map(albumCard));
    let offset = (data.album || []).length;
    const more = h("button", { class: "ghost", type: "button" }, t("library.moreAlbums"));
    more.addEventListener("click", async () => {
      more.disabled = true;
      more.textContent = t("common.loading");
      try {
        const next = await api(albumsPath(kind, offset));
        const list = next.album || [];
        offset += list.length;
        grid.append(...liveAlbums(list).map(albumCard));
        if (list.length < PAGE) { more.remove(); return; }
      } catch (e) {
        more.replaceWith(failBox(e, opts));
        return;
      }
      more.disabled = false;
      more.textContent = t("library.moreAlbums");
    });
    body.replaceWith(h("div", {}, top, grid, offset >= PAGE ? h("div", { class: "more-wrap" }, more) : null));
  } catch (e) {
    body.replaceWith(failBox(e, opts));
  }
}

function sortRow(onChange) {
  const label = { added: t("library.sortAdded"), yearDesc: t("library.sortYearDesc"), yearAsc: t("library.sortYearAsc") };
  return h("div", { class: "filter-row sort-row", role: "group", "aria-label": t("library.sort") },
    h("span", { class: "muted" }, t("library.sort")),
    SORTS.map((k) => h("button", { type: "button", class: `pill${k === sortMode ? " on" : ""}`, "aria-pressed": String(k === sortMode), onclick: () => { setSort(k); onChange(); } }, label[k])));
}

function listHead(kind) {
  const title = kind === "recent" ? t("library.recent") : t("library.decade", { n: curDecade });
  return h("div", { class: "shelf-head" }, h("h2", {}, title), h("a", { class: "shelf-all", href: "#/library/home" }, t("library.back")));
}

const shelfPath = (type, size, genre, offset = 0) => `/api/music/albums?type=${type}&size=${size}${offset ? `&offset=${offset}` : ""}${genre ? `&genre=${encodeURIComponent(genre)}` : ""}`;

function section(title, link, load) {
  const grid = h("div", { class: "grid" }, h("div", { class: "muted" }, t("common.loading")));
  const head = h("div", { class: "shelf-head" }, h("h2", {}, title),
    link ? h("a", { class: "shelf-all", href: link.href, onclick: link.onclick }, t("library.showAll")) : null);
  const sec = h("section", { class: "shelf" }, head, grid);
  load().then((list) => {
    if (!list.length) { sec.remove(); return; }
    grid.replaceChildren(...list.map((al, i) => albumCard(al, link ? EAGER_COVERS : i)));
  }).catch(() => sec.remove());
  return sec;
}

const NEW_PAGE = 100;

async function allNewAlbums() {
  const out = [];
  for (let offset = 0; offset < 1000; offset += NEW_PAGE) {
    const page = liveAlbums((await api(shelfPath("newest", NEW_PAGE, "", offset))).album);
    out.push(...page.filter(isNewAlbum));
    const oldest = Date.parse(page.length ? page[page.length - 1].created || "" : "");
    if (page.length < NEW_PAGE || !(oldest > newSince)) break;
  }
  return out;
}

function newSection() {
  let albums = [];
  const btn = h("button", { type: "button", class: "shelf-all shelf-btn", hidden: true }, t("library.markAllSeen"));
  const sec = section(t("library.newAlbums"), null, () => allNewAlbums().then((list) => {
    albums = list;
    btn.hidden = !list.length;
    if (!list.length) sec.replaceWith(newestSection());
    return list;
  }));
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await markAllSeen(albums);
      sec.replaceWith(newestSection());
    } catch (e) {
      btn.disabled = false;
      if (!(e instanceof Unauthorized)) alert(t("library.markAllSeenFailed"));
    }
  };
  sec.querySelector(".shelf-head").append(btn);
  return sec;
}

const firstFour = (path) => () => api(path).then((d) => liveAlbums(d.album).slice(0, 4));

function newestSection() {
  return section(t("library.newestUploads"), { href: "#/library/newest", onclick: () => { genreSel.clear(); setSort("added"); } }, firstFour(shelfPath("newest", 8)));
}

function recentSection() {
  return section(t("library.recent"), { href: "#/library/recent", onclick: () => genreSel.clear() }, firstFour(shelfPath("recent", 8)));
}

const TOP_GENRES = 8;

function genreSections() {
  const wrap = h("div", { class: "shelves" });
  loadGenres().then((d) => {
    wrap.replaceChildren(...(d.genres || []).filter((g) => g.albums > 0).slice(0, TOP_GENRES).map((g) =>
      section(g.name, { href: "#/library/newest", onclick: () => { filterByGenre(g.name); setSort("added"); } }, firstFour(shelfPath("newest", 6, g.name)))));
  }).catch(() => {});
  return wrap;
}

const DECADES = [2020, 2010, 2000, 1990, 1980, 1970, 1960];

function decadeRow() {
  return h("section", { class: "shelf" }, h("div", { class: "shelf-head" }, h("h2", {}, t("library.decades"))),
    h("div", { class: "filter-row decade-row" }, DECADES.map((y) => h("a", { class: "pill", href: `#/library/decade/${y}` }, t("library.decade", { n: y })))));
}

function renderHome(container) {
  const goList = () => { location.hash = "#/library/newest"; };
  const all = h("a", { class: "shelf-all", href: "#/library/newest", onclick: () => { genreSel.clear(); setSort("added"); } }, `${t("library.all")} ›`);
  container.replaceChildren(filterPanelEl("home", goList),
    h("div", { class: "lib-home" }, newSection(), recentSection(), genreSections(), decadeRow(), h("div", { class: "more-wrap" }, all)));
}

const DELETE_ERRORS = {
  "admin-only": t("delete.adminOnly"),
  "not-owner": t("delete.notOwner"),
  "outside-library": t("delete.outside"),
  "file-not-found": t("delete.fileNotFound"),
  "not-found": t("delete.notFound"),
  "move-failed": t("delete.moveFailed"),
};

async function deleteItem(kind, id, opts) {
  try {
    const res = await apiSend("DELETE", `/api/music/${kind}/${encodeURIComponent(id)}`);
    return res.moved || [];
  } catch (e) {
    if (e instanceof Unauthorized) { opts.onUnauthorized?.(); return null; }
    alert(t("delete.failed", { error: DELETE_ERRORS[e.message] || e.message }));
    return null;
  }
}

function ownsAlbum(al, opts) {
  if (opts.admin) return true;
  const by = Array.isArray(al.uploadedBy) ? al.uploadedBy : [];
  return !!opts.user && by.length > 0 && by.every((u) => u === opts.user);
}

function albumActions(al, songs, opts, { editAlbum, deleteAlbum }) {
  const none = !songs.length;
  const shuf = h("button", { class: "play-shuf", type: "button", disabled: none, title: t("library.playShuffled"), "aria-label": t("library.playShuffled"), "aria-pressed": "false" });
  const syncShuf = () => shuf.setAttribute("aria-pressed", String(!!player.settings().shuffle));
  syncShuf();
  const off = player.onChange(() => { if (!shuf.isConnected) { off(); return; } syncShuf(); });
  shuf.addEventListener("click", () => {
    if (player.settings().shuffle) { player.toggleShuffle(); return; }
    player.playList(songs, Math.floor(Math.random() * songs.length));
    player.toggleShuffle();
  });
  const play = h("button", { class: "primary play-main", type: "button", disabled: none, title: t("library.playInOrder"), onclick: () => {
    if (player.settings().shuffle) player.toggleShuffle();
    player.playList(songs, 0);
  } }, h("span", {}, t("player.play")));
  const recommend = al.id ? h("button", { class: "icon album-rec", type: "button", title: `${t("recs.recommendTo")}…`, "aria-label": `${t("recs.recommendTo")}…`, onclick: () => openAlbumRecommendSheet(al, opts) }) : null;
  const heart = heartButton(al, "album", { cls: "album-heart", onUnauthorized: opts.onUnauthorized });
  const more = rowMenuButton(() => [
    { icon: "+", label: t("song.addToQueue"), disabled: none, run: () => player.addToQueue(songs) },
    { icon: "⤵", label: t("song.playNext"), disabled: none, run: () => player.playNext(songs) },
    { icon: "☰", label: `${t("playlists.addTo")}…`, disabled: none, run: () => openAddSheet(songs, opts) },
    ownsAlbum(al, opts) ? { icon: "✎", label: t("library.editAlbum"), run: () => editAlbum(more) } : null,
    ownsAlbum(al, opts) ? { icon: "✕", label: t("library.deleteAlbum"), danger: true, run: deleteAlbum } : null,
  ]);
  more.classList.add("album-more");
  more.title = t("library.albumMore");
  more.setAttribute("aria-label", t("library.albumMore"));
  return h("div", { class: "actions album-actions" },
    h("div", { class: "play-split", role: "group", "aria-label": t("player.play") }, play, shuf),
    heart, recommend, more);
}

async function renderAlbum(container, id, opts) {
  container.replaceChildren(h("div", { class: "muted" }, t("common.loading")));
  try {
    const al = await api(`/api/music/album/${encodeURIComponent(id)}`);
    markAlbumOpened(al);
    const songs = (al.song || []).filter((s) => !deletedSongs.has(s.id)).map((s) => ({ ...s, coverArt: s.coverArt || al.coverArt }));
    const deleteTrack = opts.admin ? async (s) => {
      if (!confirm(s.title ? t("delete.confirmTrack", { title: s.title }) : t("delete.confirmTrackUntitled"))) return;
      if (!(await deleteItem("track", s.id, opts))) return;
      deletedSongs.add(s.id);
      player.removeSongs([s.id]);
      if (songs.length <= 1) { deletedAlbums.add(al.id); location.hash = "#/library"; }
      else renderAlbum(container, id, opts);
    } : null;
    const deleteAlbum = async () => {
      if (!confirm(t("delete.confirmAlbum", { n: songs.length, name: al.name || t("library.unknownAlbum") }))) return;
      if (!(await deleteItem("album", al.id, opts))) return;
      songs.forEach((s) => deletedSongs.add(s.id));
      deletedAlbums.add(al.id);
      player.removeSongs(songs.map((s) => s.id));
      location.hash = "#/library";
    };
    const editAlbum = (btn) => openAlbumEdit(al, songs, { returnTo: btn, onUnauthorized: opts.onUnauthorized, onBackChanged: () => setBackVersion(al.id, Date.now()), onSaved: (body) => { if (body && "vinyl" in body) { if (body.vinyl) vinylAlbums.add(al.id); else vinylAlbums.delete(al.id); } renderAlbum(container, id, opts); } });
    const head = caseCover(al, 600, "art big");
    if (al.backV) setBackVersion(al.id, al.backV);
    if (al.hasBack && al.id) flipBack(head, al.id);
    const total = songs.reduce((t, s) => t + (s.duration || 0), 0);
    setPageTitle(al.name || t("library.unknownAlbum"), container);
    container.replaceChildren(
      albumBackLink(),
      h("section", { class: "album-head" },
        head,
        h("div", { class: "album-info" },
          h("div", { class: "album-screen", onclick: (e) => { if (!e.target.closest("a")) e.currentTarget.classList.toggle("open"); } },
            albumArtistLinks(al, songs),
            h("div", { class: "muted album-meta" }, [al.year, t("common.songCount", { n: songs.length }), fmtTime(total)].filter(Boolean)
              .flatMap((v, i) => [i ? h("span", { class: "am-sep" }, " · ") : null, h("span", { class: "am-v" }, String(v))]))),
          Array.isArray(al.genreTags) && al.genreTags.length
            ? h("div", { class: "album-genres", role: "group", "aria-label": t("genre.album") }, al.genreTags.map((g) => h("a", { class: "pill genre-chip", href: "#/library/newest", title: t("genre.showAll", { name: g }), onclick: () => filterByGenre(g) }, g))) : null,
          Array.isArray(al.uploadedBy) && al.uploadedBy.length
            ? h("div", { class: "uploaded-by" }, t("library.uploadedBy", { names: al.uploadedBy.join(", ") })) : null,
          albumActions(al, songs, opts, { editAlbum, deleteAlbum }))),
      h("ol", { class: "songs" }, songs.map((_, i) => songRow(songs, i, { album: al, onDelete: deleteTrack, onUnauthorized: opts.onUnauthorized }))));
  } catch (e) {
    container.replaceChildren(albumBackLink(), failBox(e, opts));
  }
}

async function renderArtist(container, id, opts) {
  container.replaceChildren(h("div", { class: "muted" }, t("common.loading")));
  try {
    const ar = await api(`/api/music/artist/${encodeURIComponent(id)}`);
    setPageTitle(ar.name || t("library.unknownArtist"), container);
    const own = liveAlbums(ar.album);
    const appears = liveAlbums(ar.appearsOn);
    container.replaceChildren(
      h("a", { class: "back", href: "#/library/artists" }, t("library.backArtists")),
      h("div", { class: "grid" }, own.map(albumCard)),
      ...(appears.length ? [h("h2", { class: "appears-on" }, t("library.appearsOn")), h("div", { class: "grid" }, appears.map(albumCard))] : []));
  } catch (e) {
    container.replaceChildren(h("a", { class: "back", href: "#/library/artists" }, t("library.backArtists")), failBox(e, opts));
  }
}

let albumBack = { hash: "#/library", viaHistory: false };

export function setLibraryBack(hash, viaHistory) {
  albumBack = { hash, viaHistory };
}

function albumBackLink() {
  const { hash, viaHistory } = albumBack;
  const label = hash.startsWith("#/library/artist") ? t("library.backArtists") : t("library.back");
  return h("a", { class: "back", href: hash, onclick: (e) => { if (viaHistory) { e.preventDefault(); history.back(); } } }, label);
}

export function renderLibrary(container, parts, opts = {}) {
  const [kind, id] = parts;
  if (kind === "album" && id) return renderAlbum(container, id, opts);
  if (kind === "artist" && id) return renderArtist(container, id, opts);
  if (kind === "decade" && /^\d{4}$/.test(id || "")) {
    curDecade = Number(id);
    return renderLists(container, "decade", opts);
  }
  const list = LISTS.some(([k]) => k === kind) || EXTRA_LISTS.includes(kind) ? kind : DEFAULT_LIST;
  if (list === "home") return renderHome(container);
  return renderLists(container, list, opts);
}
