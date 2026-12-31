import assert from "node:assert/strict";
import { test } from "node:test";
import { tx, xfer } from "../src/demo.mjs";
import { runEngine } from "../src/engine.mjs";
import { importCoinbase } from "../src/exchanges/coinbase.mjs";
import { fetchGate } from "../src/exchanges/gate.mjs";
import { fetchKraken, importKrakenTrades, Kraken, krakenAsset, krakenSignature, ledgerToTransactions } from "../src/exchanges/kraken.mjs";
import { yearBounds } from "../src/util.mjs";

const bounds = yearBounds(2025);
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const W = "0x1111111111111111111111111111111111111111";
const HOT = "0x9999999999999999999999999999999999999999";
const exchange = (label, transactions, extra = {}) => ({ wallet: { label, address: `cex:${label.toLowerCase()}`, exchange: true, ...extra }, transactions, positions: [], errors: [] });
const chain = (transactions) => ({ wallet: { label: "W", address: W }, transactions, positions: [], errors: [] });

const COINBASE = `
Transactions
User,Test User,00000000-0000-0000-0000-000000000000
ID,Timestamp,Transaction Type,Asset,Quantity Transacted,Price Currency,Price at Transaction,Subtotal,Total (inclusive of fees and/or spread),Fees and/or Spread,Notes,Sender Address,Recipient Address
a1,2025-01-10 10:00:00 UTC,Advanced Trade Buy,ETH,1,CHF,Fr3000,Fr3000.00,Fr3010.00,Fr10.00,Bought 1 ETH for 3344.44 USDC on ETH-USDC at 3344.44,,
a2,2025-02-01 10:00:00 UTC,Send,ETH,-0.5,CHF,Fr2800,-Fr1400.00,-Fr1400.00,Fr0.00,Sent 0.5 ETH to ${W},,${W}
a3,2025-03-01 10:00:00 UTC,Staking Income,ETH2,0.01,CHF,Fr2500,Fr25.00,Fr25.00,Fr0.00,,,
a4,2025-04-01 10:00:00 UTC,Convert,USDC,100,CHF,Fr0.9,Fr90.00,Fr91.00,Fr1.00,"Converted 0.04 ETH to 100 USDC",,
a5,2025-05-01 10:00:00 UTC,Receive,USDC,"5,000",CHF,Fr0.9,Fr4500.00,Fr4500.00,Fr0.00,Received 5000 USDC from an external account,,
`;

test("Coinbase statement: trades, sends, staking income and conversions", () => {
  const { transactions, skipped } = importCoinbase(COINBASE);
  assert.deepEqual(skipped, {});
  const a = Object.fromEntries(transactions.map((t) => [t.id, t.attributes]));
  assert.equal(a["Coinbase-a1"]._category, "trade");
  assert.deepEqual(a["Coinbase-a1"].transfers.map((t) => [t.direction, t.fungible_info.symbol, t.quantity.float, t.value]), [["out", "USDC", 3344.44, 3010], ["in", "ETH", 1, 3000]]);
  assert.equal(a["Coinbase-a2"].transfers[0].recipient, W);
  assert.equal(a["Coinbase-a3"].transfers[0].fungible_info.symbol, "ETH"); // ETH2 is ETH
  assert.equal(a["Coinbase-a3"]._category, "income");
  assert.deepEqual(a["Coinbase-a4"].transfers.map((t) => [t.direction, t.fungible_info.symbol, t.value]), [["out", "ETH", 91], ["in", "USDC", 90]]);
  assert.equal(a["Coinbase-a5"].transfers[0].quantity.float, 5000);
});

test("a withdrawal from an exchange to an own wallet is neutral and keeps its cost basis", () => {
  const onchain = [
    tx(W, "2025-02-01T10:04:00Z", "receive", "ethereum", [xfer("in", "ETH", 0.4995, 2800, HOT, W)], { app: "Coinbase", sentFrom: HOT }),
    tx(W, "2025-06-01T10:00:00Z", "trade", "ethereum", [xfer("out", "ETH", 0.4, 3500, W, HOT), xfer("in", "USDC", 1555, 0.9, HOT, W)]),
  ];
  const r = runEngine([chain(onchain), exchange("Coinbase", importCoinbase(COINBASE).transactions)], bounds);
  const cats = Object.fromEntries(r.yearTxs.map((t) => [t.hash, t.category]));
  assert.equal(cats["coinbase:a2"], "bridge");
  assert.equal(r.yearTxs.find((t) => t.wallet === W && t.op === "receive").category, "bridge");
  // sold on-chain against the lot bought on the exchange at CHF 3,000 per ETH
  const sale = r.realized.find((x) => x.wallet === "W");
  close(sale.gain, 0.4 * 3500 - 0.4 * 3000);
  close(r.incomeByBasis["Coinbase rewards"], 25);
  // exchange and wallet balances pool under one asset
  const eth = r.holdings.find((h) => h.symbol === "ETH");
  assert.equal(r.holdings.filter((h) => h.symbol === "ETH").length, 1);
  assert.ok(eth.byWallet.some(([w]) => w === "cex:coinbase") && eth.byWallet.some(([w]) => w === W));
});

