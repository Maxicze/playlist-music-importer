#!/usr/bin/env node
/**
 * Music Importer helper — a tiny local HTTP server that lets the Foundry module
 * download audio from YouTube, SoundCloud (and anything else yt-dlp supports)
 * and convert it with ffmpeg. No npm dependencies; needs Node.js 18+.
 *
 *   node server.js [--port 47800] [--host 127.0.0.1] [--token SECRET] [--jobs 2]
 *                  [--yt-dlp PATH] [--ffmpeg PATH_TO_FFMPEG_OR_DIR]
 *
 * Environment variables MI_PORT, MI_HOST, MI_TOKEN, MI_JOBS, MI_YTDLP, MI_FFMPEG work too.
 */
"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

const VERSION = "1.0.0";
const IS_WIN = process.platform === "win32";
const EXE = IS_WIN ? ".exe" : "";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const PORT = Number(args.port ?? process.env.MI_PORT ?? 47800);
const HOST = String(args.host ?? process.env.MI_HOST ?? "127.0.0.1");
const TOKEN = String(args.token ?? process.env.MI_TOKEN ?? "");
const MAX_JOBS = Math.max(1, Number(args.jobs ?? process.env.MI_JOBS ?? 2));
const JOB_TTL_MS = 60 * 60 * 1000;
const AUTO_SETUP = !args["no-auto-setup"];

// Where downloaded tools (yt-dlp, ffmpeg, deno) live. Kept outside the module folder,
// so updating the Foundry module does not delete them.
const HOME_DIR = path.resolve(String(args.home ?? process.env.MI_HOME ?? (IS_WIN
  ? path.join(process.env.LOCALAPPDATA || os.homedir(), "MusicImporterHelper")
  : path.join(os.homedir(), ".music-importer-helper"))));
const BIN_DIR = path.join(HOME_DIR, "bin");
fs.mkdirSync(BIN_DIR, { recursive: true });

// Optional log file (used when started hidden by the launcher).
if (args.log) {
  const logStream = fs.createWriteStream(String(args.log), { flags: "a" });
  const write = (lvl, a) => logStream.write(`[${new Date().toISOString()}] ${lvl} ${a.map(String).join(" ")}\n`);
  console.log = (...a) => write("INFO", a);
  console.error = (...a) => write("ERROR", a);
  console.warn = (...a) => write("WARN", a);
}

const PATH_KEY = Object.keys(process.env).find(k => k.toUpperCase() === "PATH") || "PATH";
const CHILD_ENV = {
  ...process.env,
  PYTHONIOENCODING: "utf-8",
  PYTHONUTF8: "1",
  [PATH_KEY]: [BIN_DIR, path.join(__dirname, "bin"), process.env[PATH_KEY] || ""].join(path.delimiter)
};
delete CHILD_ENV.ELECTRON_RUN_AS_NODE;

/* ------------------------------------------------------------------ */
/*  Binaries                                                          */
/* ------------------------------------------------------------------ */

function works(cmd, versionArgs) {
  try {
    const r = spawnSync(cmd, versionArgs, { encoding: "utf8", timeout: 30000, windowsHide: true, env: CHILD_ENV });
    if (r.status === 0) return (r.stdout || "").split(/\r?\n/)[0].trim() || "ok";
  } catch { /* not found */ }
  return null;
}

function findBinary(explicit, name, versionArgs) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  candidates.push(
    path.join(BIN_DIR, name + EXE),
    path.join(__dirname, "bin", name + EXE),
    path.join(__dirname, name + EXE),
    name
  );
  for (const c of candidates) {
    if (c !== name && !fs.existsSync(c)) continue;
    const v = works(c, versionArgs);
    if (v) return { cmd: c, version: v };
  }
  return null;
}

let ffmpegExplicit = args.ffmpeg ?? process.env.MI_FFMPEG;
if (ffmpegExplicit && fs.existsSync(ffmpegExplicit) && fs.statSync(ffmpegExplicit).isDirectory()) {
  ffmpegExplicit = path.join(ffmpegExplicit, "ffmpeg" + EXE);
}

