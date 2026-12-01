export const MODULE_ID = "playlist-music-importer";

/** Localize a key from the MUSICIMP namespace. */
export function t(key, data) {
  const k = `MUSICIMP.${key}`;
  return data ? game.i18n.format(k, data) : game.i18n.localize(k);
}

export const setting = key => game.settings.get(MODULE_ID, key);

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[c]);
}

/** FilePicker class: v13 namespaced implementation, v12 global. */
// Note: in v12 FilePicker / AudioHelper are top-level `class` declarations of Foundry's classic
// scripts. Those are global bindings, but NOT properties of globalThis, so they must be read by
// their bare name (guarded with typeof), never as globalThis.FilePicker.
export function getFP() {
  const v13 = foundry.applications?.apps?.FilePicker;
  if (v13) return v13.implementation ?? v13;
  // eslint-disable-next-line no-undef
  if (typeof FilePicker !== "undefined") return FilePicker.implementation ?? FilePicker;
  throw new Error("FilePicker is not available in this Foundry version.");
}

/** AudioHelper class (foundry.audio exists in v12 and v13). */
export function getAH() {
  if (foundry.audio?.AudioHelper) return foundry.audio.AudioHelper;
  // eslint-disable-next-line no-undef
  return typeof AudioHelper !== "undefined" ? AudioHelper : undefined;
}

/** URL path inside this Foundry server (respects a route prefix). */
export function routePath(path) {
  // eslint-disable-next-line no-undef
  const fn = foundry.utils?.getRoute ?? (typeof getRoute === "function" ? getRoute : null);
  return fn ? fn(path) : `/${path}`;
}

const FALLBACK_AUDIO = {
  aac: "audio/aac", flac: "audio/flac", m4a: "audio/mp4", mid: "audio/midi", mp3: "audio/mpeg",
  ogg: "audio/ogg", opus: "audio/opus", wav: "audio/wav", webm: "audio/webm"
};

export const audioExtensions = () => CONST.AUDIO_FILE_EXTENSIONS ?? FALLBACK_AUDIO;

export function extOf(name) {
  return (String(name).split("?")[0].match(/\.([a-z0-9]+)$/i)?.[1] ?? "").toLowerCase();
}

export const isAudio = name => extOf(name) in audioExtensions();

export const mimeFor = ext => audioExtensions()[ext] ?? FALLBACK_AUDIO[ext] ?? "application/octet-stream";

/** Turn any title into a filesystem/URL safe file name (without extension). */
export function safeFileName(name, max = 100) {
  let s = String(name ?? "")
    .replace(/ł/g, "l").replace(/Ł/g, "L")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._ -]+/g, " ")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^[.\-_]+|[.\-_]+$/g, "");
  if (s.length > max) s = s.slice(0, max).replace(/[.\-_]+$/g, "");
  return s || "track";
}

export function stripExt(name) {
  return String(name).replace(/\.[^./]+$/, "");
}

export function joinPath(...parts) {
  return parts
    .filter(p => (p !== undefined) && (p !== null) && String(p).length)
    .map(p => String(p).replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
}

/** Readable sound name from a file path or file name. */
export function soundNameFromPath(path) {
  let base = String(path).split("/").pop().split("?")[0];
  try { base = decodeURIComponent(base); } catch { /* keep raw */ }
  base = stripExt(base).replace(/_+/g, " ").replace(/\s+/g, " ").trim();
  return base || "Track";
}

export function fmtDuration(sec) {
  sec = Math.round(Number(sec) || 0);
  if (!sec) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function fmtBytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), u.length - 1);
  return `${(n / (1024 ** i)).toFixed(i ? 1 : 0)} ${u[i]}`;
}

/** Create a directory (and all parents) in the given file source, ignoring existing ones. */
export async function ensureDirectory(source, dir) {
  const FP = getFP();
  const parts = joinPath(dir).split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    let exists = false;
    try {
      await FP.browse(source, cur);
      exists = true;
    } catch { exists = false; }
    if (exists) continue;
    try {
      await FP.createDirectory(source, cur, {});
    } catch (err) {
      if (!/exist/i.test(err?.message ?? "")) console.warn(`${MODULE_ID} | createDirectory ${cur}:`, err);
    }
  }
}

/** Upload a File to Foundry and return the resulting path. */
export async function uploadFile(source, dir, file) {
  const FP = getFP();
  const res = await FP.upload(source, dir, file, {}, { notify: false });
  const path = res?.path;
  if (!path) throw new Error(t("Err.Upload", { name: file.name }));
  return path;
}

export function sortedSounds(playlist) {
  const arr = playlist.sounds.contents.slice();
  const manual = CONST.PLAYLIST_SORT_MODES?.MANUAL ?? "m";
  if (playlist.sorting === manual) arr.sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name));
  else arr.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return arr;
}

export function nextSort(playlist) {
  const density = CONST.SORT_INTEGER_DENSITY ?? 100000;
  const max = playlist.sounds.contents.reduce((m, s) => Math.max(m, s.sort ?? 0), 0);
  return max + density;
}

export async function createPlaylist(name) {
  const cls = CONFIG.Playlist.documentClass;
  return cls.create({ name, mode: CONST.PLAYLIST_MODES.SEQUENTIAL });
}

/** Run an async worker over items with limited concurrency. */
export async function runPool(items, limit, worker) {
  let index = 0;
  const run = async () => {
    while (index < items.length) {
      const i = index++;
      await worker(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
}

/** Build a file name not yet used in this batch. */
export function uniqueName(base, ext, used) {
  let name = `${base}.${ext}`;
  let n = 2;
  while (used.has(name.toLowerCase())) name = `${base}_${n++}.${ext}`;
  used.add(name.toLowerCase());
  return name;
}
