#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { demoData, demoPrices, demoWallets } from "./demo.mjs";
import { runEngine, traderIndicators } from "./engine.mjs";
import { cexAddress } from "./exchanges/common.mjs";
import { importCoinbase } from "./exchanges/coinbase.mjs";
import { fetchGate, Gate } from "./exchanges/gate.mjs";
import { fetchKraken, importKrakenTrades, Kraken } from "./exchanges/kraken.mjs";
import { fetchPriceAt, fetchWallet, fetchWalletValues } from "./fetch.mjs";
import { DISCLAIMER } from "./init.mjs";
import { buildOverviewHtml } from "./overview.mjs";
import { buildCsvs, buildHtml } from "./report.mjs";
import { fmtCHF, normAddr, sum, yearBounds } from "./util.mjs";
import { valueHoldings } from "./valuation.mjs";
import { Zerion } from "./zerion.mjs";

const { values: args } = parseArgs({
  options: {
    year: { type: "string" },
    config: { type: "string", default: "swiss-crypto-tax.config.json" },
    out: { type: "string", default: "out" },
    refresh: { type: "boolean", default: false },
    demo: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (args.help) {
  console.log(`swiss-crypto-tax — Swiss tax report for crypto wallets and exchange accounts

  swiss-crypto-tax init      Set up a config and API key in the current folder
  swiss-crypto-tax report    Fetch history and write the reports to ./out (default command)
  swiss-crypto-tax demo      Build a report from built-in sample data: no key, no network

Options for report:
  --year 2025 | --year 2023,2024,2025   Tax year(s); default: taxYears in the config
  --config <file>                       Config file (default: swiss-crypto-tax.config.json)
  --out <dir>                           Output folder (default: out)
  --refresh                             Ignore the on-disk API cache

${DISCLAIMER}`);
  process.exit(0);
}

const log = (m) => console.error(m);
const now = Date.now();

if (!args.demo && !existsSync(args.config)) throw new Error(`No ${args.config} in this folder. Run "swiss-crypto-tax init" to create one, or "swiss-crypto-tax demo" to see a sample report.`);
const cfg = args.demo
  ? { taxYear: 2025, canton: "ZG", netIncomeCHF: 120000, wallets: demoWallets, notCovered: [], overrides: {} }
  : JSON.parse(await readFile(args.config, "utf8"));
const years = (args.year ? args.year.split(",") : cfg.taxYears ?? [cfg.taxYear ?? new Date(now).getUTCFullYear() - 1])
  .map(Number)
  .sort((a, b) => a - b);
if (years.some((y) => !Number.isInteger(y) || y < 2015)) throw new Error(`Invalid tax year in: ${years}`);
if (!cfg.wallets?.length) throw new Error(`No wallets listed in ${args.config}`);
const lastEndMs = yearBounds(years.at(-1)).endMs;

// --- history: fetched once, shared by every year ---
let walletData;
let client;
if (args.demo) {
  walletData = demoData();
} else {
  if (existsSync(".env")) process.loadEnvFile(".env");
  client = new Zerion({ apiKey: process.env.ZERION_API_KEY, refresh: args.refresh, log });
  walletData = [];
  for (const [i, wallet] of cfg.wallets.entries()) {
    const w = await fetchWallet(client, wallet, { endMs: lastEndMs, now });
    log(`[${i + 1}/${cfg.wallets.length}] ${wallet.label}: ${w.transactions.length} transactions${w.errors.length ? ` · ${w.errors.join(" · ")}` : ""}`);
    walletData.push(w);
    if (w.errors.some((e) => /quota exhausted|Zerion API 401/.test(e))) throw new Error(`Stopping: ${w.errors[0]}`);
  }
}

// --- exchange accounts: statement files, the Kraken API and the Gate API ---
const ex = args.demo ? {} : cfg.exchanges ?? {};
const exchangeWallet = (label, extra = {}) => ({ wallet: { label, address: cexAddress(label), exchange: true, ...extra }, transactions: [], positions: [], errors: [] });
const addExchange = async (label, extra, load) => {
  const w = exchangeWallet(label, extra);
  try {
    Object.assign(w, await load());
  } catch (e) {
    w.errors.push(e.message);
  }
  log(`${label}: ${w.transactions.length} records${w.errors?.length ? ` · ${w.errors.join(" · ")}` : ""}`);
  walletData.push({ positions: [], errors: [], ...w });
};
if (ex.coinbase?.file) await addExchange("Coinbase", {}, async () => ({ transactions: importCoinbase(await readFile(ex.coinbase.file, "utf8")).transactions }));
if (ex.kraken?.api) {
  // the API ledger has everything the trades export has and more, so it replaces the file
  await addExchange("Kraken", {}, async () => {
    const kraken = new Kraken({ key: process.env.KRAKEN_API_KEY, secret: process.env.KRAKEN_API_SECRET, refresh: args.refresh, log });
    const r = await fetchKraken(kraken, { since: Date.parse(ex.kraken.since ?? "2013-01-01"), until: Math.min(lastEndMs, now) });
    log(`Kraken: ${JSON.stringify(r.counts)} · ${kraken.stats.requests} requests (+${kraken.stats.cacheHits} cached)`);
    if (r.counts.ledger) await writeFile(path.join(args.out, "kraken-ledger-types.json"), JSON.stringify(r.ledgerTypes, null, 2)).catch(() => {});
    return { transactions: r.transactions, errors: r.errors, balancesToday: r.balances };
  });
} else if (ex.kraken?.tradesFile) await addExchange("Kraken", { tradesOnly: true }, async () => ({ transactions: importKrakenTrades(await readFile(ex.kraken.tradesFile, "utf8")).transactions }));
if (ex.gate) {
  await addExchange("Gate", {}, async () => {
    const gate = new Gate({ key: process.env.GATE_API_KEY, secret: process.env.GATE_API_SECRET, host: process.env.GATE_API_HOST || undefined, refresh: args.refresh, log });
    const r = await fetchGate(gate, { since: Date.parse(ex.gate.since ?? "2020-01-01"), until: Math.min(lastEndMs, now) });
    log(`Gate: ${JSON.stringify(r.counts)} · ${gate.stats.requests} requests (+${gate.stats.cacheHits} cached)`);
    if (r.accountBookTypes) await writeFile(path.join(args.out, "gate-account-book-types.json"), JSON.stringify(r.accountBookTypes, null, 2)).catch(() => {});
    return { transactions: r.transactions, errors: [...r.errors, ...(r.notes ?? [])], balancesToday: r.balances };
  });
}

// Year-end prices, including "no price", are pinned the first time they are fetched. Zerion's chart
// gets coarser as a date recedes, so without this a closed year's figures
// would drift from run to run. --refresh fetches them again.
const PRICE_FILE = "swiss-crypto-tax.prices.json";
let pinned = {};
if (!args.demo && !args.refresh && existsSync(PRICE_FILE)) pinned = JSON.parse(await readFile(PRICE_FILE, "utf8"));
const pinnedBefore = JSON.stringify(pinned);

const labels = new Map(walletData.map((w) => [normAddr(w.wallet.address), w.wallet.label]));
const summaries = [];

for (const year of years) {
  const { startMs, endMs } = yearBounds(year);
  const provisional = !args.demo && endMs > now;
  const valuationTs = Math.min(endMs, now);

  const values = [];
  for (const w of walletData) {
    values.push(args.demo ? { openingValue: w.openingValue, closingValue: w.closingValue, errors: [] } : w.transactions.length && !w.wallet.exchange ? await fetchWalletValues(client, w.wallet, { startMs, endMs, now }) : { openingValue: null, closingValue: null, errors: [] });
  }
  const priceAt = args.demo
    ? async (h) => (demoPrices[h.fid] != null ? { value: demoPrices[h.fid], tsMs: endMs } : null)
    : async (h) => {
        const key = `${year}:${h.fid}`;
        if (key in pinned) return pinned[key];
        const p = await fetchPriceAt(client, h.fid, valuationTs, now);
        // "no price" is pinned too: a coarser chart fetched years later can invent one from a distant point
        if (!provisional && !p?.failed) pinned[key] = p?.value > 0 ? { value: p.value, tsMs: p.tsMs } : { value: null, tsMs: null };
        return p;
      };

  const result = runEngine(walletData, { startMs, endMs, overrides: cfg.overrides, incomeRules: cfg.incomeRules, validators: cfg.validators });
  log(`${year}: valuing ${result.holdings.length} assets at year end…`);
  const valued = await valueHoldings(result.holdings, { priceAt, overrides: cfg.overrides?.pricesByYear?.[year] ?? (years.length === 1 ? cfg.overrides?.prices : undefined), fidBySymbol: result.fidBySymbol });

  // debts: debt-token balance priced at the borrowed asset's year-end price
  const debts = [];
  for (const d of result.debts) {
    const q = d.underlyingFid ? await priceAt({ fid: d.underlyingFid }) : null;
    const p = q?.value > 0 ? q : null;
    const price = p?.value ?? d.lastPrice;
    debts.push({ ...d, price, value: price != null ? d.qty * price : null, source: p ? "Zerion" : "last transaction price" });
  }
  const openingKnown = values.some((v) => v.openingValue != null);
  const indicators = traderIndicators({
    trading: result.trading,
    realizedTotal: result.realizedTotal,
    openingValue: openingKnown ? sum(values, (v) => v.openingValue?.value) : null,
    netIncomeCHF: cfg.netIncomeByYear?.[year] ?? cfg.netIncomeCHF,
    debtsOpen: debts.some((d) => (d.value ?? 0) >= 50),
    hasLoansToday: walletData.some((w) => w.positions.some((p) => p.attributes?.position_type === "loan")),
  });

  const wallets = walletData.map((w, i) => {
    const addr = normAddr(w.wallet.address);
    return {
      ...w,
      ...values[i],
      errors: [...w.errors, ...values[i].errors],
      yearTxCount: result.yearTxs.filter((tx) => tx.wallet === addr).length,
      rebuiltValue: sum(valued, (h) => (h.price ?? 0) * (h.byWallet.find(([a]) => a === addr)?.[1] ?? 0)),
    };
  });
  const data = {
    year,
    cfg,
    result,
    debts,
    valued,
    indicators,
    provisional,
    demo: args.demo,
    generatedAt: now,
    reviewThreshold: cfg.reviewThresholdCHF ?? 100,
    labelOf: (addr) => labels.get(addr) ?? addr,
    wallets,
  };

  const outDir = path.join(args.out, args.demo ? "demo" : String(year));
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "report.html"), buildHtml(data));
  for (const [name, body] of Object.entries(buildCsvs(data))) await writeFile(path.join(outDir, name), body);

  const review = result.review.filter((r) => (r.value ?? 0) >= data.reviewThreshold);
  const summary = {
    taxYear: year,
    provisional,
    wealthCHF: sum(valued, (h) => h.value),
    inDefiCHF: sum(valued, (h) => (h.price ?? 0) * (h.depositedQty ?? 0)),
    validatorDeposits: result.validatorDeposits,
    validators: cfg.validators ?? [],
    stakedEthQty: valued.find((h) => h.symbol === "ETH" && h.depositedQty > 0)?.depositedQty ?? 0,
    debtsCHF: sum(debts, (d) => d.value),
    debts: debts.map((d) => ({ symbol: d.symbol, underlying: d.underlying, qty: d.qty, price: d.price, value: d.value })),
    borrowedInYearCHF: result.trading.borrowed,
    chartWealthCHF: values.some((v) => v.closingValue) ? sum(values, (v) => v.closingValue?.value) : null,
    openingValueCHF: openingKnown ? sum(values, (v) => v.openingValue?.value) : null,
    incomeCHF: result.incomeTotal,
    incomeByBasis: result.incomeByBasis,
    incomeRows: result.income.length,
    realizedGainsCHF: result.realizedTotal,
    realizedWithoutBasis: result.realizedIncomplete,
    swaps: result.trading.trades,
    feesCHF: result.fees.year,
    turnoverCHF: result.trading.turnover,
    shortHoldingShare: result.trading.shortHoldingShare,
    transactions: result.yearTxs.length,
    traderIndicators: indicators,
    reviewItems: review.length,
    reviewValueCHF: sum(review, (r) => r.value),
    review: [...review].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).map((r) => ({ time: r.time, wallet: r.wallet, chain: r.chain, category: r.category, assets: r.assets, value: r.value, counterparty: r.counterparty, hash: r.hash })),
    topReview: [...review].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).slice(0, 8).map((r) => ({ time: r.time, wallet: r.wallet, chain: r.chain, category: r.category, assets: r.assets, value: r.value })),
    topHoldings: valued.filter((h) => h.value != null).slice(0, 12).map((h) => ({ symbol: h.symbol, name: h.name, qty: h.qty, price: h.price, value: h.value, source: h.source, estimated: h.estimated })),
    holdingsCount: valued.filter((h) => (h.value ?? 0) >= 1).length,
    topIncome: [...result.income].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).slice(0, 10).map((r) => ({ time: r.time, wallet: r.wallet, symbol: r.symbol, qty: r.qty, value: r.value, basis: r.basis, app: r.app })),
    estimatedPrices: valued.filter((h) => h.estimated).map((h) => h.symbol),
    estimatedValueCHF: sum(valued.filter((h) => h.estimated), (h) => h.value),
    priceFixes: result.priceFixes.filter((f) => f.time >= startMs && f.time <= endMs),
    negativeBalances: result.anomalies.length,
    walletsWithErrors: wallets.filter((w) => w.errors.length).map((w) => ({ label: w.wallet.label, errors: w.errors })),
  };
  await writeFile(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
  summaries.push(summary);

  console.log(`
Tax year ${year}${provisional ? " (provisional)" : ""}
  Taxable wealth 31.12.   CHF ${fmtCHF(summary.wealthCHF)}
  Taxable income          CHF ${fmtCHF(summary.incomeCHF)}
  Realised gains (info)   CHF ${fmtCHF(summary.realizedGainsCHF)}
  Items to review         ${summary.reviewItems}
  Report                  ${path.join(outDir, "report.html")}`);
}

if (!args.demo && JSON.stringify(pinned) !== pinnedBefore) await writeFile(PRICE_FILE, JSON.stringify(pinned, null, 1));

if (summaries.length > 1) {
  const file = path.join(args.out, "overview.html");
  await writeFile(file, buildOverviewHtml({ summaries, cfg, generatedAt: now, walletCount: cfg.wallets.length, exchanges: walletData.filter((w) => w.wallet.exchange && w.transactions.length).map((w) => w.wallet.label + (w.wallet.tradesOnly ? " (trades only)" : "")) }));
  console.log(`\nMulti-year overview       ${file}`);
}
if (client) console.log(`API requests              ${client.stats.requests} (+${client.stats.cacheHits} from cache)`);
console.log(`\n${DISCLAIMER}`);
