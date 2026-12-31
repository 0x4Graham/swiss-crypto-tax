import { createHash, createHmac } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { leg, pseudoTx, tradeTx } from "./common.mjs";
import { fetchRetry } from "../util.mjs";

const PREFIX = "/api/v4";
const WINDOW_MS = 30 * 86_400_000; // every history endpoint is limited to 30-day ranges
const EMPTY_BODY_HASH = createHash("sha512").update("").digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Read-only Gate API v4 client. Needs an API key with read permission on
 * "spot" and "wallet" (no trade or withdrawal rights), in GATE_API_KEY and
 * GATE_API_SECRET. Signature: HMAC-SHA512 over method, path, raw query,
 * SHA512 of the body and the timestamp.
 */
export class Gate {
  constructor({ key, secret, host = "https://api.gateio.ws", cacheDir = ".cache/gate", refresh = false, minIntervalMs = 200, log = () => {} }) {
    if (!key || !secret) throw new Error("GATE_API_KEY and GATE_API_SECRET are not set");
    Object.assign(this, { key, secret, host, cacheDir, refresh, minIntervalMs, log });
    this.last = 0;
    this.stats = { requests: 0, cacheHits: 0 };
  }

  async get(endpoint, params = {}, { cache = false } = {}) {
    const query = Object.entries(params).filter(([, v]) => v != null && v !== "").map(([k, v]) => `${k}=${v}`).join("&");
    const file = path.join(this.cacheDir, createHash("sha1").update(`${endpoint}?${query}`).digest("hex") + ".json");
    if (cache && !this.refresh) {
      try {
        const hit = JSON.parse(await readFile(file, "utf8"));
        this.stats.cacheHits++;
        return hit;
      } catch {}
    }
    for (let attempt = 0; ; attempt++) {
      const wait = this.last + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.last = Date.now();
      const ts = String(Math.floor(Date.now() / 1000));
      const sign = createHmac("sha512", this.secret).update(["GET", PREFIX + endpoint, query, EMPTY_BODY_HASH, ts].join("\n")).digest("hex");
      this.stats.requests++;
      const res = await fetchRetry(`${this.host}${PREFIX}${endpoint}${query ? `?${query}` : ""}`, { headers: { Accept: "application/json", KEY: this.key, Timestamp: ts, SIGN: sign } });
      if (res.ok) {
        const body = await res.json();
        if (cache) {
          await mkdir(this.cacheDir, { recursive: true });
          await writeFile(file, JSON.stringify(body));
        }
        return body;
      }
      let detail = res.statusText;
      try {
        const e = await res.json();
        detail = `${e.label ?? ""} ${e.message ?? ""}`.trim() || detail;
      } catch {}
      if ((res.status === 429 || res.status >= 500) && attempt < 5) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new Error(`Gate API ${res.status} on ${endpoint}: ${detail}`);
    }
  }

  /** Walk [since, until] in 30-day windows, paging each window to the end. */
  async history(endpoint, { since, until, paging, limit }) {
    const out = [];
    const now = Date.now();
    for (let from = since; from < until; from += WINDOW_MS) {
      const to = Math.min(from + WINDOW_MS, until) - 1;
      const closed = to < now - 86_400_000; // windows in the past never change
      for (let page = 0; ; page++) {
        const pageParam = paging === "offset" ? { offset: page * limit } : { page: page + 1 };
        const rows = await this.get(endpoint, { from: Math.floor(from / 1000), to: Math.floor(to / 1000), limit, ...pageParam }, { cache: closed });
        if (!Array.isArray(rows)) throw new Error(`Gate API: unexpected response from ${endpoint}`);
        out.push(...rows);
        if (rows.length < limit) break;
      }
    }
    return out;
  }
}

const INCOME_TYPES = /interest|airdrop|reward|dividend|bonus|rebate|staking|earn|lend|mining|distribution|cashback/i;
const STABLE = /^(USDT|USDC|USD|DAI|FDUSD|TUSD|BUSD)$/i;

/**
 * Turn the spot account book into engine transactions. The book lists every
 * balance change, so balances rebuilt from it are exact at any date:
 *   new_order (what the order spent) + order_fill (what it bought) + order_fee
 *   share an order id and become one trade; cv_sell + cv_buy are a conversion;
 *   deposit / withdraw are transfers; payout-like types are income; anything
 *   else moves the balance without tax effect.
 */
