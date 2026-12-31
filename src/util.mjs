export const DAY_MS = 86_400_000;

/** EVM addresses are case-insensitive; Solana addresses are not. */
export const normAddr = (a) => (typeof a === "string" && a.startsWith("0x") ? a.toLowerCase() : a ?? "");

/**
 * Swiss tax period for a calendar year, in Europe/Zurich time.
 * 1 Jan and 31 Dec are always CET (UTC+1), so no DST lookup is needed.
 */
export function yearBounds(year) {
  const startMs = Date.UTC(year - 1, 11, 31, 23, 0, 0);
  const endMs = Date.UTC(year, 11, 31, 23, 0, 0) - 1;
  return { startMs, endMs };
}

export const num = (q) => {
  if (q == null) return 0;
  if (typeof q === "number") return q;
  const n = Number(q.numeric ?? q.float ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export const fmtCHF = (n, digits = 2) =>
  n == null || !Number.isFinite(n)
    ? "—"
    : n.toLocaleString("de-CH", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const fmtQty = (n) => {
  if (n == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 8;
  return n.toLocaleString("de-CH", { maximumFractionDigits: digits });
};

export const fmtDate = (ms) =>
  new Date(ms).toLocaleDateString("de-CH", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" });

export const isoDate = (ms) => new Date(ms).toISOString().slice(0, 19) + "Z";

export const shortHash = (h) => (h && h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-4)}` : h ?? "");

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function toCsv(rows, columns) {
  const cell = (v) => {
    if (v == null) return "";
    const s = String(v);
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(","), ...rows.map((r) => columns.map((c) => cell(r[c])).join(","))].join("\n") + "\n";
}

export const sum = (arr, f = (x) => x) => arr.reduce((a, x) => a + (f(x) || 0), 0);

/** fetch that retries when the connection itself fails (timeouts, resets), and names the host when it gives up. */
export async function fetchRetry(url, options, { tries = 4, baseMs = 2000 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url, options);
    } catch (e) {
      if (attempt >= tries) throw new Error(`Could not reach ${new URL(url).host} after ${tries} attempts (${e.cause?.code ?? e.cause?.message ?? e.message}). Check your connection and run again: finished requests are cached.`);
      await new Promise((r) => setTimeout(r, baseMs * 2 ** (attempt - 1)));
    }
  }
}
