import { fmtDate } from "./util.mjs";

/**
 * Year-end CHF valuation for the wealth tax.
 * Order of precedence: manual override (use this for official ESTV Kursliste
 * rates) → Zerion price chart at the valuation date → last transaction price
 * (flagged as an estimate).
 */
export async function valueHoldings(holdings, { priceAt, overrides = {}, dustCHF = 1 }) {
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
    } else if (h.lastPrice != null && h.qty * h.lastPrice < dustCHF) {
      price = h.lastPrice;
      source = "Last transaction price (dust)";
    } else {
      const p = await priceAt(h);
      if (p) {
        price = p.value;
        source = `Zerion, ${fmtDate(p.tsMs)}`;
      } else if (h.lastPrice != null) {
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
