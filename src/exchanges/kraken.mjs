import { createHash, createHmac } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { FIAT, leg, parseCsv, pseudoTx, sym, toObjects, tradeTx } from "./common.mjs";
import { fetchRetry } from "../util.mjs";

/**
 * Kraken spot trades export. It has trades only — no deposits, withdrawals
 * or staking — so it feeds turnover, cost basis and gains but cannot give
 * balances. Amounts are in the quote currency; the engine converts to CHF.
 */
export function importKrakenTrades(csvText) {
  const records = toObjects(parseCsv(csvText.replace(/^﻿/, "")));
  if (!records.length || !("pair" in records[0] && "vol" in records[0])) throw new Error("Kraken CSV: expected a spot trades export with pair/vol columns");
  const txs = [];
  for (const r of records) {
    const [base, quote] = r.pair.split("/");
    if (!base || !quote) continue;
    const time = Date.parse(r.time.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1") + "Z");
    const vol = Number(r.vol);
    const cost = Number(r.cost);
    const q = { symbol: quote, amount: cost };
    const baseLeg = { symbol: base, qty: vol, quote: q };
    const quoteLeg = { symbol: quote, qty: cost, quote: q };
    const tx = tradeTx("Kraken", { id: r.txid, time, ...(r.type === "buy" ? { out: quoteLeg, into: baseLeg } : { out: baseLeg, into: quoteLeg }) });
    if (tx && tx.attributes.transfers.length) txs.push(tx);
  }
  return { transactions: txs, skipped: {} };
}

// ---------------------------------------------------------------------------
// Kraken API: the full ledger, which the trades export lacks
// ---------------------------------------------------------------------------

const PAGE = 50; // Kraken returns ledger entries 50 at a time, newest first
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** API-Sign: HMAC-SHA512 over the URI path + SHA256(nonce + body), keyed with the base64-decoded secret. */
export function krakenSignature(uriPath, nonce, body, secret) {
  const digest = createHash("sha256").update(String(nonce) + body).digest();
  return createHmac("sha512", Buffer.from(secret, "base64")).update(Buffer.concat([Buffer.from(uriPath), digest])).digest("base64");
}

/**
 * Read-only Kraken spot REST client. Needs an API key with the permissions
 * "Query Funds" and "Query Ledger Entries" and nothing else, in
 * KRAKEN_API_KEY and KRAKEN_API_SECRET. Ledger calls are rate limited by a
 * counter that drains slowly, so requests are spaced out and retried.
 */
export class Kraken {
  constructor({ key, secret, host = "https://api.kraken.com", cacheDir = ".cache/kraken", refresh = false, minIntervalMs = 3000, log = () => {} }) {
    if (!key || !secret) throw new Error("KRAKEN_API_KEY and KRAKEN_API_SECRET are not set");
    Object.assign(this, { key, secret, host, cacheDir, refresh, minIntervalMs, log });
    this.last = 0;
    this.nonce = 0;
    this.stats = { requests: 0, cacheHits: 0 };
  }

  async post(endpoint, params = {}, { cache = false } = {}) {
    const clean = Object.entries(params).filter(([, v]) => v != null && v !== "");
    const file = path.join(this.cacheDir, createHash("sha1").update(endpoint + JSON.stringify(clean)).digest("hex") + ".json");
    if (cache && !this.refresh) {
      try {
        const hit = JSON.parse(await readFile(file, "utf8"));
        this.stats.cacheHits++;
        return hit;
      } catch {}
    }
    const uriPath = `/0/private/${endpoint}`;
    for (let attempt = 0; ; attempt++) {
      const wait = this.last + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.last = Date.now();
      this.nonce = Math.max(this.nonce + 1, Date.now() * 1000);
      const body = new URLSearchParams([["nonce", String(this.nonce)], ...clean.map(([k, v]) => [k, String(v)])]).toString();
      this.stats.requests++;
      const res = await fetchRetry(this.host + uriPath, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "API-Key": this.key, "API-Sign": krakenSignature(uriPath, this.nonce, body, this.secret) },
        body,
      });
      let json = null;
      try {
        json = await res.json();
      } catch {}
      const errors = json?.error ?? [];
      if (res.ok && !errors.length && json?.result) {
        if (cache) {
          await mkdir(this.cacheDir, { recursive: true });
          await writeFile(file, JSON.stringify(json.result));
        }
        return json.result;
      }
      const detail = errors.join("; ") || res.statusText;
      const transient = /Rate limit|Throttled|Unavailable|Busy|Invalid nonce/i.test(detail) || res.status >= 500;
      if (transient && attempt < 5) {
        this.log(`Kraken: ${detail}, waiting ${6 * 2 ** attempt}s`);
        await sleep(6000 * 2 ** attempt);
        continue;
      }
      if (/Permission denied/i.test(detail)) throw new Error(`Kraken API: permission denied on ${endpoint}. The key needs "Query Funds" and "Query Ledger Entries".`);
      throw new Error(`Kraken API ${res.status} on ${endpoint}: ${detail}`);
    }
  }

  /** Every ledger entry in (since, until], walked one calendar year at a time so closed years can be cached. */
  async ledgers({ since, until }) {
    const byId = new Map();
    const now = Date.now();
    for (let year = new Date(since).getUTCFullYear(); Date.UTC(year, 0, 1) < until; year++) {
      const from = Math.max(since, Date.UTC(year, 0, 1));
      const to = Math.min(until, Date.UTC(year + 1, 0, 1) - 1000);
      const range = { start: Math.floor(from / 1000) - 1, end: Math.floor(to / 1000) }; // start is exclusive, end inclusive
      const closed = to < now - 86_400_000;
      let cursor = null;
      let useOffset = false;
      let fetched = 0;
      for (;;) {
        const page = await this.post("Ledgers", useOffset ? { ...range, ofs: fetched } : { ...range, with_cursor: true, cursor }, { cache: closed });
        const entries = Object.entries(page.ledger ?? {});
        let added = 0;
        for (const [id, e] of entries) if (!byId.has(id)) (byId.set(id, { id, ...e }), added++);
        fetched += entries.length;
        if (!useOffset && page.cursor?.next) cursor = page.cursor.next;
        else if (entries.length >= PAGE && added > 0) useOffset = true; // no cursor offered: page by offset instead
        else break;
      }
    }
    return [...byId.values()];
  }
}

