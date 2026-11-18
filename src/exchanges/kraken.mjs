import { parseCsv, toObjects, tradeTx } from "./common.mjs";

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
