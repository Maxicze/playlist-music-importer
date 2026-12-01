import { MODULE_ID, setting, t } from "./util.js";

/** Talks to the local helper (helper/server.js) that runs yt-dlp + ffmpeg. */
export class HelperClient {
  get base() {
    return String(setting("helperUrl") || "http://127.0.0.1:47800").trim().replace(/\/+$/, "");
  }

  _headers(json = false) {
    const h = {};
    const token = setting("helperToken");
    if (token) h["X-MI-Token"] = token;
    if (json) h["Content-Type"] = "application/json";
    return h;
  }

  async _request(path, { method = "GET", body, timeout = 15000 } = {}) {
    let res;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: this._headers(body !== undefined),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout)
      });
    } catch (err) {
      console.warn(`${MODULE_ID} | helper request failed`, err);
      throw new Error(t("Err.HelperUnreachable", { url: this.base }));
    }
    return res;
  }

  async _json(path, opts) {
    const res = await this._request(path, opts);
    let data = null;
    try { data = await res.json(); } catch { /* not json */ }
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    return data;
  }

  health() {
    return this._json("/health", { timeout: 4000 });
  }

  openFolder() {
    return this._json("/open-folder", { method: "POST", body: {}, timeout: 3000 });
  }

  setup() {
    return this._json("/setup", { method: "POST", body: {} });
  }

  info(url) {
    return this._json("/info", { method: "POST", body: { url }, timeout: 180000 });
  }

  async download(url, format, quality) {
    const data = await this._json("/download", { method: "POST", body: { url, format, quality } });
    return data.id;
  }

  job(id) {
    return this._json(`/jobs/${id}`);
  }

  async waitJob(id, onUpdate) {
    for (;;) {
      const job = await this.job(id);
      onUpdate?.(job);
      if (job.status === "done") return job;
      if (job.status === "error") throw new Error(job.error || t("Err.DownloadFailed"));
      await new Promise(r => setTimeout(r, 800));
    }
  }

  async file(id) {
    const res = await this._request(`/jobs/${id}/file`, { timeout: 600000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const ext = (res.headers.get("X-MI-Ext") || "").toLowerCase();
    return { blob, ext };
  }

  async remove(id) {
    try { await this._request(`/jobs/${id}`, { method: "DELETE", timeout: 5000 }); } catch { /* ignore */ }
  }
}