const LEGACY = new Set(["XXBT", "XETH", "XXRP", "XLTC", "XXLM", "XXDG", "XETC", "XMLN", "XREP", "XZEC", "XXMR", "ZUSD", "ZEUR", "ZCHF", "ZGBP", "ZCAD", "ZJPY", "ZAUD"]);
/** Kraken's asset codes: XXBT and ZUSD carry a legacy prefix; ETH2.S, DOT28.S, XBT.M, USD.HOLD mark staked, earning or held balances of the same asset. */
export function krakenAsset(code) {
  let s = String(code).toUpperCase().replace(/\d*\.[A-Z]+$/, "");
  if (LEGACY.has(s)) s = s.slice(1);
  return sym(s);
}

const TRADE_TYPES = /^(trade|spend|receive|sale|conversion)$/;
const PAYOUT_TYPES = /^(staking|earn|reward|dividend|interest)$/;
const MOVE_SUBTYPES = /alloc|migration|tostaking|fromstaking|tospot|fromspot/i;
const QUOTE = /^(CHF|EUR|USD|GBP|USDT|USDC|DAI)$/;

/**
 * Turn ledger entries into engine transactions. The ledger lists every
 * balance change (amount minus fee), so balances rebuilt from it are exact:
 *   entries sharing a refid with one asset leaving and one arriving are a
 *   trade; deposits and withdrawals are transfers; staking, Earn rewards,
 *   dividends and interest are income; moves between the spot and staking or
 *   Earn balances, margin costs and everything else change the balance
 *   without tax effect.
 */
