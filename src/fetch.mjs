import { DAY_MS } from "./util.mjs";
import { ZerionError } from "./zerion.mjs";

const CURRENCY = "chf";

/** Smallest chart period whose window still reaches back to `tsMs`. */
export function periodFor(tsMs, now = Date.now()) {
  const ageDays = (now - tsMs) / DAY_MS;
  if (ageDays <= 355) return "year";
  if (ageDays <= 5 * 365 - 15) return "5years";
  return "max";
}

/** Last chart point at or before `tsMs` (falls back to the first one up to 7 days after). */
export function pointAt(points, tsMs) {
  if (!Array.isArray(points) || !points.length) return null;
  const ts = tsMs / 1000;
  let best = null;
  for (const [t, v] of points) {
    if (v == null) continue;
    if (t <= ts) best = { tsMs: t * 1000, value: v };
    else {
      if (!best && t - ts <= 7 * 86400) best = { tsMs: t * 1000, value: v };
      break;
    }
  }
  return best;
}

/**
 * Everything needed for one wallet: full decoded history up to the end of the
 * tax year (CHF values at transaction time), today's positions, and the
 * wallet value chart used to cross-check opening and closing balances.
 */
export async function fetchWallet(client, wallet, { startMs, endMs, now = Date.now(), log = () => {} }) {
  const out = { wallet, transactions: [], positions: [], openingValue: null, closingValue: null, errors: [] };
  const closed = endMs < now;
  const base = `/wallets/${wallet.address}`;

  try {
    out.transactions = await client.getAll(
      `${base}/transactions/`,
      {
        currency: CURRENCY,
        "page[size]": 100,
        "filter[trash]": "only_non_trash",
        ...(closed ? { "filter[max_mined_at]": String(endMs) } : {}),
      },
      { ttlMs: closed ? Infinity : 6 * 3600_000 },
      (n) => log(`  ${wallet.label}: ${n} transactions`),
    );
  } catch (e) {
    if (!(e instanceof ZerionError)) throw e;
    out.errors.push(`transactions: ${e.message}`);
    if (e.status === 400 || e.status === 401 || (e.status === 429 && /quota/.test(e.message))) return out;
  }

  const optional = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      if (!(e instanceof ZerionError)) throw e;
      out.errors.push(`${name}: ${e.message}`);
    }
  };

  await optional("positions", async () => {
    // Solana addresses only support simple (wallet) positions
    const scope = wallet.address.startsWith("0x") ? "no_filter" : "only_simple";
    const res = await client.get(`${base}/positions/`, {
      currency: CURRENCY,
      "filter[positions]": scope,
      "filter[trash]": "only_non_trash",
      sort: "value",
    });
    out.positions = res.data ?? [];
  });

  await optional("opening value chart", async () => {
    const res = await client.get(`${base}/charts/${periodFor(startMs, now)}`, { currency: CURRENCY });
    out.openingValue = pointAt(res.data?.attributes?.points, startMs);
  });

  await optional("closing value chart", async () => {
    const at = Math.min(endMs, now);
    const res = await client.get(`${base}/charts/${periodFor(at, now)}`, { currency: CURRENCY });
    out.closingValue = pointAt(res.data?.attributes?.points, at);
  });

  return out;
}

/** CHF price of a fungible at `tsMs`, from Zerion's price chart. */
export async function fetchPriceAt(client, fungibleId, tsMs, now = Date.now()) {
  try {
    const res = await client.get(
      `/fungibles/${encodeURIComponent(fungibleId)}/charts/${periodFor(tsMs, now)}`,
      { currency: CURRENCY },
      { ttlMs: tsMs < now - 30 * DAY_MS ? 30 * DAY_MS : 6 * 3600_000 },
    );
    return pointAt(res.data?.attributes?.points, tsMs);
  } catch (e) {
    if (e instanceof ZerionError && e.status !== 429) return null;
    throw e;
  }
}
