import { CATEGORY } from "./engine.mjs";
import { esc, fmtCHF, fmtDate, fmtQty, isoDate, shortHash, sum, toCsv } from "./util.mjs";

const STYLE = `
:root{--bg:#fbfaf7;--card:#fff;--ink:#1c1b19;--muted:#6b6862;--line:#e4e1da;--accent:#b3261e;--ok:#1e6b3a;--warn:#9a5b00;--chip:#f1eee7}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--card:#1f1e1c;--ink:#edebe6;--muted:#a09c94;--line:#34322e;--accent:#ff8a80;--ok:#7bd69a;--warn:#f0b860;--chip:#2a2926}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif}
main{max-width:1080px;margin:0 auto;padding:40px 20px 80px}
header{border-bottom:2px solid var(--ink);padding-bottom:18px;margin-bottom:28px}
h1{font-size:28px;line-height:1.15;margin:0 0 6px;letter-spacing:-.01em}
h2{font-size:18px;margin:44px 0 4px}
h2 small{font-weight:400;color:var(--muted);font-size:13px;margin-left:6px}
p.lead{color:var(--muted);margin:0 0 14px;max-width:75ch}
.meta{color:var(--muted);font-size:13px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin:20px 0}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px 16px}
.kpi b{display:block;font-size:22px;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.kpi span{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.05em}
.kpi em{display:block;font-style:normal;color:var(--muted);font-size:12px;margin-top:4px}
.wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{padding:7px 10px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);white-space:nowrap}
tr:last-child td{border-bottom:0}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
tfoot td{font-weight:600;border-top:2px solid var(--ink)}
code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--muted)}
.chip{display:inline-block;background:var(--chip);border-radius:99px;padding:1px 9px;font-size:12px;white-space:nowrap}
.met,.notmet,.unknown{white-space:nowrap}.met{color:var(--ok)}.notmet{color:var(--accent)}.unknown{color:var(--warn)}
.note{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--warn);border-radius:6px;padding:12px 14px;margin:14px 0;max-width:85ch}
.note.bad{border-left-color:var(--accent)}
ul{padding-left:18px;max-width:85ch}
.empty{padding:14px;color:var(--muted)}
@media print{body{background:#fff}main{max-width:none;padding:0}.wrap{border:0;overflow:visible}h2{break-after:avoid}tr{break-inside:avoid}}
`;

const table = (cols, rows, foot) =>
  rows.length
    ? `<div class="wrap"><table><thead><tr>${cols.map((c) => `<th class="${c.n ? "n" : ""}">${esc(c.h)}</th>`).join("")}</tr></thead><tbody>${rows
        .map((r) => `<tr>${cols.map((c) => `<td class="${c.n ? "n" : ""}">${c.f(r)}</td>`).join("")}</tr>`)
        .join("")}</tbody>${foot ? `<tfoot><tr>${foot.map((f, i) => `<td class="${cols[i].n ? "n" : ""}">${f}</td>`).join("")}</tr></tfoot>` : ""}</table></div>`
    : `<div class="wrap"><div class="empty">Nothing to report.</div></div>`;

const hash = (r) => `<code title="${esc(r.hash)}">${esc(shortHash(r.hash))}</code>`;

