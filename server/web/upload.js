import { t } from "./i18n.js";
import { MAX_ARTISTS, artistEditor, artistNames } from "./artistinputs.js";
import { LABELS, fieldList, fromMediaTags, fromFileName, mostCommon, present, trackNumber } from "./tags.js";

const ALBUM_FIELDS = ["artist", "album", "year"];
const ROW_FIELDS = ["title", "track"];
const ERRORS = {
  "unsupported-type": t("upload.err.type"),
  "too-large": t("upload.err.tooLarge"),
  "cover-too-large": t("upload.err.coverTooLarge"),
  "unsupported-cover-type": t("upload.err.coverType"),
  "exists": t("upload.err.exists"),
  "probe-failed": t("upload.err.probe"),
  "convert-failed": t("upload.err.convert"),
  "unauthorized": t("upload.err.unauthorized"),
};

let state = { files: [], cover: null, back: null, edited: new Set(), busy: false, nextId: 1, albumArtists: [], genres: [] };
const MAX_GENRES = 8;
let genreListPromise = null;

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

let ui = {};

function readTags(file) {
  return new Promise((resolve) => {
    if (!window.jsmediatags || /\.(ogg|opus|wma)$/i.test(file.name)) return resolve({ tags: null, picture: null });
    window.jsmediatags.read(file, {
      onSuccess: (r) => resolve({ tags: fromMediaTags(r.tags), picture: r.tags?.picture || null }),
      onError: () => resolve({ tags: null, picture: null }),
    });
  });
}

function pending() {
  return state.files.filter((e) => e.status !== "done");
}

function album() {
  const out = {};
  for (const k of ALBUM_FIELDS) out[k] = String(ui.album[k].value || "").trim();
  return out;
}

function albumKey(a) {
  const artist = (a.artist || "").toLowerCase();
  const name = (a.album || "").toLowerCase();
  return artist && name ? artist + "\u0000" + name : "";
}

const folderCovers = new Map();

function folderCover(a) {
  const key = albumKey(a);
  if (!key) return false;
  if (!folderCovers.has(key)) {
    folderCovers.set(key, "pending");
    const q = new URLSearchParams({ artist: a.artist, album: a.album });
    fetch("/api/covers?" + q).then((r) => r.ok ? r.json() : { exists: false }).then((b) => {
      folderCovers.set(key, !!b.exists);
      refresh();
    }).catch(() => folderCovers.delete(key));
  }
  return folderCovers.get(key) === true;
}

function batchCover() {
  return state.files.some((e) => e.status !== "done" && e.fileTags?.cover);
}

function coverState(entry, a) {
  if (state.cover) return "picked";
  if (entry.fileTags?.cover) return "own";
  if (entry.serverMissing.includes("cover")) return folderCover(a) ? "folder" : "";
  if (batchCover()) return "album";
  if (folderCover(a)) return "folder";
  return entry.fileTags ? "" : "unknown";
}

function missingOf(entry) {
  const a = album();
  const miss = [];
  if (!present("title", entry.title)) miss.push("title");
  if (!present("artist", a.artist)) miss.push("artist");
  if (!present("album", a.album)) miss.push("album");
  if (!present("track", entry.track)) miss.push("track");
  if (!coverState(entry, a)) miss.push("cover");
  return miss;
}

function prefillAlbum() {
  const readable = pending().filter((e) => e.fileTags);
  for (const k of ALBUM_FIELDS) {
    if (state.edited.has(k)) continue;
    ui.album[k].value = mostCommon(readable.map((e) => e.fileTags[k]));
  }
  if (!state.edited.has("genre")) {
    state.genres = splitGenres(mostCommon(readable.map((e) => e.fileTags.genre)));
    renderGenres();
  }
}

function splitGenres(raw) {
  const out = [];
  for (const part of String(raw || "").split(/[;\u0000]/)) addGenreTo(out, part);
  return out;
}

