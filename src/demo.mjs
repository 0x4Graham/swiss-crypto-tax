/**
 * Synthetic Zerion-shaped data for `npm run demo` and the tests.
 * No real addresses, no network.
 */
const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const CEX = "0xcccccccccccccccccccccccccccccccccccccccc";
const FRIEND = "0xdddddddddddddddddddddddddddddddddddddddd";
const ROUTER = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const TOKENS = {
  ETH: { id: "eth", symbol: "ETH", name: "Ethereum" },
  USDC: { id: "usdc", symbol: "USDC", name: "USD Coin" },
  ARB: { id: "arb", symbol: "ARB", name: "Arbitrum" },
  LDO: { id: "ldo", symbol: "LDO", name: "Lido DAO" },
};

let n = 0;
export const xfer = (dir, sym, qty, price, sender, recipient) => ({
  direction: dir,
  fungible_info: TOKENS[sym],
  quantity: { float: qty, numeric: String(qty) },
  price,
  value: price == null ? null : qty * price,
  sender,
  recipient,
  act_id: "1",
});
export const tx = (wallet, date, op, chain, transfers, { app, feeEth = 0.0004, feePrice = 2500, status = "confirmed", sentFrom } = {}) => ({
  type: "transactions",
  id: `demo-${++n}`,
  attributes: {
    operation_type: op,
    hash: "0x" + String(n).padStart(64, "0"),
    mined_at: date,
    sent_from: sentFrom ?? (op === "receive" ? CEX : wallet),
    sent_to: ROUTER,
    status,
    fee: { fungible_info: TOKENS.ETH, quantity: { float: feeEth, numeric: String(feeEth) }, price: feePrice, value: feeEth * feePrice },
    transfers,
    approvals: [],
    application_metadata: app ? { name: app, contract_address: ROUTER } : undefined,
    flags: { is_trash: false },
  },
  relationships: { chain: { data: { type: "chains", id: chain } } },
});

export const demoWallets = [
  { label: "Main", address: A },
  { label: "DeFi", address: B },
];

export function demoData() {
  n = 0;
  const main = [
    // 2024: funded from an exchange, long-term holdings
    tx(A, "2024-03-01T10:00:00Z", "receive", "ethereum", [xfer("in", "ETH", 10, 3000, CEX, A)]),
    tx(A, "2024-03-02T10:00:00Z", "receive", "ethereum", [xfer("in", "USDC", 20000, 0.88, CEX, A)]),
    // 2025
    tx(A, "2025-02-10T09:00:00Z", "trade", "ethereum", [xfer("out", "ETH", 2, 2400, A, ROUTER), xfer("in", "USDC", 5450, 0.88, ROUTER, A)], { app: "Uniswap" }),
    tx(A, "2025-03-15T12:00:00Z", "send", "ethereum", [xfer("out", "ETH", 3, 1800, A, B)]),
    tx(A, "2025-04-01T08:00:00Z", "claim", "arbitrum", [xfer("in", "ARB", 1500, 0.3, ROUTER, A)], { app: "Arbitrum Foundation" }),
    tx(A, "2025-05-20T08:00:00Z", "trade", "arbitrum", [xfer("out", "ARB", 1500, 0.36, A, ROUTER), xfer("in", "USDC", 610, 0.88, ROUTER, A)], { app: "1inch" }),
    tx(A, "2025-06-01T08:00:00Z", "send", "ethereum", [xfer("out", "USDC", 2000, 0.82, A, FRIEND)]),
    tx(A, "2025-07-04T08:00:00Z", "send", "ethereum", [xfer("out", "USDC", 3000, 0.8, A, ROUTER)], { app: "Across" }),
    tx(A, "2025-07-04T08:03:00Z", "receive", "base", [xfer("in", "USDC", 2997, 0.8, ROUTER, A)], { feeEth: 0 }),
    tx(A, "2025-09-09T08:00:00Z", "approve", "ethereum", []),
    tx(A, "2025-10-01T08:00:00Z", "trade", "ethereum", [xfer("out", "USDC", 4000, 0.8, A, ROUTER)], { status: "failed" }),
    tx(A, "2025-11-11T08:00:00Z", "receive", "ethereum", [xfer("in", "USDC", 1200, 0.8, FRIEND, A)]),
  ];
  const defi = [
    tx(B, "2025-03-15T12:00:00Z", "receive", "ethereum", [xfer("in", "ETH", 3, 1800, A, B)]),
    tx(B, "2025-03-16T12:00:00Z", "deposit", "ethereum", [xfer("out", "ETH", 2, 1750, B, ROUTER)], { app: "Lido" }),
    tx(B, "2025-08-01T12:00:00Z", "claim", "ethereum", [xfer("in", "LDO", 400, 0.9, ROUTER, B)], { app: "Lido" }),
    tx(B, "2025-12-20T12:00:00Z", "claim", "ethereum", [xfer("in", "LDO", 150, 0.5, ROUTER, B)], { app: "Lido" }),
  ];
  const chart = (v0, v1) => ({ openingValue: { tsMs: Date.UTC(2025, 0, 1), value: v0 }, closingValue: { tsMs: Date.UTC(2025, 11, 31), value: v1 } });
  return [
    { wallet: demoWallets[0], transactions: main, positions: [], errors: [], ...chart(47600, 32900) },
    { wallet: demoWallets[1], transactions: defi, positions: [], errors: [], ...chart(0, 7300) },
  ];
}

export const demoPrices = { eth: 2380, usdc: 0.795, arb: 0.17, ldo: 0.47 };
