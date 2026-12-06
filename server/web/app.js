import { renderUpload } from "./upload.js";
import { renderLibrary, setNewAlbums, setVinylAlbums, prefetchLibrary, dropLibraryPrefetch, filterButton, libraryHasFilter, setLibraryBack, libraryDefault } from "./library.js";
import { renderSearch, searchBox } from "./search.js";
import { renderFavorites } from "./favorites.js";
import { renderQueue } from "./queue.js";
import "./fly.js";
import { openCaseReel } from "./casereel.js";
import { renderBar, stopAll, restoreSession, forgetSession } from "./player.js";
import { Unauthorized } from "./dom.js";
import { renderPlaylists, setPlaylistUser } from "./playlists.js";
import { renderAdmin } from "./admin.js";
import { t, relTime, lang } from "./i18n.js";
import { renderSettings, AVATAR, paintAvatar, openFeedback } from "./settings.js";
import { registerWorker, onOpenRecs } from "./push.js";
import { recsPanel, recBadge, setUnread, refreshUnread, startRecPolling } from "./recs.js";
import { swipeToClose } from "./swipe.js";
import { friendsSnapshot, friendsFailed, onFriends, refreshFriends } from "./friends.js";

const root = document.getElementById("app");

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
};

const LOGIN_ERRORS = {
  "bad-login": t("login.badLogin"),
  "too-many-attempts": t("login.tooMany"),
  "navidrome-unreachable": t("login.navidrome"),
};

