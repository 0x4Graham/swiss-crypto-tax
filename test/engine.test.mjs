import assert from "node:assert/strict";
import { test } from "node:test";
import { demoData, demoPrices } from "../src/demo.mjs";
import { runEngine, traderIndicators } from "../src/engine.mjs";
import { periodFor, pointAt } from "../src/fetch.mjs";
import { yearBounds } from "../src/util.mjs";
import { valueHoldings } from "../src/valuation.mjs";

const bounds = yearBounds(2025);
const run = (overrides) => runEngine(demoData(), { ...bounds, overrides });
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const qty = (r, fid) => r.holdings.find((h) => h.fid === fid)?.qty ?? 0;

test("tax year runs on Zurich time", () => {
  assert.equal(new Date(bounds.startMs).toISOString(), "2024-12-31T23:00:00.000Z");
  assert.equal(new Date(bounds.endMs).toISOString(), "2025-12-31T22:59:59.999Z");
});

test("year-end balances are rebuilt from history, net of fees", () => {
  const r = run();
  // ETH: 10 bought, 2 swapped, minus gas on every tx the wallets sent.
  // The 2 ETH deposited to Lido returned no receipt token, so they stay on the books as "in DeFi".
  const paidFees = 0.0004 * (8 + 3); // Main: 8 fee-paying txs (incl. failed + approve), DeFi: 3
  close(qty(r, "eth"), 10 - 2 - paidFees);
  close(r.holdings.find((h) => h.fid === "eth").depositedQty, 2);
  close(qty(r, "usdc"), 20000 + 5450 + 610 - 2000 - 3000 + 2997 + 1200);
  close(qty(r, "ldo"), 550);
  assert.equal(qty(r, "arb"), 0);
  assert.equal(r.anomalies.length, 0);
});

test("claims are income at CHF value on receipt; plain receipts are not", () => {
  const r = run();
  assert.equal(r.income.length, 3);
  close(r.incomeTotal, 1500 * 0.3 + 400 * 0.9 + 150 * 0.5);
  assert.ok(!r.income.some((i) => i.symbol === "USDC"));
});

test("transfers between own wallets and matched bridges are neutral", () => {
  const r = run();
  const cats = r.yearTxs.map((t) => t.category);
  assert.equal(cats.filter((c) => c === "internal").length, 2);
  assert.equal(cats.filter((c) => c === "bridge").length, 2);
  // only the gift to a friend and the receipt from them need review
  assert.deepEqual(r.review.map((x) => x.category).sort(), ["receive_external", "send_external"]);
});

test("swap gains use FIFO cost in CHF and track the 6-month holding period", () => {
  const r = run();
  const eth = r.realized.find((x) => x.symbol === "ETH");
  close(eth.gain, 2 * 2400 - 2 * 3000); // bought at 3000, sold at 2400
  assert.equal(eth.shortShare, 0); // held 11 months
  const arb = r.realized.find((x) => x.symbol === "ARB");
  close(arb.gain, 1500 * 0.36 - 1500 * 0.3); // basis = value when claimed
  assert.equal(arb.shortShare, 1); // sold 7 weeks after the claim
  close(r.realizedTotal, -1200 + 90);
  close(r.trading.turnover, 4800 + 5450 * 0.88 + 540 + 610 * 0.88);
});

test("failed transactions move nothing but still cost gas", () => {
  const r = run();
  const failed = r.yearTxs.find((t) => t.category === "failed");
  assert.equal(failed.transfers.length, 0);
  assert.ok(failed.fee.qty > 0);
});

test("manual override reclassifies a receipt as income", () => {
  const base = run();
  const receipt = base.review.find((x) => x.category === "receive_external");
  const r = run({ transactions: { [receipt.hash]: "income" } });
  close(r.incomeTotal - base.incomeTotal, 1200 * 0.8);
  assert.equal(r.review.length, 1);
});

test("trader indicators flag short holding periods and pass low turnover", () => {
  const r = run();
  const ind = traderIndicators({ trading: r.trading, realizedTotal: r.realizedTotal, openingValue: 47600, netIncomeCHF: 120000, hasLoansToday: false });
  assert.equal(ind[0].status, "not met");
  assert.equal(ind[1].status, "met");
  assert.equal(ind[2].status, "met");
  assert.equal(ind[3].status, "met");
});

test("valuation prefers overrides, then chart price, then flags estimates", async () => {
  const r = run();
  const priceAt = async (h) => (h.fid === "ldo" ? null : { value: demoPrices[h.fid], tsMs: bounds.endMs });
  const v = await valueHoldings(r.holdings, { priceAt, overrides: { ETH: 2400 } });
  const by = Object.fromEntries(v.map((h) => [h.fid, h]));
  assert.equal(by.eth.price, 2400);
  assert.equal(by.eth.source, "Manual override");
  assert.equal(by.usdc.price, demoPrices.usdc);
  assert.equal(by.ldo.estimated, true);
  assert.equal(by.ldo.price, 0.5); // last transaction price
});

test("chart helpers pick the right window and the last point before the date", () => {
  const now = Date.UTC(2026, 10, 18);
  assert.equal(periodFor(bounds.endMs, now), "year");
  assert.equal(periodFor(bounds.startMs, now), "5years");
  assert.equal(periodFor(Date.UTC(2019, 0, 1), now), "max");
  const pts = [[100, 1], [200, 2], [300, 3]];
  assert.equal(pointAt(pts, 250_000).value, 2);
  assert.equal(pointAt(pts, 50_000).value, 1);
  assert.equal(pointAt([], 1), null);
});

