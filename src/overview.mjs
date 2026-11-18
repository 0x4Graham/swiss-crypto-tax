import { CATEGORY } from "./engine.mjs";
import { esc, fmtCHF, fmtDate, fmtQty, sum } from "./util.mjs";

/* Layout: one ledger-style page. Three tax years side by side in a single
   comparison table up top, open questions next, then one section per year. */
const STYLE = `
:root{
  --bg:#f5f7f6; --surface:#ffffff; --ink:#15201d; --muted:#5d6b66; --line:#d9e0dd;
  --accent:#0f5c4d; --accent-soft:#d6e8e2; --hold:#b7c4bf;
  --good:#1f7a4a; --warn:#9a6200; --bad:#b3321f; --warn-bg:#fbf3df; --bad-bg:#fbe9e5;
  --sans:"IBM Plex Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
  --mono:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
  --bg:#101614; --surface:#18201d; --ink:#e6ecea; --muted:#96a39e; --line:#2b3632;
  --accent:#5fc7ae; --accent-soft:#1d3a33; --hold:#44524d;
  --good:#6fd39a; --warn:#e9b65a; --bad:#f08a78; --warn-bg:#2c2616; --bad-bg:#30201c; color-scheme:dark}}
:root[data-theme="dark"]{
  --bg:#101614; --surface:#18201d; --ink:#e6ecea; --muted:#96a39e; --line:#2b3632;
  --accent:#5fc7ae; --accent-soft:#1d3a33; --hold:#44524d;
  --good:#6fd39a; --warn:#e9b65a; --bad:#f08a78; --warn-bg:#2c2616; --bad-bg:#30201c; color-scheme:dark}
*{box-sizing:border-box}
body{background:var(--bg);color:var(--ink);font:15px/1.55 var(--sans)}
.page{max-width:1040px;margin:0 auto;padding-block:36px 72px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));display:flex;flex-direction:column;gap:40px}
header h1{font-size:clamp(26px,4vw,34px);line-height:1.1;margin:0 0 8px;font-weight:600;letter-spacing:-.015em;text-wrap:balance}
header p{margin:0;color:var(--muted);max-width:68ch}
.eyebrow{font:500 12px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--accent);margin-bottom:12px}
section{display:flex;flex-direction:column;gap:14px;min-width:0}
h2{font-size:20px;font-weight:600;margin:0;letter-spacing:-.01em;text-wrap:balance}
h3{font-size:13px;font-weight:600;margin:0;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
p{margin:0;max-width:72ch}
.muted{color:var(--muted)}
.scroll{overflow-x:auto;background:var(--surface);border:1px solid var(--line);border-radius:6px}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child>td{border-bottom:0}
thead th{font:500 12px/1.2 var(--mono);letter-spacing:.04em;color:var(--muted);white-space:nowrap}
.n{text-align:right;font-family:var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.compare td:first-child{min-width:210px}
.compare .sub td{color:var(--muted);font-size:13px;padding-top:2px;border-bottom:0}
.compare .sub td:first-child{padding-left:26px}
.compare tr.head td{font-weight:600;border-bottom:0;padding-bottom:2px}
.compare tr.rule td{border-top:1px solid var(--line)}
.big{font-size:17px;font-weight:600}
.bars{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:16px;display:flex;flex-direction:column;gap:12px;min-width:0}
.bar-row{display:grid;grid-template-columns:44px 1fr auto;gap:10px;align-items:center;font-size:13px}
.bar-row .n{font-size:13px}
.track{display:flex;height:14px;min-width:0}
.seg{height:100%}.seg.a{background:var(--accent)}.seg.b{background:var(--hold)}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--muted)}
.legend i{display:inline-block;width:10px;height:10px;margin-right:6px;vertical-align:-1px}
.pill{display:inline-block;font:500 12px/1 var(--mono);padding:4px 8px;border-radius:3px;white-space:nowrap}
.pill.met{color:var(--good);background:var(--accent-soft)}
.pill.notmet{color:var(--bad);background:var(--bad-bg)}
.pill.unknown{color:var(--warn);background:var(--warn-bg)}
.asks{display:flex;flex-direction:column;gap:10px;margin:0;padding:0;list-style:none}
.asks li{background:var(--surface);border:1px solid var(--line);border-left:3px solid var(--warn);border-radius:4px;padding:12px 14px}
.asks li.bad{border-left-color:var(--bad)}
.asks li.done{border-left-color:var(--good)}
.asks b{display:block;margin-bottom:2px}
.asks span{color:var(--muted)}
.year{border-top:2px solid var(--ink);padding-top:22px;gap:18px}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px}
.cols>div{display:flex;flex-direction:column;gap:8px;min-width:0}
a{color:var(--accent)}
code{font:12px var(--mono)}
details{background:var(--surface);border:1px solid var(--line);border-radius:6px}
details>summary{cursor:pointer;padding:11px 14px;font-weight:500}
details>.scroll{border:0;border-top:1px solid var(--line);border-radius:0 0 6px 6px}
details td,details th{font-size:13px;padding:7px 10px}
.fine{font-size:13px;color:var(--muted)}
.fine li{margin-bottom:4px}
ul.fine{padding-left:18px;margin:0;max-width:78ch}
`;