const KRAKEN = `"txid","ordertxid","pair","aclass","subclass","time","type","ordertype","price","cost","fee","vol","margin","misc","ledgers"
"T1","O1","AAVE/USD","forex","crypto","2025-03-01 12:00:00.1234","buy","limit",100.0,1000.0,1.6,10.0,0.0,"",""
"T2","O2","AAVE/USD","forex","crypto","2025-09-01 12:00:00.1234","sell","limit",150.0,600.0,1.0,4.0,0.0,"",""
"T3","O3","USD/CHF","forex","fiat","2025-09-02 12:00:00.0000","sell","limit",0.8,480.0,1.0,600.0,0.0,"",""
`;

test("Kraken trades: USD amounts become CHF, fiat pairs are skipped, no balances", () => {
  const { transactions } = importKrakenTrades(KRAKEN);
  assert.equal(transactions.length, 2);
  assert.deepEqual(transactions.map((t) => t.attributes._category), ["buy_fiat", "sell_fiat"]);
  // USDC seen on-chain at CHF 0.90 and 0.80 gives the USD rate at each date
  const onchain = [
    tx(W, "2025-03-01T00:00:00Z", "receive", "ethereum", [xfer("in", "USDC", 10, 0.9, HOT, W)]),
    tx(W, "2025-09-01T00:00:00Z", "receive", "ethereum", [xfer("in", "USDC", 10, 0.8, HOT, W)]),
  ];
  const r = runEngine([chain(onchain), exchange("Kraken", transactions, { tradesOnly: true })], bounds);
  const sale = r.realized[0];
  close(sale.proceeds, 600 * 0.8);
  close(sale.gain, 600 * 0.8 - 4 * (1000 * 0.9) / 10);
  assert.equal(sale.shortShare, 0); // held just over 6 months
  close(r.trading.turnover, 1000 * 0.9 + 600 * 0.8);
  assert.ok(!r.holdings.some((h) => h.symbol === "AAVE"));
});

test("Gate: the account book becomes trades, transfers and income with exact balances", async () => {
  const t0 = 1740000000000;
  const book = [
    { id: "1", time: t0, currency: "USDT", change: "1000", balance: "1000", type: "deposit", text: "d1" },
    { id: "2", time: t0 + 1000, currency: "USDT", change: "-500", balance: "500", type: "new_order", text: "ord9" },
    { id: "3", time: t0 + 1001, currency: "ETH", change: "0.2", balance: "0.2", type: "order_fill", text: "ord9" },
    { id: "4", time: t0 + 1002, currency: "ETH", change: "-0.0002", balance: "0.1998", type: "order_fee", text: "ord9" },
    { id: "5", time: t0 + 2000, currency: "USDT", change: "1.5", balance: "501.5", type: "interest", text: "" },
    { id: "6", time: t0 + 3000, currency: "ETH", change: "-0.1", balance: "0.0998", type: "withdraw", text: "w2" },
    { id: "7", time: t0 + 4000, currency: "XLM", change: "-25", balance: "0", type: "withdraw", text: "w3" },
    { id: "8", time: t0 + 5000, currency: "XLM", change: "25", balance: "25", type: "cancel_withdraw", text: "w3" },
    { id: "9", time: t0 + 6000, currency: "USDT", change: "-100", balance: "401.5", type: "cv_sell", text: "c1" },
    { id: "10", time: t0 + 6001, currency: "TON", change: "20", balance: "20", type: "cv_buy", text: "c2" },
    { id: "11", time: t0 + 7000, currency: "USDT", change: "-0.5", balance: "401", type: "dust_swap_dctd", text: "x" },
  ];
  const calls = [];
  const client = {
    async history(endpoint, opts) {
      calls.push([endpoint, opts.paging]);
      if (endpoint === "/spot/account_book") return book;
      if (endpoint === "/wallet/withdrawals") return [{ id: "w2", timestamp: String(t0 / 1000 + 3), amount: "0.099", fee: "0.001", currency: "ETH", address: W, status: "DONE" }];
      return [{ id: "d1" }, { id: "d-elsewhere" }];
    },
    async get() {
      return [{ currency: "ETH", available: "0.05", locked: "0.049" }, { currency: "DOGE", available: "0", locked: "0" }];
    },
  };
  const r = await fetchGate(client, { since: Date.UTC(2025, 0, 1), until: Date.UTC(2025, 5, 1) });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(calls, [["/wallet/withdrawals", "offset"], ["/wallet/deposits", "offset"], ["/spot/account_book", "page"]]);
  assert.deepEqual(r.transactions.map((t) => t.attributes.operation_type), ["receive", "trade", "claim", "send", "trade", "execute"]);
  // the order: USDT spent, ETH received net of the fee, valued from the USDT side
  assert.deepEqual(r.transactions[1].attributes.transfers.map((t) => [t.direction, t.fungible_info.symbol, t.quantity.float, t._quote.amount]), [["out", "USDT", 500, 500], ["in", "ETH", 0.1998, 500]]);
  assert.equal(r.transactions[3].attributes.transfers[0].recipient, W);
  // balances rebuilt from the transactions equal the book's own running balances
  const net = {};
  for (const t of r.transactions) for (const x of t.attributes.transfers) net[x.fungible_info.symbol] = (net[x.fungible_info.symbol] ?? 0) + (x.direction === "in" ? 1 : -1) * x.quantity.float;
  close(net.USDT, 401);
  close(net.ETH, 0.0998);
  close(net.TON, 20);
  assert.equal(net.XLM, undefined); // cancelled withdrawal and its refund are dropped
  assert.equal(r.notes.length, 1);
  assert.deepEqual(r.balances, [{ symbol: "ETH", qty: 0.099 }]);
});