function showLogin() {
  stopAll();
  const user = h("input", { name: "username", autocomplete: "username", required: true, autocapitalize: "none" });
  const pass = h("input", { name: "password", type: "password", autocomplete: "current-password", required: true });
  const remember = h("input", { name: "remember", type: "checkbox", checked: true });
  const err = h("div", { class: "err", role: "alert" });
  const btn = h("button", { class: "primary", type: "submit" }, t("login.button"));
  const form = h("form", { class: "card login", onsubmit: async (e) => {
    e.preventDefault();
    btn.disabled = true;
    err.textContent = "";
    try {
      const res = await fetch("/api/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: user.value, password: pass.value, remember: remember.checked }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) return showApp(body.user, body.admin, body.avatar, body);
      err.textContent = LOGIN_ERRORS[body.error] || t("login.failed");
    } catch {
      err.textContent = t("login.noConnection");
    }
    btn.disabled = false;
  } },
    h("div", { class: "brand" }, h("h2", {}, "buddymusic"), h("span", { class: "powered" }, t("app.powered"))),
    h("p", { class: "muted" }, t("login.intro")),
    h("label", { class: "field" }, h("span", {}, t("login.username")), user),
    h("label", { class: "field" }, h("span", {}, t("login.password")), pass),
    h("label", { class: "check" }, remember, h("span", {}, t("login.remember"))),
    err, btn,
    h("p", { class: "muted privacy" }, t("login.privacy")));
  root.replaceChildren(h("main", {}, form));
  user.focus();
}

async function logout() {
  forgetSession();
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  showLogin();
}

const BASE_TABS = ["library", "search", "favorites", "playlists", "upload"].map((k) => [k, t(`tab.${k}`)]);
let titleHandler = null;
let routeHandler = null;
let playerBar = null;

const SVG = "http://www.w3.org/2000/svg";

const TAB_ICONS = {
  library: ["............", "############", "#.#........#", "#.#........#", "#.#........#", "#.#........#", "#.#........#", "#.#........#", "#.#........#", "#.#........#", "############", "............"],
  favorites: ["............", "............", "..##....##..", ".#..#..#..#.", ".#...##...#.", ".#........#.", "..#......#..", "..#......#..", "...#....#...", "....#..#....", ".....##.....", "............"],
  playlists: ["............", "............", "...#........", "...#.######.", "...#........", "...#.#####..", "...#........", "...#.####...", ".###........", ".###........", "............", "............"],
  upload: ["............", "..########..", ".#........#.", ".#...##...#.", ".#..####..#.", ".#.######.#.", ".#...##...#.", ".#...##...#.", ".#...##...#.", ".#........#.", "..########..", "............"],
  admin: ["............", "........##..", "........##..", "........##..", ".....##.##..", ".....##.##..", ".....##.##..", "..##.##.##..", "..##.##.##..", "..##.##.##..", "..##.##.##..", "............"],
};

const FILTER_ICON = ["................", "............##..", ".#########.####.", ".#########.####.", "............##..", "................", "....##..........", ".#.####.#######.", ".#.####.#######.", "....##..........", "................", ".........##.....", ".######.####.##.", ".######.####.##.", ".........##.....", "................"];

function pixelIcon(rows) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${rows[0].length} ${rows.length}`);
  svg.setAttribute("width", rows[0].length * 2);
  svg.setAttribute("height", rows.length * 2);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("aria-hidden", "true");
  rows.forEach((row, y) => [...row].forEach((c, x) => {
    if (c !== "#") return;
    const r = document.createElementNS(SVG, "rect");
    r.setAttribute("x", x); r.setAttribute("y", y); r.setAttribute("width", 1); r.setAttribute("height", 1);
    r.setAttribute("fill", "currentColor");
    svg.append(r);
  }));
  return svg;
}

function diceIcon() {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("aria-hidden", "true");
  const rects = [[2, 1, 12, 1], [1, 2, 1, 12], [14, 2, 1, 12], [2, 14, 12, 1], [4, 4, 2, 2], [10, 4, 2, 2], [7, 7, 2, 2], [4, 10, 2, 2], [10, 10, 2, 2]];
  for (const [x, y, w, hh] of rects) {
    const r = document.createElementNS(SVG, "rect");
    r.setAttribute("x", x); r.setAttribute("y", y); r.setAttribute("width", w); r.setAttribute("height", hh);
    r.setAttribute("fill", "currentColor");
    svg.append(r);
  }
  return svg;
}

function randomButton() {
  const btn = h("button", { class: "dice", type: "button", title: t("dice.title"), "aria-label": t("dice.title"), "aria-haspopup": "dialog" }, diceIcon());
  btn.addEventListener("click", () => openCaseReel({ returnTo: btn, onUnauthorized: showLogin }));
  return btn;
}

let closeProfile = null;

document.addEventListener("click", (e) => { if (closeProfile && !e.target.closest(".profile")) closeProfile(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && closeProfile) closeProfile(true); });
swipeToClose("dialog.sheet[open]", "down", (dlg) => dlg.close());
swipeToClose(".profile-menu:not([hidden])", "right", () => closeProfile?.());

function friendRow(f) {
  const pic = h("span", { class: "friend-pic" });
  if (f.avatar) {
    const img = h("img", { src: `/api/avatar/${encodeURIComponent(f.user)}?v=${f.avatar}`, alt: "", width: 32, height: 32 });
    img.addEventListener("error", () => { pic.innerHTML = AVATAR; });
    pic.append(img);
  } else pic.innerHTML = AVATAR;
  let what, when;
  if (!f.online && f.lastTitle) {
    what = f.lastArtist ? `${f.lastTitle} – ${f.lastArtist}` : f.lastTitle;
    when = relTime(f.lastAt);
  } else if (!f.online) when = t("friends.lastSeen", { when: relTime(f.lastSeen) });
  else if (f.state === "playing" || f.state === "paused") {
    const track = f.artist ? `${f.title} – ${f.artist}` : f.title;
    what = f.state === "paused" ? t("friends.paused", { track }) : track;
  } else what = t("friends.idle");
  return h("li", { class: `friend${f.online ? " online" : ""}${f.state === "playing" ? " playing" : ""}` },
    pic,
    h("span", { class: "friend-text" },
      h("span", { class: "friend-name", title: f.name ? `${f.name} (@${f.user})` : f.user }, h("span", { class: "dot", "aria-hidden": "true" }),
        f.name ? h("span", { class: "friend-real" }, f.name) : f.user,
        f.name ? h("span", { class: "friend-handle muted" }, `@${f.user}`) : null),
      what ? h("span", { class: "friend-what", title: what }, what) : null,
      when ? h("span", { class: "friend-when muted" }, when) : null));
}

function friendsPanel() {
  const list = h("ul", { class: "friends" });
  const empty = h("p", { class: "muted friends-empty" }, t("friends.none"));
  let timer = null;
  const paint = () => {
    const friends = friendsSnapshot();
    if (!friends) {
      if (friendsFailed()) {
        empty.hidden = false;
        empty.textContent = t("friends.failed");
      }
      return;
    }
    list.replaceChildren(...friends.map(friendRow));
    empty.hidden = friends.some((f) => f.online);
    empty.textContent = friends.length ? "\u00a0" : t("friends.none");
  };
  onFriends(paint);
  const stop = () => {
    clearInterval(timer);
    timer = null;
  };
  const load = () => {
    if (!list.isConnected) return stop();
    refreshFriends().catch(() => {
      stop();
      showLogin();
    });
  };
  const el = h("section", { class: "friends-panel", "aria-label": t("friends.title") },
    h("h3", {}, t("friends.title")), list, empty);
  return {
    el,
    start() {
      stop();
      paint();
      timer = setInterval(load, 30000);
      load();
    },
    stop,
  };
}

function friendsDot(btn, user) {
  const dot = h("span", { class: "friends-dot", "aria-hidden": "true", hidden: true });
  const paint = () => {
    const n = (friendsSnapshot() || []).filter((f) => f.online).length;
    dot.hidden = !n;
    dot.textContent = n > 9 ? "9+" : String(n);
    btn.title = n ? `${user} · ${t("friends.onlineCount", { n })}` : user;
  };
  onFriends(paint);
  paint();
  return dot;
}

let changelog = null;

async function loadChangelog() {
  if (changelog) return changelog;
  const res = await fetch("/changelog.json", { cache: "no-cache" });
  if (!res.ok) throw new Error(String(res.status));
  changelog = await res.json();
  return changelog;
}

function openChangelog(version, returnTo) {
  const body = h("div", { class: "news-body", tabindex: "0" }, h("p", { class: "muted" }, t("common.loading")));
  const closeBtn = h("button", { class: "ghost news-close", type: "button", "aria-label": t("news.close"), title: t("news.close"), autofocus: true, onclick: () => dlg.close() }, "✕");
  const dlg = h("dialog", { class: "sheet card news", "aria-labelledby": "news-title" },
    h("div", { class: "news-head" }, h("h2", { id: "news-title" }, t("news.title")), closeBtn),
    body);
  dlg.addEventListener("click", (e) => {
    if (e.target !== dlg) return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
  });
  dlg.addEventListener("close", () => { dlg.remove(); returnTo?.focus(); });
  document.body.append(dlg);
  dlg.showModal();
  closeBtn.focus();
  loadChangelog().then((list) => {
    const entries = Array.isArray(list) ? list : [];
    if (!entries.length) return body.replaceChildren(h("p", { class: "muted" }, t("news.empty")));
    const rel = (r) => h("section", { class: r.version === version ? "news-rel current" : "news-rel" },
      h("h3", {}, h("span", { class: "news-ver" }, r.version), r.date ? h("span", { class: "news-date" }, r.date) : null,
        r.version === version ? h("span", { class: "tag" }, t("news.current")) : null),
      h("ul", {}, (r[lang] || r.en || []).map((line) => h("li", {}, line))));
    body.replaceChildren(...entries.slice(0, 3).map(rel));
    if (entries.length > 3) {
      const more = h("button", { class: "ghost news-more", type: "button", onclick: () => {
        more.replaceWith(...entries.slice(3).map(rel));
      } }, t("news.older"));
      body.append(more);
    }
  }).catch(() => body.replaceChildren(h("p", { class: "muted" }, t("news.failed"))));
}

let openRecsMenu = null;
let pendingRecs = false;
registerWorker();
onOpenRecs(() => { if (openRecsMenu) openRecsMenu(); else pendingRecs = true; });

let headerAvatar = { version: 0, paint() {} };

function profileMenu(user, admin, avatar, version) {
  const btn = h("button", { class: "avatar", type: "button", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": t("profile.label"), title: user });
  headerAvatar = { version: avatar || 0, paint() { paintAvatar(btn, this.version); } };
  headerAvatar.paint();
  const friends = friendsPanel();
  const recs = recsPanel({ onNavigate: () => close() });
  const settingsItem = h("button", { class: "ghost", type: "button", role: "menuitem", onclick: () => { close(); location.hash = "#/settings"; } }, t("settings.title"));
  const menu = h("div", { class: "profile-menu", role: "menu", hidden: true },
    h("div", { class: "profile-name" }, user, admin ? h("span", { class: "tag" }, "admin") : null),
    recs.el, friends.el, settingsItem,
    h("button", { class: "ghost", type: "button", role: "menuitem", "aria-haspopup": "dialog", onclick: () => { close(); openFeedback(btn); } }, t("settings.feedback")),
    h("button", { class: "ghost", type: "button", role: "menuitem", onclick: logout }, t("profile.logout")),
    h("p", { class: "powered" }, t("app.powered")),
    h("p", { class: "version" }, t("app.version", { v: version || "dev" }), " ",
      h("button", { class: "linkish news-link", type: "button", role: "menuitem", "aria-haspopup": "dialog", onclick: () => { close(); openChangelog(version, btn); } }, t("news.open"))));
  const close = (focus) => {
    menu.hidden = true;
    friends.stop();
    btn.setAttribute("aria-expanded", "false");
    closeProfile = null;
    if (focus === true) btn.focus();
  };
  btn.addEventListener("click", () => {
    if (!menu.hidden) return close();
    menu.hidden = false;
    friends.start();
    recs.start();
    btn.setAttribute("aria-expanded", "true");
    closeProfile = close;
  });
  openRecsMenu = () => { if (menu.hidden) btn.click(); };
  if (pendingRecs) { pendingRecs = false; setTimeout(openRecsMenu, 0); }
  return h("div", { class: "profile" }, btn, recBadge(), friendsDot(btn, user), menu);
}

function showApp(user, admin, avatar, me = {}) {
  setNewAlbums(me.newSince, me.ownAlbums, me.openedAlbums, me.renewedAlbums);
  setVinylAlbums(me.vinylAlbums);
  setUnread(me.recsUnread);
  let myName = me.name || "";
  startRecPolling();
  const TABS = admin === true ? [...BASE_TABS, ["admin", t("tab.admin")]] : BASE_TABS;
  const opts = { onUnauthorized: showLogin, admin: admin === true, user };
  setPlaylistUser(user);
  const views = Object.fromEntries(TABS.map(([k]) => [k, h("main", { class: `view view-${k}`, hidden: true })]));
  const links = Object.fromEntries(TABS.filter(([k]) => k !== "search").map(([k, label]) => [k, h("a", { class: "tab", href: `#/${k}`, title: label, "aria-label": label }, pixelIcon(TAB_ICONS[k]), h("span", { class: "tab-label", "aria-hidden": "true" }, label))]));
  for (const a of Object.values(links)) a.addEventListener("click", () => window.dispatchEvent(new Event("bm:tuck")));
  const titleEl = h("h1", { class: "page-title" });
  const setTitle = (text) => { titleEl.textContent = text; titleEl.title = text; document.title = `${text} · buddymusic`; };
  if (titleHandler) window.removeEventListener("page-title", titleHandler);
  titleHandler = (e) => setTitle(e.detail);
  window.addEventListener("page-title", titleHandler);
  const filterBtn = filterButton(pixelIcon(FILTER_ICON));
  const titleRow = h("div", { class: "title-row" }, titleEl, searchBox(), h("div", { class: "title-tools" }, filterBtn));
  const settingsView = h("main", { class: "view view-settings", hidden: true });
  let cameFromApp = false;
  const closeSettings = () => {
    if (cameFromApp) history.back();
    else location.hash = "#/library";
  };
  settingsView.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSettings(); });
  if (!playerBar) { playerBar = renderBar({ onUnauthorized: showLogin, onQuality: () => { location.hash = "#/settings"; } }); playerBar.append(renderQueue()); }
  restoreSession(user);
  root.replaceChildren(
    h("header", { class: "top" },
      h("nav", { class: "tabs", "aria-label": t("tab.sections") }, Object.values(links)),
      randomButton(),
      profileMenu(user, admin, avatar, me.version)),
    titleRow,
    ...Object.values(views),
    settingsView,
    playerBar);
  renderUpload(views.upload, opts);
  let shown = "";
  let lastTab = "";
  const route = () => {
    const parts = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
    const inSettings = parts[0] === "settings";
    if (inSettings && settingsView.hidden) {
      cameFromApp = lastTab !== "";
      settingsView.hidden = false;
      document.body.classList.add("settings-open");
      renderSettings(settingsView, {
        onClose: closeSettings,
        user,
        avatar: headerAvatar.version,
        name: myName,
        onName: (n) => { myName = n; },
        onAvatar: (v) => { headerAvatar.version = v; headerAvatar.paint(); },
        onLogin: showLogin,
      });
    } else if (!inSettings && !settingsView.hidden) {
      settingsView.hidden = true;
      document.body.classList.remove("settings-open");
    }
    if (inSettings) {
      setTitle(t("settings.title"));
      titleRow.classList.remove("no-search");
      filterBtn.hidden = true;
      return;
    }
    const tab = TABS.some(([k]) => k === parts[0]) ? parts[0] : "library";
    for (const [k] of TABS) {
      views[k].hidden = k !== tab;
      if (!links[k]) continue;
      links[k].classList.toggle("on", k === tab);
      if (k === tab) links[k].setAttribute("aria-current", "page");
      else links[k].removeAttribute("aria-current");
    }
    setTitle(TABS.find(([k]) => k === tab)[1]);
    titleRow.classList.toggle("no-search", tab === "upload" || tab === "admin");
    filterBtn.hidden = tab !== "library" || !libraryHasFilter(parts.slice(1));
    const key = tab === "library" ? libraryKey(parts.slice(1)) : [tab, ...parts.slice(1)].join("/");
    const prevPage = currentPage;
    const prevHash = currentHash;
    currentPage = key;
    currentHash = location.hash;
    if (key !== prevPage) cancelScrollRestore();
    if (tab === "library" && key !== shown) {
      const fromLibrary = prevPage.startsWith("library/") && !prevPage.startsWith("library/album/");
      if (key.startsWith("library/album/")) setLibraryBack(fromLibrary ? prevHash : "#/library", fromLibrary);
      const done = renderLibrary(views.library, parts.slice(1), opts);
      if (LIST_PAGES.has(key) || key === pageBefore) restoreScroll(key, done);
      else window.scrollTo(0, 0);
    }
    if (tab === "search" && lastTab !== "search") renderSearch(views.search, opts);
    if (tab === "favorites" && lastTab !== "favorites") renderFavorites(views.favorites, opts);
    if (tab === "playlists" && key !== shown) {
      const done = renderPlaylists(views.playlists, parts.slice(1), opts);
      if (LIST_PAGES.has(key) || key === pageBefore) restoreScroll(key, done);
      else window.scrollTo(0, 0);
    }
    if ((tab === "library" || tab === "playlists") && key === shown && key !== prevPage) restoreScroll(key);
    if (key !== prevPage) pageBefore = prevPage;
    if (tab === "admin" && lastTab !== "admin") renderAdmin(views.admin, opts);
    if (tab === "library" || tab === "playlists") shown = key;
    lastTab = tab;
  };
  if (routeHandler) window.removeEventListener("hashchange", routeHandler);
  routeHandler = route;
  window.addEventListener("hashchange", route);
  route();
}

