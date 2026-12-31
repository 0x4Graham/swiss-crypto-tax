/**
 * Exchange accounts are fed to the engine as wallets with the pseudo-address
 * `cex:<name>` and transactions in the same shape Zerion returns, so internal
 * transfers, cost basis and income work the same on and off chain.
 */
export const FIAT = new Set(["CHF", "EUR", "USD", "GBP", "CAD", "AUD", "JPY"]);
const ALIAS = { ETH2: "ETH", XBT: "BTC", XDG: "DOGE" };
export const sym = (s) => ALIAS[String(s).toUpperCase()] ?? String(s);
export const cexAddress = (name) => `cex:${name.toLowerCase()}`;

export const leg = (direction, symbol, qty, { value = null, quote = null, sender = "external", recipient = "external" } = {}) => ({
  direction,
  fungible_info: { symbol: sym(symbol), name: sym(symbol) },
  quantity: { float: Math.abs(qty), numeric: String(Math.abs(qty)) },
  value,
  price: value != null && qty ? Math.abs(value / qty) : null,
  _quote: quote, // { symbol, amount }: value is derived from this when no CHF value is given
  sender,
  recipient,
  act_id: "1",
});

export function pseudoTx(exchange, { id, time, op, legs, category, incomeLabel, selfInitiated = true }) {
  const address = cexAddress(exchange);
  return {
    type: "transactions",
    id: `${exchange}-${id}`,
    attributes: {
      operation_type: op,
      hash: `${exchange.toLowerCase()}:${id}`,
      mined_at: new Date(time).toISOString(),
      sent_from: selfInitiated ? address : "external",
      sent_to: address,
      status: "confirmed",
      fee: null,
      transfers: legs.filter((l) => l.quantity.float > 0 && !FIAT.has(l.fungible_info.symbol.toUpperCase())),
      approvals: [],
      _category: category,
      _incomeLabel: incomeLabel,
    },
    relationships: { chain: { data: { type: "chains", id: exchange.toLowerCase() } } },
  };
}

/** A trade given as what left and what arrived; a fiat side turns it into a buy or a sale. */
export function tradeTx(exchange, { id, time, out, into }) {
  const fiatOut = FIAT.has(sym(out.symbol).toUpperCase());
  const fiatIn = FIAT.has(sym(into.symbol).toUpperCase());
  if (fiatOut && fiatIn) return null;
  return pseudoTx(exchange, {
    id,
    time,
    op: "trade",
    category: fiatOut ? "buy_fiat" : fiatIn ? "sell_fiat" : "trade",
    legs: [leg("out", out.symbol, out.qty, out), leg("in", into.symbol, into.qty, into)],
  });
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") (row.push(cell), (cell = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) (row.push(cell), rows.push(row));
  return rows;
}

export const toObjects = (rows, headerIndex = 0) => {
  const head = rows[headerIndex];
  return rows.slice(headerIndex + 1).filter((r) => r.length >= head.length - 1 && r.some((c) => c !== "")).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
};