test("Kraken API: signature matches the example in Kraken's documentation", () => {
  const sig = krakenSignature(
    "/0/private/AddOrder",
    "1616492376594",
    "nonce=1616492376594&ordertype=limit&pair=XBTUSD&price=37500&type=buy&volume=1.25",
    "kQH5HW/8p1uGOVjbgWA7FunAmGO8lsSUXNsu3eow76sz84Q18fWxnyRzBHCd3pd5nE9qa99HAZtuZuj6F1huXg==",
  );
  assert.equal(sig, "4/dpxb3iT4tp/ZCVEwSnEsLxx0bqyhLpdfOpc6fn7OR8+UClSV5n9E6aSS8MPtnRfp32bAb0nmbRn6H8ndwLUQ==");
  assert.deepEqual(["XXBT", "ZEUR", "ETH2.S", "DOT28.S", "XBT.M", "USD.HOLD", "ETH.F", "USDC"].map(krakenAsset), ["BTC", "EUR", "ETH", "DOT", "BTC", "USD", "ETH", "USDC"]);
});

const T0 = 1740000000;
const LEDGER = [
  { id: "L1", refid: "D1", time: T0, type: "deposit", subtype: "", asset: "ZUSD", amount: "1000.0000", fee: "0.0000" },
  { id: "L2", refid: "T1", time: T0 + 10, type: "trade", subtype: "tradespot", asset: "ZUSD", amount: "-500.0000", fee: "1.3000" },
  { id: "L3", refid: "T1", time: T0 + 10, type: "trade", subtype: "tradespot", asset: "XETH", amount: "0.2000000000", fee: "0" },
  { id: "L4", refid: "S1", time: T0 + 20, type: "transfer", subtype: "spottostaking", asset: "XETH", amount: "-0.1000000000", fee: "0" },
  { id: "L5", refid: "S2", time: T0 + 21, type: "transfer", subtype: "stakingfromspot", asset: "ETH2.S", amount: "0.1000000000", fee: "0" },
  { id: "L6", refid: "R1", time: T0 + 30, type: "staking", subtype: "", asset: "ETH2.S", amount: "0.0010000000", fee: "0" },
  { id: "L7", refid: "E1", time: T0 + 31, type: "earn", subtype: "allocation", asset: "DOT.F", amount: "5", fee: "0" },
  { id: "L8", refid: "E1", time: T0 + 31, type: "earn", subtype: "allocation", asset: "DOT", amount: "-5", fee: "0" },
  { id: "L9", refid: "W1", time: T0 + 40, type: "withdrawal", subtype: "", asset: "XETH", amount: "-0.0500000000", fee: "0.0005000000" },
  { id: "L10", refid: "T2", time: T0 + 50, type: "spend", subtype: "", asset: "ZEUR", amount: "-90", fee: "1" },
  { id: "L11", refid: "T2", time: T0 + 50, type: "receive", subtype: "", asset: "XXBT", amount: "0.001", fee: "0" },
  { id: "L12", refid: "F1", time: T0 + 60, type: "trade", subtype: "", asset: "ZUSD", amount: "-100", fee: "0" },
  { id: "L13", refid: "F1", time: T0 + 60, type: "trade", subtype: "", asset: "ZEUR", amount: "92", fee: "0" },
  { id: "L14", refid: "M1", time: T0 + 70, type: "rollover", subtype: "", asset: "XXBT", amount: "0", fee: "0.00001" },
];

