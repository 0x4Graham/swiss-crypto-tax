import { existsSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";

export const DISCLAIMER =
  "swiss-crypto-tax organises on-chain and exchange data according to published Swiss federal practice. It is not tax advice and it can be wrong. Check the figures and confirm the treatment with your tax office or a Swiss tax advisor before filing.";

const CANTONS = "AG AI AR BE BL BS FR GE GL GR JU LU NE NW OW SG SH SO SZ TG TI UR VD VS ZG ZH".split(" ");
const EVM = /^0x[0-9a-fA-F]{40}$/;
const SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Zerion reads EVM and Solana addresses; anything else has to be declared separately. */
export function addressKind(address) {
  const a = String(address).trim();
  return EVM.test(a) ? "evm" : SOLANA.test(a) ? "solana" : null;
}

export function parseYears(text, now = new Date()) {
  const last = now.getUTCFullYear() - 1;
  const years = String(text || last)
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
  if (!years.length || years.some((y) => !Number.isInteger(y) || y < 2015 || y > now.getUTCFullYear())) {
    throw new Error(`Tax years must be between 2015 and ${now.getUTCFullYear()}, for example "${last}" or "${last - 1}, ${last}"`);
  }
  return [...new Set(years)].sort((a, b) => a - b);
}

export function buildConfig({ years, canton = "", wallets, coinbaseFile = "", krakenTradesFile = "", krakenApi = false, gate = false, notCovered = [] }) {
  const exchanges = {};
  if (coinbaseFile) exchanges.coinbase = { file: coinbaseFile };
  if (krakenApi) exchanges.kraken = { api: true, since: "2013-01-01" };
  else if (krakenTradesFile) exchanges.kraken = { tradesFile: krakenTradesFile };
  if (gate) exchanges.gate = { since: "2020-01-01" };
  return {
    taxYears: years,
    canton,
    taxStatus: "",
    netIncomeCHF: null,
    reviewThresholdCHF: 100,
    wallets,
    exchanges,
    notCovered: notCovered.map((label) => ({ label, reason: "Not read by swiss-crypto-tax: take the year-end balance and income from the provider's own statement" })),
    incomeRules: [],
    validators: [],
    overrides: { pricesByYear: Object.fromEntries(years.map((y) => [y, {}])), transactions: {} },
  };
}

const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const yes = (s) => /^y(es)?$/i.test(s.trim());

/** Interactive setup. `ask` and `log` are injectable so the flow can be tested. */
export async function runInit({ cwd = process.cwd(), ask, log = console.log, now = new Date() } = {}) {
  let rl;
  if (!ask) {
    // Read line by line so answers typed ahead or piped in are not dropped.
    rl = createInterface({ input: process.stdin });
    const lines = rl[Symbol.asyncIterator]();
    ask = async (q) => {
      process.stdout.write(q);
      const { value, done } = await lines.next();
      if (done) throw new Error("Input ended before setup was finished. Nothing was written.");
      return value;
    };
  }
  const until = async (question, parse) => {
    for (;;) {
      try {
        return parse((await ask(question)).trim());
      } catch (e) {
        log(`  ${e.message}`);
      }
    }
  };

  try {
    const configPath = path.join(cwd, "swiss-crypto-tax.config.json");
    const envPath = path.join(cwd, ".env");
    log(`\nswiss-crypto-tax setup — Swiss tax report for crypto wallets\n\n${DISCLAIMER}\n`);
    log(`Everything you enter is written to this folder only:\n  ${cwd}\n`);

    if (existsSync(configPath) && !yes(await ask("swiss-crypto-tax.config.json already exists here. Replace it? [y/N] "))) {
      log("Left the existing config untouched.");
      return { written: false };
    }

    const years = await until(`Tax year(s) to report [${now.getUTCFullYear() - 1}]: `, (t) => parseYears(t, now));
    const canton = await until("Canton, two letters (optional, shown on the report): ", (t) => {
      const c = t.toUpperCase();
      if (c && !CANTONS.includes(c)) throw new Error(`Unknown canton "${t}". Use one of: ${CANTONS.join(" ")}`);
      return c;
    });

    log("\nWallet addresses (Ethereum-compatible chains or Solana). Press Enter on an empty line when done.");
    const wallets = [];
    for (;;) {
      const address = (await ask(`  Wallet ${wallets.length + 1} address: `)).trim();
      if (!address) {
        if (wallets.length) break;
        log("  Add at least one wallet.");
        continue;
      }
      if (!addressKind(address)) {
        log("  Not an EVM (0x…) or Solana address. Other chains are not supported: list them under accounts not covered.");
        continue;
      }
      if (wallets.some((w) => w.address.toLowerCase() === address.toLowerCase())) {
        log("  Already added.");
        continue;
      }
      const label = (await ask(`  Label [${short(address)}]: `)).trim() || short(address);
      wallets.push({ label, address });
    }

    log("\nExchanges (optional). Press Enter to skip any of these.");
    const file = (name) => (t) => {
      if (t && !existsSync(path.resolve(cwd, t))) throw new Error(`No file at ${t}`);
      return t ? path.resolve(cwd, t) : "";
    };
    const coinbaseFile = await until('  Coinbase "Statement – All accounts" CSV, generated in CHF — path: ', file("Coinbase"));
    const krakenApi = yes(await ask("  Read Kraken through its API (full history: trades, transfers, staking)? [y/N] "));
    const krakenTradesFile = krakenApi ? "" : await until("  Kraken spot trades CSV (trades only) — path: ", file("Kraken"));
    const gate = yes(await ask("  Read Gate through its API? [y/N] "));
    const notCovered = (await ask("\nOther accounts swiss-crypto-tax cannot read (other exchanges, other chains), comma-separated, as a reminder on the report: "))
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    let env = existsSync(envPath) ? await readFile(envPath, "utf8") : "";
    const hasKey = (name) => new RegExp(`^${name}=.+`, "m").test(env);
    const setKey = (name, value) => {
      env = new RegExp(`^${name}=.*$`, "m").test(env) ? env.replace(new RegExp(`^${name}=.*$`, "m"), `${name}=${value}`) : `${env}${env && !env.endsWith("\n") ? "\n" : ""}${name}=${value}\n`;
    };
    if (!hasKey("ZERION_API_KEY")) {
      log("\nA Zerion API key is needed to read wallet history. Create one at https://dashboard.zerion.io");
      setKey("ZERION_API_KEY", (await ask("  Zerion API key (Enter to add it to .env yourself later): ")).trim());
    }
    if (krakenApi && !hasKey("KRAKEN_API_KEY")) {
      setKey("KRAKEN_API_KEY", "");
      setKey("KRAKEN_API_SECRET", "");
    }
    if (gate && !hasKey("GATE_API_KEY")) {
      setKey("GATE_API_KEY", "");
      setKey("GATE_API_SECRET", "");
    }

    await writeFile(configPath, JSON.stringify(buildConfig({ years, canton, wallets, coinbaseFile, krakenTradesFile, krakenApi, gate, notCovered }), null, 2) + "\n");
    await writeFile(envPath, env);
    await chmod(envPath, 0o600);
    const ignorePath = path.join(cwd, ".gitignore");
    if (!existsSync(ignorePath)) await writeFile(ignorePath, ".env\n.cache/\nout/\nswiss-crypto-tax.config.json\nswiss-crypto-tax.prices.json\n");

    log(`\nWrote swiss-crypto-tax.config.json (${wallets.length} wallet${wallets.length === 1 ? "" : "s"}, ${years.join(", ")}) and .env.`);
    const todo = [];
    if (!hasKey("ZERION_API_KEY")) todo.push("Add your Zerion API key to .env");
    if (krakenApi) todo.push('Add a read-only Kraken API key (permissions "Query Funds" and "Query Ledger Entries" only) to .env as KRAKEN_API_KEY and KRAKEN_API_SECRET');
    if (gate) todo.push("Add a read-only Gate API v4 key (spot and wallet, read only) to .env as GATE_API_KEY and GATE_API_SECRET");
    todo.push("Run: swiss-crypto-tax report");
    log(`\nNext:\n${todo.map((t, i) => `  ${i + 1}. ${t}`).join("\n")}\n`);
    return { written: true, years, wallets };
  } finally {
    rl?.close();
  }
}