test("self-initiated receipts are probable income; exchange and bridge receipts are neutral", async () => {
  const { tx, xfer } = await import("../src/demo.mjs");
  const W = "0x1111111111111111111111111111111111111111";
  const X = "0x2222222222222222222222222222222222222222";
  const txs = [
    tx(W, "2025-02-01T00:00:00Z", "receive", "ethereum", [xfer("in", "LDO", 100, 1, X, W)], { sentFrom: W }),
    tx(W, "2025-02-02T00:00:00Z", "receive", "ethereum", [xfer("in", "USDC", 500, 0.9, X, W)], { app: "Coinbase" }),
    tx(W, "2025-02-03T00:00:00Z", "receive", "base", [xfer("in", "USDC", 200, 0.9, X, W)], { app: "Relay" }),
    tx(W, "2025-02-04T00:00:00Z", "receive", "base", [xfer("in", "USDC", 50, 0.9, X, W)]),
  ];
  const r = runEngine([{ wallet: { label: "W", address: W }, transactions: txs }], bounds);
  assert.deepEqual(r.yearTxs.map((t) => t.category), ["claim_like", "exchange_withdrawal", "bridge_in", "receive_external"]);
  close(r.incomeTotal, 100);
  assert.equal(r.income[0].basis, "probable");
  assert.equal(r.review.length, 1);
});

test("an outlier Zerion price is replaced by the nearest sane one", async () => {
  const { tx, xfer } = await import("../src/demo.mjs");
  const W = "0x1111111111111111111111111111111111111111";
  const X = "0x2222222222222222222222222222222222222222";
  const txs = [
    tx(W, "2025-06-17T00:00:00Z", "receive", "ethereum", [xfer("in", "ARB", 1000, 16.8, X, W)], { sentFrom: W }),
    tx(W, "2025-06-18T00:00:00Z", "receive", "ethereum", [xfer("in", "ARB", 10, 0.05, X, W)]),
    tx(W, "2025-08-01T00:00:00Z", "receive", "ethereum", [xfer("in", "ARB", 10, 0.09, X, W)]),
    tx(W, "2025-12-01T00:00:00Z", "trade", "ethereum", [xfer("out", "ARB", 1000, 0.02, W, X), xfer("in", "USDC", 25, 0.8, X, W)]),
  ];
  const r = runEngine([{ wallet: { label: "W", address: W }, transactions: txs }], bounds);
  assert.equal(r.priceFixes.length, 1);
  close(r.incomeTotal, 1000 * 0.05);
  close(r.realizedTotal, 1000 * 0.02 - 1000 * 0.05);
});

test("an Aave borrow is a loan, not income, and stays on the books as debt until repaid", async () => {
  const { tx, xfer } = await import("../src/demo.mjs");
  const { DEBT_TOKEN } = await import("../src/engine.mjs");
  const W = "0x1111111111111111111111111111111111111111";
  const POOL = "0x2222222222222222222222222222222222222222";
  const debt = (dir, qty) => ({ ...xfer(dir, "ETH", qty, null, POOL, W), fungible_info: { id: "vdebt-weth", symbol: "variableDebtEthWETH", name: "Aave variable debt WETH" } });
  const txs = [
    tx(W, "2025-03-01T00:00:00Z", "receive", "ethereum", [xfer("in", "ETH", 10, 2000, POOL, W), debt("in", 10)], { sentFrom: W }),
    tx(W, "2025-09-01T00:00:00Z", "send", "ethereum", [xfer("out", "ETH", 4, 2500, W, POOL), debt("out", 4)]),
  ];
  const r = runEngine([{ wallet: { label: "W", address: W }, transactions: txs }], bounds);
  assert.ok(DEBT_TOKEN.test("stableDebtUSDC"));
  assert.deepEqual(r.yearTxs.map((t) => t.category), ["borrow", "repay"]);
  assert.equal(r.income.length, 0);
  assert.equal(r.review.length, 0);
  close(r.trading.borrowed, 20000);
  assert.equal(r.debts.length, 1);
  close(r.debts[0].qty, 6);
  assert.equal(r.debts[0].underlying, "WETH");
  assert.equal(r.debts[0].underlyingFid, "eth");
  assert.ok(!r.holdings.some((h) => /Debt/.test(h.symbol)));
});

test("an Aave receipt token without a market price is valued at the supplied asset's price", async () => {
  const { underlyingSymbol } = await import("../src/valuation.mjs");
  const known = new Map([["wstETH", "wsteth"], ["ETH", "eth"], ["USDC", "usdc"]]);
  assert.equal(underlyingSymbol("aEthwstETH", known), "wstETH");
  assert.equal(underlyingSymbol("aEthLidowstETH", known), "wstETH");
  assert.equal(underlyingSymbol("spWETH", known), "ETH");
  assert.equal(underlyingSymbol("aUSDC", known), "USDC");
  assert.equal(underlyingSymbol("ARB", known), null);
  const holdings = [{ fid: "a-wsteth", symbol: "aEthwstETH", name: "", qty: 24, lastPrice: null, byWallet: [] }];
  const priceAt = async (h) => (h.fid === "wsteth" ? { value: 2600, tsMs: bounds.endMs } : null);
  const [v] = await valueHoldings(holdings, { priceAt, fidBySymbol: known });
  assert.equal(v.value, 24 * 2600);
  assert.equal(v.estimated, false);
});
