import {
  MODULE_ID, t, esc, setting, getFP, getAH, audioExtensions, extOf, isAudio, mimeFor,
  safeFileName, stripExt, routePath, joinPath, soundNameFromPath, fmtDuration, fmtBytes, ensureDirectory,
  uploadFile, sortedSounds, nextSort, createPlaylist, runPool, uniqueName
} from "./util.js";
import { HelperClient } from "./helper-client.js";

const { ApplicationV2 } = foundry.applications.api;

const FORMATS = ["best", "mp3", "ogg", "opus", "m4a", "flac", "wav"];
const LOSSLESS = new Set(["best", "flac", "wav"]);
const QUALITIES = ["0", "320K", "256K", "192K", "160K", "128K", "96K", "64K"];
const DENSITY = () => CONST.SORT_INTEGER_DENSITY ?? 100000;
const MANUAL = () => CONST.PLAYLIST_SORT_MODES?.MANUAL ?? "m";
const ALPHA = () => CONST.PLAYLIST_SORT_MODES?.ALPHABETICAL ?? "a";

/** API of "Maxicze's Radio Stations" when it is active and new enough to create stations from an import. */
function radioApi() {
  const mod = game.modules.get("radio-stations");
  const api = mod?.active ? mod.api : null;
  return (api?.promptStation && api?.createStation) ? api : null;
}

export class MusicManager extends ApplicationV2 {
  static _instance = null;

  static get instance() {
    return this._instance;
  }

  static open(tab) {
    if (!game.user.isGM) return ui.notifications.warn(t("Err.GMOnly"));
    this._instance ??= new this();
    if (tab) this._instance.tab = tab;
    this._instance.render({ force: true });
    return this._instance;
  }

  static DEFAULT_OPTIONS = {
    id: "music-importer-manager",
    classes: ["music-importer"],
    tag: "div",
    window: { title: "MUSICIMP.Title", icon: "fas fa-music", resizable: true },
    position: { width: 1000, height: 740 },
    actions: {
      miTab(ev, el) { this.tab = el.dataset.tab; this.render(); },
      selectPlaylist(ev, el) { this.selectedId = el.dataset.id; this.render(); },
      createPlaylist() { return this._createPlaylist(); },
      deletePlaylist() { return this._deletePlaylist(); },
      togglePlaylist() {
        const p = this._playlist();
        if (p) return p.playing ? p.stopAll() : p.playAll();
      },
      openSheet() { this._playlist()?.sheet.render(true); },
      addServerFile() { return this._addServerFile(); },
      soundPlay(ev, el) {
        const p = this._playlist();
        const s = p?.sounds.get(el.closest("[data-id]").dataset.id);
        if (s) return s.playing ? p.stopSound(s) : p.playSound(s);
      },
      soundPreview(ev, el) { return this._preview(el.closest("[data-id]").dataset.id); },
      soundUp(ev, el) { return this._moveSound(el.closest("[data-id]").dataset.id, -1); },
      soundDown(ev, el) { return this._moveSound(el.closest("[data-id]").dataset.id, 1); },
      soundDelete(ev, el) { return this._deleteSounds([el.closest("[data-id]").dataset.id]); },
      deleteSelected() {
        const ids = [...this.element.querySelectorAll(".mi-sel:checked")].map(c => c.dataset.id);
        if (ids.length) return this._deleteSounds(ids);
      },
      importToLocal() {
        Object.assign(this.miState.local, { target: this.selectedId ?? "new", grouping: "single" });
        this.tab = "local";
        this.render();
      },
      importToOnline() {
        this.miState.online.target = this.selectedId ?? "new";
        this.tab = "online";
        this.render();
      },
      pickLocalFolder() { this.element.querySelector(".mi-input-folder")?.click(); },
      pickLocalFiles() { this.element.querySelector(".mi-input-files")?.click(); },
      clearLocal() { this.miState.local.files = []; this.render(); },
      browseDir(ev, el) { this._browseDir(el.dataset.target); },
      importLocal() { return this._importLocal(); },
      importServerFolder() { return this._pickServerFolder(); },
      helperCheck() { return this._checkHelper(true); },
      helperLaunch() { return this._launchHelper(true); },
      async helperOpenFolder() {
        try {
          // Helper running: it opens Explorer itself (works even without the link registration).
          await this.helper.openFolder();
          ui.notifications.info(t("Helper.FolderOpened"));
        } catch {
          this._openLaunchPage("open");
          ui.notifications.info(t("Helper.FolderViaLink"));
        }
      },
      async downloadBootstrap() {
        try { await this._downloadBootstrap(); } catch (err) { ui.notifications.error(err.message); }
      },
      async copyHelperPath() {
        const text = "Data/modules/playlist-music-importer/helper";
        try {
          if (game.clipboard?.copyPlainText) await game.clipboard.copyPlainText(text);
          else await navigator.clipboard.writeText(text);
          ui.notifications.info(t("Helper.PathCopied"));
        } catch { ui.notifications.info(text); }
      },
      async helperSetup() {
        try { await this.helper.setup(); } catch (err) { ui.notifications.error(err.message); }
        return this._checkHelper(true);
      },
      analyzeUrl() { return this._analyze(); },
      selectAll(ev, el) {
        for (const e of this.miState.online.info?.entries ?? []) e.checked = el.dataset.value === "1";
        this.render();
      },
      importOnline() { return this._importOnline(); },
      removeEntry(ev, el) {
        const info = this.miState.online.info;
        if (this.busy || !info) return;
        info.entries.splice(Number(el.dataset.index), 1);
        this.render();
      },
      removeChecked() {
        const info = this.miState.online.info;
        if (this.busy || !info) return;
        info.entries = info.entries.filter(e => !e.checked);
        this.render();
      },
      clearOnline() {
        if (this.busy) return;
        Object.assign(this.miState.online, { url: "", info: null, name: "" });
        this.tasks = [];
        this.render();
      },
      clearTasks() { if (!this.busy) { this.tasks = []; this._refreshTasks(); } }
    }
  };

  constructor(options = {}) {
    super(options);
    this.tab = "library";
    this.selectedId = null;
    this.busy = false;
    this.analyzing = false;
    this.tasks = [];
    this.helper = new HelperClient();
    this.helperStatus = null;
    this._previewSound = null;
    this._previewId = null;
    const vol = setting("defaultVolume");
    const dir = setting("uploadDir");
    this.miState = {
      filter: "",
      local: {
        files: [], grouping: "single", target: "new", name: "", dir,
        volume: vol, repeat: false, skipDup: true, serverRecursive: false, radio: false
      },
      online: {
        url: "", info: null, format: setting("defaultFormat"), quality: setting("defaultQuality"),
        target: "new", name: "", dir, volume: vol, repeat: false, radio: false
      }
    };
    this.scheduleRefresh = foundry.utils.debounce(() => {
      if (this.rendered && (this.tab === "library")) this.render();
    }, 150);
  }

  /* ------------------------------------------------------------------ */
  /*  Rendering                                                         */
  /* ------------------------------------------------------------------ */