export function buildHtml(d) {
  const { year, cfg, result, valued, indicators, wallets } = d;
  const wealth = sum(valued, (h) => h.value);
  const estimated = valued.filter((h) => h.estimated);
  const chartClose = wallets.every((w) => w.closingValue == null) ? null : sum(wallets, (w) => w.closingValue?.value);
  const bigReview = result.review.filter((r) => (r.value ?? Infinity) >= d.reviewThreshold).sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const gainsBySymbol = Object.values(
    result.realized.reduce((m, r) => {
      const g = (m[r.symbol] ??= { symbol: r.symbol, n: 0, proceeds: 0, cost: 0, gain: 0, incomplete: 0 });
      g.n++;
      g.proceeds += r.proceeds ?? 0;
      if (r.gain != null) {
        g.cost += r.cost;
        g.gain += r.gain;
      } else g.incomplete++;
      return m;
    }, {}),
  ).sort((a, b) => Math.abs(b.gain) - Math.abs(a.gain));
  const failedWallets = wallets.filter((w) => w.errors.length);

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crypto tax report ${year} — Switzerland</title><style>${STYLE}</style></head><body><main>
<header>
  <h1>Crypto tax report ${year}${d.provisional ? " (provisional)" : ""}</h1>
  <div class="meta">Switzerland${cfg.canton ? ` · Canton ${esc(cfg.canton)}` : ""} · private assets (Privatvermögen) · ${wallets.length} self-custody wallets · all amounts in CHF · generated ${fmtDate(d.generatedAt)}${d.demo ? " · <b>DEMO DATA</b>" : ""}</div>
</header>

<p class="lead">Figures to carry into the tax return: the year-end value goes into the securities schedule (Wertschriftenverzeichnis) for wealth tax, and rewards go in as income from movable assets. Swap gains are shown for information: they are tax-free for private investors.</p>

<div class="kpis">
  <div class="kpi"><span>Taxable wealth, 31.12.${year}</span><b>${fmtCHF(wealth)}</b><em>${valued.length} assets${estimated.length ? ` · ${estimated.length} estimated` : ""}</em></div>
  <div class="kpi"><span>Taxable income ${year}</span><b>${fmtCHF(result.incomeTotal)}</b><em>${Object.entries(result.incomeByBasis).map(([k, v]) => `${esc(k)} ${fmtCHF(v, 0)}`).join(" · ") || "none found"}</em></div>
  <div class="kpi"><span>Realised gains (tax-free)</span><b>${fmtCHF(result.realizedTotal)}</b><em>${result.trading.trades} swaps · FIFO${result.realizedIncomplete ? ` · ${result.realizedIncomplete} without full cost basis` : ""}</em></div>
  <div class="kpi"><span>Network fees paid</span><b>${fmtCHF(result.fees.year)}</b><em>${result.fees.count} transactions · not deductible</em></div>
</div>

${failedWallets.length ? `<div class="note bad"><b>Incomplete data.</b> ${failedWallets.length} wallet(s) could not be fully loaded — see “Coverage”. Totals above exclude the missing parts.</div>` : ""}
${d.provisional ? `<div class="note">The tax year has not ended. Balances and prices are as of today and will change.</div>` : ""}

<h2>1. Wealth tax <small>Wertschriftenverzeichnis · balances on 31.12.${year}</small></h2>
<p class="lead">Balances are rebuilt from each wallet's full transaction history. Prices are Zerion market prices in CHF at year end. Where the ESTV publishes an official year-end rate (Kursliste: BTC, ETH and other large assets), that rate takes precedence — enter it under <code>overrides.prices</code> and re-run.</p>
${table(
  [
    { h: "Asset", f: (h) => `<b>${esc(h.symbol)}</b> <span class="meta">${esc(h.name)}</span>` },
    { h: "Quantity", n: 1, f: (h) => fmtQty(h.qty) + (h.depositedQty > 0 ? `<br><span class="meta">${fmtQty(h.depositedQty)} in DeFi</span>` : "") },
    { h: "Price CHF", n: 1, f: (h) => fmtCHF(h.price, h.price != null && h.price < 1 ? 6 : 2) },
    { h: "Value CHF", n: 1, f: (h) => fmtCHF(h.value) },
    { h: "Price source", f: (h) => `<span class="${h.estimated ? "unknown" : ""}">${esc(h.source)}</span>` },
    { h: "Held in", f: (h) => h.byWallet.map(([w]) => `<span class="chip">${esc(d.labelOf(w))}</span>`).join(" ") },
  ],
  valued.filter((h) => (h.value ?? Infinity) >= 0.01),
  ["Total", "", "", fmtCHF(wealth), "", ""],
)}
${
  chartClose != null
    ? `<p class="meta">Cross-check: Zerion's own wallet value charts sum to CHF ${fmtCHF(chartClose)} at year end (difference ${fmtCHF(wealth - chartClose)}). Compare per wallet under “Coverage”. Gaps come from chains the chart does not cover, open loans (the chart nets them off, this table does not), unpriced receipt tokens and NFTs.</p>`
    : ""
}

${
  d.debts?.length
    ? `<h3 style="margin:22px 0 6px">Debts on 31.12.${year} <small style="font-weight:400;color:var(--muted)">Schuldenverzeichnis</small></h3>
<p class="lead">Loans still open on lending protocols, from debt tokens received minus debt tokens burned, at the borrowed asset's year-end price. Debts are deductible from taxable wealth and the interest paid is deductible from income. Accrued interest is not included, so the true balance is slightly higher; check it against the protocol.</p>
${table(
  [
    { h: "Debt token", f: (x) => `<b>${esc(x.symbol)}</b>` },
    { h: "Borrowed asset", f: (x) => esc(x.underlying) },
    { h: "Amount owed", n: 1, f: (x) => fmtQty(x.qty) },
    { h: "Price CHF", n: 1, f: (x) => fmtCHF(x.price) },
    { h: "Debt CHF", n: 1, f: (x) => fmtCHF(x.value) },
    { h: "Wallet", f: (x) => x.byWallet.map(([w]) => `<span class="chip">${esc(d.labelOf(w))}</span>`).join(" ") },
  ],
  d.debts,
  ["Total", "", "", "", fmtCHF(sum(d.debts, (x) => x.value)), ""],
)}`
    : ""
}

<h2>2. Income tax <small>rewards and airdrops received in ${year}</small></h2>
<p class="lead">Rewards and airdrops valued in CHF at the moment of receipt; declare the total as income from movable assets (Ertrag aus beweglichem Vermögen). “Probable” rows are transactions your wallet sent that returned tokens and took nothing: usually a claim, sometimes a withdrawal Zerion did not decode. Mark any that are not income as <code>not_income</code> under <code>overrides.transactions</code>.</p>
${cfg.incomeRules?.length ? `<div class="note">Rows labelled ${cfg.incomeRules.map((r) => `“${esc(r.label ?? "rule")}”`).join(", ")} come from a standing rule in the config. Token compensation from employment is normally declared through the salary certificate (Lohnausweis): check what your employer reported, and at which date and value, so it is not taxed twice.</div>` : ""}
${table(
  [
    { h: "Date", f: (r) => fmtDate(r.time) },
    { h: "Wallet", f: (r) => esc(r.wallet) },
    { h: "Chain", f: (r) => esc(r.chain) },
    { h: "Source", f: (r) => esc(r.app || "—") },
    { h: "Asset", f: (r) => esc(r.symbol) },
    { h: "Quantity", n: 1, f: (r) => fmtQty(r.qty) },
    { h: "Value CHF", n: 1, f: (r) => (r.unpriced ? `<span class="unknown">no price</span>` : fmtCHF(r.value) + (r.priceFixed ? ` <span class="unknown" title="Zerion's price was an outlier; nearest sane price used">*</span>` : "")) },
    { h: "Basis", f: (r) => `<span class="${r.basis === "probable" ? "unknown" : "met"}">${esc(r.basis)}</span>` },
    { h: "Tx", f: hash },
  ],
  [...result.income].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)),
  ["Total", "", "", "", "", "", fmtCHF(result.incomeTotal), "", ""],
)}

