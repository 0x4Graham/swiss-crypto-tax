/**
 * Swiss tax engine for privately held crypto assets.
 *
 * Legal frame (federal level; cantons follow it for income tax and apply
 * their own wealth tax rates):
 *  - Wealth tax: holdings are movable private assets, declared at their
 *    value on 31 December (ESTV year-end rate where published, else market).
 *  - Capital gains on private assets are tax-free and losses are not
 *    deductible (Art. 16 para. 3 DBG) — unless the taxpayer is classified as
 *    a professional securities trader (ESTV Kreisschreiben Nr. 36).
 *  - Income tax: staking / lending / liquidity rewards and airdrops are
 *    taxable income at their CHF market value when received (ESTV working
 *    paper "Kryptowährungen und ICO/ITO", 2021).
 *
 * The engine therefore produces three things from the decoded history:
 * year-end balances, income received in the year, and the trading metrics
 * that the Kreisschreiben 36 safe-harbour test looks at.
 */
import { DAY_MS, normAddr, num, sum } from "./util.mjs";

export const CATEGORY = {
  income: "Income (reward / airdrop claim)",
  claim_like: "Self-initiated receipt (probable reward / airdrop)",
  exchange_withdrawal: "Withdrawal from exchange",
  exchange_deposit: "Deposit to exchange",
  bridge_in: "Bridge / cross-chain receipt",
  bridge_out: "Bridge / cross-chain send",
  not_income: "Receipt, not income (manual override)",
  trade: "Trade (swap)",
  internal: "Internal transfer between own wallets",
  bridge: "Bridge between own wallets (matched)",
  receive_external: "Received from external address",
  send_external: "Sent to external address",
  defi_deposit: "DeFi deposit",
  defi_withdraw: "DeFi withdrawal",
  mint: "Mint",
  burn: "Burn",
  prediction_market: "Prediction market",
  contract: "Contract interaction",
  fee_only: "Fee only",
  failed: "Failed transaction",
  gift: "Gift (manual override)",
  ignore: "Ignored (manual override)",
};

const DERIVATIVE_APPS = /hyperliquid|gmx|dydx|synthetix|kwenta|perp|vertex|aevo|lyra|derive|drift|jupiter perps|opyn|ribbon|polymarket/i;
const EXCHANGE_APPS = /coinbase|gate\.io|binance|kraken|okx|bybit|kucoin|bitstamp|bitfinex|htx|crypto\.com|swissborg|sygnum|bitpanda|luno/i;
const BRIDGE_APPS = /relay|stargate|li\.fi|lifi|mayan|across|hop|synapse|debridge|orbiter|wormhole|layerzero|socket|bungee|squid|cctp|bridge/i;
const BORROW_APPS = /aave|compound|morpho|spark|euler|maker|sky|liquity|venus|radiant|fluid|kamino|marginfi/i;

/** Flatten a Zerion transaction into the shape the engine works on. */
export function normalizeTx(tx, wallet) {
  const a = tx.attributes;
  const chain = tx.relationships?.chain?.data?.id ?? "unknown";
  const me = normAddr(wallet.address);

  const asset = (info, nft) => {
    if (info) {
      const impl = info.implementations?.find((i) => i.chain_id === chain);
      return {
        kind: "fungible",
        fid: info.id ?? (impl ? `${chain}:${impl.address ?? ""}` : `${chain}:${info.symbol}`),
        symbol: info.symbol ?? "?",
        name: info.name ?? info.symbol ?? "?",
      };
    }
    return { kind: "nft", fid: null, symbol: "NFT", name: nft?.name ?? "NFT" };
  };

  const transfers = (a.transfers ?? [])
    .filter((t) => t.direction === "in" || t.direction === "out")
    .map((t) => ({
      dir: t.direction,
      ...asset(t.fungible_info, t.nft_info),
      qty: num(t.quantity),
      value: t.value ?? null,
      price: t.price ?? null,
      sender: normAddr(t.sender),
      recipient: normAddr(t.recipient),
      internal: false,
    }));

  const paidByMe = normAddr(a.sent_from) === me && !a.paymaster;
  const fee =
    paidByMe && a.fee?.fungible_info && num(a.fee.quantity) > 0
      ? { ...asset(a.fee.fungible_info), qty: num(a.fee.quantity), value: a.fee.value ?? null }
      : null;

  return {
    id: tx.id,
    hash: a.hash,
    chain,
    wallet: me,
    walletLabel: wallet.label,
    selfInitiated: normAddr(a.sent_from) === me,
    time: Date.parse(a.mined_at),
    op: a.operation_type,
    status: a.status,
    app: a.application_metadata?.name ?? tx.relationships?.dapp?.data?.id ?? "",
    transfers,
    fee,
    category: null,
  };
}