function addGenreTo(list, name) {
  const g = String(name || "").replace(/\s+/g, " ").trim();
  if (!g || list.length >= MAX_GENRES || list.some((x) => x.toLowerCase() === g.toLowerCase())) return false;
  list.push(g);
  return true;
}

function loadGenreList() {
  if (!genreListPromise) {
    genreListPromise = fetch("/api/music/genres").then((r) => r.ok ? r.json() : Promise.reject(r.status))
      .then((b) => Array.isArray(b.list) ? b.list : []);
    genreListPromise.catch(() => { genreListPromise = null; });
  }
  return genreListPromise;
}

function toggleGenre(name) {
  const i = state.genres.findIndex((x) => x.toLowerCase() === name.toLowerCase());
  if (i >= 0) state.genres.splice(i, 1);
  else addGenreTo(state.genres, name);
  state.edited.add("genre");
  renderGenres();
}

function renderGenres() {
  if (!ui.genreChips) return;
  const chosen = new Set(state.genres.map((g) => g.toLowerCase()));
  const names = [...ui.genreCanon];
  for (const g of state.genres) if (!names.some((n) => n.toLowerCase() === g.toLowerCase())) names.push(g);
  ui.genreChips.replaceChildren(...names.map((n) => {
    const on = chosen.has(n.toLowerCase());
    return h("button", { type: "button", class: "pill genre-chip" + (on ? " on" : ""), "aria-pressed": String(on),
      disabled: state.busy, onclick: () => toggleGenre(n) }, n);
  }));
}

function genreField() {
  ui.genreCanon = [];
  ui.genreChips = h("div", { class: "upload-genres", role: "group", "aria-label": t("upload.genres") });
  const add = () => {
    const v = ui.genreInput.value;
    if (addGenreTo(state.genres, v)) state.edited.add("genre");
    ui.genreInput.value = "";
    renderGenres();
  };
  ui.genreInput = h("input", { type: "text", maxlength: "60", placeholder: t("upload.genreAdd"), autocomplete: "off",
    "aria-label": t("upload.genreAdd"),
    onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } },
    onchange: add });
  loadGenreList().then((list) => { ui.genreCanon = list; renderGenres(); }).catch(() => {});
  renderGenres();
  return h("div", { class: "field upload-genre-field" }, h("span", {}, t("upload.genres")), ui.genreChips, ui.genreInput);
}

function resetAlbum() {
  state.edited = new Set();
  state.cover = null;
  state.back = null;
  state.albumArtists.length = 0;
  state.genres = [];
  ui.renderAlbumArtists();
  renderGenres();
  for (const k of ALBUM_FIELDS) ui.album[k].value = "";
  ui.coverInput.value = "";
  ui.backInput.value = "";
  renderBack();
  ui.vinyl.checked = false;
}

function addFiles(list) {
  const all = [...list];
  const skipped = all.filter((f) => !/\.(mp3|flac)$/i.test(f.name));
  if (skipped.length) alert(t("upload.onlyMp3Flac", { files: skipped.map((f) => f.name).join(", ") }));
  list = all.filter((f) => !skipped.includes(f));
  if (!list.length) return;
  if (!pending().length) resetAlbum();
  for (const file of list) {
    const guess = fromFileName(file.name);
    const entry = { id: state.nextId++, file, fileTags: undefined, picture: null, title: guess.title, track: guess.track, disc: guess.disc,
      artists: [], skip: new Set(), serverMissing: [], status: "reading" };
    state.files.push(entry);
    entry.el = buildRow(entry);
    ui.list.append(entry.el.row);
    readTags(file).then(({ tags, picture }) => {
      entry.fileTags = tags;
      entry.picture = picture?.data?.length ? picture : null;
      entry.status = "pending";
      if (tags) {
        if (present("title", tags.title)) entry.title = tags.title;
        if (present("track", tags.track)) entry.track = String(trackNumber(tags.track));
        if (present("track", tags.disc)) entry.disc = String(trackNumber(tags.disc));
      }
      buildFields(entry);
      prefillAlbum();
      sortRows();
      refresh();
    });
  }
  refresh();
}

