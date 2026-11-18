#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { demoData, demoPrices, demoWallets } from "./demo.mjs";
import { runEngine, traderIndicators } from "./engine.mjs";
import { fetchPriceAt, fetchWallet } from "./fetch.mjs";
import { buildCsvs, buildHtml } from "./report.mjs";
import { fmtCHF, normAddr, sum, yearBounds } from "./util.mjs";
import { valueHoldings } from "./valuation.mjs";
import { Zerion } from "./zerion.mjs";

const { values: args } = parseArgs({
  options: {
    year: { type: "string" },
    config: { type: "string", default: "tasx.config.json" },
    out: { type: "string", default: "out" },
    refresh: { type: "boolean", default: false },
    demo: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (args.help) {
  console.log(`Usage: node src/cli.mjs [--year 2025] [--config tasx.config.json] [--out out] [--refresh] [--demo]

  --year     Tax year (default: taxYear in the config, else last completed year)
  --refresh  Ignore the on-disk API cache
  --demo     Build the report from built-in sample data (no API key, no network)`);
  process.exit(0);
}

const log = (m) => console.error(m);
const now = Date.now();

const cfg = args.demo
  ? { taxYear: 2025, canton: "ZG", netIncomeCHF: 120000, wallets: demoWallets, notCovered: [], overrides: {} }
  : JSON.parse(await readFile(args.config, "utf8"));
const year = Number(args.year ?? cfg.taxYear ?? new Date(now).getUTCFullYear() - 1);
if (!Number.isInteger(year) || year < 2015) throw new Error(`Invalid tax year: ${year}`);
if (!cfg.wallets?.length) throw new Error(`No wallets listed in ${args.config}`);
const { startMs, endMs } = yearBounds(year);
const provisional = !args.demo && endMs > now;

let walletData;
let priceAt;
let client;
if (args.demo) {
  walletData = demoData();
  priceAt = async (h) => (demoPrices[h.fid] != null ? { value: demoPrices[h.fid], tsMs: endMs } : null);
} else {
  if (existsSync(".env")) process.loadEnvFile(".env");
  client = new Zerion({ apiKey: process.env.ZERION_API_KEY, refresh: args.refresh, log });
  walletData = [];
  for (const [i, wallet] of cfg.wallets.entries()) {
    log(`[${i + 1}/${cfg.wallets.length}] ${wallet.label}`);
    const w = await fetchWallet(client, wallet, { startMs, endMs, now, log: () => {} });
    log(`  ${w.transactions.length} transactions${w.errors.length ? ` · ${w.errors.join(" · ")}` : ""}`);
    walletData.push(w);
    if (w.errors.some((e) => /quota exhausted|Zerion API 401/.test(e))) {
      throw new Error(`Stopping: ${w.errors[0]}`);
    }
  }
  const valuationTs = Math.min(endMs, now);
  priceAt = (h) => fetchPriceAt(client, h.fid, valuationTs, now);
}

const result = runEngine(walletData, { startMs, endMs, overrides: cfg.overrides });
log(`Valuing ${result.holdings.length} assets at year end…`);
const valued = await valueHoldings(result.holdings, { priceAt, overrides: cfg.overrides?.prices });

const openingKnown = walletData.some((w) => w.openingValue != null);
const indicators = traderIndicators({
  trading: result.trading,
  realizedTotal: result.realizedTotal,
  openingValue: openingKnown ? sum(walletData, (w) => w.openingValue?.value) : null,
  netIncomeCHF: cfg.netIncomeCHF,
  hasLoansToday: walletData.some((w) => w.positions.some((p) => p.attributes?.position_type === "loan")),
});

const labels = new Map(cfg.wallets.map((w) => [normAddr(w.address), w.label]));
const data = {
  year,
  cfg,
  result,
  valued,
  indicators,
  provisional,
  demo: args.demo,
  generatedAt: now,
  reviewThreshold: cfg.reviewThresholdCHF ?? 100,
  labelOf: (addr) => labels.get(addr) ?? addr,
  wallets: walletData.map((w) => ({
    ...w,
    rebuiltValue: sum(valued, (h) => (h.price ?? 0) * (h.byWallet.find(([a]) => a === normAddr(w.wallet.address))?.[1] ?? 0)),
    yearTxCount: result.yearTxs.filter((tx) => tx.wallet === normAddr(w.wallet.address)).length,
  })),
};

const outDir = path.join(args.out, args.demo ? "demo" : String(year));
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, "report.html"), buildHtml(data));
for (const [name, body] of Object.entries(buildCsvs(data))) await writeFile(path.join(outDir, name), body);
const summary = {
  taxYear: year,
  provisional,
  wealthCHF: sum(valued, (h) => h.value),
  incomeCHF: result.incomeTotal,
  incomeProbableCHF: result.incomeProbable,
  priceFixes: result.priceFixes,
  realizedGainsCHF: result.realizedTotal,
  feesCHF: result.fees.year,
  turnoverCHF: result.trading.turnover,
  traderIndicators: indicators,
  reviewItems: result.review.length,
  estimatedPrices: valued.filter((h) => h.estimated).map((h) => h.symbol),
  walletsWithErrors: walletData.filter((w) => w.errors.length).map((w) => ({ label: w.wallet.label, errors: w.errors })),
};
await writeFile(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2));

console.log(`
Tax year ${year}${provisional ? " (provisional)" : ""}
  Taxable wealth 31.12.   CHF ${fmtCHF(summary.wealthCHF)}
  Taxable income          CHF ${fmtCHF(summary.incomeCHF)}
  Realised gains (info)   CHF ${fmtCHF(summary.realizedGainsCHF)}
  Items to review         ${summary.reviewItems}
  Report                  ${path.join(outDir, "report.html")}${client ? `\n  API requests            ${client.stats.requests} (+${client.stats.cacheHits} from cache)` : ""}`);
