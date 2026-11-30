import { MODULE_ID, t } from "./util.js";
import { MusicManager } from "./manager.js";

Hooks.once("init", () => {
  const reg = (key, data) => game.settings.register(MODULE_ID, key, {
    name: `MUSICIMP.Settings.${key}.Name`,
    hint: `MUSICIMP.Settings.${key}.Hint`,
    config: true,
    ...data
  });

  reg("uploadSource", {
    scope: "world", type: String, default: "data",
    choices: {
      data: "MUSICIMP.Settings.uploadSource.Data",
      forgevtt: "MUSICIMP.Settings.uploadSource.Forge"
    }
  });
  reg("uploadDir", { scope: "world", type: String, default: "music" });
  reg("helperUrl", { scope: "client", type: String, default: "http://127.0.0.1:47800" });
  reg("helperToken", { scope: "client", type: String, default: "" });
  reg("helperAutoLaunch", { scope: "client", type: Boolean, default: true });
  game.settings.register(MODULE_ID, "helperConsent", { scope: "client", config: false, type: Boolean, default: false });
  reg("defaultFormat", {
    scope: "client", type: String, default: "mp3",
    choices: {
      best: "MUSICIMP.Format.best", mp3: "MUSICIMP.Format.mp3", ogg: "MUSICIMP.Format.ogg",
      opus: "MUSICIMP.Format.opus", m4a: "MUSICIMP.Format.m4a", flac: "MUSICIMP.Format.flac",
      wav: "MUSICIMP.Format.wav"
    }
  });
  reg("defaultQuality", {
    scope: "client", type: String, default: "192K",
    choices: {
      "0": "MUSICIMP.Quality.best", "320K": "320 kbps", "256K": "256 kbps", "192K": "192 kbps",
      "160K": "160 kbps", "128K": "128 kbps", "96K": "96 kbps", "64K": "64 kbps"
    }
  });
  reg("defaultVolume", {
    scope: "client", type: Number, default: 0.5,
    range: { min: 0, max: 1, step: 0.05 }
  });
  reg("concurrency", {
    scope: "client", type: Number, default: 2,
    range: { min: 1, max: 4, step: 1 }
  });

  game.keybindings.register(MODULE_ID, "open", {
    name: "MUSICIMP.Keybinding",
    editable: [],
    restricted: true,
    onDown: () => { MusicManager.open(); return true; }
  });
});

Hooks.once("ready", () => {
  const mod = game.modules.get(MODULE_ID);
  if (mod) mod.api = { open: tab => MusicManager.open(tab), MusicManager };
});

// Button in the Playlists sidebar tab (v12: jQuery, v13: HTMLElement).
Hooks.on("renderPlaylistDirectory", (app, html) => {
  if (!game.user.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || root.querySelector(".mi-open-row")) return;
  const actions = root.querySelector(".directory-header .header-actions") ?? root.querySelector(".header-actions");
  const row = document.createElement("div");
  row.className = "header-actions action-buttons flexrow mi-open-row";
  row.innerHTML = `<button type="button" class="mi-open-btn"><i class="fas fa-music"></i> <span>${t("OpenButton")}</span></button>`;
  row.querySelector("button").addEventListener("click", ev => {
    ev.preventDefault();
    ev.stopPropagation();
    MusicManager.open();
  });
  if (actions) actions.after(row);
  else (root.querySelector(".directory-header") ?? root).prepend(row);
});

// Keep the manager in sync with playlist changes.
for (const hook of ["createPlaylist", "updatePlaylist", "deletePlaylist",
  "createPlaylistSound", "updatePlaylistSound", "deletePlaylistSound"]) {
  Hooks.on(hook, () => MusicManager.instance?.scheduleRefresh());
}