function buildRow(entry) {
  const chips = h("div", { class: "chips" });
  const fields = h("div", { class: "song" });
  const bar = h("i");
  const msg = h("div", { class: "msg" });
  const state_ = h("span", { class: "state" }, t("upload.reading"));
  const remove = h("button", { class: "icon", title: t("upload.remove"), onclick: () => removeEntry(entry) }, "×");
  const row = h("div", { class: "row" },
    h("div", { class: "row-head" }, h("span", { class: "fn" }, entry.file.name), state_, remove),
    fields, chips, h("div", { class: "progress" }, bar), msg);
  return { row, chips, fields, bar, msg, state: state_, remove, inputs: {} };
}

function rowInput(entry, key) {
  const numeric = key !== "title";
  const el = h("input", {
    type: numeric ? "number" : "text",
    min: numeric ? "1" : null,
    inputmode: numeric ? "numeric" : null,
    value: entry[key] || "",
    placeholder: t("upload.required"),
    "aria-label": t("upload.fieldFor", { field: LABELS[key], file: entry.file.name }),
    oninput: (e) => {
      entry[key] = e.target.value;
      entry.serverMissing = entry.serverMissing.filter((k) => k !== key);
      refresh();
    },
    onchange: () => { if (key !== "title") { sortRows(); refresh(); } },
  });
  entry.el.inputs[key] = el;
  return h("label", { class: "field " + key }, h("span", {}, LABELS[key]), el);
}

function buildFields(entry) {
  const keys = present("track", entry.disc) ? [...ROW_FIELDS, "disc"] : ROW_FIELDS;
  const extra = artistEditor(entry.artists, () => MAX_ARTISTS - 1 - state.albumArtists.length, t("upload.songArtists"),
    (el) => { entry.el.artistInputs = el; });
  const pills = h("div", { class: "pills" });
  const credits = h("div", { class: "field song-credits" }, h("span", {}, t("upload.songBy")), pills);
  entry.el.fields.replaceChildren(...keys.map((k) => rowInput(entry, k)), credits, extra.box);
  entry.el.renderArtists = extra.render;
  entry.el.credits = { box: credits, pills, key: null, buttons: [] };
  renderCredits(entry);
}

function leadArtists() {
  const a = album();
  return a.artist ? artistNames([a.artist, ...state.albumArtists]) : [];
}

function creditedArtists(entry, lead) {
  const on = lead.filter((n) => !entry.skip.has(n.toLowerCase()));
  return on.length ? on : lead;
}

function renderCredits(entry) {
  const c = entry.el.credits;
  if (!c) return;
  const lead = leadArtists();
  const on = creditedArtists(entry, lead);
  const key = JSON.stringify([lead, on]);
  if (key === c.key) return;
  c.key = key;
  c.box.hidden = lead.length < 2;
  c.buttons = lead.map((name) => {
    const active = on.includes(name);
    return h("button", { type: "button", class: "pill" + (active ? " on" : ""), "aria-pressed": String(active),
      disabled: entry.status === "uploading" || entry.status === "done" || state.busy,
      onclick: () => {
        const low = name.toLowerCase();
        if (entry.skip.has(low)) entry.skip.delete(low);
        else if (creditedArtists(entry, lead).length > 1) entry.skip.add(low);
        refresh();
      } }, name);
  });
  c.pills.replaceChildren(...c.buttons);
}

function sortKey(e) {
  return [trackNumber(e.disc) || 1, trackNumber(e.track) || 1e6, e.file.name];
}

function sortRows() {
  const sorted = [...state.files].sort((x, y) => {
    const a = sortKey(x), b = sortKey(y);
    return a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]);
  });
  const order = state.files.map((e) => e.id).join();
  state.files = sorted;
  if (sorted.map((e) => e.id).join() !== order) ui.list.append(...sorted.map((e) => e.el.row));
}