test("Kraken API: the ledger becomes trades, transfers and income with exact balances", () => {
  const txs = ledgerToTransactions(LEDGER);
  // the fiat deposit and the fiat-to-fiat trade leave no crypto movement and are dropped
  assert.deepEqual(txs.map((t) => t.attributes.operation_type), ["trade", "execute", "execute", "claim", "execute", "execute", "send", "trade", "execute"]);
  // the trade is valued from its USD side, fee included
  assert.equal(txs[0].attributes._category, "buy_fiat");
  assert.deepEqual(txs[0].attributes.transfers.map((t) => [t.direction, t.fungible_info.symbol, t.quantity.float, t._quote.symbol, t._quote.amount]), [["in", "ETH", 0.2, "USD", 501.3]]);
  assert.equal(txs[3].attributes._incomeLabel, "Kraken rewards");
  // the withdrawal takes its fee with it
  close(txs[6].attributes.transfers[0].quantity.float, 0.0505);
  const net = {};
  for (const t of txs) for (const x of t.attributes.transfers) net[x.fungible_info.symbol] = (net[x.fungible_info.symbol] ?? 0) + (x.direction === "in" ? 1 : -1) * x.quantity.float;
  close(net.ETH, 0.2 + 0.001 - 0.0505); // staked ETH is still ETH
  close(net.DOT, 0); // moving into Earn changes nothing
  close(net.BTC, 0.001 - 0.00001);

  // in the engine: the staking payout is income at the ETH price seen on-chain
  const onchain = [tx(W, "2025-02-01T00:00:00Z", "receive", "ethereum", [xfer("in", "ETH", 1, 2250, HOT, W)])];
  const r = runEngine([chain(onchain), exchange("Kraken", txs)], bounds);
  assert.equal(r.income.length, 1);
  assert.equal(r.income[0].basis, "Kraken rewards");
  close(r.incomeByBasis["Kraken rewards"], 0.001 * 2250);
});

test("Kraken API: pages by cursor, falls back to offsets, and reports today's balances", async () => {
  const entry = (i) => ({ refid: `R${i}`, time: T0 + i, type: "staking", subtype: "", asset: "XETH", amount: "0.001", fee: "0" });
  const pages = (from, n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`L${from + i}`, entry(from + i)]));
  const calls = [];
  const make = (reply) => {
    const k = new Kraken({ key: "k", secret: "c2VjcmV0", minIntervalMs: 0 });
    k.post = async (endpoint, params = {}) => (calls.push([endpoint, params.cursor ?? null, params.ofs ?? null]), reply(endpoint, params));
    return k;
  };
  const range = { since: Date.UTC(2025, 0, 1), until: Date.UTC(2025, 5, 1) };

  const byCursor = make((e, p) => (e === "Balance" ? { XETH: "0.05", "ETH2.S": "0.1", ZUSD: "12", XXBT: "0" } : p.cursor ? { ledger: pages(50, 3), cursor: { next: null } } : { ledger: pages(0, 50), cursor: { next: "c1" } }));
  const r = await fetchKraken(byCursor, range);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(calls, [["Ledgers", null, null], ["Ledgers", "c1", null], ["Balance", null, null]]);
  assert.deepEqual(r.counts, { ledger: 53, trades: 0, payouts: 53 });
  assert.deepEqual(r.ledgerTypes, { staking: 53 });
  assert.equal(r.balances.length, 1);
  close(r.balances[0].qty, 0.15);

  calls.length = 0;
  const byOffset = make((e, p) => ({ ledger: p.ofs === 50 ? pages(50, 3) : pages(0, 50), count: 250000 }));
  assert.equal((await byOffset.ledgers(range)).length, 53);
  assert.deepEqual(calls, [["Ledgers", null, null], ["Ledgers", null, 50]]);

  const denied = make((e) => {
    if (e === "Ledgers") throw new Error("permission denied");
    return {};
  });
  assert.match((await fetchKraken(denied, range)).errors[0], /^ledger: permission denied/);
  assert.throws(() => new Kraken({}), /KRAKEN_API_KEY/);
});