const EXPLORER = {
  ethereum: "etherscan.io",
  base: "basescan.org",
  arbitrum: "arbiscan.io",
  optimism: "optimistic.etherscan.io",
  polygon: "polygonscan.com",
  xdai: "gnosisscan.io",
  scroll: "scrollscan.com",
  linea: "lineascan.build",
  avalanche: "snowtrace.io",
  "binance-smart-chain": "bscscan.com",
  "zksync-era": "explorer.zksync.io",
  berachain: "berascan.com",
  solana: "solscan.io",
};
const short = (h) => (h.length > 20 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h);
const link = (chain, kind, id) => {
  const host = EXPLORER[chain];
  if (!host || !id || id.includes(":") || id === "external") return `<code>${esc(short(id ?? ""))}</code>`;
  const path = kind === "tx" ? "tx" : chain === "solana" ? "account" : "address";
  return `<a href="https://${host}/${path}/${esc(id)}" target="_blank" rel="noopener"><code>${esc(short(id))}</code></a>`;
};
const kindOf = (c) => (c === "send_external" ? "Sent" : c === "receive_self" ? "Received (own tx)" : c === "prediction_market" ? "Prediction market" : "Received");

const chf0 = (n) => fmtCHF(n, 0);
const pct = (x) => `${(x * 100).toFixed(0)}%`;
const table = (head, rows, cls = "") =>
  `<div class="scroll"><table class="${cls}"><thead><tr>${head.map((h) => `<th class="${h.n ? "n" : ""}">${esc(h.h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const tr = (cells, cls = "") => `<tr class="${cls}">${cells.map((c, i) => `<td class="${i ? "n" : ""}">${c}</td>`).join("")}</tr>`;
const pill = (s) => `<span class="pill ${s.replace(" ", "")}">${esc(s)}</span>`;

function bars(title, note, rows, legend) {
  const max = Math.max(...rows.map((r) => r.a + r.b), 1);
  return `<div class="card"><h3>${esc(title)}</h3>${rows
    .map(
      (r) =>
        `<div class="bar-row"><span class="n">${r.year}</span><div class="track"><div class="seg a" style="width:${((r.a / max) * 100).toFixed(2)}%"></div><div class="seg b" style="width:${((r.b / max) * 100).toFixed(2)}%"></div></div><span class="n">${chf0(r.a + r.b)}</span></div>`,
    )
    .join("")}<div class="legend">${legend.map(([c, l]) => `<span><i class="seg ${c}"></i>${esc(l)}</span>`).join("")}</div>${note ? `<p class="fine">${esc(note)}</p>` : ""}</div>`;
}

function counterparties(s) {
  const m = new Map();
  for (const r of s.review) {
    const key = r.counterparty || "unknown";
    const c = m.get(key) ?? m.set(key, { address: key, chain: r.chain, chains: new Set(), wallets: new Set(), n: 0, in: 0, out: 0 }).get(key);
    c.n++;
    c.chains.add(r.chain);
    c.wallets.add(r.wallet);
    c[r.category === "send_external" ? "out" : "in"] += r.value ?? 0;
  }
  return [...m.values()].sort((a, b) => b.in + b.out - (a.in + a.out));
}

export function buildOverviewHtml({ summaries: S, cfg, generatedAt, walletCount, exchanges = [] }) {
  const years = S.map((s) => s.taxYear);
  const span = `${years[0]}–${years.at(-1)}`;
  const ruleLabels = (cfg.incomeRules ?? []).map((r) => r.label ?? "rule");
  const ruled = (s) => sum(ruleLabels, (l) => s.incomeByBasis[l] ?? 0);
  const other = (s) => s.incomeCHF - ruled(s) - (s.incomeByBasis["validator rewards (est.)"] ?? 0);
  const row = (label, f, cls) => tr([label, ...S.map(f)], cls);
  const anyStake = S.some((s) => s.validatorDeposits?.length);
  const validators = S.at(-1).validators ?? [];
  const resolved = validators.length > 0;
  const stakeLabel = resolved ? "ETH validator stake" : "ETH validator stake, to confirm";
  const VAL = "validator rewards (est.)";
  const staking = (s) => s.incomeByBasis[VAL] ?? 0;
  const deposits = S.at(-1).validatorDeposits ?? [];
  const errored = S.at(-1).walletsWithErrors ?? [];

  const compare = table(
    [{ h: "CHF" }, ...years.map((y) => ({ h: String(y), n: 1 }))],
    [
      row("Taxable wealth, 31 December", (s) => `<span class="big">${chf0(s.wealthCHF)}</span>`, "head"),
      ...(anyStake
        ? [
            row("in wallets and DeFi tokens", (s) => chf0(s.wealthCHF - s.inDefiCHF), "sub"),
            row(stakeLabel, (s) => `${chf0(s.inDefiCHF)}`, "sub"),
          ]
        : []),
      ...(S.some((s) => s.debtsCHF > 0) ? [row("Open DeFi loans to deduct, 31 December", (s) => chf0(s.debtsCHF), "rule")] : []),
      row("Taxable income", (s) => `<span class="big">${chf0(s.incomeCHF)}</span>`, "head rule"),
      ...(ruleLabels.length ? [row(esc(ruleLabels.join(", ")), (s) => chf0(ruled(s)), "sub")] : []),
      ...(S.some((s) => staking(s) > 0) ? [row("validator rewards, estimated", (s) => chf0(staking(s)), "sub")] : []),
      row("probable rewards and airdrops", (s) => chf0(other(s)), "sub"),
      row("Realised swap gains (tax-free if private)", (s) => chf0(s.realizedGainsCHF), "rule"),
      row("Swap turnover", (s) => chf0(s.turnoverCHF)),
      row("Turnover ÷ opening portfolio value", (s) => (s.openingValueCHF > 0 ? `${(s.turnoverCHF / s.openingValueCHF).toFixed(1)}×` : "—")),
      row("Sold within 6 months of buying", (s) => pct(s.shortHoldingShare)),
      row("Network fees", (s) => chf0(s.feesCHF)),
      row("Transactions in year", (s) => s.transactions.toLocaleString("de-CH")),
      row("External transfers still to classify", (s) => `${s.reviewItems} · ${chf0(s.reviewValueCHF)}`),
    ],
    "compare",
  );

  const criteria = S[0].traderIndicators.map((c) => c.criterion);
  const trader = table(
    [{ h: "Safe-harbour criterion" }, ...years.map((y) => ({ h: String(y), n: 1 }))],
    criteria.map((c, i) => tr([esc(c), ...S.map((s) => pill(s.traderIndicators[i].status))])),
  );

  const asks = [
    anyStake && resolved && {
      t: "Validator rewards are estimates",
      d: `${validators.map((v) => `${v.label} ran from ${v.activeFrom} to ${v.activeTo ?? "today"} and earned ${fmtQty(v.rewardsEth)} ETH in consensus rewards`).join("; ")} (beacon chain explorer). The rewards are spread evenly over each active period and valued at that period's median ETH price. For a filing figure, use the explorer's income report with daily prices. Tips from the blocks a validator proposed are not included.`,
    },
    anyStake && !resolved && {
      bad: true,
      t: "Are your ETH validators still running?",
      d: `${deposits.map((v) => `${fmtQty(v.qty)} ETH went to the beacon chain deposit contract on ${fmtDate(v.time)}`).join(", and ")}. Exits and rewards arrive without a transaction, so I cannot see them. The wealth figures assume the ETH is still yours (${S.map((s) => `${s.taxYear}: CHF ${chf0(s.inDefiCHF)}`).join(", ")}). If a validator exited to an address that is not in the wallet list, tell me which. Consensus rewards are taxable income and are not in the income figures.`,
    },
    ruleLabels.length && cfg.incomeRules.every((r) => r.onSalaryCertificate === false) && {
      done: true,
      t: `“${ruleLabels.join(", ")}” is declared here, not through the salary certificate`,
      d: `You confirmed these tokens are not on your Lohnausweis, so they are declared as income at the CHF value on the day each batch arrived (${S.filter((s) => ruled(s) > 0).map((s) => `${s.taxYear}: CHF ${chf0(ruled(s))}`).join(", ") || "none in these years"}). Whether this is employment income, and whether social security contributions are due on it, depends on the arrangement behind it; raise it with your tax advisor.`,
    },
    ruleLabels.length && !cfg.incomeRules.every((r) => r.onSalaryCertificate === false) && {
      t: `Is the income marked “${ruleLabels.join(", ")}” already on your salary certificate?`,
      d: `Tokens matching your income rules are counted as income at the CHF value on the day it arrived (${S.filter((s) => ruled(s) > 0).map((s) => `${s.taxYear}: CHF ${chf0(ruled(s))}`).join(", ") || "none in these years"}). Token compensation is normally reported by the employer on the Lohnausweis. If it was, use the employer's figure and do not declare it a second time.`,
    },
    cfg.taxStatus === "private" && {
      t: "Filing as a private investor, with two criteria outside the safe harbour",
      d: `You are filing as a private investor, so swap gains are treated as tax-free and are not declared as income. The safe harbour is not fully met: the 6-month holding test fails in every year, and turnover is ${S.map((s) => (s.openingValueCHF > 0 ? `${(s.turnoverCHF / s.openingValueCHF).toFixed(1)}× in ${s.taxYear}` : "")).filter(Boolean).join(", ")} against a limit of 5×. That does not make you a trader, but it is what a tax office would look at if it questioned the status, so keep the realised-gains files with your records.`,
    },
    cfg.taxStatus !== "private" && {
      bad: S.some((s) => s.traderIndicators.some((c) => c.status === "not met")),
      t: "Private investor or professional trader?",
      d: `The 6-month holding test fails in every year, and turnover is ${S.map((s) => (s.openingValueCHF > 0 ? `${(s.turnoverCHF / s.openingValueCHF).toFixed(1)}× in ${s.taxYear}` : "")).filter(Boolean).join(", ")} against a limit of 5×. Stablecoin-to-stablecoin swaps count toward turnover here. If the tax office classified you as a trader, the swap gains would become taxable income. Take this to a Swiss tax advisor.`,
    },
    {
      t: "What were the large external transfers?",
      d: `${S.map((s) => `${s.reviewItems} in ${s.taxYear} (CHF ${chf0(s.reviewValueCHF)})`).join(", ")} of CHF ${cfg.reviewThresholdCHF ?? 100} or more went to or came from addresses outside your wallets. Receipts that were pay, rewards or airdrops are income and are not counted yet. Every one is listed with its transaction link under each year below.`,
    },
    cfg.notCovered?.length && {
      t: "Accounts this does not cover",
      d: `${cfg.notCovered.map((n) => n.label).join(", ")}. Their year-end balances belong in the same schedule; take them from each provider's statement.`,
    },
    errored.length && {
      t: "A wallet that could not be loaded",
      d: `${errored.map((w) => w.label).join(", ")}: Zerion does not track this address, so it contributes nothing to any figure.`,
    },
  ].filter(Boolean);

  const yearSection = (s) => `
<section class="year" id="y${s.taxYear}">
  <h2>${s.taxYear}</h2>
  <p class="muted">Wealth CHF ${chf0(s.wealthCHF)} across ${s.holdingsCount} assets · income CHF ${chf0(s.incomeCHF)} from ${s.incomeRows} receipts · ${s.swaps} swaps, ${s.realizedWithoutBasis} of them without a full cost basis.</p>
  <div class="cols">
    <div><h3>Largest holdings on 31.12.${s.taxYear}</h3>
      ${table(
        [{ h: "Asset" }, { h: "Quantity", n: 1 }, { h: "Price", n: 1 }, { h: "Value", n: 1 }],
        s.topHoldings.slice(0, 10).map((h) => tr([`<b>${esc(h.symbol)}</b>${h.estimated ? ` <span class="pill unknown">est.</span>` : ""}`, fmtQty(h.qty), fmtCHF(h.price, h.price < 1 ? 4 : 2), chf0(h.value)])),
      )}
    </div>
    <div><h3>Largest income items</h3>
      ${
        s.topIncome.length
          ? table(
              [{ h: "Date" }, { h: "Asset", n: 1 }, { h: "Basis", n: 1 }, { h: "Value", n: 1 }],
              s.topIncome.slice(0, 10).map((r) => tr([fmtDate(r.time), `${fmtQty(r.qty)} ${esc(r.symbol)}`, pill(r.basis === "probable" ? "unknown" : "met").replace(/>[^<]+</, `>${esc(r.basis)}<`), chf0(r.value)])),
            )
          : `<p class="muted">None found.</p>`
      }
    </div>
  </div>
  <div style="display:flex;flex-direction:column;gap:10px"><h3>Transfers to classify</h3>
    <details><summary>By counterparty: ${counterparties(s).length} addresses, largest first</summary>
    ${table(
      [{ h: "Counterparty" }, { h: "Chains", n: 1 }, { h: "Transfers", n: 1 }, { h: "Received", n: 1 }, { h: "Sent", n: 1 }, { h: "Your wallets", n: 1 }],
      counterparties(s).map((c) => tr([link(c.chain, "address", c.address), esc([...c.chains].join(", ")), c.n, chf0(c.in), chf0(c.out), esc([...c.wallets].join(", "))])),
    )}</details>
    <details><summary>All ${s.review.length} transfers of CHF ${cfg.reviewThresholdCHF ?? 100} or more, with transaction links</summary>
    ${table(
      [{ h: "Date" }, { h: "Wallet", n: 1 }, { h: "Chain", n: 1 }, { h: "Direction", n: 1 }, { h: "Assets", n: 1 }, { h: "Value", n: 1 }, { h: "Counterparty", n: 1 }, { h: "Transaction", n: 1 }],
      s.review.map((r) => tr([fmtDate(r.time), esc(r.wallet), esc(r.chain), kindOf(r.category), esc(r.assets), chf0(r.value), link(r.chain, "address", r.counterparty), link(r.chain, "tx", r.hash)])),
    )}</details>
  </div>
  <p class="fine">${s.estimatedPrices.length} small holdings (CHF ${chf0(s.estimatedValueCHF)} together) use their last transaction price because Zerion has no year-end price. ${s.priceFixes.length ? `${s.priceFixes.length} outlier price(s) corrected: ${s.priceFixes.map((f) => esc(f.symbol)).join(", ")}. ` : ""}${s.negativeBalances} balances came out negative and count as zero. Zerion's own wallet charts sum to CHF ${chf0(s.chartWealthCHF)} at year end; they leave out validator stakes and some chains.</p>
</section>`;

  return `<meta name="claude:viewport-fit-sides" content="cover">
<title>Crypto Tax ${span}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap">
<style>${STYLE}</style>
<div class="page">
<header>
  <div class="eyebrow">Switzerland · Privatvermögen · CHF</div>
  <h1>Crypto tax ${span}</h1>
  <p>${walletCount} self-custody wallets, rebuilt from on-chain history through the Zerion API${exchanges.length ? `, plus exchange records from ${esc(exchanges.join(", "))}` : ""}. Wealth is the 31 December value for the securities schedule (Wertschriftenverzeichnis); income is rewards, airdrops and vested tokens at their value on receipt. First pass as of ${fmtDate(generatedAt)}: the open questions below can move these figures substantially.</p>
</header>

<section>
  <h2>Three years side by side</h2>
  ${compare}
  <div class="bars">
    ${bars("Taxable wealth, 31 December", "", S.map((s) => ({ year: s.taxYear, a: s.wealthCHF - s.inDefiCHF, b: s.inDefiCHF })), [["a", "Wallets and DeFi tokens"], ["b", stakeLabel]])}
    ${bars("Taxable income", "", S.map((s) => ({ year: s.taxYear, a: ruled(s) + staking(s), b: other(s) })), [["a", [...ruleLabels, ...(S.some((s) => staking(s) > 0) ? ["validator rewards"] : [])].join(" and ") || "Confirmed"], ["b", "Probable rewards and airdrops"]])}
  </div>
</section>

<section>
  <h2>Open questions that change the numbers</h2>
  <ul class="asks">${asks.map((a) => `<li class="${a.bad ? "bad" : a.done ? "done" : ""}"><b>${esc(a.t)}</b><span>${esc(a.d)}</span></li>`).join("")}</ul>
</section>

<section>
  <h2>Private investor or professional trader</h2>
  <p class="muted">The five safe-harbour criteria of ESTV Kreisschreiben Nr. 36. Meeting all five means gains stay tax-free. Missing one does not make you a trader by itself; the tax office then looks at the whole picture. “Unknown” needs information the chain does not hold.</p>
  ${trader}
</section>

${S.map(yearSection).join("")}

<section>
  <h2>How the figures are built</h2>
  <ul class="fine">
    <li>Balances are rebuilt per wallet from every decoded transaction up to 31 December, Europe/Zurich time, then priced in CHF from Zerion's price charts. For ${years.filter((y) => y < years.at(-1)).join(" and ") || "earlier years"} the chart has one point every 4 days, so the price is the last one on or before year end.</li>
    <li>Where the ESTV publishes an official year-end rate (Kursliste), that rate takes precedence over market prices. None are entered yet.</li>
    <li>Transfers between your own wallets, matched bridge transfers and movements through known exchanges and bridges are neutral.</li>
    <li>“Probable” income is a receipt from a transaction your own wallet sent that took nothing in return and paid out something other than ETH or a stablecoin. Some of these will be withdrawals, and airdrops pushed to you by someone else are not included.</li>
    <li>Swap gains use FIFO cost in CHF pooled across wallets. They are tax-free for private investors (Art. 16 para. 3 DBG) and losses are not deductible.</li>
    <li>Not captured: rewards that accrue inside a token (wstETH, vault shares, aTokens), open loans and loan interest, NFTs.</li>
  </ul>
  <p class="fine">This organises on-chain data according to published Swiss federal practice. It is not tax advice; confirm your case with your tax office or a Swiss tax advisor before filing.</p>
</section>
</div>`;
}