function chip(text, cls) {
  return h("span", { class: "chip " + cls }, text);
}

const COVER_CHIPS = {
  picked: [t("upload.chip.picked"), "ok"],
  own: [t("upload.chip.own"), "ok"],
  album: [t("upload.chip.album"), "ok"],
  folder: [t("upload.chip.folder"), "ok"],
  unknown: [t("upload.chip.unknown"), "warn"],
};

function renderChips(entry, miss) {
  const el = entry.el.chips;
  if (entry.status === "reading" || entry.status === "done") return el.replaceChildren();
  const out = miss.map((k) => chip(t("upload.missing", { field: LABELS[k] }), "bad"));
  const c = COVER_CHIPS[coverState(entry, album())];
  if (c) out.push(chip(c[0], c[1]));
  if (entry.fileTags === null) out.push(chip(t("upload.unreadable"), "warn"));
  el.replaceChildren(...out);
}

function removeEntry(entry) {
  if (entry.status === "uploading") return;
  state.files = state.files.filter((e) => e !== entry);
  entry.el.row.remove();
  prefillAlbum();
  refresh();
}

let previewUrl = "";

function renderCover(a) {
  const withPic = state.cover ? null : pending().find((e) => e.picture);
  const src = state.cover || withPic;
  if (src !== ui.coverSrc) {
    ui.coverSrc = src;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    let blob = state.cover;
    if (withPic) {
      const fmt = String(withPic.picture.format || "image/jpeg");
      blob = new Blob([new Uint8Array(withPic.picture.data)], { type: fmt.startsWith("image/") ? fmt : "image/" + fmt });
    }
    previewUrl = blob ? URL.createObjectURL(blob) : "";
    ui.preview.replaceChildren(previewUrl ? h("img", { src: previewUrl, alt: t("upload.coverPreview") }) : h("span", {}, t("upload.noCover")));
  }
  if (state.cover) ui.coverNote.textContent = t("upload.note.picked");
  else if (withPic) ui.coverNote.textContent = t("upload.note.embedded", { file: withPic.file.name });
  else if (folderCover(a)) ui.coverNote.textContent = t("upload.note.folder");
  else ui.coverNote.textContent = t("upload.note.pick");
}

let backUrl = "";

function renderBack() {
  if (backUrl) URL.revokeObjectURL(backUrl);
  backUrl = state.back ? URL.createObjectURL(state.back) : "";
  ui.backPreview.replaceChildren(backUrl ? h("img", { src: backUrl, alt: t("upload.backPreview") }) : h("span", {}, t("upload.noBack")));
  ui.backPreview.hidden = !backUrl;
}

function refresh() {
  let ready = 0, blocked = 0, done = 0;
  const open = pending();
  ui.albumBox.hidden = open.length === 0;
  const a = album();
  const needAlbum = new Set();
  for (const e of state.files) {
    e.el.row.dataset.status = e.status;
    renderCredits(e);
    if (e.status === "done") { done++; e.el.state.textContent = t("upload.inLibrary"); renderChips(e, []); continue; }
    if (e.status === "reading") { blocked++; renderChips(e, []); continue; }
    const miss = missingOf(e);
    renderChips(e, miss);
    for (const k of miss) if (ALBUM_FIELDS.includes(k)) needAlbum.add(k);
    for (const k of ROW_FIELDS) e.el.inputs[k]?.classList.toggle("need", miss.includes(k));
    if (e.status === "uploading") { e.el.state.textContent = t("upload.uploadingRow"); continue; }
    if (miss.length) { blocked++; e.el.state.textContent = t("upload.needs", { fields: fieldList(miss) }); }
    else { ready++; e.el.state.textContent = e.status === "error" ? t("upload.retry") : t("upload.ready"); }
    e.el.row.classList.toggle("blocked", miss.length > 0);
  }
  for (const k of ALBUM_FIELDS) ui.album[k].classList.toggle("need", needAlbum.has(k));
  if (open.length) renderCover(a);
  const coverMissing = open.some((e) => e.status !== "reading" && missingOf(e).includes("cover"));
  ui.coverBox.classList.toggle("need", coverMissing);
  const total = ready + blocked;
  ui.upload.disabled = state.busy || ready === 0 || blocked > 0;
  ui.upload.textContent = state.busy ? t("upload.uploading") : total ? t("upload.uploadN", { n: total }) : t("upload.upload");
  const parts = [];
  if (total) parts.push(t("upload.readyOf", { ready, total }));
  if (blocked) parts.push(t("upload.needTags", { n: blocked }));
  if (done) parts.push(t("upload.uploaded", { n: done }));
  ui.summary.textContent = parts.length ? parts.join(" · ") : t("upload.noFiles");
  ui.clear.hidden = done === 0;
}