/**
 * Pair an outgoing transfer on one chain/wallet with the matching incoming
 * transfer on another, so bridging your own funds is not reported as an
 * external send plus an unexplained receipt.
 */
function matchBridges(txs, { windowMs = 6 * 3600_000 } = {}) {
  const lone = (tx, dir) =>
    tx.status === "confirmed" &&
    tx.transfers.length > 0 &&
    tx.transfers.every((t) => t.dir === dir && t.kind === "fungible" && !t.internal);
  const outs = txs.filter((tx) => ["send", "execute", "deposit"].includes(tx.op) && lone(tx, "out"));
  const ins = txs.filter((tx) => ["receive", "execute", "withdraw"].includes(tx.op) && lone(tx, "in"));
  const used = new Set();
  const sameAsset = (a, b) => a.fid === b.fid || a.symbol.toUpperCase() === b.symbol.toUpperCase();

  for (const o of outs) {
    if (o.transfers.length !== 1) continue;
    const ot = o.transfers[0];
    const hit = ins.find((i) => {
      if (used.has(i) || i.transfers.length !== 1) return false;
      if (i.chain === o.chain && i.wallet === o.wallet) return false;
      const it = i.transfers[0];
      const dt = i.time - o.time;
      return sameAsset(ot, it) && dt >= -60_000 && dt <= windowMs && it.qty <= ot.qty * 1.0005 && it.qty >= ot.qty * 0.95;
    });
    if (!hit) continue;
    used.add(hit);
    ot.internal = hit.transfers[0].internal = true;
    o.category = hit.category = "bridge";
    o.bridgePeer = hit.hash;
    hit.bridgePeer = o.hash;
  }
}

/**
 * Zerion's historical price is occasionally wildly off, typically on a
 * token's first trading day. A price more than 25× away from the median of
 * all prices seen for that token in the wallets' own history is replaced by
 * the nearest-in-time sane one and reported.
 */
function fixOutlierPrices(txs, factor = 25) {
  const seen = new Map();
  for (const tx of txs)
    for (const t of tx.transfers)
      if (t.kind === "fungible" && t.price > 0) {
        if (!seen.has(t.fid)) seen.set(t.fid, []);
        seen.get(t.fid).push({ t, time: tx.time, tx });
      }
  const fixes = [];
  for (const obs of seen.values()) {
    if (obs.length < 3) continue;
    const sorted = obs.map((o) => o.t.price).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const sane = obs.filter((o) => o.t.price <= median * factor && o.t.price >= median / factor);
    for (const o of obs) {
      if (sane.includes(o)) continue;
      const near = sane.reduce((best, s) => (Math.abs(s.time - o.time) < Math.abs(best.time - o.time) ? s : best));
      fixes.push({ time: o.time, hash: o.tx.hash, wallet: o.tx.walletLabel, symbol: o.t.symbol, qty: o.t.qty, zerionPrice: o.t.price, usedPrice: near.t.price });
      o.t.price = near.t.price;
      o.t.value = o.t.qty * near.t.price;
      o.t.priceFixed = true;
    }
  }
  return fixes;
}

