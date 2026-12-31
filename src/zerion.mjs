import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { fetchRetry } from "./util.mjs";

const BASE_URL = "https://api.zerion.io/v1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class ZerionError extends Error {
  constructor(status, detail, url) {
    super(`Zerion API ${status}: ${detail}`);
    this.status = status;
    this.url = url;
  }
}

/**
 * Minimal Zerion client: HTTP Basic auth, on-disk response cache, request
 * pacing, and retries for 429 (throttling) and 503 + Retry-After (bootstrap).
 */
export class Zerion {
  constructor({ apiKey, cacheDir = ".cache", minIntervalMs = 350, refresh = false, log = () => {} }) {
    if (!apiKey) throw new Error("ZERION_API_KEY is not set. Add it to .env in this folder (\"swiss-crypto-tax init\" sets that up). Keys: https://dashboard.zerion.io");
    this.headers = {
      accept: "application/json",
      authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`,
    };
    this.cacheDir = cacheDir;
    this.minIntervalMs = minIntervalMs;
    this.refresh = refresh;
    this.log = log;
    this.lastRequestAt = 0;
    this.stats = { requests: 0, cacheHits: 0 };
  }

  url(pathname, params = {}) {
    const u = new URL(pathname.startsWith("http") ? pathname : BASE_URL + pathname);
    for (const [k, v] of Object.entries(params)) if (v != null && v !== "") u.searchParams.set(k, String(v));
    return u.toString();
  }

  async #cacheRead(url, ttlMs) {
    if (this.refresh) return null;
    const file = path.join(this.cacheDir, createHash("sha1").update(url).digest("hex") + ".json");
    try {
      if (ttlMs !== Infinity) {
        const s = await stat(file);
        if (Date.now() - s.mtimeMs > ttlMs) return null;
      }
      return JSON.parse(await readFile(file, "utf8"));
    } catch {
      return null;
    }
  }

  async #cacheWrite(url, body) {
    await mkdir(this.cacheDir, { recursive: true });
    const file = path.join(this.cacheDir, createHash("sha1").update(url).digest("hex") + ".json");
    await writeFile(file, JSON.stringify(body));
  }

  /** GET with caching. `ttlMs: Infinity` for immutable data (closed periods). */
  async get(pathname, params = {}, { ttlMs = 24 * 3600_000, maxRetries = 6 } = {}) {
    const url = this.url(pathname, params);
    const cached = await this.#cacheRead(url, ttlMs);
    if (cached) {
      this.stats.cacheHits++;
      return cached;
    }

    for (let attempt = 0; ; attempt++) {
      const wait = this.lastRequestAt + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastRequestAt = Date.now();
      this.stats.requests++;

      const res = await fetchRetry(url, { headers: this.headers });
      if (res.ok) {
        const body = await res.json();
        await this.#cacheWrite(url, body);
        return body;
      }

      let detail = res.statusText;
      try {
        const err = await res.json();
        detail = err.errors?.map((e) => e.detail || e.title).join("; ") || detail;
      } catch {}

      if (res.status === 429) {
        for (const window of ["Day", "Month"]) {
          if (res.headers.get(`RateLimit-Org-${window}-Remaining`) === "0") {
            throw new ZerionError(429, `${window.toLowerCase()} quota exhausted — re-run later; cached pages are kept`, url);
          }
        }
      }
      const retryable = res.status === 429 || (res.status === 503 && res.headers.has("Retry-After")) || res.status >= 502;
      if (!retryable || attempt >= maxRetries) throw new ZerionError(res.status, detail, url);

      const headerDelay = Number(res.headers.get("Retry-After") ?? res.headers.get("RateLimit-Org-Second-Reset"));
      const delayMs = Math.max(Number.isFinite(headerDelay) ? headerDelay * 1000 : 0, 1000 * 2 ** attempt);
      this.log(`  ${res.status} from Zerion, retrying in ${(delayMs / 1000).toFixed(0)}s`);
      await sleep(Math.min(delayMs, 60_000));
    }
  }

  /** Follow links.next until exhausted. */
  async getAll(pathname, params, opts, onPage) {
    const out = [];
    let next = this.url(pathname, params);
    while (next) {
      const page = await this.get(next, {}, opts);
      out.push(...(page.data ?? []));
      onPage?.(out.length);
      next = page.links?.next || null;
    }
    return out;
  }
}