function tagPayload(entry) {
  const a = album();
  const out = {};
  for (const k of ROW_FIELDS) {
    const v = String(entry[k] ?? "").trim();
    if (v) out[k] = v;
  }
  const disc = String(entry.disc ?? "").trim();
  if (disc) out.disc = disc;
  for (const k of ALBUM_FIELDS) if (a[k]) out[k] = a[k];
  if (state.edited.has("genre") && state.genres.length) out.genres = [...state.genres];
  if (a.artist && (state.albumArtists.length || entry.artists.length)) {
    out.albumArtists = artistNames([a.artist, ...state.albumArtists]);
    out.artists = artistNames([...creditedArtists(entry, out.albumArtists), ...entry.artists]);
  }
  return out;
}

function send(entry) {
  return new Promise((resolve) => {
    const fd = new FormData();
    fd.append("tags", JSON.stringify(tagPayload(entry)));
    if (state.cover) fd.append("cover", state.cover, state.cover.name);
    if (state.back) fd.append("back", state.back, state.back.name);
    if (ui.vinyl.checked) fd.append("vinyl", "1");
    fd.append("file", entry.file, entry.file.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) entry.el.bar.style.width = (100 * e.loaded / e.total) + "%"; };
    xhr.onload = () => {
      let body = {};
      try { body = JSON.parse(xhr.responseText); } catch {}
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => resolve({ status: 0, body: { error: "network" } });
    xhr.send(fd);
  });
}

function setRowEnabled(entry, on) {
  for (const el of Object.values(entry.el.inputs)) el.disabled = !on;
  for (const el of entry.el.artistInputs || []) el.disabled = !on;
  for (const el of entry.el.credits?.buttons || []) el.disabled = !on;
}

function setAlbumEnabled(on) {
  for (const k of ALBUM_FIELDS) ui.album[k].disabled = !on;
  for (const el of ui.albumArtistInputs || []) el.disabled = !on;
  ui.coverInput.disabled = !on;
  ui.backInput.disabled = !on;
  ui.vinyl.disabled = !on;
  ui.genreInput.disabled = !on;
  renderGenres();
}

async function uploadAll() {
  if (state.busy) return;
  state.busy = true;
  setAlbumEnabled(false);
  refresh();
  const order = [...state.files].sort((x, y) => (y.fileTags?.cover ? 1 : 0) - (x.fileTags?.cover ? 1 : 0));
  for (const e of order) {
    if (e.status === "done" || e.status === "reading" || missingOf(e).length) continue;
    e.status = "uploading";
    e.el.msg.textContent = "";
    e.el.bar.style.width = "0";
    setRowEnabled(e, false);
    refresh();
    const { status, body } = await send(e);
    setRowEnabled(e, true);
    if (status === 201) {
      e.status = "done";
      e.el.msg.textContent = t("upload.added", { path: body.libraryPath || body.filename });
      e.el.fields.replaceChildren();
      e.el.inputs = {};
      e.el.artistInputs = [];
      e.el.renderArtists = null;
      const key = albumKey(album());
      if (key) folderCovers.set(key, true);
    } else if (status === 422 && body.missing) {
      e.status = "error";
      e.serverMissing = body.missing;
      e.el.msg.textContent = t("upload.serverMissing", { fields: fieldList(body.missing) });
      if (body.missing.includes("cover")) folderCovers.delete(albumKey(album()));
    } else if (status === 401) {
      e.status = "error";
      e.el.msg.textContent = ERRORS.unauthorized;
      unlockAlbum();
      refresh();
      onUnauthorized();
      return;
    } else {
      e.status = "error";
      e.el.msg.textContent = ERRORS[body.error] || t("upload.failed", { error: body.error || status });
    }
    refresh();
  }
  unlockAlbum();
  refresh();
}

