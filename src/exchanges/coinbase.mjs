import { leg, parseCsv, pseudoTx, toObjects, tradeTx } from "./common.mjs";

const money = (s) => Number(String(s).replace(/[^0-9.\-eE]/g, "")) || 0;
const amount = (s) => Number(String(s).replace(/,/g, ""));

/** "Bought 1.5 ETH for 3,000 USDC on …", "Sold … for …", "Converted 12 USDC to 0.003 ETH". */
function parseNote(note) {
  const m = /^(Bought|Sold|Converted)\s+([\d.,]+)\s+(\S+)\s+(?:for|to)\s+([\d.,]+)\s+(\S+)/.exec(note ?? "");
  if (!m) return null;
  const a = { qty: amount(m[2]), symbol: m[3] };
  const b = { qty: amount(m[4]), symbol: m[5] };
  return m[1] === "Bought" ? { into: a, out: b } : { out: a, into: b };
}

/**
 * Coinbase "Statement – All accounts" CSV, generated with CHF as the
 * reporting currency. Every row carries its own CHF value.
 */
export function importCoinbase(csvText) {
  const rows = parseCsv(csvText.replace(/^﻿/, ""));
  const headerIndex = rows.findIndex((r) => r[0] === "ID" && r.includes("Transaction Type"));
  if (headerIndex < 0) throw new Error("Coinbase CSV: header row not found");
  const records = toObjects(rows, headerIndex);
  if (records[0] && records[0]["Price Currency"] !== "CHF") throw new Error(`Coinbase CSV must be generated in CHF, found ${records[0]["Price Currency"]}`);

  const txs = [];
  const skipped = {};
  for (const r of records) {
    const time = Date.parse(r.Timestamp.replace(" UTC", "Z").replace(" ", "T"));
    const qty = amount(r["Quantity Transacted"]);
    const subtotal = Math.abs(money(r.Subtotal));
    const total = Math.abs(money(r["Total (inclusive of fees and/or spread)"]));
    const type = r["Transaction Type"];
    const base = { id: r.ID, time };
    let tx = null;

    if (/^(Advanced Trade (Buy|Sell)|Buy|Sell|Convert)$/.test(type)) {
      const t = parseNote(r.Notes);
      if (t) {
        const rowIsOut = t.out.symbol.toUpperCase() === r.Asset.toUpperCase();
        tx = tradeTx("Coinbase", { ...base, out: { ...t.out, value: rowIsOut ? subtotal : total }, into: { ...t.into, value: rowIsOut ? total : subtotal } });
      }
    } else if (/^(Staking Income|Reward Income|Learning Reward|Inflation Reward)$/.test(type)) {
      tx = pseudoTx("Coinbase", { ...base, op: "claim", category: "income", incomeLabel: "Coinbase rewards", legs: [leg("in", r.Asset, qty, { value: subtotal })] });
    } else if (type === "Receive") {
      tx = pseudoTx("Coinbase", { ...base, op: "receive", selfInitiated: false, legs: [leg("in", r.Asset, qty, { value: subtotal, sender: r["Sender Address"] || "external" })] });
    } else if (type === "Send") {
      tx = pseudoTx("Coinbase", { ...base, op: "send", legs: [leg("out", r.Asset, qty, { value: subtotal, recipient: r["Recipient Address"] || "external" })] });
    } else if (qty) {
      // wraps, unwraps, ETH2 migration, transfers from Coinbase Pro: balance moves, nothing realised
      tx = pseudoTx("Coinbase", { ...base, op: "execute", category: "contract", legs: [leg(qty > 0 ? "in" : "out", r.Asset, qty, { value: subtotal })] });
    }
    if (tx && tx.attributes.transfers.length) txs.push(tx);
    else skipped[type] = (skipped[type] ?? 0) + 1;
  }
  return { transactions: txs, skipped };
}