function categorize(tx) {
  if (tx.status !== "confirmed") return "failed";
  if (!tx.transfers.length) return "fee_only";
  if (tx.transfers.every((t) => t.internal)) return "internal";
  const ins = tx.transfers.some((t) => t.dir === "in" && !t.internal);
  const outs = tx.transfers.some((t) => t.dir === "out" && !t.internal);
  switch (tx.op) {
    case "trade":
      return ins && outs ? "trade" : ins ? "receive_external" : "send_external";
    case "claim":
      return ins ? "income" : "contract";
    case "receive":
      if (EXCHANGE_APPS.test(tx.app)) return "exchange_withdrawal";
      if (BRIDGE_APPS.test(tx.app)) return "bridge_in";
      // The wallet called a contract and only got tokens back: a reward or
      // airdrop claim in most cases (Zerion rarely labels these `claim`).
      return tx.selfInitiated ? "claim_like" : "receive_external";
    case "send":
      if (EXCHANGE_APPS.test(tx.app)) return "exchange_deposit";
      if (BRIDGE_APPS.test(tx.app)) return "bridge_out";
      return "send_external";
    case "deposit":
      return "defi_deposit";
    case "withdraw":
      return "defi_withdraw";
    case "mint":
      return "mint";
    case "burn":
      return "burn";
    case "bid":
      return "prediction_market";
    default:
      return "contract";
  }
}

/**
 * @param walletData  [{ wallet, transactions }] raw Zerion transactions per wallet
 * @param opts        { startMs, endMs, overrides }
 */