function unlockAlbum() {
  state.busy = false;
  setAlbumEnabled(true);
}

let onUnauthorized = () => {};

function albumInput(key) {
  const el = h("input", {
    type: "text",
    inputmode: key === "year" ? "numeric" : null,
    placeholder: key === "artist" || key === "album" ? t("upload.required") : t("upload.optional"),
    oninput: () => { state.edited.add(key); refresh(); },
  });
  ui.album[key] = el;
  const field = h("label", { class: "field" }, h("span", {}, LABELS[key]), el);
  if (key !== "artist") return field;
  const extra = artistEditor(state.albumArtists, () => MAX_ARTISTS - 1, t("upload.moreArtists"), (els) => { ui.albumArtistInputs = els; },
    () => { for (const e of state.files) e.el.renderArtists?.(); refresh(); }, refresh);
  ui.renderAlbumArtists = () => {
    extra.render();
    for (const e of state.files) e.el.renderArtists?.();
  };
  return [field, extra.box];
}

const HOWTO_SECTIONS = ["Cd", "Cover", "Vinyl"];

function howtoText(text) {
  const out = [];
  let list = null;
  for (const raw of text.split(/\n\s*\n/)) {
    const p = raw.trim();
    if (!p) continue;
    const m = p.match(/^\d+\.\s+([\s\S]*)$/);
    if (m) {
      if (!list) { list = h("ol", { class: "howto-steps" }); out.push(list); }
      list.append(h("li", {}, m[1]));
    } else {
      list = null;
      out.push(h("p", {}, p));
    }
  }
  return out;
}

function howtoAccordion() {
  const items = HOWTO_SECTIONS.map((key, i) => {
    const panel = h("div", { class: "howto-panel", id: `howto-panel-${key}`, role: "region", "aria-labelledby": `howto-head-${key}` },
      ...howtoText(t(`upload.howto${key}`)));
    const head = h("button", { class: "howto-head", type: "button", id: `howto-head-${key}`, "aria-controls": panel.id,
      onclick: () => toggle(i) }, h("span", {}, t(`upload.howto${key}Title`)), h("span", { class: "howto-sign", "aria-hidden": "true" }));
    return { head, panel, box: h("section", { class: "howto-item" }, h("h3", {}, head), panel) };
  });
  function toggle(i) {
    const opening = items[i].head.getAttribute("aria-expanded") !== "true";
    items.forEach((it, j) => {
      const open = j === i && opening;
      it.head.setAttribute("aria-expanded", String(open));
      it.panel.hidden = !open;
      it.box.classList.toggle("open", open);
    });
  }
  toggle(0);
  return items.map((it) => it.box);
}

function openHowto(returnTo) {
  const closeBtn = h("button", { class: "ghost news-close", type: "button", "aria-label": t("news.close"), title: t("news.close"), onclick: () => dlg.close() }, "✕");
  const dlg = h("dialog", { class: "sheet card news howto", "aria-labelledby": "howto-title" },
    h("div", { class: "news-head" }, h("h2", { id: "howto-title" }, t("upload.howtoTitle")), closeBtn),
    h("div", { class: "news-body howto-body", tabindex: "0" }, ...howtoAccordion()));
  dlg.addEventListener("click", (e) => {
    if (e.target !== dlg) return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
  });
  dlg.addEventListener("close", () => { dlg.remove(); returnTo?.focus(); });
  document.body.append(dlg);
  dlg.showModal();
  closeBtn.focus();
}