  async _prepareContext() {
    return {};
  }

  async _renderHTML() {
    const tabs = [
      ["library", "fas fa-list", t("Tab.Library")],
      ["local", "fas fa-folder-open", t("Tab.Local")],
      ["online", "fas fa-cloud-arrow-down", t("Tab.Online")]
    ];
    const nav = tabs.map(([id, icon, label]) =>
      `<a class="mi-tab ${this.tab === id ? "active" : ""}" data-action="miTab" data-tab="${id}">
        <i class="${icon}"></i> ${label}</a>`).join("");
    let body;
    if (this.tab === "local") body = this._htmlLocal();
    else if (this.tab === "online") body = this._htmlOnline();
    else body = this._htmlLibrary();
    return `<nav class="mi-tabs">${nav}</nav><section class="mi-body mi-body-${this.tab}">${body}</section>`;
  }

  _replaceHTML(result, content) {
    const scroll = {};
    content.querySelectorAll("[data-keep-scroll]").forEach(el => { scroll[el.dataset.keepScroll] = el.scrollTop; });
    content.innerHTML = result;
    content.querySelectorAll("[data-keep-scroll]").forEach(el => {
      const v = scroll[el.dataset.keepScroll];
      if (v) el.scrollTop = v;
    });
  }

  async _onFirstRender(context, options) {
    await super._onFirstRender?.(context, options);
    const root = this.element;
    root.addEventListener("change", ev => this._onChange(ev));
    root.addEventListener("input", ev => this._onInput(ev));
    root.addEventListener("dragover", ev => {
      const zone = ev.target.closest?.(".mi-drop");
      if (!zone) return;
      ev.preventDefault();
      zone.classList.add("hover");
    });
    root.addEventListener("dragleave", ev => ev.target.closest?.(".mi-drop")?.classList.remove("hover"));
    root.addEventListener("drop", ev => this._onDrop(ev));
  }

  async _onRender(context, options) {
    await super._onRender?.(context, options);
    if ((this.tab === "online") && (this.helperStatus === null)) this._checkHelper(false);
  }

  _onClose(options) {
    super._onClose?.(options);
    this._stopPreview();
  }

  _playlist() {
    return this.selectedId ? game.playlists.get(this.selectedId) : null;
  }