export function runEngine(walletData, { startMs, endMs, overrides = {} }) {
  const own = new Set(walletData.map((w) => normAddr(w.wallet.address)));
  const txs = walletData
    .flatMap((w) => w.transactions.map((tx) => normalizeTx(tx, w.wallet)))
    .filter((tx) => Number.isFinite(tx.time) && tx.time <= endMs && tx.status !== "pending")
    .sort((a, b) => a.time - b.time);

  for (const tx of txs) {
    if (tx.status !== "confirmed") tx.transfers = [];
    for (const t of tx.transfers) {
      t.internal = t.dir === "out" ? own.has(t.recipient) && t.recipient !== tx.wallet : own.has(t.sender) && t.sender !== tx.wallet;
    }
  }
  const priceFixes = fixOutlierPrices(txs);
  matchBridges(txs);
  for (const tx of txs) {
    tx.category ??= categorize(tx);
    const forced = overrides.transactions?.[tx.hash];
    if (forced && CATEGORY[forced]) {
      tx.category = forced;
      tx.overridden = true;
      if (forced === "internal" || forced === "ignore") for (const t of tx.transfers) t.internal = true;
    }
  }

  // --- balances (per wallet) and FIFO lots (pooled across own wallets) ---
  const assets = new Map(); // fid -> { fid, symbol, name, lastPrice, byWallet: Map, lots: [] }
  const assetOf = (t) => {
    let a = assets.get(t.fid);
    if (!a) assets.set(t.fid, (a = { fid: t.fid, symbol: t.symbol, name: t.name, lastPrice: null, byWallet: new Map(), lots: [] }));
    return a;
  };
  const move = (a, wallet, delta) => a.byWallet.set(wallet, (a.byWallet.get(wallet) ?? 0) + delta);
  const consume = (a, qty) => {
    let cost = 0;
    let shortQty = 0;
    let uncovered = 0;
    let left = qty;
    const now = consume.now;
    while (left > 1e-12 && a.lots.length) {
      const lot = a.lots[0];
      const take = Math.min(left, lot.qty);
      cost += lot.unitCost * take;
      if (now - lot.time < 182 * DAY_MS) shortQty += take;
      lot.qty -= take;
      left -= take;
      if (lot.qty <= 1e-12) a.lots.shift();
    }
    if (left > 1e-12) uncovered = left; // sold more than the history explains
    return { cost, shortQty, uncovered };
  };

  const income = [];
  const realized = [];
  const review = [];
  const fees = { year: 0, count: 0 };
  const trading = { purchases: 0, sales: 0, trades: 0, derivativeApps: new Set(), borrowApps: new Set() };
  const inYear = (tx) => tx.time >= startMs && tx.time <= endMs;

  for (const tx of txs) {
    consume.now = tx.time;
    const yr = inYear(tx);

    if (tx.fee) {
      const a = assetOf(tx.fee);
      move(a, tx.wallet, -tx.fee.qty);
      consume(a, tx.fee.qty);
      if (yr) {
        fees.year += tx.fee.value ?? 0;
        fees.count++;
      }
    }
    if (tx.category === "failed" || tx.category === "ignore") continue;

    const fung = tx.transfers.filter((t) => t.kind === "fungible");
    const outs = fung.filter((t) => t.dir === "out");
    const ins = fung.filter((t) => t.dir === "in");
    const outValue = sum(outs, (t) => t.value);
    const inValue = sum(ins, (t) => t.value);
    const isTrade = tx.category === "trade";

    for (const t of outs) {
      const a = assetOf(t);
      if (t.price != null) a.lastPrice = t.price;
      move(a, tx.wallet, -t.qty);
      if (t.internal) continue;
      const { cost, shortQty, uncovered } = consume(a, t.qty);
      if (!isTrade) continue;
      // proceeds: CHF value of what was given up; fall back to what came back
      const proceeds = t.value ?? (outs.length === 1 ? inValue : null);
      if (yr) {
        trading.sales += proceeds ?? 0;
        realized.push({
          time: tx.time,
          wallet: tx.walletLabel,
          chain: tx.chain,
          hash: tx.hash,
          app: tx.app,
          symbol: t.symbol,
          fid: t.fid,
          qty: t.qty,
          proceeds,
          cost: uncovered > 0 ? null : cost,
          gain: proceeds != null && uncovered === 0 ? proceeds - cost : null,
          shortShare: t.qty > 0 ? shortQty / t.qty : 0,
          incompleteBasis: uncovered > 0,
        });
      }
    }

    for (const t of ins) {
      const a = assetOf(t);
      if (t.price != null) a.lastPrice = t.price;
      move(a, tx.wallet, t.qty);
      if (t.internal) continue;
      // acquisition cost: CHF value at receipt; for a trade with no priced leg use the other side
      const value = t.value ?? (isTrade && ins.length === 1 ? outValue || null : null);
      a.lots.push({ qty: t.qty, unitCost: t.qty > 0 && value != null ? value / t.qty : 0, time: tx.time });
      if (isTrade && yr) trading.purchases += value ?? 0;
      if ((tx.category === "income" || tx.category === "claim_like") && yr) {
        income.push({
          time: tx.time,
          wallet: tx.walletLabel,
          chain: tx.chain,
          hash: tx.hash,
          app: tx.app,
          symbol: t.symbol,
          fid: t.fid,
          qty: t.qty,
          value: t.value,
          unpriced: t.value == null,
          basis: tx.category === "income" ? "confirmed" : "probable",
          priceFixed: !!t.priceFixed,
        });
      }
    }

    if (!yr) continue;
    if (isTrade) trading.trades++;
    if (tx.app && DERIVATIVE_APPS.test(tx.app)) trading.derivativeApps.add(tx.app);
    if (tx.app && BORROW_APPS.test(tx.app)) trading.borrowApps.add(tx.app);
    if (["receive_external", "send_external", "prediction_market"].includes(tx.category)) {
      const value = tx.category === "send_external" ? outValue : inValue || outValue;
      review.push({
        time: tx.time,
        wallet: tx.walletLabel,
        chain: tx.chain,
        hash: tx.hash,
        category: tx.category,
        app: tx.app,
        assets: [...new Set(fung.map((t) => t.symbol))].join(", ") || "NFT",
        value,
        counterparty: (tx.category === "send_external" ? outs[0]?.recipient : ins[0]?.sender) ?? "",
      });
    }
  }

  // --- year-end balances ---
  const holdings = [];
  const anomalies = [];
  for (const a of assets.values()) {
    if (!a.fid) continue;
    const byWallet = [...a.byWallet].filter(([, q]) => Math.abs(q) > 1e-9);
    const negative = byWallet.filter(([, q]) => q < 0);
    for (const [w, q] of negative) anomalies.push({ symbol: a.symbol, fid: a.fid, wallet: w, qty: q });
    const qty = sum(byWallet, ([, q]) => Math.max(q, 0));
    if (qty <= 1e-9) continue;
    holdings.push({
      fid: a.fid,
      symbol: a.symbol,
      name: a.name,
      qty,
      lastPrice: a.lastPrice,
      costBasis: sum(a.lots, (l) => l.qty * l.unitCost),
      byWallet: byWallet.filter(([, q]) => q > 0),
    });
  }

  const gainsKnown = realized.filter((r) => r.gain != null);
  const soldValue = sum(realized, (r) => r.proceeds);
  const shortValue = sum(realized, (r) => (r.proceeds ?? 0) * r.shortShare);

  return {
    txs,
    yearTxs: txs.filter(inYear),
    holdings,
    anomalies,
    income,
    incomeTotal: sum(income, (i) => i.value),
    incomeProbable: sum(income.filter((i) => i.basis === "probable"), (i) => i.value),
    priceFixes,
    realized,
    realizedTotal: sum(gainsKnown, (r) => r.gain),
    realizedIncomplete: realized.length - gainsKnown.length,
    review,
    fees,
    trading: {
      ...trading,
      turnover: trading.purchases + trading.sales,
      shortHoldingShare: soldValue > 0 ? shortValue / soldValue : 0,
      derivativeApps: [...trading.derivativeApps],
      borrowApps: [...trading.borrowApps],
    },
  };
}