<h2>3. Capital gains <small>information only</small></h2>
<p class="lead">Gains and losses realised by swapping one asset for another, FIFO cost basis in CHF pooled across all wallets. Tax-free for private investors and losses are not deductible (Art. 16 para. 3 DBG); they become relevant only if the tax office classifies you as a professional trader (section 4).</p>
${table(
  [
    { h: "Asset sold", f: (g) => `<b>${esc(g.symbol)}</b>` },
    { h: "Disposals", n: 1, f: (g) => g.n },
    { h: "Proceeds CHF", n: 1, f: (g) => fmtCHF(g.proceeds) },
    { h: "Cost basis CHF", n: 1, f: (g) => fmtCHF(g.cost) },
    { h: "Gain / loss CHF", n: 1, f: (g) => fmtCHF(g.gain) },
    { h: "Note", f: (g) => (g.incomplete ? `<span class="unknown">${g.incomplete} without full cost basis</span>` : "") },
  ],
  gainsBySymbol,
  ["Total", result.realized.length, fmtCHF(sum(gainsBySymbol, (g) => g.proceeds)), fmtCHF(sum(gainsBySymbol, (g) => g.cost)), fmtCHF(result.realizedTotal), ""],
)}

<h2>4. Private investor or professional trader? <small>ESTV Kreisschreiben Nr. 36</small></h2>
<p class="lead">If all five criteria are met, the tax office treats your activity as private wealth management and gains stay tax-free. Missing one does not make you a trader by itself — it means the overall circumstances are assessed. These are indicators computed from on-chain data, not a ruling.</p>
${table(
  [
    { h: "Criterion", f: (i) => esc(i.criterion) },
    { h: "Status", f: (i) => `<b class="${i.status.replace(" ", "")}">${esc(i.status)}</b>` },
    { h: "Basis", f: (i) => esc(i.detail) },
  ],
  indicators,
)}