export function renderUpload(container, opts = {}) {
  state = { files: [], cover: null, back: null, edited: new Set(), busy: false, nextId: 1, albumArtists: [], genres: [] };
  ui = { album: {}, renderAlbumArtists: () => {} };
  if (opts.onUnauthorized) onUnauthorized = opts.onUnauthorized;
  const picker = h("input", { type: "file", multiple: true, accept: ".mp3,.flac,audio/mpeg,audio/flac", hidden: true,
    onchange: (e) => { addFiles(e.target.files); e.target.value = ""; } });
  const drop = h("div", { class: "drop", tabindex: "0", role: "button",
    onclick: () => picker.click(),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); picker.click(); } },
    ondragover: (e) => { e.preventDefault(); drop.classList.add("over"); },
    ondragleave: () => drop.classList.remove("over"),
    ondrop: (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles(e.dataTransfer.files); },
  }, h("strong", {}, t("upload.drop")), h("span", {}, t("upload.dropHint")), picker);

  ui.coverInput = h("input", { type: "file", accept: ".jpg,.jpeg,.png,.webp,.heic,.heif,.avif,image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif", onchange: (e) => {
    state.cover = e.target.files[0] || null;
    refresh();
  } });
  ui.preview = h("div", { class: "preview" }, h("span", {}, t("upload.noCover")));
  ui.coverNote = h("span", { class: "muted" });
  ui.backInput = h("input", { type: "file", accept: ".jpg,.jpeg,.png,.webp,.heic,.heif,.avif,image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif", onchange: (e) => {
    state.back = e.target.files[0] || null;
    renderBack();
  } });
  ui.backPreview = h("div", { class: "preview back-preview", hidden: true });
  ui.coverBox = h("div", { class: "cover" }, ui.preview,
    h("label", { class: "field" }, h("span", {}, LABELS.cover), ui.coverInput, ui.coverNote),
    h("label", { class: "field back-field" }, h("span", {}, t("upload.back")), ui.backInput, h("span", { class: "muted" }, t("upload.backNote"))),
    ui.backPreview);
  ui.vinyl = h("input", { type: "checkbox" });
  ui.albumBox = h("section", { class: "card album", hidden: true },
    h("h2", {}, t("tag.album")),
    h("p", { class: "muted" }, t("upload.albumHint")),
    h("div", { class: "album-grid" }, ui.coverBox, h("div", { class: "fields" }, ...ALBUM_FIELDS.map(albumInput), genreField(),
      h("label", { class: "field edit-check" }, ui.vinyl, h("span", {}, t("upload.vinyl"))))));

  ui.list = h("div", { class: "list", "data-empty": t("upload.emptyList") });
  ui.summary = h("span", { class: "muted" });
  ui.upload = h("button", { class: "primary", onclick: uploadAll, disabled: true }, t("upload.upload"));
  ui.clear = h("button", { class: "ghost", hidden: true, onclick: () => {
    for (const e of state.files.filter((x) => x.status === "done")) e.el.row.remove();
    state.files = state.files.filter((x) => x.status !== "done");
    refresh();
  } }, t("upload.clear"));

  const howto = h("button", { class: "ghost howto-btn", type: "button", "aria-haspopup": "dialog", "aria-label": t("upload.howtoTitle"),
    onclick: () => openHowto(howto) }, "? ", t("upload.howto"));
  container.replaceChildren(
    h("div", { class: "upload-top" }, howto),
    drop, ui.albumBox,
    h("section", { class: "card files" }, h("h2", {}, t("search.songs")), ui.list,
      h("div", { class: "foot" }, ui.summary, h("div", { class: "actions" }, ui.clear, ui.upload))));
  refresh();
}
