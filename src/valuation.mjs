import { fmtDate } from "./util.mjs";

/**
 * Year-end CHF valuation for the wealth tax.
 * Order of precedence: manual override (use this for official ESTV Kursliste
 * rates) → Zerion price chart at the valuation date → last transaction price
 * (flagged as an estimate).
 */
/** Aave and Spark receipt tokens are redeemable 1:1 for the asset supplied: aEthwstETH → wstETH, spWETH → WETH. */
const RECEIPT = /^(?:a|sp)(?:Eth|Arb|Opt|Pol|Bas|Base|Gno|Ava|Scr|Lin)?(?:Lido|Prime)?([A-Za-z.]{2,})$/;
export function underlyingSymbol(symbol, known) {
  const m = RECEIPT.exec(symbol);
  if (!m) return null;
  return [m[1], m[1].replace(/^W(?=ETH$|BTC$)/, "")].find((s) => known.has(s)) ?? null;
}

export async function valueHoldings(holdings, { priceAt, overrides = {}, dustCHF = 1, fidBySymbol = new Map() }) {
  const manual = new Map(Object.entries(overrides).map(([k, v]) => [k.toLowerCase(), Number(v)]));
  const out = [];
  for (const h of holdings) {
    let price = null;
    let source = "";
    let estimated = false;
    const o = manual.get(h.fid.toLowerCase()) ?? manual.get(h.symbol.toLowerCase());
    if (o != null && Number.isFinite(o)) {
      price = o;
      source = "Manual override";
    } else if (h.lastPrice > 0 && h.qty * h.lastPrice < dustCHF) {
      price = h.lastPrice;
      source = "Last transaction price (dust)";
    } else {
      // a chart point of zero means Zerion has no price for that date, not that the token is worthless
      const positive = (x) => (x && x.value > 0 ? x : null);
      const p = positive(await priceAt(h));
      const under = p ? null : underlyingSymbol(h.symbol, fidBySymbol);
      const up = under ? positive(await priceAt({ fid: fidBySymbol.get(under) })) : null;
      if (p) {
        price = p.value;
        source = `Zerion, ${fmtDate(p.tsMs)}`;
      } else if (up) {
        price = up.value;
        source = `${under} price (1:1 receipt token), ${fmtDate(up.tsMs)}`;
      } else if (h.lastPrice > 0) {
        price = h.lastPrice;
        source = "Last transaction price — verify";
        estimated = true;
      } else {
        source = "No price found";
        estimated = true;
      }
    }
    out.push({ ...h, price, value: price != null ? h.qty * price : null, source, estimated });
  }
  return out.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
}