let YTDLP = null;
let FFMPEG = null;
let DENO = null;
function detectBinaries() {
  YTDLP = findBinary(args["yt-dlp"] ?? process.env.MI_YTDLP, "yt-dlp", ["--version"]);
  FFMPEG = findBinary(ffmpegExplicit, "ffmpeg", ["-version"]);
  DENO = findBinary(process.env.MI_DENO, "deno", ["--version"]);
}
detectBinaries();

/* ------------------------------------------------------------------ */
/*  Automatic download of the tools (Windows)                         */
/* ------------------------------------------------------------------ */

const TOOLS = {
  "yt-dlp": {
    url: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
    files: null // the download is the exe itself
  },
  ffmpeg: {
    url: "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
    files: ["ffmpeg.exe", "ffprobe.exe"]
  },
  deno: {
    // JavaScript runtime that yt-dlp needs for full YouTube support
    url: "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip",
    files: ["deno.exe"]
  }
};

const setup = { state: "idle", step: null, progress: 0, error: null, installed: [] };

function missingTools() {
  const missing = [];
  if (!YTDLP) missing.push("yt-dlp");
  if (!FFMPEG) missing.push("ffmpeg");
  if (!DENO) missing.push("deno");
  return missing;
}

async function downloadFile(url, dest, onProgress) {
  const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": `music-importer-helper/${VERSION}` } });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} while downloading ${url}`);
  const total = Number(res.headers.get("content-length")) || 0;
  const tmp = `${dest}.download`;
  const out = fs.createWriteStream(tmp);
  let got = 0;
  try {
    for await (const chunk of res.body) {
      got += chunk.length;
      if (!out.write(chunk)) await new Promise(r => out.once("drain", r));
      if (total) onProgress?.(got / total);
    }
    await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
  } catch (err) {
    out.destroy();
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  fs.renameSync(tmp, dest);
}

function extractZip(zip, dir) {
  const sysTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  let r = fs.existsSync(sysTar) ? spawnSync(sysTar, ["-xf", zip, "-C", dir], { windowsHide: true }) : { status: 1 };
  if (r.status !== 0) {
    r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dir.replace(/'/g, "''")}' -Force`],
    { windowsHide: true });
  }
  if (r.status !== 0) throw new Error(`Could not extract ${path.basename(zip)}`);
}

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(p, name);
      if (found) return found;
    } else if (entry.name.toLowerCase() === name.toLowerCase()) return p;
  }
  return null;
}

async function installTool(name) {
  const tool = TOOLS[name];
  const onProgress = p => { setup.progress = p; };
  if (!tool.files) {
    await downloadFile(tool.url, path.join(BIN_DIR, `${name}.exe`), onProgress);
    return;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `mi-${name}-`));
  try {
    const zip = path.join(work, "pkg.zip");
    await downloadFile(tool.url, zip, onProgress);
    setup.progress = 1;
    const out = path.join(work, "x");
    fs.mkdirSync(out);
    extractZip(zip, out);
    for (const f of tool.files) {
      const src = findFile(out, f);
      if (!src) throw new Error(`${f} not found in ${name} package`);
      fs.copyFileSync(src, path.join(BIN_DIR, f));
    }
  } finally {
    fs.rm(work, { recursive: true, force: true }, () => {});
  }
}

async function runSetup() {
  if (setup.state === "running") return;
  if (!IS_WIN) {
    setup.state = missingTools().length ? "unsupported" : "done";
    return;
  }
  const missing = missingTools();
  if (!missing.length) { setup.state = "done"; return; }
  Object.assign(setup, { state: "running", error: null, progress: 0 });
  try {
    for (const name of missing) {
      setup.step = name;
      setup.progress = 0;
      console.log(`Downloading ${name} from ${TOOLS[name].url}`);
      await installTool(name);
      setup.installed.push(name);
      console.log(`${name} installed into ${BIN_DIR}`);
    }
    detectBinaries();
    setup.state = missingTools().length ? "error" : "done";
    if (setup.state === "error") setup.error = `Still missing: ${missingTools().join(", ")}`;
  } catch (err) {
    console.error("Setup failed:", err);
    setup.state = "error";
    setup.error = err.message;
    detectBinaries();
  } finally {
    setup.step = null;
  }
}

// Keep our own copy of yt-dlp fresh – YouTube changes often and old versions stop working.
function maybeUpdateYtdlp() {
  const own = path.join(BIN_DIR, `yt-dlp${EXE}`);
  if (!YTDLP || YTDLP.cmd !== own) return;
  const stamp = path.join(HOME_DIR, "yt-dlp-updated.txt");
  let last = 0;
  try { last = Number(fs.readFileSync(stamp, "utf8")) || 0; } catch { /* never */ }
  if (Date.now() - last < 3 * 24 * 3600 * 1000) return;
  const p = spawn(own, ["-U"], { windowsHide: true, env: CHILD_ENV });
  p.on("close", code => {
    if (code === 0) fs.writeFileSync(stamp, String(Date.now()));
    detectBinaries();
  });
  p.on("error", () => {});
}

/* ------------------------------------------------------------------ */
/*  Formats                                                           */
/* ------------------------------------------------------------------ */

// Module format id -> yt-dlp --audio-format value (null = keep original stream, no re-encode)
const FORMATS = { best: null, mp3: "mp3", ogg: "vorbis", opus: "opus", m4a: "m4a", flac: "flac", wav: "wav" };
const QUALITY_RE = /^(10|[0-9]|[0-9]{2,3}K)$/;
const AUDIO_EXT = new Set(["mp3", "ogg", "opus", "m4a", "aac", "flac", "wav", "webm", "mka", "oga"]);
const MIME = {
  mp3: "audio/mpeg", ogg: "audio/ogg", opus: "audio/opus", m4a: "audio/mp4", aac: "audio/aac",
  flac: "audio/flac", wav: "audio/wav", webm: "audio/webm"
};

/* ------------------------------------------------------------------ */
/*  Jobs                                                              */
/* ------------------------------------------------------------------ */

const jobs = new Map();
const queue = [];
let running = 0;

function publicJob(job) {
  const { id, url, format, status, stage, progress, error, title, ext, size, duration } = job;
  return { id, url, format, status, stage, progress, error, title, ext, size, duration };
}

function createJob(url, format, quality) {
  const id = crypto.randomUUID();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "music-importer-"));
  const job = {
    id, url, format, quality, dir, status: "queued", stage: "queued", progress: 0,
    error: null, title: null, ext: null, size: 0, file: null, created: Date.now(), proc: null, log: []
  };
  jobs.set(id, job);
  queue.push(job);
  pump();
  return job;
}

function pump() {
  while (running < MAX_JOBS && queue.length) {
    const job = queue.shift();
    if (job.status !== "queued") continue;
    running++;
    runJob(job).finally(() => { running--; pump(); });
  }
}

function stripAnsi(s) {
  return s.replace(/\u001b\[[0-9;]*m/g, "");
}

function runJob(job) {
  return new Promise(resolve => {
    job.status = "running";
    job.stage = "starting";
    const ytArgs = [
      "--no-playlist", "--newline", "--no-mtime", "--no-part",
      "-f", "bestaudio/best",
      "--write-info-json", "--no-write-playlist-metafiles",
      "-o", path.join(job.dir, "audio.%(ext)s")
    ];
    // "best" keeps the original audio stream (webm/opus or m4a) without re-encoding.
    const af = FORMATS[job.format];
    if (af) ytArgs.push("-x", "--audio-format", af);
    if (af && job.quality && !["flac", "wav"].includes(af)) ytArgs.push("--audio-quality", job.quality);
    if (FFMPEG && FFMPEG.cmd !== "ffmpeg") ytArgs.push("--ffmpeg-location", FFMPEG.cmd);
    ytArgs.push("--", job.url);

    const proc = spawn(YTDLP.cmd, ytArgs, { windowsHide: true, env: CHILD_ENV });
    job.proc = proc;

    const onData = chunk => {
      for (let line of chunk.toString("utf8").split(/\r?\n|\r/)) {
        line = stripAnsi(line).trim();
        if (!line) continue;
        job.log.push(line);
        if (job.log.length > 60) job.log.shift();
        const m = line.match(/^\[download\]\s+([\d.]+)%/);
        if (m) { job.stage = "downloading"; job.progress = Math.min(100, parseFloat(m[1])); continue; }
        if (/^\[download\] Destination/.test(line)) job.stage = "downloading";
        else if (/^\[(ExtractAudio|ffmpeg)\]/.test(line)) { job.stage = "converting"; job.progress = 100; }
      }
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);

    proc.on("error", err => {
      job.status = "error";
      job.stage = "error";
      job.error = `yt-dlp: ${err.message}`;
      resolve();
    });

    proc.on("close", code => {
      job.proc = null;
      if (job.status === "cancelled") return resolve();
      if (code !== 0) {
        const errLines = job.log.filter(l => /ERROR/.test(l));
        job.status = "error";
        job.stage = "error";
        job.error = (errLines.pop() || job.log.slice(-1)[0] || `yt-dlp exited with code ${code}`).replace(/^ERROR:\s*/, "");
        return resolve();
      }
      try {
        const files = fs.readdirSync(job.dir)
          .filter(f => !/\.(json|part|ytdl|temp)$/i.test(f))
          .map(f => ({ f, ext: path.extname(f).slice(1).toLowerCase(), size: fs.statSync(path.join(job.dir, f)).size }))
          .filter(x => AUDIO_EXT.has(x.ext))
          .sort((a, b) => b.size - a.size);
        if (!files.length) throw new Error("No audio file was produced (is ffmpeg installed?)");
        const best = files[0];
        job.file = path.join(job.dir, best.f);
        job.ext = best.ext === "oga" ? "ogg" : best.ext;
        job.size = best.size;
        const infoFile = fs.readdirSync(job.dir).find(f => f.endsWith(".info.json"));
        if (infoFile) {
          try {
            const info = JSON.parse(fs.readFileSync(path.join(job.dir, infoFile), "utf8"));
            job.title = info.track && info.artist ? `${info.artist} - ${info.track}` : (info.title || null);
            job.duration = info.duration || null;
          } catch { /* ignore */ }
        }
        job.status = "done";
        job.stage = "done";
        job.progress = 100;
      } catch (err) {
        job.status = "error";
        job.stage = "error";
        job.error = err.message;
      }
      resolve();
    });
  });
}

function removeJob(job) {
  if (job.proc) {
    job.status = "cancelled";
    try { job.proc.kill(); } catch { /* ignore */ }
  }
  jobs.delete(job.id);
  fs.rm(job.dir, { recursive: true, force: true }, () => {});
}

setInterval(() => {
  const now = Date.now();
  for (const job of jobs.values()) if (now - job.created > JOB_TTL_MS) removeJob(job);
}, 5 * 60 * 1000).unref();

/* ------------------------------------------------------------------ */
/*  Info (single track or playlist listing)                           */
/* ------------------------------------------------------------------ */

function getInfo(url) {
  return new Promise((resolve, reject) => {
    const proc = spawn(YTDLP.cmd, ["-J", "--flat-playlist", "--no-warnings", "--", url],
      { windowsHide: true, env: CHILD_ENV });
    const out = [];
    let err = "";
    const timer = setTimeout(() => { proc.kill(); reject(new Error("Timed out while reading the link")); }, 170000);
    proc.stdout.on("data", d => out.push(d));
    proc.stderr.on("data", d => { err += d.toString("utf8"); });
    proc.on("error", e => { clearTimeout(timer); reject(e); });
    proc.on("close", code => {
      clearTimeout(timer);
      if (code !== 0) {
        const line = stripAnsi(err).split(/\r?\n/).filter(l => /ERROR/.test(l)).pop() || err.trim() || `yt-dlp exited with code ${code}`;
        return reject(new Error(line.replace(/^ERROR:\s*/, "")));
      }
      try {
        resolve(normalizeInfo(JSON.parse(Buffer.concat(out).toString("utf8")), url));
      } catch (e) { reject(new Error(`Could not parse yt-dlp output: ${e.message}`)); }
    });
  });
}

function entryUrl(e) {
  if (e.webpage_url) return e.webpage_url;
  if (e.url && /^https?:\/\//.test(e.url)) return e.url;
  const key = (e.ie_key || "").toLowerCase();
  if (key.startsWith("youtube") && e.id) return `https://www.youtube.com/watch?v=${e.id}`;
  return e.url || null;
}

function normalizeInfo(data, url) {
  const extractor = data.extractor_key || data.extractor || "";
  if (data._type === "playlist" || Array.isArray(data.entries)) {
    const entries = [];
    const walk = list => {
      for (const e of list || []) {
        if (!e) continue;
        if (e._type === "playlist" && Array.isArray(e.entries)) { walk(e.entries); continue; }
        const u = entryUrl(e);
        if (!u) continue;
        entries.push({ title: e.title || e.id || u, url: u, duration: e.duration || null });
      }
    };
    walk(data.entries);
    return { kind: "playlist", title: data.title || "Playlist", uploader: data.uploader || data.channel || null, extractor, entries };
  }
  return {
    kind: "single",
    title: data.title || "Track",
    uploader: data.uploader || data.channel || null,
    extractor,
    entries: [{ title: data.title || "Track", url: data.webpage_url || url, duration: data.duration || null }]
  };
}

/* ------------------------------------------------------------------ */
/*  HTTP                                                              */
/* ------------------------------------------------------------------ */

function setCors(req, res) {
  res.setHeader("Access-Control-Allow-Origin", req.headers.origin || "*");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-MI-Token");
  res.setHeader("Access-Control-Expose-Headers", "X-MI-Ext, X-MI-Title, Content-Length");
  // Chrome / Electron Private Network Access (https page -> localhost)
  res.setHeader("Access-Control-Allow-Private-Network", "true");
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > 1e6) { reject(new Error("Body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch { reject(new Error("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

function validUrl(u) {
  if (typeof u !== "string" || u.length > 2000) return false;
  try {
    const p = new URL(u);
    return p.protocol === "http:" || p.protocol === "https:";
  } catch { return false; }
}

const server = http.createServer(async (req, res) => {
  setCors(req, res);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const parts = url.pathname.split("/").filter(Boolean);

  try {
    if (parts[0] === "health" && req.method === "GET") {
      if (setup.state !== "running" && (!YTDLP || !FFMPEG)) detectBinaries();
      return sendJson(res, 200, {
        ok: !!YTDLP && setup.state !== "running", helper: VERSION, ytdlp: YTDLP?.version ?? null,
        ffmpeg: FFMPEG?.version ?? null, deno: DENO?.version ?? null, tokenRequired: !!TOKEN, jobs: jobs.size,
        home: HOME_DIR, platform: process.platform,
        setup: { state: setup.state, step: setup.step, progress: setup.progress, error: setup.error }
      });
    }

    if (TOKEN && req.headers["x-mi-token"] !== TOKEN) return sendJson(res, 401, { error: "Invalid helper token" });

    if (parts[0] === "setup" && req.method === "POST") {
      runSetup().then(maybeUpdateYtdlp);
      return sendJson(res, 200, { ok: true });
    }

    if (parts[0] === "shutdown" && req.method === "POST") {
      sendJson(res, 200, { ok: true });
      return setTimeout(shutdown, 200);
    }

    // Open the helper folder (with the installer selected) in the system file manager.
    if (parts[0] === "open-folder" && req.method === "POST") {
      const installer = path.join(__dirname, "install-windows.bat");
      let child;
      if (IS_WIN) {
        child = spawn("explorer.exe", [`/select,"${installer}"`],
          { detached: true, stdio: "ignore", windowsVerbatimArguments: true });
      } else {
        child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [__dirname], { detached: true, stdio: "ignore" });
      }
      child.on("error", () => {});
      child.unref();
      return sendJson(res, 200, { ok: true, path: __dirname });
    }

    if (setup.state === "running") {
      return sendJson(res, 503, { error: `The helper is still downloading its tools (${setup.step ?? ""}). Try again in a moment.` });
    }
    if (!YTDLP) {
      detectBinaries();
      if (!YTDLP) return sendJson(res, 500, { error: "yt-dlp was not found. Install it or put yt-dlp" + EXE + " in the helper/bin folder." });
    }

    if (parts[0] === "info" && req.method === "POST") {
      const body = await readBody(req);
      if (!validUrl(body.url)) return sendJson(res, 400, { error: "Invalid URL" });
      return sendJson(res, 200, await getInfo(body.url));
    }

    if (parts[0] === "download" && req.method === "POST") {
      const body = await readBody(req);
      if (!validUrl(body.url)) return sendJson(res, 400, { error: "Invalid URL" });
      const format = Object.hasOwn(FORMATS, body.format) ? body.format : "mp3";
      const quality = body.quality && QUALITY_RE.test(String(body.quality)) ? String(body.quality) : null;
      if (FORMATS[format] && !FFMPEG) return sendJson(res, 500, { error: "ffmpeg was not found - it is required for format conversion (choose 'best' or install ffmpeg)." });
      const job = createJob(body.url, format, quality);
      return sendJson(res, 200, { id: job.id });
    }

    if (parts[0] === "jobs" && parts[1]) {
      const job = jobs.get(parts[1]);
      if (!job) return sendJson(res, 404, { error: "Unknown job" });

      if (!parts[2] && req.method === "GET") return sendJson(res, 200, publicJob(job));

      if (!parts[2] && req.method === "DELETE") {
        removeJob(job);
        return sendJson(res, 200, { ok: true });
      }

      if (parts[2] === "file" && req.method === "GET") {
        if (job.status !== "done" || !job.file) return sendJson(res, 409, { error: "Job not finished" });
        res.writeHead(200, {
          "Content-Type": MIME[job.ext] || "application/octet-stream",
          "Content-Length": job.size,
          "X-MI-Ext": job.ext,
          "X-MI-Title": encodeURIComponent(job.title || "")
        });
        return fs.createReadStream(job.file).pipe(res);
      }
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: err.message });
    else res.end();
  }
});

server.on("error", err => {
  if (err.code === "EADDRINUSE") {
    console.log(`Port ${PORT} is already in use - the helper is probably already running.`);
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Music Importer helper ${VERSION} listening on http://${HOST}:${PORT}`);
  console.log(`  tools  : ${BIN_DIR}`);
  console.log(`  yt-dlp : ${YTDLP ? `${YTDLP.version} (${YTDLP.cmd})` : "not found"}`);
  console.log(`  ffmpeg : ${FFMPEG ? `${FFMPEG.version.slice(0, 60)} (${FFMPEG.cmd})` : "not found"}`);
  console.log(`  deno   : ${DENO ? `${DENO.version} (${DENO.cmd})` : "not found"}`);
  if (TOKEN) console.log("  token  : required");
  if (AUTO_SETUP && missingTools().length) {
    if (IS_WIN) console.log(`Downloading missing tools: ${missingTools().join(", ")} ...`);
    else console.log(`Missing tools: ${missingTools().join(", ")} - install them with your package manager.`);
  }
  if (AUTO_SETUP) runSetup().then(maybeUpdateYtdlp);
  console.log("Leave this running while importing music in Foundry. Ctrl+C to stop.");
});

function shutdown() {
  for (const job of [...jobs.values()]) removeJob(job);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
