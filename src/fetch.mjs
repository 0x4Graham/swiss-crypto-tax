import { DAY_MS } from "./util.mjs";
import { ZerionError } from "./zerion.mjs";

const CURRENCY = "chf";

/** Smallest chart period whose window still reaches back to `tsMs`. */
export function periodFor(tsMs, now = Date.now()) {
  const ageDays = (now - tsMs) / DAY_MS;
  if (ageDays <= 363) return "year";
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
 * One wallet's full decoded history up to `endMs` (CHF values at transaction
 * time) and today's positions. Fetched once and shared by every tax year.
 */
export async function fetchWallet(client, wallet, { endMs, now = Date.now(), log = () => {} }) {
  const out = { wallet, transactions: [], positions: [], errors: [] };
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
    return out;
  }

  try {
    // Solana addresses only support simple (wallet) positions
    const scope = wallet.address.startsWith("0x") ? "no_filter" : "only_simple";
    const res = await client.get(`${base}/positions/`, {
      currency: CURRENCY,
      "filter[positions]": scope,
      "filter[trash]": "only_non_trash",
      sort: "value",
    });
    out.positions = res.data ?? [];
  } catch (e) {
    if (!(e instanceof ZerionError)) throw e;
    out.errors.push(`positions: ${e.message}`);
  }
  return out;
}

/** Zerion's own wallet value at the start and end of a tax year, as a cross-check. */
export async function fetchWalletValues(client, wallet, { startMs, endMs, now = Date.now() }) {
  const out = { openingValue: null, closingValue: null, errors: [] };
  const at = async (key, tsMs) => {
    try {
      const res = await client.get(`/wallets/${wallet.address}/charts/${periodFor(tsMs, now)}`, { currency: CURRENCY });
      out[key] = pointAt(res.data?.attributes?.points, tsMs);
    } catch (e) {
      if (!(e instanceof ZerionError)) throw e;
      out.errors.push(`${key} chart: ${e.message}`);
    }
  };
  await at("openingValue", startMs);
  await at("closingValue", Math.min(endMs, now));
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
    if (e instanceof ZerionError && e.status !== 429) return { value: null, tsMs: null, failed: true }; // unknown, as opposed to "Zerion has no price"
    throw e;
  }
}