/**
 * ESTV Kreisschreiben Nr. 36 safe-harbour criteria. Meeting all five means
 * private asset management is assumed; missing one does NOT by itself make
 * someone a professional trader — the tax office then looks at the whole
 * picture. These are indicators for the user and their advisor, not a ruling.
 */
export function traderIndicators({ trading, realizedTotal, openingValue, netIncomeCHF, hasLoansToday }) {
  const status = (ok) => (ok == null ? "unknown" : ok ? "met" : "not met");
  const ratio = openingValue > 0 ? trading.turnover / openingValue : null;
  return [
    {
      criterion: "Holding period of at least 6 months before sale",
      status: status(trading.sales === 0 ? true : trading.shortHoldingShare === 0),
      detail:
        trading.sales === 0
          ? "No disposals by swap in the tax year."
          : `${(trading.shortHoldingShare * 100).toFixed(1)}% of the value sold by swap had been held for less than 6 months (FIFO).`,
    },
    {
      criterion: "Turnover (purchases + sales) at most 5× the portfolio value at the start of the year",
      status: status(ratio == null ? (trading.turnover === 0 ? true : null) : ratio <= 5),
      detail:
        ratio == null
          ? `Turnover CHF ${trading.turnover.toFixed(0)}; opening portfolio value unavailable.`
          : `Turnover CHF ${trading.turnover.toFixed(0)} = ${ratio.toFixed(2)}× the opening value of CHF ${openingValue.toFixed(0)}.`,
    },
    {
      criterion: "Capital gains below 50% of net income (not needed to cover living costs)",
      status: status(netIncomeCHF > 0 ? realizedTotal < 0.5 * netIncomeCHF : realizedTotal <= 0 ? true : null),
      detail:
        netIncomeCHF > 0
          ? `Realised gains CHF ${realizedTotal.toFixed(0)} vs. net income CHF ${netIncomeCHF.toFixed(0)}.`
          : `Realised gains CHF ${realizedTotal.toFixed(0)}. Set "netIncomeCHF" in tasx.config.json to evaluate.`,
    },
    {
      criterion: "Investments are not debt-financed",
      status: status(trading.borrowApps.length || hasLoansToday ? null : true),
      detail:
        trading.borrowApps.length || hasLoansToday
          ? `Lending protocols used (${trading.borrowApps.join(", ") || "open loan position today"}). Check whether you borrowed; supplying only is fine.`
          : "No lending-protocol activity or open loans detected.",
    },
    {
      criterion: "Derivatives are used only to hedge existing positions",
      status: status(trading.derivativeApps.length ? null : true),
      detail: trading.derivativeApps.length
        ? `Activity on derivatives / prediction venues: ${trading.derivativeApps.join(", ")}. Review manually.`
        : "No activity on known derivatives venues detected.",
    },
  ];
}