export function bookToTransactions(book, withdrawals = []) {
  const rows = [...book].map((b) => ({ ...b, time: Number(b.time), change: Number(b.change) })).filter((b) => b.change).sort((a, b) => a.time - b.time);
  const txs = [];
  const neutral = (b, tag = "book") =>
    txs.push(pseudoTx("Gate", { id: `${tag}-${b.id}`, time: b.time, op: "execute", category: "contract", legs: [leg(b.change > 0 ? "in" : "out", b.currency, b.change)] }));
  const trade = (id, time, parts) => {
    const net = new Map();
    for (const p of parts) net.set(p.currency, (net.get(p.currency) ?? 0) + p.change);
    const outs = [...net].filter(([, q]) => q < 0);
    const ins = [...net].filter(([, q]) => q > 0);
    if (outs.length !== 1 || ins.length !== 1) return parts.forEach((p) => neutral(p));
    const [[outSym, outQty], [inSym, inQty]] = [outs[0], ins[0]];
    const stable = STABLE.test(outSym) ? { symbol: outSym, amount: -outQty } : STABLE.test(inSym) ? { symbol: inSym, amount: inQty } : null;
    const tx = tradeTx("Gate", { id, time, out: { symbol: outSym, qty: -outQty, quote: stable }, into: { symbol: inSym, qty: inQty, quote: stable } });
    if (tx) txs.push(tx);
  };

  // a cancelled withdrawal appears as a debit and a later refund: drop both
  const cancelled = new Set();
  for (const c of rows.filter((b) => b.type === "cancel_withdraw")) {
    const w = rows.find((b) => b.type === "withdraw" && !cancelled.has(b) && b.currency === c.currency && Math.abs(b.change + c.change) < 1e-9 && b.time <= c.time);
    if (w) cancelled.add(w).add(c);
  }

  const orders = new Map();
  const converts = [];
  for (const b of rows) {
    if (cancelled.has(b)) continue;
    if (/^(new_order|order_fill|order_fee|cancel_order|order_refund)$/.test(b.type) && b.text) (orders.get(b.text) ?? orders.set(b.text, []).get(b.text)).push(b);
    else if (/^cv_(buy|sell)$/.test(b.type)) converts.push(b);
    else if (b.type === "deposit") txs.push(pseudoTx("Gate", { id: `dep-${b.id}`, time: b.time, op: "receive", selfInitiated: false, legs: [leg("in", b.currency, b.change)] }));
    else if (b.type === "withdraw") {
      const w = withdrawals.find((x) => x.currency === b.currency && Math.abs(Number(x.timestamp) * 1000 - b.time) < 2 * 3600_000 && Math.abs(Number(x.amount) + Number(x.fee ?? 0) + b.change) < Math.abs(b.change) * 0.02 + 1e-9);
      txs.push(pseudoTx("Gate", { id: `wd-${b.id}`, time: b.time, op: "send", legs: [leg("out", b.currency, b.change, { recipient: w?.address || "external" })] }));
    } else if (b.change > 0 && INCOME_TYPES.test(b.type)) {
      txs.push(pseudoTx("Gate", { id: `book-${b.id}`, time: b.time, op: "claim", category: "income", incomeLabel: "Gate rewards", legs: [leg("in", b.currency, b.change)] }));
    } else neutral(b);
  }
  for (const [orderId, parts] of orders) trade(`ord-${orderId}`, Math.max(...parts.map((p) => p.time)), parts);
  // conversions: a sell and a buy booked within a few seconds of each other
  const used = new Set();
  for (const sell of converts.filter((c) => c.change < 0)) {
    const buy = converts.find((c) => c.change > 0 && !used.has(c) && Math.abs(c.time - sell.time) < 10_000);
    if (!buy) continue;
    used.add(buy).add(sell);
    trade(`cv-${sell.id}`, buy.time, [sell, buy]);
  }
  for (const c of converts) if (!used.has(c)) neutral(c);
  return txs.sort((a, b) => Date.parse(a.attributes.mined_at) - Date.parse(b.attributes.mined_at));
}

/** Everything on the spot account between `since` and `until`, as engine transactions. */
export async function fetchGate(client, { since, until = Date.now() }) {
  const range = { since, until };
  const result = { transactions: [], balances: [], errors: [], counts: {} };
  const part = async (name, fn) => {
    try {
      return await fn();
    } catch (e) {
      result.errors.push(`${name}: ${e.message}`);
      return [];
    }
  };

  const withdrawals = await part("withdrawals", () => client.history("/wallet/withdrawals", { ...range, paging: "offset", limit: 100 }));
  const deposits = await part("deposits", () => client.history("/wallet/deposits", { ...range, paging: "offset", limit: 100 }));
  const book = await part("account book", () => client.history("/spot/account_book", { ...range, paging: "page", limit: 100 }));
  result.counts = { accountBook: book.length, deposits: deposits.length, withdrawals: withdrawals.length };
  result.accountBookTypes = book.reduce((m, b) => ((m[b.type] = (m[b.type] ?? 0) + 1), m), {});
  result.transactions = bookToTransactions(book, withdrawals);
  result.counts.trades = result.transactions.filter((t) => t.attributes.operation_type === "trade").length;
  // deposits credited somewhere other than the spot account are not in the book
  const booked = book.filter((b) => b.type === "deposit").length;
  if (deposits.length > booked) result.notes = [`${deposits.length - booked} deposit(s) were credited outside the spot account and are not included`];

  await part("balances", async () => {
    const rows = await client.get("/spot/accounts");
    result.balances = rows.map((a) => ({ symbol: a.currency, qty: Number(a.available) + Number(a.locked) })).filter((a) => a.qty > 0);
    return [];
  });
  return result;
}