<h2>5. Items to review <small>transfers to or from addresses outside your wallets, ≥ CHF ${d.reviewThreshold}</small></h2>
<p class="lead">The chain cannot tell what these were. Receipts may be exchange withdrawals or purchases (not income), or salary, payments and airdrops sent to you (income). Outgoing transfers may be exchange deposits, payments, or gifts (gift tax is cantonal). Reclassify any of them under <code>overrides.transactions</code> by transaction hash: <code>income</code>, <code>not_income</code>, <code>internal</code>, <code>gift</code> or <code>ignore</code>.</p>
${table(
  [
    { h: "Date", f: (r) => fmtDate(r.time) },
    { h: "Wallet", f: (r) => esc(r.wallet) },
    { h: "Chain", f: (r) => esc(r.chain) },
    { h: "Type", f: (r) => esc(CATEGORY[r.category]) },
    { h: "Assets", f: (r) => esc(r.assets) },
    { h: "Value CHF", n: 1, f: (r) => fmtCHF(r.value) },
    { h: "Counterparty", f: (r) => `<code title="${esc(r.counterparty)}">${esc(shortHash(r.counterparty))}</code>` },
    { h: "Tx", f: hash },
  ],
  bigReview.slice(0, 200),
)}
${bigReview.length > 200 ? `<p class="meta">Showing the 200 largest of ${bigReview.length}; the full list is in review.csv.</p>` : ""}
${
  result.validatorDeposits.length && result.validatorsResolved
    ? `<div class="note"><b>ETH validator staking.</b> ${cfg.validators.map((v) => `${esc(v.label)}: active ${esc(v.activeFrom)} to ${esc(v.activeTo ?? "today")}, ${fmtQty(v.rewardsEth)} ETH consensus rewards in total`).join("; ")}. Exit dates and reward totals come from a beacon chain explorer and are entered in the config. Staked ETH is counted as wealth while a validator is active. Rewards are spread evenly over the active period and valued at the median ETH price of that part of the year, so the income rows marked “validator rewards (est.)” are estimates; execution-layer tips from block proposals are not included.</div>`
    : result.validatorDeposits.length
    ? `<div class="note bad"><b>ETH validator staking — confirm.</b> ${result.validatorDeposits.map((v) => `${fmtQty(v.qty)} ETH sent to the beacon chain deposit contract on ${fmtDate(v.time)} from ${esc(v.wallet)}`).join("; ")}. Validator exits and rewards are credited without a transaction, so they are invisible here. Section 1 counts the deposited ETH, less any ETH the wallet later spent beyond what its history explains, as still yours (“in DeFi”). Confirm whether each validator is still active or where the ETH went, and add the consensus rewards (taxable income) from a validator explorer.</div>`
    : ""
}
${
  estimated.length || result.anomalies.length || result.priceFixes.length
    ? `<div class="note"><b>Data quality.</b><ul>
${result.priceFixes.length ? `<li>${result.priceFixes.length} transfer(s) had a Zerion price more than 25× off that token's other prices and were revalued at the nearest sane price: ${result.priceFixes.slice(0, 8).map((f) => `${fmtQty(f.qty)} ${esc(f.symbol)} on ${fmtDate(f.time)} (CHF ${fmtCHF(f.zerionPrice, 4)} → ${fmtCHF(f.usedPrice, 4)})`).join("; ")}${result.priceFixes.length > 8 ? "…" : ""}. Check these against a market source.</li>` : ""}
${estimated.length ? `<li>${estimated.length} holding(s) have no reliable year-end price: ${estimated.slice(0, 12).map((h) => esc(h.symbol)).join(", ")}${estimated.length > 12 ? "…" : ""}.</li>` : ""}
${result.anomalies.length ? `<li>${result.anomalies.length} balance(s) came out negative and were counted as zero (${[...new Set(result.anomalies.map((a) => esc(a.symbol)))].slice(0, 12).join(", ")}). Typical causes: rebasing tokens, or history on a chain Zerion does not index.</li>` : ""}
</ul></div>`
    : ""
}

<h2>6. Coverage</h2>
${table(
  [
    { h: "Wallet", f: (w) => `<b>${esc(w.wallet.label)}</b><br><code>${esc(w.wallet.address)}</code>` },
    { h: `Tx in ${year}`, n: 1, f: (w) => w.yearTxCount },
    { h: "Tx total", n: 1, f: (w) => w.transactions.length },
    { h: "Zerion chart 1.1.", n: 1, f: (w) => fmtCHF(w.openingValue?.value) },
    { h: "Zerion chart 31.12.", n: 1, f: (w) => fmtCHF(w.closingValue?.value) },
    { h: "Rebuilt 31.12.", n: 1, f: (w) => fmtCHF(w.rebuiltValue) },
    { h: "Status", f: (w) => (w.errors.length ? `<span class="notmet">${w.errors.map(esc).join("<br>")}</span>` : `<span class="met">loaded</span>`) },
  ],
  wallets,
)}
${
  cfg.notCovered?.length
    ? `<div class="note bad"><b>Not included in this report — declare separately.</b><ul>${cfg.notCovered.map((n) => `<li><b>${esc(n.label)}</b>: ${esc(n.reason)}</li>`).join("")}</ul></div>`
    : ""
}

<h2>7. Method and limits</h2>
<ul>
  <li><b>Source.</b> Zerion API: decoded transactions with CHF values at transaction time, CHF price charts, wallet value charts. Transactions Zerion flags as spam are excluded.</li>
  <li><b>Tax year.</b> 1 January to 31 December ${year}, Europe/Zurich time.</li>
  <li><b>Own transfers.</b> Movements between the listed wallets, and bridge transfers matched by asset, amount and time, are neutral.</li>
  <li><b>Income not visible on-chain.</b> Rewards that accrue inside a token without a claim — rebasing tokens such as stETH or Aave aTokens, and value-accruing tokens such as wstETH, rETH or vault shares — produce no transaction and are not in section 2. Estimate them from the protocol's statements.</li>
  <li><b>DeFi positions.</b> Deposits and withdrawals are treated as neutral. Where a deposit returns a receipt token, that token is valued at year end; where it does not, the deposited amount is carried at the underlying asset's price (“in DeFi”) until a matching withdrawal, without accrued interest. Open loans reduce taxable wealth and loan interest is deductible, but neither can be rebuilt historically from this data — add them by hand.</li>
  <li><b>NFTs</b> are taxable wealth at market value but are not valued here.</li>
  <li><b>Cost basis</b> for received tokens is the CHF market value on receipt; airdrops sent from a normal address therefore look like purchases at market price.</li>
</ul>
<div class="note">This report organises on-chain data according to published Swiss federal practice (DBG, ESTV working paper on cryptocurrencies, Kreisschreiben Nr. 36). It is not tax advice. Cantonal practice differs in places; confirm the treatment of your case with your tax office or a Swiss tax advisor before filing.</div>
</main></body></html>`;
}