export function ledgerToTransactions(entries) {
  const rows = entries
    .map((e) => ({ ...e, time: Math.round(Number(e.time) * 1000), symbol: krakenAsset(e.asset), change: Number(e.amount) - Number(e.fee || 0) }))
    .filter((e) => e.change)
    .sort((a, b) => a.time - b.time);
  const txs = [];
  const push = (tx) => tx && tx.attributes.transfers.length && txs.push(tx);
  const neutral = (e) => push(pseudoTx("Kraken", { id: `led-${e.id}`, time: e.time, op: "execute", category: "contract", legs: [leg(e.change > 0 ? "in" : "out", e.symbol, e.change)] }));

  const trades = new Map();
  for (const e of rows) {
    if (TRADE_TYPES.test(e.type) && e.refid) (trades.get(e.refid) ?? trades.set(e.refid, []).get(e.refid)).push(e);
    else if (e.type === "deposit") push(pseudoTx("Kraken", { id: `dep-${e.id}`, time: e.time, op: "receive", selfInitiated: false, legs: [leg("in", e.symbol, e.change)] }));
    else if (e.type === "withdrawal") push(pseudoTx("Kraken", { id: `wd-${e.id}`, time: e.time, op: "send", legs: [leg("out", e.symbol, e.change)] }));
    else if (e.change > 0 && PAYOUT_TYPES.test(e.type) && !MOVE_SUBTYPES.test(e.subtype ?? ""))
      push(pseudoTx("Kraken", { id: `led-${e.id}`, time: e.time, op: "claim", category: "income", incomeLabel: "Kraken rewards", legs: [leg("in", e.symbol, e.change)] }));
    else neutral(e);
  }
  for (const [refid, parts] of trades) {
    const net = new Map();
    for (const p of parts) net.set(p.symbol, (net.get(p.symbol) ?? 0) + p.change);
    const outs = [...net].filter(([, q]) => q < -1e-12);
    const ins = [...net].filter(([, q]) => q > 1e-12);
    if (outs.length !== 1 || ins.length !== 1) {
      parts.forEach(neutral);
      continue;
    }
    const [[outSym, outQty], [inSym, inQty]] = [outs[0], ins[0]];
    const quote = QUOTE.test(outSym) ? { symbol: outSym, amount: -outQty } : QUOTE.test(inSym) ? { symbol: inSym, amount: inQty } : null;
    push(tradeTx("Kraken", { id: `trd-${refid}`, time: Math.max(...parts.map((p) => p.time)), out: { symbol: outSym, qty: -outQty, quote }, into: { symbol: inSym, qty: inQty, quote } }));
  }
  return txs.sort((a, b) => Date.parse(a.attributes.mined_at) - Date.parse(b.attributes.mined_at));
}

/** The whole account between `since` and `until` as engine transactions, plus today's balances. */
export async function fetchKraken(client, { since, until = Date.now() }) {
  const result = { transactions: [], balances: [], errors: [], counts: {}, ledgerTypes: {} };
  let entries = [];
  try {
    entries = await client.ledgers({ since, until });
  } catch (e) {
    result.errors.push(`ledger: ${e.message}`);
  }
  for (const e of entries) {
    const k = e.subtype ? `${e.type}/${e.subtype}` : e.type;
    result.ledgerTypes[k] = (result.ledgerTypes[k] ?? 0) + 1;
  }
  result.transactions = ledgerToTransactions(entries);
  const ops = result.transactions.map((t) => t.attributes.operation_type);
  result.counts = { ledger: entries.length, trades: ops.filter((o) => o === "trade").length, payouts: ops.filter((o) => o === "claim").length };
  try {
    const held = new Map();
    for (const [code, qty] of Object.entries(await client.post("Balance"))) held.set(krakenAsset(code), (held.get(krakenAsset(code)) ?? 0) + Number(qty));
    result.balances = [...held].filter(([s, q]) => q > 0 && !FIAT.has(s)).map(([symbol, qty]) => ({ symbol, qty }));
  } catch (e) {
    result.errors.push(`balances: ${e.message}`);
  }
  return result;
}