  _sortedPlaylists() {
    return game.playlists.contents.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  _playlistOptions(selected) {
    const exists = selected !== "new" && game.playlists.get(selected);
    const opts = [`<option value="new" ${!exists ? "selected" : ""}>${t("NewPlaylistOption")}</option>`];
    for (const p of this._sortedPlaylists()) {
      opts.push(`<option value="${p.id}" ${exists && p.id === selected ? "selected" : ""}>${esc(p.name)}</option>`);
    }
    return opts.join("");
  }

  _volumeField(bind, value) {
    return `<div class="form-group">
      <label>${t("Field.Volume")}</label>
      <div class="form-fields">
        <input type="range" min="0" max="1" step="0.05" value="${value}" data-bind="${bind}" data-type="number">
        <span class="mi-out">${Math.round(value * 100)}%</span>
      </div></div>`;
  }

  /** "Create a radio station" checkbox (only when the Radio Stations module is available). */
  _radioField(target, value) {
    if (!radioApi()) return "";
    return `<div class="form-group mi-radio-field">
      <label><i class="fas fa-tower-broadcast"></i> ${t("Radio.Create")}</label>
      <div class="form-fields"><input type="checkbox" data-bind="${target}.radio" data-rerender ${value ? "checked" : ""}></div>
      <p class="hint">${t("Radio.Hint")}</p></div>`;
  }

  /** Whether this import should end with a radio station (forces a new playlist). */
  _wantsRadio(st) {
    return !!(st.radio && radioApi());
  }

  /** Ask for the station settings before importing. Resolves to the settings, or null when cancelled. */
  async _promptRadio(name, playlistNames) {
    try {
      return await radioApi().promptStation({ name, playlistNames });
    } catch (err) {
      console.error(`${MODULE_ID} | radio prompt`, err);
      ui.notifications.error(err.message);
      return null;
    }
  }

  /** Create the radio station from the playlists the import produced (only those that got sounds). */
  async _createRadio(station, playlists) {
    const ids = [...new Set(playlists.filter(p => p && game.playlists.has(p.id) && p.sounds.size).map(p => p.id))];
    if (!ids.length) return ui.notifications.warn(t("Radio.NoTracks"));
    try {
      const created = await radioApi()?.createStation(station, ids);
      if (created) ui.notifications.info(t("Radio.Created", { name: created.name, freq: Number(created.frequency).toFixed(1) }));
    } catch (err) {
      console.error(`${MODULE_ID} | radio create`, err);
      ui.notifications.error(err.message);
    }
  }

  _dirField(target, value) {
    return `<div class="form-group">
      <label>${t("Field.UploadDir")}</label>
      <div class="form-fields">
        <input type="text" value="${esc(value)}" data-bind="${target}.dir">
        <button type="button" class="mi-icon" data-action="browseDir" data-target="${target}" data-tooltip="${t("Browse")}">
          <i class="fas fa-folder-tree"></i></button>
      </div>
      <p class="hint">${t("Field.UploadDirHint")}</p></div>`;
  }

  /* ---------------- Library / editor ---------------- */

  _htmlLibrary() {
    const playlists = this._sortedPlaylists();
    if (!this._playlist()) this.selectedId = playlists[0]?.id ?? null;
    const filter = this.miState.filter.trim().toLowerCase();
    const list = playlists.map(p => {
      const hidden = filter && !p.name.toLowerCase().includes(filter);
      return `<li class="mi-pl ${p.id === this.selectedId ? "active" : ""} ${p.playing ? "playing" : ""}"
        data-action="selectPlaylist" data-id="${p.id}" data-name="${esc(p.name.toLowerCase())}" ${hidden ? "hidden" : ""}>
        <i class="fas ${p.playing ? "fa-volume-high" : "fa-music"}"></i>
        <span class="mi-pl-name">${esc(p.name)}</span>
        <span class="mi-count">${p.sounds.size}</span></li>`;
    }).join("");

    return `<div class="mi-library">
      <aside class="mi-pl-list">
        <div class="mi-row">
          <input type="search" class="mi-filter" data-bind="filter" value="${esc(this.miState.filter)}" placeholder="${t("Search")}">
          <button type="button" class="mi-icon" data-action="createPlaylist" data-tooltip="${t("CreatePlaylist")}"><i class="fas fa-plus"></i></button>
        </div>
        <ol class="mi-scroll" data-keep-scroll="pl">${list || `<li class="mi-empty">${t("NoPlaylists")}</li>`}</ol>
      </aside>
      <section class="mi-pl-detail">${this._htmlPlaylistDetail()}</section>
    </div>`;
  }

  _htmlPlaylistDetail() {
    const p = this._playlist();
    if (!p) return `<div class="mi-placeholder"><i class="fas fa-music"></i><p>${t("NoPlaylistSelected")}</p></div>`;
    const M = CONST.PLAYLIST_MODES;
    const modes = [[M.DISABLED, "Disabled"], [M.SEQUENTIAL, "Sequential"], [M.SHUFFLE, "Shuffle"], [M.SIMULTANEOUS, "Simultaneous"]]
      .map(([v, k]) => `<option value="${v}" ${p.mode === v ? "selected" : ""}>${t(`Mode.${k}`)}</option>`).join("");
    const sorting = [[ALPHA(), "Alphabetical"], [MANUAL(), "Manual"]]
      .map(([v, k]) => `<option value="${v}" ${p.sorting === v ? "selected" : ""}>${t(`Sorting.${k}`)}</option>`).join("");
    const AH = getAH();
    const sounds = sortedSounds(p);
    const rows = sounds.map((s, i) => {
      const previewing = this._previewId === s.id;
      return `<li class="mi-sound ${s.playing ? "playing" : ""}" data-id="${s.id}">
        <input type="checkbox" class="mi-sel" data-id="${s.id}">
        <span class="mi-num">${i + 1}</span>
        <input type="text" class="mi-sname" value="${esc(s.name)}" data-snd-field="name" data-tooltip="${esc(s.path)}">
        <input type="range" min="0" max="1" step="0.01" value="${AH.volumeToInput(s.volume)}" data-snd-field="volume" data-type="volume" data-tooltip="${t("Field.Volume")}">
        <label class="mi-check" data-tooltip="${t("Field.Repeat")}"><input type="checkbox" data-snd-field="repeat" data-type="bool" ${s.repeat ? "checked" : ""}><i class="fas fa-repeat"></i></label>
        <input type="number" class="mi-fade" min="0" step="100" value="${s.fade ?? ""}" placeholder="${t("Field.FadeShort")}" data-snd-field="fade" data-type="fade" data-tooltip="${t("Field.FadeMs")}">
        <span class="mi-actions">
          <a data-action="soundPreview" data-tooltip="${t("PreviewLocal")}" class="${previewing ? "active" : ""}"><i class="fas ${previewing ? "fa-circle-stop" : "fa-headphones"}"></i></a>
          <a data-action="soundPlay" data-tooltip="${s.playing ? t("Stop") : t("PlayAll")}"><i class="fas ${s.playing ? "fa-stop" : "fa-play"}"></i></a>
          <a data-action="soundUp" data-tooltip="${t("MoveUp")}"><i class="fas fa-arrow-up"></i></a>
          <a data-action="soundDown" data-tooltip="${t("MoveDown")}"><i class="fas fa-arrow-down"></i></a>
          <a data-action="soundDelete" data-tooltip="${t("Delete")}"><i class="fas fa-trash"></i></a>
        </span></li>`;
    }).join("");

    return `<header class="mi-pl-header">
        <input type="text" class="mi-pl-title" value="${esc(p.name)}" data-pl-field="name">
        <div class="mi-buttons">
          <button type="button" data-action="togglePlaylist"><i class="fas ${p.playing ? "fa-stop" : "fa-play"}"></i> ${p.playing ? t("Stop") : t("PlayAll")}</button>
          <button type="button" class="mi-icon" data-action="openSheet" data-tooltip="${t("OpenSheet")}"><i class="fas fa-gear"></i></button>
          <button type="button" class="mi-icon mi-danger" data-action="deletePlaylist" data-tooltip="${t("DeletePlaylist")}"><i class="fas fa-trash"></i></button>
        </div>
      </header>
      <div class="mi-pl-props">
        <label>${t("Field.Mode")} <select data-pl-field="mode" data-type="int">${modes}</select></label>
        <label>${t("Field.Sorting")} <select data-pl-field="sorting">${sorting}</select></label>
        <label>${t("Field.FadeMs")} <input type="number" min="0" step="100" value="${p.fade ?? ""}" data-pl-field="fade" data-type="fade"></label>
      </div>
      <div class="mi-toolbar">
        <label class="mi-check"><input type="checkbox" class="mi-sel-all"> ${t("SelectAll")}</label>
        <button type="button" data-action="deleteSelected"><i class="fas fa-trash"></i> ${t("DeleteSelected")}</button>
        <span class="mi-spacer"></span>
        <button type="button" data-action="addServerFile"><i class="fas fa-file-audio"></i> ${t("AddServerFile")}</button>
        <button type="button" data-action="importToLocal"><i class="fas fa-folder-open"></i> ${t("AddLocal")}</button>
        <button type="button" data-action="importToOnline"><i class="fas fa-cloud-arrow-down"></i> ${t("AddOnline")}</button>
      </div>
      <ol class="mi-sounds mi-scroll" data-keep-scroll="sounds">
        ${rows || `<li class="mi-empty">${t("NoSounds")}</li>`}
      </ol>`;
  }

  /* ---------------- Local import ---------------- */

  _localGroups() {
    const map = new Map();
    for (const f of this.miState.local.files) {
      const parts = f.rel.split("/");
      parts.pop();
      const key = parts.join("/");
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(f);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, files]) => ({
        key,
        files: files.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true }))
      }));
  }

  _htmlLocal() {
    const L = this.miState.local;
    const accept = `${Object.keys(audioExtensions()).map(e => `.${e}`).join(",")},audio/*`;
    let summary = "";
    if (L.files.length) {
      const size = L.files.reduce((n, f) => n + f.file.size, 0);
      const groups = this._localGroups().map(g =>
        `<li><i class="fas fa-folder"></i> ${esc(g.key || t("Local.RootName"))} <span class="mi-count">${g.files.length}</span></li>`).join("");
      summary = `<div class="mi-local-summary">
        <div class="mi-row"><strong>${t("Local.Selected", { count: L.files.length, size: fmtBytes(size) })}</strong>
        <button type="button" class="mi-icon" data-action="clearLocal" data-tooltip="${t("Clear")}"><i class="fas fa-xmark"></i></button></div>
        <ul class="mi-scroll" data-keep-scroll="localgroups">${groups}</ul></div>`;
    }
    const single = L.grouping === "single";
    const radio = this._wantsRadio(L);
    const targetExisting = single && !radio && L.target !== "new" && game.playlists.get(L.target);

    return `<div class="mi-cols">
      <div class="mi-col">
        <h3><i class="fas fa-computer"></i> ${t("Local.Header")}</h3>
        <p class="hint">${t("Local.Hint")}</p>
        <div class="mi-drop">
          <i class="fas fa-file-audio fa-2x"></i>
          <p>${t("Local.Drop")}</p>
          <div class="mi-buttons">
            <button type="button" data-action="pickLocalFolder"><i class="fas fa-folder-open"></i> ${t("Local.PickFolder")}</button>
            <button type="button" data-action="pickLocalFiles"><i class="fas fa-file-audio"></i> ${t("Local.PickFiles")}</button>
          </div>
          <input type="file" class="mi-input-folder" webkitdirectory directory multiple hidden>
          <input type="file" class="mi-input-files" multiple accept="${accept}" hidden>
        </div>
        ${summary}
      </div>
      <div class="mi-col">
        <h3><i class="fas fa-sliders"></i> ${t("Options")}</h3>
        <div class="form-group">
          <label>${t("Local.Grouping")}</label>
          <div class="form-fields"><select data-bind="local.grouping" data-rerender>
            <option value="single" ${single ? "selected" : ""}>${t("Local.GroupSingle")}</option>
            <option value="perFolder" ${!single ? "selected" : ""}>${t("Local.GroupPerFolder")}</option>
          </select></div>
        </div>
        ${this._radioField("local", L.radio)}
        ${single && !radio ? `<div class="form-group">
          <label>${t("Field.Target")}</label>
          <div class="form-fields"><select data-bind="local.target" data-rerender>${this._playlistOptions(L.target)}</select></div>
        </div>` : ""}
        ${single && !targetExisting ? `<div class="form-group">
          <label>${t("Field.NewName")}</label>
          <div class="form-fields"><input type="text" value="${esc(L.name)}" data-bind="local.name" placeholder="${t("Local.DefaultName")}"></div>
        </div>` : ""}
        ${this._dirField("local", L.dir)}
        ${this._volumeField("local.volume", L.volume)}
        <div class="form-group"><label>${t("Field.Repeat")}</label>
          <div class="form-fields"><input type="checkbox" data-bind="local.repeat" ${L.repeat ? "checked" : ""}></div></div>
        <div class="form-group"><label>${t("Field.SkipDup")}</label>
          <div class="form-fields"><input type="checkbox" data-bind="local.skipDup" ${L.skipDup ? "checked" : ""}></div></div>
        <button type="button" class="mi-primary" data-action="importLocal" ${this.busy || !L.files.length ? "disabled" : ""}>
          <i class="fas ${radio ? "fa-tower-broadcast" : "fa-upload"}"></i> ${t(radio ? "Local.ImportRadio" : "Local.Import", { count: L.files.length })}</button>
        <hr>
        <h3><i class="fas fa-server"></i> ${t("Server.Header")}</h3>
        <p class="hint">${t("Server.Hint")}</p>
        <div class="form-group"><label>${t("Server.Recursive")}</label>
          <div class="form-fields"><input type="checkbox" data-bind="local.serverRecursive" ${L.serverRecursive ? "checked" : ""}></div></div>
        <button type="button" data-action="importServerFolder" ${this.busy ? "disabled" : ""}><i class="fas fa-folder-tree"></i> ${t("Server.Pick")}</button>
      </div>
    </div>
    <div class="mi-tasks mi-scroll" data-keep-scroll="tasks">${this._htmlTasks()}</div>`;
  }

  /* ---------------- Online import ---------------- */

  _htmlOnline() {
    const O = this.miState.online;
    const hs = this.helperStatus;
    let status;
    const setupState = hs?.setup?.state;
    if (hs === null || this._launching) {
      status = `<i class="fas fa-spinner fa-spin"></i> ${this._launching ? t("Helper.Launching") : t("Helper.Checking")}`;
    } else if (setupState === "running") {
      const pct = Math.round((hs.setup.progress ?? 0) * 100);
      status = `<i class="fas fa-spinner fa-spin"></i> ${t("Helper.SetupRunning", { tool: esc(hs.setup.step ?? ""), pct })}
        <div class="mi-bar"><span style="width:${pct}%"></span></div>`;
    } else if (hs.ok) {
      status = `<i class="fas fa-circle-check"></i> ${t("Helper.Ok", { version: esc(hs.ytdlp ?? "?") })}`;
      if (!hs.ffmpeg) status += ` <span class="mi-warn"><i class="fas fa-triangle-exclamation"></i> ${t("Helper.NoFfmpeg")}</span>`;
    } else {
      status = `<i class="fas fa-circle-xmark"></i> ${t("Helper.Bad")} <small>${esc(hs.setup?.error ?? hs.error ?? "")}</small>`;
    }
    const reachable = hs && (hs.setup !== undefined);
    const launchBtn = hs && !hs.ok && !reachable && !this._launching
      ? `<button type="button" class="mi-launch" data-action="helperLaunch"><i class="fas fa-power-off"></i> ${t("Helper.Launch")}</button>` : "";
    const setupBtn = reachable && !hs.ok && setupState !== "running"
      ? `<button type="button" class="mi-launch" data-action="helperSetup"><i class="fas fa-download"></i> ${t("Helper.RetrySetup")}</button>` : "";
    const howto = hs && !hs.ok && !reachable && !this._launching ? `<details class="mi-howto" open><summary>${t("Helper.HowTo")}</summary>
        <ol><li>${t("Helper.Step1")}</li><li>${t("Helper.Step2")}</li><li>${t("Helper.Step3", { url: esc(this.helper.base) })}</li></ol>
        <div class="mi-row">
          <button type="button" class="mi-primary-inline" data-action="downloadBootstrap"><i class="fas fa-file-arrow-down"></i> ${t("Helper.DownloadScript")}</button>
          <button type="button" data-action="helperOpenFolder"><i class="fas fa-folder-open"></i> ${t("Helper.OpenFolder")}</button>
          <button type="button" data-action="copyHelperPath"><i class="fas fa-copy"></i> ${t("Helper.CopyPath")}</button>
        </div>
        <p class="hint">${t("Helper.OpenFolderHint")}</p>
        <p class="hint">${t("Helper.Manual")}</p></details>` : "";

    let infoHtml = "";
    const info = O.info;
    if (info) {
      const checked = info.entries.filter(e => e.checked).length;
      const entries = info.entries.map((e, i) => `<li>
          <input type="checkbox" data-entry="${i}" ${e.checked ? "checked" : ""}>
          <input type="text" class="mi-entry-title ${e.renamed ? "renamed" : ""}" data-entry-title="${i}" value="${esc(e.title)}"
            ${this.busy ? "disabled" : ""} data-tooltip="${esc(e.renamed ? t("Online.Original", { title: e.originalTitle }) : t("Online.EditTitle"))}">
          <span class="mi-dur">${fmtDuration(e.duration)}</span>
          <a class="mi-entry-remove ${this.busy ? "disabled" : ""}" data-action="removeEntry" data-index="${i}" data-tooltip="${t("Online.RemoveEntry")}"><i class="fas fa-xmark"></i></a></li>`).join("")
        || `<li class="mi-empty">${t("Online.ListEmpty")}</li>`;
      const radio = this._wantsRadio(O);
      const targetExisting = !radio && O.target !== "new" && game.playlists.get(O.target);
      const fmtOpts = FORMATS.map(f => `<option value="${f}" ${O.format === f ? "selected" : ""}>${t(`Format.${f}`)}</option>`).join("");
      const qOpts = QUALITIES.map(q => `<option value="${q}" ${O.quality === q ? "selected" : ""}>${q === "0" ? t("Quality.best") : `${q.replace("K", "")} kbps`}</option>`).join("");
      infoHtml = `<div class="mi-cols">
        <div class="mi-col">
          <h3><i class="fas ${info.kind === "playlist" ? "fa-list" : "fa-music"}"></i> ${esc(info.title)}</h3>
          <p class="hint">${esc(info.extractor ?? "")}${info.uploader ? ` · ${esc(info.uploader)}` : ""} · ${t("Online.Count", { count: info.entries.length })}</p>
          <div class="mi-row">
            <button type="button" data-action="selectAll" data-value="1">${t("SelectAll")}</button>
            <button type="button" data-action="selectAll" data-value="0">${t("SelectNone")}</button>
          </div>
          <div class="mi-row">
            <button type="button" data-action="removeChecked" ${this.busy || !checked ? "disabled" : ""}><i class="fas fa-trash"></i> ${t("Online.RemoveChecked")}</button>
            <button type="button" data-action="clearOnline" ${this.busy ? "disabled" : ""}><i class="fas fa-broom"></i> ${t("Online.ClearAll")}</button>
          </div>
          <ol class="mi-entries mi-scroll" data-keep-scroll="entries">${entries}</ol>
        </div>
        <div class="mi-col">
          <h3><i class="fas fa-sliders"></i> ${t("Options")}</h3>
          <div class="form-group"><label>${t("Field.Format")}</label>
            <div class="form-fields"><select data-bind="online.format" data-rerender>${fmtOpts}</select></div></div>
          <div class="form-group"><label>${t("Field.Quality")}</label>
            <div class="form-fields"><select data-bind="online.quality" ${LOSSLESS.has(O.format) ? "disabled" : ""}>${qOpts}</select></div>
            <p class="hint">${t(`FormatHint.${O.format}`)}</p></div>
          ${this._radioField("online", O.radio)}
          ${!radio ? `<div class="form-group"><label>${t("Field.Target")}</label>
            <div class="form-fields"><select data-bind="online.target" data-rerender>${this._playlistOptions(O.target)}</select></div></div>` : ""}
          ${!targetExisting ? `<div class="form-group"><label>${t("Field.NewName")}</label>
            <div class="form-fields"><input type="text" value="${esc(O.name)}" data-bind="online.name"></div></div>` : ""}
          ${this._dirField("online", O.dir)}
          ${this._volumeField("online.volume", O.volume)}
          <div class="form-group"><label>${t("Field.Repeat")}</label>
            <div class="form-fields"><input type="checkbox" data-bind="online.repeat" ${O.repeat ? "checked" : ""}></div></div>
          <button type="button" class="mi-primary" data-action="importOnline" ${this.busy || !hs?.ok ? "disabled" : ""}>
            <i class="fas ${radio ? "fa-tower-broadcast" : "fa-download"}"></i> <span class="mi-online-count">${t(radio ? "Online.ImportRadio" : "Online.Import", { count: checked })}</span></button>
        </div>
      </div>`;
    }

    return `<div class="mi-helper ${hs?.ok ? "ok" : (hs ? "bad" : "")}">
        <span>${status}</span>
        ${launchBtn}${setupBtn}
        <button type="button" class="mi-icon" data-action="helperOpenFolder" data-tooltip="${t("Helper.OpenFolder")}"><i class="fas fa-folder-open"></i></button>
        <button type="button" class="mi-icon" data-action="helperCheck" data-tooltip="${t("Helper.Recheck")}"><i class="fas fa-rotate"></i></button>
      </div>
      ${howto}
      <div class="mi-url-row">
        <i class="fab fa-youtube"></i><i class="fab fa-soundcloud"></i>
        <input type="text" value="${esc(O.url)}" data-bind="online.url" placeholder="https://www.youtube.com/watch?v=…  /  https://soundcloud.com/…">
        <button type="button" class="mi-primary" data-action="analyzeUrl" ${this.analyzing || !hs?.ok ? "disabled" : ""}>
          <i class="fas ${this.analyzing ? "fa-spinner fa-spin" : "fa-magnifying-glass"}"></i> ${t("Online.Analyze")}</button>
      </div>
      <p class="hint">${t("Online.Notice")}</p>
      ${infoHtml}
      <div class="mi-tasks mi-scroll" data-keep-scroll="tasks">${this._htmlTasks()}</div>`;
  }

  /* ---------------- Tasks (progress) ---------------- */

  _htmlTasks() {
    if (!this.tasks.length) return "";
    const icons = { pending: "fa-clock", running: "fa-spinner fa-spin", done: "fa-check", error: "fa-xmark" };
    const items = this.tasks.map(task => `<li class="mi-task ${task.status}">
        <div class="mi-task-top"><i class="fas ${icons[task.status]}"></i>
          <span class="mi-task-label">${esc(task.label)}</span>
          <span class="mi-task-stage">${esc(task.stage ?? "")}</span></div>
        <div class="mi-bar"><span style="width:${Math.round((task.progress ?? 0) * 100)}%"></span></div>
        ${task.errors.map(e => `<div class="mi-task-error">${esc(e)}</div>`).join("")}
      </li>`).join("");
    return `<div class="mi-row mi-tasks-head"><strong>${t("Tasks")}</strong>
      <button type="button" class="mi-icon" data-action="clearTasks" ${this.busy ? "disabled" : ""} data-tooltip="${t("Clear")}"><i class="fas fa-broom"></i></button></div>
      <ol>${items}</ol>`;
  }

  _addTask(label) {
    const task = { label, status: "pending", stage: t("Stage.queued"), progress: 0, errors: [] };
    this.tasks.push(task);
    this._refreshTasks();
    return task;
  }

  _updateTask(task, patch) {
    if (patch.error) {
      task.errors.push(patch.error);
      delete patch.error;
    }
    Object.assign(task, patch);
    this._refreshTasks();
  }

  _refreshTasks() {
    if (this._tasksFrame) return;
    this._tasksFrame = requestAnimationFrame(() => {
      this._tasksFrame = null;
      const el = this.element?.querySelector(".mi-tasks");
      if (el) el.innerHTML = this._htmlTasks();
    });
  }

  /* ------------------------------------------------------------------ */
  /*  Events                                                            */
  /* ------------------------------------------------------------------ */

  _setBound(el) {
    let v;
    if (el.type === "checkbox") v = el.checked;
    else if ((el.dataset.type === "number") || (el.type === "range")) v = Number(el.value);
    else v = el.value;
    foundry.utils.setProperty(this.miState, el.dataset.bind, v);
    const out = el.parentElement?.querySelector(".mi-out");
    if (out && (el.type === "range")) out.textContent = `${Math.round(v * 100)}%`;
  }

  _onInput(ev) {
    const el = ev.target;
    if (el.dataset.entryTitle !== undefined) {
      // Editable track name in the YouTube/SoundCloud list - used as the sound and file name.
      const entry = this.miState.online.info?.entries[Number(el.dataset.entryTitle)];
      if (entry) {
        entry.originalTitle ??= entry.title;
        entry.title = el.value;
        entry.renamed = el.value.trim() !== entry.originalTitle;
        el.classList.toggle("renamed", entry.renamed);
      }
      return;
    }
    if (el.dataset.bind && (el.type !== "checkbox") && (el.tagName !== "SELECT")) this._setBound(el);
    if (el.classList.contains("mi-filter")) {
      const f = el.value.trim().toLowerCase();
      this.element.querySelectorAll(".mi-pl").forEach(li => { li.hidden = !!f && !li.dataset.name.includes(f); });
    }
  }

  _onChange(ev) {
    const el = ev.target;
    if (el.matches(".mi-input-folder, .mi-input-files")) {
      this._addLocalFiles([...el.files].map(file => ({ file, rel: file.webkitRelativePath || file.name })));
      el.value = "";
      return;
    }
    if (el.classList.contains("mi-sel-all")) {
      this.element.querySelectorAll(".mi-sel").forEach(c => { c.checked = el.checked; });
      return;
    }
    if (el.dataset.entry !== undefined) {
      const entry = this.miState.online.info?.entries[Number(el.dataset.entry)];
      if (entry) entry.checked = el.checked;
      const count = this.miState.online.info?.entries.filter(e => e.checked).length ?? 0;
      const label = this.element.querySelector(".mi-online-count");
      if (label) label.textContent = t(this._wantsRadio(this.miState.online) ? "Online.ImportRadio" : "Online.Import", { count });
      const removeBtn = this.element.querySelector('[data-action="removeChecked"]');
      if (removeBtn) removeBtn.disabled = this.busy || !count;
      return;
    }
    if (el.dataset.bind) {
      this._setBound(el);
      if (el.dataset.rerender !== undefined) this.render();
      return;
    }
    if (el.dataset.plField || el.dataset.sndField) this._onFieldChange(el);
  }

  async _onFieldChange(el) {
    const p = this._playlist();
    if (!p) return;
    let v;
    switch (el.dataset.type) {
      case "bool": v = el.checked; break;
      case "int": v = parseInt(el.value, 10); break;
      case "fade": { const n = parseInt(el.value, 10); v = n > 0 ? n : null; break; }
      case "volume": v = getAH().inputToVolume(Number(el.value)); break;
      default: v = el.value.trim();
    }
    if ((el.dataset.plField === "name" || el.dataset.sndField === "name") && !v) return this.render();
    try {
      if (el.dataset.plField) await p.update({ [el.dataset.plField]: v });
      else {
        const sound = p.sounds.get(el.closest("[data-id]").dataset.id);
        await sound?.update({ [el.dataset.sndField]: v });
      }
    } catch (err) {
      ui.notifications.error(err.message);
    }
  }

  async _onDrop(ev) {
    const zone = ev.target.closest?.(".mi-drop");
    if (!zone) return;
    ev.preventDefault();
    ev.stopPropagation();
    zone.classList.remove("hover");
    const entries = [...(ev.dataTransfer?.items ?? [])]
      .filter(i => i.kind === "file")
      .map(i => i.webkitGetAsEntry?.())
      .filter(Boolean);
    const out = [];
    const walk = async (entry, prefix) => {
      if (entry.isFile) {
        const file = await new Promise((res, rej) => entry.file(res, rej));
        out.push({ file, rel: prefix + file.name });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
        } while (batch.length);
      }
    };
    try {
      for (const e of entries) await walk(e, "");
    } catch (err) {
      console.error(`${MODULE_ID} | drop`, err);
    }
    if (!entries.length) {
      for (const file of ev.dataTransfer?.files ?? []) out.push({ file, rel: file.name });
    }
    this._addLocalFiles(out);
  }

  _addLocalFiles(list) {
    const L = this.miState.local;
    const known = new Set(L.files.map(f => `${f.rel}|${f.file.size}`));
    let skipped = 0;
    for (const f of list) {
      if (!isAudio(f.file.name)) { skipped++; continue; }
      const key = `${f.rel}|${f.file.size}`;
      if (known.has(key)) continue;
      known.add(key);
      L.files.push(f);
    }
    if (skipped) ui.notifications.info(t("Local.SkippedNonAudio", { count: skipped }));
    if (!L.name && L.files.length) {
      const first = L.files[0].rel;
      L.name = first.includes("/") ? first.split("/")[0] : "";
    }
    this.render();
  }

  /* ------------------------------------------------------------------ */
  /*  Library actions                                                   */
  /* ------------------------------------------------------------------ */

  async _confirm(title, content) {
    return foundry.applications.api.DialogV2.confirm({
      window: { title },
      content: `<p>${content}</p>`,
      rejectClose: false,
      modal: true
    });
  }

  async _createPlaylist() {
    const p = await createPlaylist(t("NewPlaylistName"));
    if (p) {
      this.selectedId = p.id;
      this.tab = "library";
      this.render();
    }
  }

  async _deletePlaylist() {
    const p = this._playlist();
    if (!p) return;
    const ok = await this._confirm(t("DeletePlaylist"), t("ConfirmDeletePlaylist", { name: esc(p.name) }));
    if (ok) {
      await p.delete();
      this.selectedId = null;
      this.render();
    }
  }

  async _deleteSounds(ids) {
    const p = this._playlist();
    if (!p) return;
    const ok = await this._confirm(t("Delete"), t("ConfirmDeleteSounds", { count: ids.length }));
    if (ok) await p.deleteEmbeddedDocuments("PlaylistSound", ids);
  }

  async _moveSound(id, dir) {
    const p = this._playlist();
    if (!p) return;
    const list = sortedSounds(p);
    const i = list.findIndex(s => s.id === id);
    const j = i + dir;
    if ((i < 0) || (j < 0) || (j >= list.length)) return;
    [list[i], list[j]] = [list[j], list[i]];
    const updates = list.map((s, k) => ({ _id: s.id, sort: (k + 1) * DENSITY() }));
    await p.updateEmbeddedDocuments("PlaylistSound", updates);
    if (p.sorting !== MANUAL()) await p.update({ sorting: MANUAL() });
  }

  async _preview(id) {
    const p = this._playlist();
    const sound = p?.sounds.get(id);
    const same = this._previewId === id;
    this._stopPreview();
    if (!sound || same) return this.render();
    try {
      this._previewId = id;
      this._previewSound = await getAH().play({ src: sound.path, volume: sound.volume, loop: false }, false);
      this._previewSound?.addEventListener?.("end", () => {
        if (this._previewId === id) { this._previewId = null; this._previewSound = null; if (this.rendered) this.render(); }
      }, { once: true });
    } catch (err) {
      this._previewId = null;
      ui.notifications.error(err.message);
    }
    this.render();
  }

  _stopPreview() {
    try { this._previewSound?.stop?.(); } catch { /* ignore */ }
    this._previewSound = null;
    this._previewId = null;
  }

  _addServerFile() {
    const p = this._playlist();
    if (!p) return;
    const FP = getFP();
    new FP({
      type: "audio",
      current: setting("uploadDir"),
      callback: async path => {
        await p.createEmbeddedDocuments("PlaylistSound", [{
          name: soundNameFromPath(path), path, volume: setting("defaultVolume"), sort: nextSort(p)
        }]);
      }
    }).render(true);
  }

  _browseDir(target) {
    const st = this.miState[target];
    const FP = getFP();
    new FP({
      type: "folder",
      current: st.dir,
      callback: path => {
        st.dir = path;
        this.render();
      }
    }).render(true);
  }

  /* ------------------------------------------------------------------ */
  /*  Import: local files                                               */
  /* ------------------------------------------------------------------ */

  async _importLocal() {
    const L = this.miState.local;
    if (this.busy) return;
    if (!L.files.length) return ui.notifications.warn(t("Local.NoFiles"));
    const source = setting("uploadSource");
    const baseDir = joinPath(L.dir || setting("uploadDir"));
    const groups = this._localGroups();

    let plan;
    if (L.grouping === "perFolder") {
      const last = groups.map(g => g.key.split("/").pop() || t("Local.RootName"));
      plan = groups.map((g, i) => {
        const dupe = last.filter(n => n === last[i]).length > 1;
        return { name: dupe && g.key ? g.key.replaceAll("/", " - ") : last[i], playlist: null, files: g.files };
      });
    } else {
      const existing = (!this._wantsRadio(L) && L.target !== "new") ? game.playlists.get(L.target) : null;
      plan = [{
        name: existing?.name ?? (L.name.trim() || t("Local.DefaultName")),
        playlist: existing,
        files: groups.flatMap(g => g.files)
      }];
    }

    let station = null;
    if (this._wantsRadio(L)) {
      station = await this._promptRadio(plan[0].name, plan.map(g => g.name));
      if (!station) return;
    }

    this.busy = true;
    this.render();
    let added = 0;
    let failed = 0;
    let lastPlaylist = null;
    const playlists = [];
    try {
      const tasks = plan.map(g => this._addTask(g.name));
      for (const [gi, g] of plan.entries()) {
        const task = tasks[gi];
        this._updateTask(task, { status: "running", stage: `0/${g.files.length}` });
        try {
          const playlist = g.playlist ?? await createPlaylist(g.name);
          lastPlaylist = playlist;
          playlists.push(playlist);
          const dir = joinPath(baseDir, safeFileName(playlist.name, 60));
          await ensureDirectory(source, dir);
          const existingPaths = new Set(playlist.sounds.map(s => s.path));
          const used = new Set();
          const sortBase = nextSort(playlist);
          const created = [];
          let done = 0;
          let groupFailed = 0;
          const prepared = g.files.map(f => {
            const ext = extOf(f.file.name);
            return { f, ext, fname: uniqueName(safeFileName(stripExt(f.file.name)), ext, used) };
          });
          await runPool(prepared, 3, async ({ f, ext, fname }, i) => {
            try {
              if (!(L.skipDup && existingPaths.has(`${dir}/${fname}`))) {
                const file = new File([f.file], fname, { type: mimeFor(ext) });
                const path = await uploadFile(source, dir, file);
                if (!(L.skipDup && existingPaths.has(path))) {
                  created.push({
                    name: soundNameFromPath(f.file.name), path, volume: L.volume, repeat: L.repeat,
                    sort: sortBase + (i * DENSITY())
                  });
                }
              }
            } catch (err) {
              groupFailed++;
              this._updateTask(task, { error: `${f.rel}: ${err.message}` });
            }
            done++;
            this._updateTask(task, { stage: `${done}/${g.files.length}`, progress: done / g.files.length });
          });
          if (created.length) await playlist.createEmbeddedDocuments("PlaylistSound", created);
          added += created.length;
          failed += groupFailed;
          this._updateTask(task, {
            status: groupFailed ? "error" : "done",
            stage: t("Local.GroupDone", { added: created.length, total: g.files.length })
          });
        } catch (err) {
          failed += g.files.length;
          this._updateTask(task, { status: "error", error: err.message });
        }
      }
      L.files = [];
      L.name = "";
      if (lastPlaylist) this.selectedId = lastPlaylist.id;
      const msg = t("ImportSummary", { added, failed });
      if (failed) ui.notifications.warn(msg);
      else ui.notifications.info(msg);
      if (station) await this._createRadio(station, playlists);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  _pickServerFolder() {
    const FP = getFP();
    const fp = new FP({
      type: "folder",
      current: setting("uploadDir"),
      callback: path => this._importServerPath(path, fp.activeSource || setting("uploadSource"))
    });
    fp.render(true);
  }

  async _importServerPath(dir, source) {
    if (this.busy) return;
    const FP = getFP();
    const L = this.miState.local;
    const extensions = Object.keys(audioExtensions()).map(e => `.${e}`);
    const collect = async d => {
      const res = await FP.browse(source, d, { extensions });
      let files = (res.files ?? []).filter(isAudio);
      if (L.serverRecursive) for (const sub of res.dirs ?? []) files = files.concat(await collect(sub));
      return files;
    };
    const folderName = soundNameFromPath(`${dir.replace(/\/+$/, "")}.x`) || t("Local.DefaultName");
    const radio = this._wantsRadio(L);
    let station = null;
    if (radio) {
      station = await this._promptRadio(folderName, [folderName]);
      if (!station) return;
    }
    this.busy = true;
    this.render();
    const task = this._addTask(folderName);
    try {
      this._updateTask(task, { status: "running", stage: t("Stage.scanning") });
      const files = (await collect(dir)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      if (!files.length) throw new Error(t("Server.Empty"));
      const existing = (!radio && L.grouping === "single" && L.target !== "new") ? game.playlists.get(L.target) : null;
      const playlist = existing ?? await createPlaylist(folderName);
      const have = new Set(playlist.sounds.map(s => s.path));
      const sortBase = nextSort(playlist);
      const data = files.filter(f => !have.has(f)).map((path, i) => ({
        name: soundNameFromPath(path), path, volume: L.volume, repeat: L.repeat, sort: sortBase + (i * DENSITY())
      }));
      if (data.length) await playlist.createEmbeddedDocuments("PlaylistSound", data);
      this.selectedId = playlist.id;
      this._updateTask(task, { status: "done", progress: 1, stage: t("Local.GroupDone", { added: data.length, total: files.length }) });
      ui.notifications.info(t("ImportSummary", { added: data.length, failed: 0 }));
      if (station) await this._createRadio(station, [playlist]);
    } catch (err) {
      this._updateTask(task, { status: "error", error: err.message });
      ui.notifications.error(err.message);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Import: YouTube / SoundCloud                                      */
  /* ------------------------------------------------------------------ */

  async _checkHelper(rerender) {
    if (this._checking) return;
    this._checking = true;
    if (rerender) { this.helperStatus = null; this.render(); }
    try {
      const data = await this.helper.health();
      const running = data?.setup?.state === "running";
      this.helperStatus = { ...data, ok: !!data?.ok, error: (data?.ok || running) ? null : t("Err.NoYtdlp") };
    } catch (err) {
      this.helperStatus = { ok: false, error: err.message };
    } finally {
      this._checking = false;
    }
    const hs = this.helperStatus;
    // Helper is downloading its tools: keep polling to show progress.
    if (hs.setup?.state === "running") {
      clearTimeout(this._pollTimer);
      this._pollTimer = setTimeout(() => { if (this.rendered && this.tab === "online") this._checkHelper(false); }, 1500);
    }
    if (this.rendered) this.render();
    // Not reachable at all: offer / perform the automatic start (once per session).
    if (!hs.ok && !hs.setup && !this._autoLaunchTried && setting("helperAutoLaunch")) {
      this._autoLaunchTried = true;
      this._launchHelper(false);
    }
  }

  /**
   * Download "MusicImporter-helper.cmd": a script that finds this module's helper folder on the
   * computer (or downloads it from this Foundry server / GitHub), opens it in Explorer and offers
   * to run the installer. Works even when nothing has been installed yet.
   */
  async _downloadBootstrap() {
    const res = await fetch(routePath(`modules/${MODULE_ID}/helper/bootstrap.cmd`), { cache: "no-store" });
    if (!res.ok) throw new Error(`bootstrap.cmd: HTTP ${res.status}`);
    const origin = new URL(routePath(""), window.location.href).href.replace(/\/+$/, "");
    const text = (await res.text()).replace("__FOUNDRY_URL__", origin).replace(/\r?\n/g, "\r\n");
    const url = URL.createObjectURL(new Blob([text], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "MusicImporter-helper.cmd";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    ui.notifications.info(t("Helper.ScriptDownloaded"), { permanent: true });
  }

  /** Open the launch page, which hands "foundry-music-helper://<action>" to Windows. */
  _openLaunchPage(action) {
    const url = new URL(routePath(`modules/${MODULE_ID}/launch.html`), window.location.href);
    url.searchParams.set("action", action);
    window.open(url.href, "_blank");
  }

  /**
   * Start the helper outside Foundry through the "foundry-music-helper:" link registered by the
   * one-time installer. Always asks the user first (until they agree once).
   */
  async _launchHelper(explicit) {
    if (this._launching) return;
    if (!setting("helperConsent")) {
      const ok = await foundry.applications.api.DialogV2.confirm({
        window: { title: t("Helper.ConsentTitle"), icon: "fas fa-triangle-exclamation" },
        content: t("Helper.ConsentBody", { url: esc(this.helper.base) }),
        yes: { label: t("Helper.ConsentYes"), icon: "fas fa-power-off" },
        no: { label: t("Cancel") },
        rejectClose: false,
        modal: true
      });
      if (!ok) return;
      await game.settings.set(MODULE_ID, "helperConsent", true);
    } else if (!explicit) {
      ui.notifications.info(t("Helper.AutoLaunching"));
    }
    this._openLaunchPage("start");
    this._launching = true;
    this._launchFailed = false;
    this.render();
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 1500));
      try {
        await this.helper.health();
        break;
      } catch { /* not yet */ }
    }
    this._launching = false;
    await this._checkHelper(false);
    if (!this.helperStatus?.setup) {
      this._launchFailed = true;
      ui.notifications.warn(t("Helper.LaunchFailed"));
      this.render();
    }
  }

  async _analyze() {
    const O = this.miState.online;
    const url = O.url.trim();
    if (!/^https?:\/\//i.test(url)) return ui.notifications.warn(t("Online.BadUrl"));
    this.analyzing = true;
    this.render();
    try {
      const info = await this.helper.info(url);
      for (const e of info.entries) {
        e.checked = true;
        e.originalTitle = e.title;
      }
      O.info = info;
      O.name = info.title ?? "";
      if (!info.entries.length) ui.notifications.warn(t("Online.NoEntries"));
    } catch (err) {
      ui.notifications.error(err.message);
    } finally {
      this.analyzing = false;
      this.render();
    }
  }

  async _importOnline() {
    const O = this.miState.online;
    if (this.busy) return;
    const entries = O.info?.entries.filter(e => e.checked) ?? [];
    if (!entries.length) return ui.notifications.warn(t("Online.NothingSelected"));
    const source = setting("uploadSource");
    const radio = this._wantsRadio(O);
    const newName = O.name.trim() || O.info.title || "Music";
    let station = null;
    if (radio) {
      station = await this._promptRadio(newName, [newName]);
      if (!station) return;
    }
    this.busy = true;
    this.render();
    let ok = 0;
    let failed = 0;
    try {
      const existing = (!radio && O.target !== "new") ? game.playlists.get(O.target) : null;
      const playlist = existing ?? await createPlaylist(newName);
      const dir = joinPath(O.dir || setting("uploadDir"), safeFileName(playlist.name, 60));
      await ensureDirectory(source, dir);
      const used = new Set();
      const sortBase = nextSort(playlist);
      // The (possibly edited) name shown in the list becomes the sound and file name.
      const nameOf = e => (e.title ?? "").trim() || e.originalTitle || "Track";
      const tasks = entries.map(e => this._addTask(nameOf(e)));
      const format = O.format;
      const quality = LOSSLESS.has(format) ? null : O.quality;

      await runPool(entries, setting("concurrency"), async (entry, i) => {
        const task = tasks[i];
        let jobId;
        try {
          this._updateTask(task, { status: "running" });
          jobId = await this.helper.download(entry.url, format, quality);
          const job = await this.helper.waitJob(jobId, j => this._updateTask(task, {
            stage: t(`Stage.${j.stage}`) + (j.stage === "downloading" && j.progress ? ` ${Math.round(j.progress)}%` : ""),
            progress: ((j.progress ?? 0) / 100) * 0.85
          }));
          this._updateTask(task, { stage: t("Stage.uploading"), progress: 0.9 });
          const { blob, ext: headerExt } = await this.helper.file(jobId);
          const ext = (headerExt || job.ext || "").toLowerCase();
          if (!(ext in audioExtensions())) throw new Error(t("Err.BadExt", { ext }));
          const title = nameOf(entry) || job.title;
          const fname = uniqueName(safeFileName(title), ext, used);
          const path = await uploadFile(source, dir, new File([blob], fname, { type: mimeFor(ext) }));
          await playlist.createEmbeddedDocuments("PlaylistSound", [{
            name: title, path, volume: O.volume, repeat: O.repeat, sort: sortBase + (i * DENSITY())
          }]);
          ok++;
          this._updateTask(task, { status: "done", stage: t("Stage.done"), progress: 1 });
        } catch (err) {
          failed++;
          this._updateTask(task, { status: "error", stage: t("Stage.error"), error: err.message });
        } finally {
          if (jobId) this.helper.remove(jobId);
        }
      });
      this.selectedId = playlist.id;
      const msg = t("ImportSummary", { added: ok, failed });
      if (failed) ui.notifications.warn(msg);
      else ui.notifications.info(msg);
      if (station) await this._createRadio(station, [playlist]);
    } catch (err) {
      ui.notifications.error(err.message);
    } finally {
      this.busy = false;
      this.render();
    }
  }
}