export function buildCsvs(d) {
  const { result, valued } = d;
  return {
    "holdings.csv": toCsv(
      valued.map((h) => ({ ...h, wallets: h.byWallet.map(([w, q]) => `${d.labelOf(w)}=${q}`).join(" | ") })),
      ["symbol", "name", "fid", "qty", "price", "value", "source", "estimated", "costBasis", "wallets"],
    ),
    "income.csv": toCsv(
      result.income.map((r) => ({ ...r, date: isoDate(r.time) })),
      ["date", "wallet", "chain", "app", "symbol", "qty", "value", "basis", "unpriced", "priceFixed", "hash"],
    ),
    "realized-gains.csv": toCsv(
      result.realized.map((r) => ({ ...r, date: isoDate(r.time) })),
      ["date", "wallet", "chain", "app", "symbol", "qty", "proceeds", "cost", "gain", "shortShare", "incompleteBasis", "hash"],
    ),
    "review.csv": toCsv(
      result.review.map((r) => ({ ...r, date: isoDate(r.time), type: CATEGORY[r.category] })),
      ["date", "wallet", "chain", "type", "assets", "value", "counterparty", "app", "hash"],
    ),
    "transactions.csv": toCsv(
      result.yearTxs.map((tx) => ({
        date: isoDate(tx.time),
        wallet: tx.walletLabel,
        chain: tx.chain,
        operation: tx.op,
        category: CATEGORY[tx.category] ?? tx.category,
        app: tx.app,
        out: tx.transfers.filter((t) => t.dir === "out").map((t) => `${t.qty} ${t.symbol}`).join(" + "),
        outValue: sum(tx.transfers.filter((t) => t.dir === "out"), (t) => t.value),
        in: tx.transfers.filter((t) => t.dir === "in").map((t) => `${t.qty} ${t.symbol}`).join(" + "),
        inValue: sum(tx.transfers.filter((t) => t.dir === "in"), (t) => t.value),
        fee: tx.fee ? `${tx.fee.qty} ${tx.fee.symbol}` : "",
        feeValue: tx.fee?.value ?? "",
        hash: tx.hash,
      })),
      ["date", "wallet", "chain", "operation", "category", "app", "out", "outValue", "in", "inValue", "fee", "feeValue", "hash"],
    ),
  };
}