const LIST_PAGES = new Set(["library/home", "library/newest", "library/artists", "playlists"]);
const scrollPos = new Map();
let currentPage = "";
let currentHash = "";
let pageBefore = "";
let restoreToken = 0;
let restoring = false;

function libraryKey(parts) {
  const [kind, id] = parts;
  if ((kind === "album" || kind === "artist" || kind === "decade") && id) return `library/${kind}/${id}`;
  if (kind === "artists" || kind === "newest" || (kind === "home" && libraryDefault === "home")) return `library/${kind}`;
  return `library/${libraryDefault}`;
}

function cancelScrollRestore() {
  restoreToken++;
  restoring = false;
}

function restoreScroll(page, done) {
  const y = scrollPos.get(page) || 0;
  const token = ++restoreToken;
  if (y <= 0) { restoring = false; window.scrollTo(0, 0); return; }
  restoring = true;
  const started = performance.now();
  const step = () => {
    if (token !== restoreToken) return;
    const room = document.documentElement.scrollHeight - window.innerHeight;
    const timedOut = performance.now() - started > 2500;
    if (room >= y || timedOut) {
      window.scrollTo(0, Math.min(y, Math.max(0, room)));
      requestAnimationFrame(() => { if (token === restoreToken) restoring = false; });
      return;
    }
    requestAnimationFrame(step);
  };
  Promise.resolve(done).catch(() => {}).then(() => requestAnimationFrame(step));
}

if ("scrollRestoration" in history) history.scrollRestoration = "manual";
window.addEventListener("scroll", () => { if (!restoring && currentPage) scrollPos.set(currentPage, window.scrollY); }, { passive: true });
for (const ev of ["wheel", "touchstart", "keydown"]) window.addEventListener(ev, () => { if (restoring) cancelScrollRestore(); }, { passive: true });

async function boot() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if (!parts[0] || parts[0] === "library") prefetchLibrary(parts.slice(1));
  try {
    const res = await fetch("/api/me");
    if (res.ok) {
      const me = await res.json();
      return showApp(me.user, me.admin, me.avatar, me);
    }
  } catch {}
  dropLibraryPrefetch();
  showLogin();
}

let scrollTick = false;
function syncScrolled() {
  scrollTick = false;
  document.body.classList.toggle('scrolled', window.scrollY > 8);
}
window.addEventListener('scroll', () => {
  if (scrollTick) return;
  scrollTick = true;
  requestAnimationFrame(syncScrolled);
}, { passive: true });
syncScrolled();

boot();
